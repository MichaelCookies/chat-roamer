<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type {
  ActiveTaskProbe,
  ConversationSummary,
  Harness,
  McpToolName,
  StandbySessionInfo,
} from "../../shared/types";
import {
  fetchActiveTasks,
  fetchLiveUpdate,
  pairMailboxCollab,
  updateMailbox,
} from "../lib/api";
import {
  buildMasterPairingMailContent,
  buildPullPromptText,
  buildStandbyLaunchPromptText,
  buildStandbyProtocolMailContent,
} from "../lib/format";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import PluginIcon from "./PluginIcon.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

interface CollabSide {
  source: Harness;
  id: string;
  title: string;
  cwd?: string;
  sourceUri?: string;
  clientChannel?: "desktop" | "cli";
  running: boolean;
}

const REQUIRED_MCP_TOOLS: McpToolName[] = [
  "archive_wait_for_context",
  "archive_pull_context",
  "archive_enqueue_context",
];

const props = defineProps<{
  open: boolean;
  currentSource: Harness;
  currentConversationId: string;
  currentTitle: string;
  currentCwd?: string;
  currentSourceUri?: string;
  currentClientChannel?: "desktop" | "cli";
  currentRunning: boolean;
}>();

const emit = defineEmits<{
  close: [];
  started: [];
}>();

const sources = useSourcesStore();

const mode = ref<"single" | "paired">("single");
const currentIsStandby = ref(true);
const filterSource = ref<"all" | Harness>("all");
const searchQuery = ref("");
const selectedPartnerKey = ref("");
const partnersExpanded = ref(false);
const maxHops = ref(6);
const idleMinutes = ref(10);

const viewMode = ref<"setup" | "guide">("setup");
const busy = ref(false);
const errorMsg = ref("");
const noticeMsg = ref("");
const copiedFlag = ref(false);
const masterCopiedFlag = ref(false);

const activeChainId = ref("");
const guideStandbySide = ref<CollabSide | null>(null);
const guideMasterSide = ref<CollabSide | null>(null);
const guideLaunchPrompt = ref("");
const guideStandbyRunning = ref(false);
const guideZeroSwitchMode = ref(false);
const protocolClaimedSinceMs = ref(0);
const showPermissionWaitHint = ref(false);

const restartConfirm = ref<{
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

let pollTimer: ReturnType<typeof setInterval> | null = null;
let liveAbort: AbortController | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;
let openEpoch = 0;
let unmounted = false;
let refreshingLive = false;

function convKey(source: string, id: string): string {
  return `${source}::${id.toLowerCase()}`;
}

function normalizeCwdKey(raw?: string): string {
  if (!raw) return "";
  return raw.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
}

const collaborativeIds = computed(() =>
  sources.collaborativePlugins.value.map((p) => p.id),
);

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  liveAbort?.abort();
  liveAbort = null;
}

watch(noticeMsg, (val) => {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  if (val) {
    noticeTimer = setTimeout(() => {
      noticeMsg.value = "";
      noticeTimer = null;
    }, 4000);
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  openEpoch += 1;
  stopPolling();
  if (noticeTimer) clearTimeout(noticeTimer);
});

const currentSide = computed<CollabSide>(() => ({
  source: props.currentSource,
  id: props.currentConversationId,
  title: props.currentTitle,
  cwd: props.currentCwd,
  sourceUri: props.currentSourceUri,
  clientChannel: props.currentClientChannel,
  running: props.currentRunning,
}));

const candidateConversations = computed<ConversationSummary[]>(() => {
  const selfId = props.currentConversationId.toLowerCase();
  const selfCwd = normalizeCwdKey(props.currentCwd);
  const items: ConversationSummary[] = [];
  for (const h of collaborativeIds.value) {
    const plugin = sources.getPlugin(h);
    if (!plugin?.enabled) continue;
    const bucket = sources.getBucket(h);
    for (const item of bucket.items) {
      if (item.source === props.currentSource && item.id.toLowerCase() === selfId) continue;
      if (item.threadKind && item.threadKind !== "user") continue;
      items.push(item);
    }
  }
  return items.sort((a, b) => {
    const aSameCwd = selfCwd && normalizeCwdKey(a.cwd) === selfCwd ? 1 : 0;
    const bSameCwd = selfCwd && normalizeCwdKey(b.cwd) === selfCwd ? 1 : 0;
    if (aSameCwd !== bSameCwd) return bSameCwd - aSameCwd;
    return (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt);
  });
});

const filteredPartners = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return candidateConversations.value
    .filter((item) => {
      if (filterSource.value !== "all" && item.source !== filterSource.value) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.preview.toLowerCase().includes(q) ||
        (item.cwd || "").toLowerCase().includes(q)
      );
    })
    .slice(0, 40);
});

