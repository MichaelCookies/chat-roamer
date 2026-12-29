import zlib from "node:zlib";
import {
  FORBIDDEN_CODE_EXT_RE,
  assembleThemePackFromEntries,
  type LoadedThemePackBundle,
} from "./theme-pack-fs";

const MAX_ZIP_BYTES = 1024 * 1024;
const MAX_ZIP_UNCOMPRESSED_BYTES = 1024 * 1024;
const MAX_ZIP_ENTRIES = 40;
export const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

const IGNORED_META_FILES = new Set([".ds_store", "thumbs.db", "desktop.ini"]);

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

// 只打包已通过目录解析的声明文件和预览，不复制任意目录条目。
// UTF-8、无扩展字段的标准 ZIP；发行物和首次预装使用同一份字节。
export function createThemeZip(bundle: LoadedThemePackBundle): Buffer {
  const files: { name: string; data: Buffer }[] = [...bundle.rawFiles].map(([name, text]) => ({ name, data: Buffer.from(text) }));
  if (bundle.previewPng) files.push({ name: "preview.png", data: bundle.previewPng });
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name);
    const compressed = zlib.deflateRawSync(file.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(33, 12); // DOS date: 1980-01-01
    local.writeUInt32LE(zlib.crc32(file.data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(file.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    parts.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const entries = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(entries.length, 12);
  end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...parts, entries, end]);
  if (zip.length > MAX_ZIP_BYTES) throw new Error("生成的主题包超过 ZIP 导入上限");
  return zip;
}
