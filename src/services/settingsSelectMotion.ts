/* ============================================================================
   HOMURA · 设置选择器液态水泡形变
   ----------------------------------------------------------------------------
   从触发锚点以紧凑 1:1 圆形水珠起落：展开前半程保持全圆水泡揭示模糊选项、
   后半程舒展为 20px 圆角卡片；收起时选项迅速雾散、触发文案在原位轻盈放大
   浮现，纯白水珠同步等比缩小并在尾段柔和淡出。
   ========================================================================== */

interface SelectMotionElements {
  control: () => HTMLElement | null;
  menu: () => HTMLElement | null;
  pill: () => HTMLElement | null;
  list: () => HTMLElement | null;
  options: () => HTMLElement | null;
  bottomBoundary?: () => number | undefined;
  onClosed: () => void;
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface MenuBounds extends Bounds {
  opensUp: boolean;
}

interface Pose extends Bounds {
  radius: number;
  elevation: number;
  menuOpacity: number;
  controlOpacity: number;
  controlScale: number;
  listOpacity: number;
  listScale: number;
}

const VIEWPORT_INSET = 12;
const MENU_MIN_WIDTH = 112;
const MENU_MAX_WIDTH = 220;
const MENU_RADIUS = 20;
const MENU_MAX_HEIGHT = 320;
const MIN_BLUR = 0.5;
const MAX_BLUR = 5.5;
const OPEN_DURATION = 240;
const CLOSE_DURATION = 220;
const LIST_COLLAPSED_SCALE = 0.9;
const CONTROL_OPEN_SCALE = 0.86;
const CONTROL_REEMERGE_SCALE = 0.78;
const SEED_MAX_SIZE = 44;
const SEED_MIN_SIZE = 32;

// 轻微欠阻尼弹簧（ζ = 0.78, ωn = 9.0）：展开峰值约 2% 柔弹过冲，尾段干净落稳。
const SPRING_ZETA = 0.78;
const SPRING_OMEGA = 9.0;
const SPRING_OMEGA_D = SPRING_OMEGA * Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);
const SPRING_RATIO = SPRING_ZETA / Math.sqrt(1 - SPRING_ZETA * SPRING_ZETA);

function rawOpenSpring(time: number) {
  const decay = Math.exp(-SPRING_ZETA * SPRING_OMEGA * time);
  return 1 - decay * (Math.cos(SPRING_OMEGA_D * time) + SPRING_RATIO * Math.sin(SPRING_OMEGA_D * time));
}

const SPRING_END = rawOpenSpring(1);

function openSpring(time: number) {
  if (time <= 0) return 0;
  if (time >= 1) return 1;
  return rawOpenSpring(time) / SPRING_END;
}

function closeCurve(time: number) {
  if (time <= 0) return 0;
  if (time >= 1) return 1;
  // 收起首帧斜率柔缓（首帧位移 < 10%），中段迅速缩成小水珠、尾段柔和减速。
  return 1 - (1 - time) ** 3 * (1 + 2 * time);
}

function clamp01(value: number) {
  return Math.max(0, Math.min(1, value));
}

function mix(from: number, to: number, progress: number) {
  return from + (to - from) * progress;
}

function fade(progress: number, start: number, end: number) {
  const value = clamp01((progress - start) / (end - start));
  return value * value * (3 - 2 * value);
}

function expandedBounds(pill: Bounds, menu: HTMLElement, list: HTMLElement, bottomBoundary?: number): MenuBounds {
  const viewport = window.visualViewport;
  const leftLimit = (viewport?.offsetLeft ?? 0) + VIEWPORT_INSET;
  const topLimit = (viewport?.offsetTop ?? 0) + VIEWPORT_INSET;
  const rightLimit = leftLimit + (viewport?.width ?? window.innerWidth) - 2 * VIEWPORT_INSET;
  const bottomLimit = topLimit + (viewport?.height ?? window.innerHeight) - 2 * VIEWPORT_INSET;
  const right = Math.min(pill.right, rightLimit);
  const limit = bottomBoundary !== undefined && bottomBoundary > topLimit
    ? Math.min(bottomBoundary, bottomLimit)
    : bottomLimit;
  const maxWidth = Math.min(MENU_MAX_WIDTH, Math.max(0, rightLimit - leftLimit));
  // 先给外层容器提供足够测量空间，避免 0px 包含块导致 WebKit 把绝对定位列表挤成单字换行。
  menu.style.width = `${maxWidth}px`;
  list.style.width = 'max-content';
  list.style.height = '';
  const measuredWidth = list.getBoundingClientRect().width;
  const contentWidth = Number.isFinite(measuredWidth) && measuredWidth > 0
    ? Math.ceil(measuredWidth)
    : MENU_MIN_WIDTH;
  const width = Math.min(Math.max(MENU_MIN_WIDTH, pill.right - pill.left, contentWidth), maxWidth);
  const left = Math.max(leftLimit, right - width);
  // 再按实际宽度排版并量取高度，给长文案换行留出空间。
  menu.style.width = `${width}px`;
  list.style.width = `${width}px`;
  list.style.height = '';
  const height = Math.min(MENU_MAX_HEIGHT, list.getBoundingClientRect().height, limit - topLimit);
  const spaceBelow = limit - pill.top;
  const spaceAbove = pill.bottom - topLimit;
  const opensUp = spaceBelow < height && spaceAbove > spaceBelow;
  const anchorTop = opensUp ? pill.bottom - height : pill.top;
  const top = Math.max(topLimit, Math.min(anchorTop, limit - height));
  return { left, top, right: left + width, bottom: top + height, opensUp };
}

