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
    <template #status>
      <span class="changelog-status"><MdIcon :name="statusIcon" :size="14" />{{ statusLabel }}</span>
    </template>

    <div v-if="display.status === 'loading'" class="changelog-state" role="status">
      <div v-for="index in 2" :key="index" class="changelog-card">
        <span class="changelog-skeleton is-version"></span>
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

    <template v-else-if="display.releases.length">
      <article
        v-for="(release, index) in display.releases"
        :key="release.id || release.version"
        class="changelog-entry"
        :class="{ 'is-current': isCurrent(release) }"
      >
        <div class="changelog-version-row">
          <strong>{{ release.tag }}</strong>
          <span v-if="index === 0" class="changelog-badge">{{ t('最新') }}</span>
          <span v-if="isCurrent(release)" class="changelog-badge is-current">{{ t('当前版本') }}</span>
          <span class="changelog-date">{{ release.dateLabel }}</span>
        </div>
        <p v-if="releaseSummary(release)" class="changelog-summary">{{ releaseSummary(release) }}</p>
        <div v-if="release.notes.groups.length" class="changelog-groups">
          <div v-for="group in release.notes.groups" :key="group.title" class="changelog-group">
            <h3>{{ t(group.title) }}</h3>
            <ul>
              <li v-for="item in group.items" :key="item">{{ item }}</li>
            </ul>
          </div>
        </div>
        <p v-else class="changelog-empty">{{ t('该版本没有提供可展示的更新说明。') }}</p>
      </article>
    </template>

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
const statusLabel = computed(() => {
  if (display.value.status === 'loading') return t('读取中');
  if (display.value.status === 'error') return t('读取失败');
  if (!display.value.releases.length) return t('暂无版本');
  return t('{0} 个版本', { 0: display.value.releases.length });
});
const statusIcon = computed(() => {
  if (display.value.status === 'loading') return 'history';
  if (display.value.status === 'error') return 'error';
  return 'check';
});

interface ChangelogRelease {
  id?: string;
  version: string;
  tag?: string;
  dateLabel?: string;
  notes: { intro?: string; itemCount: number; groups: Array<{ title: string; items: string[] }> };
}

function isCurrent(release: ChangelogRelease) {
  return release.version === props.currentVersion.replace(/^v/i, '');
}

function releaseSummary(release: ChangelogRelease) {
  if (release.notes.intro) return release.notes.intro;
  if (release.notes.itemCount > 0) return t('{0} 项更新', { 0: release.notes.itemCount });
  return '';
}

async function openReleasesPage() {
  linkError.value = '';
  try {
    await openGitHubUrl(RELEASES_PAGE_URL);
  } catch (error) {
    linkError.value = t('无法打开系统浏览器，请稍后再试。');
    console.warn('打开 Releases 页面失败', error);
  }
}

watch(() => props.open, open => {
  if (open) linkError.value = '';
});
</script>

<style scoped>
.changelog-status {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  color: var(--md-on-surface-variant);
  font-size: 10px;
  white-space: nowrap;
}

.changelog-entry {
  margin-bottom: 12px;
  padding: 18px;
  border-radius: 26px;
  background: var(--md-surface);
}

.changelog-entry:last-child {
  margin-bottom: 0;
}

.changelog-entry.is-current {
  box-shadow: inset 0 0 0 1.5px color-mix(in oklab, var(--md-primary) 38%, transparent);
}

.changelog-version-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 7px;
}

.changelog-version-row strong {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 14px;
  font-weight: 700;
}

.changelog-badge {
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 9.5px;
  font-weight: 650;
}

.changelog-badge.is-current {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.changelog-date {
  margin-left: auto;
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 9.5px;
}

.changelog-summary {
  margin: 11px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
  line-height: 1.7;
}

.changelog-groups {
  margin-top: 12px;
  display: grid;
  gap: 12px;
}

.changelog-group {
  position: relative;
}

.changelog-group + .changelog-group {
  padding-top: 12px;
}

.changelog-group + .changelog-group::before {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.changelog-group h3 {
  margin: 0;
  color: var(--md-on-surface);
  font-size: 12px;
  font-weight: 600;
}

.changelog-group ul {
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 5px;
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
  line-height: 1.65;
}

.changelog-group li {
  position: relative;
  padding-left: 11px;
}

.changelog-group li::before {
  content: "";
  position: absolute;
  top: 0.72em;
  left: 0;
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: currentColor;
  opacity: 0.5;
}

.changelog-empty {
  margin: 9px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 11px;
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
}

.changelog-message b {
  font-size: 13px;
  font-weight: 650;
}

.changelog-message p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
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

.changelog-skeleton {
  display: block;
  border-radius: 999px;
  background: var(--md-surface-high);
  animation: changelog-pulse 1.2s ease-in-out infinite alternate;
}

.changelog-skeleton.is-version {
  width: 74px;
  height: 16px;
  margin-top: 7px;
}

.changelog-skeleton.is-copy {
  width: 92%;
  height: 10px;
  margin-top: 9px;
}

.changelog-skeleton.is-copy-short {
  width: 68%;
  height: 10px;
  margin-bottom: 4px;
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
  font-size: 10.5px;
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
  .changelog-skeleton {
    animation: none;
  }
}
</style>
