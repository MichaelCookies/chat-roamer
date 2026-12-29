import type { PluginPermission, PluginKind, ExporterSpecManifest, PluginStorageManifest, ClientProcessSpec, PluginWorkbenchManifest } from "../shared/types";
export type { PluginPermission, PluginKind, ExporterSpecManifest, ExporterOptionSpec, PluginStorageManifest, PluginProfileDiscoveryRule, ClientProcessSpec, PluginWorkbenchManifest } from "../shared/types";

export type SourceCapabilitiesManifest = import("../shared/types").SourceCapabilities;
export type WindowsNativeArch = "x64" | "arm64";
export interface CliWindowsNpmNativeSpec {
  archPackages?: Partial<Record<WindowsNativeArch, string>>;
  binaryByArch: Partial<Record<WindowsNativeArch, string>>;
  pathDirByArch?: Partial<Record<WindowsNativeArch, string>>;
  env?: Record<string, string>;
}
export interface CliSpec {
  errors?: Array<{ contains: string; message: string }>;
  commandKey: string;
  appxPrefix?: string;
  localBin?: string;
  windowsNpmNative?: CliWindowsNpmNativeSpec;
}
export interface ConfigFiles { global: string; workspace: string; mcp: string; featureFile?: string }

export interface PluginManifest {
  schemaVersion: 1;
  id: string;
  name: string;
  title: string;
  version: string;
  description: string;
  author?: string;
  homepage?: string;
  kind: PluginKind;
  main: "main.js";
  icon: "icon.svg";
  permissions: PluginPermission[];
  defaultEnabled?: boolean;
  defaultDirHint?: string;
  order?: number;
  metadataKey?: "filename";
  rootEnv?: string[];
  storage?: PluginStorageManifest;
  cli?: CliSpec;
  configFiles?: ConfigFiles;
  clientProcess?: ClientProcessSpec;
  workbench?: PluginWorkbenchManifest;
  sourceCapabilities?: SourceCapabilitiesManifest;
  exporterSpec?: ExporterSpecManifest;
}

export const permissions: PluginPermission[] = ["read_sessions", "live_status", "spawn_cli", "edit_client_config"];
type Fields = Record<string, unknown>;
function check(ok: unknown, key: string): asserts ok {
  if (!ok) throw new Error(`插件清单字段无效：${key}`);
}
function record(value: unknown, keys: string[], prefix: string): Fields {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)), prefix);
  for (const key of Object.keys(value)) check(keys.includes(key), `${prefix}.${key}`);
  return value as Fields;
}
function text(value: unknown, key: string): asserts value is string {
  check(typeof value === "string" && value.trim() && !/[\u0000-\u001f\u007f]/.test(value), key);
}
function identifier(value: unknown, key: string) {
  text(value, key);
  check(/^[a-z][a-z0-9_-]{0,63}$/.test(value) && value !== "constructor", key);
}
function strings(value: unknown, key: string): asserts value is string[] {
  check(Array.isArray(value) && value.length === new Set(value).size, key);
  for (const item of value) text(item, key);
}

function safeSegment(part: string) {
  return /^(?!.*\.\.)(?!.*\.$)[a-zA-Z0-9._-]{1,128}$/.test(part) && !Object.hasOwn(Object.prototype, part);
}
function relative(value: unknown, key: string) {
  text(value, key);
  check(value.split("/").every(safeSegment), key);
}

const BANNED_URI_SCHEMES = new Set([
  "javascript",
  "data",
  "blob",
  "file",
  "vbscript",
  "about",
  "chrome",
  "devtools",
  "roamer",
  "cmd",
  "powershell",
  "ms-msdt",
  "search-ms",
]);

export const BANNED_CLIENT_PROCESS_NAMES = new Set([
  "system",
  "idle",
  "smss",
  "csrss",
  "wininit",
  "services",
  "lsass",
  "winlogon",
  "explorer",
  "dwm",
  "svchost",
  "taskmgr",
  "conhost",
  "cmd",
  "powershell",
  "pwsh",
  "bash",
  "sh",
  "zsh",
  "wsl",
  "node",
  "electron",
  "python",
  "python3",
  "systemd",
  "init",
  "launchd",
  "finder",
  "loginwindow",
  "windowserver",
  "chatroamer",
  "chat-roamer",
  "liaonima",
]);

