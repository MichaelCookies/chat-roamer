<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type { ActiveTaskProbe, PluginPackageSummary, PluginPermission } from "../../shared/types";
import { fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import PluginInstallStoragePanel from "./plugins/PluginInstallStoragePanel.vue";
import PluginPackageCard from "./plugins/PluginPackageCard.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();
type DialogTab = "sources" | "exporters" | "install";

const sources = useSourcesStore();
const activeTab = ref<DialogTab>("sources");
const dirDrafts = reactive<Record<string, string>>({});
const busyIds = reactive<Record<string, boolean>>({});
const errorById = reactive<Record<string, string>>({});
const savedHintId = ref("");
const reloadedHintId = ref("");
const confirmRemoveId = ref("");

const localInstallDir = ref("");
const localInstallMode = ref<"copy" | "link">("copy");
const githubRepoInput = ref("");
const installBusy = ref(false);
const installError = ref("");
const dismissedErrorIds = reactive<Record<string, boolean>>({});
const globalError = ref("");
const globalNotice = ref("");

const hasDesktopStorage = Boolean(window.archiveDesktop?.getDataStorage);
const canPickDirectory = Boolean(window.archiveDesktop?.isDesktop);
const storageInfo = ref<DesktopDataStorageInfo | null>(null);
const storageBusy = ref(false);
const storageError = ref("");
const confirmState = ref<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
  run: (() => Promise<void>) | null;
}>({ open: false, actionLabel: "", probe: null, run: null });

const sourcePackages = computed(() => sources.state.packages.filter((p) => p.kind === "source"));
const exporterPackages = computed(() => sources.state.packages.filter((p) => p.kind === "exporter"));
const currentList = computed(() => (activeTab.value === "exporters" ? exporterPackages.value : sourcePackages.value));

async function refreshStorageInfo() {
  if (!window.archiveDesktop?.getDataStorage) return;
  try { storageInfo.value = await window.archiveDesktop.getDataStorage(); }
  catch { storageInfo.value = null; }
}

function syncDrafts(pkgs: PluginPackageSummary[], overwrite = false) {
  for (const pkg of pkgs) {
    if (pkg.kind !== "source") continue;
    if (overwrite || !(pkg.id in dirDrafts)) dirDrafts[pkg.id] = pkg.rootDir ?? "";
  }
}

watch(() => props.open, (isOpen) => {
  if (!isOpen) return;
  storageError.value = "";
  installError.value = "";
  globalError.value = "";
  globalNotice.value = "";
  confirmRemoveId.value = "";
  for (const k of Object.keys(dismissedErrorIds)) delete dismissedErrorIds[k];
  syncDrafts(sources.state.packages, true);
  void sources.loadPackages().then(() => syncDrafts(sources.state.packages, true));
  void refreshStorageInfo();
}, { immediate: true });

watch(() => sources.state.packages, (pkgs) => syncDrafts(pkgs, false), { deep: true });

async function toggleEnabled(pkg: PluginPackageSummary) {
  busyIds[pkg.id] = true;
  errorById[pkg.id] = "";
  try {
    const updated = await sources.updatePluginPackage(pkg.id, { enabled: !pkg.enabled });
    if (updated.kind === "source") dirDrafts[pkg.id] = updated.rootDir ?? dirDrafts[pkg.id] ?? "";
  } catch (err) {
    errorById[pkg.id] = err instanceof Error ? err.message : "切换插件状态失败";
  } finally { busyIds[pkg.id] = false; }
}

async function togglePermission(pkg: PluginPackageSummary, perm: PluginPermission) {
  busyIds[pkg.id] = true;
  errorById[pkg.id] = "";
  try {
    await sources.updatePluginPackage(pkg.id, { grantedPermissions: { [perm]: !pkg.grantedPermissions.includes(perm) } });
  } catch (err) {
    errorById[pkg.id] = err instanceof Error ? err.message : "更新权限配置失败";
  } finally { busyIds[pkg.id] = false; }
}

