<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

withDefaults(
  defineProps<{
    title?: string;
    description?: string;
    clickable?: boolean;
    wrap?: boolean;
  }>(),
  {
    title: undefined,
    description: undefined,
    clickable: false,
    wrap: false,
  },
);

const uiAttrs = useUiComponent("setting-row");
</script>

<template>
  <component
    :is="clickable ? 'button' : 'div'"
    v-bind="uiAttrs"
    :type="clickable ? 'button' : undefined"
    class="settings-row"
    :class="{
      'settings-row--clickable': clickable,
      'settings-row--wrap': wrap,
    }"
    data-ui-slot="root"
  >
    <slot v-if="$slots.default && !title && !description" />
    <template v-else>
      <div v-if="title || description || $slots.info" class="settings-row-info" data-ui-slot="info">
        <slot name="info">
          <span v-if="title" class="settings-row-title" data-ui-slot="title">{{ title }}</span>
          <span v-if="description" class="settings-row-desc" data-ui-slot="desc">{{ description }}</span>
        </slot>
      </div>
      <div v-if="$slots.control || $slots.default" class="settings-row-control" data-ui-slot="control">
        <slot name="control">
          <slot />
        </slot>
      </div>
    </template>
  </component>
</template>
