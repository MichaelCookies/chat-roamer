import { normalizeWorkspaceCwdKey } from "../meta-store";
import { summaryActivity } from "../providers/activity";
import { afterCursor, messageCursor } from "../live";
import {
  messageBodyText,
  stripVerbatimPrefix,
  truncateText,
} from "../../shared/text-utils";
import type {
  ConversationDetail,
  ConversationSummary,
  Harness,
  McpPrivacyPolicy,
  McpToolName,
  McpToolSpec,
  SourceId,
  TargetActivityProbeResult,
} from "../../shared/types";
import type { SourcePluginRegistry } from "../providers/registry";
import type { ArchiveSourceInstance } from "../providers/types";

export interface McpToolDefinition extends McpToolSpec {
  name: McpToolName;
  inputSchema: Record<string, unknown>;
}

export interface McpExecutionScope {
  registry: SourcePluginRegistry;
  allowedSourceIds: SourceId[];
  privacy: McpPrivacyPolicy;
}

const referencesSchema = {
  type: "array",
  maxItems: 12,
  description: "Optional conversation references so the target assistant can inspect full turns via roamer_read.",
  items: {
    type: "object",
    required: ["source", "conversationId", "title", "turns"],
    properties: {
      source: { type: "string" },
      conversationId: { type: "string" },
      title: { type: "string" },
      turns: { type: "array", minItems: 1, items: { type: "integer", minimum: 1 } },
      summary: { type: "string" },
    },
  },
};

export function needsInjection(name: string): boolean {
  return (
    name === "roamer_ask" ||
    name === "roamer_task" ||
    name === "roamer_standby" ||
    name === "roamer_rename"
  );
}

