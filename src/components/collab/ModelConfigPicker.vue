<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { PluginModelOption } from "../../../shared/types";
import {
  ensureSourceCatalog,
  findActiveModelOption,
  formatModelDisplayName,
  resolveLaunchModelParams,
  resolvePlannerOption,
  saveCustomSourceModel,
  useModelCatalog,
} from "../../composables/useModelCatalog";
import { computeMenuPlacement, type FloatingMenuPlacement } from "../../lib/floating-placement";
import { UiButton, UiIcon, UiInput, UiMenuItem, UiSwitch } from "../ui";

const props = withDefaults(
  defineProps<{
    sourceId: string;
    modelId: string;
    planner: string;
    effort: string;
    serviceTier: string;
    disabled?: boolean;
    allowDefaultFallback?: boolean;
  }>(),
  { disabled: false, allowDefaultFallback: true },
);

const emit = defineEmits<{
  "update:modelId": [val: string];
  "update:planner": [val: string];
  "update:effort": [val: string];
  "update:serviceTier": [val: string];
}>();

const { showRawParams, setShowRawParams, entryFor } = useModelCatalog();

type MenuKind = "model" | "effort" | "tier" | null;
const openMenu = ref<MenuKind>(null);
const customModelDraft = ref("");
const customModelError = ref("");
const customSubmitting = ref(false);

const modelAnchorRef = ref<HTMLElement | null>(null);
const modelMenuRef = ref<HTMLElement | null>(null);
const effortAnchorRef = ref<HTMLElement | null>(null);
const effortMenuRef = ref<HTMLElement | null>(null);
const tierAnchorRef = ref<HTMLElement | null>(null);
const tierMenuRef = ref<HTMLElement | null>(null);

const placement = ref<Record<"model" | "effort" | "tier", FloatingMenuPlacement>>({
  model: { direction: "up" },
  effort: { direction: "up" },
  tier: { direction: "up" },
});

const needsSeparation = ref<Record<"model" | "effort" | "tier", boolean>>({
  model: false,
  effort: false,
  tier: false,
});

const catalogEntry = computed(() => entryFor(props.sourceId));
const catalog = computed(() => catalogEntry.value.catalog);
const models = computed(() => catalog.value?.models ?? []);
const defaultModelOption = computed(() => findActiveModelOption(catalog.value, ""));
const effectiveModelId = computed(() => {
  const explicit = props.modelId.trim();
  if (explicit) return explicit;
  return props.allowDefaultFallback ? (defaultModelOption.value?.id || "") : "";
});

function optionDisplayName(model: PluginModelOption): string {
  const cleanName = model.name.trim();
  if (cleanName && cleanName.toLowerCase() !== model.id.trim().toLowerCase()) {
    return cleanName;
  }
  return formatModelDisplayName(model.id, catalog.value).name;
}

function optionShortDisplayName(model: PluginModelOption): string {
  const cleanShort = (model.shortName || model.name).trim();
  if (cleanShort && cleanShort.toLowerCase() !== model.id.trim().toLowerCase()) {
    return cleanShort;
  }
  return formatModelDisplayName(model.id, catalog.value).shortName;
}

const unlistedCurrentOption = computed<PluginModelOption | null>(() => {
  const raw = props.modelId.trim();
  if (!raw) return null;
  const lower = raw.toLowerCase();
  const inModels = models.value.some((m) => m.id.toLowerCase() === lower);
  const inPlanners = models.value.some((m) =>
    m.plannerOptions?.some((p) => p.model.toLowerCase() === lower || p.value.toLowerCase() === lower),
  );
  if (inModels || inPlanners) return null;
  const names = formatModelDisplayName(raw, catalog.value);
  return {
    id: raw,
    name: names.name,
    shortName: names.shortName,
    ...(catalog.value?.effortOptions?.length ? { supportedEfforts: catalog.value.effortOptions } : {}),
  };
});

const displayModels = computed<PluginModelOption[]>(() =>
  unlistedCurrentOption.value ? [unlistedCurrentOption.value, ...models.value] : models.value,
);

const activeModelOption = computed(() => {
  const lower = effectiveModelId.value.toLowerCase();
  if (!lower) return undefined;
  const exact = displayModels.value.find((m) => m.id.toLowerCase() === lower);
  if (exact) return exact;
  const byPlanner = displayModels.value.find((m) =>
    m.plannerOptions?.some((p) => p.model.toLowerCase() === lower || p.value.toLowerCase() === lower),
  );
  if (byPlanner) return byPlanner;
  return props.allowDefaultFallback ? findActiveModelOption(catalog.value, props.modelId) : undefined;
});

