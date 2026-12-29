import type {
  ClientConfigState,
  ClientDiagnosticSnapshot,
  ClientHookState,
  ClientPrimaryAction,
  ClientProcessInfo,
  ClientToolSyncState,
  ClientTransportState,
  ClientViewStatus,
  MailExecutionPhase,
  ProcessProbeErrorCode,
  ProcessProbeState,
  TopbarConnectionSummary,
} from "./client-connection";
import type {
  ActivityState,
  ConversationDetail,
  McpStdioLaunchSpec,
  SourceId,
} from "./archive-types";

export type Harness = SourceId;
export type DeliveryMode = "wake_on_stop" | "next_prompt";
export type HookEvent = "stop" | "pre_invocation" | "user_prompt_submit";

export interface MailReference {
  source: SourceId;
  conversationId: string;
  title: string;
  turns: number[];
  summary?: string;
}

export interface ClientFileLockDetails {
  code: "CLIENT_FILE_LOCKED";
  harness: Harness;
  lockedFile?: string;
  runningProcesses: ClientProcessInfo[];
  canRestartClient: boolean;
  message: string;
}

export interface ClientRestartResult {
  ok: boolean;
  harness: Harness;
  closedPids: number[];
  forcedPids: number[];
  stillRunningPids: number[];
  resynced: boolean;
  relaunched: boolean;
  relaunchMethod?: "executable" | "protocol" | "none";
  message: string;
  clients: Record<Harness, ClientConnectionStatus>;
  backups?: string[];
}

export interface ClientConnectionStatus {
  harness: Harness;
  /** 静态配置文件（Hook + MCP）是否均已有效写入且未被停用 */
  configured: boolean;
  /** 客户端内是否显式将该 MCP 服务标记为 disabled */
  clientDisabled?: boolean;
  /** 仅当存在属于当前服务实例的实时活跃会话且完成目标工具同步（工具数 > 0）时为 true */
  connected: boolean;
  viewStatus: ClientViewStatus;
  primaryAction: ClientPrimaryAction;
  statusText: string;
  configState: ClientConfigState;
  hookState: ClientHookState;
  transportState: ClientTransportState;
  toolSyncState: ClientToolSyncState;
  processProbeState: ProcessProbeState;
  processProbeError?: ProcessProbeErrorCode;
  diagnostic: ClientDiagnosticSnapshot;
  configuredEndpoint?: string;
  configuredTransport?: "stdio" | "http";
  configuredStdio?: McpStdioLaunchSpec;
  configuredHookCommand?: string;
  /** 最近一次向该客户端成功下发的 MCP 工具数量 */
  loadedToolCount?: number;
  /** 插件声明的冷启动加载期显性提示文案 */
  activatingHint?: string;
  /** 插件声明的工具挂载完成显性提示文案 */
  readyHint?: string;
  /** 插件声明的建议重启终止方式 */
  preferredTerminateMode?: "graceful_then_force" | "immediate_force";
  serverReloadMode?: "config_change" | "manual" | "restart_only";
  autoSyncedOnStartup?: boolean;
  canRestartClient?: boolean;
  lockError?: ClientFileLockDetails;
}

export interface ClientReconnectResult {
  ok: boolean;
  harness: Harness;
  stage: "already_ready" | "session_notified" | "config_reloaded" | "manual_required";
  message: string;
  clients: Record<Harness, ClientConnectionStatus>;
}

export interface ClientDeclineRestartResult {
  ok: boolean;
  harness: Harness;
  cleaned: boolean;
  message: string;
  clients: Record<Harness, ClientConnectionStatus>;
  backups?: string[];
}

export interface ClientConnectionsResponse {
  clients: Record<Harness, ClientConnectionStatus>;
  activePort: number;
  preferredPort: number;
  serverInstanceId?: string;
  topbar?: TopbarConnectionSummary;
}

export type ActivityProbeStatus = "busy" | "idle" | "unknown" | "denied";

export interface TargetActivityProbeResult {
  status: ActivityProbeStatus;
  activityState?: ActivityState;
  reason?: string;
}

export interface ActiveTaskProbe {
  busy: boolean;
  runningConversations: Array<{
    source: Harness;
    id: string;
    title: string;
    activityState: ActivityState;
  }>;
  pendingQueueCount: number;
  managedRunningCount?: number;
  standbyWaitingCount?: number;
  incomplete?: boolean;
  unknownSources?: Harness[];
}

export interface PeerStatusProbeResult {
  managedCliRunning: boolean;
  managedPid?: number;
  targetActivityStatus: ActivityProbeStatus;
  activityState?: ActivityState;
  secondsSinceLastWrite?: number;
  turnCount?: number;
  toolCallCount?: number;
  summaryText: string;
}

export interface MailTarget {
  targetSource: Harness;
  targetConversationId?: string;
  targetCwd?: string;
}

export type MailTimeoutKind = "idle" | "hard_cap";

export type MailWaitReasonCode =
  | "blocked_by_review"
  | "target_running"
  | "target_busy"
  | "next_prompt"
  | "hop_limit"
  | "manual_only"
  | "auto_wake_off"
  | "ready";

