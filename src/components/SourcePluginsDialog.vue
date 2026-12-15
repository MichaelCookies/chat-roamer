<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import type {
  ActiveTaskProbe,
  PluginInstallMode,
  PluginPackageSummary,
  PluginPermission,
} from "../../shared/types";
import { fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import PluginIcon from "./PluginIcon.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

type DialogTab = "sources" | "exporters" | "install";

interface PermissionMeta {
  label: string;
  desc: string;
  elevated: boolean;
}

const PERMISSION_META: Record<PluginPermission, PermissionMeta> = {
  read_sessions: {
    label: "读取本地会话记录",
    desc: "扫描并解析已选会话文件夹中的对话正文与附件",
    elevated: false,
  },
  live_status: {
    label: "检测实时生成状态",
    desc: "读取会话末尾动态以判断助手是否正在回复",
    elevated: false,
  },
  spawn_cli: {
    label: "后台唤醒本地助手",
    desc: "发送追问或联动协作时启动对应本地命令行续跑",
    elevated: true,
  },
  edit_client_config: {
    label: "写入客户端连接配置",
    desc: "在客户端配置文件中自动写入或移除连接与触发器",
    elevated: true,
  },
};

const INSTALL_MODE_LABELS: Record<PluginInstallMode, { label: string; tone: string }> = {
  builtin: { label: "内置", tone: "md3e-badge--tone-neutral" },
  copy: { label: "本地导入", tone: "md3e-badge--tone-secondary" },
  link: { label: "开发链接", tone: "md3e-badge--tone-tertiary" },
  github: { label: "GitHub 第三方", tone: "md3e-badge--tone-secondary" },
};

const sources = useSourcesStore();
const activeTab = ref<DialogTab>("sources");
const dirDrafts = reactive<Record<string, string>>({});
const busyIds = reactive<Record<string, boolean>>({});
const errorById = reactive<Record<string, string>>({});
const permOpen = reactive<Record<string, boolean>>({});
const savedHintId = ref("");
const reloadedHintId = ref("");
const confirmRemoveId = ref("");

const localInstallDir = ref("");
const localInstallMode = ref<"copy" | "link">("copy");
const githubRepoInput = ref("");
const installBusy = ref(false);
const globalError = ref("");
const globalNotice = ref("");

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

const sourcePackages = computed(() =>
  sources.state.packages.filter((p) => p.kind === "source"),
);
const exporterPackages = computed(() =>
  sources.state.packages.filter((p) => p.kind === "exporter"),
);

async function refreshStorageInfo() {
  if (!window.archiveDesktop?.getDataStorage) return;
  try {
    storageInfo.value = await window.archiveDesktop.getDataStorage();
  } catch {
    storageInfo.value = null;
  }
}

function syncDrafts(pkgs: PluginPackageSummary[], overwrite = false) {
  for (const pkg of pkgs) {
    if (pkg.kind !== "source") continue;
    if (overwrite || !(pkg.id in dirDrafts)) {
      dirDrafts[pkg.id] = pkg.rootDir ?? "";
    }
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) return;
    storageError.value = "";
    globalError.value = "";
    globalNotice.value = "";
    confirmRemoveId.value = "";
    syncDrafts(sources.state.packages, true);
    void sources.loadPackages().then(() => {
      syncDrafts(sources.state.packages, true);
    });
    void refreshStorageInfo();
  },
  { immediate: true },
);

watch(
  () => sources.state.packages,
  (pkgs) => {
    syncDrafts(pkgs, false);
  },
  { deep: true },
);

function formatPackageBadges(pkg: PluginPackageSummary): string[] {
  if (pkg.kind === "exporter") {
    const list: string[] = [];
    if (pkg.exporterSpec?.fileExtension) {
      list.push(`文件后缀 ${pkg.exporterSpec.fileExtension}`);
    }
    for (const opt of pkg.exporterSpec?.options ?? []) {
      list.push(opt.label);
    }
    return list;
  }
  const caps = pkg.sourceCapabilities ?? {};
  const list: string[] = [];
  if (caps.supportsToolCalls) list.push("工具步骤折叠");
  if (caps.supportsDeepLink) list.push("深链直达");
  if (caps.supportsCliScope) list.push("含 CLI 会话");
  if (caps.supportsArchivedScope) list.push("归档分类");
  if (caps.supportsGrounding) list.push("联网溯源");
  if (caps.supportsClientFileImport) list.push("临时文件载入");
  if (caps.supportsCollaboration) list.push("跨助手协作");
  return list;
}

