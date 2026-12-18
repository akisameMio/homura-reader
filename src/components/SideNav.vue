<template>
  <!-- 桌面：浮动圆角侧栏，可在「图标 + 文字」与折叠窄栏之间切换 -->
  <aside
    v-if="!isCompact"
    ref="desktopRailRef"
    class="sidenav"
    :class="{ 'is-collapsed': collapsed }"
    @scroll.passive="hideDesktopTooltip"
  >
    <div class="sidenav-head">
      <button
        type="button"
        class="sidenav-brand"
        :title="t('HOMURA · 返回主页')"
        :aria-label="t('HOMURA，返回主页')"
        @click="select('shelf')"
      >
        <span class="sidenav-icon-slot"><img :src="logoUrl" alt="" draggable="false" /></span>
        <span class="sidenav-label sidenav-wordmark" aria-hidden="true">HOMURA</span>
      </button>
    </div>

    <nav ref="desktopNavRef" class="sidenav-list" :aria-label="t('主导航')">
      <span
        v-show="desktopActiveIndex >= 0"
        ref="desktopIndicatorRef"
        class="sidenav-indicator"
        aria-hidden="true"
      ></span>
      <MdIconButton
        v-for="item in navItems"
        :key="item.key"
        class="sidenav-item"
        :class="{ 'is-active': active === item.key }"
        :animate-icon="collapsed"
        :hover-layer="collapsed && active !== item.key"
        preserve-user-activation
        :aria-label="t(item.label)"
        :aria-current="active === item.key ? 'page' : undefined"
        @pointermove="onDesktopPointerMove($event, item.label)"
        @pointerleave="hideDesktopTooltip"
        @pointerdown="hideDesktopTooltip"
        @click="select(item.key)"
      >
        <MdIcon :name="item.icon" :filled="active === item.key" />
        <template #label>
          <span class="sidenav-label-clip" aria-hidden="true">
            <span class="sidenav-label">{{ t(item.label) }}</span>
          </span>
        </template>
      </MdIconButton>
    </nav>

    <MdIconButton
      class="sidenav-icon-btn"
      :animate-icon="collapsed"
      :hover-layer="collapsed"
      :aria-label="collapsed ? t('展开侧栏') : t('折叠侧栏')"
      :aria-expanded="!collapsed"
      :press-scale="0.94"
      @pointermove="onDesktopPointerMove($event, '展开侧栏')"
      @pointerleave="hideDesktopTooltip"
      @pointerdown="hideDesktopTooltip"
      @click="toggleSidebar"
    >
      <MdIcon :name="collapsed ? 'menu' : 'menu_open'" />
      <template #label>
        <span class="sidenav-label-clip" aria-hidden="true">
          <span class="sidenav-label">{{ t('折叠侧栏') }}</span>
        </span>
      </template>
    </MdIconButton>

    <Teleport to="body">
      <span
        v-if="desktopTooltip"
        class="sidenav-tooltip"
        :style="{ left: `${desktopTooltip.left}px`, top: `${desktopTooltip.top}px` }"
        aria-hidden="true"
      >{{ t(desktopTooltip.label) }}</span>
    </Teleport>
  </aside>

  <!-- 手机：悬浮胶囊 / 标准底栏 -->
  <Teleport v-else to="#homura-mobile-nav-root">
    <nav
      ref="mobileNavRef"
      class="mobile-nav"
      :class="{ 'is-docked': isDocked }"
      :aria-label="t('主导航')"
      @pointerdown="onMobilePointerDown"
      @lostpointercapture="onMobilePointerUp"
    >
      <template v-if="!isDocked">
        <span
          ref="mobileIndicatorRef"
          class="mobile-nav-indicator"
          :class="{ 'is-ready': mobileReady, 'is-pressed': indicatorPressed, 'is-dragging': indicatorDragging, 'is-animating': indicatorAnimating }"
          aria-hidden="true"
        ></span>
        <div
          ref="mobileBaseLayerRef"
          class="mobile-nav-visual-layer is-base"
          aria-hidden="true"
        >
          <span
            v-for="item in navItems"
            :key="item.key"
            class="mobile-nav-visual-item"
          >
            <span class="mobile-nav-icon">
              <MdIcon :name="item.icon" :filled="false" />
            </span>
            <span class="mobile-nav-label">{{ t(item.label) }}</span>
          </span>
        </div>
        <div
          ref="mobileActiveLayerRef"
          class="mobile-nav-visual-layer is-active-layer"
          :class="{ 'is-ready': mobileReady }"
          aria-hidden="true"
        >
          <span
            v-for="item in navItems"
            :key="item.key"
            class="mobile-nav-visual-item"
          >
            <span class="mobile-nav-icon">
              <MdIcon :name="item.icon" filled />
            </span>
            <span class="mobile-nav-label">{{ t(item.label) }}</span>
          </span>
        </div>
        <button
          v-for="item in navItems"
          :key="item.key"
          type="button"
          class="mobile-nav-item"
          :class="{ 'is-active': active === item.key }"
          :aria-label="t(item.label)"
          :title="t(item.label)"
          :aria-current="active === item.key ? 'page' : undefined"
          @click="onMobileItemClick($event, item.key)"
        ></button>
      </template>
      <template v-else>
        <button
          v-for="item in navItems"
          :key="item.key"
          type="button"
          class="mobile-nav-item"
          :class="{ 'is-active': active === item.key }"
          :title="t(item.label)"
          :aria-current="active === item.key ? 'page' : undefined"
          @click="onMobileItemClick($event, item.key)"
        >
          <span class="mobile-nav-icon">
            <MdIcon :name="item.icon" :filled="active === item.key" />
          </span>
          <span class="mobile-nav-label">{{ t(item.label) }}</span>
        </button>
      </template>
    </nav>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useViewport } from '../composables/useViewport.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import { useThemeStore } from '../stores/theme.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const SIDEBAR_STORAGE_KEY = 'homura_sidenav_collapsed';

