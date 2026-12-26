import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { createPluginToolbox, type ToolboxOptions } from "./plugin-toolbox";

/** 每个 Worker 只装载一份插件代码，在单一受控 Context 内直接运行。 */
export async function loadSandbox(code: string, options: ToolboxOptions, timeout: number) {
  const { ctx, dispose } = createPluginToolbox(options);
  const timers = new Map<number, NodeJS.Timeout>();
  let sequence = 0;

  const schedule = (fn: (...args: unknown[]) => void, delay = 0, ...args: unknown[]) => {
    const id = ++sequence;
    timers.set(id, setTimeout(() => {
      timers.delete(id);
      fn(...args);
    }, Number(delay) || 0));
    return id;
  };
  const cancel = (id: number) => {
    const handle = timers.get(id);
    if (handle) {
      clearTimeout(handle);
      timers.delete(id);
    }
  };

  const mod: { exports: Record<string, unknown> } = { exports: {} };
  const context = vm.createContext({
    module: mod,
    exports: mod.exports,
    atob,
    btoa,
    crypto: Object.freeze({ randomUUID }),
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Uint8Array,
    structuredClone,
    setTimeout: schedule,
    clearTimeout: cancel,
  }, {
    name: options.manifest.id,
    codeGeneration: { strings: false, wasm: false },
  });

  const script = new vm.Script(code, {
    filename: `${options.manifest.id}/main.js`,
  });
  script.runInContext(context, { timeout });

  async function runHook(name: string, args: unknown[]) {
    const exportsObj = mod.exports as Record<string, unknown>;
    const defaultObj = exportsObj.default as Record<string, unknown> | undefined;
    const hook = (exportsObj[name] ?? defaultObj?.[name]) as ((...callArgs: unknown[]) => unknown) | undefined;
    if (typeof hook !== "function") throw new Error(`插件缺少钩子 ${name}`);
    const firstArg = name === "resolveDefaultDir" ? ctx.envHints : ctx;
    return await hook(firstArg, ...args);
  }

  return {
    async invoke(name: string, args: unknown[]) {
      const first = await runHook(name, args);
      return first === undefined ? null : JSON.parse(JSON.stringify(first));
    },
    async invokeJson(name: string, args: unknown[]): Promise<string> {
      const first = await runHook(name, args);
      if (first === undefined) return "null";
      const serialized = JSON.stringify(first);
      return serialized === undefined ? "null" : serialized;
    },
    dispose() {
      for (const id of [...timers.keys()]) cancel(id);
      dispose();
    },
  };
}
