import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PluginHost } from "../../core/plugin-host";
import type { PluginManifest } from "../../core/plugin-manifest";
import { normalizeMeta } from "../../shared/markdown-export";
import { stripVerbatimPrefix } from "../../shared/text-utils";
import {
  resolvePluginWorkbench,
  type ArchiveListResponse,
  type ConversationDetail,
  type ConversationMeta,
  type ConversationSummary,
  type SearchHit,
} from "../../shared/types";
import type { LocalMetaStore } from "../meta-store";
import { buildProfileEnvRecord, type ResolvedStorageProfile } from "./storage-profiles";
import type {
  ArchiveSourceInstance,
  ArchiveSourcePlugin,
  DeepLinkResolution,
  SourceSearchOptions,
} from "./types";

export function packageSource(manifest: PluginManifest): ArchiveSourcePlugin {
  const { id, name, title, description, defaultDirHint = "", sourceCapabilities = {} } = manifest;
  return {
    id,
    name,
    title,
    description,
    defaultDirHint,
    icon: id,
    capabilities: sourceCapabilities,
    workbench: resolvePluginWorkbench(manifest.workbench),
    sandboxed: true,
    defaultEnabled: manifest.defaultEnabled ?? true,
    resolveDefaultDir(env) {
      const configured = manifest.rootEnv?.map((k) => env[k]?.trim()).find(Boolean);
      if (configured) return path.resolve(configured);
      if (defaultDirHint.startsWith("~/")) {
        return path.resolve(env.USERPROFILE || env.HOME || os.homedir(), defaultDirHint.slice(2));
      }
      return path.resolve(env.ARCHIVE_DATA_DIR?.trim() || process.cwd(), defaultDirHint);
    },
    createInstance({ rootDir, metaStore, pluginHost, profiles }) {
      return new PackageSource(manifest, rootDir, metaStore, pluginHost, profiles);
    },
  };
}

function emptyTotals(): ArchiveListResponse["totals"] {
  return { conversations: 0, turns: 0, tokens: 0, thoughtTokens: 0, groundingReplies: 0 };
}

