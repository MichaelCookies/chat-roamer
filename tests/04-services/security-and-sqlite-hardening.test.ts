import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseCodexRolloutEvents } from "../../plugins/codex/parser";
import { detectPluginDeepLink } from "../../shared/text-utils";
import type { SourcePluginSummary } from "../../shared/types";
import { createArchiveHttpServer, startArchiveServerAsync } from "../../server/index";
import { McpConfigStore } from "../../server/services/mcp-config";
import { LocalMetaStore } from "../../server/meta-store";
import { CodexArchiveInstance } from "../support/reader-fixtures";
import { SourcePluginRegistry } from "../../server/providers/registry";
import type { ArchiveSourcePlugin } from "../../server/providers/types";
import { discoverRunningMcpUrl } from "../../server/runtime-discovery";
import { SourceConfigStore } from "../../server/source-config";

const require = createRequire(import.meta.url);

function rawHttpRequest(options: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: options.port,
        method: options.method,
        path: options.path,
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test("Security guard blocks cross-site Origin, Sec-Fetch-Site, and DNS-rebinding Host while allowing loopback and CLI callers", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-sec-"));
  const registry = new SourcePluginRegistry([], {
    configStore: new SourceConfigStore(path.join(tempDir, "sources.json")),
    metaStore: new LocalMetaStore(path.join(tempDir, "meta.json")),
    env: {},
  });
  const mcpConfigStore = new McpConfigStore(path.join(tempDir, "mcp.json"));
  await mcpConfigStore.updateConfig({ enabled: true });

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
    const { port } = server.address() as AddressInfo;

    const evilOriginMcp = await rawHttpRequest({
      port,
      method: "POST",
      path: "/mcp",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    assert.equal(evilOriginMcp.status, 403);
    assert.equal(evilOriginMcp.headers["access-control-allow-origin"], undefined);

    const crossSiteApi = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/sources",
      headers: {
        Host: `127.0.0.1:${port}`,
        "Sec-Fetch-Site": "cross-site",
      },
    });
    assert.equal(crossSiteApi.status, 403);

    const dnsRebindHost = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/mcp/capabilities",
      headers: {
        Host: `attacker.example:${port}`,
      },
    });
    assert.equal(dnsRebindHost.status, 403);

    const loopbackOriginMcp = await rawHttpRequest({
      port,
      method: "POST",
      path: "/mcp",
      headers: {
        Host: `127.0.0.1:${port}`,
        Origin: `http://127.0.0.1:${port}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
    });
    assert.equal(loopbackOriginMcp.status, 200);
    assert.equal(
      loopbackOriginMcp.headers["access-control-allow-origin"],
      `http://127.0.0.1:${port}`,
    );

    const cliCapabilities = await rawHttpRequest({
      port,
      method: "GET",
      path: "/api/mcp/capabilities",
      headers: { Host: `127.0.0.1:${port}` },
    });
    assert.equal(cliCapabilities.status, 200);
    assert.equal(cliCapabilities.headers["access-control-allow-origin"], undefined);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("LocalMetaStore serializes 20 concurrent updates and reloads external mtime changes", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-atomic-"));
  const metaPath = path.join(tempDir, "meta.json");

  try {
    const store = new LocalMetaStore(metaPath);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        store.update(`codex:item-${i}`, {
          starred: i % 2 === 0,
          tags: [`tag-${i}`],
          note: `note-${i}`,
        }),
      ),
    );

    const all = await store.getAll();
    assert.equal(Object.keys(all).length, 20);
    for (let i = 0; i < 20; i += 1) {
      assert.equal(all[`codex:item-${i}`].note, `note-${i}`);
    }

    // 模拟外部进程写入磁盘并确保 mtimeMs 前移后不会丢失外部变更
    const currentDisk = JSON.parse(fs.readFileSync(metaPath, "utf-8")) as {
      version: number;
      conversations: Record<string, { starred: boolean; tags: string[]; note: string }>;
    };
    currentDisk.conversations["codex:external"] = {
      starred: true,
      tags: ["external"],
      note: "from-disk",
    };
    await new Promise((resolve) => setTimeout(resolve, 25));
    fs.writeFileSync(metaPath, JSON.stringify(currentDisk, null, 2), "utf-8");

    const ext = await store.get("codex:external");
    assert.equal(ext.note, "from-disk");

    await store.update("codex:new-after-external", { note: "kept" });
    const afterAll = await store.getAll();
    assert.equal(afterAll["codex:external"].note, "from-disk");
    assert.equal(afterAll["codex:new-after-external"].note, "kept");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Codex SQLite search preserves underscores, resists tool-log flood, resolves real turns, and parses byte-truncated multi-segment history", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-codex-synth-"));
  const { DatabaseSync } = require("node:sqlite") as {
    DatabaseSync: new (p: string) => {
      exec(sql: string): void;
      prepare(sql: string): { run(...args: unknown[]): void };
      close(): void;
    };
  };

  try {
    const rootId = "11111111-1111-4111-8111-111111111111";
    const seg2Id = "22222222-2222-4222-8222-222222222222";
    const sessionsDir = path.join(tempDir, "sessions", "2026", "12", "08");
    fs.mkdirSync(sessionsDir, { recursive: true });

    const seg1Path = path.join(sessionsDir, `rollout-2026-12-08-${rootId}.jsonl`);
    const seg2Path = path.join(
      sessionsDir,
      `rollout-2026-12-08-${rootId}_${seg2Id}.jsonl`,
    );

    const seg1KeepLines = [
      JSON.stringify({
        timestamp: "2026-12-08T01:00:00Z",
        type: "session_meta",
        payload: { id: rootId, cwd: "D:\\work\\demo" },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T01:00:01Z",
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: {
            type: "UserMessage",
            id: "u1",
            content: [{ type: "text", text: "第一轮提问：先看配置" }],
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T01:00:02Z",
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: {
            type: "AgentMessage",
            id: "a1",
            content: [{ type: "text", text: "第一轮已检查完毕。" }],
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T01:00:03Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 1000,
              output_tokens: 600,
              reasoning_output_tokens: 200,
              total_tokens: 1600,
            },
          },
        },
      }),
    ];
    const seg1KeepText = `${seg1KeepLines.join("\n")}\n`;
    const endByteOffset = Buffer.byteLength(seg1KeepText, "utf-8");
    const seg1AbandonedLine = `${JSON.stringify({
      timestamp: "2026-12-08T01:00:10Z",
      type: "event_msg",
      payload: {
        type: "item_completed",
        item: {
          type: "UserMessage",
          id: "u-abandoned",
          content: [{ type: "text", text: "被字节偏移裁剪掉的废弃分支" }],
        },
      },
    })}\n`;
    fs.writeFileSync(seg1Path, seg1KeepText + seg1AbandonedLine, "utf-8");

    const seg2Lines = [
      JSON.stringify({
        timestamp: "2026-12-08T02:00:00Z",
        type: "session_meta",
        payload: {
          id: seg2Id,
          history_base: {
            thread_id: rootId,
            end_byte_offset: endByteOffset,
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T02:00:01Z",
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: {
            type: "UserMessage",
            id: "u2",
            content: [{ type: "text", text: "第二轮提问：排查网关路由" }],
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T02:00:02Z",
        type: "event_msg",
        payload: {
          type: "item_completed",
          item: {
            type: "AgentMessage",
            id: "a2",
            content: [
              {
                type: "text",
                text: "第二轮结论：问题出在 mcp_gateway 模块的跨源头部。",
              },
            ],
          },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-08T02:00:03Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              input_tokens: 300,
              output_tokens: 150,
              reasoning_output_tokens: 50,
              total_tokens: 450,
            },
            last_token_usage: {
              total_tokens: 450,
            },
          },
        },
      }),
    ];
    fs.writeFileSync(seg2Path, `${seg2Lines.join("\n")}\n`, "utf-8");

    // 刻意将两个分段文件设置为完全相同的 mtimeMs，验证拓扑叶子判定不依赖 mtime
    const fixedTime = new Date("2026-12-08T02:00:05Z");
    fs.utimesSync(seg1Path, fixedTime, fixedTime);
    fs.utimesSync(seg2Path, fixedTime, fixedTime);

    const stateDb = new DatabaseSync(path.join(tempDir, "state_1.sqlite"));
    stateDb.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY,
        rollout_path TEXT,
        created_at INTEGER,
        updated_at INTEGER,
        source TEXT,
        cwd TEXT,
        title TEXT,
        name TEXT,
        archived INTEGER,
        tokens_used INTEGER,
        first_user_message TEXT,
        model TEXT,
        reasoning_effort TEXT,
        git_branch TEXT,
        preview TEXT,
        thread_source TEXT
      );
    `);
    stateDb
      .prepare(
        `INSERT INTO threads (id, rollout_path, created_at, updated_at, cwd, title, archived, tokens_used, model, thread_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rootId,
        null,
        1765155600,
        1765159200,
        "D:\\work\\demo",
        "网关排查",
        0,
        2050,
        "gpt-6-sol",
        "user",
      );
    stateDb.close();

    const historyDb = new DatabaseSync(
      path.join(tempDir, "thread_history_1.sqlite"),
    );
    historyDb.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT,
        item_type TEXT,
        item_json TEXT,
        created_at_ms INTEGER
      );
    `);
    const insertItem = historyDb.prepare(
      `INSERT INTO thread_items (thread_id, item_type, item_json, created_at_ms) VALUES (?, ?, ?, ?)`,
    );
    insertItem.run(
      seg2Id,
      "agentMessage",
      JSON.stringify({ text: "第二轮结论：问题出在 mcp_gateway 模块的跨源头部。" }),
      1000,
    );
    for (let i = 0; i < 420; i += 1) {
      insertItem.run(
        seg2Id,
        "commandExecution",
        JSON.stringify({ output: `noise log line ${i} containing mcp_gateway` }),
        2000 + i,
      );
    }
    historyDb.close();

    const instance = new CodexArchiveInstance(
      tempDir,
      new LocalMetaStore(path.join(tempDir, "meta.json")),
    );

    const detail = await instance.getConversation(rootId);
    assert.ok(detail);
    assert.equal(detail.segmentCount, 2);
    assert.equal(detail.stats.turnCount, 2);
    assert.equal(detail.stats.totalTokens, 2050);
    assert.equal(detail.stats.userTokens, 1300);
    assert.equal(detail.stats.thoughtTokens, 250);
    assert.equal(detail.stats.modelTokens, 500);
    assert.ok(
      !JSON.stringify(detail.messages).includes("被字节偏移裁剪掉的废弃分支"),
    );

    const hits = await instance.searchConversations("mcp_gateway");
    assert.equal(hits.length, 1);
    const bodyMatch = hits[0].matches.find((m) =>
      m.snippet.includes("mcp_gateway"),
    );
    assert.ok(bodyMatch, "Expected snake_case body match to survive tool-log flood");
    assert.equal(bodyMatch.turnNumber, 2);
    assert.notEqual(bodyMatch.messageId, "msg-1");

    // 验证内存索引命中：清掉 detailCache 后再查 getConversation 不再重新扫盘
    const origWalk = (instance as unknown as { scanRolloutFiles: () => Promise<unknown> })
      .scanRolloutFiles;
    let walkCalls = 0;
    (instance as unknown as { scanRolloutFiles: () => Promise<unknown> }).scanRolloutFiles =
      async () => {
        walkCalls += 1;
        return origWalk.call(instance);
      };
    const detail2 = await instance.getConversation(rootId);
    assert.ok(detail2);
    assert.equal(walkCalls, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  // 直接验证 parseCodexRolloutEvents 跨段累计计数延续场景
  const continued = parseCodexRolloutEvents(
    [
      {
        segmentId: "s1",
        lines: [
          JSON.stringify({
            type: "event_msg",
            payload: {
              type: "token_count",
              info: {
                total_token_usage: {
                  input_tokens: 1000,
                  output_tokens: 500,
                  reasoning_output_tokens: 100,
                  total_tokens: 1500,
                },
              },
            },
          }),
        ],
      },
      {
        segmentId: "s2",
        lines: [
          JSON.stringify({
            type: "event_msg",
            payload: {
              type: "token_count",
              info: {
                total_token_usage: {
                  input_tokens: 1400,
                  output_tokens: 700,
                  reasoning_output_tokens: 150,
                  total_tokens: 2100,
                },
                last_token_usage: { total_tokens: 600 },
              },
            },
          }),
        ],
      },
    ],
    { id: "test-continued" },
  );
  assert.equal(continued.stats.totalTokens, 2100);
});

test("Runtime discovery finds dynamic port, source toggle broadcasts tools/list_changed, and multi-SSE streams isolate close events", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "archive-runtime-"));
  const prevDataDir = process.env.ARCHIVE_DATA_DIR;
  process.env.ARCHIVE_DATA_DIR = tempDir;

  const mockPlugin: ArchiveSourcePlugin = {
    id: "claude",
    name: "Claude Code",
    title: "Claude Code 档案馆",
    description: "Mock Claude plugin",
    icon: "chat",
    defaultEnabled: true,
    defaultDirHint: "~/.claude",
    capabilities: {
      supportsDeepLink: true,
      deepLinkPrefixes: ["claude://sessions/"],
    },
    resolveDefaultDir: () => tempDir,
    createInstance: ({ rootDir }) => ({
      sourceId: "claude",
      getRootDir: () => rootDir,
      setRootDir: async () => ({
        archiveDir: rootDir,
        source: "claude",
        items: [],
        totals: {
          conversations: 0,
          turns: 0,
          tokens: 0,
          thoughtTokens: 0,
          groundingReplies: 0,
        },
      }),
      listConversations: async () => ({
        archiveDir: rootDir,
        source: "claude",
        dirExists: true,
        items: [],
        totals: {
          conversations: 0,
          turns: 0,
          tokens: 0,
          thoughtTokens: 0,
          groundingReplies: 0,
        },
      }),
      getConversation: async () => null,
      updateConversationMeta: async () => null,
      searchConversations: async () => [],
    }),
  };

  const registry = new SourcePluginRegistry([mockPlugin], {
    configStore: new SourceConfigStore(path.join(tempDir, "sources.json")),
    metaStore: new LocalMetaStore(path.join(tempDir, "meta.json")),
    env: {},
  });
  const mcpConfigStore = new McpConfigStore(path.join(tempDir, "mcp.json"));
  await mcpConfigStore.updateConfig({
    enabled: true,
    exposedSources: ["claude"],
  });

  const started = await startArchiveServerAsync({
    registry,
    mcpConfigStore,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
    writeRuntimeFile: true,
  });

  try {
    const discovered = discoverRunningMcpUrl([tempDir]);
    assert.equal(discovered, `${started.url}/mcp`);

    // 同一 sessionId 建立两个 SSE 流：先关闭流 1 时，流 2 仍保持活跃并收到 tools/list_changed
    const initRes = await fetch(`${started.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-11-25", clientInfo: { name: "multi-sse", version: "1.0" } },
      }),
    });
    assert.equal(initRes.status, 200);
    const sid = initRes.headers.get("mcp-session-id")!;
    assert.ok(sid);
    const ctrl1 = new AbortController();
    const ctrl2 = new AbortController();

    const res1 = await fetch(`${started.url}/mcp`, {
      headers: { Accept: "text/event-stream", "Mcp-Session-Id": sid },
      signal: ctrl1.signal,
    });
    const res2 = await fetch(`${started.url}/mcp`, {
      headers: { Accept: "text/event-stream", "Mcp-Session-Id": sid },
      signal: ctrl2.signal,
    });
    assert.equal(res1.status, 200);
    assert.equal(res2.status, 200);

    ctrl1.abort();
    await new Promise((r) => setTimeout(r, 80));

    const patchSourceRes = await fetch(`${started.url}/api/sources/claude`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(patchSourceRes.status, 200);

    const reader2 = res2.body!.getReader();
    const decoder = new TextDecoder();
    let sseText = "";
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const { done, value } = await reader2.read();
      if (done) break;
      sseText += decoder.decode(value, { stream: true });
      if (sseText.includes("notifications/tools/list_changed")) break;
    }
    assert.ok(sseText.includes("notifications/tools/list_changed"));
    ctrl2.abort();
  } finally {
    await started.shutdown();
    assert.equal(discoverRunningMcpUrl([tempDir]), null);
    if (prevDataDir === undefined) delete process.env.ARCHIVE_DATA_DIR;
    else process.env.ARCHIVE_DATA_DIR = prevDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("detectPluginDeepLink generically matches plugin deepLinkPrefixes and UUIDs", () => {
  const plugins: SourcePluginSummary[] = [
    {
      id: "claude",
      name: "Claude",
      title: "Claude",
      description: "",
      icon: "chat",
      enabled: true,
      rootDir: "/tmp/claude",
      defaultDirHint: "~/.claude",
      dirExists: true,
      capabilities: {
        supportsDeepLink: true,
        deepLinkPrefixes: ["claude://sessions/"],
      },
    },
    {
      id: "codex",
      name: "Codex",
      title: "Codex",
      description: "",
      icon: "terminal",
      enabled: true,
      rootDir: "/tmp/codex",
      defaultDirHint: "~/.codex",
      dirExists: true,
      capabilities: {
        supportsDeepLink: true,
        deepLinkPrefixes: ["codex://threads/", "codex://thread/"],
        acceptsUuidDeepLink: true,
      },
    },
  ];

  const claudeHit = detectPluginDeepLink("claude://sessions/sess_abc123", plugins);
  assert.deepEqual(claudeHit, {
    sourceId: "claude",
    input: "claude://sessions/sess_abc123",
    extractedId: "sess_abc123",
  });

  const uuidHit = detectPluginDeepLink(
    "01A1912A-8CFA-7640-B8BD-93ECA615F782",
    plugins,
  );
  assert.deepEqual(uuidHit, {
    sourceId: "codex",
    input: "01A1912A-8CFA-7640-B8BD-93ECA615F782",
    extractedId: "01a1912a-8cfa-7640-b8bd-93eca615f782",
  });

  assert.equal(detectPluginDeepLink("普通搜索关键词", plugins), null);
});
