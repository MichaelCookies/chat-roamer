import { assertThemeSchemaVersion } from "../shared/theme-fields";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parse as parseJsonc, printParseErrorCode, visit as visitJsonc, type ParseError } from "jsonc-parser";

export const FORBIDDEN_CODE_EXT_RE =
  /\.(?:js|mjs|cjs|ts|mts|cts|jsx|tsx|css|html|htm|exe|dll|bat|cmd|ps1|sh|vbs|wasm)$/i;
export const PNG_MAGIC = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
export const MAX_PREVIEW_BYTES = 512 * 1024;
export const MAX_THEME_JSON_BYTES = 256 * 1024;
export const MAX_TOTAL_PACK_JSON_BYTES = 512 * 1024;
export const MAX_SCHEMES_PER_PACK = 24;

const IGNORED_META_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);
const SCHEME_FILE_RE = /^([a-z0-9][a-z0-9_-]{0,63})\.jsonc?$/i;

const FORBIDDEN_PROP_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "css",
  "rawCss",
  "style",
  "script",
]);

const MANIFEST_ALLOWED_KEYS = new Set([
  "schemaVersion",
  "kind",
  "id",
  "name",
  "description",
  "order",
  "author",
  "version",
  "targetStyle",
  "defaultScheme",
  "defaultThemeId",
  "colorSystem",
  "schemeOrder",
  "family",
  "seed",
  "secondarySeed",
  "tertiarySeed",
  "chromaBoost",
  "overrides",
]);

const STYLE_FILE_ALLOWED_KEYS = new Set([
  "craft",
  "dialogLayout",
  "shape",
  "state",
  "elevation",
  "typography",
  "layout",
  "motion",
  "ui",
  "capabilities",
]);

export interface LoadedThemePackBundle {
  mode: "modular" | "single";
  assembled: Record<string, unknown>;
  /** 标准化后的包内相对路径 -> 原始 UTF-8 文本（保留 JSONC 注释供落盘维护） */
  rawFiles: Map<string, string>;
  previewPng?: Buffer;
  hasPreview: boolean;
  revision: number;
}

export function validatePreviewPngBuffer(buf: Buffer): void {
  if (buf.byteLength > MAX_PREVIEW_BYTES) {
    throw new Error("preview.png 体积超出 512 KB 上限");
  }
  if (buf.byteLength < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new Error("preview.png 魔数校验失败，仅允许合法 PNG 图片");
  }
}

export function validatePreviewPngFile(dirPath: string): boolean {
  const previewPath = path.join(dirPath, "preview.png");
  if (!fs.existsSync(previewPath)) return false;
  const stat = fs.statSync(previewPath);
  if (!stat.isFile() || stat.size > MAX_PREVIEW_BYTES) {
    throw new Error("preview.png 体积超出 512 KB 上限");
  }
  const fd = fs.openSync(previewPath, "r");
  try {
    const buf = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, buf, 0, 8, 0);
    if (bytesRead < 8 || !buf.equals(PNG_MAGIC)) {
      throw new Error("preview.png 魔数校验失败，仅允许合法 PNG 图片");
    }
  } finally {
    fs.closeSync(fd);
  }
  return true;
}

export function assertNoExecutableFiles(dirPath: string): void {
  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile() && FORBIDDEN_CODE_EXT_RE.test(entry.name)) {
        throw new Error(`主题包目录包含禁止的代码或样式文件：${entry.name}`);
      }
    }
  }
}

export function computeStableRevision(rawText: string, mtimeMs: number): number {
  const digest = crypto.createHash("sha256").update(rawText).digest();
  const hashInt = digest.readUInt32BE(0);
  const timeLow = Math.floor(mtimeMs) >>> 0;
  return (hashInt ^ timeLow) >>> 0 || 1;
}

