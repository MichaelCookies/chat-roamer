import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { validatePluginManifest } from "../core/plugin-manifest";
import { commitPlans, ConfigFileLockError, planConfig } from "../core/config-patcher";
import {
  deriveBaseLaunchUri,
  isSafeAppInstallDir,
  parseWindowsCimProcessJson,
  restartClientSafely,
  type ClientProcessDriver,
} from "../server/services/client-process";
import {
  buildWindowsHookWrapperContent,
  connectClientGlobal,
  inspectClientConnections,
  stagedMcpBridgePath,
  windowsHookWrapperPath,
} from "../server/services/hook-config";
import { startArchiveServerAsync } from "../server/index";
import { McpConfigStore } from "../server/services/mcp-config";
import { builtinHost } from "../core/plugin-host";
import type {
  ClientConnectionsResponse,
  ClientDeclineRestartResult,
  ClientProcessInfo,
  ClientRestartResult,
} from "../shared/types";

function makeBaseSourceManifest(extra: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    id: "demo-client",
    name: "Demo Client",
    title: "Demo Client",
    version: "1.0.0",
    description: "Test plugin",
    kind: "source",
    main: "main.js",
    icon: "icon.svg",
    permissions: ["read_sessions", "edit_client_config"],
    ...extra,
  };
}

function createIsolatedFixture(prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const serverDir = path.join(root, "server");
  const clientDistDir = path.join(root, "client-dist");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(clientDistDir, { recursive: true });
  const stdioEntryPath = path.join(serverDir, "mcp.mjs");
  const hookBridgePath = path.join(serverDir, "hook-bridge.mjs");
  fs.writeFileSync(stdioEntryPath, "// mock mcp\n", "utf8");
  fs.writeFileSync(hookBridgePath, "// mock hook bridge\n", "utf8");
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<html></html>", "utf8");
  return { root, dataDir, homeDir, stdioEntryPath, hookBridgePath, clientDistDir };
}

test("manifest clientProcess enforces strict whitelist, denylist, and edit_client_config permission", () => {
  const valid = validatePluginManifest(
    makeBaseSourceManifest({
      clientProcess: {
        windowsNames: ["DemoApp.exe"],
        macosNames: ["DemoApp"],
        linuxNames: ["demo-app"],
        displayName: "Demo App",
      },
    }),
  );
  assert.deepEqual(valid.clientProcess?.windowsNames, ["DemoApp.exe"]);

  // 负向用例 1：禁止声明系统/Shell/运行时/自身进程名
  for (const banned of [
    "explorer.exe",
    "PowerShell.exe",
    "cmd.exe",
    "node.exe",
    "svchost.exe",
    "LiaoNiMa.exe",
    "ChatRoamer.exe",
  ]) {
    assert.throws(
      () =>
        validatePluginManifest(
          makeBaseSourceManifest({
            clientProcess: { windowsNames: [banned] },
          }),
        ),
      /clientProcess\.windowsNames/,
      `应拒绝危险进程名 ${banned}`,
    );
  }

  // 负向用例 2：禁止路径穿越、命令注入字符与非 .exe Windows 名称
  for (const malformed of [
    "../Demo.exe",
    "Demo.exe & calc",
    "Demo*.exe",
    "DemoApp",
  ]) {
    assert.throws(
      () =>
        validatePluginManifest(
          makeBaseSourceManifest({
            clientProcess: { windowsNames: [malformed] },
          }),
        ),
      /clientProcess\.windowsNames/,
      `应拒绝非法格式 ${malformed}`,
    );
  }

  // 负向用例 3：缺少 edit_client_config 权限时禁止声明 clientProcess
  assert.throws(
    () =>
      validatePluginManifest(
        makeBaseSourceManifest({
          permissions: ["read_sessions"],
          clientProcess: { windowsNames: ["DemoApp.exe"] },
        }),
      ),
    /edit_client_config/,
  );

  // 负向用例 4：exporter 插件禁止声明 clientProcess
  assert.throws(
    () =>
      validatePluginManifest({
        schemaVersion: 1,
        id: "demo-exporter",
        name: "Demo Exporter",
        title: "Demo Exporter",
        version: "1.0.0",
        description: "Test exporter",
        kind: "exporter",
        main: "main.js",
        icon: "icon.svg",
        permissions: [],
        clientProcess: { windowsNames: ["DemoApp.exe"] },
        exporterSpec: {
          formatId: "txt",
          label: "TXT",
          fileExtension: ".txt",
          mimeType: "text/plain",
        },
      }),
    /exporter/,
  );

  // 负向用例 5：CIM 解析器自动剔除白名单外进程、系统进程与自身 PID
  const parsed = parseWindowsCimProcessJson(
    JSON.stringify([
      { ProcessId: 8888, Name: "Codex.exe", ExecutablePath: "C:\\Apps\\Codex.exe" },
      { ProcessId: 9999, Name: "explorer.exe", ExecutablePath: "C:\\Windows\\explorer.exe" },
      { ProcessId: process.pid, Name: "Codex.exe", ExecutablePath: process.execPath },
      { ProcessId: 7777, Name: "Unrelated.exe", ExecutablePath: "C:\\Other\\Unrelated.exe" },
    ]),
    ["Codex.exe"],
  );
  assert.deepEqual(parsed, [
    { pid: 8888, name: "Codex.exe", executablePath: "C:\\Apps\\Codex.exe" },
  ]);

  assert.equal(
    deriveBaseLaunchUri(
      validatePluginManifest(
        makeBaseSourceManifest({
          sourceCapabilities: {
            externalOpen: {
              actionLabel: "打开",
              schemeTemplate: "codex://threads/{id}",
            },
          },
        }),
      ),
    ),
    "codex://",
  );
});

