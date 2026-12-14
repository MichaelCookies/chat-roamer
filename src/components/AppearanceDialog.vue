<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import {
  useTheme,
  type EntryPositionPreference,
  type ReadingSize,
  type ThemePreference,
} from "../theme/plugin";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const theme = useTheme();

const fixedMenuOpen = ref(false);
const fixedAnchorRef = ref<HTMLElement | null>(null);
const lastFixedChoice = ref<"bottom" | "top">(
  theme.entryPosition.value === "top" ? "top" : "bottom",
);

watch(
  () => theme.entryPosition.value,
  (val) => {
    if (val === "bottom" || val === "top") {
      lastFixedChoice.value = val;
    }
  },
);

watch(
  () => props.open,
  (isOpen) => {
    if (!isOpen) {
      fixedMenuOpen.value = false;
    }
  },
);

const modeOptions: Array<{
  value: ThemePreference;
  title: string;
  desc: string;
}> = [
  { value: "auto", title: "自动跟随系统", desc: "随系统深浅外观同步" },
  { value: "light", title: "浅色表面", desc: "高明度纸感白底卡片" },
  { value: "dark", title: "深色表面", desc: "低眩光暗色分层表面" },
];

const sizeOptions: Array<{
  value: ReadingSize;
  title: string;
  desc: string;
}> = [
  { value: "compact", title: "紧凑 (15px)", desc: "适合一屏浏览更多内容" },
  { value: "comfortable", title: "舒适 (16px)", desc: "默认长文阅读黄金比例" },
  { value: "large", title: "宽松 (17.5px)", desc: "更大字号与行距" },
];

const fixedPositionOptions: Array<{
  value: "bottom" | "top";
  title: string;
  desc: string;
}> = [
  {
    value: "bottom",
    title: "始终直达底部",
    desc: "所有对话打开均直接定位到最新一轮末尾",
  },
  {
    value: "top",
    title: "始终从头阅读",
    desc: "所有对话打开均停在第 1 轮（保留续读提示）",
  },
];

const isFixedPosition = computed(
  () =>
    theme.entryPosition.value === "bottom" ||
    theme.entryPosition.value === "top",
);

const activeFixedMeta = computed(() => {
  const target = isFixedPosition.value
    ? theme.entryPosition.value
    : lastFixedChoice.value;
  return (
    fixedPositionOptions.find((o) => o.value === target) ??
    fixedPositionOptions[0]
  );
});

function selectEntryPosition(val: EntryPositionPreference) {
  theme.setEntryPosition(val);
  fixedMenuOpen.value = false;
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!fixedMenuOpen.value) return;
  const target = event.target as Node | null;
  if (fixedAnchorRef.value && target && !fixedAnchorRef.value.contains(target)) {
    fixedMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("pointerdown", onDocumentPointerDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDocumentPointerDown);
});
</script>

