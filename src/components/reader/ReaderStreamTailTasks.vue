<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isMailNeedsReview } from "../../../shared/mail-status";
import type { ContextMail, MailReference } from "../../../shared/types";
import type { ResolvedExternalOpenAction } from "../../lib/external-open";
import { formatDateTime } from "../../lib/format";
import { resolveModelDisplayBadges, useModelCatalog } from "../../composables/useModelCatalog";
import { UiAvatar, UiBadge, UiButton, UiCard, UiChip, UiIcon, UiSpinner } from "../ui";

const props = defineProps<{
  items: ContextMail[];
  totalTurns: number;
  latestUserText?: string;
  canCliRunNow: boolean;
  conversationBusy?: boolean;
  busy: boolean;
  externalOpenAction: ResolvedExternalOpenAction | null;
  isTailItemRunning: (item: ContextMail) => boolean;
  tailHintFor: (item: ContextMail) => string;
  probeSummaries?: Record<string, string>;
  probingIds?: ReadonlySet<string>;
}>();

const emit = defineEmits<{
  run: [item: ContextMail, retryReview: boolean];
  resetHops: [item: ContextMail];
  probePeer: [item: ContextMail];
  resolveReview: [item: ContextMail, action: "done" | "cancel"];
  cancel: [item: ContextMail];
  requestStop: [item: ContextMail];
  copy: [item: ContextMail];
  copyPull: [item: ContextMail];
  preview: [item: ContextMail];
  previewRef: [refItem: MailReference];
  openExternal: [];
}>();

const { showRawParams, entryFor } = useModelCatalog();
const confirmingId = ref("");

function tailBadgesFor(item: ContextMail) {
  return resolveModelDisplayBadges({
    rawModel: item.targetModel,
    rawEffort: item.targetEffort,
    sourceId: item.targetSource,
    catalog: item.targetSource ? entryFor(item.targetSource).catalog : null,
    showRaw: showRawParams.value,
  });
}

const streamItems = computed(() =>
  props.items.filter((item) => item.collabKind !== "standby"),
);
const hasActiveSiblingRun = computed(
  () => Boolean(props.conversationBusy) || streamItems.value.some((item) => props.isTailItemRunning(item)),
);

function isRunningPromptAlreadyInStream(item: ContextMail): boolean {
  if (!props.isTailItemRunning(item)) return false;
  const content = item.content.replace(/\r\n/g, "\n").trim();
  const latest = (props.latestUserText || "").replace(/\r\n/g, "\n").trim();
  if (!content || !latest) return false;
  return latest.includes(content);
}

const displayItems = computed(() => {
  let pendingTurnOffset = 0;
  return streamItems.value.map((item) => {
    const echoed = isRunningPromptAlreadyInStream(item);
    if (!echoed) pendingTurnOffset += 1;
    return { item, echoed, turnNumber: props.totalTurns + pendingTurnOffset };
  });
});

watch(
  () => streamItems.value.map((item) => `${item.id}:${item.status}`).join("|"),
  () => {
    confirmingId.value = "";
  },
);

function isErrorItem(item: ContextMail): boolean {
  return (
    !props.isTailItemRunning(item) &&
    (isMailNeedsReview(item) || (item.status === "queued" && Boolean(item.lastError)))
  );
}

function stateLabelFor(item: ContextMail): string {
  if (props.isTailItemRunning(item)) return "已发出";
  if (item.status === "paused_hop_limit") return "待确认继续";
  if (isErrorItem(item)) return "未完成";
  return props.canCliRunNow ? "排队中" : "已存留言";
}

function errorReasonFor(item: ContextMail): string {
  return item.interruptedReason || item.lastError || props.tailHintFor(item);
}

function handleDanger(item: ContextMail) {
  if (confirmingId.value !== item.id) {
    confirmingId.value = item.id;
    return;
  }
  confirmingId.value = "";
  if (isMailNeedsReview(item)) {
    emit("resolveReview", item, "cancel");
  } else {
    emit("cancel", item);
  }
}
</script>

