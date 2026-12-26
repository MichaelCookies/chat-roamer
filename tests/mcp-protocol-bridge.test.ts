import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { builtinHost } from "../core/plugin-host";
import {
  connectClientGlobal,
  inspectClientConnections,
  resolveMcpStdioLaunch,
  resolveStandaloneNodeExecutable,
  stagedMcpBridgePath,
} from "../server/services/hook-config";
import { startArchiveServerAsync } from "../server/index";
import { McpConfigStore } from "../server/services/mcp-config";
import { buildEffectiveMcpTools, UNIFIED_MCP_TOOLS } from "../server/services/archive-query-service";
import type { McpStatusResponse } from "../shared/types";

const FORBIDDEN_SCHEMA_KEYS = new Set([
  "oneOf",
  "anyOf",
  "allOf",
  "const",
  "additionalProperties",
  "format",
]);

function walkSchema(node: unknown, pointer: string, issues: string[]): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => walkSchema(item, `${pointer}[${idx}]`, issues));
    return;
  }
  const obj = node as Record<string, unknown>;
  for (const [key, value] of Object.entries(obj)) {
    const nextPtr = `${pointer}.${key}`;
    if (FORBIDDEN_SCHEMA_KEYS.has(key)) {
      issues.push(`禁止的 JSON Schema 关键字 ${nextPtr}`);
    }
    if (key === "enum" && Array.isArray(value) && value.length === 0) {
      issues.push(`禁止空枚举 ${nextPtr}`);
    }
    walkSchema(value, nextPtr, issues);
  }
}

test("MCP 工具 Schema 守卫：禁用 Gemini/Antigravity 不兼容关键字与空枚举，且非协作工具保留 aistudio", () => {
  const issues: string[] = [];
  for (const tool of UNIFIED_MCP_TOOLS) {
    walkSchema(tool.inputSchema, tool.name, issues);
  }
  const allToolNames = UNIFIED_MCP_TOOLS.map((t) => t.name);
  const scenarios = [
    {
      label: "full",
      sources: ["aistudio", "codex", "claude", "antigravity"],
      policy: {
        allowInjection: true,
        createSources: ["codex", "claude", "antigravity"],
        renameSources: ["codex"],
      },
    },
    {
      label: "aistudio-only",
      sources: ["aistudio"],
      policy: { allowInjection: false, createSources: [], renameSources: [] },
    },
  ];
  for (const sc of scenarios) {
    const tools = buildEffectiveMcpTools(allToolNames, sc.sources, ["codex", "claude", "antigravity"], sc.policy);
    for (const tool of tools) {
      walkSchema(tool.inputSchema, `${sc.label}:${tool.name}`, issues);
    }
  }
  assert.deepEqual(issues, []);

  // 仅暴露 aistudio 时，只读查询工具的 source.enum 必须包含 aistudio 而非空数组
  const aiOnlyTools = buildEffectiveMcpTools(allToolNames, ["aistudio"], ["codex", "claude", "antigravity"], {
    allowInjection: false,
    createSources: [],
    renameSources: [],
  });
  const listConv = aiOnlyTools.find((t) => t.name === "archive_list_conversations");
  const props = listConv?.inputSchema.properties as Record<string, { enum?: string[] }> | undefined;
  assert.deepEqual(props?.source?.enum, ["aistudio"]);
});