function dropletSeedBounds(trigger: Bounds, target: MenuBounds): Bounds {
  const menuW = Math.max(1, target.right - target.left);
  const menuH = Math.max(1, target.bottom - target.top);
  const triggerH = Math.max(SEED_MIN_SIZE, trigger.bottom - trigger.top);
  const size = Math.min(SEED_MAX_SIZE, triggerH, menuW * 0.42, menuH * 0.42);
  const right = target.right;
  const left = right - size;
  const top = target.opensUp ? target.bottom - size : target.top;
  return { left, top, right, bottom: top + size };
}

function computeDropletRadius(width: number, height: number, time: number, open: boolean) {
  const halfMin = Math.max(0, Math.min(width, height) / 2);
  const settledRadius = Math.min(MENU_RADIUS, halfMin);
  if (open) {
    if (time >= 1) return settledRadius;
    // 前半程（0 → 0.42）保持接近 50% 全圆水泡，后半程（0.42 → 0.98）平滑舒展到 20px。
    const unfurl = fade(time, 0.42, 0.98);
    return mix(halfMin, settledRadius, unfurl);
  }
  if (time <= 0) return settledRadius;
  // 收起时随尺寸缩小平滑过渡为圆角水珠。
  const roundness = fade(time, 0.15, 0.78);
  return Math.min(halfMin, mix(settledRadius, Math.max(settledRadius, halfMin * 0.92), roundness));
}

function drawBlurredLayer(element: HTMLElement, opacity: number, scale: number, settled: boolean) {
  const clampedOpacity = clamp01(opacity);
  const blur = MAX_BLUR * (1 - clampedOpacity);
  element.style.opacity = String(clampedOpacity);
  if (settled) {
    element.style.filter = 'none';
    element.style.transform = '';
    return;
  }
  // 配合独立合成层（translate3d）与容器透明出血边距，避免 macOS WKWebView 模糊边缘伪影。
  element.style.filter = clampedOpacity > 0 && blur >= MIN_BLUR ? `blur(${blur.toFixed(2)}px)` : 'none';
  element.style.transform = `translate3d(0, 0, 0) scale(${scale.toFixed(4)})`;
}

function resetControlStyle(control: HTMLElement | null) {
  if (!control) return;
  control.style.opacity = '';
  control.style.transform = '';
  control.style.transformOrigin = '';
  control.style.filter = '';
}

