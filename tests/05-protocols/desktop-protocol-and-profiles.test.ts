import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { PRODUCT } from "../../shared/product";
import { isScratchConversation, isScratchWorkspacePath } from "../../shared/scratch-workspace";
import {
  buildProxiedApiHeaders,
  DESKTOP_AUTH_HEADER,
  isCanonicalRoamerAppUrl,
  mergeDesktopPrefsPatch,
  normalizeDesktopPrefsRecord,
  resolveRoamerStaticAsset,
  sanitizeExportPdfFilename,
  sanitizeMigratedLocalStorage,
  shouldResetCloseListenerOnNavigation,
} from "../../desktop/roamer-protocol.mjs";
import type { CliRunOptions } from "../../server/services/context-cli";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import type { ContextMail } from "../../shared/types";

function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function rawHttpRequest(params: {
  port: number;
  method?: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: http.IncomingHttpHeaders; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: params.port,
        method: params.method ?? "GET",
        path: params.path,
        headers: params.headers ?? {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            text: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("error", reject);
    if (params.body !== undefined) req.write(params.body);
    req.end();
  });
}

function writeClaudeFixture(claudeRoot: string, sessionId: string, titleText: string, cwd: string) {
  const projDir = path.join(claudeRoot, "projects", "demo-proj");
  fs.mkdirSync(projDir, { recursive: true });
  const lines = [
    JSON.stringify({
      type: "user",
      sessionId,
      cwd,
      timestamp: "2026-12-18T08:00:00.000Z",
      message: { role: "user", content: titleText },
    }),
    JSON.stringify({
      type: "assistant",
      sessionId,
      cwd,
      timestamp: "2026-12-18T08:00:05.000Z",
      message: {
        role: "assistant",
        model: "claude-sonnet-4-6",
        content: [{ type: "text", text: `回复：${titleText}` }],
        usage: { input_tokens: 120, output_tokens: 80 },
      },
    }),
  ];
  fs.writeFileSync(path.join(projDir, `${sessionId}.jsonl`), `${lines.join("\n")}\n`, "utf8");
}

function writeCodexFixture(codexRoot: string, threadId: string, titleText: string, cwd: string) {
  const dayDir = path.join(codexRoot, "sessions", "2026", "12", "18");
  fs.mkdirSync(dayDir, { recursive: true });
  const lines = [
    JSON.stringify({
      timestamp: "2026-12-18T09:00:00.000Z",
      type: "session_meta",
      payload: {
        id: threadId,
        timestamp: "2026-12-18T09:00:00.000Z",
        cwd,
        originator: "codex_cli_rs",
        cli_version: "0.10.0",
      },
    }),
    JSON.stringify({
      timestamp: "2026-12-18T09:00:01.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: titleText }],
      },
    }),
    JSON.stringify({
      timestamp: "2026-12-18T09:00:04.000Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: `Codex 回复：${titleText}` }],
      },
    }),
  ];
  fs.writeFileSync(
    path.join(dayDir, `rollout-2026-12-18T09-00-00-${threadId}.jsonl`),
    `${lines.join("\n")}\n`,
    "utf8",
  );
}

test("isCanonicalRoamerAppUrl 严格校验 roamer://app，彻底阻断 URL.origin === 'null' 同源误判", () => {
  assert.equal(new URL("roamer://app/source/codex").origin, "null");
  assert.equal(new URL("evil://app/source/codex").origin, "null");

  assert.equal(isCanonicalRoamerAppUrl("roamer://app"), true);
  assert.equal(isCanonicalRoamerAppUrl("roamer://app/"), true);
  assert.equal(isCanonicalRoamerAppUrl("roamer://app/read/claude/123?turn=2"), true);

  for (const rejected of [
    "",
    null,
    undefined,
    "evil://app/",
    "roamer://evil/",
    "roamer://app:18180/",
    "roamer://user@app/",
    "roamer://user:pass@app/",
    "http://127.0.0.1:18180/",
    "https://app/",
    "data:text/html,<script>alert(1)</script>",
    "javascript:alert(1)",
    "file:///C:/Windows/System32/cmd.exe",
  ]) {
    assert.equal(isCanonicalRoamerAppUrl(rejected), false, `应拒绝非法地址：${String(rejected)}`);
  }
});

