import type {
  ClientConfigState,
  ClientConnectionStatus,
  ClientDiagnosticSnapshot,
  ClientFileLockDetails,
  ClientHookState,
  ClientPrimaryAction,
  ClientReloadPolicy,
  ClientToolSyncState,
  ClientTransportState,
  ClientViewStatus,
  Harness,
  McpStdioLaunchSpec,
  ProcessProbeSnapshot,
} from "../../shared/types";
import type { EvaluatedClientSession } from "./mcp-session-tracker";

export interface ResolveClientStateInput {
  harness: Harness;
  displayName: string;
  mcpEnabled?: boolean;
  serverInstanceId: string;
  mcpConfigured: boolean;
  hookConfigured: boolean;
  clientDisabled?: boolean;
  configParseError?: string;
  hookParseError?: string;
  driftMessage?: string;
  lockError?: ClientFileLockDetails;
  lastFailureMessage?: string;
  configuredEndpoint?: string;
  configuredTransport?: "stdio" | "http";
  configuredStdio?: McpStdioLaunchSpec;
  configuredHookCommand?: string;
  bridgeRuntime: ClientDiagnosticSnapshot["bridgeRuntime"];
  evaluatedSession?: EvaluatedClientSession;
  processProbe?: ProcessProbeSnapshot;
  canRestartClient: boolean;
  reloadPolicy?: ClientReloadPolicy;
  autoSyncedOnStartup: boolean;
  inConnectingGrace: boolean;
}

