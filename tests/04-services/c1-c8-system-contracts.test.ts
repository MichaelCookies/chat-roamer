import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { CliSupervisor } from "../../core/cli-supervisor";
import { isPidAlive } from "../../core/mailbox-runs";
import { builtinHost } from "../../core/plugin-host";
import { createArchiveHttpServerWithContext, startArchiveServerAsync } from "../../server/index";
import { LocalMetaStore } from "../../server/meta-store";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { ContextMailbox } from "../../server/services/context-mailbox";
import { McpConfigStore } from "../../server/services/mcp-config";
import { isScratchWorkspacePath, SCRATCH_WORKSPACE_DIRNAME } from "../../shared/scratch-workspace";
import type {
  ActiveTaskProbe,
  ClientConnectionsResponse,
  CollabTaskView,
  McpStatusResponse,
} from "../../shared/types";

function makeIsolatedEnv(t: TestContext, prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const homeDir = path.join(root, "home");
  const dataDir = path.join(root, "data");
  const clientDistDir = path.join(root, "client-dist");
  const sourcesRoot = path.join(root, "sources");
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(clientDistDir, { recursive: true });
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<!doctype html><title>test</title>");

  const collabIds = builtinHost.collaborators().map((p) => p.id);
  const allPluginIds = BUILTIN_SOURCE_PLUGINS.map((p) => p.id);
  const sourceConfigEntries: Record<string, { enabled: boolean; rootDir: string }> = {};
  for (const id of allPluginIds) {
    const dir = path.join(sourcesRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    sourceConfigEntries[id] = { enabled: true, rootDir: dir };
  }
  fs.writeFileSync(
    path.join(dataDir, "sources.json"),
    JSON.stringify({ version: 1, sources: sourceConfigEntries }, null, 2),
  );

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    configStore: new SourceConfigStore(path.join(dataDir, "sources.json")),
    metaStore: new LocalMetaStore(path.join(dataDir, "meta.json")),
    env: {
      HOME: homeDir,
      USERPROFILE: homeDir,
      APPDATA: path.join(homeDir, "AppData", "Roaming"),
      LOCALAPPDATA: path.join(homeDir, "AppData", "Local"),
      ARCHIVE_DATA_DIR: dataDir,
    },
  });

  t.after(() => {
    registry.pluginHost.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  });

  return { root, homeDir, dataDir, clientDistDir, sourcesRoot, registry, collabIds };
}

function findFilesEndingWith(dir: string, suffix: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...findFilesEndingWith(abs, suffix));
    else if (entry.name.endsWith(suffix)) out.push(abs);
  }
  return out;
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5000,
  stepMs = 40,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  return Boolean(await predicate());
}