function isDirectorySync(dirPath: string): boolean {
  if (!dirPath) return false;
  try {
    return fs.statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

export class PackageSource implements ArchiveSourceInstance {
  readonly sourceId: string;
  private profiles: ResolvedStorageProfile[];
  private readonly conversationProfileMap = new Map<string, string>();
  private readonly conversationMetaKeyMap = new Map<string, string>();
  private readonly profileConversationCounts = new Map<string, number>();

  constructor(
    private manifest: PluginManifest,
    private root: string,
    private store: LocalMetaStore,
    private host: PluginHost,
    initialProfiles?: ResolvedStorageProfile[],
  ) {
    this.sourceId = manifest.id;
    const allProfiles =
      initialProfiles && initialProfiles.length > 0
        ? initialProfiles
        : [
            {
              id: "primary",
              label: "默认目录",
              badgeLabel: "默认目录",
              rootDir: root,
              origin: "primary" as const,
              dirExists: isDirectorySync(root),
              enabled: true,
              ...(manifest.storage?.resumeRootEnvKey
                ? {
                    envKey: manifest.storage.resumeRootEnvKey,
                    envKeys: [manifest.storage.resumeRootEnvKey],
                  }
                : {}),
            },
          ];
    this.profiles = allProfiles.filter((p) => p.origin === "primary" || p.enabled !== false);
    const secondaryRoots = this.profiles
      .filter((p) => p.origin !== "primary" && Boolean(p.rootDir))
      .map((p) => p.rootDir);
    host.configureSource(
      this.sourceId,
      host.isEnabled(this.sourceId),
      root,
      host.extraSourceRoots(this.sourceId),
      secondaryRoots,
      host.disabledSourceProfiles(this.sourceId),
      host.sourceProfileAliases(this.sourceId),
    );
  }

  getProfileConversationCounts(): Record<string, number> {
    return Object.fromEntries(this.profileConversationCounts.entries());
  }

  async ensureProfileConversationCounts(): Promise<Record<string, number>> {
    if (this.profileConversationCounts.size === 0) {
      await this.listConversations();
    }
    return this.getProfileConversationCounts();
  }

  getRootDir() {
    return this.root;
  }

  getAllRootDirs(): string[] {
    const dirs = this.profiles.map((p) => p.rootDir).filter(Boolean);
    return dirs.length > 0 ? dirs : this.root ? [this.root] : [];
  }

  async setRootDir(next: string) {
    const dir = path.resolve(next.trim());
    if (!(await fs.promises.stat(dir)).isDirectory()) {
      throw new Error("指定路径不是有效的文件夹");
    }
    this.host.setRootDir(this.sourceId, dir);
    this.root = dir;
    if (this.profiles.length > 0) {
      this.profiles[0] = { ...this.profiles[0], rootDir: dir, dirExists: true };
    }
    this.conversationProfileMap.clear();
    this.conversationMetaKeyMap.clear();
    this.profileConversationCounts.clear();
    return this.listConversations({ refresh: true });
  }

  private get hasMultipleProfiles(): boolean {
    return this.profiles.length > 1;
  }

  private invokeProfile<T>(
    profile: ResolvedStorageProfile,
    hook: string,
    ...args: unknown[]
  ): Promise<T> {
    if (profile.origin === "primary") {
      return this.host.invoke<T>(this.sourceId, hook, ...args);
    }
    return this.host.invokeAtRoot<T>(this.sourceId, profile.rootDir, hook, ...args);
  }

  private stampProfileFields<
    T extends {
      storageProfileId?: string;
      storageProfileLabel?: string;
      clientChannel?: string;
    },
  >(record: T, profile: ResolvedStorageProfile): T {
    if (profile.defaultChannel) {
      record.clientChannel = profile.defaultChannel;
    }
    if (!this.hasMultipleProfiles && !profile.alias) return record;
    record.storageProfileId = profile.id;
    if (profile.origin !== "primary" || profile.alias) {
      record.storageProfileLabel = profile.badgeLabel;
    } else {
      delete record.storageProfileLabel;
    }
    return record;
  }

  private key(item: ConversationSummary) {
    return this.manifest.metadataKey === "filename" ? item.filename : item.id;
  }

  private meta(item: ConversationSummary, all: Record<string, ConversationMeta>) {
    const key = this.key(item);
    return normalizeMeta(
      all[`${this.sourceId}:${key}`] ??
        (this.host.isBuiltin(this.sourceId) ? all[key] : undefined),
    );
  }

  private async listSingleProfile(
    profile: ResolvedStorageProfile,
    options: { refresh?: boolean; live?: boolean },
  ): Promise<ArchiveListResponse> {
    if (!profile.rootDir) {
      return {
        items: [],
        totals: emptyTotals(),
        archiveDir: "",
        source: this.sourceId,
        dirExists: false,
      };
    }
    let list: ArchiveListResponse;
    try {
      list = await this.invokeProfile<ArchiveListResponse>(
        profile,
        "listConversations",
        options,
      );
    } catch (error) {
      if (!String(error).endsWith("插件缺少钩子 listConversations")) {
        if (!isDirectorySync(profile.rootDir)) {
          return {
            items: [],
            totals: emptyTotals(),
            archiveDir: profile.rootDir,
            source: this.sourceId,
            dirExists: false,
          };
        }
        throw error;
      }
      // 最小数据源契约只要求 scanSummaries / readDetail。
      const rows = await this.invokeProfile<{ summary: ConversationSummary }[]>(
        profile,
        "scanSummaries",
        options,
      );
      const items = rows.map((row) => row.summary);
      const totals = emptyTotals();
      totals.conversations = items.length;
      for (const { stats } of items) {
        totals.turns += stats.turnCount ?? 0;
        totals.tokens += stats.totalTokens ?? 0;
        totals.thoughtTokens += stats.thoughtTokens ?? 0;
        totals.groundingReplies += stats.groundingCount ?? 0;
      }
      list = { items, totals, archiveDir: profile.rootDir, source: this.sourceId };
    }
    let dirExists = list.dirExists;
    if (typeof dirExists !== "boolean") {
      dirExists = isDirectorySync(profile.rootDir);
    }
    return { ...list, source: this.sourceId, archiveDir: profile.rootDir, dirExists };
  }

  async listConversations(options: { refresh?: boolean; live?: boolean } = {}) {
    const allMeta = await this.store.getAll();
    if (!this.hasMultipleProfiles) {
      const primary = this.profiles[0];
      const list = await this.listSingleProfile(primary, options);
      this.conversationMetaKeyMap.clear();
      let userVisibleCount = 0;
      for (const item of list.items) {
        item.source = this.sourceId;
        item.meta = this.meta(item, allMeta);
        this.stampProfileFields(item, primary);
        this.conversationProfileMap.set(item.id, primary.id);
        this.conversationMetaKeyMap.set(item.id, this.key(item));
        if (!item.archived && (!item.threadKind || item.threadKind === "user")) {
          userVisibleCount += 1;
        }
      }
      this.profileConversationCounts.set(primary.id, userVisibleCount);
      list.items.sort(
        (a, b) =>
          Number(b.meta.starred) - Number(a.meta.starred) ||
          (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
      );
      return { ...list, workspaceAliases: await this.store.getWorkspaceAliases(this.sourceId) };
    }

    const perProfileLists = await Promise.all(
      this.profiles.map((profile) =>
        this.listSingleProfile(profile, options).then((res) => ({ profile, res })),
      ),
    );

    const mergedById = new Map<
      string,
      { item: ConversationSummary; profile: ResolvedStorageProfile }
    >();
    let anyDirExists = false;
    let hasCounts = false;
    let hasCliCounts = false;

    for (const { profile, res } of perProfileLists) {
      if (res.dirExists) anyDirExists = true;
      if (res.counts) {
        hasCounts = true;
        if (typeof res.counts.cli === "number") hasCliCounts = true;
      }
      let profileVisibleCount = 0;
      for (const rawItem of res.items) {
        if (!rawItem.archived && (!rawItem.threadKind || rawItem.threadKind === "user")) {
          profileVisibleCount += 1;
        }
        const existing = mergedById.get(rawItem.id);
        if (existing) {
          const prevTime = existing.item.endedAt || existing.item.updatedAt || "";
          const nextTime = rawItem.endedAt || rawItem.updatedAt || "";
          if (nextTime <= prevTime) continue;
        }
        mergedById.set(rawItem.id, { item: rawItem, profile });
      }
      this.profileConversationCounts.set(profile.id, profileVisibleCount);
    }

    const items: ConversationSummary[] = [];
    const totals = emptyTotals();
    let activeCount = 0;
    let archivedCount = 0;
    let internalCount = 0;
    let cliCount = 0;

    this.conversationMetaKeyMap.clear();
    for (const { item, profile } of mergedById.values()) {
      item.source = this.sourceId;
      item.meta = this.meta(item, allMeta);
      this.stampProfileFields(item, profile);
      this.conversationProfileMap.set(item.id, profile.id);
      this.conversationMetaKeyMap.set(item.id, this.key(item));
      items.push(item);

      totals.conversations += 1;
      totals.turns += item.stats.turnCount ?? 0;
      totals.tokens += item.stats.totalTokens ?? 0;
      totals.thoughtTokens += item.stats.thoughtTokens ?? 0;
      totals.groundingReplies += item.stats.groundingCount ?? 0;

      if (item.archived) {
        archivedCount += 1;
      } else if (item.threadKind && item.threadKind !== "user") {
        internalCount += 1;
      } else {
        activeCount += 1;
        if (item.clientChannel === "cli") cliCount += 1;
      }
    }

    items.sort(
      (a, b) =>
        Number(b.meta.starred) - Number(a.meta.starred) ||
        (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
    );

    return {
      source: this.sourceId,
      archiveDir: this.root,
      dirExists: anyDirExists,
      ...(hasCounts
        ? {
            counts: {
              active: activeCount,
              archived: archivedCount,
              internal: internalCount,
              ...(hasCliCounts ? { cli: cliCount } : {}),
            },
          }
        : {}),
      items,
      totals,
      workspaceAliases: await this.store.getWorkspaceAliases(this.sourceId),
    };
  }

  private orderedCandidateProfiles(conversationId?: string): ResolvedStorageProfile[] {
    if (!conversationId || this.profiles.length <= 1) return this.profiles;
    const knownId = this.conversationProfileMap.get(conversationId);
    if (!knownId) return this.profiles;
    const known = this.profiles.find((p) => p.id === knownId);
    if (!known) return this.profiles;
    return [known, ...this.profiles.filter((p) => p.id !== knownId)];
  }

  async getConversation(id: string, options: { live?: boolean } = {}) {
    for (const profile of this.orderedCandidateProfiles(id)) {
      if (!profile.rootDir) continue;
      let detail: ConversationDetail | null = null;
      try {
        detail = await this.invokeProfile<ConversationDetail | null>(
          profile,
          "readDetail",
          id,
          options,
        );
      } catch {
        if (this.profiles.length === 1) throw new Error(`读取对话失败：${id}`);
        detail = null;
      }
      if (detail) {
        this.conversationProfileMap.set(id, profile.id);
        this.conversationMetaKeyMap.set(id, this.key(detail));
        const enriched: ConversationDetail = {
          ...detail,
          source: this.sourceId,
          meta: this.meta(detail, await this.store.getAll()),
        };
        return this.stampProfileFields(enriched, profile);
      }
    }
    return null;
  }

  async resolveConversationResumeEnv(
    conversationId: string,
  ): Promise<Record<string, string> | undefined> {
    if (!conversationId) return undefined;
    let profileId = this.conversationProfileMap.get(conversationId);
    if (!profileId && (this.hasMultipleProfiles || this.profiles[0]?.isCustomPrimaryRoot)) {
      const detail = await this.getConversation(conversationId).catch(() => null);
      if (detail) {
        profileId = this.conversationProfileMap.get(conversationId);
      }
    }
    const profile =
      (profileId ? this.profiles.find((p) => p.id === profileId) : undefined) ??
      this.profiles[0];
    if (!profile) return undefined;
    return buildProfileEnvRecord(profile);
  }

  async renameConversation(id: string, title: string) {
    if (!this.manifest.sourceCapabilities?.supportsConversationRename) {
      throw new Error("当前助手不支持底层对话改名");
    }
    const item = await this.getConversation(id);
    if (!item) return null;
    const profileId = this.conversationProfileMap.get(id);
    const profile = this.profiles.find(p => p.id === profileId) ?? this.profiles[0];
    if (!profile) return null;
    const result = await this.invokeProfile<{ id?: string; title?: string }>(profile, "renameConversation", id, title);
    await this.listConversations({ refresh: true });
    return { id, title: result?.title || title };
  }

  async updateConversationMeta(id: string, patch: Partial<ConversationMeta>) {
    let key = this.conversationMetaKeyMap.get(id);
    if (!key) {
      const item = await this.getConversation(id);
      if (!item) return null;
      key = this.key(item);
      this.conversationMetaKeyMap.set(id, key);
    }
    return this.store.updateScoped(
      this.sourceId,
      key,
      patch,
      this.host.isBuiltin(this.sourceId) && this.manifest.metadataKey ? key : undefined,
    );
  }

  private async searchOneProfile(
    profile: ResolvedStorageProfile,
    query: string,
    options: SourceSearchOptions,
  ): Promise<SearchHit[] | null> {
    if (!profile.rootDir) return [];
    try {
      const hits = await this.invokeProfile<SearchHit[]>(
        profile,
        "searchConversations",
        query,
        options,
      );
      return hits.map((hit) => {
        const next: SearchHit = { ...hit, source: this.sourceId };
        this.conversationProfileMap.set(next.conversationId, profile.id);
        return this.stampProfileFields(next, profile);
      });
    } catch (error) {
      if (!String(error).endsWith("插件缺少钩子 searchConversations")) {
        if (!isDirectorySync(profile.rootDir)) return [];
        throw error;
      }
      return null;
    }
  }

  async searchConversations(query: string, options: SourceSearchOptions = {}) {
    const profileResults = await Promise.all(
      this.profiles.map((p) => this.searchOneProfile(p, query, options)),
    );
    if (profileResults.every((r) => r !== null)) {
      const deduped = new Map<string, SearchHit>();
      for (const list of profileResults) {
        for (const hit of list!) {
          if (!deduped.has(hit.conversationId)) {
            deduped.set(hit.conversationId, hit);
          }
        }
      }
      return Array.from(deduped.values()).sort((a, b) => b.totalMatches - a.totalMatches);
    }

    const needle = query.trim().toLowerCase();
    const hits: SearchHit[] = [];
    if (!needle) return hits;
    for (const item of (await this.listConversations()).items) {
      if (
        (item.archived && options.includeArchived === false) ||
        (item.threadKind && item.threadKind !== "user" && !options.includeInternal)
      ) {
        continue;
      }
      const detail = await this.getConversation(item.id);
      if (!detail) continue;
      const matches: SearchHit["matches"] = [];
      for (const msg of detail.messages) {
        for (const inThought of options.includeThoughts ? [false, true] : [false]) {
          const text = (inThought ? msg.thought?.text : msg.text) ?? "";
          const at = text.toLowerCase().indexOf(needle);
          if (at >= 0) {
            matches.push({
              messageId: msg.id,
              turnNumber: msg.turnNumber,
              role: msg.role,
              inThought,
              snippet: text.slice(Math.max(0, at - 64), at + needle.length + 64),
            });
          }
        }
      }
      if (matches.length || item.title.toLowerCase().includes(needle)) {
        hits.push({
          source: this.sourceId,
          conversationId: item.id,
          title: item.title,
          modelLabel: item.modelLabel,
          archived: item.archived,
          cwd: item.cwd,
          updatedAt: item.updatedAt,
          threadKind: item.threadKind,
          ...(item.storageProfileId ? { storageProfileId: item.storageProfileId } : {}),
          ...(item.storageProfileLabel ? { storageProfileLabel: item.storageProfileLabel } : {}),
          totalMatches: matches.length || 1,
          matches: matches.slice(0, 10),
        });
      }
    }
    return hits;
  }

  async resolveDeepLink(input: string) {
    if (!this.manifest.sourceCapabilities?.supportsDeepLink) {
      return { id: null, exists: false };
    }
    let fallback: DeepLinkResolution = { id: null, exists: false };
    for (const profile of this.profiles) {
      if (!profile.rootDir) continue;
      try {
        const res = await this.invokeProfile<DeepLinkResolution>(
          profile,
          "resolveDeepLink",
          input,
        );
        if (res.exists && res.id) {
          this.conversationProfileMap.set(res.id, profile.id);
          return res;
        }
        if (res.id && !fallback.id) fallback = res;
      } catch {
        // continue checking other profiles
      }
    }
    return fallback;
  }

  async probeActivity(item: ConversationSummary) {
    if (!this.host.hasPermission(this.sourceId, "live_status")) return null;
    const profileId = item.storageProfileId ?? this.conversationProfileMap.get(item.id);
    const profile =
      (profileId ? this.profiles.find((p) => p.id === profileId) : undefined) ??
      this.profiles[0];
    if (!profile?.rootDir) return null;
    return this.invokeProfile<
      Pick<ConversationSummary, "activityState" | "lastActivityAt"> | null
    >(profile, "probeActivity", item.id, item);
  }

  async resolveAttachmentPath(raw: string) {
    const cap = this.manifest.sourceCapabilities;
    if (!cap?.attachmentDirs || !this.host.hasPermission(this.sourceId, "read_sessions")) {
      return null;
    }
    const requested = stripVerbatimPrefix(raw);
    for (const profile of this.profiles) {
      if (!profile.rootDir) continue;
      const desc = await this.invokeProfile<{ relative?: string; clipboard?: string } | null>(
        profile,
        "resolveAttachment",
        requested,
        os.tmpdir(),
      ).catch(() => null);
      if (!desc) continue;
      const root = desc.clipboard ? os.tmpdir() : profile.rootDir;
      const rel = desc.clipboard ?? desc.relative;
      if (
        !rel ||
        !/\.(?:png|jpe?g|webp|gif)$/i.test(rel) ||
        /[\\:\0]/.test(rel) ||
        rel.split("/").some((p) => !p || p === "." || p === "..")
      ) {
        continue;
      }
      if (desc.clipboard) {
        if (
          !cap.clipboardPrefix ||
          !rel.startsWith(cap.clipboardPrefix) ||
          !/^[a-f0-9-]{8,64}\.[a-z]+$/i.test(rel.slice(cap.clipboardPrefix.length))
        ) {
          continue;
        }
      } else if (!cap.attachmentDirs.includes(rel.split("/")[0])) {
        continue;
      }
      const file = path.resolve(root, rel);
      if (path.relative(file, requested)) continue;
      try {
        const target = await fs.promises.lstat(file);
        if (!target.isFile() || target.size > 20 * 1024 * 1024) continue;
        const base = await fs.promises.realpath(root);
        if (path.relative(path.resolve(base, rel), await fs.promises.realpath(file))) {
          continue;
        }
        return file;
      } catch {
        continue;
      }
    }
    return null;
  }
}
