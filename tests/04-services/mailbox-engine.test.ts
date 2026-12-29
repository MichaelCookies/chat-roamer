import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { build } from "esbuild";
import {
  configureHooks,
  connectClientGlobal,
  inspectClientConnections,
  windowsHookWrapperPath,
} from "../../server/services/hook-config";
import { resolveCliCommand } from "../../server/services/context-cli";
import { createArchiveHttpServerWithContext } from "../../server/index";
import { MailboxEngine as ContextMailbox, mailText, normalizeCwd } from "../../core/mailbox-engine";
import { McpConfigStore } from "../../server/services/mcp-config";
import { LocalMetaStore } from "../../server/meta-store";
import { builtinHost } from "../support/builtin-plugins";
import { SourcePluginRegistry } from "../../server/providers/registry";
import { SourceConfigStore } from "../../server/source-config";
import { writeRuntimeInfo } from "../../server/runtime-discovery";
import type { ActiveTaskProbe, ClientConnectionsResponse, Harness, HookEvent } from "../../shared/types";

function temporary(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "chat-roamer mail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}
const target = { targetSource: "codex", targetConversationId: "thread-1" };
const message = { ...target, content: "测试正文", deliveryMode: "wake_on_stop" };

test("信箱持久化、并发互斥认领、深链和 Windows 目录匹配", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir, builtinHost);
  const item = await box.enqueue({ ...message, targetConversationId: "codex://threads/THREAD-1" }, "web");
  assert.equal(item.hopCount, 0);
  assert.equal(item.maxHops, 3);
  assert.equal(new Date(item.expiresAt).getTime() - Date.now() > 86000000, true);
  assert.equal((await box.list())[0].id, item.id);
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    box.claim(target, i % 2 ? "stop" : "mcp")));
  assert.equal(all.filter(Boolean).length, 1);
  assert.equal((await box.list())[0].status, "delivered");
  await assert.rejects(box.cancel(item.id));
  assert.equal(normalizeCwd("\\\\?\\C:\\WORK\\Test\\"), normalizeCwd("c:/work/test/"));
  assert.equal(normalizeCwd("\\\\?\\UNC\\host\\x\\"), normalizeCwd("//host/X"));
  const workspace = { targetSource: "claude", targetCwd: "C:/work/test/" };
  await box.enqueue({ ...workspace, content: "指令" }, "web");
  assert.equal(await box.claim(workspace, "stop"), null);
  assert.equal(await box.claim({ ...workspace, targetCwd: "c:/work/test2" }, "mcp"), null);
  assert.equal((await box.claim({ ...workspace, targetCwd: "\\\\?\\c:\\work\\TEST" }, "user_prompt_submit"))?.content, "指令");
});

test("唤醒链递增、防重入、到期清理与撤销", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir, builtinHost);
  const first = await box.enqueue(message, "mcp");
  const relay = { ...message, chainId: first.chainId, hopCount: 1 };
  assert.equal((await box.enqueue(relay, "mcp")).hopCount, 2);
  const paused1 = await box.enqueue({ ...relay, maxHops: 10 }, "mcp");
  assert.equal(paused1.status, "paused_hop_limit");
  const paused2 = await box.enqueue({ ...message, hopCount: 3 }, "mcp");
  assert.equal(paused2.status, "paused_hop_limit");
  assert.ok(await box.claim(target, "stop"));
  assert.equal(await box.claim(target, "stop"), null);
  const next = await box.claim(target, "user_prompt_submit");
  assert.ok(next);
  const cancelled = await box.enqueue(message, "web");
  await box.cancel(cancelled.id);
  assert.equal(await box.claim(target, "mcp"), null);
  await box.cancel(paused1.id);
  await box.cancel(paused2.id);
  const queuedExpiring = await box.enqueue(message, "web");
  const file = path.join(dir, "mailbox.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  // 终态记录超 30 天自动淘汰，待认领 queued 消息跨过 expiresAt 自动淘汰
  data.items[0].completedAt = new Date(0).toISOString();
  data.items[0].deliveredAt = new Date(0).toISOString();
  const qEntry = data.items.find((it: { id: string }) => it.id === queuedExpiring.id);
  qEntry.expiresAt = new Date(0).toISOString();
  fs.writeFileSync(file, JSON.stringify(data));
  const remaining = await box.list();
  assert.equal(remaining.some((it) => it.id === first.id), false);
  assert.equal(remaining.some((it) => it.id === queuedExpiring.id), false);
});

test("CLI 在执行期间独占条目，失败保留，成功才标记送达", async (t) => {
  const box = new ContextMailbox(temporary(t), builtinHost);
  const item = await box.enqueue(message, "web");
  await assert.rejects(box.resume(item.id, async () => { throw new Error("failure"); }));
  assert.equal((await box.list())[0].status, "needs_review");
  const result = await box.resume(item.id, async () => {
    assert.equal(await box.claim(target, "mcp"), null);
    await assert.rejects(box.cancel(item.id));
  }, { allowReviewRetry: true });
  assert.equal(result.status, "delivered");
});

