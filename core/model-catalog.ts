import path from "node:path";
import type {
  PluginModelCatalog,
  PluginModelCatalogResponse,
  PluginModelOption,
} from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { safeCliToken } from "./mail-address";
import type { PluginHost } from "./plugin-host";

interface SourceCatalogRecord {
  catalog: PluginModelCatalog;
  customModels: PluginModelOption[];
  scannedModels: string[];
}

interface ModelCatalogFileData {
  version: 1;
  sources: Record<string, SourceCatalogRecord>;
}

export interface ModelCatalogStoreOptions {
  dataDir: string;
  host: PluginHost;
  allowLiveProbe?: boolean;
  ttlMs?: number;
}

function isSyntheticModelId(rawId: string, sourceId: string): boolean {
  const lower = rawId.trim().toLowerCase();
  if (!lower) return true;
  return lower === sourceId.toLowerCase() || /^model_placeholder_/i.test(lower) || /^<.*>$/.test(lower);
}

export function resolveAliasOrPrettyName(
  rawId: string,
  aliases?: Record<string, { name: string; shortName?: string }>,
): { name: string; shortName: string } {
  const clean = rawId.trim();
  const lower = clean.toLowerCase();
  const withoutDate = lower.replace(/-\d{8}$/, "");
  const alias = aliases?.[lower] ?? aliases?.[withoutDate];
  if (alias) {
    return { name: alias.name, shortName: alias.shortName || alias.name };
  }
  return { name: clean, shortName: clean };
}

function collectCoveredModelIds(models: PluginModelOption[]): Set<string> {
  const covered = new Set<string>();
  for (const m of models) {
    covered.add(m.id);
    if (Array.isArray(m.plannerOptions)) {
      for (const p of m.plannerOptions) {
        if (p.model) covered.add(p.model);
      }
    }
    if (Array.isArray(m.supportedEfforts)) {
      for (const e of m.supportedEfforts) {
        covered.add(`${m.id}-${e.value}`);
      }
    }
  }
  return covered;
}

function mergeCatalogExtras(
  record: SourceCatalogRecord,
  extraScanned?: string[],
): PluginModelCatalog {
  const base = record.catalog;
  const models = base.models.map((m) => ({ ...m }));
  const covered = collectCoveredModelIds(models);
  const customSet = new Set(record.customModels.map((m) => m.id));
  const fallbackEfforts = base.effortOptions;

  if (base.sourceMethod !== "cli_live") {
    const scannedList = extraScanned?.length
      ? Array.from(new Set([...record.scannedModels, ...extraScanned]))
      : record.scannedModels;

    for (const rawId of scannedList) {
      const id = rawId.trim();
      if (!id || covered.has(id) || customSet.has(id) || isSyntheticModelId(id, base.source)) continue;
      covered.add(id);
      const display = resolveAliasOrPrettyName(id, base.modelAliases);
      models.push({
        id,
        name: display.name,
        shortName: display.shortName,
        ...(fallbackEfforts?.length ? { supportedEfforts: fallbackEfforts } : {}),
      });
    }
  }

  for (const custom of record.customModels) {
    const idx = models.findIndex((m) => m.id === custom.id);
    if (idx >= 0) {
      models[idx] = { ...models[idx], isCustom: true };
      continue;
    }
    covered.add(custom.id);
    const display =
      custom.name === custom.id
        ? resolveAliasOrPrettyName(custom.id, base.modelAliases)
        : { name: custom.name, shortName: custom.shortName || custom.name };
    models.push({
      ...custom,
      name: display.name,
      shortName: display.shortName,
      isCustom: true,
      ...(custom.supportedEfforts?.length
        ? {}
        : fallbackEfforts?.length
          ? { supportedEfforts: fallbackEfforts }
          : {}),
    });
  }

  return {
    ...base,
    models,
  };
}

export class ModelCatalogStore {
  private readonly store: AtomicJsonStore<ModelCatalogFileData>;
  private readonly host: PluginHost;
  private readonly allowLiveProbe: boolean;
  private readonly ttlMs: number;
  private readonly inFlight = new Map<string, Promise<SourceCatalogRecord>>();

  constructor(options: ModelCatalogStoreOptions) {
    this.host = options.host;
    this.allowLiveProbe = options.allowLiveProbe ?? true;
    this.ttlMs = options.ttlMs ?? 10 * 60_000;
    this.store = new AtomicJsonStore<ModelCatalogFileData>({
      filePath: path.join(options.dataDir, "model-catalog.json"),
      createDefault: () => ({ version: 1, sources: {} }),
      parse(raw, defaults) {
        const obj = raw as ModelCatalogFileData;
        if (obj?.version !== 1 || !obj.sources || typeof obj.sources !== "object") {
          return defaults;
        }
        return obj;
      },
    });
  }

