<script setup lang="ts">
import { RouterLink } from "vue-router";
import type { ConversationSummary } from "../../../shared/types";
import { formatDateRange } from "../../lib/format";
import type { ReadingProgressEntry } from "../../lib/progress";
import AppIcon from "../AppIcon.vue";

defineProps<{
  item: ConversationSummary;
  progress: ReadingProgressEntry | null;
}>();

const emit = defineEmits<{
  toggleStar: [source: string, id: string];
}>();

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
</script>

<template>
  <RouterLink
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
          @click.prevent.stop="emit('toggleStar', item.source, item.id)"
        >
          <AppIcon
            :name="item.meta.starred ? 'star' : 'star-outline'"
            :size="19"
            :style="item.meta.starred ? { color: 'var(--m3-primary)' } : undefined"
          />
        </button>
      </div>

      <div class="conversation-card-meta">
        <span v-if="item.clientChannel === 'cli'" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
          <AppIcon name="terminal" :size="13" />
          {{ item.clientChannelLabel || "CLI" }}
        </span>
        <span v-if="item.archived" class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft">
          <AppIcon name="archive" :size="13" />
          已归档
        </span>
        <span v-if="item.threadKind && item.threadKind !== 'user'" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
          {{ item.threadKindLabel || (item.threadKind === "guardian" ? "Guardian 审查" : "子代理") }}
        </span>
        <span class="md3e-badge md3e-badge--tone-neutral md3e-tabular md3e-badge--shape-soft">
          {{ item.stats.turnCount }} 轮
        </span>
        <span class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft">
          {{ formatCompactTokens(item.stats.totalTokens) }} tok
        </span>
        <span v-if="(item.stats.toolCallCount ?? 0) > 0" class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft">
          <AppIcon name="terminal" :size="13" />
          {{ item.stats.toolCallCount }} 步工具
        </span>
        <span v-if="item.stats.thoughtCount > 0" class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft">
          <AppIcon name="brain" :size="13" />
          思考 {{ item.stats.thoughtCount }}/{{ item.stats.modelMessageCount }}
        </span>
        <span v-if="item.stats.groundingCount > 0" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
          <AppIcon name="web" :size="13" />
          联网 {{ item.stats.groundingCount }}
        </span>
        <span v-if="item.stats.attachmentCount > 0" class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft">
          <AppIcon name="image" :size="13" />
          附件 {{ item.stats.attachmentCount }}
        </span>
        <span v-if="item.gitBranch" class="md3e-badge md3e-badge--tone-secondary md3e-badge--mono md3e-badge--shape-soft">
          <AppIcon name="branch" :size="13" />
          {{ item.gitBranch }}
        </span>
        <span v-if="progress" class="md3e-badge md3e-badge--tone-primary md3e-badge--shape-soft md3e-tabular">
          读至第 {{ progress.turnNumber }} 轮
        </span>
        <span v-for="tag in item.meta.tags" :key="tag" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
          #{{ tag }}
        </span>
      </div>

      <div v-if="item.cwd" class="codex-cwd-line" :title="item.cwd">
        <AppIcon name="folder" :size="14" />
        <span>{{ formatCwdShort(item.cwd) }}</span>
      </div>

      <p v-if="item.preview" class="conversation-card-preview">{{ item.preview }}</p>
    </div>

    <div class="conversation-card-bottom">
      <div v-if="hasSplitTokens(item)" class="token-split-bar">
        <span v-if="item.stats.userTokens > 0" class="token-split-seg token-split-seg--user" :style="{ width: `${tokenSplitWidths(item).userPct}%` }" />
        <span v-if="item.stats.modelTokens > 0" class="token-split-seg token-split-seg--model" :style="{ width: `${tokenSplitWidths(item).modelPct}%` }" />
        <span v-if="item.stats.thoughtTokens > 0" class="token-split-seg token-split-seg--thought" :style="{ width: `${tokenSplitWidths(item).thoughtPct}%` }" />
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
</template>
