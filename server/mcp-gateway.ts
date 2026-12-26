import { dispatchTool } from "./mcp-dispatch";
import { ContextMailbox } from "./mailbox";
import { buildTargetActivityProbe } from "./mailbox-view";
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
  createCliConversation,
  supportsCliCreate,
  runCliCreate,
  type CliRunOptions,
  resolveCliCommand,
  resolveMailWorkspaceCwd,
  CliSupervisor,
} from "./context-cli";
import { resolveAppDataDir, resolveDefaultStdioEntryPath } from "./env";
import { resolveStandaloneNodeExecutable, stagedMcpBridgePath } from "./hook-config";
import type { ModelCatalogStore } from "../core/model-catalog";
import { McpConfigStore } from "./mcp-config";
import { formatProductDisplayVersion } from "../shared/product";
import {
  buildEffectiveMcpTools,
  needsInjection,
  UNIFIED_MCP_TOOLS,
  type McpExecutionScope,
} from "./mcp-queries";
import type { SourcePluginRegistry } from "./providers/registry";
import {
  handleMcpHttpRequest,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./mcp-transport";

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_SESSIONS = 50;
const SESSION_IDLE_TTL_MS = 30 * 60_000;
const MAX_CALL_LOG = 30;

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

export interface McpGatewayOptions {
  mailbox?: ContextMailbox;
  registry: SourcePluginRegistry;
  modelCatalog?: ModelCatalogStore;
  configStore?: McpConfigStore;
  stdioEntryPath?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  cli?: CliSupervisor;
  cliCreateRunner?: (mail: ContextMail, options: CliRunOptions) => Promise<void>;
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
  cliCreateRunner?: McpGatewayOptions["cliCreateRunner"];
  readonly createCli = new CliSupervisor((mail, opts) =>
    (this.cliCreateRunner ?? runCliCreate)(mail, {
      host: this.registry.pluginHost,
      ...(opts ?? {}),
    }),
  );
  private readonly registry: SourcePluginRegistry;
  private readonly modelCatalog?: ModelCatalogStore;
  private readonly configStore: McpConfigStore;
  private readonly stdioEntryPath: string;
  private readonly stdioCommand?: string;
  private readonly stdioArgs?: string[];
  private readonly stdioEnv?: Record<string, string>;
  private readonly wakeRunner: (item: ContextMail) => Promise<void>;
  private readonly canWakeSource: (source: Harness) => boolean;

  private readonly sessions = new Map<string, McpClientSessionSummary>();
  private readonly sessionToolFingerprints = new Map<string, string>();
  private readonly sessionLoadedToolCounts = new Map<string, number>();
  private readonly sseClients = new Map<string, Set<http.ServerResponse>>();
  private readonly streamCleanup = new Map<http.ServerResponse, () => void>();
  private readonly recentCalls: McpCallLogEntry[] = [];
  private totalCalls = 0;
  private blockedCalls = 0;

  constructor(options: McpGatewayOptions) {
    this.cli = options.cli ?? new CliSupervisor();
    this.cliCreateRunner = options.cliCreateRunner;
    this.mailbox = options.mailbox ?? new ContextMailbox(undefined, options.registry.pluginHost);
    this.registry = options.registry;
    this.modelCatalog = options.modelCatalog;
    this.configStore = options.configStore ?? new McpConfigStore();
    this.stdioEntryPath =
      options.stdioEntryPath ?? resolveDefaultStdioEntryPath();
    this.stdioCommand = options.stdioCommand;
    this.stdioArgs = options.stdioArgs;
    this.stdioEnv = options.stdioEnv;
    this.wakeRunner =
      options.wakeRunner ??
      (async (mail) => {
        const [cwd, extraEnv] = await Promise.all([
          resolveMailWorkspaceCwd(this.registry, mail),
          this.registry.resolveConversationResumeEnv(mail.targetSource, mail.targetConversationId),
        ]);
        await this.cli.run(mail, {
          cwd,
          extraEnv,
          host: this.registry.pluginHost,
          probeActivityTimestamp: buildTargetActivityProbe(this.registry, mail),
        });
      });
    this.canWakeSource =
      options.canWakeSource ?? ((source) => Boolean(resolveCliCommand(source, undefined, this.registry.pluginHost)));
  }

  createConversation(input: Record<string, unknown>, origin: ContextMail["origin"]) {
    return createCliConversation(this.registry, this.mailbox, this.createCli, input, origin, !!this.cliCreateRunner);
  }

  private resolveStdioLaunchSpec(_baseUrl: string): {
    stdioCommand: string;
    stdioArgs: string[];
    stdioEnv: Record<string, string>;
  } {
    const dataDir = this.registry.pluginHost.dataDir ?? resolveAppDataDir();
    const isElectron = Boolean(process.versions.electron || this.stdioEnv?.ELECTRON_RUN_AS_NODE === "1");
    const installDir = isElectron && this.stdioCommand ? path.dirname(path.resolve(this.stdioCommand)) : undefined;
    const standaloneNode = resolveStandaloneNodeExecutable(installDir);
    const bridgeScript = stagedMcpBridgePath(dataDir);
    if (standaloneNode) {
      return {
        stdioCommand: standaloneNode,
        stdioArgs: ["--no-warnings", bridgeScript],
        stdioEnv: { ARCHIVE_DATA_DIR: path.resolve(dataDir) },
      };
    }
    return {
      stdioCommand: this.stdioCommand || "node",
      stdioArgs: this.stdioArgs
        ? [bridgeScript]
        : ["--no-warnings", bridgeScript],
      stdioEnv: {
        ARCHIVE_DATA_DIR: path.resolve(dataDir),
        ...(this.stdioEnv ?? {}),
      },
    };
  }

  getToolsetFingerprint(): string {
    const config = this.configStore.getConfig();
    const effectiveSources = this.getEffectiveSources(config);
    const tools = this.buildToolSpecs(config, effectiveSources);
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          version: formatProductDisplayVersion(),
          tools: tools.map((t) => ({ name: t.name, inputSchema: t.inputSchema })),
        }),
      )
      .digest("hex")
      .slice(0, 16);
  }

  private pruneExpiredSessions(nowMs = Date.now()): void {
    for (const [sid, session] of this.sessions.entries()) {
      if (session.activeStream || (this.sseClients.get(sid)?.size ?? 0) > 0) continue;
      const lastMs = Date.parse(session.lastActiveAt);
      if (Number.isFinite(lastMs) && nowMs - lastMs > SESSION_IDLE_TTL_MS) {
        this.sessions.delete(sid);
        this.sessionToolFingerprints.delete(sid);
        this.sessionLoadedToolCounts.delete(sid);
      }
    }
  }

  hasSession(sessionId: string): boolean {
    if (!sessionId) return false;
    this.pruneExpiredSessions();
    return this.sessions.has(sessionId);
  }

  private matchSessionHarnesses(session: Pick<McpClientSessionSummary, "clientName" | "clientHint">): string[] {
    const plugins = this.registry.listPlugins();
    const hint = session.clientHint?.trim().toLowerCase();
    if (hint) {
      const exact = plugins.find((p) => p.id.toLowerCase() === hint);
      if (exact) return [exact.id];
    }
    const client = session.clientName.trim().toLowerCase();
    if (!client) return [];
    const matched: string[] = [];
    for (const plugin of plugins) {
      const id = plugin.id.toLowerCase();
      const name = plugin.name.toLowerCase();
      if (client === id || client.includes(id) || (name && client.includes(name))) {
        matched.push(plugin.id);
      }
    }
    return matched;
  }

  getActiveClientHarnesses(): Set<string> {
    this.pruneExpiredSessions();
    const active = new Set<string>();
    for (const session of this.sessions.values()) {
      for (const id of this.matchSessionHarnesses(session)) {
        active.add(id);
      }
    }
    return active;
  }

  /**
   * 返回已完成 `tools/list` 拉取的各客户端及其最新挂载工具数量。
   */
  getLoadedToolsByClient(): Map<string, number> {
    this.pruneExpiredSessions();
    const loaded = new Map<string, number>();
    for (const [sid, session] of this.sessions.entries()) {
      const count = this.sessionLoadedToolCounts.get(sid);
      if (count === undefined) continue;
      for (const id of this.matchSessionHarnesses(session)) {
        const prev = loaded.get(id);
        if (prev === undefined || count > prev) {
          loaded.set(id, count);
        }
      }
    }
    return loaded;
  }

  /**
   * 立即驱逐指定客户端归属的全部内存 MCP 会话（用于强制重启或断开清理后消除已死进程的残留假绿灯）。
   */
  evictClientSessions(clientId: string): number {
    const target = clientId.trim().toLowerCase();
    if (!target) return 0;
    let evicted = 0;
    for (const [sid, session] of Array.from(this.sessions.entries())) {
      const matched = this.matchSessionHarnesses(session).some(
        (id) => id.toLowerCase() === target,
      );
      if (!matched) continue;
      this.closeSessionStreams(sid);
      this.sessions.delete(sid);
      this.sessionToolFingerprints.delete(sid);
      this.sessionLoadedToolCounts.delete(sid);
      evicted += 1;
    }
    return evicted;
  }

  /**
   * 仅当某助手已有活跃 MCP 会话、且所有匹配会话记录的工具指纹都落后于当前工具集时，
   * 才认为客户端尚未响应工具/权限更新，需要重载或重启客户端。
   */
  getStaleSessionClientHarnesses(): Set<string> {
    this.pruneExpiredSessions();
    const current = this.getToolsetFingerprint();
    const seen = new Set<string>();
    const fresh = new Set<string>();
    for (const [sid, session] of this.sessions.entries()) {
      const harnesses = this.matchSessionHarnesses(session);
      if (harnesses.length === 0) continue;
      const recorded = this.sessionToolFingerprints.get(sid);
      for (const id of harnesses) {
        seen.add(id);
        if (!recorded || recorded === current) {
          fresh.add(id);
        }
      }
    }
    const stale = new Set<string>();
    for (const id of seen) {
      if (!fresh.has(id)) stale.add(id);
    }
    return stale;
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
      if (session) {
        session.activeStream = false;
        // stdio-bridge 在会话存活期全程持有 GET /mcp 通知流；流断开意味着桥接进程已退出或被强杀（重连会分配新 sessionId）
        if (session.transport === "stdio-bridge") {
          this.sessions.delete(sessionId);
          this.sessionToolFingerprints.delete(sessionId);
          this.sessionLoadedToolCounts.delete(sessionId);
        }
      }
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
    return buildEffectiveMcpTools(
      config.enabledTools,
      effectiveSources.map(s => s.id),
      this.registry.collaborationIds(),
      {
        allowInjection: config.enabled && config.allowInjection,
        createSources: effectiveSources.filter(s => supportsCliCreate(s.capabilities)).map(s => s.id),
        renameSources: effectiveSources.filter(s => s.capabilities.supportsConversationRename && this.registry.pluginHost.hasPermission(s.id, "spawn_cli")).map(s => s.id),
      },
    );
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
    this.pruneExpiredSessions();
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

  private touchSession(
    sessionId: string,
    transport: "streamable-http" | "sse" | "stdio-bridge",
    options: {
      clientName?: string;
      clientHint?: string;
      defaultClientName?: string;
      clientVersion?: string;
      incrementCall?: boolean;
      activeStream?: boolean;
    } = {},
  ): McpClientSessionSummary {
    this.pruneExpiredSessions();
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
        if (oldestKey) {
          this.sessions.delete(oldestKey);
          this.sessionToolFingerprints.delete(oldestKey);
          this.sessionLoadedToolCounts.delete(oldestKey);
        }
      }
      existing = {
        sessionId,
        clientName: options.clientName || options.defaultClientName || "MCP Client",
        clientHint: options.clientHint,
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
      if (options.clientHint) existing.clientHint = options.clientHint;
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
    clientHint?: string,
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
        this.touchSession(sessionId, transport, { clientHint });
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
        clientHint,
        clientVersion,
      });
      this.sessionToolFingerprints.set(sessionId, this.getToolsetFingerprint());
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
            version: formatProductDisplayVersion(),
          },
        },
      };
    }

    const session = this.touchSession(sessionId, transport, {
      defaultClientName: fallbackClientName,
      clientHint,
    });

    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }

    if (method === "tools/list") {
      const tools = this.buildToolSpecs(config, effectiveSources);
      this.sessionToolFingerprints.set(sessionId, this.getToolsetFingerprint());
      this.sessionLoadedToolCounts.set(sessionId, tools.length);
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
        needsInjection(toolName) ||
        toolName === "archive_pull_context" ||
        toolName === "archive_wait_for_context";
      const argsSummary = isMail ? "消息内容已隐藏" : summarizeArgs(args);
      const denied = needsInjection(toolName) && !config.allowInjection;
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
          createConversation: input => this.createConversation(input, "mcp"),
          renameConversation: (source, id, title) => this.registry.renameConversation(source, id, title),
          updateWorkspaceAlias: (source, cwd, name) => this.registry.updateWorkspaceAlias(source, cwd, name),
          wakeRunner: this.wakeRunner,
          canWakeSource: this.canWakeSource,
          canCreateSource: (source) =>
            supportsCliCreate(this.registry.capabilities(source)) &&
            this.registry.pluginHost.hasPermission(source, "spawn_cli"),
          canRenameSource: (source) =>
            Boolean(this.registry.capabilities(source).supportsConversationRename) &&
            this.registry.pluginHost.hasPermission(source, "spawn_cli"),
          isTaskRunning: (mailId) => this.cli.isRunning(mailId) || this.createCli.isRunning(mailId),
          getModelCatalogSummary: this.modelCatalog
            ? async (source) => {
                const res = await this.modelCatalog!.getCatalog(source);
                const cat = res.catalog;
                return {
                  ...(cat.defaultModel ? { defaultModel: cat.defaultModel } : {}),
                  models: cat.models.map((m) => ({
                    id: m.id,
                    label: m.name,
                    ...(m.supportedEfforts?.length
                      ? { efforts: m.supportedEfforts.map((e) => e.value) }
                      : {}),
                  })),
                  ...(cat.serviceTiers?.length
                    ? { serviceTiers: cat.serviceTiers.map((t) => t.value) }
                    : {}),
                };
              }
            : undefined,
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
    return handleMcpHttpRequest(
      {
        isEnabled: () => this.configStore.getConfig().enabled,
        hasSession: (sid) => this.hasSession(sid),
        closeSession: (sid) => {
          this.closeSessionStreams(sid);
          this.sessions.delete(sid);
          this.sessionToolFingerprints.delete(sid);
          this.sessionLoadedToolCounts.delete(sid);
        },
        getLatestSseClient: (sid) => {
          const set = this.sseClients.get(sid);
          return set ? Array.from(set).at(-1) : undefined;
        },
        addSseClient: (sid, sseRes) => this.addSseClient(sid, sseRes),
        writeSse: (sseRes, frame) => this.writeSse(sseRes, frame),
        touchSession: (sid, transport, options) => this.touchSession(sid, transport, options),
        recordDisabledCall: (entry) => {
          this.recordCall({
            ...entry,
            durationMs: 0,
            ok: false,
            blocked: true,
            errorMessage: "MCP 服务在主程序中处于关闭状态",
          });
        },
        executeRpcRequest: (rpc, sid, transport, fallbackClientName, signal, clientHint) =>
          this.executeRpcRequest(rpc, sid, transport, fallbackClientName, signal, clientHint),
      },
      req,
      res,
      pathname,
      url,
    );
  }
}
