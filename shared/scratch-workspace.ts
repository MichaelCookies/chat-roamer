export const SCRATCH_WORKSPACE_DIRNAME = "scratch-workspaces";

// 客户端在未绑定本地代码仓库时按日自动生成的无工程会话沙盒目录（如 .../2026-10-25/new-chat、.../2026-12-18/ti-qu 等）
const DAILY_AUTO_CHAT_DIR_RE =
  /(?:^|\/)20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/i;

// 各客户端内置的无工程临时沙盒与游乐场目录
const CLIENT_SCRATCH_SEGMENT_RE =
  /\/(?:\.gemini\/[^/]+\/(?:scratch|playground)|temp\/[^/]+\/[^/]+\/[^/]+\/scratchpad|local-agent-mode-sessions)(?:\/|$)/i;

/**
 * 判断某个工作区路径是否属于漫游机或各桌面助手自动分配的「无工程（临时对话）」隔离沙盒目录。
 */
export function isScratchWorkspacePath(rawCwd?: string | null): boolean {
  if (!rawCwd) return false;
  const normalized = rawCwd.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!normalized) return false;
  const marker = `/${SCRATCH_WORKSPACE_DIRNAME}`;
  if (normalized.endsWith(marker) || normalized.includes(`${marker}/`)) {
    return true;
  }
  if (DAILY_AUTO_CHAT_DIR_RE.test(normalized)) {
    return true;
  }
  if (CLIENT_SCRATCH_SEGMENT_RE.test(normalized)) {
    return true;
  }
  return false;
}

/**
 * 综合会话显式无工程标记与路径特征，判断会话是否属于无工程临时对话。
 */
export function isScratchConversation(
  item?: { cwd?: string | null; isScratchWorkspace?: boolean } | null,
): boolean {
  if (!item) return false;
  return Boolean(item.isScratchWorkspace) || isScratchWorkspacePath(item.cwd);
}
