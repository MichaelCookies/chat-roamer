<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  ActiveTaskProbe,
  Harness,
  McpToolName,
  SendModePreference,
  SourceId,
} from "../../shared/types";
import { iconForPlugin } from "../icons";
import { fetchActiveTasks } from "../lib/api";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import HookManager from "./HookManager.vue";
import RestartConfirmDialog from "./RestartConfirmDialog.vue";

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
}>();

const sources = useSourcesStore();

const saving = ref(false);
const errorMsg = ref("");
const noticeMsg = ref("");
const copiedKey = ref("");
const copyMenuOpen = ref(false);
const advancedOpen = ref(false);
const callLogExpanded = ref(false);
const portDraft = ref(18180);

const confirmState = ref<{
  open: boolean;
  actionLabel: string;
  probe: ActiveTaskProbe | null;
  run: (() => Promise<void>) | null;
}>({
  open: false,
  actionLabel: "",
  probe: null,
  run: null,
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let lastSyncedPort: number | null = null;

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

watch(
  () => props.open,
  (isOpen) => {
    stopPolling();
    copyMenuOpen.value = false;
    advancedOpen.value = false;
    if (isOpen) {
      errorMsg.value = "";
      noticeMsg.value = "";
      void sources.loadMcpStatus(true);
      void sources.loadClientConnections();
      pollTimer = setInterval(() => {
        if (!document.hidden) {
          void sources.loadMcpStatus(true);
        }
      }, 2500);
    }
  },
  { immediate: true },
);

watch(
  () =>
    [
      props.open,
      sources.state.mcpStatus?.config
        ? (sources.state.mcpStatus.config.preferredPort ?? 18180)
        : undefined,
    ] as const,
  ([isOpen, nextPort], prev) => {
    if (!isOpen) {
      lastSyncedPort = null;
      return;
    }
    if (nextPort === undefined) return;
    const justOpened = prev?.[0] !== true;
    if (justOpened || nextPort !== lastSyncedPort) {
      lastSyncedPort = nextPort;
      portDraft.value = nextPort;
    }
  },
  { immediate: true },
);

function onDocumentClick(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (copyMenuOpen.value && !target?.closest(".mcp-copy-menu-wrap")) {
    copyMenuOpen.value = false;
  }
}

onMounted(() => document.addEventListener("click", onDocumentClick));
onBeforeUnmount(() => {
  stopPolling();
  document.removeEventListener("click", onDocumentClick);
});

const status = computed(() => sources.state.mcpStatus);
const config = computed(() => status.value?.config);
const isEnabled = computed(() => Boolean(config.value?.enabled));
const effectiveSources = computed(() => status.value?.effectiveSources ?? []);
const clients = computed(() => sources.state.clientConnections?.clients);

const endpointUrl = computed(
  () => status.value?.endpoint || `${window.location.origin}/mcp`,
);

const stdioConfigJson = computed(() => {
  const entry = status.value?.stdioEntryPath || "dist/server/mcp.mjs";
  const command = status.value?.stdioCommand || "node";
  const args = status.value?.stdioArgs ?? ["--no-warnings", entry];
  const env = status.value?.stdioEnv ?? { ARCHIVE_MCP_URL: endpointUrl.value };
  return JSON.stringify(
    {
      mcpServers: {
        "chat-roamer-stdio": {
          command,
          args,
          env,
        },
      },
    },
    null,
    2,
  );
});

function buildClientConfigText(
  format: "codex-toml" | "codex-cli" | "claude-json" | "claude-cli" | "antigravity-json",
): string {
  const url = endpointUrl.value;
  if (format === "codex-toml") {
    return `[mcp_servers.chat-roamer]\nurl = "${url}"`;
  }
  if (format === "codex-cli") {
    return `codex mcp add chat-roamer --url ${url}`;
  }
  if (format === "claude-json") {
    return JSON.stringify(
      { mcpServers: { "chat-roamer": { type: "http", url } } },
      null,
      2,
    );
  }
  if (format === "claude-cli") {
    return `claude mcp add --transport http chat-roamer ${url}`;
  }
  return JSON.stringify({ mcpServers: { "chat-roamer": { url } } }, null, 2);
}

function copyValue(key: string, text: string, label?: string) {
  if (!text) return;
  copyMenuOpen.value = false;
  void writeClipboard(text)
    .then(() => {
      copiedKey.value = key;
      if (label) noticeMsg.value = `已复制 ${label}`;
      setTimeout(() => {
        if (copiedKey.value === key) copiedKey.value = "";
      }, 1800);
    })
    .catch(() => {
      errorMsg.value = "无法访问剪贴板，请手动复制";
    });
}

async function applyPatch(patch: Parameters<typeof sources.updateMcpConfig>[0]) {
  saving.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    await sources.updateMcpConfig(patch);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "更新设置失败";
  } finally {
    saving.value = false;
  }
}

function toggleMasterEnabled() {
  if (!config.value || saving.value) return;
  void applyPatch({ enabled: !config.value.enabled });
}

function toggleExposedSource(sourceId: SourceId) {
  if (!config.value || saving.value) return;
  const set = new Set(config.value.exposedSources);
  if (set.has(sourceId)) set.delete(sourceId);
  else set.add(sourceId);
  void applyPatch({ exposedSources: Array.from(set) });
}

function toggleTool(toolName: McpToolName) {
  if (!config.value || saving.value) return;
  const set = new Set(config.value.enabledTools);
  if (set.has(toolName)) set.delete(toolName);
  else set.add(toolName);
  void applyPatch({ enabledTools: Array.from(set) });
}

function togglePrivacy(field: "allowThoughts" | "allowArchived" | "allowInternal") {
  if (!config.value || saving.value) return;
  void applyPatch({
    privacy: {
      [field]: !config.value.privacy[field],
    },
  });
}

function setDefaultSendMode(mode: SendModePreference) {
  if (!config.value || saving.value) return;
  void applyPatch({ defaultSendMode: mode });
}

function stepMaxHops(delta: number) {
  if (!config.value || saving.value) return;
  const current = config.value.defaultMaxHops ?? 3;
  const next = Math.min(10, Math.max(1, current + delta));
  if (next === current) return;
  void applyPatch({ defaultMaxHops: next });
}

async function runWithTaskProbe(actionLabel: string, task: () => Promise<void>) {
  saving.value = true;
  errorMsg.value = "";
  noticeMsg.value = "";
  try {
    const probe = await fetchActiveTasks();
    if (probe.busy) {
      saving.value = false;
      confirmState.value = {
        open: true,
        actionLabel,
        probe,
        run: task,
      };
      return;
    }
    await task();
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    saving.value = false;
  }
}

async function handleClientToggle(harness: Harness, label: string) {
  const isConnected = Boolean(clients.value?.[harness]?.connected);
  const action: "install" | "uninstall" = isConnected ? "uninstall" : "install";
  const execute = async () => {
    saving.value = true;
    errorMsg.value = "";
    noticeMsg.value = "";
    try {
      await sources.connectClient(harness, action);
      noticeMsg.value =
        action === "install"
          ? `已按 ${label} 官方格式写入接入与自动接收配置，请在客户端中重载生效。`
          : `已断开 ${label} 自动连接配置。`;
    } catch (err) {
      errorMsg.value = err instanceof Error ? err.message : String(err);
    } finally {
      saving.value = false;
    }
  };

  if (action === "install") {
    await runWithTaskProbe(`连接并写入 ${label} 配置`, execute);
  } else {
    await execute();
  }
}

async function applyPortAndRestart() {
  const nextPort = Number(portDraft.value);
  if (!Number.isInteger(nextPort) || nextPort < 1024 || nextPort > 65535) {
    errorMsg.value = "请输入 1024 至 65535 之间的有效端口号";
    return;
  }
  const execute = async () => {
    saving.value = true;
    errorMsg.value = "";
    noticeMsg.value = "";
    try {
      await sources.updateMcpConfig({ preferredPort: nextPort });
      if (window.archiveDesktop?.restartApp) {
        await window.archiveDesktop.restartApp();
        return;
      }
      noticeMsg.value = `已将服务端口保存为 ${nextPort} 并同步已连接客户端配置，重启服务后生效。`;
    } catch (err) {
      errorMsg.value = err instanceof Error ? err.message : String(err);
    } finally {
      saving.value = false;
    }
  };
  await runWithTaskProbe(`将服务端口修改为 ${nextPort}`, execute);
}

async function confirmRestartAction() {
  const fn = confirmState.value.run;
  confirmState.value.open = false;
  confirmState.value.run = null;
  if (fn) await fn();
}

const assistantList: Array<{ id: Harness; name: string }> = [
  { id: "codex", name: "Codex" },
  { id: "antigravity", name: "Antigravity" },
  { id: "claude", name: "Claude Code" },
];

const sendModeOptions: Array<{ id: SendModePreference; label: string }> = [
  { id: "auto", label: "本轮结束后自动发送" },
  { id: "now", label: "立即发送并运行" },
  { id: "next", label: "下次提问时附上" },
];

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleTimeString("zh-CN", {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}
</script>

<template>
  <AppDialog :open="open" title="MCP 与本地助手连接" @close="emit('close')">
    <div v-if="!status" class="loading-state" style="min-height: 160px">
      <div class="md3e-spinner" role="status" aria-label="加载 MCP 状态" />
      <span>正在读取连接状态…</span>
    </div>

    <div v-else style="display: grid; gap: 18px">
      <div
        v-if="errorMsg || noticeMsg"
        role="status"
        class="md3e-alert"
        :class="errorMsg ? 'md3e-alert--error' : 'md3e-alert--info'"
      >
        <span class="md3e-alert-text">{{ errorMsg || noticeMsg }}</span>
        <button
          type="button"
          class="md3e-alert-close"
          aria-label="关闭提示"
          @click="errorMsg = ''; noticeMsg = ''"
        >
          <AppIcon name="close" :size="15" />
        </button>
      </div>

      <!-- 1. 允许外部 AI 查阅对话历史 -->
      <section class="mcp-master-card">
        <div class="mcp-master-top">
          <div style="display: grid; gap: 6px; min-width: 0; flex: 1">
            <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
              <AppIcon
                :name="isEnabled && effectiveSources.length > 0 ? 'link' : 'link-off'"
                :size="16"
              />
              <strong style="font-size: 15.5px">允许外部 AI 查阅对话历史</strong>
            </div>
            <p style="margin: 0; font-size: 13px; color: var(--m3-on-surface-variant); line-height: 1.5">
              开启后，已接入的外部助手可通过本地 MCP 实时读取并检索下方勾选的对话来源。
            </p>
          </div>

          <label class="md3e-switch" aria-label="允许外部 AI 查阅对话历史">
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="isEnabled"
              :disabled="saving"
              @change="toggleMasterEnabled"
            />
          </label>
        </div>

        <div class="mcp-endpoint-row" style="padding: 8px 12px">
          <code class="mcp-endpoint-url">{{ endpointUrl }}</code>
          <button
            type="button"
            class="md3e-btn md3e-btn--outlined md3e-btn--sm"
            style="min-height: 30px; padding: 0 12px"
            @click="copyValue('endpoint', endpointUrl, 'MCP 服务地址')"
          >
            {{ copiedKey === "endpoint" ? "已复制" : "复制地址" }}
          </button>

          <div class="mcp-copy-menu-wrap" style="position: relative">
            <button
              type="button"
              class="md3e-btn md3e-btn--tonal md3e-btn--sm"
              style="min-height: 30px; padding: 0 12px"
              :aria-expanded="copyMenuOpen"
              aria-haspopup="menu"
              @click.stop="copyMenuOpen = !copyMenuOpen"
            >
              <span>复制接入配置</span>
              <AppIcon name="chevron-down" :size="14" />
            </button>
            <Transition name="md3e-menu">
              <div
                v-if="copyMenuOpen"
                class="md3e-menu-surface is-vue-transition"
                style="right: 0; top: calc(100% + 6px); min-width: 248px"
                role="menu"
              >
                <div class="md3e-menu-group">Codex</div>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  @click="copyValue('codex-toml', buildClientConfigText('codex-toml'), 'Codex TOML 配置')"
                >
                  <AppIcon name="openai" :size="15" />
                  <span>config.toml 配置</span>
                </button>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  @click="copyValue('codex-cli', buildClientConfigText('codex-cli'), 'Codex CLI 命令')"
                >
                  <AppIcon name="openai" :size="15" />
                  <span>CLI 命令</span>
                </button>
                <div class="md3e-menu-divider" />
                <div class="md3e-menu-group">Claude Code</div>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  @click="copyValue('claude-json', buildClientConfigText('claude-json'), 'Claude Code JSON 配置')"
                >
                  <AppIcon name="claude" :size="15" />
                  <span>JSON 配置</span>
                </button>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  @click="copyValue('claude-cli', buildClientConfigText('claude-cli'), 'Claude Code CLI 命令')"
                >
                  <AppIcon name="claude" :size="15" />
                  <span>CLI 命令</span>
                </button>
                <div class="md3e-menu-divider" />
                <div class="md3e-menu-group">Antigravity</div>
                <button
                  type="button"
                  class="md3e-menu-item"
                  role="menuitem"
                  @click="copyValue('agy-json', buildClientConfigText('antigravity-json'), 'Antigravity 配置')"
                >
                  <AppIcon name="antigravity" :size="15" />
                  <span>mcp_config.json 配置</span>
                </button>
              </div>
            </Transition>
          </div>
        </div>
      </section>

      <!-- 2. 可查阅的历史来源（无复选框，边框与浅底色表达选中态） -->
      <section class="mcp-section">
        <div class="mcp-section-head">
          <h3 class="mcp-section-title">可查阅的历史来源</h3>
        </div>
        <div class="mcp-check-grid">
          <button
            v-for="src in status.availableSources"
            :key="src.id"
            type="button"
            role="checkbox"
            :aria-checked="status.config.exposedSources.includes(src.id)"
            class="md3e-selectable"
            :class="{ 'is-selected': status.config.exposedSources.includes(src.id) }"
            :disabled="saving"
            style="padding: 12px 14px; border-radius: var(--m3-shape-md); display: flex; align-items: center; gap: 10px"
            @click="toggleExposedSource(src.id)"
          >
            <AppIcon :name="iconForPlugin(src.icon)" :size="17" />
            <div style="min-width: 0; flex: 1">
              <strong style="font-size: 13.5px; display: block">{{ src.name }}</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                {{
                  !src.enabled
                    ? "插件已停用"
                    : src.id === "aistudio"
                      ? "本地静态文件 仅查阅"
                      : "本地对话记录"
                }}
              </span>
            </div>
          </button>
        </div>
      </section>

      <!-- 3. 本地编程助手消息联动 -->
      <section class="mcp-master-card">
        <div style="display: grid; gap: 4px">
          <strong style="font-size: 14.5px">本地编程助手消息联动</strong>
          <p style="margin: 0; font-size: 12.5px; color: var(--m3-on-surface-variant)">
            点击一键连接将按各软件官方格式写入接入与自动接收配置；更改配置前会自动探测活跃任务。
          </p>
        </div>

        <label
          class="assistant-connect-row"
          style="cursor: pointer"
        >
          <span style="font-size: 13.5px; font-weight: 500">允许 AI 助手之间互相发送消息</span>
          <input
            type="checkbox"
            class="md3e-switch-input"
            :checked="status.config.allowInjection"
            :disabled="saving"
            @change="applyPatch({ allowInjection: !status.config.allowInjection })"
          />
        </label>

        <label
          class="assistant-connect-row"
          style="cursor: pointer"
        >
          <div style="display: grid; gap: 2px; min-width: 0; padding-inline-end: 12px">
            <span style="font-size: 13.5px; font-weight: 500">允许外部 AI 自动唤醒空闲对话</span>
            <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
              关闭时先进入待处理队列由你点按执行；开启后空闲对话将在联动上限内直接后台续跑
            </span>
          </div>
          <input
            type="checkbox"
            class="md3e-switch-input"
            :checked="status.config.allowAutoWake"
            :disabled="saving || !status.config.allowInjection"
            @change="applyPatch({ allowAutoWake: !status.config.allowAutoWake })"
          />
        </label>

        <div class="assistant-connect-row" style="display: grid; gap: 10px">
          <span style="font-size: 13px; font-weight: 500">默认发送方式</span>
          <div style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px">
            <button
              v-for="opt in sendModeOptions"
              :key="opt.id"
              type="button"
              class="md3e-selectable"
              :class="{ 'is-selected': status.config.defaultSendMode === opt.id }"
              :disabled="saving"
              style="padding: 8px 10px; border-radius: var(--m3-shape-md); font-size: 12.5px; font-weight: 500; text-align: center"
              @click="setDefaultSendMode(opt.id)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>

        <div class="assistant-connect-list">
          <div v-for="item in assistantList" :key="item.id" class="assistant-connect-row">
            <div class="assistant-connect-name">
              <AppIcon :name="iconForPlugin(item.id)" :size="16" />
              <span>{{ item.name }}</span>
            </div>
            <div class="assistant-connect-actions">
              <span
                class="assistant-status-slot"
                :class="{ 'is-on': clients?.[item.id]?.connected }"
              >
                {{ clients?.[item.id]?.connected ? "已连接" : "未连接" }}
              </span>
              <button
                type="button"
                class="md3e-btn md3e-btn--sm assistant-btn-slot"
                :class="clients?.[item.id]?.connected ? 'md3e-btn--outlined' : 'md3e-btn--filled'"
                :disabled="saving"
                @click="handleClientToggle(item.id, item.name)"
              >
                {{ clients?.[item.id]?.connected ? "断开" : "一键连接" }}
              </button>
            </div>
          </div>
        </div>
      </section>

      <!-- 4. 高级设置（默认收起） -->
      <div class="mcp-details md3e-disclosure" :class="{ 'is-open': advancedOpen }">
        <button
          type="button"
          class="mcp-details-summary"
          :aria-expanded="advancedOpen"
          @click="advancedOpen = !advancedOpen"
        >
          <span>高级设置（服务端口、隐私细项、单项目配置、接口权限与调用日志）</span>
          <AppIcon name="chevron-down" :size="18" class="md3e-disclosure-chevron" />
        </button>
        <div class="md3e-collapse" :class="{ 'is-open': advancedOpen }">
          <div class="md3e-collapse-inner">
            <div style="display: grid; gap: 16px; padding: 6px 14px 14px">
          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">本地服务监听端口</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                修改后同步更新已连接客户端的 MCP 地址，并按需重启服务生效
              </span>
            </div>
            <div style="display: flex; align-items: center; gap: 8px">
              <input
                v-model.number="portDraft"
                type="number"
                min="1024"
                max="65535"
                class="md3e-input"
                style="width: 96px; min-height: 34px; text-align: center; font-family: var(--m3-font-mono); font-size: 13px"
                aria-label="本地服务监听端口"
              />
              <button
                type="button"
                class="md3e-btn md3e-btn--text md3e-btn--sm"
                :disabled="saving"
                @click="applyPortAndRestart"
              >
                保存并重启服务
              </button>
            </div>
          </div>

          <div style="display: grid; gap: 8px">
            <strong style="font-size: 13px">内容隐私细项</strong>
            <div class="mcp-privacy-row">
              <button
                type="button"
                role="checkbox"
                :aria-checked="status.config.privacy.allowArchived"
                class="md3e-selectable"
                :class="{ 'is-selected': status.config.privacy.allowArchived }"
                :disabled="saving"
                style="padding: 7px 14px; border-radius: var(--m3-shape-full); font-size: 12.5px"
                @click="togglePrivacy('allowArchived')"
              >
                包含已归档对话
              </button>
              <button
                type="button"
                role="checkbox"
                :aria-checked="status.config.privacy.allowThoughts"
                class="md3e-selectable"
                :class="{ 'is-selected': status.config.privacy.allowThoughts }"
                :disabled="saving"
                style="padding: 7px 14px; border-radius: var(--m3-shape-full); font-size: 12.5px"
                @click="togglePrivacy('allowThoughts')"
              >
                包含模型思考过程
              </button>
              <button
                type="button"
                role="checkbox"
                :aria-checked="status.config.privacy.allowInternal"
                class="md3e-selectable"
                :class="{ 'is-selected': status.config.privacy.allowInternal }"
                :disabled="saving"
                style="padding: 7px 14px; border-radius: var(--m3-shape-full); font-size: 12.5px"
                @click="togglePrivacy('allowInternal')"
              >
                包含子代理内部对话
              </button>
            </div>
          </div>

          <div class="assistant-connect-row" style="flex-wrap: wrap">
            <div style="display: grid; gap: 2px">
              <strong style="font-size: 13px">连续自动联动次数上限</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                防止多个本地助手之间互相持续触发的安全上限（1 至 10）
              </span>
            </div>
            <div class="md3e-stepper" role="group" aria-label="连续自动联动次数上限">
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="减少次数上限"
                :disabled="saving || (status.config.defaultMaxHops ?? 3) <= 1"
                @click="stepMaxHops(-1)"
              >
                −
              </button>
              <span class="md3e-stepper-val">{{ status.config.defaultMaxHops ?? 3 }}</span>
              <button
                type="button"
                class="md3e-stepper-btn"
                aria-label="增加次数上限"
                :disabled="saving || (status.config.defaultMaxHops ?? 3) >= 10"
                @click="stepMaxHops(1)"
              >
                +
              </button>
            </div>
          </div>

          <div style="display: grid; gap: 8px">
            <strong style="font-size: 13px">MCP 工具接口权限（已开放 {{ status.effectiveTools.length }} / {{ status.availableTools.length }}）</strong>
            <div class="mcp-tool-list">
              <button
                v-for="tool in status.availableTools"
                :key="tool.name"
                type="button"
                role="checkbox"
                :aria-checked="status.config.enabledTools.includes(tool.name)"
                class="md3e-selectable"
                :class="{ 'is-selected': status.config.enabledTools.includes(tool.name) }"
                :disabled="saving"
                style="padding: 10px 12px; border-radius: var(--m3-shape-md); display: grid; gap: 2px"
                @click="toggleTool(tool.name)"
              >
                <span class="mcp-tool-name">{{ tool.name }}</span>
                <span class="mcp-tool-desc">{{ tool.description }}</span>
              </button>
            </div>
          </div>

          <div style="display: grid; gap: 8px">
            <strong style="font-size: 13px">按单个项目文件夹配置与变更预览</strong>
            <HookManager />
          </div>

          <div class="mcp-code-wrap">
            <div class="mcp-code-head">
              <span class="md3e-badge md3e-badge--tone-neutral md3e-badge--mono">
                Stdio 转发桥（兼容仅支持 stdio 的客户端）
              </span>
              <button
                type="button"
                class="md3e-btn md3e-btn--tonal md3e-btn--sm"
                @click="copyValue('stdio-json', stdioConfigJson, 'Stdio 配置')"
              >
                {{ copiedKey === "stdio-json" ? "已复制" : "复制 JSON" }}
              </button>
            </div>
            <pre class="mcp-code-pre"><code>{{ stdioConfigJson }}</code></pre>
          </div>

          <div style="display: grid; gap: 8px">
            <div class="mcp-section-head">
              <strong style="font-size: 13px">最近接口调用记录</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                会话 {{ status.telemetry.sessions.length }} 累计请求 {{ status.telemetry.totalCalls }} 拦截 {{ status.telemetry.blockedCalls }}
              </span>
            </div>
            <div v-if="status.telemetry.recentCalls.length === 0" class="mcp-empty-telemetry">
              暂无外部客户端调用记录
            </div>
            <div v-else class="mcp-call-log">
              <div
                v-for="item in status.telemetry.recentCalls.slice(0, callLogExpanded ? 20 : 5)"
                :key="item.id"
                class="mcp-call-row"
              >
                <span class="mcp-call-time">{{ formatShortTime(item.timestamp) }}</span>
                <span class="mcp-call-client">{{ item.clientName }}</span>
                <code class="mcp-call-method">{{ item.toolName || item.method }}</code>
                <span class="mcp-call-args" :title="item.argsSummary || item.errorMessage">
                  {{ item.errorMessage || item.argsSummary || "—" }}
                </span>
                <span
                  class="md3e-badge md3e-badge--shape-soft"
                  :class="item.ok ? 'md3e-badge--tone-secondary' : 'md3e-badge--tone-error'"
                >
                  {{ item.ok ? `${item.durationMs}ms` : item.blocked ? "已拦截" : "失败" }}
                </span>
              </div>
              <button
                v-if="status.telemetry.recentCalls.length > 5"
                type="button"
                class="reader-text-trigger"
                style="justify-self: start; margin-top: 2px"
                @click="callLogExpanded = !callLogExpanded"
              >
                {{
                  callLogExpanded
                    ? "收起较早记录"
                    : `展开其余 ${Math.min(20, status.telemetry.recentCalls.length) - 5} 条调用记录`
                }}
              </button>
            </div>
          </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <template #actions>
      <button type="button" class="md3e-btn md3e-btn--filled" @click="emit('close')">
        完成
      </button>
    </template>

    <RestartConfirmDialog
      :open="confirmState.open"
      :action-label="confirmState.actionLabel"
      :probe="confirmState.probe"
      @cancel="confirmState.open = false; confirmState.run = null"
      @confirm="confirmRestartAction"
    />
  </AppDialog>
</template>
