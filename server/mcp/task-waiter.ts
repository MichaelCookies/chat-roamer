import { isMailNeedsReview } from "../../shared/mail-status";
import type {
  ContextMail,
  Harness,
  McpConfig,
  McpEffectiveSourceSummary,
  PeerStatusProbeResult,
} from "../../shared/types";
import { type ContextMailbox, isPidAlive } from "../services/context-mailbox";
import type { McpConfigStore } from "../services/mcp-config";
import { type McpExecutionScope, readConversationForMcp } from "../services/archive-query-service";

export interface ModelCatalogSummaryForMcp {
  defaultModel?: string;
  models: Array<{ id: string; label: string; shortLabel?: string; efforts?: string[] }>;
  serviceTiers?: string[];
}

export interface DispatchServices {
  mailbox: ContextMailbox;
  configStore: McpConfigStore;
  getEffectiveSources(config: McpConfig): McpEffectiveSourceSummary[];
  createConversation(input: Record<string, unknown>): ReturnType<ContextMailbox["enqueueAndStartCreate"]>;
  renameConversation(source: Harness, id: string, title: string): Promise<{ id: string; title: string } | null>;
  updateWorkspaceAlias(source: Harness, cwd: string, name: string): Promise<Record<string, string>>;
  wakeRunner(mail: ContextMail): Promise<void>;
  canWakeSource(id: Harness): boolean;
  canCreateSource(id: Harness): boolean;
  canRenameSource(id: Harness): boolean;
  isTaskRunning(mailId: string): boolean;
  cancelTask(mailId: string): Promise<ContextMail>;
  resetTaskHops(mailId: string, triggerNow: boolean): Promise<{ item: ContextMail; triggered: boolean; handedToStandby: boolean }>;
  getModelCatalogSummary?(id: Harness): Promise<ModelCatalogSummaryForMcp | undefined>;
}

export function resolveClientDisplayName(
  clientName: string,
  plugins: ReadonlyArray<{ id: string; name: string }>,
): string {
  const trimmed = clientName.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const normalized = lower
    .replace(/(?:-mcp)?-client$/i, "")
    .replace(/[-_.\s]+/g, "");
  for (const plugin of plugins) {
    const idLower = plugin.id.toLowerCase();
    const idCompact = idLower.replace(/[-_.\s]+/g, "");
    const nameLower = plugin.name.toLowerCase();
    const nameCompact = nameLower.replace(/[-_.\s]+/g, "");
    if (
      lower === idLower ||
      lower === nameLower ||
      normalized === idCompact ||
      normalized === nameCompact ||
      lower.startsWith(`${idLower}-`) ||
      lower.startsWith(`${idLower}_`) ||
      lower.includes(idLower) ||
      lower.includes(nameLower)
    ) {
      return plugin.name;
    }
  }
  return trimmed;
}

export async function resolveFuzzyModelInput(
  rawModel: unknown,
  target: Harness,
  deps: DispatchServices,
): Promise<string | undefined> {
  if (rawModel === undefined || rawModel === null) return undefined;
  if (typeof rawModel !== "string") throw new Error("model 参数必须为字符串");
  const trimmed = rawModel.trim();
  if (!trimmed) return undefined;
  const catalog = await deps.getModelCatalogSummary?.(target).catch(() => undefined);
  if (!catalog || catalog.models.length === 0) return trimmed;

  const lower = trimmed.toLowerCase();
  const compact = lower.replace(/[\s_-]+/g, "");
  const exact = catalog.models.find((m) => m.id.toLowerCase() === lower);
  if (exact) return exact.id;
  const byLabel = catalog.models.find(
    (m) =>
      m.label.toLowerCase() === lower ||
      m.shortLabel?.toLowerCase() === lower ||
      m.id.toLowerCase().replace(/[\s_-]+/g, "") === compact ||
      m.label.toLowerCase().replace(/[\s_-]+/g, "") === compact,
  );
  if (byLabel) return byLabel.id;
  const partial = catalog.models.find(
    (m) => m.id.toLowerCase().includes(lower) || m.label.toLowerCase().includes(lower),
  );
  if (partial) return partial.id;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._:/[\]-]{0,119}$/.test(trimmed)) {
    const candidates = catalog.models.slice(0, 8).map((m) => `${m.id} (${m.label})`).join(", ");
    throw new Error(`未匹配到模型 "${trimmed}"，可选模型：${candidates}`);
  }
  return trimmed;
}