async function serve(t: TestContext, server: http.Server, dir: string) {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = `http://127.0.0.1:${address.port}`;
  writeRuntimeInfo(dir, { pid: process.pid, bindAddress: "127.0.0.1", port: address.port,
    url, mcpEndpoint: url + "/mcp", startedAt: new Date().toISOString() });
  return url;
}
async function fixture(t: TestContext) {
  const dir = temporary(t);
  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: dir, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir), metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const config = new McpConfigStore(dir);
  const { server, mcpGateway } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: config,
    serveStatic: false,
    userHome: dir,
    dataDir: dir,
    stdioEntryPath: path.join(dir, "mcp.mjs"),
  });
  const url = await serve(t, server, dir);
  return { dir, url, mailbox, mcpGateway, config };
}
async function bridge(dir: string) {
  const outfile = path.join(dir, "hook-bridge.mjs");
  await build({ entryPoints: ["server/hook-bridge.ts"], outfile, bundle: true, platform: "node", format: "esm" });
  return (client: Harness, event: HookEvent | undefined, input: object) => new Promise<unknown>((resolve, reject) => {
    const child = execFile(process.execPath, [outfile, `--harness=${client}`, `--data-dir=${dir}`, ...(event ? [`--event=${event}`] : [])],
      { timeout: 4500 }, (err, stdout, stderr) => {
        if (err || stderr) return reject(err || Error(stderr));
        try { resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(input));
  });
}

test("三端桥接严格输出、Stop 重入防护、PreInvocation 轮次门控和下一轮兜底", async (t) => {
  const { dir, mailbox } = await fixture(t);
  const run = await bridge(dir);
  for (const client of ["codex", "claude", "antigravity"] as const) {
    const agy = client === "antigravity";
    const input = agy ? { conversationId: "thread-1" } : client === "claude" ? { session_id: "thread-1" } : { thread_id: "thread-1" };
    const prefix = agy ? "conversation://" : client === "claude" ? "claude://sessions/" : "codex://threads/";
    const msg = { ...message, targetSource: client, targetConversationId: prefix + "thread-1" };
    const first = await mailbox.enqueue(msg, "web");
    assert.deepEqual(await run(client, "stop", { ...input, stop_hook_active: true, continuationActive: true }), {});
    assert.deepEqual(await run(client, "stop", input), { decision: agy ? "continue" : "block", reason: mailText(first) });
    const second = await mailbox.enqueue({ ...msg, deliveryMode: "next_prompt" }, "web");
    assert.deepEqual(await run(client, "stop", input), {});
    if (agy) {
      assert.deepEqual(await run(client, "pre_invocation", { ...input, invocationNum: 1 }), {});
      assert.deepEqual(await run(client, "pre_invocation", { ...input, invocationNum: 0 }), {
        injectSteps: [{ systemMessage: { systemMessage: mailText(second) } }], terminationBehavior: "",
      });
      const omittedZero = await mailbox.enqueue({ ...msg, deliveryMode: "next_prompt" }, "web");
      assert.deepEqual(await run(client, "pre_invocation", input), {
        injectSteps: [{ systemMessage: { systemMessage: mailText(omittedZero) } }], terminationBehavior: "",
      });
    } else {
      assert.deepEqual(await run(client, undefined, { ...input, hook_event_name: "UserPromptSubmit" }), {
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: mailText(second) },
      });
    }
    assert.deepEqual(await run(client, "stop", input), {});
  }
});

test("桥接离线、错误 PID 和 HTTP 无响应时静默退出", async (t) => {
  const dir = temporary(t);
  const run = await bridge(dir);
  assert.deepEqual(await run("codex", "stop", target), {});
  fs.writeFileSync(path.join(dir, "runtime.json"), JSON.stringify({ pid: -1, mcpEndpoint: "http://127.0.0.1:1234/mcp" }));
  assert.deepEqual(await run("codex", "stop", target), {});
  let reached = false;
  await serve(t, http.createServer(() => { reached = true; }), dir);
  const start = Date.now();
  assert.deepEqual(await run("codex", "stop", { thread_id: "one" }), {});
  assert.ok(reached && Date.now() - start < 4000);
});

test("同源人工入口独立于 MCP，默认拒绝外部写入，授权与审计不泄露正文", async (t) => {
  const { url, mailbox, config, mcpGateway } = await fixture(t);
  const post = (path: string, body: object, origin = url) => fetch(url + path, {
    method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  for (const route of ["/api/mailbox/enqueue", "/api/mailbox/resume", "/api/hooks/install", "/api/hooks/claim", "/api/live/update"]) {
    assert.equal((await post(route, message, "https://example.com")).status, 403);
    assert.equal((await post(route, message, "http://localhost:18180")).status, 403);
  }
  const manual = await post("/api/mailbox/enqueue", message);
  assert.equal(manual.status, 200);
  const id = (await manual.json() as { id: string }).id;
  assert.equal((await post("/api/mailbox/resume", { id })).status, 400);
  assert.equal((await post("/api/mailbox/cancel", { id })).status, 200);
  await config.updateConfig({ enabled: true, exposedSources: ["codex"] });
  const rpc = async (name: string, args: object) => {
    const res = await post("/mcp", { jsonrpc: "2.0", method: "tools/call", id: 15, params: { name, arguments: args } });
    return (await res.json() as { result: { isError?: boolean; content: { text: string }[] } }).result;
  };
  const askTool = "roamer_ask";
  const askPayload = {
    source: message.targetSource,
    conversationId: message.targetConversationId,
    prompt: message.content,
    waitSec: 0,
  };
  assert.equal((await rpc(askTool, askPayload)).isError, true);
  assert.equal(mcpGateway.getStatus(url).telemetry.blockedCalls, 1);
  assert.ok(!mcpGateway.getStatus(url).effectiveTools.some((tool) => tool.name === askTool));
  await post("/api/mcp/config", { allowInjection: true }).then(async (res) => {
    // 配置使用 PATCH，POST 不生效。
    assert.equal(res.status, 404);
  });
  const res = await fetch(url + "/api/mcp/config", { method: "PATCH", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ allowInjection: true }) });
  assert.equal(res.status, 200);
  assert.equal((await rpc(askTool, { ...askPayload, source: "claude" })).isError, true);
  assert.equal((await rpc(askTool, askPayload)).isError, undefined);
  const pulled = await rpc("roamer_standby", {
    mode: "check",
    source: target.targetSource,
    conversationId: target.targetConversationId,
  });
  assert.equal(JSON.parse(pulled.content[0].text).item.content, message.content);
  assert.equal(await mailbox.claim(target, "stop"), null);
  assert.ok(!JSON.stringify(mcpGateway.getStatus(url).telemetry).includes(message.content));
});

for (const source of ["codex", "claude", "antigravity"] as const) {
  test(`${source} 全局 Hook 合并、预览过期、备份和无损卸载`, async (t) => {
    const home = temporary(t);
    const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: false };
    fs.writeFileSync(launch.entry, "");
    const input = { harness: source, scope: "global" };
    const preview = await configureHooks(input, launch, "install", false, home, builtinHost);
    const file = preview.files[0].path;
    assert.equal(fs.existsSync(file), false);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const user = { type: "command", command: "my existing hook" };
    const previous = { plugins: ["a"], hooks: { Stop: [{ hooks: [user] }] }, mcpServers: { custom: { command: "keep" } } };
    fs.writeFileSync(file, JSON.stringify(previous));
    const toml = "# original\r\n[features]\r\nother = true\r\ncodex_hooks = false # user setting\r\n[mcp_servers.x]\r\ncommand='tool'\r\n";
    if (source === "codex") fs.writeFileSync(preview.files[1].path, toml);
    await assert.rejects(() => configureHooks({ ...input, revision: preview.revision }, launch, "install", true, home, builtinHost), /预览/);
    const change = async (action: "install" | "uninstall") => {
      const plan = await configureHooks(input, launch, action, false, home, builtinHost);
      return await configureHooks({ ...input, revision: plan.revision }, launch, action, true, home, builtinHost);
    };
    const installed = await change("install");
    assert.match(installed.files[0].diff, /hook-bridge\.(?:mjs|cmd)/);
    assert.equal(fs.readFileSync(installed.files[0].backup!, "utf8"), JSON.stringify(previous));
    if (source === "codex") assert.match(fs.readFileSync(installed.files[1].path, "utf8"), /codex_hooks = true/);
    assert.ok((await change("install")).files.every((f) => !f.diff && !f.backup));
    const removed = await change("uninstall");
    assert.ok(removed.files[0].backup?.endsWith(".bak"));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), previous);
    if (source === "codex") assert.equal(fs.readFileSync(installed.files[1].path, "utf8"), toml);
    assert.ok((await change("uninstall")).files.every((f) => !f.diff));
  });
}

