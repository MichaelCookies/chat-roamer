import { parse as parseToml } from "smol-toml";
import { marker, MCP_SERVER_KEY, record, type Action, type Edit } from "../lib/config";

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

export const tomlFormat = {
  feature: editToml, mcp: editCodexTomlMcp, parse: (text: string) => parseToml(text),
  enabled(config: Record<string, unknown>) {
    const features = config.features as Record<string, unknown> | undefined;
    return features?.hooks === true || features?.codex_hooks === true;
  },
};
