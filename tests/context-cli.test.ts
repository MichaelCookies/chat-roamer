import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { validatePluginManifest } from "../core/plugin-manifest";
import { BUILTIN_SOURCE_PLUGINS } from "../server/providers/builtin";
import { SourcePluginRegistry } from "../server/providers/registry";
import { SourceConfigStore } from "../server/source-config";
import { LocalMetaStore } from "../server/meta-store";
import { McpConfigStore } from "../server/services/mcp-config";
import { McpGateway } from "../server/mcp/gateway";
import { createArchiveHttpServerWithContext } from "../server/index";
import { ContextMailbox, isPidAlive } from "../server/services/context-mailbox";
import {
  buildCliLaunchArgs,
  collectPathEnv,
  formatCliExitError,
  resolveCliCommand,
  resolveMailWorkspaceCwd,
} from "../server/services/context-cli";

function createTempDir(t: TestContext, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("collectPathEnv 与 resolveCliCommand 兼容 Windows Path 大小写及桌面端/用户内置入口探测", (t) => {
  const tmpDir = createTempDir(t, "archive-cli-test-");
  const pathBin = path.join(tmpDir, "path-bin");
  const progFiles = path.join(tmpDir, "ProgramFiles");
  const localAppData = path.join(tmpDir, "LocalAppData");
  const appData = path.join(tmpDir, "AppDataRoaming");
  const userHome = path.join(tmpDir, "UserHome");

  const codexOldExe = path.join(
    progFiles,
    "WindowsApps",
    "OpenAI.Codex_26.1200.100.0_x64__test",
    "app",
    "resources",
    "codex.exe",
  );
  const codexNewExe = path.join(
    progFiles,
    "WindowsApps",
    "OpenAI.Codex_26.1209.5187.0_x64__test",
    "app",
    "resources",
    "codex.exe",
  );
  const agyExe = path.join(localAppData, "agy", "bin", "agy.exe");
  const claudeExe = path.join(userHome, ".local", "bin", "claude.exe");
  const pathClaudeExe = path.join(pathBin, "claude.exe");

  for (const file of [codexOldExe, codexNewExe, agyExe, claudeExe, pathClaudeExe]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "stub", "utf-8");
  }

  assert.equal(collectPathEnv({ Path: pathBin }), pathBin);

  const foundFromPath = resolveCliCommand("claude", {
    env: { Path: pathBin },
    platform: "win32",
    userHome,
  });
  assert.equal(foundFromPath?.command, pathClaudeExe);

  const emptyEnv = {
    PATH: "",
    ProgramFiles: progFiles,
    LOCALAPPDATA: localAppData,
    APPDATA: appData,
  };

  const codexFound = resolveCliCommand("codex", {
    env: emptyEnv,
    platform: "win32",
    userHome,
  });
  assert.equal(codexFound?.command, codexNewExe);

  const agyFound = resolveCliCommand("antigravity", {
    env: emptyEnv,
    platform: "win32",
    userHome,
  });
  assert.equal(agyFound?.command, agyExe);

  const claudeFound = resolveCliCommand("claude", {
    env: emptyEnv,
    platform: "win32",
    userHome,
  });
  assert.equal(claudeFound?.command, claudeExe);
});