const { isCompact } = useViewport();
const theme = useThemeStore();
const isDocked = computed(() => theme.mobileNavStyle === 'docked');
const props = defineProps({
  active: { type: String, default: 'shelf' }
});
const emit = defineEmits(['nav']);

const logoUrl = import.meta.env.BASE_URL + 'splash-icon.png';

// 记住上次的展开/折叠选择，第一次使用默认展开。
function readCollapsed() {
  try {
    const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (saved === '1') return true;
    if (saved === '0') return false;
  } catch (e) {}
  return false;
}

const collapsed = ref(readCollapsed());

const desktopRailRef = shallowRef<HTMLElement | null>(null);
const desktopNavRef = shallowRef<HTMLElement | null>(null);
const desktopIndicatorRef = shallowRef<HTMLElement | null>(null);
const mobileNavRef = shallowRef<HTMLElement | null>(null);
const mobileIndicatorRef = shallowRef<HTMLElement | null>(null);
const mobileBaseLayerRef = shallowRef<HTMLElement | null>(null);
const mobileActiveLayerRef = shallowRef<HTMLElement | null>(null);
const mobileReady = ref(false);
const indicatorDragging = ref(false);
const indicatorPressed = ref(false);
const indicatorAnimating = ref(false);

let measureFrame = 0;

const navItems = [
  { key: 'shelf', label: '书架', icon: 'local_library' },
  { key: 'stats', label: '统计', icon: 'bar_chart' },
  { key: 'favorite', label: '收藏', icon: 'star' },
  { key: 'settings', label: '设置', icon: 'settings' }
];

const desktopActiveIndex = computed(() => navItems.findIndex(item => item.key === props.active));
const desktopTravel = makeAxis(0, 460, 34 / (2 * Math.sqrt(460)));
const desktopAxes = [desktopTravel];
let desktopMotionPreference: MediaQueryList | undefined;
let stopDesktopSpring: (() => void) | undefined;

function paintDesktopIndicator() {
  const position = Math.max(0, Math.min(navItems.length - 1, desktopTravel.pos));
  const indicator = desktopIndicatorRef.value;
  // 以槽位为单位积分，侧栏变宽或页面滚动时无需测量 DOM。
  if (indicator) indicator.style.transform = `translateY(calc(${position} * var(--sidenav-row-step)))`;
}

function finishDesktopSpring() {
  stopDesktopSpring?.();
  stopDesktopSpring = undefined;
  desktopNavRef.value?.classList.remove('is-sliding');
  snapAxes(desktopAxes);
  paintDesktopIndicator();
}

watch([desktopNavRef, desktopActiveIndex], ([nav, index], [previousNav, previousIndex]) => {
  desktopTravel.target = Math.max(0, index);
  if (!nav || nav !== previousNav || index < 0 || previousIndex < 0 || desktopMotionPreference?.matches) {
    finishDesktopSpring();
    return;
  }
  if (stopDesktopSpring) return;
  nav.classList.add('is-sliding');
  stopDesktopSpring = runSpring(desktopAxes, paintDesktopIndicator, () => {
    stopDesktopSpring = undefined;
    nav.classList.remove('is-sliding');
  }, { maxStep: 1 / 240, posEpsilon: 0.001, velEpsilon: 0.02 });
}, { flush: 'post' });

function onDesktopMotionPreferenceChange(event: MediaQueryListEvent) {
  if (event.matches) finishDesktopSpring();
}

const desktopTooltip = ref<{ label: string; left: number; top: number } | null>(null);
let desktopTooltipAnchor: HTMLButtonElement | null = null;
let desktopTooltipTimer: ReturnType<typeof setTimeout> | undefined;

function hideDesktopTooltip() {
  clearTimeout(desktopTooltipTimer);
  desktopTooltipAnchor = null;
  desktopTooltip.value = null;
}

function onDesktopPointerMove(event: PointerEvent, label: string) {
  if (event.pointerType !== 'mouse' || event.buttons !== 0 || !collapsed.value) return;
  const button = event.currentTarget as HTMLButtonElement;
  const rail = desktopRailRef.value;
  if (!rail || button === desktopTooltipAnchor) return;
  if (rail.getAnimations().some(animation => 'transitionProperty' in animation && animation.transitionProperty === 'width')) return;

  hideDesktopTooltip();
  desktopTooltipAnchor = button;
  desktopTooltipTimer = setTimeout(() => {
    if (!button.matches(':hover')) {
      hideDesktopTooltip();
      return;
    }
    const { top, height } = button.getBoundingClientRect();
    desktopTooltip.value = { label, left: rail.getBoundingClientRect().right + 8, top: top + height / 2 };
  }, 350);
}

function onDesktopTooltipKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape') hideDesktopTooltip();
}

watch([desktopNavRef, desktopActiveIndex, collapsed], hideDesktopTooltip, { flush: 'sync' });

// ---------------- 手机底栏：Q 弹临界阻尼弹簧引擎 ----------------
// 半隐式欧拉积分：a = -k·x - c·v，c = 2ζ√k。ζ=1（临界阻尼，无过冲，最快回正）。
const MOBILE_DAMPING = 1.0;
const MOBILE_STIFF = 54;
const HOLD_GLASS_DELAY_MS = 110;

const springs = {
  x: { pos: 0, vel: 0, target: 0, stiffness: 120 },
  sx: { pos: 1, vel: 0, target: 1, stiffness: 54 },
  sy: { pos: 1, vel: 0, target: 1, stiffness: 54 }
};

