import crypto from "node:crypto";
import type http from "node:http";
import { getProductConfig } from "../../shared/product";
import type { McpClientSessionSummary } from "../../shared/types";
import { buildLoopbackCorsHeaders, validateBrowserOrigin } from "../security";

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export type McpTransportKind = "streamable-http" | "sse" | "stdio-bridge";

export interface McpRequestMeta {
  clientHint?: string;
  bridgeInstanceId?: string;
  bridgeVersion?: string;
  requestId?: string;
}

export interface McpHttpTransportContext {
  isEnabled: () => boolean;
  isClientRevoked?: (clientHint?: string) => boolean;
  hasSession: (sessionId: string) => boolean;
  closeSession: (sessionId: string) => void;
  getLatestSseClient: (sessionId: string) => http.ServerResponse | undefined;
  addSseClient: (sessionId: string, res: http.ServerResponse) => void;
  writeSse: (res: http.ServerResponse, frame: string) => void;
  touchSession: (
    sessionId: string,
    transport: McpTransportKind,
    options?: {
      clientName?: string;
      clientHint?: string;
      bridgeInstanceId?: string;
      bridgeVersion?: string;
      defaultClientName?: string;
      clientVersion?: string;
      incrementCall?: boolean;
      activeStream?: boolean;
    },
  ) => McpClientSessionSummary;
  recordDisabledCall: (entry: {
    sessionId: string;
    clientName: string;
    transport: McpTransportKind;
    method: string;
  }) => void;
  executeRpcRequest: (
    rpc: JsonRpcRequest,
    sessionId: string,
    transport: McpTransportKind,
    fallbackClientName: string,
    signal?: AbortSignal,
    meta?: McpRequestMeta,
  ) => Promise<JsonRpcResponse | null>;
}

const CLIENT_HINT_RE = /^[a-z][a-z0-9_-]{0,63}$/;
const SAFE_TOKEN_RE = /^[A-Za-z0-9._:-]{1,96}$/;

export function parseMcpClientHint(req: http.IncomingMessage): string | undefined {
  const raw = String(req.headers["x-mcp-client"] || "").trim().toLowerCase();
  return CLIENT_HINT_RE.test(raw) ? raw : undefined;
}

export function parseMcpRequestMeta(req: http.IncomingMessage): McpRequestMeta {
  const clientHint = parseMcpClientHint(req);
  const rawBridgeId = String(req.headers["x-mcp-bridge-id"] || "").trim();
  const rawBridgeVer = String(req.headers["x-mcp-bridge-version"] || "").trim();
  const rawReqId = String(req.headers["x-mcp-request-id"] || "").trim();
  return {
    clientHint,
    bridgeInstanceId: SAFE_TOKEN_RE.test(rawBridgeId) ? rawBridgeId : undefined,
    bridgeVersion: SAFE_TOKEN_RE.test(rawBridgeVer) ? rawBridgeVer : undefined,
    requestId: SAFE_TOKEN_RE.test(rawReqId) ? rawReqId : undefined,
  };
}

export function detectMcpTransport(req: http.IncomingMessage, pathname: string): McpTransportKind {
  const header = String(req.headers["x-mcp-transport"] || "").toLowerCase();
  if (header === "stdio-bridge") return "stdio-bridge";
  if (pathname === "/mcp/sse" || pathname === "/mcp/messages") return "sse";
  return "streamable-http";
}

export function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 2 * 1024 * 1024) {
        req.destroy();
        reject(new Error("MCP 请求体过大"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf-8"));
    });
    req.on("error", reject);
  });
}

export function sendMcpJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
  corsHeaders: Record<string, string> = {},
  extraHeaders: Record<string, string> = {},
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...corsHeaders,
    ...extraHeaders,
  });
  res.end(JSON.stringify(payload));
}

async function handleDisabledGateway(
  ctx: McpHttpTransportContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  method: string,
  transport: McpTransportKind,
  fallbackClientName: string,
  corsHeaders: Record<string, string>,
): Promise<boolean> {
  let rpcId: string | number | null = null;
  let rpcMethod = method === "GET" ? "sse/connect" : "http/post";
  const reqSession = String(
    req.headers["mcp-session-id"] || url.searchParams.get("sessionId") || "uninitialized",
  );
  if (method === "POST") {
    try {
      const raw = await readRawBody(req);
      const parsed = JSON.parse(raw) as JsonRpcRequest;
      if (parsed && typeof parsed === "object") {
        if (parsed.id !== undefined) rpcId = parsed.id;
        if (typeof parsed.method === "string") rpcMethod = parsed.method;
      }
    } catch {
      // ignore parse error when disabled
    }
  }
  ctx.recordDisabledCall({
    sessionId: reqSession,
    clientName: fallbackClientName,
    transport,
    method: rpcMethod,
  });
  sendMcpJson(
    res,
    503,
    {
      jsonrpc: "2.0",
      id: rpcId,
      error: {
        code: -32003,
        message: `MCP 服务未开启：请在${getProductConfig().productName}主程序顶栏打开「MCP 控制台」，开启服务并勾选授权数据源。`,
      },
    },
    corsHeaders,
  );
  return true;
}

