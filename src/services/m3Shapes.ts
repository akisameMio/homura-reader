/**
 * 基于 AndroidX Graphics Shapes 与 Compose Material3 形状定义移植为 TypeScript。
 * Copyright 2022, 2024 The Android Open Source Project
 * SPDX-License-Identifier: Apache-2.0
 * 来源与许可见 public/vendor/androidx-shapes-LICENSE.txt。
 *
 * Material 3 Expressive 35-Shape Library
 *
 * 完整移植 Google AndroidX `androidx.graphics.shapes.RoundedPolygon` 与 Jetpack Compose
 * `androidx.compose.material3.MaterialShapes` 的官方 35 个几何与有机形状定义
 * （与 materialpalette.com/shapes 展示的官方轮廓完全一致）：
 * - 基于三次贝塞尔平滑圆角算法（CornerRounding radius + smoothing）生成精确路径
 * - 按官方 `normalized()` 规则统一归一化至 `0 0 100 100` 坐标系
 * - 零外部运行时依赖，支持懒计算缓存、SVG `<path>` 与 CSS `clip-path` 复用
 */

export const M3_SHAPE_VIEWBOX = '0 0 100 100';

export const M3_SHAPE_NAMES = [
  'circle',
  'square',
  'slanted',
  'arch',
  'semicircle',
  'oval',
  'pill',
  'triangle',
  'arrow',
  'fan',
  'diamond',
  'clamshell',
  'pentagon',
  'gem',
  'very-sunny',
  'sunny',
  'cookie-4',
  'cookie-6',
  'cookie-7',
  'cookie-9',
  'cookie-12',
  'clover-4',
  'clover-8',
  'burst',
  'soft-burst',
  'boom',
  'soft-boom',
  'flower',
  'puffy',
  'puffy-diamond',
  'ghost-ish',
  'pixel-circle',
  'pixel-triangle',
  'bun',
  'heart'
] as const;

export type M3ShapeName = (typeof M3_SHAPE_NAMES)[number];

export interface M3ShapeMeta {
  name: M3ShapeName;
  label: string;
}

export const M3_SHAPE_LIST: readonly M3ShapeMeta[] = [
  { name: 'circle', label: 'Circle' },
  { name: 'square', label: 'Square' },
  { name: 'slanted', label: 'Slanted' },
  { name: 'arch', label: 'Arch' },
  { name: 'semicircle', label: 'Semicircle' },
  { name: 'oval', label: 'Oval' },
  { name: 'pill', label: 'Pill' },
  { name: 'triangle', label: 'Triangle' },
  { name: 'arrow', label: 'Arrow' },
  { name: 'fan', label: 'Fan' },
  { name: 'diamond', label: 'Diamond' },
  { name: 'clamshell', label: 'Clamshell' },
  { name: 'pentagon', label: 'Pentagon' },
  { name: 'gem', label: 'Gem' },
  { name: 'very-sunny', label: 'Very sunny' },
  { name: 'sunny', label: 'Sunny' },
  { name: 'cookie-4', label: '4-sided cookie' },
  { name: 'cookie-6', label: '6-sided cookie' },
  { name: 'cookie-7', label: '7-sided cookie' },
  { name: 'cookie-9', label: '9-sided cookie' },
  { name: 'cookie-12', label: '12-sided cookie' },
  { name: 'clover-4', label: '4-leaf clover' },
  { name: 'clover-8', label: '8-leaf clover' },
  { name: 'burst', label: 'Burst' },
  { name: 'soft-burst', label: 'Soft burst' },
  { name: 'boom', label: 'Boom' },
  { name: 'soft-boom', label: 'Soft boom' },
  { name: 'flower', label: 'Flower' },
  { name: 'puffy', label: 'Puffy' },
  { name: 'puffy-diamond', label: 'Puffy diamond' },
  { name: 'ghost-ish', label: 'Ghost-ish' },
  { name: 'pixel-circle', label: 'Pixel circle' },
  { name: 'pixel-triangle', label: 'Pixel triangle' },
  { name: 'bun', label: 'Bun' },
  { name: 'heart', label: 'Heart' }
] as const;

// ── AndroidX Graphics Shapes 内核移植（CornerRounding / Cubic / RoundedCorner / RoundedPolygon）──

const DISTANCE_EPSILON = 1e-4;
const VIEWBOX_SIZE = 100;

interface Point {
  readonly x: number;
  readonly y: number;
}

interface CornerRounding {
  readonly radius: number;
  readonly smoothing: number;
}