test("resolveRoamerStaticAsset 严格处理静态资源、SPA 路由回退、缺失资源 404 与目录穿越拦截", async (t) => {
  const baseDir = createTempDir(t, "v1-3-p5-static-");
  const clientDir = path.join(baseDir, "client");
  const assetsDir = path.join(clientDir, "assets");
  const outsideDir = path.join(baseDir, "outside");
  fs.mkdirSync(assetsDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  fs.writeFileSync(path.join(clientDir, "index.html"), "<!doctype html><div id=\"app\">ok</div>", "utf8");
  fs.writeFileSync(path.join(assetsDir, "app-hash.js"), "console.log('bundle');", "utf8");
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "top-secret", "utf8");

  const rootRes = await resolveRoamerStaticAsset(clientDir, "GET", "/");
  assert.equal(rootRes.status, 200);
  assert.match(rootRes.headers["Content-Type"], /text\/html/);
  assert.match(rootRes.headers["Cache-Control"], /no-store/);
  assert.ok(rootRes.body?.toString("utf8").includes('id="app"'));

  const assetRes = await resolveRoamerStaticAsset(clientDir, "GET", "/assets/app-hash.js");
  assert.equal(assetRes.status, 200);
  assert.match(assetRes.headers["Content-Type"], /application\/javascript/);
  assert.match(assetRes.headers["Cache-Control"], /immutable/);

  const spaFallback = await resolveRoamerStaticAsset(clientDir, "GET", "/read/claude/session-1");
  assert.equal(spaFallback.status, 200);
  assert.ok(spaFallback.body?.toString("utf8").includes('id="app"'));

  const missingAsset = await resolveRoamerStaticAsset(clientDir, "GET", "/assets/missing.js");
  assert.equal(missingAsset.status, 404, "缺失静态脚本不得回退为 index.html");

  const missingIcon = await resolveRoamerStaticAsset(clientDir, "GET", "/missing.png");
  assert.equal(missingIcon.status, 404, "带扩展名的缺失文件须返回 404");

  const apiFallthrough = await resolveRoamerStaticAsset(clientDir, "GET", "/api/sources");
  assert.equal(apiFallthrough.status, 404, "/api/* 绝不可落入静态文件读取");

  const postRejected = await resolveRoamerStaticAsset(clientDir, "POST", "/");
  assert.equal(postRejected.status, 405);

  for (const attackPath of [
    "/../outside/secret.txt",
    "/%2e%2e/outside/secret.txt",
    "/assets/..\\..\\outside\\secret.txt",
    "/index.html%00.png",
  ]) {
    const res = await resolveRoamerStaticAsset(clientDir, "GET", attackPath);
    assert.equal(res.status, 403, `目录穿越或非法字符路径应返回 403：${attackPath}`);
  }
});

test("desktopAuthToken 桌面代理模式下封锁未授权 127.0.0.1 API 直连，仅放行非网页 MCP 与 Hook 桥接", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p5-auth-data-");
  const userHome = createTempDir(t, "v1-3-p5-auth-home-");
  const desktopToken = crypto.randomBytes(32).toString("hex");

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: { ...process.env, HOME: userHome, USERPROFILE: userHome },
  });
  const ctx = createArchiveHttpServerWithContext({
    dataDir,
    userHome,
    registry,
    serveStatic: false,
    desktopAuthToken: desktopToken,
    port: 0,
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const port = (ctx.server.address() as { port: number }).port;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
    registry.pluginHost.dispose();
  });

  // 1. 未携带每代内存密钥的本机直连访问 /api/* 全部拦截为 403
  for (const [method, reqPath] of [
    ["GET", "/api/sources"],
    ["GET", "/api/plugins"],
    ["GET", "/api/preferences"],
    ["PATCH", "/api/preferences"],
    ["POST", "/api/mailbox/enqueue"],
    ["GET", "/index.html"],
  ] as const) {
    const blocked = await rawHttpRequest({ port, method, path: reqPath });
    assert.equal(blocked.status, 403, `未授权直连 ${method} ${reqPath} 必须返回 403`);
  }

  // 2. 错误密钥或非法 Host 头（DNS Rebinding）必须返回 403
  const wrongToken = await rawHttpRequest({
    port,
    path: "/api/sources",
    headers: { [DESKTOP_AUTH_HEADER]: "0".repeat(64) },
  });
  assert.equal(wrongToken.status, 403);

  const badHost = await rawHttpRequest({
    port,
    path: "/api/sources",
    headers: {
      Host: "evil.attacker.invalid:18180",
      [DESKTOP_AUTH_HEADER]: desktopToken,
    },
  });
  assert.equal(badHost.status, 403);

  // 3. 未鉴权 /healthz 仅返回最小存活标记，不泄露已启用数据源详情
  const anonHealth = await rawHttpRequest({ port, path: "/healthz" });
  assert.equal(anonHealth.status, 200);
  const anonHealthJson = JSON.parse(anonHealth.text) as Record<string, unknown>;
  assert.equal(anonHealthJson.ok, true);
  assert.equal("sources" in anonHealthJson, false);

  // 4. 本机无浏览器头的 CLI / MCP 与 Hook 桥接正常工作，但一旦带浏览器 Origin 或 Sec-Fetch-Site 立即 403
  await ctx.mcpGateway.updateConfig({ enabled: true }, `http://127.0.0.1:${port}`);
  const mcpInitBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "cli-test", version: "1.0.0" },
    },
  });
  const cliMcpRes = await rawHttpRequest({
    port,
    method: "POST",
    path: "/mcp",
    headers: { "Content-Type": "application/json" },
    body: mcpInitBody,
  });
  assert.equal(cliMcpRes.status, 200);

  const browserMcpRes = await rawHttpRequest({
    port,
    method: "POST",
    path: "/mcp",
    headers: {
      "Content-Type": "application/json",
      Origin: "http://localhost:3000",
    },
    body: mcpInitBody,
  });
  assert.equal(browserMcpRes.status, 403, "外部网页带 Origin 访问 /mcp 必须被拦截");

  const secFetchHookRes = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/hooks/claim",
    headers: {
      "Content-Type": "application/json",
      "X-Archive-Hook-Bridge": "1",
      "Sec-Fetch-Site": "cross-site",
    },
    body: JSON.stringify({ event: "stop", targetSource: "claude", deadline: Date.now() + 20 }),
  });
  assert.equal(secFetchHookRes.status, 403, "带 Sec-Fetch-Site 的网页伪造 Hook 请求必须被拦截");

  const validHookRes = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/hooks/claim",
    headers: {
      "Content-Type": "application/json",
      "X-Archive-Hook-Bridge": "1",
    },
    body: JSON.stringify({
      event: "stop",
      targetSource: "claude",
      targetCwd: userHome,
      deadline: Date.now() + 20,
    }),
  });
  assert.equal(validHookRes.status, 200);

  // 5. 经主进程 buildProxiedApiHeaders 注入每代密钥的 GET / PATCH / POST 正常通过（无需 http Origin 头）
  const proxiedHeaders = buildProxiedApiHeaders(
    {
      "content-type": "application/json",
      origin: "roamer://app",
      cookie: "leaked=1",
    },
    desktopToken,
  );
  assert.equal("origin" in proxiedHeaders, false);
  assert.equal("cookie" in proxiedHeaders, false);
  assert.equal(proxiedHeaders[DESKTOP_AUTH_HEADER], desktopToken);

  const authSources = await rawHttpRequest({
    port,
    path: "/api/sources",
    headers: proxiedHeaders,
  });
  assert.equal(authSources.status, 200);

  const authPrefPatch = await rawHttpRequest({
    port,
    method: "PATCH",
    path: "/api/preferences",
    headers: proxiedHeaders,
    body: JSON.stringify({ createWorkspaceMode: "scratch" }),
  });
  assert.equal(authPrefPatch.status, 200);
  assert.equal(JSON.parse(authPrefPatch.text).createWorkspaceMode, "scratch");
});

