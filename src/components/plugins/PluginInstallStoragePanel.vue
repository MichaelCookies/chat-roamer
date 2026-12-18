<script setup lang="ts">
import { computed, ref } from "vue";
import AppIcon from "../AppIcon.vue";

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
  <div class="md3e-card md3e-card--shape-lg md3e-card--elevation-low plugin-manage-card">
    <div class="plugin-manage-head" style="flex-wrap: wrap">
      <div class="plugin-manage-title-wrap">
        <span class="brand-badge" style="width: 32px; height: 32px">
          <AppIcon name="puzzle" :size="17" />
        </span>
        <strong style="font-size: 15px">安装插件</strong>
      </div>

      <div class="md3e-connected-group" role="tablist" aria-label="插件安装方式">
        <button
          type="button"
          role="tab"
          :aria-selected="installMode === 'copy'"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': installMode === 'copy' }"
          :disabled="installBusy"
          @click="selectMode('copy')"
        >
          本地导入
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="installMode === 'link'"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': installMode === 'link' }"
          :disabled="installBusy"
          @click="selectMode('link')"
        >
          开发链接
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="installMode === 'github'"
          class="md3e-connected-item md3e-connected-item--sm"
          :class="{ 'is-active': installMode === 'github' }"
          :disabled="installBusy"
          @click="selectMode('github')"
        >
          GitHub 拉取
        </button>
      </div>
    </div>

    <div style="display: grid; gap: 6px">
      <div class="plugin-dir-row">
        <div class="plugin-path-input-wrap" :class="{ 'is-error': Boolean(installError) }">
          <input
            :value="activeInput"
            type="text"
            class="plugin-path-input-native"
            :placeholder="
              installMode === 'github'
                ? 'owner/repo、owner/repo@v1.0.0 或 GitHub 仓库链接'
                : '输入或选择本地插件文件夹路径'
            "
            :disabled="installBusy"
            @input="handleInput(($event.target as HTMLInputElement).value)"
            @keydown.enter="handleSubmit"
          />
          <button
            v-if="installMode !== 'github' && canPickDirectory"
            type="button"
            class="md3e-icon-trigger"
            style="width: 30px; height: 30px; flex-shrink: 0"
            title="选择本地插件文件夹"
            aria-label="选择本地插件文件夹"
            :disabled="installBusy"
            @click="emit('chooseLocalDir')"
          >
            <AppIcon name="folder" :size="15" />
          </button>
        </div>
        <button
          type="button"
          class="reader-text-trigger is-primary"
          style="flex-shrink: 0"
          :disabled="installBusy || !activeInput.trim()"
          @click="handleSubmit"
        >
          {{ submitLabel }}
        </button>
      </div>
      <p
        v-if="installError"
        role="alert"
        style="font-size: 12.5px; color: var(--m3-error); line-height: 1.45"
      >
        {{ installError }}
      </p>
    </div>
  </div>
</template>
