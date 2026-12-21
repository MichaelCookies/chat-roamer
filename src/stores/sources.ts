import { computed, markRaw, reactive } from "vue";
import { isPendingMail } from "../../shared/mail-status";
import { toConversationSummary } from "../../shared/markdown-export";
import { parseClientImportFile } from "../../shared/providers/client-importers";
import type {
  ArchiveListResponse,
  ClientConnectionsResponse,
  ClientRestartResult,
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
  ExporterPluginSummary,
  Harness,
  LiveUpdate,
  MailboxView,
  McpConfigPatch,
  McpStatusResponse,
  PluginPackageSummary,
  PluginPatch,
  SourceId,
  SourcePluginSummary,
  StandbySessionInfo,
  UsageStatsSnapshot,
} from "../../shared/types";
import { clearPluginIcon, refreshPluginIcon } from "../components/PluginIcon.vue";
import {
  fetchClientConnections,
  fetchMailbox,
  fetchMcpStatus,
  fetchPlugins,
  fetchSourceConversations,
  fetchSourceDetail,
  fetchSourcesStatus,
  fetchUsageStats,
  installGithubPlugin,
  installLocalPlugin,
  patchMcpConfig,
  patchPluginPackage,
  patchSourceMeta,
  recordUsageVisit,
  reloadPluginPackage,
  removePluginPackage,
  renameSourceConversation,
  renameSourceWorkspace,
  restartClientApp,
  stopMailboxStandby,
  updateClientConnection,
  updateSourcePlugin,
} from "../lib/api";

const MAX_DETAIL_CACHE_PER_SOURCE = 12;

export interface SourceBucket {
  archiveDir: string;
  dirExists: boolean;
  items: ConversationSummary[];
  workspaceAliases: Record<string, string>;
  counts: NonNullable<ArchiveListResponse["counts"]>;
  totals: ArchiveListResponse["totals"];
  loadingList: boolean;
  listError: string;
  localOverlayIds: Record<string, boolean>;
}

interface SourcesStoreState {
  plugins: SourcePluginSummary[];
  packages: PluginPackageSummary[];
  packageErrors: Array<{ id: string; error: string }>;
  loadingPackages: boolean;
  mcpStatus: McpStatusResponse | null;
  mailboxView: MailboxView | null;
  clientConnections: ClientConnectionsResponse | null;
  loadingMcp: boolean;
  mcpError: string;
  statusLoaded: boolean;
  loadingStatus: boolean;
  statusError: string;
  buckets: Record<SourceId, SourceBucket>;
  lastVisitedBySource: Record<SourceId, string>;
  usageStats: UsageStatsSnapshot | null;
}

function createEmptyBucket(): SourceBucket {
  return {
    archiveDir: "",
    dirExists: true,
    items: [],
    workspaceAliases: {},
    counts: { active: 0, archived: 0, internal: 0 },
    totals: {
      conversations: 0,
      turns: 0,
      tokens: 0,
      thoughtTokens: 0,
      groundingReplies: 0,
    },
    loadingList: false,
    listError: "",
    localOverlayIds: {},
  };
}

const state = reactive<SourcesStoreState>({
  plugins: [],
  packages: [],
  packageErrors: [],
  loadingPackages: false,
  mcpStatus: null,
  mailboxView: null,
  clientConnections: null,
  loadingMcp: false,
  mcpError: "",
  statusLoaded: false,
  loadingStatus: false,
  statusError: "",
  buckets: {},
  lastVisitedBySource: {},
  usageStats: null,
});

// 使用模块级非响应式 Map + markRaw + LRU 限制承载大型 ConversationDetail，避免深层 Proxy 膨胀
const detailsCacheBySource = new Map<
  SourceId,
  Map<string, ConversationDetail>
>();

function freezeHeavyDetail(raw: ConversationDetail): ConversationDetail {
  return {
    ...raw,
    meta: reactive({
      starred: Boolean(raw.meta.starred),
      tags: [...raw.meta.tags],
      note: raw.meta.note,
    }),
    messages: markRaw(raw.messages),
    environmentInfo: markRaw(raw.environmentInfo),
    citations: markRaw(raw.citations),
    pendingInputs: markRaw(raw.pendingInputs),
    ...(raw.rawMeta ? { rawMeta: markRaw(raw.rawMeta) } : {}),
  };
}

