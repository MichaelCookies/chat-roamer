import fs from "node:fs";
import path from "node:path";
import type {
  McpConfig,
  McpConfigPatch,
  McpPrivacyPolicy,
  McpToolName,
  SendModePreference,
  SourceId,
} from "../../shared/types";
import { AtomicJsonStore } from "../../core/atomic-json-store";
import { resolveAppDataDir } from "../env";

export const ALL_MCP_TOOL_NAMES: McpToolName[] = [
  "archive_list_sources",
  "archive_list_conversations",
  "archive_read_conversation",
  "archive_search",
  "archive_project_progress",
  "archive_create_conversation",
  "archive_rename_conversation",
  "archive_rename_project",
  "archive_enqueue_context",
  "archive_pull_context",
  "archive_wait_for_context",
  "archive_task_status",
  "archive_cancel_task",
];

const TOOL_NAME_SET = new Set<string>(ALL_MCP_TOOL_NAMES);

const DEFAULT_PRIVACY: McpPrivacyPolicy = {
  allowThoughts: false,
  allowArchived: true,
  allowInternal: false,
};

export const DEFAULT_PREFERRED_PORT = 18180;
export const DEFAULT_MAX_HOPS = 3;

export function createDefaultMcpConfig(): McpConfig {
  return {
    enabled: false,
    allowInjection: false,
    allowAutoWake: false,
    exposedSources: [],
    // 直接启动新 CLI 任务需要显式勾选，旧配置也不自动增加这项权限。
    enabledTools: ALL_MCP_TOOL_NAMES.filter(name => !["archive_create_conversation", "archive_rename_conversation", "archive_rename_project"].includes(name)),
    privacy: { ...DEFAULT_PRIVACY },
    defaultSendMode: "auto",
    defaultMaxHops: DEFAULT_MAX_HOPS,
    preferredPort: DEFAULT_PREFERRED_PORT,
  };
}

function normalizeSendMode(
  raw: unknown,
  fallback: SendModePreference = "auto",
): SendModePreference {
  return raw === "auto" || raw === "now" || raw === "next" ? raw : fallback;
}

function normalizeMaxHops(raw: unknown, fallback = DEFAULT_MAX_HOPS): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return fallback;
  return raw >= 1 && raw <= 10 ? raw : fallback;
}

function normalizePort(raw: unknown, fallback = DEFAULT_PREFERRED_PORT): number {
  if (typeof raw !== "number" || !Number.isInteger(raw)) return fallback;
  return raw >= 1024 && raw <= 65535 ? raw : fallback;
}

/**
 * 安全读取 `<dataDir>/mcp.json` 中持久化的监听端口（未配置或非法时回落 `18180`）。
 */
export function readPreferredPort(dataDir = resolveAppDataDir()): number {
  try {
    const filePath = path.join(path.resolve(dataDir), "mcp.json");
    if (!fs.existsSync(filePath)) return DEFAULT_PREFERRED_PORT;
    const raw = JSON.parse(fs.readFileSync(filePath, "utf-8")) as Partial<McpConfig>;
    return normalizePort(raw?.preferredPort, DEFAULT_PREFERRED_PORT);
  } catch {
    return DEFAULT_PREFERRED_PORT;
  }
}

