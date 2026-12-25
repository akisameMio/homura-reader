/* ============================================================================
   HOMURA · 阅读版式度量
   ----------------------------------------------------------------------------
   分页器与阅读视图共用同一套页宽 / 行高 / 页边距计算，避免「测量用一套、渲染
   用另一套」把最后一行裁掉。返回的 textWidth / textHeight 就是正文栏的实际
   内容盒，视图只负责把它摆到画布上。
   ========================================================================== */

import type { ReaderPage } from '../types.ts';

export interface ReaderFolio {
  pageNumber: number;
  position: 'left' | 'right' | 'center';
}

/** 页码跟实际纸页对齐；RTL 对调左右，单排页也跟随各自的起读栏。 */
export function resolveReaderFolios(pages: ReaderPage[], options: { rtl: boolean; singleOnRight: boolean; startIndex: number; }): ReaderFolio[] {
  const folios = pages.map((page, index): ReaderFolio => {
    const explicit = Number(page.pageNumber);
    return {
      pageNumber: Number.isFinite(explicit) && explicit > 0 ? explicit : options.startIndex + index + 1,
      position: pages.length > 1 ? (index === 0 ? 'left' : 'right') : options.singleOnRight ? (options.rtl ? 'left' : 'right') : 'center'
    };
  });
  if (folios.length > 1 && options.rtl) {
    folios.reverse();
    folios.forEach((folio, index) => { folio.position = index === 0 ? 'left' : 'right'; });
  }
  return folios;
}

/** 正文字体：只暴露有稳定 CJK 覆盖的系统字体栈，不引入网络字体。 */
export const READER_FONT_OPTIONS = [
  {
    value: 'system',
    label: '原始',
    stack: '"Inter", "PingFang SC", "Hiragino Sans GB", system-ui, -apple-system, sans-serif'
  },
  {
    value: 'square',
    label: '方体',
    stack: '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", sans-serif'
  },
  {
    value: 'song',
    label: '宋体',
    stack: '"Songti SC", "Noto Serif CJK SC", "Source Han Serif SC", serif'
  },
  {
    value: 'kai',
    label: '楷体',
    stack: '"Kaiti SC", "STKaiti", "KaiTi", serif'
  },
  {
    value: 'round',
    label: '圆体',
    stack: '"Yuanti SC", "Hiragino Maru Gothic ProN", "Quicksand", "PingFang SC", sans-serif'
  }
];

export const INSTALLED_FONT_PREFIX = 'installed:';
export const LATIN_FONT_FOLLOW = 'follow';
const INSTALLED_FONT_MAX_LENGTH = 120;
const INSTALLED_FONT_FALLBACK_STACK = '"PingFang SC", "Hiragino Sans GB", "Noto Sans CJK SC", "Microsoft YaHei", system-ui, -apple-system, sans-serif';
const FORBIDDEN_FONT_CHARS = /[\u0000-\u001f\u007f"';{}\\():/]/;

// 早期版本只存了 song / hei / kai，旧值在这里归一，避免老读者书掉回默认。
const FONT_ALIASES = { hei: 'square', default: 'system' };

export function isValidInstalledFontName(name: unknown): name is string {
  if (typeof name !== 'string') return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed !== name || trimmed.length > INSTALLED_FONT_MAX_LENGTH) return false;
  if (trimmed.startsWith('.') || trimmed.startsWith('@')) return false;
  return !FORBIDDEN_FONT_CHARS.test(trimmed);
}

export function toInstalledFontValue(name: string): string {
  return `${INSTALLED_FONT_PREFIX}${name.trim()}`;
}

export function extractInstalledFontName(value: unknown): string | null {
  if (typeof value !== 'string' || !value.startsWith(INSTALLED_FONT_PREFIX)) return null;
  const name = value.slice(INSTALLED_FONT_PREFIX.length);
  return isValidInstalledFontName(name) ? name : null;
}

export function isValidFontValue(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (READER_FONT_OPTIONS.some((option) => option.value === value)) return true;
  return extractInstalledFontName(value) !== null;
}

export function isValidLatinFontValue(value: unknown): value is string {
  if (value === LATIN_FONT_FOLLOW) return true;
  return extractInstalledFontName(value) !== null;
}

