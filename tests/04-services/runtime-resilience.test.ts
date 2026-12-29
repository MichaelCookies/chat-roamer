import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { CliSupervisor, runCli } from "../../server/services/context-cli";
import { connectClientGlobal } from "../../server/services/hook-config";
import { startArchiveServerAsync } from "../../server/index";
import { RUN_LEASE_MS } from "../../core/mailbox-runs";
import { MailboxEngine as ContextMailbox, ExecutionInterrupted } from "../../core/mailbox-engine";
import { McpConfigStore } from "../../server/services/mcp-config";
import { McpGateway } from "../../server/mcp/gateway";
import { LocalMetaStore } from "../../server/meta-store";
import { logActivity } from "../support/reader-fixtures";
import { AntigravityArchiveInstance } from "../support/reader-fixtures";
import { builtinHost } from "../support/builtin-plugins";
import { CodexArchiveInstance } from "../support/reader-fixtures";
import { readThreadHistoryAggregates, searchThreadHistorySqlite } from "../support/reader-fixtures";
import { IndexRefresh } from "../../plugins/lib/index-refresh";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { discoverRunningMcpUrl, resolveWindowsDesktopDataDirs } from "../../server/runtime-discovery";
import { isValidLocalHostHeader } from "../../server/security";
import { SourceConfigStore } from "../../server/source-config";

function temporary(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archive-resilience-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function gate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => { release = resolve; });
  return { promise, release };
}
async function until(check: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (check()) return;
    await wait(10);
  }
  assert.fail("等待状态切换超时");
}
const id = "11111111-1111-4111-8111-111111111111";
const address = { targetSource: "codex" as const, targetConversationId: id };
const mail = { ...address, content: "isolated" };
const busy = () => Object.assign(new Error("transient"), { code: "EBUSY" });

test("信箱 rename 瞬时 EBUSY 只重试写入，不重复入队", async (t) => {
  const root = temporary(t);
  const box = new ContextMailbox(root, builtinHost);
  const rename = fsp.rename;
  let attempts = 0;
  t.mock.method(fsp, "rename", async (src: string, dest: string) => {
    if (++attempts === 1) throw busy();
    await rename(src, dest);
  });
  await box.enqueue(mail, "web");
  assert.equal(attempts, 2);
  assert.equal((await box.list()).length, 1);
});

test("轮询首读与后续同步读盘异常可重试，永久异常清理等待和租约", async (t) => {
  const root = temporary(t);
  const box = new ContextMailbox(root, builtinHost);
  const { store } = box as unknown as { store: { readSync(): unknown } };
  const original = store.readSync.bind(store);
  let calls = 0;
  const read = t.mock.method(store, "readSync", () => {
    if ([1, 3, 4].includes(++calls)) throw busy();
    return original();
  });
  const waiting = box.waitForClaim(address, { timeoutMs: 2500, pollMs: 40 });
  await until(() => calls >= 5);
  const item = await box.enqueue(mail, "web");
  assert.equal((await waiting).item?.id, item.id);
  assert.deepEqual(box.listStandbySessions(), []);
  read.mock.restore();
  let failed = false;
  t.mock.method(store, "readSync", () => {
    if (!failed && ++calls > 1) { failed = true; throw new Error("permanent"); }
    return original();
  });
  calls = 0;
  await assert.rejects(box.waitForClaim(address, { timeoutMs: 5000 }), /permanent/);
  assert.deepEqual(box.listStandbySessions(), []);
});

for (const reason of ["timeout", "abort", "stop"]) {
  test(`写入领取记录期间发生 ${reason} 时，磁盘状态与领取结果一致`, async (t) => {
    const root = temporary(t);
    const box = new ContextMailbox(root, builtinHost);
    const ctrl = new AbortController();
    const waiting = box.waitForClaim(address, { timeoutMs: reason === "timeout" ? 350 : 5000, signal: ctrl.signal, pollMs: 40 });
    await until(() => box.listStandbySessions().some((s) => s.state === "waiting"));
    const rename = fsp.rename;
    const block = gate();
    let writing = false;
    t.mock.method(fsp, "rename", async (src: string, dest: string) => {
      if (!writing && JSON.parse(fs.readFileSync(src, "utf8")).items[0]?.status === "delivered") {
        writing = true;
        await block.promise;
      }
      await rename(src, dest);
    });
    const item = await box.enqueue(mail, "web");
    await until(() => writing);
    let stopping;
    if (reason === "timeout") await wait(380);
    if (reason === "abort") ctrl.abort();
    if (reason === "stop") stopping = box.stopStandby(address);
    block.release();
    const result = await waiting;
    await stopping;
    assert.equal(result.item?.id, reason === "abort" ? undefined : item.id);
    assert.equal(result.timedOut, false);
    assert.equal((await box.list())[0].status, reason === "abort" ? "queued" : "delivered");
    assert.equal(box.listStandbySessions().length, 0);
  });
}

