<script setup lang="ts">
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { isScratchConversation, isScratchWorkspacePath } from "../../shared/scratch-workspace";
import type {
  CreateWorkspaceMode,
  MailReference,
  SourceChannelManifest,
} from "../../shared/types";
import { useAppToasts } from "../composables/useAppToasts";
import {
  ensureSourceCatalog,
  getCreateModelPref,
  resolveDefaultSelectionForCatalog,
  saveConversationModelPref,
  saveCreateModelPref,
  useModelCatalog,
} from "../composables/useModelCatalog";
import {
  createConversationViaMailbox,
  fetchUserPreferences,
  patchUserPreferences,
} from "../lib/api";
import {
  buildExternalCreateUrl,
  formatExternalPromptWithRefs,
  launchExternalUri,
} from "../lib/external-open";
import { writeClipboard } from "../lib/markdown";
import { useSourcesStore } from "../stores/sources";
import AppDialog from "./AppDialog.vue";
import AppIcon from "./AppIcon.vue";
import AppSelectMenu, { type SelectMenuOption } from "./AppSelectMenu.vue";
import ModelConfigPicker from "./collab/ModelConfigPicker.vue";
import WorkspaceCwdPicker from "./collab/WorkspaceCwdPicker.vue";
import MessagePreviewDialog from "./MessagePreviewDialog.vue";
import PluginIcon from "./PluginIcon.vue";
import ReferencePickerDialog from "./ReferencePickerDialog.vue";

const WS_MODE_STORAGE_KEY = "archive-viewer-create-ws-mode";
const CHANNEL_STORAGE_PREFIX = "archive-viewer-create-channel:";

const props = withDefaults(
  defineProps<{
    open: boolean;
    mode?: "direct" | "quote";
    initialSourceId?: string;
    initialCwd?: string;
    initialWorkspaceMode?: CreateWorkspaceMode;
    initialStorageProfileId?: string;
    initialReferences?: MailReference[];
    initialPrompt?: string;
    initialModel?: string;
    initialEffort?: string;
    initialServiceTier?: string;
    excludeSource?: string;
    excludeId?: string;
  }>(),
  {
    mode: "direct",
    initialSourceId: "",
    initialCwd: "",
    initialWorkspaceMode: undefined,
    initialStorageProfileId: "",
    initialReferences: () => [],
    initialPrompt: "",
    initialModel: "",
    initialEffort: "",
    initialServiceTier: "",
    excludeSource: undefined,
    excludeId: undefined,
  },
);

const emit = defineEmits<{
  close: [];
  created: [payload: { sourceId: string; conversationId?: string; openAfter: boolean }];
}>();

const router = useRouter();
const sources = useSourcesStore();
const { entryFor } = useModelCatalog();
const { pushToast, trackPendingCreation } = useAppToasts();
const openQueueDialog = inject<() => void>("openQueueDialog", () => {});

const targetSource = ref("");
const targetCwd = ref("");
const workspaceMode = ref<CreateWorkspaceMode>(readCachedWorkspaceMode());
const selectedChannelId = ref("");
const selectedStorageProfileId = ref("primary");
const promptText = ref("");
const references = ref<MailReference[]>([]);
const launchMode = ref<"open" | "background">("open");
const splitMenuOpen = ref(false);
const splitAnchorRef = ref<HTMLElement | null>(null);
const textareaRef = ref<HTMLTextAreaElement | null>(null);
const modelPickerRef = ref<InstanceType<typeof ModelConfigPicker> | null>(null);

const selectedModelId = ref("");
const selectedPlanner = ref("");
const selectedEffort = ref("");
const selectedServiceTier = ref("");
const userTouchedModel = ref(false);
let prefsFetched = false;

const busy = ref(false);
const errorMsg = ref("");
const refPickerOpen = ref(false);
const previewState = ref<{
  open: boolean;
  title: string;
  subtitle: string;
  instructionText: string;
  references: MailReference[];
}>({
  open: false,
  title: "",
  subtitle: "",
  instructionText: "",
  references: [],
});

