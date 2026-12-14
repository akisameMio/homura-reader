<template>
  <component
    :is="isCompact ? MobileBottomSheet : SystemDialog"
    :open="open"
    :title="t('更新日志')"
    :close-label="t('关闭更新日志')"
    v-bind="shellProps"
    @close="$emit('close')"
    @cancel="$emit('close')"
    @closed="clearDisplay"
    @primary="openReleasesPage"
  >
    <div v-if="display.status === 'loading'" class="changelog-stack" role="status">
      <div class="changelog-card changelog-skeleton-hero">
        <div class="changelog-skeleton-row">
          <span class="changelog-skeleton is-version"></span>
          <span class="changelog-skeleton is-badge"></span>
        </div>
        <span class="changelog-skeleton is-meta"></span>
      </div>
      <div v-for="index in 2" :key="index" class="changelog-card changelog-skeleton-group">
        <div class="changelog-skeleton-row">
          <span class="changelog-skeleton is-icon"></span>
          <span class="changelog-skeleton is-heading"></span>
        </div>
        <span class="changelog-skeleton is-copy"></span>
        <span class="changelog-skeleton is-copy-short"></span>
      </div>
    </div>

    <div v-else-if="display.status === 'error'" class="changelog-state is-error" role="alert">
      <div class="changelog-card changelog-message">
        <span class="changelog-error-icon" aria-hidden="true">
          <MdIcon name="error" />
        </span>
        <b>{{ t('暂时无法读取更新日志') }}</b>
        <p>{{ t(errorMessage) }}</p>
        <button type="button" class="md-filled-button" @click="$emit('retry')">{{ t('重试') }}</button>
      </div>
    </div>

    <div v-else-if="latestRelease" class="changelog-stack">
      <article class="changelog-card changelog-hero">
        <div class="changelog-hero-top">
          <div class="changelog-hero-main">
            <div class="changelog-version-row">
              <strong class="changelog-version">{{ latestRelease.tag || `v${latestRelease.version}` }}</strong>
              <span class="changelog-badge">{{ isLatestCurrent ? t('当前版本') : t('最新') }}</span>
            </div>
            <p v-if="headerMeta" class="changelog-meta">{{ headerMeta }}</p>
          </div>
          <button
            v-if="latestRelease.htmlUrl"
            type="button"
            class="changelog-external-btn"
            :title="t('在 GitHub 查看此版本')"
            :aria-label="t('在 GitHub 查看此版本')"
            @click="openReleaseUrl(latestRelease.htmlUrl)"
          >
            <MdIcon name="open_in_new" :size="17" />
          </button>
        </div>
        <p v-if="latestRelease.notes.intro" class="changelog-intro">{{ latestRelease.notes.intro }}</p>
      </article>

      <template v-if="latestRelease.notes.groups.length">
        <section
          v-for="group in latestRelease.notes.groups"
          :key="group.title"
          class="changelog-card changelog-group"
        >
          <header class="changelog-group-header">
            <span
              class="changelog-group-icon"
              :class="`is-${groupMeta(group.title).tone}`"
              aria-hidden="true"
            >
              <MdIcon :name="groupMeta(group.title).icon" :size="15" />
            </span>
            <h3>{{ t(group.title) }}</h3>
            <span class="changelog-group-count">{{ group.items.length }}</span>
          </header>
          <ul class="changelog-list">
            <li v-for="item in group.items" :key="item">{{ item }}</li>
          </ul>
        </section>
      </template>

      <div v-else class="changelog-card changelog-empty-card">
        <p class="changelog-empty">{{ t('该版本没有提供可展示的更新说明。') }}</p>
      </div>
    </div>

    <div v-else class="changelog-state">
      <div class="changelog-card changelog-message">
        <b>{{ t('还没有版本记录') }}</b>
        <p>{{ t('GitHub Releases 中暂时没有可展示的稳定版本。') }}</p>
      </div>
    </div>

    <template v-if="!isCompact" #footer-start>
      <p v-if="linkError" class="changelog-link-error is-dialog" role="alert">{{ linkError }}</p>
    </template>

    <template v-if="isCompact" #footer>
      <p v-if="linkError" class="changelog-link-error" role="alert">{{ linkError }}</p>
      <div class="changelog-actions">
        <button
          type="button"
          class="md-text-button changelog-releases"
          :title="t('在 GitHub 查看全部发布')"
          @click="openReleasesPage"
        >
          {{ t('全部发布') }}
          <MdIcon name="open_in_new" :size="16" />
        </button>
      </div>
    </template>
  </component>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, type PropType } from 'vue';
