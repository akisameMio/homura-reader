<template>
  <section ref="panelRef" class="import-progress-content" :class="{ 'is-island': desktop, 'is-all-failed': isAllFailed, 'has-failures': showFailureState }" tabindex="-1">
    <div v-if="display.total > 0" class="md-mobile-sheet-card is-padded">
      <div class="import-overview mobile-import-overview">
        <div class="import-count"><b>{{ shownDone }}<span> / {{ display.total }}</span></b><small>{{ t('部作品已处理') }}</small></div>
        <div class="import-percent">
          <b>{{ shownPercent }}%</b>
          <Transition name="import-copy-swap" mode="out-in">
            <span :key="statusMetaKey">{{ statusMeta }}</span>
          </Transition>
        </div>
      </div>
      <div class="import-track" :class="{ 'is-flowing': shimmerActive, 'is-shimmer-alive': effectiveRunning, 'is-partial-failed': isPartialFailed }" :style="trackStyle" role="progressbar"
        :aria-label="t('导入进度')" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="shownPercent">
        <i :style="{ '--import-fill': String(visualFill) }"></i>
      </div>
    </div>
    <Transition name="import-block-swap" mode="out-in">
      <div v-if="isRetryingInPlace" key="retrying" class="import-status-block">
        <p class="md-mobile-sheet-label">{{ t('正在重试 · {0} 本', { 0: display.retryItems.length }) }}</p>
        <div class="md-mobile-sheet-card import-retry-card">
          <div
            v-for="item in display.retryItems"
            :key="item.order"
            class="md-mobile-sheet-row import-retry-row"
            :class="{
              'is-running': item.status === 'running',
              'is-done': item.status === 'saved' || item.status === 'skipped',
              'is-queued': item.status === 'queued',
              'is-failed': item.status === 'failed'
            }"
          >
            <span
              class="md-mobile-sheet-icon"
              :class="{
                'is-accent': item.status === 'running',
                'is-done': item.status === 'saved',
                'is-danger': item.status === 'failed',
                'is-retrying': item.status === 'running'
              }"
            >
              <MdIcon :name="retryItemIcon(item.status)" />
            </span>
            <span class="md-mobile-sheet-copy">
              <b class="import-retry-name" :title="item.name">{{ item.name }}</b>
              <small>{{ retryItemDetail(item) }}</small>
            </span>
            <span v-if="item.status === 'running'" class="import-phase-pill">{{ shownPhaseLabel }}</span>
          </div>
        </div>
      </div>
      <div v-else-if="showFailureState" key="failures" class="import-status-block">
        <p class="md-mobile-sheet-label">{{ t('未导入 · {0} 本', { 0: display.failed }) }}</p>
        <div class="md-mobile-sheet-card" :class="{ 'is-retry-feedback': retryFeedback }">
          <div v-for="(failure, index) in display.failures" :key="`${failure.name}-${index}`" class="md-mobile-sheet-row">
            <span class="md-mobile-sheet-icon is-danger"><MdIcon name="warning" /></span>
            <span class="md-mobile-sheet-copy"><b class="import-failure-name" :title="failure.name">{{ failure.name }}</b><small>{{ t(failure.reason) }}</small></span>
          </div>
        </div>
      </div>
    </Transition>
    <div class="md-mobile-sheet-card">
      <Transition name="import-row-swap" mode="out-in">
        <div v-if="effectiveRunning && !isRetryingInPlace" key="running-file" class="import-card-slot">
          <div class="md-mobile-sheet-row">
            <span class="md-mobile-sheet-icon is-accent"><MdIcon name="upload_file" /></span>
            <span class="md-mobile-sheet-copy">
              <b class="import-current-name" :title="shownCurrentName || undefined">{{ formattedCurrentName || t('准备下一本…') }}</b>
              <small>{{ t('当前文件') }}</small>
            </span>
            <span class="import-phase-pill">{{ shownPhaseLabel }}</span>
          </div>
        </div>
        <div v-else-if="!effectiveRunning && !isAllFailed" key="result-summary" class="import-card-slot">
          <div class="md-mobile-sheet-row">
            <span class="md-mobile-sheet-icon" :class="{ 'is-accent': display.saved > 0 }"><MdIcon :name="display.saved > 0 ? 'check' : 'remove'" /></span>
            <span class="md-mobile-sheet-copy"><b>{{ t('已添加 {0} 本', { 0: display.saved }) }}</b></span>
          </div>
          <div v-if="display.skipped > 0" class="md-mobile-sheet-row">
            <span class="md-mobile-sheet-icon"><MdIcon name="remove" /></span>
            <span class="md-mobile-sheet-copy"><b>{{ t('跳过 {0} 本', { 0: display.skipped }) }}</b><small>{{ t('同名或重复内容没有导入') }}</small></span>
          </div>
        </div>
      </Transition>
      <div class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon"><MdIcon name="folder_open" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ display.targetLabel }}</b><small>{{ bytesLabel }}</small></span>
      </div>
    </div>
    <span class="sr-only" aria-live="polite">{{ liveMessage }}</span>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch, type PropType } from 'vue';
