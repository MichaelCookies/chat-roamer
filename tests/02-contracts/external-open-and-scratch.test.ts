import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { isScratchWorkspacePath, SCRATCH_WORKSPACE_DIRNAME } from "../../shared/scratch-workspace";
import type { ContextMail, SourcePluginSummary } from "../../shared/types";
import {
  buildExternalCreateUrl,
  formatExternalPromptWithRefs,
  resolveExternalOpenAction,
} from "../../shared/external-open";

function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function startTestServer(
  t: TestContext,
  options: Parameters<typeof createArchiveHttpServerWithContext>[0],
) {
  const ctx = createArchiveHttpServerWithContext({
    port: 0,
    serveStatic: false,
    ...options,
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", resolve));
  const addr = ctx.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.mcpGateway.cli.shutdown();
    await ctx.mcpGateway.mailbox.drainExecutions();
    ctx.registry.pluginHost.dispose();
  });
  return { ...ctx, baseUrl };
}

test("插件 Manifest 第 4 批能力契约校验与高危外部协议拦截", (t) => {
  const dataDir = createTempDir(t, "v1-3-p4-manifest-");
  const registry = new SourcePluginRegistry([], { dataDir });
  t.after(() => registry.pluginHost.dispose());

  const summaries = registry.listPlugins();
  const codex = summaries.find((p) => p.id === "codex");
  const claude = summaries.find((p) => p.id === "claude");
  const agy = summaries.find((p) => p.id === "antigravity");

  assert.ok(codex && claude && agy);
  assert.equal(codex.capabilities.supportsScratchWorkspace, true);
  assert.equal(codex.capabilities.channelInterop, "shared");
  const spec = registry.pluginHost.manifest("codex")!;
  const native = codex.capabilities.channels?.find(ch => ch.id === "app-server");
  assert.equal(native?.createTransport, "stdio-rpc");
  assert.equal(native?.supportsResume, false);
  assert.equal(codex.capabilities.channels?.find(ch => ch.id === "cli")?.supportsCreate, true);
  for (const change of [{ createTransport: "unknown" }, { supportsCreate: false },
    { externalCreateSchemeTemplate: "sample://new?{query}" }]) {
    assert.throws(() => validatePluginManifest({ ...spec, sourceCapabilities: {
      ...spec.sourceCapabilities, channels: [{ ...native, ...change }],
    } }), /channel.createTransport/);
  }
  const noCli = structuredClone(spec);
  delete noCli.cli;
  assert.throws(() => validatePluginManifest(noCli), /channel.createTransport/);
  assert.equal(codex.capabilities.externalOpen?.actionLabel, "在 Codex 中打开");
  assert.equal(codex.capabilities.externalOpen?.schemeTemplate, "codex://threads/{id}");

  assert.equal(claude.capabilities.supportsScratchWorkspace, true);
  assert.equal(claude.capabilities.channelInterop, "shared");
  assert.equal(claude.capabilities.externalOpen?.actionLabel, "打开 Claude 窗口");
  assert.equal(claude.capabilities.externalOpen?.schemeTemplate, "claude://");

  assert.equal(agy.capabilities.supportsScratchWorkspace, true);
  assert.equal(agy.capabilities.channelInterop, "isolated");
  assert.equal(agy.capabilities.channels?.length, 2);
  const ideCh = agy.capabilities.channels?.find((c) => c.id === "ide");
  const cliCh = agy.capabilities.channels?.find((c) => c.id === "cli");
  assert.ok(ideCh && cliCh);
  assert.equal(ideCh.supportsModelSelection, false);
  assert.equal(ideCh.externalCreateSchemeTemplate, "antigravity://open?{query}");
  assert.equal(cliCh.supportsModelSelection, true);
  assert.deepEqual(agy.capabilities.externalOpen?.allowedChannels, ["desktop", "ide"]);

  assert.throws(
    () =>
      validatePluginManifest({
        schemaVersion: 1,
        id: "evil-plugin",
        kind: "source",
        name: "Evil",
        title: "Evil",
        version: "1.0.0",
        description: "bad scheme",
        icon: "icon.svg",
        main: "main.js",
        permissions: ["read_sessions"],
        sourceCapabilities: {
          externalOpen: {
            actionLabel: "Open",
            schemeTemplate: "javascript:alert(1)",
          },
        },
      }),
    /schemeTemplate/,
  );

  assert.throws(
    () =>
      validatePluginManifest({
        schemaVersion: 1,
        id: "evil-channel",
        kind: "source",
        name: "EvilCh",
        title: "EvilCh",
        version: "1.0.0",
        description: "bad channel scheme",
        icon: "icon.svg",
        main: "main.js",
        permissions: ["read_sessions"],
        sourceCapabilities: {
          channelInterop: "isolated",
          channels: [
            {
              id: "ide",
              kind: "ide",
              label: "IDE",
              supportsCreate: true,
              supportsResume: false,
              supportsModelSelection: false,
              supportsEffortSelection: false,
              supportsScratchWorkspace: true,
              externalCreateSchemeTemplate: "file:///C:/Windows/System32/cmd.exe",
            },
          ],
        },
      }),
    /externalCreateSchemeTemplate/,
  );
});

