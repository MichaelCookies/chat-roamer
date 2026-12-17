import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export function transientIO(err: unknown): boolean {
  const code = (err as NodeJS.ErrnoException | undefined)?.code ?? "";
  return code === "EPERM" || code === "EACCES" || code === "EBUSY" || code === "EAGAIN";
}

export function writeAtomicJsonSync(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: "wx", encoding: "utf8" });
    fs.renameSync(tmp, filePath);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

export interface AtomicJsonStoreOptions<T> {
  filePath: string;
  createDefault: () => T;
  strict?: boolean;
  parse: (raw: unknown, defaults: T) => T;
}

function isRetryableRenameError(err: unknown): boolean {
  return transientIO(err);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 线程/并发安全的原子 JSON 文件存储：
 * - 实例内通过写串行队列消除并发 `.tmp` 覆写与 `rename` 竞态
 * - 每次写入使用唯一临时文件名并附带 Windows 短暂锁定重试
 * - 读前与写前按 `mtimeMs` 同步磁盘外部变更，避免旧内存快照覆盖新数据
 */
export class AtomicJsonStore<T> {
  private readonly filePath: string;
  private readonly createDefault: () => T;
  private readonly parse: (raw: unknown, defaults: T) => T;
  private readonly strict: boolean;
  private data: T;
  private loaded = false;
  private lastMtimeMs = -1;
  private lastSize = -1;
  private writeQueue: Promise<void> = Promise.resolve();
  private tmpSeq = 0;

  constructor(options: AtomicJsonStoreOptions<T>) {
    this.strict = options.strict ?? false;
    this.filePath = path.resolve(options.filePath);
    this.createDefault = options.createDefault;
    this.parse = options.parse;
    this.data = options.createDefault();
  }

  invalidate() { this.loaded = false; }

  get path(): string {
    return this.filePath;
  }

  readSync(): { data: T; reloaded: boolean } {
    let mtimeMs = -1;
    let size = -1;
    try {
      const stat = fs.statSync(this.filePath);
      if (stat.isFile()) {
        mtimeMs = stat.mtimeMs;
        size = stat.size;
      }
    } catch (err) {
      if (this.strict && (err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      mtimeMs = -1;
    }

    if (this.loaded && mtimeMs === this.lastMtimeMs && size === this.lastSize) {
      return { data: this.data, reloaded: false };
    }

    const hadLoaded = this.loaded;
    this.loaded = true;
    this.lastMtimeMs = mtimeMs;
    this.lastSize = size;

    const defaults = this.createDefault();
    if (mtimeMs < 0) {
      this.data = defaults;
      return { data: this.data, reloaded: hadLoaded };
    }

    try {
      const rawText = fs.readFileSync(this.filePath, "utf-8");
      const parsed = JSON.parse(rawText) as unknown;
      this.data = this.parse(parsed, defaults);
    } catch (err) {
      if (this.strict) {
        this.loaded = false;
        throw err;
      }
      this.data = defaults;
    }
    return { data: this.data, reloaded: hadLoaded };
  }

  private async writeAtomically(payload: T, beforeCommit?: () => Promise<void>): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });
    this.tmpSeq += 1;
    const tmpPath = `${this.filePath}.${process.pid}.${this.tmpSeq}.${crypto.randomUUID()}.tmp`;
    const serialized = JSON.stringify(payload, null, 2);

    try {
      await fs.promises.writeFile(tmpPath, serialized, { flag: "wx", mode: 0o600 });
      let attempt = 0;
      while (true) {
        try {
          if (beforeCommit) await beforeCommit();
          await fs.promises.rename(tmpPath, this.filePath);
          break;
        } catch (err) {
          if (attempt < 3 && isRetryableRenameError(err)) {
            attempt += 1;
            await sleep(30 * attempt);
            continue;
          }
          throw err;
        }
      }
    } catch (err) {
      try {
        await fs.promises.rm(tmpPath, { force: true });
      } catch {
        // ignore cleanup error
      }
      throw err;
    }

    try {
      const stat = await fs.promises.stat(this.filePath);
      this.lastMtimeMs = stat.mtimeMs;
      this.lastSize = stat.size;
    } catch {
      // ignore stat error
    }
  }

  update(mutator: (current: T) => T, beforeCommit?: () => Promise<void>): Promise<T> {
    const run = this.writeQueue.then(async () => {
      if (this.strict) this.loaded = false;
      this.readSync();
      const next = mutator(this.data);
      if (next !== this.data) await this.writeAtomically(next, beforeCommit);
      this.data = next;
      return next;
    });
    this.writeQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}
