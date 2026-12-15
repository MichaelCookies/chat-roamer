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
  syncConnectedMcpEndpoint,
  windowsHookWrapperPath,
} from "../server/hook-config";
import { resolveCliCommand } from "../server/context-cli";
import { createArchiveHttpServerWithContext } from "../server/index";
import { ContextMailbox, mailText, normalizeCwd } from "../server/mailbox";
import { McpConfigStore } from "../server/mcp-config";
import { LocalMetaStore } from "../server/meta-store";
import { BUILTIN_SOURCE_PLUGINS } from "../server/providers/builtin";
import { SourcePluginRegistry } from "../server/providers/registry";
import { SourceConfigStore } from "../server/source-config";
import { writeRuntimeInfo } from "../server/runtime-discovery";
import type { ActiveTaskProbe, ClientConnectionsResponse, Harness, HookEvent } from "../shared/types";

function temporary(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "chat-roamer mail-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }));
  return dir;
}
const target = { targetSource: "codex", targetConversationId: "thread-1" };
const message = { ...target, content: "测试正文", deliveryMode: "wake_on_stop" };

test("信箱持久化、跨实例竞争、深链和 Windows 目录匹配", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir);
  const item = await box.enqueue({ ...message, targetConversationId: "codex://threads/THREAD-1" }, "web");
  assert.equal(item.hopCount, 0);
  assert.equal(item.maxHops, 3);
  assert.equal(new Date(item.expiresAt).getTime() - Date.now() > 86000000, true);
  const other = new ContextMailbox(dir);
  assert.equal((await other.list())[0].id, item.id);
  const all = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    (i % 2 ? box : other).claim(target, i % 2 ? "stop" : "mcp")));
  assert.equal(all.filter(Boolean).length, 1);
  assert.equal((await box.list())[0].status, "delivered");
  await assert.rejects(box.cancel(item.id));
  assert.equal(normalizeCwd("\\\\?\\C:\\WORK\\Test\\"), normalizeCwd("c:/work/test/"));
  assert.equal(normalizeCwd("\\\\?\\UNC\\host\\x\\"), normalizeCwd("//host/X"));
  const workspace = { targetSource: "claude", targetCwd: "C:/work/test/" };
  await other.enqueue({ ...workspace, content: "指令" }, "web");
  assert.equal(await box.claim(workspace, "stop"), null);
  assert.equal(await box.claim({ ...workspace, targetCwd: "c:/work/test2" }, "mcp"), null);
  assert.equal((await box.claim({ ...workspace, targetCwd: "\\\\?\\c:\\work\\TEST" }, "user_prompt_submit"))?.content, "指令");
});

test("唤醒链递增、防重入、到期清理与撤销", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir);
  const first = await box.enqueue(message, "mcp");
  const relay = { ...message, chainId: first.chainId, hopCount: 1 };
  assert.equal((await box.enqueue(relay, "mcp")).hopCount, 2);
  await assert.rejects(box.enqueue({ ...relay, maxHops: 10 }, "mcp"), /maxHops/);
  await assert.rejects(box.enqueue({ ...message, hopCount: 3 }, "mcp"), /maxHops/);
  assert.ok(await box.claim(target, "stop"));
  assert.equal(await box.claim(target, "stop"), null);
  const next = await box.claim(target, "user_prompt_submit");
  assert.ok(next);
  const cancelled = await box.enqueue(message, "web");
  await box.cancel(cancelled.id);
  assert.equal(await box.claim(target, "mcp"), null);
  const file = path.join(dir, "mailbox.json");
  const data = JSON.parse(fs.readFileSync(file, "utf8"));
  data.items[0].expiresAt = new Date(0).toISOString();
  fs.writeFileSync(file, JSON.stringify(data));
  assert.equal((await box.list()).length, 2);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).items.length, 2);
});

