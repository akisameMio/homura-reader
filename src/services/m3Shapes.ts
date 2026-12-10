/**
 * Material 3 Expressive 35-Shape Library
 *
 * 完整覆盖 Google Material 3 Expressive Shape Library 的 35 个官方几何与有机形状，
 * 全部归一化至 `0 0 100 100` 坐标系，通过精确圆弧切点与对称几何算法生成，
 * 零外部依赖，支持懒计算缓存、SVG `<path>` 与 CSS `clip-path` 复用。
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

interface RoundedVertex {
  x: number;
  y: number;
  /** 该顶点的目标圆角半径（0 表示尖角） */
  r?: number;
}

const fmt = (n: number): string => {
  const v = Math.abs(n) < 1e-4 ? 0 : Math.round(n * 100) / 100;
  return String(v);
};

/**
 * 将带独立圆角半径的顺时针多边形（SVG y 轴向下）转换为精确圆弧切点 SVG Path。
 * 自动处理凸角与凹角（星形/曲奇谷底），并对相邻切点做长度夹紧防止自交。
 */
function buildRoundedPolygonPath(vertices: RoundedVertex[]): string {
  const n = vertices.length;
  if (n < 3) return '';

  const edges: Array<{ len: number; ux: number; uy: number }> = [];
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    edges.push({ len, ux: dx / len, uy: dy / len });
  }

  // 计算每个顶点理想切距 d = r / tan(theta / 2)
  const idealD = new Array<number>(n).fill(0);
  const halfAngleTan = new Array<number>(n).fill(1);
  const sweepFlags = new Array<number>(n).fill(1);

  for (let i = 0; i < n; i++) {
    const prevEdge = edges[(i - 1 + n) % n];
    const nextEdge = edges[i];
    // 从当前顶点指向前后顶点的单位向量
    const px = -prevEdge.ux;
    const py = -prevEdge.uy;
    const nx = nextEdge.ux;
    const ny = nextEdge.uy;

    const dot = Math.max(-1, Math.min(1, px * nx + py * ny));
    const theta = Math.acos(dot);
    const t = Math.tan(theta / 2);
    halfAngleTan[i] = t;

    // SVG y 轴向下：入边向量 (prevEdge.ux, prevEdge.uy) × 出边向量 (nx, ny) > 0 为顺时针凸角
    const cross = prevEdge.ux * ny - prevEdge.uy * nx;
    sweepFlags[i] = cross >= 0 ? 1 : 0;

    const r = vertices[i].r ?? 0;
    if (r > 0 && t > 1e-4 && theta < Math.PI - 1e-4) {
      idealD[i] = r / t;
    }
  }

  // 按每条边的可用长度等比缩放两端切距，保证不重叠
  const actualD = [...idealD];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const sum = actualD[i] + actualD[j];
    const maxLen = edges[i].len * 0.998;
    if (sum > maxLen && sum > 0) {
      const scale = maxLen / sum;
      actualD[i] = Math.min(actualD[i], idealD[i] * scale);
      actualD[j] = Math.min(actualD[j], idealD[j] * scale);
    }
  }
  // 二次校验确保相邻边约束全部满足
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const sum = actualD[i] + actualD[j];
    const maxLen = edges[i].len * 0.998;
    if (sum > maxLen && sum > 0) {
      const scale = maxLen / sum;
      actualD[i] *= scale;
      actualD[j] *= scale;
    }
  }

  const segments: string[] = [];
  for (let i = 0; i < n; i++) {
    const v = vertices[i];
    const prevEdge = edges[(i - 1 + n) % n];
    const nextEdge = edges[i];
    const d = actualD[i];

    if (d > 0.05) {
      const t1x = v.x - prevEdge.ux * d;
      const t1y = v.y - prevEdge.uy * d;
      const t2x = v.x + nextEdge.ux * d;
      const t2y = v.y + nextEdge.uy * d;
      const effR = d * halfAngleTan[i];
      segments.push(i === 0 ? `M ${fmt(t1x)} ${fmt(t1y)}` : `L ${fmt(t1x)} ${fmt(t1y)}`);
      segments.push(`A ${fmt(effR)} ${fmt(effR)} 0 0 ${sweepFlags[i]} ${fmt(t2x)} ${fmt(t2y)}`);
    } else {
      segments.push(i === 0 ? `M ${fmt(v.x)} ${fmt(v.y)}` : `L ${fmt(v.x)} ${fmt(v.y)}`);
    }
  }

  segments.push('Z');
  return segments.join(' ');
}

function regularPolygon(
  sides: number,
  radius: number,
  cornerRadius: number,
  startAngleDeg = -90,
  cx = 50,
  cy = 50
): string {
  const vertices: RoundedVertex[] = [];
  for (let i = 0; i < sides; i++) {
    const rad = ((startAngleDeg + (360 * i) / sides) * Math.PI) / 180;
    vertices.push({
      x: cx + Math.cos(rad) * radius,
      y: cy + Math.sin(rad) * radius,
      r: cornerRadius
    });
  }
  return buildRoundedPolygonPath(vertices);
}

