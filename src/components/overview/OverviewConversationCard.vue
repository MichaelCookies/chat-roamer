<script setup lang="ts">
import { RouterLink } from "vue-router";
import { isScratchConversation } from "../../../shared/scratch-workspace";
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

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}

function formatCwdShort(item: ConversationSummary): string {
  if (isScratchConversation(item)) return "无工程（临时对话）";
  const cwd = item.cwd;
  if (!cwd) return "";
  return cwd.length <= 44 ? cwd : `…${cwd.slice(-42)}`;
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
            :size="18"
            :style="item.meta.starred ? { color: 'var(--m3-primary)' } : { opacity: 0.72 }"
          />
        </button>
      </div>

      <div
        v-if="item.cwd || item.isScratchWorkspace || item.gitBranch"
        class="codex-cwd-line"
        :class="{ 'is-scratch': isScratchConversation(item) }"
        :title="isScratchConversation(item) ? '不绑定本地代码仓库的临时会话' : (item.cwd || item.gitBranch)"
      >
        <template v-if="item.cwd || item.isScratchWorkspace">
          <AppIcon :name="isScratchConversation(item) ? 'chat' : 'folder'" :size="14" style="flex-shrink: 0" />
          <span>{{ formatCwdShort(item) }}</span>
        </template>
        <template v-if="item.gitBranch">
          <span v-if="item.cwd || item.isScratchWorkspace" class="reader-meta-divider" />
          <AppIcon name="branch" :size="13" style="flex-shrink: 0" />
          <span style="flex-shrink: 0">{{ item.gitBranch }}</span>
        </template>
      </div>

      <p v-if="item.preview" class="conversation-card-preview">{{ item.preview }}</p>

      <div
        v-if="item.storageProfileLabel || item.archived || (item.threadKind && item.threadKind !== 'user') || item.meta.tags.length > 0"
        class="conversation-card-meta"
      >
        <span v-if="item.storageProfileLabel" class="md3e-badge md3e-badge--tone-secondary md3e-badge--shape-soft">
          {{ item.storageProfileLabel }}
        </span>
        <span v-if="item.archived" class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft">
          已归档
        </span>
        <span v-if="item.threadKind && item.threadKind !== 'user'" class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft">
          {{ item.threadKindLabel || (item.threadKind === "guardian" ? "Guardian 审查" : "子代理") }}
        </span>
        <span
          v-for="tag in item.meta.tags.slice(0, 3)"
          :key="tag"
          class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft"
        >
          #{{ tag }}
        </span>
      </div>
    </div>

    <footer class="conversation-card-footer md3e-tabular">
      <span style="display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap">
        <span>{{ formatDateRange(item.startedAt, item.endedAt, item.updatedAt).text }}</span>
        <template v-if="progress">
          <span class="reader-meta-divider" />
          <span style="font-weight: 600; color: var(--m3-primary)">上次读到 {{ progress.turnNumber }} 轮</span>
        </template>
      </span>
      <span style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
        <span>{{ item.stats.turnCount.toLocaleString() }} 轮</span>
        <template v-if="item.stats.totalTokens > 0">
          <span class="reader-meta-divider" />
          <span>{{ formatCompactTokens(item.stats.totalTokens) }} Token</span>
        </template>
      </span>
    </footer>
  </RouterLink>
</template>