async function chooseDirInDesktop(pluginId: string) {
  const picked = await window.archiveDesktop?.pickDirectory?.(dirDrafts[pluginId]);
  if (!picked) return;
  dirDrafts[pluginId] = picked;
  await saveRootDir(pluginId);
}

async function chooseLocalPluginDir() {
  const picked = await window.archiveDesktop?.pickDirectory?.(localInstallDir.value);
  if (picked) localInstallDir.value = picked;
}

async function saveRootDir(pluginId: string) {
  const nextDir = (dirDrafts[pluginId] || "").trim();
  if (!nextDir) { errorById[pluginId] = "请输入有效的本地文件夹路径"; return; }
  busyIds[pluginId] = true;
  errorById[pluginId] = "";
  savedHintId.value = "";
  try {
    const updated = await sources.updatePluginPackage(pluginId, { rootDir: nextDir });
    dirDrafts[pluginId] = updated.rootDir ?? nextDir;
    savedHintId.value = pluginId;
    setTimeout(() => { if (savedHintId.value === pluginId) savedHintId.value = ""; }, 2200);
  } catch (err) {
    errorById[pluginId] = err instanceof Error ? err.message : "更新目录路径失败";
  } finally { busyIds[pluginId] = false; }
}

const visiblePackageErrors = computed(() =>
  sources.state.packageErrors
    .filter((item) => !dismissedErrorIds[item.id])
    .map((item) => ({
      ...item,
      cleanMessage: item.error.replace(/^(?:Error|TypeError|SyntaxError):\s*/i, ""),
    })),
);

async function handleReload(pluginId: string) {
  busyIds[pluginId] = true;
  errorById[pluginId] = "";
  globalError.value = "";
  reloadedHintId.value = "";
  try {
    const updated = await sources.reloadPackage(pluginId);
    if (updated?.kind === "source") dirDrafts[pluginId] = updated.rootDir ?? dirDrafts[pluginId] ?? "";
    delete dismissedErrorIds[pluginId];
    reloadedHintId.value = pluginId;
    setTimeout(() => { if (reloadedHintId.value === pluginId) reloadedHintId.value = ""; }, 2200);
  } catch (err) {
    const msg = (err instanceof Error ? err.message : "热重载失败").replace(/^(?:Error|TypeError|SyntaxError):\s*/i, "");
    errorById[pluginId] = msg;
    globalError.value = `插件 ${pluginId} 重载失败：${msg}`;
  } finally { busyIds[pluginId] = false; }
}

async function confirmRemove(pkg: PluginPackageSummary) {
  busyIds[pkg.id] = true;
  errorById[pkg.id] = "";
  globalError.value = "";
  globalNotice.value = "";
  try {
    await sources.uninstallPackage(pkg.id);
    delete dirDrafts[pkg.id];
    confirmRemoveId.value = "";
    globalNotice.value = pkg.installMode === "link"
      ? `已解除开发链接「${pkg.name}」，本地开发文件夹保持完整未删除。`
      : `已卸载插件「${pkg.name}」。`;
  } catch (err) {
    errorById[pkg.id] = err instanceof Error ? err.message : "移除插件失败";
  } finally { busyIds[pkg.id] = false; }
}

async function finishInstall(installed: PluginPackageSummary, modeWord: string) {
  if (installed.kind === "source") dirDrafts[installed.id] = installed.rootDir ?? "";
  activeTab.value = installed.kind === "exporter" ? "exporters" : "sources";
  globalNotice.value =
    `${modeWord}插件「${installed.name}」，高权限能力已默认关闭` +
    (installed.kind === "source" ? "，请先选择授权读取的本地会话文件夹。" : "。");
}

async function handleLocalInstall() {
  const dirPath = localInstallDir.value.trim();
  if (!dirPath) { installError.value = "请输入或选择本地插件文件夹路径"; return; }
  installBusy.value = true;
  installError.value = "";
  globalError.value = "";
  globalNotice.value = "";
  try {
    const installed = await sources.installLocal(dirPath, localInstallMode.value);
    localInstallDir.value = "";
    await finishInstall(installed, installed.installMode === "link" ? "已链接开发" : "已导入");
  } catch (err) {
    installError.value = (err instanceof Error ? err.message : "本地导入插件失败").replace(/^(?:Error|TypeError|SyntaxError):\s*/i, "");
  } finally { installBusy.value = false; }
}

