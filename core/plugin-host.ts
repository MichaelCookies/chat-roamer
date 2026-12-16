import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { PluginPermission } from "./plugin-manifest";
import { assertPluginId, readPluginPackage, type PluginPackage } from "./plugin-package";
import { PluginStateStore, type PluginState, type PluginStates } from "./plugin-state";
import { PluginRunner } from "./plugin-runner";
import type { ToolboxOptions } from "./plugin-toolbox";
import type { ConversationDetail, PluginPatch, PluginInstallMode } from "../shared/types";

export interface PluginHostOptions extends Pick<ToolboxOptions, "cli" | "config" | "log"> {
  dataDir?: string;
  builtinDir?: string;
  timeout?: number;
}
interface PluginEntry extends Omit<PluginPackage, "documents"> {
  origin: "builtin" | "external";
  enabled: boolean;
  grants: Set<PluginPermission>;
  rootDir: string;
  runner?: PluginRunner;
}
export interface ExportResult { content: string; suggestedFilename: string; mimeType: string }
export type InstallInfo = Pick<PluginState, "sourceSpec" | "localDir"> & {
  installMode: Exclude<PluginInstallMode, "builtin">;
  installedAt: string;
};
export type PluginEvent = "install" | "update" | "remove" | "refresh";
const builtinDir = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../dist/plugins/" : "../plugins/", import.meta.url));
const elevated = new Set<PluginPermission>(["spawn_cli", "edit_client_config"]);

/** 注册表只保存安装来源和用户选择。代码、图标、声明始终取自已校验的静态包。 */
export class PluginHost {
  readonly dataDir?: string;
  private readonly entries = new Map<string, PluginEntry>();
  private readonly errors = new Map<string, string>();
  private readonly reserved = new Set<string>();
  private readonly store?: PluginStateStore;
  private states: PluginStates = {};
  private readonly listeners = new Set<(id: string, event: PluginEvent) => void>();
  private closed = false;

  constructor(private readonly options: PluginHostOptions) {
    if (options.dataDir) {
      this.dataDir = path.resolve(options.dataDir);
      this.store = new PluginStateStore(this.dataDir);
      this.states = this.store.readChanged() ?? {};
    }
    this.discover(options.builtinDir ?? builtinDir, "builtin");
    if (this.dataDir) {
      for (const [id, state] of Object.entries(this.states)) {
        if (!this.reserved.has(id) && state.installMode === "link") this.load(id, state.localDir!, "external");
      }
      this.discover(path.join(this.dataDir, "plugins"), "external");
      for (const [id, state] of Object.entries(this.states)) {
        if (state.installedAt && !this.entries.has(id) && !this.errors.has(id)) this.errors.set(id, "插件目录不存在");
      }
    }
  }

  private discover(root: string, origin: PluginEntry["origin"]) {
    if (!fs.lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      const id = dir.name;
      if (id.startsWith(".")) continue;
      if (origin === "builtin") this.reserved.add(id);
      else if (this.reserved.has(id) || this.states[id]?.installMode === "link") continue;
      if (dir.isDirectory() || dir.isSymbolicLink()) this.load(id, path.join(root, id), origin);
    }
  }

  private load(id: string, dir: string, origin: PluginEntry["origin"]) {
    try {
      const pkg = readPluginPackage(dir, !!this.states[id]?.installedAt || this.states[id]?.installMode === "link");
      if (pkg.manifest.id !== id) throw new Error("插件 ID 与目录或登记记录不一致");
      this.entries.set(id, this.makeEntry(pkg, origin, this.states[id]));
      this.errors.delete(id);
    } catch (error) { this.errors.set(id, String(error)); }
  }

  private makeEntry(pkg: PluginPackage, origin: PluginEntry["origin"], state?: PluginState): PluginEntry {
    const { dir, manifest, code, icon } = pkg;
    const grants = new Set(manifest.permissions.filter(p => state?.grantedPermissions
      ? state.grantedPermissions.includes(p) : origin === "builtin" || !elevated.has(p)));
    return { dir, manifest, code, icon, grants, origin, enabled: state?.enabled ?? manifest.defaultEnabled ?? true, rootDir: "" };
  }

