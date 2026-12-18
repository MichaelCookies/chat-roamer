<script setup lang="ts">
import { computed } from "vue";
import { launchExternalUri, resolveExternalOpenAction } from "../../lib/external-open";
import { useSourcesStore } from "../../stores/sources";
import AppIcon from "../AppIcon.vue";
import AppSpinner from "../AppSpinner.vue";
import type { CollabSide } from "./types";

const props = defineProps<{
  guideZeroSwitchMode: boolean;
  isActiveStandbyReady: boolean;
  isActiveStandbyTargetRunning: boolean;
  activeStandbyTarget: CollabSide;
  activeQueuedStandbyMail: boolean;
  guideMasterSide: CollabSide | null;
  guideLaunchPrompt: string;
  copiedFlag: boolean;
  masterCopiedFlag: boolean;
  showPermissionWaitHint: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  switchToWindowStandby: [];
  recopyPrompt: [];
  copyMasterPull: [];
}>();

const sources = useSourcesStore();

const standbyExternalAction = computed(() =>
  resolveExternalOpenAction(sources.getPlugin(props.activeStandbyTarget.source), {
    id: props.activeStandbyTarget.id,
    sourceUri: props.activeStandbyTarget.sourceUri,
    clientChannel: props.activeStandbyTarget.clientChannel,
  }),
);

const masterExternalAction = computed(() =>
  props.guideMasterSide
    ? resolveExternalOpenAction(sources.getPlugin(props.guideMasterSide.source), {
        id: props.guideMasterSide.id,
        sourceUri: props.guideMasterSide.sourceUri,
        clientChannel: props.guideMasterSide.clientChannel,
      })
    : null,
);
</script>

<template>
  <div
    v-if="guideZeroSwitchMode"
    style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-primary-container); color: var(--m3-on-primary-container); display: grid; gap: 10px"
  >
    <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14.5px">
      <AppIcon name="check-circle" :size="18" />
      <span>免切窗口结对已就绪：无需去伙伴窗口粘贴口令</span>
    </div>
    <p style="margin: 0; font-size: 13px; line-height: 1.55">
      主控端发送任务时，档案馆会在后台自动拉起 {{ sources.getPluginLabel(activeStandbyTarget.source) }}《{{ activeStandbyTarget.title }}》处理并回传结果。
    </p>
    <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap">
      <button type="button" class="reader-text-trigger" :disabled="busy" @click="emit('switchToWindowStandby')">
        改为在伙伴原窗口待命
      </button>
    </div>
  </div>

  <div
    v-else-if="isActiveStandbyReady"
    style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-primary-container); color: var(--m3-on-primary-container); display: grid; gap: 8px"
  >
    <div style="display: flex; align-items: center; gap: 8px; font-weight: 700; font-size: 14.5px">
      <AppIcon name="check-circle" :size="18" />
      <span>待命已就绪：{{ sources.getPluginLabel(activeStandbyTarget.source) }} 正在自动等待新任务</span>
    </div>
    <p style="margin: 0; font-size: 13px; line-height: 1.55">
      《{{ activeStandbyTarget.title }}》已进入后台挂起等待，其它对话发来的任务会直接被它认领处理。
    </p>
  </div>

  <div
    v-else-if="isActiveStandbyTargetRunning"
    style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px"
  >
    <div style="display: flex; align-items: center; gap: 8px; font-weight: 600; font-size: 14px; color: var(--m3-primary)">
      <AppSpinner inline />
      <span>{{ sources.getPluginLabel(activeStandbyTarget.source) }} 正在处理当前轮次</span>
    </div>
    <p style="margin: 0; font-size: 13px; color: var(--m3-on-surface-variant); line-height: 1.55">
      当前轮次完成后将由助手钩子自动接管并切入待命状态，无需手动去窗口发送启动口令。
    </p>
  </div>

  <div
    v-else
    style="padding: 16px 18px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 12px"
  >
    <div style="display: grid; gap: 4px">
      <strong style="font-size: 14px">
        {{ copiedFlag ? "已自动复制启动口令，请切回助手窗口粘贴并回车" : "请复制下方启动口令，切回助手窗口粘贴并回车" }}
      </strong>
      <p style="margin: 0; font-size: 12.5px; color: var(--m3-on-surface-variant); line-height: 1.5">
        目标窗口：{{ sources.getPluginLabel(activeStandbyTarget.source) }} 《{{ activeStandbyTarget.title }}》
      </p>
    </div>

    <div
      style="padding: 12px 14px; border-radius: var(--m3-shape-md); border: 1px solid var(--m3-outline-variant); background-color: var(--m3-surface); font-size: 12.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; user-select: all"
    >{{ guideLaunchPrompt }}</div>

    <div v-if="showPermissionWaitHint" class="md3e-alert md3e-alert--info" style="font-size: 12.5px">
      <span class="md3e-alert-text">
        待命配置已被读取，但尚未检测到助手开始等待连接，请检查对应助手窗口是否有待确认的工具授权提示。
      </span>
    </div>

    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap">
      <div style="display: inline-flex; align-items: center; gap: 10px; flex-wrap: wrap">
        <button type="button" class="md3e-btn md3e-btn--tonal md3e-btn--sm" @click="emit('recopyPrompt')">
          <AppIcon :name="copiedFlag ? 'check' : 'copy'" :size="15" />
          <span>{{ copiedFlag ? "已复制口令" : "重新复制口令" }}</span>
        </button>
        <button
          v-if="standbyExternalAction"
          type="button"
          class="reader-text-trigger is-primary"
          @click="void launchExternalUri(standbyExternalAction.url)"
        >
          <AppIcon name="external-link" :size="14" />
          <span>{{ standbyExternalAction.label }}</span>
        </button>
      </div>
      <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--m3-on-surface-variant)">
        <AppSpinner inline />
        <span>{{ activeQueuedStandbyMail ? "等待助手触发进入待命…" : "正在检测助手待命状态…" }}</span>
      </span>
    </div>
  </div>

  <div
    v-if="guideMasterSide"
    style="padding: 14px 16px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px"
  >
    <strong style="font-size: 13.5px">
      主控派活方：{{ sources.getPluginLabel(guideMasterSide.source) }} 《{{ guideMasterSide.title }}》
    </strong>
    <p style="margin: 0; font-size: 12.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
      待命方就绪后，直接切到主控窗口输入你的真实需求并回车即可，对方伙伴的地址和协作规则会自动附带进上下文。
    </p>
    <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap">
      <button
        v-if="masterExternalAction"
        type="button"
        class="reader-text-trigger is-primary"
        @click="void launchExternalUri(masterExternalAction.url)"
      >
        <AppIcon name="external-link" :size="14" />
        <span>{{ masterExternalAction.label }}</span>
      </button>
      <button type="button" class="reader-text-trigger" @click="emit('copyMasterPull')">
        <AppIcon :name="masterCopiedFlag ? 'check' : 'copy'" :size="14" />
        <span>{{ masterCopiedFlag ? "已复制主控拉取指令" : "复制主控拉取指令（备用）" }}</span>
      </button>
    </div>
  </div>
</template>
