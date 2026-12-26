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
  "leaseExpiresAt",
  "interruptedAt",
  "interruptedReason",
  "timeoutKind",
  "mergedCount",
  "lastError",
  "completedAt",
  "deliveredAt",
  "deliveredBy",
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
        // isMailNeedsReview 同时保护旧版 queued 新建记录，迁移回调运行前不能按 TTL 清掉它。
        const items = current.items.filter(
          (m) =>
            m.status === "running" ||
            isMailNeedsReview(m) ||
            Date.parse(m.expiresAt) > now,
        );
        const state: MutableMailboxState = { items };
        result = change(state);
        const sanitizedNext = state.items.map(sanitizeStoredCollabTask);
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