export function createSettingsSelectMotion(elements: SelectMotionElements) {
  const motionQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let expanded: MenuBounds | null = null;
  let current: Pose | null = null;
  let targetOpen = false;
  let frame = 0;
  let finish: (() => void) | null = null;

  function cancel() {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    finish = null;
  }

  function closeMenu() {
    cancel();
    const menu = elements.menu();
    const control = elements.control();
    if (menu) menu.style.opacity = '0';
    resetControlStyle(control);
    current = null;
    expanded = null;
    elements.onClosed();
  }

  function setOpen(open: boolean, immediate = false) {
    const control = elements.control();
    const menu = elements.menu();
    const pill = elements.pill();
    const list = elements.list();
    const options = elements.options();
    if (!open && (immediate || motionQuery?.matches || !current)) {
      closeMenu();
      return;
    }
    if (!control || !menu || !pill || !list || !options || (current && targetOpen === open)) return;

    cancel();
    targetOpen = open;
    const rect = control.getBoundingClientRect();
    const triggerBounds: Bounds = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    expanded ??= expandedBounds(triggerBounds, menu, list, elements.bottomBoundary?.());
    const seed = dropletSeedBounds(triggerBounds, expanded);
    const seedRadius = Math.min(seed.right - seed.left, seed.bottom - seed.top) / 2;

    const collapsedPose: Pose = {
      ...seed,
      radius: seedRadius,
      elevation: 0,
      menuOpacity: 0,
      controlOpacity: 1,
      controlScale: 1,
      listOpacity: 0,
      listScale: LIST_COLLAPSED_SCALE
    };
    const expandedPose: Pose = {
      ...expanded,
      radius: MENU_RADIUS,
      elevation: 1,
      menuOpacity: 1,
      controlOpacity: 0,
      controlScale: CONTROL_OPEN_SCALE,
      listOpacity: 1,
      listScale: 1
    };

    const from = current ?? collapsedPose;
    const to = open ? expandedPose : collapsedPose;
    const origin = expanded.opensUp ? '100% 100%' : '100% 0%';

    // 触发替身隐藏，由原位 control 直接承接无裁切的缩放淡入淡出。
    pill.style.opacity = '0';
    pill.style.filter = 'none';
    pill.style.transform = '';
    options.style.transformOrigin = origin;
    control.style.transformOrigin = '50% 50%';
    list.style.height = `${expanded.bottom - expanded.top}px`;
    list.classList.remove('is-settled');
    menu.style.backgroundColor = 'var(--md-surface)';

    const startControlScale = open ? from.controlScale : Math.min(from.controlScale, CONTROL_REEMERGE_SCALE);

    const draw = (time: number) => {
      const settled = time === 1;
      const geoProgress = open ? openSpring(time) : closeCurve(time);
      const menuOpacityProgress = open ? fade(time, 0, 0.16) : fade(time, 0.54, 1);
      const elevationProgress = open ? fade(time, 0, 0.45) : fade(time, 0.35, 0.92);
      const listOpacityProgress = open ? fade(time, 0.08, 0.62) : fade(time, 0, 0.32);
      const listScaleProgress = open ? geoProgress : fade(time, 0, 0.36);
      const controlOpacityProgress = open ? fade(time, 0, 0.22) : fade(time, 0.30, 0.82);
      const controlScaleProgress = open ? fade(time, 0, 0.24) : fade(time, 0.30, 0.88);

      const left = mix(from.left, to.left, geoProgress);
      const top = mix(from.top, to.top, geoProgress);
      const right = mix(from.right, to.right, geoProgress);
      const bottom = mix(from.bottom, to.bottom, geoProgress);
      const width = Math.max(0, right - left);
      const height = Math.max(0, bottom - top);
      const radius = computeDropletRadius(width, height, time, open);
      const elevation = mix(from.elevation, to.elevation, elevationProgress);
      const menuOpacity = clamp01(mix(from.menuOpacity, to.menuOpacity, menuOpacityProgress));
      const listOpacity = clamp01(mix(from.listOpacity, to.listOpacity, listOpacityProgress));
      const listScale = mix(from.listScale, to.listScale, listScaleProgress);
      const controlOpacity = clamp01(mix(from.controlOpacity, to.controlOpacity, controlOpacityProgress));
      const controlScale = mix(startControlScale, to.controlScale, controlScaleProgress);

      current = {
        left, top, right, bottom, radius, elevation,
        menuOpacity, controlOpacity, controlScale, listOpacity, listScale
      };

      menu.style.left = `${left}px`;
      menu.style.top = `${top}px`;
      menu.style.width = `${width}px`;
      menu.style.height = `${height}px`;
      menu.style.borderRadius = `${radius.toFixed(2).replace(/\.00$/, '')}px`;
      menu.style.opacity = String(menuOpacity);
      menu.style.setProperty('--settings-select-menu-elevation', String(elevation));

      drawBlurredLayer(options, listOpacity, listScale, settled && open);
      if (settled && !open) {
        resetControlStyle(control);
      } else {
        control.style.opacity = String(controlOpacity);
        control.style.transform = controlOpacity > 0
          ? `translate3d(0, 0, 0) scale(${controlScale.toFixed(4)})`
          : '';
      }
    };

    finish = () => {
      cancel();
      draw(1);
      if (open) list.classList.add('is-settled');
      else closeMenu();
    };

    draw(0);
    if (immediate || motionQuery?.matches) {
      finish();
      return;
    }

    // 反向时按剩余进度缩短时长，保证中途打断自然衔接。
    const remaining = Math.max(
      Math.abs(to.elevation - from.elevation),
      Math.abs(to.listOpacity - from.listOpacity)
    );
    const duration = (open ? OPEN_DURATION : CLOSE_DURATION) * Math.max(0.4, remaining);
    const start = performance.now();
    const tick = (now: number) => {
      const time = clamp01((now - start) / duration);
      if (time === 1) finish?.();
      else {
        draw(time);
        frame = requestAnimationFrame(tick);
      }
    };
    frame = requestAnimationFrame(tick);
  }

  function onMotionChange() {
    if (motionQuery?.matches) finish?.();
  }
  motionQuery?.addEventListener('change', onMotionChange);

  function dispose() {
    cancel();
    motionQuery?.removeEventListener('change', onMotionChange);
    resetControlStyle(elements.control());
  }

  return { setOpen, dispose };
}