test("CLI 在执行期间独占条目，失败保留，成功才标记送达", async (t) => {
  const box = new ContextMailbox(temporary(t));
  const item = await box.enqueue(message, "web");
  await assert.rejects(box.resume(item.id, async () => { throw new Error("failure"); }));
  assert.equal((await box.list())[0].status, "queued");
  const result = await box.resume(item.id, async () => {
    assert.equal(await box.claim(target, "mcp"), null);
    await assert.rejects(box.cancel(item.id));
  });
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
  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: dir, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir), metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir);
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
  const enqueue = "archive_enqueue_context";
  assert.equal((await rpc(enqueue, message)).isError, true);
  assert.equal(mcpGateway.getStatus(url).telemetry.blockedCalls, 1);
  assert.ok(!mcpGateway.getStatus(url).effectiveTools.some((tool) => tool.name === enqueue));
  await post("/api/mcp/config", { allowInjection: true }).then(async (res) => {
    // 配置使用 PATCH，POST 不生效。
    assert.equal(res.status, 404);
  });
  const res = await fetch(url + "/api/mcp/config", { method: "PATCH", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify({ allowInjection: true }) });
  assert.equal(res.status, 200);
  assert.equal((await rpc(enqueue, { ...message, targetSource: "claude" })).isError, true);
  assert.equal((await rpc(enqueue, message)).isError, undefined);
  const pulled = await rpc("archive_pull_context", target);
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
    const preview = await configureHooks(input, launch, "install", false, home);
    const file = preview.files[0].path;
    assert.equal(fs.existsSync(file), false);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const user = { type: "command", command: "my existing hook" };
    const previous = { plugins: ["a"], hooks: { Stop: [{ hooks: [user] }] }, mcpServers: { custom: { command: "keep" } } };
    fs.writeFileSync(file, JSON.stringify(previous));
    const toml = "# original\r\n[features]\r\nother = true\r\ncodex_hooks = false # user setting\r\n[mcp_servers.x]\r\ncommand='tool'\r\n";
    if (source === "codex") fs.writeFileSync(preview.files[1].path, toml);
    await assert.rejects(() => configureHooks({ ...input, revision: preview.revision }, launch, "install", true, home), /预览/);
    const change = async (action: "install" | "uninstall") => {
      const plan = await configureHooks(input, launch, action, false, home);
      return await configureHooks({ ...input, revision: plan.revision }, launch, action, true, home);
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

test("工作区白名单、目录链接与异常 JSON 拒绝写入", async (t) => {
  const home = temporary(t);
  const workspace = temporary(t);
  const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: true };
  const input = { harness: "codex", scope: "workspace", workspace };
  const plan = await configureHooks(input, launch, "install", false, home);
  assert.equal(plan.files.length, 1);
  assert.equal(plan.files[0].path, path.join(workspace, ".codex/hooks.json"));
  if (process.platform === "win32") {
    assert.match(plan.files[0].snippet, /cmd\.exe \/d \/c .*hook-bridge\.cmd/);
  } else {
    assert.match(plan.files[0].snippet, /ELECTRON_RUN_AS_NODE/);
  }
  assert.doesNotMatch(plan.files[0].snippet, /powershell\.exe/i);
  await assert.rejects(() => configureHooks({ ...input, workspace: "../" }, launch, "install", false, home));
  fs.symlinkSync(home, path.join(workspace, ".codex"), "junction");
  await assert.rejects(() => configureHooks(input, launch, "install", false, home), /拒绝/);
  fs.mkdirSync(path.join(workspace, ".agents"));
  fs.writeFileSync(path.join(workspace, ".agents/hooks.json"), "{not json}");
  await assert.rejects(() => configureHooks({ ...input, harness: "antigravity" }, launch, "install", false, home));
});

test("Codex 首次安装和已有 true、空表、末尾无换行时卸载均保留原值", async (t) => {
  const home = temporary(t);
  const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: false };
  fs.writeFileSync(launch.entry, "");
  const options = { harness: "codex", scope: "global" };
  const commit = async (action: "install" | "uninstall") => {
    const { revision } = await configureHooks(options, launch, action, false, home);
    return await configureHooks({ ...options, revision }, launch, action, true, home);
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
  const box = new ContextMailbox(dir);
  await box.enqueue(message, "web");
  assert.equal(await box.claim(target, "stop", () => false), null);
  assert.equal((await box.list())[0].status, "queued");
  fs.writeFileSync(path.join(dir, "mailbox.json"), "{incomplete");
  await assert.rejects(box.enqueue(message, "web"));
  assert.equal(fs.readFileSync(path.join(dir, "mailbox.json"), "utf8"), "{incomplete");
});

