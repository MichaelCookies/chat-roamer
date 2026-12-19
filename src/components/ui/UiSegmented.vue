<script setup lang="ts" generic="T extends string = string">
import { useUiComponent } from "../../theme/useThemeComponent";

export interface SegmentedOption<V extends string = string> {
  value: V;
  label: string;
  title?: string;
  disabled?: boolean;
  count?: number | string;
}

const props = withDefaults(
  defineProps<{
    modelValue?: T;
    options?: ReadonlyArray<SegmentedOption<T>>;
    size?: "sm" | "md";
    label?: string;
    hideWhenSingle?: boolean;
    tabular?: boolean;
  }>(),
  {
    modelValue: undefined,
    options: undefined,
    size: "sm",
    label: undefined,
    hideWhenSingle: true,
    tabular: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: T];
}>();

const uiAttrs = useUiComponent("segmented", () => ({
  size: props.size,
}));
</script>

<template>
  <div
    v-if="!options || !hideWhenSingle || options.length > 1"
    v-bind="uiAttrs"
    class="md3e-connected-group"
    role="group"
    :aria-label="label"
    data-ui-slot="root"
  >
    <slot v-if="!options" />
    <template v-else>
      <button
        v-for="opt in options"
        :key="opt.value"
        type="button"
        data-ui-slot="item"
        class="md3e-connected-item"
        :class="[
          {
            'md3e-connected-item--sm': size === 'sm',
            'md3e-tabular': tabular,
            'is-active': modelValue === opt.value,
          },
        ]"
        :aria-pressed="modelValue === opt.value"
        :disabled="opt.disabled"
        :title="opt.title"
        @click="!opt.disabled && emit('update:modelValue', opt.value)"
      >
        <span data-ui-slot="label">{{ opt.label }}</span>
        <span v-if="opt.count !== undefined" data-ui-slot="count" class="md3e-tabular">{{ opt.count }}</span>
      </button>
    </template>
  </div>
</template>
