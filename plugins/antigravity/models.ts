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
  "gemini-4-neon": { name: "4 Neon", shortName: "4 Neon" },
  "gemini-4-carbon": { name: "4 Carbon", shortName: "4 Carbon" },
  "gemini-4-hydrogen": { name: "4 Hydrogen", shortName: "4 Hydrogen" },
  "gemini-4-argon": { name: "4 Argon", shortName: "4 Argon" },
  "claude-opus-5-5": { name: "Claude Opus 5.5", shortName: "Opus 5.5" },
  "claude-sonnet-5-5": { name: "Claude Sonnet 5.5", shortName: "Sonnet 5.5" },
  "claude-opus-4-6": { name: "Claude Opus 4.6", shortName: "Opus 4.6" },
  "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", shortName: "Sonnet 4.6" },
  "claude-opus-4-5": { name: "Claude Opus 4.5", shortName: "Opus 4.5" },
  "claude-sonnet-4-5": { name: "Claude Sonnet 4.5", shortName: "Sonnet 4.5" },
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
    name: "4 Neon",
    shortName: "4 Neon",
    defaultEffort: "high",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
  },
  {
    id: "gemini-4-carbon",
    name: "4 Carbon",
    shortName: "4 Carbon",
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
  {
    id: "gemini-4-hydrogen",
    name: "4 Hydrogen",
    shortName: "4 Hydrogen",
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high"), makeEffort("xhigh")],
  },
  {
    id: "claude-opus-5-5",
    name: "Claude Opus 5.5",
    shortName: "Opus 5.5",
    defaultEffort: "high",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
  {
    id: "claude-sonnet-5-5",
    name: "Claude Sonnet 5.5",
    shortName: "Sonnet 5.5",
    defaultEffort: "medium",
    supportedEfforts: [makeEffort("low"), makeEffort("medium"), makeEffort("high")],
  },
];

function prettyBaseName(baseId: string): { name: string; shortName: string } {
  const known = MODEL_ALIASES[baseId.toLowerCase()];
  if (known) return known;
  const parts = baseId.replace(/^gemini-(?=\d)/i, "").split("-").filter(Boolean);
  const pretty: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i];
    const next = parts[i + 1];
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next)) {
      pretty.push(`${cur}.${next}`);
      i += 1;
    } else {
      pretty.push(cur[0].toUpperCase() + cur.slice(1));
    }
  }
  const formatted = pretty.join(" ");
  const shortName = /^Claude /i.test(formatted) ? formatted.replace(/^Claude /i, "") : formatted;
  return { name: formatted, shortName };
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

    const match = token.match(/^(.+)-(low|medium|high|xhigh)$/i);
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
      ...(orderedEfforts.length > 0 ? {
        defaultEffort: efforts.has("medium") ? "medium" : orderedEfforts[0].value,
        supportedEfforts: orderedEfforts,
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
  if (!model) {
    return effort ? `gemini-4-neon-${effort}` : undefined;
  }
  if (model === "orchestrator") {
    return "gemini-pro-orchestrator";
  }
  if (model.startsWith("gemini-pro-orchestrator")) {
    return model;
  }
  if (/-(?:low|medium|high|xhigh)$/i.test(model)) {
    return model;
  }
  return effort ? `${model}-${effort}` : model;
}
