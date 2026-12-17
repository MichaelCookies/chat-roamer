import { ref } from "vue";
import { isMailNeedsReview } from "../../shared/mail-status";
import type { SavedModelSelection } from "../../shared/model-selection";
import { useSourcesStore } from "../stores/sources";
import { saveConversationModelPref } from "./useModelCatalog";

export type ToastTone = "info" | "success" | "error";

export interface AppToastItem {
  id: string;
  key?: string;
  tone: ToastTone;
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
}

export interface PushToastOptions {
  key?: string;
  tone?: ToastTone;
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs?: number;
}

export interface TrackPendingCreationOptions {
  mailId: string;
  sourceId: string;
  sourceTitle: string;
  modelPref: Omit<SavedModelSelection, "updatedAt">;
  onOpenConversation: (sourceId: string, conversationId: string) => void;
  onOpenQueue: () => void;
}

const MAX_TOASTS = 2;
const toasts = ref<AppToastItem[]>([]);
const dismissTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pendingCreations = new Map<string, ReturnType<typeof setInterval>>();
let nextToastSeq = 1;

function clearDismissTimer(id: string) {
  const timer = dismissTimers.get(id);
  if (timer) {
    clearTimeout(timer);
    dismissTimers.delete(id);
  }
}

export function dismissToast(id: string): void {
  clearDismissTimer(id);
  toasts.value = toasts.value.filter((t) => t.id !== id);
}

export function pushToast(options: PushToastOptions): string {
  const tone: ToastTone = options.tone ?? "info";
  const durationMs = options.durationMs ?? (tone === "error" ? 0 : 8000);
  if (options.key) {
    const existing = toasts.value.find((t) => t.key === options.key);
    if (existing) dismissToast(existing.id);
  }
  while (toasts.value.length >= MAX_TOASTS) {
    const oldest = toasts.value[0];
    if (!oldest) break;
    dismissToast(oldest.id);
  }
  const id = `toast-${nextToastSeq++}`;
  const item: AppToastItem = {
    id,
    key: options.key,
    tone,
    title: options.title,
    detail: options.detail,
    actionLabel: options.actionLabel,
    onAction: options.onAction,
    durationMs,
  };
  toasts.value = [...toasts.value, item];
  if (durationMs > 0) {
    const timer = setTimeout(() => {
      dismissToast(id);
    }, durationMs);
    dismissTimers.set(id, timer);
  }
  return id;
}

export function stopTrackingCreation(mailId: string): void {
  const timer = pendingCreations.get(mailId);
  if (timer) {
    clearInterval(timer);
    pendingCreations.delete(mailId);
  }
}

export function trackPendingCreation(opts: TrackPendingCreationOptions): void {
  stopTrackingCreation(opts.mailId);
  const sources = useSourcesStore();
  let polls = 0;
  let busy = false;

  const checkMailbox = async () => {
    if (busy) return;
    busy = true;
    polls += 1;
    try {
      await sources.loadMailbox();
      const item = sources.state.mailboxView?.items.find((m) => m.id === opts.mailId);
      if (!item) {
        if (polls >= 6) stopTrackingCreation(opts.mailId);
        return;
      }
      if (item.targetConversationId) {
        const convId = item.targetConversationId;
        saveConversationModelPref(opts.sourceId, convId, opts.modelPref);
        stopTrackingCreation(opts.mailId);
        if (isMailNeedsReview(item)) {
          pushToast({
            key: `create:${opts.mailId}`,
            tone: "error",
            title: `新建对话未完成（${opts.sourceTitle}）`,
            detail: item.interruptedReason || item.lastError || "会话已生成但首轮执行中断，请核对处理",
            actionLabel: "打开核对",
            onAction: () => opts.onOpenConversation(opts.sourceId, convId),
            durationMs: 0,
          });
        } else {
          pushToast({
            key: `create:${opts.mailId}`,
            tone: "success",
            title: `新对话已创建（${opts.sourceTitle}）`,
            detail: "已建立新会话，点击即可打开查看",
            actionLabel: "打开对话",
            onAction: () => opts.onOpenConversation(opts.sourceId, convId),
            durationMs: 14000,
          });
        }
        return;
      }
      if (isMailNeedsReview(item)) {
        stopTrackingCreation(opts.mailId);
        pushToast({
          key: `create:${opts.mailId}`,
          tone: "error",
          title: `新建对话失败（${opts.sourceTitle}）`,
          detail: item.interruptedReason || item.lastError || "新建对话未完成，请核对后处理",
          actionLabel: "查看任务",
          onAction: opts.onOpenQueue,
          durationMs: 0,
        });
        return;
      }
      if (item.status === "cancelled" || item.status === "delivered") {
        stopTrackingCreation(opts.mailId);
        return;
      }
      if (polls >= 45) {
        stopTrackingCreation(opts.mailId);
        pushToast({
          key: `create:${opts.mailId}`,
          tone: "info",
          title: `后台仍在初始化（${opts.sourceTitle}）`,
          detail: "可在右上角任务队列查看最新进度",
          actionLabel: "查看任务",
          onAction: opts.onOpenQueue,
          durationMs: 10000,
        });
      }
    } catch {
      if (polls >= 45) stopTrackingCreation(opts.mailId);
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => {
    if (typeof document !== "undefined" && document.hidden) return;
    void checkMailbox();
  }, 1500);
  pendingCreations.set(opts.mailId, timer);
}

export function useAppToasts() {
  return {
    toasts,
    pushToast,
    dismissToast,
    trackPendingCreation,
    stopTrackingCreation,
  };
}
