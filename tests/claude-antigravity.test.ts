import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  formatAntigravityModelLabel,
  parseAntigravityFtsFallback,
  parseAntigravityTranscript,
} from "../shared/providers/antigravity-parser";
import {
  formatClaudeModelLabel,
  parseClaudeJsonl,
} from "../shared/providers/claude-parser";
import { LocalMetaStore } from "../server/meta-store";
import { AntigravityArchiveInstance } from "../server/providers/antigravity";
import { BUILTIN_SOURCE_PLUGINS } from "../server/providers/builtin";
import { ClaudeArchiveInstance } from "../server/providers/claude";

const require = createRequire(import.meta.url);

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createSqliteDb(
  dbPath: string,
  rows: Array<{
    conversation_id: string;
    title?: string;
    preview?: string;
    step_count?: number;
    last_modified_time?: string;
    workspace_uris?: string;
    source?: string;
    agent_name?: string;
    parent_conversation_id?: string;
    nesting_depth?: number;
    last_user_input_time?: string;
    app_data_dir?: string;
  }>,
  ftsRows: Array<{
    conversation_id: string;
    user_body: string;
    agent_body: string;
  }> = [],
): void {
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (filePath: string) => {
      exec: (sql: string) => void;
      prepare: (sql: string) => { run: (...args: unknown[]) => void };
      close: () => void;
    };
  };
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id TEXT PRIMARY KEY,
        title TEXT,
        preview TEXT,
        step_count INTEGER,
        last_modified_time TEXT,
        workspace_uris TEXT,
        source TEXT,
        agent_name TEXT,
        parent_conversation_id TEXT,
        nesting_depth INTEGER,
        last_user_input_time TEXT,
        app_data_dir TEXT
      );
      CREATE VIRTUAL TABLE conversations_fts USING fts5(
        conversation_id UNINDEXED,
        title,
        workspace,
        project,
        user_body,
        agent_body
      );
    `);

    const insertSummary = db.prepare(`
      INSERT INTO conversation_summaries (
        conversation_id, title, preview, step_count, last_modified_time,
        workspace_uris, source, agent_name, parent_conversation_id,
        nesting_depth, last_user_input_time, app_data_dir
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const r of rows) {
      insertSummary.run(
        r.conversation_id,
        r.title ?? "",
        r.preview ?? "",
        r.step_count ?? 0,
        r.last_modified_time ?? "",
        r.workspace_uris ?? "[]",
        r.source ?? "",
        r.agent_name ?? "",
        r.parent_conversation_id ?? "",
        r.nesting_depth ?? 0,
        r.last_user_input_time ?? "",
        r.app_data_dir ?? "",
      );
    }

    const insertFts = db.prepare(`
      INSERT INTO conversations_fts (
        conversation_id, title, workspace, project, user_body, agent_body
      ) VALUES (?, ?, '', '', ?, ?)
    `);
    for (const f of ftsRows) {
      insertFts.run(f.conversation_id, "FTS Title", f.user_body, f.agent_body);
    }
  } finally {
    db.close();
  }
}

test("BUILTIN_SOURCE_PLUGINS keeps unified 4-plugin architecture with in-page CLI scope capability", () => {
  const ids = BUILTIN_SOURCE_PLUGINS.map((p) => p.id);
  assert.deepEqual(ids, ["aistudio", "codex", "claude", "antigravity"]);

  const claude = BUILTIN_SOURCE_PLUGINS.find((p) => p.id === "claude");
  const agy = BUILTIN_SOURCE_PLUGINS.find((p) => p.id === "antigravity");
  assert.equal(claude?.capabilities.supportsCliScope, true);
  assert.equal(agy?.capabilities.supportsCliScope, true);
});