test("resolveCliCommand 在 Windows 下将 npm .cmd 垫片直接解包为原生 codex.exe（覆盖嵌套与提升布局、安全回退与清单负向拦截）", (t) => {
  const tmpDir = createTempDir(t, "archive-npm-native-");

  // 1. 嵌套 optionalDependency 布局（与真实全局 npm 安装一致）
  const nestedNpmDir = path.join(tmpDir, "npm-nested");
  const nestedCodexPkg = path.join(nestedNpmDir, "node_modules", "@openai", "codex");
  const nestedJsEntry = path.join(nestedCodexPkg, "bin", "codex.js");
  const nestedVendorRoot = path.join(nestedCodexPkg, "node_modules", "@openai", "codex-win32-x64");
  const nestedExe = path.join(nestedVendorRoot, "vendor", "x86_64-pc-windows-msvc", "bin", "codex.exe");
  const nestedPathDir = path.join(nestedVendorRoot, "vendor", "x86_64-pc-windows-msvc", "path");
  fs.mkdirSync(path.dirname(nestedJsEntry), { recursive: true });
  fs.mkdirSync(path.dirname(nestedExe), { recursive: true });
  fs.mkdirSync(nestedPathDir, { recursive: true });
  fs.writeFileSync(path.join(nestedCodexPkg, "package.json"), '{"name":"@openai/codex"}', "utf8");
  fs.writeFileSync(nestedJsEntry, "// shim\n", "utf8");
  fs.writeFileSync(nestedExe, "stub-exe", "utf8");
  fs.writeFileSync(
    path.join(nestedNpmDir, "codex.cmd"),
    '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    "utf8",
  );

  const nestedResolved = resolveCliCommand("codex", {
    env: { Path: nestedNpmDir, SYSTEMROOT: "C:\\Windows" },
    platform: "win32",
    arch: "x64",
    userHome: path.join(tmpDir, "home"),
  });
  assert.ok(nestedResolved);
  assert.equal(nestedResolved.command, nestedExe);
  assert.deepEqual(nestedResolved.prefixArgs, []);
  assert.equal(nestedResolved.env?.CODEX_MANAGED_BY_NPM, "1");
  assert.equal(nestedResolved.env?.ELECTRON_RUN_AS_NODE, undefined);
  const pathKeys = Object.keys(nestedResolved.env ?? {}).filter((k) => /^path$/i.test(k));
  assert.deepEqual(pathKeys, ["Path"]);
  assert.equal(
    nestedResolved.env?.Path,
    `${nestedPathDir}${path.delimiter}${nestedNpmDir}`,
  );

  // 2. 提升式平铺 node_modules 布局 + arm64 架构
  const hoistedNpmDir = path.join(tmpDir, "npm-hoisted");
  const hoistedCodexPkg = path.join(hoistedNpmDir, "node_modules", "@openai", "codex");
  const hoistedJsEntry = path.join(hoistedCodexPkg, "bin", "codex.js");
  const hoistedExe = path.join(
    hoistedNpmDir,
    "node_modules",
    "@openai",
    "codex-win32-arm64",
    "vendor",
    "aarch64-pc-windows-msvc",
    "bin",
    "codex.exe",
  );
  fs.mkdirSync(path.dirname(hoistedJsEntry), { recursive: true });
  fs.mkdirSync(path.dirname(hoistedExe), { recursive: true });
  fs.writeFileSync(path.join(hoistedCodexPkg, "package.json"), '{"name":"@openai/codex"}', "utf8");
  fs.writeFileSync(hoistedJsEntry, "// shim\n", "utf8");
  fs.writeFileSync(hoistedExe, "stub-arm64-exe", "utf8");
  fs.writeFileSync(
    path.join(hoistedNpmDir, "codex.cmd"),
    '@ECHO off\r\n"%_prog%" "%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    "utf8",
  );

  const hoistedResolved = resolveCliCommand("codex", {
    env: { PATH: hoistedNpmDir },
    platform: "win32",
    arch: "arm64",
    userHome: path.join(tmpDir, "home"),
  });
  assert.ok(hoistedResolved);
  assert.equal(hoistedResolved.command, hoistedExe);
  assert.deepEqual(hoistedResolved.prefixArgs, []);
  assert.equal(hoistedResolved.env?.CODEX_MANAGED_BY_NPM, "1");

  // 3. 缺失原生二进制时平滑回退到 JS 包装脚本
  const fallbackResolved = resolveCliCommand("codex", {
    env: { PATH: hoistedNpmDir },
    platform: "win32",
    arch: "x64",
    userHome: path.join(tmpDir, "home"),
  });
  assert.ok(fallbackResolved);
  assert.equal(fallbackResolved.command, process.execPath);
  assert.deepEqual(fallbackResolved.prefixArgs, [hoistedJsEntry]);

  // 4. 负向清单校验：路径穿越、非 .exe 后缀、非法包名与高危环境变量均必须拦截
  const baseManifest = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "plugins", "codex", "manifest.json"), "utf8"),
  );
  assert.doesNotThrow(() => validatePluginManifest(baseManifest));

  for (const brokenNative of [
    { binaryByArch: { x64: "../escape/codex.exe" } },
    { binaryByArch: { x64: "vendor/bin/codex.cmd" } },
    { archPackages: { x64: "@openai/../evil" }, binaryByArch: { x64: "bin/codex.exe" } },
    { binaryByArch: { x64: "bin/codex.exe" }, env: { NODE_OPTIONS: "--require=evil" } },
    { binaryByArch: { x64: "bin/codex.exe" }, env: { PATH: "C:\\evil" } },
  ]) {
    const mutated = structuredClone(baseManifest);
    mutated.cli.windowsNpmNative = brokenNative;
    assert.throws(
      () => validatePluginManifest(mutated),
      /插件清单字段无效/,
      `应拒绝非法 windowsNpmNative 配置: ${JSON.stringify(brokenNative)}`,
    );
  }
});

test("ContextMailbox 执行租约、同会话互斥、陈旧回调防护与已确认死亡进程恢复提醒", async (t) => {
  const dir = createTempDir(t, "archive-recover-");
  const mailbox = new ContextMailbox(dir);
  const convId = "01a26daa-c495-7c61-9ac2-d790ad8c089c";
  const itemA = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "任务 A",
    },
    "mcp",
  );
  const itemB = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "任务 B",
    },
    "web",
  );

  let holdResolve!: () => void;
  const heldPromise = new Promise<void>((resolve) => {
    holdResolve = resolve;
  });
  const runningItem = await mailbox.startResume(itemA.id, () => heldPromise);
  assert.equal(runningItem.status, "running");
  assert.ok(runningItem.attemptId);
  assert.equal(runningItem.ownerPid, process.pid);

  // 同会话互斥：itemA 仍在跑时不允许并发启动 itemB
  await assert.rejects(
    mailbox.startResume(itemB.id, async () => undefined),
    /正在后台运行/,
  );

  // 存活进程（当前 PID）运行中的任务，第二个实例启动恢复不得抢跑重置
  const freshMailbox = new ContextMailbox(dir);
  const skippedLive = await freshMailbox.recoverStaleRunning();
  assert.equal(skippedLive, 0);
  const afterSkip = (await freshMailbox.list()).find((m) => m.id === itemA.id);
  assert.equal(afterSkip?.status, "running");

  // 模拟执行进程崩溃（ownerPid 为已退出进程），应恢复为 queued 并写入中断提示
  let deadPid = 2147483000;
  while (isPidAlive(deadPid)) deadPid--;
  const mailboxPath = path.join(dir, "mailbox.json");
  const diskData = JSON.parse(fs.readFileSync(mailboxPath, "utf-8")) as {
    version: 1;
    items: Array<Record<string, unknown>>;
  };
  const diskA = diskData.items.find((m) => m.id === itemA.id)!;
  diskA.ownerPid = deadPid;
  fs.writeFileSync(mailboxPath, JSON.stringify(diskData), "utf-8");

  const recovered = await freshMailbox.recoverStaleRunning();
  assert.equal(recovered, 1);

  const listed = await freshMailbox.list();
  const afterA = listed.find((m) => m.id === itemA.id);
  const afterB = listed.find((m) => m.id === itemB.id);
  assert.equal(afterA?.status, "needs_review");
  assert.ok(afterA?.interruptedAt);
  assert.match(afterA?.interruptedReason || "", /上次运行被中断/);
  assert.equal(afterA?.attemptId, undefined);
  assert.equal(afterB?.status, "queued");

  // needs_review 条目不会被自动认领，未显式确认 retryReview 也不允许直接重跑或同会话新建抢跑
  await freshMailbox.cancel(itemB.id);
  assert.equal(
    await freshMailbox.claim({ targetSource: "codex", targetConversationId: convId }, "mcp"),
    null,
  );
  assert.equal(
    await freshMailbox.claim({ targetSource: "codex", targetConversationId: convId }, "user_prompt_submit"),
    null,
  );
  await assert.rejects(
    freshMailbox.startResume(itemA.id, async () => undefined),
    /上次运行被中断/,
  );
  await assert.rejects(
    freshMailbox.enqueueAndStartRun(
      {
        targetSource: "codex",
        targetConversationId: convId,
        content: "未处理中断前的新任务",
      },
      "web",
      async () => undefined,
    ),
    /上次运行被中断/,
  );

  // 显式 allowReviewRetry 重新运行 itemA 后，旧批次延迟完成不得把新批次状态改写成 delivered
  let holdNewResolve!: () => void;
  const newRun = await freshMailbox.startResume(
    itemA.id,
    () => new Promise<void>((resolve) => { holdNewResolve = resolve; }),
    { allowReviewRetry: true },
  );
  assert.notEqual(newRun.attemptId, runningItem.attemptId);

  holdResolve();
  await new Promise((r) => setTimeout(r, 30));
  const duringNew = (await freshMailbox.list()).find((m) => m.id === itemA.id);
  assert.equal(duringNew?.status, "running");
  assert.equal(duringNew?.attemptId, newRun.attemptId);

  holdNewResolve();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal((await freshMailbox.list()).find((m) => m.id === itemA.id)?.status, "delivered");
});

