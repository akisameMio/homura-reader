<template>
  <Teleport to="body">
    <div
      ref="stageRef"
      class="tts-floating-stage"
      :style="stageMotionStyle"
      aria-live="off"
    >
      <Transition name="tts-pill-pop" @after-leave="onAfterLeave">
        <section
          v-if="visible"
          ref="pillRef"
          class="tts-floating-pill"
          :class="{
            'is-expanded': expanded,
            'is-dragging': isDragging,
            'is-snapping': isSnapping,
            'is-right-docked': dockSide === 'right',
            'is-idle-dimmed': isIdleDimmed,
            'is-positioned': isPositioned
          }"
          :style="pillStyle"
          role="region"
          :aria-label="t('听书控制')"
          @pointerenter="onPointerEnter"
          @pointerleave="onPointerLeave"
          @pointerdown.stop="onPointerDown"
          @touchstart.stop="wakePill"
          @focusin="wakePill"
          @click.stop="wakePill"
          @click.capture="onClickCapture"
          @transitionend="onPillTransitionEnd"
        >
          <div ref="pillBodyRef" class="tts-floating-pill-body">
            <MdIconButton
              class="tts-pill-btn is-primary"
              :aria-busy="showSpinner"
              :title="primaryButtonTitle"
              :aria-label="primaryButtonAriaLabel"
              @click="onTogglePlayPause"
            >
              <Transition name="tts-icon-swap" type="transition" mode="out-in">
                <span
                  v-if="showSpinner"
                  key="loading"
                  class="tts-pill-spinner-wrap"
                  aria-hidden="true"
                >
                  <svg
                    class="tts-pill-spinner"
                    viewBox="0 0 24 24"
                  >
                    <circle class="tts-pill-spinner-track" cx="12" cy="12" r="9" />
                    <circle class="tts-pill-spinner-arc" cx="12" cy="12" r="9" />
                  </svg>
                </span>
                <TtsPlayPauseMorphIcon
                  v-else
                  key="play-pause"
                  :playing="tts.isPlaying"
                  :size="20"
                />
              </Transition>
            </MdIconButton>

            <div
              class="tts-pill-aux"
              :class="{ 'is-dormant': isIdleDimmed }"
              :inert="isIdleDimmed"
            >
              <div class="tts-pill-aux-inner">
                <MdIconButton
                  class="tts-pill-btn"
                  :class="{ 'is-return': showReturnButton }"
                  :title="secondaryButtonLabel"
                  :aria-label="secondaryButtonLabel"
                  @click="onSecondaryAction"
                >
                  <TtsReturnCloseMorphIcon :returning="showReturnButton" :size="18" />
                </MdIconButton>

                <div
                  class="tts-pill-extras"
                  :class="{ 'is-expanded': expanded }"
                  :inert="!expanded"
                >
                  <div class="tts-pill-extras-inner">
                    <button
                      type="button"
                      class="tts-pill-rate"
                      :class="{ 'is-active': rateFeedbackActive }"
                      :title="t('切换语速')"
                      :aria-label="t('语速 {0} 倍', { 0: rateLabel })"
                      @click="cycleRate"
                    >
                      <span class="tts-pill-tabular">{{ rateLabel }}×</span>
                    </button>

                    <MdIconButton
                      class="tts-pill-btn"
                      :disabled="!tts.hasNextSentence"
                      :title="t('下一句 (])')"
                      :aria-label="t('下一句')"
                      @click="onNextSentence"
                    >
                      <MdIcon name="skip_next" :size="19" />
                    </MdIconButton>

                    <MdIconButton
                      v-if="inCurrentBook"
                      class="tts-pill-btn is-context"
                      :class="{ 'is-active': ui.ttsOpen }"
                      :title="settingsButtonLabel"
                      :aria-label="settingsButtonLabel"
                      aria-haspopup="dialog"
                      aria-controls="reader-tts-drawer"
                      :aria-expanded="ui.ttsOpen"
                      @click="onToggleSettings"
                    >
                      <MdIcon name="tune" :size="18" />
                      <span v-if="sleepBadge" class="tts-pill-sleep-dot" aria-hidden="true"></span>
                    </MdIconButton>

                    <MdIconButton
                      v-else
                      class="tts-pill-btn is-context"
                      :title="returnBookLabel"
                      :aria-label="returnBookLabel"
                      @click="tts.openListeningBookInReader()"
                    >
                      <MdIcon name="auto_stories" :size="18" />
                    </MdIconButton>
                  </div>
                </div>

                <MdIconButton
                  class="tts-pill-btn is-toggle"
                  :class="{ 'is-expanded': expanded }"
                  :title="toggleButtonLabel"
                  :aria-label="toggleButtonLabel"
                  :aria-expanded="expanded"
                  @click="toggleExpanded"
                >
                  <TtsChevronMorphIcon :direction="chevronDirection" :size="19" />
                </MdIconButton>
              </div>
            </div>
          </div>
        </section>
      </Transition>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 可拖动简约听书悬浮胶囊
   ----------------------------------------------------------------------------
   - 默认停靠右下角安全贴边；2D 自由拖动跟手，松手按左右半屏以物理弹簧吸边；
   - 贴左边：[播放 | 停止/回跳 | 展开区 | >]，向右展开；
   - 贴右边：对称镜像 [< | 展开区 | 停止/回跳 | 播放]，向左展开，主播放钮不位移；
   - 本书内播放/合成中翻离朗读页时，中间钮平滑切换为「回到朗读位置」主题色图标，
     暂停或跨书时切回「停止听书」；跨半屏松手带 FLIP 平滑换位，并遵守 prefers-reduced-motion。
   ========================================================================== */

