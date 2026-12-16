import vm from "node:vm";
import { randomUUID } from "node:crypto";
import { createPluginToolbox, type ToolboxOptions } from "./plugin-toolbox";

// 在上下文内创建全部包装器。只在闭包中保存宿主桥，参数和返回值仅传原始值，
// 不把宿主函数、Promise、异常、定时器句柄或对象原型暴露给插件。
function bootstrap(
  data: string,
  builtin: (op: string, args: string) => string,
  request: (op: string, args: string, done: (error: string, result: string) => void) => void,
  schedule: (callback: () => void, delay: number) => number,
  cancel: (id: number) => void,
) {
  const { parse, stringify } = JSON;
  const { info, methods } = parse(data);
  const call = (op: string, ...args: unknown[]) => {
    const result = parse(builtin(op, stringify(args)));
    if (result.error) throw new Error(result.error);
    return result.value;
  };
  const ctx = Object.assign(Object.create(null), info);
  for (const method of methods as string[]) {
    const keys = method.split(":");
    const key = keys.pop()!;
    let target = ctx;
    for (const part of keys) target = target[part] ??= Object.create(null);
    const invoke = (...args: unknown[]) => new Promise((resolve, reject) => {
      request(method, stringify(args), (error, result) => {
        if (error) { reject(new Error(error)); return; }
        if (key === "readText") resolve(result);
        else if (key === "readBytes") {
          const bytes = new Uint8Array(result.length);
          for (let i = 0; i < bytes.length; i++) bytes[i] = result.charCodeAt(i);
          resolve(bytes);
        } else resolve(parse(result));
      });
    });
    target[key] = invoke;
  }
  const mod = { exports: {} };
  Object.assign(globalThis, {
    module: mod, exports: mod.exports,
    atob: (s: string) => call("atob", String(s)), btoa: (s: string) => call("btoa", String(s)),
    crypto: Object.freeze({ randomUUID: () => call("uuid") }),
    TextEncoder: class {
      encode(s = "") { return Uint8Array.from(call("encode", String(s))); }
    },
    TextDecoder: class {
      constructor(private encoding = "utf-8", private options = {}) {}
      decode(bytes: Uint8Array = new Uint8Array()) {
        let binary = "";
        for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return call("decode", binary, this.encoding, this.options);
      }
    },
    URL: class {
      declare href: string;
      declare search: string;
      constructor(url: string, base?: string) { Object.assign(this, call("url", String(url), base)); }
      toString() { return this.href; }
      get searchParams() { return new URLSearchParams(this.search); }
    },
    URLSearchParams: class {
      private pairs: string[][];
      constructor(input: string) { this.pairs = call("params", input); }
      get(name: string) { return this.pairs.find(([key]) => key === name)?.[1] ?? null; }
      getAll(name: string) { return this.pairs.filter(([key]) => key === name).map(([, v]) => v); }
      has(name: string) { return this.pairs.some(([key]) => key === name); }
      entries() { return this.pairs.values(); }
      [Symbol.iterator]() { return this.entries(); }
      toString() { return call("query", this.pairs); }
    },
    structuredClone: (value: unknown) => parse(stringify(value)),
    setTimeout: (fn: (...args: unknown[]) => void, delay: number, ...args: unknown[]) =>
      schedule(() => fn(...args), Number(delay) || 0),
    clearTimeout: (id: number) => cancel(Number(id)),
  });
  return async (esm: unknown, name: string, payload: string) => {
    const hooks = (esm ?? mod.exports) as Record<string, (...args: unknown[]) => unknown>;
    const hook = hooks[name] ?? (hooks.default as unknown as typeof hooks)?.[name];
    if (typeof hook !== "function") throw new Error(`插件缺少钩子 ${name}`);
    const args = parse(payload);
    return stringify(await hook(name === "resolveDefaultDir" ? ctx.envHints : ctx, ...args)) ?? "null";
  };
}

const denied = "沙箱插件禁止动态加载外部模块";
function builtin(op: string, payload: string): string {
  try {
    const [arg, second, third] = JSON.parse(payload);
    let value;
    switch (op) {
      case "uuid": value = randomUUID(); break;
      case "atob": value = atob(arg); break;
      case "btoa": value = btoa(arg); break;
      case "encode": value = Array.from(new TextEncoder().encode(arg)); break;
      case "decode": value = new TextDecoder(second, third).decode(Buffer.from(arg, "latin1")); break;
      case "params": value = [...new URLSearchParams(arg)]; break;
      case "query": value = new URLSearchParams(arg).toString(); break;
      case "url": {
        const url = new URL(arg, second ?? undefined);
        const { href, origin, protocol, username, password, host, hostname, port, pathname, search, hash } = url;
        value = { href, origin, protocol, username, password, host, hostname, port, pathname, search, hash };
        break;
      }
      default: throw new Error("不支持的操作");
    }
    return JSON.stringify({ value });
  } catch { return '{"error":"无效的参数"}'; }
}

