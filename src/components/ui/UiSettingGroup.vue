<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

const uiAttrs = useUiComponent("setting-group");
</script>

<template>
  <div v-bind="uiAttrs" class="settings-group" data-ui-slot="root">
    <slot />
  </div>
</template>
