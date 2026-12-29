import { spawnSync } from "node:child_process";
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

function assertSafeIdentifierList(value, field) {
  if (!Array.isArray(value)) {
    throw new Error(`配置字段 "${field}" 必须是字符串数组`);
  }
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const valid = assertSafeIdentifier(item, field);
    if (!seen.has(valid)) {
      seen.add(valid);
      out.push(valid);
    }
  }
  return out;
}

function validateUpdateConfig(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`配置字段 "update" 必须是对象或 null`);
  }
  const provider = assertNonEmptyString(raw.provider, "update.provider").toLowerCase();
  const allowPrereleaseChannel =
    raw.allowPrereleaseChannel === undefined ? true : Boolean(raw.allowPrereleaseChannel);
  if (provider === "github") {
    const owner = assertSafeIdentifier(
      raw.owner,
      "update.owner",
      /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/,
    );
    const repo = assertSafeIdentifier(raw.repo, "update.repo", /^[A-Za-z0-9._-]{1,100}$/);
    return { provider: "github", owner, repo, allowPrereleaseChannel };
  }
  if (provider === "generic") {
    const urlStr = assertNonEmptyString(raw.url, "update.url");
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      throw new Error(`配置字段 "update.url" (${urlStr}) 不是合法 URL`);
    }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) {
      throw new Error(`配置字段 "update.url" (${urlStr}) 必须使用不带凭据的 https:// 地址`);
    }
    return {
      provider: "generic",
      url: parsed.toString().replace(/\/+$/, ""),
      allowPrereleaseChannel,
    };
  }
  throw new Error(`配置字段 "update.provider" (${provider}) 仅支持 "github" 或 "generic"`);
}

function validateRelativeLogoPath(raw) {
  if (raw === undefined || raw === null || raw === "") {
    return "public/logo.svg";
  }
  const s = assertNonEmptyString(raw, "logo").replace(/\\/g, "/");
  if (
    s.startsWith("/") ||
    s.includes("://") ||
    s.includes(":") ||
    /[\r\n\u0000-\u001f\u007f]/.test(s)
  ) {
    throw new Error(`配置字段 "logo" (${raw}) 必须是仓库内的相对文件路径，禁止使用绝对路径或远程 URL`);
  }
  const parts = s.split("/");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        part === ".." ||
        !/^[A-Za-z0-9._-]+$/.test(part),
    )
  ) {
    throw new Error(`配置字段 "logo" (${raw}) 包含非法或越界路径片段`);
  }
  if (!/\.(?:svg|png)$/i.test(s)) {
    throw new Error(`配置字段 "logo" (${raw}) 仅支持 .svg 或 .png 格式`);
  }
  return s;
}