interface Cubic {
  readonly anchor0X: number;
  readonly anchor0Y: number;
  readonly control0X: number;
  readonly control0Y: number;
  readonly control1X: number;
  readonly control1Y: number;
  readonly anchor1X: number;
  readonly anchor1Y: number;
}

interface PointNRound {
  readonly o: Point;
  readonly r: CornerRounding;
}

const UNROUNDED: CornerRounding = { radius: 0, smoothing: 0 };

const rounding = (radius: number, smoothing = 0): CornerRounding => ({ radius, smoothing });
const pt = (x: number, y: number): Point => ({ x, y });
const addPt = (a: Point, b: Point): Point => ({ x: a.x + b.x, y: a.y + b.y });
const subPt = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const mulPt = (p: Point, s: number): Point => ({ x: p.x * s, y: p.y * s });
const dotPt = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const lenPt = (p: Point): number => Math.hypot(p.x, p.y);
const rot90 = (p: Point): Point => ({ x: -p.y, y: p.x });
const lerpPt = (a: Point, b: Point, t: number): Point => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t
});

function unitPt(p: Point): Point {
  const d = lenPt(p);
  return d > DISTANCE_EPSILON ? { x: p.x / d, y: p.y / d } : { x: 0, y: 0 };
}

function rotatePointDeg(p: Point, deg: number, center: Point = pt(0, 0)): Point {
  const rad = (deg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = p.x - center.x;
  const dy = p.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos
  };
}

function lineIntersection(p0: Point, d0: Point, p1: Point, d1: Point): Point | null {
  const rotatedD1 = rot90(d1);
  const den = dotPt(d0, rotatedD1);
  if (Math.abs(den) < DISTANCE_EPSILON) return null;
  const num = dotPt(subPt(p1, p0), rotatedD1);
  if (Math.abs(den) < DISTANCE_EPSILON * Math.abs(num)) return null;
  const k = num / den;
  return addPt(p0, mulPt(d0, k));
}

function straightCubic(x0: number, y0: number, x1: number, y1: number): Cubic {
  return {
    anchor0X: x0,
    anchor0Y: y0,
    control0X: x0 + (x1 - x0) / 3,
    control0Y: y0 + (y1 - y0) / 3,
    control1X: x0 + ((x1 - x0) * 2) / 3,
    control1Y: y0 + ((y1 - y0) * 2) / 3,
    anchor1X: x1,
    anchor1Y: y1
  };
}

function reverseCubic(c: Cubic): Cubic {
  return {
    anchor0X: c.anchor1X,
    anchor0Y: c.anchor1Y,
    control0X: c.control1X,
    control0Y: c.control1Y,
    control1X: c.control0X,
    control1Y: c.control0Y,
    anchor1X: c.anchor0X,
    anchor1Y: c.anchor0Y
  };
}

function circularArcCubic(
  cx: number,
  cy: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): Cubic {
  const center = pt(cx, cy);
  const p0 = pt(x0, y0);
  const p1 = pt(x1, y1);
  const v0 = subPt(p0, center);
  const v1 = subPt(p1, center);
  const r = lenPt(v0);
  if (r < DISTANCE_EPSILON) return straightCubic(x0, y0, x1, y1);

  const p0d = unitPt(v0);
  const p1d = unitPt(v1);
  const rotatedP0 = rot90(p0d);
  const rotatedP1 = rot90(p1d);
  const clockwise = dotPt(rotatedP0, v1) >= 0;
  const cosa = Math.max(-1, Math.min(1, dotPt(p0d, p1d)));
  if (cosa > 0.999) return straightCubic(x0, y0, x1, y1);

  const k =
    (r * 4 * (Math.sqrt(2 * (1 - cosa)) - Math.sqrt(Math.max(0, 1 - cosa * cosa)))) /
    (3 * (1 - cosa));
  const dir = clockwise ? 1 : -1;
  const c0 = addPt(p0, mulPt(rotatedP0, k * dir));
  const c1 = subPt(p1, mulPt(rotatedP1, k * dir));
  return {
    anchor0X: x0,
    anchor0Y: y0,
    control0X: c0.x,
    control0Y: c0.y,
    control1X: c1.x,
    control1Y: c1.y,
    anchor1X: x1,
    anchor1Y: y1
  };
}

function isZeroLengthCubic(c: Cubic): boolean {
  return (
    Math.abs(c.anchor1X - c.anchor0X) < DISTANCE_EPSILON &&
    Math.abs(c.anchor1Y - c.anchor0Y) < DISTANCE_EPSILON &&
    Math.abs(c.control0X - c.anchor0X) < DISTANCE_EPSILON &&
    Math.abs(c.control0Y - c.anchor0Y) < DISTANCE_EPSILON &&
    Math.abs(c.control1X - c.anchor0X) < DISTANCE_EPSILON &&
    Math.abs(c.control1Y - c.anchor0Y) < DISTANCE_EPSILON
  );
}

