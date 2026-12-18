<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ContextMail, MailReference, SendModePreference } from "../../../shared/types";
import type { ResolvedExternalOpenAction } from "../../lib/external-open";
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
  canCreateAny?: boolean;
  externalOpenAction?: ResolvedExternalOpenAction | null;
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
  openCreateFromRef: [];
  openExternal: [];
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
const modeTab = ref<"direct" | "collab">("direct");
const composerTextareaRef = ref<HTMLTextAreaElement | null>(null);
const modelPickerRef = ref<InstanceType<typeof ModelConfigPicker> | null>(null);

const pluginTitle = computed(() => sources.getPlugin(props.sourceId)?.title || "当前助手");
const leaveNoteHint = computed(
  () =>
    sources.getCannotWakeHint(props.sourceId, props.clientChannel) ||
    `该会话运行于 ${pluginTitle.value} 窗口内，存入留言后切回原窗口发任意消息即可自动带入`,
);
const submitLabel = computed(() =>
  props.canCliRunNow ? props.activeSendOption.label : "存入留言",
);
const collabActiveCount = computed(
  () =>
    (props.isCurrentStandby ? 1 : 0) +
    props.tailPendingItems.length +
    props.composerRefs.length,
);

function syncComposerTextareaHeight() {
  const el = composerTextareaRef.value;
  if (!el) return;
  el.style.height = "auto";
  const clamped = Math.min(176, Math.max(80, el.scrollHeight));
  el.style.height = `${clamped}px`;
  el.style.overflowY = el.scrollHeight > 176 ? "auto" : "hidden";
}

function submitCurrent() {
  emit("submit", props.canSelectModel ? modelPickerRef.value?.getLaunchParams() : undefined);
}

function switchToDirectAndFocus() {
  modeTab.value = "direct";
  void nextTick(() => {
    syncComposerTextareaHeight();
    composerTextareaRef.value?.focus({ preventScroll: true });
  });
}

defineExpose({
  switchToDirectAndFocus,
});

watch(
  () => props.composerInput,
  () => {
    if (modeTab.value === "direct") void nextTick(syncComposerTextareaHeight);
  },
);

watch(
  () => [props.sourceId, props.title],
  () => {
    modeTab.value = "direct";
  },
);

watch(modeTab, async (nextTab) => {
  if (nextTab !== "direct" || !props.open) return;
  await nextTick();
  syncComposerTextareaHeight();
  composerTextareaRef.value?.focus({ preventScroll: true });
});

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    modeTab.value = "direct";
    await nextTick();
    syncComposerTextareaHeight();
    composerTextareaRef.value?.focus({ preventScroll: true });
  },
);
</script>