test("parseClaudeJsonl handles Desktop vs CLI entrypoints, tool_result pairing, and token dedup", () => {
  const lines = [
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-01T10:00:00.000Z",
      entrypoint: "cli",
      cwd: "d:\\dev\\demo",
      gitBranch: "main",
      version: "2.1.4",
      message: {
        role: "user",
        content: [{ type: "text", text: "检查脚本并修复错误" }],
      },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-01T10:00:02.000Z",
      message: {
        id: "msg_abc1",
        model: "claude-opus-4-6[1m]",
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 50,
          output_tokens: 30,
          output_tokens_details: { thinking_tokens: 12 },
        },
        content: [
          { type: "thinking", thinking: "先列出文件" },
          {
            type: "tool_use",
            id: "toolu_1",
            name: "Bash",
            input: { command: "npm test", description: "运行测试" },
          },
        ],
      },
    }),
    JSON.stringify({
      type: "assistant",
      timestamp: "2026-12-01T10:00:03.000Z",
      message: {
        id: "msg_abc1",
        model: "claude-opus-4-6[1m]",
        usage: {
          input_tokens: 100,
          cache_read_input_tokens: 50,
          output_tokens: 45,
          output_tokens_details: { thinking_tokens: 12 },
        },
        content: [{ type: "text", text: "已经检查完成。" }],
      },
    }),
    JSON.stringify({
      type: "user",
      timestamp: "2026-12-01T10:00:04.000Z",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: "All tests passed",
            is_error: false,
          },
        ],
      },
    }),
  ].join("\n");

  const detail = parseClaudeJsonl(lines, {
    id: "11111111-1111-4111-8111-111111111111",
    filename: "demo/session.jsonl",
    sizeBytes: Buffer.byteLength(lines),
    updatedAt: "2026-12-01T10:00:04.000Z",
  });

  assert.ok(detail);
  assert.equal(detail.clientChannel, "cli");
  assert.equal(detail.clientChannelLabel, "CLI");
  assert.equal(detail.modelLabel, "Claude Opus 4.6 (1M)");
  assert.equal(detail.stats.turnCount, 1);
  assert.equal(detail.stats.toolCallCount, 1);
  // Deduplicated by message.id: 100+50 userTokens, max 45 output (12 thought -> 33 model)
  assert.equal(detail.stats.userTokens, 150);
  assert.equal(detail.stats.thoughtTokens, 12);
  assert.equal(detail.stats.modelTokens, 33);

  const modelMsg = detail.messages.find((m) => m.role === "model");
  assert.ok(modelMsg);
  assert.equal(modelMsg.toolCalls?.[0]?.title, "运行测试");
  assert.equal(modelMsg.toolCalls?.[0]?.output, "All tests passed");
  assert.equal(modelMsg.toolCalls?.[0]?.status, "completed");

  const desktopLines = lines.replace('"entrypoint":"cli"', '"entrypoint":"claude-desktop-3p"');
  const desktopDetail = parseClaudeJsonl(desktopLines, {
    id: "22222222-2222-4222-8222-222222222222",
    filename: "demo/desktop.jsonl",
    sizeBytes: 100,
    updatedAt: "2026-12-01T10:00:04.000Z",
  });
  assert.equal(desktopDetail?.clientChannel, "desktop");
  assert.equal(formatClaudeModelLabel("claude-sonnet-4-5-20250929"), "Claude Sonnet 4.5");
});

