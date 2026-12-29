<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useTheme } from "../../theme/plugin";
import { UiButton, UiFlyout, UiIcon, UiMenuItem, UiNavItem, UiSearchInput } from "../ui";
import type { TocTurnItem } from "./types";

export type { TocTurnItem };

const props = defineProps<{
  tocOpen: boolean;
  viewMenuOpen: boolean;
  userTurns: TocTurnItem[];
  activeTurn: number;
  totalTurns: number;
  hasToolCalls: boolean;
  hasThoughts: boolean;
  allToolsOpen: boolean;
  allThoughtsOpen: boolean;
  canScrollVertically: boolean;
  isAtTop: boolean;
  hasUpdates: boolean;
  isLocalAssistant: boolean;
  canCreateAny?: boolean;
  hasSelection?: boolean;
  queueSelection?: boolean;
  manualRefreshing: boolean;
  isDockHidden: boolean;
  composerOpen: boolean;
  tailPendingCount: number;
  hasRunningTask?: boolean;
  canStopRunningTask?: boolean;
}>();

const emit = defineEmits<{
  "update:tocOpen": [val: boolean];
  "update:viewMenuOpen": [val: boolean];
  scrollToTurn: [id: string, turnNumber: number];
  toggleTools: [];
  toggleThoughts: [];
  edgeJump: [];
  refreshNow: [];
  openCreateFromRef: [];
  toggleComposer: [];
  stopRunningTask: [];
}>();

const theme = useTheme();
const tocQuery = ref("");
const tocInputRef = ref<InstanceType<typeof UiSearchInput> | null>(null);
const tocListRef = ref<HTMLUListElement | null>(null);

const filteredUserTurns = computed(() => {
  const q = tocQuery.value.trim().toLowerCase();
  if (!q) return props.userTurns;
  if (/^\d+$/.test(q)) return props.userTurns.filter((t) => String(t.turnNumber).includes(q));
  return props.userTurns.filter((t) => t.summary.toLowerCase().includes(q) || String(t.turnNumber).includes(q));
});

function handleTocEnter() {
  const q = tocQuery.value.trim();
  if (!q) return;
  if (/^\d+$/.test(q)) {
    const exact = props.userTurns.find((t) => t.turnNumber === Number(q));
    if (exact) { emit("scrollToTurn", exact.id, exact.turnNumber); return; }
  }
  if (filteredUserTurns.value.length > 0) {
    const first = filteredUserTurns.value[0];
    emit("scrollToTurn", first.id, first.turnNumber);
  }
}

async function toggleToc() {
  const next = !props.tocOpen;
  emit("update:tocOpen", next);
  if (next) {
    emit("update:viewMenuOpen", false);
    tocQuery.value = "";
    await nextTick();
    tocInputRef.value?.focus({ preventScroll: true });
    const listEl = tocListRef.value;
    const activeEl = listEl?.querySelector<HTMLElement>(".reader-toc-link.is-active");
    if (listEl && activeEl) {
      listEl.scrollTop = Math.max(0, activeEl.offsetTop - listEl.clientHeight / 2 + activeEl.clientHeight / 2);
    }
  }
}

function toggleViewMenu() {
  const next = !props.viewMenuOpen;
  emit("update:viewMenuOpen", next);
  if (next) emit("update:tocOpen", false);
}

watch(() => props.tocOpen, (open) => { if (!open) tocQuery.value = ""; });
</script>

