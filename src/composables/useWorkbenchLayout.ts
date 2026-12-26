import { computed, ref } from "vue";
import {
  resolvePluginWorkbench,
  type ResolvedPluginWorkbench,
  type SourcePluginSummary,
} from "../../shared/types";

const MASTER_OPEN_KEY = "chat-roamer.workbench.master-open";

function readInitialMasterPref(): boolean | null {
  try {
    const raw = localStorage.getItem(MASTER_OPEN_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore storage restriction
  }
  return null;
}

export interface PinnedReferenceTarget {
  sourceId: string;
  conversationId: string;
  title?: string;
}

const userMasterPref = ref<boolean | null>(readInitialMasterPref());
const pinnedReference = ref<PinnedReferenceTarget | null>(null);

export function useWorkbenchLayout() {
  function resolveWorkbench(plugin?: SourcePluginSummary | null): ResolvedPluginWorkbench {
    return resolvePluginWorkbench(plugin?.workbench);
  }

  function isMasterPaneOpen(
    plugin: SourcePluginSummary | undefined | null,
    isReaderRoute: boolean,
    viewportWidth: number,
  ): boolean {
    // 总览路由本身即全屏会话与统计工作台，仅在进入阅读路由时展开主从快切会话栏，避免同屏双会话列表
    if (!plugin || !plugin.enabled || !isReaderRoute) return false;
    const wb = resolveWorkbench(plugin);
    if (viewportWidth < 1100) {
      return userMasterPref.value === true;
    }
    if (userMasterPref.value !== null) {
      return userMasterPref.value;
    }
    return wb.defaultMasterPaneOpen;
  }

  function setMasterPaneOpen(next: boolean): void {
    userMasterPref.value = next;
    try {
      localStorage.setItem(MASTER_OPEN_KEY, next ? "1" : "0");
    } catch {
      // ignore storage restriction
    }
  }

  function toggleMasterPane(currentEffective: boolean): void {
    setMasterPaneOpen(!currentEffective);
  }

  function pinReference(target: PinnedReferenceTarget): void {
    pinnedReference.value = { ...target };
  }

  function clearPinnedReference(): void {
    pinnedReference.value = null;
  }

  const hasPinnedReference = computed(() => Boolean(pinnedReference.value));

  return {
    userMasterPref,
    pinnedReference,
    hasPinnedReference,
    resolveWorkbench,
    isMasterPaneOpen,
    setMasterPaneOpen,
    toggleMasterPane,
    pinReference,
    clearPinnedReference,
  };
}
