<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import type {
  ConversationSummary,
  SourcePluginSummary,
} from "../../../shared/types";

const props = defineProps<{
  plugin: SourcePluginSummary;
  items: ConversationSummary[];
}>();

type BreakdownMetric = "tokens" | "turns" | "tools" | "thoughtPct" | "grounding";

const breakdownShowAll = ref(false);
const breakdownMetric = ref<BreakdownMetric>("tokens");

const availableMetrics = computed<Array<{ id: BreakdownMetric; label: string }>>(
  () => {
    const list: Array<{ id: BreakdownMetric; label: string }> = [
      { id: "tokens", label: "Token 构成" },
      { id: "turns", label: "问答轮次" },
    ];
    if (props.plugin.capabilities.supportsToolCalls) {
      list.push({ id: "tools", label: "工具操作" });
    }
    if (
      !props.plugin.capabilities.supportsToolCalls ||
      props.items.some((it) => it.stats.thoughtTokens > 0)
    ) {
      list.push({ id: "thoughtPct", label: "思考占比" });
    }
    if (props.plugin.capabilities.supportsGrounding) {
      list.push({ id: "grounding", label: "联网溯源" });
    }
    return list;
  },
);

watch(
  () => props.plugin.id,
  () => {
    breakdownMetric.value = "tokens";
    breakdownShowAll.value = false;
  },
);

const hasSplitTokenSegments = computed(() =>
  props.items.some(
    (it) => it.stats.userTokens > 0 || it.stats.thoughtTokens > 0,
  ),
);

function getThoughtPct(item: ConversationSummary): number {
  if (!item.stats.totalTokens) return 0;
  return Math.round((item.stats.thoughtTokens / item.stats.totalTokens) * 100);
}

function tokenSplitWidths(item: ConversationSummary) {
  const total = Math.max(1, item.stats.totalTokens);
  return {
    userPct: (item.stats.userTokens / total) * 100,
    modelPct: (item.stats.modelTokens / total) * 100,
    thoughtPct: (item.stats.thoughtTokens / total) * 100,
  };
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 10_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  return tokens.toLocaleString();
}

const maxTokens = computed(() =>
  Math.max(1, ...props.items.map((it) => it.stats.totalTokens)),
);
const maxTurns = computed(() =>
  Math.max(1, ...props.items.map((it) => it.stats.turnCount)),
);
const maxTools = computed(() =>
  Math.max(1, ...props.items.map((it) => it.stats.toolCallCount ?? 0)),
);
const maxGrounding = computed(() =>
  Math.max(1, ...props.items.map((it) => it.stats.groundingCount)),
);

const breakdownItems = computed(() => {
  const list = [...props.items];
  if (breakdownMetric.value === "turns") {
    list.sort((a, b) => b.stats.turnCount - a.stats.turnCount);
  } else if (breakdownMetric.value === "tools") {
    list.sort(
      (a, b) => (b.stats.toolCallCount ?? 0) - (a.stats.toolCallCount ?? 0),
    );
  } else if (breakdownMetric.value === "thoughtPct") {
    list.sort((a, b) => getThoughtPct(b) - getThoughtPct(a));
  } else if (breakdownMetric.value === "grounding") {
    list.sort((a, b) => b.stats.groundingCount - a.stats.groundingCount);
  } else {
    list.sort((a, b) => b.stats.totalTokens - a.stats.totalTokens);
  }
  return list;
});

const displayedItems = computed(() =>
  breakdownShowAll.value
    ? breakdownItems.value
    : breakdownItems.value.slice(0, 8),
);
</script>

