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

export const SAFE_PACK_ID_RE = /^[a-z][a-z0-9_-]{0,63}$/;
export {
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
}

interface PendingPackCandidate {
  dirName: string;
  parsed: Record<string, unknown>;
  revision: number;
  hasPreview: boolean;
}

export function loadThemeDirectoryRaw(
  rootDir: string,
  options: {
    origin?: ThemePackOrigin;
    allowIds?: ReadonlySet<string>;
    forbidIds?: ReadonlySet<string>;
    knownStylePacks?: ReadonlyMap<string, StylePackPackage>;
  } = {},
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
    if (!isStandaloneStyle) {
      deferred.push(cand);
      continue;
    }
    try {
      if (cand.parsed.id !== cand.dirName) {
        throw new Error(
          `theme.json 中的 id (${String(cand.parsed.id)}) 须与目录名 (${cand.dirName}) 一致`,
        );
      }
      const compiled = compileDeclarativeThemePack(cand.parsed, {
        revision: cand.revision,
        origin,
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

  for (const cand of deferred) {
    try {
      if (cand.parsed.id !== cand.dirName) {
        throw new Error(
          `theme.json 中的 id (${String(cand.parsed.id)}) 须与目录名 (${cand.dirName}) 一致`,
        );
      }
      const compiled = compileDeclarativeThemePack(cand.parsed, {
        revision: cand.revision,
        origin,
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
  options: {
    origin?: ThemePackOrigin;
    allowIds?: ReadonlySet<string>;
    forbidIds?: ReadonlySet<string>;
    knownStylePacks?: ReadonlyMap<string, StylePackPackage>;
  } = {},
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

  private loadBundledRaw(): RawThemeDirectoryResult {
    const product = getProductConfig();
    const allowBundled = Array.isArray(product.bundledThemes)
      ? new Set(product.bundledThemes)
      : undefined;

    if (allowBundled && allowBundled.size === 0) {
      return {
        stylePacks: [],
        themes: [],
        universalSchemes: [],
        errors: [],
        reservedIds: new Set(),
      };
    }

    const indexPath = this.resolveBundledIndexFile();
    if (indexPath) {
      try {
        const parsed = JSON.parse(fs.readFileSync(indexPath, "utf-8")) as {
          stylePacks?: StylePackPackage[];
          themes?: Md3eThemePackage[];
          universalSchemes?: ColorSchemeSeedSpec[];
        };
        const stylePacks = (parsed.stylePacks ?? []).filter(
          (sp) =>
            sp &&
            typeof sp.id === "string" &&
            (!allowBundled ||
              allowBundled.has(sp.packId ?? sp.id) ||
              allowBundled.has(sp.id)),
        );
        const themes = (parsed.themes ?? []).filter(
          (t) =>
            t &&
            typeof t.id === "string" &&
            (!allowBundled ||
              allowBundled.has(t.packId ?? t.id) ||
              allowBundled.has(t.id) ||
              allowBundled.has(t.targetStyle)),
        );
        const universalSchemes = (parsed.universalSchemes ?? []).filter(
          (u) =>
            u &&
            typeof u.id === "string" &&
            (!allowBundled || allowBundled.has(u.packId ?? u.id)),
        );
        const reservedIds = new Set<string>();
        for (const sp of stylePacks) {
          reservedIds.add(sp.id);
          if (sp.packId) reservedIds.add(sp.packId);
        }
        for (const t of themes) {
          reservedIds.add(t.id);
          if (t.packId) reservedIds.add(t.packId);
        }
        for (const u of universalSchemes) {
          reservedIds.add(u.id);
          if (u.packId) reservedIds.add(u.packId);
        }
        return {
          stylePacks,
          themes,
          universalSchemes,
          errors: [],
          reservedIds,
        };
      } catch (err) {
        return {
          stylePacks: [],
          themes: [],
          universalSchemes: [],
          errors: [
            {
              id: "bundled-themes",
              error: err instanceof Error ? err.message : String(err),
            },
          ],
          reservedIds: new Set(),
        };
      }
    }

    const sourceDir = this.resolveBundledSourceDir();
    if (sourceDir) {
      return loadThemeDirectoryRaw(sourceDir, {
        origin: "bundled",
        allowIds: allowBundled,
      });
    }

    return {
      stylePacks: [],
      themes: [],
      universalSchemes: [],
      errors: [],
      reservedIds: new Set(),
    };
  }

  getReservedContext(): {
    reservedIds: Set<string>;
    knownStylePacks: Map<string, StylePackPackage>;
  } {
    const bundled = this.loadBundledRaw();
    const knownStylePacks = new Map<string, StylePackPackage>(
      bundled.stylePacks.map((sp) => [sp.id, sp]),
    );
    const userLoaded = loadThemeDirectoryRaw(this.dataThemesDir, {
      origin: "user",
      forbidIds: bundled.reservedIds,
      knownStylePacks,
    });
    for (const sp of userLoaded.stylePacks) {
      knownStylePacks.set(sp.id, sp);
    }
    return {
      reservedIds: bundled.reservedIds,
      knownStylePacks,
    };
  }

  loadAll(): ThemePackLoadResult {
    const bundled = this.loadBundledRaw();
    const knownStylePacks = new Map<string, StylePackPackage>(
      bundled.stylePacks.map((sp) => [sp.id, sp]),
    );
    const userLoaded = loadThemeDirectoryRaw(this.dataThemesDir, {
      origin: "user",
      forbidIds: bundled.reservedIds,
      knownStylePacks,
    });

    const catalog = assembleThemeCatalog({
      stylePacks: [...bundled.stylePacks, ...userLoaded.stylePacks],
      themes: [...bundled.themes, ...userLoaded.themes],
      universalSchemes: [
        ...bundled.universalSchemes,
        ...userLoaded.universalSchemes,
      ],
    });

    return {
      stylePacks: catalog.stylePacks,
      themes: catalog.themes,
      errors: [...bundled.errors, ...userLoaded.errors],
      themesDir: this.dataThemesDir,
    };
  }

  readPreviewPng(packId: string): Buffer | null {
    if (!SAFE_PACK_ID_RE.test(packId)) return null;
    const candidates: string[] = [
      path.join(this.dataThemesDir, packId, "preview.png"),
    ];
    const sourceDir = this.resolveBundledSourceDir();
    if (sourceDir) {
      candidates.push(path.join(sourceDir, packId, "preview.png"));
    }
    const repoThemes = path.join(process.cwd(), "themes");
    if (!this.strictBundled && fs.existsSync(repoThemes)) {
      candidates.push(path.join(repoThemes, packId, "preview.png"));
    }
    for (const file of candidates) {
      if (!fs.existsSync(file)) continue;
      try {
        const buf = fs.readFileSync(file);
        validatePreviewPngBuffer(buf);
        return buf;
      } catch {
        return null;
      }
    }
    return null;
  }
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

  if (allowIds && allowIds.size > 0 && fs.existsSync(themesRoot)) {
    for (const id of allowIds) {
      if (!hasThemePackEntryFile(path.join(themesRoot, id))) {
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
  const previewPackIds = new Set<string>();
  for (const sp of loaded.stylePacks) {
    if (sp.hasPreview && sp.packId) previewPackIds.add(sp.packId);
  }
  for (const t of loaded.themes) {
    if (t.hasPreview && t.packId) previewPackIds.add(t.packId);
  }
  for (const u of loaded.universalSchemes) {
    if (u.hasPreview && u.packId) previewPackIds.add(u.packId);
  }
  for (const packId of previewPackIds) {
    const srcPreview = path.join(themesRoot, packId, "preview.png");
    if (fs.existsSync(srcPreview)) {
      const dstPackDir = path.join(outDir, packId);
      fs.mkdirSync(dstPackDir, { recursive: true });
      fs.copyFileSync(srcPreview, path.join(dstPackDir, "preview.png"));
    }
  }
  const outFile = path.join(outDir, "index.json");
  fs.writeFileSync(
    outFile,
    `${JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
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
