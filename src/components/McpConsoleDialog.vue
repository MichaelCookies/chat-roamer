<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type {
  ActiveTaskProbe,
  ClientConnectionStatus,
  Harness,
  McpToolName,
  SendModePreference,
  SourceId,
} from "../../shared/types";
import { fetchActiveTasks } from "../lib/api";
import { formatPluginClientName } from "../lib/mail-display";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import AppSpinner from "./AppSpinner.vue";
import HookManager from "./HookManager.vue";
import PluginIcon from "./PluginIcon.vue";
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
          void sources.loadClientConnections();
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
const hasTelemetryActivity = computed(() => {
  const t = status.value?.telemetry;
  return Boolean(
    t &&
      (t.recentCalls.length > 0 ||
        t.sessions.length > 0 ||
        t.totalCalls > 0 ||
        t.blockedCalls > 0),
  );
});

const endpointUrl = computed(() => {
  if (status.value?.endpoint) return status.value.endpoint;
  const isHttpOrigin =
    typeof window !== "undefined" &&
    (window.location.protocol === "http:" || window.location.protocol === "https:");
  return isHttpOrigin ? `${window.location.origin}/mcp` : "http://127.0.0.1:18180/mcp";
});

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

const snippetPlugins = computed(() =>
  sources.state.plugins.filter((p) => (p.capabilities.mcpSnippets?.length ?? 0) > 0),
);

