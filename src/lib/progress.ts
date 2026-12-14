export interface ReadingProgressEntry {
  turnNumber: number;
  messageId: string;
  updatedAt: number;
}

const PROGRESS_KEY = "chat-roamer.reading-progress";
const LEGACY_PROGRESS_KEY = "aistudio-archive.reading-progress";

function readStorageMap(key: string): Record<string, ReadingProgressEntry> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, ReadingProgressEntry>;
  } catch {
    return {};
  }
}

function readAllMap(): Record<string, ReadingProgressEntry> {
  const legacy = readStorageMap(LEGACY_PROGRESS_KEY);
  const current = readStorageMap(PROGRESS_KEY);
  return { ...legacy, ...current };
}

function writeAllMap(map: Record<string, ReadingProgressEntry>): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(map));
    localStorage.removeItem(LEGACY_PROGRESS_KEY);
  } catch {
    // 忽略沙盒存储受限
  }
}

export function resolveProgressKey(sourceId: string, id: string): string {
  return `${sourceId}:${id}`;
}

export function getReadingProgress(id: string): ReadingProgressEntry | null {
  if (!id) return null;
  const entry = readAllMap()[id];
  if (
    entry &&
    typeof entry.turnNumber === "number" &&
    entry.turnNumber > 0 &&
    typeof entry.messageId === "string"
  ) {
    return entry;
  }
  return null;
}

export function getReadingProgressForSource(
  sourceId: string,
  id: string,
  map?: Record<string, ReadingProgressEntry>,
): ReadingProgressEntry | null {
  if (!id) return null;
  const sourceMap = map ?? readAllMap();
  const scoped = sourceMap[resolveProgressKey(sourceId, id)];
  const legacy = sourceId === "aistudio" ? sourceMap[id] : undefined;
  const entry = scoped ?? legacy;
  if (
    entry &&
    typeof entry.turnNumber === "number" &&
    entry.turnNumber > 0 &&
    typeof entry.messageId === "string"
  ) {
    return entry;
  }
  return null;
}

export function getAllReadingProgress(): Record<string, ReadingProgressEntry> {
  return readAllMap();
}

export function saveReadingProgress(
  id: string,
  turnNumber: number,
  messageId: string,
): void {
  if (!id || turnNumber < 1 || !messageId) return;
  const map = readAllMap();
  map[id] = {
    turnNumber,
    messageId,
    updatedAt: Date.now(),
  };
  writeAllMap(map);
}

export function clearReadingProgress(id: string): void {
  if (!id) return;
  const map = readAllMap();
  if (id in map) {
    delete map[id];
    writeAllMap(map);
  }
}
