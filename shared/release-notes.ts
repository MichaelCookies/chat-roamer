import builtinFeedJson from "./release-notes.json";

export type ReleaseInternalAction =
  | "spotlight:sources"
  | "spotlight:mcp"
  | "spotlight:settings"
  | "open:plugins"
  | "open:mcp"
  | "open:settings"
  | "open:search"
  | "open:queue"
  | "open:update";

export interface ReleaseNoteItem {
  id: string;
  title: string;
  summary?: string;
  badge?: string;
  action?: string;
  actionLabel?: string;
  isExternalUrl?: boolean;
}

export interface ResolvedReleaseNotesCard {
  version: string;
  noticeId: string;
  autoPopup: boolean;
  dialogTitle: string;
  subtitle?: string;
  dismissLabel: string;
  items: ReleaseNoteItem[];
  source: "remote" | "cache" | "builtin";
}

const INTERNAL_ACTIONS = new Set<string>([
  "spotlight:sources",
  "spotlight:mcp",
  "spotlight:settings",
  "open:plugins",
  "open:mcp",
  "open:settings",
  "open:search",
  "open:queue",
  "open:update",
]);

const LEGACY_SPOTLIGHT_MAP: Record<string, ReleaseInternalAction> = {
  sources: "spotlight:sources",
  mcp: "spotlight:mcp",
  settings: "spotlight:settings",
};

