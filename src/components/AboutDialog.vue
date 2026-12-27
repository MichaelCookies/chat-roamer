<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  getPrivacyPolicySections,
  getVisibleOpenSourceNotices,
  PRIVACY_POLICY_UPDATED_DATE,
  type OpenSourceNoticesManifest,
} from "../../shared/compliance";
import {
  formatProductCopyright,
  isUpdaterFeatureBuilt,
  PRODUCT,
  resolveProductLogoUrl,
} from "../../shared/product";
import thirdPartyNoticesJson from "../../shared/third-party-notices.json";
import { launchExternalUri } from "../lib/external-open";
import { useSourcesStore } from "../stores/sources";
import type { DesktopDataStorageInfo } from "../types/desktop";
import {
  UiBadge,
  UiButton,
  UiCard,
  UiCodeBlock,
  UiDialog,
  UiDisclosure,
  UiIcon,
  UiSettingGroup,
  UiSettingRow,
} from "./ui";

type AboutView = "main" | "privacy" | "licenses";

const props = defineProps<{
  open: boolean;
  showUpdateEntry?: boolean;
  updateEntryLabel?: string;
}>();

const emit = defineEmits<{
  close: [];
  replayOnboarding: [];
  replayFeatureGuide: [];
  openUpdate: [];
}>();

const sources = useSourcesStore();
const storageInfo = ref<DesktopDataStorageInfo | null>(null);
const activeView = ref<AboutView>("main");
const projectLicenseOpen = ref(false);
const expandedNoticeId = ref<string | null>(null);

const noticesManifest = thirdPartyNoticesJson as OpenSourceNoticesManifest;
const updaterBuilt = isUpdaterFeatureBuilt(PRODUCT);

const privacySections = computed(() =>
  getPrivacyPolicySections(PRODUCT, { hasUpdater: updaterBuilt }),
);

const visibleNotices = computed(() =>
  getVisibleOpenSourceNotices(noticesManifest.items, { hasUpdater: updaterBuilt }),
);

const canOpenStorage = computed(() =>
  Boolean(typeof window !== "undefined" && window.archiveDesktop?.openDataDirectory),
);

const repoDisplayLabel = computed(() =>
  PRODUCT.repositoryUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, ""),
);

const installedSourcesLabel = computed(() => {
  const names = sources.state.plugins.map((item) => item.name);
  return names.length > 0 ? names.join("、") : "按需通过插件中心扩展";
});

const dialogTitle = computed(() => {
  if (activeView.value === "privacy") return "隐私政策";
  if (activeView.value === "licenses") return "开源许可";
  return `关于${PRODUCT.productName}`;
});

watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      activeView.value = "main";
      projectLicenseOpen.value = false;
      expandedNoticeId.value = null;
    }
    if (!isOpen || !window.archiveDesktop?.getDataStorage) return;
    try {
      storageInfo.value = await window.archiveDesktop.getDataStorage();
    } catch {
      storageInfo.value = null;
    }
  },
  { immediate: true },
);

async function openDataDir() {
  await window.archiveDesktop?.openDataDirectory?.();
}

async function openRepository() {
  if (!PRODUCT.repositoryUrl) return;
  await launchExternalUri(PRODUCT.repositoryUrl);
}

async function openExternalUrl(url: string) {
  if (!url) return;
  await launchExternalUri(url);
}

function toggleNotice(id: string) {
  expandedNoticeId.value = expandedNoticeId.value === id ? null : id;
}
</script>

