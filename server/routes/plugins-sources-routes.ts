import type http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AppLogger } from "../../core/app-logger";
import type { PluginInstaller } from "../../core/plugin-installer";
import type { ModelCatalogStore } from "../../core/model-catalog";
import { scopedFiles } from "../../core/plugin-toolbox";
import type { ThemeInstaller } from "../../core/theme-installer";
import type { ThemePackLoader } from "../../core/theme-loader";
import type { ReleaseNotesService } from "../../core/release-notes-service";
import type { UserPreferencesStore } from "../../core/user-preferences";
import type { UsageStatsStore } from "../../core/usage-stats";
import { normalizeWorkspaceCwdKey } from "../meta-store";
import { normalizeCwd } from "../services/context-mailbox";
import type { AppLogLevel, ConversationDetail, McpConfigPatch, SearchHit } from "../../shared/types";
import type { McpSessionControlPort } from "../services/client-connection-service";
import { syncConnectedMcpEndpoint } from "../services/hook-config";
import { isSameHostOrigin, MIME_TYPES, readJsonBody, sendJson } from "../http-utils";
import { messageCursor } from "../live";
import type { SourcePluginRegistry } from "../providers/registry";
import { buildLoopbackCorsHeaders, type LocalHttpGuardResult } from "../security";
import { handleThemeRoutes } from "./theme-routes";

export interface PluginsSourcesRouteContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  url: URL;
  bindAddress: string;
  baseUrl: string;
  userHome: string;
  guard: LocalHttpGuardResult;
  registry: SourcePluginRegistry;
  installer: PluginInstaller;
  sessionControl: McpSessionControlPort;
  modelCatalog: ModelCatalogStore;
  usageStats?: UsageStatsStore;
  appLogger?: AppLogger;
  themeLoader?: ThemePackLoader;
  themeInstaller?: ThemeInstaller;
  userPreferences?: UserPreferencesStore;
  releaseNotes?: ReleaseNotesService;
}

const recentModelsBySource = new Map<string, string[]>();

async function handleMcpRoutes(ctx: PluginsSourcesRouteContext): Promise<boolean> {
  const { req, res, method, pathname, bindAddress, baseUrl, userHome, guard, registry, sessionControl } = ctx;
  if (method === "GET" && pathname === "/api/mcp/capabilities") {
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...buildLoopbackCorsHeaders(guard.allowedOrigin),
    });
    res.end(JSON.stringify(sessionControl.getCapabilities(baseUrl)));
    return true;
  }
  if (method === "GET" && pathname === "/api/mcp/status") {
    sendJson(res, 200, sessionControl.getStatus(baseUrl));
    return true;
  }
  if (method === "PATCH" && pathname === "/api/mcp/config") {
    if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "MCP 授权配置仅支持同源修改" });
      return true;
    }
    const body = await readJsonBody(req);
    try {
      const next = await sessionControl.updateConfig(
        {
          allowInjection: typeof body.allowInjection === "boolean" ? body.allowInjection : undefined,
          allowAutoWake: typeof body.allowAutoWake === "boolean" ? body.allowAutoWake : undefined,
          enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
          exposedSources: Array.isArray(body.exposedSources)
            ? body.exposedSources.filter((s): s is string => typeof s === "string")
            : undefined,
          enabledTools: Array.isArray(body.enabledTools)
            ? (body.enabledTools.filter((t): t is string => typeof t === "string") as NonNullable<
                McpConfigPatch["enabledTools"]
              >)
            : undefined,
          privacy:
            body.privacy && typeof body.privacy === "object"
              ? (body.privacy as McpConfigPatch["privacy"])
              : undefined,
          defaultSendMode:
            body.defaultSendMode === "auto" ||
            body.defaultSendMode === "now" ||
            body.defaultSendMode === "next"
              ? body.defaultSendMode
              : undefined,
          defaultMaxHops: typeof body.defaultMaxHops === "number" ? body.defaultMaxHops : undefined,
          preferredPort: typeof body.preferredPort === "number" ? body.preferredPort : undefined,
        },
        baseUrl,
      );
      if (typeof body.preferredPort === "number") {
        await syncConnectedMcpEndpoint(
          `http://${bindAddress}:${next.config.preferredPort}/mcp`,
          userHome,
          registry.pluginHost,
        );
      }
      sendJson(res, 200, next);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  return false;
}

