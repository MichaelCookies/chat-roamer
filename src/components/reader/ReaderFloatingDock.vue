<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useTheme } from "../../theme/plugin";
import AppIcon from "../AppIcon.vue";

export interface TocTurnItem {
  id: string;
  turnNumber: number;
  summary: string;
}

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
  manualRefreshing: boolean;
  isDockHidden: boolean;
  composerOpen: boolean;
  tailPendingCount: number;
}>();

const emit = defineEmits<{
  "update:tocOpen": [val: boolean];
  "update:viewMenuOpen": [val: boolean];
  scrollToTurn: [id: string, turnNumber: number];
  toggleTools: [];
  toggleThoughts: [];
  edgeJump: [];
  refreshNow: [];
  toggleComposer: [];
}>();

const theme = useTheme();
const tocQuery = ref("");
const tocInputRef = ref<HTMLInputElement | null>(null);
const tocListRef = ref<HTMLUListElement | null>(null);
const viewAnchorRef = ref<HTMLElement | null>(null);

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

function onPointerDown(event: PointerEvent) {
  if (props.viewMenuOpen && viewAnchorRef.value && event.target instanceof Node && !viewAnchorRef.value.contains(event.target)) {
    emit("update:viewMenuOpen", false);
  }
}

watch(() => props.tocOpen, (open) => { if (!open) tocQuery.value = ""; });
onMounted(() => document.addEventListener("pointerdown", onPointerDown));
onBeforeUnmount(() => document.removeEventListener("pointerdown", onPointerDown));
</script>

<template>
  <Transition name="md3e-popover">
    <nav v-if="tocOpen && userTurns.length > 0" aria-label="提问轮次目录" class="reader-toc-popover">
      <div class="reader-toc-header">
        <input
          ref="tocInputRef"
          v-model="tocQuery"
          type="search"
          class="md3e-input md3e-input--pill reader-toc-input"
          placeholder="筛选或输入轮次号回车..."
          @keydown.enter.prevent="handleTocEnter"
        />
      </div>
      <ul ref="tocListRef" class="reader-toc-list">
        <li v-for="t in filteredUserTurns" :key="t.id">
          <button type="button" class="reader-toc-link" :class="{ 'is-active': activeTurn === t.turnNumber }" @click="emit('scrollToTurn', t.id, t.turnNumber)">
            <span class="reader-toc-num">#{{ t.turnNumber }}</span>
            <span class="reader-toc-text">{{ t.summary }}</span>
          </button>
        </li>
        <li v-if="filteredUserTurns.length === 0" class="reader-toc-empty">无匹配轮次</li>
      </ul>
    </nav>
  </Transition>

  <div class="reader-floating-dock" :class="{ 'is-dock-hidden': isDockHidden }">
    <div role="toolbar" aria-label="阅读悬浮工具栏" class="reader-floating-toolbar">
      <button type="button" class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm reader-dock-toc-btn" :class="{ 'is-active': tocOpen }" :disabled="userTurns.length === 0" @click="toggleToc">
        <AppIcon name="list" :size="16" />
        <span class="md3e-tabular">轮次 ({{ activeTurn }}/{{ totalTurns }})</span>
      </button>

      <div ref="viewAnchorRef" class="md3e-menu-anchor">
        <button type="button" class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm" :class="{ 'is-active': viewMenuOpen }" :aria-expanded="viewMenuOpen" aria-haspopup="menu" @click.stop="toggleViewMenu">
          <AppIcon name="eye" :size="16" />
          <span>显示</span>
          <AppIcon name="chevron-down" :size="14" />
        </button>
        <Transition name="md3e-menu-up-contained">
          <div v-if="viewMenuOpen" class="md3e-menu-pos-up-center">
            <div class="md3e-menu-surface is-contained is-vue-transition" style="min-width: 224px" role="menu">
              <button type="button" class="md3e-menu-item" role="menuitemcheckbox" :aria-checked="theme.renderUserMarkdown.value" @click="theme.setRenderUserMarkdown(!theme.renderUserMarkdown.value); emit('update:viewMenuOpen', false)">
                <AppIcon name="document" :size="16" />
                <span>用户消息 Markdown</span>
                <AppIcon v-if="theme.renderUserMarkdown.value" name="check" :size="16" style="margin-inline-start: auto; color: var(--m3-primary)" />
              </button>
              <button v-if="hasToolCalls" type="button" class="md3e-menu-item" role="menuitem" @click="emit('toggleTools'); emit('update:viewMenuOpen', false)">
                <AppIcon name="terminal" :size="16" />
                <span>{{ allToolsOpen ? "折叠全部工具操作" : "展开全部工具操作" }}</span>
              </button>
              <button v-if="hasThoughts" type="button" class="md3e-menu-item" role="menuitem" @click="emit('toggleThoughts'); emit('update:viewMenuOpen', false)">
                <AppIcon :name="allThoughtsOpen ? 'unfold-less' : 'unfold-more'" :size="16" />
                <span>{{ allThoughtsOpen ? "折叠全部思考过程" : "展开全部思考过程" }}</span>
              </button>
            </div>
          </div>
        </Transition>
      </div>

      <button v-if="canScrollVertically && !(isAtTop && hasUpdates)" type="button" class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm reader-toolbar-icon-btn" :aria-label="isAtTop ? '回到底部' : '回到顶部'" @click="emit('edgeJump')">
        <AppIcon :name="isAtTop ? 'arrow-down' : 'arrow-up'" :size="16" />
        <span class="reader-toolbar-tooltip" role="tooltip">{{ isAtTop ? "回到底部" : "回到顶部" }}</span>
      </button>

      <button v-if="isLocalAssistant" type="button" class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm reader-toolbar-icon-btn" :class="{ 'is-spinning': manualRefreshing }" :disabled="manualRefreshing" aria-label="刷新对话" @click="emit('refreshNow')">
        <AppIcon name="refresh" :size="16" class="reader-refresh-icon" />
        <span class="reader-toolbar-tooltip" role="tooltip">{{ manualRefreshing ? "正在刷新" : "刷新对话" }}</span>
      </button>
    </div>

    <button v-if="isLocalAssistant" type="button" class="reader-floating-fab reader-composer-trigger" :class="{ 'is-active': composerOpen }" @click="emit('toggleComposer')">
      <AppIcon name="send" :size="16" />
      <span>继续提问</span>
      <span v-if="tailPendingCount > 0" class="reader-fab-badge">{{ tailPendingCount }}</span>
    </button>
  </div>
</template>
