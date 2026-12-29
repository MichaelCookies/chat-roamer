import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isAutoClaimableMail, isMailNeedsReview, matchesMailAddress } from "../shared/mail-status";
import type { ContextMail, HookEvent, MailTarget, StandbySessionInfo } from "../shared/types";
import { transientIO } from "./atomic-json-store";
import { pruneMailboxItems, type MutableMailboxState } from "./mailbox-storage";
import { DAY, MailboxRuns } from "./mailbox-runs";
export { ExecutionInterrupted, isPidAlive } from "./mailbox-runs";
import type { PluginHost } from "./plugin-host";
import { StandbyRegistry } from "./standby-registry";

import { identifier, mailTarget, normalizeCwd, normalizeMailLaunchFields, normalizeReferences, shortTextField } from "./mail-address";
export * from "./mail-address";
export { StandbyRegistry } from "./standby-registry";

type Recipient = HookEvent | "mcp";
const CONTROL_MAIL_TTL_MS = 30 * 60_000;

async function retryWaitIO<T>(operation: () => Promise<T>): Promise<T> {
  for (let retry = 0; ; retry++) {
    try { return await operation(); }
    catch (error) {
      if (retry >= 3 || !transientIO(error)) throw error;
      await wait(20 * 2 ** retry);
    }
  }
}

export class MailboxEngine extends MailboxRuns {
  private readonly changeListeners = new Set<() => void>();
  readonly standby = new StandbyRegistry();

  notifyPolicyChanged() {
    this.notifyChanged();
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  protected notifyChanged() {
    for (const listener of Array.from(this.changeListeners)) {
      try {
        listener();
      } catch {
        // ignore listener failure
      }
    }
  }

  constructor(dir: string, private readonly host: PluginHost) { super(dir); }

  async list() {
    let { items } = this.store.readSync().data;
    const now = Date.now();
    if (items.some((item) => item.status === "running" && !this.isRunActive(item, now))) {
      await this.recoverStaleRunning({ now });
      items = this.store.readSync().data.items;
    }
    if (pruneMailboxItems(items, now).length !== items.length) {
      return this.transaction(({ items: current }) => current.slice().reverse());
    }
    return items.slice().reverse();
  }

  protected buildMailItem(
    state: MutableMailboxState,
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
  ): ContextMail {
    const address = mailTarget(input, false, this.host);
    const content = typeof input.content === "string" ? input.content.trim() : "";
    if (!content || content.length > 24000 || content.includes("\0")) {
      throw new Error("上下文需为 1 至 24000 字符的文本");
    }
    const deliveryMode = input.deliveryMode ?? "next_prompt";
    if (deliveryMode !== "next_prompt" && deliveryMode !== "wake_on_stop") {
      throw new Error("投递方式无效");
    }
    const collabKind =
      input.collabKind === "standby" || input.collabKind === "pairing"
        ? input.collabKind
        : undefined;
    const defaultTtl = collabKind ? CONTROL_MAIL_TTL_MS : DAY;
    const expires =
      input.expiresAt === undefined
        ? Date.now() + defaultTtl
        : typeof input.expiresAt === "string"
          ? Date.parse(input.expiresAt)
          : NaN;
    if (!Number.isFinite(expires) || expires <= Date.now()) {
      throw new Error("过期时间必须晚于当前时间");
    }
    const explicitChainId =
      input.chainId !== undefined ? identifier(input.chainId) : undefined;
    const references = normalizeReferences(input.references);
    const originLabel = shortTextField(input.originLabel, 80);
    const targetTitle = shortTextField(input.targetTitle, 200);
    const targetClientChannel = input.targetClientChannel === "desktop" || input.targetClientChannel === "cli"
      ? input.targetClientChannel : undefined;
    const launchFields = normalizeMailLaunchFields(input, this.host);
    const limit = input.maxHops ?? 3;
    const hop = origin === "web" ? 0 : input.hopCount ?? 1;
    if (
      typeof limit !== "number" ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 10 ||
      typeof hop !== "number" ||
      !Number.isSafeInteger(hop) ||
      hop < 0
    ) {
      throw new Error("hopCount 或 maxHops 无效（上限 1 至 10）");
    }

    const items = state.items;
    if (collabKind === "standby") {
      this.standby.consumeStopped(address);
    }
    if (collabKind) {
      // 新开启待命或结对时，自动作废同一目标未领取的同类型旧握手控制消息，防止残留污染后续普通对话。
      for (let i = 0; i < items.length; i++) {
        const prev = items[i];
        if (!isAutoClaimableMail(prev) || prev.collabKind !== collabKind) continue;
        const sameTarget =
          prev.targetSource === address.targetSource &&
          (address.targetConversationId
            ? prev.targetConversationId === address.targetConversationId
            : Boolean(address.targetCwd && prev.targetCwd === address.targetCwd));
        if (sameTarget) {
          items[i] = { ...prev, status: "cancelled" };
        }
      }
    }

    let chainId = explicitChainId;
    if (!chainId) {
      if (origin === "mcp" && deliveryMode === "wake_on_stop") {
        const now = Date.now();
        const recentStop = items
          .filter(
            (m) =>
              m.status === "delivered" &&
              m.deliveredBy === "stop" &&
              m.deliveredAt &&
              now - Date.parse(m.deliveredAt) < 120_000,
          )
          .sort((a, b) => Date.parse(b.deliveredAt!) - Date.parse(a.deliveredAt!))[0];
        chainId = recentStop?.chainId ?? randomUUID();
      } else {
        chainId = randomUUID();
      }
    }
    const chain = items.filter((m) => m.chainId === chainId);
    let lastResetIdx = -1;
    for (let i = chain.length - 1; i >= 0; i--) {
      if (chain[i].hopCount === 0) {
        lastResetIdx = i;
        break;
      }
    }
    const activeChainWindow = lastResetIdx >= 0 ? chain.slice(lastResetIdx) : chain;
    const maxHops = chain.length
      ? Math.min(limit, ...chain.map((m) => m.maxHops))
      : limit;
    const hopCount =
      origin === "web"
        ? 0
        : Math.max(1, hop, ...activeChainWindow.map((m) => m.hopCount + 1));
    const reachedHopLimit = deliveryMode === "wake_on_stop" && hopCount >= maxHops;
    if (
      items.length >= 1000 ||
      items.reduce((n, m) => n + m.content.length, content.length) > 4_000_000
    ) {
      throw new Error("信箱已满，请等待旧条目过期");
    }
    const requestedId =
      typeof input.id === "string" &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.id) &&
      !items.some((m) => m.id === input.id)
        ? input.id.toLowerCase()
        : randomUUID();
    const item: ContextMail = {
      ...address,
      id: requestedId,
      content,
      deliveryMode,
      chainId,
      hopCount,
      maxHops,
      origin,
      ...(originLabel ? { originLabel } : {}),
      ...(targetTitle ? { targetTitle } : {}),
      ...(targetClientChannel ? { targetClientChannel } : {}),
      ...(collabKind ? { collabKind } : {}),
      ...(references ? { references } : {}),
      ...launchFields,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(expires).toISOString(),
      status: reachedHopLimit ? "paused_hop_limit" : "queued",
      ...(reachedHopLimit ? { executionPhase: "paused_hop_limit" as const } : {}),
    };
    items.push(item);
    return item;
  }

