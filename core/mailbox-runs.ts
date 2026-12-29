import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isMailNeedsReview } from "../shared/mail-status";
import type { ContextMail, MailReference, MailTimeoutKind } from "../shared/types";
import { MailboxStorage, type MutableMailboxState } from "./mailbox-storage";

export const DAY = 86_400_000;
export const RUN_LEASE_MS = 25 * 3600_000;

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
  if (typeof m.ownerPid === "number" && !isPidAlive(m.ownerPid)) return false;
  const leaseEnd =
    typeof m.leaseExpiresAt === "string" ? Date.parse(m.leaseExpiresAt) : NaN;
  return Number.isFinite(leaseEnd) && leaseEnd > now;
}

export class ExecutionInterrupted extends Error {
  readonly timeoutKind?: MailTimeoutKind;

  constructor(message: string, timeoutKind?: MailTimeoutKind) {
    super(message);
    this.name = "ExecutionInterrupted";
    this.timeoutKind = timeoutKind;
  }
}

export interface NativeQueueReceipt {
  kind: "native_queued";
  queueId: string;
}

type ExecuteMail = (item: ContextMail) => Promise<void | NativeQueueReceipt>;

/** CLI 任务互斥、内存活跃态追踪、异常结算和启动崩溃恢复。 */
export abstract class MailboxRuns extends MailboxStorage {
  protected readonly ownerId = randomUUID();
  private readonly activeAttempts = new Set<string>();
  private readonly runDeliveredListeners = new Set<(item: ContextMail) => void>();
  protected abstract notifyChanged(): void;
  protected abstract buildMailItem(state: MutableMailboxState, input: Record<string, unknown>, origin: ContextMail["origin"]): ContextMail;

  // 只允许同步构造通知。地址、任务关联和原任务的落盘必须处于同一次事务。
  private planReceipt?: (settled: Readonly<ContextMail>) => string | undefined;

  setReceiptPlanner(planner: (settled: Readonly<ContextMail>) => string | undefined) {
    this.planReceipt = planner;
  }

  onRunDelivered(listener: (item: ContextMail) => void): () => void {
    this.runDeliveredListeners.add(listener);
    return () => this.runDeliveredListeners.delete(listener);
  }

  protected isRunActive(m: ContextMail, now: number): boolean {
    if (m.status !== "running") return false;
    const leaseEnd =
      typeof m.leaseExpiresAt === "string" ? Date.parse(m.leaseExpiresAt) : NaN;
    if (!Number.isFinite(leaseEnd) || leaseEnd <= now) return false;
    if (m.ownerId === this.ownerId) {
      return Boolean(m.attemptId && this.activeAttempts.has(m.attemptId));
    }
    return typeof m.ownerPid === "number" && isPidAlive(m.ownerPid);
  }

