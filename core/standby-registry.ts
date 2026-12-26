import type { Harness, MailTarget, StandbySessionInfo } from "../shared/types";
import { normalizeCwd } from "./mail-address";

export const STANDBY_GRACE_MS = 20_000;
export const STANDBY_STOP_HOLD_MS = 30_000;

export function standbyTargetKey(addr: MailTarget): string {
  return addr.targetConversationId
    ? `${addr.targetSource}:id:${addr.targetConversationId}`
    : `${addr.targetSource}:cwd:${addr.targetCwd ?? ""}`;
}

export function matchesStandbyTarget(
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

export interface ActiveStandbyWaiter {
  id: string;
  source: Harness;
  conversationId?: string;
  cwd?: string;
  startedAt: string;
  updatedAt: string;
  expiresAtMs: number;
  stop: () => void;
}

/**
 * 原地待命长轮询会话纯内存注册表（零磁盘写入，进程退出自动清零）。
 */
export class StandbyRegistry {
  private readonly activeWaiters = new Map<string, ActiveStandbyWaiter>();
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

  prune(now = Date.now()): void {
    for (const [k, v] of this.recentWaitGrace) {
      if (v.graceUntilMs <= now) this.recentWaitGrace.delete(k);
    }
    for (const [k, v] of this.stoppedTargets) {
      if (v.untilMs <= now) this.stoppedTargets.delete(k);
    }
  }

  consumeStopped(addr: MailTarget, now = Date.now()): boolean {
    this.prune(now);
    let hit = false;
    for (const [k, stopMark] of this.stoppedTargets) {
      if (matchesStandbyTarget(stopMark, addr)) {
        this.stoppedTargets.delete(k);
        hit = true;
      }
    }
    return hit;
  }

  isStoppedNow(addr: MailTarget, now = Date.now()): boolean {
    this.prune(now);
    for (const stopMark of this.stoppedTargets.values()) {
      if (stopMark.untilMs > now && matchesStandbyTarget(stopMark, addr)) return true;
    }
    return false;
  }

  markStopped(addr: MailTarget, now = Date.now()): number {
    this.prune(now);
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
    return stoppedWaiters;
  }

  consumeExistingGraceStartedAt(addr: MailTarget, now = Date.now()): string | undefined {
    this.prune(now);
    let existingStartedAt: string | undefined;
    for (const [gk, g] of this.recentWaitGrace) {
      if (matchesStandbyTarget(g, addr)) {
        existingStartedAt = existingStartedAt ?? g.startedAt;
        this.recentWaitGrace.delete(gk);
      }
    }
    return existingStartedAt;
  }

  registerWaiter(waiter: ActiveStandbyWaiter): void {
    this.activeWaiters.set(waiter.id, waiter);
  }

  deleteWaiter(waiterId: string): void {
    this.activeWaiters.delete(waiterId);
  }

  finishWaiterGrace(
    addr: MailTarget,
    startedAt: string,
    keepGrace: boolean,
    finishNow = Date.now(),
  ): void {
    const finishIso = new Date(finishNow).toISOString();
    if (keepGrace) {
      this.recentWaitGrace.set(standbyTargetKey(addr), {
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
  }

  listSessions(now = Date.now()): StandbySessionInfo[] {
    this.prune(now);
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

  getTargetState(input: MailTarget): "waiting" | "grace" | null {
    const normalized: MailTarget = {
      targetSource: input.targetSource,
      targetConversationId: input.targetConversationId?.trim().toLowerCase() || undefined,
      targetCwd: input.targetCwd ? normalizeCwd(input.targetCwd) : undefined,
    };
    let foundGrace = false;
    for (const s of this.listSessions()) {
      if (matchesStandbyTarget(s, normalized)) {
        if (s.state === "waiting") return "waiting";
        foundGrace = true;
      }
    }
    return foundGrace ? "grace" : null;
  }
}
