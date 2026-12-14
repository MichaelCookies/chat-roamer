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
} = workerData;

process.env.ARCHIVE_DATA_DIR = dataDir;
process.env.ARCHIVE_CLIENT_DIR = clientDistDir;

let shutdownFn = null;

async function boot() {
  const { startArchiveServerAsync } = await import(
    pathToFileURL(serverEntry).href
  );

  const stdioOptions = isPackaged
    ? {
        stdioCommand: execPath,
        stdioArgs: [stdioEntryPath],
        stdioEnv: {
          ELECTRON_RUN_AS_NODE: "1",
          ARCHIVE_DATA_DIR: dataDir,
        },
      }
    : {};

  const started = await startArchiveServerAsync({
    serveStatic: true,
    clientDistDir,
    stdioEntryPath,
    ...stdioOptions,
    bindAddress: "127.0.0.1",
    port: preferredPort,
    fallbackToRandomPort: true,
    writeRuntimeFile: true,
  });

  shutdownFn = started.shutdown;
  parentPort?.postMessage({
    type: "ready",
    url: started.url,
    port: started.port,
  });
}

parentPort?.on("message", (msg) => {
  if (msg && msg.type === "shutdown") {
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