test("后台结算重试用尽后进入待核对，同会话已有排队项也不能抢跑", async (t) => {
  const box = new ContextMailbox(temporary(t), builtinHost);
  const first = await box.enqueue(mail, "web");
  const next = await box.enqueue(mail, "web");
  const internal = box as unknown as { finishRunWithRetry(): Promise<unknown> };
  const fail = t.mock.method(internal, "finishRunWithRetry", async () => { throw busy(); });
  let starts = 0;
  await box.startResume(first.id, async () => { starts++; });
  await box.drainExecutions();
  fail.mock.restore();
  assert.equal((await box.list()).find((m) => m.id === first.id)?.status, "needs_review");
  await assert.rejects(box.startResume(next.id, async () => { starts++; }), /核对/);
  assert.equal(starts, 1);
  await box.resolveReview(first.id, "done");
  const hold = gate();
  await box.startResume(next.id, () => hold.promise);
  assert.equal(await box.recoverStaleRunning({ now: Date.now() + RUN_LEASE_MS + 5 * 60_000 }), 1);
  hold.release();
  await box.drainExecutions();
  assert.equal((await box.list()).find((m) => m.id === next.id)?.status, "needs_review");
});

test("强刷发生在尾随扫描期间仍触发下一轮，完整重解析不被弱刷新覆盖", async () => {
  const refresh = new IndexRefresh<number>();
  const hold = gate();
  const trace: number[] = [];
  const pending = refresh.load(false, async () => { trace.push(1); return 1; });
  refresh.load(true, async () => { trace.push(2); await hold.promise; return 2; });
  await until(() => trace.length === 2);
  refresh.load(true, async () => { trace.push(3); return 3; }, true);
  refresh.load(true, async () => { trace.push(4); return 4; });
  hold.release();
  assert.equal(await pending, 3);
  assert.deepEqual(trace, [1, 2, 3]);
  assert.equal(refresh.snapshot, 3);
});

test("跨根父段在文件名快照后出现，当次重扫恢复完整链，缺段详情不缓存", async (t) => {
  const root = temporary(t);
  const sessions = path.join(root, "sessions");
  fs.mkdirSync(sessions);
  const parent = "22222222-2222-4222-8222-222222222222";
  const text = (value: string) => JSON.stringify({ type: "response_item", payload: {
    type: "message", role: "user", content: [{ type: "input_text", text: value }],
  } });
  fs.writeFileSync(path.join(sessions, `${id}.jsonl`), JSON.stringify({ type: "session_meta", payload: {
    id, history_base: { thread_id: parent },
  } }) + "\n" + text("child"));
  const source = new CodexArchiveInstance(root, new LocalMetaStore(root));
  const internal = source as unknown as { ensureFileMap(): Promise<unknown>; detailCache: { size: number } };
  assert.equal((await source.getConversation(id))?.segmentCount, 1);
  assert.equal(internal.detailCache.size, 0);
  await internal.ensureFileMap();
  fs.writeFileSync(path.join(sessions, `${parent}.jsonl`), JSON.stringify({ type: "session_meta", payload: { id: parent } }) + "\n" + text("parent"));
  assert.deepEqual((await source.getConversation(id))?.messages.map((m) => m.text), ["parent", "child"]);
});

