import { computed, onBeforeUnmount, ref, watch, type ComputedRef, type Ref } from "vue";
import type { ActiveTaskProbe, ContextMail, ConversationDetail, Harness, MailReference, SendModePreference } from "../../shared/types";
import { isMailNeedsReview, isPendingMail } from "../../shared/mail-status";
import {
  ensureSourceCatalog,
  getConversationModelPref,
  inferSelectionFromConversation,
  saveConversationModelPref,
  useModelCatalog,
} from "./useModelCatalog";
import {
  enqueueAndRunMailbox,
  fetchActiveTasks,
  fetchLiveUpdate,
  probeMailboxPeer,
  resetMailboxTaskHops,
  resolveMailboxReview,
  updateMailbox,
} from "../lib/api";
import { nativeHandoffLabel } from "../lib/mail-display";
import { buildPullPromptText } from "../lib/format";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import { withExcerpts, type ReaderExcerpt } from "./useReaderSelection";
import { useAppToasts } from "./useAppToasts";

function normalizeLocalPath(raw?: string): string {
  return raw ? raw.trim().replace(/\\/g, "/").replace(/\/$/, "").toLowerCase() : "";
}

export interface ReaderCollabOptions {
  detail: Ref<ConversationDetail | null>;
  composerOpen: Ref<boolean>;
  sourceId: ComputedRef<string>;
  conversationId: ComputedRef<string>;
  isLocalAssistant: ComputedRef<boolean>;
  hiddenLaterCount: ComputedRef<number>;
  isScrolledNearTail: (threshold?: number) => boolean;
  onLivePatch: (follow: boolean, atTail: boolean, aborted: () => boolean) => Promise<void>;
  onJumpToEnd?: () => void | Promise<void>;
  onSubmitted?: () => void | Promise<void>;
}

