<script setup lang="ts">
import {
  computed,
  inject,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from "vue";
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from "vue-router";
import { detectPluginDeepLink } from "../../shared/text-utils";
import type { ConversationSummary } from "../../shared/types";
import AppDialog from "../components/AppDialog.vue";
import AppIcon from "../components/AppIcon.vue";
import AppSelectMenu, { type SelectMenuOption } from "../components/AppSelectMenu.vue";
import ArchiveHeroCard from "../components/overview/ArchiveHeroCard.vue";
import ConversationBreakdownCard from "../components/overview/ConversationBreakdownCard.vue";
import MetricBentoGrid from "../components/overview/MetricBentoGrid.vue";
import { resolveSourceDeepLink } from "../lib/api";
import { formatDateRange } from "../lib/format";
import {
  getAllReadingProgress,
  getReadingProgressForSource,
} from "../lib/progress";
import { getAppScrollTop, scrollAppTo } from "../lib/scroll-viewport";
import { useSourcesStore } from "../stores/sources";

defineOptions({
  name: "SourceOverviewPage",
});

const INITIAL_CARD_BATCH = 24;
const CARD_BATCH_STEP = 36;

type FilterMode =
  | "all"
  | "starred"
  | "thought"
  | "grounding"
  | "attachment"
  | "noted"
  | "archived"
  | "internal"
  | `tag:${string}`;
type SortMode = "recent" | "tokens" | "turns" | "title" | "cwd";
type DisplayLimit = "5" | "10" | "all";

const DISPLAY_LIMIT_STORAGE_KEY = "chat-roamer.overviewLimit";

function loadInitialDisplayLimit(): DisplayLimit {
  try {
    const raw = localStorage.getItem(DISPLAY_LIMIT_STORAGE_KEY);
    if (raw === "5" || raw === "10" || raw === "all") return raw;
  } catch {
    // ignore storage access issues
  }
  return "all";
}

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();

const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

const filterMode = ref<FilterMode>("all");
const sortMode = ref<SortMode>("recent");
const displayLimit = ref<DisplayLimit>(loadInitialDisplayLimit());
const readingProgress = ref(getAllReadingProgress());
const quickQuery = ref("");
const importNotice = ref("");

watch(displayLimit, (next) => {
  try {
    localStorage.setItem(DISPLAY_LIMIT_STORAGE_KEY, next);
  } catch {
    // ignore storage access issues
  }
});

const dirDialogOpen = ref(false);
const dirInput = ref("");
const dirError = ref("");
const dirSaving = ref(false);

const linkDialogOpen = ref(false);
const linkInput = ref("");
const linkError = ref("");
const linkResolving = ref(false);

const isPageActive = ref(true);
const lastActiveSourceId = ref("");

const activeSourceId = computed(() => {
  if (!isPageActive.value && lastActiveSourceId.value) {
    return lastActiveSourceId.value;
  }
  const param =
    typeof route.params.sourceId === "string" ? route.params.sourceId : "";
  if (param) return param;
  return sources.enabledPlugins.value[0]?.id ?? "";
});

const activePlugin = computed(() =>
  activeSourceId.value ? sources.getPlugin(activeSourceId.value) : undefined,
);

const bucket = computed(() => sources.getBucket(activeSourceId.value || ""));

async function ensureActiveSourceLoaded() {
  await sources.loadStatus();
  if (!isPageActive.value) return;
  const requested =
    typeof route.params.sourceId === "string" ? route.params.sourceId : "";
  if (requested) {
    const p = sources.getPlugin(requested);
    if (!p || !p.enabled) {
      const fallback = sources.enabledPlugins.value[0];
      if (fallback) {
        void router.replace(`/source/${fallback.id}`);
      } else {
        void router.replace("/");
      }
      return;
    }
  }
  if (activeSourceId.value && activePlugin.value?.enabled) {
    document.title = `${activePlugin.value.title} 会话漫游机`;
    readingProgress.value = getAllReadingProgress();
    await sources.loadList(activeSourceId.value);
  } else {
    document.title = "会话漫游机";
  }
}

function loadCliScopePreference(sourceId: string): boolean {
  try {
    const raw = localStorage.getItem(`chat-roamer.includeCli.${sourceId}`);
    if (raw === "0") return false;
    if (raw === "1") return true;
  } catch {
    // ignore
  }
  return true;
}

function saveCliScopePreference(sourceId: string, checked: boolean): void {
  try {
    localStorage.setItem(`chat-roamer.includeCli.${sourceId}`, checked ? "1" : "0");
  } catch {
    // ignore
  }
}

const includeCli = ref(loadCliScopePreference(activeSourceId.value || ""));

function setIncludeCli(next: boolean): void {
  includeCli.value = next;
  if (activeSourceId.value) {
    saveCliScopePreference(activeSourceId.value, next);
  }
}

const cliCount = computed(
  () =>
    bucket.value.items.filter(
      (it) =>
        (!it.threadKind || it.threadKind === "user") &&
        it.clientChannel === "cli",
    ).length,
);

let savedScrollTop = 0;
let savedScrollSourceId = "";
const renderedCount = ref(INITIAL_CARD_BATCH);
let cardBatchRafId: number | null = null;

function cancelCardBatchRaf() {
  if (cardBatchRafId !== null && typeof cancelAnimationFrame === "function") {
    cancelAnimationFrame(cardBatchRafId);
    cardBatchRafId = null;
  }
}

onBeforeRouteLeave(() => {
  savedScrollTop = getAppScrollTop();
  savedScrollSourceId = activeSourceId.value;
});

let skipFirstActivatedLoad = false;

onMounted(() => {
  isPageActive.value = true;
  lastActiveSourceId.value = activeSourceId.value;
  includeCli.value = loadCliScopePreference(activeSourceId.value || "");
  skipFirstActivatedLoad = true;
  void ensureActiveSourceLoaded();
  scheduleCardBatch();
});

onDeactivated(() => {
  isPageActive.value = false;
  skipFirstActivatedLoad = false;
  cancelCardBatchRaf();
});

onBeforeUnmount(() => {
  cancelCardBatchRaf();
});

onActivated(() => {
  isPageActive.value = true;
  if (skipFirstActivatedLoad) {
    skipFirstActivatedLoad = false;
    return;
  }
  readingProgress.value = getAllReadingProgress();
  const currentSource = activeSourceId.value;
  if (
    currentSource &&
    lastActiveSourceId.value &&
    currentSource !== lastActiveSourceId.value
  ) {
    lastActiveSourceId.value = currentSource;
    savedScrollTop = 0;
    savedScrollSourceId = currentSource;
    filterMode.value = "all";
    sortMode.value = "recent";
    quickQuery.value = "";
    renderedCount.value = INITIAL_CARD_BATCH;
    includeCli.value = loadCliScopePreference(currentSource);
    scrollAppTo({ top: 0, behavior: "auto" });
    void ensureActiveSourceLoaded();
    scheduleCardBatch();
    return;
  }
  if (currentSource) {
    lastActiveSourceId.value = currentSource;
  }
  void ensureActiveSourceLoaded();
  if (renderedCount.value < displayedItems.value.length) {
    scheduleCardBatch();
  }
  if (savedScrollSourceId === currentSource && savedScrollTop > 0) {
    const targetTop = savedScrollTop;
    scrollAppTo({ top: targetTop, behavior: "auto" });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (isPageActive.value) {
          scrollAppTo({ top: targetTop, behavior: "auto" });
        }
      });
    }
  }
});

