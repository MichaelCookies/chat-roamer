import { PluginInstaller, type GithubOptions } from "../core/plugin-installer";
import { scopedFiles } from "../core/plugin-toolbox";
import { summaryActivity } from "./providers/activity";
import { configureHooks, connectClientGlobal, inspectClientConnections, syncConnectedMcpEndpoint, writeWindowsHookWrapper } from "./hook-config";
import { availableCli, CliSupervisor, resolveMailWorkspaceCwd, type CliRunOptions } from "./context-cli";
import { isPendingMail } from "../shared/mail-status";
import { liveUpdate, messageCursor } from "./live";
import { ContextMailbox, harness, mailTarget, mailText } from "./mailbox";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { ActiveTaskProbe, ConversationDetail, Harness, SearchHit } from "../shared/types";
import { loadLocalEnv, resolveAppDataDir, resolveClientDistDir } from "./env";
import { readPreferredPort, type McpConfigStore } from "./mcp-config";
import { McpGateway } from "./mcp-gateway";
import { BUILTIN_SOURCE_PLUGINS } from "./providers/builtin";
import { SourcePluginRegistry } from "./providers/registry";
import { removeRuntimeInfo, writeRuntimeInfo } from "./runtime-discovery";
import { buildLoopbackCorsHeaders, guardLocalHttpRequest } from "./security";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
};

function isSameHostOrigin(
  req: http.IncomingMessage,
  allowedOrigin?: string,
): boolean {
  const host = req.headers.host?.trim().toLowerCase();
  if (!host || !allowedOrigin) return false;
  try {
    const parsed = new URL(allowedOrigin);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.host.toLowerCase() === host
    );
  } catch {
    return false;
  }
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  if (res.headersSent || res.writableEnded || res.destroyed) return;
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(
  req: http.IncomingMessage,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        req.destroy();
        reject(new Error("请求体过大"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString("utf-8"));
        resolve(
          parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : {},
        );
      } catch {
        reject(new Error("JSON 请求体格式无效"));
      }
    });
    req.on("error", reject);
  });
}

async function tryServeStatic(
  clientDistDir: string,
  reqPath: string,
  res: http.ServerResponse,
): Promise<boolean> {
  if (!fs.existsSync(clientDistDir)) return false;

  let cleanRel: string;
  try { cleanRel = decodeURIComponent(reqPath).replace(/^\/+/, ""); }
  catch { return false; }
  if (cleanRel.includes("\0")) return false;
  const inside = (root: string, file: string) => {
    const rel = path.relative(root, file);
    return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
  };
  const candidate = path.resolve(
    clientDistDir,
    cleanRel === "" ? "index.html" : cleanRel,
  );
  if (!inside(clientDistDir, candidate)) {
    return false;
  }

  let target = candidate;
  try {
    const stat = await fs.promises.stat(target);
    if (stat.isDirectory()) {
      target = path.join(target, "index.html");
    }
  } catch {
    target = path.join(clientDistDir, "index.html");
  }

  try {
    const [realRoot, realFile] = await Promise.all([fs.promises.realpath(clientDistDir), fs.promises.realpath(target)]);
    if (!inside(realRoot, realFile)) return false;
    const ext = path.extname(target).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const cacheControl = reqPath.startsWith("/assets/")
      ? "public, max-age=31536000, immutable"
      : ext === ".html"
        ? "no-cache, no-store, must-revalidate"
        : "public, max-age=3600";
    const data = await fs.promises.readFile(realFile);
    res.writeHead(200, {
      "Content-Type": mime,
      "Cache-Control": cacheControl,
      "X-Frame-Options": "DENY",
    });
    res.end(data);
    return true;
  } catch {
    return false;
  }
}