export function sanitizeBrandSvg(rawSvg, label = "logo.svg") {
  if (typeof rawSvg !== "string" || !rawSvg.trim()) {
    throw new Error(`SVG 品牌图标 (${label}) 内容为空`);
  }
  if (Buffer.byteLength(rawSvg, "utf-8") > 512 * 1024) {
    throw new Error(`SVG 品牌图标 (${label}) 超过 512KB 安全上限`);
  }
  const trimmed = rawSvg
    .replace(/^\uFEFF/, "")
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trim();
  if (!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>\s*$/i.test(trimmed)) {
    throw new Error(`SVG 品牌图标 (${label}) 根节点必须为 <svg>...</svg>`);
  }
  const forbiddenPatterns = [
    { re: /<\s*(?:script|foreignObject|iframe|object|embed|audio|video|link|meta)\b/i, reason: "禁止包含可执行或外部嵌入标签" },
    { re: /\bon[a-z]+\s*=/i, reason: "禁止包含内联事件处理器 (on*)" },
    { re: /(?:javascript|vbscript|data\s*:\s*text\/html)\s*:/i, reason: "禁止包含危险脚本 URI" },
    { re: /\b(?:href|xlink:href)\s*=\s*["']\s*(?:https?:|\/\/)/i, reason: "禁止引用远程网络资源" },
    { re: /url\(\s*["']?\s*(?:https?:|\/\/)/i, reason: "禁止在样式中引用远程 URL" },
  ];
  for (const rule of forbiddenPatterns) {
    if (rule.re.test(trimmed)) {
      throw new Error(`SVG 品牌图标 (${label}) 存在不安全内容：${rule.reason}`);
    }
  }
  return trimmed;
}

export function resolveProductLogoAsset(rootDir = process.cwd(), product = {}) {
  const absRoot = path.resolve(rootDir);
  const relPath = validateRelativeLogoPath(product?.logo);
  const absPath = path.resolve(absRoot, relPath);
  const relCheck = path.relative(absRoot, absPath);
  if (!relCheck || relCheck.startsWith("..") || path.isAbsolute(relCheck)) {
    throw new Error(`品牌图标路径越界: ${relPath}`);
  }
  if (!fs.existsSync(absPath)) {
    throw new Error(`未找到品牌图标文件: ${absPath}`);
  }
  const isSvg = /\.svg$/i.test(relPath);
  if (isSvg) {
    const sanitized = sanitizeBrandSvg(fs.readFileSync(absPath, "utf-8"), relPath);
    const b64 = Buffer.from(sanitized, "utf-8").toString("base64");
    return {
      relPath,
      absPath,
      kind: "svg",
      mimeType: "image/svg+xml",
      inlineMarkup: sanitized,
      dataUrl: `data:image/svg+xml;base64,${b64}`,
    };
  }
  const buf = fs.readFileSync(absPath);
  const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    throw new Error(`品牌图标 PNG 文件头无效: ${relPath}`);
  }
  return {
    relPath,
    absPath,
    kind: "png",
    mimeType: "image/png",
    dataUrl: `data:image/png;base64,${buf.toString("base64")}`,
  };
}

export function validateProductConfig(candidate) {
  if (!candidate || typeof candidate !== "object") {
    throw new Error("无效的 product 配置对象");
  }
  const rawRepo =
    candidate.repositoryUrl === undefined || candidate.repositoryUrl === null
      ? ""
      : String(candidate.repositoryUrl).trim();
  const rawThemeRepo =
    candidate.themeRepositoryUrl === undefined || candidate.themeRepositoryUrl === null
      ? ""
      : String(candidate.themeRepositoryUrl).trim();
  const rawReleaseFeed =
    candidate.releaseFeedUrl === undefined || candidate.releaseFeedUrl === null
      ? ""
      : String(candidate.releaseFeedUrl).trim();
  if (rawThemeRepo && !/^https?:\/\/\S+$/i.test(rawThemeRepo)) {
    throw new Error(`配置字段 "themeRepositoryUrl" (${rawThemeRepo}) 必须是合法的 http(s):// URL 或空字符串`);
  }
  if (rawReleaseFeed && !/^https:\/\/\S+$/i.test(rawReleaseFeed)) {
    throw new Error(`配置字段 "releaseFeedUrl" (${rawReleaseFeed}) 必须是合法的 https:// URL 或空字符串`);
  }
  if (rawRepo && !/^https?:\/\/\S+$/i.test(rawRepo)) {
    throw new Error(`配置字段 "repositoryUrl" (${rawRepo}) 必须是合法的 http(s):// URL 或空字符串`);
  }
  const out = {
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
    logo: validateRelativeLogoPath(candidate.logo),
    repositoryUrl: rawRepo,
    ...(rawThemeRepo ? { themeRepositoryUrl: rawThemeRepo } : {}),
    ...(rawReleaseFeed ? { releaseFeedUrl: rawReleaseFeed } : {}),
  };
  const validUpdate = validateUpdateConfig(candidate.update);
  if (validUpdate) {
    out.update = validUpdate;
  }
  if (typeof candidate.displayVersion === "string" && candidate.displayVersion.trim()) {
    out.displayVersion = candidate.displayVersion.trim();
  }
  if (candidate.gitCommit === null) out.gitCommit = null;
  else if (typeof candidate.gitCommit === "string" && candidate.gitCommit.trim()) {
    out.gitCommit = candidate.gitCommit.trim();
  }
  if (candidate.gitBranch === null) out.gitBranch = null;
  else if (typeof candidate.gitBranch === "string" && candidate.gitBranch.trim()) {
    out.gitBranch = candidate.gitBranch.trim();
  }
  if (typeof candidate.gitDirty === "boolean") {
    out.gitDirty = candidate.gitDirty;
  }
  if (typeof candidate.buildTime === "string" && candidate.buildTime.trim()) {
    out.buildTime = candidate.buildTime.trim();
  }
  if (candidate.bundledPlugins !== undefined) {
    out.bundledPlugins = assertSafeIdentifierList(candidate.bundledPlugins, "bundledPlugins");
  }
  if (candidate.bundledThemes !== undefined) {
    out.bundledThemes = assertSafeIdentifierList(candidate.bundledThemes, "bundledThemes");
  }
  if (typeof candidate.defaultStyle === "string" && candidate.defaultStyle.trim()) {
    out.defaultStyle = assertSafeIdentifier(candidate.defaultStyle, "defaultStyle");
  }
  if (typeof candidate.defaultStyleName === "string" && candidate.defaultStyleName.trim()) {
    out.defaultStyleName = candidate.defaultStyleName.trim();
  }
  if (typeof candidate.defaultThemeId === "string" && candidate.defaultThemeId.trim()) {
    out.defaultThemeId = assertSafeIdentifier(candidate.defaultThemeId, "defaultThemeId");
  }
  return out;
}

export function probeGitVersionMeta(rootDir = process.cwd()) {
  const absRoot = path.resolve(rootDir);
  if (!fs.existsSync(path.join(absRoot, ".git"))) {
    return { gitCommit: null, gitBranch: null, gitDirty: false };
  }
  try {
    const opts = { cwd: absRoot, encoding: "utf-8", timeout: 2500, windowsHide: true };
    const rev = spawnSync("git", ["rev-parse", "--short=7", "HEAD"], opts);
    if (rev.status !== 0 || typeof rev.stdout !== "string" || !rev.stdout.trim()) {
      return { gitCommit: null, gitBranch: null, gitDirty: false };
    }
    const gitCommit = rev.stdout.trim();
    const branchRes = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], opts);
    const gitBranch =
      branchRes.status === 0 && typeof branchRes.stdout === "string" && branchRes.stdout.trim()
        ? branchRes.stdout.trim()
        : null;
    const statusRes = spawnSync("git", ["status", "--porcelain"], opts);
    const gitDirty =
      statusRes.status === 0 && typeof statusRes.stdout === "string"
        ? statusRes.stdout.trim().length > 0
        : false;
    return { gitCommit, gitBranch, gitDirty };
  } catch {
    return { gitCommit: null, gitBranch: null, gitDirty: false };
  }
}

export function parseProductCliArgs(argv = process.argv.slice(2), env = process.env) {
  let profile = env.ROAMER_PROFILE?.trim() || "";
  let configPath = env.ROAMER_CONFIG?.trim() || "";
  let dataFolder = env.ROAMER_DATA_FOLDER?.trim() || "";
  let outDir = env.ROAMER_OUT_DIR?.trim() || "";
  let versionMeta = env.ROAMER_VERSION_META?.trim() || "auto";
  let shareData = false;
  let isolateData = false;
  let select = false;
  let noPrompt = false;
  let release = false;
  let clean = false;
  let cleanRelease = false;
  let cleanAll = false;
  let keepRelease = false;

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
    } else if (arg === "--out-dir" && i + 1 < argv.length) {
      outDir = argv[++i].trim();
    } else if (arg.startsWith("--out-dir=")) {
      outDir = arg.slice("--out-dir=".length).trim();
    } else if (arg.startsWith("O=")) {
      outDir = arg.slice("O=".length).trim();
    } else if (arg === "--version-meta" && i + 1 < argv.length) {
      versionMeta = argv[++i].trim();
    } else if (arg.startsWith("--version-meta=")) {
      versionMeta = arg.slice("--version-meta=".length).trim();
    } else if (arg === "--share-data") {
      shareData = true;
    } else if (arg === "--isolate-data") {
      isolateData = true;
    } else if (arg === "--select" || arg === "--menu") {
      select = true;
    } else if (arg === "--no-prompt") {
      noPrompt = true;
    } else if (arg === "--release") {
      release = true;
    } else if (arg === "--clean" || arg === "--rebuild") {
      clean = true;
    } else if (arg === "--clean-release") {
      cleanRelease = true;
    } else if (arg === "--clean-all") {
      cleanAll = true;
    } else if (arg === "--keep-release") {
      keepRelease = true;
    }
  }

  if (versionMeta !== "auto" && versionMeta !== "none") {
    throw new Error(`--version-meta 仅支持 auto 或 none，收到：${versionMeta}`);
  }

  return {
    profile,
    configPath,
    dataFolder,
    outDir,
    versionMeta,
    shareData,
    isolateData,
    select,
    noPrompt,
    release,
    clean,
    cleanRelease,
    cleanAll,
    keepRelease,
  };
}

