<script setup lang="ts">
import { computed, inject, ref, watch } from "vue";
import type { ExporterOptionSpec, ExporterPluginSummary } from "../../../shared/types";
import {
  SHARED_EXPORT_OPTION_KEYS,
  SHARED_EXPORT_OPTION_SPECS,
  useReaderExport,
} from "../../composables/useReaderExport";
import { useSourcesStore } from "../../stores/sources";
import { UiAvatar, UiButton, UiFlyout, UiIcon, UiMenuItem } from "../ui";

const props = withDefaults(
  defineProps<{
    align?: "start" | "end";
    compact?: boolean;
  }>(),
  {
    align: "end",
    compact: false,
  },
);

const sources = useSourcesStore();
const readerExport = useReaderExport();
const openPluginsDialog = inject<() => void>("openPluginsDialog", () => {});

const menuOpen = ref(false);

const surfacePosStyle = computed(() =>
  props.align === "start"
    ? { left: "0", top: "calc(100% + 6px)", minWidth: "256px" }
    : { right: "0", top: "calc(100% + 6px)", minWidth: "256px" },
);

function extraOptionsForExporter(exporter: ExporterPluginSummary): ExporterOptionSpec[] {
  return (exporter.exporterSpec.options ?? []).filter(
    (opt) => !SHARED_EXPORT_OPTION_KEYS.has(opt.key),
  );
}

const extraExporterOptionGroups = computed(() =>
  sources.exporters.value
    .map((exporter) => ({
      exporter,
      options: extraOptionsForExporter(exporter),
    }))
    .filter((group) => group.options.length > 0),
);

function toggleMenu(): void {
  menuOpen.value = !menuOpen.value;
  if (menuOpen.value && sources.state.packages.length === 0) {
    void sources.loadPackages();
  }
}

async function handleFullPluginExport(exporter: ExporterPluginSummary): Promise<void> {
  const ok = await readerExport.executeExporter(exporter);
  if (ok) menuOpen.value = false;
}

function handleFullTxtExport(): void {
  if (readerExport.downloadPlainText()) {
    menuOpen.value = false;
  }
}

async function handleFullCopy(): Promise<void> {
  if (await readerExport.copyPlainText()) {
    menuOpen.value = false;
  }
}

function handleFullPdfExport(): void {
  menuOpen.value = false;
  void readerExport.triggerPdfExport();
}

function handleOpenSelective(): void {
  menuOpen.value = false;
  readerExport.openSelectiveExport();
}

watch(
  () => readerExport.currentDetail.value?.id,
  () => {
    menuOpen.value = false;
  },
);
</script>

<template>
  <UiFlyout
    :open="menuOpen"
    direction="down"
    :align="align"
    class="reader-export-flyout"
    :surface-style="surfacePosStyle"
    @close="menuOpen = false"
  >
    <template #anchor>
      <UiButton
        variant="ghost"
        tone="primary"
        :size="compact ? 'sm' : undefined"
        class="reader-export-trigger"
        data-export-trigger="1"
        :disabled="readerExport.isAnyExportBusy.value"
        :aria-expanded="menuOpen"
        aria-haspopup="menu"
        @click="toggleMenu"
      >
        <UiIcon name="download" :size="15" />
        <span>{{ readerExport.isAnyExportBusy.value ? "导出中…" : "导出" }}</span>
      </UiButton>
    </template>

    <div class="md3e-menu-group">全部文本导出</div>
    <UiMenuItem
      v-for="exporter in sources.exporters.value"
      :key="exporter.id"
      :disabled="readerExport.isAnyExportBusy.value"
      @click="handleFullPluginExport(exporter)"
    >
      <UiAvatar kind="plugin" :plugin-id="exporter.id" :size="16" />
      <span>{{ exporter.exporterSpec.label }}</span>
    </UiMenuItem>
    <UiMenuItem
      :disabled="readerExport.isAnyExportBusy.value"
      @click="handleFullTxtExport"
    >
      <UiIcon name="document" :size="15" />
      <span>导出纯文本 (.txt)</span>
    </UiMenuItem>
    <UiMenuItem
      :disabled="readerExport.isAnyExportBusy.value"
      @click="handleFullCopy"
    >
      <UiIcon name="copy" :size="15" />
      <span>复制全部文本</span>
    </UiMenuItem>
    <UiMenuItem
      :disabled="readerExport.isAnyExportBusy.value"
      @click="handleFullPdfExport"
    >
      <UiIcon name="document" :size="15" />
      <span>导出 PDF (.pdf)</span>
    </UiMenuItem>

    <div class="md3e-menu-divider" />
    <UiMenuItem
      class="reader-export-selective-item"
      :disabled="readerExport.isAnyExportBusy.value"
      @click="handleOpenSelective"
    >
      <UiIcon name="tasks" :size="15" />
      <span>选择指定轮次 / 文本导出…</span>
    </UiMenuItem>

    <div class="md3e-menu-divider" />
    <div class="md3e-menu-group">导出选项</div>
    <UiMenuItem
      v-for="opt in SHARED_EXPORT_OPTION_SPECS"
      :key="opt.key"
      role="menuitemcheckbox"
      :checked="readerExport.sharedExportOptions[opt.key]"
      :disabled="readerExport.isAnyExportBusy.value"
      @click.stop="readerExport.toggleSharedExportOption(opt.key)"
    >
      <span>{{ opt.label }}</span>
    </UiMenuItem>

    <template v-for="group in extraExporterOptionGroups" :key="`extra-${group.exporter.id}`">
      <div class="md3e-menu-divider" />
      <div class="md3e-menu-group">{{ group.exporter.name }} 选项</div>
      <UiMenuItem
        v-for="opt in group.options"
        :key="`${group.exporter.id}:${opt.key}`"
        role="menuitemcheckbox"
        :checked="readerExport.getExporterOption(group.exporter, opt)"
        :disabled="readerExport.isAnyExportBusy.value"
        @click.stop="readerExport.toggleExporterOption(group.exporter, opt)"
      >
        <span>{{ opt.label }}</span>
      </UiMenuItem>
    </template>

    <div class="md3e-menu-divider" />
    <UiMenuItem @click="menuOpen = false; openPluginsDialog()">
      <UiIcon name="puzzle" :size="15" />
      <span>管理导出格式插件…</span>
    </UiMenuItem>
  </UiFlyout>
</template>
