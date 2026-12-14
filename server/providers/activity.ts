import fs from "node:fs";
import type { ConversationDetail, ConversationSummary } from "../../shared/types";
import { rememberTail, withActivity } from "../live";
import type { ArchiveSourceInstance } from "./types";

type Activity = Pick<ConversationSummary, "activityState" | "lastActivityAt">;

// 仅对支持尾读的本地来源走快路径，第三方插件继续使用原有接口。
export async function summaryActivity(
  source: ArchiveSourceInstance & { probeActivity?: (item: ConversationSummary) => Promise<Activity | null> },
  item: ConversationSummary,
): Promise<Activity | null> {
  if (source.probeActivity) return source.probeActivity(item);
  return source.getConversation(item.id, { live: true });
}

/** 活动状态只依赖日志尾部。截断、压缩或依赖工具历史的情况交给来源还原。 */
export async function logActivity(
  item: ConversationSummary,
  file: string,
  fallback: () => Promise<ConversationDetail | null>,
  lockMtime = 0,
): Promise<Activity | null> {
  // 返回 null 统一在释放文件后再走详情回退，避免文件切换时占用旧句柄。
  const probe = async (): Promise<Activity | null> => {
    const handle = await fs.promises.open(file, "r");
    try {
      const stat = await handle.stat();
      const latest = Math.max(lockMtime, stat.mtimeMs);
      if (Date.now() - latest >= 180_000) {
        return { activityState: "idle", lastActivityAt: new Date(latest).toISOString() };
      }
      if (file.toLowerCase().endsWith(".zst")) return null;
      const buffer = Buffer.allocUnsafe(Math.min(stat.size, 128 * 1024));
      const start = stat.size - buffer.length;
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
      if (bytesRead !== buffer.length) return null;
      const lines = buffer.toString("utf8", 0, bytesRead).trimEnd().split(/\r?\n/);
      if (start) lines.shift();
      if (!lines.length || !lines.at(-1)) return null;
      // 与 rememberTail 一样跳过未写完的尾行，GENERIC 需使用此前工具调用的状态。
      let found = false;
      for (const line of lines.slice(-64).reverse()) {
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (!event?.type) continue;
        if (item.source === "antigravity" && String(event.type).toUpperCase() === "GENERIC") return null;
        if (item.source === "codex" && ["token_count", "thread_name_updated"].includes(event.payload?.type ?? event.type)) continue;
        if (item.source === "claude" && !["assistant", "user", "result"].includes(event.type)) continue;
        found = true;
        break;
      }
      if (!found) return null;
      const sample: ConversationDetail = {
        ...item, messages: [], environmentInfo: [], systemInstruction: "", citations: [], pendingInputs: [],
      };
      rememberTail(sample, lines, stat.mtimeMs);
      const { activityState, lastActivityAt } = withActivity(sample, lockMtime);
      return { activityState, lastActivityAt };
    } finally { await handle.close(); }
  };
  return (await probe().catch(() => null)) ?? fallback();
}
