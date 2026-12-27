export interface ViewportBox {
  top: number;
  bottom: number;
}

export interface ElementRectBox {
  top: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * 判定正文流末尾执行卡右下角的「停止运行」按钮是否真实、完整且无遮挡地露出在可视区内（扣除底部悬浮栏遮挡高度）。
 * 只要按钮未渲染、尺寸为 0、滚出视口上下边界、或被悬浮底栏遮挡哪怕一部分，均返回 false，由悬浮底栏接力展示「停止运行」。
 */
export function isInlineStopUnobstructed(
  stopRect: ElementRectBox | null | undefined,
  viewportRect: ViewportBox,
  dockRect?: ViewportBox | null,
): boolean {
  if (!stopRect || stopRect.width <= 0 || stopRect.height <= 0) {
    return false;
  }
  const effectiveTop = viewportRect.top + 4;
  const effectiveBottom =
    dockRect && dockRect.bottom > dockRect.top
      ? Math.min(viewportRect.bottom, dockRect.top - 6)
      : viewportRect.bottom;
  if (effectiveBottom <= effectiveTop) {
    return false;
  }
  return stopRect.top >= effectiveTop && stopRect.bottom <= effectiveBottom;
}

export function measureReaderInlineStopUnobstructed(
  streamRootEl: ParentNode | null | undefined,
  scrollViewportEl: HTMLElement | null | undefined,
  floatingWrapEl: HTMLElement | null | undefined,
): boolean {
  if (!streamRootEl || typeof window === "undefined") {
    return false;
  }
  const inlineStopBtn = streamRootEl.querySelector<HTMLElement>('[data-reader-inline-stop="true"]');
  if (!inlineStopBtn) {
    return false;
  }
  const br = inlineStopBtn.getBoundingClientRect();
  const stopBox: ElementRectBox = {
    top: br.top,
    bottom: br.bottom,
    width: br.width,
    height: br.height,
  };
  const vpRect = scrollViewportEl
    ? scrollViewportEl.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight };
  const dockBarEl =
    floatingWrapEl?.querySelector<HTMLElement>(".reader-floating-dock") ?? floatingWrapEl ?? null;
  let dockBox: ViewportBox | null = null;
  if (dockBarEl && !dockBarEl.classList.contains("is-dock-hidden")) {
    const dr = dockBarEl.getBoundingClientRect();
    if (dr.height > 0 && dr.width > 0) {
      dockBox = { top: dr.top, bottom: dr.bottom };
    }
  }
  return isInlineStopUnobstructed(
    stopBox,
    { top: vpRect.top, bottom: vpRect.bottom },
    dockBox,
  );
}
