<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { isMailNeedsReview } from "../../shared/mail-status";
import type { ContextMail, MailReference } from "../../shared/types";
import { formatMailOriginLabel, resolveMailTargetTitle } from "../lib/mail-display";
import { useSourcesStore } from "../stores/sources";
import AppIcon from "./AppIcon.vue";
import PluginIcon from "./PluginIcon.vue";

const props = withDefaults(
  defineProps<{
    item: ContextMail;
    scope: "global" | "current";
    running: boolean;
    canRunNow: boolean;
    busy: boolean;
    menuOpen: boolean;
    hintText: string;
    sourceUri?: string;
    cardClass?: string;
    menuWrapClass?: string;
  }>(),
  {
    sourceUri: "",
    cardClass: "",
    menuWrapClass: "pending-card-menu-wrap",
  },
);

const emit = defineEmits<{
  "toggle-menu": [];
  preview: [];
  "preview-ref": [refItem: MailReference];
  run: [];
  "retry-review": [];
  "resolve-review": [action: "done" | "cancel"];
  cancel: [];
  copy: [];
  "copy-pull": [];
  jump: [];
}>();

const sources = useSourcesStore();
const confirmingDanger = ref(false);
const reviewMenuOpen = ref(false);
const reviewMenuUp = ref(false);
const dotsMenuUp = ref(false);
const errorReasonOpen = ref(false);
const reviewMenuCurrentRef = ref<HTMLElement | null>(null);
const reviewMenuGlobalRef = ref<HTMLElement | null>(null);
const dotsMenuWrapRef = ref<HTMLElement | null>(null);

function shouldFlipMenuUp(anchorEl: HTMLElement | null, estimatedHeight: number): boolean {
  if (!anchorEl || typeof window === "undefined") return false;
  const rect = anchorEl.getBoundingClientRect();
  const scrollBox = anchorEl.closest(".md3e-dialog-body");
  const bounds = scrollBox
    ? scrollBox.getBoundingClientRect()
    : { top: 0, bottom: window.innerHeight };
  const spaceBelow = bounds.bottom - rect.bottom;
  const spaceAbove = rect.top - bounds.top;
  return spaceBelow < estimatedHeight && spaceAbove > spaceBelow;
}

watch(
  () => props.menuOpen,
  (open) => {
    if (open) {
      reviewMenuOpen.value = false;
      dotsMenuUp.value = shouldFlipMenuUp(dotsMenuWrapRef.value, 200);
    }
    if (!open) confirmingDanger.value = false;
  },
);

function toggleReviewMenu() {
  if (!reviewMenuOpen.value) {
    if (props.menuOpen) {
      emit("toggle-menu");
    }
    const anchor = props.scope === "global" ? reviewMenuGlobalRef.value : reviewMenuCurrentRef.value;
    reviewMenuUp.value = shouldFlipMenuUp(anchor, 156);
  }
  reviewMenuOpen.value = !reviewMenuOpen.value;
}

function handleReviewRetry() {
  reviewMenuOpen.value = false;
  emit("retry-review");
}

function handleReviewJump() {
  reviewMenuOpen.value = false;
  emit("jump");
}

function handleReviewResolveDone() {
  reviewMenuOpen.value = false;
  emit("resolve-review", "done");
}

function handleToggleErrorReason() {
  reviewMenuOpen.value = false;
  errorReasonOpen.value = !errorReasonOpen.value;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!reviewMenuOpen.value) return;
  const target = event.target as Node | null;
  if (!target) return;
  if (reviewMenuCurrentRef.value?.contains(target) || reviewMenuGlobalRef.value?.contains(target)) {
    return;
  }
  reviewMenuOpen.value = false;
}

function onWindowKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && reviewMenuOpen.value) {
    reviewMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown);
  window.addEventListener("keydown", onWindowKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
  window.removeEventListener("keydown", onWindowKeyDown);
});

const needsReview = computed(() => isMailNeedsReview(props.item));
const isQueued = computed(() => props.item.status === "queued" && !needsReview.value);
const isHistory = computed(
  () => props.item.status === "delivered" || props.item.status === "cancelled",
);

