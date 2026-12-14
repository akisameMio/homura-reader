<template>
  <div v-if="shown" ref="underlayEl" class="rlp-paper reader-surface" :data-reader-mode="theme.readerSurfaceMode" aria-hidden="true">
    <div class="rlp-backdrop"></div>
  </div>
  <div
    v-if="shown && errorMounted"
    ref="errorMaskEl"
    class="rlp-error-mask reader-surface fixed inset-0 z-50"
    :class="{ 'is-opening': !errorRevealed, 'reader-dismiss-layer': errorRevealed }"
    :data-reader-mode="theme.readerSurfaceMode"
    :inert="dismissing || !errorRevealed"
    @wheel.prevent
  >
    <div class="rlp-backdrop"></div>
    <div ref="errorSurfaceEl" class="rlp-surface has-error">
      <div class="rlp-err-icon" aria-hidden="true">!</div>
      <p class="rlp-err-msg" role="alert">{{ message }}</p>
      <button type="button" class="rlp-retry md-hit-target" @click="$emit('retry')">{{ t('重新加载') }}</button>
      <button v-if="canRelink" type="button" class="rlp-back md-hit-target" @click="$emit('relink')">{{ t('重新定位原文件') }}</button>
      <button type="button" class="rlp-back font-mono" @click="$emit('cancel')">{{ t('返回书架') }}</button>
    </div>
  </div>
  <div
    v-if="shown && !errorRevealed"
    ref="rootEl"
    class="rlp-root reader-surface fixed inset-0 z-[55]"
    :data-opening-motion="motion"
    :data-reader-mode="theme.readerSurfaceMode"
    @wheel.prevent
  >
    <div ref="backdropEl" class="rlp-entry-backdrop" :class="{ 'is-instant': skipBackdropEnter }">
      <div class="rlp-backdrop"></div>
    </div>
    <div class="rlp-surface">
      <div class="rlp-cover-stack" :class="{ 'is-retry-enter': skipBackdropEnter }">
        <div ref="shadowEl" class="rlp-cover-shadow"></div>
        <div ref="coverEl" class="rlp-cover" :class="{ 'is-art': !cover }" :style="{ '--rlp-cover-ratio': coverRatio }">
          <img v-if="cover" :src="cover" alt="" draggable="false" @load="onCoverLoad" />
          <template v-else>
            <span class="rlp-art-word">HOMURA</span>
            <span class="rlp-art-title">{{ title }}</span>
          </template>
        </div>
        <div ref="metaEl" class="rlp-meta" :class="{ 'is-visible': metaVisible }">
          <p class="rlp-title">{{ title }}</p>
          <p class="rlp-status font-mono" role="status">{{ t(status) }}</p>
          <div ref="barEl" class="rlp-bar" role="progressbar" :aria-label="t(status)" aria-valuenow="0">
            <i ref="fillEl"></i>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import type { PropType } from 'vue';
import { prefersReducedMotion } from '../services/spring.ts';
import { retainBookCover } from '../services/bookCover.ts';
import {
  advanceReaderProgress, playReaderErrorReveal, playReaderOpening, playShelfToReaderSplash, sprintReaderProgress,
  READER_BACKDROP_ENTER_MS, READER_ERROR_SETTLE_MS, READER_FLIGHT_FAST_SETTLE_MS, READER_OPEN_CLEAR_MS, READER_OPEN_FAST_MS, READER_OPEN_SPRINT_MS,
  type ReaderOpeningFrame
} from '../services/readerTransition.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useThemeStore } from '../stores/theme.ts';

const { t } = useI18n();
const theme = useThemeStore();

const props = defineProps({
  visible: { type: Boolean, default: false },
  reveal: { type: Boolean, default: false },
  frame: { type: Object as PropType<ReaderOpeningFrame | null>, default: null },
  rendering: { type: Boolean, default: false },
  phase: { type: String as PropType<'loading' | 'error'>, default: 'loading' },
  dismissing: { type: Boolean, default: false },
  title: { type: String, default: '' },
  cover: { type: String, default: '' },
  canRelink: { type: Boolean, default: false },
  message: { type: String, default: '无法加载这本书，请重试。' }
});

