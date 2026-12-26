<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import { detectPluginDeepLink } from "../../../shared/text-utils";
import {
  resolvePluginWorkbench,
  type ConversationSummary,
  type SourcePluginSummary,
} from "../../../shared/types";
import { resolveSourceDeepLink } from "../../lib/api";
import { useSourcesStore } from "../../stores/sources";
import CreateConversationDialog from "../CreateConversationDialog.vue";
import RenameDialog from "../RenameDialog.vue";
import {
  UiButton,
  UiChip,
  UiEmptyState,
  UiIcon,
  UiIconButton,
  UiSearchInput,
} from "../ui";
import WorkbenchSessionItem from "./WorkbenchSessionItem.vue";

const props = defineProps<{
  plugin: SourcePluginSummary;
}>();

const emit = defineEmits<{
  collapse: [];
}>();

const BATCH_SIZE = 40;
const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();

const filterText = ref("");
const scopeMode = ref<"active" | "starred" | "archived" | "internal">("active");
const includeCli = ref(true);
const visibleLimit = ref(BATCH_SIZE);
const collapsedGroups = ref<Record<string, boolean>>({});
const createOpen = ref(false);
const renameTarget = ref<{
  open: boolean;
  id: string;
  initialValue: string;
  saving: boolean;
  error: string;
}>({ open: false, id: "", initialValue: "", saving: false, error: "" });

const workbench = computed(() => resolvePluginWorkbench(props.plugin.workbench));
const bucket = computed(() => sources.getBucket(props.plugin.id));
const activeConversationId = computed(() =>
  route.name === "reader" && typeof route.params.id === "string"
    ? route.params.id
    : "",
);
const isOverviewRoute = computed(
  () => route.name === "home" || route.name === "source-overview",
);

function loadCliPref(sourceId: string): boolean {
  try {
    return localStorage.getItem(`chat-roamer.includeCli.${sourceId}`) !== "0";
  } catch {
    return true;
  }
}

watch(
  () => props.plugin.id,
  (nextId) => {
    filterText.value = "";
    scopeMode.value = "active";
    visibleLimit.value = BATCH_SIZE;
    includeCli.value = loadCliPref(nextId);
    if (
      props.plugin.enabled &&
      !bucket.value.loadingList &&
      bucket.value.items.length === 0 &&
      !bucket.value.archiveDir
    ) {
      void sources.loadList(nextId);
    }
  },
  { immediate: true },
);

function toggleCliScope() {
  includeCli.value = !includeCli.value;
  try {
    localStorage.setItem(
      `chat-roamer.includeCli.${props.plugin.id}`,
      includeCli.value ? "1" : "0",
    );
  } catch {
    // ignore
  }
}

const filteredItems = computed<ConversationSummary[]>(() => {
  const q = filterText.value.trim().toLowerCase();
  const supportsCli = Boolean(props.plugin.capabilities.supportsCliScope);
  return bucket.value.items.filter((item) => {
    const kind = item.threadKind || "user";
    if (supportsCli && !includeCli.value && item.clientChannel === "cli") {
      return false;
    }
    if (scopeMode.value === "internal") {
      if (kind === "user") return false;
    } else if (scopeMode.value === "archived") {
      if (kind !== "user" || !item.archived) return false;
    } else if (scopeMode.value === "starred") {
      if (!item.meta.starred) return false;
    } else {
      if (kind !== "user" || item.archived) return false;
    }

    if (!q) return true;
    const alias = sources.getWorkspaceAlias(props.plugin.id, item.cwd) || "";
    return (
      item.title.toLowerCase().includes(q) ||
      (item.cwd || "").toLowerCase().includes(q) ||
      alias.toLowerCase().includes(q) ||
      (item.gitBranch || "").toLowerCase().includes(q) ||
      (item.preview || "").toLowerCase().includes(q)
    );
  });
});

const slicedItems = computed(() =>
  filteredItems.value.slice(0, visibleLimit.value),
);

interface SessionGroup {
  key: string;
  label: string;
  icon: "folder" | "chat" | "clock" | "list";
  isWorkspaceGroup: boolean;
  items: ConversationSummary[];
}

function temporalBucketLabel(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "更早";
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= todayStart) return "今天";
  if (ts >= todayStart - 86_400_000) return "昨天";
  if (ts >= todayStart - 7 * 86_400_000) return "近 7 天";
  return "更早";
}

function workspaceGroupInfo(item: ConversationSummary): { key: string; label: string; scratch: boolean } {
  if (!item.cwd || isScratchConversation(item)) {
    return { key: "__scratch__", label: "临时对话", scratch: true };
  }
  const norm = item.cwd.trim().replace(/[\\/]+$/, "");
  const key = norm.replace(/\\/g, "/").toLowerCase();
  const alias = sources.getWorkspaceAlias(props.plugin.id, item.cwd);
  const seg = norm.split(/[\\/]+/).filter(Boolean).at(-1) || norm;
  return { key, label: alias || seg, scratch: false };
}