function normalizeProcessStem(name: string): string {
  return name.trim().toLowerCase().replace(/\.exe$/i, "");
}

function validateClientProcess(value: unknown) {
  const spec = record(value, ["windowsNames", "macosNames", "linuxNames", "displayName", "reloadPolicy"], "clientProcess");
  let totalNames = 0;
  if ("windowsNames" in spec) {
    strings(spec.windowsNames, "clientProcess.windowsNames");
    check(spec.windowsNames.length > 0 && spec.windowsNames.length <= 8, "clientProcess.windowsNames");
    for (const item of spec.windowsNames) {
      check(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}\.exe$/i.test(item), "clientProcess.windowsNames");
      check(!BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(item)), "clientProcess.windowsNames");
    }
    totalNames += spec.windowsNames.length;
  }
  for (const key of ["macosNames", "linuxNames"] as const) {
    if (key in spec) {
      strings(spec[key], `clientProcess.${key}`);
      const list = spec[key] as string[];
      check(list.length > 0 && list.length <= 8, `clientProcess.${key}`);
      for (const item of list) {
        check(/^[a-zA-Z0-9][a-zA-Z0-9._ -]{0,63}$/.test(item), `clientProcess.${key}`);
        check(!BANNED_CLIENT_PROCESS_NAMES.has(normalizeProcessStem(item)), `clientProcess.${key}`);
      }
      totalNames += list.length;
    }
  }
  if ("displayName" in spec) text(spec.displayName, "clientProcess.displayName");
  if ("reloadPolicy" in spec) {
    const rp = record(
      spec.reloadPolicy,
      [
        "terminateMode",
        "sweepInstallDir",
        "readySignal",
        "serverReloadMode",
        "startupGraceMs",
        "activatingHint",
        "readyHint",
      ],
      "clientProcess.reloadPolicy",
    );
    if ("terminateMode" in rp) {
      check(
        rp.terminateMode === "graceful_then_force" || rp.terminateMode === "immediate_force",
        "clientProcess.reloadPolicy.terminateMode",
      );
    }
    if ("sweepInstallDir" in rp) check(typeof rp.sweepInstallDir === "boolean", "clientProcess.reloadPolicy.sweepInstallDir");
    if ("readySignal" in rp) {
      check(
        rp.readySignal === "initialize" || rp.readySignal === "tools_list",
        "clientProcess.reloadPolicy.readySignal",
      );
    }
    if ("serverReloadMode" in rp) {
      check(
        rp.serverReloadMode === "config_change" ||
          rp.serverReloadMode === "manual" ||
          rp.serverReloadMode === "restart_only",
        "clientProcess.reloadPolicy.serverReloadMode",
      );
    }
    if ("startupGraceMs" in rp) {
      check(
        typeof rp.startupGraceMs === "number" &&
          Number.isInteger(rp.startupGraceMs) &&
          rp.startupGraceMs >= 1000 &&
          rp.startupGraceMs <= 120_000,
        "clientProcess.reloadPolicy.startupGraceMs",
      );
    }
    if ("activatingHint" in rp) text(rp.activatingHint, "clientProcess.reloadPolicy.activatingHint");
    if ("readyHint" in rp) text(rp.readyHint, "clientProcess.reloadPolicy.readyHint");
  }
  check(totalNames > 0, "clientProcess");
}

function safeExternalSchemeTemplate(value: unknown, key: string) {
  text(value, key);
  const m = /^([a-z][a-z0-9+.-]{1,31}):\/\//i.exec(value.trim());
  check(Boolean(m) && !BANNED_URI_SCHEMES.has(m![1].toLowerCase()), key);
}