export function resolveFontValue(value: unknown): string {
  const normalized = (FONT_ALIASES as Record<string, string>)[value as string] || value;
  if (isValidFontValue(normalized)) return normalized;
  return 'system';
}

export function resolveLatinFontValue(value: unknown): string {
  if (isValidLatinFontValue(value)) return value;
  return LATIN_FONT_FOLLOW;
}

export function resolveFontLabel(value: unknown): { text: string; translate: boolean } {
  const resolved = resolveFontValue(value);
  const installed = extractInstalledFontName(resolved);
  if (installed) return { text: installed, translate: false };
  const match = READER_FONT_OPTIONS.find((option) => option.value === resolved);
  return { text: match?.label || '原始', translate: true };
}

export function resolveLatinFontLabel(value: unknown): { text: string; translate: boolean } {
  const resolved = resolveLatinFontValue(value);
  const installed = extractInstalledFontName(resolved);
  if (installed) return { text: installed, translate: false };
  return { text: '跟随中文字体', translate: true };
}

/** 行距档位：贴近纸书与苹果图书的中文阅读密度，标准档取 1.68。 */
export const READER_LINE_HEIGHT_OPTIONS = [
  { value: 'tight', label: '紧凑', ratio: 1.5 },
  { value: 'normal', label: '标准', ratio: 1.68 },
  { value: 'loose', label: '宽松', ratio: 1.95 }
];

/** 页边距档位：桌面按视口宽度取比例，手机取固定值。 */
export const READER_MARGIN_OPTIONS = [
  { value: 'narrow', label: '窄' },
  { value: 'normal', label: '标准' },
  { value: 'wide', label: '宽' }
];

const DESKTOP_PAD_RATIO = { narrow: 0.055, normal: 0.08, wide: 0.115 };
const COMPACT_PAD = { narrow: 16, normal: 24, wide: 32 };

const FOLIO_HEIGHT = 24;
const TOP_CHROME = { compact: 84, desktop: 78 };
const BOTTOM_CHROME = { compact: 60, desktop: 56 };
const DOUBLE_PAGE_MAX = 600;
const SINGLE_PAGE_MAX = 640;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function resolveFontStack(value: unknown, latinValue?: unknown) {
  const resolved = resolveFontValue(value);
  const installed = extractInstalledFontName(resolved);
  const cjkStack = installed
    ? `"${installed}", ${INSTALLED_FONT_FALLBACK_STACK}`
    : (READER_FONT_OPTIONS.find((option) => option.value === resolved) || READER_FONT_OPTIONS.find((option) => option.value === 'system'))!.stack;
  const latinName = extractInstalledFontName(resolveLatinFontValue(latinValue));
  return latinName ? `"${latinName}", ${cjkStack}` : cjkStack;
}

/**
 * 解析无封面书本的封面文字字体栈：
 * 优先遵循该书保存的阅读字体，未单独设置时回退到应用默认阅读字体。
 */
export function resolveBookCoverFontStack(
  progressRecord: unknown,
  defaults?: { fontFamily?: unknown; latinFontFamily?: unknown } | null
): string {
  const rec = (progressRecord && typeof progressRecord === 'object'
    ? progressRecord
    : null) as (Record<string, unknown> & { layout?: Record<string, unknown> }) | null;
  const layout = (rec?.layout && typeof rec.layout === 'object' ? rec.layout : rec) as Record<string, unknown> | null;
  const bookFont = typeof layout?.fontFamily === 'string' && layout.fontFamily
    ? layout.fontFamily
    : undefined;
  const bookLatin = typeof layout?.latinFontFamily === 'string' && layout.latinFontFamily
    ? layout.latinFontFamily
    : undefined;
  return resolveFontStack(
    bookFont ?? defaults?.fontFamily,
    bookLatin ?? defaults?.latinFontFamily
  );
}

export function resolveLineHeight(value: unknown) {
  const match = READER_LINE_HEIGHT_OPTIONS.find((option) => option.value === value);
  return (match || READER_LINE_HEIGHT_OPTIONS[1]).ratio;
}

/**
 * 计算一页正文的几何。
 *
 * @param {object} input
 * @param {number} input.width   阅读舞台宽度
 * @param {number} input.height  阅读舞台高度
 * @param {object} input.layout  reader.layoutConfig（direction / spread / fontFamily / latinFontFamily / lineHeight / pageMargin）
 * @param {boolean} [input.compact] 是否走手机版式（<900px）
 */
