export type SourceId = string;
export * from "./client-connection";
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

export type ThreadKind = "user" | "subagent" | "guardian" | "system";
export type CodexThreadKind = ThreadKind;

export type HookResponseEnvelope = "hook_context" | "step_injection";

export interface HookBridgeSpec {
  promptEvent: "user_prompt_submit" | "pre_invocation";
  responseEnvelope: HookResponseEnvelope;
}
export type CreateWorkspaceMode = "bound" | "scratch";
export type SourceChannelKind = "ide" | "desktop" | "cli" | "web";
export type SourceChannelInterop = "shared" | "isolated";
export type SourceStorageProfileOrigin = "primary" | "manual" | "discovered";

export interface SourceStorageProfileSummary {
  id: string;
  label: string;
  defaultLabel?: string;
  alias?: string;
  badgeLabel: string;
  rootDir: string;
  origin: SourceStorageProfileOrigin;
  dirExists: boolean;
  enabled?: boolean;
  defaultChannel?: "cli" | "desktop";
  conversationCount?: number;
  envKey?: string;
  envKeys?: string[];
}

export interface PluginProfileDiscoveryRule {
  id: string;
  homeSubdir: string;
  nestedCandidates?: string[];
  resumeEnvKey?: string;
  resumeEnvKeys?: string[];
  defaultChannel?: "cli" | "desktop";
  sourceBadge: string;
}

export interface PluginStorageManifest {
  allowExtraRoots?: boolean;
  resumeRootEnvKey?: string;
  profileDiscovery?: PluginProfileDiscoveryRule[];
}

export interface SourceChannelManifest {
  id: string;
  label: string;
  description?: string;
  kind: SourceChannelKind;
  supportsCreate: boolean;
  supportsResume: boolean;
  supportsModelSelection: boolean;
  supportsEffortSelection: boolean;
  supportsScratchWorkspace: boolean;
  hiddenFromNativeListHint?: string;
  externalCreateSchemeTemplate?: string;
  externalCreateActionLabel?: string;
}

export interface ExternalOpenSpec {
  actionLabel: string;
  schemeTemplate: string;
  supportsForegroundFocus?: boolean;
  allowedChannels?: string[];
}

export interface ClientReloadPolicy {
  terminateMode?: "graceful_then_force" | "immediate_force";
  sweepInstallDir?: boolean;
  readySignal?: "initialize" | "tools_list";
  serverReloadMode?: "config_change" | "manual" | "restart_only";
  startupGraceMs?: number;
  activatingHint?: string;
  readyHint?: string;
}

export interface ClientProcessSpec {
  windowsNames?: string[];
  macosNames?: string[];
  linuxNames?: string[];
  displayName?: string;
  reloadPolicy?: ClientReloadPolicy;
}

export interface McpSnippetSpec {
  key: string;
  label: string;
  template: string;
}

export interface SourceCapabilities {
  supportsCollaboration?: boolean;
  hookBridge?: HookBridgeSpec;
  wakeableChannels?: string[];
  cannotWakeHint?: string;
  hookSetupHint?: string;
  mcpSnippets?: McpSnippetSpec[];
  promptTrimMode?: "default" | "strip_prompt_wrappers";
  siblingDirs?: string[];
  attachmentDirs?: string[];
  clipboardPrefix?: string;
  supportsClientFileImport?: boolean;
  supportsDeepLink?: boolean;
  deepLinkPlaceholder?: string;
  deepLinkPrefixes?: string[];
  acceptsUuidDeepLink?: boolean;
  externalOpenLabel?: string;
  externalOpen?: ExternalOpenSpec;
  supportsArchivedScope?: boolean;
  supportsInternalScope?: boolean;
  supportsCliScope?: boolean;
  cliScopeLabel?: string;
  supportsWorkspaceCwd?: boolean;
  supportsScratchWorkspace?: boolean;
  channelInterop?: SourceChannelInterop;
  channels?: SourceChannelManifest[];
  supportsToolCalls?: boolean;
  supportsGrounding?: boolean;
  supportsCreateConversation?: boolean;
  supportsModelSelection?: boolean;
  supportsConversationRename?: boolean;
  supportsProjectRename?: boolean;
}

export type WorkbenchShellPreset =
  | "split-timeline"
  | "split-tree"
  | "gallery-archive";

