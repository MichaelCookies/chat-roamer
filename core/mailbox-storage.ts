import path from "node:path";
import { isMailNeedsReview } from "../shared/mail-status";
import type { StoredCollabTask } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";

type FileData = {
  version: 1;
  items: StoredCollabTask[];
};

export interface MutableMailboxState {
  items: StoredCollabTask[];
}

export const HISTORY_RETENTION_MS = 30 * 24 * 3600_000;
export const HISTORY_MAX_ITEMS = 100;

function isTerminalHistoryTask(item: Pick<StoredCollabTask, "status">): boolean {
  return item.status === "delivered" || item.status === "cancelled";
}

function resolveTerminalSettledMs(item: StoredCollabTask): number {
  const raw = item.completedAt || item.deliveredAt || item.createdAt;
  return typeof raw === "string" ? Date.parse(raw) : NaN;
}

/**
 * 协作任务定量/定龄保留策略（C4）：
 * - 进行中、待复核、达到联动上限待确认的任务永不被 TTL 淘汰；
 * - 未认领的 queued 消息（含瞬态待命/结对握手控制消息）仍按其 expiresAt 自动过期；
 * - 已完成/已取消终态历史不再按 24h expiresAt 蒸发，统一保留最近 30 天内最新 100 条。
 */
export function pruneMailboxItems(items: StoredCollabTask[], now: number): StoredCollabTask[] {
  const terminalCandidates: Array<{ id: string; settledMs: number; index: number }> = [];
  for (let i = 0; i < items.length; i++) {
    const m = items[i];
    if (!isTerminalHistoryTask(m)) continue;
    const settledMs = resolveTerminalSettledMs(m);
    if (!Number.isFinite(settledMs) || now - settledMs > HISTORY_RETENTION_MS) continue;
    terminalCandidates.push({ id: m.id, settledMs, index: i });
  }
  terminalCandidates.sort((a, b) => b.settledMs - a.settledMs || b.index - a.index);
  const keptTerminalIds = new Set(
    terminalCandidates.slice(0, HISTORY_MAX_ITEMS).map((entry) => entry.id),
  );

  return items.filter((m) => {
    if (isTerminalHistoryTask(m)) {
      return keptTerminalIds.has(m.id);
    }
    if (
      m.status === "running" ||
      m.status === "paused_hop_limit" ||
      isMailNeedsReview(m)
    ) {
      return true;
    }
    return Date.parse(m.expiresAt) > now;
  });
}

const STORED_TASK_ALLOWED_KEYS = new Set<string>([
  "id",
  "origin",
  "originLabel",
  "targetSource",
  "targetConversationId",
  "targetCwd",
  "targetTitle",
  "targetClientChannel",
  "collabKind",
  "content",
  "references",
  "deliveryMode",
  "chainId",
  "hopCount",
  "maxHops",
  "createdAt",
  "expiresAt",
  "status",
  "executionPhase",
  "replyToSource",
  "replyToConversationId",
  "ownerId",
  "ownerPid",
  "attemptId",
  "settledAttemptId",
  "receiptForTaskId",
  "receiptStatus",
  "leaseExpiresAt",
  "interruptedAt",
  "interruptedReason",
  "timeoutKind",
  "mergedCount",
  "lastError",
  "completedAt",
  "deliveredAt",
  "deliveredBy",
  "nativeQueueId",
  "recipientId",
  "targetModel",
  "targetEffort",
  "targetServiceTier",
  "isNewConversation",
]);

export function sanitizeStoredCollabTask(raw: StoredCollabTask): StoredCollabTask {
  const src = raw as unknown as Record<string, unknown>;
  let hasExtra = false;
  for (const key of Object.keys(src)) {
    if (!STORED_TASK_ALLOWED_KEYS.has(key) || src[key] === undefined) {
      hasExtra = true;
      break;
    }
  }
  if (!hasExtra) return raw;
  const clean: Record<string, unknown> = {};
  for (const key of Object.keys(src)) {
    if (STORED_TASK_ALLOWED_KEYS.has(key) && src[key] !== undefined) {
      clean[key] = src[key];
    }
  }
  return clean as unknown as StoredCollabTask;
}

/** 进程内串行事务、过期清理、旧盘单向脏字段净化与原子持久化存储。 */
export class MailboxStorage {
  protected readonly store: AtomicJsonStore<FileData>;
  protected queue = Promise.resolve();

  constructor(dir: string) {
    this.store = new AtomicJsonStore<FileData>({
      filePath: path.join(dir, "mailbox.json"),
      strict: true,
      createDefault: () => ({ version: 1, items: [] }),
      parse(raw) {
        const data = raw as { version?: unknown; items?: unknown[] };
        if (
          data?.version !== 1 ||
          !Array.isArray(data.items) ||
          data.items.some((entry) => {
            const m = entry as Partial<StoredCollabTask> | null;
            return (
              !m?.id ||
              typeof m.content !== "string" ||
              typeof m.expiresAt !== "string" ||
              !Number.isFinite(Date.parse(m.expiresAt))
            );
          })
        ) {
          throw new Error("信箱格式无效，已停止写入");
        }
        return {
          version: 1,
          items: data.items.map((item) => sanitizeStoredCollabTask(item as StoredCollabTask)),
        };
      },
    });
  }

  protected transaction<T>(change: (state: MutableMailboxState) => T): Promise<T> {
    const run = this.queue.then(async () => {
      let result!: T;
      await this.store.update((current) => {
        const now = Date.now();
        const items = pruneMailboxItems(current.items, now);
        const state: MutableMailboxState = { items };
        result = change(state);
        const sanitizedNext = pruneMailboxItems(state.items, now).map(sanitizeStoredCollabTask);
        const itemsSame =
          sanitizedNext.length === current.items.length &&
          sanitizedNext.every((m, i) => current.items[i] === m);
        if (itemsSame) return current;
        return { version: 1, items: sanitizedNext };
      });
      return result;
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
