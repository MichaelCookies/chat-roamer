<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { PRODUCT } from "../../shared/product";
import type { ActiveTaskProbe } from "../../shared/types";
import { fetchActiveTasks } from "../lib/api";
import {
  useTheme,
  type EntryPositionPreference,
  type ReadingSize,
  type ThemePreference,
} from "../theme/plugin";
import type {
  DesktopCloseBehavior,
  DesktopDataStorageInfo,
  DesktopTraySettings,
} from "../types/desktop";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const theme = useTheme();

const importMenuOpen = ref(false);
const importMenuRef = ref<HTMLElement | null>(null);
const fileInputRef = ref<HTMLInputElement | null>(null);
const actionBusy = ref(false);
const actionNotice = ref("");
const actionError = ref("");
const confirmingRemovePackId = ref<string | null>(null);

const traySettings = ref<DesktopTraySettings | null>(null);
const trayBusy = ref(false);
const storageInfo = ref<DesktopDataStorageInfo | null>(null);
const storageBusy = ref(false);
const storageError = ref("");
const confirmState = ref<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
  run: (() => Promise<void>) | null;
}>({ open: false, actionLabel: "", probe: null, run: null });

const canPickLocalDir = computed(() =>
  Boolean(
    typeof window !== "undefined" &&
      typeof window.archiveDesktop?.pickDirectory === "function",
  ),
);

const hasDesktopSystemSection = computed(
  () => Boolean(traySettings.value || storageInfo.value),
);

const defaultThemeDownloadUrl = computed(() => {
  const custom = PRODUCT.themeRepositoryUrl?.trim();
  if (custom) return custom;
  return PRODUCT.repositoryUrl.trim();
});

const activeRemovableSchemePackId = computed(() => {
  const active = theme.availableThemes.value.find(
    (item) => item.id === theme.activeThemeId.value,
  );
  if (
    active &&
    active.origin === "user" &&
    active.packId &&
    active.packId !== active.targetStyle
  ) {
    return active.packId;
  }
  return null;
});

async function refreshDesktopSettings() {
  if (typeof window === "undefined") return;
  if (window.archiveDesktop?.getTraySettings) {
    try {
      traySettings.value = await window.archiveDesktop.getTraySettings();
    } catch {
      traySettings.value = null;
    }
  }
  if (window.archiveDesktop?.getDataStorage) {
    try {
      storageInfo.value = await window.archiveDesktop.getDataStorage();
    } catch {
      storageInfo.value = null;
    }
  }
}

watch(
  () => props.open,
  (isOpen) => {
    importMenuOpen.value = false;
    confirmingRemovePackId.value = null;
    if (isOpen) {
      actionError.value = "";
      actionNotice.value = "";
      storageError.value = "";
      void theme.reloadExternalThemes();
      void refreshDesktopSettings();
    }
  },
  { immediate: true },
);

function onDocumentClick(event: MouseEvent) {
  if (!importMenuOpen.value) return;
  const el = importMenuRef.value;
  if (el && !el.contains(event.target as Node)) {
    importMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
});

function triggerPickFile() {
  importMenuOpen.value = false;
  actionError.value = "";
  actionNotice.value = "";
  if (fileInputRef.value) {
    fileInputRef.value.value = "";
    fileInputRef.value.click();
  }
}

async function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file || actionBusy.value) return;
  actionBusy.value = true;
  actionError.value = "";
  actionNotice.value = "";
  try {
    const packId = await theme.importThemeFromFile(file);
    actionNotice.value = `已导入主题包：${packId}`;
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    actionBusy.value = false;
  }
}

async function triggerPickFolder() {
  importMenuOpen.value = false;
  if (!canPickLocalDir.value || actionBusy.value) return;
  actionError.value = "";
  actionNotice.value = "";
  const picked = await window.archiveDesktop?.pickDirectory();
  if (!picked) return;
  actionBusy.value = true;
  try {
    const packId = await theme.importThemeFromDirectory(picked);
    actionNotice.value = `已导入主题包：${packId}`;
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    actionBusy.value = false;
  }
}