/** 每个 Worker 只装载一份插件代码。所有同步执行与异步续体均受外层 Worker 截止时间约束。 */
export async function loadSandbox(code: string, options: ToolboxOptions, timeout: number) {
  const { ctx, dispose } = createPluginToolbox(options);
  const { fs, sqlite, extraRoots, searchIndex, cli, config, log, ...info } = ctx;
  // 明确列出可调用方法，不能按不可信键遍历宿主对象或访问原型。
  const methods = {
    log,
    "searchIndex.upsertDocuments": searchIndex?.upsertDocuments.bind(searchIndex),
    "searchIndex.removeMissingIds": searchIndex?.removeMissingIds.bind(searchIndex),
    "searchIndex.search": searchIndex?.search.bind(searchIndex),
    "cli.probeAvailable": cli?.probeAvailable.bind(cli),
    "cli.queryCli": cli?.queryCli?.bind(cli),
    "config.inspectUserHomeFile": config?.inspectUserHomeFile.bind(config),
  };
  const routes = new Map<string, Function>();
  for (const [key, fn] of Object.entries(methods)) if (fn) routes.set(key.replace(".", ":"), fn);
  function mount(prefix: string, files: typeof fs, database: typeof sqlite) {
    if (files) for (const key of ["stat", "entries", "readdir", "readText", "readBytes", "readTailLines"] as const)
      routes.set(`${prefix}fs:${key}`, files[key]);
    if (database) for (const key of ["queryReadOnly", "beginWatch", "endWatch"] as const)
      routes.set(`${prefix}sqlite:${key}`, database[key]);
  }
  mount("", fs, sqlite);
  for (const [name, root] of Object.entries(extraRoots ?? {})) mount(`extraRoots:${name}:`, root.fs, root.sqlite);
  const timers = new Map<number, NodeJS.Timeout>();
  let sequence = 0;
  const schedule = (callback: () => void, delay: number) => {
    const id = ++sequence;
    timers.set(id, setTimeout(() => { timers.delete(id); callback(); }, delay));
    return id;
  };
  const cancel = (id: number) => { clearTimeout(timers.get(id)); timers.delete(id); };
  const request = (op: string, args: string, done: (error: string, result: string) => void) => {
    void Promise.resolve().then(async () => {
      const fn = routes.get(op);
      if (!fn || typeof args !== "string") throw new Error("能力未授权");
      const value = await Reflect.apply(fn, undefined, JSON.parse(args));
      // 大文件按原始字符串传入，避免构造与每字节等长的数字数组或转义整份 JSON。
      if (op.endsWith(":readText") && typeof value === "string") return value;
      if (op.endsWith(":readBytes") && value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString("latin1");
      return JSON.stringify(value, (_, v) => v instanceof Uint8Array ? Array.from(v) : v) ?? "null";
    }).then(value => done("", value), err => done(String(err.message || "工具调用失败"), ""));
  };
  const context = vm.createContext(vm.constants.DONT_CONTEXTIFY, {
    name: options.manifest.id, codeGeneration: { strings: false, wasm: false },
  });
  const initialize: typeof bootstrap = vm.runInContext(`(${bootstrap.toString()})`, context);
  const invoke = initialize(JSON.stringify({ info, methods: [...routes.keys()] }), builtin, request, schedule, cancel);
  const blockImport = () => { throw vm.runInContext(`new Error(${JSON.stringify(denied)})`, context); };
  const filename = `${options.manifest.id}/main.js`;
  let esm: object | undefined;
  let script: vm.Script | undefined;
  try {
    script = new vm.Script(code, { filename, importModuleDynamically: blockImport });
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    const mod = new vm.SourceTextModule(code, { identifier: filename, context, importModuleDynamically: blockImport });
    await mod.link(blockImport);
    await mod.evaluate({ timeout });
    esm = mod.namespace;
  }
  script?.runInContext(context, { timeout });
  return {
    async invoke(name: string, args: unknown[]) { return JSON.parse(await invoke(esm, name, JSON.stringify(args))); },
    dispose() {
      for (const id of timers.keys()) cancel(id);
      routes.clear();
      dispose();
    },
  };
}
