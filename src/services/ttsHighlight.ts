/* ============================================================================
   HOMURA · TTS 朗读高亮与可见位置定位工具
   ----------------------------------------------------------------------------
   面向 PaginatedView / WebtoonView / EPUB Shadow DOM 三视图的纯 DOM 辅助：
   - 仅用 <span data-homura-tts-wrap="1" data-homura-tts-active="1"> 包裹文本，
     由样式层控制背景高亮，零字号/边距改动，避免引起分页或滚动重排；
   - 与 ttsText.ts 保持一致的跳过标签与注音（ruby/rt）策略。
   ========================================================================== */

import { isFootnoteSupText, normalizeReadableText } from './ttsText.ts';

const TTS_WRAP_ATTR = 'data-homura-tts-wrap';
const TTS_ACTIVE_ATTR = 'data-homura-tts-active';
const SKIP_ANCESTOR_SELECTOR = 'style, script, svg, head, noscript, template, rp, .reader-chapter, .reader-chapter-rule, .epub-end-sentinel, [data-homura-noteref]';
const BLOCK_SELECTOR = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, section, article, tr, pre, dd, dt, figcaption';

export interface TtsHighlightOptions {
  preferRubyText?: boolean;
}

interface TextMapEntry {
  node: Text;
  offset: number;
}

function shouldSkipTextNode(node: Text, preferRubyText: boolean): boolean {
  const parent = node.parentElement;
  if (!parent) return true;
  if (parent.closest(SKIP_ANCESTOR_SELECTOR)) return true;
  const sup = parent.closest('sup');
  if (sup && isFootnoteSupText(sup.textContent || '')) return true;

  const insideRt = Boolean(parent.closest('rt'));
  const ruby = parent.closest('ruby');
  if (ruby) {
    if (!preferRubyText) {
      if (insideRt) return true;
    } else {
      const rtText = Array.from(ruby.querySelectorAll('rt'))
        .map(el => el.textContent || '')
        .join('');
      const hasRt = normalizeReadableText(rtText).length > 0;
      if (hasRt && !insideRt) return true;
      if (!hasRt && insideRt) return true;
    }
  } else if (insideRt && !preferRubyText) {
    return true;
  }
  return false;
}

function isZeroWidth(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (code >= 0x200b && code <= 0x200d) || code === 0x2060 || code === 0xfeff;
}

function isCollapseSpace(ch: string): boolean {
  return /\s/.test(ch) || ch === '\u00a0' || ch === '\u3000';
}

/** 清除根节点内的全部 TTS 朗读高亮包裹并合并相邻文本节点 */
export function clearTtsHighlights(root: Document | ShadowRoot | Element): void {
  const wraps = root.querySelectorAll(`[${TTS_WRAP_ATTR}]`);
  const parentsToNormalize = new Set<Node>();
  for (const el of Array.from(wraps)) {
    const parent = el.parentNode;
    if (!parent) continue;
    parentsToNormalize.add(parent);
    while (el.firstChild) {
      parent.insertBefore(el.firstChild, el);
    }
    parent.removeChild(el);
  }
  for (const el of Array.from(root.querySelectorAll(`[${TTS_ACTIVE_ATTR}]`))) {
    el.removeAttribute(TTS_ACTIVE_ATTR);
  }
  for (const parent of parentsToNormalize) {
    try {
      parent.normalize();
    } catch {
      // 忽略已分离节点 normalize 异常
    }
  }
}

/** 构建归一化文本到原 TextNode 字符位置的映射表 */
function buildVisibleCharMap(root: Element | ShadowRoot, preferRubyText: boolean): { text: string; map: TextMapEntry[] } {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof NodeFilter === 'undefined') return { text: '', map: [] };
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = '';
  const map: TextMapEntry[] = [];
  let pendingSpace: TextMapEntry | null = null;

  let node = walker.nextNode() as Text | null;
  while (node) {
    if (!shouldSkipTextNode(node, preferRubyText)) {
      const data = node.data || '';
      for (let i = 0; i < data.length; i++) {
        const ch = data[i];
        if (isZeroWidth(ch)) continue;
        if (isCollapseSpace(ch)) {
          if (text.length > 0 && !pendingSpace) {
            pendingSpace = { node, offset: i };
          }
          continue;
        }
        if (pendingSpace) {
          text += ' ';
          map.push(pendingSpace);
          pendingSpace = null;
        }
        text += ch;
        map.push({ node, offset: i });
      }
    }
    node = walker.nextNode() as Text | null;
  }

  return { text, map };
}

function findNormalizedMatchRange(haystack: string, needle: string): { start: number; end: number } | null {
  if (!haystack || !needle) return null;
  const exact = haystack.indexOf(needle);
  if (exact >= 0) return { start: exact, end: exact + needle.length };

  // 去除所有空白进行兜底匹配（处理段落边界换行/空格差异）
  const compactHay: string[] = [];
  const hayIdxMap: number[] = [];
  for (let i = 0; i < haystack.length; i++) {
    if (haystack[i] === ' ') continue;
    compactHay.push(haystack[i]);
    hayIdxMap.push(i);
  }
  const compactNeedle = needle.replace(/ /g, '');
  if (!compactNeedle) return null;
  const joinedHay = compactHay.join('');
  const hit = joinedHay.indexOf(compactNeedle);
  if (hit >= 0) {
    return {
      start: hayIdxMap[hit],
      end: hayIdxMap[hit + compactNeedle.length - 1] + 1
    };
  }
  return null;
}

