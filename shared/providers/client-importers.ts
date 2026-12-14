import type { ConversationDetail, SourceId } from "../types";

export interface ClientFileImportInfo {
  filename: string;
  sizeBytes: number;
  updatedAt: string;
}

type ClientImporterFn = (
  rawText: string,
  fileInfo: ClientFileImportInfo,
) => Promise<ConversationDetail | null>;

const CLIENT_IMPORTERS: Record<SourceId, ClientImporterFn> = {
  aistudio: async (rawText, fileInfo) => {
    const { parseAiStudioJson } = await import("./aistudio-parser");
    return parseAiStudioJson(rawText, fileInfo);
  },
};

export function supportsClientFileImport(sourceId: SourceId): boolean {
  return Object.prototype.hasOwnProperty.call(CLIENT_IMPORTERS, sourceId);
}

/**
 * 按插件 ID 动态加载对应的纯前端文件解析器，避免 Store 层静态硬编码特定数据源。
 */
export async function parseClientImportFile(
  sourceId: SourceId,
  rawText: string,
  fileInfo: ClientFileImportInfo,
): Promise<ConversationDetail | null> {
  const loader = CLIENT_IMPORTERS[sourceId];
  if (!loader) return null;
  return loader(rawText, fileInfo);
}
