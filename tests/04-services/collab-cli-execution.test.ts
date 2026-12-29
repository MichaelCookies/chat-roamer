import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { validatePluginManifest } from "../../core/plugin-manifest";
import { builtinHost } from "../support/builtin-plugins";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { LocalMetaStore } from "../../server/meta-store";
import { MailboxEngine as ContextMailbox, isPidAlive } from "../../core/mailbox-engine";
import {
  buildCliLaunchArgs,
  collectPathEnv,
  formatCliExitError,
  resolveCliCommand,
  resolveMailWorkspaceCwd,
} from "../../server/services/context-cli";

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
  }, builtinHost);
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
  }, builtinHost);
  assert.equal(codexFound?.command, codexNewExe);

  const agyFound = resolveCliCommand("antigravity", {
    env: emptyEnv,
    platform: "win32",
    userHome,
  }, builtinHost);
  assert.equal(agyFound?.command, agyExe);

  const claudeFound = resolveCliCommand("claude", {
    env: emptyEnv,
    platform: "win32",
    userHome,
  }, builtinHost);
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
  }, builtinHost);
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
  }, builtinHost);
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
  }, builtinHost);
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
  const mailbox = new ContextMailbox(dir, builtinHost);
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
  const freshMailbox = new ContextMailbox(dir, builtinHost);
  const skippedLive = await freshMailbox.recoverStaleRunning();
  assert.equal(skippedLive, 0);
  const afterSkip = (await freshMailbox.list()).find((m) => m.id === itemA.id);
  assert.equal(afterSkip?.status, "running");

  // 模拟执行进程崩溃（ownerPid 为已退出进程），应转入 needs_review 并写入中断提示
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

test("buildCliLaunchArgs 与 formatCliExitError 为 Codex 传 --skip-git-repo-check 与 stdin 并摘要 stderr", async (t) => {
  const codexCmd = await buildCliLaunchArgs("codex", "01a26daa-c495-7c61-9ac2-d790ad8c089c", "第一行\n第二行", builtinHost);
  assert.deepEqual(codexCmd.args, [
    "exec",
    "resume",
    "--skip-git-repo-check",
    "01a26daa-c495-7c61-9ac2-d790ad8c089c",
    "-",
  ]);
  assert.equal(codexCmd.stdinText, "第一行\n第二行");

  const claudeCmd = await buildCliLaunchArgs("claude", "sess-1", "hi", builtinHost);
  assert.deepEqual(claudeCmd.args, ["--resume", "sess-1", "-p"]);
  assert.equal(claudeCmd.stdinText, "hi");

  const agyCmd = await buildCliLaunchArgs("antigravity", "conv-1", "hi", builtinHost);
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
      codexCmd.errors,
    ),
    "本地助手续跑失败（退出码 1）：另一个 Codex 进程正在占用此会话。请在原会话中继续，或等它释放写入权后重试。",
  );
  assert.equal(
    formatCliExitError(
      1,
      "error: failed to send message: not_found: trajectory not found: 875fe95d: not found",
      agyCmd.errors,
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

  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: codexRoot, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const mail = await mailbox.enqueue(
    { targetSource: "codex", targetConversationId: threadId, content: "ping" },
    "web",
  );
  const resolvedCwd = await resolveMailWorkspaceCwd(registry, mail);
  assert.equal(resolvedCwd, workspaceDir);
});

test("ContextMailbox P0 可靠性：运行期跨 TTL 保活、PID 复用超期兜底、落盘重试不重跑 CLI 与人工核对结单", async (t) => {
  const dir = createTempDir(t, "archive-p0-reliability-");
  const mailbox = new ContextMailbox(dir, builtinHost);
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

  const inspector = new ContextMailbox(dir, builtinHost);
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
  assert.equal(afterFail?.status, "needs_review");
  assert.match(afterFail?.lastError || "", /active writer/);
});
