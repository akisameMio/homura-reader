/* ============================================================================
   HOMURA · EPUB 脚注识别、正文提取与浮卡定位
   ----------------------------------------------------------------------------
   兼容 EPUB 3 标准 noteref/footnote 以及常见中文电子书的 [12]/①/sup/多看
   脚注写法。所有提取内容经 DOMParser 离屏解析与 sanitizeHtml 二次净化，
   遇到标题、空锚点或整章超大容器时返回 null，由上层静默降级为直接跳页。
   ========================================================================== */

import type { ChapterItem } from '../types.ts';
import { sanitizeEpubHtml } from './sanitize.ts';

export interface FootnoteAnchorRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ReaderFootnotePreview {
  label: string;
  chapterTitle: string;
  html: string;
  targetHref: string;
  sourceChapterIndex: number;
  targetChapterIndex: number;
  targetFragment: string;
  anchorRect: FootnoteAnchorRect;
}

const MAX_FOOTNOTE_TEXT_LENGTH = 6000;
const MAX_INLINE_MARKER_LENGTH = 12;
const MAX_NOTE_ANCHOR_LENGTH = 16;
const BLOCK_OR_MEDIA_SELECTOR = 'div, p, table, ul, ol, li, blockquote, pre, h1, h2, h3, h4, h5, h6, br, img, svg';
const SKIP_ANCESTOR_SELECTOR = 'svg, math, pre, code, nav';
// 使用 /u 匹配完整 Unicode 码点，避免切碎 CJK 扩展区代理对
const BINDABLE_TRAILING_CHAR_RE = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}”’》」』】）)\]。，；：！？、…·—])$/u;
const BINDABLE_TRAILING_WORD_RE = /(^|[^\p{L}\p{N}_-])([A-Za-z0-9_-]{1,12})$/u;
const FOOTNOTE_CLASS_RE = /footnote|noteref|endnote|duokan-footnote|note-ref|fnref/i;
const FOOTNOTE_ID_RE = /^(?:fn|note|footnote|endnote|ref|ftn|comment|zhu|zhushi|duokan|calibre_fn)[-_:.]?\d|footnote|noteref|endnote/i;
const FOOTNOTE_MARKER_RE = /^(?:\[?\s*(?:\d{1,4}|[a-zA-Z]|[ivxlcdmIVXLCDM]{1,4}|注\s*\d{0,4}|[①-⑳㉑-㉟㊱-㊿*†‡※])\s*\]?|\(\s*\d{1,4}\s*\)|（\s*\d{1,4}\s*）|［\s*\d{1,4}\s*］|〔\s*\d{1,4}\s*〕|【\s*(?:注\s*)?\d{1,4}\s*】)$/;
const BACKLINK_TEXT_RE = /^[↩↪↵↑⌃^]+$|^(?:返回|回正文|回到正文|back)$/i;
const BACKLINK_ONLY_SYMBOLS_RE = /^[↩↪↵↑⌃^]+$/;
const NOTE_CONTAINER_SELECTOR = '[role="doc-footnote"], [role="doc-endnote"], [data-epub-type*="footnote"], [data-epub-type*="endnote"], [data-epub-type*="rearnote"], aside[data-epub-type*="note"]';
const BLOCK_NOTE_TAGS = new Set(['aside', 'li', 'dd', 'p', 'blockquote']);
const COMPACT_CONTAINER_TAGS = new Set(['div', 'section']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

function normalizeText(value: string | null | undefined) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function stripOuterMarkerChars(text: string) {
  return text.replace(/^[\[\(\（［〔【\s]+|[\]\)\）］〕】\s]+$/g, '').trim();
}

function hasBacklinkSemantics(el: Element) {
  const role = (el.getAttribute('role') || '').toLowerCase();
  const epubType = (el.getAttribute('data-epub-type') || el.getAttribute('epub:type') || '').toLowerCase();
  return role.includes('backlink') || epubType.includes('backlink');
}

function hasNoterefSemantics(el: Element) {
  const role = (el.getAttribute('role') || '').toLowerCase();
  const epubType = (el.getAttribute('data-epub-type') || el.getAttribute('epub:type') || '').toLowerCase();
  return role.includes('doc-noteref') || role.includes('noteref') || epubType.includes('noteref');
}

function elementClassText(el: Element | null | undefined) {
  if (!el) return '';
  return typeof el.className === 'string' ? el.className : '';
}

export function isLikelyFootnoteLink(
  link: HTMLAnchorElement,
  target: { chapterIndex: number; fragment: string }
): boolean {
  if (!target.fragment) return false;
  if (link.closest('nav')) return false;
  if (hasBacklinkSemantics(link)) return false;
  const text = normalizeText(link.textContent);
  if (text && BACKLINK_ONLY_SYMBOLS_RE.test(text)) return false;
  if (link.closest(NOTE_CONTAINER_SELECTOR)) return false;

  if (hasNoterefSemantics(link)) return true;
  const supParent = link.closest('sup');
  if (FOOTNOTE_CLASS_RE.test(elementClassText(link)) || FOOTNOTE_CLASS_RE.test(elementClassText(supParent))) {
    return true;
  }
  if (supParent || link.querySelector('sup')) return true;
  if (text && text.length <= 10 && FOOTNOTE_MARKER_RE.test(text)) return true;
  if (text && text.length <= 16 && FOOTNOTE_ID_RE.test(target.fragment)) return true;
  return false;
}

function findAnchorElement(doc: Document, fragment: string): Element | null {
  for (const el of Array.from(doc.querySelectorAll('[id], a[name]'))) {
    if (el.id === fragment || el.getAttribute('name') === fragment) return el;
  }
  return null;
}

function isCompactContainer(el: Element) {
  const tag = el.tagName.toLowerCase();
  if (BLOCK_NOTE_TAGS.has(tag)) return true;
  if (!COMPACT_CONTAINER_TAGS.has(tag)) return false;
  if (el.querySelector('h1, h2')) return false;
  const textLen = normalizeText(el.textContent).length;
  return textLen > 0 && textLen <= MAX_FOOTNOTE_TEXT_LENGTH;
}

function findNextFootnoteSibling(el: Element): Element | null {
  let sibling = el.nextElementSibling;
  while (sibling) {
    const sibTag = sibling.tagName.toLowerCase();
    if (HEADING_TAGS.has(sibTag)) return null;
    if (isCompactContainer(sibling)) return sibling;
    sibling = sibling.nextElementSibling;
  }
  return null;
}

function findFootnoteContainer(anchor: Element): Element | null {
  const tag = anchor.tagName.toLowerCase();
  if (HEADING_TAGS.has(tag)) return null;
  if (isCompactContainer(anchor)) return anchor;

  let current: Element | null = anchor;
  while (current && !['body', 'html'].includes(current.tagName.toLowerCase())) {
    if (current !== anchor && isCompactContainer(current)) return current;
    if (!normalizeText(current.textContent) && !current.querySelector('img, svg')) {
      const next = findNextFootnoteSibling(current);
      if (next) return next;
    }
    current = current.parentElement;
  }
  return null;
}

function isBacklinkHref(href: string, sourceLinkId?: string) {
  if (!sourceLinkId) return false;
  const hashIndex = href.indexOf('#');
  if (hashIndex < 0) return false;
  try {
    return decodeURIComponent(href.slice(hashIndex + 1)) === sourceLinkId;
  } catch {
    return href.slice(hashIndex + 1) === sourceLinkId;
  }
}

function isRedundantLeadingBacklink(
  link: HTMLAnchorElement,
  container: Element,
  options: { sourceLinkId?: string; linkText?: string }
) {
  const href = link.getAttribute('href') || '';
  const text = normalizeText(link.textContent);
  if (hasBacklinkSemantics(link)) return true;
  if (text && BACKLINK_TEXT_RE.test(text)) return true;
  if (isBacklinkHref(href, options.sourceLinkId)) return true;

  // 若首部仅剩与正文引用标号完全相同的内链，移除它避免卡片开头重复 `[12] [12]`。
  const normalizedRef = stripOuterMarkerChars(normalizeText(options.linkText));
  if (normalizedRef && stripOuterMarkerChars(text) === normalizedRef && href.includes('#')) {
    const firstText = normalizeText(container.textContent).slice(0, text.length + 2);
    if (firstText.startsWith(text)) return true;
  }
  return false;
}

function trimLeadingFootnoteNoise(root: Element, removedBacklink: boolean): boolean {
  for (const node of Array.from(root.childNodes)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const raw = node.textContent || '';
      const trimmed = removedBacklink
        ? raw.replace(/^[\s\u00a0\u3000]+/, '').replace(/^(?:[:：.、·]+[\s\u00a0\u3000]*)+/, '')
        : raw.replace(/^[\s\u00a0\u3000]+/, '');
      if (!trimmed) {
        node.remove();
        continue;
      }
      if (trimmed !== raw) node.textContent = trimmed;
      return true;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      const tag = el.tagName.toLowerCase();
      if (tag === 'img' || tag === 'svg') return true;
      if (trimLeadingFootnoteNoise(el, removedBacklink)) return true;
    }
  }
  return false;
}