const selectedPartnerSummary = computed<ConversationSummary | null>(() => {
  if (!selectedPartnerKey.value) return null;
  return (
    candidateConversations.value.find(
      (item) => convKey(item.source, item.id) === selectedPartnerKey.value,
    ) ?? null
  );
});

const selectedPartnerSide = computed<CollabSide | null>(() => {
  const p = selectedPartnerSummary.value;
  if (!p) return null;
  return {
    source: p.source as Harness,
    id: p.id,
    title: p.title,
    cwd: p.cwd,
    sourceUri: p.sourceUri,
    clientChannel: p.clientChannel,
    running: p.activityState === "writing" || p.activityState === "waiting_tool",
  };
});

const plannedStandbySide = computed<CollabSide | null>(() => {
  if (mode.value === "single") return currentSide.value;
  if (!selectedPartnerSide.value) return null;
  return currentIsStandby.value ? currentSide.value : selectedPartnerSide.value;
});

const plannedMasterSide = computed<CollabSide | null>(() => {
  if (mode.value === "single") return null;
  if (!selectedPartnerSide.value) return null;
  return currentIsStandby.value ? selectedPartnerSide.value : currentSide.value;
});

const requiredSources = computed<Harness[]>(() => {
  const set = new Set<Harness>([props.currentSource]);
  if (mode.value === "paired" && selectedPartnerSide.value) {
    set.add(selectedPartnerSide.value.source);
  }
  return Array.from(set);
});

const cliStatus = computed(() => sources.state.mailboxView?.cli);

function canAutoWakeSide(side: CollabSide | null): boolean {
  if (!side) return false;
  return (
    sources.canPluginWakeChannel(side.source, side.clientChannel) &&
    Boolean(cliStatus.value?.[side.source])
  );
}

const preferZeroSwitch = computed(
  () =>
    mode.value === "paired" &&
    Boolean(plannedMasterSide.value) &&
    canAutoWakeSide(plannedStandbySide.value),
);

const connectionIssues = computed(() => {
  const mcp = sources.state.mcpStatus?.config;
  const clients = sources.state.clientConnections?.clients;
  const missingMcp = !mcp?.enabled || !mcp?.allowInjection;
  const missingAutoWake = preferZeroSwitch.value && !mcp?.allowAutoWake;
  const missingTools = REQUIRED_MCP_TOOLS.filter((t) => !mcp?.enabledTools.includes(t));
  const missingSources = requiredSources.value.filter(
    (s) => !mcp?.exposedSources.includes(s),
  );
  const disconnectedClients = requiredSources.value.filter(
    (s) => !clients?.[s]?.connected,
  );
  return {
    hasAny:
      missingMcp ||
      missingAutoWake ||
      missingTools.length > 0 ||
      missingSources.length > 0 ||
      disconnectedClients.length > 0,
    missingMcp,
    missingAutoWake,
    missingTools,
    missingSources,
    disconnectedClients,
  };
});

const currentExistingStandby = computed<StandbySessionInfo | null>(() =>
  sources.isConversationStandby(
    props.currentSource,
    props.currentConversationId,
    props.currentCwd,
  ),
);

const currentPendingStandbyMail = computed(() => {
  const items = sources.state.mailboxView?.items ?? [];
  const targetId = props.currentConversationId.toLowerCase();
  return (
    items.find(
      (m) =>
        m.status === "queued" &&
        m.collabKind === "standby" &&
        m.targetSource === props.currentSource &&
        m.targetConversationId === targetId,
    ) ?? null
  );
});

const activeStandbyTarget = computed<CollabSide>(
  () => guideStandbySide.value ?? currentSide.value,
);

const activeStandbySession = computed<StandbySessionInfo | null>(() =>
  sources.isConversationStandby(
    activeStandbyTarget.value.source,
    activeStandbyTarget.value.id,
    activeStandbyTarget.value.cwd,
  ),
);

const activeQueuedStandbyMail = computed(() => {
  const items = sources.state.mailboxView?.items ?? [];
  const target = activeStandbyTarget.value;
  const targetId = target.id.toLowerCase();
  return (
    items.find(
      (m) =>
        m.status === "queued" &&
        m.collabKind === "standby" &&
        m.targetSource === target.source &&
        m.targetConversationId === targetId,
    ) ?? null
  );
});

