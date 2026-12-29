export interface ClientProcessInfo {
  pid: number;
  name: string;
  executablePath?: string;
}

export type ProcessProbeState = "running" | "stopped" | "unknown";

export type ProcessProbeErrorCode =
  | "timeout"
  | "access_denied"
  | "query_failed"
  | "parse_failed"
  | "unsupported";

export interface ProcessProbeSnapshot {
  state: ProcessProbeState;
  processes: ClientProcessInfo[];
  observedAt: number;
  durationMs: number;
  stale?: boolean;
  errorCode?: ProcessProbeErrorCode;
}

export type ClientConfigState =
  | "unconfigured"
  | "valid"
  | "client_disabled"
  | "drifted"
  | "invalid"
  | "locked";

export type ClientHookState = "unconfigured" | "valid" | "drifted" | "invalid";

export type ClientTransportState = "offline" | "connecting" | "connected";

export type ClientToolSyncState =
  | "not_started"
  | "pending"
  | "ready"
  | "stale"
  | "empty"
  | "timeout";

export type ClientViewStatus =
  | "service_disabled"
  | "unconfigured"
  | "client_disabled"
  | "config_locked"
  | "config_invalid"
  | "drifted"
  | "connecting"
  | "syncing_tools"
  | "ready"
  | "no_tools"
  | "tools_stale"
  | "tools_timeout"
  | "disconnected_running"
  | "probe_unknown"
  | "configured_idle"
  | "recovery_failed";

export type ClientPrimaryAction =
  | "none"
  | "connect"
  | "reconnect"
  | "refresh_tools"
  | "repair_config"
  | "resolve_lock"
  | "recheck"
  | "restart_graceful";

export type TopbarConnectionState =
  | "off"
  | "preparing"
  | "idle"
  | "ready"
  | "warn";

export interface TopbarConnectionSummary {
  state: TopbarConnectionState;
  configuredCount: number;
  readyCount: number;
  preparingCount: number;
  attentionCount: number;
  label: string;
  tooltip: string;
}

export interface ClientDiagnosticSnapshot {
  serverInstanceId: string;
  configState: ClientConfigState;
  hookState: ClientHookState;
  processState: ProcessProbeState;
  processProbeMs?: number;
  processProbeStale?: boolean;
  processProbeError?: ProcessProbeErrorCode;
  bridgeRuntime: "standalone_node" | "electron_node" | "http" | "none";
  bridgeInstanceId?: string;
  bridgeVersion?: string;
  sessionId?: string;
  streamConnected: boolean;
  toolSyncState: ClientToolSyncState;
  syncedToolCount?: number;
  lastHandshakeAt?: string;
  lastToolsSyncAt?: string;
  lastError?: string;
}

export type McpTransportKind = "streamable-http" | "sse" | "stdio-bridge";

export interface ClientSessionEvidence {
  sessionId: string;
  serverInstanceId: string;
  clientId?: string;
  clientName: string;
  clientVersion?: string;
  bridgeInstanceId?: string;
  bridgeVersion?: string;
  transport: McpTransportKind;
  initializedAt: number;
  baselineToolsetRevision?: string;
  lastSeenAt: number;
  streamConnected: boolean;
  toolsListedAt?: number;
  listedToolsetRevision?: string;
  listedToolCount?: number;
  lastSuccessfulToolCallAt?: number;
}

export type MailExecutionPhase =
  | "queued"
  | "creating_session"
  | "running_turn"
  | "native_queued"
  | "claimed"
  | "runner_finished"
  | "reviewed"
  | "delivered"
  | "cancelled"
  | "needs_review"
  | "paused_hop_limit";

export interface MinimalClientViewEntry {
  harness: string;
  configured?: boolean;
  connected?: boolean;
  viewStatus?: ClientViewStatus;
}

const ATTENTION_VIEW_STATUSES = new Set<ClientViewStatus>([
  "config_locked",
  "config_invalid",
  "drifted",
  "tools_stale",
  "tools_timeout",
  "disconnected_running",
  "probe_unknown",
  "recovery_failed",
  "no_tools",
]);

const PREPARING_VIEW_STATUSES = new Set<ClientViewStatus>([
  "connecting",
  "syncing_tools",
]);

const CONFIGURED_COUNT_STATUSES = new Set<ClientViewStatus>([
  "connecting",
  "syncing_tools",
  "ready",
  "no_tools",
  "tools_stale",
  "tools_timeout",
  "disconnected_running",
  "probe_unknown",
  "configured_idle",
  "config_locked",
  "drifted",
]);