test("C1 契约：启动默认纯只读巡检绝不静默改写外部配置，显式连接时 .bak 备份统一隔离在 <dataDir>/backups/<client>/", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c1-");
  const targetClient = fx.collabIds[0]!;
  const manifest = fx.registry.pluginHost.manifest(targetClient)!;
  const mcpRel = manifest.configFiles!.mcp;
  const mcpCfgPath = path.join(fx.homeDir, ...mcpRel.split("/"));
  fs.mkdirSync(path.dirname(mcpCfgPath), { recursive: true });

  const initialRaw = mcpRel.endsWith(".toml")
    ? `[mcp_servers.chat-roamer]\nurl = "http://127.0.0.1:19999/mcp"\n`
    : JSON.stringify({ mcpServers: { "chat-roamer": { url: "http://127.0.0.1:19999/mcp" } } }, null, 2);
  fs.writeFileSync(mcpCfgPath, initialRaw, "utf8");
  const fixedPastTime = new Date(Date.now() - 60_000);
  fs.utimesSync(mcpCfgPath, fixedPastTime, fixedPastTime);
  const beforeStat = fs.statSync(mcpCfgPath);

  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({ enabled: true, exposedSources: [targetClient] });

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  // 给任何潜在后台启动逻辑留出窗口，确认零静默写盘
  await new Promise((r) => setTimeout(r, 120));
  const afterBootStat = fs.statSync(mcpCfgPath);
  assert.equal(fs.readFileSync(mcpCfgPath, "utf8"), initialRaw, "服务启动严禁静默篡改用户外部客户端配置文件");
  assert.equal(afterBootStat.mtimeMs, beforeStat.mtimeMs, "服务启动严禁触碰外部配置文件 mtime");

  const statusAfterBoot = (await (
    await fetch(`${srv.url}/api/clients/status`)
  ).json()) as ClientConnectionsResponse;
  assert.equal(statusAfterBoot.clients[targetClient].viewStatus, "drifted");
  assert.equal(statusAfterBoot.clients[targetClient].primaryAction, "repair_config");

  // 用户显式触发修复/连接 -> 允许写入，且 .bak 必须落在 <dataDir>/backups/<client>/ 而非用户家目录
  const connectRes = await fetch(`${srv.url}/api/clients/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({ harness: targetClient, action: "install" }),
  });
  assert.equal(connectRes.status, 200);

  assert.deepEqual(
    findFilesEndingWith(fx.homeDir, ".bak"),
    [],
    "用户家目录/配置目录旁严禁遗留任何 .bak 备份文件",
  );
  const isolatedBackups = findFilesEndingWith(
    path.join(fx.dataDir, "backups", targetClient),
    ".bak",
  );
  assert.ok(isolatedBackups.length >= 1, "备份文件必须统一存入 <dataDir>/backups/<client>/");
});

test("C2 契约：开启 allowInjection 默认放行全部跨助手工具（含新建、发消息、取消、改名），高级设置仅作手动减法", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c2-");
  const targetClient = fx.collabIds[0]!;
  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({
    enabled: true,
    exposedSources: [targetClient],
    allowInjection: true,
  });

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  const status = (await (await fetch(`${srv.url}/api/mcp/status`)).json()) as McpStatusResponse;
  const toolNames = new Set(status.effectiveTools.map((tool) => tool.name));
  assert.equal(
    toolNames.has("roamer_ask"),
    true,
    "开启允许跨助手发消息后，跨助手新建与追问工具必须默认放行，无需再去高级设置二次勾选",
  );
  assert.equal(toolNames.has("roamer_task"), true);
  assert.equal(toolNames.has("roamer_standby"), true);
  assert.equal(toolNames.has("roamer_rename"), true);
});

test("C3 契约：退出/重启活跃任务探测仅统计漫游机自身托管的 CLI 子进程、原地待命与未送达队列，不扫描外部独立窗口文件", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c3-");
  const codexId = fx.collabIds.find((id) => fx.registry.capabilities(id).supportsArchivedScope) ?? fx.collabIds[0]!;
  const sessDir = path.join(fx.sourcesRoot, codexId, "sessions", "2026", "12", "26");
  fs.mkdirSync(sessDir, { recursive: true });
  const extConvId = "99999999-2222-4333-8444-555555555555";
  const nowIso = new Date().toISOString();
  fs.writeFileSync(
    path.join(sessDir, `rollout-2026-12-26T22-00-00-${extConvId}.jsonl`),
    [
      JSON.stringify({ timestamp: nowIso, type: "session_meta", payload: { id: extConvId, cwd: fx.root } }),
      JSON.stringify({
        timestamp: nowIso,
        type: "response_item",
        payload: { type: "function_call", call_id: "c1", name: "shell", arguments: "{}" },
      }),
    ].join("\n") + "\n",
    "utf8",
  );

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  const idleProbe = (await (
    await fetch(`${srv.url}/api/system/active-tasks`)
  ).json()) as ActiveTaskProbe;
  assert.equal(
    idleProbe.busy,
    false,
    "外部独立打开的客户端正在写聊天文件时，漫游机自身无托管任务不得阻拦退出",
  );
  assert.equal(idleProbe.runningConversations.length, 0);

  // 开启漫游机原地待命长轮询 -> 属于漫游机托管活跃会话，关闭会中断连接，此时必须标记 busy=true
  const abortCtrl = new AbortController();
  const mailbox = new ContextMailbox(fx.dataDir, fx.registry.pluginHost);
  // 通过服务端内部同实例待命：直接向 /mcp 发起或使用同一服务实例验证待命/队列拦截
  const enqueueRes = await fetch(`${srv.url}/api/mailbox/enqueue`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({
      targetSource: codexId,
      targetConversationId: extConvId,
      content: "待发送队列任务",
      deliveryMode: "next_prompt",
    }),
  });
  assert.equal(enqueueRes.status, 200);
  const queuedTask = (await enqueueRes.json()) as { id: string };

  const busyProbe = (await (
    await fetch(`${srv.url}/api/system/active-tasks`)
  ).json()) as ActiveTaskProbe;
  assert.equal(busyProbe.busy, true);
  assert.equal(busyProbe.pendingQueueCount, 1);

  await fetch(`${srv.url}/api/mailbox/cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({ id: queuedTask.id }),
  });
  abortCtrl.abort();
  void mailbox;

  const clearedProbe = (await (
    await fetch(`${srv.url}/api/system/active-tasks`)
  ).json()) as ActiveTaskProbe;
  assert.equal(clearedProbe.busy, false);
});

