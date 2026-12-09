/* ============================================================================
   HOMURA · 导入进度 Store
   ----------------------------------------------------------------------------
   导入任务按数量推进；字节只用于展示已读取体积，不参与百分比计算。
   取消只关闭调度门闩，已经开始的解析 / 提交会正常收尾。
   ========================================================================== */

import { t } from '../composables/useI18n.ts';
import { computed, ref, shallowRef } from 'vue';
import { defineStore } from 'pinia';

export const IMPORT_PHASE_LABELS = Object.freeze({
  read: '读取',
  parse: '解析',
  cover: '生成封面',
  save: '保存',
  confirm: '等待确认'
});

export const IMPORT_PHASE_PROGRESS: Readonly<Record<string, number>> = Object.freeze({
  read: 0.25,
  parse: 0.58,
  cover: 0.8,
  confirm: 0.86,
  save: 0.92
});

export const IMPORT_SPRINT_FULL_MS = 520;
export const IMPORT_SPRINT_MIN_MS = 280;
export const IMPORT_COMPLETE_HOLD_MS = 110;

export function importRunningTargetFill({ total = 0, done = 0, phase = 'read', elapsedMs = 0 } = {}) {
  if (total <= 0) return 0;
  const base = Math.max(0, done) / total;
  const sub = IMPORT_PHASE_PROGRESS[phase] ?? IMPORT_PHASE_PROGRESS.read;
  // 即使停在同一阶段，也给微小的渐近爬升，避免进度条显得僵住。
  const trickle = Math.min(0.06, Math.max(0, elapsedMs) / 18000);
  return Math.min(0.98, base + Math.min(0.96, sub + trickle) / total);
}

export function importSprintDuration(fromFill: number) {
  const remaining = Math.max(0, Math.min(1, 1 - (Number(fromFill) || 0)));
  return Math.max(IMPORT_SPRINT_MIN_MS, Math.round(IMPORT_SPRINT_FULL_MS * remaining));
}

export function importPercent({ status = 'idle', total = 0, done = 0 } = {}) {
  if (status === 'idle' || total <= 0) return 0;
  if (status === 'running') return Math.min(99, Math.max(0, Math.floor((done / total) * 100)));
  if (done >= total) return 100;
  return Math.min(99, Math.max(0, Math.floor((done / total) * 100)));
}

// 并发池会同时推进多本，ETA 必须按「整批已用时间 / 已完成数」算吞吐，
// 不能拿单本耗时乘剩余数量，否则桌面 4 并发会把时间估成 4 倍。
export function estimateImportEtaSeconds({ total = 0, done = 0, elapsedMs = 0 } = {}) {
  if (done < 2 || done >= total) return null;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const perTaskMs = elapsedMs / done;
  return Math.max(1, Math.round((perTaskMs * (total - done)) / 1000));
}

