<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from "vue";
import { useTheme } from "../../theme/plugin";
import { useUiComponent } from "../../theme/useThemeComponent";
import OverlayScrollThumb from "../OverlayScrollThumb.vue";
import UiButton from "./UiButton.vue";
import UiRadioGroup from "./UiRadioGroup.vue";
import UiIcon from "./UiIcon.vue";

interface DialogAction {
  label: string;
  choiceLabel?: string;
  danger?: boolean;
}

type Decision = "confirm" | "alternative" | "cancel";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title?: string;
    variant?: "standard" | "confirm" | "sheet";
    confirmAction?: DialogAction;
    alternativeAction?: DialogAction;
    cancelLabel?: string;
    preferCancel?: boolean;
    busy?: boolean;
    // 仅业务明确声明为互斥选项时，才允许将两个动作合并为「选择 + 确定」。
    choiceLabel?: string;
    enterAction?: "confirm" | "cancel";
    lockBodyScroll?: boolean;
    overflowVisible?: boolean;
    dialogClass?: string;
    ariaLabelledby?: string;
    autoFocusCloseSkip?: boolean;
  }>(),
  {
    title: "",
    cancelLabel: "取消",
    variant: "standard",
    lockBodyScroll: false,
    overflowVisible: false,
    dialogClass: "",
    ariaLabelledby: undefined,
    autoFocusCloseSkip: true,
  },
);

const emit = defineEmits<{
  close: [];
  confirm: [];
  alternative: [];
  keydown: [event: KeyboardEvent];
}>();

const theme = useTheme();
const dialogRef = ref<HTMLDialogElement | null>(null);
const instantClosing = ref(false);
const choiceName = useId();
const commandBar = computed(() => theme.activeTheme.value.craft.dialogLayout === "command-bar");
const choice = ref<"confirm" | "alternative">("confirm");
const options = computed(() => {
  const { confirmAction: main, alternativeAction: alt } = props;
  if (commandBar.value || !props.choiceLabel || !main || !alt) return [];
  return [
    { value: "confirm" as const, label: main.choiceLabel ?? main.label, disabled: props.busy },
    { value: "alternative" as const, label: alt.choiceLabel ?? alt.label, disabled: props.busy },
  ];
});
watch([() => props.open, () => options.value.length], () => { choice.value = "confirm"; });

const buttons = computed(() => {
  const items: Array<DialogAction & { id: Decision; primary: boolean }> = [];
  const { confirmAction: main, alternativeAction: alt, preferCancel } = props;
  const cancel = { id: "cancel" as const, label: props.cancelLabel, primary: preferCancel };
  if (options.value.length) {
    items.push(cancel, {
      id: choice.value,
      label: "确定",
      primary: !preferCancel,
      danger: (choice.value === "confirm" ? main : alt)?.danger,
    });
  } else {
    const confirm = main && { ...main, id: "confirm" as const, primary: !preferCancel };
    if (confirm && (commandBar.value || preferCancel)) items.push(confirm);
    if (alt) items.push({ ...alt, id: "alternative", primary: false });
    items.push(cancel);
    if (confirm && !commandBar.value && !preferCancel) items.push(confirm);
  }
  return items;
});

function decide(action: Decision) {
  if (props.variant === "confirm" && props.busy) return;
  if (action === "cancel") emit("close");
  else if (action === "alternative" && props.alternativeAction) emit("alternative");
  else if (action === "confirm" && props.confirmAction) emit("confirm");
}

function onKeyDown(event: KeyboardEvent) {
  emit("keydown", event);
  if (props.variant !== "confirm" || !props.enterAction || event.key !== "Enter" ||
      event.defaultPrevented || event.isComposing || event.repeat) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('button, a, textarea, select, input:not([type="radio"]), [contenteditable]')) return;
  event.preventDefault();
  decide(props.enterAction === "confirm" && options.value.length ? choice.value : props.enterAction);
}

const uiAttrs = useUiComponent("dialog", () => ({
  variant: props.variant,
}));