test("C4 契约：已完成/已取消历史记录定量保留最近 30 天内 100 条（废除 24h 静默删除），并支持一键清空终态历史而不伤及待发任务", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c4-");
  const targetClient = fx.collabIds[0]!;
  const now = Date.now();
  const DAY_MS = 24 * 3600_000;

  const seededItems: Array<Record<string, unknown>> = [];
  // 1 条超过 31 天的超期历史 -> 应自动淘汰
  seededItems.push({
    id: "hist-expired-35d",
    origin: "web",
    targetSource: targetClient,
    targetConversationId: "11111111-1111-4111-8111-111111111111",
    content: "35 天前旧记录",
    deliveryMode: "wake_on_stop",
    chainId: "c-old",
    hopCount: 0,
    maxHops: 3,
    createdAt: new Date(now - 35 * DAY_MS).toISOString(),
    completedAt: new Date(now - 35 * DAY_MS).toISOString(),
    expiresAt: new Date(now - 34 * DAY_MS).toISOString(),
    status: "delivered",
  });

  // 105 条在 2~15 天前完成的记录（注意其原 expiresAt 早已过去，验证不再被 24h 静默删掉，仅截断保留最新 100 条）
  for (let i = 0; i < 105; i++) {
    const ts = new Date(now - (2 * DAY_MS + i * 3600_000)).toISOString();
    seededItems.push({
      id: `hist-${String(i).padStart(3, "0")}`,
      origin: "web",
      targetSource: targetClient,
      targetConversationId: "11111111-1111-4111-8111-111111111111",
      content: `历史记录 #${i}`,
      deliveryMode: "wake_on_stop",
      chainId: `c-${i}`,
      hopCount: 0,
      maxHops: 3,
      createdAt: ts,
      completedAt: ts,
      expiresAt: new Date(now - DAY_MS).toISOString(),
      status: i % 2 === 0 ? "delivered" : "cancelled",
    });
  }

  // 2 条进行中/待发记录 -> 永不被历史淘汰或清空误伤
  for (let q = 1; q <= 2; q++) {
    seededItems.push({
      id: `active-q-${q}`,
      origin: "web",
      targetSource: targetClient,
      targetConversationId: "22222222-2222-4222-8222-222222222222",
      content: `待发任务 #${q}`,
      deliveryMode: "next_prompt",
      chainId: `cq-${q}`,
      hopCount: 0,
      maxHops: 3,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + DAY_MS).toISOString(),
      status: "queued",
    });
  }

  fs.writeFileSync(
    path.join(fx.dataDir, "mailbox.json"),
    JSON.stringify({ version: 1, items: seededItems }, null, 2),
    "utf8",
  );

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  const viewBefore = (await (await fetch(`${srv.url}/api/mailbox`)).json()) as {
    items: CollabTaskView[];
  };
  const finishedBefore = viewBefore.items.filter(
    (m) => m.status === "delivered" || m.status === "cancelled",
  );
  const activeBefore = viewBefore.items.filter((m) => m.status === "queued");
  assert.equal(activeBefore.length, 2);
  assert.equal(finishedBefore.length, 100, "最近 30 天内的终态记录应保留最新 100 条，不再 24h 蒸发");
  assert.equal(finishedBefore.some((m) => m.id === "hist-expired-35d"), false);
  assert.equal(finishedBefore.some((m) => m.id === "hist-000"), true);
  assert.equal(finishedBefore.some((m) => m.id === "hist-104"), false);

  const clearRes = await fetch(`${srv.url}/api/mailbox/clear-history`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({}),
  });
  assert.equal(clearRes.status, 200);
  const clearBody = (await clearRes.json()) as { removedCount: number; items: CollabTaskView[] };
  assert.equal(clearBody.removedCount, 100);
  assert.deepEqual(
    clearBody.items.map((m) => m.id).sort(),
    ["active-q-1", "active-q-2"],
    "清空历史记录只允许清理终态记录，待发/进行中任务必须 100% 保留",
  );
});