<template>
  <div
    v-if="items.length > 0"
    class="md3e-card md3e-card--shape-xl breakdown-card"
  >
    <div class="breakdown-head">
      <div class="breakdown-head-left">
        <h3 style="margin: 0; font-size: 16px">按对话分布</h3>
        <div
          v-if="breakdownMetric === 'tokens' && hasSplitTokenSegments"
          class="token-legend"
        >
          <span class="token-legend-item">
            <span class="token-legend-dot token-legend-dot--user" />提问
          </span>
          <span class="token-legend-item">
            <span class="token-legend-dot token-legend-dot--model" />回复
          </span>
          <span class="token-legend-item">
            <span class="token-legend-dot token-legend-dot--thought" />思考
          </span>
        </div>
      </div>

      <div class="breakdown-head-actions">
        <div class="md3e-connected-group" role="group" aria-label="统计维度">
          <button
            v-for="m in availableMetrics"
            :key="m.id"
            type="button"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': breakdownMetric === m.id }"
            :aria-pressed="breakdownMetric === m.id"
            @click="breakdownMetric = m.id"
          >
            {{ m.label }}
          </button>
        </div>
      </div>
    </div>

    <div class="breakdown-list">
      <RouterLink
        v-for="row in displayedItems"
        :key="row.id"
        :to="`/read/${plugin.id}/${row.id}`"
        class="breakdown-row"
        :title="row.cwd ? `${row.title} (${row.cwd})` : row.title"
      >
        <span class="breakdown-row-title">{{ row.title }}</span>

        <div class="breakdown-row-bar">
          <template v-if="breakdownMetric === 'tokens'">
            <div
              v-if="row.stats.userTokens > 0 || row.stats.thoughtTokens > 0"
              :style="{
                width: `${Math.max(4, Math.round((row.stats.totalTokens / maxTokens) * 100))}%`,
              }"
            >
              <div class="token-split-bar">
                <span
                  v-if="row.stats.userTokens > 0"
                  class="token-split-seg token-split-seg--user"
                  :style="{ width: `${tokenSplitWidths(row).userPct}%` }"
                />
                <span
                  v-if="row.stats.modelTokens > 0"
                  class="token-split-seg token-split-seg--model"
                  :style="{ width: `${tokenSplitWidths(row).modelPct}%` }"
                />
                <span
                  v-if="row.stats.thoughtTokens > 0"
                  class="token-split-seg token-split-seg--thought"
                  :style="{ width: `${tokenSplitWidths(row).thoughtPct}%` }"
                />
              </div>
            </div>
            <div v-else class="md3e-progress">
              <div
                class="md3e-progress-fill"
                :style="{
                  flexBasis: `${Math.max(4, Math.round((row.stats.totalTokens / maxTokens) * 100))}%`,
                }"
              />
              <div class="md3e-progress-track">
                <span class="md3e-progress-stop" />
              </div>
            </div>
          </template>

          <div
            v-else-if="breakdownMetric === 'turns'"
            class="md3e-progress md3e-progress--tone-secondary"
          >
            <div
              class="md3e-progress-fill"
              :style="{
                flexBasis: `${Math.max(4, Math.round((row.stats.turnCount / maxTurns) * 100))}%`,
              }"
            />
            <div class="md3e-progress-track">
              <span class="md3e-progress-stop" />
            </div>
          </div>

          <div
            v-else-if="breakdownMetric === 'tools'"
            class="md3e-progress md3e-progress--tone-tertiary"
          >
            <div
              class="md3e-progress-fill"
              :style="{
                flexBasis: `${(row.stats.toolCallCount ?? 0) > 0 ? Math.max(6, Math.round(((row.stats.toolCallCount ?? 0) / maxTools) * 100)) : 2}%`,
              }"
            />
            <div class="md3e-progress-track">
              <span class="md3e-progress-stop" />
            </div>
          </div>

          <div
            v-else-if="breakdownMetric === 'thoughtPct'"
            class="md3e-progress md3e-progress--tone-tertiary"
          >
            <div
              class="md3e-progress-fill"
              :style="{ flexBasis: `${Math.max(2, getThoughtPct(row))}%` }"
            />
            <div class="md3e-progress-track">
              <span class="md3e-progress-stop" />
            </div>
          </div>

          <div v-else class="md3e-progress">
            <div
              class="md3e-progress-fill"
              :style="{
                flexBasis: `${row.stats.groundingCount > 0 ? Math.max(8, Math.round((row.stats.groundingCount / maxGrounding) * 100)) : 2}%`,
              }"
            />
            <div class="md3e-progress-track">
              <span class="md3e-progress-stop" />
            </div>
          </div>
        </div>

        <span class="breakdown-row-val md3e-tabular">
          <template v-if="breakdownMetric === 'tokens'">
            {{ formatCompactTokens(row.stats.totalTokens) }} tok
          </template>
          <template v-else-if="breakdownMetric === 'turns'">
            {{ row.stats.turnCount }} 轮
          </template>
          <template v-else-if="breakdownMetric === 'tools'">
            {{ row.stats.toolCallCount ?? 0 }} 步
          </template>
          <template v-else-if="breakdownMetric === 'thoughtPct'">
            {{ getThoughtPct(row) }}% ({{ row.stats.thoughtCount }}/{{ row.stats.modelMessageCount }})
          </template>
          <template v-else>
            {{ row.stats.groundingCount }} 次
          </template>
        </span>
      </RouterLink>

      <div v-if="breakdownItems.length > 8" class="breakdown-more-wrap">
        <button
          type="button"
          class="md3e-btn md3e-btn--text md3e-btn--sm"
          @click="breakdownShowAll = !breakdownShowAll"
        >
          {{
            breakdownShowAll
              ? "仅看前 8 篇"
              : `展开全部 ${breakdownItems.length} 篇`
          }}
        </button>
      </div>
    </div>
  </div>
</template>
