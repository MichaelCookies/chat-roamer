import type { ContextMail, MailTarget } from "./types";

export function isMailNeedsReview(
  item: Pick<ContextMail, "status" | "interruptedAt" | "isNewConversation" | "lastError">,
): boolean {
  return (
    item.status === "needs_review" ||
    (item.status === "queued" && Boolean(item.interruptedAt || item.isNewConversation || item.lastError))
  );
}

export function isPendingMail(
  item: Pick<ContextMail, "status" | "interruptedAt">,
): boolean {
  return (
    item.status === "queued" ||
    item.status === "running" ||
    item.status === "needs_review" ||
    item.status === "paused_hop_limit"
  );
}

export function isAutoClaimableMail(
  item: Pick<ContextMail, "status" | "interruptedAt" | "isNewConversation" | "lastError">,
): boolean {
  return item.status === "queued" && !isMailNeedsReview(item);
}

// 新建任务里的工作区只是 CLI 的启动目录，不是可投递地址。
export function matchesMailAddress(mail: ContextMail, addr: MailTarget, dirs?: ReadonlySet<string | undefined>) {
  if (mail.targetSource !== addr.targetSource) return false;
  if (mail.targetConversationId) return mail.targetConversationId === addr.targetConversationId;
  return !mail.isNewConversation && !!mail.targetCwd &&
    (dirs ? dirs.has(mail.targetCwd) : mail.targetCwd === addr.targetCwd);
}

/** 只有明确只读的调用，桥接层才可以在响应丢失后透明重放。 */
export function isMutatingTool(name: unknown, args: unknown): boolean {
  if (name === "roamer_sources" || name === "roamer_read" || name === "roamer_search") return false;
  if (name !== "roamer_task" || !args || typeof args !== "object") return true;
  const { action } = args as { action?: unknown };
  return action !== "status" && action !== "wait" && action !== "probe";
}