export const UNIFIED_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: "roamer_sources",
    description:
      "List enabled conversation sources authorized for MCP access, including CLI availability, collaboration capabilities, selectable model/effort catalogs, and current host policy flags.",
    inputSchema: {
      type: "object",
      properties: {
        includeModels: {
          type: "boolean",
          default: true,
          description: "Include selectable model catalogs and effort/service-tier options per source (default true).",
        },
      },
    },
  },
  {
    name: "roamer_search",
    description:
      "Unified search and discovery across authorized conversation sources: pass `query` for full-text search, omit `query` to list recent conversations, or set `groupBy: \"workspace\"` to summarize recent progress across a project folder.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Optional search keyword, topic, or deep-link URI. Omit to list recent conversations.",
        },
        source: {
          type: "string",
          description: "Optional source ID filter. Omit to search across all authorized sources.",
        },
        cwd: {
          type: "string",
          description: "Optional workspace path substring filter.",
        },
        groupBy: {
          type: "string",
          enum: ["conversation", "workspace"],
          default: "conversation",
          description: "Set `workspace` to aggregate user goals, conclusions, and changed files across recent sessions.",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "Maximum results to return (default 20 for list, 15 for full-text search, 5 for workspace summary).",
        },
        live: {
          type: "boolean",
          description: "Probe live activity state for returned conversations (when listing recent conversations).",
        },
        includeThoughts: {
          type: "boolean",
          description: "Include model reasoning/thoughts in full-text search when allowed by host privacy policy (default false).",
        },
        includeArchived: {
          type: "boolean",
          description: "Include archived conversations when allowed by host privacy policy (default true).",
        },
        includeInternal: {
          type: "boolean",
          description: "Include subagent/internal conversations when allowed by host privacy policy (default false).",
        },
      },
    },
  },
  {
    name: "roamer_read",
    description:
      "Read conversation turns and live activity/collaboration status by `conversationId` (supports raw IDs or deep-link URIs; omit `source` to auto-locate across authorized sources).",
    inputSchema: {
      type: "object",
      required: ["conversationId"],
      properties: {
        conversationId: {
          type: "string",
          description: "Conversation ID, thread UUID, or deep-link URI.",
        },
        source: {
          type: "string",
          description: "Optional source ID. Omit to locate automatically across authorized sources.",
        },
        mode: {
          type: "string",
          enum: ["recent", "summary", "range", "full"],
          description: "Window mode: `recent` (last maxTurns, default), `summary` (head + tail), `range` (turnStart..turnEnd), or `full`.",
        },
        turnStart: { type: "integer", minimum: 1 },
        turnEnd: { type: "integer", minimum: 1 },
        maxTurns: {
          type: "integer",
          minimum: 1,
          maximum: 200,
          description: "Number of turns to return in `recent` mode (default 8).",
        },
        sinceTurn: { type: "integer", minimum: 0, description: "Only return turns strictly after this turn number." },
        sinceMessageId: { type: "string", description: "Incremental cursor returned in `nextCursor.sinceMessageId`." },
        includeTools: {
          type: "boolean",
          description: "Include expanded shell/file/MCP tool call details (default false).",
        },
        includeThoughts: {
          type: "boolean",
          description: "Include model reasoning/thoughts when allowed by host privacy policy (default false).",
        },
        maxCharsPerMessage: {
          type: "integer",
          minimum: 200,
          maximum: 32000,
          description: "Max characters per message body (default 4000).",
        },
        live: { type: "boolean", description: "Read live tail updates from disk." },
      },
    },
  },
  {
    name: "roamer_ask",
    description:
      "Submit a task to another local coding assistant. Omit `conversationId` to start a new conversation (pass `cwd` for a project folder, or omit `cwd` for an isolated scratch workspace); pass `conversationId` to send a follow-up and wake the session. Waits up to `waitSec` (default 50s; pass 0 for immediate async launch) and returns a taskId. Only completed includes a verified reply. claimed means pickup only; runner_finished means the runner exited without a confirmed reply. Never resend automatically.",
    inputSchema: {
      type: "object",
      required: ["source", "prompt"],
      properties: {
        source: {
          type: "string",
          description: "Target assistant source ID.",
        },
        prompt: {
          type: "string",
          minLength: 1,
          maxLength: 24000,
          description: "Question or task instruction for the target assistant.",
        },
        conversationId: {
          type: "string",
          description: "Optional existing conversation ID (or deep link) to continue. Omit to create a new conversation.",
        },
        cwd: {
          type: "string",
          description: "Optional absolute project directory when creating a new conversation. Omit for an isolated scratch workspace.",
        },
        title: {
          type: "string",
          minLength: 1,
          maxLength: 120,
          description: "Optional conversation title (applied automatically when the target source supports native rename).",
        },
        model: {
          type: "string",
          description: "Optional model ID or display alias (see `roamer_sources` for available models).",
        },
        effort: {
          type: "string",
          description: "Optional reasoning effort level.",
        },
        serviceTier: {
          type: "string",
          description: "Optional service tier.",
        },
        storageProfileId: {
          type: "string",
          description: "Optional storage/account profile ID when the source has multiple profiles.",
        },
        references: referencesSchema,
        replyTo: {
          type: "object",
          description: "Optional explicit, authorized destination for a background runner exit notice (task ID only). No implicit recipient.",
          required: ["source", "conversationId"],
          properties: { source: { type: "string" }, conversationId: { type: "string" } },
        },
        waitSec: {
          type: "number",
          minimum: 0,
          maximum: 300,
          default: 50,
          description: "Seconds to wait for completion before returning `nextCall` (default 50; set 0 to return immediately).",
        },
        chainId: {
          type: "string",
          description: "Optional collaboration chain ID when continuing a multi-turn paired loop.",
        },
        maxHops: {
          type: "integer",
          minimum: 1,
          maximum: 10,
          description: "Optional automatic relay hop limit (1-10).",
        },
      },
    },
  },
  {
    name: "roamer_task",
    description:
      "Manage or await background collaboration tasks spawned via `roamer_ask`: `wait` returns a verified `reply` only for completed. claimed, reviewed, delivered and runner_finished do not imply a reply; `status` lists matching tasks; `probe` checks live child-process and file write health; `reset_hops` unlocks a hop-limited task; `cancel` aborts a queued or running background task.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: {
          type: "string",
          enum: ["wait", "status", "probe", "reset_hops", "cancel"],
          description: "Operation to perform on the background task(s).",
        },
        taskId: {
          type: "string",
          description: "Task ID returned by `roamer_ask` (required for `wait`, `probe`, `reset_hops`, and `cancel`).",
        },
        source: {
          type: "string",
          description: "Optional source ID filter for `status`.",
        },
        conversationId: {
          type: "string",
          description: "Optional conversation ID filter for `status`.",
        },
        cwd: {
          type: "string",
          description: "Optional workspace path filter for `status`.",
        },
        chainId: {
          type: "string",
          description: "Optional collaboration chain ID filter for `status`.",
        },
        includeCompleted: {
          type: "boolean",
          default: false,
          description: "Include completed/cancelled history items in `status` (always true when `taskId` is provided).",
        },
        limit: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          default: 20,
        },
        waitSec: {
          type: "number",
          minimum: 0.05,
          maximum: 300,
          default: 50,
          description: "Max wait duration in seconds when `action` is `wait` (default 50).",
        },
      },
    },
  },
  {
    name: "roamer_standby",
    description:
      "Receive incoming messages addressed to your current session or workspace when the user explicitly places this session in standby mode (`mode: \"wait\"` blocks up to `timeoutSec`; `mode: \"check\"` checks once immediately).",
    inputSchema: {
      type: "object",
      required: ["source"],
      properties: {
        mode: {
          type: "string",
          enum: ["wait", "check"],
          default: "wait",
          description: "`wait` (default) blocks in-place for incoming work; `check` claims one queued message immediately without waiting.",
        },
        source: {
          type: "string",
          description: "Your own assistant source ID.",
        },
        conversationId: {
          type: "string",
          description: "Your current conversation ID (or deep link).",
        },
        cwd: {
          type: "string",
          description: "Your current absolute workspace path (when conversationId is unavailable).",
        },
        timeoutSec: {
          type: "number",
          minimum: 0.05,
          maximum: 300,
          default: 50,
          description: "Max wait duration in seconds when `mode` is `wait` (default 50).",
        },
      },
    },
  },
  {
    name: "roamer_rename",
    description:
      "Rename a conversation (`target: \"conversation\"`, when native rename is supported) or set an app display alias for a workspace folder (`target: \"workspace\"`).",
    inputSchema: {
      type: "object",
      required: ["target", "source", "idOrCwd", "name"],
      properties: {
        target: {
          type: "string",
          enum: ["conversation", "workspace"],
          description: "Whether to rename a `conversation` or a `workspace` alias.",
        },
        source: {
          type: "string",
          description: "Assistant source ID.",
        },
        idOrCwd: {
          type: "string",
          description: "Conversation ID (when `target` is `conversation`) or absolute workspace path (when `target` is `workspace`).",
        },
        name: {
          type: "string",
          maxLength: 120,
          description: "New conversation title (1-120 chars) or workspace display alias (empty string clears workspace alias).",
        },
      },
    },
  },
];

