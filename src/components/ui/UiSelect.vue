<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

export interface SelectMenuOption {
  value: string;
  label: string;
}

const props = withDefaults(
  defineProps<{
    modelValue: string;
    options: SelectMenuOption[];
    label: string;
    variant?: "pill" | "plain" | "field";
    align?: "left" | "right";
    disabled?: boolean;
  }>(),
  {
    variant: "pill",
    align: "left",
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const open = ref(false);
const rootRef = ref<HTMLElement | null>(null);

const uiAttrs = useUiComponent("select", () => ({
  variant: props.variant,
  align: props.align,
}));

const currentLabel = computed(
  () =>
    props.options.find((opt) => opt.value === props.modelValue)?.label ??
    props.options[0]?.label ??
    "",
);

function selectOption(value: string) {
  open.value = false;
  if (value !== props.modelValue) {
    emit("update:modelValue", value);
  }
}

function onDocumentClick(event: MouseEvent) {
  if (!open.value) return;
  const el = rootRef.value;
  if (el && !el.contains(event.target as Node)) {
    open.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && open.value) {
    open.value = false;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <div
    ref="rootRef"
    v-bind="uiAttrs"
    class="app-select-wrap"
    :class="{ 'is-block': variant === 'field' }"
    data-ui-slot="root"
  >
    <button
      type="button"
      data-ui-slot="trigger"
      :class="variant === 'plain' ? 'app-select-plain' : variant === 'field' ? 'app-select-field' : 'app-select-pill'"
      :aria-label="label"
      aria-haspopup="listbox"
      :aria-expanded="open"
      :disabled="disabled"
      @click="!disabled && (open = !open)"
    >
      <span>{{ currentLabel }}</span>
      <UiIcon name="chevron-down" :size="15" />
    </button>

    <Transition name="md3e-menu">
      <div
        v-if="open"
        data-ui-slot="menu"
        class="app-select-menu"
        :class="{ 'is-right': align === 'right' }"
        role="listbox"
        :aria-label="label"
      >
        <button
          v-for="opt in options"
          :key="opt.value"
          type="button"
          data-ui-slot="option"
          role="option"
          :aria-selected="opt.value === modelValue"
          class="source-dropdown-item"
          :class="{ 'is-active': opt.value === modelValue }"
          @click="selectOption(opt.value)"
        >
          <span class="source-dropdown-name">{{ opt.label }}</span>
          <span
            v-if="opt.value === modelValue"
            class="md3e-menu-item-check"
            aria-hidden="true"
          >
            <UiIcon name="check" :size="15" />
          </span>
        </button>
      </div>
    </Transition>
  </div>
</template>
