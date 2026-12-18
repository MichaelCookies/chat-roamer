<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isMailNeedsReview } from "../../../shared/mail-status";
import type { ContextMail, MailReference } from "../../../shared/types";
import type { ResolvedExternalOpenAction } from "../../lib/external-open";
import { formatDateTime } from "../../lib/format";
import AppIcon from "../AppIcon.vue";
import AppSpinner from "../AppSpinner.vue";
import PluginIcon from "../PluginIcon.vue";

const props = defineProps<{
  items: ContextMail[];
  totalTurns: number;
  canCliRunNow: boolean;
  busy: boolean;
  externalOpenAction: ResolvedExternalOpenAction | null;
  isTailItemRunning: (item: ContextMail) => boolean;
  tailHintFor: (item: ContextMail) => string;
}>();

const emit = defineEmits<{
  run: [item: ContextMail, retryReview: boolean];
  resolveReview: [item: ContextMail, action: "done" | "cancel"];
  cancel: [item: ContextMail];
  copy: [item: ContextMail];
  copyPull: [item: ContextMail];
  preview: [item: ContextMail];
  previewRef: [refItem: MailReference];
  openExternal: [];
}>();

const confirmingId = ref("");

const streamItems = computed(() =>
  props.items.filter((item) => item.collabKind !== "standby"),
);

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
  <div v-if="streamItems.length > 0" class="reader-inline-tail-stack">
    <template v-for="(item, idx) in streamItems" :key="item.id">
      <article class="md3e-card md3e-card--shape-lg chat-turn-card chat-turn-card--user reader-tail-user-turn">
        <header class="chat-turn-head">
          <div class="chat-turn-role">
            <span class="chat-role-avatar chat-role-avatar--user">你</span>
            <span class="md3e-tabular">第 {{ totalTurns + idx + 1 }} 轮</span>
            <span v-if="formatDateTime(item.createdAt)" class="msg-time md3e-tabular">
              {{ formatDateTime(item.createdAt) }}
            </span>
          </div>
          <div class="chat-turn-meta">
            <span class="reader-tail-turn-state">{{ stateLabelFor(item) }}</span>
          </div>
        </header>

        <div v-if="item.references && item.references.length > 0" class="reader-tail-refs">
          <button
            v-for="refItem in item.references"
            :key="`${refItem.source}:${refItem.conversationId}:${refItem.turns.join(',')}`"
            type="button"
            class="ref-chip-pill reader-tail-ref-btn"
            @click="emit('previewRef', refItem)"
          >
            <PluginIcon :plugin-id="refItem.source" :size="14" />
            <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
          </button>
        </div>

        <div class="user-text-body reader-tail-user-body">{{ item.content }}</div>
      </article>

      <article
        v-if="isTailItemRunning(item)"
        class="md3e-card md3e-card--shape-lg reader-inline-thinking-card"
        role="status"
      >
        <header class="chat-turn-head">
          <div class="chat-turn-role">
            <span class="chat-role-avatar chat-role-avatar--model">AI</span>
            <span class="reader-inline-thinking-title">
              <AppSpinner inline />
              <span>正在思考并生成回复…</span>
            </span>
          </div>
          <div class="chat-turn-meta">
            <span
              v-if="item.targetModel"
              class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft"
            >
              {{ item.targetModel }}
            </span>
            <span
              v-if="item.targetEffort"
              class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono md3e-badge--shape-soft"
            >
              {{ item.targetEffort }}
            </span>
            <button type="button" class="reader-text-trigger" @click="emit('preview', item)">
              查看指令
            </button>
          </div>
        </header>
        <p class="reader-inline-thinking-sub">
          后台正在处理，生成完成后将自动写入当前对话正文
        </p>
      </article>

      <article
        v-else-if="isErrorItem(item)"
        class="reader-inline-error-card"
        role="alert"
      >
        <div class="reader-inline-error-head">
          <AppIcon name="alert" :size="18" class="reader-inline-error-icon" />
          <strong>{{ isMailNeedsReview(item) ? "后台续跑中断，请核对后处理" : "发送未完成" }}</strong>
        </div>

        <div class="reader-inline-error-detail">{{ errorReasonFor(item) }}</div>

        <div class="reader-inline-actions">
          <button
            v-if="canCliRunNow"
            type="button"
            class="md3e-btn md3e-btn--filled md3e-btn--sm"
            :disabled="busy"
            @click="emit('run', item, isMailNeedsReview(item))"
          >
            <AppIcon name="refresh" :size="15" />
            <span>重试</span>
          </button>

          <button
            v-if="externalOpenAction"
            type="button"
            :class="canCliRunNow ? 'reader-text-trigger is-primary' : 'md3e-btn md3e-btn--tonal md3e-btn--sm'"
            @click="emit('openExternal')"
          >
            <AppIcon name="external-link" :size="15" />
            <span>{{ externalOpenAction.label }}</span>
          </button>

          <button type="button" class="reader-text-trigger" @click="emit('copy', item)">
            <AppIcon name="copy" :size="14" />
            <span>复制正文</span>
          </button>

          <button
            v-if="isMailNeedsReview(item)"
            type="button"
            class="reader-text-trigger"
            :disabled="busy"
            @click="emit('resolveReview', item, 'done')"
          >
            标记已处理
          </button>

          <button
            type="button"
            class="reader-text-trigger is-danger"
            :disabled="busy"
            @click="handleDanger(item)"
          >
            {{ confirmingId === item.id ? "确认放弃？" : "放弃" }}
          </button>
          <button
            v-if="confirmingId === item.id"
            type="button"
            class="reader-text-trigger"
            @click="confirmingId = ''"
          >
            取消
          </button>
        </div>
      </article>

      <article
        v-else
        class="reader-inline-note-card"
        role="status"
      >
        <div class="reader-inline-note-head">
          <AppIcon :name="canCliRunNow ? 'clock' : 'chat'" :size="16" class="reader-inline-note-icon" />
          <span>
            {{
              canCliRunNow
                ? tailHintFor(item)
                : "已存入窗口留言，切回原窗口发任意消息即可自动带入"
            }}
          </span>
        </div>

        <div class="reader-inline-actions">
          <template v-if="!canCliRunNow">
            <button
              v-if="externalOpenAction"
              type="button"
              class="md3e-btn md3e-btn--tonal md3e-btn--sm"
              @click="emit('openExternal')"
            >
              <AppIcon name="external-link" :size="15" />
              <span>{{ externalOpenAction.label }}</span>
            </button>
            <button
              type="button"
              class="reader-text-trigger is-primary"
              @click="emit('copyPull', item)"
            >
              <AppIcon name="copy" :size="14" />
              <span>复制拉取指令</span>
            </button>
          </template>

          <template v-else>
            <button
              type="button"
              class="md3e-btn md3e-btn--tonal md3e-btn--sm"
              :disabled="busy"
              @click="emit('run', item, false)"
            >
              <span>立即运行</span>
            </button>
            <button type="button" class="reader-text-trigger" @click="emit('copy', item)">
              <AppIcon name="copy" :size="14" />
              <span>复制正文</span>
            </button>
          </template>

          <button
            type="button"
            class="reader-text-trigger is-danger"
            :disabled="busy"
            @click="handleDanger(item)"
          >
            {{ confirmingId === item.id ? "确认撤销？" : "撤销" }}
          </button>
          <button
            v-if="confirmingId === item.id"
            type="button"
            class="reader-text-trigger"
            @click="confirmingId = ''"
          >
            取消
          </button>
        </div>
      </article>
    </template>
  </div>
</template>
