import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  DEFAULT_CLI_HARD_TIMEOUT_MS,
  DEFAULT_CLI_IDLE_TIMEOUT_MS,
  runCli,
} from "../../core/cli-supervisor";
import { ExecutionInterrupted } from "../../core/mailbox-runs";
import { PluginHost } from "../../core/plugin-host";
import { startArchiveServerAsync } from "../../server/index";
import { McpConfigStore } from "../../server/services/mcp-config";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { BUILTIN_SOURCE_PLUGINS } from "../../server/providers/builtin";
import {
  extractMailHeadline,
  formatTargetProgressSummary,
  isBoilerplatePullTitle,
  resolveMailTargetTitle,
  stripMarkdownForPreview,
} from "../../shared/mail-display";
import type { ContextMail, MailboxView } from "../../shared/types";

function makeFakeCliHost(
  scriptDir: string,
  nodeScriptBody: string,
): { host: PluginHost; cleanup: () => void } {
  const pluginsRoot = path.join(scriptDir, "plugins");
  const pluginDir = path.join(pluginsRoot, "fakecli");
  const binDir = path.join(scriptDir, "bin");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });

  const jsRunner = path.join(binDir, "fake-cli.mjs");
  fs.writeFileSync(jsRunner, nodeScriptBody, "utf8");
  const cmdShim = path.join(binDir, "fakecli.cmd");
  fs.writeFileSync(cmdShim, `@echo off\r\n"${process.execPath}" "%~dp0\\fake-cli.mjs" %*\r\n`, "utf8");
  const posixBin = path.join(binDir, "fakecli");
  fs.writeFileSync(posixBin, `#!/usr/bin/env node\n${nodeScriptBody}\n`, "utf8");
  if (process.platform !== "win32") fs.chmodSync(posixBin, 0o755);

  fs.writeFileSync(
    path.join(pluginDir, "manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "fakecli",
      name: "FakeCLI",
      title: "FakeCLI",
      version: "1.0.0",
      description: "Fake CLI plugin for idle/hard timeout test",
      defaultEnabled: true,
      kind: "source",
      main: "main.js",
      icon: "icon.svg",
      permissions: ["read_sessions", "spawn_cli"],
      cli: { commandKey: "fakecli" },
      sourceCapabilities: { supportsCollaboration: true, wakeableChannels: ["desktop", "cli"] },
    }),
    "utf8",
  );
  fs.writeFileSync(path.join(pluginDir, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"></svg>', "utf8");
  fs.writeFileSync(
    path.join(pluginDir, "main.js"),
    `exports.buildWakePlan = (ctx, mail) => ({
      commandKey: ctx.manifest.cli.commandKey,
      args: [mail.targetConversationId],
      stdinText: mail.text,
    });`,
    "utf8",
  );

  const host = new PluginHost({
    dataDir: path.join(scriptDir, "data"),
    builtinDir: pluginsRoot,
  });
  // 放到 PATH 最前让 resolveCliCommand 命中我们的假 CLI
  const origPath = process.env.PATH;
  process.env.PATH = `${binDir}${path.delimiter}${origPath ?? ""}`;
  return {
    host,
    cleanup: () => {
      process.env.PATH = origPath;
      host.dispose();
    },
  };
}

function makeDummyMail(id: string): ContextMail {
  const now = new Date().toISOString();
  return {
    id,
    origin: "web",
    targetSource: "fakecli",
    targetConversationId: "conv-123",
    content: "ping",
    deliveryMode: "wake_on_stop",
    chainId: "chain-1",
    hopCount: 0,
    maxHops: 4,
    createdAt: now,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    status: "running",
  };
}

test("CLI default timeouts are 30m idle / 180m hard cap, and dual activity signals reset idle timer while respecting hard cap", async () => {
  assert.equal(DEFAULT_CLI_IDLE_TIMEOUT_MS, 30 * 60_000);
  assert.equal(DEFAULT_CLI_HARD_TIMEOUT_MS, 180 * 60_000);

  // 1. 持续输出 stdout 续命，越过 idleTimeoutMs 仍正常完成
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-cli-stdout-"));
  const f1 = makeFakeCliHost(
    dir1,
    `process.stdout.write("boot\\n");
     let count = 0;
     const t = setInterval(() => {
       process.stdout.write("tick " + (++count) + "\\n");
       if (count >= 8) { clearInterval(t); process.exit(0); }
     }, 100);`,
  );
  try {
    await runCli(makeDummyMail("m1"), {
      host: f1.host,
      idleTimeoutMs: 500,
      hardTimeoutMs: 4000,
    });
  } finally {
    f1.cleanup();
    fs.rmSync(dir1, { recursive: true, force: true });
  }

  // 2. 静默 CLI 但外部会话活动时间戳持续推进 -> 续命空闲计时器并正常结束
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-cli-ext-"));
  const f2 = makeFakeCliHost(
    dir2,
    `setTimeout(() => process.exit(0), 700);`,
  );
  let fakeMtime = 1000;
  try {
    await runCli(makeDummyMail("m2"), {
      host: f2.host,
      idleTimeoutMs: 450,
      hardTimeoutMs: 4000,
      activityPollMs: 80,
      probeActivityTimestamp: async () => {
        fakeMtime += 100;
        return fakeMtime;
      },
    });
  } finally {
    f2.cleanup();
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  // 3. 负向用例：无输出且外部无推进 -> 触发 idle 超时并标注 timeoutKind = "idle"
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-cli-idle-"));
  const f3 = makeFakeCliHost(dir3, `setTimeout(() => process.exit(0), 5000);`);
  try {
    await assert.rejects(
      () =>
        runCli(makeDummyMail("m3"), {
          host: f3.host,
          idleTimeoutMs: 300,
          hardTimeoutMs: 4000,
          activityPollMs: 80,
          probeActivityTimestamp: async () => 1000,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ExecutionInterrupted);
        assert.equal(err.timeoutKind, "idle");
        return true;
      },
    );
  } finally {
    f3.cleanup();
    fs.rmSync(dir3, { recursive: true, force: true });
  }

  // 4. 负向用例：持续输出但超过 hardTimeoutMs -> 触发总时长上限并标注 timeoutKind = "hard_cap"
  const dir4 = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-cli-hard-"));
  const f4 = makeFakeCliHost(
    dir4,
    `process.stdout.write("boot\\n");
     setInterval(() => process.stdout.write("busy\\n"), 80);`,
  );
  try {
    await assert.rejects(
      () =>
        runCli(makeDummyMail("m4"), {
          host: f4.host,
          idleTimeoutMs: 600,
          hardTimeoutMs: 900,
        }),
      (err: unknown) => {
        assert.ok(err instanceof ExecutionInterrupted);
        assert.equal(err.timeoutKind, "hard_cap");
        return true;
      },
    );
  } finally {
    f4.cleanup();
    fs.rmSync(dir4, { recursive: true, force: true });
  }
});

test("GET /api/mailbox enriches blocked wait reasons & progress, and POST /api/mailbox/merge-and-run blocks on review then merges atomically", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-queue-ux-"));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const codexHome = path.join(homeDir, ".codex");
  const wsDir = path.join(root, "ZhiyuanRK3568TrailblazerCodes");
  const sessionsDir = path.join(codexHome, "sessions", "2026", "12", "21");
  const clientDistDir = path.join(root, "client-dist");
  const serverDir = path.join(root, "server");
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(clientDistDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<html></html>", "utf8");
  const stdioEntry = path.join(serverDir, "mcp.mjs");
  fs.writeFileSync(stdioEntry, "", "utf8");
  fs.writeFileSync(path.join(serverDir, "hook-bridge.mjs"), "", "utf8");

  const convId = "aaaaaaaa-1111-4111-8111-111111111111";
  const rollout = path.join(sessionsDir, `rollout-2026-12-21T14-00-00-${convId}.jsonl`);
  fs.writeFileSync(
    rollout,
    [
      JSON.stringify({ ordinal: 0, timestamp: "2026-12-21T06:00:00.000Z", type: "session_meta", payload: { id: convId, cwd: wsDir, originator: "Codex Desktop" } }),
      JSON.stringify({ ordinal: 1, timestamp: "2026-12-21T06:00:01.000Z", type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", id: "u0", content: [{ type: "text", text: '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")' }] } } }),
      JSON.stringify({ ordinal: 2, timestamp: "2026-12-21T06:00:05.000Z", type: "event_msg", payload: { type: "item_completed", item: { type: "AgentMessage", id: "a0", content: [{ type: "text", text: "收到，准备开始。" }] } } }),
    ].join("\n") + "\n",
    "utf8",
  );
  const db = new DatabaseSync(path.join(codexHome, "state_5.sqlite"));
  db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, rollout_path TEXT, created_at INTEGER, updated_at INTEGER, source TEXT, cwd TEXT, title TEXT, name TEXT, archived INTEGER, tokens_used INTEGER, first_user_message TEXT, model TEXT, reasoning_effort TEXT, git_branch TEXT, preview TEXT, thread_source TEXT);`);
  db.prepare(`INSERT INTO threads VALUES (?, ?, ?, ?, 'desktop', ?, ?, ?, 0, 1200, ?, 'gpt-5.4', 'high', 'main', '收到', 'desktop')`).run(
    convId,
    rollout,
    1766296800,
    1766297100,
    wsDir,
    '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
    '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
    '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
  );
  db.close();

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    dataDir,
    env: { HOME: homeDir, USERPROFILE: homeDir, CODEX_HOME: codexHome },
  });
  const mcpStore = new McpConfigStore(dataDir);
  mcpStore.updateConfig({ enabled: true, exposedSources: ["codex"] });

  const executedContents: string[] = [];
  let shouldTimeoutNext = true;

  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir,
    userHome: homeDir,
    registry,
    mcpConfigStore: mcpStore,
    stdioEntryPath: stdioEntry,
    clientDistDir,
    cliRunner: async (mail) => {
      executedContents.push(mail.content);
      if (shouldTimeoutNext) {
        shouldTimeoutNext = false;
        throw new ExecutionInterrupted("超过 15 分钟没有新进展，已自动暂停", "idle");
      }
    },
  });

  try {
    const postJson = async (urlPath: string, body: object) =>
      fetch(`${srv.url}${urlPath}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: srv.url },
        body: JSON.stringify(body),
      });

    // 1. 先执行第一条并模拟空闲超时进入 needs_review
    const firstEnqResp = await postJson("/api/mailbox/enqueue", {
      targetSource: "codex",
      targetConversationId: convId,
      targetTitle: '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
      deliveryMode: "wake_on_stop",
      content: "工作区基线已清理干净，请正式开工 Wave A。",
    });
    assert.equal(firstEnqResp.status, 200);
    const firstEnq = (await firstEnqResp.json()) as ContextMail;

    const failedResume = await postJson("/api/mailbox/resume", {
      id: firstEnq.id,
      confirmed: true,
      wait: true,
    });
    assert.equal(failedResume.status, 400);

    // 2. 再向同一对话入队两条后续补充指令
    const secondEnqResp = await postJson("/api/mailbox/enqueue", {
      targetSource: "codex",
      targetConversationId: convId,
      deliveryMode: "wake_on_stop",
      content: "187 真机验收 SSH known_hosts 变更已获授权。",
    });
    assert.equal(secondEnqResp.status, 200);
    const secondEnq = (await secondEnqResp.json()) as ContextMail;

    const thirdEnqResp = await postJson("/api/mailbox/enqueue", {
      targetSource: "codex",
      targetConversationId: convId,
      deliveryMode: "wake_on_stop",
      content: "Wave A 两项细节拍板：跳过心率传感器，收紧 Python 签名。",
    });
    assert.equal(thirdEnqResp.status, 200);
    const thirdEnq = (await thirdEnqResp.json()) as ContextMail;

    // 3. 验证 GET /api/mailbox 返回阻塞因果、timeoutKind 与 targetProgress
    const view1 = (await (await fetch(`${srv.url}/api/mailbox`)).json()) as MailboxView;
    const m1 = view1.items.find((i) => i.id === firstEnq.id)!;
    const m2 = view1.items.find((i) => i.id === secondEnq.id)!;
    const m3 = view1.items.find((i) => i.id === thirdEnq.id)!;
    assert.equal(m1.status, "needs_review");
    assert.equal(m1.timeoutKind, "idle");
    assert.equal(m1.targetProgress?.workspaceName, "ZhiyuanRK3568TrailblazerCodes");
    assert.equal(m2.waitReasonCode, "blocked_by_review");
    assert.equal(m3.waitReasonCode, "blocked_by_review");
    assert.match(m2.waitReasonText ?? "", /暂停的任务确认/);

    // 4. 负向用例：上方仍有待确认项时拒绝合并发送
    const blockedMerge = await postJson("/api/mailbox/merge-and-run", {
      ids: [secondEnq.id, thirdEnq.id],
      confirmed: true,
    });
    assert.equal(blockedMerge.status, 400);

    // 5. 负向用例：未 confirmed 或少于 2 条时拒绝合并发送
    const badConfirm = await postJson("/api/mailbox/merge-and-run", {
      ids: [secondEnq.id, thirdEnq.id],
      confirmed: false,
    });
    assert.equal(badConfirm.status, 400);

    // 6. 确认完成第一条 -> 下方两条解封 -> 一键合并发送
    const doneRes = await postJson("/api/mailbox/resolve-review", {
      id: firstEnq.id,
      action: "done",
    });
    assert.equal(doneRes.status, 200);

    const view2 = (await (await fetch(`${srv.url}/api/mailbox`)).json()) as MailboxView;
    const m2After = view2.items.find((i) => i.id === secondEnq.id)!;
    assert.notEqual(m2After.waitReasonCode, "blocked_by_review");

    const mergeResp = await postJson("/api/mailbox/merge-and-run", {
      ids: [thirdEnq.id, secondEnq.id], // 故意倒序传入，验证按入队先后排序
      confirmed: true,
    });
    assert.equal(mergeResp.status, 202);
    const mergeBody = (await mergeResp.json()) as { item: ContextMail; mergedIds: string[] };
    assert.equal(mergeBody.item.mergedCount, 2);
    assert.equal(mergeBody.mergedIds.length, 2);

    // 等待异步 CLI 执行落盘
    await new Promise((r) => setTimeout(r, 120));
    const lastExecuted = executedContents.at(-1) ?? "";
    assert.ok(lastExecuted.includes("1. 187 真机验收"), "应按入队顺序将较早消息排在第 1 条");
    assert.ok(lastExecuted.includes("2. Wave A 两项细节拍板"), "应将较晚消息排在第 2 条");

    const view3 = (await (await fetch(`${srv.url}/api/mailbox`)).json()) as MailboxView;
    const mergedPrimary = view3.items.find((i) => i.id === secondEnq.id)!;
    const mergedSubsumed = view3.items.find((i) => i.id === thirdEnq.id)!;
    assert.equal(mergedPrimary.status, "delivered");
    assert.equal(mergedSubsumed.status, "cancelled");
  } finally {
    await srv.shutdown();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("mail-display helpers strip raw Markdown, detect pull boilerplate titles, and format progress cleanly", () => {
  assert.equal(
    stripMarkdownForPreview("1. **本期暂不内置，Wave A 直接跳过** (`heart_rate`) \\[192.168.1.187\\]"),
    "1. 本期暂不内置，Wave A 直接跳过 (heart_rate) [192.168.1.187]",
  );
  assert.equal(
    extractMailHeadline("### **Wave A 拍板**\n详细正文第二行"),
    "Wave A 拍板",
  );
  assert.equal(
    isBoilerplatePullTitle('请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")'),
    true,
  );
  assert.equal(isBoilerplatePullTitle("排查芯片接口不匹配"), false);

  const resolved = resolveMailTargetTitle(
    {
      targetSource: "codex",
      targetConversationId: "conv-1",
      targetTitle: '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
      targetProgress: {
        workspaceName: "ZhiyuanRK3568TrailblazerCodes",
        conversationTitle: '请调用 chat-roamer MCP 的 roamer_standby (source="codex", mode="check")',
      },
    },
    () => [],
  );
  assert.equal(resolved, "ZhiyuanRK3568TrailblazerCodes");

  const progress = formatTargetProgressSummary({
    activityState: "idle",
    toolCallCount: 45,
  });
  assert.ok(progress.includes("当前空闲"));
  assert.ok(progress.includes("共 45 步"));
  assert.ok(!progress.includes("·"), "禁止使用中间点 ·");
});