function cleanFootnoteClone(
  clone: Element,
  options: { sourceLinkId?: string; linkText?: string }
) {
  let removedBacklink = false;
  const links = Array.from(clone.querySelectorAll<HTMLAnchorElement>('a'));
  for (const link of links) {
    if (isRedundantLeadingBacklink(link, clone, options)) {
      removedBacklink = true;
      const parent = link.parentElement;
      link.remove();
      if (parent && parent !== clone && ['sup', 'span'].includes(parent.tagName.toLowerCase()) && !normalizeText(parent.textContent) && !parent.querySelector('img, svg')) {
        parent.remove();
      }
    }
  }

  for (const el of Array.from(clone.querySelectorAll('*'))) {
    el.removeAttribute('style');
    el.removeAttribute('class');
    el.removeAttribute('id');
  }
  clone.removeAttribute('style');
  clone.removeAttribute('class');
  clone.removeAttribute('id');

  // 清除首部回跳移除后残留的前导空白与孤立分隔符，避免首行视觉缩进
  trimLeadingFootnoteNoise(clone, removedBacklink);

  const rawHtml = (clone.tagName.toLowerCase() === 'p'
    ? clone.outerHTML
    : clone.innerHTML).trim();
  const sanitized = sanitizeEpubHtml(rawHtml);
  const verifyDoc = new DOMParser().parseFromString(`<div>${sanitized}</div>`, 'text/html');
  const root = verifyDoc.body.firstElementChild;
  if (!root) return null;
  const text = normalizeText(root.textContent);
  if (!text && !root.querySelector('img, svg')) return null;
  if (text.length > MAX_FOOTNOTE_TEXT_LENGTH) return null;
  return { html: sanitized, text };
}