export function isPreparingViewStatus(status?: ClientViewStatus): boolean {
  return Boolean(status && PREPARING_VIEW_STATUSES.has(status));
}

export function isAttentionViewStatus(status?: ClientViewStatus): boolean {
  return Boolean(status && ATTENTION_VIEW_STATUSES.has(status));
}

/**
 * 统一派生主界面顶栏「助手连接」五态摘要（off / preparing / warn / ready / idle）：
 * - 0 台真实 ready 客户端时绝不返回绿色 ready；
 * - 正在启动对齐或等待握手/同步工具时显式呈现「准备中」，不误报故障黄灯也不假装已连通。
 */
export function deriveTopbarConnectionSummary(input: {
  mcpEnabled: boolean;
  effectiveSourceCount: number;
  startupSyncing?: boolean;
  clients?: Record<string, MinimalClientViewEntry> | undefined;
  resolveDisplayName?: (harness: string) => string;
}): TopbarConnectionSummary {
  const { mcpEnabled, effectiveSourceCount, startupSyncing = false, clients, resolveDisplayName } = input;
  if (!mcpEnabled) {
    return {
      state: "off",
      configuredCount: 0,
      readyCount: 0,
      preparingCount: 0,
      attentionCount: 0,
      label: "助手连接",
      tooltip: "MCP 服务：已关闭（点击开启并连接本地助手）",
    };
  }

  const list = Object.values(clients ?? {});
  let configuredCount = 0;
  let readyCount = 0;
  const preparingItems: MinimalClientViewEntry[] = [];
  const attentionItems: MinimalClientViewEntry[] = [];

  for (const item of list) {
    const vs = item.viewStatus;
    if (item.configured || (vs && CONFIGURED_COUNT_STATUSES.has(vs))) {
      configuredCount += 1;
    }
    if (vs === "ready" || (!vs && item.connected)) {
      readyCount += 1;
    } else if (isPreparingViewStatus(vs)) {
      preparingItems.push(item);
    } else if (isAttentionViewStatus(vs)) {
      attentionItems.push(item);
    }
  }

  if (effectiveSourceCount === 0) {
    return {
      state: "warn",
      configuredCount,
      readyCount,
      preparingCount: preparingItems.length,
      attentionCount: attentionItems.length + 1,
      label: "助手连接",
      tooltip: "MCP 服务已开启，但尚未勾选任何可查阅的历史来源",
    };
  }

  if (attentionItems.length > 0) {
    const names = attentionItems
      .map((c) => resolveDisplayName?.(c.harness) || c.harness)
      .join("、");
    const ratio = configuredCount > 0 ? ` ${readyCount}/${configuredCount}` : "";
    return {
      state: "warn",
      configuredCount,
      readyCount,
      preparingCount: preparingItems.length,
      attentionCount: attentionItems.length,
      label: `助手连接${ratio}`,
      tooltip: `助手连接需处理：${names} 尚未就绪或配置需更新`,
    };
  }

  if (startupSyncing || preparingItems.length > 0) {
    const names = preparingItems
      .map((c) => resolveDisplayName?.(c.harness) || c.harness)
      .join("、");
    return {
      state: "preparing",
      configuredCount,
      readyCount,
      preparingCount: Math.max(1, preparingItems.length),
      attentionCount: 0,
      label: "助手准备中",
      tooltip: names
        ? `正在准备 ${names} 的连接与工具同步，请稍候…`
        : "正在初始化本地助手连接状态…",
    };
  }

  if (readyCount > 0) {
    const denom = Math.max(readyCount, configuredCount);
    return {
      state: "ready",
      configuredCount: denom,
      readyCount,
      preparingCount: 0,
      attentionCount: 0,
      label: `助手连接 ${readyCount}/${denom}`,
      tooltip: `已有 ${readyCount} 个本地助手完成连接与工具同步（共配置 ${denom} 个）`,
    };
  }

  if (configuredCount > 0) {
    return {
      state: "idle",
      configuredCount,
      readyCount: 0,
      preparingCount: 0,
      attentionCount: 0,
      label: `助手连接 0/${configuredCount}`,
      tooltip: `已配置 ${configuredCount} 个本地助手，当前尚无活跃连接`,
    };
  }

  return {
    state: "idle",
    configuredCount: 0,
    readyCount: 0,
    preparingCount: 0,
    attentionCount: 0,
    label: "助手连接",
    tooltip: "MCP 服务运行中，尚未配置本地助手接入",
  };
}
