import type { ContextMail } from "./types";

export function isMailNeedsReview(
  item: Pick<ContextMail, "status" | "interruptedAt">,
): boolean {
  return (
    item.status === "needs_review" ||
    (item.status === "queued" && Boolean(item.interruptedAt))
  );
}

export function isPendingMail(
  item: Pick<ContextMail, "status" | "interruptedAt">,
): boolean {
  return (
    item.status === "queued" ||
    item.status === "running" ||
    item.status === "needs_review"
  );
}

export function isAutoClaimableMail(
  item: Pick<ContextMail, "status" | "interruptedAt">,
): boolean {
  return item.status === "queued" && !item.interruptedAt;
}