<template>
  <AppDialog :open="open" title="MD3E 外观与阅读排版" @close="emit('close')">
    <div style="display: grid; gap: 24px">
      <section>
        <h3 style="margin: 0 0 4px; font-size: 16px">色彩主题包</h3>
        <p style="margin-bottom: 12px; font-size: 13.5px; color: var(--m3-on-surface-variant)">
          基于 Google HCT 色彩空间生成的 45 角色高对比双模态配色。
        </p>
        <div class="appearance-grid-2">
          <button
            v-for="pkg in theme.themes"
            :key="pkg.id"
            type="button"
            class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option"
            :class="
              theme.activeThemeId.value === pkg.id
                ? 'md3e-card--selected'
                : 'md3e-card--elevation-low'
            "
            @click="theme.setTheme(pkg.id)"
          >
            <div class="conversation-card-head">
              <span class="theme-title-group">
                <span class="theme-swatch-group" aria-hidden="true">
                  <span
                    v-for="(swatch, idx) in pkg.preview[theme.resolvedVariant.value]"
                    :key="idx"
                    class="theme-swatch-dot"
                    :style="{ backgroundColor: swatch }"
                  />
                </span>
                <strong style="font-size: 15px">{{ pkg.name }}</strong>
              </span>
              <AppIcon
                v-if="theme.activeThemeId.value === pkg.id"
                name="check"
                :size="18"
              />
            </div>
            <span style="font-size: 13px; opacity: 0.85">{{ pkg.description }}</span>
          </button>
        </div>
      </section>

      <section>
        <h3 style="margin: 0 0 12px; font-size: 16px">明暗模式</h3>
        <div class="appearance-grid-3">
          <button
            v-for="item in modeOptions"
            :key="item.value"
            type="button"
            class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option"
            :class="
              theme.preference.value === item.value
                ? 'md3e-card--selected'
                : 'md3e-card--elevation-low'
            "
            @click="theme.setPreference(item.value)"
          >
            <div class="conversation-card-head">
              <strong style="font-size: 14px">{{ item.title }}</strong>
              <AppIcon
                v-if="theme.preference.value === item.value"
                name="check"
                :size="17"
              />
            </div>
            <span style="font-size: 12.5px; opacity: 0.85">{{ item.desc }}</span>
          </button>
        </div>
      </section>

      <section>
        <h3 style="margin: 0 0 12px; font-size: 16px">阅读字号</h3>
        <div class="appearance-grid-3">
          <button
            v-for="item in sizeOptions"
            :key="item.value"
            type="button"
            class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option"
            :class="
              theme.readingSize.value === item.value
                ? 'md3e-card--selected'
                : 'md3e-card--elevation-low'
            "
            @click="theme.setReadingSize(item.value)"
          >
            <div class="conversation-card-head">
              <strong style="font-size: 14px">{{ item.title }}</strong>
              <AppIcon
                v-if="theme.readingSize.value === item.value"
                name="check"
                :size="17"
              />
            </div>
            <span style="font-size: 12.5px; opacity: 0.85">{{ item.desc }}</span>
          </button>
        </div>
      </section>

      <section>
        <h3 style="margin: 0 0 4px; font-size: 16px">打开对话默认位置</h3>
        <p style="margin-bottom: 12px; font-size: 13px; color: var(--m3-on-surface-variant)">
          从搜索结果或指定轮次链接跳转时，始终优先定位到目标轮次。
        </p>
        <div class="appearance-grid-2">
          <button
            type="button"
            class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option"
            :class="
              theme.entryPosition.value === 'smart'
                ? 'md3e-card--selected'
                : 'md3e-card--elevation-low'
            "
            @click="selectEntryPosition('smart')"
          >
            <div class="conversation-card-head">
              <strong style="font-size: 14px">智能定位</strong>
              <AppIcon
                v-if="theme.entryPosition.value === 'smart'"
                name="check"
                :size="17"
              />
            </div>
            <span style="font-size: 12.5px; opacity: 0.85">
              可续聊助手对话直达最新底部，静态归档从头阅读
            </span>
          </button>

          <div
            ref="fixedAnchorRef"
            style="position: relative; min-width: 0; display: flex"
          >
            <button
              type="button"
              class="md3e-card md3e-card--shape-lg md3e-card--interactive appearance-option"
              style="width: 100%"
              :class="
                isFixedPosition
                  ? 'md3e-card--selected'
                  : 'md3e-card--elevation-low'
              "
              :aria-expanded="fixedMenuOpen"
              aria-haspopup="menu"
              @click.stop="fixedMenuOpen = !fixedMenuOpen"
            >
              <div class="conversation-card-head">
                <strong style="font-size: 14px">{{ activeFixedMeta.title }}</strong>
                <span style="display: inline-flex; align-items: center; gap: 6px; flex-shrink: 0">
                  <AppIcon
                    v-if="isFixedPosition"
                    name="check"
                    :size="17"
                  />
                  <AppIcon
                    name="chevron-down"
                    :size="16"
                    class="md3e-disclosure-chevron"
                    :style="fixedMenuOpen ? 'transform: rotate(180deg)' : ''"
                  />
                </span>
              </div>
              <span style="font-size: 12.5px; opacity: 0.85">
                {{ activeFixedMeta.desc }}
              </span>
            </button>

            <Transition name="md3e-menu-up">
              <div
                v-if="fixedMenuOpen"
                class="md3e-menu-surface is-up is-vue-transition"
                style="right: 0; min-width: 268px"
                role="menu"
              >
                <div class="md3e-menu-group">切换固定打开位置</div>
                <button
                  v-for="opt in fixedPositionOptions"
                  :key="opt.value"
                  type="button"
                  class="md3e-menu-item"
                  style="justify-content: space-between"
                  role="menuitem"
                  @click="selectEntryPosition(opt.value)"
                >
                  <div style="min-width: 0">
                    <div style="font-size: 13px; font-weight: 600">{{ opt.title }}</div>
                    <div style="font-size: 12px; color: var(--m3-on-surface-variant)">
                      {{ opt.desc }}
                    </div>
                  </div>
                  <AppIcon
                    v-if="theme.entryPosition.value === opt.value"
                    name="check"
                    :size="16"
                    style="color: var(--m3-primary); flex-shrink: 0"
                  />
                </button>
              </div>
            </Transition>
          </div>
        </div>
      </section>

      <section>
        <h3 style="margin: 0 0 12px; font-size: 16px">消息排版</h3>
        <div
          class="md3e-card md3e-card--shape-lg md3e-card--elevation-low"
          style="display: flex; flex-direction: row; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 18px"
        >
          <div style="display: grid; gap: 4px; min-width: 0; text-align: start">
            <strong style="font-size: 14px">渲染用户消息 Markdown</strong>
            <span style="font-size: 12.5px; color: var(--m3-on-surface-variant)">
              开启后，用户提问中的代码块、表格与列表将按 Markdown 排版显示
            </span>
          </div>
          <label class="md3e-switch" style="flex-shrink: 0">
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="theme.renderUserMarkdown.value"
              aria-label="渲染用户消息 Markdown"
              @change="theme.setRenderUserMarkdown(($event.target as HTMLInputElement).checked)"
            />
          </label>
        </div>
      </section>
    </div>

    <template #actions>
      <button
        type="button"
        class="md3e-btn md3e-btn--text"
        @click="theme.resetAppearance()"
      >
        恢复默认设置
      </button>
      <button
        type="button"
        class="md3e-btn md3e-btn--filled"
        @click="emit('close')"
      >
        完成
      </button>
    </template>
  </AppDialog>
</template>