function closeImmediately() {
  instantClosing.value = true;
  const el = dialogRef.value;
  if (!el) return;
  el.classList.add("is-instant-close");
  if (el.open) {
    el.close();
  }
}

watch(
  [() => props.open, dialogRef],
  async ([nextOpen, el]) => {
    if (!el) return;
    if (nextOpen && !el.open) {
      instantClosing.value = false;
      el.classList.remove("is-instant-close");
      el.showModal();
      await nextTick();
      if (!el.open || dialogRef.value !== el) return;
      if (props.variant !== "standard" || !props.autoFocusCloseSkip) {
        el.focus({ preventScroll: true });
      } else if (document.activeElement?.classList.contains("ui-dialog-close")) {
        el.focus({ preventScroll: true });
      }
    } else if (!nextOpen && el.open) {
      el.close();
    }
  },
  { flush: "post", immediate: true },
);

function onCancel(event: Event) {
  event.preventDefault();
  decide("cancel");
}

function onBackdropClick(event: MouseEvent) {
  if (event.target === dialogRef.value) {
    decide("cancel");
  }
}

defineExpose({ dialogEl: dialogRef, closeImmediately });
</script>

<template>
  <dialog
    ref="dialogRef"
    v-bind="uiAttrs"
    tabindex="-1"
    style="outline: none"
    class="ui-dialog"
    :class="[
      {
        'is-overflow-visible': overflowVisible,
        'is-instant-close': instantClosing,
        'ui-confirm-dialog': variant === 'confirm',
        'release-notes-dialog': variant === 'sheet',
      },
      dialogClass,
    ]"
    :aria-label="ariaLabelledby ? undefined : title || undefined"
    :aria-labelledby="ariaLabelledby"
    data-ui-slot="root"
    @cancel="onCancel"
    @click="onBackdropClick"
    @keydown="onKeyDown"
  >
    <template v-if="variant === 'standard'">
      <div class="ui-dialog-surface" data-ui-slot="surface">
        <header class="ui-dialog-header" data-ui-slot="header">
          <slot name="title">
            <h2 class="ui-dialog-title">{{ title }}</h2>
          </slot>
          <div style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0">
            <slot name="headerActions" />
            <button
              type="button"
              class="ui-btn ui-btn--icon ui-btn--sm ui-dialog-close"
              aria-label="关闭弹窗"
              @click="emit('close')"
            >
              <UiIcon name="close" :size="20" />
            </button>
          </div>
        </header>
        <div
          class="ui-dialog-body"
          :class="{ 'is-scroll-locked': lockBodyScroll }"
          data-ui-slot="body"
        >
          <slot />
        </div>
        <footer v-if="$slots.actions" class="ui-dialog-actions" data-ui-slot="actions">
          <slot name="actions" />
        </footer>
      </div>
      <OverlayScrollThumb :scope-el="dialogRef" />
    </template>
    <template v-else-if="variant === 'confirm'">
      <div class="ui-dialog-surface" data-ui-slot="surface">
        <div class="ui-confirm-content" data-ui-slot="body">
          <h2 v-if="title" class="ui-confirm-title">{{ title }}</h2>
          <slot v-if="!options.length" name="prompt" />
          <slot />
          <UiRadioGroup
            v-if="options.length"
            v-model="choice"
            :name="choiceName"
            :label="choiceLabel"
            :options="options"
          />
          <slot name="afterChoices" />
        </div>
        <footer class="ui-confirm-footer" :class="{ 'is-command-bar': commandBar }" data-ui-slot="actions">
          <UiButton
            v-for="button in buttons"
            :key="button.id"
            :variant="button.primary ? 'filled' : commandBar ? 'outlined' : 'text'"
            :tone="button.danger ? 'danger' : button.primary ? 'primary' : 'neutral'"
            :class="{ 'is-separate': button.id === 'alternative' && !commandBar && !options.length }"
            size="md"
            :disabled="busy"
            @click="decide(button.id)"
          >
            {{ button.label }}
          </UiButton>
        </footer>
      </div>
    </template>
    <template v-else>
      <slot />
      <OverlayScrollThumb :scope-el="dialogRef" />
    </template>
  </dialog>
</template>
