import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { isPidAlive } from "../../core/mailbox-runs";
import { builtinHost, BUILTIN_SOURCE_PLUGINS } from "../support/builtin-plugins";
import { startArchiveServerAsync } from "../../server/index";
import { LocalMetaStore } from "../../server/meta-store";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { McpConfigStore } from "../../server/services/mcp-config";

const FORBIDDEN_LEGACY_SCHEMA_KEYS = [
  "targetSource",
  "targetConversationId",
  "idOrUri",
  "targetCwd",
  "targetTitle",
  "deliveryMode",
  "workspaceMode",
  "cwdOrKeyword",
  "includeToolCalls",
];

function createIsolatedProtocolEnv(t: TestContext, prefix: string) {
  const parent = fs.realpathSync(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, prefix));
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");
  const clientDistDir = path.join(root, "client-dist");
  const sourcesRoot = path.join(root, "sources");
  const workspaceDir = path.join(root, "workspace-project");
  const fakeBinDir = path.join(root, "fake-bin");
  for (const d of [homeDir, dataDir, clientDistDir, sourcesRoot, workspaceDir, fakeBinDir]) {
    fs.mkdirSync(d, { recursive: true });
  }
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<!doctype html><title>test</title>");

  const allPluginIds = BUILTIN_SOURCE_PLUGINS.map((p) => p.id);
  const collabIds = builtinHost.collaborators().map((p) => p.id);
  const sourceEntries: Record<string, { enabled: boolean; rootDir: string }> = {};
  for (const id of allPluginIds) {
    const dir = path.join(sourcesRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    sourceEntries[id] = { enabled: true, rootDir: dir };
  }
  fs.writeFileSync(
    path.join(dataDir, "sources.json"),
    JSON.stringify({ version: 1, sources: sourceEntries }, null, 2),
    "utf8",
  );

  const codexId =
    collabIds.find((id) => builtinHost.manifest(id)?.cli?.commandKey === "codex") ?? collabIds[0]!;
  const claudeId =
    collabIds.find((id) => id !== codexId) ?? codexId;
  const staticId =
    allPluginIds.find((id) => !collabIds.includes(id)) ?? allPluginIds[0]!;

  const registry = new SourcePluginRegistry([], {
    dataDir,
    configStore: new SourceConfigStore(path.join(dataDir, "sources.json")),
    metaStore: new LocalMetaStore(path.join(dataDir, "meta.json")),
    env: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      APPDATA: path.join(homeDir, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(homeDir, "AppData", "Local"),
      ARCHIVE_DATA_DIR: dataDir,
      CODEX_HOME: path.join(sourcesRoot, codexId),
      CLAUDE_HOME: path.join(sourcesRoot, claudeId),
    },
  });

  let server: Awaited<ReturnType<typeof startArchiveServerAsync>> | undefined;
  async function start(mcpConfigStore: McpConfigStore) {
    server = await startArchiveServerAsync({
      registry, dataDir, userHome: homeDir, clientDistDir, mcpConfigStore, port: 0, serveStatic: false,
    });
    return server;
  }

  // 先收掉服务及子进程，再回收宿主和工作区。Windows 会锁住仍在使用中的工作目录。
  t.after(async () => {
    try {
      await server?.shutdown();
    } finally {
      registry.pluginHost.dispose();
      assert.equal(fs.realpathSync(root), root);
      assert.equal(path.dirname(root), parent);
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
      assert.ok(!fs.existsSync(root));
    }
  });

  return {
    start,
    root,
    homeDir,
    dataDir,
    clientDistDir,
    sourcesRoot,
    workspaceDir,
    fakeBinDir,
    registry,
    allPluginIds,
    collabIds,
    codexId,
    claudeId,
    staticId,
  };
}