test("sanitizeMigratedLocalStorage 严格执行换源白名单迁移、旧键名归一与目标已有键保护", () => {
  const migrated = sanitizeMigratedLocalStorage(
    {
      "chat-roamer.surface-style": "winui3",
      "chat-roamer.variant": "dark",
      "aistudio-archive.variant": "light",
      "aistudio-archive.reading-size": "spacious",
      "chat-roamer.entry-position": "last",
      "archive-viewer-create-ws-mode": "scratch",
      "archive-viewer-create-channel:antigravity": "cli",
      "chat-roamer.includeCli.claude": "1",
      "chat-roamer.reading-progress": JSON.stringify({
        "codex:123": { source: "codex", index: 4, ratio: 0.5, updatedAt: 1730000000000 },
        "bad-entry": "not-an-object",
      }),
      "chat-roamer.create-model-prefs": JSON.stringify({
        codex: { model: "gpt-5.4", effort: "high" },
      }),
      "chat-roamer.theme-snapshot": "body { background: red !important; }",
      "evil.injected-key": "<script>alert(1)</script>",
      "chat-roamer.reading-size": "invalid-enum-value",
    },
    new Set(["chat-roamer.entry-position"]),
  );

  assert.equal(migrated["chat-roamer.surface-style"], "winui3");
  assert.equal(migrated["chat-roamer.variant"], "dark", "新键名须优先于历史 aistudio-archive.* 键");
  assert.equal(migrated["chat-roamer.reading-size"], "spacious", "未冲突的历史遗留键应归一迁移");
  assert.equal(migrated["archive-viewer-create-ws-mode"], "scratch");
  assert.equal(migrated["archive-viewer-create-channel:antigravity"], "cli");
  assert.equal(migrated["chat-roamer.includeCli.claude"], "1");
  assert.equal("chat-roamer.entry-position" in migrated, false, "目标源已存在的键不得被覆盖");
  assert.equal("chat-roamer.theme-snapshot" in migrated, false, "theme-snapshot 严禁跨源迁移");
  assert.equal("evil.injected-key" in migrated, false);

  const progress = JSON.parse(migrated["chat-roamer.reading-progress"]);
  assert.deepEqual(Object.keys(progress), ["codex:123"]);
  assert.equal(progress["codex:123"].index, 4);
});

test("validatePluginManifest 严格拦截高危续跑环境变量与越界探测目录", () => {
  for (const bannedEnv of ["PATH", "NODE_OPTIONS", "ELECTRON_RUN_AS_NODE", "USERPROFILE", "lowercase_key"]) {
    assert.throws(
      () =>
        validatePluginManifest({
          schemaVersion: 1,
          id: "bad-env-plugin",
          kind: "source",
          name: "Bad",
          title: "Bad",
          version: "1.3.0",
          description: "bad env",
          icon: "icon.svg",
          main: "main.js",
          permissions: ["read_sessions"],
          storage: {
            allowExtraRoots: true,
            resumeRootEnvKey: bannedEnv,
          },
        }),
      /插件清单字段无效/,
    );
  }

  assert.throws(
    () =>
      validatePluginManifest({
        schemaVersion: 1,
        id: "bad-discovery-plugin",
        kind: "source",
        name: "Bad",
        title: "Bad",
        version: "1.3.0",
        description: "bad path",
        icon: "icon.svg",
        main: "main.js",
        permissions: ["read_sessions"],
        storage: {
          profileDiscovery: [
            {
              id: "escape",
              homeSubdir: "../outside",
              sourceBadge: "越界",
            },
          ],
        },
      }),
    /插件清单字段无效/,
  );
});

