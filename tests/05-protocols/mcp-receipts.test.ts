import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { createArchiveHttpServerWithContext } from "../../server/index";

function home(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-receipt-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const id = "11111111-1111-4111-8111-111111111111";
const addr = { targetSource: "codex", targetConversationId: id };
const args = { source: "codex", conversationId: id };
const ask = { ...args, waitSec: 0, prompt: "same prompt", maxHops: 9 };
async function server(dir: string) {
  const ctx = createArchiveHttpServerWithContext({
    dataDir: dir, userHome: dir, serveStatic: false, autoSyncClients: false, port: 0,
    cliRunner: async () => { throw Error("offline"); },
  });
  await new Promise<void>(resolve => ctx.server.listen(0, "127.0.0.1", resolve));
  const address = ctx.server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  const gateway = ctx.mcpGateway;
  await gateway.updateConfig({ enabled: true, allowInjection: true, allowAutoWake: false, exposedSources: ["codex"] }, url);
  let n = 0;
  async function call(name: string, input: object, key: string = randomUUID()) {
    const res = await fetch(url + "/mcp", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Mcp-Client": "fixture", "X-Mcp-Request-Id": key },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: input } }),
    });
    const body = await res.json() as { result: { isError?: boolean; content: { text: string }[] } };
    const text = body.result.content[0].text;
    if (body.result.isError) throw Error(text);
    return JSON.parse(text);
  }
  const close = async () => {
    await ctx.shutdownSupervisors();
    ctx.server.closeAllConnections();
    await new Promise<void>(resolve => ctx.server.close(() => resolve()));
    ctx.registry.pluginHost.dispose();
  };
  return { call, close, box: gateway.mailbox, gateway, url };
}

