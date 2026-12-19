<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    tone?: "info" | "success" | "warning" | "error";
  }>(),
  {
    tone: "info",
  },
);

const uiAttrs = useUiComponent("toast", () => ({
  tone: props.tone,
}));
</script>

<template>
  <div
    v-bind="uiAttrs"
    class="app-toast-card"
    :class="`is-${tone}`"
    role="status"
    data-ui-slot="root"
  >
    <div class="app-toast-body" data-ui-slot="body">
      <slot />
    </div>
  </div>
</template>
