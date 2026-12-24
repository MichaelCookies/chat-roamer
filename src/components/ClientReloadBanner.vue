<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ActiveTaskProbe, ClientConnectionStatus, Harness } from "../../shared/types";
import { pushToast } from "../composables/useAppToasts";
import { ApiError, fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import ClientRestartDialog from "./ClientRestartDialog.vue";
import { UiAlert, UiButton, UiSpinner } from "./ui";

const READY_BANNER_DURATION_MS = 4500;

const sources = useSourcesStore();
const dismissedIds = ref<string[]>([]);
const readyBannerText = ref("");
const watchedActivating = new Set<string>();
let readyDismissTimer: ReturnType<typeof setTimeout> | null = null;

const restartState = ref<{
  open: boolean;
  harness: Harness | "";
  label: string;
  mode: "lock" | "reload";
  terminateMode: "graceful_then_force" | "immediate_force";
  busy: boolean;
  lockedFile: string;
  canRestartClient: boolean;
  feedbackError: string;
  activeProbe: ActiveTaskProbe | null;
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
  activeProbe: null,
});

function clearReadyTimer() {
  if (readyDismissTimer) {
    clearTimeout(readyDismissTimer);
    readyDismissTimer = null;
  }
}

function dismissReadyBanner() {
  clearReadyTimer();
  readyBannerText.value = "";
}

function buildReadyMessage(label: string, info: ClientConnectionStatus): string {
  if (typeof info.loadedToolCount === "number" && info.loadedToolCount > 0) {
    return `${label} 已挂载 ${info.loadedToolCount} 个工具，现在可以直接开始对话`;
  }
  return info.readyHint || `${label} 已完成连接，现在可以直接开始对话`;
}

function showReadyFeedback(label: string, info: ClientConnectionStatus) {
  const text = buildReadyMessage(label, info);
  readyBannerText.value = text;
  clearReadyTimer();
  readyDismissTimer = setTimeout(() => {
    readyBannerText.value = "";
    readyDismissTimer = null;
  }, READY_BANNER_DURATION_MS);

  // 若重新拉起的助手窗口已盖在最前面使当前窗口失焦，由桌面端补发一条右下角原生就绪通知
  if (typeof window !== "undefined" && window.archiveDesktop?.notifyWhenUnfocused) {
    void window.archiveDesktop
      .notifyWhenUnfocused({
        title: `${label} 工具已就绪`,
        body: text,
      })
      .catch(() => undefined);
  }
}

watch(
  () => sources.state.clientConnections?.clients,
  (map) => {
    if (!map) return;
    for (const info of Object.values(map)) {
      if (info.restarting) {
        watchedActivating.add(info.harness);
        if (readyBannerText.value) {
          dismissReadyBanner();
        }
        continue;
      }
      if (!watchedActivating.has(info.harness)) continue;
      watchedActivating.delete(info.harness);
      dismissedIds.value = dismissedIds.value.filter((id) => id !== info.harness);
      if (info.healthState === "active") {
        const label = sources.getPlugin(info.harness)?.name || info.harness;
        showReadyFeedback(label, info);
      }
    }
  },
  { deep: true, immediate: true },
);

onBeforeUnmount(() => {
  clearReadyTimer();
});

const reloadBarClients = computed(() => {
  if (!sources.state.mcpStatus?.config.enabled) return [];
  const map = sources.state.clientConnections?.clients;
  if (!map) return [];
  const dismissed = new Set(dismissedIds.value);
  return Object.values(map)
    .filter(
      (c) =>
        !c.restarting &&
        (c.healthState === "needs_reload" || Boolean(c.lockError)) &&
        c.canRestartClient &&
        !dismissed.has(c.harness),
    )
    .map((c) => {
      const plugin = sources.getPlugin(c.harness);
      return {
        id: c.harness,
        name: plugin?.name || c.harness,
        info: c,
        actionLabel:
          c.preferredTerminateMode === "immediate_force"
            ? `强制重启 ${plugin?.name || c.harness}`
            : `重启 ${plugin?.name || c.harness}`,
      };
    });
});

const activatingClients = computed(() => {
  if (!sources.state.mcpStatus?.config.enabled) return [];
  const map = sources.state.clientConnections?.clients;
  if (!map) return [];
  return Object.values(map)
    .filter((c) => c.restarting === true)
    .map((c) => {
      const plugin = sources.getPlugin(c.harness);
      return {
        id: c.harness,
        name: plugin?.name || c.harness,
        info: c,
      };
    });
});

const reloadBarMessage = computed(() => {
  const list = reloadBarClients.value;
  if (list.length === 0) return "";
  if (list.length === 1) {
    const first = list[0];
    const actionVerb =
      first.info.preferredTerminateMode === "immediate_force" ? "强制重启" : "重启";
    if (first.info.lockError) {
      return `检测到 ${first.name} 正在占用配置文件，无法完成连接更新。`;
    }
    if (first.info.autoSyncedOnStartup) {
      return `已为 ${first.name} 升级独立桥接配置，需${actionVerb}一次生效（之后更新不再掉线）。`;
    }
    return `检测到 ${first.name} 尚未加载当前连接会话，需${actionVerb}客户端生效。`;
  }
  const names = list.map((item) => item.name).join("、");
  return `检测到 ${names} 尚未加载当前连接会话，重启对应客户端后生效。`;
});