const emit = defineEmits(['retry', 'cancel', 'relink', 'expanding', 'revealed', 'error-revealed']);
const status = computed(() => props.rendering ? '正在准备首屏…' : '正在解析内容…');
const shown = ref(false);
const errorMounted = ref(false);
const errorRevealed = ref(false);
const skipBackdropEnter = ref(false);
const metaVisible = ref(false);
const motion = ref<'waiting' | 'sprint' | 'clear' | 'expand'>('waiting');
const rootEl = shallowRef<HTMLElement | null>(null);
const errorMaskEl = shallowRef<HTMLElement | null>(null);
const errorSurfaceEl = shallowRef<HTMLElement | null>(null);
const backdropEl = shallowRef<HTMLElement | null>(null);
const underlayEl = shallowRef<HTMLElement | null>(null);
const coverEl = shallowRef<HTMLElement | null>(null);
const shadowEl = shallowRef<HTMLElement | null>(null);
const metaEl = shallowRef<HTMLElement | null>(null);
const barEl = shallowRef<HTMLElement | null>(null);
const fillEl = shallowRef<HTMLElement | null>(null);
const coverRatio = ref(3 / 4);
let flight: ReturnType<typeof playShelfToReaderSplash> = null;
let opening: ReturnType<typeof playReaderOpening> | ReturnType<typeof playReaderErrorReveal> = null;
let errorRevealToken = 0;
let progressFrame: number | undefined;
let displayProgress = 0;
let shownAt = 0;
let lastFrame = 0;
let sprintAt = 0;
let sprintFrom = 0;
let lastAnnounced = 0;
let metaTop: number | null = null;

function onCoverLoad(event: Event) {
  const image = event.currentTarget as HTMLImageElement;
  if (image.naturalHeight) coverRatio.value = image.naturalWidth / image.naturalHeight;
}

async function flyCoverFrom(source?: HTMLElement | null) {
  if (!source || prefersReducedMotion()) return;
  const image = source.querySelector('img');
  if (image && !image.naturalHeight) return;
  if (image) coverRatio.value = image.naturalWidth / image.naturalHeight;
  await nextTick();
  if (!props.visible || props.phase !== 'loading' || !source.isConnected || !rootEl.value || !coverEl.value || !shadowEl.value) return;
  const shadow = shadowEl.value;
  const running = playShelfToReaderSplash(source, coverEl.value, rootEl.value);
  if (!running) return;
  metaTop = metaEl.value ? metaEl.value.getBoundingClientRect().top : null;
  const flyingImage = coverEl.value.querySelector('img');
  const release = retainBookCover(flyingImage?.currentSrc || flyingImage?.src);
  shadow.style.visibility = 'hidden';
  flight = running;
  void running.finished.finally(() => {
    release();
    // 旧飞行动画的清理不能改写重试时的新封面。
    if (!flight || flight === running) shadow.style.visibility = '';
    if (flight === running) flight = null;
  });
}

defineExpose({ flyCoverFrom, finishRevealNow: finishReveal });

function stopMotion() {
  errorRevealToken++;
  if (progressFrame !== undefined) cancelAnimationFrame(progressFrame);
  progressFrame = undefined;
  metaTop = null;
  flight?.cancel();
  flight = null;
  opening?.cancel();
  opening = null;
}

function hide() {
  if (rootEl.value) rootEl.value.style.visibility = 'hidden';
  if (underlayEl.value) underlayEl.value.style.visibility = 'hidden';
  stopMotion();
  errorMounted.value = false;
  errorRevealed.value = false;
  skipBackdropEnter.value = false;
  shown.value = false;
  theme.setReaderLoadingActive(false);
}

function finishReveal() {
  if (!shown.value || !props.reveal || props.visible) return;
  props.frame?.mask?.classList.remove('is-opening');
  emit('revealed');
  hide();
}