const originLabel = computed(() =>
  formatMailOriginLabel(props.item, sources.state.plugins),
);
const resolvedTitle = computed(() =>
  resolveMailTargetTitle(props.item, (sourceId) => sources.getBucket(sourceId).items),
);

const statusText = computed(() => {
  if (props.running) return "运行中";
  if (needsReview.value) return "中断待核对";
  if (props.item.status === "queued") return "等待发送";
  if (props.item.status === "delivered") {
    return props.item.deliveredBy === "cli" ? "执行完成" : "已发送";
  }
  return "已取消";
});

const statusColor = computed(() => {
  if (needsReview.value) return "var(--m3-error)";
  if (props.running) return "var(--m3-primary)";
  return "var(--m3-on-surface-variant)";
});

const statusWeight = computed(() =>
  needsReview.value || props.running ? 600 : 500,
);

const cardSurfaceStyle = computed(() => {
  if (props.cardClass) {
    return "padding: 14px 18px; display: grid; gap: 8px";
  }
  if (needsReview.value) {
    return "padding: 14px 16px; border-radius: var(--m3-shape-lg); background-color: color-mix(in srgb, var(--m3-error-container) 28%, var(--m3-surface-container-low)); border: 1px solid color-mix(in srgb, var(--m3-error) 36%, var(--m3-outline-variant)); display: grid; gap: 8px";
  }
  return "padding: 14px 16px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 0; display: grid; gap: 8px";
});

const hintIsError = computed(
  () => needsReview.value || (props.item.status === "queued" && Boolean(props.item.lastError)),
);

watch(
  () => [props.item.id, props.running, needsReview.value, props.hintText] as const,
  () => {
    reviewMenuOpen.value = false;
    if (!props.hintText || !hintIsError.value) {
      errorReasonOpen.value = false;
    }
  },
);

const hasOpenSource = computed(() =>
  props.scope === "global" ? Boolean(props.item.targetConversationId) : Boolean(props.sourceUri),
);

interface InlineMailAction {
  key: string;
  label: string;
  href?: string;
  variant: "tonal" | "primary-text" | "text";
  disabled?: boolean;
  onClick?: () => void;
}

const inlineActions = computed<InlineMailAction[]>(() => {
  const openSourceAction = (): InlineMailAction | null => {
    if (props.scope === "current" && props.sourceUri) {
      return { key: "open-source", label: "打开原会话", href: props.sourceUri, variant: "text" };
    }
    if (props.scope === "global" && props.item.targetConversationId) {
      return { key: "jump", label: "前往对话", variant: "text", onClick: () => emit("jump") };
    }
    return null;
  };
  const actions: InlineMailAction[] = [];
  if (props.running) {
    actions.push({ key: "preview", label: "查看完整内容", variant: "text", onClick: () => emit("preview") });
    const srcAct = openSourceAction();
    if (srcAct) actions.push(srcAct);
  } else if (isQueued.value) {
    if (props.canRunNow) {
      actions.push({ key: "run", label: "立即运行", variant: "primary-text", disabled: props.busy, onClick: () => emit("run") });
    } else {
      const srcAct = openSourceAction();
      if (srcAct) actions.push(srcAct);
      actions.push({ key: "copy-pull", label: "复制拉取指令", variant: "text", onClick: () => emit("copy-pull") });
    }
    if (hintIsError.value && props.hintText) {
      actions.push({
        key: "toggle-error",
        label: errorReasonOpen.value ? "收起错误原因" : "查看错误原因",
        variant: "text",
        onClick: () => {
          errorReasonOpen.value = !errorReasonOpen.value;
        },
      });
    }
  }
  return actions;
});

function handleDangerClick() {
  if (!confirmingDanger.value) {
    confirmingDanger.value = true;
    return;
  }
  confirmingDanger.value = false;
  if (needsReview.value) {
    emit("resolve-review", "cancel");
  } else {
    emit("cancel");
  }
}
</script>