function normalizeSourceIds(raw: unknown): SourceId[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: SourceId[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizeToolNames(
  raw: unknown,
  fallback: McpToolName[],
): McpToolName[] {
  if (!Array.isArray(raw)) return [...fallback];
  const seen = new Set<McpToolName>();
  const out: McpToolName[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim() as McpToolName;
    if (!TOOL_NAME_SET.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function normalizePrivacy(
  raw: unknown,
  fallback: McpPrivacyPolicy,
): McpPrivacyPolicy {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    allowThoughts:
      typeof obj.allowThoughts === "boolean"
        ? obj.allowThoughts
        : fallback.allowThoughts,
    allowArchived:
      typeof obj.allowArchived === "boolean"
        ? obj.allowArchived
        : fallback.allowArchived,
    allowInternal:
      typeof obj.allowInternal === "boolean"
        ? obj.allowInternal
        : fallback.allowInternal,
  };
}

interface McpConfigFile extends McpConfig {
  version: 1;
  schemaRevision?: number;
}

const CURRENT_SCHEMA_REVISION = 4;

function createDefaultMcpConfigFile(): McpConfigFile {
  return { version: 1, schemaRevision: CURRENT_SCHEMA_REVISION, ...createDefaultMcpConfig() };
}

function parseMcpConfigFile(
  raw: unknown,
  defaultsFile: McpConfigFile,
): McpConfigFile {
  const parsed =
    raw && typeof raw === "object" ? (raw as Partial<McpConfigFile>) : null;
  if (!parsed) return defaultsFile;
  let enabledTools =
    parsed.enabledTools !== undefined
      ? normalizeToolNames(parsed.enabledTools, defaultsFile.enabledTools)
      : defaultsFile.enabledTools;
  const rev = typeof parsed.schemaRevision === "number" ? parsed.schemaRevision : 1;
  if (
    rev < 2 &&
    enabledTools.includes("archive_pull_context") &&
    !enabledTools.includes("archive_wait_for_context")
  ) {
    enabledTools = [...enabledTools, "archive_wait_for_context"];
  }
  if (
    rev < 3 &&
    (enabledTools.includes("archive_enqueue_context") ||
      enabledTools.includes("archive_pull_context") ||
      enabledTools.includes("archive_list_sources")) &&
    !enabledTools.includes("archive_task_status")
  ) {
    enabledTools = [...enabledTools, "archive_task_status"];
  }
  if (
    rev < 4 &&
    (enabledTools.includes("archive_enqueue_context") ||
      enabledTools.includes("archive_task_status")) &&
    !enabledTools.includes("archive_cancel_task")
  ) {
    enabledTools = [...enabledTools, "archive_cancel_task"];
  }
  return {
    version: 1,
    schemaRevision: CURRENT_SCHEMA_REVISION,
    allowInjection: parsed.allowInjection === true,
    allowAutoWake: parsed.allowAutoWake === true,
    enabled:
      typeof parsed.enabled === "boolean"
        ? parsed.enabled
        : defaultsFile.enabled,
    exposedSources:
      parsed.exposedSources !== undefined
        ? normalizeSourceIds(parsed.exposedSources)
        : defaultsFile.exposedSources,
    enabledTools,
    privacy: normalizePrivacy(parsed.privacy, defaultsFile.privacy),
    defaultSendMode: normalizeSendMode(
      parsed.defaultSendMode,
      defaultsFile.defaultSendMode,
    ),
    defaultMaxHops: normalizeMaxHops(
      parsed.defaultMaxHops,
      defaultsFile.defaultMaxHops,
    ),
    preferredPort: normalizePort(
      parsed.preferredPort,
      defaultsFile.preferredPort,
    ),
  };
}

function cloneMcpConfig(cfg: McpConfig): McpConfig {
  return {
    enabled: cfg.enabled,
    allowInjection: cfg.allowInjection,
    allowAutoWake: cfg.allowAutoWake,
    exposedSources: [...cfg.exposedSources],
    enabledTools: [...cfg.enabledTools],
    privacy: { ...cfg.privacy },
    defaultSendMode: cfg.defaultSendMode,
    defaultMaxHops: cfg.defaultMaxHops,
    preferredPort: cfg.preferredPort,
  };
}

/**
 * 持久化主程序对 MCP 服务的开关、授权数据源、工具权限与隐私策略（`<dataDir>/mcp.json`）。
 * 默认安全关闭（`enabled: false`, `exposedSources: []`）。
 */
export class McpConfigStore {
  private readonly store: AtomicJsonStore<McpConfigFile>;

  constructor(dataDirOrFilePath = resolveAppDataDir()) {
    const resolved = path.resolve(dataDirOrFilePath);
    const filePath = resolved.toLowerCase().endsWith(".json")
      ? resolved
      : path.join(resolved, "mcp.json");
    this.store = new AtomicJsonStore<McpConfigFile>({
      filePath,
      createDefault: createDefaultMcpConfigFile,
      parse: parseMcpConfigFile,
    });
  }

  getConfig(): McpConfig {
    const { data } = this.store.readSync();
    return cloneMcpConfig(data);
  }

  async updateConfig(patch: McpConfigPatch): Promise<McpConfig> {
    const updated = await this.store.update((current) => ({
      version: 1,
      schemaRevision: CURRENT_SCHEMA_REVISION,
      allowInjection: typeof patch.allowInjection === "boolean" ? patch.allowInjection : current.allowInjection,
      allowAutoWake: typeof patch.allowAutoWake === "boolean" ? patch.allowAutoWake : current.allowAutoWake,
      enabled:
        typeof patch.enabled === "boolean" ? patch.enabled : current.enabled,
      exposedSources:
        patch.exposedSources !== undefined
          ? normalizeSourceIds(patch.exposedSources)
          : [...current.exposedSources],
      enabledTools:
        patch.enabledTools !== undefined
          ? normalizeToolNames(patch.enabledTools, current.enabledTools)
          : [...current.enabledTools],
      privacy: patch.privacy
        ? normalizePrivacy(patch.privacy, current.privacy)
        : { ...current.privacy },
      defaultSendMode:
        patch.defaultSendMode !== undefined
          ? normalizeSendMode(patch.defaultSendMode, current.defaultSendMode)
          : current.defaultSendMode,
      defaultMaxHops:
        patch.defaultMaxHops !== undefined
          ? (() => {
              if (
                typeof patch.defaultMaxHops !== "number" ||
                !Number.isInteger(patch.defaultMaxHops) ||
                patch.defaultMaxHops < 1 ||
                patch.defaultMaxHops > 10
              ) {
                throw new Error("连续自动联动次数上限需为 1 至 10 的整数");
              }
              return patch.defaultMaxHops;
            })()
          : current.defaultMaxHops,
      preferredPort:
        patch.preferredPort !== undefined
          ? (() => {
              if (
                typeof patch.preferredPort !== "number" ||
                !Number.isInteger(patch.preferredPort) ||
                patch.preferredPort < 1024 ||
                patch.preferredPort > 65535
              ) {
                throw new Error("监听端口需为 1024 至 65535 的整数");
              }
              return patch.preferredPort;
            })()
          : current.preferredPort,
    }));
    return cloneMcpConfig(updated);
  }
}
