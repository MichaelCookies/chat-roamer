<script setup lang="ts">
import { computed, ref } from "vue";
import type {
  PluginInstallMode,
  PluginPackageSummary,
  PluginPermission,
  SourceStorageProfileSummary,
} from "../../../shared/types";
import AppIcon from "../AppIcon.vue";
import PluginIcon from "../PluginIcon.vue";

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

const EXTERNAL_MODE_LABELS: Partial<Record<PluginInstallMode, { label: string; tone: string }>> = {
  copy: { label: "本地导入", tone: "md3e-badge--tone-secondary" },
  link: { label: "开发链接", tone: "md3e-badge--tone-tertiary" },
  github: { label: "GitHub 扩展", tone: "md3e-badge--tone-secondary" },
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
  <div
    class="md3e-card md3e-card--shape-lg plugin-manage-card"
    :class="pkg.enabled ? 'md3e-card--elevation-low' : 'md3e-card--elevation-base'"
  >
    <div class="plugin-manage-head">
      <div class="plugin-manage-title-wrap">
        <span class="brand-badge" style="width: 32px; height: 32px">
          <PluginIcon :plugin-id="pkg.id" :size="18" />
        </span>
        <strong style="font-size: 15px">{{ pkg.name }}</strong>
        <template v-if="pkg.origin === 'external'">
          <span class="md3e-tabular" style="font-size: 12.5px; color: var(--m3-on-surface-variant)">
            v{{ pkg.version }}
          </span>
          <span
            v-if="externalModeBadge"
            class="md3e-badge md3e-badge--shape-soft"
            :class="externalModeBadge.tone"
          >
            {{ externalModeBadge.label }}
          </span>
        </template>
      </div>

      <label class="md3e-switch" style="flex-shrink: 0">
        <input
          type="checkbox"
          class="md3e-switch-input"
          :checked="pkg.enabled"
          :disabled="busy"
          :aria-label="`启用 ${pkg.name} 插件`"
          @change="emit('toggleEnabled')"
        />
      </label>
    </div>

    <div v-if="pkg.installMode === 'github'" class="md3e-alert md3e-alert--warning" style="padding: 9px 12px; font-size: 12.5px">
      <span class="md3e-alert-text">
        来自 GitHub 的扩展插件，高权限能力已默认关闭
        <template v-if="pkg.sourceSpec">（{{ pkg.sourceSpec }}）</template>
      </span>
    </div>

    <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">
      {{ pkg.description }}
    </p>

    <p v-if="pkg.installMode === 'link' && pkg.localDir" style="font-size: 12.5px; color: var(--m3-on-surface-variant); word-break: break-all">
      开发目录：{{ pkg.localDir }}
    </p>

    <div v-if="capabilityBadges.length > 0" class="conversation-card-meta">
      <span
        v-for="cap in capabilityBadges"
        :key="cap"
        class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft"
      >
        {{ cap }}
      </span>
    </div>

    <div v-if="pkg.kind === 'source'" style="display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; min-width: 0">
      <div class="plugin-dir-row">
        <div
          class="plugin-path-input-wrap"
          :class="{
            'is-error': dirIssue?.tone === 'error',
            'is-warn': dirIssue?.tone === 'warn',
          }"
        >
          <input
            :value="dirDraft"
            type="text"
            class="plugin-path-input-native"
            :placeholder="pkg.origin === 'external' ? '输入或选择授权读取的本地会话文件夹路径' : `默认：${pkg.defaultDirHint || ''}`"
            :disabled="busy"
            @input="emit('update:dirDraft', ($event.target as HTMLInputElement).value)"
            @keydown.enter="isDirDirty && dirDraft.trim() ? emit('saveRootDir') : undefined"
            @keydown.esc="isDirDirty ? emit('update:dirDraft', pkg.rootDir ?? '') : undefined"
          />
          <span
            v-if="savedHint && !isDirDirty"
            style="display: inline-flex; align-items: center; gap: 3px; padding: 0 6px; font-size: 12px; font-weight: 600; color: var(--m3-primary); white-space: nowrap; flex-shrink: 0"
          >
            <AppIcon name="check" :size="14" />
            已保存
          </span>
          <span
            v-else-if="!isDirDirty && typeof primaryProfile?.conversationCount === 'number'"
            class="plugin-profile-meta md3e-tabular"
            style="padding: 0 6px"
          >
            {{ primaryProfile.conversationCount }} 条会话
          </span>
          <button
            v-if="canOpenDirectoryPath && !isDirDirty && pkg.rootDir && pkg.dirExists !== false"
            type="button"
            class="md3e-icon-trigger"
            style="width: 30px; height: 30px; flex-shrink: 0"
            title="在资源管理器中打开"
            aria-label="在资源管理器中打开"
            :disabled="busy"
            @click="emit('openProfileDir', pkg.rootDir)"
          >
            <AppIcon name="external-link" :size="15" />
          </button>
          <button
            v-if="canPickDirectory"
            type="button"
            class="md3e-icon-trigger"
            style="width: 30px; height: 30px; flex-shrink: 0"
            title="选择文件夹"
            aria-label="选择文件夹"
            :disabled="busy"
            @click="emit('chooseDir')"
          >
            <AppIcon name="folder" :size="15" />
          </button>
        </div>
        <button
          v-if="isDirDirty"
          type="button"
          class="reader-text-trigger is-primary"
          style="flex-shrink: 0"
          :disabled="busy || !dirDraft.trim()"
          @click="emit('saveRootDir')"
        >
          应用目录
        </button>
      </div>
      <p
        v-if="dirIssue"
        style="font-size: 12.5px; line-height: 1.45"
        :style="{ color: dirIssue.tone === 'error' ? 'var(--m3-error)' : 'var(--m3-tertiary)' }"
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
              <input
                v-model="aliasDraft"
                type="text"
                maxlength="48"
                class="plugin-profile-alias-input"
                :placeholder="profile.defaultLabel || profile.label"
                :disabled="busy"
                @keydown.enter.prevent="commitEditAlias(profile)"
                @keydown.esc.prevent="cancelEditAlias"
              />
              <button
                type="button"
                class="reader-text-trigger is-primary"
                :disabled="busy"
                @click="commitEditAlias(profile)"
              >
                保存
              </button>
              <button
                v-if="profile.alias"
                type="button"
                class="reader-text-trigger"
                :disabled="busy"
                @click="resetProfileAlias(profile)"
              >
                恢复默认
              </button>
              <button
                type="button"
                class="reader-text-trigger"
                :disabled="busy"
                @click="cancelEditAlias"
              >
                取消
              </button>
            </div>
          </template>

          <template v-else>
            <div class="plugin-profile-row-main">
              <span
                class="md3e-badge md3e-badge--shape-soft"
                :class="
                  profile.enabled === false
                    ? 'md3e-badge--tone-neutral'
                    : profile.origin === 'discovered'
                      ? 'md3e-badge--tone-secondary'
                      : 'md3e-badge--tone-neutral'
                "
              >
                {{ profile.label }}
              </span>
              <span class="plugin-profile-path" :title="profile.rootDir">
                {{ profile.rootDir }}
              </span>
            </div>

            <div class="plugin-profile-actions">
              <span class="plugin-profile-meta md3e-tabular">
                {{ formatProfileStatusText(profile) }}
              </span>

              <button
                type="button"
                class="md3e-icon-trigger plugin-profile-icon-btn"
                title="设置显示别名"
                aria-label="设置显示别名"
                :disabled="busy"
                @click="startEditAlias(profile)"
              >
                <AppIcon name="edit" :size="14" />
              </button>

              <button
                v-if="canOpenDirectoryPath && profile.dirExists"
                type="button"
                class="md3e-icon-trigger plugin-profile-icon-btn"
                title="在资源管理器中打开"
                aria-label="在资源管理器中打开"
                :disabled="busy"
                @click="emit('openProfileDir', profile.rootDir)"
              >
                <AppIcon name="folder-open" :size="14" />
              </button>

              <label
                class="md3e-switch plugin-profile-switch"
                :title="profile.enabled === false ? '重新启用该目录' : '忽略该目录（不扫描会话）'"
              >
                <input
                  type="checkbox"
                  class="md3e-switch-input"
                  :checked="profile.enabled !== false"
                  :disabled="busy"
                  :aria-label="profile.origin === 'discovered' ? `启用自动发现目录 ${profile.label}` : `启用附加目录 ${profile.label}`"
                  @change="emit('toggleProfileEnabled', profile.id, profile.enabled === false)"
                />
              </label>

              <button
                v-if="profile.origin === 'manual'"
                type="button"
                class="md3e-icon-trigger plugin-profile-icon-btn"
                title="移除该附加目录"
                aria-label="移除该附加目录"
                :disabled="busy"
                @click="emit('removeExtraDir', profile.rootDir)"
              >
                <AppIcon name="close" :size="14" />
              </button>
            </div>
          </template>
        </div>

        <div v-if="pkg.supportsMultiRoot && addingExtra" class="plugin-dir-row">
          <div class="plugin-path-input-wrap">
            <input
              v-model="extraDirInput"
              type="text"
              class="plugin-path-input-native"
              placeholder="输入或选择附加会话文件夹路径"
              :disabled="busy"
              @keydown.enter="submitExtraDir"
              @keydown.esc="cancelExtraDir"
            />
            <button
              v-if="canPickDirectory"
              type="button"
              class="md3e-icon-trigger"
              style="width: 30px; height: 30px; flex-shrink: 0"
              title="选择附加文件夹"
              aria-label="选择附加文件夹"
              :disabled="busy"
              @click="emit('chooseExtraDir'); cancelExtraDir()"
            >
              <AppIcon name="folder" :size="15" />
            </button>
          </div>
          <button
            type="button"
            class="reader-text-trigger is-primary"
            style="flex-shrink: 0"
            :disabled="busy || !extraDirInput.trim()"
            @click="submitExtraDir"
          >
            添加
          </button>
          <button
            type="button"
            class="reader-text-trigger"
            style="flex-shrink: 0"
            :disabled="busy"
            @click="cancelExtraDir"
          >
            取消
          </button>
        </div>

        <div v-else-if="pkg.supportsMultiRoot" class="plugin-profile-add-bar">
          <button
            type="button"
            class="reader-text-trigger"
            :disabled="busy"
            @click="addingExtra = true"
          >
            <AppIcon name="plus" :size="14" />
            <span>添加附加目录</span>
          </button>
        </div>
      </div>
    </div>

    <template v-if="pkg.permissions.length > 0">
      <p v-if="readPermDisabled" style="font-size: 12.5px; color: var(--m3-tertiary); line-height: 1.45">
        已关闭「读取本地会话记录」权限，重新开启后方可读取该来源的对话列表。
      </p>
      <div v-if="pkg.origin === 'external'" class="plugin-perm-grid">
        <button
          v-for="perm in pkg.permissions"
          :key="perm"
          type="button"
          role="checkbox"
          :aria-checked="pkg.grantedPermissions.includes(perm)"
          class="md3e-selectable plugin-perm-card"
          :class="{ 'is-selected': pkg.grantedPermissions.includes(perm) }"
          :disabled="busy"
          @click="emit('togglePermission', perm)"
        >
          <div class="plugin-perm-head">
            <span>{{ PERMISSION_META[perm].label }}</span>
            <span
              v-if="PERMISSION_META[perm].elevated"
              style="font-size: 11.5px; font-weight: 600; color: var(--m3-tertiary); line-height: 1; flex-shrink: 0"
            >
              高权限
            </span>
          </div>
          <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
        </button>
      </div>

      <div v-else class="mcp-details md3e-disclosure" :class="{ 'is-open': permOpen }">
        <button type="button" class="mcp-details-summary" :aria-expanded="permOpen" @click="permOpen = !permOpen">
          <span>权限授权</span>
          <AppIcon name="chevron-down" :size="17" class="md3e-disclosure-chevron" />
        </button>
        <div class="md3e-collapse" :class="{ 'is-open': permOpen }">
          <div class="md3e-collapse-inner">
            <div class="plugin-perm-grid" style="padding: 4px 12px 12px">
              <button
                v-for="perm in pkg.permissions"
                :key="perm"
                type="button"
                role="checkbox"
                :aria-checked="pkg.grantedPermissions.includes(perm)"
                class="md3e-selectable plugin-perm-card"
                :class="{ 'is-selected': pkg.grantedPermissions.includes(perm) }"
                :disabled="busy"
                @click="emit('togglePermission', perm)"
              >
                <div class="plugin-perm-head">
                  <span>{{ PERMISSION_META[perm].label }}</span>
                  <span
                    v-if="PERMISSION_META[perm].elevated"
                    style="font-size: 11.5px; font-weight: 600; color: var(--m3-tertiary); line-height: 1; flex-shrink: 0"
                  >
                    高权限
                  </span>
                </div>
                <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div v-if="pkg.origin === 'external'" class="plugin-card-actions">
      <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
        {{ pkg.author ? `作者 ${pkg.author}` : (pkg.sourceSpec || "外部扩展插件") }}
      </span>
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
        <button
          v-if="pkg.installMode === 'link'"
          type="button"
          class="md3e-btn md3e-btn--text md3e-btn--sm"
          :disabled="busy"
          @click="emit('reload')"
        >
          <AppIcon :name="reloadedHint ? 'check' : 'refresh'" :size="15" />
          <span>{{ reloadedHint ? "已热重载" : "热重载" }}</span>
        </button>

        <template v-if="confirmingRemove">
          <button type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-error)" :disabled="busy" @click="emit('confirmRemove')">
            {{ pkg.installMode === "link" ? "确认解除链接" : "确认卸载" }}
          </button>
          <button type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" :disabled="busy" @click="emit('cancelRemove')">取消</button>
        </template>
        <button v-else type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-error)" :disabled="busy" @click="emit('requestRemove')">
          <AppIcon name="close" :size="15" />
          <span>{{ pkg.installMode === "link" ? "解除开发链接" : "卸载插件" }}</span>
        </button>
      </div>
    </div>

    <div v-if="pkg.kind !== 'source' && errorText" class="md3e-alert md3e-alert--error">{{ errorText }}</div>
  </div>
</template>
