import path from "node:path";
import { isMailNeedsReview, isPendingMail } from "../../shared/mail-status";
import type {
  ContextMail,
  ConversationSummary,
  Harness,
  MailTargetProgress,
  MailWaitReasonCode,
} from "../../shared/types";
import { summaryActivity } from "../providers/activity";
import type { SourcePluginRegistry } from "../providers/registry";

function targetGroupKey(item: Pick<ContextMail, "targetSource" | "targetConversationId" | "targetCwd">): string {
  if (item.targetConversationId) {
    return `${item.targetSource}:id:${item.targetConversationId.toLowerCase()}`;
  }
  if (item.targetCwd) {
    return `${item.targetSource}:cwd:${item.targetCwd.toLowerCase()}`;
  }
  return `${item.targetSource}:any`;
}

function workspaceBasename(cwd?: string): string | undefined {
  const raw = cwd?.trim();
  if (!raw) return undefined;
  const cleaned = raw.replace(/[\\/]+$/, "");
  const name = path.basename(cleaned);
  return name || cleaned;
}

/**
 * 为后台 CLI 续跑构造目标会话活跃度探测回调：
 * 只要目标会话的落盘时间（updatedAt / endedAt / lastActivityAt）前进，就重置 15 分钟空闲计时器。
 */
export function buildTargetActivityProbe(
  registry: SourcePluginRegistry,
  mail: Pick<ContextMail, "targetSource" | "targetConversationId">,
): (() => Promise<number | null>) | undefined {
  const convId = mail.targetConversationId?.trim();
  if (!convId) return undefined;
  return async () => {
    const inst = registry.getEnabledInstance(mail.targetSource);
    if (!inst) return null;
    try {
      const list = await inst.listConversations({ live: true });
      const matched = list.items.find(
        (it) => it.id.toLowerCase() === convId.toLowerCase(),
      );
      if (!matched) return null;
      const timestamps = [
        matched.lastActivityAt,
        matched.endedAt,
        matched.updatedAt,
      ]
        .map((v) => (typeof v === "string" ? Date.parse(v) : NaN))
        .filter((n) => Number.isFinite(n));
      if (timestamps.length === 0) return null;
      return Math.max(...timestamps);
    } catch {
      return null;
    }
  };
}

