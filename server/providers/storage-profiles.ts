import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PluginManifest } from "../../core/plugin-manifest";
import type { SourceStorageProfileSummary } from "../../shared/types";

export interface ResolvedStorageProfile extends SourceStorageProfileSummary {
  isCustomPrimaryRoot?: boolean;
}

const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveUserHomeFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const candidate = env.USERPROFILE?.trim() || env.HOME?.trim() || os.homedir();
  return path.resolve(candidate);
}

function canonicalPathKey(dirPath: string): string {
  const resolved = path.resolve(dirPath);
  let target = resolved;
  try {
    target = fs.realpathSync.native(resolved);
  } catch {
    target = resolved;
  }
  return process.platform === "win32" ? target.toLowerCase() : target;
}

function isDirectorySync(dirPath: string): boolean {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

function isRegularFileSync(filePath: string): boolean {
  if (!filePath) return false;
  try {
    return fs.lstatSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isInsideDir(parentDir: string, childDir: string): boolean {
  const rel = path.relative(parentDir, childDir);
  return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function shortPathHash(dirPath: string): string {
  return crypto.createHash("sha1").update(canonicalPathKey(dirPath)).digest("hex").slice(0, 8);
}

function cleanDisplayName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return cleaned.slice(0, 48);
}

function recordFriendlyName(map: Map<string, string>, rawId: unknown, rawName: unknown): void {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  const name = cleanDisplayName(rawName);
  if (!id || !name || id.toLowerCase() === name.toLowerCase()) return;
  if (!map.has(id)) map.set(id, name);
  const lower = id.toLowerCase();
  if (!map.has(lower)) map.set(lower, name);
}

function extractNamesFromJsonValue(map: Map<string, string>, node: unknown): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) extractNamesFromJsonValue(map, item);
    return;
  }
  const obj = node as Record<string, unknown>;
  const candidateId = obj.id ?? obj.uuid ?? obj.accountId ?? obj.providerId;
  const candidateName = obj.name ?? obj.label ?? obj.title ?? obj.alias ?? obj.email;
  if (typeof candidateId === "string" && typeof candidateName === "string") {
    recordFriendlyName(map, candidateId, candidateName);
  }
  for (const [k, val] of Object.entries(obj)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const child = val as Record<string, unknown>;
      const childName = child.name ?? child.label ?? child.title ?? child.alias ?? child.email;
      if (typeof childName === "string") {
        recordFriendlyName(map, k, childName);
      }
    }
    if (Array.isArray(val) || (val && typeof val === "object")) {
      extractNamesFromJsonValue(map, val);
    }
  }
}