async function handleOpenThemesDir() {
  importMenuOpen.value = false;
  actionError.value = "";
  try {
    await theme.openThemesFolder();
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  }
}

async function handleReloadThemes() {
  importMenuOpen.value = false;
  actionError.value = "";
  actionNotice.value = "";
  await theme.reloadExternalThemes();
}

async function handleRemovePack(packId: string | undefined) {
  if (!packId || actionBusy.value) return;
  if (confirmingRemovePackId.value !== packId) {
    confirmingRemovePackId.value = packId;
    return;
  }
  confirmingRemovePackId.value = null;
  actionBusy.value = true;
  actionError.value = "";
  actionNotice.value = "";
  try {
    await theme.removeThemePack(packId);
    actionNotice.value = `已移除主题包：${packId}`;
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    actionBusy.value = false;
  }
}

async function updateDesktopTray(patch: {
  closeBehavior?: DesktopCloseBehavior;
  autoLaunch?: boolean;
}) {
  const setter = window.archiveDesktop?.setTraySettings;
  if (!setter || trayBusy.value) return;
  trayBusy.value = true;
  actionError.value = "";
  try {
    const next = await setter(patch);
    if (next) traySettings.value = next;
  } catch (err) {
    actionError.value = err instanceof Error ? err.message : String(err);
  } finally {
    trayBusy.value = false;
  }
}

async function openAppDataDir() {
  storageError.value = "";
  try {
    await window.archiveDesktop?.openDataDirectory?.();
  } catch (err) {
    storageError.value = err instanceof Error ? err.message : "无法打开数据目录";
  }
}

async function applyDataDirectory(targetDir: string | null) {
  const setter = window.archiveDesktop?.setDataDirectory;
  if (!setter) return;
  storageBusy.value = true;
  storageError.value = "";
  try {
    const res = await setter(targetDir);
    if (!res.ok) {
      storageError.value = res.error || "更新数据目录失败";
      return;
    }
    if (!res.restarted) await refreshDesktopSettings();
  } catch (err) {
    storageError.value = err instanceof Error ? err.message : "更新数据目录失败";
  } finally {
    storageBusy.value = false;
  }
}

async function requestChangeDataDirectory(targetDir: string | null, actionLabel: string) {
  storageError.value = "";
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      confirmState.value = {
        open: true,
        actionLabel,
        probe,
        run: () => applyDataDirectory(targetDir),
      };
      return;
    }
  } catch {
    // 探测异常时继续执行切换
  }
  await applyDataDirectory(targetDir);
}

async function pickCustomDataDir() {
  const picked = await window.archiveDesktop?.pickDirectory?.(storageInfo.value?.currentDir);
  if (picked) {
    await requestChangeDataDirectory(picked, "更改应用数据目录");
  }
}

async function runConfirmedStorageChange() {
  const fn = confirmState.value.run;
  confirmState.value = { open: false, actionLabel: "", probe: null, run: null };
  if (fn) await fn();
}

function previewUrlFor(packId?: string, revision?: number): string {
  if (!packId) return "";
  return `/api/themes/${encodeURIComponent(packId)}/preview.png?rev=${revision ?? 1}`;
}

const modeOptions: Array<{ value: ThemePreference; label: string }> = [
  { value: "auto", label: "跟随系统" },
  { value: "light", label: "浅色" },
  { value: "dark", label: "深色" },
];

const sizeOptions: Array<{ value: ReadingSize; label: string }> = [
  { value: "compact", label: "紧凑" },
  { value: "comfortable", label: "舒适" },
  { value: "large", label: "宽松" },
];

const entryPositionOptions: Array<{ value: EntryPositionPreference; label: string }> = [
  { value: "smart", label: "按来源自动" },
  { value: "bottom", label: "最新末尾" },
  { value: "top", label: "对话开头" },
];

