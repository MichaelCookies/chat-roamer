import type {
  McpCapabilitiesResponse,
  McpConfigPatch,
  McpStatusResponse,
} from "../../shared/types";
import type { EvaluatedClientSession } from "./mcp-session-tracker";

/**
 * L3 助手连接与 MCP 策略控制契约端口：
 * HTTP 路由层仅依赖此领域接口完成连接巡检、配置更新、会话驱逐与工具集变更通知，
 * 严禁反向导入 L4 `server/mcp/*` 协议网关实现。
 */
export interface McpSessionControlPort {
  readonly serverInstanceId: string;
  getStatus(baseUrl: string): McpStatusResponse;
  getCapabilities(baseUrl: string): McpCapabilitiesResponse;
  updateConfig(patch: McpConfigPatch, baseUrl: string): Promise<McpStatusResponse>;
  notifyToolsChanged(): void;
  notifyClientToolsChanged(clientId: string): number;
  evaluateClientSession(
    clientId: string,
    options: { requiresToolsList: boolean; toolsSyncTimeoutMs: number },
  ): EvaluatedClientSession | undefined;
  getActiveClientHarnesses(): Set<string>;
  evictClientSessions(clientId: string): number;
  revokeClient(clientId: string): number;
  unrevokeClient(clientId: string): void;
}
