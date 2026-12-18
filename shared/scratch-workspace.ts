export const SCRATCH_WORKSPACE_DIRNAME = "scratch-workspaces";

/**
 * 判断某个工作区路径是否属于漫游机内部自动分配的「无工程（临时聊天）」隔离空白目录。
 */
export function isScratchWorkspacePath(rawCwd?: string | null): boolean {
  if (!rawCwd) return false;
  const normalized = rawCwd.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!normalized) return false;
  const marker = `/${SCRATCH_WORKSPACE_DIRNAME}`;
  return normalized.endsWith(marker) || normalized.includes(`${marker}/`);
}
