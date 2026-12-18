import fs from "node:fs";
import path from "node:path";
import type { AppLogEntry, AppLogLevel, AppLogsResponse } from "../shared/types";

const MAX_RING_BUFFER = 300;
const MAX_LOG_FILE_BYTES = 1024 * 1024;

function normalizeLevel(raw: unknown): AppLogLevel {
  return raw === "warn" || raw === "error" ? raw : "info";
}

function loadTailEntries(filePath: string): AppLogEntry[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf-8");
    const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
    const out: AppLogEntry[] = [];
    for (const line of lines.slice(-MAX_RING_BUFFER)) {
      try {
        const parsed = JSON.parse(line) as Partial<AppLogEntry>;
        if (typeof parsed.ts === "string" && typeof parsed.message === "string") {
          out.push({
            ts: parsed.ts,
            level: normalizeLevel(parsed.level),
            scope: typeof parsed.scope === "string" && parsed.scope ? parsed.scope : "app",
            message: parsed.message,
            meta: parsed.meta && typeof parsed.meta === "object" && !Array.isArray(parsed.meta)
              ? (parsed.meta as Record<string, unknown>)
              : undefined,
          });
        }
      } catch {
        // skip malformed lines
      }
    }
    return out;
  } catch {
    return [];
  }
}

export class AppLogger {
  private readonly filePath: string;
  private readonly buffer: AppLogEntry[];
  private writeChain: Promise<void> = Promise.resolve();

  constructor(dataDir: string) {
    this.filePath = path.join(path.resolve(dataDir), "logs", "app.jsonl");
    this.buffer = loadTailEntries(this.filePath);
  }

  getFilePath(): string {
    return this.filePath;
  }

  log(
    level: AppLogLevel,
    scope: string,
    message: string,
    meta?: Record<string, unknown>,
  ): AppLogEntry {
    const entry: AppLogEntry = {
      ts: new Date().toISOString(),
      level,
      scope,
      message,
      ...(meta && Object.keys(meta).length > 0 ? { meta } : {}),
    };
    this.buffer.push(entry);
    if (this.buffer.length > MAX_RING_BUFFER) {
      this.buffer.splice(0, this.buffer.length - MAX_RING_BUFFER);
    }

    const line = `${JSON.stringify(entry)}\n`;
    this.writeChain = this.writeChain
      .then(() => {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        try {
          const stat = fs.statSync(this.filePath);
          if (stat.size >= MAX_LOG_FILE_BYTES) {
            const rotated = `${this.filePath}.1`;
            fs.rmSync(rotated, { force: true });
            fs.renameSync(this.filePath, rotated);
          }
        } catch {
          // file does not exist yet
        }
        fs.appendFileSync(this.filePath, line, "utf-8");
      })
      .catch(() => {
        // logging must remain non-fatal
      });

    return entry;
  }

  info(scope: string, message: string, meta?: Record<string, unknown>): AppLogEntry {
    return this.log("info", scope, message, meta);
  }

  warn(scope: string, message: string, meta?: Record<string, unknown>): AppLogEntry {
    return this.log("warn", scope, message, meta);
  }

  error(scope: string, message: string, meta?: Record<string, unknown>): AppLogEntry {
    return this.log("error", scope, message, meta);
  }

  list(limit = 100, level?: AppLogLevel): AppLogsResponse {
    const clamped = Math.max(1, Math.min(MAX_RING_BUFFER, Math.floor(limit) || 100));
    const filtered = level
      ? this.buffer.filter((entry) => entry.level === level)
      : this.buffer;
    return {
      entries: filtered.slice(-clamped).reverse(),
      logFilePath: this.filePath,
    };
  }

  async flush(): Promise<void> {
    await this.writeChain;
  }
}
