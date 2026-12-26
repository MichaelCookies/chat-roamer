import { applyEdits, findNodeAtLocation, modify, parseTree, type JSONPath, type Node } from "jsonc-parser";
export const marker = "chat-roamer-mailbox";
export type Edit = { after: string; snippet: string; diff: string };
export type Action = "install" | "uninstall";
function isBridgeCommand(cmd: unknown): cmd is string {
  return typeof cmd === "string" && (cmd.includes("hook-bridge.mjs") || cmd.includes("hook-bridge.cmd")) && cmd.includes(marker);
}

function findBridgeCommand(node: unknown): string | undefined {
  if (isBridgeCommand(node)) return node;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findBridgeCommand(item);
      if (found) return found;
    }
    return undefined;
  }
  if (node && typeof node === "object") {
    for (const value of Object.values(node)) {
      const found = findBridgeCommand(value);
      if (found) return found;
    }
  }
  return undefined;
}

function checkKeys(node: Node) {
  if (node.type === "object") {
    const keys = node.children?.map((n) => n.children?.[0].value) ?? [];
    if (keys.length !== new Set(keys).size) throw new Error("配置包含重复的 JSON 键，无法安全合并");
  }
  node.children?.forEach(checkKeys);
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Hook 配置结构异常，已停止合并");
  return value as Record<string, unknown>;
}

function editJson(before: string, commandsByEvent: Record<string,string>, flat: boolean, action: Action): Edit {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  let text = before.trim() ? before.slice(bom.length) : "{}";
  const root = record(JSON.parse(text));
  checkKeys(parseTree(text)!);

  const key = flat ? marker : "hooks";
  const hooks = root[key] === undefined ? {} : record(root[key]);
  const events = { Stop: "stop", ...(flat ? { PreInvocation: "pre_invocation" } : { UserPromptSubmit: "user_prompt_submit" }) };
  const snippet: Record<string, unknown[]> = {};
  const changes: string[] = [];
  const patch = (location: JSONPath, value: unknown) => {
    // jsonc-parser 3.3.1 删除紧凑数组尾项会残留一个字符，按节点边界移除该项及前置逗号。
    const index = location.at(-1);
    if (value === undefined && typeof index === "number" && index > 0) {
      const parent = findNodeAtLocation(parseTree(text)!, location.slice(0, -1))!;
      const previous = parent.children![index - 1];
      const node = parent.children![index];
      text = text.slice(0, previous.offset + previous.length) + text.slice(node.offset + node.length);
    } else {
      text = applyEdits(text, modify(text, location, value, {}));
    }
  };
  for (const [name, event] of Object.entries(events)) {
    const command = { type: "command", command: commandsByEvent[event], timeout: 5 };
    const expected = flat ? command : { hooks: [command] };
    snippet[name] = [expected];
    const groups = hooks[name] === undefined ? [] : hooks[name];
    if (!Array.isArray(groups)) throw new Error(`${name} 必须是数组`);
    let present = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      const group = record(groups[i]);
      const commands = flat ? [group] : group.hooks;
      if (!Array.isArray(commands)) throw new Error(`${name} 的 hooks 必须是数组`);
      const location: JSONPath = [key, name, i];
      let remaining = commands.length;
      for (let j = commands.length - 1; j >= 0; j--) {
        const entry = record(commands[j]);
        const cmd = entry.command;
        if (entry.type !== "command" || !isBridgeCommand(cmd)) continue;
        if (action === "install" && !present) {
          present = true;
          if (cmd === command.command) continue;
          patch([...location, ...(flat ? [] : ["hooks", j]), "command"], command.command);
          changes.push(`- ${name} ${cmd}`, `+ ${name} ${command.command}`);
        } else {
          remaining--;
          patch(remaining > 0 ? [...location, "hooks", j] : location, undefined);
          changes.push(`- ${name} ${cmd}`);
        }
      }
    }
    if (!present && action === "install") {
      if (hooks[name] === undefined) patch([key, name], [expected]);
      else patch([key, name, -1], expected);
      changes.push(`+ ${name} ${JSON.stringify(expected)}`);
    } else if (action === "uninstall" && groups.length && JSON.parse(text)[key][name].length === 0) {
      patch([key, name], undefined);
    }
  }
  if (action === "uninstall" && changes.length && !Object.keys(JSON.parse(text)[key]).length) patch([key], undefined);
  JSON.parse(text);
  return { after: changes.length ? bom + text : before, snippet: JSON.stringify({ [key]: snippet }, null, 2), diff: changes.join("\n") };
}