  async enqueue(input: Record<string, unknown>, origin: ContextMail["origin"]) {
    const created = await this.transaction((state) =>
      this.buildMailItem(state, input, origin),
    );
    this.notifyChanged();
    return created;
  }

  async enqueuePair(
    standbyInput: Record<string, unknown>,
    pairingInput: Record<string, unknown>,
  ): Promise<{ standby: ContextMail; pairing: ContextMail }> {
    const created = await this.transaction((state) => {
      const standby = this.buildMailItem(
        state,
        { ...standbyInput, collabKind: "standby" },
        "web",
      );
      const pairing = this.buildMailItem(
        state,
        {
          ...pairingInput,
          collabKind: "pairing",
          chainId: standby.chainId,
          maxHops: standby.maxHops,
        },
        "web",
      );
      return { standby, pairing };
    });
    this.notifyChanged();
    return created;
  }

  claim(
    input: Record<string, unknown>,
    by: Recipient,
    stillConnected = () => true,
    authorize?: () => boolean,
  ) {
    const addr = mailTarget(input, true, this.host);
    const { targetSource, targetConversationId, targetCwd } = addr;
    const dirs = new Set([targetCwd]);
    if (by !== "mcp" && Array.isArray(input.workspacePaths)) {
      for (const cwd of input.workspacePaths.slice(0, 32)) dirs.add(normalizeCwd(cwd));
    }
    return this.transaction((state) => {
      const items = state.items;
      if (!stillConnected()) return null;
      if (authorize && !authorize()) return null;
      if (by === "mcp" && this.standby.isStoppedNow(addr)) {
        return null;
      }
      const matches = (m: ContextMail) => matchesMailAddress(m, addr, dirs);
      if (
        by === "stop" &&
        items.some(
          (m) =>
            m.deliveredBy === "stop" &&
            m.deliveredAt &&
            Date.now() - Date.parse(m.deliveredAt) < 1500 &&
            m.targetSource === targetSource &&
            (targetConversationId ? targetConversationId === m.recipientId : matches(m)),
        )
      ) {
        return null;
      }
      const index = items.findIndex(
        (m) =>
          isAutoClaimableMail(m) &&
          matches(m) &&
          (by !== "stop" || (m.deliveryMode === "wake_on_stop" && m.hopCount < m.maxHops)),
      );
      if (index < 0) return null;
      const nowIso = new Date().toISOString();
      return (items[index] = {
        ...items[index],
        status: "delivered",
        recipientId: targetConversationId,
        deliveredAt: nowIso,
        executionPhase: "claimed",
        deliveredBy: by,
      });
    });
  }

