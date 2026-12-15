import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
type Scope = "global" | "workspace";
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
export function configRoot(mode: Scope, workspace: unknown, home: string) {
  const base = mode === "global" ? home : workspace;
  if (typeof base !== "string" || !path.isAbsolute(base) || /(^|[\\/])\.\.([\\/]|$)/.test(base) ||
      (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(base) || base.slice(2).includes(":")))) {
    throw new Error("请指定已存在的本机绝对路径");
  }
  const stat = fs.lstatSync(base, { throwIfNoEntry: false });
  if (!stat) throw new Error("配置根目录不存在");
  if (mode === "workspace" && stat.isSymbolicLink()) throw new Error("拒绝使用链接作为工作区目录");
  const root = fs.realpathSync.native(base);
  if (!fs.statSync(root).isDirectory() || root === path.parse(root).root ||
      (mode === "workspace" && path.relative(root, home) === "")) throw new Error("配置根目录无效，请检查作用域");
  return root;
}

function fileId(stat: fs.BigIntStats) {
  return `${stat.dev}:${stat.ino}`;
}

function sameFileId(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return a === b;
  if (a === b) return true;
  if (process.platform !== "win32") return false;
  const [devA, inoA] = a.split(":");
  const [devB, inoB] = b.split(":");
  return inoA !== undefined && inoA === inoB && (devA === "0" || devB === "0");
}

// 每层都从已经验证过的真实目录继续解析，包括尚未创建文件的父目录。
function resolveSafeConfigTarget(root: string, relativeParts: string[], mode: Scope) {
  const relative = relativeParts.join("/");
  let writeFile = root;
  let identity: string | undefined;
  let preserveInode = false;
  for (const [i, part] of relativeParts.entries()) {
    const candidate = path.join(writeFile, part);
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false, bigint: true });
    if (!stat) {
      writeFile = path.join(candidate, ...relativeParts.slice(i + 1));
      break;
    }
    if (mode === "workspace" && stat.isSymbolicLink()) {
      throw new Error(`${relative}：拒绝工作区符号链接或目录联接（${part}）`);
    }
    try {
      writeFile = fs.realpathSync.native(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (stat.isSymbolicLink() && (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")) {
        throw new Error(`${relative}：${part} 是悬空符号链接或存在循环引用`);
      }
      throw new Error(`${relative}：无法解析 ${part} 的真实路径（${code}）`);
    }
    if (mode === "workspace" && path.relative(candidate, writeFile)) {
      throw new Error(`${relative}：拒绝工作区路径重定向（${part}）`);
    }
    const rel = path.relative(root, writeFile);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`${relative}：拒绝指向用户主目录外的链接（${part}）`);
    }
    const real = fs.lstatSync(writeFile, { bigint: true });
    if (i < relativeParts.length - 1) {
      if (!real.isDirectory()) throw new Error(`${relative}：${part} 应为目录`);
      continue;
    }
    if (!real.isFile()) throw new Error(`${relative}：目标必须是普通文件`);
    if (real.size > MAX_CONFIG_BYTES) throw new Error(`${relative}：文件超过 4 MB`);
    preserveInode = real.nlink > 1n;
    if (mode === "workspace" && preserveInode) throw new Error(`${relative}：拒绝工作区硬链接`);
    identity = fileId(real);
  }
  return { root, relative, mode, writeFile, identity, preserveInode };
}

type ConfigTarget = ReturnType<typeof resolveSafeConfigTarget>;
export type ConfigPlan = ConfigTarget & { before: string; after: string };

function changedError(target: ConfigTarget) {
  return new Error(`${target.relative}：配置内容或链接已变化，请重新预览`);
}

function verifyTarget(target: ConfigTarget) {
  const current = resolveSafeConfigTarget(target.root, target.relative.split("/"), target.mode);
  if (target.writeFile !== current.writeFile || !sameFileId(target.identity, current.identity) ||
      target.preserveInode !== current.preserveInode) throw changedError(target);
}

function readDescriptor(target: ConfigTarget, fd: number): string {
  const stat = fs.fstatSync(fd, { bigint: true });
  if (!stat.isFile() || !sameFileId(fileId(stat), target.identity) || (stat.nlink > 1n) !== target.preserveInode) {
    throw changedError(target);
  }
  if (stat.size > MAX_CONFIG_BYTES) throw new Error(`${target.relative}：文件超过 4 MB`);
  const bytes = fs.readFileSync(fd);
  if (!isUtf8(bytes)) throw new Error(`${target.relative}：文件不是有效的 UTF-8`);
  return bytes.toString("utf8");
}

