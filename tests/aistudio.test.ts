import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { exportConversationToMarkdown } from "../shared/markdown-export";
import {
  decodeConversationId,
  encodeConversationId,
  formatConversationTitle,
  parseAiStudioJson,
} from "../shared/providers/aistudio-parser";

test("encodeConversationId & decodeConversationId round-trip Chinese and punctuation", () => {
  const names = [
    "A Mother's Honest Cravings",
    "Chain Rule_ Composite Function Differentiation",
    "_同等待遇_的社会关系分量",
    "吃醋：不安全感與關係恐懼",
    "自我和解与未来期许",
  ];
  for (const name of names) {
    const id = encodeConversationId(name);
    assert.match(id, /^[A-Za-z0-9_-]+$/);
    assert.equal(decodeConversationId(id), name);
  }
  assert.equal(decodeConversationId("invalid!@#"), null);
});

test("formatConversationTitle normalizes underscores", () => {
  assert.equal(
    formatConversationTitle("_同等待遇_的社会关系分量"),
    "「同等待遇」的社会关系分量",
  );
  assert.equal(
    formatConversationTitle("Chain Rule_ Composite Function Differentiation"),
    "Chain Rule: Composite Function Differentiation",
  );
});

test("parseAiStudioJson parses streaming parts, thought, grounding, attachments, citations, and systemInstruction from synthetic fixture", () => {
  const tinyPngBase64 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

  const synthetic = JSON.stringify({
    runSettings: {
      model: "models/gemini-2.5-pro",
      temperature: 0.7,
      topP: 0.95,
      enableSearchAsATool: true,
    },
    systemInstruction: {
      text: "请使用简洁客观的中文回答。",
    },
    citations: [{ uri: "https://example.com/spec" }],
    chunkedPrompt: {
      chunks: [
        {
          role: "user",
          driveImage: { id: "drive-img-1" },
          tokenCount: 258,
          createTime: "2026-06-01T10:00:00Z",
        },
        {
          role: "user",
          driveDocument: { id: "drive-doc-1" },
          tokenCount: 120,
          createTime: "2026-06-01T10:00:01Z",
        },
        {
          role: "user",
          inlineImage: {
            mimeType: "image/png",
            displayName: "sample.png",
            data: tinyPngBase64,
          },
          text: "请帮我检查这两张图和文档里的公式 $E=mc^2$。",
          tokenCount: 40,
          createTime: "2026-06-01T10:00:02Z",
        },
        {
          role: "model",
          isThought: true,
          text: "**分析用户上传材料**\n\n确认公式与结构。",
          tokenCount: 80,
          createTime: "2026-06-01T10:00:05Z",
        },
        {
          role: "model",
          text: "这是完整的回复内容。",
          parts: [{ text: "这是完整的回复内容。" }],
          tokenCount: 64,
          finishReason: "STOP",
          createTime: "2026-06-01T10:00:10Z",
          grounding: {
            webSearchQueries: ["质能方程 推导"],
            groundingSources: [
              {
                referenceNumber: 1,
                title: "Physics Reference",
                uri: "https://example.org/physics",
              },
            ],
          },
        },
        {
          role: "user",
          unknownAudio: { id: "audio-1" },
          tokenCount: 12,
        },
        {
          role: "user",
          text: "再检查一下异常提示",
        },
        {
          role: "model",
          errorMessage: "Quota exceeded temporarily",
          text: "",
        },
      ],
    },
  });

  const detail = parseAiStudioJson(synthetic, {
    filename: "Demo_ Archive Fixture.json",
    sizeBytes: synthetic.length,
    updatedAt: "2026-06-01T10:05:00.000Z",
  });

  assert.ok(detail);
  assert.equal(detail.source, "aistudio");
  assert.equal(detail.title, "Demo: Archive Fixture");
  assert.equal(detail.stats.turnCount, 2);
  assert.equal(detail.stats.thoughtCount, 1);
  assert.equal(detail.stats.groundingCount, 1);
  assert.equal(detail.stats.attachmentCount, 4);
  assert.ok(detail.hasSystemInstruction);
  assert.deepEqual(detail.citations, ["https://example.com/spec"]);
  assert.ok(detail.environmentInfo.length >= 4);

  // 第 1 轮连续 user chunks 应合并进同一条 user 消息，且不含重复 text
  assert.equal(detail.messages[0].role, "user");
  assert.equal(detail.messages[0].attachments?.length, 3);
  assert.equal(detail.messages[0].attachments?.[0].kind, "externalLink");
  assert.equal(detail.messages[0].attachments?.[2].kind, "image");
  assert.equal(detail.messages[1].text, "这是完整的回复内容。");
  assert.equal(detail.messages[1].thought?.steps[0], "分析用户上传材料");
  assert.equal(detail.messages[2].attachments?.[0].kind, "unsupported");
  assert.equal(detail.messages[3].errorMessage, "Quota exceeded temporarily");

  const mdWithout = exportConversationToMarkdown(detail, {
    includeThoughts: false,
  });
  const mdWith = exportConversationToMarkdown(detail, {
    includeThoughts: true,
  });
  assert.ok(!mdWithout.includes("<summary>思考过程"));
  assert.ok(mdWith.includes("<summary>思考过程"));
  assert.ok(mdWith.includes("**来源**：`aistudio`"));
});

test("parseAiStudioJson parses archive files from isolated temp directory", (t) => {
  const archiveDir = fs.mkdtempSync(path.join(os.tmpdir(), "aistudio-isolated-"));
  t.after(() => fs.rmSync(archiveDir, { recursive: true, force: true }));

  const samplePath = path.join(archiveDir, "离线合成归档_示例.json");
  fs.writeFileSync(
    samplePath,
    JSON.stringify({
      runSettings: { model: "models/gemini-2.5-pro", temperature: 0.7 },
      chunkedPrompt: {
        chunks: [
          { role: "user", text: "总结要点", tokenCount: 6 },
          { role: "model", text: "1. 隔离测试夹具。\n2. 不读真实归档。", tokenCount: 18 },
        ],
      },
    }),
    "utf-8",
  );

  const stat = fs.statSync(samplePath);
  const detail = parseAiStudioJson(fs.readFileSync(samplePath, "utf-8"), {
    filename: path.basename(samplePath),
    sizeBytes: stat.size,
    updatedAt: stat.mtime.toISOString(),
  });
  assert.ok(detail);
  assert.equal(detail.stats.turnCount, 1);
  assert.match(detail.messages[1].text, /不读真实归档/);
});
