import type {
  ConversationDetail,
  ConversationMeta,
  ConversationSummary,
} from "./types";

export const DEFAULT_META: ConversationMeta = {
  starred: false,
  tags: [],
  note: "",
};

/**
 * 规范化会话自定义元信息（收藏、去重标签、批注）。
 */
export function normalizeMeta(
  input?: Partial<ConversationMeta> | null,
): ConversationMeta {
  return {
    starred: Boolean(input?.starred),
    tags: Array.from(
      new Set(
        (Array.isArray(input?.tags) ? input.tags : [])
          .map((item) => (typeof item === "string" ? item.trim() : ""))
          .filter(Boolean),
      ),
    ),
    note: typeof input?.note === "string" ? input.note : "",
  };
}

/**
 * 校验并规范化 ISO-8601 时间字符串。
 */
export function parseValidIso(val: unknown): string | undefined {
  if (typeof val !== "string" || !val.trim()) return undefined;
  const ms = Date.parse(val);
  if (Number.isNaN(ms)) return undefined;
  return new Date(ms).toISOString();
}

/**
 * 从推理文本提取加粗步骤小标题。
 */
export function extractThoughtSteps(text: string): string[] {
  const steps: string[] = [];
  const regex = /^\*\*([^*\n]{2,80})\*\*$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const title = match[1].trim();
    if (title && !steps.includes(title)) {
      steps.push(title);
    }
  }
  return steps;
}

/**
 * 将 `ConversationDetail` 投影为轻量的列表摘要 `ConversationSummary`。
 */
export function toConversationSummary(
  detail: ConversationDetail,
): ConversationSummary {
  return {
    id: detail.id,
    source: detail.source,
    filename: detail.filename,
    title: detail.title,
    model: detail.model,
    modelLabel: detail.modelLabel,
    sizeBytes: detail.sizeBytes,
    updatedAt: detail.updatedAt,
    startedAt: detail.startedAt,
    endedAt: detail.endedAt,
    preview: detail.preview,
    hasSystemInstruction: detail.hasSystemInstruction,
    searchEnabled: detail.searchEnabled,
    ...(detail.sourceUri ? { sourceUri: detail.sourceUri } : {}),
    ...(detail.cwd ? { cwd: detail.cwd } : {}),
    ...(detail.gitBranch ? { gitBranch: detail.gitBranch } : {}),
    ...(detail.archived !== undefined ? { archived: detail.archived } : {}),
    ...(detail.clientChannel ? { clientChannel: detail.clientChannel } : {}),
    ...(detail.clientChannelLabel
      ? { clientChannelLabel: detail.clientChannelLabel }
      : {}),
    ...(detail.threadKind ? { threadKind: detail.threadKind } : {}),
    ...(detail.threadKindLabel
      ? { threadKindLabel: detail.threadKindLabel }
      : {}),
    ...(detail.parentThreadId ? { parentThreadId: detail.parentThreadId } : {}),
    ...(detail.segmentCount !== undefined
      ? { segmentCount: detail.segmentCount }
      : {}),
    stats: detail.stats,
    meta: detail.meta,
  };
}

/**
 * 将标准对话详情导出为 Markdown 文本，按配置决定是否包含思考过程、联网引用及环境元信息。
 */
