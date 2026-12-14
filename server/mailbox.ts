import { acquireMailboxLock, transientIO } from "./mailbox-lock";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { isAutoClaimableMail, isMailNeedsReview } from "../shared/mail-status";
import { stripVerbatimPrefix } from "../shared/text-utils";
import type { ContextMail, Harness, HookEvent, MailReference, MailTarget, StandbySessionInfo } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { resolveAppDataDir } from "./env";

const links = {
  codex: /^codex:\/\/threads?\//i,
  claude: /^claude:\/\/sessions?\//i,
  antigravity: /^(?:conversation:\/\/|antigravity:\/\/conversations?\/)/i,
};
export function harness(raw: unknown): Harness {
  if (raw === "codex" || raw === "claude" || raw === "antigravity") return raw;
  throw new Error("不支持的目标客户端");
}

function identifier(raw: unknown): string {
  if (typeof raw !== "string" || !/^[\w][\w.:-]{0,199}$/.test(raw)) throw new Error("无效的会话或链 ID");
  return raw;
}

export function normalizeCwd(raw: unknown): string {
  if (typeof raw !== "string" || raw.length > 4096 || /[\x00-\x1f]/.test(raw)) throw new Error("工作区路径无效");
  const cwd = stripVerbatimPrefix(raw.trim().replace(/^\/\/\?\//, "\\\\?\\"));
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(cwd)) {
    const win = path.win32.normalize(cwd).replace(/\\/g, "/").toLowerCase();
    return win.length > 3 ? win.replace(/\/$/, "") : win;
  }
  if (!cwd.startsWith("/")) throw new Error("请使用工作区绝对路径");
  return path.posix.normalize(cwd).replace(/\/$/, "") || "/";
}

export function mailTarget(input: Record<string, unknown>, receiving = false): MailTarget {
  const targetSource = harness(input.targetSource);
  const raw = input.targetConversationId;
  const targetConversationId = raw === undefined ? undefined : identifier(
    typeof raw === "string" ? raw.trim().replace(links[targetSource], "").replace(/\/$/, "") : raw,
  ).toLowerCase();
  const targetCwd = input.targetCwd === undefined ? undefined : normalizeCwd(input.targetCwd);
  if ((!targetConversationId && !targetCwd) || (!receiving && targetConversationId && targetCwd)) {
    throw new Error("请在会话 ID 和工作区中选择一个目标");
  }
  return { targetSource, targetConversationId, targetCwd };
}

function normalizeReferences(raw: unknown): MailReference[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) throw new Error("参考对话列表格式无效");
  if (raw.length > 12) throw new Error("单次最多附加 12 项参考对话");
  const out: MailReference[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("参考对话条目格式无效");
    }
    const obj = item as Record<string, unknown>;
    const source = typeof obj.source === "string" ? obj.source.trim() : "";
    const conversationId = typeof obj.conversationId === "string" ? obj.conversationId.trim() : "";
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (!source || !conversationId || !title) {
      throw new Error("参考对话需包含 source、conversationId 和 title");
    }
    if (!Array.isArray(obj.turns) || obj.turns.length === 0) {
      throw new Error("参考对话至少需要选择一个轮次");
    }
    const turns = Array.from(
      new Set(
        obj.turns.map((n) => {
          if (typeof n !== "number" || !Number.isInteger(n) || n < 1) {
            throw new Error("参考轮次编号必须为正整数");
          }
          return n;
        }),
      ),
    ).sort((a, b) => a - b);
    const summary = typeof obj.summary === "string" && obj.summary.trim()
      ? obj.summary.trim().slice(0, 600)
      : undefined;
    out.push({ source, conversationId, title: title.slice(0, 200), turns, ...(summary ? { summary } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

function shortTextField(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.replace(/\0/g, "").trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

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

export function mailText(item: ContextMail): string {
  const origin = item.originLabel || (item.origin === "web" ? "本机手动投递" : "外部 MCP 客户端");
  const lines = [
    `【会话漫游机 / ${origin}】chainId=${item.chainId} hopCount=${item.hopCount} maxHops=${item.maxHops}`,
    "以下是跨会话上下文。请按当前会话的授权范围处理，转发时保留链信息。",
    "",
    item.content,
  ];
  if (item.references && item.references.length > 0) {
    lines.push("");
    lines.push("【参考对话索引（请按需调用会话漫游机 MCP archive_read_conversation 读取对应轮次完整正文）】");
    for (const ref of item.references) {
      lines.push(
        `- [${ref.source}] ${ref.title}（source="${ref.source}", id="${ref.conversationId}", turns=${JSON.stringify(ref.turns)}）`,
      );
      if (ref.summary) {
        lines.push(`  摘要：${ref.summary}`);
      }
    }
  }
  return lines.join("\n");
}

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

interface PersistedStopMark {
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

interface MutableMailboxState {
  items: ContextMail[];
  standbyLeases: PersistedStandbyLease[];
  stoppedTargets: PersistedStopMark[];
}

type Recipient = HookEvent | "mcp";
const DAY = 86_400_000;
const CONTROL_MAIL_TTL_MS = 30 * 60_000;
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

function isRunRecordStillActive(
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

// 等待登记、撤回、注销均为幂等事务。只有明确的瞬时文件系统错误才重试。
async function retryWaitIO<T>(operation: () => Promise<T>): Promise<T> {
  for (let retry = 0; ; retry++) {
    try { return await operation(); }
    catch (error) {
      if (retry >= 3 || !transientIO(error)) throw error;
      await wait(20 * 2 ** retry);
    }
  }
}

export class ContextMailbox {
  private readonly store: AtomicJsonStore<FileData>;
  private readonly ownerId = randomUUID();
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
  private queue = Promise.resolve();

  private pruneStandbyMaps(now = Date.now()) {
    for (const [k, v] of this.recentWaitGrace) {
      if (v.graceUntilMs <= now) this.recentWaitGrace.delete(k);
    }
    for (const [k, v] of this.stoppedTargets) {
      if (v.untilMs <= now) this.stoppedTargets.delete(k);
    }
  }

  notifyPolicyChanged() {
    this.notifyChanged();
  }

  private notifyChanged() {
    for (const listener of Array.from(this.changeListeners)) {
      try {
        listener();
      } catch {
        // ignore listener failure
      }
    }
  }

  constructor(dir = resolveAppDataDir()) {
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
  private transaction<T>(change: (state: MutableMailboxState) => T): Promise<T> {
    const run = this.queue.then(async () => {
      const lock = this.store.path + ".lock";
      await fs.mkdir(path.dirname(lock), { recursive: true });
      const lease = await acquireMailboxLock(lock);
      try {
        let result!: T;
        await this.store.update((current) => {
          const now = Date.now();
          // 运行中与中断待核对的任务不受排队 expiresAt 自动删除，避免丢失互斥记录或待核对现场。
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

  async list() {
    let { items } = this.store.readSync().data;
    const now = Date.now();
    if (items.some((item) => item.status === "running" && !isRunRecordStillActive(item, now))) {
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

  private buildMailItem(
    state: MutableMailboxState,
    input: Record<string, unknown>,
    origin: ContextMail["origin"],
  ): ContextMail {
    const address = mailTarget(input);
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
    const targetClientChannel =
      input.targetClientChannel === "desktop" || input.targetClientChannel === "cli"
        ? input.targetClientChannel
        : undefined;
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
      this.pruneStandbyMaps();
      for (const [k, v] of this.stoppedTargets) {
        if (matchesStandbyTarget(v, address)) this.stoppedTargets.delete(k);
      }
      state.stoppedTargets = state.stoppedTargets.filter(
        (s) => !matchesStandbyTarget(s, address),
      );
    }
    if (collabKind) {
      // 新开启待命或结对时，自动作废同一目标未领取的同类型旧握手控制消息，防止残留污染后续普通对话。
      for (let i = 0; i < items.length; i++) {
        const prev = items[i];
        if (prev.status !== "queued" || prev.collabKind !== collabKind) continue;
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
    const addr = mailTarget(input, true);
    const { targetSource, targetConversationId, targetCwd } = addr;
    const dirs = new Set([targetCwd]);
    if (by !== "mcp" && Array.isArray(input.workspacePaths)) {
      for (const cwd of input.workspacePaths.slice(0, 32)) dirs.add(normalizeCwd(cwd));
    }
    return this.transaction((state) => {
      const items = state.items;
      if (!stillConnected()) return null;
      if (authorize && !authorize()) return null;
      if (by === "mcp") {
        this.pruneStandbyMaps();
        for (const stopMark of this.stoppedTargets.values()) {
          if (matchesStandbyTarget(stopMark, addr)) return null;
        }
        for (const stopMark of state.stoppedTargets) {
          if (matchesStandbyTarget(stopMark, addr)) return null;
        }
      }
      const matches = (m: ContextMail) =>
        m.targetSource === targetSource &&
        (m.targetConversationId
          ? m.targetConversationId === targetConversationId
          : Boolean(m.targetCwd && dirs.has(m.targetCwd)));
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

  cancel(id: string) {
    return this.transaction(({ items }) => {
      const i = items.findIndex((m) => m.id === id);
      if (i < 0) throw new Error("该任务不存在或已过期");
      const current = items[i];
      if (current.status === "running") {
        throw new Error("该任务已在后台运行中，无法直接取消");
      }
      if (current.status === "delivered") {
        throw new Error("该任务已发送完成");
      }
      if (current.status === "cancelled") {
        throw new Error("该任务已取消");
      }
      return (items[i] = { ...current, status: "cancelled" });
    });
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
      return Boolean(addr.targetCwd && m.targetCwd && m.targetCwd === addr.targetCwd);
    });
  }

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

  private isStoppedNow(addr: MailTarget, diskStops?: PersistedStopMark[], now = Date.now()): boolean {
    for (const stopMark of this.stoppedTargets.values()) {
      if (stopMark.untilMs > now && matchesStandbyTarget(stopMark, addr)) return true;
    }
    const persisted = diskStops ?? this.store.readSync().data.stoppedTargets ?? [];
    for (const stopMark of persisted) {
      if (stopMark.untilMs > now && matchesStandbyTarget(stopMark, addr)) return true;
    }
    return false;
  }

  listStandbySessions(): StandbySessionInfo[] {
    const now = Date.now();
    this.pruneStandbyMaps(now);
    const disk = this.store.readSync().data;
    const diskStops = (disk.stoppedTargets ?? []).filter((s) => s.untilMs > now);
    const byKey = new Map<string, StandbySessionInfo>();

    const put = (key: string, info: StandbySessionInfo, addr: MailTarget) => {
      if (this.isStoppedNow(addr, diskStops, now)) return;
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

    for (const s of disk.standbyLeases ?? []) {
      if (Date.parse(s.expiresAt) <= now) continue;
      if (s.ownerId !== this.ownerId && !isPidAlive(s.ownerPid)) continue;
      if (s.ownerId === this.ownerId && s.state === "waiting") {
        // 本进程自己的活跃 waiter 以内存实时表为准，避免异步清理瞬间的陈旧显示
        const stillLive = Array.from(this.activeWaiters.values()).some((w) => w.id === s.id);
        if (!stillLive) continue;
      }
      const addr: MailTarget = {
        targetSource: s.source,
        targetConversationId: s.conversationId,
        targetCwd: s.cwd,
      };
      put(
        standbyTargetKey(addr),
        {
          source: s.source,
          ...(s.conversationId ? { conversationId: s.conversationId } : {}),
          ...(s.cwd ? { cwd: s.cwd } : {}),
          state: s.state,
          startedAt: s.startedAt,
          updatedAt: s.updatedAt,
          expiresAt: s.expiresAt,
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
    const addr = mailTarget(input, true);
    const now = Date.now();
    this.pruneStandbyMaps(now);
    const targetKey = standbyTargetKey(addr);
    const untilMs = now + STANDBY_STOP_HOLD_MS;
    this.stoppedTargets.set(targetKey, {
      source: addr.targetSource,
      conversationId: addr.targetConversationId,
      cwd: addr.targetCwd,
      untilMs,
    });
    for (const [k, g] of this.recentWaitGrace) {
      if (matchesStandbyTarget(g, addr)) {
        this.recentWaitGrace.delete(k);
      }
    }
    let localStopped = 0;
    for (const w of Array.from(this.activeWaiters.values())) {
      if (matchesStandbyTarget(w, addr)) {
        w.stop();
        localStopped += 1;
      }
    }
    const normalizedChain =
      typeof chainId === "string" && chainId.trim() ? chainId.trim() : undefined;
    const { remoteStopped, cancelledQueued } = await this.transaction((state) => {
      let remoteCount = 0;
      state.standbyLeases = state.standbyLeases.filter((s) => {
        if (!matchesStandbyTarget(s, addr)) return true;
        if (s.ownerId !== this.ownerId && s.state === "waiting" && isPidAlive(s.ownerPid)) {
          remoteCount += 1;
        }
        return false;
      });
      state.stoppedTargets = state.stoppedTargets.filter(
        (s) => !matchesStandbyTarget(s, addr),
      );
      state.stoppedTargets.push({
        key: targetKey,
        source: addr.targetSource,
        ...(addr.targetConversationId ? { conversationId: addr.targetConversationId } : {}),
        ...(addr.targetCwd ? { cwd: addr.targetCwd } : {}),
        untilMs,
      });

      let count = 0;
      for (let i = 0; i < state.items.length; i++) {
        const m = state.items[i];
        if (m.status !== "queued") continue;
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
      return { remoteStopped: remoteCount, cancelledQueued: count };
    });
    this.notifyChanged();
    return {
      stoppedWaiters: localStopped + remoteStopped,
      cancelledQueued,
    };
  }

  /**
   * 原地阻塞等待并认领一条发往当前会话/工作区的待处理消息，在锁内原子复核超时、连接、停止标记与实时授权。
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
    const addr = mailTarget(input, true);
    if (options.authorize && !options.authorize()) {
      throw new Error("当前 MCP 权限未开放该会话的等待读取");
    }
    const startNow = Date.now();
    const deadlineMs = startNow + Math.max(0, options.timeoutMs);
    this.pruneStandbyMaps(startNow);
    const graceKey = standbyTargetKey(addr);
    const waiterId = randomUUID();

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

    const initial = await retryWaitIO(() => this.transaction((state) => {
      if (options.authorize && !options.authorize()) {
        throw new Error("当前 MCP 权限未开放该会话的等待读取");
      }
      let hitStop = false;
      for (const [k, stopMark] of this.stoppedTargets) {
        if (matchesStandbyTarget(stopMark, addr)) {
          this.stoppedTargets.delete(k);
          hitStop = true;
        }
      }
      const nextStops = state.stoppedTargets.filter((s) => {
        if (matchesStandbyTarget(s, addr)) {
          hitStop = true;
          return false;
        }
        return true;
      });
      if (hitStop) {
        state.stoppedTargets = nextStops;
        state.standbyLeases = state.standbyLeases.filter(
          (s) => !matchesStandbyTarget(s, addr),
        );
        return { kind: "stopped" as const };
      }

      if (!isConnAlive()) {
        return { kind: "aborted" as const };
      }

      if (options.timeoutMs > 0 && Date.now() >= deadlineMs) return { kind: "timeout" as const };
      const matches = (m: ContextMail) =>
        m.targetSource === addr.targetSource &&
        (m.targetConversationId
          ? m.targetConversationId === addr.targetConversationId
          : Boolean(m.targetCwd && addr.targetCwd && m.targetCwd === addr.targetCwd));
      const idx = state.items.findIndex((m) => isAutoClaimableMail(m) && matches(m));
      if (idx >= 0) {
        const nowIso = new Date().toISOString();
        const claimed: ContextMail = {
          ...state.items[idx],
          status: "delivered",
          recipientId: addr.targetConversationId,
          deliveredAt: nowIso,
          completedAt: nowIso,
          deliveredBy: "mcp",
        };
        state.items[idx] = claimed;
        state.standbyLeases = state.standbyLeases.filter(
          (s) => !matchesStandbyTarget(s, addr),
        );
        return { kind: "claimed" as const, item: claimed };
      }

      if (options.timeoutMs <= 0) {
        return { kind: "timeout" as const };
      }

      let priorStarted = existingStartedAt;
      state.standbyLeases = state.standbyLeases.filter((s) => {
        if (matchesStandbyTarget(s, addr)) {
          priorStarted = priorStarted ?? s.startedAt;
          if (s.ownerId === this.ownerId && s.state === "grace") return false;
        }
        return true;
      });
      const nowIso = new Date().toISOString();
      const startedAt = priorStarted ?? nowIso;
      state.standbyLeases.push({
        id: waiterId,
        ownerId: this.ownerId,
        ownerPid: process.pid,
        source: addr.targetSource,
        ...(addr.targetConversationId ? { conversationId: addr.targetConversationId } : {}),
        ...(addr.targetCwd ? { cwd: addr.targetCwd } : {}),
        state: "waiting",
        startedAt,
        updatedAt: nowIso,
        expiresAt: new Date(deadlineMs + 2000).toISOString(),
      });
      return { kind: "waiting" as const, startedAt, nowIso };
    }));

    if (initial.kind === "stopped") return { item: null, timedOut: false, stopped: true };
    if (initial.kind === "aborted") return { item: null, timedOut: false };
    if (initial.kind === "timeout") return { item: null, timedOut: true };
    if (initial.kind === "claimed") return deliver(initial.item);

    const { startedAt, nowIso } = initial;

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
        // 一旦开始领取，等事务返回后再处理超时/停止。已提交的领取优先于超时。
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

        void retryWaitIO(() => this.transaction((state) => {
          state.standbyLeases = state.standbyLeases.filter((s) => {
            if (s.id === waiterId) return false;
            if (!keepGrace && matchesStandbyTarget(s, addr) && s.state === "grace") {
              return false;
            }
            return true;
          });
          if (keepGrace) {
            state.standbyLeases.push({
              id: randomUUID(),
              ownerId: this.ownerId,
              ownerPid: process.pid,
              source: addr.targetSource,
              ...(addr.targetConversationId ? { conversationId: addr.targetConversationId } : {}),
              ...(addr.targetCwd ? { cwd: addr.targetCwd } : {}),
              state: "grace",
              startedAt,
              updatedAt: finishIso,
              expiresAt: new Date(finishNow + STANDBY_GRACE_MS).toISOString(),
            });
          }
        }))
          .catch(() => undefined)
          .finally(() => {
            if (authError) reject(authError);
            else if (item) resolve(deliver(item));
            else resolve({ item, timedOut, ...(stopped ? { stopped: true } : {}) });
          });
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

      const consumeCrossProcessStop = async (): Promise<boolean> => {
        return this.transaction((state) => {
          let hit = false;
          for (const [k, stopMark] of this.stoppedTargets) {
            if (matchesStandbyTarget(stopMark, addr)) {
              this.stoppedTargets.delete(k);
              hit = true;
            }
          }
          state.stoppedTargets = state.stoppedTargets.filter((s) => {
            if (matchesStandbyTarget(s, addr)) {
              hit = true;
              return false;
            }
            return true;
          });
          if (hit) {
            state.standbyLeases = state.standbyLeases.filter(
              (s) => s.id !== waiterId && !matchesStandbyTarget(s, addr),
            );
          }
          return hit;
        });
      };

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
          // 保持空闲期无锁。同步读错误也由下方统一处理，不从定时器抛出。
          const snapshot = this.store.readSync().data;
          const hasStop = this.isStoppedNow(addr, snapshot.stoppedTargets ?? []);
          const hasCandidate = snapshot.items.some((m) =>
            isAutoClaimableMail(m) && m.targetSource === addr.targetSource &&
            (m.targetConversationId ? m.targetConversationId === addr.targetConversationId
              : Boolean(m.targetCwd && addr.targetCwd && m.targetCwd === addr.targetCwd)),
          );
          if (!hasStop && !hasCandidate) return;
          if (hasStop && (await consumeCrossProcessStop())) return finish(null, false, true);
          const claimed = await this.claim(
            input, "mcp", () => !deferred && isConnAlive() && Date.now() < deadlineMs, options.authorize,
          );
          if (claimed) return finish(claimed, false);
          if (options.authorize && !options.authorize()) {
            return finish(null, false, false, new Error("等待期间 MCP 权限已变更或撤销"));
          }
          if (await consumeCrossProcessStop()) finish(null, false, true);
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
