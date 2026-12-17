<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { ContextMail, MailReference, SendModePreference } from "../../../shared/types";
import { useSourcesStore } from "../../stores/sources";
import AppIcon from "../AppIcon.vue";
import ModelConfigPicker from "../collab/ModelConfigPicker.vue";
import PendingMailCard from "../PendingMailCard.vue";
import PluginIcon from "../PluginIcon.vue";

interface SendOptionItem {
  mode: SendModePreference;
  label: string;
  note: string;
  disabled: boolean;
}

const props = defineProps<{
  open: boolean;
  sourceId: string;
  title: string;
  sourceUri?: string;
  clientChannel?: "desktop" | "cli";
  isLocalAssistant: boolean;
  isCurrentStandby: boolean;
  clientConnected: boolean;
  canCliRunNow: boolean;
  canSelectModel: boolean;
  modelId: string;
  planner: string;
  effort: string;
  serviceTier: string;
  composerInput: string;
  composerRefs: MailReference[];
  composerBusy: boolean;
  composerError: string;
  composerNotice: string;
  tailPendingItems: ContextMail[];
  visibleTailPendingItems: ContextMail[];
  hiddenTailPendingCount: number;
  activeSendOption: SendOptionItem;
  isTailItemRunning: (item: ContextMail) => boolean;
  tailHintFor: (item: ContextMail) => string;
}>();

const emit = defineEmits<{
  close: [];
  "update:composerInput": [val: string];
  "update:modelId": [val: string];
  "update:planner": [val: string];
  "update:effort": [val: string];
  "update:serviceTier": [val: string];
  submit: [launchParams?: { targetModel?: string; targetEffort?: string; targetServiceTier?: string }];
  openAutoCollab: [];
  openRefPicker: [];
  removeRef: [refItem: MailReference];
  connectClient: [];
  openGlobalQueue: [];
  preview: [title: string, subtitle: string, instructionText: string, references: MailReference[]];
  runTail: [item: ContextMail, retryReview?: boolean];
  resolveReview: [item: ContextMail, action: "done" | "cancel"];
  cancelTail: [item: ContextMail];
  copyTail: [item: ContextMail];
  copyPull: [item: ContextMail];
}>();

const sources = useSourcesStore();
const composerTextareaRef = ref<HTMLTextAreaElement | null>(null);
const modelPickerRef = ref<InstanceType<typeof ModelConfigPicker> | null>(null);
const overflowAnchorRef = ref<HTMLElement | null>(null);
const overflowOpen = ref(false);

const pluginTitle = computed(() => sources.getPlugin(props.sourceId)?.title || "当前助手");
const cannotWakeHint = computed(() =>
  sources.getCannotWakeHint(props.sourceId, props.clientChannel) ||
  "当前对话无法由命令行直接接管，存入留言后切回原窗口发任意消息即可自动带入",
);
const submitLabel = computed(() =>
  props.canCliRunNow ? props.activeSendOption.label : "存入留言",
);

function syncComposerTextareaHeight() {
  const el = composerTextareaRef.value;
  if (!el) return;
  el.style.height = "auto";
  const clamped = Math.min(176, Math.max(80, el.scrollHeight));
  el.style.height = `${clamped}px`;
  el.style.overflowY = el.scrollHeight > 176 ? "auto" : "hidden";
}

function onPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (overflowOpen.value && overflowAnchorRef.value && target && !overflowAnchorRef.value.contains(target)) {
    overflowOpen.value = false;
  }
}

function onKeyDown(event: KeyboardEvent) {
  if (event.key === "Escape" && overflowOpen.value) {
    overflowOpen.value = false;
  }
}

function submitCurrent() {
  emit("submit", props.canSelectModel ? modelPickerRef.value?.getLaunchParams() : undefined);
}

function runOverflowAction(action: "refs" | "standby" | "preview") {
  overflowOpen.value = false;
  if (action === "refs") {
    emit("openRefPicker");
  } else if (action === "standby") {
    emit("openAutoCollab");
  } else {
    emit(
      "preview",
      "发送内容与参考源预览",
      "以下内容将发送给当前对话，其中参考对话附带 MCP 索引供按需读取完整正文",
      props.composerInput,
      props.composerRefs,
    );
  }
}

