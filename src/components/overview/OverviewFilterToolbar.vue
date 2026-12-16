<script setup lang="ts">
import type { SourcePluginSummary } from "../../../shared/types";
import AppIcon from "../AppIcon.vue";
import AppSelectMenu, { type SelectMenuOption } from "../AppSelectMenu.vue";

defineProps<{
  plugin: SourcePluginSummary;
  filterMode: string;
  activeCount: number;
  archivedCount: number;
  internalCount: number;
  hasAnyThoughts: boolean;
  hasAnyGrounding: boolean;
  hasAnyAttachments: boolean;
  hasAnyNotes: boolean;
  allTags: string[];
  includeCli: boolean;
  cliCount: number;
  quickQuery: string;
  sortMode: string;
  sortOptions: SelectMenuOption[];
  sortOrder: string;
  sortOrderOptions: SelectMenuOption[];
  displayLimit: string;
  limitOptions: SelectMenuOption[];
}>();

const emit = defineEmits<{
  "update:filterMode": [mode: string];
  "update:includeCli": [val: boolean];
  "update:quickQuery": [val: string];
  "update:sortMode": [mode: string];
  "update:sortOrder": [order: string];
  "update:displayLimit": [val: string];
  quickEnter: [];
}>();
</script>

<template>
  <div class="filter-toolbar">
    <div class="filter-chips">
      <button type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'all' }" @click="emit('update:filterMode', 'all')">
        {{ plugin.capabilities.supportsArchivedScope ? "全部活跃" : "全部" }} ({{ activeCount }})
      </button>
      <button type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'starred' }" @click="emit('update:filterMode', 'starred')">
        <AppIcon name="star" :size="14" />
        已收藏
      </button>
      <button v-if="hasAnyThoughts" type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'thought' }" @click="emit('update:filterMode', 'thought')">
        <AppIcon name="brain" :size="14" />
        含思考
      </button>
      <button v-if="hasAnyGrounding" type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'grounding' }" @click="emit('update:filterMode', 'grounding')">
        <AppIcon name="web" :size="14" />
        含联网
      </button>
      <button v-if="hasAnyAttachments" type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'attachment' }" @click="emit('update:filterMode', 'attachment')">
        <AppIcon name="image" :size="14" />
        含附件
      </button>
      <button v-if="hasAnyNotes" type="button" class="md3e-chip" :class="{ 'is-active': filterMode === 'noted' }" @click="emit('update:filterMode', 'noted')">
        有批注
      </button>
      <button v-for="tag in allTags" :key="tag" type="button" class="md3e-chip" :class="{ 'is-active': filterMode === `tag:${tag}` }" @click="emit('update:filterMode', `tag:${tag}`)">
        #{{ tag }}
      </button>

      <span v-if="archivedCount > 0 || internalCount > 0" class="filter-divider" aria-hidden="true" />

      <button
        v-if="archivedCount > 0"
        type="button"
        class="md3e-chip"
        :class="{ 'is-active': filterMode === 'archived' }"
        title="查看已归档会话"
        @click="emit('update:filterMode', filterMode === 'archived' ? 'all' : 'archived')"
      >
        <AppIcon name="archive" :size="14" />
        已归档 ({{ archivedCount }})
      </button>

      <button
        v-if="internalCount > 0"
        type="button"
        class="md3e-chip"
        :class="{ 'is-active': filterMode === 'internal' }"
        title="默认隐藏的子代理与审查记录"
        @click="emit('update:filterMode', filterMode === 'internal' ? 'all' : 'internal')"
      >
        <AppIcon name="branch" :size="14" />
        子代理 / 审查 ({{ internalCount }})
      </button>
    </div>

    <div class="filter-controls">
      <label
        v-if="plugin.capabilities.supportsCliScope"
        class="filter-cli-checkbox"
        :class="{ 'is-checked': includeCli }"
        title="切换是否在统计与列表中包含 CLI 会话"
      >
        <input
          type="checkbox"
          class="filter-cli-checkbox-input"
          :checked="includeCli"
          @change="emit('update:includeCli', ($event.target as HTMLInputElement).checked)"
        />
        <span class="filter-cli-checkbox-box" aria-hidden="true">
          <AppIcon v-if="includeCli" name="check" :size="13" />
        </span>
        <span>{{ plugin.capabilities.cliScopeLabel || "包含 CLI 会话" }}</span>
        <span v-if="cliCount > 0" class="filter-cli-count md3e-tabular">({{ cliCount }})</span>
      </label>
      <div class="filter-search-box">
        <input
          :value="quickQuery"
          type="search"
          class="md3e-input md3e-input--pill"
          :placeholder="plugin.capabilities.supportsDeepLink ? '筛选标题、目录或粘贴链接...' : '按标题、标签或开篇过滤...'"
          @input="emit('update:quickQuery', ($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="emit('quickEnter')"
        />
      </div>
      <AppSelectMenu
        :model-value="sortMode"
        :options="sortOptions"
        variant="plain"
        align="right"
        label="排序方式"
        @update:model-value="emit('update:sortMode', String($event))"
      />
      <AppSelectMenu
        :model-value="sortOrder"
        :options="sortOrderOptions"
        variant="plain"
        align="right"
        label="新旧与升降序"
        @update:model-value="emit('update:sortOrder', String($event))"
      />
      <span class="reader-meta-divider" aria-hidden="true" />
      <AppSelectMenu
        :model-value="displayLimit"
        :options="limitOptions"
        variant="plain"
        align="right"
        label="显示记录数量"
        @update:model-value="emit('update:displayLimit', String($event))"
      />
    </div>
  </div>
</template>