/**
 * 在 root 内查找并高亮匹配 segmentText 的可见文本切片（支持跨 TextNode）。
 * 返回首个高亮包裹元素（或 null）。
 */
export function applyTtsHighlight(
  root: Element | ShadowRoot,
  segmentText: string,
  options: TtsHighlightOptions = {}
): Range | HTMLElement | null {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc) return null;
  clearTtsHighlights(root);

  const target = normalizeReadableText(segmentText);
  if (!target) return null;

  const { text, map } = buildVisibleCharMap(root, options.preferRubyText === true);
  if (!text || !map.length) return null;

  const match = findNormalizedMatchRange(text, target);
  if (!match || match.end <= match.start) return null;

  const startEntry = map[match.start];
  const endEntry = map[match.end - 1];
  if (!startEntry || !endEntry) return null;

  // 汇总同一段匹配覆盖到的所有 TextNode 切片
  const nodeRanges = new Map<Text, { start: number; end: number }>();
  for (let i = match.start; i < match.end; i++) {
    const entry = map[i];
    if (!entry) continue;
    const prev = nodeRanges.get(entry.node);
    if (!prev) {
      nodeRanges.set(entry.node, { start: entry.offset, end: entry.offset + 1 });
    } else {
      if (entry.offset < prev.start) prev.start = entry.offset;
      if (entry.offset + 1 > prev.end) prev.end = entry.offset + 1;
    }
  }

  const orderedSlices = Array.from(nodeRanges.entries()).reverse();
  const createdWraps: HTMLElement[] = [];

  for (const [textNode, slice] of orderedSlices) {
    const maxLen = textNode.data.length;
    const start = Math.max(0, Math.min(maxLen, slice.start));
    const end = Math.max(start, Math.min(maxLen, slice.end));
    if (end <= start) continue;

    let targetNode: Text = textNode;
    if (end < targetNode.data.length) targetNode.splitText(end);
    if (start > 0) targetNode = targetNode.splitText(start);

    const wrap = doc.createElement('span');
    wrap.setAttribute(TTS_WRAP_ATTR, '1');
    wrap.setAttribute(TTS_ACTIVE_ATTR, '1');
    targetNode.parentNode?.insertBefore(wrap, targetNode);
    wrap.appendChild(targetNode);
    createdWraps.push(wrap);
  }

  if (createdWraps.length > 0) {
    // 反转遍历顺序，最后一个创建的包裹才是文档流中的首个片段
    return createdWraps[createdWraps.length - 1];
  }

  const range = doc.createRange();
  range.setStart(startEntry.node, startEntry.offset);
  range.setEnd(endEntry.node, Math.min(endEntry.node.data.length, endEntry.offset + 1));
  return range;
}

function rectsIntersect(a: DOMRect | DOMRectReadOnly, b: DOMRect): boolean {
  return a.width > 0
    && a.height > 0
    && a.right > b.left + 1
    && a.left < b.right - 1
    && a.bottom > b.top + 1
    && a.top < b.bottom - 1;
}

/** 提取当前视口内可见的第一段可读文本前缀，供「从当前屏幕起读」使用 */
export function findFirstVisibleSegmentOffset(
  root: Element | ShadowRoot,
  viewportRect: DOMRect,
  verticalText = false
): string {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof NodeFilter === 'undefined') return '';
  if (viewportRect.width <= 0 || viewportRect.height <= 0) return '';

  const range = doc.createRange();
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const candidates: Array<{ text: string; primary: number; secondary: number }> = [];

  try {
    let node = walker.nextNode() as Text | null;
    while (node) {
      if (!shouldSkipTextNode(node, false)) {
        const cleaned = normalizeReadableText(node.data || '');
        if (cleaned) {
          range.selectNodeContents(node);
          const rects = Array.from(range.getClientRects()).filter(r => rectsIntersect(r, viewportRect));
          if (rects.length > 0) {
            const first = rects[0];
            candidates.push({
              text: cleaned,
              // vertical-rl 从右到左、从上到下阅读；横排从上到下、从左到右阅读
              primary: verticalText ? -first.right : first.top,
              secondary: verticalText ? first.top : first.left
            });
          }
        }
      }
      node = walker.nextNode() as Text | null;
    }
  } finally {
    range.detach?.();
  }

  if (!candidates.length) return '';
  candidates.sort((a, b) => (a.primary - b.primary) || (a.secondary - b.secondary));
  const combined = normalizeReadableText(candidates.slice(0, 3).map(c => c.text).join(' '));
  return combined.slice(0, 36);
}

