import {
  computed,
  inject,
  readonly,
  ref,
  watch,
  type App,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import {
  DEFAULT_SURFACE_STYLE,
  DEFAULT_THEME_ID,
  compileThemeCss,
  defaultTheme,
  fallbackStylePack,
  fallbackTheme,
  isRegisteredSurfaceStyle,
  normalizeLegacyStyleId,
  normalizeLegacyThemeId,
  resolveCounterpartThemeId,
  resolveThemeCapabilityAttrs,
  resolveThemePackage,
  themesForPack,
  type Md3eThemePackage,
  type StylePackPackage,
  type SurfaceStyleId,
} from "../../shared/theme";
import { PRODUCT } from "../../shared/product";
import {
  fetchExternalThemes,
  importThemeDirectory,
  importThemeFile,
  openThemesDirectory,
  removeExternalThemePack,
  type ThemesCatalogResponse,
} from "../lib/api";

export type ThemePreference = "auto" | "light" | "dark";
export type ThemeVariant = "light" | "dark";
export type MotionScheme = "expressive" | "standard";
export type ReadingSize = "compact" | "comfortable" | "large";
export type EntryPositionPreference = "smart" | "bottom" | "top";

const VARIANT_KEY = "chat-roamer.variant";
const THEME_KEY = "chat-roamer.theme";
const THEME_SNAPSHOT_KEY = "chat-roamer.theme-snapshot";
const MOTION_KEY = "chat-roamer.motion";
const READING_SIZE_KEY = "chat-roamer.reading-size";
const USER_MARKDOWN_KEY = "chat-roamer.user-markdown";
const ENTRY_POS_KEY = "chat-roamer.entry-position";
const LEGACY_STYLE_KEY = "chat-roamer.surface-style";
const LEGACY_VARIANT_KEY = "aistudio-archive.variant";
const LEGACY_THEME_KEY = "aistudio-archive.theme";
const LEGACY_MOTION_KEY = "aistudio-archive.motion";
const LEGACY_READING_SIZE_KEY = "aistudio-archive.reading-size";
const STYLE_ELEMENT_ID = "md3e-theme-tokens";

export interface Md3eThemeRuntime {
  readonly stylePacks: ComputedRef<readonly StylePackPackage[]>;
  readonly surfaceStyle: ComputedRef<SurfaceStyleId>;
  readonly themes: ComputedRef<readonly Md3eThemePackage[]>;
  readonly availableThemes: ComputedRef<readonly Md3eThemePackage[]>;
  readonly externalThemeErrors: ComputedRef<ReadonlyArray<{ id: string; error: string }>>;
  readonly preference: Readonly<Ref<ThemePreference>>;
  readonly activeThemeId: Readonly<Ref<string>>;
  readonly activeTheme: ComputedRef<Md3eThemePackage>;
  readonly resolvedVariant: ComputedRef<ThemeVariant>;
  readonly motionScheme: Readonly<Ref<MotionScheme>>;
  readonly readingSize: Readonly<Ref<ReadingSize>>;
  readonly renderUserMarkdown: Readonly<Ref<boolean>>;
  readonly entryPosition: Readonly<Ref<EntryPositionPreference>>;
  setPreference(preference: ThemePreference): void;
  setSurfaceStyle(style: SurfaceStyleId): void;
  setTheme(themeId: string): void;
  registerExternalThemes(
    packs: readonly Md3eThemePackage[],
    errors?: ReadonlyArray<{ id: string; error: string }>,
    stylePacks?: readonly StylePackPackage[],
  ): void;
  reloadExternalThemes(): Promise<void>;
  importThemeFromFile(file: File): Promise<string>;
  importThemeFromDirectory(dirPath: string): Promise<string>;
  removeThemePack(packId: string): Promise<void>;
  openThemesFolder(): Promise<void>;
  setMotionScheme(scheme: MotionScheme): void;
  setReadingSize(size: ReadingSize): void;
  setRenderUserMarkdown(enabled: boolean): void;
  setEntryPosition(position: EntryPositionPreference): void;
  resetAppearance(): void;
  dispose(): void;
  install(app: App): void;
}

const INJECTION_KEY: InjectionKey<Md3eThemeRuntime> = Symbol("md3e-theme");
let singletonRuntime: Md3eThemeRuntime | null = null;

function resolveSystemVariant(): ThemeVariant {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
  ) {
    return "dark";
  }
  return "light";
}