function installRealControlledCodexCli(params: {
  fakeBinDir: string;
  codexSessionsRoot: string;
  pidRecordDir: string;
}) {
  const { fakeBinDir, codexSessionsRoot, pidRecordDir } = params;
  fs.mkdirSync(pidRecordDir, { recursive: true });
  const workerPath = path.join(fakeBinDir, "real-codex-worker.js");
  const script = `
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const args = process.argv.slice(2);
const sessionsDir = path.join(${JSON.stringify(codexSessionsRoot)}, "sessions", "2026", "12", "26");
fs.mkdirSync(sessionsDir, { recursive: true });
const pidDir = ${JSON.stringify(pidRecordDir)};

let stdinText = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => { stdinText += chunk; });
process.stdin.on("end", () => {
  const isResume = args[0] === "exec" && args[1] === "resume";
  let cwd = process.cwd();
  const cIdx = args.indexOf("-C");
  if (cIdx >= 0 && args[cIdx + 1]) cwd = args[cIdx + 1];

  const isSlow = stdinText.includes("[SLOW_TASK]");
  const isDisconnect = stdinText.includes("[DISCONNECT_HOLD]");
  const delayMs = isDisconnect ? 8000 : isSlow ? 900 : 60;

  let sessionId;
  let rolloutPath;
  if (isResume) {
    sessionId = args[args.length - 2];
    rolloutPath = path.join(sessionsDir, "rollout-2026-12-26T12-00-00-" + sessionId + ".jsonl");
  } else {
    sessionId = crypto.randomUUID();
    rolloutPath = path.join(sessionsDir, "rollout-2026-12-26T12-00-00-" + sessionId + ".jsonl");
    const initLines = [
      JSON.stringify({ timestamp: new Date().toISOString(), type: "session_meta", payload: { id: sessionId, cwd, model: "gpt-5.4" } }),
    ];
    fs.writeFileSync(rolloutPath, initLines.join("\\n") + "\\n", "utf8");
    process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: sessionId }) + "\\n");
  }

  // 模拟实际 exec --json 事件。归档可供阅读，但不能充当本次进程的执行回执。
  if (!args.includes("--json")) process.exit(12);
  const emit = frame => process.stdout.write(JSON.stringify(frame) + "\\n");
  if (isResume) emit({ type: "thread.started", thread_id: sessionId });
  emit({ type: "turn.started" });
  const tag = isDisconnect ? "disconnect" : isSlow ? "slow" : "fast";
  fs.writeFileSync(path.join(pidDir, tag + "-" + process.pid + ".pid"), JSON.stringify({ pid: process.pid, sessionId }), "utf8");

  const cleanQuestion = stdinText.split("\\n").filter(Boolean).slice(-1)[0] || stdinText.trim();
  const userEntry = JSON.stringify({
    timestamp: new Date().toISOString(),
    type: "event_msg",
    payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: stdinText.trim() }] } },
  });
  fs.appendFileSync(rolloutPath, userEntry + "\\n", "utf8");

  setTimeout(() => {
    const replyText = isResume
      ? "【真实追问回复】已收到追问：" + cleanQuestion + " -> 计算结果 84"
      : "【真实新建回复】已处理问题：" + cleanQuestion + " -> 计算结果 42";
    const assistantEntries = [
      JSON.stringify({
        timestamp: new Date().toISOString(),
        type: "event_msg",
        payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: replyText }] } },
      }),
      JSON.stringify({ timestamp: new Date().toISOString(), type: "event_msg", payload: { type: "task_complete" } }),
    ];
    fs.appendFileSync(rolloutPath, assistantEntries.join("\\n") + "\\n", "utf8");
    emit({ type: "item.completed", item: { id: "item_1", type: "agent_message", phase: "commentary", text: "progress" } });
    emit({ type: "item.completed", item: { id: "item_2", type: "agent_message", phase: "final_answer", text: replyText } });
    emit({ type: "turn.completed", usage: {} });
    process.exitCode = 0;
  }, delayMs);
});
`;
  fs.writeFileSync(workerPath, script, "utf8");
  if (process.platform === "win32") {
    fs.writeFileSync(
      path.join(fakeBinDir, "codex.cmd"),
      `@echo off\r\n"%~dp0\\real-codex-worker.js" %*\r\n`,
      "utf8",
    );
  } else {
    const sh = path.join(fakeBinDir, "codex");
    fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${workerPath}" "$@"\n`, {
      mode: 0o755,
    });
  }
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
  stepMs = 35,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return Boolean(await predicate());
}