function validateCapabilities(value: unknown, hasCli: boolean) {
  const booleans = ["supportsCollaboration", "supportsClientFileImport", "supportsDeepLink", "acceptsUuidDeepLink",
    "supportsArchivedScope", "supportsInternalScope", "supportsCliScope", "supportsWorkspaceCwd", "supportsScratchWorkspace",
    "supportsToolCalls", "supportsGrounding", "supportsCreateConversation", "supportsModelSelection", "supportsConversationRename", "supportsProjectRename"];
  const labels = ["deepLinkPlaceholder", "cliScopeLabel", "cannotWakeHint", "hookSetupHint", "clipboardPrefix"];
  const lists = ["deepLinkPrefixes", "wakeableChannels", "siblingDirs", "attachmentDirs"];
  const caps = record(
    value,
    [...booleans, ...labels, ...lists, "promptTrimMode", "hookBridge", "mcpSnippets", "channelInterop", "channels", "externalOpen"],
    "sourceCapabilities",
  );
  for (const key of booleans) if (key in caps) check(typeof caps[key] === "boolean", key);
  for (const key of labels) if (key in caps) text(caps[key], key);
  for (const key of lists) if (key in caps) strings(caps[key], key);
  if ("hookBridge" in caps) {
    const hb = record(caps.hookBridge, ["promptEvent", "responseEnvelope"], "hookBridge");
    check(hb.promptEvent === "user_prompt_submit" || hb.promptEvent === "pre_invocation", "hookBridge.promptEvent");
    check(hb.responseEnvelope === "hook_context" || hb.responseEnvelope === "step_injection", "hookBridge.responseEnvelope");
  }
  if ("channelInterop" in caps) check(caps.channelInterop === "shared" || caps.channelInterop === "isolated", "channelInterop");
  if ("channels" in caps) {
    check(Array.isArray(caps.channels) && caps.channels.length > 0, "channels");
    const channelIds = new Set<string>();
    const channelBools = ["supportsCreate", "supportsResume", "supportsModelSelection", "supportsEffortSelection", "supportsScratchWorkspace"];
    for (const rawCh of caps.channels) {
      const ch = record(
        rawCh,
        ["id", "label", "description", "kind", "hiddenFromNativeListHint", "externalCreateSchemeTemplate", "externalCreateActionLabel", "createTransport", ...channelBools],
        "channel",
      );
      identifier(ch.id, "channel.id");
      check(!channelIds.has(ch.id as string), "channel.id");
      channelIds.add(ch.id as string);
      text(ch.label, "channel.label");
      if ("description" in ch) text(ch.description, "channel.description");
      check(ch.kind === "ide" || ch.kind === "desktop" || ch.kind === "cli" || ch.kind === "web", "channel.kind");
      for (const bKey of channelBools) check(typeof ch[bKey] === "boolean", `channel.${bKey}`);
      if ("hiddenFromNativeListHint" in ch) text(ch.hiddenFromNativeListHint, "channel.hiddenFromNativeListHint");
      if ("createTransport" in ch) {
        check(hasCli && caps.supportsCreateConversation === true && ch.supportsCreate === true &&
          ch.createTransport === "stdio-rpc" && !("externalCreateSchemeTemplate" in ch), "channel.createTransport");
      }
      if ("externalCreateSchemeTemplate" in ch) safeExternalSchemeTemplate(ch.externalCreateSchemeTemplate, "channel.externalCreateSchemeTemplate");
      if ("externalCreateActionLabel" in ch) text(ch.externalCreateActionLabel, "channel.externalCreateActionLabel");
    }
  }
  if ("externalOpen" in caps) {
    const ext = record(
      caps.externalOpen,
      ["actionLabel", "schemeTemplate", "supportsForegroundFocus", "allowedChannels"],
      "externalOpen",
    );
    text(ext.actionLabel, "externalOpen.actionLabel");
    safeExternalSchemeTemplate(ext.schemeTemplate, "externalOpen.schemeTemplate");
    if ("supportsForegroundFocus" in ext) check(typeof ext.supportsForegroundFocus === "boolean", "externalOpen.supportsForegroundFocus");
    if ("allowedChannels" in ext) strings(ext.allowedChannels, "externalOpen.allowedChannels");
  }
  if ("mcpSnippets" in caps) {
    check(Array.isArray(caps.mcpSnippets), "mcpSnippets");
    const snippetKeys = new Set<string>();
    for (const rawSnippet of caps.mcpSnippets) {
      const item = record(rawSnippet, ["key", "label", "template"], "mcpSnippet");
      identifier(item.key, "mcpSnippet.key");
      check(!snippetKeys.has(item.key as string), "mcpSnippet.key");
      snippetKeys.add(item.key as string);
      text(item.label, "mcpSnippet.label");
      check(typeof item.template === "string" && item.template.trim().length > 0 && !item.template.includes("\0"), "mcpSnippet.template");
    }
  }
  for (const key of ["siblingDirs", "attachmentDirs"]) {
    for (const part of (caps[key] as string[] | undefined) ?? []) check(safeSegment(part), key);
  }
  if ("clipboardPrefix" in caps) check(safeSegment(String(caps.clipboardPrefix)), "clipboardPrefix");
  if ("promptTrimMode" in caps) check(caps.promptTrimMode === "default" || caps.promptTrimMode === "strip_prompt_wrappers", "promptTrimMode");
}

