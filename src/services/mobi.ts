/* ============================================================================
   HOMURA · MOBI / AZW3 (KF8) 解析
   ----------------------------------------------------------------------------
   MOBI6 容器解析优先交给 Rust（src-tauri/src/mobi_parser.rs），AZW3/KF8 与双头
   MOBI 自动由前端/计算 Worker 完整解析（含尾字节剥离、FDST 样式流与 SKEL/FRAG
   章节重组），本文件统一负责 DOM 净化、图片解引用、漫画判定与章节构建：
     · MOBI6：按 <mbp:pagebreak> 切章，保留旧式语义排版
     · AZW3 / KF8：同步产出 htmlContent（统一重排）与 shadowHtml + epubStyleSheets
       （接入 Shadow DOM「跟随原书排版」引擎）
   不支持：DRM 加密文件、Huffman 压缩（方式 17480）。
   ========================================================================== */

import {
  NativeErrorCode,
  base64ToBytes,
  bytesToBase64,
  canUseNativeBridge,
  runNativeWithFallback
} from './nativeRuntime.ts';
import {
  canUseComputeWorker,
  isWorkerInfraError,
  runComputeTask
} from './computeWorkerClient.ts';
import { WorkerTaskError } from './workerProtocol.ts';
import {
  MobiError,
  NATIVE_MOBI_MAX_BYTES,
  inspectMobiHeaderNeedsJs,
  parseMobiContainerFromBytes,
  parseMobiContainerFromRangeSource,
  parseMobiMetadataFromRangeSource,
  type MobiImageRecord
} from './mobiContainerCore.ts';
import { isSafeImageUrl } from './utils.ts';
import { sanitizeElement } from './sanitize.ts';
import { sanitizeEpubCss } from './epubCss.ts';
import { splitOversizedBodyIntoChunks } from './shadowSplit.ts';
import { isAndroid } from './platform.ts';
import type { RangeSource } from './webdavBooks.ts';

export { MobiError, NATIVE_MOBI_MAX_BYTES };

const TAG_HEADINGS = 'h1,h2,h3,h4,h5,h6,font,p,div,td,th';

// recindex 解引用得到的是 blob: URL，会被白名单净化器的 isSafeImageUrl 判为不安全。
// 所以净化前先换成无协议占位串，净化通过后再写回真实 blob: URL。
const REC_PLACEHOLDER = /^__homura_rec_(\d+)__$/;
const KINDLE_EMBED_RE = /^kindle:embed:([0-9a-v]+)(?:\?.*)?$/i;
const KINDLE_FLOW_RE = /^kindle:flow:([0-9a-v]+)(?:\?.*)?$/i;

// 漫画判定：与图片型 EPUB 同一套思路，有实质正文的轻小说始终走小说管道。
const MOBI_TEXT_PAGE_MIN_LENGTH = 60;
const MOBI_TEXT_PAGE_RATIO_LIMIT = 0.15;
const MOBI_MIN_MANGA_IMAGES = 6;
const WORKER_MOBI_MIN_BYTES = 256 * 1024;

const MOBI_NATIVE_FALLBACK_CODES: Set<string> = new Set([
  NativeErrorCode.UNAVAILABLE,
  NativeErrorCode.UNSUPPORTED,
  NativeErrorCode.DISABLED,
  NativeErrorCode.COMMAND_FAILED,
  NativeErrorCode.INVALID_DATA
]);

interface NativeMobiFileMetadataPayload {
  title?: string;
  isKf8?: boolean;
  bookType?: string;
  pageCount?: number;
  cdeType?: string;
  writingMode?: string;
  pageProgression?: string;
  readingDirection?: string;
  compression?: number;
  encoding?: string;
  imageCount?: number;
  coverBase64?: string | null;
  coverMime?: string | null;
  coverIsThumb?: boolean;
}

export interface MobiParsedMetadata {
  title: string;
  isKf8: boolean;
  type: 'manga' | 'novel';
  pageCount: number;
  cdeType: string;
  writingMode: string;
  pageProgression: string;
  readingDirection: 'rtl' | 'ltr';
  compression: number;
  encoding: string;
  coverBlob: Blob | null;
  coverIsThumb?: boolean;
  chapters: MobiChapterOutput[];
  pages: MobiPage[];
  resourceUrls: string[];
  epubStyleSheets?: Record<string, string>;
}

/** 原生/JS 统一的 MOBI / KF8 容器 */
interface MobiContainer {
  title?: string;
  rawText?: string;
  compression?: number;
  encoding?: string;
  cdeType?: string;
  writingMode?: string;
  pageProgression?: string;
  imageRecords?: unknown[];
  cover?: { start?: number; end?: number; mime?: string } | null;
  coverBlob?: Blob | null;
  pageRangeBase?: number;
  isKf8?: boolean;
  kf8Flows?: string[];
  kf8Parts?: string[];
  preParsedLayout?: { cleaned: string; parts: string[]; docs: Document[] };
  createImageBlob?: (record: MobiImageRecord) => Blob | null;
}