export type WorkbenchListItemStyle =
  | "compact-code"
  | "editorial-card"
  | "conversational"
  | "agent-trajectory";

export type WorkbenchReaderHeaderStyle =
  | "compact-inline"
  | "document-brief"
  | "trajectory-strip";

export type WorkbenchOutlinePlacement =
  | "right-rail"
  | "dock-popover";

export type WorkbenchGroupingMode = "time" | "workspace" | "flat";

export interface PluginWorkbenchManifest {
  shellPreset?: WorkbenchShellPreset;
  listItemStyle?: WorkbenchListItemStyle;
  readerHeaderStyle?: WorkbenchReaderHeaderStyle;
  outlinePlacement?: WorkbenchOutlinePlacement;
  defaultGrouping?: WorkbenchGroupingMode;
  defaultMasterPaneOpen?: boolean;
}

export type ResolvedPluginWorkbench = Required<PluginWorkbenchManifest>;

export const DEFAULT_PLUGIN_WORKBENCH: ResolvedPluginWorkbench = Object.freeze({
  shellPreset: "split-timeline",
  listItemStyle: "conversational",
  readerHeaderStyle: "compact-inline",
  outlinePlacement: "right-rail",
  defaultGrouping: "time",
  defaultMasterPaneOpen: true,
});

export function resolvePluginWorkbench(
  raw?: PluginWorkbenchManifest | null,
): ResolvedPluginWorkbench {
  return {
    shellPreset: raw?.shellPreset ?? DEFAULT_PLUGIN_WORKBENCH.shellPreset,
    listItemStyle: raw?.listItemStyle ?? DEFAULT_PLUGIN_WORKBENCH.listItemStyle,
    readerHeaderStyle:
      raw?.readerHeaderStyle ?? DEFAULT_PLUGIN_WORKBENCH.readerHeaderStyle,
    outlinePlacement:
      raw?.outlinePlacement ?? DEFAULT_PLUGIN_WORKBENCH.outlinePlacement,
    defaultGrouping: raw?.defaultGrouping ?? DEFAULT_PLUGIN_WORKBENCH.defaultGrouping,
    defaultMasterPaneOpen:
      typeof raw?.defaultMasterPaneOpen === "boolean"
        ? raw.defaultMasterPaneOpen
        : DEFAULT_PLUGIN_WORKBENCH.defaultMasterPaneOpen,
  };
}

export interface SourcePluginSummary {
  id: SourceId;
  name: string;
  title: string;
  description: string;
  icon: string;
  enabled: boolean;
  rootDir: string;
  extraRootDirs?: string[];
  disabledProfileIds?: string[];
  profileAliases?: Record<string, string>;
  supportsMultiRoot?: boolean;
  storageProfiles?: SourceStorageProfileSummary[];
  defaultDirHint: string;
  dirExists: boolean;
  capabilities: SourceCapabilities;
  workbench?: ResolvedPluginWorkbench;
}

export type PluginKind = "source" | "exporter";

export type PluginPermission =
  | "read_sessions"
  | "live_status"
  | "spawn_cli"
  | "edit_client_config";

export interface ExporterOptionSpec {
  key: string;
  label: string;
  type: "boolean";
  defaultValue: boolean;
}

export interface ExporterSpecManifest {
  formatId: string;
  label: string;
  description?: string;
  fileExtension: string;
  mimeType: string;
  options?: ExporterOptionSpec[];
}