<template>
  <article
    :class="cardClass"
    :style="[cardSurfaceStyle, menuOpen || reviewMenuOpen ? 'position: relative; z-index: 20' : 'position: relative']"
  >
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0">
      <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 0; overflow: hidden">
        <template v-if="scope === 'global'">
          <PluginIcon :plugin-id="item.targetSource" :size="16" style="flex-shrink: 0" />
          <strong style="min-width: 0; font-size: 14px; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ resolvedTitle }}
          </strong>
        </template>
        <template v-else>
          <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; white-space: nowrap; flex-shrink: 0">
            <AppIcon v-if="item.origin === 'mcp'" name="link" :size="14" />
            <span>{{ originLabel }}</span>
          </span>
          <span class="reader-meta-divider" />
          <span
            style="display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; white-space: nowrap; flex-shrink: 0"
            :style="{ color: statusColor, fontWeight: statusWeight }"
          >
            <span v-if="running" class="md3e-inline-spinner" aria-hidden="true" />
            <span>{{ statusText }}</span>
          </span>
        </template>
      </div>

      <div style="display: flex; align-items: center; gap: 6px; position: relative; flex-shrink: 0; font-size: 12.5px">
        <span
          v-if="scope === 'global'"
          style="color: var(--m3-on-surface-variant); white-space: nowrap"
        >
          {{ originLabel }}
        </span>
        <template v-if="scope === 'current'">
          <template v-for="act in inlineActions" :key="act.key">
            <a
              v-if="act.href"
              :href="act.href"
              class="reader-text-trigger"
              style="text-decoration: none"
            >
              {{ act.label }}
            </a>
            <button
              v-else
              type="button"
              :class="act.variant === 'tonal' ? 'md3e-btn md3e-btn--tonal md3e-btn--sm' : 'reader-text-trigger'"
              :style="
                act.variant === 'tonal'
                  ? 'min-height: 30px; padding: 0 12px'
                  : act.variant === 'primary-text'
                    ? 'color: var(--m3-primary); font-weight: 600'
                    : undefined
              "
              :disabled="act.disabled"
              @click="act.onClick?.()"
            >
              {{ act.label }}
            </button>
          </template>
          <div
            v-if="needsReview && !running"
            ref="reviewMenuCurrentRef"
            class="md3e-menu-anchor"
          >
            <button
              type="button"
              class="md3e-btn md3e-btn--tonal md3e-btn--sm"
              style="min-height: 30px; padding: 0 10px 0 12px; gap: 4px"
              :aria-expanded="reviewMenuOpen"
              aria-haspopup="menu"
              @click.stop="toggleReviewMenu"
            >
              <span>选择处理方式</span>
              <AppIcon
                name="chevron-down"
                :size="14"
                class="md3e-disclosure-chevron"
                :style="reviewMenuOpen ? 'transform: rotate(180deg)' : undefined"
              />
            </button>
            <Transition :name="reviewMenuUp ? 'md3e-menu-up' : 'md3e-menu'">
              <div
                v-if="reviewMenuOpen"
                :class="['md3e-menu-surface', 'is-vue-transition', { 'is-up': reviewMenuUp }]"
                :style="
                  reviewMenuUp
                    ? 'right: 0; min-width: 168px; transform-origin: bottom right'
                    : 'right: 0; top: calc(100% + 6px); min-width: 168px; transform-origin: top right'
                "
                role="menu"
                aria-label="选择处理方式"
              >
                <button
                  v-if="canRunNow"
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  :disabled="busy"
                  @click="handleReviewRetry"
                >
                  <span>手动重试</span>
                </button>
                <a
                  v-else-if="sourceUri"
                  :href="sourceUri"
                  class="md3e-menu-item"
                  style="text-decoration: none"
                  role="menuitem"
                  @click="reviewMenuOpen = false"
                >
                  <span>打开原会话</span>
                </a>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  :disabled="busy"
                  @click="handleReviewResolveDone"
                >
                  <span>标记已处理</span>
                </button>
                <template v-if="hintText">
                  <div class="md3e-menu-divider" />
                  <button
                    type="button"
                    class="md3e-menu-item is-danger"
                    style="font-weight: 600"
                    role="menuitem"
                    @click="handleToggleErrorReason"
                  >
                    <span>{{ errorReasonOpen ? "收起错误原因" : "查看错误原因" }}</span>
                  </button>
                </template>
              </div>
            </Transition>
          </div>
        </template>

        <div ref="dotsMenuWrapRef" :class="menuWrapClass" style="position: relative">
          <button
            type="button"
            class="md3e-icon-trigger"
            aria-label="更多操作"
            :aria-expanded="menuOpen"
            aria-haspopup="menu"
            @click.stop="emit('toggle-menu')"
          >
            <AppIcon name="dots" :size="18" />
          </button>
          <Transition :name="dotsMenuUp ? 'md3e-menu-up' : 'md3e-menu'">
            <div
              v-if="menuOpen"
              :class="['md3e-menu-surface', 'is-vue-transition', { 'is-up': dotsMenuUp }]"
              :style="dotsMenuUp ? 'right: 0; min-width: 176px' : 'right: 0; top: calc(100% + 6px); min-width: 176px'"
              role="menu"
            >
              <button
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('preview')"
              >
                <AppIcon name="eye" :size="16" />
                <span>查看完整内容</span>
              </button>
              <a
                v-if="scope === 'current' && sourceUri"
                :href="sourceUri"
                class="md3e-menu-item"
                style="text-decoration: none"
                role="menuitem"
                @click="emit('toggle-menu')"
              >
                <AppIcon name="external-link" :size="16" />
                <span>打开原会话</span>
              </a>
              <button
                v-else-if="scope === 'global' && hasOpenSource"
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('jump')"
              >
                <AppIcon name="external-link" :size="16" />
                <span>前往对话</span>
              </button>
              <button
                v-if="isQueued && !running"
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('copy-pull')"
              >
                <AppIcon name="link" :size="16" />
                <span>复制拉取指令</span>
              </button>
              <button
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('copy')"
              >
                <AppIcon name="copy" :size="16" />
                <span>复制指令文本</span>
              </button>
              <template v-if="(isQueued || needsReview) && !running && !isHistory">
                <div class="md3e-menu-divider" />
                <button
                  type="button"
                  class="md3e-menu-item is-danger"
                  role="menuitem"
                  :disabled="busy"
                  @click.stop="handleDangerClick"
                >
                  <AppIcon name="close" :size="16" />
                  <span>
                    {{
                      confirmingDanger
                        ? (needsReview ? "确认放弃此任务？" : "确认撤销发送？")
                        : (needsReview ? "放弃此任务" : "撤销发送")
                    }}
                  </span>
                </button>
              </template>
            </div>
          </Transition>
        </div>
      </div>
    </div>

    <div
      v-if="scope === 'global'"
      style="display: flex; align-items: center; flex-wrap: wrap; gap: 8px; font-size: 12.5px"
    >
      <span
        style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap"
        :style="{ color: statusColor, fontWeight: statusWeight }"
      >
        <span v-if="running" class="md3e-inline-spinner" aria-hidden="true" />
        <span>{{ statusText }}</span>
      </span>
      <template v-for="act in inlineActions" :key="act.key">
        <a
          v-if="act.href"
          :href="act.href"
          class="reader-text-trigger"
          style="text-decoration: none"
        >
          {{ act.label }}
        </a>
        <button
          v-else
          type="button"
          :class="act.variant === 'tonal' ? 'md3e-btn md3e-btn--tonal md3e-btn--sm' : 'reader-text-trigger'"
          :style="
            act.variant === 'tonal'
              ? 'min-height: 30px; padding: 0 12px'
              : act.variant === 'primary-text'
                ? 'color: var(--m3-primary); font-weight: 600'
                : undefined
          "
          :disabled="act.disabled"
          @click="act.onClick?.()"
        >
          {{ act.label }}
        </button>
      </template>
      <div
        v-if="needsReview && !running"
        ref="reviewMenuGlobalRef"
        class="md3e-menu-anchor"
      >
        <button
          type="button"
          class="md3e-btn md3e-btn--tonal md3e-btn--sm"
          style="min-height: 30px; padding: 0 10px 0 12px; gap: 4px"
          :aria-expanded="reviewMenuOpen"
          aria-haspopup="menu"
          @click.stop="toggleReviewMenu"
        >
          <span>选择处理方式</span>
          <AppIcon
            name="chevron-down"
            :size="14"
            class="md3e-disclosure-chevron"
            :style="reviewMenuOpen ? 'transform: rotate(180deg)' : undefined"
          />
        </button>
        <Transition :name="reviewMenuUp ? 'md3e-menu-up' : 'md3e-menu'">
          <div
            v-if="reviewMenuOpen"
            :class="['md3e-menu-surface', 'is-vue-transition', { 'is-up': reviewMenuUp }]"
            :style="
              reviewMenuUp
                ? 'left: 0; min-width: 168px; transform-origin: bottom left'
                : 'left: 0; top: calc(100% + 6px); min-width: 168px; transform-origin: top left'
            "
            role="menu"
            aria-label="选择处理方式"
          >
            <button
              v-if="canRunNow"
              type="button"
              class="md3e-menu-item"
              role="menuitem"
              :disabled="busy"
              @click="handleReviewRetry"
            >
              <span>手动重试</span>
            </button>
            <button
              v-else-if="item.targetConversationId"
              type="button"
              class="md3e-menu-item"
              role="menuitem"
              @click="handleReviewJump"
            >
              <span>前往对话</span>
            </button>
            <button
              type="button"
              class="md3e-menu-item"
              role="menuitem"
              :disabled="busy"
              @click="handleReviewResolveDone"
            >
              <span>标记已处理</span>
            </button>
            <template v-if="hintText">
              <div class="md3e-menu-divider" />
              <button
                type="button"
                class="md3e-menu-item is-danger"
                style="font-weight: 600"
                role="menuitem"
                @click="handleToggleErrorReason"
              >
                <span>{{ errorReasonOpen ? "收起错误原因" : "查看错误原因" }}</span>
              </button>
            </template>
          </div>
        </Transition>
      </div>
    </div>

    <div style="min-width: 0">
      <p class="pending-mail-excerpt">
        {{ item.content }}
      </p>

      <div
        v-if="hintText && hintIsError"
        class="md3e-collapse"
        :class="{ 'is-open': errorReasonOpen }"
        :aria-hidden="!errorReasonOpen"
      >
        <div class="md3e-collapse-inner">
          <div style="padding-top: 8px">
            <div
              style="
                padding: 8px 12px;
                border-radius: var(--m3-shape-md);
                background-color: color-mix(in srgb, var(--m3-error-container) 45%, var(--m3-surface-container-low));
                border: 1px solid color-mix(in srgb, var(--m3-error) 28%, transparent);
                display: flex;
                align-items: flex-start;
                justify-content: space-between;
                gap: 10px;
                font-size: 12px;
                line-height: 1.5;
                color: var(--m3-error);
              "
            >
              <span style="min-width: 0; word-break: break-word">{{ hintText }}</span>
              <button
                type="button"
                class="reader-text-trigger"
                style="flex-shrink: 0; font-size: 12px; color: var(--m3-on-surface-variant)"
                @click="errorReasonOpen = false"
              >
                收起
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="item.references?.length || (hintText && !hintIsError)"
      style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap"
    >
      <div v-if="item.references?.length" style="display: flex; flex-wrap: wrap; gap: 6px">
        <button
          v-for="refItem in item.references"
          :key="`${refItem.source}:${refItem.conversationId}:${refItem.turns.join(',')}`"
          type="button"
          class="ref-chip-pill"
          style="border: 0; cursor: pointer; padding: 5px 12px; gap: 6px"
          @click="emit('preview-ref', refItem)"
        >
          <PluginIcon :plugin-id="refItem.source" :size="14" />
          <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
        </button>
      </div>
      <span
        v-if="hintText && !hintIsError"
        style="font-size: 12px; color: var(--m3-on-surface-variant)"
      >
        {{ hintText }}
      </span>
    </div>
  </article>
</template>