/** 漫画页（原文件区间或原生偏移） */
interface MobiPage {
  alt: string;
  start: number | null;
  end: number | null;
  mime: string | null;
  recindex?: number;
}

export interface MobiChapterOutput {
  title: string;
  htmlContent: string;
  shadowHtml?: string;
  stylePaths?: string[];
  inlineStyles?: string[];
  splitContinuation?: boolean;
}

function parseKindleBase32(token: string): number | null {
  const value = parseInt(token, 32);
  return Number.isInteger(value) && value > 0 ? value : null;
}

function extractImageRecindex(node: Element): number | null {
  const recAttr = node.getAttribute('recindex') || node.getAttribute('mediarecindex') || '';
  if (recAttr) {
    const parsed = parseInt(recAttr, 10);
    if (Number.isInteger(parsed) && parsed > 0) return parsed;
  }
  const uri = (node.getAttribute('src') || node.getAttribute('href') || node.getAttribute('xlink:href') || '').trim();
  const embedMatch = uri.match(KINDLE_EMBED_RE);
  if (embedMatch) return parseKindleBase32(embedMatch[1]);
  return null;
}

// ---- 正文净化 + 图片 recindex 解引用 ----

// 图片记录缺失时不能直接把 <img> 删掉，否则整页会从分页结果里消失。
// 保留一个等高的占位页，让页码与书里的页序继续对得上。
function replaceWithMissingPage(dom: Document, node: Element) {
  const alt = (node.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  const label = alt ? `${alt} · 图片数据缺失` : '图片数据缺失';
  const figure = dom.createElement('figure');
  figure.setAttribute('class', 'mobi-missing-page');
  figure.setAttribute('role', 'img');
  figure.setAttribute('aria-label', label);
  const caption = dom.createElement('figcaption');
  caption.textContent = label;
  figure.appendChild(caption);
  node.replaceWith(figure);
}

// 净化前的 MOBI/KF8 专有预处理：将 recindex 与 kindle:embed: 统一占位，拆掉无目标锚点。
function prepareMobiBody(body: HTMLElement) {
  for (const node of body.querySelectorAll('*')) {
    if (!node.isConnected) continue;
    const tag = (node.localName || node.tagName).toLowerCase();
    if (tag === 'img' || tag === 'image') {
      const recindex = extractImageRecindex(node);
      node.removeAttribute('recindex');
      node.removeAttribute('mediarecindex');
      if (recindex !== null) {
        if (tag === 'image') {
          node.setAttribute('href', `__homura_rec_${recindex}__`);
          node.removeAttribute('xlink:href');
        } else {
          node.setAttribute('src', `__homura_rec_${recindex}__`);
        }
      }
    } else if (tag === 'a') {
      const href = (node.getAttribute('href') || '').trim();
      if (!href || /^kindle:/i.test(href)) {
        // MOBI filepos / KF8 kindle:pos 内部链接若无锚点目标，拆掉避免渲染成彩色假链接
        node.replaceWith(...Array.from(node.childNodes));
      }
    }
  }
}

// 净化后的 MOBI/KF8 专有后处理：占位串换成 blob URL，其余图片只保留内嵌位图。
// 远程 http(s) 图片在此被丢弃——书内 HTML 不该在打开书籍时偷偷发起外部请求。
// 记录缺失的 recindex 仍保留占位页，维持页码与书里的页序一致。
function resolveMobiImages(body: HTMLElement, imageUrlFor: (recindex: number) => string | null) {
  const dom = body.ownerDocument;
  let missingImages = 0;
  for (const img of body.querySelectorAll('img, image')) {
    const tag = (img.localName || img.tagName).toLowerCase();
    const src = tag === 'image'
      ? (img.getAttribute('href') || img.getAttribute('xlink:href') || '')
      : (img.getAttribute('src') || '');
    const recindex = src.match(REC_PLACEHOLDER)?.[1];
    const url = recindex
      ? imageUrlFor(Number(recindex))
      : (/^data:image\//i.test(src) && isSafeImageUrl(src) ? src : null);
    if (url) {
      if (tag === 'image') {
        img.setAttribute('href', url);
        img.setAttribute('xlink:href', url);
      } else {
        img.setAttribute('src', url);
      }
    } else if (recindex) {
      if (tag === 'img') {
        replaceWithMissingPage(dom, img);
        missingImages++;
      } else {
        img.remove();
      }
    } else {
      img.remove();
    }
  }
  return missingImages;
}

function sanitizeInto(dom: Document, imageUrlFor: (recindex: number) => string | null, preserveStyles = false) {
  if (!dom.body) return 0;
  prepareMobiBody(dom.body);
  sanitizeElement(dom.body, { preserveStyles });
  return resolveMobiImages(dom.body, imageUrlFor);
}

// ---- 章节标题：取首个短标题块，否则退化为书号 ----

function pickChapterTitle(body: HTMLElement, fallbackTitle: string, index: number) {
  const nodes = body.querySelectorAll(TAG_HEADINGS);
  for (let i = 0; i < Math.min(nodes.length, 4); i++) {
    const text = (nodes[i].textContent || '').replace(/\s+/g, ' ').trim();
    if (text && text.length <= 60 && /[\u4e00-\u9fa5a-zA-Z]/.test(text)) return text;
  }
  const alt = (body.querySelector('img[alt]')?.getAttribute('alt') || '').replace(/\s+/g, ' ').trim();
  if (alt && alt.length <= 60 && /[\u4e00-\u9fa5a-zA-Z0-9]/.test(alt)) return alt;
  return index === 0 ? '开始' : `${fallbackTitle} ${index + 1}`;
}

function buildKf8StyleSheets(kf8Flows: string[] | undefined): Record<string, string> {
  const sheets: Record<string, string> = Object.create(null);
  if (!Array.isArray(kf8Flows) || kf8Flows.length <= 1) return sheets;
  for (let i = 1; i < kf8Flows.length; i++) {
    const raw = (kf8Flows[i] || '').trim();
    if (!raw || raw.startsWith('<') || !raw.includes('{') || !raw.includes('}')) continue;
    const cleaned = sanitizeEpubCss(raw);
    if (cleaned) sheets[`flow:${i}`] = cleaned;
  }
  return sheets;
}

function extractKf8DocStyles(
  doc: Document,
  allStyleSheets: Record<string, string>
): { stylePaths?: string[]; inlineStyles?: string[] } {
  const stylePaths: string[] = [];
  const seen = new Set<string>();
  doc.querySelectorAll('link[href]').forEach((link) => {
    const rel = (link.getAttribute('rel') || '').toLowerCase();
    const type = (link.getAttribute('type') || '').toLowerCase();
    if (!rel.split(/\s+/).includes('stylesheet') && type !== 'text/css') return;
    const href = (link.getAttribute('href') || '').trim();
    const match = href.match(KINDLE_FLOW_RE);
    if (!match) return;
    const flowIdx = parseKindleBase32(match[1]);
    if (flowIdx === null) return;
    const key = `flow:${flowIdx}`;
    if (!allStyleSheets[key] || seen.has(key)) return;
    seen.add(key);
    stylePaths.push(key);
  });

  if (stylePaths.length === 0) {
    const allKeys = Object.keys(allStyleSheets);
    if (allKeys.length > 0) stylePaths.push(...allKeys);
  }

  const inlineStyles: string[] = [];
  doc.querySelectorAll('style').forEach((styleEl) => {
    const cleaned = sanitizeEpubCss(styleEl.textContent || '');
    if (cleaned) inlineStyles.push(cleaned);
  });

  return {
    ...(stylePaths.length > 0 ? { stylePaths } : {}),
    ...(inlineStyles.length > 0 ? { inlineStyles } : {})
  };
}

// ---- 主入口：ArrayBuffer → 书籍数据 ----

export function parseMobiBuffer(arrayBuffer: ArrayBuffer | Uint8Array, fallbackTitle = 'MOBI') {
  const buf = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const container = parseMobiContainerFromBytes(buf, fallbackTitle);
  const coverBlob = container.cover
    ? new Blob([buf.subarray(container.cover.start, container.cover.end) as BlobPart], { type: container.cover.mime })
    : null;

  return buildMobiBookData({
    title: container.title,
    rawText: container.rawText,
    compression: container.compression,
    encoding: container.encoding,
    cdeType: container.cdeType,
    writingMode: container.writingMode,
    pageProgression: container.pageProgression,
    imageRecords: container.imageRecords,
    coverBlob,
    pageRangeBase: buf.byteOffset,
    isKf8: container.isKf8,
    kf8Flows: container.kf8Flows,
    kf8Parts: container.kf8Parts,
    createImageBlob: (record: MobiImageRecord) => new Blob(
      [buf.subarray(record.start, record.end) as BlobPart],
      { type: record.mime }
    )
  });
}

// Rust 只负责 MOBI6 容器与正文，DOM 解析、KF8 样式提取、漫画判定与章节切分统一在此完成。
export function buildMobiBookData(container: MobiContainer) {
  const {
    title,
    rawText,
    compression = 0,
    encoding = '',
    cdeType = '',
    writingMode = '',
    pageProgression = '',
    imageRecords = [],
    coverBlob = null,
    pageRangeBase = 0,
    isKf8 = false,
    kf8Flows,
    kf8Parts,
    preParsedLayout,
    createImageBlob
  } = container || {};
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw new MobiError('BAD_FILE', 'MOBI 正文为空');
  }
  if (typeof createImageBlob !== 'function') {
    throw new TypeError('buildMobiBookData 需要 createImageBlob');
  }

  const recordsByIndex = new Map<number, MobiImageRecord>();
  for (const record of imageRecords as MobiImageRecord[]) {
    if (!record || !Number.isInteger(record.recindex) || record.recindex <= 0) continue;
    if (!Number.isInteger(record.start) || !Number.isInteger(record.end) || record.end <= record.start) continue;
    recordsByIndex.set(record.recindex, record);
  }

  // 图片记录惰性建 URL，只有正文真正引用时才占内存。
  const imageUrls = new Map<number, { url: string; mime: string }>();
  const imageUrlFor = (recindex: number): string | null => {
    const record = recordsByIndex.get(recindex);
    if (!record) return null;
    const cached = imageUrls.get(record.start);
    if (cached) return cached.url;
    const blob = createImageBlob(record);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    imageUrls.set(record.start, { url, mime: record.mime });
    return url;
  };

  const epubStyleSheets = isKf8 ? buildKf8StyleSheets(kf8Flows) : Object.create(null);
  const { cleaned, parts } = preParsedLayout
    ? preParsedLayout
    : splitMobiParts(rawText as string, isKf8 ? kf8Parts : undefined, isKf8);
  const docs = preParsedLayout ? preParsedLayout.docs : parseMobiDocs(parts);
  const isComic = shouldReadMobiAsManga(docs, cdeType);
  const comicPages = isComic ? collectMobiPages(docs) : [];

  let chapters: MobiChapterOutput[] = [];
  let pages: MobiPage[] = [];
  if (comicPages.length > 0) {
    pages = comicPages.map(page => {
      const record = recordsByIndex.get(page.recindex);
      return {
        alt: page.alt,
        start: record ? pageRangeBase + record.start : null,
        end: record ? pageRangeBase + record.end : null,
        mime: record ? record.mime : null
      };
    });
    const missingPages = pages.filter(page => page.start == null).length;
    if (missingPages > 0) {
      console.warn(`[HOMURA] MOBI 有 ${missingPages} 页图片记录缺失或损坏，已保留空页以维持页码`);
    }
  } else {
    chapters = splitChapters(docs, cleaned, title as string, imageUrlFor, isKf8, epubStyleSheets);
  }

  const isRtl = writingMode === 'rtl' || writingMode.endsWith('-rl')
    || pageProgression === 'rtl' || pageProgression.endsWith('-rl');
  const readingDirection = isRtl ? 'rtl' : 'ltr';

  return {
    title,
    type: pages.length > 0 ? 'manga' : 'novel',
    isKf8,
    ...(Object.keys(epubStyleSheets).length > 0 ? { epubStyleSheets } : {}),
    chapters,
    pages,
    readingDirection,
    coverBlob,
    compression,
    encoding,
    resourceUrls: Array.from(imageUrls.values(), image => image.url)
  };
}

function normalizeNativeMobiRecord(record: { recindex?: number; start?: number; end?: number; mime?: string } | null | undefined, fileSize: number, requireRecindex: boolean): MobiImageRecord {
  if (!record) throw new MobiError('BAD_FILE', '原生 MOBI 图片记录无效');
  const validRecindex = !requireRecindex
    || (Number.isInteger(record.recindex) && (record.recindex as number) > 0);
  const start = record.start;
  const end = record.end;
  if (!validRecindex
    || !Number.isInteger(start)
    || !Number.isInteger(end)
    || (start as number) < 0
    || (end as number) <= (start as number)
    || (end as number) > fileSize
    || typeof record.mime !== 'string'
    || !record.mime) {
    throw new MobiError('BAD_FILE', '原生 MOBI 图片记录无效');
  }
  return {
    recindex: record.recindex as number,
    start: start as number,
    end: end as number,
    mime: record.mime as string
  };
}

function buildMobiDataFromNative(container: MobiContainer, file: File & { size: number }, fallbackTitle: string) {
  if (!container
    || typeof container.title !== 'string'
    || typeof container.rawText !== 'string'
    || !Array.isArray(container.imageRecords)) {
    throw new MobiError('BAD_FILE', '原生 MOBI 解析结果无效');
  }

  const imageRecords = (container.imageRecords || []).map(
    (record) => normalizeNativeMobiRecord(record as { recindex?: number; start?: number; end?: number; mime?: string }, file.size, true)
  );
  const cover = container.cover
    ? normalizeNativeMobiRecord(container.cover, file.size, false)
    : null;

  return buildMobiBookData({
    title: container.title.trim() || fallbackTitle,
    rawText: container.rawText,
    compression: container.compression,
    encoding: container.encoding,
    cdeType: container.cdeType || '',
    writingMode: container.writingMode || '',
    pageProgression: container.pageProgression || '',
    imageRecords,
    coverBlob: cover ? file.slice(cover.start, cover.end, cover.mime) : null,
    pageRangeBase: 0,
    isKf8: container.isKf8,
    kf8Flows: container.kf8Flows,
    kf8Parts: container.kf8Parts,
    createImageBlob: (record: MobiImageRecord) => file.slice(record.start, record.end, record.mime)
  });
}

const WORKER_MOBI_DECOMPRESS_MIN_BYTES = 64 * 1024;
const MAX_COVER_READ_BYTES = 64 * 1024 * 1024;

function rethrowMobiNativeRejection(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error || '');
  if (/^MOBI_DRM\s*:/.test(message)) {
    throw new MobiError('DRM', message.replace(/^MOBI_DRM\s*:\s*/, ''));
  }
  if (/^MOBI_COMPRESSION\s*:/.test(message)) {
    throw new MobiError('COMPRESSION', message.replace(/^MOBI_COMPRESSION\s*:\s*/, ''));
  }
  throw error;
}