const activatingBarMessage = computed(() => {
  const list = activatingClients.value;
  if (list.length === 0) return "";
  if (list.length === 1) {
    const first = list[0];
    return (
      first.info.activatingHint ||
      `正在启动 ${first.name} 并自动连接，请等此处提示就绪后再发消息…`
    );
  }
  const names = list.map((item) => item.name).join("、");
  return `正在启动 ${names} 并挂载工具，请等此处提示就绪后再发消息…`;
});

function dismissBanner() {
  dismissedIds.value = Array.from(
    new Set([...dismissedIds.value, ...reloadBarClients.value.map((c) => c.id)]),
  );
}

async function openClientRestart(harness: Harness, label: string) {
  const info = sources.state.clientConnections?.clients?.[harness];
  let activeProbe: ActiveTaskProbe | null = null;
  try {
    activeProbe = await fetchActiveTasks();
  } catch {
    activeProbe = null;
  }
  restartState.value = {
    open: true,
    harness,
    label,
    mode: info?.lockError ? "lock" : "reload",
    terminateMode: info?.preferredTerminateMode ?? "graceful_then_force",
    busy: false,
    lockedFile: info?.lockError?.lockedFile || "",
    canRestartClient: Boolean(info?.lockError?.canRestartClient ?? info?.canRestartClient),
    feedbackError: "",
    activeProbe,
  };
}

function closeClientRestart() {
  if (restartState.value.busy) return;
  restartState.value.open = false;
}

async function handleConfirmRestart(immediateForce: boolean) {
  const harness = restartState.value.harness;
  if (!harness) return;
  restartState.value.busy = true;
  restartState.value.feedbackError = "";
  watchedActivating.add(harness);
  dismissReadyBanner();
  try {
    const result = await sources.restartClient(harness, {
      confirmed: true,
      immediateForce,
      forceAfterTimeout: true,
      resyncConfig: true,
      relaunch: true,
    });
    if (!result.ok) {
      watchedActivating.delete(harness);
      restartState.value.feedbackError = result.message;
      return;
    }
    restartState.value.open = false;
  } catch (err) {
    watchedActivating.delete(harness);
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED") {
      restartState.value.mode = "lock";
      restartState.value.lockedFile = err.lockError?.lockedFile || "";
      restartState.value.feedbackError = err.message;
    } else {
      restartState.value.feedbackError =
        err instanceof Error ? err.message : String(err);
    }
  } finally {
    restartState.value.busy = false;
  }
}

async function handleDeclineRestart() {
  const harness = restartState.value.harness;
  if (!harness) return;
  restartState.value.busy = true;
  restartState.value.feedbackError = "";
  watchedActivating.delete(harness);
  try {
    const result = await sources.declineClientRestart(harness);
    restartState.value.open = false;
    pushToast({ tone: "info", title: result.message });
  } catch (err) {
    restartState.value.feedbackError =
      err instanceof Error ? err.message : String(err);
  } finally {
    restartState.value.busy = false;
  }
}
</script>

<template>
  <UiAlert
    v-if="reloadBarClients.length > 0"
    tone="warning"
    show-icon
    closable
    close-label="稍后处理"
    class="app-client-reload-bar"
    @close="dismissBanner"
  >
    <span>{{ reloadBarMessage }}</span>
    <template #action>
      <div class="app-client-reload-actions">
        <UiButton
          v-for="item in reloadBarClients"
          :key="item.id"
          variant="filled"
          tone="primary"
          size="sm"
          @click="openClientRestart(item.id, item.name)"
        >
          {{ item.actionLabel }}
        </UiButton>
      </div>
    </template>
  </UiAlert>

  <UiAlert
    v-else-if="activatingClients.length > 0"
    tone="info"
    class="app-client-reload-bar"
  >
    <span class="app-client-reload-progress">
      <UiSpinner inline />
      <span>{{ activatingBarMessage }}</span>
    </span>
    <template #action>
      <span class="app-client-reload-stage-hint">等待挂载工具</span>
    </template>
  </UiAlert>

  <UiAlert
    v-else-if="readyBannerText"
    tone="success"
    show-icon
    closable
    close-label="关闭就绪提示"
    class="app-client-reload-bar md3e-tabular"
    @close="dismissReadyBanner"
  >
    <span>{{ readyBannerText }}</span>
  </UiAlert>

  <ClientRestartDialog
    :open="restartState.open"
    :client-label="restartState.label"
    :mode="restartState.mode"
    :terminate-mode="restartState.terminateMode"
    :busy="restartState.busy"
    :locked-file="restartState.lockedFile"
    :can-restart-client="restartState.canRestartClient"
    :feedback-error="restartState.feedbackError"
    :active-probe="restartState.activeProbe"
    @cancel="closeClientRestart"
    @confirm-restart="handleConfirmRestart"
    @decline-restart="handleDeclineRestart"
  />
</template>
