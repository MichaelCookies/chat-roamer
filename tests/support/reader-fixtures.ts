// 白盒缓存、并发与 SQLite 生命周期测试使用与单包相同的读取器和受控 IO。
import path from "node:path";
import { scopedFiles } from "../../core/plugin-toolbox";
import { ReaderIO } from "../../plugins/lib/reader";
import { readSegmentHeader as header } from "../../plugins/codex/segment-header";
import { searchThreadHistorySqlite as search, readThreadHistoryAggregates as aggregate } from "../../plugins/codex/sqlite-reader";
import { logActivity as tail } from "../../plugins/antigravity/reader";
import type { LocalMetaStore } from "../../server/meta-store";
import type { ConversationDetail } from "../../shared/types";

function testIO(rootDir: string) {
  const extraRoots = path.basename(rootDir) === "antigravity" ? {
    "antigravity-cli": scopedFiles(path.join(rootDir, "../antigravity-cli")),
  } : undefined;
  return new ReaderIO({ rootDir, ...scopedFiles(rootDir), extraRoots });
}
export function readSegmentHeader(file: string, compressed: boolean) {
  const io = testIO(path.dirname(file));
  return header(io, io.root + "/" + path.basename(file), compressed);
}
export function readThreadHistoryAggregates(root: string, resolve: (id: string) => string) {
  const io = testIO(root);
  return aggregate(io, io.root, resolve);
}
export function searchThreadHistorySqlite(root: string, query: string, thoughts: boolean) {
  const io = testIO(root);
  return search(io, io.root, query, thoughts);
}
export function logActivity(_item: ConversationDetail, file: string, fallback: () => Promise<ConversationDetail>) {
  const io = testIO(path.dirname(file));
  return tail(io, io.root + "/" + path.basename(file), fallback);
}
import { CodexArchiveInstance as CodexReader } from "../../plugins/codex/reader";
export class CodexArchiveInstance extends CodexReader {
  constructor(root: string, _meta: LocalMetaStore) { super(testIO(root)); }
  setRootDir(root: string) { return this.switchRoot(testIO(root)); }
}
import { ClaudeArchiveInstance as ClaudeReader } from "../../plugins/claude/reader";
export class ClaudeArchiveInstance extends ClaudeReader {
  constructor(root: string, _meta: LocalMetaStore) { super(testIO(root)); }
  setRootDir(root: string) { return this.switchRoot(testIO(root)); }
}
import { AntigravityArchiveInstance as AntigravityReader } from "../../plugins/antigravity/reader";
export class AntigravityArchiveInstance extends AntigravityReader {
  constructor(root: string, _meta: LocalMetaStore) { super(testIO(root)); }
  setRootDir(root: string) { return this.switchRoot(testIO(root)); }
}