test("ClaudeArchiveInstance scans projects, custom-title, subagents, deep links, and search", async () => {
  const tempRoot = makeTempDir("archive-claude-");
  try {
    const projectDir = path.join(tempRoot, "projects", "d--dev-demo");
    const subagentsDir = path.join(
      projectDir,
      "33333333-3333-4333-8333-333333333333",
      "subagents",
    );
    fs.mkdirSync(subagentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(
        projectDir,
        "33333333-3333-4333-8333-333333333333",
        "custom-title.json",
      ),
      JSON.stringify({ customTitle: "自定义重构任务" }),
      "utf-8",
    );

    const cliSession = [
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-02T09:00:00.000Z",
        entrypoint: "cli",
        cwd: "d:\\dev\\demo",
        message: { role: "user", content: "CLI 会话关键词 alpha" },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-02T09:00:05.000Z",
        message: {
          id: "m1",
          model: "claude-sonnet-4-6",
          usage: { input_tokens: 20, output_tokens: 10 },
          content: [{ type: "text", text: "收到，正在处理 alpha" }],
        },
      }),
    ].join("\n");

    const desktopSession = [
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-02T10:00:00.000Z",
        entrypoint: "claude-desktop-3p",
        cwd: "d:\\dev\\demo",
        message: { role: "user", content: "Desktop 桌面会话 beta" },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-02T10:00:05.000Z",
        message: {
          id: "m2",
          model: "claude-opus-4-6",
          usage: { input_tokens: 30, output_tokens: 15 },
          content: [{ type: "text", text: "桌面答复完成" }],
        },
      }),
    ].join("\n");

    const subagentSession = JSON.stringify({
      type: "user",
      isSidechain: true,
      timestamp: "2026-12-02T09:01:00.000Z",
      entrypoint: "cli",
      message: { role: "user", content: "子代理任务内容" },
    });

    fs.writeFileSync(
      path.join(projectDir, "33333333-3333-4333-8333-333333333333.jsonl"),
      cliSession,
      "utf-8",
    );
    fs.writeFileSync(
      path.join(projectDir, "44444444-4444-4444-8444-444444444444.jsonl"),
      desktopSession,
      "utf-8",
    );
    fs.writeFileSync(
      path.join(subagentsDir, "agent-sub1.jsonl"),
      subagentSession,
      "utf-8",
    );

    const metaStore = new LocalMetaStore(path.join(tempRoot, "meta.json"));
    const instance = new ClaudeArchiveInstance(tempRoot, metaStore);
    const list = await instance.listConversations({ refresh: true });

    assert.equal(list.dirExists, true);
    assert.equal(list.items.length, 3);
    assert.equal(list.counts?.active, 2);
    assert.equal(list.counts?.internal, 1);
    assert.equal(list.counts?.cli, 1);

    const cliItem = list.items.find(
      (i) => i.id === "33333333-3333-4333-8333-333333333333",
    );
    assert.equal(cliItem?.title, "自定义重构任务");
    assert.equal(cliItem?.clientChannel, "cli");

    const desktopItem = list.items.find(
      (i) => i.id === "44444444-4444-4444-8444-444444444444",
    );
    assert.equal(desktopItem?.clientChannel, "desktop");

    const hits = await instance.searchConversations("alpha");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.clientChannel, "cli");
    assert.equal(hits[0]?.matches[0]?.turnNumber, 1);

    const resolved = await instance.resolveDeepLink?.(
      "claude://sessions/33333333-3333-4333-8333-333333333333",
    );
    assert.equal(resolved?.exists, true);
    assert.equal(resolved?.id, "33333333-3333-4333-8333-333333333333");
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test("parseAntigravityTranscript cleans USER_REQUEST metadata, pairs PLANNER_RESPONSE tools with GENERIC outputs, and handles transient errors", () => {
  const transcript = [
    JSON.stringify({
      type: "USER_INPUT",
      content:
        "<USER_REQUEST>\n实现 CLI 复选框功能\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nOS: win\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\ntheme=dark\n</USER_SETTINGS_CHANGE>",
    }),
    JSON.stringify({
      type: "ERROR_MESSAGE",
      error: "transient timeout",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      model: "claude-opus-4-6-thinking",
      input_tokens: 500,
      cache_read_tokens: 1500,
      output_tokens: 120,
      thinking: "先查看配置文件",
      tool_calls: [
        {
          name: "run_command",
          args: JSON.stringify({ CommandLine: "npm run check", toolSummary: "类型检查" })
            ? { CommandLine: "npm run check", toolSummary: "类型检查" }
            : {},
        },
        {
          name: "edit_file",
          args: {
            Path: "src/pages/SourceOverviewPage.vue",
            Target: "oldCode",
            Replacement: "newCode",
          },
        },
      ],
      content: "",
    }),
    JSON.stringify({
      type: "GENERIC",
      content:
        "Created At: 2026-12-08T10:00:00+08:00\nCompleted At: 2026-12-08T10:00:01+08:00\nCommand exited with code 0.",
    }),
    JSON.stringify({
      type: "GENERIC",
      content:
        "Created At: 2026-12-08T10:00:02+08:00\nCompleted At: 2026-12-08T10:00:03+08:00\nMade 1 replacement.",
    }),
    JSON.stringify({
      type: "PLANNER_RESPONSE",
      model: "claude-opus-4-6-thinking",
      input_tokens: 600,
      cache_read_tokens: 1600,
      output_tokens: 80,
      thinking: "",
      tool_calls: [],
      content: "已完成复选框开发与校验。",
    }),
  ].join("\n");

  const detail = parseAntigravityTranscript(transcript, {
    id: "55555555-5555-4555-8555-555555555555",
    filename: "antigravity/brain/55555555/.system_generated/logs/transcript_full.jsonl",
    sizeBytes: Buffer.byteLength(transcript),
    updatedAt: "2026-12-08T10:00:03.000Z",
    title: "CLI 复选框开发",
    workspaceUris: ["file:///d:/dev/project/demo"],
    source: "CORTEX_TRAJECTORY_SOURCE_CLI",
  });

  assert.ok(detail);
  assert.equal(detail.clientChannel, "cli");
  assert.equal(detail.clientChannelLabel, "CLI");
  assert.equal(detail.cwd, "d:/dev/project/demo");
  assert.equal(detail.modelLabel, "Claude Opus 4.6 (Thinking)");
  assert.equal(formatAntigravityModelLabel("gemini-3-flash"), "Gemini 3 Flash");
  assert.equal(detail.messages.length, 2);
  assert.equal(detail.messages[0]?.text, "实现 CLI 复选框功能");

  const modelMsg = detail.messages[1];
  assert.ok(modelMsg);
  assert.equal(modelMsg.text, "已完成复选框开发与校验。");
  assert.equal(modelMsg.errorMessage, undefined);
  assert.equal(modelMsg.thought?.text, "先查看配置文件");
  assert.equal(modelMsg.toolCalls?.length, 2);
  assert.equal(modelMsg.toolCalls?.[0]?.title, "类型检查");
  assert.equal(modelMsg.toolCalls?.[0]?.output, "Command exited with code 0.");
  assert.equal(modelMsg.toolCalls?.[1]?.kind, "fileChange");
  assert.equal(modelMsg.toolCalls?.[1]?.output, "Made 1 replacement.");
  assert.equal(detail.stats.userTokens, 4200);
  assert.equal(detail.stats.modelTokens, 200);

  const ftsDetail = parseAntigravityFtsFallback({
    id: "66666666-6666-4666-8666-666666666666",
    filename: "antigravity/conversation_summaries.db#66666666",
    sizeBytes: 0,
    updatedAt: "2026-12-08T10:00:00.000Z",
    title: "FTS Fallback 会话",
    ftsChunks: [{ userBody: "提问", agentBody: "FTS 回答" }],
  });
  assert.equal(ftsDetail?.messages.length, 2);
  assert.equal(ftsDetail?.messages[1]?.text, "FTS 回答");
});

