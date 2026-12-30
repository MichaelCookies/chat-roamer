<script setup lang="ts">
import { computed, ref } from "vue";
import { UiButton, UiCard, UiIcon, UiIconButton, UiInput, UiSegmented } from "../ui";

type InstallSourceMode = "copy" | "link" | "github";

const props = defineProps<{
  localInstallDir: string;
  localInstallMode: "copy" | "link";
  githubRepoInput: string;
  installBusy: boolean;
  installError: string;
  canPickDirectory: boolean;
}>();

const emit = defineEmits<{
  "update:localInstallDir": [val: string];
  "update:localInstallMode": [mode: "copy" | "link"];
  "update:githubRepoInput": [val: string];
  clearInstallError: [];
  chooseLocalDir: [];
  installLocal: [];
  installGithub: [];
}>();

const installMode = ref<InstallSourceMode>(props.localInstallMode);

const modeOptions = [
  { value: "copy" as const, label: "本地导入" },
  { value: "link" as const, label: "开发链接" },
  { value: "github" as const, label: "GitHub 拉取" },
];

const activeInput = computed(() =>
  installMode.value === "github" ? props.githubRepoInput : props.localInstallDir,
);

const submitLabel = computed(() => {
  if (installMode.value === "link") return "建立链接";
  if (installMode.value === "github") return "拉取并安装";
  return "导入插件";
});

function selectMode(next: InstallSourceMode) {
  installMode.value = next;
  if (next === "copy" || next === "link") {
    emit("update:localInstallMode", next);
  }
  emit("clearInstallError");
}

function handleInput(val: string) {
  emit("clearInstallError");
  if (installMode.value === "github") emit("update:githubRepoInput", val);
  else emit("update:localInstallDir", val);
}

function handleSubmit() {
  if (props.installBusy || !activeInput.value.trim()) return;
  if (installMode.value === "github") emit("installGithub");
  else emit("installLocal");
}
</script>

<template>
  <UiCard elevation="low" shape="lg" class="plugin-manage-card">
    <div class="plugin-manage-head" style="flex-wrap: wrap">
      <div class="plugin-manage-title-wrap">
        <span class="brand-badge" style="width: 32px; height: 32px">
          <UiIcon name="puzzle" :size="17" />
        </span>
        <strong style="font-size: 15px">安装插件</strong>
      </div>

      <UiSegmented
        :model-value="installMode"
        :options="modeOptions"
        size="sm"
        label="插件安装方式"
        @update:model-value="selectMode($event)"
      />
    </div>

    <div style="display: grid; gap: 6px">
      <div class="plugin-dir-row">
        <UiInput
          :model-value="activeInput"
          type="text"
          variant="bare"
          wrapper-class="plugin-path-input-wrap"
          :class="{ 'is-error': Boolean(installError) }"
          input-class="plugin-path-input-native"
          :placeholder="
            installMode === 'github'
              ? 'owner/repo、owner/repo@v1.0.0 或 GitHub 仓库链接'
              : '输入或选择本地插件文件夹路径'
          "
          :disabled="installBusy"
          @update:model-value="handleInput"
          @keydown.enter="handleSubmit"
        >
          <template #suffix>
            <UiIconButton
              v-if="installMode !== 'github' && canPickDirectory"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="选择本地插件文件夹"
              aria-label="选择本地插件文件夹"
              :disabled="installBusy"
              @click="emit('chooseLocalDir')"
            >
              <UiIcon name="folder" :size="15" />
            </UiIconButton>
          </template>
        </UiInput>
        <UiButton
          variant="ghost"
          tone="primary"
          style="flex-shrink: 0"
          :disabled="installBusy || !activeInput.trim()"
          @click="handleSubmit"
        >
          {{ submitLabel }}
        </UiButton>
      </div>
      <p
        v-if="installError"
        role="alert"
        style="font-size: 12.5px; color: var(--sys-error); line-height: 1.45"
      >
        {{ installError }}
      </p>
    </div>
  </UiCard>
</template>