function getSourceDetailCache(
  sourceId: SourceId,
): Map<string, ConversationDetail> {
  let map = detailsCacheBySource.get(sourceId);
  if (!map) {
    map = new Map<string, ConversationDetail>();
    detailsCacheBySource.set(sourceId, map);
  }
  return map;
}

function getCachedDetail(
  sourceId: SourceId,
  id: string,
): ConversationDetail | undefined {
  const map = detailsCacheBySource.get(sourceId);
  if (!map) return undefined;
  const hit = map.get(id);
  if (!hit) return undefined;
  map.delete(id);
  map.set(id, hit);
  return hit;
}

function setCachedDetail(
  sourceId: SourceId,
  id: string,
  detail: ConversationDetail,
  bucket: SourceBucket,
): ConversationDetail {
  const wrapped = freezeHeavyDetail(detail);
  const map = getSourceDetailCache(sourceId);
  map.delete(id);
  map.set(id, wrapped);

  let nonOverlayCount = 0;
  for (const key of map.keys()) {
    if (!bucket.localOverlayIds[key]) {
      nonOverlayCount += 1;
    }
  }
  if (nonOverlayCount > MAX_DETAIL_CACHE_PER_SOURCE) {
    for (const key of map.keys()) {
      if (nonOverlayCount <= MAX_DETAIL_CACHE_PER_SOURCE) break;
      if (!bucket.localOverlayIds[key]) {
        map.delete(key);
        nonOverlayCount -= 1;
      }
    }
  }
  return wrapped;
}

function clearSourceDetailCache(
  sourceId: SourceId,
  preserveLocalOverlays = false,
): void {
  if (!preserveLocalOverlays) {
    detailsCacheBySource.delete(sourceId);
    return;
  }
  const map = detailsCacheBySource.get(sourceId);
  const bucket = state.buckets[sourceId];
  if (!map || !bucket) {
    detailsCacheBySource.delete(sourceId);
    return;
  }
  for (const key of Array.from(map.keys())) {
    if (!bucket.localOverlayIds[key]) {
      map.delete(key);
    }
  }
}

function ensureBucket(sourceId: SourceId): SourceBucket {
  if (!state.buckets[sourceId]) {
    state.buckets[sourceId] = createEmptyBucket();
  }
  return state.buckets[sourceId];
}

function recomputeBucketTotals(bucket: SourceBucket): void {
  let active = 0;
  let archived = 0;
  let internal = 0;
  let cli = 0;
  let turns = 0;
  let tokens = 0;
  let thoughtTokens = 0;
  let groundingReplies = 0;

  for (const item of bucket.items) {
    const kind = item.threadKind || "user";
    if (kind === "user" && item.clientChannel === "cli") cli++;
    if (kind !== "user") {
      internal += 1;
    } else if (item.archived) {
      archived += 1;
    } else {
      active += 1;
      turns += item.stats.turnCount;
      tokens += item.stats.totalTokens;
      thoughtTokens += item.stats.thoughtTokens;
      groundingReplies += item.stats.groundingCount;
    }
  }

  bucket.counts = { active, archived, internal, cli };
  bucket.totals = {
    conversations: active,
    turns,
    tokens,
    thoughtTokens,
    groundingReplies,
  };
}

let inFlightStatusPromise: Promise<void> | null = null;
let inFlightMcpPromise: Promise<void> | null = null;
let mcpStatusSeq = 0;
let mailboxSeq = 0;
let lastRecordedVisitSource = "";
const inFlightListPromises: Record<string, Promise<void> | undefined> = {};