/** 根据节点所在块的可读文本前缀（兼容旧调用） */
export function resolveSegmentTextFromNode(
  node: Node | null,
  root: Element | ShadowRoot,
  options: TtsHighlightOptions = {}
): string {
  if (!node) return '';
  const el = node.nodeType === 1 ? (node as Element) : node.parentElement;
  if (!el) return '';
  const block = el.closest(BLOCK_SELECTOR) ?? el;
  const host = (root instanceof Element && root.contains(block)) ? block : (root.contains?.(block) ? block : el);
  const { text } = buildVisibleCharMap(host, options.preferRubyText === true);
  return normalizeReadableText(text).slice(0, 48);
}

const SENTENCE_END_CHARS = new Set(['。', '！', '？', '!', '?', '；', ';']);
const CLOSING_PUNCT_CHARS = new Set(['」', '』', '”', '’', '"', "'", ')', '）', '】', '》', '〉', ']']);

function isSentenceEndAt(text: string, index: number): boolean {
  const ch = text[index];
  if (SENTENCE_END_CHARS.has(ch)) return true;
  if (ch !== '.') return false;
  if (text[index - 1] === '.' || text[index + 1] === '.') return false;
  const prev = text[index - 1] ?? '';
  const next = text[index + 1] ?? '';
  if (/\d/.test(prev) && /\d/.test(next)) return false;
  return !next || /\s/.test(next) || CLOSING_PUNCT_CHARS.has(next);
}

function findSentenceBoundsAtCharIndex(cleaned: string, rawCharIdx: number): { start: number; end: number } {
  let charIdx = Math.max(0, Math.min(cleaned.length - 1, rawCharIdx));
  while (charIdx > 0 && (CLOSING_PUNCT_CHARS.has(cleaned[charIdx]) || SENTENCE_END_CHARS.has(cleaned[charIdx]))) {
    charIdx--;
  }

  let start = 0;
  for (let i = charIdx - 1; i >= 0; i--) {
    if (!isSentenceEndAt(cleaned, i)) continue;
    let candidate = i + 1;
    while (candidate < cleaned.length && (CLOSING_PUNCT_CHARS.has(cleaned[candidate]) || cleaned[candidate] === ' ')) {
      candidate++;
    }
    if (candidate <= charIdx) {
      start = candidate;
      break;
    }
  }

  let end = cleaned.length;
  for (let j = Math.max(start, charIdx); j < cleaned.length; j++) {
    if (!isSentenceEndAt(cleaned, j)) continue;
    let candidate = j + 1;
    while (candidate < cleaned.length && CLOSING_PUNCT_CHARS.has(cleaned[candidate])) {
      candidate++;
    }
    end = candidate;
    break;
  }

  return { start, end };
}

/** 从块级归一化文本的指定字符位置提取所在句的前缀（最多 48 字） */
export function extractSentencePrefixAtCharIndex(text: string, rawCharIdx: number): string {
  const cleaned = normalizeReadableText(text);
  if (!cleaned) return '';
  const { start, end } = findSentenceBoundsAtCharIndex(cleaned, rawCharIdx);
  const slice = cleaned.slice(start, Math.min(end, start + 48)).trim();
  return slice || cleaned.slice(0, 48).trim();
}

export interface TtsPointResolveOptions extends TtsHighlightOptions {
  clipRect?: DOMRect | DOMRectReadOnly | null;
  verticalText?: boolean;
}

export interface TtsHoverRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TtsSegmentPointResult {
  textPrefix: string;
  rects: TtsHoverRect[];
  isSpeakingActive: boolean;
}

function rectPointDistance(
  rect: DOMRect | DOMRectReadOnly,
  x: number,
  y: number,
  verticalText: boolean
): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  if (dx === 0 && dy === 0) return 0;
  if (verticalText) {
    if (dx > 24 || dy > 200) return Infinity;
    return dx * 4 + dy;
  }
  if (dy > 24 || dx > 200) return Infinity;
  return dy * 4 + dx;
}

function findClosestCharOffsetInTextNode(
  doc: Document,
  node: Text,
  x: number,
  y: number,
  clip: DOMRect | DOMRectReadOnly | null,
  verticalText: boolean
): number {
  const len = node.data.length;
  if (len <= 1) return 0;
  const range = doc.createRange();
  const CHUNK = 16;
  let bestChunkStart = 0;
  let bestChunkScore = Infinity;

  try {
    for (let start = 0; start < len; start += CHUNK) {
      const end = Math.min(len, start + CHUNK);
      range.setStart(node, start);
      range.setEnd(node, end);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (clip && !rectsIntersect(rect, clip as DOMRect)) continue;
        const score = rectPointDistance(rect, x, y, verticalText);
        if (score < bestChunkScore) {
          bestChunkScore = score;
          bestChunkStart = start;
          if (score === 0) break;
        }
      }
      if (bestChunkScore === 0) break;
    }

    const scanStart = Math.max(0, bestChunkStart - 1);
    const scanEnd = Math.min(len, bestChunkStart + CHUNK + 1);
    let bestOffset = bestChunkStart;
    let bestScore = Infinity;
    for (let i = scanStart; i < scanEnd; i++) {
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      for (const rect of Array.from(range.getClientRects())) {
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (clip && !rectsIntersect(rect, clip as DOMRect)) continue;
        const score = rectPointDistance(rect, x, y, verticalText);
        if (score < bestScore) {
          bestScore = score;
          bestOffset = i;
          if (score === 0) return bestOffset;
        }
      }
    }
    return bestOffset;
  } finally {
    range.detach?.();
  }
}