<template>
  <UiDialog
    :open="open"
    :title="dialogTitle"
    dialog-class="about-dialog"
    @close="emit('close')"
  >
    <template #title>
      <nav
        v-if="activeView !== 'main'"
        class="update-breadcrumb"
        aria-label="关于页面导航"
      >
        <UiButton
          variant="ghost"
          size="sm"
          class="update-breadcrumb-back"
          @click="activeView = 'main'"
        >
          <span>关于</span>
        </UiButton>
        <UiIcon name="chevron-right" :size="15" class="update-breadcrumb-sep" />
        <h2 class="update-dialog-heading">
          {{ activeView === "privacy" ? "隐私政策" : "开源许可" }}
        </h2>
      </nav>
      <h2 v-else class="update-dialog-heading">关于{{ PRODUCT.productName }}</h2>
    </template>

    <div v-if="activeView === 'main'" class="about-dialog-stack">
      <div class="about-brand-head">
        <div class="about-brand-lead">
          <img
            :src="resolveProductLogoUrl(PRODUCT)"
            alt=""
            width="52"
            height="52"
            class="brand-logo-img brand-logo-img--52"
            aria-hidden="true"
          />
          <div class="about-brand-copy">
            <div class="about-brand-title-row">
              <strong class="about-brand-name">{{ PRODUCT.productName }}</strong>
              <span class="about-brand-version md3e-tabular">
                v{{ PRODUCT.displayVersion || PRODUCT.version }}
              </span>
            </div>
            <span class="about-brand-desc">
              {{ PRODUCT.englishName }} — {{ PRODUCT.description }}
            </span>
          </div>
        </div>

        <UiButton
          v-if="showUpdateEntry"
          variant="outlined"
          size="sm"
          class="about-update-btn"
          @click="emit('openUpdate')"
        >
          <UiIcon name="update" :size="15" />
          <span>{{ updateEntryLabel || "检查更新" }}</span>
        </UiButton>
      </div>

      <UiCard
        elevation="low"
        shape="lg"
        class="about-info-card"
      >
        <div class="about-info-row">
          <span class="about-info-label">已装对话来源</span>
          <span class="about-info-value">{{ installedSourcesLabel }}</span>
        </div>

        <template v-if="PRODUCT.repositoryUrl">
          <div class="about-info-divider" />
          <div class="about-info-row">
            <span class="about-info-label">开源仓库</span>
            <UiButton
              variant="ghost"
              size="sm"
              tone="primary"
              class="about-inline-trigger"
              :title="PRODUCT.repositoryUrl"
              @click="openRepository"
            >
              <UiIcon name="github" :size="15" />
              <span class="about-inline-trigger-text">{{ repoDisplayLabel }}</span>
              <UiIcon name="external-link" :size="13" />
            </UiButton>
          </div>
        </template>

        <template v-if="storageInfo">
          <div class="about-info-divider" />
          <div class="about-info-row">
            <span class="about-info-label">本地数据目录</span>
            <div class="about-storage-value">
              <span
                :title="storageInfo.currentDir"
                class="about-storage-path"
              >
                {{ storageInfo.currentDir }}
              </span>
              <UiButton
                v-if="canOpenStorage"
                variant="ghost"
                size="sm"
                class="about-inline-trigger"
                @click="openDataDir"
              >
                打开
              </UiButton>
            </div>
          </div>
        </template>
      </UiCard>

      <UiSettingGroup>
        <UiSettingRow title="功能引导" class="about-guide-row">
          <template #control>
            <div class="about-guide-actions">
              <UiButton
                variant="ghost"
                size="sm"
                tone="primary"
                class="about-guide-btn"
                @click="emit('replayOnboarding')"
              >
                重新开始
              </UiButton>
              <span class="reader-meta-divider" aria-hidden="true" />
              <UiButton
                variant="ghost"
                size="sm"
                tone="primary"
                class="about-guide-btn"
                @click="emit('replayFeatureGuide')"
              >
                本版新功能
              </UiButton>
            </div>
          </template>
        </UiSettingRow>

        <UiSettingRow
          clickable
          title="隐私政策"
          description="查看本地数据处理、外部通信与第三方助手边界"
          @click="activeView = 'privacy'"
        >
          <template #control>
            <span class="update-history-link">查看</span>
            <UiIcon name="chevron-right" :size="15" class="update-option-chevron" />
          </template>
        </UiSettingRow>

        <UiSettingRow
          clickable
          title="开源许可"
          description="查看本项目协议与第三方开源组件完整声明"
          @click="activeView = 'licenses'"
        >
          <template #control>
            <span class="update-history-link">查看</span>
            <UiIcon name="chevron-right" :size="15" class="update-option-chevron" />
          </template>
        </UiSettingRow>
      </UiSettingGroup>

      <div class="about-footer-line md3e-tabular">
        <span>{{ formatProductCopyright() }}</span>
      </div>
    </div>

    <div v-else-if="activeView === 'privacy'" class="about-subview-stack">
      <div class="about-privacy-meta md3e-tabular">
        <span>更新日期：{{ PRIVACY_POLICY_UPDATED_DATE }}</span>
      </div>
      <UiCard
        v-for="(sec, idx) in privacySections"
        :key="sec.id"
        elevation="low"
        shape="md"
        class="about-compliance-card"
      >
        <strong class="about-compliance-title md3e-tabular">
          {{ idx + 1 }}. {{ sec.title }}
        </strong>
        <ul class="about-compliance-list">
          <li v-for="(point, pIdx) in sec.points" :key="pIdx">{{ point }}</li>
        </ul>
      </UiCard>
    </div>

    <div v-else class="about-subview-stack">
      <UiCard elevation="low" shape="md" class="about-compliance-card">
        <div class="about-license-project-head">
          <div class="about-license-project-copy">
            <strong class="about-compliance-title">
              {{ PRODUCT.productName }}（{{ PRODUCT.englishName }}）
            </strong>
            <span class="about-license-meta md3e-tabular">
              {{ formatProductCopyright() }}
            </span>
          </div>
          <UiBadge tone="primary" shape="soft">
            {{ noticesManifest.projectLicense.spdx }}
          </UiBadge>
        </div>

        <UiDisclosure
          :open="projectLicenseOpen"
          variant="compact"
          @toggle="projectLicenseOpen = $event"
        >
          <template #summary>
            <span class="about-license-toggle-label">查看本项目完整许可原文</span>
          </template>
          <UiCodeBlock
            variant="compact"
            class="mcp-code-wrap"
            pre-class="about-license-pre"
            :code="noticesManifest.projectLicense.text"
          />
        </UiDisclosure>
      </UiCard>

      <div class="about-license-section-head md3e-tabular">
        <span>第三方开源组件（共 {{ visibleNotices.length }} 项）</span>
      </div>

      <div class="about-license-list">
        <UiDisclosure
          v-for="item in visibleNotices"
          :key="item.id"
          :open="expandedNoticeId === item.id"
          variant="compact"
          class="about-license-disclosure"
          @toggle="toggleNotice(item.id)"
        >
          <template #summary>
            <div class="about-license-summary">
              <div class="about-license-summary-main">
                <span class="about-license-name">{{ item.name }}</span>
                <span class="about-license-ver md3e-tabular">{{ item.version }}</span>
              </div>
              <UiBadge tone="neutral" shape="soft">
                {{ item.license }}
              </UiBadge>
            </div>
          </template>

          <div class="about-license-detail">
            <div class="about-license-detail-bar">
              <span v-if="item.author" class="about-license-meta">{{ item.author }}</span>
              <UiButton
                v-if="item.homepage"
                variant="ghost"
                size="sm"
                tone="primary"
                class="about-inline-trigger"
                @click="openExternalUrl(item.homepage)"
              >
                <span>项目主页</span>
                <UiIcon name="external-link" :size="13" />
              </UiButton>
            </div>
            <UiCodeBlock
              variant="compact"
              class="mcp-code-wrap"
              pre-class="about-license-pre"
              :code="item.licenseText"
            />
          </div>
        </UiDisclosure>
      </div>
    </div>
  </UiDialog>
</template>
