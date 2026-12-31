<template>
  <section
    ref="panelRef"
    class="update-island-content"
    :class="{ 'is-island': desktop }"
    tabindex="-1"
    :aria-busy="status === 'loading' || status === 'downloading'"
  >
    <div class="update-stage-wrap">
      <Transition name="update-stage" type="transition">
      <!-- 检查中：等高静态舞台卡 + 底部 MD3 不确定线性进度条，切到结果时高度平稳不跳动 -->
      <div v-if="status === 'loading'" key="loading" class="update-stack" role="status">
        <div class="update-stage-card is-loading">
          <div class="update-latest-top">
            <span class="update-stage-emblem is-primary" aria-hidden="true">
              <MdIcon name="cloud" :size="20" />
            </span>
            <div class="update-stage-copy">
              <b class="update-stage-title">{{ t('正在检查更新') }}</b>
              <p class="update-stage-sub">{{ t('正在连接 GitHub Releases') }}</p>
            </div>
          </div>
          <div class="update-linear-progress" aria-hidden="true">
            <span class="update-linear-bar is-primary-seg"></span>
            <span class="update-linear-bar is-secondary-seg"></span>
          </div>
        </div>
      </div>

      <!-- 已是最新：大号等宽版本号 + 语义胶囊 + GitHub 外链 -->
      <div v-else-if="status === 'latest'" key="latest" class="update-stack">
        <article class="update-stage-card is-latest">
          <div class="update-latest-top">
            <span class="update-stage-emblem is-primary" aria-hidden="true">
              <MdIcon name="check" :size="20" />
            </span>
            <div class="update-stage-copy">
              <div class="update-version-row">
                <strong class="update-version-code">v{{ normalizedCurrentVersion }}</strong>
                <span class="update-status-pill is-primary">{{ t('已是最新版本') }}</span>
              </div>
              <p class="update-stage-meta">
                {{ latestMeta }}
              </p>
            </div>
            <button
              type="button"
              class="update-external-btn"
              :aria-label="t('在 GitHub 查看此版本')"
              @click="openReleasePage(release?.htmlUrl || RELEASES_PAGE_URL)"
            >
              <MdIcon name="open_in_new" :size="17" />
            </button>
          </div>
        </article>
      </div>

      <!-- 发现新版本：版本跃迁舞台卡 + 分类亮点卡 + 紧凑安装包信息条 -->
      <div v-else-if="status === 'available' && release" key="available" class="update-stack">
        <article class="update-stage-card is-available">
          <div class="update-available-head">
            <span class="update-status-pill is-primary">{{ t('有新版本') }}</span>
            <button
              v-if="release.htmlUrl"
              type="button"
              class="update-external-btn"
              :aria-label="t('在 GitHub 查看此版本')"
              @click="openDetails"
            >
              <MdIcon name="open_in_new" :size="17" />
            </button>
          </div>

          <div class="update-version-leap" :aria-label="t('发现新版本 {0}', { 0: release.version })">
            <span class="update-version-from">v{{ normalizedCurrentVersion }}</span>
            <MdIcon name="chevron_right" :size="16" class="update-version-arrow" />
            <strong class="update-version-to">{{ release.tag || `v${release.version}` }}</strong>
          </div>

          <p v-if="availableMeta" class="update-stage-meta">{{ availableMeta }}</p>
        </article>

        <section class="update-card update-notes-card">
          <header class="update-card-header">
            <h3>{{ t('本次更新') }}</h3>
            <span v-if="release.notes.itemCount > 0" class="update-card-count">{{ release.notes.itemCount }}</span>
          </header>

          <ul v-if="highlightItems.length" class="update-highlight-list">
            <li v-for="(entry, index) in highlightItems" :key="`${entry.group}-${index}`" class="update-highlight-item">
              <span
                class="update-highlight-icon"
                :class="`is-${entry.tone}`"
                aria-hidden="true"
              >
                <MdIcon :name="entry.icon" :size="13" />
              </span>
              <span class="update-highlight-text">{{ entry.text }}</span>
            </li>
          </ul>
          <p v-else class="update-empty-hint">{{ t('该版本没有提供可展示的更新摘要。') }}</p>

          <p v-if="remainingNotesCount > 0" class="update-notes-more">
            {{ t('其余 {0} 项可在完整说明中查看', { 0: remainingNotesCount }) }}
          </p>
        </section>

        <div class="update-card update-package-card">
          <div class="update-package-row">
            <span class="update-package-icon" aria-hidden="true">
              <MdIcon :name="packagePlatformIcon" :size="18" />
            </span>
            <span class="update-package-copy">
              <b>{{ t(String(packageInfo.label || '')) }}</b>
              <small>{{ t(String(packageInfo.note || '')) }}</small>
            </span>
            <span v-if="packageSizeLabel" class="update-size-chip">{{ packageSizeLabel }}</span>
          </div>

          <button v-if="!desktop" type="button" class="update-action-row" @click="openDetails">
            <span>{{ t('查看完整更新说明') }}</span>
            <MdIcon name="chevron_right" :size="18" />
          </button>
        </div>
      </div>

      <!-- 正在下载：大号等宽百分比 + Expressive 加粗圆角进度轨 -->
      <div v-else-if="status === 'downloading'" key="downloading" class="update-stack">
        <article class="update-stage-card is-downloading">
          <div class="update-download-top">
            <div class="update-download-label-group">
              <span class="update-status-pill is-primary">{{ t('正在下载更新') }}</span>
              <span class="update-download-ver">v{{ release?.version || normalizedCurrentVersion }}</span>
            </div>
            <strong class="update-percent-hero">{{ downloadPercentLabel }}</strong>
          </div>

          <div
            class="update-track"
            role="progressbar"
            :aria-label="t('更新下载进度')"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="Math.round(downloadPercent * 10) / 10"
          >
            <i class="update-track-fill" :style="{ transform: `scaleX(${downloadPercent / 100})` }"></i>
          </div>

          <div class="update-download-foot">
            <span class="update-download-file">{{ download.fileName || t('正在下载 v{0}', { 0: release?.version || normalizedCurrentVersion }) }}</span>
            <span class="update-download-size">{{ downloadSizeLabel }}</span>
          </div>
        </article>
      </div>

      <!-- 下载完成：就绪状态舞台卡 + 紧凑等宽文件路径条 -->
      <div v-else-if="status === 'downloaded'" key="downloaded" class="update-stack">
        <article class="update-stage-card is-downloaded">
          <div class="update-latest-top">
            <span class="update-stage-emblem is-primary" aria-hidden="true">
              <MdIcon name="check_circle" :size="20" />
            </span>
            <div class="update-stage-copy">
              <b class="update-stage-title">{{ t('v{0} 已准备就绪', { 0: download.version }) }}</b>
              <p class="update-stage-sub">{{ installWarning }}</p>
            </div>
          </div>
        </article>

        <article v-if="seamless && downloadError" class="update-stage-card is-error" role="alert">
          <div class="update-latest-top">
            <span class="update-stage-emblem is-danger" aria-hidden="true">
              <MdIcon name="error" :size="20" />
            </span>
            <div class="update-stage-copy">
              <b class="update-stage-title">{{ t('重启更新失败') }}</b>
              <p class="update-stage-sub">{{ t(downloadErrorMessage) }}</p>
            </div>
          </div>
        </article>

        <div v-if="seamless && downloadError" class="update-card update-package-card">
          <button type="button" class="update-action-row is-standalone" @click="openReleasePage(release?.htmlUrl || RELEASES_PAGE_URL)">
            <span>{{ t('前往 GitHub 手动下载') }}</span>
            <MdIcon name="open_in_new" :size="16" />
          </button>
        </div>

        <section v-if="seamless && highlightItems.length" class="update-card update-notes-card">
          <header class="update-card-header">
            <h3>{{ t('本次更新') }}</h3>
            <span v-if="release && release.notes.itemCount > 0" class="update-card-count">{{ release.notes.itemCount }}</span>
          </header>

          <ul class="update-highlight-list">
            <li v-for="(entry, index) in highlightItems" :key="`ready-${entry.group}-${index}`" class="update-highlight-item">
              <span
                class="update-highlight-icon"
                :class="`is-${entry.tone}`"
                aria-hidden="true"
              >
                <MdIcon :name="entry.icon" :size="13" />
              </span>
              <span class="update-highlight-text">{{ entry.text }}</span>
            </li>
          </ul>

          <p v-if="remainingNotesCount > 0" class="update-notes-more">
            {{ t('其余 {0} 项可在完整说明中查看', { 0: remainingNotesCount }) }}
          </p>
        </section>

        <div v-if="!seamless && download.path" class="update-card update-path-card">
          <div class="update-path-head">
            <MdIcon name="folder_open" :size="15" />
            <span>{{ t('文件位置') }}</span>
          </div>
          <code class="update-path-code">{{ download.path }}</code>
        </div>
      </div>

      <!-- 检查或下载出错：柔和语义错误舞台卡 + GitHub 入口 -->
      <div v-else-if="status === 'error' || status === 'download-error'" key="error" class="update-stack">
        <article class="update-stage-card is-error" role="alert">
          <div class="update-latest-top">
            <span class="update-stage-emblem is-danger" aria-hidden="true">
              <MdIcon name="error" :size="20" />
            </span>
            <div class="update-stage-copy">
              <b class="update-stage-title">{{ status === 'download-error' ? t('下载没有完成') : t('暂时无法检查更新') }}</b>
              <p class="update-stage-sub">{{ t(errorMessage) }}</p>
            </div>
          </div>
        </article>

        <div v-if="status === 'error'" class="update-card update-package-card">
          <button type="button" class="update-action-row is-standalone" @click="openReleasePage(RELEASES_PAGE_URL)">
            <span>{{ t('在 GitHub 查看全部发布') }}</span>
            <MdIcon name="open_in_new" :size="16" />
          </button>
        </div>

        <div v-else-if="status === 'download-error'" class="update-card update-package-card">
          <button type="button" class="update-action-row is-standalone" @click="openReleasePage(release?.htmlUrl || RELEASES_PAGE_URL)">
            <span>{{ t('前往 GitHub 手动下载') }}</span>
            <MdIcon name="open_in_new" :size="16" />
          </button>
        </div>
      </div>
      </Transition>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue';