function isStraightCubic(c: Cubic): boolean {
  const dx = c.anchor1X - c.anchor0X;
  const dy = c.anchor1Y - c.anchor0Y;
  const len = Math.hypot(dx, dy);
  if (len < DISTANCE_EPSILON) return true;
  const cross0 = Math.abs((c.control0X - c.anchor0X) * dy - (c.control0Y - c.anchor0Y) * dx) / len;
  const cross1 = Math.abs((c.control1X - c.anchor0X) * dy - (c.control1Y - c.anchor0Y) * dx) / len;
  return cross0 < 1e-3 && cross1 < 1e-3;
}

class RoundedCorner {
  readonly p0: Point;
  readonly p1: Point;
  readonly p2: Point;
  readonly d1: Point;
  readonly d2: Point;
  readonly cornerRadius: number;
  readonly smoothing: number;
  readonly expectedRoundCut: number;
  readonly expectedCut: number;

  constructor(p0: Point, p1: Point, p2: Point, cornerRounding: CornerRounding = UNROUNDED) {
    this.p0 = p0;
    this.p1 = p1;
    this.p2 = p2;

    const v01 = subPt(p0, p1);
    const v21 = subPt(p2, p1);
    const d01 = lenPt(v01);
    const d21 = lenPt(v21);

    if (d01 > DISTANCE_EPSILON && d21 > DISTANCE_EPSILON) {
      this.d1 = mulPt(v01, 1 / d01);
      this.d2 = mulPt(v21, 1 / d21);
      this.cornerRadius = cornerRounding.radius;
      this.smoothing = cornerRounding.smoothing;

      const cosAngle = Math.max(-1, Math.min(1, dotPt(this.d1, this.d2)));
      const sinAngle = Math.sqrt(Math.max(0, 1 - cosAngle * cosAngle));
      this.expectedRoundCut =
        sinAngle > 1e-3 ? (this.cornerRadius * (cosAngle + 1)) / sinAngle : 0;
    } else {
      this.d1 = pt(0, 0);
      this.d2 = pt(0, 0);
      this.cornerRadius = 0;
      this.smoothing = 0;
      this.expectedRoundCut = 0;
    }

    this.expectedCut = (1 + this.smoothing) * this.expectedRoundCut;
  }

  private calculateActualSmoothingValue(allowedCut: number): number {
    if (allowedCut > this.expectedCut) return this.smoothing;
    if (allowedCut > this.expectedRoundCut) {
      return (
        (this.smoothing * (allowedCut - this.expectedRoundCut)) /
        (this.expectedCut - this.expectedRoundCut)
      );
    }
    return 0;
  }

  private computeFlankingCurve(
    actualRoundCut: number,
    actualSmoothing: number,
    corner: Point,
    sideStart: Point,
    circleSegmentIntersection: Point,
    otherCircleSegmentIntersection: Point,
    circleCenter: Point,
    actualR: number
  ): Cubic {
    const sideDirection = unitPt(subPt(sideStart, corner));
    const curveStart = addPt(corner, mulPt(sideDirection, actualRoundCut * (1 + actualSmoothing)));
    const p = lerpPt(
      circleSegmentIntersection,
      mulPt(addPt(circleSegmentIntersection, otherCircleSegmentIntersection), 0.5),
      actualSmoothing
    );
    const curveEnd = addPt(circleCenter, mulPt(unitPt(subPt(p, circleCenter)), actualR));
    const circleTangent = rot90(subPt(curveEnd, circleCenter));
    const anchorEnd =
      lineIntersection(sideStart, sideDirection, curveEnd, circleTangent) ??
      circleSegmentIntersection;
    const anchorStart = mulPt(addPt(curveStart, mulPt(anchorEnd, 2)), 1 / 3);
    return {
      anchor0X: curveStart.x,
      anchor0Y: curveStart.y,
      control0X: anchorStart.x,
      control0Y: anchorStart.y,
      control1X: anchorEnd.x,
      control1Y: anchorEnd.y,
      anchor1X: curveEnd.x,
      anchor1Y: curveEnd.y
    };
  }

