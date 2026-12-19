<script setup lang="ts">
import type { SourcePluginSummary } from "../../../shared/types";
import { UiButton, UiCheckbox, UiFileTrigger, UiIcon, UiIconButton, UiNavItem } from "../ui";

export interface WorkspaceRailGroup {
  id: string;
  label: string;
  fullPath: string;
  count: number;
  hasAlias?: boolean;
}

defineProps<{
  plugin: SourcePluginSummary;
  profileGroups: WorkspaceRailGroup[];
  selectedProfile: string;
  workspaceGroups: WorkspaceRailGroup[];
  selectedWorkspace: string;
  filterMode: string;
  activeCount: number;
  starredCount: number;
  thoughtCount: number;
  groundingCount: number;
  attachmentCount: number;
  notedCount: number;
  archivedCount: number;
  internalCount: number;
  hasAnyThoughts: boolean;
  hasAnyGrounding: boolean;
  hasAnyAttachments: boolean;
  hasAnyNotes: boolean;
  allTags: string[];
  includeCli: boolean;
  cliCount: number;
  refreshing?: boolean;
}>();

const emit = defineEmits<{
  "update:selectedProfile": [profileId: string];
  "update:selectedWorkspace": [wsId: string];
  "update:filterMode": [mode: string];
  "update:includeCli": [val: boolean];
  openCreate: [];
  openDir: [];
  openLink: [];
  refresh: [];
  importFiles: [files: FileList];
  renameWorkspace: [group: WorkspaceRailGroup];
}>();

function onFilesChanged(files: FileList | null) {
  if (files && files.length > 0) {
    emit("importFiles", files);
  }
}
</script>

