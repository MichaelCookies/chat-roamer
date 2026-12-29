import type {
  ActiveTaskProbe,
  ArchiveListResponse,
  ClientConnectionsResponse,
  ClientDeclineRestartResult,
  ClientFileLockDetails,
  ClientReconnectResult,
  ClientRestartResult,
  ContextMail,
  ConversationDetail,
  ConversationMeta,
  ExporterPluginSummary,
  Harness,
  HookPreview,
  LiveUpdate,
  MailboxView,
  MailReference,
  McpCapabilitiesResponse,
  McpConfigPatch,
  McpStatusResponse,
  PeerStatusProbeResult,
  PluginModelCatalogResponse,
  PluginPatch,
  PluginRemoveResponse,
  PluginsListResponse,
  PluginUpdateResponse,
  SearchHit,
  SourceId,
  SourcePluginSummary,
  SourcesStatusResponse,
  StandbySessionInfo,
} from "../../shared/types";

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly lockError?: ClientFileLockDetails;

  constructor(
    message: string,
    status: number,
    options?: { code?: string; lockError?: ClientFileLockDetails },
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = options?.code;
    this.lockError = options?.lockError;
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new Error("本地服务暂时无法连接，请确认服务运行后重试");
  }
  let data:
    | (T & {
        error?: string;
        code?: string;
        lockError?: ClientFileLockDetails;
      })
    | null = null;
  try {
    data = (await res.json()) as T & {
      error?: string;
      code?: string;
      lockError?: ClientFileLockDetails;
    };
  } catch {
    data = null;
  }
  if (!res.ok) {
    const serverMsg =
      data && typeof data.error === "string" && data.error.trim()
        ? data.error.trim()
        : "";
    const meta = {
      code: typeof data?.code === "string" ? data.code : undefined,
      lockError: data?.lockError,
    };
    if (serverMsg) {
      throw new ApiError(serverMsg, res.status, meta);
    }
    if (res.status === 404) {
      throw new ApiError("未找到该对话记录，可能已被移动或删除", res.status, meta);
    }
    if (res.status === 403) {
      throw new ApiError("当前请求未被授权", res.status, meta);
    }
    if (res.status >= 500) {
      throw new ApiError("本地服务处理异常，请稍后重试", res.status, meta);
    }
    throw new ApiError("请求未能完成，请稍后重试", res.status, meta);
  }
  return (data ?? {}) as T;
}

export function fetchSourcesStatus(): Promise<SourcesStatusResponse> {
  return requestJson<SourcesStatusResponse>("/api/sources");
}

export function updateSourcePlugin(
  sourceId: SourceId,
  patch: { enabled?: boolean; rootDir?: string; extraRootDirs?: string[] },
): Promise<{ updated: SourcePluginSummary; status: SourcesStatusResponse }> {
  return requestJson(`/api/sources/${encodeURIComponent(sourceId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function fetchSourceConversations(
  sourceId: SourceId,
  options: { refresh?: boolean; signal?: AbortSignal } = {},
): Promise<ArchiveListResponse> {
  const qs = options.refresh ? "?refresh=1" : "";
  return requestJson<ArchiveListResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}/conversations${qs}`,
    { signal: options.signal },
  );
}

export function fetchSourceDetail(
  sourceId: SourceId,
  id: string,
  signal?: AbortSignal,
): Promise<ConversationDetail> {
  return requestJson<ConversationDetail>(
    `/api/sources/${encodeURIComponent(sourceId)}/conversations/${encodeURIComponent(id)}`,
    { signal },
  );
}

export function patchSourceMeta(
  sourceId: SourceId,
  id: string,
  patch: Partial<ConversationMeta>,
): Promise<ConversationMeta> {
  return requestJson<ConversationMeta>(
    `/api/sources/${encodeURIComponent(sourceId)}/conversations/${encodeURIComponent(id)}/meta`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
}

export function searchSources(
  query: string,
  options: {
    source?: SourceId;
    includeThoughts?: boolean;
    includeArchived?: boolean;
    includeInternal?: boolean;
    signal?: AbortSignal;
  } = {},
): Promise<{ query: string; hits: SearchHit[] }> {
  const params = new URLSearchParams({
    q: query,
    includeThoughts: options.includeThoughts ? "1" : "0",
    includeArchived: options.includeArchived === false ? "0" : "1",
    includeInternal: options.includeInternal ? "1" : "0",
  });
  if (options.source) {
    params.set("source", options.source);
  }
  return requestJson<{ query: string; hits: SearchHit[] }>(
    `/api/search?${params.toString()}`,
    { signal: options.signal },
  );
}

export function resolveSourceDeepLink(
  sourceId: SourceId,
  input: string,
): Promise<{
  id: string | null;
  exists: boolean;
  archived?: boolean;
  title?: string;
}> {
  return requestJson(
    `/api/sources/${encodeURIComponent(sourceId)}/resolve`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ input }),
    },
  );
}

