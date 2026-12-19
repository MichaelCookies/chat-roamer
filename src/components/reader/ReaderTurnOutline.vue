<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { UiButton, UiNavItem, UiSearchInput } from "../ui";
import type { TocTurnItem } from "./ReaderFloatingDock.vue";

const props = defineProps<{
  userTurns: TocTurnItem[];
  activeTurn: number;
  totalTurns: number;
}>();

const emit = defineEmits<{
  scrollToTurn: [id: string, turnNumber: number];
}>();

const outlineQuery = ref("");
const listRef = ref<HTMLUListElement | null>(null);
const isPointerInside = ref(false);
const isDetached = ref(false);

let isProgrammaticListScroll = false;
let programmaticSyncTimer: ReturnType<typeof setTimeout> | null = null;

const filteredTurns = computed(() => {
  const q = outlineQuery.value.trim().toLowerCase();
  if (!q) return props.userTurns;
  if (/^\d+$/.test(q)) {
    return props.userTurns.filter((t) => String(t.turnNumber).includes(q));
  }
  return props.userTurns.filter(
    (t) => t.summary.toLowerCase().includes(q) || String(t.turnNumber).includes(q),
  );
});

function getTurnButton(turnNumber: number): HTMLElement | null {
  const listEl = listRef.value;
  if (!listEl) return null;
  return listEl.querySelector<HTMLElement>(`.reader-toc-link[data-turn-num="${turnNumber}"]`);
}

function isTurnVisibleInList(turnNumber: number, margin = 4): boolean {
  const listEl = listRef.value;
  const targetEl = getTurnButton(turnNumber);
  if (!listEl || !targetEl) return false;
  const elTop = targetEl.offsetTop;
  const elBottom = elTop + targetEl.offsetHeight;
  const viewTop = listEl.scrollTop;
  const viewBottom = viewTop + listEl.clientHeight;
  return elBottom > viewTop + margin && elTop < viewBottom - margin;
}

function scrollListProgrammatically(top: number) {
  const listEl = listRef.value;
  if (!listEl) return;
  const nextTop = Math.max(0, top);
  if (Math.abs(nextTop - listEl.scrollTop) < 1) return;
  isProgrammaticListScroll = true;
  listEl.dataset.programmaticScroll = "1";
  if (programmaticSyncTimer) clearTimeout(programmaticSyncTimer);
  listEl.scrollTop = nextTop;
  programmaticSyncTimer = setTimeout(() => {
    isProgrammaticListScroll = false;
    if (listRef.value) delete listRef.value.dataset.programmaticScroll;
    programmaticSyncTimer = null;
  }, 120);
}

function centerActiveTurn(force = false) {
  const listEl = listRef.value;
  const activeEl = getTurnButton(props.activeTurn);
  if (!listEl || !activeEl) return;
  const elTop = activeEl.offsetTop;
  const elBottom = elTop + activeEl.offsetHeight;
  const viewTop = listEl.scrollTop;
  const viewBottom = viewTop + listEl.clientHeight;
  if (force || elTop < viewTop + 16 || elBottom > viewBottom - 16) {
    scrollListProgrammatically(elTop - listEl.clientHeight / 2 + activeEl.offsetHeight / 2);
  }
}

function selectTurn(id: string, turnNumber: number) {
  isDetached.value = false;
  emit("scrollToTurn", id, turnNumber);
}

function recenterToActiveTurn() {
  isDetached.value = false;
  void nextTick(() => centerActiveTurn(true));
}

function handleQueryEnter() {
  const q = outlineQuery.value.trim();
  if (!q) return;
  if (/^\d+$/.test(q)) {
    const exact = props.userTurns.find((t) => t.turnNumber === Number(q));
    if (exact) {
      selectTurn(exact.id, exact.turnNumber);
      return;
    }
  }
  if (filteredTurns.value.length > 0) {
    const first = filteredTurns.value[0];
    selectTurn(first.id, first.turnNumber);
  }
}

function onListScroll() {
  if (isProgrammaticListScroll) return;
  if (!getTurnButton(props.activeTurn)) return;
  isDetached.value = !isTurnVisibleInList(props.activeTurn, 4);
}

