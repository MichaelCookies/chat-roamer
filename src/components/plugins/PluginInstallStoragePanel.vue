<script setup lang="ts">
import { computed, ref } from "vue";
import type { DesktopDataStorageInfo } from "../../types/desktop";
import AppIcon from "../AppIcon.vue";

type InstallSourceMode = "copy" | "link" | "github";

const props = defineProps<{
  localInstallDir: string;
  localInstallMode: "copy" | "link";
  githubRepoInput: string;
  installBusy: boolean;
  installError: string;
  canPickDirectory: boolean;
  hasDesktopStorage: boolean;
  storageInfo: DesktopDataStorageInfo | null;
  storageBusy: boolean;
  storageError: string;
}>();

const emit = defineEmits<{
  "update:localInstallDir": [val: string];
  "update:localInstallMode": [mode: "copy" | "link"];
  "update:githubRepoInput": [val: string];
  clearInstallError: [];
  chooseLocalDir: [];
  installLocal: [];
  installGithub: [];
  openAppDataDir: [];
  pickCustomDataDir: [];
  resetCustomDataDir: [];
}>();

const installMode = ref<InstallSourceMode>(props.localInstallMode);

const modeDesc = computed(() => {
  if (installMode.value === "link") {
    return "直接关联本地正在开发的插件文件夹，修改代码后可一键热重载生效。";
  }
  if (installMode.value === "github") {
    return "输入 GitHub 仓库地址直接下载并安装扩展插件，新插件的高权限能力默认关闭。";
  }
  return "将本地插件文件夹复制到应用受管目录中长期使用，新插件的高权限能力默认关闭。";
});

const activeInput = computed(() =>
  installMode.value === "github" ? props.githubRepoInput : props.localInstallDir,
);

const submitLabel = computed(() => {
  if (installMode.value === "link") return "建立链接";
  if (installMode.value === "github") return "拉取并安装";
  return "导入插件";
});

function selectMode(next: InstallSourceMode) {
  installMode.value = next;
  if (next === "copy" || next === "link") {
    emit("update:localInstallMode", next);
  }
  emit("clearInstallError");
}

function handleInput(val: string) {
  emit("clearInstallError");
  if (installMode.value === "github") emit("update:githubRepoInput", val);
  else emit("update:localInstallDir", val);
}

function handleSubmit() {
  if (props.installBusy || !activeInput.value.trim()) return;
  if (installMode.value === "github") emit("installGithub");
  else emit("installLocal");
}
</script>

<template>
  <div style="display: grid; gap: 14px">
    <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
      <div class="plugin-manage-head" style="flex-wrap: wrap">
        <div class="plugin-manage-title-wrap">
          <span class="brand-badge" style="width: 32px; height: 32px"><AppIcon name="puzzle" :size="17" /></span>
          <strong style="font-size: 15px">安装扩展插件</strong>
        </div>

        <div class="md3e-connected-group" role="tablist" aria-label="插件安装方式">
          <button
            type="button"
            role="tab"
            :aria-selected="installMode === 'copy'"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': installMode === 'copy' }"
            :disabled="installBusy"
            @click="selectMode('copy')"
          >
            本地文件夹导入
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="installMode === 'link'"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': installMode === 'link' }"
            :disabled="installBusy"
            @click="selectMode('link')"
          >
            链接开发目录
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="installMode === 'github'"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': installMode === 'github' }"
            :disabled="installBusy"
            @click="selectMode('github')"
          >
            GitHub 仓库拉取
          </button>
        </div>
      </div>

      <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
        {{ modeDesc }}
      </p>

      <div style="display: grid; gap: 6px">
        <div class="plugin-dir-row">
          <div class="plugin-path-input-wrap" :class="{ 'is-error': Boolean(installError) }">
            <input
              :value="activeInput"
              type="text"
              class="plugin-path-input-native"
              :placeholder="
                installMode === 'github'
                  ? '例如 owner/repo、owner/repo@v1.0.0 或 GitHub 仓库链接'
                  : '输入或选择本地插件文件夹路径'
              "
              :disabled="installBusy"
              @input="handleInput(($event.target as HTMLInputElement).value)"
              @keydown.enter="handleSubmit"
            />
            <button
              v-if="installMode !== 'github' && canPickDirectory"
              type="button"
              class="md3e-icon-trigger"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="选择本地插件文件夹"
              aria-label="选择本地插件文件夹"
              :disabled="installBusy"
              @click="emit('chooseLocalDir')"
            >
              <AppIcon name="folder" :size="15" />
            </button>
          </div>
          <button
            type="button"
            class="reader-text-trigger is-primary"
            style="flex-shrink: 0"
            :disabled="installBusy || !activeInput.trim()"
            @click="handleSubmit"
          >
            {{ submitLabel }}
          </button>
        </div>
        <p v-if="installError" role="alert" style="font-size: 12.5px; color: var(--m3-error); line-height: 1.45">
          {{ installError }}
        </p>
      </div>
    </div>

    <div v-if="hasDesktopStorage && storageInfo" class="md3e-card md3e-card--shape-lg plugin-manage-card md3e-card--elevation-low">
      <div class="plugin-manage-head">
        <div class="plugin-manage-title-wrap">
          <span class="brand-badge" style="width: 32px; height: 32px"><AppIcon name="folder" :size="17" /></span>
          <strong style="font-size: 15px">应用本地数据存储</strong>
        </div>
        <span
          v-if="storageInfo.isPortable"
          style="font-size: 12.5px; font-weight: 500; line-height: 1; white-space: nowrap; color: var(--m3-on-surface-variant)"
        >
          便携模式
        </span>
      </div>

      <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
        保存个人收藏星标、自定义标签、阅读批注以及插件权限与协作配置。切换新空目录时会自动迁移现有数据并重启应用。
      </p>

      <div style="display: grid; gap: 6px">
        <div class="plugin-dir-row">
          <div class="plugin-readonly-path-bar">
            <span
              style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--m3-font-mono); font-size: 13px; color: var(--m3-on-surface); user-select: all"
              :title="storageInfo.currentDir"
            >
              {{ storageInfo.currentDir }}
            </span>
            <button
              type="button"
              class="md3e-icon-trigger"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="打开数据存储文件夹"
              aria-label="打开数据存储文件夹"
              :disabled="storageBusy"
              @click="emit('openAppDataDir')"
            >
              <AppIcon name="folder" :size="15" />
            </button>
          </div>
          <button
            v-if="!storageInfo.isPortable && storageInfo.isCustom"
            type="button"
            class="reader-text-trigger"
            style="flex-shrink: 0"
            :disabled="storageBusy"
            @click="emit('resetCustomDataDir')"
          >
            恢复默认
          </button>
          <button
            v-if="!storageInfo.isPortable"
            type="button"
            class="reader-text-trigger is-primary"
            style="flex-shrink: 0"
            :disabled="storageBusy"
            @click="emit('pickCustomDataDir')"
          >
            更改位置
          </button>
        </div>
        <p v-if="storageError" role="alert" style="font-size: 12.5px; color: var(--m3-error); line-height: 1.45">
          {{ storageError }}
        </p>
      </div>
    </div>
  </div>
</template>
