<script setup lang="ts">
import { computed, inject, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { onBeforeRouteLeave, useRoute, useRouter } from "vue-router";
import { PRODUCT } from "../../shared/product";
import { isScratchConversation } from "../../shared/scratch-workspace";
import { detectPluginDeepLink } from "../../shared/text-utils";
import type { ConversationSummary } from "../../shared/types";
import { UiAlert, UiButton, UiCard, UiEmptyState, UiIcon } from "../components/ui";
import CreateConversationDialog from "../components/CreateConversationDialog.vue";
import RenameDialog from "../components/RenameDialog.vue";
import ConversationBreakdownCard from "../components/overview/ConversationBreakdownCard.vue";
import MetricBentoGrid from "../components/overview/MetricBentoGrid.vue";
import OverviewConversationCard from "../components/overview/OverviewConversationCard.vue";
import OverviewFilterRail, { type WorkspaceRailGroup } from "../components/overview/OverviewFilterRail.vue";
import OverviewFilterToolbar from "../components/overview/OverviewFilterToolbar.vue";
import OverviewQuickDialogs from "../components/overview/OverviewQuickDialogs.vue";
import { resolveSourceDeepLink } from "../lib/api";
import { getAllReadingProgress, getReadingProgressForSource } from "../lib/progress";
import { getAppScrollTop, scrollAppTo } from "../lib/scroll-viewport";
import type { SelectMenuOption } from "../components/ui/UiSelect.vue";
import { useHeaderContext } from "../stores/header-context";
import { useSourcesStore } from "../stores/sources";
import { useWorkbenchLayout } from "../composables/useWorkbenchLayout";

defineOptions({
  name: "SourceOverviewPage",
});

const INITIAL_CARD_BATCH = 24;
const CARD_BATCH_STEP = 36;
const DISPLAY_LIMIT_STORAGE_KEY = "chat-roamer.overviewLimit";

type FilterMode = "all" | "starred" | "thought" | "grounding" | "attachment" | "noted" | "archived" | "internal" | `tag:${string}`;
type SortMode = "recent" | "tokens" | "turns" | "title" | "cwd";
type SortOrder = "desc" | "asc";
type DisplayLimit = "5" | "10" | "all";

function loadInitialDisplayLimit(): DisplayLimit {
  try {
    const raw = localStorage.getItem(DISPLAY_LIMIT_STORAGE_KEY);
    if (raw === "5" || raw === "10" || raw === "all") return raw;
  } catch { /* ignore */ }
  return "all";
}

function loadCliScopePreference(sourceId: string): boolean {
  try {
    const raw = localStorage.getItem(`chat-roamer.includeCli.${sourceId}`);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch { /* ignore */ }
  return true;
}

function saveCliScopePreference(sourceId: string, checked: boolean): void {
  try { localStorage.setItem(`chat-roamer.includeCli.${sourceId}`, checked ? "1" : "0"); }
  catch { /* ignore */ }
}

function normalizeWorkspaceKey(
  item: Pick<ConversationSummary, "cwd" | "isScratchWorkspace">,
): string {
  if (!item.cwd || isScratchConversation(item)) return "";
  const trimmed = item.cwd.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  return trimmed.replace(/\\/g, "/").toLowerCase();
}

function extractPathSegments(rawCwd: string): string[] {
  return rawCwd.trim().replace(/[\\/]+$/, "").split(/[\\/]+/).filter(Boolean);
}

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();
const headerCtx = useHeaderContext();
const workbench = useWorkbenchLayout();
const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

const selectedProfile = ref("all");
const selectedWorkspace = ref("all");
const filterMode = ref<FilterMode>("all");
const sortMode = ref<SortMode>("recent");
const sortOrder = ref<SortOrder>("desc");
const displayLimit = ref<DisplayLimit>(loadInitialDisplayLimit());
const readingProgress = ref(getAllReadingProgress());
const quickQuery = ref("");
const importNotice = ref("");
const dirDialogOpen = ref(false);
const dirInput = ref("");
const dirError = ref("");
const dirSaving = ref(false);
const linkDialogOpen = ref(false);
const linkInput = ref("");
const linkError = ref("");
const linkResolving = ref(false);
const analyticsOpen = ref(false);
const createDialogOpen = ref(false);
const renameState = ref<{ open: boolean; kind: "conversation" | "workspace"; id: string; cwd: string; initialValue: string; saving: boolean; error: string }>({
  open: false, kind: "conversation", id: "", cwd: "", initialValue: "", saving: false, error: "",
});
const cardsScrollerRef = ref<HTMLElement | null>(null);
const isPageActive = ref(true);
const lastActiveSourceId = ref("");

const activeSourceId = computed(() => {
  if (!isPageActive.value && lastActiveSourceId.value) return lastActiveSourceId.value;
  const param = typeof route.params.sourceId === "string" ? route.params.sourceId : "";
  if (param) return param;
  return sources.preferredSourceId.value;
});
const activePlugin = computed(() => (activeSourceId.value ? sources.getPlugin(activeSourceId.value) : undefined));
const bucket = computed(() => sources.getBucket(activeSourceId.value || ""));
const includeCli = ref(loadCliScopePreference(activeSourceId.value || ""));
const canPickDirectory = Boolean(window.archiveDesktop?.isDesktop);

watch(displayLimit, (next) => {
  try { localStorage.setItem(DISPLAY_LIMIT_STORAGE_KEY, next); } catch { /* ignore */ }
});

async function ensureActiveSourceLoaded() {
  await sources.loadStatus();
  if (!isPageActive.value) return;
  const requested = typeof route.params.sourceId === "string" ? route.params.sourceId : "";
  let targetId = requested;
  if (!requested) {
    const preferred = sources.preferredSourceId.value;
    if (preferred) {
      targetId = preferred;
      void router.replace(`/source/${preferred}`);
    }
  } else {
    const p = sources.getPlugin(requested);
    if (!p || !p.enabled) {
      const fallbackId = sources.preferredSourceId.value;
      targetId = fallbackId || "";
      void router.replace(fallbackId ? `/source/${fallbackId}` : "/");
    }
  }
  const targetPlugin = targetId ? sources.getPlugin(targetId) : undefined;
  if (targetId && targetPlugin?.enabled) {
    document.title = `${targetPlugin.title} ${PRODUCT.productName}`;
    readingProgress.value = getAllReadingProgress();
    void sources.recordSourceVisit(targetId);
    await sources.loadList(targetId);
  } else {
    document.title = PRODUCT.productName;
  }
}

function setIncludeCli(next: boolean): void {
  includeCli.value = next;
  if (activeSourceId.value) saveCliScopePreference(activeSourceId.value, next);
}

function setSortMode(next: SortMode): void {
  sortMode.value = next;
  sortOrder.value = next === "title" || next === "cwd" ? "asc" : "desc";
}

const cliCount = computed(() => bucket.value.items.filter((it) => (!it.threadKind || it.threadKind === "user") && it.clientChannel === "cli").length);

let savedScrollTop = 0;
let savedScrollSourceId = "";
let skipFirstActivatedLoad = false;
const renderedCount = ref(INITIAL_CARD_BATCH);
let cardBatchRafId: number | null = null;

function isSplitPaneScrollActive(): boolean {
  return typeof window !== "undefined" && window.innerWidth >= 1100 && Boolean(cardsScrollerRef.value);
}

function getOverviewScrollTop(): number {
  if (isSplitPaneScrollActive() && cardsScrollerRef.value) {
    return cardsScrollerRef.value.scrollTop;
  }
  return getAppScrollTop();
}

function scrollOverviewTo(top: number, resetRail = false): void {
  if (cardsScrollerRef.value) {
    cardsScrollerRef.value.scrollTo({ top, behavior: "auto" });
  }
  if (resetRail && typeof document !== "undefined") {
    document
      .querySelector<HTMLElement>(".overview-rail-scroll-body")
      ?.scrollTo({ top: 0, behavior: "auto" });
  }
  if (!isSplitPaneScrollActive() || top === 0) {
    scrollAppTo({ top: isSplitPaneScrollActive() ? 0 : top, behavior: "auto" });
  }
}

function onOverviewBlankWheel(event: WheelEvent): void {
  if (!isSplitPaneScrollActive() || !cardsScrollerRef.value) return;
  if (event.ctrlKey || event.metaKey || event.defaultPrevented || event.deltaY === 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  if (
    target.closest(".overview-rail") ||
    target.closest(".overview-cards-scroller") ||
    target.closest(".app-select-menu") ||
    target.closest("dialog")
  ) {
    return;
  }
  cardsScrollerRef.value.scrollBy({ top: event.deltaY, behavior: "auto" });
}

function cancelCardBatchRaf() {
  if (cardBatchRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(cardBatchRafId);
    cardBatchRafId = null;
  }
}

onBeforeRouteLeave(() => {
  savedScrollTop = getOverviewScrollTop();
  savedScrollSourceId = activeSourceId.value;
});

onMounted(() => {
  isPageActive.value = true;
  lastActiveSourceId.value = activeSourceId.value;
  includeCli.value = loadCliScopePreference(activeSourceId.value || "");
  skipFirstActivatedLoad = true;
  syncHeaderState();
  void ensureActiveSourceLoaded();
  scheduleCardBatch();
});

onDeactivated(() => {
  isPageActive.value = false;
  skipFirstActivatedLoad = false;
  cancelCardBatchRaf();
  headerCtx.resetOverviewHeader();
});

onBeforeUnmount(() => {
  cancelCardBatchRaf();
  headerCtx.resetOverviewHeader();
});

onActivated(() => {
  isPageActive.value = true;
  syncHeaderState();
  if (skipFirstActivatedLoad) { skipFirstActivatedLoad = false; return; }
  readingProgress.value = getAllReadingProgress();
  const currentSource = activeSourceId.value;
  if (currentSource && lastActiveSourceId.value && currentSource !== lastActiveSourceId.value) {
    lastActiveSourceId.value = currentSource;
    savedScrollTop = 0;
    savedScrollSourceId = currentSource;
    selectedProfile.value = "all";
    selectedWorkspace.value = "all";
    filterMode.value = "all";
    sortMode.value = "recent";
    sortOrder.value = "desc";
    quickQuery.value = "";
    renderedCount.value = INITIAL_CARD_BATCH;
    includeCli.value = loadCliScopePreference(currentSource);
    scrollOverviewTo(0, true);
    void ensureActiveSourceLoaded();
    scheduleCardBatch();
    return;
  }
  if (currentSource) lastActiveSourceId.value = currentSource;
  void ensureActiveSourceLoaded();
  if (renderedCount.value < displayedItems.value.length) scheduleCardBatch();
  if (savedScrollSourceId === currentSource && savedScrollTop > 0) {
    const targetTop = savedScrollTop;
    scrollOverviewTo(targetTop);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => { if (isPageActive.value) scrollOverviewTo(targetTop); });
    }
  }
});

watch(() => [activeSourceId.value, sources.enabledPlugins.value.map((p) => p.id).join(",")] as const, ([nextSource]) => {
  if (!isPageActive.value) return;
  const switchedSource = Boolean(lastActiveSourceId.value) && Boolean(nextSource) && nextSource !== lastActiveSourceId.value;
  if (nextSource) lastActiveSourceId.value = nextSource;
  if (switchedSource) {
    savedScrollTop = 0;
    savedScrollSourceId = nextSource;
    selectedProfile.value = "all";
    selectedWorkspace.value = "all";
    filterMode.value = "all";
    sortMode.value = "recent";
    sortOrder.value = "desc";
    quickQuery.value = "";
    renderedCount.value = INITIAL_CARD_BATCH;
    scrollOverviewTo(0, true);
  }
  includeCli.value = loadCliScopePreference(nextSource || "");
  void ensureActiveSourceLoaded();
  scheduleCardBatch();
});

const activeUserItems = computed(() =>
  bucket.value.items.filter((it) => {
    if (it.archived || (it.threadKind && it.threadKind !== "user")) return false;
    if (activePlugin.value?.capabilities.supportsCliScope && !includeCli.value && it.clientChannel === "cli") return false;
    return true;
  }),
);

const activeTotals = computed(() => {
  let turns = 0;
  let tokens = 0;
  for (const item of activeUserItems.value) {
    turns += item.stats.turnCount;
    tokens += item.stats.totalTokens;
  }
  return {
    conversations: activeUserItems.value.length,
    turns,
    tokens,
  };
});

const starredCount = computed(() => activeUserItems.value.filter((it) => it.meta.starred).length);
const thoughtCount = computed(() => activeUserItems.value.filter((it) => it.stats.thoughtCount > 0).length);
const groundingCount = computed(() => activeUserItems.value.filter((it) => it.stats.groundingCount > 0).length);
const attachmentCount = computed(() => activeUserItems.value.filter((it) => it.stats.attachmentCount > 0).length);
const notedCount = computed(() => activeUserItems.value.filter((it) => Boolean(it.meta.note.trim())).length);

const hasAnyThoughts = computed(() => thoughtCount.value > 0);
const hasAnyGrounding = computed(() => Boolean(activePlugin.value?.capabilities.supportsGrounding) && groundingCount.value > 0);
const hasAnyAttachments = computed(() => attachmentCount.value > 0);
const hasAnyNotes = computed(() => bucket.value.items.some((it) => Boolean(it.meta.note.trim())));

const profileGroups = computed<WorkspaceRailGroup[]>(() => {
  const profiles = (activePlugin.value?.storageProfiles ?? []).filter(
    (p) => p.origin === "primary" || p.enabled !== false,
  );
  if (profiles.length < 2) return [];
  const rawCountByProfile = new Map<string, number>();
  for (const item of bucket.value.items) {
    if (item.archived || (item.threadKind && item.threadKind !== "user")) continue;
    const pid = item.storageProfileId || "primary";
    rawCountByProfile.set(pid, (rawCountByProfile.get(pid) ?? 0) + 1);
  }
  const visibleCountByProfile = new Map<string, number>();
  for (const item of activeUserItems.value) {
    const pid = item.storageProfileId || "primary";
    visibleCountByProfile.set(pid, (visibleCountByProfile.get(pid) ?? 0) + 1);
  }
  const cliExcluded =
    Boolean(activePlugin.value?.capabilities.supportsCliScope) && !includeCli.value;
  const activeProfiles = profiles.filter((p) => {
    const visible = visibleCountByProfile.get(p.id) ?? 0;
    const rawTotal = rawCountByProfile.get(p.id) ?? 0;
    if (p.origin === "discovered") {
      return visible > 0;
    }
    if (p.origin === "manual" && cliExcluded && rawTotal > 0 && visible === 0) {
      return false;
    }
    if (p.defaultChannel === "cli" && cliExcluded) {
      return false;
    }
    return p.dirExists || visible > 0;
  });
  if (activeProfiles.length < 2) return [];
  return [
    {
      id: "all",
      label: "全部档案",
      fullPath: "",
      count: activeUserItems.value.length,
    },
    ...activeProfiles.map((p) => ({
      id: p.id,
      label: p.label,
      fullPath: p.rootDir,
      count: visibleCountByProfile.get(p.id) ?? 0,
    })),
  ];
});

watch(profileGroups, (groups) => {
  if (selectedProfile.value === "all") return;
  if (!groups.some((g) => g.id === selectedProfile.value)) {
    selectedProfile.value = "all";
  }
});

const workspaceGroups = computed<WorkspaceRailGroup[]>(() => {
  if (!activePlugin.value?.capabilities.supportsWorkspaceCwd) return [];
  const map = new Map<string, { rawPath: string; count: number; latestAt: string }>();
  let noCwdCount = 0;
  for (const item of activeUserItems.value) {
    const key = normalizeWorkspaceKey(item);
    if (!key) {
      noCwdCount += 1;
      continue;
    }
    const ts = item.endedAt || item.updatedAt || "";
    const existing = map.get(key);
    if (existing) {
      existing.count += 1;
      if (ts > existing.latestAt) existing.latestAt = ts;
    } else {
      map.set(key, { rawPath: item.cwd!.trim().replace(/[\\/]+$/, ""), count: 1, latestAt: ts });
    }
  }
  if (map.size === 0 && noCwdCount === 0) return [];
  if (map.size + (noCwdCount > 0 ? 1 : 0) < 2) return [];

  const entries = Array.from(map.entries()).map(([key, val]) => {
    const segs = extractPathSegments(val.rawPath);
    const base = segs[segs.length - 1] || val.rawPath;
    const parent = segs.length >= 2 ? `${segs[segs.length - 2]}/${base}` : base;
    return { key, base, parent, ...val };
  });

  const baseFreq = new Map<string, number>();
  for (const e of entries) {
    const lowerBase = e.base.toLowerCase();
    baseFreq.set(lowerBase, (baseFreq.get(lowerBase) ?? 0) + 1);
  }

  entries.sort((a, b) => b.count - a.count || b.latestAt.localeCompare(a.latestAt));

  const groups: WorkspaceRailGroup[] = [
    {
      id: "all",
      label: "全部工作区",
      fullPath: "",
      count: activeUserItems.value.length,
    },
    ...entries.map((e) => {
      const alias = bucket.value.workspaceAliases[e.key] || "";
      const fallback = (baseFreq.get(e.base.toLowerCase()) ?? 0) > 1 ? e.parent : e.base;
      return { id: e.key, label: alias || fallback, fullPath: e.rawPath, count: e.count, hasAlias: Boolean(alias) };
    }),
  ];

  if (noCwdCount > 0) {
    groups.push({
      id: "__none__",
      label: "临时对话",
      fullPath: "无工程隔离会话",
      count: noCwdCount,
    });
  }
  return groups;
});

watch(workspaceGroups, (groups) => {
  if (selectedWorkspace.value === "all") return;
  if (!groups.some((g) => g.id === selectedWorkspace.value)) {
    selectedWorkspace.value = "all";
  }
});

watch(workspaceGroups, (groups) => {
  if (selectedWorkspace.value === "all") return;
  if (!groups.some((g) => g.id === selectedWorkspace.value)) {
    selectedProfile.value = "all";
    selectedWorkspace.value = "all";
  }
});

const allTags = computed(() => {
  const set = new Set<string>();
  for (const item of bucket.value.items) for (const tag of item.meta.tags) if (tag) set.add(tag);
  return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
});
const parsedQuickDeepLink = computed(() =>
  activePlugin.value?.capabilities.supportsDeepLink ? detectPluginDeepLink(quickQuery.value, [activePlugin.value]) : null,
);

const filteredItems = computed(() => {
  const q = quickQuery.value.trim().toLowerCase();
  const excludeCli = Boolean(activePlugin.value?.capabilities.supportsCliScope) && !includeCli.value;
  const profFilter = selectedProfile.value;
  const wsFilter = selectedWorkspace.value;
  const list = bucket.value.items.filter((item) => {
    if (excludeCli && item.clientChannel === "cli") return false;
    if (profFilter !== "all") {
      const pid = item.storageProfileId || "primary";
      if (pid !== profFilter) return false;
    }
    if (wsFilter !== "all" && activePlugin.value?.capabilities.supportsWorkspaceCwd) {
      const key = normalizeWorkspaceKey(item);
      if (wsFilter === "__none__") {
        if (key) return false;
      } else if (key !== wsFilter) {
        return false;
      }
    }
    const kind = item.threadKind || "user";
    if (filterMode.value === "archived") { if (!item.archived || kind !== "user") return false; }
    else if (filterMode.value === "internal") { if (kind === "user") return false; }
    else if (filterMode.value === "all") { if (item.archived || kind !== "user") return false; }
    else {
      if (kind !== "user") return false;
      if (filterMode.value === "starred" && !item.meta.starred) return false;
      if (filterMode.value === "thought" && item.stats.thoughtCount === 0) return false;
      if (filterMode.value === "grounding" && item.stats.groundingCount === 0) return false;
      if (filterMode.value === "attachment" && item.stats.attachmentCount === 0) return false;
      if (filterMode.value === "noted" && !item.meta.note.trim()) return false;
      if (filterMode.value.startsWith("tag:") && !item.meta.tags.includes(filterMode.value.slice(4))) return false;
    }
    if (q) {
      const alias = sources.getWorkspaceAlias(activeSourceId.value, item.cwd);
      const hay = `${item.id} ${item.sourceUri || ""} ${item.title} ${item.filename} ${item.cwd || ""} ${alias} ${item.gitBranch || ""} ${item.preview} ${item.meta.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  const sorted = [...list];
  const dir = sortOrder.value === "asc" ? 1 : -1;
  if (sortMode.value === "tokens") sorted.sort((a, b) => (a.stats.totalTokens - b.stats.totalTokens) * dir);
  else if (sortMode.value === "turns") sorted.sort((a, b) => (a.stats.turnCount - b.stats.turnCount) * dir);
  else if (sortMode.value === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-CN") * dir);
  else if (sortMode.value === "cwd") sorted.sort((a, b) => (a.cwd || "zzz").localeCompare(b.cwd || "zzz", "zh-CN") * dir);
  else sorted.sort((a, b) => (a.endedAt || a.updatedAt).localeCompare(b.endedAt || b.updatedAt) * dir);
  return sorted;
});

const displayedItems = computed(() =>
  displayLimit.value === "all" ? filteredItems.value : filteredItems.value.slice(0, Number(displayLimit.value)),
);
const visibleCards = computed(() => displayedItems.value.slice(0, renderedCount.value));

function openWorkspaceRename(group: WorkspaceRailGroup) {
  if (!group.fullPath || group.id === "all" || group.id === "__none__") return;
  const alias = bucket.value.workspaceAliases[group.id] || "";
  renameState.value = { open: true, kind: "workspace", id: "", cwd: group.fullPath, initialValue: alias, saving: false, error: "" };
}

function openConversationRename(item: ConversationSummary) {
  renameState.value = { open: true, kind: "conversation", id: item.id, cwd: "", initialValue: item.title, saving: false, error: "" };
}

async function submitRename(nextValue: string) {
  if (renameState.value.saving || !activeSourceId.value) return;
  renameState.value.saving = true;
  renameState.value.error = "";
  try {
    if (renameState.value.kind === "conversation") {
      await sources.renameConversation(activeSourceId.value, renameState.value.id, nextValue);
    } else {
      await sources.renameWorkspace(activeSourceId.value, renameState.value.cwd, nextValue);
    }
    renameState.value.open = false;
  } catch (err) {
    renameState.value.error = err instanceof Error ? err.message : "保存失败";
  } finally {
    renameState.value.saving = false;
  }
}

function scheduleCardBatch() {
  cancelCardBatchRaf();
  if (!isPageActive.value) return;
  const total = displayedItems.value.length;
  if (renderedCount.value >= total) return;
  if (typeof requestAnimationFrame !== "function") { renderedCount.value = total; return; }
  cardBatchRafId = requestAnimationFrame(() => {
    cardBatchRafId = null;
    if (!isPageActive.value) return;
    const nextTotal = displayedItems.value.length;
    if (renderedCount.value < nextTotal) {
      renderedCount.value = Math.min(nextTotal, renderedCount.value + CARD_BATCH_STEP);
      if (renderedCount.value < nextTotal) scheduleCardBatch();
    }
  });
}

watch(() => [selectedProfile.value, selectedWorkspace.value, filterMode.value, sortMode.value, sortOrder.value, quickQuery.value, includeCli.value, displayLimit.value], () => {
  renderedCount.value = INITIAL_CARD_BATCH;
  scheduleCardBatch();
});

watch(() => displayedItems.value.length, (total) => {
  if (!isPageActive.value) return;
  if (total <= INITIAL_CARD_BATCH) { cancelCardBatchRaf(); renderedCount.value = INITIAL_CARD_BATCH; return; }
  if (renderedCount.value > total) renderedCount.value = total;
  if (renderedCount.value < total) scheduleCardBatch();
});

const limitOptions = computed<SelectMenuOption[]>(() => [
  { value: "all", label: "显示全部" },
  { value: "10", label: "前 10 条" },
  { value: "5", label: "前 5 条" },
]);

const sortOptions = computed<SelectMenuOption[]>(() => {
  const opts: SelectMenuOption[] = [
    { value: "recent", label: "按时间排序" },
    { value: "tokens", label: "按 Token 排序" },
    { value: "turns", label: "按轮次排序" },
    { value: "title", label: "按标题排序" },
  ];
  if (activePlugin.value?.capabilities.supportsWorkspaceCwd) opts.push({ value: "cwd", label: "按目录排序" });
  return opts;
});

const sortOrderOptions = computed<SelectMenuOption[]>(() => {
  if (sortMode.value === "recent") {
    return [
      { value: "desc", label: "由新到旧" },
      { value: "asc", label: "由旧到新" },
    ];
  }
  if (sortMode.value === "tokens" || sortMode.value === "turns") {
    return [
      { value: "desc", label: "由多到少" },
      { value: "asc", label: "由少到多" },
    ];
  }
  return [
    { value: "asc", label: "正序排列" },
    { value: "desc", label: "倒序排列" },
  ];
});

function openDirDialog() {
  dirInput.value = bucket.value.archiveDir || activePlugin.value?.rootDir || "";
  dirError.value = "";
  dirDialogOpen.value = true;
}

function toggleAnalyticsDrawer() {
  analyticsOpen.value = !analyticsOpen.value;
}

function syncHeaderState() {
  if (!isPageActive.value || !activePlugin.value) {
    headerCtx.resetOverviewHeader();
    return;
  }
  headerCtx.setOverviewHeader({
    activeCount: activeTotals.value.conversations,
    totalTurns: activeTotals.value.turns,
    totalTokens: activeTotals.value.tokens,
    archiveDir: bucket.value.archiveDir || "",
    rootDir: activePlugin.value.rootDir || "",
    hasAnalytics: activeUserItems.value.length > 0,
    analyticsOpen: analyticsOpen.value,
    refreshing: bucket.value.loadingList,
    onToggleAnalytics: toggleAnalyticsDrawer,
    onOpenDir: openDirDialog,
  });
}

watch(
  () => [
    activePlugin.value?.id,
    activePlugin.value?.rootDir,
    bucket.value.archiveDir,
    bucket.value.loadingList,
    activeTotals.value.conversations,
    activeTotals.value.turns,
    activeTotals.value.tokens,
    analyticsOpen.value,
  ],
  () => {
    if (isPageActive.value) syncHeaderState();
  },
  { immediate: true },
);

async function chooseOverviewDir() {
  const picker = window.archiveDesktop?.pickDirectory;
  const picked = picker && (await picker(dirInput.value));
  if (picked) dirInput.value = picked;
}

async function submitArchiveDir() {
  if (!activeSourceId.value) return;
  if (!dirInput.value.trim()) { dirError.value = "请输入文件夹路径"; return; }
  dirSaving.value = true;
  dirError.value = "";
  try {
    await sources.configurePlugin(activeSourceId.value, { rootDir: dirInput.value });
    selectedProfile.value = "all";
    selectedWorkspace.value = "all";
    filterMode.value = "all";
    dirDialogOpen.value = false;
  } catch (err) {
    dirError.value = err instanceof Error ? err.message : "切换目录失败";
  } finally { dirSaving.value = false; }
}

async function handleImportFiles(files: FileList) {
  if (!activeSourceId.value) return;
  const count = await sources.importLocalFiles(activeSourceId.value, files);
  importNotice.value = count > 0 ? `已临时载入 ${count} 个本地对话文件` : "未识别到有效的导出 JSON 文件";
  setTimeout(() => { importNotice.value = ""; }, 4000);
}

async function openByDeepLink(rawValue: string) {
  if (!activeSourceId.value) return;
  const raw = rawValue.trim();
  if (!raw) { linkError.value = "请输入深度链接或对话 ID"; return; }
  linkResolving.value = true;
  linkError.value = "";
  try {
    const res = await resolveSourceDeepLink(activeSourceId.value, raw);
    if (!res.id || !res.exists) { linkError.value = res.id ? `未在当前目录找到记录 ${res.id}` : "未识别出有效的深度链接或 ID"; return; }
    linkDialogOpen.value = false;
    void router.push(`/read/${activeSourceId.value}/${res.id}`);
  } catch (err) {
    linkError.value = err instanceof Error ? err.message : "解析链接失败";
  } finally { linkResolving.value = false; }
}

function progressEntry(item: ConversationSummary) {
  const entry = getReadingProgressForSource(item.source, item.id, readingProgress.value);
  return entry && entry.turnNumber > 2 ? entry : null;
}

function onConversationCreated(payload: { sourceId: string; conversationId?: string; openAfter: boolean }) {
  createDialogOpen.value = false;
  if (payload.openAfter && payload.conversationId) {
    void router.push({
      path: `/read/${encodeURIComponent(payload.sourceId)}/${encodeURIComponent(payload.conversationId)}`,
      query: { creating: "1" },
    });
  }
}
</script>

<template>
  <UiEmptyState
    v-if="!sources.state.statusLoaded && sources.state.loadingStatus"
    variant="loading"
    text="正在初始化数据源插件..."
  />

  <UiCard
    v-else-if="sources.enabledPlugins.value.length === 0"
    shape="xl"
    style="max-width: 640px; margin: 40px auto; text-align: center; align-items: center"
  >
    <span class="brand-badge" style="width: 48px; height: 48px"><UiIcon name="puzzle" :size="24" /></span>
    <h1 style="margin: 0; font-size: 22px">当前未启用任何数据源插件</h1>
    <p style="font-size: 14px; color: var(--m3-on-surface-variant)">请在「插件中心」导入或启用需要读取的本地对话来源。</p>
    <UiButton variant="filled" size="md" @click="openPluginsDialog">
      <UiIcon name="puzzle" :size="18" />
      管理数据源插件
    </UiButton>
  </UiCard>

  <div
    v-else-if="activePlugin"
    class="overview-page-stack"
    @wheel="onOverviewBlankWheel"
  >
    <div
      class="overview-workspace-shell"
      :class="`overview-shell--${workbench.resolveWorkbench(activePlugin).shellPreset}`"
    >
      <OverviewFilterRail
        class="overview-local-rail"
        :plugin="activePlugin"
        :profile-groups="profileGroups"
        :selected-profile="selectedProfile"
        :workspace-groups="workspaceGroups"
        :selected-workspace="selectedWorkspace"
        :filter-mode="filterMode"
        :active-count="activeTotals.conversations"
        :starred-count="starredCount"
        :thought-count="thoughtCount"
        :grounding-count="groundingCount"
        :attachment-count="attachmentCount"
        :noted-count="notedCount"
        :archived-count="bucket.counts.archived"
        :internal-count="bucket.counts.internal"
        :has-any-thoughts="hasAnyThoughts"
        :has-any-grounding="hasAnyGrounding"
        :has-any-attachments="hasAnyAttachments"
        :has-any-notes="hasAnyNotes"
        :all-tags="allTags"
        :include-cli="includeCli"
        :cli-count="cliCount"
        :refreshing="bucket.loadingList"
        @update:selected-profile="selectedProfile = $event"
        @update:selected-workspace="selectedWorkspace = $event"
        @update:filter-mode="filterMode = $event as FilterMode"
        @update:include-cli="setIncludeCli"
        @open-create="createDialogOpen = true"
        @open-dir="openDirDialog"
        @open-link="linkInput = ''; linkError = ''; linkDialogOpen = true"
        @refresh="sources.loadList(activeSourceId, true)"
        @import-files="handleImportFiles"
        @rename-workspace="openWorkspaceRename"
      />

      <section class="overview-main-column">
        <div class="overview-toolbar-pinned">
          <UiAlert v-if="importNotice" tone="info" style="margin-bottom: 10px">
            {{ importNotice }}
          </UiAlert>

          <OverviewFilterToolbar
            :plugin="activePlugin"
            :profile-groups="profileGroups"
            :selected-profile="selectedProfile"
            :workspace-groups="workspaceGroups"
            :selected-workspace="selectedWorkspace"
            :filter-mode="filterMode"
            :active-count="activeTotals.conversations"
            :archived-count="bucket.counts.archived"
            :internal-count="bucket.counts.internal"
            :has-any-thoughts="hasAnyThoughts"
            :has-any-grounding="hasAnyGrounding"
            :has-any-attachments="hasAnyAttachments"
            :has-any-notes="hasAnyNotes"
            :all-tags="allTags"
            :include-cli="includeCli"
            :cli-count="cliCount"
            :quick-query="quickQuery"
            :sort-mode="sortMode"
            :sort-options="sortOptions"
            :sort-order="sortOrder"
            :sort-order-options="sortOrderOptions"
            :display-limit="displayLimit"
            :limit-options="limitOptions"
            :refreshing="bucket.loadingList"
            @update:selected-profile="selectedProfile = $event"
            @update:selected-workspace="selectedWorkspace = $event"
            @update:filter-mode="filterMode = $event as FilterMode"
            @update:include-cli="setIncludeCli"
            @update:quick-query="quickQuery = $event"
            @update:sort-mode="setSortMode($event as SortMode)"
            @update:sort-order="sortOrder = $event as SortOrder"
            @update:display-limit="displayLimit = $event as DisplayLimit"
            @quick-enter="parsedQuickDeepLink && void openByDeepLink(quickQuery)"
            @open-create="createDialogOpen = true"
            @open-dir="openDirDialog"
            @open-link="linkInput = ''; linkError = ''; linkDialogOpen = true"
            @refresh="sources.loadList(activeSourceId, true)"
            @import-files="handleImportFiles"
          />

          <UiAlert v-if="parsedQuickDeepLink" tone="info" style="margin-bottom: 10px">
            <span>检测到对话 ID：<code>{{ parsedQuickDeepLink.extractedId }}</code></span>
            <template #action>
              <UiButton variant="filled" size="sm" @click="openByDeepLink(quickQuery)">直达打开阅读页</UiButton>
            </template>
          </UiAlert>
        </div>

        <div ref="cardsScrollerRef" class="overview-cards-scroller">
          <div
            v-if="activeUserItems.length > 0"
            class="md3e-collapse"
            :class="{ 'is-open': analyticsOpen }"
          >
            <div class="md3e-collapse-inner">
              <div class="overview-analytics-drawer">
                <MetricBentoGrid :plugin="activePlugin" :bucket="bucket" :active-items="activeUserItems" />
                <ConversationBreakdownCard :plugin="activePlugin" :items="activeUserItems" />
              </div>
            </div>
          </div>

          <UiAlert v-if="bucket.listError" tone="error">
            <span>{{ bucket.listError }}</span>
            <template #action>
              <UiButton variant="text" tone="primary" size="sm" @click="sources.loadList(activePlugin.id, true)">重试</UiButton>
            </template>
          </UiAlert>

          <UiEmptyState
            v-else-if="bucket.loadingList && bucket.items.length === 0"
            variant="loading"
            :text="`正在解析本地 ${activePlugin.name} 对话记录...`"
          />

          <UiAlert v-else-if="!bucket.dirExists && bucket.items.length === 0" tone="info">
            <span>
              <template v-if="bucket.archiveDir">
                当前数据源目录不存在（<code>{{ bucket.archiveDir }}</code>），可点击「切换目录」或打开右上角插件管理调整。
              </template>
              <template v-else>
                当前数据源尚未指定本地会话文件夹，可点击「切换目录」或在插件管理中配置路径。
              </template>
            </span>
            <template #action>
              <UiButton variant="tonal" size="sm" @click="openDirDialog">切换目录</UiButton>
            </template>
          </UiAlert>

          <UiEmptyState v-else-if="displayedItems.length === 0" text="没有符合当前筛选条件的记录。" />

          <div v-else class="conversation-grid">
            <OverviewConversationCard
              v-for="item in visibleCards"
              :key="item.id"
              :item="item"
              :progress="progressEntry(item)"
              :workspace-alias="sources.getWorkspaceAlias(activeSourceId, item.cwd)"
              :can-rename-conversation="Boolean(activePlugin.capabilities.supportsConversationRename) && !sources.isLocalOverlay(activeSourceId, item.id)"
              @toggle-star="(s, i) => void sources.toggleStar(s, i)"
              @rename-conversation="openConversationRename"
            />
          </div>
        </div>
      </section>
    </div>

    <OverviewQuickDialogs
      :plugin="activePlugin"
      :dir-dialog-open="dirDialogOpen"
      :dir-input="dirInput"
      :dir-error="dirError"
      :dir-saving="dirSaving"
      :can-pick-directory="canPickDirectory"
      :link-dialog-open="linkDialogOpen"
      :link-input="linkInput"
      :link-error="linkError"
      :link-resolving="linkResolving"
      @update:dir-dialog-open="dirDialogOpen = $event"
      @update:dir-input="dirInput = $event"
      @choose-dir="chooseOverviewDir"
      @submit-dir="submitArchiveDir"
      @update:link-dialog-open="linkDialogOpen = $event"
      @update:link-input="linkInput = $event"
      @submit-link="openByDeepLink(linkInput)"
    />

    <CreateConversationDialog
      :open="createDialogOpen"
      mode="direct"
      :initial-source-id="activeSourceId"
      :initial-storage-profile-id="selectedProfile !== 'all' ? selectedProfile : ''"
      :initial-workspace-mode="selectedWorkspace === '__none__' ? 'scratch' : undefined"
      :initial-cwd="selectedWorkspace !== 'all' && selectedWorkspace !== '__none__' ? (workspaceGroups.find((g) => g.id === selectedWorkspace)?.fullPath || '') : ''"
      @close="createDialogOpen = false"
      @created="onConversationCreated"
    />
    <RenameDialog
      :open="renameState.open"
      :title="renameState.kind === 'conversation' ? '重命名对话' : '设置项目显示名称'"
      :description="renameState.kind === 'workspace' ? '仅修改应用内显示名称，不改动本地磁盘文件夹。' : ''"
      :placeholder="renameState.kind === 'conversation' ? '输入新的对话标题' : '留空将恢复默认目录名'"
      :initial-value="renameState.initialValue"
      :allow-empty="renameState.kind === 'workspace'"
      :reset-label="renameState.kind === 'workspace' ? '恢复默认目录名' : ''"
      :saving="renameState.saving"
      :error="renameState.error"
      @close="renameState.open = false"
      @submit="submitRename"
    />
  </div>
</template>