<template>
  <aside class="overview-rail" aria-label="对话操作与目录筛选">
    <div class="overview-rail-card">
      <div class="overview-rail-fixed-top">
        <div class="overview-rail-actions">
          <UiButton
            v-if="plugin.capabilities.supportsCreateConversation"
            variant="filled"
            size="sm"
            class="overview-rail-create-btn"
            @click="emit('openCreate')"
          >
            <UiIcon name="plus" :size="16" />
            <span>新建对话</span>
          </UiButton>

          <div class="overview-rail-quick-grid">
            <UiButton
              variant="ghost"
              class="overview-rail-quick-btn"
              :disabled="refreshing"
              @click="emit('refresh')"
            >
              <UiIcon
                name="refresh"
                :size="14"
                :class="{ 'reader-refresh-icon is-spinning-inline': refreshing }"
              />
              <span>{{ refreshing ? "扫描中" : "刷新" }}</span>
            </UiButton>

            <UiButton
              variant="ghost"
              class="overview-rail-quick-btn"
              @click="emit('openDir')"
            >
              <UiIcon name="tune" :size="14" />
              <span>切换目录</span>
            </UiButton>

            <UiButton
              v-if="plugin.capabilities.supportsDeepLink"
              variant="ghost"
              class="overview-rail-quick-btn"
              @click="emit('openLink')"
            >
              <UiIcon name="link" :size="14" />
              <span>链接直达</span>
            </UiButton>

            <UiFileTrigger
              v-if="plugin.capabilities.supportsClientFileImport"
              multiple
              @change="onFilesChanged"
            >
              <template #default="{ open }">
                <UiButton
                  variant="ghost"
                  class="overview-rail-quick-btn"
                  @click="open()"
                >
                  <UiIcon name="upload" :size="14" />
                  <span>载入文件</span>
                </UiButton>
              </template>
            </UiFileTrigger>
          </div>
        </div>

        <UiCheckbox
          v-if="plugin.capabilities.supportsCliScope"
          variant="compact-filter"
          :model-value="includeCli"
          class="overview-rail-cli-check filter-cli-checkbox"
          :class="{ 'is-checked': includeCli }"
          title="切换是否在统计与列表中包含 CLI 会话"
          @update:model-value="emit('update:includeCli', $event)"
        >
          <span class="overview-rail-item-label">{{ plugin.capabilities.cliScopeLabel || "包含 CLI 会话" }}</span>
          <span v-if="cliCount > 0" class="overview-rail-item-count md3e-tabular">{{ cliCount }}</span>
        </UiCheckbox>
      </div>

      <div class="overview-rail-scroll-body">
        <div
          v-if="profileGroups.length > 1"
          class="overview-rail-section"
        >
          <div class="overview-rail-caption">来源档案</div>
          <div class="overview-rail-list" role="listbox" aria-label="来源档案筛选">
            <UiNavItem
              v-for="prof in profileGroups"
              :key="prof.id"
              variant="rail"
              role="option"
              :aria-selected="selectedProfile === prof.id"
              :active="selectedProfile === prof.id"
              :title="prof.fullPath || prof.label"
              @click="
                emit(
                  'update:selectedProfile',
                  selectedProfile === prof.id && prof.id !== 'all' ? 'all' : prof.id,
                )
              "
            >
              <UiIcon
                :name="prof.id === 'all' ? 'list' : 'folder'"
                :size="15"
              />
              <span class="overview-rail-item-label">
                {{ prof.label }}
              </span>
              <span class="overview-rail-item-count md3e-tabular">{{ prof.count }}</span>
            </UiNavItem>
          </div>
        </div>

        <div
          v-if="plugin.capabilities.supportsWorkspaceCwd && workspaceGroups.length > 1"
          class="overview-rail-section"
        >
          <div class="overview-rail-caption">工作区目录</div>
          <div class="overview-rail-list" role="listbox" aria-label="工作区目录筛选">
            <div
              v-for="ws in workspaceGroups"
              :key="ws.id"
              class="overview-rail-row"
              :class="{ 'has-edit': ws.id !== 'all' && ws.id !== '__none__' }"
              role="presentation"
            >
              <UiNavItem
                variant="rail"
                role="option"
                :aria-selected="selectedWorkspace === ws.id"
                :active="selectedWorkspace === ws.id"
                :title="ws.fullPath || ws.label"
                @click="
                  emit(
                    'update:selectedWorkspace',
                    selectedWorkspace === ws.id && ws.id !== 'all' ? 'all' : ws.id,
                  )
                "
              >
                <UiIcon
                  :name="ws.id === 'all' ? 'list' : ws.id === '__none__' ? 'chat' : 'folder'"
                  :size="15"
                />
                <span class="overview-rail-item-label">
                  {{ ws.label }}
                </span>
                <span class="overview-rail-item-count md3e-tabular">{{ ws.count }}</span>
              </UiNavItem>
              <UiIconButton
                v-if="ws.id !== 'all' && ws.id !== '__none__'"
                size="sm"
                class="overview-rail-edit-btn"
                :aria-label="ws.hasAlias ? '修改项目显示名称' : '设置项目显示名称'"
                :title="ws.hasAlias ? '修改项目显示名称' : '设置项目显示名称'"
                @click="emit('renameWorkspace', ws)"
              >
                <UiIcon name="edit" :size="14" />
              </UiIconButton>
            </div>
          </div>
        </div>

        <div class="overview-rail-section">
          <div class="overview-rail-caption">筛选范围</div>
          <div class="overview-rail-list">
            <UiNavItem
              variant="rail"
              :active="filterMode === 'all'"
              @click="emit('update:filterMode', 'all')"
            >
              <UiIcon name="chat" :size="15" />
              <span class="overview-rail-item-label">
                {{ plugin.capabilities.supportsArchivedScope ? "全部活跃" : "全部对话" }}
              </span>
              <span class="overview-rail-item-count md3e-tabular">{{ activeCount }}</span>
            </UiNavItem>

            <UiNavItem
              variant="rail"
              :active="filterMode === 'starred'"
              @click="emit('update:filterMode', filterMode === 'starred' ? 'all' : 'starred')"
            >
              <UiIcon name="star" :size="15" />
              <span class="overview-rail-item-label">已收藏</span>
              <span class="overview-rail-item-count md3e-tabular">{{ starredCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="hasAnyThoughts"
              variant="rail"
              :active="filterMode === 'thought'"
              @click="emit('update:filterMode', filterMode === 'thought' ? 'all' : 'thought')"
            >
              <UiIcon name="brain" :size="15" />
              <span class="overview-rail-item-label">含思考</span>
              <span class="overview-rail-item-count md3e-tabular">{{ thoughtCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="hasAnyGrounding"
              variant="rail"
              :active="filterMode === 'grounding'"
              @click="emit('update:filterMode', filterMode === 'grounding' ? 'all' : 'grounding')"
            >
              <UiIcon name="web" :size="15" />
              <span class="overview-rail-item-label">含联网</span>
              <span class="overview-rail-item-count md3e-tabular">{{ groundingCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="hasAnyAttachments"
              variant="rail"
              :active="filterMode === 'attachment'"
              @click="emit('update:filterMode', filterMode === 'attachment' ? 'all' : 'attachment')"
            >
              <UiIcon name="image" :size="15" />
              <span class="overview-rail-item-label">含附件</span>
              <span class="overview-rail-item-count md3e-tabular">{{ attachmentCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="hasAnyNotes"
              variant="rail"
              :active="filterMode === 'noted'"
              @click="emit('update:filterMode', filterMode === 'noted' ? 'all' : 'noted')"
            >
              <UiIcon name="document" :size="15" />
              <span class="overview-rail-item-label">有批注</span>
              <span class="overview-rail-item-count md3e-tabular">{{ notedCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="archivedCount > 0"
              variant="rail"
              :active="filterMode === 'archived'"
              @click="emit('update:filterMode', filterMode === 'archived' ? 'all' : 'archived')"
            >
              <UiIcon name="archive" :size="15" />
              <span class="overview-rail-item-label">已归档</span>
              <span class="overview-rail-item-count md3e-tabular">{{ archivedCount }}</span>
            </UiNavItem>

            <UiNavItem
              v-if="internalCount > 0"
              variant="rail"
              :active="filterMode === 'internal'"
              @click="emit('update:filterMode', filterMode === 'internal' ? 'all' : 'internal')"
            >
              <UiIcon name="branch" :size="15" />
              <span class="overview-rail-item-label">子代理 / 审查</span>
              <span class="overview-rail-item-count md3e-tabular">{{ internalCount }}</span>
            </UiNavItem>
          </div>
        </div>

        <div v-if="allTags.length > 0" class="overview-rail-section">
          <div class="overview-rail-caption">标签</div>
          <div class="overview-rail-list">
            <UiNavItem
              v-for="tag in allTags"
              :key="tag"
              variant="rail"
              :active="filterMode === `tag:${tag}`"
              @click="emit('update:filterMode', filterMode === `tag:${tag}` ? 'all' : `tag:${tag}`)"
            >
              <span class="overview-rail-item-label">#{{ tag }}</span>
            </UiNavItem>
          </div>
        </div>
      </div>
    </div>
  </aside>
</template>
