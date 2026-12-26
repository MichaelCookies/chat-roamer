import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type {
  AppLogsResponse,
  ClientConnectionsResponse,
  PluginsListResponse,
  UsageStatsSnapshot,
} from "../shared/types";
import { startArchiveServerAsync } from "../server/index";
import { McpConfigStore } from "../server/services/mcp-config";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor<T>(
  check: () => T | null | undefined | false,
  timeoutMs = 8000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = check();
    if (val) return val;
    await sleep(40);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

function createIsolatedFixtures(prefix: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dataDir = path.join(root, "data");
  const homeDir = path.join(root, "home");
  const serverDir = path.join(root, "dist-server");
  const clientDir = path.join(root, "dist-client");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(clientDir, { recursive: true });
  fs.writeFileSync(path.join(serverDir, "mcp.mjs"), "// mock mcp entry\n", "utf-8");
  fs.writeFileSync(path.join(serverDir, "hook-bridge.mjs"), "// mock hook bridge\n", "utf-8");
  fs.writeFileSync(path.join(clientDir, "index.html"), "<html></html>\n", "utf-8");
  return {
    root,
    dataDir,
    homeDir,
    stdioEntryPath: path.join(serverDir, "mcp.mjs"),
    clientDistDir: clientDir,
  };
}

test("Phase 1: stdio bridge handles offline initialize, auto-reconnects when server starts, and follows port changes", async () => {
  const fx = createIsolatedFixtures("roamer-p1-bridge-");
  const mcpEntry = path.resolve(process.cwd(), "server/mcp.ts");
  const tsxCli = path.resolve(process.cwd(), "node_modules/tsx/dist/cli.mjs");

  const child = spawn(process.execPath, [tsxCli, mcpEntry], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ARCHIVE_DATA_DIR: fx.dataDir,
      ARCHIVE_MCP_RETRY_MS: "120",
      PORT: "59997",
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const messages: Array<Record<string, unknown>> = [];
  let stdoutBuf = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdoutBuf += chunk.toString("utf-8");
    const lines = stdoutBuf.split(/\r?\n/);
    stdoutBuf = lines.pop() ?? "";
    for (const line of lines) {
      if (line.trim()) {
        messages.push(JSON.parse(line) as Record<string, unknown>);
      }
    }
  });

  let server1: Awaited<ReturnType<typeof startArchiveServerAsync>> | null = null;
  let server2: Awaited<ReturnType<typeof startArchiveServerAsync>> | null = null;

  try {
    // 1. Server is NOT running yet: initialize / ping / tools/list succeed locally without crashing
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          clientInfo: { name: "codex-offline-first", version: "1.0" },
        },
      })}\n`,
    );
    const initReply = await waitFor(
      () => messages.find((m) => m.id === 1),
      6000,
      "offline initialize",
    );
    const initResult = initReply.result as { capabilities?: { tools?: { listChanged?: boolean } } };
    assert.equal(initResult.capabilities?.tools?.listChanged, true);

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);
    const pingReply = await waitFor(() => messages.find((m) => m.id === 2), 4000, "offline ping");
    assert.deepEqual(pingReply.result, {});

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" })}\n`);
    const offlineTools = await waitFor(() => messages.find((m) => m.id === 3), 4000, "offline tools/list");
    assert.deepEqual((offlineTools.result as { tools: unknown[] }).tools, []);

    // 2. Start Server #1 with MCP enabled and an exposed source
    const mcpStore1 = new McpConfigStore(fx.dataDir);
    await mcpStore1.updateConfig({ enabled: true, exposedSources: ["codex"] });
    server1 = await startArchiveServerAsync({
      port: 0,
      writeRuntimeFile: true,
      dataDir: fx.dataDir,
      userHome: fx.homeDir,
      stdioEntryPath: fx.stdioEntryPath,
      clientDistDir: fx.clientDistDir,
      mcpConfigStore: mcpStore1,
    });

    await waitFor(
      () => messages.find((m) => m.method === "notifications/tools/list_changed"),
      6000,
      "reconnect list_changed notification",
    );

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "archive_list_sources", arguments: {} },
      })}\n`,
    );
    const call1 = await waitFor(() => messages.find((m) => m.id === 4), 5000, "server1 tools/call");
    const call1Parsed = JSON.parse(
      (call1.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { sources: Array<{ id: string }> };
    assert.equal(call1Parsed.sources.length, 1);

    // 3. Shutdown Server #1 and start Server #2 on a new ephemeral port
    const port1 = server1.port;
    await server1.shutdown();
    server1 = null;

    const mcpStore2 = new McpConfigStore(fx.dataDir);
    server2 = await startArchiveServerAsync({
      port: 0,
      writeRuntimeFile: true,
      dataDir: fx.dataDir,
      userHome: fx.homeDir,
      stdioEntryPath: fx.stdioEntryPath,
      clientDistDir: fx.clientDistDir,
      mcpConfigStore: mcpStore2,
    });
    assert.notEqual(server2.port, port1);

    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "archive_list_sources", arguments: {} },
      })}\n`,
    );
    const call2 = await waitFor(() => messages.find((m) => m.id === 5), 6000, "server2 tools/call");
    const call2Parsed = JSON.parse(
      (call2.result as { content: Array<{ text: string }> }).content[0].text,
    ) as { sources: Array<{ id: string }> };
    assert.equal(call2Parsed.sources.length, 1);
  } finally {
    child.kill();
    await server1?.shutdown().catch(() => undefined);
    await server2?.shutdown().catch(() => undefined);
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("Phase 1: 3-state MCP client health check detects unconfigured, waiting, active, and port drift", async () => {
  const fx = createIsolatedFixtures("roamer-p1-health-");
  const mcpStore = new McpConfigStore(fx.dataDir);
  await mcpStore.updateConfig({ enabled: true, exposedSources: ["codex"] });

  const server = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
    mcpConfigStore: mcpStore,
  });

  try {
    // 1. Initial unconfigured state
    const initial = (await (await fetch(`${server.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(initial.clients.codex.viewStatus, "unconfigured");

    // 2. Connect Codex -> configured_idle (not connected yet)
    const connectResp = await fetch(`${server.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ harness: "codex", action: "install" }),
    });
    assert.equal(connectResp.status, 200);
    const connected = (await connectResp.json()) as { clients: ClientConnectionsResponse["clients"] };
    assert.equal(connected.clients.codex.configured, true);
    assert.equal(
      connected.clients.codex.connected,
      false,
      "仅写入配置尚未建立真实 MCP 会话时严禁误报 connected=true",
    );
    assert.equal(connected.clients.codex.viewStatus, "configured_idle");

    // 3. Simulate MCP initialize session from Codex client -> ready & genuinely connected
    const initRes = await fetch(`${server.url}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          clientInfo: { name: "codex-mcp-client", version: "1.0.0" },
        },
      }),
    });
    assert.equal(initRes.status, 200);

    const activeStatus = (await (await fetch(`${server.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(activeStatus.clients.codex.viewStatus, "ready");
    assert.equal(activeStatus.clients.codex.transportState, "connected");
    assert.equal(activeStatus.clients.codex.connected, true);

    // 4. Tamper .codex/config.toml back to legacy HTTP URL -> drifted
    const tomlPath = path.join(fx.homeDir, ".codex", "config.toml");
    const rawToml = fs.readFileSync(tomlPath, "utf-8");
    fs.writeFileSync(
      tomlPath,
      rawToml.replace(
        /\[mcp_servers\.chat-roamer\][\s\S]*$/,
        '[mcp_servers.chat-roamer]\nurl = "http://127.0.0.1:19999/mcp"\n',
      ),
      "utf-8",
    );

    const driftedStatus = (await (await fetch(`${server.url}/api/clients/status`)).json()) as ClientConnectionsResponse;
    assert.equal(driftedStatus.clients.codex.viewStatus, "drifted");
    assert.ok(driftedStatus.clients.codex.diagnostic.lastError);

    // 5. Re-sync restores ready state
    const resyncResp = await fetch(`${server.url}/api/clients/connect`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ harness: "codex", action: "install" }),
    });
    assert.equal(resyncResp.status, 200);
    const resynced = (await resyncResp.json()) as { clients: ClientConnectionsResponse["clients"] };
    assert.equal(resynced.clients.codex.viewStatus, "ready");
  } finally {
    await server.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});

