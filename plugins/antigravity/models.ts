import { CLAUDE_MODEL_ALIASES, formatClaudeModelName } from "../claude/model-names";
import { formatGeminiModelName } from "../aistudio/model-names";
import type {
  PluginModelCatalog,
  PluginModelEffortOption,
  PluginModelOption,
  PluginModelPlannerOption,
} from "../../shared/types";

const EFFORT_LABELS: Record<string, string> = {
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
};

const MODEL_ALIASES: Record<string, { name: string; shortName: string }> = {
  orchestrator: { name: "Orchestrator", shortName: "Orchestrator" },
  "gemini-pro-orchestrator-neon": { name: "Orchestrator (4 Neon)", shortName: "Orchestrator" },
  "gemini-pro-orchestrator": { name: "Orchestrator (4 Carbon)", shortName: "Orchestrator" },
  "gemini-pro-orchestrator-argon": { name: "Orchestrator (4 Argon)", shortName: "Orchestrator" },
  ...Object.fromEntries(Object.entries(CLAUDE_MODEL_ALIASES).filter(([key]) => key.startsWith("claude-"))),
  ...Object.fromEntries([
    "gemini-helium", "gemini-4-neon", "gemini-4-carbon", "gemini-4-argon", "gemini-4-hydrogen",
    "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-pro",
    "gemini-3-pro", "gemini-3-flash", "gemini-2.5-pro", "gemini-2.5-flash",
  ].map(id => [id, geminiName(id)])),
};

const KNOWN_PLANNER_LABELS: Record<string, string> = {
  "gemini-pro-orchestrator-neon": "4 Neon",
  "gemini-pro-orchestrator": "4 Carbon",
  "gemini-pro-orchestrator-argon": "4 Argon",
};

function makeEffort(val: string): PluginModelEffortOption {
  const key = val.toLowerCase();
  return { value: key, label: EFFORT_LABELS[key] ?? val };
}

const DEFAULT_PLANNER_OPTIONS: PluginModelPlannerOption[] = [
  { value: "gemini-pro-orchestrator-neon", label: "4 Neon", model: "gemini-pro-orchestrator-neon" },
  { value: "gemini-pro-orchestrator", label: "4 Carbon", model: "gemini-pro-orchestrator" },
  { value: "gemini-pro-orchestrator-argon", label: "4 Argon", model: "gemini-pro-orchestrator-argon" },
];

