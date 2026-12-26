import { randomUUID } from "node:crypto";
import type http from "node:http";
import { ConfigFileLockError } from "../../core/config-patcher";
import { deriveTopbarConnectionSummary } from "../../shared/client-connection";
import { isPendingMail } from "../../shared/mail-status";
import type {
  ActiveTaskProbe,
  ClientFileLockDetails,
  ClientReconnectResult,
  ContextMail,
  Harness,
} from "../../shared/types";
import {
  probeAllClientProcessSnapshots,
  probeClientProcesses,
  restartClientSafely,
  type ClientProcessDriver,
} from "../services/client-process";
import type { McpSessionControlPort } from "../services/client-connection-service";
import type { CollabTaskService } from "../services/collab-task-service";
import { availableCli, resolveMailWorkspaceCwd, type CliRunOptions } from "../services/context-cli";
import {
  clearClientFailure,
  configureHooks,
  connectClientGlobal,
  declineClientRestartAndCleanup,
  inspectClientConnections,
  type BridgeLaunch,
  type StartupAutoSyncResult,
} from "../services/hook-config";
import { readJsonBody, sendJson } from "../http-utils";
import { liveUpdate } from "../live";
import { harness, mailTarget, mailText, type ContextMailbox } from "../services/context-mailbox";
import { buildTargetActivityProbe, enrichMailboxItems } from "../services/mailbox-view";
import { summaryActivity } from "../providers/activity";
import type { SourcePluginRegistry } from "../providers/registry";
import type { LocalHttpGuardResult } from "../security";

export interface CollabRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  server: http.Server;
  method: string;
  pathname: string;
  url: URL;
  port: number;
  baseUrl: string;
  userHome: string;
  guard: LocalHttpGuardResult;
  registry: SourcePluginRegistry;
  sessionControl: McpSessionControlPort;
  collabService: CollabTaskService;
  mailbox: ContextMailbox;
  launch: BridgeLaunch;
  executeCli: (mail: ContextMail, options?: CliRunOptions) => Promise<void>;
  clientProcessDriver: ClientProcessDriver;
  startupSyncState: StartupAutoSyncResult;
  restartingUntilByClient?: Map<string, number>;
  waitStartupSync: () => Promise<void>;
}

const DEFAULT_CLIENT_RESTART_GRACE_MS = 15_000;

function resolveClientRestartGraceMs(ctx: CollabRouteContext, client: string): number {
  const configured = ctx.registry.pluginHost.manifest(client)?.clientProcess?.reloadPolicy?.startupGraceMs;
  return typeof configured === "number" && configured >= 1000 ? configured : DEFAULT_CLIENT_RESTART_GRACE_MS;
}

async function inspectLiveClients(ctx: CollabRouteContext, options?: { bypassProbeCache?: boolean }) {
  await ctx.waitStartupSync();
  const processSnapshotsByClient = await probeAllClientProcessSnapshots(
    ctx.registry.pluginHost,
    ctx.clientProcessDriver,
    { bypassCache: options?.bypassProbeCache },
  );
  const mcpStatus = ctx.sessionControl.getStatus(ctx.baseUrl);
  const clients = await inspectClientConnections(ctx.userHome, ctx.registry.pluginHost, {
    mcpEnabled: mcpStatus.config.enabled,
    serverInstanceId: ctx.sessionControl.serverInstanceId,
    expectedEndpoint: `${ctx.baseUrl}/mcp`,
    expectedLaunch: ctx.launch,
    evaluateSession: (clientId, evalOpts) => ctx.sessionControl.evaluateClientSession(clientId, evalOpts),
    processSnapshotsByClient,
    autoSyncedClients: ctx.startupSyncState.syncedClients,
    startupLockErrors: ctx.startupSyncState.lockErrors,
    restartingUntilByClient: ctx.restartingUntilByClient,
  });
  if (ctx.restartingUntilByClient) {
    const now = Date.now();
    for (const [id, until] of ctx.restartingUntilByClient.entries()) {
      if (clients[id]?.viewStatus === "ready" || until <= now) {
        ctx.restartingUntilByClient.delete(id);
      }
    }
  }
  return clients;
}

