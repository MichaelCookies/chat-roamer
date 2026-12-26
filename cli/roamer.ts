import fs from "node:fs/promises";
import { parseArgs } from "node:util";
import { ChatRoamerCore } from "../server/services/headless-app";
import { listConversationsForMcp, searchConversationsForMcp } from "../server/services/archive-query-service";
import { formatProductDisplayVersion, getProductConfig } from "../shared/product";

const help = `roamer [--data-dir <dir>] [--json] <command>
  version | --version
  sources
  ls [--source <id>] [--query <kw>] [--archived] [--limit <n>]
  read <idOrUri> [--source <id>] [--turns <start-end|n>] [--include-thoughts]
  search <query> [--source <id>] [--limit 20]
  export <idOrUri> [--source <id>] --format <formatId|pluginId> [--out <file>]
  send --target <source:id|uri> --message <text> [--mode auto|now|next]
  plugins list
  plugins install <dir> [--link] | install --github <owner/repo[@ref]|url>
  plugins enable|disable|reload|remove <id>
  plugins grant|revoke <id> <permission> [...]
  plugins root <id> <dir>

--turns n 读取最近 n 轮。export 默认只向标准输出写入正文。`;
const str = { type: "string" } as const;
const flag = { type: "boolean" } as const;

function positive(value: string) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error("请输入正整数");
  return Number(value);
}
function required(value: string | undefined, label: string) {
  if (!value?.trim()) throw new Error(`缺少 ${label}`);
  return value;
}