const closeBehaviorOptions: Array<{ value: DesktopCloseBehavior; label: string }> = [
  { value: "ask", label: "每次询问" },
  { value: "tray", label: "最小化到托盘" },
  { value: "quit", label: "直接退出" },
];
</script>

<template>
  <AppDialog :open="open" title="设置" @close="emit('close')">
    <input
      ref="fileInputRef"
      type="file"
      accept=".json,.zip,application/json,application/zip"
      style="display: none"
      @change="onFileSelected"
    />

    <div style="display: grid; gap: 20px">
      <div
        v-if="actionError || actionNotice"
        role="status"
        class="md3e-alert"
        :class="actionError ? 'md3e-alert--error' : 'md3e-alert--info'"
      >
        <span class="md3e-alert-text">{{ actionError || actionNotice }}</span>
        <button
          type="button"
          class="md3e-alert-close"
          aria-label="关闭提示"
          @click="
            actionError = '';
            actionNotice = '';
          "
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <section style="display: grid; gap: 10px">
        <div
          style="display: flex; align-items: center; justify-content: space-between; gap: 12px"
        >
          <h3 style="margin: 0; font-size: 15px">主题</h3>

          <div ref="importMenuRef" class="md3e-menu-anchor">
            <button
              type="button"
              class="reader-text-trigger is-primary"
              :aria-expanded="importMenuOpen"
              aria-haspopup="menu"
              :disabled="actionBusy"
              @click="importMenuOpen = !importMenuOpen"
            >
              <AppIcon name="upload" :size="15" />
              <span>导入主题包</span>
              <AppIcon name="chevron-down" :size="14" />
            </button>

            <Transition name="md3e-menu">
              <div
                v-if="importMenuOpen"
                class="md3e-menu-surface is-vue-transition"
                style="right: 0; top: calc(100% + 6px)"
                role="menu"
                aria-label="主题包操作"
              >
                <button
                  type="button"
                  role="menuitem"
                  class="md3e-menu-item"
                  @click="triggerPickFile"
                >
                  <AppIcon name="document" :size="16" />
                  <span>选择主题文件（.json / .zip）</span>
                </button>
                <button
                  v-if="canPickLocalDir"
                  type="button"
                  role="menuitem"
                  class="md3e-menu-item"
                  @click="triggerPickFolder"
                >
                  <AppIcon name="folder-plus" :size="16" />
                  <span>选择本地主题文件夹</span>
                </button>
                <div class="md3e-menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  class="md3e-menu-item"
                  @click="handleOpenThemesDir"
                >
                  <AppIcon name="folder" :size="16" />
                  <span>打开外部主题目录</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  class="md3e-menu-item"
                  @click="handleReloadThemes"
                >
                  <AppIcon name="refresh" :size="16" />
                  <span>刷新主题列表</span>
                </button>
              </div>
            </Transition>
          </div>
        </div>

        <div
          v-if="theme.externalThemeErrors.value.length > 0"
          class="md3e-alert md3e-alert--error"
          style="display: grid; gap: 4px"
          role="status"
        >
          <span
            v-for="errItem in theme.externalThemeErrors.value"
            :key="errItem.id"
            style="font-size: 12.5px"
          >
            {{ errItem.id }}：{{ errItem.error }}
          </span>
        </div>

        <div
          v-if="theme.stylePacks.value.length === 0"
          class="md3e-card md3e-card--shape-lg md3e-card--elevation-low"
          style="padding: 13px 16px; display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
        >
          <span style="font-size: 13.5px; color: var(--m3-on-surface-variant)">
            当前未检测到主题包
          </span>
          <a
            v-if="defaultThemeDownloadUrl"
            :href="defaultThemeDownloadUrl"
            target="_blank"
            rel="noopener noreferrer"
            class="reader-text-trigger is-primary"
            style="text-decoration: none"
          >
            <AppIcon name="github" :size="15" />
            <span>下载默认主题包（WinUI3）</span>
            <AppIcon name="external-link" :size="13" />
          </a>
        </div>

        <div v-else class="appearance-grid-2">
          <div
            v-for="pack in theme.stylePacks.value"
            :key="pack.id"
            role="button"
            tabindex="0"
            class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option appearance-option--compact"
            :class="
              theme.surfaceStyle.value === pack.id
                ? 'md3e-card--selected'
                : 'md3e-card--elevation-low'
            "
            @click="
              confirmingRemovePackId = null;
              theme.setSurfaceStyle(pack.id);
            "
            @keydown.enter.prevent="theme.setSurfaceStyle(pack.id)"
            @keydown.space.prevent="theme.setSurfaceStyle(pack.id)"
          >
            <div class="conversation-card-head">
              <span class="theme-title-group">
                <img
                  v-if="pack.hasPreview && pack.packId"
                  :src="previewUrlFor(pack.packId, pack.revision)"
                  alt=""
                  class="theme-preview-thumb"
                  aria-hidden="true"
                />
                <strong style="font-size: 14.5px">{{ pack.name }}</strong>
              </span>
              <span class="theme-card-actions">
                <button
                  v-if="pack.origin === 'user' && pack.packId"
                  type="button"
                  class="reader-text-trigger is-danger theme-remove-trigger"
                  :disabled="actionBusy"
                  @click.stop="handleRemovePack(pack.packId)"
                >
                  {{
                    confirmingRemovePackId === pack.packId ? "确认移除？" : "移除"
                  }}
                </button>
                <AppIcon
                  v-if="theme.surfaceStyle.value === pack.id"
                  name="check"
                  :size="17"
                />
              </span>
            </div>
          </div>
        </div>

        <div
          v-if="theme.availableThemes.value.length > 0"
          class="theme-color-swatch-bar"
          role="radiogroup"
          aria-label="主题配色"
        >
          <div class="theme-color-swatch-list">
            <button
              v-for="pkg in theme.availableThemes.value"
              :key="pkg.id"
              type="button"
              role="radio"
              :aria-checked="theme.activeThemeId.value === pkg.id"
              :aria-label="pkg.name"
              class="theme-color-swatch-btn"
              :class="{ 'is-active': theme.activeThemeId.value === pkg.id }"
              :style="{
                backgroundColor: pkg.palette[theme.resolvedVariant.value].primary,
                color: pkg.palette[theme.resolvedVariant.value]['on-primary'],
              }"
              @click="
                confirmingRemovePackId = null;
                theme.setTheme(pkg.id);
              "
            >
              <AppIcon
                v-if="theme.activeThemeId.value === pkg.id"
                name="check"
                :size="16"
              />
            </button>
          </div>

          <button
            v-if="activeRemovableSchemePackId"
            type="button"
            class="reader-text-trigger is-danger theme-remove-trigger"
            :disabled="actionBusy"
            @click="handleRemovePack(activeRemovableSchemePackId)"
          >
            {{
              confirmingRemovePackId === activeRemovableSchemePackId
                ? "确认移除？"
                : "移除此配色"
            }}
          </button>
        </div>
      </section>

      <section style="display: grid; gap: 10px">
        <h3 style="margin: 0; font-size: 15px">显示与阅读</h3>
        <div class="settings-group">
          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">明暗模式</span>
            </div>
            <div class="md3e-connected-group" role="radiogroup" aria-label="明暗模式">
              <button
                v-for="item in modeOptions"
                :key="item.value"
                type="button"
                role="radio"
                :aria-checked="theme.preference.value === item.value"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': theme.preference.value === item.value }"
                @click="theme.setPreference(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">阅读字号</span>
            </div>
            <div class="md3e-connected-group" role="radiogroup" aria-label="阅读字号">
              <button
                v-for="item in sizeOptions"
                :key="item.value"
                type="button"
                role="radio"
                :aria-checked="theme.readingSize.value === item.value"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': theme.readingSize.value === item.value }"
                @click="theme.setReadingSize(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">打开对话默认位置</span>
            </div>
            <div class="md3e-connected-group" role="radiogroup" aria-label="打开对话默认位置">
              <button
                v-for="item in entryPositionOptions"
                :key="item.value"
                type="button"
                role="radio"
                :aria-checked="theme.entryPosition.value === item.value"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': theme.entryPosition.value === item.value }"
                @click="theme.setEntryPosition(item.value)"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">渲染本人消息 Markdown</span>
            </div>
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="theme.renderUserMarkdown.value"
              aria-label="渲染本人消息 Markdown"
              @change="theme.setRenderUserMarkdown(($event.target as HTMLInputElement).checked)"
            />
          </label>
        </div>
      </section>

      <section v-if="hasDesktopSystemSection" style="display: grid; gap: 10px">
        <h3 style="margin: 0; font-size: 15px">窗口与存储</h3>
        <div class="settings-group">
          <div v-if="traySettings" class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">点击关闭按钮时</span>
            </div>
            <div class="md3e-connected-group" role="radiogroup" aria-label="点击关闭按钮时">
              <button
                v-for="item in closeBehaviorOptions"
                :key="item.value"
                type="button"
                role="radio"
                :aria-checked="traySettings.closeBehavior === item.value"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': traySettings.closeBehavior === item.value }"
                :disabled="trayBusy"
                @click="updateDesktopTray({ closeBehavior: item.value })"
              >
                {{ item.label }}
              </button>
            </div>
          </div>

          <label v-if="traySettings" class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">开机静默启动</span>
            </div>
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="traySettings.autoLaunch"
              :disabled="trayBusy || !traySettings.canAutoLaunch"
              aria-label="开机静默启动"
              @change="updateDesktopTray({ autoLaunch: !traySettings.autoLaunch })"
            />
          </label>

          <div
            v-if="storageInfo"
            class="settings-row settings-row--wrap"
            style="gap: 10px"
          >
            <div class="settings-row-info" style="min-width: 0; flex: 1">
              <span class="settings-row-title">
                数据存储目录{{ storageInfo.isPortable ? "（便携模式）" : "" }}
              </span>
              <span
                class="settings-row-desc"
                style="font-family: var(--m3-font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block"
                :title="storageInfo.currentDir"
              >
                {{ storageInfo.currentDir }}
              </span>
              <span
                v-if="storageError"
                role="alert"
                style="font-size: 12px; color: var(--m3-error)"
              >
                {{ storageError }}
              </span>
            </div>
            <div style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
              <button
                type="button"
                class="reader-text-trigger"
                :disabled="storageBusy"
                @click="openAppDataDir"
              >
                打开
              </button>
              <button
                v-if="!storageInfo.isPortable && storageInfo.isCustom"
                type="button"
                class="reader-text-trigger"
                :disabled="storageBusy"
                @click="requestChangeDataDirectory(null, '恢复默认应用数据目录')"
              >
                恢复默认
              </button>
              <button
                v-if="!storageInfo.isPortable"
                type="button"
                class="reader-text-trigger is-primary"
                :disabled="storageBusy"
                @click="pickCustomDataDir"
              >
                更改位置
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>

    <template #actions>
      <button
        type="button"
        class="md3e-btn md3e-btn--text"
        @click="theme.resetAppearance()"
      >
        恢复默认外观
      </button>
    </template>

    <RestartConfirmDialog
      :open="confirmState.open"
      :action-label="confirmState.actionLabel"
      :probe="confirmState.probe"
      @cancel="
        confirmState.open = false;
        confirmState.run = null;
      "
      @confirm="runConfirmedStorageChange"
    />
  </AppDialog>
</template>