  async cancel(id: string, abortRunner?: (mailId: string) => boolean) {
    const out = await this.transaction(({ items }) => {
      const i = items.findIndex((m) => m.id === id);
      if (i < 0) throw new Error("该任务不存在或已过期");
      const current = items[i];
      if (current.status === "running") {
        if (!abortRunner) {
          throw new Error("该任务已在后台运行中，无法直接取消");
        }
        const killed = abortRunner(id);
        const stillLive = this.isRunActive(current, Date.now());
        if (!killed && stillLive) {
          throw new Error("未能定位运行中的后台子进程句柄，请稍后刷新状态核对");
        }
        const nowIso = new Date().toISOString();
        const {
          ownerId: _o,
          ownerPid: _p,
          attemptId: _a,
          leaseExpiresAt: _l,
          ...rest
        } = current;
        return (items[i] = {
          ...rest,
          status: "cancelled",
          executionPhase: "cancelled",
          completedAt: nowIso,
          lastError: "已由用户手动停止运行",
        });
      }
      if (current.status === "delivered") {
        throw new Error("该任务已发送完成");
      }
      if (current.status === "cancelled") {
        throw new Error("该任务已取消");
      }
      const nowIso = new Date().toISOString();
      return (items[i] = {
        ...current,
        status: "cancelled",
        executionPhase: "cancelled",
        completedAt: nowIso,
      });
    });
    this.notifyChanged();
    return out;
  }

  async clearHistory(): Promise<{ removedCount: number; items: ContextMail[] }> {
    const out = await this.transaction((state) => {
      const before = state.items.length;
      state.items = state.items.filter(
        (m) => m.status !== "delivered" && m.status !== "cancelled",
      );
      return {
        removedCount: before - state.items.length,
        items: state.items.slice().reverse(),
      };
    });
    if (out.removedCount > 0) this.notifyChanged();
    return out;
  }

  async resetTaskHops(id: string): Promise<ContextMail> {
    const updated = await this.transaction((state) => {
      const idx = state.items.findIndex((m) => m.id === id);
      if (idx < 0) throw new Error("该任务不存在或已过期");
      const current = state.items[idx];
      if (isMailNeedsReview(current) || (current.status !== "paused_hop_limit" && current.status !== "queued")) {
        throw new Error("当前任务状态不支持重置轮次");
      }
      const next: ContextMail = {
        ...current,
        hopCount: 0,
        status: "queued",
        executionPhase: "queued",
      };
      state.items.splice(idx, 1);
      state.items.push(next);
      return next;
    });
    this.notifyChanged();
    return updated;
  }

  async resolveReview(id: string, action: "done" | "cancel") {
    const out = await this.transaction(({ items }) => {
      const i = items.findIndex((m) => m.id === id);
      if (i < 0) throw new Error("该任务不存在或已过期");
      const current = items[i];
      if (!isMailNeedsReview(current)) {
        throw new Error("该任务当前无需人工核对");
      }
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const prevExp = Date.parse(current.expiresAt);
      const settledExpiresAt = new Date(
        Math.max(Number.isFinite(prevExp) ? prevExp : 0, nowMs + DAY),
      ).toISOString();
      const { interruptedAt: _ia, interruptedReason: _ir, lastError: _le, timeoutKind: _timeout, ...rest } = current;
      if (action === "done") {
        return (items[i] = {
          ...rest,
          expiresAt: settledExpiresAt,
          status: "delivered",
          executionPhase: "reviewed",
          completedAt: nowIso,
        });
      }
      return (items[i] = {
        ...rest,
        expiresAt: settledExpiresAt,
        status: "cancelled",
        executionPhase: "cancelled",
        completedAt: nowIso,
      });
    });
    this.notifyChanged();
    return out;
  }