test("McpConfigStore allowAutoWake 默认关闭并支持持久化，McpGateway 按开关执行空闲自动唤醒与 hop 上限拦截", async (t) => {
  const dir = createTempDir(t, "archive-autowake-");
  const codexHome = path.join(dir, "codex");
  const cfgPath = path.join(dir, "mcp.json");
  const store = new McpConfigStore(cfgPath);
  assert.equal(store.getConfig().allowAutoWake, false);

  const enabledCfg = await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
  });
  assert.equal(enabledCfg.allowAutoWake, true);
  assert.equal(new McpConfigStore(cfgPath).getConfig().allowAutoWake, true);

  const idleConvId = "01a26daa-c495-7c61-9ac2-d790ad8c089c";
  const missingConvId = "01a26daa-c495-7c61-9ac2-d790ad8c0000";
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(rolloutDir, { recursive: true });
  fs.writeFileSync(
    path.join(rolloutDir, `rollout-2026-12-14T00-00-00-${idleConvId}.jsonl`),
    [
      JSON.stringify({ timestamp: "2026-12-14T00:00:00Z", type: "session_meta", payload: { id: idleConvId, cwd: dir } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "hi" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:02Z", type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", content: [{ type: "text", text: "done" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:03Z", type: "event_msg", payload: { type: "task_complete" } }),
    ].join("\n"),
    "utf-8",
  );

  const mailbox = new ContextMailbox(dir);
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const wokeIds: string[] = [];
  let releaseWake!: () => void;
  const wakeDone = new Promise<void>((resolve) => {
    releaseWake = resolve;
  });

  const gateway = new McpGateway({
    mailbox,
    registry,
    configStore: store,
    canWakeSource: (s) => s === "codex",
    wakeRunner: async (mail) => {
      wokeIds.push(mail.id);
      await wakeDone;
    },
  });

  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    mcpGateway: gateway,
    serveStatic: false,
    dataDir: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    return json.result;
  }

  // 1. allowAutoWake = false 时仅入队
  await store.updateConfig({ allowAutoWake: false });
  const queuedRes = await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: "01a26daa-c495-7c61-9ac2-d790ad8c089c",
    content: "仅排队消息",
  });
  const queuedData = JSON.parse(queuedRes.content[0].text) as {
    id: string;
    status: string;
    autoWoke: boolean;
  };
  assert.equal(queuedData.status, "queued");
  assert.equal(queuedData.autoWoke, false);
  assert.equal(wokeIds.length, 0);

  // 2. 活动探测未知（会话不存在）时绝不能误判为空闲并唤醒
  await store.updateConfig({ allowAutoWake: true });
  const unknownRes = await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: missingConvId,
    content: "未知状态禁止唤醒",
  });
  const unknownData = JSON.parse(unknownRes.content[0].text) as {
    status: string;
    autoWoke: boolean;
  };
  assert.equal(unknownData.status, "queued");
  assert.equal(unknownData.autoWoke, false);
  assert.equal(wokeIds.length, 0);

  // 3. 明确空闲会话在 allowAutoWake = true 时直接后台唤醒返回 running，结束后转为 delivered
  const wokeRes = await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: idleConvId,
    content: "自动唤醒消息",
    maxHops: 3,
  });
  const wokeData = JSON.parse(wokeRes.content[0].text) as {
    id: string;
    status: string;
    autoWoke: boolean;
  };
  assert.equal(wokeData.status, "running");
  assert.equal(wokeData.autoWoke, true);
  assert.deepEqual(wokeIds, [wokeData.id]);

  releaseWake();
  await new Promise((r) => setTimeout(r, 40));
  const afterWake = (await mailbox.list()).find((m) => m.id === wokeData.id);
  assert.equal(afterWake?.status, "delivered");

  // 4. C6 防回归：达到 maxHops 的 run_now 请求不抛错丢消息，而是平滑暂存为 paused_hop_limit
  const maxHopRes = await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: idleConvId,
    deliveryMode: "run_now",
    hopCount: 3,
    maxHops: 3,
    content: "超限消息",
  });
  assert.equal(Boolean(maxHopRes.isError), false);
  const maxHopData = JSON.parse(maxHopRes.content[0].text) as {
    id: string;
    status: string;
    autoWoke: boolean;
    wakeSkippedReason?: string;
  };
  assert.equal(maxHopData.status, "paused_hop_limit");
  assert.equal(maxHopData.autoWoke, false);
  assert.equal(maxHopData.wakeSkippedReason, "hop_limit_reached");
  await mailbox.cancel(maxHopData.id);

  // 5. archive_wait_for_context 超时与实时入队唤醒（先清理步骤 1 仅排队条目）
  await mailbox.cancel(queuedData.id);
  const waitTimeoutRes = await callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: idleConvId,
    timeoutSec: 0.08,
  });
  const waitTimeoutData = JSON.parse(waitTimeoutRes.content[0].text) as {
    item: unknown;
    timedOut: boolean;
  };
  assert.equal(waitTimeoutData.item, null);
  assert.equal(waitTimeoutData.timedOut, true);

  await store.updateConfig({ allowAutoWake: false });
  const pendingWaitPromise = callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: idleConvId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));
  await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: idleConvId,
    content: "原地等信测试正文",
  });
  const arrivedRes = await pendingWaitPromise;
  const arrivedData = JSON.parse(arrivedRes.content[0].text) as {
    item: { content: string } | null;
    formattedText?: string;
    timedOut: boolean;
  };
  assert.equal(arrivedData.timedOut, false);
  assert.equal(arrivedData.item?.content, "原地等信测试正文");
  assert.match(arrivedData.formattedText || "", /原地等信测试正文/);
});