async function handleGithubInstall() {
  const spec = githubRepoInput.value.trim();
  if (!spec) { installError.value = "请输入 GitHub 仓库地址或 owner/repo 短写"; return; }
  installBusy.value = true;
  installError.value = "";
  globalError.value = "";
  globalNotice.value = "";
  try {
    const installed = await sources.installFromGithub(spec);
    githubRepoInput.value = "";
    await finishInstall(installed, "已从 GitHub 安装");
  } catch (err) {
    installError.value = (err instanceof Error ? err.message : "从 GitHub 安装插件失败").replace(/^(?:Error|TypeError|SyntaxError):\s*/i, "");
  } finally { installBusy.value = false; }
}

async function openAppDataDir() {
  storageError.value = "";
  try { await window.archiveDesktop?.openDataDirectory?.(); }
  catch (err) { storageError.value = err instanceof Error ? err.message : "无法打开数据目录"; }
}

async function applyDataDirectory(targetDir: string | null) {
  const setter = window.archiveDesktop?.setDataDirectory;
  if (!setter) return;
  storageBusy.value = true;
  storageError.value = "";
  try {
    const res = await setter(targetDir);
    if (!res.ok) { storageError.value = res.error || "更新应用数据目录失败"; return; }
    if (!res.restarted) await refreshStorageInfo();
  } catch (err) {
    storageError.value = err instanceof Error ? err.message : "更新应用数据目录失败";
  } finally { storageBusy.value = false; }
}

async function requestChangeDataDirectory(targetDir: string | null, actionLabel: string) {
  storageError.value = "";
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      confirmState.value = { open: true, actionLabel, probe, run: () => applyDataDirectory(targetDir) };
      return;
    }
  } catch { /* 探测失败时继续直接切换并迁移 */ }
  await applyDataDirectory(targetDir);
}

async function pickCustomDataDir() {
  const picked = await window.archiveDesktop?.pickDirectory?.(storageInfo.value?.currentDir);
  if (picked) await requestChangeDataDirectory(picked, "更改应用数据保存路径");
}

async function runConfirmedStorageChange() {
  const fn = confirmState.value.run;
  confirmState.value = { open: false, actionLabel: "", probe: null, run: null };
  if (fn) await fn();
}
</script>