  async hasUnresolvedReviewForTarget(addr: MailTarget): Promise<boolean> {
    const list = await this.list();
    return list.some((m) => {
      if (!isMailNeedsReview(m)) return false;
      if (m.targetSource !== addr.targetSource) return false;
      if (addr.targetConversationId && m.targetConversationId) {
        return m.targetConversationId === addr.targetConversationId.toLowerCase();
      }
      return !m.isNewConversation && Boolean(addr.targetCwd && m.targetCwd && m.targetCwd === addr.targetCwd);
    });
  }

  listStandbySessions(): StandbySessionInfo[] {
    return this.standby.listSessions();
  }

  getTargetStandbyState(input: MailTarget): "waiting" | "grace" | null {
    return this.standby.getTargetState(input);
  }

  isTargetStandby(input: MailTarget): boolean {
    return this.getTargetStandbyState(input) !== null;
  }

  async stopStandby(
    input: Record<string, unknown>,
    chainId?: string,
  ): Promise<{ stoppedWaiters: number; cancelledQueued: number }> {
    const addr = mailTarget(input, true, this.host);
    const stoppedWaiters = this.standby.markStopped(addr);
    const normalizedChain =
      typeof chainId === "string" && chainId.trim() ? chainId.trim() : undefined;
    const cancelledQueued = await this.transaction((state) => {
      let count = 0;
      for (let i = 0; i < state.items.length; i++) {
        const m = state.items[i];
        if (!isAutoClaimableMail(m)) continue;
        if (m.collabKind !== "standby" && m.collabKind !== "pairing") continue;
        const matchesAddr =
          m.targetSource === addr.targetSource &&
          (m.targetConversationId
            ? Boolean(
                addr.targetConversationId &&
                  m.targetConversationId === addr.targetConversationId,
              )
            : Boolean(m.targetCwd && addr.targetCwd && m.targetCwd === addr.targetCwd));
        const matchesChain = Boolean(normalizedChain && m.chainId === normalizedChain);
        if (matchesAddr || matchesChain) {
          state.items[i] = { ...m, status: "cancelled" };
          count += 1;
        }
      }
      return count;
    });
    this.notifyChanged();
    return { stoppedWaiters, cancelledQueued };
  }

