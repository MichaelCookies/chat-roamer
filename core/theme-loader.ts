import fs from "node:fs";
import path from "node:path";
import { getProductConfig } from "../shared/product";
import {
  assembleThemeCatalog,
  fallbackTheme,
  type ColorSchemeSeedSpec,
  type Md3eThemePackage,
  type StylePackPackage,
  type ThemePackOrigin,
} from "../shared/theme";
import {
  compileDeclarativeThemePack,
  validateThemeReadability,
  type CompiledDeclarativeThemePack,
} from "../shared/theme-schema";
import {
  FORBIDDEN_CODE_EXT_RE,
  MAX_PREVIEW_BYTES,
  MAX_THEME_JSON_BYTES,
  PNG_MAGIC,
  assertNoExecutableFiles,
  computeStableRevision,
  hasThemePackEntryFile,
  readThemePackDirectory,
  validatePreviewPngBuffer,
  validatePreviewPngFile,
} from "./theme-pack-fs";
import { createThemeZip, extractThemeZipBuffer } from "./theme-archive";
import { commitThemeBundle, PRELOAD_TAG, SAFE_PACK_ID_RE } from "./theme-store";

export {
  SAFE_PACK_ID_RE,
  FORBIDDEN_CODE_EXT_RE,
  MAX_PREVIEW_BYTES,
  MAX_THEME_JSON_BYTES,
  PNG_MAGIC,
  assertNoExecutableFiles,
  computeStableRevision,
  validatePreviewPngBuffer,
};
export const validatePreviewPng = validatePreviewPngFile;

export interface ThemePackLoadError {
  id: string;
  error: string;
}

export interface RawThemeDirectoryResult {
  stylePacks: StylePackPackage[];
  themes: Md3eThemePackage[];
  universalSchemes: ColorSchemeSeedSpec[];
  errors: ThemePackLoadError[];
  reservedIds: Set<string>;
}

export interface ThemePackLoadResult {
  stylePacks: StylePackPackage[];
  themes: Md3eThemePackage[];
  errors: ThemePackLoadError[];
  themesDir?: string;
  hasDefaultThemeArchive?: boolean;
}

interface ThemeDirectoryOptions {
  origin?: ThemePackOrigin;
  managed?: boolean;
  allowIds?: ReadonlySet<string>;
  forbidIds?: ReadonlySet<string>;
  knownStylePacks?: ReadonlyMap<string, StylePackPackage>;
}

interface PendingPackCandidate {
  dirName: string;
  origin: ThemePackOrigin;
  parsed: Record<string, unknown>;
  revision: number;
  hasPreview: boolean;
}

