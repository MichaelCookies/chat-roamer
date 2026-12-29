import { builtinHost } from "../support/builtin-plugins";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { CliOutputReader } from "../../core/cli-output";
import { AGY_CLI_OUTPUT_SPEC } from "../../plugins/antigravity/index";
import { extractConversationIdFromLine, formatCliExitError, runCliCreate } from "../../core/cli-supervisor";
import { MailboxEngine, normalizeCwd } from "../../core/mailbox-engine";
import { PluginHost } from "../../core/plugin-host";
import { isAutoClaimableMail, isMailNeedsReview, matchesMailAddress } from "../../shared/mail-status";
import type { ContextMail } from "../../shared/types";

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-create-"));
  const box = new MailboxEngine(root, builtinHost);
  const file = path.join(root, "mailbox.json");
  const read = (): ContextMail[] => JSON.parse(fs.readFileSync(file, "utf8")).items;
  const input = { targetSource: "antigravity", targetCwd: root, content: "仅用于新会话" };
  const addr = { targetSource: input.targetSource, targetCwd: root, targetConversationId: "existing-id" };
  t.after(async () => {
    await box.drainExecutions();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, file, box, input, addr, read };
}

function gate() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

test("旧版新建任务即使已过期也不会被同目录 Hook、MCP pull/wait 认领，重启时幂等迁移", async t => {
  const { box, root, file, addr, input, read } = fixture(t);
  const base = await box.enqueue({ ...input, deliveryMode: "wake_on_stop" }, "web");
  const legacy = { ...base, isNewConversation: true, expiresAt: new Date(0).toISOString(), lastError: "bad flags" };
  const bound = { ...legacy, id: "bound", targetConversationId: "old-id", expiresAt: base.expiresAt };
  assert.ok(isMailNeedsReview(legacy));
  assert.equal(isAutoClaimableMail(legacy), false);
  assert.equal(matchesMailAddress(legacy, { ...addr, targetCwd: normalizeCwd(root) }), false);
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [legacy, bound] }));
  const restarted = new MailboxEngine(root, builtinHost);
  for (const by of ["pre_invocation", "stop", "mcp"] as const) {
    assert.equal(await restarted.claim({ ...addr, workspacePaths: [root] }, by), null);
    assert.equal(await restarted.claim({ ...addr, targetConversationId: "old-id" }, by), null);
  }
  assert.equal((await restarted.waitForClaim(addr, { timeoutMs: 0 })).item, null);
  assert.equal(read().length, 2);
  assert.equal(await restarted.recoverStaleRunning(), 2);
  assert.equal(await restarted.recoverStaleRunning(), 0);
  for (const item of read()) {
    assert.equal(item.status, "needs_review");
    assert.equal(item.interruptedReason, legacy.lastError);
    assert.equal(item.content, input.content);
  }
  assert.equal(await restarted.hasUnresolvedReviewForTarget({ ...addr, targetCwd: normalizeCwd(root) }), false);
  assert.equal(await restarted.hasUnresolvedReviewForTarget({ ...addr, targetConversationId: "old-id" }), true);
  const normal = await restarted.enqueue({ ...input, content: "普通工作区投递", deliveryMode: "wake_on_stop" }, "web");
  assert.equal((await restarted.claim(addr, "stop"))?.id, normal.id);
});

test("普通 Web、MCP、结对入口均不能设置新建标记", async t => {
  const { box, input, addr } = fixture(t);
  const fake = { ...input, isNewConversation: true };
  for (const origin of ["web", "mcp"] as const) {
    const item = await box.enqueue(fake, origin);
    assert.equal(item.isNewConversation, undefined);
    assert.equal((await box.claim(addr, "mcp"))?.id, item.id);
  }
  const pair = await box.enqueuePair(fake, { ...fake, targetCwd: undefined, targetConversationId: "second-id" });
  assert.equal(pair.standby.isNewConversation, undefined);
  assert.equal(pair.pairing.isNewConversation, undefined);
});