export function resolveBuildPaths(rootDir = process.cwd(), profileId = "default", outDir = "") {
  const absRoot = path.resolve(rootDir);
  const safeProfile = assertSafeIdentifier(profileId || "default", "profileId");
  const trimmedOut = typeof outDir === "string" ? outDir.trim() : "";
  const outRoot = trimmedOut
    ? path.resolve(absRoot, trimmedOut)
    : path.join(absRoot, "build", safeProfile);

  const rawRel = path.relative(absRoot, outRoot);
  if (!rawRel || rawRel === "." || rawRel.startsWith("..") || path.isAbsolute(rawRel)) {
    throw new Error(`输出目录 "${outDir || safeProfile}" 必须位于仓库根目录之下的子目录中`);
  }
  const relOutRoot = rawRel.replace(/\\/g, "/");
  const distDir = path.join(outRoot, "dist");
  const relDistDir = `${relOutRoot}/dist`;
  const releaseDir = path.join(outRoot, "release");
  const relReleaseDir = `${relOutRoot}/release`;
  return {
    outRoot,
    relOutRoot,
    distDir,
    relDistDir,
    releaseDir,
    relReleaseDir,
    installerUiDir: path.join(outRoot, "installer-ui"),
    relInstallerUiDir: `${relOutRoot}/installer-ui`,
    nsisPluginsX86UnicodeDir: path.join(outRoot, "installer-ui", "x86-unicode"),
    installerEntryNshPath: path.join(outRoot, "roamer-installer-entry.nsh"),
    relInstallerEntryNshPath: `${relOutRoot}/roamer-installer-entry.nsh`,
    builderConfigPath: path.join(outRoot, "electron-builder.json"),
    resolvedProductPath: path.join(distDir, "server", "product.resolved.json"),
  };
}

