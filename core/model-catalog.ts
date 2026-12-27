import path from "node:path";
import type { PluginModelCatalog, PluginModelCatalogResponse, PluginModelOption } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { safeModelId } from "./mail-address";
import type { PluginHost } from "./plugin-host";

// 可选的目录外 ID 查询仍走 discoverModels，批量查名不运行 CLI。
type Catalog = PluginModelCatalog & { resolvesModelIds?: boolean };
interface SourceCatalogRecord {
  catalog: Catalog;
  pluginVersion?: string;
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

const hasText = (v: unknown): v is string => typeof v === "string" && !!v.trim();
function validOptions(list?: { value: string; label: string }[]) {
  return list === undefined || (Array.isArray(list) && list.every(o => hasText(o?.value) && hasText(o.label)));
}
function validModel(m: PluginModelOption) {
  return hasText(m?.id) && hasText(m.name) && (m.shortName === undefined || hasText(m.shortName)) &&
    validOptions(m.supportedEfforts) &&
    validOptions(m.plannerOptions) && (m.plannerOptions ?? []).every(p => hasText(p.model));
}
function validCatalog(source: string, c: Catalog) {
  return c?.source === source && Array.isArray(c.models) && c.models.every(validModel) &&
    ["cli_live", "builtin", "cache", "scanned"].includes(c.sourceMethod) &&
    hasText(c.updatedAt) && Number.isFinite(Date.parse(c.updatedAt)) &&
    validOptions(c.effortOptions) && validOptions(c.serviceTiers) &&
    (c.modelAliases === undefined || (c.modelAliases !== null && typeof c.modelAliases === "object" &&
      !Array.isArray(c.modelAliases) && Object.values(c.modelAliases).every(a =>
        hasText(a?.name) && (a.shortName === undefined || hasText(a.shortName)))));
}

export function resolveAliasOrPrettyName(rawId: string, aliases?: PluginModelCatalog["modelAliases"]) {
  const clean = rawId.trim();
  const key = clean.toLowerCase();
  const exact = aliases && Object.hasOwn(aliases, key) ? key : key.replace(/-\d{8}$/, "");
  const alias = aliases && Object.hasOwn(aliases, exact) ? aliases[exact] : undefined;
  if (alias?.name && alias.name !== clean) return { name: alias.name, shortName: alias.shortName || alias.name };
  const name = clean.replace(/[-_]+/g, " ").replace(/\b[a-z]/g, c => c.toUpperCase());
  return { name: name === clean ? `模型 ${name}` : name, shortName: name };
}

function mergeEfforts(a: PluginModelOption, b: PluginModelOption) {
  const efforts = new Map(a.supportedEfforts?.map(e => [e.value, e]));
  for (const e of b.supportedEfforts ?? []) efforts.set(e.value, e);
  return [...efforts.values()];
}

function scannedIds(source: string, ids: string[]) {
  return [...new Set(ids.filter(hasText).map(id => id.trim()).filter(id =>
    id.toLowerCase() !== source.toLowerCase() && !/^(?:model_placeholder_|<.*>$)/i.test(id),
  ))].slice(0, 24);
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
        if (obj?.version !== 1 || !obj.sources || typeof obj.sources !== "object") return defaults;
        for (const [source, record] of Object.entries(obj.sources)) {
          if (!validCatalog(source, record?.catalog) || !Array.isArray(record.customModels) ||
              !record.customModels.every(validModel) || !Array.isArray(record.scannedModels)) delete obj.sources[source];
        }
        return obj;
      },
    });
  }

  private assertSupported(sourceId: string) {
    if (!this.host.isEnabled(sourceId)) throw new Error(`数据源未启用或未知：${sourceId}`);
    if (!this.host.capabilities(sourceId).supportsModelSelection) throw new Error("当前助手暂不支持模型选择");
  }

  /**
   * 非阻塞只读缓存中的默认模型 ID（供 MCP initialize 握手毫秒级拼装说明书，绝不触发冷启动外部 CLI 子进程探测）。
   */
  peekCachedDefaultModel(sourceId: string): string | undefined {
    if (!this.host.isEnabled(sourceId)) return undefined;
    const record = this.store.readSync().data.sources[sourceId];
    return record?.catalog.defaultModel;
  }

  private async lookup(base: Catalog, modelIds: string[]): Promise<PluginModelOption[]> {
    if (!modelIds.length) return [];
    if (!base.resolvesModelIds) {
      return modelIds.map(id => ({ id, ...resolveAliasOrPrettyName(id, base.modelAliases) }));
    }
    const options = await this.host.invoke<PluginModelOption[]>(base.source, "discoverModels", { modelIds });
    if (!Array.isArray(options) || options.length !== modelIds.length || !options.every(validModel)) {
      throw new Error("插件返回的模型名称无效");
    }
    return options;
  }

  private async mergeCatalogExtras(record: SourceCatalogRecord, extraScanned: string[] = []) {
    const { catalog: base, customModels } = record;
    const models = new Map(base.models.map(m => [m.id, { ...m }]));
    const primary = new Set(models.keys());
    const planners = new Set(base.models.flatMap(m => m.plannerOptions?.map(p => p.model) ?? []));
    const scanned = base.sourceMethod === "cli_live" ? []
      : scannedIds(base.source, [...extraScanned, ...record.scannedModels]);
    const extras = await this.lookup(base, scanned);
    extras.push(...customModels);
    for (const [index, option] of extras.entries()) {
      if (planners.has(option.id)) continue;
      const existing = models.get(option.id);
      const isCustom = index >= scanned.length;
      if (!existing) {
        models.set(option.id, { ...option, isCustom });
      } else {
        if (isCustom) existing.isCustom = true;
        // 多个历史强度合并成同一个基础型号，不扩大插件已明确声明的可用范围。
        if (option.supportedEfforts?.length && !primary.has(option.id)) {
          existing.supportedEfforts = mergeEfforts(existing, option);
        }
      }
    }
    const { resolvesModelIds: _lookup, ...catalog } = base;
    return { ...catalog, models: [...models.values()] };
  }

  private probeAndSave(sourceId: string, scanned: string[] = []): Promise<SourceCatalogRecord> {
    const existingPromise = this.inFlight.get(sourceId);
    if (existingPromise) return existingPromise;
    const run = (async () => {
      const pluginVersion = this.host.manifest(sourceId)?.version;
      const catalog = await this.host.invoke<Catalog>(sourceId, "discoverModels");
      if (!validCatalog(sourceId, catalog)) throw new Error("插件返回的模型目录无效");
      // 升级旧缓存时仅重算缺少展示名的条目，保留用户自定义名称和并发添加的条目。
      const old = this.store.readSync().data.sources[sourceId]?.customModels ?? [];
      const ids = old.filter(m => m.id === m.name).map(m => m.id);
      const names = await this.lookup(catalog, ids);
      const replacements = new Map(ids.map((id, i) => [id, names[i]]));
      let saved!: SourceCatalogRecord;
      await this.store.update(data => {
        const prev = data.sources[sourceId];
        saved = {
          catalog,
          pluginVersion,
          customModels: (prev?.customModels ?? []).map(m =>
            m.name === m.id && replacements.has(m.id) ? { ...replacements.get(m.id)!, isCustom: true } : m),
          scannedModels: catalog.sourceMethod === "cli_live" ? []
            : scannedIds(sourceId, [...scanned, ...(prev?.scannedModels ?? [])]),
        };
        return { ...data, sources: { ...data.sources, [sourceId]: saved } };
      });
      return saved;
    })();
    const tracked = run.finally(() => this.inFlight.delete(sourceId));
    this.inFlight.set(sourceId, tracked);
    return tracked;
  }

  async getCatalog(sourceId: string, opts?: { refresh?: boolean; scannedModels?: string[] }): Promise<PluginModelCatalogResponse> {
    this.assertSupported(sourceId);
    let record = this.store.readSync().data.sources[sourceId];
    const changed = record && record.pluginVersion !== this.host.manifest(sourceId)?.version;
    if (!record || opts?.refresh || (changed && this.allowLiveProbe)) {
      try {
        record = await this.probeAndSave(sourceId, opts?.scannedModels);
      } catch (err) {
        if (!record) throw err;
        const catalog = await this.mergeCatalogExtras(record, opts?.scannedModels);
        return { catalog: { ...catalog, lastError: String(err) }, refreshing: false };
      }
    } else if (this.allowLiveProbe && Date.now() - Date.parse(record.catalog.updatedAt) >= this.ttlMs) {
      void this.probeAndSave(sourceId, opts?.scannedModels).catch(() => undefined);
    }
    return {
      catalog: await this.mergeCatalogExtras(record, opts?.scannedModels),
      refreshing: this.inFlight.has(sourceId),
    };
  }

  async addCustomModel(sourceId: string, rawModelId: unknown): Promise<PluginModelCatalogResponse> {
    this.assertSupported(sourceId);
    const id = safeModelId(rawModelId);
    if (!id) throw new Error("请输入有效的模型名称");
    let record = this.store.readSync().data.sources[sourceId];
    if (!record || record.pluginVersion !== this.host.manifest(sourceId)?.version) {
      record = await this.probeAndSave(sourceId);
    }
    const [option] = await this.lookup(record.catalog, [id]);
    let updated!: SourceCatalogRecord;
    await this.store.update(data => {
      const prev = data.sources[sourceId];
      const customModels = prev.customModels.filter(m => m.id !== option.id);
      const previous = prev.customModels.find(m => m.id === option.id);
      if (previous?.supportedEfforts?.length && option.supportedEfforts) {
        option.supportedEfforts = mergeEfforts(previous, option);
      }
      customModels.push({ ...option, isCustom: true });
      updated = { ...prev, customModels };
      return { ...data, sources: { ...data.sources, [sourceId]: updated } };
    });
    return { catalog: await this.mergeCatalogExtras(updated), refreshing: this.inFlight.has(sourceId) };
  }
}
