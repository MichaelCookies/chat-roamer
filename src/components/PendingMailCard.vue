<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isMailNeedsReview } from "../../shared/mail-status";
import type { ContextMail, MailReference } from "../../shared/types";
import type { IconName } from "../icons";
import { launchExternalUri, resolveExternalOpenAction } from "../lib/external-open";
import { formatMailOriginLabel, resolveMailTargetTitle } from "../lib/mail-display";
import { useSourcesStore } from "../stores/sources";
import AppIcon from "./AppIcon.vue";
import AppSpinner from "./AppSpinner.vue";
import PluginIcon from "./PluginIcon.vue";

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
  }>(),
  {
    sourceUri: "",
    cardClass: "",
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
  copy: [];
  "copy-pull": [];
  jump: [];
}>();

const sources = useSourcesStore();
const confirmingDanger = ref(false);

const needsReview = computed(() => isMailNeedsReview(props.item));
const isQueued = computed(() => props.item.status === "queued" && !needsReview.value);
const isHistory = computed(
  () => props.item.status === "delivered" || props.item.status === "cancelled",
);

watch(
  () => [props.item.id, props.running, needsReview.value] as const,
  () => {
    confirmingDanger.value = false;
  },
);

const originLabel = computed(() =>
  formatMailOriginLabel(props.item, sources.state.plugins),
);
const resolvedTitle = computed(() =>
  resolveMailTargetTitle(props.item, (sourceId) => sources.getBucket(sourceId).items),
);

const statusText = computed(() => {
  if (props.running) return props.item.isNewConversation ? "新建中" : "运行中";
  if (needsReview.value) return props.item.isNewConversation ? "新建待核对" : "续跑待核对";
  if (props.item.status === "queued") return "等待发送";
  if (props.item.status === "delivered") {
    return props.item.deliveredBy === "cli" ? "执行完成" : "已发送";
  }
  return "已取消";
});

const statusColor = computed(() => {
  if (needsReview.value) return "var(--m3-error)";
  if (props.running) return "var(--m3-primary)";
  return "var(--m3-on-surface-variant)";
});

const statusWeight = computed(() =>
  needsReview.value || props.running ? 600 : 500,
);

const cardSurfaceStyle = computed(() => {
  if (props.cardClass) {
    return "padding: 12px 16px; display: grid; gap: 8px";
  }
  if (needsReview.value) {
    return "padding: 14px 16px; border-radius: var(--m3-shape-lg); background-color: color-mix(in srgb, var(--m3-error-container) 28%, var(--m3-surface-container-low)); border: 1px solid color-mix(in srgb, var(--m3-error) 36%, var(--m3-outline-variant)); display: grid; gap: 8px";
  }
  return "padding: 14px 16px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 0; display: grid; gap: 8px";
});

const hintIsError = computed(
  () => needsReview.value || (props.item.status === "queued" && Boolean(props.item.lastError)),
);

interface CardAction {
  key: string;
  label: string;
  icon?: IconName;
  tone?: "primary" | "danger" | "neutral";
  disabled?: boolean;
  onClick?: () => void;
}

const externalTargetAction = computed(() =>
  resolveExternalOpenAction(sources.getPlugin(props.item.targetSource), {
    id: props.item.targetConversationId,
    sourceUri: props.sourceUri || undefined,
    clientChannel: props.item.targetClientChannel,
  }),
);

function buildTargetOpenAction(): CardAction | null {
  if (props.scope === "current") {
    const ext = externalTargetAction.value;
    if (!ext) return null;
    return {
      key: "open-external",
      label: ext.label,
      icon: "external-link",
      onClick: () => {
        void launchExternalUri(ext.url);
      },
    };
  }
  if (props.scope === "global" && props.item.targetConversationId) {
    return {
      key: "jump",
      label: "查看对话",
      icon: "chat",
      onClick: () => emit("jump"),
    };
  }
  return null;
}

