<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { MailReference } from "../../shared/types";
import { messageBodyText } from "../../shared/text-utils";
import { iconForPlugin } from "../icons";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  open: boolean;
  title: string;
  subtitle?: string;
  instructionText: string;
  references: MailReference[];
}>();

const emit = defineEmits<{
  close: [];
}>();

const sources = useSourcesStore();
const loadingDetails = ref(false);
const turnTexts = ref<Record<string, string>>({});

function refTurnKey(source: string, conversationId: string, turn: number): string {
  return `${source}::${conversationId}::${turn}`;
}

const mixedPayload = computed(() => {
  const lines = [props.instructionText.trim() || "请结合以下参考对话继续推进当前任务。"];
  if (props.references.length > 0) {
    lines.push("");
    lines.push("【参考对话索引（请按需调用档案馆 MCP archive_read_conversation 读取对应轮次完整正文）】");
    for (const refItem of props.references) {
      lines.push(
        `- [${refItem.source}] ${refItem.title}（source="${refItem.source}", id="${refItem.conversationId}", turns=${JSON.stringify(refItem.turns)}）`,
      );
      if (refItem.summary) {
        lines.push(`  摘要：${refItem.summary}`);
      }
    }
  }
  return lines.join("\n");
});

let loadEpoch = 0;

watch(
  () => [props.open, props.references] as const,
  async ([isOpen]) => {
    const epoch = ++loadEpoch;
    if (!isOpen || props.references.length === 0) {
      loadingDetails.value = false;
      return;
    }
    loadingDetails.value = true;
    const nextMap: Record<string, string> = {};
    try {
      await Promise.all(
        props.references.map(async (refItem) => {
          try {
            const detail = await sources.loadDetail(
              refItem.source,
              refItem.conversationId,
              false,
              undefined,
              false,
            );
            for (const turnNum of refItem.turns) {
              const lines = detail.messages.filter((m) => m.turnNumber === turnNum).map((m) => {
                const body = messageBodyText(m).trim();
                return body ? `${m.role === "user" ? "提问" : "回复"}：${body}` : "";
              });
              nextMap[refTurnKey(refItem.source, refItem.conversationId, turnNum)] =
                lines.filter(Boolean).join("\n\n") || "该轮次无纯文本正文";
            }
          } catch {
            for (const turnNum of refItem.turns) {
              nextMap[refTurnKey(refItem.source, refItem.conversationId, turnNum)] = "暂无法读取原对话正文";
            }
          }
        }),
      );
      if (epoch === loadEpoch && props.open) {
        turnTexts.value = nextMap;
      }
    } finally {
      if (epoch === loadEpoch) {
        loadingDetails.value = false;
      }
    }
  },
  { immediate: true },
);
</script>

<template>
  <AppDialog :open="open" :title="title" @close="emit('close')">
    <div style="display: grid; gap: 16px">
      <p v-if="subtitle" style="margin: 0; font-size: 13px; color: var(--m3-on-surface-variant)">
        {{ subtitle }}
      </p>

      <section style="display: grid; gap: 8px">
        <strong style="font-size: 13.5px">1. 实际发送给目标助手的内容（混合传递格式）</strong>
        <pre class="mcp-code-pre" style="background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); border-radius: var(--m3-shape-md); white-space: pre-wrap">{{ mixedPayload }}</pre>
      </section>

      <section style="display: grid; gap: 10px">
        <strong style="font-size: 13.5px">2. 被引用轮次的原始正文详情</strong>
        <div
          v-if="references.length === 0"
          style="padding: 16px; text-align: center; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); font-size: 13px; color: var(--m3-on-surface-variant)"
        >
          未附带历史对话参考源
        </div>
        <div
          v-else-if="loadingDetails"
          style="padding: 16px; text-align: center; font-size: 13px; color: var(--m3-on-surface-variant)"
        >
          正在读取引用正文…
        </div>
        <template v-else>
          <div
            v-for="refItem in references"
            :key="`${refItem.source}:${refItem.conversationId}`"
            style="display: grid; gap: 8px"
          >
            <div
              v-for="turnNum in refItem.turns"
              :key="turnNum"
              style="padding: 12px 14px; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); border: 1px solid var(--m3-outline-variant); display: grid; gap: 8px"
            >
              <div style="display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap">
                <div style="display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600">
                  <AppIcon :name="iconForPlugin(refItem.source)" :size="15" />
                  <span>{{ refItem.title }}</span>
                </div>
                <span style="font-size: 12px; color: var(--m3-primary); font-weight: 600">第 {{ turnNum }} 轮</span>
              </div>
              <pre style="margin: 0; white-space: pre-wrap; font-family: inherit; font-size: 13px; line-height: 1.6; color: var(--m3-on-surface)">{{ turnTexts[refTurnKey(refItem.source, refItem.conversationId, turnNum)] }}</pre>
            </div>
          </div>
        </template>
      </section>
    </div>

    <template #actions>
      <button type="button" class="md3e-btn md3e-btn--filled md3e-btn--sm" @click="emit('close')">
        关闭
      </button>
    </template>
  </AppDialog>
</template>
