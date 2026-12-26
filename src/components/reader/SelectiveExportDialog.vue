<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  extractExportTurns,
  sliceConversationDetailForExport,
  type ExportRoleScope,
} from "../../../shared/conversation-export";
import type { ExporterPluginSummary } from "../../../shared/types";
import { useReaderExport } from "../../composables/useReaderExport";
import { useSourcesStore } from "../../stores/sources";
import {
  UiAlert,
  UiBadge,
  UiButton,
  UiCard,
  UiChip,
  UiDialog,
  UiIcon,
  UiSegmented,
} from "../ui";

const sources = useSourcesStore();
const readerExport = useReaderExport();

const roleScope = ref<ExportRoleScope>("all");
const selectedTurns = ref<Set<number>>(new Set());
const lastClickedIndex = ref<number | null>(null);
const copiedNotice = ref(false);
let copyTimer: ReturnType<typeof setTimeout> | null = null;

const detail = computed(() => readerExport.currentDetail.value);
const turns = computed(() => (detail.value ? extractExportTurns(detail.value) : []));
const hasAnyThoughts = computed(() => (detail.value?.stats.thoughtCount ?? 0) > 0);
const hasAnyGrounding = computed(() => (detail.value?.stats.groundingCount ?? 0) > 0);

const slicedDetail = computed(() => {
  if (!detail.value) return null;
  return sliceConversationDetailForExport(detail.value, {
    turns: selectedTurns.value,
    roleScope: roleScope.value,
  });
});

const selectedMessageCount = computed(() => slicedDetail.value?.messages.length ?? 0);
const canExecute = computed(
  () =>
    selectedTurns.value.size > 0 &&
    selectedMessageCount.value > 0 &&
    !readerExport.isAnyExportBusy.value,
);

const exportSuffix = computed(() => {
  const total = turns.value.length;
  const picked = Array.from(selectedTurns.value).sort((a, b) => a - b);
  const roleTag =
    roleScope.value === "model" ? "仅回复" : roleScope.value === "user" ? "仅提问" : "";
  if (picked.length === total) return roleTag;
  if (picked.length === 1) return roleTag ? `第${picked[0]}轮-${roleTag}` : `第${picked[0]}轮`;
  return roleTag
    ? `第${picked[0]}至${picked[picked.length - 1]}轮等${picked.length}轮-${roleTag}`
    : `节选${picked.length}轮`;
});

watch(
  () => readerExport.selectiveDialogOpen.value,
  async (isOpen) => {
    if (!isOpen || !detail.value) return;
    roleScope.value = "all";
    copiedNotice.value = false;
    lastClickedIndex.value = null;
    const allTurns = turns.value;
    const activeTurn = readerExport.currentActiveTurn.value;
    if (allTurns.length <= 1) {
      selectedTurns.value = new Set(allTurns.map((t) => t.turnNumber));
    } else if (allTurns.some((t) => t.turnNumber === activeTurn)) {
      selectedTurns.value = new Set([activeTurn]);
    } else if (allTurns[0]) {
      selectedTurns.value = new Set([allTurns[0].turnNumber]);
    }
    await nextTick();
    document
      .querySelector<HTMLElement>(".selective-export-card.is-selected")
      ?.scrollIntoView({ block: "nearest" });
  },
);

function selectAllTurns(): void {
  selectedTurns.value = new Set(turns.value.map((t) => t.turnNumber));
}

function selectOnlyCurrentTurn(): void {
  const cur = readerExport.currentActiveTurn.value;
  if (turns.value.some((t) => t.turnNumber === cur)) {
    selectedTurns.value = new Set([cur]);
  }
}

function clearTurns(): void {
  selectedTurns.value = new Set();
  lastClickedIndex.value = null;
}

function handleTurnClick(turnNumber: number, index: number, event: MouseEvent): void {
  const next = new Set(selectedTurns.value);
  if (event.shiftKey && lastClickedIndex.value !== null) {
    const start = Math.min(lastClickedIndex.value, index);
    const end = Math.max(lastClickedIndex.value, index);
    const targetState = !next.has(turnNumber) || next.size <= 1;
    for (let i = start; i <= end; i += 1) {
      const t = turns.value[i];
      if (!t) continue;
      if (targetState) next.add(t.turnNumber);
      else next.delete(t.turnNumber);
    }
  } else if (next.has(turnNumber)) {
    next.delete(turnNumber);
  } else {
    next.add(turnNumber);
  }
  selectedTurns.value = next;
  lastClickedIndex.value = index;
}

function closeDialog(): void {
  readerExport.selectiveDialogOpen.value = false;
}

function shortExporterBtnLabel(exporter: ExporterPluginSummary): string {
  const ext = exporter.exporterSpec.fileExtension || "";
  return ext ? `导出 ${ext}` : exporter.exporterSpec.label;
}

async function handleCopySelected(): Promise<void> {
  if (!slicedDetail.value || !canExecute.value) return;
  const ok = await readerExport.copyPlainText(slicedDetail.value);
  if (ok) {
    copiedNotice.value = true;
    if (copyTimer) clearTimeout(copyTimer);
    copyTimer = setTimeout(() => {
      copiedNotice.value = false;
    }, 1800);
  }
}

function handleDownloadSelectedTxt(): void {
  if (!slicedDetail.value || !canExecute.value) return;
  if (readerExport.downloadPlainText(slicedDetail.value, exportSuffix.value)) {
    closeDialog();
  }
}

function handleExportSelectedPdf(): void {
  if (!slicedDetail.value || !canExecute.value) return;
  const target = slicedDetail.value;
  closeDialog();
  void readerExport.triggerPdfExport(target);
}