test("MCP 待命过程中出现新建失败和旧版排队记录，唤醒只交付普通工作区消息", async t => {
  const { box, addr, input, read, file } = fixture(t);
  const waiting = box.waitForClaim(addr, { timeoutMs: 5000, pollMs: 30 });
  const deadline = Date.now() + 2000;
  while (!box.listStandbySessions().some(s => s.state === "waiting") && Date.now() < deadline) await wait(10);
  assert.ok(box.listStandbySessions().some(s => s.state === "waiting"));
  await assert.rejects(box.enqueueAndStartCreate(input, "web", async () => { throw new Error("bad flags"); }), /bad flags/);
  const [failed] = read();
  assert.equal(failed.status, "needs_review");
  assert.equal(failed.lastError, "bad flags");
  assert.equal(failed.interruptedReason, failed.lastError);
  assert.equal(failed.content, input.content);
  const doc = JSON.parse(fs.readFileSync(file, "utf8"));
  doc.items.push({ ...failed, status: "queued", id: "legacy", interruptedAt: undefined });
  fs.writeFileSync(file, JSON.stringify(doc));
  box.notifyPolicyChanged();
  await wait(100);
  const normal = await box.enqueue({ ...input, content: "普通消息" }, "web");
  assert.equal((await waiting).item?.id, normal.id);
  assert.equal(read().find(m => m.id === "legacy")?.status, "queued");
});

test("绑定提交失败不向前端泄露内存 ID，结算保留原文和错误", async t => {
  const { box, input, file, read } = fixture(t);
  const rename = fsp.rename;
  t.mock.method(fsp, "rename", async (from: string, to: string) => {
    if (to === file && JSON.parse(fs.readFileSync(from, "utf8")).items[0].targetConversationId) throw new Error("disk failure");
    return rename(from, to);
  });
  await assert.rejects(box.enqueueAndStartCreate(input, "web", async (_, onId) => onId("not-committed")), /ID 未能保存/);
  const [item] = read();
  assert.equal(item.status, "needs_review");
  assert.equal(item.targetConversationId, undefined);
  assert.match(item.lastError!, /ID 未能保存/);
  assert.equal(item.content, input.content);
});

test("ID 落盘阻塞时 HTTP 首等仅返回 item，成功提交后才能结算", async t => {
  const { box, input, file, read } = fixture(t);
  const writing = gate(), release = gate();
  const rename = fsp.rename;
  t.mock.method(fsp, "rename", async (from: string, to: string) => {
    if (to === file && JSON.parse(fs.readFileSync(from, "utf8")).items[0].targetConversationId) {
      writing.open();
      await release.promise;
    }
    return rename(from, to);
  });
  const pending = box.enqueueAndStartCreate(input, "web", async (_, onId) => {
    onId("after-commit");
    onId("second-id");
  }, 40);
  try {
    await writing.promise;
    const result = await pending;
    assert.deepEqual(Object.keys(result), ["item"]);
    assert.equal(result.item.targetConversationId, undefined);
    const [current] = read();
    assert.equal(current.id, result.item.id);
    assert.equal(current.status, "running");
    assert.equal(current.targetConversationId, undefined);
  } finally { release.open(); }
  await box.drainExecutions();
  assert.equal(read()[0].targetConversationId, "after-commit");
  assert.equal(read()[0].status, "delivered");
});

test("超时后迟到 ID 仍可绑定，退出成功却无 ID 时待核对，结束后的回调无效", async t => {
  const { box, input, read } = fixture(t);
  const release = gate();
  const result = await box.enqueueAndStartCreate(input, "web", async (_, onId) => {
    await release.promise;
    onId("late-id");
  }, 20);
  release.open();
  assert.equal(result.conversationId, undefined);
  await box.drainExecutions();
  assert.equal(read().find(m => m.id === result.item.id)?.targetConversationId, "late-id");
  let late!: (id: string) => void;
  await assert.rejects(box.enqueueAndStartCreate(input, "web", async (_, onId) => { late = onId; }), /未收到会话 ID/);
  late("too-late");
  await box.drainExecutions();
  assert.equal(read()[1].status, "needs_review");
  assert.equal(read()[1].targetConversationId, undefined);
});

for (const change of ["attemptId", "status"]) {
  test(`1.2.1 旧回调不能写入已更换 ${change} 的任务`, async t => {
    const { box, input, read, file } = fixture(t);
    await assert.rejects(box.enqueueAndStartCreate(input, "web", async (mail, onId) => {
      const current = { ...mail, [change]: change === "status" ? "cancelled" : "new-attempt" };
      fs.writeFileSync(file, JSON.stringify({ version: 1, items: [current] }));
      onId("stale-id");
    }), /ID 未能保存/);
    assert.equal(read()[0].targetConversationId, undefined);
    assert.equal(read()[0][change as "attemptId" | "status"], change === "status" ? "cancelled" : "new-attempt");
  });
}

