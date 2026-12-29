import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { mailText, MailboxEngine } from "../../core/mailbox-engine";
import { CliResumeFailure } from "../../core/cli-output";
import { isPendingMail } from "../../shared/mail-status";
import { CliSupervisor } from "../../core/cli-supervisor";
import { CollabTaskService } from "../../server/services/collab-task-service";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { builtinHost } from "../support/builtin-plugins";

const target = { targetSource: "codex", targetConversationId: "thread-b" };
const caller = { targetSource: "antigravity", targetConversationId: "thread-a" };
const input = { ...target, content: "test", maxHops: 10 };
const replyTo = { replyToSource: caller.targetSource, replyToConversationId: caller.targetConversationId };
function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-settle-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, box: new MailboxEngine(dir, builtinHost) };
}

for (const by of ["mcp", "stop", "user_prompt_submit"] as const) {
  test(`${by} 领取只证明交接，不伪造执行完成时间`, async t => {
    const { box } = fixture(t);
    const task = await box.enqueue({ ...input, deliveryMode: "wake_on_stop" }, "web");
    const receipt = await box.claim(target, by);
    assert.equal(receipt?.id, task.id);
    assert.equal(receipt?.completedAt, undefined);
    assert.equal(receipt?.executionPhase, "claimed");
    assert.ok(receipt?.deliveredAt);
    assert.equal(await box.claim(target, by), null);
  });
}

test("外部操作发生后执行器报错：不能自动重发，人工结案不冒充 CLI", async t => {
  const { dir, box } = fixture(t);
  const task = await box.enqueue(input, "mcp");
  let writes = 0;
  await assert.rejects(box.resume(task.id, async () => { writes++; throw Error("lost result"); }), /lost result/);
  const fresh = new MailboxEngine(dir, builtinHost);
  assert.equal(await fresh.claim(target, "mcp"), null);
  await assert.rejects(fresh.resume(task.id, async () => { writes++; }), /核对/);
  assert.equal(writes, 1);
  const done = await fresh.resolveReview(task.id, "done");
  assert.equal(done.executionPhase, "reviewed");
  assert.notEqual(done.deliveredBy, "cli");
});

test("保存结果跨越内外两层重试时，轮询不能把正在结算的执行误恢复为中断", async t => {
  const { dir, box } = fixture(t);
  const mail = await box.enqueue(input, "web");
  const rename = fsp.rename;
  let attempts = 0, runs = 0, receipts = 0;
  box.onRunDelivered(() => receipts++);
  t.mock.method(fsp, "rename", async (src: string, dest: string) => {
    if (dest === path.join(dir, "mailbox.json") && JSON.parse(fs.readFileSync(src, "utf8")).items[0].status === "delivered") {
      if (++attempts <= 4) throw Object.assign(Error("busy"), { code: "EBUSY" });
    }
    await rename(src, dest);
  });
  const completing = box.resume(mail.id, async () => { runs++; });
  for (let i = 0; i < 300 && !attempts; i++) await wait(3);
  assert.ok(attempts);
  const polling = box.list();
  await polling;
  assert.equal((await completing).status, "delivered");
  assert.equal((await box.list())[0].status, "delivered");
  assert.deepEqual([runs, receipts, attempts], [1, 1, 5]);
});

test("无回信地址时，即使只有一个待命会话也不能把它当发起方", async t => {
  const { dir, box } = fixture(t);
  const registry = new SourcePluginRegistry([], { dataDir: dir });
  const svc = new CollabTaskService({ registry, mailbox: box, allowAutoCallback: () => true });
  t.after(async () => { await svc.shutdown(); registry.pluginHost.dispose(); });
  const controller = new AbortController();
  const waiting = box.waitForClaim(caller, { timeoutMs: 3000, signal: controller.signal });
  try {
    await wait(15);
    assert.equal(box.listStandbySessions().length, 1);
    const task = await box.enqueue(input, "mcp");
    await box.resume(task.id, async () => {});
    await wait(180);
    assert.equal((await box.list()).length, 1);
  } finally { controller.abort(); await waiting; }
});

test("同一链并行的任务分别回执，与任务结算同时落盘，不靠最新轮次或链内其他消息判别", async t => {
  const { dir, box } = fixture(t);
  const registry = new SourcePluginRegistry([], { dataDir: dir });
  const svc = new CollabTaskService({ registry, mailbox: box, allowAutoCallback: () => true });
  t.after(async () => { await svc.shutdown(); registry.pluginHost.dispose(); });
  const a = await box.enqueue({ ...input, ...replyTo }, "mcp");
  const b = await box.enqueue({ ...input, ...replyTo, targetConversationId: "thread-c", chainId: a.chainId }, "mcp");
  await box.enqueue({ ...caller, content: "无关普通留言", chainId: a.chainId, maxHops: 10 }, "mcp");
  await Promise.all([a,b].map(x => box.resume(x.id, async () => {})));
  const reloaded = new MailboxEngine(dir, builtinHost);
  const notifications = (await reloaded.list()).filter(x => x.targetConversationId === caller.targetConversationId && x.content !== "无关普通留言");
  assert.equal(notifications.length, 2);
  for (const task of [a,b]) {
    const matched = notifications.filter(x => x.content.includes(task.id));
    assert.equal(matched.length, 1);
    assert.equal(matched[0].references, undefined);
    assert.equal(matched[0].chainId, task.chainId);
  }
});

