<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { isMailNeedsReview } from "../../shared/mail-status";
import type { ContextMail, MailReference } from "../../shared/types";
import { iconForPlugin } from "../icons";
import AppIcon from "./AppIcon.vue";

const props = withDefaults(
  defineProps<{
    item: ContextMail;
    scope: "global" | "current";
    running: boolean;
    canRunNow: boolean;
    busy: boolean;
    menuOpen: boolean;
    hintText: string;
    sourceUri?: string;
    cardClass?: string;
    menuWrapClass?: string;
  }>(),
  {
    sourceUri: "",
    cardClass: "",
    menuWrapClass: "pending-card-menu-wrap",
  },
);

const emit = defineEmits<{
  "toggle-menu": [];
  preview: [];
  "preview-ref": [refItem: MailReference];
  run: [];
  "retry-review": [];
  "resolve-review": [action: "done" | "cancel"];
  cancel: [];
  copy: [];
  "copy-pull": [];
  jump: [];
}>();

const confirmingDanger = ref(false);

watch(
  () => props.menuOpen,
  (open) => {
    if (!open) confirmingDanger.value = false;
  },
);

const needsReview = computed(() => isMailNeedsReview(props.item));
const isQueued = computed(() => props.item.status === "queued" && !needsReview.value);
const isHistory = computed(
  () => props.item.status === "delivered" || props.item.status === "cancelled",
);

const originLabel = computed(
  () => props.item.originLabel || (props.item.origin === "mcp" ? "外部 AI 派发" : "手动追加"),
);

const statusText = computed(() => {
  if (props.running) return "运行中";
  if (needsReview.value) return "上次运行被中断，请核对";
  if (props.item.status === "queued") return "等待发送";
  if (props.item.status === "delivered") {
    return props.item.deliveredBy === "cli" ? "执行完成" : "已发送";
  }
  return "已取消";
});

const statusColor = computed(() => {
  if (needsReview.value) return "var(--m3-error)";
  if (props.item.status === "queued" || props.running) return "var(--m3-primary)";
  return "var(--m3-on-surface-variant)";
});

const hintIsError = computed(
  () => needsReview.value || (props.item.status === "queued" && Boolean(props.item.lastError)),
);

const hasOpenSource = computed(() =>
  props.scope === "global" ? Boolean(props.item.targetConversationId) : Boolean(props.sourceUri),
);

function handleDangerClick() {
  if (!confirmingDanger.value) {
    confirmingDanger.value = true;
    return;
  }
  confirmingDanger.value = false;
  if (needsReview.value) {
    emit("resolve-review", "cancel");
  } else {
    emit("cancel");
  }
}
</script>

