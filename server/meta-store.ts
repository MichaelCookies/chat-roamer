import path from "node:path";
import { DEFAULT_META, normalizeMeta } from "../shared/markdown-export";
import type { ConversationMeta } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { resolveAppDataDir } from "./env";

interface MetaStoreFile {
  version: 1;
  conversations: Record<string, ConversationMeta>;
}

function createDefaultMetaFile(): MetaStoreFile {
  return { version: 1, conversations: {} };
}

function parseMetaFile(raw: unknown, defaults: MetaStoreFile): MetaStoreFile {
  const obj = raw && typeof raw === "object" ? (raw as Partial<MetaStoreFile>) : null;
  if (!obj || typeof obj.conversations !== "object" || !obj.conversations) {
    return defaults;
  }
  const cleaned: Record<string, ConversationMeta> = {};
  for (const [key, val] of Object.entries(obj.conversations)) {
    cleaned[key] = normalizeMeta(val);
  }
  return { version: 1, conversations: cleaned };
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
      };
    });
    return result;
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
      };
    });
    return result;
  }
}
