import path from "node:path";
import { pathToFileURL } from "node:url";
import { parentPort, workerData } from "node:worker_threads";

const {
  serverEntry,
  clientDistDir,
  stdioEntryPath,
  dataDir,
  preferredPort,
  execPath,
  isPackaged,
  desktopAuthToken,
} = workerData;

process.env.ARCHIVE_DATA_DIR = dataDir;
process.env.ARCHIVE_CLIENT_DIR = clientDistDir;

let shutdownFn = null;
let taskPollTimer = null;
let lastRunningCount = -1;

async function boot() {
  const { startArchiveServerAsync } = await import(
    pathToFileURL(serverEntry).href
  );

  const bundledAssetOptions = {
    builtinPluginsDir: path.resolve(clientDistDir, "..", "plugins"),
    bundledThemesDir: path.resolve(clientDistDir, "..", "themes"),
    strictBundledThemes: true,
  };

  const stdioOptions = isPackaged
    ? {
        stdioCommand: execPath,
        stdioArgs: [stdioEntryPath],
        stdioEnv: {
          ELECTRON_RUN_AS_NODE: "1",
          ARCHIVE_DATA_DIR: dataDir,
        },
        ...bundledAssetOptions,
      }
    : bundledAssetOptions;

  const started = await startArchiveServerAsync({
    serveStatic: false,
    desktopAuthToken,
    clientDistDir,
    stdioEntryPath,
    ...stdioOptions,
    bindAddress: "127.0.0.1",
    port: preferredPort,
    fallbackToRandomPort: true,
    writeRuntimeFile: true,
  });

  shutdownFn = started.shutdown;
  const emitTaskCount = () => {
    const next = typeof started.getRunningTaskCount === "function" ? started.getRunningTaskCount() : 0;
    if (next !== lastRunningCount) {
      lastRunningCount = next;
      parentPort?.postMessage({ type: "task-count", count: next });
    }
  };
  taskPollTimer = setInterval(emitTaskCount, 750);
  taskPollTimer.unref();

  lastRunningCount = typeof started.getRunningTaskCount === "function" ? started.getRunningTaskCount() : 0;
  parentPort?.postMessage({
    type: "ready",
    url: started.url,
    port: started.port,
    instanceId: started.instanceId,
    runningCount: lastRunningCount,
  });
}

parentPort?.on("message", (msg) => {
  if (msg && msg.type === "shutdown") {
    if (taskPollTimer) {
      clearInterval(taskPollTimer);
      taskPollTimer = null;
    }
    Promise.resolve()
      .then(() => shutdownFn?.())
      .catch(() => undefined)
      .finally(() => {
        parentPort?.postMessage({ type: "shutdown-complete" });
      });
  }
});

boot().catch((err) => {
  const message = err instanceof Error ? err.stack || err.message : String(err);
  parentPort?.postMessage({ type: "error", error: message });
});