function finishErrorReveal() {
  if (!shown.value || !props.visible || props.phase !== 'error') return;
  errorMaskEl.value?.classList.remove('is-opening');
  errorMounted.value = true;
  errorRevealed.value = true;
  stopMotion();
  emit('error-revealed');
  void nextTick(() => {
    if (props.visible && errorRevealed.value && !props.dismissing) {
      errorSurfaceEl.value?.querySelector<HTMLElement>('.rlp-retry')?.focus({ preventScroll: true });
    }
  });
}

function clearLoadingContent() {
  progressFrame = undefined;
  const backdrop = backdropEl.value;
  const underlay = underlayEl.value;
  const face = coverEl.value;
  const shadow = shadowEl.value;
  const meta = metaEl.value;
  const frame = props.frame;
  if (backdrop && underlay && face && shadow && meta && frame) {
    motion.value = 'clear';
    opening = playReaderOpening({
      backdrop, underlay, face, shadow, meta, frame,
      flightFinished: flight?.finished,
      onExpand: () => {
        flight?.cancel();
        flight = null;
        motion.value = 'expand';
        emit('expanding');
      },
      onFinish: finishReveal
    });
  }
  if (!opening) finishReveal();
}

async function startErrorReveal() {
  const token = ++errorRevealToken;
  if (progressFrame !== undefined) {
    cancelAnimationFrame(progressFrame);
    progressFrame = undefined;
  }
  motion.value = 'clear';
  // 让起飞中的封面平稳落位，同时不再把失败的进度条假冲到 100%。
  flight?.settleWithin(READER_ERROR_SETTLE_MS);
  await nextTick();
  if (token !== errorRevealToken || !shown.value || !props.visible || props.phase !== 'error') return;
  const backdrop = backdropEl.value;
  const face = coverEl.value;
  const shadow = shadowEl.value;
  const meta = metaEl.value;
  const errorMask = errorMaskEl.value;
  const errorSurface = errorSurfaceEl.value;
  const settleMinMs = skipBackdropEnter.value ? 180 : READER_BACKDROP_ENTER_MS;
  const minDelay = Math.max(0, settleMinMs - (performance.now() - shownAt));
  if (backdrop && face && shadow && meta && errorMask && errorSurface) {
    opening = playReaderErrorReveal({
      backdrop, face, shadow, meta, errorMask, errorSurface,
      flightFinished: flight?.finished,
      minDelay,
      onReveal: () => {
        flight?.cancel();
        flight = null;
        motion.value = 'expand';
        emit('expanding');
      },
      onFinish: finishErrorReveal
    });
  }
  if (!opening) finishErrorReveal();
}

function paintProgress() {
  if (fillEl.value) fillEl.value.style.transform = `scaleX(${displayProgress / 100})`;
  const announced = Math.floor(displayProgress);
  if (announced !== lastAnnounced && (announced === 0 || announced === 100 || announced - lastAnnounced >= 5)) {
    lastAnnounced = announced;
    barEl.value?.setAttribute('aria-valuenow', String(announced));
  }
}

function tickProgress(now: number) {
  // 底排封面飞过文案区域时，等封面下沿让出空间后再显示文案。
  if (!metaVisible.value && now - shownAt >= 110 && metaEl.value) {
    if (metaTop === null) metaTop = metaEl.value.getBoundingClientRect().top;
    if (!flight || flight.bottom <= metaTop) {
      metaVisible.value = true;
    }
  }
  if (props.reveal) {
    displayProgress = prefersReducedMotion() ? 100 : sprintReaderProgress(sprintFrom, Math.max(0, now - sprintAt));
  } else {
    const dt = Math.max(0, (now - lastFrame) / 1000);
    displayProgress = advanceReaderProgress(displayProgress, props.rendering, dt, now - shownAt >= READER_OPEN_FAST_MS);
  }
  lastFrame = now;
  paintProgress();
  // 留出完整的满格帧，再开始清场。
  progressFrame = requestAnimationFrame(displayProgress === 100 ? clearLoadingContent : tickProgress);
}