<template>
  <Transition name="md3e-popover">
    <nav v-if="tocOpen && userTurns.length > 0" aria-label="提问轮次目录" class="reader-toc-popover">
      <div class="reader-toc-header">
        <UiSearchInput
          ref="tocInputRef"
          v-model="tocQuery"
          variant="outline"
          input-class="reader-toc-input"
          placeholder="筛选或输入轮次号回车..."
          @keydown.enter.prevent="handleTocEnter"
        />
      </div>
      <ul ref="tocListRef" class="reader-toc-list">
        <li v-for="t in filteredUserTurns" :key="t.id">
          <UiNavItem
            variant="outline"
            :active="activeTurn === t.turnNumber"
            @click="emit('scrollToTurn', t.id, t.turnNumber)"
          >
            <span class="reader-toc-num md3e-tabular">#{{ t.turnNumber }}</span>
            <span class="reader-toc-text">{{ t.summary }}</span>
          </UiNavItem>
        </li>
        <li v-if="filteredUserTurns.length === 0" class="reader-toc-empty">无匹配轮次</li>
      </ul>
    </nav>
  </Transition>

  <div class="reader-floating-dock" data-ui-optic="dock" :class="{ 'is-dock-hidden': isDockHidden }">
    <div role="toolbar" aria-label="阅读视图工具栏" class="reader-floating-toolbar">
      <UiButton
        variant="text"
        tone="neutral"
        size="sm"
        class="reader-dock-toc-btn"
        :active="tocOpen"
        :disabled="userTurns.length === 0"
        @click="toggleToc"
      >
        <UiIcon name="list" :size="16" />
        <span class="md3e-tabular">轮次 ({{ activeTurn }}/{{ totalTurns }})</span>
      </UiButton>

      <UiFlyout
        :open="viewMenuOpen"
        direction="up"
        align="center"
        :surface-style="{ minWidth: '224px' }"
        @close="emit('update:viewMenuOpen', false)"
      >
        <template #anchor>
          <UiButton
            variant="text"
            tone="neutral"
            size="sm"
            :active="viewMenuOpen"
            :aria-expanded="viewMenuOpen"
            aria-haspopup="menu"
            @click.stop="toggleViewMenu"
          >
            <UiIcon name="eye" :size="16" />
            <span>显示</span>
            <UiIcon name="chevron-down" :size="14" />
          </UiButton>
        </template>
        <UiMenuItem
          role="menuitemcheckbox"
          :checked="theme.renderUserMarkdown.value"
          @click="theme.setRenderUserMarkdown(!theme.renderUserMarkdown.value); emit('update:viewMenuOpen', false)"
        >
          <UiIcon name="document" :size="16" />
          <span>用户消息 Markdown</span>
        </UiMenuItem>
        <UiMenuItem v-if="hasToolCalls" @click="emit('toggleTools'); emit('update:viewMenuOpen', false)">
          <UiIcon name="terminal" :size="16" />
          <span>{{ allToolsOpen ? "折叠全部工具操作" : "展开全部工具操作" }}</span>
        </UiMenuItem>
        <UiMenuItem v-if="hasThoughts" @click="emit('toggleThoughts'); emit('update:viewMenuOpen', false)">
          <UiIcon :name="allThoughtsOpen ? 'unfold-less' : 'unfold-more'" :size="16" />
          <span>{{ allThoughtsOpen ? "折叠全部思考过程" : "展开全部思考过程" }}</span>
        </UiMenuItem>
      </UiFlyout>

      <UiButton
        v-if="canScrollVertically && !(isAtTop && hasUpdates)"
        variant="text"
        tone="neutral"
        size="sm"
        class="reader-toolbar-icon-btn"
        :aria-label="isAtTop ? '回到底部' : '回到顶部'"
        @click="emit('edgeJump')"
      >
        <UiIcon :name="isAtTop ? 'arrow-down' : 'arrow-up'" :size="16" />
        <span class="reader-toolbar-tooltip" role="tooltip">{{ isAtTop ? "回到底部" : "回到顶部" }}</span>
      </UiButton>

      <UiButton
        v-if="isLocalAssistant"
        variant="text"
        tone="neutral"
        size="sm"
        class="reader-toolbar-icon-btn"
        :class="{ 'is-spinning': manualRefreshing }"
        :disabled="manualRefreshing"
        aria-label="刷新对话"
        @click="emit('refreshNow')"
      >
        <UiIcon name="refresh" :size="16" class="reader-refresh-icon" />
        <span class="reader-toolbar-tooltip" role="tooltip">{{ manualRefreshing ? "正在刷新" : "刷新对话" }}</span>
      </UiButton>
    </div>

    <div class="reader-dock-continuation">
      <UiButton
        v-if="hasRunningTask && canStopRunningTask !== false"
        variant="tonal"
        tone="danger"
        size="sm"
        @click="emit('stopRunningTask')"
      >
        <UiIcon name="close" :size="15" />
        <span>停止运行</span>
      </UiButton>

      <UiButton
        v-if="canCreateAny"
        variant="text"
        tone="neutral"
        size="sm"
        class="reader-dock-quote-btn"
        @mousedown="hasSelection && $event.preventDefault()"
        @click="emit('openCreateFromRef')"
      >
        <UiIcon name="plus" :size="15" />
        <span>{{ hasSelection ? "用选段新建对话" : "引用并新建对话" }}</span>
      </UiButton>

      <UiButton
        v-if="isLocalAssistant"
        variant="fab"
        class="reader-composer-trigger"
        @mousedown="hasSelection && $event.preventDefault()"
        :active="composerOpen"
        @click="emit('toggleComposer')"
      >
        <UiIcon name="send" :size="16" />
        <span v-if="hasSelection">{{ queueSelection || hasRunningTask ? "引用并排队" : "引用追问" }}</span>
        <span v-else>{{ hasRunningTask ? "排队继续提问" : "继续提问" }}</span>
        <span v-if="tailPendingCount > 0" class="reader-fab-badge">{{ tailPendingCount }}</span>
      </UiButton>
    </div>
  </div>
</template>
