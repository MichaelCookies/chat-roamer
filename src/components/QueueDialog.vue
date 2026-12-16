<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { isMailNeedsReview, isPendingMail } from "../../shared/mail-status";
import type { ContextMail, MailReference, StandbySessionInfo } from "../../shared/types";
import { resolveMailboxReview, updateMailbox } from "../lib/api";
import { buildPullPromptText } from "../lib/format";
import { formatMailOriginLabel, resolveMailTargetTitle } from "../lib/mail-display";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import MessagePreviewDialog from "./MessagePreviewDialog.vue";
import PendingMailCard from "./PendingMailCard.vue";
import PluginIcon from "./PluginIcon.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const router = useRouter();
const sources = useSourcesStore();

const tab = ref<"pending" | "history">("pending");
const busy = ref(false);
const runningIds = ref<Set<string>>(new Set());
const errorMsg = ref("");
const noticeMsg = ref("");
const openMenuId = ref<string | null>(null);
const confirmingStandbyKey = ref("");
const previewState = ref<{
  open: boolean;
  title: string;
  subtitle: string;
  instructionText: string;
  references: MailReference[];
}>({
  open: false,
  title: "",
  subtitle: "",
  instructionText: "",
  references: [],
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function clearFeedback() {
  errorMsg.value = "";
  noticeMsg.value = "";
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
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
    }, 5000);
  }
});

watch(
  () => props.open,
  (isOpen) => {
    stopPolling();
    openMenuId.value = null;
    confirmingStandbyKey.value = "";
    if (isOpen) {
      clearFeedback();
      void sources.loadMailbox();
      pollTimer = setInterval(() => {
        if (!document.hidden) void sources.loadMailbox();
      }, 3000);
    } else if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
  },
  { immediate: true },
);

watch(tab, () => {
  openMenuId.value = null;
  confirmingStandbyKey.value = "";
});

function onDocumentClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (openMenuId.value && !target?.closest(".queue-card-menu-wrap")) {
    openMenuId.value = null;
  }
}

onMounted(() => document.addEventListener("click", onDocumentClick));
onBeforeUnmount(() => {
  stopPolling();
  if (noticeTimer) clearTimeout(noticeTimer);
  document.removeEventListener("click", onDocumentClick);
});

const allItems = computed(() => sources.state.mailboxView?.items ?? []);
const standbySessions = computed<StandbySessionInfo[]>(
  () => sources.state.mailboxView?.standbySessions ?? [],
);
const cliStatus = computed(() => sources.state.mailboxView?.cli);

function standbyKey(session: StandbySessionInfo): string {
  return `${session.source}:${session.conversationId || session.cwd || ""}`;
}