export interface ArchiveHttpServerOptions {
  registry?: SourcePluginRegistry;
  githubOptions?: GithubOptions;
  mailbox?: ContextMailbox;
  mcpConfigStore?: McpConfigStore;
  mcpGateway?: McpGateway;
  serveStatic?: boolean;
  clientDistDir?: string;
  stdioEntryPath?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  bindAddress?: string;
  port?: number;
  dataDir?: string;
  userHome?: string;
  cliRunner?: (
    mail: import("../shared/types").ContextMail,
    options: CliRunOptions,
  ) => Promise<void>;
}

function resolveBridgeLaunch(options: ArchiveHttpServerOptions) {
  return {
    executable: options.stdioCommand || process.execPath,
    entry: path.resolve(path.dirname(options.stdioEntryPath || "dist/server/mcp.mjs"), "hook-bridge.mjs"),
    electron: Boolean(process.versions.electron || options.stdioEnv?.ELECTRON_RUN_AS_NODE === "1"),
    dataDir: options.dataDir ?? resolveAppDataDir(),
  };
}

/**
 * 构建插件驱动的只读档案馆 HTTP 服务实例，预留供独立桌面入口直接调用。
 */
export function createArchiveHttpServerWithContext(
  options: ArchiveHttpServerOptions = {},
): {
  server: http.Server;
  registry: SourcePluginRegistry;
  mcpGateway: McpGateway;
} {
  loadLocalEnv();
  const serveStatic = options.serveStatic ?? process.env.SERVE_STATIC !== "0";
  const bindAddress = options.bindAddress ?? "127.0.0.1";
  const port =
    options.port ??
    Number(
      process.env.PORT ||
        (serveStatic
          ? process.env.WEB_DEV_PORT || readPreferredPort()
          : process.env.API_PORT || 18181),
    );
  const userHome = options.userHome ?? os.homedir();
  const clientDistDir = options.clientDistDir ?? resolveClientDistDir();
  const ownsRegistry = !options.registry;
  const registry =
    options.registry ?? new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir: options.dataDir });
  const cliRunner = options.cliRunner;
  const mcpGateway =
    options.mcpGateway ??
    new McpGateway({
      registry,
      cli: cliRunner ? new CliSupervisor((mail, opts) => cliRunner(mail, opts ?? {})) : undefined,
      configStore: options.mcpConfigStore,
      mailbox: options.mailbox ?? new ContextMailbox(options.dataDir, registry.pluginHost),
      stdioEntryPath:
        options.stdioEntryPath ?? path.resolve(process.cwd(), "dist/server/mcp.mjs"),
      stdioCommand: options.stdioCommand,
      stdioArgs: options.stdioArgs,
      stdioEnv: options.stdioEnv,
    });

  const installer = new PluginInstaller(registry.pluginHost, options.githubOptions);
  const unsubscribe = registry.pluginHost.onChange(() => mcpGateway.notifyToolsChanged());
  const mailbox = mcpGateway.mailbox;
  const executeCli = mcpGateway.cli.run.bind(mcpGateway.cli);
  const launch = resolveBridgeLaunch(options);
  const server = http.createServer(async (req, res) => {
    const guard = guardLocalHttpRequest(req);
    if (!guard.ok) {
      sendJson(res, guard.statusCode ?? 403, {
        error: guard.error || "Forbidden",
      });
      return;
    }

    const method = req.method || "GET";
    let url: URL;
    try { url = new URL(req.url || "/", `http://${bindAddress}:${port}`); }
    catch { sendJson(res, 400, { error: "请求地址无效" }); return; }
    const pathname = url.pathname;
    const reqHost = req.headers.host || `${bindAddress}:${port}`;
    const baseUrl = `http://${reqHost}`;

    try {
      if (await mcpGateway.handleHttpRequest(req, res, pathname, url)) {
        return;
      }

      if (/^\/api\/(?:mailbox|hooks|live|clients|system)(?:\/|$)/.test(pathname)) {
        const bridge = pathname === "/api/hooks/claim";
        // Vite 保留原 Host。管理接口不沿用 MCP 给开发端口的跨端口例外。
        if (!req.headers.host || (guard.allowedOrigin && guard.allowedOrigin !== new URL(baseUrl).origin) ||
            (bridge && (req.headers.origin || req.headers["x-archive-hook-bridge"] !== "1")) ||
            (!bridge && method !== "GET" && !guard.allowedOrigin)) {
          sendJson(res, 403, { error: "仅允许档案馆同源操作或本机 Hook 桥接请求" });
          return;
        }
        try {
          if (method === "GET" && pathname === "/api/clients/status") {
            const address = server.address();
            const cfg = mcpGateway.getStatus(baseUrl).config;
            sendJson(res, 200, {
              clients: await inspectClientConnections(userHome, registry.pluginHost),
              activePort: address && typeof address === "object" ? address.port : port,
              preferredPort: cfg.preferredPort,
            });
            return;
          }
          if (method === "GET" && pathname === "/api/system/active-tasks") {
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
            return;
          }
          if (method === "GET" && pathname === "/api/live/update") {
            const source = harness(url.searchParams.get("source"), registry.pluginHost);
            if (!registry.pluginHost.hasPermission(source, "live_status")) {
              sendJson(res, 403, { error: "未授权读取实时状态" });
              return;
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
            return;
          }
          if (method === "GET" && pathname === "/api/mailbox") {
            sendJson(res, 200, {
              items: await mailbox.list(),
              cli: availableCli(registry.pluginHost),
              standbySessions: mailbox.listStandbySessions(),
            });
            return;
          }
          if (method !== "POST" || !req.headers["content-type"]?.startsWith("application/json")) {
            sendJson(res, 400, { error: "需要 JSON POST 请求" });
            return;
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
            const item = await mailbox.claim(body, event === "stop" ? "stop" : promptEvent, () => !res.destroyed && Date.now() < deadline);
            sendJson(res, 200, item ? { text: mailText(item) } : {});
          } else if (pathname === "/api/clients/connect") {
            const client = harness(body.harness, registry.pluginHost);
            const action = body.action;
            if (action !== "install" && action !== "uninstall") throw new Error("请选择连接或断开");
            const endpoint = `${baseUrl}/mcp`;
            const result = await connectClientGlobal(client, launch, endpoint, action, userHome, registry.pluginHost);
            sendJson(res, 200, result);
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
            const result = await mailbox.enqueuePair(
              await registry.withChannel(standbyRaw),
              await registry.withChannel(pairingRaw),
            );
            sendJson(res, 200, result);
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
              sendJson(res, 200, {
                item: queuedForStandby,
                handedToStandby: true,
              });
            } else {
              const started = await mailbox.enqueueAndStartRun(
                enqueuePayload,
                "web",
                async (mail) => {
                  const cwd = await resolveMailWorkspaceCwd(registry, mail);
                  await executeCli(mail, { cwd, host: registry.pluginHost });
                },
              );
              sendJson(res, 202, {
                item: started,
                handedToStandby: false,
              });
            }
          } else if (pathname === "/api/mailbox/resume") {
            if (body.confirmed !== true) throw new Error("请先确认会话未被占用");
            const mailId = String(body.id);
            const targetItem = (await mailbox.list()).find((m) => m.id === mailId);
            if (targetItem) await registry.withChannel(targetItem, true);
            const cliRunner = async (mail: import("../shared/types").ContextMail) => {
              const cwd = await resolveMailWorkspaceCwd(registry, mail);
              await executeCli(mail, { cwd, host: registry.pluginHost });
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
          } else sendJson(res, 404, { error: "接口不存在" });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
        }
        return;
      }

      if (method === "GET" && pathname === "/healthz") {
        const plugins = registry.listPlugins();
        sendJson(res, 200, {
          ok: true,
          sources: plugins.map((p) => ({
            id: p.id,
            enabled: p.enabled,
            dirExists: p.dirExists,
          })),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/mcp/capabilities") {
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          ...buildLoopbackCorsHeaders(guard.allowedOrigin),
        });
        res.end(JSON.stringify(mcpGateway.getCapabilities(baseUrl)));
        return;
      }

      if (method === "GET" && pathname === "/api/mcp/status") {
        sendJson(res, 200, mcpGateway.getStatus(baseUrl));
        return;
      }

      if (method === "PATCH" && pathname === "/api/mcp/config") {
        if (guard.allowedOrigin && guard.allowedOrigin !== new URL(baseUrl).origin) {
          sendJson(res, 403, { error: "MCP 授权配置仅支持同源修改" });
          return;
        }
        const body = await readJsonBody(req);
        try {
          const next = await mcpGateway.updateConfig(
            {
              allowInjection: typeof body.allowInjection === "boolean" ? body.allowInjection : undefined,
              allowAutoWake: typeof body.allowAutoWake === "boolean" ? body.allowAutoWake : undefined,
              enabled:
                typeof body.enabled === "boolean" ? body.enabled : undefined,
              exposedSources: Array.isArray(body.exposedSources)
                ? body.exposedSources.filter(
                    (s): s is string => typeof s === "string",
                  )
                : undefined,
              enabledTools: Array.isArray(body.enabledTools)
                ? (body.enabledTools.filter(
                    (t): t is string => typeof t === "string",
                  ) as NonNullable<
                    import("../shared/types").McpConfigPatch["enabledTools"]
                  >)
                : undefined,
              privacy:
                body.privacy && typeof body.privacy === "object"
                  ? (body.privacy as import("../shared/types").McpConfigPatch["privacy"])
                  : undefined,
              defaultSendMode:
                body.defaultSendMode === "auto" ||
                body.defaultSendMode === "now" ||
                body.defaultSendMode === "next"
                  ? body.defaultSendMode
                  : undefined,
              defaultMaxHops:
                typeof body.defaultMaxHops === "number"
                  ? body.defaultMaxHops
                  : undefined,
              preferredPort:
                typeof body.preferredPort === "number"
                  ? body.preferredPort
                  : undefined,
            },
            baseUrl,
          );
          if (typeof body.preferredPort === "number") {
            await syncConnectedMcpEndpoint(
              `http://${bindAddress}:${next.config.preferredPort}/mcp`,
              userHome, registry.pluginHost,
            );
          }
          sendJson(res, 200, next);
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      const pluginHost = registry.pluginHost;
      if (method === "GET" && pathname === "/api/plugins") {
        sendJson(res, 200, registry.listPackages());
        return;
      }
      const install = method === "POST" && pathname.match(/^\/api\/plugins\/install\/(local|github)$/);
      const reload = method === "POST" && pathname.match(/^\/api\/plugins\/([^/]+)\/reload$/);
      const manage = (method === "PATCH" || method === "DELETE") && pathname.match(/^\/api\/plugins\/([^/]+)$/);
      if (install || reload || manage) {
        if (!isSameHostOrigin(req, guard.allowedOrigin)) {
          sendJson(res, 403, { error: "仅允许同源管理插件" });
          return;
        }
        const needsBody = install || method === "PATCH";
        if (needsBody && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          sendJson(res, 415, { error: "需要 JSON 请求" });
          return;
        }
        try {
          const body = needsBody ? await readJsonBody(req) : {};
          const fields = (...allowed: string[]) => {
            const keys = Object.keys(body);
            if (Array.isArray(body) || !keys.length || keys.some(k => !allowed.includes(k))) throw new Error("插件请求参数无效");
          };
          let id: string;
          if (install) {
            if (install[1] === "local") {
              fields("dirPath", "mode");
              if (typeof body.dirPath !== "string" || (body.mode !== undefined && body.mode !== "link" && body.mode !== "copy")) {
                throw new Error("请提供本地插件目录和有效的安装方式");
              }
              id = installer.installLocal(body.dirPath, body.mode);
            } else {
              fields("repoOrUrl");
              if (typeof body.repoOrUrl !== "string") throw new Error("请提供 GitHub 仓库地址");
              id = await installer.installFromGithub(body.repoOrUrl);
            }
          } else if (reload) {
            id = decodeURIComponent(reload[1]);
            pluginHost.reloadPlugin(id);
          } else if (manage) {
            id = decodeURIComponent(manage[1]);
            if (method === "DELETE") installer.removePlugin(id);
            else {
              fields("enabled", "rootDir", "grantedPermissions");
              registry.updatePackage(id, body);
            }
          } else throw new Error("插件请求无效");
          const { plugins } = registry.listPackages();
          const sources = registry.listPlugins();
          sendJson(res, 200, method === "DELETE" ? { removedId: id, plugins, sources } :
            { plugin: plugins.find(p => p.id === id), plugins, sources });
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }
      const icon = pathname.match(/^\/api\/plugins\/([^/]+)\/icon\.svg$/);
      if (method === "GET" && icon) {
        const svg = pluginHost.getIcon(icon[1]);
        if (!svg) { sendJson(res, 404, { error: "未找到插件" }); return; }
        res.writeHead(200, {
          "Content-Type": "image/svg+xml; charset=utf-8",
          "Content-Security-Policy": "default-src 'none'; sandbox",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        });
        res.end(svg);
        return;
      }
      if (method === "GET" && pathname === "/api/exporters") {
        sendJson(res, 200, { exporters: pluginHost.listExporters() });
        return;
      }
      const run = pathname.match(/^\/api\/exporters\/([^/]+)\/run$/);
      if (method === "POST" && run) {
        if (guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
          sendJson(res, 403, { error: "仅允许同源导出" });
          return;
        }
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          sendJson(res, 415, { error: "需要 JSON 请求" });
          return;
        }
        if (!pluginHost.listExporters().some(p => p.id === run[1])) {
          sendJson(res, 404, { error: "导出插件不存在或已停用" });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const options = body.options ?? {};
          if (typeof options !== "object" || Array.isArray(options)) throw new Error("导出选项格式无效");
          // 支持本地临时导入的详情，也可只传来源与 ID，避免长会话在网络上往返。
          let detail = body.detail as ConversationDetail | undefined;
          if (!detail) {
            const id = body.conversationId ?? body.id;
            if (typeof body.source !== "string" || typeof id !== "string" || !id.trim()) throw new Error("请指定要导出的对话");
            detail = await registry.getEnabledInstance(body.source)?.getConversation(id) ?? undefined;
            if (!detail) { sendJson(res, 404, { error: "当前对话不可用" }); return; }
          }
          if (typeof detail.title !== "string" || !Array.isArray(detail.messages) || !detail.stats) throw new Error("对话详情格式无效");
          sendJson(res, 200, await pluginHost.exportConversation(run[1], detail, options as Record<string, unknown>));
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/sources") {
        sendJson(res, 200, registry.getStatusResponse());
        return;
      }

      const sourceConfigMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
      if (method === "PATCH" && sourceConfigMatch) {
        if (guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
          sendJson(res, 403, { error: "仅允许同源修改数据源" });
          return;
        }
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
          sendJson(res, 415, { error: "需要 JSON 请求" });
          return;
        }
        try {
          const sourceId = decodeURIComponent(sourceConfigMatch[1]);
          const body = await readJsonBody(req);
          if ((body.enabled !== undefined && typeof body.enabled !== "boolean") ||
              (body.rootDir !== undefined && typeof body.rootDir !== "string") ||
              (body.enabled === undefined && body.rootDir === undefined)) throw new Error("数据源请求参数无效");
          const updated = await registry.updateSource(sourceId, {
            enabled:
              typeof body.enabled === "boolean" ? body.enabled : undefined,
            rootDir:
              typeof body.rootDir === "string" ? body.rootDir : undefined,
          });
          if (!registry.getPluginMeta(sourceId)?.sandboxed) mcpGateway.notifyToolsChanged();
          sendJson(res, 200, {
            updated,
            status: registry.getStatusResponse(),
          });
        } catch (err) {
          sendJson(res, 400, {
            error: err instanceof Error ? err.message : String(err),
          });
        }
        return;
      }

      if (method === "GET" && pathname === "/api/search") {
        const q = url.searchParams.get("q") || "";
        const sourceFilter = url.searchParams.get("source") || "";
        const includeThoughts = url.searchParams.get("includeThoughts") === "1";
        const includeArchived = url.searchParams.get("includeArchived") !== "0";
        const includeInternal = url.searchParams.get("includeInternal") === "1";

        const instances = sourceFilter
          ? [registry.getEnabledInstance(sourceFilter)].filter(
              (x): x is NonNullable<typeof x> => Boolean(x),
            )
          : registry.getAllEnabledInstances();

        const results = await Promise.all(
          instances.map((inst) =>
            inst.searchConversations(q, {
              includeThoughts,
              includeArchived,
              includeInternal,
            }),
          ),
        );
        const hits: SearchHit[] = results
          .flat()
          .sort((a, b) => b.totalMatches - a.totalMatches);
        sendJson(res, 200, { query: q, hits });
        return;
      }

      const sourceActionMatch = pathname.match(
        /^\/api\/sources\/([^/]+)\/(.+)$/,
      );
      if (sourceActionMatch) {
        const sourceId = decodeURIComponent(sourceActionMatch[1]);
        const subPath = sourceActionMatch[2];
        const instance = registry.getEnabledInstance(sourceId);

        if (!instance) {
          const exists = Boolean(registry.getPluginMeta(sourceId));
          sendJson(res, exists ? 403 : 404, {
            error: exists
              ? `数据源插件 ${sourceId} 已停用`
              : `未知数据源插件：${sourceId}`,
          });
          return;
        }

        if (method === "GET" && subPath === "conversations") {
          const refresh = url.searchParams.get("refresh") === "1";
          const data = await instance.listConversations({ refresh });
          sendJson(res, 200, data);
          return;
        }

        if (method === "GET" && subPath === "search") {
          const q = url.searchParams.get("q") || "";
          const hits = await instance.searchConversations(q, {
            includeThoughts: url.searchParams.get("includeThoughts") === "1",
            includeArchived: url.searchParams.get("includeArchived") !== "0",
            includeInternal: url.searchParams.get("includeInternal") === "1",
          });
          sendJson(res, 200, { query: q, hits });
          return;
        }

        if (
          method === "POST" &&
          subPath === "resolve" &&
          instance.resolveDeepLink
        ) {
          const body = await readJsonBody(req);
          const raw = typeof body.input === "string" ? body.input : "";
          const resolved = await instance.resolveDeepLink(raw);
          sendJson(res, 200, resolved);
          return;
        }

        if (
          method === "GET" &&
          subPath === "attachment" &&
          instance.resolveAttachmentPath
        ) {
          const rawPath = url.searchParams.get("path") || "";
          const safePath = await instance.resolveAttachmentPath(rawPath);
          if (!safePath) {
            sendJson(res, 403, { error: "不允许访问该路径附件或文件不存在" });
            return;
          }
          const ext = path.extname(safePath).toLowerCase();
          const mime = MIME_TYPES[ext] || "application/octet-stream";
          // 再从批准的根打开并核对文件句柄，避免校验到读取之间发生链接替换。
          const root = path.dirname(safePath) === path.resolve(os.tmpdir()) ? os.tmpdir() : instance.getRootDir();
          const files = scopedFiles(root);
          const data = await files.fs.readBytes(path.relative(root, safePath), 0, 20 * 1024 * 1024).catch(() => null);
          if (!data || !registry.pluginHost.hasPermission(sourceId, "read_sessions")) {
            sendJson(res, 403, { error: "附件不可用" });
            return;
          }
          res.writeHead(200, {
            "Content-Type": mime,
            "Cache-Control": "private, max-age=3600",
          });
          res.end(data);
          return;
        }

        const metaMatch = subPath.match(/^conversations\/([^/]+)\/meta$/);
        if (method === "PATCH" && metaMatch) {
          const id = decodeURIComponent(metaMatch[1]);
          const body = await readJsonBody(req);
          const updated = await instance.updateConversationMeta(id, {
            starred:
              typeof body.starred === "boolean" ? body.starred : undefined,
            tags: Array.isArray(body.tags)
              ? body.tags.filter((t): t is string => typeof t === "string")
              : undefined,
            note: typeof body.note === "string" ? body.note : undefined,
          });
          if (!updated) {
            sendJson(res, 404, { error: "对话记录不存在" });
            return;
          }
          sendJson(res, 200, updated);
          return;
        }

        const detailMatch = subPath.match(/^conversations\/([^/]+)$/);
        if (method === "GET" && detailMatch) {
          const id = decodeURIComponent(detailMatch[1]);
          const detail = await instance.getConversation(id);
          if (!detail) {
            sendJson(res, 404, { error: "未找到该对话记录或文件格式不受支持" });
            return;
          }
          sendJson(res, 200, { ...detail, liveCursor: messageCursor(detail.messages.at(-1)) });
          return;
        }
      }

      if (method === "GET" && serveStatic && !pathname.startsWith("/api/")) {
        const served = await tryServeStatic(clientDistDir, pathname, res);
        if (served) return;
      }

      sendJson(res, 404, { error: "Not Found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 500, { error: message });
    }
  });

  server.once("listening", () => {
    // CLI 修改共享注册表后，即使没有新的 HTTP 查询，也要通知正在等待的 MCP 客户端。
    const dataDir = registry.pluginHost.dataDir;
    const registryFile = dataDir && path.join(dataDir, "plugins-registry.json");
    const refreshPlugins = () => {
      try { registry.pluginHost.refresh(); }
      catch (error) { console.warn("插件注册表刷新失败", error); }
    };
    if (registryFile) fs.watchFile(registryFile, { persistent: false, interval: 750 }, refreshPlugins);
    const expiryTimer = setInterval(() => {
      void mailbox.list().catch(() => { /* 读取异常时保留原文件，由信箱面板报告错误 */ });
    }, 60_000);
    expiryTimer.unref();
    server.once("close", () => {
      clearInterval(expiryTimer);
      if (registryFile) fs.unwatchFile(registryFile, refreshPlugins);
      unsubscribe();
      if (ownsRegistry) registry.pluginHost.dispose();
      mcpGateway.closeAllStreams();
      void mcpGateway.cli.shutdown();
    });
  });
  return { server, registry, mcpGateway };
}

export function createArchiveHttpServer(
  options: ArchiveHttpServerOptions = {},
): http.Server {
  return createArchiveHttpServerWithContext(options).server;
}

export async function startArchiveServerAsync(
  options: ArchiveHttpServerOptions & {
    fallbackToRandomPort?: boolean;
    writeRuntimeFile?: boolean;
  } = {},
): Promise<{
  server: http.Server;
  bindAddress: string;
  port: number;
  url: string;
  shutdown: () => Promise<void>;
}> {
  loadLocalEnv();
  const serveStatic = options.serveStatic ?? process.env.SERVE_STATIC !== "0";
  const bindAddress = options.bindAddress ?? "127.0.0.1";
  const preferredPort =
    options.port ??
    Number(
      process.env.PORT ||
        (serveStatic
          ? process.env.WEB_DEV_PORT || readPreferredPort()
          : process.env.API_PORT || 18181),
    );
  const ownsRegistry = !options.registry;
  const registry =
    options.registry ?? new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir: options.dataDir });

  const tryListen = (port: number) =>
    new Promise<{
      server: http.Server;
      mcpGateway: McpGateway;
      port: number;
    }>((resolve, reject) => {
      const { server, mcpGateway } = createArchiveHttpServerWithContext({
        ...options,
        registry,
        bindAddress,
        port,
      });
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener("error", onError);
        const addr = server.address();
        const boundPort =
          addr && typeof addr === "object" ? addr.port : port;
        resolve({ server, mcpGateway, port: boundPort });
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, bindAddress);
    });

  let bound: { server: http.Server; mcpGateway: McpGateway; port: number };
  try {
    bound = await tryListen(preferredPort);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === "EADDRINUSE" && options.fallbackToRandomPort && preferredPort !== 0) {
      bound = await tryListen(0);
    } else {
      throw err;
    }
  }
  await bound.mcpGateway.mailbox.recoverStaleRunning().catch(() => undefined);
  const launch = resolveBridgeLaunch(options);
  if (process.platform === "win32" && fs.existsSync(launch.entry)) {
    try {
      writeWindowsHookWrapper(launch);
    } catch {
      // 仅 best-effort 同步桥接包装脚本，不阻塞主服务启动
    }
  }

  const enabled = registry
    .listPlugins()
    .filter((s) => s.enabled)
    .map((s) => `${s.id} (${s.rootDir})`)
    .join(", ");
  const url = `http://${bindAddress}:${bound.port}`;
  const dataDir = options.dataDir ?? resolveAppDataDir();
  const shouldWriteRuntime =
    options.writeRuntimeFile ?? preferredPort !== 0;

  if (shouldWriteRuntime) {
    writeRuntimeInfo(dataDir, {
      pid: process.pid,
      bindAddress,
      port: bound.port,
      url,
      mcpEndpoint: `${url}/mcp`,
      startedAt: new Date().toISOString(),
    });
  }

  console.log(`[api] Archive Server listening at ${url}`);
  console.log(`[api] Enabled sources: ${enabled || "none"}`);

  let closing: Promise<void> | undefined;
  const shutdown = () => closing ??= (async () => {
    if (shouldWriteRuntime) removeRuntimeInfo(dataDir, process.pid);
    const stopped = new Promise<void>((resolve) => bound.server.close(() => resolve()));
    bound.mcpGateway.closeAllStreams();
    bound.server.closeAllConnections?.();
    await Promise.all([stopped, bound.mcpGateway.cli.shutdown()]);
    await bound.mcpGateway.mailbox.drainExecutions();
    if (ownsRegistry) registry.pluginHost.dispose();
  })();

  return { server: bound.server, bindAddress, port: bound.port, url, shutdown };
}

