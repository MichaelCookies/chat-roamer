<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  detectPluginDeepLink,
  type DetectedPluginDeepLink,
} from "../../shared/text-utils";
import type { SearchHit } from "../../shared/types";
import { resolveSourceDeepLink, searchSources } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import AppSpinner from "./AppSpinner.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const route = useRoute();
const router = useRouter();
const sources = useSourcesStore();

const inputRef = ref<HTMLInputElement | null>(null);
const query = ref("");
const includeThoughts = ref(false);
const searchSource = ref<string>("all");
const loading = ref(false);
const error = ref("");
const hits = ref<SearchHit[]>([]);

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
  const escapedSnippet = escapeHtml(snippet);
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
      const currentSid =
        typeof route.params.sourceId === "string" ? route.params.sourceId : "";
      const isEnabled = sources.enabledPlugins.value.some(
        (p) => p.id === currentSid,
      );
      searchSource.value = isEnabled
        ? currentSid
        : sources.enabledPlugins.value.length === 1
          ? sources.enabledPlugins.value[0].id
          : "all";
      await nextTick();
      inputRef.value?.focus();
    } else {
      if (debounceTimer) clearTimeout(debounceTimer);
      searchAbortController?.abort();
    }
  },
);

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
  <AppDialog :open="open" title="全局搜索对话历史" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div style="display: flex; gap: 12px; align-items: center; flex-wrap: wrap">
        <input
          ref="inputRef"
          v-model="query"
          type="search"
          class="md3e-input"
          style="flex: 1 1 280px"
          placeholder="输入关键词搜索对话..."
        />
        <label class="md3e-switch" style="flex-shrink: 0">
          <input
            v-model="includeThoughts"
            type="checkbox"
            class="md3e-switch-input"
          />
          <span>含思考过程</span>
        </label>
      </div>

      <div
        v-if="sources.enabledPlugins.value.length > 1"
        class="md3e-connected-group"
        role="group"
        aria-label="筛选检索来源"
      >
        <button
          type="button"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': searchSource === 'all' }"
          :aria-pressed="searchSource === 'all'"
          @click="searchSource = 'all'"
        >
          全部已启用
        </button>
        <button
          v-for="plugin in sources.enabledPlugins.value"
          :key="plugin.id"
          type="button"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': searchSource === plugin.id }"
          :aria-pressed="searchSource === plugin.id"
          @click="searchSource = plugin.id"
        >
          {{ plugin.name }}
        </button>
      </div>

      <div v-if="detectedDeepLink" class="md3e-alert md3e-alert--info">
        <span>
          检测到 {{ sourceLabel(detectedDeepLink.sourceId) }} 链接：
          <code>{{ detectedDeepLink.extractedId }}</code>
        </span>
        <button
          type="button"
          class="md3e-btn md3e-btn--filled md3e-btn--sm"
          @click="jumpDirectLink(detectedDeepLink)"
        >
          直达会话
        </button>
      </div>

      <div v-if="error" class="md3e-alert md3e-alert--error">
        {{ error }}
      </div>

      <div v-else-if="loading" class="loading-state" style="min-height: 120px">
        <AppSpinner label="搜索中" />
      </div>

      <div v-else-if="query.trim() && hits.length === 0" class="md3e-alert">
        没有在已启用的数据源中找到匹配片段。
      </div>

      <div v-else-if="hits.length > 0" class="search-hit-list">
        <div
          v-for="hit in hits"
          :key="`${hit.source}:${hit.conversationId}`"
          class="md3e-card md3e-card--elevation-low md3e-card--shape-lg search-hit-card"
        >
          <div class="conversation-card-head">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; min-width: 0">
              <span class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
                {{ sourceLabel(hit.source) }}
              </span>
              <span
                v-if="hit.storageProfileLabel"
                class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft"
              >
                {{ hit.storageProfileLabel }}
              </span>
              <span
                v-if="hit.clientChannel === 'cli'"
                style="font-size: 12px; font-weight: 500; color: var(--m3-on-surface-variant)"
              >
                {{ hit.clientChannelLabel || "CLI" }}
              </span>
              <span
                v-if="hit.archived"
                style="font-size: 12px; font-weight: 500; color: var(--m3-tertiary)"
              >
                已归档
              </span>
              <strong style="font-size: 15px">{{ hit.title }}</strong>
            </div>
            <span class="md3e-badge md3e-badge--tone-primary md3e-tabular">
              {{ hit.totalMatches }} 处匹配
            </span>
          </div>
          <div style="display: grid; gap: 6px">
            <button
              v-for="(m, idx) in hit.matches"
              :key="idx"
              type="button"
              class="search-match-btn"
              @click="jumpToMatch(hit, m.turnNumber, m.messageId)"
            >
              <div style="display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--m3-on-surface-variant)">
                <span class="md3e-tabular" style="font-weight: 600; color: var(--m3-primary)">
                  第 {{ m.turnNumber }} 轮
                </span>
                <span class="reader-meta-divider" style="height: 11px" />
                <span>
                  {{ m.role === 'user' ? '提问' : m.inThought ? '思考过程' : '回复' }}
                </span>
              </div>
              <!-- eslint-disable-next-line vue/no-v-html -->
              <div class="search-match-snippet" v-html="highlightSnippet(m.snippet)" />
            </button>
          </div>
        </div>
      </div>

      <div
        v-else
        style="padding: 8px 0 4px; font-size: 13.5px; color: var(--m3-on-surface-variant); display: flex; align-items: center; gap: 8px"
      >
        <AppIcon name="info" :size="17" />
        <span>
          {{
            sources.enabledPlugins.value.length === 0
              ? "当前未启用任何数据源插件，请先在「插件中心」启用数据源。"
              : "输入关键词或粘贴会话链接即可直达对应轮次。"
          }}
        </span>
      </div>
    </div>
  </AppDialog>
</template>
