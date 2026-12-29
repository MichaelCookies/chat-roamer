import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  readThemePackDirectory, writeThemePackBundleToDirectory, type LoadedThemePackBundle,
} from "./theme-pack-fs";

export const SAFE_PACK_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export const PRELOAD_TAG = ".preinstalled";

function destination(root: string, id: string): string {
  if (!SAFE_PACK_ID_RE.test(id)) throw new Error("无效的主题包标识");
  const target = path.resolve(root, id);
  if (path.dirname(target) !== path.resolve(root) || !fs.lstatSync(root).isDirectory()) {
    throw new Error("无效的主题安装目录");
  }
  return target;
}

// 永远不把同名的普通目录或目录联接当成可以覆盖、卸载的包。
export function installedThemeDirectory(root: string, id: string) {
  const targetDir = destination(root, id);
  if (fs.lstatSync(targetDir, { throwIfNoEntry: false })?.isDirectory()) {
    const { assembled } = readThemePackDirectory(targetDir);
    if (assembled.id === id) return { targetDir, kind: assembled.kind };
  }
  throw new Error(`未找到已安装的主题包：${id}`);
}

export function commitThemeBundle(
  root: string, id: string, bundle: LoadedThemePackBundle, origin: "bundled" | "user",
): void {
  const target = destination(root, id);
  if (bundle.assembled.id !== id) throw new Error(`包标识与安装目标不一致：${id}`);
  const existing = fs.lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (origin === "bundled") return; // 首次迁移不覆盖用户已有的同 ID 包
    const previous = installedThemeDirectory(root, id);
    if (previous.kind !== bundle.assembled.kind) {
      throw new Error(`不能用不同类型的包覆盖已安装的主题包：${id}`);
    }
  }
  const stage = fs.mkdtempSync(path.join(root, ".stage-"));
  const backup = path.join(root, `.backup-${randomUUID()}`);
  try {
    writeThemePackBundleToDirectory(stage, bundle);
    if (origin === "bundled") fs.writeFileSync(path.join(stage, PRELOAD_TAG), "");
    if (existing) fs.renameSync(target, backup);
    try {
      fs.renameSync(stage, target);
    } catch (err) {
      // 回滚失败时留下备份，不能在异常清理中再把旧包删掉。
      if (existing && !fs.existsSync(target)) fs.renameSync(backup, target);
      throw err;
    }
    if (existing) fs.rmSync(backup, { recursive: true, force: true });
  } finally {
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
  }
}
