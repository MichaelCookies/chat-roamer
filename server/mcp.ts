import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import { getProductConfig } from "../shared/product";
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

/**
 * 轻量 MCP stdio 转发桥：
 * - 自动通过 `runtime.json` 发现主程序端口（含桌面端动态回退端口）
 * - 所有能力授权、隐私策略与实时调用统计均统一归主程序进程管控
 * - 在建立会话后订阅服务端 `GET /mcp` SSE 通知流，将工具变更广播实时转发给客户端
 */
export function startMcpStdioServer(explicitUrl?: string): void {
  loadLocalEnv();
  let sessionId = "";
  let queue: Promise<void> = Promise.resolve();
  let sseController: AbortController | null = null;
  let sseStartedForSession = "";
  let closed = false;

  const currentTargetUrl = () => explicitUrl || resolveTargetMcpUrl();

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
        if (!res.ok || !res.body) return;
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
      } catch {
        // stream closed or aborted
      }
    })();
  };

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
      const targetUrl = currentTargetUrl();
      try {
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Mcp-Transport": "stdio-bridge",
        };
        if (sessionId) {
          headers["Mcp-Session-Id"] = sessionId;
        }

        const res = await fetch(targetUrl, {
          method: "POST",
          headers,
          body: trimmed,
        });

        const nextSid = res.headers.get("mcp-session-id");
        if (nextSid) {
          sessionId = nextSid;
          startNotificationStream(targetUrl, sessionId);
        }

        if (res.status === 202 || parsed.id === undefined) {
          return;
        }

        const text = await res.text();
        if (!text.trim()) return;
        const json = JSON.parse(text) as unknown;
        writeStdoutJson(json);
      } catch (err) {
        if (parsed.id === undefined) return;
        const msg = err instanceof Error ? err.message : String(err);
        writeStdoutJson({
          jsonrpc: "2.0",
          id: parsed.id,
          error: {
            code: -32002,
            message: `无法连接${getProductConfig().productName}主程序 (${targetUrl})：请先启动${getProductConfig().productName}主程序并在顶栏打开「MCP 控制台」开启服务。（${msg}）`,
          },
        });
      }
    });
  });

  rl.on("close", () => {
    closed = true;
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