export type PluginInstallMode = "builtin" | "copy" | "link" | "github";
export interface PluginPackageSummary {
  id: string;
  name: string;
  title: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  kind: PluginKind;
  origin: "builtin" | "external";
  installMode: PluginInstallMode;
  sourceSpec?: string;
  localDir?: string;
  installedAt?: string;
  enabled: boolean;
  permissions: PluginPermission[];
  grantedPermissions: PluginPermission[];
  rootDir?: string;
  extraRootDirs?: string[];
  disabledProfileIds?: string[];
  profileAliases?: Record<string, string>;
  supportsMultiRoot?: boolean;
  storageProfiles?: SourceStorageProfileSummary[];
  defaultDirHint?: string;
  dirExists?: boolean;
  storage?: PluginStorageManifest;
  workbench?: PluginWorkbenchManifest;
  sourceCapabilities?: SourceCapabilities;
  capabilities?: SourceCapabilities | ExporterSpecManifest;
  exporterSpec?: ExporterSpecManifest;
  iconUrl: string;
}
export interface PluginsListResponse {
  plugins: PluginPackageSummary[];
  errors: Array<{ id: string; error: string }>;
}
export interface PluginPatch {
  enabled?: boolean;
  rootDir?: string;
  extraRootDirs?: string[];
  disabledProfileIds?: string[];
  profileAliases?: Record<string, string>;
  grantedPermissions?: PluginPermission[] | Partial<Record<PluginPermission, boolean>>;
}
export interface PluginUpdateResponse {
  plugin: PluginPackageSummary;
  plugins: PluginPackageSummary[];
  sources: SourcePluginSummary[];
}
export interface PluginRemoveResponse extends Omit<PluginUpdateResponse, "plugin"> { removedId: string }
export interface ExporterPluginSummary extends PluginPackageSummary, Omit<ExporterSpecManifest, "description"> {
  kind: "exporter";
  exporterSpec: ExporterSpecManifest;
}

export type McpToolName =
  | "archive_list_sources"
  | "archive_list_conversations"
  | "archive_read_conversation"
  | "archive_search"
  | "archive_project_progress"
  | "archive_create_conversation"
  | "archive_rename_conversation"
  | "archive_rename_project"
  | "archive_enqueue_context"
  | "archive_pull_context"
  | "archive_wait_for_context"
  | "archive_task_status"
  | "archive_cancel_task";