import {
  useImportProgressStore,
  importPhaseLabel,
  formatImportBytes,
  importRunningTargetFill,
  importSprintDuration,
  IMPORT_COMPLETE_HOLD_MS
} from '../stores/importProgress.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';

export interface ImportProgressSource {
  status: string;
  expanded: boolean;
  total: number;
  done: number;
  percent: number;
  bytesTotal: number;
  bytesDone: number;
  currentName: string;
  phase: string;
  saved: number;
  skipped: number;
  failed: number;
  failures: { name: string; reason: string; kind: string }[];
  retryItems: { order: number; name: string; status: 'queued' | 'running' | 'saved' | 'skipped' | 'failed'; reason: string }[];
  targetLabel: string;
  startedAt: number;
  finishedAt: number;
  cancelRequested: boolean;
  isRunning: boolean;
  etaLabel: string;
  hasFailures: boolean;
  canRetry: boolean;
  retryCount: number;
  requestCancel: () => void;
}

const { t } = useI18n();

const props = defineProps({
  desktop: { type: Boolean, default: false },
  source: { type: Object as PropType<ImportProgressSource | null>, default: null }
});
const emit = defineEmits(['retry', 'close']);

const store = useImportProgressStore();
const activeStore = () => props.source ?? store;
const panelRef = shallowRef<HTMLElement | null>(null);
function readProgress() {
  const s = activeStore();
  return {
    status: s.status,
    total: s.total,
    done: s.done,
    percent: s.percent,
    bytesTotal: s.bytesTotal,
    bytesDone: s.bytesDone,
    currentName: s.currentName,
    phase: s.phase,
    saved: s.saved,
    skipped: s.skipped,
    failed: s.failed,
    failures: s.failures,
    retryItems: s.retryItems,
    targetLabel: s.targetLabel,
    startedAt: s.startedAt,
    finishedAt: s.finishedAt,
    cancelRequested: s.cancelRequested,
    isRunning: s.isRunning,
    etaLabel: s.etaLabel,
    hasFailures: s.hasFailures,
    canRetry: s.canRetry,
    retryCount: s.retryCount
  };
}
const display = computed<ReturnType<typeof readProgress>>(previous => {
  const s = activeStore();
  return previous && (!s.expanded || s.status === 'idle') ? previous : readProgress();
});

// 统一走 0% → 100% 确定进度动画；即使导入很快完成，也先顺滑跑满 100% 再切到结果态。
const visualFill = ref(0);
const completing = ref(false);
let fillFrame = 0;
let holdTimer = 0;
let lastTickAt = 0;
let runStartedAt = 0;
let sprintFrom = 0;
let sprintStartAt = 0;
let sprintDurationMs = 0;
let sprintTarget = 1;

function stopFillMotion() {
  cancelAnimationFrame(fillFrame);
  fillFrame = 0;
  window.clearTimeout(holdTimer);
  holdTimer = 0;
}

function tickFill(now: number) {
  fillFrame = 0;
  if (completing.value) {
    const elapsed = Math.max(0, now - sprintStartAt);
    const progress = sprintDurationMs > 0 ? Math.min(1, elapsed / sprintDurationMs) : 1;
    const eased = 1 - Math.pow(1 - progress, 3);
    visualFill.value = sprintFrom + (sprintTarget - sprintFrom) * eased;
    if (progress < 1) {
      fillFrame = requestAnimationFrame(tickFill);
    } else {
      visualFill.value = sprintTarget;
      holdTimer = window.setTimeout(() => {
        holdTimer = 0;
        completing.value = false;
      }, IMPORT_COMPLETE_HOLD_MS);
    }
    return;
  }
  if (display.value.status !== 'running' || display.value.total <= 0) return;
  const dt = Math.min(0.08, Math.max(0, (now - lastTickAt) / 1000));
  lastTickAt = now;
  const target = importRunningTargetFill({
    total: display.value.total,
    done: display.value.done,
    phase: display.value.phase,
    elapsedMs: now - runStartedAt
  });
  if (target > visualFill.value) {
    visualFill.value = Math.min(target, visualFill.value + (target - visualFill.value) * (1 - Math.exp(-7.5 * dt)));
  }
  fillFrame = requestAnimationFrame(tickFill);
}