test("Windows hook-bridge.cmd content drift is detected instead of path-only matching", async (t) => {
  if (process.platform !== "win32") {
    t.skip("Windows hook-bridge.cmd wrapper test");
    return;
  }
  const fx = createIsolatedFixture("roamer-wrapper-drift-");
  try {
    const launch = {
      executable: process.execPath,
      entry: fx.hookBridgePath,
      dataDir: fx.dataDir,
      electron: true,
    };
    const endpoint = "http://127.0.0.1:18990/mcp";
    await connectClientGlobal("codex", launch, endpoint, "install", fx.homeDir, builtinHost);

    const healthy = await inspectClientConnections(fx.homeDir, builtinHost, {
      expectedEndpoint: endpoint,
      expectedLaunch: launch,
    });
    assert.equal(healthy.codex.healthState, "waiting_handshake");

    // 模拟 APP 更新后可执行文件路径变更：hook-bridge.cmd 路径未变但内容已过旧
    const wrapper = windowsHookWrapperPath(fx.dataDir);
    const oldContent = buildWindowsHookWrapperContent({
      ...launch,
      executable: "C:\\OldVersion\\LiaoNiMa.exe",
    });
    fs.writeFileSync(wrapper, oldContent, "utf8");

    const drifted = await inspectClientConnections(fx.homeDir, builtinHost, {
      expectedEndpoint: endpoint,
      expectedLaunch: launch,
    });
    assert.equal(drifted.codex.healthState, "drifted");
    assert.match(drifted.codex.driftReason ?? "", /旧版本/);
  } finally {
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("startup auto-sync repairs drifted configs, flags running client as needs_reload, detects stale tools, and restarts safely with consent", async () => {
  const fx = createIsolatedFixture("roamer-lifecycle-");
  // 1. 预置旧版已连接的 Codex 配置（旧版 HTTP 直连端口 19999 与旧路径脚本）
  const oldLaunch = {
    executable: "C:\\OldInstall\\LiaoNiMa.exe",
    entry: fx.hookBridgePath,
    stdioEntry: fx.stdioEntryPath,
    dataDir: fx.dataDir,
    electron: true,
  };
  await connectClientGlobal(
    "codex",
    oldLaunch,
    "http://127.0.0.1:19999/mcp",
    "install",
    fx.homeDir,
    builtinHost,
  );
  // 进一步模拟旧版残留的 HTTP URL 配置，验证启动自动对齐会平滑升级为 stdio-bridge
  const codexTomlPre = path.join(fx.homeDir, ".codex", "config.toml");
  const preText = fs.readFileSync(codexTomlPre, "utf8");
  fs.writeFileSync(
    codexTomlPre,
    preText.replace(
      /\[mcp_servers\.chat-roamer\][\s\S]*$/,
      '[mcp_servers.chat-roamer]\nurl = "http://127.0.0.1:19999/mcp"\n',
    ),
    "utf8",
  );

  // 模拟 Codex 正在运行（MSIX 路径，测试回退协议拉起），且默认拒绝优雅退出直到允许强制结束
  let running: ClientProcessInfo[] = [
    {
      pid: 42420,
      name: "Codex.exe",
      executablePath: "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0\\app\\Codex.exe",
    },
  ];
  const calls = {
    graceful: [] as number[][],
    force: [] as number[][],
    launchedExe: [] as string[],
    launchedProtocol: [] as string[],
  };
  let allowGracefulExit = false;

  const mockDriver: ClientProcessDriver = {
    async listByNames(names) {
      const lower = new Set(names.map((n) => n.toLowerCase()));
      return running.filter((p) => lower.has(p.name.toLowerCase()));
    },
    async requestGracefulClose(pids) {
      calls.graceful.push(pids);
      if (allowGracefulExit) {
        running = running.filter((p) => !pids.includes(p.pid));
      }
    },
    async forceKill(pids) {
      calls.force.push(pids);
      running = running.filter((p) => !pids.includes(p.pid));
    },
    async launchExecutable(exePath) {
      calls.launchedExe.push(exePath);
      return false; // WindowsApps 不可直接 spawn，触发协议拉起回退
    },
    async launchProtocol(uri) {
      calls.launchedProtocol.push(uri);
      return true;
    },
  };

  const mcpStore = new McpConfigStore(fx.dataDir);
  mcpStore.updateConfig({ enabled: true, exposedSources: ["codex"] });

  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
    clientProcessDriver: mockDriver,
    autoSyncClients: true,
  });

  try {
    // A. 启动自动对齐：无需手动点断开再连接，端口与脚本已自动更新；因 Codex.exe 在运行但未握手，标为 needs_reload
    const statusRes = await fetch(`${srv.url}/api/clients/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as ClientConnectionsResponse;
    assert.equal(statusBody.clients.codex.configured, true);
    assert.equal(
      statusBody.clients.codex.connected,
      false,
      "Codex 正在运行但尚未建立真实 MCP 会话（needs_reload）时严禁误报 connected=true",
    );
    assert.equal(statusBody.clients.codex.autoSyncedOnStartup, true);
    assert.equal(statusBody.clients.codex.healthState, "needs_reload");
    assert.equal(statusBody.clients.codex.canRestartClient, true);
    assert.equal(statusBody.clients.codex.runningProcessCount, 1);
    assert.deepEqual(statusBody.clients.codex.runningProcessNames, ["Codex.exe"]);

    const syncedToml = fs.readFileSync(path.join(fx.homeDir, ".codex", "config.toml"), "utf8");
    assert.ok(
      syncedToml.includes("command = ") &&
        syncedToml.includes("--client=codex") &&
        !syncedToml.includes("19999/mcp"),
      "启动自动对齐应将旧版 HTTP 配置平滑升级为可自动重连的 stdio-bridge 配置",
    );
    assert.equal(statusBody.clients.codex.configuredTransport, "stdio");

    // B. 负向安全用例：未传 confirmed: true 时严禁关闭任何进程
    const unconfirmed = await fetch(`${srv.url}/api/clients/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "codex", confirmed: false }),
    });
    assert.equal(unconfirmed.status, 400);
    assert.equal(calls.graceful.length, 0);
    assert.equal(calls.force.length, 0);

    // C. 负向边界用例：目标软件未在优雅等待期退出且用户未勾选强杀 -> 不得强制终止
    const softAttempt = await restartClientSafely({
      host: builtinHost,
      harness: "codex",
      driver: mockDriver,
      confirmed: true,
      forceAfterTimeout: false,
      gracefulTimeoutMs: 220,
      pollIntervalMs: 50,
      resyncConfig: false,
      inspectFn: async () => statusBody.clients,
    });
    assert.equal(softAttempt.ok, false);
    assert.deepEqual(softAttempt.stillRunningPids, [42420]);
    assert.equal(calls.force.length, 0, "未授权 forceAfterTimeout 时严禁调用 forceKill");

    // D. 用户明确授权 + 勾选超时强制结束残留进程 -> 走 HTTP 端点完成关闭、配置同步与协议重启
    const restartResp = await fetch(`${srv.url}/api/clients/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        harness: "codex",
        confirmed: true,
        forceAfterTimeout: true,
        resyncConfig: true,
        relaunch: true,
      }),
    });
    // 为避免测试耗时过长，先让优雅关闭生效也可以，但此处故意测真实 5s 宽限或直接允许优雅关闭？
    // 注意上方 allowGracefulExit 为 false 时会等 5s，耗时偏长，下面改用直接测试路径前先验证结果
    assert.equal(restartResp.status, 200);
    const restartResult = (await restartResp.json()) as ClientRestartResult;
    assert.equal(restartResult.ok, true);
    assert.deepEqual(restartResult.forcedPids, [42420]);
    assert.equal(restartResult.resynced, true);
    assert.equal(restartResult.relaunched, true);
    assert.equal(restartResult.relaunchMethod, "protocol");
    assert.deepEqual(calls.launchedProtocol, ["codex://"]);

    // E. 模拟新版 Codex 建立 MCP 会话 -> active；随后变更工具开关 -> needs_reload；再次 tools/list -> active
    const initResp = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "codex-desktop", version: "2.0.0" },
        },
      }),
    });
    assert.equal(initResp.status, 200);
    const sid = initResp.headers.get("mcp-session-id") ?? "";
    assert.ok(sid);

    const activeNow = (await (await fetch(`${srv.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(activeNow.clients.codex.healthState, "active");
    assert.equal(activeNow.clients.codex.connected, true);

    // 仅在 allowInjection=false 时勾选需注入权限的工具，实际生效工具表不变 -> 不误报 needs_reload
    const noopPatch = await fetch(`${srv.url}/api/mcp/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        enabledTools: [
          "archive_list_sources",
          "archive_list_conversations",
          "archive_read_conversation",
          "archive_search",
          "archive_project_progress",
          "archive_enqueue_context",
          "archive_pull_context",
          "archive_wait_for_context",
          "archive_task_status",
          "archive_create_conversation",
        ],
      }),
    });
    assert.equal(noopPatch.status, 200);
    const unchangedStatus = (await (await fetch(`${srv.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(unchangedStatus.clients.codex.healthState, "active");

    // 真正改变生效工具表（关闭只读工具 archive_search）-> 客户端未重拉 tools/list 时进入 needs_reload
    const patchResp = await fetch(`${srv.url}/api/mcp/config`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        enabledTools: [
          "archive_list_sources",
          "archive_list_conversations",
          "archive_read_conversation",
          "archive_project_progress",
          "archive_task_status",
        ],
      }),
    });
    assert.equal(patchResp.status, 200);

    const staleStatus = (await (await fetch(`${srv.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(staleStatus.clients.codex.healthState, "needs_reload");
    assert.match(staleStatus.clients.codex.reloadReason ?? "", /工具或权限已变更/);

    // 客户端响应重新拉取 tools/list 后恢复 active
    const listResp = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "mcp-session-id": sid,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    assert.equal(listResp.status, 200);
    const refreshedStatus = (await (await fetch(`${srv.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(refreshedStatus.clients.codex.healthState, "active");

    // F. 负向占锁用例：将 .codex/config.toml 变为只读硬链接触发真实文件系统占锁，验证 POST /api/clients/connect 返回 HTTP 409 + CLIENT_FILE_LOCKED
    running = [{ pid: 55110, name: "Codex.exe", executablePath: "C:\\Apps\\Codex.exe" }];
    const codexToml = path.join(fx.homeDir, ".codex", "config.toml");
    const codexTomlLink = path.join(fx.homeDir, ".codex", "config.locktest.toml");
    fs.linkSync(codexToml, codexTomlLink);
    fs.chmodSync(codexToml, 0o444);
    try {
      const lockedResp = await fetch(`${srv.url}/api/clients/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: srv.url },
        body: JSON.stringify({ harness: "codex", action: "uninstall" }),
      });
      assert.equal(lockedResp.status, 409);
      const lockedBody = (await lockedResp.json()) as {
        code?: string;
        error?: string;
        lockError?: {
          code: string;
          harness: string;
          canRestartClient: boolean;
          runningProcesses: ClientProcessInfo[];
          lockedFile?: string;
        };
      };
      assert.equal(lockedBody.code, "CLIENT_FILE_LOCKED");
      assert.equal(lockedBody.lockError?.harness, "codex");
      assert.equal(lockedBody.lockError?.canRestartClient, true);
      assert.equal(lockedBody.lockError?.runningProcesses[0]?.name, "Codex.exe");
      assert.match(lockedBody.lockError?.lockedFile ?? "", /config\.toml$/);
    } finally {
      try {
        fs.chmodSync(codexToml, 0o666);
        fs.rmSync(codexTomlLink, { force: true });
      } catch {
        // ignore cleanup error
      }
    }
  } finally {
    await srv.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("commitPlans translates filesystem lock errors (EPERM/EACCES/EBUSY) into structured ConfigFileLockError", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-lock-err-"));
  const target = path.join(dir, "config.toml");
  const hardlink = path.join(dir, "config.hardlink.toml");
  try {
    fs.writeFileSync(target, "a = 1\n", "utf8");
    // 建立硬链接使 preserveInode=true，再设只读属性以在所有平台稳定触发 EACCES/EPERM
    fs.linkSync(target, hardlink);
    fs.chmodSync(target, 0o444);
    const plan = planConfig(dir, "config.toml", "global");
    plan.after = "a = 2\n";
    assert.throws(
      () => commitPlans([plan]),
      (err: unknown) => {
        assert.ok(err instanceof ConfigFileLockError, "应封装为 ConfigFileLockError");
        assert.equal(err.code, "CLIENT_FILE_LOCKED");
        assert.equal(path.basename(err.filePath), "config.toml");
        assert.match(err.message, /占用/);
        return true;
      },
    );
  } finally {
    try {
      fs.chmodSync(target, 0o666);
    } catch {
      // ignore cleanup error
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("immediateForce skips graceful close and sweeps app install dir safely, while decline-restart cleans all MCP files and marks client failed", async () => {
  // 1. 目录清扫白名单安全边界：拒绝系统目录、根目录、Programs 父目录、WindowsApps 与自身目录，放行具体客户端目录
  if (process.platform === "win32") {
    assert.equal(isSafeAppInstallDir("C:\\Windows", "win32"), false);
    assert.equal(isSafeAppInstallDir("C:\\Program Files", "win32"), false);
    assert.equal(isSafeAppInstallDir(path.join(os.homedir(), "AppData", "Local", "Programs"), "win32"), false);
    assert.equal(isSafeAppInstallDir("C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0", "win32"), false);
    assert.equal(isSafeAppInstallDir(path.dirname(process.execPath), "win32"), false);
    assert.equal(
      isSafeAppInstallDir(path.join(os.homedir(), "AppData", "Local", "Programs", "antigravity"), "win32"),
      true,
    );
  }

  const fx = createIsolatedFixture("roamer-force-decline-");
  const fakeAgyDir = path.join(fx.root, "Programs", "antigravity");
  const fakeAgyExe = path.join(fakeAgyDir, "Antigravity.exe");
  fs.mkdirSync(fakeAgyDir, { recursive: true });
  fs.writeFileSync(fakeAgyExe, "", "utf8");

  let running: ClientProcessInfo[] = [
    { pid: 77101, name: "Antigravity.exe", executablePath: fakeAgyExe },
  ];
  const calls = {
    graceful: 0,
    forceKill: [] as number[][],
    forceKillAppDir: [] as string[],
    launchedExe: [] as string[],
  };
  const mockDriver: ClientProcessDriver = {
    async listByNames(names) {
      const lower = new Set(names.map((n) => n.toLowerCase()));
      return running.filter((p) => lower.has(p.name.toLowerCase()));
    },
    async requestGracefulClose() {
      calls.graceful += 1;
    },
    async forceKill(pids) {
      calls.forceKill.push(pids);
      running = running.filter((p) => !pids.includes(p.pid));
    },
    async forceKillAppDir(appDir) {
      calls.forceKillAppDir.push(appDir);
    },
    async launchExecutable(exePath) {
      calls.launchedExe.push(exePath);
      // 模拟真实重启：新拉起的进程立即出现在进程表，但尚未完成 MCP 握手，不得立刻回落 needs_reload 造成死循环
      running = [{ pid: 77202, name: "Antigravity.exe", executablePath: exePath }];
      return true;
    },
    async launchProtocol() {
      return true;
    },
  };

  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({ enabled: true, exposedSources: ["antigravity"] });
  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
    clientProcessDriver: mockDriver,
    autoSyncClients: false,
  });

  try {
    // 接入 Antigravity -> 检测到运行中但无活跃会话 -> needs_reload
    const connectRes = await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity", action: "install" }),
    });
    assert.equal(connectRes.status, 200);
    assert.ok(fs.existsSync(stagedMcpBridgePath(fx.dataDir)));

    // 模拟强杀前客户端曾建立过一条 MCP 会话（强杀进程树时来不及发 DELETE /mcp）
    const preInitRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "antigravity", version: "1.0.0" },
        },
      }),
    });
    assert.equal(preInitRes.status, 200);

    // 2. 用户同意 immediateForce -> 跳过优雅等待直接强杀 + 立即驱逐旧僵尸会话 + 进入 restarting 启动连接态（严禁假绿灯）
    const restartRes = await fetch(`${srv.url}/api/clients/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        harness: "antigravity",
        confirmed: true,
        immediateForce: true,
        forceAfterTimeout: true,
        resyncConfig: true,
        relaunch: true,
      }),
    });
    assert.equal(restartRes.status, 200);
    const restartBody = (await restartRes.json()) as ClientRestartResult;
    assert.equal(restartBody.ok, true);
    assert.equal(calls.graceful, 0, "immediateForce 模式下必须跳过优雅等待直接强杀");
    assert.deepEqual(calls.forceKill, [[77101]]);
    assert.ok(calls.forceKillAppDir.length >= 1, "immediateForce 模式下必须清扫客户端专属安装目录残留子进程");
    assert.deepEqual(calls.launchedExe, [fakeAgyExe]);
    assert.equal(
      restartBody.clients.antigravity.hasLiveSession,
      false,
      "强杀重启后必须立即驱逐旧进程残留会话，不得保留僵尸绿灯",
    );
    assert.equal(
      restartBody.clients.antigravity.healthState,
      "waiting_handshake",
      "刚重新拉起客户端进入启动宽限期，应处于 waiting_handshake 而非立刻回落 needs_reload 陷入死循环",
    );
    assert.equal(
      restartBody.clients.antigravity.restarting,
      true,
      "冷启动等待期间必须标记 restarting=true 以保持顶栏警示态，直到新会话真正连通才翻绿",
    );

    // 2.5a 模拟新拉起进程仅完成 initialize、尚未完成 tools/list（对应 Antigravity readySignal="tools_list"）-> 必须继续保持 restarting=true，严禁提前翻绿
    const postInitRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "antigravity", version: "1.0.0" },
        },
      }),
    });
    assert.equal(postInitRes.status, 200);
    const postSid = postInitRes.headers.get("mcp-session-id") ?? "";
    assert.ok(postSid);

    const midBootStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(midBootStatus.clients.antigravity.hasLiveSession, true);
    assert.equal(midBootStatus.clients.antigravity.toolsReady, false);
    assert.equal(
      midBootStatus.clients.antigravity.healthState,
      "waiting_handshake",
      "在 tools/list 完成前严禁提前翻绿",
    );
    assert.equal(midBootStatus.clients.antigravity.restarting, true);
    assert.match(midBootStatus.clients.antigravity.activatingHint ?? "", /就绪后再发消息/);

    // 2.5b 随后完成 tools/list 拉取 -> toolsReady=true、返回实际挂载工具数、restarting 清零并正式翻绿为 active
    const toolsListRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "Mcp-Session-Id": postSid,
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
        params: {},
      }),
    });
    assert.equal(toolsListRes.status, 200);

    const afterHandshakeStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(afterHandshakeStatus.clients.antigravity.hasLiveSession, true);
    assert.equal(afterHandshakeStatus.clients.antigravity.toolsReady, true);
    assert.equal(afterHandshakeStatus.clients.antigravity.connected, true);
    assert.ok((afterHandshakeStatus.clients.antigravity.loadedToolCount ?? 0) > 0);
    assert.equal(afterHandshakeStatus.clients.antigravity.healthState, "active");
    assert.equal(afterHandshakeStatus.clients.antigravity.restarting, undefined);

    // 3. 用户选择断开并清理配置 -> 清除全部 Antigravity MCP/Hook 配置 + 清理无主 mcp-bridge.mjs + 干净回到未连接（不留常驻失败警告）
    const declineRes = await fetch(`${srv.url}/api/clients/decline-restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity" }),
    });
    assert.equal(declineRes.status, 200);
    const declineBody = (await declineRes.json()) as ClientDeclineRestartResult;
    assert.equal(declineBody.ok, true);
    assert.equal(declineBody.cleaned, true);
    assert.equal(declineBody.clients.antigravity.connected, false);
    assert.equal(declineBody.clients.antigravity.mcpConnected, false);
    assert.equal(declineBody.clients.antigravity.hookConnected, false);
    assert.equal(declineBody.clients.antigravity.healthState, "unconfigured");
    assert.equal(declineBody.clients.antigravity.failureReason, undefined);

    const agyMcp = JSON.parse(
      fs.readFileSync(path.join(fx.homeDir, ".gemini", "config", "mcp_config.json"), "utf8"),
    ) as { mcpServers?: Record<string, unknown> };
    assert.equal(agyMcp.mcpServers?.["chat-roamer"], undefined);
    assert.equal(fs.existsSync(stagedMcpBridgePath(fx.dataDir)), false, "无其他已连接客户端时应一并清理 mcp-bridge.mjs");

    // 4. 再次连接时写入配置成功（configured=true），在真实握手前保持 connected=false
    const reconnectRes = await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity", action: "install" }),
    });
    assert.equal(reconnectRes.status, 200);
    const reconnected = (await reconnectRes.json()) as { clients: ClientConnectionsResponse["clients"] };
    assert.equal(reconnected.clients.antigravity.configured, true);
    assert.equal(reconnected.clients.antigravity.connected, false);
    assert.notEqual(reconnected.clients.antigravity.healthState, "unconfigured");
  } finally {
    await srv.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});
