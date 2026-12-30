<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { stripMarkdownForPreview } from "../../shared/mail-display";
import {
  detectPluginDeepLink,
  type DetectedPluginDeepLink,
} from "../../shared/text-utils";
import type { SearchHit } from "../../shared/types";
import { resolveSourceDeepLink, searchSources } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import {
  UiAlert,
  UiBadge,
  UiButton,
  UiCard,
  UiDialog,
  UiEmptyState,
  UiIcon,
  UiSearchInput,
  UiSegmented,
  UiSwitch,
} from "./ui";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const router = useRouter();
const sources = useSourcesStore();

const inputRef = ref<InstanceType<typeof UiSearchInput> | null>(null);
const query = ref("");
const includeThoughts = ref(false);
const searchSource = ref<string>("all");
const loading = ref(false);
const error = ref("");
const hits = ref<SearchHit[]>([]);
const activeFlatIndex = ref(0);

const flatMatches = computed(() => {
  const rows: Array<{
    hit: SearchHit;
    matchIndex: number;
    turnNumber: number;
    messageId: string;
  }> = [];
  for (const hit of hits.value) {
    for (let idx = 0; idx < hit.matches.length; idx++) {
      const m = hit.matches[idx];
      rows.push({
        hit,
        matchIndex: idx,
        turnNumber: m.turnNumber,
        messageId: m.messageId,
      });
    }
  }
  return rows;
});

let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let searchAbortController: AbortController | null = null;
let searchSeq = 0;

const detectedDeepLink = computed(() =>
  detectPluginDeepLink(query.value, sources.enabledPlugins.value),
);

function sourceLabel(sourceId: string): string {
  return sources.getPlugin(sourceId)?.name || sourceId;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function highlightSnippet(snippet: string): string {
  const cleaned = stripMarkdownForPreview(snippet) || snippet.trim();
  const escapedSnippet = escapeHtml(cleaned);
  const q = query.value.trim();
  if (!q) return escapedSnippet;
  const escapedQuery = escapeHtml(q).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return escapedSnippet.replace(
      new RegExp(`(${escapedQuery})`, "gi"),
      "<mark>$1</mark>",
    );
  } catch {
    return escapedSnippet;
  }
}

async function runSearch() {
  const q = query.value.trim();
  const reqSeq = ++searchSeq;
  searchAbortController?.abort();

  if (!q) {
    hits.value = [];
    error.value = "";
    loading.value = false;
    return;
  }

  const controller = new AbortController();
  searchAbortController = controller;
  loading.value = true;
  error.value = "";

  try {
    const res = await searchSources(q, {
      source: searchSource.value === "all" ? undefined : searchSource.value,
      includeThoughts: includeThoughts.value,
      includeArchived: true,
      includeInternal: false,
      signal: controller.signal,
    });
    if (reqSeq !== searchSeq) return;
    hits.value = res.hits;
    activeFlatIndex.value = 0;
  } catch (err) {
    if (controller.signal.aborted || reqSeq !== searchSeq) return;
    error.value = err instanceof Error ? err.message : "搜索失败";
  } finally {
    if (reqSeq === searchSeq) {
      loading.value = false;
    }
  }
}

watch(
  () => props.open,
  async (val) => {
    if (val) {
      // 全局搜索默认覆盖全部已启用来源，消除单源误漏检陷阱
      searchSource.value =
        sources.enabledPlugins.value.length === 1
          ? sources.enabledPlugins.value[0].id
          : "all";
      activeFlatIndex.value = 0;
      await nextTick();
      inputRef.value?.focus();
    } else {
      if (debounceTimer) clearTimeout(debounceTimer);
      searchAbortController?.abort();
    }
  },
);

function onSearchDialogKeydown(event: KeyboardEvent) {
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    const total = flatMatches.value.length;
    if (total === 0) return;
    event.preventDefault();
    activeFlatIndex.value =
      event.key === "ArrowDown"
        ? (activeFlatIndex.value + 1) % total
        : (activeFlatIndex.value - 1 + total) % total;
    void nextTick(() => {
      document
        .querySelector<HTMLElement>(".search-match-btn.is-active")
        ?.scrollIntoView({ block: "nearest" });
    });
    return;
  }
  if (event.key === "Enter" && !event.isComposing) {
    if (detectedDeepLink.value) {
      event.preventDefault();
      void jumpDirectLink(detectedDeepLink.value);
      return;
    }
    const picked = flatMatches.value[activeFlatIndex.value];
    if (picked) {
      event.preventDefault();
      jumpToMatch(picked.hit, picked.turnNumber, picked.messageId);
    }
  }
}

function isMatchSelected(hit: SearchHit, matchIndex: number): boolean {
  const cur = flatMatches.value[activeFlatIndex.value];
  return Boolean(
    cur &&
      cur.hit.source === hit.source &&
      cur.hit.conversationId === hit.conversationId &&
      cur.matchIndex === matchIndex,
  );
}

onBeforeUnmount(() => {
  if (debounceTimer) clearTimeout(debounceTimer);
  searchAbortController?.abort();
});

watch([query, includeThoughts, searchSource], () => {
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    void runSearch();
  }, 200);
});

