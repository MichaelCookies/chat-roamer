import { parentPort, workerData } from "node:worker_threads";
import { loadSandbox } from "./plugin-sandbox";

const port = parentPort!;
const { code, options, timeout, hasCli, hasConfig } = workerData;
let sequence = 0;
type Probe = { available: boolean; hint?: string };
type CliQueryRes = { ok: boolean; exitCode?: number | null; stdout: string; stderr: string; error?: string };
type Inspection = { exists: boolean; content?: string };
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
function privileged<T>(method: string, arg: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const rpc = ++sequence;
    pending.set(rpc, { resolve: value => resolve(value as T), reject });
    port.postMessage({ rpc, method, arg });
  });
}

try {
  const sandbox = await loadSandbox(code, {
    ...options,
    cli: hasCli ? {
      probeAvailable: name => privileged<Probe>("probeAvailable", name),
      queryCli: request => privileged<CliQueryRes>("queryCli", JSON.stringify(request)),
    } : undefined,
    config: hasConfig ? { inspectUserHomeFile: file => privileged<Inspection>("inspectUserHomeFile", file) } : undefined,
    log: (level, message) => port.postMessage({ level, message }),
  }, timeout);
  port.on("message", async ({ id, hook, args, rpc, result, error }) => {
    if (rpc) {
      const reply = pending.get(rpc);
      pending.delete(rpc);
      if (error) reply?.reject(new Error(error));
      else reply?.resolve(result);
      return;
    }
    if (!id) {
      sandbox.dispose();
      port.close();
      return;
    }
    try { port.postMessage({ id, json: await sandbox.invokeJson(hook, args) }); }
    catch (err) { port.postMessage({ id, error: String(err) }); }
  });
  port.postMessage({ id: 0 });
} catch (err) { port.postMessage({ id: 0, error: String(err) }); }
