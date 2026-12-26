import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppLogger } from "../core/app-logger";
import { PluginInstaller, type GithubOptions } from "../core/plugin-installer";
import { ModelCatalogStore } from "../core/model-catalog";
import type { CliQueryRequest, CliQueryResult } from "../core/plugin-toolbox";
import { ThemeInstaller } from "../core/theme-installer";
import { ThemePackLoader } from "../core/theme-loader";
import { ReleaseNotesService, type ReleaseFeedFetcher } from "../core/release-notes-service";
import { UserPreferencesStore } from "../core/user-preferences";
import { UsageStatsStore } from "../core/usage-stats";
import { formatProductDisplayVersion, getProductConfig } from "../shared/product";
import type { ContextMail } from "../shared/types";
import {
  createNoopClientProcessDriver,
  createSystemClientProcessDriver,
  type ClientProcessDriver,
} from "./services/client-process";
import { CliSupervisor, type CliRunOptions } from "./services/context-cli";
import { loadLocalEnv, resolveAppDataDir, resolveClientDistDir, resolveDefaultStdioEntryPath } from "./env";
import {
  autoSyncConnectedClientsOnStartup,
  resolveMcpStdioEntry,
  writeStagedMcpBridge,
  writeWindowsHookWrapper,
  type StartupAutoSyncResult,
} from "./services/hook-config";
import { sendJson, tryServeStatic } from "./http-utils";
import { ContextMailbox } from "./services/context-mailbox";
import { readPreferredPort, type McpConfigStore } from "./services/mcp-config";
import { McpGateway } from "./mcp/gateway";
import { BUILTIN_SOURCE_PLUGINS } from "./providers/builtin";
import { SourcePluginRegistry } from "./providers/registry";
import { handleCollabRoutes } from "./routes/collab-routes";
import { handlePluginsAndSourcesRoutes } from "./routes/plugins-sources-routes";
import { removeRuntimeInfo, writeRuntimeInfo } from "./runtime-discovery";
import { guardLocalHttpRequest } from "./security";

export interface ArchiveHttpServerOptions {
  registry?: SourcePluginRegistry;
  githubOptions?: GithubOptions;
  mailbox?: ContextMailbox;
  mcpConfigStore?: McpConfigStore;
  mcpGateway?: McpGateway;
  serveStatic?: boolean;
  desktopAuthToken?: string;
  clientDistDir?: string;
  builtinPluginsDir?: string;
  bundledThemesDir?: string;
  strictBundledThemes?: boolean;
  stdioEntryPath?: string;
  stdioCommand?: string;
  stdioArgs?: string[];
  stdioEnv?: Record<string, string>;
  bindAddress?: string;
  port?: number;
  dataDir?: string;
  userHome?: string;
  cliRunner?: (mail: ContextMail, options: CliRunOptions) => Promise<void>;
  cliCreateRunner?: (mail: ContextMail, options: CliRunOptions) => Promise<void>;
  cliQueryRunner?: (req: CliQueryRequest) => Promise<CliQueryResult>;
  modelCatalog?: ModelCatalogStore;
  usageStats?: UsageStatsStore;
  appLogger?: AppLogger;
  releaseFeedUrl?: string;
  releaseFeedFetcher?: ReleaseFeedFetcher;
  clientProcessDriver?: ClientProcessDriver;
  autoSyncClients?: boolean;
}