export function computeBundleRevision(
  rawFiles: ReadonlyMap<string, string>,
  latestMtimeMs: number,
): number {
  const hash = crypto.createHash("sha256");
  const sortedKeys = Array.from(rawFiles.keys()).sort();
  for (const key of sortedKeys) {
    hash.update(key);
    hash.update("\0");
    hash.update(rawFiles.get(key) ?? "");
    hash.update("\0");
  }
  const digest = hash.digest();
  const hashInt = digest.readUInt32BE(0);
  const timeLow = Math.floor(latestMtimeMs) >>> 0;
  return (hashInt ^ timeLow) >>> 0 || 1;
}

export function parseThemeJsoncObject(
  rawText: string,
  label = "theme.json",
): Record<string, unknown> {
  if (!rawText.trim()) {
    throw new Error(`${label} 内容为空`);
  }
  // 语法树前置扫描：在实例化对象前直接拦截 __proto__ / constructor / css / script 等危险属性名
  let forbiddenFound: string | null = null;
  visitJsonc(
    rawText,
    {
      onObjectProperty(property) {
        if (!forbiddenFound && FORBIDDEN_PROP_KEYS.has(property)) {
          forbiddenFound = property;
        }
      },
    },
    { allowTrailingComma: true, disallowComments: false },
  );
  if (forbiddenFound) {
    throw new Error(`${label} 包含禁止的字段：${forbiddenFound}`);
  }

  const errors: ParseError[] = [];
  const parsed = parseJsonc(rawText, errors, {
    allowTrailingComma: true,
    disallowComments: false,
  }) as unknown;

  if (errors.length > 0) {
    const first = errors[0];
    throw new Error(
      `${label} 不是有效的 JSON / JSONC 格式（${printParseErrorCode(first.error)} @ offset ${first.offset}）`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${label} 顶层必须是 JSON 对象`);
  }
  return parsed as Record<string, unknown>;
}

export function hasThemePackEntryFile(dirPath: string): boolean {
  return (
    fs.existsSync(path.join(dirPath, "manifest.json")) ||
    fs.existsSync(path.join(dirPath, "theme.json"))
  );
}

function decodeUtf8Strict(buf: Buffer, label: string): string {
  if (buf.byteLength > MAX_THEME_JSON_BYTES) {
    throw new Error(`${label} 体积超出 256 KB 上限`);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw new Error(`${label} 必须是有效的 UTF-8 编码`);
  }
}

export function assembleThemePackFromEntries(
  entries: ReadonlyArray<{ relPath: string; data: Buffer }>,
  latestMtimeMs = Date.now(),
): LoadedThemePackBundle {
  const jsonEntries = new Map<string, string>();
  let previewPng: Buffer | undefined;
  let totalJsonBytes = 0;

  for (const item of entries) {
    const cleanRel = item.relPath.replace(/\\/g, "/").replace(/^\/+/, "");
    const parts = cleanRel.split("/").filter(Boolean);
    if (parts.length === 0) continue;
    const baseLower = parts[parts.length - 1].toLowerCase();
    if (IGNORED_META_FILES.has(baseLower)) continue;
    if (FORBIDDEN_CODE_EXT_RE.test(baseLower)) {
      throw new Error(`主题包包含禁止的代码或样式文件：${parts[parts.length - 1]}`);
    }

    if (cleanRel === "preview.png") {
      validatePreviewPngBuffer(item.data);
      previewPng = item.data;
      continue;
    }

    if (
      cleanRel === "theme.json" ||
      cleanRel === "manifest.json" ||
      cleanRel === "style.json"
    ) {
      totalJsonBytes += item.data.byteLength;
      if (totalJsonBytes > MAX_TOTAL_PACK_JSON_BYTES) {
        throw new Error("主题包 JSON 配置总体积超出 512 KB 上限");
      }
      jsonEntries.set(cleanRel, decodeUtf8Strict(item.data, cleanRel));
      continue;
    }

    if (parts.length === 2 && parts[0] === "schemes") {
      if (!SCHEME_FILE_RE.test(parts[1])) {
        throw new Error(
          `schemes/ 目录下存在命名不规范或未授权的文件：${cleanRel}（仅允许小写字母、数字、连字符与下划线的 .json 文件）`,
        );
      }
      totalJsonBytes += item.data.byteLength;
      if (totalJsonBytes > MAX_TOTAL_PACK_JSON_BYTES) {
        throw new Error("主题包 JSON 配置总体积超出 512 KB 上限");
      }
      const canonicalRel = `schemes/${parts[1].replace(/\.jsonc$/i, ".json")}`;
      if (jsonEntries.has(canonicalRel)) {
        throw new Error(`schemes/ 目录下存在重复配色文件：${parts[1]}`);
      }
      jsonEntries.set(canonicalRel, decodeUtf8Strict(item.data, cleanRel));
      continue;
    }

    throw new Error(
      `主题包发现未授权文件：${cleanRel}（仅允许 manifest.json、style.json、schemes/*.json、theme.json 与可选 preview.png）`,
    );
  }

  const hasManifest = jsonEntries.has("manifest.json");
  const hasSingleTheme = jsonEntries.has("theme.json");

  if (hasManifest && hasSingleTheme) {
    throw new Error("主题包内不能同时混放 manifest.json 与旧版单文件 theme.json");
  }
  if (!hasManifest && !hasSingleTheme) {
    throw new Error("主题包根目录缺少必需的 manifest.json（或兼容单文件 theme.json）");
  }

  // 形态 B：兼容单文件 theme.json
  if (hasSingleTheme) {
    if (jsonEntries.size > 1) {
      const extra = Array.from(jsonEntries.keys()).filter((k) => k !== "theme.json");
      throw new Error(`单文件 theme.json 模式下不允许混放 ${extra.join(", ")}`);
    }
    const rawText = jsonEntries.get("theme.json")!;
    const parsed = parseThemeJsoncObject(rawText, "theme.json");
    return {
      mode: "single",
      assembled: parsed,
      rawFiles: jsonEntries,
      ...(previewPng ? { previewPng } : {}),
      hasPreview: Boolean(previewPng),
      revision: computeBundleRevision(jsonEntries, latestMtimeMs),
    };
  }

  // 形态 A：多文件模块化 manifest.json + [style.json] + [schemes/*.json]
  const manifestObj = parseThemeJsoncObject(
    jsonEntries.get("manifest.json")!,
    "manifest.json",
  );
  const schemaVersion = manifestObj.schemaVersion === undefined ? 1 : manifestObj.schemaVersion;
  assertThemeSchemaVersion(schemaVersion);
  for (const key of Object.keys(manifestObj)) {
    if (!MANIFEST_ALLOWED_KEYS.has(key)) {
      throw new Error(`manifest.json 包含未授权的字段：${key}`);
    }
  }

  const packId =
    typeof manifestObj.id === "string" ? manifestObj.id.trim() : "";
  const kind =
    manifestObj.kind !== undefined ? manifestObj.kind : "style-pack";

  const assembled: Record<string, unknown> = {
    schemaVersion,
    kind,
  };
  for (const field of [
    "id",
    "name",
    "description",
    "order",
    "author",
    "version",
    "targetStyle",
    "defaultScheme",
    "defaultThemeId",
    "colorSystem",
    "family",
    "seed",
    "secondarySeed",
    "tertiarySeed",
    "chromaBoost",
    "overrides",
  ] as const) {
    if (manifestObj[field] !== undefined) {
      assembled[field] = manifestObj[field];
    }
  }

  // 合并可选 style.json
  if (jsonEntries.has("style.json")) {
    const styleObj = parseThemeJsoncObject(
      jsonEntries.get("style.json")!,
      "style.json",
    );
    for (const key of Object.keys(styleObj)) {
      if (!STYLE_FILE_ALLOWED_KEYS.has(key)) {
        throw new Error(`style.json 包含未授权的字段：${key}`);
      }
    }
    if (styleObj.craft !== undefined) {
      if (
        !styleObj.craft ||
        typeof styleObj.craft !== "object" ||
        Array.isArray(styleObj.craft)
      ) {
        throw new Error("style.json 中的 craft 必须是对象");
      }
      assembled.craft = { ...(styleObj.craft as Record<string, unknown>) };
    }
    if (styleObj.dialogLayout !== undefined) {
      const craftTarget =
        (assembled.craft as Record<string, unknown> | undefined) ?? {};
      if (
        craftTarget.dialogLayout !== undefined &&
        craftTarget.dialogLayout !== styleObj.dialogLayout
      ) {
        throw new Error("style.json 顶层 dialogLayout 与 craft.dialogLayout 冲突");
      }
      assembled.craft = { ...craftTarget, dialogLayout: styleObj.dialogLayout };
    }
    for (const section of [
      "shape",
      "state",
      "elevation",
      "typography",
      "layout",
      "motion",
      "ui",
      "capabilities",
    ] as const) {
      if (styleObj[section] !== undefined) {
        assembled[section] = styleObj[section];
      }
    }
  }

  // 扫描并组装可选 schemes/*.json
  const schemeFileKeys = Array.from(jsonEntries.keys())
    .filter((k) => k.startsWith("schemes/"))
    .sort((a, b) => a.localeCompare(b));

  if (schemeFileKeys.length > MAX_SCHEMES_PER_PACK) {
    throw new Error(`schemes/ 配色文件数量超出 ${MAX_SCHEMES_PER_PACK} 个上限`);
  }

  if (schemeFileKeys.length > 0) {
    if (kind !== "style-pack") {
      throw new Error("仅 kind 为 style-pack 的主题包可包含 schemes/ 目录");
    }

    let explicitOrderList: string[] = [];
    if (manifestObj.schemeOrder !== undefined) {
      if (
        !Array.isArray(manifestObj.schemeOrder) ||
        manifestObj.schemeOrder.some((v) => typeof v !== "string" || !v.trim())
      ) {
        throw new Error("manifest.json 的 schemeOrder 必须是非空字符串数组");
      }
      explicitOrderList = manifestObj.schemeOrder.map((v) => v.trim());
    }

    const defaultIdCandidate =
      typeof manifestObj.defaultScheme === "string"
        ? manifestObj.defaultScheme.trim()
        : typeof manifestObj.defaultThemeId === "string"
          ? manifestObj.defaultThemeId.trim()
          : "";

    const parsedSchemes: Array<{
      stem: string;
      id: string;
      order: number;
      data: Record<string, unknown>;
    }> = [];

    for (const relKey of schemeFileKeys) {
      const fileName = relKey.slice("schemes/".length);
      const stem = fileName.replace(/\.jsonc?$/i, "");
      const obj = parseThemeJsoncObject(jsonEntries.get(relKey)!, relKey);
      const fallbackId = packId ? `${packId}-${stem}` : stem;
      const schemeId =
        typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : fallbackId;
      const numericOrder =
        typeof obj.order === "number" && Number.isFinite(obj.order)
          ? obj.order
          : 1000;
      parsedSchemes.push({
        stem,
        id: schemeId,
        order: numericOrder,
        data: { ...obj, id: schemeId },
      });
    }

    const explicitRank = (entry: { stem: string; id: string }): number => {
      if (explicitOrderList.length === 0) return Number.MAX_SAFE_INTEGER;
      const idxById = explicitOrderList.indexOf(entry.id);
      if (idxById >= 0) return idxById;
      const idxByStem = explicitOrderList.indexOf(entry.stem);
      if (idxByStem >= 0) return idxByStem;
      return Number.MAX_SAFE_INTEGER;
    };

    parsedSchemes.sort((a, b) => {
      const ra = explicitRank(a);
      const rb = explicitRank(b);
      if (ra !== rb) return ra - rb;
      if (a.order !== b.order) return a.order - b.order;
      const aIsDefault =
        defaultIdCandidate && (a.id === defaultIdCandidate || a.stem === defaultIdCandidate);
      const bIsDefault =
        defaultIdCandidate && (b.id === defaultIdCandidate || b.stem === defaultIdCandidate);
      if (aIsDefault && !bIsDefault) return -1;
      if (!aIsDefault && bIsDefault) return 1;
      return a.stem.localeCompare(b.stem);
    });

    if (
      defaultIdCandidate &&
      !parsedSchemes.some((s) => s.id === defaultIdCandidate)
    ) {
      const byStem = parsedSchemes.find((s) => s.stem === defaultIdCandidate);
      if (byStem) {
        if (assembled.defaultScheme !== undefined) assembled.defaultScheme = byStem.id;
        if (assembled.defaultThemeId !== undefined) assembled.defaultThemeId = byStem.id;
      }
    }

    assembled.schemes = parsedSchemes.map((s) => s.data);
  }

  return {
    mode: "modular",
    assembled,
    rawFiles: jsonEntries,
    ...(previewPng ? { previewPng } : {}),
    hasPreview: Boolean(previewPng),
    revision: computeBundleRevision(jsonEntries, latestMtimeMs),
  };
}

export function readThemePackDirectory(
  packDir: string,
  options: { includePreviewBuffer?: boolean } = {},
): LoadedThemePackBundle {
  assertNoExecutableFiles(packDir);
  const entries: Array<{ relPath: string; data: Buffer }> = [];
  let latestMtimeMs = 0;

  const walk = (currentDir: string, relPrefix: string) => {
    for (const dirent of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (IGNORED_META_FILES.has(dirent.name.toLowerCase())) continue;
      if (dirent.name.startsWith(".")) continue;
      const fullPath = path.join(currentDir, dirent.name);
      const relPath = relPrefix ? `${relPrefix}/${dirent.name}` : dirent.name;
      if (dirent.isDirectory()) {
        if (relPath !== "schemes") {
          throw new Error(`主题包目录包含未授权的子文件夹：${relPath}`);
        }
        walk(fullPath, relPath);
      } else if (dirent.isFile()) {
        const stat = fs.statSync(fullPath);
        if (stat.mtimeMs > latestMtimeMs) latestMtimeMs = stat.mtimeMs;
        if (relPath === "preview.png") {
          if (stat.size > MAX_PREVIEW_BYTES) {
            throw new Error("preview.png 体积超出 512 KB 上限");
          }
          if (options.includePreviewBuffer) {
            entries.push({ relPath, data: fs.readFileSync(fullPath) });
          } else {
            validatePreviewPngFile(packDir);
          }
        } else {
          if (stat.size > MAX_THEME_JSON_BYTES) {
            throw new Error(`${relPath} 体积超出 256 KB 上限`);
          }
          entries.push({ relPath, data: fs.readFileSync(fullPath) });
        }
      }
    }
  };

  walk(packDir, "");
  const hasDiskPreview =
    !options.includePreviewBuffer && fs.existsSync(path.join(packDir, "preview.png"));
  const loaded = assembleThemePackFromEntries(entries, latestMtimeMs || Date.now());
  if (hasDiskPreview) {
    loaded.hasPreview = true;
  }
  return loaded;
}

export function writeThemePackBundleToDirectory(
  targetDir: string,
  bundle: LoadedThemePackBundle,
): void {
  fs.mkdirSync(targetDir, { recursive: true });
  for (const [relPath, rawText] of bundle.rawFiles.entries()) {
    const dest = path.join(targetDir, ...relPath.split("/"));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const normalizedText = rawText.endsWith("\n") ? rawText : `${rawText}\n`;
    fs.writeFileSync(dest, normalizedText, "utf-8");
  }
  if (bundle.previewPng) {
    validatePreviewPngBuffer(bundle.previewPng);
    fs.writeFileSync(path.join(targetDir, "preview.png"), bundle.previewPng);
  }
}