function jumpToMatch(
  hit: SearchHit,
  turnNumber: number,
  messageId: string,
) {
  emit("close");
  void router.push({
    name: "reader",
    params: { sourceId: hit.source, id: hit.conversationId },
    query: { turn: String(turnNumber), msg: messageId },
  });
}

async function jumpDirectLink(link: DetectedPluginDeepLink) {
  let targetId = link.extractedId;
  try {
    const resolved = await resolveSourceDeepLink(link.sourceId, link.input);
    if (resolved.id) {
      targetId = resolved.id;
    }
  } catch {
    // 回退到前缀提取的 ID
  }
  emit("close");
  void router.push({
    name: "reader",
    params: { sourceId: link.sourceId, id: targetId },
  });
}
</script>

<template>
  <UiDialog
    :open="open"
    title="全局搜索对话历史"
    @close="emit('close')"
    @keydown="onSearchDialogKeydown"
  >
    <div style="display: grid; gap: 16px">
      <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap">
        <UiSearchInput
          ref="inputRef"
          v-model="query"
          variant="dialog"
          style="flex: 1 1 280px"
          placeholder="输入关键词搜索对话..."
        />
        <UiSwitch v-model="includeThoughts" style="flex-shrink: 0">
          含思考过程
        </UiSwitch>
      </div>

      <UiSegmented
        v-if="sources.enabledPlugins.value.length > 1"
        size="sm"
        label="筛选检索来源"
      >
        <UiButton
          variant="segment"
          size="sm"
          :active="searchSource === 'all'"
          :aria-pressed="searchSource === 'all'"
          @click="searchSource = 'all'"
        >
          全部已启用
        </UiButton>
        <UiButton
          v-for="plugin in sources.enabledPlugins.value"
          :key="plugin.id"
          variant="segment"
          size="sm"
          :active="searchSource === plugin.id"
          :aria-pressed="searchSource === plugin.id"
          @click="searchSource = plugin.id"
        >
          {{ plugin.name }}
        </UiButton>
      </UiSegmented>

      <UiAlert v-if="detectedDeepLink" tone="info">
        <span>
          检测到 {{ sourceLabel(detectedDeepLink.sourceId) }} 链接：
          <code>{{ detectedDeepLink.extractedId }}</code>
        </span>
        <template #action>
          <UiButton
            variant="filled"
            size="sm"
            @click="jumpDirectLink(detectedDeepLink)"
          >
            直达会话
          </UiButton>
        </template>
      </UiAlert>

      <UiAlert v-if="error" tone="error">
        {{ error }}
      </UiAlert>

      <UiEmptyState v-else-if="loading" variant="loading" text="" style="min-height: 120px" />

      <UiAlert v-else-if="query.trim() && hits.length === 0" tone="info">
        没有在已启用的数据源中找到匹配片段。
      </UiAlert>

      <div v-else-if="hits.length > 0" class="search-hit-list">
        <UiCard
          v-for="hit in hits"
          :key="`${hit.source}:${hit.conversationId}`"
          elevation="low"
          shape="lg"
          class="search-hit-card"
        >
          <div class="conversation-card-head">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0">
              <UiBadge tone="secondary" shape="soft">
                {{ sourceLabel(hit.source) }}
              </UiBadge>
              <UiBadge v-if="hit.storageProfileLabel" tone="neutral" shape="soft">
                {{ hit.storageProfileLabel }}
              </UiBadge>
              <span
                v-if="hit.clientChannel === 'cli'"
                style="font-size: 12px; font-weight: 500; color: var(--sys-on-surface-variant)"
              >
                {{ hit.clientChannelLabel || "CLI" }}
              </span>
              <span
                v-if="hit.archived"
                style="font-size: 12px; font-weight: 500; color: var(--sys-tertiary)"
              >
                已归档
              </span>
              <strong style="font-size: 15px">{{ hit.title }}</strong>
            </div>
            <UiBadge tone="primary" shape="pill" tabular>
              {{ hit.totalMatches }} 处匹配
            </UiBadge>
          </div>
          <div style="display: grid; gap: 6px">
            <UiButton
              v-for="(m, idx) in hit.matches"
              :key="idx"
              variant="bare"
              class="search-match-btn"
              :active="isMatchSelected(hit, idx)"
              @click="jumpToMatch(hit, m.turnNumber, m.messageId)"
            >
              <div style="display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--sys-on-surface-variant)">
                <span class="ui-tabular" style="font-weight: 600; color: var(--sys-primary)">
                  第 {{ m.turnNumber }} 轮
                </span>
                <span class="reader-meta-divider" style="height: 11px" />
                <span>
                  {{ m.role === 'user' ? '提问' : m.inThought ? '思考过程' : '回复' }}
                </span>
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div class="search-match-snippet" v-html="highlightSnippet(m.snippet)" />
            </UiButton>
          </div>
        </UiCard>
      </div>

      <div
        v-else
        style="padding: 8px 0 4px; font-size: 13.5px; color: var(--sys-on-surface-variant); display: flex; align-items: center; gap: 8px"
      >
        <UiIcon name="info" :size="17" />
        <span>
          {{
            sources.enabledPlugins.value.length === 0
              ? "当前未启用任何数据源插件，请先在「插件中心」启用数据源。"
              : "输入关键词或粘贴会话链接即可直达对应轮次。"
          }}
        </span>
      </div>
    </div>
  </UiDialog>
</template>