  getCubics(allowedCut0: number, allowedCut1: number): Cubic[] {
    const allowedCut = Math.min(allowedCut0, allowedCut1);
    if (
      this.expectedRoundCut < DISTANCE_EPSILON ||
      allowedCut < DISTANCE_EPSILON ||
      this.cornerRadius < DISTANCE_EPSILON
    ) {
      return [straightCubic(this.p1.x, this.p1.y, this.p1.x, this.p1.y)];
    }

    const actualRoundCut = Math.min(allowedCut, this.expectedRoundCut);
    const actualSmoothing0 = this.calculateActualSmoothingValue(allowedCut0);
    const actualSmoothing1 = this.calculateActualSmoothingValue(allowedCut1);
    const actualR = (this.cornerRadius * actualRoundCut) / this.expectedRoundCut;
    const centerDistance = Math.hypot(actualR, actualRoundCut);
    const center = addPt(this.p1, mulPt(unitPt(addPt(this.d1, this.d2)), centerDistance));
    const circleIntersection0 = addPt(this.p1, mulPt(this.d1, actualRoundCut));
    const circleIntersection2 = addPt(this.p1, mulPt(this.d2, actualRoundCut));

    const flanking0 = this.computeFlankingCurve(
      actualRoundCut,
      actualSmoothing0,
      this.p1,
      this.p0,
      circleIntersection0,
      circleIntersection2,
      center,
      actualR
    );
    const flanking2 = reverseCubic(
      this.computeFlankingCurve(
        actualRoundCut,
        actualSmoothing1,
        this.p1,
        this.p2,
        circleIntersection2,
        circleIntersection0,
        center,
        actualR
      )
    );
    const arc = circularArcCubic(
      center.x,
      center.y,
      flanking0.anchor1X,
      flanking0.anchor1Y,
      flanking2.anchor0X,
      flanking2.anchor0Y
    );
    return [flanking0, arc, flanking2];
  }
}

class RoundedPolygon {
  readonly cubics: readonly Cubic[];

  constructor(cubics: readonly Cubic[]) {
    this.cubics = cubics;
  }

  static fromVertices(
    vertices: readonly Point[],
    defaultRounding: CornerRounding = UNROUNDED,
    perVertexRounding?: readonly CornerRounding[]
  ): RoundedPolygon {
    const n = vertices.length;
    if (n < 3) return new RoundedPolygon([]);

    const corners: RoundedCorner[] = [];
    for (let i = 0; i < n; i++) {
      const prev = vertices[(i - 1 + n) % n];
      const curr = vertices[i];
      const next = vertices[(i + 1) % n];
      corners.push(new RoundedCorner(prev, curr, next, perVertexRounding?.[i] ?? defaultRounding));
    }

    const cutAdjusts: Array<[number, number]> = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const expectedRoundCut = corners[i].expectedRoundCut + corners[j].expectedRoundCut;
      const expectedCut = corners[i].expectedCut + corners[j].expectedCut;
      const side = lenPt(subPt(vertices[j], vertices[i]));

      if (expectedCut < side) {
        cutAdjusts.push([1, 1]);
      } else if (expectedRoundCut < side) {
        cutAdjusts.push([
          1,
          expectedCut > expectedRoundCut
            ? (side - expectedRoundCut) / (expectedCut - expectedRoundCut)
            : 0
        ]);
      } else {
        cutAdjusts.push([expectedRoundCut > 0 ? side / expectedRoundCut : 0, 0]);
      }
    }

    const cornerCubics: Cubic[][] = [];
    for (let i = 0; i < n; i++) {
      const prevEdge = (i - 1 + n) % n;
      const [roundRatio0, cutRatio0] = cutAdjusts[prevEdge];
      const [roundRatio1, cutRatio1] = cutAdjusts[i];
      const c = corners[i];
      const allowedCut0 =
        c.expectedRoundCut * roundRatio0 + (c.expectedCut - c.expectedRoundCut) * cutRatio0;
      const allowedCut1 =
        c.expectedRoundCut * roundRatio1 + (c.expectedCut - c.expectedRoundCut) * cutRatio1;
      cornerCubics.push(c.getCubics(allowedCut0, allowedCut1));
    }

    const allCubics: Cubic[] = [];
    for (let i = 0; i < n; i++) {
      const curr = cornerCubics[i];
      const next = cornerCubics[(i + 1) % n];
      for (const cubic of curr) {
        if (!isZeroLengthCubic(cubic)) allCubics.push(cubic);
      }
      const last = curr[curr.length - 1];
      const firstNext = next[0];
      const edge = straightCubic(last.anchor1X, last.anchor1Y, firstNext.anchor0X, firstNext.anchor0Y);
      if (!isZeroLengthCubic(edge)) allCubics.push(edge);
    }