import type { PropType } from 'vue';
import { openGitHubUrl } from '../services/external.ts';
import { toast } from '../services/toast.ts';
import { formatBytes } from '../services/platform.ts';
import { getUpdateErrorMessage, RELEASES_PAGE_URL, type NormalizedRelease } from '../services/updates.ts';
import { getDownloadErrorMessage } from '../services/updateDownload.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

type GroupTone = 'primary' | 'tertiary' | 'secondary' | 'neutral';

const GROUP_META: Record<string, { icon: string; tone: GroupTone }> = {
  新增: { icon: 'add', tone: 'primary' },
  修复: { icon: 'bug_report', tone: 'tertiary' },
  改进: { icon: 'tune', tone: 'secondary' },
  重构: { icon: 'code', tone: 'secondary' },
  文档: { icon: 'article', tone: 'neutral' },
  构建: { icon: 'settings', tone: 'neutral' },
  其他: { icon: 'info', tone: 'neutral' },
  更新: { icon: 'info', tone: 'neutral' }
};

const MAX_HIGHLIGHTS = 4;

const props = defineProps({
  desktop: { type: Boolean, default: false },
  seamless: { type: Boolean, default: false },
  installing: { type: Boolean, default: false },
  status: { type: String, default: 'idle' },
  release: { type: Object as PropType<NormalizedRelease | null>, default: null },
  currentVersion: { type: String, required: true },
  packageInfo: { type: Object as PropType<Record<string, unknown>>, required: true },
  error: { type: Object as PropType<Record<string, unknown> | null>, default: null },
  download: {
    type: Object,
    default: () => ({
      progress: 0,
      downloadedBytes: 0,
      totalBytes: 0,
      fileName: '',
      path: '',
      size: 0,
      version: '',
      packageLabel: '',
      platform: ''
    })
  },
  downloadError: { type: Object as PropType<Record<string, unknown> | null>, default: null }
});

