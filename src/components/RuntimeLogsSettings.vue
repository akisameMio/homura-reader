<template>
  <div class="logs-settings">
    <section class="logs-control-card" aria-labelledby="logs-status-heading">
      <div class="logs-status-cluster">
        <span
          class="logs-status-dot"
          :class="{ 'is-active': settings.runtimeLogCapture }"
          aria-hidden="true"
        ></span>
        <h2 id="logs-status-heading" class="logs-status-title">
          {{ settings.runtimeLogCapture ? t('记录中') : t('已暂停') }}
        </h2>
        <span class="logs-capacity-pill" :aria-label="t('{0} 条记录', { 0: runtimeLogs.entries.length })">
          {{ runtimeLogs.entries.length }} / {{ RUNTIME_LOG_LIMIT }}
        </span>
        <MdInfoHint :label="t('记录偏好')">
          {{ t('启用捕获后，用户操作记录不受日志等级影响；等级控制控制台诊断信息。日志只保存在本机，不会随同步上传。') }}
        </MdInfoHint>
      </div>

      <div class="logs-control-cluster">
        <div class="logs-level-control">
          <SettingsSelectRow
            :label="t('日志等级')"
            :model-value="settings.runtimeLogLevel"
            :options="logLevelOptions"
            @update:model-value="settings.setRuntimeLogLevel"
          />
        </div>
        <span class="logs-control-divider" aria-hidden="true"></span>
        <div class="logs-capture-control">
          <MdSwitch
            :model-value="settings.runtimeLogCapture"
            @update:model-value="settings.setRuntimeLogCapture"
          >
            <span class="logs-capture-label">{{ t('日志捕获') }}</span>
          </MdSwitch>
        </div>
      </div>
    </section>

    <section class="logs-panel" aria-labelledby="logs-stream-heading">
      <h2 id="logs-stream-heading" class="sr-only">{{ t('最近记录') }}</h2>

      <div class="logs-toolbar">
        <div class="logs-filters" role="group" :aria-label="t('筛选日志等级')">
          <button
            v-for="option in filterPills"
            :key="option.value"
            type="button"
            class="logs-filter-pill"
            :class="[
              `is-${option.value}`,
              {
                'is-selected': logFilter === option.value,
                'has-alert': option.value !== 'all' && option.value !== 'info' && option.count > 0
              }
            ]"
            :aria-pressed="logFilter === option.value"
            @click="setLogFilter(option.value)"
          >
            <span class="logs-filter-label">{{ t(option.label) }}</span>
            <span class="logs-filter-count">{{ option.count }}</span>
          </button>

          <span class="logs-toolbar-divider" aria-hidden="true"></span>

          <button
            type="button"
            class="logs-filter-pill is-diagnostic-toggle"
            :class="{ 'is-selected': hideOperations }"
            :aria-pressed="hideOperations"
            :title="t('隐藏用户操作记录，仅查看系统与应用诊断')"
            @click="hideOperations = !hideOperations"
          >
            <span class="logs-filter-label">{{ t('仅看诊断') }}</span>
          </button>
        </div>

        <div class="logs-tools">
          <div class="logs-search-box" role="search">
            <MdIcon name="search" :size="16" class="logs-search-icon" />
            <input
              ref="logSearchInputRef"
              v-model="logQuery"
              type="text"
              inputmode="search"
              enterkeyhint="search"
              autocomplete="off"
              spellcheck="false"
              :placeholder="t('搜索日志')"
              :aria-label="t('搜索日志')"
              @keydown.esc.stop="clearSearch"
            />
            <kbd v-if="!logQuery" class="logs-search-shortcut" aria-hidden="true">{{ searchShortcutLabel }}</kbd>
            <button
              v-else
              type="button"
              class="logs-search-clear"
              :aria-label="t('清空搜索')"
              :title="t('清空搜索')"
              @click="clearSearch"
            >
              <MdIcon name="close" :size="15" />
            </button>
          </div>

          <div class="logs-action-buttons">
            <button
              type="button"
              class="logs-tool-icon-btn"
              :class="{ 'is-copied': reportCopied }"
              :aria-label="t('复制诊断报告')"
              :title="t('复制诊断报告')"
              @click="copyDiagnosticReport"
            >
              <MdIcon :name="reportCopied ? 'check' : 'article'" :size="18" />
            </button>
            <button
              type="button"
              class="logs-tool-icon-btn"
              :aria-label="t('导出日志')"
              :title="t('导出日志')"
              :disabled="!filteredLogs.length || logExporting"
              @click="exportLogs"
            >
              <MdIcon name="ios_share" :size="18" />
            </button>
            <button
              type="button"
              class="logs-clear-btn"
              :class="{ 'is-armed': logsClearArmed }"
              :aria-label="logsClearArmed ? t('确认清空日志') : t('清空全部日志')"
              :title="logsClearArmed ? t('确认清空日志') : t('清空全部日志')"
              :disabled="runtimeLogs.entries.length === 0"
              @click="requestLogClear"
            >
              <MdIcon name="delete" :size="17" />
              <span v-if="logsClearArmed">{{ t('确认清空日志') }}</span>
            </button>
          </div>
        </div>
      </div>

      <div v-if="logActionNote" class="logs-feedback" role="status">
        <MdIcon name="check_circle" :size="15" />
        <span>{{ logActionNote }}</span>
      </div>

      <div class="logs-body">
        <template v-if="groupedLogs.length">
          <div ref="logsStreamRef" class="logs-stream" @scroll.passive="onStreamScroll">
            <div v-for="group in groupedLogs" :key="group.key" class="logs-day-group">
              <div class="logs-day-head">
                <span>{{ group.label }}</span>
                <span class="logs-day-count">{{ t('{0} 条', { 0: group.totalEntries }) }}</span>
              </div>
              <ul class="logs-list" role="list">
                <li
                  v-for="item in group.items"
                  :key="item.entry.id"
                  class="logs-row"
                  :class="`is-${item.entry.level}`"
                >
                  <time
                    class="logs-row-time"
                    :datetime="toIsoString(item.entry.at)"
                    :title="formatRuntimeLogTimestamp(item.entry.at)"
                  >
                    {{ formatTimeOnly(item.entry.at) }}
                  </time>

                  <span class="logs-level-tag" :class="`is-${item.entry.level}`">
                    {{ t(levelLabel(item.entry.level)) }}
                  </span>

                  <div class="logs-row-main">
                    <div class="logs-row-message-line">
                      <p class="logs-row-message">
                        <template v-for="(seg, idx) in highlightSegments(item.entry.message)" :key="idx">
                          <mark v-if="seg.match" class="logs-highlight">{{ seg.text }}</mark>
                          <template v-else>{{ seg.text }}</template>
                        </template>
                      </p>
                      <span
                        v-if="item.count > 1"
                        class="logs-repeat-badge"
                        :title="t('连续重复 {0} 次（{1} – {2}）', {
                          0: item.count,
                          1: formatTimeOnly(item.oldestAt),
                          2: formatTimeOnly(item.entry.at)
                        })"
                      >
                        ×{{ item.count }}
                      </span>
                    </div>
                    <details
                      v-if="item.entry.detail"
                      class="logs-row-detail"
                      :open="isDetailExpanded(item.entry.id)"
                      @toggle="onDetailToggle(item.entry.id, $event)"
                    >
                      <summary>
                        <MdIcon name="expand_more" :size="15" />
                        <span>{{ t('查看详情') }}</span>
                      </summary>
                      <pre><template v-for="(seg, idx) in highlightSegments(item.entry.detail)" :key="idx"><mark v-if="seg.match" class="logs-highlight">{{ seg.text }}</mark><template v-else>{{ seg.text }}</template></template></pre>
                    </details>
                  </div>

                  <span class="logs-source-chip">
                    {{ item.entry.source === 'operation' ? t('用户操作') : formatRuntimeLogSource(item.entry.source) }}
                  </span>

                  <button
                    type="button"
                    class="logs-row-copy"
                    :class="{ 'is-copied': copiedId === item.entry.id }"
                    :aria-label="copiedId === item.entry.id ? t('已复制') : t('复制此条日志')"
                    :title="copiedId === item.entry.id ? t('已复制') : t('复制此条日志')"
                    @click="copyEntry(item.entry)"
                  >
                    <MdIcon :name="copiedId === item.entry.id ? 'check' : 'content_copy'" :size="15" />
                  </button>
                </li>
              </ul>
            </div>
          </div>
          <DesktopScrollbar :target="logsStreamRef" :inset-top="6" :inset-bottom="6" />
        </template>

        <div v-else class="logs-empty">
          <div class="logs-empty-icon" aria-hidden="true">
            <MdIcon :name="hasActiveFilter ? 'search' : 'history'" :size="22" />
          </div>
          <div class="logs-empty-copy">
            <b>
              {{
                hasActiveFilter
                  ? t('没有匹配的日志')
                  : !settings.runtimeLogCapture
                    ? t('日志捕获已关闭。')
                    : t('暂无日志')
              }}
            </b>
            <p v-if="hasActiveFilter">{{ t('换个关键词，或切换等级再试试。') }}</p>
            <p v-else-if="!settings.runtimeLogCapture">{{ t('记录应用运行期间的日志') }}</p>
            <p v-else>{{ t('最多保留 300 条，超出后自动删除最旧的记录。') }}</p>
          </div>
          <button
            v-if="hasActiveFilter"
            type="button"
            class="logs-reset-btn"
            @click="resetFilters"
          >
            {{ t('重置筛选') }}
          </button>
        </div>
      </div>

      <footer class="logs-footer">
        <span class="logs-footer-summary">
          {{
            hasActiveFilter
              ? t('显示 {0} / {1} 条', { 0: filteredLogs.length, 1: runtimeLogs.entries.length })
              : t('{0} 条记录', { 0: runtimeLogs.entries.length })
          }}
        </span>
        <div class="logs-footer-actions">
          <button
            type="button"
            class="logs-footer-chip"
            :class="{ 'is-active': collapseRepeats }"
            :aria-pressed="collapseRepeats"
            @click="collapseRepeats = !collapseRepeats"
          >
            {{ t('合并重复') }}
          </button>
          <button
            v-if="detailEntryIds.length"
            type="button"
            class="logs-footer-chip"
            @click="toggleAllDetails"
          >
            {{ allDetailsExpanded ? t('收起全部详情') : t('展开全部详情') }}
          </button>
          <button
            v-if="isScrolled && groupedLogs.length"
            type="button"
            class="logs-top-btn"
            @click="scrollToTop"
          >
            <MdIcon name="expand_more" :size="15" class="logs-top-icon" />
            <span>{{ t('回到顶部') }}</span>
          </button>
        </div>
      </footer>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import packageInfo from '../../package.json';