watch(
  () =>
    [
      activeSourceId.value,
      sources.enabledPlugins.value.map((p) => p.id).join(","),
    ] as const,
  ([nextSource]) => {
    if (!isPageActive.value) return;
    const switchedSource =
      Boolean(lastActiveSourceId.value) &&
      Boolean(nextSource) &&
      nextSource !== lastActiveSourceId.value;
    if (nextSource) {
      lastActiveSourceId.value = nextSource;
    }
    if (switchedSource) {
      savedScrollTop = 0;
      savedScrollSourceId = nextSource;
      filterMode.value = "all";
      sortMode.value = "recent";
      quickQuery.value = "";
      renderedCount.value = INITIAL_CARD_BATCH;
      scrollAppTo({ top: 0, behavior: "auto" });
    }
    includeCli.value = loadCliScopePreference(nextSource || "");
    void ensureActiveSourceLoaded();
    scheduleCardBatch();
  },
);

const activeUserItems = computed(() =>
  bucket.value.items.filter((it) => {
    if (it.archived || (it.threadKind && it.threadKind !== "user")) {
      return false;
    }
    if (
      activePlugin.value?.capabilities.supportsCliScope &&
      !includeCli.value &&
      it.clientChannel === "cli"
    ) {
      return false;
    }
    return true;
  }),
);