export function readPackageVersion(rootDir = process.cwd()) {
  const pkgPath = path.join(rootDir, "package.json");
  if (!fs.existsSync(pkgPath)) return "1.1.0";
  const pkg = readJsonObject(pkgPath, "package.json");
  return typeof pkg.version === "string" && pkg.version.trim() ? pkg.version.trim() : "1.1.0";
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
  const outDir = options.outDir?.trim() || "";
  const versionMeta =
    options.versionMeta === "none" || options.versionMeta === "auto"
      ? options.versionMeta
      : env.ROAMER_VERSION_META?.trim() === "none"
        ? "none"
        : "auto";
  const release = Boolean(options.release);
  const shareData = Boolean(options.shareData);
  const isolateData = Boolean(options.isolateData);

  if (shareData && isolateData) {
    throw new Error("--share-data 与 --isolate-data 不能同时使用");
  }

  const hasExplicitOverride = Boolean(
    profile ||
      configPath ||
      dataFolder ||
      outDir ||
      shareData ||
      isolateData ||
      options.versionMeta ||
      release,
  );
  if (!hasExplicitOverride && env.ROAMER_PRODUCT_JSON?.trim()) {
    const parsed = JSON.parse(env.ROAMER_PRODUCT_JSON);
    const valid = validateProductConfig(parsed);
    const envProfile = env.ROAMER_PROFILE?.trim() || "default";
    const envOutDir = env.ROAMER_OUT_DIR?.trim() || "";
    return {
      product: valid,
      profileId: envProfile,
      sourcePath: env.ROAMER_RESOLVED_PRODUCT_PATH || path.join(rootDir, "product.json"),
      paths: resolveBuildPaths(rootDir, envProfile, envOutDir),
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

  const gitMeta = probeGitVersionMeta(rootDir);
  if (release && gitMeta.gitDirty) {
    throw new Error("正式发版模式 (--release) 要求 Git 工作区干净，请先提交或清理未提交更改");
  }
  const displayVersion =
    versionMeta === "auto" && gitMeta.gitCommit
      ? `${merged.version}+g${gitMeta.gitCommit}${gitMeta.gitDirty ? ".dirty" : ""}`
      : merged.version;
  merged.displayVersion = displayVersion;
  merged.gitCommit = gitMeta.gitCommit;
  merged.gitBranch = gitMeta.gitBranch;
  merged.gitDirty = gitMeta.gitDirty;
  merged.buildTime = merged.buildTime || new Date().toISOString();

  return {
    product: validateProductConfig(merged),
    profileId,
    sourcePath,
    paths: resolveBuildPaths(rootDir, profileId, outDir),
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
    return {
      ...resolved,
      cleanupOpts: {
        clean: Boolean(cliOpts.clean),
        cleanRelease: Boolean(cliOpts.cleanRelease),
        cleanAll: Boolean(cliOpts.cleanAll),
        keepRelease: Boolean(cliOpts.keepRelease),
      },
    };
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

    let clean = Boolean(cliOpts.clean);
    let cleanRelease = Boolean(cliOpts.cleanRelease);
    const cleanAll = Boolean(cliOpts.cleanAll);
    let keepRelease = Boolean(cliOpts.keepRelease);

    if (isDesktopBuild && !clean && !cleanRelease && !cleanAll && !keepRelease) {
      console.log("\n=== 选择安装包输出目录清理策略（直接回车默认 [0]）===");
      console.log("  [0] 仅覆盖当前版本（默认清理旧安装包成品 release/）");
      console.log("  [1] 整目录彻底重建（--clean，清空当前 Profile 的 dist/ 与 release/）");
      console.log("  [2] 保留历史安装包成品（--keep-release）");
      const cleanAnswer = (await rl.question("请输入编号 [0]: ")).trim();
      if (cleanAnswer === "1") {
        clean = true;
      } else if (cleanAnswer === "2") {
        keepRelease = true;
      } else if (cleanAnswer && cleanAnswer !== "0") {
        throw new Error(`无效编号: ${cleanAnswer}`);
      }
    }

    const resolved = resolveProductConfig({
      rootDir,
      profile: selectedProfile,
      configPath: cliOpts.configPath,
      outDir: cliOpts.outDir,
      versionMeta: cliOpts.versionMeta,
      release: cliOpts.release,
      shareData,
      isolateData,
      dataFolder,
    });
    printProductSummary(resolved);
    return {
      ...resolved,
      cleanupOpts: { clean, cleanRelease, cleanAll, keepRelease },
    };
  } finally {
    rl.close();
  }
}

export function printProductSummary({ product, profileId, paths }) {
  const outLabel = paths?.relOutRoot || `build/${profileId}`;
  const releaseLabel = paths?.relReleaseDir || `build/${profileId}/release`;
  const displayVer = product.displayVersion || product.version;
  console.log(
    `[product] profile=${profileId} | out=${outLabel} | name=${product.productName} | version=${displayVer} | appId=${product.appId} | data=%APPDATA%/${product.dataFolderName} | artifact=${releaseLabel}/${product.artifactPrefix}-Setup-${product.version}.exe`,
  );
}

export function applyBuildCleanup(
  rootDir = process.cwd(),
  buildPaths = resolveBuildPaths(rootDir),
  cliOpts = {},
  options = {},
) {
  const absRoot = path.resolve(rootDir);
  const removed = [];
  const safeRemove = (targetPath) => {
    const resolved = path.resolve(targetPath);
    const rel = path.relative(absRoot, resolved);
    if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`拒绝清理工作区外的路径：${targetPath}`);
    }
    if (fs.existsSync(resolved)) {
      fs.rmSync(resolved, { recursive: true, force: true });
      removed.push(resolved);
    }
  };

  if (cliOpts.cleanAll) {
    for (const dir of ["build", "dist", "release"]) {
      safeRemove(path.join(absRoot, dir));
    }
    return { action: "clean-all", removed };
  }
  if (cliOpts.clean) {
    safeRemove(buildPaths.outRoot);
    return { action: "clean", removed };
  }
  if (cliOpts.cleanRelease || (options.isDesktopBuild && !cliOpts.keepRelease)) {
    safeRemove(buildPaths.releaseDir);
    return { action: "clean-release", removed };
  }
  return { action: "none", removed };
}