import {
  collapseAdjacentRuntimeLogs,
  formatRuntimeLogSource,
  formatRuntimeLogTimestamp,
  matchesRuntimeLogQuery,
  RUNTIME_LOG_LIMIT,
  splitHighlightSegments,
  type CollapsedRuntimeLogEntry,
  type RuntimeLogEntry,
  type RuntimeLogFilter,
  type RuntimeLogLevel
} from '../services/runtimeLogs.ts';
import {
  copyRuntimeLogText,
  deliverRuntimeLogExport,
  formatDiagnosticReport,
  formatRuntimeLogEntries,
  runtimeLogExportFileName
} from '../services/runtimeLogExport.ts';
import { useRuntimeLogStore } from '../stores/runtimeLogs.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useI18n } from '../composables/useI18n.ts';
import DesktopScrollbar from './DesktopScrollbar.vue';
import MdIcon from './MdIcon.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSwitch from './MdSwitch.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';

const { t } = useI18n();
const settings = useSettingsStore();
const runtimeLogs = useRuntimeLogStore();

const logLevelOptions: { value: RuntimeLogLevel; label: string }[] = [
  { value: 'error', label: '错误' },
  { value: 'warning', label: '警告' },
  { value: 'info', label: '信息' }
];

const isApplePlatform = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
const searchShortcutLabel = isApplePlatform ? '⌘F' : 'Ctrl+F';