export function formatEta(seconds: number | null) {
  if (seconds === null || !Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return t('约 {0} 秒', { 0: Math.round(seconds) });
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return rest ? t('约 {0} 分 {1} 秒', { 0: minutes, 1: rest }) : t('约 {0} 分钟', { 0: minutes });
}

export function formatImportBytes(bytes: number) {
  const value = Number(bytes) || 0;
  if (value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let amount = value;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index++;
  }
  const digits = index === 0 ? 0 : amount >= 100 ? 0 : index >= 3 ? 2 : 1;
  return `${amount.toFixed(digits)} ${units[index]}`;
}

export function importPhaseLabel(phase: string) {
  return t((IMPORT_PHASE_LABELS as Record<string, string>)[phase] || IMPORT_PHASE_LABELS.read);
}

const NON_RETRYABLE_ERROR_CODES = new Set(['NATIVE_SECURITY_LIMIT', 'NATIVE_LIMIT_EXCEEDED']);
const NON_RETRYABLE_REASON_RE = /^(?:NATIVE_SECURITY_LIMIT|NATIVE_LIMIT_EXCEEDED)(?:\s*:|$)|不支持的导入文件格式|文件不是有效的 EPUB 压缩包|文件受密码或 DRM 保护|文件触发原生安全限制|文件超出原生解析限额|单个(?:压缩包|导入文件)超过 \d+ GiB|图片目录为空|图片分组缺失|end of central directory|not a zip|invalid zip|password|encrypted|drm/i;

function stripNativeErrorPrefix(text: string) {
  return text.replace(/^NATIVE_[A-Z0-9_]+:\s*/, '').trim();
}

export function isImportFailureRetryable(error: unknown, reason = '') {
  if (error && typeof error === 'object') {
    const err = error as { code?: string; message?: string };
    if (err.code && NON_RETRYABLE_ERROR_CODES.has(err.code)) return false;
    if (err.message && NON_RETRYABLE_REASON_RE.test(err.message)) return false;
  } else if (typeof error === 'string' && NON_RETRYABLE_REASON_RE.test(error)) {
    return false;
  }
  if (reason && NON_RETRYABLE_REASON_RE.test(reason)) return false;
  return true;
}

export function importFailureReason(error: unknown) {
  if (!error) return t('无法读取这个文件');
  if (typeof error === 'string') return stripNativeErrorPrefix(error) || t('无法读取这个文件');
  const err = error as { code?: string; message?: string; name?: string };
  if (err.code === 'NATIVE_SECURITY_LIMIT') return t('文件触发原生安全限制');
  if (err.code === 'NATIVE_LIMIT_EXCEEDED') {
    const fileLimit = err.message?.match(/单个(?:压缩包|导入文件)超过 \d+ GiB/)?.[0];
    return fileLimit || t('文件超出原生解析限额');
  }
  const message = stripNativeErrorPrefix(err.message || err.name || '');
  if (/end of central directory|not a zip|invalid zip/i.test(message)) return t('文件不是有效的 EPUB 压缩包');
  if (/password|encrypted|drm/i.test(message)) return t('文件受密码或 DRM 保护');
  if (err.code === 'NATIVE_INVALID_DATA') return message || t('无法读取导入的文件内容');
  return message ? t(message) : t('无法读取这个文件');
}

function normalizeRetryFiles(files: FileList | File[] | null) {
  if (!files) return [];
  return Array.from(files).filter(Boolean);
}

export const useImportProgressStore = defineStore('importProgress', () => {
  const status = ref('idle');
  const total = ref(0);
  const done = ref(0);
  const bytesTotal = ref(0);
  const bytesDone = ref(0);
  const phase = ref('read');
  const currentName = ref('');
  const saved = ref(0);
  const pending = ref(0);
  const skipped = ref(0);
  const failed = ref(0);
  const failures = ref<{ name: string; reason: string; kind: string }[]>([]);
  const failureEntries = shallowRef<{ order: number; seq: number; item: { name: string; reason: string; kind: string }; files: File[] }[]>([]);
  let failureSeq = 0;
  const retryItems = ref<{ order: number; name: string; status: 'queued' | 'running' | 'saved' | 'skipped' | 'failed'; reason: string }[]>([]);
  const targetLabel = ref(t('全部作品'));
  const targetId = ref('');
  const startedAt = ref(0);
  const finishedAt = ref(0);
  const expanded = ref(false);
  const cancelRequested = ref(false);
  const retryFiles = shallowRef<File[]>([]);
  const retryCount = ref(0);

  const isRunning = computed(() => status.value === 'running');
  const percent = computed(() => importPercent({
    status: status.value,
    total: total.value,
    done: done.value
  }));
  const etaSeconds = computed(() => estimateImportEtaSeconds({
    total: total.value,
    done: done.value,
    elapsedMs: startedAt.value ? Date.now() - startedAt.value : 0
  }));
  const etaLabel = computed(() => formatEta(etaSeconds.value));
  const hasFailures = computed(() => failures.value.length > 0);
  const canRetry = computed(() => hasFailures.value && retryFiles.value.length > 0);
  const isAutoDismissable = computed(() => (
    status.value === 'done'
    && !hasFailures.value
    && !cancelRequested.value
  ));

  function updateRetryItem(order: number | undefined, nextStatus: 'queued' | 'running' | 'saved' | 'skipped' | 'failed', reason?: string) {
    if (typeof order !== 'number' || !retryItems.value.length) return;
    const index = retryItems.value.findIndex(item => item.order === order);
    if (index === -1) return;
    const current = retryItems.value[index];
    const next = retryItems.value.slice();
    next[index] = {
      ...current,
      status: nextStatus,
      reason: typeof reason === 'string' ? reason : current.reason
    };
    retryItems.value = next;
  }

  function begin(options: Record<string, any> = {}) {
    const previousFailures = options.retry ? failures.value.slice() : [];
    status.value = 'running';
    total.value = Math.max(0, Number(options.total) || 0);
    done.value = 0;
    bytesTotal.value = Math.max(0, Number(options.bytesTotal) || 0);
    bytesDone.value = 0;
    phase.value = 'read';
    currentName.value = '';
    saved.value = 0;
    // total 已排除预检时跳过的作品。解析完成后，卡位仍保留到保存或失败。
    pending.value = total.value;
    skipped.value = Math.max(0, Number(options.skipped) || 0);
    failed.value = 0;
    failures.value = [];
    failureEntries.value = [];
    failureSeq = 0;
    if (options.retry) {
      const incoming = Array.isArray(options.retryItems) ? options.retryItems : [];
      retryItems.value = incoming.length
        ? incoming.map((item: { order?: number; name?: string }, idx: number) => ({
          order: typeof item.order === 'number' ? item.order : idx,
          name: item.name || t('未命名文件'),
          status: 'queued' as const,
          reason: ''
        }))
        : previousFailures.map((item, idx) => ({
          order: idx,
          name: item.name || t('未命名文件'),
          status: 'queued' as const,
          reason: ''
        }));
    } else {
      retryItems.value = [];
    }
    targetLabel.value = options.targetLabel || t('全部作品');
    targetId.value = options.targetId || '';
    startedAt.value = Date.now();
    finishedAt.value = 0;
    expanded.value = options.expanded !== false;
    cancelRequested.value = false;
    retryFiles.value = [];
    retryCount.value = options.retry ? retryCount.value + 1 : 0;
  }

  function taskStarted(task: unknown, name = '') {
    if (status.value !== 'running') return;
    if (name) currentName.value = name;
    const order = (task as { order?: number } | null | undefined)?.order;
    updateRetryItem(order, 'running', '');
  }

  function taskSettled(_task: unknown, bytes = 0) {
    if (status.value !== 'running') return;
    done.value = Math.min(total.value, done.value + 1);
    bytesDone.value = Math.min(bytesTotal.value, bytesDone.value + Math.max(0, Number(bytes) || 0));
  }

  function setPhase(nextPhase: string) {
    if (status.value !== 'running' || !(IMPORT_PHASE_LABELS as Record<string, string>)[nextPhase]) return;
    phase.value = nextPhase;
  }

  function setCurrentName(name: string) {
    if (status.value !== 'running') return;
    currentName.value = name || '';
  }

  function addSaved(count = 1, order?: number) {
    const settled = Math.max(0, Number(count) || 0);
    saved.value += settled;
    pending.value = Math.max(0, pending.value - settled);
    updateRetryItem(order, 'saved', '');
  }

  function addSkipped(count = 1, order?: number) {
    const settled = Math.max(0, Number(count) || 0);
    skipped.value += settled;
    pending.value = Math.max(0, pending.value - settled);
    updateRetryItem(order, 'skipped', '');
  }

  function recordFailure({ name = '', reason = t('无法读取这个文件'), kind = '', files = null, order, retryable }: { name?: string; reason?: string; kind?: string; files?: FileList | File[] | null; order?: number; retryable?: boolean } = {}) {
    if (status.value !== 'running') return;
    const normalizedReason = reason || t('无法读取这个文件');
    const allowRetry = typeof retryable === 'boolean' ? retryable : isImportFailureRetryable(null, normalizedReason);
    const seq = failureSeq++;
    const nextEntries = [...failureEntries.value, {
      order: typeof order === 'number' ? order : Number.MAX_SAFE_INTEGER,
      seq,
      item: {
        name: name || currentName.value || t('未命名文件'),
        reason: normalizedReason,
        kind
      },
      files: allowRetry ? normalizeRetryFiles(files) : []
    }].sort((a, b) => (a.order - b.order) || (a.seq - b.seq));
    failureEntries.value = nextEntries;
    failures.value = nextEntries.map(entry => entry.item);
    failed.value++;
    pending.value = Math.max(0, pending.value - 1);
    retryFiles.value = nextEntries.flatMap(entry => entry.files);
    updateRetryItem(order, 'failed', normalizedReason);
  }

  function requestCancel() {
    if (status.value !== 'running' || cancelRequested.value) return;
    cancelRequested.value = true;
  }

  function finish(nextStatus = '') {
    if (status.value !== 'running') return;
    pending.value = 0;
    status.value = nextStatus === 'cancelled' || cancelRequested.value ? 'cancelled' : 'done';
    finishedAt.value = Date.now();
    currentName.value = '';
    expanded.value = true;
  }

  function toggleExpanded(nextValue: boolean | undefined) {
    if (status.value === 'idle') return;
    expanded.value = typeof nextValue === 'boolean' ? nextValue : !expanded.value;
  }

  function dismiss() {
    if (status.value === 'running') return;
    status.value = 'idle';
    total.value = 0;
    done.value = 0;
    bytesTotal.value = 0;
    bytesDone.value = 0;
    phase.value = 'read';
    currentName.value = '';
    saved.value = 0;
    pending.value = 0;
    skipped.value = 0;
    failed.value = 0;
    failures.value = [];
    failureEntries.value = [];
    failureSeq = 0;
    retryItems.value = [];
    targetLabel.value = t('全部作品');
    targetId.value = '';
    startedAt.value = 0;
    finishedAt.value = 0;
    expanded.value = false;
    cancelRequested.value = false;
    retryFiles.value = [];
    retryCount.value = 0;
  }

  return {
    status,
    total,
    done,
    bytesTotal,
    bytesDone,
    phase,
    currentName,
    saved,
    pending,
    skipped,
    failed,
    failures,
    retryItems,
    targetLabel,
    targetId,
    startedAt,
    finishedAt,
    expanded,
    cancelRequested,
    retryFiles,
    retryCount,
    isRunning,
    percent,
    etaSeconds,
    etaLabel,
    hasFailures,
    canRetry,
    isAutoDismissable,
    begin,
    taskStarted,
    taskSettled,
    setPhase,
    setCurrentName,
    addSaved,
    addSkipped,
    recordFailure,
    requestCancel,
    finish,
    toggleExpanded,
    dismiss
  };
});
