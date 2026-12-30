<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { PRODUCT, resolveDefaultThemeDownload } from "../../shared/product";
import type { ActiveTaskProbe } from "../../shared/types";
import { fetchActiveTasks } from "../lib/api";
import { useModelCatalog } from "../composables/useModelCatalog";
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
import {
  UiAlert,
  UiButton,
  UiCard,
  UiDialog,
  UiFileTrigger,
  UiFlyout,
  UiIcon,
  UiMenuItem,
  UiSegmented,
  UiSettingGroup,
  UiSwitch,
} from "./ui";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const theme = useTheme();
const { showRawParams, setShowRawParams } = useModelCatalog();

function handleResetAppearance() {
  theme.resetAppearance();
  setShowRawParams(false);
}

const importMenuOpen = ref(false);
const fileInputRef = ref<InstanceType<typeof UiFileTrigger> | null>(null);
const actionBusy = ref(false);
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

const defaultThemeMissing = computed(() =>
  !theme.stylePacks.value.some(pack => pack.id === PRODUCT.defaultStyle),
);
const defaultThemeDownloadUrl = computed(() => theme.hasDefaultThemeArchive.value
  ? "/api/themes/default.zip" : resolveDefaultThemeDownload(PRODUCT));
const pendingRemoval = computed(() => {
  const id = confirmingRemovePackId.value;
  if (!id) return null;
  return theme.stylePacks.value.find(pack => pack.packId === id) ??
    theme.themes.value.find(item => item.packId === id) ?? null;
});
const removingCurrent = computed(() => Boolean(pendingRemoval.value &&
  (theme.activeTheme.value.packId === pendingRemoval.value.packId ||
    theme.surfaceStyle.value === pendingRemoval.value.packId)));

const activeRemovableSchemePackId = computed(() => {
  const active = theme.availableThemes.value.find(
    (item) => item.id === theme.activeThemeId.value,
  );
  if (
    active &&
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
      storageError.value = "";
      void theme.reloadExternalThemes();
      void refreshDesktopSettings();
    }
  },
  { immediate: true },
);

function triggerPickFile() {
  importMenuOpen.value = false;
  actionError.value = "";
  fileInputRef.value?.open();
}

