<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const props = withDefaults(
  defineProps<{
    variant?: "default" | "compact";
    code?: string;
    preClass?: string;
  }>(),
  {
    variant: "default",
    code: undefined,
    preClass: "",
  },
);

const uiAttrs = useUiComponent("code-block", () => ({
  variant: props.variant,
}));
</script>

<template>
  <div v-bind="uiAttrs" class="ui-code-block" data-ui-slot="root">
    <div v-if="$slots.header" class="ui-code-block-header" data-ui-slot="header">
      <slot name="header" />
    </div>
    <pre :class="['mcp-code-pre', preClass]" data-ui-slot="pre"><slot>{{ code }}</slot></pre>
  </div>
</template>