const groupedSections = computed<SessionGroup[]>(() => {
  const mode = workbench.value.defaultGrouping;
  const list = slicedItems.value;
  if (mode === "flat") {
    return list.length > 0
      ? [{ key: "all", label: "全部文献", icon: "list", isWorkspaceGroup: false, items: list }]
      : [];
  }
  if (mode === "workspace") {
    const map = new Map<string, SessionGroup>();
    for (const item of list) {
      const info = workspaceGroupInfo(item);
      let group = map.get(info.key);
      if (!group) {
        group = {
          key: info.key,
          label: info.label,
          icon: info.scratch ? "chat" : "folder",
          isWorkspaceGroup: true,
          items: [],
        };
        map.set(info.key, group);
      }
      group.items.push(item);
    }
    return Array.from(map.values());
  }

  const order = ["今天", "昨天", "近 7 天", "更早"];
  const map = new Map<string, ConversationSummary[]>();
  for (const item of list) {
    const bucketName = temporalBucketLabel(item.endedAt || item.updatedAt);
    const arr = map.get(bucketName) ?? [];
    arr.push(item);
    map.set(bucketName, arr);
  }
  return order
    .filter((k) => (map.get(k)?.length ?? 0) > 0)
    .map((k) => ({
      key: k,
      label: k,
      icon: "clock" as const,
      isWorkspaceGroup: false,
      items: map.get(k)!,
    }));
});

function toggleGroup(key: string) {
  collapsedGroups.value[key] = !collapsedGroups.value[key];
}

function onListScroll(event: Event) {
  const el = event.target as HTMLElement | null;
  if (!el) return;
  if (
    visibleLimit.value < filteredItems.value.length &&
    el.scrollTop + el.clientHeight >= el.scrollHeight - 160
  ) {
    visibleLimit.value += BATCH_SIZE;
  }
}

async function handleFilterEnter() {
  const raw = filterText.value.trim();
  if (!raw) return;
  const detected = detectPluginDeepLink(raw, [props.plugin]);
  if (!detected && !props.plugin.capabilities.supportsDeepLink) return;
  try {
    const res = await resolveSourceDeepLink(props.plugin.id, raw);
    if (res.exists && res.id) {
      filterText.value = "";
      void router.push(`/read/${props.plugin.id}/${res.id}`);
    }
  } catch {
    // 非深链输入保持普通筛选
  }
}

function onKeyNav(event: KeyboardEvent) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const list = slicedItems.value;
  if (list.length === 0) return;
  event.preventDefault();
  const curIdx = list.findIndex((i) => i.id === activeConversationId.value);
  const nextIdx =
    event.key === "ArrowDown"
      ? curIdx < 0
        ? 0
        : Math.min(list.length - 1, curIdx + 1)
      : curIdx <= 0
        ? 0
        : curIdx - 1;
  const target = list[nextIdx];
  if (target && target.id !== activeConversationId.value) {
    void router.push(`/read/${target.source}/${target.id}`);
  }
}

function openRename(item: ConversationSummary) {
  renameTarget.value = {
    open: true,
    id: item.id,
    initialValue: item.title,
    saving: false,
    error: "",
  };
}

async function submitRename(nextTitle: string) {
  const st = renameTarget.value;
  if (!st.id || st.saving) return;
  st.saving = true;
  st.error = "";
  try {
    await sources.renameConversation(props.plugin.id, st.id, nextTitle);
    st.open = false;
  } catch (err) {
    st.error = err instanceof Error ? err.message : "重命名失败";
  } finally {
    st.saving = false;
  }
}

function onCreatedConversation(created: {
  sourceId: string;
  conversationId?: string;
  openAfter: boolean;
}) {
  createOpen.value = false;
  if (created.openAfter && created.conversationId) {
    void router.push({
      path: `/read/${encodeURIComponent(created.sourceId)}/${encodeURIComponent(created.conversationId)}`,
      query: { creating: "1" },
    });
  }
}
</script>

