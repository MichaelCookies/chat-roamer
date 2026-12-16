<script setup lang="ts">
import { ref } from "vue";
import type { SourcePluginSummary } from "../../../shared/types";
import { writeClipboard } from "../../lib/markdown";
import AppIcon from "../AppIcon.vue";

const props = defineProps<{
  plugin: SourcePluginSummary;
  archiveDir: string;
  activeCount: number;
  totalTurns: number;
  totalTokens: number;
  hasAnalytics: boolean;
  analyticsOpen: boolean;
  refreshing?: boolean;
  importNotice?: string;
}>();

const emit = defineEmits<{
  openCreate: [];
  openDir: [];
  openLink: [];
  refresh: [];
  importFiles: [files: FileList];
  toggleAnalytics: [];
}>();

const pathCopied = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

function copyPath() {
  const target = props.archiveDir || props.plugin.rootDir;
  if (!target) return;
  void writeClipboard(target).then(() => {
    pathCopied.value = true;
    setTimeout(() => {
      pathCopied.value = false;
    }, 1800);
  });
}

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

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}
</script>

<template>
  <section class="md3e-card md3e-card--shape-lg overview-top-bar">
    <div class="overview-top-main">
      <div class="overview-top-meta">
        <div
          v-if="activeCount > 0 || totalTurns > 0"
          class="overview-top-stats md3e-tabular"
        >
          <span><strong class="overview-stat-num">{{ activeCount.toLocaleString() }}</strong> 个会话</span>
          <span class="reader-meta-divider" />
          <span><strong class="overview-stat-num">{{ totalTurns.toLocaleString() }}</strong> 轮</span>
          <template v-if="totalTokens > 0">
            <span class="reader-meta-divider" />
            <span><strong class="overview-stat-num">{{ formatCompactTokens(totalTokens) }}</strong> Token</span>
          </template>
        </div>

        <div
          class="hero-path-slot"
          role="button"
          tabindex="0"
          :title="(archiveDir || plugin.rootDir) ? (pathCopied ? '已复制路径' : '点击复制目录路径') : '点击指定本地会话文件夹'"
          style="cursor: pointer"
          @click="(archiveDir || plugin.rootDir) ? copyPath() : emit('openDir')"
          @keydown.enter="(archiveDir || plugin.rootDir) ? copyPath() : emit('openDir')"
        >
          <AppIcon name="folder" :size="14" />
          <span class="hero-path-text">
            {{ archiveDir || plugin.rootDir || (refreshing ? "正在读取本地目录..." : "尚未指定本地会话文件夹") }}
          </span>
          <AppIcon v-if="archiveDir || plugin.rootDir" :name="pathCopied ? 'check' : 'copy'" :size="13" />
        </div>
      </div>

      <div class="overview-top-actions">
        <button
          v-if="plugin.capabilities.supportsCreateConversation"
          type="button"
          class="reader-text-trigger is-primary"
          @click="emit('openCreate')"
        >
          <AppIcon name="plus" :size="15" />
          <span>新建对话</span>
        </button>

        <button
          type="button"
          class="reader-text-trigger"
          @click="emit('openDir')"
        >
          <AppIcon name="tune" :size="15" />
          <span>切换目录</span>
        </button>

        <template v-if="plugin.capabilities.supportsClientFileImport">
          <button
            type="button"
            class="reader-text-trigger"
            @click="triggerFileImport"
          >
            <AppIcon name="upload" :size="15" />
            <span>临时载入文件</span>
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
          <AppIcon name="link" :size="15" />
          <span>链接直达</span>
        </button>

        <button
          type="button"
          class="reader-text-trigger"
          :disabled="refreshing"
          @click="emit('refresh')"
        >
          <AppIcon name="refresh" :size="15" />
          <span>{{ refreshing ? "扫描中..." : "刷新" }}</span>
        </button>

        <button
          v-if="hasAnalytics"
          type="button"
          class="reader-text-trigger"
          :aria-expanded="analyticsOpen"
          style="color: var(--m3-primary)"
          @click="emit('toggleAnalytics')"
        >
          <span>{{ analyticsOpen ? "收起统计" : "统计分布" }}</span>
          <AppIcon
            name="chevron-down"
            :size="15"
            class="md3e-disclosure-chevron"
            :style="analyticsOpen ? 'transform: rotate(180deg)' : ''"
          />
        </button>
      </div>
    </div>

    <div v-if="importNotice" class="md3e-alert md3e-alert--info">
      {{ importNotice }}
    </div>
  </section>
</template>
