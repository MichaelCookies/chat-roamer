export interface VerifyReleaseArtifactsOptions {
  rootDir?: string;
  profile?: string;
  releaseDir?: string;
  version?: string;
  expectedTag?: string;
  hasUpdater?: boolean;
  requireReleaseNotes?: boolean;
  writeFiles?: boolean;
}

export interface VerifiedReleaseAsset {
  name: string;
  path: string;
  size: number;
}

export interface VerifyReleaseArtifactsResult {
  version: string;
  isPrerelease: boolean;
  hasUpdater: boolean;
  exeName: string;
  sha256: string;
  manifestName: string | null;
  checksumPath: string;
  notesPath: string;
  notesMarkdown: string;
  hasReleaseNotesEntry: boolean;
  assets: VerifiedReleaseAsset[];
}

export function verifyReleaseArtifacts(
  options?: VerifyReleaseArtifactsOptions,
): VerifyReleaseArtifactsResult;
