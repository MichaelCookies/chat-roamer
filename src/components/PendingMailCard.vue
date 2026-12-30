<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isMailNeedsReview } from "../../shared/mail-status";
import type { ContextMail, MailReference } from "../../shared/types";
import { launchExternalUri, resolveExternalOpenAction } from "../lib/external-open";
import {
  extractMailHeadline,
  extractMailRestExcerpt,
  formatClockTime,
  formatMailOriginLabel,
  nativeHandoffLabel,
  resolveMailTargetTitle,
} from "../lib/mail-display";
import { useSourcesStore } from "../stores/sources";
import { UiAlert, UiAvatar, UiButton, UiCard, UiChip, UiIcon, UiSpinner } from "./ui";

const props = withDefaults(
  defineProps<{
    item: ContextMail;
    scope: "global" | "current";
    running: boolean;
    canRunNow: boolean;
    busy: boolean;
    hintText: string;
    sourceUri?: string;
    cardClass?: string;
    grouped?: boolean;
    queueOrder?: number;
    blockedQueuedCount?: number;
    hideSingleRun?: boolean;
    probeSummary?: string;
    probing?: boolean;
  }>(),
  {
    sourceUri: "",
    cardClass: "",
    grouped: false,
    queueOrder: undefined,
    blockedQueuedCount: 0,
    hideSingleRun: false,
    probeSummary: "",
    probing: false,
  },
);

const emit = defineEmits<{
  preview: [];
  "preview-ref": [refItem: MailReference];
  run: [];
  "retry-review": [];
  "resolve-review": [action: "done" | "cancel"];
  "refill-create": [];
  cancel: [];
  "abort-running": [];
  "probe-peer": [];
  "reset-hops": [];
  copy: [];
  "copy-pull": [];
  jump: [];
}>();

const sources = useSourcesStore();
const confirmingDanger = ref(false);
const confirmingRetry = ref(false);

const needsReview = computed(() => isMailNeedsReview(props.item));
const isPausedHopLimit = computed(() => props.item.status === "paused_hop_limit");
const isQueued = computed(() => props.item.status === "queued" && !needsReview.value);
const isBlockedByReview = computed(
  () => isQueued.value && props.item.waitReasonCode === "blocked_by_review",
);
const isHistory = computed(
  () => props.item.status === "delivered" || props.item.status === "cancelled",
);

watch(
  () => [props.item.id, props.running, needsReview.value] as const,
  () => {
    confirmingDanger.value = false;
    confirmingRetry.value = false;
  },
);

const originLabel = computed(() =>
  formatMailOriginLabel(props.item, sources.state.plugins),
);
const createdClock = computed(() => formatClockTime(props.item.createdAt));
const resolvedTargetTitle = computed(() =>
  resolveMailTargetTitle(props.item, (sourceId) => sources.getBucket(sourceId).items),
);
const headline = computed(() => extractMailHeadline(props.item.content));
const cleanedBody = computed(() => extractMailRestExcerpt(props.item.content));
const showSeparateBody = computed(() => Boolean(cleanedBody.value));