import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import {
  createSpringLinearEasing,
  prefersReducedMotion,
  supportsLinearEasing
} from '../services/spring.ts';
import {
  clampTtsFloatingCoords,
  coordsToRatio,
  getDefaultTtsFloatingCoords,
  getDockedTtsFloatingCoords,
  readStoredTtsFloatingPosition,
  resolveDockSideFromRatio,
  snapTtsFloatingToEdge,
  writeStoredTtsFloatingPosition,
  type TtsFloatingBounds,
  type TtsFloatingDockSide,
  type TtsFloatingPositionRatio
} from '../services/ttsFloatingPosition.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import TtsChevronMorphIcon from './TtsChevronMorphIcon.vue';
import TtsPlayPauseMorphIcon from './TtsPlayPauseMorphIcon.vue';
import TtsReturnCloseMorphIcon from './TtsReturnCloseMorphIcon.vue';

const QUICK_RATES = [0.75, 1.0, 1.25, 1.5, 2.0];
const DRAG_THRESHOLD_PX = 6;
const RATE_FEEDBACK_MS = 900;
const AUTO_COLLAPSE_MS = 4000;
const IDLE_DIM_MS = 3000;
const SPINNER_DELAY_MS = 300;
const SPINNER_MIN_DWELL_MS = 400;
const FALLBACK_EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';

const linearSupported = supportsLinearEasing();
const snapSpring = linearSupported
  ? createSpringLinearEasing({ stiffness: 260, damping: 0.92, epsilon: 0.004, samples: 36 })
  : { duration: 240, easing: FALLBACK_EASE };
const morphSpring = linearSupported
  ? createSpringLinearEasing({ stiffness: 300, damping: 0.96, epsilon: 0.004, samples: 32 })
  : { duration: 240, easing: FALLBACK_EASE };

const SNAP_FALLBACK_MS = Math.max(280, snapSpring.duration + 60);

const stageMotionStyle = {
  '--tts-snap-duration': `${snapSpring.duration}ms`,
  '--tts-snap-ease': snapSpring.easing,
  '--tts-morph-duration': `${morphSpring.duration}ms`,
  '--tts-morph-ease': morphSpring.easing
} as Record<string, string>;

const props = defineProps<{
  visible: boolean;
  inCurrentBook: boolean;
}>();

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { isCompact } = useViewport();
const { t } = useI18n();

const stageRef = shallowRef<HTMLElement | null>(null);
const pillRef = shallowRef<HTMLElement | null>(null);
const pillBodyRef = shallowRef<HTMLElement | null>(null);

const expanded = ref(false);
const isDragging = ref(false);
const isSnapping = ref(false);
const isPositioned = ref(false);
const isHovered = ref(false);
const isIdleDimmed = ref(false);
const dockSide = ref<TtsFloatingDockSide>('right');
const rateFeedbackActive = ref(false);
const posX = ref(0);
const posY = ref(0);
const rightOffset = ref(12);
const showSpinner = ref(false);

// 非响应式运行态：拖拽会话、观察器与定时器
let savedRatio: TtsFloatingPositionRatio | null = readStoredTtsFloatingPosition();
let resizeObserver: ResizeObserver | null = null;
let rateFeedbackTimer: ReturnType<typeof setTimeout> | null = null;
let autoCollapseTimer: ReturnType<typeof setTimeout> | null = null;
let idleDimTimer: ReturnType<typeof setTimeout> | null = null;
let snapFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let spinnerDelayTimer: ReturnType<typeof setTimeout> | null = null;
let spinnerHideTimer: ReturnType<typeof setTimeout> | null = null;
let spinnerShownAt = 0;
let pendingSnapSide: TtsFloatingDockSide | null = null;
let suppressNextClick = false;
let suppressResetTimer: ReturnType<typeof setTimeout> | null = null;
let activeFlipAnimations: Animation[] = [];

interface DragSession {
  pointerId: number;
  startClientX: number;
  startClientY: number;
  originX: number;
  originY: number;
  moved: boolean;
}
let dragSession: DragSession | null = null;

const rateLabel = computed(() => Number(tts.settings.rate).toFixed(2).replace(/\.?0+$/, ''));
const showReturnButton = computed(() => props.inCurrentBook && tts.followPaused && tts.isPlaying);
const secondaryButtonLabel = computed(() => (
  showReturnButton.value ? t('回到朗读位置') : t('停止听书')
));

