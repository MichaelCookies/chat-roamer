import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isMailNeedsReview } from "../shared/mail-status";
import type { ContextMail } from "../shared/types";
import { MailboxStorage, type MutableMailboxState } from "./mailbox-storage";

export const DAY = 86_400_000;
const LEASE_MS = 120_000;
const LEASE_RENEW_MS = 30_000;
const MAX_OVERDUE_LEASE_MS = 3 * LEASE_MS;

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException | undefined)?.code !== "ESRCH";
  }
}

export function isRunRecordStillActive(
  m: ContextMail,
  now: number,
): boolean {
  if (m.status !== "running") return false;
  const pidAlive = typeof m.ownerPid === "number" && isPidAlive(m.ownerPid);
  if (typeof m.ownerPid === "number" && !pidAlive) return false;
  const leaseEnd =
    typeof m.leaseExpiresAt === "string" ? Date.parse(m.leaseExpiresAt) : NaN;
  if (!Number.isFinite(leaseEnd) || now - leaseEnd > MAX_OVERDUE_LEASE_MS) return false;
  return leaseEnd > now || pidAlive;
}

export class ExecutionInterrupted extends Error {}

/** CLI 任务互斥、租约续期、异常结算和跨进程恢复。 */
export abstract class MailboxRuns extends MailboxStorage {
  protected readonly ownerId = randomUUID();
  protected abstract notifyChanged(): void;
  protected abstract buildMailItem(state: MutableMailboxState, input: Record<string, unknown>, origin: ContextMail["origin"]): ContextMail;

  private assertNoActiveSibling(items: ContextMail[], current: ContextMail, now: number) {
    for (const other of items) {
      if (other.id === current.id || other.targetSource !== current.targetSource ||
          other.targetConversationId !== current.targetConversationId) continue;
      if (isMailNeedsReview(other) || (other.status === "running" && !isRunRecordStillActive(other, now))) {
        throw new Error("该会话存在上次运行被中断的任务，请先核对处理后再启动新运行");
      }
      if (other.status === "running") throw new Error("该会话当前已有任务正在后台运行，请等待完成");
    }
  }