test("空日志不遮蔽另一个根的 FTS，数据库单独更新后旧内容失效", async (t) => {
  const dir = temporary(t);
  const ide = path.join(dir, "antigravity");
  const cli = path.join(dir, "antigravity-cli");
  const logs = path.join(ide, "brain", id, ".system_generated", "logs");
  fs.mkdirSync(logs, { recursive: true });
  fs.mkdirSync(cli);
  const file = path.join(logs, "transcript.jsonl");
  fs.writeFileSync(file, '{"type":"IGNORED"}\n');
  for (const root of [ide, cli]) {
    const db = new DatabaseSync(path.join(root, "conversation_summaries.db"));
    try {
      db.exec(`CREATE TABLE conversation_summaries(conversation_id TEXT, title TEXT, step_count INTEGER);
        INSERT INTO conversation_summaries VALUES('${id}', 'placeholder', ${root === cli ? 20 : 1});
        CREATE TABLE conversations_fts(conversation_id TEXT, user_body TEXT, agent_body TEXT)`);
      if (root === cli) db.exec(`INSERT INTO conversations_fts VALUES('${id}', 'question', 'response')`);
    } finally { db.close(); }
  }
  const source = new AntigravityArchiveInstance(ide, new LocalMetaStore(dir));
  const detail = await source.getConversation(id);
  assert.equal(detail?.messages[1]?.text, "response");
  const db = new DatabaseSync(path.join(cli, "conversation_summaries.db"));
  try { db.exec("UPDATE conversations_fts SET agent_body='updated response'"); }
  finally { db.close(); }
  assert.equal((await source.getConversation(id))?.messages[1]?.text, "updated response");
  assert.ok(detail);
  let fallbacks = 0;
  const fallback = async () => { fallbacks++; return detail; };
  await logActivity(detail, file + ".missing", fallback);
  fs.writeFileSync(file, JSON.stringify({ type: "GENERIC" }) + "\n{unfinished");
  await logActivity(detail, file, fallback);
  fs.writeFileSync(file, JSON.stringify({ type: "USER_INPUT", content: "x".repeat(140_000) }));
  await logActivity(detail, file, fallback);
  assert.equal(fallbacks, 3);
});

function isolatedOptions(root: string) {
  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: root, CLAUDE_HOME: root, AGY_DIR: root, AISTUDIO_ARCHIVE_DIR: root },
    configStore: new SourceConfigStore(root), metaStore: new LocalMetaStore(root),
  });
  return { registry, dataDir: root, userHome: root, port: 0, mailbox: new ContextMailbox(root, registry.pluginHost),
    mcpConfigStore: new McpConfigStore(root), stdioEntryPath: path.join(root, "mcp.mjs") };
}

test("端口被占时报告实际监听端口，静态目录边界和无效编码安全返回，正常单页路由可用", async (t) => {
  const root = temporary(t);
  const client = path.join(root, "client");
  fs.mkdirSync(client);
  fs.writeFileSync(path.join(client, "index.html"), "ok");
  const occupied = http.createServer();
  await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  const port = (occupied.address() as { port: number }).port;
  try {
    const running = await startArchiveServerAsync({ ...isolatedOptions(root), port, fallbackToRandomPort: true,
      clientDistDir: client, serveStatic: true });
    try {
      const res = await fetch(`${running.url}/api/clients/status`);
      assert.equal((await res.json() as { activePort: number }).activePort, running.port);
      assert.notEqual(running.port, port);
      assert.equal((await fetch(`${running.url}/%ZZ`)).status, 404);
      assert.equal((await fetch(`${running.url}/..%2Fclient-other%2Ffile`)).status, 404);
      assert.equal(await (await fetch(`${running.url}/read/example`)).text(), "ok");
    } finally { await running.shutdown(); }
  } finally { occupied.close(); }
  for (const host of ["localhost/", "localhost?x", "localhost#x", "localhost\\x"]) {
    assert.equal(isValidLocalHostHeader(host), false);
  }
  assert.equal(isValidLocalHostHeader("[::1]:8080"), true);
});