const isActiveStandbyReady = computed(() => Boolean(activeStandbySession.value));
const isActiveStandbyTargetRunning = computed(() => {
  const target = activeStandbyTarget.value;
  if (
    target.source === props.currentSource &&
    target.id.toLowerCase() === props.currentConversationId.toLowerCase()
  ) {
    return props.currentRunning || guideStandbyRunning.value;
  }
  return guideStandbyRunning.value || target.running;
});

async function refreshGuideLiveState() {
  if (refreshingLive || unmounted) return;
  refreshingLive = true;
  try {
    await sources.loadMailbox();
    if (unmounted || !props.open || viewMode.value !== "guide") return;
    if (guideZeroSwitchMode.value) {
      showPermissionWaitHint.value = false;
      return;
    }
    if (isActiveStandbyReady.value || activeQueuedStandbyMail.value) {
      protocolClaimedSinceMs.value = 0;
      showPermissionWaitHint.value = false;
    } else {
      if (!protocolClaimedSinceMs.value) {
        protocolClaimedSinceMs.value = Date.now();
      } else if (Date.now() - protocolClaimedSinceMs.value >= 5000) {
        showPermissionWaitHint.value = true;
      }
    }
    if (!guideStandbySide.value) return;
    const target = guideStandbySide.value;
    if (
      target.source === props.currentSource &&
      target.id.toLowerCase() === props.currentConversationId.toLowerCase()
    ) {
      guideStandbyRunning.value = props.currentRunning;
      return;
    }
    if (isActiveStandbyReady.value) return;
    liveAbort?.abort();
    liveAbort = new AbortController();
    try {
      const live = await fetchLiveUpdate(target.source, target.id, "", liveAbort.signal);
      if (unmounted || !props.open || viewMode.value !== "guide") return;
      guideStandbyRunning.value =
        live.activityState === "writing" || live.activityState === "waiting_tool";
    } catch {
      // ignore transient poll errors
    }
  } finally {
    refreshingLive = false;
  }
}

function startGuidePolling() {
  if (unmounted || !props.open) return;
  stopPolling();
  pollTimer = setInterval(() => {
    if (!document.hidden && viewMode.value === "guide") {
      void refreshGuideLiveState();
    }
  }, 1500);
}

watch(
  () => props.open,
  async (isOpen) => {
    const epoch = ++openEpoch;
    stopPolling();
    errorMsg.value = "";
    noticeMsg.value = "";
    copiedFlag.value = false;
    masterCopiedFlag.value = false;
    protocolClaimedSinceMs.value = 0;
    showPermissionWaitHint.value = false;
    guideZeroSwitchMode.value = false;
    if (!isOpen) return;

    await sources.loadStatus();
    await Promise.all([
      sources.loadMcpStatus(true),
      sources.loadClientConnections(),
      sources.loadMailbox(),
      ...collaborativeIds.value.map((h) => {
        const plugin = sources.getPlugin(h);
        if (!plugin?.enabled) return Promise.resolve();
        const bucket = sources.getBucket(h);
        return bucket.items.length === 0 ? sources.loadList(h) : Promise.resolve();
      }),
    ]);
    if (unmounted || !props.open || epoch !== openEpoch) return;

    if (
      !selectedPartnerKey.value &&
      candidateConversations.value.length > 0
    ) {
      selectedPartnerKey.value = convKey(
        candidateConversations.value[0].source,
        candidateConversations.value[0].id,
      );
    }

    if (currentExistingStandby.value || currentPendingStandbyMail.value) {
      guideStandbySide.value = currentSide.value;
      guideMasterSide.value = null;
      activeChainId.value = currentPendingStandbyMail.value?.chainId ?? "";
      guideStandbyRunning.value = props.currentRunning;
      guideLaunchPrompt.value = buildStandbyLaunchPromptText({
        targetSource: props.currentSource,
        targetConversationId: props.currentConversationId,
      });
      viewMode.value = "guide";
      startGuidePolling();
    } else {
      viewMode.value = "setup";
    }
  },
  { immediate: true },
);

function sameCwdAsCurrent(item: ConversationSummary): boolean {
  const a = normalizeCwdKey(props.currentCwd);
  const b = normalizeCwdKey(item.cwd);
  return Boolean(a && b && a === b);
}

function stepMaxHops(delta: number) {
  maxHops.value = Math.max(1, Math.min(10, maxHops.value + delta));
}

function stepIdleMinutes(delta: number) {
  idleMinutes.value = Math.max(2, Math.min(30, idleMinutes.value + delta));
}