const plannerOptions = computed(() => activeModelOption.value?.plannerOptions ?? []);
const activePlanner = computed(() => resolvePlannerOption(activeModelOption.value, props.planner));

const effortOptions = computed(() => {
  if (plannerOptions.value.length > 0) return [];
  if (!effectiveModelId.value) return [];
  if (activeModelOption.value) {
    if (Array.isArray(activeModelOption.value.supportedEfforts)) {
      return activeModelOption.value.supportedEfforts;
    }
    if (catalog.value?.sourceMethod === "cli_live") return [];
  }
  return catalog.value?.effortOptions ?? [];
});

const effectiveEffort = computed(() => {
  const list = effortOptions.value;
  if (list.length === 0) return "";
  const cur = props.effort.trim().toLowerCase();
  if (cur && list.some((e) => e.value === cur)) return cur;
  if (!props.allowDefaultFallback && !props.modelId.trim()) return "";
  const optDef = activeModelOption.value?.defaultEffort;
  if (optDef && list.some((e) => e.value === optDef)) return optDef;
  const catDef = catalog.value?.defaultEffort;
  if (catDef && list.some((e) => e.value === catDef)) return catDef;
  return list[0].value;
});

const serviceTiers = computed(() => catalog.value?.serviceTiers ?? []);

const modelTriggerLabel = computed(() => {
  if (showRawParams.value) {
    if (activePlanner.value) return activePlanner.value.model;
    return effectiveModelId.value || (props.allowDefaultFallback ? "选择模型" : "默认模型");
  }
  if (activeModelOption.value) {
    return optionShortDisplayName(activeModelOption.value);
  }
  if (effectiveModelId.value) {
    return formatModelDisplayName(effectiveModelId.value, catalog.value).shortName;
  }
  return props.allowDefaultFallback ? "选择模型" : "默认模型";
});

const effortTriggerLabel = computed(() => {
  if (showRawParams.value) {
    if (activePlanner.value) return `规划：${activePlanner.value.model}`;
    return effectiveEffort.value || "默认强度";
  }
  if (activePlanner.value) return `规划：${activePlanner.value.label}`;
  const cur = effectiveEffort.value;
  if (!cur) return "默认强度";
  const found = effortOptions.value.find((e) => e.value === cur);
  return found?.label ?? cur;
});

const tierTriggerLabel = computed(() => {
  if (showRawParams.value) {
    return props.serviceTier || "默认速度";
  }
  if (!props.serviceTier) return "默认速度";
  const found = serviceTiers.value.find((t) => t.value === props.serviceTier);
  return found?.label ?? props.serviceTier;
});

function rawModelIdForOption(model: { id: string; plannerOptions?: Array<{ value: string; model: string }> } | undefined): string {
  if (!model) return "default";
  if (model.plannerOptions?.length) {
    const matched = resolvePlannerOption(model as typeof activeModelOption.value, props.planner);
    return matched?.model ?? model.plannerOptions[0].model;
  }
  return model.id;
}

function distinctRawLabel(displayLabel: string, rawVal: string): string {
  const cleanRaw = rawVal.trim();
  if (!cleanRaw) return "";
  if (displayLabel.trim().toLowerCase() === cleanRaw.toLowerCase()) return "";
  return cleanRaw;
}

function measureSeparation(kind: "model" | "effort" | "tier"): boolean {
  const prev = needsSeparation.value[kind];
  if (!showRawParams.value) {
    needsSeparation.value[kind] = false;
    return prev !== false;
  }
  const menu =
    kind === "model"
      ? modelMenuRef.value
      : kind === "effort"
        ? effortMenuRef.value
        : tierMenuRef.value;
  if (!menu) return false;
  const upper = menu.querySelector<HTMLElement>(".model-group-card--upper");
  const lower = menu.querySelector<HTMLElement>(".model-group-card--lower");
  if (!upper || !lower) return false;

  const baseWidth = lower.offsetWidth;
  if (baseWidth <= 0) return false;
  const upperStyle = getComputedStyle(upper);
  const upperChrome =
    parseFloat(upperStyle.paddingLeft || "0") +
    parseFloat(upperStyle.paddingRight || "0") +
    parseFloat(upperStyle.borderLeftWidth || "0") +
    parseFloat(upperStyle.borderRightWidth || "0");

  let maxRequired = 0;
  for (const btn of upper.querySelectorAll<HTMLElement>(":scope > button")) {
    const btnStyle = getComputedStyle(btn);
    const btnPadX =
      parseFloat(btnStyle.paddingLeft || "0") + parseFloat(btnStyle.paddingRight || "0");
    const gap = parseFloat(btnStyle.columnGap || "24") || 24;
    const titleEl = btn.querySelector<HTMLElement>(".model-item-title");
    const rawEl = btn.querySelector<HTMLElement>(".model-raw-id");
    const titleWidth = titleEl ? titleEl.scrollWidth : 0;
    const rawWidth = rawEl ? rawEl.scrollWidth : 0;
    const rowWidth = upperChrome + btnPadX + (rawEl ? titleWidth + gap + rawWidth : titleWidth);
    if (rowWidth > maxRequired) maxRequired = rowWidth;
  }

  const next = Math.ceil(maxRequired) > baseWidth + 1;
  needsSeparation.value[kind] = next;
  return prev !== next;
}