    return new RoundedPolygon(allCubics);
  }

  static regular(
    numVertices: number,
    radius = 1,
    defaultRounding: CornerRounding = UNROUNDED,
    perVertexRounding?: readonly CornerRounding[]
  ): RoundedPolygon {
    const vertices: Point[] = [];
    for (let i = 0; i < numVertices; i++) {
      const angle = (Math.PI * 2 * i) / numVertices;
      vertices.push(pt(Math.cos(angle) * radius, Math.sin(angle) * radius));
    }
    return RoundedPolygon.fromVertices(vertices, defaultRounding, perVertexRounding);
  }

  static circle(numVertices = 8, radius = 1): RoundedPolygon {
    const outerRadius = radius / Math.cos(Math.PI / numVertices);
    return RoundedPolygon.regular(numVertices, outerRadius, rounding(radius));
  }

  static rectangle(
    width = 2,
    height = 2,
    defaultRounding: CornerRounding = UNROUNDED,
    perVertexRounding?: readonly CornerRounding[]
  ): RoundedPolygon {
    const left = -width / 2;
    const right = width / 2;
    const top = -height / 2;
    const bottom = height / 2;
    // 与 AndroidX RoundedPolygon.rectangle 顶点顺序完全一致（顺时针，SVG y 轴向下）
    return RoundedPolygon.fromVertices(
      [pt(right, bottom), pt(left, bottom), pt(left, top), pt(right, top)],
      defaultRounding,
      perVertexRounding
    );
  }

  static star(
    numVerticesPerRadius: number,
    radius = 1,
    innerRadius = 0.5,
    outerRounding: CornerRounding = UNROUNDED,
    innerRounding?: CornerRounding
  ): RoundedPolygon {
    const vertices: Point[] = [];
    const perVertexRounding: CornerRounding[] | undefined = innerRounding ? [] : undefined;
    const step = (Math.PI * 2) / numVerticesPerRadius;
    for (let i = 0; i < numVerticesPerRadius; i++) {
      const a0 = step * i;
      const a1 = a0 + step / 2;
      vertices.push(pt(Math.cos(a0) * radius, Math.sin(a0) * radius));
      vertices.push(pt(Math.cos(a1) * innerRadius, Math.sin(a1) * innerRadius));
      if (perVertexRounding) {
        perVertexRounding.push(outerRounding, innerRounding ?? outerRounding);
      }
    }
    return RoundedPolygon.fromVertices(vertices, outerRounding, perVertexRounding);
  }

  transformed(fn: (x: number, y: number) => Point): RoundedPolygon {
    return new RoundedPolygon(
      this.cubics.map(c => {
        const a0 = fn(c.anchor0X, c.anchor0Y);
        const c0 = fn(c.control0X, c.control0Y);
        const c1 = fn(c.control1X, c.control1Y);
        const a1 = fn(c.anchor1X, c.anchor1Y);
        return {
          anchor0X: a0.x,
          anchor0Y: a0.y,
          control0X: c0.x,
          control0Y: c0.y,
          control1X: c1.x,
          control1Y: c1.y,
          anchor1X: a1.x,
          anchor1Y: a1.y
        };
      })
    );
  }

  rotated(deg: number): RoundedPolygon {
    const rad = (deg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    return this.transformed((x, y) => ({ x: x * cos - y * sin, y: x * sin + y * cos }));
  }

  scaled(sx: number, sy: number): RoundedPolygon {
    return this.transformed((x, y) => ({ x: x * sx, y: y * sy }));
  }

  /**
   * 计算所有三次贝塞尔曲线的精确包围盒并等比居中归一化至 `[0, size] × [0, size]`
   */
  normalized(size = VIEWBOX_SIZE): RoundedPolygon {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    const expand1D = (p0: number, p1: number, p2: number, p3: number, isX: boolean) => {
      const update = (v: number) => {
        if (isX) {
          if (v < minX) minX = v;
          if (v > maxX) maxX = v;
        } else {
          if (v < minY) minY = v;
          if (v > maxY) maxY = v;
        }
      };
      update(p0);
      update(p3);
      // 求解导数 B'(t) = 3(at^2 + 2bt + c) = 0
      const a = -p0 + 3 * p1 - 3 * p2 + p3;
      const b = 2 * (p0 - 2 * p1 + p2);
      const c = p1 - p0;
      const evalAt = (t: number) => {
        if (t <= 0 || t >= 1) return;
        const mt = 1 - t;
        update(
          mt * mt * mt * p0 +
            3 * mt * mt * t * p1 +
            3 * mt * t * t * p2 +
            t * t * t * p3
        );
      };
      if (Math.abs(a) < 1e-9) {
        if (Math.abs(b) > 1e-9) evalAt(-c / b);
      } else {
        const disc = b * b - 4 * a * c;
        if (disc >= 0) {
          const s = Math.sqrt(disc);
          evalAt((-b + s) / (2 * a));
          evalAt((-b - s) / (2 * a));
        }
      }
    };

    for (const c of this.cubics) {
      expand1D(c.anchor0X, c.control0X, c.control1X, c.anchor1X, true);
      expand1D(c.anchor0Y, c.control0Y, c.control1Y, c.anchor1Y, false);
    }

    const width = maxX - minX;
    const height = maxY - minY;
    const side = Math.max(width, height) || 1;
    const offsetX = (side - width) / 2 - minX;
    const offsetY = (side - height) / 2 - minY;
    const scale = size / side;

    return this.transformed((x, y) => ({
      x: (x + offsetX) * scale,
      y: (y + offsetY) * scale
    }));
  }

  toSvgPath(): string {
    if (this.cubics.length === 0) return '';
    const first = this.cubics[0];
    const parts: string[] = [`M ${fmt(first.anchor0X)} ${fmt(first.anchor0Y)}`];
    for (const c of this.cubics) {
      if (isStraightCubic(c)) {
        parts.push(`L ${fmt(c.anchor1X)} ${fmt(c.anchor1Y)}`);
      } else {
        parts.push(
          `C ${fmt(c.control0X)} ${fmt(c.control0Y)} ${fmt(c.control1X)} ${fmt(c.control1Y)} ${fmt(c.anchor1X)} ${fmt(c.anchor1Y)}`
        );
      }
    }
    parts.push('Z');
    return parts.join(' ');
  }
}

