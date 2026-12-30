<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { PRODUCT } from "../../shared/product";
import { listBuiltinReleaseHistory } from "../../shared/release-notes";
import {
  formatBytesCompact,
  formatCheckedAtLabel,
  isPrereleaseVersion,
  type AppUpdateState,
} from "../../shared/updater";
import {
  UiAlert,
  UiBadge,
  UiButton,
  UiCard,
  UiDialog,
  UiIcon,
  UiProgress,
  UiSettingGroup,
  UiSettingRow,
  UiSpinner,
  UiSwitch,
} from "./ui";

const props = withDefaults(
  defineProps<{
    open: boolean;
    state: AppUpdateState;
    busy?: boolean;
  }>(),
  {
    busy: false,
  },
);

const emit = defineEmits<{
  close: [];
  check: [];
  download: [];
  install: [];
  togglePrerelease: [enabled: boolean];
}>();

const inHistory = ref(false);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      inHistory.value = false;
    }
  },
);

const historyEntries = computed(() =>
  listBuiltinReleaseHistory(PRODUCT.productName),
);

const lastCheckedText = computed(() =>
  formatCheckedAtLabel(props.state.lastCheckedAt),
);

const transferLabel = computed(() => {
  if (props.state.totalBytes > 0) {
    return `${formatBytesCompact(props.state.transferredBytes)} / ${formatBytesCompact(props.state.totalBytes)}`;
  }
  return props.state.transferredBytes > 0
    ? `已下载 ${formatBytesCompact(props.state.transferredBytes)}`
    : "正在连接更新源…";
});

const speedLabel = computed(() =>
  props.state.bytesPerSecond > 0
    ? `${formatBytesCompact(props.state.bytesPerSecond)}/s`
    : "",
);

const isChecking = computed(() => props.state.status === "checking");
const isError = computed(() => props.state.status === "error");
const hasTargetVersion = computed(
  () =>
    (props.state.status === "available" ||
      props.state.status === "downloading" ||
      props.state.status === "downloaded") &&
    Boolean(props.state.availableVersion),
);

const availableIsPrerelease = computed(() =>
  Boolean(
    props.state.availableVersion &&
      isPrereleaseVersion(props.state.availableVersion),
  ),
);

const statusTitle = computed(() => {
  if (hasTargetVersion.value && props.state.availableVersion) {
    return `v${props.state.currentVersion} → v${props.state.availableVersion}`;
  }
  return `${PRODUCT.productName} v${props.state.currentVersion}`;
});

const statusSubtitle = computed(() => {
  switch (props.state.status) {
    case "checking":
      return "正在检查新版本…";
    case "available":
      return "可增量下载差异更新包";
    case "downloading":
      return "正在拉取差异包，可后台继续使用";
    case "downloaded":
      return "已完成校验，重启后自动安装并恢复应用";
    case "error":
      return props.state.errorMessage || "检查或获取更新时遇到异常，请稍后再试。";
    default:
      return lastCheckedText.value
        ? `${lastCheckedText.value} 已检查`
        : "点击右侧检查新版本";
  }
});

const showSummaryCard = computed(
  () =>
    (props.state.status === "available" || props.state.status === "downloaded") &&
    Boolean(props.state.availableVersion),
);

const summaryLines = computed(() => {
  const raw = props.state.releaseSummary?.trim();
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 6);
});

const primaryAction = computed(() => {
  switch (props.state.status) {
    case "checking":
      return {
        label: "检查中…",
        variant: "filled" as const,
        disabled: true,
        action: "check" as const,
      };
    case "available":
      return {
        label: "下载更新",
        variant: "filled" as const,
        disabled: props.busy || !props.state.supported,
        action: "download" as const,
      };
    case "downloading":
      return {
        label: "后台继续",
        variant: "outlined" as const,
        disabled: false,
        action: "close" as const,
      };
    case "downloaded":
      return {
        label: "立即重启",
        variant: "filled" as const,
        disabled: props.busy || !props.state.supported,
        action: "install" as const,
      };
    case "error":
      return {
        label: "重试",
        variant: "filled" as const,
        disabled: props.busy || !props.state.supported,
        action: "check" as const,
      };
    default:
      return {
        label: "检查更新",
        variant: "filled" as const,
        disabled: props.busy || !props.state.supported,
        action: "check" as const,
      };
  }
});

const prereleaseSwitchDisabled = computed(
  () =>
    props.busy ||
    !props.state.supported ||
    props.state.status === "checking" ||
    props.state.status === "downloading",
);

function handlePrimaryClick() {
  const act = primaryAction.value.action;
  if (act === "close") {
    emit("close");
  } else if (act === "download") {
    emit("download");
  } else if (act === "install") {
    emit("install");
  } else {
    emit("check");
  }
}

function handleTogglePrerelease(checked: boolean) {
  emit("togglePrerelease", checked);
}
</script>