function validateExporter(value: unknown) {
  const spec = record(value, ["formatId", "label", "description", "fileExtension", "mimeType", "options"], "exporterSpec");
  identifier(spec.formatId, "formatId");
  text(spec.label, "label");
  if ("description" in spec) text(spec.description, "exporterSpec.description");
  text(spec.fileExtension, "fileExtension");
  check(/^\.[a-z0-9]{1,16}$/i.test(spec.fileExtension), "fileExtension");
  text(spec.mimeType, "mimeType");
  check(/^[\w.+-]+\/[\w.+-]+(?:; *charset=[\w-]+)?$/i.test(spec.mimeType), "mimeType");
  if (!("options" in spec)) return;
  check(Array.isArray(spec.options), "options");
  const keys = new Set<string>();
  for (const option of spec.options) {
    const item = record(option, ["key", "label", "type", "defaultValue"], "option");
    text(item.key, "option.key");
    check(/^[a-z][\w-]*$/i.test(item.key) && !keys.has(item.key) && !Object.hasOwn(Object.prototype, item.key), "option.key");
    keys.add(item.key);
    text(item.label, "option.label");
    check(item.type === "boolean" && typeof item.defaultValue === "boolean", "option.defaultValue");
  }
}

const BANNED_RESUME_ENV_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "NODE_OPTIONS",
  "NODE_PATH",
  "ELECTRON_RUN_AS_NODE",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "DYLD_INSERT_LIBRARIES",
  "COMSPEC",
  "SYSTEMROOT",
  "WINDIR",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
]);

function safeResumeEnvKey(value: unknown, key: string) {
  text(value, key);
  check(/^[A-Z][A-Z0-9_]{1,63}$/.test(value) && !BANNED_RESUME_ENV_KEYS.has(value), key);
}

function safeNpmPackageName(value: unknown, key: string) {
  text(value, key);
  check(/^(?:@[a-z0-9._-]{1,64}\/)?[a-z0-9._-]{1,128}$/.test(value), key);
  for (const part of value.split("/")) {
    const clean = part.startsWith("@") ? part.slice(1) : part;
    check(safeSegment(clean), key);
  }
}

function validateWindowsNpmNative(value: unknown) {
  const nativeSpec = record(
    value,
    ["archPackages", "binaryByArch", "pathDirByArch", "env"],
    "cli.windowsNpmNative",
  );
  const arches: WindowsNativeArch[] = ["x64", "arm64"];
  const binaryByArch = record(nativeSpec.binaryByArch, arches, "cli.windowsNpmNative.binaryByArch");
  let binaryCount = 0;
  for (const arch of arches) {
    if (arch in binaryByArch) {
      relative(binaryByArch[arch], `cli.windowsNpmNative.binaryByArch.${arch}`);
      check(/\.exe$/i.test(String(binaryByArch[arch])), `cli.windowsNpmNative.binaryByArch.${arch}`);
      binaryCount += 1;
    }
  }
  check(binaryCount > 0, "cli.windowsNpmNative.binaryByArch");

  if ("archPackages" in nativeSpec) {
    const archPackages = record(nativeSpec.archPackages, arches, "cli.windowsNpmNative.archPackages");
    for (const arch of arches) {
      if (arch in archPackages) {
        safeNpmPackageName(archPackages[arch], `cli.windowsNpmNative.archPackages.${arch}`);
      }
    }
  }
  if ("pathDirByArch" in nativeSpec) {
    const pathDirByArch = record(nativeSpec.pathDirByArch, arches, "cli.windowsNpmNative.pathDirByArch");
    for (const arch of arches) {
      if (arch in pathDirByArch) {
        relative(pathDirByArch[arch], `cli.windowsNpmNative.pathDirByArch.${arch}`);
      }
    }
  }
  if ("env" in nativeSpec) {
    check(
      nativeSpec.env &&
        typeof nativeSpec.env === "object" &&
        !Array.isArray(nativeSpec.env) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(nativeSpec.env)),
      "cli.windowsNpmNative.env",
    );
    const entries = Object.entries(nativeSpec.env as Record<string, unknown>);
    check(entries.length > 0 && entries.length <= 8, "cli.windowsNpmNative.env");
    for (const [envKey, envVal] of entries) {
      safeResumeEnvKey(envKey, `cli.windowsNpmNative.env.${envKey}`);
      text(envVal, `cli.windowsNpmNative.env.${envKey}`);
    }
  }
}

