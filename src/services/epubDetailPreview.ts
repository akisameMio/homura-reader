/* ============================================================================
   HOMURA · EPUB 详情页轻量预览提取（作品简介 + 章节目录）
   ----------------------------------------------------------------------------
   只读取 container.xml、OPF、NAV / NCX（无目录时回退抽样 spine 标题），
   或直接从已转存的 managedArchive 读取章节清单；
   不解压正文图片，并用内存缓存避免重复解析。
   ========================================================================== */

import type { BookSource } from '../types.ts';
import { onBookLifecycle } from './bookRepository.ts';
import { openEpubPreviewArchive } from './bookSourceOpen.ts';
import { type EpubArchive } from './epubParser.ts';
import { readEpubOutlineFromPackage } from './epubOutline.ts';
import { deserializeManagedNovelSource } from './smartStorage.ts';
import { loadSmartArchive } from './smartStorageRuntime.ts';
import { stripHtmlTags } from './utils.ts';

export interface EpubTocPreviewItem {
  title: string;
  sourcePath?: string;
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
let clearGeneration = 0;
const bookGenerations = new Map<string, number>();

function currentGeneration(bookId: string) {
  return `${clearGeneration}:${bookGenerations.get(bookId) ?? 0}`;
}

export function clearEpubDetailPreviewCache(bookId?: string) {
  if (bookId === undefined) {
    clearGeneration++;
    bookGenerations.clear();
    previewCache.clear();
    pendingPreviews.clear();
    return;
  }
  bookGenerations.set(bookId, (bookGenerations.get(bookId) ?? 0) + 1);
  previewCache.delete(bookId);
  pendingPreviews.delete(bookId);
}

onBookLifecycle(event => {
  if (event.type === 'shelf-cleared') clearEpubDetailPreviewCache();
  else clearEpubDetailPreviewCache(event.bookId);
});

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

  // 1 & 2. 统一解析 EPUB 3 Navigation Document 或 EPUB 2 NCX 多级目录
  let toc: EpubTocPreviewItem[] = await readEpubOutlineFromPackage(archive, opfDoc, opfPath, manifestItems);

  // 3. 兜底抽样 spine 章节标题（兼容缺少 nav / ncx 的 EPUB）
  if (toc.length === 0) {
    toc = await extractSpineFallbackToc(archive, opfDoc, opfPath, manifestItems);
  }

  return { synopsis, toc };
}

function extractPreviewFromManagedArchive(rawArchive: unknown): EpubDetailPreview | null {
  try {
    const payload = deserializeManagedNovelSource(rawArchive);
    if (payload.epubOutline?.length) {
      const toc: EpubTocPreviewItem[] = payload.epubOutline.map(entry => ({
        title: entry.title,
        depth: entry.depth,
        ...(entry.sourcePath ? { sourcePath: entry.sourcePath } : {}),
        ...(entry.fragment ? { fragment: entry.fragment } : {})
      }));
      return { synopsis: '', toc };
    }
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

export async function loadEpubDetailPreview(bookId: string, source: BookSource | null): Promise<EpubDetailPreview | null> {
  const cached = previewCache.get(bookId);
  if (cached) return cached;
  if (!source) return null;
  const pending = pendingPreviews.get(bookId);
  if (pending) return pending;
  const generation = currentGeneration(bookId);
  const task = readEpubDetailPreview(bookId, source, generation).finally(() => {
    if (pendingPreviews.get(bookId) === task) pendingPreviews.delete(bookId);
  });
  pendingPreviews.set(bookId, task);
  return task;
}

async function readEpubDetailPreview(bookId: string, source: BookSource, generation: string): Promise<EpubDetailPreview | null> {
  // 0. 已转存的 managed 书本直接读章节清单
  if (source.kind === 'managed' && source.managedArchive) {
    const managedPreview = extractPreviewFromManagedArchive(source.managedArchive);
    if (generation !== currentGeneration(bookId)) return null;
    if (managedPreview) rememberPreview(bookId, managedPreview);
    return managedPreview;
  }

  if (source.kind !== 'file') return null;

  // 1–3. 统一由 Book Source Opener 按 NativeArchive → Range → Handle/OPFS/Blob 降级打开。
  const { result, blocked } = await openEpubPreviewArchive(bookId, source, extractPreviewFromArchive);
  if (blocked) return null;
  let preview = result;

  // 4. 智能存档兜底（原位引用已生成智能存档时）
  if (!preview && source.nativeReference) {
    try {
      const smart = await loadSmartArchive(bookId, source);
      if (smart) preview = extractPreviewFromManagedArchive(smart);
    } catch {}
  }

  if (generation !== currentGeneration(bookId)) return null;
  if (preview && (preview.synopsis || preview.toc.length > 0)) {
    rememberPreview(bookId, preview);
  }
  return preview;
}