  private acquireRun(id: string, options?: { allowReviewRetry?: boolean }) {
    return this.transaction(({ items }) => {
      const i = items.findIndex((m) => m.id === id);
      if (i < 0) throw new Error("该任务不存在或已过期");
      const current = items[i];
      const needsReview = isMailNeedsReview(current);
      if (needsReview && !options?.allowReviewRetry) {
        throw new Error("该任务上次运行被中断，请先核对原会话后再点击重试");
      }
      if (current.status !== "queued" && !(needsReview && options?.allowReviewRetry)) {
        if (current.status === "running") throw new Error("该任务已在后台运行中，无需重复操作");
        if (current.status === "delivered") throw new Error("该任务已发送完成");
        if (current.status === "cancelled") throw new Error("该任务已取消");
        throw new Error("任务状态已更新，请刷新查看");
      }
      if (!current.targetConversationId) throw new Error("CLI 续跑需要精确会话 ID");
      const now = Date.now();
      this.assertNoActiveSibling(items, current, now);
      const {
        interruptedAt: _ia,
        interruptedReason: _ir,
        lastError: _le,
        ...rest
      } = current;
      const attemptId = randomUUID();
      return (items[i] = {
        ...rest,
        status: "running",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + LEASE_MS).toISOString(),
      });
    });
  }

  private renewLease(id: string, attemptId: string) {
    return this.transaction(({ items }) => {
      const i = items.findIndex(
        (m) => m.id === id && m.status === "running" && m.attemptId === attemptId,
      );
      if (i < 0) return false;
      items[i] = {
        ...items[i],
        leaseExpiresAt: new Date(Date.now() + LEASE_MS).toISOString(),
      };
      return true;
    });
  }

  private finishRun(
    id: string,
    attemptId: string,
    to: "delivered" | "queued" | "needs_review",
    extra?: { lastError?: string; interruptedReason?: string },
  ) {
    return this.transaction(({ items }) => {
      const i = items.findIndex((m) => m.id === id);
      if (i < 0) return null;
      const current = items[i];
      if (current.status !== "running" || current.attemptId !== attemptId) return null;
      const {
        ownerId: _o,
        ownerPid: _p,
        attemptId: _a,
        leaseExpiresAt: _l,
        lastError: _le,
        ...rest
      } = current;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const prevExp = Date.parse(rest.expiresAt);
      const settledExpiresAt = new Date(
        Math.max(Number.isFinite(prevExp) ? prevExp : 0, nowMs + DAY),
      ).toISOString();
      return (items[i] = {
        ...rest,
        expiresAt: settledExpiresAt,
        status: to,
        ...(to === "delivered"
          ? {
              deliveredAt: nowIso,
              completedAt: nowIso,
              deliveredBy: "cli" as const,
            }
          : {}),
        ...(to === "queued" && extra?.lastError
          ? { lastError: extra.lastError.slice(0, 600) }
          : {}),
        ...(to === "needs_review"
          ? {
              interruptedAt: nowIso,
              interruptedReason:
                extra?.interruptedReason ||
                "上次运行被中断，请先核对原会话后再决定是否重新运行",
            }
          : {}),
      });
    });
  }

  private async finishRunWithRetry(
    id: string,
    attemptId: string,
    to: "delivered" | "queued" | "needs_review",
    extra?: { lastError?: string; interruptedReason?: string },
  ) {
    const delays = [25, 60, 140, 280, 500];
    let lastErr: unknown;
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        const res = await this.finishRun(id, attemptId, to, extra);
        this.notifyChanged();
        return res;
      } catch (err) {
        lastErr = err;
        if (attempt < delays.length) {
          await wait(delays[attempt]);
        }
      }
    }
    throw lastErr;
  }

  private readonly executions = new Set<Promise<unknown>>();

  async drainExecutions() {
    await this.queue;
    await Promise.allSettled([...this.executions]);
  }

  private spawnManagedExecution(mail: ContextMail, execute: (item: ContextMail) => Promise<void>) {
    const task = this.executeAndSettle(mail, execute);
    this.executions.add(task);
    void task.finally(() => this.executions.delete(task)).catch(() => undefined);
  }

  private async executeAndSettle(mail: ContextMail, execute: (item: ContextMail) => Promise<void>) {
    const { id } = mail;
    const attemptId = mail.attemptId!;
    const renewTimer = setInterval(() => {
      void this.renewLease(id, attemptId).catch(() => undefined);
    }, LEASE_RENEW_MS);
    renewTimer.unref?.();
    let outcome: "delivered" | "queued" | "needs_review" = "delivered";
    let failure: unknown;
    try {
      await execute(mail);
    } catch (error) {
      outcome = error instanceof ExecutionInterrupted ? "needs_review" : "queued";
      failure = error;
    } finally {
      clearInterval(renewTimer);
    }
    const message = failure instanceof Error ? failure.message : String(failure);
    let settled;
    try {
      settled = await this.finishRunWithRetry(id, attemptId, outcome, {
        lastError: message, interruptedReason: message,
      });
    } catch (error) {
      // 不重复启动已经执行过的命令。若磁盘持续不可用，过期租约由 list/启动恢复。
      await this.finishRun(id, attemptId, "needs_review", {
        interruptedReason: "运行结果保存失败，请核对原会话后再决定是否重试",
      }).catch(() => undefined);
      throw error;
    }
    if (outcome !== "delivered") throw failure;
    return settled ?? mail;
  }

  async resume(
    id: string,
    execute: (item: ContextMail) => Promise<void>,
    options?: { allowReviewRetry?: boolean },
  ) {
    const mail = await this.acquireRun(id, options);
    const task = this.executeAndSettle(mail, execute);
    this.executions.add(task);
    try { return await task; }
    finally { this.executions.delete(task); }
  }

  /**
   * 将指定排队任务标记为运行中并在后台执行，不阻塞调用方等待整轮回复完成。
   */
  async startResume(
    id: string,
    execute: (item: ContextMail) => Promise<void>,
    options?: { allowReviewRetry?: boolean },
  ) {
    const mail = await this.acquireRun(id, options);
    this.spawnManagedExecution(mail, execute);
    return mail;
  }

  /**
   * 单事务原子入队并立即建立后台运行租约，消除「先入队再发起第二次运行请求」之间的竞争窗口。
   */
  async enqueueAndStartRun(
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
    execute: (item: ContextMail) => Promise<void>,
  ): Promise<ContextMail> {
    const mail = await this.transaction((state) => {
      const created = this.buildMailItem(state, input, origin);
      if (!created.targetConversationId) {
        throw new Error("CLI 续跑需要精确会话 ID");
      }
      const now = Date.now();
      this.assertNoActiveSibling(state.items, created, now);
      const idx = state.items.findIndex((m) => m.id === created.id);
      const attemptId = randomUUID();
      const running: ContextMail = {
        ...created,
        status: "running",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + LEASE_MS).toISOString(),
      };
      state.items[idx] = running;
      return running;
    });
    this.spawnManagedExecution(mail, execute);
    return mail;
  }

  private bindCreatedConversationId(id: string, attemptId: string, conversationId: string) {
    return this.transaction(({ items }) => {
      const idx = items.findIndex((m) => m.id === id && m.attemptId === attemptId);
      if (idx < 0) return null;
      items[idx] = {
        ...items[idx],
        targetConversationId: conversationId,
      };
      return items[idx];
    });
  }

  /**
   * 原子入队新建会话任务并立即建立运行租约；等待首个会话 ID 写入后（或达到窗口期）返回给前端跳转。
   */
  async enqueueAndStartCreate(
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
    execute: (item: ContextMail, onConversationId: (id: string) => void) => Promise<void>,
    waitForIdMs = 2200,
  ): Promise<{ item: ContextMail; conversationId?: string }> {
    const mail = await this.transaction((state) => {
      const created = this.buildMailItem(
        state,
        {
          ...input,
          targetConversationId: undefined,
          deliveryMode: "wake_on_stop",
          isNewConversation: true,
        },
        origin,
      );
      if (!created.targetCwd) {
        throw new Error("新建对话需要指定目标工作区目录");
      }
      const idx = state.items.findIndex((m) => m.id === created.id);
      const now = Date.now();
      const attemptId = randomUUID();
      const running: ContextMail = {
        ...created,
        status: "running",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + LEASE_MS).toISOString(),
      };
      state.items[idx] = running;
      return running;
    });

    let detectedId: string | undefined;
    let resolveDetected!: (id?: string) => void;
    let rejectEarly!: (err: unknown) => void;
    const idPromise = new Promise<string | undefined>((resolve, reject) => {
      resolveDetected = resolve;
      rejectEarly = reject;
    });

    const onId = (conversationId: string) => {
      if (!conversationId || detectedId) return;
      detectedId = conversationId;
      void this.bindCreatedConversationId(mail.id, mail.attemptId!, conversationId)
        .then(() => {
          this.notifyChanged();
          resolveDetected(conversationId);
        })
        .catch(() => resolveDetected(conversationId));
    };

    const task = this.executeAndSettle(mail, (item) => execute(item, onId));
    this.executions.add(task);
    void task
      .then(() => {
        if (!detectedId) resolveDetected(undefined);
      })
      .catch((err) => {
        if (!detectedId) rejectEarly(err);
      })
      .finally(() => {
        this.executions.delete(task);
      });

    const conversationId = await Promise.race([
      idPromise,
      wait(Math.max(100, waitForIdMs)).then(() => detectedId),
    ]);
    return {
      item: conversationId ? { ...mail, targetConversationId: conversationId } : mail,
      ...(conversationId ? { conversationId } : {}),
    };
  }

  /**
   * 进程重启或更新后将已确认退出或租约严重超期的遗留 running 任务转入 needs_review（待核对），并兼容迁移旧版带 interruptedAt 的 queued 条目。
   */
  recoverStaleRunning(options?: { now?: number }) {
    const now = options?.now ?? Date.now();
    return this.transaction(({ items }) => {
      let recovered = 0;
      for (let i = 0; i < items.length; i++) {
        const current = items[i];
        if (current.status === "queued" && current.interruptedAt) {
          items[i] = {
            ...current,
            status: "needs_review",
            interruptedReason:
              current.interruptedReason ||
              "上次运行被中断，请先核对原会话后再决定是否重新运行",
          };
          recovered++;
          continue;
        }
        if (current.status !== "running") continue;
        if (isRunRecordStillActive(current, now)) {
          continue;
        }
        const {
          ownerId: _o,
          ownerPid: _p,
          attemptId: _a,
          leaseExpiresAt: _l,
          ...rest
        } = current;
        items[i] = {
          ...rest,
          status: "needs_review",
          interruptedAt: new Date(now).toISOString(),
          interruptedReason: "上次运行被中断，请先核对原会话后再决定是否重新运行",
        };
        recovered++;
      }
      return recovered;
    });
  }
}
