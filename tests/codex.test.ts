import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyCodexThreadKind,
  parseCodexRolloutEvents,
  parseCodexThreadLink,
} from "../shared/providers/codex-parser";
import { CodexArchiveInstance } from "../server/providers/codex";
import { LocalMetaStore } from "../server/meta-store";

test("parseCodexThreadLink parses codex URIs, markdown links, and bare UUIDs", () => {
  const id = "01a1912a-8cfa-7640-b8bd-93eca615f782";
  assert.equal(parseCodexThreadLink(`codex://threads/${id}`), id);
  assert.equal(
    parseCodexThreadLink(`[RK3576 SDK](codex://threads/${id})`),
    id,
  );
  assert.equal(parseCodexThreadLink(id.toUpperCase()), id);
  assert.equal(parseCodexThreadLink("not-a-thread-id"), null);
});

test("classifyCodexThreadKind distinguishes user, subagent, and guardian threads", () => {
  assert.deepEqual(classifyCodexThreadKind("vscode", "user"), { kind: "user" });
  assert.deepEqual(
    classifyCodexThreadKind(
      { subagent: { other: "guardian" } },
      "guardian_review",
    ),
    { kind: "guardian" },
  );
  assert.deepEqual(
    classifyCodexThreadKind(
      {
        subagent: {
          thread_spawn: {
            parent_thread_id: "01a098c4-187e-7a62-8277-38e47f2d54c9",
            depth: 1,
          },
        },
      },
      "subagent",
    ),
    {
      kind: "subagent",
      parentThreadId: "01a098c4-187e-7a62-8277-38e47f2d54c9",
    },
  );
});

test("parseCodexRolloutEvents prunes edited branches via endOrdinalExclusive and deduplicates tool/chat events", () => {
  const seg1Lines = [
    JSON.stringify({
      ordinal: 0,
      timestamp: "2026-10-31T08:00:00Z",
      type: "session_meta",
      payload: {
        id: "01a1912a-8cfa-7640-b8bd-93eca615f782",
        cwd: "\\\\?\\C:\\dev\\demo",
      },
    }),
    JSON.stringify({
      ordinal: 1,
      timestamp: "2026-10-31T08:00:01Z",
      type: "turn_context",
      payload: { model: "gpt-6-sol", reasoning_effort: "medium" },
    }),
    JSON.stringify({
      ordinal: 2,
      timestamp: "2026-10-31T08:00:02Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "UserMessage",
          id: "u1",
          content: [{ type: "text", text: "第一轮主线提问" }],
        },
      },
    }),
    JSON.stringify({
      ordinal: 3,
      timestamp: "2026-10-31T08:00:03Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "CommandExecution",
          id: "c1",
          command: ["pwsh.exe", "-Command", "echo ok"],
          exit_code: 0,
          aggregated_output: "ok",
        },
      },
    }),
    JSON.stringify({
      ordinal: 4,
      timestamp: "2026-10-31T08:00:04Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "AgentMessage",
          id: "a1",
          content: [{ type: "Text", text: "第一轮主线回答" }],
        },
      },
    }),
    JSON.stringify({
      ordinal: 5,
      timestamp: "2026-10-31T08:01:00Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "UserMessage",
          id: "u-abandoned",
          content: [{ type: "text", text: "被编辑覆盖的旧提问" }],
        },
      },
    }),
  ];

  const seg2Lines = [
    JSON.stringify({
      ordinal: 5,
      timestamp: "2026-10-31T08:02:00Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "UserMessage",
          id: "u2",
          content: [{ type: "text", text: "编辑后的第二轮提问" }],
        },
      },
    }),
    JSON.stringify({
      ordinal: 6,
      timestamp: "2026-10-31T08:02:05Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "AgentMessage",
          id: "a2",
          content: [{ type: "Text", text: "第二轮正式回答" }],
        },
      },
    }),
  ];

  const detail = parseCodexRolloutEvents(
    [
      { segmentId: "seg1", lines: seg1Lines, endOrdinalExclusive: 5 },
      { segmentId: "seg2", lines: seg2Lines },
    ],
    { id: "01a1912a-8cfa-7640-b8bd-93eca615f782", title: "测试分页线程" },
  );

  assert.equal(detail.source, "codex");
  assert.equal(detail.cwd, "C:\\dev\\demo");
  assert.equal(detail.stats.turnCount, 2);
  assert.equal(detail.stats.toolCallCount, 1);
  assert.equal(detail.messages.length, 4);
  assert.equal(detail.messages[0].text, "第一轮主线提问");
  assert.equal(detail.messages[1].toolCalls?.[0].kind, "command");
  assert.equal(detail.messages[2].text, "编辑后的第二轮提问");
  assert.ok(!JSON.stringify(detail.messages).includes("被编辑覆盖的旧提问"));
});