function readCachedWorkspaceMode(): CreateWorkspaceMode {
  try {
    return localStorage.getItem(WS_MODE_STORAGE_KEY) === "scratch" ? "scratch" : "bound";
  } catch {
    return "bound";
  }
}

function persistWorkspaceMode(mode: CreateWorkspaceMode) {
  try {
    localStorage.setItem(WS_MODE_STORAGE_KEY, mode);
  } catch {
    // ignore storage quota error
  }
  void patchUserPreferences({ createWorkspaceMode: mode }).catch(() => undefined);
}

function readCachedChannel(sourceId: string): string {
  if (!sourceId) return "";
  try {
    return localStorage.getItem(`${CHANNEL_STORAGE_PREFIX}${sourceId}`) || "";
  } catch {
    return "";
  }
}

function persistChannel(sourceId: string, channelId: string) {
  if (!sourceId || !channelId) return;
  try {
    localStorage.setItem(`${CHANNEL_STORAGE_PREFIX}${sourceId}`, channelId);
  } catch {
    // ignore
  }
}

const creatablePlugins = computed(() =>
  sources.enabledPlugins.value.filter((p) => p.capabilities.supportsCreateConversation),
);

const targetPlugin = computed(() =>
  creatablePlugins.value.find((p) => p.id === targetSource.value) ?? creatablePlugins.value[0],
);

const isolatedChannels = computed<SourceChannelManifest[]>(() => {
  const caps = targetPlugin.value?.capabilities;
  if (!caps || caps.channelInterop !== "isolated" || !caps.channels?.length) return [];
  return caps.channels.filter((ch) => ch.supportsCreate);
});

const activeChannel = computed<SourceChannelManifest | null>(() => {
  if (isolatedChannels.value.length === 0) return null;
  return (
    isolatedChannels.value.find((ch) => ch.id === selectedChannelId.value) ??
    isolatedChannels.value[0] ??
    null
  );
});

const isExternalPrefillChannel = computed(() =>
  Boolean(activeChannel.value?.externalCreateSchemeTemplate),
);

const supportsScratch = computed(() => {
  if (activeChannel.value) return activeChannel.value.supportsScratchWorkspace;
  return Boolean(targetPlugin.value?.capabilities.supportsScratchWorkspace);
});

const effectiveWorkspaceMode = computed<CreateWorkspaceMode>(() =>
  supportsScratch.value ? workspaceMode.value : "bound",
);

const canSelectModel = computed(() => {
  if (activeChannel.value) return activeChannel.value.supportsModelSelection;
  return Boolean(targetPlugin.value?.capabilities.supportsModelSelection);
});

const creatableStorageProfiles = computed(() =>
  (targetPlugin.value?.storageProfiles ?? []).filter(
    (p) => p.enabled !== false && p.dirExists,
  ),
);

const storageProfileOptions = computed<SelectMenuOption[]>(() =>
  creatableStorageProfiles.value.map((p) => ({
    value: p.id,
    label: p.label,
  })),
);

const canSelectStorageProfile = computed(
  () => !isExternalPrefillChannel.value && storageProfileOptions.value.length >= 2,
);

function syncStorageProfileForSource(sourceId: string, preferredId?: string) {
  const plugin = creatablePlugins.value.find((p) => p.id === sourceId);
  const profiles = (plugin?.storageProfiles ?? []).filter(
    (p) => p.enabled !== false && p.dirExists,
  );
  if (profiles.length === 0) {
    selectedStorageProfileId.value = "primary";
    return;
  }
  const candidate = preferredId && preferredId !== "all" ? preferredId : "";
  selectedStorageProfileId.value =
    profiles.find((p) => p.id === candidate)?.id ?? profiles[0]?.id ?? "primary";
}

const dialogTitle = computed(() => {
  if (props.mode === "quote") return "引用并新建对话";
  return targetPlugin.value ? `新建 ${targetPlugin.value.title} 对话` : "新建对话";
});