export function resolveClientConnectionStatus(
  input: ResolveClientStateInput,
): ClientConnectionStatus {
  const {
    harness,
    displayName,
    mcpEnabled = true,
    serverInstanceId,
    mcpConfigured,
    hookConfigured,
    clientDisabled = false,
    configParseError,
    hookParseError,
    driftMessage,
    lockError,
    lastFailureMessage,
    configuredEndpoint,
    configuredTransport,
    configuredStdio,
    configuredHookCommand,
    bridgeRuntime,
    evaluatedSession,
    processProbe,
    canRestartClient,
    reloadPolicy,
    autoSyncedOnStartup,
    inConnectingGrace,
  } = input;

  const processState = processProbe?.state ?? "stopped";

  let configState: ClientConfigState = "unconfigured";
  if (lockError) {
    configState = "locked";
  } else if (configParseError) {
    configState = "invalid";
  } else if (clientDisabled) {
    configState = "client_disabled";
  } else if (!mcpConfigured && !hookConfigured) {
    configState = "unconfigured";
  } else if (!mcpConfigured || !hookConfigured || driftMessage) {
    configState = "drifted";
  } else {
    configState = "valid";
  }

  let hookState: ClientHookState = "unconfigured";
  if (hookParseError) {
    hookState = "invalid";
  } else if (!hookConfigured) {
    hookState = mcpConfigured ? "drifted" : "unconfigured";
  } else if (driftMessage && driftMessage.includes("Hook")) {
    hookState = "drifted";
  } else {
    hookState = "valid";
  }

  const configured = configState === "valid" && hookState === "valid";
  const ev = evaluatedSession?.evidence;
  const sessionVerdict = evaluatedSession?.verdict;

  const transportState: ClientTransportState = ev
    ? "connected"
    : inConnectingGrace
      ? "connecting"
      : "offline";

  let toolSyncState: ClientToolSyncState = "not_started";
  if (sessionVerdict === "ready") toolSyncState = "ready";
  else if (sessionVerdict === "syncing_tools") toolSyncState = "pending";
  else if (sessionVerdict === "tools_stale") toolSyncState = "stale";
  else if (sessionVerdict === "no_tools") toolSyncState = "empty";
  else if (sessionVerdict === "tools_timeout") toolSyncState = "timeout";

  let viewStatus: ClientViewStatus;
  let primaryAction: ClientPrimaryAction = "none";
  let statusText: string;
  let diagnosticError: string | undefined = driftMessage || lastFailureMessage;

  if (!mcpConfigured && !hookConfigured) {
    if (lastFailureMessage) {
      viewStatus = "recovery_failed";
      primaryAction = "connect";
      statusText = "连接失败，配置已清理";
    } else {
      viewStatus = "unconfigured";
      primaryAction = "connect";
      statusText = "未连接";
    }
  } else if (configState === "locked") {
    viewStatus = "config_locked";
    primaryAction = canRestartClient ? "resolve_lock" : "repair_config";
    diagnosticError = lockError?.message || diagnosticError;
    statusText = "配置文件被占用，无法完成更新";
  } else if (configState === "invalid" || hookState === "invalid") {
    viewStatus = "config_invalid";
    primaryAction = "repair_config";
    diagnosticError = configParseError || hookParseError || "配置文件格式损坏";
    statusText = "连接配置无法解析，请检查或修复";
  } else if (configState === "client_disabled") {
    viewStatus = "client_disabled";
    primaryAction = "repair_config";
    diagnosticError = `已在 ${displayName} 内将该 MCP 服务设为停用`;
    statusText = `已在 ${displayName} 内停用该服务`;
  } else if (configState === "drifted" || hookState === "drifted") {
    viewStatus = "drifted";
    primaryAction = "repair_config";
    if (!diagnosticError) {
      diagnosticError = mcpConfigured ? "Hook 监听未写入配置" : "MCP 端点未写入配置";
    }
    statusText = "连接配置需要更新";
  } else if (!mcpEnabled) {
    viewStatus = "service_disabled";
    primaryAction = "none";
    statusText = "MCP 服务未开启";
  } else if (sessionVerdict === "ready") {
    viewStatus = "ready";
    primaryAction = "none";
    const count = ev?.listedToolCount;
    statusText =
      typeof count === "number" && count > 0
        ? `已连接（已同步 ${count} 个工具）`
        : "已连接";
  } else if (sessionVerdict === "no_tools") {
    viewStatus = "no_tools";
    primaryAction = "refresh_tools";
    statusText = "已连接，但当前未开放可用工具";
  } else if (sessionVerdict === "tools_stale") {
    viewStatus = "tools_stale";
    primaryAction = "refresh_tools";
    diagnosticError = diagnosticError || "工具或权限已变更，刷新工具列表后生效";
    statusText = "已连接，工具列表待刷新";
  } else if (sessionVerdict === "syncing_tools") {
    viewStatus = "syncing_tools";
    primaryAction = "none";
    statusText = reloadPolicy?.activatingHint || `正在等待 ${displayName} 同步工具列表…`;
  } else if (sessionVerdict === "tools_timeout") {
    viewStatus = "tools_timeout";
    primaryAction = "refresh_tools";
    diagnosticError = diagnosticError || `${displayName} 已建立会话，但超时未完成工具列表同步`;
    statusText = "已建立连接，但工具列表同步超时";
  } else if (inConnectingGrace) {
    viewStatus = "connecting";
    primaryAction = "none";
    statusText = reloadPolicy?.activatingHint || `正在等待 ${displayName} 建立连接…`;
  } else if (processState === "running") {
    viewStatus = "disconnected_running";
    primaryAction = "reconnect";
    diagnosticError =
      diagnosticError ||
      (autoSyncedOnStartup
        ? `已自动对齐 ${displayName} 桥接配置，重新连接即可生效`
        : `检测到 ${displayName} 正在运行，但尚未建立 MCP 连接`);
    statusText = `尚未建立连接（${displayName} 正在运行）`;
  } else if (processState === "unknown") {
    viewStatus = "probe_unknown";
    primaryAction = "reconnect";
    statusText = "尚未连接（无法确认客户端运行状态）";
  } else {
    viewStatus = "configured_idle";
    primaryAction = "recheck";
    statusText = `尚未连接（未检测到 ${displayName} 运行）`;
  }

  const connected = viewStatus === "ready";
  const loadedToolCount =
    ev?.listedToolCount !== undefined && ev.listedToolCount > 0
      ? ev.listedToolCount
      : undefined;

  const diagnostic: ClientDiagnosticSnapshot = {
    serverInstanceId,
    configState,
    hookState,
    processState,
    ...(processProbe?.durationMs !== undefined ? { processProbeMs: processProbe.durationMs } : {}),
    ...(processProbe?.stale !== undefined ? { processProbeStale: processProbe.stale } : {}),
    ...(processProbe?.errorCode !== undefined ? { processProbeError: processProbe.errorCode } : {}),
    bridgeRuntime,
    ...(ev?.bridgeInstanceId !== undefined ? { bridgeInstanceId: ev.bridgeInstanceId } : {}),
    ...(ev?.bridgeVersion !== undefined ? { bridgeVersion: ev.bridgeVersion } : {}),
    ...(ev?.sessionId !== undefined ? { sessionId: ev.sessionId } : {}),
    streamConnected: Boolean(ev?.streamConnected),
    toolSyncState,
    ...(ev?.listedToolCount !== undefined ? { syncedToolCount: ev.listedToolCount } : {}),
    ...(ev ? { lastHandshakeAt: new Date(ev.initializedAt).toISOString() } : {}),
    ...(ev?.toolsListedAt ? { lastToolsSyncAt: new Date(ev.toolsListedAt).toISOString() } : {}),
    ...(lockError?.message || diagnosticError ? { lastError: lockError?.message || diagnosticError } : {}),
  };

  return {
    harness,
    configured,
    ...(clientDisabled ? { clientDisabled: true } : {}),
    connected,
    viewStatus,
    primaryAction,
    statusText,
    configState,
    hookState,
    transportState,
    toolSyncState,
    processProbeState: processState,
    ...(processProbe?.errorCode !== undefined ? { processProbeError: processProbe.errorCode } : {}),
    diagnostic,
    ...(configuredEndpoint !== undefined ? { configuredEndpoint } : {}),
    ...(configuredTransport !== undefined ? { configuredTransport } : {}),
    ...(configuredStdio !== undefined ? { configuredStdio } : {}),
    ...(configuredHookCommand !== undefined ? { configuredHookCommand } : {}),
    ...(loadedToolCount !== undefined ? { loadedToolCount } : {}),
    ...(reloadPolicy?.activatingHint !== undefined ? { activatingHint: reloadPolicy.activatingHint } : {}),
    ...(reloadPolicy?.readyHint !== undefined ? { readyHint: reloadPolicy.readyHint } : {}),
    ...(reloadPolicy?.terminateMode !== undefined ? { preferredTerminateMode: reloadPolicy.terminateMode } : {}),
    ...(reloadPolicy?.serverReloadMode !== undefined ? { serverReloadMode: reloadPolicy.serverReloadMode } : {}),
    ...(autoSyncedOnStartup ? { autoSyncedOnStartup: true } : {}),
    canRestartClient,
    ...(lockError !== undefined ? { lockError } : {}),
  };
}
