import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch, type ComputedRef, type Ref } from "vue";
import type { LocationQuery } from "vue-router";
import type { ConversationDetail } from "../../shared/types";
import { getReadingProgressForSource, saveReadingProgress, type ReadingProgressEntry } from "../lib/progress";
import { measureReaderInlineStopUnobstructed } from "../lib/reader-stop-handoff";
import { getAppScrollEl, getAppScrollHeight, getAppScrollTop, getAppViewportHeight, scrollAppBy, scrollAppTo } from "../lib/scroll-viewport";

export const INITIAL_WINDOW = 12;
export const LOAD_STEP = 24;
const JUMP_BEFORE = 6;
const JUMP_AFTER = 14;

export interface ReaderViewportOptions {
  detail: Ref<ConversationDetail | null>;
  sourceId: ComputedRef<string>;
  conversationId: ComputedRef<string>;
  progressKey: ComputedRef<string>;
  totalTurns: ComputedRef<number>;
  composerOpen: Ref<boolean>;
  entryPosition: Readonly<Ref<"top" | "bottom" | "smart">>;
  isLocalAssistant: ComputedRef<boolean>;
  getQuery: () => LocationQuery;
}

export function useReaderViewport(opts: ReaderViewportOptions) {
  const { detail, sourceId, conversationId, progressKey, totalTurns, composerOpen, entryPosition, isLocalAssistant, getQuery } = opts;

  const tocOpen = ref(false);
  const viewMenuOpen = ref(false);
  const activeTurn = ref(1);
  const highlightedMessageId = ref("");
  const resumePrompt = ref<ReadingProgressEntry | null>(null);
  const hasUpdates = ref(false);
  const isAtTop = ref(true);
  const inlineStopUnobstructed = ref(false);
  const canScrollVertically = ref(false);
  const dockHidden = ref(false);
  const dockHovered = ref(false);
  const dockFocused = ref(false);

  const windowStart = ref(0);
  const windowEnd = ref(INITIAL_WINDOW);
  const bottomSentinelRef = ref<HTMLElement | null>(null);
  const streamContainerRef = ref<HTMLElement | null>(null);
  const floatingWrapRef = ref<HTMLElement | null>(null);

  const totalMessages = computed(() => detail.value?.messages.length ?? 0);
  const visibleMessages = computed(() => (detail.value ? detail.value.messages.slice(windowStart.value, windowEnd.value) : []));
  const hiddenEarlierCount = computed(() => windowStart.value);
  const hiddenLaterCount = computed(() => Math.max(0, totalMessages.value - windowEnd.value));

  const dockPinnedVisible = computed(
    () =>
      composerOpen.value ||
      tocOpen.value ||
      viewMenuOpen.value ||
      hasUpdates.value ||
      dockHovered.value ||
      dockFocused.value ||
      !canScrollVertically.value,
  );
  const isDockHidden = computed(() => dockHidden.value && !dockPinnedVisible.value);

  let bottomObserver: IntersectionObserver | null = null;
  let inlineStopResizeObserver: ResizeObserver | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let progressTimer: ReturnType<typeof setTimeout> | null = null;
  let programmaticScrollTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollRafId: number | null = null;
  let isProgrammaticScroll = false;
  let pinnedAfterJump = false;
  let pinnedScrollY = 0;
  let lastDockScrollTop = 0;
  let dockScrollDelta = 0;
  let isWindowUpdating = false;
  let progressSaveFrozen = false;
  let landingScrollAnchor = 0;
  let unmounted = false;
  const pendingRafIds = new Set<number>();

  function scheduleRaf(cb: () => void) {
    if (unmounted || typeof requestAnimationFrame !== "function") return;
    const rafId = requestAnimationFrame(() => {
      pendingRafIds.delete(rafId);
      if (!unmounted) cb();
    });
    pendingRafIds.add(rafId);
  }

  function lockProgrammaticTurn(turnNumber: number, durationMs = 520) {
    activeTurn.value = turnNumber;
    isProgrammaticScroll = true;
    pinnedAfterJump = true;
    pinnedScrollY = getAppScrollTop();
    if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
    programmaticScrollTimer = setTimeout(() => {
      isProgrammaticScroll = false;
      pinnedScrollY = getAppScrollTop();
      lastDockScrollTop = pinnedScrollY;
      dockScrollDelta = 0;
      programmaticScrollTimer = null;
    }, durationMs);
  }

  function unlockManualScroll() {
    isProgrammaticScroll = false;
    pinnedAfterJump = false;
    if (programmaticScrollTimer) {
      clearTimeout(programmaticScrollTimer);
      programmaticScrollTimer = null;
    }
  }

  function getViewportReadingAnchorY(): number {
    const scrollEl = getAppScrollEl();
    const containerTop = scrollEl ? scrollEl.getBoundingClientRect().top : 56;
    const vh = getAppViewportHeight();
    const offset = Math.min(360, Math.max(180, Math.round(vh * 0.38)));
    return containerTop + offset;
  }

  function onManualScrollInput(event: Event) {
    const target = event.target instanceof Element ? event.target : null;
    if (target && (target.closest(".reader-outline-aside") || target.closest(".reader-toc-popover"))) {
      return;
    }
    unlockManualScroll();
  }

  function syncActiveTurnFromViewport() {
    if (isProgrammaticScroll || !detail.value) return;
    if (pinnedAfterJump) {
      if (Math.abs(getAppScrollTop() - pinnedScrollY) <= 24) return;
      pinnedAfterJump = false;
    }
    const cards = document.querySelectorAll<HTMLElement>(".chat-turn-card[data-turn]");
    if (cards.length === 0) return;

    const top = getAppScrollTop();
    const vh = getAppViewportHeight();
    const sh = getAppScrollHeight();
    if (windowStart.value === 0 && top <= 24) {
      const firstTurn = Number(cards[0].dataset.turn || 0);
      if (firstTurn > 0) {
        activeTurn.value = firstTurn;
        return;
      }
    }
    if (hiddenLaterCount.value === 0 && top > 0 && sh - top - vh <= 40) {
      const tailTurn = Number(cards[cards.length - 1].dataset.turn || 0);
      if (tailTurn > 0) {
        activeTurn.value = tailTurn;
        return;
      }
    }

    const anchorY = getViewportReadingAnchorY();
    let currentTurn = Number(cards[0].dataset.turn || 0);
    for (const card of cards) {
      const turn = Number(card.dataset.turn || 0);
      if (!turn) continue;
      if (card.getBoundingClientRect().top <= anchorY) currentTurn = turn;
      else break;
    }
    if (currentTurn > 0) activeTurn.value = currentTurn;
  }

  function syncInlineStopState() {
    inlineStopUnobstructed.value = measureReaderInlineStopUnobstructed(
      streamContainerRef.value,
      getAppScrollEl(),
      floatingWrapRef.value,
    );
  }

  function syncScrollEdgeState() {
    const top = getAppScrollTop();
    const vh = getAppViewportHeight();
    const sh = getAppScrollHeight();
    isAtTop.value = windowStart.value === 0 && top <= 120;
    canScrollVertically.value = windowStart.value > 0 || hiddenLaterCount.value > 0 || sh > vh + 32;
    syncInlineStopState();
  }

  function resetDockVisibility() {
    dockHidden.value = false;
    lastDockScrollTop = getAppScrollTop();
    dockScrollDelta = 0;
  }

  function onDockFocusOut(floatingEl: HTMLElement | null, event: FocusEvent) {
    if (!floatingEl?.contains(event.relatedTarget as Node | null)) {
      dockFocused.value = false;
    }
  }

  function syncDockVisibility() {
    const top = getAppScrollTop();
    const vh = getAppViewportHeight();
    const sh = getAppScrollHeight();
    if (isProgrammaticScroll || isWindowUpdating) {
      lastDockScrollTop = top;
      dockScrollDelta = 0;
      return;
    }
    const nearTop = windowStart.value === 0 && top < 60;
    const nearBottom = hiddenLaterCount.value === 0 && sh - top - vh < 48;
    if (dockPinnedVisible.value || nearTop || nearBottom) {
      dockHidden.value = false;
      lastDockScrollTop = top;
      dockScrollDelta = 0;
      return;
    }
    const delta = top - lastDockScrollTop;
    lastDockScrollTop = top;
    if (delta === 0) return;
    if ((delta > 0 && dockScrollDelta < 0) || (delta < 0 && dockScrollDelta > 0)) dockScrollDelta = 0;
    dockScrollDelta += delta;
    if (dockScrollDelta >= 28) {
      dockHidden.value = true;
      dockScrollDelta = 0;
    } else if (dockScrollDelta <= -16) {
      dockHidden.value = false;
      dockScrollDelta = 0;
    }
  }

  function onViewportScroll() {
    if (scrollRafId !== null) return;
    scrollRafId = requestAnimationFrame(() => {
      scrollRafId = null;
      if (
        progressSaveFrozen &&
        !isProgrammaticScroll &&
        Math.abs(getAppScrollTop() - landingScrollAnchor) >= Math.max(240, getAppViewportHeight() * 1.1)
      ) {
        progressSaveFrozen = false;
      }
      syncScrollEdgeState();
      syncDockVisibility();
      syncActiveTurnFromViewport();
    });
  }

  function onCapturedScroll(event: Event) {
    const mainEl = getAppScrollEl();
    if (event.target === mainEl || event.target === document) onViewportScroll();
  }

  function observeBottomSentinel() {
    bottomObserver?.disconnect();
    bottomObserver = null;
    inlineStopResizeObserver?.disconnect();
    inlineStopResizeObserver = null;
    if (typeof IntersectionObserver === "undefined") return;
    if (!bottomSentinelRef.value || hiddenLaterCount.value === 0) return;
    bottomObserver = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadLater();
      },
      { root: getAppScrollEl(), rootMargin: "850px 0px", threshold: 0 },
    );
    bottomObserver.observe(bottomSentinelRef.value);
  }

  function observeInlineStopGeometry() {
    inlineStopResizeObserver?.disconnect();
    inlineStopResizeObserver = null;
    if (typeof ResizeObserver === "undefined") return;
    if (!streamContainerRef.value && !floatingWrapRef.value) return;
    inlineStopResizeObserver = new ResizeObserver(() => {
      syncInlineStopState();
    });
    if (streamContainerRef.value) inlineStopResizeObserver.observe(streamContainerRef.value);
    if (floatingWrapRef.value) inlineStopResizeObserver.observe(floatingWrapRef.value);
  }

  async function refreshObservers() {
    await nextTick();
    if (unmounted) return;
    observeBottomSentinel();
    observeInlineStopGeometry();
    syncScrollEdgeState();
    scheduleRaf(syncScrollEdgeState);
  }

  watch([streamContainerRef, floatingWrapRef, isDockHidden], () => {
    observeInlineStopGeometry();
    syncInlineStopState();
    scheduleRaf(syncInlineStopState);
  });

  async function loadEarlier() {
    if (!detail.value || windowStart.value <= 0 || isWindowUpdating) return;
    isWindowUpdating = true;
    const anchorCard = document.querySelector<HTMLElement>(".chat-turn-card");
    const prevTop = anchorCard?.getBoundingClientRect().top ?? 0;
    windowStart.value = Math.max(0, windowStart.value - LOAD_STEP);
    await nextTick();
    if (anchorCard) {
      const delta = anchorCard.getBoundingClientRect().top - prevTop;
      if (Math.abs(delta) > 0.5) scrollAppBy(0, delta);
    }
    observeBottomSentinel();
    isWindowUpdating = false;
  }

  async function loadLater() {
    if (!detail.value || windowEnd.value >= totalMessages.value || isWindowUpdating) return;
    isWindowUpdating = true;
    windowEnd.value = Math.min(totalMessages.value, windowEnd.value + LOAD_STEP);
    await refreshObservers();
    isWindowUpdating = false;
  }

  async function jumpToStart() {
    if (!detail.value) return;
    isAtTop.value = true;
    const firstTurn = detail.value.messages[0]?.turnNumber ?? 1;
    windowStart.value = 0;
    windowEnd.value = Math.min(totalMessages.value, INITIAL_WINDOW);
    await refreshObservers();
    if (getAppScrollTop() > getAppViewportHeight() * 2) {
      lockProgrammaticTurn(firstTurn, 180);
      scrollAppTo({ top: 0, behavior: "auto" });
    } else {
      lockProgrammaticTurn(firstTurn, 650);
      scrollAppTo({ top: 0, behavior: "smooth" });
    }
    isAtTop.value = true;
  }

  async function jumpToEnd() {
    hasUpdates.value = false;
    if (!detail.value) return;
    isAtTop.value = false;
    tocOpen.value = false;
    const total = totalMessages.value;
    const wasCrossed = windowEnd.value < total;
    windowEnd.value = total;
    windowStart.value = Math.max(0, total - INITIAL_WINDOW);
    await refreshObservers();
    isAtTop.value = false;
    const lastMsg = detail.value.messages[total - 1];
    if (lastMsg) {
      const target = document.getElementById(`turn-${lastMsg.id}`);
      const vh = getAppViewportHeight();
      const dist = target ? Math.abs(target.getBoundingClientRect().bottom - vh) : 0;
      if (wasCrossed || dist > vh * 2) {
        lockProgrammaticTurn(lastMsg.turnNumber, 180);
        scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
        scheduleRaf(() => {
          scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
          pinnedScrollY = getAppScrollTop();
          isAtTop.value = false;
        });
      } else {
        lockProgrammaticTurn(lastMsg.turnNumber, 650);
        target?.scrollIntoView({ behavior: "smooth", block: "end" });
        isAtTop.value = false;
      }
    }
  }

  function pulseHighlight(rawId: string) {
    highlightedMessageId.value = rawId;
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(() => { highlightedMessageId.value = ""; }, 2600);
  }

  function dismissResumePrompt() {
    resumePrompt.value = null;
    progressSaveFrozen = false;
    if (detail.value && activeTurn.value > 2) {
      const targetMsg = detail.value.messages.find((m) => m.role === "user" && m.turnNumber === activeTurn.value);
      if (targetMsg) saveReadingProgress(progressKey.value, activeTurn.value, targetMsg.id);
    }
  }

  async function scrollToTurn(id: string, turnNumber: number) {
    if (!detail.value) return;
    tocOpen.value = false;
    resumePrompt.value = null;
    progressSaveFrozen = false;
    const idx = detail.value.messages.findIndex((m) => m.id === id);
    const crossedWindow = idx >= 0 && (idx < windowStart.value || idx >= windowEnd.value);
    if (crossedWindow) {
      windowStart.value = Math.max(0, idx - JUMP_BEFORE);
      windowEnd.value = Math.min(totalMessages.value, idx + JUMP_AFTER);
      await refreshObservers();
    }
    const target = document.getElementById(`turn-${id}`);
    if (target) {
      const vh = getAppViewportHeight();
      const dist = Math.abs(target.getBoundingClientRect().top - 88);
      if (crossedWindow || dist > vh * 2) {
        lockProgrammaticTurn(turnNumber, 180);
        target.scrollIntoView({ behavior: "auto", block: "start" });
        scheduleRaf(() => {
          target.scrollIntoView({ behavior: "auto", block: "start" });
          pinnedScrollY = getAppScrollTop();
        });
      } else {
        lockProgrammaticTurn(turnNumber, 650);
        target.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      pulseHighlight(id);
    } else {
      lockProgrammaticTurn(turnNumber, 180);
    }
  }

  function findTargetIndex(): { idx: number; id: string } | null {
    if (!detail.value) return null;
    const query = getQuery();
    const msgId = typeof query.msg === "string" ? query.msg : "";
    const turnQuery = typeof query.turn === "string" ? Number(query.turn) : 0;
    if (msgId) {
      const idx = detail.value.messages.findIndex((m) => m.id === msgId);
      if (idx >= 0) return { idx, id: msgId };
    }
    if (turnQuery > 0) {
      const idx = detail.value.messages.findIndex((m) => m.turnNumber === turnQuery);
      if (idx >= 0) return { idx, id: detail.value.messages[idx].id };
    }
    return null;
  }

  async function scrollToQueryTarget() {
    const found = findTargetIndex();
    if (!found || !detail.value) return;
    const total = totalMessages.value;
    const crossedWindow = found.idx < windowStart.value || found.idx >= windowEnd.value;
    if (crossedWindow) {
      windowStart.value = Math.max(0, found.idx - JUMP_BEFORE);
      windowEnd.value = Math.min(total, found.idx + JUMP_AFTER);
      await refreshObservers();
    }
    const targetEl = document.getElementById(`turn-${found.id}`);
    if (targetEl) {
      const targetTurn = detail.value.messages[found.idx].turnNumber;
      const vh = getAppViewportHeight();
      const dist = Math.abs(targetEl.getBoundingClientRect().top - 88);
      if (crossedWindow || dist > vh * 2) {
        lockProgrammaticTurn(targetTurn, 180);
        targetEl.scrollIntoView({ behavior: "auto", block: "start" });
        scheduleRaf(() => {
          targetEl.scrollIntoView({ behavior: "auto", block: "start" });
          pinnedScrollY = getAppScrollTop();
        });
      } else {
        lockProgrammaticTurn(targetTurn, 650);
        targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      pulseHighlight(found.id);
    }
  }

  function scrollToTop() {
    tocOpen.value = false;
    isAtTop.value = true;
    if (windowStart.value > 0) {
      void jumpToStart();
    } else {
      const firstTurn = detail.value?.messages[0]?.turnNumber ?? 1;
      const far = getAppScrollTop() > getAppViewportHeight() * 2;
      lockProgrammaticTurn(firstTurn, far ? 180 : 650);
      scrollAppTo({ top: 0, behavior: far ? "auto" : "smooth" });
    }
  }

  function handleEdgeJump() {
    if (isAtTop.value) void jumpToEnd();
    else scrollToTop();
  }

  async function applyLoadedPosition(loaded: ConversationDetail, isStillCurrent: () => boolean) {
    const id = conversationId.value;
    const total = loaded.messages.length;
    const found = findTargetIndex();
    const openAtBottom =
      !found &&
      total > 0 &&
      (entryPosition.value === "bottom" || (entryPosition.value === "smart" && isLocalAssistant.value));

    let landingTurn = 1;
    if (found) {
      windowStart.value = Math.max(0, found.idx - JUMP_BEFORE);
      windowEnd.value = Math.min(total, found.idx + JUMP_AFTER);
      landingTurn = loaded.messages[found.idx]?.turnNumber ?? 1;
    } else if (openAtBottom) {
      windowStart.value = Math.max(0, total - INITIAL_WINDOW);
      windowEnd.value = total;
      const lastTurn = loaded.messages[total - 1]?.turnNumber ?? loaded.stats.turnCount ?? 1;
      landingTurn = Math.max(1, lastTurn);
      activeTurn.value = landingTurn;
    } else {
      windowStart.value = 0;
      windowEnd.value = Math.min(total, INITIAL_WINDOW);
      landingTurn = Math.max(1, loaded.messages[0]?.turnNumber ?? 1);
      scrollAppTo({ top: 0, behavior: "auto" });
    }

    const saved = !found ? getReadingProgressForSource(sourceId.value, id) : null;
    if (
      saved &&
      saved.turnNumber > 2 &&
      saved.turnNumber <= loaded.stats.turnCount &&
      Math.abs(saved.turnNumber - landingTurn) >= 2
    ) {
      resumePrompt.value = saved;
      progressSaveFrozen = true;
      if (progressTimer) {
        clearTimeout(progressTimer);
        progressTimer = null;
      }
    } else {
      resumePrompt.value = null;
      progressSaveFrozen = false;
    }

    await refreshObservers();
    if (!isStillCurrent()) return;
    if (found) {
      await scrollToQueryTarget();
      landingScrollAnchor = getAppScrollTop();
    } else if (openAtBottom) {
      const lastTurn = loaded.messages[total - 1]?.turnNumber ?? loaded.stats.turnCount ?? 1;
      const singleTurnFitsNearly =
        (loaded.stats.turnCount ?? 1) <= 1 &&
        getAppScrollHeight() - getAppViewportHeight() <= 180;
      if (singleTurnFitsNearly) {
        scrollAppTo({ top: 0, behavior: "auto" });
        landingScrollAnchor = 0;
      } else {
        lockProgrammaticTurn(Math.max(1, lastTurn), 220);
        scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
        scheduleRaf(() => {
          if (!isStillCurrent()) return;
          if (
            (loaded.stats.turnCount ?? 1) <= 1 &&
            getAppScrollHeight() - getAppViewportHeight() <= 180
          ) {
            scrollAppTo({ top: 0, behavior: "auto" });
          } else {
            scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
          }
          pinnedScrollY = getAppScrollTop();
          landingScrollAnchor = pinnedScrollY;
          lastDockScrollTop = pinnedScrollY;
          dockScrollDelta = 0;
          dockHidden.value = false;
        });
      }
    } else {
      landingScrollAnchor = getAppScrollTop();
    }
  }

  async function expandAllForPrint() {
    if (detail.value && (windowStart.value > 0 || windowEnd.value < totalMessages.value)) {
      windowStart.value = 0;
      windowEnd.value = totalMessages.value;
      await nextTick();
    }
  }

  function isScrolledNearTail(threshold = 96) {
    return hiddenLaterCount.value === 0 && getAppScrollHeight() - getAppScrollTop() - getAppViewportHeight() < threshold;
  }

  async function syncWindowAfterReload(prevTotal: number, nextTotal: number, follow: boolean, isStillCurrent: () => boolean) {
    if (follow) {
      windowEnd.value = nextTotal;
      windowStart.value = Math.min(windowStart.value, Math.max(0, nextTotal - INITIAL_WINDOW));
      activeTurn.value = totalTurns.value;
      hasUpdates.value = false;
      await refreshObservers();
      if (!isStillCurrent()) return;
      scrollAppTo({ top: getAppScrollHeight(), behavior: "auto" });
      syncScrollEdgeState();
    } else {
      windowStart.value = Math.min(windowStart.value, Math.max(0, nextTotal - 1));
      windowEnd.value = Math.min(Math.max(windowEnd.value, INITIAL_WINDOW), nextTotal);
      if (nextTotal > prevTotal) hasUpdates.value = true;
      await refreshObservers();
    }
  }

  async function handleLivePatch(follow: boolean, atTail: boolean, aborted: () => boolean) {
    const total = totalMessages.value;
    windowStart.value = Math.min(windowStart.value, Math.max(0, total - 1));
    windowEnd.value = atTail ? total : Math.min(windowEnd.value, total);
    if (follow) activeTurn.value = totalTurns.value;
    hasUpdates.value = !follow;
    await refreshObservers();
    if (follow && !aborted()) scrollAppTo({ top: getAppScrollHeight() });
  }

  watch(dockPinnedVisible, (pinned) => {
    if (pinned) {
      dockHidden.value = false;
      dockScrollDelta = 0;
    }
  });

  watch(activeTurn, (turn) => {
    if (!detail.value || turn <= 2 || progressSaveFrozen) return;
    if (progressTimer) clearTimeout(progressTimer);
    const currentKey = progressKey.value;
    const targetMsg = detail.value.messages.find((m) => m.role === "user" && m.turnNumber === turn);
    if (!targetMsg) return;
    progressTimer = setTimeout(() => saveReadingProgress(currentKey, turn, targetMsg.id), 400);
  });

  onMounted(() => {
    document.addEventListener("scroll", onCapturedScroll, { capture: true, passive: true });
    window.addEventListener("resize", onViewportScroll, { passive: true });
    window.addEventListener("wheel", onManualScrollInput, { passive: true });
    window.addEventListener("touchmove", onManualScrollInput, { passive: true });
  });

  onBeforeUnmount(() => {
    unmounted = true;
    bottomObserver?.disconnect();
    if (scrollRafId !== null) cancelAnimationFrame(scrollRafId);
    for (const rafId of pendingRafIds) cancelAnimationFrame(rafId);
    pendingRafIds.clear();
    if (programmaticScrollTimer) clearTimeout(programmaticScrollTimer);
    if (highlightTimer) clearTimeout(highlightTimer);
    if (progressTimer) clearTimeout(progressTimer);
    document.removeEventListener("scroll", onCapturedScroll, true);
    window.removeEventListener("resize", onViewportScroll);
    window.removeEventListener("wheel", onManualScrollInput);
    window.removeEventListener("touchmove", onManualScrollInput);
  });

  return {
    tocOpen, viewMenuOpen, activeTurn, highlightedMessageId, resumePrompt, hasUpdates,
    isAtTop, inlineStopUnobstructed, syncInlineStopState, streamContainerRef, floatingWrapRef,
    canScrollVertically, isDockHidden, dockHovered, dockFocused,
    windowStart, windowEnd, bottomSentinelRef, totalMessages, visibleMessages,
    hiddenEarlierCount, hiddenLaterCount, onDockFocusOut, unlockManualScroll,
    resetDockVisibility, loadEarlier, loadLater, jumpToStart, jumpToEnd,
    scrollToTurn, dismissResumePrompt, scrollToQueryTarget, handleEdgeJump, applyLoadedPosition,
    expandAllForPrint, isScrolledNearTail, syncWindowAfterReload, handleLivePatch,
  };
}