let metrics = { tabCenters: [] as number[], minX: 0, maxX: 0, step: 1, pillWidth: 82, navWidth: 0, navHeight: 64 };
let mobileActiveIndex = 0;
let springRaf = 0;
let springLastT = 0;
let suppressNextMobileClick = false;

function measureMobileMetrics() {
  if (isDocked.value) return;
  const nav = mobileNavRef.value;
  if (!nav) return;
  const items = Array.from(nav.querySelectorAll<HTMLElement>('.mobile-nav-item'));
  if (!items.length) return;
  const pillWidth = Math.max(64, Math.round(items[0].offsetWidth));
  const indicator = mobileIndicatorRef.value;
  if (indicator) indicator.style.width = `${pillWidth}px`;
  const centers = items.map((it) => it.offsetLeft + (it.offsetWidth - pillWidth) / 2);
  metrics = {
    tabCenters: centers,
    minX: centers[0],
    maxX: centers[centers.length - 1],
    step: centers.length > 1 ? centers[1] - centers[0] : 1,
    pillWidth,
    navWidth: nav.offsetWidth,
    navHeight: nav.offsetHeight
  };
}

function springStep(s: { pos: number; vel: number; target: number; stiffness: number }, dt: number) {
  const k = s.stiffness;
  const c = 2 * MOBILE_DAMPING * Math.sqrt(k);
  const h = dt * 0.5;
  for (let i = 0; i < 2; i++) {
    const disp = s.pos - s.target;
    const acc = -k * disp - c * s.vel;
    s.vel += acc * h;
    s.pos += s.vel * h;
  }
}

function updateMobileMaskClip(x: number, rise: number, stretchX: number, squashY: number) {
  if (metrics.navWidth <= 0 || metrics.navHeight <= 0) return;
  const cx = x + metrics.pillWidth / 2;
  const cy = 4 + rise + 28;
  const halfW = (metrics.pillWidth * stretchX) / 2;
  const halfH = (56 * squashY) / 2;
  const left = cx - halfW;
  const right = cx + halfW;
  const top = cy - halfH;
  const bottom = cy + halfH;
  const rx = Math.max(0, Math.min(halfW, 28 * stretchX));
  const ry = Math.max(0, Math.min(halfH, 28 * squashY));

  const activeLayer = mobileActiveLayerRef.value;
  if (activeLayer) {
    const activeClip = `inset(${top.toFixed(2)}px ${(metrics.navWidth - right).toFixed(2)}px ${(metrics.navHeight - bottom).toFixed(2)}px ${left.toFixed(2)}px round ${rx.toFixed(2)}px / ${ry.toFixed(2)}px)`;
    activeLayer.style.clipPath = activeClip;
    activeLayer.style.setProperty('-webkit-clip-path', activeClip);
  }

  const baseLayer = mobileBaseLayerRef.value;
  if (baseLayer) {
    const pad = 40;
    const outerW = (metrics.navWidth + pad).toFixed(2);
    const outerH = (metrics.navHeight + pad).toFixed(2);
    const l = left.toFixed(2);
    const r = right.toFixed(2);
    const t = top.toFixed(2);
    const b = bottom.toFixed(2);
    const lRx = (left + rx).toFixed(2);
    const rRx = (right - rx).toFixed(2);
    const tRy = (top + ry).toFixed(2);
    const bRy = (bottom - ry).toFixed(2);
    const rxStr = rx.toFixed(2);
    const ryStr = ry.toFixed(2);
    const baseClip = `path(evenodd, "M -${pad} -${pad} H ${outerW} V ${outerH} H -${pad} Z M ${lRx} ${t} H ${rRx} A ${rxStr} ${ryStr} 0 0 1 ${r} ${tRy} V ${bRy} A ${rxStr} ${ryStr} 0 0 1 ${rRx} ${b} H ${lRx} A ${rxStr} ${ryStr} 0 0 1 ${l} ${bRy} V ${tRy} A ${rxStr} ${ryStr} 0 0 1 ${lRx} ${t} Z")`;
    baseLayer.style.clipPath = baseClip;
    baseLayer.style.setProperty('-webkit-clip-path', baseClip);
  }
}

function renderMobileIndicator(settled = false) {
  const indicator = mobileIndicatorRef.value;
  if (!indicator) return;
  const x = springs.x.pos;
  // 静止落位时退回二维 translate，避免 Android WebView 常驻合成层在后台被回收导致恢复首帧闪隐。
  if (settled && !indicatorPressed.value && !indicatorDragging.value) {
    indicator.style.transform = `translate(${x.toFixed(2)}px, 4px)`;
    updateMobileMaskClip(x, 0, 1, 1);
    return;
  }
  const scaleX = springs.sx.pos;
  const scaleY = springs.sy.pos;
  const speed = Math.min(Math.abs(springs.x.vel) / 340, 1);
  const stretchX = scaleX + speed * 0.24;
  const squashY = scaleY - speed * 0.12;
  // 拖拽态：气泡随挤压量上浮，探出导航栏上沿
  const rise = indicatorDragging.value ? -Math.max(0, squashY - 1) * 44 : 0;
  indicator.style.transform =
    `translate3d(${x.toFixed(2)}px, ${(4 + rise).toFixed(2)}px, 0) scale(${stretchX.toFixed(4)}, ${squashY.toFixed(4)})`;
  updateMobileMaskClip(x, rise, stretchX, squashY);
}

