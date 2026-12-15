<script setup lang="ts">
import type { DesktopDataStorageInfo } from "../../types/desktop";
import AppIcon from "../AppIcon.vue";

defineProps<{
  localInstallDir: string;
  localInstallMode: "copy" | "link";
  githubRepoInput: string;
  installBusy: boolean;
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
  chooseLocalDir: [];
  installLocal: [];
  installGithub: [];
  openAppDataDir: [];
  pickCustomDataDir: [];
  resetCustomDataDir: [];
}>();
</script>

<template>
  <div style="display: grid; gap: 14px">
    <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
      <div class="plugin-manage-head">
        <div class="plugin-manage-title-wrap">
          <span class="brand-badge" style="width: 32px; height: 32px"><AppIcon name="puzzle" :size="17" /></span>
          <strong style="font-size: 15px">从本地文件夹安装或链接开发目录</strong>
        </div>
      </div>

      <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
        文件夹需包含静态 3 件套（manifest.json、main.js、icon.svg）。导入后仅保留基础读取授权，高权限能力默认关闭。
      </p>

      <div class="plugin-mode-grid">
        <button
          type="button"
          class="md3e-selectable plugin-perm-card"
          :class="{ 'is-selected': localInstallMode === 'copy' }"
          :disabled="installBusy"
          @click="emit('update:localInstallMode', 'copy')"
        >
          <div class="plugin-perm-head"><span>复制安装</span></div>
          <span class="plugin-perm-desc">拷贝至受管插件目录并持久化管理，适合日常使用</span>
        </button>

        <button
          type="button"
          class="md3e-selectable plugin-perm-card"
          :class="{ 'is-selected': localInstallMode === 'link' }"
          :disabled="installBusy"
          @click="emit('update:localInstallMode', 'link')"
        >
          <div class="plugin-perm-head"><span>链接开发目录</span></div>
          <span class="plugin-perm-desc">直接指向本地开发文件夹，改完代码点击热重载秒级生效</span>
        </button>
      </div>

      <div class="plugin-dir-row">
        <input
          :value="localInstallDir"
          type="text"
          class="md3e-input"
          placeholder="输入包含 manifest.json、main.js 与 icon.svg 的本地路径"
          :disabled="installBusy"
          @input="emit('update:localInstallDir', ($event.target as HTMLInputElement).value)"
          @keydown.enter="emit('installLocal')"
        />
        <button v-if="canPickDirectory" type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-on-surface)" :disabled="installBusy" @click="emit('chooseLocalDir')">
          <AppIcon name="folder" :size="15" />
          选择文件夹
        </button>
        <button type="button" class="md3e-btn md3e-btn--filled md3e-btn--sm" :disabled="installBusy" @click="emit('installLocal')">
          <AppIcon name="plus" :size="15" />
          {{ localInstallMode === "link" ? "建立开发链接" : "导入插件" }}
        </button>
      </div>
    </div>

    <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
      <div class="plugin-manage-head">
        <div class="plugin-manage-title-wrap">
          <span class="brand-badge" style="width: 32px; height: 32px"><AppIcon name="download" :size="17" /></span>
          <strong style="font-size: 15px">从 GitHub 仓库拉取安装</strong>
        </div>
      </div>

      <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
        仅通过 HTTPS 拉取仓库中的 manifest.json、main.js 与 icon.svg 三个静态文件，不在本机执行任何安装脚本，高权限默认关闭。
      </p>

      <div class="plugin-dir-row">
        <input
          :value="githubRepoInput"
          type="text"
          class="md3e-input"
          placeholder="输入 owner/repo、owner/repo@v1.0.0 或 GitHub 目录链接"
          :disabled="installBusy"
          @input="emit('update:githubRepoInput', ($event.target as HTMLInputElement).value)"
          @keydown.enter="emit('installGithub')"
        />
        <button type="button" class="md3e-btn md3e-btn--filled md3e-btn--sm" :disabled="installBusy" @click="emit('installGithub')">
          <AppIcon name="download" :size="15" />
          拉取并安装
        </button>
      </div>
    </div>

    <div v-if="hasDesktopStorage && storageInfo" class="md3e-card md3e-card--shape-lg plugin-manage-card md3e-card--elevation-low">
      <div class="plugin-manage-head">
        <div class="plugin-manage-title-wrap">
          <span class="brand-badge" style="width: 32px; height: 32px"><AppIcon name="folder" :size="17" /></span>
          <strong style="font-size: 15px">应用本地数据存储</strong>
        </div>
        <span style="font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap; color: var(--m3-primary)">
          {{ storageInfo.isPortable ? "便携目录" : storageInfo.isCustom ? "自定义目录" : "默认英文目录" }}
        </span>
      </div>

      <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
        保存个人收藏星标、自定义标签、阅读批注以及插件权限与协作队列配置。切换新空目录时会自动迁移现有数据并重启应用。
      </p>

      <div class="plugin-dir-row">
        <input :value="storageInfo.currentDir" type="text" readonly aria-label="当前应用本地数据存储目录" class="md3e-input" />
        <button type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-on-surface)" :disabled="storageBusy" @click="emit('openAppDataDir')">
          <AppIcon name="folder" :size="15" />
          打开文件夹
        </button>
        <button v-if="!storageInfo.isPortable" type="button" class="md3e-btn md3e-btn--tonal md3e-btn--sm" :disabled="storageBusy" @click="emit('pickCustomDataDir')">更改保存位置</button>
        <button v-if="!storageInfo.isPortable && storageInfo.isCustom" type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" :disabled="storageBusy" @click="emit('resetCustomDataDir')">恢复默认路径</button>
      </div>

      <div v-if="storageError" class="md3e-alert md3e-alert--error">{{ storageError }}</div>
    </div>
  </div>
</template>
