import type { ProductConfig } from "../shared/product";

export interface ProductCliOptions {
  profile: string;
  configPath: string;
  dataFolder: string;
  outDir: string;
  shareData: boolean;
  isolateData: boolean;
  select: boolean;
  noPrompt: boolean;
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
}>;

export function buildElectronBuilderConfig(
  product: ProductConfig,
  layout?: { relDistDir?: string; relReleaseDir?: string },
): Record<string, unknown>;

export function writeResolvedProductArtifacts(
  rootDir: string,
  product: ProductConfig,
  paths?: ProductBuildPaths,
): { resolvedProductPath: string; builderConfigPath: string };
