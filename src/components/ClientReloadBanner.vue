<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { ActiveTaskProbe, ClientConnectionStatus, Harness } from "../../shared/types";
import { pushToast } from "../composables/useAppToasts";
import { ApiError, fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import ClientRestartDialog from "./ClientRestartDialog.vue";
import { UiAlert, UiButton, UiSpinner } from "./ui";

const READY_BANNER_DURATION_MS = 4500;

const sources = useSourcesStore();
const dismissedKeys = ref<string[]>([]);
const readyBannerText = ref("");
const watchedActivating = new Set<string>();
const reconnectingId = ref<string>("");
let readyDismissTimer: ReturnType<typeof setTimeout> | null = null;
let bgStatusPollTimer: ReturnType<typeof setInterval> | null = null;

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
  forceFallback: boolean;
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
  forceFallback: false,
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
    return `${label} 已同步 ${info.loadedToolCount} 个工具，现在可以直接开始对话`;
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

  if (typeof window !== "undefined" && window.archiveDesktop?.notifyWhenUnfocused) {
    void window.archiveDesktop
      .notifyWhenUnfocused({
        title: `${label} 工具已就绪`,
        body: text,
      })
      .catch(() => undefined);
  }
}

function isClientPreparing(info: ClientConnectionStatus): boolean {
  return info.viewStatus === "connecting" || info.viewStatus === "syncing_tools";
}

function issueEventKey(info: ClientConnectionStatus): string {
  return `${info.harness}:${info.viewStatus}`;
}

watch(
  () => sources.state.clientConnections?.clients,
  (map) => {
    if (!map) return;
    for (const info of Object.values(map)) {
      if (isClientPreparing(info)) {
        watchedActivating.add(info.harness);
        if (readyBannerText.value) {
          dismissReadyBanner();
        }
        continue;
      }
      if (!watchedActivating.has(info.harness)) continue;
      watchedActivating.delete(info.harness);
      dismissedKeys.value = dismissedKeys.value.filter((k) => !k.startsWith(`${info.harness}:`));
      if (info.viewStatus === "ready") {
        const label = sources.getPlugin(info.harness)?.name || info.harness;
        showReadyFeedback(label, info);
      }
    }
  },
  { deep: true, immediate: true },
);

onMounted(() => {
  bgStatusPollTimer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    if (!sources.state.mcpStatus?.config.enabled) return;
    void sources.loadClientConnections();
  }, 12_000);
});

onBeforeUnmount(() => {
  clearReadyTimer();
  if (bgStatusPollTimer) {
    clearInterval(bgStatusPollTimer);
    bgStatusPollTimer = null;
  }
});

const reloadBarClients = computed(() => {
  if (!sources.state.mcpStatus?.config.enabled) return [];
  const map = sources.state.clientConnections?.clients;
  if (!map) return [];
  const dismissed = new Set(dismissedKeys.value);
  return Object.values(map)
    .filter((c) => {
      if (isClientPreparing(c)) return false;
      const vs = c.viewStatus;
      const needsAction =
        vs === "config_locked" ||
        vs === "disconnected_running" ||
        vs === "tools_timeout" ||
        vs === "tools_stale";
      return needsAction && !dismissed.has(issueEventKey(c));
    })
    .map((c) => {
      const plugin = sources.getPlugin(c.harness);
      const name = plugin?.name || c.harness;
      const isLock = c.viewStatus === "config_locked" || Boolean(c.lockError);
      return {
        id: c.harness,
        eventKey: issueEventKey(c),
        name,
        info: c,
        isLock,
        actionLabel: isLock ? `处理 ${name} 占用` : `重新连接 ${name}`,
      };
    });
});

