// 包自身的 version 与应用版本均不参与格式协商。先判断版本，再校验该版本的字段。
export const THEME_SCHEMA_VERSION = 3;
export function assertThemeSchemaVersion(value: unknown): asserts value is 1 | 2 | 3 {
  if (value === 1 || value === 2 || value === THEME_SCHEMA_VERSION) return;
  if (typeof value === "number" && Number.isSafeInteger(value) && value > THEME_SCHEMA_VERSION) {
    throw new Error("此主题包需要更新版本的会话漫游机，请更新应用后重试。");
  }
  throw new Error("主题包的格式版本无效，请检查文件。");
}

const FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "css",
  "rawCss",
  "style",
  "script",
  "uiContract",
  "cssVars",
  "tokens",
]);

export function assertPlainObject(val: unknown, label: string): Record<string, unknown> {
  if (!val || typeof val !== "object" || Array.isArray(val)) {
    throw new Error(`${label} 必须是 JSON 对象`);
  }
  const proto = Object.getPrototypeOf(val);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} 包含非法原型`);
  }
  for (const key of Object.getOwnPropertyNames(val)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} 包含禁止的字段：${key}`);
    }
  }
  return val as Record<string, unknown>;
}

export function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string,
): void {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} 包含未授权的字段：${key}`);
    }
  }
}