import { openGitHubUrl } from '../services/external.ts';
import { useViewport } from '../composables/useViewport.ts';
import MdIcon from './MdIcon.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import {
  getUpdateErrorMessage,
  RELEASES_PAGE_URL
} from '../services/updates.ts';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();
const { isCompact } = useViewport();

interface ChangelogRelease {
  id?: string;
  version: string;
  tag?: string;
  dateLabel?: string;
  htmlUrl?: string;
  notes: { intro?: string; itemCount: number; groups: Array<{ title: string; items: string[] }> };
}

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

const props = defineProps({
  open: { type: Boolean, default: false },
  status: { type: String, default: 'idle' },
  releases: { type: Array as PropType<ChangelogRelease[]>, default: () => [] },
  currentVersion: { type: String, required: true },
  error: { type: Object, default: null }
});

defineEmits(['close', 'retry']);

const linkError = ref('');
const live = computed(() => ({ status: props.status, releases: props.releases, error: props.error }));
const snapshot = shallowRef<typeof live.value | null>(null);
const display = computed(() => props.open ? live.value : snapshot.value ?? live.value);
watch([() => props.open, live], ([open, current]) => {
  if (open) snapshot.value = current;
}, { immediate: true });

function clearDisplay() {
  if (!props.open) snapshot.value = null;
}

const shellProps = computed(() => (isCompact.value
  ? {
      titleId: 'changelog-title',
      'aria-busy': display.value.status === 'loading' || undefined,
      bodyClass: 'changelog-scroll',
      footerClass: 'changelog-foot'
    }
  : {
      width: 520,
      icon: 'history',
      shape: 'cookie-9' as const,
      busy: display.value.status === 'loading',
      cancelLabel: t('关闭'),
      primaryAction: {
        label: t('全部发布'),
        icon: 'open_in_new',
        variant: 'primary'
      }
    }));

const errorMessage = computed(() => getUpdateErrorMessage(display.value.error));
const latestRelease = computed(() => display.value.releases[0] ?? null);
const isLatestCurrent = computed(() => (
  latestRelease.value
    ? latestRelease.value.version === props.currentVersion.replace(/^v/i, '')
    : false
));
const headerMeta = computed(() => {
  const release = latestRelease.value;
  if (!release) return '';
  const parts: string[] = [];
  if (release.dateLabel) parts.push(release.dateLabel);
  if (release.notes.itemCount > 0) parts.push(t('{0} 项更新', { 0: release.notes.itemCount }));
  return parts.join(' · ');
});

function groupMeta(title: string) {
  return GROUP_META[title] || { icon: 'info', tone: 'neutral' as const };
}

async function openReleaseUrl(url?: string) {
  linkError.value = '';
  try {
    await openGitHubUrl(url || RELEASES_PAGE_URL);
  } catch (error) {
    linkError.value = t('无法打开系统浏览器，请稍后再试。');
    console.warn('打开 Releases 页面失败', error);
  }
}

function openReleasesPage() {
  return openReleaseUrl(RELEASES_PAGE_URL);
}

watch(() => props.open, open => {
  if (open) linkError.value = '';
});
</script>

<style scoped>
.changelog-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.changelog-card {
  border-radius: 20px;
  background: var(--md-surface);
}

:global(html[data-surface-material="frosted"]) .changelog-card {
  background: var(--md-glass-sheet-card);
}

.changelog-hero {
  padding: 16px 18px;
  border-radius: 22px;
}