test("多根目录与 CC-Switch 隔离账号目录发现、单目录零打扰及 CLI 续跑环境变量自动携带", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p5-prof-data-");
  const userHome = createTempDir(t, "v1-3-p5-prof-home-");
  const extraClaudeDir = createTempDir(t, "claude-extra-");
  const workspaceDir = createTempDir(t, "v1-3-p5-ws-");
  const desktopToken = crypto.randomBytes(32).toString("hex");

  const defaultClaudeDir = path.join(userHome, ".claude");
  const ccSwitchClaudeDir = path.join(userHome, ".cc-switch", "claude-accounts", "work-pro", ".claude");
  const defaultCodexDir = path.join(userHome, ".codex");

  const idPrimary = "11111111-1111-4111-8111-111111111111";
  const idCcSwitch = "22222222-2222-4222-8222-222222222222";
  const idManualExtra = "33333333-3333-4333-8333-333333333333";
  const idCodexSingle = "44444444-4444-4444-8444-444444444444";

  writeClaudeFixture(defaultClaudeDir, idPrimary, "默认目录主账号会话", workspaceDir);
  writeClaudeFixture(ccSwitchClaudeDir, idCcSwitch, "CC-Switch 隔离账号工作会话", workspaceDir);
  writeClaudeFixture(extraClaudeDir, idManualExtra, "手动挂载历史备份会话", workspaceDir);
  writeCodexFixture(defaultCodexDir, idCodexSingle, "单目录普通用户会话", workspaceDir);

  const capturedRuns: Array<{ mail: ContextMail; options: CliRunOptions }> = [];
  const isolatedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    CLAUDE_HOME: defaultClaudeDir,
    CODEX_HOME: defaultCodexDir,
    ANTIGRAVITY_APP_DATA_DIR: path.join(userHome, ".gemini", "antigravity"),
    AGY_DIR: path.join(userHome, ".gemini", "antigravity"),
    AISTUDIO_ARCHIVE_DIR: path.join(userHome, "aistudio"),
  };

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: isolatedEnv,
  });
  const ctx = createArchiveHttpServerWithContext({
    dataDir,
    userHome,
    registry,
    serveStatic: false,
    desktopAuthToken: desktopToken,
    cliRunner: async (mail, opts) => {
      capturedRuns.push({ mail, options: opts });
    },
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const port = (ctx.server.address() as { port: number }).port;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
    registry.pluginHost.dispose();
  });

  const authHeaders = buildProxiedApiHeaders({ "content-type": "application/json" }, desktopToken);

  // 1. 单目录 Codex：仅 1 个 primary 档案，会话零额外标签（零打扰）
  const codexListRes = await rawHttpRequest({
    port,
    path: "/api/sources/codex/conversations",
    headers: authHeaders,
  });
  assert.equal(codexListRes.status, 200);
  const codexList = JSON.parse(codexListRes.text);
  assert.equal(codexList.items.length, 1);
  assert.equal(codexList.items[0].storageProfileId, undefined);
  assert.equal(codexList.items[0].storageProfileLabel, undefined);

  // 2. 通过 PATCH /api/plugins/claude 为 Claude 添加手动附加目录
  const patchRes = await rawHttpRequest({
    port,
    method: "PATCH",
    path: "/api/plugins/claude",
    headers: authHeaders,
    body: JSON.stringify({ extraRootDirs: [extraClaudeDir] }),
  });
  assert.equal(patchRes.status, 200);
  const patchPayload = JSON.parse(patchRes.text);
  assert.equal(patchPayload.plugin.storageProfiles.length, 3);

  // 3. Claude 聚合默认目录 + 手动附加目录 + CC-Switch 隔离账号目录共 3 条会话
  const claudeListRes = await rawHttpRequest({
    port,
    path: "/api/sources/claude/conversations",
    headers: authHeaders,
  });
  assert.equal(claudeListRes.status, 200);
  const claudeList = JSON.parse(claudeListRes.text);
  assert.equal(claudeList.items.length, 3);

  const itemPrimary = claudeList.items.find((i: { id: string }) => i.id === idPrimary);
  const itemCc = claudeList.items.find((i: { id: string }) => i.id === idCcSwitch);
  const itemExtra = claudeList.items.find((i: { id: string }) => i.id === idManualExtra);

  assert.ok(itemPrimary && itemCc && itemExtra);
  assert.equal(itemPrimary.storageProfileId, "primary");
  assert.equal(itemPrimary.storageProfileLabel, undefined, "默认目录会话不打多余标签");
  assert.equal(itemCc.storageProfileLabel, "来自 CC-Switch");
  assert.match(itemExtra.storageProfileLabel, /^附加目录 \(/);

  // 4. 阅读详情与跨目录全局搜索均保留正确的来源档案归属标签
  const ccDetailRes = await rawHttpRequest({
    port,
    path: `/api/sources/claude/conversations/${idCcSwitch}`,
    headers: authHeaders,
  });
  assert.equal(ccDetailRes.status, 200);
  assert.equal(JSON.parse(ccDetailRes.text).storageProfileLabel, "来自 CC-Switch");

  const searchRes = await rawHttpRequest({
    port,
    path: `/api/search?q=${encodeURIComponent("隔离账号工作会话")}`,
    headers: authHeaders,
  });
  assert.equal(searchRes.status, 200);
  const hits = JSON.parse(searchRes.text).hits;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].storageProfileLabel, "来自 CC-Switch");

  // 5. 续跑 CC-Switch 隔离账号会话与手动附加目录会话时自动携带 CLAUDE_CONFIG_DIR，续跑默认目录会话不污染环境
  for (const [convId, expectedDir] of [
    [idCcSwitch, path.resolve(ccSwitchClaudeDir)],
    [idManualExtra, path.resolve(extraClaudeDir)],
    [idPrimary, undefined],
  ] as const) {
    const runRes = await rawHttpRequest({
      port,
      method: "POST",
      path: "/api/mailbox/enqueue-and-run",
      headers: authHeaders,
      body: JSON.stringify({
        confirmed: true,
        targetSource: "claude",
        targetConversationId: convId,
        content: "继续执行测试任务",
      }),
    });
    assert.equal(runRes.status, 202);
    await ctx.mcpGateway.mailbox.drainExecutions();
    const lastRun = capturedRuns.at(-1);
    assert.ok(lastRun);
    if (expectedDir) {
      assert.deepEqual(lastRun.options.extraEnv, { CLAUDE_CONFIG_DIR: expectedDir });
    } else {
      assert.equal(lastRun.options.extraEnv, undefined);
    }
  }
});