function formatStatusLabel(pkg: PluginPackageSummary): { text: string; tone: "muted" | "ok" | "error" | "warn" } {
  if (!pkg.enabled) return { text: "已停用", tone: "muted" };
  if (pkg.kind === "exporter") return { text: "已启用", tone: "ok" };
  if (!pkg.grantedPermissions.includes("read_sessions")) {
    return { text: "读取权限已关闭", tone: "warn" };
  }
  if (!pkg.rootDir) return { text: "待选择会话文件夹", tone: "warn" };
  return pkg.dirExists
    ? { text: "目录就绪", tone: "ok" }
    : { text: "目录不存在", tone: "error" };
}

function statusColor(tone: "muted" | "ok" | "error" | "warn"): string {
  if (tone === "ok") return "var(--m3-primary)";
  if (tone === "error") return "var(--m3-error)";
  if (tone === "warn") return "var(--m3-tertiary)";
  return "var(--m3-on-surface-variant)";
}

async function toggleEnabled(pkg: PluginPackageSummary) {
  busyIds[pkg.id] = true;
  errorById[pkg.id] = "";
  try {
    const updated = await sources.updatePluginPackage(pkg.id, {
      enabled: !pkg.enabled,
    });
    if (updated.kind === "source") {
      dirDrafts[pkg.id] = updated.rootDir ?? dirDrafts[pkg.id] ?? "";
    }
  } catch (err) {
    errorById[pkg.id] =
      err instanceof Error ? err.message : "切换插件状态失败";
  } finally {
    busyIds[pkg.id] = false;
  }
}