<template>
  <AppDialog :open="open" :title="hasDesktopStorage ? '插件中心与存储管理' : '插件中心'" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div class="md3e-connected-group" role="tablist" aria-label="插件与存储分类">
        <button type="button" role="tab" :aria-selected="activeTab === 'sources'" class="md3e-connected-item md3e-tabular" :class="{ 'is-active': activeTab === 'sources' }" @click="activeTab = 'sources'">
          对话来源 ({{ sourcePackages.length }})
        </button>
        <button type="button" role="tab" :aria-selected="activeTab === 'exporters'" class="md3e-connected-item md3e-tabular" :class="{ 'is-active': activeTab === 'exporters' }" @click="activeTab = 'exporters'">
          导出格式 ({{ exporterPackages.length }})
        </button>
        <button type="button" role="tab" :aria-selected="activeTab === 'install'" class="md3e-connected-item" :class="{ 'is-active': activeTab === 'install' }" @click="activeTab = 'install'">
          {{ hasDesktopStorage ? "安装与存储" : "安装插件" }}
        </button>
      </div>

      <div v-if="globalError || globalNotice" role="status" class="md3e-alert" :class="globalError ? 'md3e-alert--error' : 'md3e-alert--info'">
        <span class="md3e-alert-text">{{ globalError || globalNotice }}</span>
        <button type="button" class="md3e-alert-close" aria-label="关闭提示" @click="globalError = ''; globalNotice = ''">
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <div v-for="pkgErr in visiblePackageErrors" :key="pkgErr.id" class="md3e-alert md3e-alert--error">
        <span class="md3e-alert-text">插件 {{ pkgErr.id }} 未就绪：{{ pkgErr.cleanMessage }}</span>
        <div style="display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0">
          <button type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: inherit" :disabled="busyIds[pkgErr.id]" @click="handleReload(pkgErr.id)">
            <AppIcon name="refresh" :size="14" />
            <span>重新加载</span>
          </button>
          <button type="button" class="md3e-alert-close" aria-label="忽略错误提示" @click="dismissedErrorIds[pkgErr.id] = true">
            <AppIcon name="close" :size="15" />
          </button>
        </div>
      </div>

      <Transition name="md3e-tab-panel" mode="out-in">
        <div v-if="activeTab === 'sources' || activeTab === 'exporters'" :key="activeTab" style="display: grid; gap: 14px">
          <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
            {{
              activeTab === "sources"
                ? "按需启停对话来源并分配可访问权限。第三方来源默认不读取环境变量，请显式指定允许访问的本地文件夹。"
                : "启用后的导出插件会自动出现在对话阅读页的导出菜单中，并支持按插件声明动态勾选导出选项。"
            }}
          </p>

          <div v-if="currentList.length === 0" class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
            <p style="font-size: 13.5px; color: var(--m3-on-surface-variant)">
              暂无此类别插件，可前往「{{ hasDesktopStorage ? "安装与存储" : "安装插件" }}」导入本地插件或从 GitHub 拉取。
            </p>
          </div>

          <PluginPackageCard
            v-for="pkg in currentList"
            :key="pkg.id"
            :pkg="pkg"
            :dir-draft="dirDrafts[pkg.id] ?? ''"
            :busy="Boolean(busyIds[pkg.id])"
            :error-text="errorById[pkg.id] ?? ''"
            :saved-hint="savedHintId === pkg.id"
            :reloaded-hint="reloadedHintId === pkg.id"
            :confirming-remove="confirmRemoveId === pkg.id"
            :can-pick-directory="canPickDirectory"
            @update:dir-draft="dirDrafts[pkg.id] = $event"
            @toggle-enabled="toggleEnabled(pkg)"
            @toggle-permission="togglePermission(pkg, $event)"
            @choose-dir="chooseDirInDesktop(pkg.id)"
            @save-root-dir="saveRootDir(pkg.id)"
            @reload="handleReload(pkg.id)"
            @request-remove="confirmRemoveId = pkg.id"
            @confirm-remove="confirmRemove(pkg)"
            @cancel-remove="confirmRemoveId = ''"
          />
        </div>

        <PluginInstallStoragePanel
          v-else
          key="install"
          :local-install-dir="localInstallDir"
          :local-install-mode="localInstallMode"
          :github-repo-input="githubRepoInput"
          :install-busy="installBusy"
          :install-error="installError"
          :can-pick-directory="canPickDirectory"
          :has-desktop-storage="hasDesktopStorage"
          :storage-info="storageInfo"
          :storage-busy="storageBusy"
          :storage-error="storageError"
          @update:local-install-dir="localInstallDir = $event"
          @update:local-install-mode="localInstallMode = $event"
          @update:github-repo-input="githubRepoInput = $event"
          @clear-install-error="installError = ''"
          @choose-local-dir="chooseLocalPluginDir"
          @install-local="handleLocalInstall"
          @install-github="handleGithubInstall"
          @open-app-data-dir="openAppDataDir"
          @pick-custom-data-dir="pickCustomDataDir"
          @reset-custom-data-dir="requestChangeDataDirectory(null, '恢复默认应用数据保存路径')"
        />
      </Transition>
    </div>

    <RestartConfirmDialog :open="confirmState.open" :action-label="confirmState.actionLabel" :probe="confirmState.probe" @cancel="confirmState.open = false; confirmState.run = null" @confirm="runConfirmedStorageChange" />
  </AppDialog>
</template>