async function handlePluginRoutes(ctx: PluginsSourcesRouteContext): Promise<boolean> {
  const { req, res, method, pathname, guard, registry, installer } = ctx;
  const pluginHost = registry.pluginHost;

  if (method === "GET" && pathname === "/api/plugins") {
    const withCounts = ctx.url.searchParams.get("counts") === "1";
    sendJson(
      res,
      200,
      withCounts ? await registry.listPackagesWithCounts() : registry.listPackages(),
    );
    return true;
  }

  const install = method === "POST" && pathname.match(/^\/api\/plugins\/install\/(local|github)$/);
  const reload = method === "POST" && pathname.match(/^\/api\/plugins\/([^/]+)\/reload$/);
  const manage = (method === "PATCH" || method === "DELETE") && pathname.match(/^\/api\/plugins\/([^/]+)$/);
  if (install || reload || manage) {
    if (!guard.desktopAuthenticated && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "仅允许同源管理插件" });
      return true;
    }
    const needsBody = install || method === "PATCH";
    if (needsBody && !/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    try {
      const body = needsBody ? await readJsonBody(req) : {};
      const fields = (...allowed: string[]) => {
        const keys = Object.keys(body);
        if (Array.isArray(body) || !keys.length || keys.some((k) => !allowed.includes(k))) {
          throw new Error("插件请求参数无效");
        }
      };
      let id: string;
      if (install) {
        if (install[1] === "local") {
          fields("dirPath", "mode");
          if (
            typeof body.dirPath !== "string" ||
            (body.mode !== undefined && body.mode !== "link" && body.mode !== "copy")
          ) {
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
          fields(
            "enabled",
            "rootDir",
            "extraRootDirs",
            "disabledProfileIds",
            "profileAliases",
            "grantedPermissions",
          );
          registry.updatePackage(id, body);
        }
      } else {
        throw new Error("插件请求无效");
      }
      const { plugins } = registry.listPackages();
      const sources = registry.listPlugins();
      sendJson(
        res,
        200,
        method === "DELETE" ? { removedId: id, plugins, sources } : { plugin: plugins.find((p) => p.id === id), plugins, sources },
      );
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  const parseImport = pathname.match(/^\/api\/plugins\/([^/]+)\/parse-import$/);
  if (method === "POST" && parseImport) {
    if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "仅允许同源导入解析" });
      return true;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    const targetId = decodeURIComponent(parseImport[1]);
    if (!pluginHost.isEnabled(targetId) || !pluginHost.capabilities(targetId).supportsClientFileImport) {
      sendJson(res, 404, { error: "该插件未启用或不支持本地文件导入" });
      return true;
    }
    try {
      const body = await readJsonBody(req, 72 * 1024 * 1024);
      const rawText = typeof body.rawText === "string" ? body.rawText : "";
      if (!rawText || Buffer.byteLength(rawText, "utf8") > 64 * 1024 * 1024) {
        sendJson(res, 400, { error: "导入文件内容为空或超过大小上限" });
        return true;
      }
      const fileInfo = {
        filename: typeof body.filename === "string" && body.filename.trim() ? body.filename.trim() : "imported.json",
        sizeBytes: typeof body.sizeBytes === "number" && Number.isFinite(body.sizeBytes) ? body.sizeBytes : Buffer.byteLength(rawText, "utf8"),
        updatedAt: typeof body.updatedAt === "string" && body.updatedAt.trim() ? body.updatedAt.trim() : new Date().toISOString(),
      };
      const detail = await pluginHost.invoke<ConversationDetail | null>(targetId, "parseImportFile", rawText, fileInfo);
      sendJson(res, 200, { detail: detail ?? null });
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  const icon = pathname.match(/^\/api\/plugins\/([^/]+)\/icon\.svg$/);
  if (method === "GET" && icon) {
    const svg = pluginHost.getIcon(icon[1]);
    if (!svg) {
      sendJson(res, 404, { error: "未找到插件" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    });
    res.end(svg);
    return true;
  }

  if (method === "GET" && pathname === "/api/exporters") {
    sendJson(res, 200, { exporters: pluginHost.listExporters() });
    return true;
  }

  const run = pathname.match(/^\/api\/exporters\/([^/]+)\/run$/);
  if (method === "POST" && run) {
    if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "仅允许同源导出" });
      return true;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    if (!pluginHost.listExporters().some((p) => p.id === run[1])) {
      sendJson(res, 404, { error: "导出插件不存在或已停用" });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const options = body.options ?? {};
      if (typeof options !== "object" || Array.isArray(options)) throw new Error("导出选项格式无效");
      let detail = body.detail as ConversationDetail | undefined;
      if (!detail) {
        const id = body.conversationId ?? body.id;
        if (typeof body.source !== "string" || typeof id !== "string" || !id.trim()) {
          throw new Error("请指定要导出的对话");
        }
        detail = (await registry.getEnabledInstance(body.source)?.getConversation(id)) ?? undefined;
        if (!detail) {
          sendJson(res, 404, { error: "当前对话不可用" });
          return true;
        }
      }
      if (typeof detail.title !== "string" || !Array.isArray(detail.messages) || !detail.stats) {
        throw new Error("对话详情格式无效");
      }
      sendJson(res, 200, await pluginHost.exportConversation(run[1], detail, options as Record<string, unknown>));
    } catch (error) {
      sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  return false;
}

async function handleSourceRoutes(ctx: PluginsSourcesRouteContext): Promise<boolean> {
  const { req, res, method, pathname, url, guard, registry, sessionControl } = ctx;

  if (method === "GET" && pathname === "/api/sources") {
    sendJson(res, 200, registry.getStatusResponse());
    return true;
  }

  const sourceConfigMatch = pathname.match(/^\/api\/sources\/([^/]+)$/);
  if (method === "PATCH" && sourceConfigMatch) {
    if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "仅允许同源修改数据源" });
      return true;
    }
    if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? "")) {
      sendJson(res, 415, { error: "需要 JSON 请求" });
      return true;
    }
    try {
      const sourceId = decodeURIComponent(sourceConfigMatch[1]);
      const body = await readJsonBody(req);
      const validExtra =
        body.extraRootDirs === undefined ||
        (Array.isArray(body.extraRootDirs) &&
          body.extraRootDirs.every((item) => typeof item === "string"));
      const validDisabled =
        body.disabledProfileIds === undefined ||
        (Array.isArray(body.disabledProfileIds) &&
          body.disabledProfileIds.every((item) => typeof item === "string"));
      const validAliases =
        body.profileAliases === undefined ||
        (Boolean(body.profileAliases) &&
          typeof body.profileAliases === "object" &&
          !Array.isArray(body.profileAliases) &&
          Object.values(body.profileAliases as Record<string, unknown>).every(
            (v) => typeof v === "string",
          ));
      if (
        (body.enabled !== undefined && typeof body.enabled !== "boolean") ||
        (body.rootDir !== undefined && typeof body.rootDir !== "string") ||
        !validExtra ||
        !validDisabled ||
        !validAliases ||
        (body.enabled === undefined &&
          body.rootDir === undefined &&
          body.extraRootDirs === undefined &&
          body.disabledProfileIds === undefined &&
          body.profileAliases === undefined)
      ) {
        throw new Error("数据源请求参数无效");
      }
      const updated = await registry.updateSource(sourceId, {
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        rootDir: typeof body.rootDir === "string" ? body.rootDir : undefined,
        extraRootDirs: Array.isArray(body.extraRootDirs)
          ? (body.extraRootDirs as string[])
          : undefined,
        disabledProfileIds: Array.isArray(body.disabledProfileIds)
          ? (body.disabledProfileIds as string[])
          : undefined,
        profileAliases:
          body.profileAliases &&
          typeof body.profileAliases === "object" &&
          !Array.isArray(body.profileAliases)
            ? (body.profileAliases as Record<string, string>)
            : undefined,
      });
      if (!registry.getPluginMeta(sourceId)?.sandboxed) sessionControl.notifyToolsChanged();
      sendJson(res, 200, { updated, status: registry.getStatusResponse() });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (method === "GET" && pathname === "/api/search") {
    const q = url.searchParams.get("q") || "";
    const sourceFilter = url.searchParams.get("source") || "";
    const includeThoughts = url.searchParams.get("includeThoughts") === "1";
    const includeArchived = url.searchParams.get("includeArchived") !== "0";
    const includeInternal = url.searchParams.get("includeInternal") === "1";
    const instances = sourceFilter
      ? [registry.getEnabledInstance(sourceFilter)].filter((x): x is NonNullable<typeof x> => Boolean(x))
      : registry.getAllEnabledInstances();
    const results = await Promise.all(
      instances.map((inst) => inst.searchConversations(q, { includeThoughts, includeArchived, includeInternal })),
    );
    const hits: SearchHit[] = results.flat().sort((a, b) => b.totalMatches - a.totalMatches);
    sendJson(res, 200, { query: q, hits });
    return true;
  }

  const sourceActionMatch = pathname.match(/^\/api\/sources\/([^/]+)\/(.+)$/);
  if (!sourceActionMatch) return false;

  const sourceId = decodeURIComponent(sourceActionMatch[1]);
  const subPath = sourceActionMatch[2];
  const instance = registry.getEnabledInstance(sourceId);
  if (!instance) {
    const exists = Boolean(registry.getPluginMeta(sourceId));
    sendJson(res, exists ? 403 : 404, {
      error: exists ? `数据源插件 ${sourceId} 已停用` : `未知数据源插件：${sourceId}`,
    });
    return true;
  }

  if (method === "GET" && subPath === "conversations") {
    const refresh = url.searchParams.get("refresh") === "1";
    const list = await instance.listConversations({ refresh });
    const models = Array.from(
      new Set(
        list.items
          .map((item) => item.model?.trim())
          .filter((m): m is string => Boolean(m)),
      ),
    ).slice(0, 24);
    if (models.length > 0) recentModelsBySource.set(sourceId, models);
    sendJson(res, 200, list);
    return true;
  }
  if (method === "GET" && subPath === "models") {
    const refresh = url.searchParams.get("refresh") === "1";
    try {
      const result = await ctx.modelCatalog.getCatalog(sourceId, {
        refresh,
        scannedModels: recentModelsBySource.get(sourceId),
      });
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if (method === "POST" && subPath === "models/custom") {
    const body = await readJsonBody(req);
    try {
      const result = await ctx.modelCatalog.addCustomModel(sourceId, body.modelId);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if (method === "GET" && subPath === "search") {
    const q = url.searchParams.get("q") || "";
    const hits = await instance.searchConversations(q, {
      includeThoughts: url.searchParams.get("includeThoughts") === "1",
      includeArchived: url.searchParams.get("includeArchived") !== "0",
      includeInternal: url.searchParams.get("includeInternal") === "1",
    });
    sendJson(res, 200, { query: q, hits });
    return true;
  }
  if (method === "POST" && subPath === "resolve" && instance.resolveDeepLink) {
    const body = await readJsonBody(req);
    const raw = typeof body.input === "string" ? body.input : "";
    sendJson(res, 200, await instance.resolveDeepLink(raw));
    return true;
  }
  if (method === "GET" && subPath === "attachment" && instance.resolveAttachmentPath) {
    const rawPath = url.searchParams.get("path") || "";
    const safePath = await instance.resolveAttachmentPath(rawPath);
    if (!safePath) {
      sendJson(res, 403, { error: "不允许访问该路径附件或文件不存在" });
      return true;
    }
    const ext = path.extname(safePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const candidateRoots = instance.getAllRootDirs?.() ?? [instance.getRootDir()];
    const matchedRoot =
      path.dirname(safePath) === path.resolve(os.tmpdir())
        ? os.tmpdir()
        : candidateRoots.find((r) => {
            if (!r) return false;
            const rel = path.relative(path.resolve(r), safePath);
            return rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
          }) ?? instance.getRootDir();
    const files = scopedFiles(matchedRoot);
    const data = await files.fs.readBytes(path.relative(matchedRoot, safePath), 0, 20 * 1024 * 1024).catch(() => null);
    if (!data || !registry.pluginHost.hasPermission(sourceId, "read_sessions")) {
      sendJson(res, 403, { error: "附件不可用" });
      return true;
    }
    res.writeHead(200, { "Content-Type": mime, "Cache-Control": "private, max-age=3600" });
    res.end(data);
    return true;
  }

  const renameMatch = subPath.match(/^conversations\/([^/]+)\/name$/);
  if (method === "PATCH" && renameMatch) {
    if (!registry.pluginHost.hasPermission(sourceId, "spawn_cli") || !registry.capabilities(sourceId).supportsConversationRename || !instance.renameConversation) {
      sendJson(res, 400, { error: "当前助手不支持底层对话改名" });
      return true;
    }
    const id = decodeURIComponent(renameMatch[1]);
    const body = await readJsonBody(req);
    const title = typeof body.title === "string" ? body.title.trim() : "";
    if (!title || title.length > 120) {
      sendJson(res, 400, { error: "对话标题需为 1 至 120 个字符" });
      return true;
    }
    try {
      const updated = await instance.renameConversation(id, title);
      if (!updated) sendJson(res, 404, { error: "对话记录不存在" });
      else sendJson(res, 200, { id: updated.id, title: updated.title });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  if (method === "PATCH" && subPath === "workspaces/name") {
    const body = await readJsonBody(req);
    const rawCwd = typeof body.cwd === "string" ? body.cwd : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    let cwd: string;
    try {
      cwd = normalizeCwd(rawCwd);
      if (name.length > 120) throw new Error("项目名称不能超过 120 个字符");
      const workspaceAliases = await registry.updateWorkspaceAlias(sourceId, cwd, name);
      sendJson(res, 200, { source: sourceId, cwd, key: normalizeWorkspaceCwdKey(cwd), name, workspaceAliases });
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }

  const metaMatch = subPath.match(/^conversations\/([^/]+)\/meta$/);
  if (method === "PATCH" && metaMatch) {
    const id = decodeURIComponent(metaMatch[1]);
    const body = await readJsonBody(req);
    const updated = await instance.updateConversationMeta(id, {
      starred: typeof body.starred === "boolean" ? body.starred : undefined,
      tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string") : undefined,
      note: typeof body.note === "string" ? body.note : undefined,
    });
    if (!updated) sendJson(res, 404, { error: "对话记录不存在" });
    else sendJson(res, 200, updated);
    return true;
  }

  const detailMatch = subPath.match(/^conversations\/([^/]+)$/);
  if (method === "GET" && detailMatch) {
    const id = decodeURIComponent(detailMatch[1]);
    const detail = await instance.getConversation(id);
    if (!detail) sendJson(res, 404, { error: "未找到该对话记录或文件格式不受支持" });
    else sendJson(res, 200, { ...detail, liveCursor: messageCursor(detail.messages.at(-1)) });
    return true;
  }

  return false;
}

export async function handlePluginsAndSourcesRoutes(ctx: PluginsSourcesRouteContext): Promise<boolean> {
  const {
    req,
    res,
    method,
    pathname,
    url,
    guard,
    registry,
    usageStats,
    appLogger,
    themeLoader,
    themeInstaller,
    userPreferences,
    releaseNotes,
  } = ctx;
  if (method === "GET" && pathname === "/api/release-notes" && releaseNotes) {
    const timeoutParam = Number(url.searchParams.get("timeoutMs"));
    const timeoutMs =
      Number.isFinite(timeoutParam) && timeoutParam >= 150 && timeoutParam <= 5000
        ? timeoutParam
        : 1200;
    const card = await releaseNotes.resolveCurrentCard(timeoutMs);
    sendJson(res, 200, card);
    return true;
  }
  if (method === "GET" && pathname === "/api/preferences" && userPreferences) {
    sendJson(res, 200, userPreferences.getSnapshot());
    return true;
  }
  if (method === "PATCH" && pathname === "/api/preferences" && userPreferences) {
    if (!guard.desktopAuthenticated && guard.allowedOrigin && !isSameHostOrigin(req, guard.allowedOrigin)) {
      sendJson(res, 403, { error: "用户偏好仅支持同源修改" });
      return true;
    }
    const body = await readJsonBody(req);
    const updated = userPreferences.update({
      onboardingCompleted:
        typeof body.onboardingCompleted === "boolean" ? body.onboardingCompleted : undefined,
      lastSeenVersion:
        typeof body.lastSeenVersion === "string" ? body.lastSeenVersion : undefined,
      lastSeenNoticeId:
        typeof body.lastSeenNoticeId === "string" ? body.lastSeenNoticeId : undefined,
      createWorkspaceMode:
        body.createWorkspaceMode === "bound" || body.createWorkspaceMode === "scratch"
          ? body.createWorkspaceMode
          : undefined,
    });
    sendJson(res, 200, updated);
    return true;
  }
  if (
    await handleThemeRoutes({
      req,
      res,
      method,
      pathname,
      guard,
      themeLoader,
      themeInstaller,
    })
  ) {
    return true;
  }
  if (method === "GET" && pathname === "/api/stats/usage" && usageStats) {
    const enabledIds = registry.listPlugins().filter((p) => p.enabled).map((p) => p.id);
    sendJson(res, 200, usageStats.getSnapshot(enabledIds));
    return true;
  }
  if (method === "POST" && pathname === "/api/stats/usage" && usageStats) {
    const body = await readJsonBody(req);
    const sourceId = typeof body.sourceId === "string" ? body.sourceId.trim() : "";
    if (!sourceId || !registry.listPlugins().some((p) => p.id === sourceId)) {
      sendJson(res, 400, { error: "无效的助手数据源标识" });
      return true;
    }
    const enabledIds = registry.listPlugins().filter((p) => p.enabled).map((p) => p.id);
    const snapshot = await usageStats.recordVisit(sourceId, enabledIds);
    sendJson(res, 200, snapshot);
    return true;
  }
  if (method === "GET" && pathname === "/api/logs" && appLogger) {
    const limitParam = Number(url.searchParams.get("limit"));
    const levelRaw = url.searchParams.get("level");
    const level: AppLogLevel | undefined =
      levelRaw === "info" || levelRaw === "warn" || levelRaw === "error" ? levelRaw : undefined;
    sendJson(res, 200, appLogger.list(Number.isFinite(limitParam) ? limitParam : 100, level));
    return true;
  }
  return (await handleMcpRoutes(ctx)) || (await handlePluginRoutes(ctx)) || (await handleSourceRoutes(ctx));
}
