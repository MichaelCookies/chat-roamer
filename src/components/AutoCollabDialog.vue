<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { ActiveTaskProbe, ConversationSummary, Harness, McpToolName, StandbySessionInfo } from "../../shared/types";
import { fetchActiveTasks, fetchLiveUpdate, pairMailboxCollab, updateMailbox } from "../lib/api";
import { buildMasterPairingMailContent, buildPullPromptText, buildStandbyLaunchPromptText, buildStandbyProtocolMailContent } from "../lib/format";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import { UiAlert, UiButton, UiCard, UiDialog, UiStepper, UiTextarea } from "./ui";
import CollabGuidePanel from "./collab/CollabGuidePanel.vue";
import CollabPartnerPicker from "./collab/CollabPartnerPicker.vue";
import type { CollabSide } from "./collab/types";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const REQUIRED_MCP_TOOLS: McpToolName[] = ["archive_wait_for_context", "archive_pull_context", "archive_enqueue_context"];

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

const emit = defineEmits<{ close: []; started: [] }>();
const sources = useSourcesStore();

const mode = ref<"single" | "paired">("single");
const currentIsStandby = ref(true);
const selectedPartnerKey = ref("");
const maxHops = ref(6);
const idleMinutes = ref(10);
const initialTask = ref("");
const guideInitialTask = ref("");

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
}>({ open: false, actionLabel: "", probe: null, run: null });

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
  return raw ? raw.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() : "";
}

const collaborativeIds = computed(() => sources.collaborativePlugins.value.map((p) => p.id));

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  liveAbort?.abort();
  liveAbort = null;
}

watch(noticeMsg, (val) => {
  if (noticeTimer) { clearTimeout(noticeTimer); noticeTimer = null; }
  if (val) noticeTimer = setTimeout(() => { noticeMsg.value = ""; noticeTimer = null; }, 4000);
});

onBeforeUnmount(() => {
  unmounted = true;
  openEpoch += 1;
  stopPolling();
  if (noticeTimer) clearTimeout(noticeTimer);
});

const currentSide = computed<CollabSide>(() => ({
  source: props.currentSource, id: props.currentConversationId, title: props.currentTitle,
  cwd: props.currentCwd, sourceUri: props.currentSourceUri, clientChannel: props.currentClientChannel, running: props.currentRunning,
}));