test("AntigravityArchiveInstance merges IDE + sibling antigravity-cli, falls back to FTS5, searches, and resolves deep links", async () => {
  const tempBase = makeTempDir("archive-agy-");
  const ideRoot = path.join(tempBase, "antigravity");
  const cliRoot = path.join(tempBase, "antigravity-cli");
  try {
    const ideConvId = "77777777-7777-4777-8777-777777777777";
    const sharedCliConvId = "88888888-8888-4888-8888-888888888888";
    const ftsOnlyConvId = "99999999-9999-4999-8999-999999999999";

    fs.mkdirSync(path.join(ideRoot, "brain", ideConvId, ".system_generated", "logs"), {
      recursive: true,
    });
    fs.mkdirSync(
      path.join(cliRoot, "brain", sharedCliConvId, ".system_generated", "logs"),
      { recursive: true },
    );

    fs.writeFileSync(
      path.join(
        ideRoot,
        "brain",
        ideConvId,
        ".system_generated",
        "logs",
        "transcript_full.jsonl",
      ),
      [
        JSON.stringify({
          type: "USER_INPUT",
          content: "<USER_REQUEST>\nIDE 会话检索测试 gamma\n</USER_REQUEST>",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          model: "gemini-3-flash",
          input_tokens: 10,
          output_tokens: 5,
          content: "好的，已检索 gamma。",
        }),
      ].join("\n"),
      "utf-8",
    );

    fs.writeFileSync(
      path.join(
        cliRoot,
        "brain",
        sharedCliConvId,
        ".system_generated",
        "logs",
        "transcript_full.jsonl",
      ),
      [
        JSON.stringify({
          type: "USER_INPUT",
          content: "<USER_REQUEST>\nCLI 独立会话 delta\n</USER_REQUEST>",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          model: "claude-opus-4-6-thinking",
          input_tokens: 12,
          output_tokens: 8,
          content: "CLI 答复完成。",
        }),
      ].join("\n"),
      "utf-8",
    );

    createSqliteDb(
      path.join(ideRoot, "conversation_summaries.db"),
      [
        {
          conversation_id: ideConvId,
          title: "IDE 主会话",
          step_count: 2,
          last_modified_time: "2026-12-08T08:00:00.000Z",
          workspace_uris: JSON.stringify(["file:///d:/dev/ide-repo"]),
          source: "",
          app_data_dir: "antigravity",
        },
        {
          conversation_id: sharedCliConvId,
          title: "共享 CLI 会话",
          step_count: 0,
          last_modified_time: "2026-12-08T07:00:00.000Z",
          source: "CORTEX_TRAJECTORY_SOURCE_CLI",
          app_data_dir: "antigravity",
        },
        {
          conversation_id: ftsOnlyConvId,
          title: "纯索引历史会话",
          preview: "FTS 摘要 preview",
          step_count: 1,
          last_modified_time: "2026-12-08T06:00:00.000Z",
          source: "",
          app_data_dir: "antigravity",
        },
      ],
      [
        {
          conversation_id: ftsOnlyConvId,
          user_body: "早期的 FTS 提问",
          agent_body: "早期的 FTS 响应 epsilon",
        },
      ],
    );

    createSqliteDb(path.join(cliRoot, "conversation_summaries.db"), [
      {
        conversation_id: sharedCliConvId,
        title: "共享 CLI 会话",
        step_count: 4,
        last_modified_time: "2026-12-08T09:00:00.000Z",
        workspace_uris: JSON.stringify(["file:///d:/dev/cli-repo"]),
        source: "CORTEX_TRAJECTORY_SOURCE_CLI",
        app_data_dir: "antigravity-cli",
      },
    ]);

    const metaStore = new LocalMetaStore(path.join(tempBase, "meta.json"));
    const instance = new AntigravityArchiveInstance(ideRoot, metaStore);
    const list = await instance.listConversations({ refresh: true });

    assert.equal(list.dirExists, true);
    assert.equal(list.items.length, 3);
    assert.equal(list.counts?.cli, 1);

    const cliItem = list.items.find((i) => i.id === sharedCliConvId);
    assert.equal(cliItem?.clientChannel, "cli");
    assert.equal(cliItem?.stats.turnCount, 1);
    assert.equal(cliItem?.cwd, "d:/dev/cli-repo");

    const ftsItem = await instance.getConversation(ftsOnlyConvId);
    assert.ok(ftsItem);
    assert.equal(ftsItem.messages.length, 2);
    assert.equal(ftsItem.messages[1]?.text, "早期的 FTS 响应 epsilon");

    const hits = await instance.searchConversations("epsilon");
    assert.equal(hits.length, 1);
    assert.equal(hits[0]?.conversationId, ftsOnlyConvId);
    assert.equal(hits[0]?.matches[0]?.turnNumber, 1);

    const deepLink = await instance.resolveDeepLink?.(`conversation://${ideConvId}`);
    assert.equal(deepLink?.exists, true);
    assert.equal(deepLink?.id, ideConvId);
  } finally {
    fs.rmSync(tempBase, { recursive: true, force: true });
  }
});