const fmt = (n: number): string => {
  const v = Math.abs(n) < 1e-4 ? 0 : Math.round(n * 100) / 100;
  return String(v);
};

// ── Jetpack Compose MaterialShapes 官方 35 形状定义 ──

const cornerRound15 = rounding(0.15);
const cornerRound20 = rounding(0.2);
const cornerRound30 = rounding(0.3);
const cornerRound50 = rounding(0.5);
const cornerRound100 = rounding(1.0);

const pnr = (x: number, y: number, r: CornerRounding = UNROUNDED): PointNRound => ({
  o: pt(x, y),
  r
});

function doRepeat(
  points: readonly PointNRound[],
  reps: number,
  center: Point,
  mirroring: boolean
): PointNRound[] {
  if (mirroring) {
    const angles = points.map(p => (Math.atan2(p.o.y - center.y, p.o.x - center.x) * 180) / Math.PI);
    const distances = points.map(p => lenPt(subPt(p.o, center)));
    const actualReps = reps * 2;
    const sectionAngle = 360 / actualReps;
    const out: PointNRound[] = [];

    for (let rep = 0; rep < actualReps; rep++) {
      for (let index = 0; index < points.length; index++) {
        const i = rep % 2 === 0 ? index : points.length - 1 - index;
        if (i > 0 || rep % 2 === 0) {
          const angleDeg =
            sectionAngle * rep +
            (rep % 2 === 0 ? angles[i] : sectionAngle - angles[i] + 2 * angles[0]);
          const rad = (angleDeg * Math.PI) / 180;
          out.push({
            o: pt(center.x + Math.cos(rad) * distances[i], center.y + Math.sin(rad) * distances[i]),
            r: points[i].r
          });
        }
      }
    }
    return out;
  }

  const np = points.length;
  const out: PointNRound[] = [];
  for (let idx = 0; idx < np * reps; idx++) {
    const src = points[idx % np];
    const deg = (Math.floor(idx / np) * 360) / reps;
    out.push({
      o: rotatePointDeg(src.o, deg, center),
      r: src.r
    });
  }
  return out;
}

function customPolygon(
  points: readonly PointNRound[],
  reps: number,
  mirroring = false,
  center: Point = pt(0.5, 0.5)
): RoundedPolygon {
  const actualPoints = doRepeat(points, reps, center, mirroring);
  return RoundedPolygon.fromVertices(
    actualPoints.map(p => p.o),
    UNROUNDED,
    actualPoints.map(p => p.r)
  );
}

