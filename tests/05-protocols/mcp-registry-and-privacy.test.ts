import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type {
  ConversationDetail,
  McpCapabilitiesResponse,
  McpStatusResponse,
} from "../../shared/types";
import { createArchiveHttpServer } from "../../server/index";
import { DEFAULT_PREFERRED_PORT, McpConfigStore, readPreferredPort } from "../../server/services/mcp-config";
import {
  getProjectProgressForMcp,
  listConversationsForMcp,
  type McpExecutionScope,
} from "../../server/services/archive-query-service";
import { LocalMetaStore } from "../../server/meta-store";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import type { ArchiveSourcePlugin } from "../../server/providers/types";
import { SourceConfigStore } from "../../server/source-config";

function createMockPlugin(
  id: string,
  name: string,
  detail: ConversationDetail,
  onList?: () => void,
): ArchiveSourcePlugin {
  return {
    id,
    name,
    title: `${name} 会话档案馆`,
    description: `Mock ${name} source plugin`,
    icon: id === "aistudio" ? "folder" : "terminal",
    defaultEnabled: true,
    defaultDirHint: `./mock/${id}`,
    capabilities: {
      supportsWorkspaceCwd: true,
      supportsToolCalls: true,
    },
    resolveDefaultDir: () => path.join(os.tmpdir(), `mock-${id}`),
    createInstance: ({ rootDir }) => ({
      sourceId: id,
      getRootDir: () => rootDir,
      setRootDir: async () => ({
        archiveDir: rootDir,
        source: id,
        items: [],
        totals: {
          conversations: 0,
          turns: 0,
          tokens: 0,
          thoughtTokens: 0,
          groundingReplies: 0,
        },
      }),
      listConversations: async () => {
        onList?.();
        return {
          archiveDir: rootDir,
          source: id,
          dirExists: true,
          counts: { active: 1, archived: 0, internal: 0 },
          items: [detail],
          totals: {
            conversations: 1,
            turns: 1,
            tokens: detail.stats.totalTokens,
            thoughtTokens: 0,
            groundingReplies: 0,
          },
        };
      },
      getConversation: async (cid) => (cid === detail.id ? detail : null),
      updateConversationMeta: async () => null,
      searchConversations: async () => [],
    }),
  };
}

function makeMockDetail(
  id: string,
  source: string,
  title: string,
  cwd: string,
): ConversationDetail {
  return {
    id,
    source,
    filename: `${id}.json`,
    title,
    model: "test-model",
    modelLabel: "Test Model",
    sizeBytes: 1024,
    updatedAt: "2026-12-08T06:00:00.000Z",
    startedAt: "2026-12-08T05:30:00.000Z",
    endedAt: "2026-12-08T06:00:00.000Z",
    preview: `Preview for ${title}`,
    hasSystemInstruction: false,
    searchEnabled: false,
    cwd,
    stats: {
      turnCount: 1,
      userMessageCount: 1,
      modelMessageCount: 1,
      thoughtCount: 0,
      groundingCount: 0,
      attachmentCount: 0,
      toolCallCount: 1,
      userTokens: 100,
      modelTokens: 200,
      thoughtTokens: 0,
      totalTokens: 300,
      charCount: 40,
    },
    meta: { starred: false, tags: [source], note: "测试批注" },
    environmentInfo: [{ label: "工作区", value: cwd }],
    systemInstruction: "",
    citations: [],
    pendingInputs: [],
    messages: [
      {
        id: `${id}-m1`,
        turnNumber: 1,
        role: "user",
        text: "请总结多源插件进展",
      },
      {
        id: `${id}-m2`,
        turnNumber: 1,
        role: "model",
        text: "已完成 registry 与网关拆分。",
        toolCalls: [
          {
            id: "tc-1",
            kind: "fileChange",
            title: "modify: registry.ts",
            files: [{ path: "server/providers/registry.ts", kind: "update" }],
          },
        ],
      },
    ],
  };
}