const logFilter = ref<RuntimeLogFilter>('all');
const hideOperations = ref(false);
const collapseRepeats = ref(true);
const logQuery = ref('');
const logSearchInputRef = shallowRef<HTMLInputElement | null>(null);
const logsStreamRef = shallowRef<HTMLElement | null>(null);
const isScrolled = ref(false);
const logsClearArmed = ref(false);
const logExporting = ref(false);
const reportCopied = ref(false);
const logActionNote = ref('');
const copiedId = ref('');
const expandedDetailIds = ref<Set<string>>(new Set());

let logsClearTimer: ReturnType<typeof setTimeout> | null = null;
let logActionNoteTimer: ReturnType<typeof setTimeout> | null = null;
let copyResetTimer: ReturnType<typeof setTimeout> | null = null;
let reportCopiedTimer: ReturnType<typeof setTimeout> | null = null;

watch([logFilter, hideOperations, logQuery, collapseRepeats], () => {
  if (logsStreamRef.value) logsStreamRef.value.scrollTop = 0;
  isScrolled.value = false;
});

const sourceScopedLogs = computed(() =>
  hideOperations.value
    ? runtimeLogs.newestFirst.filter(entry => entry.source !== 'operation')
    : runtimeLogs.newestFirst
);

const filterPills = computed(() => {
  let info = 0;
  let warning = 0;
  let error = 0;
  for (const entry of sourceScopedLogs.value) {
    if (entry.level === 'error') error += 1;
    else if (entry.level === 'warning') warning += 1;
    else info += 1;
  }
  return [
    { value: 'all' as const, label: '全部', count: sourceScopedLogs.value.length },
    { value: 'info' as const, label: '信息', count: info },
    { value: 'warning' as const, label: '警告', count: warning },
    { value: 'error' as const, label: '错误', count: error }
  ];
});

