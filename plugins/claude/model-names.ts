type ModelName = { name: string; shortName: string };
export const shorthand: Record<string, ModelName> = {
  sonnet: { name: "Claude Sonnet", shortName: "Sonnet" },
  opus: { name: "Claude Opus", shortName: "Opus" },
  opusplan: { name: "Opus 规划 + Sonnet 执行", shortName: "OpusPlan" },
  haiku: { name: "Claude Haiku", shortName: "Haiku" },
  fable: { name: "Claude Fable", shortName: "Fable" },
  default: { name: "Claude 默认模型", shortName: "默认模型" },
};

export function formatClaudeModelName(id: string): ModelName {
  const key = id.trim().toLowerCase().replace(/\[1m\]$/, "").replace(/-\d{8}$/, "");
  const tag = /\[1m\]$/i.test(id) ? " (1M)" : "";
  if (Object.hasOwn(shorthand, key)) {
    const alias = shorthand[key];
    return { name: alias.name + tag, shortName: alias.shortName + tag };
  }
  const shortName = key.replace(/^claude-/, "").replace(/^(\d+(?:-\d+)?)-(opus|sonnet|haiku)$/, "$2-$1")
    .replace(/(\d+)-(\d+)(?=-|$)/, "$1.$2")
    .replace(/-thinking$/, " (Thinking)").replace(/-/g, " ").replace(/\b[a-z]/g, c => c.toUpperCase()) + tag;
  return { name: key.startsWith("claude-") || shortName === id ? "Claude " + shortName : shortName, shortName };
}

export const CLAUDE_MODEL_ALIASES = Object.fromEntries([
  ...Object.keys(shorthand), "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
  "claude-mythos-5-2", "claude-mythos-5-1", "claude-mythos-5",
  "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5", "claude-sonnet-5",
  "claude-opus-4-8", "claude-opus-4-7", "claude-opus-4-6", "claude-sonnet-4-6",
  "claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-1",
  "claude-opus-4", "claude-sonnet-4", "claude-3-7-sonnet", "claude-3-5-sonnet", "claude-3-5-haiku",
  "claude-3-opus", "claude-3-sonnet", "claude-3-haiku",
].map(id => [id, formatClaudeModelName(id)]));
