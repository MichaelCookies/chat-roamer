import fs from "node:fs";
import path from "node:path";
import { writeAtomicJsonSync } from "./atomic-json-store";
import { assertPluginId } from "./plugin-package";
import { permissions, type PluginPermission } from "./plugin-manifest";
import type { PluginInstallMode } from "../shared/types";

export { writeAtomicJsonSync as writeAtomicJson };

export interface PluginState {
  enabled?: boolean;
  grantedPermissions?: PluginPermission[];
  installMode?: PluginInstallMode;
  localDir?: string;
  sourceSpec?: string;
  installedAt?: string;
  revision?: string;
}
export type PluginStates = Record<string, PluginState>;

function fingerprint(file: string) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st) return "";
  if (!st.isFile()) throw new Error("插件注册表不是普通文件");
  return `${st.mtimeMs}:${st.size}`;
}

export class PluginStateStore {
  private stamp?: string;
  private preloadedIds?: Set<string>;
  private locked = false;
  private readonly file: string;
  constructor(dataDir: string) { this.file = path.join(dataDir, "plugins-registry.json"); }

  readChanged(): PluginStates | undefined {
    const stamp = fingerprint(this.file);
    if (stamp === this.stamp) return;
    const doc = stamp ? JSON.parse(fs.readFileSync(this.file, "utf8")) : { version: 1, plugins: {} };
    if (doc?.version !== 1 || !doc.plugins || typeof doc.plugins !== "object" || Array.isArray(doc.plugins)) throw new Error("插件注册表损坏");
    for (const [id, item] of Object.entries(doc.plugins as PluginStates)) {
      assertPluginId(id);
      if (!item || typeof item !== "object" || Array.isArray(item) ||
          (item.enabled !== undefined && typeof item.enabled !== "boolean") ||
          (item.installMode !== undefined && !["builtin", "link", "copy", "github"].includes(item.installMode)) ||
          [item.sourceSpec, item.localDir, item.installedAt, item.revision].some(v => v !== undefined && typeof v !== "string") ||
          (item.installMode === "link" && (typeof item.localDir !== "string" || !path.isAbsolute(item.localDir))) ||
          (item.grantedPermissions !== undefined && (!Array.isArray(item.grantedPermissions) ||
            item.grantedPermissions.some(p => !permissions.includes(p))))) throw new Error(`插件注册记录无效：${id}`);
    }
    if (doc.preloadedIds !== undefined) {
      if (!Array.isArray(doc.preloadedIds)) throw new Error("插件预装清单损坏");
      for (const id of doc.preloadedIds) {
        if (typeof id !== "string") throw new Error("插件预装清单损坏");
        assertPluginId(id);
      }
    }
    this.preloadedIds = doc.preloadedIds === undefined ? undefined : new Set(doc.preloadedIds);
    this.stamp = stamp;
    return doc.plugins;
  }

  // 首次登记与卸载共用同一个原子文件。空清单也必须记住；升级不补装。
  // preloadedIds 只用于隔离同名的未登记目录，绝不据此给外部脚本授权。
  initialize(discover: () => string[]): PluginStates {
    return this.transaction(() => {
      const states = this.readChanged() ?? {};
      if (this.preloadedIds) return states;
      const preloads = new Set(discover());
      for (const [id, state] of Object.entries(states)) {
        if (state.installMode === "builtin") preloads.add(id);
      }
      for (const id of preloads) {
        if (!states[id]?.installMode) states[id] = { ...states[id], installMode: "builtin" };
      }
      this.preloadedIds = preloads;
      try {
        this.write(states);
      } catch (error) {
        // CLI 与桌面端同时首次启动时，已有的成功登记优先。
        const current = this.readChanged();
        if (current && this.preloadedIds) return current;
        throw error;
      }
      return states;
    });
  }

  wasPreloaded(id: string) { return this.preloadedIds?.has(id) ?? false; }

  transaction<T>(fn: () => T): T {
    if (this.locked) return fn();
    this.locked = true;
    try { return fn(); }
    finally { this.locked = false; }
  }

  write(plugins: PluginStates) {
    if (!this.locked || fingerprint(this.file) !== this.stamp) throw new Error("插件设置已由其他进程更新，请重试");
    writeAtomicJsonSync(this.file, { version: 1, preloadedIds: [...(this.preloadedIds ?? [])], plugins });
    this.stamp = fingerprint(this.file);
  }
}
