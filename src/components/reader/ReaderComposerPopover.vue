<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import type { ContextMail, MailReference, SendModePreference } from "../../../shared/types";
import type { ResolvedExternalOpenAction } from "../../lib/external-open";
import { nativeHandoffLabel } from "../../lib/mail-display";
import { useSourcesStore } from "../../stores/sources";
import ModelConfigPicker from "../collab/ModelConfigPicker.vue";
import ReaderExcerptChip from "../ReaderExcerptChip.vue";
import { withExcerpts, type ReaderExcerpt } from "../../composables/useReaderSelection";
import PendingMailCard from "../PendingMailCard.vue";
import { UiAlert, UiAvatar, UiButton, UiChip, UiIcon, UiIconButton, UiSegmented, UiTextarea } from "../ui";

interface SendOptionItem {
  mode: SendModePreference;
  label: string;
  note: string;
  disabled: boolean;
}

const props = defineProps<{
  open: boolean;
  sourceId: string;
  conversationId?: string;
  title: string;
  sourceUri?: string;
  clientChannel?: "desktop" | "cli";
  isLocalAssistant: boolean;
  canCreateAny?: boolean;
  externalOpenAction?: ResolvedExternalOpenAction | null;
  isCurrentStandby: boolean;
  hasQueuedStandby?: boolean;
  clientConnected: boolean;
  supportsDirectWake: boolean;
  canCliRunNow: boolean;
  canSelectModel: boolean;
  modelId: string;
  planner: string;
  effort: string;
  serviceTier: string;
  composerInput: string;
  composerExcerpts?: ReaderExcerpt[];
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
  probeSummaries?: Record<string, string>;
  probingIds?: ReadonlySet<string>;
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
  stopStandby: [];
  openRefPicker: [];
  openCreateFromRef: [];
  openExternal: [];
  removeRef: [refItem: MailReference];
  removeExcerpt: [index: number];
  connectClient: [];
  openGlobalQueue: [];
  preview: [title: string, subtitle: string, instructionText: string, references: MailReference[]];
  runTail: [item: ContextMail, retryReview?: boolean];
  resetHops: [item: ContextMail];
  probePeer: [item: ContextMail];
  resolveReview: [item: ContextMail, action: "done" | "cancel"];
  cancelTail: [item: ContextMail];
  requestStopItem: [item: ContextMail];
  copyTail: [item: ContextMail];
  copyPull: [item: ContextMail];
}>();

const sources = useSourcesStore();
const modeTab = ref<"direct" | "collab">("direct");
const composerTextareaRef = ref<InstanceType<typeof UiTextarea> | null>(null);
const modelPickerRef = ref<InstanceType<typeof ModelConfigPicker> | null>(null);

const pluginTitle = computed(() => sources.getPlugin(props.sourceId)?.title || "当前助手");
const leaveNoteHint = computed(
  () =>
    sources.getCannotWakeHint(props.sourceId, props.clientChannel) ||
    `该会话运行于 ${pluginTitle.value} 窗口内，存入留言后切回原窗口发任意消息即可自动带入`,
);
const nonStandbyTailItems = computed(() =>
  props.tailPendingItems.filter((item) => item.collabKind !== "standby"),
);
const nonStandbyVisibleTailItems = computed(() =>
  props.visibleTailPendingItems.filter((item) => item.collabKind !== "standby"),
);
const hasStandbyState = computed(
  () =>
    props.isCurrentStandby ||
    Boolean(props.hasQueuedStandby) ||
    props.tailPendingItems.some((item) => item.collabKind === "standby"),
);
const runningTailItem = computed(
  () => nonStandbyTailItems.value.find((item) => props.isTailItemRunning(item)) ?? null,
);
const content = computed(() => withExcerpts(props.composerInput, props.composerExcerpts));
const submitLabel = computed(() => {
  if (!props.canCliRunNow) return "存入留言";
  if (runningTailItem.value) return "加入等待队列";
  return props.activeSendOption.label;
});
const isInputVisible = computed(() => !props.supportsDirectWake || modeTab.value === "direct");

// 仅统计当前会话真实的活跃协作任务与有效待命状态，绝不把直接对话的草稿参考算入角标，也不重复统计待命种子
const collabActiveCount = computed(
  () => nonStandbyTailItems.value.length + (hasStandbyState.value ? 1 : 0),
);
const hasActiveCollabTasks = computed(() => nonStandbyTailItems.value.length > 0);