test("desktop-prefs 兼容旧版 closeToTray 且不被迁移写盘静默锁死，仅在用户显式记住选择后持久化", () => {
  const legacyBoolOnly = normalizeDesktopPrefsRecord({ closeToTray: true, autoLaunch: true });
  assert.equal(legacyBoolOnly.closeBehavior, "ask", "旧版仅含 closeToTray: true 时须回到 ask 弹出关闭确认框");
  assert.equal(legacyBoolOnly.closeBehaviorConfigured, false);
  assert.equal(legacyBoolOnly.autoLaunch, true);

  const unflaggedMigrated = normalizeDesktopPrefsRecord({
    closeBehavior: "tray",
    closeToTray: true,
    localStorageMigrated: true,
  });
  assert.equal(unflaggedMigrated.closeBehavior, "ask", "未经 closeBehaviorConfigured 确认的自动迁移记录不得锁死为 tray");

  const afterLsMigration = mergeDesktopPrefsPatch(legacyBoolOnly, { localStorageMigrated: true });
  assert.equal(afterLsMigration.closeBehavior, "ask");
  assert.equal(afterLsMigration.closeBehaviorConfigured, false);
  assert.equal(afterLsMigration.localStorageMigrated, true);

  const userRememberedTray = mergeDesktopPrefsPatch(afterLsMigration, { closeBehavior: "tray" });
  assert.equal(userRememberedTray.closeBehavior, "tray");
  assert.equal(userRememberedTray.closeBehaviorConfigured, true);

  const reloadedAfterRemember = normalizeDesktopPrefsRecord(userRememberedTray);
  assert.equal(reloadedAfterRemember.closeBehavior, "tray");
  assert.equal(reloadedAfterRemember.closeBehaviorConfigured, true);
});