export function useSourcesStore() {
  const enabledPlugins = computed(() =>
    state.plugins.filter((p) => p.enabled),
  );
  const preferredSourceId = computed(() => {
    const pref = state.usageStats?.preferredSourceId;
    if (pref && enabledPlugins.value.some((p) => p.id === pref)) {
      return pref;
    }
    return enabledPlugins.value[0]?.id ?? "";
  });
  const exporters = computed<ExporterPluginSummary[]>(() =>
    state.packages
      .filter(
        (
          p,
        ): p is PluginPackageSummary & {
          kind: "exporter";
          exporterSpec: NonNullable<PluginPackageSummary["exporterSpec"]>;
        } => p.enabled && p.kind === "exporter" && Boolean(p.exporterSpec),
      )
      .map((p) => ({ ...p, ...p.exporterSpec })),
  );
  const collaborativePlugins = computed(() =>
    state.plugins.filter((p) => Boolean(p.capabilities.supportsCollaboration)),
  );
  const connectablePlugins = computed(() =>
    state.plugins.filter(
      (p) => Boolean(p.capabilities.supportsCollaboration && p.capabilities.hookProtocol),
    ),
  );
  const pendingQueueCount = computed(
    () =>
      state.mailboxView?.items.filter((m) => isPendingMail(m)).length ?? 0,
  );
  const standbyCount = computed(
    () => state.mailboxView?.standbySessions?.length ?? 0,
  );
  const activeCollabCount = computed(
    () => pendingQueueCount.value + standbyCount.value,
  );

  function getPlugin(sourceId: SourceId): SourcePluginSummary | undefined {
    return state.plugins.find((p) => p.id === sourceId);
  }

  function getPluginLabel(sourceId: SourceId): string {
    return getPlugin(sourceId)?.name || sourceId;
  }

  function canPluginWakeChannel(sourceId: SourceId, channel?: string): boolean {
    const channels = getPlugin(sourceId)?.capabilities.wakeableChannels;
    return Boolean(channels?.includes(channel ?? "desktop"));
  }

  function getCannotWakeHint(sourceId: SourceId, channel?: string): string | undefined {
    if (canPluginWakeChannel(sourceId, channel)) return undefined;
    return getPlugin(sourceId)?.capabilities.cannotWakeHint;
  }

  function matchPluginIdByUri(uri?: string): string | undefined {
    const trimmed = uri?.trim();
    if (!trimmed) return undefined;
    const lower = trimmed.toLowerCase();
    return state.plugins.find((p) =>
      p.capabilities.deepLinkPrefixes?.some((prefix) =>
        lower.startsWith(prefix.toLowerCase()),
      ),
    )?.id;
  }

  function getBucket(sourceId: SourceId): SourceBucket {
    return ensureBucket(sourceId);
  }

  function isLocalOverlay(sourceId: SourceId, id: string): boolean {
    return Boolean(state.buckets[sourceId]?.localOverlayIds[id]);
  }

  function firstConversationId(sourceId: SourceId): string {
    const bucket = state.buckets[sourceId];
    if (!bucket) return "";
    const lastId = state.lastVisitedBySource[sourceId];
    if (lastId && bucket.items.some((it) => it.id === lastId)) {
      return lastId;
    }
    return (
      bucket.items.find(
        (it) => (!it.threadKind || it.threadKind === "user") && !it.archived,
      )?.id ??
      bucket.items[0]?.id ??
      ""
    );
  }

  async function loadStatus(force = false): Promise<void> {
    if (inFlightStatusPromise) {
      await inFlightStatusPromise;
      if (!force) return;
    }
    if (!force && state.statusLoaded && !state.statusError) return;
    state.loadingStatus = true;
    state.statusError = "";
    const run = (async () => {
      try {
        const [status] = await Promise.all([
          fetchSourcesStatus(),
          loadUsageStats(),
        ]);
        state.plugins = status.sources;
        state.statusLoaded = true;
      } catch (err) {
        state.statusError =
          err instanceof Error ? err.message : "加载数据源插件列表失败";
      } finally {
        state.loadingStatus = false;
        inFlightStatusPromise = null;
      }
    })();
    inFlightStatusPromise = run;
    await run;
    void loadPackages();
    void loadMcpStatus(force);
    void loadMailbox();
    void loadClientConnections();
  }

  async function loadUsageStats(): Promise<void> {
    try {
      state.usageStats = await fetchUsageStats();
    } catch {
      // ignore usage stats transient failure
    }
  }

  async function recordSourceVisit(sourceId: SourceId): Promise<void> {
    const trimmed = sourceId.trim();
    if (!trimmed || trimmed === lastRecordedVisitSource) return;
    lastRecordedVisitSource = trimmed;
    try {
      state.usageStats = await recordUsageVisit(trimmed);
    } catch {
      if (lastRecordedVisitSource === trimmed) lastRecordedVisitSource = "";
    }
  }

  async function loadPackages(options?: { counts?: boolean }): Promise<void> {
    state.loadingPackages = true;
    try {
      const res = await fetchPlugins(options);
      state.packages = res.plugins;
      state.packageErrors = res.errors;
      if (options?.counts) {
        const byId = new Map(
          res.plugins
            .filter((p) => p.kind === "source" && p.storageProfiles)
            .map((p) => [p.id, p.storageProfiles!]),
        );
        for (const src of state.plugins) {
          const nextProfiles = byId.get(src.id);
          if (nextProfiles) src.storageProfiles = nextProfiles;
        }
      }
    } catch {
      // keep previous package snapshot if transient fetch fails
    } finally {
      state.loadingPackages = false;
    }
  }

  async function loadMailbox(): Promise<void> {
    const seq = ++mailboxSeq;
    try {
      const next = await fetchMailbox();
      if (seq === mailboxSeq) {
        state.mailboxView = next;
      }
    } catch {
      // ignore background queue refresh errors
    }
  }

  function normalizeCwdKey(raw?: string): string {
    if (!raw) return "";
    return raw.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
  }

  function isConversationStandby(
    sourceId: SourceId,
    conversationId?: string,
    cwd?: string,
  ): StandbySessionInfo | null {
    const sessions = state.mailboxView?.standbySessions ?? [];
    const targetId = conversationId?.trim().toLowerCase() ?? "";
    const targetCwd = normalizeCwdKey(cwd);
    for (const s of sessions) {
      if (s.source !== sourceId) continue;
      if (s.conversationId && targetId && s.conversationId === targetId) {
        return s;
      }
      if (!s.conversationId && s.cwd && targetCwd && normalizeCwdKey(s.cwd) === targetCwd) {
        return s;
      }
    }
    return null;
  }

  async function stopStandby(body: {
    targetSource: Harness;
    targetConversationId?: string;
    targetCwd?: string;
    chainId?: string;
  }) {
    const res = await stopMailboxStandby(body);
    await loadMailbox();
    return res;
  }

  async function loadClientConnections(): Promise<void> {
    try {
      state.clientConnections = await fetchClientConnections();
    } catch {
      // ignore connection status refresh errors
    }
  }

  async function connectClient(
    harness: Harness,
    action: "install" | "uninstall",
  ): Promise<ClientConnectionsResponse> {
    const result = await updateClientConnection(harness, action);
    if (state.clientConnections) {
      state.clientConnections = {
        ...state.clientConnections,
        clients: result.clients,
      };
    } else {
      state.clientConnections = await fetchClientConnections();
    }
    return state.clientConnections;
  }

  async function restartClient(
    harness: Harness,
    options: {
      confirmed: boolean;
      forceAfterTimeout?: boolean;
      resyncConfig?: boolean;
      relaunch?: boolean;
    },
  ): Promise<ClientRestartResult> {
    const result = await restartClientApp({
      harness,
      confirmed: options.confirmed,
      forceAfterTimeout: options.forceAfterTimeout,
      resyncConfig: options.resyncConfig,
      relaunch: options.relaunch,
    });
    if (state.clientConnections && result.clients) {
      state.clientConnections = {
        ...state.clientConnections,
        clients: result.clients,
      };
    } else {
      await loadClientConnections();
    }
    return result;
  }

  async function loadMcpStatus(force = false): Promise<void> {
    if (inFlightMcpPromise) {
      await inFlightMcpPromise;
      if (!force) return;
    }
    if (!force && state.mcpStatus && !state.mcpError) return;
    const seq = ++mcpStatusSeq;
    state.loadingMcp = true;
    state.mcpError = "";
    const run = (async () => {
      try {
        const next = await fetchMcpStatus();
        if (seq === mcpStatusSeq) {
          state.mcpStatus = next;
        }
      } catch (err) {
        if (seq === mcpStatusSeq) {
          state.mcpError =
            err instanceof Error ? err.message : "获取 MCP 状态失败";
        }
      } finally {
        state.loadingMcp = false;
        inFlightMcpPromise = null;
      }
    })();
    inFlightMcpPromise = run;
    await run;
  }

  async function updateMcpConfig(
    patch: McpConfigPatch,
  ): Promise<McpStatusResponse> {
    state.mcpError = "";
    const seq = ++mcpStatusSeq;
    const next = await patchMcpConfig(patch);
    if (seq === mcpStatusSeq) {
      state.mcpStatus = next;
    }
    return next;
  }

  async function loadList(sourceId: SourceId, force = false): Promise<void> {
    if (!sourceId) return;
    if (!state.statusLoaded) {
      await loadStatus();
    }
    if (inFlightListPromises[sourceId]) {
      await inFlightListPromises[sourceId];
      if (!force) return;
    }
    const bucket = ensureBucket(sourceId);
    if (!force && bucket.items.length > 0 && !bucket.listError) return;

    bucket.loadingList = true;
    bucket.listError = "";
    const run = (async () => {
      try {
        const data = await fetchSourceConversations(sourceId, {
          refresh: force,
        });
        bucket.archiveDir = data.archiveDir;
        bucket.dirExists = data.dirExists !== false;
        bucket.workspaceAliases = { ...(data.workspaceAliases ?? {}) };
        const localItems = bucket.items.filter(
          (it) => bucket.localOverlayIds[it.id],
        );
        const serverItems = data.items.filter(
          (it) => !bucket.localOverlayIds[it.id],
        );
        bucket.items = [...localItems, ...serverItems];
        if (data.counts && localItems.length === 0) {
          bucket.counts = data.counts;
          bucket.totals = data.totals;
        } else {
          recomputeBucketTotals(bucket);
        }
      } catch (err) {
        bucket.listError =
          err instanceof Error ? err.message : `加载 ${sourceId} 对话列表失败`;
      } finally {
        bucket.loadingList = false;
        delete inFlightListPromises[sourceId];
      }
    })();
    inFlightListPromises[sourceId] = run;
    await run;
  }

  async function loadDetail(
    sourceId: SourceId,
    id: string,
    force = false,
    signal?: AbortSignal,
    recordLastVisited = true,
  ): Promise<ConversationDetail> {
    const bucket = ensureBucket(sourceId);
    if (recordLastVisited) {
      state.lastVisitedBySource[sourceId] = id;
    }
    if (!force) {
      const cached = getCachedDetail(sourceId, id);
      if (cached) return cached;
    }
    const fetched = await fetchSourceDetail(sourceId, id, signal);
    const plugin = getPlugin(sourceId);
    if (plugin && !plugin.enabled) {
      return fetched;
    }
    const wrapped = setCachedDetail(sourceId, id, fetched, bucket);
    const idx = bucket.items.findIndex((it) => it.id === wrapped.id);
    if (idx >= 0) {
      bucket.items[idx] = { ...bucket.items[idx], meta: wrapped.meta };
    }
    return wrapped;
  }

  function applyLiveUpdate(previous: ConversationDetail, change: LiveUpdate) {
    const { source, id } = previous;
    const bucket = ensureBucket(source);
    const messages = change.patch
      ? previous.messages.slice(0, change.replaceFrom).concat(change.patch.messages)
      : previous.messages;
    const next = setCachedDetail(source, id, {
      ...previous, ...change.patch, messages, liveCursor: change.cursor,
      activityState: change.activityState, lastActivityAt: change.lastActivityAt,
    }, bucket);
    // 保持批注/收藏对象身份，轮询不会覆盖正在保存的本地修改。
    next.meta = previous.meta;
    const idx = bucket.items.findIndex((it) => it.id === id);
    if (idx >= 0) {
      bucket.items[idx] = toConversationSummary(next);
      if (change.patch) recomputeBucketTotals(bucket);
    }
    return next;
  }

  async function toggleStar(sourceId: SourceId, id: string): Promise<void> {
    const bucket = ensureBucket(sourceId);
    const target = bucket.items.find((it) => it.id === id);
    const cached = getCachedDetail(sourceId, id);
    const currentStar =
      target?.meta.starred ?? cached?.meta.starred ?? false;
    await updateMeta(sourceId, id, { starred: !currentStar });
  }

  async function updateMeta(
    sourceId: SourceId,
    id: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null> {
    const bucket = ensureBucket(sourceId);
    if (bucket.localOverlayIds[id]) {
      const detail = getCachedDetail(sourceId, id);
      if (!detail) return null;
      const next: ConversationMeta = {
        starred: patch.starred ?? detail.meta.starred,
        tags: patch.tags ?? detail.meta.tags,
        note: patch.note ?? detail.meta.note,
      };
      detail.meta.starred = next.starred;
      detail.meta.tags = next.tags;
      detail.meta.note = next.note;
      const idx = bucket.items.findIndex((it) => it.id === id);
      if (idx >= 0) bucket.items[idx] = { ...bucket.items[idx], meta: next };
      return next;
    }

    const updated = await patchSourceMeta(sourceId, id, patch);
    const cached = getCachedDetail(sourceId, id);
    if (cached) {
      cached.meta.starred = updated.starred;
      cached.meta.tags = [...updated.tags];
      cached.meta.note = updated.note;
    }
    const idx = bucket.items.findIndex((it) => it.id === id);
    if (idx >= 0) {
      bucket.items[idx] = { ...bucket.items[idx], meta: updated };
    }
    return updated;
  }

  async function configurePlugin(
    sourceId: SourceId,
    patch: { enabled?: boolean; rootDir?: string; extraRootDirs?: string[] },
  ): Promise<SourcePluginSummary> {
    const { updated, status } = await updateSourcePlugin(sourceId, patch);
    state.plugins = status.sources;

    if (!updated.enabled) {
      delete state.buckets[sourceId];
      clearSourceDetailCache(sourceId, false);
    } else if (
      patch.rootDir !== undefined ||
      patch.extraRootDirs !== undefined ||
      patch.enabled === true
    ) {
      const bucket = ensureBucket(sourceId);
      clearSourceDetailCache(sourceId, true);
      bucket.items = [];
      bucket.listError = "";
      await loadList(sourceId, true);
    }
    void loadPackages();
    void loadMcpStatus(true);
    return updated;
  }

  function applyPackageSync(
    plugins: PluginPackageSummary[],
    sourcesList: SourcePluginSummary[],
  ): void {
    state.packages = plugins;
    state.plugins = sourcesList;
  }

  async function refreshSourceAfterPackageChange(
    plugin: PluginPackageSummary | undefined,
    shouldReloadList: boolean,
  ): Promise<void> {
    if (!plugin || plugin.kind !== "source") return;
    const canRead =
      plugin.enabled && plugin.grantedPermissions.includes("read_sessions");
    if (!canRead) {
      delete state.buckets[plugin.id];
      clearSourceDetailCache(plugin.id, false);
      return;
    }
    if (shouldReloadList && plugin.rootDir && plugin.dirExists) {
      const bucket = ensureBucket(plugin.id);
      clearSourceDetailCache(plugin.id, true);
      bucket.items = [];
      bucket.listError = "";
      await loadList(plugin.id, true);
    }
  }

  async function updatePluginPackage(
    id: string,
    patch: PluginPatch,
  ): Promise<PluginPackageSummary> {
    const prev = state.packages.find((p) => p.id === id);
    const res = await patchPluginPackage(id, patch);
    applyPackageSync(res.plugins, res.sources);
    const readPermChanged =
      Boolean(prev?.grantedPermissions.includes("read_sessions")) !==
      res.plugin.grantedPermissions.includes("read_sessions");
    const shouldReload =
      patch.rootDir !== undefined ||
      patch.extraRootDirs !== undefined ||
      patch.disabledProfileIds !== undefined ||
      patch.profileAliases !== undefined ||
      patch.enabled === true ||
      readPermChanged;
    await refreshSourceAfterPackageChange(res.plugin, shouldReload);
    if (shouldReload) {
      void loadPackages({ counts: true });
    }
    void loadMcpStatus(true);
    void loadClientConnections();
    return res.plugin;
  }

  async function installLocal(
    dirPath: string,
    mode: "copy" | "link" = "copy",
  ): Promise<PluginPackageSummary> {
    const res = await installLocalPlugin(dirPath, mode);
    applyPackageSync(res.plugins, res.sources);
    refreshPluginIcon(res.plugin.id);
    await loadPackages();
    void loadMcpStatus(true);
    void loadClientConnections();
    return res.plugin;
  }

  async function installFromGithub(
    repoOrUrl: string,
  ): Promise<PluginPackageSummary> {
    const res = await installGithubPlugin(repoOrUrl);
    applyPackageSync(res.plugins, res.sources);
    refreshPluginIcon(res.plugin.id);
    await loadPackages();
    void loadMcpStatus(true);
    void loadClientConnections();
    return res.plugin;
  }

  async function reloadPackage(
    id: string,
  ): Promise<PluginPackageSummary | undefined> {
    const res = await reloadPluginPackage(id);
    applyPackageSync(res.plugins, res.sources);
    refreshPluginIcon(id);
    await loadPackages();
    await refreshSourceAfterPackageChange(res.plugin, true);
    void loadMcpStatus(true);
    void loadClientConnections();
    return res.plugin;
  }

  async function uninstallPackage(id: string): Promise<void> {
    const res = await removePluginPackage(id);
    clearPluginIcon(id);
    delete state.buckets[id];
    clearSourceDetailCache(id, false);
    applyPackageSync(res.plugins, res.sources);
    await loadPackages();
    void loadMcpStatus(true);
    void loadClientConnections();
  }

  async function importLocalFiles(
    sourceId: SourceId,
    fileList: FileList | File[],
  ): Promise<number> {
    const plugin = getPlugin(sourceId);
    if (!plugin?.capabilities.supportsClientFileImport) return 0;
    const bucket = ensureBucket(sourceId);
    let imported = 0;
    for (const file of Array.from(fileList)) {
      if (file.size === 0 || file.size > 64 * 1024 * 1024) continue;
      try {
        const raw = await file.text();
        const detail = await parseClientImportFile(sourceId, raw, {
          filename: file.name,
          sizeBytes: file.size,
          updatedAt: new Date(file.lastModified || Date.now()).toISOString(),
        });
        if (!detail) continue;
        bucket.localOverlayIds[detail.id] = true;
        setCachedDetail(sourceId, detail.id, detail, bucket);
        const summary = toConversationSummary(detail);
        const existing = bucket.items.findIndex((it) => it.id === detail.id);
        if (existing >= 0) bucket.items[existing] = summary;
        else bucket.items.unshift(summary);
        imported += 1;
      } catch {
        // skip invalid file
      }
    }
    if (imported > 0) recomputeBucketTotals(bucket);
    return imported;
  }

  function getWorkspaceAlias(sourceId: SourceId, cwd?: string): string {
    const key = normalizeCwdKey(cwd);
    if (!key) return "";
    return getBucket(sourceId).workspaceAliases[key] ?? "";
  }

  async function renameConversation(
    sourceId: SourceId,
    id: string,
    title: string,
  ): Promise<{ id: string; title: string }> {
    const res = await renameSourceConversation(sourceId, id, title);
    const bucket = ensureBucket(sourceId);
    const item = bucket.items.find((it) => it.id === id || it.id === res.id);
    if (item) item.title = res.title;
    const cached = getCachedDetail(sourceId, id) ?? getCachedDetail(sourceId, res.id);
    if (cached) {
      setCachedDetail(sourceId, res.id, { ...cached, title: res.title }, bucket);
    }
    return res;
  }

  async function renameWorkspace(
    sourceId: SourceId,
    cwd: string,
    name: string,
  ): Promise<Record<string, string>> {
    const res = await renameSourceWorkspace(sourceId, cwd, name);
    const bucket = ensureBucket(sourceId);
    bucket.workspaceAliases = { ...(res.workspaceAliases ?? {}) };
    return bucket.workspaceAliases;
  }

  return {
    state,
    enabledPlugins,
    preferredSourceId,
    exporters,
    collaborativePlugins,
    connectablePlugins,
    pendingQueueCount,
    standbyCount,
    activeCollabCount,
    getPlugin,
    getPluginLabel,
    canPluginWakeChannel,
    getCannotWakeHint,
    matchPluginIdByUri,
    getBucket,
    getWorkspaceAlias,
    isLocalOverlay,
    firstConversationId,
    loadStatus,
    loadUsageStats,
    recordSourceVisit,
    loadPackages,
    loadMcpStatus,
    loadMailbox,
    isConversationStandby,
    stopStandby,
    loadClientConnections,
    connectClient,
    restartClient,
    updateMcpConfig,
    loadList,
    loadDetail,
    applyLiveUpdate,
    toggleStar,
    updateMeta,
    renameConversation,
    renameWorkspace,
    configurePlugin,
    updatePluginPackage,
    installLocal,
    installFromGithub,
    reloadPackage,
    uninstallPackage,
    importLocalFiles,
  };
}
