<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatProductCopyright, PRODUCT } from "../../shared/product";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  replayOnboarding: [];
  spotlightFeature: [target: "sources" | "mcp" | "settings"];
}>();

const sources = useSourcesStore();
const storageInfo = ref<DesktopDataStorageInfo | null>(null);
const canOpenStorage = computed(() =>
  Boolean(typeof window !== "undefined" && window.archiveDesktop?.openDataDirectory),
);

const repoDisplayLabel = computed(() =>
  PRODUCT.repositoryUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, ""),
);

const installedSourcesLabel = computed(() => {
  const names = sources.state.plugins.map((item) => item.name);
  return names.length > 0 ? names.join("、") : "按需通过插件中心扩展";
});

const releaseHighlights: ReadonlyArray<{
  id: string;
  title: string;
  target: "sources" | "mcp" | "settings";
}> = [
  {
    id: "theme-pack",
    title: "主题包导入与纯色块快速切换",
    target: "settings",
  },
  {
    id: "close-tray",
    title: "关闭窗口三态记忆与系统托盘常驻",
    target: "settings",
  },
  {
    id: "mcp-health",
    title: "MCP 客户端连接自检与漂移重连",
    target: "mcp",
  },
];

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen || !window.archiveDesktop?.getDataStorage) return;
    try {
      storageInfo.value = await window.archiveDesktop.getDataStorage();
    } catch {
      storageInfo.value = null;
    }
  },
  { immediate: true },
);

async function openDataDir() {
  await window.archiveDesktop?.openDataDirectory?.();
}
</script>

<template>
  <AppDialog :open="open" :title="`关于${PRODUCT.productName}`" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div style="display: flex; align-items: center; gap: 14px">
        <img
          src="/logo.png"
          alt=""
          width="52"
          height="52"
          style="width: 52px; height: 52px; border-radius: var(--m3-shape-md); display: block; flex-shrink: 0"
          aria-hidden="true"
        />
        <div style="display: grid; gap: 3px; min-width: 0">
          <div style="display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap">
            <strong style="font-size: 18px; line-height: 1.2">{{ PRODUCT.productName }}</strong>
            <span class="md3e-tabular" style="font-size: 13px; color: var(--m3-on-surface-variant)">
              v{{ PRODUCT.displayVersion || PRODUCT.version }}
            </span>
          </div>
          <span style="font-size: 13px; color: var(--m3-on-surface-variant)">
            {{ PRODUCT.englishName }} — {{ PRODUCT.description }}
          </span>
        </div>
      </div>

      <div
        class="md3e-card md3e-card--shape-lg md3e-card--elevation-low"
        style="padding: 14px 18px; display: grid; gap: 10px; font-size: 13px"
      >
        <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap">
          <span style="color: var(--m3-on-surface-variant)">已装对话来源</span>
          <span style="font-weight: 500">{{ installedSourcesLabel }}</span>
        </div>
        <div style="height: 1px; background-color: color-mix(in srgb, var(--m3-outline-variant) 60%, transparent)" />
        <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap">
          <span style="color: var(--m3-on-surface-variant)">数据处理方式</span>
          <span style="font-weight: 500">本地只读解析，零云端上传</span>
        </div>
        <template v-if="PRODUCT.repositoryUrl">
          <div style="height: 1px; background-color: color-mix(in srgb, var(--m3-outline-variant) 60%, transparent)" />
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px">
            <span style="color: var(--m3-on-surface-variant); flex-shrink: 0">开源仓库</span>
            <a
              :href="PRODUCT.repositoryUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="reader-text-trigger"
              :title="PRODUCT.repositoryUrl"
              style="gap: 6px; padding: 4px 8px; margin: -4px -8px -4px 0; text-decoration: none; color: var(--m3-primary); min-width: 0"
            >
              <AppIcon name="github" :size="16" />
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                {{ repoDisplayLabel }}
              </span>
              <AppIcon name="external-link" :size="13" />
            </a>
          </div>
        </template>
        <template v-if="storageInfo">
          <div style="height: 1px; background-color: color-mix(in srgb, var(--m3-outline-variant) 60%, transparent)" />
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px">
            <span style="color: var(--m3-on-surface-variant); flex-shrink: 0">本地数据目录</span>
            <div style="display: inline-flex; align-items: center; gap: 10px; min-width: 0">
              <span
                :title="storageInfo.currentDir"
                style="font-family: var(--m3-font-mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              >
                {{ storageInfo.currentDir }}
              </span>
              <button
                v-if="canOpenStorage"
                type="button"
                class="reader-text-trigger"
                style="flex-shrink: 0"
                @click="openDataDir"
              >
                打开
              </button>
            </div>
          </div>
        </template>
      </div>

      <div style="display: grid; gap: 8px">
        <strong style="font-size: 13.5px">本版新功能</strong>
        <div class="settings-group">
          <div
            v-for="item in releaseHighlights"
            :key="item.id"
            class="settings-row"
            style="min-height: 42px; padding-top: 8px; padding-bottom: 8px"
          >
            <span class="settings-row-title" style="font-size: 13px; font-weight: 500">
              {{ item.title }}
            </span>
            <button
              type="button"
              class="reader-text-trigger is-primary"
              style="flex-shrink: 0"
              @click="emit('spotlightFeature', item.target)"
            >
              定位查看
            </button>
          </div>
        </div>
      </div>

      <div
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
      >
        <span
          class="md3e-tabular"
          style="font-size: 12.5px; color: var(--m3-on-surface-variant)"
        >
          {{ formatProductCopyright() }}
        </span>

        <button
          type="button"
          class="reader-text-trigger is-primary"
          @click="emit('replayOnboarding')"
        >
          重新开始新手引导
        </button>
      </div>
    </div>
  </AppDialog>
</template>
