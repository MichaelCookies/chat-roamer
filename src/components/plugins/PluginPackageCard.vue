<script setup lang="ts">
import { ref } from "vue";
import type { PluginInstallMode, PluginPackageSummary, PluginPermission } from "../../../shared/types";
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

const INSTALL_MODE_LABELS: Record<PluginInstallMode, { label: string; tone: string }> = {
  builtin: { label: "内置", tone: "md3e-badge--tone-neutral" },
  copy: { label: "本地导入", tone: "md3e-badge--tone-secondary" },
  link: { label: "开发链接", tone: "md3e-badge--tone-tertiary" },
  github: { label: "GitHub 第三方", tone: "md3e-badge--tone-secondary" },
};

defineProps<{
  pkg: PluginPackageSummary;
  dirDraft: string;
  busy: boolean;
  errorText: string;
  savedHint: boolean;
  reloadedHint: boolean;
  confirmingRemove: boolean;
  canPickDirectory: boolean;
}>();

const emit = defineEmits<{
  "update:dirDraft": [val: string];
  toggleEnabled: [];
  togglePermission: [perm: PluginPermission];
  chooseDir: [];
  saveRootDir: [];
  reload: [];
  requestRemove: [];
  confirmRemove: [];
  cancelRemove: [];
}>();

const permOpen = ref(false);

function formatPackageBadges(pkg: PluginPackageSummary): string[] {
  if (pkg.kind === "exporter") {
    const list: string[] = [];
    if (pkg.exporterSpec?.fileExtension) list.push(`文件后缀 ${pkg.exporterSpec.fileExtension}`);
    for (const opt of pkg.exporterSpec?.options ?? []) list.push(opt.label);
    return list;
  }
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

function formatStatusLabel(pkg: PluginPackageSummary): { text: string; tone: "muted" | "ok" | "error" | "warn" } {
  if (!pkg.enabled) return { text: "已停用", tone: "muted" };
  if (pkg.kind === "exporter") return { text: "已启用", tone: "ok" };
  if (!pkg.grantedPermissions.includes("read_sessions")) return { text: "读取权限已关闭", tone: "warn" };
  if (!pkg.rootDir) return { text: "待选择会话文件夹", tone: "warn" };
  return pkg.dirExists ? { text: "目录就绪", tone: "ok" } : { text: "目录不存在", tone: "error" };
}

function statusColor(tone: "muted" | "ok" | "error" | "warn"): string {
  if (tone === "ok") return "var(--m3-primary)";
  if (tone === "error") return "var(--m3-error)";
  if (tone === "warn") return "var(--m3-tertiary)";
  return "var(--m3-on-surface-variant)";
}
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
        <span class="md3e-tabular" style="font-size: 12.5px; color: var(--m3-on-surface-variant)">v{{ pkg.version }}</span>
        <span class="md3e-badge md3e-badge--shape-soft" :class="INSTALL_MODE_LABELS[pkg.installMode].tone">
          {{ INSTALL_MODE_LABELS[pkg.installMode].label }}
        </span>
      </div>

      <div style="display: flex; align-items: center; gap: 12px; flex-shrink: 0">
        <span style="font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap" :style="{ color: statusColor(formatStatusLabel(pkg).tone) }">
          {{ formatStatusLabel(pkg).text }}
        </span>
        <label class="md3e-switch">
          <input type="checkbox" class="md3e-switch-input" :checked="pkg.enabled" :disabled="busy" :aria-label="`启用 ${pkg.name} 插件`" @change="emit('toggleEnabled')" />
        </label>
      </div>
    </div>

    <div v-if="pkg.installMode === 'github'" class="md3e-alert md3e-alert--warning" style="padding: 9px 12px; font-size: 12.5px">
      <span class="md3e-alert-text">
        来自 GitHub 的第三方插件，高权限能力已默认关闭
        <template v-if="pkg.sourceSpec">（来源 {{ pkg.sourceSpec }}）</template>
      </span>
    </div>

    <p style="font-size: 13.5px; color: var(--m3-on-surface-variant); line-height: 1.55">{{ pkg.description }}</p>

    <p v-if="pkg.installMode === 'link' && pkg.localDir" style="font-size: 12.5px; color: var(--m3-on-surface-variant); word-break: break-all">
      开发目录：{{ pkg.localDir }}
    </p>

    <div class="conversation-card-meta">
      <span v-for="cap in formatPackageBadges(pkg)" :key="cap" class="md3e-badge md3e-badge--tone-neutral md3e-badge--shape-soft">{{ cap }}</span>
    </div>

    <div v-if="pkg.kind === 'source'" class="plugin-dir-row">
      <input
        :value="dirDraft"
        type="text"
        class="md3e-input"
        :placeholder="pkg.origin === 'external' ? '请输入授权该插件读取的本地会话文件夹路径' : `默认：${pkg.defaultDirHint || ''}`"
        :disabled="busy"
        @input="emit('update:dirDraft', ($event.target as HTMLInputElement).value)"
        @keydown.enter="emit('saveRootDir')"
      />
      <button v-if="canPickDirectory" type="button" class="md3e-btn md3e-btn--text md3e-btn--sm" style="color: var(--m3-on-surface)" :disabled="busy" @click="emit('chooseDir')">
        <AppIcon name="folder" :size="15" />
        选择文件夹
      </button>
      <button
        type="button"
        class="md3e-btn md3e-btn--sm"
        :class="pkg.origin === 'external' && !pkg.rootDir ? 'md3e-btn--tonal' : 'md3e-btn--text'"
        :disabled="busy"
        @click="emit('saveRootDir')"
      >
        <AppIcon v-if="savedHint" name="check" :size="15" />
        {{ savedHint ? "已保存" : "应用目录" }}
      </button>
    </div>

    <template v-if="pkg.permissions.length > 0">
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
            <span v-if="PERMISSION_META[perm].elevated" class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft" style="font-size: 11px; height: 20px; padding: 0 7px">高权限</span>
          </div>
          <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
        </button>
      </div>

      <div v-else class="mcp-details md3e-disclosure" :class="{ 'is-open': permOpen }">
        <button type="button" class="mcp-details-summary" :aria-expanded="permOpen" @click="permOpen = !permOpen">
          <span class="md3e-tabular">权限授权（已开启 {{ pkg.grantedPermissions.length }} / {{ pkg.permissions.length }} 项）</span>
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
                  <span v-if="PERMISSION_META[perm].elevated" class="md3e-badge md3e-badge--tone-tertiary md3e-badge--shape-soft" style="font-size: 11px; height: 20px; padding: 0 7px">高权限</span>
                </div>
                <span class="plugin-perm-desc">{{ PERMISSION_META[perm].desc }}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>

    <div class="plugin-card-actions">
      <span style="font-size: 12px; color: var(--m3-on-surface-variant)">
        {{ pkg.author ? `作者 ${pkg.author}` : `标识 ${pkg.id}` }}
      </span>
      <div style="display: flex; align-items: center; gap: 6px; flex-wrap: wrap">
        <button
          type="button"
          class="md3e-btn md3e-btn--sm"
          :class="pkg.installMode === 'link' ? 'md3e-btn--tonal' : 'md3e-btn--text'"
          :disabled="busy"
          @click="emit('reload')"
        >
          <AppIcon :name="reloadedHint ? 'check' : 'refresh'" :size="15" />
          <span>{{ reloadedHint ? "已热重载" : "热重载" }}</span>
        </button>

        <template v-if="pkg.origin === 'external'">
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
        </template>
      </div>
    </div>

    <div v-if="errorText" class="md3e-alert md3e-alert--error">{{ errorText }}</div>
  </div>
</template>
