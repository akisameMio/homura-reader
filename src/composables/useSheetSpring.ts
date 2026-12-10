/* ============================================================================
   HOMURA · Sheet 物理弹簧入场 / 收场
   ----------------------------------------------------------------------------
   用 spring.ts 的临界阻尼弹簧驱动 transform，替代固定时长的贝塞尔过渡：
   入场从卡片外侧弹回静止位，收场加速滑出；位移直接写 DOM，不触发重渲染。
   减少动态效果时直接落位；拖拽关闭已把卡片移出屏幕时跳过二次离场。
   ========================================================================== */

import { onBeforeUnmount } from 'vue';
import { makeAxis, prefersReducedMotion, runSpring } from '../services/spring.ts';

const ENTER_SPRING = { stiffness: 380, damping: 0.86, posEpsilon: 0.4, velEpsilon: 14 };
// 桌面侧栏只做单向收束；高刷新率下也不允许越过静止位，避免整卡横向回弹。
const ENTER_SPRING_DESKTOP = { stiffness: 760, damping: 1, posEpsilon: 0.4, velEpsilon: 14 };
const LEAVE_SPRING = { stiffness: 760, damping: 1, posEpsilon: 0.4, velEpsilon: 14 };
// 弹簧末端允许越过静止位 2px，保留一点回弹手感，又不至于在底边 / 右侧露缝
const MAX_OVERSHOOT = 2;

interface SheetSpringOptions {
  isCompact: { value: boolean };
  side?: { value: 'left' | 'right' };
}

export function useSheetSpring({ isCompact, side }: SheetSpringOptions) {
  let panelEl: HTMLElement | null = null;
  let cancelSpring: (() => void) | null = null;
  let enterDone: (() => void) | null = null;
  let currentPos = 0;
  let skipLeave = false;

  function axis() {
    return isCompact.value ? 'y' : 'x';
  }

  function horizontalSign() {
    return side?.value === 'left' ? -1 : 1;
  }

  function offscreenTransform(direction: 'x' | 'y') {
    return direction === 'x'
      ? `translate3d(${horizontalSign() * 100}%, 0, 0)`
      : 'translate3d(0, 100%, 0)';
  }

  function applyTransform(node: HTMLElement, direction: 'x' | 'y', value: number) {
    node.style.transform = direction === 'x'
      ? `translate3d(${(value * horizontalSign()).toFixed(2)}px, 0, 0)`
      : `translate3d(0, ${value.toFixed(2)}px, 0)`;
  }

  function clearMotion() {
    cancelSpring?.();
    cancelSpring = null;
    if (panelEl) {
      panelEl.style.transform = '';
      panelEl.style.transition = '';
      panelEl.style.willChange = '';
    }
    currentPos = 0;
  }

  function settleEnter() {
    const done = enterDone;
    enterDone = null;
    clearMotion();
    done?.();
  }

  function onBeforeEnter(el: Element) {
    panelEl = el as HTMLElement;
    skipLeave = false;
    currentPos = 0;
    panelEl.style.transition = 'none';
    panelEl.style.willChange = 'transform';
    // beforeEnter 阶段还未插入 DOM，先用 100% / -100% 兜底，enter 里再按实际尺寸重算
    panelEl.style.transform = offscreenTransform(axis());
  }

  function onEnter(_el: Element, done: () => void) {
    enterDone = done;
    if (!panelEl) {
      enterDone = null;
      done();
      return;
    }
    const compact = isCompact.value;
    const direction = compact ? 'y' : 'x';
    const distance = direction === 'x' ? panelEl.offsetWidth : panelEl.offsetHeight;
    if (prefersReducedMotion() || !distance) {
      settleEnter();
      return;
    }
    const enterSpring = compact ? ENTER_SPRING : ENTER_SPRING_DESKTOP;
    const overshoot = compact ? MAX_OVERSHOOT : 0;
    const spring = makeAxis(distance, enterSpring.stiffness);
    spring.target = 0;
    const apply = () => {
      currentPos = Math.max(0, spring.pos);
      applyTransform(panelEl!, direction, Math.max(-overshoot, spring.pos));
    };
    apply();
    cancelSpring = runSpring([spring], apply, () => {
      cancelSpring = null;
      enterDone = null;
      clearMotion();
      done();
    }, enterSpring);
  }

  function onBeforeLeave(el: Element) {
    if (enterDone) {
      const position = currentPos;
      settleEnter();
      currentPos = position;
    }
    panelEl = el as HTMLElement;
    panelEl.style.transition = 'none';
    panelEl.style.willChange = 'transform';
    const rect = panelEl.getBoundingClientRect();
    const isLeft = side?.value === 'left';
    const draggedOut = panelEl.style.transform === offscreenTransform('x')
      || panelEl.style.transform === 'translate3d(0, 100%, 0)';
    // 拖拽关闭已经把卡片推出屏幕时不再播第二遍离场
    skipLeave = draggedOut || (isCompact.value
      ? rect.top >= window.innerHeight - 2
      : (isLeft ? rect.right <= 2 : rect.left >= window.innerWidth - 2));
  }

  function onLeave(_el: Element, done: () => void) {
    if (!panelEl) {
      done();
      return;
    }
    const direction = axis();
    const distance = (direction === 'x' ? panelEl.offsetWidth : panelEl.offsetHeight) || 0;
    if (skipLeave || prefersReducedMotion() || !distance) {
      panelEl.style.transform = offscreenTransform(direction);
      done();
      return;
    }
    const spring = makeAxis(currentPos, LEAVE_SPRING.stiffness);
    spring.target = distance;
    const apply = () => applyTransform(panelEl!, direction, Math.max(0, spring.pos));
    apply();
    cancelSpring = runSpring([spring], apply, () => {
      cancelSpring = null;
      applyTransform(panelEl!, direction, distance);
      done();
    }, { ...LEAVE_SPRING, stopWhen: () => spring.pos >= distance - 6 });
  }

  function onAfterLeave() {
    clearMotion();
    panelEl = null;
    skipLeave = false;
  }

  function onLeaveCancelled() {
    clearMotion();
  }

  onBeforeUnmount(() => {
    cancelSpring?.();
    cancelSpring = null;
  });

  return {
    onBeforeEnter,
    onEnter,
    onBeforeLeave,
    onLeave,
    onAfterLeave,
    onLeaveCancelled,
    /** 拖拽起手时让进行中的入场弹簧直接落位，避免两套位移互相覆盖 */
    cancel: settleEnter
  };
}