const REFERENCE_PATH_PREFIX = 'homura-reference:';

export async function parseMobiFileMetadata(
  nativePath: string,
  fallbackTitle = 'MOBI',
  coverMaxEdge?: number
): Promise<MobiParsedMetadata | null> {
  if (!nativePath || !canUseNativeBridge()) return null;
  const isRef = nativePath.startsWith(REFERENCE_PATH_PREFIX);
  const useAndroidRef = isRef && isAndroid;
  let result: NativeMobiFileMetadataPayload | null = null;
  try {
    result = (await runNativeWithFallback({
      feature: useAndroidRef ? 'mobi-reference-metadata' : 'mobi-file-metadata',
      plugin: useAndroidRef ? 'android-archive' : null,
      command: useAndroidRef ? 'inspectReferenceMobi' : 'parse_mobi_file_metadata',
      args: useAndroidRef
        ? {
          referenceToken: nativePath.slice(REFERENCE_PATH_PREFIX.length),
          fallbackTitle,
          ...(typeof coverMaxEdge === 'number' ? { coverMaxEdge } : {})
        }
        : {
          nativePath,
          fallbackTitle,
          ...(typeof coverMaxEdge === 'number' ? { coverMaxEdge } : {})
        },
      fallback: () => null,
      shouldFallback: (error) => {
        if (/^(MOBI_DRM|MOBI_COMPRESSION)\s*:/.test(error.message)) return false;
        return MOBI_NATIVE_FALLBACK_CODES.has(error.code);
      }
    })) as NativeMobiFileMetadataPayload | null;
  } catch (err) {
    rethrowMobiNativeRejection(err);
  }
  if (!result || typeof result.title !== 'string') return null;

  let coverBlob: Blob | null = null;
  let coverIsThumb = !!result.coverIsThumb;
  if (typeof result.coverBase64 === 'string' && result.coverBase64) {
    try {
      const bytes = base64ToBytes(result.coverBase64);
      coverBlob = new Blob([bytes as BlobPart], { type: result.coverMime || 'image/jpeg' });
    } catch {
      coverBlob = null;
      coverIsThumb = false;
    }
  }

  return {
    title: result.title.trim() || fallbackTitle,
    isKf8: result.isKf8 === true,
    type: result.bookType === 'manga' ? 'manga' : 'novel',
    pageCount: Math.max(1, Number(result.pageCount) || 1),
    cdeType: result.cdeType || '',
    writingMode: result.writingMode || '',
    pageProgression: result.pageProgression || '',
    readingDirection: result.readingDirection === 'rtl' ? 'rtl' : 'ltr',
    compression: Number(result.compression) || 0,
    encoding: result.encoding || '',
    coverBlob,
    coverIsThumb,
    chapters: [],
    pages: [],
    resourceUrls: []
  };
}

