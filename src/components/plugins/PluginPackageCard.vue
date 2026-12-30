<script setup lang="ts">
import { computed, ref } from "vue";
import type {
  PluginInstallMode,
  PluginPackageSummary,
  PluginPermission,
  SourceStorageProfileSummary,
} from "../../../shared/types";
import {
  UiAlert,
  UiAvatar,
  UiBadge,
  UiButton,
  UiCard,
  UiDisclosure,
  UiIcon,
  UiIconButton,
  UiInput,
  UiSwitch,
} from "../ui";

interface PermissionMeta {
  label: string;
  desc: string;
  elevated: boolean;
}

const PERMISSION_META: Record<PluginPermission, PermissionMeta> = {
  read_sessions: { label: "读取本地会话记录", desc: "扫描并解析已选会话文件夹中的对话正文与附件", elevated: false },
  live_status: { label: "检测实时生成状态", desc: "读取会话末尾动态以判断助手是否正在回复", elevated: false },
  spawn_cli: { label: "后台唤醒本地助手", desc: "发送追问或联动协作时启动对应本地命令行续跑", elevated: true },
  edit_client_config: { label: "写入客户端连接配置", desc: "在客户端配置文件中自动写入或移除连接与触发器", elevated: true },
};

const EXTERNAL_MODE_LABELS: Partial<Record<PluginInstallMode, { label: string; tone: "secondary" | "tertiary" }>> = {
  copy: { label: "本地导入", tone: "secondary" },
  link: { label: "开发链接", tone: "tertiary" },
  github: { label: "GitHub 扩展", tone: "secondary" },
};

const props = defineProps<{
  pkg: PluginPackageSummary;
  dirDraft: string;
  busy: boolean;
  errorText: string;
  savedHint: boolean;
  reloadedHint: boolean;
  confirmingRemove: boolean;
  canPickDirectory: boolean;
  canOpenDirectoryPath: boolean;
}>();

const emit = defineEmits<{
  "update:dirDraft": [val: string];
  toggleEnabled: [];
  togglePermission: [perm: PluginPermission];
  chooseDir: [];
  saveRootDir: [];
  addExtraDir: [dirPath: string];
  chooseExtraDir: [];
  removeExtraDir: [dirPath: string];
  toggleProfileEnabled: [profileId: string, nextEnabled: boolean];
  saveProfileAlias: [profileId: string, alias: string];
  openProfileDir: [dirPath: string];
  reload: [];
  requestRemove: [];
  confirmRemove: [];
  cancelRemove: [];
}>();

const permOpen = ref(false);
const addingExtra = ref(false);
const extraDirInput = ref("");
const editingAliasId = ref("");
const aliasDraft = ref("");

const secondaryProfiles = computed<SourceStorageProfileSummary[]>(() =>
  (props.pkg.storageProfiles ?? []).filter((p) => p.origin !== "primary"),
);
const primaryProfile = computed<SourceStorageProfileSummary | undefined>(() =>
  (props.pkg.storageProfiles ?? []).find((p) => p.origin === "primary"),
);

function startEditAlias(profile: SourceStorageProfileSummary) {
  editingAliasId.value = profile.id;
  aliasDraft.value = profile.alias ?? profile.label;
}

function cancelEditAlias() {
  editingAliasId.value = "";
  aliasDraft.value = "";
}

function commitEditAlias(profile: SourceStorageProfileSummary) {
  const trimmed = aliasDraft.value.trim();
  const nextAlias =
    !trimmed || trimmed === (profile.defaultLabel ?? "") ? "" : trimmed;
  emit("saveProfileAlias", profile.id, nextAlias);
  cancelEditAlias();
}

function resetProfileAlias(profile: SourceStorageProfileSummary) {
  emit("saveProfileAlias", profile.id, "");
  cancelEditAlias();
}

function formatProfileStatusText(profile: SourceStorageProfileSummary): string {
  if (profile.enabled === false) return "已忽略";
  if (!profile.dirExists) return "目录不存在";
  if (typeof profile.conversationCount === "number") {
    return `${profile.conversationCount} 条会话`;
  }
  return profile.origin === "discovered" ? "自动发现" : "附加目录";
}