/**
 * 纯黑盒 JSON-RPC 消费者客户端：零 import 服务端内部工具表或枚举，仅通过标准 MCP HTTP 协议交互。
 */
class BlackBoxMcpClient {
  sessionId = "";
  private nextId = 1;

  constructor(
    readonly mcpEndpoint: string,
    readonly clientName = "stranger-ai-agent",
  ) {}

  async initialize() {
    const res = await fetch(this.mcpEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: this.clientName, version: "1.0.0" },
        },
      }),
    });
    assert.equal(res.status, 200);
    this.sessionId = res.headers.get("mcp-session-id") ?? this.sessionId;
    const body = (await res.json()) as {
      result: {
        protocolVersion: string;
        instructions?: string;
        serverInfo: { name: string; version: string };
      };
    };
    return body.result;
  }

  async listTools() {
    const res = await fetch(this.mcpEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "tools/list",
        params: {},
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result: {
        tools: Array<{
          name: string;
          description: string;
          inputSchema: { properties?: Record<string, unknown>; required?: string[] };
        }>;
      };
    };
    return body.result.tools;
  }

  async callTool<T = Record<string, unknown>>(
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<{ isError: boolean; data: T; rawText: string }> {
    const res = await fetch(this.mcpEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(this.sessionId ? { "Mcp-Session-Id": this.sessionId } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: this.nextId++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
      signal,
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      result: { isError?: boolean; content: Array<{ type: string; text: string }> };
    };
    const rawText = body.result.content[0]?.text ?? "";
    let parsed: unknown = rawText;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      // plain error text
    }
    return {
      isError: Boolean(body.result.isError),
      data: parsed as T,
      rawText,
    };
  }
}