watch(() => props.composerInput, () => { void nextTick(syncComposerTextareaHeight); });
watch(() => props.open, async (isOpen) => {
  overflowOpen.value = false;
  if (!isOpen) return;
  await nextTick();
  syncComposerTextareaHeight();
  composerTextareaRef.value?.focus({ preventScroll: true });
});

onMounted(() => {
  document.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown);
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onPointerDown);
  window.removeEventListener("keydown", onKeyDown);
});
</script>

<template>
  <Transition name="md3e-popover">
    <div v-if="open && isLocalAssistant" class="reader-composer-popover" role="region" aria-label="继续当前对话">
      <div class="md3e-seg-stack">
        <div
          v-if="isCurrentStandby"
          class="md3e-seg-pending md3e-seg-first"
          style="padding: 10px 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px"
        >
          <span style="display: inline-flex; align-items: center; gap: 6px; color: var(--m3-primary); font-weight: 600">
            <AppIcon name="sparkles" :size="14" />
            <span>当前会话正在原地待命接收中</span>
          </span>
          <button type="button" class="reader-text-trigger" @click="emit('openAutoCollab')">管理待命</button>
        </div>

        <div
          v-if="tailPendingItems.length > 0"
          class="md3e-seg-pending"
          :class="isCurrentStandby ? 'md3e-seg-mid' : 'md3e-seg-first'"
          style="padding: 10px 18px; display: flex; align-items: center; justify-content: space-between; gap: 10px; font-size: 12.5px; flex-wrap: wrap"
        >
          <span style="color: var(--m3-on-surface-variant)">
            <strong style="color: var(--m3-on-surface)">当前会话任务 ({{ tailPendingItems.length }})</strong>
            <template v-if="hiddenTailPendingCount > 0">，还有 {{ hiddenTailPendingCount }} 条未展开</template>
          </span>
          <button type="button" class="reader-text-trigger" @click="emit('close'); emit('openGlobalQueue')">
            查看全局 ({{ sources.activeCollabCount.value }})
          </button>
        </div>

        <PendingMailCard
          v-for="item in visibleTailPendingItems"
          :key="item.id"
          :item="item"
          scope="current"
          :running="isTailItemRunning(item)"
          :can-run-now="canCliRunNow"
          :busy="composerBusy"
          :hint-text="tailHintFor(item)"
          :source-uri="sourceUri"
          card-class="md3e-seg-pending md3e-seg-mid"
          @preview="emit('preview', '待发送任务全文', `${item.originLabel || '手动追加'} → ${title}`, item.content, item.references ?? [])"
          @preview-ref="(refItem) => emit('preview', '参考对话内容预览', '以下内容附带 MCP 索引供目标助手按需读取', '', [refItem])"
          @run="emit('runTail', item)"
          @retry-review="emit('runTail', item, true)"
          @resolve-review="(action) => emit('resolveReview', item, action)"
          @cancel="emit('cancelTail', item)"
          @copy="emit('copyTail', item)"
          @copy-pull="emit('copyPull', item)"
        />

        <div
          class="md3e-seg-composer"
          :class="isCurrentStandby || tailPendingItems.length > 0 ? 'md3e-seg-last' : 'md3e-seg-single'"
          style="padding: 18px 20px; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px"
        >
          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <div style="display: inline-flex; align-items: center; gap: 8px">
              <PluginIcon :plugin-id="sourceId" :size="17" />
              <strong style="font-size: 14.5px">
                {{ canCliRunNow ? "接着当前对话继续" : `给 ${pluginTitle} 窗口留言` }}
              </strong>
            </div>

            <div style="display: inline-flex; align-items: center; gap: 6px">
              <div v-if="canCliRunNow" ref="overflowAnchorRef" class="md3e-menu-anchor">
                <button
                  type="button"
                  class="reader-text-trigger"
                  :disabled="composerBusy"
                  :aria-expanded="overflowOpen"
                  aria-haspopup="menu"
                  @click.stop="overflowOpen = !overflowOpen"
                >
                  <span>附加选项</span>
                  <AppIcon name="chevron-down" :size="14" />
                </button>
                <Transition name="md3e-menu">
                  <div
                    v-if="overflowOpen"
                    class="md3e-menu-surface is-vue-transition"
                    style="right: 0; top: calc(100% + 6px); min-width: 176px; transform-origin: top right"
                    role="menu"
                  >
                    <button type="button" class="md3e-menu-item" role="menuitem" @click="runOverflowAction('refs')">
                      <AppIcon name="plus" :size="16" />
                      <span>引用历史对话</span>
                    </button>
                    <button type="button" class="md3e-menu-item" role="menuitem" @click="runOverflowAction('standby')">
                      <AppIcon name="sparkles" :size="16" />
                      <span>{{ isCurrentStandby ? "管理自动待命" : "自动协作待命" }}</span>
                    </button>
                    <button type="button" class="md3e-menu-item" role="menuitem" @click="runOverflowAction('preview')">
                      <AppIcon name="eye" :size="16" />
                      <span>查看完整预览</span>
                    </button>
                  </div>
                </Transition>
              </div>
              <button type="button" class="md3e-icon-trigger" aria-label="收起续聊面板" @click="emit('close')">
                <AppIcon name="close" :size="17" />
              </button>
            </div>
          </div>

          <div v-if="!clientConnected" class="md3e-alert md3e-alert--error">
            <span>当前对话所属助手尚未连接自动接收</span>
            <button type="button" class="reader-text-trigger is-primary" style="flex-shrink: 0" :disabled="composerBusy" @click="emit('connectClient')">一键连接</button>
          </div>
          <div v-else-if="composerError" class="md3e-alert md3e-alert--error">{{ composerError }}</div>
          <div v-else-if="composerNotice" class="md3e-alert md3e-alert--info">{{ composerNotice }}</div>
          <div v-else-if="!canCliRunNow" class="md3e-alert md3e-alert--info" style="font-size: 12.5px">
            {{ cannotWakeHint }}
          </div>

          <div v-if="composerRefs.length > 0" class="pending-ref-row">
            <span v-for="refItem in composerRefs" :key="`${refItem.source}:${refItem.conversationId}`" class="ref-pill-link">
              <button type="button" class="ref-pill-trigger" @click="emit('preview', '参考对话内容预览', '以下内容将附带进后续消息中，供目标助手按需读取完整轮次', '', [refItem])">
                <PluginIcon :plugin-id="refItem.source" :size="13" />
                <span>{{ refItem.title }} 第 {{ refItem.turns.join(",") }} 轮</span>
              </button>
              <button type="button" class="md3e-icon-trigger" style="width: 22px; height: 22px" aria-label="移除参考" @click="emit('removeRef', refItem)">
                <AppIcon name="close" :size="13" />
              </button>
            </span>
          </div>

          <textarea
            ref="composerTextareaRef"
            :value="composerInput"
            rows="3"
            class="md3e-textarea"
            style="min-height: 80px; resize: none; overflow-y: hidden"
            :placeholder="canCliRunNow ? '输入希望当前助手继续执行的指令，或通过右上「附加选项」引用对话...' : '输入要带给原窗口的上下文或任务指令...'"
            @input="emit('update:composerInput', ($event.target as HTMLTextAreaElement).value)"
            @keydown.ctrl.enter.prevent="submitCurrent"
          />

          <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
              <button
                type="button"
                class="md3e-btn md3e-btn--filled md3e-btn--sm"
                :disabled="composerBusy || (!composerInput.trim() && composerRefs.length === 0)"
                @click="submitCurrent"
              >
                {{ submitLabel }}
              </button>

              <template v-if="canSelectModel">
                <span class="reader-meta-divider" />
                <ModelConfigPicker
                  ref="modelPickerRef"
                  :source-id="sourceId"
                  :model-id="modelId"
                  :planner="planner"
                  :effort="effort"
                  :service-tier="serviceTier"
                  :disabled="composerBusy"
                  @update:model-id="emit('update:modelId', $event)"
                  @update:planner="emit('update:planner', $event)"
                  @update:effort="emit('update:effort', $event)"
                  @update:service-tier="emit('update:serviceTier', $event)"
                />
              </template>
            </div>

            <div v-if="!canCliRunNow" style="display: inline-flex; align-items: center; gap: 10px">
              <button type="button" class="reader-text-trigger" :disabled="composerBusy" @click="emit('openRefPicker')">
                <AppIcon name="plus" :size="15" />
                <span>引用历史对话</span>
              </button>
              <button
                type="button"
                class="reader-text-trigger"
                :disabled="composerBusy"
                @click="emit('preview', '发送内容与参考源预览', '以下内容将发送给当前对话，其中参考对话附带 MCP 索引供按需读取完整正文', composerInput, composerRefs)"
              >
                <AppIcon name="eye" :size="15" />
                <span>查看完整预览</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>
