import type {
  ConversationDetail,
  PluginModelCatalog,
  PluginModelOption,
  PluginModelPlannerOption,
} from "./types";

export interface SavedModelSelection {
  modelId: string;
  planner: string;
  effort: string;
  serviceTier: string;
  updatedAt: number;
}

const STANDARD_EFFORT_LABELS: Readonly<Record<string, string>> = {
  none: "不思考",
  minimal: "极简",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "极致",
  ultra: "究极",
};

const STANDARD_TIER_LABELS: Readonly<Record<string, string>> = {
  priority: "极速",
  fast: "极速",
  flex: "轻量",
  lite: "轻量",
  standard: "标准",
};

const COMPOUND_EFFORT_SUFFIX_RE = /^(.+)-(low|medium|high|xhigh)$/i;

function appendContextTag(label: string, has1m: boolean): string {
  if (!has1m || /\(\s*1m\s*\)/i.test(label)) return label;
  return `${label} (1M)`;
}

function isRawIdentityLabel(label: string | undefined, rawId: string): boolean {
  const cleanLabel = label?.trim().toLowerCase() ?? "";
  if (!cleanLabel) return true;
  const cleanId = rawId.trim().toLowerCase();
  const strippedId = cleanId.replace(/^models\//i, "").replace(/\[1m\]/gi, "").replace(/-\d{8}$/, "").trim();
  return cleanLabel === cleanId || cleanLabel === strippedId;
}

export function isSyntheticModelValue(rawModel: string, sourceId?: string): boolean {
  const lower = rawModel.trim().toLowerCase();
  if (!lower) return true;
  if (sourceId && lower === sourceId.trim().toLowerCase()) return true;
  return /^model_placeholder_/i.test(lower) || /^<.*>$/.test(lower);
}

function prettyFallbackModelName(rawId: string): string {
  let cleaned = rawId.trim().replace(/^models\//i, "");
  if (!cleaned) return "";
  const has1m = /\[1m\]/i.test(cleaned);
  cleaned = cleaned.replace(/\[1m\]/gi, "").trim();
  const hasThinking = /-thinking$/i.test(cleaned);
  cleaned = cleaned.replace(/-thinking$/i, "").trim();
  cleaned = cleaned.replace(/-\d{8}$/, "").trim();

  const parts = cleaned.split("-").filter(Boolean);
  const pretty: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i];
    const next = parts[i + 1];
    if (/^\d+$/.test(cur) && next && /^\d+$/.test(next)) {
      pretty.push(`${cur}.${next}`);
      i += 1;
    } else if (/^gpt$/i.test(cur)) {
      pretty.push("GPT");
    } else if (/^ai$/i.test(cur)) {
      pretty.push("AI");
    } else {
      pretty.push(cur.charAt(0).toUpperCase() + cur.slice(1));
    }
  }
  let label = pretty.join(" ") || rawId.trim();
  if (has1m) label = `${label} (1M)`;
  if (hasThinking) label = `${label} (Thinking)`;
  return label;
}

export function formatEffortDisplayName(
  rawEffort: string,
  catalog: PluginModelCatalog | null,
  modelOption?: PluginModelOption,
): string {
  const clean = rawEffort.trim();
  if (!clean) return "";
  const key = clean.toLowerCase();
  const list = modelOption?.supportedEfforts ?? catalog?.effortOptions ?? [];
  const matched = list.find((item) => item.value.toLowerCase() === key);
  if (matched?.label) return matched.label;
  return STANDARD_EFFORT_LABELS[key] ?? clean;
}

export function formatServiceTierDisplayName(
  rawTier: string,
  catalog: PluginModelCatalog | null,
): string {
  const clean = rawTier.trim();
  if (!clean) return "";
  const key = clean.toLowerCase();
  const matched = catalog?.serviceTiers?.find((item) => item.value.toLowerCase() === key);
  if (matched?.label) return matched.label;
  return STANDARD_TIER_LABELS[key] ?? clean;
}

