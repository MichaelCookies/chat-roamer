<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { deduplicatePreviewAgainstTitle } from "../../../shared/mail-display";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import type { ConversationSummary } from "../../../shared/types";
import { formatDateRange } from "../../lib/format";
import type { ReadingProgressEntry } from "../../lib/progress";
import { UiBadge, UiCard, UiIcon, UiIconButton } from "../ui";

const props = defineProps<{
  item: ConversationSummary;
  progress: ReadingProgressEntry | null;
  workspaceAlias?: string;
  canRenameConversation?: boolean;
}>();

const distinctPreview = computed(() =>
  deduplicatePreviewAgainstTitle(props.item.title, props.item.preview),
);

const emit = defineEmits<{
  toggleStar: [source: string, id: string];
  renameConversation: [item: ConversationSummary];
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
  <UiCard
    :as="RouterLink"
    :to="`/read/${item.source}/${item.id}`"
    draggable="false"
    shape="xl"
    interactive
    class="conversation-card"
  >
    <div class="conversation-card-top">
      <div class="conversation-card-head">
        <h3 class="conversation-card-title">{{ item.title }}</h3>
        <div class="conversation-card-actions">
          <UiIconButton
            v-if="canRenameConversation"
            variant="surface"
            size="sm"
            class="conversation-card-edit"
            title="重命名对话"
            aria-label="重命名对话"
            @click.prevent.stop="emit('renameConversation', item)"
          >
            <UiIcon name="edit" :size="15" style="opacity: 0.78" />
          </UiIconButton>
          <UiIconButton
            variant="surface"
            size="sm"
            class="conversation-card-star"
            :title="item.meta.starred ? '取消收藏' : '收藏该对话'"
            :aria-label="item.meta.starred ? '取消收藏' : '收藏该对话'"
            @click.prevent.stop="emit('toggleStar', item.source, item.id)"
          >
            <UiIcon
              :name="item.meta.starred ? 'star' : 'star-outline'"
              :size="18"
              :style="item.meta.starred ? { color: 'var(--sys-primary)' } : { opacity: 0.72 }"
            />
          </UiIconButton>
        </div>
      </div>

      <div
        v-if="item.cwd || item.isScratchWorkspace || item.gitBranch"
        class="card-workspace-line"
        :class="{ 'is-scratch': isScratchConversation(item) }"
        :title="isScratchConversation(item) ? '不绑定本地代码仓库的临时会话' : (item.cwd || item.gitBranch)"
      >
        <template v-if="item.cwd || item.isScratchWorkspace">
          <UiIcon :name="isScratchConversation(item) ? 'chat' : 'folder'" :size="14" style="flex-shrink: 0" />
          <span>{{ isScratchConversation(item) ? formatCwdShort(item) : (workspaceAlias || formatCwdShort(item)) }}</span>
        </template>
        <template v-if="item.gitBranch">
          <span v-if="item.cwd || item.isScratchWorkspace" class="reader-meta-divider" />
          <UiIcon name="branch" :size="13" style="flex-shrink: 0" />
          <span style="flex-shrink: 0">{{ item.gitBranch }}</span>
        </template>
      </div>

      <p v-if="distinctPreview" class="conversation-card-preview">{{ distinctPreview }}</p>

      <div
        v-if="item.storageProfileLabel || item.archived || (item.threadKind && item.threadKind !== 'user') || item.meta.tags.length > 0"
        class="conversation-card-meta"
      >
        <UiBadge v-if="item.storageProfileLabel" tone="secondary" shape="soft">
          {{ item.storageProfileLabel }}
        </UiBadge>
        <UiBadge v-if="item.archived" tone="neutral" shape="soft">
          已归档
        </UiBadge>
        <UiBadge v-if="item.threadKind && item.threadKind !== 'user'" tone="neutral" shape="soft">
          {{ item.threadKindLabel || (item.threadKind === "guardian" ? "Guardian 审查" : "子代理") }}
        </UiBadge>
        <UiBadge
          v-for="tag in item.meta.tags.slice(0, 3)"
          :key="tag"
          tone="neutral"
          shape="soft"
        >
          #{{ tag }}
        </UiBadge>
      </div>
    </div>

    <footer class="conversation-card-footer ui-tabular">
      <span style="display: inline-flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap">
        <span>{{ formatDateRange(item.startedAt, item.endedAt, item.updatedAt).text }}</span>
        <template v-if="progress">
          <span class="reader-meta-divider" />
          <span style="font-weight: 600; color: var(--sys-primary)">上次读到 {{ progress.turnNumber }} 轮</span>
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
  </UiCard>
</template>