function starPolygon(
  points: number,
  outerR: number,
  innerR: number,
  outerCornerR: number,
  innerCornerR = outerCornerR,
  startAngleDeg = -90,
  cx = 50,
  cy = 50
): string {
  const vertices: RoundedVertex[] = [];
  const total = points * 2;
  for (let i = 0; i < total; i++) {
    const isOuter = i % 2 === 0;
    const rad = ((startAngleDeg + (360 * i) / total) * Math.PI) / 180;
    const r = isOuter ? outerR : innerR;
    vertices.push({
      x: cx + Math.cos(rad) * r,
      y: cy + Math.sin(rad) * r,
      r: isOuter ? outerCornerR : innerCornerR
    });
  }
  return buildRoundedPolygonPath(vertices);
}

/**
 * 旋转圆角矩形 / 胶囊（精确圆弧，避免 transform 属性依赖）
 */
function rotatedRoundedRect(
  width: number,
  height: number,
  cornerRadius: number,
  angleDeg: number,
  cx = 50,
  cy = 50
): string {
  const hw = width / 2;
  const hh = height / 2;
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const corners = [
    { x: -hw, y: -hh },
    { x: hw, y: -hh },
    { x: hw, y: hh },
    { x: -hw, y: hh }
  ];
  const vertices: RoundedVertex[] = corners.map(pt => ({
    x: cx + pt.x * cos - pt.y * sin,
    y: cy + pt.x * sin + pt.y * cos,
    r: cornerRadius
  }));
  return buildRoundedPolygonPath(vertices);
}

/**
 * 旋转椭圆（精确 SVG 椭圆弧）
 */
function rotatedEllipse(rx: number, ry: number, angleDeg: number, cx = 50, cy = 50): string {
  const rad = (angleDeg * Math.PI) / 180;
  const dx = Math.cos(rad) * rx;
  const dy = Math.sin(rad) * rx;
  const x1 = cx - dx;
  const y1 = cy - dy;
  const x2 = cx + dx;
  const y2 = cy + dy;
  return [
    `M ${fmt(x1)} ${fmt(y1)}`,
    `A ${fmt(rx)} ${fmt(ry)} ${fmt(angleDeg)} 1 1 ${fmt(x2)} ${fmt(y2)}`,
    `A ${fmt(rx)} ${fmt(ry)} ${fmt(angleDeg)} 1 1 ${fmt(x1)} ${fmt(y1)}`,
    'Z'
  ].join(' ');
}

/**
 * 4叶/8叶幸运草：由 N 个饱满圆瓣拼合，瓣间呈清晰内收凹口
 */
function cloverShape(lobes: number, ringR: number, lobeR: number, startAngleDeg: number): string {
  const step = (Math.PI * 2) / lobes;
  const halfAngle = step / 2;
  // 相邻两圆瓣的交点（外侧/内侧）到中心的距离
  // 圆心在 (ringR, 0) 与 (ringR cos(step), ringR sin(step))，交点位于角平分线 halfAngle 上
  const proj = ringR * Math.cos(halfAngle);
  const perp = ringR * Math.sin(halfAngle);
  const disc = Math.max(0, lobeR * lobeR - perp * perp);
  const notchDist = proj + Math.sqrt(disc);
  // 若相邻交点连线落在圆瓣圆心内侧（xRel < 0），外圆弧跨度 > 180°，largeArcFlag 应为 1
  const xRel = notchDist * Math.cos(halfAngle) - ringR;
  const largeArc = xRel < 0 ? 1 : 0;

  const startRad = (startAngleDeg * Math.PI) / 180;
  const segments: string[] = [];

  for (let i = 0; i < lobes; i++) {
    const aStart = startRad + (i - 0.5) * step;
    const aEnd = startRad + (i + 0.5) * step;
    const sx = 50 + Math.cos(aStart) * notchDist;
    const sy = 50 + Math.sin(aStart) * notchDist;
    const ex = 50 + Math.cos(aEnd) * notchDist;
    const ey = 50 + Math.sin(aEnd) * notchDist;
    if (i === 0) segments.push(`M ${fmt(sx)} ${fmt(sy)}`);
    segments.push(`A ${fmt(lobeR)} ${fmt(lobeR)} 0 ${largeArc} 1 ${fmt(ex)} ${fmt(ey)}`);
  }
  segments.push('Z');
  return segments.join(' ');
}

/**
 * 像素风多边形（网格坐标 0..grid -> 6..94）
 */
