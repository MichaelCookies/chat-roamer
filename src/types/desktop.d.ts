import type {
  ActiveTaskConfirmReply,
  ActiveTaskConfirmRequest,
} from "../../shared/desktop-close";
import type { AppUpdateActionResult, AppUpdateState } from "../../shared/updater";

export interface DesktopDataStorageInfo {
  currentDir: string;
  defaultDir: string;
  isCustom: boolean;
  isPortable: boolean;
}

export interface SetDataDirectoryResult {
  ok: boolean;
  restarted?: boolean;
  error?: string;
}

export type DesktopCloseBehavior = "ask" | "tray" | "quit";

export interface DesktopTraySettings {
  closeBehavior: DesktopCloseBehavior;
  closeToTray: boolean;
  autoLaunch: boolean;
  canAutoLaunch: boolean;
}

export interface ArchiveDesktopBridge {
  isDesktop: boolean;
  platform?: string;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  getDataStorage?: () => Promise<DesktopDataStorageInfo | null>;
  openDataDirectory?: () => Promise<string | null>;
  openDirectoryPath?: (targetDir: string) => Promise<{ ok: boolean; error?: string }>;
  setDataDirectory?: (targetDir: string | null) => Promise<SetDataDirectoryResult>;
  getTraySettings?: () => Promise<DesktopTraySettings | null>;
  setTraySettings?: (patch: {
    closeBehavior?: DesktopCloseBehavior;
    closeToTray?: boolean;
    autoLaunch?: boolean;
  }) => Promise<DesktopTraySettings | null>;
  resolveClosePrompt?: (payload: {
    action: "tray" | "quit" | "cancel";
    remember: boolean;
  }) => Promise<{ ok: boolean }>;
  resolveActiveTaskConfirm?: (payload: ActiveTaskConfirmReply) => Promise<{ ok: boolean }>;
  onActiveTaskConfirmRequested?: (
    listener: (payload: ActiveTaskConfirmRequest) => void,
  ) => () => void;
  onCloseRequested?: (
    listener: (payload: { runningTaskCount: number }) => void,
  ) => () => void;
  restartApp?: () => Promise<void>;
  notifyWhenUnfocused?: (payload: {
    title: string;
    body: string;
  }) => Promise<{ ok: boolean; shown: boolean }>;
  openExternal?: (url: string) => Promise<{ ok: boolean; error?: string }>;
  exportPdf?: (payload?: {
    title?: string;
    suggestedFilename?: string;
    html?: string;
  }) => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    filename?: string;
    error?: string;
  }>;
  revealLastExportedPdf?: () => Promise<{ ok: boolean; error?: string }>;
  setTitleBarOverlay?: (opts: {
    color: string;
    symbolColor: string;
    height?: number;
  }) => Promise<void>;
  getUpdateState?: () => Promise<AppUpdateState | null>;
  checkForUpdates?: () => Promise<AppUpdateActionResult>;
  downloadUpdate?: () => Promise<AppUpdateActionResult>;
  installUpdateNow?: () => Promise<AppUpdateActionResult>;
  setReceivePrerelease?: (enabled: boolean) => Promise<AppUpdateActionResult>;
  onUpdateStateChanged?: (listener: (state: AppUpdateState) => void) => () => void;
}

declare global {
  const __ROAMER_HAS_UPDATER__: boolean;
  interface Window {
    archiveDesktop?: ArchiveDesktopBridge;
  }
}

export {};
