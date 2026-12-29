import { packageSource } from "./package-source";
import {
  buildProfileEnvRecord,
  normalizeExtraRootDirs,
  resolveSourceStorageProfiles,
  type ResolvedStorageProfile,
} from "./storage-profiles";
import { PluginHost, type PluginEvent } from "../../core/plugin-host";
import type { CliQueryRequest, CliQueryResult, SandboxedCliApi } from "../../core/plugin-toolbox";
import { executeCliQuery, resolveCliCommand } from "../../core/cli-supervisor";
import fs from "node:fs";
import path from "node:path";
import {
  resolvePluginWorkbench,
  type SourceId,
  type PluginPatch,
  type PluginsListResponse,
  type SourcePluginSummary,
  type SourcesStatusResponse,
} from "../../shared/types";
import { LocalMetaStore } from "../meta-store";
import { SourceConfigStore } from "../source-config";
import type { ArchiveSourceInstance, ArchiveSourcePlugin } from "./types";

interface CachedInstanceEntry {
  rootDir: string;
  profilesSignature: string;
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
  private readonly cliQueryRunner?: (req: CliQueryRequest) => Promise<CliQueryResult>;

  get dataDir(): string {
    return this.configStore.dataDir;
  }

  // 工作区和存储档案只由宿主解析，不接受插件在投递计划中覆盖。
  async queryCli(
    source: SourceId, req: CliQueryRequest, scope?: { cwd?: string; extraEnv?: Record<string, string> },
  ): Promise<CliQueryResult> {
    const host = this.pluginHost;
    if (!host.isEnabled(source) || !host.hasPermission(source, "spawn_cli") ||
        !req.commandKey || host.manifest(source)?.cli?.commandKey !== req.commandKey) throw new Error("未授权或未知命令");
    return this.cliQueryRunner
      ? this.cliQueryRunner(req)
      : executeCliQuery(req, host, { source, cwd: scope?.cwd, extraEnv: scope?.extraEnv });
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
    this.cliQueryRunner = options.cliQueryRunner;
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
    for (const pkg of this.pluginHost.listPlugins().sort((a, b) => (a.order ?? 100) - (b.order ?? 100))) {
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
      const defaultDir = plugin.resolveDefaultDir(this.env);
      const rootDir = cfg?.rootDir || defaultDir;
      const extraRootDirs = normalizeExtraRootDirs(cfg?.extraRootDirs, rootDir);
      const disabledProfileIds = cfg?.disabledProfileIds ?? [];
      const profileAliases = cfg?.profileAliases ?? {};
      const profiles = resolveSourceStorageProfiles({
        manifest,
        primaryRootDir: rootDir,
        defaultRootDir: defaultDir,
        extraRootDirs,
        disabledProfileIds,
        profileAliases,
        env: this.env,
        isBuiltin: host.isBuiltin(id),
      });
      host.configureSource(
        id,
        enabled,
        rootDir,
        extraRootDirs,
        profiles.filter((p) => p.origin !== "primary" && p.enabled !== false).map((p) => p.rootDir),
        disabledProfileIds,
        profileAliases,
      );
    } else {
      const rootDir = host.sourceRoot(id);
      const extraRootDirs = host.extraSourceRoots(id);
      const disabledProfileIds = host.disabledSourceProfiles(id);
      const profileAliases = host.sourceProfileAliases(id);
      this.configStore.replaceEntry(id, {
        enabled: host.isEnabled(id),
        ...(rootDir ? { rootDir } : {}),
        ...(extraRootDirs.length > 0 ? { extraRootDirs } : {}),
        ...(disabledProfileIds.length > 0 ? { disabledProfileIds } : {}),
        ...(Object.keys(profileAliases).length > 0 ? { profileAliases } : {}),
      });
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
    {
      enabled?: boolean;
      rootDir?: string;
      extraRootDirs?: string[];
      disabledProfileIds?: string[];
      profileAliases?: Record<string, string>;
    }
  > {
    this.pluginHost.refresh();
    const { entries, reloaded } = this.configStore.getAllEntries();
    if (reloaded) {
      for (const [id, plugin] of this.plugins.entries()) {
        const cfg = entries[id];
        const enabled = cfg?.enabled ?? plugin.defaultEnabled;
        const defaultDir = plugin.resolveDefaultDir(this.env);
        const raw = cfg?.rootDir?.trim() || defaultDir;
        const rootDir = raw ? path.resolve(raw) : "";
        const extraRootDirs = normalizeExtraRootDirs(cfg?.extraRootDirs, rootDir);
        const disabledProfileIds = cfg?.disabledProfileIds ?? [];
        const profileAliases = cfg?.profileAliases ?? {};
        if (plugin.sandboxed) {
          const manifest = this.pluginHost.manifest(id);
          const profiles = resolveSourceStorageProfiles({
            manifest,
            primaryRootDir: rootDir,
            defaultRootDir: defaultDir,
            extraRootDirs,
            disabledProfileIds,
            profileAliases,
            env: this.env,
            isBuiltin: this.pluginHost.isBuiltin(id),
          });
          this.pluginHost.configureSource(
            id,
            enabled,
            rootDir,
            extraRootDirs,
            profiles.filter((p) => p.origin !== "primary" && p.enabled !== false).map((p) => p.rootDir),
            disabledProfileIds,
            profileAliases,
          );
        }
        const cached = this.instances.get(id);
        if (!enabled || (cached && cached.rootDir !== rootDir)) {
          this.instances.delete(id);
        }
      }
    }
    return entries;
  }

  listPackages(): PluginsListResponse {
    const sources = new Map(this.listPlugins().map((p) => [p.id, p]));
    const plugins = this.pluginHost.listPlugins().map((pkg) => {
      const source = sources.get(pkg.id);
      return source
        ? {
            ...pkg,
            rootDir: source.rootDir,
            dirExists: source.dirExists,
            extraRootDirs: source.extraRootDirs,
            disabledProfileIds: source.disabledProfileIds,
            profileAliases: source.profileAliases,
            supportsMultiRoot: source.supportsMultiRoot,
            storageProfiles: source.storageProfiles,
          }
        : pkg;
    });
    return { plugins, errors: this.pluginHost.listErrors() };
  }

  async listPackagesWithCounts(): Promise<PluginsListResponse> {
    const enabledInstances = this.getAllEnabledInstances();
    await Promise.all(
      enabledInstances.map((inst) =>
        inst.ensureProfileConversationCounts?.().catch(() => ({})) ?? Promise.resolve({}),
      ),
    );
    return this.listPackages();
  }

  private resolveEffectiveConfig(plugin: ArchiveSourcePlugin): {
    enabled: boolean;
    rootDir: string;
    extraRootDirs: string[];
    disabledProfileIds: string[];
    profileAliases: Record<string, string>;
    supportsMultiRoot: boolean;
    profiles: ResolvedStorageProfile[];
  } {
    const entries = this.syncAllConfigs();
    const cfg = entries[plugin.id];
    const enabled = cfg?.enabled ?? plugin.defaultEnabled;
    const defaultRootDir = plugin.resolveDefaultDir(this.env);
    const rawDir = cfg?.rootDir?.trim() || defaultRootDir;
    const rootDir = rawDir ? path.resolve(rawDir) : "";
    const manifest = plugin.sandboxed ? this.pluginHost.manifest(plugin.id) : undefined;
    const supportsMultiRoot = Boolean(manifest?.storage?.allowExtraRoots);
    const extraRootDirs = supportsMultiRoot
      ? normalizeExtraRootDirs(cfg?.extraRootDirs, rootDir)
      : [];
    const disabledProfileIds = cfg?.disabledProfileIds ?? [];
    const profileAliases = cfg?.profileAliases ?? {};
    const cachedCounts = this.instances.get(plugin.id)?.instance.getProfileConversationCounts?.();
    const profiles = resolveSourceStorageProfiles({
      manifest,
      primaryRootDir: rootDir,
      defaultRootDir,
      extraRootDirs,
      disabledProfileIds,
      profileAliases,
      conversationCounts: cachedCounts,
      env: this.env,
      isBuiltin: plugin.sandboxed ? this.pluginHost.isBuiltin(plugin.id) : false,
    });
    return {
      enabled: plugin.sandboxed ? this.pluginHost.isEnabled(plugin.id) : enabled,
      rootDir,
      extraRootDirs,
      disabledProfileIds,
      profileAliases,
      supportsMultiRoot,
      profiles,
    };
  }

  listPlugins(): SourcePluginSummary[] {
    this.syncAllConfigs();
    const out: SourcePluginSummary[] = [];
    for (const plugin of this.plugins.values()) {
      const {
        enabled,
        rootDir,
        extraRootDirs,
        disabledProfileIds,
        profileAliases,
        supportsMultiRoot,
        profiles,
      } = this.resolveEffectiveConfig(plugin);
      const dirExists = profiles.some((p) => p.enabled !== false && p.dirExists);
      const storageProfiles = profiles.map(
        ({
          id,
          label,
          defaultLabel,
          alias,
          badgeLabel,
          rootDir: profileRoot,
          origin,
          dirExists: exists,
          enabled: profEnabled,
          defaultChannel,
          conversationCount,
          envKeys,
        }) => ({
          id,
          label,
          ...(defaultLabel ? { defaultLabel } : {}),
          ...(alias ? { alias } : {}),
          badgeLabel,
          rootDir: profileRoot,
          origin,
          dirExists: exists,
          enabled: profEnabled !== false,
          ...(defaultChannel ? { defaultChannel } : {}),
          ...(typeof conversationCount === "number" ? { conversationCount } : {}),
          ...(envKeys && envKeys.length > 0 ? { envKeys } : {}),
        }),
      );
      out.push({
        id: plugin.id,
        name: plugin.name,
        title: plugin.title,
        description: plugin.description,
        icon: plugin.icon,
        enabled,
        rootDir,
        extraRootDirs,
        ...(disabledProfileIds.length > 0 ? { disabledProfileIds } : {}),
        ...(Object.keys(profileAliases).length > 0 ? { profileAliases } : {}),
        supportsMultiRoot,
        storageProfiles,
        defaultDirHint: plugin.defaultDirHint,
        dirExists,
        capabilities: plugin.capabilities,
        workbench: resolvePluginWorkbench(plugin.workbench),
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

    const { enabled, rootDir, extraRootDirs, disabledProfileIds, profileAliases, profiles } =
      this.resolveEffectiveConfig(plugin);
    if (!enabled || (plugin.sandboxed && !this.pluginHost.hasPermission(sourceId, "read_sessions"))) {
      this.instances.delete(sourceId);
      return null;
    }

    const activeProfiles = profiles.filter((p) => p.origin === "primary" || p.enabled !== false);
    if (plugin.sandboxed) {
      this.pluginHost.configureSource(
        sourceId,
        true,
        rootDir,
        extraRootDirs,
        activeProfiles.filter((p) => p.origin !== "primary").map((p) => p.rootDir),
        disabledProfileIds,
        profileAliases,
      );
    }

    const profilesSignature = activeProfiles
      .map((p) => `${p.id}=${p.rootDir}|${p.badgeLabel}|${p.defaultChannel ?? ""}`)
      .join("\n");
    const existing = this.instances.get(sourceId);
    if (existing && existing.rootDir === rootDir && existing.profilesSignature === profilesSignature) {
      return existing.instance;
    }

    const instance = plugin.createInstance({
      pluginHost: this.pluginHost,
      rootDir,
      metaStore: this.metaStore,
      profiles: activeProfiles,
    });
    this.instances.set(sourceId, { rootDir, profilesSignature, instance });
    return instance;
  }

  resolveStorageProfileEnv(
    sourceId: SourceId,
    profileId?: string,
  ): Record<string, string> | undefined {
    this.syncAllConfigs();
    const plugin = this.plugins.get(sourceId);
    if (!plugin) return undefined;
    const { profiles } = this.resolveEffectiveConfig(plugin);
    const activeProfiles = profiles.filter((p) => p.origin === "primary" || p.enabled !== false);
    const requested = profileId?.trim();
    if (requested && requested !== "primary") {
      const target = activeProfiles.find((p) => p.id === requested);
      if (!target) {
        throw new Error("所选存储档案不存在或已被停用");
      }
      if (!target.dirExists) {
        throw new Error(`所选存储档案目录不存在：${target.rootDir}`);
      }
      return buildProfileEnvRecord(target, true);
    }
    const primary = activeProfiles[0];
    return primary ? buildProfileEnvRecord(primary) : undefined;
  }

  async resolveConversationResumeEnv(
    sourceId: SourceId,
    conversationId?: string,
  ): Promise<Record<string, string> | undefined> {
    if (!conversationId) return undefined;
    const inst = this.getEnabledInstance(sourceId);
    if (!inst?.resolveConversationResumeEnv) return undefined;
    return inst.resolveConversationResumeEnv(conversationId);
  }

  async renameConversation(sourceId: SourceId, id: string, title: string) {
    const instance = this.getEnabledInstance(sourceId);
    if (!instance?.renameConversation) throw new Error("当前助手不支持底层对话改名");
    return instance.renameConversation(id, title);
  }

  async getWorkspaceAliases(sourceId: SourceId): Promise<Record<string, string>> {
    const plugin = this.plugins.get(sourceId);
    if (!plugin) throw new Error("未知数据源插件");
    return this.metaStore.getWorkspaceAliases(sourceId);
  }

  async updateWorkspaceAlias(sourceId: SourceId, cwd: string, name: string) {
    const plugin = this.plugins.get(sourceId);
    if (!plugin) throw new Error("未知数据源插件");
    return this.metaStore.updateWorkspaceAlias(sourceId, cwd, name);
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
    patch: {
      enabled?: boolean;
      rootDir?: string;
      extraRootDirs?: string[];
      disabledProfileIds?: string[];
      profileAliases?: Record<string, string>;
    },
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
          profilesSignature: `primary=${nextRootDir}`,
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
