import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildReleaseNotesMarkdown } from "./extract-release-notes.mjs";

const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function sha256File(filePath) {
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function stripYamlScalarQuotes(value) {
  const trimmed = String(value || "").trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function assertNonEmptyFile(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required release artifact (${label}): ${filePath}`);
  }
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size <= 0) {
    throw new Error(`Release artifact is empty (${label}): ${filePath}`);
  }
  return stat.size;
}

/**
 * 校验 Windows 发布目录产物，生成 SHA256SUMS.txt 与 RELEASE_NOTES.md。
 * 被 GitHub Actions (.github/workflows/release.yml) 与本地仿真 (scripts/simulate-release-ci.mjs) 共用。
 */
export function verifyReleaseArtifacts(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const profile = String(options.profile || "default").trim() || "default";
  const releaseDir = path.resolve(
    options.releaseDir || path.join(rootDir, "build", profile, "release"),
  );

  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
  const version = String(options.version || pkg.version || "").trim().replace(/^v/i, "");
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid package version: "${version}"`);
  }

  const expectedTag = options.expectedTag ? String(options.expectedTag).trim() : "";
  if (expectedTag && expectedTag !== `v${version}`) {
    throw new Error(`Tag '${expectedTag}' does not match package.json version 'v${version}'`);
  }

  let hasUpdater = options.hasUpdater;
  if (typeof hasUpdater !== "boolean") {
    const productPath = path.join(rootDir, "product.json");
    const productCfg = fs.existsSync(productPath)
      ? JSON.parse(fs.readFileSync(productPath, "utf8"))
      : {};
    hasUpdater = productCfg.update !== null && productCfg.update !== undefined;
  }

  const isPrerelease = version.includes("-");
  const exeName = `ChatRoamer-Setup-${version}.exe`;
  const exePath = path.join(releaseDir, exeName);
  const exeSize = assertNonEmptyFile(exePath, "NSIS installer");

  const sha256 = sha256File(exePath);
  const checksumPath = path.join(releaseDir, "SHA256SUMS.txt");
  const writeFiles = options.writeFiles !== false;
  if (writeFiles) {
    fs.writeFileSync(checksumPath, `${sha256}  ${exeName}\n`, "utf8");
  }
  const checksumSize = writeFiles ? fs.statSync(checksumPath).size : Buffer.byteLength(`${sha256}  ${exeName}\n`);

  const assets = [
    { name: exeName, path: exePath, size: exeSize },
    { name: "SHA256SUMS.txt", path: checksumPath, size: checksumSize },
  ];

  let manifestName = null;
  if (hasUpdater) {
    const blockmapName = `${exeName}.blockmap`;
    const blockmapPath = path.join(releaseDir, blockmapName);
    const blockmapSize = assertNonEmptyFile(blockmapPath, "blockmap");
    assets.push({ name: blockmapName, path: blockmapPath, size: blockmapSize });

    manifestName = isPrerelease ? "beta.yml" : "latest.yml";
    const manifestPath = path.join(releaseDir, manifestName);
    const manifestSize = assertNonEmptyFile(manifestPath, `updater manifest ${manifestName}`);
    const manifestText = fs.readFileSync(manifestPath, "utf8").replace(/\r\n/g, "\n");

    const verMatch = manifestText.match(/^version:\s*(.+)$/m);
    const pathMatch = manifestText.match(/^path:\s*(.+)$/m);
    const sha512Match = manifestText.match(/^sha512:\s*(\S+)$/m);

    const manifestVersion = stripYamlScalarQuotes(verMatch?.[1]);
    const manifestTarget = stripYamlScalarQuotes(pathMatch?.[1]);

    if (manifestVersion !== version) {
      throw new Error(
        `Updater manifest ${manifestName} version mismatch: expected '${version}', got '${manifestVersion || "<empty>"}'`,
      );
    }
    if (manifestTarget !== exeName) {
      throw new Error(
        `Updater manifest ${manifestName} path mismatch: expected '${exeName}', got '${manifestTarget || "<empty>"}'`,
      );
    }
    if (!sha512Match?.[1]) {
      throw new Error(`Updater manifest ${manifestName} is missing sha512 checksum`);
    }

    assets.push({ name: manifestName, path: manifestPath, size: manifestSize });
  }

  const requireReleaseNotes =
    typeof options.requireReleaseNotes === "boolean"
      ? options.requireReleaseNotes
      : Boolean(expectedTag);

  const notes = buildReleaseNotesMarkdown(rootDir, version);
  if (requireReleaseNotes && !notes.hasEntry) {
    throw new Error(
      `shared/release-notes.json is missing an entry for version '${version}'`,
    );
  }

  const notesPath = path.join(releaseDir, "RELEASE_NOTES.md");
  if (writeFiles) {
    fs.writeFileSync(notesPath, notes.markdown, "utf8");
  }

  return {
    version,
    isPrerelease,
    hasUpdater,
    exeName,
    sha256,
    manifestName,
    checksumPath,
    notesPath,
    notesMarkdown: notes.markdown,
    hasReleaseNotesEntry: notes.hasEntry,
    assets,
  };
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile" && argv[i + 1]) {
      opts.profile = argv[++i];
    } else if (arg === "--release-dir" && argv[i + 1]) {
      opts.releaseDir = argv[++i];
    } else if (arg === "--version" && argv[i + 1]) {
      opts.version = argv[++i];
    } else if (arg === "--tag" && argv[i + 1]) {
      opts.expectedTag = argv[++i];
    } else if (arg === "--require-notes") {
      opts.requireReleaseNotes = true;
    } else if (arg === "--no-require-notes") {
      opts.requireReleaseNotes = false;
    }
  }
  return opts;
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const cliOpts = parseCliArgs(process.argv.slice(2));
  const result = verifyReleaseArtifacts({
    rootDir: process.cwd(),
    ...cliOpts,
  });

  console.log(`[release:verify] Version: v${result.version} (${result.isPrerelease ? "prerelease" : "stable"})`);
  console.log(`[release:verify] SHA256 : ${result.sha256}`);
  if (result.manifestName) {
    console.log(`[release:verify] Updater: ${result.manifestName} verified`);
  }
  console.log("[release:verify] Assets ready for publish:");
  for (const asset of result.assets) {
    console.log(`  - ${asset.name} (${formatSize(asset.size)})`);
  }
  console.log("");
  process.stdout.write(result.notesMarkdown);
}