test("buildCliLaunchArgs 与 formatCliExitError 为 Codex 传 --skip-git-repo-check 与 stdin 并摘要 stderr", async (t) => {
  const codexCmd = await buildCliLaunchArgs("codex", "01a26daa-c495-7c61-9ac2-d790ad8c089c", "第一行\n第二行");
  assert.deepEqual(codexCmd.args, [
    "exec",
    "resume",
    "--skip-git-repo-check",
    "01a26daa-c495-7c61-9ac2-d790ad8c089c",
    "-",
  ]);
  assert.equal(codexCmd.stdinText, "第一行\n第二行");

  const claudeCmd = await buildCliLaunchArgs("claude", "sess-1", "hi");
  assert.deepEqual(claudeCmd.args, ["--resume", "sess-1", "-p"]);
  assert.equal(claudeCmd.stdinText, "hi");

  const agyCmd = await buildCliLaunchArgs("antigravity", "conv-1", "hi");
  assert.deepEqual(agyCmd.args, ["--conversation", "conv-1", "-p"]);
  assert.equal(agyCmd.stdinText, "hi");

  assert.equal(
    formatCliExitError(1, "warn line\nError: thread/resume failed\n"),
    "本地助手续跑失败（退出码 1）：Error: thread/resume failed",
  );
  assert.equal(
    formatCliExitError(
      1,
      "Error: thread/resume: thread/resume failed: thread 01a26daa already has an active writer (code -32600)",
    ),
    "本地助手续跑失败（退出码 1）：当前会话正在 Codex 窗口中打开，无法同时从后台接管。可直接切回 Codex 窗口发任意消息自动带入，或先关闭 Codex 窗口后再点「立即运行」",
  );
  assert.equal(
    formatCliExitError(
      1,
      "error: failed to send message: not_found: trajectory not found: 875fe95d: not found",
    ),
    "本地助手续跑失败（退出码 1）：该会话属于 Antigravity IDE 对话，无法由命令行直接接管。切回 Antigravity 窗口发任意消息（或复制收件口令）即可自动带入",
  );
  assert.equal(
    formatCliExitError(1, "   \n"),
    "本地助手续跑失败（退出码 1）",
  );

  const dir = createTempDir(t, "archive-cwd-test-");
  const codexRoot = path.join(dir, "codex");
  const workspaceDir = path.join(dir, "workspace");
  const sessionDir = path.join(codexRoot, "sessions", "2026", "12", "14");
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });
  const threadId = "01a26daa-c495-7c61-9ac2-d790ad8c9999";
  fs.writeFileSync(
    path.join(sessionDir, `rollout-2026-12-14T00-00-00-${threadId}.jsonl`),
    [
      JSON.stringify({
        timestamp: "2026-12-14T00:00:00.000Z",
        type: "session_meta",
        payload: { id: threadId, cwd: workspaceDir, timestamp: "2026-12-14T00:00:00.000Z" },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T00:00:01.000Z",
        type: "event_msg",
        payload: { type: "user_message", message: "hello" },
      }),
    ].join("\n"),
    "utf-8",
  );

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexRoot, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir);
  const mail = await mailbox.enqueue(
    { targetSource: "codex", targetConversationId: threadId, content: "ping" },
    "web",
  );
  const resolvedCwd = await resolveMailWorkspaceCwd(registry, mail);
  assert.equal(resolvedCwd, workspaceDir);
});

