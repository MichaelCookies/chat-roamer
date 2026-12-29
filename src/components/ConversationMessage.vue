<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import type {
  ChatMessage,
  MessageAttachment,
  UserAnnotationItem,
} from "../../shared/types";
import { formatDateTime } from "../lib/format";
import {
  enhanceCodeBlocks,
  renderMarkdownHtml,
  writeClipboard,
} from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import { resolveModelDisplayBadges, useModelCatalog } from "../composables/useModelCatalog";
import { useTheme } from "../theme/plugin";
import { UiAlert, UiAvatar, UiBadge, UiButton, UiCard, UiDialog, UiDisclosure, UiIcon, UiIconButton } from "./ui";

const props = withDefaults(
  defineProps<{
    message: ChatMessage;
    sourceId?: string;
    forceThoughtExpanded: boolean | null;
    forceToolsExpanded?: boolean | null;
    highlighted?: boolean;
  }>(),
  {
    sourceId: "",
  },
);

const theme = useTheme();
const sources = useSourcesStore();
const { showRawParams, entryFor } = useModelCatalog();

const modelDisplayBadges = computed(() =>
  resolveModelDisplayBadges({
    rawModel: props.message.model,
    rawEffort: props.message.reasoningEffort,
    sourceId: props.sourceId,
    catalog: props.sourceId ? entryFor(props.sourceId).catalog : null,
    showRaw: showRawParams.value,
  }),
);
const proseRef = ref<HTMLElement | null>(null);
const thoughtExpanded = ref(false);
const thoughtMounted = ref(false);
const toolsExpanded = ref(false);
const toolsMounted = ref(false);
const copied = ref(false);
const previewAttachment = ref<MessageAttachment | null>(null);
const brokenImageKeys = ref<Record<string, boolean>>({});

const isLargeThought = computed(() => (props.message.thought?.text.length ?? 0) > 12000);
const isLargeTools = computed(() => (props.message.toolCalls?.length ?? 0) > 15);
const shouldRenderUserMarkdown = computed(
  () => props.message.role === "user" && theme.renderUserMarkdown.value,
);

const renderedBody = computed(() => {
  if (props.message.role === "user" && !shouldRenderUserMarkdown.value) {
    return "";
  }
  return renderMarkdownHtml(props.message.text, {
    highlightSlashCommands: props.message.role === "user",
  });
});

const userTextSegments = computed(() => {
  const raw = props.message.text || "";
  if (!raw || shouldRenderUserMarkdown.value) return [];
  const segs: Array<{ kind: "text" | "cmd"; value: string }> = [];
  const re = /(^|\n)(\/[a-z][a-z0-9_-]{1,31})(?=[ \t\r\n]|$)/gi;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(raw)) !== null) {
    const prefix = match[1] ?? "";
    const cmd = match[2] ?? "";
    const cmdStart = match.index + prefix.length;
    if (cmdStart > lastIndex) {
      segs.push({ kind: "text", value: raw.slice(lastIndex, cmdStart) });
    }
    segs.push({ kind: "cmd", value: cmd });
    lastIndex = cmdStart + cmd.length;
  }
  if (lastIndex < raw.length) {
    segs.push({ kind: "text", value: raw.slice(lastIndex) });
  }
  return segs;
});

const annotationGroups = computed(() => {
  const items = props.message.annotations ?? [];
  const groups: Array<{
    sourceLabel: string;
    sourceUri?: string;
    items: UserAnnotationItem[];
  }> = [];
  for (const item of items) {
    const label = item.sourceLabel || "页面批注";
    const last = groups[groups.length - 1];
    if (
      last &&
      last.sourceLabel === label &&
      last.sourceUri === item.sourceUri
    ) {
      last.items.push(item);
    } else {
      groups.push({
        sourceLabel: label,
        sourceUri: item.sourceUri,
        items: [item],
      });
    }
  }
  return groups;
});
const renderedThought = computed(() =>
  thoughtExpanded.value && props.message.thought
    ? renderMarkdownHtml(props.message.thought.text)
    : "",
);
const formattedTime = computed(() => formatDateTime(props.message.createTime));