function safeGet(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeGetWithLegacy(key: string, legacyKey: string): string | null {
  return safeGet(key) ?? safeGet(legacyKey);
}

function safeSet(key: string, val: string, legacyKey?: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, val);
      if (legacyKey) localStorage.removeItem(legacyKey);
    }
  } catch {
    // 忽略沙盒存储受限
  }
}

function safeRemove(key: string, legacyKey?: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(key);
      if (legacyKey) localStorage.removeItem(legacyKey);
    }
  } catch {
    // 忽略沙盒存储受限
  }
}

function readCachedThemeSnapshot(expectedId: string | null): Md3eThemePackage | null {
  if (!expectedId) return null;
  const raw = safeGet(THEME_SNAPSHOT_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Md3eThemePackage;
    if (
      parsed &&
      typeof parsed === "object" &&
      parsed.id === expectedId &&
      parsed.palette?.light &&
      parsed.palette?.dark &&
      parsed.craft?.surfaceStyle
    ) {
      compileThemeCss(parsed);
      return parsed;
    }
  } catch {
    // 忽略损坏的本地主题快照
  }
  return null;
}

function saveThemeSnapshot(pkg: Md3eThemePackage): void {
  if (pkg.id === fallbackTheme.id && pkg.origin === "fallback") {
    safeRemove(THEME_SNAPSHOT_KEY);
    return;
  }
  try {
    safeSet(THEME_SNAPSHOT_KEY, JSON.stringify(pkg));
  } catch {
    // 忽略序列化或配额错误
  }
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 8192;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    chunks.push(String.fromCharCode(...slice));
  }
  return btoa(chunks.join(""));
}

function ensureStyleElement(): HTMLStyleElement | null {
  if (typeof document === "undefined") return null;
  let el = document.getElementById(STYLE_ELEMENT_ID) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = STYLE_ELEMENT_ID;
    document.head.prepend(el);
  }
  return el;
}

