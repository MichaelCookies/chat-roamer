import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  classifyCodexThreadKind,
  parseCodexRolloutEvents,
  parseCodexThreadLink,
} from "../../plugins/codex/parser";
import { CodexArchiveInstance } from "../support/reader-fixtures";
import { LocalMetaStore } from "../../server/meta-store";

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

// 与真实 exec 归档一样，item_completed 和 response_item 会重复记录同一条回复。
const event = (type: string, data: object = {}) => JSON.stringify({ type: "event_msg", payload: { type, ...data } });
const completed = (type: string, text: string, phase?: string) =>
  event("item_completed", { item: { type, phase, content: [{ type: type === "UserMessage" ? "text" : "Text", text }] } });
const response = (role: string, text: string, phase?: string) =>
  JSON.stringify({ type: "response_item", payload: { type: "message", role, phase, content: [{ type: role === "user" ? "input_text" : "output_text", text }] } });

test("Codex：创建来源、回答阶段、轮次结束互相独立，续写不等于变更来源", () => {
  const lines = [
    JSON.stringify({ type: "session_meta", payload: {
      id: "example", source: "exec", originator: "codex_exec", thread_source: "user", cli_version: "0.180.0",
      extra: "不应复制任意字段",
    } }),
    event("task_started"), response("user", "首轮"), completed("UserMessage", "首轮"),
    completed("AgentMessage", "🔎 检查", "commentary"), response("assistant", "🔎 检查", "commentary"),
    completed("AgentMessage", "阶段结论", "partial_answer"), response("assistant", "阶段结论", "partial_answer"),
    completed("AgentMessage", "结论", "final_answer"), response("assistant", "结论", "final_answer"),
  ];
  const parse = () => parseCodexRolloutEvents([{ lines }], { id: "example" });
  assert.equal(parse().messages[1].finishReason, undefined, "最终文本不是轮次完成事件");
  lines.push(event("task_complete"), event("task_started"), completed("UserMessage", "接手后追问"),
    completed("AgentMessage", "处理中", "commentary"), event("turn_aborted", { reason: "interrupted" }));
  const detail = parse();
  assert.deepEqual(detail.rawMeta, { sessionSource: "exec", originator: "codex_exec", threadSource: "user", cliVersion: "0.180.0" });
  assert.equal(detail.clientChannel, undefined, "会话来源不能推断当前写入者");
  assert.equal(detail.stats.turnCount, 2);
  assert.equal(detail.stats.modelMessageCount, 2);
  const first = detail.messages[1];
  assert.equal(first.text, "🔎 检查\n\n阶段结论\n\n结论");
  assert.deepEqual(first.textSpans?.map(s => [s.phase, first.text.slice(s.start, s.end)]), [
    ["progress", "🔎 检查"], ["partial", "阶段结论"], ["final", "结论"],
  ]);
  assert.equal(first.finishReason, "completed");
  assert.equal(detail.messages[3].finishReason, "aborted");
  assert.match(detail.messages[3].errorMessage ?? "", /interrupted/);
});

test("Codex：只有一侧出现 item_completed 时，另一侧的 response_item 不应消失", () => {
  const transcript = (lines: string[]) => parseCodexRolloutEvents([{ lines }], { id: "mixed" });
  for (const detail of [
    transcript([response("user", "问题"), completed("UserMessage", "问题"), response("assistant", "答复", "final_answer")]),
    transcript([response("user", "问题"), completed("AgentMessage", "答复", "final_answer"), response("assistant", "答复")]),
  ]) {
    assert.deepEqual(detail.messages.map(m => m.text), ["问题", "答复"]);
    assert.deepEqual(detail.messages[1].textSpans, [{ start: 0, end: 2, phase: "final" }]);
  }
});

test("Codex：同一个归档中切换事件格式和模型时，不让后一次接手改写前一轮", () => {
  const context = (model: string) => JSON.stringify({ type: "turn_context", payload: { model } });
  const detail = parseCodexRolloutEvents([{ lines: [
    event("task_started"), context("first"), completed("UserMessage", "首问"), completed("AgentMessage", "首答", "final_answer"),
    response("assistant", "首答", "final_answer"), event("task_complete"),
    event("task_started"), context("second"), response("user", "续问"), response("assistant", "续答", "partial_answer"),
  ] }], { id: "rollout" });
  assert.deepEqual(detail.messages.map(m => m.text), ["首问", "首答", "续问", "续答"]);
  assert.deepEqual(detail.messages.filter(m => m.role === "model").map(m => [m.model, m.finishReason]), [
    ["first", "completed"], ["second", undefined],
  ]);
});

test("Codex：旧日志不猜最终回答；混合日志的正文清洗后仍能按阶段定位", () => {
  const legacy = parseCodexRolloutEvents([{ lines: [response("user", "旧问题"), response("assistant", "旧回答")] }], { id: "old" });
  assert.equal(legacy.messages[1].text, "旧回答");
  assert.equal(legacy.messages[1].textSpans, undefined);
  assert.equal(legacy.rawMeta, undefined);
  const detail = parseCodexRolloutEvents([{ lines: [
    response("user", "提问"), response("assistant", "先核对", "future_phase"),
    response("assistant", '说明 :codex-annotation{index="1" id="private"}', "commentary"),
    response("assistant", "选哪个？\n- 甲\n- 乙\n\n等你确认", "final_answer"), event("turn_complete"),
    response("user", '<send_user_message_question_reply>[{"question":"选哪个？","answer":"乙"}]</send_user_message_question_reply>'),
  ] }], { id: "mixed", source: "vscode" });
  assert.equal(detail.rawMeta?.sessionSource, "vscode");
  const answer = detail.messages[1];
  assert.equal(answer.finishReason, "completed");
  assert.equal(answer.questionPrompts?.[0].selectedAnswer, "乙");
  assert.equal(answer.text, "先核对\n\n说明\n\n等你确认");
  assert.deepEqual(answer.textSpans?.map(s => [s.phase, answer.text.slice(s.start, s.end)]), [
    [undefined, "先核对"], ["progress", "说明"], ["final", "等你确认"],
  ]);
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

test("Codex 独占进程：只有同一流里明确的成功终态和最终回答才可交付", async () => {
  const { parseCliReply } = await import("../../plugins/codex/index");
  const thread = { type: "thread.started", thread_id: "demo" };
  const start = { type: "turn.started" }, end = { type: "turn.completed" };
  const msg = (phase: string) => ({ type: "item.completed", item: { type: "agent_message", phase, text: "same" } });
  const final = msg("final_answer");
  const parse = (...items: object[]) => parseCliReply({} as PluginContext, items.map(v => JSON.stringify(v)).join("\n"));
  assert.deepEqual(parse(thread, start, msg("commentary"), final, end), { conversationId: "demo", text: "same" });
  for (const stream of [
    [thread, start, final], [thread, start, msg("commentary"), end], [thread, start, final, final, end],
    [thread, start, final, { type: "turn.failed" }], [thread, start, final, end, { type: "error" }],
    [thread, start, final, { ...end, error: { message: "oops" } }], [thread, start, thread, final, end],
  ]) assert.equal(parse(...stream), null);
});
