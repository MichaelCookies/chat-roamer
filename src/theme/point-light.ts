import { LIGHT_TARGETS, type LightTarget } from "../../shared/theme-ui";

/** 当前主题共享一个指针观察器。包只能选择宿主槽位，不能指定 DOM 选择器。 */
export function observePointLight(doc: Document, targets: readonly LightTarget[] = LIGHT_TARGETS) {
  const win = doc.defaultView!;
  const reduced = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  const allowed = new Set<string>(targets);
  let active: HTMLElement | null = null;
  let pointer: number | undefined;

  function clear() {
    if (active) {
      delete active.dataset.lightState;
      active.style.removeProperty("--light-x");
      active.style.removeProperty("--light-y");
    }
    active = null;
    pointer = undefined;
  }

  function surface(target: EventTarget | null) {
    if (!(target instanceof win.Element)) return null;
    const el = target.closest<HTMLElement>("[data-ui-optic]");
    return el && allowed.has(el.dataset.uiOptic ?? "") ? el : null;
  }

  function handle(event: PointerEvent) {
    if (pointer !== undefined && pointer !== event.pointerId && active?.isConnected) {
      // 悬停的鼠标不能阻塞随后触屏按下；另一根手指抬起也不能熄灭主触点。
      if (event.type !== "pointerdown" || active.dataset.lightState === "press") return;
      clear();
    }
    if (reduced?.matches || event.type === "pointercancel" || event.type === "lostpointercapture" ||
        (event.type === "pointerup" && event.pointerType === "touch")) return clear();
    if (event.type === "pointerout") {
      if (surface(event.relatedTarget) !== active) clear();
      return;
    }
    const el = surface(event.target);
    if (!el) return clear();
    if (active !== el) clear();
    const rect = el.getBoundingClientRect();
    // 触屏隐式捕获可能把移出表面的坐标送回原节点。
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < 0 || y < 0 || x > rect.width || y > rect.height) return clear();
    active = el;
    pointer = event.pointerId;
    el.style.setProperty("--light-x", `${Math.round(x - el.clientLeft)}px`);
    el.style.setProperty("--light-y", `${Math.round(y - el.clientTop)}px`);
    el.dataset.lightState = event.type === "pointerdown" || event.buttons ? "press" : "hover";
  }

  const events = ["pointerover", "pointermove", "pointerdown", "pointerup", "pointerout", "pointercancel", "lostpointercapture"] as const;
  for (const type of events) doc.addEventListener(type, handle, { capture: true, passive: true });
  win.addEventListener("blur", clear);
  doc.addEventListener("visibilitychange", clear);
  reduced?.addEventListener("change", clear);
  return () => {
    for (const type of events) doc.removeEventListener(type, handle, true);
    win.removeEventListener("blur", clear);
    doc.removeEventListener("visibilitychange", clear);
    reduced?.removeEventListener("change", clear);
    clear();
  };
}