const candidateConversations = computed<ConversationSummary[]>(() => {
  const selfId = props.currentConversationId.toLowerCase();
  const selfCwd = normalizeCwdKey(props.currentCwd);
  const items: ConversationSummary[] = [];
  for (const h of collaborativeIds.value) {
    if (!sources.getPlugin(h)?.enabled) continue;
    for (const item of sources.getBucket(h).items) {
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

const selectedPartnerSide = computed<CollabSide | null>(() => {
  const p = selectedPartnerKey.value
    ? candidateConversations.value.find((item) => convKey(item.source, item.id) === selectedPartnerKey.value) ?? null
    : null;
  if (!p) return null;
  return {
    source: p.source as Harness, id: p.id, title: p.title, cwd: p.cwd, sourceUri: p.sourceUri,
    clientChannel: p.clientChannel, running: p.activityState === "writing" || p.activityState === "waiting_tool",
  };
});

const plannedStandbySide = computed<CollabSide | null>(() =>
  mode.value === "single" ? currentSide.value : !selectedPartnerSide.value ? null : currentIsStandby.value ? currentSide.value : selectedPartnerSide.value,
);
const plannedMasterSide = computed<CollabSide | null>(() =>
  mode.value === "single" || !selectedPartnerSide.value ? null : currentIsStandby.value ? selectedPartnerSide.value : currentSide.value,
);

const requiredSources = computed<Harness[]>(() => {
  const set = new Set<Harness>([props.currentSource]);
  if (mode.value === "paired" && selectedPartnerSide.value) set.add(selectedPartnerSide.value.source);
  return Array.from(set);
});

const cliStatus = computed(() => sources.state.mailboxView?.cli);

function canAutoWakeSide(side: CollabSide | null): boolean {
  return Boolean(side && sources.canPluginWakeChannel(side.source, side.clientChannel) && cliStatus.value?.[side.source]);
}

const preferZeroSwitch = computed(
  () => mode.value === "paired" && Boolean(plannedMasterSide.value) && canAutoWakeSide(plannedStandbySide.value),
);

const connectionIssues = computed(() => {
  const mcp = sources.state.mcpStatus?.config;
  const clients = sources.state.clientConnections?.clients;
  const missingMcp = !mcp?.enabled || !mcp?.allowInjection;
  const missingAutoWake = preferZeroSwitch.value && !mcp?.allowAutoWake;
  const missingTools = REQUIRED_MCP_TOOLS.filter((t) => !mcp?.enabledTools.includes(t));
  const missingSources = requiredSources.value.filter((s) => !mcp?.exposedSources.includes(s));
  const disconnectedClients = requiredSources.value.filter((s) => !clients?.[s]?.connected);
  return {
    hasAny: missingMcp || missingAutoWake || missingTools.length > 0 || missingSources.length > 0 || disconnectedClients.length > 0,
    missingMcp, missingAutoWake, missingTools, missingSources, disconnectedClients,
  };
});

const currentExistingStandby = computed<StandbySessionInfo | null>(() =>
  sources.isConversationStandby(props.currentSource, props.currentConversationId, props.currentCwd),
);

const currentPendingStandbyMail = computed(() => {
  const items = sources.state.mailboxView?.items ?? [];
  const targetId = props.currentConversationId.toLowerCase();
  return items.find((m) => m.status === "queued" && m.collabKind === "standby" && m.targetSource === props.currentSource && m.targetConversationId === targetId) ?? null;
});

const activeStandbyTarget = computed<CollabSide>(() => guideStandbySide.value ?? currentSide.value);
const activeStandbySession = computed<StandbySessionInfo | null>(() =>
  sources.isConversationStandby(activeStandbyTarget.value.source, activeStandbyTarget.value.id, activeStandbyTarget.value.cwd),
);
const activeQueuedStandbyMail = computed(() => {
  const items = sources.state.mailboxView?.items ?? [];
  const target = activeStandbyTarget.value;
  return items.find((m) => m.status === "queued" && m.collabKind === "standby" && m.targetSource === target.source && m.targetConversationId === target.id.toLowerCase()) ?? null;
});

const isActiveStandbyReady = computed(() => Boolean(activeStandbySession.value));
const isActiveStandbyTargetRunning = computed(() => {
  const target = activeStandbyTarget.value;
  if (target.source === props.currentSource && target.id.toLowerCase() === props.currentConversationId.toLowerCase()) {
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
    if (guideZeroSwitchMode.value) { showPermissionWaitHint.value = false; return; }
    if (isActiveStandbyReady.value || activeQueuedStandbyMail.value) {
      protocolClaimedSinceMs.value = 0;
      showPermissionWaitHint.value = false;
    } else if (!protocolClaimedSinceMs.value) protocolClaimedSinceMs.value = Date.now();
    else if (Date.now() - protocolClaimedSinceMs.value >= 5000) showPermissionWaitHint.value = true;
    if (!guideStandbySide.value) return;
    const target = guideStandbySide.value;
    if (target.source === props.currentSource && target.id.toLowerCase() === props.currentConversationId.toLowerCase()) {
      guideStandbyRunning.value = props.currentRunning;
      return;
    }
    if (isActiveStandbyReady.value) return;
    liveAbort?.abort();
    liveAbort = new AbortController();
    try {
      const live = await fetchLiveUpdate(target.source, target.id, "", liveAbort.signal);
      if (!unmounted && props.open && viewMode.value === "guide") {
        guideStandbyRunning.value = live.activityState === "writing" || live.activityState === "waiting_tool";
      }
    } catch { /* ignore transient poll errors */ }
  } finally { refreshingLive = false; }
}

function startGuidePolling() {
  if (unmounted || !props.open) return;
  stopPolling();
  pollTimer = setInterval(() => { if (!document.hidden && viewMode.value === "guide") void refreshGuideLiveState(); }, 1500);
}

watch(() => props.open, async (isOpen) => {
  const epoch = ++openEpoch;
  stopPolling();
  errorMsg.value = "";
  noticeMsg.value = "";
  copiedFlag.value = false;
  masterCopiedFlag.value = false;
  protocolClaimedSinceMs.value = 0;
  showPermissionWaitHint.value = false;
  guideZeroSwitchMode.value = false;
  initialTask.value = "";
  guideInitialTask.value = "";
  if (!isOpen) return;

  await sources.loadStatus();
  await Promise.all([
    sources.loadMcpStatus(true),
    sources.loadClientConnections(),
    sources.loadMailbox(),
    ...collaborativeIds.value.map((h) => {
      if (!sources.getPlugin(h)?.enabled) return Promise.resolve();
      return sources.getBucket(h).items.length === 0 ? sources.loadList(h) : Promise.resolve();
    }),
  ]);
  if (unmounted || !props.open || epoch !== openEpoch) return;
  if (!selectedPartnerKey.value && candidateConversations.value.length > 0) {
    selectedPartnerKey.value = convKey(candidateConversations.value[0].source, candidateConversations.value[0].id);
  }
  if (currentExistingStandby.value || currentPendingStandbyMail.value) {
    guideStandbySide.value = currentSide.value;
    guideMasterSide.value = null;
    activeChainId.value = currentPendingStandbyMail.value?.chainId ?? "";
    guideStandbyRunning.value = props.currentRunning;
    guideLaunchPrompt.value = buildStandbyLaunchPromptText({ targetSource: props.currentSource, targetConversationId: props.currentConversationId });
    viewMode.value = "guide";
    startGuidePolling();
  } else viewMode.value = "setup";
}, { immediate: true });

async function performFixConnections() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const mcp = sources.state.mcpStatus?.config;
    await sources.updateMcpConfig({
      enabled: true, allowInjection: true,
      ...(connectionIssues.value.missingAutoWake ? { allowAutoWake: true } : {}),
      enabledTools: Array.from(new Set([...(mcp?.enabledTools ?? []), ...REQUIRED_MCP_TOOLS])) as McpToolName[],
      exposedSources: Array.from(new Set([...(mcp?.exposedSources ?? []), ...requiredSources.value])),
    });
    for (const h of connectionIssues.value.disconnectedClients) await sources.connectClient(h, "install");
    await sources.loadMcpStatus(true);
    await sources.loadClientConnections();
    noticeMsg.value = "已完成所需助手接入，请按需在对应客户端重载配置。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally { busy.value = false; }
}

async function fixConnectionsWithProbe() {
  errorMsg.value = "";
  if (connectionIssues.value.disconnectedClients.length === 0) return performFixConnections();
  busy.value = true;
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      busy.value = false;
      restartConfirm.value = { open: true, actionLabel: "连接本地助手并开启自动协作", probe, run: performFixConnections };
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

function buildPartnerRef(side: CollabSide) {
  return { source: side.source, sourceLabel: sources.getPluginLabel(side.source), id: side.id, title: side.title };
}

async function startAutoCollab() {
  if (connectionIssues.value.hasAny || !plannedStandbySide.value) return;
  const standby = plannedStandbySide.value;
  const master = plannedMasterSide.value;
  const epoch = openEpoch;
  const zeroSwitch =
    preferZeroSwitch.value && Boolean(master) && !standby.running && !sources.isConversationStandby(standby.source, standby.id, standby.cwd);

  const trimmedInitialTask = initialTask.value.trim();

  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const chainId = crypto.randomUUID();
    if (zeroSwitch && master) {
      const pairingContent = buildMasterPairingMailContent({
        masterSource: master.source, masterSourceLabel: sources.getPluginLabel(master.source),
        masterId: master.id, masterTitle: master.title,
        standbySource: standby.source, standbySourceLabel: sources.getPluginLabel(standby.source),
        standbyId: standby.id, standbyTitle: standby.title, chainId, maxHops: maxHops.value, idleMinutes: idleMinutes.value, autoWakeTarget: true,
        initialTask: trimmedInitialTask || undefined,
      });
      await updateMailbox("enqueue", {
        targetSource: master.source, targetConversationId: master.id, targetTitle: master.title,
        deliveryMode: "next_prompt", collabKind: "pairing", originLabel: "结对伙伴配置", chainId, maxHops: maxHops.value, content: pairingContent,
      });
    } else {
      const standbyPayload = {
        targetSource: standby.source, targetConversationId: standby.id, targetTitle: standby.title,
        deliveryMode: "wake_on_stop", collabKind: "standby", originLabel: "自动协作待命", chainId, maxHops: maxHops.value,
        content: buildStandbyProtocolMailContent({
          selfSource: standby.source, selfSourceLabel: sources.getPluginLabel(standby.source),
          selfId: standby.id, selfTitle: standby.title, maxHops: maxHops.value, idleMinutes: idleMinutes.value, chainId,
          partner: master ? buildPartnerRef(master) : undefined,
        }),
      };
      if (master) {
        await pairMailboxCollab({
          standby: standbyPayload,
          pairing: {
            targetSource: master.source, targetConversationId: master.id, targetTitle: master.title,
            deliveryMode: "next_prompt", collabKind: "pairing", originLabel: "结对伙伴配置", chainId, maxHops: maxHops.value,
            content: buildMasterPairingMailContent({
              masterSource: master.source, masterSourceLabel: sources.getPluginLabel(master.source),
              masterId: master.id, masterTitle: master.title, standbySource: standby.source,
              standbySourceLabel: sources.getPluginLabel(standby.source), standbyId: standby.id, standbyTitle: standby.title,
              chainId, maxHops: maxHops.value, idleMinutes: idleMinutes.value,
              initialTask: trimmedInitialTask || undefined,
            }),
          },
        });
      } else await updateMailbox("enqueue", standbyPayload);
    }

    const launchText = buildStandbyLaunchPromptText({ targetSource: standby.source, targetConversationId: standby.id });
    activeChainId.value = chainId;
    guideStandbySide.value = standby;
    guideMasterSide.value = master;
    guideLaunchPrompt.value = launchText;
    guideStandbyRunning.value = standby.running;
    guideZeroSwitchMode.value = zeroSwitch;
    guideInitialTask.value = trimmedInitialTask;
    protocolClaimedSinceMs.value = 0;
    showPermissionWaitHint.value = false;

    await sources.loadMailbox();
    if (unmounted || !props.open || epoch !== openEpoch) return;
    if (!zeroSwitch && !standby.running && !isActiveStandbyReady.value) {
      try { await writeClipboard(launchText); copiedFlag.value = true; setTimeout(() => { copiedFlag.value = false; }, 2400); }
      catch { /* ignore clipboard failure */ }
    }
    viewMode.value = "guide";
    startGuidePolling();
    emit("started");
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally { busy.value = false; }
}

async function switchGuideToWindowStandby() {
  const standby = guideStandbySide.value;
  if (!standby) return;
  const chainId = activeChainId.value || crypto.randomUUID();
  busy.value = true;
  errorMsg.value = "";
  try {
    await updateMailbox("enqueue", {
      targetSource: standby.source, targetConversationId: standby.id, targetTitle: standby.title,
      deliveryMode: "wake_on_stop", collabKind: "standby", originLabel: "自动协作待命", chainId, maxHops: maxHops.value,
      content: buildStandbyProtocolMailContent({
        selfSource: standby.source, selfSourceLabel: sources.getPluginLabel(standby.source),
        selfId: standby.id, selfTitle: standby.title, maxHops: maxHops.value, idleMinutes: idleMinutes.value, chainId,
        partner: guideMasterSide.value ? buildPartnerRef(guideMasterSide.value) : undefined,
      }),
    });
    guideZeroSwitchMode.value = false;
    await sources.loadMailbox();
    try { await writeClipboard(guideLaunchPrompt.value); copiedFlag.value = true; setTimeout(() => { copiedFlag.value = false; }, 2400); }
    catch { /* ignore clipboard failure */ }
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally { busy.value = false; }
}

async function copyPrompt(text: string, which: "guide" | "master", fallbackMsg: string) {
  if (!text) return;
  const flag = which === "guide" ? copiedFlag : masterCopiedFlag;
  try { await writeClipboard(text); flag.value = true; setTimeout(() => { flag.value = false; }, 2000); }
  catch { errorMsg.value = fallbackMsg; }
}

async function handleStopStandby() {
  busy.value = true;
  errorMsg.value = "";
  try {
    const target = activeStandbyTarget.value;
    await sources.stopStandby({ targetSource: target.source, targetConversationId: target.id, targetCwd: target.cwd, chainId: activeChainId.value || undefined });
    stopPolling();
    viewMode.value = "setup";
    noticeMsg.value = "已向助手发送停止待命信号，并清理未发出的协作队列项。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally { busy.value = false; }
}
</script>

<template>
  <UiDialog :open="open" title="自动协作待命" @close="emit('close')">
    <div style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0">
      <UiAlert
        v-if="errorMsg || noticeMsg"
        role="status"
        :tone="errorMsg ? 'error' : 'info'"
        closable
        close-label="关闭提示"
        @close="errorMsg = ''; noticeMsg = ''"
      >
        {{ errorMsg || noticeMsg }}
      </UiAlert>

      <template v-if="viewMode === 'setup'">
        <UiAlert v-if="connectionIssues.hasAny" tone="info" style="align-items: center; justify-content: space-between; gap: 12px">
          <span style="font-size: 13px">
            {{
              connectionIssues.missingAutoWake
                ? "开启免切窗口结对需允许本地助手互联、开启空闲自动唤醒并完成一键连接。"
                : "开启自动协作需允许本地助手互联，并完成参与助手的一键连接。"
            }}
          </span>
          <template #action>
            <UiButton variant="filled" size="sm" style="flex-shrink: 0" :disabled="busy" @click="fixConnectionsWithProbe">
              一键开启并连接
            </UiButton>
          </template>
        </UiAlert>

        <section style="display: grid; gap: 8px">
          <strong style="font-size: 13.5px">协作模式</strong>
          <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px">
            <UiCard
              as="button"
              selectable
              :selected="mode === 'single'"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); text-align: left; display: grid; gap: 4px"
              @click="mode = 'single'"
            >
              <strong style="font-size: 13.5px">单会话自动待命</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant); line-height: 1.45">当前对话进入原地等待状态，随时接住发来的后续任务并自动处理</span>
            </UiCard>
            <UiCard
              as="button"
              selectable
              :selected="mode === 'paired'"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); text-align: left; display: grid; gap: 4px"
              @click="mode = 'paired'"
            >
              <strong style="font-size: 13.5px">双对话结对往返</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant); line-height: 1.45">绑定另一个本地助手对话，自动往返派发任务与回传结果</span>
            </UiCard>
          </div>
        </section>

        <CollabPartnerPicker
          v-if="mode === 'paired'"
          :collaborative-ids="collaborativeIds"
          :candidates="candidateConversations"
          :selected-partner-key="selectedPartnerKey"
          :planned-standby-side="plannedStandbySide"
          :planned-master-side="plannedMasterSide"
          :current-cwd="currentCwd"
          @update:selected-partner-key="selectedPartnerKey = $event"
          @swap-roles="currentIsStandby = !currentIsStandby"
        />

        <section v-if="mode === 'paired'" style="display: grid; gap: 6px">
          <div style="display: grid; gap: 2px">
            <strong style="font-size: 13.5px">首轮协作任务（可选）</strong>
            <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
              填写后将一并写入主控端结对配置，粘贴主控拉取指令即可直接开始执行，无需手动补输任务
            </span>
          </div>
          <UiTextarea
            v-model="initialTask"
            rows="3"
            placeholder="例如：先与伙伴排查当前改动的影响范围，确认方案后再拆分实现…"
            :disabled="busy"
          />
        </section>

        <section style="display: grid; gap: 10px">
          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">自动往返上限</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">限制连续自动来回次数，防止死循环消耗额度（1 至 10）</span>
            </div>
            <UiStepper
              v-model="maxHops"
              :min="1"
              :max="10"
              :step="1"
              label="自动往返上限"
              dec-label="减少往返上限"
              inc-label="增加往返上限"
              :disabled="busy"
            />
          </div>
          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">空闲自动结束</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">连续无新任务超时后自动退出待命（2 至 30 分钟）</span>
            </div>
            <UiStepper
              v-model="idleMinutes"
              :min="2"
              :max="30"
              :step="2"
              suffix="分钟"
              label="空闲自动结束分钟数"
              dec-label="减少空闲结束时间"
              inc-label="增加空闲结束时间"
              :disabled="busy"
            />
          </div>
        </section>
      </template>

      <CollabGuidePanel
        v-else
        :guide-zero-switch-mode="guideZeroSwitchMode"
        :is-active-standby-ready="isActiveStandbyReady"
        :is-active-standby-target-running="isActiveStandbyTargetRunning"
        :active-standby-target="activeStandbyTarget"
        :active-queued-standby-mail="Boolean(activeQueuedStandbyMail)"
        :guide-master-side="guideMasterSide"
        :guide-launch-prompt="guideLaunchPrompt"
        :copied-flag="copiedFlag"
        :master-copied-flag="masterCopiedFlag"
        :has-initial-task="Boolean(guideInitialTask)"
        :show-permission-wait-hint="showPermissionWaitHint"
        :busy="busy"
        @switch-to-window-standby="switchGuideToWindowStandby"
        @recopy-prompt="copyPrompt(guideLaunchPrompt, 'guide', '无法访问剪贴板，请手动复制上方口令。')"
        @copy-master-pull="guideMasterSide && copyPrompt(buildPullPromptText({ targetSource: guideMasterSide.source, targetConversationId: guideMasterSide.id }), 'master', '无法访问剪贴板，请稍后重试。')"
      />
    </div>

    <template #actions>
      <template v-if="viewMode === 'setup'">
        <UiButton variant="text" tone="primary" size="md" @click="emit('close')">取消</UiButton>
        <UiButton variant="filled" size="md" :disabled="busy || connectionIssues.hasAny || !plannedStandbySide" @click="startAutoCollab">
          {{ mode === "paired" ? "开启结对协作" : "开启自动待命" }}
        </UiButton>
      </template>
      <template v-else>
        <UiButton v-if="!guideZeroSwitchMode" variant="ghost" tone="danger" style="margin-right: auto" :disabled="busy" @click="handleStopStandby">
          结束待命
        </UiButton>
        <UiButton variant="filled" size="md" @click="emit('close')">
          {{ guideZeroSwitchMode ? "完成并关闭" : "后台保持并关闭" }}
        </UiButton>
      </template>
    </template>
  </UiDialog>

  <RestartConfirmDialog :open="restartConfirm.open" :action-label="restartConfirm.actionLabel" :probe="restartConfirm.probe" @cancel="restartConfirm.open = false; restartConfirm.run = null" @confirm="confirmRestartAction" />
</template>
