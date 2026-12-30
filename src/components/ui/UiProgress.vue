<script setup lang="ts">
import { useUiComponent } from "../../theme/useThemeComponent";

export interface ProgressSegment {
  key: string;
  percent: number;
  className?: string;
  label?: string;
  title?: string;
}

const props = withDefaults(
  defineProps<{
    value?: number;
    tone?: "primary" | "secondary" | "tertiary";
    segments?: ReadonlyArray<ProgressSegment>;
    label?: string;
  }>(),
  {
    value: 0,
    tone: "primary",
    segments: undefined,
    label: undefined,
  },
);

const uiAttrs = useUiComponent("progress", () => ({
  tone: props.tone,
}));
</script>

<template>
  <div
    v-if="segments"
    v-bind="uiAttrs"
    class="token-split-bar"
    role="img"
    :aria-label="label"
    data-ui-slot="root"
  >
    <span
      v-for="seg in segments"
      :key="seg.key"
      :class="['token-split-seg', seg.className]"
      :style="{ width: `${Math.max(0, Math.min(100, seg.percent))}%` }"
      :title="seg.title || seg.label"
    />
  </div>
  <div
    v-else
    v-bind="uiAttrs"
    class="ui-progress"
    :class="[tone !== 'primary' ? `ui-progress--tone-${tone}` : '']"
    role="progressbar"
    :aria-valuenow="Math.round(Math.max(0, Math.min(100, value)))"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-label="label"
    data-ui-slot="root"
  >
    <div
      class="ui-progress-fill"
      data-ui-slot="fill"
      :style="{ flexBasis: `${Math.max(0, Math.min(100, value))}%` }"
    />
    <div class="ui-progress-track" data-ui-slot="track">
      <span class="ui-progress-stop" data-ui-slot="stop" aria-hidden="true" />
    </div>
  </div>
</template>
