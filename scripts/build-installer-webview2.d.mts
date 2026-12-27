import type { ProductConfig } from "../shared/product";

export interface InstallerNativeToolsResult {
  svg2pngExePath: string;
  webview2PluginDllPath: string;
  sdkDir: string;
  cacheDir: string;
}

export interface BuildInstallerHtmlBundleOptions {
  rootDir?: string;
  product: ProductConfig;
  outDir: string;
}

export interface BuildInstallerHtmlBundleResult {
  installerHtmlPath: string;
  uninstallerHtmlPath: string;
}

export function ensureInstallerNativeTools(
  rootDir?: string,
): Promise<InstallerNativeToolsResult>;

export function buildInstallerHtmlBundle(
  options: BuildInstallerHtmlBundleOptions,
): BuildInstallerHtmlBundleResult;