export interface MailTargetProgress {
  activityState?: ActivityState;
  updatedAt?: string;
  turnCount?: number;
  toolCallCount?: number;
  workspaceName?: string;
  conversationTitle?: string;
}

/**
 * 持久化到 `<dataDir>/mailbox.json` 的纯协作任务存储记录：
 * 严禁混入 `canAbort`、`waitReasonCode`、`waitReasonText`、`targetProgress` 等瞬时 UI 派生字段。
 */
export interface StoredCollabTask extends MailTarget {
  id: string;
  origin: "web" | "mcp";
  originLabel?: string;
  targetTitle?: string;
  targetClientChannel?: "desktop" | "cli";
  collabKind?: "standby" | "pairing";
  content: string;
  references?: MailReference[];
  deliveryMode: DeliveryMode;
  chainId: string;
  hopCount: number;
  maxHops: number;
  createdAt: string;
  expiresAt: string;
  status: "queued" | "delivered" | "cancelled" | "running" | "needs_review" | "paused_hop_limit";
  executionPhase?: MailExecutionPhase;
  replyToSource?: Harness;
  replyToConversationId?: string;
  ownerId?: string;
  ownerPid?: number;
  attemptId?: string;
  /** 已成功结算的执行标识，不能用活跃租约或展示轮次替代。 */
  settledAttemptId?: string;
  receiptForTaskId?: string;
  receiptStatus?: "queued" | "withheld" | "failed";
  leaseExpiresAt?: string;
  interruptedAt?: string;
  interruptedReason?: string;
  timeoutKind?: MailTimeoutKind;
  mergedCount?: number;
  lastError?: string;
  completedAt?: string;
  deliveredAt?: string;
  deliveredBy?: HookEvent | "mcp" | "cli" | "native_queue";
  nativeQueueId?: string;
  recipientId?: string;
  targetModel?: string;
  targetEffort?: string;
  targetServiceTier?: string;
  isNewConversation?: boolean;
}

/**
 * 面向 HTTP / MCP / 前端的实时丰富化任务视图模型。
 */
export interface CollabTaskView extends StoredCollabTask {
  canAbort?: boolean;
  waitReasonCode?: MailWaitReasonCode;
  waitReasonText?: string;
  targetProgress?: MailTargetProgress;
}

export type ContextMail = CollabTaskView;

export interface StandbySessionInfo {
  source: Harness;
  conversationId?: string;
  cwd?: string;
  state: "waiting" | "grace";
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface MailboxView {
  items: ContextMail[];
  cli: Record<Harness, boolean>;
  standbySessions?: StandbySessionInfo[];
}

export interface HookPreview {
  revision: string;
  files: { path: string; snippet: string; diff: string; backup?: string }[];
}

export interface LiveUpdate {
  activityState: ActivityState;
  lastActivityAt: string;
  cursor: string;
  standbyWaiting?: boolean;
  replaceFrom?: number;
  patch?: Pick<ConversationDetail, "messages" | "stats" | "updatedAt" | "endedAt" | "sizeBytes" | "segmentCount" | "model" | "modelLabel" | "reasoningEffort" | "serviceTier" | "title">;
}

export interface PluginModelEffortOption {
  value: string;
  label: string;
  description?: string;
}

export interface PluginModelPlannerOption {
  value: string;
  label: string;
  model: string;
  description?: string;
}

export interface PluginModelOption {
  id: string;
  name: string;
  shortName?: string;
  description?: string;
  isDefault?: boolean;
  isCustom?: boolean;
  defaultEffort?: string;
  supportedEfforts?: PluginModelEffortOption[];
  plannerLabel?: string;
  plannerOptions?: PluginModelPlannerOption[];
}

export interface PluginServiceTierOption {
  value: string;
  label: string;
  description?: string;
}

export interface PluginModelCatalog {
  source: SourceId;
  models: PluginModelOption[];
  modelAliases?: Record<string, { name: string; shortName?: string }>;
  defaultModel?: string;
  defaultEffort?: string;
  effortOptions?: PluginModelEffortOption[];
  serviceTiers?: PluginServiceTierOption[];
  sourceMethod: "cli_live" | "cache" | "builtin" | "scanned";
  updatedAt: string;
  cliAvailable?: boolean;
  lastError?: string;
}

export interface PluginModelCatalogResponse {
  catalog: PluginModelCatalog;
  refreshing?: boolean;
}

export interface SourceUsageStats {
  visits: number;
  lastVisitedAt: string;
}

export interface UsageStatsSnapshot {
  lastActiveSourceId?: string;
  sourceVisits: Record<string, SourceUsageStats>;
  preferredSourceId?: string;
  updatedAt: string;
}

export type AppLogLevel = "info" | "warn" | "error";

export interface AppLogEntry {
  ts: string;
  level: AppLogLevel;
  scope: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface AppLogsResponse {
  entries: AppLogEntry[];
  logFilePath: string;
}
