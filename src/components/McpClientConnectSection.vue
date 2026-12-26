<script setup lang="ts">
import { ref } from "vue";
import type {
  ActiveTaskProbe,
  ClientConnectionStatus,
  ClientFileLockDetails,
  Harness,
} from "../../shared/types";
import { ApiError, fetchActiveTasks } from "../lib/api";
import { formatClockTime } from "../lib/mail-display";
import { useSourcesStore } from "../stores/sources";
import ClientRestartDialog from "./ClientRestartDialog.vue";
import {
  UiAvatar,
  UiButton,
  UiCard,
  UiFlyout,
  UiIcon,
  UiIconButton,
  UiMenuItem,
  UiSettingGroup,
  UiSpinner,
} from "./ui";

const props = defineProps<{
  assistantList: Array<{ id: Harness; name: string }>;
  clients: Record<Harness, ClientConnectionStatus> | undefined;
  saving: boolean;
  runWithTaskProbe: (
    actionLabel: string,
    task: () => Promise<void>,
  ) => Promise<void>;
}>();

const emit = defineEmits<{
  "update:saving": [value: boolean];
  notice: [message: string];
  error: [message: string];
}>();

const sources = useSourcesStore();
const openMenuId = ref<string>("");
const expandedDiagId = ref<string>("");

const clientRestartState = ref<{
  open: boolean;
  harness: Harness | "";
  label: string;
  mode: "lock" | "reload";
  resyncAction: "install" | "uninstall";
  terminateMode: "graceful_then_force" | "immediate_force";
  busy: boolean;
  lockedFile: string;
  canRestartClient: boolean;
  feedbackError: string;
  forceFallback: boolean;
  activeProbe: ActiveTaskProbe | null;
  retryManualFn: (() => Promise<void>) | null;
}>({
  open: false,
  harness: "",
  label: "",
  mode: "reload",
  resyncAction: "install",
  terminateMode: "graceful_then_force",
  busy: false,
  lockedFile: "",
  canRestartClient: false,
  feedbackError: "",
  forceFallback: false,
  activeProbe: null,
  retryManualFn: null,
});

function toggleDiag(id: string) {
  openMenuId.value = "";
  expandedDiagId.value = expandedDiagId.value === id ? "" : id;
}

async function openClientRestartDialog(options: {
  harness: Harness;
  label: string;
  mode: "lock" | "reload";
  resyncAction?: "install" | "uninstall";
  lockError?: ClientFileLockDetails;
  retryManualFn?: (() => Promise<void>) | null;
}) {
  openMenuId.value = "";
  const info = props.clients?.[options.harness];
  let activeProbe: ActiveTaskProbe | null = null;
  try {
    activeProbe = await fetchActiveTasks();
  } catch {
    activeProbe = {
      busy: true,
      runningConversations: [],
      pendingQueueCount: 0,
      incomplete: true,
    };
  }
  clientRestartState.value = {
    open: true,
    harness: options.harness,
    label: options.label,
    mode: options.mode,
    resyncAction: options.resyncAction ?? "install",
    terminateMode: info?.preferredTerminateMode ?? "graceful_then_force",
    busy: false,
    lockedFile: options.lockError?.lockedFile || "",
    canRestartClient:
      options.lockError?.canRestartClient ?? Boolean(info?.canRestartClient),
    feedbackError: "",
    forceFallback: false,
    activeProbe,
    retryManualFn: options.retryManualFn ?? null,
  };
}

function closeClientRestartDialog() {
  if (clientRestartState.value.busy) return;
  clientRestartState.value.open = false;
  clientRestartState.value.retryManualFn = null;
}

async function handleManualRetryAfterLock() {
  const retry = clientRestartState.value.retryManualFn;
  clientRestartState.value.open = false;
  clientRestartState.value.retryManualFn = null;
  if (retry) {
    await retry();
  } else {
    await sources.loadClientConnections(true);
  }
}

async function handleConfirmClientRestart(forceRequested: boolean) {
  const harness = clientRestartState.value.harness;
  if (!harness) return;
  clientRestartState.value.busy = true;
  clientRestartState.value.feedbackError = "";
  emit("error", "");
  emit("notice", "");
  try {
    const isUninstall = clientRestartState.value.resyncAction === "uninstall";
    const result = await sources.restartClient(harness, {
      confirmed: true,
      immediateForce: forceRequested,
      forceAfterTimeout: forceRequested,
      resyncConfig: true,
      resyncAction: clientRestartState.value.resyncAction,
      relaunch: !isUninstall,
    });
    if (!result.ok) {
      clientRestartState.value.feedbackError = result.message;
      clientRestartState.value.forceFallback = true;
      return;
    }
    clientRestartState.value.open = false;
    clientRestartState.value.retryManualFn = null;
    emit("notice", result.message);
  } catch (err) {
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED") {
      clientRestartState.value.mode = "lock";
      clientRestartState.value.lockedFile = err.lockError?.lockedFile || "";
      clientRestartState.value.forceFallback = true;
      clientRestartState.value.feedbackError = err.message;
    } else {
      clientRestartState.value.feedbackError =
        err instanceof Error ? err.message : String(err);
    }
  } finally {
    clientRestartState.value.busy = false;
  }
}

