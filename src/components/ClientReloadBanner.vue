<script setup lang="ts">
import { computed, ref } from "vue";
import type { ActiveTaskProbe, Harness } from "../../shared/types";
import { pushToast } from "../composables/useAppToasts";
import { ApiError, fetchActiveTasks } from "../lib/api";
import { useSourcesStore } from "../stores/sources";
import ClientRestartDialog from "./ClientRestartDialog.vue";
import { UiAlert, UiButton } from "./ui";

const sources = useSourcesStore();
const dismissedIds = ref<string[]>([]);

const restartState = ref<{
  open: boolean;
  harness: Harness | "";
  label: string;
  mode: "lock" | "reload";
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
  busy: false,
  lockedFile: "",
  canRestartClient: false,
  feedbackError: "",
  activeProbe: null,
});

const reloadBarClients = computed(() => {
  if (!sources.state.mcpStatus?.config.enabled) return [];
  const map = sources.state.clientConnections?.clients;
  if (!map) return [];
  const dismissed = new Set(dismissedIds.value);
  return Object.values(map)
    .filter(
      (c) =>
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
      };
    });
});

const reloadBarMessage = computed(() => {
  const list = reloadBarClients.value;
  if (list.length === 0) return "";
  if (list.length === 1) {
    const first = list[0];
    if (first.info.lockError) {
      return `检测到 ${first.name} 正在占用配置文件，无法完成 MCP 连接更新。`;
    }
    if (first.info.autoSyncedOnStartup) {
      return `已为 ${first.name} 升级独立桥接配置，需强制重启一次生效（之后更新不再掉线）。`;
    }
    return `检测到 ${first.name} 未成功接入当前 MCP 会话，需强制重启生效，或选择断开并清理配置。`;
  }
  const names = list.map((item) => item.name).join("、");
  return `检测到 ${names} 尚未接入当前 MCP 会话，需强制重启生效，或选择断开并清理配置。`;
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

async function handleConfirmRestart(forceAfterTimeout: boolean) {
  const harness = restartState.value.harness;
  if (!harness) return;
  restartState.value.busy = true;
  restartState.value.feedbackError = "";
  try {
    const result = await sources.restartClient(harness, {
      confirmed: true,
      immediateForce: forceAfterTimeout,
      forceAfterTimeout,
      resyncConfig: true,
      relaunch: true,
    });
    if (!result.ok) {
      restartState.value.feedbackError = result.message;
      return;
    }
    restartState.value.open = false;
    pushToast({ tone: "success", title: result.message });
  } catch (err) {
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
    closable
    close-label="稍后提醒"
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
          重启 {{ item.name }}
        </UiButton>
      </div>
    </template>
  </UiAlert>

  <ClientRestartDialog
    :open="restartState.open"
    :client-label="restartState.label"
    :mode="restartState.mode"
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
