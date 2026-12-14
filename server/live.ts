import { createHash } from "node:crypto";
import type { ActivityState, ChatMessage, ConversationDetail, LiveUpdate } from "../shared/types";

// 只缓存事件语义，静默窗口和写锁需要在每次读取时重新判定。
const tails = new WeakMap<ConversationDetail, { state: ActivityState; mtime: number }>();
export function rememberTail(detail: ConversationDetail, lines: string[], mtime: number) {
  let state: ActivityState = "writing";
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 64); i--) {
    if (!lines[i].trim()) continue;
    let event;
    try { event = JSON.parse(lines[i]); } catch { continue; }
    if (!event?.type) continue;
    if (detail.source === "codex") {
      const type = event.payload?.type ?? event.type;
      if (["token_count", "thread_name_updated"].includes(type)) continue;
      if (["task_complete", "turn_aborted", "turn_complete"].includes(type)) state = "idle";
      else if (["function_call", "custom_tool_call", "exec_command_begin", "mcp_tool_call_begin"].includes(type) ||
          (type === "item_started" && /Command|Tool|FileChange/i.test(event.payload?.item?.type))) state = "waiting_tool";
    } else if (detail.source === "claude") {
      if (!["assistant", "user", "result"].includes(event.type)) continue;
      const reason = event.message?.stop_reason;
      if (event.type === "result" || ["end_turn", "stop_sequence", "max_tokens"].includes(reason)) state = "idle";
      else if (reason === "tool_use" || (Array.isArray(event.message?.content) && event.message.content.some((b: { type?: string }) => b?.type === "tool_use"))) state = "waiting_tool";
    } else {
      const type = String(event.type).toUpperCase();
      if (type === "ERROR_MESSAGE") state = "idle";
      else if (type === "PLANNER_RESPONSE") {
        if (event.tool_calls?.length) state = "waiting_tool";
        else if (event.content?.trim?.()) state = "idle";
      } else if (type === "GENERIC" && detail.messages.at(-1)?.toolCalls?.some((t) => !t.status)) state = "waiting_tool";
    }
    break;
  }
  tails.set(detail, { state, mtime });
}

export function withActivity(detail: ConversationDetail, lockMtime = 0) {
  const tail = tails.get(detail);
  const latest = Math.max(tail?.mtime ?? (Date.parse(detail.updatedAt) || 0), lockMtime);
  const state = tail?.state ?? "idle";
  const windowMs = state === "waiting_tool" ? 180_000 : 5_000;
  const activityState = Date.now() - latest < windowMs ? state : "idle";
  return { ...detail, activityState, lastActivityAt: new Date(latest).toISOString() };
}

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
  const { messages, stats, updatedAt, endedAt, sizeBytes, segmentCount, model, modelLabel, title } = detail;
  const update: LiveUpdate = {
    activityState: detail.activityState ?? "idle", lastActivityAt: detail.lastActivityAt ?? updatedAt,
    cursor: messageCursor(messages.at(-1)),
  };
  if (cursor !== update.cursor) {
    const replaceFrom = afterCursor(messages, cursor);
    update.replaceFrom = replaceFrom;
    update.patch = { messages: messages.slice(replaceFrom), stats, updatedAt, endedAt, sizeBytes, segmentCount, model, modelLabel, title };
  }
  return update;
}