export function exportConversationToMarkdown(
  detail: ConversationDetail,
  options: {
    includeThoughts?: boolean;
    includeGrounding?: boolean;
    includeSettings?: boolean;
  } = {},
): string {
  const {
    includeThoughts = false,
    includeGrounding = true,
    includeSettings = true,
  } = options;

  const lines: string[] = [`# ${detail.title}`, ""];

  if (includeSettings) {
    lines.push(`- **来源**：\`${detail.source}\``);
    lines.push(`- **模型**：\`${detail.model}\``);
    if (detail.startedAt && detail.endedAt) {
      lines.push(
        `- **对话时间**：${detail.startedAt.slice(0, 16).replace("T", " ")} ~ ${detail.endedAt.slice(0, 16).replace("T", " ")} UTC`,
      );
    }
    lines.push(
      `- **对话轮次**：${detail.stats.turnCount} 轮`,
      `- **Token 统计**：总计 ${detail.stats.totalTokens.toLocaleString()}（输入 ${detail.stats.userTokens.toLocaleString()} / 回复 ${detail.stats.modelTokens.toLocaleString()} / 思考 ${detail.stats.thoughtTokens.toLocaleString()}）`,
    );
    for (const item of detail.environmentInfo) {
      if (item.label && item.value) {
        lines.push(`- **${item.label}**：\`${item.value}\``);
      }
    }
    lines.push(`- **源文件**：\`${detail.filename}\``, "");
    if (detail.systemInstruction) {
      lines.push("## 系统提示词", "", detail.systemInstruction, "");
    }
  }

  let lastHeadingTurn = -1;
  for (const msg of detail.messages) {
    const timeSuffix = msg.createTime
      ? ` (${msg.createTime.slice(0, 16).replace("T", " ")} UTC)`
      : "";

    if (msg.role === "user") {
      lastHeadingTurn = msg.turnNumber;
      lines.push("---", "", `## 第 ${msg.turnNumber} 轮${timeSuffix}`, "");
      if (msg.attachments && msg.attachments.length > 0) {
        for (let i = 0; i < msg.attachments.length; i += 1) {
          const att = msg.attachments[i];
          if (att.url) {
            lines.push(`- [${att.label} #${i + 1}](${att.url})`);
          } else {
            lines.push(`- [${att.label}]`);
          }
        }
        lines.push("");
      }
      if (msg.questionReplies && msg.questionReplies.length > 0) {
        for (const item of msg.questionReplies) {
          lines.push(`- **${item.question}**：${item.answer}`);
        }
        lines.push("");
      }
      if (msg.annotations && msg.annotations.length > 0) {
        for (const item of msg.annotations) {
          const scope = item.sourceLabel ? `（${item.sourceLabel}）` : "";
          if (item.kind === "approval") {
            lines.push(`- **文档批准${scope}**：${item.comment || "已批准该文档"}`);
            continue;
          }
          if (item.kind === "quote") {
            const quoted = item.target ? `「${item.target}」` : "";
            const reply = item.comment ? ` ${item.comment}` : "";
            lines.push(`- **引用**：${quoted}${reply}`);
            continue;
          }
          const quote = item.target ? `「${item.target}」 ` : "";
          lines.push(`- **批注${scope}**：${quote}${item.comment}`);
        }
        lines.push("");
      }
      if (msg.text) {
        lines.push(msg.text, "");
      }
      continue;
    }

    if (lastHeadingTurn !== msg.turnNumber) {
      lastHeadingTurn = msg.turnNumber;
      lines.push("---", "", `## 第 ${msg.turnNumber} 轮`, "");
    }
    const modelSuffix = msg.model ? ` ${msg.model}` : "";
    lines.push(`### AI${modelSuffix}${timeSuffix}`, "");

    if (includeThoughts && msg.thought) {
      lines.push(
        "<details>",
        `<summary>思考过程（${msg.thought.tokenCount} tokens）</summary>`,
        "",
        msg.thought.text,
        "",
        "</details>",
        "",
      );
    }

    if (msg.errorMessage) {
      lines.push(`> **请求异常**：${msg.errorMessage}`, "");
    }

    if (msg.toolCalls && msg.toolCalls.length > 0) {
      lines.push(
        "<details>",
        `<summary>工具操作（${msg.toolCalls.length} 步）</summary>`,
        "",
      );
      for (let i = 0; i < msg.toolCalls.length; i += 1) {
        const step = msg.toolCalls[i];
        const statusText = step.status ? ` [${step.status}]` : "";
        lines.push(`${i + 1}. **${step.kind}**：\`${step.title}\`${statusText}`);
      }
      lines.push("", "</details>", "");
    }

    if (msg.attachments && msg.attachments.length > 0) {
      for (let i = 0; i < msg.attachments.length; i += 1) {
        const att = msg.attachments[i];
        lines.push(
          att.url ? `- [${att.label} #${i + 1}](${att.url})` : `- [${att.label}]`,
        );
      }
      lines.push("");
    }

    if (msg.text) {
      lines.push(msg.text, "");
    }

    if (msg.questionPrompts && msg.questionPrompts.length > 0) {
      for (const prompt of msg.questionPrompts) {
        const heading = prompt.header || prompt.question;
        lines.push(`**${heading}**`);
        if (prompt.header && prompt.header !== prompt.question) {
          lines.push("", prompt.question);
        }
        for (const opt of prompt.options) {
          const checked =
            prompt.selectedAnswer &&
            opt.trim() === prompt.selectedAnswer.trim()
              ? "x"
              : " ";
          lines.push(`- [${checked}] ${opt}`);
        }
        lines.push("");
      }
    }

    if (includeGrounding && msg.grounding) {
      if (msg.grounding.webSearchQueries.length > 0) {
        lines.push(
          `> **搜索检索词**：${msg.grounding.webSearchQueries.join("  ")}`,
          "",
        );
      }
      if (msg.grounding.groundingSources.length > 0) {
        lines.push("**参考来源**：");
        for (const src of msg.grounding.groundingSources) {
          lines.push(`${src.referenceNumber}. [${src.title}](${src.uri})`);
        }
        lines.push("");
      }
    }
  }

  return lines.join("\n").trim() + "\n";
}