test("Codex 引号 TOML 表头可安装、迁移和卸载，保留邻表", async (t) => {
  const root = temporary(t);
  const launch = {
    entry: path.join(root, "hook-bridge.mjs"),
    stdioEntry: path.join(root, "mcp.mjs"),
    dataDir: root,
    executable: process.execPath,
    electron: false,
  };
  fs.writeFileSync(launch.entry, "");
  fs.writeFileSync(launch.stdioEntry, "");
  fs.mkdirSync(path.join(root, ".codex"));
  const config = path.join(root, ".codex", "config.toml");
  for (const quote of ["'", '"']) {
    const header = `[mcp_servers.${quote}chat-roamer${quote}] # managed`;
    fs.writeFileSync(config, `${header}\nurl = "old"\n[mcp_servers.demo]\ncommand = 'ok'\n`);
    await connectClientGlobal("codex", launch, "http://127.0.0.1:19190/mcp", "install", root, builtinHost);
    const installed = fs.readFileSync(config, "utf8");
    assert.ok(installed.includes(header));
    assert.match(installed, /command = /);
    assert.match(installed, /--client=codex/);
    assert.doesNotMatch(installed, /url = "old"/);
    await connectClientGlobal("codex", launch, "http://127.0.0.1:19190/mcp", "uninstall", root, builtinHost);
    assert.doesNotMatch(fs.readFileSync(config, "utf8"), /chat-roamer/);
    assert.match(fs.readFileSync(config, "utf8"), /command = 'ok'/);
  }
});

test("SSE 结束与 DELETE 会话同步释放心跳，旧版等待随流断开取消", async (t) => {
  const root = temporary(t);
  const options = isolatedOptions(root);
  await options.mcpConfigStore.updateConfig({
    enabled: true,
    allowInjection: true,
    exposedSources: ["codex"],
    enabledTools: ["roamer_standby"],
  });
  const gateway = new McpGateway({ ...options, configStore: options.mcpConfigStore });
  const running = await startArchiveServerAsync({ ...options, mcpGateway: gateway });
  const streams = (gateway as unknown as { streamCleanup: Map<http.ServerResponse, () => void> }).streamCleanup;
  try {
    const legacy = await fetch(running.url + "/mcp/sse");
    const reader = legacy.body!.getReader();
    const endpoint = new TextDecoder().decode((await reader.read()).value).match(/data: (\S+)/)?.[1];
    assert.ok(endpoint);
    const pending = fetch(running.url + endpoint, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/call", params: {
        name: "roamer_standby",
        arguments: {
          mode: "wait",
          source: address.targetSource,
          conversationId: address.targetConversationId,
          timeoutSec: 10,
        },
      } }),
    });
    await until(() => options.mailbox.isTargetStandby(address));
    await reader.cancel();
    await until(() => !options.mailbox.isTargetStandby(address));
    assert.equal((await pending).status, 202);
    assert.equal(streams.size, 0);
    // 未知 Mcp-Session-Id 必须返回 HTTP 404（MCP Streamable HTTP 会话失效规范）
    const unknownGet = await fetch(running.url + "/mcp", { headers: { "Mcp-Session-Id": "unknown-sid" } });
    assert.equal(unknownGet.status, 404);
    const init1 = await fetch(running.url + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
    });
    assert.equal(init1.status, 200);
    const sid1 = init1.headers.get("mcp-session-id")!;
    const headers = { "Mcp-Session-Id": sid1 };
    const live = await fetch(running.url + "/mcp", { headers });
    assert.equal(live.status, 200);
    assert.equal(streams.size, 1);
    await fetch(running.url + "/mcp", { method: "DELETE", headers });
    assert.equal(streams.size, 0);
    await live.text();
    // DELETE 释放后的会话 ID 再次打开 SSE 必须返回 HTTP 404
    const expiredGet = await fetch(running.url + "/mcp", { headers });
    assert.equal(expiredGet.status, 404);
    const init2 = await fetch(running.url + "/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-11-25" } }),
    });
    const sid2 = init2.headers.get("mcp-session-id")!;
    const second = await fetch(running.url + "/mcp", { headers: { "Mcp-Session-Id": sid2 } });
    assert.equal(second.status, 200);
    gateway.closeAllStreams();
    assert.equal(streams.size, 0);
    await second.text();
  } finally { await running.shutdown(); }
});