test("工作区白名单、允许工作区目录联接与异常 JSON 拒绝写入", async (t) => {
  const home = temporary(t);
  const workspace = temporary(t);
  const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: true };
  const input = { harness: "codex", scope: "workspace", workspace };
  const plan = await configureHooks(input, launch, "install", false, home, builtinHost);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].path, path.join(workspace, ".codex/hooks.json"));
  if (process.platform === "win32") {
    assert.match(plan.files[0].snippet, /cmd\.exe \/d \/c .*hook-bridge\.cmd/);
  } else {
    assert.match(plan.files[0].snippet, /ELECTRON_RUN_AS_NODE/);
  }
  assert.doesNotMatch(plan.files[0].snippet, /powershell\.exe/i);
  await assert.rejects(() => configureHooks({ ...input, workspace: "../" }, launch, "install", false, home, builtinHost));
  const linkedCodex = path.join(workspace, "linked-codex");
  fs.mkdirSync(linkedCodex);
  fs.symlinkSync(linkedCodex, path.join(workspace, ".codex"), "junction");
  const linkedPlan = await configureHooks(input, launch, "install", false, home, builtinHost);
  assert.equal(linkedPlan.files.length, 1);
  fs.mkdirSync(path.join(workspace, ".agents"));
  fs.writeFileSync(path.join(workspace, ".agents/hooks.json"), "{not json}");
  await assert.rejects(() => configureHooks({ ...input, harness: "antigravity" }, launch, "install", false, home, builtinHost));
});

test("Codex 首次安装和已有 true、空表、末尾无换行时卸载均保留原值", async (t) => {
  const home = temporary(t);
  const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: false };
  fs.writeFileSync(launch.entry, "");
  const options = { harness: "codex", scope: "global" };
  const commit = async (action: "install" | "uninstall") => {
    const { revision } = await configureHooks(options, launch, action, false, home, builtinHost);
    return await configureHooks({ ...options, revision }, launch, action, true, home, builtinHost);
  };
  const file = (await commit("install")).files[1].path;
  assert.match(fs.readFileSync(file, "utf8"), /codex_hooks = true/);
  await commit("uninstall");
  assert.equal(fs.readFileSync(file, "utf8"), "");
  for (const initial of ["[features]\nhooks = false # canonical\n", "[features]\nhooks = true\n", "[features]\ncodex_hooks = true\n", "[features]", "[mcp_servers.demo]\ncommand = 'example'", "# note\n"]) {
    fs.writeFileSync(file, initial);
    await commit("install");
    await commit("uninstall");
    assert.equal(fs.readFileSync(file, "utf8"), initial);
  }
});

test("损坏的信箱不被覆盖，超时的 Hook 不会消费条目", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir, builtinHost);
  await box.enqueue(message, "web");
  assert.equal(await box.claim(target, "stop", () => false), null);
  assert.equal((await box.list())[0].status, "queued");
  fs.writeFileSync(path.join(dir, "mailbox.json"), "{incomplete");
  await assert.rejects(box.enqueue(message, "web"));
  assert.equal(fs.readFileSync(path.join(dir, "mailbox.json"), "utf8"), "{incomplete");
});

