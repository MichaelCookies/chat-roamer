import fs from "node:fs";
import path from "node:path";
import type http from "node:http";
import { isPendingMail } from "../../shared/mail-status";
import { SCRATCH_WORKSPACE_DIRNAME } from "../../shared/scratch-workspace";
import type { ActiveTaskProbe, ContextMail, Harness } from "../../shared/types";
import { availableCli, resolveMailWorkspaceCwd, type CliRunOptions } from "../context-cli";
import {
  configureHooks,
  connectClientGlobal,
  inspectClientConnections,
  type BridgeLaunch,
} from "../hook-config";
import { readJsonBody, sendJson } from "../http-utils";
import { liveUpdate } from "../live";
import { harness, mailTarget, mailText, normalizeCwd, type ContextMailbox } from "../mailbox";
import type { McpGateway } from "../mcp-gateway";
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
  mcpGateway: McpGateway;
  mailbox: ContextMailbox;
  launch: BridgeLaunch;
  executeCli: (mail: ContextMail, options?: CliRunOptions) => Promise<void>;
  executeCreateCli: (mail: ContextMail, options?: CliRunOptions) => Promise<void>;
  hasCustomCreateRunner?: boolean;
}

async function handleGet(ctx: CollabRouteContext): Promise<boolean> {
  const { pathname, server, port, baseUrl, userHome, registry, mcpGateway, mailbox, launch, url, res } = ctx;
  if (pathname === "/api/clients/status") {
    const address = server.address();
    const cfg = mcpGateway.getStatus(baseUrl).config;
    sendJson(res, 200, {
      clients: await inspectClientConnections(userHome, registry.pluginHost, {
        expectedEndpoint: `${baseUrl}/mcp`,
        expectedLaunch: launch,
        activeClientIds: mcpGateway.getActiveClientHarnesses(),
      }),
      activePort: address && typeof address === "object" ? address.port : port,
      preferredPort: cfg.preferredPort,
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
    sendJson(res, 200, {
      items: await mailbox.list(),
      cli: availableCli(registry.pluginHost),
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
      const protocol = registry.capabilities(target).hookProtocol;
      const promptEvent = protocol === "antigravity_hooks" ? "pre_invocation" : "user_prompt_submit";
      if (!protocol || (event !== "stop" && event !== promptEvent)) {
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
      sendJson(
        res,
        200,
        await connectClientGlobal(
          client,
          launch,
          endpoint,
          action,
          userHome,
          registry.pluginHost,
          ctx.mcpGateway.getActiveClientHarnesses(),
        ),
      );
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
      sendJson(res, 200, await mailbox.cancel(String(body.id)));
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
      const targetSource = harness(body.targetSource, registry.pluginHost);
      const caps = registry.capabilities(targetSource);
      if (!caps.supportsCreateConversation) {
        throw new Error("当前选择的助手暂不支持直接新建对话");
      }
      if (!ctx.hasCustomCreateRunner && !availableCli(registry.pluginHost)[targetSource]) {
        throw new Error("本地未检测到可用的命令行助手，请先确认已安装对应客户端");
      }
      const isScratch = body.workspaceMode === "scratch";
      let resolvedCwd: string;
      if (isScratch) {
        if (!caps.supportsScratchWorkspace) {
          throw new Error("当前助手暂不支持无工程临时聊天模式，请选择工程目录");
        }
        resolvedCwd = path.join(registry.dataDir, SCRATCH_WORKSPACE_DIRNAME, targetSource);
        fs.mkdirSync(resolvedCwd, { recursive: true });
      } else {
        const rawCwd = typeof body.targetCwd === "string" ? body.targetCwd.trim() : "";
        if (!rawCwd) throw new Error("请先选择工作目录");
        normalizeCwd(rawCwd);
        resolvedCwd = path.resolve(rawCwd);
        try {
          if (!fs.statSync(resolvedCwd).isDirectory()) {
            throw new Error("所选路径不是有效文件夹");
          }
        } catch {
          throw new Error("目标工作目录不存在，请重新选择");
        }
      }
      const targetStorageProfileId =
        typeof body.targetStorageProfileId === "string" && body.targetStorageProfileId.trim()
          ? body.targetStorageProfileId.trim()
          : undefined;
      const createProfileEnv = registry.resolveStorageProfileEnv(
        targetSource,
        targetStorageProfileId,
      );
      const result = await mailbox.enqueueAndStartCreate(
        {
          ...body,
          targetSource,
          targetCwd: resolvedCwd,
          targetClientChannel: "cli",
        },
        "web",
        async (mail, onConversationId) => {
          await ctx.executeCreateCli(mail, {
            cwd: resolvedCwd,
            ...(createProfileEnv ? { extraEnv: createProfileEnv } : {}),
            host: registry.pluginHost,
            onConversationId,
          });
        },
      );
      sendJson(res, 201, result);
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
          await executeCli(mail, { cwd, extraEnv, host: registry.pluginHost });
        });
        sendJson(res, 202, { item: started, handedToStandby: false });
      }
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
        await executeCli(mail, { cwd, extraEnv, host: registry.pluginHost });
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
