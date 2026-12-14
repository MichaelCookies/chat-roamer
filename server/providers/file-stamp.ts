import fs from "node:fs";

// WAL 可以原地复用，不能仅根据主库时间或 WAL 长度判定数据库未变动。
export function fileStamp(file: string): string {
  try {
    const s = fs.statSync(file, { bigint: true });
    return `${s.dev}:${s.ino}:${s.mtimeNs}:${s.ctimeNs}:${s.size}`;
  } catch {
    return "missing";
  }
}

export function sqliteStamp(file: string | null): string {
  return file ? JSON.stringify([file, fileStamp(file), fileStamp(`${file}-wal`)]) : "";
}