interface ReaderLayoutPrefs {
  pageMargin?: string;
  spread?: number | string;
  fontSize?: number | string;
  fontFamily?: string | unknown;
  latinFontFamily?: string | unknown;
  lineHeight?: unknown;
  verticalText?: boolean;
  [key: string]: unknown;
}

export function resolveReaderMetrics({ width, height, layout = {}, compact = false }: { width: number | string; height: number | string; layout?: ReaderLayoutPrefs; compact?: boolean }) {
  const safeWidth = Math.max(0, Number(width) || 0);
  const safeHeight = Math.max(0, Number(height) || 0);
  const marginKey = (READER_MARGIN_OPTIONS.some((option) => option.value === layout.pageMargin)
    ? layout.pageMargin
    : 'normal') as 'narrow' | 'normal' | 'wide';
  const fontSize = Math.max(12, Number(layout.fontSize) || 18);

  const padX = compact
    ? COMPACT_PAD[marginKey]
    : clamp(Math.round(safeWidth * DESKTOP_PAD_RATIO[marginKey]), 28, 160);
  const gutter = compact ? 24 : clamp(Math.round(safeWidth * 0.052), 40, 88);
  const padTop = compact ? TOP_CHROME.compact : TOP_CHROME.desktop;
  const padBottom = compact ? BOTTOM_CHROME.compact : BOTTOM_CHROME.desktop;

  const innerWidth = Math.max(120, safeWidth - padX * 2);
  // 与 DOUBLE_SPREAD_MIN_WIDTH 一致：窄于 768 或走手机布局（compact）一律单页，
  // 否则分页器按双栏算宽度、视图却只渲染一页，单页会被挤到右栏。
  const wantsDouble = Number(layout.spread) === 2 && !compact && safeWidth >= 768;
  const doubleWidth = (innerWidth - gutter) / 2;
  // 双页在窄窗口或大字号下会挤成细条，每栏至少保留 300px 或 13 个字宽，不足时自动退回单页。
  const minDoubleColumnWidth = Math.max(300, Math.round(fontSize * 13));
  const isDouble = wantsDouble && doubleWidth >= minDoubleColumnWidth;
  const textWidth = isDouble
    ? Math.min(DOUBLE_PAGE_MAX, doubleWidth)
    : Math.min(SINGLE_PAGE_MAX, innerWidth);

  const textHeight = Math.max(160, safeHeight - padTop - padBottom - FOLIO_HEIGHT);

  return {
    padX,
    padTop,
    padBottom,
    gutter: isDouble ? gutter : 0,
    folioHeight: FOLIO_HEIGHT,
    isDouble,
    textWidth: Math.round(textWidth),
    textHeight: Math.round(textHeight)
  };
}

/** 正文容器需要的内联变量：字体、字号、行高、段距都与测量保持一致。 */
export function resolveProseStyle(layout: ReaderLayoutPrefs = {}, _metrics: Record<string, unknown> = {}) {
  const fontSize = Number(layout.fontSize) || 18;
  return {
    '--reader-font-family': resolveFontStack(layout.fontFamily, layout.latinFontFamily),
    '--reader-font-size': `${fontSize}px`,
    '--reader-line-height': String(resolveLineHeight(layout.lineHeight)),
    '--reader-para-gap': `${(fontSize * 0.42).toFixed(1)}px`,
    '--reader-writing-mode': layout.verticalText && layout.direction !== 'vertical' ? 'vertical-rl' : 'horizontal-tb'
  };
}

export interface ReaderChapterTick {
  percent: number;
  pageIndex: number;
  /** 刻度专属名称（如大卷/大部标题），悬停刻度时优先显示 */
  label?: string;
  /** 刻度对应的父级目录名称（不重复时供气泡副标题展示） */
  parentLabel?: string | null;
}

export interface ReaderOutlineTickCandidate {
  title: string;
  depth: number;
  pageIndex: number | null;
  percent: number | null;
}

export interface ResolveChapterTicksOptions {
  /** 滑条实际可用长度（px），横排为宽、竖排为高 */
  trackSizePx: number;
  /** 宽屏下允许显示的最大刻度数，默认 25 */
  maxCount?: number;
  /** 相邻刻度最小像素间距，默认 18px */
  minGapPx?: number;
  /** 两端留白百分比，默认 1.5% */
  edgePercent?: number;
}