<template>
  <div v-if="displayItems.length > 0" class="reader-inline-tail-stack">
    <template v-for="{ item, echoed, turnNumber } in displayItems" :key="item.id">
      <UiCard v-if="!echoed" as="article" shape="lg" class="chat-turn-card chat-turn-card--user reader-tail-user-turn">
        <header class="chat-turn-head">
          <div class="chat-turn-role">
            <span class="chat-role-avatar chat-role-avatar--user">你</span>
            <span class="md3e-tabular">第 {{ turnNumber }} 轮</span>
            <span v-if="formatDateTime(item.createdAt)" class="msg-time md3e-tabular">
              {{ formatDateTime(item.createdAt) }}
            </span>
          </div>
          <div class="chat-turn-meta">
            <span class="reader-tail-turn-state">{{ stateLabelFor(item) }}</span>
          </div>
        </header>

        <div v-if="item.references && item.references.length > 0" class="ui-chip-row">
          <UiChip
            v-for="refItem in item.references"
            :key="`${refItem.source}:${refItem.conversationId}:${refItem.turns.join(',')}`"
            variant="ref"
            @click="emit('previewRef', refItem)"
          >
            <UiAvatar kind="plugin" :plugin-id="refItem.source" :size="14" />
            <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
          </UiChip>
        </div>

        <div class="user-text-body reader-tail-user-body">{{ item.content }}</div>
      </UiCard>

      <UiCard
        v-if="isTailItemRunning(item)"
        as="article"
        shape="lg"
        class="reader-inline-thinking-card"
        role="status"
      >
        <header class="chat-turn-head">
          <div class="chat-turn-role">
            <span class="chat-role-avatar chat-role-avatar--model">AI</span>
            <span class="reader-inline-thinking-title md3e-tabular">
              <UiSpinner inline />
              <span>
                后台正在执行<template v-if="(item.targetProgress?.toolCallCount ?? 0) > 0">（已运行 {{ item.targetProgress!.toolCallCount }} 步）</template>…
              </span>
            </span>
          </div>
          <div class="chat-turn-meta">
            <UiBadge v-if="tailBadgesFor(item).modelLabel" tone="neutral" shape="soft" tabular>
              {{ tailBadgesFor(item).modelLabel }}
            </UiBadge>
            <UiBadge v-if="tailBadgesFor(item).effortLabel" tone="neutral" shape="soft" tabular>
              {{ tailBadgesFor(item).effortLabel }}
            </UiBadge>
          </div>
        </header>
        <div class="reader-inline-thinking-foot">
          <p class="reader-inline-thinking-sub">
            {{ probeSummaries?.[item.id] || "后台正在处理，生成完成后将自动写入当前对话正文" }}
          </p>
          <div class="reader-inline-thinking-actions">
            <UiButton variant="ghost" @click="emit('preview', item)">
              查看指令
            </UiButton>
            <UiButton
              variant="ghost"
              :disabled="busy || Boolean(probingIds?.has(item.id))"
              @click="emit('probePeer', item)"
            >
              {{ probingIds?.has(item.id) ? "探测中…" : "探测对方状态" }}
            </UiButton>
            <UiButton
              v-if="item.canAbort !== false"
              variant="ghost"
              tone="danger"
              data-reader-inline-stop="true"
              :disabled="busy"
              @click="emit('requestStop', item)"
            >
              停止运行
            </UiButton>
          </div>
        </div>
      </UiCard>

      <article
        v-else-if="isErrorItem(item)"
        class="reader-inline-error-card"
        role="alert"
      >
        <div class="reader-inline-error-head">
          <UiIcon name="alert" :size="18" class="reader-inline-error-icon" />
          <strong>{{ isMailNeedsReview(item) ? "后台续跑中断，请核对后处理" : "发送未完成" }}</strong>
        </div>

        <div class="reader-inline-error-detail">{{ errorReasonFor(item) }}</div>

        <div class="reader-inline-actions">
          <UiButton
            v-if="canCliRunNow"
            variant="filled"
            size="sm"
            :disabled="busy"
            @click="emit('run', item, isMailNeedsReview(item))"
          >
            <UiIcon name="refresh" :size="15" />
            <span>重试</span>
          </UiButton>

          <UiButton
            v-if="externalOpenAction"
            :variant="canCliRunNow ? 'ghost' : 'tonal'"
            :tone="canCliRunNow ? 'primary' : 'neutral'"
            size="sm"
            @click="emit('openExternal')"
          >
            <UiIcon name="external-link" :size="15" />
            <span>{{ externalOpenAction.label }}</span>
          </UiButton>

          <UiButton variant="ghost" @click="emit('copy', item)">
            <UiIcon name="copy" :size="14" />
            <span>复制正文</span>
          </UiButton>

          <UiButton
            v-if="isMailNeedsReview(item)"
            variant="ghost"
            :disabled="busy"
            @click="emit('resolveReview', item, 'done')"
          >
            标记已处理
          </UiButton>

          <UiButton
            variant="ghost"
            tone="danger"
            :disabled="busy"
            @click="handleDanger(item)"
          >
            {{ confirmingId === item.id ? "确认放弃？" : "放弃" }}
          </UiButton>
          <UiButton
            v-if="confirmingId === item.id"
            variant="ghost"
            @click="confirmingId = ''"
          >
            取消
          </UiButton>
        </div>
      </article>

      <article
        v-else
        class="reader-inline-note-card"
        role="status"
      >
        <div class="reader-inline-note-head">
          <UiIcon :name="canCliRunNow ? 'clock' : 'chat'" :size="16" class="reader-inline-note-icon" />
          <span>
            {{
              probeSummaries?.[item.id] ||
                (item.status === "paused_hop_limit"
                  ? tailHintFor(item)
                  : canCliRunNow
                    ? tailHintFor(item)
                    : "已存入窗口留言，切回原窗口发任意消息即可自动带入")
            }}
          </span>
        </div>

        <div class="reader-inline-actions">
          <template v-if="item.status === 'paused_hop_limit'">
            <UiButton
              variant="filled"
              size="sm"
              :disabled="busy"
              @click="emit('resetHops', item)"
            >
              <span>{{ canCliRunNow && !hasActiveSiblingRun ? "重置本轮并立即运行" : "重置本轮继续等待" }}</span>
            </UiButton>
          </template>

          <template v-else-if="!canCliRunNow">
            <UiButton
              v-if="externalOpenAction"
              variant="tonal"
              size="sm"
              @click="emit('openExternal')"
            >
              <UiIcon name="external-link" :size="15" />
              <span>{{ externalOpenAction.label }}</span>
            </UiButton>
            <UiButton
              variant="ghost"
              tone="primary"
              @click="emit('copyPull', item)"
            >
              <UiIcon name="copy" :size="14" />
              <span>复制拉取指令</span>
            </UiButton>
          </template>

          <template v-else>
            <UiButton
              v-if="!hasActiveSiblingRun && item.waitReasonCode !== 'target_running' && item.waitReasonCode !== 'target_busy'"
              variant="tonal"
              size="sm"
              :disabled="busy"
              @click="emit('run', item, false)"
            >
              <span>立即运行</span>
            </UiButton>
            <UiButton variant="ghost" @click="emit('copy', item)">
              <UiIcon name="copy" :size="14" />
              <span>复制正文</span>
            </UiButton>
          </template>

          <UiButton
            variant="ghost"
            :disabled="busy || Boolean(probingIds?.has(item.id))"
            @click="emit('probePeer', item)"
          >
            <span>{{ probingIds?.has(item.id) ? "探测中…" : "探测对方状态" }}</span>
          </UiButton>

          <UiButton
            variant="ghost"
            tone="danger"
            :disabled="busy"
            @click="handleDanger(item)"
          >
            {{ confirmingId === item.id ? "确认撤销？" : "撤销" }}
          </UiButton>
          <UiButton
            v-if="confirmingId === item.id"
            variant="ghost"
            @click="confirmingId = ''"
          >
            取消
          </UiButton>
        </div>
      </article>
    </template>
  </div>
</template>