export function useReaderCollaboration(opts: ReaderCollabOptions) {
  const { detail, composerOpen, sourceId, conversationId, isLocalAssistant, hiddenLaterCount, isScrolledNearTail, onLivePatch, onJumpToEnd, onSubmitted } = opts;
  const sources = useSourcesStore();
  const { entryFor } = useModelCatalog();
  const { pushToast } = useAppToasts();

  const liveStandbyWaiting = ref(false);
  const splitMenuOpen = ref(false);
  const openTailMenuId = ref<string | null>(null);
  const composerInput = ref("");
  const composerRefs = ref<MailReference[]>([]);
  const composerExcerpts = ref<ReaderExcerpt[]>([]);
  const composerBusy = ref(false);
  const composerError = ref("");
  const composerNotice = ref("");
  const selectedSendMode = ref<SendModePreference>("now");
  const userPickedSendMode = ref(false);
  const selectedModelId = ref("");
  const selectedPlanner = ref("");
  const selectedEffort = ref("");
  const selectedServiceTier = ref("");
  const runningTailIds = ref<Set<string>>(new Set());
  const probeSummaries = ref<Record<string, string>>({});
  const probingTailIds = ref<Set<string>>(new Set());
  let userTouchedConvModel = false;

  const restartConfirm = ref<{
    open: boolean;
    actionLabel: string;
    probe: ActiveTaskProbe | null;
    run: (() => Promise<void>) | null;
  }>({ open: false, actionLabel: "", probe: null, run: null });

  let composerNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let composerPollTimer: ReturnType<typeof setInterval> | null = null;

  const activePlugin = computed(() => sources.getPlugin(sourceId.value));

  const tailPendingItems = computed<ContextMail[]>(() => {
    if (!isLocalAssistant.value || !detail.value) return [];
    const items = sources.state.mailboxView?.items ?? [];
    const targetId = detail.value.id.toLowerCase();
    const detailCwd = normalizeLocalPath(detail.value.cwd);
    const matched = items.filter((item) => {
      if (!isPendingMail(item) || item.targetSource !== sourceId.value) return false;
      if (item.targetConversationId) return item.targetConversationId.toLowerCase() === targetId;
      if (item.isNewConversation) return false;
      return Boolean(detailCwd && item.targetCwd && normalizeLocalPath(item.targetCwd) === detailCwd);
    });
    const phaseOrder = (m: ContextMail): number => {
      if (m.status === "running" || runningTailIds.value.has(m.id)) return 0;
      if (isMailNeedsReview(m)) return 1;
      return 2;
    };
    return [...matched].sort((a, b) => {
      const diff = phaseOrder(a) - phaseOrder(b);
      if (diff !== 0) return diff;
      return a.createdAt.localeCompare(b.createdAt);
    });
  });

  const hasRunningTailItem = computed(() =>
    tailPendingItems.value.some((item) => item.status === "running" || runningTailIds.value.has(item.id)),
  );

  const hasErrorTailItem = computed(() =>
    tailPendingItems.value.some(
      (item) =>
        item.status !== "running" &&
        !runningTailIds.value.has(item.id) &&
        (isMailNeedsReview(item) || (item.status === "queued" && Boolean(item.lastError))),
    ),
  );

  const isConversationRunning = computed(
    () =>
      detail.value?.activityState === "writing" ||
      detail.value?.activityState === "waiting_tool" ||
      hasRunningTailItem.value,
  );

  const visibleTailPendingItems = computed(() => tailPendingItems.value.slice(0, 2));
  const hiddenTailPendingCount = computed(() => Math.max(0, tailPendingItems.value.length - 2));

  const queuedStandbyItem = computed(
    () => tailPendingItems.value.find((i) => i.status === "queued" && !isMailNeedsReview(i) && i.collabKind === "standby") ?? null,
  );

  const isCurrentStandby = computed(() => {
    if (!isLocalAssistant.value || !detail.value) return false;
    return liveStandbyWaiting.value || Boolean(sources.isConversationStandby(sourceId.value, detail.value.id, detail.value.cwd));
  });

  const hasPausedHopTailItem = computed(() =>
    tailPendingItems.value.some((item) => item.status === "paused_hop_limit"),
  );

  const statusLabel = computed(() => {
    if (detail.value?.activityState === "writing") return "生成中";
    if (detail.value?.activityState === "waiting_tool") return "调用工具中";
    if (hasRunningTailItem.value) return "后台思考生成中";
    if (hasErrorTailItem.value) return "续跑待处理";
    if (hasPausedHopTailItem.value) return "已达联动上限";
    if (isCurrentStandby.value) return "待命接收中";
    if (queuedStandbyItem.value) return "待启动自动待命";
    return "空闲";
  });

  const clientConnected = computed(() => {
    if (!isLocalAssistant.value) return true;
    const entry = sources.state.clientConnections?.clients?.[sourceId.value as Harness];
    return Boolean(entry?.configured ?? entry?.connected);
  });

  const supportsDirectWake = computed(() => {
    if (!isLocalAssistant.value) return false;
    return sources.canPluginWakeChannel(sourceId.value as Harness, detail.value?.clientChannel);
  });

  const canCliRunNow = computed(() => {
    if (!supportsDirectWake.value) return false;
    const h = sourceId.value as Harness;
    return Boolean(sources.state.mailboxView?.cli?.[h]);
  });

  const canSelectModel = computed(
    () => canCliRunNow.value && Boolean(activePlugin.value?.capabilities.supportsModelSelection),
  );

  const sendOptions = computed(() => [
    {
      mode: "now" as const,
      label: "发送",
      note: canCliRunNow.value
        ? "直接唤醒本地助手继续运行"
        : sources.getCannotWakeHint(sourceId.value, detail.value?.clientChannel) || "未检测到本地运行入口，请安装或重启客户端后重试",
      disabled: !canCliRunNow.value,
    },
    { mode: "auto" as const, label: "本轮后自动发送", note: "等待当前回复完成后注入", disabled: false },
    { mode: "next" as const, label: "下次提问时附上", note: "预存并在下次发话时带上", disabled: false },
  ]);

  const activeSendOption = computed(() => {
    if (!canCliRunNow.value) return sendOptions.value[2];
    if (isConversationRunning.value || isCurrentStandby.value) return sendOptions.value[1];
    return sendOptions.value[0];
  });

  function clearComposerFeedback() {
    composerError.value = "";
    composerNotice.value = "";
    if (composerNoticeTimer) {
      clearTimeout(composerNoticeTimer);
      composerNoticeTimer = null;
    }
  }

  function stopComposerPoll() {
    if (composerPollTimer) {
      clearInterval(composerPollTimer);
      composerPollTimer = null;
    }
  }

  function syncDefaultSendMode() {
    if (userPickedSendMode.value) return;
    if (isConversationRunning.value || isCurrentStandby.value) selectedSendMode.value = "auto";
    else if (canCliRunNow.value) selectedSendMode.value = "now";
    else selectedSendMode.value = "next";
  }

  async function stopCurrentStandby() {
    if (!detail.value || !isLocalAssistant.value) return;
    composerBusy.value = true;
    clearComposerFeedback();
    try {
      await sources.stopStandby({
        targetSource: sourceId.value as Harness,
        targetConversationId: detail.value.id,
        targetCwd: detail.value.cwd,
        chainId: queuedStandbyItem.value?.chainId,
      });
      liveStandbyWaiting.value = false;
      composerNotice.value = "已结束自动待命。";
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      composerBusy.value = false;
    }
  }

  function removeComposerRef(refItem: MailReference) {
    composerRefs.value = composerRefs.value.filter(
      (r) => !(r.source === refItem.source && r.conversationId === refItem.conversationId),
    );
  }

  async function connectCurrentClient() {
    if (!isLocalAssistant.value) return;
    const h = sourceId.value as Harness;
    composerBusy.value = true;
    composerError.value = "";
    composerNotice.value = "";
    const execute = async () => {
      composerBusy.value = true;
      try {
        await sources.connectClient(h, "install");
        composerNotice.value = "已完成全局自动连接，请在对应客户端中重载配置。";
      } catch (err) {
        composerError.value = err instanceof Error ? err.message : String(err);
      } finally {
        composerBusy.value = false;
      }
    };
    try {
      const probe = await fetchActiveTasks();
      if (probe.busy) {
        composerBusy.value = false;
        restartConfirm.value = { open: true, actionLabel: `连接 ${activePlugin.value?.name || h}`, probe, run: execute };
        return;
      }
      await execute();
    } catch (err) {
      composerBusy.value = false;
      composerError.value = err instanceof Error ? err.message : String(err);
    }
  }

  async function confirmRestartAction() {
    const fn = restartConfirm.value.run;
    restartConfirm.value.open = false;
    restartConfirm.value.run = null;
    if (fn) await fn();
  }

  async function submitComposer(
    launchParams?: { targetModel?: string; targetEffort?: string; targetServiceTier?: string },
  ) {
    if (!detail.value || !isLocalAssistant.value || composerBusy.value) return;
    const rawText = withExcerpts(composerInput.value, composerExcerpts.value);
    if (!rawText && composerRefs.value.length === 0) return;
    const content = rawText || "请结合附带的参考对话完成后续任务。";
    const mode = activeSendOption.value.mode;
    const modelPayload = canSelectModel.value && launchParams ? launchParams : {};

    composerBusy.value = true;
    composerError.value = "";
    composerNotice.value = "";
    splitMenuOpen.value = false;
    let submittedOk = false;
    try {
      const h = sourceId.value as Harness;
      const references = composerRefs.value.length > 0 ? composerRefs.value : undefined;
      const maxHops = sources.state.mcpStatus?.config.defaultMaxHops ?? 3;
      if (mode === "now") {
        const res = await enqueueAndRunMailbox({
          targetSource: h, targetConversationId: detail.value.id, targetTitle: detail.value.title,
          originLabel: "手动追加", content, references, maxHops, confirmed: true,
          ...modelPayload,
        });
        // 快速交接可能在首次刷新前已经结算，不能只跟踪轮询恰好看到的 running。
        if (res.item.status === "running" && res.item.targetConversationId === detail.value?.id && h === sourceId.value) {
          activeRunIds.add(res.item.id);
        }
        composerNotice.value = res.handedToStandby
          ? "当前会话正处于自动待命，已直接转交原会话接收处理。"
          : "已提交发送请求。";
      } else {
        await updateMailbox("enqueue", {
          targetSource: h, targetConversationId: detail.value.id, targetTitle: detail.value.title,
          originLabel: "手动追加", deliveryMode: mode === "auto" ? "wake_on_stop" : "next_prompt",
          content, references, maxHops,
          ...modelPayload,
        });
        composerNotice.value = mode === "auto" ? "已加入队列，将在本轮结束后自动发送。" : "已预存，将在下次提问时自动附上。";
      }
      composerInput.value = "";
      composerRefs.value = [];
      composerExcerpts.value = [];
      submittedOk = true;
      if (
        canSelectModel.value &&
        (selectedModelId.value ||
          modelPayload.targetModel ||
          selectedEffort.value ||
          selectedServiceTier.value)
      ) {
        saveConversationModelPref(h, detail.value.id, {
          modelId: selectedModelId.value || modelPayload.targetModel || "",
          planner: selectedPlanner.value,
          effort: selectedEffort.value || modelPayload.targetEffort || "",
          serviceTier: selectedServiceTier.value || modelPayload.targetServiceTier || "",
        });
      }
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      composerBusy.value = false;
      await sources.loadMailbox();
    }
    if (submittedOk) {
      composerOpen.value = false;
      userPickedSendMode.value = false;
      await onSubmitted?.();
    }
  }

  function isTailItemRunning(item: ContextMail): boolean {
    return item.status === "running" || runningTailIds.value.has(item.id);
  }

  function tailHintFor(item: ContextMail): string {
    if (isTailItemRunning(item)) {
      if (item.isNewConversation && item.executionPhase !== "running_turn" && !item.targetConversationId) {
        return "正在初始化新对话并等待返回会话 ID";
      }
      return "已唤醒本地助手在后台执行，正文将自动同步";
    }
    if (isMailNeedsReview(item)) {
      if (item.isNewConversation) {
        return item.interruptedReason || item.lastError || "新建对话未完成，请核对后处理";
      }
      return item.interruptedReason || item.lastError || "上次运行被中断，请先核对原会话后再决定是否手动重试或标记已完成";
    }
    if (item.status === "paused_hop_limit") {
      return (
        item.waitReasonText ||
        `已达连续联动上限（${item.hopCount}/${item.maxHops} 轮），确认后可重置继续`
      );
    }
    if (item.status === "queued" && item.lastError) return `上次运行失败：${item.lastError}`;
    if (isConversationRunning.value) return "当前正在生成中，本轮结束后将自动接力处理";
    if (canCliRunNow.value) return "点击「立即运行」直接唤醒继续处理";
    return sources.getCannotWakeHint(item.targetSource, item.targetClientChannel) ||
      "未检测到本地运行入口，切回原会话发任意消息或复制拉取指令即可自动带入";
  }

  async function copyTailItem(item: ContextMail) {
    openTailMenuId.value = null;
    clearComposerFeedback();
    try {
      await writeClipboard(item.content);
      composerNotice.value = "已复制指令文本。";
    } catch {
      composerError.value = "无法访问剪贴板，请打开完整内容手动复制。";
    }
  }

  async function copyTailPullPrompt(item: ContextMail) {
    openTailMenuId.value = null;
    clearComposerFeedback();
    try {
      await writeClipboard(buildPullPromptText(item));
      composerNotice.value = "已复制拉取指令，粘贴到原窗口即可拉取执行。";
    } catch {
      composerError.value = "无法访问剪贴板，请打开完整内容手动复制。";
    }
  }

  async function runTailItem(item: ContextMail, retryReview = false) {
    openTailMenuId.value = null;
    composerBusy.value = true;
    runningTailIds.value = new Set([...runningTailIds.value, item.id]);
    clearComposerFeedback();
    try {
      await updateMailbox("resume", { id: item.id, confirmed: true, ...(retryReview ? { retryReview: true } : {}) });
      activeRunIds.add(item.id);
      composerNotice.value = "已提交发送请求。";
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/已在后台运行中|已发送完成/.test(msg)) composerNotice.value = msg;
      else composerError.value = msg;
    } finally {
      const next = new Set(runningTailIds.value);
      next.delete(item.id);
      runningTailIds.value = next;
      composerBusy.value = false;
      await sources.loadMailbox();
    }
  }

  async function resolveTailReview(item: ContextMail, action: "done" | "cancel") {
    openTailMenuId.value = null;
    composerBusy.value = true;
    clearComposerFeedback();
    try {
      await resolveMailboxReview({ id: item.id, action });
      composerNotice.value = action === "done" ? "已标记为已处理并归入历史记录。" : "已放弃该中断任务。";
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      composerBusy.value = false;
      await sources.loadMailbox();
    }
  }

  async function cancelTailItem(item: ContextMail): Promise<boolean> {
    openTailMenuId.value = null;
    composerBusy.value = true;
    composerError.value = "";
    composerNotice.value = "";
    const wasRunning = isTailItemRunning(item);
    try {
      await updateMailbox("cancel", { id: item.id });
      composerNotice.value = wasRunning ? "已停止该后台运行任务。" : "已取消该待发送任务。";
      return true;
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      composerBusy.value = false;
      await sources.loadMailbox();
    }
  }

  async function probeTailPeer(item: ContextMail) {
    if (probingTailIds.value.has(item.id)) return;
    probingTailIds.value = new Set([...probingTailIds.value, item.id]);
    try {
      const res = await probeMailboxPeer(item.id);
      probeSummaries.value = { ...probeSummaries.value, [item.id]: res.summaryText };
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      const next = new Set(probingTailIds.value);
      next.delete(item.id);
      probingTailIds.value = next;
    }
  }

  async function resetTailHops(item: ContextMail) {
    openTailMenuId.value = null;
    composerBusy.value = true;
    clearComposerFeedback();
    const triggerNow = canCliRunNow.value && !isConversationRunning.value;
    if (triggerNow) runningTailIds.value = new Set([...runningTailIds.value, item.id]);
    try {
      const res = await resetMailboxTaskHops(item.id, triggerNow);
      composerNotice.value = res.handedToStandby
        ? "已重置联动轮次并转交当前待命对话继续处理。"
        : res.triggered
          ? "已重置联动轮次并提交发送请求。"
          : "已重置联动轮次，将在下次提问时带入。";
    } catch (err) {
      composerError.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (triggerNow) {
        const next = new Set(runningTailIds.value);
        next.delete(item.id);
        runningTailIds.value = next;
      }
      composerBusy.value = false;
      await sources.loadMailbox();
    }
  }

  const prevTailState = new Map<string, { status: string; needsReview: boolean; err: string }>();
  const activeRunIds = new Set<string>();

  watch([sourceId, () => detail.value?.id], () => {
    prevTailState.clear();
    activeRunIds.clear();
    userPickedSendMode.value = false;
    liveStandbyWaiting.value = false;
    clearComposerFeedback();
    syncDefaultSendMode();
  });

  watch(
    () => sources.state.mailboxView?.items,
    (allItems) => {
      if (!isLocalAssistant.value || !detail.value || !allItems) return;
      const tailMap = new Map(tailPendingItems.value.map((item) => [item.id, item]));
      for (const item of tailPendingItems.value) {
        if (item.status === "running") activeRunIds.add(item.id);
        const needsReview = isMailNeedsReview(item);
        const err = item.interruptedReason || item.lastError || "";
        const prev = prevTailState.get(item.id);
        if (prev) {
          const enteredReview = needsReview && !prev.needsReview;
          const enteredQueueErr = item.status === "queued" && Boolean(err) && err !== prev.err;
          if (enteredReview || enteredQueueErr) {
            pushToast({
              key: `tail-err:${item.id}`,
              tone: "error",
              title: "当前会话后台续跑异常",
              detail: err || "后台运行中断，请核对原会话后处理",
              actionLabel: "查看并处理",
              onAction: () => {
                composerOpen.value = false;
                void onJumpToEnd?.();
              },
              durationMs: 0,
            });
          }
        }
        prevTailState.set(item.id, { status: item.status, needsReview, err });
      }
      for (const id of [...activeRunIds]) {
        if (tailMap.has(id)) continue;
        activeRunIds.delete(id);
        const settled = allItems.find(m => m.id === id && m.targetSource === sourceId.value && m.targetConversationId === detail.value?.id);
        const handoff = nativeHandoffLabel(settled, sources.state.plugins);
        if (handoff) {
          pushToast({ key: `handoff:${sourceId.value}:${detail.value.id}`, tone: "info", title: handoff, durationMs: 3500 });
          continue;
        }
        if (settled?.status === "delivered" && settled.executionPhase === "runner_finished" && !composerOpen.value && !isScrolledNearTail(120)) {
          pushToast({
            key: `tail-done:${id}`,
            tone: "success",
            title: "后台运行已结束",
            detail: "可前往会话末尾查看",
            ...(onJumpToEnd ? { actionLabel: "直达末尾", onAction: onJumpToEnd } : {}),
            durationMs: 8000,
          });
        }
      }
      for (const id of [...prevTailState.keys()]) {
        if (!tailMap.has(id)) prevTailState.delete(id);
      }
    },
    { deep: true },
  );

  watch(composerNotice, (val) => {
    if (composerNoticeTimer) {
      clearTimeout(composerNoticeTimer);
      composerNoticeTimer = null;
    }
    if (val) composerNoticeTimer = setTimeout(() => { composerNotice.value = ""; composerNoticeTimer = null; }, 5000);
  });

  watch(composerOpen, () => {
    clearComposerFeedback();
  });

  watch(
    () => composerOpen.value || hasRunningTailItem.value,
    (shouldPoll) => {
      stopComposerPoll();
      if (shouldPoll) {
        void sources.loadMailbox();
        composerPollTimer = setInterval(() => {
          if (!document.hidden) void sources.loadMailbox();
        }, 3000);
      }
    },
    { immediate: true },
  );

  watch([isConversationRunning, isCurrentStandby, canCliRunNow], () => { syncDefaultSendMode(); }, { immediate: true });

  function updateModelSelection(
    patch: Partial<{ modelId: string; planner: string; effort: string; serviceTier: string }>,
  ) {
    userTouchedConvModel = true;
    if (patch.modelId !== undefined) selectedModelId.value = patch.modelId;
    if (patch.planner !== undefined) selectedPlanner.value = patch.planner;
    if (patch.effort !== undefined) selectedEffort.value = patch.effort;
    if (patch.serviceTier !== undefined) selectedServiceTier.value = patch.serviceTier;
    if (sourceId.value && conversationId.value) {
      saveConversationModelPref(sourceId.value, conversationId.value, {
        modelId: selectedModelId.value,
        planner: selectedPlanner.value,
        effort: selectedEffort.value,
        serviceTier: selectedServiceTier.value,
      });
    }
  }

  function syncConversationModelState(forceResetTouched = false) {
    if (forceResetTouched) userTouchedConvModel = false;
    const source = sourceId.value;
    const convId = conversationId.value;
    if (!isLocalAssistant.value || !source || !convId) {
      selectedModelId.value = "";
      selectedPlanner.value = "";
      selectedEffort.value = "";
      selectedServiceTier.value = "";
      return;
    }
    void ensureSourceCatalog(source);
    const saved = getConversationModelPref(source, convId);
    if (saved) {
      selectedModelId.value = saved.modelId;
      selectedPlanner.value = saved.planner;
      selectedEffort.value = saved.effort;
      selectedServiceTier.value = saved.serviceTier;
      return;
    }
    if (userTouchedConvModel) return;
    const catalog = entryFor(source).catalog;
    const convEndedAt = detail.value?.endedAt || detail.value?.updatedAt || "";
    const recentMail = (sources.state.mailboxView?.items ?? [])
      .filter(
        (item) =>
          item.targetSource === source &&
          item.targetConversationId?.toLowerCase() === convId.toLowerCase() &&
          Boolean(item.targetModel || item.targetEffort || item.targetServiceTier) &&
          (isPendingMail(item) ||
            Boolean(item.deliveredAt && (!convEndedAt || item.deliveredAt > convEndedAt))),
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    const inferred = inferSelectionFromConversation(detail.value, catalog, recentMail);
    selectedModelId.value = inferred.modelId;
    selectedPlanner.value = inferred.planner;
    selectedEffort.value = inferred.effort;
    selectedServiceTier.value = inferred.serviceTier;
  }

  watch([sourceId, conversationId], () => {
    composerExcerpts.value = [];
    syncConversationModelState(true);
  }, { immediate: true });

  watch(
    [
      () => detail.value?.id,
      () => detail.value?.model,
      () => detail.value?.reasoningEffort,
      () => detail.value?.serviceTier,
      () => (sourceId.value ? entryFor(sourceId.value).catalog : null),
    ],
    () => {
      syncConversationModelState(false);
    },
  );

  watch([isLocalAssistant, sourceId, conversationId], ([enabled, source, id], _, cleanup) => {
    if (!enabled || !source || !id) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let mailboxPollTick = 0;
    cleanup(() => { controller.abort(); clearTimeout(timer); });
    async function poll() {
      const previous = detail.value;
      let nextDelay = 2500;
      try {
        if (!previous) { nextDelay = 600; return; }
        if (document.hidden) return;
        const shouldSyncMailbox =
          tailPendingItems.value.length > 0 ||
          isCurrentStandby.value ||
          mailboxPollTick % 3 === 0;
        mailboxPollTick += 1;
        if (shouldSyncMailbox && !composerOpen.value) void sources.loadMailbox();
        const change = await fetchLiveUpdate(source, id, previous.liveCursor ?? "", controller.signal);
        if (controller.signal.aborted || detail.value !== previous) return;
        liveStandbyWaiting.value = Boolean(change.standbyWaiting);
        if (!change.patch && previous.activityState === change.activityState && previous.lastActivityAt === change.lastActivityAt) return;
        const atTail = hiddenLaterCount.value === 0;
        const follow = atTail && isScrolledNearTail(96);
        detail.value = sources.applyLiveUpdate(previous, change);
        if (!change.patch) return;
        await onLivePatch(follow, atTail, () => controller.signal.aborted);
      } catch {
        nextDelay = 5000;
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, nextDelay);
      }
    }
    void poll();
  }, { immediate: true });

  onBeforeUnmount(() => {
    if (composerNoticeTimer) clearTimeout(composerNoticeTimer);
    stopComposerPoll();
  });

  return {
    composerOpen, liveStandbyWaiting, splitMenuOpen, openTailMenuId, composerInput, composerRefs,
    composerExcerpts,
    composerBusy, composerError, composerNotice, selectedSendMode, userPickedSendMode, restartConfirm,
    selectedModelId, selectedPlanner, selectedEffort, selectedServiceTier, canSelectModel, updateModelSelection,
    isConversationRunning, queuedStandbyItem, isCurrentStandby, statusLabel, clientConnected, supportsDirectWake, canCliRunNow,
    tailPendingItems, visibleTailPendingItems, hiddenTailPendingCount, sendOptions, activeSendOption,
    stopCurrentStandby, removeComposerRef, connectCurrentClient, confirmRestartAction, submitComposer,
    isTailItemRunning, tailHintFor, copyTailItem, copyTailPullPrompt, runTailItem, resolveTailReview, cancelTailItem,
    probeSummaries, probingTailIds, probeTailPeer, resetTailHops,
  };
}