const inlineImages = computed(() =>
  (props.message.attachments ?? [])
    .filter((att) => att.kind === "image" && (att.dataUrl || att.url))
    .map((att, idx) => ({
      att,
      key: `${idx}-${att.id || att.label}`,
    })),
);
const hasCopyableContent = computed(
  () =>
    Boolean(props.message.text) ||
    Boolean(props.message.questionReplies && props.message.questionReplies.length > 0) ||
    Boolean(props.message.questionPrompts && props.message.questionPrompts.length > 0) ||
    Boolean(props.message.annotations && props.message.annotations.length > 0),
);
const linkAndMetaAttachments = computed(() =>
  (props.message.attachments ?? []).filter((att) => att.kind !== "image"),
);

const toolKindItems = computed(() => {
  const calls = props.message.toolCalls ?? [];
  if (calls.length === 0) return [];
  const counts = new Map<string, number>();
  const labels: Record<string, string> = {
    command: "命令",
    fileChange: "改文件",
    mcp: "MCP",
    imageView: "看图",
    subAgent: "子代理",
    other: "调用",
  };
  for (const step of calls) {
    const label = labels[step.kind] || "调用";
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([k, v]) => `${k} ${v}`);
});

watch(
  () => props.forceThoughtExpanded,
  (val) => {
    if (val !== null) {
      if (val) thoughtMounted.value = true;
      thoughtExpanded.value = val;
    }
  },
  { immediate: true },
);

watch(
  () => props.forceToolsExpanded,
  (val) => {
    if (val !== null && val !== undefined) {
      if (val) toolsMounted.value = true;
      toolsExpanded.value = val;
    }
  },
  { immediate: true },
);

async function syncCodeToolbars() {
  if (props.message.role === "user" && !shouldRenderUserMarkdown.value) return;
  await nextTick();
  if (!proseRef.value?.querySelector(".md-code-block")) return;
  enhanceCodeBlocks(proseRef.value);
}

watch(
  () => [props.message.text, shouldRenderUserMarkdown.value] as const,
  syncCodeToolbars,
);
watch(
  () => props.message.id,
  () => {
    brokenImageKeys.value = {};
  },
);
onMounted(syncCodeToolbars);

function markImageBroken(key: string) {
  brokenImageKeys.value = { ...brokenImageKeys.value, [key]: true };
}

function isPromptOptionSelected(selectedAnswer: string | undefined, opt: string): boolean {
  if (!selectedAnswer) return false;
  return opt.trim() === selectedAnswer.trim();
}

function copyMessageText() {
  const replyText = (props.message.questionReplies ?? [])
    .map((item) => `问：${item.question}\n答：${item.answer}`)
    .join("\n\n");
  const annotationText = (props.message.annotations ?? [])
    .map((item) => {
      const parts = [
        item.sourceLabel ? `来源：${item.sourceLabel}` : "",
        item.target ? `引用：${item.target}` : "",
        `批注：${item.comment}`,
      ].filter(Boolean);
      return parts.join("\n");
    })
    .join("\n\n");
  const promptText = (props.message.questionPrompts ?? [])
    .map((item) =>
      [
        item.header || item.question,
        ...(item.header && item.header !== item.question ? [item.question] : []),
        ...item.options.map((opt) =>
          `${isPromptOptionSelected(item.selectedAnswer, opt) ? "[x]" : "[ ]"} ${opt}`,
        ),
      ].join("\n"),
    )
    .join("\n\n");
  const payload = [replyText, annotationText, props.message.text, promptText]
    .filter(Boolean)
    .join("\n\n");
  void writeClipboard(payload).then(() => {
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1800);
  });
}

function toggleThought() {
  const next = !thoughtExpanded.value;
  if (next) thoughtMounted.value = true;
  thoughtExpanded.value = next;
}

function toggleTools() {
  const next = !toolsExpanded.value;
  if (next) toolsMounted.value = true;
  toolsExpanded.value = next;
}

const expandedToolBlocks = ref<Set<string>>(new Set());