const cardActions = computed<CardAction[]>(() => {
  const actions: CardAction[] = [];
  if (props.running) {
    actions.push({ key: "preview", label: "查看全文", onClick: () => emit("preview") });
    if (props.scope === "global" && props.item.targetConversationId) {
      actions.push({ key: "jump", label: "查看对话", icon: "chat", onClick: () => emit("jump") });
    }
    return actions;
  }

  if (needsReview.value) {
    if (props.item.isNewConversation) {
      if (!props.item.targetConversationId) {
        actions.push({
          key: "refill",
          label: "重新填入新建",
          tone: "primary",
          disabled: props.busy,
          onClick: () => emit("refill-create"),
        });
      } else {
        const openAct = buildTargetOpenAction();
        if (openAct) actions.push({ ...openAct, tone: "primary" });
        actions.push({
          key: "done",
          label: "标记已完成",
          disabled: props.busy,
          onClick: () => emit("resolve-review", "done"),
        });
      }
      actions.push({ key: "copy", label: "复制正文", onClick: () => emit("copy") });
      return actions;
    }

    if (props.canRunNow) {
      actions.push({
        key: "retry",
        label: "重试",
        tone: "primary",
        disabled: props.busy,
        onClick: () => emit("retry-review"),
      });
    } else {
      const openAct = buildTargetOpenAction();
      if (openAct) actions.push({ ...openAct, tone: "primary" });
    }
    actions.push({
      key: "done",
      label: "标记已完成",
      disabled: props.busy,
      onClick: () => emit("resolve-review", "done"),
    });
    actions.push({ key: "copy", label: "复制正文", onClick: () => emit("copy") });
    return actions;
  }

  if (isQueued.value) {
    if (props.canRunNow) {
      actions.push({
        key: "run",
        label: "立即运行",
        tone: "primary",
        disabled: props.busy,
        onClick: () => emit("run"),
      });
    } else {
      actions.push({
        key: "copy-pull",
        label: "复制拉取指令",
        tone: "primary",
        onClick: () => emit("copy-pull"),
      });
      const openAct = buildTargetOpenAction();
      if (openAct) actions.push(openAct);
    }
    actions.push({ key: "preview", label: "查看全文", onClick: () => emit("preview") });
    return actions;
  }

  if (isHistory.value) {
    actions.push({ key: "preview", label: "查看全文", onClick: () => emit("preview") });
    actions.push({ key: "copy", label: "复制正文", onClick: () => emit("copy") });
    if (props.scope === "global" && props.item.targetConversationId) {
      actions.push({ key: "jump", label: "查看对话", icon: "chat", onClick: () => emit("jump") });
    }
  }
  return actions;
});

function handleDangerClick() {
  if (!confirmingDanger.value) {
    confirmingDanger.value = true;
    return;
  }
  confirmingDanger.value = false;
  if (needsReview.value) emit("resolve-review", "cancel");
  else emit("cancel");
}
</script>