async function togglePermission(pkg: PluginPackageSummary, perm: PluginPermission) {
  busyIds[pkg.id] = true;
  errorById[pkg.id] = "";
  const nextGranted = !pkg.grantedPermissions.includes(perm);
  try {
    await sources.updatePluginPackage(pkg.id, {
      grantedPermissions: { [perm]: nextGranted },
    });
  } catch (err) {
    errorById[pkg.id] =
      err instanceof Error ? err.message : "更新权限配置失败";
  } finally {
    busyIds[pkg.id] = false;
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

async function chooseLocalPluginDir() {
  const picker = window.archiveDesktop?.pickDirectory;
  if (!picker) return;
  const picked = await picker(localInstallDir.value);
  if (picked) {
    localInstallDir.value = picked;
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
    const updated = await sources.updatePluginPackage(pluginId, { rootDir: nextDir });
    dirDrafts[pluginId] = updated.rootDir ?? nextDir;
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

async function handleReload(pluginId: string) {
  busyIds[pluginId] = true;
  errorById[pluginId] = "";
  globalError.value = "";
  reloadedHintId.value = "";
  try {
    const updated = await sources.reloadPackage(pluginId);
    if (updated?.kind === "source") {
      dirDrafts[pluginId] = updated.rootDir ?? dirDrafts[pluginId] ?? "";
    }
    reloadedHintId.value = pluginId;
    setTimeout(() => {
      if (reloadedHintId.value === pluginId) reloadedHintId.value = "";
    }, 2200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : "热重载失败";
    errorById[pluginId] = msg;
    globalError.value = `插件 ${pluginId} 热重载失败：${msg}`;
  } finally {
    busyIds[pluginId] = false;
  }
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
    globalNotice.value =
      pkg.installMode === "link"
        ? `已解除开发链接「${pkg.name}」，本地开发文件夹保持完整未删除。`
        : `已卸载插件「${pkg.name}」。`;
  } catch (err) {
    errorById[pkg.id] = err instanceof Error ? err.message : "移除插件失败";
  } finally {
    busyIds[pkg.id] = false;
  }
}

async function handleLocalInstall() {
  const dirPath = localInstallDir.value.trim();
  if (!dirPath) {
    globalError.value = "请输入包含清单与入口文件的本地插件文件夹路径";
    return;
  }
  installBusy.value = true;
  globalError.value = "";
  globalNotice.value = "";
  try {
    const installed = await sources.installLocal(dirPath, localInstallMode.value);
    if (installed.kind === "source") {
      dirDrafts[installed.id] = installed.rootDir ?? "";
    }
    localInstallDir.value = "";
    activeTab.value = installed.kind === "exporter" ? "exporters" : "sources";
    globalNotice.value =
      `已${installed.installMode === "link" ? "链接开发" : "导入"}插件「${installed.name}」，高权限能力已默认关闭` +
      (installed.kind === "source" ? "，请先选择授权读取的本地会话文件夹。" : "。");
  } catch (err) {
    globalError.value = err instanceof Error ? err.message : "本地导入插件失败";
  } finally {
    installBusy.value = false;
  }
}

async function handleGithubInstall() {
  const spec = githubRepoInput.value.trim();
  if (!spec) {
    globalError.value = "请输入 GitHub 仓库短写或链接，如 owner/repo";
    return;
  }
  installBusy.value = true;
  globalError.value = "";
  globalNotice.value = "";
  try {
    const installed = await sources.installFromGithub(spec);
    if (installed.kind === "source") {
      dirDrafts[installed.id] = installed.rootDir ?? "";
    }
    githubRepoInput.value = "";
    activeTab.value = installed.kind === "exporter" ? "exporters" : "sources";
    globalNotice.value =
      `已从 GitHub 安装「${installed.name}」，高权限能力已默认关闭` +
      (installed.kind === "source" ? "，请先选择授权读取的本地会话文件夹。" : "。");
  } catch (err) {
    globalError.value = err instanceof Error ? err.message : "从 GitHub 安装插件失败";
  } finally {
    installBusy.value = false;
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

const currentList = computed(() =>
  activeTab.value === "exporters" ? exporterPackages.value : sourcePackages.value,
);
</script>

<template>
  <AppDialog :open="open" title="插件中心与存储管理" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div class="md3e-connected-group" role="tablist" aria-label="插件与存储分类">
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'sources'"
          class="md3e-connected-item md3e-tabular"
          :class="{ 'is-active': activeTab === 'sources' }"
          @click="activeTab = 'sources'"
        >
          对话来源 ({{ sourcePackages.length }})
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'exporters'"
          class="md3e-connected-item md3e-tabular"
          :class="{ 'is-active': activeTab === 'exporters' }"
          @click="activeTab = 'exporters'"
        >
          导出格式 ({{ exporterPackages.length }})
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="activeTab === 'install'"
          class="md3e-connected-item"
          :class="{ 'is-active': activeTab === 'install' }"
          @click="activeTab = 'install'"
        >
          安装与存储
        </button>
      </div>

      <div
        v-if="globalError || globalNotice"
        role="status"
        class="md3e-alert"
        :class="globalError ? 'md3e-alert--error' : 'md3e-alert--info'"
      >
        <span class="md3e-alert-text">{{ globalError || globalNotice }}</span>
        <button
          type="button"
          class="md3e-alert-close"
          aria-label="关闭提示"
          @click="globalError = ''; globalNotice = ''"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <div
        v-for="pkgErr in sources.state.packageErrors"
        :key="pkgErr.id"
        class="md3e-alert md3e-alert--warning"
      >
        <span class="md3e-alert-text">
          插件 {{ pkgErr.id }} 未就绪：{{ pkgErr.error }}
        </span>
        <button
          type="button"
          class="md3e-btn md3e-btn--tonal md3e-btn--sm"
          :disabled="busyIds[pkgErr.id]"
          @click="handleReload(pkgErr.id)"
        >
          <AppIcon name="refresh" :size="14" />
          <span>重新加载</span>
        </button>
      </div>

      <Transition name="md3e-tab-panel" mode="out-in">
        <div
          v-if="activeTab === 'sources' || activeTab === 'exporters'"
          :key="activeTab"
          style="display: grid; gap: 14px"
        >
          <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
            {{
              activeTab === "sources"
                ? "按需启停对话来源并分配可访问权限。第三方来源默认不读取环境变量，请显式指定允许访问的本地文件夹。"
                : "启用后的导出插件会自动出现在对话阅读页的导出菜单中，并支持按插件声明动态勾选导出选项。"
            }}
          </p>

          <div
            v-if="currentList.length === 0"
            class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card"
          >
            <p style="font-size: 13.5px; color: var(--m3-on-surface-variant)">
              暂无此类别插件，可前往「安装与存储」导入本地插件或从 GitHub 拉取。
            </p>
          </div>

          <div
            v-for="pkg in currentList"
            :key="pkg.id"
            class="md3e-card md3e-card--shape-lg plugin-manage-card"
            :class="pkg.enabled ? 'md3e-card--elevation-low' : 'md3e-card--elevation-base'"
          >
            <div class="plugin-manage-head">
              <div class="plugin-manage-title-wrap">
                <span class="brand-badge" style="width: 32px; height: 32px">
                  <PluginIcon :plugin-id="pkg.id" :size="18" />
                </span>
                <strong style="font-size: 15px">{{ pkg.name }}</strong>
                <span
                  class="md3e-tabular"
                  style="font-size: 12.5px; color: var(--m3-on-surface-variant)"
                >
                  v{{ pkg.version }}
                </span>
                <span
                  class="md3e-badge md3e-badge--shape-soft"
                  :class="INSTALL_MODE_LABELS[pkg.installMode].tone"
                >
                  {{ INSTALL_MODE_LABELS[pkg.installMode].label }}
                </span>
              </div>

              <div style="display: flex; align-items: center; gap: 12px; flex-shrink: 0">
                <span
                  style="font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap"
                  :style="{ color: statusColor(formatStatusLabel(pkg).tone) }"
                >
                  {{ formatStatusLabel(pkg).text }}
                </span>

                <label class="md3e-switch">
                  <input
                    type="checkbox"
                    class="md3e-switch-input"
                    :checked="pkg.enabled"
                    :disabled="busyIds[pkg.id]"
                    :aria-label="`启用 ${pkg.name} 插件`"
                    @change="toggleEnabled(pkg)"
                  />
                </label>
              </div>
            </div>

            <div
              v-if="pkg.installMode === 'github'"
              class="md3e-alert md3e-alert--warning"
              style="padding: 9px 12px; font-size: 12.5px"
            >
              <span class="md3e-alert-text">
                来自 GitHub 的第三方插件，高权限能力已默认关闭
                <template v-if="pkg.sourceSpec">（来源 {{ pkg.sourceSpec }}）</template>
              </span>
            </div>

            <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
              {{ pkg.description }}
            </p>

            <p
              v-if="pkg.installMode === 'link' && pkg.localDir"
              style="font-size: 12.5px; color: var(--m3-on-surface-variant); word-break: break-all"
            >
              开发目录：{{ pkg.localDir }}
            </p>

            <div class="conversation-card-meta">
              <span
                v-for="cap in formatPackageBadges(pkg)"
                :key="cap"
                class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft"
              >
                {{ cap }}
              </span>
            </div>

            <div v-if="pkg.kind === 'source'" class="plugin-dir-row">
              <input
                v-model="dirDrafts[pkg.id]"
                type="text"
                class="md3e-input"
                :placeholder="
                  pkg.origin === 'external'
                    ? '请输入授权该插件读取的本地会话文件夹路径'
                    : `默认：${pkg.defaultDirHint || ''}`
                "
                :disabled="busyIds[pkg.id]"
                @keydown.enter="saveRootDir(pkg.id)"
              />
              <button
                v-if="canPickDirectory"
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--sm"
                style="color: var(--m3-on-surface)"
                :disabled="busyIds[pkg.id]"
                @click="chooseDirInDesktop(pkg.id)"
              >
                <AppIcon name="folder" :size="15" />
                选择文件夹
              </button>
              <button
                type="button"
                class="md3e-btn md3e-btn--sm"
                :class="pkg.origin === 'external' && !pkg.rootDir ? 'md3e-btn--tonal' : 'md3e-btn--text'"
                :disabled="busyIds[pkg.id]"
                @click="saveRootDir(pkg.id)"
              >
                <AppIcon
                  v-if="savedHintId === pkg.id"
                  name="check"
                  :size="15"
                />
                {{ savedHintId === pkg.id ? "已保存" : "应用目录" }}
              </button>
            </div>

            <template v-if="pkg.permissions.length > 0">
              <div v-if="pkg.origin === 'external'" class="plugin-perm-grid">
                <button
                  v-for="perm in pkg.permissions"
                  :key="perm"
                  type="button"
                  role="checkbox"
                  :aria-checked="pkg.grantedPermissions.includes(perm)"
                  class="md3e-selectable plugin-perm-card"
                  :class="{ 'is-selected': pkg.grantedPermissions.includes(perm) }"
                  :disabled="busyIds[pkg.id]"
                  @click="togglePermission(pkg, perm)"
                >
                  <div class="plugin-perm-head">
                    <span>{{ PERMISSION_META[perm].label }}</span>
                    <span
                      v-if="PERMISSION_META[perm].elevated"
                      class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft"
                      style="font-size: 11px; height: 20px; padding: 0 7px"
                    >
                      高权限
                    </span>
                  </div>
                  <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
                </button>
              </div>

              <div
                v-else
                class="mcp-details md3e-disclosure"
                :class="{ 'is-open': permOpen[pkg.id] }"
              >
                <button
                  type="button"
                  class="mcp-details-summary"
                  :aria-expanded="Boolean(permOpen[pkg.id])"
                  @click="permOpen[pkg.id] = !permOpen[pkg.id]"
                >
                  <span class="md3e-tabular">
                    权限授权（已开启 {{ pkg.grantedPermissions.length }} / {{ pkg.permissions.length }} 项）
                  </span>
                  <AppIcon name="chevron-down" :size="17" class="md3e-disclosure-chevron" />
                </button>
                <div class="md3e-collapse" :class="{ 'is-open': permOpen[pkg.id] }">
                  <div class="md3e-collapse-inner">
                    <div class="plugin-perm-grid" style="padding: 4px 12px 12px">
                      <button
                        v-for="perm in pkg.permissions"
                        :key="perm"
                        type="button"
                        role="checkbox"
                        :aria-checked="pkg.grantedPermissions.includes(perm)"
                        class="md3e-selectable plugin-perm-card"
                        :class="{ 'is-selected': pkg.grantedPermissions.includes(perm) }"
                        :disabled="busyIds[pkg.id]"
                        @click="togglePermission(pkg, perm)"
                      >
                        <div class="plugin-perm-head">
                          <span>{{ PERMISSION_META[perm].label }}</span>
                          <span
                            v-if="PERMISSION_META[perm].elevated"
                            class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft"
                            style="font-size: 11px; height: 20px; padding: 0 7px"
                          >
                            高权限
                          </span>
                        </div>
                        <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </template>

            <div class="plugin-card-actions">
              <span
                style="font-size: 12px; color: var(--m3-on-surface-variant)"
              >
                {{ pkg.author ? `作者 ${pkg.author}` : `标识 ${pkg.id}` }}
              </span>

              <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
                <button
                  type="button"
                  class="md3e-btn md3e-btn--sm"
                  :class="pkg.installMode === 'link' ? 'md3e-btn--tonal' : 'md3e-btn--text'"
                  :disabled="busyIds[pkg.id]"
                  @click="handleReload(pkg.id)"
                >
                  <AppIcon
                    :name="reloadedHintId === pkg.id ? 'check' : 'refresh'"
                    :size="15"
                  />
                  <span>{{ reloadedHintId === pkg.id ? "已热重载" : "热重载" }}</span>
                </button>

                <template v-if="pkg.origin === 'external'">
                  <template v-if="confirmRemoveId === pkg.id">
                    <button
                      type="button"
                      class="md3e-btn md3e-btn--text md3e-btn--sm"
                      style="color: var(--m3-error)"
                      :disabled="busyIds[pkg.id]"
                      @click="confirmRemove(pkg)"
                    >
                      {{ pkg.installMode === "link" ? "确认解除链接" : "确认卸载" }}
                    </button>
                    <button
                      type="button"
                      class="md3e-btn md3e-btn--text md3e-btn--sm"
                      :disabled="busyIds[pkg.id]"
                      @click="confirmRemoveId = ''"
                    >
                      取消
                    </button>
                  </template>
                  <button
                    v-else
                    type="button"
                    class="md3e-btn md3e-btn--text md3e-btn--sm"
                    style="color: var(--m3-error)"
                    :disabled="busyIds[pkg.id]"
                    @click="confirmRemoveId = pkg.id"
                  >
                    <AppIcon name="close" :size="15" />
                    <span>{{ pkg.installMode === "link" ? "解除开发链接" : "卸载插件" }}</span>
                  </button>
                </template>
              </div>
            </div>

            <div v-if="errorById[pkg.id]" class="md3e-alert md3e-alert--error">
              {{ errorById[pkg.id] }}
            </div>
          </div>
        </div>

        <div v-else key="install" style="display: grid; gap: 14px">
          <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
            <div class="plugin-manage-head">
              <div class="plugin-manage-title-wrap">
                <span class="brand-badge" style="width: 32px; height: 32px">
                  <AppIcon name="puzzle" :size="17" />
                </span>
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
                @click="localInstallMode = 'copy'"
              >
                <div class="plugin-perm-head">
                  <span>复制安装</span>
                </div>
                <span class="plugin-perm-desc">拷贝至受管插件目录并持久化管理，适合日常使用</span>
              </button>

              <button
                type="button"
                class="md3e-selectable plugin-perm-card"
                :class="{ 'is-selected': localInstallMode === 'link' }"
                :disabled="installBusy"
                @click="localInstallMode = 'link'"
              >
                <div class="plugin-perm-head">
                  <span>链接开发目录</span>
                </div>
                <span class="plugin-perm-desc">直接指向本地开发文件夹，改完代码点击热重载秒级生效</span>
              </button>
            </div>

            <div class="plugin-dir-row">
              <input
                v-model="localInstallDir"
                type="text"
                class="md3e-input"
                placeholder="输入包含 manifest.json、main.js 与 icon.svg 的本地路径"
                :disabled="installBusy"
                @keydown.enter="handleLocalInstall"
              />
              <button
                v-if="canPickDirectory"
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--sm"
                style="color: var(--m3-on-surface)"
                :disabled="installBusy"
                @click="chooseLocalPluginDir"
              >
                <AppIcon name="folder" :size="15" />
                选择文件夹
              </button>
              <button
                type="button"
                class="md3e-btn md3e-btn--filled md3e-btn--sm"
                :disabled="installBusy"
                @click="handleLocalInstall"
              >
                <AppIcon name="plus" :size="15" />
                {{ localInstallMode === "link" ? "建立开发链接" : "导入插件" }}
              </button>
            </div>
          </div>

          <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
            <div class="plugin-manage-head">
              <div class="plugin-manage-title-wrap">
                <span class="brand-badge" style="width: 32px; height: 32px">
                  <AppIcon name="download" :size="17" />
                </span>
                <strong style="font-size: 15px">从 GitHub 仓库拉取安装</strong>
              </div>
            </div>

            <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
              仅通过 HTTPS 拉取仓库中的 manifest.json、main.js 与 icon.svg 三个静态文件，不在本机执行任何安装脚本，高权限默认关闭。
            </p>

            <div class="plugin-dir-row">
              <input
                v-model="githubRepoInput"
                type="text"
                class="md3e-input"
                placeholder="输入 owner/repo、owner/repo@v1.0.0 或 GitHub 目录链接"
                :disabled="installBusy"
                @keydown.enter="handleGithubInstall"
              />
              <button
                type="button"
                class="md3e-btn md3e-btn--filled md3e-btn--sm"
                :disabled="installBusy"
                @click="handleGithubInstall"
              >
                <AppIcon name="download" :size="15" />
                拉取并安装
              </button>
            </div>
          </div>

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
              保存个人收藏星标、自定义标签、阅读批注以及插件权限与协作队列配置。切换新空目录时会自动迁移现有数据并重启应用。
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
        </div>
      </Transition>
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
