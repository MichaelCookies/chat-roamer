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
  builderConfigPath: string;
  resolvedProductPath: string;
}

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

export function buildElectronBuilderConfig(
  product: ProductConfig,
  layout?: { relDistDir?: string; relReleaseDir?: string },
): Record<string, unknown>;

export function writeResolvedProductArtifacts(
  rootDir: string,
  product: ProductConfig,
  paths?: ProductBuildPaths,
): { resolvedProductPath: string; builderConfigPath: string };
