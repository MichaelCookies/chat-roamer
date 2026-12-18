import { reactive } from "vue";

export interface OverviewHeaderState {
  activeCount: number;
  totalTurns: number;
  totalTokens: number;
  archiveDir: string;
  rootDir: string;
  hasAnalytics: boolean;
  analyticsOpen: boolean;
  refreshing: boolean;
  onToggleAnalytics: (() => void) | null;
  onOpenDir: (() => void) | null;
}

export interface ReaderHeaderState {
  title: string;
  titleVisible: boolean;
  onScrollTop: (() => void) | null;
}

const overviewState = reactive<OverviewHeaderState>({
  activeCount: 0,
  totalTurns: 0,
  totalTokens: 0,
  archiveDir: "",
  rootDir: "",
  hasAnalytics: false,
  analyticsOpen: false,
  refreshing: false,
  onToggleAnalytics: null,
  onOpenDir: null,
});

const readerState = reactive<ReaderHeaderState>({
  title: "",
  titleVisible: false,
  onScrollTop: null,
});

export function useHeaderContext() {
  function setOverviewHeader(patch: Partial<OverviewHeaderState>) {
    Object.assign(overviewState, patch);
  }

  function resetOverviewHeader() {
    overviewState.activeCount = 0;
    overviewState.totalTurns = 0;
    overviewState.totalTokens = 0;
    overviewState.archiveDir = "";
    overviewState.rootDir = "";
    overviewState.hasAnalytics = false;
    overviewState.analyticsOpen = false;
    overviewState.refreshing = false;
    overviewState.onToggleAnalytics = null;
    overviewState.onOpenDir = null;
  }

  function setReaderHeader(patch: Partial<ReaderHeaderState>) {
    Object.assign(readerState, patch);
  }

  function resetReaderHeader() {
    readerState.title = "";
    readerState.titleVisible = false;
    readerState.onScrollTop = null;
  }

  return {
    overviewState,
    readerState,
    setOverviewHeader,
    resetOverviewHeader,
    setReaderHeader,
    resetReaderHeader,
  };
}