const emit = defineEmits(['close', 'retry', 'changelog', 'download', 'cancel-download', 'install']);

const panelRef = shallowRef<HTMLElement | null>(null);
watch(
  () => props.downloadError,
  err => {
    if (err && (props.status === 'available' || props.status === 'downloaded')) {
      toast.error(t(downloadErrorMessage.value), { id: 'update-download-error' });
    }
  }
);

const normalizedCurrentVersion = computed(() => String(props.currentVersion || '').replace(/^v/i, ''));

const latestMeta = computed(() => {
  const parts: string[] = [t('当前版本')];
  if (props.release?.dateLabel) parts.push(props.release.dateLabel);
  return parts.join(' · ');
});

const availableMeta = computed(() => {
  const release = props.release;
  if (!release) return '';
  const parts: string[] = [];
  if (release.dateLabel) parts.push(release.dateLabel);
  if (release.notes.itemCount > 0) parts.push(t('{0} 项更新', { 0: release.notes.itemCount }));
  return parts.join(' · ');
});

const highlightItems = computed(() => {
  const release = props.release;
  if (!release) return [];
  const items: Array<{ group: string; icon: string; tone: GroupTone; text: string }> = [];
  for (const group of release.notes.groups) {
    const meta = GROUP_META[group.title] || { icon: 'info', tone: 'neutral' as const };
    for (const text of group.items) {
      items.push({ group: group.title, icon: meta.icon, tone: meta.tone, text });
      if (items.length >= MAX_HIGHLIGHTS) return items;
    }
  }
  if (items.length === 0 && release.notes.intro) {
    items.push({ group: '更新', icon: 'info', tone: 'neutral', text: release.notes.intro });
  }
  return items;
});