function collectCwdsFor(sourceId: string): string[] {
  const bucket = sources.getBucket(sourceId);
  const seen = new Set<string>();
  const out: string[] = [];
  const sorted = [...bucket.items].sort((a, b) =>
    (b.endedAt || b.updatedAt).localeCompare(a.endedAt || a.updatedAt),
  );
  for (const item of sorted) {
    const cwd = item.cwd?.trim();
    if (!cwd || isScratchConversation(item) || seen.has(cwd)) continue;
    seen.add(cwd);
    out.push(cwd);
    if (out.length >= 12) break;
  }
  return out;
}

const recentCwds = computed(() => {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (cwd?: string) => {
    const clean = cwd?.trim();
    if (!clean || isScratchWorkspacePath(clean) || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };
  push(props.initialCwd);
  for (const cwd of collectCwdsFor(targetSource.value)) push(cwd);
  if (out.length === 0) {
    for (const plugin of creatablePlugins.value) {
      if (plugin.id === targetSource.value) continue;
      for (const cwd of collectCwdsFor(plugin.id)) push(cwd);
    }
  }
  return out.slice(0, 12);
});

function syncChannelForSource(sourceId: string, preferredProfileId?: string) {
  const plugin = creatablePlugins.value.find((p) => p.id === sourceId);
  const channels =
    plugin?.capabilities.channelInterop === "isolated"
      ? (plugin.capabilities.channels ?? []).filter((ch) => ch.supportsCreate)
      : [];
  if (channels.length === 0) {
    selectedChannelId.value = "";
    return;
  }
  if (preferredProfileId && preferredProfileId !== "all" && preferredProfileId !== "primary") {
    const cliCh = channels.find((ch) => !ch.externalCreateSchemeTemplate);
    if (cliCh) {
      selectedChannelId.value = cliCh.id;
      return;
    }
  }
  const cached = readCachedChannel(sourceId);
  selectedChannelId.value =
    channels.find((ch) => ch.id === cached)?.id ?? channels[0]?.id ?? "";
}

function selectChannel(channelId: string) {
  selectedChannelId.value = channelId;
  errorMsg.value = "";
  if (targetSource.value) {
    persistChannel(targetSource.value, channelId);
  }
}

function selectWorkspaceMode(mode: CreateWorkspaceMode) {
  if (workspaceMode.value === mode) return;
  workspaceMode.value = mode;
  errorMsg.value = "";
  persistWorkspaceMode(mode);
}

function applySelectionValues(sel: {
  modelId: string;
  planner: string;
  effort: string;
  serviceTier: string;
}) {
  selectedModelId.value = sel.modelId;
  selectedPlanner.value = sel.planner;
  selectedEffort.value = sel.effort;
  selectedServiceTier.value = sel.serviceTier;
}

function persistCreateModelPref(sourceId = targetSource.value) {
  if (!sourceId) return;
  saveCreateModelPref(sourceId, {
    modelId: selectedModelId.value,
    planner: selectedPlanner.value,
    effort: selectedEffort.value,
    serviceTier: selectedServiceTier.value,
  });
}

function updateCreateModelField(
  patch: Partial<{ modelId: string; planner: string; effort: string; serviceTier: string }>,
) {
  userTouchedModel.value = true;
  if (patch.modelId !== undefined) selectedModelId.value = patch.modelId;
  if (patch.planner !== undefined) selectedPlanner.value = patch.planner;
  if (patch.effort !== undefined) selectedEffort.value = patch.effort;
  if (patch.serviceTier !== undefined) selectedServiceTier.value = patch.serviceTier;
  persistCreateModelPref();
}

function applySourceModelPref(sourceId: string) {
  userTouchedModel.value = false;
  if (!sourceId) {
    applySelectionValues({ modelId: "", planner: "", effort: "", serviceTier: "" });
    return;
  }
  void ensureSourceCatalog(sourceId);
  const saved = getCreateModelPref(sourceId);
  if (saved) {
    applySelectionValues(saved);
    return;
  }
  applySelectionValues(resolveDefaultSelectionForCatalog(entryFor(sourceId).catalog));
}

function selectTargetSource(nextId: string) {
  if (targetSource.value === nextId) return;
  targetSource.value = nextId;
  syncChannelForSource(nextId);
  syncStorageProfileForSource(nextId);
  applySourceModelPref(nextId);
  if (!sources.getBucket(nextId).items.length && !sources.getBucket(nextId).loadingList) {
    void sources.loadList(nextId).catch(() => undefined);
  }
  const cwds = collectCwdsFor(nextId);
  const cleanInitial = isScratchWorkspacePath(props.initialCwd) ? "" : props.initialCwd.trim();
  if (!targetCwd.value || (!cleanInitial && cwds.length > 0)) {
    targetCwd.value = cleanInitial || cwds[0] || targetCwd.value;
  }
}

function removeRef(target: MailReference) {
  references.value = references.value.filter(
    (r) => !(r.source === target.source && r.conversationId === target.conversationId),
  );
}

function openPreview(
  title: string,
  subtitle: string,
  instructionText: string,
  refs: MailReference[],
) {
  previewState.value = { open: true, title, subtitle, instructionText, references: refs };
}

function pickLaunchMode(mode: "open" | "background") {
  launchMode.value = mode;
  splitMenuOpen.value = false;
}

const previewSubtitle = computed(() => {
  const where =
    effectiveWorkspaceMode.value === "scratch"
      ? "无工程临时空间"
      : `工作目录 ${targetCwd.value || "（未选择）"}`;
  return `将在 ${where} 启动 ${targetPlugin.value?.title || ""}`;
});

async function submitExternalPrefill() {
  const plugin = targetPlugin.value;
  const channel = activeChannel.value;
  if (!plugin || !channel?.externalCreateSchemeTemplate) return;
  const isScratch = effectiveWorkspaceMode.value === "scratch";
  const cwd = isScratch ? "" : targetCwd.value.trim();
  if (!isScratch && !cwd) {
    errorMsg.value = "请先选择目标工作目录，或切换为「无工程（临时聊天）」";
    return;
  }
  const content = promptText.value.trim();
  if (!content && references.value.length === 0) {
    errorMsg.value = "请输入首轮任务内容或附加参考对话";
    textareaRef.value?.focus({ preventScroll: true });
    return;
  }

  busy.value = true;
  errorMsg.value = "";
  try {
    const fullPrompt = formatExternalPromptWithRefs(content, references.value);
    const { url, truncatedToClipboard } = buildExternalCreateUrl(
      channel.externalCreateSchemeTemplate,
      { prompt: fullPrompt, ...(cwd ? { cwd } : {}) },
    );
    if (truncatedToClipboard) {
      await writeClipboard(fullPrompt).catch(() => undefined);
    }
    const launched = await launchExternalUri(url);
    if (!launched.ok) {
      errorMsg.value = launched.error || `未能拉起 ${plugin.title} 窗口，请确认已安装对应客户端`;
      return;
    }
    pushToast({
      key: `ext-create:${plugin.id}:${Date.now()}`,
      tone: "info",
      title: `已拉起 ${plugin.title} 窗口`,
      detail: truncatedToClipboard
        ? "指令较长已自动复制到剪贴板，请在打开的窗口中直接粘贴发送"
        : "已在外部窗口预填首轮内容，发送后可在漫游机列表实时查阅",
      durationMs: 6500,
    });
    emit("created", { sourceId: plugin.id, openAfter: false });
    emit("close");
  } finally {
    busy.value = false;
  }
}

async function submitCreate() {
  if (busy.value) return;
  if (isExternalPrefillChannel.value) {
    await submitExternalPrefill();
    return;
  }
  const plugin = targetPlugin.value;
  if (!plugin) {
    errorMsg.value = "当前没有可用的助手支持直接新建对话";
    return;
  }
  const isScratch = effectiveWorkspaceMode.value === "scratch";
  const cwd = isScratch ? "" : targetCwd.value.trim();
  if (!isScratch && !cwd) {
    errorMsg.value = "请先选择目标工作目录，或切换为「无工程（临时聊天）」";
    return;
  }
  const content = promptText.value.trim();
  if (!content && references.value.length === 0) {
    errorMsg.value = "请输入首轮任务内容或附加参考对话";
    textareaRef.value?.focus({ preventScroll: true });
    return;
  }
  const finalContent =
    content || "请结合上方附加的历史参考对话上下文展开分析并推进后续步骤。";

  busy.value = true;
  errorMsg.value = "";
  try {
    const launchParams = canSelectModel.value ? (modelPickerRef.value?.getLaunchParams() ?? {}) : {};
    const res = await createConversationViaMailbox({
      targetSource: plugin.id,
      workspaceMode: isScratch ? "scratch" : "bound",
      ...(isScratch ? {} : { targetCwd: cwd }),
      ...(canSelectStorageProfile.value && selectedStorageProfileId.value !== "primary"
        ? { targetStorageProfileId: selectedStorageProfileId.value }
        : {}),
      content: finalContent,
      ...launchParams,
      ...(references.value.length > 0 ? { references: references.value } : {}),
    });
    if (canSelectModel.value) {
      const toPersist = {
        modelId: selectedModelId.value || launchParams.targetModel || "",
        planner: selectedPlanner.value,
        effort: selectedEffort.value || launchParams.targetEffort || "",
        serviceTier: selectedServiceTier.value || launchParams.targetServiceTier || "",
      };
      saveCreateModelPref(plugin.id, toPersist);
      if (res.conversationId) {
        saveConversationModelPref(plugin.id, res.conversationId, toPersist);
      } else if (res.item?.id) {
        const mailId = res.item.id;
        trackPendingCreation({
          mailId,
          sourceId: plugin.id,
          sourceTitle: plugin.title,
          modelPref: toPersist,
          onOpenConversation: (sid, cid) => {
            void router.push({
              path: `/read/${encodeURIComponent(sid)}/${encodeURIComponent(cid)}`,
              query: { creating: "1" },
            });
          },
          onOpenQueue: openQueueDialog,
        });
      }
    }
    if (!res.conversationId && res.item?.id) {
      pushToast({
        key: `create:${res.item.id}`,
        tone: "info",
        title: `正在后台创建 ${plugin.title} 对话`,
        detail:
          launchMode.value === "open"
            ? "创建完成后将弹出打开提示，当前页面保持不变"
            : "创建完成后可在通知或任务队列中查看",
        actionLabel: "查看任务",
        onAction: openQueueDialog,
        durationMs: 8000,
      });
    }
    void sources.loadMailbox().catch(() => undefined);
    emit("created", {
      sourceId: plugin.id,
      conversationId: res.conversationId,
      openAfter: launchMode.value === "open",
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : "新建对话失败";
    void sources.loadMailbox().catch(() => undefined);
  } finally {
    busy.value = false;
  }
}

function onPointerDown(event: PointerEvent) {
  const target = event.target as Node | null;
  if (splitMenuOpen.value && splitAnchorRef.value && target && !splitAnchorRef.value.contains(target)) {
    splitMenuOpen.value = false;
  }
}

async function ensureSavedWorkspacePref() {
  if (prefsFetched) return;
  prefsFetched = true;
  try {
    const snap = await fetchUserPreferences();
    if (snap.createWorkspaceMode === "bound" || snap.createWorkspaceMode === "scratch") {
      try {
        localStorage.setItem(WS_MODE_STORAGE_KEY, snap.createWorkspaceMode);
      } catch {
        // ignore
      }
      if (!props.initialWorkspaceMode && !isScratchWorkspacePath(props.initialCwd)) {
        workspaceMode.value = snap.createWorkspaceMode;
      }
    }
  } catch {
    // fallback to localStorage / default "bound"
  }
}

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) {
      splitMenuOpen.value = false;
      errorMsg.value = "";
      return;
    }
    void ensureSavedWorkspacePref();
    const candidates = creatablePlugins.value;
    const initial =
      candidates.find((p) => p.id === props.initialSourceId)?.id ?? candidates[0]?.id ?? "";
    targetSource.value = initial;
    syncChannelForSource(initial, props.initialStorageProfileId);
    syncStorageProfileForSource(initial, props.initialStorageProfileId);
    if (initial && !sources.getBucket(initial).items.length && !sources.getBucket(initial).loadingList) {
      void sources.loadList(initial).catch(() => undefined);
    }
    references.value = props.initialReferences.map((r) => ({ ...r, turns: [...r.turns] }));
    promptText.value = props.initialPrompt || "";
    errorMsg.value = "";

    const rawInitialCwd = props.initialCwd.trim();
    if (props.initialWorkspaceMode) {
      workspaceMode.value = props.initialWorkspaceMode;
    } else if (isScratchWorkspacePath(rawInitialCwd)) {
      workspaceMode.value = "scratch";
    } else {
      workspaceMode.value = readCachedWorkspaceMode();
    }

    if (props.initialModel || props.initialEffort || props.initialServiceTier) {
      void ensureSourceCatalog(initial);
      userTouchedModel.value = true;
      applySelectionValues({
        modelId: props.initialModel || "",
        planner: "",
        effort: props.initialEffort || "",
        serviceTier: props.initialServiceTier || "",
      });
    } else {
      applySourceModelPref(initial);
    }
    const cwds = initial ? collectCwdsFor(initial) : [];
    const cleanInitialCwd = isScratchWorkspacePath(rawInitialCwd) ? "" : rawInitialCwd;
    targetCwd.value = cleanInitialCwd || cwds[0] || recentCwds.value[0] || "";
    await nextTick();
    textareaRef.value?.focus({ preventScroll: true });
  },
);

