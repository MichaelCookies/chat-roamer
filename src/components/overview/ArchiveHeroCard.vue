<script setup lang="ts">
import { ref } from "vue";
import type { SourcePluginSummary } from "../../../shared/types";
import { writeClipboard } from "../../lib/markdown";
import AppIcon from "../AppIcon.vue";

const props = defineProps<{
  plugin: SourcePluginSummary;
  archiveDir: string;
  refreshing?: boolean;
  importNotice?: string;
}>();

const emit = defineEmits<{
  openDir: [];
  openLink: [];
  refresh: [];
  importFiles: [files: FileList];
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
</script>

<template>
  <section class="md3e-card md3e-card--shape-xl page-hero">
    <div class="hero-copy">
      <p class="hero-intro">{{ plugin.description }}</p>

      <div class="hero-path-row">
        <div
          class="hero-path-slot"
          role="button"
          tabindex="0"
          :title="pathCopied ? '已复制路径' : '点击复制目录路径'"
          style="cursor: pointer"
          @click="copyPath"
          @keydown.enter="copyPath"
        >
          <AppIcon name="folder" :size="16" />
          <span class="hero-path-text">
            {{ archiveDir || plugin.rootDir || "正在连接本地目录..." }}
          </span>
          <AppIcon :name="pathCopied ? 'check' : 'copy'" :size="15" />
        </div>

        <button
          type="button"
          class="md3e-btn md3e-btn--tonal md3e-btn--sm"
          @click="emit('openDir')"
        >
          <AppIcon name="tune" :size="16" />
          切换目录
        </button>

        <template v-if="plugin.capabilities.supportsClientFileImport">
          <button
            type="button"
            class="md3e-btn md3e-btn--tonal md3e-btn--sm"
            @click="triggerFileImport"
          >
            <AppIcon name="upload" :size="16" />
            临时载入文件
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
          class="md3e-btn md3e-btn--tonal md3e-btn--sm"
          @click="emit('openLink')"
        >
          <AppIcon name="link" :size="16" />
          链接直达
        </button>

        <button
          type="button"
          class="md3e-btn md3e-btn--text md3e-btn--tone-neutral md3e-btn--sm"
          :disabled="refreshing"
          @click="emit('refresh')"
        >
          <AppIcon name="refresh" :size="16" />
          {{ refreshing ? "扫描中..." : "刷新" }}
        </button>
      </div>

      <div v-if="importNotice" class="md3e-alert md3e-alert--info">
        {{ importNotice }}
      </div>
    </div>

    <svg
      class="hero-artwork"
      viewBox="0 0 320 160"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="210" cy="84" r="68" class="hero-art-orbit" />
      <circle
        v-if="plugin.icon !== 'terminal' && plugin.icon !== 'codex'"
        cx="210"
        cy="84"
        r="46"
        class="hero-art-orbit hero-art-orbit--dashed"
      />
      <rect
        v-else
        x="166"
        y="40"
        width="88"
        height="88"
        rx="20"
        class="hero-art-orbit hero-art-orbit--dashed"
      />
      <polygon
        v-if="plugin.icon !== 'terminal' && plugin.icon !== 'codex'"
        points="210,36 252,60 252,108 210,132 168,108 168,60"
        class="hero-art-orbit"
      />
      <circle v-else cx="210" cy="84" r="24" class="hero-art-orbit" />
      <circle cx="210" cy="36" r="4" class="hero-art-node" />
      <circle cx="252" cy="108" r="4" class="hero-art-node" />
      <circle cx="168" cy="108" r="4" class="hero-art-node" />
    </svg>
  </section>
</template>