async function stopActiveStandby(session: StandbySessionInfo) {
  const key = standbyKey(session);
  if (confirmingStandbyKey.value !== key) {
    confirmingStandbyKey.value = key;
    return;
  }
  confirmingStandbyKey.value = "";
  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await sources.stopStandby({
      targetSource: session.source,
      targetConversationId: session.conversationId,
      targetCwd: session.cwd,
    });
    noticeMsg.value = "已通知助手停止原地待命，不影响其他后台任务。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

function standbyTargetTitle(session: StandbySessionInfo): string {
  if (session.conversationId) {
    const item = sources.getBucket(session.source).items.find(
      (it) => it.id.toLowerCase() === session.conversationId,
    );
    return item?.title || session.conversationId;
  }
  return session.cwd || session.source;
}

function openStandbyConversation(session: StandbySessionInfo) {
  if (!session.conversationId) return;
  emit("close");
  void router.push(
    `/read/${encodeURIComponent(session.source)}/${encodeURIComponent(session.conversationId)}`,
  );
}

const pendingItems = computed(() =>
  allItems.value.filter((m) => isPendingMail(m)),
);
const activeCount = computed(
  () => standbySessions.value.length + pendingItems.value.length,
);
const historyItems = computed(() =>
  allItems.value.filter((m) => m.status === "delivered" || m.status === "cancelled"),
);

function sourceLabel(item: ContextMail): string {
  return formatMailOriginLabel(item, sources.state.plugins);
}

function preloadQueueSourceTitles() {
  if (!props.open) return;
  const needed = new Set<string>();
  for (const s of standbySessions.value) {
    if (s.conversationId) needed.add(s.source);
  }
  for (const item of allItems.value) {
    if (
      item.targetConversationId &&
      (!item.targetTitle || item.targetTitle.toLowerCase() === item.targetConversationId.toLowerCase())
    ) {
      needed.add(item.targetSource);
    }
  }
  for (const sourceId of needed) {
    if (!sources.enabledPlugins.value.some((p) => p.id === sourceId)) continue;
    const bucket = sources.getBucket(sourceId);
    if (bucket.items.length === 0 && !bucket.loadingList) {
      void sources.loadList(sourceId);
    }
  }
}

watch(
  [() => props.open, allItems, standbySessions],
  ([isOpen]) => {
    if (isOpen) preloadQueueSourceTitles();
  },
  { immediate: true },
);

function isItemRunning(item: ContextMail): boolean {
  return item.status === "running" || runningIds.value.has(item.id);
}

function itemHintText(item: ContextMail): string {
  if (isItemRunning(item)) {
    return "已唤醒本地助手在后台续跑，正文将自动同步";
  }
  if (isMailNeedsReview(item)) {
    return (
      item.interruptedReason ||
      "上次运行被中断，请先核对原会话后再决定是否手动重试或标记已处理"
    );
  }
  if (item.status === "queued" && item.lastError) {
    return `上次运行失败：${item.lastError}`;
  }
  if (item.status === "queued" && !canRunNow(item)) {
    const cannotWake = sources.getCannotWakeHint(item.targetSource, item.targetClientChannel);
    if (cannotWake) return cannotWake;
    return "未检测到本地运行入口，切回原会话发任意消息或复制拉取指令即可自动带入";
  }
  return "";
}

async function copyItem(item: ContextMail) {
  openMenuId.value = null;
  clearFeedback();
  try {
    await writeClipboard(item.content);
    noticeMsg.value = "已复制指令文本。";
  } catch {
    errorMsg.value = "无法访问剪贴板，请打开详情手动复制。";
  }
}

async function copyPullPrompt(item: ContextMail) {
  openMenuId.value = null;
  clearFeedback();
  try {
    await writeClipboard(buildPullPromptText(item));
    noticeMsg.value = "已复制拉取指令，粘贴到原窗口即可拉取执行。";
  } catch {
    errorMsg.value = "无法访问剪贴板，请打开详情手动复制。";
  }
}

function canRunNow(item: ContextMail): boolean {
  if ((item.status !== "queued" && !isMailNeedsReview(item)) || !item.targetConversationId) {
    return false;
  }
  return (
    sources.canPluginWakeChannel(item.targetSource, item.targetClientChannel) &&
    Boolean(cliStatus.value?.[item.targetSource])
  );
}

function openPreview(item: ContextMail, refs = item.references ?? [], text = item.content) {
  openMenuId.value = null;
  previewState.value = {
    open: true,
    title: refs.length && !text ? "参考对话内容预览" : "跨助手发送详情",
    subtitle: `${sourceLabel(item)} → ${resolveMailTargetTitle(item, (sourceId) => sources.getBucket(sourceId).items)}`,
    instructionText: text,
    references: refs,
  };
}

function jumpToConversation(item: ContextMail) {
  openMenuId.value = null;
  if (!item.targetConversationId) return;
  emit("close");
  void router.push(`/read/${encodeURIComponent(item.targetSource)}/${encodeURIComponent(item.targetConversationId)}`);
}

async function runItem(item: ContextMail, retryReview = false) {
  openMenuId.value = null;
  busy.value = true;
  runningIds.value = new Set([...runningIds.value, item.id]);
  clearFeedback();
  try {
    await updateMailbox("resume", {
      id: item.id,
      confirmed: true,
      ...(retryReview ? { retryReview: true } : {}),
    });
    noticeMsg.value = "已转入后台运行，状态将自动同步。";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/已在后台运行中|已发送完成/.test(msg)) {
      noticeMsg.value = msg;
    } else {
      errorMsg.value = msg;
    }
  } finally {
    const next = new Set(runningIds.value);
    next.delete(item.id);
    runningIds.value = next;
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function resolveItemReview(item: ContextMail, action: "done" | "cancel") {
  openMenuId.value = null;
  busy.value = true;
  clearFeedback();
  try {
    await resolveMailboxReview({ id: item.id, action });
    noticeMsg.value =
      action === "done"
        ? "已标记为已处理并归入历史记录。"
        : "已放弃该中断任务。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    await sources.loadMailbox();
  }
}

async function cancelItem(item: ContextMail) {
  openMenuId.value = null;
  busy.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await updateMailbox("cancel", { id: item.id });
    noticeMsg.value = "已取消该待发送任务。";
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
    await sources.loadMailbox();
  }
}
</script>

<template>
  <AppDialog :open="open" title="全局协作与任务队列" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <div
        style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap"
      >
        <div class="md3e-connected-group" role="tablist" aria-label="队列视图切换">
          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'pending'"
            class="md3e-connected-item md3e-connected-item--sm md3e-tabular"
            :class="{ 'is-active': tab === 'pending' }"
            @click="tab = 'pending'"
          >
            进行中 ({{ activeCount }})
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="tab === 'history'"
            class="md3e-connected-item md3e-connected-item--sm md3e-tabular"
            :class="{ 'is-active': tab === 'history' }"
            @click="tab = 'history'"
          >
            历史记录 ({{ historyItems.length }})
          </button>
        </div>
      </div>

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
          @click="clearFeedback"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <Transition name="md3e-tab-panel" mode="out-in">
        <div
          v-if="tab === 'pending'"
          key="pending"
          :style="activeCount > 0 ? 'display: grid; gap: 12px; align-content: start; min-height: 244px' : 'display: grid; gap: 12px'"
        >
          <div
            v-if="activeCount === 0"
            style="padding: 28px 16px; text-align: center; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            当前没有进行中的待命监听或跨助手任务
          </div>

          <section v-if="standbySessions.length > 0" style="display: grid; gap: 8px">
            <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap">
              <strong class="md3e-tabular" style="font-size: 13px; color: var(--m3-on-surface)">
                待命中的会话 ({{ standbySessions.length }})
              </strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                仅结束原地待命监听，不影响已发出的后台任务
              </span>
            </div>
            <div
              v-for="session in standbySessions"
              :key="standbyKey(session)"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap"
            >
              <div style="display: flex; align-items: center; gap: 8px; min-width: 0; font-size: 13px; flex-wrap: wrap">
                <PluginIcon :plugin-id="session.source" :size="15" />
                <strong style="max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                  {{ standbyTargetTitle(session) }}
                </strong>
                <span class="reader-meta-divider" />
                <span style="color: var(--m3-primary); font-weight: 600">待命接收中</span>
              </div>
              <div style="display: inline-flex; align-items: center; gap: 8px">
                <button
                  v-if="session.conversationId"
                  type="button"
                  class="reader-text-trigger"
                  @click="openStandbyConversation(session)"
                >
                  前往对话
                </button>
                <template v-if="confirmingStandbyKey === standbyKey(session)">
                  <button
                    type="button"
                    class="reader-text-trigger"
                    style="color: var(--m3-error); font-weight: 600"
                    :disabled="busy"
                    @click="stopActiveStandby(session)"
                  >
                    确认结束
                  </button>
                  <button
                    type="button"
                    class="reader-text-trigger"
                    :disabled="busy"
                    @click="confirmingStandbyKey = ''"
                  >
                    取消
                  </button>
                </template>
                <button
                  v-else
                  type="button"
                  class="reader-text-trigger"
                  style="color: var(--m3-error)"
                  :disabled="busy"
                  @click="stopActiveStandby(session)"
                >
                  结束待命
                </button>
              </div>
            </div>
          </section>

          <section v-if="pendingItems.length > 0" style="display: grid; gap: 8px">
            <div
              v-if="standbySessions.length > 0"
              style="display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap"
            >
              <strong class="md3e-tabular" style="font-size: 13px; color: var(--m3-on-surface)">
                待发送与运行中任务 ({{ pendingItems.length }})
              </strong>
            </div>
            <PendingMailCard
              v-for="item in pendingItems"
              :key="item.id"
              :item="item"
              scope="global"
              :running="isItemRunning(item)"
              :can-run-now="canRunNow(item)"
              :busy="busy"
              :menu-open="openMenuId === item.id"
              :hint-text="itemHintText(item)"
              menu-wrap-class="queue-card-menu-wrap"
              @toggle-menu="openMenuId = openMenuId === item.id ? null : item.id"
              @preview="openPreview(item)"
              @preview-ref="(refItem) => openPreview(item, [refItem], '')"
              @run="runItem(item)"
              @retry-review="runItem(item, true)"
              @resolve-review="(action) => resolveItemReview(item, action)"
              @cancel="cancelItem(item)"
              @copy="copyItem(item)"
              @copy-pull="copyPullPrompt(item)"
              @jump="jumpToConversation(item)"
            />
          </section>
        </div>

        <div
          v-else
          key="history"
          :style="historyItems.length > 0 ? 'display: grid; gap: 12px; align-content: start; min-height: 244px' : 'display: grid; gap: 12px'"
        >
          <div
            v-if="historyItems.length === 0"
            style="padding: 28px 16px; text-align: center; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            暂无历史发送记录
          </div>
          <PendingMailCard
            v-for="item in historyItems"
            :key="item.id"
            :item="item"
            scope="global"
            :running="isItemRunning(item)"
            :can-run-now="false"
            :busy="busy"
            :menu-open="openMenuId === item.id"
            :hint-text="itemHintText(item)"
            menu-wrap-class="queue-card-menu-wrap"
            @toggle-menu="openMenuId = openMenuId === item.id ? null : item.id"
            @preview="openPreview(item)"
            @preview-ref="(refItem) => openPreview(item, [refItem], '')"
            @copy="copyItem(item)"
            @jump="jumpToConversation(item)"
          />
        </div>
      </Transition>
    </div>

    <MessagePreviewDialog
      :open="previewState.open"
      :title="previewState.title"
      :subtitle="previewState.subtitle"
      :instruction-text="previewState.instructionText"
      :references="previewState.references"
      @close="previewState.open = false"
    />
  </AppDialog>
</template>
