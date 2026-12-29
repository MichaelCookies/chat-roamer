export type SourceId = string;
export type ActivityState = "writing" | "waiting_tool" | "idle";
export * from "./client-connection";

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
  /** 缺省保持原命令行路径；协议会话与外部预填互斥。 */
  createTransport?: "stdio-rpc";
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
  | "roamer_sources"
  | "roamer_search"
  | "roamer_read"
  | "roamer_ask"
  | "roamer_task"
  | "roamer_standby"
  | "roamer_rename";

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
  /** 后台 CLI 无新进展空闲超时（分钟，0 表示不自动限时，默认 30 分钟） */
  cliIdleTimeoutMin: number;
  /** 后台 CLI 单次运行总时长上限（分钟，0 表示不自动限时，默认 180 分钟 = 3 小时） */
  cliHardTimeoutMin: number;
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
  cliIdleTimeoutMin?: number;
  cliHardTimeoutMin?: number;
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

/** 清洗后正文中的片段，位置按 JS 字符串的 [start, end) 计算。缺少阶段时不推断。 */
export interface MessageTextSpan {
  start: number;
  end: number;
  phase?: "progress" | "partial" | "final";
}

export interface ChatMessage {
  id: string;
  turnNumber: number;
  role: "user" | "model";
  text: string;
  textSpans?: MessageTextSpan[];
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
