import crypto from "node:crypto";
import type { ClientSessionEvidence } from "../shared/client-connection";
import type { McpTransportKind } from "./mcp-transport";

export interface SessionEvalContext {
  currentServerInstanceId: string;
  currentToolsetRevision: string;
  requiresToolsList: boolean;
  toolsSyncTimeoutMs: number;
  nowMs?: number;
}

export type SingleSessionVerdict =
  | "ready"
  | "no_tools"
  | "tools_stale"
  | "syncing_tools"
  | "tools_timeout";

export interface EvaluatedClientSession {
  evidence: ClientSessionEvidence;
  verdict: SingleSessionVerdict;
}

const VERDICT_PRIORITY: Record<SingleSessionVerdict, number> = {
  ready: 5,
  tools_stale: 4,
  syncing_tools: 3,
  no_tools: 2,
  tools_timeout: 1,
};

/**
 * 单会话原子证据评估器：
 * 严禁跨多个 sessionId 拼接 hasLiveSession、loadedToolCount 与 toolsetRevision，
 * 必须先在单一会话内形成完整不可拆分的判定，再在同客户端多会话间按优先级择优。
 */
export function evaluateSingleSession(
  ev: ClientSessionEvidence,
  ctx: SessionEvalContext,
): SingleSessionVerdict {
  const nowMs = ctx.nowMs ?? Date.now();
  if (!ctx.requiresToolsList) {
    const activeRevision = ev.listedToolsetRevision ?? ev.baselineToolsetRevision;
    if (
      activeRevision !== undefined &&
      activeRevision !== ctx.currentToolsetRevision
    ) {
      return "tools_stale";
    }
    if (ev.listedToolCount !== undefined && ev.listedToolCount === 0) {
      return "no_tools";
    }
    return "ready";
  }

  // readySignal === "tools_list"：必须由当前会话真实执行过 tools/list
  if (ev.toolsListedAt === undefined || ev.listedToolCount === undefined) {
    const elapsed = Math.max(0, nowMs - ev.initializedAt);
    return elapsed <= ctx.toolsSyncTimeoutMs ? "syncing_tools" : "tools_timeout";
  }

  if (ev.listedToolsetRevision !== ctx.currentToolsetRevision) {
    return "tools_stale";
  }

  if (ev.listedToolCount <= 0) {
    return "no_tools";
  }

  return "ready";
}

export class McpSessionTracker {
  readonly serverInstanceId = crypto.randomUUID();
  private readonly evidences = new Map<string, ClientSessionEvidence>();
  private readonly revokedClients = new Set<string>();
  /** 记录最近一次服务端向某客户端主动请求刷新的时间戳，用于有界等待窗口 */
  private readonly refreshRequestedAtByClient = new Map<string, number>();

  isClientRevoked(clientId?: string): boolean {
    if (!clientId) return false;
    return this.revokedClients.has(clientId.trim().toLowerCase());
  }

  markClientRevoked(clientId: string): void {
    const key = clientId.trim().toLowerCase();
    if (!key) return;
    this.revokedClients.add(key);
    this.refreshRequestedAtByClient.delete(key);
  }

  clearClientRevoked(clientId: string): void {
    const key = clientId.trim().toLowerCase();
    if (!key) return;
    this.revokedClients.delete(key);
  }

  markRefreshRequested(clientId: string, nowMs = Date.now()): void {
    const key = clientId.trim().toLowerCase();
    if (!key) return;
    this.refreshRequestedAtByClient.set(key, nowMs);
  }

  getRefreshRequestedAt(clientId: string): number | undefined {
    return this.refreshRequestedAtByClient.get(clientId.trim().toLowerCase());
  }

  recordInitialize(input: {
    sessionId: string;
    transport: McpTransportKind;
    clientName: string;
    clientVersion?: string;
    clientId?: string;
    bridgeInstanceId?: string;
    bridgeVersion?: string;
    baselineToolsetRevision?: string;
    nowMs?: number;
  }): ClientSessionEvidence {
    const now = input.nowMs ?? Date.now();
    const prev = this.evidences.get(input.sessionId);
    const next: ClientSessionEvidence = {
      sessionId: input.sessionId,
      serverInstanceId: this.serverInstanceId,
      clientId: input.clientId ?? prev?.clientId,
      clientName: input.clientName || prev?.clientName || "unknown-client",
      clientVersion: input.clientVersion ?? prev?.clientVersion,
      bridgeInstanceId: input.bridgeInstanceId ?? prev?.bridgeInstanceId,
      bridgeVersion: input.bridgeVersion ?? prev?.bridgeVersion,
      transport: input.transport,
      initializedAt: prev?.initializedAt ?? now,
      baselineToolsetRevision: input.baselineToolsetRevision ?? prev?.baselineToolsetRevision,
      lastSeenAt: now,
      streamConnected: prev?.streamConnected ?? false,
      toolsListedAt: prev?.toolsListedAt,
      listedToolsetRevision: prev?.listedToolsetRevision,
      listedToolCount: prev?.listedToolCount,
      lastSuccessfulToolCallAt: prev?.lastSuccessfulToolCallAt,
    };
    this.evidences.set(input.sessionId, next);
    return next;
  }