test("缺失 chainId 的停笔续传沿用近期唤醒链防循环，支持 Windows .cmd CLI 与 cmd 桥接命令", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir);
  const seed = await box.enqueue(message, "web");
  assert.ok(await box.claim(target, "stop"));
  const hop1 = await box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp");
  assert.equal(hop1.chainId, seed.chainId);
  assert.equal(hop1.hopCount, 1);
  const hop2 = await box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp");
  assert.equal(hop2.chainId, seed.chainId);
  assert.equal(hop2.hopCount, 2);
  await assert.rejects(box.enqueue({ ...message, deliveryMode: "wake_on_stop" }, "mcp"), /maxHops/);

  if (process.platform === "win32") {
    const binDir = path.join(dir, "npm-bin");
    const entry = path.join(binDir, "node_modules", "@openai", "codex", "bin", "codex.js");
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, "console.log('ok');\n");
    fs.writeFileSync(
      path.join(binDir, "codex.cmd"),
      `@ECHO off\r\n"%~dp0\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n`,
    );
    const resolved = resolveCliCommand("codex", binDir);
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

    const preview = await configureHooks({ harness: "codex", scope: "workspace", workspace: srvDir }, launch, "install", false, dir);
    const installed = await configureHooks(
      { harness: "codex", scope: "workspace", workspace: srvDir, revision: preview.revision },
      launch,
      "install",
      true,
      dir,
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

    const uninstallPreview = await configureHooks({ harness: "codex", scope: "workspace", workspace: srvDir }, launch, "uninstall", false, dir);
    await configureHooks(
      { harness: "codex", scope: "workspace", workspace: srvDir, revision: uninstallPreview.revision },
      launch,
      "uninstall",
      true,
      dir,
    );
    assert.deepEqual(JSON.parse(fs.readFileSync(hooksFile, "utf8")), {});
  }
});

test("结构化 references、来源标签与目标标题持久化和 mailText 混合投影", async (t) => {
  const dir = temporary(t);
  const box = new ContextMailbox(dir);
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
  assert.match(text, /archive_read_conversation/);
  assert.match(text, /source="codex", id="thread-9", turns=\[1,3\]/);
  assert.match(text, /摘要：确认改为混合引用传递/);
});

test("三端全局一键连接（MCP + Hook）、端口同步与安全卸载", async (t) => {
  const home = temporary(t);
  const launch = {
    dataDir: home,
    entry: path.join(home, "hook-bridge.mjs"),
    executable: process.execPath,
    electron: false,
  };
  fs.writeFileSync(launch.entry, "");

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

  const initialStatus = await inspectClientConnections(home);
  assert.equal(initialStatus.codex.connected, false);
  assert.equal(initialStatus.claude.connected, false);
  assert.equal(initialStatus.antigravity.connected, false);

  const endpoint1 = "http://127.0.0.1:18180/mcp";
  for (const client of ["codex", "claude", "antigravity"] as const) {
    const res = await connectClientGlobal(client, launch, endpoint1, "install", home);
    assert.equal(res.clients[client].hookConnected, true);
    assert.equal(res.clients[client].mcpConnected, true);
    assert.equal(res.clients[client].connected, true);
  }

  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.chat-roamer\]/);
  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /\[mcp_servers\.existing\]/);
  const claudeJson1 = JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8"));
  assert.deepEqual(claudeJson1.mcpServers["chat-roamer"], { type: "http", url: endpoint1 });
  assert.equal(claudeJson1.theme, "dark");
  const agyJson1 = JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8"));
  assert.deepEqual(agyJson1.mcpServers["chat-roamer"], { url: endpoint1 });

  // 端口变更后同步更新已连接客户端的 MCP 地址
  const endpoint2 = "http://127.0.0.1:19191/mcp";
  const synced = await syncConnectedMcpEndpoint(endpoint2, home);
  assert.deepEqual(synced.sort(), ["antigravity", "claude", "codex"]);
  assert.match(fs.readFileSync(path.join(home, ".codex", "config.toml"), "utf8"), /19191\/mcp/);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(home, ".claude.json"), "utf8")).mcpServers["chat-roamer"].url,
    endpoint2,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(home, ".gemini", "config", "mcp_config.json"), "utf8")).mcpServers["chat-roamer"].url,
    endpoint2,
  );

  // 卸载全部客户端后状态回落为未连接，且保留无关键值
  for (const client of ["codex", "claude", "antigravity"] as const) {
    const res = await connectClientGlobal(client, launch, endpoint2, "uninstall", home);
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

  const registry = new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, {
    env: { CODEX_HOME: codexHome, CLAUDE_HOME: dir, AGY_DIR: dir, AISTUDIO_ARCHIVE_DIR: dir },
    configStore: new SourceConfigStore(dir),
    metaStore: new LocalMetaStore(dir),
  });
  const mailbox = new ContextMailbox(dir);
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

  // 空队列下，若 Codex 最近有活跃生成中的会话，active-tasks 必须如实返回 busy: true
  const emptyQueueProbeRes = await fetch(`${url}/api/system/active-tasks`);
  assert.equal(emptyQueueProbeRes.status, 200);
  const emptyQueueProbe = (await emptyQueueProbeRes.json()) as ActiveTaskProbe;
  assert.equal(emptyQueueProbe.pendingQueueCount, 0);
  assert.equal(emptyQueueProbe.busy, true);
  assert.equal(emptyQueueProbe.runningConversations.length, 1);
  assert.equal(emptyQueueProbe.runningConversations[0]?.id, activeThreadId);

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
  assert.equal(connected.clients.claude.connected, true);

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
  const launch = { dataDir: home, entry: path.join(home, "hook-bridge.mjs"), executable: process.execPath, electron: false };
  fs.writeFileSync(launch.entry, "");
  const config = path.join(home, ".gemini", "config");
  const hooks = path.join(config, "hooks.json");
  const mcp = path.join(config, "mcp_config.json");
  const connect = (action: "install" | "uninstall") => connectClientGlobal("antigravity", launch, firstEndpoint, action, home);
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