function readConfig(target: ConfigTarget): string {
  if (!target.identity) return "";
  const fd = fs.openSync(target.writeFile, "r");
  try { return readDescriptor(target, fd); }
  finally { fs.closeSync(fd); }
}

export function planConfig(root: string, relative: string, mode: Scope): ConfigPlan {
  if (!relative.split("/").every(segment => /^(?!.*\.\.)(?!.*\.$)[a-z0-9._-]+$/i.test(segment))) throw new Error("配置相对路径无效");
  const target = resolveSafeConfigTarget(root, relative.split("/"), mode);
  const before = readConfig(target);
  return { ...target, before, after: before };
}

// 硬链接共享同一个文件。写入和恢复都固定在同一描述符上，短写时继续写完。
function overwriteInPlace(fd: number, text: string) {
  const bytes = Buffer.from(text);
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (written === 0) throw new Error("原地写入未完成");
    offset += written;
  }
  fs.ftruncateSync(fd, bytes.length);
  fs.fsyncSync(fd);
}

function commitConfigFile(plan: ConfigPlan): string {
  const { writeFile, before, after } = plan;
  verifyTarget(plan);
  if (plan.preserveInode) {
    const fd = fs.openSync(writeFile, "r+");
    try {
      if (readDescriptor(plan, fd) !== before) throw changedError(plan);
      try {
        overwriteInPlace(fd, after);
      } catch (err) {
        // 当前文件可能仅写了一部分，此时尚未进入外层的已提交列表。
        try {
          overwriteInPlace(fd, before);
        } catch (restoreError) {
          throw new Error(`${plan.relative}：原地写入失败，未能恢复原文，请核对同目录备份`, { cause: restoreError });
        }
        throw err;
      }
      return plan.identity!;
    } finally { fs.closeSync(fd); }
  }
  const tmp = `${writeFile}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    let identity: string;
    try {
      fs.writeFileSync(fd, after);
      identity = fileId(fs.fstatSync(fd, { bigint: true }));
    } finally { fs.closeSync(fd); }
    verifyTarget(plan);
    if (readConfig(plan) !== before) throw changedError(plan);
    fs.renameSync(tmp, writeFile);
    return identity;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function configRevision(action: string, plans: ConfigPlan[]) {
  return createHash("sha256").update(JSON.stringify([action, plans])).digest("hex");
}

export function commitPlans(plans: ConfigPlan[]) {
  for (const [i, p] of plans.entries()) {
    verifyTarget(p);
    if (Buffer.byteLength(p.after) > MAX_CONFIG_BYTES) throw new Error(`${p.relative}：合并后的文件超过 4 MB`);
    if (plans.slice(0, i).some((other) => other.writeFile === p.writeFile ||
        (p.identity && sameFileId(other.identity, p.identity) &&
          path.parse(other.writeFile).root.toLowerCase() === path.parse(p.writeFile).root.toLowerCase()))) {
      throw new Error(`${p.relative}：多个配置路径指向同一文件，拒绝重复写入`);
    }
  }
  const changed = plans.filter((p) => p.before !== p.after);
  const backups = new Map<string, string>();
  // 先完成整批预检和备份，再替换任何配置文件。
  for (const p of changed) {
    if (!p.identity) {
      verifyTarget(p);
      fs.mkdirSync(path.dirname(p.writeFile), { recursive: true });
    }
    verifyTarget(p);
    if (readConfig(p) !== p.before) throw changedError(p);
    if (p.identity) {
      const backup = `${p.writeFile}.chat-roamer.${Date.now()}-${randomUUID()}.bak`;
      fs.writeFileSync(backup, p.before, { flag: "wx", mode: 0o600 });
      backups.set(p.relative, backup);
    }
  }
  const committed: Array<{ plan: ConfigPlan; identity: string }> = [];
  try {
    for (const plan of changed) {
      const identity = commitConfigFile(plan);
      committed.push({ plan, identity });
    }
  } catch (err) {
    const failures: string[] = [];
    for (const { plan, identity } of committed.reverse()) {
      const reverse = { ...plan, identity, before: plan.after, after: plan.before };
      try {
        if (plan.identity) commitConfigFile(reverse);
        else {
          verifyTarget(reverse);
          if (readConfig(reverse) !== reverse.before) throw changedError(reverse);
          fs.unlinkSync(reverse.writeFile);
        }
      } catch { failures.push(plan.relative); }
    }
    if (failures.length) throw new Error(`提交失败，以下文件未能自动恢复，请核对备份：${failures.join("、")}`, { cause: err });
    throw err;
  }
  return backups;
}