  private assertNoActiveSibling(items: ContextMail[], current: ContextMail, now: number) {
    for (const other of items) {
      if (other.id === current.id || other.targetSource !== current.targetSource ||
          other.targetConversationId !== current.targetConversationId) continue;
      if (isMailNeedsReview(other) || (other.status === "running" && !this.isRunActive(other, now))) {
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
        timeoutKind: _tk,
        lastError: _le,
        ...rest
      } = current;
      const attemptId = randomUUID();
      return (items[i] = {
        ...rest,
        status: "running",
        executionPhase: "running_turn",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + RUN_LEASE_MS).toISOString(),
      });
    });
  }

  private finishRun(
    id: string,
    attemptId: string,
    to: "delivered" | "needs_review" | "cancelled",
    extra?: {
      lastError?: string;
      interruptedReason?: string;
      timeoutKind?: MailTimeoutKind;
      executionPhase?: NonNullable<ContextMail["executionPhase"]>;
      deliveredBy?: NonNullable<ContextMail["deliveredBy"]>;
      nativeQueueId?: string;
    },
  ) {
    return this.transaction(state => {
      const { items } = state;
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
      const settled: ContextMail = {
        ...rest,
        expiresAt: settledExpiresAt,
        status: to,
        executionPhase: to === "delivered" ? (extra?.executionPhase ?? "runner_finished") : to,
        ...(to === "delivered"
          ? {
              deliveredAt: nowIso,
              ...(extra?.executionPhase === "native_queued" ? {} : { completedAt: nowIso }),
              deliveredBy: extra?.deliveredBy ?? "cli",
              ...(extra?.nativeQueueId ? { nativeQueueId: extra.nativeQueueId } : {}),
              settledAttemptId: attemptId,
            }
          : {}),
        ...(to === "cancelled"
          ? {
              completedAt: nowIso,
              lastError: (extra?.lastError || "已由用户手动停止运行").slice(0, 600),
            }
          : {}),
        ...(to === "needs_review" && extra?.lastError
          ? { lastError: extra.lastError.slice(0, 600) }
          : {}),
        ...(to === "needs_review"
          ? {
              interruptedAt: nowIso,
              interruptedReason:
                extra?.interruptedReason?.slice(0, 600) ||
                "上次运行被中断，请先打开原对话确认结果再决定是否重新发送",
              ...(extra?.timeoutKind ? { timeoutKind: extra.timeoutKind } : {}),
            }
          : {}),
      };
      items[i] = settled;
      if (to === "delivered" && settled.replyToSource && settled.replyToConversationId) {
        // 原生队列接收不代表执行器已结束，不能据此给发起方发完成回执。
        settled.receiptStatus = settled.executionPhase === "native_queued" ? "withheld" : this.queueReceipt(state, settled);
      }
      return settled;
    });
  }

  private queueReceipt(state: MutableMailboxState, task: ContextMail): ContextMail["receiptStatus"] {
    if (!task.targetConversationId || task.hopCount >= task.maxHops || task.receiptForTaskId) return "withheld";
    try {
      const content = this.planReceipt?.(task);
      if (!content) return "withheld";
      const receipt = this.buildMailItem(state, {
        targetSource: task.replyToSource, targetConversationId: task.replyToConversationId,
        deliveryMode: "next_prompt", chainId: task.chainId, hopCount: task.hopCount + 1,
        maxHops: task.maxHops, originLabel: "后台运行回执", content,
      }, "mcp");
      receipt.receiptForTaskId = task.id;
      return "queued";
    } catch {
      // 通知无法构造（例如信箱已满）不得把已结束的外部操作重新变成可执行任务。
      // 真正的写盘失败发生在事务提交处，仍然整体重试。
      return "failed";
    }
  }

  private async finishRunWithRetry(
    id: string,
    attemptId: string,
    to: "delivered" | "needs_review" | "cancelled",
    extra?: Parameters<MailboxRuns["finishRun"]>[3],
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

  private spawnManagedExecution(mail: ContextMail, execute: ExecuteMail) {
    const task = this.executeAndSettle(mail, execute);
    this.executions.add(task);
    void task.finally(() => this.executions.delete(task)).catch(() => undefined);
  }

  private async executeAndSettle(mail: ContextMail, execute: ExecuteMail) {
    const attemptId = mail.attemptId!;
    this.activeAttempts.add(attemptId);
    try {
      return await this.runAndPersist(mail, attemptId, execute);
    } finally {
      // 磁盘重试期间仍是本进程的活跃尝试，轮询不能把它当作崩溃残留。
      this.activeAttempts.delete(attemptId);
    }
  }

  private async runAndPersist(mail: ContextMail, attemptId: string, execute: ExecuteMail) {
    const { id } = mail;
    let outcome: "delivered" | "needs_review" | "cancelled" = "delivered";
    let failure: unknown;
    let settlementExtra: Parameters<MailboxRuns["finishRun"]>[3] = {};
    try {
      const receipt = await execute(mail);
      if (receipt?.kind === "native_queued") {
        settlementExtra = { executionPhase: receipt.kind, deliveredBy: "native_queue", nativeQueueId: receipt.queueId };
      }
    } catch (error) {
      const isUserCancelled =
        Boolean(error && typeof error === "object" && (error as { isUserCancelled?: unknown }).isUserCancelled === true);
      if (isUserCancelled) {
        outcome = "cancelled";
      } else {
        // 抛错不能证明外部操作尚未发生。只有人工核对后才能再次执行。
        outcome = "needs_review";
      }
      failure = error;
    }
    const message = failure instanceof Error ? failure.message : failure == null ? undefined : String(failure);
    const timeoutKind =
      failure instanceof ExecutionInterrupted ? failure.timeoutKind : undefined;
    let settled;
    try {
      settled = await this.finishRunWithRetry(id, attemptId, outcome, {
        ...settlementExtra,
        lastError: message,
        interruptedReason: message,
        timeoutKind,
      });
    } catch (error) {
      await this.finishRun(id, attemptId, "needs_review", {
        lastError: outcome === "delivered" ? "运行结果保存失败" : message,
        interruptedReason: mail.isNewConversation ? "运行结果保存失败，请核对工作区中的新会话" : "运行结果保存失败，请核对原会话后再决定是否重试",
      }).catch(() => undefined);
      throw error;
    }
    if (outcome === "delivered" && settled) {
      for (const listener of this.runDeliveredListeners) {
        try { listener(settled); } catch { /* ignore listener error */ }
      }
    }
    if (outcome !== "delivered" && outcome !== "cancelled") throw failure;
    if (settled) return settled;
    // 旧尝试已失去所有权，不能把启动时的 running 快照返回给调用方。
    return this.transaction(({ items }) => {
      const current = items.find(item => item.id === id);
      if (!current) throw new Error("任务已清理");
      return current;
    });
  }

  async resume(
    id: string,
    execute: ExecuteMail,
    options?: { allowReviewRetry?: boolean },
  ) {
    const mail = await this.acquireRun(id, options);
    const task = this.executeAndSettle(mail, execute);
    this.executions.add(task);
    try { return await task; }
    finally { this.executions.delete(task); }
  }

  async startResume(
    id: string,
    execute: ExecuteMail,
    options?: { allowReviewRetry?: boolean },
  ) {
    const mail = await this.acquireRun(id, options);
    this.spawnManagedExecution(mail, execute);
    return mail;
  }

  /**
   * 将发往同一目标会话的多条 queued 消息按入队顺序合并为一条并立即在后台运行，
   * 其余原消息原子标记为已取消，避免逐条发送遗漏补充约束。
   */
  async mergeAndStartRun(
    ids: string[],
    execute: ExecuteMail,
  ): Promise<{ item: ContextMail; mergedIds: string[] }> {
    const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
    if (uniqueIds.length < 2) {
      throw new Error("合并发送至少需要选择 2 条等待发送的任务");
    }
    const { running, mergedIds } = await this.transaction(({ items }) => {
      const selected: Array<{ index: number; item: ContextMail }> = [];
      for (const id of uniqueIds) {
        const index = items.findIndex((m) => m.id === id);
        if (index < 0) throw new Error("部分待合并任务不存在或已过期，请刷新后重试");
        const item = items[index];
        if (item.status !== "queued" || isMailNeedsReview(item) || item.receiptForTaskId || item.replyToSource) {
          throw new Error("只能合并无需核对或单独回执的普通排队任务，请刷新后重试");
        }
        selected.push({ index, item });
      }
      selected.sort((a, b) => a.item.createdAt.localeCompare(b.item.createdAt));
      const first = selected[0].item;
      if (!first.targetConversationId) {
        throw new Error("合并发送需要明确的目标对话");
      }
      for (const entry of selected.slice(1)) {
        if (
          entry.item.targetSource !== first.targetSource ||
          entry.item.targetConversationId !== first.targetConversationId
        ) {
          throw new Error("只能合并发往同一对话的待发送任务");
        }
      }
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      this.assertNoActiveSibling(items, first, now);

      const mergedContent = [
        `请按顺序一并处理以下 ${selected.length} 条补充消息：`,
        ...selected.map((entry, idx) => `${idx + 1}. ${entry.item.content.trim()}`),
      ].join("\n\n");

      const refSeen = new Set<string>();
      const mergedRefs: MailReference[] = [];
      for (const entry of selected) {
        for (const ref of entry.item.references ?? []) {
          const key = `${ref.source}:${ref.conversationId}:${ref.turns.join(",")}`;
          if (refSeen.has(key)) continue;
          refSeen.add(key);
          mergedRefs.push(ref);
        }
      }

      const attemptId = randomUUID();
      const {
        interruptedAt: _ia,
        interruptedReason: _ir,
        timeoutKind: _tk,
        lastError: _le,
        ...restFirst
      } = first;
      const combined: ContextMail = {
        ...restFirst,
        content: mergedContent,
        ...(mergedRefs.length > 0 ? { references: mergedRefs } : {}),
        mergedCount: selected.length,
        status: "running",
        executionPhase: "running_turn",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + RUN_LEASE_MS).toISOString(),
      };
      items[selected[0].index] = combined;
      const subsumed: string[] = [];
      for (const entry of selected.slice(1)) {
        subsumed.push(entry.item.id);
        items[entry.index] = {
          ...entry.item,
          status: "cancelled",
          executionPhase: "cancelled",
          completedAt: nowIso,
          lastError: "已合并到同对话任务一并发送",
        };
      }
      return { running: combined, mergedIds: [first.id, ...subsumed] };
    });
    this.notifyChanged();
    this.spawnManagedExecution(running, execute);
    return { item: running, mergedIds };
  }

  async enqueueAndStartRun(
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
    execute: ExecuteMail,
  ): Promise<ContextMail> {
    const mail = await this.transaction((state) => {
      const created = this.buildMailItem(state, input, origin);
      if (!created.targetConversationId) {
        throw new Error("CLI 续跑需要精确会话 ID");
      }
      if (created.status === "paused_hop_limit") {
        return created;
      }
      const now = Date.now();
      this.assertNoActiveSibling(state.items, created, now);
      const idx = state.items.findIndex((m) => m.id === created.id);
      const attemptId = randomUUID();
      const running: ContextMail = {
        ...created,
        status: "running",
        executionPhase: "running_turn",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + RUN_LEASE_MS).toISOString(),
      };
      state.items[idx] = running;
      return running;
    });
    if (mail.status === "paused_hop_limit") {
      return mail;
    }
    this.spawnManagedExecution(mail, execute);
    return mail;
  }

  private bindCreatedConversationId(id: string, attemptId: string, conversationId: string) {
    return this.transaction(({ items }) => {
      const idx = items.findIndex((m) => m.id === id && m.attemptId === attemptId && m.status === "running" && m.isNewConversation);
      if (idx < 0) throw new Error("新建任务已变更，无法绑定会话 ID");
      items[idx] = {
        ...items[idx],
        targetConversationId: conversationId,
        executionPhase: "running_turn",
      };
      return items[idx];
    });
  }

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
          collabKind: undefined,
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
        isNewConversation: true,
        status: "running",
        executionPhase: "creating_session",
        ownerId: this.ownerId,
        ownerPid: process.pid,
        attemptId,
        leaseExpiresAt: new Date(now + RUN_LEASE_MS).toISOString(),
      };
      state.items[idx] = running;
      return running;
    });

    // ID 回调来自 stdout 或预分配计划，只有绑定事务提交后才能通知前端跳转。
    let publish!: (item: ContextMail) => void;
    const committed = new Promise<ContextMail>(resolve => { publish = resolve; });
    let accepting = true;
    let binding: Promise<void> | undefined;
    let bindFailure: Error | undefined;
    const onId = (conversationId: string) => {
      if (!accepting || binding || typeof conversationId !== "string" || !/^[a-z0-9][a-z0-9_.-]{0,199}$/i.test(conversationId)) return;
      binding = this.bindCreatedConversationId(mail.id, mail.attemptId!, conversationId)
        .then(bound => {
          if (bound?.targetConversationId !== conversationId) throw new Error("绑定未提交");
          this.notifyChanged();
          publish(bound);
        })
        .catch(() => {
          bindFailure = new Error("新会话 ID 未能保存，请先核对工作区中的新会话");
        });
    };

    const task = this.executeAndSettle(mail, async item => {
      try {
        await execute(item, onId);
      } finally {
        accepting = false;
        await binding;
      }
      if (bindFailure) throw bindFailure;
      if (!binding) throw new Error("新建任务结束但未收到会话 ID，请先核对工作区中的新会话");
    });
    this.executions.add(task);
    void task.finally(() => this.executions.delete(task)).catch(() => undefined);

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const item = await Promise.race([
        committed, task,
        new Promise<ContextMail>(resolve => { timer = setTimeout(() => resolve(mail), Math.max(0, waitForIdMs)); }),
      ]);
      return item.targetConversationId ? { item, conversationId: item.targetConversationId } : { item };
    } finally { clearTimeout(timer); }
  }

  /**
   * 进程重启后将上次未正常结算的遗留 running 任务转入 needs_review，并迁移旧版 queued 新建或执行失败条目。
   */
  recoverStaleRunning(options?: { now?: number }) {
    const now = options?.now ?? Date.now();
    return this.transaction(({ items }) => {
      let recovered = 0;
      for (let i = 0; i < items.length; i++) {
        const current = items[i];
        if (current.status === "queued" && isMailNeedsReview(current)) {
          items[i] = {
            ...current,
            status: "needs_review",
            executionPhase: "needs_review",
            interruptedAt: current.interruptedAt || new Date(now).toISOString(),
            interruptedReason: current.interruptedReason || current.lastError || (current.isNewConversation
              ? "上次新建会话结果未确认，请先核对工作区中的新会话"
              : "上次运行被中断，请先核对原会话后再决定是否重新运行"),
          };
          recovered++;
          continue;
        }
        if (current.status !== "running" || this.isRunActive(current, now)) continue;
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
          executionPhase: "needs_review",
          interruptedAt: new Date(now).toISOString(),
          interruptedReason: current.isNewConversation
            ? "上次新建会话被中断，请先核对工作区中的新会话"
            : "上次运行被中断，请先核对原会话后再决定是否重新运行",
        };
        recovered++;
      }
      return recovered;
    });
  }
}
