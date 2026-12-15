import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { assertPluginId } from "./plugin-package";
import { permissions, type PluginPermission } from "./plugin-manifest";
import type { PluginInstallMode } from "../shared/types";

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

// 管理操作要先落盘，再发布新的 Worker 与来源。短同步事务避免同一进程内重入。
export function writeAtomicJson(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function fingerprint(file: string) {
  const st = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!st) return "";
  if (!st.isFile()) throw new Error("插件注册表不是普通文件");
  return `${st.ino}:${st.mtimeNs}:${st.size}`;
}

export class PluginStateStore {
  private stamp?: string;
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
    this.stamp = stamp;
    return doc.plugins;
  }

  // 同步临界区覆盖目录替换、注册表与来源配置。网络下载、包校验均在锁外完成。
  transaction<T>(fn: () => T): T {
    if (this.locked) return fn();
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const lock = `${this.file}.lock`;
    const token = `${process.pid}:${randomUUID()}`;
    const existing = fingerprint(lock);
    if (existing) {
      const pid = Number(fs.readFileSync(lock, "utf8").split(":")[0]);
      let stale = false;
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); }
        catch (error) { stale = (error as NodeJS.ErrnoException).code === "ESRCH"; }
      } else stale = Date.now() - fs.statSync(lock).mtimeMs > 120_000;
      if (stale && fingerprint(lock) === existing) fs.unlinkSync(lock);
    }
    fs.writeFileSync(lock, token, { flag: "wx", mode: 0o600 });
    this.locked = true;
    try {
      return fn();
    } finally {
      this.locked = false;
      try { if (fs.readFileSync(lock, "utf8") === token) fs.unlinkSync(lock); }
      catch { /* 不能因解锁失败回滚已提交的目录。下次操作会检查残留锁的所有者。 */ }
    }
  }

  write(plugins: PluginStates) {
    if (!this.locked || fingerprint(this.file) !== this.stamp) throw new Error("插件设置已由其他进程更新，请重试");
    writeAtomicJson(this.file, { version: 1, plugins });
    this.stamp = fingerprint(this.file);
  }
}
