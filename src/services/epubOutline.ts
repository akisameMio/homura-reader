/* ============================================================================
   HOMURA · EPUB 多级目录（NAV / NCX）解析
   ----------------------------------------------------------------------------
   统一提取 EPUB 3 Navigation Document（<nav epub:type="toc">）与 EPUB 2
   NCX（toc.ncx <navMap>）的树状目录，供阅读器完整解析与书本详情页预览复用。
   ========================================================================== */

import type { BookTocEntry, EpubOutlineEntry } from '../types.ts';

export interface EpubOutlineArchiveLike {
  resolvePath(candidates: string[]): string | null;
  readTexts(paths: string[]): Promise<(string | null)[]>;
}

export interface EpubManifestItemLike {
  href?: string | null;
  mediaType?: string;
  properties?: string;
}

export interface RawEpubOutlineItem {
  title: string;
  depth: number;
  sourcePath?: string;
  fragment?: string;
}

const MAX_OUTLINE_DEPTH = 6;
const MAX_NESTED_LEVELS = 64;
const MAX_OUTLINE_ITEMS = 10_000;

function stripUtf8Bom(text: string): string {
  return text.replace(/^\uFEFF/, '');
}

function safeDecodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function resolveRelativePath(basePath: string, relativePath: string): string {
  const baseDir = basePath.includes('/') ? basePath.substring(0, basePath.lastIndexOf('/') + 1) : '';
  const stack = baseDir.split('/').filter(Boolean);
  for (const part of relativePath.split('/')) {
    if (part === '..') stack.pop();
    else if (part !== '.' && part !== '') stack.push(part);
  }
  return stack.join('/');
}

function elementsByLocalName(root: Document | Element | null | undefined, localName: string): Element[] {
  if (!root) return [];
  const target = localName.toLowerCase();
  if (typeof root.getElementsByTagNameNS === 'function') {
    const found = Array.from(root.getElementsByTagNameNS('*', localName));
    if (found.length) return found;
  }
  return Array.from(root.getElementsByTagName('*')).filter(
    el => (el.localName || el.tagName).toLowerCase() === target
  );
}

function splitHref(rawHref: string): { pathPart: string; fragment?: string } {
  const hashIndex = rawHref.indexOf('#');
  if (hashIndex < 0) return { pathPart: rawHref.trim() };
  const pathPart = rawHref.slice(0, hashIndex).trim();
  const fragment = safeDecodePath(rawHref.slice(hashIndex + 1).trim()) || undefined;
  return { pathPart, fragment };
}

