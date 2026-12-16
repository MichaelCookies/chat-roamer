import type { PluginModelCatalog, PluginModelEffortOption, PluginModelOption } from "../../shared/types";

const MODEL_ALIASES: Record<string, { name: string; shortName: string }> = {
  sonnet: { name: "Claude Sonnet", shortName: "Sonnet" },
  opus: { name: "Claude Opus", shortName: "Opus" },
  opusplan: { name: "Opus 规划 + Sonnet 执行", shortName: "OpusPlan" },
  haiku: { name: "Claude Haiku", shortName: "Haiku" },
  "claude-opus-4-6": { name: "Claude Opus 4.6", shortName: "Opus 4.6" },
  "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", shortName: "Sonnet 4.6" },
  "claude-haiku-4-5": { name: "Claude Haiku 4.5", shortName: "Haiku 4.5" },
  "claude-opus-4-5": { name: "Claude Opus 4.5", shortName: "Opus 4.5" },
  "claude-sonnet-4-5": { name: "Claude Sonnet 4.5", shortName: "Sonnet 4.5" },
};

const CLAUDE_EFFORTS: PluginModelEffortOption[] = [
  { value: "low", label: "低" },
  { value: "medium", label: "中" },
  { value: "high", label: "高" },
  { value: "max", label: "极致" },
];

const BUILTIN_CLAUDE_MODELS: PluginModelOption[] = [
  {
    id: "sonnet",
    name: "Claude Sonnet",
    shortName: "Sonnet",
    isDefault: true,
    defaultEffort: "medium",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "日常编码默认主力",
  },
  {
    id: "opus",
    name: "Claude Opus",
    shortName: "Opus",
    defaultEffort: "high",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "复杂推理与架构设计",
  },
  {
    id: "opusplan",
    name: "Opus 规划 + Sonnet 执行",
    shortName: "OpusPlan",
    defaultEffort: "high",
    supportedEfforts: CLAUDE_EFFORTS,
    description: "Opus 规划后自动切换 Sonnet 实施",
  },
  {
    id: "haiku",
    name: "Claude Haiku",
    shortName: "Haiku",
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
    modelAliases: MODEL_ALIASES,
    defaultModel: "sonnet",
    defaultEffort: "medium",
    effortOptions: CLAUDE_EFFORTS,
    sourceMethod: "builtin",
    updatedAt: now,
    cliAvailable,
    ...(lastError ? { lastError } : {}),
  };
}