test("自动协作待命：实时追踪等待与宽限期、MCP 双方状态感知、共用链结对与 stop-standby 立即中止", async (t) => {
  const dir = createTempDir(t, "archive-standby-collab-");
  const codexRoot = path.join(dir, "codex");
  const workspaceDir = path.join(dir, "workspace");
  const sessionDir = path.join(codexRoot, "sessions", "2026", "12", "14");
  fs.mkdirSync(sessionDir, { recursive: true });
  fs.mkdirSync(workspaceDir, { recursive: true });

  const standbyId = "01a26daa-c495-7c61-9ac2-d790ad8c1234";
  const masterId = "01a26daa-c495-7c61-9ac2-d790ad8c5678";

  for (const id of [standbyId, masterId]) {
    fs.writeFileSync(
      path.join(sessionDir, `rollout-2026-12-14T00-00-00-${id}.jsonl`),
      [
        JSON.stringify({
          timestamp: "2026-12-14T00:00:00.000Z",
          type: "session_meta",
          payload: { id, cwd: workspaceDir, timestamp: "2026-12-14T00:00:00.000Z" },
        }),
        JSON.stringify({
          timestamp: "2026-12-14T00:00:01.000Z",
          type: "event_msg",
          payload: { type: "user_message", message: "hello" },
        }),
        JSON.stringify({
          timestamp: "2026-12-14T00:00:02.000Z",
          type: "event_msg",
          payload: { type: "task_complete" },
        }),
      ].join("\n"),
      "utf-8",
    );
  }

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexRoot, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const store = new McpConfigStore(dir);
  await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: false,
    exposedSources: ["codex"],
    enabledTools: [
      "archive_read_conversation",
      "archive_enqueue_context",
      "archive_pull_context",
      "archive_wait_for_context",
    ],
  });
  const mailbox = new ContextMailbox(dir);
  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    serveStatic: false,
    dataDir: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  async function callTool(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { Origin: baseUrl, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result: { content: Array<{ text: string }>; isError?: boolean };
    };
    return JSON.parse(json.result.content[0].text) as Record<string, unknown>;
  }

  // 1. Web 端结对入队共用 chainId + maxHops，且与普通用户消息区分
  const sharedChainId = "11111111-2222-3333-4444-555555555555";
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "wake_on_stop",
      collabKind: "standby",
      chainId: sharedChainId,
      maxHops: 6,
      content: "待命协议正文",
    },
    "web",
  );
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: masterId,
      deliveryMode: "next_prompt",
      collabKind: "pairing",
      chainId: sharedChainId,
      maxHops: 6,
      content: "主控结对名片正文",
    },
    "web",
  );
  const ordinary = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "next_prompt",
      content: "普通手动消息",
    },
    "web",
  );

  // 清空待命方的两条队列消息以便后面验证原地等信
  assert.equal((await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content, "待命协议正文");
  assert.equal((await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content, "普通手动消息");

  // 2. 启动 archive_wait_for_context 后，实时状态接口与 MCP 双方可读状态均体现 standbyWaiting = true
  const waitPromise = callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));

  const mbRes = await fetch(`${baseUrl}/api/mailbox`, { headers: { Origin: baseUrl } });
  const mbData = (await mbRes.json()) as {
    standbySessions: Array<{ source: string; conversationId?: string; state: string }>;
  };
  assert.equal(mbData.standbySessions.length, 1);
  assert.equal(mbData.standbySessions[0].conversationId, standbyId);
  assert.equal(mbData.standbySessions[0].state, "waiting");

  const liveRes = await fetch(
    `${baseUrl}/api/live/update?source=codex&id=${encodeURIComponent(standbyId)}`,
    { headers: { Origin: baseUrl } },
  );
  const liveData = (await liveRes.json()) as { standbyWaiting?: boolean };
  assert.equal(liveData.standbyWaiting, true);

  const readData = (await callTool("archive_read_conversation", {
    source: "codex",
    idOrUri: standbyId,
  })) as {
    collaborationStatus?: {
      activityState: string;
      standbyWaiting: boolean;
      queuedCount: number;
      runningCount: number;
    };
  };
  assert.equal(readData.collaborationStatus?.standbyWaiting, true);
  assert.equal(readData.collaborationStatus?.activityState, "idle");
  assert.equal(readData.collaborationStatus?.queuedCount, 0);

  // 3. 重新入队一条普通消息（用于确认 stop-standby 不误伤普通消息）与停止待命测试
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "next_prompt",
      collabKind: "standby",
      chainId: sharedChainId,
      maxHops: 6,
      content: "待取消待命配置",
    },
    "web",
  );
  // 上面的入队已经被 waitPromise 立刻认领走了，验证返回内容后再启动一次长时间 wait 测试 stop-standby
  const claimedDuringWait = await waitPromise;
  assert.equal((claimedDuringWait.item as { content: string }).content, "待取消待命配置");

  // 4. 验证超时后进入 20s 宽限期（grace）避免轮询闪烁
  const shortTimeout = await callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    timeoutSec: 0.08,
  });
  assert.equal(shortTimeout.timedOut, true);
  assert.equal(mailbox.listStandbySessions()[0]?.state, "grace");

  // 5. 再挂一次长时间等待，验证发信方 enqueue 看到 standbyWaiting=true，随后调用 stop-standby 立即释放阻塞等待
  const blockedWait = callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    timeoutSec: 20,
  });
  await new Promise((r) => setTimeout(r, 50));

  const ordinaryLater = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: masterId,
      deliveryMode: "next_prompt",
      content: "主控普通排队不应被误伤",
    },
    "web",
  );
  assert.equal(ordinary.status, "queued");
  assert.equal(ordinaryLater.status, "queued");

  const stopRes = await fetch(`${baseUrl}/api/mailbox/stop-standby`, {
    method: "POST",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: standbyId,
      chainId: sharedChainId,
    }),
  });
  const stopJson = (await stopRes.json()) as {
    ok: boolean;
    stoppedWaiters: number;
    cancelledQueued: number;
    standbySessions: unknown[];
  };
  assert.equal(stopJson.ok, true);
  assert.equal(stopJson.stoppedWaiters, 1);
  assert.equal(stopJson.cancelledQueued, 1); // 取消了 masterId 上未消费的 collabKind="pairing"
  assert.equal(stopJson.standbySessions.length, 0);

  const stoppedWaitData = await blockedWait;
  assert.equal(stoppedWaitData.item, null);
  assert.equal(stoppedWaitData.timedOut, false);
  assert.equal(stoppedWaitData.stopped, true);

  // 紧随其后的下一次等待立即收到停止信号拦截（防止客户端缝隙重连）
  const secondStopCatch = await callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    timeoutSec: 5,
  });
  assert.equal(secondStopCatch.stopped, true);

  // 主控方的普通消息完好保留
  const remaining = await mailbox.list();
  assert.equal(
    remaining.find((m) => m.id === ordinaryLater.id)?.status,
    "queued",
  );

  // 用户主动重新入队新的 standby 协议会清除停止拦截标记，并可正常被主控发信感知到 standbyWaiting=true
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: standbyId,
      deliveryMode: "wake_on_stop",
      collabKind: "standby",
      content: "重新开启待命",
    },
    "web",
  );
  assert.equal(
    (await mailbox.claim({ targetSource: "codex", targetConversationId: standbyId }, "mcp"))?.content,
    "重新开启待命",
  );
  const freshWait = callTool("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    timeoutSec: 5,
  });
  await new Promise((r) => setTimeout(r, 50));
  const enqueuedFromMaster = await callTool("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: standbyId,
    deliveryMode: "wake_on_stop",
    chainId: sharedChainId,
    maxHops: 6,
    content: "正式派活任务",
  });
  assert.equal(enqueuedFromMaster.standbyWaiting, true);
  assert.equal(enqueuedFromMaster.targetActivityStatus, "idle");
  const receivedTask = await freshWait;
  assert.equal((receivedTask.item as { content: string }).content, "正式派活任务");
});

