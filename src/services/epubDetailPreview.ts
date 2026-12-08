/* ============================================================================
   HOMURA · EPUB 详情页轻量预览提取（作品简介 + 章节目录）
   ----------------------------------------------------------------------------
   只读取 container.xml、OPF、NAV / NCX（无目录时回退抽样 spine 标题），
   或直接从已转存的 managedArchive 读取章节清单；
   不解压正文图片，并用内存缓存避免重复解析。
   ========================================================================== */

import type { BookSource } from '../types.ts';
import { createNativeEpubArchive, type EpubArchive } from './epubParser.ts';
import { canUseNativeArchive, closeNativeArchive, shouldFallbackNativeArchive } from './nativeArchive.ts';
import { openNativeReferenceSource } from './nativeReference.ts';
import { canUseNativeStorage, openNativeStorageRangeSource } from './nativeStorage.ts';
import { getFile } from './opfs.ts';
import { createRangeEpubArchive } from './rangeBook.ts';
import { openRemoteZip } from './remoteZip.ts';
import { deserializeManagedNovelSource } from './smartStorage.ts';
import { loadSmartArchive } from './smartStorageRuntime.ts';
import { stripHtmlTags } from './utils.ts';

export interface EpubTocPreviewItem {
  title: string;
  sourcePath: string;
  fragment?: string;
  depth: number;
}

export interface EpubDetailPreview {
  synopsis: string;
  toc: EpubTocPreviewItem[];
}

const PREVIEW_CACHE_LIMIT = 32;
const SPINE_FALLBACK_LIMIT = 40;
const previewCache = new Map<string, EpubDetailPreview>();
const pendingPreviews = new Map<string, Promise<EpubDetailPreview | null>>();

function rememberPreview(bookId: string, preview: EpubDetailPreview) {
  previewCache.delete(bookId);
  previewCache.set(bookId, preview);
  if (previewCache.size > PREVIEW_CACHE_LIMIT) {
    const oldest = previewCache.keys().next().value;
    if (oldest) previewCache.delete(oldest);
  }
}

export function getCachedEpubDetailPreview(bookId: string): EpubDetailPreview | null {
  return previewCache.get(bookId) ?? null;
}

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

export function cleanSynopsis(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  let text = trimmed;
  if (/<[a-z][\s\S]*>/i.test(trimmed)) {
    if (typeof DOMParser !== 'undefined') {
      try {
        const doc = new DOMParser().parseFromString(trimmed, 'text/html');
        doc.querySelectorAll('script, style, noscript, template').forEach(el => el.remove());
        doc.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
        doc.querySelectorAll('p, div, li').forEach(block => {
          block.append('\n');
        });
        text = doc.body ? (doc.body.textContent ?? '') : stripHtmlTags(trimmed);
      } catch {
        text = stripHtmlTags(trimmed);
      }
    } else {
      text = stripHtmlTags(trimmed);
    }
  }
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, 4000);
}

function splitHref(rawHref: string): { pathPart: string; fragment?: string } {
  const hashIndex = rawHref.indexOf('#');
  if (hashIndex < 0) return { pathPart: rawHref.trim() };
  const pathPart = rawHref.slice(0, hashIndex).trim();
  const fragment = safeDecodePath(rawHref.slice(hashIndex + 1).trim()) || undefined;
  return { pathPart, fragment };
}

