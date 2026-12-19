import type {
  PluginModelCatalog,
  PluginModelEffortOption,
  PluginModelOption,
  PluginServiceTierOption,
} from "../../shared/types";

const EFFORT_LABELS: Record<string, string> = {
  none: "不思考",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "极致",
  ultra: "究极",
};

// 展示别名包括历史版本。当前可选型号仍以 model/list 为准。
const MODEL_ALIASES = Object.fromEntries([
  "gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.1-terra",
  "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra",
  "gpt-5.5", "gpt-5.4", "gpt-5.4-mini", "gpt-5.3-codex", "gpt-5.3-codex-spark",
  "gpt-5.2", "gpt-5.2-codex", "gpt-5.1", "gpt-5.1-codex", "gpt-5.1-codex-max",
  "gpt-5.1-codex-mini", "gpt-5", "gpt-5-mini", "gpt-5-codex", "codex-mini-latest",
  "o3", "o4-mini", "gpt-4.1", "gpt-4o",
].map(id => [id, formatCodexModelName(id)]));

export function formatCodexModelName(id: string, rawDisplayName?: string): { name: string; shortName: string } {
  const cleanId = id.trim();
  const cleanRaw = rawDisplayName?.trim();
  if (cleanRaw && cleanRaw.toLowerCase() !== cleanId.toLowerCase()) {
    return { name: cleanRaw, shortName: cleanRaw };
  }

  const stripped = cleanId.replace(/^gpt-(?=\d)/i, "").replace(/-\d{4}-\d{2}-\d{2}$/, "");
  const formatted = stripped
    .split("-")
    .filter(Boolean)
    .map((seg) => {
      const lower = seg.toLowerCase();
      if (lower === "codex") return "Codex";
      if (lower === "ai") return "AI";
      if (/^o\d+$/i.test(lower)) return lower;
      return seg.charAt(0).toUpperCase() + seg.slice(1);
    })
    .join(" ");
  const finalName = formatted === cleanId ? (/^o\d+$/i.test(cleanId) ? `OpenAI ${formatted}` : `模型 ${formatted}`) : formatted || cleanId;
  return { name: finalName, shortName: finalName };
}

const TIER_LABELS: Record<string, string> = {
  priority: "极速",
  fast: "极速",
  flex: "轻量",
  lite: "轻量",
  standard: "标准",
};

function formatEffort(value: string, description?: string): PluginModelEffortOption {
  const key = value.trim().toLowerCase();
  return {
    value: key,
    label: EFFORT_LABELS[key] ?? value,
    ...(description ? { description } : {}),
  };
}

function formatServiceTier(id: string, name?: string, description?: string): PluginServiceTierOption {
  const key = id.trim().toLowerCase();
  const label = TIER_LABELS[key] ?? (name && name !== id ? `${name}（${id}）` : name || id);
  return {
    value: id,
    label,
    ...(description ? { description } : {}),
  };
}

const DEFAULT_EFFORTS: PluginModelEffortOption[] = [
  formatEffort("low"),
  formatEffort("medium"),
  formatEffort("high"),
  formatEffort("xhigh"),
  formatEffort("ultra"),
];

const BUILTIN_CODEX_MODELS: PluginModelOption[] = [
  {
    id: "gpt-5.4",
    name: "5.4",
    shortName: "5.4",
    isDefault: true,
    defaultEffort: "high",
    supportedEfforts: DEFAULT_EFFORTS,
  },
  {
    id: "gpt-5.3-codex",
    name: "5.3 Codex",
    shortName: "5.3 Codex",
    defaultEffort: "high",
    supportedEfforts: DEFAULT_EFFORTS,
  },
  {
    id: "gpt-5.2-codex",
    name: "5.2 Codex",
    shortName: "5.2 Codex",
    defaultEffort: "medium",
    supportedEfforts: [formatEffort("low"), formatEffort("medium"), formatEffort("high")],
  },
];

const BUILTIN_TIERS: PluginServiceTierOption[] = [
  formatServiceTier("priority", "Fast", "Faster responses"),
];