  /**
   * 原地阻塞等待并认领一条发往当前会话/工作区的待处理消息，在内存待命态与持久化信箱之间原子协调。
   */
  async waitForClaim(
    input: Record<string, unknown>,
    options: {
      timeoutMs: number;
      pollMs?: number;
      signal?: AbortSignal;
      stillConnected?: () => boolean;
      authorize?: () => boolean;
    },
  ): Promise<{ item: ContextMail | null; timedOut: boolean; stopped?: boolean }> {
    const addr = mailTarget(input, true, this.host);
    if (options.authorize && !options.authorize()) {
      throw new Error("当前 MCP 权限未开放该会话的等待读取");
    }
    const startNow = Date.now();
    const deadlineMs = startNow + Math.max(0, options.timeoutMs);
    const waiterId = randomUUID();

    if (this.standby.consumeStopped(addr, startNow)) {
      return { item: null, timedOut: false, stopped: true };
    }

    const existingStartedAt = this.standby.consumeExistingGraceStartedAt(addr, startNow);

    const isConnAlive = () =>
      !options.signal?.aborted &&
      (options.stillConnected ? options.stillConnected() : true);

    if (!isConnAlive()) {
      return { item: null, timedOut: false };
    }

    // 等待期间可能断开连接。只有本次领取记录仍原样存在时才撤回，避免覆盖其他事务。
    const deliver = async (item: ContextMail) => {
      let connected = false;
      try { connected = isConnAlive(); } catch { /* 连接已不可用 */ }
      if (connected) return { item, timedOut: false };
      const rollback = () => this.transaction(({ items }) => {
        const index = items.findIndex((m) => m.id === item.id && m.status === "delivered" &&
          m.deliveredBy === "mcp" && m.deliveredAt === item.deliveredAt && m.recipientId === item.recipientId);
        if (index < 0) return;
        const { deliveredAt: _at, deliveredBy: _by, completedAt: _end, recipientId: _id, executionPhase: _phase, ...rest } = items[index];
        items[index] = { ...rest, status: "queued" };
      });
      await retryWaitIO(rollback);
      this.notifyChanged();
      return { item: null, timedOut: false };
    };

    // 先检查本地待领队列；仅在确有候选消息时才发起磁盘 claim 事务，空闲等待零写盘。
    const firstSnapshot = await retryWaitIO(async () => this.store.readSync().data);
    if (firstSnapshot.items.some((m) => isAutoClaimableMail(m) && matchesMailAddress(m, addr))) {
      const immediate = await retryWaitIO(() =>
        this.claim(input, "mcp", isConnAlive, options.authorize),
      );
      if (immediate) return deliver(immediate);
    }

    if (options.timeoutMs <= 0 || Date.now() >= deadlineMs) {
      return { item: null, timedOut: true };
    }

    const nowIso = new Date().toISOString();
    const startedAt = existingStartedAt ?? nowIso;

    return new Promise((resolve, reject) => {
      let settled = false;
      let checking = false;
      let queuedCheck = false;
      let deferred: (() => void) | undefined;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

      const cleanupTimers = () => {
        this.standby.deleteWaiter(waiterId);
        this.changeListeners.delete(triggerCheck);
        if (pollTimer) clearInterval(pollTimer);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        options.signal?.removeEventListener("abort", onAbort);
      };

      const finish = (
        item: ContextMail | null,
        timedOut: boolean,
        stopped = false,
        authError?: Error,
      ) => {
        if (settled) return;
        if (checking && !item) {
          deferred ??= () => finish(null, timedOut, stopped, authError);
          return;
        }
        settled = true;
        cleanupTimers();

        let keepGrace = timedOut && !stopped && !item && !authError && !options.signal?.aborted;
        if (keepGrace && options.authorize) {
          try { keepGrace = options.authorize(); }
          catch { keepGrace = false; }
        }
        this.standby.finishWaiterGrace(addr, startedAt, keepGrace);

        if (authError) reject(authError);
        else if (item) void deliver(item).then(resolve, reject);
        else resolve({ item, timedOut, ...(stopped ? { stopped: true } : {}) });
      };

      const onAbort = () => finish(null, false);

      this.standby.registerWaiter({
        id: waiterId,
        source: addr.targetSource,
        conversationId: addr.targetConversationId,
        cwd: addr.targetCwd,
        startedAt,
        updatedAt: nowIso,
        expiresAtMs: deadlineMs,
        stop: () => finish(null, false, true),
      });

      const triggerCheck = () => {
        if (settled) return;
        if (checking) {
          queuedCheck = true;
          return;
        }
        checking = true;
        void (async () => {
          if (options.authorize && !options.authorize()) {
            finish(null, false, false, new Error("等待期间 MCP 权限已变更或撤销"));
            return;
          }
          if (!isConnAlive()) return finish(null, false);
          if (Date.now() >= deadlineMs) return finish(null, true);
          if (this.standby.consumeStopped(addr)) return finish(null, false, true);
          const snapshot = this.store.readSync().data;
          const hasCandidate = snapshot.items.some((m) =>
            isAutoClaimableMail(m) && matchesMailAddress(m, addr),
          );
          if (!hasCandidate) return;
          const claimed = await this.claim(
            input, "mcp", () => !deferred && isConnAlive() && Date.now() < deadlineMs, options.authorize,
          );
          if (claimed) return finish(claimed, false);
          if (options.authorize && !options.authorize()) {
            return finish(null, false, false, new Error("等待期间 MCP 权限已变更或撤销"));
          }
          if (this.standby.consumeStopped(addr)) finish(null, false, true);
        })()
          .catch((error) => {
            if (!transientIO(error)) finish(null, false, false, error instanceof Error ? error : new Error(String(error)));
          })
          .finally(() => {
            checking = false;
            if (deferred) deferred();
            else if (!settled && queuedCheck) {
              queuedCheck = false;
              triggerCheck();
            }
          });
      };

      this.changeListeners.add(triggerCheck);
      pollTimer = setInterval(triggerCheck, Math.max(40, options.pollMs ?? 400));
      pollTimer.unref?.();
      const remainingMs = Math.max(1, deadlineMs - Date.now());
      deadlineTimer = setTimeout(() => finish(null, true), remainingMs);
      deadlineTimer.unref?.();
      options.signal?.addEventListener("abort", onAbort, { once: true });
      triggerCheck();
    });
  }
}
