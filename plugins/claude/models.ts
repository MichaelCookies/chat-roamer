import type { PluginModelCatalog, PluginModelEffortOption, PluginModelOption } from "../../shared/types";
import { CLAUDE_MODEL_ALIASES, CLAUDE_MODEL_SHORTHAND as shorthand } from "../lib/model-names";

const CLAUDE_EFFORTS: PluginModelEffortOption[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极致" },
];

const BUILTIN_CLAUDE_MODELS: PluginModelOption[] = [
  {
    id: "sonnet",
    ...shorthand.sonnet,
    isDefault: true,
    defaultEffort: "medium",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "日常编码默认主力",
  },
  {
    id: "opus",
    ...shorthand.opus,
    defaultEffort: "high",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "复杂推理与架构设计",
  },
  {
    id: "opusplan",
    ...shorthand.opusplan,
    defaultEffort: "high",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "Opus 规划后自动切换 Sonnet 实施",
  },
  {
    id: "haiku",
    ...shorthand.haiku,
    defaultEffort: "low",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "轻量快速响应",
  },
];

export async function discoverClaudeModels(ctx: PluginContext): Promise<PluginModelCatalog> {
  const now = new Date().toISOString();
  const commandKey = ctx.manifest.cli?.commandKey;
  let cliAvailable = false;
  let lastError: string | undefined;

  if (commandKey && ctx.cli) {
    try {
      const probe = await ctx.cli.probeAvailable(commandKey);
      cliAvailable = Boolean(probe?.available);
      if (!cliAvailable) lastError = probe?.hint;
    } catch (err) {
      lastError = String(err);
    }
  }

  return {
    source: ctx.pluginId,
    models: BUILTIN_CLAUDE_MODELS,
    modelAliases: CLAUDE_MODEL_ALIASES,
    defaultModel: "sonnet",
    defaultEffort: "medium",
    effortOptions: CLAUDE_EFFORTS,
    sourceMethod: "builtin",
    updatedAt: now,
    cliAvailable,
    ...(lastError ? { lastError } : {}),
  };
}
