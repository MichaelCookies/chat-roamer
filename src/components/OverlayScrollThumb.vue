<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";

const props = defineProps<{
  scopeEl?: HTMLElement | null;
}>();

const visible = ref(false);
const thumbStyle = ref<Record<string, string>>({
  width: "6px",
  height: "0px",
  transform: "translate3d(0, 0, 0)",
});

const lastOffsets = new WeakMap<HTMLElement, { top: number; left: number }>();
let hideTimer: ReturnType<typeof setTimeout> | null = null;
let rafId: number | null = null;
let boundRoot: EventTarget | null = null;

function clearTimers() {
  if (hideTimer) {
    clearTimeout(hideTimer);
    hideTimer = null;
  }
  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
}

function updateThumbFor(el: HTMLElement) {
  const prev = lastOffsets.get(el);
  const curTop = el.scrollTop;
  const curLeft = el.scrollLeft;
  lastOffsets.set(el, { top: curTop, left: curLeft });

  const sh = el.scrollHeight;
  const ch = el.clientHeight;
  const sw = el.scrollWidth;
  const cw = el.clientWidth;

  const movedX =
    prev !== undefined
      ? Math.abs(curLeft - prev.left) > 0.5 && Math.abs(curTop - prev.top) <= 0.5
      : curLeft > 0.5 && curTop <= 0.5;
  const useHorizontal = sw > cw + 2 && (movedX || sh <= ch + 2);
  const useVertical = !useHorizontal && sh > ch + 2;

  if (!useVertical && !useHorizontal) return;

  const elRect = el.getBoundingClientRect();
  if (elRect.width <= 0 || elRect.height <= 0) return;

  const baseRect = props.scopeEl
    ? props.scopeEl.getBoundingClientRect()
    : { left: 0, top: 0 };

  if (useVertical) {
    const trackLen = Math.max(0, elRect.height - 8);
    if (trackLen < 16) return;
    const thumbLen = Math.max(28, Math.min(trackLen, Math.round((ch / sh) * trackLen)));
    const ratio = Math.min(1, Math.max(0, curTop / Math.max(1, sh - ch)));
    const x = Math.round(elRect.right - baseRect.left - 9);
    const y = Math.round(elRect.top - baseRect.top + 4 + ratio * (trackLen - thumbLen));
    thumbStyle.value = {
      width: "6px",
      height: `${thumbLen}px`,
      transform: `translate3d(${x}px, ${y}px, 0)`,
    };
  } else {
    const trackLen = Math.max(0, elRect.width - 8);
    if (trackLen < 16) return;
    const thumbLen = Math.max(28, Math.min(trackLen, Math.round((cw / sw) * trackLen)));
    const ratio = Math.min(1, Math.max(0, curLeft / Math.max(1, sw - cw)));
    const x = Math.round(elRect.left - baseRect.left + 4 + ratio * (trackLen - thumbLen));
    const y = Math.round(elRect.bottom - baseRect.top - 9);
    thumbStyle.value = {
      width: `${thumbLen}px`,
      height: "6px",
      transform: `translate3d(${x}px, ${y}px, 0)`,
    };
  }

  visible.value = true;
  if (hideTimer) clearTimeout(hideTimer);
  hideTimer = setTimeout(() => {
    visible.value = false;
    hideTimer = null;
  }, 1000);
}

function onCapturedScroll(event: Event) {
  const raw = event.target;
  const el =
    raw === document
      ? (document.scrollingElement as HTMLElement | null)
      : raw instanceof HTMLElement
        ? raw
        : null;
  if (!el) return;
  if (el.dataset.programmaticScroll === "1" || el.closest("[data-overlay-scroll='ignore']")) {
    return;
  }

  const closestDialog = el.closest("dialog");
  if (!props.scopeEl && closestDialog) {
    return;
  }
  if (props.scopeEl && closestDialog !== props.scopeEl) {
    return;
  }

  if (rafId !== null) cancelAnimationFrame(rafId);
  rafId = requestAnimationFrame(() => {
    rafId = null;
    updateThumbFor(el);
  });
}

function bindListener(target: EventTarget | null) {
  if (boundRoot === target) return;
  if (boundRoot) {
    boundRoot.removeEventListener("scroll", onCapturedScroll, true);
  }
  boundRoot = target;
  if (boundRoot) {
    boundRoot.addEventListener("scroll", onCapturedScroll, {
      capture: true,
      passive: true,
    });
  }
}

watch(
  () => props.scopeEl,
  (nextEl) => {
    if (nextEl !== undefined) {
      bindListener(nextEl);
    }
  },
);

onMounted(() => {
  bindListener(props.scopeEl !== undefined ? props.scopeEl : document);
});

onBeforeUnmount(() => {
  bindListener(null);
  clearTimers();
});
</script>

<template>
  <div
    class="md3e-overlay-scrollbar-thumb"
    :class="{ 'is-visible': visible }"
    :style="thumbStyle"
    aria-hidden="true"
  />
</template>
