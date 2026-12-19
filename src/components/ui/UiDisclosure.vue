<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";
import UiIcon from "./UiIcon.vue";

const props = withDefaults(
  defineProps<{
    open: boolean;
    variant?: "default" | "compact";
    instant?: boolean;
    summaryClass?: string;
    bodyClass?: string;
    showChevron?: boolean;
  }>(),
  {
    variant: "default",
    instant: false,
    summaryClass: "",
    bodyClass: "",
    showChevron: true,
  },
);

const emit = defineEmits<{
  toggle: [nextOpen: boolean];
  "update:open": [nextOpen: boolean];
}>();

const uiAttrs = useUiComponent("disclosure", () => ({
  variant: props.variant,
}));

function onToggle() {
  const next = !props.open;
  emit("update:open", next);
  emit("toggle", next);
}
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="md3e-disclosure"
    :class="{ 'is-open': open }"
    data-ui-slot="root"
  >
    <button
      type="button"
      data-ui-slot="summary"
      :class="['md3e-disclosure-summary', summaryClass]"
      :aria-expanded="open"
      @click="onToggle"
    >
      <slot name="summary" />
      <UiIcon
        v-if="showChevron"
        name="chevron-down"
        :size="18"
        class="md3e-disclosure-chevron"
        data-ui-slot="chevron"
      />
    </button>
    <div
      class="md3e-collapse"
      :class="{ 'is-open': open, 'is-instant': instant }"
    >
      <div class="md3e-collapse-inner">
        <div :class="['md3e-disclosure-body', bodyClass]" data-ui-slot="body">
          <slot />
        </div>
      </div>
    </div>
  </div>
</template>