export interface McpToolSpec {
  name: McpToolName;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpPrivacyPolicy {
  allowThoughts: boolean;
  allowArchived: boolean;
  allowInternal: boolean;
}

export type SendModePreference = "auto" | "now" | "next";

export interface McpConfig {
  allowInjection: boolean;
  allowAutoWake: boolean;
  enabled: boolean;
  exposedSources: SourceId[];
  enabledTools: McpToolName[];
  privacy: McpPrivacyPolicy;
  defaultSendMode: SendModePreference;
  defaultMaxHops: number;
  preferredPort: number;
}

export interface McpConfigPatch {
  allowInjection?: boolean;
  allowAutoWake?: boolean;
  enabled?: boolean;
  exposedSources?: SourceId[];
  enabledTools?: McpToolName[];
  privacy?: Partial<McpPrivacyPolicy>;
  defaultSendMode?: SendModePreference;
  defaultMaxHops?: number;
  preferredPort?: number;
}

export interface McpEffectiveSourceSummary {
  id: SourceId;
  name: string;
  title: string;
  dirExists: boolean;
  capabilities: SourceCapabilities;
}

export interface McpCapabilitiesResponse {
  enabled: boolean;
  endpoint: string;
  sseEndpoint: string;
  stdioEntryPath: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  protocolVersions: string[];
  effectiveSources: McpEffectiveSourceSummary[];
  effectiveTools: McpToolSpec[];
  privacy: McpPrivacyPolicy;
}

export interface McpStdioLaunchSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpClientSessionSummary {
  sessionId: string;
  clientName: string;
  clientHint?: string;
  clientVersion?: string;
  transport: "streamable-http" | "sse" | "stdio-bridge";
  connectedAt: string;
  lastActiveAt: string;
  callCount: number;
  activeStream: boolean;
}

export interface McpCallLogEntry {
  id: string;
  timestamp: string;
  sessionId: string;
  clientName: string;
  transport: "streamable-http" | "sse" | "stdio-bridge";
  method: string;
  toolName?: string;
  argsSummary?: string;
  durationMs: number;
  ok: boolean;
  blocked?: boolean;
  errorMessage?: string;
}

export interface McpStatusResponse {
  config: McpConfig;
  endpoint: string;
  sseEndpoint: string;
  stdioEntryPath: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  capabilitiesEndpoint: string;
  protocolVersions: string[];
  availableSources: SourcePluginSummary[];
  effectiveSources: McpEffectiveSourceSummary[];
  availableTools: McpToolSpec[];
  effectiveTools: McpToolSpec[];
  telemetry: {
    activeStreams: number;
    totalCalls: number;
    blockedCalls: number;
    sessions: McpClientSessionSummary[];
    recentCalls: McpCallLogEntry[];
  };
}

export interface SourcesStatusResponse {
  sources: SourcePluginSummary[];
}

export interface EnvironmentInfoItem {
  label: string;
  value: string;
  mono?: boolean;
  href?: string;
}

export interface GroundingSource {
  referenceNumber: number;
  title: string;
  uri: string;
}

export interface GroundingSegment {
  index: number;
  footnoteNumber: number;
  uri: string;
}

export interface GroundingInfo {
  webSearchQueries: string[];
  groundingSources: GroundingSource[];
  corroborationSegments: GroundingSegment[];
}

export interface ThoughtBlock {
  text: string;
  tokenCount: number;
  thinkingBudget?: number;
  createTime?: string;
  steps: string[];
}

export interface ToolCallFileChange {
  path: string;
  kind: string;
  diff?: string;
}

export interface ToolCallStep {
  id: string;
  kind: "command" | "fileChange" | "mcp" | "imageView" | "subAgent" | "other";
  title: string;
  status?: string;
  exitCode?: number;
  durationMs?: number;
  input?: string;
  output?: string;
  files?: ToolCallFileChange[];
}

export interface MessageAttachment {
  kind: "image" | "document" | "externalLink" | "unsupported";
  mediaType?: "image" | "document";
  label: string;
  id?: string;
  url?: string;
  mimeType?: string;
  dataUrl?: string;
  tokenCount?: number;
}

export interface QuestionReplyItem {
  question: string;
  answer: string;
}

export interface QuestionPromptItem {
  header?: string;
  question: string;
  options: string[];
  selectedAnswer?: string;
}

export interface UserAnnotationItem {
  kind?: "comment" | "approval" | "quote";
  sourceLabel?: string;
  sourceUri?: string;
  target?: string;
  comment: string;
  hasImage?: boolean;
}

export interface ChatMessage {
  id: string;
  turnNumber: number;
  role: "user" | "model";
  text: string;
  tokenCount?: number;
  createTime?: string;
  finishReason?: string;
  errorMessage?: string;
  model?: string;
  reasoningEffort?: string;
  thought?: ThoughtBlock;
  toolCalls?: ToolCallStep[];
  grounding?: GroundingInfo;
  attachments?: MessageAttachment[];
  questionReplies?: QuestionReplyItem[];
  questionPrompts?: QuestionPromptItem[];
  annotations?: UserAnnotationItem[];
}

export interface ConversationStats {
  turnCount: number;
  userMessageCount: number;
  modelMessageCount: number;
  thoughtCount: number;
  groundingCount: number;
  attachmentCount: number;
  toolCallCount?: number;
  userTokens: number;
  modelTokens: number;
  thoughtTokens: number;
  totalTokens: number;
  tokenBreakdownAvailable?: boolean;
  charCount: number;
}

export interface ConversationMeta {
  starred: boolean;
  tags: string[];
  note: string;
}

export interface ConversationSummary {
  activityState?: ActivityState;
  lastActivityAt?: string;
  id: string;
  source: SourceId;
  filename: string;
  title: string;
  model: string;
  modelLabel: string;
  reasoningEffort?: string;
  serviceTier?: string;
  sizeBytes: number;
  updatedAt: string;
  startedAt?: string;
  endedAt?: string;
  preview: string;
  hasSystemInstruction: boolean;
  searchEnabled: boolean;
  sourceUri?: string;
  cwd?: string;
  isScratchWorkspace?: boolean;
  gitBranch?: string;
  archived?: boolean;
  clientChannel?: "desktop" | "cli";
  clientChannelLabel?: string;
  threadKind?: ThreadKind;
  threadKindLabel?: string;
  parentThreadId?: string;
  segmentCount?: number;
  storageProfileId?: string;
  storageProfileLabel?: string;
  stats: ConversationStats;
  meta: ConversationMeta;
}

export interface ConversationDetail extends ConversationSummary {
  liveCursor?: string;
  environmentInfo: EnvironmentInfoItem[];
  systemInstruction: string;
  citations: string[];
  pendingInputs: Array<{ role: string; text: string }>;
  rawMeta?: Record<string, unknown>;
  messages: ChatMessage[];
}

export interface SearchMatch {
  messageId: string;
  turnNumber: number;
  role: "user" | "model";
  inThought: boolean;
  snippet: string;
}

export interface SearchHit {
  conversationId: string;
  source: SourceId;
  title: string;
  modelLabel: string;
  updatedAt: string;
  archived?: boolean;
  cwd?: string;
  clientChannel?: "desktop" | "cli";
  clientChannelLabel?: string;
  threadKind?: ThreadKind;
  storageProfileId?: string;
  storageProfileLabel?: string;
  totalMatches: number;
  matches: SearchMatch[];
}

export interface ArchiveListResponse {
  archiveDir: string;
  source: SourceId;
  dirExists?: boolean;
  counts?: {
    active: number;
    archived: number;
    internal: number;
    cli?: number;
  };
  items: ConversationSummary[];
  workspaceAliases?: Record<string, string>;
  totals: {
    conversations: number;
    turns: number;
    tokens: number;
    thoughtTokens: number;
    groundingReplies: number;
  };
}

export type Harness = SourceId;
export type DeliveryMode = "wake_on_stop" | "next_prompt";
export type ActivityState = "writing" | "waiting_tool" | "idle";
export type HookEvent = "stop" | "pre_invocation" | "user_prompt_submit";

export interface MailReference {
  source: SourceId;
  conversationId: string;
  title: string;
  turns: number[];
  summary?: string;
}

export type ClientHealthState =
  | "unconfigured"
  | "active"
  | "waiting_handshake"
  | "needs_reload"
  | "drifted"
  | "failed";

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
  hookConnected: boolean;
  mcpConnected: boolean;
  /** 静态配置文件（Hook + MCP）是否均已有效写入且未被停用 */
  configured: boolean;
  /** 客户端内是否显式将该 MCP 服务标记为 disabled */
  clientDisabled?: boolean;
  /** 仅当存在属于当前服务实例的实时活跃会话且完成目标工具同步（工具数 > 0）时为 true */
  connected: boolean;
  viewStatus?: ClientViewStatus;
  primaryAction?: ClientPrimaryAction;
  statusText?: string;
  configState?: ClientConfigState;
  hookState?: ClientHookState;
  transportState?: ClientTransportState;
  toolSyncState?: ClientToolSyncState;
  processProbeState?: ProcessProbeState;
  processProbeError?: ProcessProbeErrorCode;
  diagnostic?: ClientDiagnosticSnapshot;
  healthState?: ClientHealthState;
  driftReason?: string;
  reloadReason?: string;
  failureReason?: string;
  configuredEndpoint?: string;
  configuredTransport?: "stdio" | "http";
  configuredStdio?: McpStdioLaunchSpec;
  configuredHookCommand?: string;
  hasLiveSession?: boolean;
  /** 客户端是否已完成插件声明的目标就绪信号（如 tools/list 工具挂载完成） */
  toolsReady?: boolean;
  /** 最近一次向该客户端成功下发的 MCP 工具数量 */
  loadedToolCount?: number;
  /** 客户端刚触发重连或重启、正处于有界启动/同步等待期内 */
  restarting?: boolean;
  /** 插件声明的冷启动加载期显性提示文案 */
  activatingHint?: string;
  /** 插件声明的工具挂载完成显性提示文案 */
  readyHint?: string;
  /** 插件声明的建议重启终止方式 */
  preferredTerminateMode?: "graceful_then_force" | "immediate_force";
  serverReloadMode?: "config_change" | "manual" | "restart_only";
  autoSyncedOnStartup?: boolean;
  runningProcessCount?: number;
  runningProcessNames?: string[];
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
  incomplete?: boolean;
  unknownSources?: Harness[];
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

export interface ContextMail extends MailTarget {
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
  status: "queued" | "delivered" | "cancelled" | "running" | "needs_review";
  executionPhase?: MailExecutionPhase;
  canAbort?: boolean;
  replyToSource?: Harness;
  replyToConversationId?: string;
  ownerId?: string;
  ownerPid?: number;
  attemptId?: string;
  leaseExpiresAt?: string;
  interruptedAt?: string;
  interruptedReason?: string;
  timeoutKind?: MailTimeoutKind;
  mergedCount?: number;
  waitReasonCode?: MailWaitReasonCode;
  waitReasonText?: string;
  targetProgress?: MailTargetProgress;
  lastError?: string;
  completedAt?: string;
  deliveredAt?: string;
  deliveredBy?: HookEvent | "mcp" | "cli";
  recipientId?: string;
  targetModel?: string;
  targetEffort?: string;
  targetServiceTier?: string;
  isNewConversation?: boolean;
}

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