async function buildLockErrorPayload(
  ctx: CollabRouteContext,
  client: Harness,
  err: ConfigFileLockError,
): Promise<ClientFileLockDetails> {
  const probe = await probeClientProcesses(
    ctx.registry.pluginHost,
    client,
    ctx.clientProcessDriver,
  );
  return {
    code: "CLIENT_FILE_LOCKED",
    harness: client,
    lockedFile: err.filePath,
    runningProcesses: probe.processes,
    canRestartClient: probe.canRestartClient,
    message: err.message,
  };
}

async function handleGet(ctx: CollabRouteContext): Promise<boolean> {
  const { pathname, server, port, baseUrl, registry, sessionControl, collabService, mailbox, url, res } = ctx;
  if (pathname === "/api/clients/status") {
    const address = server.address();
    const mcpStatus = sessionControl.getStatus(baseUrl);
    const cfg = mcpStatus.config;
    const bypassProbeCache = url.searchParams.get("recheck") === "1";
    const clients = await inspectLiveClients(ctx, { bypassProbeCache });
    const topbar = deriveTopbarConnectionSummary({
      mcpEnabled: cfg.enabled,
      effectiveSourceCount: mcpStatus.effectiveSources.length,
      clients,
      resolveDisplayName: (h) =>
        registry.pluginHost.manifest(h)?.clientProcess?.displayName ||
        registry.pluginHost.manifest(h)?.name ||
        h,
    });
    sendJson(res, 200, {
      clients,
      activePort: address && typeof address === "object" ? address.port : port,
      preferredPort: cfg.preferredPort,
      serverInstanceId: sessionControl.serverInstanceId,
      topbar,
    });
    return true;
  }
  if (pathname === "/api/system/active-tasks") {
    const runningConversations: ActiveTaskProbe["runningConversations"] = [];
    const unknownSourcesSet = new Set<Harness>();
    let incomplete = false;
    const nowMs = Date.now();
    for (const sourceId of registry.collaborationIds()) {
      if (!registry.pluginHost.hasPermission(sourceId, "live_status")) continue;
      const inst = registry.getEnabledInstance(sourceId);
      if (!inst) continue;
      let list;
      try {
        list = await inst.listConversations({ live: true });
      } catch {
        incomplete = true;
        unknownSourcesSet.add(sourceId);
        continue;
      }
      const candidates = list.items
        .filter((item) => {
          const updated = Date.parse(item.endedAt || item.updatedAt);
          return Number.isFinite(updated) && nowMs - updated <= 10 * 60_000;
        })
        .sort((a, b) => (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt))
        .slice(0, 5);
      for (const item of candidates) {
        try {
          const activity = await summaryActivity(inst, item);
          if (!activity) {
            incomplete = true;
            unknownSourcesSet.add(sourceId);
            continue;
          }
          const state = activity.activityState;
          if (state === "writing" || state === "waiting_tool") {
            runningConversations.push({
              source: sourceId,
              id: item.id,
              title: item.title,
              activityState: state,
            });
          }
        } catch {
          incomplete = true;
          unknownSourcesSet.add(sourceId);
        }
      }
    }
    const queueItems = await mailbox.list();
    const pendingQueueCount = queueItems.filter((m) => isPendingMail(m)).length;
    const unknownSources = Array.from(unknownSourcesSet);
    const probe: ActiveTaskProbe = {
      busy: runningConversations.length > 0 || pendingQueueCount > 0 || incomplete,
      runningConversations,
      pendingQueueCount,
      ...(incomplete ? { incomplete: true, unknownSources } : {}),
    };
    sendJson(res, 200, probe);
    return true;
  }
  if (pathname === "/api/live/update") {
    const source = harness(url.searchParams.get("source"), registry.pluginHost);
    if (!registry.pluginHost.hasPermission(source, "live_status")) {
      sendJson(res, 403, { error: "未授权读取实时状态" });
      return true;
    }
    const id = url.searchParams.get("id");
    const detail = id && await registry.getEnabledInstance(source)?.getConversation(id, { live: true });
    if (!detail) sendJson(res, 404, { error: "当前会话不可用" });
    else {
      sendJson(res, 200, {
        ...liveUpdate(detail, url.searchParams.get("cursor") ?? ""),
        standbyWaiting: mailbox.isTargetStandby({
          targetSource: source,
          targetConversationId: detail.id,
          targetCwd: detail.cwd,
        }),
      });
    }
    return true;
  }
  if (pathname === "/api/mailbox") {
    const rawItems = await mailbox.list();
    const cli = availableCli(registry.pluginHost);
    const allowAutoWake = sessionControl.getStatus(baseUrl).config.allowAutoWake;
    const items = await enrichMailboxItems(rawItems, {
      registry,
      cli,
      allowAutoWake,
      isTaskRunning: (mailId) => collabService.isTaskRunning(mailId),
    });
    sendJson(res, 200, {
      items,
      cli,
      standbySessions: mailbox.listStandbySessions(),
    });
    return true;
  }
  return false;
}

