import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import type { PluginHost } from "../../core/plugin-host";
import type { PluginManifest } from "../../core/plugin-manifest";
import { normalizeMeta } from "../../shared/markdown-export";
import { stripVerbatimPrefix } from "../../shared/text-utils";
import type { ArchiveListResponse, ConversationDetail, ConversationMeta, ConversationSummary, SearchHit } from "../../shared/types";
import type { LocalMetaStore } from "../meta-store";
import type { ArchiveSourceInstance, ArchiveSourcePlugin, DeepLinkResolution, SourceSearchOptions } from "./types";

export function packageSource(manifest: PluginManifest): ArchiveSourcePlugin {
  const { id, name, title, description, defaultDirHint = "", sourceCapabilities = {} } = manifest;
  return {
    id, name, title, description, defaultDirHint, icon: id, capabilities: sourceCapabilities,
    sandboxed: true, defaultEnabled: manifest.defaultEnabled ?? true,
    resolveDefaultDir(env) {
      const configured = manifest.rootEnv?.map(k => env[k]?.trim()).find(Boolean);
      if (configured) return path.resolve(configured);
      if (defaultDirHint.startsWith("~/")) return path.resolve(env.USERPROFILE || env.HOME || os.homedir(), defaultDirHint.slice(2));
      return path.resolve(env.ARCHIVE_DATA_DIR?.trim() || process.cwd(), defaultDirHint);
    },
    createInstance({ rootDir, metaStore, pluginHost }) { return new PackageSource(manifest, rootDir, metaStore, pluginHost); },
  };
}

