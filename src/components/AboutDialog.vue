<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatProductCopyright, PRODUCT } from "../../shared/product";
import type { ResolvedReleaseNotesCard } from "../../shared/release-notes";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import { UiButton, UiCard, UiDialog, UiIcon } from "./ui";

const props = defineProps<{
  open: boolean;
  releaseCard: ResolvedReleaseNotesCard;
  showUpdateEntry?: boolean;
  updateEntryLabel?: string;
}>();

const emit = defineEmits<{
  close: [];
  replayOnboarding: [];
  openReleaseNotes: [];
  openUpdate: [];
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
  <UiDialog
    :open="open"
    :title="`关于${PRODUCT.productName}`"
    dialog-class="about-dialog"
    @close="emit('close')"
  >
    <div style="display: grid; gap: 16px">
      <div style="display: flex; align-items: center; gap: 14px">
        <img
          src="/logo.png"
          alt=""
          width="52"
          height="52"
          class="brand-logo-img brand-logo-img--52"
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

      <UiCard
        elevation="low"
        shape="lg"
        style="padding: 14px 18px; display: grid; gap: 10px; font-size: 13px"
      >
        <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap">
          <span style="color: var(--m3-on-surface-variant)">已装对话来源</span>
          <span style="font-weight: 500">{{ installedSourcesLabel }}</span>
        </div>
        <div class="about-info-divider" />
        <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 12px; flex-wrap: wrap">
          <span style="color: var(--m3-on-surface-variant)">数据处理方式</span>
          <span style="font-weight: 500">本地只读解析，零云端上传</span>
        </div>
        <template v-if="PRODUCT.repositoryUrl">
          <div class="about-info-divider" />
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
              <UiIcon name="github" :size="16" />
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                {{ repoDisplayLabel }}
              </span>
              <UiIcon name="external-link" :size="13" />
            </a>
          </div>
        </template>
        <template v-if="storageInfo">
          <div class="about-info-divider" />
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px">
            <span style="color: var(--m3-on-surface-variant); flex-shrink: 0">本地数据目录</span>
            <div style="display: inline-flex; align-items: center; gap: 10px; min-width: 0">
              <span
                :title="storageInfo.currentDir"
                style="font-family: var(--m3-font-mono); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              >
                {{ storageInfo.currentDir }}
              </span>
              <UiButton
                v-if="canOpenStorage"
                variant="ghost"
                style="flex-shrink: 0"
                @click="openDataDir"
              >
                打开
              </UiButton>
            </div>
          </div>
        </template>
      </UiCard>

      <div
        v-if="releaseCard.items.length > 0 || showUpdateEntry"
        class="about-action-row"
      >
        <UiButton
          v-if="releaseCard.items.length > 0"
          variant="bare"
          class="release-notes-action-btn"
          @click="emit('openReleaseNotes')"
        >
          <span>查看本版新增功能</span>
        </UiButton>
        <UiButton
          v-if="showUpdateEntry"
          variant="bare"
          class="release-notes-action-btn"
          @click="emit('openUpdate')"
        >
          <UiIcon name="update" :size="15" />
          <span>{{ updateEntryLabel || "检查更新" }}</span>
        </UiButton>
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

        <UiButton
          variant="ghost"
          tone="primary"
          @click="emit('replayOnboarding')"
        >
          重新开始新手引导
        </UiButton>
      </div>
    </div>
  </UiDialog>
</template>