test("CC-Switch cc-switch.db 真名解析、antigravity-cli 通道识别、目录启停别名计数与新建对话选档案", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p5-ccdb-data-");
  const userHome = createTempDir(t, "v1-3-p5-ccdb-home-");
  const workspaceDir = createTempDir(t, "v1-3-p5-ccdb-ws-");
  const desktopToken = crypto.randomBytes(32).toString("hex");

  const ccDir = path.join(userHome, ".cc-switch");
  fs.mkdirSync(ccDir, { recursive: true });
  const cardUuidActive = "96a679a9-18fd-4c58-ba14-a2034d7dcd2b";
  const cardUuidEmpty = "205ec815-c083-4e42-aec5-db115dbe90fe";

  const db = new DatabaseSync(path.join(ccDir, "cc-switch.db"));
  db.exec("CREATE TABLE providers (id TEXT PRIMARY KEY, name TEXT, app_type TEXT);");
  db.prepare("INSERT INTO providers (id, name, app_type) VALUES (?, ?, ?)").run(
    cardUuidActive,
    "主力高速卡",
    "agy",
  );
  db.close();

  const agyCliRoot = path.join(ccDir, "agy", cardUuidActive, ".gemini", "antigravity-cli");
  const convId = "88888888-8888-4888-8888-888888888888";
  const logDir = path.join(agyCliRoot, "brain", convId, ".system_generated", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(
    path.join(logDir, "transcript.jsonl"),
    `${[
      JSON.stringify({
        step_index: 0,
        source: "USER_EXPLICIT",
        type: "USER_INPUT",
        status: "DONE",
        created_at: "2026-12-18T09:00:00Z",
        content: "<USER_REQUEST>\n测试 CC-Switch agy CLI 隔离会话\n</USER_REQUEST>",
      }),
      JSON.stringify({
        step_index: 1,
        source: "MODEL",
        type: "PLANNER_RESPONSE",
        status: "DONE",
        created_at: "2026-12-18T09:00:05Z",
        model: "gemini-4-carbon-high",
        content: "已从隔离 CLI 档案回复。",
      }),
    ].join("\n")}\n`,
    "utf8",
  );
  // 第二个卡片目录仅含空配置（0 会话）且未在 providers 表命名，应自动截短 8 位短码
  fs.mkdirSync(path.join(ccDir, "agy", cardUuidEmpty), { recursive: true });

  const defaultAgyDir = path.join(userHome, ".gemini", "antigravity");
  fs.mkdirSync(defaultAgyDir, { recursive: true });

  const capturedCreates: Array<{ mail: ContextMail; options: CliRunOptions }> = [];
  const isolatedEnv: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    ANTIGRAVITY_APP_DATA_DIR: defaultAgyDir,
    AGY_DIR: defaultAgyDir,
    CLAUDE_HOME: path.join(userHome, ".claude"),
    CODEX_HOME: path.join(userHome, ".codex"),
    AISTUDIO_ARCHIVE_DIR: path.join(userHome, "aistudio"),
  };

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: isolatedEnv,
  });
  const ctx = createArchiveHttpServerWithContext({
    dataDir,
    userHome,
    registry,
    serveStatic: false,
    desktopAuthToken: desktopToken,
    cliCreateRunner: async (mail, opts) => {
      capturedCreates.push({ mail, options: opts });
      opts.onConversationId?.("99999999-9999-4999-8999-999999999999");
    },
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const port = (ctx.server.address() as { port: number }).port;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
    registry.pluginHost.dispose();
  });

  const authHeaders = buildProxiedApiHeaders({ "content-type": "application/json" }, desktopToken);

  // 1. 探测到 .gemini/antigravity-cli 子目录会话，还原卡片真名并将 clientChannel 标为 cli
  const listRes = await rawHttpRequest({
    port,
    path: "/api/sources/antigravity/conversations",
    headers: authHeaders,
  });
  assert.equal(listRes.status, 200);
  const listJson = JSON.parse(listRes.text);
  assert.equal(listJson.items.length, 1);
  assert.equal(listJson.items[0].id, convId);
  assert.equal(listJson.items[0].clientChannel, "cli");
  assert.equal(listJson.items[0].storageProfileLabel, "来自 CC-Switch (主力高速卡)");

  // 2. GET /api/plugins?counts=1 返回各档案精确会话条数与短码回退名
  const pkgsRes = await rawHttpRequest({
    port,
    path: "/api/plugins?counts=1",
    headers: authHeaders,
  });
  assert.equal(pkgsRes.status, 200);
  const agyPkg = JSON.parse(pkgsRes.text).plugins.find((p: { id: string }) => p.id === "antigravity");
  assert.ok(agyPkg);
  const activeProfId = `discovered:cc-switch:${cardUuidActive}`;
  const emptyProfId = `discovered:cc-switch:${cardUuidEmpty}`;
  const activeProf = agyPkg.storageProfiles.find((p: { id: string }) => p.id === activeProfId);
  const emptyProf = agyPkg.storageProfiles.find((p: { id: string }) => p.id === emptyProfId);
  assert.equal(activeProf?.label, "来自 CC-Switch (主力高速卡)");
  assert.equal(activeProf?.conversationCount, 1);
  assert.equal(emptyProf?.label, "来自 CC-Switch (205ec815)");
  assert.equal(emptyProf?.conversationCount, 0);

  // 3. 新建 CLI 对话指定 targetStorageProfileId 时自动注入 ANTIGRAVITY_APP_DATA_DIR 与 AGY_DIR
  const createRes = await rawHttpRequest({
    port,
    method: "POST",
    path: "/api/mailbox/create-conversation",
    headers: authHeaders,
    body: JSON.stringify({
      targetSource: "antigravity",
      targetCwd: workspaceDir,
      targetStorageProfileId: activeProfId,
      content: "使用主力高速卡新建 CLI 会话",
    }),
  });
  assert.equal(createRes.status, 201);
  await ctx.mcpGateway.mailbox.drainExecutions();
  assert.equal(capturedCreates.length, 1);
  assert.deepEqual(capturedCreates[0].options.extraEnv, {
    ANTIGRAVITY_APP_DATA_DIR: path.resolve(agyCliRoot),
    AGY_DIR: path.resolve(agyCliRoot),
  });

  // 4. 设置自定义显示别名后立即同步到会话标签；停用该档案后不再扫描其会话
  const aliasPatch = await rawHttpRequest({
    port,
    method: "PATCH",
    path: "/api/plugins/antigravity",
    headers: authHeaders,
    body: JSON.stringify({
      profileAliases: { [activeProfId]: "工作主力号" },
    }),
  });
  assert.equal(aliasPatch.status, 200);
  const aliasedList = JSON.parse(
    (
      await rawHttpRequest({
        port,
        path: "/api/sources/antigravity/conversations",
        headers: authHeaders,
      })
    ).text,
  );
  assert.equal(aliasedList.items[0].storageProfileLabel, "工作主力号");

  const disablePatch = await rawHttpRequest({
    port,
    method: "PATCH",
    path: "/api/plugins/antigravity",
    headers: authHeaders,
    body: JSON.stringify({
      disabledProfileIds: [activeProfId],
    }),
  });
  assert.equal(disablePatch.status, 200);
  const afterDisableList = JSON.parse(
    (
      await rawHttpRequest({
        port,
        path: "/api/sources/antigravity/conversations",
        headers: authHeaders,
      })
    ).text,
  );
  assert.equal(afterDisableList.items.length, 0, "被忽略的自动发现档案不得继续参与会话扫描");
});

