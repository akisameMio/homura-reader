/* ============================================================================
   HOMURA · 超长 Shadow DOM 章节自动分段
   ----------------------------------------------------------------------------
   面向启用「跟随原书排版」（Shadow DOM + CSS Multi-column）的 EPUB / CHM /
   AZW3(KF8) 书籍：当单章正文超过阈值时，按分页符 / 标题 / 块级边界拆分为约
   12,000 字的轻量分段，避免单条多栏层宽突破 WebKit 16384px 合成层上限导致
   翻页掉帧或白屏，同时保留外层容器 class/style、原书 CSS 与 sourcePath。
   ========================================================================== */

import type { ChmOutlineEntry } from '../types.ts';

export const SHADOW_LONG_CHAPTER_THRESHOLD = 20_000;
export const SHADOW_CHUNK_TARGET_CHARS = 12_000;
const SHADOW_HEADING_SPLIT_MIN_CHARS = 2_000;
const WRAPPER_TAGS = new Set(['div', 'section', 'article', 'main', 'blockquote']);
const HEADING_TAGS = new Set(['h1', 'h2', 'h3']);

interface WrapperDescriptor {
  tag: string;
  attrs: Array<[string, string]>;
  id?: string;
}

export interface ShadowSplitChunk {
  html: string;
  headingTitle: string;
}

export interface ShadowSplitResult<T> {
  chapters: T[];
  indexRanges: Array<{ start: number; end: number }>;
  changed: boolean;
}

function normalizedTextLength(node: Node): number {
  return (node.textContent || '').replace(/\s+/g, '').length;
}

function isPageBreakElement(el: Element): boolean {
  const tag = (el.localName || el.tagName).toLowerCase();
  if (tag === 'mbp:pagebreak' || tag === 'pagebreak') return true;
  const cls = (el.getAttribute('class') || '').toLowerCase();
  if (/\b(?:mbp[_-]?pagebreak|page[-_]?break)\b/.test(cls)) return true;
  const style = (el.getAttribute('style') || '').toLowerCase();
  return /(?:page-break-before|break-before)\s*:\s*(?:always|page)\b/.test(style);
}

function isHeadingElement(el: Element): boolean {
  const tag = (el.localName || el.tagName).toLowerCase();
  if (HEADING_TAGS.has(tag)) return true;
  const cls = (el.getAttribute('class') || '').toLowerCase();
  return /\b(?:chapter|midashi|o-midashi|naka-midashi|heading)\b/.test(cls) && normalizedTextLength(el) <= 60;
}

function describeWrapper(el: Element): WrapperDescriptor {
  const tag = (el.localName || el.tagName).toLowerCase();
  const attrs: Array<[string, string]> = [];
  let id: string | undefined;
  for (const attr of Array.from(el.attributes)) {
    if (attr.name.toLowerCase() === 'id') {
      if (attr.value) id = attr.value;
      continue;
    }
    attrs.push([attr.name, attr.value]);
  }
  return { tag, attrs, id };
}

function wrapChunkNodes(
  doc: Document,
  wrappers: WrapperDescriptor[],
  nodes: Node[],
  usedWrapperIds: Set<WrapperDescriptor>
): HTMLElement {
  const container = doc.createElement('div');
  let target: HTMLElement = container;
  for (const desc of wrappers) {
    const el = doc.createElement(desc.tag);
    for (const [name, value] of desc.attrs) {
      try { el.setAttribute(name, value); } catch {}
    }
    if (desc.id && !usedWrapperIds.has(desc)) {
      el.setAttribute('id', desc.id);
      usedWrapperIds.add(desc);
    }
    target.appendChild(el);
    target = el;
  }
  for (const node of nodes) {
    target.appendChild(doc.importNode(node, true));
  }
  return container;
}

/** 若 body 正文超过阈值，按分页符 / 标题 / 块级边界拆分为多个保留外层样式的 HTML 分段。 */
export function splitOversizedBodyIntoChunks(body: HTMLElement): ShadowSplitChunk[] | null {
  if (normalizedTextLength(body) <= SHADOW_LONG_CHAPTER_THRESHOLD) return null;

  const ownerDoc = body.ownerDocument;
  const usedWrapperIds = new Set<WrapperDescriptor>();
  const chunks: ShadowSplitChunk[] = [];
  let currentWrappers: WrapperDescriptor[] = [];
  let currentNodes: Node[] = [];
  let currentChars = 0;

  const flush = () => {
    if (currentNodes.length === 0) return;
    const wrapped = wrapChunkNodes(ownerDoc, currentWrappers, currentNodes, usedWrapperIds);
    const hasText = normalizedTextLength(wrapped) > 0;
    const hasMedia = !!wrapped.querySelector('img, svg, image, figure');
    if (hasText || hasMedia) {
      let headingTitle = '';
      const heading = wrapped.querySelector('h1, h2, h3, h4, h5, h6');
      if (heading) {
        const text = (heading.textContent || '').replace(/\s+/g, ' ').trim();
        if (text && text.length <= 60 && /[\u4e00-\u9fa5\u3040-\u30ff\uac00-\ud7afa-zA-Z]/.test(text)) {
          headingTitle = text;
        }
      }
      chunks.push({ html: wrapped.innerHTML, headingTitle });
    }
    currentNodes = [];
    currentChars = 0;
  };

  const walkContainer = (container: Element, wrappers: WrapperDescriptor[]) => {
    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 1) {
        const el = child as Element;
        const tag = (el.localName || el.tagName).toLowerCase();
        if (isPageBreakElement(el)) {
          flush();
          if (tag === 'mbp:pagebreak' || tag === 'pagebreak') continue;
        }
        const childChars = normalizedTextLength(el);
        // 单个大容器节点包含多块内容时继续下钻，保留其外层 class/style 以兼容原书 CSS 选择器
        if (childChars > SHADOW_CHUNK_TARGET_CHARS && WRAPPER_TAGS.has(tag) && el.children.length > 1) {
          flush();
          walkContainer(el, [...wrappers, describeWrapper(el)]);
          flush();
          continue;
        }
        if (currentChars >= SHADOW_HEADING_SPLIT_MIN_CHARS && isHeadingElement(el)) {
          flush();
        } else if (currentChars >= SHADOW_CHUNK_TARGET_CHARS) {
          flush();
        }
        if (currentNodes.length === 0) currentWrappers = wrappers;
        else if (currentWrappers !== wrappers) {
          flush();
          currentWrappers = wrappers;
        }
        currentNodes.push(el);
        currentChars += childChars;
      } else {
        const childChars = normalizedTextLength(child);
        if (currentChars >= SHADOW_CHUNK_TARGET_CHARS) flush();
        if (currentNodes.length === 0) currentWrappers = wrappers;
        else if (currentWrappers !== wrappers) {
          flush();
          currentWrappers = wrappers;
        }
        currentNodes.push(child);
        currentChars += childChars;
      }
    }
  };

  walkContainer(body, []);
  flush();
  return chunks.length > 1 ? chunks : null;
}

