export const ROAMER_SCHEME: "roamer";
export const ROAMER_HOST: "app";
export const ROAMER_APP_ORIGIN_URL: "roamer://app";
export const DESKTOP_AUTH_HEADER: "x-roamer-desktop-token";
export const ROAMER_MIME_TYPES: Record<string, string>;

export interface RoamerStaticAssetResult {
  status: number;
  headers: Record<string, string>;
  body?: Buffer;
  bodyText?: string;
  filePath?: string;
}

export function isCanonicalRoamerAppUrl(rawUrl: unknown): boolean;

export function resolveRoamerStaticAsset(
  clientDistDir: string,
  method: string,
  rawPathname: string,
): Promise<RoamerStaticAssetResult>;

export function buildProxiedApiHeaders(
  incomingHeaders: Record<string, string | undefined> | null | undefined,
  desktopAuthToken: string,
): Record<string, string>;

export function filterProxiedResponseHeaders(
  upstreamHeaders: { forEach: (cb: (value: string, key: string) => void) => void } | null | undefined,
): Record<string, string>;

export function sanitizeMigratedLocalStorage(
  rawEntries: unknown,
  existingTargetKeys?: Set<string> | string[],
): Record<string, string>;

export interface NormalizedDesktopPrefsRecord {
  closeBehavior: "ask" | "tray" | "quit";
  closeBehaviorConfigured: boolean;
  closeToTray: boolean;
  autoLaunch: boolean;
  localStorageMigrated: boolean;
  receivePrerelease: boolean | null;
}

export function normalizeDesktopPrefsRecord(raw: unknown): NormalizedDesktopPrefsRecord;

export function mergeDesktopPrefsPatch(
  prevRecord: unknown,
  patch: {
    closeBehavior?: "ask" | "tray" | "quit";
    closeBehaviorConfigured?: boolean;
    closeToTray?: boolean;
    autoLaunch?: boolean;
    localStorageMigrated?: boolean;
    receivePrerelease?: boolean | null;
  } | null | undefined,
): NormalizedDesktopPrefsRecord;

export function shouldResetCloseListenerOnNavigation(
  nav: { isMainFrame?: boolean; isInPlace?: boolean } | null | undefined,
): boolean;

export function sanitizeExportPdfFilename(
  rawTitle: unknown,
  fallbackBase?: string,
): string;