const filteredLogs = computed(() => {
  const keyword = logQuery.value.trim();
  return sourceScopedLogs.value.filter(entry =>
    (logFilter.value === 'all' || entry.level === logFilter.value) && matchesRuntimeLogQuery(entry, keyword)
  );
});

const displayItems = computed<CollapsedRuntimeLogEntry[]>(() =>
  collapseRepeats.value
    ? collapseAdjacentRuntimeLogs(filteredLogs.value)
    : filteredLogs.value.map(entry => ({ entry, count: 1, oldestAt: entry.at }))
);

const detailEntryIds = computed(() =>
  displayItems.value.filter(item => !!item.entry.detail).map(item => item.entry.id)
);

const allDetailsExpanded = computed(() =>
  detailEntryIds.value.length > 0 && detailEntryIds.value.every(id => expandedDetailIds.value.has(id))
);

const hasActiveFilter = computed(() =>
  logFilter.value !== 'all' || hideOperations.value || logQuery.value.trim().length > 0
);

function pad2(value: number) {
  return String(value).padStart(2, '0');
}

function formatDateKey(date: Date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function formatTimeOnly(at: number) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function toIsoString(at: number) {
  const date = new Date(at);
  return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
}

function levelLabel(level: RuntimeLogLevel) {
  if (level === 'error') return '错误';
  if (level === 'warning') return '警告';
  return '信息';
}

function highlightSegments(text: string) {
  return splitHighlightSegments(text, logQuery.value);
}

const groupedLogs = computed(() => {
  const now = new Date();
  const todayKey = formatDateKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const yesterdayKey = formatDateKey(yesterday);

  const groups: { key: string; label: string; totalEntries: number; items: CollapsedRuntimeLogEntry[] }[] = [];
  let current: { key: string; label: string; totalEntries: number; items: CollapsedRuntimeLogEntry[] } | null = null;

  for (const item of displayItems.value) {
    const date = new Date(item.entry.at);
    const key = Number.isFinite(date.getTime()) ? formatDateKey(date) : 'unknown';
    if (!current || current.key !== key) {
      let label: string = key;
      if (key === todayKey) label = `${t('今天')} · ${key}`;
      else if (key === yesterdayKey) label = `${t('昨天')} · ${key}`;
      else if (key === 'unknown') label = t('日期未知');
      current = { key, label, totalEntries: 0, items: [] };
      groups.push(current);
    }
    current.items.push(item);
    current.totalEntries += item.count;
  }
  return groups;
});

function isDetailExpanded(id: string) {
  return expandedDetailIds.value.has(id);
}

function onDetailToggle(id: string, event: Event) {
  const details = event.currentTarget as HTMLDetailsElement | null;
  if (!details) return;
  const next = new Set(expandedDetailIds.value);
  if (details.open) next.add(id);
  else next.delete(id);
  expandedDetailIds.value = next;
}

function toggleAllDetails() {
  if (allDetailsExpanded.value) {
    expandedDetailIds.value = new Set();
    return;
  }
  expandedDetailIds.value = new Set(detailEntryIds.value);
}

function onStreamScroll() {
  isScrolled.value = (logsStreamRef.value?.scrollTop ?? 0) > 120;
}

function scrollToTop() {
  logsStreamRef.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

function setLogFilter(value: RuntimeLogFilter) {
  logFilter.value = value;
}

function clearSearch() {
  logQuery.value = '';
  logSearchInputRef.value?.focus();
}

function resetFilters() {
  logFilter.value = 'all';
  hideOperations.value = false;
  logQuery.value = '';
}

function disarmLogClear() {
  logsClearArmed.value = false;
  if (logsClearTimer) {
    clearTimeout(logsClearTimer);
    logsClearTimer = null;
  }
}

function requestLogClear() {
  if (!logsClearArmed.value) {
    logsClearArmed.value = true;
    logsClearTimer = setTimeout(disarmLogClear, 4000);
    return;
  }
  runtimeLogs.clear();
  expandedDetailIds.value = new Set();
  disarmLogClear();
}

function setLogActionNote(text: string) {
  logActionNote.value = text;
  if (logActionNoteTimer) clearTimeout(logActionNoteTimer);
  logActionNoteTimer = setTimeout(() => {
    logActionNote.value = '';
    logActionNoteTimer = null;
  }, 5000);
}

function clearLogActionNote() {
  logActionNote.value = '';
  if (logActionNoteTimer) {
    clearTimeout(logActionNoteTimer);
    logActionNoteTimer = null;
  }
}

async function copyEntry(entry: RuntimeLogEntry) {
  const text = formatRuntimeLogEntries([entry]);
  const copied = await copyRuntimeLogText(text);
  if (!copied) return;
  copiedId.value = entry.id;
  if (copyResetTimer) clearTimeout(copyResetTimer);
  copyResetTimer = setTimeout(() => {
    copiedId.value = '';
    copyResetTimer = null;
  }, 1600);
}

async function copyDiagnosticReport() {
  clearLogActionNote();
  const priorityEntries = hasActiveFilter.value
    ? filteredLogs.value
    : (() => {
        const issues = runtimeLogs.newestFirst.filter(entry => entry.level === 'error' || entry.level === 'warning');
        return issues.length ? issues.slice(0, 50) : runtimeLogs.newestFirst.slice(0, 30);
      })();

  const platform = typeof navigator !== 'undefined'
    ? [navigator.platform, navigator.userAgent].filter(Boolean).join(' · ')
    : 'unknown';
  const viewport = typeof window !== 'undefined'
    ? `${window.innerWidth}×${window.innerHeight} @${window.devicePixelRatio || 1}x`
    : 'unknown';

  const report = formatDiagnosticReport({
    appVersion: packageInfo.version,
    platform,
    viewport,
    captureEnabled: settings.runtimeLogCapture,
    logLevel: settings.runtimeLogLevel,
    totalCount: runtimeLogs.entries.length,
    warningCount: runtimeLogs.warningCount,
    errorCount: runtimeLogs.errorCount,
    entries: priorityEntries
  });

  const copied = await copyRuntimeLogText(report);
  if (!copied) {
    setLogActionNote(t('复制失败，请重试'));
    return;
  }
  reportCopied.value = true;
  if (reportCopiedTimer) clearTimeout(reportCopiedTimer);
  reportCopiedTimer = setTimeout(() => {
    reportCopied.value = false;
    reportCopiedTimer = null;
  }, 1800);
  setLogActionNote(t('诊断报告已复制到剪贴板'));
}

async function exportLogs() {
  if (logExporting.value || !filteredLogs.value.length) return;
  logExporting.value = true;
  clearLogActionNote();
  try {
    const now = new Date();
    const filterLabel = filterPills.value.find(option => option.value === logFilter.value)?.label || '全部';
    const keyword = logQuery.value.trim();
    const header = [
      t('HOMURA 运行日志'),
      `${t('导出时间')}：${formatRuntimeLogTimestamp(now.getTime())}`,
      `${t('筛选')}：${t(filterLabel)}${hideOperations.value ? ` · ${t('仅看诊断')}` : ''}${keyword ? ` · ${t('关键词')}：${keyword}` : ''}`,
      t('共 {0} 条', { 0: filteredLogs.value.length }),
      ''
    ].join('\n');
    const contents = `${header}\n${formatRuntimeLogEntries(filteredLogs.value)}\n`;
    const outcome = await deliverRuntimeLogExport(contents, runtimeLogExportFileName(now));
    if (outcome === 'cancelled') return;
    const notes: Record<string, string> = {
      saved: '日志已导出',
      downloaded: '日志已下载',
      copied: '日志已复制到剪贴板',
      failed: '导出失败，请重试'
    };
    setLogActionNote(t(notes[outcome] || '导出失败，请重试'));
  } finally {
    logExporting.value = false;
  }
}

function onGlobalKeydown(event: KeyboardEvent) {
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
    const input = logSearchInputRef.value;
    if (!input) return;
    event.preventDefault();
    input.focus();
    input.select();
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown);
});

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown);
  disarmLogClear();
  clearLogActionNote();
  if (copyResetTimer) {
    clearTimeout(copyResetTimer);
    copyResetTimer = null;
  }
  if (reportCopiedTimer) {
    clearTimeout(reportCopiedTimer);
    reportCopiedTimer = null;
  }
});
</script>