test("阶段 4 黑盒契约 1：initialize 动态 instructions 随已开启插件/权限实时变化，tools/list 仅暴露 7 个统一词典 roamer_* 工具", async (t) => {
  const fx = createIsolatedProtocolEnv(t, "roamer-mcp-pnp-1-");
  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: [fx.codexId, fx.claudeId, fx.staticId],
  });

  const srv = await fx.start(mcpStore);

  const client = new BlackBoxMcpClient(`${srv.url}/mcp`, "antigravity-client");
  const init1 = await client.initialize();
  assert.equal(typeof init1.instructions, "string", "initialize 必须返回动态 instructions 自引导说明书");
  const lines1 = init1.instructions!.trim().split(/\r?\n/);
  assert.ok(lines1.length >= 4 && lines1.length <= 20, `instructions 应控制在 20 行以内，实际 ${lines1.length} 行`);
  assert.ok(init1.instructions!.includes(fx.codexId));
  assert.ok(init1.instructions!.includes(fx.claudeId));
  assert.ok(init1.instructions!.includes(fx.staticId));
  assert.ok(init1.instructions!.includes("roamer_search"));
  assert.ok(init1.instructions!.includes("roamer_read"));
  assert.ok(init1.instructions!.includes("roamer_ask"));

  const tools = await client.listTools();
  const toolNames = tools.map((tool) => tool.name);
  assert.equal(
    toolNames.some((n) => n.startsWith("archive_")),
    false,
    "2.0 MCP 严禁残留任何旧版 archive_* 工具",
  );
  assert.deepEqual(
    new Set(toolNames),
    new Set([
      "roamer_sources",
      "roamer_search",
      "roamer_read",
      "roamer_ask",
      "roamer_task",
      "roamer_standby",
      "roamer_rename",
    ]),
  );

  // 词典一致性铁律：全部 7 个工具的 Schema 严禁出现任何异名/内部调度字段
  for (const tool of tools) {
    const propKeys = Object.keys(tool.inputSchema.properties ?? {});
    for (const forbidden of FORBIDDEN_LEGACY_SCHEMA_KEYS) {
      assert.equal(
        propKeys.includes(forbidden),
        false,
        `工具 ${tool.name} 的 Schema 严禁暴露历史异名或内部字段 ${forbidden}`,
      );
    }
  }

  // 验证 instructions 是根据设置动态派生的（绝非硬编码字符串）：取消暴露 claudeId 并关闭 allowInjection
  const patchRes = await fetch(`${srv.url}/api/mcp/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({
      exposedSources: [fx.codexId],
      allowInjection: false,
    }),
  });
  assert.equal(patchRes.status, 200);

  const client2 = new BlackBoxMcpClient(`${srv.url}/mcp`, "antigravity-client");
  const init2 = await client2.initialize();
  assert.ok(init2.instructions!.includes(fx.codexId));
  assert.equal(
    init2.instructions!.includes(fx.claudeId),
    false,
    "关闭授权的数据源必须从动态 instructions 中实时消失，严禁硬编码来源列表",
  );
  const readOnlyTools = await client2.listTools();
  assert.deepEqual(
    new Set(readOnlyTools.map((tool) => tool.name)),
    new Set(["roamer_sources", "roamer_search", "roamer_read"]),
  );
});

test("阶段 4 黑盒契约 2：陌生 AI 零先验单次调用 roamer_ask 即可完成临时新建与追问，直接一步拿回真实子进程 reply 正文", async (t) => {
  const fx = createIsolatedProtocolEnv(t, "roamer-mcp-pnp-2-");
  const pidDir = path.join(fx.root, "pids");
  installRealControlledCodexCli({
    fakeBinDir: fx.fakeBinDir,
    codexSessionsRoot: path.join(fx.sourcesRoot, fx.codexId),
    pidRecordDir: pidDir,
  });

  const prevPath = process.env.PATH;
  process.env.PATH = `${fx.fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
  t.after(() => {
    process.env.PATH = prevPath;
  });

  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: [fx.codexId],
  });

  const srv = await fx.start(mcpStore);

  const client = new BlackBoxMcpClient(`${srv.url}/mcp`);
  await client.initialize();

  // 1. 仅传必填 { source, prompt }（不传 conversationId、不传 cwd）-> 自动临时沙盒新建并在单次调用内直接拿回回答！
  const askNew = await client.callTool<{
    status: string;
    taskId: string;
    source: string;
    conversationId: string;
    reply: string;
    turnNumber?: number;
  }>("roamer_ask", {
    source: fx.codexId,
    prompt: "6 乘 7 等于多少？",
  });
  assert.equal(askNew.isError, false, askNew.rawText);
  assert.equal(askNew.data.status, "completed");
  assert.equal(askNew.data.source, fx.codexId);
  assert.ok(askNew.data.conversationId && askNew.data.conversationId.length >= 8);
  assert.equal(askNew.data.turnNumber, undefined, "进程输出没有阅读轮号，不得编造");
  assert.match(askNew.data.reply, /计算结果 42/);

  // 2. 传 { source, conversationId, prompt } 追问 -> 默认立即唤醒并在单次调用内直接拿回第 2 轮回答！
  const askFollowup = await client.callTool<{
    status: string;
    taskId: string;
    conversationId: string;
    reply: string;
    turnNumber?: number;
  }>("roamer_ask", {
    source: fx.codexId,
    conversationId: askNew.data.conversationId,
    prompt: "再乘 2 等于多少？",
  });
  assert.equal(askFollowup.isError, false, askFollowup.rawText);
  assert.equal(askFollowup.data.status, "completed");
  assert.equal(askFollowup.data.conversationId, askNew.data.conversationId);
  assert.equal(askFollowup.data.turnNumber, undefined);
  assert.match(askFollowup.data.reply, /计算结果 84/);

  const reread = await client.callTool<{status: string; reply?: string}>("roamer_task", {
    action: "wait", taskId: askNew.data.taskId, waitSec: 0.1,
  });
  assert.equal(reread.data.status, "completed");
  assert.equal(reread.data.reply, askNew.data.reply, "继续对话以后旧任务仍返回自己的回答");

  // 3. 验证 roamer_search（无 query 列最近、有 query 全文搜、groupBy=workspace 项目进展）与 roamer_read（免传 source 自动定位）
  const recentSearch = await client.callTool<{
    totalMatched: number;
    conversations: Array<{ id: string; source: string }>;
  }>("roamer_search", {});
  assert.equal(recentSearch.isError, false);
  assert.ok(recentSearch.data.conversations.some((c) => c.id === askNew.data.conversationId));

  const keywordSearch = await client.callTool<{
    totalMatched: number;
    hits: Array<{ id: string }>;
  }>("roamer_search", { query: "计算结果 84" });
  assert.equal(keywordSearch.isError, false);
  assert.ok(keywordSearch.data.hits.some((h) => h.id === askNew.data.conversationId));

  const workspaceProgress = await client.callTool<{
    conversationCount: number;
    conversations: Array<{ id: string; recentTurns: unknown[] }>;
  }>("roamer_search", { groupBy: "workspace", query: "计算结果" });
  assert.equal(workspaceProgress.isError, false);
  assert.ok(workspaceProgress.data.conversations.some((c) => c.id === askNew.data.conversationId));

  const autoRead = await client.callTool<{
    id: string;
    source: string;
    totalTurns: number;
    messages: Array<{ role: string; text: string }>;
  }>("roamer_read", {
    conversationId: askNew.data.conversationId,
  });
  assert.equal(autoRead.isError, false);
  assert.equal(autoRead.data.source, fx.codexId);
  assert.equal(autoRead.data.totalTurns, 2);
  assert.ok(autoRead.data.messages.some((m) => m.text.includes("计算结果 84")));

  // 同一份磁盘信箱 + 保留全部归档，但重启后已经没有进程级证据。
  await srv.shutdown();
  const disk = fs.readFileSync(path.join(fx.dataDir, "mailbox.json"), "utf8");
  assert.doesNotMatch(disk, /计算结果 42|计算结果 84/);
  const reopened = await fx.start(mcpStore);
  const fresh = new BlackBoxMcpClient(`${reopened.url}/mcp`);
  await fresh.initialize();
  const unconfirmed = await fresh.callTool<{status: string; reply?: string; turnNumber?: number}>("roamer_task", {
    action: "wait", taskId: askNew.data.taskId, waitSec: 0.1,
  });
  assert.equal(unconfirmed.data.status, "runner_finished");
  assert.equal(unconfirmed.data.reply, undefined);
  assert.equal(unconfirmed.data.turnNumber, undefined);
});

