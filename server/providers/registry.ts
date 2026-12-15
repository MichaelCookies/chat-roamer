import { PluginHost } from "../../core/plugin-host";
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
  readonly pluginHost: PluginHost;
  private readonly plugins = new Map<SourceId, ArchiveSourcePlugin>();
  private readonly instances = new Map<SourceId, CachedInstanceEntry>();
  private readonly configStore: SourceConfigStore;
  private readonly metaStore: LocalMetaStore;
  private readonly env: NodeJS.ProcessEnv;

  constructor(
    initialPlugins: ArchiveSourcePlugin[],
    options: {
      dataDir?: string;
      pluginHost?: PluginHost;
      configStore?: SourceConfigStore;
      metaStore?: LocalMetaStore;
      env?: NodeJS.ProcessEnv;
    } = {},
  ) {
    this.configStore = options.configStore ?? new SourceConfigStore(options.dataDir);
    this.pluginHost = options.pluginHost ?? new PluginHost({ dataDir: this.configStore.dataDir });
    this.metaStore = options.metaStore ?? new LocalMetaStore(this.configStore.dataDir);
    this.env = options.env ?? process.env;
    for (const plugin of initialPlugins) {
      this.registerPlugin(plugin);
    }
  }

  registerPlugin(plugin: ArchiveSourcePlugin): void {
    if (plugin.sandboxed) {
      const manifest = this.pluginHost.listPlugins().find(p => p.id === plugin.id && p.origin === "builtin" && p.kind === "source");
      if (!manifest) return;
      const { name, title, description, defaultEnabled, defaultDirHint, sourceCapabilities } = manifest;
      plugin = { ...plugin, name, title, description, defaultEnabled: defaultEnabled ?? true,
        defaultDirHint: defaultDirHint ?? "", capabilities: sourceCapabilities ?? {} };
      const { entry } = this.configStore.getEntry(plugin.id);
      this.syncSandbox(plugin.id, entry?.enabled ?? plugin.defaultEnabled,
        entry?.rootDir?.trim() || plugin.resolveDefaultDir(this.env));
    }
    this.plugins.set(plugin.id, plugin);
    this.instances.delete(plugin.id);
  }

  capabilities(id: string) {
    return this.pluginHost.manifest(id) ? this.pluginHost.capabilities(id) : this.plugins.get(id)?.capabilities ?? {};
  }

  collaborationIds() {
    this.syncAllConfigs();
    return this.pluginHost.collaborators().filter(p => this.plugins.has(p.id)).map(p => p.id);
  }

  canWake(id: string, channel?: string) {
    const channels = this.capabilities(id).wakeableChannels ?? [];
    return this.pluginHost.hasPermission(id, "spawn_cli") &&
      (channel ? channels.includes(channel) : channels.includes("desktop") && channels.includes("cli"));
  }

  async withChannel<T extends { targetSource?: unknown; targetConversationId?: unknown; targetClientChannel?: unknown }>(
    input: T, requireWake = false,
  ) {
    const id = input.targetSource;
    if (typeof id !== "string" || !this.collaborationIds().includes(id)) throw new Error("不支持的目标客户端");
    let channel = typeof input.targetClientChannel === "string" ? input.targetClientChannel : undefined;
    const cap = this.capabilities(id);
    if (!this.canWake(id) && typeof input.targetConversationId === "string" && (!channel || requireWake)) {
      const detail = await this.getEnabledInstance(id)?.getConversation(input.targetConversationId).catch(() => null);
      channel = detail?.clientChannel ?? channel;
    }
    if (requireWake && !this.canWake(id, channel)) throw new Error(cap.cannotWakeHint || "插件未授权或不支持后台唤醒");
    return channel ? { ...input, targetClientChannel: channel } : input;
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
        if (plugin.sandboxed) this.syncSandbox(id, enabled, rootDir);
        const cached = this.instances.get(id);
        if (!enabled || (cached && cached.rootDir !== rootDir)) {
          this.instances.delete(id);
        }
      }
    }
    return entries;
  }

  private syncSandbox(id: SourceId, enabled: boolean, rootDir: string) {
    this.pluginHost.setEnabled(id, enabled);
    this.pluginHost.setRootDir(id, rootDir);
  }

  listPackages() {
    this.syncAllConfigs();
    return { plugins: this.pluginHost.listPlugins(), errors: this.pluginHost.listErrors() };
  }

  private resolveEffectiveConfig(plugin: ArchiveSourcePlugin): {
    enabled: boolean;
    rootDir: string;
  } {
    const entries = this.syncAllConfigs();
    const cfg = entries[plugin.id];
    const enabled = cfg?.enabled ?? plugin.defaultEnabled;
    const rawDir = cfg?.rootDir?.trim() || plugin.resolveDefaultDir(this.env);
    const rootDir = path.resolve(rawDir);
    return { enabled: enabled && (!plugin.sandboxed || this.pluginHost.isEnabled(plugin.id)), rootDir };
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
        capabilities: plugin.sandboxed ? this.capabilities(plugin.id) : plugin.capabilities,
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
    if (!enabled || (plugin.sandboxed && !this.pluginHost.hasPermission(sourceId, "read_sessions"))) {
      this.instances.delete(sourceId);
      return null;
    }

    const existing = this.instances.get(sourceId);
    if (existing && existing.rootDir === rootDir) {
      return existing.instance;
    }

    const instance = plugin.createInstance({
      pluginHost: this.pluginHost,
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

    if (plugin.sandboxed) this.syncSandbox(sourceId, nextEnabled, nextRootDir);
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