function readCcSwitchMetadata(userHome: string): {
  ccSwitchRoots: string[];
  namesById: Map<string, string>;
} {
  const namesById = new Map<string, string>();
  const defaultCcRoot = path.join(userHome, ".cc-switch");
  const rootCandidates = [defaultCcRoot];

  const settingsFile = path.join(defaultCcRoot, "settings.json");
  if (isRegularFileSync(settingsFile)) {
    try {
      const rawText = fs.readFileSync(settingsFile, "utf-8");
      if (rawText.length <= 512 * 1024) {
        const parsed = JSON.parse(rawText) as Record<string, unknown>;
        for (const key of ["dataDir", "customDataDir", "storageDir", "dataLocation", "ccSwitchDir"]) {
          const val = parsed?.[key];
          if (typeof val === "string" && val.trim()) {
            const resolved = path.resolve(val.trim());
            if (isDirectorySync(resolved)) rootCandidates.push(resolved);
          }
        }
        if (parsed?.data && typeof parsed.data === "object") {
          const dataObj = parsed.data as Record<string, unknown>;
          for (const key of ["location", "dir", "path", "dataDir"]) {
            const val = dataObj[key];
            if (typeof val === "string" && val.trim()) {
              const resolved = path.resolve(val.trim());
              if (isDirectorySync(resolved)) rootCandidates.push(resolved);
            }
          }
        }
      }
    } catch {
      // 忽略损坏的第三方 settings.json
    }
  }

  const seenRoots = new Set<string>();
  const ccSwitchRoots: string[] = [];
  for (const root of rootCandidates) {
    if (!isDirectorySync(root)) continue;
    const key = canonicalPathKey(root);
    if (seenRoots.has(key)) continue;
    seenRoots.add(key);
    ccSwitchRoots.push(root);
  }

  for (const ccRoot of ccSwitchRoots) {
    let rootEntries: fs.Dirent[] = [];
    try {
      rootEntries = fs.readdirSync(ccRoot, { withFileTypes: true });
    } catch {
      rootEntries = [];
    }
    for (const entry of rootEntries) {
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith("_accounts.json") && entry.name !== "live-state.json") continue;
      const jf = path.join(ccRoot, entry.name);
      try {
        const txt = fs.readFileSync(jf, "utf-8");
        if (txt.length <= 1024 * 1024) {
          extractNamesFromJsonValue(namesById, JSON.parse(txt));
        }
      } catch {
        // ignore malformed json
      }
    }

    const dbPath = path.join(ccRoot, "cc-switch.db");
    if (!isRegularFileSync(dbPath)) continue;
    let safeWal = true;
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${dbPath}${suffix}`;
      if (fs.existsSync(sidecar) && !isRegularFileSync(sidecar)) {
        safeWal = false;
        break;
      }
    }
    if (!safeWal) continue;

    let db: DatabaseSync | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, allowExtension: false });
      db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY");
      const tableRows = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .all() as Array<{ name?: unknown }>;
      const tables = new Set(
        tableRows
          .map((r) => (typeof r.name === "string" ? r.name : ""))
          .filter((name) => /^[a-zA-Z0-9_]+$/.test(name)),
      );
      for (const table of ["providers", "accounts", "profiles", "cards"]) {
        if (!tables.has(table)) continue;
        try {
          const rows = db.prepare(`SELECT * FROM "${table}" LIMIT 500`).all() as Array<
            Record<string, unknown>
          >;
          for (const row of rows) {
            const id = row.id ?? row.uuid ?? row.provider_id ?? row.account_id;
            const name =
              row.name ?? row.label ?? row.title ?? row.display_name ?? row.alias ?? row.email;
            recordFriendlyName(namesById, id, name);
          }
        } catch {
          // 忽略单张结构不兼容的表
        }
      }
    } catch {
      // 只读打开失败（如锁冲突）时安全回退文件夹名
    } finally {
      try {
        db?.close();
      } catch {
        // ignore close error
      }
    }
  }

  return { ccSwitchRoots, namesById };
}

function formatDiscoveredDisplayAccount(acctName: string, namesById: Map<string, string>): string {
  const friendly = namesById.get(acctName) ?? namesById.get(acctName.toLowerCase());
  if (friendly) return friendly;
  if (RAW_UUID_RE.test(acctName)) return acctName.slice(0, 8);
  return acctName;
}

export function buildProfileEnvRecord(
  profile: Pick<SourceStorageProfileSummary, "rootDir" | "origin" | "envKey" | "envKeys"> & {
    isCustomPrimaryRoot?: boolean;
  },
  forceIncludePrimary = false,
): Record<string, string> | undefined {
  if (!profile.rootDir) return undefined;
  if (!forceIncludePrimary && profile.origin === "primary" && !profile.isCustomPrimaryRoot) {
    return undefined;
  }
  const keys =
    profile.envKeys && profile.envKeys.length > 0
      ? profile.envKeys
      : profile.envKey
        ? [profile.envKey]
        : [];
  if (keys.length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const k of keys) {
    if (k) out[k] = profile.rootDir;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 归一化并去重用户显式配置的附加会话根目录列表（自动剔除空项与默认主目录重复项）。
 */
export function normalizeExtraRootDirs(
  rawDirs: readonly string[] | undefined,
  primaryRootDir?: string,
): string[] {
  if (!Array.isArray(rawDirs) || rawDirs.length === 0) return [];
  const seen = new Set<string>();
  if (primaryRootDir?.trim()) {
    seen.add(canonicalPathKey(primaryRootDir.trim()));
  }
  const out: string[] = [];
  for (const raw of rawDirs) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const resolved = path.resolve(raw.trim());
    const key = canonicalPathKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

/**
 * 根据插件声明的 storage 规则，汇总主目录、用户手动附加目录与内置插件隔离账号目录（如 CC-Switch）。
 * 安全边界：自动目录探测（profileDiscovery）仅对宿主内置插件生效；外部插件只加载用户显式授权的目录。
 */
export function resolveSourceStorageProfiles(params: {
  manifest?: PluginManifest;
  primaryRootDir: string;
  defaultRootDir: string;
  extraRootDirs?: readonly string[];
  disabledProfileIds?: readonly string[];
  profileAliases?: Readonly<Record<string, string>>;
  conversationCounts?: Readonly<Record<string, number>>;
  env?: NodeJS.ProcessEnv;
  isBuiltin: boolean;
}): ResolvedStorageProfile[] {
  const {
    manifest,
    primaryRootDir,
    defaultRootDir,
    extraRootDirs,
    disabledProfileIds,
    profileAliases,
    conversationCounts,
    env,
    isBuiltin,
  } = params;
  const storage = manifest?.storage;
  const resolvedPrimary = primaryRootDir ? path.resolve(primaryRootDir) : "";
  const seen = new Set<string>();
  if (resolvedPrimary) {
    seen.add(canonicalPathKey(resolvedPrimary));
  }
  const disabledSet = new Set(
    (disabledProfileIds ?? []).map((id) => id.trim()).filter((id) => Boolean(id) && id !== "primary"),
  );
  const resolveAlias = (id: string): string | undefined => {
    const raw = profileAliases?.[id];
    const clean = cleanDisplayName(raw);
    return clean || undefined;
  };
  const primaryEnvKeys = storage?.resumeRootEnvKey ? [storage.resumeRootEnvKey] : undefined;

  const isCustomPrimaryRoot = Boolean(
    resolvedPrimary &&
      defaultRootDir &&
      canonicalPathKey(resolvedPrimary) !== canonicalPathKey(defaultRootDir),
  );

  const primaryAlias = resolveAlias("primary");
  const primaryLabel = primaryAlias || "默认目录";
  const profiles: ResolvedStorageProfile[] = [
    {
      id: "primary",
      label: primaryLabel,
      defaultLabel: "默认目录",
      ...(primaryAlias ? { alias: primaryAlias } : {}),
      badgeLabel: primaryLabel,
      rootDir: resolvedPrimary,
      origin: "primary",
      dirExists: isDirectorySync(resolvedPrimary),
      enabled: true,
      ...(typeof conversationCounts?.primary === "number"
        ? { conversationCount: conversationCounts.primary }
        : {}),
      ...(storage?.resumeRootEnvKey ? { envKey: storage.resumeRootEnvKey } : {}),
      ...(primaryEnvKeys ? { envKeys: primaryEnvKeys } : {}),
      ...(isCustomPrimaryRoot ? { isCustomPrimaryRoot: true } : {}),
    },
  ];

  if (storage?.allowExtraRoots && Array.isArray(extraRootDirs)) {
    for (const rawExtra of extraRootDirs) {
      if (typeof rawExtra !== "string" || !rawExtra.trim()) continue;
      const resolvedExtra = path.resolve(rawExtra.trim());
      const key = canonicalPathKey(resolvedExtra);
      if (seen.has(key)) continue;
      seen.add(key);
      const id = `manual:${shortPathHash(resolvedExtra)}`;
      const folderName = path.basename(resolvedExtra) || resolvedExtra;
      const defaultLabel = `附加目录 (${folderName})`;
      const alias = resolveAlias(id);
      const label = alias || defaultLabel;
      const enabled = !disabledSet.has(id);
      profiles.push({
        id,
        label,
        defaultLabel,
        ...(alias ? { alias } : {}),
        badgeLabel: label,
        rootDir: resolvedExtra,
        origin: "manual",
        dirExists: isDirectorySync(resolvedExtra),
        enabled,
        ...(typeof conversationCounts?.[id] === "number"
          ? { conversationCount: conversationCounts[id] }
          : {}),
        ...(storage.resumeRootEnvKey ? { envKey: storage.resumeRootEnvKey } : {}),
        ...(primaryEnvKeys ? { envKeys: primaryEnvKeys } : {}),
      });
    }
  }

  if (isBuiltin && Array.isArray(storage?.profileDiscovery) && storage.profileDiscovery.length > 0) {
    const userHome = resolveUserHomeFromEnv(env);
    const usesCcSwitch = storage.profileDiscovery.some(
      (r) => r.homeSubdir === ".cc-switch" || r.homeSubdir.startsWith(".cc-switch/"),
    );
    const ccMeta = usesCcSwitch
      ? readCcSwitchMetadata(userHome)
      : { ccSwitchRoots: [] as string[], namesById: new Map<string, string>() };

    const rawDiscovered: Array<{
      id: string;
      acctName: string;
      displayAcct: string;
      sourceBadge: string;
      rootDir: string;
      envKey?: string;
      envKeys?: string[];
      defaultChannel?: "cli" | "desktop";
    }> = [];

    for (const rule of storage.profileDiscovery) {
      const candidateRuleBases: string[] = [];
      const homeBase = path.resolve(userHome, rule.homeSubdir);
      if (isInsideDir(userHome, homeBase) && isDirectorySync(homeBase)) {
        candidateRuleBases.push(homeBase);
      }
      if (rule.homeSubdir.startsWith(".cc-switch/")) {
        const subTail = rule.homeSubdir.slice(".cc-switch/".length);
        for (const customCcRoot of ccMeta.ccSwitchRoots) {
          const customBase = path.resolve(customCcRoot, subTail);
          if (isInsideDir(customCcRoot, customBase) && isDirectorySync(customBase)) {
            candidateRuleBases.push(customBase);
          }
        }
      }

      const seenBases = new Set<string>();
      for (const ruleBase of candidateRuleBases) {
        const baseKey = canonicalPathKey(ruleBase);
        if (seenBases.has(baseKey)) continue;
        seenBases.add(baseKey);

        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(ruleBase, { withFileTypes: true });
        } catch {
          continue;
        }
        const acctDirs = entries
          .filter((e) => e.isDirectory() && !e.name.startsWith("."))
          .map((e) => e.name)
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

        const candidates =
          rule.nestedCandidates && rule.nestedCandidates.length > 0 ? rule.nestedCandidates : [""];
        for (const acctName of acctDirs) {
          const acctBase = path.join(ruleBase, acctName);
          let chosenDir: string | null = null;
          for (const rel of candidates) {
            const candidateDir = rel ? path.resolve(acctBase, rel) : acctBase;
            if (rel && !isInsideDir(acctBase, candidateDir)) continue;
            if (isDirectorySync(candidateDir)) {
              chosenDir = candidateDir;
              break;
            }
          }
          if (!chosenDir) continue;
          const key = canonicalPathKey(chosenDir);
          if (seen.has(key)) continue;
          seen.add(key);
          const envKey = rule.resumeEnvKey || storage.resumeRootEnvKey;
          const envKeys =
            rule.resumeEnvKeys && rule.resumeEnvKeys.length > 0
              ? [...rule.resumeEnvKeys]
              : envKey
                ? [envKey]
                : undefined;
          rawDiscovered.push({
            id: `discovered:${rule.id}:${acctName}`,
            acctName,
            displayAcct: formatDiscoveredDisplayAccount(acctName, ccMeta.namesById),
            sourceBadge: rule.sourceBadge,
            rootDir: chosenDir,
            envKey,
            envKeys,
            defaultChannel: rule.defaultChannel,
          });
        }
      }
    }

    const multipleDiscovered = rawDiscovered.length > 1;
    for (const item of rawDiscovered) {
      const defaultLabel = `${item.sourceBadge} (${item.displayAcct})`;
      const alias = resolveAlias(item.id);
      const label = alias || defaultLabel;
      const hasResolvedFriendlyName = item.displayAcct !== item.acctName && !RAW_UUID_RE.test(item.acctName);
      const badgeLabel = alias
        ? alias
        : multipleDiscovered || hasResolvedFriendlyName
          ? defaultLabel
          : item.sourceBadge;
      const enabled = !disabledSet.has(item.id);
      profiles.push({
        id: item.id,
        label,
        defaultLabel,
        ...(alias ? { alias } : {}),
        badgeLabel,
        rootDir: item.rootDir,
        origin: "discovered",
        dirExists: true,
        enabled,
        ...(typeof conversationCounts?.[item.id] === "number"
          ? { conversationCount: conversationCounts[item.id] }
          : {}),
        ...(item.defaultChannel ? { defaultChannel: item.defaultChannel } : {}),
        ...(item.envKey ? { envKey: item.envKey } : {}),
        ...(item.envKeys ? { envKeys: item.envKeys } : {}),
      });
    }
  }

  return profiles;
}