test("resolveExternalOpenAction 与 buildExternalCreateUrl 按通道精确解析并支持超长剪贴板兜底", () => {
  const mockIsolatedPlugin: SourcePluginSummary = {
    id: "antigravity",
    name: "Antigravity",
    title: "Antigravity",
    description: "",
    icon: "antigravity",
    enabled: true,
    rootDir: "",
    defaultDirHint: "",
    dirExists: true,
    capabilities: {
      supportsCollaboration: true,
      supportsModelSelection: true,
      channelInterop: "isolated",
      externalOpen: {
        actionLabel: "切到 Antigravity 窗口",
        schemeTemplate: "antigravity://",
        allowedChannels: ["desktop", "ide"],
      },
    },
  };

  assert.deepEqual(
    resolveExternalOpenAction(mockIsolatedPlugin, {
      id: "conv-ide",
      sourceUri: "conversation://conv-ide",
      clientChannel: "desktop",
    }),
    { url: "antigravity://", label: "切到 Antigravity 窗口" },
  );
  // agy CLI 独立会话不在 IDE 左侧列表显示，必须隐藏切回窗口按钮
  assert.equal(
    resolveExternalOpenAction(mockIsolatedPlugin, {
      id: "conv-cli",
      sourceUri: "conversation://conv-cli",
      clientChannel: "cli",
    }),
    null,
  );

  const mockWindowOnlyPlugin: SourcePluginSummary = {
    ...mockIsolatedPlugin,
    id: "claude",
    title: "Claude",
    capabilities: {
      supportsCollaboration: true,
      channelInterop: "shared",
      externalOpen: {
        actionLabel: "打开 Claude 窗口",
        schemeTemplate: "claude://",
        supportsForegroundFocus: false,
      },
    },
  };
  assert.deepEqual(
    resolveExternalOpenAction(mockWindowOnlyPlugin, {
      id: "sess-123",
      sourceUri: "claude://sessions/sess-123",
      clientChannel: "desktop",
    }),
    { url: "claude://", label: "打开 Claude 窗口" },
  );

  const mockThreadPlugin: SourcePluginSummary = {
    ...mockIsolatedPlugin,
    id: "codex",
    title: "Codex",
    capabilities: {
      supportsCollaboration: true,
      channelInterop: "shared",
      externalOpen: {
        actionLabel: "在 Codex 中打开",
        schemeTemplate: "codex://threads/{id}",
        supportsForegroundFocus: true,
      },
    },
  };
  assert.deepEqual(
    resolveExternalOpenAction(mockThreadPlugin, {
      id: "019d2043-90e5",
      sourceUri: "codex://threads/019d2043-90e5",
    }),
    { url: "codex://threads/019d2043-90e5", label: "在 Codex 中打开" },
  );

  const formatted = formatExternalPromptWithRefs("请继续优化布局", [
    {
      source: "claude",
      conversationId: "conv-abc",
      title: "阅读页布局讨论",
      turns: [2, 3],
      summary: "确认双栏整体居中",
    },
  ]);
  assert.ok(formatted.includes("conv-abc") && formatted.includes("第 2,3 轮") && formatted.includes("请继续优化布局"));

  const shortUri = buildExternalCreateUrl("antigravity://open?{query}", {
    cwd: "D:\\work\\demo",
    prompt: "你好",
  });
  assert.equal(shortUri.truncatedToClipboard, false);
  assert.ok(shortUri.url.startsWith("antigravity://open?"));
  assert.ok(shortUri.url.includes("workspace=D%3A%5Cwork%5Cdemo"));

  const hugeUri = buildExternalCreateUrl("antigravity://open?{query}", {
    cwd: "D:\\work\\demo",
    prompt: "长文本测试".repeat(1200),
  });
  assert.equal(hugeUri.truncatedToClipboard, true);
  assert.ok(hugeUri.url.length < 5800);
});

