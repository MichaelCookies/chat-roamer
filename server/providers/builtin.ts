import { AiStudioSourcePlugin } from "./aistudio";
import { AntigravitySourcePlugin } from "./antigravity";
import { ClaudeSourcePlugin } from "./claude";
import { CodexSourcePlugin } from "./codex";
import type { ArchiveSourcePlugin } from "./types";

/**
 * 内置数据源插件注册列表；后续接入其他插件仅需在此追加。
 */
export const BUILTIN_SOURCE_PLUGINS: ArchiveSourcePlugin[] = [
  AiStudioSourcePlugin,
  CodexSourcePlugin,
  ClaudeSourcePlugin,
  AntigravitySourcePlugin,
];