async function performFixConnections() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const mcp = sources.state.mcpStatus?.config;
    const nextTools = Array.from(
      new Set([...(mcp?.enabledTools ?? []), ...REQUIRED_MCP_TOOLS]),
    ) as McpToolName[];
    const nextSources = Array.from(
      new Set([...(mcp?.exposedSources ?? []), ...requiredSources.value]),
    );
    await sources.updateMcpConfig({
      enabled: true,
      allowInjection: true,
      ...(connectionIssues.value.missingAutoWake ? { allowAutoWake: true } : {}),
      enabledTools: nextTools,
      exposedSources: nextSources,
    });
    for (const h of connectionIssues.value.disconnectedClients) {
      await sources.connectClient(h, "install");
    }
    await sources.loadMcpStatus(true);
    await sources.loadClientConnections();
    noticeMsg.value = "已完成所需助手接入，请按需在对应客户端重载配置。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function fixConnectionsWithProbe() {
  errorMsg.value = "";
  if (connectionIssues.value.disconnectedClients.length === 0) {
    await performFixConnections();
    return;
  }
  busy.value = true;
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      busy.value = false;
      restartConfirm.value = {
        open: true,
        actionLabel: "连接本地助手并开启自动协作",
        probe,
        run: performFixConnections,
      };
      return;
    }
    await performFixConnections();
  } catch (err) {
    busy.value = false;
    errorMsg.value = err instanceof Error ? err.message : String(err);
  }
}

async function confirmRestartAction() {
  const fn = restartConfirm.value.run;
  restartConfirm.value.open = false;
  restartConfirm.value.run = null;
  if (fn) await fn();
}