export function buildEffectiveMcpTools(
  enabledTools: McpToolName[],
  effectiveSourceIds: SourceId[],
  collaborators: SourceId[],
  policy?: { allowInjection: boolean; createSources: SourceId[]; renameSources?: SourceId[] },
): McpToolDefinition[] {
  const toolSet = new Set(enabledTools);
  const targets = collaborators.filter((id) => effectiveSourceIds.includes(id));
  return UNIFIED_MCP_TOOLS.filter(({ name }) => {
    if (!toolSet.has(name) || (needsInjection(name) && policy?.allowInjection === false)) return false;
    if (needsInjection(name)) {
      return targets.length > 0;
    }
    return true;
  }).map((tool) => {
    const schemaClone = structuredClone(tool.inputSchema) as {
      properties?: Record<string, Record<string, unknown>>;
    };
    if (effectiveSourceIds.length > 0 && schemaClone.properties?.source) {
      const sourceEnum = needsInjection(tool.name) ? targets : effectiveSourceIds;
      if (sourceEnum.length > 0) schemaClone.properties.source.enum = [...sourceEnum];
      else delete schemaClone.properties.source.enum;
    }
    return {
      ...tool,
      inputSchema: schemaClone as Record<string, unknown>,
    };
  });
}

function getEffectivePlugins(scope: McpExecutionScope) {
  const allowSet = new Set(scope.allowedSourceIds);
  return scope.registry
    .listPlugins()
    .filter((p) => p.enabled && allowSet.has(p.id));
}