  onChange(fn: (id: string, event: PluginEvent) => void) {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** 在 HTTP 和 CLI 共享数据目录时按注册表版本刷新，回收旧 Worker。 */
  refresh() {
    if (this.closed) return;
    const states = this.store?.readChanged();
    if (!states) return;
    const previous = this.states;
    this.states = states;
    for (const id of new Set([...Object.keys(previous), ...Object.keys(states)])) {
      if (JSON.stringify(previous[id]) === JSON.stringify(states[id])) continue;
      const old = this.entries.get(id);
      old?.runner?.dispose();
      this.entries.delete(id);
      this.errors.delete(id);
      const state = states[id];
      if (this.reserved.has(id)) this.load(id, path.join(this.options.builtinDir ?? builtinDir, id), "builtin");
      else if (state) this.load(id, state.installMode === "link" ? state.localDir! : path.join(this.dataDir!, "plugins", id), "external");
      const entry = this.entries.get(id);
      if (entry && old && state?.installedAt === previous[id]?.installedAt) entry.rootDir = old.rootDir;
      for (const fn of this.listeners) fn(id, "refresh");
    }
  }

  transaction<T>(fn: () => T): T {
    return this.store ? this.store.transaction(fn) : fn();
  }

  private publish(id: string, entry: PluginEntry | undefined, event: PluginEvent, info?: InstallInfo) {
    this.transaction(() => {
      if (this.closed) throw new Error("插件宿主已关闭");
      const old = this.entries.get(id);
      const previous = this.states;
      const next = { ...previous };
      if (entry) {
        next[id] = { ...(info ?? previous[id]), installMode: info?.installMode ?? previous[id]?.installMode ??
          (entry.origin === "builtin" ? "builtin" : "copy"), enabled: entry.enabled,
          grantedPermissions: [...entry.grants], revision: randomUUID() };
      } else delete next[id];
      this.store?.write(next);
      this.states = next;
      if (entry) this.entries.set(id, entry);
      else this.entries.delete(id);
      try {
        for (const fn of this.listeners) fn(id, event);
      } catch (error) {
        if (old) this.entries.set(id, old);
        else this.entries.delete(id);
        this.states = previous;
        this.store?.write(previous);
        for (const fn of this.listeners) fn(id, "refresh");
        throw error;
      }
      this.errors.delete(id);
      old?.runner?.dispose();
    });
  }

  isBuiltin(id: string) { return this.reserved.has(id); }
  installation(id: string) {
    this.refresh();
    const state = this.states[id];
    return state && structuredClone(state);
  }
  install(pkg: PluginPackage, info: InstallInfo) {
    const id = pkg.manifest.id;
    assertPluginId(id);
    if (this.isBuiltin(id)) throw new Error("不能覆盖内置插件");
    const entry = this.makeEntry(pkg, "external");
    this.publish(id, entry, "install", info);
  }
  unregister(id: string) {
    assertPluginId(id);
    if (this.isBuiltin(id)) throw new Error("不能卸载内置插件");
    if (!this.entries.has(id) && !this.states[id]) throw new Error("未知插件");
    this.publish(id, undefined, "remove");
  }
  private requireEntry(id: string) {
    if (this.closed) throw new Error("插件宿主已关闭");
    this.refresh();
    const entry = this.entries.get(id);
    if (!entry) throw new Error(this.errors.get(id) ?? `未知插件：${id}`);
    return entry;
  }

  capabilities(id: string) {
    this.refresh();
    return this.effectiveCapabilities(this.entries.get(id));
  }

  private effectiveCapabilities(entry?: PluginEntry) {
    const caps = structuredClone(entry?.manifest.sourceCapabilities ?? {});
    if (!entry?.grants.has("spawn_cli") && caps.wakeableChannels) {
      caps.wakeableChannels = [];
      caps.supportsCreateConversation = false;
      caps.supportsModelSelection = false;
    }
    if (!entry?.grants.has("edit_client_config")) delete caps.hookProtocol;
    if (!entry?.grants.has("read_sessions")) {
      delete caps.siblingDirs;
      delete caps.attachmentDirs;
      delete caps.clipboardPrefix;
    }
    return caps;
  }

  listPlugins() {
    this.refresh();
    return Array.from(this.entries.values(), entry => {
      const { manifest, enabled, grants, origin } = entry;
      const state = this.states[manifest.id];
      const installMode: PluginInstallMode = origin === "builtin" ? "builtin" : state?.installMode ?? "copy";
      const sourceCapabilities = manifest.kind === "source" ? this.effectiveCapabilities(entry) : undefined;
      return {
        ...structuredClone(manifest), origin, enabled, installMode,
        installedAt: state?.installedAt, sourceSpec: state?.sourceSpec, localDir: state?.localDir,
        grantedPermissions: [...grants], sourceCapabilities,
        capabilities: sourceCapabilities ?? structuredClone(manifest.exporterSpec!),
        iconUrl: `/api/plugins/${manifest.id}/icon.svg`,
      };
    });
  }

  hasPermission(id: string, permission: PluginPermission) {
    return this.isEnabled(id) && !!this.entries.get(id)?.grants.has(permission);
  }
  manifest(id: string) {
    this.refresh();
    const manifest = this.entries.get(id)?.manifest;
    return manifest && structuredClone(manifest);
  }
  collaborators(permission?: PluginPermission) {
    return this.listPlugins().filter(p => p.enabled && p.kind === "source" && p.sourceCapabilities?.supportsCollaboration &&
      (!permission || p.grantedPermissions.includes(permission))).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }
  listErrors() { this.refresh(); return Array.from(this.errors, ([id, error]) => ({ id, error })); }
  isEnabled(id: string) { this.refresh(); return !this.closed && !!this.entries.get(id)?.enabled; }
  getIcon(id: string) { this.refresh(); return this.entries.get(id)?.icon; }
  listExporters() {
    return this.listPlugins().filter(p => p.enabled && p.kind === "exporter").map(p => ({ ...p, ...p.exporterSpec }));
  }

  /** 兼容原有 sources.json，初始化和重新读取时不回写。 */
  configureSource(id: string, enabled: boolean, dir: string) {
    const entry = this.requireEntry(id);
    const rootDir = dir ? path.resolve(dir) : "";
    if (rootDir !== entry.rootDir || !enabled) {
      entry.runner?.dispose();
      entry.runner = undefined;
    }
    entry.enabled = enabled;
    entry.rootDir = rootDir;
  }
  setRootDir(id: string, dir: string) { this.configureSource(id, this.requireEntry(id).enabled, dir); }
  setEnabled(id: string, enabled: boolean) { this.update(id, { enabled }); }
  setPermission(id: string, permission: PluginPermission, enabled: boolean) {
    this.update(id, { grantedPermissions: { [permission]: enabled } });
  }
  update(id: string, patch: PluginPatch) {
    const entry = this.requireEntry(id);
    const { enabled = entry.enabled, grantedPermissions, rootDir = entry.rootDir } = patch;
    if (typeof enabled !== "boolean") throw new Error("启用状态必须是布尔值");
    if (patch.rootDir !== undefined && (entry.manifest.kind !== "source" || typeof rootDir !== "string" ||
        !rootDir.trim() || !fs.statSync(path.resolve(rootDir.trim())).isDirectory())) throw new Error("请提供有效的数据源目录");
    const grants = new Set(entry.grants);
    if (grantedPermissions !== undefined) {
      if (!grantedPermissions || typeof grantedPermissions !== "object") throw new Error("无效的权限设置");
      const full = Array.isArray(grantedPermissions);
      if (full) grants.clear();
      const pairs = full ? grantedPermissions.map(p => [p, true] as const) : Object.entries(grantedPermissions);
      for (const [key, value] of pairs) {
        const p = key as PluginPermission;
        if (!entry.manifest.permissions.includes(p) || typeof value !== "boolean") throw new Error(`插件未声明此权限或值无效：${key}`);
        if (value) grants.add(p);
        else grants.delete(p);
      }
    }
    this.publish(id, { ...entry, enabled, grants, rootDir: rootDir ? path.resolve(rootDir.trim()) : "", runner: undefined }, "update");
  }
  sourceRoot(id: string) { this.refresh(); return this.entries.get(id)?.rootDir ?? ""; }

  reloadPlugin(id: string) {
    assertPluginId(id);
    this.refresh();
    const entry = this.entries.get(id);
    const state = this.states[id];
    if (!entry && !this.errors.has(id) && !state) throw new Error(`未知插件：${id}`);
    const builtin = this.isBuiltin(id);
    const dir = entry?.dir ?? (builtin ? path.join(this.options.builtinDir ?? builtinDir, id) :
      state?.installMode === "link" ? state.localDir! : path.join(this.dataDir!, "plugins", id));
    try {
      const pkg = readPluginPackage(dir, !!state?.installedAt || state?.installMode === "link");
      if (pkg.manifest.id !== id || (entry && pkg.manifest.kind !== entry.manifest.kind)) {
        throw new Error("插件 ID 或类型与原记录不一致");
      }
      const next = this.makeEntry(pkg, builtin ? "builtin" : "external", state);
      if (entry) {
        next.enabled = entry.enabled;
        next.rootDir = entry.rootDir;
        for (const p of entry.manifest.permissions) if (!entry.grants.has(p)) next.grants.delete(p);
        for (const p of entry.grants) if (pkg.manifest.permissions.includes(p)) next.grants.add(p);
      }
      // 启动时文件缺失或清单损坏，修复后重载须从 sources.json 恢复原目录。
      this.publish(id, next, entry ? "update" : "refresh");
    } catch (error) { this.errors.set(id, String(error)); throw error; }
  }

  async invoke<T>(id: string, hook: string, ...args: unknown[]): Promise<T> {
    const entry = this.requireEntry(id);
    if (!entry.enabled) throw new Error(`插件已停用：${id}`);
    if ((entry.manifest.kind === "exporter") !== (hook === "exportConversation")) throw new Error("插件类型不匹配");
    const { log, cli, config, timeout } = this.options;
    entry.runner ??= new PluginRunner(entry.code, {
      manifest: entry.manifest, rootDir: entry.rootDir, grantedPermissions: [...entry.grants], log, cli, config,
    }, timeout);
    if (hook === "readDetail" && !entry.grants.has("live_status")) args[1] = { live: false };
    const result = await entry.runner.invoke<T>(hook, ...args);
    if (hook === "readDetail" && result && !entry.grants.has("live_status")) {
      delete (result as unknown as ConversationDetail).activityState;
      delete (result as unknown as ConversationDetail).lastActivityAt;
    }
    return result;
  }

  async exportConversation(id: string, detail: ConversationDetail, options: Record<string, unknown> = {}) {
    const spec = this.requireEntry(id).manifest.exporterSpec;
    if (!spec) throw new Error("无效的导出插件");
    const defaults = new Map(spec.options?.map(o => [o.key, o.defaultValue]));
    for (const [key, value] of Object.entries(options)) {
      if (!defaults.has(key) || typeof value !== "boolean") throw new Error(`导出选项无效：${key}`);
      defaults.set(key, value);
    }
    const result = await this.invoke<ExportResult>(id, "exportConversation", detail, Object.fromEntries(defaults));
    if (typeof result?.content !== "string" || typeof result.suggestedFilename !== "string" ||
        !result.suggestedFilename.endsWith(spec.fileExtension) || /[<>:"/\\|?*\0-\x1f]/.test(result.suggestedFilename) ||
        result.mimeType !== spec.mimeType) throw new Error("插件导出结果无效");
    return { content: result.content, suggestedFilename: result.suggestedFilename, mimeType: result.mimeType };
  }

  dispose() {
    this.closed = true;
    this.listeners.clear();
    for (const entry of this.entries.values()) entry.runner?.dispose();
  }
}

// 仅用于无服务实例的独立调用和内置清单发现，不扫描用户数据目录。
export const builtinHost = new PluginHost({});