function resolveArchiveHref(
  archive: EpubOutlineArchiveLike,
  basePath: string,
  rawHref: string
): { sourcePath: string; fragment?: string } | null {
  const { pathPart, fragment } = splitHref(rawHref);
  if (!pathPart || /^[a-z][a-z\d+.-]*:|^\/\//i.test(pathPart)) return null;
  const decoded = safeDecodePath(pathPart);
  const resolved = archive.resolvePath([
    resolveRelativePath(basePath, decoded),
    resolveRelativePath(basePath, pathPart),
    decoded,
    pathPart
  ]);
  if (!resolved) return null;
  return { sourcePath: resolved, fragment };
}

function findDirectAnchorOrLabel(li: Element): { title: string; href: string | null } | null {
  for (const child of Array.from(li.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'ol' || tag === 'ul') continue;
    if (tag === 'a') {
      const title = (child.textContent || '').replace(/\s+/g, ' ').trim();
      const href = child.getAttribute('href');
      if (title) return { title, href };
    }
    const nested = child.querySelector('a[href]');
    if (nested) {
      const title = (nested.textContent || '').replace(/\s+/g, ' ').trim();
      if (title) return { title, href: nested.getAttribute('href') };
    }
    if (tag === 'span' || tag === 'p' || tag === 'div') {
      const title = (child.textContent || '').replace(/\s+/g, ' ').trim();
      if (title) return { title, href: null };
    }
  }
  return null;
}

/** 解析 EPUB 3 Navigation Document 中的多级目录 */
export function parseEpubNavToc(
  archive: EpubOutlineArchiveLike,
  navPath: string,
  navText: string,
  maxDepth = MAX_OUTLINE_DEPTH
): RawEpubOutlineItem[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(stripUtf8Bom(navText), 'text/html');
  const navs = Array.from(doc.querySelectorAll('nav'));
  const tocNav = navs.find(nav => {
    const epubType = (nav.getAttribute('epub:type') || nav.getAttribute('type') || '').toLowerCase();
    const role = (nav.getAttribute('role') || '').toLowerCase();
    const id = (nav.getAttribute('id') || '').toLowerCase();
    return epubType.split(/\s+/).includes('toc') || role === 'doc-toc' || id === 'toc';
  }) || navs[0];
  if (!tocNav) return [];

  const items: RawEpubOutlineItem[] = [];
  let visited = 0;
  const walkList = (listEl: Element, depth: number) => {
    for (const child of Array.from(listEl.children)) {
      if (child.tagName.toLowerCase() !== 'li') continue;
      if (visited >= MAX_OUTLINE_ITEMS) return;
      visited++;
      const subList = Array.from(child.children).find(el => {
        const tag = el.tagName.toLowerCase();
        return tag === 'ol' || tag === 'ul';
      });
      const entry = findDirectAnchorOrLabel(child);
      if (entry) {
        const target = entry.href ? resolveArchiveHref(archive, navPath, entry.href) : null;
        if (target) {
          items.push({
            title: entry.title,
            sourcePath: target.sourcePath,
            ...(target.fragment ? { fragment: target.fragment } : {}),
            depth: Math.min(depth, maxDepth)
          });
        } else if (subList) {
          // 纯分组标题（EPUB3 允许 <li ><span>卷一</span><ol>...</ol></li>）
          items.push({
            title: entry.title,
            depth: Math.min(depth, maxDepth)
          });
        }
      }
      if (subList && depth + 1 < MAX_NESTED_LEVELS) walkList(subList, depth + 1);
    }
  };

  const rootList = tocNav.querySelector('ol, ul');
  if (rootList) walkList(rootList, 0);
  return items;
}

/** 解析 EPUB 2 NCX (<navMap>) 中的多级目录 */
export function parseEpubNcxToc(
  archive: EpubOutlineArchiveLike,
  ncxPath: string,
  ncxText: string,
  maxDepth = MAX_OUTLINE_DEPTH
): RawEpubOutlineItem[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(stripUtf8Bom(ncxText).replace(/^\s+/, ''), 'text/xml');
  if (doc.querySelector('parsererror')) return [];
  const navMap = elementsByLocalName(doc, 'navMap')[0];
  if (!navMap) return [];

  const items: RawEpubOutlineItem[] = [];
  let visited = 0;
  const walkPoints = (parent: Element, depth: number) => {
    for (const child of Array.from(parent.children)) {
      if ((child.localName || child.tagName).toLowerCase() !== 'navpoint') continue;
      if (visited >= MAX_OUTLINE_ITEMS) return;
      visited++;
      const children = Array.from(child.children);
      const labelEl = children.find(el => el.localName.toLowerCase() === 'navlabel');
      const textEl = elementsByLocalName(labelEl, 'text')[0];
      const contentEl = children.find(el => el.localName.toLowerCase() === 'content');
      const title = (textEl?.textContent || '').replace(/\s+/g, ' ').trim();
      const src = contentEl?.getAttribute('src') || '';
      const target = src ? resolveArchiveHref(archive, ncxPath, src) : null;
      const hasSubPoints = children.some(el => el.localName.toLowerCase() === 'navpoint');
      if (title && (target || hasSubPoints)) {
        items.push({
          title,
          ...(target ? { sourcePath: target.sourcePath } : {}),
          ...(target?.fragment ? { fragment: target.fragment } : {}),
          depth: Math.min(depth, maxDepth)
        });
      }
      if (hasSubPoints && depth + 1 < MAX_NESTED_LEVELS) walkPoints(child, depth + 1);
    }
  };

  walkPoints(navMap, 0);
  return items;
}

/** 从 OPF 清单读取 EPUB 多级目录（优先 EPUB3 NAV，回退 EPUB2 NCX） */
export async function readEpubOutlineFromPackage(
  archive: EpubOutlineArchiveLike,
  opfDoc: Document,
  opfPath: string,
  manifest: Record<string, EpubManifestItemLike> | Map<string, EpubManifestItemLike>
): Promise<RawEpubOutlineItem[]> {
  const getById = (id: string) => (manifest instanceof Map ? manifest.get(id) : manifest[id]);
  const values = manifest instanceof Map ? Array.from(manifest.values()) : Object.values(manifest);

  // 1. 优先解析 EPUB 3 Navigation Document
  const navEntry = values.find(item => (item.properties || '').toLowerCase().split(/\s+/).includes('nav'));
  if (navEntry?.href) {
    const resolved = resolveArchiveHref(archive, opfPath, navEntry.href);
    if (resolved) {
      const [navText] = await archive.readTexts([resolved.sourcePath]);
      if (navText) {
        const items = parseEpubNavToc(archive, resolved.sourcePath, navText);
        if (items.length > 0) return items;
      }
    }
  }

  // 2. 回退解析 EPUB 2 NCX
  const spineEl = elementsByLocalName(opfDoc, 'spine')[0];
  const tocId = spineEl?.getAttribute('toc');
  const ncxEntry = (tocId ? getById(tocId) : undefined)
    || values.find(item => (item.mediaType || '').toLowerCase() === 'application/x-dtbncx+xml');
  if (ncxEntry?.href) {
    const resolved = resolveArchiveHref(archive, opfPath, ncxEntry.href);
    if (resolved) {
      const [ncxText] = await archive.readTexts([resolved.sourcePath]);
      if (ncxText) {
        const items = parseEpubNcxToc(archive, resolved.sourcePath, ncxText);
        if (items.length > 0) return items;
      }
    }
  }

  return [];
}

function normalizePathKey(path: string | undefined): string {
  if (!path) return '';
  return safeDecodePath(path).replace(/^\/+/, '').toLowerCase();
}

/** 将 EPUB 原始目录条目映射到已解析的 chapters 索引 */
export function mapEpubOutlineToChapters(
  rawItems: RawEpubOutlineItem[],
  chapters: Array<{ sourcePath?: string }>
): EpubOutlineEntry[] {
  if (!rawItems.length || !chapters.length) return [];
  const exactIndexByPath = new Map<string, number>();
  const lowerIndexByPath = new Map<string, number>();
  for (let i = 0; i < chapters.length; i++) {
    const sourcePath = chapters[i]?.sourcePath;
    if (!sourcePath) continue;
    if (!exactIndexByPath.has(sourcePath)) exactIndexByPath.set(sourcePath, i);
    const key = normalizePathKey(sourcePath);
    if (key && !lowerIndexByPath.has(key)) lowerIndexByPath.set(key, i);
  }

  const mapped: EpubOutlineEntry[] = [];
  let hasJumpable = false;
  for (const item of rawItems) {
    let chapterIndex: number | null = null;
    if (item.sourcePath) {
      const exact = exactIndexByPath.get(item.sourcePath);
      if (exact !== undefined) chapterIndex = exact;
      else {
        const lower = lowerIndexByPath.get(normalizePathKey(item.sourcePath));
        if (lower !== undefined) chapterIndex = lower;
      }
    }
    if (chapterIndex !== null) hasJumpable = true;
    mapped.push({
      title: item.title,
      depth: Math.max(0, item.depth),
      chapterIndex,
      ...(item.sourcePath ? { sourcePath: item.sourcePath } : {}),
      ...(item.fragment ? { fragment: item.fragment } : {})
    });
  }

  return hasJumpable ? mapped : [];
}

function lookupPageIndex(
  path: string | undefined,
  exact: Map<string, number>,
  lower: Map<string, number>
): number | null {
  if (!path) return null;
  const direct = exact.get(path);
  if (direct !== undefined) return direct;
  const lowered = lower.get(normalizePathKey(path));
  return lowered !== undefined ? lowered : null;
}

/** 将 EPUB 原始目录条目映射到图片型 EPUB 的页序（图片路径 → 文档首图 → 沿 spine 找最近有图文档） */
export function mapEpubOutlineToPages(
  rawItems: RawEpubOutlineItem[],
  pageIndexByDocPath: Map<string, number>,
  spinePaths: string[],
  pageCount: number,
  pageIndexByImagePath: Map<string, number> = new Map()
): BookTocEntry[] {
  if (!rawItems.length || pageCount <= 0 || (pageIndexByDocPath.size === 0 && pageIndexByImagePath.size === 0)) return [];
  const lowerImage = new Map<string, number>();
  for (const [path, index] of pageIndexByImagePath) {
    const key = normalizePathKey(path);
    if (key && !lowerImage.has(key)) lowerImage.set(key, index);
  }
  const lowerDoc = new Map<string, number>();
  for (const [path, index] of pageIndexByDocPath) {
    const key = normalizePathKey(path);
    if (key && !lowerDoc.has(key)) lowerDoc.set(key, index);
  }
  const spineIndexByPath = new Map<string, number>();
  spinePaths.forEach((path, index) => {
    const key = normalizePathKey(path);
    if (key && !spineIndexByPath.has(key)) spineIndexByPath.set(key, index);
  });
  const resolvePage = (path: string | undefined): number | null => {
    const directImage = lookupPageIndex(path, pageIndexByImagePath, lowerImage);
    if (directImage !== null) return directImage;
    const directDoc = lookupPageIndex(path, pageIndexByDocPath, lowerDoc);
    if (directDoc !== null) return directDoc;
    if (!path) return null;
    // 目录常指向不含图片的章节页或锚点所在文档：沿 spine 找最近的有图文档。
    const spineIndex = spineIndexByPath.get(normalizePathKey(path));
    if (spineIndex === undefined) return null;
    for (let i = spineIndex + 1; i < spinePaths.length; i++) {
      const hit = lookupPageIndex(spinePaths[i], pageIndexByDocPath, lowerDoc);
      if (hit !== null) return hit;
    }
    for (let i = spineIndex - 1; i >= 0; i--) {
      const hit = lookupPageIndex(spinePaths[i], pageIndexByDocPath, lowerDoc);
      if (hit !== null) return hit;
    }
    return null;
  };

  const candidates: BookTocEntry[] = [];
  for (const item of rawItems) {
    const title = String(item.title || '').replace(/\s+/g, ' ').trim();
    if (!title) continue;
    const depth = Math.max(0, Math.min(MAX_OUTLINE_DEPTH, item.depth));
    if (!item.sourcePath) {
      candidates.push({ title: title.slice(0, 200), pageIndex: null, depth });
      continue;
    }
    const pageIndex = resolvePage(item.sourcePath);
    if (pageIndex === null) continue;
    candidates.push({
      title: title.slice(0, 200),
      pageIndex: Math.max(0, Math.min(pageCount - 1, pageIndex)),
      depth
    });
  }

  // 反向单调栈裁剪没有可跳转后代的纯分组节点，避免残留无法点击的空分支。
  const kept: BookTocEntry[] = [];
  const retainedDepths: number[] = [];
  let hasJumpable = false;
  for (let i = candidates.length - 1; i >= 0; i--) {
    const entry = candidates[i];
    let hasKeptChild = false;
    while (retainedDepths.length > 0 && retainedDepths[retainedDepths.length - 1] > entry.depth) {
      hasKeptChild = true;
      retainedDepths.pop();
    }
    if (entry.pageIndex !== null) hasJumpable = true;
    if (entry.pageIndex !== null || hasKeptChild) {
      kept.push(entry);
      retainedDepths.push(entry.depth);
    }
  }
  if (!hasJumpable) return [];
  kept.reverse();
  return kept;
}