interface ResolvedPointInHost {
  doc: Document;
  clip: DOMRect | DOMRectReadOnly | null;
  verticalText: boolean;
  text: string;
  map: TextMapEntry[];
  mappedIndex: number;
  bestNode: Text;
}

/** O(1) 判定指针是否仍落在已有悬浮预览矩形集合内（带极小容差） */
export function isPointInHoverRects(
  x: number,
  y: number,
  rects: readonly TtsHoverRect[],
  pad = 1
): boolean {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (
      x >= r.left - pad
      && x <= r.left + r.width + pad
      && y >= r.top - pad
      && y <= r.top + r.height + pad
    ) {
      return true;
    }
  }
  return false;
}

function findDirectHitBlock(
  root: Element | ShadowRoot,
  doc: Document,
  x: number,
  y: number
): Element | null {
  const hitList = typeof (root as ShadowRoot).elementsFromPoint === 'function'
    ? (root as ShadowRoot).elementsFromPoint(x, y)
    : typeof doc.elementsFromPoint === 'function'
      ? doc.elementsFromPoint(x, y)
      : [];
  for (let i = 0; i < hitList.length; i++) {
    const el = hitList[i];
    if (!el || el === root) continue;
    if (!root.contains?.(el)) continue;
    if (el.closest(SKIP_ANCESTOR_SELECTOR)) continue;
    const block = el.closest(BLOCK_SELECTOR);
    if (block && block !== root && root.contains?.(block)) {
      return block;
    }
    return el;
  }
  return null;
}

function findBestTextNodeInScope(
  doc: Document,
  scope: Node,
  x: number,
  y: number,
  clip: DOMRect | DOMRectReadOnly | null,
  preferRubyText: boolean,
  verticalText: boolean,
  pruneBlocks: boolean
): { bestNode: Text | null; bestScore: number } {
  const range = doc.createRange();
  const walker = doc.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const blockRejectCache = pruneBlocks ? new Map<Element, boolean>() : null;
  let bestNode: Text | null = null;
  let bestScore = Infinity;

  try {
    let node = walker.nextNode() as Text | null;
    while (node) {
      if (!shouldSkipTextNode(node, preferRubyText) && normalizeReadableText(node.data || '')) {
        if (blockRejectCache) {
          const block = node.parentElement?.closest(BLOCK_SELECTOR);
          if (block) {
            let rejected = blockRejectCache.get(block);
            if (rejected === undefined) {
              const br = block.getBoundingClientRect();
              const pad = 28;
              rejected = br.width <= 0 || br.height <= 0
                || x < br.left - pad || x > br.right + pad
                || y < br.top - pad || y > br.bottom + pad
                || (clip !== null && !rectsIntersect(br, clip as DOMRect));
              blockRejectCache.set(block, rejected);
            }
            if (rejected) {
              node = walker.nextNode() as Text | null;
              continue;
            }
          }
        }
        range.selectNodeContents(node);
        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width <= 0 || rect.height <= 0) continue;
          if (clip && !rectsIntersect(rect, clip as DOMRect)) continue;
          const score = rectPointDistance(rect, x, y, verticalText);
          if (score < bestScore) {
            bestScore = score;
            bestNode = node;
            if (score === 0) break;
          }
        }
        if (bestScore === 0) break;
      }
      node = walker.nextNode() as Text | null;
    }
  } finally {
    range.detach?.();
  }

  return { bestNode, bestScore };
}