const primaryButtonTitle = computed(() => {
  if (showSpinner.value) return t('合成中');
  return tts.isPlaying ? t('暂停 (R)') : t('播放 (R)');
});

const primaryButtonAriaLabel = computed(() => {
  if (showSpinner.value) return t('合成中');
  return tts.isPlaying ? t('暂停') : t('播放');
});

const sleepBadge = computed(() => {
  if (tts.sleepTimerMode === 'off') return '';
  if (tts.sleepTimerMode === 'chapter') return t('本章');
  const totalSec = Math.max(0, Math.ceil(tts.sleepTimerRemainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
});

const settingsButtonLabel = computed(() => (
  sleepBadge.value
    ? `${t('听书设置')} · ${t('定时关闭：{0}', { 0: sleepBadge.value })}`
    : t('听书设置')
));

const returnBookLabel = computed(() => (
  t('打开正在朗读的书籍：{0}', { 0: tts.bookTitle || t('未知书籍') })
));

const toggleButtonLabel = computed(() => (
  expanded.value ? t('收起听书控制') : t('展开听书控制')
));

const chevronDirection = computed<'left' | 'right'>(() => (
  (dockSide.value === 'right') === expanded.value ? 'right' : 'left'
));

const pillStyle = computed(() => {
  if (!isPositioned.value) return undefined;
  // 拖动与吸边动画期间统一以 left 坐标做平滑位移；静止贴右边时锚定 right，展开/收起自然向左生长
  if (!isDragging.value && !isSnapping.value && dockSide.value === 'right') {
    return {
      left: 'auto',
      right: '0px',
      transform: `translate3d(${Math.round(-rightOffset.value)}px, ${Math.round(posY.value)}px, 0)`
    };
  }
  return {
    left: '0px',
    right: 'auto',
    transform: `translate3d(${Math.round(posX.value)}px, ${Math.round(posY.value)}px, 0)`
  };
});

function readBounds(): TtsFloatingBounds | null {
  const pill = pillRef.value;
  if (!pill) return null;
  const stage = stageRef.value;
  const styles = stage ? getComputedStyle(stage) : null;
  const viewportWidth = stage?.clientWidth || window.innerWidth;
  const viewportHeight = stage?.clientHeight || window.innerHeight;
  const rect = pill.getBoundingClientRect();
  return {
    viewportWidth,
    viewportHeight,
    pillWidth: rect.width || pill.offsetWidth || 128,
    pillHeight: rect.height || pill.offsetHeight || 50,
    insetTop: styles ? (parseFloat(styles.paddingTop) || 0) : 12,
    insetBottom: styles ? (parseFloat(styles.paddingBottom) || 0) : 12,
    insetLeft: styles ? (parseFloat(styles.paddingLeft) || 0) : 12,
    insetRight: styles ? (parseFloat(styles.paddingRight) || 0) : 12,
    margin: 0
  };
}

function getDefaultBottomOffset(): number {
  return isCompact.value ? 76 : 64;
}

function applyCoords(x: number, y: number, bounds: TtsFloatingBounds) {
  const clamped = clampTtsFloatingCoords(x, y, bounds);
  posX.value = clamped.x;
  posY.value = clamped.y;
  rightOffset.value = Math.max(0, bounds.viewportWidth - (clamped.x + bounds.pillWidth));
  return clamped;
}

function persistDockedPosition(side: TtsFloatingDockSide, y: number, bounds: TtsFloatingBounds) {
  const dockedX = side === 'right'
    ? Math.max(0, bounds.viewportWidth - bounds.insetRight - bounds.pillWidth)
    : bounds.insetLeft;
  const raw = coordsToRatio(dockedX, y, bounds);
  const ratio: TtsFloatingPositionRatio = {
    xRatio: side === 'right' ? 1 : 0,
    yRatio: raw.yRatio
  };
  savedRatio = ratio;
  writeStoredTtsFloatingPosition(ratio);
}

function syncPositionFromBounds() {
  const bounds = readBounds();
  if (!bounds) return;
  if (!isPositioned.value) {
    if (savedRatio) {
      const side = resolveDockSideFromRatio(savedRatio);
      dockSide.value = side;
      const docked = getDockedTtsFloatingCoords(side, savedRatio.yRatio, bounds);
      applyCoords(docked.x, docked.y, bounds);
    } else {
      dockSide.value = 'right';
      const initial = getDefaultTtsFloatingCoords(bounds, getDefaultBottomOffset());
      applyCoords(initial.x, initial.y, bounds);
    }
    isPositioned.value = true;
    scheduleIdleDim();
    return;
  }

  // 静止停靠态在尺寸变化（如展开、显示回跳钮）时保持贴边与安全区夹紧
  const targetX = dockSide.value === 'right'
    ? bounds.viewportWidth - Math.max(0, bounds.insetRight) - bounds.pillWidth
    : Math.max(0, bounds.insetLeft);
  applyCoords(targetX, posY.value, bounds);
}

function cancelFlipAnimations() {
  for (const anim of activeFlipAnimations) {
    try { anim.cancel(); } catch {}
  }
  activeFlipAnimations = [];
}

function captureBodyChildOffsets(): Map<HTMLElement, number> {
  const map = new Map<HTMLElement, number>();
  const body = pillBodyRef.value;
  if (!body) return map;
  const bodyLeft = body.getBoundingClientRect().left;
  const items = body.querySelectorAll(':scope > .tts-pill-btn, :scope > .tts-pill-aux > .tts-pill-aux-inner > *');
  for (const child of Array.from(items)) {
    if (child instanceof HTMLElement) {
      map.set(child, child.getBoundingClientRect().left - bodyLeft);
    }
  }
  return map;
}

function runBodyFlipFrom(beforeOffsets: Map<HTMLElement, number>) {
  if (!beforeOffsets.size || prefersReducedMotion()) return;
  const body = pillBodyRef.value;
  if (!body) return;
  cancelFlipAnimations();
  const bodyLeft = body.getBoundingClientRect().left;
  for (const [el, prevOffset] of beforeOffsets) {
    if (!body.contains(el) || typeof el.animate !== 'function') continue;
    const nextOffset = el.getBoundingClientRect().left - bodyLeft;
    const dx = prevOffset - nextOffset;
    if (Math.abs(dx) < 1) continue;
    const anim = el.animate(
      [
        { transform: `translate3d(${dx}px, 0, 0)` },
        { transform: 'translate3d(0, 0, 0)' }
      ],
      {
        duration: snapSpring.duration,
        easing: snapSpring.easing
      }
    );
    activeFlipAnimations.push(anim);
    anim.onfinish = () => {
      activeFlipAnimations = activeFlipAnimations.filter(a => a !== anim);
    };
  }
}

function clearAutoCollapseTimer() {
  if (autoCollapseTimer) {
    clearTimeout(autoCollapseTimer);
    autoCollapseTimer = null;
  }
}

function scheduleAutoCollapse() {
  clearAutoCollapseTimer();
  if (!props.visible || !expanded.value || isHovered.value || isDragging.value || ui.ttsOpen) return;
  autoCollapseTimer = setTimeout(() => {
    autoCollapseTimer = null;
    if (expanded.value && !isHovered.value && !isDragging.value && !ui.ttsOpen) {
      expanded.value = false;
    }
  }, AUTO_COLLAPSE_MS);
}

function clearIdleDimTimer() {
  if (idleDimTimer) {
    clearTimeout(idleDimTimer);
    idleDimTimer = null;
  }
}

function scheduleIdleDim() {
  clearIdleDimTimer();
  if (!props.visible || expanded.value || isDragging.value || isSnapping.value || isHovered.value || ui.ttsOpen) {
    isIdleDimmed.value = false;
    return;
  }
  idleDimTimer = setTimeout(() => {
    idleDimTimer = null;
    if (props.visible && !expanded.value && !isDragging.value && !isSnapping.value && !isHovered.value && !ui.ttsOpen) {
      isIdleDimmed.value = true;
    }
  }, IDLE_DIM_MS);
}

function wakePill() {
  isIdleDimmed.value = false;
  if (expanded.value) {
    scheduleAutoCollapse();
  } else {
    scheduleIdleDim();
  }
}

function onPointerEnter() {
  isHovered.value = true;
  isIdleDimmed.value = false;
  clearIdleDimTimer();
  clearAutoCollapseTimer();
}

function onPointerLeave() {
  isHovered.value = false;
  if (expanded.value) {
    scheduleAutoCollapse();
  } else {
    scheduleIdleDim();
  }
}

function finishSnapAnimation() {
  if (snapFallbackTimer) {
    clearTimeout(snapFallbackTimer);
    snapFallbackTimer = null;
  }
  if (!isSnapping.value) return;
  const targetSide = pendingSnapSide ?? dockSide.value;
  pendingSnapSide = null;
  isSnapping.value = false;
  dockSide.value = targetSide;
  const bounds = readBounds();
  if (bounds) {
    const snapped = snapTtsFloatingToEdge(
      targetSide === 'right' ? bounds.viewportWidth : 0,
      posY.value,
      bounds
    );
    applyCoords(snapped.x, snapped.y, bounds);
    persistDockedPosition(targetSide, snapped.y, bounds);
  }
  scheduleIdleDim();
}

function onPillTransitionEnd(event: TransitionEvent) {
  if (isSnapping.value && event.target === pillRef.value && event.propertyName === 'transform') {
    finishSnapAnimation();
  }
}

function toggleExpanded() {
  if (isSnapping.value) finishSnapAnimation();
  expanded.value = !expanded.value;
  wakePill();
}

function onTogglePlayPause() {
  wakePill();
  void tts.togglePlayPause();
}

function onNextSentence() {
  wakePill();
  void tts.nextSentence();
}

function onToggleSettings() {
  wakePill();
  ui.toggleTts();
}

function onSecondaryAction() {
  if (showReturnButton.value) {
    wakePill();
    void tts.returnToSpeakingPosition();
    return;
  }
  void tts.stop();
}

function cycleRate() {
  wakePill();
  const cur = tts.settings.rate;
  const next = QUICK_RATES.find(r => r > cur + 0.01) ?? QUICK_RATES[0];
  void tts.updateSettings({ rate: next });
  rateFeedbackActive.value = true;
  if (rateFeedbackTimer) clearTimeout(rateFeedbackTimer);
  rateFeedbackTimer = setTimeout(() => {
    rateFeedbackActive.value = false;
    rateFeedbackTimer = null;
  }, RATE_FEEDBACK_MS);
}

function clearSuppressNextClickSoon() {
  if (suppressResetTimer) clearTimeout(suppressResetTimer);
  suppressResetTimer = setTimeout(() => {
    suppressNextClick = false;
    suppressResetTimer = null;
  }, 80);
}

function cleanupWindowDragListeners() {
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
}

function onPointerDown(event: PointerEvent) {
  wakePill();
  if (event.pointerType === 'mouse' && event.button !== 0) return;
  const pill = pillRef.value;
  const bounds = readBounds();
  if (!pill || !bounds) return;

  if (isSnapping.value) finishSnapAnimation();
  cancelFlipAnimations();
  const rect = pill.getBoundingClientRect();
  posX.value = rect.left;
  posY.value = rect.top;

  suppressNextClick = false;
  if (suppressResetTimer) {
    clearTimeout(suppressResetTimer);
    suppressResetTimer = null;
  }

  dragSession = {
    pointerId: event.pointerId,
    startClientX: event.clientX,
    startClientY: event.clientY,
    originX: rect.left,
    originY: rect.top,
    moved: false
  };

  // 不提前 setPointerCapture，以免 WebKit 吞掉子按钮的 click
  window.addEventListener('pointermove', onWindowPointerMove, { passive: false });
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}

function onWindowPointerMove(event: PointerEvent) {
  if (!dragSession || event.pointerId !== dragSession.pointerId) return;
  const dx = event.clientX - dragSession.startClientX;
  const dy = event.clientY - dragSession.startClientY;

  if (!dragSession.moved) {
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    dragSession.moved = true;
    isDragging.value = true;
    isIdleDimmed.value = false;
    clearIdleDimTimer();
    clearAutoCollapseTimer();
    suppressNextClick = true;
  }

  if (event.cancelable) event.preventDefault();
  const bounds = readBounds();
  if (!bounds) return;
  applyCoords(dragSession.originX + dx, dragSession.originY + dy, bounds);
}

function onWindowPointerUp(event: PointerEvent) {
  if (!dragSession || event.pointerId !== dragSession.pointerId) return;
  const didMove = dragSession.moved;
  dragSession = null;
  isDragging.value = false;
  cleanupWindowDragListeners();

  if (!didMove) return;

  clearSuppressNextClickSoon();
  const bounds = readBounds();
  if (!bounds) return;
  const snapped = snapTtsFloatingToEdge(posX.value, posY.value, bounds);
  const deltaX = Math.abs(snapped.x - posX.value);
  const sideChanged = snapped.side !== dockSide.value;
  const beforeOffsets = sideChanged ? captureBodyChildOffsets() : null;

  if (prefersReducedMotion() || deltaX < 1) {
    dockSide.value = snapped.side;
    applyCoords(snapped.x, snapped.y, bounds);
    persistDockedPosition(snapped.side, snapped.y, bounds);
    if (beforeOffsets) {
      void nextTick(() => runBodyFlipFrom(beforeOffsets));
    }
    wakePill();
    return;
  }

  // 松手吸边瞬间同步切换目标侧镜像，并在飞向边缘期间完成按钮 FLIP 平滑换位
  dockSide.value = snapped.side;
  pendingSnapSide = snapped.side;
  isSnapping.value = true;
  applyCoords(snapped.x, snapped.y, bounds);
  if (beforeOffsets) {
    void nextTick(() => runBodyFlipFrom(beforeOffsets));
  }
  if (snapFallbackTimer) clearTimeout(snapFallbackTimer);
  snapFallbackTimer = setTimeout(finishSnapAnimation, SNAP_FALLBACK_MS);
}

function onClickCapture(event: MouseEvent) {
  if (!suppressNextClick) return;
  event.preventDefault();
  event.stopPropagation();
  suppressNextClick = false;
  if (suppressResetTimer) {
    clearTimeout(suppressResetTimer);
    suppressResetTimer = null;
  }
}

function onOutsidePointerDown(event: PointerEvent) {
  if (!props.visible || !expanded.value || isDragging.value) return;
  const pill = pillRef.value;
  const target = event.target as Node | null;
  if (pill && target && pill.contains(target)) return;
  const drawer = document.getElementById('reader-tts-drawer');
  if (drawer && target && drawer.contains(target)) return;
  expanded.value = false;
}

function onViewportResize() {
  if (!props.visible || !isPositioned.value) return;
  const bounds = readBounds();
  if (!bounds) return;
  if (isDragging.value) {
    applyCoords(posX.value, posY.value, bounds);
    return;
  }
  if (isSnapping.value) finishSnapAnimation();
  if (savedRatio) {
    const side = resolveDockSideFromRatio(savedRatio);
    dockSide.value = side;
    const docked = getDockedTtsFloatingCoords(side, savedRatio.yRatio, bounds);
    applyCoords(docked.x, docked.y, bounds);
  } else {
    dockSide.value = 'right';
    const target = getDefaultTtsFloatingCoords(bounds, getDefaultBottomOffset());
    applyCoords(target.x, target.y, bounds);
  }
}

function observePillSize() {
  resizeObserver?.disconnect();
  const pill = pillRef.value;
  if (!pill || typeof ResizeObserver === 'undefined') return;
  resizeObserver = new ResizeObserver(() => {
    if (!props.visible || isDragging.value || isSnapping.value) return;
    syncPositionFromBounds();
  });
  resizeObserver.observe(pill);
}

function clearSpinnerTimers() {
  if (spinnerDelayTimer) {
    clearTimeout(spinnerDelayTimer);
    spinnerDelayTimer = null;
  }
  if (spinnerHideTimer) {
    clearTimeout(spinnerHideTimer);
    spinnerHideTimer = null;
  }
}

function resetSpinnerImmediately() {
  clearSpinnerTimers();
  showSpinner.value = false;
  spinnerShownAt = 0;
}

function onAfterLeave() {
  resizeObserver?.disconnect();
  cancelFlipAnimations();
  resetSpinnerImmediately();
  isSnapping.value = false;
  pendingSnapSide = null;
  isIdleDimmed.value = false;
  isHovered.value = false;
  clearAutoCollapseTimer();
  clearIdleDimTimer();
  if (snapFallbackTimer) {
    clearTimeout(snapFallbackTimer);
    snapFallbackTimer = null;
  }
}

watch(
  () => tts.status,
  status => {
    if (status === 'loading') {
      if (spinnerHideTimer) {
        clearTimeout(spinnerHideTimer);
        spinnerHideTimer = null;
      }
      if (showSpinner.value || spinnerDelayTimer) return;
      spinnerDelayTimer = setTimeout(() => {
        spinnerDelayTimer = null;
        if (tts.status === 'loading') {
          showSpinner.value = true;
          spinnerShownAt = performance.now();
        }
      }, SPINNER_DELAY_MS);
      return;
    }

    if (status === 'playing') {
      if (spinnerDelayTimer) {
        clearTimeout(spinnerDelayTimer);
        spinnerDelayTimer = null;
      }
      if (!showSpinner.value) return;
      const remaining = SPINNER_MIN_DWELL_MS - (performance.now() - spinnerShownAt);
      if (remaining <= 0) {
        showSpinner.value = false;
        spinnerShownAt = 0;
      } else if (!spinnerHideTimer) {
        spinnerHideTimer = setTimeout(() => {
          spinnerHideTimer = null;
          if (tts.status !== 'loading') {
            showSpinner.value = false;
            spinnerShownAt = 0;
          }
        }, remaining);
      }
      return;
    }

    // 暂停、停止或报错时立即清除圆环，不拖延退出
    resetSpinnerImmediately();
  },
  { immediate: true }
);

watch(
  () => props.visible,
  async visible => {
    if (!visible) {
      clearAutoCollapseTimer();
      clearIdleDimTimer();
      resetSpinnerImmediately();
      return;
    }
    await nextTick();
    syncPositionFromBounds();
    observePillSize();
    wakePill();
  },
  { immediate: true }
);

watch(
  () => tts.isActive,
  active => {
    if (!active) {
      expanded.value = false;
      isIdleDimmed.value = false;
    }
  }
);

watch(expanded, isExp => {
  if (isExp) {
    isIdleDimmed.value = false;
    clearIdleDimTimer();
    scheduleAutoCollapse();
  } else {
    clearAutoCollapseTimer();
    scheduleIdleDim();
  }
});

watch(
  () => ui.ttsOpen,
  open => {
    if (open) {
      isIdleDimmed.value = false;
      clearIdleDimTimer();
      clearAutoCollapseTimer();
    } else if (expanded.value) {
      scheduleAutoCollapse();
    } else {
      scheduleIdleDim();
    }
  }
);

// 翻页或切换书籍时，展开态自动收起，避免遮挡新页面正文
watch(
  () => [reader.currentIndex, reader.currentBook?.id],
  () => {
    if (expanded.value && !ui.ttsOpen) {
      expanded.value = false;
    }
  }
);

// 翻离当前朗读页出现回跳钮时，先唤醒不透明以便用户第一时间注意到
watch(showReturnButton, show => {
  if (show) wakePill();
});

onMounted(() => {
  window.addEventListener('resize', onViewportResize);
  window.visualViewport?.addEventListener('resize', onViewportResize);
  window.addEventListener('pointerdown', onOutsidePointerDown, true);
});

onBeforeUnmount(() => {
  cleanupWindowDragListeners();
  cancelFlipAnimations();
  resetSpinnerImmediately();
  resizeObserver?.disconnect();
  resizeObserver = null;
  clearAutoCollapseTimer();
  clearIdleDimTimer();
  if (rateFeedbackTimer) {
    clearTimeout(rateFeedbackTimer);
    rateFeedbackTimer = null;
  }
  if (suppressResetTimer) {
    clearTimeout(suppressResetTimer);
    suppressResetTimer = null;
  }
  if (snapFallbackTimer) {
    clearTimeout(snapFallbackTimer);
    snapFallbackTimer = null;
  }
  window.removeEventListener('resize', onViewportResize);
  window.visualViewport?.removeEventListener('resize', onViewportResize);
  window.removeEventListener('pointerdown', onOutsidePointerDown, true);
});
</script>

<style scoped>
.tts-floating-stage {
  position: fixed;
  inset: 0;
  z-index: 52;
  padding-top: calc(max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px)) + 12px);
  padding-right: calc(env(safe-area-inset-right, 0px) + 12px);
  padding-bottom: calc(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)) + 12px);
  padding-left: calc(env(safe-area-inset-left, 0px) + 12px);
  pointer-events: none;
}