export async function discoverCodexModels(ctx: PluginContext): Promise<PluginModelCatalog> {
  const now = new Date().toISOString();
  const commandKey = ctx.manifest.cli?.commandKey;
  if (!commandKey || !ctx.cli) {
    return {
      source: ctx.pluginId,
      models: BUILTIN_CODEX_MODELS,
      modelAliases: MODEL_ALIASES,
      defaultModel: BUILTIN_CODEX_MODELS[0].id,
      defaultEffort: "high",
      effortOptions: DEFAULT_EFFORTS,
      serviceTiers: BUILTIN_TIERS,
      sourceMethod: "builtin",
      updatedAt: now,
      cliAvailable: false,
    };
  }

  let cliAvailable = false;
  let lastError: string | undefined;
  try {
    const probe = await ctx.cli.probeAvailable(commandKey);
    cliAvailable = Boolean(probe?.available);
    if (!cliAvailable) {
      lastError = probe?.hint;
    }
  } catch (err) {
    lastError = String(err);
  }

  if (cliAvailable && ctx.cli.queryCli) {
    try {
      const res = await ctx.cli.queryCli({
        commandKey,
        args: ["app-server", "--listen", "stdio://"],
        stdinMessages: [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              clientInfo: { name: "chat_roamer", title: "ChatRoamer", version: "1.2.0" },
              capabilities: null,
            },
          }),
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "model/list",
            params: { limit: 50, includeHidden: false },
          }),
        ],
        stopOnJsonId: 2,
        timeoutMs: 8000,
      });

      if (res?.ok && res.stdout) {
        const parsed = parseCodexAppServerList(res.stdout, ctx.pluginId, now);
        if (parsed) return parsed;
      }
      if (res?.error) lastError = res.error;
    } catch (err) {
      lastError = String(err);
    }
  }

  return {
    source: ctx.pluginId,
    models: BUILTIN_CODEX_MODELS,
    modelAliases: MODEL_ALIASES,
    defaultModel: BUILTIN_CODEX_MODELS[0].id,
    defaultEffort: "high",
    effortOptions: DEFAULT_EFFORTS,
    serviceTiers: BUILTIN_TIERS,
    sourceMethod: "builtin",
    updatedAt: now,
    cliAvailable,
    ...(lastError ? { lastError } : {}),
  };
}

function parseCodexAppServerList(stdout: string, source: string, updatedAt: string): PluginModelCatalog | null {
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    try {
      const msg = JSON.parse(line) as {
        id?: number;
        result?: {
          data?: Array<{
            id?: string;
            model?: string;
            displayName?: string;
            description?: string;
            hidden?: boolean;
            isDefault?: boolean;
            defaultReasoningEffort?: string;
            supportedReasoningEfforts?: Array<{ reasoningEffort?: string; description?: string }>;
            serviceTiers?: Array<{ id?: string; name?: string; description?: string }>;
          }>;
        };
      };
      if (msg.id !== 2 || !Array.isArray(msg.result?.data)) continue;

      const models: PluginModelOption[] = [];
      const effortMap = new Map<string, PluginModelEffortOption>();
      const tierMap = new Map<string, PluginServiceTierOption>();

      for (const item of msg.result.data) {
        if (item.hidden) continue;
        const id = (item.id || item.model || "").trim();
        if (!id) continue;
        const supportedEfforts = Array.isArray(item.supportedReasoningEfforts)
          ? item.supportedReasoningEfforts
              .map((e) => (e?.reasoningEffort ? formatEffort(e.reasoningEffort, e.description) : null))
              .filter((e): e is PluginModelEffortOption => e !== null)
          : undefined;
        if (supportedEfforts) {
          for (const eff of supportedEfforts) {
            if (!effortMap.has(eff.value)) effortMap.set(eff.value, eff);
          }
        }
        if (Array.isArray(item.serviceTiers)) {
          for (const t of item.serviceTiers) {
            if (t?.id && !tierMap.has(t.id)) {
              tierMap.set(t.id, formatServiceTier(t.id, t.name, t.description));
            }
          }
        }
        const { name, shortName } = formatCodexModelName(id, item.displayName);
        models.push({
          id,
          name,
          shortName,
          ...(item.description ? { description: item.description } : {}),
          ...(item.isDefault ? { isDefault: true } : {}),
          ...(item.defaultReasoningEffort ? { defaultEffort: item.defaultReasoningEffort } : {}),
          supportedEfforts: supportedEfforts ?? [],
        });
      }

      if (models.length === 0) return null;
      const defaultEntry = models.find((m) => m.isDefault) ?? models[0];
      return {
        source,
        models,
        modelAliases: MODEL_ALIASES,
        defaultModel: defaultEntry.id,
        defaultEffort: defaultEntry.defaultEffort,
        effortOptions: effortMap.size > 0 ? [...effortMap.values()] : DEFAULT_EFFORTS,
        ...(tierMap.size > 0 ? { serviceTiers: [...tierMap.values()] } : {}),
        sourceMethod: "cli_live",
        updatedAt,
        cliAvailable: true,
      };
    } catch {
      // ignore unparseable stdout lines
    }
  }
  return null;
}