function resolveArchiveHref(archive: EpubArchive, basePath: string, rawHref: string): { sourcePath: string; fragment?: string } | null {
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

function findDirectAnchor(li: Element): Element | null {
  for (const child of Array.from(li.children)) {
    const tag = child.tagName.toLowerCase();
    if (tag === 'ol' || tag === 'ul') continue;
    if (tag === 'a' && child.getAttribute('href')) return child;
    const nested = child.querySelector('a[href]');
    if (nested) return nested;
  }
  return null;
}

function parseNavToc(archive: EpubArchive, navPath: string, navText: string): EpubTocPreviewItem[] {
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

  const items: EpubTocPreviewItem[] = [];
  const walkList = (listEl: Element, depth: number) => {
    for (const child of Array.from(listEl.children)) {
      if (child.tagName.toLowerCase() !== 'li') continue;
      const anchor = findDirectAnchor(child);
      if (anchor) {
        const title = (anchor.textContent || '').replace(/\s+/g, ' ').trim();
        const href = anchor.getAttribute('href') || '';
        const target = resolveArchiveHref(archive, navPath, href);
        if (title && target) {
          items.push({
            title,
            sourcePath: target.sourcePath,
            fragment: target.fragment,
            depth: Math.min(depth, 3)
          });
        }
      }
      const subList = Array.from(child.children).find(el => {
        const tag = el.tagName.toLowerCase();
        return tag === 'ol' || tag === 'ul';
      });
      if (subList) walkList(subList, depth + 1);
    }
  };

  const rootList = tocNav.querySelector('ol, ul');
  if (rootList) walkList(rootList, 0);
  return items;
}

function parseNcxToc(archive: EpubArchive, ncxPath: string, ncxText: string): EpubTocPreviewItem[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(stripUtf8Bom(ncxText).replace(/^\s+/, ''), 'text/xml');
  if (doc.querySelector('parsererror')) return [];
  const navMap = elementsByLocalName(doc, 'navMap')[0];
  if (!navMap) return [];

  const items: EpubTocPreviewItem[] = [];
  const walkPoints = (parent: Element, depth: number) => {
    for (const child of Array.from(parent.children)) {
      if ((child.localName || child.tagName).toLowerCase() !== 'navpoint') continue;
      const labelEl = elementsByLocalName(child, 'navLabel')[0];
      const textEl = elementsByLocalName(labelEl, 'text')[0];
      const contentEl = Array.from(child.children).find(
        el => (el.localName || el.tagName).toLowerCase() === 'content'
      );
      const title = (textEl?.textContent || '').replace(/\s+/g, ' ').trim();
      const src = contentEl?.getAttribute('src') || '';
      const target = resolveArchiveHref(archive, ncxPath, src);
      if (title && target) {
        items.push({
          title,
          sourcePath: target.sourcePath,
          fragment: target.fragment,
          depth: Math.min(depth, 3)
        });
      }
      walkPoints(child, depth + 1);
    }
  };

  walkPoints(navMap, 0);
  return items;
}

async function extractSpineFallbackToc(
  archive: EpubArchive,
  opfDoc: Document,
  opfPath: string,
  manifestItems: Map<string, { href: string; mediaType: string; properties: string }>
): Promise<EpubTocPreviewItem[]> {
  const spineEl = elementsByLocalName(opfDoc, 'spine')[0];
  if (!spineEl) return [];
  const paths: string[] = [];
  for (const ref of elementsByLocalName(spineEl, 'itemref')) {
    const idref = ref.getAttribute('idref');
    const item = idref ? manifestItems.get(idref) : undefined;
    if (!item) continue;
    const resolved = resolveArchiveHref(archive, opfPath, item.href);
    if (resolved) paths.push(resolved.sourcePath);
    if (paths.length >= SPINE_FALLBACK_LIMIT) break;
  }
  if (!paths.length) return [];

  const texts = await archive.readTexts(paths);
  const parser = new DOMParser();
  const items: EpubTocPreviewItem[] = [];
  for (let i = 0; i < paths.length; i++) {
    const raw = texts[i];
    if (!raw) continue;
    const doc = parser.parseFromString(stripUtf8Bom(raw), 'text/html');
    const plain = (doc.body?.textContent || '').replace(/\s+/g, ' ').trim();
    if (!plain) continue;
    const heading = doc.body?.querySelector('h1, h2, h3')?.textContent?.replace(/\s+/g, ' ').trim()
      || doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim()
      || '';
    if (!heading) continue;
    items.push({ title: heading, sourcePath: paths[i], depth: 0 });
  }
  return items;
}

async function extractPreviewFromArchive(archive: EpubArchive): Promise<EpubDetailPreview> {
  const parser = new DOMParser();
  const [containerXml] = await archive.readTexts(['META-INF/container.xml']);
  if (!containerXml) return { synopsis: '', toc: [] };

  const containerDoc = parser.parseFromString(stripUtf8Bom(containerXml).replace(/^\s+/, ''), 'text/xml');
  if (containerDoc.querySelector('parsererror')) return { synopsis: '', toc: [] };
  const rootfile = elementsByLocalName(containerDoc, 'rootfile')[0];
  const declaredOpf = rootfile?.getAttribute('full-path') || 'content.opf';
  const opfPath = archive.resolvePath([declaredOpf, safeDecodePath(declaredOpf)]);
  if (!opfPath) return { synopsis: '', toc: [] };

  const [opfText] = await archive.readTexts([opfPath]);
  if (!opfText) return { synopsis: '', toc: [] };
  const opfDoc = parser.parseFromString(stripUtf8Bom(opfText).replace(/^\s+/, ''), 'text/xml');
  if (opfDoc.querySelector('parsererror')) return { synopsis: '', toc: [] };

  const metadataEl = elementsByLocalName(opfDoc, 'metadata')[0] || opfDoc;
  const descEl = opfDoc.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'description')[0]
    || elementsByLocalName(metadataEl, 'description')[0];
  const synopsis = cleanSynopsis(descEl?.textContent);

  const manifestItems = new Map<string, { href: string; mediaType: string; properties: string }>();
  const manifestEl = elementsByLocalName(opfDoc, 'manifest')[0] || opfDoc;
  for (const item of elementsByLocalName(manifestEl, 'item')) {
    const id = item.getAttribute('id');
    const href = item.getAttribute('href');
    if (!id || !href) continue;
    manifestItems.set(id, {
      href,
      mediaType: (item.getAttribute('media-type') || '').toLowerCase(),
      properties: (item.getAttribute('properties') || '').toLowerCase()
    });
  }

  let toc: EpubTocPreviewItem[] = [];

  // 1. 优先解析 EPUB 3 Navigation Document
  const navEntry = Array.from(manifestItems.values()).find(
    item => item.properties.split(/\s+/).includes('nav')
  );
  if (navEntry) {
    const resolved = resolveArchiveHref(archive, opfPath, navEntry.href);
    if (resolved) {
      const [navText] = await archive.readTexts([resolved.sourcePath]);
      if (navText) toc = parseNavToc(archive, resolved.sourcePath, navText);
    }
  }

  // 2. 回退解析 EPUB 2 NCX
  if (toc.length === 0) {
    const spineEl = elementsByLocalName(opfDoc, 'spine')[0];
    const tocId = spineEl?.getAttribute('toc');
    const ncxEntry = (tocId ? manifestItems.get(tocId) : undefined)
      || Array.from(manifestItems.values()).find(item => item.mediaType === 'application/x-dtbncx+xml');
    if (ncxEntry) {
      const resolved = resolveArchiveHref(archive, opfPath, ncxEntry.href);
      if (resolved) {
        const [ncxText] = await archive.readTexts([resolved.sourcePath]);
        if (ncxText) toc = parseNcxToc(archive, resolved.sourcePath, ncxText);
      }
    }
  }

  // 3. 兜底抽样 spine 章节标题（兼容缺少 nav / ncx 的 EPUB）
  if (toc.length === 0) {
    toc = await extractSpineFallbackToc(archive, opfDoc, opfPath, manifestItems);
  }

  return { synopsis, toc };
}

