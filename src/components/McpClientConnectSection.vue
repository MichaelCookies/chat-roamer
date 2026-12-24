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
import {
  UiAvatar,
  UiButton,
  UiFlyout,
  UiIcon,
  UiIconButton,
  UiMenuItem,
  UiSettingGroup,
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

const clientRestartState = ref<{
  open: boolean;
  harness: Harness | "";
  label: string;
  mode: "lock" | "reload";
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
  terminateMode: "graceful_then_force",
  busy: false,
  lockedFile: "",
  canRestartClient: false,
  feedbackError: "",
  forceFallback: false,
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
  openMenuId.value = "";
  const info = props.clients?.[options.harness];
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
    terminateMode: info?.preferredTerminateMode ?? "graceful_then_force",
    busy: false,
    lockedFile: options.lockError?.lockedFile || "",
    canRestartClient:
      options.lockError?.canRestartClient ?? Boolean(info?.canRestartClient),
    feedbackError: "",
    forceFallback: options.mode === "lock",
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

async function handleConfirmClientRestart(immediateForce: boolean) {
  const harness = clientRestartState.value.harness;
  if (!harness) return;
  clientRestartState.value.busy = true;
  clientRestartState.value.feedbackError = "";
  emit("error", "");
  emit("notice", "");
  try {
    const result = await sources.restartClient(harness, {
      confirmed: true,
      immediateForce,
      forceAfterTimeout: true,
      resyncConfig: true,
      relaunch: true,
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

async function handleClientToggle(harness: Harness, label: string) {
  openMenuId.value = "";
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
            ? `已写入 ${label} 配置，重启 ${label} 后生效。`
            : `已完成 ${label} 连接配置，打开对应软件后自动连接。`,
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
  openMenuId.value = "";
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
          ? `已修复 ${label} 配置，重启 ${label} 后生效。`
          : `已重新同步 ${label} 配置。`,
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
  if (info?.healthState === "drifted" || info?.healthState === "failed") return "var(--m3-error)";
  if (info?.healthState === "needs_reload" || info?.restarting) return "var(--m3-warning)";
  if (info?.healthState === "active") return "var(--m3-success)";
  return "var(--m3-on-surface-variant)";
}

function clientStatusSummary(info: ClientConnectionStatus | undefined, label: string): string {
  if (info?.healthState === "failed") {
    return "连接失败，已清理配置";
  }
  if (!info || (!info.connected && info.healthState !== "drifted")) {
    return "未连接";
  }
  if (info.healthState === "drifted") {
    return info.lockError ? "配置文件被占用，无法更新" : "连接配置已失效";
  }
  if (info.healthState === "needs_reload") {
    return info.preferredTerminateMode === "immediate_force"
      ? `需要强制重启 ${label} 才能生效`
      : `需要重启 ${label} 才能生效`;
  }
  if (info.restarting) {
    return info.activatingHint || `正在启动 ${label} 并自动连接…`;
  }
  if (info.healthState === "active") {
    return typeof info.loadedToolCount === "number" && info.loadedToolCount > 0
      ? `已连接（已挂载 ${info.loadedToolCount} 个工具）`
      : "已连接";
  }
  return `已配置，打开 ${label} 后自动连接`;
}
</script>

<template>
  <UiSettingGroup v-if="assistantList.length > 0">
    <div v-for="(item, idx) in assistantList" :key="item.id" class="settings-row">
      <div class="assistant-connect-name">
        <UiAvatar kind="plugin" :plugin-id="item.id" :size="16" />
        <div style="display: grid; gap: 2px; min-width: 0">
          <span>{{ item.name }}</span>
          <span
            style="font-size: 11.5px; font-weight: 400"
            :style="{ color: clientStatusColor(clients?.[item.id]) }"
          >
            {{ clientStatusSummary(clients?.[item.id], item.name) }}
          </span>
        </div>
      </div>

      <div class="assistant-connect-actions">
        <!-- 异常漂移 / 文件占用：直露唯一主修复动作 -->
        <UiButton
          v-if="clients?.[item.id]?.lockError && clients?.[item.id]?.canRestartClient"
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="
            openClientRestartDialog({
              harness: item.id,
              label: item.name,
              mode: 'lock',
              lockError: clients?.[item.id]?.lockError,
              retryManualFn: () => handleClientResync(item.id, item.name),
            })
          "
        >
          处理占用
        </UiButton>
        <UiButton
          v-else-if="clients?.[item.id]?.healthState === 'drifted'"
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="handleClientResync(item.id, item.name)"
        >
          修复配置
        </UiButton>
        <!-- 配置已对齐但客户端需重启加载新版 -->
        <UiButton
          v-else-if="
            clients?.[item.id]?.healthState === 'needs_reload' &&
            clients?.[item.id]?.canRestartClient
          "
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="
            openClientRestartDialog({
              harness: item.id,
              label: item.name,
              mode: 'reload',
              retryManualFn: () => handleClientResync(item.id, item.name),
            })
          "
        >
          重启 {{ item.name }}
        </UiButton>

        <UiButton
          v-if="!clients?.[item.id]?.connected && clients?.[item.id]?.healthState !== 'drifted'"
          variant="ghost"
          tone="primary"
          :disabled="saving"
          @click="handleClientToggle(item.id, item.name)"
        >
          一键连接
        </UiButton>

        <!-- 已连接时的行末折叠菜单：统一收纳「重新同步配置」与红色「断开连接」，保证混排右缘贴齐且防误触断开 -->
        <UiFlyout
          v-if="clients?.[item.id]?.connected"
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
          <UiMenuItem
            :disabled="saving"
            @click="handleClientResync(item.id, item.name)"
          >
            <UiIcon name="refresh" :size="15" />
            <span>重新同步配置</span>
          </UiMenuItem>
          <div class="md3e-menu-divider" />
          <UiMenuItem
            tone="danger"
            :disabled="saving"
            @click="handleClientToggle(item.id, item.name)"
          >
            <UiIcon name="link-off" :size="15" />
            <span>断开连接</span>
          </UiMenuItem>
        </UiFlyout>
      </div>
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
