<script setup lang="ts">
import { UiAlert, UiDialog } from "./ui";

withDefaults(
  defineProps<{
    open: boolean;
    targetLabel?: string;
    stepCount?: number;
    busy?: boolean;
    errorText?: string;
  }>(),
  {
    targetLabel: "",
    stepCount: 0,
    busy: false,
    errorText: "",
  },
);

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();
</script>

<template>
  <UiDialog
    variant="confirm"
    :open="open"
    title="停止后台运行任务"
    :confirm-action="{ label: busy ? '正在停止…' : '停止运行', danger: true }"
    cancel-label="继续运行"
    :busy="busy"
    @confirm="emit('confirm')"
    @close="emit('cancel')"
  >
    <p class="active-task-confirm-desc">
      即将终止<template v-if="targetLabel">「{{ targetLabel }}」</template>正在执行的后台命令行进程树<template
        v-if="stepCount && stepCount > 0"
      >（当前已执行 {{ stepCount }} 步）</template>。对话中已经落盘的步骤与内容会完整保留，不会删除历史记录。
    </p>

    <UiAlert v-if="errorText" tone="error">
      {{ errorText }}
    </UiAlert>
  </UiDialog>
</template>