function startProgress() {
  motion.value = 'waiting';
  metaVisible.value = prefersReducedMotion();
  metaTop = null;
  displayProgress = lastAnnounced = 0;
  shownAt = lastFrame = performance.now();
  if (fillEl.value) fillEl.value.style.transform = 'scaleX(0)';
  barEl.value?.setAttribute('aria-valuenow', '0');
  progressFrame = requestAnimationFrame(tickProgress);
}

// 确认从加载失败页退出时即恢复书架标题栏，与退场动画同帧开始。
watch([shown, () => props.dismissing], ([active, dismissing]) => {
  theme.setReaderLoadingActive(active && !dismissing);
}, { immediate: true, flush: 'sync' });

watch(() => [props.visible, props.reveal, props.phase] as const, ([visible, reveal, phase], previous) => {
  if (visible) {
    shown.value = true;
    if (rootEl.value) rootEl.value.style.visibility = '';
    if (underlayEl.value) underlayEl.value.style.visibility = '';
    if (phase === 'error') {
      if (errorRevealed.value) return;
      errorMounted.value = true;
      if (!previous?.[0] || prefersReducedMotion()) {
        finishErrorReveal();
      } else if (previous[2] !== 'error') {
        void startErrorReveal();
      }
    } else if (!previous?.[0] || previous[2] === 'error') {
      skipBackdropEnter.value = Boolean(previous?.[0] && previous[2] === 'error');
      errorMounted.value = false;
      errorRevealed.value = false;
      stopMotion();
      startProgress();
    }
  } else if (shown.value && reveal && phase === 'loading') {
    motion.value = 'sprint';
    sprintAt = performance.now();
    sprintFrom = displayProgress;
    // 首屏秒开时为封面起飞保留最低可读时长，避免倍速压缩过狠导致起飞一闪而过。
    flight?.settleWithin(Math.max(READER_FLIGHT_FAST_SETTLE_MS, READER_OPEN_SPRINT_MS + READER_OPEN_CLEAR_MS));
  } else if (shown.value) {
    hide();
  }
}, { immediate: true });

watch(() => props.cover, () => { coverRatio.value = 3 / 4; });
onBeforeUnmount(hide);
</script>

