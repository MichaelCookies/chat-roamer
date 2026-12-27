import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";
import {
  parseProductCliArgs,
  resolveProductConfig,
  resolveProductLogoAsset,
} from "./product-config.mjs";

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export function encodePngRgba(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", compressed),
    makeChunk("IEND", Buffer.alloc(0)),
  ]);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

export function decodePngRgba(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("无效的 PNG 图像文件头");
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks = [];
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
    const data = buf.subarray(offset + 8, offset + 8 + len);
    offset += 12 + len;
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === "IDAT") {
      idatChunks.push(data);
    } else if (type === "IEND") {
      break;
    }
  }
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 2)) {
    throw new Error(`不支持的源 PNG 参数: bitDepth=${bitDepth}, colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const scanlineBytes = width * bpp;
  const unpacked = Buffer.alloc(width * height * bpp);
  const rgba = Buffer.alloc(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (scanlineBytes + 1)];
    const srcStart = y * (scanlineBytes + 1) + 1;
    const dstStart = y * scanlineBytes;
    const prevStart = (y - 1) * scanlineBytes;
    for (let x = 0; x < scanlineBytes; x += 1) {
      const val = raw[srcStart + x];
      const a = x >= bpp ? unpacked[dstStart + x - bpp] : 0;
      const b = y > 0 ? unpacked[prevStart + x] : 0;
      const c = y > 0 && x >= bpp ? unpacked[prevStart + x - bpp] : 0;
      let recon = val;
      if (filter === 1) recon = (val + a) & 0xff;
      else if (filter === 2) recon = (val + b) & 0xff;
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      unpacked[dstStart + x] = recon;
    }
  }

  for (let i = 0, j = 0; i < width * height; i += 1) {
    const src = i * bpp;
    rgba[j++] = unpacked[src];
    rgba[j++] = unpacked[src + 1];
    rgba[j++] = unpacked[src + 2];
    rgba[j++] = bpp === 4 ? unpacked[src + 3] : 255;
  }
  return { width, height, rgba };
}

function downsamplePremultiplied(srcWidth, srcHeight, srcRgba, targetSize) {
  if (srcWidth === targetSize && srcHeight === targetSize) {
    return srcRgba;
  }
  const out = Buffer.alloc(targetSize * targetSize * 4);
  const scaleX = srcWidth / targetSize;
  const scaleY = srcHeight / targetSize;

  for (let ty = 0; ty < targetSize; ty += 1) {
    const sy0 = ty * scaleY;
    const sy1 = (ty + 1) * scaleY;
    const iy0 = Math.max(0, Math.floor(sy0));
    const iy1 = Math.min(srcHeight - 1, Math.floor(sy1 - 1e-6));
    for (let tx = 0; tx < targetSize; tx += 1) {
      const sx0 = tx * scaleX;
      const sx1 = (tx + 1) * scaleX;
      const ix0 = Math.max(0, Math.floor(sx0));
      const ix1 = Math.min(srcWidth - 1, Math.floor(sx1 - 1e-6));

      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      let wSum = 0;
      for (let iy = iy0; iy <= iy1; iy += 1) {
        const wy = Math.min(iy + 1, sy1) - Math.max(iy, sy0);
        for (let ix = ix0; ix <= ix1; ix += 1) {
          const wx = Math.min(ix + 1, sx1) - Math.max(ix, sx0);
          const w = wx * wy;
          const idx = (iy * srcWidth + ix) * 4;
          const a = srcRgba[idx + 3] / 255;
          pr += srcRgba[idx] * a * w;
          pg += srcRgba[idx + 1] * a * w;
          pb += srcRgba[idx + 2] * a * w;
          pa += a * w;
          wSum += w;
        }
      }

      const dst = (ty * targetSize + tx) * 4;
      const avgA = pa / wSum;
      if (avgA <= 1e-4) {
        out[dst] = 0;
        out[dst + 1] = 0;
        out[dst + 2] = 0;
        out[dst + 3] = 0;
      } else {
        out[dst] = Math.min(255, Math.round(pr / wSum / avgA));
        out[dst + 1] = Math.min(255, Math.round(pg / wSum / avgA));
        out[dst + 2] = Math.min(255, Math.round(pb / wSum / avgA));
        out[dst + 3] = Math.min(255, Math.round(avgA * 255));
      }
    }
  }
  return out;
}

function buildIcoFromPngs(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);

  const dir = Buffer.alloc(16 * count);
  let offset = 6 + dir.length;

  for (let i = 0; i < count; i += 1) {
    const { size, png } = entries[i];
    const base = i * 16;
    dir[base] = size >= 256 ? 0 : size;
    dir[base + 1] = size >= 256 ? 0 : size;
    dir[base + 2] = 0;
    dir[base + 3] = 0;
    dir.writeUInt16LE(1, base + 4);
    dir.writeUInt16LE(32, base + 6);
    dir.writeUInt32LE(png.length, base + 8);
    dir.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return Buffer.concat([header, dir, ...entries.map((e) => e.png)]);
}

function loadMasterLogoRgba(sourceLogoPath, svg2pngExePath) {
  const resolved = path.resolve(sourceLogoPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`未找到品牌图标源文件: ${resolved}`);
  }
  if (/\.png$/i.test(resolved)) {
    return decodePngRgba(fs.readFileSync(resolved));
  }
  if (/\.svg$/i.test(resolved)) {
    if (!svg2pngExePath || !fs.existsSync(svg2pngExePath)) {
      throw new Error(`渲染 SVG 品牌图标为 Windows .ico 需要原生 Direct2D 光栅工具: ${svg2pngExePath || "<missing>"}`);
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "roamer-svg2png-"));
    const tmpPng = path.join(tmpDir, "raster-512.png");
    try {
      const res = spawnSync(svg2pngExePath, [resolved, tmpPng, "512"], {
        encoding: "utf-8",
        windowsHide: true,
      });
      if (res.status !== 0 || !fs.existsSync(tmpPng)) {
        throw new Error(
          `Direct2D SVG 光栅化失败 (${resolved}): ${(res.stderr || res.stdout || "").trim()}`,
        );
      }
      return decodePngRgba(fs.readFileSync(tmpPng));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
  throw new Error(`不支持的品牌图标格式: ${resolved}`);
}

export function generateProfileIcons({ sourceLogoPath, outDir, svg2pngExePath }) {
  const master = loadMasterLogoRgba(sourceLogoPath, svg2pngExePath);
  const resolvedOut = path.resolve(outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  const sizes = [16, 24, 32, 48, 256];
  const entries = sizes.map((size) => {
    const scaled = downsamplePremultiplied(master.width, master.height, master.rgba, size);
    return { size, png: encodePngRgba(size, scaled) };
  });

  const png256 = entries[entries.length - 1].png;
  const icoBuf = buildIcoFromPngs(entries);

  const pngPath = path.join(resolvedOut, "icon.png");
  const icoPath = path.join(resolvedOut, "icon.ico");
  fs.writeFileSync(pngPath, png256);
  fs.writeFileSync(icoPath, icoBuf);

  return { pngPath, icoPath, pngBytes: png256.length, icoBytes: icoBuf.length };
}

const isMainModule =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const rootDir = process.cwd();
  const cliOpts = parseProductCliArgs(process.argv.slice(2), process.env);
  const resolved = resolveProductConfig({ rootDir, ...cliOpts, env: process.env });
  const logoAsset = resolveProductLogoAsset(rootDir, resolved.product);
  let svg2pngExePath = process.env.ROAMER_SVG2PNG_EXE || "";
  if (logoAsset.kind === "svg" && !svg2pngExePath) {
    const { ensureInstallerNativeTools } = await import("./build-installer-webview2.mjs");
    const tools = await ensureInstallerNativeTools(rootDir);
    svg2pngExePath = tools.svg2pngExePath;
  }
  const out = generateProfileIcons({
    sourceLogoPath: logoAsset.absPath,
    outDir: resolved.paths.installerUiDir,
    svg2pngExePath,
  });
  // 默认 Profile 同步更新 desktop/assets 基线图标
  if (resolved.profileId === "default") {
    const legacyAssetsDir = path.join(rootDir, "desktop", "assets");
    fs.mkdirSync(legacyAssetsDir, { recursive: true });
    fs.copyFileSync(out.pngPath, path.join(legacyAssetsDir, "icon.png"));
    fs.copyFileSync(out.icoPath, path.join(legacyAssetsDir, "icon.ico"));
  }
  console.log(
    `Generated ${path.relative(rootDir, out.pngPath)} (${out.pngBytes} B) and ${path.relative(rootDir, out.icoPath)} (${out.icoBytes} B) from ${logoAsset.relPath}`,
  );
}