async function handleLegacySsePost(
  ctx: McpHttpTransportContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  fallbackClientName: string,
  corsHeaders: Record<string, string>,
  meta?: McpRequestMeta,
): Promise<boolean> {
  const sessionId = String(url.searchParams.get("sessionId") || req.headers["mcp-session-id"] || "").trim();
  const sseRes = sessionId ? ctx.getLatestSseClient(sessionId) : undefined;
  if (!sessionId || !sseRes) {
    sendMcpJson(
      res,
      404,
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "SSE 会话不存在或已断开" } },
      corsHeaders,
    );
    return true;
  }

  const raw = await readRawBody(req);
  let parsed: JsonRpcRequest;
  try {
    parsed = JSON.parse(raw) as JsonRpcRequest;
  } catch {
    sendMcpJson(
      res,
      400,
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      corsHeaders,
    );
    return true;
  }

  const rpcAbort = new AbortController();
  const abort = () => rpcAbort.abort();
  if (res.destroyed || sseRes.destroyed || sseRes.writableEnded) abort();
  res.once("close", abort);
  sseRes.once("close", abort);
  sseRes.once("finish", abort);
  try {
    if (!rpcAbort.signal.aborted) {
      const rpcResp = await ctx.executeRpcRequest(parsed, sessionId, "sse", fallbackClientName, rpcAbort.signal, meta);
      if (rpcResp && !rpcAbort.signal.aborted) {
        ctx.writeSse(sseRes, `event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`);
      }
    }
    if (!res.destroyed && !res.writableEnded) {
      res.writeHead(202, corsHeaders);
      res.end();
    }
  } finally {
    res.off("close", abort);
    sseRes.off("close", abort);
    sseRes.off("finish", abort);
  }
  return true;
}

function isInitializePayload(parsed: unknown): boolean {
  if (Array.isArray(parsed)) {
    return parsed.some(
      (item) => Boolean(item && typeof item === "object" && (item as JsonRpcRequest).method === "initialize"),
    );
  }
  return Boolean(parsed && typeof parsed === "object" && (parsed as JsonRpcRequest).method === "initialize");
}

function extractNegotiatedProtocolVersion(resp: JsonRpcResponse | JsonRpcResponse[] | null): string | undefined {
  const list = Array.isArray(resp) ? resp : resp ? [resp] : [];
  for (const item of list) {
    const result = item?.result as Record<string, unknown> | undefined;
    if (result && typeof result.protocolVersion === "string" && result.protocolVersion.trim()) {
      return result.protocolVersion.trim();
    }
  }
  return undefined;
}

async function handleStreamablePost(
  ctx: McpHttpTransportContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  transport: McpTransportKind,
  fallbackClientName: string,
  corsHeaders: Record<string, string>,
  meta?: McpRequestMeta,
): Promise<boolean> {
  const raw = await readRawBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    sendMcpJson(
      res,
      400,
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      corsHeaders,
    );
    return true;
  }

  const incomingSid = String(req.headers["mcp-session-id"] || "").trim();
  const initializing = isInitializePayload(parsed);
  // MCP Streamable HTTP 规范：携带未知或已失效的 Mcp-Session-Id 时返回 HTTP 404，触发客户端重新 initialize
  if (incomingSid && !initializing && !ctx.hasSession(incomingSid)) {
    const reqId =
      parsed && !Array.isArray(parsed) && typeof parsed === "object" && (parsed as JsonRpcRequest).id !== undefined
        ? (parsed as JsonRpcRequest).id!
        : null;
    sendMcpJson(
      res,
      404,
      {
        jsonrpc: "2.0",
        id: reqId,
        error: { code: -32001, message: "Session not found or expired; please re-initialize" },
      },
      corsHeaders,
    );
    return true;
  }

  const sessionId = incomingSid || crypto.randomUUID();
  const rpcAbort = new AbortController();
  if (res.destroyed || res.writableEnded) return true;
  const onClose = () => {
    if (!res.writableFinished) rpcAbort.abort();
  };
  res.once("close", onClose);
  try {
    if (Array.isArray(parsed)) {
      const responses: JsonRpcResponse[] = [];
      for (const item of parsed) {
        if (rpcAbort.signal.aborted) return true;
        if (item && typeof item === "object") {
          const resp = await ctx.executeRpcRequest(
            item as JsonRpcRequest,
            sessionId,
            transport,
            fallbackClientName,
            rpcAbort.signal,
            meta,
          );
          if (resp) responses.push(resp);
        }
      }
      if (rpcAbort.signal.aborted) return true;
      if (responses.length === 0) {
        res.writeHead(202, { "Mcp-Session-Id": sessionId, ...corsHeaders });
        res.end();
        return true;
      }
      const negotiated = extractNegotiatedProtocolVersion(responses);
      sendMcpJson(res, 200, responses, corsHeaders, {
        "Mcp-Session-Id": sessionId,
        ...(negotiated ? { "MCP-Protocol-Version": negotiated } : {}),
      });
      return true;
    }

    if (!parsed || typeof parsed !== "object") {
      sendMcpJson(
        res,
        400,
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
        corsHeaders,
      );
      return true;
    }

    const resp = await ctx.executeRpcRequest(
      parsed as JsonRpcRequest,
      sessionId,
      transport,
      fallbackClientName,
      rpcAbort.signal,
      meta,
    );
    if (rpcAbort.signal.aborted) return true;
    if (!resp) {
      res.writeHead(202, { "Mcp-Session-Id": sessionId, ...corsHeaders });
      res.end();
      return true;
    }
    const negotiated = extractNegotiatedProtocolVersion(resp);
    sendMcpJson(res, 200, resp, corsHeaders, {
      "Mcp-Session-Id": sessionId,
      ...(negotiated ? { "MCP-Protocol-Version": negotiated } : {}),
    });
    return true;
  } finally {
    res.off("close", onClose);
  }
}

