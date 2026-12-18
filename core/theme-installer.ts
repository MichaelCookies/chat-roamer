import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { compileDeclarativeThemePack } from "../shared/theme-schema";
import {
  FORBIDDEN_CODE_EXT_RE,
  MAX_THEME_JSON_BYTES,
  SAFE_PACK_ID_RE,
  ThemePackLoader,
} from "./theme-loader";
import {
  assembleThemePackFromEntries,
  readThemePackDirectory,
  writeThemePackBundleToDirectory,
  type LoadedThemePackBundle,
} from "./theme-pack-fs";

const MAX_ZIP_BYTES = 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_BYTES = 1024 * 1024;
const MAX_ZIP_ENTRIES = 40;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const IGNORED_META_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

function isInside(parentDir: string, childPath: string): boolean {
  const rel = path.relative(parentDir, childPath);
  return (
    Boolean(rel) &&
    !path.isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`)
  );
}

export function extractThemeZipBuffer(zipBuf: Buffer): LoadedThemePackBundle {
  if (zipBuf.byteLength > MAX_ZIP_BYTES) {
    throw new Error("主题压缩包体积超出 1 MB 上限");
  }
  if (zipBuf.byteLength < 22 || !zipBuf.subarray(0, 4).equals(ZIP_MAGIC)) {
    throw new Error("无效的 ZIP 主题包文件");
  }

  let eocdOffset = -1;
  const minEocd = Math.max(0, zipBuf.byteLength - 65557);
  for (let i = zipBuf.byteLength - 22; i >= minEocd; i -= 1) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("ZIP 主题包目录结构损坏");
  }

  const entryCount = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
  if (entryCount === 0 || entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`ZIP 主题包文件数量异常（上限 ${MAX_ZIP_ENTRIES} 个条目）`);
  }
  if (cdOffset + cdSize > eocdOffset) {
    throw new Error("ZIP 中央目录偏移越界");
  }

  const rawEntries: Array<{ segments: string[]; data: Buffer }> = [];
  let totalUncompressed = 0;
  let cursor = cdOffset;

  for (let idx = 0; idx < entryCount; idx += 1) {
    if (cursor + 46 > eocdOffset || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      throw new Error("ZIP 中央目录头损坏");
    }
    const flags = zipBuf.readUInt16LE(cursor + 8);
    if ((flags & 0x01) !== 0) {
      throw new Error("不支持加密的 ZIP 主题包");
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    if (method !== 0 && method !== 8) {
      throw new Error(`不支持的 ZIP 压缩算法（method=${method}）`);
    }
    const compSize = zipBuf.readUInt32LE(cursor + 20);
    const uncompSize = zipBuf.readUInt32LE(cursor + 24);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localOffset = zipBuf.readUInt32LE(cursor + 42);

    const nameEnd = cursor + 46 + nameLen;
    if (nameEnd + extraLen + commentLen > eocdOffset) {
      throw new Error("ZIP 条目元数据越界");
    }
    const rawName = zipBuf.subarray(cursor + 46, nameEnd).toString("utf-8");
    cursor = nameEnd + extraLen + commentLen;

    if (/[\u0000-\u001f]/.test(rawName) || rawName.includes(":")) {
      throw new Error(`ZIP 包含非法文件路径：${rawName}`);
    }
    const normalized = rawName.replace(/\\/g, "/");
    const isDir = normalized.endsWith("/");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.some((seg) => seg === "." || seg === "..")) {
      throw new Error(`ZIP 包含禁止的路径穿越条目：${rawName}`);
    }
    if (parts.length === 0 || isDir) continue;
    if (parts[0] === "__MACOSX") continue;
    const baseLower = parts[parts.length - 1].toLowerCase();
    if (IGNORED_META_FILES.has(baseLower)) continue;

    if (FORBIDDEN_CODE_EXT_RE.test(baseLower)) {
      throw new Error(`主题包包含禁止的代码或样式文件：${parts[parts.length - 1]}`);
    }

    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error("ZIP 解压后总体积超出 1 MB 上限");
    }

    if (
      localOffset + 30 > zipBuf.byteLength ||
      zipBuf.readUInt32LE(localOffset) !== 0x04034b50
    ) {
      throw new Error("ZIP 本地文件头损坏");
    }
    const localNameLen = zipBuf.readUInt16LE(localOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > zipBuf.byteLength) {
      throw new Error("ZIP 文件数据块越界");
    }

    const compressedSlice = zipBuf.subarray(dataStart, dataEnd);
    const data =
      method === 0
        ? Buffer.from(compressedSlice)
        : zlib.inflateRawSync(compressedSlice, {
            maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES,
          });
    if (data.byteLength !== uncompSize) {
      throw new Error(`ZIP 文件长度校验不匹配：${rawName}`);
    }
    rawEntries.push({ segments: parts, data });
  }

  if (rawEntries.length === 0) {
    throw new Error("ZIP 主题包为空");
  }

  // 若所有条目位于同一个顶层包裹文件夹下（且该文件夹名不是包内子目录 schemes），自动剥离该顶层目录
  const firstTop = rawEntries[0].segments[0];
  const canUnwrapTop =
    firstTop !== "schemes" &&
    rawEntries.every((e) => e.segments.length >= 2 && e.segments[0] === firstTop);
  const files = rawEntries.map((e) => ({
    relPath: (canUnwrapTop ? e.segments.slice(1) : e.segments).join("/"),
    data: e.data,
  }));

  return assembleThemePackFromEntries(files, Date.now());
}

export class ThemeInstaller {
  constructor(private readonly loader: ThemePackLoader) {}

  private ensureRoot(): string {
    const root = path.resolve(this.loader.dataThemesDir);
    fs.mkdirSync(root, { recursive: true });
    return root;
  }

  private validateAndCommit(bundle: LoadedThemePackBundle): string {
    const { reservedIds, knownStylePacks } = this.loader.getReservedContext();
    const compiled = compileDeclarativeThemePack(bundle.assembled, {
      origin: "user",
      revision: bundle.revision,
      hasPreview: bundle.hasPreview,
      forbidIds: reservedIds,
      knownStylePacks,
    });

    const packId = compiled.packId;
    if (!SAFE_PACK_ID_RE.test(packId) || reservedIds.has(packId)) {
      throw new Error(`主题 ID "${packId}" 与内置主题冲突，请使用独立标识`);
    }

    const root = this.ensureRoot();
    const stageDir = fs.mkdtempSync(path.join(root, ".stage-"));
    const targetDir = path.join(root, packId);
    const backupDir = path.join(root, `.backup-${randomUUID()}`);
    let hadExisting = false;

    try {
      writeThemePackBundleToDirectory(stageDir, bundle);

      if (fs.existsSync(targetDir)) {
        hadExisting = true;
        fs.renameSync(targetDir, backupDir);
      }
      fs.renameSync(stageDir, targetDir);
      if (hadExisting) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
      return packId;
    } catch (err) {
      if (!fs.existsSync(targetDir) && hadExisting && fs.existsSync(backupDir)) {
        try {
          fs.renameSync(backupDir, targetDir);
        } catch {
          // ignore rollback error
        }
      }
      if (fs.existsSync(stageDir)) {
        fs.rmSync(stageDir, { recursive: true, force: true });
      }
      if (fs.existsSync(backupDir)) {
        fs.rmSync(backupDir, { recursive: true, force: true });
      }
      throw err;
    }
  }

  importBuffer(filename: string, rawBuffer: Buffer): string {
    const cleanName = String(filename || "").trim().toLowerCase();
    const isZip =
      cleanName.endsWith(".zip") ||
      (rawBuffer.byteLength >= 4 && rawBuffer.subarray(0, 4).equals(ZIP_MAGIC));

    if (isZip) {
      const bundle = extractThemeZipBuffer(rawBuffer);
      return this.validateAndCommit(bundle);
    }

    if (rawBuffer.byteLength === 0) {
      throw new Error("导入的主题文件为空");
    }
    if (rawBuffer.byteLength > MAX_THEME_JSON_BYTES) {
      throw new Error("主题 JSON 文件体积超出 256 KB 上限");
    }
    const bundle = assembleThemePackFromEntries(
      [{ relPath: "theme.json", data: rawBuffer }],
      Date.now(),
    );
    return this.validateAndCommit(bundle);
  }

  importDirectory(dirPath: string): string {
    const trimmed = String(dirPath || "").trim();
    if (!trimmed) {
      throw new Error("请指定要导入的本地主题目录");
    }
    const resolved = path.resolve(trimmed);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error("指定的本地主题目录不存在");
    }
    const root = this.ensureRoot();
    if (resolved === root || isInside(root, resolved)) {
      throw new Error("请从应用受管主题目录之外选择主题文件夹");
    }

    const bundle = readThemePackDirectory(resolved, {
      includePreviewBuffer: true,
    });
    return this.validateAndCommit(bundle);
  }

  removePack(packId: string): void {
    const cleanId = String(packId || "").trim();
    if (!SAFE_PACK_ID_RE.test(cleanId)) {
      throw new Error("无效的主题包标识");
    }
    const { reservedIds } = this.loader.getReservedContext();
    if (reservedIds.has(cleanId)) {
      throw new Error(`不能移除内置主题包 (${cleanId})`);
    }
    const root = this.ensureRoot();
    const targetDir = path.join(root, cleanId);
    if (!isInside(root, targetDir) || !fs.existsSync(targetDir)) {
      throw new Error(`未找到已安装的外部主题包：${cleanId}`);
    }
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
}