test("C5 契约：CLI 默认 30 分钟空闲 / 180 分钟总上限，支持持久化配置 0（不自动限时，真实静默子进程不被误杀）", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c5-");
  const mcpStore = new McpConfigStore(fx.dataDir);
  const defaults = mcpStore.getConfig() as unknown as Record<string, unknown>;
  assert.equal(defaults.cliIdleTimeoutMin, 30, "默认空闲超时应放宽至 30 分钟");
  assert.equal(defaults.cliHardTimeoutMin, 180, "默认总时长上限应放宽至 180 分钟（3 小时）");

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  const patchRes = await fetch(`${srv.url}/api/mcp/config`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({ cliIdleTimeoutMin: 0, cliHardTimeoutMin: 0 }),
  });
  assert.equal(patchRes.status, 200);
  const patchedCfg = mcpStore.getConfig() as unknown as Record<string, unknown>;
  assert.equal(patchedCfg.cliIdleTimeoutMin, 0);
  assert.equal(patchedCfg.cliHardTimeoutMin, 0);

  // 真实受控 Node 子进程：在 idleTimeoutMs=0, hardTimeoutMs=0（不自动限时）下静默运行 260ms 后正常退出，绝不被最小 100ms 钳制误杀
  const fakeBinDir = path.join(fx.root, "fake-bin");
  fs.mkdirSync(fakeBinDir, { recursive: true });
  const targetSource = fx.collabIds[0]!;
  const cliSpec = fx.registry.pluginHost.manifest(targetSource)!.cli!;
  const scriptJs = path.join(fakeBinDir, "silent-worker.js");
  fs.writeFileSync(
    scriptJs,
    `setTimeout(() => { console.log(JSON.stringify({ type: "result", session_id: "33333333-3333-4333-8333-333333333333" })); process.exit(0); }, 260);\n`,
    "utf8",
  );
  if (process.platform === "win32") {
    fs.writeFileSync(
      path.join(fakeBinDir, `${cliSpec.commandKey}.cmd`),
      `@echo off\r\n"%~dp0\\silent-worker.js" %*\r\n`,
      "utf8",
    );
  } else {
    const sh = path.join(fakeBinDir, cliSpec.commandKey);
    fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${scriptJs}" "$@"\n`, { mode: 0o755 });
  }

  const prevPath = process.env.PATH;
  process.env.PATH = `${fakeBinDir}${path.delimiter}${prevPath ?? ""}`;
  const sup = new CliSupervisor();
  try {
    const mailbox = new ContextMailbox(fx.dataDir, fx.registry.pluginHost);
    const item = await mailbox.enqueue(
      {
        targetSource,
        targetConversationId: "33333333-3333-4333-8333-333333333333",
        content: "测试不自动限时真实子进程",
        deliveryMode: "wake_on_stop",
      },
      "web",
    );
    await sup.run(item, {
      cwd: fx.root,
      host: fx.registry.pluginHost,
      idleTimeoutMs: 0,
      hardTimeoutMs: 0,
    });
  } finally {
    process.env.PATH = prevPath;
    await sup.shutdown();
  }
});

