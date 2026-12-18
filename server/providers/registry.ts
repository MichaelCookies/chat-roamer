import { packageSource } from "./package-source";
import { PluginHost, type PluginEvent } from "../../core/plugin-host";
import type { CliQueryRequest, CliQueryResult, SandboxedCliApi } from "../../core/plugin-toolbox";
import { executeCliQuery, resolveCliCommand } from "../../core/cli-supervisor";
import fs from "node:fs";
import path from "node:path";
import type {
  SourceId,
  PluginPatch,
  PluginsListResponse,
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

  get dataDir(): string {
    return this.configStore.dataDir;
  }

  constructor(
    initialPlugins: ArchiveSourcePlugin[],
    options: {
      dataDir?: string;
      builtinDir?: string;
      pluginHost?: PluginHost;
      configStore?: SourceConfigStore;
      metaStore?: LocalMetaStore;
      env?: NodeJS.ProcessEnv;
      cliQueryRunner?: (req: CliQueryRequest) => Promise<CliQueryResult>;
    } = {},
  ) {
    this.configStore = options.configStore ?? new SourceConfigStore(options.dataDir ?? options.pluginHost?.dataDir);
    let createdHost!: PluginHost;
    const defaultCli: SandboxedCliApi = {
      probeAvailable: async (commandKey) => {
        const hostRef = createdHost ?? this.pluginHost;
        if (options.cliQueryRunner) return { available: true };
        const plugin = hostRef.collaborators().find(
          (entry) => entry.cli?.commandKey === commandKey && hostRef.hasPermission(entry.id, "spawn_cli"),
        );
        if (!plugin) return { available: false, hint: `未检测到 ${commandKey} 命令` };
        const available = Boolean(resolveCliCommand(plugin.id, undefined, hostRef));
        return {
          available,
          ...(available ? {} : { hint: `未检测到 ${commandKey} CLI，当前使用预设列表` }),
        };
      },
      queryCli: async (req) => {
        const hostRef = createdHost ?? this.pluginHost;
        if (options.cliQueryRunner) return options.cliQueryRunner(req);
        return executeCliQuery(req, hostRef);
      },
    };
    createdHost =
      options.pluginHost ??
      new PluginHost({
        dataDir: this.configStore.dataDir,
        ...(options.builtinDir ? { builtinDir: options.builtinDir } : {}),
        cli: defaultCli,
      });
    this.pluginHost = createdHost;
    this.metaStore = options.metaStore ?? new LocalMetaStore(this.configStore.dataDir);
    this.env = options.env ?? process.env;
    for (const plugin of initialPlugins) this.registerPlugin(plugin);
    for (const pkg of this.pluginHost.listPlugins()) {
      if (pkg.kind === "source" && !this.plugins.has(pkg.id)) this.syncPackage(pkg.id, "refresh");
    }
    this.pluginHost.onChange((id, event) => this.syncPackage(id, event));
  }

  registerPlugin(plugin: ArchiveSourcePlugin): void {
    if (plugin.sandboxed) return this.syncPackage(plugin.id, "refresh");
    this.plugins.set(plugin.id, plugin);
    this.instances.delete(plugin.id);
  }

  private syncPackage(id: string, event: PluginEvent) {
    const host = this.pluginHost;
    const manifest = host.manifest(id);
    const previous = this.plugins.get(id);
    if (previous && !previous.sandboxed) return;
    if (manifest?.kind !== "source") {
      if (event === "remove" || (previous && event === "install")) this.configStore.replaceEntry(id);
      this.instances.delete(id);
      this.plugins.delete(id);
      return;
    }
    const plugin = packageSource({ ...manifest, sourceCapabilities: host.capabilities(id) });
    // 第三方包不得通过清单读取宿主环境变量、主目录或工作区。只有用户显式指定的根可读。
    if (!host.isBuiltin(id)) plugin.resolveDefaultDir = () => "";
    if (event === "refresh") {
      const cfg = this.configStore.getEntry(id).entry;
      const enabled = host.installation(id)?.enabled ?? cfg?.enabled ?? plugin.defaultEnabled;
      host.configureSource(id, enabled, cfg?.rootDir || plugin.resolveDefaultDir(this.env));
    } else {
      const rootDir = host.sourceRoot(id);
      this.configStore.replaceEntry(id, { enabled: host.isEnabled(id), ...(rootDir ? { rootDir } : {}) });
    }
    this.instances.delete(id);
    this.plugins.set(id, plugin);
  }

  updatePackage(id: string, patch: PluginPatch) {
    this.syncAllConfigs();
    this.pluginHost.update(id, patch);
  }

  capabilities(id: string) {
    this.pluginHost.refresh();
    return this.plugins.get(id)?.capabilities ?? {};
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
    this.syncAllConfigs();
    return this.plugins.get(sourceId);
  }

  private syncAllConfigs(): Record<
    SourceId,
    { enabled?: boolean; rootDir?: string }
  > {
    this.pluginHost.refresh();
    const { entries, reloaded } = this.configStore.getAllEntries();
    if (reloaded) {
      for (const [id, plugin] of this.plugins.entries()) {
        const cfg = entries[id];
        const enabled = cfg?.enabled ?? plugin.defaultEnabled;
        const raw = cfg?.rootDir?.trim() || plugin.resolveDefaultDir(this.env);
        const rootDir = raw ? path.resolve(raw) : "";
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
    this.pluginHost.configureSource(id, enabled, rootDir);
  }

  listPackages(): PluginsListResponse {
    const sources = new Map(this.listPlugins().map(p => [p.id, p]));
    const plugins = this.pluginHost.listPlugins().map(pkg => {
      const source = sources.get(pkg.id);
      return source ? { ...pkg, rootDir: source.rootDir, dirExists: source.dirExists } : pkg;
    });
    return { plugins, errors: this.pluginHost.listErrors() };
  }

  private resolveEffectiveConfig(plugin: ArchiveSourcePlugin): {
    enabled: boolean;
    rootDir: string;
  } {
    const entries = this.syncAllConfigs();
    const cfg = entries[plugin.id];
    const enabled = cfg?.enabled ?? plugin.defaultEnabled;
    const rawDir = cfg?.rootDir?.trim() || plugin.resolveDefaultDir(this.env);
    const rootDir = rawDir ? path.resolve(rawDir) : "";
    return { enabled: plugin.sandboxed ? this.pluginHost.isEnabled(plugin.id) : enabled, rootDir };
  }

  listPlugins(): SourcePluginSummary[] {
    this.syncAllConfigs();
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
    this.syncAllConfigs();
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
    this.syncAllConfigs();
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
    this.syncAllConfigs();
    const plugin = this.plugins.get(sourceId);
    if (!plugin) {
      throw new Error(`未注册的数据源插件：${sourceId}`);
    }

    if (plugin.sandboxed) {
      this.updatePackage(sourceId, patch);
      return this.listPlugins().find(p => p.id === sourceId)!;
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
