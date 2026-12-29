import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { deriveTopbarConnectionSummary } from "../../shared/client-connection";
import { formatTargetProgressSummary } from "../../shared/mail-display";
import type {
  ClientConnectionsResponse,
  ClientConnectionStatus,
  ClientProcessInfo,
  ClientReconnectResult,
  ClientRestartResult,
  MailboxView,
} from "../../shared/types";
import { CliSupervisor, TaskCancelledByUserError } from "../../core/cli-supervisor";
import { builtinHost } from "../support/builtin-plugins";
import {
  clearProcessSnapshotCache,
  probeAllClientProcessSnapshots,
  type ClientProcessDriver,
} from "../../server/services/client-process";
import { evaluateSingleSession } from "../../server/services/mcp-session-tracker";
import { startArchiveServerAsync } from "../../server/index";
import { MailboxEngine as ContextMailbox } from "../../core/mailbox-engine";
import { McpConfigStore } from "../../server/services/mcp-config";
import { LocalMetaStore } from "../../server/meta-store";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";

function createIsolatedV2Fixture(prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");
  const serverDir = path.join(root, "server");
  const clientDistDir = path.join(root, "client");
  const stdioEntryPath = path.join(serverDir, "mcp.mjs");
  const hookBridgePath = path.join(serverDir, "hook-bridge.mjs");
  const codexHome = path.join(root, "sources", "codex");
  const claudeHome = path.join(root, "sources", "claude");
  const agyDir = path.join(root, "sources", "agy");
  const aistudioDir = path.join(root, "sources", "aistudio");
  for (const dir of [homeDir, dataDir, serverDir, clientDistDir, codexHome, claudeHome, agyDir, aistudioDir]) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<!doctype html><title>test</title>", "utf8");
  fs.writeFileSync(stdioEntryPath, "// fake mcp entry\n", "utf8");
  fs.writeFileSync(hookBridgePath, "// fake hook bridge\n", "utf8");
  const registry = new SourcePluginRegistry([], {
    env: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      APPDATA: path.join(homeDir, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(homeDir, "AppData", "Local"),
      ARCHIVE_DATA_DIR: dataDir,
      CODEX_HOME: codexHome,
      CLAUDE_HOME: claudeHome,
      AGY_DIR: agyDir,
      AISTUDIO_ARCHIVE_DIR: aistudioDir,
    },
    configStore: new SourceConfigStore(dataDir),
    metaStore: new LocalMetaStore(dataDir),
  });
  return { root, homeDir, dataDir, clientDistDir, stdioEntryPath, registry };
}