function pixelPolygon(gridCoords: Array<[number, number]>, gridSize: number, inset = 6): string {
  const span = 100 - inset * 2;
  const scale = span / gridSize;
  return (
    gridCoords
      .map(([gx, gy], idx) => `${idx === 0 ? 'M' : 'L'} ${fmt(inset + gx * scale)} ${fmt(inset + gy * scale)}`)
      .join(' ') + ' Z'
  );
}

const SHAPE_BUILDERS: Record<M3ShapeName, () => string> = {
  // ── 第一组（15 个基础几何与星芒形状）──
  circle: () => 'M 50 4 A 46 46 0 1 1 50 96 A 46 46 0 1 1 50 4 Z',

  square: () =>
    buildRoundedPolygonPath([
      { x: 7, y: 7, r: 26 },
      { x: 93, y: 7, r: 26 },
      { x: 93, y: 93, r: 26 },
      { x: 7, y: 93, r: 26 }
    ]),

  slanted: () =>
    buildRoundedPolygonPath([
      { x: 18, y: 10, r: 19 },
      { x: 94, y: 10, r: 19 },
      { x: 82, y: 90, r: 19 },
      { x: 6, y: 90, r: 19 }
    ]),

  arch: () =>
    buildRoundedPolygonPath([
      { x: 10, y: 6, r: 40 },
      { x: 90, y: 6, r: 40 },
      { x: 90, y: 92, r: 15 },
      { x: 10, y: 92, r: 15 }
    ]),

  semicircle: () =>
    buildRoundedPolygonPath([
      { x: 6, y: 24, r: 44 },
      { x: 94, y: 24, r: 44 },
      { x: 94, y: 76, r: 11 },
      { x: 6, y: 76, r: 11 }
    ]),

  oval: () => rotatedEllipse(47, 29, -45),

  pill: () => rotatedRoundedRect(88, 64, 32, -45),

  triangle: () => regularPolygon(3, 52, 16, -90, 50, 59),

  arrow: () =>
    // 顶部圆润三角，底边温和上拱（M3 Expressive Arrow）
    [
      'M 41.2 17.5',
      'C 45.2 10.6 54.8 10.6 58.8 17.5',
      'L 87.5 67.8',
      'C 92.6 76.7 84.4 87.2 74.6 84.0',
      'L 56.2 78.2',
      'C 52.2 76.9 47.8 76.9 43.8 78.2',
      'L 25.4 84.0',
      'C 15.6 87.2 7.4 76.7 12.5 67.8',
      'Z'
    ].join(' '),

  fan: () =>
    // 四分之一扇形，左下直角略带圆润
    [
      'M 12 22',
      'C 12 13.5 19.2 8 27.5 9.2',
      'C 64.5 14.5 90 43.5 90 80',
      'C 90 87.2 84.2 92 77 92',
      'L 24 92',
      'C 17.4 92 12 86.6 12 80',
      'Z'
    ].join(' '),

  diamond: () =>
    buildRoundedPolygonPath([
      { x: 50, y: 4, r: 15 },
      { x: 86, y: 50, r: 15 },
      { x: 50, y: 96, r: 15 },
      { x: 14, y: 50, r: 15 }
    ]),

  clamshell: () =>
    buildRoundedPolygonPath([
      { x: 25, y: 18, r: 15 },
      { x: 75, y: 18, r: 15 },
      { x: 96, y: 50, r: 15 },
      { x: 75, y: 82, r: 15 },
      { x: 25, y: 82, r: 15 },
      { x: 4, y: 50, r: 15 }
    ]),

  pentagon: () => regularPolygon(5, 48, 17, -90, 50, 53),

  gem: () => regularPolygon(6, 48, 18, -90, 50, 50),

  // 8 角深谷柔芒（Very sunny）
  'very-sunny': () => starPolygon(8, 49, 34, 8.5, 6.5, -90),

  // ── 第二组（20 个曲奇、四叶草、星爆、云朵与像素形状）──
  // 8 角温润星芒（Sunny —— 与弹窗参考图同款）
  sunny: () => starPolygon(8, 48, 39, 10.5, 9.5, -90),

  'cookie-4': () => starPolygon(4, 48, 37, 22, 18, -45),
  'cookie-6': () => starPolygon(6, 47, 41, 18, 16, -90),
  'cookie-7': () => starPolygon(7, 47, 41.5, 16, 14, -90),
  'cookie-9': () => starPolygon(9, 47, 42.5, 13, 12, -90),
  'cookie-12': () => starPolygon(12, 47, 43.2, 10.5, 9.5, -90),

  'clover-4': () => cloverShape(4, 25.5, 22.5, -45),
  'clover-8': () => cloverShape(8, 32, 16, -67.5),

  // 12 角锐利星爆（Burst）
  burst: () => starPolygon(12, 48, 32, 0, 0, -90),

  // 10 角柔和星爆（Soft burst）
  'soft-burst': () => starPolygon(10, 48, 36.5, 6.8, 5.8, -90),

  // 15 角深谷尖刺（Boom）
  boom: () => starPolygon(15, 49, 21, 0, 0, -90),

  // 16 瓣柔圆雏菊（Soft boom）
  'soft-boom': () => starPolygon(16, 48, 22.5, 4.2, 2.2, -90),

  // 8 瓣饱满花朵（Flower）
  flower: () => starPolygon(8, 48, 26.5, 11.5, 4.5, -90),

  // 横向蓬松云朵（Puffy）
  puffy: () => {
    const cx = 50;
    const cy = 50;
    const vertices: RoundedVertex[] = [];
    const lobes = 10;
    const total = lobes * 2;
    for (let i = 0; i < total; i++) {
      const isOuter = i % 2 === 0;
      const rad = ((-90 + (360 * i) / total) * Math.PI) / 180;
      const rx = isOuter ? 48 : 39;
      const ry = isOuter ? 39 : 31;
      vertices.push({
        x: cx + Math.cos(rad) * rx,
        y: cy + Math.sin(rad) * ry,
        r: isOuter ? 12 : 4.5
      });
    }
    return buildRoundedPolygonPath(vertices);
  },

  // 十字菱形蓬松花（Puffy diamond）
  'puffy-diamond': () => {
    const vertices: RoundedVertex[] = [];
    const total = 16;
    for (let i = 0; i < total; i++) {
      const rad = ((-90 + (360 * i) / total) * Math.PI) / 180;
      const mod = i % 4;
      // 主轴 4 个大圆瓣 + 对角 4 个小肩瓣 + 8 个柔和过渡谷
      const radius = mod === 0 ? 48 : mod === 2 ? 36 : 31;
      const cornerR = mod === 0 ? 15 : mod === 2 ? 10 : 5;
      vertices.push({
        x: 50 + Math.cos(rad) * radius,
        y: 50 + Math.sin(rad) * radius,
        r: cornerR
      });
    }
    return buildRoundedPolygonPath(vertices);
  },

  // 幽灵圆拱（Ghost-ish）
  'ghost-ish': () =>
    [
      'M 10 48',
      'C 10 23.5 27.5 6 50 6',
      'C 72.5 6 90 23.5 90 48',
      'L 90 77',
      'C 90 88.5 79.5 95.5 68.5 91.2',
      'C 62.5 88.8 56.8 84 50 84',
      'C 43.2 84 37.5 88.8 31.5 91.2',
      'C 20.5 95.5 10 88.5 10 77',
      'Z'
    ].join(' '),

  // 像素圆（Pixel circle，12×12 对称像素格）
  'pixel-circle': () =>
    pixelPolygon(
      [
        [4, 0], [8, 0], [8, 1], [10, 1], [10, 2], [11, 2], [11, 4], [12, 4],
        [12, 8], [11, 8], [11, 10], [10, 10], [10, 11], [8, 11], [8, 12], [4, 12],
        [4, 11], [2, 11], [2, 10], [1, 10], [1, 8], [0, 8], [0, 4], [1, 4],
        [1, 2], [2, 2], [2, 1], [4, 1]
      ],
      12
    ),

  // 像素右向三角（Pixel triangle，10×12 对称阶梯）
  'pixel-triangle': () =>
    pixelPolygon(
      [
        [1, 0], [3, 0], [3, 1], [5, 1], [5, 2], [7, 2], [7, 4], [9, 4], [9, 5], [11, 5],
        [11, 7], [9, 7], [9, 8], [7, 8], [7, 10], [5, 10], [5, 11], [3, 11], [3, 12], [1, 12]
      ],
      12
    ),

  // 双层叠压圆包（Bun）
  bun: () =>
    [
      'M 30 8',
      'L 70 8',
      'A 21 21 0 0 1 70 50',
      'A 21 21 0 0 1 70 92',
      'L 30 92',
      'A 21 21 0 0 1 30 50',
      'A 21 21 0 0 1 30 8',
      'Z'
    ].join(' '),

  // 几何圆润爱心（Heart）
  heart: () =>
    [
      'M 50 91',
      'C 48.2 91 46.5 90.2 45.2 88.8',
      'L 16.5 57.8',
      'C 4.5 44.8 6.8 23.5 21.8 14.8',
      'C 32.8 8.4 45.8 12.2 50 23.8',
      'C 54.2 12.2 67.2 8.4 78.2 14.8',
      'C 93.2 23.5 95.5 44.8 83.5 57.8',
      'L 54.8 88.8',
      'C 53.5 90.2 51.8 91 50 91',
      'Z'
    ].join(' ')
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
  const path = SHAPE_BUILDERS[key]();
  pathCache.set(key, path);
  return path;
}
