import { computed, reactive, ref } from "vue";
import {
  exportConversationToPlainText,
  sanitizeExportBasename,
  type SharedExportContentOptions,
} from "../../shared/conversation-export";
import type {
  ConversationDetail,
  ExporterOptionSpec,
  ExporterPluginSummary,
  SourcePluginSummary,
} from "../../shared/types";
import { runExporterPlugin } from "../lib/api";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import { useAppToasts } from "./useAppToasts";

export const SHARED_EXPORT_OPTION_SPECS: ReadonlyArray<{
  key: keyof SharedExportContentOptions;
  label: string;
}> = [
  { key: "includeThoughts", label: "包含思考过程" },
  { key: "includeGrounding", label: "包含联网溯源" },
  { key: "includeMetadata", label: "包含模型与时间元信息" },
];

export const SHARED_EXPORT_OPTION_KEYS = new Set<string>(
  SHARED_EXPORT_OPTION_SPECS.map((o) => o.key),
);

type PdfExportHandler = (
  options: SharedExportContentOptions,
  targetDetail?: ConversationDetail,
) => Promise<void> | void;

const currentDetail = ref<ConversationDetail | null>(null);
const currentSourceId = ref("");
const currentPlugin = ref<SourcePluginSummary | undefined>(undefined);
const currentActiveTurn = ref(1);
const headerScrolledOut = ref(false);
const selectiveDialogOpen = ref(false);
const exportBusy = ref(false);
const pdfExporting = ref(false);
const exportError = ref("");
let pdfHandler: PdfExportHandler | null = null;

const sharedExportOptions = reactive<SharedExportContentOptions>({
  includeThoughts: true,
  includeGrounding: true,
  includeMetadata: true,
});
const exporterOptions = reactive<Record<string, Record<string, boolean>>>({});