function selectScopedInstances(
  scope: McpExecutionScope,
  sourceFilter?: string | string[],
): ArchiveSourceInstance[] {
  const allowedIds = new Set(getEffectivePlugins(scope).map((p) => p.id));

  let targetIds: SourceId[];
  if (sourceFilter !== undefined) {
    const requested = (
      Array.isArray(sourceFilter) ? sourceFilter : [sourceFilter]
    )
      .map((s) => s.trim())
      .filter(Boolean);
    if (requested.length > 0) {
      for (const reqId of requested) {
        if (!allowedIds.has(reqId)) {
          throw new Error(
            `数据源 ${reqId} 未在主程序 MCP 配置中授权开放或未启用`,
          );
        }
      }
      targetIds = requested;
    } else {
      targetIds = Array.from(allowedIds);
    }
  } else {
    targetIds = Array.from(allowedIds);
  }

  const out: ArchiveSourceInstance[] = [];
  for (const id of targetIds) {
    const inst = scope.registry.getEnabledInstance(id);
    if (inst) out.push(inst);
  }
  return out;
}

export function listSourcesForMcp(scope: McpExecutionScope) {
  const effective = getEffectivePlugins(scope);
  return {
    enabledCount: effective.length,
    privacy: scope.privacy,
    sources: effective.map((s) => ({
      id: s.id,
      name: s.name,
      title: s.title,
      dirExists: s.dirExists,
      capabilities: s.capabilities,
    })),
  };
}