test("MCP Streamable HTTP 协议版本协商、404 会话过期与无状态兼容", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-mcp-proto-"));
  const clientDistDir = path.join(tempDir, "client-dist");
  fs.mkdirSync(clientDistDir, { recursive: true });
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<html></html>", "utf8");

  const mcpStore = new McpConfigStore(tempDir);
  await mcpStore.updateConfig({ enabled: true, exposedSources: ["codex"] });
  const srv = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: tempDir,
    userHome: tempDir,
    clientDistDir,
    mcpConfigStore: mcpStore,
    autoSyncClients: false,
  });

  try {
    // 1. 现代协议版本 2025-11-25 与 2025-06-18 协商并回写响应头
    for (const ver of ["2025-11-25", "2025-06-18"]) {
      const init = await fetch(`${srv.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: ver, clientInfo: { name: "proto-tester", version: "1.0" } },
        }),
      });
      assert.equal(init.status, 200);
      assert.equal(init.headers.get("mcp-protocol-version"), ver);
      const body = (await init.json()) as { result: { protocolVersion: string } };
      assert.equal(body.result.protocolVersion, ver);
      const sid = init.headers.get("mcp-session-id")!;
      assert.ok(sid);
      await fetch(`${srv.url}/mcp`, { method: "DELETE", headers: { "Mcp-Session-Id": sid } });

      // DELETE 后旧 sid 再发 tools/list 必须返回 HTTP 404
      const afterDelete = await fetch(`${srv.url}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Mcp-Session-Id": sid },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      });
      assert.equal(afterDelete.status, 404);
    }

    // 2. 负向用例：伪造未知 Mcp-Session-Id 发送 POST / GET 均返回 HTTP 404
    const fakePost = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Mcp-Session-Id": "dead-session-id" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    assert.equal(fakePost.status, 404);
    const fakeGet = await fetch(`${srv.url}/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream", "Mcp-Session-Id": "dead-session-id" },
    });
    assert.equal(fakeGet.status, 404);

    // 3. 不带 Mcp-Session-Id 的无状态调用仍保持兼容
    const stateless = await fetch(`${srv.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} }),
    });
    assert.equal(stateless.status, 200);
  } finally {
    await srv.shutdown();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("stdio-bridge 全生命周期：先于主程序启动 -> 自动发现端口 -> 主程序换端口重启无缝续接 -> X-Mcp-Client 精准归属 -> 关闭即释放会话", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-bridge-e2e-"));
  const dataDir = path.join(tempDir, "data");
  const clientDistDir = path.join(tempDir, "client-dist");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(clientDistDir, { recursive: true });
  fs.writeFileSync(path.join(clientDistDir, "index.html"), "<html></html>", "utf8");

  const mcpEntry = path.resolve(process.cwd(), "server/mcp.ts");
  const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");
  const bridgeEnv: NodeJS.ProcessEnv = {
    ...process.env,
    ARCHIVE_DATA_DIR: dataDir,
    ARCHIVE_MCP_RETRY_MS: "100",
  };
  delete bridgeEnv.ARCHIVE_MCP_URL;
  const child = spawn(process.execPath, [tsxCli, mcpEntry, "--client=antigravity"], {
    cwd: process.cwd(),
    env: bridgeEnv,
    stdio: ["pipe", "pipe", "pipe"],
  });

  const messages: Array<Record<string, unknown>> = [];
  let buf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) {
        messages.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
  });

  const waitFor = async (predicate: () => boolean | Promise<boolean>, label: string, timeoutMs = 8000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await predicate()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`等待超时 (${label}), 已收到消息数=${messages.length}: ${JSON.stringify(messages)}`);
  };

  let srv1: Awaited<ReturnType<typeof startArchiveServerAsync>> | undefined;
  let srv2: Awaited<ReturnType<typeof startArchiveServerAsync>> | undefined;

  try {
    // 阶段 1：主程序尚未启动时，桥接进程立即可完成握手并返回空工具集（不阻塞 IDE）
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          clientInfo: { name: "generic-ide-host", version: "1.0.0" },
        },
      })}\n`,
    );
    await waitFor(() => messages.some((m) => m.id === 1), "offline initialize");
    const initMsg = messages.find((m) => m.id === 1) as { result: { protocolVersion: string } };
    assert.equal(initMsg.result.protocolVersion, "2025-11-25");

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })}\n`);
    await waitFor(() => messages.some((m) => m.id === 2), "offline tools/list");
    const offlineTools = messages.find((m) => m.id === 2) as { result: { tools: unknown[] } };
    assert.deepEqual(offlineTools.result.tools, []);

    // 阶段 2：主程序 #1 在随机端口启动并写入 runtime.json -> 桥接自动重连并推送 list_changed
    const mcpStore1 = new McpConfigStore(dataDir);
    await mcpStore1.updateConfig({ enabled: true, exposedSources: ["codex"] });
    srv1 = await startArchiveServerAsync({
      port: 0,
      writeRuntimeFile: true,
      dataDir,
      userHome: tempDir,
      clientDistDir,
      mcpConfigStore: mcpStore1,
      autoSyncClients: false,
    });

    await waitFor(
      () => messages.some((m) => m.method === "notifications/tools/list_changed"),
      "auto-connect tools/list_changed",
    );

    // 验证 X-Mcp-Client 精准将 generic-ide-host 归属到 antigravity，且 transport 保持 stdio-bridge（未被 GET /mcp 覆盖）
    const status1 = (await (await fetch(`${srv1.url}/api/mcp/status`)).json()) as McpStatusResponse;
    const bridgeSession1 = status1.telemetry.sessions.find((s) => s.clientHint === "antigravity");
    assert.ok(bridgeSession1, "应通过 X-Mcp-Client 精准记录 clientHint=antigravity");
    assert.equal(bridgeSession1.transport, "stdio-bridge");

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} })}\n`);
    await waitFor(() => messages.some((m) => m.id === 3), "online tools/list");
    const onlineTools = messages.find((m) => m.id === 3) as { result: { tools: Array<{ name: string }> } };
    assert.ok(onlineTools.result.tools.some((t) => t.name === "archive_list_sources"));

    // 阶段 3：主程序 #1 退出并换新随机端口重启为 #2 -> 同一桥接进程无需重启即透明续接并完成 tools/call
    const prevPort = srv1.port;
    await srv1.shutdown();
    srv1 = undefined;

    const mcpStore2 = new McpConfigStore(dataDir);
    await mcpStore2.updateConfig({ enabled: true, exposedSources: ["codex", "antigravity"] });
    srv2 = await startArchiveServerAsync({
      port: 0,
      writeRuntimeFile: true,
      dataDir,
      userHome: tempDir,
      clientDistDir,
      mcpConfigStore: mcpStore2,
      autoSyncClients: false,
    });
    assert.notEqual(srv2.port, prevPort);

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "archive_list_sources", arguments: { includeModels: false } },
      })}\n`,
    );
    await waitFor(() => messages.some((m) => m.id === 4), "post-restart tools/call");
    const callRes = messages.find((m) => m.id === 4) as {
      result: { content: Array<{ text: string }> };
    };
    const parsedSources = JSON.parse(callRes.result.content[0].text) as { sources: Array<{ id: string }> };
    assert.deepEqual(
      parsedSources.sources.map((s) => s.id).sort(),
      ["antigravity", "codex"],
    );

    // 阶段 3.5：服务端主动注销会话触发 HTTP 404 -> 桥接进程透明重新 initialize 并重放请求
    const statusBeforeEvict = (await (await fetch(`${srv2.url}/api/mcp/status`)).json()) as McpStatusResponse;
    const activeSid = statusBeforeEvict.telemetry.sessions.find((s) => s.clientHint === "antigravity")?.sessionId;
    assert.ok(activeSid);
    await fetch(`${srv2.url}/mcp`, { method: "DELETE", headers: { "Mcp-Session-Id": activeSid } });

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "archive_list_sources", arguments: { includeModels: false } },
      })}\n`,
    );
    await waitFor(() => messages.some((m) => m.id === 5), "404 recovery tools/call");
    const recoveredRes = messages.find((m) => m.id === 5) as {
      result: { content: Array<{ text: string }> };
    };
    const recoveredSources = JSON.parse(recoveredRes.result.content[0].text) as { sources: Array<{ id: string }> };
    assert.deepEqual(
      recoveredSources.sources.map((s) => s.id).sort(),
      ["antigravity", "codex"],
    );

    // 阶段 4：关闭 stdin 后桥接进程主动发送 DELETE /mcp，主程序立即清理会话不留僵尸绿灯
    child.stdin.end();
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
    });
    await waitFor(async () => {
      const s = (await (await fetch(`${srv2!.url}/api/mcp/status`)).json()) as McpStatusResponse;
      return !s.telemetry.sessions.some((sess) => sess.clientHint === "antigravity");
    }, "DELETE cleanup on bridge exit", 4000).catch(async () => {
      // 同步断言再检查一次以提供明确错误
      const s = (await (await fetch(`${srv2!.url}/api/mcp/status`)).json()) as McpStatusResponse;
      assert.equal(
        s.telemetry.sessions.some((sess) => sess.clientHint === "antigravity"),
        false,
        "桥接正常关闭后应通过 DELETE /mcp 立即清理会话",
      );
    });
  } finally {
    if (!child.killed && child.exitCode === null) child.kill();
    if (srv1) await srv1.shutdown();
    if (srv2) await srv2.shutdown();
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("Codex TOML 迁移兼容手写 [mcp_servers.chat-roamer.env] 子表并保留自定义字段与邻表", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-toml-subtable-"));
  try {
    const launch = {
      executable: process.execPath,
      entry: path.join(root, "hook-bridge.mjs"),
      stdioEntry: path.join(root, "mcp.mjs"),
      dataDir: path.join(root, "data"),
      electron: true,
      standaloneNodeExecutable: null as null,
    };
    fs.mkdirSync(launch.dataDir, { recursive: true });
    fs.writeFileSync(launch.entry, "");
    fs.writeFileSync(launch.stdioEntry, "");
    fs.mkdirSync(path.join(root, ".codex"), { recursive: true });
    const tomlPath = path.join(root, ".codex", "config.toml");
    fs.writeFileSync(
      tomlPath,
      [
        "[mcp_servers.chat-roamer]",
        'command = "old-node"',
        'args = [',
        '  "old.mjs"',
        ']',
        "startup_timeout_sec = 45",
        "",
        "[mcp_servers.chat-roamer.env]",
        'ARCHIVE_DATA_DIR = "C:\\\\OldData"',
        "",
        "[mcp_servers.other]",
        'command = "keep-me"',
        "",
      ].join("\n"),
      "utf8",
    );

    const installed = await connectClientGlobal(
      "codex",
      launch,
      "http://127.0.0.1:18180/mcp",
      "install",
      root,
      builtinHost,
    );
    assert.equal(installed.clients.codex.viewStatus, "configured_idle");
    assert.equal(installed.clients.codex.configuredTransport, "stdio");

    const afterInstall = parseToml(fs.readFileSync(tomlPath, "utf8")) as {
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    assert.equal(afterInstall.mcp_servers["chat-roamer"].startup_timeout_sec, 45);
    assert.equal(afterInstall.mcp_servers["chat-roamer"].command, process.execPath);
    assert.deepEqual(afterInstall.mcp_servers["chat-roamer"].env, {
      ELECTRON_RUN_AS_NODE: "1",
      ARCHIVE_DATA_DIR: path.resolve(launch.dataDir),
    });
    assert.deepEqual(afterInstall.mcp_servers.other, { command: "keep-me" });

    // 验证数据目录漂移检测
    const drifted = await inspectClientConnections(root, builtinHost, {
      expectedLaunch: { ...launch, dataDir: path.join(root, "other-data") },
    });
    assert.equal(drifted.codex.viewStatus, "drifted");
    assert.match(drifted.codex.diagnostic.lastError ?? "", /数据目录/);

    await connectClientGlobal("codex", launch, "http://127.0.0.1:18180/mcp", "uninstall", root, builtinHost);
    const afterUninstall = parseToml(fs.readFileSync(tomlPath, "utf8")) as {
      mcp_servers: Record<string, Record<string, unknown>>;
    };
    assert.equal(afterUninstall.mcp_servers["chat-roamer"], undefined);
    assert.deepEqual(afterUninstall.mcp_servers.other, { command: "keep-me" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("MCP stdio-bridge 运行时与安装目录($INSTDIR)彻底解耦：优先独立 Node + 数据目录 mcp-bridge.mjs，应用更新换目录不触发漂移", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-decoupled-bridge-"));
  const installDirV1 = path.join(root, "ProgramFiles-v1");
  const installDirV2 = path.join(root, "ProgramFiles-v2");
  const dataDir = path.join(root, "AppData-ChatRoamer", "data");
  const homeDir = path.join(root, "home");
  try {
    fs.mkdirSync(installDirV1, { recursive: true });
    fs.mkdirSync(installDirV2, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(homeDir, { recursive: true });

    const hookV1 = path.join(installDirV1, "hook-bridge.mjs");
    const mcpV1 = path.join(installDirV1, "mcp.mjs");
    const hookV2 = path.join(installDirV2, "hook-bridge.mjs");
    const mcpV2 = path.join(installDirV2, "mcp.mjs");
    fs.writeFileSync(hookV1, "// hook v1\n", "utf8");
    fs.writeFileSync(mcpV1, "// mcp bridge v1\n", "utf8");
    fs.writeFileSync(hookV2, "// hook v2\n", "utf8");
    fs.writeFileSync(mcpV2, "// mcp bridge v2\n", "utf8");

    const launchV1 = {
      executable: path.join(installDirV1, "ChatRoamer.exe"),
      entry: hookV1,
      stdioEntry: mcpV1,
      dataDir,
      electron: true,
      standaloneNodeExecutable: process.execPath,
    };

    // 1. 解析出的启动规格必须完全脱离 $INSTDIR，且不携带 ELECTRON_RUN_AS_NODE
    const specV1 = resolveMcpStdioLaunch(launchV1, "antigravity");
    assert.equal(specV1.command, process.execPath);
    assert.deepEqual(specV1.args, ["--no-warnings", stagedMcpBridgePath(dataDir), "--client=antigravity"]);
    assert.deepEqual(specV1.env, { ARCHIVE_DATA_DIR: path.resolve(dataDir) });
    assert.ok(!specV1.command.includes("ProgramFiles-v1"), "command 不得落入应用安装目录");
    assert.ok(!specV1.args.some((a) => a.includes("ProgramFiles-v1")), "args 不得落入应用安装目录");

    // 2. 一键连接 Antigravity 写入解耦配置并同步独立脚本到 dataDir/mcp-bridge.mjs
    await connectClientGlobal("antigravity", launchV1, "http://127.0.0.1:18180/mcp", "install", homeDir, builtinHost);
    assert.equal(fs.readFileSync(stagedMcpBridgePath(dataDir), "utf8"), "// mcp bridge v1\n");

    const agyCfg = JSON.parse(
      fs.readFileSync(path.join(homeDir, ".gemini", "config", "mcp_config.json"), "utf8"),
    ) as { mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }> };
    assert.equal(agyCfg.mcpServers["chat-roamer"].command, process.execPath);
    assert.deepEqual(agyCfg.mcpServers["chat-roamer"].args, [
      "--no-warnings",
      stagedMcpBridgePath(dataDir),
      "--client=antigravity",
    ]);
    assert.equal(agyCfg.mcpServers["chat-roamer"].env.ELECTRON_RUN_AS_NODE, undefined);

    // 3. 模拟应用升级到 v2（安装目录变化），仅检查 MCP 桥接规格完全一致、不需要改写 mcp_config.json
    const launchV2 = {
      executable: path.join(installDirV2, "ChatRoamer.exe"),
      entry: hookV2,
      stdioEntry: mcpV2,
      dataDir,
      electron: true,
      standaloneNodeExecutable: process.execPath,
    };
    const specV2 = resolveMcpStdioLaunch(launchV2, "antigravity");
    assert.deepEqual(specV2, specV1, "应用升级换安装目录后 MCP 桥接配置应保持完全不变");

    // 4. 负向对照：当历史配置仍绑定在 $INSTDIR 内的主程序 .exe 时，必须检出漂移以便自动迁移解耦
    fs.writeFileSync(
      path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      JSON.stringify(
        {
          mcpServers: {
            "chat-roamer": {
              command: path.join(installDirV1, "ChatRoamer.exe"),
              args: [mcpV1, "--client=antigravity"],
              env: { ELECTRON_RUN_AS_NODE: "1", ARCHIVE_DATA_DIR: path.resolve(dataDir) },
            },
          },
        },
        null,
        2,
      ),
      "utf8",
    );
    const drifted = await inspectClientConnections(homeDir, builtinHost, {
      expectedLaunch: launchV1,
    });
    assert.equal(drifted.antigravity.viewStatus, "drifted");

    // 5. Windows UAC 提权安装后拉起主程序时 PATH 可能丢失用户级目录：验证通过 LOCALAPPDATA 仍能命中 Author Software NVM Desktop 的独立 node.exe
    if (process.platform === "win32") {
      const fakeLocalAppData = path.join(root, "FakeLocalAppData");
      const nvmNodeDir = path.join(fakeLocalAppData, "Author Software", "nvm", ".nodejs");
      fs.mkdirSync(nvmNodeDir, { recursive: true });
      const fakeNodeExe = path.join(nvmNodeDir, "node.exe");
      fs.copyFileSync(process.execPath, fakeNodeExe);
      const found = resolveStandaloneNodeExecutable(installDirV1, {
        Path: "C:\\Windows\\System32",
        LOCALAPPDATA: fakeLocalAppData,
        APPDATA: path.join(root, "FakeAppData"),
        USERPROFILE: homeDir,
        ProgramFiles: path.join(root, "EmptyProgramFiles"),
      });
      assert.equal(
        found?.toLowerCase(),
        fakeNodeExe.toLowerCase(),
        "即便提权环境丢失用户 PATH，也必须能定位 LOCALAPPDATA 下 NVM Desktop 的独立 node.exe",
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