const hasAnyThoughts = computed(() =>
  activeUserItems.value.some((it) => it.stats.thoughtCount > 0),
);
const hasAnyGrounding = computed(
  () =>
    Boolean(activePlugin.value?.capabilities.supportsGrounding) &&
    activeUserItems.value.some((it) => it.stats.groundingCount > 0),
);
const hasAnyAttachments = computed(() =>
  activeUserItems.value.some((it) => it.stats.attachmentCount > 0),
);
const hasAnyNotes = computed(() =>
  bucket.value.items.some((it) => Boolean(it.meta.note.trim())),
);

const allTags = computed(() => {
  const set = new Set<string>();
  for (const item of bucket.value.items) {
    for (const tag of item.meta.tags) {
      if (tag) set.add(tag);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, "zh-CN"));
});

const parsedQuickDeepLink = computed(() => {
  if (!activePlugin.value?.capabilities.supportsDeepLink) return null;
  return detectPluginDeepLink(quickQuery.value, [activePlugin.value]);
});

const filteredItems = computed(() => {
  const q = quickQuery.value.trim().toLowerCase();
  const excludeCli =
    Boolean(activePlugin.value?.capabilities.supportsCliScope) &&
    !includeCli.value;
  const list = bucket.value.items.filter((item) => {
    if (excludeCli && item.clientChannel === "cli") {
      return false;
    }
    const kind = item.threadKind || "user";

    if (filterMode.value === "archived") {
      if (!item.archived || kind !== "user") return false;
    } else if (filterMode.value === "internal") {
      if (kind === "user") return false;
    } else if (filterMode.value === "all") {
      if (item.archived || kind !== "user") return false;
    } else {
      if (kind !== "user") return false;
      if (filterMode.value === "starred" && !item.meta.starred) return false;
      if (filterMode.value === "thought" && item.stats.thoughtCount === 0)
        return false;
      if (filterMode.value === "grounding" && item.stats.groundingCount === 0)
        return false;
      if (filterMode.value === "attachment" && item.stats.attachmentCount === 0)
        return false;
      if (filterMode.value === "noted" && !item.meta.note.trim()) return false;
      if (filterMode.value.startsWith("tag:")) {
        const targetTag = filterMode.value.slice(4);
        if (!item.meta.tags.includes(targetTag)) return false;
      }
    }

    if (q) {
      const hay = `${item.id} ${item.sourceUri || ""} ${item.title} ${item.filename} ${item.cwd || ""} ${item.gitBranch || ""} ${item.preview} ${item.meta.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...list];
  if (sortMode.value === "tokens") {
    sorted.sort((a, b) => b.stats.totalTokens - a.stats.totalTokens);
  } else if (sortMode.value === "turns") {
    sorted.sort((a, b) => b.stats.turnCount - a.stats.turnCount);
  } else if (sortMode.value === "title") {
    sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
  } else if (sortMode.value === "cwd") {
    sorted.sort((a, b) =>
      (a.cwd || "zzz").localeCompare(b.cwd || "zzz", "zh-CN"),
    );
  } else {
    sorted.sort((a, b) => {
      if (a.meta.starred !== b.meta.starred) return a.meta.starred ? -1 : 1;
      const ta = a.endedAt || a.updatedAt;
      const tb = b.endedAt || b.updatedAt;
      return tb.localeCompare(ta);
    });
  }
  return sorted;
});

const displayedItems = computed(() => {
  if (displayLimit.value === "all") return filteredItems.value;
  const count = Number(displayLimit.value);
  return filteredItems.value.slice(0, count);
});

const visibleCards = computed(() =>
  displayedItems.value.slice(0, renderedCount.value),
);

function scheduleCardBatch() {
  cancelCardBatchRaf();
  if (!isPageActive.value) return;
  const total = displayedItems.value.length;
  if (renderedCount.value >= total) return;
  if (typeof requestAnimationFrame !== "function") {
    renderedCount.value = total;
    return;
  }
  cardBatchRafId = requestAnimationFrame(() => {
    cardBatchRafId = null;
    if (!isPageActive.value) return;
    const nextTotal = displayedItems.value.length;
    if (renderedCount.value < nextTotal) {
      renderedCount.value = Math.min(
        nextTotal,
        renderedCount.value + CARD_BATCH_STEP,
      );
      if (renderedCount.value < nextTotal) {
        scheduleCardBatch();
      }
    }
  });
}

watch(
  () => [
    filterMode.value,
    sortMode.value,
    quickQuery.value,
    includeCli.value,
    displayLimit.value,
  ],
  () => {
    renderedCount.value = INITIAL_CARD_BATCH;
    scheduleCardBatch();
  },
);

watch(
  () => displayedItems.value.length,
  (total) => {
    if (!isPageActive.value) return;
    if (total <= INITIAL_CARD_BATCH) {
      cancelCardBatchRaf();
      renderedCount.value = INITIAL_CARD_BATCH;
      return;
    }
    if (renderedCount.value > total) {
      renderedCount.value = total;
    }
    if (renderedCount.value < total) {
      scheduleCardBatch();
    }
  },
);

const limitOptions = computed<SelectMenuOption[]>(() => [
  { value: "all", label: `全部 (${filteredItems.value.length})` },
  { value: "10", label: "最近 10 条" },
  { value: "5", label: "最近 5 条" },
]);

const sortOptions = computed<SelectMenuOption[]>(() => {
  const opts: SelectMenuOption[] = [
    { value: "recent", label: "按收藏与时间" },
    { value: "tokens", label: "按 Token 最多" },
    { value: "turns", label: "按轮次最多" },
    { value: "title", label: "按标题拼音" },
  ];
  if (activePlugin.value?.capabilities.supportsWorkspaceCwd) {
    opts.push({ value: "cwd", label: "按工作目录" });
  }
  return opts;
});

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}

function formatCwdShort(cwd?: string): string {
  if (!cwd) return "";
  return cwd.length <= 56 ? cwd : `…${cwd.slice(-54)}`;
}

function tokenSplitWidths(item: ConversationSummary) {
  const total = Math.max(1, item.stats.totalTokens);
  return {
    userPct: (item.stats.userTokens / total) * 100,
    modelPct: (item.stats.modelTokens / total) * 100,
    thoughtPct: (item.stats.thoughtTokens / total) * 100,
  };
}

function hasSplitTokens(item: ConversationSummary): boolean {
  return (
    item.stats.tokenBreakdownAvailable !== false &&
    (item.stats.userTokens > 0 || item.stats.thoughtTokens > 0)
  );
}

function toggleScopeMode(mode: "archived" | "internal") {
  filterMode.value = filterMode.value === mode ? "all" : mode;
}

function openDirDialog() {
  dirInput.value = bucket.value.archiveDir || activePlugin.value?.rootDir || "";
  dirError.value = "";
  dirDialogOpen.value = true;
}

const canPickDirectory = Boolean(window.archiveDesktop?.isDesktop);

async function chooseOverviewDir() {
  const picker = window.archiveDesktop?.pickDirectory;
  if (!picker) return;
  const picked = await picker(dirInput.value);
  if (picked) {
    dirInput.value = picked;
  }
}

async function submitArchiveDir() {
  if (!activeSourceId.value) return;
  if (!dirInput.value.trim()) {
    dirError.value = "请输入文件夹路径";
    return;
  }
  dirSaving.value = true;
  dirError.value = "";
  try {
    await sources.configurePlugin(activeSourceId.value, {
      rootDir: dirInput.value,
    });
    filterMode.value = "all";
    dirDialogOpen.value = false;
  } catch (err) {
    dirError.value = err instanceof Error ? err.message : "切换目录失败";
  } finally {
    dirSaving.value = false;
  }
}

async function handleImportFiles(files: FileList) {
  if (!activeSourceId.value) return;
  const count = await sources.importLocalFiles(activeSourceId.value, files);
  importNotice.value =
    count > 0
      ? `已临时载入 ${count} 个本地对话文件`
      : "未识别到有效的导出 JSON 文件";
  setTimeout(() => {
    importNotice.value = "";
  }, 4000);
}

function openLinkDialog() {
  linkInput.value = "";
  linkError.value = "";
  linkDialogOpen.value = true;
}

async function openByDeepLink(rawValue: string) {
  if (!activeSourceId.value) return;
  const raw = rawValue.trim();
  if (!raw) {
    linkError.value = "请输入深度链接或对话 ID";
    return;
  }
  linkResolving.value = true;
  linkError.value = "";
  try {
    const res = await resolveSourceDeepLink(activeSourceId.value, raw);
    if (!res.id || !res.exists) {
      linkError.value = res.id
        ? `未在当前目录找到记录 ${res.id}`
        : "未识别出有效的深度链接或 ID";
      return;
    }
    linkDialogOpen.value = false;
    void router.push(`/read/${activeSourceId.value}/${res.id}`);
  } catch (err) {
    linkError.value = err instanceof Error ? err.message : "解析链接失败";
  } finally {
    linkResolving.value = false;
  }
}

function onQuickEnter() {
  if (parsedQuickDeepLink.value) {
    void openByDeepLink(quickQuery.value);
  }
}

function progressEntry(item: ConversationSummary) {
  const entry = getReadingProgressForSource(
    item.source,
    item.id,
    readingProgress.value,
  );
  return entry && entry.turnNumber > 2 ? entry : null;
}
</script>

<template>
  <div v-if="!sources.state.statusLoaded && sources.state.loadingStatus" class="loading-state">
    <div class="md3e-spinner" role="status" aria-label="加载插件状态" />
    <span>正在初始化数据源插件...</span>
  </div>

  <div
    v-else-if="sources.enabledPlugins.value.length === 0"
    class="md3e-card md3e-card--shape-xl"
    style="max-width: 640px; margin: 40px auto; text-align: center; align-items: center"
  >
    <span class="brand-badge" style="width: 48px; height: 48px">
      <AppIcon name="puzzle" :size="24" />
    </span>
    <h1 style="margin: 0; font-size: 22px">当前未启用任何数据源插件</h1>
    <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
      请在「数据源插件管理」面板中勾选需要读取的本地对话来源并配置目录路径。
    </p>
    <button
      type="button"
      class="md3e-btn md3e-btn--filled"
      @click="openPluginsDialog"
    >
      <AppIcon name="puzzle" :size="18" />
      管理数据源插件
    </button>
  </div>

  <div v-else-if="activePlugin" class="page-sections">
    <ArchiveHeroCard
      :plugin="activePlugin"
      :archive-dir="bucket.archiveDir"
      :refreshing="bucket.loadingList"
      :import-notice="importNotice"
      @open-dir="openDirDialog"
      @open-link="openLinkDialog"
      @refresh="sources.loadList(activeSourceId, true)"
      @import-files="handleImportFiles"
    />

    <section>
      <div class="section-title">
        <h2>{{ activePlugin.name }} 概览</h2>
      </div>

      <MetricBentoGrid
        :plugin="activePlugin"
        :bucket="bucket"
        :active-items="activeUserItems"
      />

      <ConversationBreakdownCard
        :plugin="activePlugin"
        :items="activeUserItems"
      />
    </section>

    <section>
      <div class="section-title">
        <div class="section-heading-group">
          <h2>对话记录</h2>
          <AppSelectMenu
            :model-value="displayLimit"
            :options="limitOptions"
            variant="plain"
            label="显示记录数量"
            @update:model-value="(v) => (displayLimit = v as DisplayLimit)"
          />
        </div>
      </div>

      <div class="filter-toolbar">
        <div class="filter-chips">
          <button
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'all' }"
            @click="filterMode = 'all'"
          >
            {{ activePlugin.capabilities.supportsArchivedScope ? "全部活跃" : "全部" }} ({{ bucket.counts.active }})
          </button>
          <button
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'starred' }"
            @click="filterMode = 'starred'"
          >
            <AppIcon name="star" :size="14" />
            已收藏
          </button>
          <button
            v-if="hasAnyThoughts"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'thought' }"
            @click="filterMode = 'thought'"
          >
            <AppIcon name="brain" :size="14" />
            含思考
          </button>
          <button
            v-if="hasAnyGrounding"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'grounding' }"
            @click="filterMode = 'grounding'"
          >
            <AppIcon name="web" :size="14" />
            含联网
          </button>
          <button
            v-if="hasAnyAttachments"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'attachment' }"
            @click="filterMode = 'attachment'"
          >
            <AppIcon name="image" :size="14" />
            含附件
          </button>
          <button
            v-if="hasAnyNotes"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'noted' }"
            @click="filterMode = 'noted'"
          >
            有批注
          </button>
          <button
            v-for="tag in allTags"
            :key="tag"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === `tag:${tag}` }"
            @click="filterMode = `tag:${tag}`"
          >
            #{{ tag }}
          </button>

          <span
            v-if="bucket.counts.archived > 0 || bucket.counts.internal > 0"
            class="filter-divider"
            aria-hidden="true"
          />

          <button
            v-if="bucket.counts.archived > 0"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'archived' }"
            title="查看已归档会话"
            @click="toggleScopeMode('archived')"
          >
            <AppIcon name="archive" :size="14" />
            已归档 ({{ bucket.counts.archived }})
          </button>

          <button
            v-if="bucket.counts.internal > 0"
            type="button"
            class="md3e-chip"
            :class="{ 'is-active': filterMode === 'internal' }"
            title="默认隐藏的子代理与审查记录"
            @click="toggleScopeMode('internal')"
          >
            <AppIcon name="branch" :size="14" />
            子代理 / 审查 ({{ bucket.counts.internal }})
          </button>
        </div>

        <div class="filter-controls">
          <label
            v-if="activePlugin.capabilities.supportsCliScope"
            class="filter-cli-checkbox"
            :class="{ 'is-checked': includeCli }"
            title="切换是否在统计与列表中包含 CLI 会话"
          >
            <input
              type="checkbox"
              class="filter-cli-checkbox-input"
              :checked="includeCli"
              @change="
                setIncludeCli(($event.target as HTMLInputElement).checked)
              "
            />
            <span class="filter-cli-checkbox-box" aria-hidden="true">
              <AppIcon v-if="includeCli" name="check" :size="13" />
            </span>
            <span>{{
              activePlugin.capabilities.cliScopeLabel || "包含 CLI 会话"
            }}</span>
            <span v-if="cliCount > 0" class="filter-cli-count md3e-tabular">
              ({{ cliCount }})
            </span>
          </label>
          <div class="filter-search-box">
            <input
              v-model="quickQuery"
              type="search"
              class="md3e-input md3e-input--pill"
              :placeholder="
                activePlugin.capabilities.supportsDeepLink
                  ? '筛选标题、目录或粘贴链接...'
                  : '按标题、标签或开篇过滤...'
              "
              @keydown.enter.prevent="onQuickEnter"
            />
          </div>
          <AppSelectMenu
            :model-value="sortMode"
            :options="sortOptions"
            variant="pill"
            align="right"
            label="排序方式"
            @update:model-value="(v) => (sortMode = v as SortMode)"
          />
        </div>
      </div>

      <div
        v-if="parsedQuickDeepLink"
        class="md3e-alert md3e-alert--info"
        style="margin-bottom: 16px"
      >
        <span>检测到对话 ID：<code>{{ parsedQuickDeepLink.extractedId }}</code></span>
        <button
          type="button"
          class="md3e-btn md3e-btn--filled md3e-btn--sm"
          @click="openByDeepLink(quickQuery)"
        >
          直达打开阅读页
        </button>
      </div>

      <div v-if="bucket.listError" class="md3e-alert md3e-alert--error">
        <span>{{ bucket.listError }}</span>
        <button
          type="button"
          class="md3e-btn md3e-btn--text md3e-btn--sm"
          @click="sources.loadList(activePlugin.id, true)"
        >
          重试
        </button>
      </div>

      <div
        v-else-if="bucket.loadingList && bucket.items.length === 0"
        class="loading-state"
      >
        <div class="md3e-spinner" role="status" aria-label="加载对话列表" />
        <span>正在解析本地 {{ activePlugin.name }} 对话记录...</span>
      </div>

      <div v-else-if="!bucket.dirExists && bucket.items.length === 0" class="md3e-alert">
        <span>当前数据源目录不存在（<code>{{ bucket.archiveDir }}</code>），可点击「切换目录」或打开右上角插件管理调整。</span>
        <button
          type="button"
          class="md3e-btn md3e-btn--tonal md3e-btn--sm"
          @click="openDirDialog"
        >
          切换目录
        </button>
      </div>

      <div v-else-if="displayedItems.length === 0" class="md3e-alert">
        没有符合当前筛选条件的记录。
      </div>

      <div v-else class="conversation-grid">
        <RouterLink
          v-for="item in visibleCards"
          :key="item.id"
          :to="`/read/${item.source}/${item.id}`"
          class="md3e-card md3e-card--shape-xl md3e-card--interactive conversation-card"
        >
          <div class="conversation-card-top">
            <div class="conversation-card-head">
              <h3 class="conversation-card-title">{{ item.title }}</h3>
              <button
                type="button"
                class="md3e-btn md3e-btn--icon md3e-btn--sm conversation-card-star"
                :title="item.meta.starred ? '取消收藏' : '收藏该对话'"
                :aria-label="item.meta.starred ? '取消收藏' : '收藏该对话'"
                @click.prevent.stop="sources.toggleStar(item.source, item.id)"
              >
                <AppIcon
                  :name="item.meta.starred ? 'star' : 'star-outline'"
                  :size="19"
                  :style="
                    item.meta.starred ? { color: 'var(--m3-primary)' } : undefined
                  "
                />
              </button>
            </div>

            <div class="conversation-card-meta">
              <span
                v-if="item.clientChannel === 'cli'"
                class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
              >
                <AppIcon name="terminal" :size="13" />
                {{ item.clientChannelLabel || "CLI" }}
              </span>
              <span
                v-if="item.archived"
                class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft"
              >
                <AppIcon name="archive" :size="13" />
                已归档
              </span>
              <span
                v-if="item.threadKind && item.threadKind !== 'user'"
                class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
              >
                {{
                  item.threadKindLabel ||
                  (item.threadKind === "guardian" ? "Guardian 审查" : "子代理")
                }}
              </span>
              <span class="md3e-badge md3e-badge--tone-neutral md3e-tabular md3e-badge--shape-soft">
                {{ item.stats.turnCount }} 轮
              </span>
              <span class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft">
                {{ formatCompactTokens(item.stats.totalTokens) }} tok
              </span>
              <span
                v-if="(item.stats.toolCallCount ?? 0) > 0"
                class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft"
              >
                <AppIcon name="terminal" :size="13" />
                {{ item.stats.toolCallCount }} 步工具
              </span>
              <span
                v-if="item.stats.thoughtCount > 0"
                class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft"
              >
                <AppIcon name="brain" :size="13" />
                思考 {{ item.stats.thoughtCount }}/{{ item.stats.modelMessageCount }}
              </span>
              <span
                v-if="item.stats.groundingCount > 0"
                class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
              >
                <AppIcon name="web" :size="13" />
                联网 {{ item.stats.groundingCount }}
              </span>
              <span
                v-if="item.stats.attachmentCount > 0"
                class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft"
              >
                <AppIcon name="image" :size="13" />
                附件 {{ item.stats.attachmentCount }}
              </span>
              <span
                v-if="item.gitBranch"
                class="md3e-badge md3e-badge--tone-secondary md3e-badge--mono md3e-badge--shape-soft"
              >
                <AppIcon name="branch" :size="13" />
                {{ item.gitBranch }}
              </span>
              <span
                v-if="progressEntry(item)"
                class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft md3e-tabular"
              >
                读至第 {{ progressEntry(item)?.turnNumber }} 轮
              </span>
              <span
                v-for="tag in item.meta.tags"
                :key="tag"
                class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft"
              >
                #{{ tag }}
              </span>
            </div>

            <div v-if="item.cwd" class="codex-cwd-line" :title="item.cwd">
              <AppIcon name="folder" :size="14" />
              <span>{{ formatCwdShort(item.cwd) }}</span>
            </div>

            <p v-if="item.preview" class="conversation-card-preview">
              {{ item.preview }}
            </p>
          </div>

          <div class="conversation-card-bottom">
            <div v-if="hasSplitTokens(item)" class="token-split-bar">
              <span
                v-if="item.stats.userTokens > 0"
                class="token-split-seg token-split-seg--user"
                :style="{ width: `${tokenSplitWidths(item).userPct}%` }"
              />
              <span
                v-if="item.stats.modelTokens > 0"
                class="token-split-seg token-split-seg--model"
                :style="{ width: `${tokenSplitWidths(item).modelPct}%` }"
              />
              <span
                v-if="item.stats.thoughtTokens > 0"
                class="token-split-seg token-split-seg--thought"
                :style="{ width: `${tokenSplitWidths(item).thoughtPct}%` }"
              />
            </div>

            <footer class="conversation-card-footer md3e-tabular">
              <span>{{ formatDateRange(item.startedAt, item.endedAt, item.updatedAt).text }}</span>
              <span style="display: inline-flex; align-items: center; gap: 8px">
                <span v-if="item.segmentCount && item.segmentCount > 1">{{ item.segmentCount }} 段</span>
                <span>{{ formatSize(item.sizeBytes) }}</span>
              </span>
            </footer>
          </div>
        </RouterLink>
      </div>
    </section>

    <AppDialog
      :open="dirDialogOpen"
      :title="`切换 ${activePlugin.name} 数据目录`"
      @close="dirDialogOpen = false"
    >
      <div style="display: grid; gap: 12px">
        <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
          指定 {{ activePlugin.name }} 对话历史所在的本地文件夹路径。
        </p>
        <div class="plugin-dir-row">
          <input
            v-model="dirInput"
            type="text"
            class="md3e-input"
            :placeholder="`默认：${activePlugin.defaultDirHint}`"
            @keydown.enter="submitArchiveDir"
          />
          <button
            v-if="canPickDirectory"
            type="button"
            class="md3e-btn md3e-btn--text md3e-btn--sm"
            style="color: var(--m3-on-surface)"
            @click="chooseOverviewDir"
          >
            <AppIcon name="folder" :size="15" />
            选择文件夹
          </button>
        </div>
        <div v-if="dirError" class="md3e-alert md3e-alert--error">
          {{ dirError }}
        </div>
      </div>

      <template #actions>
        <button
          type="button"
          class="md3e-btn md3e-btn--text"
          @click="dirDialogOpen = false"
        >
          取消
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--filled"
          :disabled="dirSaving"
          @click="submitArchiveDir"
        >
          确认切换
        </button>
      </template>
    </AppDialog>

    <AppDialog
      :open="linkDialogOpen"
      :title="`通过链接直达 ${activePlugin.name} 会话`"
      @close="linkDialogOpen = false"
    >
      <div style="display: grid; gap: 12px">
        <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
          粘贴深度链接或会话 UUID，支持直达活跃、已归档与内部子代理记录。
        </p>
        <input
          v-model="linkInput"
          type="text"
          class="md3e-input"
          :placeholder="activePlugin.capabilities.deepLinkPlaceholder || '输入深度链接或 ID...'"
          @keydown.enter="openByDeepLink(linkInput)"
        />
        <div v-if="linkError" class="md3e-alert md3e-alert--error">
          {{ linkError }}
        </div>
      </div>

      <template #actions>
        <button
          type="button"
          class="md3e-btn md3e-btn--text"
          @click="linkDialogOpen = false"
        >
          取消
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--filled"
          :disabled="linkResolving"
          @click="openByDeepLink(linkInput)"
        >
          打开会话
        </button>
      </template>
    </AppDialog>
  </div>
</template>
