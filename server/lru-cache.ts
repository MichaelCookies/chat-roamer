import type { ConversationDetail } from "../shared/types";

export interface LruCacheOptions {
  maxEntries: number;
  maxWeightBytes?: number;
}

interface CacheNode<V> {
  value: V;
  weight: number;
}

/**
 * 估算单篇会话详情的内存占用（覆盖消息文本、思考文本、工具步骤与 Base64 内嵌图）。
 */
export function estimateDetailWeight(detail: ConversationDetail): number {
  let bytes = Math.min(detail.sizeBytes || 0, 2 * 1024 * 1024);
  for (const msg of detail.messages) {
    bytes += (msg.text?.length ?? 0) * 2;
    if (msg.thought?.text) {
      bytes += msg.thought.text.length * 2;
    }
    if (msg.attachments) {
      for (const att of msg.attachments) {
        bytes += att.dataUrl?.length ?? 0;
      }
    }
    if (msg.toolCalls) {
      for (const tc of msg.toolCalls) {
        bytes += (tc.input?.length ?? 0) * 2 + (tc.output?.length ?? 0) * 2;
      }
    }
  }
  return Math.max(1024, bytes);
}

/**
 * 基于访问顺序与容量/字节权重上限的通用 LRU 缓存。
 */
export class LruCache<K, V> {
  private readonly maxEntries: number;
  private readonly maxWeightBytes?: number;
  private readonly map = new Map<K, CacheNode<V>>();
  private totalWeight = 0;

  constructor(options: LruCacheOptions) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.maxWeightBytes = options.maxWeightBytes;
  }

  get size(): number {
    return this.map.size;
  }

  get weight(): number {
    return this.totalWeight;
  }

  get(key: K): V | undefined {
    const node = this.map.get(key);
    if (!node) return undefined;
    this.map.delete(key);
    this.map.set(key, node);
    return node.value;
  }

  set(key: K, value: V, weight = 1024): void {
    const safeWeight = Math.max(1, weight);
    const existing = this.map.get(key);
    if (existing) {
      this.totalWeight -= existing.weight;
      this.map.delete(key);
    }
    this.map.set(key, { value, weight: safeWeight });
    this.totalWeight += safeWeight;
    this.evictIfNeeded();
  }

  delete(key: K): boolean {
    const existing = this.map.get(key);
    if (!existing) return false;
    this.totalWeight -= existing.weight;
    return this.map.delete(key);
  }

  clear(): void {
    this.map.clear();
    this.totalWeight = 0;
  }

  keys(): IterableIterator<K> {
    return this.map.keys();
  }

  private evictIfNeeded(): void {
    while (
      this.map.size > this.maxEntries ||
      (this.maxWeightBytes !== undefined &&
        this.totalWeight > this.maxWeightBytes &&
        this.map.size > 1)
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.delete(oldestKey);
    }
  }
}