const SHAPE_BUILDERS: Record<M3ShapeName, () => RoundedPolygon> = {
  circle: () => RoundedPolygon.circle(10),

  square: () => RoundedPolygon.rectangle(1, 1, cornerRound30),

  slanted: () =>
    customPolygon(
      [
        pnr(0.926, 0.97, rounding(0.189, 0.811)),
        pnr(-0.021, 0.967, rounding(0.187, 0.057))
      ],
      2
    ),

  arch: () =>
    RoundedPolygon.regular(4, 1, UNROUNDED, [
      cornerRound100,
      cornerRound100,
      cornerRound20,
      cornerRound20
    ]).rotated(-135),

  semicircle: () =>
    RoundedPolygon.rectangle(1.6, 1, UNROUNDED, [
      cornerRound20,
      cornerRound20,
      cornerRound100,
      cornerRound100
    ]),

  oval: () => RoundedPolygon.circle().scaled(1, 0.64).rotated(-45),

  pill: () =>
    customPolygon(
      [
        pnr(0.961, 0.039, rounding(0.426)),
        pnr(1.001, 0.428),
        pnr(1.0, 0.609, rounding(1.0))
      ],
      2,
      true
    ),

  triangle: () => RoundedPolygon.regular(3, 1, cornerRound20).rotated(-90),

  arrow: () =>
    customPolygon(
      [
        pnr(0.5, 0.892, rounding(0.313)),
        pnr(-0.216, 1.05, rounding(0.207)),
        pnr(0.499, -0.16, rounding(0.215, 1.0)),
        pnr(1.225, 1.06, rounding(0.211))
      ],
      1
    ),

  fan: () =>
    customPolygon(
      [
        pnr(1.004, 1.0, rounding(0.148, 0.417)),
        pnr(0.0, 1.0, rounding(0.151)),
        pnr(0.0, -0.003, rounding(0.148)),
        pnr(0.978, 0.02, rounding(0.803))
      ],
      1
    ),

  diamond: () =>
    customPolygon(
      [
        pnr(0.5, 1.096, rounding(0.151, 0.524)),
        pnr(0.04, 0.5, rounding(0.159))
      ],
      2
    ),

  clamshell: () =>
    customPolygon(
      [
        pnr(0.171, 0.841, rounding(0.159)),
        pnr(-0.02, 0.5, rounding(0.14)),
        pnr(0.17, 0.159, rounding(0.159))
      ],
      2
    ),

  pentagon: () =>
    customPolygon(
      [
        pnr(0.5, -0.009, rounding(0.172)),
        pnr(1.03, 0.365, rounding(0.164)),
        pnr(0.828, 0.97, rounding(0.169))
      ],
      1,
      true
    ),

  gem: () =>
    customPolygon(
      [
        pnr(0.499, 1.023, rounding(0.241, 0.778)),
        pnr(-0.005, 0.792, rounding(0.208)),
        pnr(0.073, 0.258, rounding(0.228)),
        pnr(0.433, 0.0, rounding(0.491))
      ],
      1,
      true
    ),

  'very-sunny': () =>
    customPolygon(
      [
        pnr(0.5, 1.08, rounding(0.085)),
        pnr(0.358, 0.843, rounding(0.085))
      ],
      8
    ),

  sunny: () => RoundedPolygon.star(8, 1, 0.8, cornerRound15),

  'cookie-4': () =>
    customPolygon(
      [
        pnr(1.237, 1.236, rounding(0.258)),
        pnr(0.5, 0.918, rounding(0.233))
      ],
      4
    ),

  'cookie-6': () =>
    customPolygon(
      [
        pnr(0.723, 0.884, rounding(0.394)),
        pnr(0.5, 1.099, rounding(0.398))
      ],
      6
    ),

  'cookie-7': () => RoundedPolygon.star(7, 1, 0.75, cornerRound50).rotated(-90),

  'cookie-9': () => RoundedPolygon.star(9, 1, 0.8, cornerRound50).rotated(-90),

  'cookie-12': () => RoundedPolygon.star(12, 1, 0.8, cornerRound50).rotated(-90),

  'clover-4': () =>
    customPolygon(
      [
        pnr(0.5, 0.074),
        pnr(0.725, -0.099, rounding(0.476))
      ],
      4,
      true
    ),

  'clover-8': () =>
    customPolygon(
      [
        pnr(0.5, 0.036),
        pnr(0.758, -0.101, rounding(0.209))
      ],
      8
    ),

  burst: () =>
    customPolygon(
      [
        pnr(0.5, -0.006, rounding(0.006)),
        pnr(0.592, 0.158, rounding(0.006))
      ],
      12
    ),

  'soft-burst': () =>
    customPolygon(
      [
        pnr(0.193, 0.277, rounding(0.053)),
        pnr(0.176, 0.055, rounding(0.053))
      ],
      10
    ),

  boom: () =>
    customPolygon(
      [
        pnr(0.457, 0.296, rounding(0.007)),
        pnr(0.5, -0.051, rounding(0.007))
      ],
      15
    ),

  'soft-boom': () =>
    customPolygon(
      [
        pnr(0.733, 0.454),
        pnr(0.839, 0.437, rounding(0.532)),
        pnr(0.949, 0.449, rounding(0.439, 1.0)),
        pnr(0.998, 0.478, rounding(0.174))
      ],
      16,
      true
    ),

  flower: () =>
    customPolygon(
      [
        pnr(0.37, 0.187),
        pnr(0.416, 0.049, rounding(0.381)),
        pnr(0.479, 0.001, rounding(0.095))
      ],
      8,
      true
    ),

  puffy: () =>
    customPolygon(
      [
        pnr(0.5, 0.053),
        pnr(0.545, -0.04, rounding(0.405)),
        pnr(0.67, -0.035, rounding(0.426)),
        pnr(0.717, 0.066, rounding(0.574)),
        pnr(0.722, 0.128),
        pnr(0.777, 0.002, rounding(0.36)),
        pnr(0.914, 0.149, rounding(0.66)),
        pnr(0.926, 0.289, rounding(0.66)),
        pnr(0.881, 0.346),
        pnr(0.94, 0.344, rounding(0.126)),
        pnr(1.003, 0.437, rounding(0.255))
      ],
      2,
      true
    ).scaled(1, 0.742),

  'puffy-diamond': () =>
    customPolygon(
      [
        pnr(0.87, 0.13, rounding(0.146)),
        pnr(0.818, 0.357),
        pnr(1.0, 0.332, rounding(0.853))
      ],
      4,
      true
    ),

  'ghost-ish': () =>
    customPolygon(
      [
        pnr(0.5, 0.0, rounding(1.0)),
        pnr(1.0, 0.0, rounding(1.0)),
        pnr(1.0, 1.14, rounding(0.254, 0.106)),
        pnr(0.575, 0.906, rounding(0.253))
      ],
      1,
      true
    ),

  'pixel-circle': () =>
    customPolygon(
      [
        pnr(0.5, 0.0),
        pnr(0.704, 0.0),
        pnr(0.704, 0.065),
        pnr(0.843, 0.065),
        pnr(0.843, 0.148),
        pnr(0.926, 0.148),
        pnr(0.926, 0.296),
        pnr(1.0, 0.296)
      ],
      2,
      true
    ),

  'pixel-triangle': () =>
    customPolygon(
      [
        pnr(0.11, 0.5),
        pnr(0.113, 0.0),
        pnr(0.287, 0.0),
        pnr(0.287, 0.087),
        pnr(0.421, 0.087),
        pnr(0.421, 0.17),
        pnr(0.56, 0.17),
        pnr(0.56, 0.265),
        pnr(0.674, 0.265),
        pnr(0.675, 0.344),
        pnr(0.789, 0.344),
        pnr(0.789, 0.439),
        pnr(0.888, 0.439)
      ],
      1,
      true
    ),

  bun: () =>
    customPolygon(
      [
        pnr(0.796, 0.5),
        pnr(0.853, 0.518, rounding(1.0)),
        pnr(0.992, 0.631, rounding(1.0)),
        pnr(0.968, 1.0, rounding(1.0))
      ],
      2,
      true
    ),

  heart: () =>
    customPolygon(
      [
        pnr(0.5, 0.268, rounding(0.016)),
        pnr(0.792, -0.066, rounding(0.958)),
        pnr(1.064, 0.276, rounding(1.0)),
        pnr(0.501, 0.946, rounding(0.129))
      ],
      1,
      true
    )
};

const pathCache = new Map<M3ShapeName, string>();

export function isM3ShapeName(value: string): value is M3ShapeName {
  return Object.prototype.hasOwnProperty.call(SHAPE_BUILDERS, value);
}

/**
 * 获取指定 Material 3 Expressive 形状的归一化 SVG `d` 路径（`viewBox="0 0 100 100"`）。
 */
export function getM3ShapePath(name: M3ShapeName): string {
  const key: M3ShapeName = isM3ShapeName(name) ? name : 'sunny';
  const cached = pathCache.get(key);
  if (cached) return cached;
  const path = SHAPE_BUILDERS[key]().normalized(VIEWBOX_SIZE).toSvgPath();
  pathCache.set(key, path);
  return path;
}