function countTextLines(text?: string): number {
  if (!text) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function shouldClampToolText(text?: string): boolean {
  if (!text) return false;
  return text.length > 560 || countTextLines(text) > 10;
}

function isToolBlockExpanded(blockKey: string): boolean {
  return expandedToolBlocks.value.has(blockKey);
}

function toggleToolBlock(blockKey: string) {
  const next = new Set(expandedToolBlocks.value);
  if (next.has(blockKey)) next.delete(blockKey);
  else next.add(blockKey);
  expandedToolBlocks.value = next;
}
</script>

<template>
  <UiCard
    :id="`turn-${message.id}`"
    as="article"
    shape="xl"
    class="chat-turn-card"
    :class="[
      message.role === 'user' ? 'chat-turn-card--user' : 'chat-turn-card--model',
      { 'is-highlighted': highlighted },
    ]"
    :data-turn="message.turnNumber"
    :data-role="message.role"
  >
    <header class="chat-turn-head">
      <div class="chat-turn-role">
        <span
          class="chat-role-avatar"
          :class="
            message.role === 'user'
              ? 'chat-role-avatar--user'
              : 'chat-role-avatar--model'
          "
        >
          {{ message.role === "user" ? "你" : "AI" }}
        </span>
        <span v-if="message.role === 'user'">第 {{ message.turnNumber }} 轮</span>
        <span v-if="formattedTime" class="msg-time md3e-tabular">
          {{ formattedTime }}
        </span>
      </div>

      <div class="chat-turn-meta">
        <UiBadge
          v-if="message.role === 'model' && modelDisplayBadges.modelLabel"
          tone="neutral"
          shape="soft"
          tabular
        >
          {{ modelDisplayBadges.modelLabel }}
        </UiBadge>
        <UiBadge
          v-if="message.role === 'model' && modelDisplayBadges.effortLabel"
          tone="neutral"
          shape="soft"
          tabular
        >
          {{ modelDisplayBadges.effortLabel }}
        </UiBadge>
        <UiBadge
          v-if="message.tokenCount !== undefined"
          tone="neutral"
          shape="soft"
          tabular
        >
          {{ message.tokenCount.toLocaleString() }} tok
        </UiBadge>
        <UiBadge
          v-if="message.grounding"
          tone="secondary"
          shape="soft"
        >
          <UiIcon name="web" :size="14" />
          已联网
        </UiBadge>
        <UiIconButton
          v-if="hasCopyableContent"
          variant="surface"
          size="sm"
          class="chat-copy-btn"
          :title="copied ? '已复制原文' : '复制消息原文'"
          aria-label="复制消息原文"
          @click="copyMessageText"
        >
          <UiIcon :name="copied ? 'check' : 'copy'" :size="16" />
        </UiIconButton>
      </div>
    </header>

    <div v-if="inlineImages.length > 0" class="inline-image-grid">
      <template v-for="entry in inlineImages" :key="entry.key">
        <div
          v-if="brokenImageKeys[entry.key]"
          class="inline-image-missing"
        >
          <UiIcon name="image" :size="15" />
          <span>本地临时图片已清理：{{ entry.att.label }}</span>
        </div>
        <UiButton
          v-else
          variant="bare"
          class="inline-image-btn"
          :title="`点击放大查看 ${entry.att.label}`"
          @click="previewAttachment = entry.att"
        >
          <img
            :src="entry.att.dataUrl || entry.att.url"
            :alt="entry.att.label"
            loading="lazy"
            class="inline-image-thumb"
            @error="markImageBroken(entry.key)"
          />
        </UiButton>
      </template>
    </div>

    <div v-if="linkAndMetaAttachments.length > 0" class="attachment-strip">
      <template v-for="(att, idx) in linkAndMetaAttachments" :key="`att-${idx}`">
        <a
          v-if="att.url"
          :href="att.url"
          target="_blank"
          rel="noopener noreferrer"
          class="attachment-chip"
        >
          <UiIcon
            :name="att.mediaType === 'document' || att.kind === 'document' ? 'document' : 'image'"
            :size="16"
          />
          <span>{{ att.label }} #{{ idx + 1 }}</span>
          <span
            v-if="att.tokenCount !== undefined"
            class="md3e-tabular"
            style="opacity: 0.75"
          >
            ({{ att.tokenCount.toLocaleString() }} tok)
          </span>
          <UiIcon name="external-link" :size="13" />
        </a>
        <span
          v-else-if="att.kind === 'document'"
          class="attachment-chip attachment-chip--meta"
          :title="att.id || att.label"
        >
          <UiIcon name="document" :size="15" />
          <span>{{ att.label }}</span>
        </span>
        <span
          v-else
          class="attachment-chip attachment-chip--unsupported"
        >
          <UiIcon name="info" :size="15" />
          <span>{{ att.label }}</span>
        </span>
      </template>
    </div>

    <template v-if="message.role === 'user'">
      <div
        v-if="message.questionReplies && message.questionReplies.length > 0"
        class="question-reply-list"
      >
        <div
          v-for="(item, idx) in message.questionReplies"
          :key="`qr-${idx}`"
          class="question-reply-item"
        >
          <div class="question-reply-q">
            <UiIcon name="question" :size="15" class="question-widget-icon" />
            <span>{{ item.question }}</span>
          </div>
          <div class="question-reply-a">
            <UiIcon name="check-circle" :size="15" class="question-reply-check" />
            <span>{{ item.answer }}</span>
          </div>
        </div>
      </div>
      <div
        v-if="annotationGroups.length > 0"
        class="annotation-group-list"
      >
        <div
          v-for="(group, gIdx) in annotationGroups"
          :key="`ag-${gIdx}`"
          class="annotation-group"
        >
          <div class="annotation-group-head">
            <UiAvatar
              v-if="sources.matchPluginIdByUri(group.sourceUri)"
              kind="plugin"
              :plugin-id="sources.matchPluginIdByUri(group.sourceUri)"
              :size="15"
              class="annotation-group-icon"
            />
            <UiIcon
              v-else
              :name="group.sourceUri?.startsWith('file://') ? 'document' : group.sourceUri ? 'link' : 'chat'"
              :size="15"
              class="annotation-group-icon"
            />
            <span>{{ group.sourceLabel }}</span>
          </div>
          <div class="annotation-cards">
            <div
              v-for="(item, aIdx) in group.items"
              :key="`ag-${gIdx}-i-${aIdx}`"
              class="annotation-card"
              :class="{
                'annotation-card--approval': item.kind === 'approval',
                'annotation-card--quote': item.kind === 'quote',
              }"
            >
              <div v-if="item.kind === 'approval'" class="annotation-approval-row">
                <UiIcon name="check-circle" :size="15" class="annotation-approval-icon" />
                <span>{{ item.comment }}</span>
              </div>
              <template v-else>
                <div v-if="item.target" class="annotation-target">
                  {{ item.target }}
                </div>
                <div
                  v-else-if="item.hasImage"
                  class="annotation-target annotation-target--image"
                >
                  含选区截图
                </div>
                <div v-if="item.comment" class="annotation-comment">{{ item.comment }}</div>
              </template>
            </div>
          </div>
        </div>
      </div>
      <!-- eslint-disable-next-line vue/no-v-html -->
      <div
        v-if="message.text && shouldRenderUserMarkdown"
        ref="proseRef"
        class="article-prose user-prose-body"
        data-reader-body
        v-html="renderedBody"
      />
      <div v-else-if="message.text" class="user-text-body" data-reader-body>
        <template v-for="(seg, sIdx) in userTextSegments" :key="`us-${sIdx}`">
          <span v-if="seg.kind === 'cmd'" class="user-slash-cmd">{{ seg.value }}</span>
          <template v-else>{{ seg.value }}</template>
        </template>
      </div>
    </template>

    <template v-else>
      <UiDisclosure
        v-if="message.thought"
        :open="thoughtExpanded"
        :instant="isLargeThought"
        class="thought-disclosure"
        @toggle="toggleThought"
      >
        <template #summary>
          <div class="md3e-disclosure-summary-title">
            <UiIcon name="brain" :size="16" />
            <span>思考过程</span>
            <UiBadge tone="tertiary" shape="soft" tabular>
              {{ message.thought.tokenCount.toLocaleString() }} tok
            </UiBadge>
            <template v-if="message.thought.steps.length > 0">
              <UiBadge tone="neutral" shape="soft" tabular>
                {{ message.thought.steps.length }} 步
              </UiBadge>
              <span class="md3e-disclosure-sub">
                {{ message.thought.steps[0] }}
              </span>
            </template>
          </div>
        </template>
        <template v-if="thoughtMounted">
          <div
            v-if="message.thought.steps.length > 1"
            class="thought-steps-strip"
          >
            <span
              v-for="(step, idx) in message.thought.steps"
              :key="idx"
              class="thought-step-pill"
            >
              {{ idx + 1 }}. {{ step }}
            </span>
          </div>
          <!-- eslint-disable-next-line vue/no-v-html -->
          <div class="article-prose thought-content" v-html="renderedThought" />
        </template>
      </UiDisclosure>

      <UiDisclosure
        v-if="message.toolCalls && message.toolCalls.length > 0"
        :open="toolsExpanded"
        :instant="isLargeTools"
        class="tool-calls-disclosure"
        @toggle="toggleTools"
      >
        <template #summary>
          <div class="md3e-disclosure-summary-title">
            <UiIcon name="terminal" :size="16" />
            <span>工具操作</span>
            <UiBadge tone="primary" shape="soft" tabular>
              {{ message.toolCalls.length }} 步
            </UiBadge>
            <span
              v-if="toolKindItems.length > 0"
              class="tool-summary-meta"
              style="display: inline-flex; align-items: center; gap: 10px"
            >
              <span v-for="entry in toolKindItems" :key="entry">{{ entry }}</span>
            </span>
          </div>
        </template>
        <template v-if="toolsMounted">
          <div class="tool-step-list">
            <div
              v-for="(step, idx) in message.toolCalls"
              :key="step.id"
              class="tool-step-card"
            >
              <div class="tool-step-head">
                <UiBadge tone="neutral" shape="soft" tabular>
                  #{{ idx + 1 }} {{ step.kind }}
                </UiBadge>
                <span class="tool-step-title">{{ step.title }}</span>
                <UiBadge
                  v-if="step.exitCode !== undefined"
                  :tone="step.exitCode === 0 ? 'secondary' : 'error'"
                  shape="soft"
                  tabular
                >
                  exit {{ step.exitCode }}
                </UiBadge>
                <UiBadge
                  v-else-if="step.status"
                  tone="neutral"
                  shape="soft"
                >
                  {{ step.status }}
                </UiBadge>
                <UiBadge
                  v-if="step.durationMs !== undefined"
                  tone="neutral"
                  shape="soft"
                  tabular
                >
                  {{ step.durationMs >= 1000 ? `${(step.durationMs / 1000).toFixed(1)}s` : `${step.durationMs}ms` }}
                </UiBadge>
              </div>

              <div v-if="step.files && step.files.length > 0" class="tool-step-files">
                <div
                  v-for="(f, fi) in step.files"
                  :key="`${step.id}-f-${fi}`"
                  class="tool-step-file-item"
                >
                  <UiBadge tone="secondary" shape="soft" tabular>
                    {{ f.kind }}
                  </UiBadge>
                  <code class="tool-step-file-path">{{ f.path }}</code>
                  <div v-if="f.diff" class="tool-pre-block">
                    <div
                      class="tool-pre-clamp"
                      :class="{
                        'is-clamped':
                          shouldClampToolText(f.diff) &&
                          !isToolBlockExpanded(`${step.id}-diff-${fi}`),
                      }"
                    >
                      <pre class="tool-step-pre"><code>{{ f.diff }}</code></pre>
                      <div
                        v-if="
                          shouldClampToolText(f.diff) &&
                          !isToolBlockExpanded(`${step.id}-diff-${fi}`)
                        "
                        class="tool-pre-fade"
                        aria-hidden="true"
                      />
                    </div>
                    <UiButton
                      v-if="shouldClampToolText(f.diff)"
                      variant="ghost"
                      class="tool-pre-toggle"
                      @click="toggleToolBlock(`${step.id}-diff-${fi}`)"
                    >
                      {{
                        isToolBlockExpanded(`${step.id}-diff-${fi}`)
                          ? "收起完整变更"
                          : `展开完整变更（共 ${countTextLines(f.diff)} 行）`
                      }}
                    </UiButton>
                  </div>
                </div>
              </div>

              <div v-if="step.input" class="tool-pre-block">
                <div
                  class="tool-pre-clamp"
                  :class="{
                    'is-clamped':
                      shouldClampToolText(step.input) &&
                      !isToolBlockExpanded(`${step.id}-in`),
                  }"
                >
                  <pre class="tool-step-pre"><code>{{ step.input }}</code></pre>
                  <div
                    v-if="
                      shouldClampToolText(step.input) &&
                      !isToolBlockExpanded(`${step.id}-in`)
                    "
                    class="tool-pre-fade"
                    aria-hidden="true"
                  />
                </div>
                <UiButton
                  v-if="shouldClampToolText(step.input)"
                  variant="ghost"
                  class="tool-pre-toggle"
                  @click="toggleToolBlock(`${step.id}-in`)"
                >
                  {{
                    isToolBlockExpanded(`${step.id}-in`)
                      ? "收起完整参数"
                      : `展开完整参数（共 ${countTextLines(step.input)} 行）`
                  }}
                </UiButton>
              </div>

              <div v-if="step.output" class="tool-pre-block">
                <div
                  class="tool-pre-clamp"
                  :class="{
                    'is-clamped':
                      shouldClampToolText(step.output) &&
                      !isToolBlockExpanded(`${step.id}-out`),
                  }"
                >
                  <pre class="tool-step-pre tool-step-pre--output"><code>{{ step.output }}</code></pre>
                  <div
                    v-if="
                      shouldClampToolText(step.output) &&
                      !isToolBlockExpanded(`${step.id}-out`)
                    "
                    class="tool-pre-fade"
                    aria-hidden="true"
                  />
                </div>
                <UiButton
                  v-if="shouldClampToolText(step.output)"
                  variant="ghost"
                  class="tool-pre-toggle"
                  @click="toggleToolBlock(`${step.id}-out`)"
                >
                  {{
                    isToolBlockExpanded(`${step.id}-out`)
                      ? "收起完整输出"
                      : `展开完整输出（共 ${countTextLines(step.output)} 行）`
                  }}
                </UiButton>
              </div>
            </div>
          </div>
        </template>
      </UiDisclosure>

      <UiAlert
        v-if="message.errorMessage"
        tone="error"
      >
        <span style="display: inline-flex; align-items: center; gap: 8px">
          <UiIcon name="alert" :size="18" />
          <span>{{ message.errorMessage }}</span>
        </span>
      </UiAlert>

      <!-- eslint-disable-next-line vue/no-v-html -->
      <div v-if="message.text" ref="proseRef" class="article-prose" data-reader-body v-html="renderedBody" />

      <div
        v-if="message.questionPrompts && message.questionPrompts.length > 0"
        class="question-prompt-list"
      >
        <div
          v-for="(prompt, pIdx) in message.questionPrompts"
          :key="`qp-${pIdx}`"
          class="question-prompt-card"
        >
          <div class="question-prompt-head">
            <UiIcon name="question" :size="16" class="question-widget-icon" />
            <span>{{ prompt.header || prompt.question }}</span>
          </div>
          <div
            v-if="prompt.header && prompt.header !== prompt.question"
            class="question-prompt-desc"
          >
            {{ prompt.question }}
          </div>
          <div class="question-prompt-options" role="list">
            <div
              v-for="(opt, oIdx) in prompt.options"
              :key="`qp-${pIdx}-o-${oIdx}`"
              class="question-prompt-option"
              :class="{ 'is-selected': isPromptOptionSelected(prompt.selectedAnswer, opt) }"
              role="listitem"
            >
              <UiIcon
                :name="isPromptOptionSelected(prompt.selectedAnswer, opt) ? 'radio-checked' : 'radio-blank'"
                :size="16"
                class="question-prompt-radio"
              />
              <span>{{ opt }}</span>
            </div>
          </div>
        </div>
      </div>

      <div v-if="message.grounding" class="grounding-box">
        <div
          v-if="message.grounding.webSearchQueries.length > 0"
          class="grounding-queries"
        >
          <span style="font-size: 12.5px; color: var(--m3-on-surface-variant); display: inline-flex; align-items: center; gap: 4px">
            <UiIcon name="search" :size="14" /> 检索词：
          </span>
          <UiBadge
            v-for="q in message.grounding.webSearchQueries"
            :key="q"
            tone="neutral"
            shape="soft"
            style="font-size: 12px"
          >
            {{ q }}
          </UiBadge>
        </div>

        <div
          v-if="message.grounding.groundingSources.length > 0"
          class="grounding-sources-grid"
        >
          <a
            v-for="src in message.grounding.groundingSources"
            :key="src.referenceNumber"
            :href="src.uri"
            target="_blank"
            rel="noopener noreferrer"
            class="grounding-source-link"
          >
            <span class="grounding-ref-num md3e-tabular">{{ src.referenceNumber }}</span>
            <span>{{ src.title }}</span>
            <UiIcon name="external-link" :size="13" />
          </a>
        </div>
      </div>
    </template>

    <UiDialog
      :open="Boolean(previewAttachment)"
      :title="previewAttachment?.label || '图片预览'"
      @close="previewAttachment = null"
    >
      <img
        v-if="previewAttachment?.dataUrl || previewAttachment?.url"
        :src="previewAttachment.dataUrl || previewAttachment.url"
        :alt="previewAttachment.label"
        class="lightbox-img"
      />
    </UiDialog>
  </UiCard>
</template>