export async function parseMobiRangeMetadata(
  source: RangeSource,
  fallbackTitle = 'MOBI',
  blobForSlice?: Blob
): Promise<MobiParsedMetadata> {
  const meta = await parseMobiMetadataFromRangeSource(source, fallbackTitle);
  let coverBlob: Blob | null = null;
  if (meta.cover) {
    if (blobForSlice) {
      coverBlob = blobForSlice.slice(meta.cover.start, meta.cover.end, meta.cover.mime);
    } else if (meta.cover.end - meta.cover.start <= MAX_COVER_READ_BYTES) {
      coverBlob = new Blob([await source.read(meta.cover.start, meta.cover.end) as BlobPart], { type: meta.cover.mime });
    }
  }
  return {
    title: meta.title,
    isKf8: meta.isKf8,
    type: meta.type,
    pageCount: meta.pageCount,
    cdeType: meta.cdeType,
    writingMode: meta.writingMode,
    pageProgression: meta.pageProgression,
    readingDirection: meta.readingDirection,
    compression: meta.compression,
    encoding: meta.encoding,
    coverBlob,
    chapters: [],
    pages: [],
    resourceUrls: []
  };
}

// 按字节区间解析大型 MOBI / AZW3：复用 mobiContainerCore 的完整分块解析（含 KF8）。
export async function parseMobiRangeSource(
  source: RangeSource,
  fallbackTitle = 'MOBI',
  blobForSlice?: Blob,
  options?: { metadataOnly?: boolean }
) {
  if (options?.metadataOnly) {
    return parseMobiRangeMetadata(source, fallbackTitle, blobForSlice);
  }
  const container = await parseMobiContainerFromRangeSource(source, fallbackTitle, {
    async decompressTextRecords({
      records,
      compression,
      recordSize,
      textLength,
      encoding,
      extraDataFlags
    }) {
      if (compression !== 2 || !canUseComputeWorker()) return null;
      const totalBytes = records.reduce((sum, r) => sum + r.byteLength, 0);
      if (totalBytes < WORKER_MOBI_DECOMPRESS_MIN_BYTES) return null;
      const transferRecords = records.map((r) => r.slice());
      const transfer = transferRecords.map((r) => r.buffer);
      try {
        return await runComputeTask(
          'decompressMobiRecords',
          { records: transferRecords, compression, recordSize, textLength, encoding, extraDataFlags },
          { transfer }
        );
      } catch (err) {
        if (err instanceof WorkerTaskError && err.name === 'MobiError') {
          throw new MobiError(err.code || 'BAD_FILE', err.message);
        }
        if (isWorkerInfraError(err)) return null;
        throw err;
      }
    }
  });
  const coverRecord = container.cover;
  let coverBlob: Blob | null = null;
  if (coverRecord) {
    if (blobForSlice) {
      coverBlob = blobForSlice.slice(coverRecord.start, coverRecord.end, coverRecord.mime);
    } else if (coverRecord.end - coverRecord.start <= MAX_COVER_READ_BYTES) {
      coverBlob = new Blob([await source.read(coverRecord.start, coverRecord.end) as BlobPart], { type: coverRecord.mime });
    }
  }

  // 非 Blob 场景下，如果正文内嵌了插图（小说模式），仅按需预读被引用的插图记录，并复用已拆好的文档。
  let preParsedLayout: { cleaned: string; parts: string[]; docs: Document[] } | undefined;
  const preloadedNovelImages = new Map<number, Blob>();
  if (!blobForSlice && container.imageRecords.length > 0) {
    const split = splitMobiParts(container.rawText, container.isKf8 ? container.kf8Parts : undefined, container.isKf8);
    const docs = parseMobiDocs(split.parts);
    preParsedLayout = { cleaned: split.cleaned, parts: split.parts, docs };
    if (!shouldReadMobiAsManga(docs, container.cdeType || '')) {
      const byRec = new Map(container.imageRecords.map(record => [record.recindex, record]));
      let loadedBytes = 0;
      const MAX_INLINE_BYTES = MAX_COVER_READ_BYTES;
      for (const doc of docs) {
        if (!doc.body) continue;
        for (const img of doc.body.querySelectorAll('img, image')) {
          const recindex = extractImageRecindex(img);
          if (recindex === null) continue;
          const record = byRec.get(recindex);
          if (!record || preloadedNovelImages.has(record.start)) continue;
          const len = record.end - record.start;
          if (loadedBytes + len > MAX_INLINE_BYTES) continue;
          loadedBytes += len;
          preloadedNovelImages.set(record.start, new Blob([await source.read(record.start, record.end) as BlobPart], { type: record.mime }));
        }
      }
    }
  }

  return buildMobiBookData({
    ...container,
    coverBlob,
    pageRangeBase: 0,
    preParsedLayout,
    createImageBlob: (record: MobiImageRecord) => (
      blobForSlice
        ? blobForSlice.slice(record.start, record.end, record.mime)
        : (preloadedNovelImages.get(record.start) ?? null)
    )
  });
}

