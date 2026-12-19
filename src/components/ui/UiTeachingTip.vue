<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

defineProps<{
  top: number;
  left: number;
  tailOffset: number;
  label: string;
}>();

const uiAttrs = useUiComponent("teaching-tip");
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="teaching-tip-positioner"
    :style="{
      top: `${top}px`,
      left: `${left}px`,
    }"
    data-ui-slot="positioner"
  >
    <div
      class="teaching-tip-surface"
      role="dialog"
      :aria-label="label"
      data-ui-slot="surface"
    >
      <span
        class="teaching-tip-tail"
        :style="{ left: `${tailOffset}px` }"
        data-ui-slot="tail"
        aria-hidden="true"
      />
      <slot />
    </div>
  </div>
</template>