<template>
  <article :class="cardClass" :style="cardSurfaceStyle">
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; flex-wrap: wrap">
      <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1 1 0; overflow: hidden">
        <template v-if="scope === 'global'">
          <PluginIcon :plugin-id="item.targetSource" :size="16" style="flex-shrink: 0" />
          <strong style="min-width: 0; font-size: 14px; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ resolvedTitle }}
          </strong>
        </template>
        <template v-else>
          <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; white-space: nowrap; flex-shrink: 0">
            <AppIcon v-if="item.origin === 'mcp'" name="link" :size="14" />
            <span>{{ originLabel }}</span>
          </span>
          <span class="reader-meta-divider" />
          <span
            style="display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; white-space: nowrap; flex-shrink: 0"
            :style="{ color: statusColor, fontWeight: statusWeight }"
          >
            <AppSpinner v-if="running" inline />
            <span>{{ statusText }}</span>
          </span>
        </template>
      </div>

      <div style="display: flex; align-items: center; gap: 12px; flex-shrink: 0; font-size: 12.5px; flex-wrap: wrap">
        <span
          v-if="scope === 'global'"
          style="color: var(--m3-on-surface-variant); white-space: nowrap"
        >
          {{ originLabel }}
        </span>
        <template v-if="scope === 'current'">
          <template v-for="act in cardActions" :key="act.key">
            <button
              type="button"
              class="reader-text-trigger"
              :class="{ 'is-primary': act.tone === 'primary', 'is-danger': act.tone === 'danger' }"
              :disabled="act.disabled"
              @click.stop="act.onClick?.()"
            >
              <AppIcon v-if="act.icon" :name="act.icon" :size="14" />
              <span>{{ act.label }}</span>
            </button>
          </template>
          <template v-if="(isQueued || needsReview) && !running && !isHistory">
            <button
              type="button"
              class="reader-text-trigger is-danger"
              :disabled="busy"
              @click.stop="handleDangerClick"
            >
              {{ confirmingDanger ? (needsReview ? "确认放弃？" : "确认撤销？") : (needsReview ? "放弃" : "撤销") }}
            </button>
            <button
              v-if="confirmingDanger"
              type="button"
              class="reader-text-trigger"
              @click.stop="confirmingDanger = false"
            >
              取消
            </button>
          </template>
        </template>
      </div>
    </div>

    <div
      v-if="scope === 'global'"
      style="display: flex; align-items: center; flex-wrap: wrap; gap: 12px; font-size: 12.5px"
    >
      <span
        style="display: inline-flex; align-items: center; gap: 6px; white-space: nowrap"
        :style="{ color: statusColor, fontWeight: statusWeight }"
      >
        <AppSpinner v-if="running" inline />
        <span>{{ statusText }}</span>
      </span>
      <template v-for="act in cardActions" :key="act.key">
        <button
          type="button"
          class="reader-text-trigger"
          :class="{ 'is-primary': act.tone === 'primary', 'is-danger': act.tone === 'danger' }"
          :disabled="act.disabled"
          @click.stop="act.onClick?.()"
        >
          <AppIcon v-if="act.icon" :name="act.icon" :size="14" />
          <span>{{ act.label }}</span>
        </button>
      </template>
      <template v-if="(isQueued || needsReview) && !running && !isHistory">
        <button
          type="button"
          class="reader-text-trigger is-danger"
          :disabled="busy"
          @click.stop="handleDangerClick"
        >
          {{ confirmingDanger ? (needsReview ? "确认放弃？" : "确认撤销？") : (needsReview ? "放弃" : "撤销") }}
        </button>
        <button
          v-if="confirmingDanger"
          type="button"
          class="reader-text-trigger"
          @click.stop="confirmingDanger = false"
        >
          取消
        </button>
      </template>
    </div>

    <div style="min-width: 0; display: grid; gap: 8px">
      <p class="pending-mail-excerpt">
        {{ item.content }}
      </p>

      <div
        v-if="hintText && hintIsError"
        role="status"
        style="
          padding: 8px 12px;
          border-radius: var(--m3-shape-md);
          background-color: color-mix(in srgb, var(--m3-error-container) 45%, var(--m3-surface-container-low));
          border: 1px solid color-mix(in srgb, var(--m3-error) 28%, transparent);
          font-size: 12px;
          line-height: 1.5;
          color: var(--m3-error);
          word-break: break-word;
        "
      >
        {{ hintText }}
      </div>
    </div>

    <div
      v-if="item.references?.length || (hintText && !hintIsError)"
      style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap"
    >
      <div v-if="item.references?.length" style="display: flex; flex-wrap: wrap; gap: 6px">
        <button
          v-for="refItem in item.references"
          :key="`${refItem.source}:${refItem.conversationId}:${refItem.turns.join(',')}`"
          type="button"
          class="ref-chip-pill"
          style="border: 0; cursor: pointer; padding: 5px 12px; gap: 6px"
          @click="emit('preview-ref', refItem)"
        >
          <PluginIcon :plugin-id="refItem.source" :size="14" />
          <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
        </button>
      </div>
      <span
        v-if="hintText && !hintIsError"
        style="font-size: 12px; color: var(--m3-on-surface-variant)"
      >
        {{ hintText }}
      </span>
    </div>
  </article>
</template>
