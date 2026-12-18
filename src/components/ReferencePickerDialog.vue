<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { ConversationDetail, ConversationSummary, MailReference, SourceId } from "../../shared/types";
import { messageBodyText } from "../../shared/text-utils";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import PluginIcon from "./PluginIcon.vue";

const props = defineProps<{
  open: boolean;
  initialReferences: MailReference[];
  excludeSource?: SourceId;
  excludeId?: string;
}>();

const emit = defineEmits<{
  close: [];
  confirm: [references: MailReference[]];
}>();

const sources = useSourcesStore();
const filterSource = ref<string>("all");
const searchQuery = ref("");
const activeKey = ref("");
const detailLoading = ref(false);
const activeDetail = ref<ConversationDetail | null>(null);
const selectedMap = ref<Record<string, Set<number>>>({});

function convKey(source: SourceId, id: string): string {
  return `${source}::${id}`;
}

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) return;
    const nextMap: Record<string, Set<number>> = {};
    for (const refItem of props.initialReferences) {
      nextMap[convKey(refItem.source, refItem.conversationId)] = new Set(refItem.turns);
    }
    selectedMap.value = nextMap;
    searchQuery.value = "";
    filterSource.value = "all";

    await Promise.all(
      sources.enabledPlugins.value.map((p) =>
        sources.getBucket(p.id).items.length === 0 ? sources.loadList(p.id) : Promise.resolve(),
      ),
    );
    if (!props.open) return;
    const first = filteredConversations.value[0];
    if (first && !activeKey.value) {
      await selectConversation(first);
    }
  },
  { immediate: true },
);

const allConversations = computed<ConversationSummary[]>(() => {
  const list: ConversationSummary[] = [];
  for (const plugin of sources.enabledPlugins.value) {
    const bucket = sources.getBucket(plugin.id);
    for (const item of bucket.items) {
      if (props.excludeSource === item.source && props.excludeId === item.id) continue;
      if (item.threadKind && item.threadKind !== "user") continue;
      list.push(item);
    }
  }
  return list.sort((a, b) => (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt));
});

const filteredConversations = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  return allConversations.value.filter((item) => {
    if (filterSource.value !== "all" && item.source !== filterSource.value) return false;
    if (!q) return true;
    return (
      item.title.toLowerCase().includes(q) ||
      item.preview.toLowerCase().includes(q) ||
      (item.cwd || "").toLowerCase().includes(q)
    );
  });
});

interface TurnDisplay {
  turnNumber: number;
  title: string;
  body: string;
}

const activeTurns = computed<TurnDisplay[]>(() => {
  if (!activeDetail.value) return [];
  const grouped = new Map<number, string[]>();
  for (const msg of activeDetail.value.messages) {
    const text = messageBodyText(msg).trim();
    if (!text) continue;
    const lines = grouped.get(msg.turnNumber) ?? [];
    lines.push(`${msg.role === "user" ? "提问" : "回复"}：${text}`);
    grouped.set(msg.turnNumber, lines);
  }
  return Array.from(grouped.entries()).map(([turnNumber, lines]) => {
    const firstUser = activeDetail.value?.messages.find(
      (m) => m.turnNumber === turnNumber && m.role === "user" && (m.text.trim() || m.annotations?.length),
    );
    const snippet = (firstUser?.text || firstUser?.annotations?.[0]?.comment || "").replace(/\s+/g, " ").trim().slice(0, 34);
    return {
      turnNumber,
      title: snippet ? `第 ${turnNumber} 轮：${snippet}` : `第 ${turnNumber} 轮`,
      body: lines.join("\n"),
    };
  });
});

const totalSelectedTurns = computed(() =>
  Object.values(selectedMap.value).reduce((sum, set) => sum + set.size, 0),
);

async function selectConversation(item: ConversationSummary) {
  const key = convKey(item.source, item.id);
  activeKey.value = key;
  detailLoading.value = true;
  activeDetail.value = null;
  try {
    const loaded = await sources.loadDetail(item.source, item.id, false, undefined, false);
    if (activeKey.value === key) {
      activeDetail.value = loaded;
    }
  } catch {
    if (activeKey.value === key) {
      activeDetail.value = null;
    }
  } finally {
    if (activeKey.value === key) {
      detailLoading.value = false;
    }
  }
}

function isTurnSelected(turnNumber: number): boolean {
  return Boolean(selectedMap.value[activeKey.value]?.has(turnNumber));
}

function toggleTurn(turnNumber: number) {
  if (!activeDetail.value) return;
  const key = convKey(activeDetail.value.source, activeDetail.value.id);
  const current = new Set(selectedMap.value[key] ?? []);
  if (current.has(turnNumber)) current.delete(turnNumber);
  else current.add(turnNumber);
  if (current.size === 0) {
    const next = { ...selectedMap.value };
    delete next[key];
    selectedMap.value = next;
  } else {
    selectedMap.value = { ...selectedMap.value, [key]: current };
  }
}