test("Phase 1: cold-start 3-tier usage stats fallback and structured app.jsonl logging", async () => {
  const fx = createIsolatedFixtures("roamer-p1-stats-");
  const server = await startArchiveServerAsync({
    port: 0,
    writeRuntimeFile: false,
    dataDir: fx.dataDir,
    userHome: fx.homeDir,
    stdioEntryPath: fx.stdioEntryPath,
    clientDistDir: fx.clientDistDir,
  });

  try {
    const pluginsList = (await (await fetch(`${server.url}/api/plugins`)).json()) as PluginsListResponse;
    const sourceIds = pluginsList.plugins.filter((p) => p.kind === "source" && p.enabled).map((p) => p.id);
    assert.ok(sourceIds.length >= 3);
    const [firstId, secondId, thirdId] = sourceIds;

    // Tier 3 initially -> first enabled source
    const initialStats = (await (await fetch(`${server.url}/api/stats/usage`)).json()) as UsageStatsSnapshot;
    assert.equal(initialStats.preferredSourceId, firstId);

    // Visit thirdId 3 times, then visit secondId once -> lastActive = secondId, mostFrequent = thirdId
    for (let i = 0; i < 3; i += 1) {
      await fetch(`${server.url}/api/stats/usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: thirdId }),
      });
    }
    const afterSecond = (await (
      await fetch(`${server.url}/api/stats/usage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceId: secondId }),
      })
    ).json()) as UsageStatsSnapshot;
    // Tier 1: last active source
    assert.equal(afterSecond.preferredSourceId, secondId);

    // Disable secondId -> Tier 2: falls back to most frequently visited enabled source (thirdId)
    const disableSecondRes = await fetch(`${server.url}/api/plugins/${encodeURIComponent(secondId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableSecondRes.status, 200);
    const tier2Stats = (await (await fetch(`${server.url}/api/stats/usage`)).json()) as UsageStatsSnapshot;
    assert.equal(tier2Stats.preferredSourceId, thirdId);

    // Disable thirdId -> Tier 3: falls back to first remaining enabled source (firstId)
    const disableThirdRes = await fetch(`${server.url}/api/plugins/${encodeURIComponent(thirdId)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Origin: server.url },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableThirdRes.status, 200);
    const tier3Stats = (await (await fetch(`${server.url}/api/stats/usage`)).json()) as UsageStatsSnapshot;
    assert.equal(tier3Stats.preferredSourceId, firstId);

    // Verify structured app.jsonl logs API & file persistence
    const logsRes = (await (await fetch(`${server.url}/api/logs?limit=20`)).json()) as AppLogsResponse;
    assert.ok(logsRes.entries.some((e) => e.scope === "server"));
    assert.equal(fs.existsSync(logsRes.logFilePath), true);
    const jsonlLines = fs.readFileSync(logsRes.logFilePath, "utf-8").trim().split(/\r?\n/);
    assert.ok(jsonlLines.length >= 1);
    assert.doesNotThrow(() => JSON.parse(jsonlLines[0]));
  } finally {
    await server.shutdown();
    fs.rmSync(fx.root, { recursive: true, force: true });
  }
});
