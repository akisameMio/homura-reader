/* ============================================================================
   HOMURA · 听书悬浮胶囊位置与边界纯函数
   ----------------------------------------------------------------------------
   负责可拖动听书胶囊的可用移动范围、安全区夹紧、默认右下角贴边位置、左右
   贴边吸附、归一化比例互转、展开锚点判定以及 localStorage 安全读写。
   严禁引入 vue / pinia。
   ========================================================================== */

export const TTS_FLOATING_POSITION_STORAGE_KEY = 'homura_tts_floating_pos';

export type TtsFloatingDockSide = 'left' | 'right';

export interface TtsFloatingPositionRatio {
  xRatio: number;
  yRatio: number;
}

export interface TtsFloatingBounds {
  viewportWidth: number;
  viewportHeight: number;
  pillWidth: number;
  pillHeight: number;
  insetTop: number;
  insetBottom: number;
  insetLeft: number;
  insetRight: number;
  margin?: number;
}

export interface TtsFloatingMoveRange {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TtsFloatingCoords {
  x: number;
  y: number;
}

export interface TtsFloatingSnappedCoords extends TtsFloatingCoords {
  side: TtsFloatingDockSide;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.min(1, Math.max(0, value));
}

function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/**
 * 计算悬浮胶囊左上角在当前视口与安全区内的合法移动范围。
 * 当可用空间小于胶囊自身尺寸时，收敛为居中点以避免溢出或范围倒置。
 */
export function getTtsFloatingMoveRange(bounds: TtsFloatingBounds): TtsFloatingMoveRange {
  const margin = bounds.margin ?? 12;
  const insetLeft = Math.max(0, bounds.insetLeft) + margin;
  const insetRight = Math.max(0, bounds.insetRight) + margin;
  const insetTop = Math.max(0, bounds.insetTop) + margin;
  const insetBottom = Math.max(0, bounds.insetBottom) + margin;

  const availableWidth = bounds.viewportWidth - insetLeft - insetRight;
  let minX: number;
  let maxX: number;
  if (availableWidth < bounds.pillWidth) {
    const centeredX = (bounds.viewportWidth - bounds.pillWidth) / 2;
    minX = centeredX;
    maxX = centeredX;
  } else {
    minX = insetLeft;
    maxX = bounds.viewportWidth - insetRight - bounds.pillWidth;
  }

  const availableHeight = bounds.viewportHeight - insetTop - insetBottom;
  let minY: number;
  let maxY: number;
  if (availableHeight < bounds.pillHeight) {
    const centeredY = (bounds.viewportHeight - bounds.pillHeight) / 2;
    minY = centeredY;
    maxY = centeredY;
  } else {
    minY = insetTop;
    maxY = bounds.viewportHeight - insetBottom - bounds.pillHeight;
  }

  return { minX, maxX, minY, maxY };
}

export function clampTtsFloatingCoords(
  x: number,
  y: number,
  bounds: TtsFloatingBounds
): TtsFloatingCoords {
  const { minX, maxX, minY, maxY } = getTtsFloatingMoveRange(bounds);
  return {
    x: clampValue(x, minX, maxX),
    y: clampValue(y, minY, maxY)
  };
}

/** 默认停靠右下角安全贴边（距底 defaultBottomOffset） */
export function getDefaultTtsFloatingCoords(
  bounds: TtsFloatingBounds,
  defaultBottomOffset: number
): TtsFloatingCoords {
  const { maxX } = getTtsFloatingMoveRange(bounds);
  const y = bounds.viewportHeight - Math.max(0, bounds.insetBottom) - defaultBottomOffset - bounds.pillHeight;
  return clampTtsFloatingCoords(maxX, y, bounds);
}

/** 松手后按胶囊中心所在左/右半屏吸附到对应安全边缘，保留 Y 轴位置 */
export function snapTtsFloatingToEdge(
  x: number,
  y: number,
  bounds: TtsFloatingBounds
): TtsFloatingSnappedCoords {
  const { minX, maxX, minY, maxY } = getTtsFloatingMoveRange(bounds);
  const clampedY = clampValue(y, minY, maxY);
  const centerX = x + bounds.pillWidth / 2;
  const side: TtsFloatingDockSide = centerX >= bounds.viewportWidth / 2 ? 'right' : 'left';
  return {
    x: side === 'right' ? maxX : minX,
    y: clampedY,
    side
  };
}

/** 根据贴边方向与纵向比例还原吸附后的合法坐标 */
export function getDockedTtsFloatingCoords(
  side: TtsFloatingDockSide,
  yRatio: number,
  bounds: TtsFloatingBounds
): TtsFloatingCoords {
  const { minX, maxX, minY, maxY } = getTtsFloatingMoveRange(bounds);
  return {
    x: side === 'right' ? maxX : minX,
    y: minY + (maxY - minY) * clamp01(yRatio)
  };
}

export function resolveDockSideFromRatio(ratio: TtsFloatingPositionRatio): TtsFloatingDockSide {
  return clamp01(ratio.xRatio) >= 0.5 ? 'right' : 'left';
}

export function coordsToRatio(
  x: number,
  y: number,
  bounds: TtsFloatingBounds
): TtsFloatingPositionRatio {
  const { minX, maxX, minY, maxY } = getTtsFloatingMoveRange(bounds);
  const clamped = clampTtsFloatingCoords(x, y, bounds);
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  return {
    xRatio: spanX > 0 ? clamp01((clamped.x - minX) / spanX) : 0.5,
    yRatio: spanY > 0 ? clamp01((clamped.y - minY) / spanY) : 0.5
  };
}

export function ratioToCoords(
  ratio: TtsFloatingPositionRatio,
  bounds: TtsFloatingBounds
): TtsFloatingCoords {
  const { minX, maxX, minY, maxY } = getTtsFloatingMoveRange(bounds);
  const xRatio = clamp01(ratio.xRatio);
  const yRatio = clamp01(ratio.yRatio);
  return {
    x: minX + (maxX - minX) * xRatio,
    y: minY + (maxY - minY) * yRatio
  };
}

/**
 * 判定展开/收起时的水平生长锚点：
 * - 右侧放得下时优先锚定左边缘向右展开；
 * - 右侧不足但左侧放得下时锚定右边缘向左展开；
 * - 两侧均吃紧时按胶囊中心相对视口中点选边，后续再做安全夹紧。
 */
export function resolveExpandAnchor(
  x: number,
  collapsedWidth: number,
  expandedWidth: number,
  bounds: TtsFloatingBounds
): 'left' | 'right' {
  const margin = bounds.margin ?? 12;
  const minLeft = Math.max(0, bounds.insetLeft) + margin;
  const maxRight = bounds.viewportWidth - Math.max(0, bounds.insetRight) - margin;

  if (x + expandedWidth <= maxRight) return 'left';
  if (x + collapsedWidth - expandedWidth >= minLeft) return 'right';

  const centerX = x + collapsedWidth / 2;
  return centerX > bounds.viewportWidth / 2 ? 'right' : 'left';
}

export function readStoredTtsFloatingPosition(): TtsFloatingPositionRatio | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(TTS_FLOATING_POSITION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<TtsFloatingPositionRatio> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const { xRatio, yRatio } = parsed;
    if (typeof xRatio !== 'number' || typeof yRatio !== 'number') return null;
    if (!Number.isFinite(xRatio) || !Number.isFinite(yRatio)) return null;
    return {
      xRatio: clamp01(xRatio),
      yRatio: clamp01(yRatio)
    };
  } catch {
    return null;
  }
}

export function writeStoredTtsFloatingPosition(ratio: TtsFloatingPositionRatio): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const payload: TtsFloatingPositionRatio = {
      xRatio: Math.round(clamp01(ratio.xRatio) * 10000) / 10000,
      yRatio: Math.round(clamp01(ratio.yRatio) * 10000) / 10000
    };
    localStorage.setItem(TTS_FLOATING_POSITION_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // 隐私模式或存储受限时忽略持久化失败
  }
}