function resolveFriendlyModelInternal(
  rawId: string,
  catalog: PluginModelCatalog | null,
): {
  name: string;
  shortName: string;
  extractedEffort: string;
  modelOption?: PluginModelOption;
} {
  const clean = rawId.trim();
  if (!clean) return { name: "", shortName: "", extractedEffort: "" };
  const has1m = /\[1m\]/i.test(clean);
  const lower = clean.toLowerCase();
  const strippedLower = lower.replace(/^models\//i, "");
  const withoutTags = strippedLower.replace(/\[1m\]/gi, "").replace(/-\d{8}$/, "").trim();

  if (catalog) {
    const exact = catalog.models.find(
      (m) => m.id.toLowerCase() === lower || m.id.toLowerCase() === withoutTags,
    );
    if (exact && !isRawIdentityLabel(exact.name, exact.id)) {
      return {
        name: appendContextTag(exact.name, has1m),
        shortName: appendContextTag(exact.shortName || exact.name, has1m),
        extractedEffort: "",
        modelOption: exact,
      };
    }

    for (const m of catalog.models) {
      const planner = m.plannerOptions?.find(
        (p) => p.model.toLowerCase() === lower || p.value.toLowerCase() === lower,
      );
      if (planner) {
        return {
          name: `${m.name} (${planner.label})`,
          shortName: `${m.shortName || m.name} (${planner.label})`,
          extractedEffort: "",
          modelOption: m,
        };
      }
    }

    const alias =
      catalog.modelAliases?.[lower] ??
      catalog.modelAliases?.[strippedLower] ??
      catalog.modelAliases?.[withoutTags];
    if (alias) {
      return {
        name: appendContextTag(alias.name, has1m),
        shortName: appendContextTag(alias.shortName || alias.name, has1m),
        extractedEffort: "",
        ...(exact ? { modelOption: exact } : {}),
      };
    }

    for (const opt of catalog.models) {
      const efforts = opt.supportedEfforts ?? [];
      const matchedSuffix = efforts.find(
        (e) => `${opt.id}-${e.value}`.toLowerCase() === withoutTags,
      );
      if (matchedSuffix) {
        const displayName = !isRawIdentityLabel(opt.name, opt.id)
          ? opt.name
          : prettyFallbackModelName(opt.id);
        const displayShort = !isRawIdentityLabel(opt.shortName || opt.name, opt.id)
          ? (opt.shortName || opt.name)
          : displayName;
        return {
          name: appendContextTag(displayName, has1m),
          shortName: appendContextTag(displayShort, has1m),
          extractedEffort: matchedSuffix.value.toLowerCase(),
          modelOption: opt,
        };
      }
    }
  }

  const combinedMatch = withoutTags.match(COMPOUND_EFFORT_SUFFIX_RE);
  if (combinedMatch) {
    const baseKey = combinedMatch[1].toLowerCase();
    const effortKey = combinedMatch[2].toLowerCase();
    if (catalog) {
      const baseOpt = catalog.models.find((m) => m.id.toLowerCase() === baseKey);
      if (baseOpt && !isRawIdentityLabel(baseOpt.name, baseOpt.id)) {
        return {
          name: appendContextTag(baseOpt.name, has1m),
          shortName: appendContextTag(baseOpt.shortName || baseOpt.name, has1m),
          extractedEffort: effortKey,
          modelOption: baseOpt,
        };
      }
      const baseAlias = catalog.modelAliases?.[baseKey];
      if (baseAlias) {
        return {
          name: appendContextTag(baseAlias.name, has1m),
          shortName: appendContextTag(baseAlias.shortName || baseAlias.name, has1m),
          extractedEffort: effortKey,
          ...(baseOpt ? { modelOption: baseOpt } : {}),
        };
      }
    }
    const basePretty = appendContextTag(prettyFallbackModelName(combinedMatch[1]), has1m);
    return { name: basePretty, shortName: basePretty, extractedEffort: effortKey };
  }

  const fallbackPretty = prettyFallbackModelName(clean);
  return { name: fallbackPretty, shortName: fallbackPretty, extractedEffort: "" };
}

export function formatModelDisplayName(
  rawId: string,
  catalog: PluginModelCatalog | null,
): { name: string; shortName: string } {
  const resolved = resolveFriendlyModelInternal(rawId, catalog);
  return { name: resolved.name, shortName: resolved.shortName };
}

export function resolveModelDisplayBadges(params: {
  rawModel?: string;
  rawEffort?: string;
  rawServiceTier?: string;
  sourceId?: string;
  catalog: PluginModelCatalog | null;
  showRaw: boolean;
}): { modelLabel: string; effortLabel: string; tierLabel: string } {
  const cleanModel = params.rawModel?.trim() ?? "";
  const cleanEffort = params.rawEffort?.trim() ?? "";
  const cleanTier = params.rawServiceTier?.trim() ?? "";
  const validModel =
    cleanModel && !isSyntheticModelValue(cleanModel, params.sourceId) ? cleanModel : "";

  if (params.showRaw) {
    const hasEmbeddedEffort =
      Boolean(cleanEffort) &&
      validModel.toLowerCase().endsWith(`-${cleanEffort.toLowerCase()}`);
    return {
      modelLabel: validModel,
      effortLabel: hasEmbeddedEffort ? "" : cleanEffort,
      tierLabel: cleanTier,
    };
  }

  const resolvedModel = validModel
    ? resolveFriendlyModelInternal(validModel, params.catalog)
    : null;
  // 复合模型 ID 内嵌强度（如 gemini-4-neon-xhigh）与推断/启动保持同一优先级
  const effectiveEffort = resolvedModel?.extractedEffort || cleanEffort || "";

  return {
    modelLabel: resolvedModel?.shortName ?? "",
    effortLabel: effectiveEffort
      ? formatEffortDisplayName(effectiveEffort, params.catalog, resolvedModel?.modelOption)
      : "",
    tierLabel: cleanTier ? formatServiceTierDisplayName(cleanTier, params.catalog) : "",
  };
}

export function findActiveModelOption(
  catalog: PluginModelCatalog | null,
  selectedModelId: string,
): PluginModelOption | undefined {
  if (!catalog || catalog.models.length === 0) return undefined;
  if (selectedModelId) {
    const lower = selectedModelId.trim().toLowerCase();
    const exact = catalog.models.find((m) => m.id.toLowerCase() === lower);
    if (exact) return exact;
    const byPlanner = catalog.models.find((m) =>
      m.plannerOptions?.some(
        (p) => p.model.toLowerCase() === lower || p.value.toLowerCase() === lower,
      ),
    );
    if (byPlanner) return byPlanner;
  }
  return (
    catalog.models.find((m) => m.id === catalog.defaultModel) ??
    catalog.models.find((m) => m.isDefault) ??
    catalog.models[0]
  );
}

export function resolvePlannerOption(
  model: PluginModelOption | undefined,
  selectedPlanner: string,
): PluginModelPlannerOption | undefined {
  const list = model?.plannerOptions;
  if (!list || list.length === 0) return undefined;
  if (selectedPlanner) {
    const lower = selectedPlanner.trim().toLowerCase();
    const found = list.find(
      (p) => p.value.toLowerCase() === lower || p.model.toLowerCase() === lower,
    );
    if (found) return found;
  }
  return list[0];
}

function resolveAllowedEffortsForOption(
  catalog: PluginModelCatalog | null,
  option: PluginModelOption | undefined,
): Array<{ value: string; label: string }> {
  if (option) {
    if (Array.isArray(option.supportedEfforts)) return option.supportedEfforts;
    // 实时 CLI 目录中某模型未声明 supportedEfforts 时，不向其强行继承目录通用强度
    if (catalog?.sourceMethod === "cli_live") return [];
  }
  return catalog?.effortOptions ?? [];
}

export function resolveDefaultSelectionForCatalog(
  catalog: PluginModelCatalog | null,
): Omit<SavedModelSelection, "updatedAt"> {
  if (!catalog) {
    return { modelId: "", planner: "", effort: "", serviceTier: "" };
  }
  const defaultOpt = findActiveModelOption(catalog, "");
  const planners = defaultOpt?.plannerOptions ?? [];
  if (planners.length > 0) {
    return {
      modelId: defaultOpt?.id ?? "",
      planner: planners[0].value,
      effort: "",
      serviceTier: "",
    };
  }
  const allowedEfforts = resolveAllowedEffortsForOption(catalog, defaultOpt);
  const defaultEffort =
    (defaultOpt?.defaultEffort && allowedEfforts.some((e) => e.value === defaultOpt.defaultEffort)
      ? defaultOpt.defaultEffort
      : undefined) ??
    (catalog.defaultEffort && allowedEfforts.some((e) => e.value === catalog.defaultEffort)
      ? catalog.defaultEffort
      : undefined) ??
    allowedEfforts[0]?.value ??
    "";
  return {
    modelId: defaultOpt?.id ?? "",
    planner: "",
    effort: defaultEffort,
    serviceTier: "",
  };
}

export function inferSelectionFromConversation(
  detail: ConversationDetail | null,
  catalog: PluginModelCatalog | null,
  recentMail?: { targetModel?: string; targetEffort?: string; targetServiceTier?: string },
): Omit<SavedModelSelection, "updatedAt"> {
  const emptySelection: Omit<SavedModelSelection, "updatedAt"> = {
    modelId: "",
    planner: "",
    effort: "",
    serviceTier: "",
  };
  if (!detail) return emptySelection;

  let lastModelMsgModel = "";
  let lastModelMsgEffort = "";
  for (let i = detail.messages.length - 1; i >= 0; i -= 1) {
    const msg = detail.messages[i];
    if (msg.role === "model" && !isSyntheticModelValue(msg.model ?? "", detail.source)) {
      lastModelMsgModel = msg.model!.trim();
      lastModelMsgEffort = msg.reasoningEffort?.trim() ?? "";
      break;
    }
  }

  const rawModelCandidates = [
    recentMail?.targetModel?.trim() ?? "",
    detail.model?.trim() ?? "",
    lastModelMsgModel,
  ];
  const rawModel = rawModelCandidates.find((m) => !isSyntheticModelValue(m, detail.source)) ?? "";
  const rawEffort = (
    recentMail?.targetEffort?.trim() ||
    detail.reasoningEffort?.trim() ||
    lastModelMsgEffort ||
    ""
  ).toLowerCase();
  const rawTier = recentMail?.targetServiceTier?.trim() || detail.serviceTier?.trim() || "";
  const validTier = catalog?.serviceTiers?.some((t) => t.value === rawTier) ? rawTier : "";

  // 已有对话缺少可靠历史模型事实时保持空选择，不拿目录默认模型伪造历史事实
  if (!rawModel) {
    return { ...emptySelection, serviceTier: validTier };
  }

  const rawLower = rawModel.toLowerCase();
  if (catalog) {
    for (const opt of catalog.models) {
      const matchedPlanner = opt.plannerOptions?.find(
        (p) => p.model.toLowerCase() === rawLower || p.value.toLowerCase() === rawLower,
      );
      if (matchedPlanner) {
        return {
          modelId: opt.id,
          planner: matchedPlanner.value,
          effort: "",
          serviceTier: validTier,
        };
      }
    }

    const exactOpt = catalog.models.find((m) => m.id.toLowerCase() === rawLower);
    if (exactOpt) {
      if (exactOpt.plannerOptions?.length) {
        return {
          modelId: exactOpt.id,
          planner: exactOpt.plannerOptions[0].value,
          effort: "",
          serviceTier: validTier,
        };
      }
      const allowed = resolveAllowedEffortsForOption(catalog, exactOpt);
      const matchedEffort =
        (rawEffort && allowed.find((e) => e.value === rawEffort)?.value) ??
        (exactOpt.defaultEffort && allowed.find((e) => e.value === exactOpt.defaultEffort)?.value) ??
        (catalog.defaultEffort && allowed.find((e) => e.value === catalog.defaultEffort)?.value) ??
        allowed[0]?.value ??
        "";
      return {
        modelId: exactOpt.id,
        planner: "",
        effort: matchedEffort,
        serviceTier: validTier,
      };
    }

    for (const opt of catalog.models) {
      const efforts = resolveAllowedEffortsForOption(catalog, opt);
      const matchedSuffix = efforts.find(
        (e) => `${opt.id}-${e.value}`.toLowerCase() === rawLower,
      );
      if (matchedSuffix) {
        return {
          modelId: opt.id,
          planner: "",
          effort: matchedSuffix.value,
          serviceTier: validTier,
        };
      }
    }
  }

  // 未知模型保留原始 ID，未经目录确认不擅自拆分后缀或补写默认强度
  const genericEfforts = catalog?.effortOptions ?? [];
  const explicitEffort =
    rawEffort && (genericEfforts.length === 0 || genericEfforts.some((e) => e.value === rawEffort))
      ? rawEffort
      : "";

  return {
    modelId: rawModel,
    planner: "",
    effort: explicitEffort,
    serviceTier: validTier,
  };
}

export function resolveLaunchModelParams(params: {
  catalog: PluginModelCatalog | null;
  selectedModelId: string;
  selectedPlanner: string;
  selectedEffort: string;
  selectedServiceTier: string;
  allowCatalogDefault?: boolean;
}): { targetModel?: string; targetEffort?: string; targetServiceTier?: string } {
  const {
    catalog,
    selectedModelId,
    selectedPlanner,
    selectedEffort,
    selectedServiceTier,
    allowCatalogDefault = true,
  } = params;
  const trimmedModelId = selectedModelId.trim();
  const targetServiceTier = selectedServiceTier.trim() || undefined;

  if (!trimmedModelId && !allowCatalogDefault) {
    return {
      ...(targetServiceTier ? { targetServiceTier } : {}),
    };
  }

  const defaultOpt = allowCatalogDefault ? findActiveModelOption(catalog, "") : undefined;
  const effectiveModelId = trimmedModelId || defaultOpt?.id || "";
  const exactInCatalog =
    effectiveModelId && catalog
      ? catalog.models.find((m) => m.id.toLowerCase() === effectiveModelId.toLowerCase())
      : undefined;
  const activeOption = exactInCatalog ?? (allowCatalogDefault ? findActiveModelOption(catalog, effectiveModelId) : undefined);
  const planners = exactInCatalog?.plannerOptions ?? (trimmedModelId ? undefined : activeOption?.plannerOptions);

  let targetModel: string | undefined;
  let targetEffort: string | undefined;
  if (planners && planners.length > 0) {
    const pickedPlanner = resolvePlannerOption(exactInCatalog ?? activeOption, selectedPlanner);
    targetModel = pickedPlanner?.model;
    targetEffort = undefined;
  } else {
    targetModel = effectiveModelId || undefined;
    if (exactInCatalog) {
      const allowedEfforts = resolveAllowedEffortsForOption(catalog, exactInCatalog);
      if (allowedEfforts.length > 0) {
        const candidateEffort =
          selectedEffort.trim() ||
          exactInCatalog.defaultEffort ||
          catalog?.defaultEffort ||
          allowedEfforts[0]?.value ||
          "";
        targetEffort = allowedEfforts.some((e) => e.value === candidateEffort)
          ? candidateEffort
          : (exactInCatalog.defaultEffort || catalog?.defaultEffort || allowedEfforts[0]?.value);
      }
    } else if (selectedEffort.trim()) {
      const allowedEfforts = catalog?.effortOptions ?? [];
      targetEffort =
        allowedEfforts.length === 0 || allowedEfforts.some((e) => e.value === selectedEffort.trim())
          ? selectedEffort.trim()
          : undefined;
    }
  }

  return {
    ...(targetModel ? { targetModel } : {}),
    ...(targetEffort ? { targetEffort } : {}),
    ...(targetServiceTier ? { targetServiceTier } : {}),
  };
}