function resolvePointInHost(
  root: Element | ShadowRoot,
  x: number,
  y: number,
  options: TtsPointResolveOptions = {}
): ResolvedPointInHost | null {
  const doc = root.ownerDocument || (typeof document !== 'undefined' ? document : null);
  if (!doc || typeof NodeFilter === 'undefined') return null;
  const preferRubyText = options.preferRubyText === true;
  const verticalText = options.verticalText === true;

  let clip: DOMRect | DOMRectReadOnly | null = options.clipRect ?? null;
  if (!clip) {
    const clipEl = root instanceof Element
      ? root
      : (root.querySelector<HTMLElement>('.epub-viewport') || (root as ShadowRoot).host);
    const rect = clipEl?.getBoundingClientRect?.();
    if (rect && rect.width > 0 && rect.height > 0) clip = rect;
  }
  if (clip) {
    const pad = 24;
    if (x < clip.left - pad || x > clip.right + pad || y < clip.top - pad || y > clip.bottom + pad) {
      return null;
    }
  }

  let bestNode: Text | null = null;
  let bestScore = Infinity;

  // 快路径：先用 elementsFromPoint 命中指针下方的单个段落，避免遍历整章 DOM
  const hitBlock = findDirectHitBlock(root, doc, x, y);
  if (hitBlock) {
    const fast = findBestTextNodeInScope(doc, hitBlock, x, y, clip, preferRubyText, verticalText, false);
    bestNode = fast.bestNode;
    bestScore = fast.bestScore;
  }

  // 兜底：若指针落在行间距等空白缝隙导致快路径未命中，再带段落包围盒剪枝扫描视口附近节点
  if (!bestNode || !Number.isFinite(bestScore)) {
    const fallback = findBestTextNodeInScope(doc, root, x, y, clip, preferRubyText, verticalText, true);
    bestNode = fallback.bestNode;
    bestScore = fallback.bestScore;
  }

  if (!bestNode || !Number.isFinite(bestScore)) return null;

  const charOffset = findClosestCharOffsetInTextNode(doc, bestNode, x, y, clip, verticalText);
  const parentEl = bestNode.parentElement;
  if (!parentEl) return null;
  const block = parentEl.closest(BLOCK_SELECTOR) ?? parentEl;
  const host = root.contains?.(block) ? block : parentEl;
  const { text, map } = buildVisibleCharMap(host, preferRubyText);
  if (!text) return null;

  let mappedIndex = -1;
  let lastNodeIndex = -1;
  for (let i = 0; i < map.length; i++) {
    const entry = map[i];
    if (entry.node !== bestNode) continue;
    lastNodeIndex = i;
    if (entry.offset >= charOffset) {
      mappedIndex = i;
      break;
    }
  }
  if (mappedIndex < 0) mappedIndex = lastNodeIndex >= 0 ? lastNodeIndex : 0;

  return { doc, clip, verticalText, text, map, mappedIndex, bestNode };
}

/** 合并同一行（横排）或同一列（竖排）的相邻矩形，避免行内标签/注音造成碎片色块 */
export function mergeLineRects(rects: TtsHoverRect[], verticalText = false): TtsHoverRect[] {
  const valid = rects.filter(r => r.width >= 1 && r.height >= 1);
  if (valid.length <= 1) return valid;

  const sorted = valid.slice().sort((a, b) => {
    if (verticalText) {
      const colDiff = Math.abs(a.left - b.left);
      if (colDiff > Math.max(4, Math.min(a.width, b.width) * 0.55)) return b.left - a.left;
      return a.top - b.top;
    }
    const rowDiff = Math.abs(a.top - b.top);
    if (rowDiff > Math.max(4, Math.min(a.height, b.height) * 0.55)) return a.top - b.top;
    return a.left - b.left;
  });

  const merged: TtsHoverRect[] = [];
  for (const r of sorted) {
    const last = merged[merged.length - 1];
    if (!last) {
      merged.push({ ...r });
      continue;
    }
    if (verticalText) {
      const sameCol = Math.abs((last.left + last.width / 2) - (r.left + r.width / 2)) <= Math.max(6, Math.min(last.width, r.width) * 0.6);
      const closeY = r.top <= last.top + last.height + 8 && r.top + r.height >= last.top - 4;
      if (sameCol && closeY) {
        const left = Math.min(last.left, r.left);
        const top = Math.min(last.top, r.top);
        const right = Math.max(last.left + last.width, r.left + r.width);
        const bottom = Math.max(last.top + last.height, r.top + r.height);
        last.left = left;
        last.top = top;
        last.width = right - left;
        last.height = bottom - top;
        continue;
      }
    } else {
      const sameRow = Math.abs((last.top + last.height / 2) - (r.top + r.height / 2)) <= Math.max(6, Math.min(last.height, r.height) * 0.6);
      const closeX = r.left <= last.left + last.width + 8 && r.left + r.width >= last.left - 4;
      if (sameRow && closeX) {
        const left = Math.min(last.left, r.left);
        const top = Math.min(last.top, r.top);
        const right = Math.max(last.left + last.width, r.left + r.width);
        const bottom = Math.max(last.top + last.height, r.top + r.height);
        last.left = left;
        last.top = top;
        last.width = right - left;
        last.height = bottom - top;
        continue;
      }
    }
    merged.push({ ...r });
  }
  return merged;
}

/**
 * 基于几何矩形在容器（含 Shadow DOM / 多栏 EPUB）内精准定位 (x, y) 处的句子前缀。
 * 不依赖 document.caretRangeFromPoint（WebKit 中无法穿透 Shadow DOM）。
 */
export function resolveSegmentTextAtPoint(
  root: Element | ShadowRoot,
  x: number,
  y: number,
  options: TtsPointResolveOptions = {}
): string {
  const resolved = resolvePointInHost(root, x, y, options);
  if (!resolved) return '';
  return extractSentencePrefixAtCharIndex(resolved.text, resolved.mappedIndex);
}

// 全角左对齐尾标点（横排字形在左半格、右半格留白；竖排字形在上半格、下半格留白）
const TRAILING_FULLWIDTH_PUNCT = new Set([
  '。', '，', '、', '」', '』', '】', '》', '〉', '）', '”', '’'
]);
// 全角右对齐首标点（横排字形在右半格、左半格留白；竖排字形在下半格、上半格留白）
const LEADING_FULLWIDTH_PUNCT = new Set([
  '「', '『', '【', '《', '〈', '（', '“', '‘'
]);

