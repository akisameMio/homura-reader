<template>
  <section ref="panelRef" class="import-progress-content" :class="{ 'is-island': desktop, 'is-all-failed': isAllFailed, 'has-failures': showFailureState }" tabindex="-1">
    <div v-if="display.total > 0" class="md-mobile-sheet-card is-padded">
      <div class="import-overview mobile-import-overview">
        <div class="import-count"><b>{{ display.done }}<span> / {{ display.total }}</span></b><small>{{ t('本作品已处理') }}</small></div>
        <div class="import-percent"><b v-if="!isIndeterminate">{{ display.percent }}%</b><span>{{ statusMeta }}</span></div>
      </div>
      <div class="import-track" :class="{ 'is-indeterminate': isIndeterminate, 'is-partial-failed': isPartialFailed }" :style="trackStyle" role="progressbar"
        :aria-label="t('导入进度')" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="isIndeterminate ? undefined : display.percent">
        <i ref="progressFill"></i>
      </div>
      <div v-if="display.isRunning" class="import-steps" aria-hidden="true">
        <template v-for="(step, index) in steps" :key="step.key">
          <span class="import-step" :class="{ 'is-done': stepState(step.key) === 'complete', 'is-active': stepState(step.key) === 'active' }">
            <MdIcon name="check" :size="12" class="import-step-check" />{{ t(step.label) }}
          </span>
          <span v-if="index < steps.length - 1" class="import-step-line"></span>
        </template>
      </div>
    </div>
    <div v-if="!display.isRunning && !isAllFailed" class="md-mobile-sheet-card">
      <div class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon" :class="{ 'is-accent': display.saved > 0 }"><MdIcon :name="display.saved > 0 ? 'check' : 'remove'" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('已添加 {0} 本', { 0: display.saved }) }}</b></span>
      </div>
      <div v-if="display.skipped > 0" class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon"><MdIcon name="remove" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('跳过 {0} 本', { 0: display.skipped }) }}</b><small>{{ t('同名或重复内容没有导入') }}</small></span>
      </div>
    </div>
    <p v-if="display.hasFailures" class="md-mobile-sheet-label">{{ t('未导入 · {0} 本', { 0: display.failed }) }}</p>
    <div v-if="display.hasFailures" class="md-mobile-sheet-card" :class="{ 'is-retry-feedback': retryFeedback }">
      <div v-for="(failure, index) in display.failures" :key="`${failure.name}-${index}`" class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon is-danger"><MdIcon name="warning" /></span>
        <span class="md-mobile-sheet-copy"><b class="import-failure-name" :title="failure.name">{{ failure.name }}</b><small>{{ t(failure.reason) }}</small></span>
      </div>
    </div>
    <div class="md-mobile-sheet-card">
      <div v-if="display.status === 'running'" class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon is-accent"><MdIcon name="upload_file" /></span>
        <span class="md-mobile-sheet-copy"><b class="import-failure-name" :title="display.currentName || undefined">{{ display.currentName || t('准备下一本…') }}</b><small>{{ desktop ? t('当前文件') : t('当前{0}', { 0: phaseLabel }) }}</small></span>
      </div>
      <div class="md-mobile-sheet-row">
        <span class="md-mobile-sheet-icon"><MdIcon name="folder_open" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ display.targetLabel }}</b><small>{{ bytesLabel }}</small></span>
      </div>
    </div>
    <span class="sr-only" aria-live="polite">{{ liveMessage }}</span>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import {
  useImportProgressStore,
  importPhaseLabel,
  formatImportBytes
} from '../stores/importProgress.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';
import { makeAxis, runSpring, snapAxes } from '../services/spring.ts';

const { t } = useI18n();

defineProps({ desktop: { type: Boolean, default: false } });
const emit = defineEmits(['retry', 'close']);

const store = useImportProgressStore();
const panelRef = shallowRef<HTMLElement | null>(null);
function readProgress() {
  return {
    status: store.status,
    total: store.total,
    done: store.done,
    percent: store.percent,
    bytesTotal: store.bytesTotal,
    bytesDone: store.bytesDone,
    currentName: store.currentName,
    phase: store.phase,
    saved: store.saved,
    skipped: store.skipped,
    failed: store.failed,
    failures: store.failures,
    targetLabel: store.targetLabel,
    startedAt: store.startedAt,
    finishedAt: store.finishedAt,
    cancelRequested: store.cancelRequested,
    isRunning: store.isRunning,
    etaLabel: store.etaLabel,
    hasFailures: store.hasFailures,
    canRetry: store.canRetry,
    retryCount: store.retryCount
  };
}
const display = computed<ReturnType<typeof readProgress>>(previous => (
  previous && (!store.expanded || store.status === 'idle') ? previous : readProgress()
));
// 单本导入只知道当前阶段，无法按作品数估算未完成时的百分比。
const isIndeterminate = computed(() => display.value.isRunning && display.value.total === 1);
const progressFill = shallowRef<HTMLElement | null>(null);
const progressSpring = makeAxis(0, 560);
const progressAxes = [progressSpring];
const reduceMotion = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined;
let stopProgressSpring: (() => void) | null = null;