test("CodexArchiveInstance uses isolated fixture for active, archived, subagent threads and enforces search visibility", async (t) => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), "codex-isolated-test-"));
  t.after(() => fs.rmSync(codexHome, { recursive: true, force: true }));

  const activeId = "01a1912a-8cfa-7640-b8bd-93eca615f782";
  const seg2Id = "01a1912a-8cfa-7640-b8bd-93eca615f799";
  const archivedId = "01a1912a-8cfa-7640-b8bd-93eca615f7aa";
  const subagentId = "01a1912a-8cfa-7640-b8bd-93eca615f7bb";

  const activeDir = path.join(codexHome, "sessions", "2026", "12", "14");
  const archivedDir = path.join(codexHome, "archived_sessions");
  fs.mkdirSync(activeDir, { recursive: true });
  fs.mkdirSync(archivedDir, { recursive: true });

  fs.writeFileSync(
    path.join(codexHome, "session_index.jsonl"),
    [
      JSON.stringify({ id: activeId, thread_name: "合成多段主线", updated_at: "2026-12-14T10:00:00Z" }),
      JSON.stringify({ id: archivedId, thread_name: "已归档秘密会话", updated_at: "2026-12-13T10:00:00Z" }),
    ].join("\n"),
    "utf-8",
  );

  fs.writeFileSync(
    path.join(activeDir, `rollout-2026-12-14T09-00-00-${activeId}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-14T09:00:00Z",
        type: "session_meta",
        payload: { id: activeId, cwd: "D:/repo/codex-demo", originator: "vscode" },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T09:00:01Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "第一段问题" }] } },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T09:00:02Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: "第一段回答" }] } },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T09:00:03Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n"),
    "utf-8",
  );

  fs.writeFileSync(
    path.join(activeDir, `rollout-2026-12-14T10-00-00-${activeId}_${seg2Id}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-14T10:00:00Z",
        type: "session_meta",
        payload: { id: seg2Id, history_base: { thread_id: activeId }, cwd: "D:/repo/codex-demo", originator: "vscode" },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T10:00:01Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "第二段续聊" }] } },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T10:00:02Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: "第二段完成" }] } },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T10:00:03Z",
        type: "event_msg",
        payload: { type: "task_complete" },
      }),
    ].join("\n"),
    "utf-8",
  );

  fs.writeFileSync(
    path.join(archivedDir, `rollout-2026-12-13T10-00-00-${archivedId}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-13T10:00:00Z",
        type: "session_meta",
        payload: { id: archivedId, cwd: "D:/repo/archived", originator: "vscode" },
      }),
      JSON.stringify({
        timestamp: "2026-12-13T10:00:01Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "归档内密语" }] } },
      }),
    ].join("\n"),
    "utf-8",
  );

  fs.writeFileSync(
    path.join(activeDir, `rollout-2026-12-14T09-30-00-${subagentId}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-14T09:30:00Z",
        type: "session_meta",
        payload: {
          id: subagentId,
          cwd: "D:/repo/internal",
          source: { subagent: { thread_spawn: { parent_thread_id: activeId, depth: 1 } } },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T09:30:01Z",
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "子智能体任务" }] } },
      }),
    ].join("\n"),
    "utf-8",
  );

  const instance = new CodexArchiveInstance(
    codexHome,
    new LocalMetaStore(path.join(codexHome, "meta.json")),
  );

  const list = await instance.listConversations({ refresh: true });
  assert.equal(list.source, "codex");
  assert.equal(list.counts?.active, 1);
  assert.equal(list.counts?.archived, 1);
  assert.equal(list.counts?.internal, 1);

  const resolved = await instance.resolveDeepLink(`codex://threads/${activeId}`);
  assert.equal(resolved.exists, true);
  assert.equal(resolved.id, activeId);

  const detail = await instance.getConversation(`codex://threads/${activeId}`);
  assert.ok(detail);
  assert.equal(detail.segmentCount, 2);
  assert.equal(detail.stats.turnCount, 2);

  // 精确 UUID 搜索必须遵守 includeArchived / includeInternal 策略过滤
  assert.equal((await instance.searchConversations(archivedId, { includeArchived: false })).length, 0);
  assert.equal((await instance.searchConversations(archivedId, { includeArchived: true })).length, 1);
  assert.equal((await instance.searchConversations(subagentId, { includeInternal: false })).length, 0);
  assert.equal((await instance.searchConversations(subagentId, { includeInternal: true })).length, 1);
});
