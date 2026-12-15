<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { Harness, HookPreview } from "../../shared/types";
import { updateHooks } from "../lib/api";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppIcon from "./AppIcon.vue";
import AppSelectMenu from "./AppSelectMenu.vue";

const sources = useSourcesStore();
const harnessOptions = computed(() =>
  sources.connectablePlugins.value.map((p) => ({ value: p.id, label: p.name })),
);
const scopeOptions = [
  { value: "workspace", label: "指定项目文件夹" },
  { value: "global", label: "当前用户全局" },
];

const harness = ref<Harness>(harnessOptions.value[0]?.value ?? "");
const activeHookHint = computed(
  () => sources.getPlugin(harness.value)?.capabilities.hookSetupHint || "",
);
watch(
  harnessOptions,
  (opts) => {
    if (!opts.length) return;
    if (!opts.some((opt) => opt.value === harness.value)) {
      harness.value = opts[0].value;
    }
  },
  { immediate: true },
);
const scope = ref("workspace");
const workspace = ref("");
const action = ref<"install" | "uninstall">("install");
const actionMenuOpen = ref(false);
const actionMenuAnchorRef = ref<HTMLElement | null>(null);
const plan = ref<HookPreview>();
const busy = ref(false);
const message = ref("");
const error = ref("");

function onDocumentClick(event: MouseEvent) {
  if (!actionMenuOpen.value) return;
  const el = actionMenuAnchorRef.value;
  if (el && !el.contains(event.target as Node)) {
    actionMenuOpen.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && actionMenuOpen.value) {
    actionMenuOpen.value = false;
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  window.addEventListener("keydown", onKeyDown);
});

onBeforeUnmount(() => {
  document.removeEventListener("click", onDocumentClick);
  window.removeEventListener("keydown", onKeyDown);
});

watch([harness, scope, workspace, action], () => {
  plan.value = undefined;
  message.value = "";
  error.value = "";
});

async function apply(commit: boolean) {
  busy.value = true;
  message.value = "";
  error.value = "";
  try {
    const result = await updateHooks(commit ? action.value : "preview", {
      harness: harness.value,
      scope: scope.value,
      workspace: workspace.value.trim(),
      action: action.value,
      revision: plan.value?.revision,
    });
    plan.value = commit ? undefined : result;
    if (commit) {
      message.value =
        (action.value === "install" ? "已写入配置" : "已移除配置") +
        "，请在客户端确认并重载。";
      for (const file of result.files) {
        if (file.backup) message.value += `\n已备份原文件：${file.backup}`;
      }
    }
  } catch (err) {
    plan.value = undefined;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    busy.value = false;
  }
}

async function copy(text: string) {
  try {
    await writeClipboard(text);
    message.value = "已复制配置片段";
  } catch {
    error.value = "无法访问剪贴板，请手动复制";
  }
}
</script>

<template>
  <section class="context-panel">
    <p>选择单个项目文件夹或全局配置位置，预览变更后再写入；修改前会自动在原目录备份原有文件。</p>
    <p v-if="activeHookHint">{{ activeHookHint }}</p>
    <div class="context-fields">
      <div class="hook-field">
        <span style="font-size: 13px; font-weight: 500">客户端</span>
        <AppSelectMenu
          :model-value="harness"
          :options="harnessOptions"
          variant="field"
          label="客户端"
          :disabled="busy"
          @update:model-value="(v) => (harness = v as Harness)"
        />
      </div>
      <div class="hook-field">
        <span style="font-size: 13px; font-weight: 500">生效范围</span>
        <AppSelectMenu
          :model-value="scope"
          :options="scopeOptions"
          variant="field"
          label="生效范围"
          :disabled="busy"
          @update:model-value="(v) => (scope = v)"
        />
      </div>
    </div>
    <label v-if="scope === 'workspace'">
      项目文件夹路径
      <input
        v-model="workspace"
        :disabled="busy"
        class="md3e-input"
        placeholder="输入已存在的本机绝对路径"
      />
    </label>
    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
      <div ref="actionMenuAnchorRef" class="md3e-menu-anchor">
        <button
          type="button"
          class="reader-text-trigger"
          :disabled="busy"
          aria-label="操作类型"
          :aria-expanded="actionMenuOpen"
          aria-haspopup="menu"
          @click.stop="actionMenuOpen = !actionMenuOpen"
        >
          <span>{{ action === "install" ? "安装连接" : "移除连接" }}</span>
          <AppIcon name="chevron-down" :size="15" />
        </button>
        <Transition name="md3e-menu">
          <div
            v-if="actionMenuOpen"
            class="md3e-menu-surface is-vue-transition"
            style="left: 0; top: calc(100% + 6px); min-width: 148px"
            role="menu"
          >
            <button
              type="button"
              class="md3e-menu-item"
              style="justify-content: space-between"
              role="menuitem"
              @click="action = 'install'; actionMenuOpen = false"
            >
              <span>安装连接</span>
              <AppIcon v-if="action === 'install'" name="check" :size="15" style="color: var(--m3-primary)" />
            </button>
            <button
              type="button"
              class="md3e-menu-item"
              style="justify-content: space-between"
              role="menuitem"
              @click="action = 'uninstall'; actionMenuOpen = false"
            >
              <span>移除连接</span>
              <AppIcon v-if="action === 'uninstall'" name="check" :size="15" style="color: var(--m3-primary)" />
            </button>
          </div>
        </Transition>
      </div>
      <button
        type="button"
        class="md3e-btn md3e-btn--tonal md3e-btn--sm"
        :disabled="busy || (scope === 'workspace' && !workspace.trim())"
        @click="apply(false)"
      >
        预览变更
      </button>
    </div>

    <div v-for="file in plan?.files" :key="file.path" class="context-item">
      <strong>{{ file.path }}</strong>
      <div class="mcp-section-head">
        <span>标准配置片段</span>
        <button type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" @click="copy(file.snippet)">
          复制片段
        </button>
      </div>
      <pre>{{ file.snippet }}</pre>
      <strong>本次变更</strong>
      <pre>{{ file.diff || "无需变更" }}</pre>
    </div>

    <button
      v-if="plan?.files.some((file) => file.diff)"
      type="button"
      class="md3e-btn md3e-btn--filled md3e-btn--sm"
      :disabled="busy"
      @click="apply(true)"
    >
      确认{{ action === "install" ? "写入" : "移除" }}
    </button>

    <div
      v-if="message || error"
      role="status"
      class="md3e-alert"
      :class="error ? 'md3e-alert--error' : 'md3e-alert--info'"
    >
      <span class="md3e-alert-text" style="white-space: pre-line">{{ error || message }}</span>
      <button
        type="button"
        class="md3e-alert-close"
        aria-label="关闭提示"
        @click="error = ''; message = ''"
      >
        <AppIcon name="close" :size="15" />
      </button>
    </div>
  </section>
</template>
