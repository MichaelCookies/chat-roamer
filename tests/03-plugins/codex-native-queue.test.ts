import assert from "node:assert/strict";
import test from "node:test";
import { buildNativeQueuePlan, parseNativeQueueReceipt } from "../../plugins/codex/index";

const ctx = { manifest: { cli: { commandKey: "codex" } } } as any;
const refusal = {
  targetConversationId: "thread-123", text: "probe: native queue", exitCode: 1,
  diagnostic: "Error: thread/resume: thread/resume failed: thread thread-123 already has an active writer (code -32600)",
};

test("只有目标会话明确拒绝恢复时才排队，不恢复、不抢占、不按界面文案猜测", () => {
  assert.deepEqual(buildNativeQueuePlan(ctx, refusal), {
    commandKey: "codex",
    args: ["queue", "--thread", "thread-123", "--message", refusal.text],
  });
  for (const patch of [
    { targetConversationId: "" }, { targetConversationId: "thread-456" }, { exitCode: 0 }, { text: "  " },
    { diagnostic: "另一个 Codex 进程正在占用此会话" }, { diagnostic: "already has an active writer" },
    { diagnostic: refusal.diagnostic.replace("thread/resume", "turn/start") },
    { diagnostic: refusal.diagnostic.replace("-32600", "-1") },
  ]) assert.equal(buildNativeQueuePlan(ctx, { ...refusal, ...patch }), null);
  assert.throws(() => buildNativeQueuePlan(ctx, { ...refusal, text: "长".repeat(32000) }), /过长/);
});

test("原生队列回执须唯一且指向同一会话，不能凭退出码、模糊匹配或另一会话的回执确认", () => {
  const parse = (stdout: string) => parseNativeQueueReceipt(ctx, { targetConversationId: "thread-123", stdout });
  const ack = "Queued message q-1 for thread thread-123.\r\n";
  assert.deepEqual(parse(ack), { queueId: "q-1" });
  for (const s of ["", "OK", "warning: " + ack, ack + ack, ack.replace("123", "456"), ack.replace("q-1", "")]) {
    assert.equal(parse(s), null);
  }
});
