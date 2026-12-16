<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import AppIcon from "../AppIcon.vue";

const props = defineProps<{
  modelValue: string;
  recentCwds: string[];
  disabled?: boolean;
}>();

const emit = defineEmits<{
  "update:modelValue": [val: string];
}>();

const mainTextRef = ref<HTMLElement | null>(null);
const mainExpanded = ref(false);
const mainOverflowing = ref(false);
const historyMenuOpen = ref(false);
const historyAnchorRef = ref<HTMLElement | null>(null);
const historyMenuRef = ref<HTMLElement | null>(null);
const menuExpanded = reactive<Record<string, boolean>>({});
const menuOverflowing = reactive<Record<string, boolean>>({});
const manualInputOpen = ref(false);
const manualDraft = ref("");
const rowButtonRefs = new Map<string, HTMLElement>();
let resizeObserver: ResizeObserver | null = null;

function setRowRef(pathValue: string, el: unknown) {
  if (el instanceof HTMLElement) {
    rowButtonRefs.set(pathValue, el);
  } else {
    rowButtonRefs.delete(pathValue);
  }
}

function measureMainOverflow() {
  const el = mainTextRef.value;
  if (!el) {
    mainOverflowing.value = false;
    return;
  }
  mainOverflowing.value = el.scrollWidth > el.clientWidth + 1;
}

function measureMenuOverflows() {
  for (const pathValue of props.recentCwds) {
    const el = rowButtonRefs.get(pathValue);
    if (!el) continue;
    menuOverflowing[pathValue] = el.scrollWidth > el.clientWidth + 1;
  }
}

function toggleMainExpanded() {
  mainExpanded.value = !mainExpanded.value;
  if (!mainExpanded.value) {
    void nextTick(measureMainOverflow);
  }
}

function toggleMenuRowExpanded(pathValue: string) {
  const next = !menuExpanded[pathValue];
  menuExpanded[pathValue] = next;
  if (!next) {
    void nextTick(measureMenuOverflows);
  }
}

async function toggleHistoryMenu() {
  if (props.disabled) return;
  const next = !historyMenuOpen.value;
  historyMenuOpen.value = next;
  if (next) {
    await nextTick();
    measureMenuOverflows();
  }
}

function selectCwd(pathValue: string) {
  mainExpanded.value = false;
  historyMenuOpen.value = false;
  manualInputOpen.value = false;
  emit("update:modelValue", pathValue);
}

async function pickOtherDirectory() {
  if (props.disabled) return;
  historyMenuOpen.value = false;
  const desktopPicker = window.archiveDesktop?.pickDirectory;
  if (desktopPicker) {
    const picked = await desktopPicker(props.modelValue || undefined);
    if (picked) {
      mainExpanded.value = false;
      emit("update:modelValue", picked);
    }
    return;
  }
  manualDraft.value = props.modelValue;
  manualInputOpen.value = !manualInputOpen.value;
}

function applyManualDraft() {
  const trimmed = manualDraft.value.trim();
  if (!trimmed) return;
  mainExpanded.value = false;
  manualInputOpen.value = false;
  emit("update:modelValue", trimmed);
}

function onPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (historyMenuOpen.value && historyAnchorRef.value && target && !historyAnchorRef.value.contains(target)) {
    historyMenuOpen.value = false;
  }
}

watch(
  () => props.modelValue,
  () => {
    mainExpanded.value = false;
    void nextTick(measureMainOverflow);
  },
);

watch(
  () => props.recentCwds,
  () => {
    if (historyMenuOpen.value) {
      void nextTick(measureMenuOverflows);
    }
  },
);

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown);
  if (typeof ResizeObserver !== "undefined" && mainTextRef.value) {
    resizeObserver = new ResizeObserver(() => {
      if (!mainExpanded.value) measureMainOverflow();
      if (historyMenuOpen.value) measureMenuOverflows();
    });
    resizeObserver.observe(mainTextRef.value);
  }
  void nextTick(measureMainOverflow);
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  document.removeEventListener("pointerdown", onPointerDown);
});
</script>

