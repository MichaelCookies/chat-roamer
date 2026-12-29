import type { ModelCatalogStore } from "../../core/model-catalog";
import { getProductConfig } from "../../shared/product";
import type { Harness, McpConfig, McpEffectiveSourceSummary } from "../../shared/types";
import type { ModelCatalogSummaryForMcp } from "./dispatch";

export function summarizeMcpArgs(args: Record<string, unknown>): string {
  const keys = Object.keys(args);
  if (keys.length === 0) return "{}";
  const parts: string[] = [];
  for (const key of keys.slice(0, 4)) {
    const raw = args[key];
    const str =
      typeof raw === "string"
        ? raw.length > 36
          ? `${raw.slice(0, 36)}…`
          : raw
        : JSON.stringify(raw);
    parts.push(`${key}=${str}`);
  }
  if (keys.length > 4) parts.push(`+${keys.length - 4}`);
  return parts.join(", ");
}

export function collectDefaultModelsBySource(
  modelCatalog: ModelCatalogStore | undefined,
  effectiveSources: McpEffectiveSourceSummary[],
): Map<string, string> {
  const out = new Map<string, string>();
  if (!modelCatalog) return out;
  for (const s of effectiveSources) {
    if (!s.capabilities.supportsCollaboration || !s.capabilities.supportsModelSelection) continue;
    const defModel = modelCatalog.peekCachedDefaultModel(s.id);
    if (defModel) out.set(s.id, defModel);
  }
  return out;
}

export function buildModelCatalogSummaryGetter(
  modelCatalog: ModelCatalogStore | undefined,
): ((source: Harness) => Promise<ModelCatalogSummaryForMcp | undefined>) | undefined {
  if (!modelCatalog) return undefined;
  return async (source) => {
    const res = await modelCatalog.getCatalog(source);
    const cat = res.catalog;
    return {
      ...(cat.defaultModel ? { defaultModel: cat.defaultModel } : {}),
      models: cat.models.map((m) => ({
        id: m.id,
        label: m.name,
        ...(m.shortName ? { shortLabel: m.shortName } : {}),
        ...(m.supportedEfforts?.length ? { efforts: m.supportedEfforts.map((e) => e.value) } : {}),
      })),
      ...(cat.serviceTiers?.length ? { serviceTiers: cat.serviceTiers.map((t) => t.value) } : {}),
    };
  };
}

export interface BuildMcpInstructionsInput {
  config: McpConfig;
  effectiveSources: McpEffectiveSourceSummary[];
  clientName: string;
  defaultModelsBySource?: ReadonlyMap<string, string>;
}

/**
 * 动态生成 MCP 握手 `InitializeResult.instructions` 自引导说明书（严格 <= 16 行，零硬编码厂商 ID）：
 * 全部可用来源、跨助手提问目标与推荐默认模型均由运行时已启用插件及 McpConfig.exposedSources 动态推导。
 */
export function buildMcpInitializeInstructions(input: BuildMcpInstructionsInput): string {
  const { config, effectiveSources, clientName, defaultModelsBySource } = input;
  const productName = getProductConfig().productName;

  if (!config.enabled) {
    return `${productName} MCP 当前已在主程序关闭，请在主程序「助手连接」面板开启后调用。`;
  }

  const readableText =
    effectiveSources.length > 0
      ? effectiveSources.map((s) => `${s.id} (${s.name})`).join(", ")
      : "尚未勾选任何可查阅来源";

  const collabTargets = config.allowInjection
    ? effectiveSources.filter((s) => Boolean(s.capabilities.supportsCollaboration))
    : [];

  const collabText =
    collabTargets.length > 0
      ? collabTargets
          .map((s) => {
            const defModel = defaultModelsBySource?.get(s.id);
            return defModel ? `${s.id} [默认模型: ${defModel}]` : s.id;
          })
          .join(", ")
      : config.allowInjection
        ? "当前已勾选来源中无协作助手"
        : "未开启跨助手发消息（仅只读查阅）";

  const lines: string[] = [
    `${productName} 本地多助手会话网关（当前连接客户端: ${clientName || "MCP Client"}）`,
    `已开放查阅来源: ${readableText}`,
    `可跨助手提问目标: ${collabText}`,
    "统一参数词典: source（来源 ID）、conversationId（对话 ID 或深链）、cwd（工程绝对路径）、prompt（提问内容）。",
    "直达调用指南:",
    "- 搜全文 / 列最近对话 / 看项目进展: roamer_search({ query?, source?, cwd?, groupBy?: \"conversation\"|\"workspace\" })",
    "- 读取对话正文与实时状态（source 可省自动跨源定位）: roamer_read({ conversationId, source?, mode?: \"recent\"|\"summary\"|\"range\"|\"full\" })",
  ];

  if (config.allowInjection && collabTargets.length > 0) {
    lines.push(
      "- 向另一助手新建或追问（不传 conversationId 即新建；仅 completed 带已确认的 reply，claimed 仅表示领取，runner_finished 仅表示执行器结束，勿自动重发）: roamer_ask({ source, prompt, conversationId?, cwd?, model?, replyTo? })；仅显式指定 replyTo: { source, conversationId } 时通知该会话",
      "- 续等长耗时任务 / 主动探活 / 取消运行: roamer_task({ action: \"wait\"|\"probe\"|\"status\"|\"reset_hops\"|\"cancel\", taskId })",
      "- 原地待命接收消息（仅用户明确要求当前会话待命时调用）: roamer_standby({ mode: \"wait\"|\"check\", source, conversationId? })",
      "- 对话或项目文件夹显示改名: roamer_rename({ target: \"conversation\"|\"workspace\", source, idOrCwd, name })",
    );
  }

  lines.push("- 查看详细来源能力与可选模型清单: roamer_sources({})");
  return lines.join("\n");
}
