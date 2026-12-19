import { reactive, ref } from "vue";
import {
  findActiveModelOption,
  formatEffortDisplayName,
  formatModelDisplayName,
  formatServiceTierDisplayName,
  inferSelectionFromConversation,
  resolveDefaultSelectionForCatalog,
  resolveLaunchModelParams,
  resolveModelDisplayBadges,
  resolvePlannerOption,
  type SavedModelSelection,
} from "../../shared/model-selection";
import type { PluginModelCatalog, SourceId } from "../../shared/types";
import { addCustomSourceModel, fetchSourceModels } from "../lib/api";

export {
  findActiveModelOption,
  formatEffortDisplayName,
  formatModelDisplayName,
  formatServiceTierDisplayName,
  inferSelectionFromConversation,
  resolveDefaultSelectionForCatalog,
  resolveLaunchModelParams,
  resolveModelDisplayBadges,
  resolvePlannerOption,
  type SavedModelSelection,
};

const RAW_PREF_KEY = "chat-roamer.show-raw-model-names";
const CREATE_PREF_KEY = "chat-roamer.create-model-prefs";
const CONV_PREF_KEY = "chat-roamer.conv-model-prefs";
const MAX_CONV_PREFS = 200;

interface SourceCatalogEntry {
  loading: boolean;
  refreshing: boolean;
  error: string;
  catalog: PluginModelCatalog | null;
}

function readStoredRawPref(): boolean {
  try {
    if (typeof localStorage === "undefined") return false;
    return localStorage.getItem(RAW_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

function readSelectionMap(storageKey: string): Record<string, SavedModelSelection> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, SavedModelSelection>;
  } catch {
    return {};
  }
}

function writeSelectionMap(storageKey: string, map: Record<string, SavedModelSelection>): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(storageKey, JSON.stringify(map));
  } catch {
    // ignore storage quota
  }
}

function normalizeSavedSelection(raw: unknown): SavedModelSelection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const modelId = typeof obj.modelId === "string" ? obj.modelId.trim() : "";
  const planner = typeof obj.planner === "string" ? obj.planner.trim() : "";
  const effort = typeof obj.effort === "string" ? obj.effort.trim() : "";
  const serviceTier = typeof obj.serviceTier === "string" ? obj.serviceTier.trim() : "";
  if (!modelId && !planner && !effort && !serviceTier) return null;
  return {
    modelId,
    planner,
    effort,
    serviceTier,
    updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : Date.now(),
  };
}

export function getCreateModelPref(sourceId: string): SavedModelSelection | null {
  if (!sourceId) return null;
  return normalizeSavedSelection(readSelectionMap(CREATE_PREF_KEY)[sourceId]);
}

export function saveCreateModelPref(
  sourceId: string,
  selection: Omit<SavedModelSelection, "updatedAt">,
): void {
  if (!sourceId) return;
  const clean = normalizeSavedSelection({ ...selection, updatedAt: Date.now() });
  if (!clean) return;
  const map = readSelectionMap(CREATE_PREF_KEY);
  map[sourceId] = clean;
  writeSelectionMap(CREATE_PREF_KEY, map);
}

function convPrefKey(sourceId: string, conversationId: string): string {
  return `${sourceId}:${conversationId.trim().toLowerCase()}`;
}

export function getConversationModelPref(
  sourceId: string,
  conversationId: string,
): SavedModelSelection | null {
  if (!sourceId || !conversationId) return null;
  const map = readSelectionMap(CONV_PREF_KEY);
  return normalizeSavedSelection(map[convPrefKey(sourceId, conversationId)]);
}

export function saveConversationModelPref(
  sourceId: string,
  conversationId: string,
  selection: Omit<SavedModelSelection, "updatedAt">,
): void {
  if (!sourceId || !conversationId) return;
  const clean = normalizeSavedSelection({ ...selection, updatedAt: Date.now() });
  if (!clean) return;
  const map = readSelectionMap(CONV_PREF_KEY);
  map[convPrefKey(sourceId, conversationId)] = clean;
  const entries = Object.entries(map);
  if (entries.length > MAX_CONV_PREFS) {
    entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
    writeSelectionMap(CONV_PREF_KEY, Object.fromEntries(entries.slice(0, MAX_CONV_PREFS)));
    return;
  }
  writeSelectionMap(CONV_PREF_KEY, map);
}

const showRawParams = ref<boolean>(readStoredRawPref());
const catalogBySource = reactive<Record<string, SourceCatalogEntry>>({});
const followUpTimers = new Map<string, ReturnType<typeof setTimeout>>();

function entryFor(sourceId: SourceId): SourceCatalogEntry {
  if (!catalogBySource[sourceId]) {
    catalogBySource[sourceId] = {
      loading: false,
      refreshing: false,
      error: "",
      catalog: null,
    };
  }
  return catalogBySource[sourceId];
}

export function setShowRawParams(next: boolean): void {
  showRawParams.value = next;
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(RAW_PREF_KEY, next ? "1" : "0");
    }
  } catch {
    // ignore storage quota
  }
}

export async function ensureSourceCatalog(
  sourceId: SourceId,
  options?: { refresh?: boolean },
): Promise<PluginModelCatalog | null> {
  if (!sourceId) return null;
  const entry = entryFor(sourceId);
  if (entry.catalog && !options?.refresh && !entry.refreshing) {
    return entry.catalog;
  }
  if (entry.loading && !options?.refresh) return entry.catalog;

  entry.loading = true;
  entry.error = "";
  try {
    const res = await fetchSourceModels(sourceId, { refresh: options?.refresh });
    entry.catalog = res.catalog;
    entry.refreshing = Boolean(res.refreshing);
    if (res.refreshing) {
      const prev = followUpTimers.get(sourceId);
      if (prev) clearTimeout(prev);
      const timer = setTimeout(() => {
        followUpTimers.delete(sourceId);
        void ensureSourceCatalog(sourceId, { refresh: false });
      }, 1500);
      followUpTimers.set(sourceId, timer);
    }
    return entry.catalog;
  } catch (err) {
    entry.error = err instanceof Error ? err.message : String(err);
    return entry.catalog;
  } finally {
    entry.loading = false;
  }
}

export async function saveCustomSourceModel(
  sourceId: SourceId,
  modelId: string,
): Promise<PluginModelCatalog | null> {
  const entry = entryFor(sourceId);
  entry.error = "";
  const res = await addCustomSourceModel(sourceId, modelId);
  entry.catalog = res.catalog;
  entry.refreshing = Boolean(res.refreshing);
  return entry.catalog;
}

export function useModelCatalog() {
  return {
    showRawParams,
    setShowRawParams,
    catalogBySource,
    ensureSourceCatalog,
    saveCustomSourceModel,
    entryFor,
  };
}
