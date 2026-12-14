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

export interface ArchiveDesktopBridge {
  isDesktop: boolean;
  platform?: string;
  pickDirectory(defaultPath?: string): Promise<string | null>;
  getDataStorage?: () => Promise<DesktopDataStorageInfo | null>;
  openDataDirectory?: () => Promise<string | null>;
  setDataDirectory?: (targetDir: string | null) => Promise<SetDataDirectoryResult>;
  restartApp?: () => Promise<void>;
  setTitleBarOverlay?: (opts: {
    color: string;
    symbolColor: string;
    height?: number;
  }) => Promise<void>;
}

declare global {
  interface Window {
    archiveDesktop?: ArchiveDesktopBridge;
  }
}

export {};
