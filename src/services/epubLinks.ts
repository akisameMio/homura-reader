/* ============================================================================
   HOMURA · EPUB 正文链接
   ----------------------------------------------------------------------------
   书内地址以章节的压缩包路径为基准解析；锚点只在目标章内匹配，避免不同章节
   的重复 ID 串页。手势层通过可见链接矩形命中，不改变翻页舞台的事件层级。
   ========================================================================== */

import type { ChapterItem, ReaderPage } from '../types.ts';
import { chapterHtmlContainsFragment } from './shadowSplit.ts';

function matchingChapterIndices(chapters: ChapterItem[], targetPath: string): number[] {
  const exact: number[] = [];
  for (let i = 0; i < chapters.length; i++) {
    if (chapters[i]?.sourcePath === targetPath) exact.push(i);
  }
  if (exact.length > 0) return exact;
  const normalizedTarget = targetPath.replace(/^\/+/, '').toLowerCase();
  const fuzzy: number[] = [];
  for (let i = 0; i < chapters.length; i++) {
    const sp = chapters[i]?.sourcePath;
    if (typeof sp === 'string' && sp.replace(/^\/+/, '').toLowerCase() === normalizedTarget) {
      fuzzy.push(i);
    }
  }
  return fuzzy;
}

export function resolveEpubLink(href: string, source: ChapterItem, chapters: ChapterItem[]) {
  const value = href.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!value || /^[a-z][a-z\d+.-]*:/i.test(value) || value.startsWith('//') || value.includes('\\')) return null;
  try {
    const base = new URL(source.sourcePath || 'chapter.xhtml', 'https://epub.invalid/');
    const url = new URL(value, base);
    if (url.origin !== base.origin) return null;
    const path = decodeURIComponent(url.pathname.slice(1));
    const fragment = decodeURIComponent(url.hash.slice(1));

    let candidates: number[];
    const sourceIndex = chapters.indexOf(source);
    if (value.startsWith('#') || value.startsWith('?')) {
      candidates = source.sourcePath
        ? matchingChapterIndices(chapters, source.sourcePath)
        : (sourceIndex >= 0 ? [sourceIndex] : []);
      if (candidates.length === 0 && sourceIndex >= 0) candidates = [sourceIndex];
    } else {
      candidates = matchingChapterIndices(chapters, path);
    }
    if (candidates.length === 0) return null;

    let chapterIndex = value.startsWith('#') || value.startsWith('?')
      ? (sourceIndex >= 0 ? sourceIndex : candidates[0])
      : candidates[0];
    if (fragment && candidates.length > 1) {
      for (const idx of candidates) {
        const ch = chapters[idx];
        if (chapterHtmlContainsFragment(ch?.shadowHtml || ch?.htmlContent, fragment)) {
          chapterIndex = idx;
          break;
        }
      }
    }
    return { chapterIndex, fragment };
  } catch {
    return null;
  }
}

export function findEpubLinkPage(pages: ReaderPage[], chapterIndex: number, fragment: string) {
  const first = pages.findIndex(page => page.chapterIndex === chapterIndex);
  if (!fragment) return first;
  for (let index = Math.max(0, first); index < pages.length; index++) {
    const page = pages[index];
    if (page.chapterIndex !== chapterIndex) continue;
    if (Array.isArray(page.anchorIds)) {
      if (page.anchorIds.includes(fragment)) return index;
      continue;
    }
    const wrapper = document.createElement('div');
    wrapper.innerHTML = page.shadowHtml || page.html || page.htmlContent || '';
    if (Array.from(wrapper.querySelectorAll('[id], a[name]')).some(
      element => element.id === fragment || element.getAttribute('name') === fragment
    )) return index;
  }
  return -1;
}

function pointInRect(rect: DOMRect, x: number, y: number) {
  return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
}

function rectsOverlap(a: DOMRect, b: DOMRect) {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function epubLinkAtPoint(root: HTMLElement | null | undefined, x: number, y: number) {
  if (!root) return null;
  for (const link of root.querySelectorAll<HTMLAnchorElement>('.epub-content a[href]')) {
    if (Array.from(link.getClientRects()).some(rect => pointInRect(rect, x, y))) return link;
  }
  for (const host of root.querySelectorAll<HTMLElement>('.epub-shadow-host, .epub-column-host')) {
    const shadow = host.shadowRoot;
    if (!shadow) continue;
    const clipEl = shadow.querySelector<HTMLElement>('.epub-viewport') || host;
    const clipRect = clipEl.getBoundingClientRect();
    if (!pointInRect(clipRect, x, y)) continue;
    for (const link of shadow.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (Array.from(link.getClientRects()).some(rect => pointInRect(rect, x, y) && rectsOverlap(rect, clipRect))) {
        return link;
      }
    }
  }
  return null;
}
