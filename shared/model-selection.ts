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

export function isSyntheticModelValue(rawModel: string, sourceId?: string): boolean {
  const lower = rawModel.trim().toLowerCase();
  if (!lower) return true;
  if (sourceId && lower === sourceId.trim().toLowerCase()) return true;
  return /^model_placeholder_/i.test(lower) || /^<.*>$/.test(lower);
}

export function formatModelDisplayName(
  rawId: string,
  catalog: PluginModelCatalog | null,
): { name: string; shortName: string } {
  const clean = rawId.trim();
  if (!clean) return { name: "", shortName: "" };
  const lower = clean.toLowerCase();

  if (catalog) {
    const exact = catalog.models.find((m) => m.id.toLowerCase() === lower);
    if (exact) return { name: exact.name, shortName: exact.shortName || exact.name };

    for (const m of catalog.models) {
      const planner = m.plannerOptions?.find(
        (p) => p.model.toLowerCase() === lower || p.value.toLowerCase() === lower,
      );
      if (planner) {
        return { name: `${m.name} (${planner.label})`, shortName: m.shortName || m.name };
      }
    }

    const withoutDate = lower.replace(/-\d{8}$/, "");
    const alias = catalog.modelAliases?.[lower] ?? catalog.modelAliases?.[withoutDate];
    if (alias) return { name: alias.name, shortName: alias.shortName || alias.name };
  }

  return { name: clean, shortName: clean };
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
  const allowedEfforts = defaultOpt?.supportedEfforts ?? catalog.effortOptions ?? [];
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
  const fallback = resolveDefaultSelectionForCatalog(catalog);
  if (!detail) return fallback;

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

  if (!rawModel) {
    return { ...fallback, serviceTier: validTier };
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
      const allowed = exactOpt.supportedEfforts ?? catalog.effortOptions ?? [];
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
      const efforts = opt.supportedEfforts ?? catalog.effortOptions ?? [];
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

  const genericEfforts = catalog?.effortOptions ?? [];
  const matchedGenericEffort =
    (rawEffort && (genericEfforts.length === 0 || genericEfforts.some((e) => e.value === rawEffort))
      ? rawEffort
      : undefined) ??
    catalog?.defaultEffort ??
    genericEfforts[0]?.value ??
    "";

  return {
    modelId: rawModel,
    planner: "",
    effort: matchedGenericEffort,
    serviceTier: validTier,
  };
}

export function resolveLaunchModelParams(params: {
  catalog: PluginModelCatalog | null;
  selectedModelId: string;
  selectedPlanner: string;
  selectedEffort: string;
  selectedServiceTier: string;
}): { targetModel?: string; targetEffort?: string; targetServiceTier?: string } {
  const { catalog, selectedModelId, selectedPlanner, selectedEffort, selectedServiceTier } = params;
  const defaultOpt = findActiveModelOption(catalog, "");
  const effectiveModelId = selectedModelId.trim() || defaultOpt?.id || "";
  const exactInCatalog =
    effectiveModelId && catalog
      ? catalog.models.find((m) => m.id.toLowerCase() === effectiveModelId.toLowerCase())
      : undefined;
  const activeOption = exactInCatalog ?? findActiveModelOption(catalog, effectiveModelId);
  const planners = exactInCatalog?.plannerOptions ?? (selectedModelId ? undefined : activeOption?.plannerOptions);

  let targetModel: string | undefined;
  let targetEffort: string | undefined;
  if (planners && planners.length > 0) {
    const pickedPlanner = resolvePlannerOption(exactInCatalog ?? activeOption, selectedPlanner);
    targetModel = pickedPlanner?.model;
    targetEffort = undefined;
  } else {
    targetModel = effectiveModelId || undefined;
    const allowedEfforts = exactInCatalog?.supportedEfforts ?? catalog?.effortOptions ?? [];
    const candidateEffort =
      selectedEffort.trim() ||
      exactInCatalog?.defaultEffort ||
      catalog?.defaultEffort ||
      allowedEfforts[0]?.value ||
      "";
    if (allowedEfforts.length > 0) {
      targetEffort = allowedEfforts.some((e) => e.value === candidateEffort)
        ? candidateEffort
        : (exactInCatalog?.defaultEffort || catalog?.defaultEffort || allowedEfforts[0]?.value);
    } else {
      targetEffort = candidateEffort || undefined;
    }
  }

  const targetServiceTier = selectedServiceTier.trim() || undefined;

  return {
    ...(targetModel ? { targetModel } : {}),
    ...(targetEffort ? { targetEffort } : {}),
    ...(targetServiceTier ? { targetServiceTier } : {}),
  };
}
