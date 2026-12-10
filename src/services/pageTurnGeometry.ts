/* ============================================================================
   HOMURA · 覆盖滑动 / 跟手卷页的纸面几何
   ----------------------------------------------------------------------------
   同一张纸只有一条展开 → 翻出的轨迹；上一页沿这条轨迹逆行。
   卷曲面按圆柱截面定义，供 WebGL 片元着色器逐像素反算纸面、纸背与光照。
   ========================================================================== */

export interface TurnPoint { x: number; y: number; }
export type TurnSide = 1 | -1;
export interface CurlGeometry {
  normal: TurnPoint;
  axis: TurnPoint;
  radius: number;
  length: number;
}
export type TurnMatrix = [number, number, number, number, number, number];

export function clampTurnProgress(value: number) {
  return Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
}

export function turnPhase(progress: number, forward: boolean) {
  const value = clampTurnProgress(progress);
  return forward ? value : 1 - value;
}

export const COVER_SLIDE = {
  desktop: { duration: 380, shade: 0.065, parallax: 0.018, scale: 1 },
  mobile: { duration: 360, shade: 0.085, parallax: 0.025, scale: 1 }
} as const;
export const COVER_SLIDE_OVERSCAN = 40;
export const PUSH_SLIDE_GAP = 16;

export function slideGeometry(width: number, progress: number, forward: boolean, side: TurnSide, config: typeof COVER_SLIDE[keyof typeof COVER_SLIDE]) {
  const phase = turnPhase(progress, forward);
  const distance = phase * (width + COVER_SLIDE_OVERSCAN);
  const reveal = clampTurnProgress(distance / width);
  const remaining = 1 - reveal;
  return {
    x: -side * distance,
    bottomX: side * width * config.parallax * remaining,
    bottomScale: 1 - (1 - config.scale) * remaining,
    edge: Math.min(clampTurnProgress(distance / 8), clampTurnProgress(remaining * width / 8), clampTurnProgress((1 - phase) / 0.25), clampTurnProgress((1 - progress) / 0.25)),
    shade: config.shade * clampTurnProgress(1 - progress / 0.73) * (forward ? 1 : clampTurnProgress(remaining / 0.14))
  };
}

export function pushGeometry(width: number, progress: number, forward: boolean, side: TurnSide) {
  const travel = width + PUSH_SLIDE_GAP;
  const dir = forward ? -side : side;
  const p = clampTurnProgress(progress);
  return {
    outgoingX: dir * p * travel,
    incomingX: -dir * (1 - p) * travel
  };
}

export function shouldCommitCoverSlide(dx: number, vx: number, width: number) {
  return Math.abs(dx) > width * 0.3 || (Math.abs(vx) > 0.35 && dx * vx > 0);
}

/** 卷页松手提交判定：支持足够位移或同向快甩提交，回拉甩手一律取消弹回。 */
export function shouldCommitCurlTurn(signedDx: number, signedVx: number, width: number) {
  const safeWidth = Math.max(1, width);
  if (signedDx <= 0 || signedVx < -0.25) return false;
  if (signedDx > safeWidth * 0.32) return true;
  return signedVx > 0.45 && signedDx > Math.max(36, safeWidth * 0.08);
}

export function curlGeometry(width: number, originY: number, phase: number, lift: number, side: TurnSide): CurlGeometry | null {
  const pullX = width * 2.25 * clampTurnProgress(phase);
  // 锁死侧边翻页：无横向拉出量时纸面保持平整，绝不允许仅靠纵向位移上下翻页。
  if (pullX < 0.35) return null;
  const maxLift = pullX * 0.85;
  const clampedLift = Math.max(-maxLift, Math.min(maxLift, Number.isFinite(lift) ? lift : 0));
  const corner = { x: side === 1 ? width : 0, y: originY };
  const finger = { x: corner.x - side * pullX, y: originY + clampedLift };
  const dx = corner.x - finger.x;
  const dy = corner.y - finger.y;
  const length = Math.hypot(dx, dy);
  if (length < 0.35) return null;
  const normal = { x: dx / length, y: dy / length };
  const radius = Math.max(0.04, Math.min(width * 0.075, length * 0.18));
  const distance = (length + Math.PI * radius) / 2;
  return { normal, axis: { x: corner.x - normal.x * distance, y: corner.y - normal.y * distance }, radius, length };
}

export function curlPoint(point: TurnPoint, geometry: CurlGeometry) {
  const { normal: n, axis, radius } = geometry;
  const distance = (point.x - axis.x) * n.x + (point.y - axis.y) * n.y;
  if (distance <= 0) return { ...point, z: 0 };
  const angle = Math.min(Math.PI, distance / radius);
  const projected = radius * Math.sin(angle) - Math.max(0, distance - Math.PI * radius);
  return {
    x: point.x + (projected - distance) * n.x,
    y: point.y + (projected - distance) * n.y,
    z: radius * (1 - Math.cos(angle))
  };
}

/** 128×1 渐变纹理沿卷轴缩放，避免每张纸面副本再生成一张整屏阴影纹理。 */
export function curlLighting(geometry: CurlGeometry, extent: number) {
  const { normal: n, axis, radius, length } = geometry;
  const strip = (start: number, width: number): TurnMatrix => [
    n.x * width / 128, n.y * width / 128, -n.y * extent * 2, n.x * extent * 2,
    axis.x + n.x * start + n.y * extent,
    axis.y + n.y * start - n.x * extent
  ];
  return {
    cast: strip(0, radius * 4),
    contact: strip(-radius * 2.4, radius * 2.4),
    surface: strip(0, Math.PI * radius),
    opacity: Math.min(1, length / (radius * 6))
  };
}

/** 逐像素反算屏幕点 p 对应的原始纸面坐标（正面未卷/前弧面 + 背面后弧面/翻出纸背）。 */
export function curlInverseSample(point: TurnPoint, geometry: CurlGeometry): {
  distance: number;
  front: TurnPoint | null;
  back: TurnPoint | null;
  frontArcRatio: number;
  backArcRatio: number;
} {
  const { normal: n, axis, radius } = geometry;
  const distance = (point.x - axis.x) * n.x + (point.y - axis.y) * n.y;
  if (distance > radius) {
    return { distance, front: null, back: null, frontArcRatio: 0, backArcRatio: 0 };
  }
  if (distance >= 0) {
    const alpha = Math.asin(Math.max(0, Math.min(1, distance / radius)));
    const frontShift = alpha * radius - distance;
    const backShift = (Math.PI - alpha) * radius - distance;
    return {
      distance,
      front: { x: point.x + frontShift * n.x, y: point.y + frontShift * n.y },
      back: { x: point.x + backShift * n.x, y: point.y + backShift * n.y },
      frontArcRatio: alpha / Math.PI,
      backArcRatio: 1 - alpha / Math.PI
    };
  }
  const backShift = Math.PI * radius - 2 * distance;
  return {
    distance,
    front: { x: point.x, y: point.y },
    back: { x: point.x + backShift * n.x, y: point.y + backShift * n.y },
    frontArcRatio: 0,
    backArcRatio: 1
  };
}

export function pageTurnTarget(index: number, count: number, step: number, forward: boolean) {
  const target = Math.max(0, Math.min(count - 1, index + (forward ? step : -step)));
  return count > 0 && target !== index ? target : null;
}