export async function handleCollabRoutes(ctx: CollabRouteContext): Promise<boolean> {
  const { req, res, method, pathname, baseUrl, userHome, guard, registry, mailbox, launch, executeCli } = ctx;
  if (!/^\/api\/(?:mailbox|hooks|live|clients|system)(?:\/|$)/.test(pathname)) {
    return false;
  }

  const bridge = pathname === "/api/hooks/claim";
  // Vite 保留原 Host。管理接口不沿用 MCP 给开发端口的跨端口例外。
  if (
    !req.headers.host ||
    (guard.allowedOrigin && guard.allowedOrigin !== new URL(baseUrl).origin) ||
    (bridge && (req.headers.origin || req.headers["x-archive-hook-bridge"] !== "1")) ||
    (!bridge && method !== "GET" && !guard.allowedOrigin && !guard.desktopAuthenticated)
  ) {
    sendJson(res, 403, { error: "仅允许档案馆同源操作或本机 Hook 桥接请求" });
    return true;
  }

  try {
    if (method === "GET" && (await handleGet(ctx))) {
      return true;
    }
    if (method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) {
      sendJson(res, 400, { error: "需要 JSON POST 请求" });
      return true;
    }
    const body = await readJsonBody(req);
    if (bridge) {
      const event = body.event;
      const target = harness(body.targetSource, registry.pluginHost);
      const hookBridge = registry.capabilities(target).hookBridge;
      const promptEvent = hookBridge?.promptEvent;
      if (!hookBridge || !promptEvent || (event !== "stop" && event !== promptEvent)) {
        throw new Error("不支持的事件类型");
      }
      const deadline = typeof body.deadline === "number" ? body.deadline : Date.now() + 2200;
      const item = await mailbox.claim(
        body,
        event === "stop" ? "stop" : promptEvent,
        () => !res.destroyed && Date.now() < deadline,
      );
      sendJson(res, 200, item ? { text: mailText(item) } : {});
    } else if (pathname === "/api/clients/connect") {
      const client = harness(body.harness, registry.pluginHost);
      const action = body.action;
      if (action !== "install" && action !== "uninstall") throw new Error("请选择连接或断开");
      const endpoint = `${baseUrl}/mcp`;
      try {
        if (action === "uninstall") {
          ctx.sessionControl.revokeClient(client);
          ctx.restartingUntilByClient?.delete(client);
        } else {
          ctx.sessionControl.unrevokeClient(client);
        }
        const result = await connectClientGlobal(
          client,
          launch,
          endpoint,
          action,
          userHome,
          registry.pluginHost,
          ctx.sessionControl.getActiveClientHarnesses(),
          undefined,
          action === "install" ? { clearDisabled: true } : undefined,
        );
        ctx.startupSyncState.lockErrors.delete(client);
        sendJson(res, 200, {
          clients: await inspectLiveClients(ctx, { bypassProbeCache: true }),
          backups: result.backups,
        });
      } catch (err) {
        if (err instanceof ConfigFileLockError) {
          const lockError = await buildLockErrorPayload(ctx, client, err);
          sendJson(res, 409, {
            error: lockError.message,
            code: lockError.code,
            lockError,
          });
          return true;
        }
        throw err;
      }
    } else if (pathname === "/api/clients/reconnect") {
      const client = harness(body.harness, registry.pluginHost);
      const manifest = registry.pluginHost.manifest(client);
      const label = manifest?.clientProcess?.displayName || manifest?.name || client;
      const endpoint = `${baseUrl}/mcp`;
      ctx.sessionControl.unrevokeClient(client);
      try {
        const snapshot = await inspectLiveClients(ctx, { bypassProbeCache: true });
        const current = snapshot[client];
        if (current?.viewStatus === "ready") {
          const out: ClientReconnectResult = {
            ok: true,
            harness: client,
            stage: "already_ready",
            message: `${label} 已完成连接并同步工具。`,
            clients: snapshot,
          };
          sendJson(res, 200, out);
          return true;
        }
        if (current?.transportState === "connected") {
          const notified = ctx.sessionControl.notifyClientToolsChanged(client);
          if (notified > 0) {
            const nextClients = await inspectLiveClients(ctx);
            const out: ClientReconnectResult = {
              ok: true,
              harness: client,
              stage: "session_notified",
              message: `已通知 ${label} 刷新工具列表，正在等待确认…`,
              clients: nextClients,
            };
            sendJson(res, 200, out);
            return true;
          }
        }
        await connectClientGlobal(
          client,
          launch,
          endpoint,
          "install",
          userHome,
          registry.pluginHost,
          undefined,
          undefined,
          { reloadNonce: randomUUID(), clearDisabled: true },
        );
        ctx.startupSyncState.lockErrors.delete(client);
        clearClientFailure(launch.dataDir, client);
        const graceMs = Math.min(15_000, resolveClientRestartGraceMs(ctx, client));
        ctx.restartingUntilByClient?.set(client, Date.now() + graceMs);
        const nextClients = await inspectLiveClients(ctx);
        const reloadMode = manifest?.clientProcess?.reloadPolicy?.serverReloadMode;
        const out: ClientReconnectResult = {
          ok: true,
          harness: client,
          stage: reloadMode === "config_change" ? "config_reloaded" : "manual_required",
          message:
            reloadMode === "config_change"
              ? `已向 ${label} 发送免重启重载信号，正在等待建立连接…`
              : `已刷新 ${label} 接入配置；若未自动连上，可在 ${label} 内重载 MCP 服务或重启软件。`,
          clients: nextClients,
        };
        sendJson(res, 200, out);
      } catch (err) {
        if (err instanceof ConfigFileLockError) {
          const lockError = await buildLockErrorPayload(ctx, client, err);
          sendJson(res, 409, {
            error: lockError.message,
            code: lockError.code,
            lockError,
          });
          return true;
        }
        throw err;
      }
    } else if (pathname === "/api/clients/restart") {
      const client = harness(body.harness, registry.pluginHost);
      if (body.confirmed !== true) {
        sendJson(res, 400, { error: "退出并重启目标软件必须先获得用户明确授权确认" });
        return true;
      }
      const immediateForce =
        typeof body.immediateForce === "boolean" ? body.immediateForce : undefined;
      const forceAfterTimeout = body.forceAfterTimeout === true;
      const resyncAction: "install" | "uninstall" | "none" =
        body.resyncAction === "uninstall"
          ? "uninstall"
          : body.resyncConfig === false || body.resyncAction === "none"
            ? "none"
            : "install";
      const relaunch = body.relaunch !== false;
      const endpoint = `${baseUrl}/mcp`;
      try {
        const result = await restartClientSafely({
          host: registry.pluginHost,
          harness: client,
          driver: ctx.clientProcessDriver,
          confirmed: true,
          immediateForce,
          forceAfterTimeout,
          resyncConfig: resyncAction !== "none",
          relaunch,
          onTerminated: () => {
            if (resyncAction === "uninstall") {
              ctx.sessionControl.revokeClient(client);
            } else {
              ctx.sessionControl.evictClientSessions(client);
            }
          },
          resyncFn: async () => {
            if (resyncAction === "uninstall") {
              ctx.sessionControl.revokeClient(client);
              const syncOut = await connectClientGlobal(
                client,
                launch,
                endpoint,
                "uninstall",
                userHome,
                registry.pluginHost,
                ctx.sessionControl.getActiveClientHarnesses(),
              );
              ctx.startupSyncState.lockErrors.delete(client);
              clearClientFailure(launch.dataDir, client);
              return { backups: syncOut.backups };
            }
            ctx.sessionControl.unrevokeClient(client);
            const syncOut = await connectClientGlobal(
              client,
              launch,
              endpoint,
              "install",
              userHome,
              registry.pluginHost,
              ctx.sessionControl.getActiveClientHarnesses(),
              undefined,
              { clearDisabled: true },
            );
            ctx.startupSyncState.lockErrors.delete(client);
            clearClientFailure(launch.dataDir, client);
            return { backups: syncOut.backups };
          },
          inspectFn: async (state) => {
            if (relaunch && state?.relaunched && resyncAction !== "uninstall") {
              ctx.restartingUntilByClient?.set(
                client,
                Date.now() + resolveClientRestartGraceMs(ctx, client),
              );
            } else {
              ctx.restartingUntilByClient?.delete(client);
            }
            return inspectLiveClients(ctx, { bypassProbeCache: true });
          },
        });
        if (!result.ok) {
          ctx.restartingUntilByClient?.delete(client);
        } else {
          clearClientFailure(launch.dataDir, client);
        }
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof ConfigFileLockError) {
          const lockError = await buildLockErrorPayload(ctx, client, err);
          sendJson(res, 409, {
            error: lockError.message,
            code: lockError.code,
            lockError,
          });
          return true;
        }
        throw err;
      }
    } else if (pathname === "/api/clients/decline-restart") {
      const client = harness(body.harness, registry.pluginHost);
      const endpoint = `${baseUrl}/mcp`;
      const manifest = registry.pluginHost.manifest(client);
      const label = manifest?.clientProcess?.displayName || manifest?.name || client;
      try {
        ctx.sessionControl.revokeClient(client);
        const result = await declineClientRestartAndCleanup(
          client,
          launch,
          endpoint,
          userHome,
          registry.pluginHost,
          ctx.sessionControl.getActiveClientHarnesses(),
        );
        ctx.startupSyncState.lockErrors.delete(client);
        ctx.startupSyncState.syncedClients.delete(client);
        ctx.restartingUntilByClient?.delete(client);
        sendJson(res, 200, {
          ok: true,
          harness: client,
          cleaned: true,
          message: `已断开并清除 ${label} 的全部 MCP 连接配置。`,
          clients: await inspectLiveClients(ctx, { bypassProbeCache: true }),
          backups: result.backups,
        });
      } catch (err) {
        if (err instanceof ConfigFileLockError) {
          const lockError = await buildLockErrorPayload(ctx, client, err);
          sendJson(res, 409, {
            error: lockError.message,
            code: lockError.code,
            lockError,
          });
          return true;
        }
        throw err;
      }
    } else if (pathname === "/api/mailbox/enqueue") {
      const enqueuePayload = await registry.withChannel(body);
      sendJson(res, 200, await mailbox.enqueue(enqueuePayload, "web"));
    } else if (pathname === "/api/mailbox/pair") {
      const standbyRaw =
        body.standby && typeof body.standby === "object"
          ? (body.standby as Record<string, unknown>)
          : null;
      const pairingRaw =
        body.pairing && typeof body.pairing === "object"
          ? (body.pairing as Record<string, unknown>)
          : null;
      if (!standbyRaw || !pairingRaw) {
        throw new Error("需要同时提供待命方与主控方的结对配置");
      }
      sendJson(
        res,
        200,
        await mailbox.enqueuePair(
          await registry.withChannel(standbyRaw),
          await registry.withChannel(pairingRaw),
        ),
      );
    } else if (pathname === "/api/mailbox/cancel") {
      sendJson(
        res,
        200,
        await mailbox.cancel(String(body.id), (mailId) => ctx.collabService.abortRunningTask(mailId)),
      );
    } else if (pathname === "/api/mailbox/resolve-review") {
      const action = body.action;
      if (action !== "done" && action !== "cancel") {
        throw new Error("请选择标记已处理或放弃任务");
      }
      sendJson(res, 200, await mailbox.resolveReview(String(body.id), action));
    } else if (pathname === "/api/mailbox/stop-standby") {
      const stopResult = await mailbox.stopStandby(
        body,
        typeof body.chainId === "string" ? body.chainId : undefined,
      );
      sendJson(res, 200, {
        ok: true,
        ...stopResult,
        standbySessions: mailbox.listStandbySessions(),
      });
    } else if (pathname === "/api/mailbox/create-conversation") {
      sendJson(res, 201, await ctx.collabService.createConversation(body, "web"));
    } else if (pathname === "/api/mailbox/enqueue-and-run") {
      if (body.confirmed !== true) throw new Error("请先确认会话未被占用");
      const parsedTarget = mailTarget(body, false, registry.pluginHost);
      const enqueuePayload = await registry.withChannel(body, true);
      // 若目标会话正处于自动待命接收，直接转交待命端认领，避免后台拉起 CLI 与原会话抢锁
      if (mailbox.isTargetStandby(parsedTarget)) {
        const queuedForStandby = await mailbox.enqueue(
          { ...enqueuePayload, deliveryMode: "wake_on_stop" },
          "web",
        );
        sendJson(res, 200, { item: queuedForStandby, handedToStandby: true });
      } else {
        const started = await mailbox.enqueueAndStartRun(enqueuePayload, "web", async (mail) => {
          const [cwd, extraEnv] = await Promise.all([
            resolveMailWorkspaceCwd(registry, mail),
            registry.resolveConversationResumeEnv(mail.targetSource, mail.targetConversationId),
          ]);
          await executeCli(mail, {
            cwd,
            extraEnv,
            host: registry.pluginHost,
            probeActivityTimestamp: buildTargetActivityProbe(registry, mail),
          });
        });
        sendJson(res, 202, { item: started, handedToStandby: false });
      }
    } else if (pathname === "/api/mailbox/merge-and-run") {
      if (body.confirmed !== true) throw new Error("请先确认对话未被占用");
      const rawIds = Array.isArray(body.ids)
        ? body.ids.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
        : [];
      if (rawIds.length < 2) throw new Error("合并发送至少需要 2 条待发任务");
      const all = await mailbox.list();
      const firstItem = all.find((m) => m.id === rawIds[0]);
      if (firstItem) await registry.withChannel(firstItem, true);
      const cliRunner = async (mail: ContextMail) => {
        const [cwd, extraEnv] = await Promise.all([
          resolveMailWorkspaceCwd(registry, mail),
          registry.resolveConversationResumeEnv(mail.targetSource, mail.targetConversationId),
        ]);
        await executeCli(mail, {
          cwd,
          extraEnv,
          host: registry.pluginHost,
          probeActivityTimestamp: buildTargetActivityProbe(registry, mail),
        });
      };
      sendJson(res, 202, await mailbox.mergeAndStartRun(rawIds, cliRunner));
    } else if (pathname === "/api/mailbox/resume") {
      if (body.confirmed !== true) throw new Error("请先确认会话未被占用");
      const mailId = String(body.id);
      const targetItem = (await mailbox.list()).find((m) => m.id === mailId);
      if (targetItem) await registry.withChannel(targetItem, true);
      const cliRunner = async (mail: ContextMail) => {
        const [cwd, extraEnv] = await Promise.all([
          resolveMailWorkspaceCwd(registry, mail),
          registry.resolveConversationResumeEnv(mail.targetSource, mail.targetConversationId),
        ]);
        await executeCli(mail, {
          cwd,
          extraEnv,
          host: registry.pluginHost,
          probeActivityTimestamp: buildTargetActivityProbe(registry, mail),
        });
      };
      const runOpts = { allowReviewRetry: body.retryReview === true };
      if (body.wait === true) {
        sendJson(res, 200, await mailbox.resume(mailId, cliRunner, runOpts));
      } else {
        sendJson(res, 202, await mailbox.startResume(mailId, cliRunner, runOpts));
      }
    } else if (["/api/hooks/preview", "/api/hooks/install", "/api/hooks/uninstall"].includes(pathname)) {
      const preview = pathname === "/api/hooks/preview";
      const action = preview ? body.action : pathname.split("/").at(-1);
      if (action !== "install" && action !== "uninstall") throw new Error("请选择安装或卸载");
      sendJson(res, 200, await configureHooks(body, launch, action, !preview, userHome, registry.pluginHost));
    } else {
      sendJson(res, 404, { error: "接口不存在" });
    }
  } catch (err) {
    sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
  }
  return true;
}