function extractPreviewFromManagedArchive(rawArchive: unknown): EpubDetailPreview | null {
  try {
    const payload = deserializeManagedNovelSource(rawArchive);
    const seen = new Set<string>();
    const toc: EpubTocPreviewItem[] = [];
    for (const chapter of payload.chapters || []) {
      const title = (chapter.title || '').replace(/\s+/g, ' ').trim();
      const sourcePath = chapter.sourcePath || '';
      if (!title || !sourcePath || seen.has(sourcePath)) continue;
      seen.add(sourcePath);
      toc.push({ title, sourcePath, depth: 0 });
    }
    return { synopsis: '', toc };
  } catch {
    return null;
  }
}

async function resolveBlobForPreview(source: BookSource): Promise<Blob | null> {
  if (source.blob) return source.blob;
  if (source.opfsPath) {
    try { return await getFile(source.opfsPath); } catch {}
  }
  if (source.handle) {
    try {
      const granted = await source.handle.queryPermission?.({ mode: 'read' }) === 'granted';
      if (granted) return await source.handle.getFile();
    } catch {}
  }
  return null;
}

export async function loadEpubDetailPreview(bookId: string, source: BookSource | null): Promise<EpubDetailPreview | null> {
  const cached = previewCache.get(bookId);
  if (cached) return cached;
  if (!source) return null;
  const pending = pendingPreviews.get(bookId);
  if (pending) return pending;
  const task = readEpubDetailPreview(bookId, source).finally(() => pendingPreviews.delete(bookId));
  pendingPreviews.set(bookId, task);
  return task;
}