const remainingNotesCount = computed(() => {
  const total = props.release?.notes.itemCount ?? 0;
  return total > highlightItems.value.length ? total - highlightItems.value.length : 0;
});

const packagePlatformIcon = computed(() => {
  const platform = String(props.packageInfo?.platform || '');
  if (platform === 'macos' || platform === 'windows' || platform === 'linux') return 'desktop_windows';
  return 'download';
});

const packageSizeLabel = computed(() => {
  const asset = props.packageInfo?.asset as { size?: unknown } | null | undefined;
  const size = Number(asset?.size) || 0;
  return size > 0 ? formatBytes(size) : '';
});

const downloadErrorMessage = computed(() => getDownloadErrorMessage(props.downloadError));
const errorMessage = computed(() => (
  props.status === 'download-error'
    ? downloadErrorMessage.value
    : getUpdateErrorMessage(props.error)
));
const downloadPercent = computed(() => {
  const progress = Number(props.download && props.download.progress);
  return Math.min(100, Math.max(0, Number.isFinite(progress) ? progress * 100 : 0));
});
const downloadPercentLabel = computed(() => (
  downloadPercent.value >= 100 ? '100%' : `${downloadPercent.value.toFixed(1)}%`
));
const downloadSizeLabel = computed(() => {
  const total = Number(props.download.totalBytes) || Number(props.download.size) || 0;
  if (!total) return t(String(props.packageInfo.note || ''));
  const done = Number(props.download.downloadedBytes) || 0;
  return `${formatBytes(done)} / ${formatBytes(total)}`;
});
const installWarning = computed(() => {
  const platform = props.download.platform || props.packageInfo.platform;
  if (props.seamless) {
    if (platform === 'windows') return t('重启后将自动安装并重新打开 HOMURA');
    return t('重启后将自动完成更新，无需重新下载安装包');
  }
  if (platform === 'android' || platform === 'windows') return t('安装过程中应用将会退出');
  if (platform === 'macos') return t('打开 DMG 后，将 HOMURA 拖入“应用程序”');
  if (platform === 'linux') return t('将交由系统软件中心处理安装包');
  return t('将使用系统默认程序打开安装包');
});
const primaryAction = computed(() => {
  if (props.status === 'loading') {
    return {
      label: t('检查中'),
      icon: 'update',
      variant: 'primary',
      disabled: true
    };
  }
  if (props.status === 'downloading') {
    return {
      label: t('取消下载'),
      icon: 'close',
      variant: 'tonal',
      disabled: false
    };
  }
  if (props.status === 'downloaded') {
    if (props.seamless) {
      return {
        label: props.installing ? t('正在重启更新') : t('立即重启更新'),
        icon: 'update',
        variant: 'primary',
        disabled: props.installing
      };
    }
    return {
      label: t('立即安装'),
      icon: 'check',
      variant: 'primary',
      disabled: false
    };
  }
  if (props.status === 'available') {
    return {
      label: t('下载更新'),
      icon: 'download',
      variant: 'primary',
      disabled: false
    };
  }
  if (props.status === 'latest') {
    return {
      label: t('查看更新日志'),
      icon: 'article',
      variant: 'primary',
      disabled: false
    };
  }
  if (props.status === 'download-error') {
    return {
      label: t('重新下载'),
      icon: 'update',
      variant: 'primary',
      disabled: false
    };
  }
  if (props.status === 'error') {
    return {
      label: t('再试一次'),
      icon: 'update',
      variant: 'primary',
      disabled: false
    };
  }
  return {
    label: t('关闭'),
    icon: 'close',
    variant: 'tonal',
    disabled: false
  };
});

