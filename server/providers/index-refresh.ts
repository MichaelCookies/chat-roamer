import { setImmediate } from "node:timers/promises";

// 只在预算用尽时排到下一轮事件循环，避免为每条消息创建一个 Promise。
export function timeSlice(ms = 12) {
  let deadline = performance.now() + ms;
  return () => {
    if (performance.now() < deadline) return false;
    deadline = performance.now() + ms;
    return true;
  };
}

export { setImmediate as yieldToIO };

/** 单来源的扫描串行化。每一轮合并期间到达的强刷，保留要求最高的一次。 */
export class IndexRefresh<T> {
  generation = 0;
  snapshot: T | null = null;
  private pending: Promise<T> | null = null;
  private trailing: { build: (generation: number) => Promise<T>; reparse: boolean } | null = null;

  reset() {
    this.generation++;
    this.pending = null;
    this.snapshot = null;
    this.trailing = null;
  }

  load(force: boolean, build: (generation: number) => Promise<T>, reparse = false): Promise<T> {
    if (this.pending) {
      if (force && (!this.trailing || reparse)) this.trailing = { build, reparse };
      return this.pending;
    }
    const generation = this.generation;
    const run = async () => {
      try {
        let next = await build(generation);
        while (generation === this.generation && this.trailing) {
          const runTrailing = this.trailing;
          this.trailing = null;
          next = await runTrailing.build(generation);
        }
        if (generation === this.generation) {
          this.snapshot = next;
          return next;
        }
        // 旧请求只能观察新根的结果，不能把旧目录的记录交给调用者。
        if (this.pending) return this.pending;
        if (this.snapshot) return this.snapshot;
        throw new Error("来源目录已切换，请重试");
      } finally {
        if (generation === this.generation) {
          this.pending = null;
          this.trailing = null;
        }
      }
    };
    this.pending = run();
    return this.pending;
  }
}