function startSpringLoop() {
  if (prefersReducedMotion()) {
    cancelAnimationFrame(springRaf);
    springRaf = 0;
    indicatorAnimating.value = false;
    snapAxes([springs.x, springs.sx, springs.sy]);
    renderMobileIndicator(true);
    return;
  }
  if (springRaf) return;
  indicatorAnimating.value = true;
  springLastT = performance.now();
  const tick = (now: number) => {
    const dt = Math.min((now - springLastT) / 1000, 0.032);
    springLastT = now;
    springStep(springs.x, dt);
    springStep(springs.sx, dt);
    springStep(springs.sy, dt);
    const settled =
      Math.abs(springs.x.vel) < 0.5 && Math.abs(springs.x.pos - springs.x.target) < 0.1 &&
      Math.abs(springs.sx.vel) < 0.01 && Math.abs(springs.sx.pos - springs.sx.target) < 0.002 &&
      Math.abs(springs.sy.vel) < 0.01 && Math.abs(springs.sy.pos - springs.sy.target) < 0.002;
    if (settled) {
      springs.x.pos = springs.x.target; springs.x.vel = 0;
      springs.sx.pos = springs.sx.target; springs.sx.vel = 0;
      springs.sy.pos = springs.sy.target; springs.sy.vel = 0;
      springRaf = 0;
      indicatorAnimating.value = false;
      renderMobileIndicator(true);
    } else {
      renderMobileIndicator(false);
      springRaf = requestAnimationFrame(tick);
    }
  };
  springRaf = requestAnimationFrame(tick);
}

function vibrateMobile(ms: number) {
  try {
    if (navigator.vibrate) navigator.vibrate(ms);
  } catch (e) {}
}

function mobileNearestIndexAt(x: number) {
  let best = 0;
  let bd = Infinity;
  metrics.tabCenters.forEach((c, i) => {
    const d = Math.abs(c - x);
    if (d < bd) { bd = d; best = i; }
  });
  return best;
}

function fingerToIndicatorX(clientX: number) {
  const nav = mobileNavRef.value;
  if (!nav) return metrics.minX;
  const rect = nav.getBoundingClientRect();
  if (!rect.width) return metrics.minX;
  // 换算到未缩放的导航栏局部坐标，按在任意 Tab 上起拖都紧跟手指中心。
  const localX = ((clientX - rect.left) / rect.width) * nav.offsetWidth - metrics.pillWidth / 2;
  return Math.max(metrics.minX, Math.min(metrics.maxX, localX));
}

function mobileSnapTo(i: number, mode: 'snap' | 'click') {
  mobileActiveIndex = i;
  springs.x.stiffness = 220;
  springs.sx.stiffness = MOBILE_STIFF;
  springs.sy.stiffness = MOBILE_STIFF;
  if (mode === 'snap') {
    springs.x.vel += mobileDrag.vx * 360;
    springs.sx.vel -= 0.8; springs.sy.vel -= 0.8;
  } else {
    springs.sx.vel += 1.2; springs.sy.vel += 1.2;
  }
  springs.x.target = metrics.tabCenters[i];
  springs.sx.target = 1.0; springs.sy.target = 1.0;
  startSpringLoop();
}

const mobileDrag = {
  down: false, dragging: false, pid: -1,
  startX: 0, lastX: 0, lastT: 0, vx: 0
};
let holdGlassTimer: ReturnType<typeof setTimeout> | null = null;
let interactingReleaseTimer: ReturnType<typeof setTimeout> | null = null;

function activateHoldGlass() {
  if (!mobileDrag.down || indicatorPressed.value) return;
  indicatorPressed.value = true;
  mobileNavRef.value?.classList.add('is-interacting');
  springs.sx.stiffness = 120; springs.sy.stiffness = 120;
  springs.sx.target = 1.1; springs.sy.target = 1.24;
  springs.sx.vel += 2.6; springs.sy.vel += 3.0;
  startSpringLoop();
}

function onMobilePointerDown(e: PointerEvent) {
  if (isDocked.value || mobileDrag.down || e.isPrimary === false) return;
  if (e.button !== undefined && e.button !== 0) return;
  suppressNextMobileClick = false;
  measureMobileMetrics();
  if (!metrics.tabCenters.length) return;
  if (holdGlassTimer) { clearTimeout(holdGlassTimer); holdGlassTimer = null; }
  if (interactingReleaseTimer) { clearTimeout(interactingReleaseTimer); interactingReleaseTimer = null; }
  mobileDrag.down = true;
  mobileDrag.dragging = false;
  indicatorDragging.value = false;
  mobileDrag.pid = e.pointerId;
  mobileDrag.startX = e.clientX;
  mobileDrag.lastX = e.clientX;
  mobileDrag.lastT = performance.now();
  mobileDrag.vx = 0;
  // 轻点直接切主题色胶囊不闪白；按住或拖动时才展开液态玻璃气泡。
  holdGlassTimer = setTimeout(() => {
    holdGlassTimer = null;
    activateHoldGlass();
  }, HOLD_GLASS_DELAY_MS);
  vibrateMobile(10);
  try { mobileNavRef.value?.setPointerCapture(e.pointerId); } catch (err) {}
  window.addEventListener('pointermove', onMobilePointerMove);
  window.addEventListener('pointerup', onMobilePointerUp);
  window.addEventListener('pointercancel', onMobilePointerUp);
}

