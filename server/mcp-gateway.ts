import { isMailNeedsReview } from "../shared/mail-status";
import { ContextMailbox, harness, mailTarget, mailText, normalizeCwd } from "./mailbox";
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
  getProjectProgressForMcp,
  listConversationsForMcp,
  listSourcesForMcp,
  probeConversationActivityForMcp,
  readConversationForMcp,
  searchConversationsForMcp,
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
    this.mailbox = options.mailbox ?? new ContextMailbox();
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
        await this.cli.run(mail, { cwd });
      });
    this.canWakeSource =
      options.canWakeSource ?? ((source) => Boolean(resolveCliCommand(source)));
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
        let data: unknown;
        if (isMail) {
          const target = harness(args.targetSource);
          if (!scope.allowedSourceIds.includes(target)) throw new Error("目标数据源未在主程序 MCP 配置中授权");
          if (toolName === "archive_enqueue_context") {
            const requestedMode = args.deliveryMode;
            if (
              requestedMode !== undefined &&
              requestedMode !== "next_prompt" &&
              requestedMode !== "wake_on_stop" &&
              requestedMode !== "run_now"
            ) {
              throw new Error("投递方式无效");
            }
            const parsedTarget = mailTarget(args);
            let targetClientChannel: "desktop" | "cli" | undefined;
            if (target === "antigravity" && parsedTarget.targetConversationId) {
              const agyInst = this.registry.getEnabledInstance("antigravity");
              if (agyInst) {
                const detail = await agyInst
                  .getConversation(parsedTarget.targetConversationId)
                  .catch(() => null);
                if (detail?.clientChannel) targetClientChannel = detail.clientChannel;
              }
            }

            const effectiveMaxHops =
              typeof args.maxHops === "number" ? args.maxHops : config.defaultMaxHops;
            if (
              requestedMode === "run_now" &&
              typeof args.hopCount === "number" &&
              args.hopCount >= effectiveMaxHops
            ) {
              throw new Error("达到 maxHops，拒绝继续自动唤醒");
            }

            const standbyWaiting = this.mailbox.isTargetStandby(parsedTarget);
            const hasPendingReview = await this.mailbox.hasUnresolvedReviewForTarget(parsedTarget);
            let probe:
              | Awaited<ReturnType<typeof probeConversationActivityForMcp>>
              | undefined;
            if (parsedTarget.targetConversationId) {
              probe = await probeConversationActivityForMcp(
                scope,
                target,
                parsedTarget.targetConversationId,
              );
              if (probe.status === "denied" && requestedMode === "run_now") {
                throw new Error(probe.reason || "当前隐私策略禁止唤醒该会话");
              }
              if (probe.clientChannel && !targetClientChannel) {
                targetClientChannel = probe.clientChannel;
              }
            }

            const probedStatus = probe ? (probe.activityState ?? probe.status) : undefined;
            const targetBusy =
              probe?.activityState === "writing" ||
              probe?.activityState === "waiting_tool" ||
              probe?.status === "busy";
            const storedMode =
              requestedMode === "wake_on_stop" || (requestedMode === "run_now" && targetBusy)
                ? "wake_on_stop"
                : "next_prompt";
            const enqueuePayload = {
              ...args,
              deliveryMode: storedMode,
              originLabel: args.originLabel ?? `来自 ${session.clientName}`,
              ...(targetClientChannel ? { targetClientChannel } : {}),
              maxHops: effectiveMaxHops,
            };

            const canAutoWakeCandidate =
              config.allowAutoWake &&
              !standbyWaiting &&
              !hasPendingReview &&
              Boolean(parsedTarget.targetConversationId) &&
              !(target === "antigravity" && targetClientChannel !== "cli") &&
              this.canWakeSource(target) &&
              probe?.status === "idle";

            let resultMail: ContextMail;
            let autoWoke = false;

            if (canAutoWakeCandidate) {
              // 先预演链上实际 hopCount（若链已存在且达到 maxHops 则按请求类型拒绝或回退仅排队）
              const existingChain =
                typeof args.chainId === "string"
                  ? (await this.mailbox.list()).filter((m) => m.chainId === args.chainId)
                  : [];
              const chainLimit = existingChain.length
                ? Math.min(effectiveMaxHops, ...existingChain.map((m) => m.maxHops))
                : effectiveMaxHops;
              const projectedHop = Math.max(
                1,
                typeof args.hopCount === "number" ? args.hopCount : 1,
                ...existingChain.map((m) => m.hopCount + 1),
              );
              if (projectedHop >= chainLimit) {
                if (requestedMode === "run_now") {
                  throw new Error("达到 maxHops，拒绝继续自动唤醒");
                }
                resultMail = await this.mailbox.enqueue(enqueuePayload, "mcp");
              } else {
                try {
                  resultMail = await this.mailbox.enqueueAndStartRun(
                    enqueuePayload,
                    "mcp",
                    this.wakeRunner,
                  );
                  autoWoke = true;
                } catch {
                  // 若同一瞬间已有后台运行，则回退为安全入队等待，不丢消息
                  resultMail = await this.mailbox.enqueue(enqueuePayload, "mcp");
                }
              }
            } else {
              if (requestedMode === "run_now") {
                const existingChain =
                  typeof args.chainId === "string"
                    ? (await this.mailbox.list()).filter((m) => m.chainId === args.chainId)
                    : [];
                const chainLimit = existingChain.length
                  ? Math.min(effectiveMaxHops, ...existingChain.map((m) => m.maxHops))
                  : effectiveMaxHops;
                const projectedHop = Math.max(
                  1,
                  typeof args.hopCount === "number" ? args.hopCount : 1,
                  ...existingChain.map((m) => m.hopCount + 1),
                );
                if (projectedHop >= chainLimit) {
                  throw new Error("达到 maxHops，拒绝继续自动唤醒");
                }
              }
              resultMail = await this.mailbox.enqueue(enqueuePayload, "mcp");
            }

            const { id, status, chainId, hopCount, maxHops, expiresAt } =
              resultMail;
            data = {
              id,
              status,
              autoWoke,
              standbyWaiting,
              ...(probedStatus ? { targetActivityStatus: probedStatus } : {}),
              chainId,
              hopCount,
              maxHops,
              expiresAt,
            };
          } else if (toolName === "archive_wait_for_context") {
            const rawSec = args.timeoutSec === undefined ? 50 : Number(args.timeoutSec);
            if (!Number.isFinite(rawSec) || rawSec < 0.05 || rawSec > 300) {
              throw new Error("timeoutSec 需为 0.05 至 300 秒之间的数值");
            }
            const waitResult = await this.mailbox.waitForClaim(args, {
              timeoutMs: Math.round(rawSec * 1000),
              signal,
              authorize: () => {
                const liveCfg = this.configStore.getConfig();
                if (!liveCfg.enabled || !liveCfg.enabledTools.includes("archive_wait_for_context")) {
                  return false;
                }
                const liveSources = this.getEffectiveSources(liveCfg);
                return liveSources.some((s) => s.id === target);
              },
            });
            data = {
              item: waitResult.item,
              formattedText: waitResult.item ? mailText(waitResult.item) : undefined,
              timedOut: waitResult.timedOut,
              ...(waitResult.stopped
                ? {
                    stopped: true,
                    notice: "用户已在会话漫游机结束自动待命，请停止等待循环。",
                  }
                : {}),
            };
          } else {
            data = {
              item: await this.mailbox.claim(
                args,
                "mcp",
                () => !signal?.aborted,
                () => {
                  const liveCfg = this.configStore.getConfig();
                  if (!liveCfg.enabled || !liveCfg.enabledTools.includes("archive_pull_context")) {
                    return false;
                  }
                  return this.getEffectiveSources(liveCfg).some((s) => s.id === target);
                },
              ),
            };
          }
        } else if (toolName === "archive_list_sources") {
          data = listSourcesForMcp(scope);
        } else if (toolName === "archive_list_conversations") {
          data = await listConversationsForMcp(scope, {
            live: args.live === true,
            source: typeof args.source === "string" ? args.source : undefined,
            query: typeof args.query === "string" ? args.query : undefined,
            cwd: typeof args.cwd === "string" ? args.cwd : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
            includeArchived:
              typeof args.includeArchived === "boolean"
                ? args.includeArchived
                : undefined,
            includeInternal:
              typeof args.includeInternal === "boolean"
                ? args.includeInternal
                : undefined,
          });
        } else if (toolName === "archive_read_conversation") {
          const ref = typeof args.idOrUri === "string" ? args.idOrUri : "";
          if (!ref.trim()) throw new Error("idOrUri 不能为空");
          const readResult = await readConversationForMcp(scope, {
            source: typeof args.source === "string" ? args.source : undefined,
            idOrUri: ref,
            live: typeof args.live === "boolean" ? args.live : undefined,
            sinceTurn: typeof args.sinceTurn === "number" ? args.sinceTurn : undefined,
            sinceMessageId: typeof args.sinceMessageId === "string" ? args.sinceMessageId : undefined,
            mode:
              args.mode === "recent" ||
              args.mode === "summary" ||
              args.mode === "range" ||
              args.mode === "full"
                ? args.mode
                : undefined,
            turnStart:
              typeof args.turnStart === "number" ? args.turnStart : undefined,
            turnEnd: typeof args.turnEnd === "number" ? args.turnEnd : undefined,
            maxTurns:
              typeof args.maxTurns === "number" ? args.maxTurns : undefined,
            includeToolCalls:
              typeof args.includeToolCalls === "boolean"
                ? args.includeToolCalls
                : undefined,
            includeThoughts:
              typeof args.includeThoughts === "boolean"
                ? args.includeThoughts
                : undefined,
            maxCharsPerMessage:
              typeof args.maxCharsPerMessage === "number"
                ? args.maxCharsPerMessage
                : undefined,
          });
          if (
            readResult.source === "codex" ||
            readResult.source === "claude" ||
            readResult.source === "antigravity"
          ) {
            const targetId = readResult.id.toLowerCase();
            let normalizedCwd: string | undefined;
            if (readResult.cwd) {
              try {
                normalizedCwd = normalizeCwd(readResult.cwd);
              } catch {
                normalizedCwd = undefined;
              }
            }
            const items = await this.mailbox.list();
            let queuedCount = 0;
            let runningCount = 0;
            let needsReviewCount = 0;
            for (const m of items) {
              if (m.targetSource !== readResult.source) continue;
              const matches = m.targetConversationId
                ? m.targetConversationId === targetId
                : Boolean(normalizedCwd && m.targetCwd === normalizedCwd);
              if (!matches) continue;
              if (isMailNeedsReview(m)) needsReviewCount += 1;
              else if (m.status === "queued") queuedCount += 1;
              else if (m.status === "running") runningCount += 1;
            }
            data = {
              ...readResult,
              collaborationStatus: {
                activityState: readResult.activityState ?? "idle",
                standbyWaiting: this.mailbox.isTargetStandby({
                  targetSource: readResult.source,
                  targetConversationId: readResult.id,
                  targetCwd: readResult.cwd,
                }),
                queuedCount,
                runningCount,
                ...(needsReviewCount > 0 ? { needsReviewCount } : {}),
              },
            };
          } else {
            data = readResult;
          }
        } else if (toolName === "archive_search") {
          const q = typeof args.query === "string" ? args.query : "";
          if (!q.trim()) throw new Error("query 不能为空");
          data = await searchConversationsForMcp(scope, {
            query: q,
            source: typeof args.source === "string" ? args.source : undefined,
            cwd: typeof args.cwd === "string" ? args.cwd : undefined,
            includeThoughts:
              typeof args.includeThoughts === "boolean"
                ? args.includeThoughts
                : undefined,
            includeArchived:
              typeof args.includeArchived === "boolean"
                ? args.includeArchived
                : undefined,
            limit: typeof args.limit === "number" ? args.limit : undefined,
          });
        } else if (toolName === "archive_project_progress") {
          const kw =
            typeof args.cwdOrKeyword === "string" ? args.cwdOrKeyword : "";
          if (!kw.trim()) throw new Error("cwdOrKeyword 不能为空");
          data = await getProjectProgressForMcp(scope, {
            cwdOrKeyword: kw,
            sources: Array.isArray(args.sources)
              ? args.sources.filter((s): s is string => typeof s === "string")
              : undefined,
            maxConversations:
              typeof args.maxConversations === "number"
                ? args.maxConversations
                : undefined,
            recentTurnsPerConversation:
              typeof args.recentTurnsPerConversation === "number"
                ? args.recentTurnsPerConversation
                : undefined,
          });
        } else {
          throw new Error(`Unknown tool: ${toolName}`);
        }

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