export async function enrichMailboxItems(
  items: ContextMail[],
  options: {
    registry: SourcePluginRegistry;
    cli: Record<Harness, boolean>;
    allowAutoWake: boolean;
    isTaskRunning?: (mailId: string) => boolean;
  },
): Promise<ContextMail[]> {
  const { registry, cli, allowAutoWake, isTaskRunning } = options;
  const pending = items.filter((m) => isPendingMail(m));
  if (pending.length === 0) return items;

  const reviewTargets = new Set<string>();
  const runningTargets = new Set<string>();
  const runningConvKeys = new Set<string>();
  const sourceTargets = new Map<Harness, Set<string>>();

  for (const item of pending) {
    const key = targetGroupKey(item);
    const liveSupRunning = Boolean(isTaskRunning?.(item.id));
    if (isMailNeedsReview(item)) reviewTargets.add(key);
    if (item.status === "running" || liveSupRunning) {
      runningTargets.add(key);
      if (item.targetConversationId) {
        runningConvKeys.add(`${item.targetSource}:${item.targetConversationId.toLowerCase()}`);
      }
    }
    if (item.targetConversationId) {
      let set = sourceTargets.get(item.targetSource);
      if (!set) {
        set = new Set<string>();
        sourceTargets.set(item.targetSource, set);
      }
      set.add(item.targetConversationId.toLowerCase());
    }
  }

  // 仅针对当前队列实际涉及到的对话来源拉取一次摘要，避免全量扫盘
  const summaryByKey = new Map<string, { summary: ConversationSummary; progress: MailTargetProgress }>();
  await Promise.all(
    Array.from(sourceTargets.entries()).map(async ([sourceId, idSet]) => {
      const inst = registry.getEnabledInstance(sourceId);
      if (!inst) return;
      try {
        const list = await inst.listConversations({ live: false });
        const aliases = list.workspaceAliases ?? {};
        const canLive = registry.pluginHost.hasPermission(sourceId, "live_status");
        for (const summary of list.items) {
          const lowerId = summary.id.toLowerCase();
          if (!idSet.has(lowerId)) continue;
          let activityState = summary.activityState;
          let updatedAt = summary.lastActivityAt || summary.endedAt || summary.updatedAt;
          if (canLive) {
            try {
              const live = await summaryActivity(inst, summary);
              if (live) {
                activityState = live.activityState;
                if (live.lastActivityAt) updatedAt = live.lastActivityAt;
              }
            } catch {
              // 探测失败时保留摘要自带状态
            }
          }
          const cwd = summary.cwd;
          const workspaceName =
            (cwd && aliases[cwd]) ||
            workspaceBasename(cwd);
          const convKey = `${sourceId}:${lowerId}`;
          if (runningConvKeys.has(convKey) && (!activityState || activityState === "idle")) {
            activityState = "writing";
          }
          summaryByKey.set(convKey, {
            summary,
            progress: {
              activityState,
              updatedAt,
              turnCount: summary.stats?.turnCount,
              toolCallCount: summary.stats?.toolCallCount,
              workspaceName,
              conversationTitle: summary.title,
            },
          });
        }
        // 针对刚新建尚未进入索引快照、或正在后台实时执行的会话，直接按 ID 点读最新详情以刷新真实步数与时间戳
        for (const lowerId of idSet) {
          const convKey = `${sourceId}:${lowerId}`;
          if (summaryByKey.has(convKey) && !runningConvKeys.has(convKey)) continue;
          try {
            const detail = await inst.getConversation(lowerId, { live: true });
            if (!detail) continue;
            const cwd = detail.cwd;
            const workspaceName = (cwd && aliases[cwd]) || workspaceBasename(cwd);
            let activityState = detail.activityState;
            if (runningConvKeys.has(convKey) && (!activityState || activityState === "idle")) {
              activityState = "writing";
            }
            const updatedAt = detail.lastActivityAt || detail.endedAt || detail.updatedAt;
            summaryByKey.set(convKey, {
              summary: detail,
              progress: {
                activityState,
                updatedAt,
                turnCount: detail.stats?.turnCount,
                toolCallCount: detail.stats?.toolCallCount,
                workspaceName,
                conversationTitle: detail.title,
              },
            });
          } catch {
            // 刚分配 ID 尚未落盘首行时允许忽略
          }
        }
      } catch {
        // 单个源不可用时不影响其他队列展示
      }
    }),
  );

  return items.map((item) => {
    if (!isPendingMail(item)) return item;
    const key = targetGroupKey(item);
    const convKey = item.targetConversationId
      ? `${item.targetSource}:${item.targetConversationId.toLowerCase()}`
      : "";
    const resolved = convKey ? summaryByKey.get(convKey) : undefined;
    const progress: MailTargetProgress | undefined =
      resolved?.progress ??
      (item.targetCwd
        ? {
            workspaceName: workspaceBasename(item.targetCwd),
          }
        : undefined);

    const liveSupRunning = Boolean(isTaskRunning?.(item.id));
    const derivedPhase =
      item.executionPhase ??
      (item.status === "running"
        ? item.isNewConversation && !item.targetConversationId
          ? "creating_session"
          : "running_turn"
        : item.status);
    const canAbort =
      item.status === "queued" ||
      item.status === "paused_hop_limit" ||
      (item.status === "running" && liveSupRunning);

    if (item.status === "paused_hop_limit") {
      return {
        ...item,
        executionPhase: "paused_hop_limit",
        canAbort,
        waitReasonCode: "hop_limit",
        waitReasonText: `已达连续联动上限（${item.hopCount}/${item.maxHops} 轮），确认后可重置继续`,
        ...(progress ? { targetProgress: progress } : {}),
      };
    }

    if (item.status !== "queued") {
      return {
        ...item,
        executionPhase: derivedPhase,
        canAbort,
        ...(progress ? { targetProgress: progress } : {}),
      };
    }

    const plugin = registry.pluginHost.manifest(item.targetSource);
    const wakeableChannels = plugin?.sourceCapabilities?.wakeableChannels ?? [];
    const effectiveChannel = item.targetClientChannel ?? resolved?.summary.clientChannel;
    const channelWakeable =
      wakeableChannels.length > 0 &&
      (!effectiveChannel || wakeableChannels.includes(effectiveChannel));
    const targetBusy =
      progress?.activityState === "writing" ||
      progress?.activityState === "waiting_tool";

    let waitReasonCode: MailWaitReasonCode = "ready";
    let waitReasonText = "等待发送";

    if (reviewTargets.has(key)) {
      waitReasonCode = "blocked_by_review";
      waitReasonText = "等待上方暂停的任务确认";
    } else if (runningTargets.has(key)) {
      waitReasonCode = "target_running";
      waitReasonText = "同对话已有任务正在运行";
    } else if (targetBusy) {
      waitReasonCode = "target_busy";
      waitReasonText = "对方正在回复，空闲后自动发送";
    } else if (item.deliveryMode === "next_prompt") {
      waitReasonCode = "next_prompt";
      waitReasonText = "切回原软件发消息时自动带入";
    } else if (item.hopCount >= item.maxHops) {
      waitReasonCode = "hop_limit";
      waitReasonText = "已达自动往返上限，需手动发送";
    } else if (!item.targetConversationId || !channelWakeable || !cli[item.targetSource]) {
      waitReasonCode = "manual_only";
      waitReasonText = "切回原软件发消息或复制口令带入";
    } else if (!allowAutoWake) {
      waitReasonCode = "auto_wake_off";
      waitReasonText = "未开启自动继续，需手动发送";
    }

    return {
      ...item,
      executionPhase: derivedPhase,
      canAbort,
      waitReasonCode,
      waitReasonText,
      ...(progress ? { targetProgress: progress } : {}),
    };
  });
}