async function handleRunSelectedExporter(exporter: ExporterPluginSummary): Promise<void> {
  if (!slicedDetail.value || !canExecute.value) return;
  const ok = await readerExport.executeExporter(exporter, slicedDetail.value, exportSuffix.value);
  if (ok) closeDialog();
}
</script>

<template>
  <UiDialog
    :open="readerExport.selectiveDialogOpen.value"
    title="选择指定轮次或文本导出"
    :lock-body-scroll="true"
    @close="closeDialog"
  >
    <div class="selective-export-stack">
      <div class="selective-export-toolbar">
        <UiSegmented size="sm" label="导出角色范围">
          <UiButton
            variant="segment"
            size="sm"
            :active="roleScope === 'all'"
            :aria-pressed="roleScope === 'all'"
            @click="roleScope = 'all'"
          >
            问答全含
          </UiButton>
          <UiButton
            variant="segment"
            size="sm"
            :active="roleScope === 'model'"
            :aria-pressed="roleScope === 'model'"
            @click="roleScope = 'model'"
          >
            仅 AI 回复
          </UiButton>
          <UiButton
            variant="segment"
            size="sm"
            :active="roleScope === 'user'"
            :aria-pressed="roleScope === 'user'"
            @click="roleScope = 'user'"
          >
            仅我的提问
          </UiButton>
        </UiSegmented>

        <div class="selective-export-quick-btns">
          <UiButton variant="ghost" size="sm" @click="selectAllTurns">
            全选 ({{ turns.length }})
          </UiButton>
          <UiButton
            v-if="turns.length > 1"
            variant="ghost"
            size="sm"
            class="md3e-tabular"
            @click="selectOnlyCurrentTurn"
          >
            仅第 {{ readerExport.currentActiveTurn.value }} 轮
          </UiButton>
          <UiButton
            variant="ghost"
            size="sm"
            :disabled="selectedTurns.size === 0"
            @click="clearTurns"
          >
            清空
          </UiButton>
        </div>
      </div>

      <div class="selective-export-options">
        <UiChip
          v-if="hasAnyThoughts"
          :active="readerExport.sharedExportOptions.includeThoughts"
          @click="readerExport.toggleSharedExportOption('includeThoughts')"
        >
          含思考过程
        </UiChip>
        <UiChip
          v-if="hasAnyGrounding"
          :active="readerExport.sharedExportOptions.includeGrounding"
          @click="readerExport.toggleSharedExportOption('includeGrounding')"
        >
          含联网溯源
        </UiChip>
        <UiChip
          :active="readerExport.sharedExportOptions.includeMetadata"
          @click="readerExport.toggleSharedExportOption('includeMetadata')"
        >
          含模型与时间元信息
        </UiChip>
        <span class="selective-export-hint">点击卡片多选，按住 Shift 可连选区间</span>
      </div>

      <UiAlert
        v-if="selectedTurns.size > 0 && selectedMessageCount === 0"
        tone="warning"
      >
        所选轮次在当前角色筛选下没有可导出的消息，请调整角色范围或轮次。
      </UiAlert>

      <div class="selective-export-list" role="group" aria-label="对话轮次选择列表">
        <UiCard
          v-for="(turn, idx) in turns"
          :key="turn.turnNumber"
          as="button"
          shape="md"
          selectable
          :selected="selectedTurns.has(turn.turnNumber)"
          role="checkbox"
          :aria-checked="selectedTurns.has(turn.turnNumber)"
          class="selective-export-card"
          @click="handleTurnClick(turn.turnNumber, idx, $event)"
        >
          <div class="selective-export-card-head">
            <span class="selective-export-turn-num md3e-tabular">
              第 {{ turn.turnNumber }} 轮
            </span>
            <UiBadge
              v-if="selectedTurns.has(turn.turnNumber)"
              tone="primary"
              shape="soft"
            >
              已选
            </UiBadge>
          </div>

          <p
            v-if="roleScope !== 'model' && turn.userSnippet"
            class="selective-export-line"
          >
            <strong class="selective-export-role">提问：</strong>{{ turn.userSnippet }}
          </p>
          <p
            v-if="roleScope !== 'user' && turn.modelSnippet"
            class="selective-export-line is-reply"
          >
            <strong class="selective-export-role">回复：</strong>{{ turn.modelSnippet }}
          </p>
        </UiCard>
      </div>
    </div>

    <template #actions>
      <span class="selective-export-count md3e-tabular">
        已选 {{ selectedTurns.size }} / {{ turns.length }} 轮
      </span>

      <UiButton
        variant="ghost"
        size="sm"
        :disabled="!canExecute"
        @click="handleCopySelected"
      >
        <UiIcon :name="copiedNotice ? 'check' : 'copy'" :size="15" />
        <span>{{ copiedNotice ? "已复制" : "复制文本" }}</span>
      </UiButton>
      <UiButton
        variant="tonal"
        size="sm"
        :disabled="!canExecute"
        @click="handleDownloadSelectedTxt"
      >
        <span>导出 .txt</span>
      </UiButton>
      <UiButton
        variant="tonal"
        size="sm"
        :disabled="!canExecute"
        @click="handleExportSelectedPdf"
      >
        <span>导出 .pdf</span>
      </UiButton>
      <UiButton
        v-for="exporter in sources.exporters.value"
        :key="exporter.id"
        variant="filled"
        size="sm"
        :disabled="!canExecute"
        @click="handleRunSelectedExporter(exporter)"
      >
        <UiIcon name="download" :size="15" />
        <span>{{ shortExporterBtnLabel(exporter) }}</span>
      </UiButton>
    </template>
  </UiDialog>
</template>
