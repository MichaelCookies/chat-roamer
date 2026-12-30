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
    class="ui-disclosure"
    :class="{ 'is-open': open }"
    data-ui-slot="root"
  >
    <button
      type="button"
      data-ui-slot="summary"
      :class="['ui-disclosure-summary', summaryClass]"
      :aria-expanded="open"
      @click="onToggle"
    >
      <slot name="summary" />
      <UiIcon
        v-if="showChevron"
        name="chevron-down"
        :size="18"
        class="ui-disclosure-chevron"
        data-ui-slot="chevron"
      />
    </button>
    <div
      class="ui-collapse"
      :class="{ 'is-open': open, 'is-instant': instant }"
    >
      <div class="ui-collapse-inner">
        <div :class="['ui-disclosure-body', bodyClass]" data-ui-slot="body">
          <slot />
        </div>
      </div>
    </div>
  </div>
</template>
