import fs from "node:fs";
import { Decompress } from "fzstd";
import { parseRolloutMetaLine } from "../../../shared/providers/codex-parser";

const MAX_LINE = 1024 * 1024;
const MAX_INPUT = 2 * MAX_LINE;
export class HeaderLimitError extends Error {}

/** 只扫描首个非空行。中止当前 push，避免同一压缩块内后续输出继续展开。 */
export async function readSegmentHeader(file: string, compressed: boolean) {
  const done = Symbol("header");
  const chunks: Buffer[] = [];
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
      chunks.push(Buffer.from(part));
      if (end < 0) break;
      line = Buffer.concat(chunks, length).toString("utf8").trim();
      if (line) throw done;
      length = 0;
      chunks.length = 0;
      start = end + 1;
    }
  }
  const decoder = compressed ? new Decompress(take) : null;
  const input = fs.createReadStream(file, { highWaterMark: 16 * 1024, end: MAX_INPUT - 1 });
  try {
    for await (const bytes of input) {
      if (decoder) decoder.push(bytes);
      else take(bytes);
    }
    if (input.bytesRead >= MAX_INPUT) throw new HeaderLimitError("Codex 压缩头超过读取上限");
    decoder?.push(new Uint8Array(), true);
    line = Buffer.concat(chunks, length).toString("utf8").trim();
  } catch (error) {
    if (error !== done) throw error;
  } finally {
    input.destroy();
  }
  const meta = parseRolloutMetaLine(line);
  if (!meta) return null;
  // 不长期保留首行中可能很大的指令、工具清单等内容。
  const { cwd, gitBranch, source, threadSource, timestamp, historyBase } = meta;
  return { cwd, gitBranch, source, threadSource, timestamp, historyBase };
}