test("C6 契约：达到 maxHops 平滑转为 paused_hop_limit（零抛错丢单），支持主动探测对方状态与重置本轮立即触发", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c6-");
  const targetClient = fx.collabIds[0]!;
  const targetConvId = "44444444-4444-4444-8444-444444444444";

  let executedTaskIds: string[] = [];
  const ctx = createArchiveHttpServerWithContext({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    port: 0,
    serveStatic: false,
    cliRunner: async (mail) => {
      executedTaskIds.push(mail.id);
    },
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctx.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
  });

  // 1. hopCount >= maxHops 入队时不抛错，转为 status === "paused_hop_limit"
  const paused = await ctx.mcpGateway.mailbox.enqueue(
    {
      targetSource: targetClient,
      targetConversationId: targetConvId,
      content: "第 3 轮自动往返回复，不应被异常丢弃",
      deliveryMode: "wake_on_stop",
      hopCount: 3,
      maxHops: 3,
    },
    "mcp",
  );
  assert.equal(paused.status, "paused_hop_limit");

  const listBody = (await (await fetch(`${baseUrl}/api/mailbox`)).json()) as {
    items: CollabTaskView[];
  };
  const pausedView = listBody.items.find((m) => m.id === paused.id);
  assert.ok(pausedView);
  assert.equal(pausedView.status, "paused_hop_limit");
  assert.equal(pausedView.waitReasonCode, "hop_limit");

  // 2. 主动探测对方状态 API
  const probeRes = await fetch(`${baseUrl}/api/mailbox/probe-peer`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ id: paused.id }),
  });
  assert.equal(probeRes.status, 200);
  const probeData = (await probeRes.json()) as {
    managedCliRunning: boolean;
    targetActivityStatus: string;
    summaryText: string;
  };
  assert.equal(probeData.managedCliRunning, false);
  assert.equal(typeof probeData.targetActivityStatus, "string");
  assert.ok(probeData.summaryText.length > 0);

  // 3. 用户显式选择「重置本轮并立即触发」 -> hopCount 归零并立即执行送达
  const resetRes = await fetch(`${baseUrl}/api/mailbox/reset-hops`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ id: paused.id, triggerNow: true }),
  });
  assert.equal(resetRes.status, 200);
  await ctx.mcpGateway.mailbox.drainExecutions();

  assert.deepEqual(executedTaskIds, [paused.id]);
  const afterReset = (await ctx.mcpGateway.mailbox.list()).find((m) => m.id === paused.id);
  assert.ok(afterReset);
  assert.equal(afterReset.hopCount, 0);
  assert.equal(afterReset.status, "delivered");
});