<template>
  <Transition name="md3e-popover">
    <div v-if="open && isLocalAssistant" class="reader-composer-popover" role="region" aria-label="继续当前对话">
      <div class="md3e-seg-composer md3e-seg-single reader-composer-inner">
        <div class="reader-composer-top">
          <div class="reader-composer-top-left">
            <div class="md3e-connected-group" role="tablist" aria-label="对话模式切换">
              <button
                type="button"
                role="tab"
                :aria-selected="modeTab === 'direct'"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': modeTab === 'direct' }"
                @click="modeTab = 'direct'"
              >
                <PluginIcon :plugin-id="sourceId" :size="14" />
                <span>{{ canCliRunNow ? "直接对话" : "窗口留言" }}</span>
              </button>
              <button
                type="button"
                role="tab"
                :aria-selected="modeTab === 'collab'"
                class="md3e-connected-item md3e-connected-item--sm md3e-tabular"
                :class="{ 'is-active': modeTab === 'collab' }"
                @click="modeTab = 'collab'"
              >
                <AppIcon name="sparkles" :size="14" />
                <span>跨助手协作{{ collabActiveCount > 0 ? ` (${collabActiveCount})` : "" }}</span>
              </button>
            </div>
          </div>

          <div class="reader-composer-top-right">
            <button
              v-if="modeTab === 'direct' && (composerInput.trim() || composerRefs.length > 0)"
              type="button"
              class="reader-text-trigger"
              @click="
                emit(
                  'preview',
                  '发送内容与参考源预览',
                  '以下内容将发送给当前对话，其中参考对话附带 MCP 索引供按需读取完整正文',
                  composerInput,
                  composerRefs,
                )
              "
            >
              <AppIcon name="eye" :size="15" />
              <span>预览全文</span>
            </button>
            <button type="button" class="md3e-icon-trigger" aria-label="收起续聊面板" @click="emit('close')">
              <AppIcon name="close" :size="17" />
            </button>
          </div>
        </div>

        <Transition name="md3e-tab-panel" mode="out-in">
          <div v-if="modeTab === 'direct'" key="direct" class="reader-composer-panel">
            <div v-if="composerError" class="md3e-alert md3e-alert--error">{{ composerError }}</div>
            <div v-else-if="composerNotice" class="md3e-alert md3e-alert--info">{{ composerNotice }}</div>
            <div v-else-if="!canCliRunNow && !clientConnected" class="md3e-alert md3e-alert--info">
              <span>当前助手尚未开启自动带入连接，连接后切回原窗口发话即可自动接收留言</span>
              <button
                type="button"
                class="reader-text-trigger is-primary"
                style="flex-shrink: 0"
                :disabled="composerBusy"
                @click="emit('connectClient')"
              >
                一键连接
              </button>
            </div>
            <div v-else-if="!canCliRunNow" class="reader-composer-leave-hint">
              <AppIcon name="info" :size="15" />
              <span>{{ leaveNoteHint }}</span>
            </div>

            <div v-if="composerRefs.length > 0" class="pending-ref-row">
              <span
                v-for="refItem in composerRefs"
                :key="`${refItem.source}:${refItem.conversationId}`"
                class="ref-pill-link"
              >
                <button
                  type="button"
                  class="ref-pill-trigger"
                  @click="
                    emit(
                      'preview',
                      '参考对话内容预览',
                      '以下内容将附带进后续消息中，供目标助手按需读取完整轮次',
                      '',
                      [refItem],
                    )
                  "
                >
                  <PluginIcon :plugin-id="refItem.source" :size="13" />
                  <span>{{ refItem.title }} 第 {{ refItem.turns.join(",") }} 轮</span>
                </button>
                <button
                  type="button"
                  class="md3e-icon-trigger"
                  style="width: 22px; height: 22px"
                  aria-label="移除参考"
                  @click="emit('removeRef', refItem)"
                >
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
              :placeholder="
                canCliRunNow
                  ? '直接输入问题或后续指令，按 Ctrl + Enter 发送…'
                  : `输入要留给 ${pluginTitle} 原窗口的补充上下文或下一步指令…`
              "
              @input="emit('update:composerInput', ($event.target as HTMLTextAreaElement).value)"
              @keydown.ctrl.enter.prevent="submitCurrent"
            />

            <div class="reader-composer-bottom">
              <div class="reader-composer-bottom-left">
                <button
                  type="button"
                  class="md3e-btn md3e-btn--filled md3e-btn--sm"
                  :disabled="composerBusy || (!composerInput.trim() && composerRefs.length === 0)"
                  @click="submitCurrent"
                >
                  <span>{{ submitLabel }}</span>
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

              <div v-if="!canCliRunNow && externalOpenAction" class="reader-composer-bottom-right">
                <button type="button" class="reader-text-trigger is-primary" @click="emit('openExternal')">
                  <AppIcon name="external-link" :size="15" />
                  <span>{{ externalOpenAction.label }}</span>
                </button>
              </div>
            </div>
          </div>

          <div v-else key="collab" class="reader-collab-panel">
            <div v-if="!clientConnected" class="md3e-alert md3e-alert--info">
              <span>开启跨助手待命与自动接收需先连接当前助手</span>
              <button
                type="button"
                class="reader-text-trigger is-primary"
                style="flex-shrink: 0"
                :disabled="composerBusy"
                @click="emit('connectClient')"
              >
                一键连接
              </button>
            </div>

            <div class="reader-collab-card-list">
              <div class="reader-collab-row">
                <div class="reader-collab-row-info">
                  <strong>引用其他对话上下文</strong>
                  <span>挑选任意数据源轮次带入当前追问，或引用本文发起跨助手新会话</span>
                </div>
                <div class="reader-collab-row-actions">
                  <button
                    type="button"
                    class="md3e-btn md3e-btn--tonal md3e-btn--sm"
                    :disabled="composerBusy"
                    @click="emit('openRefPicker')"
                  >
                    <AppIcon name="plus" :size="15" />
                    <span>挑选参考对话</span>
                  </button>
                  <button
                    v-if="canCreateAny"
                    type="button"
                    class="reader-text-trigger is-primary"
                    :disabled="composerBusy"
                    @click="emit('close'); emit('openCreateFromRef')"
                  >
                    <span>引用本文新建对话</span>
                  </button>
                </div>
              </div>

              <div class="reader-collab-row">
                <div class="reader-collab-row-info">
                  <strong>{{ isCurrentStandby ? "当前会话正在原地待命接收中" : "自动协作待命与双对话结对" }}</strong>
                  <span>
                    {{
                      isCurrentStandby
                        ? "其他助手发来的任务将由当前会话自动认领处理"
                        : "让当前对话原地待命，或绑定另一本地助手对话自动往返协作"
                    }}
                  </span>
                </div>
                <div class="reader-collab-row-actions">
                  <button
                    type="button"
                    class="reader-text-trigger is-primary"
                    :disabled="composerBusy"
                    @click="emit('openAutoCollab')"
                  >
                    <AppIcon name="sparkles" :size="15" />
                    <span>{{ isCurrentStandby ? "管理待命与结对" : "配置待命 / 结对" }}</span>
                  </button>
                </div>
              </div>
            </div>

            <div class="reader-collab-queue-block">
              <div class="reader-collab-queue-head">
                <strong class="md3e-tabular">
                  当前会话任务 ({{ tailPendingItems.length }})
                  <template v-if="hiddenTailPendingCount > 0">，另有 {{ hiddenTailPendingCount }} 条未展开</template>
                </strong>
                <button
                  type="button"
                  class="reader-text-trigger is-primary md3e-tabular"
                  @click="emit('close'); emit('openGlobalQueue')"
                >
                  <AppIcon name="tasks" :size="15" />
                  <span>全局协作队列 ({{ sources.activeCollabCount.value }})</span>
                </button>
              </div>

              <div v-if="visibleTailPendingItems.length > 0" class="reader-collab-queue-items">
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
                  @preview="
                    emit(
                      'preview',
                      '待发送任务全文',
                      `${item.originLabel || '手动追加'} → ${title}`,
                      item.content,
                      item.references ?? [],
                    )
                  "
                  @preview-ref="
                    (refItem) =>
                      emit('preview', '参考对话内容预览', '以下内容附带 MCP 索引供目标助手按需读取', '', [refItem])
                  "
                  @run="emit('runTail', item)"
                  @retry-review="emit('runTail', item, true)"
                  @resolve-review="(action) => emit('resolveReview', item, action)"
                  @cancel="emit('cancelTail', item)"
                  @copy="emit('copyTail', item)"
                  @copy-pull="emit('copyPull', item)"
                />
              </div>
              <div v-else class="reader-collab-queue-empty">
                当前会话暂无排队或待处理的跨助手任务
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </div>
  </Transition>
</template>
