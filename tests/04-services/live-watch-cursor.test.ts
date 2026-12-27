import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { liveUpdate, messageCursor } from "../../server/live";
import { LocalMetaStore } from "../../server/meta-store";
import { readConversationForMcp, listConversationsForMcp } from "../../server/services/archive-query-service";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";

const id = "12345678-1234-1234-1234-123456789012";
const segment = "31234567-1234-1234-1234-123456789012";
const timestamp = "2026-01-01T00:00:01.000Z";
const codexUser = (text: string) => ({ type: "response_item", timestamp, payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } });
const claudeUser = (text: string) => ({ type: "user", timestamp, message: { role: "user", content: text } });
const fixtures = {
  codex: {
    file: `sessions/2026/01/01/rollout-${id}.jsonl`, uri: `codex://threads/${id}`,
    first: [{ type: "session_meta", timestamp, payload: { id } }, codexUser("one")],
    call: { type: "response_item", timestamp, payload: { type: "function_call", name: "test", call_id: "c" } },
    output: { type: "response_item", timestamp, payload: { type: "function_call_output", call_id: "c", output: "result" } },
    done: { type: "event_msg", timestamp, payload: { type: "task_complete" } },
    next: codexUser("two"),
  },
  claude: {
    file: `projects/test/${id}.jsonl`, uri: `claude://sessions/${id}`,
    first: [claudeUser("one")],
    call: { type: "assistant", timestamp, message: { id: "a", stop_reason: "tool_use", content: [{ type: "tool_use", id: "c", name: "Bash", input: {} }] } },
    output: { type: "user", timestamp, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "c", content: "result" }] } },
    done: { type: "assistant", timestamp, message: { id: "b", stop_reason: "end_turn", content: [{ type: "text", text: "ok" }] } },
    next: claudeUser("two"),
  },
  antigravity: {
    file: `brain/${id}/.system_generated/logs/transcript.jsonl`, uri: `conversation://${id}`,
    first: [{ type: "USER_INPUT", content: "one" }],
    call: { type: "PLANNER_RESPONSE", tool_calls: [{ name: "run_command", args: { CommandLine: "echo ok" } }] },
    output: { type: "GENERIC", content: "result" },
    done: { type: "PLANNER_RESPONSE", content: "ok" },
    next: { type: "USER_INPUT", content: "two" },
  },
};
function append(file: string, ...lines: object[]) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n") + "\n");
}
for (const source of ["antigravity", "codex", "claude"] as const) {
  test(`${source} 追加写入、同轮工具输出、增量游标和活动状态`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-live-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
      configStore: new SourceConfigStore(dir), metaStore: new LocalMetaStore(dir),
      env: { AGY_DIR: dir, CLAUDE_HOME: dir, CODEX_HOME: dir },
    });
    const scope = { registry, allowedSourceIds: [source], privacy: { allowArchived: false, allowInternal: false, allowThoughts: false } };
    const f = fixtures[source];
    const file = path.join(dir, f.file);
    const instance = registry.getEnabledInstance(source)!;
    assert.equal((await instance.listConversations()).items.length, 0);
    append(file, ...f.first);
    const options = { source, idOrUri: f.uri, includeToolCalls: true, live: true };
    const read = (cursor = {}) => readConversationForMcp(scope, { ...options, ...cursor });
    const one = await read();
    assert.equal(one.activityState, "writing");
    assert.equal(one.messages[0].text, "one");
    append(file, f.call);
    const pending = await read(one.nextCursor);
    assert.equal(pending.activityState, "waiting_tool");
    assert.equal(pending.messages.length, 1);
    const fifteenSecAgo = new Date(Date.now() - 15_000);
    fs.utimesSync(file, fifteenSecAgo, fifteenSecAgo);
    assert.equal((await read()).activityState, "waiting_tool");
    const longAgo = new Date(Date.now() - 200_000);
    fs.utimesSync(file, longAgo, longAgo);
    assert.equal((await read()).activityState, "idle");
    const now = new Date();
    fs.utimesSync(file, now, now);
    const before = await instance.getConversation(id);
    assert.ok(before);
    append(file, f.output);
    const updated = await read(pending.nextCursor);
    assert.equal(updated.messages.length, 1);
    assert.equal(updated.messages[0].id, pending.messages[0].id);
    assert.match(JSON.stringify(updated.messages), /result/);
    const after = await instance.getConversation(id);
    assert.ok(after);
    const delta = liveUpdate(after, messageCursor(before.messages.at(-1)));
    assert.equal(delta.replaceFrom, 1);
    assert.equal(delta.patch?.messages.length, 1);
    assert.equal(liveUpdate(after, delta.cursor).patch, undefined);
    assert.deepEqual((await read(updated.nextCursor)).messages, []);
    append(file, f.done);
    assert.equal((await read()).activityState, "idle");
    assert.equal((await listConversationsForMcp(scope, { source, live: true })).conversations[0]?.activityState, "idle");
    if (source === "codex") {
      const nextSegment = file.replace(".jsonl", `_${segment}.jsonl`);
      append(nextSegment, { type: "session_meta", timestamp, payload: { id: segment, history_base: { thread_id: id } } }, f.next);
    } else append(file, f.next);
    const two = await read({ sinceTurn: 1 });
    assert.deepEqual(two.returnedTurnNumbers, [2]);
    assert.equal(two.messages[0].text, "two");
    assert.equal(two.activityState, "writing");
    assert.ok(Date.parse(two.lastActivityAt));
    if (source === "codex") {
      assert.equal(two.segmentCount, 2);
      const second = file.replace(".jsonl", `_${segment}.jsonl`);
      fs.utimesSync(second, new Date(0), new Date(0));
      assert.equal((await read()).activityState, "idle");
      append(path.join(dir, `thread-writer-locks/${id}.lock`), {});
      assert.equal((await read()).activityState, "writing");
      append(second, { type: "event_msg", timestamp, payload: { type: "turn_aborted" } });
      assert.equal((await read()).activityState, "idle");
    }
  });
}