test("非零等待：领取不等于完成，后到的无关回答也不能补给旧任务", async t => {
  const dir = home(t);
  const fixture = path.join(dir, "source");
  fs.writeFileSync(path.join(dir, "sources.json"), JSON.stringify({ version: 1, sources: { codex: { enabled: true, rootDir: fixture } } }));
  const roll = path.join(fixture, "sessions", "2026", "01", "01", `rollout-${id}.jsonl`);
  fs.mkdirSync(path.dirname(roll), { recursive: true });
  const append = (text: string) => fs.appendFileSync(roll, [
    { type: "event_msg", payload: { type: "task_started" } },
    { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Q" }] } },
    { type: "response_item", payload: { type: "message", role: "assistant", phase: "final_answer", content: [{ type: "output_text", text }] } },
    { type: "event_msg", payload: { type: "task_complete" } },
  ].map(row => JSON.stringify(row)).join("\n") + "\n");
  fs.writeFileSync(roll, JSON.stringify({ type: "session_meta", payload: { id } }) + "\n");
  append("OLD");
  const { call, close, box } = await server(dir);
  t.after(close);
  const read = () => call("roamer_read", { ...args, live: true });
  assert.equal((await read()).messages.at(-1).text, "OLD");
  const waiting = call("roamer_standby", { ...args, mode: "wait", timeoutSec: 3 });
  for (let i = 0; i < 200 && !box.isTargetStandby(addr); i++) await wait(5);
  assert.ok(box.isTargetStandby(addr));
  const handed = await call("roamer_ask", { ...ask, waitSec: 1 });
  assert.equal((await waiting).item.id, handed.taskId);
  append("UNRELATED");
  assert.equal((await read()).messages.at(-1).text, "UNRELATED");
  const task = (taskId: string) => call("roamer_task", { action: "wait", taskId, waitSec: 0.1 });
  for (const r of [handed, await task(handed.taskId)]) {
    assert.equal(r.status, "claimed");
    assert.equal(r.reply, undefined);
    assert.equal(r.turnNumber, undefined);
  }
  const missing = await box.enqueue({ ...addr, content: "no proof" }, "mcp");
  await box.resume(missing.id, async () => {});
  const unconfirmed = await task(missing.id);
  assert.equal(unconfirmed.status, "runner_finished");
  assert.equal(unconfirmed.reply, undefined);
  assert.equal(unconfirmed.turnNumber, undefined);

  const routed = await call("roamer_ask", { ...ask, conversationId: "thread-b", replyTo: args });
  await box.resume(routed.taskId, async () => {});
  const notice = await box.claim(addr, "mcp");
  assert.equal(notice?.receiptForTaskId, routed.taskId);
  assert.equal(notice?.references, undefined);
  assert.doesNotMatch(notice!.content, /UNRELATED|OLD/);
});

test("写请求同号并发只入队一次，重启不重新投递，异号同正文仍合法", async t => {
  const dir = home(t), key = randomUUID();
  let srv = await server(dir);
  try {
    const args = { ...ask, chainId: randomUUID() };
    const send = () => srv.call("roamer_ask", args, key);
    const [a,b] = await Promise.all([send(), send()]);
    assert.equal(a.taskId,b.taskId);
    assert.equal((await srv.box.list()).length, 1);
    await assert.rejects(srv.call("roamer_ask", { ...args, prompt: "different" }, key));
    await srv.close();
    srv = await server(dir);
    await assert.rejects(send(), /重复|核对/);
    const original = await srv.box.list();
    assert.deepEqual(original.map(x => [x.id, x.hopCount]), [[a.taskId, 1]]);
    const another = await srv.call("roamer_ask", args);
    assert.notEqual(another.taskId, a.taskId);
    assert.equal((await srv.box.list()).length, 2);
  } finally { await srv.close(); }
});

test("领取请求丢回包：重启后原请求不能顺走下一条，撤销授权后不能命中旧回包", async t => {
  const dir = home(t), key = randomUUID();
  let srv = await server(dir);
  try {
    for (const content of ["A", "B"]) await srv.box.enqueue({ ...addr, content }, "web");
    const claim = () => srv.call("roamer_standby", { ...args, mode: "check" }, key);
    assert.equal((await claim()).item.content, "A");
    assert.equal((await claim()).item.content, "A");
    await srv.gateway.updateConfig({ allowInjection: false }, srv.url);
    await assert.rejects(claim(), /未授权|未在主程序/);
    await srv.close();
    srv = await server(dir);
    await assert.rejects(claim(), /重复|核对/);
    assert.equal((await srv.call("roamer_standby", { ...args, mode: "check" })).item.content, "B");
  } finally { await srv.close(); }
});

test("请求指定回执地址需要已授权可读的目标，丢失交接不猜测备用接收者", async t => {
  const dir = home(t);
  const { call, close, box } = await server(dir);
  t.after(close);
  await assert.rejects(call("roamer_ask", { ...ask, replyTo: { ...args, source: "claude" } }), /授权/);
  await assert.rejects(call("roamer_ask", { ...ask, replyTo: args }), /核对/);
  assert.equal((await box.list()).length, 0);
});

for (const name of ["roamer_ask", "roamer_standby"]) {
  test(`真实 stdio 桥：${name} 丢失响应后不能透明重放`, async t => {
    const dir = home(t);
    let effects = 0;
    const upstream = createServer(async (req, res) => {
      if (req.method === "GET") {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(": waiting\n\n");
        return;
      }
      if (req.method !== "POST") { res.end(); return; }
      let body = "";
      for await (const data of req) body += data;
      const rpc = JSON.parse(body);
      if (rpc.method === "initialize") res.setHeader("mcp-session-id", randomUUID());
      if (rpc.method === "tools/call") { effects++; res.destroy(); return; }
      res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result: { protocolVersion: "2025-11-25" } }));
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    t.after(() => { upstream.closeAllConnections(); upstream.close(); });
    const endpoint = upstream.address();
    assert.ok(endpoint && typeof endpoint !== "string");
    const bridge = spawn(process.execPath, [path.resolve("dist/server/mcp.mjs")], {
      windowsHide: true, cwd: dir, timeout: 8000,
      env: { ...process.env, ARCHIVE_DATA_DIR: dir, ARCHIVE_MCP_URL: `http://127.0.0.1:${endpoint.port}/mcp` },
    });
    let stdout = "";
    bridge.stderr.resume();
    bridge.stdout.setEncoding("utf8").on("data", s => { stdout += s; });
    const closed = once(bridge, "close");
    bridge.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
      name, arguments: name === "roamer_ask" ? ask : { ...args, mode: "check" },
    } }) + "\n");
    assert.equal((await closed)[0], 0);
    assert.equal(effects, 1);
    assert.match(JSON.parse(stdout).error.message, /核对/);
  });
}
