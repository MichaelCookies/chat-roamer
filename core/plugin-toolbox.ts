import { constants, promises as fs } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PluginManifest, PluginPermission } from "./plugin-manifest";
import { SearchIndex } from "./search-index";

export interface SandboxedFileStat {
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
  stamp: string;
}

export interface SandboxedFsApi {
  /** 读取相对 rootDir 的子目录名列表（禁止 ../ 逃逸与越界软链） */
  entries(relPath?: string): Promise<Array<{ name: string; isFile: boolean; isDirectory: boolean }>>;
  readdir(relPath?: string): Promise<string[]>;
  stat(relPath: string): Promise<SandboxedFileStat | null>;
  readText(relPath: string, maxBytes?: number): Promise<string>;
  readBytes(relPath: string, offset: number, length: number): Promise<Uint8Array>;
  readTailLines(relPath: string, maxLines: number, maxBytes?: number): Promise<string[]>;
}

export interface SandboxedSqliteApi {
  beginWatch(rel: string): Promise<number>;
  endWatch(token: number): Promise<boolean>;
  /** 在 rootDir 内以只读模式打开 SQLite，物化结果数组后立即在 finally 关闭句柄 */
  queryReadOnly<T = Record<string, unknown>>(
    dbRelPath: string,
    sql: string,
    params?: Array<string | number | null>,
  ): Promise<T[]>;
}

export interface SandboxedSearchIndexApi {
  /** 委托宿主管理该插件的 FTS5 增量索引与缓存（无需插件自建 SQLite 写入） */
  upsertDocuments(docs: Array<{ id: string; stamp: string; title: string; body: string }>): Promise<void>;
  removeMissingIds(validIds: string[]): Promise<void>;
  search(query: string, limit?: number): Promise<Array<{ id: string; rank: number }>>;
}

export interface WakeCliPlan {
  commandKey: string;
  args: string[];
  stdinText?: string;
  errors?: Array<{ contains: string; message: string }>;
}

export interface CreateCliPlan {
  commandKey: string;
  args: string[];
  stdinText?: string;
  preallocatedConversationId?: string;
  parseConversationIdMode?: "codex_jsonl" | "claude_stream_json" | "agy_stdout";
  errors?: Array<{ contains: string; message: string }>;
}

export interface CliQueryRequest {
  commandKey: string;
  args: string[];
  stdinMessages?: string[];
  stopOnJsonId?: number | string;
  timeoutMs?: number;
}

export interface CliQueryResult {
  ok: boolean;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export interface SandboxedCliApi {
  probeAvailable(commandKey: string): Promise<{ available: boolean; hint?: string }>;
  queryCli?(request: CliQueryRequest): Promise<CliQueryResult>;
}

export interface ConfigPatchIntent {
  relPath: string;
  afterText: string;
  snippet: string;
  diff: string;
}

export interface SandboxedConfigApi {
  inspectUserHomeFile(relPath: string): Promise<{ exists: boolean; content?: string }>;
}

export interface PluginContext {
  readonly pluginId: string;
  readonly manifest: PluginManifest;
  readonly rootDir: string;
  readonly extraRoots?: Record<string, { fs: SandboxedFsApi; sqlite: SandboxedSqliteApi }>;
  readonly fs?: SandboxedFsApi;
  readonly sqlite?: SandboxedSqliteApi;
  readonly searchIndex?: SandboxedSearchIndexApi;
  readonly cli?: SandboxedCliApi;
  readonly config?: SandboxedConfigApi;
  readonly envHints: { platform: NodeJS.Platform; hasWorkspace: boolean };
  log(level: "info" | "warn" | "error", message: string): void;
}

export interface ToolboxOptions {
  manifest: PluginManifest;
  rootDir: string;
  grantedPermissions: PluginPermission[];
  cli?: SandboxedCliApi;
  config?: SandboxedConfigApi;
  log?: PluginContext["log"];
}

const MAX_BYTES = 64 * 1024 * 1024;
function size(value: number, max = MAX_BYTES) {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) throw new Error("读取范围无效");
  return value;
}

