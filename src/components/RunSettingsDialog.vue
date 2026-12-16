<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ConversationDetail } from "../../shared/types";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";

const props = defineProps<{
  open: boolean;
  detail: ConversationDetail;
}>();

const emit = defineEmits<{
  close: [];
}>();

const sources = useSourcesStore();
const tagsInput = ref("");
const noteInput = ref("");
const saving = ref(false);
const savedHint = ref(false);

watch(
  () => [props.open, props.detail.id] as const,
  ([isOpen]) => {
    if (isOpen) {
      tagsInput.value = props.detail.meta.tags.join(", ");
      noteInput.value = props.detail.meta.note;
      savedHint.value = false;
    }
  },
  { immediate: true },
);

const totalTok = computed(() => Math.max(1, props.detail.stats.totalTokens));
const userPct = computed(() =>
  Math.round((props.detail.stats.userTokens / totalTok.value) * 100),
);
const modelPct = computed(() =>
  Math.round((props.detail.stats.modelTokens / totalTok.value) * 100),
);
const thoughtPct = computed(() =>
  Math.round((props.detail.stats.thoughtTokens / totalTok.value) * 100),
);

async function saveMeta() {
  saving.value = true;
  savedHint.value = false;
  try {
    const tags = tagsInput.value
      .split(/[,，\s]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    await sources.updateMeta(props.detail.source, props.detail.id, {
      tags,
      note: noteInput.value.trim(),
    });
    savedHint.value = true;
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <AppDialog :open="open" title="会话参数、Token 统计与个人批注" @close="emit('close')">
    <div style="display: grid; gap: 24px">
      <section v-if="detail.environmentInfo.length > 0">
        <h3 style="margin: 0 0 12px; font-size: 15px">运行环境与参数</h3>
        <div class="settings-kv-grid">
          <div
            v-for="item in detail.environmentInfo"
            :key="item.label"
            class="settings-kv-item"
            :style="item.value.length > 34 ? 'grid-column: 1 / -1' : undefined"
          >
            <div class="settings-kv-label">{{ item.label }}</div>
            <div
              class="settings-kv-val"
              :style="item.mono ? 'word-break: break-all' : undefined"
            >
              <a
                v-if="item.href"
                :href="item.href"
                style="color: var(--m3-primary)"
              >
                {{ item.value }}
              </a>
              <span v-else>{{ item.value }}</span>
            </div>
          </div>
        </div>
      </section>

      <section>
        <h3 class="md3e-tabular" style="margin: 0 0 12px; font-size: 15px">
          Token 消耗分布（总计 {{ detail.stats.totalTokens.toLocaleString() }}）
        </h3>
        <div style="display: grid; gap: 10px">
          <div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px">
              <span class="md3e-tabular">用户提问 ({{ detail.stats.userTokens.toLocaleString() }})</span>
              <span class="md3e-tabular">{{ userPct }}%</span>
            </div>
            <div class="md3e-progress md3e-progress--tone-secondary">
              <div class="md3e-progress-fill" :style="{ flexBasis: `${Math.max(2, userPct)}%` }" />
              <div class="md3e-progress-track"><span class="md3e-progress-stop" /></div>
            </div>
          </div>

          <div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px">
              <span class="md3e-tabular">模型回复 ({{ detail.stats.modelTokens.toLocaleString() }})</span>
              <span class="md3e-tabular">{{ modelPct }}%</span>
            </div>
            <div class="md3e-progress">
              <div class="md3e-progress-fill" :style="{ flexBasis: `${Math.max(2, modelPct)}%` }" />
              <div class="md3e-progress-track"><span class="md3e-progress-stop" /></div>
            </div>
          </div>

          <div>
            <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 4px">
              <span class="md3e-tabular">思考过程 ({{ detail.stats.thoughtTokens.toLocaleString() }})</span>
              <span class="md3e-tabular">{{ thoughtPct }}%</span>
            </div>
            <div class="md3e-progress md3e-progress--tone-tertiary">
              <div class="md3e-progress-fill" :style="{ flexBasis: `${Math.max(2, thoughtPct)}%` }" />
              <div class="md3e-progress-track"><span class="md3e-progress-stop" /></div>
            </div>
          </div>
        </div>
      </section>

      <section v-if="detail.systemInstruction">
        <h3 style="margin: 0 0 12px; font-size: 15px">系统提示词</h3>
        <div class="reader-note-banner" style="white-space: pre-wrap">
          {{ detail.systemInstruction }}
        </div>
      </section>

      <section v-if="detail.citations && detail.citations.length > 0">
        <h3 style="margin: 0 0 12px; font-size: 15px">参考引用来源</h3>
        <div style="display: grid; gap: 6px">
          <a
            v-for="uri in detail.citations"
            :key="uri"
            :href="uri"
            target="_blank"
            rel="noopener noreferrer"
            style="font-size: 13px; color: var(--m3-primary); word-break: break-all"
          >
            {{ uri }}
          </a>
        </div>
      </section>

      <section>
        <h3 style="margin: 0 0 12px; font-size: 15px">本地批注与标签</h3>
        <div style="display: grid; gap: 10px">
          <label style="display: grid; gap: 4px; font-size: 13px; color: var(--m3-on-surface-variant)">
            <span>自定义标签（逗号或空格分隔）</span>
            <input
              v-model="tagsInput"
              type="text"
              class="md3e-input"
              placeholder="多个标签用逗号或空格分隔"
            />
          </label>
          <label style="display: grid; gap: 4px; font-size: 13px; color: var(--m3-on-surface-variant)">
            <span>个人阅读批注</span>
            <textarea
              v-model="noteInput"
              class="md3e-textarea"
              placeholder="记录对这段对话的批注或备忘..."
            />
          </label>
          <div style="display: flex; align-items: center; justify-content: flex-end; gap: 10px">
            <span v-if="savedHint" style="font-size: 13px; color: var(--m3-primary); display: inline-flex; align-items: center; gap: 4px">
              <AppIcon name="check" :size="16" /> 已保存至本地索引
            </span>
            <button
              type="button"
              class="md3e-btn md3e-btn--filled md3e-btn--sm"
              :disabled="saving"
              @click="saveMeta"
            >
              保存批注与标签
            </button>
          </div>
        </div>
      </section>
    </div>
  </AppDialog>
</template>