export function loadThemeDirectoryRaw(
  rootDir: string,
  options: ThemeDirectoryOptions = {},
): RawThemeDirectoryResult {
  const resolved = path.resolve(rootDir);
  if (!fs.existsSync(resolved)) {
    return {
      stylePacks: [],
      themes: [],
      universalSchemes: [],
      errors: [],
      reservedIds: new Set(),
    };
  }

  const origin: ThemePackOrigin = options.origin ?? "user";
  const stylePacks: StylePackPackage[] = [];
  const themes: Md3eThemePackage[] = [];
  const universalSchemes: ColorSchemeSeedSpec[] = [];
  const errors: ThemePackLoadError[] = [];
  const reservedIds = new Set<string>();
  const knownStyles = new Map<string, StylePackPackage>(
    options.knownStylePacks ? Array.from(options.knownStylePacks.entries()) : [],
  );

  const entries = fs
    .readdirSync(resolved, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .sort((a, b) => a.name.localeCompare(b.name));

  const candidates: PendingPackCandidate[] = [];
  for (const entry of entries) {
    if (options.allowIds && !options.allowIds.has(entry.name)) continue;
    const packDir = path.join(resolved, entry.name);
    if (!hasThemePackEntryFile(packDir)) continue;
    try {
      const bundle = readThemePackDirectory(packDir);
      candidates.push({
        dirName: entry.name,
        origin: options.managed && fs.existsSync(path.join(packDir, PRELOAD_TAG)) ? "bundled" : origin,
        parsed: bundle.assembled,
        revision: bundle.revision,
        hasPreview: bundle.hasPreview,
      });
    } catch (err) {
      errors.push({
        id: entry.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 第一遍先编译独立 style-pack，以便后续同目录内的 color-scheme 可引用新注册的界面风格
  const standalone: PendingPackCandidate[] = [];
  const deferred: PendingPackCandidate[] = [];
  const recordCompiled = (dirName: string, compiled: CompiledDeclarativeThemePack) => {
    if (compiled.packId !== dirName) {
      throw new Error(
        `theme.json 中的 id (${compiled.packId}) 须与目录名 (${dirName}) 一致`,
      );
    }
    reservedIds.add(compiled.packId);
    if (compiled.stylePack) {
      stylePacks.push(compiled.stylePack);
      knownStyles.set(compiled.stylePack.id, compiled.stylePack);
      reservedIds.add(compiled.stylePack.id);
    }
    if (compiled.universalScheme) {
      universalSchemes.push(compiled.universalScheme);
      reservedIds.add(compiled.universalScheme.id);
    } else {
      for (const t of compiled.themes) {
        themes.push(t);
        reservedIds.add(t.id);
      }
    }
  };

  for (const cand of candidates) {
    const isStandaloneStyle =
      cand.parsed.kind === "style-pack" &&
      (cand.parsed.targetStyle === undefined ||
        cand.parsed.targetStyle === cand.parsed.id);
    (isStandaloneStyle ? standalone : deferred).push(cand);
  }
  for (const cand of [...standalone, ...deferred]) {
    try {
      if (cand.parsed.id !== cand.dirName) {
        throw new Error(
          `theme.json 中的 id (${String(cand.parsed.id)}) 须与目录名 (${cand.dirName}) 一致`,
        );
      }
      const compiled = compileDeclarativeThemePack(cand.parsed, {
        revision: cand.revision,
        origin: cand.origin,
        packId: cand.dirName,
        hasPreview: cand.hasPreview,
        forbidIds: options.forbidIds,
        knownStylePacks: knownStyles,
      });
      recordCompiled(cand.dirName, compiled);
    } catch (err) {
      errors.push({
        id: cand.dirName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  stylePacks.sort(
    (a, b) => (a.order ?? 100) - (b.order ?? 100) || a.id.localeCompare(b.id),
  );

  return { stylePacks, themes, universalSchemes, errors, reservedIds };
}

export function loadThemeDirectory(
  rootDir: string,
  options: ThemeDirectoryOptions = {},
): ThemePackLoadResult {
  const raw = loadThemeDirectoryRaw(rootDir, options);
  const assembled = assembleThemeCatalog({
    stylePacks: raw.stylePacks,
    themes: raw.themes,
    universalSchemes: raw.universalSchemes,
  });
  return {
    stylePacks: assembled.stylePacks,
    themes: raw.stylePacks.length > 0 ? assembled.themes : raw.themes,
    errors: raw.errors,
  };
}

export class ThemePackLoader {
  readonly dataThemesDir: string;
  private readonly bundledThemesDir?: string;
  private readonly strictBundled: boolean;
  private readonly preloadErrors: ThemePackLoadError[] = [];
  private readonly unavailableMedia = new Set<string>();

  constructor(options: {
    dataDir: string;
    bundledThemesDir?: string;
    strictBundled?: boolean;
  }) {
    this.dataThemesDir = path.join(path.resolve(options.dataDir), "themes");
    this.bundledThemesDir = options.bundledThemesDir;
    this.strictBundled = Boolean(options.strictBundled);
  }

  private resolveBundledIndexFile(): string | null {
    if (this.bundledThemesDir) {
      const explicit = path.join(this.bundledThemesDir, "index.json");
      if (fs.existsSync(explicit)) return explicit;
      if (this.strictBundled) return null;
    }
    if (process.env.ROAMER_DIST_DIR?.trim()) {
      const envCandidate = path.join(
        path.resolve(process.env.ROAMER_DIST_DIR.trim()),
        "themes",
        "index.json",
      );
      if (fs.existsSync(envCandidate)) return envCandidate;
    }
    const fallbacks = [
      path.join(process.cwd(), "build", "default", "dist", "themes", "index.json"),
      path.join(process.cwd(), "dist", "themes", "index.json"),
    ].filter((candidate) => fs.existsSync(candidate));
    if (fallbacks.length === 0) return null;
    fallbacks.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    return fallbacks[0];
  }

  private resolveBundledSourceDir(): string | null {
    if (this.bundledThemesDir) {
      if (fs.existsSync(this.bundledThemesDir)) return this.bundledThemesDir;
      if (this.strictBundled) return null;
    }
    const repoThemes = path.join(process.cwd(), "themes");
    return fs.existsSync(repoThemes) ? repoThemes : null;
  }

  // 发行目录只是首次安装介质。空 Profile 也要记录首次启动，不能在升级时补装。
  ensurePreinstalled(): void {
    const root = this.dataThemesDir;
    const marker = path.resolve(root, "..", "theme-preloads.json");
    if (fs.existsSync(marker)) return;
    fs.mkdirSync(root, { recursive: true });
    // 单个介质损坏或被物理移除，不应阻止其余包安装，更不能锁死后续导入和卸载。
    this.preloadErrors.length = 0;
    try {
      const allowed = getProductConfig().bundledThemes;
      const index = this.resolveBundledIndexFile();
      const source = index ? null : this.resolveBundledSourceDir();
      let ids: unknown = [];
      if (index) {
        ids = JSON.parse(fs.readFileSync(index, "utf8")).preloads;
      } else if (source) {
        ids = fs.readdirSync(source, { withFileTypes: true })
          .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
          .filter(entry => hasThemePackEntryFile(path.join(source, entry.name)))
          .map(entry => entry.name);
      }
      if (!Array.isArray(ids)) throw new Error("主题索引缺少安装清单，请重新构建主题包");
      for (const id of ids) {
        if (typeof id !== "string" || !SAFE_PACK_ID_RE.test(id)) throw new Error("无效的预装主题包标识");
        if (allowed && !allowed.includes(id)) continue;
        try {
          if (index) {
            const file = path.join(path.dirname(index), `${id}.zip`);
            if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
            commitThemeBundle(root, id, extractThemeZipBuffer(fs.readFileSync(file)), "bundled");
          } else if (source) {
            const bundle = readThemePackDirectory(path.join(source, id), { includePreviewBuffer: true });
            commitThemeBundle(root, id, bundle, "bundled");
          }
        } catch (err) {
          this.unavailableMedia.add(id);
          this.preloadErrors.push({ id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    } catch (err) {
      this.preloadErrors.push({ id: "theme-preloads", error: err instanceof Error ? err.message : String(err) });
    }
    try {
      fs.writeFileSync(marker, JSON.stringify({ version: 1 }), { flag: "wx" });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }

  getReservedContext(replacingId: string) {
    this.ensurePreinstalled();
    const current = loadThemeDirectoryRaw(this.dataThemesDir, { managed: true });
    const catalog = assembleThemeCatalog(current);
    const knownStylePacks = new Map(current.stylePacks.map(pack => [pack.id, pack]));
    const reservedIds = new Set<string>();
    for (const item of [...current.stylePacks, ...current.themes, ...current.universalSchemes, ...catalog.themes]) {
      const id = item.packId ?? item.id;
      if (id === replacingId) continue;
      reservedIds.add(id);
      reservedIds.add(item.id);
    }
    return { reservedIds, knownStylePacks };
  }

  // 下载只读发行介质，绝不把用户导入的同名目录当作官方包提供。
  defaultArchive(): { id: string; file: string } | null {
    const { defaultStyle: id, bundledThemes } = getProductConfig();
    if (!id || !SAFE_PACK_ID_RE.test(id) || this.unavailableMedia.has(id)) return null;
    if (bundledThemes && !bundledThemes.includes(id)) return null;
    const index = this.resolveBundledIndexFile();
    if (!index) return null;
    const file = path.join(path.dirname(index), `${id}.zip`);
    return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? { id, file } : null;
  }

  loadAll(): ThemePackLoadResult {
    const errors: ThemePackLoadError[] = [];
    try {
      this.ensurePreinstalled();
    } catch (err) {
      errors.push({ id: "theme-preloads", error: err instanceof Error ? err.message : String(err) });
    }
    const raw = loadThemeDirectoryRaw(this.dataThemesDir, { managed: true });
    const catalog = assembleThemeCatalog(raw);
    return {
      stylePacks: catalog.stylePacks, themes: catalog.themes,
      errors: [...errors, ...this.preloadErrors.splice(0), ...raw.errors],
      themesDir: this.dataThemesDir,
      hasDefaultThemeArchive: Boolean(this.defaultArchive()),
    };
  }

  readPreviewPng(packId: string): Buffer | null {
    if (!SAFE_PACK_ID_RE.test(packId)) return null;
    try {
      this.ensurePreinstalled();
      const file = path.join(this.dataThemesDir, packId, "preview.png");
      if (!fs.lstatSync(file).isFile()) return null;
      const buf = fs.readFileSync(file);
      validatePreviewPngBuffer(buf);
      return buf;
    } catch {
      return null;
    }
  }
}

function packageIds(loaded: Pick<RawThemeDirectoryResult, "stylePacks" | "themes" | "universalSchemes">) {
  const items = [...loaded.stylePacks, ...loaded.themes, ...loaded.universalSchemes];
  return [...new Set(items.map(item => item.packId ?? item.id))].sort();
}

export function buildThemePacksSync(
  options: {
    rootDir?: string;
    targetDistDir?: string;
    bundledThemes?: string[];
    clean?: boolean;
  } = {},
): { stylePackCount: number; count: number; outFile: string } {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const distDir = path.resolve(options.targetDistDir ?? path.join(rootDir, "dist"));
  const outDir = path.join(distDir, "themes");
  if (options.clean) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  validateThemeReadability(fallbackTheme.id, fallbackTheme.palette);

  const themesRoot = path.join(rootDir, "themes");
  const allowIds = Array.isArray(options.bundledThemes)
    ? new Set(options.bundledThemes)
    : undefined;

  if (allowIds && allowIds.size > 0) {
    for (const id of allowIds) {
      if (!SAFE_PACK_ID_RE.test(id) || !hasThemePackEntryFile(path.join(themesRoot, id))) {
        throw new Error(`Profile bundledThemes 中声明的主题包不存在：${id}`);
      }
    }
  }

  const loaded =
    allowIds && allowIds.size === 0
      ? { stylePacks: [], themes: [], universalSchemes: [], errors: [] }
      : loadThemeDirectoryRaw(themesRoot, { origin: "bundled", allowIds });

  if (loaded.errors.length > 0) {
    const detail = loaded.errors.map((e) => `${e.id}: ${e.error}`).join("; ");
    throw new Error(`内置主题包校验失败：${detail}`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const preloads = packageIds(loaded);
  // 增量构建切换 Profile 时也必须移除上一版的安装介质。
  for (const entry of fs.readdirSync(outDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".zip")) continue;
    const id = entry.name.slice(0, -4);
    if (SAFE_PACK_ID_RE.test(id) && !preloads.includes(id)) fs.unlinkSync(path.join(outDir, entry.name));
  }
  for (const id of preloads) {
    const bundle = readThemePackDirectory(path.join(themesRoot, id), { includePreviewBuffer: true });
    fs.writeFileSync(path.join(outDir, `${id}.zip`), createThemeZip(bundle));
  }
  const outFile = path.join(outDir, "index.json");
  fs.writeFileSync(
    outFile,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        preloads,
        stylePacks: loaded.stylePacks,
        themes: loaded.themes,
        universalSchemes: loaded.universalSchemes,
      },
      null,
      2,
    )}\n`,
    "utf-8",
  );
  return {
    stylePackCount: loaded.stylePacks.length,
    count: loaded.themes.length + loaded.universalSchemes.length,
    outFile,
  };
}
