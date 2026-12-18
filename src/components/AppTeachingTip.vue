<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, watch } from "vue";
import AppIcon from "./AppIcon.vue";

export interface TeachingTipStep {
  id: string;
  anchor: "brand" | "sources" | "search" | "queue" | "mcp" | "settings";
  title: string;
  body: string;
  actionKey?: "plugins" | "mcp" | "settings";
  actionLabel?: string;
}

const props = defineProps<{
  step: TeachingTipStep | null;
  stepIndex: number;
  totalSteps: number;
}>();

const emit = defineEmits<{
  next: [];
  skip: [];
  action: [actionKey: NonNullable<TeachingTipStep["actionKey"]>];
}>();

const TIP_WIDTH = 316;
const VIEWPORT_MARGIN = 12;
const VERTICAL_OFFSET = 12;

const coordsByStep = reactive<
  Record<string, { top: number; left: number; tailOffset: number }>
>({});

const isLastStep = computed(() => props.stepIndex >= props.totalSteps - 1);

const activeCoords = computed(() => {
  if (!props.step) return { top: 68, left: 24, tailOffset: 32 };
  return coordsByStep[props.step.id] ?? { top: 68, left: 24, tailOffset: 32 };
});

function measureStep(targetStep: TeachingTipStep | null) {
  if (!targetStep || typeof window === "undefined" || typeof document === "undefined") {
    return;
  }
  const el = document.querySelector(
    `[data-tour-anchor="${targetStep.anchor}"]`,
  ) as HTMLElement | null;
  const vw = window.innerWidth || 1280;
  const effectiveWidth = Math.min(TIP_WIDTH, Math.max(220, vw - VIEWPORT_MARGIN * 2));

  if (!el) {
    coordsByStep[targetStep.id] = {
      top: 68,
      left: VIEWPORT_MARGIN + 12,
      tailOffset: 28,
    };
    return;
  }

  const rect = el.getBoundingClientRect();
  const anchorCenterX = rect.left + rect.width / 2;
  const rawLeft = anchorCenterX - effectiveWidth / 2;
  const clampedLeft = Math.min(
    Math.max(VIEWPORT_MARGIN, Math.round(rawLeft)),
    Math.max(VIEWPORT_MARGIN, vw - effectiveWidth - VIEWPORT_MARGIN),
  );
  const tailOffset = Math.min(
    Math.max(22, Math.round(anchorCenterX - clampedLeft)),
    effectiveWidth - 22,
  );
  const top = Math.max(52, Math.round(rect.bottom + VERTICAL_OFFSET));

  coordsByStep[targetStep.id] = {
    top,
    left: clampedLeft,
    tailOffset,
  };
}

function handleViewportChange() {
  measureStep(props.step);
}

function onKeyDown(event: KeyboardEvent) {
  if (!props.step) return;
  if (event.key === "Escape") {
    event.preventDefault();
    emit("skip");
  }
}

watch(
  () => props.step,
  (next) => {
    if (!next) return;
    measureStep(next);
    void nextTick(() => measureStep(next));
  },
  { immediate: true },
);

onMounted(() => {
  window.addEventListener("resize", handleViewportChange);
  window.addEventListener("scroll", handleViewportChange, { passive: true });
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  window.removeEventListener("resize", handleViewportChange);
  window.removeEventListener("scroll", handleViewportChange);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <Teleport to="body">
    <Transition name="md3e-teaching-tip">
      <div
        v-if="step"
        :key="step.id"
        class="teaching-tip-positioner"
        :style="{
          top: `${activeCoords.top}px`,
          left: `${activeCoords.left}px`,
        }"
      >
        <div
          class="teaching-tip-surface"
          role="dialog"
          :aria-label="step.title"
        >
          <span
            class="teaching-tip-tail"
            :style="{ left: `${activeCoords.tailOffset}px` }"
            aria-hidden="true"
          />

          <div class="teaching-tip-head">
            <h3 class="teaching-tip-title">{{ step.title }}</h3>
            <button
              type="button"
              class="md3e-icon-trigger"
              style="width: 26px; height: 26px; margin-right: -4px"
              aria-label="关闭引导"
              @click="emit('skip')"
            >
              <AppIcon name="close" :size="15" />
            </button>
          </div>

          <p class="teaching-tip-body">{{ step.body }}</p>

          <div class="teaching-tip-footer">
            <span
              v-if="totalSteps > 1"
              class="teaching-tip-step md3e-tabular"
            >
              {{ stepIndex + 1 }} / {{ totalSteps }}
            </span>

            <div class="teaching-tip-actions">
              <button
                v-if="totalSteps > 1 && !isLastStep"
                type="button"
                class="reader-text-trigger"
                @click="emit('skip')"
              >
                跳过
              </button>
              <button
                v-if="step.actionKey && step.actionLabel"
                type="button"
                class="reader-text-trigger is-primary"
                @click="emit('action', step.actionKey)"
              >
                {{ step.actionLabel }}
              </button>
              <button
                type="button"
                class="md3e-btn md3e-btn--filled md3e-btn--sm"
                @click="emit('next')"
              >
                {{ totalSteps <= 1 ? "知道了" : isLastStep ? "完成" : "下一步" }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