export const CHAPTER_TICK_MAX_COUNT = 25;
export const CHAPTER_TICK_MIN_GAP_PX = 18;
export const CHAPTER_TICK_EDGE_PERCENT = 1.5;

export function normalizeDuplicateParentTitle(parentTitle: string | null | undefined, chapterTitle: string): string | null {
  const parent = String(parentTitle || '').trim();
  const title = String(chapterTitle || '').trim();
  if (!parent || !title) return null;
  const normParent = parent.replace(/\s+/g, ' ').toLowerCase();
  const normTitle = title.replace(/\s+/g, ' ').toLowerCase();
  if (normTitle === normParent || normTitle.includes(normParent)) return null;
  return parent;
}

interface PositionedOutlineNode {
  title: string;
  depth: number;
  pageIndex: number;
  percent: number;
  parentTitle: string | null;
}

function buildPositionedOutlineNodes(entries: readonly ReaderOutlineTickCandidate[]): PositionedOutlineNode[] {
  if (!entries.length) return [];
  const inheritedPosition = new Array<{ pageIndex: number; percent: number } | null>(entries.length).fill(null);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.pageIndex !== null && entry.percent !== null && Number.isFinite(entry.percent)) {
      inheritedPosition[i] = { pageIndex: entry.pageIndex, percent: entry.percent };
      continue;
    }
    // 纯分组父节点（如“旧约”）本身无页码时，继承其首个有效子节点的位置。
    for (let j = i + 1; j < entries.length; j++) {
      const next = entries[j]!;
      if (next.depth <= entry.depth) break;
      if (next.pageIndex !== null && next.percent !== null && Number.isFinite(next.percent)) {
        inheritedPosition[i] = { pageIndex: next.pageIndex, percent: next.percent };
        break;
      }
    }
  }

  const stack: Array<{ depth: number; title: string }> = [];
  const nodes: PositionedOutlineNode[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    const title = String(entry.title || '').trim();
    while (stack.length > 0 && stack[stack.length - 1]!.depth >= entry.depth) {
      stack.pop();
    }
    const parentTitle = stack.length > 0 ? stack[stack.length - 1]!.title : null;
    const pos = inheritedPosition[i];
    if (pos) {
      nodes.push({
        title,
        depth: entry.depth,
        pageIndex: pos.pageIndex,
        percent: pos.percent,
        parentTitle
      });
    }
    if (title) stack.push({ depth: entry.depth, title });
  }
  return nodes;
}

function selectLevelTicks(
  candidates: readonly ReaderChapterTick[],
  effectiveMaxCount: number,
  minGapPercent: number,
  edgePercent: number
): { fits: boolean; ticks: ReaderChapterTick[]; interiorCount: number } {
  // 按 pageIndex 去重（同页取靠后者，以便较深层子节点覆盖同起点的父节点，或保留单层顺序）
  const byPage = new Map<number, ReaderChapterTick>();
  for (const item of candidates) {
    if (!Number.isFinite(item.percent)) continue;
    if (item.percent < edgePercent || item.percent > 100 - edgePercent) continue;
    byPage.set(item.pageIndex, item);
  }
  const interior = Array.from(byPage.values()).sort((a, b) => a.percent - b.percent);
  if (interior.length === 0) return { fits: false, ticks: [], interiorCount: 0 };
  if (interior.length > effectiveMaxCount) return { fits: false, ticks: [], interiorCount: interior.length };

  const ticks: ReaderChapterTick[] = [];
  let lastPercent = -Infinity;
  for (const item of interior) {
    if (item.percent - lastPercent < minGapPercent) continue;
    ticks.push({
      percent: Math.round(item.percent * 10) / 10,
      pageIndex: item.pageIndex,
      ...(item.label ? { label: item.label } : {}),
      ...(item.parentLabel !== undefined ? { parentLabel: item.parentLabel } : {})
    });
    lastPercent = item.percent;
  }
  return { fits: true, ticks, interiorCount: interior.length };
}

/**
 * 计算进度滑块上要展示的章节刻度：
 * 1. 按宽屏上限 + 轨道像素宽度算出当前屏幕容量；
 * 2. 有多级目录时从最外层往下挑“不拥挤且尽量细”的层级；
 * 3. 无多级目录（或最外层也超标）时，总数超标直接返回空数组，不再做无意义的伪随机抽样；
 * 4. 总数合适时仅跳过局部挨得过近的极短章节。
 */
