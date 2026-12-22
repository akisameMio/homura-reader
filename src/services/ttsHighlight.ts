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

/** 右键/长按某段「从此处朗读」时提取该节点所在块的可读文本前缀 */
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