function submitSelection() {
  const refs: MailReference[] = [];
  for (const [key, turnSet] of Object.entries(selectedMap.value)) {
    if (turnSet.size === 0) continue;
    const [source, conversationId] = key.split("::");
    const meta = allConversations.value.find(
      (c) => c.source === source && c.id === conversationId,
    );
    const title = meta?.title || activeDetail.value?.title || conversationId;
    const turns = Array.from(turnSet).sort((a, b) => a - b);
    refs.push({
      source,
      conversationId,
      title,
      turns,
      summary: meta?.preview.slice(0, 140),
    });
  }
  emit("confirm", refs.slice(0, 12));
}
</script>

<template>
  <AppDialog
    :open="open"
    title="选择历史对话作为参考源"
    :lock-body-scroll="true"
    @close="emit('close')"
  >
    <div style="display: flex; flex-direction: column; gap: 14px; flex: 1 1 auto; min-height: 0">
      <p style="margin: 0; font-size: 13px; color: var(--m3-on-surface-variant)">
        勾选后将附带参考对话索引，目标助手可按需通过档案馆 MCP 读取对应轮次的完整正文。
      </p>

      <div style="display: flex; flex-wrap: wrap; align-items: center; gap: 10px">
        <input
          v-model="searchQuery"
          type="search"
          class="md3e-input md3e-input--pill"
          style="flex: 1 1 200px; min-height: 36px; font-size: 13px"
          placeholder="搜索对话标题或关键字…"
        />
        <div
          v-if="sources.enabledPlugins.value.length > 1"
          class="md3e-connected-group"
          role="group"
          aria-label="按来源筛选"
        >
          <button
            type="button"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': filterSource === 'all' }"
            :aria-pressed="filterSource === 'all'"
            @click="filterSource = 'all'"
          >
            全部
          </button>
          <button
            v-for="plugin in sources.enabledPlugins.value"
            :key="plugin.id"
            type="button"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': filterSource === plugin.id }"
            :aria-pressed="filterSource === plugin.id"
            @click="filterSource = plugin.id"
          >
            {{ plugin.name }}
          </button>
        </div>
      </div>

      <div class="ref-picker-layout">
        <div class="ref-picker-col">
          <button
            v-for="item in filteredConversations"
            :key="convKey(item.source, item.id)"
            type="button"
            class="md3e-selectable"
            :class="{ 'is-selected': activeKey === convKey(item.source, item.id) }"
            style="min-width: 0; width: 100%; flex-shrink: 0; padding: 10px 12px; border-radius: var(--m3-shape-md); display: grid; grid-template-columns: minmax(0, 1fr); gap: 4px"
            @click="selectConversation(item)"
          >
            <div style="display: flex; align-items: center; gap: 8px; min-width: 0">
              <PluginIcon :plugin-id="item.source" :size="15" />
              <strong style="font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
                {{ item.title }}
              </strong>
            </div>
            <span style="font-size: 12px; color: var(--m3-on-surface-variant); overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
              {{ item.preview || "暂无摘要" }}
            </span>
          </button>
          <div
            v-if="filteredConversations.length === 0"
            style="padding: 24px 12px; text-align: center; font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            未找到匹配的历史对话
          </div>
        </div>

        <div class="ref-picker-col">
          <div
            v-if="detailLoading"
            style="padding: 36px 12px; text-align: center; font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            正在读取对话轮次…
          </div>
          <template v-else-if="activeTurns.length > 0">
            <button
              v-for="turn in activeTurns"
              :key="turn.turnNumber"
              type="button"
              role="checkbox"
              :aria-checked="isTurnSelected(turn.turnNumber)"
              class="md3e-selectable"
              :class="{ 'is-selected': isTurnSelected(turn.turnNumber) }"
              style="min-width: 0; width: 100%; flex-shrink: 0; padding: 12px 14px; border-radius: var(--m3-shape-md); display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px"
              @click="toggleTurn(turn.turnNumber)"
            >
              <strong style="font-size: 13px">{{ turn.title }}</strong>
              <span style="font-size: 12.5px; line-height: 1.55; color: var(--m3-on-surface-variant); white-space: pre-wrap; max-height: 112px; overflow: hidden">
                {{ turn.body }}
              </span>
            </button>
          </template>
          <div
            v-else
            style="padding: 36px 12px; text-align: center; font-size: 13px; color: var(--m3-on-surface-variant)"
          >
            请选择左侧对话查看并勾选轮次
          </div>
        </div>
      </div>
    </div>

    <template #actions>
      <span class="md3e-tabular" style="margin-inline-end: auto; font-size: 13px; color: var(--m3-on-surface-variant)">
        已选 {{ totalSelectedTurns }} 个轮次
      </span>
      <button type="button" class="md3e-btn md3e-btn--outlined md3e-btn--sm" @click="emit('close')">
        取消
      </button>
      <button type="button" class="md3e-btn md3e-btn--filled md3e-btn--sm" @click="submitSelection">
        添加到参考源
      </button>
    </template>
  </AppDialog>
</template>
