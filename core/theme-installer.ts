import fs from "node:fs";
import path from "node:path";
import { compileDeclarativeThemePack } from "../shared/theme-schema";
import { extractThemeZipBuffer, ZIP_MAGIC } from "./theme-archive";
import type { ThemePackLoader } from "./theme-loader";
import {
  assembleThemePackFromEntries,
  MAX_THEME_JSON_BYTES,
  readThemePackDirectory,
  type LoadedThemePackBundle,
} from "./theme-pack-fs";
import { commitThemeBundle, installedThemeDirectory, SAFE_PACK_ID_RE } from "./theme-store";

export { extractThemeZipBuffer } from "./theme-archive";

function isInside(parentDir: string, childPath: string): boolean {
  const rel = path.relative(parentDir, childPath);
  return (
    Boolean(rel) &&
    !path.isAbsolute(rel) &&
    rel !== ".." &&
    !rel.startsWith(`..${path.sep}`)
  );
}

export class ThemeInstaller {
  constructor(private readonly loader: ThemePackLoader) {}

  private ensureRoot(): string {
    const root = path.resolve(this.loader.dataThemesDir);
    fs.mkdirSync(root, { recursive: true });
    return root;
  }

  private validateAndCommit(bundle: LoadedThemePackBundle): string {
    const id = String(bundle.assembled.id ?? "");
    const { reservedIds, knownStylePacks } = this.loader.getReservedContext(id);
    const compiled = compileDeclarativeThemePack(bundle.assembled, {
      origin: "user",
      revision: bundle.revision,
      hasPreview: bundle.hasPreview,
      forbidIds: reservedIds,
      knownStylePacks,
    });

    const packId = compiled.packId;
    const root = this.ensureRoot();
    commitThemeBundle(root, packId, bundle, "user");
    return packId;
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
    this.loader.ensurePreinstalled();
    const root = this.ensureRoot();
    const { targetDir } = installedThemeDirectory(root, cleanId);
    fs.rmSync(targetDir, { recursive: true, force: true });
  }
}
