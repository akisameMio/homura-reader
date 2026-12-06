/* ============================================================================
   HOMURA · MOBI（PalmDOC / PDB）解析
   ----------------------------------------------------------------------------
   容器解析优先交给 Rust（src-tauri/src/mobi_parser.rs），本文件保留完整的
   JS 解析作为兜底，并继续负责所有 DOM 相关的正文净化与章节切分：
     · PDB 记录表 → 文本记录
     · PalmDOC LZ77 解压（压缩方式 1/2）
     · MOBI 头 + EXTH 元数据（书名、封面、图片记录）
     · 按 <mbp:pagebreak> 切章，正文做白名单净化后交给小说渲染管道
   不支持：DRM 加密文件、Huffman 压缩（方式 17480）、AZW3/KF8 双头格式。
   ========================================================================== */

import {
  NativeErrorCode,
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
  MAX_MOBI_IMAGE_SCAN_RECORDS,
  MAX_MOBI_TEXT_BYTES,
  MobiError,
  NATIVE_MOBI_MAX_BYTES,
  decodeText,
  decompressMobiRecordsCore,
  decompressPalmDoc,
  imageMime,
  mergeChunks,
  parseMobiContainerFromBytes,
  parseMobiHeaderFromRec0,
  readU16,
  readU32,
  type MobiImageRecord
} from './mobiContainerCore.ts';
import { isSafeImageUrl } from './utils.ts';
import { sanitizeElement } from './sanitize.ts';
import type { RangeSource } from './webdavBooks.ts';

export { MobiError, NATIVE_MOBI_MAX_BYTES };

const TAG_HEADINGS = 'h1,h2,h3,h4,h5,h6,font,p,div,td,th';

// recindex 解引用得到的是 blob: URL，会被白名单净化器的 isSafeImageUrl 判为不安全。
// 所以净化前先换成无协议占位串，净化通过后再写回真实 blob: URL。
const REC_PLACEHOLDER = /^__homura_rec_(\d+)__$/;

// 漫画判定：与图片型 EPUB 同一套思路，有实质正文的轻小说始终走小说管道。
const MOBI_TEXT_PAGE_MIN_LENGTH = 60;
const MOBI_TEXT_PAGE_RATIO_LIMIT = 0.15;
const MOBI_MIN_MANGA_IMAGES = 6;
const WORKER_MOBI_MIN_BYTES = 256 * 1024;
const WORKER_MOBI_DECOMPRESS_MIN_BYTES = 64 * 1024;
const WORKER_MOBI_RECORD_BUDGET_BYTES = 16 * 1024 * 1024;

const MOBI_NATIVE_FALLBACK_CODES = [
  NativeErrorCode.UNAVAILABLE,
  NativeErrorCode.UNSUPPORTED,
  NativeErrorCode.DISABLED,
  NativeErrorCode.COMMAND_FAILED,
  NativeErrorCode.INVALID_DATA
];

/** 原生/JS 统一的 MOBI 容器 */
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

// 净化前的 MOBI 专有预处理：占位 recindex，并拆掉没有跳转目标的 filepos 锚点。
function prepareMobiBody(body: HTMLElement) {
  for (const node of body.querySelectorAll('*')) {
    if (!node.isConnected) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'img') {
      const recAttr = node.getAttribute('recindex') || node.getAttribute('mediarecindex') || '';
      const recindex = parseInt(recAttr, 10);
      node.removeAttribute('recindex');
      node.removeAttribute('mediarecindex');
      if (Number.isInteger(recindex) && recindex > 0) {
        node.setAttribute('src', `__homura_rec_${recindex}__`);
      }
    } else if (tag === 'a' && !node.getAttribute('href')) {
      // MOBI 内部 filepos 锚点没有可跳转目标，拆掉避免渲染成彩色假链接
      node.replaceWith(...Array.from(node.childNodes));
    }
  }
}

