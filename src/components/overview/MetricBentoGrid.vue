<script setup lang="ts">
import { computed } from "vue";
import type {
  ConversationSummary,
  SourcePluginSummary,
} from "../../../shared/types";
import type { SourceBucket } from "../../stores/sources";

const props = defineProps<{
  plugin: SourcePluginSummary;
  bucket: SourceBucket;
  activeItems: ConversationSummary[];
}>();

const activeTotals = computed(() => {
  let turns = 0;
  let tokens = 0;
  let thoughtTokens = 0;
  let groundingReplies = 0;
  for (const item of props.activeItems) {
    turns += item.stats.turnCount;
    tokens += item.stats.totalTokens;
    thoughtTokens += item.stats.thoughtTokens;
    groundingReplies += item.stats.groundingCount;
  }
  return {
    conversations: props.activeItems.length,
    turns,
    tokens,
    thoughtTokens,
    groundingReplies,
  };
});

const thoughtSharePct = computed(() => {
  const total = activeTotals.value.tokens;
  if (!total) return 0;
  return Math.round((activeTotals.value.thoughtTokens / total) * 100);
});

const workspaceCount = computed(() => {
  const set = new Set<string>();
  for (const item of props.activeItems) {
    if (item.cwd) set.add(item.cwd.toLowerCase());
  }
  return set.size;
});

const totalToolCalls = computed(() =>
  props.activeItems.reduce(
    (acc, it) => acc + (it.stats.toolCallCount ?? 0),
    0,
  ),
);

const thoughtConversations = computed(
  () => props.activeItems.filter((it) => it.stats.thoughtCount > 0).length,
);

function formatCompactTokens(tokens: number): string {
  if (tokens >= 10_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}
</script>

<template>
  <div class="metric-grid">
    <div class="md3e-card md3e-card--shape-xl metric-bento-card">
      <div class="metric-head">
        <span class="metric-label">
          {{ plugin.capabilities.supportsArchivedScope ? "活跃会话" : "对话总数" }}
        </span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ activeTotals.conversations.toLocaleString() }}
      </div>
      <div
        v-if="bucket.counts.archived > 0 || bucket.counts.internal > 0 || (bucket.counts.cli ?? 0) > 0"
        class="metric-sub md3e-tabular"
        style="display: inline-flex; flex-wrap: wrap; gap: 10px"
      >
        <span v-if="bucket.counts.archived > 0">已归档 {{ bucket.counts.archived }}</span>
        <span v-if="bucket.counts.internal > 0">内部 {{ bucket.counts.internal }}</span>
        <span v-if="(bucket.counts.cli ?? 0) > 0">CLI {{ bucket.counts.cli }}</span>
      </div>
    </div>

    <div class="md3e-card md3e-card--shape-xl metric-bento-card">
      <div class="metric-head">
        <span class="metric-label">累计问答轮次</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ activeTotals.turns.toLocaleString() }}
      </div>
    </div>

    <div class="md3e-card md3e-card--shape-xl metric-bento-card">
      <div class="metric-head">
        <span class="metric-label">Token 总消耗</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ formatCompactTokens(activeTotals.tokens) }}
      </div>
      <div v-if="activeTotals.thoughtTokens > 0" class="metric-token-bar-row">
        <div class="md3e-progress md3e-progress--tone-tertiary metric-progress">
          <div
            class="md3e-progress-fill"
            :style="{ flexBasis: `${Math.max(4, thoughtSharePct)}%` }"
          />
          <div class="md3e-progress-track">
            <span class="md3e-progress-stop" />
          </div>
        </div>
        <div class="metric-sub md3e-tabular">
          思考占比 {{ thoughtSharePct }}%
        </div>
      </div>
      <div
        v-else-if="activeTotals.tokens >= 10_000_000"
        class="metric-sub md3e-tabular"
      >
        累计 {{ activeTotals.tokens.toLocaleString() }}
      </div>
    </div>

    <div
      v-if="plugin.capabilities.supportsWorkspaceCwd"
      class="md3e-card md3e-card--shape-xl metric-bento-card"
    >
      <div class="metric-head">
        <span class="metric-label">关联工作区</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ workspaceCount }}
      </div>
      <div v-if="totalToolCalls > 0" class="metric-sub md3e-tabular">
        工具调用 {{ totalToolCalls.toLocaleString() }} 步
      </div>
    </div>

    <div
      v-else-if="plugin.capabilities.supportsGrounding"
      class="md3e-card md3e-card--shape-xl metric-bento-card"
    >
      <div class="metric-head">
        <span class="metric-label">联网溯源次数</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ activeTotals.groundingReplies.toLocaleString() }}
      </div>
    </div>

    <div
      v-else-if="plugin.capabilities.supportsToolCalls"
      class="md3e-card md3e-card--shape-xl metric-bento-card"
    >
      <div class="metric-head">
        <span class="metric-label">工具操作步数</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ totalToolCalls.toLocaleString() }}
      </div>
    </div>

    <div
      v-else
      class="md3e-card md3e-card--shape-xl metric-bento-card"
    >
      <div class="metric-head">
        <span class="metric-label">含思考会话</span>
      </div>
      <div class="metric-number md3e-tabular md3e-emphasis-display">
        {{ thoughtConversations.toLocaleString() }}
      </div>
    </div>
  </div>
</template>