test("仅终止本服务启动的模拟 CLI，超时与关停都转待核对并结束续租", async (t) => {
  const root = temporary(t);
  const options = isolatedOptions(root);
  const previous = process.env.PATH;
  const pidFile = path.join(root, "fake.pid");
  const entry = path.join(root, process.platform === "win32" ? "fake.cjs" : "codex");
  fs.writeFileSync(entry, `#!${process.execPath}\nrequire('node:fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid)); setInterval(()=>{},1000);`, { mode: 0o700 });
  if (process.platform === "win32") fs.writeFileSync(path.join(root, "codex.cmd"), '@node "%~dp0\\fake.cjs" %*\r\n');
  process.env.PATH = root;
  try {
    const box = options.mailbox;
    const first = await box.enqueue(mail, "web");
    await assert.rejects(box.resume(first.id, (m) => runCli(m, { host: options.registry.pluginHost, cwd: root, idleTimeoutMs: 600 })), ExecutionInterrupted);
    assert.equal((await box.list())[0].status, "needs_review");
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await box.resolveReview(first.id, "done");
    fs.unlinkSync(pidFile);
    const cli = new CliSupervisor();
    const gateway = new McpGateway({ ...options, cli, configStore: options.mcpConfigStore });
    const service = await startArchiveServerAsync({ ...options, mcpGateway: gateway });
    try {
      const second = await box.enqueue(mail, "web");
      await box.startResume(second.id, (m) => cli.run(m, { host: options.registry.pluginHost, cwd: root }));
      await until(() => fs.existsSync(pidFile) && !!fs.readFileSync(pidFile, "utf8"));
      const secondPid = Number(fs.readFileSync(pidFile, "utf8"));
      await Promise.all([service.shutdown(), service.shutdown()]);
      assert.equal((await box.list())[0].status, "needs_review");
      assert.throws(() => process.kill(secondPid, 0), { code: "ESRCH" });
    } finally { await service.shutdown(); }
  } finally { process.env.PATH = previous; }
});


test("SQLite 聚合与搜索结果物化后关闭连接，观察器异常不阻断其他句柄释放", async (t) => {
  const root = temporary(t);
  const history = new DatabaseSync(path.join(root, "thread_history_1.sqlite"));
  try {
    history.exec(`CREATE TABLE thread_items(thread_id TEXT, item_type TEXT, item_json TEXT, created_at_ms INTEGER);
      INSERT INTO thread_items VALUES ('${id}', 'userMessage', '{"text":"needle"}', 1)`);
  } finally { history.close(); }
  new DatabaseSync(path.join(root, "state_1.sqlite")).close();
  const close = DatabaseSync.prototype.close;
  let closed = 0;
  const count = t.mock.method(DatabaseSync.prototype, "close", function (this: DatabaseSync) {
    close.call(this);
    closed++;
  });
  let countDuringAggregation = 0;
  const aggregate = await readThreadHistoryAggregates(root, (key) => {
    countDuringAggregation = closed;
    return key;
  });
  assert.equal(aggregate.get(id)?.turnCount, 1);
  assert.equal(countDuringAggregation, 1);
  assert.equal((await searchThreadHistorySqlite(root, "needle", false))?.length, 1);
  assert.equal(closed, 2);
  count.mock.restore();
  const source = new CodexArchiveInstance(root, new LocalMetaStore(root));
  let observerCloses = 0;
  const handles = new Set<DatabaseSync>();
  const prepare = DatabaseSync.prototype.prepare;
  t.mock.method(DatabaseSync.prototype, "prepare", function (this: DatabaseSync, sql: string) {
    if (sql === "PRAGMA data_version") handles.add(this);
    return prepare.call(this, sql);
  });
  t.mock.method(DatabaseSync.prototype, "close", function (this: DatabaseSync) {
    close.call(this);
    if (handles.has(this) && ++observerCloses === 1) throw busy();
  });
  await source.listConversations();
  assert.equal(observerCloses, 2);
});