  private assertSupported(sourceId: string) {
    if (!this.host.isEnabled(sourceId)) {
      throw new Error(`数据源未启用或未知：${sourceId}`);
    }
    const caps = this.host.capabilities(sourceId);
    if (!caps.supportsModelSelection) {
      throw new Error("当前助手暂不支持模型选择");
    }
  }

  private probeAndSave(sourceId: string, scannedModels?: string[]): Promise<SourceCatalogRecord> {
    const existingPromise = this.inFlight.get(sourceId);
    if (existingPromise) return existingPromise;

    const run = (async () => {
      const discovered = await this.host.invoke<PluginModelCatalog>(sourceId, "discoverModels");
      const cleanScanned = (scannedModels ?? []).filter((s) => typeof s === "string" && s.trim());
      let savedRecord!: SourceCatalogRecord;
      await this.store.update((data) => {
        const prev = data.sources[sourceId];
        const mergedScanned =
          discovered.sourceMethod === "cli_live"
            ? []
            : cleanScanned.length
              ? Array.from(new Set([...cleanScanned, ...(prev?.scannedModels ?? [])])).slice(0, 24)
              : (prev?.scannedModels ?? []);
        savedRecord = {
          catalog: discovered,
          customModels: prev?.customModels ?? [],
          scannedModels: mergedScanned,
        };
        return {
          ...data,
          sources: {
            ...data.sources,
            [sourceId]: savedRecord,
          },
        };
      });
      return savedRecord;
    })();

    const tracked = run.finally(() => {
      this.inFlight.delete(sourceId);
    });
    this.inFlight.set(sourceId, tracked);
    return tracked;
  }

  async getCatalog(
    sourceId: string,
    opts?: { refresh?: boolean; scannedModels?: string[] },
  ): Promise<PluginModelCatalogResponse> {
    this.assertSupported(sourceId);
    const snapshot = this.store.readSync().data;
    const existing = snapshot.sources[sourceId];

    if (
      opts?.refresh ||
      !existing?.catalog ||
      (!existing.catalog.modelAliases && this.allowLiveProbe)
    ) {
      const record = await this.probeAndSave(sourceId, opts?.scannedModels);
      return {
        catalog: mergeCatalogExtras(record, opts?.scannedModels),
        refreshing: false,
      };
    }

    const updatedMs = Date.parse(existing.catalog.updatedAt);
    const stale = !Number.isFinite(updatedMs) || Date.now() - updatedMs >= this.ttlMs;
    if (stale && this.allowLiveProbe) {
      void this.probeAndSave(sourceId, opts?.scannedModels).catch(() => undefined);
      return {
        catalog: mergeCatalogExtras(existing, opts?.scannedModels),
        refreshing: true,
      };
    }

    return {
      catalog: mergeCatalogExtras(existing, opts?.scannedModels),
      refreshing: this.inFlight.has(sourceId),
    };
  }

  async addCustomModel(sourceId: string, rawModelId: unknown): Promise<PluginModelCatalogResponse> {
    this.assertSupported(sourceId);
    const cleanId = safeCliToken(rawModelId, "模型名称");
    if (!cleanId) {
      throw new Error("请输入有效的模型名称");
    }

    const existing = this.store.readSync().data.sources[sourceId];
    if (!existing?.catalog) {
      await this.probeAndSave(sourceId);
    }

    let updatedRecord!: SourceCatalogRecord;
    await this.store.update((data) => {
      const prev = data.sources[sourceId];
      if (!prev) {
        throw new Error("模型目录尚未初始化");
      }
      const display = resolveAliasOrPrettyName(cleanId, prev.catalog.modelAliases);
      const nextCustom: PluginModelOption[] = [
        ...prev.customModels.filter((m) => m.id !== cleanId),
        { id: cleanId, name: display.name, shortName: display.shortName, isCustom: true },
      ];
      updatedRecord = {
        ...prev,
        customModels: nextCustom,
      };
      return {
        ...data,
        sources: {
          ...data.sources,
          [sourceId]: updatedRecord,
        },
      };
    });

    return {
      catalog: mergeCatalogExtras(updatedRecord),
      refreshing: this.inFlight.has(sourceId),
    };
  }
}