function startRunningMotion() {
  stopFillMotion();
  completing.value = false;
  visualFill.value = 0;
  runStartedAt = lastTickAt = performance.now();
  if (prefersReducedMotion()) {
    visualFill.value = importRunningTargetFill({
      total: display.value.total,
      done: display.value.done,
      phase: display.value.phase
    });
    return;
  }
  fillFrame = requestAnimationFrame(tickFill);
}

function startCompleteSprint(target: number) {
  stopFillMotion();
  if (prefersReducedMotion() || visualFill.value >= target - 0.005) {
    visualFill.value = target;
    completing.value = false;
    return;
  }
  completing.value = true;
  sprintFrom = visualFill.value;
  sprintTarget = target;
  sprintStartAt = performance.now();
  sprintDurationMs = importSprintDuration(sprintFrom);
  fillFrame = requestAnimationFrame(tickFill);
}

watch(
  () => [display.value.startedAt, display.value.status, display.value.total, display.value.done, display.value.percent, display.value.phase] as const,
  ([startedAt, status, total, done, percent, phase], previous) => {
    const prevStart = previous?.[0];
    const prevStatus = previous?.[1];
    if (status === 'running') {
      if (startedAt !== prevStart || prevStatus !== 'running') {
        startRunningMotion();
        return;
      }
      if (prefersReducedMotion()) {
        visualFill.value = Math.max(visualFill.value, importRunningTargetFill({ total, done, phase }));
      } else if (!fillFrame) {
        lastTickAt = performance.now();
        fillFrame = requestAnimationFrame(tickFill);
      }
      return;
    }
    const finalTarget = total > 0 ? Math.max(0, Math.min(1, percent / 100)) : 0;
    const hadSuccess = display.value.saved > 0 || display.value.skipped > 0;
    if (status === 'done' && prevStatus === 'running' && startedAt === prevStart && finalTarget > 0 && hadSuccess) {
      startCompleteSprint(finalTarget);
      return;
    }
    stopFillMotion();
    completing.value = false;
    visualFill.value = finalTarget;
  },
  { immediate: true }
);

const effectiveRunning = computed(() => display.value.isRunning || completing.value);
const shimmerActive = computed(() => effectiveRunning.value && !(completing.value && visualFill.value >= 0.995));
const displayStatus = computed(() => (completing.value ? 'running' : display.value.status));
const shownPercent = computed(() => {
  if (effectiveRunning.value) return Math.min(100, Math.max(0, Math.round(visualFill.value * 100)));
  return display.value.percent;
});
const shownDone = computed(() => {
  if (completing.value) return visualFill.value >= 0.995 ? display.value.total : Math.min(display.value.done, Math.max(0, display.value.total - 1));
  return display.value.done;
});
const retryFeedback = ref(false);
let retryFeedbackTimer = 0;
let retryFeedbackFrame = 0;
function clearRetryFeedbackTimers() {
  window.clearTimeout(retryFeedbackTimer);
  cancelAnimationFrame(retryFeedbackFrame);
  retryFeedbackTimer = 0;
  retryFeedbackFrame = 0;
}
watch(
  () => [display.value.status, display.value.finishedAt, display.value.retryCount, display.value.hasFailures] as const,
  ([status, finishedAt, retryCount, hasFailures], previous) => {
    if (status !== 'done' || !hasFailures || retryCount <= 0 || finishedAt <= 0 || finishedAt === previous?.[1]) {
      if (status === 'running') {
        clearRetryFeedbackTimers();
        retryFeedback.value = false;
      }
      return;
    }
    clearRetryFeedbackTimers();
    retryFeedback.value = false;
    retryFeedbackFrame = requestAnimationFrame(() => {
      retryFeedback.value = true;
      retryFeedbackTimer = window.setTimeout(() => { retryFeedback.value = false; }, 1800);
    });
  }
);
const shownCurrentName = ref(display.value.currentName);
const shownPhase = ref(display.value.phase);
let currentThrottleTimer = 0;
let lastCurrentPaintAt = -Infinity;
function clearCurrentThrottleTimer() {
  window.clearTimeout(currentThrottleTimer);
  currentThrottleTimer = 0;
}
watch(
  () => [displayStatus.value, display.value.currentName, display.value.phase, display.value.startedAt] as const,
  ([status, name, phase, startedAt], previous) => {
    if (status !== 'running') {
      clearCurrentThrottleTimer();
      lastCurrentPaintAt = -Infinity;
      shownCurrentName.value = name;
      shownPhase.value = phase;
      return;
    }
    // 冲刺收尾期间保留最后一条文件名，避免切到“准备下一本…”。
    if (completing.value && !name) return;
    const elapsed = performance.now() - lastCurrentPaintAt;
    const apply = () => {
      clearCurrentThrottleTimer();
      lastCurrentPaintAt = performance.now();
      if (display.value.currentName || !completing.value) shownCurrentName.value = display.value.currentName;
      shownPhase.value = display.value.phase;
    };
    if (startedAt !== previous?.[3] || !shownCurrentName.value || elapsed >= 280) {
      apply();
      return;
    }
    clearCurrentThrottleTimer();
    currentThrottleTimer = window.setTimeout(apply, 280 - elapsed);
  },
  { immediate: true }
);
function formatDisplayFileName(raw: string) {
  const text = String(raw || '').trim();
  if (!text) return '';
  const stripped = text
    .replace(/^(?:\[[^\]]+\]|【[^】]+】|\s)+/g, '')
    .replace(/^(?:zht|chs|cht|jpn|eng)[_-]+/i, '')
    .replace(/\.+(卷|话|章|第)/g, ' · $1')
    .trim();
  return stripped || text;
}
const formattedCurrentName = computed(() => formatDisplayFileName(shownCurrentName.value));