export function resolveChapterTicks(
  outlineCandidates: readonly ReaderOutlineTickCandidate[],
  flatCandidates: readonly ReaderChapterTick[],
  options: ResolveChapterTicksOptions
): ReaderChapterTick[] {
  const maxCount = Math.max(1, Math.floor(options.maxCount ?? CHAPTER_TICK_MAX_COUNT));
  const minGapPx = Math.max(1, options.minGapPx ?? CHAPTER_TICK_MIN_GAP_PX);
  const edgePercent = Math.max(0, Math.min(20, options.edgePercent ?? CHAPTER_TICK_EDGE_PERCENT));
  const trackSizePx = Number.isFinite(options.trackSizePx) && options.trackSizePx > 0 ? options.trackSizePx : 600;
  const usablePx = trackSizePx * ((100 - edgePercent * 2) / 100);
  const capacityByWidth = Math.floor(usablePx / minGapPx);
  const effectiveMaxCount = Math.min(maxCount, capacityByWidth);
  if (effectiveMaxCount <= 0) return [];
  const minGapPercent = (minGapPx / trackSizePx) * 100;

  const positionedOutline = buildPositionedOutlineNodes(outlineCandidates);
  if (positionedOutline.length > 0) {
    const depths = Array.from(new Set(positionedOutline.map(node => node.depth))).sort((a, b) => a - b);
    let bestTicks: ReaderChapterTick[] = [];
    for (const targetDepth of depths) {
      const levelCandidates: ReaderChapterTick[] = [];
      for (const node of positionedOutline) {
        if (node.depth > targetDepth) continue;
        levelCandidates.push({
          percent: node.percent,
          pageIndex: node.pageIndex,
          ...(node.title ? { label: node.title } : {}),
          parentLabel: node.title ? normalizeDuplicateParentTitle(node.parentTitle, node.title) : null
        });
      }
      const result = selectLevelTicks(levelCandidates, effectiveMaxCount, minGapPercent, edgePercent);
      if (result.fits) {
        bestTicks = result.ticks;
      } else if (result.interiorCount > effectiveMaxCount) {
        // 一旦因数量超标放不下，立刻停止下钻，保留上一层（若最外层就超标则保持空数组）。
        break;
      }
    }
    return bestTicks;
  }

  const flatResult = selectLevelTicks(flatCandidates, effectiveMaxCount, minGapPercent, edgePercent);
  return flatResult.fits ? flatResult.ticks : [];
}

export interface OutlineContextEntry {
  title: string;
  depth: number;
  chapterIndex?: number | null;
  pageIndex?: number | null;
  fragment?: string;
}

export interface ReaderBubbleContext {
  parentTitle: string | null;
  chapterTitle: string;
}

/**
 * 为预览气泡解析当前页的「父级卷/部名 + 章节名」。
 * 仅在多级目录中存在父节点且当前标题未包含父级名时返回 parentTitle。
 */
export function resolveOutlineBubbleContext(
  entries: readonly OutlineContextEntry[],
  target: {
    pageIndex: number;
    chapterIndex?: number;
    anchorIds?: readonly string[];
    fallbackTitle: string;
    bookTitle?: string;
  }
): ReaderBubbleContext {
  const fallback = String(target.fallbackTitle || '').trim();
  const bookTitle = String(target.bookTitle || '').trim();

  if (!entries.length) {
    return { parentTitle: null, chapterTitle: fallback || bookTitle };
  }

  let activeIdx = -1;
  if (typeof target.chapterIndex === 'number') {
    const anchors = target.anchorIds || [];
    if (anchors.length > 0) {
      activeIdx = entries.findIndex(
        entry => entry.chapterIndex === target.chapterIndex && !!entry.fragment && anchors.includes(entry.fragment)
      );
    }
    if (activeIdx < 0) {
      activeIdx = entries.findIndex(entry => entry.chapterIndex === target.chapterIndex);
    }
    if (activeIdx < 0) {
      for (let i = 0; i < entries.length; i++) {
        const idx = entries[i]!.chapterIndex;
        if (idx != null && idx <= target.chapterIndex) activeIdx = i;
      }
    }
  } else {
    for (let i = 0; i < entries.length; i++) {
      const idx = entries[i]!.pageIndex;
      if (idx != null && idx <= target.pageIndex) activeIdx = i;
    }
  }

  if (activeIdx < 0) {
    return { parentTitle: null, chapterTitle: fallback || bookTitle };
  }

  const activeEntry = entries[activeIdx]!;
  const activeTitle = String(activeEntry.title || '').trim();
  const chapterTitle = fallback || activeTitle || bookTitle;

  let rawParent: string | null = null;
  for (let i = activeIdx - 1; i >= 0; i--) {
    const candidate = entries[i]!;
    if (candidate.depth < activeEntry.depth) {
      const trimmed = String(candidate.title || '').trim();
      if (trimmed) {
        rawParent = trimmed;
        break;
      }
    }
  }

  return {
    parentTitle: normalizeDuplicateParentTitle(rawParent, chapterTitle),
    chapterTitle
  };
}