async function handleDeclineClientRestart() {
  const harness = clientRestartState.value.harness;
  if (!harness) return;
  clientRestartState.value.busy = true;
  clientRestartState.value.feedbackError = "";
  emit("error", "");
  emit("notice", "");
  try {
    const result = await sources.declineClientRestart(harness);
    clientRestartState.value.open = false;
    clientRestartState.value.retryManualFn = null;
    emit("notice", result.message);
  } catch (err) {
    clientRestartState.value.feedbackError =
      err instanceof Error ? err.message : String(err);
  } finally {
    clientRestartState.value.busy = false;
  }
}

function hasInstalledConfig(info?: ClientConnectionStatus): boolean {
  return Boolean(
    info &&
      (info.configured ||
        info.configState !== "unconfigured" ||
        info.hookState !== "unconfigured"),
  );
}

async function handleClientToggle(harness: Harness, label: string, action: "install" | "uninstall") {
  openMenuId.value = "";
  const execute = async () => {
    emit("update:saving", true);
    emit("error", "");
    emit("notice", "");
    try {
      const updated = await sources.connectClient(harness, action);
      const nextStatus = updated.clients?.[harness];
      if (action === "install") {
        emit(
          "notice",
          nextStatus?.viewStatus === "disconnected_running"
            ? `已写入 ${label} 配置，可点「重新连接」唤醒客户端接入。`
            : `已写入 ${label} 连接配置。`,
        );
      } else {
        emit("notice", `已断开并移除 ${label} 自动连接配置。`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED" && err.lockError) {
        await openClientRestartDialog({
          harness,
          label,
          mode: "lock",
          resyncAction: action,
          lockError: err.lockError,
          retryManualFn: execute,
        });
      } else {
        emit("error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      emit("update:saving", false);
    }
  };

  if (action === "install") {
    await props.runWithTaskProbe(`连接并写入 ${label} 配置`, execute);
  } else {
    await execute();
  }
}

async function handleClientResync(harness: Harness, label: string) {
  openMenuId.value = "";
  const execute = async () => {
    emit("update:saving", true);
    emit("error", "");
    emit("notice", "");
    try {
      await sources.connectClient(harness, "install");
      emit("notice", `已同步 ${label} 配置文件（保留客户端自定义设置）。`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED" && err.lockError) {
        await openClientRestartDialog({
          harness,
          label,
          mode: "lock",
          resyncAction: "install",
          lockError: err.lockError,
          retryManualFn: execute,
        });
      } else {
        emit("error", err instanceof Error ? err.message : String(err));
      }
    } finally {
      emit("update:saving", false);
    }
  };
  await props.runWithTaskProbe(`重新同步 ${label} 配置`, execute);
}

async function handleClientReconnect(harness: Harness, label: string) {
  openMenuId.value = "";
  emit("update:saving", true);
  emit("error", "");
  emit("notice", "");
  try {
    const res = await sources.reconnectClient(harness);
    emit("notice", res.message);
  } catch (err) {
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED" && err.lockError) {
      await openClientRestartDialog({
        harness,
        label,
        mode: "lock",
        resyncAction: "install",
        lockError: err.lockError,
        retryManualFn: () => handleClientReconnect(harness, label),
      });
    } else {
      emit("error", err instanceof Error ? err.message : String(err));
    }
  } finally {
    emit("update:saving", false);
  }
}

async function handleRecheck() {
  emit("update:saving", true);
  try {
    await sources.loadClientConnections(true);
  } finally {
    emit("update:saving", false);
  }
}

function clientStatusColor(info?: ClientConnectionStatus): string {
  const vs = info?.viewStatus;
  if (
    vs === "drifted" ||
    vs === "config_locked" ||
    vs === "config_invalid" ||
    vs === "client_disabled" ||
    vs === "recovery_failed"
  ) {
    return "var(--m3-error)";
  }
  if (vs === "connecting" || vs === "syncing_tools") {
    return "var(--m3-primary)";
  }
  if (
    vs === "disconnected_running" ||
    vs === "tools_stale" ||
    vs === "tools_timeout" ||
    vs === "no_tools" ||
    vs === "probe_unknown"
  ) {
    return "var(--m3-warning)";
  }
  if (vs === "ready") {
    return "var(--m3-success)";
  }
  return "var(--m3-on-surface-variant)";
}

function clientStatusSummary(info: ClientConnectionStatus | undefined, label: string): string {
  if (info?.statusText) return info.statusText;
  if (!info || !hasInstalledConfig(info)) {
    return "未连接";
  }
  if (info.connected) {
    return typeof info.loadedToolCount === "number" && info.loadedToolCount > 0
      ? `已连接（已同步 ${info.loadedToolCount} 个工具）`
      : "已连接";
  }
  return `尚未连接（未检测到 ${label} 运行）`;
}

function configStateLabel(state?: string): string {
  if (state === "valid") return "正常";
  if (state === "missing") return "未写入";
  if (state === "drifted") return "待同步";
  if (state === "invalid") return "格式异常";
  if (state === "locked") return "文件被占用";
  if (state === "client_disabled") return "已在助手内停用";
  return "未知";
}

function bridgeRuntimeLabel(runtime?: string): string {
  if (runtime === "standalone_node") return "独立 Node.js 桥接";
  if (runtime === "electron_node") return "内置运行时桥接";
  if (runtime === "http") return "HTTP 直连";
  return "未配置";
}

function processStateLabel(info?: ClientConnectionStatus): string {
  const diag = info?.diagnostic;
  if (!diag) return "未知";
  const ms = typeof diag.processProbeMs === "number" ? `（${diag.processProbeMs}ms）` : "";
  if (diag.processState === "running") return `运行中${ms}`;
  if (diag.processState === "unknown") {
    return `探测超时或未知（${diag.processProbeError || "unknown"}）`;
  }
  return `未检测到进程${ms}`;
}
</script>

<template>
  <UiSettingGroup v-if="assistantList.length > 0">
    <div v-for="(item, idx) in assistantList" :key="item.id" class="assistant-connect-item">
      <div class="settings-row">
        <div class="assistant-connect-name">
          <UiAvatar kind="plugin" :plugin-id="item.id" :size="16" />
          <div style="display: grid; gap: 2px; min-width: 0">
            <span>{{ item.name }}</span>
            <span
              class="md3e-tabular"
              style="font-size: 11.5px; font-weight: 400; display: inline-flex; align-items: center; gap: 5px"
              :style="{ color: clientStatusColor(clients?.[item.id]) }"
            >
              <UiSpinner
                v-if="
                  clients?.[item.id]?.viewStatus === 'connecting' ||
                  clients?.[item.id]?.viewStatus === 'syncing_tools'
                "
                inline
              />
              <span>{{ clientStatusSummary(clients?.[item.id], item.name) }}</span>
            </span>
          </div>
        </div>

        <div class="assistant-connect-actions">
          <UiButton
            v-if="clients?.[item.id]?.primaryAction === 'resolve_lock'"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="
              openClientRestartDialog({
                harness: item.id,
                label: item.name,
                mode: 'lock',
                resyncAction: 'install',
                lockError: clients?.[item.id]?.lockError,
                retryManualFn: () => handleClientResync(item.id, item.name),
              })
            "
          >
            处理占用
          </UiButton>
          <UiButton
            v-else-if="clients?.[item.id]?.primaryAction === 'repair_config'"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="handleClientResync(item.id, item.name)"
          >
            {{ clients?.[item.id]?.viewStatus === "drifted" ? "更新配置" : "修复配置" }}
          </UiButton>
          <UiButton
            v-else-if="clients?.[item.id]?.primaryAction === 'reconnect'"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="handleClientReconnect(item.id, item.name)"
          >
            重新连接
          </UiButton>
          <UiButton
            v-else-if="clients?.[item.id]?.primaryAction === 'refresh_tools'"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="handleClientReconnect(item.id, item.name)"
          >
            刷新工具
          </UiButton>
          <UiButton
            v-else-if="clients?.[item.id]?.primaryAction === 'recheck'"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="handleRecheck()"
          >
            重新检测
          </UiButton>
          <UiButton
            v-else-if="!hasInstalledConfig(clients?.[item.id])"
            variant="ghost"
            tone="primary"
            :disabled="saving"
            @click="handleClientToggle(item.id, item.name, 'install')"
          >
            一键连接
          </UiButton>

          <UiFlyout
            v-if="hasInstalledConfig(clients?.[item.id])"
            :open="openMenuId === item.id"
            :direction="idx === assistantList.length - 1 ? 'up' : 'down'"
            align="end"
            aria-label="更多操作"
            @close="openMenuId = ''"
          >
            <template #anchor>
              <UiIconButton
                variant="ghost"
                size="xs"
                :disabled="saving"
                :active="openMenuId === item.id"
                :aria-label="`${item.name} 更多操作`"
                title="更多操作"
                @click.stop="openMenuId = openMenuId === item.id ? '' : item.id"
              >
                <UiIcon name="dots" :size="16" />
              </UiIconButton>
            </template>
            <UiMenuItem @click="toggleDiag(item.id)">
              <UiIcon name="info" :size="15" />
              <span>{{ expandedDiagId === item.id ? "收起连接诊断" : "查看连接诊断" }}</span>
            </UiMenuItem>
            <UiMenuItem
              :disabled="saving"
              @click="handleClientResync(item.id, item.name)"
            >
              <UiIcon name="refresh" :size="15" />
              <span>重新同步配置</span>
            </UiMenuItem>
            <UiMenuItem
              v-if="
                clients?.[item.id]?.canRestartClient &&
                (clients?.[item.id]?.serverReloadMode !== 'config_change' ||
                  clients?.[item.id]?.viewStatus === 'config_locked' ||
                  clients?.[item.id]?.viewStatus === 'recovery_failed')
              "
              :disabled="saving"
              @click="
                openClientRestartDialog({
                  harness: item.id,
                  label: item.name,
                  mode: 'reload',
                  resyncAction: 'install',
                })
              "
            >
              <UiIcon name="update" :size="15" />
              <span>重启 {{ item.name }}</span>
            </UiMenuItem>
            <div class="md3e-menu-divider" />
            <UiMenuItem
              tone="danger"
              :disabled="saving"
              @click="handleClientToggle(item.id, item.name, 'uninstall')"
            >
              <UiIcon name="link-off" :size="15" />
              <span>断开连接</span>
            </UiMenuItem>
          </UiFlyout>
        </div>
      </div>

      <UiCard
        v-if="expandedDiagId === item.id && clients?.[item.id]?.diagnostic"
        elevation="low"
        shape="md"
        class="assistant-connect-diag md3e-tabular"
      >
        <div class="assistant-connect-diag-row">
          <span>
            连接配置：{{ configStateLabel(clients[item.id].diagnostic!.configState) }}（响应监听：{{ configStateLabel(clients[item.id].diagnostic!.hookState) }}）
          </span>
          <span>{{ bridgeRuntimeLabel(clients[item.id].diagnostic!.bridgeRuntime) }}</span>
        </div>
        <div class="assistant-connect-diag-row">
          <span>客户端进程：{{ processStateLabel(clients[item.id]) }}</span>
          <span>
            实时会话：{{ clients[item.id].diagnostic!.sessionId ? (clients[item.id].diagnostic!.streamConnected ? "在线通知流" : "已握手") : "尚未建立" }}
          </span>
        </div>
        <div
          v-if="clients[item.id].diagnostic!.lastHandshakeAt || clients[item.id].diagnostic!.lastToolsSyncAt"
          class="assistant-connect-diag-row"
        >
          <span v-if="clients[item.id].diagnostic!.lastHandshakeAt">
            最近握手：{{ formatClockTime(clients[item.id].diagnostic!.lastHandshakeAt) }}
          </span>
          <span v-if="clients[item.id].diagnostic!.lastToolsSyncAt">
            最近同步工具：{{ formatClockTime(clients[item.id].diagnostic!.lastToolsSyncAt) }}
          </span>
        </div>
        <div v-if="clients[item.id].diagnostic!.lastError" class="assistant-connect-diag-row">
          <span>诊断说明：{{ clients[item.id].diagnostic!.lastError }}</span>
        </div>
      </UiCard>
    </div>
  </UiSettingGroup>

  <ClientRestartDialog
    :open="clientRestartState.open"
    :client-label="clientRestartState.label"
    :mode="clientRestartState.mode"
    :terminate-mode="clientRestartState.terminateMode"
    :busy="clientRestartState.busy"
    :locked-file="clientRestartState.lockedFile"
    :can-restart-client="clientRestartState.canRestartClient"
    :feedback-error="clientRestartState.feedbackError"
    :force-fallback="clientRestartState.forceFallback"
    :active-probe="clientRestartState.activeProbe"
    @cancel="closeClientRestartDialog"
    @retry-manual="handleManualRetryAfterLock"
    @confirm-restart="handleConfirmClientRestart"
    @decline-restart="handleDeclineClientRestart"
  />
</template>