test("C7 契约：mcp-bridge 父进程 ppid 看门狗自退 + <dataDir>/bridges/ 精准清僵尸桥接进程（绝不误杀无关进程，且移除 Antigravity 强杀配置）", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c7-");
  const agyManifest = fx.registry.pluginHost.manifest(
    fx.collabIds.find((id) => fx.registry.pluginHost.manifest(id)?.clientProcess?.reloadPolicy?.readySignal === "tools_list")!,
  )!;
  assert.notEqual(
    agyManifest.clientProcess?.reloadPolicy?.terminateMode,
    "immediate_force",
    "Antigravity manifest 必须移除粗暴的 immediate_force 宿主强杀策略",
  );
  assert.notEqual(
    agyManifest.clientProcess?.reloadPolicy?.sweepInstallDir,
    true,
    "Antigravity manifest 必须移除 sweepInstallDir 安装目录全扫策略",
  );

  const targetClient = fx.collabIds[0]!;
  const bridgeEntry = path.resolve(process.cwd(), "dist", "server", "mcp.mjs");
  assert.equal(fs.existsSync(bridgeEntry), true, "dist/server/mcp.mjs 构建产物应存在");

  // 1. 真实父进程拉起 mcp-bridge（保持独立挂起管道使父进程被强杀后测试 ppid 看门狗自退 + bridges 登记回收）
  const parentHolderScript = path.join(fx.root, "fake-ide-parent.mjs");
  fs.writeFileSync(
    parentHolderScript,
    `import { spawn } from "node:child_process";
import fs from "node:fs";
const child = spawn(process.execPath, [${JSON.stringify(bridgeEntry)}, ${JSON.stringify(`--client=${targetClient}`)}], {
  env: { ...process.env, ARCHIVE_DATA_DIR: ${JSON.stringify(fx.dataDir)}, ROAMER_BRIDGE_PPID_POLL_MS: "120" },
  stdio: ["pipe", "pipe", "pipe"],
});
fs.writeFileSync(${JSON.stringify(path.join(fx.root, "spawned-bridge.pid"))}, String(child.pid), "utf8");
setInterval(() => {}, 60_000);
`,
    "utf8",
  );

  const fakeParent = spawn(process.execPath, [parentHolderScript], {
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => {
    try { process.kill(fakeParent.pid!); } catch { /* already dead */ }
  });

  const pidFilePath = path.join(fx.root, "spawned-bridge.pid");
  const bridgesDir = path.join(fx.dataDir, "bridges");
  const registered = await waitForCondition(
    () =>
      fs.existsSync(pidFilePath) &&
      fs.existsSync(bridgesDir) &&
      fs.readdirSync(bridgesDir).some((name) => name.startsWith(`${targetClient}-`) && name.endsWith(".json")),
    5000,
  );
  assert.equal(registered, true, "mcp-bridge 启动后必须在 <dataDir>/bridges/ 下写入自身 PID 登记文件");
  const bridgePid = Number(fs.readFileSync(pidFilePath, "utf8").trim());
  assert.equal(isPidAlive(bridgePid), true);
  t.after(() => {
    try { process.kill(bridgePid); } catch { /* already dead */ }
  });

  // 强杀父进程 -> 验证桥接子进程通过 ppid 看门狗 / stdin EOF 自动退出
  process.kill(fakeParent.pid!);
  const bridgeExited = await waitForCondition(() => !isPidAlive(bridgePid), 4500);
  assert.equal(bridgeExited, true, "宿主父进程退出后，mcp-bridge 子进程必须在数秒内自动退出，不留僵尸");

  // 2. 精准回收测试：同时跑一个模拟残留的 mcp-bridge 子进程 + 一个完全无关的普通 node 进程，触发客户端断开/重连时只准杀 mcp-bridge
  const innocentNode = spawn(process.execPath, ["-e", "setInterval(() => {}, 60000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => {
    try { process.kill(innocentNode.pid!); } catch { /* cleanup */ }
  });

  const zombieBridge = spawn(
    process.execPath,
    [bridgeEntry, `--client=${targetClient}`],
    {
      env: {
        ...process.env,
        ARCHIVE_DATA_DIR: fx.dataDir,
        ROAMER_BRIDGE_PPID_POLL_MS: "60000",
      },
      stdio: ["pipe", "ignore", "ignore"],
      windowsHide: true,
    },
  );
  t.after(() => {
    try { process.kill(zombieBridge.pid!); } catch { /* cleanup */ }
  });

  const zombieRegFile = path.join(bridgesDir, `${targetClient}-${zombieBridge.pid}.json`);
  const zombieRegistered = await waitForCondition(() => fs.existsSync(zombieRegFile), 4000);
  assert.equal(zombieRegistered, true);

  // 伪造一个指向无关 node 进程的脏登记文件，验证回收器会核验真实命令行包含 mcp-bridge/mcp.mjs + --client，绝不盲杀 PID！
  fs.writeFileSync(
    path.join(bridgesDir, `${targetClient}-${innocentNode.pid}.json`),
    JSON.stringify({
      pid: innocentNode.pid,
      ppid: process.pid,
      client: targetClient,
      scriptPath: bridgeEntry,
      startedAt: new Date().toISOString(),
    }),
    "utf8",
  );

  const srv = await startArchiveServerAsync({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    port: 0,
    serveStatic: false,
  });
  t.after(async () => {
    await srv.shutdown();
  });

  await fetch(`${srv.url}/api/clients/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({ harness: targetClient, action: "install" }),
  });
  const disconnectRes = await fetch(`${srv.url}/api/clients/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: srv.url },
    body: JSON.stringify({ harness: targetClient, action: "uninstall" }),
  });
  assert.equal(disconnectRes.status, 200);

  const zombieKilled = await waitForCondition(() => !isPidAlive(zombieBridge.pid!), 4000);
  assert.equal(zombieKilled, true, "断开或重连客户端时应精准回收其残留的 mcp-bridge 子进程");
  assert.equal(
    isPidAlive(innocentNode.pid!),
    true,
    "即使存在同客户端脏 PID 文件，命令行非 mcp-bridge 的无关进程也绝对不得被误杀",
  );
});