export async function probeTaskPeerForMcp(
  deps: DispatchServices,
  scope: McpExecutionScope,
  targetItem: ContextMail,
): Promise<PeerStatusProbeResult> {
  const managedCliRunning =
    deps.isTaskRunning(targetItem.id) ||
    (targetItem.status === "running" &&
      typeof targetItem.ownerPid === "number" &&
      isPidAlive(targetItem.ownerPid));
  const managedPid =
    managedCliRunning && typeof targetItem.ownerPid === "number"
      ? targetItem.ownerPid
      : undefined;
  const inst = scope.registry.getEnabledInstance(targetItem.targetSource);
  const detail =
    targetItem.targetConversationId && inst
      ? await inst.getConversation(targetItem.targetConversationId, { live: true }).catch(() => null)
      : null;
  const activityState = detail?.activityState;
  const targetActivityStatus: PeerStatusProbeResult["targetActivityStatus"] = detail
    ? activityState === "writing" || activityState === "waiting_tool"
      ? "busy"
      : "idle"
    : "unknown";
  const lastRawTs = detail?.lastActivityAt || detail?.endedAt || detail?.updatedAt;
  const parsedTs = typeof lastRawTs === "string" ? Date.parse(lastRawTs) : NaN;
  const secondsSinceLastWrite = Number.isFinite(parsedTs)
    ? Math.max(0, Math.round((Date.now() - parsedTs) / 1000))
    : undefined;
  const turnCount = detail?.stats?.turnCount;
  const toolCallCount = detail?.stats?.toolCallCount;

  const summaryParts: string[] = [
    managedCliRunning ? "漫游机后台进程运行中" : "当前无漫游机后台进程",
  ];
  if (activityState === "writing") summaryParts.push("目标对话正在输出回复");
  else if (activityState === "waiting_tool") summaryParts.push("目标对话正在执行工具");
  else if (targetActivityStatus === "idle") summaryParts.push("目标对话当前空闲");
  else if (targetItem.isNewConversation && !targetItem.targetConversationId) summaryParts.push("正在等待新会话落盘");
  else summaryParts.push("暂未读取到目标会话实时文件");
  if (secondsSinceLastWrite !== undefined) {
    summaryParts.push(
      secondsSinceLastWrite < 60
        ? `最近落盘 ${secondsSinceLastWrite} 秒前`
        : `最近落盘 ${Math.floor(secondsSinceLastWrite / 60)} 分钟前`,
    );
  }
  if (typeof turnCount === "number" && turnCount > 0) summaryParts.push(`共 ${turnCount} 轮`);

  return {
    managedCliRunning,
    ...(managedPid !== undefined ? { managedPid } : {}),
    targetActivityStatus,
    ...(activityState ? { activityState } : {}),
    ...(secondsSinceLastWrite !== undefined ? { secondsSinceLastWrite } : {}),
    ...(typeof turnCount === "number" ? { turnCount } : {}),
    ...(typeof toolCallCount === "number" ? { toolCallCount } : {}),
    summaryText: summaryParts.join("，"),
  };
}

async function readLatestDeliveredReply(
  scope: McpExecutionScope,
  source: Harness,
  conversationId: string,
): Promise<{ reply: string; turnNumber: number; title?: string }> {
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const readRes = await readConversationForMcp(scope, {
        source,
        idOrUri: conversationId,
        live: true,
        mode: "recent",
        maxTurns: 2,
        maxCharsPerMessage: 12000,
      });
      const lastModel = [...readRes.messages]
        .reverse()
        .find((m) => m.role === "model" && m.text.trim().length > 0);
      if (lastModel) {
        return {
          reply: lastModel.text,
          turnNumber: lastModel.turnNumber || readRes.totalTurns || 1,
          title: readRes.title,
        };
      }
      if (attempt === 3) {
        return { reply: "", turnNumber: readRes.totalTurns || 1, title: readRes.title };
      }
    } catch {
      if (attempt === 3) return { reply: "", turnNumber: 1 };
    }
    await new Promise((r) => setTimeout(r, 45));
  }
  return { reply: "", turnNumber: 1 };
}

/**
 * 在当次 RPC 调用窗口内观察后台任务完成态：
 * 严格将“当次 RPC 等待连接”与“底层 CollabTaskService 子进程生命周期”物理隔离——
 * 若外部客户端在等待期间断开 HTTP/RPC 连接（signal abort），仅解绑本地等待监听器，绝不中断后台运行任务。
 */
