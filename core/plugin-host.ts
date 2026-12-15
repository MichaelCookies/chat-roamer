import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_PLUGIN_ICON, sanitizePluginSvg, validatePluginManifest, type PluginManifest, type PluginPermission } from "./plugin-manifest";
import { PluginRunner } from "./plugin-runner";
import type { ToolboxOptions } from "./plugin-toolbox";
import type { ConversationDetail } from "../shared/types";

export interface PluginHostOptions extends Pick<ToolboxOptions, "cli" | "config" | "log"> {
  dataDir?: string;
  builtinDir?: string;
  timeout?: number;
}

interface PluginEntry {
  dir: string;
  origin: "builtin" | "external";
  manifest: PluginManifest;
  code: string;
  icon: string;
  enabled: boolean;
  grants: Set<PluginPermission>;
  rootDir: string;
  runner?: PluginRunner;
}

export interface ExportResult { content: string; suggestedFilename: string; mimeType: string }

const builtinDir = fileURLToPath(new URL(import.meta.url.endsWith(".ts") ? "../dist/plugins/" : "../plugins/", import.meta.url));
const elevated = new Set<PluginPermission>(["spawn_cli", "edit_client_config"]);
const limits = { "manifest.json": 64, "icon.svg": 128, "main.js": 2048 };
function readPackageFile(dir: string, name: keyof typeof limits) {
  const file = path.join(dir, name);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > limits[name] * 1024 || !fs.lstatSync(dir).isDirectory()) {
    throw new Error(`插件文件无效或超过限制：${name}`);
  }
  return fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
}

/** 发现时仅读静态资源。目录由宿主选择，清单的 defaultDirHint 不授予磁盘访问权。 */
export class PluginHost {
  private readonly entries = new Map<string, PluginEntry>();
  private readonly errors = new Map<string, string>();
  private closed = false;

  constructor(private readonly options: PluginHostOptions) {
    this.discover(options.builtinDir ?? builtinDir, "builtin");
    if (options.dataDir) this.discover(path.join(options.dataDir, "plugins"), "external");
  }

  private discover(root: string, origin: PluginEntry["origin"]) {
    if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return;
    for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
      const id = dir.name;
      if (this.entries.has(id) || this.errors.has(id)) continue;
      try {
        if (!dir.isDirectory()) {
          if (dir.isSymbolicLink()) throw new Error("插件目录不能为链接");
          continue;
        }
        this.register(path.join(root, id), origin);
      } catch (error) { this.errors.set(id, String(error)); }
    }
  }

  private register(dir: string, origin: PluginEntry["origin"], old?: PluginEntry) {
    const manifest = validatePluginManifest(JSON.parse(readPackageFile(dir, "manifest.json")));
    if (path.basename(dir) !== manifest.id || (old && manifest.kind !== old.manifest.kind)) {
      throw new Error("插件 ID 与目录或原类型不一致");
    }
    const code = readPackageFile(dir, "main.js");
    let icon = DEFAULT_PLUGIN_ICON;
    try { icon = sanitizePluginSvg(readPackageFile(dir, "icon.svg")) ?? icon; }
    catch { /* 图标异常时保留默认静态图标 */ }
    const grants = new Set(manifest.permissions.filter(p => old?.manifest.permissions.includes(p)
      ? old.grants.has(p) : origin === "builtin" || !elevated.has(p)));
    this.entries.set(manifest.id, {
      dir, origin, manifest, code, icon, grants,
      enabled: old?.enabled ?? manifest.defaultEnabled ?? true,
      rootDir: old?.rootDir ?? "",
    });
    this.errors.delete(manifest.id);
  }

  private requireEntry(id: string) {
    if (this.closed) throw new Error("插件宿主已关闭");
    const entry = this.entries.get(id);
    if (!entry) throw new Error(this.errors.get(id) ?? `未知插件：${id}`);
    return entry;
  }

  capabilities(id: string) {
    const entry = this.entries.get(id);
    const caps = structuredClone(entry?.manifest.sourceCapabilities ?? {});
    if (!entry?.grants.has("spawn_cli") && caps.wakeableChannels) caps.wakeableChannels = [];
    if (!entry?.grants.has("edit_client_config")) delete caps.hookProtocol;
    return caps;
  }

  listPlugins() {
    return Array.from(this.entries.values(), ({ manifest, enabled, grants, origin }) => ({
      ...structuredClone(manifest), origin, enabled, grantedPermissions: [...grants],
      capabilities: manifest.kind === "source" ? this.capabilities(manifest.id) : structuredClone(manifest.exporterSpec!),
      iconUrl: `/api/plugins/${manifest.id}/icon.svg`,
    }));
  }

  hasPermission(id: string, permission: PluginPermission) {
    return this.isEnabled(id) && !!this.entries.get(id)?.grants.has(permission);
  }

  manifest(id: string) {
    const manifest = this.entries.get(id)?.manifest;
    return manifest && structuredClone(manifest);
  }

  collaborators(permission?: PluginPermission) {
    return this.listPlugins().filter(p => p.enabled && p.kind === "source" && p.sourceCapabilities?.supportsCollaboration &&
      (!permission || p.grantedPermissions.includes(permission))).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
  }

  listErrors() { return Array.from(this.errors, ([id, error]) => ({ id, error })); }
  isEnabled(id: string) { return !this.closed && !!this.entries.get(id)?.enabled; }
  getIcon(id: string) { return this.entries.get(id)?.icon; }
  listExporters() {
    return this.listPlugins().filter(p => p.enabled && p.kind === "exporter").map(p => ({ ...p, ...p.exporterSpec }));
  }

  private reset(entry: PluginEntry) {
    entry.runner?.dispose();
    entry.runner = undefined;
  }

  setEnabled(id: string, enabled: boolean) {
    const entry = this.requireEntry(id);
    entry.enabled = enabled;
    if (!enabled) this.reset(entry);
  }

  setRootDir(id: string, dir: string) {
    const entry = this.requireEntry(id);
    const rootDir = dir ? path.resolve(dir) : "";
    if (rootDir === entry.rootDir) return;
    this.reset(entry);
    entry.rootDir = rootDir;
  }

  setPermission(id: string, permission: PluginPermission, enabled: boolean) {
    const entry = this.requireEntry(id);
    if (!entry.manifest.permissions.includes(permission)) throw new Error("插件未声明此权限");
    if (entry.grants.has(permission) === enabled) return;
    this.reset(entry);
    if (enabled) entry.grants.add(permission);
    else entry.grants.delete(permission);
  }

  reloadPlugin(id: string) {
    const entry = this.requireEntry(id);
    // 静态校验通过后再切换。失败时继续使用同一份已校验的清单与代码快照。
    try { this.register(entry.dir, entry.origin, entry); }
    catch (error) {
      this.errors.set(id, String(error));
      throw error;
    }
    this.reset(entry);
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
    for (const entry of this.entries.values()) this.reset(entry);
  }
}

// 仅用于无服务实例的独立调用和内置清单发现，不扫描用户数据目录。
export const builtinHost = new PluginHost({});