<style scoped>
.rlp-root,
.rlp-error-mask {
  --rlp-flight-shadow: drop-shadow(0 7px 15px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent));
  --rlp-flight-box-shadow: 0 7px 20px color-mix(in oklab, var(--md-shadow-color-soft) 30%, transparent);
  overflow: hidden;
  overscroll-behavior: none;
  touch-action: none;
  contain: layout style paint;
}
.rlp-error-mask.is-opening {
  opacity: 0;
  pointer-events: none;
}
.rlp-paper {
  position: fixed;
  inset: 0;
  z-index: 49;
  pointer-events: none;
  background: var(--md-reader-paper);
  visibility: hidden;
  contain: layout style paint;
}
.rlp-backdrop,
.rlp-entry-backdrop {
  position: absolute;
  inset: 0;
}
.rlp-entry-backdrop,
.rlp-entry-backdrop > .rlp-backdrop,
.rlp-paper > .rlp-backdrop {
  will-change: opacity;
}
.rlp-backdrop {
  background:
    radial-gradient(ellipse at center, color-mix(in oklab, var(--md-primary) 8%, transparent), transparent 62%),
    color-mix(in oklab, var(--md-reader-paper) 88%, var(--md-surface-low));
}
.rlp-entry-backdrop > .rlp-backdrop {
  opacity: 0;
  animation: rlp-backdrop-enter 140ms ease-out both;
}
.rlp-entry-backdrop.is-instant > .rlp-backdrop {
  animation: none;
  opacity: 1;
}
@keyframes rlp-backdrop-enter {
  to { opacity: 1; }
}
.rlp-surface {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  padding: 24px 32px;
  color: var(--md-reader-ink);
}
.rlp-surface.has-error {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 24px;
}
.rlp-cover-stack { position: relative; }
.rlp-cover-stack.is-retry-enter {
  animation: rlp-retry-cover-enter 180ms cubic-bezier(0.27, 0.68, 0.42, 1) both;
}
@keyframes rlp-retry-cover-enter {
  from {
    opacity: 0;
    transform: translate3d(0, 8px, 0) scale(0.95);
  }
  to {
    opacity: 1;
    transform: translate3d(0, 0, 0) scale(1);
  }
}
.rlp-cover-shadow {
  position: absolute;
  inset: 0;
  border-radius: 12px;
  box-shadow: 0 7px 20px color-mix(in oklab, var(--md-shadow-color-soft) 30%, transparent);
  transform-origin: left top;
}
.rlp-root[data-opening-motion="sprint"] .rlp-meta,
.rlp-root[data-opening-motion="sprint"] .rlp-cover-shadow,
.rlp-root[data-opening-motion="clear"] .rlp-meta,
.rlp-root[data-opening-motion="expand"] .rlp-meta,
.rlp-root[data-opening-motion="expand"] .rlp-cover-shadow {
  will-change: transform, opacity;
}
.rlp-root[data-opening-motion="sprint"] .rlp-cover,
.rlp-root[data-opening-motion="expand"] .rlp-cover {
  will-change: transform, opacity, clip-path;
}
.rlp-cover {
  width: min(176px, 42vw, calc(40dvh * var(--rlp-cover-ratio)));
  aspect-ratio: var(--rlp-cover-ratio);
  border-radius: 12px;
  transform-origin: left top;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  padding: 12px;
  position: relative;
  background: var(--md-surface-high);
}
.rlp-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.rlp-cover.is-art {
  background: linear-gradient(160deg, var(--md-primary), color-mix(in oklab, var(--md-primary) 52%, var(--md-tertiary)));
  color: var(--md-on-primary);
}
.rlp-art-word {
  font-family: var(--md-font-mono, monospace);
  font-size: 9px;
  letter-spacing: 0.18em;
  opacity: 0.82;
}
.rlp-art-title {
  font-weight: 700;
  font-size: 13px;
  line-height: 1.3;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.rlp-meta {
  position: absolute;
  top: calc(100% + 24px);
  left: 50%;
  opacity: 0;
  transform: translate(-50%, 6px);
  transition: opacity 140ms ease-out, transform 140ms ease-out;
  text-align: center;
  width: min(calc(100vw - 64px), 248px);
}
.rlp-meta.is-visible {
  opacity: 1;
  transform: translate(-50%, 0);
}
@media (prefers-reduced-motion: reduce) {
  .rlp-entry-backdrop > .rlp-backdrop { animation: none; opacity: 1; }
  .rlp-cover-stack.is-retry-enter { animation: none; }
  .rlp-meta { transition: none; }
}
.rlp-title {
  font-size: 17px;
  font-weight: 700;
  margin: 0 0 6px;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.rlp-status {
  font-size: 12px;
  color: var(--md-reader-ink-soft);
  margin: 0;
}
.rlp-bar {
  width: min(148px, 100%);
  height: 3px;
  margin: 16px auto 0;
  border-radius: 999px;
  background: var(--md-reader-rule);
  overflow: hidden;
}
.rlp-bar i {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
  transform-origin: left center;
  transform: scaleX(0);
  will-change: transform;
}
.rlp-err-icon {
  width: 46px;
  height: 46px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-size: 24px;
  font-weight: 700;
  color: var(--md-error);
  background: color-mix(in oklab, var(--md-error) 14%, transparent);
}
.rlp-err-msg {
  font-size: 13px;
  line-height: 1.5;
  max-width: 240px;
  text-align: center;
  margin: 0;
}
.rlp-retry {
  border: 0;
  cursor: pointer;
  padding: 10px 24px;
  border-radius: 999px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font: 600 13px var(--md-font-sans, inherit);
  box-shadow: var(--md-shadow-color-soft) 0 1px 3px;
  transition: transform 180ms var(--md-ease-emphasized);
}
.rlp-retry:active { transform: scale(0.95); }
.rlp-back {
  border: 0;
  background: transparent;
  color: var(--md-reader-ink-soft);
  font-size: 12px;
  cursor: pointer;
  padding: 6px 10px;
}


@media (prefers-reduced-motion: reduce) {
  .rlp-retry { transition: none; }
}
</style>