test("isScratchWorkspacePath 兼容 Windows 与 POSIX 临时目录路径识别", () => {
  assert.equal(isScratchWorkspacePath(undefined), false);
  assert.equal(isScratchWorkspacePath("D:\\dev\\project\\chat-roamer"), false);
  assert.equal(
    isScratchWorkspacePath(`C:\\Users\\demo\\AppData\\Roaming\\ChatRoamer\\${SCRATCH_WORKSPACE_DIRNAME}\\codex`),
    true,
  );
  assert.equal(
    isScratchWorkspacePath(`/tmp/chat-roamer-data/${SCRATCH_WORKSPACE_DIRNAME}/claude`),
    true,
  );
});

test("createWorkspaceMode 偏好持久化与无工程（scratch）隔离新建会话端到端验证", async (t) => {
  const dataDir = createTempDir(t, "v1-3-p4-http-");
  let capturedMail: ContextMail | null = null;

  const { baseUrl } = await startTestServer(t, {
    dataDir,
    cliCreateRunner: async (mail, opts) => {
      capturedMail = mail;
      opts.onConversationId?.("scratch-conv-001");
    },
  });

  // 1. 默认 createWorkspaceMode 为 bound，修改为 scratch 后持久化到 preferences.json
  const initPrefRes = await fetch(`${baseUrl}/api/preferences`);
  assert.equal(initPrefRes.status, 200);
  const initPref = (await initPrefRes.json()) as { createWorkspaceMode?: string };
  assert.equal(initPref.createWorkspaceMode, "bound");

  const patchPrefRes = await fetch(`${baseUrl}/api/preferences`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ createWorkspaceMode: "scratch" }),
  });
  assert.equal(patchPrefRes.status, 200);
  const patchedPref = (await patchPrefRes.json()) as { createWorkspaceMode?: string };
  assert.equal(patchedPref.createWorkspaceMode, "scratch");

  // 2. workspaceMode: "scratch" 无需传 targetCwd，自动创建 <dataDir>/scratch-workspaces/<sourceId> 空目录
  const createRes = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource: "codex",
      workspaceMode: "scratch",
      content: "随手问一个正则表达式问题",
    }),
  });
  assert.equal(createRes.status, 201);
  const createBody = (await createRes.json()) as { item?: ContextMail; conversationId?: string };
  assert.ok(createBody.item?.id);
  assert.equal(createBody.conversationId, "scratch-conv-001");

  const expectedScratchDir = path.join(dataDir, SCRATCH_WORKSPACE_DIRNAME, "codex", createBody.item!.id);
  assert.equal(fs.existsSync(expectedScratchDir), true);
  assert.ok(capturedMail);
  assert.equal(
    path.resolve((capturedMail as ContextMail).targetCwd || "").toLowerCase(),
    path.resolve(expectedScratchDir).toLowerCase(),
  );
  assert.equal(isScratchWorkspacePath((capturedMail as ContextMail).targetCwd), true);
});

test("HTTP 新建按已授权的通道分派，未指定保留原行为，不接受客户端自报的传输方式", async t => {
  const dataDir = createTempDir(t, "create-channel-");
  const runs: unknown[] = [];
  const { baseUrl, registry } = await startTestServer(t, {
    dataDir, autoSyncClients: false,
    cliCreateRunner: async (mail, opts) => {
      runs.push([opts.protocolChannel, mail.targetClientChannel]);
      opts.onConversationId?.(`conv-${runs.length}`);
    },
  });
  const post = (createChannelId?: unknown, targetSource = "codex") => fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource, createChannelId, workspaceMode: "scratch", content: "只发送一次",
      protocolChannel: "app-server", targetClientChannel: "desktop", createTransport: "stdio-rpc",
    }),
  });
  for (const channel of [undefined, "cli", "app-server"]) assert.equal((await post(channel)).status, 201);
  for (const channel of [null, 42, "", "desktop", "not-installed"]) assert.equal((await post(channel)).ok, false);
  assert.equal((await post("ide", "antigravity")).ok, false);
  assert.equal((await post("app-server", "claude")).ok, false);
  registry.pluginHost.setPermission("codex", "spawn_cli", false);
  assert.equal((await post("app-server")).ok, false);
  assert.deepEqual(runs, [[undefined, "cli"], [undefined, "cli"], ["app-server", "desktop"]]);
});