<template>
  <div style="display: flex; flex-direction: column; gap: 6px; width: 100%; min-width: 0">
    <div style="font-size: 12px; font-weight: 500; color: var(--m3-on-surface-variant)">工作目录</div>
    <div class="cwd-field-bar">
      <div class="cwd-path-group">
        <AppIcon name="folder" :size="15" style="margin-top: 2.5px; color: var(--m3-on-surface-variant); flex-shrink: 0" />
        <span
          ref="mainTextRef"
          class="cwd-path-text"
          :class="{ 'is-expanded': mainExpanded }"
          :title="mainOverflowing && !mainExpanded ? modelValue : undefined"
        >
          {{ modelValue || "尚未选择本地工作目录" }}
        </span>
        <button
          v-if="mainOverflowing || mainExpanded"
          type="button"
          class="md3e-icon-trigger"
          :class="{ 'is-open': mainExpanded }"
          style="width: 24px; height: 24px; margin-top: -2px"
          :title="mainExpanded ? '收起路径' : '展开完整路径'"
          :aria-label="mainExpanded ? '收起路径' : '展开完整路径'"
          @click="toggleMainExpanded"
        >
          <AppIcon name="chevron-down" :size="15" class="model-chevron-rot" />
        </button>
      </div>

      <div class="cwd-actions-group">
        <div v-if="recentCwds.length > 0" ref="historyAnchorRef" class="md3e-menu-anchor">
          <button
            type="button"
            class="reader-text-trigger"
            style="padding: 4px 8px; font-size: 12.5px"
            :disabled="disabled"
            :aria-expanded="historyMenuOpen"
            aria-haspopup="menu"
            @click.stop="toggleHistoryMenu"
          >
            <span>历史目录</span>
            <AppIcon name="chevron-down" :size="14" />
          </button>

          <Transition name="md3e-menu">
            <div v-if="historyMenuOpen" ref="historyMenuRef" class="md3e-menu-surface is-vue-transition cwd-history-menu" role="menu">
              <div
                v-for="itemPath in recentCwds"
                :key="itemPath"
                class="cwd-menu-row"
                :class="{ 'is-selected': itemPath === modelValue }"
              >
                <button
                  :ref="(el) => setRowRef(itemPath, el)"
                  type="button"
                  class="cwd-menu-select"
                  :class="{ 'is-expanded': Boolean(menuExpanded[itemPath]) }"
                  :title="menuOverflowing[itemPath] && !menuExpanded[itemPath] ? itemPath : undefined"
                  role="menuitemradio"
                  :aria-checked="itemPath === modelValue"
                  @click="selectCwd(itemPath)"
                >
                  {{ itemPath }}
                </button>
                <button
                  v-if="menuOverflowing[itemPath] || menuExpanded[itemPath]"
                  type="button"
                  class="md3e-icon-trigger"
                  :class="{ 'is-open': Boolean(menuExpanded[itemPath]) }"
                  style="width: 24px; height: 24px; margin-top: 4px; flex-shrink: 0"
                  :title="menuExpanded[itemPath] ? '收起' : '展开完整路径'"
                  @click.stop="toggleMenuRowExpanded(itemPath)"
                >
                  <AppIcon name="chevron-down" :size="14" class="model-chevron-rot" />
                </button>
              </div>
            </div>
          </Transition>
        </div>

        <button
          type="button"
          class="reader-text-trigger cwd-pick-trigger"
          :disabled="disabled"
          @click="pickOtherDirectory"
        >
          <AppIcon name="folder-plus" :size="15" />
          <span>选择其他目录</span>
        </button>
      </div>
    </div>

    <div v-if="manualInputOpen" style="display: flex; gap: 8px; align-items: center">
      <input
        v-model="manualDraft"
        type="text"
        class="md3e-input"
        style="padding: 7px 12px; font-size: 13px; font-family: var(--m3-font-mono)"
        placeholder="输入本地工作目录完整路径后回车…"
        @keydown.enter.prevent="applyManualDraft"
      />
      <button type="button" class="md3e-btn md3e-btn--tonal md3e-btn--sm" @click="applyManualDraft">使用该目录</button>
    </div>
  </div>
</template>
