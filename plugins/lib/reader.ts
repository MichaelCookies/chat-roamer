import type { ConversationSummary, ConversationDetail, ActivityState } from "../../shared/types";

export type FileStat = NonNullable<Awaited<ReturnType<NonNullable<PluginContext["fs"]>["stat"]>>>;
export type Entry = { name: string; isFile: boolean; isDirectory: boolean };
export interface SourceSearchOptions { includeThoughts?: boolean; includeArchived?: boolean; includeInternal?: boolean }
export interface DeepLinkResolution { id: string | null; exists: boolean; archived?: boolean; title?: string; threadKind?: ConversationSummary["threadKind"] }
export const path = {
  join: (...parts: string[]) => parts.filter(Boolean).join("/"),
  basename: (file: string) => file.split(/[\\/]/).at(-1)!,
  dirname: (file: string) => file.slice(0, file.lastIndexOf("/")),
};

/** 文件名使用虚拟根前缀。只有已获授权的根能映射到文件与数据库接口。 */
export class ReaderIO {
  constructor(readonly context: Pick<PluginContext, "rootDir" | "fs" | "sqlite" | "extraRoots">) {}
  get root() { return path.basename(this.context.rootDir.replace(/[\\/]+$/, "")) || "root"; }
  private locate(file: string) {
    const [name, ...parts] = file.split("/");
    const api = name === this.root ? this.context : this.context.extraRoots?.[name];
    if (!api?.fs || !api.sqlite) throw new Error("未授权的目录");
    return { fs: api.fs, sqlite: api.sqlite, rel: parts.join("/") };
  }
  async entries(file: string) {
    const { fs, rel } = this.locate(file);
    return fs.entries(rel);
  }
  async stat(file: string) {
    const { fs, rel } = this.locate(file);
    const st = await fs.stat(rel);
    if (!st) throw new Error("文件已不存在");
    return st;
  }
  async exists(file: string) { return this.stat(file).then(() => true, () => false); }
  async mtime(file: string) { return this.stat(file).then(s => s.mtimeMs, () => -1); }
  async stamp(file: string) { return this.stat(file).then(s => s.stamp, () => "missing"); }
  async sqliteStamp(file: string | null) {
    return file ? JSON.stringify([file, await this.stamp(file), await this.stamp(`${file}-wal`)]) : "";
  }
  async text(file: string) {
    const { fs, rel } = this.locate(file);
    return fs.readText(rel);
  }
  async bytes(file: string, offset: number, amount: number) {
    const { fs, rel } = this.locate(file);
    return fs.readBytes(rel, offset, amount);
  }
  async query(file: string, sql: string, params: string[] = []) {
    const { sqlite, rel } = this.locate(file);
    return sqlite.queryReadOnly(rel, sql, params);
  }
  async watch(file: string | null) {
    if (!file) return;
    const { sqlite, rel } = this.locate(file);
    const token = await sqlite.beginWatch(rel).catch(() => null);
    if (token === null) return;
    return () => sqlite.endWatch(token).catch(() => true);
  }
}

export type TailEvent = { type: string; payload?: { type?: string; item?: { type?: string } }; message?: { stop_reason?: string; content?: { type?: string }[] }; tool_calls?: unknown[]; content?: string };
type State = ActivityState | "fallback" | undefined;
export function activity(classify: (event: TailEvent, detail?: ConversationDetail) => State) {
  const tails = new WeakMap<ConversationDetail, { state: ActivityState; mtime: number }>();
  function detect(lines: string[], detail?: ConversationDetail) {
    for (const line of lines.slice(-64).reverse()) {
      try {
        const event = JSON.parse(line);
        const state = event?.type && classify(event, detail);
        if (state) return state as State;
      } catch { /* 日志末行可能尚未写完 */ }
    }
  }
  function project(state: ActivityState, latest: number) {
    const activityState = Date.now() - latest < (state === "waiting_tool" ? 180_000 : 5000) ? state : "idle";
    return { activityState, lastActivityAt: new Date(latest).toISOString() };
  }
  return {
    rememberTail(detail: ConversationDetail, lines: string[], mtime: number) {
      const state = detect(lines, detail);
      tails.set(detail, { state: !state || state === "fallback" ? "writing" : state, mtime });
    },
    withActivity(detail: ConversationDetail, lock = 0) {
      const tail = tails.get(detail);
      return { ...detail, ...project(tail?.state ?? "idle", Math.max(tail?.mtime ?? (Date.parse(detail.updatedAt) || 0), lock)) };
    },
    async logActivity(io: ReaderIO, file: string, fallback: () => Promise<ConversationDetail | null>, lock = 0) {
      try {
        const stat = await io.stat(file);
        const latest = Math.max(lock, stat.mtimeMs);
        if (Date.now() - latest >= 180_000) return project("idle", latest);
        if (!file.endsWith(".zst")) {
          const length = Math.min(stat.size, 128 * 1024);
          const bytes = await io.bytes(file, stat.size - length, length);
          const lines = new TextDecoder().decode(bytes).trimEnd().split(/\r?\n/);
          if (stat.size > length) lines.shift();
          const state = detect(lines);
          if (bytes.length === length && state && state !== "fallback") return project(state, latest);
        }
      } catch { /* 日志切换或权限变化，回退到详情 */ }
      return fallback();
    },
  };
}