function validateStorage(value: unknown) {
  const storage = record(
    value,
    ["allowExtraRoots", "resumeRootEnvKey", "profileDiscovery"],
    "storage",
  );
  if ("allowExtraRoots" in storage) {
    check(typeof storage.allowExtraRoots === "boolean", "storage.allowExtraRoots");
  }
  if ("resumeRootEnvKey" in storage) {
    safeResumeEnvKey(storage.resumeRootEnvKey, "storage.resumeRootEnvKey");
  }
  if ("profileDiscovery" in storage) {
    check(Array.isArray(storage.profileDiscovery), "storage.profileDiscovery");
    const ruleIds = new Set<string>();
    for (const rawRule of storage.profileDiscovery) {
      const rule = record(
        rawRule,
        [
          "id",
          "homeSubdir",
          "nestedCandidates",
          "resumeEnvKey",
          "resumeEnvKeys",
          "defaultChannel",
          "sourceBadge",
        ],
        "storage.profileDiscovery",
      );
      identifier(rule.id, "storage.profileDiscovery.id");
      check(!ruleIds.has(rule.id as string), "storage.profileDiscovery.id");
      ruleIds.add(rule.id as string);
      relative(rule.homeSubdir, "storage.profileDiscovery.homeSubdir");
      text(rule.sourceBadge, "storage.profileDiscovery.sourceBadge");
      if ("resumeEnvKey" in rule) {
        safeResumeEnvKey(rule.resumeEnvKey, "storage.profileDiscovery.resumeEnvKey");
      }
      if ("resumeEnvKeys" in rule) {
        strings(rule.resumeEnvKeys, "storage.profileDiscovery.resumeEnvKeys");
        check(rule.resumeEnvKeys.length > 0, "storage.profileDiscovery.resumeEnvKeys");
        for (const ek of rule.resumeEnvKeys) {
          safeResumeEnvKey(ek, "storage.profileDiscovery.resumeEnvKeys");
        }
      }
      if ("defaultChannel" in rule) {
        check(
          rule.defaultChannel === "cli" || rule.defaultChannel === "desktop",
          "storage.profileDiscovery.defaultChannel",
        );
      }
      if ("nestedCandidates" in rule) {
        check(
          Array.isArray(rule.nestedCandidates) &&
            rule.nestedCandidates.length > 0 &&
            rule.nestedCandidates.length === new Set(rule.nestedCandidates).size,
          "storage.profileDiscovery.nestedCandidates",
        );
        for (const candidate of rule.nestedCandidates) {
          check(typeof candidate === "string", "storage.profileDiscovery.nestedCandidates");
          if (candidate !== "") {
            relative(candidate, "storage.profileDiscovery.nestedCandidates");
          }
        }
      }
    }
  }
}

const WORKBENCH_SHELL_PRESETS = new Set(["split-timeline", "split-tree", "gallery-archive"]);
const WORKBENCH_LIST_ITEM_STYLES = new Set(["compact-code", "editorial-card", "conversational", "agent-trajectory"]);
const WORKBENCH_READER_HEADER_STYLES = new Set(["compact-inline", "document-brief", "trajectory-strip"]);
const WORKBENCH_OUTLINE_PLACEMENTS = new Set(["right-rail", "dock-popover"]);
const WORKBENCH_GROUPING_MODES = new Set(["time", "workspace", "flat"]);