export async function waitForTaskSettlementWindow(params: {
  deps: DispatchServices;
  scope: McpExecutionScope;
  taskId: string;
  waitMs: number;
  signal?: AbortSignal;
  requestedTitle?: string;
}): Promise<Record<string, unknown>> {
  const { deps, scope, taskId, waitMs, signal, requestedTitle } = params;
  const deadline = Date.now() + Math.max(0, waitMs);

  const findCurrent = async () => (await deps.mailbox.list()).find((m) => m.id === taskId) ?? null;
  let current = await findCurrent();
  if (!current) throw new Error(`未找到任务：${taskId}`);

  const isTerminalOrPaused = (item: ContextMail) =>
    item.status === "delivered" ||
    item.status === "cancelled" ||
    item.status === "paused_hop_limit" ||
    isMailNeedsReview(item) ||
    (item.status === "queued" && !deps.isTaskRunning(item.id) && !deps.mailbox.isTargetStandby(item));

  if (waitMs > 0 && !isTerminalOrPaused(current) && !signal?.aborted) {
    current = await new Promise<ContextMail | null>((resolve) => {
      let settled = false;
      let checking = false;
      let recheckNeeded = false;

      const cleanup = () => {
        unsubChange();
        clearInterval(pollTimer);
        clearTimeout(deadlineTimer);
        signal?.removeEventListener("abort", onRpcDisconnect);
      };

      const finish = (item: ContextMail | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(item);
      };

      const checkNow = () => {
        if (settled) return;
        if (checking) {
          recheckNeeded = true;
          return;
        }
        checking = true;
        void findCurrent()
          .then((latest) => {
            if (!latest || isTerminalOrPaused(latest) || Date.now() >= deadline) {
              finish(latest);
            } else {
              current = latest;
            }
          })
          .catch(() => undefined)
          .finally(() => {
            checking = false;
            if (!settled && recheckNeeded) {
              recheckNeeded = false;
              checkNow();
            }
          });
      };

      const onRpcDisconnect = () => {
        // 仅退出本次 RPC 观察窗口，绝不调用 cancelTask 或终止后台 CLI 子进程
        finish(current);
      };

      const unsubChange = deps.mailbox.onChange(checkNow);
      const pollTimer = setInterval(checkNow, 150);
      pollTimer.unref?.();
      const deadlineTimer = setTimeout(() => {
        void findCurrent().then(finish, () => finish(current));
      }, Math.max(1, deadline - Date.now()));
      deadlineTimer.unref?.();
      signal?.addEventListener("abort", onRpcDisconnect, { once: true });
      checkNow();
    });
  } else if (waitMs <= 0) {
    current = await findCurrent();
  }

  const finalItem = current ?? (await findCurrent());
  if (!finalItem) throw new Error(`任务不存在或已被清理：${taskId}`);

  let titleApplied: boolean | undefined;
  let titleWarning: string | undefined;
  if (requestedTitle && finalItem.targetConversationId) {
    if (deps.canRenameSource(finalItem.targetSource)) {
      try {
        const renamed = await deps.renameConversation(
          finalItem.targetSource,
          finalItem.targetConversationId,
          requestedTitle,
        );
        titleApplied = Boolean(renamed);
        if (!renamed) titleWarning = "会话已创建，但暂未查到会话记录以应用标题";
      } catch (err) {
        titleApplied = false;
        titleWarning = err instanceof Error ? err.message : "应用标题失败";
      }
    } else {
      titleApplied = false;
      titleWarning = "目标助手不支持底层改名，已使用默认标题";
    }
  }

  if (finalItem.status === "delivered") {
    const convId = finalItem.targetConversationId;
    const extracted = convId
      ? await readLatestDeliveredReply(scope, finalItem.targetSource, convId)
      : { reply: "", turnNumber: 1 };
    return {
      status: "completed",
      taskId: finalItem.id,
      source: finalItem.targetSource,
      ...(convId ? { conversationId: convId } : {}),
      turnNumber: extracted.turnNumber,
      reply: extracted.reply,
      ...(extracted.title ? { title: extracted.title } : {}),
      ...(titleApplied !== undefined ? { titleApplied } : {}),
      ...(titleWarning ? { titleWarning } : {}),
    };
  }

  if (isMailNeedsReview(finalItem)) {
    return {
      status: "needs_review",
      taskId: finalItem.id,
      source: finalItem.targetSource,
      ...(finalItem.targetConversationId ? { conversationId: finalItem.targetConversationId } : {}),
      error: finalItem.interruptedReason || finalItem.lastError || "后台执行中断，请在主程序核对结果",
    };
  }

  if (finalItem.status === "cancelled") {
    return {
      status: "cancelled",
      taskId: finalItem.id,
      source: finalItem.targetSource,
      ...(finalItem.targetConversationId ? { conversationId: finalItem.targetConversationId } : {}),
      ...(finalItem.lastError ? { reason: finalItem.lastError } : {}),
    };
  }

  if (finalItem.status === "paused_hop_limit") {
    return {
      status: "paused_hop_limit",
      taskId: finalItem.id,
      source: finalItem.targetSource,
      ...(finalItem.targetConversationId ? { conversationId: finalItem.targetConversationId } : {}),
      hopCount: finalItem.hopCount,
      maxHops: finalItem.maxHops,
      hint: "已达到连续自动联动上限，可在主程序确认继续或调用 roamer_task({ action: \"reset_hops\", taskId }) 重置本轮。",
    };
  }

  const stillRunning = finalItem.status === "running" || deps.isTaskRunning(finalItem.id);
  return {
    status: stillRunning ? "running" : finalItem.status,
    taskId: finalItem.id,
    source: finalItem.targetSource,
    ...(finalItem.targetConversationId ? { conversationId: finalItem.targetConversationId } : {}),
    executionPhase:
      finalItem.executionPhase ??
      (stillRunning
        ? finalItem.isNewConversation && !finalItem.targetConversationId
          ? "creating_session"
          : "running_turn"
        : finalItem.status),
    ...(titleApplied !== undefined ? { titleApplied } : {}),
    ...(titleWarning ? { titleWarning } : {}),
    nextCall: {
      tool: "roamer_task",
      arguments: {
        action: "wait",
        taskId: finalItem.id,
      },
    },
  };
}