export const MCP_SERVER_KEY = "chat-roamer";
const OWNED_MCP_TOP_KEYS = new Set(["type", "command", "args", "url", "serverUrl", "env"]);
const OWNED_MCP_ENV_KEYS = new Set(["ARCHIVE_DATA_DIR", "ELECTRON_RUN_AS_NODE", "ARCHIVE_RELOAD_NONCE"]);

export interface McpStdioSpec {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

export interface McpConnectTarget {
  endpoint?: string;
  stdio?: McpStdioSpec;
  reloadNonce?: string;
  clearDisabled?: boolean;
}

function mergeMcpEnv(
  existingEnvRaw: unknown,
  targetEnv: Record<string, string> | undefined,
  reloadNonce?: string,
): Record<string, string> | undefined {
  const preservedUserEnv: Record<string, string> = {};
  let existingNonce: string | undefined;
  if (existingEnvRaw && typeof existingEnvRaw === "object" && !Array.isArray(existingEnvRaw)) {
    for (const [k, v] of Object.entries(existingEnvRaw as Record<string, unknown>)) {
      if (typeof v !== "string") continue;
      if (k === "ARCHIVE_RELOAD_NONCE") {
        existingNonce = v;
        continue;
      }
      if (!OWNED_MCP_ENV_KEYS.has(k)) {
        preservedUserEnv[k] = v;
      }
    }
  }
  const merged: Record<string, string> = {
    ...preservedUserEnv,
    ...(targetEnv ?? {}),
  };
  const effectiveNonce = reloadNonce ?? existingNonce;
  if (effectiveNonce) {
    merged.ARCHIVE_RELOAD_NONCE = effectiveNonce;
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function buildJsonMcpServerValue(
  typed: boolean,
  target: McpConnectTarget,
  existingEntry?: Record<string, unknown>,
): Record<string, unknown> {
  const preserved: Record<string, unknown> = {};
  if (existingEntry) {
    for (const [k, v] of Object.entries(existingEntry)) {
      if (OWNED_MCP_TOP_KEYS.has(k)) continue;
      if (target.clearDisabled && (k === "disabled" || k === "enabled")) continue;
      preserved[k] = v;
    }
  }
  if (target.stdio) {
    const env = mergeMcpEnv(existingEntry?.env, target.stdio.env, target.reloadNonce);
    return {
      ...preserved,
      ...(typed ? { type: "stdio" } : {}),
      command: target.stdio.command,
      args: [...target.stdio.args],
      ...(env ? { env } : {}),
    };
  }
  return {
    ...preserved,
    ...(typed ? { type: "http", url: target.endpoint } : { url: target.endpoint }),
  };
}

function editJsonMcpServer(before: string, typed: boolean, target: McpConnectTarget, action: Action): string {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  let text = before.trim() ? before.slice(bom.length) : "{}";
  const root = record(JSON.parse(text));
  checkKeys(parseTree(text)!);
  const existingServers = root.mcpServers !== undefined ? record(root.mcpServers) : undefined;
  const rawExisting = existingServers?.[MCP_SERVER_KEY];
  const existingEntry =
    rawExisting && typeof rawExisting === "object" && !Array.isArray(rawExisting)
      ? (rawExisting as Record<string, unknown>)
      : undefined;
  const value = action === "install"
    ? buildJsonMcpServerValue(typed, target, existingEntry)
    : undefined;
  if (action === "uninstall" && (!existingServers || existingServers[MCP_SERVER_KEY] === undefined)) {
    return before;
  }
  if (action === "install" && existingEntry && JSON.stringify(existingEntry) === JSON.stringify(value)) {
    return before;
  }
  text = applyEdits(text, modify(text, ["mcpServers", MCP_SERVER_KEY], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  JSON.parse(text);
  return bom + text;
}


export interface ConfigInput {
  action: Action;
  scope: "global" | "workspace";
  files: Array<{ relPath: string; before: string }>;
  commands: Record<string, string>;
  endpoint?: string;
  stdio?: McpStdioSpec;
  reloadNonce?: string;
  clearDisabled?: boolean;
}
interface Format {
  typed?: boolean;
  flat?: boolean;
  feature?: (before: string, action: Action) => Edit;
  mcp?: (before: string, target: McpConnectTarget, action: Action) => string;
  parse?: (text: string) => Record<string, unknown>;
  enabled?: (config: Record<string, unknown>) => boolean;
}

// 只在插件内编辑字符串，所有相对路径和命令均由宿主根据清单提供。
export function configHooks(format: Format) {
  function plan(ctx: PluginContext, input: ConfigInput) {
    const paths = ctx.manifest.configFiles!;
    const hasMcpTarget = Boolean(input.stdio || input.endpoint);
    return input.files.map(({ relPath, before }) => {
      let edit: Edit = { after: before, snippet: "", diff: "" };
      try {
        if (relPath === paths[input.scope]) edit = editJson(before, input.commands, !!format.flat, input.action);
        if (relPath === paths.featureFile && format.feature && input.commands.stop) edit = format.feature(before, input.action);
        if (relPath === paths.mcp && hasMcpTarget) {
          const target: McpConnectTarget = {
            endpoint: input.endpoint,
            stdio: input.stdio,
            reloadNonce: input.reloadNonce,
            clearDisabled: input.clearDisabled,
          };
          edit.after = format.mcp ? format.mcp(edit.after, target, input.action)
            : editJsonMcpServer(edit.after, !!format.typed, target, input.action);
        }
        return { relPath, afterText: edit.after, snippet: edit.snippet, diff: edit.diff };
      } catch (error) {
        const reason = error instanceof SyntaxError ? (relPath.endsWith(".toml") ? "TOML 格式无效" : "JSON 格式无效") : String(error);
        throw new Error(`${relPath}：${reason}`);
      }
    });
  }
  function inspectClient(ctx: PluginContext, files: Record<string, string>) {
    const paths = ctx.manifest.configFiles!;
    function readWithDiag(rel: string, parse = JSON.parse): { data: Record<string, unknown>; error?: string } {
      const raw = (files[rel] ?? "").replace(/^\uFEFF/, "");
      if (!raw.trim()) return { data: {} };
      try {
        return { data: record(parse(raw)) };
      } catch (err) {
        return {
          data: {},
          error: `${rel} 解析失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
    const hooksParsed = readWithDiag(paths.global);
    const configParsed = readWithDiag(paths.mcp, format.parse);
    const hooks = hooksParsed.data;
    const config = configParsed.data;
    const enabled = format.enabled?.(config) ?? true;
    const configuredHookCommand = enabled
      ? findBridgeCommand(hooks[format.flat ? marker : "hooks"] ?? {})
      : undefined;
    const hookConnected = enabled && Boolean(configuredHookCommand);
    const servers = config[format.mcp ? "mcp_servers" : "mcpServers"] as
      | Record<string, { url?: unknown; serverUrl?: unknown; command?: unknown; args?: unknown; env?: unknown; disabled?: unknown; enabled?: unknown }>
      | undefined;
    const serverEntry = servers?.[MCP_SERVER_KEY];
    const clientDisabled =
      serverEntry !== undefined &&
      (serverEntry.disabled === true || serverEntry.enabled === false);
    const url =
      typeof serverEntry?.url === "string" && serverEntry.url.trim()
        ? serverEntry.url.trim()
        : typeof serverEntry?.serverUrl === "string" && serverEntry.serverUrl.trim()
          ? serverEntry.serverUrl.trim()
          : undefined;
    const command =
      typeof serverEntry?.command === "string" && serverEntry.command.trim() ? serverEntry.command.trim() : undefined;
    const args = Array.isArray(serverEntry?.args)
      ? serverEntry.args.filter((item): item is string => typeof item === "string")
      : undefined;
    const envEntries =
      serverEntry?.env && typeof serverEntry.env === "object" && !Array.isArray(serverEntry.env)
        ? Object.entries(serverEntry.env as Record<string, unknown>).filter(([, v]) => typeof v === "string")
        : [];
    const env = envEntries.length > 0 ? Object.fromEntries(envEntries as Array<[string, string]>) : undefined;
    const configuredStdio: McpStdioSpec | undefined = command
      ? { command, args: args ?? [], ...(env ? { env } : {}) }
      : undefined;
    const configuredTransport: "stdio" | "http" | undefined = configuredStdio ? "stdio" : url ? "http" : undefined;
    const configuredEndpoint = configuredStdio ? "stdio" : url;
    const mcpConnected = Boolean(configuredEndpoint);
    return {
      harness: ctx.pluginId,
      hookConnected,
      mcpConnected,
      connected: hookConnected && mcpConnected && !clientDisabled,
      clientDisabled: clientDisabled || undefined,
      hookParseError: hooksParsed.error,
      configParseError: configParsed.error,
      configuredEndpoint,
      configuredTransport,
      configuredStdio,
      configuredHookCommand,
    };
  }
  return { planHooks: plan, planClientConnect: plan, inspectClient };
}