test("仅在协议规定的事件或完整旧版诊断行中读取 ID", () => {
  for (const event of [
    { event: "init", conversation_id: "real-id" },
    { type: "init", session_id: "real-id" },
    { type: "system", subtype: "init", conversation_id: "real-id" },
    { event: "result", conversation_id: "real-id", status: "success" },
    { type: "result", result: { conversation_id: "real-id" } },
    { result: { conversation_id: "real-id" } },
  ]) assert.equal(extractConversationIdFromLine(AGY_CLI_OUTPUT_SPEC, JSON.stringify(event)), "real-id");
  for (const fake of [
    "正文里 Started conversation_id: wrong-id", "session_id: wrong-id more text",
    '{"event":"message","text":"conversation_id: wrong-id"}',
    '{"type":"message","conversation_id":"wrong-id"}',
    '{"type":"tool","result":{"conversation_id":"wrong-id"}}',
    '{"event":"init","conversation_id":"wrong-id"',
    '{"type":"system","subtype":"info","session_id":"wrong-id"}',
  ]) assert.equal(extractConversationIdFromLine(AGY_CLI_OUTPUT_SPEC, fake), undefined, fake);
});

test("跨块 UTF-8、超长行整行丢弃、超 1MB 后仍捕获无换行结果事件", () => {
  const ids: string[] = [];
  const output = new CliOutputReader(AGY_CLI_OUTPUT_SPEC, id => ids.push(id));
  output.write(Buffer.from('{"event":"init","conversation_id":"fake-id"}' + " ".repeat(16384)));
  output.write(Buffer.from("Started session_id: other-id\r\n"));
  assert.deepEqual(ids, []);
  output.write(Buffer.from('{"event":"init","conversation_id":"real-id"}\r\n'));
  assert.deepEqual(ids, ["real-id"]);
  output.write(Buffer.alloc(1024 * 1024 + 1, 65));
  output.write(Buffer.from("\n"));
  const tail = Buffer.from(JSON.stringify({ event: "result", result: {
    status: "error", conversation_id: "real-id", error: { message: "中文失败 🧪" },
  } }));
  for (const byte of tail) output.write(Buffer.from([byte]));
  assert.deepEqual(output.end(), { id: "real-id", error: "中文失败 🧪" });
  assert.deepEqual(ids, ["real-id"]);
  const last = new CliOutputReader(AGY_CLI_OUTPUT_SPEC);
  last.write(Buffer.from('{"event":"result","conversation_id":"final-id","status":"success"}'));
  assert.equal(last.end().id, "final-id");
  const conflict = new CliOutputReader(AGY_CLI_OUTPUT_SPEC);
  conflict.write(Buffer.from('{"event":"init","conversation_id":"original-id"}\n{"type":"result","conversation_id":"other-id"}'));
  assert.match(conflict.end().error!, /ID 不一致/);
});

test("CLI 摘要保留退出码和操作，优先结构化错误，过滤 Usage、ANSI、敏感字段与超长文本", () => {
  const stderr = "\x1b[31mError: unknown flag -m\x1b[0m\r\nUsage:\r\n  usage Show account quota usage";
  assert.equal(formatCliExitError(2, stderr, [], "create"), "新建对话失败（退出码 2）：Error: unknown flag -m");
  assert.equal(formatCliExitError(2, stderr, [], "resume"), "本地助手续跑失败（退出码 2）：Error: unknown flag -m");
  const structured = formatCliExitError(1, 'plain line\n{"error":{"message":"access denied"}}', [], "create");
  assert.equal(structured, "新建对话失败（退出码 1）：access denied");
  const mapped = formatCliExitError(1, stderr, [{ contains: "unknown flag", message: "参数错误（消息已保留）" }], "create");
  assert.equal(mapped, "新建对话失败（退出码 1）：参数错误");
  const multi = formatCliExitError(1, "notice\nError: mapped\nUsage:\nother", [
    { contains: "other", message: "不应匹配帮助文本" }, { contains: "mapped", message: "映射生效" },
  ]);
  assert.equal(multi, "本地助手续跑失败（退出码 1）：映射生效");
  const masked = formatCliExitError(3, "Error: api_key=abc-secret Authorization: Bearer private-token -p private-input", [], "create");
  assert.doesNotMatch(masked, /abc-secret|private-token|private-input|消息已保留|续跑/);
  assert.ok(formatCliExitError(2, "x".repeat(1000), []).length < 270);
});