<template>
  <UiDialog
    :open="open"
    :title="inHistory ? '版本更新历史' : '检查更新'"
    dialog-class="update-dialog"
    @close="emit('close')"
  >
    <template #title>
      <nav
        v-if="inHistory"
        class="update-breadcrumb"
        aria-label="更新页面导航"
      >
        <UiButton
          variant="ghost"
          size="sm"
          class="update-breadcrumb-back"
          @click="inHistory = false"
        >
          <span>检查更新</span>
        </UiButton>
        <UiIcon name="chevron-right" :size="15" class="update-breadcrumb-sep" />
        <h2 class="update-dialog-heading">版本更新历史</h2>
      </nav>
      <h2 v-else class="update-dialog-heading">检查更新</h2>
    </template>

    <div v-if="!inHistory" class="update-dialog-stack">
      <UiCard
        elevation="low"
        shape="md"
        class="update-status-card"
        aria-live="polite"
      >
        <div class="update-status-main">
          <img
            src="/logo.png"
            alt=""
            width="42"
            height="42"
            class="brand-logo-img update-brand-mark"
            aria-hidden="true"
          />

          <div class="update-status-copy">
            <div class="update-status-title-row">
              <strong class="update-status-title ui-tabular">
                {{ statusTitle }}
              </strong>
              <UiBadge
                v-if="state.status === 'not-available' || state.status === 'idle'"
                tone="neutral"
                shape="soft"
                class="update-badge-success"
              >
                已是最新
              </UiBadge>
              <UiBadge
                v-else-if="state.status === 'downloaded'"
                tone="neutral"
                shape="soft"
                class="update-badge-success"
              >
                已就绪
              </UiBadge>
              <UiBadge
                v-else-if="availableIsPrerelease && hasTargetVersion"
                tone="primary"
                shape="soft"
              >
                预览版
              </UiBadge>
              <UiBadge
                v-else-if="isError"
                tone="error"
                shape="soft"
              >
                检查失败
              </UiBadge>
            </div>
            <p class="update-status-meta ui-tabular" :class="{ 'is-error': isError }">
              <UiSpinner v-if="isChecking" inline />
              <span>{{ statusSubtitle }}</span>
            </p>
          </div>

          <div class="update-status-action">
            <UiButton
              :variant="primaryAction.variant"
              size="sm"
              :disabled="primaryAction.disabled"
              @click="handlePrimaryClick"
            >
              {{ primaryAction.label }}
            </UiButton>
          </div>
        </div>

        <div
          v-if="state.status === 'downloading'"
          class="update-progress-embed"
        >
          <UiProgress :value="state.progressPercent" label="更新下载进度" />
          <div class="update-progress-meta ui-tabular">
            <span>{{ transferLabel }}</span>
            <span class="update-progress-right">
              <span v-if="speedLabel">{{ speedLabel }}</span>
              <strong v-if="state.progressPercent != null" class="update-progress-percent">{{ state.progressPercent }}%</strong>
            </span>
          </div>
        </div>
      </UiCard>

      <UiAlert v-if="!state.supported" tone="info">
        当前处于开发或网页预览环境，安装桌面安装包后可直接使用在线检查与增量更新。
      </UiAlert>

      <UiCard
        v-if="showSummaryCard"
        elevation="low"
        shape="md"
        class="update-summary-card"
      >
        <div class="update-summary-head">
          <strong class="update-summary-title ui-tabular">
            v{{ state.availableVersion }} 更新内容
          </strong>
        </div>
        <ul v-if="summaryLines.length > 0" class="update-summary-list">
          <li v-for="(line, idx) in summaryLines" :key="idx">{{ line }}</li>
        </ul>
        <p v-else class="update-summary-empty">
          包含功能改进与稳定性修复，下载时将仅拉取变更差异块。
        </p>
      </UiCard>

      <UiSettingGroup>
        <UiSettingRow
          v-if="state.allowPrereleaseChannel"
          title="接收预览版更新"
          description="提前体验即将发布的新功能与修复，切换后立即检查"
        >
          <template #control>
            <UiSwitch
              :model-value="state.receivePrerelease"
              :disabled="prereleaseSwitchDisabled"
              aria-label="接收预览版更新"
              @change="handleTogglePrerelease"
            />
          </template>
        </UiSettingRow>

        <UiSettingRow
          clickable
          title="版本更新历史"
          description="查看各版本功能演进与重要修复记录"
          @click="inHistory = true"
        >
          <template #control>
            <span class="update-history-link">查看</span>
            <UiIcon name="chevron-right" :size="15" class="update-option-chevron" />
          </template>
        </UiSettingRow>
      </UiSettingGroup>
    </div>

    <div v-else class="update-history-list">
      <UiCard
        v-for="entry in historyEntries"
        :key="entry.version"
        elevation="low"
        shape="md"
        class="update-history-card"
      >
        <div class="update-history-head">
          <div class="update-history-ver-row">
            <strong class="update-history-ver ui-tabular">v{{ entry.version }}</strong>
            <UiBadge
              v-if="entry.version === state.currentVersion"
              tone="primary"
              shape="soft"
            >
              当前版本
            </UiBadge>
          </div>
          <span v-if="entry.subtitle" class="update-history-sub">
            {{ entry.subtitle }}
          </span>
        </div>

        <ul class="update-history-items">
          <li v-for="item in entry.items" :key="item.id" class="update-history-item">
            <span class="update-history-item-title">{{ item.title }}</span>
            <p v-if="item.summary" class="update-history-item-summary">
              {{ item.summary }}
            </p>
          </li>
        </ul>
      </UiCard>

      <UiAlert v-if="historyEntries.length === 0" tone="info">
        暂无内置版本更新记录。
      </UiAlert>
    </div>
  </UiDialog>
</template>
