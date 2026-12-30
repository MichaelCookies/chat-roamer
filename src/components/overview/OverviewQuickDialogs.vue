<script setup lang="ts">
import type { SourcePluginSummary } from "../../../shared/types";
import { UiAlert, UiButton, UiDialog, UiIcon, UiInput } from "../ui";

defineProps<{
  plugin: SourcePluginSummary;
  dirDialogOpen: boolean;
  dirInput: string;
  dirError: string;
  dirSaving: boolean;
  canPickDirectory: boolean;
  linkDialogOpen: boolean;
  linkInput: string;
  linkError: string;
  linkResolving: boolean;
}>();

const emit = defineEmits<{
  "update:dirDialogOpen": [val: boolean];
  "update:dirInput": [val: string];
  chooseDir: [];
  submitDir: [];
  "update:linkDialogOpen": [val: boolean];
  "update:linkInput": [val: string];
  submitLink: [];
}>();
</script>

<template>
  <UiDialog :open="dirDialogOpen" :title="`切换 ${plugin.name} 数据目录`" @close="emit('update:dirDialogOpen', false)">
    <div style="display: grid; gap: 12px">
      <p style="font-size: 14px; color: var(--sys-on-surface-variant)">
        指定 {{ plugin.name }} 对话历史所在的本地文件夹路径。
      </p>
      <div class="plugin-dir-row">
        <UiInput
          :model-value="dirInput"
          type="text"
          :placeholder="`默认：${plugin.defaultDirHint}`"
          @update:model-value="emit('update:dirInput', $event)"
          @keydown.enter="emit('submitDir')"
        />
        <UiButton
          v-if="canPickDirectory"
          variant="text"
          tone="neutral"
          size="sm"
          @click="emit('chooseDir')"
        >
          <UiIcon name="folder" :size="15" />
          选择文件夹
        </UiButton>
      </div>
      <UiAlert v-if="dirError" tone="error">{{ dirError }}</UiAlert>
    </div>

    <template #actions>
      <UiButton variant="text" tone="primary" size="md" @click="emit('update:dirDialogOpen', false)">取消</UiButton>
      <UiButton variant="filled" size="md" :disabled="dirSaving" @click="emit('submitDir')">确认切换</UiButton>
    </template>
  </UiDialog>

  <UiDialog :open="linkDialogOpen" :title="`通过链接直达 ${plugin.name} 会话`" @close="emit('update:linkDialogOpen', false)">
    <div style="display: grid; gap: 12px">
      <p style="font-size: 14px; color: var(--sys-on-surface-variant)">
        粘贴深度链接或会话 UUID，支持直达活跃、已归档与内部子代理记录。
      </p>
      <UiInput
        :model-value="linkInput"
        type="text"
        :placeholder="plugin.capabilities.deepLinkPlaceholder || '输入深度链接或 ID...'"
        @update:model-value="emit('update:linkInput', $event)"
        @keydown.enter="emit('submitLink')"
      />
      <UiAlert v-if="linkError" tone="error">{{ linkError }}</UiAlert>
    </div>

    <template #actions>
      <UiButton variant="text" tone="primary" size="md" @click="emit('update:linkDialogOpen', false)">取消</UiButton>
      <UiButton variant="filled" size="md" :disabled="linkResolving" @click="emit('submitLink')">打开会话</UiButton>
    </template>
  </UiDialog>
</template>
