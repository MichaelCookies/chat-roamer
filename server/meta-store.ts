import path from "node:path";
import { DEFAULT_META, normalizeMeta } from "../shared/markdown-export";
import type { ConversationMeta } from "../shared/types";
import { AtomicJsonStore } from "../core/atomic-json-store";
import { resolveAppDataDir } from "./env";

interface MetaStoreFile {
  version: 1;
  conversations: Record<string, ConversationMeta>;
  workspaceAliases?: Record<string, string>;
}

function createDefaultMetaFile(): MetaStoreFile {
  return { version: 1, conversations: {}, workspaceAliases: {} };
}

function parseMetaFile(raw: unknown, defaults: MetaStoreFile): MetaStoreFile {
  const obj = raw && typeof raw === "object" ? (raw as Partial<MetaStoreFile>) : null;
  if (!obj || typeof obj.conversations !== "object" || !obj.conversations) {
    return defaults;
  }
  const cleaned: Record<string, ConversationMeta> = {};
  const workspaceAliases: Record<string, string> = {};
  if (obj.workspaceAliases && typeof obj.workspaceAliases === "object" && !Array.isArray(obj.workspaceAliases)) {
    for (const [key, value] of Object.entries(obj.workspaceAliases)) {
      if (typeof value === "string" && key.trim() && value.trim()) workspaceAliases[key] = value.trim().slice(0, 120);
    }
  }
  for (const [key, val] of Object.entries(obj.conversations)) {
    cleaned[key] = normalizeMeta(val);
  }
  return { version: 1, conversations: cleaned, ...(Object.keys(workspaceAliases).length ? { workspaceAliases } : {}) };
}

export function normalizeWorkspaceCwdKey(cwd: string): string {
  return cwd.trim().replace(/[\\/]+$/, "").replace(/\\/g, "/").toLowerCase();
}

export class LocalMetaStore {
  private readonly store: AtomicJsonStore<MetaStoreFile>;

  constructor(dataDirOrFilePath = resolveAppDataDir()) {
    const resolved = path.resolve(dataDirOrFilePath);
    const filePath = resolved.toLowerCase().endsWith(".json")
      ? resolved
      : path.join(resolved, "meta.json");
    this.store = new AtomicJsonStore<MetaStoreFile>({
      filePath,
      createDefault: createDefaultMetaFile,
      parse: parseMetaFile,
    });
  }

  async get(key: string): Promise<ConversationMeta> {
    const { data } = this.store.readSync();
    return data.conversations[key] ?? { ...DEFAULT_META, tags: [] };
  }

  async getAll(): Promise<Record<string, ConversationMeta>> {
    const { data } = this.store.readSync();
    return data.conversations;
  }

  async update(
    key: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta> {
    let result: ConversationMeta = { ...DEFAULT_META, tags: [] };
    await this.store.update((current) => {
      const existing = current.conversations[key] ?? {
        ...DEFAULT_META,
        tags: [],
      };
      const next = normalizeMeta({
        starred: patch.starred !== undefined ? patch.starred : existing.starred,
        tags: patch.tags !== undefined ? patch.tags : existing.tags,
        note: patch.note !== undefined ? patch.note : existing.note,
      });
      result = next;
      return {
        version: 1,
        conversations: {
          ...current.conversations,
          [key]: next,
        },
        ...(current.workspaceAliases ? { workspaceAliases: current.workspaceAliases } : {}),
      };
    });
    return result;
  }

  async getWorkspaceAliases(sourceId: string): Promise<Record<string, string>> {
    const { data } = this.store.readSync();
    const prefix = sourceId + ":";
    const result: Record<string, string> = {};
    for (const [key, value] of Object.entries(data.workspaceAliases ?? {})) {
      if (key.startsWith(prefix) && value) result[key.slice(prefix.length)] = value;
    }
    return result;
  }

  async updateWorkspaceAlias(sourceId: string, cwd: string, name: string): Promise<Record<string, string>> {
    const key = sourceId + ":" + normalizeWorkspaceCwdKey(cwd);
    const cleaned = name.trim().slice(0, 120);
    let aliases: Record<string, string> = {};
    await this.store.update((current) => {
      const next = { ...(current.workspaceAliases ?? {}) };
      if (cleaned) next[key] = cleaned;
      else delete next[key];
      aliases = Object.fromEntries(Object.entries(next)
        .filter(([entryKey, value]) => entryKey.startsWith(sourceId + ":") && value)
        .map(([entryKey, value]) => [entryKey.slice(sourceId.length + 1), value]));
      return { version: 1, conversations: current.conversations, ...(Object.keys(next).length ? { workspaceAliases: next } : {}) };
    });
    return aliases;
  }
  async updateScoped(
    sourceId: string,
    rawId: string,
    patch: Partial<ConversationMeta>,
    legacyKey?: string,
  ): Promise<ConversationMeta> {
    const scopedKey = `${sourceId}:${rawId}`;
    let result: ConversationMeta = { ...DEFAULT_META, tags: [] };
    await this.store.update((current) => {
      const existing =
        current.conversations[scopedKey] ??
        (legacyKey ? current.conversations[legacyKey] : undefined) ?? {
          ...DEFAULT_META,
          tags: [],
        };
      const next = normalizeMeta({
        starred: patch.starred !== undefined ? patch.starred : existing.starred,
        tags: patch.tags !== undefined ? patch.tags : existing.tags,
        note: patch.note !== undefined ? patch.note : existing.note,
      });
      result = next;
      const nextConversations = { ...current.conversations, [scopedKey]: next };
      if (legacyKey && legacyKey !== scopedKey) {
        delete nextConversations[legacyKey];
      }
      return {
        version: 1,
        conversations: nextConversations,
        ...(current.workspaceAliases ? { workspaceAliases: current.workspaceAliases } : {}),
      };
    });
    return result;
  }
}