test("C8 契约：无工程临时新建每次分配独立 <dataDir>/scratch-workspaces/<source>/<taskId> 子目录，且仅自动回收超 24h 的纯空目录", async (t) => {
  const fx = makeIsolatedEnv(t, "roamer-c8-");
  const targetClient = fx.collabIds.find((id) => fx.registry.capabilities(id).supportsScratchWorkspace)!;

  const sourceScratchBase = path.join(fx.dataDir, SCRATCH_WORKSPACE_DIRNAME, targetClient);
  const staleEmptyDir = path.join(sourceScratchBase, "old-empty-session");
  const staleNonEmptyDir = path.join(sourceScratchBase, "old-nonempty-session");
  fs.mkdirSync(staleEmptyDir, { recursive: true });
  fs.mkdirSync(staleNonEmptyDir, { recursive: true });
  fs.writeFileSync(path.join(staleNonEmptyDir, "draft.md"), "# 用户临时会话产物", "utf8");

  const twoDaysAgo = new Date(Date.now() - 48 * 3600_000);
  fs.utimesSync(staleEmptyDir, twoDaysAgo, twoDaysAgo);
  fs.utimesSync(staleNonEmptyDir, twoDaysAgo, twoDaysAgo);

  const observedCwds: string[] = [];
  let seq = 0;
  const ctx = createArchiveHttpServerWithContext({
    registry: fx.registry,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    clientDistDir: fx.clientDistDir,
    port: 0,
    serveStatic: false,
    cliCreateRunner: async (_mail, opts) => {
      seq += 1;
      observedCwds.push(opts.cwd ?? "");
      opts.onConversationId?.(`55555555-5555-4555-8555-55555555550${seq}`);
    },
  });
  await new Promise<void>((resolve) => ctx.server.listen(0, "127.0.0.1", () => resolve()));
  const addr = ctx.server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;
  t.after(async () => {
    await new Promise<void>((resolve) => ctx.server.close(() => resolve()));
    await ctx.shutdownSupervisors();
    await ctx.mcpGateway.mailbox.drainExecutions();
  });

  const res1 = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource: targetClient,
      workspaceMode: "scratch",
      content: "第一条无工程临时会话",
    }),
  });
  assert.equal(res1.status, 201);
  const body1 = (await res1.json()) as { item: { id: string } };

  const res2 = await fetch(`${baseUrl}/api/mailbox/create-conversation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({
      targetSource: targetClient,
      workspaceMode: "scratch",
      content: "第二条无工程临时会话",
    }),
  });
  assert.equal(res2.status, 201);
  const body2 = (await res2.json()) as { item: { id: string } };
  await ctx.mcpGateway.mailbox.drainExecutions();

  assert.equal(observedCwds.length, 2);
  assert.notEqual(observedCwds[0], observedCwds[1], "两次无工程临时新建必须分配物理隔离的不同子目录");
  assert.equal(
    path.resolve(observedCwds[0]),
    path.resolve(sourceScratchBase, body1.item.id),
    "Scratch 子目录须精确对应 <dataDir>/scratch-workspaces/<source>/<taskId>",
  );
  assert.equal(
    path.resolve(observedCwds[1]),
    path.resolve(sourceScratchBase, body2.item.id),
  );
  assert.equal(isScratchWorkspacePath(observedCwds[0]), true);
  assert.equal(fs.existsSync(staleEmptyDir), false, "超过 24 小时的纯空临时目录应被自动回收");
  assert.equal(
    fs.existsSync(path.join(staleNonEmptyDir, "draft.md")),
    true,
    "包含用户生成文件的临时目录严禁被自动清理删除",
  );
});