async function openReleasePage(url: string) {
  try {
    await openGitHubUrl(url);
  } catch (error) {
    toast.error(t('无法打开系统浏览器，请稍后再试。'), { id: 'external-link-error' });
    console.warn('打开更新链接失败', error);
  }
}

function openDetails() {
  if (props.release) return openReleasePage(props.release.htmlUrl);
}

function runPrimaryAction() {
  if (props.status === 'downloading') {
    emit('cancel-download');
    return;
  }
  if (props.status === 'downloaded') {
    emit('install');
    return;
  }
  if (props.status === 'available' || props.status === 'download-error') {
    emit('download');
    return;
  }
  if (props.status === 'latest') {
    emit('changelog');
    return;
  }
  if (props.status === 'error') {
    emit('retry');
    return;
  }
  if (props.status !== 'loading') emit('close');
}

function focusInitial(primaryButton?: HTMLButtonElement | null) {
  const target = primaryButton && !primaryButton.disabled ? primaryButton : panelRef.value;
  target?.focus({ preventScroll: true });
  return !!target;
}

defineExpose({ openDetails, primaryAction, runPrimaryAction, focusInitial });
</script>

<style scoped>
.update-island-content {
  font-variant-numeric: tabular-nums;
}

.update-island-content:focus,
.update-island-content:focus-visible {
  outline: none;
}

.update-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.update-card,
.update-stage-card {
  border-radius: 20px;
  background: var(--md-surface);
}

.update-stage-card {
  padding: 18px;
  border-radius: 22px;
}

html[data-surface-material="frosted"] .update-card,
html[data-surface-material="frosted"] .update-stage-card {
  background: var(--md-glass-sheet-card);
}

/* 语义柔和容器底色（MD3 Expressive 状态舞台） */
.update-stage-card.is-loading {
  position: relative;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 92px;
  padding-bottom: 22px;
}

.update-stage-card.is-latest {
  display: flex;
  flex-direction: column;
  justify-content: center;
  min-height: 92px;
  background: color-mix(in oklab, var(--md-primary-container) 26%, var(--md-surface));
}

.update-stage-card.is-available {
  background: color-mix(in oklab, var(--md-primary-container) 34%, var(--md-surface));
}

.update-stage-card.is-downloaded {
  background: color-mix(in oklab, var(--md-primary-container) 30%, var(--md-surface));
}

.update-stage-card.is-error {
  background: color-mix(in oklab, var(--md-error-container) 36%, var(--md-surface));
}

html[data-surface-material="frosted"] .update-stage-card.is-latest {
  background: color-mix(in oklab, var(--md-primary-container) 22%, var(--md-glass-sheet-card));
}

html[data-surface-material="frosted"] .update-stage-card.is-available {
  background: color-mix(in oklab, var(--md-primary-container) 28%, var(--md-glass-sheet-card));
}

html[data-surface-material="frosted"] .update-stage-card.is-downloaded {
  background: color-mix(in oklab, var(--md-primary-container) 24%, var(--md-glass-sheet-card));
}