function submitExtraDir() {
  const trimmed = extraDirInput.value.trim();
  if (!trimmed) return;
  emit("addExtraDir", trimmed);
  extraDirInput.value = "";
  addingExtra.value = false;
}

function cancelExtraDir() {
  extraDirInput.value = "";
  addingExtra.value = false;
}

function formatSourceCapabilities(pkg: PluginPackageSummary): string[] {
  if (pkg.kind !== "source") return [];
  const caps = pkg.sourceCapabilities ?? {};
  const list: string[] = [];
  if (caps.supportsToolCalls) list.push("工具步骤折叠");
  if (caps.supportsDeepLink) list.push("深链直达");
  if (caps.supportsCliScope) list.push("含 CLI 会话");
  if (caps.supportsArchivedScope) list.push("归档分类");
  if (caps.supportsGrounding) list.push("联网溯源");
  if (caps.supportsClientFileImport) list.push("临时文件载入");
  if (caps.supportsCollaboration) list.push("跨助手协作");
  return list;
}

const capabilityBadges = computed(() => formatSourceCapabilities(props.pkg));
const externalModeBadge = computed(() =>
  props.pkg.origin === "external" ? EXTERNAL_MODE_LABELS[props.pkg.installMode] : undefined,
);

const isDirDirty = computed(
  () => props.dirDraft.trim() !== (props.pkg.rootDir ?? "").trim(),
);

const dirIssue = computed<{ text: string; tone: "error" | "warn" } | null>(() => {
  if (props.pkg.kind !== "source") return null;
  if (props.errorText) return { text: props.errorText, tone: "error" };
  if (!props.pkg.enabled) return null;
  if (!props.pkg.rootDir) {
    return { text: "尚未指定会话文件夹，请选择或输入本地路径", tone: "warn" };
  }
  if (props.pkg.dirExists === false) {
    return { text: "当前文件夹路径不存在或无法访问，请核对后重新应用", tone: "error" };
  }
  return null;
});

const readPermDisabled = computed(
  () =>
    props.pkg.kind === "source" &&
    props.pkg.enabled &&
    props.pkg.permissions.includes("read_sessions") &&
    !props.pkg.grantedPermissions.includes("read_sessions"),
);
</script>

