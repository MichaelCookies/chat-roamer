import type {
  ArchiveListResponse,
  ThreadKind,
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
  SearchHit,
  SourceCapabilities,
  SourceId,
} from "../../shared/types";
import type { LocalMetaStore } from "../meta-store";

export interface SourceSearchOptions {
  includeThoughts?: boolean;
  includeArchived?: boolean;
  includeInternal?: boolean;
}

export interface DeepLinkResolution {
  id: string | null;
  exists: boolean;
  archived?: boolean;
  title?: string;
  threadKind?: ThreadKind;
}

export interface ArchiveSourceInstance {
  readonly sourceId: SourceId;
  getRootDir(): string;
  getAllRootDirs?(): string[];
  setRootDir(nextDir: string): Promise<ArchiveListResponse>;
  getProfileConversationCounts?(): Record<string, number>;
  ensureProfileConversationCounts?(): Promise<Record<string, number>>;
  resolveConversationResumeEnv?(conversationId: string): Promise<Record<string, string> | undefined>;
  listConversations(options?: {
    refresh?: boolean;
    live?: boolean;
  }): Promise<ArchiveListResponse>;
  getConversation(id: string, options?: { live?: boolean }): Promise<ConversationDetail | null>;
  updateConversationMeta(
    id: string,
    patch: Partial<ConversationMeta>,
  ): Promise<ConversationMeta | null>;
  renameConversation?(id: string, title: string): Promise<{ id: string; title: string } | null>;
  searchConversations(
    query: string,
    options?: SourceSearchOptions,
  ): Promise<SearchHit[]>;
  resolveDeepLink?(rawInput: string): Promise<DeepLinkResolution>;
  resolveAttachmentPath?(rawPath: string): Promise<string | null>;
  probeActivity?(item: ConversationSummary): Promise<Pick<ConversationSummary, "activityState" | "lastActivityAt"> | null>;
}

export interface ArchiveSourcePlugin {
  id: SourceId;
  name: string;
  title: string;
  description: string;
  icon: string;
  defaultEnabled: boolean;
  defaultDirHint: string;
  capabilities: SourceCapabilities;
  workbench?: import("../../shared/types").ResolvedPluginWorkbench;
  resolveDefaultDir(env: NodeJS.ProcessEnv): string;
  sandboxed?: boolean;
  createInstance(ctx: {
    pluginHost: import("../../core/plugin-host").PluginHost;
    rootDir: string;
    metaStore: LocalMetaStore;
    profiles?: import("./storage-profiles").ResolvedStorageProfile[];
  }): ArchiveSourceInstance;
}