export async function handleMcpHttpRequest(
  ctx: McpHttpTransportContext,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  pathname: string,
  url: URL,
): Promise<boolean> {
  if (pathname !== "/mcp" && pathname !== "/mcp/sse" && pathname !== "/mcp/messages") {
    return false;
  }

  const method = req.method || "GET";
  const originCheck = validateBrowserOrigin(req);
  const corsHeaders = buildLoopbackCorsHeaders(originCheck.allowedOrigin);

  if (!originCheck.ok) {
    sendMcpJson(
      res,
      403,
      { jsonrpc: "2.0", id: null, error: { code: -32003, message: originCheck.reason || "拒绝跨源请求" } },
      corsHeaders,
    );
    return true;
  }

  if (method === "OPTIONS") {
    res.writeHead(204, corsHeaders);
    res.end();
    return true;
  }

  if (pathname === "/mcp" && method === "DELETE") {
    const sid = String(req.headers["mcp-session-id"] || "").trim();
    if (sid) ctx.closeSession(sid);
    sendMcpJson(res, 200, { ok: true }, corsHeaders);
    return true;
  }

  const transport = detectMcpTransport(req, pathname);
  const meta = parseMcpRequestMeta(req);
  const clientHint = meta.clientHint;
  const ua = String(req.headers["user-agent"] || "").trim();
  const fallbackClientName =
    clientHint ??
    (transport === "stdio-bridge"
      ? "Stdio Bridge Client"
      : ua
        ? ua.split(/[ /\s]/)[0] || "HTTP Client"
        : "HTTP Client");

  if (!ctx.isEnabled()) {
    return handleDisabledGateway(ctx, req, res, url, method, transport, fallbackClientName, corsHeaders);
  }

  if (transport === "stdio-bridge" && ctx.isClientRevoked?.(clientHint)) {
    sendMcpJson(
      res,
      410,
      {
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32004,
          message: "该客户端自动连接已由用户在主程序中主动断开。",
        },
      },
      corsHeaders,
      { "X-Mcp-Bridge-Revoked": "1" },
    );
    return true;
  }

  // Legacy HTTP + SSE: GET /mcp/sse
  if (pathname === "/mcp/sse" && method === "GET") {
    const sessionId = crypto.randomUUID();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      ...corsHeaders,
    });
    ctx.addSseClient(sessionId, res);
    ctx.touchSession(sessionId, "sse", {
      defaultClientName: fallbackClientName,
      clientHint,
      bridgeInstanceId: meta.bridgeInstanceId,
      bridgeVersion: meta.bridgeVersion,
      activeStream: true,
    });
    ctx.writeSse(res, `event: endpoint\ndata: /mcp/messages?sessionId=${encodeURIComponent(sessionId)}\n\n`);
    return true;
  }

  // Legacy HTTP + SSE: POST /mcp/messages?sessionId=...
  if (pathname === "/mcp/messages" && method === "POST") {
    return handleLegacySsePost(ctx, req, res, url, fallbackClientName, corsHeaders, meta);
  }

  // Streamable HTTP: GET /mcp (optional server-initiated SSE notification stream)
  if (pathname === "/mcp" && method === "GET") {
    const incomingSid = String(req.headers["mcp-session-id"] || "").trim();
    if (incomingSid && !ctx.hasSession(incomingSid)) {
      sendMcpJson(
        res,
        404,
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32001, message: "Session not found or expired; please re-initialize" },
        },
        corsHeaders,
      );
      return true;
    }
    const sessionId = incomingSid || crypto.randomUUID();
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "Mcp-Session-Id": sessionId,
      ...corsHeaders,
    });
    ctx.addSseClient(sessionId, res);
    ctx.touchSession(sessionId, transport, {
      defaultClientName: fallbackClientName,
      clientHint,
      bridgeInstanceId: meta.bridgeInstanceId,
      bridgeVersion: meta.bridgeVersion,
      activeStream: true,
    });
    ctx.writeSse(res, ": connected\n\n");
    return true;
  }

  // Streamable HTTP: POST /mcp
  if (pathname === "/mcp" && method === "POST") {
    return handleStreamablePost(ctx, req, res, transport, fallbackClientName, corsHeaders, meta);
  }

  sendMcpJson(res, 405, { error: "Method Not Allowed" }, corsHeaders);
  return true;
}
