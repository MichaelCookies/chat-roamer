import { isUtf8 } from "node:buffer";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { applyEdits, findNodeAtLocation, modify, parseTree, type JSONPath, type Node } from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import type { ClientConnectionStatus, Harness, HookPreview } from "../shared/types";
import { harness } from "./mailbox";

const marker = "chat-roamer-mailbox";
type Edit = { after: string; snippet: string; diff: string };
type Action = "install" | "uninstall";
export interface BridgeLaunch { executable: string; entry: string; dataDir: string; electron: boolean }

const WINDOWS_UNSAFE_ARG_RE = /[\r\n"%$`!&|^<>]/;

export function windowsHookWrapperPath(dataDir: string): string {
  return path.join(path.resolve(dataDir), "hook-bridge.cmd");
}

function assertSafeBridgeArgs(args: string[]) {
  if (args.some((s) => WINDOWS_UNSAFE_ARG_RE.test(s))) {
    throw new Error("运行路径包含命令行特殊字符，请更换安装目录");
  }
}

export function writeWindowsHookWrapper(launch: BridgeLaunch): string {
  if (process.platform !== "win32") return "";
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  const exe = path.win32.resolve(launch.executable);
  const entry = path.win32.resolve(launch.entry);
  const dataDir = path.win32.resolve(launch.dataDir);
  assertSafeBridgeArgs([exe, entry, dataDir, wrapper]);
  const lines = ["@echo off", "chcp 65001 >nul"];
  if (launch.electron) lines.push('set "ELECTRON_RUN_AS_NODE=1"');
  lines.push(`"${exe}" "${entry}" "--data-dir=${dataDir}" %*`, "");
  fs.mkdirSync(path.dirname(wrapper), { recursive: true });
  const tmp = `${wrapper}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, lines.join("\r\n"), "utf8");
    fs.renameSync(tmp, wrapper);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
  return wrapper;
}

function isBridgeCommand(cmd: unknown): cmd is string {
  return typeof cmd === "string" && (cmd.includes("hook-bridge.mjs") || cmd.includes("hook-bridge.cmd")) && cmd.includes(marker);
}

function bridgeCommand(launch: BridgeLaunch, client: Harness, event: string) {
  const args = [launch.executable, launch.entry, `--data-dir=${launch.dataDir}`, `--${marker}`, `--harness=${client}`, `--event=${event}`];
  const single = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  if (process.platform !== "win32") return (launch.electron ? "ELECTRON_RUN_AS_NODE=1 " : "") + args.map(single).join(" ");
  const wrapper = windowsHookWrapperPath(launch.dataDir);
  assertSafeBridgeArgs([...args, wrapper]);
  return `cmd.exe /d /c "${wrapper}" --${marker} --harness=${client} --event=${event}`;
}

function checkKeys(node: Node) {
  if (node.type === "object") {
    const keys = node.children?.map((n) => n.children?.[0].value) ?? [];
    if (keys.length !== new Set(keys).size) throw new Error("配置包含重复的 JSON 键，无法安全合并");
  }
  node.children?.forEach(checkKeys);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Hook 配置结构异常，已停止合并");
  return value as Record<string, unknown>;
}

function editJson(before: string, launch: BridgeLaunch, client: Harness, action: Action): Edit {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  let text = before.trim() ? before.slice(bom.length) : "{}";
  const root = record(JSON.parse(text));
  checkKeys(parseTree(text)!);
  const agy = client === "antigravity";
  const key = agy ? marker : "hooks";
  const hooks = root[key] === undefined ? {} : record(root[key]);
  const events = { Stop: "stop", ...(agy ? { PreInvocation: "pre_invocation" } : { UserPromptSubmit: "user_prompt_submit" }) };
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
    const command = { type: "command", command: bridgeCommand(launch, client, event), timeout: 5 };
    const expected = agy ? command : { hooks: [command] };
    snippet[name] = [expected];
    const groups = hooks[name] === undefined ? [] : hooks[name];
    if (!Array.isArray(groups)) throw new Error(`${name} 必须是数组`);
    let present = false;
    for (let i = groups.length - 1; i >= 0; i--) {
      const group = record(groups[i]);
      const commands = agy ? [group] : group.hooks;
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
          patch([...location, ...(agy ? [] : ["hooks", j]), "command"], command.command);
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

// 优先沿用已有的 features.hooks，旧版沿用 codex_hooks。通过标记区分原有 true、原有 false、新键及新表。
function editToml(before: string, action: Action): Edit {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  const raw = before.slice(bom.length);
  const parsed = parseToml(raw);
  const original = parsed.features === undefined ? {} : record(parsed.features);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  if (original.hooks !== undefined && original.codex_hooks !== undefined) {
    throw new Error("配置中同时存在 hooks 和 codex_hooks，请先核对两个开关");
  }
  const feature = original.hooks !== undefined ? "hooks" : "codex_hooks";
  const snippet = `[features]\n${feature} = true`;
  const unchanged = { after: before, diff: "", snippet };
  const enabled = original[feature];
  const lines = raw.split(eol);
  const table = lines.findIndex((s) => /^\s*\[\s*features\s*\]\s*(?:#.*)?$/.test(s));
  let index = -1;
  if (table >= 0) {
    for (let i = table + 1; i < lines.length && !/^\s*\[/.test(lines[i]); i++) {
      if (/^\s*(codex_hooks|hooks)\s*=\s*(?:true|false)\s*(?:#.*)?$/.exec(lines[i])?.[1] === feature) { index = i; break; }
    }
  }
  const tag = ` # ${marker}:`;
  const previous = lines[index];
  const expected = { ...parsed, features: { ...original } } as Record<string, unknown>;
  const features = record(expected.features);
  if (action === "install") {
    if (enabled === true) return unchanged;
    if (enabled !== undefined && (index < 0 || enabled !== false)) throw new Error("无法安全定位 Hook 开关，请手动合并片段");
    if (index >= 0) lines[index] = previous.replace(/(=\s*)false/, "$1true") + tag + "false";
    else if (table >= 0) lines.splice(table + 1, 0, "codex_hooks = true" + tag + "key");
    else {
      if (parsed.features !== undefined) throw new Error("features 使用了非标准表声明，请手动合并片段");
      const separator = raw && !raw.endsWith(eol) ? eol : "";
      lines.splice(0, lines.length, raw + separator + "[features]" + tag + (separator ? "append" : "table"), "codex_hooks = true" + tag + "key", "");
    }
    features[feature] = true;
  } else {
    if (enabled !== true || index < 0) return unchanged;
    if (previous.endsWith(tag + "false")) {
      lines[index] = previous.slice(0, -(tag + "false").length).replace(/(=\s*)true/, "$1false");
      features[feature] = false;
    } else if (previous === "codex_hooks = true" + tag + "key") {
      lines.splice(index, 1);
      delete features[feature];
      const appended = lines[table] === "[features]" + tag + "append";
      if (appended || lines[table] === "[features]" + tag + "table") {
        if (Object.keys(features).length) lines[table] = "[features]";
        else {
          delete expected.features;
          lines.splice(table, 1);
          if (appended && lines.at(-1) === "" && table === lines.length - 1) lines.pop();
        }
      }
    } else return unchanged;
  }
  const after = lines.join(eol);
  if (!isDeepStrictEqual(parseToml(after), expected)) throw new Error("TOML 修改会影响其他配置，已停止写入");
  const diff = [enabled !== undefined ? `- ${feature} = ${enabled}` : "", features[feature] !== undefined ? `+ ${feature} = ${features[feature]}` : ""].filter(Boolean).join("\n");
  return { after: bom + after, snippet, diff: "[features]\n" + diff };
}

type Scope = "global" | "workspace";
const MAX_CONFIG_BYTES = 4 * 1024 * 1024;
const mcpPaths: Record<Harness, string> = {
  codex: ".codex/config.toml",
  claude: ".claude.json",
  antigravity: ".gemini/config/mcp_config.json",
};
const hookPaths: Record<Harness, Record<Scope, string>> = {
  codex: { global: ".codex/hooks.json", workspace: ".codex/hooks.json" },
  claude: { global: ".claude/settings.json", workspace: ".claude/settings.local.json" },
  antigravity: { global: ".gemini/config/hooks.json", workspace: ".agents/hooks.json" },
};

function configRoot(mode: Scope, workspace: unknown, home: string) {
  const base = mode === "global" ? home : workspace;
  if (typeof base !== "string" || !path.isAbsolute(base) || /(^|[\\/])\.\.([\\/]|$)/.test(base) ||
      (process.platform === "win32" && (!/^[a-z]:[\\/]/i.test(base) || base.slice(2).includes(":")))) {
    throw new Error("请指定已存在的本机绝对路径");
  }
  const stat = fs.lstatSync(base, { throwIfNoEntry: false });
  if (!stat) throw new Error("配置根目录不存在");
  if (mode === "workspace" && stat.isSymbolicLink()) throw new Error("拒绝使用链接作为工作区目录");
  const root = fs.realpathSync.native(base);
  if (!fs.statSync(root).isDirectory() || root === path.parse(root).root ||
      (mode === "workspace" && path.relative(root, home) === "")) throw new Error("配置根目录无效，请检查作用域");
  return root;
}

function fileId(stat: fs.BigIntStats) {
  return `${stat.dev}:${stat.ino}`;
}

function sameFileId(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return a === b;
  if (a === b) return true;
  if (process.platform !== "win32") return false;
  const [devA, inoA] = a.split(":");
  const [devB, inoB] = b.split(":");
  return inoA !== undefined && inoA === inoB && (devA === "0" || devB === "0");
}

// 每层都从已经验证过的真实目录继续解析，包括尚未创建文件的父目录。
function resolveSafeConfigTarget(root: string, relativeParts: string[], mode: Scope) {
  const relative = relativeParts.join("/");
  let writeFile = root;
  let identity: string | undefined;
  let preserveInode = false;
  for (const [i, part] of relativeParts.entries()) {
    const candidate = path.join(writeFile, part);
    const stat = fs.lstatSync(candidate, { throwIfNoEntry: false, bigint: true });
    if (!stat) {
      writeFile = path.join(candidate, ...relativeParts.slice(i + 1));
      break;
    }
    if (mode === "workspace" && stat.isSymbolicLink()) {
      throw new Error(`${relative}：拒绝工作区符号链接或目录联接（${part}）`);
    }
    try {
      writeFile = fs.realpathSync.native(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (stat.isSymbolicLink() && (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP")) {
        throw new Error(`${relative}：${part} 是悬空符号链接或存在循环引用`);
      }
      throw new Error(`${relative}：无法解析 ${part} 的真实路径（${code}）`);
    }
    if (mode === "workspace" && path.relative(candidate, writeFile)) {
      throw new Error(`${relative}：拒绝工作区路径重定向（${part}）`);
    }
    const rel = path.relative(root, writeFile);
    if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error(`${relative}：拒绝指向用户主目录外的链接（${part}）`);
    }
    const real = fs.lstatSync(writeFile, { bigint: true });
    if (i < relativeParts.length - 1) {
      if (!real.isDirectory()) throw new Error(`${relative}：${part} 应为目录`);
      continue;
    }
    if (!real.isFile()) throw new Error(`${relative}：目标必须是普通文件`);
    if (real.size > MAX_CONFIG_BYTES) throw new Error(`${relative}：文件超过 4 MB`);
    preserveInode = real.nlink > 1n;
    if (mode === "workspace" && preserveInode) throw new Error(`${relative}：拒绝工作区硬链接`);
    identity = fileId(real);
  }
  return { root, relative, mode, writeFile, identity, preserveInode };
}

type ConfigTarget = ReturnType<typeof resolveSafeConfigTarget>;
type ConfigPlan = ConfigTarget & { before: string; after: string };

function changedError(target: ConfigTarget) {
  return new Error(`${target.relative}：配置内容或链接已变化，请重新预览`);
}

function verifyTarget(target: ConfigTarget) {
  const current = resolveSafeConfigTarget(target.root, target.relative.split("/"), target.mode);
  if (target.writeFile !== current.writeFile || !sameFileId(target.identity, current.identity) ||
      target.preserveInode !== current.preserveInode) throw changedError(target);
}

function readDescriptor(target: ConfigTarget, fd: number): string {
  const stat = fs.fstatSync(fd, { bigint: true });
  if (!stat.isFile() || !sameFileId(fileId(stat), target.identity) || (stat.nlink > 1n) !== target.preserveInode) {
    throw changedError(target);
  }
  if (stat.size > MAX_CONFIG_BYTES) throw new Error(`${target.relative}：文件超过 4 MB`);
  const bytes = fs.readFileSync(fd);
  if (!isUtf8(bytes)) throw new Error(`${target.relative}：文件不是有效的 UTF-8`);
  return bytes.toString("utf8");
}

function readConfig(target: ConfigTarget): string {
  if (!target.identity) return "";
  const fd = fs.openSync(target.writeFile, "r");
  try { return readDescriptor(target, fd); }
  finally { fs.closeSync(fd); }
}

function planConfig(root: string, relative: string, mode: Scope): ConfigPlan {
  const target = resolveSafeConfigTarget(root, relative.split("/"), mode);
  const before = readConfig(target);
  return { ...target, before, after: before };
}

function mergeConfig<T>(relative: string, edit: () => T): T {
  try { return edit(); }
  catch (err) {
    const reason = err instanceof SyntaxError
      ? `${relative.endsWith(".toml") ? "TOML" : "JSON"} 格式无效`
      : err instanceof Error ? err.message : String(err);
    throw new Error(`${relative}：${reason}`);
  }
}

function planHooks(client: Harness, launch: BridgeLaunch, action: Action, root: string, mode: Scope) {
  const paths = [hookPaths[client][mode]];
  if (client === "codex" && mode === "global") paths.push(mcpPaths.codex);
  return paths.map((relative) => {
    const plan = planConfig(root, relative, mode);
    const edit = mergeConfig(relative, () => relative.endsWith(".toml")
      ? editToml(plan.before, action) : editJson(plan.before, launch, client, action));
    return { ...plan, ...edit };
  });
}

// 硬链接共享同一个文件。写入和恢复都固定在同一描述符上，短写时继续写完。
function overwriteInPlace(fd: number, text: string) {
  const bytes = Buffer.from(text);
  let offset = 0;
  while (offset < bytes.length) {
    const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
    if (written === 0) throw new Error("原地写入未完成");
    offset += written;
  }
  fs.ftruncateSync(fd, bytes.length);
  fs.fsyncSync(fd);
}

function commitConfigFile(plan: ConfigPlan): string {
  const { writeFile, before, after } = plan;
  verifyTarget(plan);
  if (plan.preserveInode) {
    const fd = fs.openSync(writeFile, "r+");
    try {
      if (readDescriptor(plan, fd) !== before) throw changedError(plan);
      try {
        overwriteInPlace(fd, after);
      } catch (err) {
        // 当前文件可能仅写了一部分，此时尚未进入外层的已提交列表。
        try {
          overwriteInPlace(fd, before);
        } catch (restoreError) {
          throw new Error(`${plan.relative}：原地写入失败，未能恢复原文，请核对同目录备份`, { cause: restoreError });
        }
        throw err;
      }
      return plan.identity!;
    } finally { fs.closeSync(fd); }
  }
  const tmp = `${writeFile}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    let identity: string;
    try {
      fs.writeFileSync(fd, after);
      identity = fileId(fs.fstatSync(fd, { bigint: true }));
    } finally { fs.closeSync(fd); }
    verifyTarget(plan);
    if (readConfig(plan) !== before) throw changedError(plan);
    fs.renameSync(tmp, writeFile);
    return identity;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

function commitPlans(plans: ConfigPlan[]) {
  for (const [i, p] of plans.entries()) {
    verifyTarget(p);
    if (Buffer.byteLength(p.after) > MAX_CONFIG_BYTES) throw new Error(`${p.relative}：合并后的文件超过 4 MB`);
    if (plans.slice(0, i).some((other) => other.writeFile === p.writeFile ||
        (p.identity && sameFileId(other.identity, p.identity) &&
          path.parse(other.writeFile).root.toLowerCase() === path.parse(p.writeFile).root.toLowerCase()))) {
      throw new Error(`${p.relative}：多个配置路径指向同一文件，拒绝重复写入`);
    }
  }
  const changed = plans.filter((p) => p.before !== p.after);
  const backups = new Map<string, string>();
  // 先完成整批预检和备份，再替换任何配置文件。
  for (const p of changed) {
    if (!p.identity) {
      verifyTarget(p);
      fs.mkdirSync(path.dirname(p.writeFile), { recursive: true });
    }
    verifyTarget(p);
    if (readConfig(p) !== p.before) throw changedError(p);
    if (p.identity) {
      const backup = `${p.writeFile}.chat-roamer.${Date.now()}-${randomUUID()}.bak`;
      fs.writeFileSync(backup, p.before, { flag: "wx", mode: 0o600 });
      backups.set(p.relative, backup);
    }
  }
  const committed: Array<{ plan: ConfigPlan; identity: string }> = [];
  try {
    for (const plan of changed) {
      const identity = commitConfigFile(plan);
      committed.push({ plan, identity });
    }
  } catch (err) {
    const failures: string[] = [];
    for (const { plan, identity } of committed.reverse()) {
      const reverse = { ...plan, identity, before: plan.after, after: plan.before };
      try {
        if (plan.identity) commitConfigFile(reverse);
        else {
          verifyTarget(reverse);
          if (readConfig(reverse) !== reverse.before) throw changedError(reverse);
          fs.unlinkSync(reverse.writeFile);
        }
      } catch { failures.push(plan.relative); }
    }
    if (failures.length) throw new Error(`提交失败，以下文件未能自动恢复，请核对备份：${failures.join("、")}`, { cause: err });
    throw err;
  }
  return backups;
}

const MCP_SERVER_KEY = "chat-roamer";

function editJsonMcpServer(before: string, client: "claude" | "antigravity", endpoint: string, action: Action): string {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  let text = before.trim() ? before.slice(bom.length) : "{}";
  const root = record(JSON.parse(text));
  checkKeys(parseTree(text)!);
  if (root.mcpServers !== undefined) record(root.mcpServers);
  const value = action === "install"
    ? (client === "claude" ? { type: "http", url: endpoint } : { url: endpoint })
    : undefined;
  if (action === "uninstall" && (!root.mcpServers || record(root.mcpServers)[MCP_SERVER_KEY] === undefined)) {
    return before;
  }
  text = applyEdits(text, modify(text, ["mcpServers", MCP_SERVER_KEY], value, { formattingOptions: { insertSpaces: true, tabSize: 2 } }));
  JSON.parse(text);
  return bom + text;
}

function editCodexTomlMcp(before: string, endpoint: string, action: Action): string {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  const raw = before.slice(bom.length);
  const parsed = parseToml(raw);
  const mcpServers = parsed.mcp_servers === undefined ? {} : record(parsed.mcp_servers);
  const existing = mcpServers[MCP_SERVER_KEY] === undefined ? undefined : record(mcpServers[MCP_SERVER_KEY]);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw ? raw.split(eol) : [];
  const headerRe = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:chat-roamer|"chat-roamer"|'chat-roamer')\s*\]\s*(?:#.*)?$/;
  const secIndex = lines.findIndex((s) => headerRe.test(s));

  if (action === "install") {
    if (existing && existing.url === endpoint) return before;
    const expected = {
      ...parsed,
      mcp_servers: {
        ...mcpServers,
        [MCP_SERVER_KEY]: { ...(existing ?? {}), url: endpoint },
      },
    };
    const nextLines = [...lines];
    if (secIndex >= 0) {
      let urlLine = -1;
      let secEnd = nextLines.length;
      for (let i = secIndex + 1; i < nextLines.length; i++) {
        if (/^\s*\[/.test(nextLines[i])) { secEnd = i; break; }
        if (/^\s*url\s*=/.test(nextLines[i])) { urlLine = i; break; }
      }
      if (urlLine >= 0) {
        nextLines[urlLine] = `url = ${JSON.stringify(endpoint)}`;
      } else {
        nextLines.splice(secIndex + 1, 0, `url = ${JSON.stringify(endpoint)}`);
      }
      void secEnd;
    } else {
      if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
        nextLines.push("");
      }
      nextLines.push("[mcp_servers.chat-roamer]", `url = ${JSON.stringify(endpoint)}`, "");
    }
    const after = nextLines.join(eol);
    if (!isDeepStrictEqual(parseToml(after), expected)) {
      throw new Error("Codex TOML MCP 配置合并校验失败，已停止写入");
    }
    return bom + after;
  }

  if (existing === undefined || secIndex < 0) return before;
  let secEnd = lines.length;
  for (let i = secIndex + 1; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i])) { secEnd = i; break; }
  }
  const nextLines = [...lines];
  nextLines.splice(secIndex, secEnd - secIndex);
  const expectedMcp = { ...mcpServers };
  delete expectedMcp[MCP_SERVER_KEY];
  const expected: Record<string, unknown> = { ...parsed };
  if (Object.keys(expectedMcp).length > 0) expected.mcp_servers = expectedMcp;
  else expected.mcp_servers = {};
  const after = nextLines.join(eol);
  const parsedAfter = parseToml(after);
  if (parsedAfter.mcp_servers === undefined && Object.keys(expectedMcp).length === 0) {
    delete expected.mcp_servers;
  }
  if (!isDeepStrictEqual(parsedAfter, expected)) {
    throw new Error("Codex TOML MCP 卸载校验失败，已停止写入");
  }
  return bom + after;
}

// 状态探测同样遵守主目录边界，配置损坏时只将对应能力标记为未连接。
function inspectConfig(root: string, relative: string) {
  try {
    const { before } = planConfig(root, relative, "global");
    const raw = before.replace(/^\uFEFF/, "");
    return record(relative.endsWith(".toml") ? parseToml(raw) : JSON.parse(raw));
  } catch { return {}; }
}

function inspectClient(root: string, client: Harness): ClientConnectionStatus {
  const hooks = inspectConfig(root, hookPaths[client].global);
  const hookText = JSON.stringify(hooks[client === "antigravity" ? marker : "hooks"] ?? {});
  const config = inspectConfig(root, mcpPaths[client]);
  const features = config.features as Record<string, unknown> | undefined;
  const enabled = client !== "codex" || features?.hooks === true || features?.codex_hooks === true;
  const hookConnected = enabled && isBridgeCommand(hookText);
  const servers = config[client === "codex" ? "mcp_servers" : "mcpServers"] as Record<string, { url?: unknown }> | undefined;
  const url = servers?.[MCP_SERVER_KEY]?.url;
  const mcpConnected = typeof url === "string" && !!url.trim();
  return { harness: client, hookConnected, mcpConnected, connected: hookConnected && mcpConnected };
}

export function inspectClientConnections(home = os.homedir()): Record<Harness, ClientConnectionStatus> {
  const root = fs.existsSync(home) ? fs.realpathSync.native(home) : home;
  return {
    codex: inspectClient(root, "codex"),
    claude: inspectClient(root, "claude"),
    antigravity: inspectClient(root, "antigravity"),
  };
}

function applyGlobalMcpConfig(plans: ConfigPlan[], client: Harness, endpoint: string, action: Action, root: string) {
  const relative = mcpPaths[client];
  // Codex 的功能开关与 MCP 地址共享一个 TOML，基于第一步的结果继续合并，只提交一次。
  let plan = plans.find((p) => p.relative === relative);
  if (!plan) {
    plan = planConfig(root, relative, "global");
    plans.push(plan);
  }
  const before = plan.after;
  plan.after = mergeConfig(relative, () => client === "codex"
    ? editCodexTomlMcp(before, endpoint, action)
    : editJsonMcpServer(before, client, endpoint, action));
}

function checkBridge(launch: BridgeLaunch, action: Action) {
  if (action === "install" && !fs.existsSync(launch.entry)) throw new Error("缺少桥接脚本，请先执行 npm run build:server");
}

export function connectClientGlobal(
  client: Harness,
  launch: BridgeLaunch,
  endpoint: string,
  action: Action,
  home = os.homedir(),
): { clients: Record<Harness, ClientConnectionStatus>; backups: string[] } {
  const root = configRoot("global", undefined, home);
  const plans: ConfigPlan[] = planHooks(client, launch, action, root, "global");
  applyGlobalMcpConfig(plans, client, endpoint, action, root);
  checkBridge(launch, action);
  if (action === "install" && process.platform === "win32") writeWindowsHookWrapper(launch);
  const backups = Array.from(commitPlans(plans).values());
  return { clients: inspectClientConnections(root), backups };
}

export function syncConnectedMcpEndpoint(endpoint: string, home = os.homedir()): string[] {
  if (!fs.existsSync(home)) return [];
  const root = configRoot("global", undefined, home);
  const status = inspectClientConnections(root);
  const updated: string[] = [];
  const plans: ConfigPlan[] = [];
  for (const client of ["codex", "claude", "antigravity"] as const) {
    if (!status[client].mcpConnected) continue;
    applyGlobalMcpConfig(plans, client, endpoint, "install", root);
    updated.push(client);
  }
  commitPlans(plans);
  return updated;
}

export function configureHooks(input: Record<string, unknown>, launch: BridgeLaunch,
  action: Action, commit = false, home = os.homedir()): HookPreview {
  const source = harness(input.harness);
  const mode = input.scope;
  if (mode !== "global" && mode !== "workspace") throw new Error("配置作用域无效");
  const root = configRoot(mode, input.workspace, home);
  const plans = planHooks(source, launch, action, root, mode);
  const revision = createHash("sha256").update(JSON.stringify([action, plans])).digest("hex");
  const view: HookPreview = {
    revision,
    files: plans.map((p) => ({ path: path.join(root, p.relative), snippet: p.snippet, diff: p.diff })),
  };
  if (!commit) return view;
  if (input.revision !== revision) throw new Error("配置或目标已变化，请重新预览");
  checkBridge(launch, action);
  if (action === "install" && process.platform === "win32") writeWindowsHookWrapper(launch);
  const backups = commitPlans(plans);
  for (const [i, plan] of plans.entries()) view.files[i].backup = backups.get(plan.relative);
  return view;
}
