<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import { useUiComponent } from "../../theme/useThemeComponent";

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    open: boolean;
    direction?: "down" | "up";
    align?: "start" | "end" | "center";
    bareSurface?: boolean;
    anchorless?: boolean;
    positionerClass?: string;
    surfaceClass?: string;
    surfaceStyle?: Record<string, string | number | undefined>;
    transitionName?: string;
    role?: string;
    ariaLabel?: string;
    closeOnOutsideClick?: boolean;
    closeOnEscape?: boolean;
  }>(),
  {
    direction: "down",
    align: "start",
    bareSurface: false,
    anchorless: false,
    positionerClass: "",
    surfaceClass: "",
    surfaceStyle: undefined,
    transitionName: undefined,
    role: "menu",
    ariaLabel: undefined,
    closeOnOutsideClick: true,
    closeOnEscape: true,
  },
);

const emit = defineEmits<{
  close: [];
}>();

const anchorRef = ref<HTMLElement | null>(null);
const surfaceRef = ref<HTMLElement | null>(null);
const uiAttrs = useUiComponent("flyout", () => ({
  direction: props.direction,
  align: props.align,
}));

function onDocumentClick(event: MouseEvent) {
  if (!props.open || !props.closeOnOutsideClick || props.anchorless) return;
  const el = anchorRef.value;
  if (el && !el.contains(event.target as Node)) {
    emit("close");
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (!props.open || !props.closeOnEscape) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    emit("close");
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  window.addEventListener("keydown", onKeyDown, true);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
  window.removeEventListener("keydown", onKeyDown, true);
});

defineExpose({ anchorEl: anchorRef, surfaceEl: surfaceRef });
</script>

<template>
  <template v-if="anchorless">
    <Transition
      v-if="direction === 'up' && align === 'center'"
      :name="transitionName ?? 'md3e-menu-up-contained'"
    >
      <div
        v-if="open"
        v-bind="uiAttrs"
        data-ui-slot="positioner"
        class="md3e-menu-pos-up-center"
        :class="positionerClass"
      >
        <div
          ref="surfaceRef"
          data-ui-slot="surface"
          class="md3e-menu-surface is-contained is-vue-transition"
          :class="surfaceClass"
          :style="surfaceStyle"
          :role="role"
          :aria-label="ariaLabel"
        >
          <slot />
        </div>
      </div>
    </Transition>
    <Transition
      v-else
      :name="transitionName ?? (direction === 'up' ? 'md3e-menu-up' : 'md3e-menu')"
    >
      <div
        v-if="open"
        ref="surfaceRef"
        v-bind="uiAttrs"
        data-ui-slot="surface"
        class="md3e-menu-surface is-vue-transition"
        :class="[{ 'is-up': direction === 'up' }, surfaceClass]"
        :style="surfaceStyle"
        :role="role"
        :aria-label="ariaLabel"
      >
        <slot />
      </div>
    </Transition>
  </template>
  <div v-else ref="anchorRef" v-bind="uiAttrs" class="md3e-menu-anchor" data-ui-slot="anchor">
    <slot name="anchor" />
    <slot v-if="bareSurface" />
    <Transition
      v-else-if="direction === 'up' && align === 'center'"
      :name="transitionName ?? 'md3e-menu-up-contained'"
    >
      <div
        v-if="open"
        data-ui-slot="positioner"
        class="md3e-menu-pos-up-center"
        :class="positionerClass"
      >
        <div
          ref="surfaceRef"
          data-ui-slot="surface"
          class="md3e-menu-surface is-contained is-vue-transition"
          :class="surfaceClass"
          :style="surfaceStyle"
          :role="role"
          :aria-label="ariaLabel"
        >
          <slot />
        </div>
      </div>
    </Transition>
    <Transition
      v-else
      :name="transitionName ?? (direction === 'up' ? 'md3e-menu-up' : 'md3e-menu')"
    >
      <div
        v-if="open"
        ref="surfaceRef"
        data-ui-slot="surface"
        class="md3e-menu-surface is-vue-transition"
        :class="[{ 'is-up': direction === 'up' }, surfaceClass]"
        :style="surfaceStyle"
        :role="role"
        :aria-label="ariaLabel"
      >
        <slot />
      </div>
    </Transition>
  </div>
</template>
