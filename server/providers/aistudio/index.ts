import fs from "node:fs";
import path from "node:path";
import type { PluginHost } from "../../../core/plugin-host";
import { normalizeMeta } from "../../../shared/markdown-export";
import type {
  ArchiveListResponse, ConversationDetail, ConversationMeta, ConversationSummary, SearchHit,
} from "../../../shared/types";
import type { LocalMetaStore } from "../../meta-store";
import type { ArchiveSourceInstance, ArchiveSourcePlugin, SourceSearchOptions } from "../types";

// 兼容旧的 sources.json、文件名元数据键和 HTTP/MCP 返回结构。归档内容只由单包读取。
export class AiStudioArchiveInstance implements ArchiveSourceInstance {
  readonly sourceId = "aistudio";

  constructor(private rootDir: string, private metaStore: LocalMetaStore, private host: PluginHost) {
    this.rootDir = path.resolve(rootDir);
    host.setRootDir(this.sourceId, this.rootDir);
  }

  getRootDir() { return this.rootDir; }

  async setRootDir(next: string) {
    const root = path.resolve(next.trim());
    if (!(await fs.promises.stat(root)).isDirectory()) throw new Error("指定路径不是有效的文件夹");
    this.host.setRootDir(this.sourceId, root);
    this.rootDir = root;
    return this.listConversations({ refresh: true });
  }

  private meta(filename: string, all: Record<string, ConversationMeta>) {
    return normalizeMeta(all[`${this.sourceId}:${filename}`] ?? all[filename]);
  }

  private async accessible() {
    try { await fs.promises.access(this.rootDir, fs.constants.R_OK); return (await fs.promises.stat(this.rootDir)).isDirectory(); }
    catch { return false; }
  }

  async listConversations(options: { refresh?: boolean } = {}): Promise<ArchiveListResponse> {
    const dirExists = await this.accessible();
    const records = dirExists ? await this.host.invoke<{ summary: ConversationSummary; stamp: string }[]>(
      this.sourceId, "scanSummaries", options,
    ) : [];
    const all = await this.metaStore.getAll();
    const items = records.map(({ summary }) => ({ ...summary, meta: this.meta(summary.filename, all) }));
    items.sort((a, b) => Number(b.meta.starred) - Number(a.meta.starred) ||
      (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt));
    const totals = { conversations: items.length, turns: 0, tokens: 0, thoughtTokens: 0, groundingReplies: 0 };
    for (const { stats } of items) {
      totals.turns += stats.turnCount;
      totals.tokens += stats.totalTokens;
      totals.thoughtTokens += stats.thoughtTokens;
      totals.groundingReplies += stats.groundingCount;
    }
    return { archiveDir: this.rootDir, source: this.sourceId, dirExists, items, totals };
  }

  async getConversation(id: string, options?: { live?: boolean }) {
    const detail = await this.host.invoke<ConversationDetail | null>(this.sourceId, "readDetail", id, options);
    if (!detail) return null;
    return { ...detail, meta: this.meta(detail.filename, await this.metaStore.getAll()) };
  }

  async updateConversationMeta(id: string, patch: Partial<ConversationMeta>) {
    const detail = await this.getConversation(id);
    return detail ? this.metaStore.updateScoped(this.sourceId, detail.filename, patch, detail.filename) : null;
  }

  async searchConversations(query: string, options: SourceSearchOptions = {}): Promise<SearchHit[]> {
    if (!query.trim() || !await this.accessible()) return [];
    return this.host.invoke(this.sourceId, "searchConversations", query, options);
  }
}

export const AiStudioSourcePlugin: ArchiveSourcePlugin = {
  id: "aistudio",
  name: "AI Studio",
  title: "AI Studio",
  description: "本地 Google AI Studio 导出对话归档与长文阅读。",
  icon: "aistudio",
  defaultEnabled: true,
  defaultDirHint: "./data/aistudio",
  capabilities: {
    supportsClientFileImport: true,
    supportsGrounding: true,
  },
  resolveDefaultDir(env) {
    const configured =
      env.AISTUDIO_ARCHIVE_DIR?.trim() || env.ARCHIVE_DIR?.trim();
    if (configured) {
      return path.resolve(configured);
    }
    const dataDir = env.ARCHIVE_DATA_DIR?.trim();
    if (dataDir) {
      return path.resolve(dataDir, "data/aistudio");
    }
    return path.resolve(process.cwd(), "data/aistudio");
  },
  sandboxed: true,
  createInstance({ rootDir, metaStore, pluginHost }) {
    return new AiStudioArchiveInstance(rootDir, metaStore, pluginHost);
  },
};