// 信箱按入队时间倒序返回；先确定本会话最近一次投递，再判断它是否交接，不能跳过更新的任务。
const lastHandoff = computed(() => {
  if (!props.conversationId) return "";
  const latest = sources.state.mailboxView?.items.find(item =>
    item.targetSource === props.sourceId && item.targetConversationId === props.conversationId && item.collabKind !== "standby",
  );
  return nativeHandoffLabel(latest, sources.state.plugins);
});

const standbyModeState = computed<"standby" | "claiming" | "single_task" | "idle">(() => {
  if (props.isCurrentStandby) return "standby";
  if (props.hasQueuedStandby || props.tailPendingItems.some((i) => i.collabKind === "standby")) {
    return "claiming";
  }
  if (runningTailItem.value || hasActiveCollabTasks.value) return "single_task";
  return "idle";
});

function syncComposerTextareaHeight() {
  const el = composerTextareaRef.value?.textareaEl;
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
    if (isInputVisible.value) void nextTick(syncComposerTextareaHeight);
  },
);

watch(
  () => [props.sourceId, props.title, props.supportsDirectWake],
  () => {
    modeTab.value = "direct";
  },
);

watch(modeTab, async (nextTab) => {
  if (!props.supportsDirectWake || nextTab !== "direct" || !props.open) return;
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
            <UiSegmented v-if="supportsDirectWake" size="sm" label="对话模式切换">
              <UiButton
                variant="segment"
                size="sm"
                role="tab"
                :aria-selected="modeTab === 'direct'"
                :active="modeTab === 'direct'"
                @click="modeTab = 'direct'"
              >
                <UiAvatar kind="plugin" :plugin-id="sourceId" :size="14" />
                <span>直接对话</span>
              </UiButton>
              <UiButton
                variant="segment"
                size="sm"
                role="tab"
                :aria-selected="modeTab === 'collab'"
                class="md3e-tabular"
                :active="modeTab === 'collab'"
                @click="modeTab = 'collab'"
              >
                <UiIcon name="sparkles" :size="14" />
                <span>跨助手协作{{ collabActiveCount > 0 ? ` (${collabActiveCount})` : "" }}</span>
              </UiButton>
            </UiSegmented>
            <div v-else class="reader-composer-single-title">
              <UiAvatar kind="plugin" :plugin-id="sourceId" :size="16" />
              <strong>{{ pluginTitle }} 窗口留言与跨助手协作</strong>
            </div>
          </div>

          <div class="reader-composer-top-right">
            <UiButton
              v-if="isInputVisible && (content || composerRefs.length > 0)"
              variant="ghost"
              @click="
                emit(
                  'preview',
                  '发送内容与参考源预览',
                  composerRefs.length ? '附带的参考对话可按需读取完整轮次' : '',
                  content,
                  composerRefs,
                )
              "
            >
              <UiIcon name="eye" :size="15" />
              <span>预览全文</span>
            </UiButton>
            <UiButton
              v-if="!supportsDirectWake"
              variant="ghost"
              class="md3e-tabular"
              @click="emit('openGlobalQueue')"
            >
              <UiIcon name="tasks" :size="15" />
              <span>全局队列 ({{ sources.activeCollabCount.value }})</span>
            </UiButton>
            <UiIconButton aria-label="收起续聊面板" @click="emit('close')">
              <UiIcon name="close" :size="17" />
            </UiIconButton>
          </div>
        </div>

        <Transition name="md3e-tab-panel" mode="out-in">
          <div v-if="isInputVisible" key="direct" class="reader-composer-panel">
            <UiAlert v-if="composerError" tone="error">{{ composerError }}</UiAlert>
            <UiAlert v-else-if="composerNotice" tone="info">{{ composerNotice }}</UiAlert>
            <UiAlert v-if="runningTailItem" tone="warning">
              <span>当前对话正由后台命令行进程执行中，新发送的内容将在本轮结束后按序发送</span>
              <template #action>
                <div class="reader-collab-inline-actions">
                  <UiButton
                    v-if="supportsDirectWake"
                    variant="ghost"
                    tone="primary"
                    @click="modeTab = 'collab'"
                  >
                    查看任务
                  </UiButton>
                  <UiButton
                    v-if="runningTailItem.canAbort !== false"
                    variant="ghost"
                    tone="danger"
                    :disabled="composerBusy"
                    @click="emit('requestStopItem', runningTailItem)"
                  >
                    停止当前任务
                  </UiButton>
                </div>
              </template>
            </UiAlert>
            <UiAlert v-else-if="!canCliRunNow && !clientConnected" tone="info">
              <span>当前助手尚未开启自动带入连接，连接后切回原窗口发话即可自动接收留言</span>
              <template #action>
                <UiButton
                  variant="ghost"
                  tone="primary"
                  style="flex-shrink: 0"
                  :disabled="composerBusy"
                  @click="emit('connectClient')"
                >
                  一键连接
                </UiButton>
              </template>
            </UiAlert>
            <div v-else-if="!canCliRunNow" class="reader-composer-leave-hint">
              <UiIcon name="info" :size="15" />
              <span>{{ leaveNoteHint }}</span>
            </div>

            <div v-if="composerExcerpts?.length || composerRefs.length" class="ui-chip-row reader-draft-references">
              <ReaderExcerptChip
                v-for="(excerpt, i) in composerExcerpts" :key="i" :excerpt="excerpt" :disabled="composerBusy"
                @preview="emit('preview', '引用选段', '', excerpt.text, [])" @remove="emit('removeExcerpt', i)"
              />
              <UiChip
                v-for="refItem in composerRefs"
                :key="`${refItem.source}:${refItem.conversationId}`"
                variant="ref"
                removable
                remove-label="移除参考"
                :disabled="composerBusy"
                @click="
                  emit(
                    'preview',
                    '参考对话内容预览',
                    '以下内容将附带进后续消息中，供目标助手按需读取完整轮次',
                    '',
                    [refItem],
                  )
                "
                @remove="emit('removeRef', refItem)"
              >
                <UiAvatar kind="plugin" :plugin-id="refItem.source" :size="14" />
                <span>{{ refItem.title }} 第 {{ refItem.turns.join(",") }} 轮</span>
              </UiChip>
            </div>

            <UiTextarea
              ref="composerTextareaRef"
              :model-value="composerInput"
              rows="3"
              style="min-height: 80px; resize: none; overflow-y: hidden"
              :placeholder="
                runningTailItem
                  ? '输入下一轮要排队追加的问题或补充上下文，按 Ctrl + Enter 加入队列…'
                  : canCliRunNow
                    ? '直接输入问题或后续指令，按 Ctrl + Enter 发送…'
                    : `输入要留给 ${pluginTitle} 原窗口的补充上下文或下一步指令…`
              "
              @update:model-value="emit('update:composerInput', $event)"
              @keydown.ctrl.enter.prevent="submitCurrent"
            />

            <div class="reader-composer-bottom">
              <div class="reader-composer-bottom-left">
                <UiButton
                  variant="filled"
                  size="sm"
                  :disabled="composerBusy || (!content && composerRefs.length === 0)"
                  @click="submitCurrent"
                >
                  <span>{{ submitLabel }}</span>
                </UiButton>

                <template v-if="supportsDirectWake && canSelectModel">
                  <span class="reader-meta-divider" />
                  <ModelConfigPicker
                    ref="modelPickerRef"
                    :source-id="sourceId"
                    :model-id="modelId"
                    :planner="planner"
                    :effort="effort"
                    :service-tier="serviceTier"
                    :disabled="composerBusy"
                    :allow-default-fallback="false"
                    @update:model-id="emit('update:modelId', $event)"
                    @update:planner="emit('update:planner', $event)"
                    @update:effort="emit('update:effort', $event)"
                    @update:service-tier="emit('update:serviceTier', $event)"
                  />
                </template>

                <template v-if="!supportsDirectWake">
                  <span class="reader-meta-divider" />
                  <UiButton
                    variant="ghost"
                    size="sm"
                    :disabled="composerBusy"
                    @click="emit('openRefPicker')"
                  >
                    <UiIcon name="plus" :size="15" />
                    <span>引用对话</span>
                  </UiButton>
                  <UiButton
                    variant="ghost"
                    size="sm"
                    :tone="hasStandbyState ? 'primary' : 'neutral'"
                    :disabled="composerBusy"
                    @click="emit('openAutoCollab')"
                  >
                    <UiIcon name="sparkles" :size="15" />
                    <span>{{ isCurrentStandby ? "管理待命 / 结对" : hasQueuedStandby ? "查看待命口令" : "待命 / 结对" }}</span>
                  </UiButton>
                </template>
              </div>

              <div
                v-if="supportsDirectWake || (!canCliRunNow && externalOpenAction)"
                class="reader-composer-bottom-right"
              >
                <UiButton
                  v-if="supportsDirectWake"
                  variant="ghost"
                  size="sm"
                  :disabled="composerBusy"
                  @click="emit('openRefPicker')"
                >
                  <UiIcon name="plus" :size="15" />
                  <span>引用对话</span>
                </UiButton>
                <UiButton
                  v-if="!canCliRunNow && externalOpenAction"
                  variant="ghost"
                  size="sm"
                  tone="primary"
                  @click="emit('openExternal')"
                >
                  <UiIcon name="external-link" :size="15" />
                  <span>{{ externalOpenAction.label }}</span>
                </UiButton>
              </div>
            </div>

            <div
              v-if="!supportsDirectWake && nonStandbyVisibleTailItems.length > 0"
              class="reader-collab-queue-block reader-composer-inline-queue"
            >
              <div class="reader-collab-queue-head">
                <strong class="md3e-tabular">
                  当前会话任务 ({{ nonStandbyTailItems.length }})
                  <template v-if="hiddenTailPendingCount > 0">，另有 {{ hiddenTailPendingCount }} 条未展开</template>
                </strong>
              </div>
              <div class="reader-collab-queue-items">
                <PendingMailCard
                  v-for="item in nonStandbyVisibleTailItems"
                  :key="item.id"
                  :item="item"
                  scope="current"
                  :running="isTailItemRunning(item)"
                  :can-run-now="canCliRunNow"
                  :busy="composerBusy"
                  :hint-text="tailHintFor(item)"
                  :source-uri="sourceUri"
                  :probe-summary="probeSummaries?.[item.id]"
                  :probing="Boolean(probingIds?.has(item.id))"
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
                  @reset-hops="emit('resetHops', item)"
                  @probe-peer="emit('probePeer', item)"
                  @retry-review="emit('runTail', item, true)"
                  @resolve-review="(action) => emit('resolveReview', item, action)"
                  @cancel="emit('cancelTail', item)"
                  @abort-running="emit('requestStopItem', item)"
                  @copy="emit('copyTail', item)"
                  @copy-pull="emit('copyPull', item)"
                />
              </div>
            </div>
          </div>

          <div v-else key="collab" class="reader-collab-panel">
            <!-- 1. 存在活跃会话任务时：任务卡片始终置顶为第一主视觉 -->
            <div v-if="hasActiveCollabTasks" class="reader-collab-queue-block">
              <div class="reader-collab-queue-head">
                <strong class="md3e-tabular">
                  当前会话任务 ({{ nonStandbyTailItems.length }})
                  <template v-if="hiddenTailPendingCount > 0">，另有 {{ hiddenTailPendingCount }} 条未展开</template>
                </strong>
                <UiButton
                  variant="ghost"
                  tone="primary"
                  class="md3e-tabular"
                  @click="emit('openGlobalQueue')"
                >
                  <UiIcon name="tasks" :size="15" />
                  <span>全局协作队列 ({{ sources.activeCollabCount.value }})</span>
                </UiButton>
              </div>

              <div class="reader-collab-queue-items">
                <PendingMailCard
                  v-for="item in nonStandbyVisibleTailItems"
                  :key="item.id"
                  :item="item"
                  scope="current"
                  :running="isTailItemRunning(item)"
                  :can-run-now="canCliRunNow"
                  :busy="composerBusy"
                  :hint-text="tailHintFor(item)"
                  :source-uri="sourceUri"
                  :probe-summary="probeSummaries?.[item.id]"
                  :probing="Boolean(probingIds?.has(item.id))"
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
                  @reset-hops="emit('resetHops', item)"
                  @probe-peer="emit('probePeer', item)"
                  @retry-review="emit('runTail', item, true)"
                  @resolve-review="(action) => emit('resolveReview', item, action)"
                  @cancel="emit('cancelTail', item)"
                  @abort-running="emit('requestStopItem', item)"
                  @copy="emit('copyTail', item)"
                  @copy-pull="emit('copyPull', item)"
                />
              </div>
            </div>

            <UiAlert v-if="!clientConnected" tone="info">
              <span>开启跨助手待命与自动接收需先连接当前助手</span>
              <template #action>
                <UiButton
                  variant="ghost"
                  tone="primary"
                  style="flex-shrink: 0"
                  :disabled="composerBusy"
                  @click="emit('connectClient')"
                >
                  一键连接
                </UiButton>
              </template>
            </UiAlert>

            <!-- 2. 四态实时感知的待命 / 结对紧凑状态条 -->
            <div
              data-collab-standby-strip="true"
              :class="[
                standbyModeState === 'idle' ? 'reader-collab-row' : 'reader-collab-standby-strip',
                { 'is-standby-active': standbyModeState === 'standby' },
              ]"
            >
              <template v-if="standbyModeState === 'standby'">
                <div class="reader-collab-strip-main">
                  <span class="reader-collab-status-dot is-success" aria-hidden="true" />
                  <strong class="reader-collab-strip-title">正在原地待命接收中</strong>
                  <span class="reader-collab-strip-note">外部助手发来的新任务将由当前会话自动认领执行</span>
                </div>
                <div class="reader-collab-row-actions">
                  <UiButton variant="ghost" tone="primary" :disabled="composerBusy" @click="emit('openAutoCollab')">
                    查看状态
                  </UiButton>
                  <UiButton variant="ghost" tone="danger" :disabled="composerBusy" @click="emit('stopStandby')">
                    结束待命
                  </UiButton>
                </div>
              </template>

              <template v-else-if="standbyModeState === 'claiming'">
                <div class="reader-collab-strip-main">
                  <span class="reader-collab-status-dot is-warning" aria-hidden="true" />
                  <strong class="reader-collab-strip-title">已下发自动待命口令</strong>
                  <span class="reader-collab-strip-note">等待目标窗口认领启动</span>
                </div>
                <div class="reader-collab-row-actions">
                  <UiButton variant="ghost" tone="primary" :disabled="composerBusy" @click="emit('openAutoCollab')">
                    查看口令
                  </UiButton>
                  <UiButton variant="ghost" tone="danger" :disabled="composerBusy" @click="emit('stopStandby')">
                    取消
                  </UiButton>
                </div>
              </template>

              <template v-else-if="standbyModeState === 'single_task'">
                <div class="reader-collab-strip-main">
                  <span class="reader-collab-status-dot is-primary" aria-hidden="true" />
                  <strong class="reader-collab-strip-title">单次跨助手任务执行中</strong>
                  <span class="reader-collab-strip-note">未开启常驻自动待命，本轮完成后恢复空闲</span>
                </div>
                <div class="reader-collab-row-actions">
                  <UiButton variant="ghost" tone="primary" :disabled="composerBusy" @click="emit('openAutoCollab')">
                    开启自动待命 / 结对
                  </UiButton>
                </div>
              </template>

              <template v-else>
                <div class="reader-collab-row-info">
                  <strong>自动协作待命与双对话结对</strong>
                  <span>让当前对话原地待命，或绑定另一本地助手对话自动往返协作</span>
                </div>
                <div class="reader-collab-row-actions">
                  <UiButton
                    variant="tonal"
                    size="sm"
                    :disabled="composerBusy"
                    @click="emit('openAutoCollab')"
                  >
                    <UiIcon name="sparkles" :size="15" />
                    <span>配置待命 / 结对</span>
                  </UiButton>
                </div>
              </template>
            </div>

            <!-- 3. 无活跃会话任务时的底部轻量队列栏 -->
            <div v-if="!hasActiveCollabTasks" class="reader-collab-empty-bar">
              <span v-if="lastHandoff">上次投递{{ lastHandoff }}</span>
              <span v-else>当前会话暂无排队或执行中的跨助手任务</span>
              <UiButton
                variant="ghost"
                tone="primary"
                class="md3e-tabular"
                @click="emit('openGlobalQueue')"
              >
                <UiIcon name="tasks" :size="15" />
                <span>全局协作队列 ({{ sources.activeCollabCount.value }})</span>
              </UiButton>
            </div>
          </div>
        </Transition>
      </div>
    </div>
  </Transition>
</template>
