import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { isAutoClaimableMail, isMailNeedsReview, matchesMailAddress } from "../shared/mail-status";
import type { ContextMail, Harness, HookEvent, MailTarget, StandbySessionInfo } from "../shared/types";
import { transientIO } from "./atomic-json-store";
import type { MutableMailboxState } from "./mailbox-storage";
import { DAY, MailboxRuns } from "./mailbox-runs";
export { ExecutionInterrupted, isPidAlive } from "./mailbox-runs";
import { builtinHost, type PluginHost } from "./plugin-host";

import { identifier, mailTarget, normalizeCwd, normalizeMailLaunchFields, normalizeReferences, shortTextField } from "./mail-address";
export * from "./mail-address";

const STANDBY_GRACE_MS = 20_000;
const STANDBY_STOP_HOLD_MS = 30_000;

function standbyTargetKey(addr: MailTarget): string {
  return addr.targetConversationId
    ? `${addr.targetSource}:id:${addr.targetConversationId}`
    : `${addr.targetSource}:cwd:${addr.targetCwd ?? ""}`;
}

function matchesStandbyTarget(
  entry: { source: Harness; conversationId?: string; cwd?: string },
  addr: MailTarget,
): boolean {
  if (entry.source !== addr.targetSource) return false;
  if (entry.conversationId && addr.targetConversationId) {
    return entry.conversationId === addr.targetConversationId;
  }
  if (entry.conversationId && !addr.targetConversationId) {
    return Boolean(entry.cwd && addr.targetCwd && entry.cwd === addr.targetCwd);
  }
  return Boolean(entry.cwd && addr.targetCwd && entry.cwd === addr.targetCwd);
}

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
  private readonly activeWaiters = new Map<
    string,
    {
      id: string;
      source: Harness;
      conversationId?: string;
      cwd?: string;
      startedAt: string;
      updatedAt: string;
      expiresAtMs: number;
      stop: () => void;
    }
  >();
  private readonly recentWaitGrace = new Map<
    string,
    {
      source: Harness;
      conversationId?: string;
      cwd?: string;
      startedAt: string;
      updatedAt: string;
      graceUntilMs: number;
    }
  >();
  private readonly stoppedTargets = new Map<
    string,
    {
      source: Harness;
      conversationId?: string;
      cwd?: string;
      untilMs: number;
    }
  >();

  private pruneStandbyMaps(now = Date.now()) {
    for (const [k, v] of this.recentWaitGrace) {
      if (v.graceUntilMs <= now) this.recentWaitGrace.delete(k);
    }
    for (const [k, v] of this.stoppedTargets) {
      if (v.untilMs <= now) this.stoppedTargets.delete(k);
    }
  }

  private consumeStoppedTarget(addr: MailTarget): boolean {
    this.pruneStandbyMaps();
    let hit = false;
    for (const [k, stopMark] of this.stoppedTargets) {
      if (matchesStandbyTarget(stopMark, addr)) {
        this.stoppedTargets.delete(k);
        hit = true;
      }
    }
    return hit;
  }

  notifyPolicyChanged() {
    this.notifyChanged();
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

  constructor(dir: string, private readonly host: PluginHost = builtinHost) { super(dir); }

  async list() {
    let { items } = this.store.readSync().data;
    const now = Date.now();
    if (items.some((item) => item.status === "running" && !this.isRunActive(item, now))) {
      await this.recoverStaleRunning({ now });
      items = this.store.readSync().data.items;
    }
    if (
      items.some(
        (item) =>
          item.status !== "running" &&
          !isMailNeedsReview(item) &&
          Date.parse(item.expiresAt) <= now,
      )
    ) {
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
      this.consumeStoppedTarget(address);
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
    const maxHops = chain.length
      ? Math.min(limit, ...chain.map((m) => m.maxHops))
      : limit;
    const hopCount =
      origin === "web"
        ? 0
        : Math.max(1, hop, ...chain.map((m) => m.hopCount + 1));
    if (deliveryMode === "wake_on_stop" && hopCount >= maxHops) {
      throw new Error("达到 maxHops，拒绝继续停笔唤醒");
    }
    if (
      items.length >= 1000 ||
      items.reduce((n, m) => n + m.content.length, content.length) > 4_000_000
    ) {
      throw new Error("信箱已满，请等待旧条目过期");
    }
    const item: ContextMail = {
      ...address,
      id: randomUUID(),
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
      status: "queued",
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
      if (by === "mcp" && this.isStoppedNow(addr)) {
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
        completedAt: nowIso,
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

  resolveReview(id: string, action: "done" | "cancel") {
    return this.transaction(({ items }) => {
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
      const { interruptedAt: _ia, interruptedReason: _ir, lastError: _le, ...rest } = current;
      if (action === "done") {
        return (items[i] = {
          ...rest,
          expiresAt: settledExpiresAt,
          status: "delivered",
          deliveredAt: current.deliveredAt ?? nowIso,
          completedAt: nowIso,
          deliveredBy: current.deliveredBy ?? "cli",
        });
      }
      return (items[i] = {
        ...rest,
        expiresAt: settledExpiresAt,
        status: "cancelled",
        completedAt: nowIso,
      });
    });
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

  private isStoppedNow(addr: MailTarget, now = Date.now()): boolean {
    this.pruneStandbyMaps(now);
    for (const stopMark of this.stoppedTargets.values()) {
      if (stopMark.untilMs > now && matchesStandbyTarget(stopMark, addr)) return true;
    }
    return false;
  }

  listStandbySessions(): StandbySessionInfo[] {
    const now = Date.now();
    this.pruneStandbyMaps(now);
    const byKey = new Map<string, StandbySessionInfo>();

    const put = (key: string, info: StandbySessionInfo, addr: MailTarget) => {
      if (this.isStoppedNow(addr, now)) return;
      const prev = byKey.get(key);
      if (!prev || (prev.state === "grace" && info.state === "waiting")) {
        byKey.set(key, info);
      }
    };

    for (const w of this.activeWaiters.values()) {
      if (w.expiresAtMs <= now) continue;
      const addr: MailTarget = {
        targetSource: w.source,
        targetConversationId: w.conversationId,
        targetCwd: w.cwd,
      };
      put(
        standbyTargetKey(addr),
        {
          source: w.source,
          ...(w.conversationId ? { conversationId: w.conversationId } : {}),
          ...(w.cwd ? { cwd: w.cwd } : {}),
          state: "waiting",
          startedAt: w.startedAt,
          updatedAt: w.updatedAt,
          expiresAt: new Date(w.expiresAtMs).toISOString(),
        },
        addr,
      );
    }

    for (const [key, g] of this.recentWaitGrace) {
      if (g.graceUntilMs <= now) continue;
      const addr: MailTarget = {
        targetSource: g.source,
        targetConversationId: g.conversationId,
        targetCwd: g.cwd,
      };
      put(
        key,
        {
          source: g.source,
          ...(g.conversationId ? { conversationId: g.conversationId } : {}),
          ...(g.cwd ? { cwd: g.cwd } : {}),
          state: "grace",
          startedAt: g.startedAt,
          updatedAt: g.updatedAt,
          expiresAt: new Date(g.graceUntilMs).toISOString(),
        },
        addr,
      );
    }

    return Array.from(byKey.values());
  }

  getTargetStandbyState(input: MailTarget): "waiting" | "grace" | null {
    const normalized: MailTarget = {
      targetSource: input.targetSource,
      targetConversationId: input.targetConversationId?.trim().toLowerCase() || undefined,
      targetCwd: input.targetCwd ? normalizeCwd(input.targetCwd) : undefined,
    };
    let foundGrace = false;
    for (const s of this.listStandbySessions()) {
      if (matchesStandbyTarget(s, normalized)) {
        if (s.state === "waiting") return "waiting";
        foundGrace = true;
      }
    }
    return foundGrace ? "grace" : null;
  }

  isTargetStandby(input: MailTarget): boolean {
    return this.getTargetStandbyState(input) !== null;
  }

  async stopStandby(
    input: Record<string, unknown>,
    chainId?: string,
  ): Promise<{ stoppedWaiters: number; cancelledQueued: number }> {
    const addr = mailTarget(input, true, this.host);
    const now = Date.now();
    this.pruneStandbyMaps(now);
    const targetKey = standbyTargetKey(addr);
    this.stoppedTargets.set(targetKey, {
      source: addr.targetSource,
      conversationId: addr.targetConversationId,
      cwd: addr.targetCwd,
      untilMs: now + STANDBY_STOP_HOLD_MS,
    });
    for (const [k, g] of this.recentWaitGrace) {
      if (matchesStandbyTarget(g, addr)) {
        this.recentWaitGrace.delete(k);
      }
    }
    let stoppedWaiters = 0;
    for (const w of Array.from(this.activeWaiters.values())) {
      if (matchesStandbyTarget(w, addr)) {
        w.stop();
        stoppedWaiters += 1;
      }
    }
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
    this.pruneStandbyMaps(startNow);
    const graceKey = standbyTargetKey(addr);
    const waiterId = randomUUID();

    if (this.consumeStoppedTarget(addr)) {
      return { item: null, timedOut: false, stopped: true };
    }

    let existingStartedAt: string | undefined;
    for (const [gk, g] of this.recentWaitGrace) {
      if (matchesStandbyTarget(g, addr)) {
        existingStartedAt = existingStartedAt ?? g.startedAt;
        this.recentWaitGrace.delete(gk);
      }
    }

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
        const { deliveredAt: _at, deliveredBy: _by, completedAt: _end, recipientId: _id, ...rest } = items[index];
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
        this.activeWaiters.delete(waiterId);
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
        const finishNow = Date.now();
        const finishIso = new Date(finishNow).toISOString();

        if (keepGrace) {
          this.recentWaitGrace.set(graceKey, {
            source: addr.targetSource,
            conversationId: addr.targetConversationId,
            cwd: addr.targetCwd,
            startedAt,
            updatedAt: finishIso,
            graceUntilMs: finishNow + STANDBY_GRACE_MS,
          });
        } else {
          for (const [gk, g] of this.recentWaitGrace) {
            if (matchesStandbyTarget(g, addr)) this.recentWaitGrace.delete(gk);
          }
        }

        if (authError) reject(authError);
        else if (item) void deliver(item).then(resolve, reject);
        else resolve({ item, timedOut, ...(stopped ? { stopped: true } : {}) });
      };

      const onAbort = () => finish(null, false);

      this.activeWaiters.set(waiterId, {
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
          if (this.consumeStoppedTarget(addr)) return finish(null, false, true);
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
          if (this.consumeStoppedTarget(addr)) finish(null, false, true);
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