function resolveBridgeLaunch(options: ArchiveHttpServerOptions) {
  const stdioEntry = path.resolve(options.stdioEntryPath || resolveDefaultStdioEntryPath());
  return {
    executable: options.stdioCommand || process.execPath,
    entry: path.resolve(path.dirname(stdioEntry), "hook-bridge.mjs"),
    stdioEntry,
    stdioCommand: options.stdioCommand,
    stdioArgs: options.stdioArgs,
    stdioEnv: options.stdioEnv,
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
  getRunningTaskCount: () => number;
  shutdownSupervisors: () => Promise<void>;
  appLogger: AppLogger;
  usageStats: UsageStatsStore;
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
    options.registry ??
    new SourcePluginRegistry(
      options.builtinPluginsDir ? [] : BUILTIN_SOURCE_PLUGINS,
      {
        dataDir: options.dataDir,
        builtinDir: options.builtinPluginsDir,
        cliQueryRunner: options.cliQueryRunner,
      },
    );
  const cliRunner = options.cliRunner;
  const dataDir = options.dataDir ?? registry.pluginHost.dataDir ?? resolveAppDataDir();
  const appLogger = options.appLogger ?? new AppLogger(dataDir);
  const usageStats = options.usageStats ?? new UsageStatsStore(dataDir);
  const userPreferences = new UserPreferencesStore(dataDir);
  const productCfg = getProductConfig();
  const releaseNotes = new ReleaseNotesService({
    dataDir,
    productName: productCfg.productName,
    version: productCfg.version,
    releaseFeedUrl: options.releaseFeedUrl ?? productCfg.releaseFeedUrl,
    fetcher: options.releaseFeedFetcher,
  });
  const themeLoader = new ThemePackLoader({
    dataDir,
    bundledThemesDir:
      options.bundledThemesDir ?? path.resolve(clientDistDir, "..", "themes"),
    strictBundled: Boolean(options.strictBundledThemes || options.bundledThemesDir),
  });
  const themeInstaller = new ThemeInstaller(themeLoader);
  const modelCatalog = options.modelCatalog ?? new ModelCatalogStore({
    dataDir,
    host: registry.pluginHost,
    allowLiveProbe: !options.cliRunner || Boolean(options.cliQueryRunner),
  });
  const mcpGateway =
    options.mcpGateway ??
    new McpGateway({
      registry,
      modelCatalog,
      cli: cliRunner ? new CliSupervisor((mail, opts) => cliRunner(mail, opts ?? {})) : undefined,
      configStore: options.mcpConfigStore,
      mailbox: options.mailbox ?? new ContextMailbox(options.dataDir, registry.pluginHost),
      stdioEntryPath: options.stdioEntryPath ?? resolveDefaultStdioEntryPath(),
      stdioCommand: options.stdioCommand,
      stdioArgs: options.stdioArgs,
      stdioEnv: options.stdioEnv,
    });

  if (options.cliCreateRunner) mcpGateway.cliCreateRunner = options.cliCreateRunner;
  const installer = new PluginInstaller(registry.pluginHost, options.githubOptions);
  const unsubscribe = registry.pluginHost.onChange(() => mcpGateway.notifyToolsChanged());
  const collabService = mcpGateway.collabService;
  const mailbox = collabService.mailbox;
  const executeCli = collabService.executeCli.bind(collabService);
  const launch = resolveBridgeLaunch(options);
  const isIsolatedUserHome =
    path.resolve(userHome).toLowerCase() !== path.resolve(os.homedir()).toLowerCase();
  const clientProcessDriver =
    options.clientProcessDriver ??
    (isIsolatedUserHome ? createNoopClientProcessDriver() : createSystemClientProcessDriver());
  const startupSyncState: StartupAutoSyncResult = {
    syncedClients: new Set<string>(),
    lockErrors: new Map(),
  };
  const restartingUntilByClient = new Map<string, number>();
  let startupSyncPromise: Promise<void> = Promise.resolve();

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    let url: URL;
    try {
      url = new URL(req.url || "/", `http://${bindAddress}:${port}`);
    } catch {
      sendJson(res, 400, { error: "请求地址无效" });
      return;
    }
    const pathname = url.pathname;
    const guard = guardLocalHttpRequest(req, {
      pathname,
      method,
      desktopAuthToken: options.desktopAuthToken,
    });
    if (!guard.ok) {
      sendJson(res, guard.statusCode ?? 403, { error: guard.error || "Forbidden" });
      return;
    }
    const reqHost = req.headers.host || `${bindAddress}:${port}`;
    const baseUrl = `http://${reqHost}`;

    try {
      if (await mcpGateway.handleHttpRequest(req, res, pathname, url)) return;

      if (
        await handleCollabRoutes({
          req, res, server, method, pathname, url, port, baseUrl, userHome,
          guard, registry,
          sessionControl: mcpGateway,
          collabService,
          mailbox, launch, executeCli,
          clientProcessDriver,
          startupSyncState,
          restartingUntilByClient,
          waitStartupSync: () => startupSyncPromise,
        })
      ) {
        return;
      }

      if (method === "GET" && pathname === "/healthz") {
        if (options.desktopAuthToken && !guard.desktopAuthenticated) {
          sendJson(res, 200, { ok: true });
          return;
        }
        sendJson(res, 200, {
          ok: true,
          sources: registry.listPlugins().map((p) => ({
            id: p.id,
            enabled: p.enabled,
            dirExists: p.dirExists,
          })),
        });
        return;
      }

      if (
        await handlePluginsAndSourcesRoutes({
          req, res, method, pathname, url, bindAddress, baseUrl, userHome,
          guard, registry, installer,
          sessionControl: mcpGateway,
          modelCatalog, usageStats, appLogger, themeLoader, themeInstaller, userPreferences, releaseNotes,
        })
      ) {
        return;
      }

      if (method === "GET" && serveStatic && !pathname.startsWith("/api/")) {
        if (await tryServeStatic(clientDistDir, pathname, res)) return;
      }

      sendJson(res, 404, { error: "Not Found" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      appLogger.error("http", "请求处理失败", { method, pathname, error: message });
      sendJson(res, 500, { error: message });
    }
  });

  server.once("listening", () => {
    // C1 契约：默认关闭启动静默修改外部客户端配置（仅做只读巡检标出 drifted，由用户显式点击修复/连接才写盘）
    if (options.autoSyncClients === true) {
      const addr = server.address();
      const activePort = addr && typeof addr === "object" ? addr.port : port;
      const endpoint = `http://${bindAddress}:${activePort}/mcp`;
      startupSyncPromise = autoSyncConnectedClientsOnStartup(
        launch,
        endpoint,
        userHome,
        registry.pluginHost,
        clientProcessDriver,
      )
        .then((res) => {
          for (const id of res.syncedClients) startupSyncState.syncedClients.add(id);
          for (const [id, lockErr] of res.lockErrors) {
            startupSyncState.lockErrors.set(id, lockErr);
          }
          if (res.syncedClients.size > 0) {
            appLogger.info("mcp", "启动时已自动对齐已连接客户端配置", {
              clients: [...res.syncedClients],
            });
          }
          if (res.lockErrors.size > 0) {
            appLogger.warn("mcp", "启动自动对齐遇到目标软件配置文件占用", {
              clients: [...res.lockErrors.keys()],
            });
          }
        })
        .catch((err) => {
          appLogger.warn("mcp", "启动自动对齐客户端配置失败", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }
    // CLI 修改共享注册表后，即使没有新的 HTTP 查询，也要通知正在等待的 MCP 客户端。
    const dataDir = registry.pluginHost.dataDir;
    const registryFile = dataDir && path.join(dataDir, "plugins-registry.json");
    const refreshPlugins = () => {
      try {
        registry.pluginHost.refresh();
      } catch (error) {
        console.warn("插件注册表刷新失败", error);
      }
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
      void collabService.shutdown();
    });
  });

  return {
    server,
    registry,
    mcpGateway,
    getRunningTaskCount: () => collabService.getRunningTaskCount(),
    shutdownSupervisors: async () => {
      await collabService.shutdown();
    },
    appLogger,
    usageStats,
  };
}

export function createArchiveHttpServer(options: ArchiveHttpServerOptions = {}): http.Server {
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
  instanceId: string;
  getRunningTaskCount: () => number;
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
    options.registry ??
    new SourcePluginRegistry(
      options.builtinPluginsDir ? [] : BUILTIN_SOURCE_PLUGINS,
      {
        dataDir: options.dataDir,
        builtinDir: options.builtinPluginsDir,
        cliQueryRunner: options.cliQueryRunner,
      },
    );
  const dataDir = options.dataDir ?? registry.pluginHost.dataDir ?? resolveAppDataDir();
  const sharedUsageStats = options.usageStats ?? new UsageStatsStore(dataDir);
  const sharedAppLogger = options.appLogger ?? new AppLogger(dataDir);
  const sharedModelCatalog = options.modelCatalog ?? new ModelCatalogStore({
    dataDir,
    host: registry.pluginHost,
    allowLiveProbe: !options.cliRunner || Boolean(options.cliQueryRunner),
  });

  const tryListen = (port: number) =>
    new Promise<{
      server: http.Server;
      mcpGateway: McpGateway;
      port: number;
      getRunningTaskCount: () => number;
      shutdownSupervisors: () => Promise<void>;
    }>((resolve, reject) => {
      const { server, mcpGateway, getRunningTaskCount, shutdownSupervisors } =
        createArchiveHttpServerWithContext({
          ...options,
          dataDir,
          registry,
          modelCatalog: sharedModelCatalog,
          usageStats: sharedUsageStats,
          appLogger: sharedAppLogger,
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
        resolve({
          server,
          mcpGateway,
          port: addr && typeof addr === "object" ? addr.port : port,
          getRunningTaskCount,
          shutdownSupervisors,
        });
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, bindAddress);
    });

  let bound: {
    server: http.Server;
    mcpGateway: McpGateway;
    port: number;
    getRunningTaskCount: () => number;
    shutdownSupervisors: () => Promise<void>;
  };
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
  if (fs.existsSync(resolveMcpStdioEntry(launch))) {
    try {
      writeStagedMcpBridge(launch);
    } catch (err) {
      sharedAppLogger.warn("mcp-bridge", "同步数据目录独立 mcp-bridge.mjs 失败", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (process.platform === "win32" && fs.existsSync(launch.entry)) {
    try {
      writeWindowsHookWrapper(launch);
    } catch (err) {
      sharedAppLogger.warn("hook-bridge", "同步 Windows hook-bridge.cmd 失败", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const enabled = registry.listPlugins().filter((s) => s.enabled).map((s) => `${s.id} (${s.rootDir})`).join(", ");
  const url = `http://${bindAddress}:${bound.port}`;
  const instanceId = crypto.randomUUID();
  const shouldWriteRuntime = options.writeRuntimeFile ?? preferredPort !== 0;

  if (shouldWriteRuntime) {
    writeRuntimeInfo(dataDir, {
      instanceId,
      pid: process.pid,
      bindAddress,
      port: bound.port,
      url,
      mcpEndpoint: `${url}/mcp`,
      startedAt: new Date().toISOString(),
    });
  }

  sharedAppLogger.info("server", "服务已启动", {
    instanceId,
    port: bound.port,
    url,
    version: formatProductDisplayVersion(),
  });
  console.log(`[api] Archive Server listening at ${url}`);
  console.log(`[api] Enabled sources: ${enabled || "none"}`);

  let closing: Promise<void> | undefined;
  const shutdown = () =>
    (closing ??= (async () => {
      if (shouldWriteRuntime) removeRuntimeInfo(dataDir, process.pid, instanceId);
      const stopped = new Promise<void>((resolve) => bound.server.close(() => resolve()));
      bound.mcpGateway.closeAllStreams();
      bound.server.closeAllConnections?.();
      await Promise.all([stopped, bound.shutdownSupervisors()]);
      await bound.mcpGateway.mailbox.drainExecutions();
      if (ownsRegistry) registry.pluginHost.dispose();
      sharedAppLogger.info("server", "服务已停止", { instanceId, port: bound.port });
      await sharedAppLogger.flush();
    })());

  return {
    server: bound.server,
    bindAddress,
    port: bound.port,
    url,
    instanceId,
    getRunningTaskCount: bound.getRunningTaskCount,
    shutdown,
  };
}

export function startArchiveServer(options: ArchiveHttpServerOptions = {}): http.Server {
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
    const enabled = registry.listPlugins().filter((s) => s.enabled).map((s) => `${s.id} (${s.rootDir})`).join(", ");
    console.log(`[api] Archive Server listening at http://${bindAddress}:${port}`);
    console.log(`[api] Enabled sources: ${enabled || "none"}`);
  });

  return server;
}

const isDirectEntry =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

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