<style scoped>
.logs-settings {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* 顶部状态与偏好合一卡片 */
.logs-control-card {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 20px;
  padding: 12px 20px;
  border-radius: 22px;
  background: var(--md-surface);
}

.logs-status-cluster {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.logs-status-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--md-outline);
}

.logs-status-dot.is-active {
  background: var(--md-primary);
  animation: logs-pulse 2.4s ease-in-out infinite;
}

@keyframes logs-pulse {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.45;
    transform: scale(0.86);
  }
}

.logs-status-title {
  margin: 0;
  font-size: 15.5px;
  font-weight: 650;
  letter-spacing: -0.015em;
  color: var(--md-on-surface);
}

.logs-capacity-pill {
  padding: 3px 9px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.logs-control-cluster {
  display: flex;
  align-items: center;
  gap: 14px;
  margin-left: auto;
}

.logs-level-control {
  flex: none;
}

.logs-level-control :deep(.settings-select-row) {
  width: auto;
  min-height: 38px;
  padding: 4px 8px;
  gap: 8px;
  border-radius: 999px;
}

.logs-level-control :deep(.settings-select-label) {
  flex: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
}

.logs-level-control :deep(.settings-select-control) {
  margin: 0;
  padding: 4px 10px;
  background: var(--md-surface-low);
  font-size: 13px;
  font-weight: 550;
}

.logs-level-control :deep(.settings-select-value) {
  color: var(--md-on-surface);
}

.logs-control-divider {
  width: 1px;
  height: 20px;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.logs-capture-control {
  flex: none;
}

.logs-capture-control :deep(.md-switch-row) {
  width: auto;
  min-height: 38px;
  gap: 10px;
}

.logs-capture-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
}

/* 统一日志工作台面板：占满剩余视口高度，内部稳定滚动 */
.logs-panel {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-radius: 24px;
  overflow: hidden;
  background: var(--md-surface);
}

.logs-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 14px;
  padding: 12px 18px;
  border-bottom: 1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
}

