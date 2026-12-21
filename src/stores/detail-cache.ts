import { markRaw, reactive } from "vue";
import type { ConversationDetail, SourceId } from "../../shared/types";

const MAX_DETAIL_CACHE_PER_SOURCE = 12;

export interface DetailCacheBucketRef {
  localOverlayIds: Record<string, boolean>;
}

// 使用模块级非响应式 Map + markRaw + LRU 限制承载大型 ConversationDetail，避免深层 Proxy 膨胀
const detailsCacheBySource = new Map<
  SourceId,
  Map<string, ConversationDetail>
>();

function freezeHeavyDetail(raw: ConversationDetail): ConversationDetail {
  return {
    ...raw,
    meta: reactive({
      starred: Boolean(raw.meta.starred),
      tags: [...raw.meta.tags],
      note: raw.meta.note,
    }),
    messages: markRaw(raw.messages),
    environmentInfo: markRaw(raw.environmentInfo),
    citations: markRaw(raw.citations),
    pendingInputs: markRaw(raw.pendingInputs),
    ...(raw.rawMeta ? { rawMeta: markRaw(raw.rawMeta) } : {}),
  };
}

function getSourceDetailCache(
  sourceId: SourceId,
): Map<string, ConversationDetail> {
  let map = detailsCacheBySource.get(sourceId);
  if (!map) {
    map = new Map<string, ConversationDetail>();
    detailsCacheBySource.set(sourceId, map);
  }
  return map;
}

export function getCachedDetail(
  sourceId: SourceId,
  id: string,
): ConversationDetail | undefined {
  const map = detailsCacheBySource.get(sourceId);
  if (!map) return undefined;
  const hit = map.get(id);
  if (!hit) return undefined;
  map.delete(id);
  map.set(id, hit);
  return hit;
}

export function setCachedDetail(
  sourceId: SourceId,
  id: string,
  detail: ConversationDetail,
  bucket: DetailCacheBucketRef,
): ConversationDetail {
  const wrapped = freezeHeavyDetail(detail);
  const map = getSourceDetailCache(sourceId);
  map.delete(id);
  map.set(id, wrapped);

  let nonOverlayCount = 0;
  for (const key of map.keys()) {
    if (!bucket.localOverlayIds[key]) {
      nonOverlayCount += 1;
    }
  }
  if (nonOverlayCount > MAX_DETAIL_CACHE_PER_SOURCE) {
    for (const key of map.keys()) {
      if (nonOverlayCount <= MAX_DETAIL_CACHE_PER_SOURCE) break;
      if (!bucket.localOverlayIds[key]) {
        map.delete(key);
        nonOverlayCount -= 1;
      }
    }
  }
  return wrapped;
}

export function clearSourceDetailCache(
  sourceId: SourceId,
  preserveLocalOverlays = false,
  bucket?: DetailCacheBucketRef,
): void {
  if (!preserveLocalOverlays) {
    detailsCacheBySource.delete(sourceId);
    return;
  }
  const map = detailsCacheBySource.get(sourceId);
  if (!map || !bucket) {
    detailsCacheBySource.delete(sourceId);
    return;
  }
  for (const key of Array.from(map.keys())) {
    if (!bucket.localOverlayIds[key]) {
      map.delete(key);
    }
  }
}