function onMobilePointerMove(e: PointerEvent) {
  if (!mobileDrag.down || e.pointerId !== mobileDrag.pid) return;
  const dx = e.clientX - mobileDrag.startX;
  const now = performance.now();
  const dt = now - mobileDrag.lastT;
  if (!mobileDrag.dragging && Math.abs(dx) > 4) {
    if (holdGlassTimer) { clearTimeout(holdGlassTimer); holdGlassTimer = null; }
    mobileDrag.dragging = true;
    indicatorDragging.value = true;
    activateHoldGlass();
    springs.x.stiffness = 380;
    springs.sx.stiffness = 54;
    springs.sy.stiffness = 54;
  }
  if (!mobileDrag.dragging) return;
  if (dt > 0) {
    const iv = (e.clientX - mobileDrag.lastX) / dt;
    mobileDrag.vx = mobileDrag.vx * 0.65 + iv * 0.35;
    mobileDrag.lastX = e.clientX;
    mobileDrag.lastT = now;
  }
  const clampedX = fingerToIndicatorX(e.clientX);
  springs.x.target = clampedX;
  // 槽位之间：横向鼓起
  const progress = (clampedX - metrics.minX) / metrics.step;
  const dist = Math.abs(progress - Math.round(progress));
  const bulge = Math.sin(dist * Math.PI);
  springs.sx.target = 1.1 + bulge * 0.12;
  springs.sy.target = 1.24 - bulge * 0.06;
  // 越过槽位中心时触发触感反馈（视觉高亮由滑块实时蒙版裁切驱动）
  const nearest = mobileNearestIndexAt(clampedX);
  if (nearest !== mobileActiveIndex) {
    vibrateMobile(9);
    mobileActiveIndex = nearest;
  }
  startSpringLoop();
}

function onMobilePointerUp(e: PointerEvent) {
  if (!mobileDrag.down || e.pointerId !== mobileDrag.pid) return;
  mobileDrag.down = false;
  indicatorDragging.value = false;
  indicatorPressed.value = false;
  if (holdGlassTimer) { clearTimeout(holdGlassTimer); holdGlassTimer = null; }
  const nav = mobileNavRef.value;
  try { if (nav?.hasPointerCapture(e.pointerId)) nav.releasePointerCapture(e.pointerId); } catch (err) {}
  window.removeEventListener('pointermove', onMobilePointerMove);
  window.removeEventListener('pointerup', onMobilePointerUp);
  window.removeEventListener('pointercancel', onMobilePointerUp);
  if (e.type !== 'pointerup') {
    mobileDrag.vx = 0;
    mobileSnapTo(Math.max(0, navItems.findIndex(item => item.key === props.active)), 'snap');
  } else {
    if (performance.now() - mobileDrag.lastT > 100) mobileDrag.vx = 0;
    const projected = fingerToIndicatorX(e.clientX) + (mobileDrag.dragging ? mobileDrag.vx * 95 : 0);
    const targetIndex = mobileNearestIndexAt(projected);
    mobileSnapTo(targetIndex, mobileDrag.dragging ? 'snap' : 'click');
    suppressNextMobileClick = true;
    select(navItems[targetIndex].key);
  }
  mobileDrag.dragging = false;
  interactingReleaseTimer = setTimeout(() => {
    interactingReleaseTimer = null;
    nav?.classList.remove('is-interacting');
  }, 120);
}

function onMobileItemClick(event: MouseEvent, key: string) {
  if (isDocked.value) {
    if (key !== props.active) vibrateMobile(10);
    select(key);
    return;
  }
  if (event.detail > 0 && suppressNextMobileClick) {
    suppressNextMobileClick = false;
    return;
  }
  select(key);
}

function resetMobileFloatingState() {
  cancelAnimationFrame(springRaf);
  springRaf = 0;
  if (holdGlassTimer) { clearTimeout(holdGlassTimer); holdGlassTimer = null; }
  if (interactingReleaseTimer) { clearTimeout(interactingReleaseTimer); interactingReleaseTimer = null; }
  window.removeEventListener('pointermove', onMobilePointerMove);
  window.removeEventListener('pointerup', onMobilePointerUp);
  window.removeEventListener('pointercancel', onMobilePointerUp);
  mobileDrag.down = false;
  mobileDrag.dragging = false;
  mobileDrag.pid = -1;
  mobileDrag.vx = 0;
  indicatorDragging.value = false;
  indicatorPressed.value = false;
  indicatorAnimating.value = false;
  mobileReady.value = false;
  suppressNextMobileClick = false;
  mobileNavRef.value?.classList.remove('is-interacting');
}

function measureMobileIndicator() {
  if (isDocked.value) return;
  // 手机：量槽位并让指示器弹簧对准当前激活项
  measureMobileMetrics();
  if (metrics.tabCenters.length) {
    const activeKey = props.active;
    const idx = Math.max(0, navItems.findIndex((it) => it.key === activeKey));
    const target = metrics.tabCenters[idx];
    if (!mobileReady.value) {
      springs.x.pos = springs.x.target = target;
      mobileActiveIndex = idx;
      renderMobileIndicator(true);
      requestAnimationFrame(() => {
        mobileReady.value = true;
      });
    } else if (!mobileDrag.dragging) {
      springs.x.target = target;
      startSpringLoop();
    }
  }
}

function scheduleMeasure() {
  cancelAnimationFrame(measureFrame);
  measureFrame = requestAnimationFrame(measureMobileIndicator);
}

function toggleSidebar() {
  collapsed.value = !collapsed.value;
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed.value ? '1' : '0');
  } catch (e) {}
}

function select(key: string) {
  emit('nav', key);
}

watch(() => props.active, () => nextTick(measureMobileIndicator));
watch(isCompact, () => nextTick(scheduleMeasure));
watch(isDocked, (docked) => {
  resetMobileFloatingState();
  if (!docked) nextTick(scheduleMeasure);
});

onMounted(() => {
  measureMobileIndicator();
  desktopMotionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  desktopMotionPreference.addEventListener('change', onDesktopMotionPreferenceChange);
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('resize', hideDesktopTooltip);
  window.addEventListener('scroll', hideDesktopTooltip);
  window.addEventListener('blur', hideDesktopTooltip);
  window.addEventListener('keydown', onDesktopTooltipKeydown);
});