test("v2.0 顶栏五态推导与单会话证据隔离：禁止跨会话拼接假绿灯，且 tools/list 超时自动跳出挂载态", async () => {
  const fx = createIsolatedV2Fixture("roamer-v2-single-session-");
  let running: ClientProcessInfo[] = [
    { pid: 81001, name: "Antigravity.exe", executablePath: "C:\\Apps\\Antigravity.exe" },
  ];
  const mockDriver: ClientProcessDriver = {
    async listByNames(names) {
      const lower = new Set(names.map((n) => n.toLowerCase()));
      return running.filter((p) => lower.has(p.name.toLowerCase()));
    },
    async requestGracefulClose() {},
    async forceKill() {},
    async forceKillAppDir() {},
    async launchExecutable() {
      return true;
    },
    async launchProtocol() {
      return true;
    },
  };

  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({ enabled: true, exposedSources: ["antigravity", "codex"] });
  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    registry: fx.registry,
    mcpConfigStore: mcpStore,
    clientProcessDriver: mockDriver,
    autoSyncClients: false,
  });

  try {
    // 1. 0 会话时（全部未配置或仅配置未启动）：顶栏必须为 idle (0/3)，严禁呈现 ready 绿灯
    const initialStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    const initialSummary = deriveTopbarConnectionSummary({
      mcpEnabled: true,
      effectiveSourceCount: 2,
      clients: initialStatus.clients,
    });
    assert.equal(initialSummary.state, "idle");
    assert.equal(initialSummary.readyCount, 0);
    assert.equal(initialSummary.label, "助手连接");

    // 写入配置且进程未运行时 -> configured_idle，顶栏仍为 idle (0/3)
    running = [];
    clearProcessSnapshotCache(mockDriver);
    await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity", action: "install" }),
    });
    const idleConfigured = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(idleConfigured.clients.antigravity.configured, true);
    assert.equal(idleConfigured.clients.antigravity.connected, false);
    assert.equal(idleConfigured.clients.antigravity.viewStatus, "configured_idle");
    const idleSummary = deriveTopbarConnectionSummary({
      mcpEnabled: true,
      effectiveSourceCount: 2,
      clients: idleConfigured.clients,
    });
    assert.equal(idleSummary.state, "idle");
    assert.equal(idleSummary.readyCount, 0);
    assert.equal(idleSummary.label, "助手连接 0/1");

    // 2. 会话 A 完成 initialize + tools/list -> ready (1/3)
    running = [{ pid: 81001, name: "Antigravity.exe", executablePath: "C:\\Apps\\Antigravity.exe" }];
    clearProcessSnapshotCache(mockDriver);
    const initA = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
        "X-Mcp-Bridge-Id": "bridge-session-a",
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
    const sidA = initA.headers.get("mcp-session-id") ?? "";
    assert.ok(sidA);

    // 仅完成 initialize 时 -> syncing_tools，顶栏必须呈现 preparing「助手准备中」而非 ready
    const syncingStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(syncingStatus.clients.antigravity.viewStatus, "syncing_tools");
    assert.equal(syncingStatus.clients.antigravity.connected, false);
    const preparingSummary = deriveTopbarConnectionSummary({
      mcpEnabled: true,
      effectiveSourceCount: 2,
      clients: syncingStatus.clients,
    });
    assert.equal(preparingSummary.state, "preparing");
    assert.equal(preparingSummary.label, "助手准备中");

    await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Mcp-Session-Id": sidA,
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    const readyA = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(readyA.clients.antigravity.viewStatus, "ready");
    assert.equal(readyA.clients.antigravity.connected, true);
    const readySummary = deriveTopbarConnectionSummary({
      mcpEnabled: true,
      effectiveSourceCount: 2,
      clients: readyA.clients,
    });
    assert.equal(readySummary.state, "ready");
    assert.equal(readySummary.readyCount, 1);
    assert.equal(readySummary.label, "助手连接 1/1");

    // 3. 负向 P0-1 防回归：旧会话 A 断开后，新会话 B 仅发 initialize 未发 tools/list
    // 绝对禁止把旧会话工具数拼到新会话上假冒 ready！
    await fetch(`${srv.url}/mcp`, {
      method: "DELETE",
      headers: { "Mcp-Session-Id": sidA },
    });
    const initB = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "antigravity",
        "X-Mcp-Bridge-Id": "bridge-session-b",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "antigravity", version: "1.0.0" },
        },
      }),
    });
    assert.equal(initB.status, 200);
    const afterB = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(afterB.clients.antigravity.viewStatus, "syncing_tools");
    assert.equal(
      afterB.clients.antigravity.connected,
      false,
      "新会话 B 尚未拉取 tools/list 时严禁借尸还魂呈现 connected=true",
    );

    // 4. 负向 P0-2 防回归：模拟单会话 tools/list 超过宽限窗口 -> 自动转为 tools_timeout 告警态，不永久卡在准备中
    const nowTs = Date.now();
    const evalVerdict = evaluateSingleSession(
      {
        sessionId: "sid-b",
        serverInstanceId: "srv-1",
        clientId: "antigravity",
        clientName: "antigravity",
        transport: "stdio-bridge",
        initializedAt: nowTs,
        lastSeenAt: nowTs,
        streamConnected: true,
      },
      {
        currentServerInstanceId: "srv-1",
        currentToolsetRevision: "rev-1",
        requiresToolsList: true,
        toolsSyncTimeoutMs: 50,
        nowMs: nowTs + 5_000,
      },
    );
    assert.equal(evalVerdict, "tools_timeout");

    // 顶栏在 tools_timeout 时转为 warn 而非继续卡在 preparing
    const syntheticTimeoutItem: ClientConnectionStatus = {
      ...afterB.clients.antigravity,
      viewStatus: "tools_timeout",
    };
    const warnSummary = deriveTopbarConnectionSummary({
      mcpEnabled: true,
      effectiveSourceCount: 2,
      clients: { antigravity: syntheticTimeoutItem },
    });
    assert.equal(warnSummary.state, "warn");
  } finally {
    clearProcessSnapshotCache(mockDriver);
    await srv.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("v2.0 进程探测异常保真（unknown）、僵尸桥接 410 吊销、锁文件卸载与自定义配置无损热重连", async () => {
  const fx = createIsolatedV2Fixture("roamer-v2-probe-bridge-");
  let failProbe = true;
  let running: ClientProcessInfo[] = [
    { pid: 92001, name: "Codex.exe", executablePath: "C:\\Apps\\Codex.exe" },
  ];
  const failingDriver: ClientProcessDriver = {
    async listByNames(names) {
      if (failProbe) {
        throw new Error("tasklist timed out after 2500ms");
      }
      const lower = new Set(names.map((n) => n.toLowerCase()));
      return running.filter((p) => lower.has(p.name.toLowerCase()));
    },
    async requestGracefulClose() {
      running = [];
    },
    async forceKill() {
      running = [];
    },
    async forceKillAppDir() {},
    async launchExecutable() {
      return true;
    },
    async launchProtocol() {
      return true;
    },
  };

  // 1. 负向 P1-1 防回归：探测超时/报错时必须返回 state="unknown"，严禁静默当成 "stopped"
  clearProcessSnapshotCache(failingDriver);
  const snapshots = await probeAllClientProcessSnapshots(builtinHost, failingDriver, { bypassCache: true });
  const codexSnap = snapshots.get("codex");
  assert.ok(codexSnap);
  assert.equal(codexSnap.state, "unknown");
  assert.equal(codexSnap.errorCode, "timeout");

  const mailbox = new ContextMailbox(fx.dataDir, fx.registry.pluginHost);
  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    allowInjection: true,
    exposedSources: ["codex", "claude"],
  });
  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    registry: fx.registry,
    mailbox,
    mcpConfigStore: mcpStore,
    clientProcessDriver: failingDriver,
    autoSyncClients: false,
  });

  try {
    // 预置用户自定义字段：Claude JSON 自定义 timeoutSeconds/env，Codex TOML 自定义 startup_timeout_sec/env
    fs.writeFileSync(
      path.join(fx.homeDir, ".claude.json"),
      JSON.stringify(
        {
          mcpServers: {
            "chat-roamer": {
              type: "stdio",
              command: "old-node",
              args: ["old.mjs"],
              timeoutSeconds: 45,
              disabledTools: ["roamer_rename"],
              env: { MY_USER_FLAG: "keep-me" },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    fs.mkdirSync(path.join(fx.homeDir, ".codex"), { recursive: true });
    fs.writeFileSync(
      path.join(fx.homeDir, ".codex", "config.toml"),
      [
        "[mcp_servers.chat-roamer]",
        'command = "old-node"',
        'args = ["old.mjs"]',
        "startup_timeout_sec = 30",
        "",
        "[mcp_servers.chat-roamer.env]",
        'CUSTOM_TOKEN = "preserve-toml"',
        "",
      ].join("\n"),
      "utf8",
    );

    // 同步安装后：在探测超时 (failProbe=true) 下，状态必须为 probe_unknown 而非 configured_idle
    clearProcessSnapshotCache(failingDriver);
    await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "codex", action: "install" }),
    });
    await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "claude", action: "install" }),
    });

    clearProcessSnapshotCache(failingDriver);
    const unknownStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(unknownStatus.clients.codex.viewStatus, "probe_unknown");
    assert.equal(unknownStatus.clients.codex.connected, false);

    // 验证用户自定义字段完整保留（P0-5）
    const claudeSaved = JSON.parse(fs.readFileSync(path.join(fx.homeDir, ".claude.json"), "utf8"));
    assert.equal(claudeSaved.mcpServers["chat-roamer"].timeoutSeconds, 45);
    assert.deepEqual(claudeSaved.mcpServers["chat-roamer"].disabledTools, ["roamer_rename"]);
    assert.equal(claudeSaved.mcpServers["chat-roamer"].env.MY_USER_FLAG, "keep-me");
    const codexTomlSaved = fs.readFileSync(path.join(fx.homeDir, ".codex", "config.toml"), "utf8");
    assert.match(codexTomlSaved, /startup_timeout_sec\s*=\s*30/);
    assert.match(codexTomlSaved, /CUSTOM_TOKEN\s*=\s*"preserve-toml"/);

    // 2. 恢复正常进程探测：
    // - Claude (serverReloadMode="manual") 返回 manual_required
    // - Antigravity (serverReloadMode="config_change") 写入 ARCHIVE_RELOAD_NONCE 返回 config_reloaded 且不引发 drifted
    failProbe = false;
    clearProcessSnapshotCache(failingDriver);
    const claudeManualReconnect = await fetch(`${srv.url}/api/clients/reconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "claude" }),
    });
    assert.equal(claudeManualReconnect.status, 200);
    const claudeManualBody = (await claudeManualReconnect.json()) as ClientReconnectResult;
    assert.equal(claudeManualBody.stage, "manual_required");

    fs.mkdirSync(path.join(fx.homeDir, ".gemini", "config"), { recursive: true });
    fs.writeFileSync(
      path.join(fx.homeDir, ".gemini", "config", "mcp_config.json"),
      JSON.stringify(
        {
          mcpServers: {
            "chat-roamer": {
              command: "old-node",
              args: ["old.mjs"],
              env: { MY_AGY_FLAG: "keep-agy" },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    await fetch(`${srv.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity", action: "install" }),
    });
    const agyReconnectResp = await fetch(`${srv.url}/api/clients/reconnect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({ harness: "antigravity" }),
    });
    assert.equal(agyReconnectResp.status, 200);
    const reconnectBody = (await agyReconnectResp.json()) as ClientReconnectResult;
    assert.equal(reconnectBody.ok, true);
    assert.equal(reconnectBody.stage, "config_reloaded");
    assert.notEqual(
      reconnectBody.clients.antigravity.diagnostic?.configState,
      "drifted",
      "写入 ARCHIVE_RELOAD_NONCE 热重载戳后严禁误判为配置漂移",
    );
    const agyAfterNonce = JSON.parse(
      fs.readFileSync(path.join(fx.homeDir, ".gemini", "config", "mcp_config.json"), "utf8"),
    );
    assert.ok(agyAfterNonce.mcpServers["chat-roamer"].env.ARCHIVE_RELOAD_NONCE);
    assert.equal(agyAfterNonce.mcpServers["chat-roamer"].env.MY_AGY_FLAG, "keep-agy");

    // 3. 负向诊断用例：用户在客户端内将 chat-roamer 设为 disabled，或写坏配置文件语法
    const claudeBeforeDisable = JSON.parse(fs.readFileSync(path.join(fx.homeDir, ".claude.json"), "utf8"));
    claudeBeforeDisable.mcpServers["chat-roamer"].disabled = true;
    fs.writeFileSync(path.join(fx.homeDir, ".claude.json"), JSON.stringify(claudeBeforeDisable, null, 2), "utf8");
    const disabledStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(disabledStatus.clients.claude.viewStatus, "client_disabled");
    assert.equal(disabledStatus.clients.claude.connected, false);

    fs.writeFileSync(path.join(fx.homeDir, ".claude.json"), "{ invalid json ", "utf8");
    const brokenStatus = (await (
      await fetch(`${srv.url}/api/clients/status`)
    ).json()) as ClientConnectionsResponse;
    assert.equal(brokenStatus.clients.claude.viewStatus, "config_invalid");
    assert.equal(brokenStatus.clients.claude.diagnostic?.configState, "invalid");

    // 4. 负向 P0-6 防回归：同一个 X-Mcp-Request-Id 重试副作用工具 roamer_ask 只入队一次
    const idempotentHeaders = {
      "Content-Type": "application/json",
      "X-Mcp-Transport": "stdio-bridge",
      "X-Mcp-Client": "codex",
      "X-Mcp-Request-Id": "codex-bridge-req-99",
    };
    const initCodex = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "codex",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "codex", version: "2.0.0" },
        },
      }),
    });
    const codexSid = initCodex.headers.get("mcp-session-id") ?? "";
    assert.ok(codexSid);

    const targetConv = "01a26daa-c495-7c61-9ac2-d790ad8c8888";
    const callPayload = JSON.stringify({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "roamer_ask",
        arguments: {
          source: "codex",
          conversationId: targetConv,
          prompt: "测试桥接断线重放幂等去重",
          waitSec: 0,
        },
      },
    });
    const firstCall = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { ...idempotentHeaders, "Mcp-Session-Id": codexSid },
      body: callPayload,
    });
    const secondCall = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { ...idempotentHeaders, "Mcp-Session-Id": codexSid },
      body: callPayload,
    });
    assert.equal(firstCall.status, 200);
    assert.equal(secondCall.status, 200);
    const body1 = await firstCall.text();
    const body2 = await secondCall.text();
    assert.equal(body1, body2, "相同 X-Mcp-Request-Id 重试应返回幂等缓存结果");
    const allItems = await mailbox.list();
    assert.equal(
      allItems.filter((m) => m.targetConversationId === targetConv).length,
      1,
      "副作用工具重放后信箱内只能存在唯一一条消息",
    );

    // 5. 负向 P0-4 防回归：通过 /api/clients/restart 传 resyncAction="uninstall" 解锁卸载后，旧 stdio-bridge 立即收到 410 + X-Mcp-Bridge-Revoked: 1
    const uninstallRestart = await fetch(`${srv.url}/api/clients/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: srv.url },
      body: JSON.stringify({
        harness: "codex",
        confirmed: true,
        resyncConfig: true,
        resyncAction: "uninstall",
        relaunch: false,
      }),
    });
    assert.equal(uninstallRestart.status, 200);
    const uninstallBody = (await uninstallRestart.json()) as ClientRestartResult;
    assert.equal(uninstallBody.ok, true);
    assert.equal(
      uninstallBody.clients.codex.configured,
      false,
      "resyncAction=uninstall 必须执行卸载而非反向重装配置",
    );

    const zombieBridgeResp = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Mcp-Transport": "stdio-bridge",
        "X-Mcp-Client": "codex",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "tools/list", params: {} }),
    });
    assert.equal(zombieBridgeResp.status, 410);
    assert.equal(zombieBridgeResp.headers.get("x-mcp-bridge-revoked"), "1");
  } finally {
    clearProcessSnapshotCache(failingDriver);
    await srv.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("v2.0 CLI 任务全生命周期可控性：新建双阶段流转、后台进程树主动终止、进度文案保真与完成自动回传通知", async () => {
  const fx = createIsolatedV2Fixture("roamer-v2-task-control-");

  // 1. 进度文案保真：后台 CLI 正在运行时严禁输出矛盾的「当前空闲」
  const runningSummary = formatTargetProgressSummary(
    {
      activityState: "idle",
      turnCount: 1,
      toolCallCount: 42,
      updatedAt: "2026-12-26T10:30:00.000Z",
    },
    { forceRunning: true },
  );
  assert.doesNotMatch(runningSummary, /当前空闲/);
  assert.match(runningSummary, /后台 CLI 执行中/);

  // 2. 新建会话双阶段状态 + CliSupervisor.abort 终止真实子进程 + 取消运行中任务结算为 cancelled
  const slowCreateScript = path.join(fx.root, "slow-create-cli.mjs");
  const emittedConvId = "01a2f000-1111-4222-8333-444455556666";
  fs.writeFileSync(
    slowCreateScript,
    [
      `process.stdout.write(JSON.stringify({ type: "thread.started", thread_id: "${emittedConvId}" }) + "\\n");`,
      `setTimeout(() => { process.stdout.write("done\\n"); process.exit(0); }, 30000);`,
    ].join("\n"),
    "utf8",
  );

  const supervisor = new CliSupervisor(async (_item, options) => {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, [slowCreateScript], {
        cwd: fx.root,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      child.stdout?.on("data", (buf: Buffer) => {
        const text = buf.toString("utf8");
        const match = text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
        if (match) options?.onConversationId?.(match[0]);
      });
      const onUserAbort = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        reject(new TaskCancelledByUserError());
      };
      if (options?.userAbortSignal?.aborted) {
        onUserAbort();
        return;
      }
      options?.userAbortSignal?.addEventListener("abort", onUserAbort, { once: true });
      child.once("close", (code) => {
        options?.userAbortSignal?.removeEventListener("abort", onUserAbort);
        if (options?.userAbortSignal?.aborted) return;
        if (code === 0) resolve();
        else reject(new Error(`exit ${code}`));
      });
    });
  });

  const mailbox = new ContextMailbox(fx.dataDir, fx.registry.pluginHost);
  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex", "antigravity"],
  });

  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    registry: fx.registry,
    mailbox,
    mcpConfigStore: mcpStore,
    autoSyncClients: false,
  });

  try {
    const started = await mailbox.enqueueAndStartCreate(
      {
        targetSource: "codex",
        targetCwd: fx.root,
        targetTitle: "慢速新建测试任务",
        content: "请执行长耗时审计",
      },
      "mcp",
      (mail, onConversationId) => supervisor.run(mail, { host: fx.registry.pluginHost, onConversationId }),
      4_000,
    );
    assert.equal(started.conversationId, emittedConvId);
    assert.equal(
      started.item.executionPhase,
      "running_turn",
      "拿到新建会话 ID 后必须立刻脱离 creating_session 进入 running_turn，消除持续半小时『新建中』假象",
    );
    assert.equal(supervisor.isRunning(started.item.id), true);

    // 验证 /api/mailbox 返回的 running 项携带 executionPhase="running_turn"
    const viewDuringRun = (await (
      await fetch(`${srv.url}/api/mailbox`)
    ).json()) as MailboxView;
    const viewItem = viewDuringRun.items.find((i) => i.id === started.item.id);
    assert.ok(viewItem);
    assert.equal(viewItem.executionPhase, "running_turn");

    // 主动终止运行中的子进程树并结算为 cancelled（而非 needs_review 中断态）
    const abortStart = Date.now();
    const cancelledMail = await mailbox.cancel(started.item.id, (id) => supervisor.abort(id));
    await mailbox.drainExecutions();
    assert.ok(Date.now() - abortStart < 4_000, "终止后台 CLI 子进程树应在数秒内迅速返回");
    assert.equal(cancelledMail.status, "cancelled");
    const afterDrain = (await mailbox.list()).find((m) => m.id === started.item.id);
    assert.ok(afterDrain);
    assert.equal(afterDrain.status, "cancelled");
    assert.equal(afterDrain.interruptedAt, undefined);

    // 3. 验证 MCP 工具 roamer_task (action="cancel") 可正常取消任务
    const queuedForMcpCancel = await mailbox.enqueue(
      {
        targetSource: "codex",
        targetConversationId: emittedConvId,
        deliveryMode: "next_prompt",
        content: "待通过 MCP 取消的任务",
      },
      "mcp",
    );
    const initRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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
    const sid = initRes.headers.get("mcp-session-id") ?? "";
    const cancelToolRes = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "roamer_task",
          arguments: { action: "cancel", taskId: queuedForMcpCancel.id },
        },
      }),
    });
    assert.equal(cancelToolRes.status, 200);
    const cancelToolJson = (await cancelToolRes.json()) as {
      result?: { content: Array<{ text: string }> };
    };
    const cancelResult = JSON.parse(cancelToolJson.result?.content[0]?.text ?? "{}") as {
      ok: boolean;
      status: string;
    };
    assert.equal(cancelResult.ok, true);
    assert.equal(cancelResult.status, "cancelled");

    // 4. 验证同一事务写入的定向回执：后台 CLI 任务带 replyTo* 完成且未手动回信时，自动唤醒待命发起方
    const callerConvId = "220bc917-3d2e-4294-8b60-e26a5b0511e0";
    const waitPromise = mailbox.waitForClaim(
      {
        targetSource: "antigravity",
        targetConversationId: callerConvId,
      },
      { timeoutMs: 4_000, pollMs: 50 },
    );

    const fastTask = await mailbox.enqueue(
      {
        targetSource: "codex",
        targetConversationId: emittedConvId,
        targetTitle: "无头审计子任务",
        replyToSource: "antigravity",
        replyToConversationId: callerConvId,
        content: "快速执行完退出，不手动调 MCP 回信",
      },
      "mcp",
    );
    await mailbox.resume(fastTask.id, async () => {});

    const woken = await waitPromise;
    assert.equal(woken.timedOut, false, "后台任务完成后应由宿主自动投递完成回执并唤醒原地待命发起方");
    assert.ok(woken.item);
    assert.equal(woken.item.receiptForTaskId, fastTask.id);
    assert.match(woken.item.content, /后台进程已结束/);
    assert.equal(woken.item.references, undefined);
  } finally {
    await supervisor.shutdown();
    await srv.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});
