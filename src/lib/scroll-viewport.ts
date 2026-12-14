export function getAppScrollEl(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(".app-main");
}

export function getAppScrollTop(): number {
  const el = getAppScrollEl();
  if (el) return el.scrollTop;
  return typeof window !== "undefined" ? window.scrollY : 0;
}

export function getAppViewportHeight(): number {
  const el = getAppScrollEl();
  if (el && el.clientHeight > 0) return el.clientHeight;
  return typeof window !== "undefined" ? window.innerHeight : 800;
}

export function getAppScrollHeight(): number {
  const el = getAppScrollEl();
  if (el) return el.scrollHeight;
  return typeof document !== "undefined"
    ? document.documentElement.scrollHeight
    : 0;
}

export function scrollAppTo(options: ScrollToOptions): void {
  const el = getAppScrollEl();
  if (el) {
    el.scrollTo(options);
    return;
  }
  if (typeof window !== "undefined") {
    window.scrollTo(options);
  }
}

export function scrollAppBy(dx: number, dy: number): void {
  const el = getAppScrollEl();
  if (el) {
    el.scrollBy(dx, dy);
    return;
  }
  if (typeof window !== "undefined") {
    window.scrollBy(dx, dy);
  }
}
