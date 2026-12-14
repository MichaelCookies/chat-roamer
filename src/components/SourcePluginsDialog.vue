<script setup lang="ts">
import { reactive, ref, watch } from "vue";
import type { ActiveTaskProbe } from "../../shared/types";
import { iconForPlugin } from "../icons";
import { fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const sources = useSourcesStore();
const dirDrafts = reactive<Record<string, string>>({});
const busyIds = reactive<Record<string, boolean>>({});
const errorById = reactive<Record<string, string>>({});
const savedHintId = ref("");

const hasDesktopStorage = Boolean(window.archiveDesktop?.getDataStorage);
const storageInfo = ref<DesktopDataStorageInfo | null>(null);
const storageBusy = ref(false);
const storageError = ref("");
const confirmState = ref<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
  run: (() => Promise<void>) | null;
}>({
  open: false,
  actionLabel: "",
  probe: null,
  run: null,
});

async function refreshStorageInfo() {
  if (!window.archiveDesktop?.getDataStorage) return;
  try {
    storageInfo.value = await window.archiveDesktop.getDataStorage();
  } catch {
    storageInfo.value = null;
  }
}

watch(
  () => [props.open, sources.state.plugins] as const,
  ([isOpen]) => {
    for (const plugin of sources.state.plugins) {
      if (!(plugin.id in dirDrafts) || isOpen) {
        dirDrafts[plugin.id] = plugin.rootDir;
      }
    }
    if (isOpen) {
      storageError.value = "";
      void refreshStorageInfo();
    }
  },
  { immediate: true, deep: true },
);

function formatCapabilityBadges(pluginId: string): string[] {
  const p = sources.getPlugin(pluginId);
  if (!p) return [];
  const list: string[] = [];
  if (p.capabilities.supportsToolCalls) list.push("工具步骤折叠");
  if (p.capabilities.supportsDeepLink) list.push("深链直达");
  if (p.capabilities.supportsCliScope) list.push("含 CLI 会话");
  if (p.capabilities.supportsArchivedScope) list.push("归档分类");
  if (p.capabilities.supportsGrounding) list.push("联网溯源");
  if (p.capabilities.supportsClientFileImport) list.push("临时文件载入");
  return list;
}

async function toggleEnabled(pluginId: string, nextEnabled: boolean) {
  busyIds[pluginId] = true;
  errorById[pluginId] = "";
  try {
    await sources.configurePlugin(pluginId, { enabled: nextEnabled });
  } catch (err) {
    errorById[pluginId] =
      err instanceof Error ? err.message : "切换插件状态失败";
  } finally {
    busyIds[pluginId] = false;
  }
}

const canPickDirectory = Boolean(window.archiveDesktop?.isDesktop);

async function chooseDirInDesktop(pluginId: string) {
  const picker = window.archiveDesktop?.pickDirectory;
  if (!picker) return;
  const picked = await picker(dirDrafts[pluginId]);
  if (picked) {
    dirDrafts[pluginId] = picked;
  }
}

async function saveRootDir(pluginId: string) {
  const nextDir = (dirDrafts[pluginId] || "").trim();
  if (!nextDir) {
    errorById[pluginId] = "请输入有效的本地文件夹路径";
    return;
  }
  busyIds[pluginId] = true;
  errorById[pluginId] = "";
  savedHintId.value = "";
  try {
    await sources.configurePlugin(pluginId, { rootDir: nextDir });
    savedHintId.value = pluginId;
    setTimeout(() => {
      if (savedHintId.value === pluginId) savedHintId.value = "";
    }, 2200);
  } catch (err) {
    errorById[pluginId] =
      err instanceof Error ? err.message : "更新目录路径失败";
  } finally {
    busyIds[pluginId] = false;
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
      storageError.value = res.error || "更新应用数据目录失败";
      return;
    }
    if (!res.restarted) {
      await refreshStorageInfo();
    }
  } catch (err) {
    storageError.value = err instanceof Error ? err.message : "更新应用数据目录失败";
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
    // 探测失败时继续直接切换并迁移
  }
  await applyDataDirectory(targetDir);
}

async function pickCustomDataDir() {
  const picker = window.archiveDesktop?.pickDirectory;
  if (!picker) return;
  const picked = await picker(storageInfo.value?.currentDir);
  if (!picked) return;
  await requestChangeDataDirectory(picked, "更改应用数据保存路径");
}

async function resetCustomDataDir() {
  await requestChangeDataDirectory(null, "恢复默认应用数据保存路径");
}

async function runConfirmedStorageChange() {
  const fn = confirmState.value.run;
  confirmState.value = { open: false, actionLabel: "", probe: null, run: null };
  if (fn) await fn();
}
</script>