.changelog-hero-top {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.changelog-hero-main {
  min-width: 0;
  flex: 1;
}

.changelog-version-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.changelog-version {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 17px;
  font-weight: 720;
  line-height: 1.25;
  letter-spacing: -0.02em;
  color: var(--md-on-surface);
}

.changelog-badge {
  display: inline-flex;
  align-items: center;
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 11px;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
}

.changelog-meta {
  margin: 5px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.changelog-external-btn {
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

.changelog-external-btn:focus-visible {
  opacity: 1;
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.changelog-external-btn:active {
  transform: scale(0.92);
}

@media (hover: hover) and (pointer: fine) {
  .changelog-external-btn {
    opacity: 0.42;
  }

  .changelog-hero:hover .changelog-external-btn,
  .changelog-external-btn:hover,
  .changelog-external-btn:focus-visible {
    opacity: 1;
  }

  .changelog-external-btn:hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

.changelog-intro {
  margin: 12px 0 0;
  padding-top: 12px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.changelog-group {
  padding: 15px 18px 16px;
}

.changelog-group-header {
  display: flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 11px;
}

.changelog-group-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 8px;
}

.changelog-group-icon.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.changelog-group-icon.is-tertiary {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.changelog-group-icon.is-secondary {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.changelog-group-icon.is-neutral {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.changelog-group-header h3 {
  margin: 0;
  color: var(--md-on-surface);
  font-size: 13.5px;
  font-weight: 650;
  line-height: 1.3;
  letter-spacing: -0.01em;
}

.changelog-group-count {
  margin-left: auto;
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1;
  opacity: 0.72;
  font-variant-numeric: tabular-nums;
}

.changelog-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 7px;
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.65;
}

.changelog-list li {
  position: relative;
  padding-left: 14px;
  overflow-wrap: anywhere;
}

.changelog-list li::before {
  content: "";
  position: absolute;
  top: 0.68em;
  left: 2px;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: color-mix(in oklab, var(--md-on-surface-variant) 48%, transparent);
}

.changelog-empty-card {
  padding: 16px 18px;
}

.changelog-empty {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.65;
}

.changelog-state {
  display: flex;
  flex-direction: column;
}

.changelog-message {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 10px;
  padding: 22px 18px;
  border-radius: 22px;
}

.changelog-message b {
  font-size: 14px;
  font-weight: 650;
}

.changelog-message p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  line-height: 1.65;
}

.changelog-message .md-filled-button {
  margin-top: 2px;
}

.changelog-error-icon {
  width: 40px;
  height: 40px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.changelog-error-icon .md3-icon {
  width: 21px;
  height: 21px;
  font-size: 21px;
}

.changelog-skeleton-hero {
  padding: 16px 18px;
  border-radius: 22px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.changelog-skeleton-group {
  padding: 15px 18px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.changelog-skeleton-row {
  display: flex;
  align-items: center;
  gap: 9px;
}

.changelog-skeleton {
  display: block;
  border-radius: 999px;
  background: var(--md-surface-high);
  animation: changelog-pulse 1.2s ease-in-out infinite alternate;
}

.changelog-skeleton.is-version {
  width: 82px;
  height: 18px;
}

.changelog-skeleton.is-badge {
  width: 56px;
  height: 18px;
}

.changelog-skeleton.is-meta {
  width: 132px;
  height: 11px;
}

.changelog-skeleton.is-icon {
  width: 24px;
  height: 24px;
  border-radius: 8px;
}

.changelog-skeleton.is-heading {
  width: 48px;
  height: 13px;
}

.changelog-skeleton.is-copy {
  width: 90%;
  height: 11px;
}

.changelog-skeleton.is-copy-short {
  width: 66%;
  height: 11px;
}

:global(.md-mobile-sheet-footer.changelog-foot) {
  padding: 4px 20px max(20px, env(safe-area-inset-bottom));
}

.changelog-actions {
  display: flex;
  align-items: center;
  gap: 14px;
}

.changelog-releases {
  min-width: 0;
  flex: 1;
  justify-content: center;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  min-height: 48px;
}

.changelog-link-error {
  margin: 0 4px 8px;
  color: var(--md-error);
  font-size: 11px;
  text-align: center;
}

.changelog-link-error.is-dialog {
  margin: 0;
  text-align: left;
}

@keyframes changelog-pulse {
  from { opacity: 0.48; }
  to { opacity: 1; }
}

@media (max-width: 899px) {
  :global(.md-mobile-sheet-body.changelog-scroll) { padding-inline: 16px; padding-bottom: 16px; }
  :global(.md-mobile-sheet-footer.changelog-foot) { padding: 4px 16px calc(14px + env(safe-area-inset-bottom)); }
}

@media (prefers-reduced-motion: reduce) {
  .changelog-skeleton,
  .changelog-external-btn {
    animation: none;
    transition: none;
  }
}
</style>