export const CHAPTER_TICK_SNAP_RADIUS_PX = 8;

/** 查找横坐标命中的最近章节分隔刻度，供鼠标点击吸附使用。 */
export function findChapterTickAtX(
  ticks: readonly ReaderChapterTick[],
  clientX: number,
  trackLeft: number,
  trackWidth: number,
  snapRadiusPx = CHAPTER_TICK_SNAP_RADIUS_PX
): ReaderChapterTick | null {
  if (!ticks.length || !Number.isFinite(clientX) || !Number.isFinite(trackLeft) || trackWidth <= 0 || snapRadiusPx <= 0) {
    return null;
  }
  let closest: ReaderChapterTick | null = null;
  let minDistance = snapRadiusPx;
  for (const tick of ticks) {
    const tickX = trackLeft + (tick.percent / 100) * trackWidth;
    const distance = Math.abs(clientX - tickX);
    if (distance <= snapRadiusPx && (!closest || distance < minDistance)) {
      closest = tick;
      minDistance = distance;
    }
  }
  return closest;
}

export const TOUCH_CHAPTER_SNAP_CAPTURE_PX = 8;
export const TOUCH_CHAPTER_SNAP_RELEASE_PX = 14;

export interface TouchChapterSnapResult {
  snappedTick: ReaderChapterTick | null;
  newlySnapped: boolean;
}

/** 触屏长按拖动带滞回的章节刻度磁吸判定：进入吸附半径锁定，超出释放半径自动脱离。 */
export function resolveTouchChapterSnap(
  ticks: readonly ReaderChapterTick[],
  clientX: number,
  trackLeft: number,
  trackWidth: number,
  currentSnapPageIndex: number | null,
  captureRadiusPx = TOUCH_CHAPTER_SNAP_CAPTURE_PX,
  releaseRadiusPx = TOUCH_CHAPTER_SNAP_RELEASE_PX
): TouchChapterSnapResult {
  if (!ticks.length || !Number.isFinite(clientX) || !Number.isFinite(trackLeft) || trackWidth <= 0 || captureRadiusPx <= 0) {
    return { snappedTick: null, newlySnapped: false };
  }
  const effectiveReleasePx = Math.max(captureRadiusPx, releaseRadiusPx);
  if (currentSnapPageIndex !== null) {
    const currentTick = ticks.find(tick => tick.pageIndex === currentSnapPageIndex) ?? null;
    if (currentTick) {
      const currentDist = Math.abs(clientX - (trackLeft + (currentTick.percent / 100) * trackWidth));
      const nearest = findChapterTickAtX(ticks, clientX, trackLeft, trackWidth, captureRadiusPx);
      if (nearest && nearest.pageIndex !== currentTick.pageIndex) {
        const nearestDist = Math.abs(clientX - (trackLeft + (nearest.percent / 100) * trackWidth));
        if (nearestDist < currentDist) {
          return { snappedTick: nearest, newlySnapped: true };
        }
      }
      if (currentDist <= effectiveReleasePx) {
        return { snappedTick: currentTick, newlySnapped: false };
      }
      return { snappedTick: null, newlySnapped: false };
    }
  }
  const matched = findChapterTickAtX(ticks, clientX, trackLeft, trackWidth, captureRadiusPx);
  return { snappedTick: matched, newlySnapped: matched !== null };
}