function renderSnippet(template: string): string {
  return template.replaceAll("${url}", endpointUrl.value);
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

async function handleClientResync(harness: Harness, label: string) {
  await runWithTaskProbe(`重新同步 ${label} 配置`, async () => {
    saving.value = true;
    errorMsg.value = "";
    noticeMsg.value = "";
    try {
      await sources.connectClient(harness, "install");
      noticeMsg.value = `已将 ${label} 的配置同步至当前端口与脚本路径。`;
    } catch (err) {
      errorMsg.value = err instanceof Error ? err.message : String(err);
    } finally {
      saving.value = false;
    }
  });
}

function clientStatusSummary(info?: ClientConnectionStatus): string {
  if (!info) return "未配置自动接入";
  if (info.healthState === "drifted") {
    return info.driftReason || "配置与当前运行实例不一致，需重新同步";
  }
  if (!info.connected || info.healthState === "unconfigured") {
    return "未配置自动接入";
  }
  if (info.healthState === "active") {
    return "已连接且会话在线";
  }
  return "配置就绪，启动对应软件后自动握手";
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

const assistantList = computed<Array<{ id: Harness; name: string }>>(() =>
  sources.connectablePlugins.value.map((p) => ({ id: p.id, name: p.name })),
);

const sendModeOptions: Array<{ id: SendModePreference; label: string }> = [
  { id: "auto", label: "本轮结束后自动发送" },
  { id: "now", label: "立即发送并运行" },
  { id: "next", label: "下次提问时附上" },
];

const TOOL_LABELS: Record<McpToolName, { title: string; desc: string }> = {
  archive_list_sources: { title: "查看可用对话来源", desc: "列出当前已授权访问的对话数据源与目录状态" },
  archive_list_conversations: { title: "检索历史对话列表", desc: "按来源、关键字或工作区筛选近期对话记录" },
  archive_read_conversation: { title: "读取对话正文与状态", desc: "按轮次或游标读取完整正文及本地助手实时动态" },
  archive_search: { title: "跨源全文检索", desc: "跨已授权来源搜索标题、正文与思考过程片段" },
  archive_project_progress: { title: "汇总项目目录进展", desc: "聚合同一工作区下的历史会话进展摘要" },
  archive_enqueue_context: { title: "发送跨助手后续消息", desc: "向目标对话排队派发追问任务或唤醒空闲会话" },
  archive_pull_context: { title: "拉取待处理消息", desc: "供外部助手主动检查并认领发往该会话的任务" },
  archive_wait_for_context: { title: "原地待命实时接收", desc: "挂起等待新任务到来后立即唤醒继续协作" },
};

function formatDurationMs(ms: number): string {
  if (ms >= 60_000) return `${(ms / 60_000).toFixed(1)}m`;
  if (ms >= 1000) return `${(ms / 1000).toFixed(1)}s`;
  return `${ms}ms`;
}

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
      <AppSpinner label="加载 MCP 状态" />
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
      <section class="mcp-section">
        <div class="settings-group">
          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
                <AppIcon
                  :name="isEnabled && effectiveSources.length > 0 ? 'link' : 'link-off'"
                  :size="16"
                />
                <span class="settings-row-title" style="font-size: 14.5px">允许外部 AI 查阅对话历史</span>
              </div>
              <span class="settings-row-desc">
                开启后，已接入的外部助手可通过本地 MCP 实时读取并检索下方勾选的对话来源
              </span>
            </div>

            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="isEnabled"
              :disabled="saving"
              aria-label="允许外部 AI 查阅对话历史"
              @change="toggleMasterEnabled"
            />
          </label>

          <div class="settings-row settings-row--wrap">
            <code class="mcp-endpoint-url">{{ endpointUrl }}</code>
            <div class="settings-row-control">
              <button
                type="button"
                class="reader-text-trigger"
                @click="copyValue('endpoint', endpointUrl, 'MCP 服务地址')"
              >
                {{ copiedKey === "endpoint" ? "已复制" : "复制地址" }}
              </button>

              <div v-if="snippetPlugins.length > 0" class="mcp-copy-menu-wrap" style="position: relative">
                <button
                  type="button"
                  class="reader-text-trigger is-primary"
                  :aria-expanded="copyMenuOpen"
                  :aria-haspopup="'menu'"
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
                    <template v-for="(plugin, pIdx) in snippetPlugins" :key="plugin.id">
                      <div v-if="pIdx > 0" class="md3e-menu-divider" />
                      <div class="md3e-menu-group">{{ plugin.name }}</div>
                      <button
                        v-for="snip in plugin.capabilities.mcpSnippets"
                        :key="`${plugin.id}:${snip.key}`"
                        type="button"
                        class="md3e-menu-item"
                        role="menuitem"
                        @click="copyValue(`${plugin.id}:${snip.key}`, renderSnippet(snip.template), `${plugin.name} ${snip.label}`)"
                      >
                        <PluginIcon :plugin-id="plugin.id" :size="15" />
                        <span>{{ snip.label }}</span>
                      </button>
                    </template>
                  </div>
                </Transition>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 2. 可查阅的历史来源（无复选框，边框与浅底色表达选中态） -->
      <section class="mcp-section">
        <div class="mcp-section-head">
          <h3 class="mcp-section-title">可查阅的历史来源</h3>
        </div>
        <div
          v-if="status.availableSources.length === 0"
          style="padding: 16px; text-align: center; border-radius: var(--m3-shape-md); background-color: var(--m3-surface-container-low); font-size: 13px; color: var(--m3-on-surface-variant)"
        >
          当前未安装任何对话来源插件
        </div>
        <div v-else class="mcp-check-grid">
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
            <PluginIcon :plugin-id="src.id" :size="17" />
            <div style="min-width: 0; flex: 1">
              <strong style="font-size: 13.5px; display: block">{{ src.name }}</strong>
              <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
                {{
                  !src.enabled
                    ? "插件已停用"
                    : !src.capabilities.supportsCollaboration
                      ? "本地静态文件 仅查阅"
                      : "本地对话记录"
                }}
              </span>
            </div>
          </button>
        </div>
      </section>

      <!-- 3. 本地编程助手消息联动 -->
      <section class="mcp-section">
        <div class="mcp-section-head">
          <h3 class="mcp-section-title">本地编程助手消息联动</h3>
        </div>

        <div class="settings-group">
          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">允许 AI 助手之间互相发送消息</span>
            </div>
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="status.config.allowInjection"
              :disabled="saving"
              @change="applyPatch({ allowInjection: !status.config.allowInjection })"
            />
          </label>

          <label class="settings-row settings-row--clickable">
            <div class="settings-row-info">
              <span class="settings-row-title">允许外部 AI 自动唤醒空闲对话</span>
            </div>
            <input
              type="checkbox"
              class="md3e-switch-input"
              :checked="status.config.allowAutoWake"
              :disabled="saving || !status.config.allowInjection"
              @change="applyPatch({ allowAutoWake: !status.config.allowAutoWake })"
            />
          </label>

          <div class="settings-row settings-row--wrap">
            <div class="settings-row-info">
              <span class="settings-row-title">默认发送方式</span>
            </div>
            <div class="md3e-connected-group" role="radiogroup" aria-label="默认发送方式">
              <button
                v-for="opt in sendModeOptions"
                :key="opt.id"
                type="button"
                role="radio"
                :aria-checked="status.config.defaultSendMode === opt.id"
                class="md3e-connected-item md3e-connected-item--sm"
                :class="{ 'is-active': status.config.defaultSendMode === opt.id }"
                :disabled="saving"
                @click="setDefaultSendMode(opt.id)"
              >
                {{ opt.label }}
              </button>
            </div>
          </div>
        </div>

        <div v-if="assistantList.length > 0" class="settings-group">
          <div v-for="item in assistantList" :key="item.id" class="settings-row">
            <div class="assistant-connect-name">
              <PluginIcon :plugin-id="item.id" :size="16" />
              <div style="display: grid; gap: 2px; min-width: 0">
                <span>{{ item.name }}</span>
                <span
                  style="font-size: 11.5px; font-weight: 400"
                  :style="{
                    color:
                      clients?.[item.id]?.healthState === 'drifted'
                        ? 'var(--m3-error)'
                        : 'var(--m3-on-surface-variant)',
                  }"
                >
                  {{ clientStatusSummary(clients?.[item.id]) }}
                </span>
              </div>
            </div>
            <div class="assistant-connect-actions">
              <button
                v-if="clients?.[item.id]?.healthState === 'drifted'"
                type="button"
                class="reader-text-trigger is-primary"
                :disabled="saving"
                @click="handleClientResync(item.id, item.name)"
              >
                重新同步
              </button>
              <button
                type="button"
                class="reader-text-trigger"
                :class="clients?.[item.id]?.connected ? 'is-danger' : 'is-primary'"
                :disabled="saving"
                @click="handleClientToggle(item.id, item.name)"
              >
                {{ clients?.[item.id]?.connected ? "断开连接" : "一键连接" }}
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
          <div class="settings-group">
            <div class="settings-row settings-row--wrap">
              <div class="settings-row-info">
                <span class="settings-row-title">本地服务监听端口</span>
              </div>
              <div class="settings-row-control">
                <input
                  v-model.number="portDraft"
                  type="number"
                  min="1024"
                  max="65535"
                  class="md3e-input"
                  style="width: 96px; min-height: 32px; text-align: center; font-family: var(--m3-font-mono); font-size: 13px"
                  aria-label="本地服务监听端口"
                />
                <button
                  type="button"
                  class="reader-text-trigger is-primary"
                  :disabled="saving"
                  @click="applyPortAndRestart"
                >
                  保存并重启服务
                </button>
              </div>
            </div>

            <div class="settings-row settings-row--wrap">
              <div class="settings-row-info">
                <span class="settings-row-title">连续自动联动次数上限</span>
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
                style="padding: 7px 14px; border-radius: var(--m3-control-radius); font-size: 12.5px"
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
                style="padding: 7px 14px; border-radius: var(--m3-control-radius); font-size: 12.5px"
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
                style="padding: 7px 14px; border-radius: var(--m3-control-radius); font-size: 12.5px"
                @click="togglePrivacy('allowInternal')"
              >
                包含子代理内部对话
              </button>
            </div>
          </div>

          <div style="display: grid; gap: 8px">
            <strong style="font-size: 13px">MCP 工具接口权限</strong>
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
                style="padding: 10px 12px; border-radius: var(--m3-shape-md); display: grid; gap: 4px"
                @click="toggleTool(tool.name)"
              >
                <div style="display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap">
                  <strong style="font-size: 13px">{{ TOOL_LABELS[tool.name]?.title || tool.name }}</strong>
                  <span style="font-family: var(--m3-font-mono); font-size: 11.5px; color: var(--m3-on-surface-variant)">{{ tool.name }}</span>
                </div>
                <span class="mcp-tool-desc">{{ TOOL_LABELS[tool.name]?.desc || tool.description }}</span>
              </button>
            </div>
          </div>

          <div style="display: grid; gap: 8px">
            <strong style="font-size: 13px">按单个项目文件夹配置与变更预览</strong>
            <HookManager />
          </div>

          <div class="mcp-code-wrap">
            <div class="mcp-code-head">
              <strong style="font-size: 13px">Stdio 转发桥（兼容仅支持 stdio 的客户端）</strong>
              <button
                type="button"
                class="reader-text-trigger is-primary"
                @click="copyValue('stdio-json', stdioConfigJson, 'Stdio 配置')"
              >
                {{ copiedKey === "stdio-json" ? "已复制" : "复制 JSON" }}
              </button>
            </div>
            <pre class="mcp-code-pre" style="white-space: pre-wrap; word-break: break-all"><code>{{ stdioConfigJson }}</code></pre>
          </div>

          <div style="display: grid; gap: 8px">
            <div class="mcp-section-head">
              <strong style="font-size: 13px">最近接口调用记录</strong>
              <span
                v-if="hasTelemetryActivity"
                class="md3e-tabular"
                style="display: inline-flex; align-items: center; gap: 12px; font-size: 12.5px; color: var(--m3-on-surface-variant)"
              >
                <span>活跃连接 <strong style="color: var(--m3-on-surface); font-weight: 600">{{ status.telemetry.sessions.length }}</strong></span>
                <span class="reader-meta-divider" />
                <span>累计请求 <strong style="color: var(--m3-on-surface); font-weight: 600">{{ status.telemetry.totalCalls }}</strong></span>
                <span class="reader-meta-divider" />
                <span>拦截 <strong style="color: var(--m3-on-surface); font-weight: 600">{{ status.telemetry.blockedCalls }}</strong></span>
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
                <span class="mcp-call-time md3e-tabular">{{ formatShortTime(item.timestamp) }}</span>
                <span class="mcp-call-client" :title="item.clientName">{{ formatPluginClientName(item.clientName, sources.state.plugins) }}</span>
                <code class="mcp-call-method">{{ item.toolName || item.method }}</code>
                <span class="mcp-call-args" :title="item.argsSummary || item.errorMessage">
                  {{ item.errorMessage || item.argsSummary || "—" }}
                </span>
                <span
                  class="md3e-tabular"
                  style="font-size: 12px; font-weight: 600"
                  :style="{ color: item.ok ? 'var(--m3-on-surface-variant)' : 'var(--m3-error)' }"
                >
                  {{ item.ok ? formatDurationMs(item.durationMs) : item.blocked ? "已拦截" : "失败" }}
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

    <RestartConfirmDialog
      :open="confirmState.open"
      :action-label="confirmState.actionLabel"
      :probe="confirmState.probe"
      @cancel="confirmState.open = false; confirmState.run = null"
      @confirm="confirmRestartAction"
    />
  </AppDialog>
</template>