export function escapeNsisDefineValue(raw, fieldName = "value") {
  const str = assertNonEmptyString(raw, fieldName);
  if (/[\r\n\u0000-\u001f\u007f]/.test(str)) {
    throw new Error(`NSIS 定义字段 "${fieldName}" 包含非法控制字符或换行`);
  }
  return str.replace(/\$/g, "$$$$").replace(/"/g, '$\\"');
}

export function buildRoamerInstallerEntryNsh({ rootDir, product, paths }) {
  const absRoot = path.resolve(rootDir || process.cwd());
  const valid = validateProductConfig(product);
  const targetPaths = paths ?? resolveBuildPaths(absRoot, "default");
  const coreNshPath = path.join(absRoot, "desktop", "roamer-installer.nsh");
  const updaterCacheName = `${valid.packageName}-updater`;

  const lines = [
    "; Auto-generated per-profile NSIS entry wrapper — do not edit manually",
    `!define ROAMER_ENGLISH_NAME "${escapeNsisDefineValue(valid.englishName, "englishName")}"`,
    `!define ROAMER_DATA_FOLDER_NAME "${escapeNsisDefineValue(valid.dataFolderName, "dataFolderName")}"`,
    `!define ROAMER_UPDATER_CACHE_DIR "${escapeNsisDefineValue(updaterCacheName, "updaterCacheDir")}"`,
    `!define ROAMER_INSTALLER_UI_DIR "${escapeNsisDefineValue(targetPaths.installerUiDir, "installerUiDir")}"`,
    `!include "${escapeNsisDefineValue(coreNshPath, "coreNshPath")}"`,
    "",
  ];
  return lines.join("\n");
}

export function buildElectronBuilderConfig(
  product,
  layout = { relDistDir: "build/default/dist", relReleaseDir: "build/default/release" },
) {
  const valid = validateProductConfig(product);
  const relDist = String(layout?.relDistDir || "build/default/dist").replace(/\\/g, "/");
  const relOutRoot = String(
    layout?.relOutRoot || relDist.replace(/\/dist\/?$/, "") || "build/default",
  ).replace(/\\/g, "/");
  const relRelease = String(layout?.relReleaseDir || `${relOutRoot}/release`).replace(/\\/g, "/");
  const relInstallerUi = String(
    layout?.relInstallerUiDir || `${relOutRoot}/installer-ui`,
  ).replace(/\\/g, "/");
  const relInstallerEntryNsh = String(
    layout?.relInstallerEntryNshPath || `${relOutRoot}/roamer-installer-entry.nsh`,
  ).replace(/\\/g, "/");
  const iconRelPath = `${relInstallerUi}/icon.ico`;
  const hasUpdater = Boolean(valid.update);
  const isPrerelease = /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+/.test(valid.version);
  const updateChannel = isPrerelease ? "beta" : "latest";

  let publishConfig;
  if (valid.update?.provider === "github") {
    publishConfig = [
      {
        provider: "github",
        owner: valid.update.owner,
        repo: valid.update.repo,
        releaseType: isPrerelease ? "prerelease" : "release",
        channel: updateChannel,
      },
    ];
  } else if (valid.update?.provider === "generic") {
    publishConfig = [
      {
        provider: "generic",
        url: valid.update.url,
        channel: updateChannel,
      },
    ];
  }

  return {
    appId: valid.appId,
    productName: valid.productName,
    extraMetadata: {
      name: valid.packageName,
      version: valid.version,
      description:
        !/[A-Za-z]/.test(valid.productName) && valid.englishName
          ? `${valid.productName} (${valid.englishName})`
          : valid.productName,
      author: valid.author,
      ...(valid.repositoryUrl ? { homepage: valid.repositoryUrl } : {}),
    },
    ...(publishConfig ? { publish: publishConfig } : {}),
    directories: {
      output: relRelease,
      buildResources: relInstallerUi,
    },
    files: [
      "desktop/**/*",
      "!desktop/updater.ts",
      "!desktop/*.nsh",
      "!desktop/installer-ui/**/*",
      "package.json",
      "!node_modules/**/*",
      { from: `${relDist}/client`, to: "dist/client", filter: ["**/*"] },
      { from: `${relDist}/server`, to: "dist/server", filter: ["**/*"] },
      { from: `${relDist}/cli`, to: "dist/cli", filter: ["**/*"] },
      { from: `${relDist}/plugins`, to: "dist/plugins", filter: ["**/*"] },
      { from: `${relDist}/themes`, to: "dist/themes", filter: ["**/*"] },
      ...(hasUpdater ? [{ from: `${relDist}/desktop`, to: "dist/desktop", filter: ["**/*"] }] : []),
    ],
    asar: true,
    asarUnpack: [
      `${relDist}/client/**/*`,
      `${relDist}/server/**/*`,
      `${relDist}/cli/**/*`,
      `${relDist}/plugins/**/*`,
      `${relDist}/themes/**/*`,
      ...(hasUpdater ? [`${relDist}/desktop/**/*`, "dist/desktop/**/*"] : []),
      "desktop/server-worker.mjs",
    ],
    win: {
      target: [{ target: "nsis", arch: ["x64"] }],
      icon: iconRelPath,
      signExecutable: false,
      ...(hasUpdater ? { verifyUpdateCodeSignature: false } : {}),
    },
    nsis: {
      oneClick: false,
      perMachine: false,
      selectPerMachineByDefault: true,
      allowElevation: true,
      packElevateHelper: true,
      allowToChangeInstallationDirectory: false,
      removeDefaultUninstallWelcomePage: false,
      createDesktopShortcut: true,
      createStartMenuShortcut: true,
      shortcutName: valid.productName,
      installerIcon: iconRelPath,
      uninstallerIcon: iconRelPath,
      include: relInstallerEntryNsh,
      language: "2052",
      artifactName: `${valid.artifactPrefix}-Setup-\${version}.\${ext}`,
    },
  };
}

export function writeResolvedProductArtifacts(rootDir, product, paths) {
  const valid = validateProductConfig(product);
  const targetPaths = paths ?? resolveBuildPaths(rootDir, "default");
  fs.mkdirSync(path.dirname(targetPaths.resolvedProductPath), { recursive: true });
  fs.mkdirSync(path.dirname(targetPaths.builderConfigPath), { recursive: true });

  fs.writeFileSync(targetPaths.resolvedProductPath, JSON.stringify(valid, null, 2) + "\n", "utf-8");
  fs.writeFileSync(
    targetPaths.installerEntryNshPath,
    buildRoamerInstallerEntryNsh({ rootDir, product: valid, paths: targetPaths }),
    "utf-8",
  );
  fs.writeFileSync(
    targetPaths.builderConfigPath,
    JSON.stringify(buildElectronBuilderConfig(valid, targetPaths), null, 2) + "\n",
    "utf-8",
  );
  return {
    resolvedProductPath: targetPaths.resolvedProductPath,
    installerEntryNshPath: targetPaths.installerEntryNshPath,
    builderConfigPath: targetPaths.builderConfigPath,
  };
}