export function extractFootnoteContent(
  target: { chapterIndex: number; fragment: string },
  chapters: ChapterItem[],
  options: { sourceLinkId?: string; linkText?: string } = {}
): { html: string; text: string; chapterTitle: string } | null {
  const chapter = chapters[target.chapterIndex];
  if (!chapter || !target.fragment) return null;
  const sourceHtml = chapter.shadowHtml || chapter.htmlContent || '';
  if (!sourceHtml) return null;

  const doc = new DOMParser().parseFromString(sourceHtml, 'text/html');
  const anchor = findAnchorElement(doc, target.fragment);
  if (!anchor) return null;
  const container = findFootnoteContainer(anchor);
  if (!container) return null;

  const cleaned = cleanFootnoteClone(container.cloneNode(true) as Element, options);
  if (!cleaned) return null;
  return {
    html: cleaned.html,
    text: cleaned.text,
    chapterTitle: normalizeText(chapter.title)
  };
}

export function formatFootnoteLabel(linkText: string): string {
  const unwrapped = stripOuterMarkerChars(normalizeText(linkText));
  const cleaned = unwrapped.replace(/^(?:注|註|note)\s*[:：.#]?\s*/i, '').trim();
  if (!cleaned || cleaned.length > 10) return '';
  return cleaned;
}

export function getLinkAnchorRect(link: HTMLAnchorElement, x?: number, y?: number): FootnoteAnchorRect {
  const rects = Array.from(link.getClientRects()).filter(r => r.width > 0 && r.height > 0);
  if (rects.length && typeof x === 'number' && typeof y === 'number') {
    const hit = rects.find(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    if (hit) {
      return { left: hit.left, top: hit.top, right: hit.right, bottom: hit.bottom, width: hit.width, height: hit.height };
    }
  }
  const rect = rects[0] ?? link.getBoundingClientRect();
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height };
}

export function computeFootnotePopoverPosition(
  anchor: FootnoteAnchorRect,
  card: { width: number; height: number },
  viewport: { width: number; height: number },
  margin = 16,
  gap = 10
): { left: number; top: number; placement: 'below' | 'above' } {
  const centerX = anchor.left + anchor.width / 2;
  const maxLeft = Math.max(margin, viewport.width - card.width - margin);
  const left = Math.round(Math.min(maxLeft, Math.max(margin, centerX - card.width / 2)));

  const spaceBelow = viewport.height - anchor.bottom - margin - gap;
  const spaceAbove = anchor.top - margin - gap;
  const placement: 'below' | 'above' = spaceBelow < card.height && spaceAbove > spaceBelow ? 'above' : 'below';

  const rawTop = placement === 'below'
    ? anchor.bottom + gap
    : anchor.top - card.height - gap;
  const maxTop = Math.max(margin, viewport.height - card.height - margin);
  const top = Math.round(Math.min(maxTop, Math.max(margin, rawTop)));
  return { left, top, placement };
}

function isProtectableFootnoteMarker(el: Element): boolean {
  if (el.closest(SKIP_ANCESTOR_SELECTOR)) return false;
  if (el.closest('[data-homura-noteref], [data-homura-note-anchor]')) return false;
  if (el.querySelector(BLOCK_OR_MEDIA_SELECTOR)) return false;
  const text = normalizeText(el.textContent);
  if (!text || text.length > MAX_INLINE_MARKER_LENGTH) return false;
  const tag = (el.localName || el.tagName).toLowerCase();
  if (tag === 'sup') return true;
  if (tag !== 'a') return false;
  if (hasNoterefSemantics(el)) return true;
  if (FOOTNOTE_CLASS_RE.test(elementClassText(el))) return true;
  if (el.querySelector('sup')) return true;
  const href = el.getAttribute('href') || '';
  return href.includes('#')
    && FOOTNOTE_MARKER_RE.test(text)
    && !hasBacklinkSemantics(el)
    && !BACKLINK_ONLY_SYMBOLS_RE.test(text);
}

function absorbPureSpanWrapper(el: Element): Element {
  let current = el;
  while (current.parentElement) {
    const parent = current.parentElement;
    const parentTag = (parent.localName || parent.tagName).toLowerCase();
    if (parentTag !== 'span') break;
    if (parent.hasAttribute('data-homura-note-anchor') || parent.hasAttribute('data-homura-noteref')) break;
    const hasOtherContent = Array.from(parent.childNodes).some(node => {
      if (node === current) return false;
      if (node.nodeType === 3) return !!(node.textContent || '').trim();
      return node.nodeType === 1;
    });
    if (hasOtherContent) break;
    const parentText = normalizeText(parent.textContent);
    if (!parentText || parentText.length > MAX_INLINE_MARKER_LENGTH) break;
    current = parent;
  }
  return current;
}

function bindMarkerToPreviousText(marker: Element): void {
  const prev = marker.previousSibling;
  const parent = marker.parentNode;
  if (!prev || !parent) return;
  const markerText = normalizeText(marker.textContent);
  if (prev.nodeType === 1 && (prev as Element).hasAttribute('data-homura-note-anchor')) {
    const anchorEl = prev as Element;
    if (normalizeText(anchorEl.textContent).length + markerText.length <= MAX_NOTE_ANCHOR_LENGTH) {
      anchorEl.appendChild(marker);
    }
    return;
  }
  if (prev.nodeType !== 3) return;
  const raw = prev.textContent || '';
  if (!raw) return;
  const charMatch = raw.match(BINDABLE_TRAILING_CHAR_RE);
  const wordMatch = charMatch ? null : raw.match(BINDABLE_TRAILING_WORD_RE);
  const suffix = charMatch ? charMatch[1] : (wordMatch ? wordMatch[2] : '');
  if (!suffix || suffix.length + markerText.length > MAX_NOTE_ANCHOR_LENGTH) return;
  const owner = marker.ownerDocument;
  const wrapper = owner.createElement('span');
  wrapper.setAttribute('data-homura-note-anchor', 'true');
  const head = raw.slice(0, raw.length - suffix.length);
  parent.insertBefore(wrapper, marker);
  wrapper.appendChild(owner.createTextNode(suffix));
  wrapper.appendChild(marker);
  if (head) prev.textContent = head;
  else prev.remove();
}

/**
 * 标记短上标与脚注角标并和紧邻前字绑定，防止内部断行及孤立落在行首。
 * 全程幂等且不插入不可见字符，避免污染剪贴板复制结果。
 */
export function protectInlineFootnoteMarkers(root: Element): void {
  if (!root) return;
  const candidates = Array.from(root.querySelectorAll('sup, a'));
  for (const el of candidates) {
    if (!root.contains(el)) continue;
    if (!isProtectableFootnoteMarker(el)) continue;
    const marker = absorbPureSpanWrapper(el);
    marker.setAttribute('data-homura-noteref', 'true');
    bindMarkerToPreviousText(marker);
  }
}

export function protectInlineFootnoteMarkersHtml(html: string): string {
  if (!html || !/<(?:sup|a)\b/i.test(html) || typeof document === 'undefined') return html;
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  protectInlineFootnoteMarkers(wrapper);
  return wrapper.innerHTML;
}
