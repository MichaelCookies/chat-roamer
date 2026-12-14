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
  DEFAULT_THEME_ID,
  builtinThemeMap,
  builtinThemes,
  compileThemeCss,
  defaultTheme,
  resolveThemePackage,
  type Md3eThemePackage,
} from "../../shared/theme";

export type ThemePreference = "auto" | "light" | "dark";
export type ThemeVariant = "light" | "dark";
export type MotionScheme = "expressive" | "standard";
export type ReadingSize = "compact" | "comfortable" | "large";
export type EntryPositionPreference = "smart" | "bottom" | "top";

const VARIANT_KEY = "chat-roamer.variant";
const THEME_KEY = "chat-roamer.theme";
const MOTION_KEY = "chat-roamer.motion";
const READING_SIZE_KEY = "chat-roamer.reading-size";
const USER_MARKDOWN_KEY = "chat-roamer.user-markdown";
const ENTRY_POS_KEY = "chat-roamer.entry-position";
const LEGACY_VARIANT_KEY = "aistudio-archive.variant";
const LEGACY_THEME_KEY = "aistudio-archive.theme";
const LEGACY_MOTION_KEY = "aistudio-archive.motion";
const LEGACY_READING_SIZE_KEY = "aistudio-archive.reading-size";
const STYLE_ELEMENT_ID = "md3e-theme-tokens";

export interface Md3eThemeRuntime {
  readonly themes: readonly Md3eThemePackage[];
  readonly preference: Readonly<Ref<ThemePreference>>;
  readonly activeThemeId: Readonly<Ref<string>>;
  readonly activeTheme: ComputedRef<Md3eThemePackage>;
  readonly resolvedVariant: ComputedRef<ThemeVariant>;
  readonly motionScheme: Readonly<Ref<MotionScheme>>;
  readonly readingSize: Readonly<Ref<ReadingSize>>;
  readonly renderUserMarkdown: Readonly<Ref<boolean>>;
  readonly entryPosition: Readonly<Ref<EntryPositionPreference>>;
  setPreference(preference: ThemePreference): void;
  setTheme(themeId: string): void;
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

  const savedTheme = safeGetWithLegacy(THEME_KEY, LEGACY_THEME_KEY);
  const activeThemeId = ref<string>(
    savedTheme && builtinThemeMap.has(savedTheme) ? savedTheme : DEFAULT_THEME_ID,
  );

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
    savedEntryPos === "bottom" || savedEntryPos === "top" || savedEntryPos === "smart"
      ? savedEntryPos
      : "smart",
  );

  const systemVariant = ref<ThemeVariant>(resolveSystemVariant());

  const activeTheme = computed<Md3eThemePackage>(() =>
    resolveThemePackage(activeThemeId.value),
  );

  const resolvedVariant = computed<ThemeVariant>(() =>
    preference.value === "light" || preference.value === "dark"
      ? preference.value
      : systemVariant.value,
  );

  let lastCompiledId = "";

  function applyDomSync() {
    if (typeof document === "undefined") return;
    const theme = activeTheme.value;
    const variant = resolvedVariant.value;
    const styleEl = ensureStyleElement();
    if (styleEl && lastCompiledId !== theme.id) {
      styleEl.dataset.md3eTheme = theme.id;
      styleEl.textContent = compileThemeCss(theme);
      lastCompiledId = theme.id;
    }
    const root = document.documentElement;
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

  function setPreference(next: ThemePreference) {
    preference.value = next;
    if (next === "auto") safeRemove(VARIANT_KEY, LEGACY_VARIANT_KEY);
    else safeSet(VARIANT_KEY, next, LEGACY_VARIANT_KEY);
  }

  function setTheme(themeId: string) {
    if (!builtinThemeMap.has(themeId)) return;
    activeThemeId.value = themeId;
    if (themeId === DEFAULT_THEME_ID) safeRemove(THEME_KEY, LEGACY_THEME_KEY);
    else safeSet(THEME_KEY, themeId, LEGACY_THEME_KEY);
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
    setTheme(DEFAULT_THEME_ID);
    setMotionScheme("expressive");
    setReadingSize("comfortable");
    setRenderUserMarkdown(false);
    setEntryPosition("smart");
  }

  function dispose() {
    stopWatch();
    mediaQuery?.removeEventListener("change", onSystemChange);
  }

  const runtime: Md3eThemeRuntime = {
    themes: builtinThemes,
    preference: readonly(preference),
    activeThemeId: readonly(activeThemeId),
    activeTheme,
    resolvedVariant,
    motionScheme: readonly(motionScheme),
    readingSize: readonly(readingSize),
    renderUserMarkdown: readonly(renderUserMarkdown),
    entryPosition: readonly(entryPosition),
    setPreference,
    setTheme,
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
