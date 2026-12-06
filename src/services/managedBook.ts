import type { Book, BookSource } from '../types.ts';
import {
  deserializeManagedNovelSource,
  serializeManagedNovelSource,
  type ManagedNovelAsset,
  type ManagedNovelFormat,
  type ManagedNovelSourcePayloadV1
} from './smartStorage.ts';
import { readArchiveBlobByPath } from './archiveAccess.ts';
import { sanitizeEpubHtml, sanitizeShadowEpubHtml } from './sanitize.ts';
import { sanitizeEpubCss } from './epubCss.ts';
import { escapeHtml } from './utils.ts';

const MAX_EMBEDDED_ASSET_BYTES = 64 * 1024 * 1024;

export function canStoreManagedNovel(book: Book) {
  return (book.format === 'txt' || book.format === 'markdown' || book.format === 'mobi' || book.format === 'epub' || book.format === 'chm')
    && (book.type === 'novel' || book.type === 'epub')
    && book.epubFixedLayout !== true
    && !!book.chapters?.length
    && !(book.format === 'chm' && book.chapters.some(chapter => chapter.chmLazy));
}

export async function buildManagedNovel(book: Book, fingerprint: string | undefined) {
  if (!fingerprint || !canStoreManagedNovel(book)) return null;
  const assets = new Map<string, ManagedNovelAsset>();
  const uriPaths = new Map<string, string>();
  let assetBytes = 0;

  const rewriteEmbeddedAssets = async (rawHtml: string): Promise<string | null> => {
    if (!/\b(?:data-zip-path\s*=|blob:)/i.test(rawHtml)) return rawHtml;
    const document = new DOMParser().parseFromString(rawHtml, 'text/html');
    for (const image of document.querySelectorAll('img, svg image')) {
      const originalPath = image.getAttribute('data-zip-path');
      const attribute = image.localName === 'image' ? 'href' : 'src';
      const url = image.getAttribute(attribute) || image.getAttribute('xlink:href');
      if (!originalPath && !url?.startsWith('blob:')) continue;
      const key = originalPath || url!;
      let path = uriPaths.get(key);
      if (!path) {
        const blob = originalPath
          ? await readArchiveBlobByPath(book, originalPath)
          : await fetch(url!).then(response => response.ok ? response.blob() : null);
        if (!blob || blob.size === 0 || assetBytes + blob.size > MAX_EMBEDDED_ASSET_BYTES) return null;
        assetBytes += blob.size;
        path = `assets/${assets.size}`;
        uriPaths.set(key, path);
        assets.set(path, { path, mediaType: blob.type || 'application/octet-stream', bytes: new Uint8Array(await blob.arrayBuffer()) });
      }
      image.setAttribute('data-zip-path', path);
      image.removeAttribute(attribute);
      image.removeAttribute('xlink:href');
    }
    const rewritten = document.body.innerHTML;
    return /\bblob:/i.test(rewritten) ? null : rewritten;
  };

  const chapters = [];
  for (const chapter of book.chapters || []) {
    let content = chapter.htmlContent || '';
    let shadowHtml = typeof chapter.shadowHtml === 'string' ? chapter.shadowHtml : undefined;
    if (book.format === 'epub' || book.format === 'mobi' || book.format === 'chm') {
      const nextContent = await rewriteEmbeddedAssets(content);
      if (nextContent === null) return null;
      content = nextContent;
      if (shadowHtml !== undefined) {
        const nextShadow = await rewriteEmbeddedAssets(shadowHtml);
        if (nextShadow === null) return null;
        shadowHtml = nextShadow;
      }
    }
    chapters.push({
      title: chapter.title,
      content,
      contentKind: 'html' as const,
      sourcePath: chapter.sourcePath,
      ...(shadowHtml !== undefined ? { shadowHtml } : {}),
      ...(chapter.stylePaths?.length ? { stylePaths: chapter.stylePaths } : {}),
      ...(chapter.inlineStyles?.length ? { inlineStyles: chapter.inlineStyles } : {})
    });
  }
  return serializeManagedNovelSource({
    format: book.format as ManagedNovelFormat,
    sourceFingerprint: fingerprint,
    title: book.title,
    chapters,
    ...(book.chmOutline?.length ? { chmOutline: book.chmOutline } : {}),
    ...(book.epubStyleSheets && Object.keys(book.epubStyleSheets).length > 0 ? { epubStyleSheets: book.epubStyleSheets } : {}),
    assets: [...assets.values()]
  });
}

export function applyManagedNovel(book: Book, value: unknown): ManagedNovelSourcePayloadV1 {
  const archive = deserializeManagedNovelSource(value);
  book.type = archive.format === 'epub' ? 'epub' : 'novel';
  book.format = archive.format;
  book.chmOutline = archive.chmOutline ?? null;
  book.chapters = archive.chapters.map(chapter => ({
    title: chapter.title,
    htmlContent: chapter.contentKind === 'text'
      ? `<p>${escapeHtml(chapter.content)}</p>`
      : (typeof DOMParser !== 'undefined' ? sanitizeEpubHtml(chapter.content) : chapter.content),
    ...(typeof chapter.shadowHtml === 'string'
      ? { shadowHtml: typeof DOMParser !== 'undefined' ? sanitizeShadowEpubHtml(chapter.shadowHtml) : chapter.shadowHtml }
      : {}),
    ...(chapter.stylePaths?.length ? { stylePaths: chapter.stylePaths } : {}),
    ...(chapter.inlineStyles?.length ? { inlineStyles: chapter.inlineStyles.map(sanitizeEpubCss).filter(Boolean) } : {}),
    sourcePath: chapter.sourcePath
  }));
  if (archive.epubStyleSheets) {
    const cleanedSheets: Record<string, string> = Object.create(null);
    for (const [path, css] of Object.entries(archive.epubStyleSheets)) {
      const cleaned = sanitizeEpubCss(css);
      if (cleaned) cleanedSheets[path] = cleaned;
    }
    book.epubStyleSheets = cleanedSheets;
  } else {
    book.epubStyleSheets = undefined;
  }
  const assets = new Map(archive.assets.map(asset => [asset.path, new Blob([asset.bytes as BlobPart], { type: asset.mediaType })]));
  book.zipContent = assets.size ? {
    file(path: string) {
      const blob = assets.get(path);
      return blob ? { async: (type: 'blob' | 'text') => type === 'text' ? blob.text() : Promise.resolve(blob) } : null;
    }
  } : null;
  book.nativeArchiveId = undefined;
  book.nativeArchivePath = null;
  book.nativeEntryIndexByPath = null;
  book.epubImageUrls = null;
  book.resourceUrls = [];
  book.pageCount = book.chapters.length;
  book.restored = false;
  return archive;
}

export function makeManagedNovelSource(source: BookSource, archive: ManagedNovelSourcePayloadV1): BookSource {
  return {
    kind: 'managed',
    name: source.name,
    size: source.size,
    lastModified: source.lastModified,
    contentFingerprint: archive.sourceFingerprint,
    managedStorageVersion: 1,
    managedArchive: archive
  };
}
