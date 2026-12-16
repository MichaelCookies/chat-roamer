export interface FloatingMenuPlacement {
  direction: "up" | "down";
  maxListHeight?: number;
}

/**
 * 测量锚点在当前视口中的上下可用空间，自动决定浮层展开方向并按需约束列表滚动区高度，
 * 确保底部开关栏与自定义输入框不被视口边缘裁剪。
 */
export function computeMenuPlacement(
  anchorEl: HTMLElement | null | undefined,
  menuEl: HTMLElement | null | undefined,
  preferDir: "up" | "down" = "up",
  margin = 12,
): FloatingMenuPlacement {
  if (!anchorEl || typeof window === "undefined") {
    return { direction: preferDir };
  }
  const rect = anchorEl.getBoundingClientRect();
  const spaceAbove = Math.max(96, rect.top - 10 - margin);
  const spaceBelow = Math.max(96, window.innerHeight - rect.bottom - 10 - margin);

  const upperCard = menuEl?.querySelector<HTMLElement>(".model-group-card--upper");
  const footerCard = menuEl?.querySelector<HTMLElement>(".model-group-card--lower");
  const isGrouped = Boolean(upperCard);
  const listNaturalH = upperCard
    ? upperCard.scrollHeight
    : menuEl
      ? menuEl.scrollHeight
      : 260;
  const footerH = footerCard ? footerCard.offsetHeight : 0;
  const liftReserve = isGrouped ? 8 : 0;
  const neededH = listNaturalH + footerH + liftReserve;

  let direction: "up" | "down" = preferDir;
  if (preferDir === "down") {
    if (spaceBelow < neededH && spaceAbove > spaceBelow) direction = "up";
  } else if (spaceAbove < neededH && spaceBelow > spaceAbove) {
    direction = "down";
  }

  const availableH = direction === "down" ? spaceBelow : spaceAbove;
  if (neededH > availableH) {
    const capped = Math.max(116, Math.floor(availableH - footerH - liftReserve));
    return { direction, maxListHeight: capped };
  }
  return { direction };
}