test("Isolated end-to-end smoke check for Claude and Antigravity archives in temp workspace", async (t) => {
  const tempBase = makeTempDir("archive-isolated-smoke-");
  t.after(() => fs.rmSync(tempBase, { recursive: true, force: true }));

  const claudeDir = path.join(tempBase, "claude");
  const claudeProj = path.join(claudeDir, "projects", "demo-proj");
  fs.mkdirSync(claudeProj, { recursive: true });
  const claudeSessId = "claude-smoke-1";
  fs.writeFileSync(
    path.join(claudeProj, `${claudeSessId}.jsonl`),
    [
      JSON.stringify({
        type: "user",
        timestamp: "2026-12-14T08:00:00Z",
        cwd: "D:/repo/demo",
        message: { role: "user", content: "检查离线隔离夹具" },
      }),
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-14T08:00:05Z",
        message: {
          role: "assistant",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          content: [{ type: "text", text: "一切正常，仅使用临时目录。" }],
        },
      }),
    ].join("\n"),
    "utf-8",
  );

  const agyDir = path.join(tempBase, "antigravity");
  const agyConvId = "agy-smoke-1";
  const brainDir = path.join(agyDir, "brain", agyConvId);
  fs.mkdirSync(path.join(brainDir, ".system_generated", "logs"), { recursive: true });
  fs.mkdirSync(path.join(agyDir, "implicit"), { recursive: true });
  createSqliteDb(path.join(agyDir, "state.vscdb"), [
    {
      conversation_id: agyConvId,
      title: "隔离冒烟对话",
      step_count: 2,
      last_modified_time: "2026-12-14T08:01:00Z",
      workspace_uris: JSON.stringify(["file:///D:/repo/demo"]),
      last_user_input_time: "2026-12-14T08:00:30Z",
      app_data_dir: "antigravity",
    },
  ]);
  fs.writeFileSync(
    path.join(brainDir, ".system_generated", "logs", "transcript.jsonl"),
    [
      JSON.stringify({ timestamp: "2026-12-14T08:00:30Z", type: "USER_INPUT", content: "测试隔离读取" }),
      JSON.stringify({ timestamp: "2026-12-14T08:01:00Z", type: "PLANNER_RESPONSE", content: "已完成测试隔离校验。" }),
    ].join("\n"),
    "utf-8",
  );

  const metaStore = new LocalMetaStore(path.join(tempBase, "meta.json"));
  const claude = new ClaudeArchiveInstance(claudeDir, metaStore);
  const claudeRes = await claude.listConversations({ refresh: true });
  assert.equal(claudeRes.dirExists, true);
  assert.equal(claudeRes.items.length, 1);
  const claudeDetail = await claude.getConversation(claudeRes.items[0]!.id);
  assert.ok(claudeDetail);
  assert.equal(claudeDetail.messages[0]?.text, "检查离线隔离夹具");

  const agy = new AntigravityArchiveInstance(agyDir, metaStore);
  const agyRes = await agy.listConversations({ refresh: true });
  assert.equal(agyRes.dirExists, true);
  assert.equal(agyRes.items.length, 1);
  const agyDetail = await agy.getConversation(agyRes.items[0]!.id);
  assert.ok(agyDetail);
  assert.equal(agyDetail.clientChannel, "desktop");
});
