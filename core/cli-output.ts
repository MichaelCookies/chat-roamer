import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import type { CreateCliPlan } from "./plugin-toolbox";

type IdMode = CreateCliPlan["parseConversationIdMode"];
type Fields = Record<string, unknown>;
interface CliEvent { id?: string; error?: string }

function fields(value: unknown): Fields | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Fields : undefined;
}
function parseObject(line: string) {
  try { return fields(JSON.parse(line)); }
  catch { return undefined; }
}
function validId(value: unknown) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9_.-]{4,199}$/i.test(value) ? value.toLowerCase() : undefined;
}
function errorMessage(value: unknown) {
  const text = fields(value)?.message ?? value;
  return typeof text === "string" ? text.trim() : undefined;
}

function parseEvent(mode: IdMode, line: string): CliEvent {
  if (!mode || !line) return {};
  if (!line.startsWith("{")) {
    if (mode !== "agy_stdout") return {};
    // 旧版诊断必须占据整行。正文、工具参数以及损坏的 JSON 均不得提供地址。
    const diagnostic = /^(?:started\s+)?(?:conversation|session|trajectory)[_ -]?id\s*[:=]\s*([\w.-]+)$/i.exec(line);
    return { id: validId(diagnostic?.[1]) };
  }
  const obj = parseObject(line);
  if (!obj) return {};
  if (mode === "codex_jsonl") return { id: validId(obj.thread_id) };
  if (mode === "claude_stream_json") return { id: validId(obj.session_id) ?? validId(obj.conversation_id) };

  if (mode !== "agy_stdout") return {};
  const event = obj.event ?? obj.type;
  if (event === "init" || (event === "system" && (!obj.subtype || obj.subtype === "init"))) {
    return { id: validId(obj.conversation_id) ?? validId(obj.session_id) };
  }
  if (event === "error" || (event === undefined && obj.error)) {
    return { error: errorMessage(obj.error) || errorMessage(obj.message) || "命令行报告错误" };
  }
  const result = fields(obj.result);
  if (event !== "result" && !(event === undefined && result)) return {};
  const id = validId(obj.conversation_id) ?? validId(result?.conversation_id) ?? validId(obj.session_id) ?? validId(result?.session_id);
  const status = result?.status ?? obj.status;
  const error = result?.error ?? obj.error;
  const failed = error || result?.is_error || obj.is_error ||
    (status != null && (typeof status !== "string" || !/^(?:ok|success|succeeded|completed|done)$/i.test(status)));
  return { id, error: failed ? errorMessage(error) || errorMessage(result?.message) || errorMessage(obj.message) || "新建会话结果异常" : undefined };
}

export function extractConversationIdFromLine(mode: IdMode, rawLine: string) {
  return parseEvent(mode, rawLine.trim()).id;
}

/** 只保留当前行、首个 ID 和错误。即使首行已绑定 ID，也需检查末尾 result。 */
export class CliOutputReader {
  private readonly decoder = new StringDecoder("utf8");
  private line = "";
  private length = 0;
  private skipping = false;
  private id?: string;
  private error?: string;

  constructor(private mode: NonNullable<IdMode>, private onId?: (id: string) => void) {}

  write(chunk: Buffer) {
    for (let start = 0; start < chunk.length;) {
      const lf = chunk.indexOf(10, start);
      const end = lf < 0 ? chunk.length : lf;
      this.length += end - start;
      if (this.length > 16_384) this.skipping = true;
      if (!this.skipping) this.line += this.decoder.write(chunk.subarray(start, end));
      if (lf < 0) break;
      this.flush();
      start = lf + 1;
    }
  }

  private flush() {
    const tail = this.decoder.end();
    if (!this.skipping) {
      const event = parseEvent(this.mode, (this.line + tail).trim());
      this.error ??= event.error;
      if (event.id && !this.id) {
        this.id = event.id;
        this.onId?.(event.id);
      } else if (this.mode === "agy_stdout" && event.id && event.id !== this.id) {
        this.error ??= "新会话 ID 不一致，请先核对工作区";
      }
    }
    this.skipping = false;
    this.length = 0;
    this.line = "";
  }

  end() {
    this.flush();
    return { id: this.id, error: this.error };
  }
}

export function cliErrorSummary(stderr: string, rules: Array<{ contains: string; message: string }>) {
  const diagnostic = stripVTControlCharacters(stderr).split(/(?:^|[\r\n])\s*(?:usage\b|用法)/i, 1)[0];
  const lower = diagnostic.toLowerCase();
  const mapped = rules.find(rule => lower.includes(rule.contains.toLowerCase()));
  if (mapped) return mapped.message;
  let first: string | undefined;
  for (const raw of diagnostic.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (!line || /^(?:\[?(?:warn(?:ing)?|debug|info|trace)\b|提示[:：])/i.test(line)) continue;
    if (line.startsWith("{")) {
      const obj = parseObject(line);
      if (typeof obj?.level === "string" && /^(?:info|trace|debug|warn|warning)$/i.test(obj.level)) continue;
      const reason = errorMessage(obj?.error) || errorMessage(obj?.message);
      if (reason) return reason;
      continue;
    }
    first ??= line;
  }
  return first ?? "";
}

export function safeCliSummary(raw: string) {
  const clean = stripVTControlCharacters(raw)
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\b(?:bearer|basic)\s+[^\s,;]+/gi, "[已隐藏]")
    .replace(/((?:api[_-]?key|access[_-]?token|token|password|secret|authorization)["']?\s*(?:[:=]\s*|\s+))(?:"[^"]*"|'[^']*'|[^\s,;&]+)/gi, "$1[已隐藏]")
    .replace(/\b(?:sk-|gh[pousr]_)[\w-]{8,}/gi, "[已隐藏]")
    .replace(/(https?:\/\/)[^\s/]+@/gi, "$1[已隐藏]@")
    .replace(/(?:^|\s)(?:-p|--prompt)(?:\s+|=).*/i, " [已隐藏]")
    .replace(/（消息已保留）$/, "")
    .trim();
  return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean;
}