onBeforeUnmount(() => {
  stopFillMotion();
  clearRetryFeedbackTimers();
  clearCurrentThrottleTimer();
});


const phaseLabel = computed(() => (
  completing.value ? importPhaseLabel('save') : importPhaseLabel(display.value.phase)
));
const shownPhaseLabel = computed(() => (
  completing.value ? phaseLabel.value : importPhaseLabel(shownPhase.value)
));
const shownBytesDone = computed(() => {
  if (completing.value && display.value.bytesTotal > 0) {
    return Math.max(display.value.bytesDone, Math.round(display.value.bytesTotal * visualFill.value));
  }
  return display.value.bytesDone;
});
const bytesLabel = computed(() => (
  display.value.bytesTotal > 0
    ? `${formatImportBytes(shownBytesDone.value)} / ${formatImportBytes(display.value.bytesTotal)}`
    : formatImportBytes(shownBytesDone.value)
));
const isRetryingInPlace = computed(() => (
  effectiveRunning.value && display.value.retryCount > 0 && display.value.retryItems.length > 0
));
function retryItemIcon(status: string) {
  if (status === 'saved') return 'check';
  if (status === 'failed') return 'warning';
  if (status === 'skipped') return 'remove';
  if (status === 'queued') return 'schedule';
  return 'update';
}
function retryItemDetail(item: { status: string; reason: string }) {
  if (item.status === 'failed') return t(item.reason);
  if (item.status === 'saved') return t('已加入书架');
  if (item.status === 'skipped') return t('已跳过');
  if (item.status === 'running') return t('正在重试');
  return t('等待重试');
}
const showFailureState = computed(() => !effectiveRunning.value && display.value.hasFailures);
const isAllFailed = computed(() => (
  showFailureState.value && display.value.saved === 0 && display.value.skipped === 0
));
const isPartialFailed = computed(() => showFailureState.value && !isAllFailed.value);
const trackStyle = computed(() => {
  if (!isPartialFailed.value || display.value.done <= 0) return undefined;
  const okRatio = Math.max(0, Math.min(100, ((display.value.done - display.value.failed) / display.value.done) * 100));
  return { '--import-ok-pct': `${okRatio.toFixed(1)}%` };
});
const statusMeta = computed(() => {
  if (effectiveRunning.value) return !completing.value && display.value.etaLabel ? t('剩余 {0}', { 0: display.value.etaLabel }) : phaseLabel.value;
  if (display.value.status === 'cancelled') return t('已停止');
  if (display.value.hasFailures) {
    return retryFeedback.value
      ? t('重试仍失败 {0}', { 0: display.value.failed })
      : t('失败 {0}', { 0: display.value.failed });
  }
  return t('全部完成');
});
const statusMetaKey = computed(() => (
  effectiveRunning.value ? 'running' : `${display.value.status}-${display.value.hasFailures}-${retryFeedback.value}`
));
const primaryAction = computed(() => {
  if (effectiveRunning.value) {
    return {
      label: display.value.cancelRequested ? t('正在停止') : t('停止导入'),
      icon: 'stop',
      variant: 'tonal',
      disabled: display.value.cancelRequested || completing.value
    };
  }
  if (display.value.canRetry) {
    return {
      label: t('重试失败项'),
      icon: 'update',
      variant: 'primary',
      disabled: false
    };
  }
  return {
    label: t('完成'),
    icon: 'check',
    variant: 'primary',
    disabled: false
  };
});

