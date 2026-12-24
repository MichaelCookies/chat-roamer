import http from "node:http";
import { discoverRunningMcpUrl } from "./runtime-discovery";
import { isLoopbackHostname } from "./security";
import type { HookEvent } from "../shared/types";

const startedAt = Date.now();
const flag = (name: string) => process.argv.slice(2).find((s) => s.startsWith(`--${name}=`))?.slice(name.length + 3);
const harness = flag("harness");
const envelope = flag("envelope");

function eventFor(input: Record<string, unknown>, stepMode: boolean): HookEvent | undefined {
  const name = String(flag("event") ?? input.hook_event_name ?? input.hookEventName ?? input.event ?? "").replace(/_/g, "").toLowerCase();
  if (name === "stop") {
    if (stepMode ? input.continuationActive === true : input.stop_hook_active === true) return;
    return "stop";
  }
  if (stepMode && name === "preinvocation" && (input.invocationNum === 0 || input.invocationNum === undefined)) return "pre_invocation";
  if (!stepMode && name === "userpromptsubmit") return "user_prompt_submit";
}

function output(event: HookEvent, text: string, stepMode: boolean) {
  if (!text) return {};
  if (event === "stop") return { decision: stepMode ? "continue" : "block", reason: text };
  if (stepMode) return { injectSteps: [{ systemMessage: { systemMessage: text } }], terminationBehavior: "" };
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } };
}

function request(url: URL, body: string): Promise<string> {
  return new Promise((resolve) => {
    const req = http.request(url, {
      method: "POST", agent: false,
      headers: { "Content-Type": "application/json", "X-Archive-Hook-Bridge": "1" },
    }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (s) => { data += s; if (data.length > 200_000) req.destroy(); });
      res.on("error", () => resolve(""));
      res.on("end", () => {
        try {
          const text = res.statusCode === 200 && JSON.parse(data)?.text;
          resolve(typeof text === "string" ? text : "");
        } catch { resolve(""); }
      });
    });
    req.setTimeout(2200, () => {
      req.destroy();
      resolve("");
    });
    req.on("error", () => resolve(""));
    req.end(body);
  });
}

async function run() {
  if (!harness || !/^[a-z][a-z0-9_-]{0,63}$/.test(harness)) return {};
  if (envelope && envelope !== "hook_context" && envelope !== "step_injection") return {};
  const dir = flag("data-dir") || process.env.ARCHIVE_DATA_DIR;
  const endpoint = discoverRunningMcpUrl(dir ? [dir] : undefined);
  if (!endpoint) return {};
  const url = new URL("/api/hooks/claim", endpoint);
  if (url.protocol !== "http:" || !isLoopbackHostname(url.hostname) || url.username || url.password) return {};
  let raw = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    raw += chunk;
    if (raw.length > 2_000_000) return {};
  }
  const input = JSON.parse(raw);
  const stepMode = envelope
    ? envelope === "step_injection"
    : /pre_?invocation/i.test(String(flag("event") ?? input.hookEventName ?? input.hook_event_name ?? input.event)) ||
      "conversationId" in input ||
      "workspacePaths" in input ||
      "continuationActive" in input;
  const event = eventFor(input, stepMode);
  if (!event) return {};
  const paths = stepMode && Array.isArray(input.workspacePaths)
    ? input.workspacePaths.filter((p: unknown) => typeof p === "string" && p.trim()).slice(0, 32) : [];
  // 仅传递寻址字段，不复制宿主的 prompt、轨迹、权限等 stdin 内容。
  const text = await request(url, JSON.stringify({
    event, targetSource: harness, targetConversationId: (stepMode ? input.conversationId : input.thread_id || input.session_id) || undefined,
    targetCwd: input.cwd || paths[0] || undefined, workspacePaths: paths,
    deadline: startedAt + 2200,
  }));
  return output(event, text, stepMode);
}

let finished = false;
function finish(result: object = {}) {
  if (finished) return;
  finished = true;
  process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
}
// 总耗时上限包含等待 stdin、连接、读取响应，避免只设置 socket 空闲超时。
setTimeout(finish, 2600);
void run().then(finish, () => finish());
