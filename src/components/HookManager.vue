<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { Harness, HookPreview } from "../../shared/types";
import { updateHooks } from "../lib/api";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import {
  UiAlert,
  UiButton,
  UiFlyout,
  UiIcon,
  UiInput,
  UiMenuItem,
  UiSelect,
} from "./ui";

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
const plan = ref<HookPreview>();
const busy = ref(false);
const message = ref("");
const error = ref("");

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
    <p>选择单个项目文件夹或全局配置位置，预览变更后再写入；修改前会自动在应用数据目录保存原有配置备份。</p>
    <p v-if="activeHookHint">{{ activeHookHint }}</p>
    <div class="context-fields">
      <div class="hook-field">
        <span style="font-size: 13px; font-weight: 500">客户端</span>
        <UiSelect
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
        <UiSelect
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
      <UiInput
        v-model="workspace"
        :disabled="busy"
        placeholder="输入已存在的本机绝对路径"
      />
    </label>
    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
      <UiFlyout
        :open="actionMenuOpen"
        direction="down"
        align="start"
        :surface-style="{ left: '0', top: 'calc(100% + 6px)', minWidth: '148px' }"
        @close="actionMenuOpen = false"
      >
        <template #anchor>
          <UiButton
            variant="ghost"
            :disabled="busy"
            aria-label="操作类型"
            :aria-expanded="actionMenuOpen"
            aria-haspopup="menu"
            @click.stop="actionMenuOpen = !actionMenuOpen"
          >
            <span>{{ action === "install" ? "安装连接" : "移除连接" }}</span>
            <UiIcon name="chevron-down" :size="15" />
          </UiButton>
        </template>
        <UiMenuItem
          style="justify-content: space-between"
          :selected="action === 'install'"
          @click="action = 'install'; actionMenuOpen = false"
        >
          <span>安装连接</span>
          <UiIcon v-if="action === 'install'" name="check" :size="15" class="md3e-menu-item-check" />
        </UiMenuItem>
        <UiMenuItem
          style="justify-content: space-between"
          :selected="action === 'uninstall'"
          @click="action = 'uninstall'; actionMenuOpen = false"
        >
          <span>移除连接</span>
          <UiIcon v-if="action === 'uninstall'" name="check" :size="15" class="md3e-menu-item-check" />
        </UiMenuItem>
      </UiFlyout>
      <UiButton
        variant="tonal"
        size="sm"
        :disabled="busy || (scope === 'workspace' && !workspace.trim())"
        @click="apply(false)"
      >
        预览变更
      </UiButton>
    </div>

    <div v-for="file in plan?.files" :key="file.path" class="context-item">
      <strong>{{ file.path }}</strong>
      <div class="mcp-section-head">
        <span>标准配置片段</span>
        <UiButton variant="text" tone="primary" size="sm" @click="copy(file.snippet)">
          复制片段
        </UiButton>
      </div>
      <pre>{{ file.snippet }}</pre>
      <strong>本次变更</strong>
      <pre>{{ file.diff || "无需变更" }}</pre>
    </div>

    <UiButton
      v-if="plan?.files.some((file) => file.diff)"
      variant="filled"
      size="sm"
      :disabled="busy"
      @click="apply(true)"
    >
      确认{{ action === "install" ? "写入" : "移除" }}
    </UiButton>

    <UiAlert
      v-if="message || error"
      role="status"
      :tone="error ? 'error' : 'info'"
      closable
      close-label="关闭提示"
      @close="error = ''; message = ''"
    >
      <span style="white-space: pre-line">{{ error || message }}</span>
    </UiAlert>
  </section>
</template>
