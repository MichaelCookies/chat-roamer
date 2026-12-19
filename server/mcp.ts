import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { formatProductDisplayVersion, getProductConfig } from "../shared/product";
import { loadLocalEnv } from "./env";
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

function resolveTargetMcpUrl(): string {
  const override = process.env.ARCHIVE_MCP_URL?.trim();
  if (override) return override;
  const discovered = discoverRunningMcpUrl();
  if (discovered) return discovered;
  const port = Number(
    process.env.PORT || process.env.WEB_DEV_PORT || 18180,
  );
  return `http://127.0.0.1:${port}/mcp`;
}

function resolveRetryIntervalMs(override?: number): number {
  if (typeof override === "number" && override >= 50) return override;
  const fromEnv = Number(process.env.ARCHIVE_MCP_RETRY_MS);
  return Number.isFinite(fromEnv) && fromEnv >= 50 ? fromEnv : 2500;
}

const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];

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
  let sessionId = "";
  let connectedUrl = "";
  let handshakePending = false;
  let lastInitializeParams: Record<string, unknown> | undefined;
  let queue: Promise<void> = Promise.resolve();
  let sseController: AbortController | null = null;
  let sseStartedForSession = "";
  let reconnectTimer: ReturnType<typeof setInterval> | null = null;
  let reconnectInFlight = false;
  let closed = false;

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
          const ok = await ensureUpstreamSession(currentTargetUrl());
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
            "X-Mcp-Transport": "stdio-bridge",
          },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          if (!closed && sseStartedForSession === sid) {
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
        if (!closed && !controller.signal.aborted && sseStartedForSession === sid) {
          resetSessionState();
          handshakePending = true;
          scheduleReconnect();
        }
      } catch {
        if (!closed && !controller.signal.aborted && sseStartedForSession === sid) {
          resetSessionState();
          handshakePending = true;
          scheduleReconnect();
        }
      }
    })();
  };

  async function postRpc(targetUrl: string, bodyText: string, sid?: string): Promise<Response> {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "X-Mcp-Transport": "stdio-bridge",
    };
    if (sid) headers["Mcp-Session-Id"] = sid;
    return fetch(targetUrl, { method: "POST", headers, body: bodyText });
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
          clientInfo: { name: "stdio-bridge", version: "1.3.0" },
        },
      });
      const initRes = await postRpc(targetUrl, initPayload);
      if (!initRes.ok) return false;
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

    queue = queue.then(async () => {
      if (parsed.method === "initialize") {
        lastInitializeParams = parsed.params;
      }

      const creating = parsed.method === "tools/call" && parsed.params?.name === "archive_create_conversation";
      let targetUrl = currentTargetUrl();
      if (connectedUrl && targetUrl !== connectedUrl) {
        resetSessionState();
        handshakePending = true;
      }

      if (parsed.method === "notifications/initialized" && !sessionId) {
        const reconnected = await ensureUpstreamSession(targetUrl);
        if (!reconnected) {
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
          const ok = await ensureUpstreamSession(targetUrl);
          if (ok) {
            handshakePending = false;
            stopReconnectLoop();
          } else {
            handshakePending = true;
            scheduleReconnect();
            if (parsed.id === undefined) return;
            if (parsed.method === "ping") {
              writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: {} });
              return;
            }
            if (parsed.method === "tools/list") {
              writeStdoutJson({ jsonrpc: "2.0", id: parsed.id, result: { tools: [] } });
              return;
            }
          }
        }

        let res = await postRpc(targetUrl, trimmed, parsed.method === "initialize" ? undefined : sessionId || undefined);
        if (!creating && (res.status === 400 || res.status === 404) && parsed.method !== "initialize") {
          resetSessionState();
          targetUrl = currentTargetUrl();
          if (await ensureUpstreamSession(targetUrl)) {
            handshakePending = false;
            stopReconnectLoop();
            res = await postRpc(targetUrl, trimmed, sessionId);
          }
        }

        if (res.status === 503 && parsed.method === "initialize" && parsed.id !== undefined) {
          handshakePending = true;
          scheduleReconnect();
          writeStdoutJson(buildLocalInitializeResponse(parsed.id, parsed.params));
          return;
        }

        const nextSid = res.headers.get("mcp-session-id");
        if (nextSid) {
          sessionId = nextSid;
          connectedUrl = targetUrl;
          handshakePending = false;
          stopReconnectLoop();
          startNotificationStream(targetUrl, sessionId);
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
        if (!creating && parsed.method !== "initialize" && (freshUrl !== connectedUrl || sessionId)) {
          resetSessionState();
          if (await ensureUpstreamSession(freshUrl)) {
            try {
              handshakePending = false;
              stopReconnectLoop();
              const retryRes = await postRpc(freshUrl, trimmed, sessionId);
              if (retryRes.status === 202 || parsed.id === undefined) return;
              const retryText = await retryRes.text();
              if (retryText.trim()) {
                writeStdoutJson(JSON.parse(retryText) as unknown);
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

  rl.on("close", () => {
    closed = true;
    stopReconnectLoop();
    sseController?.abort();
    void queue.finally(() => {
      process.exit(0);
    });
  });

  process.stderr.write(
    `[mcp] Stdio bridge forwarding to main archive server at ${currentTargetUrl()}\n`,
  );
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  startMcpStdioServer();
}