test("ContextMailbox P0 可靠性：运行期跨 TTL 保活、PID 复用超期兜底、落盘重试不重跑 CLI 与人工核对结单", async (t) => {
  const dir = createTempDir(t, "archive-p0-reliability-");
  const mailbox = new ContextMailbox(dir);
  const convId = "01a26daa-c495-7c61-9ac2-d790ad8c1111";

  // 1. 运行中的任务即使跨过初始 expiresAt，在后续事务中也不得被清理丢失互斥记录
  const shortTtlItem = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "长耗时运行任务",
      expiresAt: new Date(Date.now() + 40).toISOString(),
    },
    "web",
  );
  let releaseLongRun!: () => void;
  await mailbox.startResume(
    shortTtlItem.id,
    () => new Promise<void>((resolve) => { releaseLongRun = resolve; }),
  );
  await new Promise((r) => setTimeout(r, 80));
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: "01a26daa-c495-7c61-9ac2-d790ad8c2222",
      content: "触发事务清理",
    },
    "web",
  );
  const surviving = (await mailbox.list()).find((m) => m.id === shortTtlItem.id);
  assert.equal(surviving?.status, "running");
  releaseLongRun();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(
    (await mailbox.list()).find((m) => m.id === shortTtlItem.id)?.status,
    "delivered",
  );

  // 2. Windows PID 复用 / EPERM 假阳性兜底：即使 ownerPid 存活，租约超期超过 3 * LEASE_MS 也应恢复为 needs_review
  const stuckItem = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "租约严重超期任务",
    },
    "web",
  );
  let releaseStuck!: () => void;
  await mailbox.startResume(
    stuckItem.id,
    () => new Promise<void>((resolve) => { releaseStuck = resolve; }),
  );
  const mailboxPath = path.join(dir, "mailbox.json");
  const rawDisk = JSON.parse(fs.readFileSync(mailboxPath, "utf-8")) as {
    version: 1;
    items: Array<Record<string, unknown>>;
  };
  const diskStuck = rawDisk.items.find((m) => m.id === stuckItem.id)!;
  diskStuck.leaseExpiresAt = new Date(Date.now() - 4 * 120_000).toISOString();
  fs.writeFileSync(mailboxPath, JSON.stringify(rawDisk), "utf-8");

  const inspector = new ContextMailbox(dir);
  const recoveredOverdue = await inspector.recoverStaleRunning();
  assert.equal(recoveredOverdue, 1);
  assert.equal(
    (await inspector.list()).find((m) => m.id === stuckItem.id)?.status,
    "needs_review",
  );
  const resolvedDone = await inspector.resolveReview(stuckItem.id, "done");
  assert.equal(resolvedDone.status, "delivered");
  releaseStuck();

  // 3. 命令执行与落盘结算分离：finishRun 首次写盘瞬时失败时仅重试落盘，不重复执行外部 CLI；失败写回 lastError
  const retryItem = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "写盘瞬时抖动任务",
    },
    "web",
  );
  const internalMb = mailbox as unknown as {
    finishRun: (...args: unknown[]) => Promise<unknown>;
  };
  const origFinishRun = internalMb.finishRun.bind(mailbox);
  let transientFailuresLeft = 1;
  internalMb.finishRun = async (...args: unknown[]) => {
    if (transientFailuresLeft > 0) {
      transientFailuresLeft--;
      throw new Error("simulated EPERM rename");
    }
    return origFinishRun(...args);
  };
  let cliExecCount = 0;
  const settled = await mailbox.resume(retryItem.id, async () => {
    cliExecCount++;
  });
  internalMb.finishRun = origFinishRun;
  assert.equal(cliExecCount, 1);
  assert.equal(settled.status, "delivered");

  const failedItem = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: convId,
      content: "CLI 退出失败记录错误原因",
    },
    "web",
  );
  await assert.rejects(
    mailbox.resume(failedItem.id, async () => {
      throw new Error("thread already has an active writer");
    }),
    /active writer/,
  );
  const afterFail = (await mailbox.list()).find((m) => m.id === failedItem.id);
  assert.equal(afterFail?.status, "queued");
  assert.match(afterFail?.lastError || "", /active writer/);
});

