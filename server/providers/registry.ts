import fs from "node:fs";
import path from "node:path";
import type {
  SourceId,
  SourcePluginSummary,
  SourcesStatusResponse,
} from "../../shared/types";
import { LocalMetaStore } from "../meta-store";
import { SourceConfigStore } from "../source-config";
import type { ArchiveSourceInstance, ArchiveSourcePlugin } from "./types";

interface CachedInstanceEntry {
  rootDir: string;
  instance: ArchiveSourceInstance;
}

/**
 * 数据源插件注册表：负责合并持久化的按需开关、懒加载已启用实例并在停用时立即回收。
 */
export class SourcePluginRegistry {
  private readonly plugins = new Map<SourceId, ArchiveSourcePlugin>();
  private readonly instances = new Map<SourceId, CachedInstanceEntry>();
  private readonly configStore: SourceConfigStore;
  private readonly metaStore: LocalMetaStore;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    initialPlugins: ArchiveSourcePlugin[],
    options: {
      configStore?: SourceConfigStore;
      metaStore?: LocalMetaStore;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {
    this.configStore = options.configStore ?? new SourceConfigStore();
    this.metaStore = options.metaStore ?? new LocalMetaStore();
    this.env = options.env ?? process.env;
    for (const plugin of initialPlugins) {
      this.registerPlugin(plugin);
    }
  }

  registerPlugin(plugin: ArchiveSourcePlugin): void {
    this.plugins.set(plugin.id, plugin);
    this.instances.delete(plugin.id);
  }

  getPluginMeta(sourceId: SourceId): ArchiveSourcePlugin | undefined {
    return this.plugins.get(sourceId);
  }

  private syncAllConfigs(): Record<
    SourceId,
    { enabled?: boolean; rootDir?: string }
  > {
    const { entries, reloaded } = this.configStore.getAllEntries();
    if (reloaded) {
      for (const [id, plugin] of this.plugins.entries()) {
        const cfg = entries[id];
        const enabled = cfg?.enabled ?? plugin.defaultEnabled;
        const rootDir = path.resolve(
          cfg?.rootDir?.trim() || plugin.resolveDefaultDir(this.env),
        );
        const cached = this.instances.get(id);
        if (!enabled || (cached && cached.rootDir !== rootDir)) {
          this.instances.delete(id);
        }
      }
    }
    return entries;
  }

  private resolveEffectiveConfig(plugin: ArchiveSourcePlugin): {
    enabled: boolean;
    rootDir: string;
  } {
    const entries = this.syncAllConfigs();
    const cfg = entries[plugin.id];
    const enabled = cfg?.enabled ?? plugin.defaultEnabled;
    const rawDir = cfg?.rootDir?.trim() || plugin.resolveDefaultDir(this.env);
    return {
      enabled,
      rootDir: path.resolve(rawDir),
    };
  }

  listPlugins(): SourcePluginSummary[] {
    const out: SourcePluginSummary[] = [];
    for (const plugin of this.plugins.values()) {
      const { enabled, rootDir } = this.resolveEffectiveConfig(plugin);
      let dirExists = false;
      try {
        dirExists = fs.statSync(rootDir).isDirectory();
      } catch {
        dirExists = false;
      }
      out.push({
        id: plugin.id,
        name: plugin.name,
        title: plugin.title,
        description: plugin.description,
        icon: plugin.icon,
        enabled,
        rootDir,
        defaultDirHint: plugin.defaultDirHint,
        dirExists,
        capabilities: plugin.capabilities,
      });
    }
    return out;
  }

  /**
   * 严格按需实例化：停用或未注册的来源返回 `null`，不触发磁盘扫描。
   */
  getEnabledInstance(sourceId: SourceId): ArchiveSourceInstance | null {
    const plugin = this.plugins.get(sourceId);
    if (!plugin) return null;

    const { enabled, rootDir } = this.resolveEffectiveConfig(plugin);
    if (!enabled) {
      this.instances.delete(sourceId);
      return null;
    }

    const existing = this.instances.get(sourceId);
    if (existing && existing.rootDir === rootDir) {
      return existing.instance;
    }

    const instance = plugin.createInstance({
      rootDir,
      metaStore: this.metaStore,
    });
    this.instances.set(sourceId, { rootDir, instance });
    return instance;
  }

  getAllEnabledInstances(): ArchiveSourceInstance[] {
    const result: ArchiveSourceInstance[] = [];
    for (const id of this.plugins.keys()) {
      const inst = this.getEnabledInstance(id);
      if (inst) result.push(inst);
    }
    return result;
  }

  async updateSource(
    sourceId: SourceId,
    patch: { enabled?: boolean; rootDir?: string },
  ): Promise<SourcePluginSummary> {
    const plugin = this.plugins.get(sourceId);
    if (!plugin) {
      throw new Error(`未注册的数据源插件：${sourceId}`);
    }

    const currentCfg = this.resolveEffectiveConfig(plugin);
    const nextEnabled =
      patch.enabled !== undefined ? patch.enabled : currentCfg.enabled;
    let nextRootDir = currentCfg.rootDir;

    if (patch.rootDir !== undefined) {
      const trimmed = patch.rootDir.trim();
      if (!trimmed) {
        throw new Error("请提供有效的本地文件夹路径");
      }
      const resolved = path.resolve(trimmed);
      let stat: fs.Stats;
      try {
        stat = await fs.promises.stat(resolved);
      } catch {
        throw new Error(`目录不存在：${resolved}`);
      }
      if (!stat.isDirectory()) {
        throw new Error(`指定路径不是有效文件夹：${resolved}`);
      }
      nextRootDir = resolved;
    }

    await this.configStore.updateEntry(sourceId, {
      enabled: nextEnabled,
      rootDir: nextRootDir,
    });

    if (!nextEnabled) {
      this.instances.delete(sourceId);
    } else {
      const existing = this.instances.get(sourceId);
      if (existing && existing.rootDir !== nextRootDir) {
        await existing.instance.setRootDir(nextRootDir);
        this.instances.set(sourceId, {
          rootDir: nextRootDir,
          instance: existing.instance,
        });
      }
    }

    const updated = this.listPlugins().find((s) => s.id === sourceId);
    if (!updated) {
      throw new Error(`更新插件状态失败：${sourceId}`);
    }
    return updated;
  }

  getStatusResponse(): SourcesStatusResponse {
    return {
      sources: this.listPlugins(),
    };
  }
}