export function scopedFiles(rootDir: string, sibling = false) {
  const root = path.resolve(rootDir);
  const outside = () => new Error("不允许访问对话根目录以外的路径");
  let realRoot: string | undefined;
  async function resolve(rel: string) {
    if (typeof rel !== "string" || /[\0:]/.test(rel) || path.win32.isAbsolute(rel) ||
        rel.split(/[\\/]/).includes("..")) throw outside();
    if (!realRoot) {
      const actual = await fs.realpath(root);
      if (sibling && ((await fs.lstat(root)).isSymbolicLink() ||
          path.relative(await fs.realpath(path.dirname(root)), actual) !== path.basename(root))) throw outside();
      realRoot = actual;
    }
    const file = await fs.realpath(path.resolve(realRoot, rel));
    const diff = path.relative(realRoot, file);
    if (diff === ".." || diff.startsWith(`..${path.sep}`) || path.isAbsolute(diff)) throw outside();
    return file;
  }
  async function read(rel: string, offset: number | null, length: number, full = false) {
    size(length);
    if (offset !== null) size(offset, Number.MAX_SAFE_INTEGER);
    const file = await resolve(rel);
    const expected = await fs.stat(file, { bigint: true });
    if (!expected.isFile()) throw new Error("需要普通文件");
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const opened = await handle.stat({ bigint: true });
      // Windows 的部分 libuv 版本在路径 stat 时返回 dev=0，而 fstat 返回真实卷号。
      const unknownVolume = process.platform === "win32" && expected.dev === 0n;
      if ((!unknownVolume && opened.dev !== expected.dev) || opened.ino !== expected.ino ||
          opened.birthtimeNs !== expected.birthtimeNs || await resolve(rel) !== file) throw outside();
      const stat = await handle.stat();
      if (!stat.isFile() || (full && stat.size > length)) throw new Error("文件过大或不是普通文件");
      const start = offset ?? Math.max(0, stat.size - length);
      const bytes = Buffer.alloc(Math.max(0, Math.min(length, stat.size - start)));
      let used = 0;
      while (used < bytes.length) {
        const { bytesRead } = await handle.read(bytes, used, bytes.length - used, start + used);
        if (!bytesRead) break;
        used += bytesRead;
      }
      return bytes.subarray(0, used);
    } finally { await handle.close(); }
  }
  const files: SandboxedFsApi = {
    async entries(rel = "") {
      return (await fs.readdir(await resolve(rel), { withFileTypes: true })).map(entry => ({
        name: entry.name, isDirectory: entry.isDirectory(), isFile: entry.isFile(),
      }));
    },
    async readdir(rel = "") { return fs.readdir(await resolve(rel)); },
    async stat(rel) {
      try {
        const stat = await fs.stat(await resolve(rel), { bigint: true });
        return { isFile: stat.isFile(), isDirectory: stat.isDirectory(), size: Number(stat.size),
          mtimeMs: Number(stat.mtimeNs) / 1e6, stamp: `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}` };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    async readText(rel, maxBytes = MAX_BYTES) { return (await read(rel, 0, maxBytes, true)).toString("utf8"); },
    async readBytes(rel, offset, length) { return new Uint8Array(await read(rel, offset, length)); },
    async readTailLines(rel, maxLines, maxBytes = 1024 * 1024) {
      if (!size(maxLines)) return [];
      const text = (await read(rel, null, maxBytes)).toString("utf8");
      return text ? text.replace(/\r?\n$/, "").split(/\r?\n/).slice(-maxLines) : [];
    },
  };
  async function database(rel: string) {
      const file = await resolve(rel);
      if (!(await fs.stat(file)).isFile()) throw new Error("需要普通数据库文件");
      // SQLite 可能自动打开同名 WAL、共享内存和日志文件，禁止通过这些文件间接跟随链接。
      for (const suffix of ["-wal", "-shm", "-journal"]) {
        try {
          if (!(await fs.lstat(file + suffix)).isFile()) throw outside();
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      if (await resolve(rel) !== file) throw outside();
      return new DatabaseSync(file, { readOnly: true, allowExtension: false });
  }
  const watches = new Map<number, { db: DatabaseSync; version: unknown }>();
  let sequence = 0;
  const sqlite: SandboxedSqliteApi = {
    async beginWatch(rel) {
      const db = await database(rel);
      try {
        if (watches.size >= 8) throw new Error("观察连接超限");
        const version = db.prepare("PRAGMA data_version").get()?.data_version;
        watches.set(++sequence, { db, version });
        return sequence;
      } catch (error) { db.close(); throw error; }
    },
    async endWatch(token) {
      const watch = watches.get(token);
      if (!watch) return true;
      watches.delete(token);
      try { return watch.db.prepare("PRAGMA data_version").get()?.data_version !== watch.version; }
      finally { watch.db.close(); }
    },
    async queryReadOnly<T>(rel: string, sql: string, params: (string | number | null)[] = []) {
      // readOnly 仅保护主库。只接受单条 SELECT，额外阻断 ATTACH、文件操作及扩展加载。
      if (typeof sql !== "string" || !/^\s*SELECT\b/i.test(sql) || /[;\0]|\b(?:load_extension|readfile|writefile|pragma_\w+)\b/i.test(sql) ||
          !Array.isArray(params) || params.some(p => p !== null && typeof p !== "string" && typeof p !== "number")) {
        throw new Error("仅允许只读 SELECT 查询");
      }
      const db = await database(rel);
      try {
        db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
        return db.prepare(sql).all(...params) as T[];
      } finally { db.close(); }
    },
  };
  return { fs: files, sqlite, dispose() {
    for (const { db } of watches.values()) { try { db.close(); } catch { /* 隔离单个关闭异常 */ } }
    watches.clear();
  } };
}

export function createPluginToolbox(options: ToolboxOptions) {
  const { manifest, rootDir, grantedPermissions } = options;
  const allowed = (permission: PluginPermission) =>
    manifest.permissions.includes(permission) && grantedPermissions.includes(permission);
  const readable = allowed("read_sessions");
  const files = readable && rootDir ? scopedFiles(rootDir) : undefined;
  const extraRoots = files ? Object.fromEntries((manifest.sourceCapabilities?.siblingDirs ?? []).map(name => {
    if (!/^[a-zA-Z0-9._-]+$/.test(name) || name.includes("..") || name.endsWith(".")) throw new Error("同级目录名无效");
    return [name, scopedFiles(path.join(path.dirname(rootDir), name), true)];
  })) : undefined;
  const searchIndex = readable ? new SearchIndex() : undefined;
  const ctx: PluginContext = {
    pluginId: manifest.id, manifest, rootDir,
    envHints: { platform: process.platform, hasWorkspace: !!rootDir },
    fs: files?.fs, extraRoots, sqlite: files?.sqlite, searchIndex,
    cli: allowed("spawn_cli") ? options.cli : undefined,
    config: allowed("edit_client_config") ? options.config : undefined,
    log: options.log ?? (() => {}),
  };
  return { ctx, dispose() { files?.dispose(); for (const root of Object.values(extraRoots ?? {})) root.dispose(); searchIndex?.dispose(); } };
}