watch(
  () => (targetSource.value ? entryFor(targetSource.value).catalog : null),
  (nextCatalog) => {
    if (!props.open || !targetSource.value || userTouchedModel.value || !nextCatalog) return;
    if (getCreateModelPref(targetSource.value) || selectedModelId.value) return;
    applySelectionValues(resolveDefaultSelectionForCatalog(nextCatalog));
  },
);

onMounted(() => document.addEventListener("pointerdown", onPointerDown));
onBeforeUnmount(() => document.removeEventListener("pointerdown", onPointerDown));
</script>

<template>
  <AppDialog :open="open" :title="dialogTitle" :overflow-visible="true" @close="emit('close')">
    <template #title>
      <div
        v-if="mode === 'quote' && creatablePlugins.length > 0"
        style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap; min-width: 0"
      >
        <h2 class="md3e-dialog-title" style="font-size: 18px">{{ dialogTitle }}</h2>
        <div class="md3e-connected-group" role="group" aria-label="选择目标助手">
          <button
            v-for="p in creatablePlugins"
            :key="p.id"
            type="button"
            class="md3e-connected-item md3e-connected-item--sm"
            :class="{ 'is-active': targetSource === p.id }"
            :disabled="busy"
            @click="selectTargetSource(p.id)"
          >
            <PluginIcon :plugin-id="p.id" :size="15" />
            <span>{{ p.title }}</span>
          </button>
        </div>
      </div>
      <div v-else style="display: inline-flex; align-items: center; gap: 10px; min-width: 0">
        <PluginIcon v-if="targetPlugin" :plugin-id="targetPlugin.id" :size="20" />
        <h2 class="md3e-dialog-title" style="font-size: 18px">{{ dialogTitle }}</h2>
      </div>
    </template>

    <template #headerActions>
      <button
        type="button"
        class="reader-text-trigger"
        :disabled="busy"
        @click="refPickerOpen = true"
      >
        <AppIcon name="plus" :size="15" />
        <span>{{ references.length > 0 ? "追加引用" : "引用历史对话" }}</span>
      </button>
    </template>

    <div style="display: flex; flex-direction: column; gap: 14px; width: 100%; min-width: 0">
      <div
        v-if="isolatedChannels.length > 1"
        class="create-channel-grid"
        role="radiogroup"
        aria-label="选择对话通道"
      >
        <button
          v-for="ch in isolatedChannels"
          :key="ch.id"
          type="button"
          role="radio"
          :aria-checked="activeChannel?.id === ch.id"
          class="md3e-selectable create-channel-card"
          :class="{ 'is-selected': activeChannel?.id === ch.id }"
          :disabled="busy"
          @click="selectChannel(ch.id)"
        >
          <div class="create-channel-card-head">
            <AppIcon
              :name="ch.externalCreateSchemeTemplate ? 'external-link' : 'terminal'"
              :size="15"
            />
            <strong>{{ ch.label }}</strong>
          </div>
          <span v-if="ch.description" class="create-channel-card-desc">
            {{ ch.description }}
          </span>
        </button>
      </div>

      <div class="create-workspace-block">
        <div
          v-if="supportsScratch || canSelectStorageProfile"
          class="create-workspace-mode-row"
        >
          <div
            v-if="supportsScratch"
            class="md3e-connected-group"
            role="radiogroup"
            aria-label="工作区范围"
          >
            <button
              type="button"
              role="radio"
              :aria-checked="effectiveWorkspaceMode === 'bound'"
              class="md3e-connected-item md3e-connected-item--sm"
              :class="{ 'is-active': effectiveWorkspaceMode === 'bound' }"
              :disabled="busy"
              @click="selectWorkspaceMode('bound')"
            >
              <AppIcon name="folder" :size="14" />
              <span>绑定工程目录</span>
            </button>
            <button
              type="button"
              role="radio"
              :aria-checked="effectiveWorkspaceMode === 'scratch'"
              class="md3e-connected-item md3e-connected-item--sm"
              :class="{ 'is-active': effectiveWorkspaceMode === 'scratch' }"
              :disabled="busy"
              @click="selectWorkspaceMode('scratch')"
            >
              <AppIcon name="chat" :size="14" />
              <span>无工程（临时聊天）</span>
            </button>
          </div>

          <div v-if="canSelectStorageProfile" class="create-profile-picker">
            <span class="create-profile-picker-label">目标档案</span>
            <AppSelectMenu
              :model-value="selectedStorageProfileId"
              :options="storageProfileOptions"
              label="选择新建会话归属档案"
              variant="pill"
              align="right"
              :disabled="busy"
              @update:model-value="selectedStorageProfileId = $event"
            />
          </div>
        </div>

        <WorkspaceCwdPicker
          v-if="effectiveWorkspaceMode === 'bound'"
          v-model="targetCwd"
          :recent-cwds="recentCwds"
          :disabled="busy"
        />
        <div v-else class="create-scratch-hint">
          <AppIcon name="sparkles" :size="15" />
          <span>使用独立隔离空白目录发起随手提问，不读写任何本地代码仓库</span>
        </div>
      </div>

      <div v-if="references.length > 0" class="pending-ref-row">
        <span
          v-for="refItem in references"
          :key="`${refItem.source}:${refItem.conversationId}`"
          class="ref-pill-link"
        >
          <button
            type="button"
            class="ref-pill-trigger"
            @click="openPreview('参考对话内容预览', '以下内容将附带进新对话的首轮任务中', '', [refItem])"
          >
            <PluginIcon :plugin-id="refItem.source" :size="13" />
            <span>{{ refItem.title }} 第 {{ refItem.turns.join(",") }} 轮</span>
          </button>
          <button
            type="button"
            class="md3e-icon-trigger"
            style="width: 22px; height: 22px"
            aria-label="移除参考"
            @click="removeRef(refItem)"
          >
            <AppIcon name="close" :size="13" />
          </button>
        </span>
      </div>

      <textarea
        ref="textareaRef"
        v-model="promptText"
        rows="4"
        class="md3e-textarea"
        style="min-height: 96px; resize: vertical"
        :placeholder="
          isExternalPrefillChannel
            ? '输入要预填进外部窗口的首轮任务，支持 Ctrl + Enter 直接拉起…'
            : '输入新对话的首轮任务或指令，支持 Ctrl + Enter 直接开始…'
        "
        @keydown.ctrl.enter.prevent="submitCreate"
      />

      <div v-if="errorMsg" class="md3e-alert md3e-alert--error" role="status">
        <span class="md3e-alert-text">{{ errorMsg }}</span>
      </div>

      <div style="display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap">
        <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap">
          <button
            v-if="isExternalPrefillChannel"
            type="button"
            class="md3e-btn md3e-btn--filled md3e-btn--sm"
            :disabled="busy"
            @click="submitCreate"
          >
            <AppIcon name="external-link" :size="15" />
            <span>{{ busy ? "正在拉起…" : (activeChannel?.externalCreateActionLabel || "拉起窗口预填") }}</span>
          </button>

          <div v-else ref="splitAnchorRef" class="md3e-split-wrap">
            <button
              type="button"
              class="md3e-split-leading"
              :disabled="busy"
              @click="submitCreate"
            >
              {{ busy ? "正在启动…" : launchMode === "open" ? "开始对话" : "后台发起" }}
            </button>
            <button
              type="button"
              class="md3e-split-trailing"
              :class="{ 'is-open': splitMenuOpen }"
              aria-label="切换新建后跳转方式"
              :aria-expanded="splitMenuOpen"
              aria-haspopup="menu"
              :disabled="busy"
              @click.stop="splitMenuOpen = !splitMenuOpen"
            >
              <AppIcon name="chevron-down" :size="16" class="md3e-split-chevron" />
            </button>

            <Transition name="md3e-menu-up">
              <div
                v-if="splitMenuOpen"
                class="md3e-menu-surface is-up is-vue-transition"
                style="left: 0; min-width: 248px; transform-origin: bottom left"
                role="menu"
              >
                <button
                  type="button"
                  class="md3e-menu-item"
                  :class="{ 'is-selected': launchMode === 'open' }"
                  role="menuitemradio"
                  :aria-checked="launchMode === 'open'"
                  style="align-items: flex-start; padding: 10px 12px"
                  @click="pickLaunchMode('open')"
                >
                  <div style="display: grid; gap: 2px; flex: 1; white-space: normal">
                    <div style="font-size: 13px; font-weight: 600">开始对话</div>
                    <div style="font-size: 12px; color: var(--m3-on-surface-variant)">创建后自动跳转到新对话阅读页</div>
                  </div>
                  <AppIcon v-if="launchMode === 'open'" name="check" :size="16" style="color: var(--m3-primary)" />
                </button>
                <button
                  type="button"
                  class="md3e-menu-item"
                  :class="{ 'is-selected': launchMode === 'background' }"
                  role="menuitemradio"
                  :aria-checked="launchMode === 'background'"
                  style="align-items: flex-start; padding: 10px 12px"
                  @click="pickLaunchMode('background')"
                >
                  <div style="display: grid; gap: 2px; flex: 1; white-space: normal">
                    <div style="font-size: 13px; font-weight: 600">后台发起</div>
                    <div style="font-size: 12px; color: var(--m3-on-surface-variant)">留在当前页面，新对话在后台生成</div>
                  </div>
                  <AppIcon v-if="launchMode === 'background'" name="check" :size="16" style="color: var(--m3-primary)" />
                </button>
              </div>
            </Transition>
          </div>

          <template v-if="canSelectModel && targetSource">
            <span class="reader-meta-divider" />
            <ModelConfigPicker
              ref="modelPickerRef"
              :source-id="targetSource"
              :model-id="selectedModelId"
              :planner="selectedPlanner"
              :effort="selectedEffort"
              :service-tier="selectedServiceTier"
              :disabled="busy"
              @update:model-id="updateCreateModelField({ modelId: $event })"
              @update:planner="updateCreateModelField({ planner: $event })"
              @update:effort="updateCreateModelField({ effort: $event })"
              @update:service-tier="updateCreateModelField({ serviceTier: $event })"
            />
          </template>
        </div>

        <button
          type="button"
          class="reader-text-trigger"
          :disabled="busy"
          @click="openPreview('新建对话内容预览', previewSubtitle, promptText, references)"
        >
          <AppIcon name="eye" :size="16" />
          <span>查看完整预览</span>
        </button>
      </div>
    </div>
  </AppDialog>

  <ReferencePickerDialog
    :open="refPickerOpen"
    :initial-references="references"
    :exclude-source="excludeSource"
    :exclude-id="excludeId"
    @close="refPickerOpen = false"
    @confirm="(nextRefs) => { references = nextRefs; refPickerOpen = false; }"
  />

  <MessagePreviewDialog
    :open="previewState.open"
    :title="previewState.title"
    :subtitle="previewState.subtitle"
    :instruction-text="previewState.instructionText"
    :references="previewState.references"
    @close="previewState.open = false"
  />
</template>