export interface PunctuationEdgeSample {
  char: string;
  rect: TtsHoverRect;
}

/**
 * 裁切全角中文/日文标点在 1em 字框内的空余半格留白，
 * 避免指示条在「。」「」等标点后继续溢出到下一个字（或首标点前溢出到前一个字）。
 */
export function trimFullwidthPunctuationEdges(
  rects: TtsHoverRect[],
  edges: { first?: PunctuationEdgeSample | null; last?: PunctuationEdgeSample | null },
  verticalText = false
): TtsHoverRect[] {
  if (!rects.length) return rects;
  const result = rects.map(r => ({ ...r }));

  const firstEdge = edges.first;
  if (firstEdge && LEADING_FULLWIDTH_PUNCT.has(firstEdge.char)) {
    const target = result[0];
    const cr = firstEdge.rect;
    if (verticalText) {
      const isFullwidth = cr.height >= cr.width * 0.65;
      const aligned = Math.abs(cr.top - target.top) <= 3
        && Math.abs((cr.left + cr.width / 2) - (target.left + target.width / 2)) <= Math.max(6, target.width * 0.6);
      if (isFullwidth && aligned) {
        const trim = Math.min(cr.height * 0.42, target.height - 4);
        if (trim > 1) {
          target.top += trim;
          target.height -= trim;
        }
      }
    } else {
      const isFullwidth = cr.width >= cr.height * 0.65;
      const aligned = Math.abs(cr.left - target.left) <= 3
        && Math.abs((cr.top + cr.height / 2) - (target.top + target.height / 2)) <= Math.max(6, target.height * 0.6);
      if (isFullwidth && aligned) {
        const trim = Math.min(cr.width * 0.42, target.width - 4);
        if (trim > 1) {
          target.left += trim;
          target.width -= trim;
        }
      }
    }
  }

  const lastEdge = edges.last;
  if (lastEdge && TRAILING_FULLWIDTH_PUNCT.has(lastEdge.char)) {
    const target = result[result.length - 1];
    const cr = lastEdge.rect;
    if (verticalText) {
      const isFullwidth = cr.height >= cr.width * 0.65;
      const aligned = Math.abs((cr.top + cr.height) - (target.top + target.height)) <= 3
        && Math.abs((cr.left + cr.width / 2) - (target.left + target.width / 2)) <= Math.max(6, target.width * 0.6);
      if (isFullwidth && aligned) {
        const trim = Math.min(cr.height * 0.44, target.height - 4);
        if (trim > 1) {
          target.height -= trim;
        }
      }
    } else {
      const isFullwidth = cr.width >= cr.height * 0.65;
      const aligned = Math.abs((cr.left + cr.width) - (target.left + target.width)) <= 3
        && Math.abs((cr.top + cr.height / 2) - (target.top + target.height / 2)) <= Math.max(6, target.height * 0.6);
      if (isFullwidth && aligned) {
        const trim = Math.min(cr.width * 0.44, target.width - 4);
        if (trim > 1) {
          target.width -= trim;
        }
      }
    }
  }

  return result;
}

function measureCharEdgeSample(
  doc: Document | null,
  node: Text | null,
  offset: number,
  char: string,
  clip: DOMRect | DOMRectReadOnly | null
): PunctuationEdgeSample | null {
  if (!doc || !node || typeof doc.createRange !== 'function') return null;
  if (offset < 0 || offset >= node.data.length) return null;
  const range = doc.createRange();
  try {
    range.setStart(node, offset);
    range.setEnd(node, offset + 1);
    for (const r of Array.from(range.getClientRects())) {
      if (r.width < 1 || r.height < 1) continue;
      if (clip && !rectsIntersect(r, clip as DOMRect)) continue;
      return { char, rect: { left: r.left, top: r.top, width: r.width, height: r.height } };
    }
  } finally {
    range.detach?.();
  }
  return null;
}

function findEdgeTextCharInElement(
  el: Element,
  fromEnd: boolean
): { node: Text; offset: number; char: string } | null {
  const doc = el.ownerDocument;
  if (!doc || typeof NodeFilter === 'undefined') return null;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let cur = walker.nextNode() as Text | null;
  while (cur) {
    nodes.push(cur);
    cur = walker.nextNode() as Text | null;
  }
  if (fromEnd) {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const data = nodes[i].data || '';
      for (let j = data.length - 1; j >= 0; j--) {
        const ch = data[j];
        if (!isZeroWidth(ch) && !isCollapseSpace(ch)) {
          return { node: nodes[i], offset: j, char: ch };
        }
      }
    }
  } else {
    for (let i = 0; i < nodes.length; i++) {
      const data = nodes[i].data || '';
      for (let j = 0; j < data.length; j++) {
        const ch = data[j];
        if (!isZeroWidth(ch) && !isCollapseSpace(ch)) {
          return { node: nodes[i], offset: j, char: ch };
        }
      }
    }
  }
  return null;
}

