import type { ContextMail, MailTarget } from "./types";

export function isMailNeedsReview(
  item: Pick<ContextMail, "status" | "interruptedAt" | "isNewConversation">,
): boolean {
  return (
    item.status === "needs_review" ||
    (item.status === "queued" && Boolean(item.interruptedAt || item.isNewConversation))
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
  item: Pick<ContextMail, "status" | "interruptedAt" | "isNewConversation">,
): boolean {
  return item.status === "queued" && !item.interruptedAt && !item.isNewConversation;
}

// 新建任务里的工作区只是 CLI 的启动目录，不是可投递地址。
export function matchesMailAddress(mail: ContextMail, addr: MailTarget, dirs?: ReadonlySet<string | undefined>) {
  if (mail.targetSource !== addr.targetSource) return false;
  if (mail.targetConversationId) return mail.targetConversationId === addr.targetConversationId;
  return !mail.isNewConversation && !!mail.targetCwd &&
    (dirs ? dirs.has(mail.targetCwd) : mail.targetCwd === addr.targetCwd);
}