test("智能分级投递：空闲 Codex 在 wake_on_stop 下自动唤醒，运行中 run_now 降级为 wake_on_stop 不重复拉起", async (t) => {
  const root = temporary(t);
  const options = isolatedOptions(root);
  const idleSession = path.join(root, "sessions", "2026", "12", "14", `rollout-2026-12-14T10-00-00-${id}.jsonl`);
  const busyId = "22222222-2222-4222-8222-222222222222";
  const busySession = path.join(root, "sessions", "2026", "12", "14", `rollout-2026-12-14T10-05-00-${busyId}.jsonl`);
  fs.mkdirSync(path.dirname(idleSession), { recursive: true });
  const oldTime = new Date(Date.now() - 10 * 60_000);
  fs.writeFileSync(idleSession, [
    JSON.stringify({ timestamp: oldTime.toISOString(), type: "session_meta", payload: { id, cwd: root } }),
    JSON.stringify({ timestamp: oldTime.toISOString(), type: "event_msg", payload: { type: "user_message", message: "idle" } }),
    JSON.stringify({ timestamp: oldTime.toISOString(), type: "event_msg", payload: { type: "agent_message", message: "done" } }),
    JSON.stringify({ timestamp: oldTime.toISOString(), type: "event_msg", payload: { type: "task_complete", turn_id: "t1" } }),
  ].join("\n") + "\n");
  fs.utimesSync(idleSession, oldTime, oldTime);

  const nowIso = new Date().toISOString();
  fs.writeFileSync(busySession, [
    JSON.stringify({ timestamp: nowIso, type: "session_meta", payload: { id: busyId, cwd: root } }),
    JSON.stringify({ timestamp: nowIso, type: "event_msg", payload: { type: "user_message", message: "busy" } }),
    JSON.stringify({ timestamp: nowIso, type: "event_msg", payload: { type: "agent_message", message: "working" } }),
  ].join("\n") + "\n");

  await options.mcpConfigStore.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
  });
  const releaseWake = gate();
  const wokeIds: string[] = [];
  const gateway = new McpGateway({
    ...options,
    configStore: options.mcpConfigStore,
    canWakeSource: (s) => s === "codex",
    wakeRunner: async (item) => {
      wokeIds.push(item.id);
      await releaseWake.promise;
    },
  });
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url || "/", "http://127.0.0.1").pathname;
    await gateway.handleHttpRequest(req, res, pathname, new URL(req.url || "/", "http://127.0.0.1"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { releaseWake.release(); server.closeAllConnections(); server.close(); });
  const addr = server.address() as { port: number };
  const rpc = async (args: object) => {
    const res = await fetch(`http://127.0.0.1:${addr.port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "roamer_ask", arguments: { waitSec: 0, ...args } } }),
    });
    const json = await res.json() as { result: { content: Array<{ text: string }> } };
    return JSON.parse(json.result.content[0].text) as { taskId: string; status: string; autoWoke: boolean };
  };

  const idleResult = await rpc({ source: "codex", conversationId: id, prompt: "wake me" });
  assert.equal(idleResult.autoWoke, true);
  assert.equal(idleResult.status, "running");
  assert.deepEqual(wokeIds, [idleResult.taskId]);

  const busyResult = await rpc({ source: "codex", conversationId: busyId, prompt: "wait stop" });
  assert.equal(busyResult.autoWoke, false);
  assert.equal(busyResult.status, "queued");
  const storedBusy = (await options.mailbox.list()).find((m) => m.id === busyResult.taskId);
  assert.equal(storedBusy?.deliveryMode, "wake_on_stop");
  assert.equal(wokeIds.length, 1);
  releaseWake.release();
});

test("runtime-discovery 优先读取 ChatRoamer/storage-config.json 中的自定义数据目录并回落默认英文 data 目录", async (t) => {
  const root = temporary(t);
  const appData = path.join(root, "AppData");
  const baseDir = path.join(appData, "ChatRoamer");
  const customDir = path.join(root, "CustomStore", "my-roamer-data");
  fs.mkdirSync(baseDir, { recursive: true });
  fs.mkdirSync(customDir, { recursive: true });
  fs.writeFileSync(
    path.join(baseDir, "storage-config.json"),
    JSON.stringify({ customDataDir: customDir }),
    "utf8",
  );
  fs.writeFileSync(
    path.join(customDir, "runtime.json"),
    JSON.stringify({
      pid: process.pid,
      bindAddress: "127.0.0.1",
      port: 18999,
      url: "http://127.0.0.1:18999",
      mcpEndpoint: "http://127.0.0.1:18999/mcp",
      startedAt: new Date().toISOString(),
    }),
    "utf8",
  );

  const dirs = resolveWindowsDesktopDataDirs(appData);
  assert.equal(dirs[0], path.resolve(customDir));
  assert.equal(dirs[1], path.join(path.resolve(appData), "ChatRoamer", "data"));
  assert.equal(discoverRunningMcpUrl(dirs), "http://127.0.0.1:18999/mcp");
});
