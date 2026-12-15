import path from "node:path";
import { writeAtomicJson } from "../core/plugin-state";
import type { SourceId } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";
import { resolveAppDataDir } from "./env";

export interface SourcePluginConfigEntry {
  enabled?: boolean;
  rootDir?: string;
}

interface SourceConfigFile {
  version: 1;
  sources: Record<SourceId, SourcePluginConfigEntry>;
}

function createDefaultSourceConfigFile(): SourceConfigFile {
  return { version: 1, sources: {} };
}

function parseSourceConfigFile(
  raw: unknown,
  defaults: SourceConfigFile,
): SourceConfigFile {
  const parsed =
    raw && typeof raw === "object" ? (raw as Partial<SourceConfigFile>) : null;
  if (!parsed || typeof parsed.sources !== "object" || !parsed.sources) {
    return defaults;
  }
  const nextSources: Record<SourceId, SourcePluginConfigEntry> = {};
  for (const [id, entry] of Object.entries(parsed.sources)) {
    if (!entry || typeof entry !== "object") continue;
    nextSources[id] = {
      ...(typeof entry.enabled === "boolean" ? { enabled: entry.enabled } : {}),
      ...(typeof entry.rootDir === "string" && entry.rootDir.trim()
        ? { rootDir: entry.rootDir.trim() }
        : {}),
    };
  }
  return { version: 1, sources: nextSources };
}

/**
 * 持久化各数据源插件的启用开关与目录覆盖（`<dataDir>/sources.json`），支持并发串行写入与 `mtimeMs` 热刷新。
 */
export class SourceConfigStore {
  readonly dataDir: string;
  private readonly store: AtomicJsonStore<SourceConfigFile>;

  constructor(dataDirOrFilePath = resolveAppDataDir()) {
    const resolved = path.resolve(dataDirOrFilePath);
    const filePath = resolved.toLowerCase().endsWith(".json")
      ? resolved
      : path.join(resolved, "sources.json");
    this.dataDir = path.dirname(filePath);
    this.store = new AtomicJsonStore<SourceConfigFile>({
      filePath,
      createDefault: createDefaultSourceConfigFile,
      parse: parseSourceConfigFile,
    });
  }

  getEntry(sourceId: SourceId): {
    entry: SourcePluginConfigEntry | undefined;
    reloaded: boolean;
  } {
    const { data, reloaded } = this.store.readSync();
    return { entry: data.sources[sourceId], reloaded };
  }

  getAllEntries(): {
    entries: Record<SourceId, SourcePluginConfigEntry>;
    reloaded: boolean;
  } {
    const { data, reloaded } = this.store.readSync();
    return { entries: data.sources, reloaded };
  }

  // 与宿主同步发布同一批插件设置，删除时一并清除目录授权。
  replaceEntry(id: string, entry?: SourcePluginConfigEntry) {
    this.store.invalidate();
    const sources = { ...this.store.readSync().data.sources };
    if (entry) sources[id] = entry;
    else if (Object.hasOwn(sources, id)) delete sources[id];
    else return;
    writeAtomicJson(this.store.path, { version: 1, sources });
    this.store.invalidate();
  }

  async updateEntry(
    sourceId: SourceId,
    patch: SourcePluginConfigEntry,
  ): Promise<SourcePluginConfigEntry> {
    let result: SourcePluginConfigEntry = {};
    await this.store.update((currentFile) => {
      const current = currentFile.sources[sourceId] ?? {};
      const next: SourcePluginConfigEntry = {
        ...(patch.enabled !== undefined
          ? { enabled: patch.enabled }
          : current.enabled !== undefined
            ? { enabled: current.enabled }
            : {}),
        ...(patch.rootDir !== undefined
          ? patch.rootDir.trim()
            ? { rootDir: patch.rootDir.trim() }
            : {}
          : current.rootDir
            ? { rootDir: current.rootDir }
            : {}),
      };
      result = next;
      return {
        version: 1,
        sources: {
          ...currentFile.sources,
          [sourceId]: next,
        },
      };
    });
    return result;
  }
}