async function startAutoCollab() {
  if (connectionIssues.value.hasAny) return;
  const standby = plannedStandbySide.value;
  if (!standby) return;
  const master = plannedMasterSide.value;
  const epoch = openEpoch;
  const zeroSwitch =
    preferZeroSwitch.value &&
    Boolean(master) &&
    !standby.running &&
    !sources.isConversationStandby(standby.source, standby.id, standby.cwd);

  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const chainId = crypto.randomUUID();
    if (zeroSwitch && master) {
      const pairingContent = buildMasterPairingMailContent({
        masterSource: master.source,
        masterSourceLabel: sources.getPluginLabel(master.source),
        masterId: master.id,
        masterTitle: master.title,
        standbySource: standby.source,
        standbySourceLabel: sources.getPluginLabel(standby.source),
        standbyId: standby.id,
        standbyTitle: standby.title,
        chainId,
        maxHops: maxHops.value,
        idleMinutes: idleMinutes.value,
        autoWakeTarget: true,
      });
      await updateMailbox("enqueue", {
        targetSource: master.source,
        targetConversationId: master.id,
        targetTitle: master.title,
        deliveryMode: "next_prompt",
        collabKind: "pairing",
        originLabel: "结对伙伴配置",
        chainId,
        maxHops: maxHops.value,
        content: pairingContent,
      });
    } else {
      const standbyContent = buildStandbyProtocolMailContent({
        selfSource: standby.source,
        selfSourceLabel: sources.getPluginLabel(standby.source),
        selfId: standby.id,
        selfTitle: standby.title,
        maxHops: maxHops.value,
        idleMinutes: idleMinutes.value,
        chainId,
        partner: master
          ? {
              source: master.source,
              sourceLabel: sources.getPluginLabel(master.source),
              id: master.id,
              title: master.title,
            }
          : undefined,
      });
      const standbyPayload = {
        targetSource: standby.source,
        targetConversationId: standby.id,
        targetTitle: standby.title,
        deliveryMode: "wake_on_stop",
        collabKind: "standby",
        originLabel: "自动协作待命",
        chainId,
        maxHops: maxHops.value,
        content: standbyContent,
      };

      if (master) {
        const pairingContent = buildMasterPairingMailContent({
          masterSource: master.source,
          masterSourceLabel: sources.getPluginLabel(master.source),
          masterId: master.id,
          masterTitle: master.title,
          standbySource: standby.source,
          standbySourceLabel: sources.getPluginLabel(standby.source),
          standbyId: standby.id,
          standbyTitle: standby.title,
          chainId,
          maxHops: maxHops.value,
          idleMinutes: idleMinutes.value,
        });
        await pairMailboxCollab({
          standby: standbyPayload,
          pairing: {
            targetSource: master.source,
            targetConversationId: master.id,
            targetTitle: master.title,
            deliveryMode: "next_prompt",
            collabKind: "pairing",
            originLabel: "结对伙伴配置",
            chainId,
            maxHops: maxHops.value,
            content: pairingContent,
          },
        });
      } else {
        await updateMailbox("enqueue", standbyPayload);
      }
    }

    const launchText = buildStandbyLaunchPromptText({
      targetSource: standby.source,
      targetConversationId: standby.id,
    });
    activeChainId.value = chainId;
    guideStandbySide.value = standby;
    guideMasterSide.value = master;
    guideLaunchPrompt.value = launchText;
    guideStandbyRunning.value = standby.running;
    guideZeroSwitchMode.value = zeroSwitch;
    protocolClaimedSinceMs.value = 0;
    showPermissionWaitHint.value = false;

    await sources.loadMailbox();
    if (unmounted || !props.open || epoch !== openEpoch) return;

    if (!zeroSwitch && !standby.running && !isActiveStandbyReady.value) {
      try {
        await writeClipboard(launchText);
        copiedFlag.value = true;
        setTimeout(() => {
          copiedFlag.value = false;
        }, 2400);
      } catch {
        // ignore clipboard failure
      }
    }

    viewMode.value = "guide";
    startGuidePolling();
    emit("started");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function switchGuideToWindowStandby() {
  const standby = guideStandbySide.value;
  if (!standby) return;
  const master = guideMasterSide.value;
  const chainId = activeChainId.value || crypto.randomUUID();
  busy.value = true;
  errorMsg.value = "";
  try {
    const standbyContent = buildStandbyProtocolMailContent({
      selfSource: standby.source,
      selfSourceLabel: sources.getPluginLabel(standby.source),
      selfId: standby.id,
      selfTitle: standby.title,
      maxHops: maxHops.value,
      idleMinutes: idleMinutes.value,
      chainId,
      partner: master
        ? {
            source: master.source,
            sourceLabel: sources.getPluginLabel(master.source),
            id: master.id,
            title: master.title,
          }
        : undefined,
    });
    await updateMailbox("enqueue", {
      targetSource: standby.source,
      targetConversationId: standby.id,
      targetTitle: standby.title,
      deliveryMode: "wake_on_stop",
      collabKind: "standby",
      originLabel: "自动协作待命",
      chainId,
      maxHops: maxHops.value,
      content: standbyContent,
    });
    guideZeroSwitchMode.value = false;
    await sources.loadMailbox();
    try {
      await writeClipboard(guideLaunchPrompt.value);
      copiedFlag.value = true;
      setTimeout(() => {
        copiedFlag.value = false;
      }, 2400);
    } catch {
      // ignore clipboard failure
    }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function recopyLaunchPrompt() {
  if (!guideLaunchPrompt.value) return;
  try {
    await writeClipboard(guideLaunchPrompt.value);
    copiedFlag.value = true;
    setTimeout(() => {
      copiedFlag.value = false;
    }, 2000);
  } catch {
    errorMsg.value = "无法访问剪贴板，请手动复制上方口令。";
  }
}

async function copyMasterPullHint() {
  if (!guideMasterSide.value) return;
  const text = buildPullPromptText({
    targetSource: guideMasterSide.value.source,
    targetConversationId: guideMasterSide.value.id,
  });
  try {
    await writeClipboard(text);
    masterCopiedFlag.value = true;
    setTimeout(() => {
      masterCopiedFlag.value = false;
    }, 2000);
  } catch {
    errorMsg.value = "无法访问剪贴板，请稍后重试。";
  }
}

async function handleStopStandby() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const target = activeStandbyTarget.value;
    await sources.stopStandby({
      targetSource: target.source,
      targetConversationId: target.id,
      targetCwd: target.cwd,
      chainId: activeChainId.value || undefined,
    });
    stopPolling();
    viewMode.value = "setup";
    noticeMsg.value = "已向助手发送停止待命信号，并清理未发出的协作队列项。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <AppDialog :open="open" title="自动协作待命" @close="emit('close')">
    <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0">
      <div
        v-if="errorMsg || noticeMsg"
        role="status"
        class="md3e-alert"
        :class="errorMsg ? 'md3e-alert--error' : 'md3e-alert--info'"
      >
        <span class="md3e-alert-text">{{ errorMsg || noticeMsg }}</span>
        <button
          type="button"
          class="md3e-alert-close"
          aria-label="关闭提示"
          @click="errorMsg = ''; noticeMsg = ''"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <!-- 视图 1：配置待命与结对方式 -->
      <template v-if="viewMode === 'setup'">
        <div
          v-if="connectionIssues.hasAny"
          class="md3e-alert md3e-alert--info"
          style="align-items: center; justify-content: space-between; gap: 12px"
        >
          <span class="md3e-alert-text" style="font-size: 13px">
            {{
              connectionIssues.missingAutoWake
                ? "开启免切窗口结对需启用 MCP 服务、消息注入、空闲自动唤醒及所需助手一键连接。"
                : "使用自动协作需开启 MCP 服务、消息注入权限及所需接口，并完成参与助手的一键连接。"
            }}
          </span>
          <button
            type="button"
            class="md3e-btn md3e-btn--filled md3e-btn--sm"
            style="flex-shrink: 0"
            :disabled="busy"
            @click="fixConnectionsWithProbe"
          >
            一键开启并连接
          </button>
        </div>

        <section style="display: grid; gap: 8px">
          <strong style="font-size: 13.5px">协作模式</strong>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px">
            <button
              type="button"
              class="md3e-selectable"
              :class="{ 'is-selected': mode === 'single' }"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); text-align: left; display: grid; gap: 4px"
              @click="mode = 'single'"
            >
              <strong style="font-size: 13.5px">单会话自动待命</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant); line-height: 1.45">
                当前对话进入原地等待状态，随时接住发来的后续任务并自动处理
              </span>
            </button>
            <button
              type="button"
              class="md3e-selectable"
              :class="{ 'is-selected': mode === 'paired' }"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); text-align: left; display: grid; gap: 4px"
              @click="mode = 'paired'"
            >
              <strong style="font-size: 13.5px">双对话结对往返</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant); line-height: 1.45">
                绑定另一个本地助手对话，自动互换地址实现多轮派活与回传验收
              </span>
            </button>
          </div>
        </section>

        <!-- 双对话结对角色与伙伴选择器 -->
        <section v-if="mode === 'paired'" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; min-width: 0">
          <div
            style="padding: 12px 14px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
          >
            <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0; flex: 1 1 0; font-size: 12.5px">
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
                <span style="color: var(--m3-primary); font-weight: 600; flex-shrink: 0">待命接活方</span>
                <template v-if="plannedStandbySide">
                  <PluginIcon :plugin-id="plannedStandbySide.source" :size="14" style="flex-shrink: 0" />
                  <strong style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    {{ plannedStandbySide.title }}
                  </strong>
                </template>
                <span v-else style="color: var(--m3-on-surface-variant)">请先在下方选择伙伴对话</span>
              </div>
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
                <span style="color: var(--m3-on-surface-variant); font-weight: 600; flex-shrink: 0">主控派活方</span>
                <template v-if="plannedMasterSide">
                  <PluginIcon :plugin-id="plannedMasterSide.source" :size="14" style="flex-shrink: 0" />
                  <span style="min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    {{ plannedMasterSide.title }}
                  </span>
                </template>
                <span v-else style="color: var(--m3-on-surface-variant)">请先在下方选择伙伴对话</span>
              </div>
            </div>
            <button
              type="button"
              class="reader-text-trigger"
              style="flex-shrink: 0"
              @click="currentIsStandby = !currentIsStandby"
            >
              <AppIcon name="swap" :size="15" />
              <span>互换角色</span>
            </button>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
            <div class="md3e-connected-group" role="group" aria-label="按伙伴来源筛选">
              <button
                type="button"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': filterSource === 'all' }"
                :aria-pressed="filterSource === 'all'"
                @click="filterSource = 'all'"
              >
                全部
              </button>
              <button
                v-for="h in collaborativeIds"
                :key="h"
                type="button"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': filterSource === h }"
                :aria-pressed="filterSource === h"
                @click="filterSource = h"
              >
                <PluginIcon :plugin-id="h" :size="13" />
                <span>{{ sources.getPluginLabel(h) }}</span>
              </button>
            </div>
            <input
              v-model="searchQuery"
              type="search"
              class="md3e-input"
              style="max-width: 220px; min-height: 34px; padding: 6px 12px; font-size: 12.5px"
              placeholder="搜索伙伴对话或工作区…"
            />
          </div>

          <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0">
            <div
              v-if="filteredPartners.length === 0"
              style="padding: 20px; text-align: center; font-size: 12.5px; color: var(--m3-on-surface-variant); border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low)"
            >
              未找到可用的本地助手对话
            </div>
            <button
              v-for="item in (partnersExpanded || searchQuery.trim() ? filteredPartners : filteredPartners.slice(0, 5))"
              :key="convKey(item.source, item.id)"
              type="button"
              class="md3e-selectable"
              :class="{ 'is-selected': selectedPartnerKey === convKey(item.source, item.id) }"
              style="min-width: 0; width: 100%; flex-shrink: 0; padding: 10px 12px; border-radius: var(--m3-shape-md); text-align: left; display: grid; grid-template-columns: minmax(0, 1fr); gap: 3px"
              @click="selectedPartnerKey = convKey(item.source, item.id)"
            >
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0">
                <span style="display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 0; overflow: hidden">
                  <PluginIcon :plugin-id="item.source" :size="14" style="flex-shrink: 0" />
                  <strong style="font-size: 13px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                    {{ item.title }}
                  </strong>
                </span>
                <span
                  v-if="sameCwdAsCurrent(item)"
                  style="font-size: 11.5px; color: var(--m3-primary); font-weight: 600; flex-shrink: 0"
                >
                  同项目文件夹
                </span>
              </div>
              <span
                v-if="item.cwd"
                style="font-size: 11.5px; color: var(--m3-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap"
              >
                {{ item.cwd }}
              </span>
            </button>
            <button
              v-if="!searchQuery.trim() && filteredPartners.length > 5"
              type="button"
              class="reader-text-trigger"
              style="justify-self: start; margin-top: 2px"
              @click="partnersExpanded = !partnersExpanded"
            >
              {{
                partnersExpanded
                  ? "收起较早对话"
                  : `展开其余 ${filteredPartners.length - 5} 条对话`
              }}
            </button>
          </div>
        </section>

        <!-- 安全边界 -->
        <section style="display: grid; gap: 10px">
          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">自动往返上限</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                限制连续自动来回次数，防止死循环消耗额度（1 至 10）
              </span>
            </div>
            <div class="md3e-stepper" role="group" aria-label="自动往返上限">
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="减少往返上限"
                :disabled="busy || maxHops <= 1"
                @click="stepMaxHops(-1)"
              >
                −
              </button>
              <span class="md3e-stepper-val md3e-tabular">{{ maxHops }}</span>
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="增加往返上限"
                :disabled="busy || maxHops >= 10"
                @click="stepMaxHops(1)"
              >
                +
              </button>
            </div>
          </div>

          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">空闲自动结束</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                连续无新任务超时后自动退出待命（2 至 30 分钟）
              </span>
            </div>
            <div class="md3e-stepper" role="group" aria-label="空闲自动结束分钟数">
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="减少空闲结束时间"
                :disabled="busy || idleMinutes <= 2"
                @click="stepIdleMinutes(-2)"
              >
                −
              </button>
              <span class="md3e-stepper-val md3e-tabular">{{ idleMinutes }} 分钟</span>
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="增加空闲结束时间"
                :disabled="busy || idleMinutes >= 30"
                @click="stepIdleMinutes(2)"
              >
                +
              </button>
            </div>
          </div>
        </section>
      </template>

      <!-- 视图 2：启动引导与实时状态确认 -->
      <template v-else>
        <div
          v-if="guideZeroSwitchMode"
          style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-primary-container); color: var(--m3-on-primary-container); display: grid; gap: 10px"
        >
          <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14.5px">
            <AppIcon name="check-circle" :size="18" />
            <span>免切窗口结对已就绪：无需去伙伴窗口粘贴口令</span>
          </div>
          <p style="margin: 0; font-size: 13px; line-height: 1.55">
            主控端发送任务时，档案馆会在后台自动拉起 {{ sources.getPluginLabel(activeStandbyTarget.source) }}《{{ activeStandbyTarget.title }}》处理并回传结果。
          </p>
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
            <button
              type="button"
              class="reader-text-trigger"
              :disabled="busy"
              @click="switchGuideToWindowStandby"
            >
              改为在伙伴原窗口待命
            </button>
          </div>
        </div>

        <div
          v-else-if="isActiveStandbyReady"
          style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-primary-container); color: var(--m3-on-primary-container); display: grid; gap: 8px"
        >
          <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14.5px">
            <AppIcon name="check-circle" :size="18" />
            <span>待命已就绪：{{ sources.getPluginLabel(activeStandbyTarget.source) }} 正在自动等待新任务</span>
          </div>
          <p style="margin: 0; font-size: 13px; line-height: 1.55">
            《{{ activeStandbyTarget.title }}》已进入后台挂起等待，其它对话发来的任务会直接被它认领处理。
          </p>
        </div>

        <div
          v-else-if="isActiveStandbyTargetRunning"
          style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px"
        >
          <div style="display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; color: var(--m3-primary)">
            <span class="md3e-inline-spinner" aria-hidden="true" />
            <span>{{ sources.getPluginLabel(activeStandbyTarget.source) }} 正在处理当前轮次</span>
          </div>
          <p style="margin: 0; font-size: 13px; color: var(--m3-on-surface-variant); line-height: 1.55">
            当前轮次完成后将由助手钩子自动接管并切入待命状态，无需手动去窗口发送启动口令。
          </p>
        </div>

        <div
          v-else
          style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 12px"
        >
          <div style="display: grid; gap: 4px">
            <strong style="font-size: 14px">
              {{ copiedFlag ? "已自动复制启动口令，请切回助手窗口粘贴并回车" : "请复制下方启动口令，切回助手窗口粘贴并回车" }}
            </strong>
            <p style="margin: 0; font-size: 12.5px; color: var(--m3-on-surface-variant); line-height: 1.5">
              目标窗口：{{ sources.getPluginLabel(activeStandbyTarget.source) }} 《{{ activeStandbyTarget.title }}》
            </p>
          </div>

          <div
            style="padding: 12px 14px; border-radius: var(--m3-shape-md); border: 1px solid var(--m3-outline-variant); background-color: var(--m3-surface); font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; user-select: all"
          >{{ guideLaunchPrompt }}</div>

          <div
            v-if="showPermissionWaitHint"
            class="md3e-alert md3e-alert--info"
            style="font-size: 12.5px"
          >
            <span class="md3e-alert-text">
              待命配置已被读取，但尚未检测到助手开始等待连接，请检查对应助手窗口是否有待确认的工具授权提示。
            </span>
          </div>

          <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap">
            <div style="display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap">
              <button
                type="button"
                class="md3e-btn md3e-btn--tonal md3e-btn--sm"
                @click="recopyLaunchPrompt"
              >
                <AppIcon :name="copiedFlag ? 'check' : 'copy'" :size="15" />
                <span>{{ copiedFlag ? "已复制口令" : "重新复制口令" }}</span>
              </button>
              <a
                v-if="activeStandbyTarget.sourceUri"
                :href="activeStandbyTarget.sourceUri"
                class="reader-text-trigger"
                style="text-decoration: none"
              >
                打开原会话
              </a>
            </div>
            <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--m3-on-surface-variant)">
              <span class="md3e-inline-spinner" aria-hidden="true" />
              <span>{{ activeQueuedStandbyMail ? "等待助手触发进入待命…" : "正在检测助手待命状态…" }}</span>
            </span>
          </div>
        </div>

        <div
          v-if="guideMasterSide"
          style="padding: 14px 16px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px"
        >
          <strong style="font-size: 13.5px">
            主控派活方：{{ sources.getPluginLabel(guideMasterSide.source) }} 《{{ guideMasterSide.title }}》
          </strong>
          <p style="margin: 0; font-size: 12.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
            待命方就绪后，直接切到主控窗口输入你的真实需求并回车即可，对方伙伴的地址和协作规则会自动附带进上下文。
          </p>
          <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
            <a
              v-if="guideMasterSide.sourceUri"
              :href="guideMasterSide.sourceUri"
              class="reader-text-trigger"
              style="text-decoration: none"
            >
              打开主控会话
            </a>
            <button
              type="button"
              class="reader-text-trigger"
              @click="copyMasterPullHint"
            >
              <AppIcon :name="masterCopiedFlag ? 'check' : 'copy'" :size="14" />
              <span>{{ masterCopiedFlag ? "已复制主控收件口令" : "复制主控收件口令（备用）" }}</span>
            </button>
          </div>
        </div>
      </template>
    </div>

    <template #actions>
      <template v-if="viewMode === 'setup'">
        <button type="button" class="md3e-btn md3e-btn--text" @click="emit('close')">
          取消
        </button>
        <button
          type="button"
          class="md3e-btn md3e-btn--filled"
          :disabled="busy || connectionIssues.hasAny || !plannedStandbySide"
          @click="startAutoCollab"
        >
          {{ mode === "paired" ? "开启结对协作" : "开启自动待命" }}
        </button>
      </template>
      <template v-else>
        <button
          v-if="!guideZeroSwitchMode"
          type="button"
          class="reader-text-trigger"
          style="color: var(--m3-error); margin-right: auto"
          :disabled="busy"
          @click="handleStopStandby"
        >
          结束待命
        </button>
        <button type="button" class="md3e-btn md3e-btn--filled" @click="emit('close')">
          {{ guideZeroSwitchMode ? "完成并关闭" : "后台保持并关闭" }}
        </button>
      </template>
    </template>
  </AppDialog>

  <RestartConfirmDialog
    :open="restartConfirm.open"
    :action-label="restartConfirm.actionLabel"
    :probe="restartConfirm.probe"
    @cancel="restartConfirm.open = false; restartConfirm.run = null"
    @confirm="confirmRestartAction"
  />
</template>