.tts-floating-pill {
  position: fixed;
  top: 0;
  left: 0;
  max-width: calc(100vw - 24px);
  pointer-events: auto;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  cursor: grab;
  will-change: transform;
  visibility: hidden;
}

.tts-floating-pill.is-positioned {
  visibility: visible;
}

.tts-floating-pill.is-snapping {
  transition: transform var(--tts-snap-duration, 240ms) var(--tts-snap-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

.tts-floating-pill.is-dragging {
  cursor: grabbing;
}

.tts-floating-pill-body {
  display: inline-flex;
  align-items: center;
  gap: 0;
  max-width: 100%;
  padding: 5px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  box-shadow:
    0 1px 3px -1px color-mix(in oklab, var(--md-shadow-color-soft) 10%, transparent),
    0 6px 16px -8px color-mix(in oklab, var(--md-shadow-color-soft) 16%, transparent);
  opacity: 1;
  transform: translate3d(0, 0, 0) scale(1);
  transform-origin: left center;
  will-change: transform, opacity;
  transition:
    box-shadow 180ms var(--md-ease-emphasized),
    opacity 260ms var(--md-ease-emphasized);
}

.tts-floating-pill.is-right-docked .tts-floating-pill-body {
  flex-direction: row-reverse;
  transform-origin: right center;
}

.tts-floating-pill.is-idle-dimmed .tts-floating-pill-body {
  opacity: 0.45;
  box-shadow:
    0 1px 4px -2px color-mix(in oklab, var(--md-shadow-color-soft) 8%, transparent);
}

/* 闲置休眠时收拢次按钮与展开区，仅留贴边主播放/暂停圆球 */
.tts-pill-aux {
  display: grid;
  grid-template-columns: 1fr;
  opacity: 1;
  transition:
    grid-template-columns var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 180ms var(--md-ease-emphasized);
}

.tts-pill-aux.is-dormant {
  grid-template-columns: 0fr;
  opacity: 0;
}

.tts-pill-aux-inner {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
  padding-left: 2px;
  transform: translate3d(0, 0, 0);
  transition: transform var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

.tts-floating-pill.is-right-docked .tts-pill-aux-inner {
  flex-direction: row-reverse;
  padding-left: 0;
  padding-right: 2px;
}

.tts-pill-aux.is-dormant .tts-pill-aux-inner {
  transform: translate3d(-8px, 0, 0);
}

.tts-floating-pill.is-right-docked .tts-pill-aux.is-dormant .tts-pill-aux-inner {
  transform: translate3d(8px, 0, 0);
}

.tts-floating-pill.is-dragging .tts-floating-pill-body {
  opacity: 1;
  box-shadow:
    0 4px 12px -4px color-mix(in oklab, var(--md-shadow-color-soft) 16%, transparent),
    0 12px 24px -12px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent);
}

.tts-pill-btn {
  position: relative;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--md-on-surface);
  transition: color 220ms var(--md-ease-emphasized);
}

.tts-pill-btn.is-primary {
  width: 38px;
  height: 38px;
  --icon-button-background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-pill-btn.is-return {
  color: var(--md-primary);
}

.tts-pill-btn.is-active {
  --icon-button-background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.tts-pill-btn.is-toggle {
  --icon-button-background: color-mix(in oklab, var(--md-surface-high) 72%, transparent);
}

.tts-pill-btn:disabled {
  opacity: 0.35;
}


.tts-pill-sleep-dot {
  position: absolute;
  top: 7px;
  right: 7px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--md-primary);
  pointer-events: none;
}

/* 展开控制区：网格宽度弹簧展开 + 内部按钮方向滑入 */
.tts-pill-extras {
  display: grid;
  grid-template-columns: 0fr;
  opacity: 0;
  margin-inline: -1px;
  transition:
    grid-template-columns var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    margin-inline var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 180ms var(--md-ease-emphasized);
}

.tts-pill-extras.is-expanded {
  grid-template-columns: 1fr;
  opacity: 1;
  margin-inline: 0;
}

.tts-pill-extras-inner {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
  padding-inline: 1px 2px;
  transform: translate3d(-8px, 0, 0);
  transition: transform var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

.tts-floating-pill.is-right-docked .tts-pill-extras-inner {
  flex-direction: row-reverse;
  padding-inline: 2px 1px;
  transform: translate3d(8px, 0, 0);
}

.tts-pill-extras.is-expanded .tts-pill-extras-inner {
  transform: translate3d(0, 0, 0);
}

.tts-pill-rate {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 54px;
  height: 34px;
  padding: 0 6px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 180ms var(--md-ease-emphasized),
    color 180ms var(--md-ease-emphasized);
}

.tts-pill-rate.is-active {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.tts-pill-rate:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.tts-pill-tabular {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.tts-pill-spinner-wrap {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}

.tts-pill-spinner {
  width: 20px;
  height: 20px;
  flex: none;
  animation: tts-pill-rotate 1.4s linear infinite;
}

.tts-pill-spinner-track {
  fill: none;
  stroke: color-mix(in oklab, currentColor 24%, transparent);
  stroke-width: 2.6;
}

.tts-pill-spinner-arc {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.6;
  stroke-linecap: round;
  stroke-dasharray: 4 56;
  stroke-dashoffset: 0;
  animation: tts-pill-dash 1.4s ease-in-out infinite;
}

@keyframes tts-pill-rotate {
  to {
    transform: rotate(360deg);
  }
}

@keyframes tts-pill-dash {
  0% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: 0;
  }
  50% {
    stroke-dasharray: 38 56;
    stroke-dashoffset: -14;
  }
  100% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: -56.5;
  }
}

/* 主按钮图标微缩放交叉淡入淡出 */
.tts-icon-swap-enter-active,
.tts-icon-swap-leave-active {
  transition:
    opacity 140ms var(--md-ease-emphasized),
    transform 140ms var(--md-ease-emphasized);
}

.tts-icon-swap-enter-from,
.tts-icon-swap-leave-to {
  opacity: 0;
  transform: scale(0.82);
}

/* 整体入场 / 退场：从停靠侧边轻滑入 + 微缩放淡入，不干扰外层定位 transform */
.tts-pill-pop-enter-active,
.tts-pill-pop-leave-active {
  transition: opacity var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1));
}

.tts-pill-pop-enter-active .tts-floating-pill-body,
.tts-pill-pop-leave-active .tts-floating-pill-body {
  transition:
    transform var(--tts-morph-duration, 240ms) var(--tts-morph-ease, cubic-bezier(0.22, 1, 0.36, 1)),
    opacity 180ms var(--md-ease-emphasized);
}

.tts-pill-pop-enter-from .tts-floating-pill-body,
.tts-pill-pop-leave-to .tts-floating-pill-body {
  opacity: 0;
  transform: translate3d(-12px, 0, 0) scale(0.92);
}

.tts-pill-pop-enter-from.is-right-docked .tts-floating-pill-body,
.tts-pill-pop-leave-to.is-right-docked .tts-floating-pill-body {
  transform: translate3d(12px, 0, 0) scale(0.92);
}

@media (hover: hover) and (pointer: fine) {
  .tts-pill-rate:hover:not(.is-active) {
    background: var(--md-surface-high);
  }
}

@media (max-width: 899px) {
  .tts-floating-pill-body {
    padding: 5px;
  }
  .tts-pill-btn {
    width: 36px;
    height: 36px;
  }
  .tts-pill-btn.is-primary {
    width: 38px;
    height: 38px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-floating-pill,
  .tts-floating-pill.is-snapping,
  .tts-floating-pill-body,
  .tts-pill-aux,
  .tts-pill-aux-inner,
  .tts-pill-btn,
  .tts-pill-extras,
  .tts-pill-extras-inner,
  .tts-pill-rate,
  .tts-icon-swap-enter-active,
  .tts-icon-swap-leave-active,
  .tts-pill-pop-enter-active,
  .tts-pill-pop-leave-active,
  .tts-pill-pop-enter-active .tts-floating-pill-body,
  .tts-pill-pop-leave-active .tts-floating-pill-body {
    transition: none;
  }

  .tts-pill-spinner {
    animation-duration: 2.4s;
  }

  .tts-pill-spinner-arc {
    animation: none;
    stroke-dasharray: 18 56;
    stroke-dashoffset: 0;
  }
}
</style>
