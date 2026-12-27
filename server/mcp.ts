import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { isPidAlive } from "../core/mailbox-runs";
import { formatProductDisplayVersion, getProductConfig } from "../shared/product";
import { loadLocalEnv, resolveAppDataDir } from "./env";
import { readPreferredPort } from "./services/mcp-config";
import { discoverRunningMcpUrl } from "./runtime-discovery";

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

function writeStdoutJson(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`);
}

const CLIENT_TAG_RE = /^[a-z][a-z0-9_-]{0,63}$/;

function resolveClientTag(argv = process.argv.slice(2)): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--client=")) {
      const value = arg.slice("--client=".length).trim().toLowerCase();
      if (CLIENT_TAG_RE.test(value)) return value;
    } else if (arg === "--client" && argv[i + 1]) {
      const value = argv[i + 1].trim().toLowerCase();
      if (CLIENT_TAG_RE.test(value)) return value;
    }
  }
  const fromEnv = process.env.ARCHIVE_MCP_CLIENT?.trim().toLowerCase() ?? "";
  return CLIENT_TAG_RE.test(fromEnv) ? fromEnv : undefined;
}

function resolveTargetMcpUrl(): string | null {
  const override = process.env.ARCHIVE_MCP_URL?.trim();
  if (override) return override;
  const discovered = discoverRunningMcpUrl();
  if (discovered) return discovered;
  // 显式指定 ARCHIVE_DATA_DIR 时严格绑定该实例的 runtime.json，主程序未启动时直接走离线握手与后台发现，避免误连同机其他发行版或进程。
  if (process.env.ARCHIVE_DATA_DIR?.trim()) return null;
  const port = Number(
    process.env.PORT || process.env.WEB_DEV_PORT || readPreferredPort(resolveAppDataDir()),
  );
  return `http://127.0.0.1:${port}/mcp`;
}

