<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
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

function handleQueryEnter() {
  const q = outlineQuery.value.trim();
  if (!q) return;
  if (/^\d+$/.test(q)) {
    const exact = props.userTurns.find((t) => t.turnNumber === Number(q));
    if (exact) {
      emit("scrollToTurn", exact.id, exact.turnNumber);
      return;
    }
  }
  if (filteredTurns.value.length > 0) {
    const first = filteredTurns.value[0];
    emit("scrollToTurn", first.id, first.turnNumber);
  }
}

watch(
  () => props.activeTurn,
  async () => {
    await nextTick();
    const listEl = listRef.value;
    if (!listEl) return;
    const activeEl = listEl.querySelector<HTMLElement>(".reader-toc-link.is-active");
    if (!activeEl) return;
    const elTop = activeEl.offsetTop;
    const elBottom = elTop + activeEl.offsetHeight;
    const viewTop = listEl.scrollTop;
    const viewBottom = viewTop + listEl.clientHeight;
    if (elTop < viewTop + 16 || elBottom > viewBottom - 16) {
      listEl.scrollTop = Math.max(0, elTop - listEl.clientHeight / 2 + activeEl.offsetHeight / 2);
    }
  },
);
</script>

<template>
  <aside
    v-if="userTurns.length > 0"
    class="reader-outline-aside"
    aria-label="提问轮次大纲"
  >
    <nav class="reader-outline-card">
      <div class="reader-outline-head">
        <span class="reader-outline-title">轮次大纲</span>
        <span class="reader-outline-count md3e-tabular">
          {{ activeTurn }} / {{ totalTurns }}
        </span>
      </div>

      <div v-if="userTurns.length >= 5" class="reader-outline-search">
        <input
          v-model="outlineQuery"
          type="search"
          class="md3e-input md3e-input--pill reader-outline-input"
          placeholder="筛选或输入轮次号..."
          @keydown.enter.prevent="handleQueryEnter"
        />
      </div>

      <ul ref="listRef" class="reader-toc-list reader-outline-list">
        <li v-for="t in filteredTurns" :key="t.id">
          <button
            type="button"
            class="reader-toc-link"
            :class="{ 'is-active': activeTurn === t.turnNumber }"
            :title="`#${t.turnNumber} ${t.summary}`"
            @click="emit('scrollToTurn', t.id, t.turnNumber)"
          >
            <span class="reader-toc-num md3e-tabular">#{{ t.turnNumber }}</span>
            <span class="reader-toc-text">{{ t.summary }}</span>
          </button>
        </li>
        <li v-if="filteredTurns.length === 0" class="reader-toc-empty">
          无匹配轮次
        </li>
      </ul>
    </nav>
  </aside>
</template>