const BUILTIN_ANTIGRAVITY_MODELS: PluginModelOption[] = [
  {
    id: "orchestrator",
    name: "Orchestrator",
    shortName: "Orchestrator",
    isDefault: true,
    plannerLabel: "默认规划",
    plannerOptions: DEFAULT_PLANNER_OPTIONS,
  },
  {
    id: "gemini-4-neon",
    ...MODEL_ALIASES["gemini-4-neon"],
    defaultEffort: "high",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
  },
  {
    id: "gemini-helium",
    ...MODEL_ALIASES["gemini-helium"],
    defaultEffort: "high",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
  },
  {
    id: "gemini-4-carbon",
    ...MODEL_ALIASES["gemini-4-carbon"],
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
  {
    id: "gemini-4-hydrogen",
    ...MODEL_ALIASES["gemini-4-hydrogen"],
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
  },
  {
    id: "claude-opus-5-5",
    ...MODEL_ALIASES["claude-opus-5-5"],
    defaultEffort: "high",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
  {
    id: "claude-sonnet-5-5",
    ...MODEL_ALIASES["claude-sonnet-5-5"],
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
];

function geminiName(id: string) {
  const name = formatGeminiModelName(id).replace(/^Gemini (?=\d)/, "").replace(/([a-z])([A-Z])/g, "$1 $2");
  return { name: name === id ? `模型 ${name}` : name, shortName: name };
}

function prettyBaseName(id: string) {
  const key = id.toLowerCase();
  if (Object.hasOwn(MODEL_ALIASES, key)) return MODEL_ALIASES[key];
  if (/^claude-/i.test(id)) return formatClaudeModelName(id);
  return geminiName(id);
}

const COMPOUND_ID = /^(.+)-(low|medium|high|xhigh)$/i;

export function resolveAgyModelOption(rawId: string): PluginModelOption {
  const match = rawId.startsWith("gemini-pro-orchestrator") ? null : rawId.match(COMPOUND_ID);
  const id = match?.[1] ?? rawId;
  return { id, ...prettyBaseName(id), supportedEfforts: match ? [makeEffort(match[2])] : [] };
}

export async function discoverAntigravityModels(ctx: PluginContext): Promise<PluginModelCatalog> {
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

  if (cliAvailable && commandKey && ctx.cli?.queryCli) {
    try {
      const res = await ctx.cli.queryCli({
        commandKey,
        args: ["models"],
        timeoutMs: 8000,
      });
      if (res?.ok && res.stdout) {
        const parsed = parseAgyModelsOutput(res.stdout, ctx.pluginId, now);
        if (parsed) return parsed;
      }
      if (res?.error) lastError = res.error;
    } catch (err) {
      lastError = String(err);
    }
  }

  return {
    source: ctx.pluginId,
    models: BUILTIN_ANTIGRAVITY_MODELS,
    modelAliases: MODEL_ALIASES,
    defaultModel: "orchestrator",
    effortOptions: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
    sourceMethod: "builtin",
    updatedAt: now,
    cliAvailable,
    ...(lastError ? { lastError } : {}),
  };
}

function parseAgyModelsOutput(stdout: string, source: string, updatedAt: string): PluginModelCatalog | null {
  const tokens = stdout
    .split(/\r?\n/)
    .map((line) => line.trim().split(/[\s,]+/)[0]?.trim() ?? "")
    .filter((t) => /^[a-z][a-z0-9._-]{3,80}$/i.test(t) && t.includes("-"));
  if (tokens.length === 0) return null;

  const plannerOptions: PluginModelPlannerOption[] = [];
  const plannerSeen = new Set<string>();
  const grouped = new Map<string, Set<string>>();
  const effortMap = new Map<string, PluginModelEffortOption>();

  for (const token of tokens) {
    if (token.startsWith("gemini-pro-orchestrator")) {
      if (!plannerSeen.has(token)) {
        plannerSeen.add(token);
        const suffix = token.slice("gemini-pro-orchestrator".length).replace(/^-/, "");
        const fallbackLabel = suffix ? `${suffix[0].toUpperCase()}${suffix.slice(1)}` : "默认";
        plannerOptions.push({
          value: token,
          label: KNOWN_PLANNER_LABELS[token] ?? fallbackLabel,
          model: token,
        });
      }
      continue;
    }

    const match = token.match(COMPOUND_ID);
    const baseId = match ? match[1] : token;
    const effort = match ? match[2].toLowerCase() : "";
    let set = grouped.get(baseId);
    if (!set) {
      set = new Set<string>();
      grouped.set(baseId, set);
    }
    if (effort) {
      set.add(effort);
      if (!effortMap.has(effort)) effortMap.set(effort, makeEffort(effort));
    }
  }

  const models: PluginModelOption[] = [];
  if (plannerOptions.length > 0) {
    models.push({
      id: "orchestrator",
      name: "Orchestrator",
      shortName: "Orchestrator",
      isDefault: true,
      plannerLabel: "默认规划",
      plannerOptions,
    });
  }

  const effortOrder = ["low", "medium", "high", "xhigh"];
  for (const [baseId, efforts] of grouped.entries()) {
    const names = prettyBaseName(baseId);
    const orderedEfforts = effortOrder
      .filter((e) => efforts.has(e))
      .map((e) => makeEffort(e));
    models.push({
      id: baseId,
      name: names.name,
      shortName: names.shortName,
      ...(models.length === 0 ? { isDefault: true } : {}),
      supportedEfforts: orderedEfforts,
      ...(orderedEfforts.length > 0 ? {
        defaultEffort: efforts.has("medium") ? "medium" : orderedEfforts[0].value,
      } : {}),
    });
  }

  if (models.length === 0) return null;
  return {
    source,
    models,
    modelAliases: MODEL_ALIASES,
    defaultModel: models[0].id,
    effortOptions: effortMap.size > 0 ? [...effortMap.values()] : undefined,
    sourceMethod: "cli_live",
    updatedAt,
    cliAvailable: true,
  };
}

export function resolveAgyModelArg(targetModel?: string, targetEffort?: string): string | undefined {
  const model = targetModel?.trim();
  const effort = targetEffort?.trim().toLowerCase();
  if (!model) return undefined;
  if (model === "orchestrator") {
    return "gemini-pro-orchestrator";
  }
  if (model.startsWith("gemini-pro-orchestrator")) {
    return model;
  }
  if (COMPOUND_ID.test(model)) {
    return model;
  }
  return effort ? `${model}-${effort}` : model;
}