const liveMessage = ref('');
let lastLiveAt = 0;
let lastLiveDone = 0;

function close() {
  emit('close');
}

function runPrimaryAction() {
  const s = activeStore();
  if (s.status === 'running') {
    s.requestCancel();
    return;
  }
  if (s.canRetry) {
    emit('retry');
    return;
  }
  close();
}

watch(
  () => [display.value.status, display.value.done] as [string, number],
  ([status, done]: [string, number]) => {
    const current = Date.now();
    if (status === 'running') {
      if (done - lastLiveDone < 5 && current - lastLiveAt < 2000) return;
      liveMessage.value = t('正在导入，已完成 {0} / {1} 本，当前{2}。', { 0: done, 1: display.value.total, 2: phaseLabel.value });
      lastLiveDone = done;
      lastLiveAt = current;
      return;
    }
    if (status === 'done' || status === 'cancelled') {
      liveMessage.value = status === 'cancelled'
        ? t('导入已停止，已添加 {0} 本。', { 0: display.value.saved })
        : t('导入完成，已添加 {0} 本，跳过 {1} 本，失败 {2} 本。', { 0: display.value.saved, 1: display.value.skipped, 2: display.value.failed });
    }
  }
);

function focusInitial(primaryButton?: HTMLButtonElement | null) {
  const target = primaryButton && !primaryButton.disabled ? primaryButton : panelRef.value;
  target?.focus({ preventScroll: true });
  return !!target;
}

defineExpose({ primaryAction, runPrimaryAction, focusInitial, displayStatus });
</script>

<style scoped>
.import-progress-content { font-variant-numeric: tabular-nums; }

.import-overview {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 18px;
  margin-top: 20px;
}
.mobile-import-overview { margin-top: 0; }

.import-count b {
  display: block;
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 32px;
  font-weight: 720;
  letter-spacing: -0.055em;
  line-height: 1;
}

.import-count b span {
  color: var(--md-on-surface-variant);
  font-size: 17px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.import-count small {
  display: block;
  margin-top: 7px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

.import-percent {
  text-align: right;
}

.import-percent b {
  display: block;
  color: var(--md-primary);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 22px;
  font-weight: 720;
  letter-spacing: -0.04em;
  line-height: 1;
}

.import-percent span {
  display: block;
  margin-top: 5px;
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 10px;
}

.import-track {
  height: 5px;
  margin-top: 15px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--md-surface-high);
}

.import-progress-content.has-failures .import-percent span {
  color: var(--md-error);
  font-weight: 650;
}

.import-progress-content.is-all-failed .import-percent b {
  color: var(--md-error);
}

.import-track i {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border-radius: inherit;
  background: var(--md-primary);
  transform-origin: left center;
  transform: scaleX(var(--import-fill, 0));
  will-change: transform;
}

@media (prefers-reduced-motion: no-preference) {
  .import-track.is-shimmer-alive i::after {
    content: '';
    position: absolute;
    inset: 0;
    width: 45%;
    opacity: 0;
    background: linear-gradient(
      90deg,
      transparent 0%,
      color-mix(in oklab, var(--md-on-primary) 28%, transparent) 50%,
      transparent 100%
    );
    will-change: transform, opacity;
    transition: opacity 180ms var(--md-ease-emphasized);
    animation: import-fill-shimmer 1.6s cubic-bezier(0.4, 0, 0.2, 1) infinite;
  }

  .import-track.is-shimmer-alive.is-flowing i::after {
    opacity: 1;
  }

  @keyframes import-fill-shimmer {
    from { transform: translateX(-120%); }
    to { transform: translateX(260%); }
  }
}

@media (prefers-reduced-motion: reduce) {
  .import-track.is-shimmer-alive i::after {
    display: none;
  }
}

.import-status-block {
  margin-bottom: 12px;
}

.is-island .import-status-block {
  margin-bottom: 10px;
}

.import-card-slot + .md-mobile-sheet-row::before {
  position: absolute;
  inset: 0 18px auto;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
}

.is-island .import-card-slot + .md-mobile-sheet-row::before {
  inset-inline: 52px 16px;
}

.import-copy-swap-enter-active,
.import-row-swap-enter-active,
.import-block-swap-enter-active {
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

.import-copy-swap-leave-active,
.import-row-swap-leave-active {
  transition:
    opacity 110ms var(--md-ease-emphasized),
    transform 110ms var(--md-ease-emphasized);
}

.import-block-swap-leave-active {
  overflow: hidden;
  max-height: 280px;
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized),
    max-height 220ms var(--md-ease-emphasized),
    margin-bottom 220ms var(--md-ease-emphasized);
}

.import-copy-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 4px, 0);
}