<template>
  <article
    :class="cardClass"
    :style="
      cardClass
        ? 'padding: 14px 18px; display: grid; gap: 8px'
        : 'padding: 14px 16px; border-radius: var(--m3-shape-lg); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px'
    "
  >
    <div style="display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap">
      <div style="display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; font-size: 13px">
        <template v-if="scope === 'global'">
          <AppIcon :name="iconForPlugin(item.targetSource)" :size="16" />
          <strong style="max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            {{ item.targetTitle || item.targetConversationId || item.targetCwd }}
          </strong>
          <span class="reader-meta-divider" />
          <span style="color: var(--m3-on-surface-variant)">{{ originLabel }}</span>
        </template>
        <template v-else>
          <span style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600">
            <AppIcon v-if="item.origin === 'mcp'" name="link" :size="14" />
            <span>{{ originLabel }}</span>
          </span>
        </template>
        <span class="reader-meta-divider" />
        <span
          style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600"
          :style="{ color: statusColor }"
        >
          <span v-if="running" class="md3e-inline-spinner" aria-hidden="true" />
          <span>{{ statusText }}</span>
        </span>
      </div>

      <div style="display: flex; align-items: center; gap: 6px; position: relative">
        <template v-if="running">
          <button type="button" class="reader-text-trigger" @click="emit('preview')">
            查看完整内容
          </button>
          <a
            v-if="scope === 'current' && sourceUri"
            :href="sourceUri"
            class="reader-text-trigger"
            style="text-decoration: none"
          >
            打开原会话
          </a>
          <button
            v-else-if="scope === 'global' && item.targetConversationId"
            type="button"
            class="reader-text-trigger"
            @click="emit('jump')"
          >
            前往对话
          </button>
        </template>
        <template v-else-if="needsReview">
          <button
            v-if="canRunNow"
            type="button"
            class="md3e-btn md3e-btn--tonal md3e-btn--sm"
            style="min-height: 30px; padding: 0 12px"
            :disabled="busy"
            @click="emit('retry-review')"
          >
            手动重试
          </button>
          <a
            v-else-if="scope === 'current' && sourceUri"
            :href="sourceUri"
            class="reader-text-trigger"
            style="text-decoration: none"
          >
            打开原会话
          </a>
          <button
            v-else-if="scope === 'global' && item.targetConversationId"
            type="button"
            class="reader-text-trigger"
            @click="emit('jump')"
          >
            前往对话
          </button>
          <button
            type="button"
            class="reader-text-trigger"
            :disabled="busy"
            @click="emit('resolve-review', 'done')"
          >
            标记已处理
          </button>
        </template>
        <template v-else-if="isQueued">
          <button
            v-if="canRunNow"
            type="button"
            class="md3e-btn md3e-btn--tonal md3e-btn--sm"
            style="min-height: 30px; padding: 0 12px"
            :disabled="busy"
            @click="emit('run')"
          >
            立即运行
          </button>
          <template v-else>
            <a
              v-if="scope === 'current' && sourceUri"
              :href="sourceUri"
              class="reader-text-trigger"
              style="text-decoration: none"
            >
              打开原会话
            </a>
            <button
              v-else-if="scope === 'global' && item.targetConversationId"
              type="button"
              class="reader-text-trigger"
              @click="emit('jump')"
            >
              前往对话
            </button>
            <button
              type="button"
              class="reader-text-trigger"
              @click="emit('copy-pull')"
            >
              复制收件口令
            </button>
          </template>
        </template>

        <div :class="menuWrapClass" style="position: relative">
          <button
            type="button"
            class="md3e-icon-trigger"
            aria-label="更多操作"
            :aria-expanded="menuOpen"
            aria-haspopup="menu"
            @click.stop="emit('toggle-menu')"
          >
            <AppIcon name="dots" :size="18" />
          </button>
          <Transition name="md3e-menu">
            <div
              v-if="menuOpen"
              class="md3e-menu-surface is-vue-transition"
              style="right: 0; top: calc(100% + 6px); min-width: 176px"
              role="menu"
            >
              <button
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('preview')"
              >
                <AppIcon name="eye" :size="16" />
                <span>查看完整内容</span>
              </button>
              <a
                v-if="scope === 'current' && sourceUri"
                :href="sourceUri"
                class="md3e-menu-item"
                style="text-decoration: none"
                role="menuitem"
                @click="emit('toggle-menu')"
              >
                <AppIcon name="external-link" :size="16" />
                <span>打开原会话</span>
              </a>
              <button
                v-else-if="scope === 'global' && hasOpenSource"
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('jump')"
              >
                <AppIcon name="external-link" :size="16" />
                <span>前往对话</span>
              </button>
              <button
                v-if="needsReview && !running"
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                :disabled="busy"
                @click="emit('resolve-review', 'done')"
              >
                <AppIcon name="check" :size="16" />
                <span>标记已处理</span>
              </button>
              <button
                v-if="isQueued && !running"
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('copy-pull')"
              >
                <AppIcon name="link" :size="16" />
                <span>复制收件口令</span>
              </button>
              <button
                type="button"
                class="md3e-menu-item"
                role="menuitem"
                @click="emit('copy')"
              >
                <AppIcon name="copy" :size="16" />
                <span>复制指令文本</span>
              </button>
              <template v-if="(isQueued || needsReview) && !running && !isHistory">
                <div class="md3e-menu-divider" />
                <button
                  type="button"
                  class="md3e-menu-item is-danger"
                  role="menuitem"
                  :disabled="busy"
                  @click.stop="handleDangerClick"
                >
                  <AppIcon name="close" :size="16" />
                  <span>
                    {{
                      confirmingDanger
                        ? (needsReview ? "确认放弃此任务？" : "确认撤销发送？")
                        : (needsReview ? "放弃此任务" : "撤销发送")
                    }}
                  </span>
                </button>
              </template>
            </div>
          </Transition>
        </div>
      </div>
    </div>

    <p class="pending-mail-excerpt">
      {{ item.content }}
    </p>

    <div
      v-if="item.references?.length || hintText"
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
          <AppIcon :name="iconForPlugin(refItem.source)" :size="14" />
          <span>{{ refItem.title }} 第 {{ refItem.turns.join(", ") }} 轮</span>
        </button>
      </div>
      <span
        v-if="hintText"
        style="font-size: 12px"
        :style="{ color: hintIsError ? 'var(--m3-error)' : 'var(--m3-on-surface-variant)' }"
      >
        {{ hintText }}
      </span>
    </div>
  </article>
</template>
