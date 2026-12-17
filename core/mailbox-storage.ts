import path from "node:path";
import { isMailNeedsReview } from "../shared/mail-status";
import type { ContextMail } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";

type FileData = {
  version: 1;
  items: ContextMail[];
};

export interface MutableMailboxState {
  items: ContextMail[];
}

/** 进程内串行事务、过期清理与原子持久化存储。 */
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
        const itemsSame =
          state.items.length === current.items.length &&
          state.items.every((m, i) => current.items[i] === m);
        if (itemsSame) return current;
        return { version: 1, items: state.items };
      });
      return result;
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