function onOutlineCardWheel(event: WheelEvent) {
  if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
  const listEl = listRef.value;
  if (!listEl) return;
  const target = event.target instanceof Node ? event.target : null;
  const inList = Boolean(target && listEl.contains(target));
  const canScroll = listEl.scrollHeight > listEl.clientHeight + 1;

  if (!inList) {
    event.preventDefault();
    if (canScroll) {
      listEl.scrollBy({ top: event.deltaY, behavior: "auto" });
    }
    return;
  }

  const atTop = listEl.scrollTop <= 0;
  const atBottom = listEl.scrollTop + listEl.clientHeight >= listEl.scrollHeight - 1;
  if (!canScroll || (event.deltaY < 0 && atTop) || (event.deltaY > 0 && atBottom)) {
    event.preventDefault();
  }
}

watch(
  () => props.activeTurn,
  async (nextTurn, prevTurn) => {
    await nextTick();
    const listEl = listRef.value;
    if (!listEl) return;
    if (isDetached.value && isTurnVisibleInList(nextTurn, 12)) {
      isDetached.value = false;
    }
    if (isDetached.value || isPointerInside.value) return;

    const activeEl = getTurnButton(nextTurn);
    if (!activeEl) return;
    const isLargeJump = prevTurn === undefined || Math.abs(nextTurn - prevTurn) > 8;
    if (isLargeJump) {
      centerActiveTurn(true);
      return;
    }
    const elTop = activeEl.offsetTop;
    const elBottom = elTop + activeEl.offsetHeight;
    const viewTop = listEl.scrollTop;
    const viewBottom = viewTop + listEl.clientHeight;
    const margin = 28;
    if (elTop < viewTop + margin) {
      scrollListProgrammatically(elTop - margin);
    } else if (elBottom > viewBottom - margin) {
      scrollListProgrammatically(elBottom - listEl.clientHeight + margin);
    }
  },
);

let syncedConversationFirstId = "";
watch(
  () => (props.userTurns.length > 0 ? props.userTurns[0].id : ""),
  (firstId) => {
    if (!firstId || firstId === syncedConversationFirstId) return;
    syncedConversationFirstId = firstId;
    isDetached.value = false;
    outlineQuery.value = "";
    centerActiveTurn(true);
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (!isDetached.value) centerActiveTurn(true);
      });
    }
  },
  { immediate: true, flush: "post" },
);

onBeforeUnmount(() => {
  if (programmaticSyncTimer) {
    clearTimeout(programmaticSyncTimer);
    programmaticSyncTimer = null;
  }
  if (listRef.value) delete listRef.value.dataset.programmaticScroll;
});
</script>

<template>
  <aside
    v-if="userTurns.length > 0"
    class="reader-outline-aside"
    aria-label="提问轮次大纲"
  >
    <nav
      class="reader-outline-card"
      @mouseenter="isPointerInside = true"
      @mouseleave="isPointerInside = false"
      @wheel="onOutlineCardWheel"
    >
      <div class="reader-outline-head">
        <span class="reader-outline-title">轮次大纲</span>
        <UiButton
          variant="bare"
          class="reader-outline-count md3e-tabular"
          :class="{ 'is-detached': isDetached }"
          :title="isDetached ? '定位到当前阅读轮次' : undefined"
          @click="recenterToActiveTurn"
        >
          {{ activeTurn }} / {{ totalTurns }}
        </UiButton>
      </div>

      <div v-if="userTurns.length >= 5" class="reader-outline-search">
        <UiSearchInput
          v-model="outlineQuery"
          variant="outline"
          placeholder="筛选或输入轮次号..."
          @keydown.enter.prevent="handleQueryEnter"
        />
      </div>

      <ul
        ref="listRef"
        class="reader-toc-list reader-outline-list"
        @scroll="onListScroll"
      >
        <li v-for="t in filteredTurns" :key="t.id">
          <UiNavItem
            variant="outline"
            :active="activeTurn === t.turnNumber"
            :data-turn-num="t.turnNumber"
            :title="`#${t.turnNumber} ${t.summary}`"
            @click="selectTurn(t.id, t.turnNumber)"
          >
            <span class="reader-toc-num md3e-tabular">#{{ t.turnNumber }}</span>
            <span class="reader-toc-text">{{ t.summary }}</span>
          </UiNavItem>
        </li>
        <li v-if="filteredTurns.length === 0" class="reader-toc-empty">
          无匹配轮次
        </li>
      </ul>
    </nav>
  </aside>
</template>