// 净化后的 MOBI 专有后处理：占位串换成 blob URL，其余图片只保留内嵌位图。
// 远程 http(s) 图片在此被丢弃——书内 HTML 不该在打开书籍时偷偷发起外部请求。
// 记录缺失的 recindex 仍保留占位页，维持页码与书里的页序一致。
function resolveMobiImages(body: HTMLElement, imageUrlFor: (recindex: number) => string | null) {
  const dom = body.ownerDocument;
  let missingImages = 0;
  for (const img of body.querySelectorAll('img')) {
    const src = img.getAttribute('src') || '';
    const recindex = src.match(REC_PLACEHOLDER)?.[1];
    const url = recindex
      ? imageUrlFor(Number(recindex))
      : (/^data:image\//i.test(src) && isSafeImageUrl(src) ? src : null);
    if (url) {
      img.setAttribute('src', url);
    } else if (recindex) {
      replaceWithMissingPage(dom, img);
      missingImages++;
    } else {
      img.remove();
    }
  }
  return missingImages;
}

function sanitizeInto(dom: Document, imageUrlFor: (recindex: number) => string | null) {
  if (!dom.body) return 0;
  prepareMobiBody(dom.body);
  sanitizeElement(dom.body);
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
    createImageBlob: (record: MobiImageRecord) => new Blob(
      [buf.subarray(record.start, record.end) as BlobPart],
      { type: record.mime }
    )
  });
}

// Rust 只负责容器与正文，DOM 解析、漫画判定、章节切分和正文净化仍在这里完成。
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

  const { cleaned, parts } = splitMobiParts(rawText as string);
  const docs = parseMobiDocs(parts);
  const isComic = shouldReadMobiAsManga(docs, cdeType);
  const comicPages = isComic ? collectMobiPages(docs) : [];

  let chapters: Array<{ title: string; htmlContent: string }> = [];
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
    chapters = splitChapters(docs, cleaned, title as string, imageUrlFor);
  }

  const isRtl = writingMode === 'rtl' || writingMode.endsWith('-rl')
    || pageProgression === 'rtl' || pageProgression.endsWith('-rl');
  const readingDirection = isRtl ? 'rtl' : 'ltr';

  return {
    title,
    type: pages.length > 0 ? 'manga' : 'novel',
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
    createImageBlob: (record: MobiImageRecord) => file.slice(record.start, record.end, record.mime)
  });
}