export class PackageSource implements ArchiveSourceInstance {
  readonly sourceId: string;
  constructor(private manifest: PluginManifest, private root: string, private store: LocalMetaStore, private host: PluginHost) {
    this.sourceId = manifest.id;
    host.setRootDir(this.sourceId, root);
  }
  getRootDir() { return this.root; }
  async setRootDir(next: string) {
    const dir = path.resolve(next.trim());
    if (!(await fs.promises.stat(dir)).isDirectory()) throw new Error("指定路径不是有效的文件夹");
    this.host.setRootDir(this.sourceId, dir);
    this.root = dir;
    return this.listConversations({ refresh: true });
  }
  private key(item: ConversationSummary) { return this.manifest.metadataKey === "filename" ? item.filename : item.id; }
  private meta(item: ConversationSummary, all: Record<string, ConversationMeta>) {
    const key = this.key(item);
    return normalizeMeta(all[`${this.sourceId}:${key}`] ?? (this.host.isBuiltin(this.sourceId) ? all[key] : undefined));
  }
  async listConversations(options: { refresh?: boolean; live?: boolean } = {}) {
    let list: ArchiveListResponse;
    try {
      list = await this.host.invoke<ArchiveListResponse>(this.sourceId, "listConversations", options);
    } catch (error) {
      if (!String(error).endsWith("插件缺少钩子 listConversations")) throw error;
      // 最小数据源契约只要求 scanSummaries / readDetail。
      const rows = await this.host.invoke<{ summary: ConversationSummary }[]>(this.sourceId, "scanSummaries", options);
      const items = rows.map(row => row.summary);
      const totals = { conversations: items.length, turns: 0, tokens: 0, thoughtTokens: 0, groundingReplies: 0 };
      for (const { stats } of items) {
        totals.turns += stats.turnCount ?? 0;
        totals.tokens += stats.totalTokens ?? 0;
        totals.thoughtTokens += stats.thoughtTokens ?? 0;
        totals.groundingReplies += stats.groundingCount ?? 0;
      }
      list = { items, totals, archiveDir: this.root, source: this.sourceId };
    }
    const all = await this.store.getAll();
    for (const item of list.items) {
      item.source = this.sourceId;
      item.meta = this.meta(item, all);
    }
    list.items.sort((a, b) => Number(b.meta.starred) - Number(a.meta.starred) || (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt));
    let dirExists = list.dirExists;
    if (typeof dirExists !== "boolean") {
      try {
        dirExists = Boolean(this.root) && fs.statSync(this.root).isDirectory();
      } catch {
        dirExists = false;
      }
    }
    return { ...list, source: this.sourceId, archiveDir: this.root, dirExists };
  }
  async getConversation(id: string, options: { live?: boolean } = {}) {
    const detail = await this.host.invoke<ConversationDetail | null>(this.sourceId, "readDetail", id, options);
    return detail && { ...detail, source: this.sourceId, meta: this.meta(detail, await this.store.getAll()) };
  }
  async updateConversationMeta(id: string, patch: Partial<ConversationMeta>) {
    const item = await this.getConversation(id);
    if (!item) return null;
    const key = this.key(item);
    return this.store.updateScoped(this.sourceId, key, patch, this.host.isBuiltin(this.sourceId) && this.manifest.metadataKey ? key : undefined);
  }
  async searchConversations(query: string, options: SourceSearchOptions = {}) {
    try {
      const hits = await this.host.invoke<SearchHit[]>(this.sourceId, "searchConversations", query, options);
      return hits.map(hit => ({ ...hit, source: this.sourceId }));
    } catch (error) {
      if (!String(error).endsWith("插件缺少钩子 searchConversations")) throw error;
    }
    const needle = query.trim().toLowerCase();
    const hits: SearchHit[] = [];
    if (!needle) return hits;
    for (const item of (await this.listConversations()).items) {
      if ((item.archived && options.includeArchived === false) ||
          (item.threadKind && item.threadKind !== "user" && !options.includeInternal)) continue;
      const detail = await this.getConversation(item.id);
      if (!detail) continue;
      const matches: SearchHit["matches"] = [];
      for (const msg of detail.messages) {
        for (const inThought of options.includeThoughts ? [false, true] : [false]) {
          const text = (inThought ? msg.thought?.text : msg.text) ?? "";
          const at = text.toLowerCase().indexOf(needle);
          if (at >= 0) matches.push({ messageId: msg.id, turnNumber: msg.turnNumber, role: msg.role,
            inThought, snippet: text.slice(Math.max(0, at - 64), at + needle.length + 64) });
        }
      }
      if (matches.length || item.title.toLowerCase().includes(needle)) hits.push({
        source: this.sourceId, conversationId: item.id, title: item.title, modelLabel: item.modelLabel,
        archived: item.archived, cwd: item.cwd, updatedAt: item.updatedAt, threadKind: item.threadKind,
        totalMatches: matches.length || 1, matches: matches.slice(0, 10),
      });
    }
    return hits;
  }
  async resolveDeepLink(input: string) {
    if (!this.manifest.sourceCapabilities?.supportsDeepLink) return { id: null, exists: false };
    return this.host.invoke<DeepLinkResolution>(this.sourceId, "resolveDeepLink", input);
  }
  async probeActivity(item: ConversationSummary) {
    if (!this.host.hasPermission(this.sourceId, "live_status")) return null;
    return this.host.invoke<Pick<ConversationSummary, "activityState" | "lastActivityAt"> | null>(this.sourceId, "probeActivity", item.id, item);
  }
  async resolveAttachmentPath(raw: string) {
    const cap = this.manifest.sourceCapabilities;
    if (!cap?.attachmentDirs || !this.host.hasPermission(this.sourceId, "read_sessions")) return null;
    const requested = stripVerbatimPrefix(raw);
    const desc = await this.host.invoke<{ relative?: string; clipboard?: string } | null>(this.sourceId, "resolveAttachment", requested, os.tmpdir());
    if (!desc) return null;
    const root = desc.clipboard ? os.tmpdir() : this.root;
    const rel = desc.clipboard ?? desc.relative;
    if (!rel || !/\.(?:png|jpe?g|webp|gif)$/i.test(rel) || /[\\:\0]/.test(rel) || rel.split("/").some(p => !p || p === "." || p === "..")) return null;
    if (desc.clipboard) {
      if (!cap.clipboardPrefix || !rel.startsWith(cap.clipboardPrefix) || !/^[a-f0-9-]{8,64}\.[a-z]+$/i.test(rel.slice(cap.clipboardPrefix.length))) return null;
    } else if (!cap.attachmentDirs.includes(rel.split("/")[0])) return null;
    const file = path.resolve(root, rel);
    if (path.relative(file, requested)) return null;
    try {
      const target = await fs.promises.lstat(file);
      if (!target.isFile() || target.size > 20 * 1024 * 1024) return null;
      const base = await fs.promises.realpath(root);
      if (path.relative(path.resolve(base, rel), await fs.promises.realpath(file))) return null;
      return file;
    } catch { return null; }
  }
}