export function createMd3eTheme(): Md3eThemeRuntime {
  const defaultStyle: SurfaceStyleId = PRODUCT.defaultStyle?.trim()
    ? normalizeLegacyStyleId(PRODUCT.defaultStyle.trim())
    : DEFAULT_SURFACE_STYLE;
  const initialDefaultThemeId = PRODUCT.defaultThemeId?.trim()
    ? normalizeLegacyThemeId(PRODUCT.defaultThemeId.trim())
    : DEFAULT_THEME_ID;

  const savedPref = safeGetWithLegacy(VARIANT_KEY, LEGACY_VARIANT_KEY);
  const preference = ref<ThemePreference>(
    savedPref === "light" || savedPref === "dark" || savedPref === "auto"
      ? savedPref
      : "auto",
  );

  const rawSavedTheme = safeGetWithLegacy(THEME_KEY, LEGACY_THEME_KEY);
  const savedTheme = rawSavedTheme ? normalizeLegacyThemeId(rawSavedTheme) : null;
  const cachedSnapshot = readCachedThemeSnapshot(savedTheme);

  const loadedStylePacks = ref<StylePackPackage[]>([]);
  const loadedThemes = ref<Md3eThemePackage[]>(
    cachedSnapshot ? [cachedSnapshot] : [],
  );
  const externalThemeErrors = ref<Array<{ id: string; error: string }>>([]);

  const stylePacks = computed<readonly StylePackPackage[]>(
    () => loadedStylePacks.value,
  );
  const allThemes = computed<readonly Md3eThemePackage[]>(
    () => loadedThemes.value,
  );

  const activeThemeId = ref<string>(savedTheme ?? initialDefaultThemeId);

  const savedMotion = safeGetWithLegacy(MOTION_KEY, LEGACY_MOTION_KEY);
  const motionScheme = ref<MotionScheme>(
    savedMotion === "standard" ? "standard" : "expressive",
  );

  const savedSize = safeGetWithLegacy(READING_SIZE_KEY, LEGACY_READING_SIZE_KEY);
  const readingSize = ref<ReadingSize>(
    savedSize === "compact" || savedSize === "large" ? savedSize : "comfortable",
  );

  const renderUserMarkdown = ref<boolean>(safeGet(USER_MARKDOWN_KEY) === "1");

  const savedEntryPos = safeGet(ENTRY_POS_KEY);
  const entryPosition = ref<EntryPositionPreference>(
    savedEntryPos === "bottom" ||
      savedEntryPos === "top" ||
      savedEntryPos === "smart"
      ? savedEntryPos
      : "smart",
  );

  const systemVariant = ref<ThemeVariant>(resolveSystemVariant());

  const activeTheme = computed<Md3eThemePackage>(() =>
    resolveThemePackage(activeThemeId.value, allThemes.value, stylePacks.value),
  );

  // surfaceStyle 始终由 activeTheme.craft.surfaceStyle 单源派生
  const surfaceStyle = computed<SurfaceStyleId>(
    () => activeTheme.value.craft.surfaceStyle,
  );
  const availableThemes = computed<readonly Md3eThemePackage[]>(() =>
    themesForPack(surfaceStyle.value, allThemes.value),
  );

  const resolvedVariant = computed<ThemeVariant>(() =>
    preference.value === "light" || preference.value === "dark"
      ? preference.value
      : systemVariant.value,
  );

  let lastCompiledKey = "";
  let lastValidTheme: Md3eThemePackage = defaultTheme;
  let themeSwitchTimer: number | null = null;

  function applyDomSync() {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    let theme = activeTheme.value;
    const variant = resolvedVariant.value;
    const compileKey = `${theme.id}@${theme.revision}`;
    const isSwitchingSurface =
      (lastCompiledKey !== "" && lastCompiledKey !== compileKey) ||
      (Boolean(root.dataset.themeVariant) && root.dataset.themeVariant !== variant);
    if (isSwitchingSurface && typeof window !== "undefined") {
      root.dataset.themeSwitching = "1";
      if (themeSwitchTimer !== null) window.clearTimeout(themeSwitchTimer);
      themeSwitchTimer = window.setTimeout(() => {
        delete root.dataset.themeSwitching;
        themeSwitchTimer = null;
      }, 48);
    }
    const styleEl = ensureStyleElement();
    if (styleEl && lastCompiledKey !== compileKey) {
      try {
        const cssText = compileThemeCss(theme);
        styleEl.dataset.md3eTheme = theme.id;
        styleEl.dataset.themeRevision = String(theme.revision);
        styleEl.textContent = cssText;
        lastCompiledKey = compileKey;
        lastValidTheme = theme;
      } catch {
        // 外部主题编译失败时原子回退到上一个已验证主题
        theme = lastValidTheme;
        activeThemeId.value = theme.id;
      }
    } else {
      lastValidTheme = theme;
    }
    let capAttrs: Record<string, string>;
    try {
      capAttrs = resolveThemeCapabilityAttrs(theme);
    } catch {
      theme = lastValidTheme;
      activeThemeId.value = theme.id;
      capAttrs = resolveThemeCapabilityAttrs(theme);
    }
    root.dataset.surfaceStyle = theme.craft.surfaceStyle;
    for (const [attrName, attrValue] of Object.entries(capAttrs)) {
      root.setAttribute(attrName, attrValue);
    }
    root.dataset.themeId = theme.id;
    root.dataset.themeVariant = variant;
    root.dataset.md3eScheme = motionScheme.value;
    root.dataset.readingSize = readingSize.value;
    root.style.colorScheme = variant;
    if (typeof window !== "undefined" && window.archiveDesktop?.isDesktop) {
      root.dataset.desktopShell = window.archiveDesktop.platform || "win32";
      const roles = theme.palette[variant];
      void window.archiveDesktop.setTitleBarOverlay?.({
        color: roles.surface,
        symbolColor: roles["on-surface"],
        height: 56,
      });
    }
  }

  applyDomSync();

  const stopWatch = watch(
    [activeTheme, resolvedVariant, motionScheme, readingSize],
    applyDomSync,
    { flush: "sync" },
  );

  let mediaQuery: MediaQueryList | null = null;
  const onSystemChange = (event: MediaQueryListEvent) => {
    systemVariant.value = event.matches ? "dark" : "light";
  };
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
  ) {
    mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    mediaQuery.addEventListener("change", onSystemChange);
  }

  function persistThemeChoice(pkg: Md3eThemePackage) {
    safeRemove(LEGACY_STYLE_KEY);
    const defaultPkgId = stylePacks.value[0]?.defaultThemeId ?? DEFAULT_THEME_ID;
    if (pkg.id === DEFAULT_THEME_ID || pkg.id === defaultPkgId) {
      safeRemove(THEME_KEY, LEGACY_THEME_KEY);
    } else {
      safeSet(THEME_KEY, pkg.id, LEGACY_THEME_KEY);
    }
    saveThemeSnapshot(pkg);
  }

  function setPreference(next: ThemePreference) {
    preference.value = next;
    if (next === "auto") safeRemove(VARIANT_KEY, LEGACY_VARIANT_KEY);
    else safeSet(VARIANT_KEY, next, LEGACY_VARIANT_KEY);
  }

  function setSurfaceStyle(nextStyle: SurfaceStyleId) {
    const normalizedStyle = normalizeLegacyStyleId(nextStyle);
    if (!isRegisteredSurfaceStyle(normalizedStyle, stylePacks.value)) return;
    const counterpartId = resolveCounterpartThemeId(
      activeThemeId.value,
      normalizedStyle,
      allThemes.value,
      stylePacks.value,
    );
    setTheme(counterpartId);
  }

  function setTheme(themeId: string) {
    if (allThemes.value.length === 0) {
      activeThemeId.value = DEFAULT_THEME_ID;
      safeRemove(THEME_KEY, LEGACY_THEME_KEY);
      safeRemove(THEME_SNAPSHOT_KEY);
      return;
    }
    const normalized = normalizeLegacyThemeId(themeId);
    const pkg = allThemes.value.find((t) => t.id === normalized);
    if (!pkg) return;
    activeThemeId.value = pkg.id;
    persistThemeChoice(pkg);
  }

  function registerExternalThemes(
    packs: readonly Md3eThemePackage[],
    errors: ReadonlyArray<{ id: string; error: string }> = [],
    nextStylePacks?: readonly StylePackPackage[],
  ) {
    const prevStyle = normalizeLegacyStyleId(lastValidTheme.craft.surfaceStyle);
    if (nextStylePacks !== undefined) {
      loadedStylePacks.value = [...nextStylePacks];
    } else {
      const packMap = new Map<string, StylePackPackage>();
      for (const t of packs) {
        if (!packMap.has(t.targetStyle)) {
          packMap.set(t.targetStyle, {
            ...fallbackStylePack,
            id: t.targetStyle,
            name: t.targetStyle,
            defaultThemeId: t.id,
            origin: t.origin ?? "user",
            craft: t.craft,
            shape: t.shape,
            state: t.state,
            elevation: t.elevation,
            typography: t.typography,
            layout: t.layout,
            motion: t.motion,
          });
        }
      }
      loadedStylePacks.value = Array.from(packMap.values());
    }

    loadedThemes.value = [...packs];
    externalThemeErrors.value = [...errors];

    if (loadedThemes.value.length === 0) {
      activeThemeId.value = DEFAULT_THEME_ID;
      safeRemove(THEME_SNAPSHOT_KEY);
      return;
    }

    const normalizedActive = normalizeLegacyThemeId(activeThemeId.value);
    const matched =
      normalizedActive !== DEFAULT_THEME_ID
        ? allThemes.value.find((t) => t.id === normalizedActive)
        : undefined;
    if (matched) {
      activeThemeId.value = matched.id;
      saveThemeSnapshot(matched);
      return;
    }

    const preferredStyle =
      (prevStyle !== DEFAULT_SURFACE_STYLE &&
      stylePacks.value.some((p) => p.id === prevStyle)
        ? prevStyle
        : undefined) ??
      (defaultStyle !== DEFAULT_SURFACE_STYLE &&
      stylePacks.value.some((p) => p.id === defaultStyle)
        ? defaultStyle
        : undefined) ??
      stylePacks.value[0]?.id ??
      DEFAULT_SURFACE_STYLE;

    const fallbackId = resolveCounterpartThemeId(
      initialDefaultThemeId,
      preferredStyle,
      allThemes.value,
      stylePacks.value,
    );
    const resolvedPkg = resolveThemePackage(
      fallbackId,
      allThemes.value,
      stylePacks.value,
    );
    activeThemeId.value = resolvedPkg.id;
    persistThemeChoice(resolvedPkg);
  }

  function applyCatalogResponse(res: ThemesCatalogResponse) {
    registerExternalThemes(
      res.themes ?? [],
      res.errors ?? [],
      res.stylePacks ?? [],
    );
  }

  function activateImportedPack(importedPackId: string) {
    const matchingStyle = stylePacks.value.find(
      (sp) => sp.packId === importedPackId || sp.id === importedPackId,
    );
    if (matchingStyle) {
      setSurfaceStyle(matchingStyle.id);
      return;
    }
    const inCurrentStyle = allThemes.value.find(
      (t) =>
        (t.packId === importedPackId || t.id === importedPackId) &&
        t.targetStyle === surfaceStyle.value,
    );
    if (inCurrentStyle) {
      setTheme(inCurrentStyle.id);
      return;
    }
    const anyTheme = allThemes.value.find(
      (t) => t.packId === importedPackId || t.id === importedPackId,
    );
    if (anyTheme) {
      setTheme(anyTheme.id);
    }
  }

  async function reloadExternalThemes() {
    if (typeof fetch !== "function") return;
    try {
      const res = await fetchExternalThemes();
      applyCatalogResponse(res);
    } catch {
      // 保留当前已加载主题快照，防止瞬时网络异常导致界面闪烁
    }
  }

  async function importThemeFromFile(file: File): Promise<string> {
    const buf = await file.arrayBuffer();
    const contentBase64 = arrayBufferToBase64(buf);
    const res = await importThemeFile({
      filename: file.name || "theme.json",
      contentBase64,
    });
    applyCatalogResponse(res);
    activateImportedPack(res.importedPackId);
    return res.importedPackId;
  }

  async function importThemeFromDirectory(dirPath: string): Promise<string> {
    const res = await importThemeDirectory(dirPath);
    applyCatalogResponse(res);
    activateImportedPack(res.importedPackId);
    return res.importedPackId;
  }

  async function removeThemePack(packId: string): Promise<void> {
    const res = await removeExternalThemePack(packId);
    applyCatalogResponse(res);
  }

  async function openThemesFolder(): Promise<void> {
    await openThemesDirectory(true);
  }

  function setMotionScheme(scheme: MotionScheme) {
    motionScheme.value = scheme;
    if (scheme === "expressive") safeRemove(MOTION_KEY, LEGACY_MOTION_KEY);
    else safeSet(MOTION_KEY, scheme, LEGACY_MOTION_KEY);
  }

  function setReadingSize(size: ReadingSize) {
    readingSize.value = size;
    if (size === "comfortable") safeRemove(READING_SIZE_KEY, LEGACY_READING_SIZE_KEY);
    else safeSet(READING_SIZE_KEY, size, LEGACY_READING_SIZE_KEY);
  }

  function setRenderUserMarkdown(enabled: boolean) {
    renderUserMarkdown.value = Boolean(enabled);
    if (renderUserMarkdown.value) safeSet(USER_MARKDOWN_KEY, "1");
    else safeRemove(USER_MARKDOWN_KEY);
  }

  function setEntryPosition(position: EntryPositionPreference) {
    entryPosition.value = position;
    if (position === "smart") safeRemove(ENTRY_POS_KEY);
    else safeSet(ENTRY_POS_KEY, position);
  }

  function resetAppearance() {
    setPreference("auto");
    safeRemove(LEGACY_STYLE_KEY);
    safeRemove(THEME_SNAPSHOT_KEY);
    safeRemove(THEME_KEY, LEGACY_THEME_KEY);
    const preferredStyle =
      defaultStyle !== DEFAULT_SURFACE_STYLE &&
      stylePacks.value.some((p) => p.id === defaultStyle)
        ? defaultStyle
        : stylePacks.value[0]?.id ?? DEFAULT_SURFACE_STYLE;
    const targetId = resolveCounterpartThemeId(
      initialDefaultThemeId,
      preferredStyle,
      allThemes.value,
      stylePacks.value,
    );
    setTheme(targetId);
    setMotionScheme("expressive");
    setReadingSize("comfortable");
    setRenderUserMarkdown(false);
    setEntryPosition("smart");
  }

  function dispose() {
    stopWatch();
    mediaQuery?.removeEventListener("change", onSystemChange);
  }

  if (typeof window !== "undefined" && typeof fetch === "function") {
    void reloadExternalThemes();
  }

  const runtime: Md3eThemeRuntime = {
    stylePacks,
    surfaceStyle,
    themes: allThemes,
    availableThemes,
    externalThemeErrors: computed(() => externalThemeErrors.value),
    preference: readonly(preference),
    activeThemeId: readonly(activeThemeId),
    activeTheme,
    resolvedVariant,
    motionScheme: readonly(motionScheme),
    readingSize: readonly(readingSize),
    renderUserMarkdown: readonly(renderUserMarkdown),
    entryPosition: readonly(entryPosition),
    setPreference,
    setSurfaceStyle,
    setTheme,
    registerExternalThemes,
    reloadExternalThemes,
    importThemeFromFile,
    importThemeFromDirectory,
    removeThemePack,
    openThemesFolder,
    setMotionScheme,
    setReadingSize,
    setRenderUserMarkdown,
    setEntryPosition,
    resetAppearance,
    dispose,
    install(app: App) {
      app.provide(INJECTION_KEY, runtime);
    },
  };

  singletonRuntime = runtime;
  return runtime;
}

export function useTheme(): Md3eThemeRuntime {
  const injected = inject(INJECTION_KEY, singletonRuntime);
  return injected ?? createMd3eTheme();
}

export function getActiveTheme(): Md3eThemePackage {
  return singletonRuntime?.activeTheme.value ?? defaultTheme;
}