async function onFilesChanged(files: FileList | null) {
  const file = files?.[0];
  if (!file || actionBusy.value) return;
  actionBusy.value = true;
  actionError.value = "";
  try {
    await theme.importThemeFromFile(file);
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
  const picked = await window.archiveDesktop?.pickDirectory();
  if (!picked) return;
  actionBusy.value = true;
  try {
    await theme.importThemeFromDirectory(picked);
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
  await theme.reloadExternalThemes();
}

async function handleRemovePack() {
  const packId = pendingRemoval.value?.packId;
  if (!packId || actionBusy.value) return;
  confirmingRemovePackId.value = null;
  actionBusy.value = true;
  actionError.value = "";
  try {
    await theme.removeThemePack(packId);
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
  <UiDialog :open="open" title="设置" @close="emit('close')">
    <UiFileTrigger
      ref="fileInputRef"
      accept=".json,.zip,application/json,application/zip"
      @change="onFilesChanged"
    />

    <div style="display: grid; gap: 20px">
      <UiAlert
        v-if="actionError"
        role="status"
        tone="error"
        closable
        close-label="关闭提示"
        @close="actionError = ''"
      >
        {{ actionError }}
      </UiAlert>

      <section style="display: grid; gap: 10px">
        <div
          style="display: flex; align-items: center; justify-content: space-between; gap: 12px"
        >
          <h3 style="margin: 0; font-size: 15px">主题</h3>

          <UiFlyout
            :open="importMenuOpen"
            direction="down"
            align="end"
            :surface-style="{ right: '0', top: 'calc(100% + 6px)' }"
            aria-label="主题包操作"
            @close="importMenuOpen = false"
          >
            <template #anchor>
              <UiButton
                variant="ghost"
                tone="primary"
                :aria-expanded="importMenuOpen"
                aria-haspopup="menu"
                :disabled="actionBusy"
                @click="importMenuOpen = !importMenuOpen"
              >
                <UiIcon name="upload" :size="15" />
                <span>导入主题包</span>
                <UiIcon name="chevron-down" :size="14" />
              </UiButton>
            </template>
            <UiMenuItem @click="triggerPickFile">
              <UiIcon name="document" :size="16" />
              <span>选择主题文件（.json / .zip）</span>
            </UiMenuItem>
            <UiMenuItem v-if="canPickLocalDir" @click="triggerPickFolder">
              <UiIcon name="folder-plus" :size="16" />
              <span>选择本地主题文件夹</span>
            </UiMenuItem>
            <div class="ui-menu-divider" />
            <UiMenuItem @click="handleOpenThemesDir">
              <UiIcon name="folder" :size="16" />
              <span>打开主题目录</span>
            </UiMenuItem>
            <UiMenuItem @click="handleReloadThemes">
              <UiIcon name="refresh" :size="16" />
              <span>刷新主题列表</span>
            </UiMenuItem>
          </UiFlyout>
        </div>

        <UiAlert
          v-if="theme.externalThemeErrors.value.length > 0"
          tone="error"
          role="status"
          style="display: grid; gap: 4px"
        >
          <span
            v-for="errItem in theme.externalThemeErrors.value"
            :key="errItem.id"
            style="font-size: 12.5px; display: block"
          >
            {{ errItem.id }}：{{ errItem.error }}
          </span>
        </UiAlert>

        <UiCard v-if="defaultThemeMissing" shape="lg" elevation="low" class="theme-recommendation">
          <div>
            <strong>未安装默认主题包</strong>
            <p v-if="theme.activeTheme.value.origin === 'fallback'">当前使用基础蓝。下载后，选择「导入主题包」安装。</p>
            <p v-else>下载后可通过「导入主题包」安装，不会切换当前主题。</p>
          </div>
          <a
            v-if="defaultThemeDownloadUrl"
            :href="defaultThemeDownloadUrl"
            :download="theme.hasDefaultThemeArchive.value ? `${PRODUCT.defaultStyle}.zip` : undefined"
            :target="theme.hasDefaultThemeArchive.value ? undefined : '_blank'"
            rel="noopener noreferrer"
            class="ui-text-trigger is-primary"
          >
            下载完整 {{ PRODUCT.defaultStyleName }} 主题包
            <UiIcon v-if="!theme.hasDefaultThemeArchive.value" name="external-link" :size="13" />
          </a>
        </UiCard>

        <div
          v-if="theme.stylePacks.value.length"
          class="appearance-grid-2 theme-pack-grid"
          aria-live="polite"
          aria-relevant="additions removals"
        >
          <div v-for="pack in theme.stylePacks.value" :key="pack.id" class="theme-pack-row">
            <UiCard
              as="button"
              shape="lg"
              interactive
              :selected="theme.surfaceStyle.value === pack.id"
              :aria-pressed="theme.surfaceStyle.value === pack.id"
              :elevation="theme.surfaceStyle.value === pack.id ? 'none' : 'low'"
              class="appearance-option appearance-option--compact"
              @click="theme.setSurfaceStyle(pack.id)"
            >
              <span class="theme-title-group">
                <img
                  v-if="pack.hasPreview && pack.packId"
                  :src="previewUrlFor(pack.packId, pack.revision)"
                  alt=""
                  class="theme-preview-thumb"
                  aria-hidden="true"
                />
                <strong>{{ pack.name }}</strong>
                <UiIcon v-if="theme.surfaceStyle.value === pack.id" name="check" :size="17" />
              </span>
            </UiCard>
            <UiButton
              v-if="pack.packId"
              variant="ghost"
              tone="danger"
              class="theme-remove-trigger"
              :aria-label="`卸载 ${pack.name}`"
              :disabled="actionBusy"
              @click="confirmingRemovePackId = pack.packId"
            >卸载</UiButton>
          </div>
        </div>

        <div
          v-if="theme.availableThemes.value.length > 0"
          class="theme-color-swatch-bar"
          role="radiogroup"
          aria-label="主题配色"
        >
          <div class="theme-color-swatch-list">
            <UiButton
              v-for="pkg in theme.availableThemes.value"
              :key="pkg.id"
              variant="bare"
              role="radio"
              :aria-checked="theme.activeThemeId.value === pkg.id"
              :aria-label="pkg.name"
              class="theme-color-swatch-btn"
              :active="theme.activeThemeId.value === pkg.id"
              :style="{
                '--swatch-bg': pkg.palette[theme.resolvedVariant.value].primary,
                '--swatch-fg': pkg.palette[theme.resolvedVariant.value]['on-primary'],
              }"
              @click="
                confirmingRemovePackId = null;
                theme.setTheme(pkg.id);
              "
            >
              <UiIcon
                v-if="theme.activeThemeId.value === pkg.id"
                name="check"
                :size="16"
              />
            </UiButton>
          </div>

          <UiButton
            v-if="activeRemovableSchemePackId"
            variant="ghost"
            tone="danger"
            class="theme-remove-trigger"
            :disabled="actionBusy"
            @click="confirmingRemovePackId = activeRemovableSchemePackId"
          >
            卸载此配色
          </UiButton>
        </div>
      </section>

      <section style="display: grid; gap: 10px">
        <h3 style="margin: 0; font-size: 15px">显示与阅读</h3>
        <UiSettingGroup>
          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">明暗模式</span>
            </div>
            <UiSegmented
              :model-value="theme.preference.value"
              :options="modeOptions"
              size="sm"
              label="明暗模式"
              @update:model-value="theme.setPreference($event)"
            />
          </div>

          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">阅读字号</span>
            </div>
            <UiSegmented
              :model-value="theme.readingSize.value"
              :options="sizeOptions"
              size="sm"
              label="阅读字号"
              @update:model-value="theme.setReadingSize($event)"
            />
          </div>

          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">打开对话默认位置</span>
            </div>
            <UiSegmented
              :model-value="theme.entryPosition.value"
              :options="entryPositionOptions"
              size="sm"
              label="打开对话默认位置"
              @update:model-value="theme.setEntryPosition($event)"
            />
          </div>

          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">渲染本人消息 Markdown</span>
            </div>
            <UiSwitch
              :model-value="theme.renderUserMarkdown.value"
              aria-label="渲染本人消息 Markdown"
              @update:model-value="theme.setRenderUserMarkdown($event)"
            />
          </label>

          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">显示原始模型名</span>
            </div>
            <UiSwitch
              :model-value="showRawParams"
              aria-label="显示原始模型名"
              @update:model-value="setShowRawParams($event)"
            />
          </label>
        </UiSettingGroup>
      </section>

      <section v-if="hasDesktopSystemSection" style="display: grid; gap: 10px">
        <h3 style="margin: 0; font-size: 15px">窗口与存储</h3>
        <UiSettingGroup>
          <div v-if="traySettings" class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">点击关闭按钮时</span>
            </div>
            <UiSegmented
              :model-value="traySettings.closeBehavior"
              :options="closeBehaviorOptions"
              size="sm"
              label="点击关闭按钮时"
              @update:model-value="updateDesktopTray({ closeBehavior: $event })"
            />
          </div>

          <label v-if="traySettings" class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">开机静默启动</span>
            </div>
            <UiSwitch
              :model-value="traySettings.autoLaunch"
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
                style="font-family: var(--sys-font-mono); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; display: block"
                :title="storageInfo.currentDir"
              >
                {{ storageInfo.currentDir }}
              </span>
              <span
                v-if="storageError"
                role="alert"
                style="font-size: 12px; color: var(--sys-error)"
              >
                {{ storageError }}
              </span>
            </div>
            <div style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
              <UiButton
                variant="ghost"
                :disabled="storageBusy"
                @click="openAppDataDir"
              >
                打开
              </UiButton>
              <UiButton
                v-if="!storageInfo.isPortable && storageInfo.isCustom"
                variant="ghost"
                :disabled="storageBusy"
                @click="requestChangeDataDirectory(null, '恢复默认应用数据目录')"
              >
                恢复默认
              </UiButton>
              <UiButton
                v-if="!storageInfo.isPortable"
                variant="ghost"
                tone="primary"
                :disabled="storageBusy"
                @click="pickCustomDataDir"
              >
                更改位置
              </UiButton>
            </div>
          </div>
        </UiSettingGroup>
      </section>
    </div>

    <template #actions>
      <UiButton
        variant="text"
        tone="primary"
        size="md"
        @click="handleResetAppearance"
      >
        恢复默认外观
      </UiButton>
    </template>

    <UiDialog
      :open="Boolean(pendingRemoval)"
      variant="confirm"
      :title="`卸载「${pendingRemoval?.name ?? ''}」？`"
      :confirm-action="{ label: '确认卸载', danger: true }"
      prefer-cancel
      :busy="actionBusy"
      @confirm="handleRemovePack"
      @close="confirmingRemovePackId = null"
    >
      <p>{{ removingCurrent ? "卸载后恢复默认蓝色。" : "当前外观不会改变。" }}可随时重新导入。</p>
    </UiDialog>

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
  </UiDialog>
</template>