test("远程更新日志 JSON 热更卡片参数、剥离危险协议动作并在超时或离线时回退缓存与内置配置", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p5-rel-data-");
  const userHome = createTempDir(t, "v1-3-p5-rel-home-");
  const desktopToken = crypto.randomBytes(32).toString("hex");
  const authHeaders = buildProxiedApiHeaders({}, desktopToken);

  let mode: "remote-ok" | "timeout" = "remote-ok";
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: { ...process.env, HOME: userHome, USERPROFILE: userHome },
  });
  const ctx = createArchiveHttpServerWithContext({
    dataDir,
    userHome,
    registry,
    serveStatic: false,
    desktopAuthToken: desktopToken,
    releaseFeedUrl: "https://example.invalid/release-notes.json",
    releaseFeedFetcher: async (_url, signal) => {
      if (mode === "timeout") {
        return await new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        });
      }
      return {
        schemaVersion: 1,
        releases: {
          [PRODUCT.version]: {
            noticeId: `${PRODUCT.version}-hotfix-2`,
            autoPopup: true,
            dialogTitle: "{productName} {version} 远程热更公告",
            subtitle: "由远程 JSON 动态下发的更新导语",
            dismissLabel: "开始体验",
            items: [
              {
                id: "safe-open",
                title: "支持插件多目录启停与改名",
                summary: "可在插件中心单独开关或自定义别名。",
                badge: "远程热更",
                actionLabel: "去配置",
                action: "open:plugins",
              },
              {
                id: "safe-https",
                title: "查看完整发行说明",
                action: "https://github.com/MichaelCookies/chat-roamer/releases",
              },
              {
                id: "evil-xss",
                title: "包含恶意协议的条目",
                action: "javascript:alert(1)",
              },
            ],
          },
        },
      };
    },
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const port = (ctx.server.address() as { port: number }).port;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
    registry.pluginHost.dispose();
  });

  // 1. 远程正常响应：合并占位符、保留白名单动作并彻底剥离 javascript: 危险协议
  const remoteRes = await rawHttpRequest({
    port,
    path: "/api/release-notes",
    headers: authHeaders,
  });
  assert.equal(remoteRes.status, 200);
  const remoteCard = JSON.parse(remoteRes.text);
  assert.equal(remoteCard.source, "remote");
  assert.equal(remoteCard.noticeId, `${PRODUCT.version}-hotfix-2`);
  assert.equal(remoteCard.dismissLabel, "开始体验");
  assert.match(remoteCard.dialogTitle, new RegExp(`${PRODUCT.version.replace(/\./g, "\\.")} 远程热更公告$`));
  assert.equal(remoteCard.items.length, 3);
  assert.equal(remoteCard.items[0].action, "open:plugins");
  assert.equal(remoteCard.items[1].isExternalUrl, true);
  assert.equal(remoteCard.items[2].action, undefined, "非法 javascript: 动作必须被剥离");

  // 2. 远程超时挂起：在短超时后立即回退本地已缓存的远程卡片
  mode = "timeout";
  const cachedRes = await rawHttpRequest({
    port,
    path: "/api/release-notes?timeoutMs=200",
    headers: authHeaders,
  });
  assert.equal(cachedRes.status, 200);
  const cachedCard = JSON.parse(cachedRes.text);
  assert.equal(cachedCard.source, "cache");
  assert.equal(cachedCard.noticeId, `${PRODUCT.version}-hotfix-2`);

  // 3. 清除缓存后再次超时：平滑回退打包内置的 shared/release-notes.json
  fs.rmSync(path.join(dataDir, "release-feed-cache.json"), { force: true });
  const builtinRes = await rawHttpRequest({
    port,
    path: "/api/release-notes?timeoutMs=200",
    headers: authHeaders,
  });
  assert.equal(builtinRes.status, 200);
  const builtinCard = JSON.parse(builtinRes.text);
  assert.equal(builtinCard.source, "builtin");
  assert.ok(builtinCard.items.length >= 3);
});

test("shouldResetCloseListenerOnNavigation 与 sanitizeExportPdfFilename 桌面协议纯函数边界", () => {
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: true, isInPlace: true }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: false, isInPlace: false }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: false, isInPlace: true }), false);
  assert.equal(shouldResetCloseListenerOnNavigation({ isMainFrame: true, isInPlace: false }), true);
  assert.equal(shouldResetCloseListenerOnNavigation(null), false);

  assert.equal(sanitizeExportPdfFilename("跨助手协作联调报告"), "跨助手协作联调报告.pdf");
  assert.equal(sanitizeExportPdfFilename('feat: A/B <测试>*?"|...  '), "feat A B 测试.pdf");
  assert.equal(sanitizeExportPdfFilename("already-named.PDF"), "already-named.pdf");
  assert.equal(sanitizeExportPdfFilename("CON"), "conversation.pdf");
  assert.equal(sanitizeExportPdfFilename("   ...   "), "conversation.pdf");
});

