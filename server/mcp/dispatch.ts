import { randomUUID } from "node:crypto";
import { normalizeWorkspaceCwdKey } from "../meta-store";
import { isMailNeedsReview, matchesMailAddress } from "../../shared/mail-status";
import { getProductConfig } from "../../shared/product";
import type { ContextMail, Harness, McpConfig } from "../../shared/types";
import { harness, mailTarget, mailText, normalizeCwd } from "../../core/mailbox-engine";
import {
  type McpExecutionScope,
  getProjectProgressForMcp,
  listConversationsForMcp,
  listSourcesForMcp,
  probeConversationActivityForMcp,
  readConversationForMcp,
  searchConversationsForMcp,
} from "../services/archive-query-service";
import {
  type DispatchServices,
  type ModelCatalogSummaryForMcp,
  probeTaskPeerForMcp,
  resolveClientDisplayName,
  resolveFuzzyModelInput,
  waitForTaskSettlementWindow,
} from "./task-waiter";

export type { DispatchServices, ModelCatalogSummaryForMcp } from "./task-waiter";

/** 只处理已通过网关授权的 2.0 `roamer_*` 高层意图工具调用。 */
export async function dispatchTool(
  deps: DispatchServices,
  scope: McpExecutionScope,
  config: McpConfig,
  toolName: string,
  args: Record<string, unknown>,
  clientName: string,
  _isMail: boolean,
  signal?: AbortSignal,
): Promise<unknown> {
  if (toolName === "roamer_sources") {
    const base = listSourcesForMcp(scope);
    const includeModels = args.includeModels !== false;
    const enrichedSources = await Promise.all(
      base.sources.map(async (s) => {
        const h = s.id as Harness;
        const isCollab = Boolean(s.capabilities.supportsCollaboration);
        const cliAvailable = isCollab ? deps.canWakeSource(h) : false;
        const canWakeNow =
          isCollab && cliAvailable && (s.capabilities.wakeableChannels?.length ?? 0) > 0;
        const canCreateCli = isCollab && cliAvailable && deps.canCreateSource(h);
        const canNativeRename = isCollab && deps.canRenameSource(h);
        let models: ModelCatalogSummaryForMcp | undefined;
        if (includeModels && s.capabilities.supportsModelSelection && deps.getModelCatalogSummary) {
          models = await deps.getModelCatalogSummary(h).catch(() => undefined);
        }
        return {
          ...s,
          runtime: { cliAvailable, canWakeNow, canCreateCli, canNativeRename },
          ...(models ? { models } : {}),
        };
      }),
    );
    return {
      ...base,
      mcpPolicy: {
        allowInjection: config.allowInjection,
        allowAutoWake: config.allowAutoWake,
        askEnabled: config.allowInjection && config.enabledTools.includes("roamer_ask"),
        taskEnabled: config.allowInjection && config.enabledTools.includes("roamer_task"),
        standbyEnabled: config.allowInjection && config.enabledTools.includes("roamer_standby"),
        renameEnabled: config.allowInjection && config.enabledTools.includes("roamer_rename"),
      },
      sources: enrichedSources,
    };
  }

  if (toolName === "roamer_search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const source = typeof args.source === "string" && args.source.trim() ? args.source.trim() : undefined;
    const cwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : undefined;
    const limit = typeof args.limit === "number" ? args.limit : undefined;

    if (args.groupBy === "workspace") {
      return getProjectProgressForMcp(scope, {
        cwdOrKeyword: cwd || query,
        sources: source ? [source] : undefined,
        maxConversations: limit,
      });
    }
    if (query && args.live !== true) {
      return searchConversationsForMcp(scope, {
        query,
        source,
        cwd,
        includeThoughts: typeof args.includeThoughts === "boolean" ? args.includeThoughts : undefined,
        includeArchived: typeof args.includeArchived === "boolean" ? args.includeArchived : undefined,
        limit,
      });
    }
    return listConversationsForMcp(scope, {
      source,
      query: query || undefined,
      cwd,
      live: args.live === true,
      limit,
      includeArchived: typeof args.includeArchived === "boolean" ? args.includeArchived : undefined,
      includeInternal: typeof args.includeInternal === "boolean" ? args.includeInternal : undefined,
    });
  }

  if (toolName === "roamer_read") {
    const ref = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
    if (!ref) throw new Error("请提供 conversationId");
    const readResult = await readConversationForMcp(scope, {
      source: typeof args.source === "string" && args.source.trim() ? args.source.trim() : undefined,
      idOrUri: ref,
      live: typeof args.live === "boolean" ? args.live : undefined,
      sinceTurn: typeof args.sinceTurn === "number" ? args.sinceTurn : undefined,
      sinceMessageId: typeof args.sinceMessageId === "string" ? args.sinceMessageId : undefined,
      mode:
        args.mode === "recent" || args.mode === "summary" || args.mode === "range" || args.mode === "full"
          ? args.mode
          : undefined,
      turnStart: typeof args.turnStart === "number" ? args.turnStart : undefined,
      turnEnd: typeof args.turnEnd === "number" ? args.turnEnd : undefined,
      maxTurns: typeof args.maxTurns === "number" ? args.maxTurns : undefined,
      includeToolCalls: typeof args.includeTools === "boolean" ? args.includeTools : undefined,
      includeThoughts: typeof args.includeThoughts === "boolean" ? args.includeThoughts : undefined,
      maxCharsPerMessage: typeof args.maxCharsPerMessage === "number" ? args.maxCharsPerMessage : undefined,
    });
    if (!scope.registry.capabilities(readResult.source).supportsCollaboration) {
      return readResult;
    }
    const targetId = readResult.id.toLowerCase();
    let normalizedCwd: string | undefined;
    if (readResult.cwd) {
      try { normalizedCwd = normalizeCwd(readResult.cwd); } catch { normalizedCwd = undefined; }
    }
    const items = await deps.mailbox.list();
    let queuedCount = 0;
    let runningCount = 0;
    let pausedHopLimitCount = 0;
    let needsReviewCount = 0;
    const address = { targetSource: readResult.source, targetConversationId: targetId, targetCwd: normalizedCwd };
    for (const m of items) {
      if (!matchesMailAddress(m, address)) continue;
      if (isMailNeedsReview(m)) needsReviewCount += 1;
      else if (m.status === "paused_hop_limit") pausedHopLimitCount += 1;
      else if (m.status === "queued") queuedCount += 1;
      else if (m.status === "running") runningCount += 1;
    }
    return {
      ...readResult,
      collaborationStatus: {
        activityState: readResult.activityState ?? "idle",
        standbyWaiting: deps.mailbox.isTargetStandby({
          targetSource: readResult.source,
          targetConversationId: readResult.id,
          targetCwd: readResult.cwd,
        }),
        queuedCount,
        runningCount,
        ...(pausedHopLimitCount > 0 ? { pausedHopLimitCount } : {}),
        ...(needsReviewCount > 0 ? { needsReviewCount } : {}),
      },
    };
  }

  if (toolName === "roamer_ask") {
    const target = harness(args.source, scope.registry.pluginHost);
    if (!scope.allowedSourceIds.includes(target)) {
      throw new Error("目标数据源未在主程序 MCP 配置中授权");
    }
    const prompt = typeof args.prompt === "string" ? args.prompt.trim() : "";
    if (!prompt || prompt.length > 24000 || prompt.includes("\0")) {
      throw new Error("prompt 需为 1 至 24000 字符的非空文本");
    }
    const rawWaitSec = args.waitSec === undefined ? 50 : Number(args.waitSec);
    if (!Number.isFinite(rawWaitSec) || rawWaitSec < 0 || rawWaitSec > 300) {
      throw new Error("waitSec 需为 0 至 300 秒之间的数值");
    }
    const waitMs = Math.round(rawWaitSec * 1000);
    const resolvedModel = await resolveFuzzyModelInput(args.model, target, deps);
    const requestedTitle = typeof args.title === "string" ? args.title.trim() : "";
    if (requestedTitle.length > 120) throw new Error("title 不能超过 120 个字符");
    const displayClient = resolveClientDisplayName(clientName, scope.registry.listPlugins());
    const effectiveMaxHops =
      typeof args.maxHops === "number" && Number.isInteger(args.maxHops) && args.maxHops >= 1 && args.maxHops <= 10
        ? args.maxHops
        : config.defaultMaxHops;
    const rawConvId = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
    // 指定通知目的地不等于证明调用方身份。仅允许向本次授权内可验证的会话投递无正文通知。
    let route: { replyToSource: Harness; replyToConversationId: string } | undefined;
    if (args.replyTo !== undefined) {
      if (!args.replyTo || typeof args.replyTo !== "object" || Array.isArray(args.replyTo)) throw new Error("回执地址无效");
      const { source, conversationId } = args.replyTo as Record<string, unknown>;
      const dest = mailTarget({ targetSource: source, targetConversationId: conversationId }, true, scope.registry.pluginHost);
      if (!dest.targetConversationId || !scope.allowedSourceIds.includes(dest.targetSource)) throw new Error("回执数据源未授权");
      const visible = await probeConversationActivityForMcp(scope, dest.targetSource, dest.targetConversationId);
      if (visible.status !== "busy" && visible.status !== "idle") throw new Error("无法确认回执目标会话，请核对地址与授权");
      route = { replyToSource: dest.targetSource, replyToConversationId: dest.targetConversationId };
    }

    if (!rawConvId) {
      const rawCwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
      const effectiveChainId =
        typeof args.chainId === "string" && args.chainId.trim() ? args.chainId.trim() : randomUUID();
      const created = await deps.createConversation({
        ...route,
        targetSource: target,
        ...(rawCwd ? { targetCwd: rawCwd, workspaceMode: "bound" } : { workspaceMode: "scratch" }),
        ...(requestedTitle ? { targetTitle: requestedTitle } : {}),
        ...(typeof args.storageProfileId === "string" ? { targetStorageProfileId: args.storageProfileId } : {}),
        content: prompt,
        ...(resolvedModel ? { targetModel: resolvedModel } : {}),
        ...(typeof args.effort === "string" ? { targetEffort: args.effort } : {}),
        ...(typeof args.serviceTier === "string" ? { targetServiceTier: args.serviceTier } : {}),
        ...(args.references !== undefined ? { references: args.references } : {}),
        originLabel: `来自 ${displayClient || clientName}`,
        chainId: effectiveChainId,
        maxHops: effectiveMaxHops,
      });

      if (waitMs <= 0) {
        let titleApplied: boolean | undefined;
        let titleWarning: string | undefined;
        if (requestedTitle && created.conversationId) {
          if (deps.canRenameSource(target)) {
            titleApplied = Boolean(
              await deps.renameConversation(target, created.conversationId, requestedTitle).catch(() => null),
            );
          } else {
            titleApplied = false;
            titleWarning = "目标助手不支持底层改名，已使用默认标题";
          }
        }
        return {
          status: "running",
          taskId: created.item.id,
          source: target,
          ...(created.conversationId ? { conversationId: created.conversationId } : {}),
          ...(titleApplied !== undefined ? { titleApplied } : {}),
          ...(titleWarning ? { titleWarning } : {}),
          nextCall: { tool: "roamer_task", arguments: { action: "wait", taskId: created.item.id } },
        };
      }
      return waitForTaskSettlementWindow({
        deps,
        scope,
        taskId: created.item.id,
        waitMs,
        signal,
        requestedTitle: requestedTitle || undefined,
      });
    }

    const parsedTarget = mailTarget(
      { targetSource: target, targetConversationId: rawConvId },
      false,
      scope.registry.pluginHost,
    );
    const standbyWaiting = deps.mailbox.isTargetStandby(parsedTarget);
    const hasPendingReview = await deps.mailbox.hasUnresolvedReviewForTarget(parsedTarget);
    const probe = await probeConversationActivityForMcp(scope, target, parsedTarget.targetConversationId!);
    if (probe.status === "denied") throw new Error(probe.reason || "当前隐私策略禁止访问该对话");
    const targetClientChannel = probe.clientChannel;
    const targetBusy =
      probe.activityState === "writing" || probe.activityState === "waiting_tool" || probe.status === "busy";
    const resolvedTitle = requestedTitle || probe.title;

    const existingChain =
      typeof args.chainId === "string" && args.chainId.trim()
        ? (await deps.mailbox.list()).filter((m) => m.chainId === args.chainId).reverse()
        : [];
    let lastResetIdx = -1;
    for (let i = existingChain.length - 1; i >= 0; i--) {
      if (existingChain[i].hopCount === 0) {
        lastResetIdx = i;
        break;
      }
    }
    const activeChainWindow = lastResetIdx >= 0 ? existingChain.slice(lastResetIdx) : existingChain;
    const chainLimit = existingChain.length
      ? Math.min(effectiveMaxHops, ...existingChain.map((m) => m.maxHops))
      : effectiveMaxHops;
    const projectedHop = Math.max(
      1,
      typeof args.hopCount === "number" ? args.hopCount : 1,
      ...activeChainWindow.map((m) => m.hopCount + 1),
    );
    const reachedHopLimit = projectedHop >= chainLimit;

    const enqueuePayload: Record<string, unknown> = {
      ...route,
      targetSource: target,
      targetConversationId: parsedTarget.targetConversationId,
      content: prompt,
      deliveryMode: standbyWaiting || targetBusy || reachedHopLimit ? "wake_on_stop" : "next_prompt",
      originLabel: `来自 ${displayClient || clientName}`,
      ...(resolvedTitle ? { targetTitle: resolvedTitle } : {}),
      ...(targetClientChannel ? { targetClientChannel } : {}),
      ...(resolvedModel ? { targetModel: resolvedModel } : {}),
      ...(typeof args.effort === "string" ? { targetEffort: args.effort } : {}),
      ...(typeof args.serviceTier === "string" ? { targetServiceTier: args.serviceTier } : {}),
      ...(args.references !== undefined ? { references: args.references } : {}),
      ...(typeof args.chainId === "string" && args.chainId.trim() ? { chainId: args.chainId.trim() } : {}),
      ...(typeof args.hopCount === "number" ? { hopCount: args.hopCount } : {}),
      maxHops: effectiveMaxHops,
    };

    if (reachedHopLimit) {
      const paused = await deps.mailbox.enqueue({ ...enqueuePayload, deliveryMode: "wake_on_stop" }, "mcp");
      return {
        status: paused.status,
        taskId: paused.id,
        source: target,
        conversationId: parsedTarget.targetConversationId,
        hopCount: paused.hopCount,
        maxHops: paused.maxHops,
        hint: "已达到连续自动联动上限，消息已安全保留在队列中等待确认继续。",
      };
    }

    if (standbyWaiting) {
      const handed = await deps.mailbox.enqueue({ ...enqueuePayload, deliveryMode: "wake_on_stop" }, "mcp");
      if (waitMs <= 0) {
        return {
          status: handed.status,
          handedToStandby: true,
          taskId: handed.id,
          source: target,
          conversationId: parsedTarget.targetConversationId,
        };
      }
      return {
        ...(await waitForTaskSettlementWindow({ deps, scope, taskId: handed.id, waitMs, signal })),
        handedToStandby: true,
      };
    }

    const canWakeNow =
      config.allowAutoWake &&
      !hasPendingReview &&
      !targetBusy &&
      probe.status === "idle" &&
      scope.registry.canWake(target, targetClientChannel) &&
      scope.registry.pluginHost.hasPermission(target, "live_status") &&
      deps.canWakeSource(target);

    if (canWakeNow) {
      let started: ContextMail;
      try {
        started = await deps.mailbox.enqueueAndStartRun(enqueuePayload, "mcp", deps.wakeRunner);
      } catch {
        const fallback = await deps.mailbox.enqueue({ ...enqueuePayload, deliveryMode: "wake_on_stop" }, "mcp");
        return {
          status: fallback.status,
          taskId: fallback.id,
          source: target,
          conversationId: parsedTarget.targetConversationId,
          autoWoke: false,
          reason: "wake_conflict_fallback",
          hint: "目标对话当前已有后台任务正在执行，消息已入队等待接力处理。",
        };
      }
      if (waitMs <= 0) {
        return {
          status: "running",
          taskId: started.id,
          source: target,
          conversationId: parsedTarget.targetConversationId,
          autoWoke: true,
          nextCall: { tool: "roamer_task", arguments: { action: "wait", taskId: started.id } },
        };
      }
      return waitForTaskSettlementWindow({ deps, scope, taskId: started.id, waitMs, signal });
    }

    const queued = await deps.mailbox.enqueue(enqueuePayload, "mcp");
    const reason = hasPendingReview
      ? "pending_review_unresolved"
      : !config.allowAutoWake
        ? "auto_wake_disabled"
        : !scope.registry.canWake(target, targetClientChannel)
          ? "channel_not_wakeable"
          : !deps.canWakeSource(target)
            ? "cli_not_detected"
            : targetBusy
              ? "target_busy"
              : "target_not_idle";
    const hint =
      reason === "auto_wake_disabled"
        ? "主程序尚未开启「允许外部 AI 自动唤醒空闲对话」，消息已安全入队等待原窗口或手动发送。"
        : reason === "channel_not_wakeable"
          ? "目标对话运行于独立桌面窗口，不支持命令行后台接管，消息已存入留言队列。"
          : reason === "target_busy"
            ? "目标对话正在回复中，消息已加入本轮结束后自动发送队列。"
            : "目标对话当前未处于可后台唤醒状态，消息已安全存入队列。";
    return {
      status: queued.status,
      taskId: queued.id,
      source: target,
      conversationId: parsedTarget.targetConversationId,
      autoWoke: false,
      reason,
      hint,
    };
  }

  if (toolName === "roamer_task") {
    const action = typeof args.action === "string" ? args.action : "";
    const allowedSet = new Set(scope.allowedSourceIds);
    const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";

    const requireAuthorizedTask = async () => {
      if (!taskId) throw new Error(`action="${action}" 需要提供 taskId`);
      const all = await deps.mailbox.list();
      const found = all.find((m) => m.id === taskId);
      if (!found) throw new Error("该任务不存在或已过期");
      if (!allowedSet.has(found.targetSource)) throw new Error("目标数据源未在主程序 MCP 配置中授权");
      return found;
    };

    if (action === "wait") {
      await requireAuthorizedTask();
      const rawWaitSec = args.waitSec === undefined ? 50 : Number(args.waitSec);
      if (!Number.isFinite(rawWaitSec) || rawWaitSec < 0.05 || rawWaitSec > 300) {
        throw new Error("waitSec 需为 0.05 至 300 秒之间的数值");
      }
      return waitForTaskSettlementWindow({ deps, scope, taskId, waitMs: Math.round(rawWaitSec * 1000), signal });
    }
    if (action === "probe") {
      const found = await requireAuthorizedTask();
      return probeTaskPeerForMcp(deps, scope, found);
    }
    if (action === "reset_hops") {
      await requireAuthorizedTask();
      const res = await deps.resetTaskHops(taskId, config.allowAutoWake);
      return {
        ok: true,
        taskId: res.item.id,
        status: res.item.status,
        hopCount: res.item.hopCount,
        triggered: res.triggered,
        handedToStandby: res.handedToStandby,
      };
    }
    if (action === "cancel") {
      await requireAuthorizedTask();
      const cancelled = await deps.cancelTask(taskId);
      return {
        ok: true,
        taskId: cancelled.id,
        status: cancelled.status,
        executionPhase: cancelled.executionPhase ?? "cancelled",
        source: cancelled.targetSource,
        ...(cancelled.targetConversationId ? { conversationId: cancelled.targetConversationId } : {}),
      };
    }
    if (action === "status") {
      const filterSource =
        typeof args.source === "string" && args.source.trim()
          ? harness(args.source, scope.registry.pluginHost)
          : undefined;
      if (filterSource && !allowedSet.has(filterSource)) {
        throw new Error("目标数据源未在主程序 MCP 配置中授权");
      }
      const filterConvId =
        typeof args.conversationId === "string" ? args.conversationId.trim().toLowerCase() : "";
      const filterCwd =
        typeof args.cwd === "string" && args.cwd.trim() ? normalizeCwd(args.cwd).toLowerCase() : "";
      const filterChainId = typeof args.chainId === "string" ? args.chainId.trim() : "";
      const includeCompleted = taskId ? true : args.includeCompleted === true;
      const limit = Math.max(1, Math.min(50, Math.floor(typeof args.limit === "number" ? args.limit : 20)));

      const allItems = await deps.mailbox.list();
      const matched = allItems
        .filter((item) => {
          if (!allowedSet.has(item.targetSource)) return false;
          if (taskId && item.id !== taskId) return false;
          if (filterSource && item.targetSource !== filterSource) return false;
          if (filterConvId && (item.targetConversationId || "").toLowerCase() !== filterConvId) return false;
          if (filterCwd && !(item.targetCwd || "").toLowerCase().includes(filterCwd)) return false;
          if (filterChainId && item.chainId !== filterChainId) return false;
          if (!includeCompleted) {
            const isRunning = deps.isTaskRunning(item.id);
            const isActive =
              isRunning ||
              item.status === "queued" ||
              item.status === "running" ||
              item.status === "paused_hop_limit" ||
              isMailNeedsReview(item);
            if (!isActive) return false;
          }
          return true;
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit)
        .map((item) => ({
          id: item.id,
          status: item.status,
          ...(item.receiptStatus ? { receiptStatus: item.receiptStatus } : {}),
          executionPhase:
            item.executionPhase ??
            (item.status === "running"
              ? item.isNewConversation && !item.targetConversationId
                ? "creating_session"
                : "running_turn"
              : item.status),
          running: deps.isTaskRunning(item.id),
          canAbort:
            item.status === "queued" ||
            item.status === "paused_hop_limit" ||
            (item.status === "running" && deps.isTaskRunning(item.id)),
          source: item.targetSource,
          ...(item.targetConversationId ? { conversationId: item.targetConversationId } : {}),
          ...(item.targetTitle ? { title: item.targetTitle } : {}),
          ...(item.targetCwd ? { cwd: item.targetCwd } : {}),
          ...(item.targetModel ? { model: item.targetModel } : {}),
          ...(item.targetEffort ? { effort: item.targetEffort } : {}),
          chainId: item.chainId,
          hopCount: item.hopCount,
          maxHops: item.maxHops,
          ...(item.lastError ? { lastError: item.lastError } : {}),
          createdAt: item.createdAt,
          ...(item.deliveredAt ? { deliveredAt: item.deliveredAt } : {}),
        }));

      return { totalMatched: matched.length, ...(taskId ? { task: matched[0] ?? null } : {}), items: matched };
    }
    throw new Error(`不支持的 roamer_task action：${action || "(empty)"}`);
  }

  if (toolName === "roamer_standby") {
    const target = harness(args.source, scope.registry.pluginHost);
    if (!scope.allowedSourceIds.includes(target)) {
      throw new Error("目标数据源未在主程序 MCP 配置中授权");
    }
    const mode = args.mode === "check" ? "check" : "wait";
    const addrPayload: Record<string, unknown> = {
      targetSource: target,
      ...(args.conversationId !== undefined ? { targetConversationId: args.conversationId } : {}),
      ...(args.cwd !== undefined ? { targetCwd: args.cwd } : {}),
    };
    const authorize = () => {
      const liveCfg = deps.configStore.getConfig();
      if (!liveCfg.enabled || !liveCfg.allowInjection || !liveCfg.enabledTools.includes("roamer_standby")) {
        return false;
      }
      return deps.getEffectiveSources(liveCfg).some((s) => s.id === target);
    };

    if (mode === "check") {
      const claimed = await deps.mailbox.claim(addrPayload, "mcp", () => !signal?.aborted, authorize);
      return { item: claimed, formattedText: claimed ? mailText(claimed) : undefined };
    }

    const rawSec = args.timeoutSec === undefined ? 50 : Number(args.timeoutSec);
    if (!Number.isFinite(rawSec) || rawSec < 0.05 || rawSec > 300) {
      throw new Error("timeoutSec 需为 0.05 至 300 秒之间的数值");
    }
    const waitResult = await deps.mailbox.waitForClaim(addrPayload, {
      timeoutMs: Math.round(rawSec * 1000),
      signal,
      authorize,
    });
    return {
      item: waitResult.item,
      formattedText: waitResult.item ? mailText(waitResult.item) : undefined,
      timedOut: waitResult.timedOut,
      ...(waitResult.stopped
        ? {
            stopped: true,
            notice: `用户已在${getProductConfig().productName}结束自动待命，请停止等待循环。`,
          }
        : {}),
    };
  }

  if (toolName === "roamer_rename") {
    const targetKind = args.target;
    if (targetKind !== "conversation" && targetKind !== "workspace") {
      throw new Error("target 需为 \"conversation\" 或 \"workspace\"");
    }
    const targetSource = harness(args.source, scope.registry.pluginHost);
    if (!scope.allowedSourceIds.includes(targetSource)) {
      throw new Error("目标数据源未在主程序 MCP 配置中授权");
    }
    const idOrCwd = typeof args.idOrCwd === "string" ? args.idOrCwd.trim() : "";
    const name = typeof args.name === "string" ? args.name.trim() : "";
    if (!idOrCwd) throw new Error("请提供有效的 idOrCwd");

    if (targetKind === "conversation") {
      if (!name || name.length > 120) throw new Error("对话标题需为 1 至 120 个字符");
      const parsed = mailTarget({ targetSource, targetConversationId: idOrCwd }, true, scope.registry.pluginHost);
      const caps = scope.registry.capabilities(targetSource);
      if (!caps.supportsConversationRename || !scope.registry.pluginHost.hasPermission(targetSource, "spawn_cli")) {
        throw new Error("当前助手不支持底层对话改名");
      }
      const renamed = await deps.renameConversation(targetSource, parsed.targetConversationId!, name);
      if (!renamed) throw new Error("未找到该对话记录");
      return { target: "conversation" as const, source: targetSource, conversationId: renamed.id, name: renamed.title };
    }

    const cwd = normalizeCwd(idOrCwd);
    if (name.length > 120) throw new Error("项目名称不能超过 120 个字符");
    await deps.updateWorkspaceAlias(targetSource, cwd, name);
    return { target: "workspace" as const, source: targetSource, cwd, key: normalizeWorkspaceCwdKey(cwd), name };
  }

  throw new Error(`Unknown tool: ${toolName}`);
}
