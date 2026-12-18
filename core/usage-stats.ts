import path from "node:path";
import type { SourceUsageStats, UsageStatsSnapshot } from "../shared/types";
import { AtomicJsonStore } from "./atomic-json-store";

export interface UsageStatsData {
  version: 1;
  lastActiveSourceId?: string;
  sourceVisits: Record<string, SourceUsageStats>;
  updatedAt: string;
}

function createDefaultStats(): UsageStatsData {
  return {
    version: 1,
    sourceVisits: {},
    updatedAt: new Date(0).toISOString(),
  };
}

function parseUsageStats(raw: unknown, defaults: UsageStatsData): UsageStatsData {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const obj = raw as Record<string, unknown>;
  const sourceVisits: Record<string, SourceUsageStats> = {};
  if (obj.sourceVisits && typeof obj.sourceVisits === "object" && !Array.isArray(obj.sourceVisits)) {
    for (const [key, val] of Object.entries(obj.sourceVisits as Record<string, unknown>)) {
      if (!val || typeof val !== "object" || Array.isArray(val)) continue;
      const entry = val as Record<string, unknown>;
      const visits = typeof entry.visits === "number" && Number.isFinite(entry.visits) && entry.visits >= 0
        ? Math.floor(entry.visits)
        : 0;
      const lastVisitedAt = typeof entry.lastVisitedAt === "string" ? entry.lastVisitedAt : defaults.updatedAt;
      if (visits > 0) {
        sourceVisits[key] = { visits, lastVisitedAt };
      }
    }
  }
  return {
    version: 1,
    lastActiveSourceId: typeof obj.lastActiveSourceId === "string" && obj.lastActiveSourceId.trim()
      ? obj.lastActiveSourceId
      : undefined,
    sourceVisits,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : defaults.updatedAt,
  };
}

/**
 * 三级兜底策略决定冷启动默认数据源：
 * 1) 上次退出前停留且仍启用的助手源
 * 2) 历史访问频次最高（同频次按最近访问时间）且启用的助手源
 * 3) 当前已启用列表中的第一个助手源
 */
export function resolvePreferredSourceId(
  stats: Pick<UsageStatsData, "lastActiveSourceId" | "sourceVisits">,
  enabledIds: readonly string[],
): string {
  if (enabledIds.length === 0) return "";
  const enabledSet = new Set(enabledIds);
  if (stats.lastActiveSourceId && enabledSet.has(stats.lastActiveSourceId)) {
    return stats.lastActiveSourceId;
  }

  let bestId = "";
  let bestVisits = 0;
  let bestLastVisitedAt = "";
  for (const id of enabledIds) {
    const item = stats.sourceVisits[id];
    const visits = item?.visits ?? 0;
    if (visits <= 0) continue;
    const lastVisitedAt = item?.lastVisitedAt ?? "";
    if (
      visits > bestVisits ||
      (visits === bestVisits && lastVisitedAt > bestLastVisitedAt)
    ) {
      bestId = id;
      bestVisits = visits;
      bestLastVisitedAt = lastVisitedAt;
    }
  }
  return bestId || enabledIds[0] || "";
}

export class UsageStatsStore {
  private readonly store: AtomicJsonStore<UsageStatsData>;

  constructor(dataDir: string) {
    this.store = new AtomicJsonStore<UsageStatsData>({
      filePath: path.join(path.resolve(dataDir), "usage-stats.json"),
      createDefault: createDefaultStats,
      parse: parseUsageStats,
    });
  }

  getSnapshot(enabledIds: readonly string[]): UsageStatsSnapshot {
    const current = this.store.readSync().data;
    const preferred = resolvePreferredSourceId(current, enabledIds);
    return {
      lastActiveSourceId: current.lastActiveSourceId,
      sourceVisits: { ...current.sourceVisits },
      preferredSourceId: preferred || undefined,
      updatedAt: current.updatedAt,
    };
  }

  async recordVisit(sourceId: string, enabledIds: readonly string[]): Promise<UsageStatsSnapshot> {
    const trimmed = sourceId.trim();
    if (!trimmed) {
      return this.getSnapshot(enabledIds);
    }
    const now = new Date().toISOString();
    const next = await this.store.update((current) => {
      const prev = current.sourceVisits[trimmed];
      return {
        version: 1,
        lastActiveSourceId: trimmed,
        sourceVisits: {
          ...current.sourceVisits,
          [trimmed]: {
            visits: (prev?.visits ?? 0) + 1,
            lastVisitedAt: now,
          },
        },
        updatedAt: now,
      };
    });
    const preferred = resolvePreferredSourceId(next, enabledIds);
    return {
      lastActiveSourceId: next.lastActiveSourceId,
      sourceVisits: { ...next.sourceVisits },
      preferredSourceId: preferred || undefined,
      updatedAt: next.updatedAt,
    };
  }
}