const statusBadge = computed<{
  label: string;
  tone: "neutral" | "primary" | "error";
}>(() => {
  if (props.running) {
    const creating =
      props.item.executionPhase === "creating_session" ||
      (props.item.isNewConversation && !props.item.targetConversationId);
    if (creating) {
      return { label: "正在创建会话", tone: "primary" };
    }
    const steps = props.item.targetProgress?.toolCallCount ?? 0;
    const prefix = props.item.isNewConversation ? "首轮执行中" : "后台执行中";
    return {
      label: steps > 0 ? `${prefix}（${steps} 步）` : prefix,
      tone: "primary",
    };
  }
  if (needsReview.value) {
    if (props.item.isNewConversation) {
      return { label: "新建中断，需确认", tone: "error" };
    }
    if (props.item.timeoutKind === "hard_cap") {
      return { label: "已达时长上限，需确认", tone: "error" };
    }
    if (props.item.timeoutKind === "idle") {
      return { label: "长时间无进展，需确认", tone: "error" };
    }
    return { label: "已暂停，需确认", tone: "error" };
  }
  if (isPausedHopLimit.value) {
    return {
      label: `已达上限（${props.item.hopCount}/${props.item.maxHops} 轮）`,
      tone: "primary",
    };
  }
  if (isQueued.value) {
    return {
      label: isBlockedByReview.value ? "暂停等待" : "等待发送",
      tone: "neutral",
    };
  }
  if (props.item.status === "delivered") {
    return {
      label: nativeHandoffLabel(props.item, sources.state.plugins) || (
        props.item.executionPhase === "reviewed" ? "已核对"
        : props.item.executionPhase === "claimed" ? "已领取"
        : props.item.executionPhase === "runner_finished" ? "运行结束" : "已发送"),
      tone: "neutral",
    };
  }
  return {
    label: props.item.lastError?.includes("手动停止") ? "已停止" : "已撤销",
    tone: "neutral",
  };
});

const statusTextColor = computed(() => {
  if (statusBadge.value.tone === "error") return "var(--sys-error)";
  if (statusBadge.value.tone === "primary") return "var(--sys-primary)";
  return "var(--sys-on-surface-variant)";
});

const statusFontWeight = computed(() =>
  statusBadge.value.tone === "neutral" ? 500 : 600,
);

const metaLine = computed(() => {
  const parts: string[] = [];
  if (props.scope === "global" && !props.grouped) {
    parts.push(resolvedTargetTitle.value);
  }
  parts.push(originLabel.value);
  if (createdClock.value) parts.push(createdClock.value);
  if (props.running && props.item.targetClientChannel === "cli") {
    parts.push("漫游机后台进程执行中（原生客户端暂不可接管）");
  }
  if (
    isQueued.value &&
    props.item.waitReasonText &&
    props.item.waitReasonCode !== "ready" &&
    !(props.grouped && props.queueOrder && isBlockedByReview.value)
  ) {
    parts.push(props.item.waitReasonText);
  }
  return parts.join("  ");
});

const reviewNoticeText = computed(() => {
  if (!needsReview.value) return "";
  const base =
    props.hintText ||
    (props.item.timeoutKind === "hard_cap"
      ? "连续运行已达设定时长上限，已暂停等待。请先打开原对话确认是否已完成，避免重复执行。"
      : "长时间没有新进展，已暂停等待。请先打开原对话确认结果，避免重复执行。");
  if (props.blockedQueuedCount > 0 && !base.includes("暂未发出")) {
    return `${base} 下方还有 ${props.blockedQueuedCount} 条消息暂未发出。`;
  }
  return base;
});

const hintIsError = computed(
  () => needsReview.value || (isQueued.value && Boolean(props.item.lastError)),
);

const externalTargetAction = computed(() =>
  resolveExternalOpenAction(sources.getPlugin(props.item.targetSource), {
    id: props.item.targetConversationId,
    sourceUri: props.sourceUri || undefined,
    clientChannel: props.item.targetClientChannel,
  }),
);

function handleOpenExternal() {
  const ext = externalTargetAction.value;
  if (ext) void launchExternalUri(ext.url);
}

function handleDangerClick() {
  confirmingRetry.value = false;
  if (!confirmingDanger.value) {
    confirmingDanger.value = true;
    return;
  }
  confirmingDanger.value = false;
  if (needsReview.value) emit("resolve-review", "cancel");
  else emit("cancel");
}

function handleRetryClick() {
  confirmingDanger.value = false;
  if (!confirmingRetry.value) {
    confirmingRetry.value = true;
    return;
  }
  confirmingRetry.value = false;
  emit("retry-review");
}
</script>