test("Codex 真实 state_5.sqlite 无 name 列容错读取、.codex-global-state 无工程标记与按日拼音沙盒目录自动归并", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p5-codex-real-data-");
  const userHome = createTempDir(t, "v1-3-p5-codex-real-home-");
  const codexDir = path.join(userHome, ".codex");
  fs.mkdirSync(path.join(codexDir, "sessions", "2026", "12", "18"), { recursive: true });

  const idProjectlessDaily = "019b1111-1111-7111-8111-111111111111";
  const idProjectlessGlobal = "019b2222-2222-7222-8222-222222222222";
  const idRealProject = "019b3333-3333-7333-8333-333333333333";

  const writeRollout = (id: string, cwd: string, prompt: string) => {
    const p = path.join(codexDir, "sessions", "2026", "12", "18", `rollout-2026-12-18T10-00-00-${id}.jsonl`);
    fs.writeFileSync(
      p,
      [
        JSON.stringify({
          timestamp: "2026-12-18T10:00:00.000Z",
          type: "session_meta",
          payload: { id, cwd, timestamp: "2026-12-18T10:00:00.000Z", source: "desktop" },
        }),
        JSON.stringify({
          timestamp: "2026-12-18T10:00:01.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: prompt }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-12-18T10:00:03.000Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "已完成分析与处理。" }],
          },
        }),
      ].join("\n") + "\n",
      "utf8",
    );
    return p;
  };

  const dailyCwd = "C:\\Users\\demo\\Documents\\Codex\\2026-12-18\\ti-qu";
  const globalProjectlessCwd = "C:\\Users\\demo";
  const realProjectCwd = "D:\\dev\\project\\personal_growth\\chat-roamer";

  const r1 = writeRollout(idProjectlessDaily, dailyCwd, "提取题目，保存至下载目录，格式为md");
  const r2 = writeRollout(idProjectlessGlobal, globalProjectlessCwd, "帮我判断这段关系是否属于临时照看");
  const r3 = writeRollout(idRealProject, realProjectCwd, "排查 MCP2 连接稳定性");

  // 模拟真实 Codex state_5.sqlite（不含虚拟列 name / preview / reasoning_effort）
  const stateDb = new DatabaseSync(path.join(codexDir, "state_5.sqlite"));
  stateDb.exec(`
    CREATE TABLE threads (
      id TEXT PRIMARY KEY,
      rollout_path TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      source TEXT NOT NULL,
      model_provider TEXT NOT NULL,
      cwd TEXT NOT NULL,
      title TEXT NOT NULL,
      tokens_used INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      first_user_message TEXT NOT NULL DEFAULT ''
    );
  `);
  const ins = stateDb.prepare(
    `INSERT INTO threads (id, rollout_path, created_at, updated_at, source, model_provider, cwd, title, tokens_used, archived, first_user_message)
     VALUES (?, ?, ?, ?, 'desktop', 'openai', ?, ?, ?, 0, ?)`,
  );
  ins.run(idProjectlessDaily, r1, 1766052000, 1766052060, dailyCwd, "提取题目，保存至下载目录，格式为md", 3200, "提取题目，保存至下载目录，格式为md");
  ins.run(idProjectlessGlobal, r2, 1766051000, 1766051900, globalProjectlessCwd, "判断临时照看关系", 4150, "帮我判断这段关系是否属于临时照看");
  ins.run(idRealProject, r3, 1766050000, 1766051800, realProjectCwd, "狠狠地做MCP2", 9800, "排查 MCP2 连接稳定性");
  stateDb.close();

  // session_index.jsonl 仍停留在首句原始提问，而 state_5.sqlite 的 title 已生成总结标题「判断临时照看关系」
  fs.writeFileSync(
    path.join(codexDir, "session_index.jsonl"),
    `${JSON.stringify({ id: idProjectlessGlobal, thread_name: "帮我判断这段关系是否属于临时照看", updated_at: "2026-12-18T10:00:01Z" })}\n`,
    "utf8",
  );

  // .codex-global-state.json 显式声明 projectless-thread-ids（附带尾部 NUL 字节容错）
  fs.writeFileSync(
    path.join(codexDir, ".codex-global-state.json"),
    `${JSON.stringify({
      "projectless-thread-ids": [idProjectlessDaily, idProjectlessGlobal],
    })}\0\0`,
    "utf8",
  );

  // 路径规则单测：覆盖用户截图中出现的全部按日拼音/短横线自动目录且绝不误伤真实仓库
  for (const scratchSample of [
    "C:\\Users\\demo\\Documents\\Codex\\2026-10-25\\new-chat",
    "C:\\Users\\demo\\Documents\\Codex\\2026-11-08\\zhe",
    "D:\\Chats\\2026-11-05\\3-csv-153-153-187-tauri",
    "C:\\Users\\demo\\Documents\\Codex\\2026-10-29\\https-doc-kickpi-cn-pr",
    "C:\\Users\\demo\\Documents\\Codex\\2026-09-14\\skill-8-17-8-21-13",
    "C:\\Users\\demo\\.gemini\\antigravity\\scratch",
  ]) {
    assert.equal(isScratchWorkspacePath(scratchSample), true, `${scratchSample} 应识别为无工程临时沙盒目录`);
  }
  for (const realRepoSample of [
    "D:\\dev\\project\\personal_growth\\chat-roamer",
    "D:\\work\\wsl",
    "D:\\work\\aistudio_chatting",
    "D:\\work\\k230-canmv-docker-cli",
  ]) {
    assert.equal(isScratchWorkspacePath(realRepoSample), false, `${realRepoSample} 真实工程目录不得被误判为临时目录`);
  }

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: {
      ...process.env,
      HOME: userHome,
      USERPROFILE: userHome,
      CODEX_HOME: codexDir,
      CLAUDE_HOME: path.join(userHome, ".claude"),
      AGY_DIR: path.join(userHome, ".gemini", "antigravity"),
      AISTUDIO_ARCHIVE_DIR: path.join(userHome, "aistudio"),
    },
  });
  t.after(() => registry.pluginHost.dispose());

  const instance = registry.getEnabledInstance("codex");
  assert.ok(instance);
  const list = await instance.listConversations({ refresh: true });
  assert.equal(list.items.length, 3);

  const byId = new Map(list.items.map((it) => [it.id, it]));
  const itemDaily = byId.get(idProjectlessDaily)!;
  const itemGlobal = byId.get(idProjectlessGlobal)!;
  const itemReal = byId.get(idRealProject)!;

  assert.equal(itemDaily.title, "提取题目，保存至下载目录，格式为md");
  assert.equal(itemDaily.stats.totalTokens, 3200, "state_5.sqlite 无 name 列时仍须正常读取 tokens_used");
  assert.equal(itemDaily.isScratchWorkspace, true);
  assert.equal(isScratchConversation(itemDaily), true);

  assert.equal(itemGlobal.title, "判断临时照看关系", "须优先采用 state_5.sqlite 总结后的标题而非未更新的首句原文");
  assert.equal(itemGlobal.preview, "帮我判断这段关系是否属于临时照看");
  assert.equal(itemGlobal.isScratchWorkspace, true);
  assert.equal(isScratchConversation(itemGlobal), true);

  assert.equal(itemReal.title, "狠狠地做MCP2");
  assert.equal(itemReal.isScratchWorkspace, undefined);
  assert.equal(isScratchConversation(itemReal), false);

  const detailGlobal = await instance.getConversation(idProjectlessGlobal);
  assert.ok(detailGlobal);
  assert.equal(detailGlobal.title, "判断临时照看关系");
  assert.equal(detailGlobal.isScratchWorkspace, true);
});
