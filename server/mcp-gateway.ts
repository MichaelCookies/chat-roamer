import { dispatchTool } from "./mcp-dispatch";
import { ContextMailbox } from "./mailbox";
import crypto from "node:crypto";
import type http from "node:http";
import path from "node:path";
import type {
  ContextMail,
  Harness,
  McpCallLogEntry,
  McpCapabilitiesResponse,
  McpClientSessionSummary,
  McpConfig,
  McpConfigPatch,
  McpEffectiveSourceSummary,
  McpStatusResponse,
  McpToolName,
  McpToolSpec,
} from "../shared/types";
import {
  resolveCliCommand,
  resolveMailWorkspaceCwd,
  CliSupervisor,
} from "./context-cli";
import { McpConfigStore } from "./mcp-config";
import {
  buildEffectiveMcpTools,
  UNIFIED_MCP_TOOLS,
  type McpExecutionScope,
} from "./mcp-queries";
import type { SourcePluginRegistry } from "./providers/registry";
import { buildLoopbackCorsHeaders, validateBrowserOrigin } from "./security";

const PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];
const MAX_SESSIONS = 50;
const MAX_CALL_LOG = 30;

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

function summarizeArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args);
  if (keys.length === 0) return "{}";
  const parts: string[] = [];
  for (const key of keys.slice(0, 4)) {
    const raw = args[key];
    const str =
      typeof raw === "string"
        ? raw.length > 36
          ? `${raw.slice(0, 36)}…`
          : raw
        : JSON.stringify(raw);
    parts.push(`${key}=${str}`);
  }
  if (keys.length > 4) parts.push(`+${keys.length - 4}`);
  return parts.join(", ");
}