test("单服务内存待命态、停止标记立即生效、待命优先抑制 allowAutoWake CLI 与权限撤销即时打断", async (t) => {
  const dir = createTempDir(t, "archive-crossproc-standby-");
  const codexHome = path.join(dir, "codex");
  const targetId = "01a26daa-c495-7c61-9ac2-d790ad8c3333";
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(rolloutDir, { recursive: true });
  fs.writeFileSync(
    path.join(rolloutDir, `rollout-2026-12-14T00-00-00-${targetId}.jsonl`),
    [
      JSON.stringify({ timestamp: "2026-12-14T00:00:00Z", type: "session_meta", payload: { id: targetId, cwd: dir } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:01Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "hi" }] } } }),
      JSON.stringify({ timestamp: "2026-12-14T00:00:02Z", type: "event_msg", payload: { type: "task_complete" } }),
    ].join("\n"),
    "utf-8",
  );

  // 单常驻服务共享同一 ContextMailbox 实例（待命态纯内存，不落盘 standbyLeases）
  const mailbox = new ContextMailbox(dir);

  const waitTask = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetId,
    },
    {
      timeoutMs: 8000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 80));

  assert.equal(mailbox.listStandbySessions().length, 1);
  assert.equal(
    mailbox.isTargetStandby({ targetSource: "codex", targetConversationId: targetId }),
    true,
  );

  // allowAutoWake 开启时，若目标处于待命等待，严禁额外拉起后台 CLI 抢锁
  const store = new McpConfigStore(path.join(dir, "mcp.json"));
  await store.updateConfig({
    enabled: true,
    allowInjection: true,
    allowAutoWake: true,
    exposedSources: ["codex"],
  });
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  let autoWakeRuns = 0;
  const gateway = new McpGateway({
    registry,
    configStore: store,
    mailbox,
    stdioEntryPath: path.join(dir, "mcp.mjs"),
    canWakeSource: () => true,
    wakeRunner: async () => {
      autoWakeRuns++;
    },
  });
  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    mcpGateway: gateway,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
    dataDir: dir,
    userHome: dir,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const mcpHeaders = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const initRes = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: mcpHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "crossproc-test", version: "1.0.0" },
      },
    }),
  });
  const sessionId = initRes.headers.get("mcp-session-id")!;
  let rpcId = 2;
  async function callMcp(name: string, args: Record<string, unknown>) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders, "mcp-session-id": sessionId },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: rpcId++,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    });
    const json = (await res.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    return {
      isError: Boolean(json.result?.isError),
      text: json.result?.content?.[0]?.text ?? "",
    };
  }

  const enqueueResp = await callMcp("archive_enqueue_context", {
    targetSource: "codex",
    targetConversationId: targetId,
    deliveryMode: "wake_on_stop",
    content: "待命优先直达消息",
  });
  assert.equal(enqueueResp.isError, false);
  const enqueueData = JSON.parse(enqueueResp.text) as Record<string, unknown>;
  assert.equal(enqueueData.standbyWaiting, true);
  assert.equal(enqueueData.autoWoke, false);
  assert.equal(autoWakeRuns, 0);

  const claimed = await waitTask;
  assert.equal(claimed.item?.content, "待命优先直达消息");

  // 停止待命：正在阻塞等待的 waitForClaim 立即收到 stopped=true
  const waitTask2 = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetId,
    },
    {
      timeoutMs: 8000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 80));
  await mailbox.stopStandby({
    targetSource: "codex",
    targetConversationId: targetId,
  });
  const stoppedResult = await waitTask2;
  assert.equal(stoppedResult.stopped, true);
  assert.equal(stoppedResult.item, null);
  assert.equal(
    await mailbox.claim({ targetSource: "codex", targetConversationId: targetId }, "mcp"),
    null,
  );

  // 清除停止标记后测试权限撤销即时打断阻塞中的 archive_wait_for_context
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetId,
      collabKind: "standby",
      content: "重置待命许可",
    },
    "web",
  );
  await mailbox.claim({ targetSource: "codex", targetConversationId: targetId }, "mcp");

  const waitDuringRevoke = callMcp("archive_wait_for_context", {
    targetSource: "codex",
    targetConversationId: targetId,
    timeoutSec: 25,
  });
  await new Promise((r) => setTimeout(r, 80));
  await fetch(`${baseUrl}/api/mcp/config`, {
    method: "PATCH",
    headers: { Origin: baseUrl, "Content-Type": "application/json" },
    body: JSON.stringify({ exposedSources: [] }),
  });
  const revokedResult = await waitDuringRevoke;
  assert.equal(revokedResult.isError, true);
  assert.match(revokedResult.text, /权限已变更或撤销|未公开或已禁用/);
});