async function updatePlacement(kind: "model" | "effort" | "tier") {
  await nextTick();
  if (measureSeparation(kind)) {
    await nextTick();
  }
  const map = {
    model: [modelAnchorRef.value, modelMenuRef.value],
    effort: [effortAnchorRef.value, effortMenuRef.value],
    tier: [tierAnchorRef.value, tierMenuRef.value],
  } as const;
  const [anchor, menu] = map[kind];
  placement.value[kind] = computeMenuPlacement(anchor, menu, "up", 12);
}

async function toggleMenu(kind: "model" | "effort" | "tier") {
  if (props.disabled) return;
  if (openMenu.value === kind) {
    openMenu.value = null;
    return;
  }
  openMenu.value = kind;
  if (!catalog.value) {
    void ensureSourceCatalog(props.sourceId);
  }
  await updatePlacement(kind);
}

function selectModel(nextId: string) {
  emit("update:modelId", nextId);
  const nextOption = findActiveModelOption(catalog.value, nextId);
  if (nextOption?.plannerOptions?.length) {
    if (!nextOption.plannerOptions.some((p) => p.value === props.planner || p.model === props.planner)) {
      emit("update:planner", nextOption.plannerOptions[0].value);
    }
    emit("update:effort", "");
  } else {
    const allowed = nextOption?.supportedEfforts ?? catalog.value?.effortOptions ?? [];
    if (allowed.length > 0) {
      const cur = props.effort.trim().toLowerCase();
      if (!cur || !allowed.some((e) => e.value === cur)) {
        const nextEffort =
          (nextOption?.defaultEffort && allowed.some((e) => e.value === nextOption.defaultEffort)
            ? nextOption.defaultEffort
            : undefined) ??
          (catalog.value?.defaultEffort && allowed.some((e) => e.value === catalog.value?.defaultEffort)
            ? catalog.value.defaultEffort
            : undefined) ??
          allowed[0].value;
        emit("update:effort", nextEffort);
      }
    } else if (props.effort) {
      emit("update:effort", "");
    }
  }
  openMenu.value = null;
}

async function submitCustomModel() {
  const val = customModelDraft.value.trim();
  if (!val || customSubmitting.value) return;
  customSubmitting.value = true;
  customModelError.value = "";
  try {
    await saveCustomSourceModel(props.sourceId, val);
    customModelDraft.value = "";
    selectModel(val);
    if (openMenu.value) void updatePlacement(openMenu.value);
  } catch (err) {
    customModelError.value = err instanceof Error ? err.message : "添加模型失败";
  } finally {
    customSubmitting.value = false;
  }
}

function selectPlanner(plannerValue: string) {
  emit("update:planner", plannerValue);
  openMenu.value = null;
}

function selectEffort(effortValue: string) {
  emit("update:effort", effortValue);
  openMenu.value = null;
}

function selectTier(tierValue: string) {
  emit("update:serviceTier", tierValue);
  openMenu.value = null;
}

function onToggleRaw(checked: boolean) {
  setShowRawParams(checked);
  if (openMenu.value) void updatePlacement(openMenu.value);
}

function onPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (!target || !openMenu.value) return;
  const activeAnchor =
    openMenu.value === "model"
      ? modelAnchorRef.value
      : openMenu.value === "effort"
        ? effortAnchorRef.value
        : tierAnchorRef.value;
  if (activeAnchor && !activeAnchor.contains(target)) {
    openMenu.value = null;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && openMenu.value) {
    event.stopPropagation();
    openMenu.value = null;
  }
}

function onResize() {
  if (openMenu.value) void updatePlacement(openMenu.value);
}

watch(
  () => props.sourceId,
  (nextId) => {
    openMenu.value = null;
    customModelError.value = "";
    needsSeparation.value = { model: false, effort: false, tier: false };
    if (nextId) void ensureSourceCatalog(nextId);
  },
  { immediate: true },
);

