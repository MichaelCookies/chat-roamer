<script setup lang="ts">
import { computed, ref } from "vue";
import type { SourcePluginSummary } from "../../../shared/types";
import AppIcon from "../AppIcon.vue";
import AppSelectMenu, { type SelectMenuOption } from "../AppSelectMenu.vue";
import type { WorkspaceRailGroup } from "./OverviewFilterRail.vue";

const props = defineProps<{
  plugin: SourcePluginSummary;
  profileGroups: WorkspaceRailGroup[];
  selectedProfile: string;
  workspaceGroups: WorkspaceRailGroup[];
  selectedWorkspace: string;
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
  refreshing?: boolean;
}>();

const emit = defineEmits<{
  "update:selectedProfile": [profileId: string];
  "update:selectedWorkspace": [wsId: string];
  "update:filterMode": [mode: string];
  "update:includeCli": [val: boolean];
  "update:quickQuery": [val: string];
  "update:sortMode": [mode: string];
  "update:sortOrder": [order: string];
  "update:displayLimit": [val: string];
  quickEnter: [];
  openCreate: [];
  openDir: [];
  openLink: [];
  refresh: [];
  importFiles: [files: FileList];
}>();

const fileInputRef = ref<HTMLInputElement | null>(null);

const profileSelectOptions = computed<SelectMenuOption[]>(() =>
  props.profileGroups.map((prof) => ({
    value: prof.id,
    label: `${prof.label} (${prof.count})`,
  })),
);

const workspaceSelectOptions = computed<SelectMenuOption[]>(() =>
  props.workspaceGroups.map((ws) => ({
    value: ws.id,
    label: `${ws.label} (${ws.count})`,
  })),
);

function triggerFileImport() {
  fileInputRef.value?.click();
}

function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  if (input.files && input.files.length > 0) {
    emit("importFiles", input.files);
  }
  input.value = "";
}
</script>

<template>
  <div class="overview-toolbar-stack">
    <div class="overview-compact-actions overview-compact-only">
      <div class="overview-compact-actions-left">
        <button
          v-if="plugin.capabilities.supportsCreateConversation"
          type="button"
          class="md3e-btn md3e-btn--filled md3e-btn--sm"
          @click="emit('openCreate')"
        >
          <AppIcon name="plus" :size="15" />
          <span>新建对话</span>
        </button>

        <AppSelectMenu
          v-if="profileGroups.length > 1"
          :model-value="selectedProfile"
          :options="profileSelectOptions"
          variant="pill"
          label="来源档案"
          @update:model-value="emit('update:selectedProfile', String($event))"
        />

        <AppSelectMenu
          v-if="plugin.capabilities.supportsWorkspaceCwd && workspaceGroups.length > 1"
          :model-value="selectedWorkspace"
          :options="workspaceSelectOptions"
          variant="pill"
          label="工作区目录"
          @update:model-value="emit('update:selectedWorkspace', String($event))"
        />
      </div>

      <div class="overview-compact-actions-right">
        <button type="button" class="reader-text-trigger" @click="emit('openDir')">
          <AppIcon name="tune" :size="14" />
          <span>切换目录</span>
        </button>

        <template v-if="plugin.capabilities.supportsClientFileImport">
          <button type="button" class="reader-text-trigger" @click="triggerFileImport">
            <AppIcon name="upload" :size="14" />
            <span>载入文件</span>
          </button>
          <input
            ref="fileInputRef"
            type="file"
            multiple
            hidden
            @change="onFileSelected"
          />
        </template>

        <button
          v-if="plugin.capabilities.supportsDeepLink"
          type="button"
          class="reader-text-trigger"
          @click="emit('openLink')"
        >
          <AppIcon name="link" :size="14" />
          <span>链接直达</span>
        </button>

        <button
          type="button"
          class="reader-text-trigger"
          :disabled="refreshing"
          @click="emit('refresh')"
        >
          <AppIcon name="refresh" :size="14" />
          <span>{{ refreshing ? "扫描中" : "刷新" }}</span>
        </button>
      </div>
    </div>

    <div class="filter-toolbar">
      <div class="filter-chips overview-compact-only">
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

      <div class="filter-search-box filter-search-box--wide">
        <input
          :value="quickQuery"
          type="search"
          class="md3e-input md3e-input--pill"
          :placeholder="plugin.capabilities.supportsDeepLink ? '筛选标题、目录或粘贴链接...' : '按标题、标签或开篇过滤...'"
          @input="emit('update:quickQuery', ($event.target as HTMLInputElement).value)"
          @keydown.enter.prevent="emit('quickEnter')"
        />
      </div>

      <div class="filter-controls">
        <label
          v-if="plugin.capabilities.supportsCliScope"
          class="filter-cli-checkbox overview-compact-only"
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
  </div>
</template>
