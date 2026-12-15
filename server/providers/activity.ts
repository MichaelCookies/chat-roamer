import type { ConversationSummary } from "../../shared/types";
import type { ArchiveSourceInstance } from "./types";

type Activity = Pick<ConversationSummary, "activityState" | "lastActivityAt">;

// 仅对支持尾读的本地来源走快路径，第三方插件继续使用原有接口。
export async function summaryActivity(
  source: Pick<ArchiveSourceInstance, "getConversation" | "probeActivity">,
  item: ConversationSummary,
): Promise<Activity | null> {
  if (source.probeActivity) return source.probeActivity(item);
  return source.getConversation(item.id, { live: true });
}