// 按字节区间解析大型 MOBI：只读取 PDB 头、Record 0、文本记录、图片魔数与封面，
// 不把整本数百 MB 的漫画图片记录一次读入 WebView 内存。
export async function parseMobiRangeSource(
  source: RangeSource,
  fallbackTitle = 'MOBI',
  blobForSlice?: Blob
) {
  const totalSize = source.size;
  if (!Number.isSafeInteger(totalSize) || totalSize < 90) {
    throw new MobiError('BAD_FILE', '文件过小，不是有效的 MOBI');
  }
  const pdbHeader = await source.read(0, 78);
  const count = readU16(pdbHeader, 76);
  if (count <= 0) throw new MobiError('BAD_FILE', 'MOBI 文件记录表为空');
  const tableEnd = 78 + count * 8;
  if (tableEnd > totalSize) throw new MobiError('BAD_FILE', 'MOBI 记录表超出文件范围');
  const tableBytes = await source.read(78, tableEnd);
  const starts = new Array<number>(count + 1);
  for (let i = 0; i < count; i++) starts[i] = readU32(tableBytes, i * 8);
  starts[count] = totalSize;

  const rec0Start = starts[0];
  const rec0End = Math.min(starts[1] ?? totalSize, totalSize);
  if (rec0Start == null || rec0End - rec0Start < 0x70) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }
  const rec0Bytes = await source.read(rec0Start, rec0End);
  const {
    compression,
    textLength,
    textRecordCount,
    recordSize,
    encoding,
    firstImage,
    exth,
    headerTitle
  } = parseMobiHeaderFromRec0(rec0Bytes);

  let rawText: string | undefined;
  if (compression === 2 && canUseComputeWorker()) {
    const recordRanges: Array<[number, number]> = [];
    let totalCompressedBytes = 0;
    for (let r = 0; r < textRecordCount; r++) {
      const from = starts[r + 1];
      const to = Math.min(starts[r + 2] ?? totalSize, totalSize);
      if (from == null || from >= to || from >= totalSize) break;
      totalCompressedBytes += to - from;
      if (totalCompressedBytes > WORKER_MOBI_RECORD_BUDGET_BYTES) break;
      recordRanges.push([from, to]);
    }
    if (totalCompressedBytes >= WORKER_MOBI_DECOMPRESS_MIN_BYTES
      && totalCompressedBytes <= WORKER_MOBI_RECORD_BUDGET_BYTES) {
      const compressedRecords: Uint8Array[] = [];
      for (const [from, to] of recordRanges) compressedRecords.push(await source.read(from, to));
      // 复制独立缓冲再移交，避免 Worker 崩溃回退主线程时源记录已被 detach。
      const workerRecords = compressedRecords.map((record) => record.slice());
      try {
        rawText = await runComputeTask(
          'decompressMobiRecords',
          {
            records: workerRecords,
            compression,
            recordSize,
            textLength,
            encoding
          },
          { transfer: workerRecords.map((record) => record.buffer) }
        );
      } catch (err) {
        if (err instanceof WorkerTaskError && err.name === 'MobiError') {
          throw new MobiError(err.code || 'BAD_FILE', err.message);
        }
        if (!isWorkerInfraError(err)) throw err;
        rawText = decompressMobiRecordsCore({
          records: compressedRecords,
          compression,
          recordSize,
          textLength,
          encoding
        });
      }
    }
  }

  if (rawText === undefined) {
    const chunks: Uint8Array[] = [];
    let produced = 0;
    for (let r = 0; r < textRecordCount; r++) {
      const from = starts[r + 1];
      const to = Math.min(starts[r + 2] ?? totalSize, totalSize);
      if (from == null || from >= to || from >= totalSize) break;
      const want = Math.min(recordSize, textLength - produced);
      if (want <= 0) break;
      const sliceEnd = compression === 1 ? Math.min(to, from + want) : to;
      if (sliceEnd - from > MAX_MOBI_TEXT_BYTES) break;
      const recBytes = await source.read(from, sliceEnd);
      const out = compression === 1 ? recBytes : decompressPalmDoc(recBytes, want);
      chunks.push(out);
      produced += out.length;
    }
    if (produced === 0) throw new MobiError('BAD_FILE', 'MOBI 正文为空');

    rawText = decodeText(mergeChunks(chunks), encoding);
    if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');
  }

  const imageRecords: MobiImageRecord[] = [];
  const imageRecordsByRecordIndex = new Map<number, MobiImageRecord>();
  const lastImageRecord = Math.min(starts.length - 1, firstImage + MAX_MOBI_IMAGE_SCAN_RECORDS);
  for (let recordIndex = firstImage; recordIndex < lastImageRecord; recordIndex++) {
    const start = starts[recordIndex];
    const end = Math.min(starts[recordIndex + 1] ?? totalSize, totalSize);
    if (start == null || start >= end || end - start < 4) continue;
    const magic = await source.read(start, Math.min(start + 12, end));
    const mime = imageMime(magic);
    if (!mime) continue;
    const record: MobiImageRecord = {
      recindex: recordIndex - firstImage + 1,
      start,
      end,
      mime
    };
    imageRecords.push(record);
    imageRecordsByRecordIndex.set(recordIndex, record);
  }

  const coverIndex = Number.isInteger(exth.coverOffset) ? firstImage + (exth.coverOffset as number) : firstImage;
  const coverRecord = imageRecordsByRecordIndex.get(coverIndex) || imageRecordsByRecordIndex.get(firstImage) || null;
  let coverBlob: Blob | null = null;
  if (coverRecord) {
    if (blobForSlice) {
      coverBlob = blobForSlice.slice(coverRecord.start, coverRecord.end, coverRecord.mime);
    } else if (coverRecord.end - coverRecord.start <= 64 * 1024 * 1024) {
      coverBlob = new Blob([await source.read(coverRecord.start, coverRecord.end) as BlobPart], { type: coverRecord.mime });
    }
  }

  // 非 Blob 场景下，如果正文内嵌了插图（小说模式），仅按需预读被引用的插图记录。
  const preloadedNovelImages = new Map<number, Blob>();
  if (!blobForSlice && imageRecords.length > 0) {
    const { parts } = splitMobiParts(rawText);
    const docs = parseMobiDocs(parts);
    if (!shouldReadMobiAsManga(docs, exth.cdeType || '')) {
      const byRec = new Map(imageRecords.map(record => [record.recindex, record]));
      let loadedBytes = 0;
      const MAX_INLINE_BYTES = 64 * 1024 * 1024;
      for (const doc of docs) {
        if (!doc.body) continue;
        for (const img of doc.body.querySelectorAll('img[recindex]')) {
          const recindex = parseInt(img.getAttribute('recindex') || '', 10);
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

  const title = (exth.title || '').trim() || headerTitle || fallbackTitle;
  return buildMobiBookData({
    title,
    rawText,
    compression,
    encoding,
    cdeType: exth.cdeType || '',
    writingMode: exth.writingMode || '',
    pageProgression: exth.pageProgression || '',
    imageRecords,
    coverBlob,
    pageRangeBase: 0,
    createImageBlob: (record: MobiImageRecord) => (
      blobForSlice
        ? blobForSlice.slice(record.start, record.end, record.mime)
        : (preloadedNovelImages.get(record.start) ?? null)
    )
  });
}

// Tauri 环境优先让 Rust 解 PDB / PalmDOC；大文件与纯浏览器大中文件优先走计算 Worker 或分块 Range 读取。
export async function parseMobiFileData(file: File, fallbackTitle = 'MOBI') {
  const fileSize = typeof file.size === 'number' ? file.size : 0;
  if (
    canUseComputeWorker()
    && (fileSize > NATIVE_MOBI_MAX_BYTES || (!canUseNativeBridge() && fileSize >= WORKER_MOBI_MIN_BYTES))
  ) {
    try {
      const container = await runComputeTask('parseMobiContainer', { blob: file, fallbackTitle });
      return buildMobiDataFromNative(container, file, fallbackTitle);
    } catch (err) {
      if (err instanceof WorkerTaskError && err.name === 'MobiError') {
        throw new MobiError(err.code || 'BAD_FILE', err.message);
      }
      if (!isWorkerInfraError(err)) throw err;
    }
  }

  if (typeof file.size === 'number' && file.size > NATIVE_MOBI_MAX_BYTES && typeof file.slice === 'function') {
    const size = file.size;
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
  const bytes = new Uint8Array(await file.arrayBuffer());
  const fallback = () => parseMobiBuffer(bytes, fallbackTitle);
  if (bytes.length === 0 || bytes.length > NATIVE_MOBI_MAX_BYTES || !canUseNativeBridge()) {
    return fallback();
  }

  const payload = bytesToBase64(bytes);
  if (payload === null) return fallback();

  const container = await runNativeWithFallback({
    feature: 'mobi',
    command: 'parse_mobi_container',
    args: { bytesBase64: payload, fallbackTitle },
    fallback: () => null,
    fallbackOn: MOBI_NATIVE_FALLBACK_CODES
  });
  if (!container) return fallback();

  try {
    return buildMobiDataFromNative(container, file, fallbackTitle);
  } catch (err) {
    console.warn('[HOMURA] MOBI 原生解析结果不可用，回退 JS', err);
    return fallback();
  }
}

function splitMobiParts(rawText: string) {
  // 去掉 <head>/<guide> 引导信息，只留正文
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
    imageCount += doc.body.querySelectorAll('img[recindex], img[mediarecindex]').length;
  }
  if (imageCount < MOBI_MIN_MANGA_IMAGES) return false;
  if (maxDocTextChars >= 600 || totalTextChars >= 2000) return false;
  return textPages / docs.length <= MOBI_TEXT_PAGE_RATIO_LIMIT;
}

function collectMobiPages(docs: Document[]) {
  const pages: Array<{ recindex: number; alt: string }> = [];
  for (const doc of docs) {
    if (!doc.body) continue;
    for (const img of doc.body.querySelectorAll('img[recindex], img[mediarecindex]')) {
      const recindex = parseInt(img.getAttribute('recindex') || img.getAttribute('mediarecindex') || '', 10);
      if (!Number.isInteger(recindex) || recindex <= 0) continue;
      pages.push({
        recindex,
        alt: (img.getAttribute('alt') || '').replace(/\s+/g, ' ').trim()
      });
    }
  }
  return pages;
}

function splitChapters(docs: Document[], cleaned: string, bookTitle: string, imageUrlFor: (recindex: number) => string | null) {
  const chapters: Array<{ title: string; htmlContent: string }> = [];
  let missingImages = 0;
  docs.forEach((doc, index) => {
    if (!doc.body) return;
    const title = pickChapterTitle(doc.body, bookTitle, index);
    missingImages += sanitizeInto(doc, imageUrlFor);
    const html = (doc.body.innerHTML || '').trim();
    const hasText = !!doc.body.textContent.replace(/\s+/g, '').length;
    const hasImage = !!doc.body.querySelector('img, svg, image, figure.mobi-missing-page');
    if (!html || (!hasText && !hasImage)) return;
    chapters.push({
      title,
      htmlContent: html
    });
  });

  if (missingImages > 0) {
    console.warn(`[HOMURA] MOBI 有 ${missingImages} 张图片记录缺失或损坏，已保留占位页以维持页码`);
  }

  if (chapters.length === 0) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(cleaned, 'text/html');
    sanitizeInto(doc, imageUrlFor);
    chapters.push({
      title: bookTitle,
      htmlContent: (doc.body && doc.body.innerHTML) || '<p>（无法解析该 MOBI 的正文）</p>'
    });
  }
  return chapters;
}
