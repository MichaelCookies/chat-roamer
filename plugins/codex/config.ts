import { parse as parseToml } from "smol-toml";
import { marker, MCP_SERVER_KEY, record, type Action, type Edit, type McpConnectTarget, type McpStdioSpec } from "../lib/config";

function isDeepStrictEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Date || b instanceof Date) return a instanceof Date && b instanceof Date && a.toISOString() === b.toISOString();
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([key, value]) =>
    Object.hasOwn(b, key) && isDeepStrictEqual(value, (b as Record<string, unknown>)[key]));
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

function formatTomlKey(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function formatTomlStdioLines(stdio: McpStdioSpec): string[] {
  const out = [
    `command = ${JSON.stringify(stdio.command)}`,
    `args = [${stdio.args.map((a) => JSON.stringify(a)).join(", ")}]`,
  ];
  const envEntries = Object.entries(stdio.env ?? {});
  if (envEntries.length > 0) {
    const pairs = envEntries.map(([k, v]) => `${formatTomlKey(k)} = ${JSON.stringify(v)}`);
    out.push(`env = { ${pairs.join(", ")} }`);
  }
  return out;
}

function updateBracketDepth(line: string, depth: number): number {
  let next = depth;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) { escaped = false; continue; }
      if (ch === "\\") { escaped = true; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === "#") break;
    if (ch === '"') { inDouble = true; continue; }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === "[" || ch === "{") next++;
    else if (ch === "]" || ch === "}") next = Math.max(0, next - 1);
  }
  return next;
}