function validateWorkbench(value: unknown) {
  const wb = record(
    value,
    [
      "shellPreset",
      "listItemStyle",
      "readerHeaderStyle",
      "outlinePlacement",
      "defaultGrouping",
      "defaultMasterPaneOpen",
    ],
    "workbench",
  );
  if ("shellPreset" in wb) {
    check(typeof wb.shellPreset === "string" && WORKBENCH_SHELL_PRESETS.has(wb.shellPreset), "workbench.shellPreset");
  }
  if ("listItemStyle" in wb) {
    check(typeof wb.listItemStyle === "string" && WORKBENCH_LIST_ITEM_STYLES.has(wb.listItemStyle), "workbench.listItemStyle");
  }
  if ("readerHeaderStyle" in wb) {
    check(typeof wb.readerHeaderStyle === "string" && WORKBENCH_READER_HEADER_STYLES.has(wb.readerHeaderStyle), "workbench.readerHeaderStyle");
  }
  if ("outlinePlacement" in wb) {
    check(typeof wb.outlinePlacement === "string" && WORKBENCH_OUTLINE_PLACEMENTS.has(wb.outlinePlacement), "workbench.outlinePlacement");
  }
  if ("defaultGrouping" in wb) {
    check(typeof wb.defaultGrouping === "string" && WORKBENCH_GROUPING_MODES.has(wb.defaultGrouping), "workbench.defaultGrouping");
  }
  if ("defaultMasterPaneOpen" in wb) {
    check(typeof wb.defaultMasterPaneOpen === "boolean", "workbench.defaultMasterPaneOpen");
  }
}

