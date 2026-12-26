import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

type Scope = "global" | "workspace";
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const FS_LOCK_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

export function isFsLockError(err: unknown): string | null {
  const code =
    err && typeof err === "object" && "code" in err
      ? String((err as NodeJS.ErrnoException).code ?? "")
      : "";
  return FS_LOCK_CODES.has(code) ? code : null;
}

export class ConfigFileLockError extends Error {
  readonly code = "CLIENT_FILE_LOCKED" as const;
  readonly filePath: string;
  readonly fsCode: string;

  constructor(filePath: string, fsCode: string, message?: string) {
    const reason =
      fsCode === "EACCES" || fsCode === "EPERM"
        ? "文件正被占用或当前账户访问权限受限，请关闭对应软件并检查文件权限后重试"
        : "文件正被目标软件占用，请关闭对应软件后重试";
    super(message || `无法写入配置文件 ${path.basename(filePath)}：${reason}`);
    this.name = "ConfigFileLockError";
    this.filePath = filePath;
    this.fsCode = fsCode;
  }
}

export interface ConfigPlan {
  root: string;
  relative: string;
  mode: Scope;
  writeFile: string;
  exists: boolean;
  preserveInode: boolean;
  before: string;
  after: string;
}

export function configRoot(mode: Scope, workspace: unknown, home: string): string {
  const base = mode === "global" ? home : workspace;
  if (typeof base !== "string" || !path.isAbsolute(base) || /(^|[\\/])\.\.([\\/]|$)/.test(base) ||
      (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(base) || base.slice(2).includes(":")))) {
    throw new Error("请指定已存在的本机绝对路径");
  }
  const stat = fs.statSync(base, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) throw new Error("配置根目录不存在");
  const root = fs.realpathSync(base);
  if (root === path.parse(root).root || (mode === "workspace" && path.relative(root, fs.realpathSync(home)) === "")) {
    throw new Error("配置根目录无效，请检查作用域");
  }
  return root;
}

function resolveConfigTarget(root: string, relativeParts: string[]) {
  const relative = relativeParts.join("/");
  let currentDir = root;
  for (let i = 0; i < relativeParts.length; i++) {
    const part = relativeParts[i];
    const candidate = path.join(currentDir, part);
    const lstat = fs.lstatSync(candidate, { throwIfNoEntry: false });
    if (!lstat) {
      return {
        writeFile: path.join(candidate, ...relativeParts.slice(i + 1)),
        exists: false,
        preserveInode: false,
      };
    }
    let realPath: string;
    try {
      realPath = fs.realpathSync(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (lstat.isSymbolicLink() && (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")) {
        throw new Error(`${relative}：${part} 是悬空符号链接或存在循环引用`);
      }
      throw new Error(`${relative}：无法解析 ${part} 的真实路径（${code}）`);
    }
    const realStat = fs.statSync(realPath);
    if (i < relativeParts.length - 1) {
      if (!realStat.isDirectory()) throw new Error(`${relative}：${part} 应为目录`);
      currentDir = realPath;
      continue;
    }
    if (!realStat.isFile()) throw new Error(`${relative}：目标必须是普通文件`);
    if (realStat.size > MAX_CONFIG_BYTES) throw new Error(`${relative}：文件超过 4 MB`);
    return {
      writeFile: realPath,
      exists: true,
      preserveInode: realStat.nlink > 1,
    };
  }
  throw new Error(`${relative}：无效的配置路径`);
}

function readUtf8File(filePath: string, relative: string): string {
  const bytes = fs.readFileSync(filePath);
  if (bytes.byteLength > MAX_CONFIG_BYTES) throw new Error(`${relative}：文件超过 4 MB`);
  if (!isUtf8(bytes)) throw new Error(`${relative}：文件不是有效的 UTF-8`);
  return bytes.toString("utf8");
}

function overwriteInPlace(filePath: string, text: string) {
  let fd: number;
  try {
    fd = fs.openSync(filePath, "r+");
  } catch (err) {
    const lockCode = isFsLockError(err);
    if (lockCode) throw new ConfigFileLockError(filePath, lockCode);
    throw err;
  }
  try {
    const bytes = Buffer.from(text, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
      if (written === 0) throw new Error("原地写入未完成");
      offset += written;
    }
    fs.ftruncateSync(fd, bytes.length);
    fs.fsyncSync(fd);
  } catch (err) {
    const lockCode = isFsLockError(err);
    if (lockCode) throw new ConfigFileLockError(filePath, lockCode);
    throw err;
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomic(filePath: string, text: string) {
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: "wx", mode: 0o600, encoding: "utf8" });
    fs.renameSync(tmp, filePath);
  } catch (err) {
    const lockCode = isFsLockError(err);
    if (lockCode) throw new ConfigFileLockError(filePath, lockCode);
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export function planConfig(root: string, relative: string, mode: Scope): ConfigPlan {
  const parts = relative.split("/");
  if (!parts.every(segment => /^(?!.*\.\.)(?!.*\.$)[a-z0-9._-]+$/i.test(segment))) {
    throw new Error("配置相对路径无效");
  }
  const target = resolveConfigTarget(root, parts);
  const before = target.exists ? readUtf8File(target.writeFile, relative) : "";
  return { root, relative, mode, ...target, before, after: before };
}

export function configRevision(action: string, plans: ConfigPlan[]) {
  return createHash("sha256").update(JSON.stringify([action, plans])).digest("hex");
}

export function commitPlans(
  plans: ConfigPlan[],
  options?: { backupDir?: string },
) {
  const seenFiles = new Set<string>();
  for (const p of plans) {
    if (Buffer.byteLength(p.after, "utf8") > MAX_CONFIG_BYTES) {
      throw new Error(`${p.relative}：合并后的文件超过 4 MB`);
    }
    if (seenFiles.has(p.writeFile)) {
      throw new Error(`${p.relative}：多个配置路径指向同一文件，拒绝重复写入`);
    }
    seenFiles.add(p.writeFile);
  }

  const changed = plans.filter((p) => p.before !== p.after);
  for (const p of changed) {
    const current = resolveConfigTarget(p.root, p.relative.split("/"));
    const currentText = current.exists ? readUtf8File(current.writeFile, p.relative) : "";
    if (current.writeFile !== p.writeFile || current.exists !== p.exists || currentText !== p.before) {
      throw new Error(`${p.relative}：配置内容或链接已变化，请重新预览`);
    }
  }

  const isolatedBackupDir = options?.backupDir?.trim()
    ? path.resolve(options.backupDir.trim())
    : undefined;
  if (isolatedBackupDir && changed.some((p) => p.exists)) {
    fs.mkdirSync(isolatedBackupDir, { recursive: true });
  }

  const backups = new Map<string, string>();
  for (const p of changed) {
    if (!p.exists) {
      fs.mkdirSync(path.dirname(p.writeFile), { recursive: true });
    } else {
      const flatName = p.relative.replace(/[\\/]+/g, "__");
      const backup = isolatedBackupDir
        ? path.join(isolatedBackupDir, `${flatName}.bak`)
        : `${p.writeFile}.chat-roamer.bak`;
      writeAtomic(backup, p.before);
      backups.set(p.relative, backup);
    }
    if (p.preserveInode) overwriteInPlace(p.writeFile, p.after);
    else writeAtomic(p.writeFile, p.after);
  }
  return backups;
}