test("缺失 chainId 的停笔续传沿用近期唤醒链防循环，支持 Windows .cmd CLI 与 cmd 桥接命令", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir, builtinHost);
  const seed = await box.enqueue(message, "web");
  assert.ok(await box.claim(target, "stop"));
  const hop1 = await box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp");
  assert.equal(hop1.chainId, seed.chainId);
  assert.equal(hop1.hopCount, 1);
  const hop2 = await box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp");
  assert.equal(hop2.chainId, seed.chainId);
  assert.equal(hop2.hopCount, 2);
  const hop3 = await box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp");
  assert.equal(hop3.chainId, seed.chainId);
  assert.equal(hop3.status, "paused_hop_limit");

  if (process.platform === "win32") {
    const binDir = path.join(dir, "npm-bin");
    const entry = path.join(binDir, "node_modules", "@openai", "codex", "bin", "codex.js");
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "console.log('ok');\n");
    fs.writeFileSync(
      path.join(binDir, "codex.cmd"),
      `@ECHO off\r\n"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
    );
    const resolved = resolveCliCommand("codex", binDir, builtinHost);
    assert.ok(resolved);
    assert.equal(resolved.command, process.execPath);
    assert.deepEqual(resolved.prefixArgs, [entry]);

    const { dir: srvDir, mailbox: srvBox } = await fixture(t);
    const dataSubDir = path.join(srvDir, "会话漫游机 数据");
    fs.mkdirSync(dataSubDir, { recursive: true });
    fs.copyFileSync(path.join(srvDir, "runtime.json"), path.join(dataSubDir, "runtime.json"));
    const outfile = path.join(srvDir, "hook-bridge.mjs");
    await build({ entryPoints: ["server/hook-bridge.ts"], outfile, bundle: true, platform: "node", format: "esm" });
    const launch = { dataDir: dataSubDir, entry: outfile, executable: process.execPath, electron: true };

    // 预置旧版 hook-bridge.mjs 格式，验证可识别并无损升级为 hook-bridge.cmd
    const hooksFile = path.join(srvDir, ".codex", "hooks.json");
    fs.mkdirSync(path.dirname(hooksFile), { recursive: true });
    fs.writeFileSync(
      hooksFile,
      JSON.stringify({
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: 'set "ELECTRON_RUN_AS_NODE=1" && "old.exe" "hook-bridge.mjs" --chat-roamer-mailbox --harness=codex --event=stop', timeout: 5 }] }],
          UserPromptSubmit: [{ hooks: [{ type: "command", command: 'set "ELECTRON_RUN_AS_NODE=1" && "old.exe" "hook-bridge.mjs" --chat-roamer-mailbox --harness=codex --event=user_prompt_submit', timeout: 5 }] }],
        },
      }),
      "utf8",
    );

    const preview = await configureHooks({ harness: "codex", scope: "workspace", workspace: srvDir }, launch, "install", false, dir, builtinHost);
    const installed = await configureHooks(
      { harness: "codex", scope: "workspace", workspace: srvDir, revision: preview.revision },
      launch,
      "install",
      true,
      dir, builtinHost,
    );
    const wrapperPath = windowsHookWrapperPath(dataSubDir);
    const wrapperText = fs.readFileSync(wrapperPath, "utf8");
    assert.match(wrapperText, /chcp 65001 >nul/);
    assert.match(wrapperText, /ELECTRON_RUN_AS_NODE=1/);
    assert.doesNotMatch(installed.files[0].snippet, /powershell\.exe/i);

    const hookGroup = JSON.parse(installed.files[0].snippet) as {
      hooks: {
        Stop: Array<{ hooks: Array<{ command: string }> }>;
        UserPromptSubmit: Array<{ hooks: Array<{ command: string }> }>;
      };
    };
    const stopCmd = hookGroup.hooks.Stop[0].hooks[0].command;
    const promptCmd = hookGroup.hooks.UserPromptSubmit[0].hooks[0].command;
    assert.ok(stopCmd.startsWith("cmd.exe /d /c "));
    assert.ok(stopCmd.includes("hook-bridge.cmd"));

    const runShell = (file: string, shellArgs: string[], stdinObj: object) =>
      new Promise<string>((resolve, reject) => {
        const child = execFile(
          file,
          shellArgs,
          { timeout: 4500, ...(file === "cmd.exe" ? { windowsVerbatimArguments: true } : {}) },
          (err, out, stderr) => {
            if (err || stderr) return reject(err || Error(stderr));
            resolve(out);
          },
        );
        child.stdin?.end(JSON.stringify(stdinObj));
      });

    for (const [idx, [shellBin, mkArgs]] of (
      [
        ["cmd.exe", (c: string) => ["/C", c]],
        ["cmd.exe", (c: string) => ["/C", `"${c}"`]],
        ["powershell.exe", (c: string) => ["-NoProfile", "-NonInteractive", "-Command", c]],
      ] as const
    ).entries()) {
      const convId = `thread-${idx + 1}`;
      const stopItem = await srvBox.enqueue({ ...message, targetConversationId: convId }, "web");
      const stopOut = await runShell(shellBin, [...mkArgs(stopCmd)], { session_id: convId });
      assert.deepEqual(JSON.parse(stopOut), { decision: "block", reason: mailText(stopItem) });

      const promptItem = await srvBox.enqueue(
        { ...message, targetConversationId: convId, deliveryMode: "next_prompt" },
        "web",
      );
      const promptOut = await runShell(shellBin, [...mkArgs(promptCmd)], {
        session_id: convId,
        hook_event_name: "UserPromptSubmit",
      });
      assert.deepEqual(JSON.parse(promptOut), {
        hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: mailText(promptItem) },
      });
    }

    const uninstallPreview = await configureHooks({ harness: "codex", scope: "workspace", workspace: srvDir }, launch, "uninstall", false, dir, builtinHost);
    await configureHooks(
      { harness: "codex", scope: "workspace", workspace: srvDir, revision: uninstallPreview.revision },
      launch,
      "uninstall",
      true,
      dir, builtinHost,
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile, "utf8")), {});
  }
});

test("结构化 references、来源标签与目标标题持久化和 mailText 混合投影", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir, builtinHost);
  const plain = await box.enqueue(message, "web");
  assert.ok(!mailText(plain).includes("【参考对话索引"));

  const enriched = await box.enqueue(
    {
      ...message,
      originLabel: "来自 Antigravity",
      targetTitle: "跨端接口联调",
      references: [
        {
          source: "codex",
          conversationId: "thread-9",
          title: "重构方案讨论",
          turns: [3, 1, 3],
          summary: "确认改为混合引用传递",
        },
      ],
    },
    "web",
  );
  assert.equal(enriched.originLabel, "来自 Antigravity");
  assert.equal(enriched.targetTitle, "跨端接口联调");
  assert.deepEqual(enriched.references?.[0].turns, [1, 3]);
  const text = mailText(enriched);
  assert.match(text, /【会话漫游机 \/ 来自 Antigravity】/);
  assert.match(text, /【参考对话索引/);
  assert.match(text, /roamer_read/);
  assert.match(text, /source="codex", conversationId="thread-9", turns=\[1,3\]/);
  assert.match(text, /摘要：确认改为混合引用传递/);
});

test("三端全局一键连接（MCP + Hook）、端口同步与安全卸载", async (t) => {
  const home = temporary(t);
  const launch = {
    dataDir: home,
    entry: path.join(home, "hook-bridge.mjs"),
    stdioEntry: path.join(home, "mcp.mjs"),
    executable: process.execPath,
    electron: false,
  };
  fs.writeFileSync(launch.entry, "");
  fs.writeFileSync(launch.stdioEntry, "");

  // 预置无关配置，确保合并与卸载不会破坏用户原有键值
  fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".codex", "config.toml"),
    '[mcp_servers.existing]\ncommand = "echo"\n',
    "utf8",
  );
  fs.writeFileSync(
    path.join(home, ".claude.json"),
    JSON.stringify({ theme: "dark", mcpServers: { other: { command: "noop" } } }, null, 2),
    "utf8",
  );
  fs.mkdirSync(path.join(home, ".gemini", "config"), { recursive: true });
  fs.writeFileSync(
    path.join(home, ".gemini", "config", "mcp_config.json"),
    JSON.stringify({ mcpServers: { custom: { url: "http://127.0.0.1:9999/mcp" } } }, null, 2),
    "utf8",
  );

  const initialStatus = await inspectClientConnections(home, builtinHost);
  assert.equal(initialStatus.codex.connected, false);
  assert.equal(initialStatus.claude.connected, false);
  assert.equal(initialStatus.antigravity.connected, false);

  const endpoint1 = "http://127.0.0.1:18180/mcp";
  for (const client of ["codex", "claude", "antigravity"] as const) {
    const res = await connectClientGlobal(client, launch, endpoint1, "install", home, builtinHost);
    assert.equal(res.clients[client].configState, "valid");
    assert.equal(res.clients[client].hookState, "valid");
    assert.equal(res.clients[client].configured, true);
    assert.equal(res.clients[client].connected, false, "仅写入配置无活跃会话时 connected 必须为 false");
  }

  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.chat-roamer\]/);
  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /--client=codex/);
  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.existing\]/);
  const claudeJson1 = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
  const stagedBridge = path.join(path.resolve(home), "mcp-bridge.mjs");
  assert.ok(fs.existsSync(stagedBridge), "应同步独立 mcp-bridge.mjs 到数据目录");
  assert.deepEqual(claudeJson1.mcpServers["chat-roamer"], {
    type: "stdio",
    command: process.execPath,
    args: ["--no-warnings", stagedBridge, "--client=claude"],
    env: { ARCHIVE_DATA_DIR: path.resolve(home) },
  });
  assert.equal(claudeJson1.theme, "dark");
  const agyJson1 = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
  assert.deepEqual(agyJson1.mcpServers["chat-roamer"], {
    command: process.execPath,
    args: ["--no-warnings", stagedBridge, "--client=antigravity"],
    env: { ARCHIVE_DATA_DIR: path.resolve(home) },
  });

  const endpoint2 = "http://127.0.0.1:19191/mcp";
  // 反回归验证：若手工被改回旧版 HTTP 直连 URL，巡检必须识别为 drifted（不再保留 syncConnectedMcpEndpoint 兼容回写）
  fs.writeFileSync(
    path.join(home, ".gemini", "config", "mcp_config.json"),
    JSON.stringify({ mcpServers: { custom: { url: "http://127.0.0.1:9999/mcp" }, "chat-roamer": { url: endpoint1 } } }, null, 2),
    "utf8",
  );
  const driftedHttp = await inspectClientConnections(home, builtinHost, { expectedLaunch: launch, expectedEndpoint: endpoint2 });
  assert.equal(driftedHttp.antigravity.viewStatus, "drifted");

  // 卸载全部客户端后配置与连接状态均回落为 false，且保留无关键值
  for (const client of ["codex", "claude", "antigravity"] as const) {
    const res = await connectClientGlobal(client, launch, endpoint2, "uninstall", home, builtinHost);
    assert.equal(res.clients[client].configured, false);
    assert.equal(res.clients[client].connected, false);
  }
  assert.doesNotMatch(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /chat-roamer/);
  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.existing\]/);
  const claudeAfter = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
  assert.equal(claudeAfter.mcpServers["chat-roamer"], undefined);
  assert.deepEqual(claudeAfter.mcpServers.other, { command: "noop" });
  const agyAfter = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
  assert.equal(agyAfter.mcpServers["chat-roamer"], undefined);
  assert.deepEqual(agyAfter.mcpServers.custom, { url: "http://127.0.0.1:9999/mcp" });
});

test("HTTP 接口 /api/clients/status、/api/clients/connect 与 /api/system/active-tasks", async (t) => {
  const dir = temporary(t);
  const home = temporary(t);
  fs.writeFileSync(path.join(home, "hook-bridge.mjs"), "");
  fs.writeFileSync(path.join(home, "mcp.mjs"), "");
  const codexHome = path.join(dir, "codex");
  const activeThreadId = "01a26daa-c495-7c61-9ac2-d790ad8c7777";
  const rolloutDir = path.join(codexHome, "sessions", "2026", "12", "14");
  fs.mkdirSync(rolloutDir, { recursive: true });
  const nowIso = new Date().toISOString();
  fs.writeFileSync(
    path.join(rolloutDir, `rollout-2026-12-14T12-00-00-${activeThreadId}.jsonl`),
    [
      JSON.stringify({ timestamp: nowIso, type: "session_meta", payload: { id: activeThreadId, cwd: dir } }),
      JSON.stringify({ timestamp: nowIso, type: "event_msg", payload: { type: "item_completed", item: { type: "UserMessage", content: [{ type: "text", text: "正在写代码" }] } } }),
    ].join("\n"),
    "utf-8",
  );

  const registry = new SourcePluginRegistry([], {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir, registry.pluginHost);
  const config = new McpConfigStore(dir);
  const { server } = createArchiveHttpServerWithContext({
    registry,
    mailbox,
    mcpConfigStore: config,
    serveStatic: false,
    userHome: home,
    dataDir: dir,
    stdioEntryPath: path.join(home, "mcp.mjs"),
  });
  const url = await serve(t, server, dir);

  // C3 防回归断言：空队列下，即使外部独立打开的 Codex 正在写会话文件，漫游机自身无托管任务也不得误报 busy: true
  const emptyQueueProbeRes = await fetch(`${url}/api/system/active-tasks`);
  assert.equal(emptyQueueProbeRes.status, 200);
  const emptyQueueProbe = (await emptyQueueProbeRes.json()) as ActiveTaskProbe;
  assert.equal(emptyQueueProbe.pendingQueueCount, 0);
  assert.equal(emptyQueueProbe.busy, false);
  assert.equal(emptyQueueProbe.runningConversations.length, 0);

  // Hook 预览必须使用注入的 userHome 与 dataDir，绝不落回真实用户主目录
  const hookPreviewRes = await fetch(`${url}/api/hooks/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ harness: "codex", scope: "global", action: "install" }),
  });
  assert.equal(hookPreviewRes.status, 200);
  const hookPreview = (await hookPreviewRes.json()) as { files: Array<{ path: string; snippet: string }> };
  assert.ok(hookPreview.files[0]?.path.startsWith(home));
  if (process.platform === "win32") {
    assert.ok(hookPreview.files[0]?.snippet.replaceAll("\\\\", "\\").includes(dir));
  }

  // Antigravity IDE (desktop) 会话不得走 CLI resume
  const agyDesktopMail = await mailbox.enqueue(
    {
      targetSource: "antigravity",
      targetConversationId: "875fe95d-a797-4c7c-9fbd-2c1e0c194596",
      targetClientChannel: "desktop",
      content: "测试禁止 IDE 走 CLI",
    },
    "web",
  );
  const resumeAgyRes = await fetch(`${url}/api/mailbox/resume`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ id: agyDesktopMail.id, confirmed: true }),
  });
  assert.equal(resumeAgyRes.status, 400);
  assert.match(((await resumeAgyRes.json()) as { error: string }).error, /Antigravity IDE/);
  await mailbox.cancel(agyDesktopMail.id);

  const statusRes = await fetch(`${url}/api/clients/status`);
  assert.equal(statusRes.status, 200);
  const statusData = (await statusRes.json()) as ClientConnectionsResponse;
  assert.equal(statusData.clients.codex.connected, false);
  assert.equal(statusData.clients.claude.connected, false);
  assert.equal(statusData.clients.antigravity.connected, false);

  const connectRes = await fetch(`${url}/api/clients/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ harness: "claude", action: "install" }),
  });
  assert.equal(connectRes.status, 200);
  const connected = (await connectRes.json()) as { clients: ClientConnectionsResponse["clients"] };
  assert.equal(connected.clients.claude.configured, true);
  assert.equal(connected.clients.claude.connected, false);

  await mailbox.enqueue(message, "web");
  const probeRes = await fetch(`${url}/api/system/active-tasks`);
  assert.equal(probeRes.status, 200);
  const probe = (await probeRes.json()) as ActiveTaskProbe;
  assert.equal(probe.busy, true);
  assert.equal(probe.pendingQueueCount, 1);
  assert.ok(Array.isArray(probe.runningConversations));
});

const firstEndpoint = "http://127.0.0.1:18180/mcp";
const nextEndpoint = "http://127.0.0.1:19191/mcp";

function connectionHome(t: TestContext) {
  const home = temporary(t);
  const launch = {
    dataDir: home,
    entry: path.join(home, "hook-bridge.mjs"),
    stdioEntry: path.join(home, "mcp.mjs"),
    executable: process.execPath,
    electron: false,
  };
  fs.writeFileSync(launch.entry, "");
  fs.writeFileSync(launch.stdioEntry, "");
  const config = path.join(home, ".gemini", "config");
  const hooks = path.join(config, "hooks.json");
  const mcp = path.join(config, "mcp_config.json");
  const connect = (action: "install" | "uninstall") => connectClientGlobal("antigravity", launch, firstEndpoint, action, home, builtinHost);
  return { home, launch, config, hooks, mcp, connect };
}

function checkHardLinkPair(a: string, b: string) {
  const initial = fs.statSync(a, { bigint: true });
  return () => {
    for (const file of [a, b]) {
      const stat = fs.statSync(file, { bigint: true });
      assert.equal(stat.dev, initial.dev);
      assert.equal(stat.ino, initial.ino);
      assert.equal(stat.nlink, 2n);
    }
    assert.deepEqual(fs.readFileSync(a), fs.readFileSync(b));
  };
}

test("全局连接保留 CC-Switch 零字节硬链接，重新同步和卸载均不换 inode", async (t) => {
  const { home, launch, config, mcp, connect } = connectionHome(t);
  const managed = path.join(home, ".cc-switch", "profiles", "active", "mcp_config.json");
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(managed, "");
  fs.linkSync(managed, mcp);
  const verify = checkHardLinkPair(managed, mcp);
  const entry = () => JSON.parse(fs.readFileSync(managed, "utf8")).mcpServers["chat-roamer"];
  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.configured, true);
  assert.equal(installed.clients.antigravity.connected, false);
  assert.equal(installed.backups.length, 1);
  assert.equal(fs.statSync(installed.backups[0]).size, 0);
  verify();
  assert.equal(entry().command, process.execPath);
  assert.ok(Array.isArray(entry().args) && entry().args.includes("--client=antigravity"));
  const resynced = await connectClientGlobal("antigravity", launch, nextEndpoint, "install", home, builtinHost);
  assert.equal(resynced.clients.antigravity.configured, true);
  assert.equal(resynced.clients.antigravity.connected, false);
  verify();
  const uninstalled = await connect("uninstall");
  assert.equal(uninstalled.clients.antigravity.configured, false);
  assert.equal(uninstalled.clients.antigravity.connected, false);
  verify();
  assert.equal(entry(), undefined);
});

test("全局连接保留目录联接，备份统一隔离在数据目录 backups 下并合并空白 JSON", async (t) => {
  const { home, launch, config, hooks, mcp, connect } = connectionHome(t);
  const real = path.join(home, "dotfiles", "gemini");
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(path.dirname(config));
  fs.symlinkSync(real, config, "junction");
  fs.writeFileSync(hooks, "\uFEFF \r\n\t");
  fs.writeFileSync(mcp, " \n\t ");
  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.configured, true);
  assert.equal(installed.clients.antigravity.connected, false);
  assert.equal(installed.backups.length, 2);
  const expectedBackupDir = path.join(path.resolve(launch.dataDir), "backups", "antigravity");
  for (const backup of installed.backups) assert.equal(path.dirname(backup), expectedBackupDir);
  assert.equal(fs.readFileSync(installed.backups[0], "utf8"), "\uFEFF \r\n\t");
  assert.equal(fs.readFileSync(hooks, "utf8")[0], "\uFEFF");
  assert.equal(JSON.parse(fs.readFileSync(mcp, "utf8")).mcpServers["chat-roamer"].command, process.execPath);
  await connect("uninstall");
  assert.ok(fs.lstatSync(config).isSymbolicLink());
  assert.equal(fs.realpathSync.native(config), real);
  assert.ok(fs.readdirSync(real).every((name) => !name.endsWith(".tmp") && !name.endsWith(".bak")));
});

test("全局连接允许用户主目录外 dotfiles 目录联接，但拒绝悬空目录联接", async (t) => {
  const { home, launch, config, connect } = connectionHome(t);
  const outside = temporary(t);
  const externalFile = path.join(outside, "mcp_config.json");
  fs.writeFileSync(externalFile, "{}");
  fs.mkdirSync(path.dirname(config));
  fs.symlinkSync(outside, config, "junction");
  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.configured, true);
  assert.equal(installed.clients.antigravity.connected, false);
  assert.equal(
    installed.backups[0],
    path.join(path.resolve(launch.dataDir), "backups", "antigravity", ".gemini__config__mcp_config.json.bak"),
  );
  assert.ok(JSON.parse(fs.readFileSync(externalFile, "utf8")).mcpServers["chat-roamer"]);
  await connect("uninstall");
  fs.unlinkSync(config);
  fs.symlinkSync(path.join(home, "missing"), config, "junction");
  await assert.rejects(() => connect("install"), /\.gemini\/config\/hooks\.json.*悬空/);
});

test("全局文件符号链接指向普通文件、硬链接及外部 dotfiles 时保链，仅在隔离备份目录生成单一滚动备份并拒绝悬空", async (t) => {
  const { home, launch, config, hooks, mcp, connect } = connectionHome(t);
  const outside = temporary(t);
  fs.mkdirSync(config, { recursive: true });
  const real = path.join(home, "dotfiles");
  fs.mkdirSync(real);
  const realHook = path.join(real, "hook-data");
  const realMcp = path.join(real, "mcp-data");
  fs.writeFileSync(realHook, "{}");
  fs.writeFileSync(realMcp, "{}");
  try {
    fs.symlinkSync(realHook, hooks, "file");
  } catch (err) {
    if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    t.skip("此 Windows 账户没有创建文件符号链接的权限");
    return;
  }
  fs.symlinkSync(realMcp, mcp, "file");
  const alias = path.join(real, "second-name");
  fs.linkSync(realMcp, alias);
  const verify = checkHardLinkPair(alias, realMcp);
  const installed = await connect("install");
  assert.ok(installed.clients.antigravity.configured);
  assert.equal(installed.clients.antigravity.connected, false);
  const expectedBackupDir = path.join(path.resolve(launch.dataDir), "backups", "antigravity");
  assert.ok(installed.backups.every((file) => path.dirname(file) === expectedBackupDir && file.endsWith(".bak")));
  assert.match(fs.readFileSync(realHook, "utf8"), /hook-bridge\.(?:mjs|cmd)/);
  verify();
  assert.equal(JSON.parse(fs.readFileSync(alias, "utf8")).mcpServers["chat-roamer"].command, process.execPath);
  verify();
  await connect("uninstall");
  verify();
  assert.equal(fs.readlinkSync(hooks), realHook);
  assert.equal(fs.readlinkSync(mcp), realMcp);
  assert.deepEqual(JSON.parse(fs.readFileSync(realHook, "utf8")), {});
  assert.equal(fs.readdirSync(real).filter((f) => f.endsWith(".bak")).length, 0);
  assert.equal(fs.readdirSync(expectedBackupDir).filter((f) => f.endsWith(".bak")).length, 2);
  fs.unlinkSync(mcp);
  fs.symlinkSync(path.join(real, "missing"), mcp, "file");
  await assert.rejects(() => connect("install"), /mcp_config\.json.*悬空/);
  fs.unlinkSync(mcp);
  const external = path.join(outside, "external.json");
  fs.writeFileSync(external, "{}");
  fs.symlinkSync(external, mcp, "file");
  const extInstalled = await connect("install");
  assert.ok(extInstalled.clients.antigravity.configured);
  assert.equal(extInstalled.clients.antigravity.connected, false);
  assert.ok(JSON.parse(fs.readFileSync(external, "utf8")).mcpServers["chat-roamer"]);
});

test("全局连接在 MCP 预检失败时不创建或更改 Hook、备份及临时文件", async (t) => {
  const { config, mcp, hooks, connect } = connectionHome(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(mcp, "{incomplete");
  await assert.rejects(() => connect("install"), /mcp_config\.json.*JSON/);
  assert.deepEqual(fs.readdirSync(config), ["mcp_config.json"]);
  const original = '{"keep": true}';
  fs.writeFileSync(hooks, original);
  fs.writeFileSync(mcp, Buffer.from([0xff, 0xfe]));
  await assert.rejects(() => connect("install"), /mcp_config\.json.*UTF-8/);
  fs.truncateSync(mcp, 4 * 1024 * 1024 + 1);
  await assert.rejects(() => connect("install"), /mcp_config\.json.*4 MB/);
  fs.unlinkSync(mcp);
  fs.mkdirSync(mcp);
  await assert.rejects(() => connect("install"), /mcp_config\.json.*普通文件/);
  assert.equal(fs.readFileSync(hooks, "utf8"), original);
  assert.deepEqual(fs.readdirSync(config).sort(), ["hooks.json", "mcp_config.json"]);
});

test("工作区允许硬链接保 inode 写入，全局预览后内容变更须重新预览", async (t) => {
  const { home, launch, config, hooks } = connectionHome(t);
  const workspace = temporary(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(hooks, "{}");
  fs.mkdirSync(path.join(workspace, ".agents"));
  const wsHooks = path.join(workspace, ".agents", "hooks.json");
  fs.linkSync(hooks, wsHooks);
  const verify = checkHardLinkPair(hooks, wsHooks);
  const input = { harness: "antigravity", scope: "workspace", workspace };
  const wsPreview = await configureHooks(input, launch, "install", false, home, builtinHost);
  const wsCommitted = await configureHooks({ ...input, revision: wsPreview.revision }, launch, "install", true, home, builtinHost);
  assert.ok(
    wsCommitted.files[0].backup?.startsWith(path.join(path.resolve(launch.dataDir), "backups", "antigravity")) &&
      wsCommitted.files[0].backup?.endsWith(".bak"),
  );
  verify();
  const global = { harness: "antigravity", scope: "global" };
  const { revision } = await configureHooks(global, launch, "install", false, home, builtinHost);
  fs.writeFileSync(hooks, '{"changed":true}');
  await assert.rejects(() => configureHooks({ ...global, revision }, launch, "install", true, home, builtinHost), /重新预览/);
  assert.equal(fs.readFileSync(hooks, "utf8"), '{"changed":true}');
});

test("Codex 全局连接对共用的硬链接 TOML 只保留单一滚动备份，卸载保留原有开关", async (t) => {
  const { home, launch } = connectionHome(t);
  const toml = path.join(home, ".codex", "config.toml");
  const alias = path.join(home, "managed.toml");
  fs.mkdirSync(path.dirname(toml));
  const original = "[features]\nhooks = false # keep\n";
  fs.writeFileSync(alias, original);
  fs.linkSync(alias, toml);
  const verify = checkHardLinkPair(toml, alias);
  const installed = await connectClientGlobal("codex", launch, firstEndpoint, "install", home, builtinHost);
  assert.equal(installed.backups.length, 1);
  assert.ok(
    installed.backups[0].startsWith(path.join(path.resolve(launch.dataDir), "backups", "codex")) &&
      installed.backups[0].endsWith(".bak"),
  );
  assert.equal(fs.readFileSync(installed.backups[0], "utf8"), original);
  assert.ok(installed.clients.codex.configured);
  assert.equal(installed.clients.codex.connected, false);
  verify();
  assert.match(fs.readFileSync(alias, "utf8"), /--client=codex/);
  verify();
  await connectClientGlobal("codex", launch, nextEndpoint, "uninstall", home, builtinHost);
  assert.equal(fs.readFileSync(alias, "utf8"), original);
  verify();
});