test("全局连接保留 CC-Switch 零字节硬链接，端口同步和卸载均不换 inode", async (t) => {
  const { home, config, mcp, connect } = connectionHome(t);
  const managed = path.join(home, ".cc-switch", "profiles", "active", "mcp_config.json");
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(managed, "");
  fs.linkSync(managed, mcp);
  const verify = checkHardLinkPair(managed, mcp);
  const entry = () => JSON.parse(fs.readFileSync(managed, "utf8")).mcpServers["chat-roamer"];
  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.connected, true);
  assert.equal(installed.backups.length, 1);
  assert.equal(fs.statSync(installed.backups[0]).size, 0);
  verify();
  assert.deepEqual(entry(), { url: firstEndpoint });
  assert.deepEqual(await syncConnectedMcpEndpoint(nextEndpoint, home), ["antigravity"]);
  verify();
  assert.deepEqual(entry(), { url: nextEndpoint });
  assert.equal((await connect("uninstall")).clients.antigravity.connected, false);
  verify();
  assert.equal(entry(), undefined);
});

test("全局连接保留目录联接，在真实目录备份并合并空白 JSON", async (t) => {
  const { home, config, hooks, mcp, connect } = connectionHome(t);
  const real = path.join(home, "dotfiles", "gemini");
  fs.mkdirSync(real, { recursive: true });
  fs.mkdirSync(path.dirname(config));
  fs.symlinkSync(real, config, "junction");
  fs.writeFileSync(hooks, "\uFEFF \r\n\t");
  fs.writeFileSync(mcp, " \n\t ");
  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.connected, true);
  assert.equal(installed.backups.length, 2);
  for (const backup of installed.backups) assert.equal(path.dirname(backup), real);
  assert.equal(fs.readFileSync(installed.backups[0], "utf8"), "\uFEFF \r\n\t");
  assert.equal(fs.readFileSync(hooks, "utf8")[0], "\uFEFF");
  await syncConnectedMcpEndpoint(nextEndpoint, home);
  assert.equal(JSON.parse(fs.readFileSync(mcp, "utf8")).mcpServers["chat-roamer"].url, nextEndpoint);
  await connect("uninstall");
  assert.ok(fs.lstatSync(config).isSymbolicLink());
  assert.equal(fs.realpathSync.native(config), real);
  assert.ok(fs.readdirSync(real).every((name) => !name.endsWith(".tmp")));
});

test("全局连接拒绝越界和悬空的目录联接，不读取或改写外部配置", async (t) => {
  const { home, config, connect } = connectionHome(t);
  const outside = temporary(t);
  const externalFile = path.join(outside, "mcp_config.json");
  const original = JSON.stringify({ mcpServers: { "chat-roamer": { url: firstEndpoint } } });
  fs.writeFileSync(externalFile, original);
  fs.mkdirSync(path.dirname(config));
  fs.symlinkSync(outside, config, "junction");
  await assert.rejects(() => connect("install"), /\.gemini\/config\/hooks\.json.*主目录外/);
  assert.equal((await inspectClientConnections(home)).antigravity.mcpConnected, false);
  assert.deepEqual(await syncConnectedMcpEndpoint(nextEndpoint, home), []);
  assert.deepEqual(fs.readdirSync(outside), ["mcp_config.json"]);
  assert.equal(fs.readFileSync(externalFile, "utf8"), original);
  fs.unlinkSync(config);
  fs.symlinkSync(path.join(home, "missing"), config, "junction");
  await assert.rejects(() => connect("install"), /\.gemini\/config\/hooks\.json.*悬空/);
});