html[data-surface-material="frosted"] .update-stage-card.is-error {
  background: color-mix(in oklab, var(--md-error-container) 28%, var(--md-glass-sheet-card));
}

/* 退进卡片 22px 圆角安全区内的 MD3 不确定线性进度条 */
.update-linear-progress {
  position: absolute;
  inset: auto 18px 8px;
  height: 3px;
  border-radius: 999px;
  overflow: hidden;
  background: color-mix(in oklab, var(--md-primary) 14%, transparent);
}

.update-linear-bar {
  position: absolute;
  inset: 0 auto 0 0;
  width: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transform-origin: left center;
  will-change: transform;
}

.update-linear-bar.is-primary-seg {
  animation: update-linear-primary 1.8s cubic-bezier(0.65, 0.815, 0.735, 0.395) infinite;
}

.update-linear-bar.is-secondary-seg {
  animation: update-linear-secondary 1.8s cubic-bezier(0.165, 0.84, 0.44, 1) 0.9s infinite;
}

/* 通用舞台顶部行 */
.update-latest-top {
  display: flex;
  align-items: center;
  gap: 14px;
}

.update-stage-emblem {
  display: grid;
  place-items: center;
  flex: none;
  width: 40px;
  height: 40px;
  border-radius: 14px;
}

.update-stage-emblem.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.update-stage-emblem.is-danger {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.update-stage-copy {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.update-stage-title {
  font-size: 14.5px;
  font-weight: 680;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}

.update-stage-sub {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.update-version-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.update-version-code {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 17px;
  font-weight: 720;
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--md-on-surface);
}

.update-status-pill {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
}

.update-status-pill.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.update-stage-meta {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
}

/* 与 ChangelogSheet 同款的悬停外链按钮 */
.update-external-btn {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  margin: -3px -5px 0 0;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface-variant);
  opacity: 0.72;
  cursor: pointer;
  transition:
    opacity 160ms var(--md-ease-decelerate),
    background-color 160ms var(--md-ease-decelerate),
    color 160ms var(--md-ease-decelerate),
    transform 200ms var(--md-ease-expressive);
}

.update-external-btn:focus-visible {
  opacity: 1;
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.update-external-btn:active {
  transform: scale(0.92);
}

@media (hover: hover) and (pointer: fine) {
  .update-external-btn {
    opacity: 0.45;
  }

  .update-stage-card:hover .update-external-btn,
  .update-external-btn:hover,
  .update-external-btn:focus-visible {
    opacity: 1;
  }

  .update-external-btn:hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

/* 发现新版本：版本跃迁卡 */
.update-available-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.update-version-leap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.update-version-from {
  padding: 2px 8px;
  border-radius: 8px;
  background: color-mix(in oklab, var(--md-surface) 74%, transparent);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
}

.update-version-arrow {
  color: var(--md-on-surface-variant);
  opacity: 0.65;
}

.update-version-to {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 19px;
  font-weight: 740;
  line-height: 1.2;
  letter-spacing: -0.02em;
  color: var(--md-on-surface);
}

/* 本次更新亮点卡（与 ChangelogSheet 视觉同源） */
.update-notes-card {
  padding: 15px 16px 16px;
}

.update-card-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 11px;
}

.update-card-header h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.3;
  color: var(--md-on-surface);
}

.update-card-count {
  margin-left: auto;
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
  opacity: 0.72;
}

.update-highlight-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.update-highlight-item {
  display: flex;
  align-items: flex-start;
  gap: 9px;
}

.update-highlight-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  margin-top: 1px;
  border-radius: 6px;
}