onBeforeUnmount(() => {
  desktopMotionPreference?.removeEventListener('change', onDesktopMotionPreferenceChange);
  finishDesktopSpring();
  hideDesktopTooltip();
  window.removeEventListener('resize', scheduleMeasure);
  window.removeEventListener('resize', hideDesktopTooltip);
  window.removeEventListener('scroll', hideDesktopTooltip);
  window.removeEventListener('blur', hideDesktopTooltip);
  window.removeEventListener('keydown', onDesktopTooltipKeydown);
  cancelAnimationFrame(measureFrame);
  resetMobileFloatingState();
});
</script>

<style scoped>
  /* ---------------- 桌面：浮动侧栏 ---------------- */
  .sidenav {
    --sidenav-row-height: 44px;
    --sidenav-row-gap: 4px;
    --sidenav-row-step: calc(var(--sidenav-row-height) + var(--sidenav-row-gap));
    --sidenav-padding: 10px;
    position: sticky;
    top: 16px;
    z-index: 30;
    flex: none;
    width: 188px;
    margin: 16px;
    height: calc(100vh - 32px);
    height: calc(100dvh - 32px);
    padding: var(--sidenav-padding);
    display: flex;
    flex-direction: column;
    overflow: hidden auto;
    scrollbar-width: none;
    scroll-padding-block: var(--sidenav-padding);
    contain: layout style;
    border-radius: 24px;
    background: var(--md-surface);
    transition: width 240ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  :global(html[data-mode="dark"][data-black="pure"]:not([data-surface-material="frosted"])) .sidenav {
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  }

  .sidenav::-webkit-scrollbar {
    display: none;
  }

  .sidenav.is-collapsed {
    width: calc(var(--sidenav-row-height) + 2 * var(--sidenav-padding));
  }

  .sidenav-head {
    flex: none;
    height: var(--sidenav-row-height);
    margin-block-end: 18px;
  }

  .sidenav-brand,
  .sidenav-item {
    display: flex;
    align-items: center;
    width: 100%;
    height: var(--sidenav-row-height);
    text-align: start;
  }

  .sidenav-brand {
    overflow: hidden;
    border-radius: 14px;
    color: var(--md-on-surface);
    transition: background-color var(--md-duration-short) var(--md-ease-emphasized);
  }

  .sidenav-icon-slot {
    display: grid;
    flex: 0 0 var(--sidenav-row-height);
    height: 100%;
    place-items: center;
  }

  .sidenav-brand img {
    width: 36px;
    height: 36px;
    border-radius: 12px;
    object-fit: cover;
  }

  .sidenav-icon-btn {
    --icon-button-hover-center: calc(var(--sidenav-row-height) / 2);
    --icon-button-hover-size: var(--sidenav-row-height);
    position: relative;
    flex: none;
    display: flex;
    align-items: center;
    width: 100%;
    height: var(--sidenav-row-height);
    margin-block-start: auto;
    border-radius: 999px;
    background: transparent;
    font-weight: 500;
    color: var(--md-on-surface-variant);
    text-align: start;
    transition:
      background-color var(--md-duration-short) var(--md-ease-emphasized),
      color var(--md-duration-short) var(--md-ease-emphasized);
  }

  .sidenav-icon-btn :deep(.md-icon-button-face) {
    flex: 0 0 var(--sidenav-row-height);
    width: var(--sidenav-row-height);
  }

  .sidenav-icon-btn .md3-icon {
    width: 20px;
    height: 20px;
    font-size: 20px;
  }

  .sidenav-list {
    position: relative;
    flex: none;
    display: flex;
    flex-direction: column;
    gap: var(--sidenav-row-gap);
    margin-block-end: 18px;
  }

  .sidenav-indicator {
    position: absolute;
    top: 0;
    inset-inline: 0;
    height: var(--sidenav-row-height);
    border-radius: 999px;
    background: var(--md-secondary-container);
    pointer-events: none;
  }

  .sidenav-item {
    --icon-button-hover-center: calc(var(--sidenav-row-height) / 2);
    --icon-button-hover-size: var(--sidenav-row-height);
    position: relative;
    border-radius: 999px;
    background: transparent;
    font-weight: 500;
    color: var(--md-on-surface-variant);
    transition:
      background-color var(--md-duration-short) var(--md-ease-emphasized),
      color var(--md-duration-short) var(--md-ease-emphasized);
  }

  .sidenav-item.is-active {
    font-weight: 650;
    color: var(--md-primary);
  }

  .sidenav-item :deep(.md-icon-button-face) {
    flex: 0 0 var(--sidenav-row-height);
    width: var(--sidenav-row-height);
  }

  .sidenav-item .md3-icon {
    width: 20px;
    height: 20px;
    font-size: 20px;
  }

  .sidenav-list.is-sliding .sidenav-item.is-active .md3-icon {
    animation: sidenav-icon-select 180ms var(--md-ease-emphasized);
  }

  @keyframes sidenav-icon-select {
    0% { transform: scale(0.92); }
    48% { transform: scale(1.06); }
    100% { transform: scale(1); }
  }

  .sidenav-label {
    flex: none;
    padding-inline: 4px 8px;
    font-size: 13px;
    line-height: 1.2;
    white-space: nowrap;
    pointer-events: none;
    transition: opacity 200ms var(--md-ease-emphasized), transform 200ms var(--md-ease-emphasized);
  }

  .sidenav-label-clip {
    min-width: 0;
    overflow: hidden;
  }

  .sidenav-label-clip .sidenav-label {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .sidenav-label.sidenav-wordmark {
    font-size: 14px;
    font-weight: 700;
    letter-spacing: 0.06em;
  }

  .sidenav.is-collapsed .sidenav-label {
    opacity: 0;
    transform: translateX(-6px);
    transition-duration: 110ms;
  }

  .sidenav-item:focus-visible,
  .sidenav-brand:focus-visible,
  .sidenav-icon-btn:focus-visible {
    outline: 2px solid var(--md-primary);
    outline-offset: -2px;
  }

  .sidenav-tooltip {
    position: fixed;
    z-index: 30;
    transform: translateY(-50%);
    width: max-content;
    padding: 6px 10px;
    border-radius: 10px;
    background: color-mix(in oklab, var(--md-on-surface) 90%, var(--md-surface));
    color: var(--md-surface);
    font-size: 12px;
    font-weight: 550;
    line-height: 16px;
    pointer-events: none;
    animation: sidenav-tooltip-in 140ms var(--md-ease-emphasized) both;
  }

  @keyframes sidenav-tooltip-in {
    from {
      opacity: 0;
      transform: translate(-4px, -50%);
    }

    to {
      opacity: 1;
      transform: translate(0, -50%);
    }
  }

  @media (hover: hover) and (pointer: fine) {
    .sidenav-brand:hover {
      background: var(--md-surface-container);
    }

    .sidenav:not(.is-collapsed) .sidenav-icon-btn:hover {
      background: var(--md-surface-container);
      color: var(--md-on-surface);
    }

    .sidenav:not(.is-collapsed) .sidenav-list:not(.is-sliding) .sidenav-item:not(.is-active, :active):hover {
      background: var(--md-surface-container);
      color: var(--md-on-surface);
    }
  }

  .sidenav-list.is-sliding .sidenav-item::before,
  .sidenav-item:active::before {
    display: none;
  }

  .sidenav-brand:active {
    background: var(--md-surface-high);
  }

  @media (prefers-reduced-motion: reduce) {
    .sidenav,
    .sidenav-brand,
    .sidenav-label,
    .sidenav-item,
    .sidenav-icon-btn {
      transition: none;
    }

    .sidenav-tooltip {
      animation: none;
    }

    .sidenav-list.is-sliding .sidenav-item.is-active .md3-icon {
      animation: none;
    }
  }

  /* ---------------- 手机：悬浮胶囊底栏 ---------------- */
  .mobile-nav {
    position: absolute;
    left: 20px;
    right: 20px;
    bottom: calc(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)) + 8px);
    z-index: 40;
    height: 64px;
    max-width: 560px;
    margin-inline: auto;
    padding: 4px;
    display: flex;
    align-items: center;
    border-radius: 32px;
    /* 与书架顶栏胶囊共用表面色。 */
    background: var(--md-surface-low);
    box-shadow:
      0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 45%, transparent),
      inset 0 0 0 1px color-mix(in oklab, var(--md-surface) 40%, transparent),
      0 18px 36px -16px color-mix(in oklab, var(--md-shadow-color-soft) 55%, transparent);
    transform-origin: center center;
    transition:
      transform 320ms cubic-bezier(0.22, 1, 0.36, 1),
      box-shadow 320ms cubic-bezier(0.22, 1, 0.36, 1);
    /* 底栏自己吃掉触摸手势：否则轻微滑动会被浏览器判成滚动并派发 pointercancel */
    touch-action: none;
    /* 允许拖拽时气泡溢出上沿 */
    overflow: visible;
  }

  .mobile-nav.is-interacting {
    will-change: transform;
    transform: scale(1.03);
    box-shadow:
      0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 56%, transparent),
      0 24px 44px -18px color-mix(in oklab, var(--md-shadow-color-soft) 78%, transparent);
  }

  /* 果冻指示器：静止态纯色同心胶囊；按住/拖拽态切中性玻璃并上浮溢出 */
  .mobile-nav-indicator {
    position: absolute;
    top: 0;
    left: 0;
    z-index: 0;
    width: 82px;
    height: 56px;
    border-radius: 28px;
    background: var(--md-secondary-container);
    border: none;
    box-shadow: none;
    pointer-events: none;
    opacity: 0;
    transform-origin: center center;
    transition: background 200ms ease, box-shadow 180ms ease;
  }

  .mobile-nav-indicator:is(.is-pressed, .is-dragging, .is-animating) {
    will-change: transform;
  }

  .mobile-nav-indicator::after {
    content: '';
    position: absolute;
    top: 3px;
    left: 16%;
    right: 16%;
    height: 40%;
    border-radius: 28px 28px 60% 60%;
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-surface) 68%, transparent) 0%,
      color-mix(in oklab, var(--md-surface) 0%, transparent) 100%
    );
    pointer-events: none;
    opacity: 0;
    transition: opacity 120ms ease;
  }

  /* 按住 / 拖拽：去主题色，切换为中性液态玻璃质感 */
  .mobile-nav-indicator.is-pressed,
  .mobile-nav-indicator.is-dragging {
    transition: background 0s, box-shadow 90ms ease;
    background:
      radial-gradient(
        125% 82% at 50% 10%,
        color-mix(in oklab, var(--md-surface) 66%, transparent) 0%,
        color-mix(in oklab, var(--md-surface) 30%, transparent) 42%,
        color-mix(in oklab, var(--md-outline-variant) 22%, transparent) 100%
      ),
      color-mix(in oklab, var(--md-surface-container) 16%, transparent);
    backdrop-filter: blur(9px) saturate(165%) contrast(1.02) brightness(1.02);
    -webkit-backdrop-filter: blur(9px) saturate(165%) contrast(1.02) brightness(1.02);
    border: 1px solid color-mix(in oklab, var(--md-surface) 82%, transparent);
    box-shadow:
      inset 0 2px 3px color-mix(in oklab, var(--md-surface) 96%, transparent),
      inset 0 -2.5px 4px color-mix(in oklab, var(--md-shadow-color) 30%, transparent),
      0 14px 30px -8px color-mix(in oklab, var(--md-shadow-color) 22%, transparent);
  }

  html[data-android-webview] .mobile-nav-indicator:is(.is-pressed, .is-dragging) {
    background: var(--md-surface-high);
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }

  .mobile-nav-indicator.is-pressed::after,
  .mobile-nav-indicator.is-dragging::after {
    opacity: 1;
  }

  .mobile-nav-indicator.is-ready {
    opacity: 1;
  }

  /* 悬浮底栏双层蒙版：底层未选中（滑块区域挖空）+ 顶层主题色实心（按滑块轮廓裁切） */
  .mobile-nav-visual-layer {
    position: absolute;
    inset: 0;
    padding: 4px;
    display: flex;
    align-items: center;
    pointer-events: none;
    user-select: none;
  }

  .mobile-nav-visual-layer.is-base {
    z-index: 1;
    color: var(--md-on-surface-variant);
  }

  .mobile-nav-visual-layer.is-active-layer {
    z-index: 2;
    color: var(--md-primary);
    opacity: 0;
  }

  .mobile-nav-visual-layer.is-active-layer.is-ready {
    opacity: 1;
  }

  .mobile-nav-visual-item {
    flex: 1;
    min-width: 0;
    height: 56px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    font-size: 11px;
    font-weight: 600;
  }

  .mobile-nav-visual-item .md3-icon {
    width: 24px;
    height: 24px;
    font-size: 24px;
  }

  .mobile-nav-item {
    position: relative;
    z-index: 3;
    flex: 1;
    min-width: 0;
    height: 56px;
    border-radius: 28px;
    border: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 2px;
    font-size: 11px;
    font-weight: 600;
    background: transparent;
    color: var(--md-on-surface-variant);
    touch-action: none; /* 槽位按钮上也不要让浏览器抢走按压手势 */
  }

  .mobile-nav-item:focus-visible {
    outline: 2px solid var(--md-primary);
    outline-offset: -2px;
  }

  .mobile-nav-icon {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }

  .mobile-nav-item .md3-icon {
    width: 24px;
    height: 24px;
    font-size: 24px;
  }

  /* ---------------- 手机：标准贴底 MD3 导航栏 ---------------- */
  .mobile-nav.is-docked {
    left: 0;
    right: 0;
    bottom: 0;
    max-width: none;
    height: auto;
    padding: 10px 8px calc(var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)) + 8px);
    justify-content: center;
    border-radius: 20px 20px 0 0;
    background: var(--md-surface);
    box-shadow:
      0 -1px 0 color-mix(in oklab, var(--md-outline-variant) 45%, transparent),
      0 -10px 26px -18px color-mix(in oklab, var(--md-shadow-color-soft) 30%, transparent);
    touch-action: manipulation;
    overflow: hidden;
  }

  [data-mode="dark"] .mobile-nav.is-docked {
    background: var(--md-surface-container);
    box-shadow: 0 -1px 0 color-mix(in oklab, var(--md-outline-variant) 36%, transparent);
  }

  html[data-surface-material="frosted"] .mobile-nav.is-docked {
    background: var(--md-glass-surface-strong);
    -webkit-backdrop-filter: var(--md-glass-blur);
    backdrop-filter: var(--md-glass-blur);
  }

  .mobile-nav.is-docked .mobile-nav-item {
    max-width: 140px;
    height: auto;
    min-height: 52px;
    padding: 0;
    border-radius: 16px;
    gap: 4px;
    font-size: 11px;
    line-height: 16px;
    font-weight: 500;
    touch-action: manipulation;
    transition: color 200ms var(--md-ease-emphasized);
  }

  .mobile-nav.is-docked .mobile-nav-item.is-active {
    transform: none;
    color: var(--md-on-surface);
    font-weight: 650;
  }

  .mobile-nav.is-docked .mobile-nav-icon {
    position: relative;
    display: grid;
    place-items: center;
    width: min(64px, calc(100% - 12px));
    height: 32px;
    border-radius: 999px;
    color: var(--md-on-surface-variant);
    isolation: isolate;
    overflow: hidden;
    transition: color 200ms var(--md-ease-emphasized);
  }

  .mobile-nav.is-docked .mobile-nav-icon .md3-icon {
    width: 22px;
    height: 22px;
    font-size: 22px;
    transition: transform 180ms var(--md-ease-emphasized);
  }

  .mobile-nav.is-docked .mobile-nav-icon::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--md-secondary-container);
    opacity: 0;
    transform: scaleX(0.32);
    transition:
      transform 260ms var(--md-ease-emphasized),
      opacity 160ms var(--md-ease-emphasized);
  }

  .mobile-nav.is-docked .mobile-nav-icon::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    background: currentColor;
    opacity: 0;
    pointer-events: none;
    transition: opacity 140ms var(--md-ease-emphasized);
  }

  .mobile-nav.is-docked .mobile-nav-item.is-active .mobile-nav-icon {
    color: var(--md-primary);
  }

  .mobile-nav.is-docked .mobile-nav-item.is-active .mobile-nav-icon::before {
    opacity: 1;
    transform: scaleX(1);
  }

  .mobile-nav.is-docked .mobile-nav-item:active .mobile-nav-icon::after {
    opacity: 0.1;
  }

  .mobile-nav.is-docked .mobile-nav-item:active .mobile-nav-icon .md3-icon {
    transform: scale(0.94);
  }

  @media (prefers-reduced-motion: reduce) {
    .mobile-nav,
    .mobile-nav-indicator,
    .mobile-nav-indicator::after,
    .mobile-nav-item,
    .mobile-nav.is-docked .mobile-nav-icon,
    .mobile-nav.is-docked .mobile-nav-icon::before,
    .mobile-nav.is-docked .mobile-nav-icon::after,
    .mobile-nav.is-docked .mobile-nav-icon .md3-icon {
      transition: none;
    }
  }
</style>
