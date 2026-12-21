<script setup lang="ts">
import { ref } from "vue";
import type {
  ActiveTaskProbe,
  ClientConnectionStatus,
  ClientFileLockDetails,
  Harness,
} from "../../shared/types";
import { ApiError, fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import ClientRestartDialog from "./ClientRestartDialog.vue";
import { UiAvatar, UiButton, UiSettingGroup } from "./ui";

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

const clientRestartState = ref<{
  open: boolean;
  harness: Harness | "";
  label: string;
  mode: "lock" | "reload";
  busy: boolean;
  lockedFile: string;
  runningProcessNames: string[];
  canRestartClient: boolean;
  feedbackError: string;
  suggestForce: boolean;
  activeProbe: ActiveTaskProbe | null;
  retryManualFn: (() => Promise<void>) | null;
}>({
  open: false,
  harness: "",
  label: "",
  mode: "reload",
  busy: false,
  lockedFile: "",
  runningProcessNames: [],
  canRestartClient: false,
  feedbackError: "",
  suggestForce: false,
  activeProbe: null,
  retryManualFn: null,
});

async function openClientRestartDialog(options: {
  harness: Harness;
  label: string;
  mode: "lock" | "reload";
  lockError?: ClientFileLockDetails;
  retryManualFn?: (() => Promise<void>) | null;
}) {
  const info = props.clients?.[options.harness];
  const lockProcesses = options.lockError?.runningProcesses.map((p) => p.name) ?? [];
  const runningProcessNames = Array.from(
    new Set([...lockProcesses, ...(info?.runningProcessNames ?? [])]),
  );
  let activeProbe: ActiveTaskProbe | null = null;
  try {
    activeProbe = await fetchActiveTasks();
  } catch {
    activeProbe = null;
  }
  clientRestartState.value = {
    open: true,
    harness: options.harness,
    label: options.label,
    mode: options.mode,
    busy: false,
    lockedFile: options.lockError?.lockedFile || "",
    runningProcessNames,
    canRestartClient:
      options.lockError?.canRestartClient ?? Boolean(info?.canRestartClient),
    feedbackError: "",
    suggestForce: false,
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
    await sources.loadClientConnections();
  }
}

async function handleConfirmClientRestart(forceAfterTimeout: boolean) {
  const harness = clientRestartState.value.harness;
  if (!harness) return;
  clientRestartState.value.busy = true;
  clientRestartState.value.feedbackError = "";
  emit("error", "");
  emit("notice", "");
  try {
    const result = await sources.restartClient(harness, {
      confirmed: true,
      forceAfterTimeout,
      resyncConfig: true,
      relaunch: true,
    });
    if (!result.ok) {
      clientRestartState.value.feedbackError = result.message;
      clientRestartState.value.suggestForce = result.stillRunningPids.length > 0;
      return;
    }
    clientRestartState.value.open = false;
    clientRestartState.value.retryManualFn = null;
    emit("notice", result.message);
  } catch (err) {
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED") {
      clientRestartState.value.feedbackError = err.message;
      clientRestartState.value.suggestForce = true;
    } else {
      clientRestartState.value.feedbackError =
        err instanceof Error ? err.message : String(err);
    }
  } finally {
    clientRestartState.value.busy = false;
  }
}