// Tauri 环境优先让 Rust 解 MOBI6；AZW3/KF8 与大文件由计算 Worker 或分块 Range 完整解析；
// metadataOnly 模式只按区间读头与封面，不解压正文也不跑 DOMParser。
export async function parseMobiFileData(
  file: File,
  fallbackTitle = 'MOBI',
  options?: { metadataOnly?: boolean }
) {
  const fileSize = typeof file.size === 'number' ? file.size : 0;
  if (options?.metadataOnly) {
    if (typeof file.slice === 'function') {
      const sliceSource: RangeSource = {
        size: fileSize,
        async read(start: number, end: number) {
          const safeStart = Math.max(0, start);
          const safeEnd = Math.min(fileSize, end);
          if (safeStart >= safeEnd) return new Uint8Array(0);
          return new Uint8Array(await file.slice(safeStart, safeEnd).arrayBuffer());
        }
      };
      return parseMobiRangeMetadata(sliceSource, fallbackTitle, file);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const memSource: RangeSource = {
      size: bytes.byteLength,
      async read(start: number, end: number) {
        return bytes.subarray(Math.max(0, start), Math.min(bytes.byteLength, end));
      }
    };
    return parseMobiRangeMetadata(memSource, fallbackTitle, file);
  }

  const parseWithComputeWorker = async () => {
    const container = await runComputeTask('parseMobiContainer', { blob: file, fallbackTitle });
    return buildMobiDataFromNative(container, file, fallbackTitle);
  };

  if (
    canUseComputeWorker()
    && (fileSize > NATIVE_MOBI_MAX_BYTES || (!canUseNativeBridge() && fileSize >= WORKER_MOBI_MIN_BYTES))
  ) {
    try {
      return await parseWithComputeWorker();
    } catch (err) {
      if (err instanceof WorkerTaskError && err.name === 'MobiError') {
        throw new MobiError(err.code || 'BAD_FILE', err.message);
      }
      if (!isWorkerInfraError(err)) throw err;
    }
  }

  if (fileSize > NATIVE_MOBI_MAX_BYTES && typeof file.slice === 'function') {
    const size = fileSize;
    return parseMobiRangeSource({
      size,
      async read(start: number, end: number) {
        const safeStart = Math.max(0, start);
        const safeEnd = Math.min(size, end);
        if (safeStart >= safeEnd) return new Uint8Array(0);
        return new Uint8Array(await file.slice(safeStart, safeEnd).arrayBuffer());
      }
    }, fallbackTitle, file);
  }

  if (/\.(azw3|kf8)$/i.test(file.name || '') && canUseComputeWorker() && fileSize >= WORKER_MOBI_MIN_BYTES) {
    try {
      return await parseWithComputeWorker();
    } catch (err) {
      if (err instanceof WorkerTaskError && err.name === 'MobiError') {
        throw new MobiError(err.code || 'BAD_FILE', err.message);
      }
      if (!isWorkerInfraError(err)) throw err;
    }
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  const fallbackWithWorker = async () => {
    if (canUseComputeWorker() && bytes.length >= WORKER_MOBI_MIN_BYTES) {
      try {
        return await parseWithComputeWorker();
      } catch (err) {
        if (err instanceof WorkerTaskError && err.name === 'MobiError') {
          throw new MobiError(err.code || 'BAD_FILE', err.message);
        }
        if (!isWorkerInfraError(err)) throw err;
      }
    }
    return parseMobiBuffer(bytes, fallbackTitle);
  };

  if (
    bytes.length === 0
    || bytes.length > NATIVE_MOBI_MAX_BYTES
    || !canUseNativeBridge()
    || /\.(azw3|kf8)$/i.test(file.name || '')
    || inspectMobiHeaderNeedsJs(bytes)
  ) {
    return fallbackWithWorker();
  }

  const payload = bytesToBase64(bytes);
  if (payload === null) return fallbackWithWorker();

  const container = await runNativeWithFallback({
    feature: 'mobi',
    command: 'parse_mobi_container',
    args: { bytesBase64: payload, fallbackTitle },
    fallback: () => null,
    fallbackOn: MOBI_NATIVE_FALLBACK_CODES
  });
  if (!container) return fallbackWithWorker();

  try {
    return buildMobiDataFromNative(container, file, fallbackTitle);
  } catch (err) {
    console.warn('[HOMURA] 原生 MOBI 解析结果不可用，回退 JS', err);
    return fallbackWithWorker();
  }
}

function splitMobiParts(rawText: string, kf8Parts?: string[], isKf8 = false) {
  if (isKf8 && Array.isArray(kf8Parts) && kf8Parts.length > 0) {
    return { cleaned: rawText, parts: kf8Parts };
  }
  if (isKf8) {
    // 无 SKEL/FRAG 索引的 KF8：优先按完整 <html> 文档边界拆章，保留各章 <head> 中的 <link>/<style>
    const htmlDocs = rawText.split(/(?=<html[\s>])/i).filter((p) => p && p.trim());
    if (htmlDocs.length > 1) return { cleaned: rawText, parts: htmlDocs };
    const byBreak = rawText.split(/<mbp:pagebreak\s*\/?>/i).filter((p) => p && p.trim());
    if (byBreak.length > 1) return { cleaned: rawText, parts: byBreak };
    return { cleaned: rawText, parts: [rawText] };
  }

  // MOBI6：去掉 <head>/<guide> 引导信息，只留正文
  const cleaned = rawText
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<guide[\s\S]*?<\/guide>/gi, '');

  let parts = cleaned.split(/<mbp:pagebreak\s*\/?>/i).filter((p) => p && p.trim());
  if (parts.length === 1) {
    // 没有分页标记的书：退化为按标题标签切分
    parts = cleaned.split(/(?=<h[1-3][\s>])/i).filter((p) => p && p.trim());
  }
  return { cleaned, parts };
}

function parseMobiDocs(parts: string[]): Document[] {
  const parser = new DOMParser();
  return parts.map((part) => parser.parseFromString(part, 'text/html'));
}

function shouldReadMobiAsManga(docs: Document[], cdeType: string) {
  if (cdeType === 'comic') return true;
  if (docs.length === 0) return false;

  let textPages = 0;
  let imageCount = 0;
  let totalTextChars = 0;
  let maxDocTextChars = 0;
  for (const doc of docs) {
    if (!doc.body) continue;
    const text = (doc.body.textContent || '').replace(/\s+/g, '');
    totalTextChars += text.length;
    if (text.length > maxDocTextChars) maxDocTextChars = text.length;
    if (text.length >= MOBI_TEXT_PAGE_MIN_LENGTH) textPages++;
    for (const img of doc.body.querySelectorAll('img, image')) {
      if (extractImageRecindex(img) !== null) imageCount++;
    }
  }
  if (imageCount < MOBI_MIN_MANGA_IMAGES) return false;
  if (maxDocTextChars >= 600 || totalTextChars >= 2000) return false;
  return textPages / docs.length <= MOBI_TEXT_PAGE_RATIO_LIMIT;
}

function collectMobiPages(docs: Document[]) {
  const pages: Array<{ recindex: number; alt: string }> = [];
  for (const doc of docs) {
    if (!doc.body) continue;
    for (const img of doc.body.querySelectorAll('img, image')) {
      const recindex = extractImageRecindex(img);
      if (recindex === null) continue;
      pages.push({
        recindex,
        alt: (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim()
      });
    }
  }
  return pages;
}



function splitChapters(
  docs: Document[],
  cleaned: string,
  bookTitle: string,
  imageUrlFor: (recindex: number) => string | null,
  isKf8 = false,
  allStyleSheets: Record<string, string> = Object.create(null)
): MobiChapterOutput[] {
  const chapters: MobiChapterOutput[] = [];
  let missingImages = 0;

  const pushProcessedDoc = (
    partDoc: Document,
    title: string,
    kf8Styles: { stylePaths?: string[]; inlineStyles?: string[] },
    splitContinuation = false
  ) => {
    if (!partDoc.body) return;
    let shadowHtml: string | undefined;
    if (isKf8) {
      const shadowDoc = partDoc.implementation.createHTMLDocument('');
      for (const child of Array.from(partDoc.body.childNodes)) {
        shadowDoc.body.appendChild(shadowDoc.importNode(child, true));
      }
      sanitizeInto(shadowDoc, imageUrlFor, true);
      shadowHtml = (shadowDoc.body.innerHTML || '').trim();
    }

    missingImages += sanitizeInto(partDoc, imageUrlFor, false);
    const html = (partDoc.body.innerHTML || '').trim();
    const hasText = !!partDoc.body.textContent.replace(/\s+/g, '').length;
    const hasImage = !!partDoc.body.querySelector('img, svg, image, figure.mobi-missing-page');
    if (!html || (!hasText && !hasImage)) return;
    chapters.push({
      title,
      htmlContent: html,
      ...(shadowHtml !== undefined ? { shadowHtml } : {}),
      ...kf8Styles,
      ...(splitContinuation ? { splitContinuation: true } : {})
    });
  };

  docs.forEach((doc, index) => {
    if (!doc.body) return;
    const baseTitle = pickChapterTitle(doc.body, bookTitle, index);
    const kf8Styles = isKf8 ? extractKf8DocStyles(doc, allStyleSheets) : {};

    if (isKf8) {
      const chunks = splitOversizedBodyIntoChunks(doc.body);
      if (chunks) {
        const parser = new DOMParser();
        const firstSegmentIndex = chapters.length;
        for (const chunk of chunks) {
          const chunkDoc = parser.parseFromString(chunk.html, 'text/html');
          pushProcessedDoc(chunkDoc, baseTitle, kf8Styles, chapters.length > firstSegmentIndex);
        }
        return;
      }
    }

    pushProcessedDoc(doc, baseTitle, kf8Styles);
  });

  if (missingImages > 0) {
    console.warn(`[HOMURA] MOBI 有 ${missingImages} 张图片记录缺失或损坏，已保留占位页以维持页码`);
  }

  if (chapters.length === 0) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(cleaned, 'text/html');
    sanitizeInto(doc, imageUrlFor, false);
    chapters.push({
      title: bookTitle,
      htmlContent: (doc.body && doc.body.innerHTML) || '<p>（无法解析该 MOBI 的正文）</p>'
    });
  }
  return chapters;
}
