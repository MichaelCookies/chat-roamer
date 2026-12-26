import { randomUUID } from "node:crypto";
import { normalizeWorkspaceCwdKey } from "../meta-store";
import { isMailNeedsReview, matchesMailAddress } from "../../shared/mail-status";
import { getProductConfig } from "../../shared/product";
import type { ContextMail, Harness, McpConfig, McpEffectiveSourceSummary } from "../../shared/types";
import { type ContextMailbox, harness, mailTarget, mailText, normalizeCwd } from "../services/context-mailbox";
import type { McpConfigStore } from "../services/mcp-config";
import { type McpExecutionScope, getProjectProgressForMcp, listConversationsForMcp, listSourcesForMcp, probeConversationActivityForMcp, readConversationForMcp, searchConversationsForMcp } from "../services/archive-query-service";

interface ModelCatalogSummaryForMcp {
  defaultModel?: string;
  models: Array<{ id: string; label: string; efforts?: string[] }>;
  serviceTiers?: string[];
}

interface DispatchServices {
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
  getModelCatalogSummary?(id: Harness): Promise<ModelCatalogSummaryForMcp | undefined>;
}

function resolveClientDisplayName(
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

/** 只处理已通过网关授权的工具调用。长轮询认领前再次检查当前权限。 */
export async function dispatchTool(deps: DispatchServices, scope: McpExecutionScope, config: McpConfig,
  toolName: string, args: Record<string, unknown>, clientName: string, isMail: boolean, signal?: AbortSignal) {
  let data: unknown;
  if (toolName === "archive_cancel_task") {
    const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
    if (!taskId) throw new Error("请提供要取消的任务 ID (taskId)");
    const all = await deps.mailbox.list();
    const targetItem = all.find((m) => m.id === taskId);
    if (!targetItem) throw new Error("该任务不存在或已过期");
    if (!scope.allowedSourceIds.includes(targetItem.targetSource)) {
      throw new Error("目标数据源未在主程序 MCP 配置中授权");
    }
    const cancelled = await deps.cancelTask(taskId);
    return {
      ok: true,
      id: cancelled.id,
      status: cancelled.status,
      executionPhase: cancelled.executionPhase ?? "cancelled",
      targetSource: cancelled.targetSource,
      ...(cancelled.targetConversationId ? { targetConversationId: cancelled.targetConversationId } : {}),
    };
  }
  if (isMail) {
    const rawSource = toolName === "archive_rename_conversation" || toolName === "archive_rename_project"
      ? args.source
      : args.targetSource;
    const target = harness(rawSource, scope.registry.pluginHost);
    if (!scope.allowedSourceIds.includes(target)) throw new Error("目标数据源未在主程序 MCP 配置中授权");
    if (toolName === "archive_rename_conversation") {
      const parsed = mailTarget({ targetSource: target, targetConversationId: args.conversationId }, true, scope.registry.pluginHost);
      const title = typeof args.title === "string" ? args.title.trim() : "";
      if (!title || title.length > 120) throw new Error("对话标题需为 1 至 120 个字符");
      const caps = scope.registry.capabilities(target);
      if (!caps.supportsConversationRename || !scope.registry.pluginHost.hasPermission(target, "spawn_cli")) {
        throw new Error("当前助手不支持底层对话改名");
      }
      const renamed = await deps.renameConversation(target, parsed.targetConversationId!, title);
      if (!renamed) throw new Error("未找到该对话记录");
      return { source: target, id: renamed.id, title: renamed.title };
    } else if (toolName === "archive_rename_project") {
      const cwd = typeof args.cwd === "string" ? normalizeCwd(args.cwd) : "";
      const name = typeof args.name === "string" ? args.name.trim() : "";
      if (!cwd) throw new Error("请提供有效的工作区路径");
      if (name.length > 120) throw new Error("项目名称不能超过 120 个字符");
      await deps.updateWorkspaceAlias(target, cwd, name);
      return { source: target, cwd, key: normalizeWorkspaceCwdKey(cwd), name, scope: "app_alias" as const };
    } else if (toolName === "archive_create_conversation") {
      const displayClient = resolveClientDisplayName(clientName, scope.registry.listPlugins());
      const {
        targetCwd, workspaceMode, targetStorageProfileId, content,
        targetModel, targetEffort, targetServiceTier, references,
        title: rawTitle, chainId: rawChainId, maxHops: rawMaxHops,
        replyToSource, replyToConversationId,
      } = args;
      const requestedTitle = typeof rawTitle === "string" ? rawTitle.trim() : "";
      if (requestedTitle.length > 120) {
        throw new Error("对话标题不能超过 120 个字符");
      }
      const effectiveChainId =
        typeof rawChainId === "string" && rawChainId.trim() ? rawChainId.trim() : randomUUID();
      const effectiveMaxHops =
        typeof rawMaxHops === "number" && Number.isInteger(rawMaxHops) && rawMaxHops >= 1 && rawMaxHops <= 10
          ? rawMaxHops
          : config.defaultMaxHops;
      const created = await deps.createConversation({
        targetSource: target, targetCwd, workspaceMode, targetStorageProfileId, content,
        targetModel, targetEffort, targetServiceTier, references,
        replyToSource, replyToConversationId,
        originLabel: `来自 ${displayClient || clientName}`,
        chainId: effectiveChainId,
        maxHops: effectiveMaxHops,
      });
      let titleApplied: boolean | undefined;
      let titleWarning: string | undefined;
      if (requestedTitle && created.conversationId) {
        if (deps.canRenameSource(target)) {
          try {
            const renamed = await deps.renameConversation(target, created.conversationId, requestedTitle);
            titleApplied = Boolean(renamed);
            if (!renamed) titleWarning = "新会话已创建，但暂未查到会话记录以应用标题";
          } catch (err) {
            titleApplied = false;
            titleWarning = err instanceof Error ? err.message : "新会话已创建，但应用标题失败";
          }
        } else {
          titleApplied = false;
          titleWarning = "当前助手暂不支持底层改名，新会话已按默认首句命名";
        }
      }
      return {
        ...created,
        ...(titleApplied !== undefined ? { titleApplied } : {}),
        ...(titleWarning ? { titleWarning } : {}),
      };
    } else if (toolName === "archive_enqueue_context") {
      const requestedMode = args.deliveryMode;
      if (
        requestedMode !== undefined &&
        requestedMode !== "next_prompt" &&
        requestedMode !== "wake_on_stop" &&
        requestedMode !== "run_now"
      ) {
        throw new Error("投递方式无效");
      }
      const parsedTarget = mailTarget(args, false, scope.registry.pluginHost);
      let targetClientChannel: "desktop" | "cli" | undefined;
      const effectiveMaxHops =
        typeof args.maxHops === "number" ? args.maxHops : config.defaultMaxHops;
      if (
        requestedMode === "run_now" &&
        typeof args.hopCount === "number" &&
        args.hopCount >= effectiveMaxHops
      ) {
        throw new Error("达到 maxHops，拒绝继续自动唤醒");
      }

      const standbyWaiting = deps.mailbox.isTargetStandby(parsedTarget);
      const hasPendingReview = await deps.mailbox.hasUnresolvedReviewForTarget(parsedTarget);
      let probe:
        | Awaited<ReturnType<typeof probeConversationActivityForMcp>>
        | undefined;
      if (parsedTarget.targetConversationId) {
        probe = await probeConversationActivityForMcp(
          scope,
          target,
          parsedTarget.targetConversationId,
        );
        if (probe.status === "denied" && requestedMode === "run_now") {
          throw new Error(probe.reason || "当前隐私策略禁止唤醒该会话");
        }
        if (probe.clientChannel && !targetClientChannel) {
          targetClientChannel = probe.clientChannel;
        }
      }

      const probedStatus = probe ? (probe.activityState ?? probe.status) : undefined;
      const targetBusy =
        probe?.activityState === "writing" ||
        probe?.activityState === "waiting_tool" ||
        probe?.status === "busy";
      const storedMode =
        requestedMode === "wake_on_stop" || (requestedMode === "run_now" && targetBusy)
          ? "wake_on_stop"
          : "next_prompt";
      const displayClient = resolveClientDisplayName(
        clientName,
        scope.registry.listPlugins(),
      );
      const resolvedTitle =
        typeof args.targetTitle === "string" && args.targetTitle.trim()
          ? args.targetTitle
          : probe?.title;
      const enqueuePayload = {
        ...args,
        deliveryMode: storedMode,
        originLabel: args.originLabel ?? `来自 ${displayClient || clientName}`,
        ...(resolvedTitle ? { targetTitle: resolvedTitle } : {}),
        ...(targetClientChannel ? { targetClientChannel } : {}),
        maxHops: effectiveMaxHops,
      };

      const canAutoWakeCandidate =
        config.allowAutoWake &&
        !standbyWaiting &&
        !hasPendingReview &&
        Boolean(parsedTarget.targetConversationId) &&
        scope.registry.canWake(target, targetClientChannel) &&
        scope.registry.pluginHost.hasPermission(target, "live_status") &&
        deps.canWakeSource(target) &&
        probe?.status === "idle";

      let resultMail: ContextMail;
      let autoWoke = false;
      let wakeSkippedReason: string | undefined;
      let wakeHint: string | undefined;

      if (canAutoWakeCandidate) {
        // 先预演链上实际 hopCount（若链已存在且达到 maxHops 则按请求类型拒绝或回退仅排队）
        const existingChain =
          typeof args.chainId === "string"
            ? (await deps.mailbox.list()).filter((m) => m.chainId === args.chainId)
            : [];
        const chainLimit = existingChain.length
          ? Math.min(effectiveMaxHops, ...existingChain.map((m) => m.maxHops))
          : effectiveMaxHops;
        const projectedHop = Math.max(
          1,
          typeof args.hopCount === "number" ? args.hopCount : 1,
          ...existingChain.map((m) => m.hopCount + 1),
        );
        if (projectedHop >= chainLimit) {
          if (requestedMode === "run_now") {
            throw new Error("达到 maxHops，拒绝继续自动唤醒");
          }
          resultMail = await deps.mailbox.enqueue(enqueuePayload, "mcp");
          wakeSkippedReason = "hop_limit_reached";
          wakeHint = "已达到该协作链的 maxHops 上限，消息仅排队未自动唤醒。";
        } else {
          try {
            resultMail = await deps.mailbox.enqueueAndStartRun(
              enqueuePayload,
              "mcp",
              deps.wakeRunner,
            );
            autoWoke = true;
          } catch {
            // 若同一瞬间已有后台运行，则回退为安全入队等待，不丢消息
            resultMail = await deps.mailbox.enqueue(enqueuePayload, "mcp");
            wakeSkippedReason = "wake_conflict_fallback";
            wakeHint = "目标会话正在执行其他后台任务，消息已入队等待当前任务结束后处理。";
          }
        }
      } else {
        if (requestedMode === "run_now") {
          const existingChain =
            typeof args.chainId === "string"
              ? (await deps.mailbox.list()).filter((m) => m.chainId === args.chainId)
              : [];
          const chainLimit = existingChain.length
            ? Math.min(effectiveMaxHops, ...existingChain.map((m) => m.maxHops))
            : effectiveMaxHops;
          const projectedHop = Math.max(
            1,
            typeof args.hopCount === "number" ? args.hopCount : 1,
            ...existingChain.map((m) => m.hopCount + 1),
          );
          if (projectedHop >= chainLimit) {
            throw new Error("达到 maxHops，拒绝继续自动唤醒");
          }
        }
        resultMail = await deps.mailbox.enqueue(enqueuePayload, "mcp");

        if (standbyWaiting) {
          wakeSkippedReason = "standby_already_waiting";
          wakeHint = "目标会话正在原地待命中，将立即自动认领该任务。";
        } else if (hasPendingReview) {
          wakeSkippedReason = "pending_review_unresolved";
          wakeHint = "目标会话存在待人工复核任务，需在主程序处理后再自动唤醒。";
        } else if (!parsedTarget.targetConversationId) {
          wakeSkippedReason = "missing_conversation_id";
          const createEnabled =
            config.allowInjection &&
            config.enabledTools.includes("archive_create_conversation") &&
            deps.canCreateSource(target);
          wakeHint = createEnabled
            ? "未提供 targetConversationId，archive_enqueue_context 无法为全新目录拉起新会话；请改用 archive_create_conversation 新建对话。"
            : "未提供 targetConversationId 且 archive_create_conversation 未在主程序「MCP 控制台」启用，无法为全新目录自动新建会话；请先在 MCP 控制台勾选启用「跨助手新建对话」或指定已有会话 ID。";
        } else if (!config.allowAutoWake) {
          wakeSkippedReason = "auto_wake_disabled";
          wakeHint = "主程序「MCP 控制台」尚未开启「空闲时自动唤醒本地助手」，消息已排队等待原窗口或手动触发。";
        } else if (!scope.registry.canWake(target, targetClientChannel)) {
          wakeSkippedReason = "channel_not_wakeable";
          wakeHint = "目标会话运行于非命令行直连窗口，不支持后台命令行唤醒，请切回原窗口发任意消息带入。";
        } else if (!deps.canWakeSource(target)) {
          wakeSkippedReason = "cli_not_detected";
          wakeHint = "本机未检测到该助手可用的命令行入口，消息已排队等待原窗口带入。";
        } else if (targetBusy) {
          wakeSkippedReason = "target_busy";
          wakeHint = "目标会话正在生成或执行工具，消息已转为本轮结束后自动接力。";
        } else {
          wakeSkippedReason = "target_not_idle";
          wakeHint = `目标会话当前状态为 ${probedStatus || "unknown"}，未满足空闲自动唤醒条件，消息已安全入队。`;
        }
      }

      const { id, status, chainId, hopCount, maxHops, expiresAt } =
        resultMail;
      data = {
        id,
        status,
        autoWoke,
        standbyWaiting,
        ...(probedStatus ? { targetActivityStatus: probedStatus } : {}),
        ...(wakeSkippedReason ? { wakeSkippedReason, hint: wakeHint } : {}),
        chainId,
        hopCount,
        maxHops,
        expiresAt,
      };
    } else if (toolName === "archive_wait_for_context") {
      const rawSec = args.timeoutSec === undefined ? 50 : Number(args.timeoutSec);
      if (!Number.isFinite(rawSec) || rawSec < 0.05 || rawSec > 300) {
        throw new Error("timeoutSec 需为 0.05 至 300 秒之间的数值");
      }
      const waitResult = await deps.mailbox.waitForClaim(args, {
        timeoutMs: Math.round(rawSec * 1000),
        signal,
        authorize: () => {
          const liveCfg = deps.configStore.getConfig();
          if (!liveCfg.enabled || !liveCfg.enabledTools.includes("archive_wait_for_context")) {
            return false;
          }
          const liveSources = deps.getEffectiveSources(liveCfg);
          return liveSources.some((s) => s.id === target);
        },
      });
      data = {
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
    } else {
      data = {
        item: await deps.mailbox.claim(
          args,
          "mcp",
          () => !signal?.aborted,
          () => {
            const liveCfg = deps.configStore.getConfig();
            if (!liveCfg.enabled || !liveCfg.enabledTools.includes("archive_pull_context")) {
              return false;
            }
            return deps.getEffectiveSources(liveCfg).some((s) => s.id === target);
          },
        ),
      };
    }
  } else if (toolName === "archive_list_sources") {
    const base = listSourcesForMcp(scope);
    const includeModels = args.includeModels !== false;
    const enrichedSources = await Promise.all(
      base.sources.map(async (s) => {
        const h = s.id as Harness;
        const isCollab = Boolean(s.capabilities.supportsCollaboration);
        const cliAvailable = isCollab ? deps.canWakeSource(h) : false;
        const canWakeNow =
          isCollab &&
          cliAvailable &&
          (s.capabilities.wakeableChannels?.length ?? 0) > 0;
        const canCreateCli = isCollab && cliAvailable && deps.canCreateSource(h);
        const canNativeRename = isCollab && deps.canRenameSource(h);
        let models: ModelCatalogSummaryForMcp | undefined;
        if (includeModels && s.capabilities.supportsModelSelection && deps.getModelCatalogSummary) {
          try {
            models = await deps.getModelCatalogSummary(h);
          } catch {
            models = undefined;
          }
        }
        return {
          ...s,
          runtime: {
            cliAvailable,
            canWakeNow,
            canCreateCli,
            canNativeRename,
          },
          ...(models ? { models } : {}),
        };
      }),
    );
    data = {
      ...base,
      mcpPolicy: {
        allowInjection: config.allowInjection,
        allowAutoWake: config.allowAutoWake,
        createToolEnabled:
          config.allowInjection && config.enabledTools.includes("archive_create_conversation"),
        renameConversationToolEnabled:
          config.allowInjection && config.enabledTools.includes("archive_rename_conversation"),
        renameProjectToolEnabled:
          config.allowInjection && config.enabledTools.includes("archive_rename_project"),
      },
      sources: enrichedSources,
    };
  } else if (toolName === "archive_task_status") {
    const allowedSet = new Set(scope.allowedSourceIds);
    const taskId = typeof args.taskId === "string" ? args.taskId.trim() : "";
    const filterSource =
      typeof args.targetSource === "string" && args.targetSource.trim()
        ? harness(args.targetSource, scope.registry.pluginHost)
        : undefined;
    if (filterSource && !allowedSet.has(filterSource)) {
      throw new Error("目标数据源未在主程序 MCP 配置中授权");
    }
    const filterConvId =
      typeof args.targetConversationId === "string" ? args.targetConversationId.trim().toLowerCase() : "";
    const filterCwd =
      typeof args.targetCwd === "string" && args.targetCwd.trim()
        ? normalizeCwd(args.targetCwd).toLowerCase()
        : "";
    const filterChainId = typeof args.chainId === "string" ? args.chainId.trim() : "";
    const includeCompleted = taskId ? true : args.includeCompleted === true;
    const rawLimit = typeof args.limit === "number" ? args.limit : 20;
    const limit = Math.max(1, Math.min(50, Math.floor(rawLimit)));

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
        executionPhase:
          item.executionPhase ??
          (item.status === "running"
            ? item.isNewConversation && !item.targetConversationId
              ? "creating_session"
              : "running_turn"
            : item.status),
        running: deps.isTaskRunning(item.id),
        canAbort: item.status === "queued" || (item.status === "running" && deps.isTaskRunning(item.id)),
        targetSource: item.targetSource,
        ...(item.targetConversationId ? { targetConversationId: item.targetConversationId } : {}),
        ...(item.targetTitle ? { targetTitle: item.targetTitle } : {}),
        ...(item.targetCwd ? { targetCwd: item.targetCwd } : {}),
        ...(item.targetClientChannel ? { targetClientChannel: item.targetClientChannel } : {}),
        ...(item.targetModel ? { targetModel: item.targetModel } : {}),
        ...(item.targetEffort ? { targetEffort: item.targetEffort } : {}),
        ...(item.targetServiceTier ? { targetServiceTier: item.targetServiceTier } : {}),
        deliveryMode: item.deliveryMode,
        chainId: item.chainId,
        hopCount: item.hopCount,
        maxHops: item.maxHops,
        ...(item.originLabel ? { originLabel: item.originLabel } : {}),
        ...(item.lastError ? { lastError: item.lastError } : {}),
        createdAt: item.createdAt,
        ...(item.deliveredAt ? { deliveredAt: item.deliveredAt } : {}),
        expiresAt: item.expiresAt,
      }));

    data = {
      totalMatched: matched.length,
      ...(taskId ? { task: matched[0] ?? null } : {}),
      items: matched,
    };
  } else if (toolName === "archive_list_conversations") {
    data = await listConversationsForMcp(scope, {
      live: args.live === true,
      source: typeof args.source === "string" ? args.source : undefined,
      query: typeof args.query === "string" ? args.query : undefined,
      cwd: typeof args.cwd === "string" ? args.cwd : undefined,
      limit: typeof args.limit === "number" ? args.limit : undefined,
      includeArchived:
        typeof args.includeArchived === "boolean"
          ? args.includeArchived
          : undefined,
      includeInternal:
        typeof args.includeInternal === "boolean"
          ? args.includeInternal
          : undefined,
    });
  } else if (toolName === "archive_read_conversation") {
    const ref = typeof args.idOrUri === "string" ? args.idOrUri : "";
    if (!ref.trim()) throw new Error("idOrUri 不能为空");
    const readResult = await readConversationForMcp(scope, {
      source: typeof args.source === "string" ? args.source : undefined,
      idOrUri: ref,
      live: typeof args.live === "boolean" ? args.live : undefined,
      sinceTurn: typeof args.sinceTurn === "number" ? args.sinceTurn : undefined,
      sinceMessageId: typeof args.sinceMessageId === "string" ? args.sinceMessageId : undefined,
      mode:
        args.mode === "recent" ||
        args.mode === "summary" ||
        args.mode === "range" ||
        args.mode === "full"
          ? args.mode
          : undefined,
      turnStart:
        typeof args.turnStart === "number" ? args.turnStart : undefined,
      turnEnd: typeof args.turnEnd === "number" ? args.turnEnd : undefined,
      maxTurns:
        typeof args.maxTurns === "number" ? args.maxTurns : undefined,
      includeToolCalls:
        typeof args.includeToolCalls === "boolean"
          ? args.includeToolCalls
          : undefined,
      includeThoughts:
        typeof args.includeThoughts === "boolean"
          ? args.includeThoughts
          : undefined,
      maxCharsPerMessage:
        typeof args.maxCharsPerMessage === "number"
          ? args.maxCharsPerMessage
          : undefined,
    });
    if (scope.registry.capabilities(readResult.source).supportsCollaboration) {
      const targetId = readResult.id.toLowerCase();
      let normalizedCwd: string | undefined;
      if (readResult.cwd) {
        try {
          normalizedCwd = normalizeCwd(readResult.cwd);
        } catch {
          normalizedCwd = undefined;
        }
      }
      const items = await deps.mailbox.list();
      let queuedCount = 0;
      let runningCount = 0;
      let needsReviewCount = 0;
      const address = { targetSource: readResult.source, targetConversationId: targetId, targetCwd: normalizedCwd };
      for (const m of items) {
        if (!matchesMailAddress(m, address)) continue;
        if (isMailNeedsReview(m)) needsReviewCount += 1;
        else if (m.status === "queued") queuedCount += 1;
        else if (m.status === "running") runningCount += 1;
      }
      data = {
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
          ...(needsReviewCount > 0 ? { needsReviewCount } : {}),
        },
      };
    } else {
      data = readResult;
    }
  } else if (toolName === "archive_search") {
    const q = typeof args.query === "string" ? args.query : "";
    if (!q.trim()) throw new Error("query 不能为空");
    data = await searchConversationsForMcp(scope, {
      query: q,
      source: typeof args.source === "string" ? args.source : undefined,
      cwd: typeof args.cwd === "string" ? args.cwd : undefined,
      includeThoughts:
        typeof args.includeThoughts === "boolean"
          ? args.includeThoughts
          : undefined,
      includeArchived:
        typeof args.includeArchived === "boolean"
          ? args.includeArchived
          : undefined,
      limit: typeof args.limit === "number" ? args.limit : undefined,
    });
  } else if (toolName === "archive_project_progress") {
    const kw =
      typeof args.cwdOrKeyword === "string" ? args.cwdOrKeyword : "";
    if (!kw.trim()) throw new Error("cwdOrKeyword 不能为空");
    data = await getProjectProgressForMcp(scope, {
      cwdOrKeyword: kw,
      sources: Array.isArray(args.sources)
        ? args.sources.filter((s): s is string => typeof s === "string")
        : undefined,
      maxConversations:
        typeof args.maxConversations === "number"
          ? args.maxConversations
          : undefined,
      recentTurnsPerConversation:
        typeof args.recentTurnsPerConversation === "number"
          ? args.recentTurnsPerConversation
          : undefined,
    });
  } else {
    throw new Error(`Unknown tool: ${toolName}`);
  }
  return data;
}