test("阶段 4 黑盒契约 3：roamer_ask 超窗返回自导航 nextCall，且中途断开 RPC 连接绝不连带误杀后台子进程（仅显式 roamer_task cancel 终止）", async (t) => {
  const fx = createIsolatedProtocolEnv(t, "roamer-mcp-pnp-3-");
  const pidDir = path.join(fx.root, "pids");
  installRealControlledCodexCli({
    fakeBinDir: fx.fakeBinDir,
    codexSessionsRoot: path.join(fx.sourcesRoot, fx.codexId),
    pidRecordDir: pidDir,
  });

  const prevPath = process.env.PATH;
  process.env.PATH = `${fx.fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
  t.after(() => {
    process.env.PATH = prevPath;
  });

  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: [fx.codexId],
  });

  const srv = await fx.start(mcpStore);

  const client = new BlackBoxMcpClient(`${srv.url}/mcp`);
  await client.initialize();

  // A. 短等待窗口（waitSec: 0.2）面对 900ms 子进程 -> 返回 status="running" + 自导航 nextCall，随后按 nextCall 原样调用即可拿到最终 reply
  const slowAsk = await client.callTool<{
    status: string;
    taskId: string;
    conversationId?: string;
    nextCall?: { tool: string; arguments: Record<string, unknown> };
  }>("roamer_ask", {
    source: fx.codexId,
    cwd: fx.workspaceDir,
    prompt: "[SLOW_TASK] 请深度审查模块依赖拓扑",
    waitSec: 0.2,
  });
  assert.equal(slowAsk.isError, false, slowAsk.rawText);
  assert.equal(slowAsk.data.status, "running");
  assert.ok(slowAsk.data.taskId);
  assert.equal(slowAsk.data.nextCall?.tool, "roamer_task");
  assert.equal(slowAsk.data.nextCall?.arguments.action, "wait");
  assert.equal(slowAsk.data.nextCall?.arguments.taskId, slowAsk.data.taskId);

  const followNextCall = await client.callTool<{
    status: string;
    conversationId: string;
    reply: string;
  }>(slowAsk.data.nextCall!.tool, slowAsk.data.nextCall!.arguments);
  assert.equal(followNextCall.isError, false, followNextCall.rawText);
  assert.equal(followNextCall.data.status, "completed");
  assert.match(followNextCall.data.reply, /计算结果 42/);

  // B. 核心安全解耦验证：外部客户端在 roamer_ask 等待期间断开 HTTP 连接（切窗口/网络抖动）-> 绝不能杀掉正在跑的后台子进程！
  const abortCtrl = new AbortController();
  const disconnectedAskPromise = client
    .callTool("roamer_ask", {
      source: fx.codexId,
      cwd: fx.workspaceDir,
      prompt: "[DISCONNECT_HOLD] 长耗时架构重构任务",
      waitSec: 25,
    }, abortCtrl.signal)
    .catch((err: unknown) => err);

  const spawnedDisconnectChild = await waitForCondition(
    () =>
      fs.existsSync(pidDir) &&
      fs.readdirSync(pidDir).some((f) => f.startsWith("disconnect-") && f.endsWith(".pid")),
    4000,
  );
  assert.equal(spawnedDisconnectChild, true, "真实后台子进程应当已启动并记录 PID");
  const pidFile = fs
    .readdirSync(pidDir)
    .find((f) => f.startsWith("disconnect-") && f.endsWith(".pid"))!;
  const { pid: runningChildPid } = JSON.parse(
    fs.readFileSync(path.join(pidDir, pidFile), "utf8"),
  ) as { pid: number; sessionId: string };
  assert.equal(isPidAlive(runningChildPid), true);

  // 强制切断当次 RPC HTTP 请求连接！
  abortCtrl.abort();
  await disconnectedAskPromise;

  // 给服务端 socket close 事件充足传播窗口，断言后台 CLI 子进程依然存活！
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(
    isPidAlive(runningChildPid),
    true,
    "外部客户端中途断开 roamer_ask RPC 等待连接时，严禁连带中断 CollabTaskService 正在运行的后台子进程",
  );

  // 通过 roamer_task 查询并主动 probe 对方状态 -> 确认任务仍在 running 且 managedCliRunning=true
  const statusList = await client.callTool<{
    items: Array<{ id: string; status: string; running: boolean }>;
  }>("roamer_task", {
    action: "status",
    source: fx.codexId,
  });
  assert.equal(statusList.isError, false, statusList.rawText);
  const activeTask = statusList.data.items.find((it) => it.running);
  assert.ok(activeTask, "断连后后台任务必须在 CollabTaskService 中继续处于 running 态");

  const probeRes = await client.callTool<{
    managedCliRunning: boolean;
    summaryText: string;
  }>("roamer_task", {
    action: "probe",
    taskId: activeTask.id,
  });
  assert.equal(probeRes.isError, false, probeRes.rawText);
  assert.equal(probeRes.data.managedCliRunning, true);

  // 唯独显式调用 roamer_task({ action: "cancel", taskId }) 才真正终止后台子进程树
  const cancelRes = await client.callTool<{
    ok: boolean;
    status: string;
  }>("roamer_task", {
    action: "cancel",
    taskId: activeTask.id,
  });
  assert.equal(cancelRes.isError, false, cancelRes.rawText);
  assert.equal(cancelRes.data.status, "cancelled");

  const childKilled = await waitForCondition(() => !isPidAlive(runningChildPid), 4000);
  assert.equal(childKilled, true, "显式调用 roamer_task(cancel) 后必须彻底终止后台子进程树");
});

test("阶段 4 黑盒契约 4：roamer_standby（wait/check）、roamer_sources、roamer_rename 二合一改名与旧盘 mcp.json 工具名单向迁移", async (t) => {
  const fx = createIsolatedProtocolEnv(t, "roamer-mcp-pnp-4-");

  // 1. 旧盘 mcp.json 含旧版 archive_* 工具列表 -> 单向迁移为对应 roamer_* 工具且写盘净化
  const legacyMcpPath = path.join(fx.dataDir, "mcp.json");
  fs.writeFileSync(
    legacyMcpPath,
    JSON.stringify(
      {
        version: 1,
        schemaRevision: 4,
        enabled: true,
        allowInjection: true,
        allowAutoWake: false,
        exposedSources: [fx.codexId],
        enabledTools: [
          "archive_list_sources",
          "archive_read_conversation",
          "archive_search",
          "archive_enqueue_context",
          "archive_wait_for_context",
        ],
      },
      null,
      2,
    ),
    "utf8",
  );

  const mcpStore = new McpConfigStore(fx.dataDir);
  const migrated = mcpStore.getConfig();
  assert.equal(
    migrated.enabledTools.some((name) => name.startsWith("archive_")),
    false,
    "旧盘 mcp.json 读取后必须单向升级为 roamer_* 工具名，零残留 archive_*",
  );
  assert.ok(migrated.enabledTools.includes("roamer_sources"));
  assert.ok(migrated.enabledTools.includes("roamer_read"));
  assert.ok(migrated.enabledTools.includes("roamer_search"));
  assert.ok(migrated.enabledTools.includes("roamer_ask"));
  assert.ok(migrated.enabledTools.includes("roamer_task"));
  assert.ok(migrated.enabledTools.includes("roamer_standby"));
  assert.ok(migrated.enabledTools.includes("roamer_rename"));

  const srv = await fx.start(mcpStore);

  const client = new BlackBoxMcpClient(`${srv.url}/mcp`);
  await client.initialize();

  // 2. roamer_sources
  const sourcesRes = await client.callTool<{
    enabledCount: number;
    sources: Array<{ id: string; runtime: { cliAvailable: boolean } }>;
  }>("roamer_sources", {});
  assert.equal(sourcesRes.isError, false, sourcesRes.rawText);
  assert.equal(sourcesRes.data.enabledCount, 1);
  assert.equal(sourcesRes.data.sources[0]?.id, fx.codexId);

  // 3. roamer_rename (target="workspace")
  const renameWs = await client.callTool<{
    target: string;
    source: string;
    name: string;
  }>("roamer_rename", {
    target: "workspace",
    source: fx.codexId,
    idOrCwd: fx.workspaceDir,
    name: "漫游机二期核心工程",
  });
  assert.equal(renameWs.isError, false, renameWs.rawText);
  assert.equal(renameWs.data.name, "漫游机二期核心工程");

  // 4. roamer_standby (mode="wait" 实时接信 + mode="check" 非阻塞检查)
  const standbyConvId = "77777777-7777-4777-8777-777777777777";
  const emptyCheck = await client.callTool<{
    item: unknown;
    timedOut?: boolean;
  }>("roamer_standby", {
    mode: "check",
    source: fx.codexId,
    conversationId: standbyConvId,
  });
  assert.equal(emptyCheck.isError, false, emptyCheck.rawText);
  assert.equal(emptyCheck.data.item, null);

  const waitPromise = client.callTool<{
    item: { content: string } | null;
    timedOut: boolean;
  }>("roamer_standby", {
    mode: "wait",
    source: fx.codexId,
    conversationId: standbyConvId,
    timeoutSec: 5,
  });

  await new Promise((r) => setTimeout(r, 80));
  // 处于原地待命的会话被 roamer_ask 投递时，直接转交待命端认领而不抢跑后台 CLI
  const handoffAsk = await client.callTool<{
    status: string;
    handedToStandby?: boolean;
  }>("roamer_ask", {
    source: fx.codexId,
    conversationId: standbyConvId,
    prompt: "发给待命窗口的协作消息",
    waitSec: 0,
  });
  assert.equal(handoffAsk.isError, false, handoffAsk.rawText);

  const claimed = await waitPromise;
  assert.equal(claimed.isError, false, claimed.rawText);
  assert.equal(claimed.data.timedOut, false);
  assert.equal(claimed.data.item?.content, "发给待命窗口的协作消息");
});