export async function listConversationsForMcp(
  scope: McpExecutionScope,
  args: {
    source?: SourceId;
    live?: boolean;
    query?: string;
    cwd?: string;
    limit?: number;
    includeArchived?: boolean;
    includeInternal?: boolean;
  },
) {
  const {
    source,
    query = "",
    cwd = "",
    limit = 20,
    includeArchived = true,
    includeInternal = false,
  } = args;

  const effectiveArchived = includeArchived && scope.privacy.allowArchived;
  const effectiveInternal = includeInternal && scope.privacy.allowInternal;

  const instances = selectScopedInstances(scope, source);
  const lists = await Promise.all(instances.map((i) => i.listConversations({ live: args.live })));
  const merged: ConversationSummary[] = lists.flatMap((l) => l.items);
  const workspaceAliases = Object.fromEntries(lists.flatMap((list) => Object.entries(list.workspaceAliases ?? {}).map(([key, value]) => [`${list.source}:${key}`, value])));

  const qLower = query.trim().toLowerCase();
  const cwdLower = stripVerbatimPrefix(cwd).toLowerCase();
  const maxItems = Math.max(1, Math.min(100, limit));

  const filtered = merged.filter((item) => {
    if (!effectiveArchived && item.archived) return false;
    if (!effectiveInternal && item.threadKind && item.threadKind !== "user") {
      return false;
    }
    if (cwdLower && !(item.cwd || "").toLowerCase().includes(cwdLower)) {
      return false;
    }
    if (qLower) {
      const hay =
        `${item.source} ${item.title} ${item.cwd || ""} ${item.gitBranch || ""} ${item.preview} ${item.meta.tags.join(" ")}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  filtered.sort((a, b) =>
    (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
  );

  const page = filtered.slice(0, maxItems);
  if (args.live) {
    // 先过滤与分页，内置来源仅探测当前页日志尾部。
    for (const item of page) {
      const source = scope.registry.getEnabledInstance(item.source);
      const activity = source && await summaryActivity(source, item).catch(() => null);
      item.activityState = activity?.activityState ?? "idle";
      item.lastActivityAt = activity?.lastActivityAt ?? item.updatedAt;
    }
  }
  return {
    sourcesQueried: instances.map((i) => i.sourceId),
    totalMatched: filtered.length,
    conversations: page.map((it) => ({
      ...(args.live ? { activityState: it.activityState, lastActivityAt: it.lastActivityAt } : {}),
      source: it.source,
      id: it.id,
      uri: it.sourceUri,
      title: it.title,
      cwd: it.cwd,
      gitBranch: it.gitBranch,
      archived: Boolean(it.archived),
      threadKind: it.threadKind || "user",
      model: it.model,
      updatedAt: it.endedAt || it.updatedAt,
      turns: it.stats.turnCount,
      toolCalls: it.stats.toolCallCount ?? 0,
      tokens: it.stats.totalTokens,
      tags: it.meta.tags,
      starred: it.meta.starred,
      ...(it.cwd && workspaceAliases[`${it.source}:${normalizeWorkspaceCwdKey(it.cwd)}`] ? { projectAlias: workspaceAliases[`${it.source}:${normalizeWorkspaceCwdKey(it.cwd)}`] } : {}),
    })),
  };
}

export async function readConversationForMcp(
  scope: McpExecutionScope,
  args: {
    source?: SourceId;
    idOrUri: string;
    live?: boolean;
    sinceTurn?: number;
    sinceMessageId?: string;
    mode?: "recent" | "summary" | "range" | "full";
    turnStart?: number;
    turnEnd?: number;
    maxTurns?: number;
    includeToolCalls?: boolean;
    includeThoughts?: boolean;
    maxCharsPerMessage?: number;
  },
) {
  const instances = selectScopedInstances(scope, args.source);
  let detail: ConversationDetail | null = null;

  for (const inst of instances) {
    if (args.idOrUri.includes("://") && inst.resolveDeepLink) {
      const prefixes = scope.registry.getPluginMeta(inst.sourceId)?.capabilities.deepLinkPrefixes;
      if (prefixes?.length && !prefixes.some((p) => args.idOrUri.toLowerCase().includes(p))) continue;
    }
    const useLive =
      args.live === true ||
      (args.live !== false &&
        scope.registry.pluginHost.hasPermission(inst.sourceId, "live_status"));
    detail = await inst.getConversation(args.idOrUri, { live: useLive });
    if (detail) break;
  }

  if (!detail) {
    throw new Error(`未在已授权 MCP 数据源中找到会话：${args.idOrUri}`);
  }
  if (detail.archived && !scope.privacy.allowArchived) {
    throw new Error("当前 MCP 隐私策略已禁止读取已归档会话");
  }
  if (
    detail.threadKind &&
    detail.threadKind !== "user" &&
    !scope.privacy.allowInternal
  ) {
    throw new Error("当前 MCP 隐私策略已禁止读取子智能体/内部会话");
  }

  const incremental = args.sinceTurn !== undefined || Boolean(args.sinceMessageId);
  const mode = args.mode ?? (incremental ? "full" : "recent");
  const maxTurns = Math.max(1, Math.min(200, args.maxTurns ?? 8));
  const maxChars = Math.max(
    200,
    Math.min(32000, args.maxCharsPerMessage ?? 4000),
  );
  const includeToolCalls = Boolean(args.includeToolCalls);
  const includeThoughts =
    Boolean(args.includeThoughts) && scope.privacy.allowThoughts;

  const turnNums = Array.from(
    new Set(detail.messages.map((m) => m.turnNumber)),
  ).sort((a, b) => a - b);

  let selectedTurns: Set<number>;
  if (mode === "full") {
    selectedTurns = new Set(turnNums);
  } else if (mode === "range") {
    const s = args.turnStart ?? 1;
    const e = args.turnEnd ?? detail.stats.turnCount;
    selectedTurns = new Set(turnNums.filter((n) => n >= s && n <= e));
  } else if (mode === "summary") {
    const head = turnNums.slice(0, 2);
    const tail = turnNums.slice(-Math.min(4, maxTurns));
    selectedTurns = new Set([...head, ...tail]);
  } else {
    selectedTurns = new Set(turnNums.slice(-maxTurns));
  }

  const start = args.sinceMessageId ? afterCursor(detail.messages, args.sinceMessageId) : 0;
  const selected = detail.messages.slice(start).filter((m) => selectedTurns.has(m.turnNumber) &&
    (args.sinceMessageId || args.sinceTurn === undefined || m.turnNumber > args.sinceTurn));
  const last = selected.at(-1);
  const trimPrompt = scope.registry.capabilities(detail.source).promptTrimMode === "strip_prompt_wrappers";
  const messages = selected.map((m) => ({
      id: m.id,
      turnNumber: m.turnNumber,
      role: m.role,
      createTime: m.createTime,
      model: m.model,
      text: truncateText(trimPrompt ? messageBodyText(m) : m.text, maxChars),
      ...(includeThoughts && m.thought
        ? { thought: truncateText(m.thought.text, maxChars) }
        : {}),
      ...(m.toolCalls && m.toolCalls.length > 0
        ? includeToolCalls
          ? {
              toolCalls: m.toolCalls.map((tc) => ({
                kind: tc.kind,
                title: tc.title,
                status: tc.status,
                exitCode: tc.exitCode,
                files: tc.files?.map((f) => `${f.kind}:${f.path}`),
                input: tc.input ? truncateText(tc.input, 800) : undefined,
                output: tc.output
                  ? truncateText(tc.output, 1200)
                  : undefined,
              })),
            }
          : { toolCallSummary: `${m.toolCalls.length} 步工具操作` }
        : {}),
    }));

  return {
    source: detail.source,
    id: detail.id,
    uri: detail.sourceUri,
    title: detail.title,
    cwd: detail.cwd,
    gitBranch: detail.gitBranch,
    archived: Boolean(detail.archived),
    ...(detail.clientChannel ? { clientChannel: detail.clientChannel } : {}),
    threadKind: detail.threadKind || "user",
    segmentCount: detail.segmentCount ?? 1,
    totalTurns: detail.stats.turnCount,
    totalTokens: detail.stats.totalTokens,
    returnedMode: mode,
    returnedTurnNumbers: [...new Set(selected.map((m) => m.turnNumber))],
    activityState: detail.activityState ?? "idle",
    lastActivityAt: detail.lastActivityAt ?? detail.updatedAt,
    nextCursor: {
      sinceTurn: last?.turnNumber ?? args.sinceTurn ?? 0,
      sinceMessageId: last ? messageCursor(last) : args.sinceMessageId,
    },
    note: detail.meta.note || undefined,
    messages,
  };
}

export async function probeConversationActivityForMcp(
  scope: McpExecutionScope,
  target: Harness,
  conversationId: string,
): Promise<TargetActivityProbeResult & { clientChannel?: "desktop" | "cli"; title?: string }> {
  try {
    const detail = await readConversationForMcp(scope, {
      source: target,
      idOrUri: conversationId,
      live: true,
      mode: "recent",
      maxTurns: 1,
    });
    if (detail.activityState === "writing" || detail.activityState === "waiting_tool") {
      return {
        status: "busy",
        activityState: detail.activityState,
        ...(detail.clientChannel ? { clientChannel: detail.clientChannel } : {}),
        ...(detail.title ? { title: detail.title } : {}),
      };
    }
    return {
      status: "idle",
      activityState: "idle",
      ...(detail.clientChannel ? { clientChannel: detail.clientChannel } : {}),
      ...(detail.title ? { title: detail.title } : {}),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (/未授权|已禁止|隐私策略/.test(reason)) {
      return { status: "denied", reason };
    }
    return { status: "unknown", reason };
  }
}

export async function searchConversationsForMcp(
  scope: McpExecutionScope,
  args: {
    query: string;
    source?: SourceId;
    cwd?: string;
    includeThoughts?: boolean;
    includeArchived?: boolean;
    limit?: number;
  },
) {
  const instances = selectScopedInstances(scope, args.source);
  const effectiveThoughts =
    Boolean(args.includeThoughts) && scope.privacy.allowThoughts;
  const effectiveArchived =
    (args.includeArchived ?? true) && scope.privacy.allowArchived;

  const perSourceHits = await Promise.all(
    instances.map((inst) =>
      inst.searchConversations(args.query, {
        includeThoughts: effectiveThoughts,
        includeArchived: effectiveArchived,
        includeInternal: scope.privacy.allowInternal,
      }),
    ),
  );
  const visibleHits = perSourceHits.flat().filter((h) => {
    if (!effectiveArchived && h.archived) return false;
    if (!scope.privacy.allowInternal && h.threadKind && h.threadKind !== "user") {
      return false;
    }
    return true;
  });
  const cwdLower = args.cwd ? stripVerbatimPrefix(args.cwd).toLowerCase() : "";
  const filtered = (
    cwdLower
      ? visibleHits.filter((h) => (h.cwd || "").toLowerCase().includes(cwdLower))
      : visibleHits
  ).sort((a, b) => b.totalMatches - a.totalMatches);

  const limit = Math.max(1, Math.min(50, args.limit ?? 15));
  return {
    query: args.query,
    sourcesQueried: instances.map((i) => i.sourceId),
    totalMatched: filtered.length,
    hits: filtered.slice(0, limit).map((h) => ({
      source: h.source,
      id: h.conversationId,
      title: h.title,
      cwd: h.cwd,
      archived: Boolean(h.archived),
      updatedAt: h.updatedAt,
      totalMatches: h.totalMatches,
      matches: h.matches,
    })),
  };
}

export async function getProjectProgressForMcp(
  scope: McpExecutionScope,
  args: {
    cwdOrKeyword: string;
    sources?: SourceId[];
    maxConversations?: number;
    recentTurnsPerConversation?: number;
  },
) {
  const maxItems = Math.max(1, Math.min(10, args.maxConversations ?? 5));
  const recentTurns = Math.max(
    1,
    Math.min(6, args.recentTurnsPerConversation ?? 3),
  );
  const instances = selectScopedInstances(scope, args.sources);
  const kw = args.cwdOrKeyword.trim().toLowerCase();
  const kwClean = stripVerbatimPrefix(args.cwdOrKeyword).toLowerCase();

  const listResponses = await Promise.all(
    instances.map((inst) => inst.listConversations()),
  );
  const allItems = listResponses.flatMap((r) => r.items);
  const workspaceAliases = Object.fromEntries(listResponses.flatMap((list) => Object.entries(list.workspaceAliases ?? {}).map(([key, value]) => [`${list.source}:${key}`, value])));

  let bodyMatchedIds = new Set<string>();
  if (kw) {
    const searchHits = await Promise.all(
      instances.map((inst) =>
        inst
          .searchConversations(args.cwdOrKeyword, {
            includeThoughts: false,
            includeArchived: scope.privacy.allowArchived,
            includeInternal: scope.privacy.allowInternal,
          })
          .catch(() => []),
      ),
    );
    bodyMatchedIds = new Set(searchHits.flat().map((h) => `${h.source}:${h.conversationId}`));
  }

  const matched = allItems
    .filter((item) => {
      if (!scope.privacy.allowArchived && item.archived) return false;
      if (
        !scope.privacy.allowInternal &&
        item.threadKind &&
        item.threadKind !== "user"
      ) {
        return false;
      }
      if (!kw && !kwClean) return true;
      if (bodyMatchedIds.has(`${item.source}:${item.id}`)) return true;
      const hay =
        `${item.title} ${item.cwd || ""} ${item.gitBranch || ""} ${item.preview} ${item.meta.tags.join(" ")}`.toLowerCase();
      return (
        (Boolean(kw) && hay.includes(kw)) ||
        (Boolean(kwClean) && (item.cwd || "").toLowerCase().includes(kwClean))
      );
    })
    .sort((a, b) =>
      (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
    )
    .slice(0, maxItems);

  const summaries = [];
  for (const item of matched) {
    const inst = instances.find((i) => i.sourceId === item.source);
    if (!inst) continue;
    const detail = await inst.getConversation(item.id);
    if (!detail) continue;

    const userMsgs = detail.messages.filter((m) => m.role === "user");
    const modelMsgs = detail.messages.filter((m) => m.role === "model");
    const changedFiles = new Set<string>();
    for (const m of modelMsgs) {
      for (const tc of m.toolCalls ?? []) {
        for (const f of tc.files ?? []) {
          changedFiles.add(f.path);
        }
      }
    }

    const recentPairs = [];
    for (const u of userMsgs.slice(-recentTurns)) {
      const ai = modelMsgs.find((m) => m.turnNumber === u.turnNumber);
      recentPairs.push({
        turnNumber: u.turnNumber,
        createTime: u.createTime,
        userGoal: truncateText(scope.registry.capabilities(detail.source).promptTrimMode === "strip_prompt_wrappers" ? messageBodyText(u) : u.text, 600),
        assistantConclusion: ai
          ? truncateText(ai.text, 1200)
          : "(未产生文本结论)",
        toolsUsed: ai?.toolCalls?.length ?? 0,
      });
    }

    summaries.push({
      source: detail.source,
      id: detail.id,
      uri: detail.sourceUri,
      title: detail.title,
      cwd: detail.cwd,
      ...(detail.cwd && workspaceAliases[`${detail.source}:${normalizeWorkspaceCwdKey(detail.cwd)}`] ? { projectAlias: workspaceAliases[`${detail.source}:${normalizeWorkspaceCwdKey(detail.cwd)}`] } : {}),
      gitBranch: detail.gitBranch,
      archived: Boolean(detail.archived),
      updatedAt: detail.endedAt || detail.updatedAt,
      totalTurns: detail.stats.turnCount,
      note: detail.meta.note || undefined,
      changedFiles: Array.from(changedFiles).slice(0, 30),
      recentTurns: recentPairs,
    });
  }

  return {
    query: args.cwdOrKeyword,
    sourcesQueried: instances.map((i) => i.sourceId),
    conversationCount: summaries.length,
    conversations: summaries,
  };
}
