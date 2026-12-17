import fs from "node:fs/promises";
import path from "node:path";
import { isMailNeedsReview } from "../shared/mail-status";
import type { ContextMail, Harness } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { acquireMailboxLock } from "./mailbox-lock";

interface PersistedStandbyLease {
  id: string;
  ownerId: string;
  ownerPid: number;
  source: Harness;
  conversationId?: string;
  cwd?: string;
  state: "waiting" | "grace";
  startedAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface PersistedStopMark {
  key: string;
  source: Harness;
  conversationId?: string;
  cwd?: string;
  untilMs: number;
}

type FileData = {
  version: 1;
  items: ContextMail[];
  standbyLeases?: PersistedStandbyLease[];
  stoppedTargets?: PersistedStopMark[];
};

export interface MutableMailboxState {
  items: ContextMail[];
  standbyLeases: PersistedStandbyLease[];
  stoppedTargets: PersistedStopMark[];
}

/** 多进程共享的信箱文件、过期清理和加锁事务。 */
export class MailboxStorage {
  protected readonly store: AtomicJsonStore<FileData>;
  protected queue = Promise.resolve();

  constructor(dir: string) {
    this.store = new AtomicJsonStore<FileData>({
      filePath: path.join(dir, "mailbox.json"), strict: true,
      createDefault: () => ({ version: 1, items: [] }),
      parse(raw) {
        const data = raw as FileData;
        if (data?.version !== 1 || !Array.isArray(data.items) || data.items.some(
          (m) => !m?.id || typeof m.content !== "string" || !Number.isFinite(Date.parse(m.expiresAt)),
        )) throw new Error("信箱格式无效，已停止写入");
        return data;
      },
    });
  }

  // Web 和桌面进程可以共享同一 dataDir。锁内重新读盘，写完再返回认领结果。
  protected transaction<T>(change: (state: MutableMailboxState) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const lock = this.store.path + ".lock";
      await fs.mkdir(path.dirname(lock), { recursive: true });
      const lease = await acquireMailboxLock(lock);
      try {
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
          const rawLeases = current.standbyLeases ?? [];
          const standbyLeases = rawLeases.filter((s) => Date.parse(s.expiresAt) > now);
          const rawStops = current.stoppedTargets ?? [];
          const stoppedTargets = rawStops.filter((s) => s.untilMs > now);
          const state: MutableMailboxState = {
            items,
            standbyLeases,
            stoppedTargets,
          };
          result = change(state);
          const itemsSame =
            state.items.length === current.items.length &&
            state.items.every((m, i) => current.items[i] === m);
          const leasesSame =
            state.standbyLeases.length === rawLeases.length &&
            state.standbyLeases.every((s, i) => rawLeases[i] === s);
          const stopsSame =
            state.stoppedTargets.length === rawStops.length &&
            state.stoppedTargets.every((s, i) => rawStops[i] === s);
          if (itemsSame && leasesSame && stopsSame) {
            return current;
          }
          return {
            version: 1,
            items: state.items,
            ...(state.standbyLeases.length > 0 ? { standbyLeases: state.standbyLeases } : {}),
            ...(state.stoppedTargets.length > 0 ? { stoppedTargets: state.stoppedTargets } : {}),
          };
        }, lease.verify);
        return result;
      } finally {
        await lease.release();
      }
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