test("SourcePluginRegistry loads plugins on demand, skips disabled scans, and integrates third-party plugins into scoped MCP queries", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-registry-"));
  let claudeScanCount = 0;

  const mockClaudeDetail = makeMockDetail(
    "claude-sess-1",
    "mock-claude",
    "Claude 接入重构进度",
    "D:\\demo\\multi-source",
  );
  const mockClaudePlugin = createMockPlugin(
    "mock-claude",
    "Claude",
    mockClaudeDetail,
    () => {
      claudeScanCount += 1;
    },
  );

  try {
    const configStore = new SourceConfigStore(path.join(tempDir, "sources.json"));
    const metaStore = new LocalMetaStore(path.join(tempDir, "meta.json"));
    const registry = new SourcePluginRegistry([mockClaudePlugin], {
      configStore,
      metaStore,
      env: {},
    });

    const scope: McpExecutionScope = {
      registry,
      allowedSourceIds: ["mock-claude"],
      privacy: { allowThoughts: false, allowArchived: true, allowInternal: false },
    };

    // 停用插件后，后端不得再创建实例也不触发扫描
    await registry.updateSource("mock-claude", { enabled: false });
    assert.equal(registry.getEnabledInstance("mock-claude"), null);
    const disabledList = await listConversationsForMcp(scope, {});
    assert.equal(disabledList.totalMatched, 0);
    assert.equal(claudeScanCount, 0);

    // 重新启用插件后，无需改动核心代码即可被作用域内 MCP 聚合查询命中
    await registry.updateSource("mock-claude", { enabled: true });
    assert.ok(registry.getEnabledInstance("mock-claude"));
    const enabledList = await listConversationsForMcp(scope, {});
    assert.equal(enabledList.totalMatched, 1);
    assert.equal(enabledList.conversations[0].source, "mock-claude");
    assert.ok(claudeScanCount >= 1);

    const progress = await getProjectProgressForMcp(scope, {
      cwdOrKeyword: "multi-source",
    });
    assert.equal(progress.conversationCount, 1);
    assert.deepEqual(progress.conversations[0].changedFiles, [
      "server/providers/registry.ts",
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Embedded MCP Gateway enforces default-closed policy, exposes capabilities API, scopes sources/tools/privacy, and supports stdio bridge telemetry", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-mcp-gw-"));
  const aiDetail = makeMockDetail(
    "ai-private-1",
    "aistudio",
    "个人隐私随笔",
    "D:\\personal\\notes",
  );
  const codexDetail = makeMockDetail(
    "codex-eng-1",
    "codex",
    "RK3576 SDK 构建进度",
    "D:\\work\\rk3576",
  );

  const registry = new SourcePluginRegistry(
    [
      createMockPlugin("aistudio", "AI Studio", aiDetail),
      createMockPlugin("codex", "Codex", codexDetail),
    ],
    {
      configStore: new SourceConfigStore(path.join(tempDir, "sources.json")),
      metaStore: new LocalMetaStore(path.join(tempDir, "meta.json")),
      env: {},
    },
  );
  const mcpConfigStore = new McpConfigStore(path.join(tempDir, "mcp.json"));
  const server = createArchiveHttpServer({
    registry,
    mcpConfigStore,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. 默认安全关闭、未勾选暴露数据源
    const capRes1 = await fetch(`${baseUrl}/api/mcp/capabilities`);
    assert.equal(capRes1.status, 200);
    const cap1 = (await capRes1.json()) as McpCapabilitiesResponse;
    assert.equal(cap1.enabled, false);
    assert.deepEqual(cap1.effectiveSources, []);

    // 2. 关闭状态下调用 /mcp 返回 503 并计入策略拦截统计
    const disabledRpc = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(disabledRpc.status, 503);

    const status1 = (await (
      await fetch(`${baseUrl}/api/mcp/status`)
    ).json()) as McpStatusResponse;
    assert.equal(status1.telemetry.blockedCalls, 1);

    // 3. 在主程序仅授权 codex 与 2 个工具，隔离隐私数据源 aistudio
    const patchRes = await fetch(`${baseUrl}/api/mcp/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: true,
        exposedSources: ["codex"],
        enabledTools: ["roamer_sources", "roamer_search"],
        privacy: { allowThoughts: false },
      }),
    });
    assert.equal(patchRes.status, 200);

    const cap2 = (await (
      await fetch(`${baseUrl}/api/mcp/capabilities`)
    ).json()) as McpCapabilitiesResponse;
    assert.equal(cap2.enabled, true);
    assert.deepEqual(
      cap2.effectiveSources.map((s) => s.id),
      ["codex"],
    );
    assert.deepEqual(
      cap2.effectiveTools.map((t) => t.name),
      ["roamer_sources", "roamer_search"],
    );

    // 4. Streamable HTTP: initialize -> tools/list -> tools/call (允许 vs 拦截)
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 10,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "test-agent", version: "1.0" },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get("mcp-session-id") || "";
    assert.ok(sid.length > 0);

    const listRes = (await (
      await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Mcp-Session-Id": sid,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/list" }),
      })
    ).json()) as { result: { tools: Array<{ name: string }> } };
    assert.deepEqual(
      listRes.result.tools.map((t) => t.name),
      ["roamer_sources", "roamer_search"],
    );

    const progressRes = (await (
      await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Mcp-Session-Id": sid,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 12,
          method: "tools/call",
          params: {
            name: "roamer_search",
            arguments: { groupBy: "workspace", query: "rk3576" },
          },
        }),
      })
    ).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    assert.notEqual(progressRes.result.isError, true);
    const progressData = JSON.parse(progressRes.result.content[0].text) as {
      sourcesQueried: string[];
      conversationCount: number;
    };
    assert.deepEqual(progressData.sourcesQueried, ["codex"]);
    assert.equal(progressData.conversationCount, 1);

    // 未开启的 roamer_read 应被拦截
    const blockedSearchRes = (await (
      await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Mcp-Session-Id": sid,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 13,
          method: "tools/call",
          params: {
            name: "roamer_read",
            arguments: { conversationId: "01a26daa-c495-7c61-9ac2-d790ad8c1111" },
          },
        }),
      })
    ).json()) as { result: { isError?: boolean } };
    assert.equal(blockedSearchRes.result.isError, true);

    // 5. 测试 stdio 转发桥连接同一网关并在遥测中记录 stdio-bridge 会话
    const mcpEntry = path.resolve(process.cwd(), "server/mcp.ts");
    const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
    const child = spawn(process.execPath, [tsxCli, mcpEntry], {
      cwd: process.cwd(),
      env: { ...process.env, ARCHIVE_MCP_URL: `${baseUrl}/mcp` },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const bridgeResponses: Array<Record<string, unknown>> = [];
    let buffer = "";
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf-8");
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (line.trim()) {
          bridgeResponses.push(JSON.parse(line) as Record<string, unknown>);
        }
      }
    });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          clientInfo: { name: "bridge-cli", version: "0.9" },
        },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "roamer_sources", arguments: {} },
      })}\n`,
    );

    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => {
        reject(new Error(`MCP bridge timeout, received: ${bridgeResponses.length}`));
      }, 8000);
      const poll = setInterval(() => {
        if (bridgeResponses.length >= 2) {
          clearInterval(poll);
          clearTimeout(deadline);
          resolve();
        }
      }, 50);
    });
    child.kill();

    const bridgeCall = bridgeResponses.find((r) => r.id === 21) as {
      result: { content: Array<{ text: string }> };
    };
    const srcList = JSON.parse(bridgeCall.result.content[0].text) as {
      sources: Array<{ id: string }>;
    };
    assert.deepEqual(
      srcList.sources.map((s) => s.id),
      ["codex"],
    );

    const status2 = (await (
      await fetch(`${baseUrl}/api/mcp/status`)
    ).json()) as McpStatusResponse;
    assert.ok(
      status2.telemetry.sessions.some(
        (s) => s.clientName === "bridge-cli" && s.transport === "stdio-bridge",
      ),
    );
    assert.ok(
      status2.telemetry.sessions.some(
        (s) =>
          s.clientName === "test-agent" && s.transport === "streamable-http",
      ),
    );
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("McpConfigStore 持久化与校验 defaultSendMode、defaultMaxHops、preferredPort 及 readPreferredPort", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-mcp-cfg-"));
  const cfgPath = path.join(tempDir, "mcp.json");
  try {
    assert.equal(readPreferredPort(tempDir), DEFAULT_PREFERRED_PORT);
    const store = new McpConfigStore(cfgPath);
    assert.equal(store.getConfig().defaultSendMode, "auto");
    assert.equal(store.getConfig().defaultMaxHops, 3);
    assert.equal(store.getConfig().preferredPort, DEFAULT_PREFERRED_PORT);

    const updated = await store.updateConfig({
      defaultSendMode: "now",
      defaultMaxHops: 5,
      preferredPort: 19280,
    });
    assert.equal(updated.defaultSendMode, "now");
    assert.equal(updated.defaultMaxHops, 5);
    assert.equal(updated.preferredPort, 19280);
    assert.equal(readPreferredPort(tempDir), 19280);

    // 新建实例重新读取，确认持久化、范围校验拒绝及磁盘非法值安全回落
    const reloaded = new McpConfigStore(cfgPath);
    assert.equal(reloaded.getConfig().defaultSendMode, "now");
    assert.equal(reloaded.getConfig().defaultMaxHops, 5);
    assert.equal(reloaded.getConfig().preferredPort, 19280);

    await assert.rejects(reloaded.updateConfig({ defaultMaxHops: 99 }), /1 至 10/);
    await assert.rejects(reloaded.updateConfig({ preferredPort: 80 }), /1024 至 65535/);

    const nextMode = await reloaded.updateConfig({ defaultSendMode: "next" });
    assert.equal(nextMode.defaultSendMode, "next");
    assert.equal(nextMode.defaultMaxHops, 5);
    assert.equal(nextMode.preferredPort, 19280);

    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ version: 1, defaultSendMode: "invalid", defaultMaxHops: 99, preferredPort: 80 }),
      "utf-8",
    );
    assert.equal(readPreferredPort(tempDir), DEFAULT_PREFERRED_PORT);
    const fallbackStore = new McpConfigStore(cfgPath);
    assert.equal(fallbackStore.getConfig().defaultSendMode, "auto");
    assert.equal(fallbackStore.getConfig().defaultMaxHops, 3);
    assert.equal(fallbackStore.getConfig().preferredPort, DEFAULT_PREFERRED_PORT);

    // 旧版无 schemaRevision 的配置在含 archive_pull_context 时应单向迁移到 roamer_* 工具集，且尊重后续显式关闭
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        version: 1,
        enabled: true,
        enabledTools: ["archive_list_sources", "archive_pull_context"],
      }),
      "utf-8",
    );
    const migratedStore = new McpConfigStore(cfgPath);
    assert.ok(migratedStore.getConfig().enabledTools.includes("roamer_standby"));
    assert.ok(migratedStore.getConfig().enabledTools.includes("roamer_ask"));
    const optedOut = await migratedStore.updateConfig({
      enabledTools: ["roamer_sources"],
    });
    assert.ok(!optedOut.enabledTools.includes("roamer_standby"));
    assert.ok(!new McpConfigStore(cfgPath).getConfig().enabledTools.includes("roamer_standby"));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("MCP roamer_search 对 Codex 精确线程 UUID 严格执行隐私过滤，零元数据泄露", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-mcp-privacy-"));
  const codexHome = path.join(tempDir, "codex");
  const archivedDir = path.join(codexHome, "archived_sessions");
  const sessionDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(archivedDir, { recursive: true });
  fs.mkdirSync(sessionDir, { recursive: true });

  const archivedId = "01a26daa-c495-7c61-9ac2-d790ad8c1111";
  const subagentId = "01a26daa-c495-7c61-9ac2-d790ad8c2222";
  fs.writeFileSync(
    path.join(archivedDir, `rollout-2026-12-14T00-00-00-${archivedId}.jsonl`),
    [
      JSON.stringify({ timestamp: "2026-12-14T00:00:00Z", type: "session_meta", payload: { id: archivedId, cwd: "D:/secret/archived" } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "归档标题关键词" }] } } }),
    ].join("\n"),
    "utf-8",
  );
  fs.writeFileSync(
    path.join(sessionDir, `rollout-2026-12-14T00-05-00-${subagentId}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-14T00:05:00Z",
        type: "session_meta",
        payload: { id: subagentId, cwd: "D:/secret/internal", source: { subagent: { thread_spawn: { depth: 1 } } } },
      }),
      JSON.stringify({ timestamp: "2026-12-14T00:05:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "内部会话内容" }] } } }),
    ].join("\n"),
    "utf-8",
  );

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: tempDir, AGY_DIR: tempDir, AISTUDIO_ARCHIVE_DIR: tempDir },
    configStore: new SourceConfigStore(path.join(tempDir, "sources.json")),
    metaStore: new LocalMetaStore(path.join(tempDir, "meta.json")),
  });
  const configStore = new McpConfigStore(path.join(tempDir, "mcp.json"));
  await configStore.updateConfig({
    enabled: true,
    exposedSources: ["codex"],
    privacy: { allowArchived: false, allowInternal: false, allowThoughts: false },
  });

  const server = createArchiveHttpServer({
    registry,
    mcpConfigStore: configStore,
    serveStatic: false,
    dataDir: tempDir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const search = async (query: string, includeArchived = true) => {
      const res = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: baseUrl },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "roamer_search", arguments: { query, source: "codex", includeArchived } },
        }),
      });
      const json = (await res.json()) as { result: { content: Array<{ text: string }> } };
      return JSON.parse(json.result.content[0].text) as { totalMatched: number; hits: unknown[] };
    };

    assert.equal((await search(archivedId, true)).totalMatched, 0);
    assert.equal((await search(subagentId, true)).totalMatched, 0);

    await configStore.updateConfig({ privacy: { allowArchived: true, allowInternal: true } });
    assert.equal((await search(archivedId, true)).totalMatched, 1);
    assert.equal((await search(subagentId, true)).totalMatched, 1);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
