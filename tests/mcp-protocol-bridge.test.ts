import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse as parseToml } from "smol-toml";
import { builtinHost } from "../core/plugin-host";
import { connectClientGlobal, inspectClientConnections } from "../server/hook-config";
import { startArchiveServerAsync } from "../server/index";
import { McpConfigStore } from "../server/mcp-config";
import { buildEffectiveMcpTools, UNIFIED_MCP_TOOLS } from "../server/mcp-queries";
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
    assert.equal(installed.clients.codex.healthState, "waiting_handshake");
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
    assert.equal(drifted.codex.healthState, "drifted");
    assert.match(drifted.codex.driftReason ?? "", /数据目录/);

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