test("旧盘中曾经执行报错的 queued 不再被 Hook 领取或绕过复核合并发送", async t => {
  const { dir, box } = fixture(t);
  const failed = await box.enqueue(input, "mcp");
  const file = path.join(dir, "mailbox.json");
  fs.writeFileSync(file, JSON.stringify({ version: 1, items: [{ ...failed, lastError: "late failure" }] }));
  const fresh = new MailboxEngine(dir, builtinHost);
  assert.equal(await fresh.claim(target, "user_prompt_submit"), null);
  const next = await fresh.enqueue(input, "web");
  await assert.rejects(fresh.mergeAndStartRun([failed.id, next.id], async () => {}));
  assert.equal(await fresh.recoverStaleRunning(), 1);
  assert.equal((await fresh.list()).find(x => x.id === failed.id)?.executionPhase, "needs_review");
});

test("产生通知失败不否定原任务；已撤销的通知路由不再写回执", async t => {
  const { box } = fixture(t);
  let count = 0;
  for (const expected of ["failed", "withheld"]) {
    box.setReceiptPlanner(() => {
      if (expected === "failed") throw Error("fixture notification failure");
      return undefined;
    });
    const task = await box.enqueue({ ...input, ...replyTo }, "mcp");
    const ended = await box.resume(task.id, async () => { count++; });
    assert.equal(ended.receiptStatus, expected);
    assert.equal(ended.executionPhase, "runner_finished");
    assert.equal(await box.claim(caller, "mcp"), null);
  }
  assert.equal(count, 2);
});


const refusal = new CliResumeFailure("翻译后的错误不参与分流", 1,
  "Error: thread/resume: thread/resume failed: thread thread-b already has an active writer (code -32600)");
function queueFixture(t: TestContext, error: Error, stdout: string, ok = true) {
  const { dir, box } = fixture(t);
  const calls: Array<{ commandKey: string; args: string[] }> = [];
  const registry = new SourcePluginRegistry([], {
    dataDir: dir, pluginHost: builtinHost,
    cliQueryRunner: async req => {
      calls.push({ commandKey: req.commandKey, args: req.args });
      return { ok, exitCode: ok ? 0 : 1, stdout, stderr: "" };
    },
  });
  const cli = new CliSupervisor(async () => { throw error; });
  const service = new CollabTaskService({ registry, mailbox: box, cli });
  t.after(() => service.shutdown());
  return { dir, box, calls, execute: service.executeWithNativeFallback.bind(service) };
}

const ack = "Queued message native-q-1 for thread thread-b.\n";
test("原生交接只换通道，保留消息封装、引用、链信息及持久回执，不宣称执行结束", async t => {
  const { dir, box, calls, execute } = queueFixture(t, refusal, ack);
  const task = await box.enqueue({ ...input, originLabel: "手动追加", content: "中文\n第二行",
    references: [{ source: "antigravity", conversationId: "thread-a", title: "参考对话", turns: [1, 3] }],
  }, "web");
  const settled = await box.resume(task.id, execute);
  assert.equal(settled.status, "delivered");
  assert.equal(settled.executionPhase, "native_queued");
  assert.equal(settled.deliveredBy, "native_queue");
  assert.equal(settled.completedAt, undefined);
  assert.ok(settled.deliveredAt);
  assert.equal(isPendingMail(settled), false);
  assert.deepEqual(calls, [{ commandKey: "codex", args: ["queue", "--thread", "thread-b", "--message", mailText(task)] }]);
  const text = calls[0].args.at(-1)!;
  assert.ok(text.includes(`【会话漫游机 / 手动追加】chainId=${task.chainId} hopCount=0 maxHops=10`));
  assert.ok(text.includes('conversationId="thread-a", turns=[1,3]'));
  const reloaded = new MailboxEngine(dir, builtinHost);
  const history = await reloaded.list();
  assert.equal(history.length, 1);
  assert.equal(history[0].id, task.id);
  assert.equal(history[0].nativeQueueId, "native-q-1");
  assert.equal(history[0].executionPhase, "native_queued");
  assert.equal(await reloaded.claim(target, "mcp"), null);
  await assert.rejects(reloaded.resume(task.id, execute));
  assert.equal(calls.length, 1);
});

test("交接确认不能产生虚假的执行结束回执", async t => {
  const { box, execute } = queueFixture(t, refusal, ack);
  box.setReceiptPlanner(() => "执行已结束");
  const task = await box.enqueue({ ...input, ...replyTo }, "mcp");
  const result = await box.resume(task.id, execute);
  assert.equal(result.receiptStatus, "withheld");
  assert.equal(await box.claim(caller, "mcp"), null);
  assert.equal((await box.list()).length, 1);
});

test("错误文案不能触发重发，交接无确认时保留原任务待核对，不自动重试", async t => {
  for (const [err, out, ok, count] of [
    [Error("另一个 Codex 进程正在占用此会话"), ack, true, 0],
    [new CliResumeFailure("失败", 1, "already has an active writer"), ack, true, 0],
    [refusal, "", true, 1], [refusal, ack.replace("thread-b", "thread-c"), true, 1], [refusal, ack, false, 1],
  ] as const) {
    const { box, calls, execute } = queueFixture(t, err, out, ok);
    const task = await box.enqueue(input, "web");
    await assert.rejects(box.resume(task.id, execute));
    await box.drainExecutions();
    const [item] = await box.list();
    assert.equal(item.status, "needs_review");
    assert.equal(item.deliveredAt, undefined);
    assert.equal(item.nativeQueueId, undefined);
    assert.equal(calls.length, count);
  }
});
