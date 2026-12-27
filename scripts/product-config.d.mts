import type { ProductConfig } from "../shared/product";

export interface ProductCliOptions {
  profile: string;
  configPath: string;
  dataFolder: string;
  outDir: string;
  versionMeta: "auto" | "none";
  shareData: boolean;
  isolateData: boolean;
  select: boolean;
  noPrompt: boolean;
  release: boolean;
  clean: boolean;
  cleanRelease: boolean;
  cleanAll: boolean;
  keepRelease: boolean;
}

export interface ProductBuildCleanupResult {
  action: "clean-all" | "clean" | "clean-release" | "none";
  removed: string[];
}

export interface ProductProfileSummary {
  id: string;
  filePath: string;
  isLocal: boolean;
  productName: string;
  dataFolderName: string;
  artifactPrefix: string;
}

export interface ProductBuildPaths {
  outRoot: string;
  relOutRoot: string;
  distDir: string;
  relDistDir: string;
  releaseDir: string;
  relReleaseDir: string;
  installerUiDir: string;
  relInstallerUiDir: string;
  nsisPluginsX86UnicodeDir: string;
  installerEntryNshPath: string;
  relInstallerEntryNshPath: string;
  builderConfigPath: string;
  resolvedProductPath: string;
}

export interface ResolvedProductLogoAsset {
  relPath: string;
  absPath: string;
  kind: "svg" | "png";
  mimeType: "image/svg+xml" | "image/png";
  inlineMarkup?: string;
  dataUrl: string;
}

export function sanitizeBrandSvg(rawSvg: string, label?: string): string;

export function resolveProductLogoAsset(
  rootDir?: string,
  product?: Partial<ProductConfig>,
): ResolvedProductLogoAsset;

export function readPackageVersion(rootDir?: string): string;

export function probeGitVersionMeta(rootDir?: string): {
  gitCommit: string | null;
  gitBranch: string | null;
  gitDirty: boolean;
};

export function validateProductConfig(candidate: unknown): ProductConfig;

export function parseProductCliArgs(
  argv?: string[],
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
): ProductCliOptions;

export function resolveBuildPaths(rootDir?: string, profileId?: string, outDir?: string): ProductBuildPaths;

export function listAvailableProfiles(rootDir?: string): ProductProfileSummary[];

export function resolveProductConfig(options?: {
  rootDir?: string;
  profile?: string;
  configPath?: string;
  dataFolder?: string;
  outDir?: string;
  versionMeta?: "auto" | "none";
  release?: boolean;
  shareData?: boolean;
  isolateData?: boolean;
  env?: NodeJS.ProcessEnv | Record<string, string | undefined>;
}): {
  product: ProductConfig;
  profileId: string;
  sourcePath: string;
  paths: ProductBuildPaths;
};

export function promptInteractiveProductConfig(options?: {
  rootDir?: string;
  cliOpts?: Partial<ProductCliOptions>;
  isDesktopBuild?: boolean;
}): Promise<{
  product: ProductConfig;
  profileId: string;
  sourcePath: string;
  paths: ProductBuildPaths;
  cleanupOpts: Pick<ProductCliOptions, "clean" | "cleanRelease" | "cleanAll" | "keepRelease">;
}>;

export function applyBuildCleanup(
  rootDir?: string,
  buildPaths?: ProductBuildPaths,
  cliOpts?: Partial<Pick<ProductCliOptions, "clean" | "cleanRelease" | "cleanAll" | "keepRelease">>,
  options?: { isDesktopBuild?: boolean },
): ProductBuildCleanupResult;

export function escapeNsisDefineValue(raw: string, fieldName?: string): string;

export function buildRoamerInstallerEntryNsh(options: {
  rootDir?: string;
  product: ProductConfig | Partial<ProductConfig>;
  paths?: ProductBuildPaths;
}): string;

export function buildElectronBuilderConfig(
  product: ProductConfig | Partial<ProductConfig>,
  layout?: {
    relOutRoot?: string;
    relDistDir?: string;
    relReleaseDir?: string;
    relInstallerUiDir?: string;
    relInstallerEntryNshPath?: string;
  },
): Record<string, unknown>;

export function writeResolvedProductArtifacts(
  rootDir: string,
  product: ProductConfig | Partial<ProductConfig>,
  paths?: ProductBuildPaths,
): {
  resolvedProductPath: string;
  installerEntryNshPath: string;
  builderConfigPath: string;
};
