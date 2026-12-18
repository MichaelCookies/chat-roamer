<script setup lang="ts">
import { ref } from "vue";
import type { SourcePluginSummary } from "../../../shared/types";
import AppIcon from "../AppIcon.vue";

export interface WorkspaceRailGroup {
  id: string;
  label: string;
  fullPath: string;
  count: number;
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
}>();

const fileInputRef = ref<HTMLInputElement | null>(null);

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
  <aside class="overview-rail" aria-label="对话操作与目录筛选">
    <div class="overview-rail-card">
      <div class="overview-rail-fixed-top">
        <div class="overview-rail-actions">
          <button
            v-if="plugin.capabilities.supportsCreateConversation"
            type="button"
            class="md3e-btn md3e-btn--filled md3e-btn--sm overview-rail-create-btn"
            @click="emit('openCreate')"
          >
            <AppIcon name="plus" :size="16" />
            <span>新建对话</span>
          </button>

          <div class="overview-rail-quick-grid">
            <button
              type="button"
              class="reader-text-trigger overview-rail-quick-btn"
              :disabled="refreshing"
              @click="emit('refresh')"
            >
              <AppIcon
                name="refresh"
                :size="14"
                :class="{ 'reader-refresh-icon is-spinning-inline': refreshing }"
              />
              <span>{{ refreshing ? "扫描中" : "刷新" }}</span>
            </button>

            <button
              type="button"
              class="reader-text-trigger overview-rail-quick-btn"
              @click="emit('openDir')"
            >
              <AppIcon name="tune" :size="14" />
              <span>切换目录</span>
            </button>

            <button
              v-if="plugin.capabilities.supportsDeepLink"
              type="button"
              class="reader-text-trigger overview-rail-quick-btn"
              @click="emit('openLink')"
            >
              <AppIcon name="link" :size="14" />
              <span>链接直达</span>
            </button>

            <template v-if="plugin.capabilities.supportsClientFileImport">
              <button
                type="button"
                class="reader-text-trigger overview-rail-quick-btn"
                @click="triggerFileImport"
              >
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
          </div>
        </div>

        <label
          v-if="plugin.capabilities.supportsCliScope"
          class="filter-cli-checkbox overview-rail-cli-check"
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
          <span class="overview-rail-item-label">{{ plugin.capabilities.cliScopeLabel || "包含 CLI 会话" }}</span>
          <span v-if="cliCount > 0" class="overview-rail-item-count md3e-tabular">{{ cliCount }}</span>
        </label>
      </div>

      <div class="overview-rail-scroll-body">
        <div
          v-if="profileGroups.length > 1"
          class="overview-rail-section"
        >
        <div class="overview-rail-caption">来源档案</div>
        <div class="overview-rail-list" role="listbox" aria-label="来源档案筛选">
          <button
            v-for="prof in profileGroups"
            :key="prof.id"
            type="button"
            role="option"
            :aria-selected="selectedProfile === prof.id"
            class="overview-rail-item"
            :class="{ 'is-active': selectedProfile === prof.id }"
            :title="prof.fullPath || prof.label"
            @click="
              emit(
                'update:selectedProfile',
                selectedProfile === prof.id && prof.id !== 'all' ? 'all' : prof.id,
              )
            "
          >
            <AppIcon
              :name="prof.id === 'all' ? 'list' : 'folder'"
              :size="15"
            />
            <span class="overview-rail-item-label">
              {{ prof.label }}
            </span>
            <span class="overview-rail-item-count md3e-tabular">{{ prof.count }}</span>
          </button>
        </div>
      </div>

      <div
        v-if="plugin.capabilities.supportsWorkspaceCwd && workspaceGroups.length > 1"
        class="overview-rail-section"
      >
        <div class="overview-rail-caption">工作区目录</div>
        <div class="overview-rail-list" role="listbox" aria-label="工作区目录筛选">
          <button
            v-for="ws in workspaceGroups"
            :key="ws.id"
            type="button"
            role="option"
            :aria-selected="selectedWorkspace === ws.id"
            class="overview-rail-item"
            :class="{ 'is-active': selectedWorkspace === ws.id }"
            :title="ws.fullPath || ws.label"
            @click="
              emit(
                'update:selectedWorkspace',
                selectedWorkspace === ws.id && ws.id !== 'all' ? 'all' : ws.id,
              )
            "
          >
            <AppIcon
              :name="ws.id === 'all' ? 'list' : ws.id === '__none__' ? 'chat' : 'folder'"
              :size="15"
            />
            <span class="overview-rail-item-label">
              {{ ws.label }}
            </span>
            <span class="overview-rail-item-count md3e-tabular">{{ ws.count }}</span>
          </button>
        </div>
      </div>

      <div class="overview-rail-section">
        <div class="overview-rail-caption">筛选范围</div>
        <div class="overview-rail-list">
          <button
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'all' }"
            @click="emit('update:filterMode', 'all')"
          >
            <AppIcon name="chat" :size="15" />
            <span class="overview-rail-item-label">
              {{ plugin.capabilities.supportsArchivedScope ? "全部活跃" : "全部对话" }}
            </span>
            <span class="overview-rail-item-count md3e-tabular">{{ activeCount }}</span>
          </button>

          <button
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'starred' }"
            @click="emit('update:filterMode', filterMode === 'starred' ? 'all' : 'starred')"
          >
            <AppIcon name="star" :size="15" />
            <span class="overview-rail-item-label">已收藏</span>
            <span class="overview-rail-item-count md3e-tabular">{{ starredCount }}</span>
          </button>

          <button
            v-if="hasAnyThoughts"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'thought' }"
            @click="emit('update:filterMode', filterMode === 'thought' ? 'all' : 'thought')"
          >
            <AppIcon name="brain" :size="15" />
            <span class="overview-rail-item-label">含思考</span>
            <span class="overview-rail-item-count md3e-tabular">{{ thoughtCount }}</span>
          </button>

          <button
            v-if="hasAnyGrounding"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'grounding' }"
            @click="emit('update:filterMode', filterMode === 'grounding' ? 'all' : 'grounding')"
          >
            <AppIcon name="web" :size="15" />
            <span class="overview-rail-item-label">含联网</span>
            <span class="overview-rail-item-count md3e-tabular">{{ groundingCount }}</span>
          </button>

          <button
            v-if="hasAnyAttachments"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'attachment' }"
            @click="emit('update:filterMode', filterMode === 'attachment' ? 'all' : 'attachment')"
          >
            <AppIcon name="image" :size="15" />
            <span class="overview-rail-item-label">含附件</span>
            <span class="overview-rail-item-count md3e-tabular">{{ attachmentCount }}</span>
          </button>

          <button
            v-if="hasAnyNotes"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'noted' }"
            @click="emit('update:filterMode', filterMode === 'noted' ? 'all' : 'noted')"
          >
            <AppIcon name="document" :size="15" />
            <span class="overview-rail-item-label">有批注</span>
            <span class="overview-rail-item-count md3e-tabular">{{ notedCount }}</span>
          </button>

          <button
            v-if="archivedCount > 0"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'archived' }"
            @click="emit('update:filterMode', filterMode === 'archived' ? 'all' : 'archived')"
          >
            <AppIcon name="archive" :size="15" />
            <span class="overview-rail-item-label">已归档</span>
            <span class="overview-rail-item-count md3e-tabular">{{ archivedCount }}</span>
          </button>

          <button
            v-if="internalCount > 0"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === 'internal' }"
            @click="emit('update:filterMode', filterMode === 'internal' ? 'all' : 'internal')"
          >
            <AppIcon name="branch" :size="15" />
            <span class="overview-rail-item-label">子代理 / 审查</span>
            <span class="overview-rail-item-count md3e-tabular">{{ internalCount }}</span>
          </button>
        </div>
      </div>

      <div v-if="allTags.length > 0" class="overview-rail-section">
        <div class="overview-rail-caption">标签</div>
        <div class="overview-rail-list">
          <button
            v-for="tag in allTags"
            :key="tag"
            type="button"
            class="overview-rail-item"
            :class="{ 'is-active': filterMode === `tag:${tag}` }"
            @click="emit('update:filterMode', filterMode === `tag:${tag}` ? 'all' : `tag:${tag}`)"
          >
            <span class="overview-rail-item-label">#{{ tag }}</span>
          </button>
        </div>
      </div>
      </div>
    </div>
  </aside>
</template>