test("全局文件符号链接指向普通文件或硬链接时保链，拒绝悬空和越界目标", async (t) => {
  const { home, config, hooks, mcp, connect } = connectionHome(t);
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
  assert.ok(installed.clients.antigravity.connected);
  assert.ok(installed.backups.every((file) => path.dirname(file) === real));
  assert.match(fs.readFileSync(realHook, "utf8"), /hook-bridge\.(?:mjs|cmd)/);
  verify();
  await syncConnectedMcpEndpoint(nextEndpoint, home);
  assert.equal(JSON.parse(fs.readFileSync(alias, "utf8")).mcpServers["chat-roamer"].url, nextEndpoint);
  verify();
  await connect("uninstall");
  verify();
  assert.equal(fs.readlinkSync(hooks), realHook);
  assert.equal(fs.readlinkSync(mcp), realMcp);
  assert.deepEqual(JSON.parse(fs.readFileSync(realHook, "utf8")), {});
  fs.unlinkSync(mcp);
  fs.symlinkSync(path.join(real, "missing"), mcp, "file");
  await assert.rejects(() => connect("install"), /mcp_config\.json.*悬空/);
  fs.unlinkSync(mcp);
  const external = path.join(outside, "external.json");
  fs.writeFileSync(external, "{}");
  fs.symlinkSync(external, mcp, "file");
  await assert.rejects(() => connect("install"), /mcp_config\.json.*主目录外/);
  assert.equal(fs.readFileSync(external, "utf8"), "{}");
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

test("全局连接第二个文件提交失败时原地回滚第一个硬链接", async (t) => {
  const { home, config, hooks, mcp, connect } = connectionHome(t);
  fs.mkdirSync(config, { recursive: true });
  const original = '{"keep": "保留原来的 Hook"}';
  fs.writeFileSync(hooks, original);
  const alias = path.join(home, "managed-hook");
  fs.linkSync(hooks, alias);
  const verify = checkHardLinkPair(hooks, alias);
  fs.writeFileSync(mcp, "{}");
  const rename = fs.renameSync;
  let attempted = false;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    if (to === mcp) {
      attempted = true;
      assert.match(fs.readFileSync(alias, "utf8"), /hook-bridge\.(?:mjs|cmd)/);
      throw new Error("模拟替换失败");
    }
    rename(from, to);
  });
  await assert.rejects(() => connect("install"), /模拟替换失败/);
  assert.ok(attempted);
  verify();
  assert.equal(fs.readFileSync(hooks, "utf8"), original);
  assert.equal(fs.readFileSync(mcp, "utf8"), "{}");
  assert.ok(fs.readdirSync(config).every((name) => !name.endsWith(".tmp")));
});