<template>
  <aside
    aria-label="会话主列表工作台"
    class="wb-master-pane"
    :class="`wb-master-pane--${workbench.shellPreset}`"
    tabindex="-1"
    @keydown="onKeyNav"
  >
    <header class="wb-master-header">
      <div class="wb-master-title-row">
        <UiButton
          variant="ghost"
          size="sm"
          :active="isOverviewRoute"
          class="wb-master-overview-btn"
          :title="`查看 ${plugin.name} 总览与统计面板`"
          @click="router.push(`/source/${plugin.id}`)"
        >
          <UiIcon name="tasks" :size="14" />
          <span>总览</span>
        </UiButton>

        <div class="wb-master-top-actions">
          <UiButton
            v-if="plugin.capabilities.supportsCreateConversation"
            variant="filled"
            size="sm"
            @click="createOpen = true"
          >
            <UiIcon name="plus" :size="15" />
            <span>新建</span>
          </UiButton>
          <UiIconButton
            variant="ghost"
            size="sm"
            :disabled="bucket.loadingList"
            title="刷新会话列表"
            aria-label="刷新会话列表"
            @click="sources.loadList(plugin.id, true)"
          >
            <UiIcon name="refresh" :size="15" />
          </UiIconButton>
          <UiIconButton
            variant="ghost"
            size="sm"
            title="收起会话列表栏 (Ctrl + B)"
            aria-label="收起会话列表栏"
            @click="emit('collapse')"
          >
            <UiIcon name="chevron-left" :size="16" />
          </UiIconButton>
        </div>
      </div>

      <UiSearchInput
        v-model="filterText"
        clearable
        :placeholder="
          plugin.capabilities.supportsDeepLink
            ? '筛选标题、目录或粘贴深链…'
            : '筛选会话标题或摘要…'
        "
        @keydown.enter="handleFilterEnter"
      />

      <div class="wb-master-chips">
        <UiChip
          :active="scopeMode === 'active'"
          @click="scopeMode = 'active'"
        >
          <span class="md3e-tabular">活跃 {{ bucket.counts.active }}</span>
        </UiChip>
        <UiChip
          :active="scopeMode === 'starred'"
          @click="scopeMode = 'starred'"
        >
          <UiIcon name="star" :size="13" />
          <span>收藏</span>
        </UiChip>
        <UiChip
          v-if="plugin.capabilities.supportsArchivedScope && bucket.counts.archived > 0"
          :active="scopeMode === 'archived'"
          @click="scopeMode = 'archived'"
        >
          <span class="md3e-tabular">归档 {{ bucket.counts.archived }}</span>
        </UiChip>
        <UiChip
          v-if="plugin.capabilities.supportsInternalScope && bucket.counts.internal > 0"
          :active="scopeMode === 'internal'"
          @click="scopeMode = 'internal'"
        >
          <span class="md3e-tabular">子代理 {{ bucket.counts.internal }}</span>
        </UiChip>
        <UiChip
          v-if="plugin.capabilities.supportsCliScope"
          :active="includeCli"
          @click="toggleCliScope"
        >
          <span>含 CLI</span>
        </UiChip>
      </div>
    </header>

    <div class="wb-master-body" @scroll.passive="onListScroll">
      <UiEmptyState
        v-if="bucket.loadingList && bucket.items.length === 0"
        variant="loading"
        :text="`正在载入 ${plugin.name} 会话…`"
      />
      <UiEmptyState
        v-else-if="filteredItems.length === 0"
        text="无匹配的会话记录"
      />

      <div v-else class="wb-master-groups">
        <section
          v-for="group in groupedSections"
          :key="group.key"
          class="wb-group-section"
        >
          <UiButton
            v-if="workbench.defaultGrouping !== 'flat'"
            variant="ghost"
            size="sm"
            class="wb-group-header"
            :aria-expanded="!collapsedGroups[group.key]"
            @click="toggleGroup(group.key)"
          >
            <UiIcon
              :name="collapsedGroups[group.key] ? 'chevron-right' : 'chevron-down'"
              :size="14"
            />
            <UiIcon :name="group.icon" :size="13" />
            <span class="wb-group-title">{{ group.label }}</span>
            <span class="wb-group-count md3e-tabular">{{ group.items.length }}</span>
          </UiButton>

          <div v-show="!collapsedGroups[group.key]" class="wb-group-items">
            <WorkbenchSessionItem
              v-for="item in group.items"
              :key="item.id"
              :item="item"
              :active="item.id === activeConversationId"
              :list-item-style="workbench.listItemStyle"
              :workspace-alias="sources.getWorkspaceAlias(plugin.id, item.cwd)"
              :hide-workspace-tag="group.isWorkspaceGroup"
              :can-rename="
                Boolean(plugin.capabilities.supportsConversationRename) &&
                !sources.isLocalOverlay(plugin.id, item.id)
              "
              @toggle-star="(s, id) => void sources.toggleStar(s, id)"
              @rename="openRename"
            />
          </div>
        </section>
      </div>
    </div>

    <CreateConversationDialog
      :open="createOpen"
      mode="direct"
      :initial-source-id="plugin.id"
      @close="createOpen = false"
      @created="onCreatedConversation"
    />

    <RenameDialog
      :open="renameTarget.open"
      title="重命名对话"
      placeholder="输入新的对话标题"
      :initial-value="renameTarget.initialValue"
      :saving="renameTarget.saving"
      :error="renameTarget.error"
      @close="renameTarget.open = false"
      @submit="submitRename"
    />
  </aside>
</template>