export function startArchiveServer(
  options: ArchiveHttpServerOptions = {},
): http.Server {
  loadLocalEnv();
  const serveStatic = options.serveStatic ?? process.env.SERVE_STATIC !== "0";
  const bindAddress = options.bindAddress ?? "127.0.0.1";
  const port =
    options.port ??
    Number(
      process.env.PORT ||
        (serveStatic
          ? process.env.WEB_DEV_PORT || readPreferredPort()
          : process.env.API_PORT || 18181),
    );
  const ownsRegistry = !options.registry;
  const registry =
    options.registry ?? new SourcePluginRegistry(BUILTIN_SOURCE_PLUGINS, { dataDir: options.dataDir });
  const server = createArchiveHttpServer({ ...options, registry, bindAddress, port });
  if (ownsRegistry) {
    server.once("close", () => registry.pluginHost.dispose());
  }

  server.listen(port, bindAddress, () => {
    const enabled = registry
      .listPlugins()
      .filter((s) => s.enabled)
      .map((s) => `${s.id} (${s.rootDir})`)
      .join(", ");
    console.log(
      `[api] Archive Server listening at http://${bindAddress}:${port}`,
    );
    console.log(`[api] Enabled sources: ${enabled || "none"}`);
  });

  return server;
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  void startArchiveServerAsync({ writeRuntimeFile: true }).then(({ shutdown }) => {
    const onSignal = () => {
      void shutdown().finally(() => process.exit(0));
    };
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
    process.once("exit", () => {
      removeRuntimeInfo(resolveAppDataDir(), process.pid);
    });
  });
}