<template>
  <AppDialog :open="open" title="数据源插件与存储管理" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div
        v-if="hasDesktopStorage && storageInfo"
        class="md3e-card md3e-card--shape-lg plugin-manage-card md3e-card--elevation-low"
      >
        <div class="plugin-manage-head">
          <div class="plugin-manage-title-wrap">
            <span class="brand-badge" style="width: 32px; height: 32px">
              <AppIcon name="folder" :size="17" />
            </span>
            <strong style="font-size: 15px">应用本地数据存储</strong>
          </div>
          <span
            style="font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap; color: var(--m3-primary)"
          >
            {{
              storageInfo.isPortable
                ? "便携目录"
                : storageInfo.isCustom
                  ? "自定义目录"
                  : "默认英文目录"
            }}
          </span>
        </div>

        <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
          保存个人收藏星标、自定义标签、阅读批注以及数据源与协作队列配置。切换新空目录时会自动迁移现有数据并重启应用。
        </p>

        <div class="plugin-dir-row">
          <input
            :value="storageInfo.currentDir"
            type="text"
            readonly
            aria-label="当前应用本地数据存储目录"
            class="md3e-input"
          />
          <button
            type="button"
            class="md3e-btn md3e-btn--text md3e-btn--sm"
            style="color: var(--m3-on-surface)"
            :disabled="storageBusy"
            @click="openAppDataDir"
          >
            <AppIcon name="folder" :size="15" />
            打开文件夹
          </button>
          <button
            v-if="!storageInfo.isPortable"
            type="button"
            class="md3e-btn md3e-btn--tonal md3e-btn--sm"
            :disabled="storageBusy"
            @click="pickCustomDataDir"
          >
            更改保存位置
          </button>
          <button
            v-if="!storageInfo.isPortable && storageInfo.isCustom"
            type="button"
            class="md3e-btn md3e-btn--text md3e-btn--sm"
            :disabled="storageBusy"
            @click="resetCustomDataDir"
          >
            恢复默认路径
          </button>
        </div>

        <div v-if="storageError" class="md3e-alert md3e-alert--error">
          {{ storageError }}
        </div>
      </div>

      <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
        按需启用或停用对话读取插件。停用的数据源不会在后端扫描磁盘或加载缓存，同时从导航选择、全局搜索及 MCP 可授权范围中移除。
      </p>

      <div
        v-for="plugin in sources.state.plugins"
        :key="plugin.id"
        class="md3e-card md3e-card--shape-lg plugin-manage-card"
        :class="plugin.enabled ? 'md3e-card--elevation-low' : 'md3e-card--elevation-base'"
      >
        <div class="plugin-manage-head">
          <div class="plugin-manage-title-wrap">
            <span class="brand-badge" style="width: 32px; height: 32px">
              <AppIcon :name="iconForPlugin(plugin.icon)" :size="18" />
            </span>
            <strong style="font-size: 15px">{{ plugin.name }}</strong>
          </div>

          <div style="display: flex; align-items: center; gap: 12px; flex-shrink: 0">
            <span
              style="font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap"
              :style="{
                color: !plugin.enabled
                  ? 'var(--m3-on-surface-variant)'
                  : plugin.dirExists
                    ? 'var(--m3-primary)'
                    : 'var(--m3-error)',
              }"
            >
              {{ !plugin.enabled ? "已停用" : plugin.dirExists ? "目录就绪" : "目录不存在" }}
            </span>

            <label class="md3e-switch">
              <input
                type="checkbox"
                class="md3e-switch-input"
                :checked="plugin.enabled"
                :disabled="busyIds[plugin.id]"
                :aria-label="`启用 ${plugin.name} 插件`"
                @change="toggleEnabled(plugin.id, !plugin.enabled)"
              />
            </label>
          </div>
        </div>

        <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
          {{ plugin.description }}
        </p>

        <div class="conversation-card-meta">
          <span
            v-for="cap in formatCapabilityBadges(plugin.id)"
            :key="cap"
            class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft"
          >
            {{ cap }}
          </span>
        </div>

        <div class="plugin-dir-row">
          <input
            v-model="dirDrafts[plugin.id]"
            type="text"
            class="md3e-input"
            :placeholder="`默认：${plugin.defaultDirHint}`"
            :disabled="busyIds[plugin.id]"
            @keydown.enter="saveRootDir(plugin.id)"
          />
          <button
            v-if="canPickDirectory"
            type="button"
            class="md3e-btn md3e-btn--text md3e-btn--sm"
            style="color: var(--m3-on-surface)"
            :disabled="busyIds[plugin.id]"
            @click="chooseDirInDesktop(plugin.id)"
          >
            <AppIcon name="folder" :size="15" />
            选择文件夹
          </button>
          <button
            type="button"
            class="md3e-btn md3e-btn--text md3e-btn--sm"
            :disabled="busyIds[plugin.id]"
            @click="saveRootDir(plugin.id)"
          >
            <AppIcon
              v-if="savedHintId === plugin.id"
              name="check"
              :size="15"
            />
            {{ savedHintId === plugin.id ? "已保存" : "应用目录" }}
          </button>
        </div>

        <div v-if="errorById[plugin.id]" class="md3e-alert md3e-alert--error">
          {{ errorById[plugin.id] }}
        </div>
      </div>
    </div>

    <template #actions>
      <button
        type="button"
        class="md3e-btn md3e-btn--filled"
        @click="emit('close')"
      >
        完成
      </button>
    </template>

    <RestartConfirmDialog
      :open="confirmState.open"
      :action-label="confirmState.actionLabel"
      :probe="confirmState.probe"
      @cancel="confirmState.open = false; confirmState.run = null"
      @confirm="runConfirmedStorageChange"
    />
  </AppDialog>
</template>
