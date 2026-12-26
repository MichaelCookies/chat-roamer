<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { isScratchConversation } from "../../../shared/scratch-workspace";
import type {
  ConversationSummary,
  WorkbenchListItemStyle,
} from "../../../shared/types";
import {
  deduplicatePreviewAgainstTitle,
  formatClockTime,
} from "../../../shared/mail-display";
import { UiBadge, UiCard, UiIcon, UiIconButton } from "../ui";

const props = defineProps<{
  item: ConversationSummary;
  active: boolean;
  listItemStyle: WorkbenchListItemStyle;
  workspaceAlias?: string;
  hideWorkspaceTag?: boolean;
  canRename?: boolean;
}>();

const emit = defineEmits<{
  toggleStar: [source: string, id: string];
  rename: [item: ConversationSummary];
}>();

const shortWorkspace = computed(() => {
  if (isScratchConversation(props.item)) return "临时对话";
  if (props.workspaceAlias) return props.workspaceAlias;
  const raw = props.item.cwd?.trim().replace(/[\\/]+$/, "") || "";
  if (!raw) return "";
  const parts = raw.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) || raw;
});

const compactTime = computed(() =>
  formatClockTime(props.item.endedAt || props.item.updatedAt),
);

const compactTokens = computed(() => {
  const t = props.item.stats.totalTokens;
  if (!t || t <= 0) return "";
  if (t >= 1_000_000) return `${(t / 1_000_000).toFixed(1)}M`;
  if (t >= 1_000) return `${(t / 1_000).toFixed(1)}k`;
  return String(t);
});

const channelLabel = computed(() => {
  if (props.item.clientChannel === "cli") {
    return props.item.clientChannelLabel || "CLI";
  }
  if (props.listItemStyle === "agent-trajectory") {
    return props.item.clientChannelLabel || "IDE";
  }
  return "";
});

const distinctPreview = computed(() =>
  deduplicatePreviewAgainstTitle(props.item.title, props.item.preview),
);
</script>

<template>
  <UiCard
    :as="RouterLink"
    :to="`/read/${item.source}/${item.id}`"
    draggable="false"
    shape="md"
    interactive
    :selected="active"
    class="wb-session-item"
    :class="[
      `wb-session-item--${listItemStyle}`,
      { 'is-active': active },
    ]"
  >
    <div class="wb-session-head">
      <div class="wb-session-title-wrap">
        <UiBadge
          v-if="listItemStyle === 'agent-trajectory' && channelLabel"
          :tone="item.clientChannel === 'cli' ? 'secondary' : 'primary'"
          shape="soft"
        >
          {{ channelLabel }}
        </UiBadge>
        <span class="wb-session-title">{{ item.title }}</span>
      </div>

      <div class="wb-session-actions">
        <UiIconButton
          v-if="canRename"
          variant="ghost"
          size="xs"
          class="wb-session-action-btn wb-session-rename-btn"
          title="重命名对话"
          aria-label="重命名对话"
          @click.prevent.stop="emit('rename', item)"
        >
          <UiIcon name="edit" :size="13" />
        </UiIconButton>
        <UiIconButton
          variant="ghost"
          size="xs"
          class="wb-session-action-btn"
          :class="{ 'is-starred': item.meta.starred }"
          :tone="item.meta.starred ? 'primary' : 'neutral'"
          :title="item.meta.starred ? '取消收藏' : '收藏对话'"
          :aria-label="item.meta.starred ? '取消收藏' : '收藏对话'"
          @click.prevent.stop="emit('toggleStar', item.source, item.id)"
        >
          <UiIcon :name="item.meta.starred ? 'star' : 'star-outline'" :size="14" />
        </UiIconButton>
      </div>
    </div>

    <!-- editorial-card (AI Studio) 与 conversational (Claude) 显示精选摘要行 -->
    <p
      v-if="(listItemStyle === 'editorial-card' || listItemStyle === 'conversational') && distinctPreview"
      class="wb-session-preview"
      :class="{ 'is-two-line': listItemStyle === 'editorial-card' }"
    >
      {{ distinctPreview }}
    </p>

    <!-- compact-code (Codex) 与 agent-trajectory (Antigravity) 突出工程目录与分支 -->
    <div
      v-if="(!hideWorkspaceTag && shortWorkspace) || item.gitBranch"
      class="wb-session-code-meta"
    >
      <span v-if="!hideWorkspaceTag && shortWorkspace" class="wb-session-cwd">
        <UiIcon :name="isScratchConversation(item) ? 'chat' : 'folder'" :size="12" />
        <span>{{ shortWorkspace }}</span>
      </span>
      <span v-if="item.gitBranch" class="wb-session-branch">
        <UiIcon name="branch" :size="12" />
        <span>{{ item.gitBranch }}</span>
      </span>
    </div>

    <div class="wb-session-foot md3e-tabular">
      <div class="wb-session-foot-tags">
        <UiBadge
          v-if="listItemStyle === 'conversational' && channelLabel"
          tone="neutral"
          shape="soft"
        >
          {{ channelLabel }}
        </UiBadge>
        <UiBadge
          v-if="listItemStyle === 'editorial-card' && item.stats.thoughtCount > 0"
          tone="secondary"
          shape="soft"
        >
          思考
        </UiBadge>
        <UiBadge
          v-if="listItemStyle === 'editorial-card' && item.stats.groundingCount > 0"
          tone="primary"
          shape="soft"
        >
          溯源 {{ item.stats.groundingCount }}
        </UiBadge>
        <span v-if="compactTime" class="wb-session-time">{{ compactTime }}</span>
      </div>

      <div class="wb-session-foot-metrics">
        <span>{{ item.stats.turnCount }} 轮</span>
        <span
          v-if="listItemStyle === 'compact-code' && (item.stats.toolCallCount ?? 0) > 0"
        >
          {{ item.stats.toolCallCount }} 步
        </span>
        <span v-else-if="compactTokens">{{ compactTokens }} tok</span>
      </div>
    </div>
  </UiCard>
</template>