async function handleClientToggle(harness: Harness, label: string) {
  const isConnected = Boolean(props.clients?.[harness]?.connected);
  const action: "install" | "uninstall" = isConnected ? "uninstall" : "install";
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
          nextStatus?.healthState === "needs_reload"
            ? `已写入 ${label} 配置，检测到软件正在运行，点击「重启生效」即可加载新版 MCP 工具。`
            : `已按 ${label} 官方格式写入接入与自动接收配置，启动对应软件后自动握手。`,
        );
      } else {
        emit("notice", `已断开 ${label} 自动连接配置。`);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED" && err.lockError) {
        await openClientRestartDialog({
          harness,
          label,
          mode: "lock",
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
  const execute = async () => {
    emit("update:saving", true);
    emit("error", "");
    emit("notice", "");
    try {
      const updated = await sources.connectClient(harness, "install");
      const nextStatus = updated.clients?.[harness];
      emit(
        "notice",
        nextStatus?.healthState === "needs_reload"
          ? `已将 ${label} 配置同步至最新版本，点击「重启生效」即可刷新客户端会话。`
          : `已将 ${label} 的配置同步至当前端口与脚本路径。`,
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED" && err.lockError) {
        await openClientRestartDialog({
          harness,
          label,
          mode: "lock",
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

function clientStatusColor(info?: ClientConnectionStatus): string {
  if (info?.healthState === "drifted") return "var(--m3-error)";
  if (info?.healthState === "needs_reload") return "var(--m3-primary)";
  if (info?.healthState === "active") return "var(--m3-success)";
  return "var(--m3-on-surface-variant)";
}

function clientStatusSummary(info?: ClientConnectionStatus): string {
  if (!info) return "未配置自动接入";
  if (info.healthState === "drifted") {
    return info.driftReason || "配置与当前运行实例不一致，需重新同步";
  }
  if (!info.connected || info.healthState === "unconfigured") {
    return "未配置自动接入";
  }
  if (info.healthState === "needs_reload") {
    return info.reloadReason || "新配置或新版工具待生效，重启对应软件即可加载";
  }
  if (info.healthState === "active") {
    return "已连接且会话在线";
  }
  return "配置就绪，启动对应软件后自动握手";
}
</script>

<template>
  <UiSettingGroup v-if="assistantList.length > 0">
    <div v-for="item in assistantList" :key="item.id" class="settings-row">
      <div class="assistant-connect-name">
        <UiAvatar kind="plugin" :plugin-id="item.id" :size="16" />
        <div style="display: grid; gap: 2px; min-width: 0">
          <span>{{ item.name }}</span>
          <span
            style="font-size: 11.5px; font-weight: 400"
            :style="{ color: clientStatusColor(clients?.[item.id]) }"
          >
            {{ clientStatusSummary(clients?.[item.id]) }}
          </span>
        </div>
      </div>
      <div class="assistant-connect-actions">
        <UiButton
          v-if="
            clients?.[item.id]?.canRestartClient &&
            (clients?.[item.id]?.healthState === 'needs_reload' ||
              clients?.[item.id]?.lockError)
          "
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="
            openClientRestartDialog({
              harness: item.id,
              label: item.name,
              mode: clients?.[item.id]?.lockError ? 'lock' : 'reload',
              lockError: clients?.[item.id]?.lockError,
              retryManualFn: () => handleClientResync(item.id, item.name),
            })
          "
        >
          {{ clients?.[item.id]?.lockError ? "处理占用" : "重启生效" }}
        </UiButton>
        <UiButton
          v-if="
            clients?.[item.id]?.connected ||
            clients?.[item.id]?.healthState === 'drifted'
          "
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="handleClientResync(item.id, item.name)"
        >
          重新同步
        </UiButton>
        <UiButton
          variant="ghost"
          :tone="clients?.[item.id]?.connected ? 'danger' : 'primary'"
          :disabled="saving"
          @click="handleClientToggle(item.id, item.name)"
        >
          {{ clients?.[item.id]?.connected ? "断开连接" : "一键连接" }}
        </UiButton>
      </div>
    </div>
  </UiSettingGroup>

  <ClientRestartDialog
    :open="clientRestartState.open"
    :client-label="clientRestartState.label"
    :mode="clientRestartState.mode"
    :busy="clientRestartState.busy"
    :locked-file="clientRestartState.lockedFile"
    :running-process-names="clientRestartState.runningProcessNames"
    :can-restart-client="clientRestartState.canRestartClient"
    :feedback-error="clientRestartState.feedbackError"
    :suggest-force="clientRestartState.suggestForce"
    :active-probe="clientRestartState.activeProbe"
    @cancel="closeClientRestartDialog"
    @retry-manual="handleManualRetryAfterLock"
    @confirm-restart="handleConfirmClientRestart"
  />
</template>
