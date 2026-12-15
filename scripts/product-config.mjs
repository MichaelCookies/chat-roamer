import fs from "node:fs";
import path from "node:path";
import readline from "node:readline/promises";

const SAFE_ID_RE = /^[A-Za-z0-9._-]+$/;
const SAFE_PKG_RE = /^[a-z0-9._-]+$/;

function readJsonObject(filePath, label) {
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    throw new Error(`无法读取${label} (${filePath}): ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("根元素必须是 JSON 对象");
    }
    return parsed;
  } catch (err) {
    throw new Error(`${label} JSON 格式无效 (${filePath}): ${err instanceof Error ? err.message : String(err)}`);
  }
}

function assertNonEmptyString(value, field) {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`配置字段 "${field}" 必须是非空字符串`);
  }
  return value.trim();
}

function assertSafeIdentifier(value, field, pattern = SAFE_ID_RE) {
  const s = assertNonEmptyString(value, field);
  if (s === "." || s === ".." || !pattern.test(s)) {
    throw new Error(`配置字段 "${field}" (${s}) 仅允许 ${pattern} 中的字符且不能为 "." 或 ".."`);
  }
  return s;
}

export function validateProductConfig(candidate) {
  if (!candidate || typeof candidate !== "object") {
    throw new Error("无效的 product 配置对象");
  }
  return {
    appId: assertSafeIdentifier(candidate.appId, "appId"),
    packageName: assertSafeIdentifier(candidate.packageName, "packageName", SAFE_PKG_RE),
    productName: assertNonEmptyString(candidate.productName, "productName"),
    englishName: assertNonEmptyString(candidate.englishName, "englishName"),
    artifactPrefix: assertSafeIdentifier(candidate.artifactPrefix, "artifactPrefix"),
    dataFolderName: assertSafeIdentifier(candidate.dataFolderName, "dataFolderName"),
    description: assertNonEmptyString(candidate.description, "description"),
    author: assertNonEmptyString(candidate.author, "author"),
    copyrightYear: assertNonEmptyString(String(candidate.copyrightYear ?? ""), "copyrightYear"),
    version: assertNonEmptyString(candidate.version, "version"),
  };
}

export function parseProductCliArgs(argv = process.argv.slice(2), env = process.env) {
  let profile = env.ROAMER_PROFILE?.trim() || "";
  let configPath = env.ROAMER_CONFIG?.trim() || "";
  let dataFolder = env.ROAMER_DATA_FOLDER?.trim() || "";
  let shareData = false;
  let isolateData = false;
  let select = false;
  let noPrompt = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--profile" && i + 1 < argv.length) {
      profile = argv[++i].trim();
    } else if (arg.startsWith("--profile=")) {
      profile = arg.slice("--profile=".length).trim();
    } else if (arg === "--config" && i + 1 < argv.length) {
      configPath = argv[++i].trim();
    } else if (arg.startsWith("--config=")) {
      configPath = arg.slice("--config=".length).trim();
    } else if (arg === "--data-folder" && i + 1 < argv.length) {
      dataFolder = argv[++i].trim();
    } else if (arg.startsWith("--data-folder=")) {
      dataFolder = arg.slice("--data-folder=".length).trim();
    } else if (arg === "--share-data") {
      shareData = true;
    } else if (arg === "--isolate-data") {
      isolateData = true;
    } else if (arg === "--select" || arg === "--menu") {
      select = true;
    } else if (arg === "--no-prompt") {
      noPrompt = true;
    }
  }

  return { profile, configPath, dataFolder, shareData, isolateData, select, noPrompt };
}

function readPackageVersion(rootDir) {
  const pkgPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(pkgPath)) return "1.0.0";
  const pkg = readJsonObject(pkgPath, "package.json");
  return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "1.0.0";
}

function readBaseProductJson(rootDir) {
  const basePath = path.join(rootDir, "product.json");
  const pkgVersion = readPackageVersion(rootDir);
  if (!fs.existsSync(basePath)) {
    throw new Error(`未找到根目录基础配置文件: ${basePath}`);
  }
  const parsed = readJsonObject(basePath, "product.json");
  return {
    basePath,
    base: {
      ...parsed,
      version: typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : pkgVersion,
    },
  };
}

function parseProfileFileId(fileName) {
  if (fileName.endsWith(".local.json")) return { id: fileName.slice(0, -".local.json".length), isLocal: true, priority: 3 };
  if (fileName.endsWith(".product.json")) return { id: fileName.slice(0, -".product.json".length), isLocal: false, priority: 2 };
  if (fileName.endsWith(".json")) return { id: fileName.slice(0, -".json".length), isLocal: false, priority: 1 };
  return null;
}

export function listAvailableProfiles(rootDir = process.cwd()) {
  const { basePath, base } = readBaseProductJson(rootDir);
  const profiles = [
    {
      id: "default",
      filePath: basePath,
      isLocal: false,
      productName: String(base.productName || "ChatRoamer"),
      dataFolderName: String(base.dataFolderName || "ChatRoamer"),
      artifactPrefix: String(base.artifactPrefix || "ChatRoamer"),
    },
  ];

  const configsDir = path.join(rootDir, "configs");
  if (!fs.existsSync(configsDir)) return profiles;

  const byId = new Map();
  for (const entry of fs.readdirSync(configsDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const meta = parseProfileFileId(entry.name);
    if (!meta || !meta.id || meta.id === "default") continue;
    const prev = byId.get(meta.id);
    if (prev && prev.priority >= meta.priority) continue;

    const filePath = path.join(configsDir, entry.name);
    try {
      const overlay = readJsonObject(filePath, `configs/${entry.name}`);
      byId.set(meta.id, {
        ...meta,
        filePath,
        productName: String(overlay.productName || base.productName || meta.id),
        dataFolderName: String(overlay.dataFolderName || base.dataFolderName || "ChatRoamer"),
        artifactPrefix: String(overlay.artifactPrefix || base.artifactPrefix || "ChatRoamer"),
      });
    } catch {
      // ignore invalid or non-profile json files during listing
    }
  }

  const extra = Array.from(byId.values())
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(({ priority: _p, ...rest }) => rest);
  return [...profiles, ...extra];
}

function mergeDefinedFields(base, overlay) {
  const out = { ...base };
  for (const [k, v] of Object.entries(overlay)) {
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function findProfileFile(rootDir, profileId) {
  const configsDir = path.join(rootDir, "configs");
  const candidates = [
    path.join(configsDir, `${profileId}.local.json`),
    path.join(configsDir, `${profileId}.product.json`),
    path.join(configsDir, `${profileId}.json`),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  const available = listAvailableProfiles(rootDir).map((p) => p.id).join(", ");
  throw new Error(`未找到打包配置 Profile "${profileId}"；可用配置：${available}`);
}

export function resolveProductConfig(options = {}) {
  const rootDir = path.resolve(options.rootDir || process.cwd());
  const env = options.env ?? process.env;
  const profile = options.profile?.trim() || "";
  const configPath = options.configPath?.trim() || "";
  const dataFolder = options.dataFolder?.trim() || "";
  const shareData = Boolean(options.shareData);
  const isolateData = Boolean(options.isolateData);

  if (shareData && isolateData) {
    throw new Error("--share-data 与 --isolate-data 不能同时使用");
  }

  const hasExplicitOverride = Boolean(profile || configPath || dataFolder || shareData || isolateData);
  if (!hasExplicitOverride && env.ROAMER_PRODUCT_JSON?.trim()) {
    const parsed = JSON.parse(env.ROAMER_PRODUCT_JSON);
    return {
      product: validateProductConfig(parsed),
      profileId: env.ROAMER_PROFILE?.trim() || "env",
      sourcePath: env.ROAMER_RESOLVED_PRODUCT_PATH || path.join(rootDir, "product.json"),
    };
  }

  const { basePath, base } = readBaseProductJson(rootDir);
  let profileId = "default";
  let sourcePath = basePath;
  let merged = { ...base };

  if (configPath) {
    const resolvedCfg = path.isAbsolute(configPath) ? configPath : path.resolve(rootDir, configPath);
    const overlay = readJsonObject(resolvedCfg, "自定义产品配置");
    merged = mergeDefinedFields(base, overlay);
    profileId = path.basename(resolvedCfg).replace(/\.(local|product)\.json$|\.json$/i, "") || "custom";
    sourcePath = resolvedCfg;
  } else if (profile && profile !== "default") {
    const found = findProfileFile(rootDir, profile);
    const overlay = readJsonObject(found, `Profile ${profile}`);
    merged = mergeDefinedFields(base, overlay);
    profileId = profile;
    sourcePath = found;
  }

  if (shareData) {
    merged.dataFolderName = base.dataFolderName;
  } else if (isolateData) {
    merged.dataFolderName =
      merged.artifactPrefix && merged.artifactPrefix !== base.artifactPrefix
        ? merged.artifactPrefix
        : `${base.dataFolderName}-Isolated`;
    if (merged.appId === base.appId) {
      merged.appId = `${base.appId}.isolated`;
    }
  }
  if (dataFolder) {
    merged.dataFolderName = dataFolder;
  }

  return {
    product: validateProductConfig(merged),
    profileId,
    sourcePath,
  };
}

export async function promptInteractiveProductConfig({
  rootDir = process.cwd(),
  cliOpts = {},
  isDesktopBuild = false,
} = {}) {
  const profiles = listAvailableProfiles(rootDir);
  const canPrompt =
    !cliOpts.noPrompt &&
    Boolean(process.stdin.isTTY && process.stdout.isTTY) &&
    !process.env.CI;
  const shouldPrompt =
    canPrompt &&
    (Boolean(cliOpts.select) ||
      (isDesktopBuild && !cliOpts.profile && !cliOpts.configPath && profiles.length > 1));

  if (!shouldPrompt) {
    const resolved = resolveProductConfig({ rootDir, ...cliOpts });
    printProductSummary(resolved);
    return resolved;
  }

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    let selectedProfile = cliOpts.profile || "default";
    if (!cliOpts.configPath && profiles.length > 0) {
      console.log("\n=== 选择打包配置 Profile（直接回车默认 [0]）===");
      profiles.forEach((p, idx) => {
        const tag = p.isLocal ? "本地专属" : "默认";
        console.log(`  [${idx}] ${p.id} (${p.productName} | 数据目录: ${p.dataFolderName} | ${tag})`);
      });
      const defaultIdx = Math.max(0, profiles.findIndex((p) => p.id === selectedProfile));
      const answer = (await rl.question(`请输入编号 [${defaultIdx}]: `)).trim();
      if (answer) {
        const idx = Number(answer);
        if (!Number.isInteger(idx) || idx < 0 || idx >= profiles.length) {
          throw new Error(`无效编号: ${answer}`);
        }
        selectedProfile = profiles[idx].id;
      } else {
        selectedProfile = profiles[defaultIdx].id;
      }
    }

    let shareData = Boolean(cliOpts.shareData);
    let isolateData = Boolean(cliOpts.isolateData);
    let dataFolder = cliOpts.dataFolder || "";

    if (!shareData && !isolateData && !dataFolder) {
      const preset = resolveProductConfig({
        rootDir,
        profile: selectedProfile,
        configPath: cliOpts.configPath,
      }).product;
      const base = resolveProductConfig({ rootDir, profile: "default", env: {} }).product;
      const isolatedPreview =
        preset.artifactPrefix !== base.artifactPrefix ? preset.artifactPrefix : `${base.dataFolderName}-Isolated`;

      console.log("\n=== 选择 %APPDATA% 用户数据目录策略（直接回车默认 [0]）===");
      console.log(`  [0] 沿用预设目录 (${preset.dataFolderName})`);
      console.log(`  [1] 共享主版目录 (${base.dataFolderName} — 共用收藏与配置，互斥单开)`);
      console.log(`  [2] 独立隔离目录 (${isolatedPreview} — 数据完全隔离，可双开并存)`);
      console.log("  [3] 手动输入目录名");
      const modeAnswer = (await rl.question("请输入编号 [0]: ")).trim();
      if (modeAnswer === "1") {
        shareData = true;
      } else if (modeAnswer === "2") {
        isolateData = true;
      } else if (modeAnswer === "3") {
        const custom = (await rl.question("请输入目录名（如 ChatRoamer-Test）: ")).trim();
        if (!custom) throw new Error("自定义数据目录名不能为空");
        dataFolder = custom;
      } else if (modeAnswer && modeAnswer !== "0") {
        throw new Error(`无效编号: ${modeAnswer}`);
      }
    }

    const resolved = resolveProductConfig({
      rootDir,
      profile: selectedProfile,
      configPath: cliOpts.configPath,
      shareData,
      isolateData,
      dataFolder,
    });
    printProductSummary(resolved);
    return resolved;
  } finally {
    rl.close();
  }
}

export function printProductSummary({ product, profileId }) {
  console.log(
    `[product] profile=${profileId} | name=${product.productName} | appId=${product.appId} | data=%APPDATA%/${product.dataFolderName} | artifact=${product.artifactPrefix}-Setup-${product.version}.exe`,
  );
}

export function buildElectronBuilderConfig(product) {
  const valid = validateProductConfig(product);
  return {
    appId: valid.appId,
    productName: valid.productName,
    extraMetadata: {
      name: valid.packageName,
      version: valid.version,
      description: valid.description,
      author: valid.author,
    },
    directories: {
      output: "release",
      buildResources: "desktop/assets",
    },
    files: [
      "dist/client/**/*",
      "dist/server/**/*",
      "dist/plugins/**/*",
      "desktop/**/*",
      "package.json",
      "!node_modules/**/*",
    ],
    asar: true,
    asarUnpack: [
      "dist/client/**/*",
      "dist/server/**/*",
      "dist/plugins/**/*",
      "desktop/server-worker.mjs",
    ],
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      icon: "desktop/assets/icon.ico",
      signExecutable: false,
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      selectPerMachineByDefault: true,
      allowElevation: true,
      packElevateHelper: true,
      allowToChangeInstallationDirectory: true,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: valid.productName,
      installerIcon: "desktop/assets/icon.ico",
      uninstallerIcon: "desktop/assets/icon.ico",
      language: "2052",
      artifactName: `${valid.artifactPrefix}-Setup-\${version}.\${ext}`,
    },
  };
}

export function writeResolvedProductArtifacts(rootDir, product) {
  const valid = validateProductConfig(product);
  const serverDir = path.join(rootDir, "dist", "server");
  const localDir = path.join(rootDir, ".local");
  fs.mkdirSync(serverDir, { recursive: true });
  fs.mkdirSync(localDir, { recursive: true });

  const resolvedProductPath = path.join(serverDir, "product.resolved.json");
  const builderConfigPath = path.join(localDir, "electron-builder.config.json");
  fs.writeFileSync(resolvedProductPath, JSON.stringify(valid, null, 2) + "\n", "utf-8");
  fs.writeFileSync(builderConfigPath, JSON.stringify(buildElectronBuilderConfig(valid), null, 2) + "\n", "utf-8");
  return { resolvedProductPath, builderConfigPath };
}
