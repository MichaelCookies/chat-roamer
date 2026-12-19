import { randomUUID } from "node:crypto";
import { normalizeWorkspaceCwdKey } from "./meta-store";
import { isMailNeedsReview, matchesMailAddress } from "../shared/mail-status";
import { getProductConfig } from "../shared/product";
import type { ContextMail, Harness, McpConfig, McpEffectiveSourceSummary } from "../shared/types";
import { type ContextMailbox, harness, mailTarget, mailText, normalizeCwd } from "./mailbox";
import type { McpConfigStore } from "./mcp-config";
import { type McpExecutionScope, getProjectProgressForMcp, listConversationsForMcp, listSourcesForMcp, probeConversationActivityForMcp, readConversationForMcp, searchConversationsForMcp } from "./mcp-queries";

interface DispatchServices {
  mailbox: ContextMailbox;
  configStore: McpConfigStore;
  getEffectiveSources(config: McpConfig): McpEffectiveSourceSummary[];
  createConversation(input: Record<string, unknown>): ReturnType<ContextMailbox["enqueueAndStartCreate"]>;
  renameConversation(source: Harness, id: string, title: string): Promise<{ id: string; title: string } | null>;
  updateWorkspaceAlias(source: Harness, cwd: string, name: string): Promise<Record<string, string>>;
  wakeRunner(mail: ContextMail): Promise<void>;
  canWakeSource(id: Harness): boolean;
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
      const { targetCwd, workspaceMode, targetStorageProfileId, content, targetModel, targetEffort, targetServiceTier, references } = args;
      return deps.createConversation({
        targetSource: target, targetCwd, workspaceMode, targetStorageProfileId, content,
        targetModel, targetEffort, targetServiceTier, references,
        originLabel: `来自 ${displayClient || clientName}`,
        // 新对话独立起链，避免沿用信箱中最近一次停笔投递的链。
        chainId: randomUUID(), maxHops: config.defaultMaxHops,
      });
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
      }

      const { id, status, chainId, hopCount, maxHops, expiresAt } =
        resultMail;
      data = {
        id,
        status,
        autoWoke,
        standbyWaiting,
        ...(probedStatus ? { targetActivityStatus: probedStatus } : {}),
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
    data = listSourcesForMcp(scope);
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
