export type AppUpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface AppUpdateState {
  enabled: boolean;
  supported: boolean;
  status: AppUpdateStatus;
  currentVersion: string;
  allowPrereleaseChannel: boolean;
  receivePrerelease: boolean;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseSummary: string | null;
  progressPercent: number | null;
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
  lastCheckedAt: string | null;
  /** 仅面向用户的自然中文错误提示，绝不包含底层错误码、堆栈或原始 URL */
  errorMessage: string | null;
}

export interface AppUpdateActionResult {
  ok: boolean;
  canceled?: boolean;
  message?: string;
}

export function isPrereleaseVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+-[0-9A-Za-z.-]+/.test(version.trim().replace(/^[vV]/, ""));
}

interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
}

function parseStrictSemver(raw: string): ParsedSemver | null {
  const cleaned = raw.trim().replace(/^[vV]/, "").split("+")[0] ?? "";
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(cleaned);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  const prerelease = match[4] ? match[4].split(".") : [];
  if (prerelease.some((part) => !part || !/^[0-9A-Za-z-]+$/.test(part))) {
    return null;
  }
  return { major, minor, patch, prerelease };
}

/**
 * 按 SemVer 2.0.0 规范比较两个版本号（忽略 `+build` 构建元数据与前导 `v`）：
 * - `a > b` 返回 `1`
 * - `a < b` 返回 `-1`
 * - `a == b` 返回 `0`
 * - 任一版本号非法返回 `null`
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
  const pa = parseStrictSemver(a);
  const pb = parseStrictSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;

  const preA = pa.prerelease;
  const preB = pb.prerelease;
  if (preA.length === 0 && preB.length === 0) return 0;
  if (preA.length === 0) return 1;
  if (preB.length === 0) return -1;

  const len = Math.min(preA.length, preB.length);
  for (let i = 0; i < len; i += 1) {
    const idA = preA[i];
    const idB = preB[i];
    if (idA === idB) continue;
    const numA = /^\d+$/.test(idA);
    const numB = /^\d+$/.test(idB);
    if (numA && numB) {
      const na = Number(idA);
      const nb = Number(idB);
      if (na !== nb) return na > nb ? 1 : -1;
      continue;
    }
    if (numA !== numB) {
      return numA ? -1 : 1;
    }
    return idA > idB ? 1 : -1;
  }
  if (preA.length === preB.length) return 0;
  return preA.length > preB.length ? 1 : -1;
}

/**
 * 判断候选版本是否严格高于当前版本（杜绝预发布通道反向降级提示）。
 */
export function isNewerSemver(candidateVersion: string, currentVersion: string): boolean {
  return compareSemver(candidateVersion, currentVersion) === 1;
}

export function resolveReleaseChannelForVersion(version: string): "beta" | "latest" {
  return isPrereleaseVersion(version) ? "beta" : "latest";
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return unitIndex === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatCheckedAtLabel(iso: string | null, now: Date = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(date)) / 86_400_000);
  if (diffDays === 0) return `今天 ${hhmm}`;
  if (diffDays === 1) return `昨天 ${hhmm}`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${hhmm}`;
}

/**
 * 判断异常是否属于“目标发布尚无更新清单（如旧版未附 latest.yml / 尚无对应预发布清单）”。
 * 检查阶段遇到此类 404 时应平静视作“当前已是最新版本”，绝不向用户抛红报错。
 */
export function isMissingManifestError(err: unknown): boolean {
  const raw =
    err instanceof Error
      ? `${(err as { code?: string }).code ?? ""} ${err.message}`
      : typeof err === "string"
        ? err
        : "";
  return /channel_file_not_found|no_published_versions|cannot find (?:latest|beta|alpha)[\w.-]*\.yml|\b404\b|not found/i.test(
    raw,
  );
}

/**
 * 将底层网络/校验/安装异常脱敏为自然中文提示，
 * 严禁将 ERR_CONNECTION_TIMED_OUT、ENOTFOUND、堆栈或 URL 暴露到前端界面。
 */
export function sanitizeUpdateErrorMessage(err: unknown): string {
  const raw =
    err instanceof Error
      ? `${(err as { code?: string }).code ?? ""} ${err.message}`
      : typeof err === "string"
        ? err
        : "";
  const lower = raw.toLowerCase();

  if (
    /timed?_?out|etimedout|err_connection|econnrefused|econnreset|enotfound|eai_again|enetunreach|ehostunreach|network|proxy|socket hang up|err_internet_disconnected|err_name_not_resolved|err_proxy|502|503|504/.test(
      lower,
    )
  ) {
    return "无法连接更新服务，请检查网络或代理后重试";
  }
  if (/sha512|checksum|hash|integrity|corrupt|invalid_signature|blockmap/.test(lower)) {
    return "更新文件完整性校验未通过，请重新下载。";
  }
  if (/channel_file_not_found|no_published_versions|404|not found/.test(lower)) {
    return "更新包暂不可用，请稍后重试。";
  }
  if (/eacces|eperm|ebusy|enospc|space|permission|elevat|install/.test(lower)) {
    return "当前无法写入或启动更新安装，请检查磁盘空间后重试。";
  }
  return "检查或获取更新时遇到异常，请稍后再试。";
}

export function createInitialAppUpdateState(options: {
  enabled: boolean;
  supported: boolean;
  currentVersion: string;
  allowPrereleaseChannel: boolean;
  receivePrerelease: boolean;
}): AppUpdateState {
  return {
    enabled: options.enabled,
    supported: options.supported,
    status: "idle",
    currentVersion: options.currentVersion,
    allowPrereleaseChannel: options.allowPrereleaseChannel,
    receivePrerelease: options.receivePrerelease,
    availableVersion: null,
    releaseDate: null,
    releaseSummary: null,
    progressPercent: null,
    transferredBytes: 0,
    totalBytes: 0,
    bytesPerSecond: 0,
    lastCheckedAt: null,
    errorMessage: null,
  };
}
