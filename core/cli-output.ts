import type { CliSpec } from "./plugin-manifest";
import { StringDecoder } from "node:string_decoder";
import { stripVTControlCharacters } from "node:util";
import type { CliOutputParseSpec } from "./plugin-toolbox";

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

function readFieldPath(obj: Fields, fieldPath: string): unknown {
  const parts = fieldPath.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!part || !cur || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    cur = (cur as Fields)[part];
  }
  return cur;
}

function matchesPlainTextDiagnostic(prefixes: string[] | undefined, line: string): string | undefined {
  if (!prefixes || prefixes.length === 0) return undefined;
  const match = /^(?:started\s+)?([a-z][a-z0-9_-]{1,47})\s*[:=]\s*([\w.-]+)$/i.exec(line);
  if (!match) return undefined;
  const rawKey = match[1].toLowerCase().replace(/[-_]?id$/, "");
  const allowed = prefixes.some((p) => /^[a-z][a-z0-9_-]{0,31}$/i.test(p) && p.toLowerCase() === rawKey);
  return allowed ? validId(match[2]) : undefined;
}

function matchesJsonEventRule(spec: CliOutputParseSpec, obj: Fields): boolean {
  if (!spec.jsonEvents || spec.jsonEvents.length === 0) return true;
  const rawEvent = obj.event ?? obj.type;
  if (rawEvent === undefined) {
    return Boolean(spec.allowBareResultObject && fields(obj.result));
  }
  if (typeof rawEvent !== "string") return false;
  for (const rule of spec.jsonEvents) {
    if (rule.event !== rawEvent) continue;
    if (rule.subtype !== undefined && obj.subtype !== undefined && obj.subtype !== rule.subtype) {
      continue;
    }
    return true;
  }
  return false;
}

function parseEvent(spec: CliOutputParseSpec | undefined, line: string): CliEvent {
  if (!spec || !line) return {};
  if (!line.startsWith("{")) {
    const id = matchesPlainTextDiagnostic(spec.plainTextIdPrefixes, line);
    return id ? { id } : {};
  }
  const obj = parseObject(line);
  if (!obj) return {};

  if (spec.checkJsonError) {
    const rawEvent = obj.event ?? obj.type;
    if (rawEvent === "error" || (rawEvent === undefined && obj.error)) {
      return { error: errorMessage(obj.error) || errorMessage(obj.message) || "命令行报告错误" };
    }
  }

  if (!matchesJsonEventRule(spec, obj)) return {};

  let id: string | undefined;
  for (const fieldPath of spec.jsonIdFields ?? []) {
    id = validId(readFieldPath(obj, fieldPath));
    if (id) break;
  }

  if (!spec.checkJsonError) {
    return id ? { id } : {};
  }

  const result = fields(obj.result);
  const rawEvent = obj.event ?? obj.type;
  const isResultFrame = rawEvent === "result" || (rawEvent === undefined && Boolean(result));
  if (!isResultFrame) {
    return id ? { id } : {};
  }
  const status = result?.status ?? obj.status;
  const error = result?.error ?? obj.error;
  const failed = Boolean(
    error ||
      result?.is_error ||
      obj.is_error ||
      (status != null && (typeof status !== "string" || !/^(?:ok|success|succeeded|completed|done)$/i.test(status))),
  );
  return {
    id,
    error: failed
      ? errorMessage(error) || errorMessage(result?.message) || errorMessage(obj.message) || "新建会话结果异常"
      : undefined,
  };
}

export function extractConversationIdFromLine(spec: CliOutputParseSpec | undefined, rawLine: string) {
  return parseEvent(spec, rawLine.trim()).id;
}

/** 只保留当前行、首个 ID 和错误。即使首行已绑定 ID，也需检查末尾 result。 */
export class CliOutputReader {
  private readonly decoder = new StringDecoder("utf8");
  private line = "";
  private length = 0;
  private skipping = false;
  private id?: string;
  private error?: string;

  constructor(private spec: CliOutputParseSpec, private onId?: (id: string) => void) {}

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
      const event = parseEvent(this.spec, (this.line + tail).trim());
      this.error ??= event.error;
      if (event.id && !this.id) {
        this.id = event.id;
        this.onId?.(event.id);
      } else if (this.spec.strictConsistentId && event.id && event.id !== this.id) {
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

export function formatCliExitError(
  code: number | null,
  rawStderr: string,
  rules: CliSpec["errors"] = [],
  mode: "create" | "resume" = "resume",
): string {
  // 进程层无法确认信箱是否写盘，任务的可操作状态由信箱结算结果决定。
  const summary = safeCliSummary(cliErrorSummary(rawStderr, rules));
  const prefix = mode === "create" ? "新建对话失败" : "本地助手续跑失败";
  return `${prefix}（退出码 ${code ?? "未知"}）${summary ? `：${summary}` : ""}`;
}

/** 只传递本次续跑失败的末行诊断。显示给用户的摘要不能反过来授权再次投递。 */
export class CliResumeFailure extends Error {
  readonly diagnostic: string;

  constructor(message: string, readonly exitCode: number, stderr: string) {
    super(message);
    this.diagnostic = stripVTControlCharacters(stderr).trim().split(/[\r\n]+/).at(-1) ?? "";
  }
}
