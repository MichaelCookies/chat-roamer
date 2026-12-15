<script setup lang="ts">
import type { SourcePluginSummary } from "../../../shared/types";
import AppDialog from "../AppDialog.vue";
import AppIcon from "../AppIcon.vue";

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
  <AppDialog :open="dirDialogOpen" :title="`切换 ${plugin.name} 数据目录`" @close="emit('update:dirDialogOpen', false)">
    <div style="display: grid; gap: 12px">
      <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
        指定 {{ plugin.name }} 对话历史所在的本地文件夹路径。
      </p>
      <div class="plugin-dir-row">
        <input
          :value="dirInput"
          type="text"
          class="md3e-input"
          :placeholder="`默认：${plugin.defaultDirHint}`"
          @input="emit('update:dirInput', ($event.target as HTMLInputElement).value)"
          @keydown.enter="emit('submitDir')"
        />
        <button v-if="canPickDirectory" type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-on-surface)" @click="emit('chooseDir')">
          <AppIcon name="folder" :size="15" />
          选择文件夹
        </button>
      </div>
      <div v-if="dirError" class="md3e-alert md3e-alert--error">{{ dirError }}</div>
    </div>

    <template #actions>
      <button type="button" class="md3e-btn md3e-btn--text" @click="emit('update:dirDialogOpen', false)">取消</button>
      <button type="button" class="md3e-btn md3e-btn--filled" :disabled="dirSaving" @click="emit('submitDir')">确认切换</button>
    </template>
  </AppDialog>

  <AppDialog :open="linkDialogOpen" :title="`通过链接直达 ${plugin.name} 会话`" @close="emit('update:linkDialogOpen', false)">
    <div style="display: grid; gap: 12px">
      <p style="font-size: 14px; color: var(--m3-on-surface-variant)">
        粘贴深度链接或会话 UUID，支持直达活跃、已归档与内部子代理记录。
      </p>
      <input
        :value="linkInput"
        type="text"
        class="md3e-input"
        :placeholder="plugin.capabilities.deepLinkPlaceholder || '输入深度链接或 ID...'"
        @input="emit('update:linkInput', ($event.target as HTMLInputElement).value)"
        @keydown.enter="emit('submitLink')"
      />
      <div v-if="linkError" class="md3e-alert md3e-alert--error">{{ linkError }}</div>
    </div>

    <template #actions>
      <button type="button" class="md3e-btn md3e-btn--text" @click="emit('update:linkDialogOpen', false)">取消</button>
      <button type="button" class="md3e-btn md3e-btn--filled" :disabled="linkResolving" @click="emit('submitLink')">打开会话</button>
    </template>
  </AppDialog>
</template>