.logs-filters {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}

.logs-toolbar-divider {
  width: 1px;
  height: 18px;
  margin: 0 2px;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.logs-filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 12px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 12.5px;
  font-weight: 550;
  cursor: pointer;
  transition:
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    color var(--md-duration-short) var(--md-ease-emphasized),
    border-color var(--md-duration-short) var(--md-ease-emphasized);
}

.logs-filter-count {
  font-size: 11px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
}

.logs-filter-pill.is-selected {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.logs-filter-pill.is-selected .logs-filter-count {
  opacity: 1;
}

.logs-filter-pill.is-diagnostic-toggle.is-selected {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.logs-filter-pill.is-warning.has-alert:not(.is-selected) {
  color: var(--md-tertiary);
  border-color: color-mix(in oklab, var(--md-tertiary) 28%, transparent);
}

.logs-filter-pill.is-warning.is-selected {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.logs-filter-pill.is-error.has-alert:not(.is-selected) {
  color: var(--md-error);
  border-color: color-mix(in oklab, var(--md-error) 30%, transparent);
}

.logs-filter-pill.is-error.is-selected {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.logs-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-left: auto;
  min-width: 0;
}

.logs-search-box {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 224px;
  height: 36px;
  padding: 0 8px 0 12px;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  transition: background-color var(--md-duration-short) var(--md-ease-emphasized);
}

.logs-search-box:focus-within {
  background: color-mix(in oklab, var(--md-primary) 7%, var(--md-surface-low));
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-primary) 42%, transparent);
}

.logs-search-icon {
  flex: none;
  opacity: 0.72;
}

.logs-search-box input {
  flex: 1;
  min-width: 0;
  height: 100%;
  border: 0;
  outline: 0;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 12.5px;
}

.logs-search-box input::placeholder {
  color: color-mix(in oklab, var(--md-on-surface-variant) 68%, transparent);
}

.logs-search-shortcut {
  flex: none;
  padding: 1px 5px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  border-radius: 5px;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  line-height: 1.4;
  opacity: 0.72;
}

.logs-search-clear {
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.logs-action-buttons {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}

.logs-tool-icon-btn,
.logs-clear-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  min-width: 36px;
  height: 36px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  transition:
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    color var(--md-duration-short) var(--md-ease-emphasized);
}

.logs-tool-icon-btn.is-copied {
  color: var(--md-primary);
}

.logs-clear-btn {
  color: var(--md-error);
}

.logs-clear-btn.is-armed {
  padding: 0 12px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.logs-tool-icon-btn:disabled,
.logs-clear-btn:disabled {
  opacity: 0.36;
  cursor: default;
}

.logs-feedback {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 18px;
  border-bottom: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  background: color-mix(in oklab, var(--md-primary-container) 45%, var(--md-surface));
  color: var(--md-on-primary-container);
  font-size: 12px;
  font-weight: 500;
}

/* 稳定高度的主体区域：无论有日志还是空态都保持一致，切换筛选绝不跳动 */
.logs-body {
  position: relative;
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.logs-stream {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
}

@media (min-width: 900px) {
  .logs-stream {
    scrollbar-width: none;
    -ms-overflow-style: none;
  }

  .logs-stream::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
}

.logs-day-head {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 7px 18px;
  background: var(--md-surface-low);
  border-bottom: 1px solid color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.01em;
}

.logs-day-group + .logs-day-group .logs-day-head {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.logs-day-count {
  font-variant-numeric: tabular-nums;
  opacity: 0.8;
}

.logs-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.logs-row {
  position: relative;
  display: grid;
  grid-template-columns: 64px 44px minmax(0, 1fr) auto 28px;
  align-items: start;
  gap: 10px;
  padding: 10px 16px 10px 18px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  transition: background-color 120ms ease;
}

.logs-list > .logs-row:first-child {
  border-top: 0;
}

.logs-row.is-error {
  box-shadow: inset 3px 0 0 var(--md-error);
  background: color-mix(in oklab, var(--md-error-container) 16%, transparent);
}

.logs-row.is-warning {
  box-shadow: inset 3px 0 0 var(--md-tertiary);
}

.logs-row-time {
  padding-top: 2px;
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  line-height: 1.5;
  white-space: nowrap;
}

.logs-level-tag {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 38px;
  padding: 2px 7px;
  margin-top: 1px;
  border-radius: 6px;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.45;
  white-space: nowrap;
}

.logs-level-tag.is-info {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.logs-level-tag.is-warning {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.logs-level-tag.is-error {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.logs-row-main {
  min-width: 0;
  overflow-wrap: anywhere;
}

.logs-row-message-line {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.logs-row-message {
  margin: 0;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 450;
  line-height: 1.55;
}

.logs-row.is-error .logs-row-message {
  font-weight: 550;
}

.logs-repeat-badge {
  flex: none;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 10.5px;
  font-weight: 650;
  font-variant-numeric: tabular-nums;
  line-height: 1.65;
}

.logs-highlight {
  padding: 0 2px;
  border-radius: 3px;
  background: color-mix(in oklab, var(--md-primary-container) 90%, transparent);
  color: var(--md-on-primary-container);
}

.logs-source-chip {
  justify-self: end;
  margin-top: 2px;
  padding: 1px 7px;
  border-radius: 6px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.5;
  white-space: nowrap;
}

.logs-row-detail {
  margin-top: 4px;
  color: var(--md-primary);
  font-size: 11.5px;
}

.logs-row-detail summary {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 28px;
  padding: 0 4px 0 0;
  cursor: pointer;
  list-style: none;
  font-weight: 550;
}

.logs-row-detail summary::-webkit-details-marker {
  display: none;
}

.logs-row-detail summary .md3-icon {
  transition: transform 160ms var(--md-ease-emphasized);
}

.logs-row-detail[open] summary .md3-icon {
  transform: rotate(180deg);
}

.logs-row-detail pre {
  max-height: 220px;
  overflow: auto;
  margin: 6px 0 2px;
  padding: 10px 12px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  border-radius: 12px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
}

.logs-row-copy {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  margin-top: -1px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
  opacity: 0;
  transition: opacity 120ms ease, background-color 120ms ease, color 120ms ease;
}

.logs-row-copy.is-copied {
  opacity: 1;
  color: var(--md-primary);
}

.logs-row-copy:focus-visible,
.logs-row:focus-within .logs-row-copy {
  opacity: 1;
}

/* 空状态：填满主体区居中显示 */
.logs-empty {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 28px 20px;
  text-align: center;
}

.logs-empty-icon {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  border-radius: 14px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
}

.logs-empty-copy b {
  display: block;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.logs-empty-copy p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.logs-reset-btn {
  min-height: 34px;
  margin-top: 2px;
  padding: 0 14px;
  border: 0;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}

/* 底部状态栏 */
.logs-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-height: 40px;
  padding: 6px 18px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
}

.logs-footer-summary {
  font-variant-numeric: tabular-nums;
}

.logs-footer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
}

.logs-footer-chip,
.logs-top-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 11.5px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.logs-footer-chip.is-active {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.logs-top-btn {
  padding-left: 8px;
  color: var(--md-primary);
}

.logs-top-icon {
  transform: rotate(180deg);
}

/* 交互与焦点态 */
.logs-settings button:focus-visible,
.logs-settings summary:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .logs-filter-pill:not(.is-selected):hover {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
  }

  .logs-tool-icon-btn:not(:disabled):hover,
  .logs-clear-btn:not(:disabled):not(.is-armed):hover,
  .logs-search-clear:hover,
  .logs-row-copy:hover,
  .logs-footer-chip:not(.is-active):hover,
  .logs-top-btn:hover {
    background: var(--md-surface-high);
  }

  .logs-row:hover {
    background: color-mix(in oklab, var(--md-primary) 4%, transparent);
  }

  .logs-row.is-error:hover {
    background: color-mix(in oklab, var(--md-error-container) 24%, transparent);
  }

  .logs-row:hover .logs-row-copy {
    opacity: 1;
  }
}

@media (hover: none) {
  .logs-row-copy {
    opacity: 0.72;
  }

  .logs-search-shortcut {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .logs-status-dot.is-active {
    animation: none;
  }

  .logs-filter-pill,
  .logs-search-box,
  .logs-tool-icon-btn,
  .logs-clear-btn,
  .logs-row,
  .logs-row-copy,
  .logs-row-detail summary .md3-icon,
  .logs-footer-chip,
  .logs-top-btn {
    transition: none;
  }
}

/* 窄屏与移动端适配 */
@container settings (max-width: 699px) {
  .logs-control-card {
    padding: 12px 16px;
    border-radius: 20px;
  }

  .logs-control-cluster {
    width: 100%;
    margin-left: 0;
    justify-content: space-between;
    padding-top: 8px;
    border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  }

  .logs-control-divider,
  .logs-toolbar-divider,
  .logs-search-shortcut {
    display: none;
  }

  .logs-panel {
    border-radius: 20px;
  }

  .logs-toolbar {
    padding: 12px 14px;
  }

  .logs-tools {
    width: 100%;
    margin-left: 0;
  }

  .logs-search-box {
    flex: 1;
    width: auto;
    height: 40px;
  }

  .logs-tool-icon-btn,
  .logs-clear-btn {
    min-width: 40px;
    height: 40px;
  }

  .logs-filter-pill {
    min-height: 36px;
  }

  .logs-day-head {
    padding: 7px 14px;
  }

  .logs-row {
    grid-template-columns: auto minmax(0, 1fr) 32px;
    gap: 4px 8px;
    padding: 10px 12px 10px 14px;
  }

  .logs-level-tag {
    grid-column: 1;
    grid-row: 1;
  }

  .logs-row-main {
    grid-column: 2;
    grid-row: 1;
  }

  .logs-row-copy {
    grid-column: 3;
    grid-row: 1;
    width: 32px;
    height: 32px;
  }

  .logs-row-time {
    grid-column: 1;
    grid-row: 2;
    padding-top: 0;
    font-size: 11px;
  }

  .logs-source-chip {
    grid-column: 2 / -1;
    grid-row: 2;
    justify-self: start;
    margin-top: 0;
  }

  .logs-footer {
    padding: 6px 14px;
  }
}
</style>