.import-copy-swap-leave-to {
  opacity: 0;
  transform: translate3d(0, -3px, 0);
}

.import-row-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 5px, 0);
}

.import-row-swap-leave-to {
  opacity: 0;
  transform: translate3d(0, -4px, 0);
}

.import-block-swap-enter-from {
  opacity: 0;
  transform: translate3d(0, 6px, 0);
}

.import-block-swap-leave-to {
  opacity: 0;
  max-height: 0;
  margin-bottom: 0;
  transform: translate3d(0, -4px, 0);
}

@media (prefers-reduced-motion: reduce) {
  .import-copy-swap-enter-active,
  .import-copy-swap-leave-active,
  .import-row-swap-enter-active,
  .import-row-swap-leave-active,
  .import-block-swap-enter-active,
  .import-block-swap-leave-active,
  .import-retry-row {
    transition: none;
  }
  .import-copy-swap-enter-from,
  .import-copy-swap-leave-to,
  .import-row-swap-enter-from,
  .import-row-swap-leave-to,
  .import-block-swap-enter-from,
  .import-block-swap-leave-to {
    transform: none;
  }
}

.import-progress-content.is-all-failed .import-track i {
  background: var(--md-error);
}

.import-track.is-partial-failed i {
  background: linear-gradient(
    to right,
    var(--md-primary) 0%,
    var(--md-primary) var(--import-ok-pct, 0%),
    var(--md-error) var(--import-ok-pct, 0%),
    var(--md-error) 100%
  );
}

.import-current-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.import-failure-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.import-retry-card {
  max-height: 212px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
}

.import-retry-card::-webkit-scrollbar {
  display: none;
}

.import-retry-row {
  min-height: 48px;
  padding-block: 9px;
  transition:
    background-color 180ms var(--md-ease-emphasized),
    opacity 180ms var(--md-ease-emphasized);
}

.import-retry-row.is-running {
  background: color-mix(in oklab, var(--md-primary) 8%, transparent);
}

.import-retry-row.is-done .md-mobile-sheet-copy {
  opacity: 0.72;
}

.import-retry-row.is-done .md-mobile-sheet-icon.is-done {
  background: color-mix(in oklab, var(--md-primary) 12%, transparent);
  color: var(--md-primary);
}

.import-retry-row.is-queued {
  opacity: 0.6;
}

.import-retry-name {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

@media (prefers-reduced-motion: no-preference) {
  .md-mobile-sheet-icon.is-retrying :deep(.md3-icon) {
    animation: import-retry-spin 1.1s linear infinite;
  }

  @keyframes import-retry-spin {
    to { transform: rotate(360deg); }
  }
}

@media (prefers-reduced-motion: no-preference) {
  .md-mobile-sheet-card.is-retry-feedback {
    animation: import-failure-nudge 340ms cubic-bezier(0.36, 0.07, 0.19, 0.97);
  }

  @keyframes import-failure-nudge {
    0%, 100% { transform: translateX(0); }
    22% { transform: translateX(-4px); }
    48% { transform: translateX(4px); }
    74% { transform: translateX(-2px); }
  }
}

.is-island .import-overview { align-items: center; }
.is-island .import-count b,
.is-island .import-percent b { font-family: inherit; font-variant-numeric: tabular-nums; }
.is-island .import-count b { font-size: 28px; }
.is-island .import-percent b { font-size: 18px; }
.import-phase-pill {
  flex: none;
  border-radius: 999px;
  padding: 3px 9px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.25;
  white-space: nowrap;
}
</style>