function resolveRetryIntervalMs(override?: number): number {
  if (typeof override === "number" && override >= 50) return override;
  const fromEnv = Number(process.env.ARCHIVE_MCP_RETRY_MS);
  return Number.isFinite(fromEnv) && fromEnv >= 50 ? fromEnv : 2500;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

function pickProtocolVersion(params?: Record<string, unknown>): string {
  const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
}

function buildLocalInitializeResponse(id: string | number | null, params?: Record<string, unknown>) {
  const product = getProductConfig();
  return {
    jsonrpc: "2.0",
    id,
    result: {
      protocolVersion: pickProtocolVersion(params),
      capabilities: { tools: { listChanged: true } },
      serverInfo: { name: product.packageName, version: formatProductDisplayVersion(product) },
    },
  };
}

/**
 * 轻量 MCP stdio 转发桥：
 * - 自动通过 `runtime.json` 发现主程序端口（含桌面端动态回退端口）
 * - 主程序未启动时先完成本地握手并后台自动探测重连，主程序就绪或换端口重启后自动续接并通知刷新工具列表
 * - 所有能力授权、隐私策略与实时调用统计均统一归主程序进程管控
 * - 在建立会话后订阅服务端 `GET /mcp` SSE 通知流，将工具变更广播实时转发给客户端
 */
export function startMcpStdioServer(explicitUrl?: string, retryIntervalOverride?: number): void {
  loadLocalEnv();
  const retryIntervalMs = resolveRetryIntervalMs(retryIntervalOverride);
  const clientTag = resolveClientTag();
  const bridgeInstanceId = randomUUID();
  const bridgeVersion = formatProductDisplayVersion();
  const appDataDir = resolveAppDataDir();
  const parentPid = process.ppid;
  const regTag = clientTag || "generic";
  const bridgeRegFile = path.join(path.resolve(appDataDir), "bridges", `${regTag}-${process.pid}.json`);
  try {
    fs.mkdirSync(path.dirname(bridgeRegFile), { recursive: true });
    fs.writeFileSync(
      bridgeRegFile,
      JSON.stringify(
        {
          pid: process.pid,
          ppid: parentPid,
          client: regTag,
          bridgeInstanceId,
          scriptPath: process.argv[1] || "",
          startedAt: new Date().toISOString(),
        },
        null,
        2,
      ),
      "utf8",
    );
  } catch {
    // 非致命：极端只读沙盒下不阻塞标准输入输出转发
  }
  const removeBridgeRegistration = () => {
    try {
      fs.rmSync(bridgeRegFile, { force: true });
    } catch {
      // ignore cleanup error
    }
  };
  process.once("exit", removeBridgeRegistration);
  let sessionId = "";
  let connectedUrl = "";
  let handshakePending = false;
  let revokedByServer = false;
  let lastInitializeParams: Record<string, unknown> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let sseController: AbortController | null = null;
  let sseStartedForSession = "";
  let reconnectTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectInFlight = false;
  let closed = false;

  const isRevokedResponse = (res: Response) =>
    res.status === 410 || res.headers.get("x-mcp-bridge-revoked") === "1";

  const baseBridgeHeaders = (): Record<string, string> => ({
    "X-Mcp-Transport": "stdio-bridge",
    "X-Mcp-Bridge-Id": bridgeInstanceId,
    "X-Mcp-Bridge-Version": bridgeVersion,
    ...(clientTag ? { "X-Mcp-Client": clientTag } : {}),
  });

  const currentTargetUrl = () => explicitUrl || resolveTargetMcpUrl();

  const stopReconnectLoop = () => {
    if (!reconnectTimer) return;
    clearInterval(reconnectTimer);
    reconnectTimer = null;
  };

  const resetSessionState = () => {
    sessionId = "";
    connectedUrl = "";
    sseStartedForSession = "";
    sseController?.abort();
    sseController = null;
  };

  const scheduleReconnect = () => {
    if (closed || reconnectTimer) return;
    reconnectTimer = setInterval(() => {
      if (closed || reconnectInFlight || !handshakePending) return;
      reconnectInFlight = true;
      queue = queue
        .then(async () => {
          if (closed || !handshakePending) return;
          const target = currentTargetUrl();
          if (!target) return;
          const ok = await ensureUpstreamSession(target);
          if (ok) {
            handshakePending = false;
            stopReconnectLoop();
            writeStdoutJson({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
          }
        })
        .catch(() => {
          // keep polling until upstream becomes reachable
        })
        .finally(() => {
          reconnectInFlight = false;
        });
    }, retryIntervalMs);
    reconnectTimer.unref();
  };

  const startNotificationStream = (targetUrl: string, sid: string) => {
    if (!sid || sseStartedForSession === sid || closed) return;
    sseStartedForSession = sid;
    sseController?.abort();
    const controller = new AbortController();
    sseController = controller;

    void (async () => {
      try {
        const res = await fetch(targetUrl, {
          method: "GET",
          headers: {
            Accept: "text/event-stream",
            "Mcp-Session-Id": sid,
            ...baseBridgeHeaders(),
          },
          signal: controller.signal,
        });
        if (isRevokedResponse(res)) {
          revokedByServer = true;
          resetSessionState();
          handshakePending = false;
          stopReconnectLoop();
          return;
        }
        if (!res.ok || !res.body) {
          if (!closed && !revokedByServer && sseStartedForSession === sid) {
            resetSessionState();
            handshakePending = true;
            scheduleReconnect();
          }
          return;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!closed) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split(/\r?\n\r?\n/);
          buffer = frames.pop() ?? "";
          for (const frame of frames) {
            const dataLines = frame
              .split(/\r?\n/)
              .filter((line) => line.startsWith("data:"))
              .map((line) => line.slice(5).trim());
            if (dataLines.length === 0) continue;
            const payload = dataLines.join("\n");
            try {
              const parsed = JSON.parse(payload) as unknown;
              writeStdoutJson(parsed);
            } catch {
              // ignore non-json SSE comments/events
            }
          }
        }
        if (!closed && !revokedByServer && !controller.signal.aborted && sseStartedForSession === sid) {
          resetSessionState();
          handshakePending = true;
          scheduleReconnect();
        }
      } catch {
        if (!closed && !revokedByServer && !controller.signal.aborted && sseStartedForSession === sid) {
          resetSessionState();
          handshakePending = true;
          scheduleReconnect();
        }
      }
    })();
  };

  async function postRpc(targetUrl: string, bodyText: string, sid?: string, reqId?: string): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      ...baseBridgeHeaders(),
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    if (reqId) headers["X-Mcp-Request-Id"] = reqId;
    return fetch(targetUrl, { method: "POST", headers, body: bodyText });
  }

  async function closeUpstreamSessionBestEffort(targetUrl: string, sid: string): Promise<void> {
    if (!targetUrl || !sid) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 400);
    timer.unref();
    try {
      await fetch(targetUrl, {
        method: "DELETE",
        headers: {
          "Mcp-Session-Id": sid,
          ...baseBridgeHeaders(),
        },
        signal: controller.signal,
      });
    } catch {
      // ignore teardown errors when upstream is already gone
    } finally {
      clearTimeout(timer);
    }
  }

  async function ensureUpstreamSession(targetUrl: string): Promise<boolean> {
    try {
      const initPayload = JSON.stringify({
        jsonrpc: "2.0",
        id: "__bridge_init__",
        method: "initialize",
        params: lastInitializeParams ?? {
          protocolVersion: SUPPORTED_PROTOCOL_VERSIONS[0],
          capabilities: {},
          clientInfo: { name: clientTag ?? "stdio-bridge", version: formatProductDisplayVersion() },
        },
      });
      const initRes = await postRpc(targetUrl, initPayload);
      if (isRevokedResponse(initRes)) {
        revokedByServer = true;
        handshakePending = false;
        stopReconnectLoop();
        resetSessionState();
        return false;
      }
      if (!initRes.ok) return false;
      revokedByServer = false;
      const nextSid = initRes.headers.get("mcp-session-id") ?? "";
      if (!nextSid) return false;
      sessionId = nextSid;
      connectedUrl = targetUrl;
      await postRpc(
        targetUrl,
        JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        sessionId,
      ).catch(() => undefined);
      startNotificationStream(targetUrl, sessionId);
      return true;
    } catch {
      return false;
    }
  }

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: JsonRpcRequest;
    try {
      parsed = JSON.parse(trimmed) as JsonRpcRequest;
    } catch {
      return;
    }

    const requestUuid = randomUUID();
    queue = queue.then(async () => {
      if (parsed.method === "initialize") {
        lastInitializeParams = parsed.params;
        revokedByServer = false;
      }

      const askArgs =
        parsed.method === "tools/call" &&
        parsed.params?.name === "roamer_ask" &&
        parsed.params.arguments &&
        typeof parsed.params.arguments === "object"
          ? (parsed.params.arguments as Record<string, unknown>)
          : null;
      const creating =
        Boolean(askArgs) &&
        !(typeof askArgs?.conversationId === "string" && askArgs.conversationId.trim().length > 0);
      let targetUrl = currentTargetUrl();
      if (!targetUrl) {
        resetSessionState();
        handshakePending = true;
        scheduleReconnect();
        if (parsed.id === undefined) return;
        if (parsed.method === "initialize") {
          writeStdoutJson(buildLocalInitializeResponse(parsed.id, parsed.params));
          return;
        }
        if (parsed.method === "ping") {
          writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: {} });
          return;
        }
        if (parsed.method === "tools/list") {
          writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
          return;
        }
        writeStdoutJson({
          jsonrpc: "2.0",
          id: parsed.id,
          error: {
            code: -32002,
            message: `${getProductConfig().productName}主程序尚未启动：请先打开${getProductConfig().productName}主程序并在顶栏打开「MCP 控制台」开启服务。`,
          },
        });
        return;
      }
      if (connectedUrl && targetUrl !== connectedUrl) {
        resetSessionState();
        handshakePending = true;
      }

      if (parsed.method === "notifications/initialized" && !sessionId) {
        const reconnected = await ensureUpstreamSession(targetUrl);
        if (!reconnected && !revokedByServer) {
          handshakePending = true;
          scheduleReconnect();
        } else {
          handshakePending = false;
          stopReconnectLoop();
        }
        return;
      }

      try {
        if (parsed.method !== "initialize" && !sessionId) {
          const wasPending = handshakePending;
          const ok = await ensureUpstreamSession(targetUrl);
          if (ok) {
            handshakePending = false;
            stopReconnectLoop();
            if (wasPending && parsed.method !== "tools/list") {
              writeStdoutJson({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
            }
          } else {
            if (!revokedByServer) {
              handshakePending = true;
              scheduleReconnect();
            }
            if (parsed.id === undefined) return;
            if (parsed.method === "ping") {
              writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: {} });
              return;
            }
            if (parsed.method === "tools/list") {
              writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
              return;
            }
            if (revokedByServer) {
              writeStdoutJson({
                jsonrpc: "2.0",
                id: parsed.id,
                error: {
                  code: -32004,
                  message: `该客户端连接已由用户在${getProductConfig().productName}中主动断开。`,
                },
              });
              return;
            }
          }
        }

        let res = await postRpc(targetUrl, trimmed, parsed.method === "initialize" ? undefined : sessionId || undefined, requestUuid);
        if (isRevokedResponse(res)) {
          revokedByServer = true;
          resetSessionState();
          handshakePending = false;
          stopReconnectLoop();
          if (parsed.id === undefined) return;
          if (parsed.method === "tools/list") {
            writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
            return;
          }
          writeStdoutJson({
            jsonrpc: "2.0",
            id: parsed.id,
            error: {
              code: -32004,
              message: `该客户端连接已由用户在${getProductConfig().productName}中主动断开。`,
            },
          });
          return;
        }
        let recoveredFromExpiry = false;
        if (!creating && (res.status === 400 || res.status === 404) && parsed.method !== "initialize") {
          resetSessionState();
          const rediscovered = currentTargetUrl();
          if (rediscovered && (await ensureUpstreamSession(rediscovered))) {
            targetUrl = rediscovered;
            recoveredFromExpiry = true;
            handshakePending = false;
            stopReconnectLoop();
            res = await postRpc(targetUrl, trimmed, sessionId, requestUuid);
          }
        }

        if (res.status === 503) {
          resetSessionState();
          handshakePending = true;
          scheduleReconnect();
          if (parsed.id === undefined) return;
          if (parsed.method === "initialize") {
            writeStdoutJson(buildLocalInitializeResponse(parsed.id, parsed.params));
            return;
          }
          if (parsed.method === "ping") {
            writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: {} });
            return;
          }
          if (parsed.method === "tools/list") {
            writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
            return;
          }
        }

        const nextSid = res.headers.get("mcp-session-id");
        if (nextSid) {
          sessionId = nextSid;
          connectedUrl = targetUrl;
          handshakePending = false;
          stopReconnectLoop();
          startNotificationStream(targetUrl, sessionId);
        }

        if (recoveredFromExpiry && parsed.method !== "tools/list") {
          writeStdoutJson({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
        }

        if (res.status === 202 || parsed.id === undefined) {
          return;
        }

        const text = await res.text();
        if (!text.trim() && !creating) return;
        const json = JSON.parse(text) as unknown;
        writeStdoutJson(json);
      } catch (err) {
        // 新建可能已经启动，响应丢失时只重连，不重放请求。
        if (creating) resetSessionState();
        // Attempt one transparent port re-discovery + reconnect when holding a stale endpoint
        const freshUrl = currentTargetUrl();
        if (freshUrl && !creating && parsed.method !== "initialize" && (freshUrl !== connectedUrl || sessionId)) {
          resetSessionState();
          if (await ensureUpstreamSession(freshUrl)) {
            try {
              handshakePending = false;
              stopReconnectLoop();
              const retryRes = await postRpc(freshUrl, trimmed, sessionId, requestUuid);
              if (retryRes.status === 202 || parsed.id === undefined) return;
              const retryText = await retryRes.text();
              if (retryText.trim()) {
                writeStdoutJson(JSON.parse(retryText) as unknown);
                if (parsed.method !== "tools/list") {
                  writeStdoutJson({ jsonrpc: "2.0", method: "notifications/tools/list_changed" });
                }
                return;
              }
            } catch {
              // fall through to offline/error handling
            }
          }
        }

        if (parsed.method === "initialize" && parsed.id !== undefined) {
          handshakePending = true;
          scheduleReconnect();
          writeStdoutJson(buildLocalInitializeResponse(parsed.id, parsed.params));
          return;
        }

        if (parsed.id === undefined) return;
        if (parsed.method === "ping") {
          writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: {} });
          return;
        }
        if (parsed.method === "tools/list") {
          handshakePending = true;
          scheduleReconnect();
          writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
          return;
        }

        handshakePending = true;
        scheduleReconnect();
        const msg = err instanceof Error ? err.message : String(err);
        writeStdoutJson({
          jsonrpc: "2.0",
          id: parsed.id,
          error: {
            code: -32002,
            message: creating
              ? "未收到新建结果，任务可能已启动。请先核对信箱，避免重复新建。"
              : `无法连接${getProductConfig().productName}主程序 (${targetUrl})：请先启动${getProductConfig().productName}主程序并在顶栏打开「MCP 控制台」开启服务。（${msg}）`,
          },
        });
      }
    });
  });

  const ppidPollMs = Math.max(
    100,
    Number(process.env.ROAMER_BRIDGE_PPID_POLL_MS) || 2500,
  );
  let ppidWatchdog: ReturnType<typeof setInterval> | null = null;

  const shutdownBridge = () => {
    if (closed) return;
    closed = true;
    if (ppidWatchdog) {
      clearInterval(ppidWatchdog);
      ppidWatchdog = null;
    }
    removeBridgeRegistration();
    const closingUrl = connectedUrl;
    const closingSid = sessionId;
    stopReconnectLoop();
    sseController?.abort();
    void queue
      .catch(() => undefined)
      .then(() => closeUpstreamSessionBestEffort(closingUrl, closingSid))
      .finally(() => {
        process.exit(0);
      });
  };

  if (Number.isInteger(parentPid) && parentPid > 1) {
    ppidWatchdog = setInterval(() => {
      if (!isPidAlive(parentPid)) {
        shutdownBridge();
      }
    }, ppidPollMs);
    ppidWatchdog.unref();
  }

  rl.on("close", shutdownBridge);
  process.stdin.once("end", shutdownBridge);
  process.stdin.once("close", shutdownBridge);
  process.once("SIGINT", shutdownBridge);
  process.once("SIGTERM", shutdownBridge);

  const initialTarget = currentTargetUrl();
  process.stderr.write(
    initialTarget
      ? `[mcp] Stdio bridge forwarding to main archive server at ${initialTarget}\n`
      : `[mcp] Stdio bridge waiting for main archive server runtime.json in ${resolveAppDataDir()}\n`,
  );
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startMcpStdioServer();
}