const activatingClients = computed(() => {
  if (!sources.state.mcpStatus?.config.enabled) return [];
  const map = sources.state.clientConnections?.clients;
  if (!map) return [];
  return Object.values(map)
    .filter((c) => isClientPreparing(c))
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
    if (first.isLock) {
      return `检测到 ${first.name} 正在占用配置文件，无法完成连接更新。`;
    }
    if (first.info.viewStatus === "tools_timeout") {
      return `${first.name} 已建立连接但未完成工具同步，可尝试重新刷新工具列表。`;
    }
    if (first.info.viewStatus === "tools_stale") {
      return `工具权限已更新，刷新 ${first.name} 工具列表后即可生效。`;
    }
    return `检测到 ${first.name} 正在运行但尚未建立当前 MCP 连接，可尝试免关窗口重新连接。`;
  }
  const names = list.map((item) => item.name).join("、");
  return `检测到 ${names} 尚未同步当前 MCP 连接，点击即可尝试恢复。`;
});

const activatingBarMessage = computed(() => {
  const list = activatingClients.value;
  if (list.length === 0) return "";
  if (list.length === 1) {
    const first = list[0];
    return (
      first.info.activatingHint ||
      `正在等待 ${first.name} 建立连接并同步工具列表，请稍候…`
    );
  }
  const names = list.map((item) => item.name).join("、");
  return `正在等待 ${names} 建立连接并同步工具列表，请稍候…`;
});

function dismissBanner() {
  dismissedKeys.value = Array.from(
    new Set([...dismissedKeys.value, ...reloadBarClients.value.map((c) => c.eventKey)]),
  );
}

async function handleQuickRecover(harness: Harness, label: string, isLock: boolean) {
  if (isLock) {
    await openClientRestart(harness, label);
    return;
  }
  reconnectingId.value = harness;
  watchedActivating.add(harness);
  dismissReadyBanner();
  try {
    const res = await sources.reconnectClient(harness);
    pushToast({ tone: "info", title: res.message });
  } catch (err) {
    watchedActivating.delete(harness);
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED") {
      await openClientRestart(harness, label);
    } else {
      pushToast({
        tone: "error",
        title: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    reconnectingId.value = "";
  }
}

async function openClientRestart(harness: Harness, label: string) {
  const info = sources.state.clientConnections?.clients?.[harness];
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
    forceFallback: false,
    activeProbe,
  };
}

function closeClientRestart() {
  if (restartState.value.busy) return;
  restartState.value.open = false;
}

async function handleConfirmRestart(forceRequested: boolean) {
  const harness = restartState.value.harness;
  if (!harness) return;
  restartState.value.busy = true;
  restartState.value.feedbackError = "";
  watchedActivating.add(harness);
  dismissReadyBanner();
  try {
    const result = await sources.restartClient(harness, {
      confirmed: true,
      immediateForce: forceRequested,
      forceAfterTimeout: forceRequested,
      resyncConfig: true,
      relaunch: true,
    });
    if (!result.ok) {
      watchedActivating.delete(harness);
      restartState.value.feedbackError = result.message;
      restartState.value.forceFallback = true;
      return;
    }
    restartState.value.open = false;
  } catch (err) {
    watchedActivating.delete(harness);
    if (err instanceof ApiError && err.code === "CLIENT_FILE_LOCKED") {
      restartState.value.mode = "lock";
      restartState.value.lockedFile = err.lockError?.lockedFile || "";
      restartState.value.forceFallback = true;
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
          :disabled="reconnectingId === item.id"
          @click="handleQuickRecover(item.id, item.name, item.isLock)"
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
    role="status"
  >
    <span class="app-client-activating-text">
      <UiSpinner inline />
      <span>{{ activatingBarMessage }}</span>
    </span>
  </UiAlert>

  <UiAlert
    v-else-if="readyBannerText"
    tone="success"
    show-icon
    closable
    close-label="知道了"
    class="app-client-reload-bar"
    role="status"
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
    :force-fallback="restartState.forceFallback"
    :active-probe="restartState.activeProbe"
    @cancel="closeClientRestart"
    @retry-manual="closeClientRestart"
    @confirm-restart="handleConfirmRestart"
    @decline-restart="handleDeclineRestart"
  />
</template>