function cleanSingleLine(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function interpolateTemplate(
  text: string,
  vars: { productName: string; version: string },
): string {
  return text
    .replace(/\{productName\}/g, vars.productName)
    .replace(/\{version\}/g, vars.version);
}

export function sanitizeReleaseAction(
  rawAction: unknown,
): { action: string; isExternalUrl: boolean } | null {
  if (typeof rawAction !== "string" || !rawAction.trim()) {
    if (rawAction && typeof rawAction === "object" && !Array.isArray(rawAction)) {
      const obj = rawAction as Record<string, unknown>;
      if (obj.type === "url" && typeof obj.url === "string") {
        return sanitizeReleaseAction(obj.url);
      }
      if (typeof obj.target === "string") {
        return sanitizeReleaseAction(obj.target);
      }
    }
    return null;
  }
  const trimmed = rawAction.trim();
  if (Object.prototype.hasOwnProperty.call(LEGACY_SPOTLIGHT_MAP, trimmed)) {
    return { action: LEGACY_SPOTLIGHT_MAP[trimmed], isExternalUrl: false };
  }
  if (INTERNAL_ACTIONS.has(trimmed)) {
    return { action: trimmed, isExternalUrl: false };
  }
  if (/^https:\/\/\S+$/i.test(trimmed) && trimmed.length <= 512) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === "https:" && !parsed.username && !parsed.password) {
        return { action: parsed.toString(), isExternalUrl: true };
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractRawVersionEntry(rawFeed: unknown, targetVersion: string): Record<string, unknown> | null {
  if (!rawFeed || typeof rawFeed !== "object" || Array.isArray(rawFeed)) return null;
  const root = rawFeed as Record<string, unknown>;

  if (root.releases && typeof root.releases === "object") {
    if (Array.isArray(root.releases)) {
      const matched = root.releases.find(
        (entry) =>
          entry &&
          typeof entry === "object" &&
          !Array.isArray(entry) &&
          String((entry as Record<string, unknown>).version ?? "").trim() === targetVersion,
      );
      if (matched && typeof matched === "object") return matched as Record<string, unknown>;
    } else {
      const dict = root.releases as Record<string, unknown>;
      const direct = dict[targetVersion] ?? dict[`v${targetVersion}`];
      if (direct && typeof direct === "object" && !Array.isArray(direct)) {
        return direct as Record<string, unknown>;
      }
    }
  }

  if (Array.isArray(root.items)) {
    const declaredVer = typeof root.version === "string" ? root.version.trim().replace(/^v/i, "") : "";
    if (!declaredVer || declaredVer === targetVersion) {
      return root;
    }
  }

  return null;
}

export function resolveReleaseNotesFromFeed(
  rawFeed: unknown,
  params: {
    version: string;
    productName: string;
    source: "remote" | "cache" | "builtin";
  },
): ResolvedReleaseNotesCard | null {
  const version = params.version.trim().replace(/^v/i, "");
  const entry = extractRawVersionEntry(rawFeed, version);
  if (!entry || !Array.isArray(entry.items)) return null;

  const vars = { productName: params.productName, version };
  const items: ReleaseNoteItem[] = [];
  const seenIds = new Set<string>();

  for (let i = 0; i < entry.items.length && items.length < 12; i += 1) {
    const rawItem = entry.items[i];
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const obj = rawItem as Record<string, unknown>;
    const title = interpolateTemplate(cleanSingleLine(obj.title, 96), vars);
    if (!title) continue;
    const rawId = cleanSingleLine(obj.id, 48) || `item-${i + 1}`;
    const id = seenIds.has(rawId) ? `${rawId}-${i + 1}` : rawId;
    seenIds.add(id);

    const summary = interpolateTemplate(cleanSingleLine(obj.summary ?? obj.description, 180), vars);
    const badge = cleanSingleLine(obj.badge ?? obj.tag, 16);
    const sanitizedAct = sanitizeReleaseAction(obj.action ?? obj.target);
    const defaultActionLabel = sanitizedAct?.isExternalUrl ? "查看详情" : "定位查看";
    const actionLabel = sanitizedAct
      ? cleanSingleLine(obj.actionLabel, 20) || defaultActionLabel
      : undefined;

    items.push({
      id,
      title,
      ...(summary ? { summary } : {}),
      ...(badge ? { badge } : {}),
      ...(sanitizedAct
        ? {
            action: sanitizedAct.action,
            actionLabel,
            ...(sanitizedAct.isExternalUrl ? { isExternalUrl: true } : {}),
          }
        : {}),
    });
  }

  if (items.length === 0) return null;

  const rawTitle =
    cleanSingleLine(entry.dialogTitle ?? entry.title, 80) || "{productName} v{version} 更新说明";
  const dialogTitle = interpolateTemplate(rawTitle, vars);
  const subtitle = interpolateTemplate(cleanSingleLine(entry.subtitle ?? entry.summary, 180), vars);
  const dismissLabel = cleanSingleLine(entry.dismissLabel ?? entry.confirmLabel, 20) || "知道了";
  const noticeId = cleanSingleLine(entry.noticeId, 64) || version;
  const autoPopup = typeof entry.autoPopup === "boolean" ? entry.autoPopup : true;

  return {
    version,
    noticeId,
    autoPopup,
    dialogTitle,
    ...(subtitle ? { subtitle } : {}),
    dismissLabel,
    items,
    source: params.source,
  };
}

export function getBuiltinReleaseNotesCard(params: {
  version: string;
  productName: string;
}): ResolvedReleaseNotesCard {
  const resolved = resolveReleaseNotesFromFeed(builtinFeedJson, {
    ...params,
    source: "builtin",
  });
  if (resolved) return resolved;

  const firstKey = Object.keys(builtinFeedJson.releases ?? {})[0] || params.version;
  const fallback = resolveReleaseNotesFromFeed(builtinFeedJson, {
    version: firstKey,
    productName: params.productName,
    source: "builtin",
  });
  if (fallback) {
    return {
      ...fallback,
      version: params.version,
      noticeId: params.version,
      dialogTitle: `${params.productName} v${params.version} 更新说明`,
    };
  }
  return {
    version: params.version,
    noticeId: params.version,
    autoPopup: false,
    dialogTitle: `${params.productName} v${params.version} 更新说明`,
    dismissLabel: "知道了",
    items: [],
    source: "builtin",
  };
}

function compareSemverDesc(a: string, b: string): number {
  const parse = (ver: string) => {
    const clean = ver.trim().replace(/^v/i, "");
    const [core, pre = ""] = clean.split("-", 2);
    const nums = core.split(".").map((n) => Number.parseInt(n, 10) || 0);
    return { major: nums[0] ?? 0, minor: nums[1] ?? 0, patch: nums[2] ?? 0, pre };
  };
  const va = parse(a);
  const vb = parse(b);
  if (va.major !== vb.major) return vb.major - va.major;
  if (va.minor !== vb.minor) return vb.minor - va.minor;
  if (va.patch !== vb.patch) return vb.patch - va.patch;
  if (va.pre === vb.pre) return 0;
  if (!va.pre) return -1;
  if (!vb.pre) return 1;
  return vb.pre.localeCompare(va.pre, undefined, { numeric: true });
}

export function listBuiltinReleaseHistory(productName: string): ResolvedReleaseNotesCard[] {
  const releases = builtinFeedJson.releases ?? {};
  return Object.keys(releases)
    .sort(compareSemverDesc)
    .map((ver) =>
      resolveReleaseNotesFromFeed(builtinFeedJson, {
        version: ver,
        productName,
        source: "builtin",
      }),
    )
    .filter((entry): entry is ResolvedReleaseNotesCard => Boolean(entry && entry.items.length > 0));
}