<template>
  <UiCard
    shape="lg"
    :elevation="pkg.enabled ? 'low' : 'base'"
    class="plugin-manage-card"
  >
    <div class="plugin-manage-head">
      <div class="plugin-manage-title-wrap">
        <span class="brand-badge" style="width: 32px; height: 32px">
          <UiAvatar kind="plugin" :plugin-id="pkg.id" :size="18" />
        </span>
        <strong style="font-size: 15px">{{ pkg.name }}</strong>
        <template v-if="pkg.origin === 'external'">
          <span class="ui-tabular" style="font-size: 12.5px; color: var(--sys-on-surface-variant)">
            v{{ pkg.version }}
          </span>
          <UiBadge
            v-if="externalModeBadge"
            :tone="externalModeBadge.tone"
            shape="soft"
          >
            {{ externalModeBadge.label }}
          </UiBadge>
        </template>
      </div>

      <UiSwitch
        :model-value="pkg.enabled"
        style="flex-shrink: 0"
        :disabled="busy"
        :aria-label="`启用 ${pkg.name} 插件`"
        @change="emit('toggleEnabled')"
      />
    </div>

    <UiAlert v-if="pkg.installMode === 'github'" tone="warning" style="padding: 9px 12px; font-size: 12.5px">
      来自 GitHub 的扩展插件，高权限能力已默认关闭
      <template v-if="pkg.sourceSpec">（{{ pkg.sourceSpec }}）</template>
    </UiAlert>

    <p style="font-size: 13.5px; color: var(--sys-on-surface-variant); line-height: 1.55">
      {{ pkg.description }}
    </p>

    <p v-if="pkg.installMode === 'link' && pkg.localDir" style="font-size: 12.5px; color: var(--sys-on-surface-variant); word-break: break-all">
      开发目录：{{ pkg.localDir }}
    </p>

    <div v-if="capabilityBadges.length > 0" class="conversation-card-meta">
      <UiBadge
        v-for="cap in capabilityBadges"
        :key="cap"
        tone="neutral"
        shape="soft"
      >
        {{ cap }}
      </UiBadge>
    </div>

    <div v-if="pkg.kind === 'source'" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0">
      <div class="plugin-dir-row">
        <UiInput
          :model-value="dirDraft"
          type="text"
          variant="bare"
          wrapper-class="plugin-path-input-wrap"
          :class="{
            'is-error': dirIssue?.tone === 'error',
            'is-warn': dirIssue?.tone === 'warn',
          }"
          input-class="plugin-path-input-native"
          :placeholder="pkg.origin === 'external' ? '输入或选择授权读取的本地会话文件夹路径' : `默认：${pkg.defaultDirHint || ''}`"
          :disabled="busy"
          @update:model-value="emit('update:dirDraft', $event)"
          @keydown.enter="isDirDirty && dirDraft.trim() ? emit('saveRootDir') : undefined"
          @keydown.esc="isDirDirty ? emit('update:dirDraft', pkg.rootDir ?? '') : undefined"
        >
          <template #suffix>
            <span
              v-if="savedHint && !isDirDirty"
              style="display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; font-size: 12px; font-weight: 600; color: var(--sys-primary); white-space: nowrap; flex-shrink: 0"
            >
              <UiIcon name="check" :size="14" />
              已保存
            </span>
            <span
              v-else-if="!isDirDirty && typeof primaryProfile?.conversationCount === 'number'"
              class="plugin-profile-meta ui-tabular"
              style="padding: 0 6px"
            >
              {{ primaryProfile.conversationCount }} 条会话
            </span>
            <UiIconButton
              v-if="canOpenDirectoryPath && !isDirDirty && pkg.rootDir && pkg.dirExists !== false"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="在资源管理器中打开"
              aria-label="在资源管理器中打开"
              :disabled="busy"
              @click="emit('openProfileDir', pkg.rootDir)"
            >
              <UiIcon name="external-link" :size="15" />
            </UiIconButton>
            <UiIconButton
              v-if="canPickDirectory"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="选择文件夹"
              aria-label="选择文件夹"
              :disabled="busy"
              @click="emit('chooseDir')"
            >
              <UiIcon name="folder" :size="15" />
            </UiIconButton>
          </template>
        </UiInput>
        <UiButton
          v-if="isDirDirty"
          variant="ghost"
          tone="primary"
          style="flex-shrink: 0"
          :disabled="busy || !dirDraft.trim()"
          @click="emit('saveRootDir')"
        >
          应用目录
        </UiButton>
      </div>
      <p
        v-if="dirIssue"
        style="font-size: 12.5px; line-height: 1.45"
        :style="{ color: dirIssue.tone === 'error' ? 'var(--sys-error)' : 'var(--sys-tertiary)' }"
      >
        {{ dirIssue.text }}
      </p>

      <div
        v-if="pkg.supportsMultiRoot || secondaryProfiles.length > 0"
        class="plugin-extra-profiles"
      >
        <div
          v-for="profile in secondaryProfiles"
          :key="profile.id"
          class="plugin-profile-row"
          :class="{ 'is-disabled': profile.enabled === false }"
        >
          <template v-if="editingAliasId === profile.id">
            <div class="plugin-profile-alias-edit">
              <UiInput
                v-model="aliasDraft"
                type="text"
                variant="bare"
                maxlength="48"
                input-class="plugin-profile-alias-input"
                :placeholder="profile.defaultLabel || profile.label"
                :disabled="busy"
                @keydown.enter.prevent="commitEditAlias(profile)"
                @keydown.esc.prevent="cancelEditAlias"
              />
              <UiButton
                variant="ghost"
                tone="primary"
                :disabled="busy"
                @click="commitEditAlias(profile)"
              >
                保存
              </UiButton>
              <UiButton
                v-if="profile.alias"
                variant="ghost"
                :disabled="busy"
                @click="resetProfileAlias(profile)"
              >
                恢复默认
              </UiButton>
              <UiButton
                variant="ghost"
                :disabled="busy"
                @click="cancelEditAlias"
              >
                取消
              </UiButton>
            </div>
          </template>

          <template v-else>
            <div class="plugin-profile-row-main">
              <UiBadge
                :tone="profile.enabled === false ? 'neutral' : profile.origin === 'discovered' ? 'secondary' : 'neutral'"
                shape="soft"
              >
                {{ profile.label }}
              </UiBadge>
              <span class="plugin-profile-path" :title="profile.rootDir">
                {{ profile.rootDir }}
              </span>
            </div>

            <div class="plugin-profile-actions">
              <span class="plugin-profile-meta ui-tabular">
                {{ formatProfileStatusText(profile) }}
              </span>

              <UiIconButton
                class="plugin-profile-icon-btn"
                title="设置显示别名"
                aria-label="设置显示别名"
                :disabled="busy"
                @click="startEditAlias(profile)"
              >
                <UiIcon name="edit" :size="14" />
              </UiIconButton>

              <UiIconButton
                v-if="canOpenDirectoryPath && profile.dirExists"
                class="plugin-profile-icon-btn"
                title="在资源管理器中打开"
                aria-label="在资源管理器中打开"
                :disabled="busy"
                @click="emit('openProfileDir', profile.rootDir)"
              >
                <UiIcon name="folder-open" :size="14" />
              </UiIconButton>

              <UiSwitch
                :model-value="profile.enabled !== false"
                class="plugin-profile-switch"
                :title="profile.enabled === false ? '重新启用该目录' : '忽略该目录（不扫描会话）'"
                :disabled="busy"
                :aria-label="profile.origin === 'discovered' ? `启用自动发现目录 ${profile.label}` : `启用附加目录 ${profile.label}`"
                @change="emit('toggleProfileEnabled', profile.id, profile.enabled === false)"
              />

              <UiIconButton
                v-if="profile.origin === 'manual'"
                class="plugin-profile-icon-btn"
                title="移除该附加目录"
                aria-label="移除该附加目录"
                :disabled="busy"
                @click="emit('removeExtraDir', profile.rootDir)"
              >
                <UiIcon name="close" :size="14" />
              </UiIconButton>
            </div>
          </template>
        </div>

        <div v-if="pkg.supportsMultiRoot && addingExtra" class="plugin-dir-row">
          <UiInput
            v-model="extraDirInput"
            type="text"
            variant="bare"
            wrapper-class="plugin-path-input-wrap"
            input-class="plugin-path-input-native"
            placeholder="输入或选择附加会话文件夹路径"
            :disabled="busy"
            @keydown.enter="submitExtraDir"
            @keydown.esc="cancelExtraDir"
          >
            <template #suffix>
              <UiIconButton
                v-if="canPickDirectory"
                style="width: 30px; height: 30px; flex-shrink: 0"
                title="选择附加文件夹"
                aria-label="选择附加文件夹"
                :disabled="busy"
                @click="emit('chooseExtraDir'); cancelExtraDir()"
              >
                <UiIcon name="folder" :size="15" />
              </UiIconButton>
            </template>
          </UiInput>
          <UiButton
            variant="ghost"
            tone="primary"
            style="flex-shrink: 0"
            :disabled="busy || !extraDirInput.trim()"
            @click="submitExtraDir"
          >
            添加
          </UiButton>
          <UiButton
            variant="ghost"
            style="flex-shrink: 0"
            :disabled="busy"
            @click="cancelExtraDir"
          >
            取消
          </UiButton>
        </div>

        <div v-else-if="pkg.supportsMultiRoot" class="plugin-profile-add-bar">
          <UiButton
            variant="ghost"
            :disabled="busy"
            @click="addingExtra = true"
          >
            <UiIcon name="plus" :size="14" />
            <span>添加附加目录</span>
          </UiButton>
        </div>
      </div>
    </div>

    <template v-if="pkg.permissions.length > 0">
      <p v-if="readPermDisabled" style="font-size: 12.5px; color: var(--sys-tertiary); line-height: 1.45">
        已关闭「读取本地会话记录」权限，重新开启后方可读取该来源的对话列表。
      </p>
      <div v-if="pkg.origin === 'external'" class="plugin-perm-grid">
        <UiCard
          v-for="perm in pkg.permissions"
          :key="perm"
          as="button"
          selectable
          :selected="pkg.grantedPermissions.includes(perm)"
          role="checkbox"
          :aria-checked="pkg.grantedPermissions.includes(perm)"
          class="plugin-perm-card"
          :disabled="busy"
          @click="emit('togglePermission', perm)"
        >
          <div class="plugin-perm-head">
            <span>{{ PERMISSION_META[perm].label }}</span>
            <span
              v-if="PERMISSION_META[perm].elevated"
              style="font-size: 11.5px; font-weight: 600; color: var(--sys-tertiary); line-height: 1; flex-shrink: 0"
            >
              高权限
            </span>
          </div>
          <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
        </UiCard>
      </div>

      <UiDisclosure
        v-else
        v-model:open="permOpen"
        class="mcp-details"
        summary-class="mcp-details-summary"
      >
        <template #summary>
          <span>权限授权</span>
        </template>
        <div class="plugin-perm-grid" style="padding: 4px 12px 12px">
          <UiCard
            v-for="perm in pkg.permissions"
            :key="perm"
            as="button"
            selectable
            :selected="pkg.grantedPermissions.includes(perm)"
            role="checkbox"
            :aria-checked="pkg.grantedPermissions.includes(perm)"
            class="plugin-perm-card"
            :disabled="busy"
            @click="emit('togglePermission', perm)"
          >
            <div class="plugin-perm-head">
              <span>{{ PERMISSION_META[perm].label }}</span>
              <span
                v-if="PERMISSION_META[perm].elevated"
                style="font-size: 11.5px; font-weight: 600; color: var(--sys-tertiary); line-height: 1; flex-shrink: 0"
              >
                高权限
              </span>
            </div>
            <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
          </UiCard>
        </div>
      </UiDisclosure>
    </template>

    <div class="plugin-card-actions">
      <span style="font-size: 12px; color: var(--sys-on-surface-variant)">
        {{ pkg.author ? `作者 ${pkg.author}` : (pkg.sourceSpec || (pkg.origin === "builtin" ? "预装插件" : "外部扩展插件")) }}
      </span>
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
        <UiButton
          v-if="pkg.installMode === 'link'"
          variant="text"
          tone="primary"
          size="sm"
          :disabled="busy"
          @click="emit('reload')"
        >
          <UiIcon :name="reloadedHint ? 'check' : 'refresh'" :size="15" />
          <span>{{ reloadedHint ? "已热重载" : "热重载" }}</span>
        </UiButton>

        <template v-if="confirmingRemove">
          <UiButton variant="text" tone="danger" size="sm" :disabled="busy" @click="emit('confirmRemove')">
            {{ pkg.installMode === "link" ? "确认解除链接" : "确认卸载" }}
          </UiButton>
          <UiButton variant="text" tone="primary" size="sm" :disabled="busy" @click="emit('cancelRemove')">取消</UiButton>
        </template>
        <UiButton v-else variant="text" tone="danger" size="sm" :disabled="busy" @click="emit('requestRemove')">
          <UiIcon name="close" :size="15" />
          <span>{{ pkg.installMode === "link" ? "解除开发链接" : "卸载插件" }}</span>
        </UiButton>
      </div>
    </div>

    <UiAlert v-if="pkg.kind !== 'source' && errorText" tone="error">{{ errorText }}</UiAlert>
  </UiCard>
</template>
