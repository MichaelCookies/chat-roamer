import { observePointLight } from "./point-light";
import {
  computed,
  inject,
  readonly,
  ref,
  shallowRef,
  watch,
  type App,
  type ComputedRef,
  type InjectionKey,
  type Ref,
} from "vue";
import {
  DEFAULT_THEME_ID,
  compileThemeCss,
  defaultTheme,
  fallbackStylePack,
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
  readonly hasDefaultThemeArchive: ComputedRef<boolean>;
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
  const savedPref = safeGetWithLegacy(VARIANT_KEY, LEGACY_VARIANT_KEY);
  const preference = ref<ThemePreference>(
    savedPref === "light" || savedPref === "dark" || savedPref === "auto"
      ? savedPref
      : "auto",
  );

  // 选择是偏好，不是渲染结果。目录确认前不从过期快照恢复已被物理删除的主题。
  const savedTheme = safeGetWithLegacy(THEME_KEY, LEGACY_THEME_KEY);
  const selectedId = ref(savedTheme ? normalizeLegacyThemeId(savedTheme) : null);
  const catalog = shallowRef<ThemesCatalogResponse>({ stylePacks: [], themes: [], errors: [] });
  const stylePacks = computed(() => catalog.value.stylePacks);
  const allThemes = computed(() => catalog.value.themes);
  let catalogRequest = 0;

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
    resolveThemePackage(selectedId.value, allThemes.value, stylePacks.value),
  );
  const activeThemeId = computed(() => activeTheme.value.id);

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

  let stopLight: (() => void) | undefined;
  let appliedTheme: Md3eThemePackage | undefined;
  let themeSwitchTimer: number | null = null;

  function applyDomSync() {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const theme = activeTheme.value;
    const variant = resolvedVariant.value;
    // 目录刷新会提供新对象，即使 ID 与 revision 相同，声明也可能已经变更。
    const needsCompile = appliedTheme !== theme;
    const isSwitchingSurface =
      (appliedTheme && needsCompile) ||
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
    if (styleEl && needsCompile) {
      styleEl.textContent = compileThemeCss(theme);
      styleEl.dataset.md3eTheme = theme.id;
      styleEl.dataset.themeRevision = String(theme.revision);
      appliedTheme = theme;
    }
    const capAttrs = resolveThemeCapabilityAttrs(theme);
    stopLight?.();
    stopLight = capAttrs["data-point-light"] === "true"
      ? observePointLight(document, theme.capabilities?.pointLightTargets)
      : undefined;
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

  function selectTheme(id: string | null) {
    selectedId.value = id;
    safeRemove(LEGACY_STYLE_KEY);
    safeRemove(THEME_SNAPSHOT_KEY);
    if (id) safeSet(THEME_KEY, id, LEGACY_THEME_KEY);
    else safeRemove(THEME_KEY, LEGACY_THEME_KEY);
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
    const normalized = normalizeLegacyThemeId(themeId);
    if (normalized === DEFAULT_THEME_ID) selectTheme(null);
    else if (allThemes.value.some(t => t.id === normalized)) selectTheme(normalized);
  }

  function registerExternalThemes(
    incoming: readonly Md3eThemePackage[],
    errors: ReadonlyArray<{ id: string; error: string }> = [],
    nextStylePacks?: readonly StylePackPackage[],
    hasDefaultThemeArchive = false,
  ) {
    // 对磁盘索引和 API 数据做同样的编译检查。先剔除无效配色，再一次性发布目录，
    // 避免同步 watcher 将新主题身份、旧 CSS 和已移除的风格包混在同一帧。
    const issues = [...errors];
    const packs = incoming.filter(theme => {
      try {
        compileThemeCss(theme);
        return true;
      } catch (error) {
        issues.push({ id: theme?.id ?? "", error: error instanceof Error ? error.message : String(error) });
        return false;
      }
    });
    let styles: StylePackPackage[];
    if (nextStylePacks !== undefined) {
      const used = new Set(packs.map(t => t.targetStyle));
      styles = nextStylePacks.filter(p => used.has(p.id));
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
            ui: t.ui,
            capabilities: t.capabilities,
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
      styles = Array.from(packMap.values());
    }
    catalogRequest++;
    catalog.value = { themes: packs, stylePacks: styles, errors: issues, hasDefaultThemeArchive };
    const selected = selectedId.value;
    selectTheme(selected && packs.some(t => t.id === selected) ? selected : null);
  }

  function applyCatalogResponse(res: ThemesCatalogResponse) {
    // 请求失败或缺字段不是“空目录”，不能据此丢弃用户偏好。
    if (!Array.isArray(res.themes) || !Array.isArray(res.stylePacks)) return;
    registerExternalThemes(res.themes, res.errors, res.stylePacks, res.hasDefaultThemeArchive);
  }

  async function reloadExternalThemes() {
    if (typeof fetch !== "function") return;
    const request = ++catalogRequest;
    try {
      const res = await fetchExternalThemes();
      if (request === catalogRequest) applyCatalogResponse(res);
    } catch {
      // 网络暂不可用时保留已确认的目录和选择。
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
    return res.importedPackId;
  }

  async function importThemeFromDirectory(dirPath: string): Promise<string> {
    const res = await importThemeDirectory(dirPath);
    applyCatalogResponse(res);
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
    selectTheme(null);
    setMotionScheme("expressive");
    setReadingSize("comfortable");
    setRenderUserMarkdown(false);
    setEntryPosition("smart");
  }

  function dispose() {
    catalogRequest++;
    stopWatch();
    stopLight?.();
    stopLight = undefined;
    if (themeSwitchTimer !== null) {
      window.clearTimeout(themeSwitchTimer);
      delete document.documentElement.dataset.themeSwitching;
    }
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
    hasDefaultThemeArchive: computed(() => Boolean(catalog.value.hasDefaultThemeArchive)),
    externalThemeErrors: computed(() => catalog.value.errors),
    preference: readonly(preference),
    activeThemeId,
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
