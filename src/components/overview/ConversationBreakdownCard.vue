<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { RouterLink } from "vue-router";
import type {
  ConversationSummary,
  SourcePluginSummary,
} from "../../../shared/types";
import { UiButton, UiCard, UiProgress, UiSegmented, type ProgressSegment } from "../ui";

const props = defineProps<{
  plugin: SourcePluginSummary;
  items: ConversationSummary[];
}>();

type BreakdownMetric = "tokens" | "turns" | "tools" | "thoughtPct" | "grounding";

const breakdownShowAll = ref(false);
const breakdownMetric = ref<BreakdownMetric>("tokens");

const availableMetrics = computed<Array<{ value: BreakdownMetric; label: string }>>(
  () => {
    const list: Array<{ value: BreakdownMetric; label: string }> = [
      { value: "tokens", label: "Token 构成" },
      { value: "turns", label: "问答轮次" },
    ];
    if (props.plugin.capabilities.supportsToolCalls) {
      list.push({ value: "tools", label: "工具操作" });
    }
    if (
      !props.plugin.capabilities.supportsToolCalls ||
      props.items.some((it) => it.stats.thoughtTokens > 0)
    ) {
      list.push({ value: "thoughtPct", label: "思考占比" });
    }
    if (props.plugin.capabilities.supportsGrounding) {
      list.push({ value: "grounding", label: "联网溯源" });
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

function tokenSegments(item: ConversationSummary): ProgressSegment[] {
  const total = Math.max(1, item.stats.totalTokens);
  const segs: ProgressSegment[] = [];
  if (item.stats.userTokens > 0) {
    segs.push({ key: "user", percent: (item.stats.userTokens / total) * 100, tone: "secondary" });
  }
  if (item.stats.modelTokens > 0) {
    segs.push({ key: "model", percent: (item.stats.modelTokens / total) * 100, tone: "primary" });
  }
  if (item.stats.thoughtTokens > 0) {
    segs.push({ key: "thought", percent: (item.stats.thoughtTokens / total) * 100, tone: "tertiary" });
  }
  return segs;
}

function formatCompactTokens(tokens: number): string {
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
  <UiCard
    v-if="items.length > 0"
    shape="xl"
    class="breakdown-card"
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
        <UiSegmented
          v-model="breakdownMetric"
          :options="availableMetrics"
          size="sm"
          label="统计维度"
          :hide-when-single="false"
        />
      </div>
    </div>

    <div class="breakdown-list">
      <RouterLink
        v-for="row in displayedItems"
        :key="row.id"
        :to="`/read/${plugin.id}/${row.id}`"
        draggable="false"
        class="breakdown-row"
        :title="row.cwd ? `${row.title} (${row.cwd})` : row.title"
      >
        <span class="breakdown-row-title">{{ row.title }}</span>

        <div class="breakdown-row-bar">
          <template v-if="breakdownMetric === 'tokens'">
            <div
              v-if="row.stats.userTokens > 0 || row.stats.thoughtTokens > 0"
              :style="{
                width: `${(row.stats.totalTokens / maxTokens) * 100}%`,
              }"
            >
              <UiProgress :segments="tokenSegments(row)" :label="`${row.title} Token 构成`" />
            </div>
            <UiProgress
              v-else
              kind="meter"
              :label="`${row.title} Token 总量相对占比`"
              :value="(row.stats.totalTokens / maxTokens) * 100"
            />
          </template>

          <UiProgress
            v-else-if="breakdownMetric === 'turns'"
            kind="meter"
            :label="`${row.title} 轮次相对占比`"
            tone="secondary"
            :value="(row.stats.turnCount / maxTurns) * 100"
          />

          <UiProgress
            v-else-if="breakdownMetric === 'tools'"
            kind="meter"
            :label="`${row.title} 工具操作相对占比`"
            tone="tertiary"
            :value="((row.stats.toolCallCount ?? 0) / maxTools) * 100"
          />

          <UiProgress
            v-else-if="breakdownMetric === 'thoughtPct'"
            kind="meter"
            :label="`${row.title} 思考占比`"
            tone="tertiary"
            :value="getThoughtPct(row)"
          />

          <UiProgress
            v-else
            kind="meter"
            :label="`${row.title} 联网溯源相对占比`"
            :value="(row.stats.groundingCount / maxGrounding) * 100"
          />
        </div>

        <span class="breakdown-row-val ui-tabular">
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
        <UiButton
          variant="text"
          tone="primary"
          size="sm"
          @click="breakdownShowAll = !breakdownShowAll"
        >
          {{
            breakdownShowAll
              ? "仅看前 8 篇"
              : `展开全部 ${breakdownItems.length} 篇`
          }}
        </UiButton>
      </div>
    </div>
  </UiCard>
</template>