watch(
  [progressFill, () => display.value.startedAt, () => display.value.percent, isIndeterminate],
  ([fill, startedAt, percent, indeterminate], [previousFill, previousStart, previousPercent, wasIndeterminate]) => {
    progressSpring.target = percent / 100;
    const paint = () => fill?.style.setProperty('--import-fill', String(Math.min(progressSpring.pos, progressSpring.target)));

    if (!fill || fill !== previousFill || startedAt !== previousStart || percent < previousPercent
      || indeterminate || wasIndeterminate || reduceMotion?.matches) {
      stopProgressSpring?.();
      stopProgressSpring = null;
      snapAxes(progressAxes);
      paint();
      return;
    }

    // 批量任务连续完成时只更新目标，沿用动画当前的位置和速度。
    if (stopProgressSpring || progressSpring.pos === progressSpring.target) return;
    stopProgressSpring = runSpring(progressAxes, paint, () => { stopProgressSpring = null; }, {
      stopWhen: () => !!reduceMotion?.matches || progressSpring.pos >= progressSpring.target
    });
  },
  { flush: 'post' }
);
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
onBeforeUnmount(() => {
  stopProgressSpring?.();
  clearRetryFeedbackTimers();
});

const steps = [
  { key: 'read', label: '读取' },
  { key: 'parse', label: '解析' },
  { key: 'save', label: '保存' }
];
const phaseLabel = computed(() => importPhaseLabel(display.value.phase));
const bytesLabel = computed(() => (
  display.value.bytesTotal > 0
    ? `${formatImportBytes(display.value.bytesDone)} / ${formatImportBytes(display.value.bytesTotal)}`
    : formatImportBytes(display.value.bytesDone)
));
const showFailureState = computed(() => !display.value.isRunning && display.value.hasFailures);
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
  if (display.value.status === 'running') return display.value.etaLabel ? t('剩余 {0}', { 0: display.value.etaLabel }) : phaseLabel.value;
  if (display.value.status === 'cancelled') return t('已停止');
  if (display.value.hasFailures) {
    return retryFeedback.value
      ? t('重试仍失败 {0}', { 0: display.value.failed })
      : t('失败 {0}', { 0: display.value.failed });
  }
  return t('全部完成');
});
const primaryAction = computed(() => {
  if (display.value.status === 'running') {
    return {
      label: display.value.cancelRequested ? t('正在停止') : t('停止导入'),
      icon: 'close',
      variant: 'tonal',
      disabled: display.value.cancelRequested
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

function stepState(key: string) {
  if (display.value.status === 'done' || display.value.status === 'cancelled') {
    return display.value.phase === 'save' || display.value.status === 'done' ? 'complete' : 'pending';
  }
  if (display.value.phase === 'save') {
    if (key === 'save') return 'active';
    return 'complete';
  }
  if (display.value.phase === 'parse' || display.value.phase === 'cover' || display.value.phase === 'confirm') {
    if (key === 'read') return 'complete';
    if (key === 'parse') return 'active';
    return 'pending';
  }
  return key === 'read' ? 'active' : 'pending';
}

function close() {
  emit('close');
}

function runPrimaryAction() {
  if (store.status === 'running') {
    store.requestCancel();
    return;
  }
  if (store.canRetry) {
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

defineExpose({ primaryAction, runPrimaryAction, focusInitial });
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
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
  transform-origin: left center;
  transform: scaleX(var(--import-fill, 0));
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

.import-failure-name {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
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

.import-track.is-indeterminate i {
  width: 30%;
  transform: translateX(116.67%);
}

@media (prefers-reduced-motion: no-preference) {
  .import-track.is-indeterminate i {
    animation: import-progress-sweep 1.4s linear infinite;
  }

  @keyframes import-progress-sweep {
    from { transform: translateX(-100%); }
    to { transform: translateX(333.34%); }
  }
}

.import-steps {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 13px;
}

.import-step {
  display: inline-flex;
  min-height: 26px;
  align-items: center;
  gap: 5px;
  padding: 0 8px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  font-size: 10px;
  font-weight: 600;
}

.import-step-check {
  flex: none;
  visibility: hidden;
}

.import-step.is-done {
  color: var(--md-primary);
}

.import-step.is-done .import-step-check {
  visibility: visible;
}

.import-step.is-active {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.import-step-line {
  width: 12px;
  height: 0.5px;
  flex: none;
  background: color-mix(in oklab, var(--md-outline-variant) 82%, transparent);
}


.is-island .import-overview { align-items: center; }
.is-island .import-count b,
.is-island .import-percent b { font-family: inherit; font-variant-numeric: tabular-nums; }
.is-island .import-count b { font-size: 28px; }
.is-island .import-percent b { font-size: 18px; }
.is-island .import-step { padding-inline: 0; }
.is-island .import-step.is-active { background: transparent; color: var(--md-primary); }
</style>
