<script setup lang="ts">
import { computed, ref } from "vue";
import type { ConversationSummary, Harness } from "../../../shared/types";
import { useSourcesStore } from "../../stores/sources";
import AppIcon from "../AppIcon.vue";
import PluginIcon from "../PluginIcon.vue";
import type { CollabSide } from "./types";

const props = defineProps<{
  collaborativeIds: string[];
  candidates: ConversationSummary[];
  selectedPartnerKey: string;
  plannedStandbySide: CollabSide | null;
  plannedMasterSide: CollabSide | null;
  currentCwd?: string;
}>();

const emit = defineEmits<{
  "update:selectedPartnerKey": [key: string];
  swapRoles: [];
}>();

const sources = useSourcesStore();
const filterSource = ref<"all" | Harness>("all");
const searchQuery = ref("");
const partnersExpanded = ref(false);

function convKey(source: string, id: string): string {
  return `${source}::${id.toLowerCase()}`;
}

function normalizeCwdKey(raw?: string): string {
  return raw ? raw.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() : "";
}

function sameCwdAsCurrent(item: ConversationSummary): boolean {
  const a = normalizeCwdKey(props.currentCwd);
  const b = normalizeCwdKey(item.cwd);
  return Boolean(a && b && a === b);
}

const filteredPartners = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return props.candidates
    .filter((item) => {
      if (filterSource.value !== "all" && item.source !== filterSource.value) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.preview.toLowerCase().includes(q) ||
        (item.cwd || "").toLowerCase().includes(q)
      );
    })
    .slice(0, 40);
});

const visiblePartners = computed(() =>
  partnersExpanded.value || searchQuery.value.trim() ? filteredPartners.value : filteredPartners.value.slice(0, 5),
);
</script>

<template>
  <section style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-width: 0">
    <div
      style="padding: 12px 14px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
    >
      <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; flex: 1 1 0; font-size: 12.5px">
        <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
          <span style="color: var(--m3-primary); font-weight: 600; flex-shrink: 0">待命接活方</span>
          <template v-if="plannedStandbySide">
            <PluginIcon :plugin-id="plannedStandbySide.source" :size="14" style="flex-shrink: 0" />
            <strong style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ plannedStandbySide.title }}
            </strong>
          </template>
          <span v-else style="color: var(--m3-on-surface-variant)">请先在下方选择伙伴对话</span>
        </div>
        <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
          <span style="color: var(--m3-on-surface-variant); font-weight: 600; flex-shrink: 0">主控派活方</span>
          <template v-if="plannedMasterSide">
            <PluginIcon :plugin-id="plannedMasterSide.source" :size="14" style="flex-shrink: 0" />
            <span style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ plannedMasterSide.title }}
            </span>
          </template>
          <span v-else style="color: var(--m3-on-surface-variant)">请先在下方选择伙伴对话</span>
        </div>
      </div>
      <button type="button" class="reader-text-trigger" style="flex-shrink: 0" @click="emit('swapRoles')">
        <AppIcon name="swap" :size="15" />
        <span>互换角色</span>
      </button>
    </div>

    <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
      <div class="md3e-connected-group" role="group" aria-label="按伙伴来源筛选">
        <button
          type="button"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': filterSource === 'all' }"
          :aria-pressed="filterSource === 'all'"
          @click="filterSource = 'all'"
        >
          全部
        </button>
        <button
          v-for="h in collaborativeIds"
          :key="h"
          type="button"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': filterSource === h }"
          :aria-pressed="filterSource === h"
          @click="filterSource = h"
        >
          <PluginIcon :plugin-id="h" :size="13" />
          <span>{{ sources.getPluginLabel(h) }}</span>
        </button>
      </div>
      <input
        v-model="searchQuery"
        type="search"
        class="md3e-input"
        style="max-width: 220px; min-height: 34px; padding: 6px 12px; font-size: 12.5px"
        placeholder="搜索伙伴对话或工作区…"
      />
    </div>

    <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0">
      <div
        v-if="filteredPartners.length === 0"
        style="padding: 20px; text-align: center; font-size: 12.5px; color: var(--m3-on-surface-variant); border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low)"
      >
        未找到可用的本地助手对话
      </div>
      <button
        v-for="item in visiblePartners"
        :key="convKey(item.source, item.id)"
        type="button"
        class="md3e-selectable"
        :class="{ 'is-selected': selectedPartnerKey === convKey(item.source, item.id) }"
        style="min-width: 0; width: 100%; flex-shrink: 0; padding: 10px 12px; border-radius: var(--m3-shape-md); text-align: left; display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px"
        @click="emit('update:selectedPartnerKey', convKey(item.source, item.id))"
      >
        <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0">
          <span style="display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 0; overflow: hidden">
            <PluginIcon :plugin-id="item.source" :size="14" style="flex-shrink: 0" />
            <strong style="font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ item.title }}
            </strong>
          </span>
          <span
            v-if="sameCwdAsCurrent(item)"
            style="font-size: 11.5px; color: var(--m3-primary); font-weight: 600; flex-shrink: 0"
          >
            同项目文件夹
          </span>
        </div>
        <span
          v-if="item.cwd"
          style="font-size: 11.5px; color: var(--m3-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
        >
          {{ item.cwd }}
        </span>
      </button>
      <button
        v-if="!searchQuery.trim() && filteredPartners.length > 5"
        type="button"
        class="reader-text-trigger"
        style="justify-self: start; margin-top: 2px"
        @click="partnersExpanded = !partnersExpanded"
      >
        {{ partnersExpanded ? "收起较早对话" : `展开其余 ${filteredPartners.length - 5} 条对话` }}
      </button>
    </div>
  </section>
</template>