watch([catalog, displayModels, effortOptions, serviceTiers], () => {
  if (openMenu.value) void updatePlacement(openMenu.value);
});

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("resize", onResize);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("keydown", onKeyDown, true);
  window.removeEventListener("resize", onResize);
});

defineExpose({
  getLaunchParams: () =>
    resolveLaunchModelParams({
      catalog: catalog.value,
      selectedModelId: props.allowDefaultFallback ? effectiveModelId.value : props.modelId,
      selectedPlanner: activePlanner.value?.value ?? props.planner,
      selectedEffort: effectiveEffort.value,
      selectedServiceTier: props.serviceTier,
      allowCatalogDefault: props.allowDefaultFallback,
    }),
});
</script>

<template>
  <div style="display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px">
    <div ref="modelAnchorRef" class="md3e-menu-anchor">
      <UiButton
        variant="ghost"
        :class="{ 'is-open': openMenu === 'model' }"
        :disabled="disabled"
        :aria-expanded="openMenu === 'model'"
        aria-haspopup="menu"
        @click.stop="toggleMenu('model')"
      >
        <span>{{ modelTriggerLabel }}</span>
        <UiIcon name="chevron-down" :size="14" class="model-chevron-rot" />
      </UiButton>

      <div
        v-if="openMenu === 'model'"
        ref="modelMenuRef"
        class="md3e-model-grouped-menu"
        :class="[
          placement.model.direction === 'up' ? 'is-up' : 'is-down',
          { 'is-separated': showRawParams && needsSeparation.model },
        ]"
        role="menu"
      >
        <div
          class="model-group-card model-group-card--upper"
          :style="placement.model.maxListHeight ? { maxHeight: `${placement.model.maxListHeight}px` } : undefined"
        >
          <UiMenuItem
            v-for="m in displayModels"
            :key="m.id"
            role="menuitemradio"
            :selected="effectiveModelId.toLowerCase() === m.id.toLowerCase()"
            :style="showRawParams ? { gap: '24px' } : undefined"
            @click="selectModel(m.id)"
          >
            <span class="model-item-title">{{ optionDisplayName(m) }}</span>
            <span v-if="showRawParams && distinctRawLabel(optionDisplayName(m), rawModelIdForOption(m))" class="model-raw-id">{{ distinctRawLabel(optionDisplayName(m), rawModelIdForOption(m)) }}</span>
            <UiIcon
              v-else-if="effectiveModelId.toLowerCase() === m.id.toLowerCase()"
              name="check"
              :size="15"
              class="md3e-menu-item-check"
            />
          </UiMenuItem>

          <div v-if="displayModels.length === 0 && catalogEntry.loading" style="padding: 8px 12px; font-size: 12.5px; color: var(--m3-on-surface-variant)">
            正在获取可用模型…
          </div>
        </div>

        <div class="model-group-card model-group-card--lower" @click.stop>
          <div class="model-seam-divider" aria-hidden="true" />
          <div class="model-switch-row">
            <div>显示原始模型名</div>
            <UiSwitch
              :model-value="showRawParams"
              size="sm"
              aria-label="显示原始模型名"
              @update:model-value="onToggleRaw"
            />
          </div>
          <div class="model-custom-input-wrap">
            <UiInput
              v-model="customModelDraft"
              type="text"
              input-class="model-custom-input"
              placeholder="输入其他模型名称后回车…"
              :disabled="customSubmitting"
              @keydown.enter.prevent="submitCustomModel"
            />
            <div v-if="customModelError" style="margin-top: 4px; font-size: 11.5px; color: var(--m3-error)">
              {{ customModelError }}
            </div>
          </div>
        </div>
      </div>
    </div>

    <div v-if="plannerOptions.length > 0 || effortOptions.length > 0" ref="effortAnchorRef" class="md3e-menu-anchor">
      <UiButton
        variant="ghost"
        :class="{ 'is-open': openMenu === 'effort' }"
        :disabled="disabled"
        :aria-expanded="openMenu === 'effort'"
        aria-haspopup="menu"
        @click.stop="toggleMenu('effort')"
      >
        <span>{{ effortTriggerLabel }}</span>
        <UiIcon name="chevron-down" :size="14" class="model-chevron-rot" />
      </UiButton>

      <div
        v-if="openMenu === 'effort'"
        ref="effortMenuRef"
        class="md3e-model-grouped-menu is-compact"
        :class="[
          placement.effort.direction === 'up' ? 'is-up' : 'is-down',
          { 'is-separated': showRawParams && needsSeparation.effort },
        ]"
        role="menu"
      >
        <div
          class="model-group-card model-group-card--upper"
          :style="placement.effort.maxListHeight ? { maxHeight: `${placement.effort.maxListHeight}px` } : undefined"
        >
          <template v-if="plannerOptions.length > 0">
            <UiMenuItem
              v-for="pl in plannerOptions"
              :key="pl.value"
              role="menuitemradio"
              :selected="activePlanner?.value === pl.value"
              :style="showRawParams ? { gap: '24px' } : undefined"
              @click="selectPlanner(pl.value)"
            >
              <span class="model-item-title">{{ pl.label }}</span>
              <span v-if="showRawParams && distinctRawLabel(pl.label, pl.model)" class="model-raw-id">{{ distinctRawLabel(pl.label, pl.model) }}</span>
              <UiIcon v-else-if="activePlanner?.value === pl.value" name="check" :size="15" class="md3e-menu-item-check" />
            </UiMenuItem>
          </template>

          <template v-else>
            <UiMenuItem
              v-for="ef in effortOptions"
              :key="ef.value"
              role="menuitemradio"
              :selected="effectiveEffort === ef.value"
              :style="showRawParams ? { gap: '24px' } : undefined"
              @click="selectEffort(ef.value)"
            >
              <span class="model-item-title">{{ ef.label }}</span>
              <span v-if="showRawParams && distinctRawLabel(ef.label, ef.value)" class="model-raw-id">{{ distinctRawLabel(ef.label, ef.value) }}</span>
              <UiIcon v-else-if="effectiveEffort === ef.value" name="check" :size="15" class="md3e-menu-item-check" />
            </UiMenuItem>
          </template>
        </div>

        <div class="model-group-card model-group-card--lower" @click.stop>
          <div class="model-seam-divider" aria-hidden="true" />
          <div class="model-switch-row">
            <div>显示原始参数</div>
            <UiSwitch
              :model-value="showRawParams"
              size="sm"
              aria-label="显示原始参数"
              @update:model-value="onToggleRaw"
            />
          </div>
        </div>
      </div>
    </div>

    <div v-if="serviceTiers.length > 0" ref="tierAnchorRef" class="md3e-menu-anchor">
      <UiButton
        variant="ghost"
        :class="{ 'is-open': openMenu === 'tier' }"
        :disabled="disabled"
        :aria-expanded="openMenu === 'tier'"
        aria-haspopup="menu"
        @click.stop="toggleMenu('tier')"
      >
        <span>{{ tierTriggerLabel }}</span>
        <UiIcon name="chevron-down" :size="14" class="model-chevron-rot" />
      </UiButton>

      <div
        v-if="openMenu === 'tier'"
        ref="tierMenuRef"
        class="md3e-model-grouped-menu is-compact"
        :class="[
          placement.tier.direction === 'up' ? 'is-up' : 'is-down',
          { 'is-separated': showRawParams && needsSeparation.tier },
        ]"
        role="menu"
      >
        <div
          class="model-group-card model-group-card--upper"
          :style="placement.tier.maxListHeight ? { maxHeight: `${placement.tier.maxListHeight}px` } : undefined"
        >
          <UiMenuItem
            role="menuitemradio"
            :selected="!serviceTier"
            :style="showRawParams ? { gap: '24px' } : undefined"
            @click="selectTier('')"
          >
            <span class="model-item-title">默认速度</span>
            <span v-if="showRawParams" class="model-raw-id">standard</span>
            <UiIcon v-else-if="!serviceTier" name="check" :size="15" class="md3e-menu-item-check" />
          </UiMenuItem>
          <UiMenuItem
            v-for="tier in serviceTiers"
            :key="tier.value"
            role="menuitemradio"
            :selected="serviceTier === tier.value"
            :style="showRawParams ? { gap: '24px' } : undefined"
            @click="selectTier(tier.value)"
          >
            <span class="model-item-title">{{ tier.label }}</span>
            <span v-if="showRawParams && distinctRawLabel(tier.label, tier.value)" class="model-raw-id">{{ distinctRawLabel(tier.label, tier.value) }}</span>
            <UiIcon v-else-if="serviceTier === tier.value" name="check" :size="15" class="md3e-menu-item-check" />
          </UiMenuItem>
        </div>

        <div class="model-group-card model-group-card--lower" @click.stop>
          <div class="model-seam-divider" aria-hidden="true" />
          <div class="model-switch-row">
            <div>显示原始参数</div>
            <UiSwitch
              :model-value="showRawParams"
              size="sm"
              aria-label="显示原始参数"
              @update:model-value="onToggleRaw"
            />
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