.update-highlight-icon.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.update-highlight-icon.is-tertiary {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.update-highlight-icon.is-secondary {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.update-highlight-icon.is-neutral {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.update-highlight-text {
  min-width: 0;
  flex: 1;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.update-empty-hint {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--md-on-surface-variant);
}

.update-notes-more {
  margin: 10px 0 0;
  padding-top: 9px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
  opacity: 0.82;
}

/* 紧凑安装包信息条 & 操作行 */
.update-package-card {
  overflow: hidden;
}

.update-package-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 13px 16px;
}

.update-package-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: 11px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.update-package-copy {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.update-package-copy b {
  font-size: 13px;
  font-weight: 630;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}

.update-package-copy small {
  font-size: 11.5px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.update-size-chip {
  flex: none;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.update-action-row {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-height: 46px;
  padding: 11px 16px;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
  transition: background-color 160ms var(--md-ease-decelerate);
}

.update-action-row:not(.is-standalone)::before {
  content: '';
  position: absolute;
  top: 0;
  inset-inline: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 46%, transparent);
}

.update-action-row :deep(.md3-icon) {
  color: var(--md-on-surface-variant);
}

.update-action-row:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -3px;
  border-radius: 16px;
}

@media (hover: hover) and (pointer: fine) {
  .update-action-row:hover {
    background: color-mix(in oklab, var(--md-on-surface) 5%, transparent);
  }
}

/* 下载进度舞台卡 */
.update-download-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.update-download-label-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.update-download-ver {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
}

.update-percent-hero {
  flex: none;
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 24px;
  font-weight: 740;
  line-height: 1;
  letter-spacing: -0.03em;
  color: var(--md-primary);
}

.update-track {
  position: relative;
  height: 10px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--md-surface-high);
}

.update-track-fill {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
  transform-origin: left center;
  transition: transform var(--md-duration-short) var(--md-ease-emphasized);
  overflow: hidden;
}

.update-track-fill::after {
  content: '';
  position: absolute;
  inset: 0;
  background: linear-gradient(
    90deg,
    transparent 0%,
    color-mix(in oklab, var(--md-on-primary) 26%, transparent) 50%,
    transparent 100%
  );
  transform: translateX(-100%);
  animation: update-bar-sheen 1.8s var(--md-ease-decelerate) infinite;
}

.update-download-foot {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin-top: 11px;
}

.update-download-file {
  min-width: 0;
  flex: 1;
  font-size: 12px;
  font-weight: 550;
  color: var(--md-on-surface-variant);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.update-download-size {
  flex: none;
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

/* 下载完成路径卡片 */
.update-path-card {
  padding: 13px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.update-path-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
}

.update-path-code {
  display: block;
  padding: 9px 11px;
  border-radius: 12px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

/* 状态切换柔和交叉淡入（CSS Grid 同格叠放，不脱离文档流、不塌陷高度） */
.update-stage-wrap {
  display: grid;
}

.update-stage-wrap > .update-stack {
  grid-area: 1 / 1;
  min-width: 0;
}

.update-stage-enter-active {
  z-index: 1;
  transition:
    opacity 200ms var(--md-ease-decelerate),
    transform 240ms var(--md-ease-expressive);
}

.update-stage-leave-active {
  z-index: 0;
  pointer-events: none;
  transition:
    opacity 130ms var(--md-ease-accelerate),
    transform 130ms var(--md-ease-accelerate);
}

.update-stage-enter-from {
  opacity: 0;
  transform: translateY(5px) scale(0.985);
}

.update-stage-leave-to {
  opacity: 0;
  transform: translateY(-4px) scale(0.99);
}

@keyframes update-linear-primary {
  0% {
    transform: translateX(-35%) scaleX(0.08);
  }
  60% {
    transform: translateX(40%) scaleX(0.62);
  }
  100% {
    transform: translateX(100%) scaleX(0.18);
  }
}

@keyframes update-linear-secondary {
  0% {
    transform: translateX(-60%) scaleX(0.15);
  }
  70% {
    transform: translateX(65%) scaleX(0.45);
  }
  100% {
    transform: translateX(100%) scaleX(0.08);
  }
}

@keyframes update-bar-sheen {
  to {
    transform: translateX(100%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .update-linear-bar,
  .update-track-fill::after {
    animation: none;
  }

  .update-linear-bar.is-primary-seg {
    transform: translateX(0) scaleX(0.35);
  }

  .update-linear-bar.is-secondary-seg {
    display: none;
  }

  .update-track-fill,
  .update-external-btn,
  .update-action-row,
  .update-stage-enter-active,
  .update-stage-leave-active {
    transition: none;
  }
}
</style>