<template>
  <UiCard
    as="article"
    :elevation="grouped ? 'none' : 'low'"
    shape="lg"
    :class="['pending-mail-card', { 'is-grouped': grouped, 'is-review': needsReview }, cardClass]"
  >
    <!-- 顶栏：任务内容主标题 + 来源时间副标题 | 右侧独立状态标签 -->
    <div style="display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; min-width: 0">
      <div style="display: grid; gap: 3px; min-width: 0; flex: 1 1 0">
        <div style="display: flex; align-items: center; gap: 7px; min-width: 0">
          <UiAvatar
            v-if="scope === 'global' && !grouped"
            kind="plugin"
            :plugin-id="item.targetSource"
            :size="15"
            style="flex-shrink: 0"
          />
          <strong
            style="
              min-width: 0;
              font-size: 13.5px;
              line-height: 1.4;
              color: var(--sys-on-surface);
              overflow: hidden;
              text-overflow: ellipsis;
              white-space: nowrap;
            "
            :title="headline"
          >
            <template v-if="queueOrder">{{ queueOrder }}. </template>{{ headline }}
          </strong>
        </div>
        <div
          style="
            font-size: 12px;
            line-height: 1.4;
            color: var(--sys-on-surface-variant);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          "
        >
          {{ metaLine }}
        </div>
      </div>

      <span
        style="
          flex-shrink: 0;
          display: inline-flex;
          align-items: center;
          gap: 5px;
          font-size: 12px;
          line-height: 1.4;
          white-space: nowrap;
        "
        :style="{ color: statusTextColor, fontWeight: statusFontWeight }"
      >
        <UiSpinner v-if="running" inline />
        <span>{{ statusBadge.label }}</span>
      </span>
    </div>

    <!-- 正文摘要（已清洗裸 Markdown 标记） -->
    <p v-if="showSeparateBody" class="pending-mail-excerpt">
      {{ cleanedBody }}
    </p>

    <!-- 需确认、联动上限或探测诊断提示条 -->
    <UiAlert
      v-if="needsReview && reviewNoticeText"
      tone="error"
      role="status"
      class="pending-mail-alert"
    >
      {{ reviewNoticeText }}
    </UiAlert>
    <UiAlert
      v-else-if="isPausedHopLimit"
      tone="info"
      role="status"
      class="pending-mail-alert"
    >
      {{
        canRunNow
          ? "回复内容已完整保留，确认继续后将重置本轮计数并立即发送。"
          : "回复内容已完整保留，确认继续后将重置本轮计数。"
      }}
    </UiAlert>
    <UiAlert
      v-else-if="hintText && hintIsError"
      tone="error"
      role="status"
      class="pending-mail-alert"
    >
      {{ hintText }}
    </UiAlert>
    <UiAlert
      v-if="probeSummary"
      tone="info"
      role="status"
      class="pending-mail-alert"
    >
      {{ probeSummary }}
    </UiAlert>

    <!-- 参考对话胶囊 -->
    <div v-if="item.references?.length" class="ui-chip-row">
      <UiChip
        v-for="refItem in item.references"
        :key="`${refItem.source}:${refItem.conversationId}:${refItem.turns.join(',')}`"
        variant="ref"
        @click="emit('preview-ref', refItem)"
      >
        <UiAvatar kind="plugin" :plugin-id="refItem.source" :size="14" />
        <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
      </UiChip>
    </div>

    <!-- 底栏操作区：与状态彻底分离；左低频辅助动作，右安全主动作 -->
    <div class="pending-mail-footer">
      <!-- 左侧辅助操作 -->
      <div style="display: inline-flex; align-items: center; gap: 12px; flex-wrap: wrap">
        <UiButton variant="ghost" @click.stop="emit('preview')">
          查看全文
        </UiButton>

        <UiButton
          v-if="!isHistory && (running || isQueued || isPausedHopLimit || needsReview)"
          variant="ghost"
          :disabled="busy || probing"
          @click.stop="emit('probe-peer')"
        >
          {{ probing ? "探测中…" : "探测对方状态" }}
        </UiButton>

        <UiButton
          v-if="needsReview || isHistory"
          variant="ghost"
          @click.stop="emit('copy')"
        >
          复制内容
        </UiButton>

        <UiButton
          v-if="scope === 'global' && !grouped && item.targetConversationId"
          variant="ghost"
          @click.stop="emit('jump')"
        >
          <UiIcon name="chat" :size="14" />
          <span>打开原对话</span>
        </UiButton>
        <UiButton
          v-else-if="scope === 'current' && externalTargetAction && !running && !isHistory"
          variant="ghost"
          @click.stop="handleOpenExternal"
        >
          <UiIcon name="external-link" :size="14" />
          <span>{{ externalTargetAction.label }}</span>
        </UiButton>

        <!-- 需确认时的“重新发送”降权放左侧，并加二次确认防误触重复开工 -->
        <template v-if="needsReview && !item.isNewConversation && canRunNow">
          <UiButton
            variant="ghost"
            :tone="confirmingRetry ? 'danger' : 'neutral'"
            :disabled="busy"
            @click.stop="handleRetryClick"
          >
            {{ confirmingRetry ? "确认重新发送？" : "重新发送" }}
          </UiButton>
          <UiButton
            v-if="confirmingRetry"
            variant="ghost"
            @click.stop="confirmingRetry = false"
          >
            取消
          </UiButton>
        </template>

        <!-- 撤销 / 放弃（二次确认） -->
        <template v-if="(isQueued || isPausedHopLimit || needsReview) && !running && !isHistory">
          <UiButton
            variant="ghost"
            tone="danger"
            :disabled="busy"
            @click.stop="handleDangerClick"
          >
            {{ confirmingDanger ? (needsReview ? "确认放弃？" : "确认撤销？") : (needsReview ? "放弃" : "撤销") }}
          </UiButton>
          <UiButton
            v-if="confirmingDanger"
            variant="ghost"
            @click.stop="confirmingDanger = false"
          >
            取消
          </UiButton>
        </template>
      </div>

      <!-- 右侧安全主动作 -->
      <div style="display: inline-flex; align-items: center; gap: 8px; flex-shrink: 0">
        <template v-if="running && item.canAbort !== false">
          <UiButton
            variant="ghost"
            tone="danger"
            :disabled="busy"
            @click.stop="emit('abort-running')"
          >
            停止运行
          </UiButton>
        </template>

        <template v-else-if="needsReview">
          <UiButton
            v-if="item.isNewConversation && !item.targetConversationId"
            variant="filled"
            size="sm"
            :disabled="busy"
            @click.stop="emit('refill-create')"
          >
            重新填入新建
          </UiButton>
          <UiButton
            v-else
            variant="filled"
            size="sm"
            :disabled="busy"
            @click.stop="emit('resolve-review', 'done')"
          >
            {{ blockedQueuedCount > 0 ? "确认已完成，继续下一条" : "确认已完成" }}
          </UiButton>
        </template>

        <template v-else-if="isPausedHopLimit && !running">
          <UiButton
            variant="filled"
            size="sm"
            :disabled="busy"
            @click.stop="emit('reset-hops')"
          >
            {{ canRunNow ? "重置本轮并立即运行" : "重置本轮继续等待" }}
          </UiButton>
        </template>

        <template v-else-if="isQueued && !running">
          <UiButton
            v-if="canRunNow && !hideSingleRun && !isBlockedByReview"
            variant="ghost"
            tone="primary"
            :disabled="busy"
            @click.stop="emit('run')"
          >
            立即发送
          </UiButton>
          <UiButton
            v-else-if="!canRunNow && !isBlockedByReview && item.waitReasonCode !== 'target_running' && item.waitReasonCode !== 'target_busy'"
            variant="ghost"
            tone="primary"
            @click.stop="emit('copy-pull')"
          >
            复制拉取口令
          </UiButton>
        </template>
      </div>
    </div>
  </UiCard>
</template>