function removeTomlSection(lines: string[], headerRe: RegExp): string[] {
  const next = [...lines];
  for (let i = next.length - 1; i >= 0; i--) {
    if (!headerRe.test(next[i])) continue;
    let end = next.length;
    for (let j = i + 1; j < next.length; j++) {
      if (/^\s*\[/.test(next[j])) { end = j; break; }
    }
    next.splice(i, end - i);
  }
  return next;
}

function stripTomlKeysInRange(lines: string[], start: number, end: number, keyRe: RegExp): void {
  let i = start;
  let limit = end;
  while (i < limit) {
    if (!keyRe.test(lines[i])) {
      i++;
      continue;
    }
    let spanEnd = i + 1;
    let depth = updateBracketDepth(lines[i], 0);
    while (depth > 0 && spanEnd < limit) {
      depth = updateBracketDepth(lines[spanEnd], depth);
      spanEnd++;
    }
    lines.splice(i, spanEnd - i);
    limit -= spanEnd - i;
  }
}

function editCodexTomlMcp(before: string, target: McpConnectTarget, action: Action): string {
  const bom = before.startsWith("\uFEFF") ? "\uFEFF" : "";
  const raw = before.slice(bom.length);
  const parsed = parseToml(raw);
  const mcpServers = parsed.mcp_servers === undefined ? {} : record(parsed.mcp_servers);
  const existing = mcpServers[MCP_SERVER_KEY] === undefined ? undefined : record(mcpServers[MCP_SERVER_KEY]);
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw ? raw.split(eol) : [];
  const headerRe = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:chat-roamer|"chat-roamer"|'chat-roamer')\s*\]\s*(?:#.*)?$/;
  const envSubtableRe = /^\s*\[\s*(?:mcp_servers|"mcp_servers"|'mcp_servers')\s*\.\s*(?:chat-roamer|"chat-roamer"|'chat-roamer')\s*\.\s*(?:env|"env"|'env')\s*\]\s*(?:#.*)?$/;

  if (action === "install") {
    if (target.stdio) {
      const preserved: Record<string, unknown> = {};
      const preservedEnv: Record<string, string> = {};
      let existingNonce: string | undefined;
      if (existing) {
        for (const [k, v] of Object.entries(existing)) {
          if (k === "url" || k === "command" || k === "args" || k === "env" || k === "type") continue;
          if (target.clearDisabled && (k === "disabled" || k === "enabled")) continue;
          preserved[k] = v;
        }
        if (existing.env && typeof existing.env === "object" && !Array.isArray(existing.env)) {
          for (const [ek, ev] of Object.entries(existing.env as Record<string, unknown>)) {
            if (typeof ev !== "string") continue;
            if (ek === "ARCHIVE_RELOAD_NONCE") {
              existingNonce = ev;
              continue;
            }
            if (ek !== "ARCHIVE_DATA_DIR" && ek !== "ELECTRON_RUN_AS_NODE") {
              preservedEnv[ek] = ev;
            }
          }
        }
      }
      const mergedEnv: Record<string, string> = {
        ...preservedEnv,
        ...(target.stdio.env ?? {}),
      };
      const effectiveNonce = target.reloadNonce ?? existingNonce;
      if (effectiveNonce) {
        mergedEnv.ARCHIVE_RELOAD_NONCE = effectiveNonce;
      }
      const effectiveStdio: McpStdioSpec = {
        command: target.stdio.command,
        args: [...target.stdio.args],
        ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
      };
      const nextEntry: Record<string, unknown> = {
        ...preserved,
        command: effectiveStdio.command,
        args: [...effectiveStdio.args],
        ...(effectiveStdio.env ? { env: { ...effectiveStdio.env } } : {}),
      };
      if (existing && isDeepStrictEqual(existing, nextEntry)) return before;

      const expected = {
        ...parsed,
        mcp_servers: {
          ...mcpServers,
          [MCP_SERVER_KEY]: nextEntry,
        },
      };
      const nextLines = removeTomlSection(lines, envSubtableRe);
      const secIndex = nextLines.findIndex((s) => headerRe.test(s));
      const stdioLines = formatTomlStdioLines(effectiveStdio);
      if (secIndex >= 0) {
        let secEnd = nextLines.length;
        for (let i = secIndex + 1; i < nextLines.length; i++) {
          if (/^\s*\[/.test(nextLines[i])) { secEnd = i; break; }
        }
        const stripKeyRe = target.clearDisabled
          ? /^\s*(?:url|command|args|env|type|disabled|enabled)\s*=/
          : /^\s*(?:url|command|args|env|type)\s*=/;
        stripTomlKeysInRange(
          nextLines,
          secIndex + 1,
          secEnd,
          stripKeyRe,
        );
        nextLines.splice(secIndex + 1, 0, ...stdioLines);
      } else {
        if (nextLines.length > 0 && nextLines[nextLines.length - 1] !== "") {
          nextLines.push("");
        }
        nextLines.push("[mcp_servers.chat-roamer]", ...stdioLines, "");
      }
      const after = nextLines.join(eol);
      if (!isDeepStrictEqual(parseToml(after), expected)) {
        throw new Error("Codex TOML MCP 配置合并校验失败，已停止写入");
      }
      return bom + after;
    }

    const endpoint = target.endpoint;
    if (!endpoint) return before;
    if (existing && existing.url === endpoint) return before;
    const expected = {
      ...parsed,
      mcp_servers: {
        ...mcpServers,
        [MCP_SERVER_KEY]: { ...(existing ?? {}), url: endpoint },
      },
    };
    const nextLines = [...lines];
    const secIndex = nextLines.findIndex((s) => headerRe.test(s));
    if (secIndex >= 0) {
      let urlLine = -1;
      for (let i = secIndex + 1; i < nextLines.length; i++) {
        if (/^\s*\[/.test(nextLines[i])) break;
        if (/^\s*url\s*=/.test(nextLines[i])) { urlLine = i; break; }
      }
      if (urlLine >= 0) {
        nextLines[urlLine] = `url = ${JSON.stringify(endpoint)}`;
      } else {
        nextLines.splice(secIndex + 1, 0, `url = ${JSON.stringify(endpoint)}`);
      }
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

  const hasSection = lines.some((s) => headerRe.test(s) || envSubtableRe.test(s));
  if (existing === undefined || !hasSection) return before;
  let nextLines = removeTomlSection(lines, envSubtableRe);
  nextLines = removeTomlSection(nextLines, headerRe);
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

export const tomlFormat = {
  feature: editToml, mcp: editCodexTomlMcp, parse: (text: string) => parseToml(text),
  enabled(config: Record<string, unknown>) {
    const features = config.features as Record<string, unknown> | undefined;
    return features?.hooks === true || features?.codex_hooks === true;
  },
};