/** 检查章节 HTML 中是否包含指定 id 或 a[name] 锚点（安全处理含特殊字符的 ID）。 */
export function chapterHtmlContainsFragment(html: string | undefined, fragment: string): boolean {
  if (!html || !fragment) return false;
  if (!html.includes(fragment) && !html.includes('&')) return false;
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    return Array.from(doc.body?.querySelectorAll('[id], a[name]') ?? []).some(
      el => el.id === fragment || el.getAttribute('name') === fragment
    );
  }
  return false;
}

/** 对章节列表中超长的 Shadow DOM 章节进行分段，返回新章节数组与原索引映射区间。 */
export function splitOversizedShadowChapters<
  T extends {
    title?: string;
    htmlContent: string;
    shadowHtml?: string;
    stylePaths?: string[];
    inlineStyles?: string[];
    sourcePath?: string;
    sourceChapterIndex?: number;
    chmLazy?: boolean;
  }
>(chapters: T[], sanitizeReflow: (html: string) => string): ShadowSplitResult<T> {
  if (typeof DOMParser === 'undefined' || !Array.isArray(chapters) || chapters.length === 0) {
    return {
      chapters,
      indexRanges: chapters.map((_, i) => ({ start: i, end: i + 1 })),
      changed: false
    };
  }

  let changed = false;
  const output: T[] = [];
  const sourceIndices: number[] = [];
  const indexRanges: Array<{ start: number; end: number }> = [];
  const parser = new DOMParser();

  for (const [index, chapter] of chapters.entries()) {
    const start = output.length;
    const sourceChapterIndex = chapter.sourceChapterIndex ?? index;
    const sourceShadow = chapter.shadowHtml;
    if (
      chapter.chmLazy
      || typeof sourceShadow !== 'string'
      || sourceShadow.length <= SHADOW_LONG_CHAPTER_THRESHOLD
    ) {
      output.push(chapter);
      sourceIndices.push(sourceChapterIndex);
      indexRanges.push({ start, end: output.length });
      continue;
    }

    const doc = parser.parseFromString(sourceShadow, 'text/html');
    const chunks = doc.body ? splitOversizedBodyIntoChunks(doc.body) : null;
    if (!chunks) {
      output.push(chapter);
      sourceIndices.push(sourceChapterIndex);
      indexRanges.push({ start, end: output.length });
      continue;
    }

    changed = true;
    const baseTitle = chapter.title || '正文';
    chunks.forEach((chunk, idx) => {
      const title = chunk.headingTitle || (idx === 0 ? baseTitle : `${baseTitle} (${idx + 1})`);
      output.push({
        ...chapter,
        title,
        htmlContent: sanitizeReflow(chunk.html),
        shadowHtml: chunk.html
      });
      sourceIndices.push(sourceChapterIndex);
    });
    indexRanges.push({ start, end: output.length });
  }

  return {
    chapters: changed ? output.map((chapter, index) => ({ ...chapter, sourceChapterIndex: sourceIndices[index] })) : chapters,
    indexRanges,
    changed
  };
}

/** 拆分 CHM 超长章节后同步重映射 chmOutline 的 chapterIndex（含 #fragment 精确定位）。 */
export function remapChmOutlineAfterSplit(
  outline: ChmOutlineEntry[] | null | undefined,
  indexRanges: Array<{ start: number; end: number }>,
  chapters: Array<{ htmlContent?: string; shadowHtml?: string }>
): ChmOutlineEntry[] | null {
  if (!Array.isArray(outline) || outline.length === 0) return null;
  return outline.map((entry) => {
    if (typeof entry.chapterIndex !== 'number') return entry;
    const range = indexRanges[entry.chapterIndex];
    if (!range) return entry;
    let targetIndex = range.start;
    if (entry.fragment && range.end - range.start > 1) {
      for (let i = range.start; i < range.end; i++) {
        const ch = chapters[i];
        if (chapterHtmlContainsFragment(ch?.shadowHtml || ch?.htmlContent, entry.fragment)) {
          targetIndex = i;
          break;
        }
      }
    }
    return targetIndex === entry.chapterIndex ? entry : { ...entry, chapterIndex: targetIndex };
  });
}
