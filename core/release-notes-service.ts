import fs from "node:fs";
import path from "node:path";
import {
  getBuiltinReleaseNotesCard,
  resolveReleaseNotesFromFeed,
  type ResolvedReleaseNotesCard,
} from "../shared/release-notes";

export type ReleaseFeedFetcher = (url: string, signal: AbortSignal) => Promise<unknown>;

const MAX_REMOTE_FEED_BYTES = 256 * 1024;

async function defaultHttpsJsonFetcher(feedUrl: string, signal: AbortSignal): Promise<unknown> {
  const parsed = new URL(feedUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("远程更新配置仅允许 HTTPS 地址");
  }
  const res = await fetch(parsed.toString(), {
    method: "GET",
    headers: { Accept: "application/json" },
    redirect: "follow",
    signal,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength === 0 || buf.byteLength > MAX_REMOTE_FEED_BYTES) {
    throw new Error("远程更新配置体积超出安全上限");
  }
  return JSON.parse(Buffer.from(buf).toString("utf-8"));
}

export class ReleaseNotesService {
  private readonly cacheFilePath: string;
  private readonly productName: string;
  private readonly version: string;
  private readonly releaseFeedUrl: string;
  private readonly fetcher: ReleaseFeedFetcher;

  constructor(options: {
    dataDir: string;
    productName: string;
    version: string;
    releaseFeedUrl?: string;
    fetcher?: ReleaseFeedFetcher;
  }) {
    this.cacheFilePath = path.join(path.resolve(options.dataDir), "release-feed-cache.json");
    this.productName = options.productName;
    this.version = options.version;
    this.releaseFeedUrl = (options.releaseFeedUrl ?? "").trim();
    this.fetcher = options.fetcher ?? defaultHttpsJsonFetcher;
  }

  private readCachedCard(): ResolvedReleaseNotesCard | null {
    try {
      if (!fs.existsSync(this.cacheFilePath)) return null;
      const raw = JSON.parse(fs.readFileSync(this.cacheFilePath, "utf-8")) as {
        feed?: unknown;
      };
      return resolveReleaseNotesFromFeed(raw?.feed ?? raw, {
        version: this.version,
        productName: this.productName,
        source: "cache",
      });
    } catch {
      return null;
    }
  }

  private writeCache(rawFeed: unknown): void {
    try {
      fs.mkdirSync(path.dirname(this.cacheFilePath), { recursive: true });
      const tmp = `${this.cacheFilePath}.${process.pid}.tmp`;
      fs.writeFileSync(
        tmp,
        `${JSON.stringify({ updatedAt: new Date().toISOString(), feed: rawFeed }, null, 2)}\n`,
        "utf-8",
      );
      fs.renameSync(tmp, this.cacheFilePath);
    } catch {
      // 忽略只读或磁盘满时的缓存落盘错误
    }
  }

  async resolveCurrentCard(timeoutMs = 1200): Promise<ResolvedReleaseNotesCard> {
    if (this.releaseFeedUrl) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(150, timeoutMs));
        try {
          const remoteJson = await this.fetcher(this.releaseFeedUrl, controller.signal);
          const remoteCard = resolveReleaseNotesFromFeed(remoteJson, {
            version: this.version,
            productName: this.productName,
            source: "remote",
          });
          if (remoteCard) {
            this.writeCache(remoteJson);
            return remoteCard;
          }
        } finally {
          clearTimeout(timer);
        }
      } catch {
        // 离线、超时或远端尚未同步时平滑回退缓存或内置配置
      }
      const cached = this.readCachedCard();
      if (cached) return cached;
    }

    return getBuiltinReleaseNotesCard({
      version: this.version,
      productName: this.productName,
    });
  }
}
