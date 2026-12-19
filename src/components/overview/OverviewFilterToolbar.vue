<script setup lang="ts">
import { computed } from "vue";
import type { SourcePluginSummary } from "../../../shared/types";
import {
  UiButton,
  UiCheckbox,
  UiChip,
  UiFileTrigger,
  UiIcon,
  UiSearchInput,
  UiSelect,
  type SelectMenuOption,
} from "../ui";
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

function onFilesChanged(files: FileList | null) {
  if (files && files.length > 0) {
    emit("importFiles", files);
  }
}
</script>

<template>
  <div class="overview-toolbar-stack">
    <div class="overview-compact-actions overview-compact-only">
      <div class="overview-compact-actions-left">
        <UiButton
          v-if="plugin.capabilities.supportsCreateConversation"
          variant="filled"
          size="sm"
          @click="emit('openCreate')"
        >
          <UiIcon name="plus" :size="15" />
          <span>新建对话</span>
        </UiButton>

        <UiSelect
          v-if="profileGroups.length > 1"
          :model-value="selectedProfile"
          :options="profileSelectOptions"
          variant="pill"
          label="来源档案"
          @update:model-value="emit('update:selectedProfile', String($event))"
        />

        <UiSelect
          v-if="plugin.capabilities.supportsWorkspaceCwd && workspaceGroups.length > 1"
          :model-value="selectedWorkspace"
          :options="workspaceSelectOptions"
          variant="pill"
          label="工作区目录"
          @update:model-value="emit('update:selectedWorkspace', String($event))"
        />
      </div>

      <div class="overview-compact-actions-right">
        <UiButton variant="ghost" @click="emit('openDir')">
          <UiIcon name="tune" :size="14" />
          <span>切换目录</span>
        </UiButton>

        <UiFileTrigger
          v-if="plugin.capabilities.supportsClientFileImport"
          multiple
          @change="onFilesChanged"
        >
          <template #default="{ open }">
            <UiButton variant="ghost" @click="open()">
              <UiIcon name="upload" :size="14" />
              <span>载入文件</span>
            </UiButton>
          </template>
        </UiFileTrigger>

        <UiButton
          v-if="plugin.capabilities.supportsDeepLink"
          variant="ghost"
          @click="emit('openLink')"
        >
          <UiIcon name="link" :size="14" />
          <span>链接直达</span>
        </UiButton>

        <UiButton
          variant="ghost"
          :disabled="refreshing"
          @click="emit('refresh')"
        >
          <UiIcon name="refresh" :size="14" />
          <span>{{ refreshing ? "扫描中" : "刷新" }}</span>
        </UiButton>
      </div>
    </div>

    <div class="filter-toolbar">
      <div class="filter-chips overview-compact-only">
        <UiChip :active="filterMode === 'all'" @click="emit('update:filterMode', 'all')">
          {{ plugin.capabilities.supportsArchivedScope ? "全部活跃" : "全部" }} ({{ activeCount }})
        </UiChip>
        <UiChip :active="filterMode === 'starred'" @click="emit('update:filterMode', 'starred')">
          <UiIcon name="star" :size="14" />
          已收藏
        </UiChip>
        <UiChip v-if="hasAnyThoughts" :active="filterMode === 'thought'" @click="emit('update:filterMode', 'thought')">
          <UiIcon name="brain" :size="14" />
          含思考
        </UiChip>
        <UiChip v-if="hasAnyGrounding" :active="filterMode === 'grounding'" @click="emit('update:filterMode', 'grounding')">
          <UiIcon name="web" :size="14" />
          含联网
        </UiChip>
        <UiChip v-if="hasAnyAttachments" :active="filterMode === 'attachment'" @click="emit('update:filterMode', 'attachment')">
          <UiIcon name="image" :size="14" />
          含附件
        </UiChip>
        <UiChip v-if="hasAnyNotes" :active="filterMode === 'noted'" @click="emit('update:filterMode', 'noted')">
          有批注
        </UiChip>
        <UiChip v-for="tag in allTags" :key="tag" :active="filterMode === `tag:${tag}`" @click="emit('update:filterMode', `tag:${tag}`)">
          #{{ tag }}
        </UiChip>

        <span v-if="archivedCount > 0 || internalCount > 0" class="filter-divider" aria-hidden="true" />

        <UiChip
          v-if="archivedCount > 0"
          :active="filterMode === 'archived'"
          title="查看已归档会话"
          @click="emit('update:filterMode', filterMode === 'archived' ? 'all' : 'archived')"
        >
          <UiIcon name="archive" :size="14" />
          已归档 ({{ archivedCount }})
        </UiChip>

        <UiChip
          v-if="internalCount > 0"
          :active="filterMode === 'internal'"
          title="默认隐藏的子代理与审查记录"
          @click="emit('update:filterMode', filterMode === 'internal' ? 'all' : 'internal')"
        >
          <UiIcon name="branch" :size="14" />
          子代理 / 审查 ({{ internalCount }})
        </UiChip>
      </div>

      <div class="filter-search-box filter-search-box--wide">
        <UiSearchInput
          :model-value="quickQuery"
          variant="toolbar"
          :placeholder="plugin.capabilities.supportsDeepLink ? '筛选标题、目录或粘贴链接...' : '按标题、标签或开篇过滤...'"
          @update:model-value="emit('update:quickQuery', $event)"
          @keydown.enter.prevent="emit('quickEnter')"
        />
      </div>

      <div class="filter-controls">
        <UiCheckbox
          v-if="plugin.capabilities.supportsCliScope"
          variant="compact-filter"
          :model-value="includeCli"
          class="overview-compact-only"
          :class="{ 'is-checked': includeCli }"
          title="切换是否在统计与列表中包含 CLI 会话"
          @update:model-value="emit('update:includeCli', $event)"
        >
          <span>{{ plugin.capabilities.cliScopeLabel || "包含 CLI 会话" }}</span>
          <span v-if="cliCount > 0" class="filter-cli-count md3e-tabular">({{ cliCount }})</span>
        </UiCheckbox>

        <UiSelect
          :model-value="sortMode"
          :options="sortOptions"
          variant="plain"
          align="right"
          label="排序方式"
          @update:model-value="emit('update:sortMode', String($event))"
        />
        <UiSelect
          :model-value="sortOrder"
          :options="sortOrderOptions"
          variant="plain"
          align="right"
          label="新旧与升降序"
          @update:model-value="emit('update:sortOrder', String($event))"
        />
        <span class="reader-meta-divider" aria-hidden="true" />
        <UiSelect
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