export function fetchMcpCapabilities(): Promise<McpCapabilitiesResponse> {
  return requestJson<McpCapabilitiesResponse>("/api/mcp/capabilities");
}

export function fetchMcpStatus(): Promise<McpStatusResponse> {
  return requestJson<McpStatusResponse>("/api/mcp/status");
}

export function patchMcpConfig(
  patch: McpConfigPatch,
): Promise<McpStatusResponse> {
  return requestJson<McpStatusResponse>("/api/mcp/config", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function fetchLiveUpdate(source: string, id: string, cursor: string, signal: AbortSignal) {
  const params = new URLSearchParams({ source, id, cursor });
  return requestJson<LiveUpdate>(`/api/live/update?${params}`, { signal });
}

function post<T>(url: string, body: object) {
  return requestJson<T>(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
export const fetchMailbox = () => requestJson<MailboxView>("/api/mailbox");
export const updateMailbox = (action: "enqueue" | "cancel" | "resume", body: object) =>
  post<ContextMail>(`/api/mailbox/${action}`, body);
export const enqueueAndRunMailbox = (body: object) =>
  post<{ item: ContextMail; handedToStandby: boolean }>(
    "/api/mailbox/enqueue-and-run",
    body,
  );
export const pairMailboxCollab = (body: { standby: object; pairing: object }) =>
  post<{ standby: ContextMail; pairing: ContextMail }>("/api/mailbox/pair", body);
export const resolveMailboxReview = (body: {
  id: string;
  action: "done" | "cancel";
}) => post<ContextMail>("/api/mailbox/resolve-review", body);
export const mergeAndRunMailbox = (ids: string[]) =>
  post<{ item: ContextMail; mergedIds: string[] }>("/api/mailbox/merge-and-run", {
    ids,
    confirmed: true,
  });
export const clearMailboxHistory = () =>
  post<{ ok: boolean; removedCount: number; items: ContextMail[] }>(
    "/api/mailbox/clear-history",
    {},
  );
export const probeMailboxPeer = (id: string) =>
  post<PeerStatusProbeResult>("/api/mailbox/probe-peer", { id });
export const resetMailboxTaskHops = (id: string, triggerNow = true) =>
  post<{ item: ContextMail; handedToStandby: boolean; triggered: boolean }>(
    "/api/mailbox/reset-hops",
    { id, triggerNow },
  );
export const stopMailboxStandby = (body: {
  targetSource: Harness;
  targetConversationId?: string;
  targetCwd?: string;
  chainId?: string;
}) =>
  post<{
    ok: boolean;
    stoppedWaiters: number;
    cancelledQueued: number;
    standbySessions: StandbySessionInfo[];
  }>("/api/mailbox/stop-standby", body);
export const updateHooks = (action: "preview" | "install" | "uninstall", body: object) =>
  post<HookPreview>(`/api/hooks/${action}`, body);
export const fetchClientConnections = (options?: { recheck?: boolean }) =>
  requestJson<ClientConnectionsResponse>(
    options?.recheck ? "/api/clients/status?recheck=1" : "/api/clients/status",
  );
export const updateClientConnection = (harness: Harness, action: "install" | "uninstall") =>
  post<{ clients: ClientConnectionsResponse["clients"]; backups: string[] }>("/api/clients/connect", { harness, action });
export const reconnectClientApp = (harness: Harness) =>
  post<ClientReconnectResult>("/api/clients/reconnect", { harness });
export const restartClientApp = (payload: {
  harness: Harness;
  confirmed: boolean;
  immediateForce?: boolean;
  forceAfterTimeout?: boolean;
  resyncConfig?: boolean;
  resyncAction?: "install" | "uninstall" | "none";
  relaunch?: boolean;
}) => post<ClientRestartResult>("/api/clients/restart", payload);
export const declineClientRestartApp = (harness: Harness) =>
  post<ClientDeclineRestartResult>("/api/clients/decline-restart", { harness });
export function fetchActiveTasks() {
  return requestJson<ActiveTaskProbe>("/api/system/active-tasks");
}

export function fetchPlugins(options?: { counts?: boolean }): Promise<PluginsListResponse> {
  const qs = options?.counts ? "?counts=1" : "";
  return requestJson<PluginsListResponse>(`/api/plugins${qs}`);
}

export function patchPluginPackage(
  id: string,
  patch: PluginPatch,
): Promise<PluginUpdateResponse> {
  return requestJson<PluginUpdateResponse>(
    `/api/plugins/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    },
  );
}

export function installLocalPlugin(
  dirPath: string,
  mode: "copy" | "link" = "copy",
): Promise<PluginUpdateResponse> {
  return post<PluginUpdateResponse>("/api/plugins/install/local", {
    dirPath,
    mode,
  });
}

export function installGithubPlugin(
  repoOrUrl: string,
): Promise<PluginUpdateResponse> {
  return post<PluginUpdateResponse>("/api/plugins/install/github", {
    repoOrUrl,
  });
}

export function reloadPluginPackage(
  id: string,
): Promise<PluginUpdateResponse> {
  return requestJson<PluginUpdateResponse>(
    `/api/plugins/${encodeURIComponent(id)}/reload`,
    { method: "POST" },
  );
}

export function removePluginPackage(
  id: string,
): Promise<PluginRemoveResponse> {
  return requestJson<PluginRemoveResponse>(
    `/api/plugins/${encodeURIComponent(id)}`,
    { method: "DELETE" },
  );
}

export async function parsePluginImportFile(
  sourceId: SourceId,
  rawText: string,
  fileInfo: { filename: string; sizeBytes: number; updatedAt: string },
): Promise<ConversationDetail | null> {
  const res = await post<{ detail: ConversationDetail | null }>(
    `/api/plugins/${encodeURIComponent(sourceId)}/parse-import`,
    {
      rawText,
      filename: fileInfo.filename,
      sizeBytes: fileInfo.sizeBytes,
      updatedAt: fileInfo.updatedAt,
    },
  );
  return res.detail ?? null;
}

export function fetchExporters(): Promise<{ exporters: ExporterPluginSummary[] }> {
  return requestJson<{ exporters: ExporterPluginSummary[] }>("/api/exporters");
}

export function runExporterPlugin(
  exporterId: string,
  body: {
    source?: SourceId;
    conversationId?: string;
    detail?: ConversationDetail;
    options?: Record<string, boolean>;
  },
): Promise<{ content: string; suggestedFilename: string; mimeType: string }> {
  return post<{ content: string; suggestedFilename: string; mimeType: string }>(
    `/api/exporters/${encodeURIComponent(exporterId)}/run`,
    body,
  );
}

export function fetchSourceModels(
  sourceId: SourceId,
  options?: { refresh?: boolean; signal?: AbortSignal },
): Promise<PluginModelCatalogResponse> {
  const qs = options?.refresh ? "?refresh=1" : "";
  return requestJson<PluginModelCatalogResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}/models${qs}`,
    options?.signal ? { signal: options.signal } : undefined,
  );
}

export function addCustomSourceModel(
  sourceId: SourceId,
  modelId: string,
): Promise<PluginModelCatalogResponse> {
  return post<PluginModelCatalogResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}/models/custom`,
    { modelId },
  );
}

export function createConversationViaMailbox(body: {
  createChannelId?: string;
  targetSource: Harness;
  targetCwd?: string;
  workspaceMode?: import("../../shared/types").CreateWorkspaceMode;
  targetStorageProfileId?: string;
  content: string;
  targetModel?: string;
  targetEffort?: string;
  targetServiceTier?: string;
  references?: MailReference[];
}): Promise<{ item: ContextMail; conversationId?: string }> {
  return post<{ item: ContextMail; conversationId?: string }>(
    "/api/mailbox/create-conversation",
    body,
  );
}

export function fetchUsageStats(): Promise<import("../../shared/types").UsageStatsSnapshot> {
  return requestJson<import("../../shared/types").UsageStatsSnapshot>("/api/stats/usage");
}

export function renameSourceConversation(
  sourceId: SourceId,
  id: string,
  title: string,
): Promise<{ id: string; title: string }> {
  return requestJson<{ id: string; title: string }>(
    `/api/sources/${encodeURIComponent(sourceId)}/conversations/${encodeURIComponent(id)}/name`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title }),
    },
  );
}

export function renameSourceWorkspace(
  sourceId: SourceId,
  cwd: string,
  name: string,
): Promise<{
  source: SourceId;
  cwd: string;
  key: string;
  name: string;
  workspaceAliases: Record<string, string>;
}> {
  return requestJson(
    `/api/sources/${encodeURIComponent(sourceId)}/workspaces/name`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cwd, name }),
    },
  );
}

export function recordUsageVisit(
  sourceId: SourceId,
): Promise<import("../../shared/types").UsageStatsSnapshot> {
  return post<import("../../shared/types").UsageStatsSnapshot>("/api/stats/usage", {
    sourceId,
  });
}

export function fetchAppLogs(options?: {
  limit?: number;
  level?: import("../../shared/types").AppLogLevel;
}): Promise<import("../../shared/types").AppLogsResponse> {
  const params = new URLSearchParams();
  if (options?.limit) params.set("limit", String(options.limit));
  if (options?.level) params.set("level", options.level);
  const qs = params.toString();
  return requestJson<import("../../shared/types").AppLogsResponse>(
    `/api/logs${qs ? `?${qs}` : ""}`,
  );
}

export interface ThemesCatalogResponse {
  stylePacks: import("../../shared/theme").StylePackPackage[];
  themes: import("../../shared/theme").Md3eThemePackage[];
  errors: Array<{ id: string; error: string }>;
  themesDir?: string;
  hasDefaultThemeArchive?: boolean;
}

export function fetchExternalThemes(): Promise<ThemesCatalogResponse> {
  return requestJson<ThemesCatalogResponse>("/api/themes");
}

export function importThemeFile(payload: {
  filename: string;
  contentBase64: string;
}): Promise<ThemesCatalogResponse & { importedPackId: string }> {
  return post<ThemesCatalogResponse & { importedPackId: string }>(
    "/api/themes/import",
    payload,
  );
}

export function importThemeDirectory(
  dirPath: string,
): Promise<ThemesCatalogResponse & { importedPackId: string }> {
  return post<ThemesCatalogResponse & { importedPackId: string }>(
    "/api/themes/import-dir",
    { dirPath },
  );
}

export function openThemesDirectory(
  openInExplorer = true,
): Promise<{ ok: boolean; themesDir: string }> {
  return post<{ ok: boolean; themesDir: string }>("/api/themes/open-dir", {
    openInExplorer,
  });
}

export function removeExternalThemePack(
  packId: string,
): Promise<ThemesCatalogResponse & { removedPackId: string }> {
  return requestJson<ThemesCatalogResponse & { removedPackId: string }>(
    `/api/themes/${encodeURIComponent(packId)}`,
    { method: "DELETE" },
  );
}

export interface UserPreferencesResponse {
  onboardingCompleted: boolean;
  lastSeenVersion: string;
  lastSeenNoticeId: string;
  createWorkspaceMode: import("../../shared/types").CreateWorkspaceMode;
  updatedAt: string;
}

export function fetchUserPreferences(): Promise<UserPreferencesResponse> {
  return requestJson<UserPreferencesResponse>("/api/preferences");
}

export function patchUserPreferences(patch: {
  onboardingCompleted?: boolean;
  lastSeenVersion?: string;
  lastSeenNoticeId?: string;
  createWorkspaceMode?: import("../../shared/types").CreateWorkspaceMode;
}): Promise<UserPreferencesResponse> {
  return requestJson<UserPreferencesResponse>("/api/preferences", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

export function fetchReleaseNotes(): Promise<
  import("../../shared/release-notes").ResolvedReleaseNotesCard
> {
  return requestJson<import("../../shared/release-notes").ResolvedReleaseNotesCard>(
    "/api/release-notes",
  );
}