async function readEpubDetailPreview(bookId: string, source: BookSource): Promise<EpubDetailPreview | null> {
  // 0. 已转存的 managed 书本直接读章节清单
  if (source.kind === 'managed' && source.managedArchive) {
    const managedPreview = extractPreviewFromManagedArchive(source.managedArchive);
    if (managedPreview) rememberPreview(bookId, managedPreview);
    return managedPreview;
  }

  if (source.kind !== 'file') return null;

  let preview: EpubDetailPreview | null = null;

  // 1. 原生 ZIP 通道：只读 OPF 与目录文件，用独立预览 ID 避免和阅读器冲突
  if (source.nativePath && !source.nativeReference && canUseNativeArchive()) {
    const previewId = `detail_preview_${bookId}`;
    try {
      const archive = await createNativeEpubArchive(source.nativePath, { id: previewId });
      preview = await extractPreviewFromArchive(archive);
    } catch (err) {
      if (!shouldFallbackNativeArchive(err)) return null;
      console.warn('[HOMURA] 原生通道读取 EPUB 详情预览失败，尝试回退', err);
    } finally {
      await closeNativeArchive(previewId).catch(() => {});
    }
  }

  // 2. 原位引用通道：按字节区间只读中央目录与 OPF / NAV
  if (!preview && (source.nativeReference || (source.nativePath && canUseNativeStorage()))) {
    try {
      const range = source.nativeReference
        ? await openNativeReferenceSource(source.nativeReference, source)
        : await openNativeStorageRangeSource(source.nativePath!, source.size);
      try {
        const archive = createRangeEpubArchive(await openRemoteZip(range));
        preview = await extractPreviewFromArchive(archive);
      } finally {
        await range.close?.();
      }
    } catch (err) {
      console.warn('[HOMURA] 按区间读取 EPUB 详情预览失败', err);
    }
  }

  // 3. Blob / OPFS / Handle：优先 Blob.slice 分块读取，避免整包解压
  if (!preview) {
    const blob = await resolveBlobForPreview(source);
    if (blob && blob.size > 0) {
      try {
        const zip = await openRemoteZip({
          size: blob.size,
          async read(start, end) {
            const safeStart = Math.max(0, start);
            const safeEnd = Math.min(blob.size, end);
            if (safeStart >= safeEnd) return new Uint8Array(0);
            return new Uint8Array(await blob.slice(safeStart, safeEnd).arrayBuffer());
          }
        });
        preview = await extractPreviewFromArchive(createRangeEpubArchive(zip));
      } catch (err) {
        console.warn('[HOMURA] Blob 读取 EPUB 详情预览失败', err);
      }
    }
  }

  // 4. 智能存档兜底（原位引用已生成智能存档时）
  if (!preview && source.nativeReference) {
    try {
      const smart = await loadSmartArchive(bookId, source);
      if (smart) preview = extractPreviewFromManagedArchive(smart);
    } catch {}
  }

  if (preview && (preview.synopsis || preview.toc.length > 0)) {
    rememberPreview(bookId, preview);
  }
  return preview;
}
