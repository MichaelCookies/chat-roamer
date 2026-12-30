<script setup lang="ts">
import { computed } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

type Tone = "primary" | "secondary" | "tertiary";

export interface ProgressSegment {
  key: string;
  percent: number;
  tone?: Tone;
  label?: string;
  title?: string;
}

const props = withDefaults(
  defineProps<{
    /** null 是未获知进度，不能显示为 0%。 */
    value?: number | null;
    kind?: "progress" | "meter";
    tone?: Tone;
    segments?: ReadonlyArray<ProgressSegment>;
    label?: string;
  }>(),
  {
    value: null,
    kind: "progress",
    tone: "primary",
    segments: undefined,
    label: undefined,
  },
);

function percent(value: number | null) {
  return value != null && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : null;
}
const amount = computed(() => percent(props.value));
const uiAttrs = useUiComponent("progress", () => ({
  kind: props.segments ? "segments" : props.kind,
  tone: props.tone,
}));
</script>

<template>
  <div
    v-if="segments"
    v-bind="uiAttrs"
    class="ui-progress-segments"
    role="img"
    :aria-label="label"
    data-ui-slot="root"
  >
    <span
      v-for="seg in segments"
      :key="seg.key"
      class="ui-progress-segment"
      data-ui-slot="segment"
      :data-ui-tone="seg.tone ?? 'primary'"
      :style="{ width: `${percent(seg.percent) ?? 0}%` }"
      :title="seg.title || seg.label"
    />
  </div>
  <div
    v-else-if="kind === 'progress' || amount !== null"
    v-bind="uiAttrs"
    class="ui-progress"
    :class="[tone !== 'primary' ? `ui-progress--tone-${tone}` : '']"
    :role="kind === 'meter' ? 'meter' : 'progressbar'"
    :aria-valuenow="amount ?? undefined"
    aria-valuemin="0"
    aria-valuemax="100"
    :aria-label="label"
    data-ui-slot="root"
  >
    <div
      class="ui-progress-fill"
      data-ui-slot="fill"
      :style="amount === null ? undefined : { width: `${amount}%` }"
    />
    <div class="ui-progress-track" data-ui-slot="track">
      <span
        v-if="kind === 'progress' && amount !== null && amount < 100"
        class="ui-progress-stop"
        data-ui-slot="stop"
        aria-hidden="true"
      />
    </div>
  </div>
</template>