test("全局连接原地写入失败时恢复当前文件并撤销刚创建的 Hook", async (t) => {
  const { home, config, hooks, mcp, connect } = connectionHome(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(mcp, "");
  const alias = path.join(home, "managed-mcp");
  fs.linkSync(mcp, alias);
  const verify = checkHardLinkPair(alias, mcp);
  const sync = fs.fsyncSync;
  let calls = 0;
  t.mock.method(fs, "fsyncSync", (fd: number) => {
    if (++calls === 1) throw new Error("模拟刷盘失败");
    sync(fd);
  });
  await assert.rejects(() => connect("install"), /模拟刷盘失败/);
  assert.equal(calls, 2);
  assert.equal(fs.existsSync(hooks), false);
  assert.equal(fs.statSync(mcp).size, 0);
  verify();
});

test("工作区拒绝硬链接，全局预览后替换同内容目标必须重新确认", async (t) => {
  const { home, launch, config, hooks } = connectionHome(t);
  const workspace = temporary(t);
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(hooks, "{}");
  fs.mkdirSync(path.join(workspace, ".agents"));
  fs.linkSync(hooks, path.join(workspace, ".agents", "hooks.json"));
  const input = { harness: "antigravity", scope: "workspace", workspace };
  await assert.rejects(() => configureHooks(input, launch, "install", false, home), /拒绝工作区硬链接/);
  const global = { harness: "antigravity", scope: "global" };
  const { revision } = await configureHooks(global, launch, "install", false, home);
  fs.unlinkSync(hooks);
  fs.writeFileSync(hooks, "{}");
  fs.linkSync(hooks, path.join(home, "replacement"));
  await assert.rejects(() => configureHooks({ ...global, revision }, launch, "install", true, home), /重新预览/);
  assert.equal(fs.readFileSync(hooks, "utf8"), "{}");
});


test("Codex 全局连接对共用的硬链接 TOML 只备份一次，卸载保留原有开关", async (t) => {
  const { home, launch } = connectionHome(t);
  const toml = path.join(home, ".codex", "config.toml");
  const alias = path.join(home, "managed.toml");
  fs.mkdirSync(path.dirname(toml));
  const original = "[features]\nhooks = false # keep\n";
  fs.writeFileSync(alias, original);
  fs.linkSync(alias, toml);
  const verify = checkHardLinkPair(toml, alias);
  const installed = await connectClientGlobal("codex", launch, firstEndpoint, "install", home);
  assert.equal(installed.backups.length, 1);
  assert.equal(fs.readFileSync(installed.backups[0], "utf8"), original);
  assert.ok(installed.clients.codex.connected);
  verify();
  await syncConnectedMcpEndpoint(nextEndpoint, home);
  assert.match(fs.readFileSync(alias, "utf8"), /19191\/mcp/);
  verify();
  await connectClientGlobal("codex", launch, nextEndpoint, "uninstall", home);
  assert.equal(fs.readFileSync(alias, "utf8"), original);
  verify();
});

test("提交前检测到硬链接内容变化，保留外部修改并回滚普通 Hook 文件", async (t) => {
  const { home, config, hooks, mcp, connect } = connectionHome(t);
  fs.mkdirSync(config, { recursive: true });
  const original = '{"keep":true}';
  const external = '{"updated":true}';
  fs.writeFileSync(hooks, original);
  fs.writeFileSync(mcp, "{}");
  const alias = path.join(home, "managed-mcp");
  fs.linkSync(mcp, alias);
  const verify = checkHardLinkPair(alias, mcp);
  const rename = fs.renameSync;
  let replaced = false;
  t.mock.method(fs, "renameSync", (from: string, to: string) => {
    rename(from, to);
    if (to === hooks && !replaced) {
      replaced = true;
      fs.writeFileSync(alias, external);
    }
  });
  await assert.rejects(() => connect("install"), /mcp_config\.json.*已变化/);
  assert.equal(fs.readFileSync(hooks, "utf8"), original);
  assert.equal(fs.readFileSync(mcp, "utf8"), external);
  verify();
});

test("Windows Electron 下 lstatSync.dev 为 0n 与 fstatSync.dev 不一致时仍正常连接并保链", async (t) => {
  if (process.platform !== "win32") {
    t.skip("仅在 Windows 平台验证 dev: 0n 兼容逻辑");
    return;
  }
  const { home, config, hooks, mcp, connect } = connectionHome(t);
  const managed = path.join(home, ".cc-switch", "profiles", "active", "mcp_config.json");
  fs.mkdirSync(path.dirname(managed), { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(hooks, '{"chat-roamer-mailbox":{}}');
  fs.writeFileSync(managed, "");
  fs.linkSync(managed, mcp);
  const verify = checkHardLinkPair(managed, mcp);
  const origLstat = fs.lstatSync;
  t.mock.method(fs, "lstatSync", ((targetPath: fs.PathLike, options?: fs.StatOptions) => {
    const stat = origLstat(targetPath, options as never) as fs.Stats | fs.BigIntStats | undefined;
    if (!stat || !(options && typeof options === "object" && "bigint" in options && options.bigint)) return stat;
    return Object.create(Object.getPrototypeOf(stat), {
      ...Object.getOwnPropertyDescriptors(stat),
      dev: { value: 0n, enumerable: true, configurable: true },
    });
  }) as typeof fs.lstatSync);

  const installed = await connect("install");
  assert.equal(installed.clients.antigravity.connected, true);
  verify();
  assert.ok(JSON.parse(fs.readFileSync(managed, "utf8")).mcpServers["chat-roamer"]);
  const uninstalled = await connect("uninstall");
  assert.equal(uninstalled.clients.antigravity.connected, false);
  verify();
  assert.equal(JSON.parse(fs.readFileSync(managed, "utf8")).mcpServers["chat-roamer"], undefined);
});
