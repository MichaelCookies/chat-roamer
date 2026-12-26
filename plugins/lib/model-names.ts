export type VendorModelDisplayName = { name: string; shortName: string };

export const CLAUDE_MODEL_SHORTHAND: Record<string, VendorModelDisplayName> = {
  sonnet: { name: "Claude Sonnet", shortName: "Sonnet" },
  opus: { name: "Claude Opus", shortName: "Opus" },
  opusplan: { name: "Opus 规划 + Sonnet 执行", shortName: "OpusPlan" },
  haiku: { name: "Claude Haiku", shortName: "Haiku" },
  fable: { name: "Claude Fable", shortName: "Fable" },
  default: { name: "Claude 默认模型", shortName: "默认模型" },
};

export function formatClaudeModelName(id: string): VendorModelDisplayName {
  const key = id.trim().toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");
  const tag = /\[1m\]$/i.test(id) ? " (1M)" : "";
  if (Object.hasOwn(CLAUDE_MODEL_SHORTHAND, key)) {
    const alias = CLAUDE_MODEL_SHORTHAND[key];
    return { name: alias.name + tag, shortName: alias.shortName + tag };
  }
  const shortName =
    key
      .replace(/^claude-/, "")
      .replace(/^(\d+(?:-\d+)?)-(opus|sonnet|haiku)$/, "$2-$1")
      .replace(/(\d+)-(\d+)(?=-|$)/, "$1.$2")
      .replace(/-thinking$/, " (Thinking)")
      .replace(/-/g, " ")
      .replace(/\b[a-z]/g, (c) => c.toUpperCase()) + tag;
  return {
    name: key.startsWith("claude-") || shortName === id ? `Claude ${shortName}` : shortName,
    shortName,
  };
}

export const CLAUDE_MODEL_ALIASES: Record<string, VendorModelDisplayName> = Object.fromEntries(
  [
    ...Object.keys(CLAUDE_MODEL_SHORTHAND),
    "claude-fable-5-2",
    "claude-fable-5-1",
    "claude-fable-5",
    "claude-mythos-5-2",
    "claude-mythos-5-1",
    "claude-mythos-5",
    "claude-opus-5-5",
    "claude-sonnet-5-5",
    "claude-haiku-5-5",
    "claude-opus-5",
    "claude-sonnet-5",
    "claude-opus-4-8",
    "claude-opus-4-7",
    "claude-opus-4-6",
    "claude-sonnet-4-6",
    "claude-opus-4-5",
    "claude-sonnet-4-5",
    "claude-haiku-4-5",
    "claude-opus-4-1",
    "claude-opus-4",
    "claude-sonnet-4",
    "claude-3-7-sonnet",
    "claude-3-5-sonnet",
    "claude-3-5-haiku",
    "claude-3-opus",
    "claude-3-sonnet",
    "claude-3-haiku",
  ].map((id) => [id, formatClaudeModelName(id)]),
);

const GEMINI_DISPLAY_NAMES: Record<string, string> = {
  "gemini-pro-latest": "Gemini Pro",
  "gemini-flash-latest": "Gemini Flash",
  "gemini-flash-lite-latest": "Gemini Flash-Lite",
  "gemini-nano-banana-3": "Nano Banana 3",
  "gemini-nano-banana-2.1": "Nano Banana 2.1",
  "gemini-3.1-flash-image": "Nano Banana 2",
  "gemini-3.1-flash-lite-image": "Nano Banana 2 Lite",
  "gemini-3-pro-image": "Nano Banana Pro",
  "gemini-omni-1.2-flash": "Gemini Omni Flash",
};

/** AI Studio 的 models/ 前缀仅属于原始标识，版本、产品名和预览后缀均保留。 */
export function formatGeminiModelName(rawId: string): string {
  const id = rawId.trim().replace(/^models\//i, "");
  if (Object.hasOwn(GEMINI_DISPLAY_NAMES, id)) return GEMINI_DISPLAY_NAMES[id];
  return (
    id
      .split("-")
      .filter(Boolean)
      .map((part) => {
        if (/^(tts|er|ai|it|ocr)$/i.test(part)) return part.toUpperCase();
        return part[0].toUpperCase() + part.slice(1);
      })
      .join(" ")
      .replace(/Flash Lite\b/g, "Flash-Lite") || "Gemini"
  );
}