function readRawBody(req: http.IncomingMessage): Promise<string> {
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

function sendMcpJson(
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

export interface McpGatewayOptions {
  mailbox?: ContextMailbox;
  registry: SourcePluginRegistry;
  configStore?: McpConfigStore;
  stdioEntryPath?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  cli?: CliSupervisor;
  wakeRunner?: (item: ContextMail) => Promise<void>;
  canWakeSource?: (source: Harness) => boolean;
}

/**
 * 嵌入主程序进程的受控 MCP 策略网关：
 * - 默认关闭（`enabled: false`, `exposedSources: []`），完全受主程序配置控制
 * - 原生支持 Streamable HTTP (`POST/GET/DELETE /mcp`) 与兼容 SSE (`/mcp/sse` + `/mcp/messages`)
 * - 实时采集客户端会话与工具调用遥测供前端展示
 */
export class McpGateway {
  readonly mailbox: ContextMailbox;
  readonly cli: CliSupervisor;
  private readonly registry: SourcePluginRegistry;
  private readonly configStore: McpConfigStore;
  private readonly stdioEntryPath: string;
  private readonly stdioCommand?: string;
  private readonly stdioArgs?: string[];
  private readonly stdioEnv?: Record<string, string>;
  private readonly wakeRunner: (item: ContextMail) => Promise<void>;
  private readonly canWakeSource: (source: Harness) => boolean;

  private readonly sessions = new Map<string, McpClientSessionSummary>();
  private readonly sseClients = new Map<string, Set<http.ServerResponse>>();
  private readonly streamCleanup = new Map<http.ServerResponse, () => void>();
  private readonly recentCalls: McpCallLogEntry[] = [];
  private totalCalls = 0;
  private blockedCalls = 0;

  constructor(options: McpGatewayOptions) {
    this.cli = options.cli ?? new CliSupervisor();
    this.mailbox = options.mailbox ?? new ContextMailbox(undefined, options.registry.pluginHost);
    this.registry = options.registry;
    this.configStore = options.configStore ?? new McpConfigStore();
    this.stdioEntryPath =
      options.stdioEntryPath ?? path.resolve(process.cwd(), "dist/server/mcp.mjs");
    this.stdioCommand = options.stdioCommand;
    this.stdioArgs = options.stdioArgs;
    this.stdioEnv = options.stdioEnv;
    this.wakeRunner =
      options.wakeRunner ??
      (async (mail) => {
        const cwd = await resolveMailWorkspaceCwd(this.registry, mail);
        await this.cli.run(mail, { cwd, host: this.registry.pluginHost });
      });
    this.canWakeSource =
      options.canWakeSource ?? ((source) => Boolean(resolveCliCommand(source, undefined, this.registry.pluginHost)));
  }

  private resolveStdioLaunchSpec(baseUrl: string): {
    stdioCommand: string;
    stdioArgs: string[];
    stdioEnv: Record<string, string>;
  } {
    return {
      stdioCommand: this.stdioCommand || "node",
      stdioArgs: this.stdioArgs
        ? [...this.stdioArgs]
        : ["--no-warnings", this.stdioEntryPath],
      stdioEnv: {
        ...(this.stdioEnv ?? {}),
        ARCHIVE_MCP_URL: `${baseUrl}/mcp`,
      },
    };
  }

  private countActiveStreams(): number {
    let total = 0;
    for (const set of this.sseClients.values()) {
      total += set.size;
    }
    return total;
  }

  private addSseClient(sessionId: string, res: http.ServerResponse): void {
    let set = this.sseClients.get(sessionId);
    if (!set) {
      set = new Set<http.ServerResponse>();
      this.sseClients.set(sessionId, set);
    }
    set.add(res);
    const timer = setInterval(() => this.writeSse(res, ": ping\n\n"), 25_000);
    timer.unref();
    const cleanup = () => {
      if (!this.streamCleanup.delete(res)) return;
      clearInterval(timer);
      res.off("close", cleanup);
      res.off("finish", cleanup);
      this.removeSseClient(sessionId, res);
    };
    this.streamCleanup.set(res, cleanup);
    res.once("close", cleanup);
    res.once("finish", cleanup);
    res.once("error", cleanup);
  }

  private writeSse(res: http.ServerResponse, frame: string) {
    if (!this.streamCleanup.has(res)) return;
    if (!res.writableEnded && !res.destroyed) {
      try { res.write(frame); return; }
      catch { res.destroy(); }
    }
    this.streamCleanup.get(res)?.();
  }

  private closeSessionStreams(sid: string) {
    for (const res of this.sseClients.get(sid) ?? []) {
      this.streamCleanup.get(res)?.();
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }

  private removeSseClient(sessionId: string, res: http.ServerResponse): void {
    const set = this.sseClients.get(sessionId);
    if (!set) return;
    set.delete(res);
    if (set.size === 0) {
      this.sseClients.delete(sessionId);
      const session = this.sessions.get(sessionId);
      if (session) session.activeStream = false;
    }
  }

  private getEffectiveSources(config: McpConfig): McpEffectiveSourceSummary[] {
    const exposed = new Set(config.exposedSources);
    return this.registry
      .listPlugins()
      .filter((p) => p.enabled && exposed.has(p.id))
      .map((p) => ({
        id: p.id,
        name: p.name,
        title: p.title,
        dirExists: p.dirExists,
        capabilities: p.capabilities,
      }));
  }

  private buildToolSpecs(
    config: McpConfig,
    effectiveSources: McpEffectiveSourceSummary[],
  ): McpToolSpec[] {
    const defs = buildEffectiveMcpTools(
      config.enabledTools.filter((name) => name !== "archive_enqueue_context" || config.allowInjection),
      effectiveSources.map((s) => s.id),
      this.registry.collaborationIds(),
    );
    return defs.map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  getCapabilities(baseUrl: string): McpCapabilitiesResponse {
    const config = this.configStore.getConfig();
    const effectiveSources = this.getEffectiveSources(config);
    const stdio = this.resolveStdioLaunchSpec(baseUrl);
    return {
      enabled: config.enabled,
      endpoint: `${baseUrl}/mcp`,
      sseEndpoint: `${baseUrl}/mcp/sse`,
      stdioEntryPath: this.stdioEntryPath,
      ...stdio,
      protocolVersions: [...PROTOCOL_VERSIONS],
      effectiveSources,
      effectiveTools: this.buildToolSpecs(config, effectiveSources),
      privacy: config.privacy,
    };
  }

  getStatus(baseUrl: string): McpStatusResponse {
    const config = this.configStore.getConfig();
    const availableSources = this.registry.listPlugins();
    const effectiveSources = this.getEffectiveSources(config);
    const availableTools: McpToolSpec[] = UNIFIED_MCP_TOOLS.map((t) => ({
      name: t.name,
      description: t.description,
    }));
    const stdio = this.resolveStdioLaunchSpec(baseUrl);

    return {
      config,
      endpoint: `${baseUrl}/mcp`,
      sseEndpoint: `${baseUrl}/mcp/sse`,
      stdioEntryPath: this.stdioEntryPath,
      ...stdio,
      capabilitiesEndpoint: `${baseUrl}/api/mcp/capabilities`,
      protocolVersions: [...PROTOCOL_VERSIONS],
      availableSources,
      effectiveSources,
      availableTools,
      effectiveTools: this.buildToolSpecs(config, effectiveSources),
      telemetry: {
        activeStreams: this.countActiveStreams(),
        totalCalls: this.totalCalls,
        blockedCalls: this.blockedCalls,
        sessions: Array.from(this.sessions.values()).sort((a, b) =>
          b.lastActiveAt.localeCompare(a.lastActiveAt),
        ),
        recentCalls: [...this.recentCalls],
      },
    };
  }

  async updateConfig(
    patch: McpConfigPatch,
    baseUrl: string,
  ): Promise<McpStatusResponse> {
    const next = await this.configStore.updateConfig(patch);
    this.mailbox.notifyPolicyChanged();
    if (!next.enabled) {
      this.closeAllStreams();
    } else {
      this.broadcastNotification("notifications/tools/list_changed");
    }
    return this.getStatus(baseUrl);
  }

  notifyToolsChanged(): void {
    this.mailbox.notifyPolicyChanged();
    if (this.configStore.getConfig().enabled) {
      this.broadcastNotification("notifications/tools/list_changed");
    }
  }

  closeAllStreams(): void {
    for (const sid of this.sseClients.keys()) this.closeSessionStreams(sid);
  }

  private broadcastNotification(method: string): void {
    if (this.sseClients.size === 0) return;
    const frame = `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method })}\n\n`;
    for (const set of this.sseClients.values()) {
      for (const res of set) this.writeSse(res, frame);
    }
  }

  private detectTransport(
    req: http.IncomingMessage,
    pathname: string,
  ): "streamable-http" | "sse" | "stdio-bridge" {
    const header = String(req.headers["x-mcp-transport"] || "").toLowerCase();
    if (header === "stdio-bridge") return "stdio-bridge";
    if (pathname === "/mcp/sse" || pathname === "/mcp/messages") return "sse";
    return "streamable-http";
  }

  private touchSession(
    sessionId: string,
    transport: "streamable-http" | "sse" | "stdio-bridge",
    options: {
      clientName?: string;
      defaultClientName?: string;
      clientVersion?: string;
      incrementCall?: boolean;
      activeStream?: boolean;
    } = {},
  ): McpClientSessionSummary {
    const now = new Date().toISOString();
    let existing = this.sessions.get(sessionId);
    if (!existing) {
      if (this.sessions.size >= MAX_SESSIONS) {
        let oldestKey: string | null = null;
        let oldestTime = "";
        for (const [k, s] of this.sessions.entries()) {
          if (!oldestTime || s.lastActiveAt < oldestTime) {
            oldestTime = s.lastActiveAt;
            oldestKey = k;
          }
        }
        if (oldestKey) this.sessions.delete(oldestKey);
      }
      existing = {
        sessionId,
        clientName: options.clientName || options.defaultClientName || "MCP Client",
        clientVersion: options.clientVersion,
        transport,
        connectedAt: now,
        lastActiveAt: now,
        callCount: 0,
        activeStream: Boolean(options.activeStream),
      };
      this.sessions.set(sessionId, existing);
    } else {
      existing.lastActiveAt = now;
      existing.transport = transport;
      if (options.clientName) existing.clientName = options.clientName;
      if (options.clientVersion) existing.clientVersion = options.clientVersion;
      if (options.activeStream !== undefined) {
        existing.activeStream = options.activeStream;
      }
    }
    if (options.incrementCall) {
      existing.callCount += 1;
    }
    return existing;
  }

  private recordCall(entry: Omit<McpCallLogEntry, "id" | "timestamp">): void {
    this.totalCalls += 1;
    if (entry.blocked) {
      this.blockedCalls += 1;
    }
    this.recentCalls.unshift({
      id: crypto.randomUUID(),
      timestamp: new Date().toISOString(),
      ...entry,
    });
    if (this.recentCalls.length > MAX_CALL_LOG) {
      this.recentCalls.length = MAX_CALL_LOG;
    }
  }

  private async executeRpcRequest(
    rpc: JsonRpcRequest,
    sessionId: string,
    transport: "streamable-http" | "sse" | "stdio-bridge",
    fallbackClientName: string,
    signal?: AbortSignal,
  ): Promise<JsonRpcResponse | null> {
    const { id, method, params = {} } = rpc;
    if (!method) {
      if (id === undefined) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32600, message: "Invalid JSON-RPC request: missing method" },
      };
    }

    // JSON-RPC Notification（无 id 字段）无需响应结果
    if (id === undefined) {
      if (method === "notifications/initialized") {
        this.touchSession(sessionId, transport);
      }
      return null;
    }

    const started = Date.now();
    const config = this.configStore.getConfig();
    const effectiveSources = this.getEffectiveSources(config);

    if (method === "initialize") {
      const clientInfo =
        params.clientInfo && typeof params.clientInfo === "object"
          ? (params.clientInfo as Record<string, unknown>)
          : {};
      const clientName =
        typeof clientInfo.name === "string" && clientInfo.name.trim()
          ? clientInfo.name.trim()
          : fallbackClientName;
      const clientVersion =
        typeof clientInfo.version === "string" && clientInfo.version.trim()
          ? clientInfo.version.trim()
          : undefined;
      const requestedProtocol =
        typeof params.protocolVersion === "string"
          ? params.protocolVersion
          : PROTOCOL_VERSIONS[0];
      const protocolVersion = PROTOCOL_VERSIONS.includes(requestedProtocol)
        ? requestedProtocol
        : PROTOCOL_VERSIONS[0];

      const session = this.touchSession(sessionId, transport, {
        clientName,
        clientVersion,
      });
      this.recordCall({
        sessionId,
        clientName: session.clientName,
        transport,
        method: "initialize",
        durationMs: Date.now() - started,
        ok: true,
      });

      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: { tools: { listChanged: true } },
          serverInfo: {
            name: "chat-roamer-mcp",
            version: "2.0.0",
          },
        },
      };
    }

    const session = this.touchSession(sessionId, transport, {
      defaultClientName: fallbackClientName,
    });

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      const tools = buildEffectiveMcpTools(
        config.enabledTools.filter((name) => name !== "archive_enqueue_context" || config.allowInjection),
        effectiveSources.map((s) => s.id),
        this.registry.collaborationIds(),
      );
      this.recordCall({
        sessionId,
        clientName: session.clientName,
        transport,
        method: "tools/list",
        argsSummary: `${tools.length} tools`,
        durationMs: Date.now() - started,
        ok: true,
      });
      return { jsonrpc: "2.0", id, result: { tools } };
    }

    if (method === "tools/call") {
      const toolName = typeof params.name === "string" ? params.name : "";
      const args =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      this.touchSession(sessionId, transport, { incrementCall: true });

      const isMail =
        toolName === "archive_enqueue_context" ||
        toolName === "archive_pull_context" ||
        toolName === "archive_wait_for_context";
      const argsSummary = isMail ? "信箱参数已隐藏" : summarizeArgs(args);
      const denied = toolName === "archive_enqueue_context" && !config.allowInjection;
      if (!config.enabled || denied || !config.enabledTools.includes(toolName as McpToolName)) {
        const msg = !config.enabled ? "MCP 服务已关闭" : denied
          ? "MCP 上下文投递未授权（allowInjection 已关闭）"
          : `工具 ${toolName || "(empty)"} 未在主程序 MCP 配置中启用`;
        this.recordCall({
          sessionId,
          clientName: session.clientName,
          transport,
          method: "tools/call",
          toolName,
          argsSummary,
          durationMs: Date.now() - started,
          ok: false,
          blocked: true,
          errorMessage: msg,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: msg }] },
        };
      }

      if (effectiveSources.length === 0 && toolName !== "archive_list_sources") {
        const msg =
          "主程序 MCP 尚未勾选任何授权数据源，请先在档案馆「MCP 控制台」勾选至少一个数据源。";
        this.recordCall({
          sessionId,
          clientName: session.clientName,
          transport,
          method: "tools/call",
          toolName,
          argsSummary,
          durationMs: Date.now() - started,
          ok: false,
          blocked: true,
          errorMessage: msg,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: { isError: true, content: [{ type: "text", text: msg }] },
        };
      }

      const scope: McpExecutionScope = {
        registry: this.registry,
        allowedSourceIds: effectiveSources.map((s) => s.id),
        privacy: config.privacy,
      };

      try {
        const data = await dispatchTool({ mailbox: this.mailbox, configStore: this.configStore,
          getEffectiveSources: cfg => this.getEffectiveSources(cfg),
          wakeRunner: this.wakeRunner, canWakeSource: this.canWakeSource,
        }, scope, config, toolName, args, session.clientName, isMail, signal);

        this.recordCall({
          sessionId,
          clientName: session.clientName,
          transport,
          method: "tools/call",
          toolName,
          argsSummary,
          durationMs: Date.now() - started,
          ok: true,
        });

        return {
          jsonrpc: "2.0",
          id,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify(data, null, 2),
              },
            ],
          },
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const blocked =
          message.includes("未在主程序") || message.includes("隐私策略") || message.includes("maxHops");
        this.recordCall({
          sessionId,
          clientName: session.clientName,
          transport,
          method: "tools/call",
          toolName,
          argsSummary,
          durationMs: Date.now() - started,
          ok: false,
          blocked,
          errorMessage: message,
        });
        return {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: message }],
          },
        };
      }
    }

    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  async handleHttpRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    pathname: string,
    url: URL,
  ): Promise<boolean> {
    if (
      pathname !== "/mcp" &&
      pathname !== "/mcp/sse" &&
      pathname !== "/mcp/messages"
    ) {
      return false;
    }

    const method = req.method || "GET";
    const originCheck = validateBrowserOrigin(req);
    const corsHeaders = buildLoopbackCorsHeaders(originCheck.allowedOrigin);

    if (!originCheck.ok) {
      sendMcpJson(
        res,
        403,
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32003,
            message: originCheck.reason || "拒绝跨源请求",
          },
        },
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
      if (sid) {
        this.closeSessionStreams(sid);
        this.sessions.delete(sid);
      }
      sendMcpJson(res, 200, { ok: true }, corsHeaders);
      return true;
    }

    const config = this.configStore.getConfig();
    const transport = this.detectTransport(req, pathname);
    const ua = String(req.headers["user-agent"] || "").trim();
    const fallbackClientName =
      transport === "stdio-bridge"
        ? "Stdio Bridge Client"
        : ua
          ? ua.split(/[ /\s]/)[0] || "HTTP Client"
          : "HTTP Client";

    if (!config.enabled) {
      let rpcId: string | number | null = null;
      let rpcMethod = method === "GET" ? "sse/connect" : "http/post";
      let reqSession = String(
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
      this.recordCall({
        sessionId: reqSession,
        clientName: fallbackClientName,
        transport,
        method: rpcMethod,
        durationMs: 0,
        ok: false,
        blocked: true,
        errorMessage: "MCP 服务在主程序中处于关闭状态",
      });
      sendMcpJson(
        res,
        503,
        {
          jsonrpc: "2.0",
          id: rpcId,
          error: {
            code: -32003,
            message:
              "MCP 服务未开启：请在会话漫游机主程序顶栏打开「MCP 控制台」，开启服务并勾选授权数据源。",
          },
        },
        corsHeaders,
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
      this.addSseClient(sessionId, res);
      this.touchSession(sessionId, "sse", {
        defaultClientName: fallbackClientName,
        activeStream: true,
      });
      this.writeSse(res,
        `event: endpoint\ndata: /mcp/messages?sessionId=${encodeURIComponent(sessionId)}\n\n`,
      );
      return true;
    }

    // Legacy HTTP + SSE: POST /mcp/messages?sessionId=...
    if (pathname === "/mcp/messages" && method === "POST") {
      const sessionId = String(
        url.searchParams.get("sessionId") || req.headers["mcp-session-id"] || "",
      ).trim();
      const sseSet = this.sseClients.get(sessionId);
      const sseRes = sseSet ? Array.from(sseSet).at(-1) : undefined;
      if (!sessionId || !sseRes) {
        sendMcpJson(
          res,
          404,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32001, message: "SSE 会话不存在或已断开" },
          },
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
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          },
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
          const rpcResp = await this.executeRpcRequest(
            parsed, sessionId, "sse", fallbackClientName, rpcAbort.signal,
          );
          if (rpcResp && !rpcAbort.signal.aborted) {
            this.writeSse(sseRes, `event: message\ndata: ${JSON.stringify(rpcResp)}\n\n`);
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

    // Streamable HTTP: GET /mcp (optional server-initiated SSE notification stream)
    if (pathname === "/mcp" && method === "GET") {
      const sessionId =
        String(req.headers["mcp-session-id"] || "").trim() ||
        crypto.randomUUID();
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "Mcp-Session-Id": sessionId,
        ...corsHeaders,
      });
      this.addSseClient(sessionId, res);
      this.touchSession(sessionId, "streamable-http", {
        defaultClientName: fallbackClientName,
        activeStream: true,
      });
      this.writeSse(res, ": connected\n\n");
      return true;
    }

    // Streamable HTTP: POST /mcp
    if (pathname === "/mcp" && method === "POST") {
      const raw = await readRawBody(req);
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        sendMcpJson(
          res,
          400,
          {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error" },
          },
          corsHeaders,
        );
        return true;
      }

      const incomingSid = String(req.headers["mcp-session-id"] || "").trim();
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
              const resp = await this.executeRpcRequest(
                item as JsonRpcRequest,
                sessionId,
                transport,
                fallbackClientName,
                rpcAbort.signal,
              );
              if (resp) responses.push(resp);
            }
          }
          if (rpcAbort.signal.aborted) return true;
          if (responses.length === 0) {
            res.writeHead(202, {
              "Mcp-Session-Id": sessionId,
              ...corsHeaders,
            });
            res.end();
            return true;
          }
          sendMcpJson(res, 200, responses, corsHeaders, {
            "Mcp-Session-Id": sessionId,
          });
          return true;
        }

        if (!parsed || typeof parsed !== "object") {
          sendMcpJson(
            res,
            400,
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32600, message: "Invalid Request" },
            },
            corsHeaders,
          );
          return true;
        }

        const resp = await this.executeRpcRequest(
          parsed as JsonRpcRequest,
          sessionId,
          transport,
          fallbackClientName,
          rpcAbort.signal,
        );
        if (rpcAbort.signal.aborted) return true;
        if (!resp) {
          res.writeHead(202, {
            "Mcp-Session-Id": sessionId,
            ...corsHeaders,
          });
          res.end();
          return true;
        }
        sendMcpJson(res, 200, resp, corsHeaders, { "Mcp-Session-Id": sessionId });
        return true;
      } finally {
        res.off("close", onClose);
      }
    }

    sendMcpJson(res, 405, { error: "Method Not Allowed" }, corsHeaders);
    return true;
  }
}