function triggerBlobDownload(content: string, mimeType: string, filename: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function useReaderExport() {
  const sources = useSourcesStore();
  const { pushToast } = useAppToasts();

  const canExport = computed(() => Boolean(currentDetail.value));
  const isAnyExportBusy = computed(() => exportBusy.value || pdfExporting.value);

  function syncContext(ctx: {
    detail: ConversationDetail | null;
    sourceId: string;
    activePlugin?: SourcePluginSummary;
    activeTurn: number;
    headerScrolledOut: boolean;
    pdfExporting: boolean;
    onExportPdf: PdfExportHandler | null;
  }): void {
    const switched = currentDetail.value?.id !== ctx.detail?.id;
    currentDetail.value = ctx.detail;
    currentSourceId.value = ctx.sourceId;
    currentPlugin.value = ctx.activePlugin;
    currentActiveTurn.value = ctx.activeTurn;
    headerScrolledOut.value = ctx.headerScrolledOut;
    pdfExporting.value = ctx.pdfExporting;
    pdfHandler = ctx.onExportPdf;
    if (switched) {
      exportError.value = "";
      selectiveDialogOpen.value = false;
    }
  }

  function resetContext(): void {
    currentDetail.value = null;
    currentSourceId.value = "";
    currentPlugin.value = undefined;
    currentActiveTurn.value = 1;
    headerScrolledOut.value = false;
    selectiveDialogOpen.value = false;
    pdfExporting.value = false;
    exportError.value = "";
    pdfHandler = null;
  }

  function ensureExporterOptionDefaults(exporter: ExporterPluginSummary): Record<string, boolean> {
    let state = exporterOptions[exporter.id];
    if (!state) {
      state = {};
      exporterOptions[exporter.id] = state;
    }
    for (const opt of exporter.exporterSpec.options ?? []) {
      if (typeof state[opt.key] !== "boolean") state[opt.key] = opt.defaultValue;
    }
    return state;
  }

  function getExporterOption(exporter: ExporterPluginSummary, opt: ExporterOptionSpec): boolean {
    return ensureExporterOptionDefaults(exporter)[opt.key] ?? opt.defaultValue;
  }

  function toggleExporterOption(exporter: ExporterPluginSummary, opt: ExporterOptionSpec): void {
    const state = ensureExporterOptionDefaults(exporter);
    state[opt.key] = !(state[opt.key] ?? opt.defaultValue);
  }

  function toggleSharedExportOption(key: keyof SharedExportContentOptions): void {
    sharedExportOptions[key] = !sharedExportOptions[key];
  }

  function buildResolvedPluginOptions(exporter: ExporterPluginSummary): Record<string, boolean> {
    const defaults = ensureExporterOptionDefaults(exporter);
    const options: Record<string, boolean> = {};
    for (const opt of exporter.exporterSpec.options ?? []) {
      if (opt.key in sharedExportOptions) {
        options[opt.key] = Boolean(sharedExportOptions[opt.key as keyof SharedExportContentOptions]);
      } else {
        options[opt.key] = Boolean(defaults[opt.key] ?? opt.defaultValue);
      }
    }
    return options;
  }

  async function executeExporter(
    exporter: ExporterPluginSummary,
    targetDetail?: ConversationDetail,
    filenameSuffix?: string,
  ): Promise<boolean> {
    const base = targetDetail ?? currentDetail.value;
    if (!base || exportBusy.value) return false;
    exportBusy.value = true;
    exportError.value = "";
    const options = buildResolvedPluginOptions(exporter);
    try {
      const useInlineDetail =
        Boolean(targetDetail) || sources.isLocalOverlay(base.source, base.id);
      const payload = useInlineDetail
        ? { detail: base, options }
        : { source: base.source, conversationId: base.id, options };
      const result = await runExporterPlugin(exporter.id, payload);
      const filename = filenameSuffix
        ? `${sanitizeExportBasename(base.title, filenameSuffix)}${exporter.exporterSpec.fileExtension}`
        : result.suggestedFilename;
      triggerBlobDownload(result.content, result.mimeType, filename);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "导出失败";
      exportError.value = msg;
      pushToast({ tone: "error", title: "导出失败", detail: msg });
      return false;
    } finally {
      exportBusy.value = false;
    }
  }

  function downloadPlainText(
    targetDetail?: ConversationDetail,
    filenameSuffix?: string,
  ): boolean {
    const base = targetDetail ?? currentDetail.value;
    if (!base) return false;
    const res = exportConversationToPlainText(base, sharedExportOptions, {
      sourceLabel: currentPlugin.value?.name || base.source,
      filenameSuffix,
    });
    triggerBlobDownload(res.content, res.mimeType, res.suggestedFilename);
    return true;
  }

  async function copyPlainText(targetDetail?: ConversationDetail): Promise<boolean> {
    const base = targetDetail ?? currentDetail.value;
    if (!base) return false;
    const res = exportConversationToPlainText(base, sharedExportOptions, {
      sourceLabel: currentPlugin.value?.name || base.source,
    });
    await writeClipboard(res.content);
    pushToast({
      tone: "success",
      title: targetDetail ? "已复制所选对话文本" : "已复制全部对话文本",
      detail: `共 ${base.stats.turnCount} 轮`,
    });
    return true;
  }

  async function triggerPdfExport(targetDetail?: ConversationDetail): Promise<void> {
    if (!currentDetail.value || !pdfHandler) return;
    await pdfHandler({ ...sharedExportOptions }, targetDetail);
  }

  function openSelectiveExport(): void {
    if (!currentDetail.value) return;
    if (sources.state.packages.length === 0) void sources.loadPackages();
    selectiveDialogOpen.value = true;
  }

  return {
    currentDetail,
    currentSourceId,
    currentPlugin,
    currentActiveTurn,
    headerScrolledOut,
    selectiveDialogOpen,
    exportBusy,
    pdfExporting,
    isAnyExportBusy,
    exportError,
    canExport,
    sharedExportOptions,
    syncContext,
    resetContext,
    getExporterOption,
    toggleExporterOption,
    toggleSharedExportOption,
    executeExporter,
    downloadPlainText,
    copyPlainText,
    triggerPdfExport,
    openSelectiveExport,
  };
}
