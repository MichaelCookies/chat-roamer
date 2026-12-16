import { createHash } from "node:crypto";
import type { ChatMessage, ConversationDetail, LiveUpdate } from "../shared/types";

// 三端都会把后到的工具输出合并到已有的模型消息中。游标保存末条消息的版本，
// 发生原位更新时从该条重发，并让前端按位置替换，而不是再追加一份。
const versions = new WeakMap<ChatMessage, string>();
export function messageCursor(message?: ChatMessage): string {
  if (!message) return "";
  let value = versions.get(message);
  if (!value) {
    value = message.id + "@" + createHash("sha256").update(JSON.stringify(message)).digest("hex").slice(0, 24);
    versions.set(message, value);
  }
  return value;
}

export function afterCursor(messages: ChatMessage[], cursor: string): number {
  const id = cursor.split("@")[0];
  const index = messages.findIndex((m) => m.id === id);
  if (index < 0) return 0;
  return cursor === id || messageCursor(messages[index]) === cursor ? index + 1 : index;
}

export function liveUpdate(detail: ConversationDetail, cursor: string): LiveUpdate {
  const { messages, stats, updatedAt, endedAt, sizeBytes, segmentCount, model, modelLabel, reasoningEffort, serviceTier, title } = detail;
  const update: LiveUpdate = {
    activityState: detail.activityState ?? "idle", lastActivityAt: detail.lastActivityAt ?? updatedAt,
    cursor: messageCursor(messages.at(-1)),
  };
  if (cursor !== update.cursor) {
    const replaceFrom = afterCursor(messages, cursor);
    update.replaceFrom = replaceFrom;
    update.patch = { messages: messages.slice(replaceFrom), stats, updatedAt, endedAt, sizeBytes, segmentCount, model, modelLabel, reasoningEffort, serviceTier, title };
  }
  return update;
}