test("HTTP 202 非阻塞 enqueue-and-run / resume、待命自动转交、原子结对与旧控制消息自动作废", async (t) => {
  const dir = createTempDir(t, "archive-http-202-");
  const mailbox = new ContextMailbox(dir);
  const store = new McpConfigStore(path.join(dir, "mcp.json"));
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: dir, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });

  const targetA = "01a26daa-c495-7c61-9ac2-d790ad8c4444";
  const targetB = "01a26daa-c495-7c61-9ac2-d790ad8c5555";
  let releaseCli = () => {};
  let rejectCli = (_err: Error) => {};
  let cliCallCount = 0;
  let signalStart!: () => void;
  const started = new Promise<void>(resolve => { signalStart = resolve; });

  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: store,
    serveStatic: false,
    bindAddress: "127.0.0.1",
    port: 0,
    dataDir: dir,
    userHome: dir,
    cliRunner: async () => {
      cliCallCount++;
      signalStart();
      await new Promise<void>((resolve, reject) => {
        releaseCli = resolve;
        rejectCli = reject;
      });
    },
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const jsonHeaders = { Origin: baseUrl, "Content-Type": "application/json" };

  // 1. 原子结对 /api/mailbox/pair：共享 chainId，30 分钟 TTL，重复发起自动作废同目标旧握手消息
  const pair1Res = await fetch(`${baseUrl}/api/mailbox/pair`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      standby: {
        targetSource: "codex",
        targetConversationId: targetA,
        deliveryMode: "wake_on_stop",
        content: "待命协议 v1",
      },
      pairing: {
        targetSource: "codex",
        targetConversationId: targetB,
        deliveryMode: "wake_on_stop",
        content: "主控协议 v1",
      },
    }),
  });
  assert.equal(pair1Res.status, 200);
  const pair1 = (await pair1Res.json()) as {
    standby: { id: string; chainId: string; expiresAt: string };
    pairing: { id: string; chainId: string; expiresAt: string };
  };
  assert.equal(pair1.standby.chainId, pair1.pairing.chainId);
  const ttlMs = Date.parse(pair1.standby.expiresAt) - Date.now();
  assert.ok(ttlMs > 25 * 60_000 && ttlMs <= 31 * 60_000);

  const pair2Res = await fetch(`${baseUrl}/api/mailbox/pair`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      standby: {
        targetSource: "codex",
        targetConversationId: targetA,
        deliveryMode: "wake_on_stop",
        content: "待命协议 v2",
      },
      pairing: {
        targetSource: "codex",
        targetConversationId: targetB,
        deliveryMode: "wake_on_stop",
        content: "主控协议 v2",
      },
    }),
  });
  assert.equal(pair2Res.status, 200);
  const afterSecondPair = await mailbox.list();
  assert.equal(afterSecondPair.find((m) => m.id === pair1.standby.id)?.status, "cancelled");
  assert.equal(afterSecondPair.find((m) => m.id === pair1.pairing.id)?.status, "cancelled");

  // 清理控制消息后验证 202 非阻塞 enqueue-and-run
  await mailbox.stopStandby({ targetSource: "codex", targetConversationId: targetA }, pair1.standby.chainId);
  for (const m of await mailbox.list()) {
    if (m.status === "queued") await mailbox.cancel(m.id);
  }

  // 2. POST /api/mailbox/enqueue-and-run 立即返回 202（不阻塞等待 CLI 完成）
  const runRes = await fetch(`${baseUrl}/api/mailbox/enqueue-and-run`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: targetA,
      content: "非阻塞立即追问",
      confirmed: true,
    }),
  });
  assert.equal(runRes.status, 202);
  const runJson = (await runRes.json()) as {
    item: { id: string; status: string };
    handedToStandby: boolean;
  };
  assert.equal(runJson.handedToStandby, false);
  assert.equal(runJson.item.status, "running");
  await started;
  assert.equal(cliCallCount, 1);

  releaseCli();
  await mailbox.drainExecutions();
  const settledItem = (await mailbox.list()).find((m) => m.id === runJson.item.id);
  assert.equal(settledItem?.status, "delivered");
  assert.equal(settledItem?.deliveredBy, "cli");

  // 3. 目标处于待命接收中时，enqueue-and-run 直接转交待命端（handedToStandby=true），不启动 CLI
  await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetB,
      collabKind: "standby",
      content: "开启 B 待命",
    },
    "web",
  );
  await mailbox.claim({ targetSource: "codex", targetConversationId: targetB }, "mcp");
  const waiterB = mailbox.waitForClaim(
    {
      targetSource: "codex",
      targetConversationId: targetB,
    },
    {
      timeoutMs: 5000,
      pollMs: 50,
    },
  );
  await new Promise((r) => setTimeout(r, 60));

  const handoffRes = await fetch(`${baseUrl}/api/mailbox/enqueue-and-run`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      targetSource: "codex",
      targetConversationId: targetB,
      content: "转交待命会话",
      confirmed: true,
    }),
  });
  assert.equal(handoffRes.status, 200);
  const handoffJson = (await handoffRes.json()) as { handedToStandby: boolean };
  assert.equal(handoffJson.handedToStandby, true);
  assert.equal(cliCallCount, 1);
  const claimedByB = await waiterB;
  assert.equal(claimedByB.item?.content, "转交待命会话");

  // 4. POST /api/mailbox/resume 默认非阻塞返回 202，后台失败回退 queued 并保存 lastError
  const queuedForResume = await mailbox.enqueue(
    {
      targetSource: "codex",
      targetConversationId: targetA,
      content: "后台续跑失败测试",
    },
    "web",
  );
  const resumed = new Promise<void>(resolve => { signalStart = resolve; });
  const resumeRes = await fetch(`${baseUrl}/api/mailbox/resume`, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({
      id: queuedForResume.id,
      confirmed: true,
    }),
  });
  assert.equal(resumeRes.status, 202);
  await resumed;
  rejectCli(new Error("simulated background cli error"));
  await mailbox.drainExecutions();
  const afterResumeFail = (await mailbox.list()).find((m) => m.id === queuedForResume.id);
  assert.equal(afterResumeFail?.status, "queued");
  assert.match(afterResumeFail?.lastError || "", /simulated background cli error/);
});
