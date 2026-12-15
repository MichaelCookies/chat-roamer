import type { ReaderIO } from "../lib/reader";
import { Decompress } from "fzstd";
import { parseRolloutMetaLine } from "../../shared/plugin-parsers";

const MAX_LINE = 1024 * 1024;
const MAX_INPUT = 2 * MAX_LINE;
export class HeaderLimitError extends Error {}

/** 只扫描首个非空行。中止当前 push，避免同一压缩块内后续输出继续展开。 */
export async function readSegmentHeader(io: ReaderIO, file: string, compressed: boolean) {
  const done = Symbol("header");
  const chunks: Uint8Array[] = [];
  function decode() {
    const data = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.length; }
    return new TextDecoder().decode(data).trim();
  }
  let length = 0;
  let decoded = 0;
  let line = "";
  function take(bytes: Uint8Array) {
    let start = 0;
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start);
      const part = bytes.subarray(start, end < 0 ? bytes.length : end);
      decoded += part.length + (end < 0 ? 0 : 1);
      if (decoded > MAX_LINE) throw new HeaderLimitError("Codex 分段首行超过读取上限");
      length += part.length;
      chunks.push(part.slice());
      if (end < 0) break;
      line = decode();
      if (line) throw done;
      length = 0;
      chunks.length = 0;
      start = end + 1;
    }
  }
  const decoder = compressed ? new Decompress(take) : null;
  let offset = 0;
  try {
    while (offset < MAX_INPUT) {
      const bytes = await io.bytes(file, offset, 16384);
      if (!bytes.length) break;
      offset += bytes.length;
      if (decoder) decoder.push(bytes);
      else take(bytes);
    }
    if (offset >= MAX_INPUT) throw new HeaderLimitError("Codex 压缩头超过读取上限");
    decoder?.push(new Uint8Array(), true);
    line = decode();
  } catch (error) {
    if (error !== done) throw error;

  }
  const meta = parseRolloutMetaLine(line);
  if (!meta) return null;
  // 不长期保留首行中可能很大的指令、工具清单等内容。
  const { cwd, gitBranch, source, threadSource, timestamp, historyBase } = meta;
  return { cwd, gitBranch, source, threadSource, timestamp, historyBase };
}
