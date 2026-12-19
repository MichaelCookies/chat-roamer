const names: Record<string, string> = {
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

// AI Studio 的 models/ 前缀仅属于原始标识，版本、产品名和预览后缀均保留。
export function formatGeminiModelName(rawId: string): string {
  const id = rawId.trim().replace(/^models\//i, "");
  if (Object.hasOwn(names, id)) return names[id];
  return id.split("-").filter(Boolean).map(part => {
    if (/^(tts|er|ai|it|ocr)$/i.test(part)) return part.toUpperCase();
    return part[0].toUpperCase() + part.slice(1);
  }).join(" ").replace(/Flash Lite\b/g, "Flash-Lite") || "Gemini";
}