// 仅使用合成的命令名与临时脚本。即使找不到脚本，也不可能回退到真实助手命令。
function mockRunner(root: string, source: string, program: string) {
  const builtinDir = path.join(root, "builtin");
  const dir = path.join(builtinDir, source);
  fs.cpSync(path.resolve("dist/plugins", source), dir, { recursive: true });
  const manifestFile = path.join(dir, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
  manifest.cli = { commandKey: "mock-roamer-create" };
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const cmd = path.join(root, manifest.cli.commandKey);
  const file = process.platform === "win32" ? path.join(root, "fake.cjs") : cmd;
  fs.writeFileSync(file, `#!${process.execPath}\n${program}`, { mode: 0o700 });
  if (process.platform === "win32") fs.writeFileSync(`${cmd}.cmd`, '@node "%~dp0\\fake.cjs" %*\r\n');
  return new PluginHost({ builtinDir, dataDir: root });
}

for (const scenario of ["nonzero", "result-error", "missing-id", "preallocated", "success"] as const) {
  test(`1.2.1 模拟 CLI 新建进程 ${scenario} 与信箱结算`, async t => {
    const { root, input, read } = fixture(t);
    const source = scenario === "preallocated" ? "claude" : input.targetSource;
    const host = mockRunner(root, source, `
      const scenario = ${JSON.stringify(scenario)};
      if (scenario !== 'preallocated') {
        const at = process.argv.indexOf('--output-format');
        if (at < 0 || process.argv[at+1] !== 'stream-json' || process.argv.includes('--input-format')) throw Error('bad argv');
        console.log(JSON.stringify({event: 'message', text:'conversation_id: fake-id'}));
        if (scenario !== 'missing-id') console.log(JSON.stringify({event:'init',conversation_id:'real-id'}));
      }
      if (scenario === 'nonzero' || scenario === 'preallocated') {
        console.error('Error: invalid flag\\nUsage:\\n  usage Show account quota usage');
        process.exitCode = 2;
      } else if (scenario === 'result-error') {
        process.stdout.write(JSON.stringify({event:'result', status:'error', error:'late failure'}));
      } else if (scenario === 'success') {
        process.stdout.write(JSON.stringify({event:'result', status:'success', conversation_id:'real-id'}));
      }
    `);
    const box = new MailboxEngine(root, host);
    const previous = process.env.PATH;
    try {
      process.env.PATH = root;
      const creating = box.enqueueAndStartCreate({ ...input, targetSource: source }, "web", (item, onConversationId) =>
        runCliCreate(item, { host, cwd: root, idleTimeoutMs: 5000, onConversationId }));
      if (scenario === "missing-id") await assert.rejects(creating, /未收到会话 ID/);
      else {
        const response = await creating;
        assert.ok(response.conversationId);
        assert.equal(read()[0].targetConversationId, response.conversationId);
      }
      await box.drainExecutions();
      const [item] = read();
      assert.equal(item.content, input.content);
      assert.equal(item.status, scenario === "success" ? "delivered" : "needs_review");
      if (scenario === "preallocated" || scenario === "nonzero") assert.match(item.lastError!, /新建对话失败（退出码 2）：Error: invalid flag/);
      if (scenario === "result-error") assert.match(item.interruptedReason!, /late failure/);
      if (scenario === "missing-id") assert.equal(item.targetConversationId, undefined);
      else if (scenario !== "preallocated") assert.equal(item.targetConversationId, "real-id");
      if (scenario !== "success") {
        assert.equal(item.lastError, item.interruptedReason);
        assert.equal(await box.claim({ targetSource: source, targetConversationId: item.targetConversationId ?? "other-id", targetCwd: root }, "mcp"), null);
      }
    } finally {
      if (previous === undefined) delete process.env.PATH;
      else process.env.PATH = previous;
      await box.drainExecutions();
      host.dispose();
    }
  });
}