async function run() {
  const { values: opts, positionals: [command, ...args] } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" }, json: flag, "data-dir": str,
      source: str, query: str, archived: flag, limit: str, turns: str, "include-thoughts": flag,
      format: str, out: str, target: str, message: str, mode: str, github: str, link: flag,
    },
  });
  if (opts.version || command === "version") {
    const prod = getProductConfig();
    const displayVersion = formatProductDisplayVersion(prod);
    if (opts.json) {
      console.log(JSON.stringify({
        version: prod.version,
        displayVersion,
        gitCommit: prod.gitCommit ?? null,
        gitBranch: prod.gitBranch ?? null,
        gitDirty: Boolean(prod.gitDirty),
      }));
    } else {
      console.log(displayVersion);
    }
    return;
  }
  if (opts.help || !command) return console.log(help);
  const output = (data: unknown, text: string) => console.log(opts.json ? JSON.stringify(data) : text);
  const check = (n: number, ...allowed: string[]) => {
    if (args.length !== n || Object.keys(opts).some(k => !["data-dir", "json", ...allowed].includes(k))) {
      throw new Error("参数无效，请使用 roamer --help 查看用法");
    }
  };
  const app = new ChatRoamerCore({ dataDir: opts["data-dir"] });
  try {
    const source = opts.source;
    const limit = positive(opts.limit ?? "20");
    switch (command) {
      case "sources": {
        check(0);
        const data = app.registry.getStatusResponse();
        return output(data, data.sources.map(p => `${p.id}\t${p.enabled ? "on" : "off"}\t${p.title}\t${p.rootDir}`).join("\n"));
      }
      case "ls": {
        check(0, "source", "limit", "archived", "query");
        const data = await listConversationsForMcp(app.scope(), { source, query: opts.query, limit, includeArchived: !!opts.archived });
        return output(data, data.conversations.map(c => `${c.source}:${c.id}\t${c.updatedAt}\t${c.title}`).join("\n"));
      }
      case "search": {
        check(1, "source", "limit");
        const data = await searchConversationsForMcp(app.scope(), { source, limit, query: required(args[0], "query") });
        return output(data, data.hits.map(h => `${h.source}:${h.id}\t${h.title}\t${h.matches[0]?.snippet ?? ""}`).join("\n"));
      }
      case "read": {
        check(1, "source", "turns", "include-thoughts");
        const detail = await app.detail(required(args[0], "idOrUri"), source);
        let selected = detail.messages;
        if (opts.turns !== undefined) {
          const range = /^(\d+)-(\d+)$/.exec(opts.turns);
          if (range) {
            const start = positive(range[1]), end = positive(range[2]);
            if (start > end) throw new Error("起始轮次不能大于结束轮次");
            selected = selected.filter(m => m.turnNumber >= start && m.turnNumber <= end);
          } else {
            const recent = new Set([...new Set(selected.map(m => m.turnNumber))].slice(-positive(opts.turns)));
            selected = selected.filter(m => recent.has(m.turnNumber));
          }
        }
        const messages = selected.map(({ id, role, turnNumber, text, thought }) => ({ id, role, turnNumber, text,
          ...(opts["include-thoughts"] && thought ? { thought: thought.text } : {}) }));
        const data = { source: detail.source, id: detail.id, title: detail.title, totalTurns: detail.stats.turnCount,
          returnedTurnNumbers: [...new Set(messages.map(m => m.turnNumber))], messages };
        return output(data, [detail.title, ...messages.map(m => `[${m.turnNumber} ${m.role}] ${m.text}${m.thought ? `\n${m.thought}` : ""}`)].join("\n"));
      }
      case "export": {
        check(1, "source", "format", "out");
        const format = required(opts.format, "--format");
        const exporters = app.host.listExporters();
        const plugin = exporters.find(p => p.id === format) ?? exporters.find(p => p.formatId === format);
        if (!plugin) throw new Error("找不到已启用的导出插件");
        const detail = await app.detail(required(args[0], "idOrUri"), source);
        const { content } = await app.host.exportConversation(plugin.id, detail);
        if (opts.out !== undefined) await fs.writeFile(required(opts.out, "--out"), content, "utf8");
        else process.stdout.write(content);
        return;
      }
      case "send": {
        check(0, "target", "message", "mode");
        const mode = opts.mode ?? "auto";
        if (mode !== "auto" && mode !== "now" && mode !== "next") throw new Error("--mode 应为 auto、now 或 next");
        const mail = await app.send(required(opts.target, "--target"), required(opts.message, "--message"), mode);
        if (mail.lastError || mail.status === "needs_review") process.exitCode = 1;
        return output(mail, `${mail.id}\t${mail.status}\t${mail.lastError ?? ""}`);
      }
      case "plugins": {
        const [action, value, ...rest] = args;
        if (action === "list") {
          check(1);
          const data = app.registry.listPackages();
          return output(data, [...data.plugins.map(p => `${p.id}\t${p.version}\t${p.installMode}\t${p.enabled ? "on" : "off"}\t${p.grantedPermissions.join(",")}`),
            ...data.errors.map(e => `${e.id}\t${e.error}`)].join("\n"));
        }
        let id: string;
        if (action === "install") {
          if (opts.github !== undefined) {
            check(1, "github");
            id = await app.installer.installFromGithub(opts.github);
          } else {
            check(2, "link");
            id = app.installer.installLocal(required(value, "dir"), opts.link ? "link" : "copy");
          }
        } else {
          id = required(value, "id");
          check(action === "grant" || action === "revoke" ? Math.max(args.length, 3) : action === "root" ? 3 : 2);
          switch (action) {
            case "remove": return output({ removedId: app.installer.removePlugin(id) }, id);
            case "reload": app.host.reloadPlugin(id); break;
            case "enable": case "disable": app.host.setEnabled(id, action === "enable"); break;
            case "root": app.registry.updatePackage(id, { rootDir: rest[0] }); break;
            case "grant": case "revoke": app.registry.updatePackage(id, {
              grantedPermissions: Object.fromEntries(rest.map(p => [p, action === "grant"])),
            }); break;
            default: throw new Error("未知插件操作");
          }
        }
        const plugin = app.registry.listPackages().plugins.find(p => p.id === id);
        return output({ plugin }, id);
      }
      default: throw new Error("未知命令，请使用 roamer --help 查看用法");
    }
  } finally { await app.dispose(); }
}

run().catch(error => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(process.argv.includes("--json") ? JSON.stringify({ error: message }) : `roamer: ${message}`);
  process.exitCode = 1;
});