/**
 * 无 DOM 改动地解析 (x, y) 处整句的文本前缀、屏幕矩形列表及是否命中当前正在朗读句，
 * 专供鼠标悬浮预览叠加层使用。
 */
export function resolveSegmentRectsAtPoint(
  root: Element | ShadowRoot,
  x: number,
  y: number,
  options: TtsPointResolveOptions = {}
): TtsSegmentPointResult | null {
  const resolved = resolvePointInHost(root, x, y, options);
  if (!resolved) return null;

  const { doc, clip, verticalText, text, map, mappedIndex, bestNode } = resolved;
  const { start, end } = findSentenceBoundsAtCharIndex(text, mappedIndex);
  const textPrefix = text.slice(start, Math.min(end, start + 48)).trim() || text.slice(0, 48).trim();
  if (!textPrefix) return null;

  if (bestNode.parentElement?.closest(`[${TTS_ACTIVE_ATTR}]`)) {
    return { textPrefix, rects: [], isSpeakingActive: true };
  }

  const nodeRanges = new Map<Text, { start: number; end: number }>();
  let activeCharCount = 0;
  let totalCharCount = 0;
  let firstNonSpaceIdx = -1;
  let lastNonSpaceIdx = -1;
  for (let i = start; i < end; i++) {
    const entry = map[i];
    if (!entry) continue;
    if (text[i] !== ' ') {
      if (firstNonSpaceIdx < 0) firstNonSpaceIdx = i;
      lastNonSpaceIdx = i;
    }
    totalCharCount++;
    if (entry.node.parentElement?.closest(`[${TTS_ACTIVE_ATTR}]`)) {
      activeCharCount++;
    }
    const prev = nodeRanges.get(entry.node);
    if (!prev) {
      nodeRanges.set(entry.node, { start: entry.offset, end: entry.offset + 1 });
    } else {
      if (entry.offset < prev.start) prev.start = entry.offset;
      if (entry.offset + 1 > prev.end) prev.end = entry.offset + 1;
    }
  }

  if (totalCharCount > 0 && activeCharCount * 2 >= totalCharCount) {
    return { textPrefix, rects: [], isSpeakingActive: true };
  }

  const rawRects: TtsHoverRect[] = [];
  const range = doc.createRange();
  try {
    for (const [textNode, slice] of nodeRanges.entries()) {
      const maxLen = textNode.data.length;
      const s = Math.max(0, Math.min(maxLen, slice.start));
      const e = Math.max(s, Math.min(maxLen, slice.end));
      if (e <= s) continue;
      range.setStart(textNode, s);
      range.setEnd(textNode, e);
      for (const r of Array.from(range.getClientRects())) {
        if (r.width < 1 || r.height < 1) continue;
        if (clip) {
          if (!rectsIntersect(r, clip as DOMRect)) continue;
          const left = Math.max(r.left, clip.left);
          const top = Math.max(r.top, clip.top);
          const right = Math.min(r.right, clip.right);
          const bottom = Math.min(r.bottom, clip.bottom);
          if (right - left >= 1 && bottom - top >= 1) {
            rawRects.push({ left, top, width: right - left, height: bottom - top });
          }
        } else {
          rawRects.push({ left: r.left, top: r.top, width: r.width, height: r.height });
        }
      }
    }
  } finally {
    range.detach?.();
  }

  const merged = mergeLineRects(rawRects, verticalText);
  if (!merged.length) return null;

  const firstEntry = firstNonSpaceIdx >= 0 ? map[firstNonSpaceIdx] : null;
  const lastEntry = lastNonSpaceIdx >= 0 ? map[lastNonSpaceIdx] : null;
  const firstSample = firstEntry && LEADING_FULLWIDTH_PUNCT.has(text[firstNonSpaceIdx])
    ? measureCharEdgeSample(doc, firstEntry.node, firstEntry.offset, text[firstNonSpaceIdx], clip)
    : null;
  const lastSample = lastEntry && TRAILING_FULLWIDTH_PUNCT.has(text[lastNonSpaceIdx])
    ? measureCharEdgeSample(doc, lastEntry.node, lastEntry.offset, text[lastNonSpaceIdx], clip)
    : null;

  const rects = trimFullwidthPunctuationEdges(merged, { first: firstSample, last: lastSample }, verticalText);
  return { textPrefix, rects, isSpeakingActive: false };
}