  touch(
    sessionId: string,
    transport: McpTransportKind,
    patch?: {
      clientName?: string;
      clientId?: string;
      bridgeInstanceId?: string;
      bridgeVersion?: string;
      streamConnected?: boolean;
      toolCallSucceeded?: boolean;
      nowMs?: number;
    },
  ): ClientSessionEvidence | undefined {
    const now = patch?.nowMs ?? Date.now();
    const existing = this.evidences.get(sessionId);
    if (!existing) {
      if (!patch?.clientName && !patch?.clientId) return undefined;
      const created: ClientSessionEvidence = {
        sessionId,
        serverInstanceId: this.serverInstanceId,
        clientId: patch.clientId,
        clientName: patch.clientName || patch.clientId || "unknown-client",
        bridgeInstanceId: patch.bridgeInstanceId,
        bridgeVersion: patch.bridgeVersion,
        transport,
        initializedAt: now,
        lastSeenAt: now,
        streamConnected: patch.streamConnected ?? false,
        ...(patch.toolCallSucceeded ? { lastSuccessfulToolCallAt: now } : {}),
      };
      this.evidences.set(sessionId, created);
      return created;
    }
    if (patch?.clientName) existing.clientName = patch.clientName;
    if (patch?.clientId) existing.clientId = patch.clientId;
    if (patch?.bridgeInstanceId) existing.bridgeInstanceId = patch.bridgeInstanceId;
    if (patch?.bridgeVersion) existing.bridgeVersion = patch.bridgeVersion;
    if (patch?.streamConnected !== undefined) existing.streamConnected = patch.streamConnected;
    if (patch?.toolCallSucceeded) existing.lastSuccessfulToolCallAt = now;
    existing.lastSeenAt = now;
    return existing;
  }

  recordToolsListed(
    sessionId: string,
    toolsetRevision: string,
    toolCount: number,
    nowMs = Date.now(),
  ): void {
    const ev = this.evidences.get(sessionId);
    if (!ev) return;
    ev.toolsListedAt = nowMs;
    ev.listedToolsetRevision = toolsetRevision;
    ev.listedToolCount = toolCount;
    ev.lastSeenAt = nowMs;
    if (ev.clientId) {
      this.refreshRequestedAtByClient.delete(ev.clientId.toLowerCase());
    }
  }

  deleteSession(sessionId: string): void {
    this.evidences.delete(sessionId);
  }

  getEvidence(sessionId: string): ClientSessionEvidence | undefined {
    return this.evidences.get(sessionId);
  }

  listEvidences(): ClientSessionEvidence[] {
    return Array.from(this.evidences.values());
  }

  /**
   * 针对指定客户端挑选唯一权威会话证据（绝不跨会话拼凑字段）。
   */
  pickBestSessionForClient(
    clientId: string,
    matchSessionToClients: (ev: Pick<ClientSessionEvidence, "clientName" | "clientId">) => string[],
    ctx: Omit<SessionEvalContext, "currentServerInstanceId">,
  ): EvaluatedClientSession | undefined {
    const target = clientId.trim().toLowerCase();
    if (!target || this.isClientRevoked(target)) return undefined;
    const fullCtx: SessionEvalContext = {
      ...ctx,
      currentServerInstanceId: this.serverInstanceId,
    };
    let best: EvaluatedClientSession | undefined;
    for (const ev of this.evidences.values()) {
      if (ev.serverInstanceId !== this.serverInstanceId) continue;
      // stdio-bridge 断开 SSE 流即被移除；若尚未建流但超过 30s 无活动则视为失联
      const matches = matchSessionToClients({
        clientName: ev.clientName,
        clientId: ev.clientId,
      }).some((id) => id.toLowerCase() === target);
      if (!matches) continue;
      const refreshAt = this.refreshRequestedAtByClient.get(target);
      const effectiveEv =
        refreshAt && (ev.toolsListedAt === undefined || ev.toolsListedAt < refreshAt)
          ? { ...ev, initializedAt: Math.max(ev.initializedAt, refreshAt), toolsListedAt: undefined, listedToolCount: undefined }
          : ev;
      const verdict = evaluateSingleSession(effectiveEv, fullCtx);
      if (!best) {
        best = { evidence: ev, verdict };
        continue;
      }
      const pNew = VERDICT_PRIORITY[verdict];
      const pOld = VERDICT_PRIORITY[best.verdict];
      if (pNew > pOld || (pNew === pOld && ev.lastSeenAt > best.evidence.lastSeenAt)) {
        best = { evidence: ev, verdict };
      }
    }
    return best;
  }
}