/** 仅校验静态 JSON。所有路径、授权和启用状态仍由宿主决定。 */
export function validatePluginManifest(value: unknown): PluginManifest {
  const m = record(value, ["schemaVersion", "id", "name", "title", "version", "description", "author", "homepage",
    "kind", "main", "icon", "permissions", "defaultEnabled", "defaultDirHint", "order", "metadataKey", "rootEnv", "storage", "configFiles", "clientProcess", "cli", "workbench", "sourceCapabilities", "exporterSpec"], "manifest");
  check(m.schemaVersion === 1, "schemaVersion");
  identifier(m.id, "id");
  for (const key of ["name", "title", "description"]) text(m[key], key);
  text(m.version, "version");
  check(/^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(m.version), "version");
  if ("author" in m) text(m.author, "author");
  if ("homepage" in m) {
    text(m.homepage, "homepage");
    check(/^https?:\/\//i.test(m.homepage) && URL.canParse(m.homepage), "homepage");
  }
  check(m.main === "main.js", "main");
  check(m.icon === "icon.svg", "icon");
  check(m.kind === "source" || m.kind === "exporter", "kind");
  strings(m.permissions, "permissions");
  for (const p of m.permissions) check(permissions.includes(p as PluginPermission), `permissions.${p}`);
  if ("defaultEnabled" in m) check(typeof m.defaultEnabled === "boolean", "defaultEnabled");
  if (m.kind === "source") {
    check(!("exporterSpec" in m), "exporterSpec");
    if ("order" in m) check(Number.isSafeInteger(m.order), "order");
    if ("metadataKey" in m) check(m.metadataKey === "filename", "metadataKey");
    if ("rootEnv" in m) {
      strings(m.rootEnv, "rootEnv");
      check(m.rootEnv.every(k => /^[A-Z][A-Z0-9_]+$/.test(k)), "rootEnv");
    }
    if ("cli" in m) {
      const cli = record(m.cli, ["commandKey", "appxPrefix", "localBin", "windowsNpmNative", "errors"], "cli");
      identifier(cli.commandKey, "commandKey");
      if ("errors" in cli) {
        check(Array.isArray(cli.errors), "cli.errors");
        for (const entry of cli.errors) {
          const rule = record(entry, ["contains", "message"], "cli.errors");
          text(rule.contains, "contains"); text(rule.message, "message");
        }
      }
      if ("appxPrefix" in cli) { text(cli.appxPrefix, "appxPrefix"); check(safeSegment(cli.appxPrefix), "appxPrefix"); }
      if ("localBin" in cli) relative(cli.localBin, "localBin");
      if ("windowsNpmNative" in cli) validateWindowsNpmNative(cli.windowsNpmNative);
      check(m.permissions.includes("spawn_cli"), "spawn_cli");
    }
    if ("configFiles" in m) {
      const config = record(m.configFiles, ["global", "workspace", "mcp", "featureFile"], "configFiles");
      for (const key of ["global", "workspace", "mcp"]) relative(config[key], key);
      if ("featureFile" in config) relative(config.featureFile, "featureFile");
      check(m.permissions.includes("edit_client_config"), "edit_client_config");
    }
    if ("clientProcess" in m) {
      validateClientProcess(m.clientProcess);
      check(m.permissions.includes("edit_client_config"), "edit_client_config");
    }
    if ("defaultDirHint" in m) text(m.defaultDirHint, "defaultDirHint");
    if ("storage" in m) validateStorage(m.storage);
    if (m.workbench !== undefined) validateWorkbench(m.workbench);
    if ("sourceCapabilities" in m) validateCapabilities(m.sourceCapabilities, "cli" in m);
  } else {
    check(!("sourceCapabilities" in m) && !("defaultDirHint" in m) && m.workbench === undefined, "sourceCapabilities");
    check(!("cli" in m || "configFiles" in m || "clientProcess" in m || "rootEnv" in m || "storage" in m), "exporter");
    validateExporter(m.exporterSpec);
  }
  return value as PluginManifest;
}

export const DEFAULT_PLUGIN_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="5" fill="#657588"/></svg>';

// 只接受静态几何图形，按白名单重新序列化。拒绝整个不安全图标，避免正则剥标签后仍留下活跃内容。
export function sanitizePluginSvg(input: string): string | null {
  if (Buffer.byteLength(input) > 128 * 1024) return null;
  const tags = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polygon", "polyline"]);
  const geometry = new Set("x y x1 x2 y1 y2 rx ry r cx cy width height d points transform stroke-width stroke-linejoin stroke-linecap fill-rule clip-rule opacity fill-opacity stroke-opacity viewBox".split(" "));
  const stack: string[] = [];
  let svg = "";
  const tag = /\s*<(\/?)([a-z]+)(?=[\s/>])([^<>]*)>/y;
  const attr = /\s+([a-zA-Z-]+)\s*=\s*(["'])([^<>"'&]*)\2/gy;
  const source = input.trim();
  while (tag.lastIndex < source.length) {
    const match = tag.exec(source);
    if (!match) return null;
    const [, closing, name, tail] = match;
    const empty = tail.endsWith("/");
    const raw = (empty ? tail.slice(0, -1) : tail).trimEnd();
    if (!tags.has(name)) return null;
    if (closing) {
      if (empty || raw || stack.pop() !== name) return null;
      svg += `</${name}>`;
      continue;
    }
    if ((name === "svg") !== !svg || (svg && !stack.length)) return null;
    svg += `<${name}`;
    const values = new Map<string, string>();
    attr.lastIndex = 0;
    while (attr.lastIndex < raw.length) {
      const field = attr.exec(raw);
      if (!field) return null;
      const [, key, , val] = field;
      if (values.has(key)) return null;
      if (key === "xmlns") {
        if (name !== "svg" || val !== "http://www.w3.org/2000/svg") return null;
      } else if (key === "fill" || key === "stroke") {
        if (!/^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(val)) return null;
      } else if (!geometry.has(key) || !/^[a-z\d.%,\s()+-]+$/i.test(val) || /url\s*\(/i.test(val)) return null;
      values.set(key, val);
      svg += ` ${key}="${val}"`;
    }
    if (name === "svg") {
      const box = values.get("viewBox")?.trim().split(/[\s,]+/).map(Number);
      if (box && (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[2] !== box[3])) return null;
      if (values.get("width") !== values.get("height")) return null;
      if (!values.has("xmlns")) svg += ' xmlns="http://www.w3.org/2000/svg"';
    }
    if (!empty) stack.push(name);
    svg += empty ? "/>" : ">";
  }
  return svg && !stack.length ? svg : null;
}