/** 收集容器内全部当前朗读高亮锚点（[data-homura-tts-active]）的可见屏幕矩形并按行/列合并 */
export function collectActiveTtsHighlightRects(
  root: Element | ShadowRoot,
  options: { clipRect?: DOMRect | DOMRectReadOnly | null; verticalText?: boolean } = {}
): TtsHoverRect[] {
  const clip = options.clipRect ?? null;
  const verticalText = options.verticalText === true;
  const activeEls = Array.from(root.querySelectorAll(`[${TTS_ACTIVE_ATTR}]`));
  if (!activeEls.length) return [];

  const rawRects: TtsHoverRect[] = [];
  for (const el of activeEls) {
    for (const r of Array.from(el.getClientRects())) {
      if (r.width < 1 || r.height < 1) continue;
      if (clip) {
        if (!rectsIntersect(r, clip as DOMRect)) continue;
        const left = Math.max(r.left, clip.left);
        const top = Math.max(r.top, clip.top);
        const right = Math.min(r.right, clip.right);
        const bottom = Math.min(r.bottom, clip.bottom);
        if (right - left >= 1 && bottom - top >= 1) {
          rawRects.push({ left, top, width: right - left, height: bottom - top });
        }
      } else {
        rawRects.push({ left: r.left, top: r.top, width: r.width, height: r.height });
      }
    }
  }
  const merged = mergeLineRects(rawRects, verticalText);
  if (!merged.length) return merged;

  const firstEdge = findEdgeTextCharInElement(activeEls[0], false);
  const lastEdge = findEdgeTextCharInElement(activeEls[activeEls.length - 1], true);
  const doc = activeEls[0].ownerDocument ?? null;
  const firstSample = firstEdge && LEADING_FULLWIDTH_PUNCT.has(firstEdge.char)
    ? measureCharEdgeSample(doc, firstEdge.node, firstEdge.offset, firstEdge.char, clip)
    : null;
  const lastSample = lastEdge && TRAILING_FULLWIDTH_PUNCT.has(lastEdge.char)
    ? measureCharEdgeSample(doc, lastEdge.node, lastEdge.offset, lastEdge.char, clip)
    : null;

  return trimFullwidthPunctuationEdges(merged, { first: firstSample, last: lastSample }, verticalText);
}

/**
 * 消除多行高亮色块之间的纵向（横排）或横向（竖排）重叠，
 * 按中线对称微调相邻两行边界并保留至少 minGap 像素的干净细缝；
 * 仅对在正交轴上有投影重叠的同栏相邻行生效，跨栏/跨页互不干扰。
 */
export function separateAdjacentLineRects(
  rects: readonly TtsHoverRect[],
  verticalText = false,
  minGap = 2
): TtsHoverRect[] {
  const result = rects.map(r => ({ ...r }));
  if (result.length <= 1) return result;
  const MIN_THICKNESS = 6;
  const gap = Math.max(0, minGap);

  if (verticalText) {
    // vertical-rl：从右到左排序，每列向左邻接下一列
    const order = result.map((_, idx) => idx).sort((a, b) => result[b].left - result[a].left);
    for (let oi = 1; oi < order.length; oi++) {
      const curr = result[order[oi]];
      for (let oj = oi - 1; oj >= 0; oj--) {
        const prev = result[order[oj]];
        const overlapY = Math.min(prev.top + prev.height, curr.top + curr.height) - Math.max(prev.top, curr.top);
        if (overlapY <= 0) continue;
        const currRight = curr.left + curr.width;
        if (currRight + gap > prev.left) {
          const mid = (currRight + prev.left) / 2;
          const nextCurrRight = Math.max(curr.left + MIN_THICKNESS, mid - gap / 2);
          const nextPrevLeft = Math.min(prev.left + prev.width - MIN_THICKNESS, mid + gap / 2);
          if (nextCurrRight < currRight) {
            curr.width = nextCurrRight - curr.left;
          }
          if (nextPrevLeft > prev.left) {
            prev.width = (prev.left + prev.width) - nextPrevLeft;
            prev.left = nextPrevLeft;
          }
        }
        break;
      }
    }
    return result;
  }

  // 横排：从上到下排序，每行向下邻接下一行
  const order = result.map((_, idx) => idx).sort((a, b) => result[a].top - result[b].top);
  for (let oi = 1; oi < order.length; oi++) {
    const curr = result[order[oi]];
    for (let oj = oi - 1; oj >= 0; oj--) {
      const prev = result[order[oj]];
      const overlapX = Math.min(prev.left + prev.width, curr.left + curr.width) - Math.max(prev.left, curr.left);
      if (overlapX <= 0) continue;
      const prevBottom = prev.top + prev.height;
      if (prevBottom + gap > curr.top) {
        const mid = (prevBottom + curr.top) / 2;
        const nextPrevBottom = Math.max(prev.top + MIN_THICKNESS, mid - gap / 2);
        const nextCurrTop = Math.min(curr.top + curr.height - MIN_THICKNESS, mid + gap / 2);
        if (nextPrevBottom < prevBottom) {
          prev.height = nextPrevBottom - prev.top;
        }
        if (nextCurrTop > curr.top) {
          curr.height = (curr.top + curr.height) - nextCurrTop;
          curr.top = nextCurrTop;
        }
      }
      break;
    }
  }
  return result;
}

/** 根据 epubColumns 的几何模型（支持横排与 vertical-rl）计算元素所在列索引 */
export function resolveEpubColumnIndexForElement(
  el: Element,
  columnsEl: HTMLElement,
  stride: number,
  verticalText: boolean
): number {
  const safeStride = Math.max(1, Number(stride) || 1);
  const colsRect = columnsEl.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const offset = verticalText
    ? elRect.top - colsRect.top
    : elRect.left - colsRect.left;
  return Math.max(0, Math.floor((offset + 2) / safeStride));
}
