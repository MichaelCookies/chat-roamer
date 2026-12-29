export type ProductUpdateConfig =
  | {
      provider: "github";
      owner: string;
      repo: string;
      allowPrereleaseChannel?: boolean;
    }
  | {
      provider: "generic";
      url: string;
      allowPrereleaseChannel?: boolean;
    };

export interface ProductConfig {
  appId: string;
  packageName: string;
  productName: string;
  englishName: string;
  artifactPrefix: string;
  dataFolderName: string;
  description: string;
  author: string;
  copyrightYear: string;
  version: string;
  logo?: string;
  logoUrl?: string;
  repositoryUrl: string;
  themeRepositoryUrl?: string;
  releaseFeedUrl?: string;
  update?: ProductUpdateConfig;
  displayVersion?: string;
  gitCommit?: string | null;
  gitBranch?: string | null;
  gitDirty?: boolean;
  buildTime?: string;
  bundledPlugins?: string[];
  bundledThemes?: string[];
  defaultStyle?: string;
  defaultStyleName?: string;
  defaultThemeId?: string;
}

export const DEFAULT_PRODUCT_CONFIG: ProductConfig = {
  appId: "com.michaelcookies.chatroamer",
  packageName: "chat-roamer",
  productName: "会话漫游机",
  englishName: "ChatRoamer",
  artifactPrefix: "ChatRoamer",
  dataFolderName: "ChatRoamer",
  description: "本地多源 AI 会话记忆库与跨助手漫游协作桌面端",
  author: "Michael Cookies",
  copyrightYear: "2026",
  version: "2.0.0-beta2",
  logo: "public/logo.svg",
  defaultStyle: "winui3",
  defaultStyleName: "WinUI3",
  defaultThemeId: "winui-blue",
  repositoryUrl: "https://github.com/MichaelCookies/chat-roamer",
};

declare const __ROAMER_PRODUCT__: ProductConfig | undefined;
declare const __ROAMER_HAS_UPDATER__: boolean | undefined;

export function isUpdaterFeatureBuilt(product: ProductConfig = getProductConfig()): boolean {
  if (typeof __ROAMER_HAS_UPDATER__ !== "undefined") {
    return Boolean(__ROAMER_HAS_UPDATER__);
  }
  return Boolean(product.update);
}

export function getProductConfig(): ProductConfig {
  const compiled = typeof __ROAMER_PRODUCT__ !== "undefined" ? __ROAMER_PRODUCT__ : undefined;
  const runtime = (globalThis as { __ROAMER_PRODUCT_RUNTIME__?: Partial<ProductConfig> })
    .__ROAMER_PRODUCT_RUNTIME__;
  return {
    ...DEFAULT_PRODUCT_CONFIG,
    ...(compiled ?? {}),
    ...(runtime ?? {}),
  };
}

export const PRODUCT: ProductConfig = getProductConfig();

// 裸发行版不携带主题文件；由发行配置指定直链，或从同版本发布附件下载。
export function resolveDefaultThemeDownload(product: ProductConfig = getProductConfig()): string {
  const custom = product.themeRepositoryUrl?.trim();
  if (custom) return custom;
  const repo = product.repositoryUrl.trim().replace(/\/+$/, "");
  const id = product.defaultStyle;
  if (!id || !/^https:\/\/github\.com\/[^/]+\/[^/]+$/i.test(repo)) return "";
  return `${repo}/releases/download/v${encodeURIComponent(product.version)}/${encodeURIComponent(id)}.zip`;
}

export function formatProductCopyright(product: ProductConfig = getProductConfig()): string {
  return `©${product.author}, ${product.copyrightYear}`;
}

export function formatProductDisplayVersion(product: ProductConfig = getProductConfig()): string {
  return product.displayVersion?.trim() || product.version;
}

export function resolveProductLogoUrl(product: ProductConfig = getProductConfig()): string {
  return product.logoUrl?.trim() || "/logo.svg";
}
