/* ============================================================================
   HOMURA · 格式解析
   ----------------------------------------------------------------------------
   EPUB / CBZ / ZIP / TXT / Markdown / PDF 的懒加载解析，统一输出书架可用的
   书籍对象；以及把散装图片按文件夹分组生成漫画书的 buildImageFolderBooks。
   ========================================================================== */

import type { Book } from '../types.ts';
import { NATIVE_TEXT_MAX_BYTES, decodeTxtBytesAsync } from './textEncoding.ts';
import { splitTxtChapters } from './txtParserCore.ts';
import { resolveMarkdownChapters, splitMarkdownChapters } from './markdown.ts';
import {
  MobiError,
  parseMobiFileData,
  parseMobiFileMetadata,
  parseMobiRangeMetadata,
  parseMobiRangeSource
} from './mobi.ts';
import { NativeErrorCode, canUseNativeBridge } from './nativeRuntime.ts';
import { canUseComputeWorker, isWorkerInfraError, runComputeTask } from './computeWorkerClient.ts';
import type { RangeSource } from './webdavBooks.ts';
import { openPdfDocument, createPdfPageItems, renderPdfCoverBlob, destroyPdfDocument } from './pdf.ts';
import { parseEpubFile } from './epubParser.ts';
import {
  clearNativeArchiveBookCache,
  closeNativeArchive
} from './nativeArchive.ts';
import { removeNativeBookDir } from './nativeStorage.ts';

export { parseCbzFileLazy, parseCbzNativeArchive } from './cbzParser.ts';
export { parseChmFileLazy, parseChmNativeArchive } from './chmParser.ts';

// 同名书被跳过时还未入架，及时释放解析阶段创建的位图 URL 与 PDF worker。
export async function discardParsedBook(book: Book) {
  const urls = new Set<unknown>([book.cover, ...((book.resourceUrls as unknown[]) || []), ...((book.pageItems as unknown[]) || []).map((item) => (item as { url?: unknown }).url)]);
  for (const url of urls) {
    if (typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  if (book.nativeArchiveId) {
    await closeNativeArchive(book.nativeArchiveId).catch(() => {});
    await clearNativeArchiveBookCache(book.nativeArchiveId).catch(() => {});
  }
  if (book.nativeArchiveStaged) {
    await removeNativeBookDir(book.id).catch(() => {});
  }
  try {
    await book.sourceDispose?.();
  } catch (err) {
    console.warn('[HOMURA] 释放跳过的来源会话失败', err);
  } finally {
    book.sourceDispose = null;
  }
  try {
    await destroyPdfDocument(book.pdfDoc);
  } catch (err) {
    console.warn('[HOMURA] 释放跳过的 PDF 失败', err);
  }
}

// ---- EPUB 解析：章节正文 + 图片型 EPUB 自动转漫画 ----
// ---- CBZ / ZIP 解析：压缩包内图片按自然序排列 ----
// ---- TXT / Markdown 解析：按章节标题切分 ----

export async function parseEpubFileLazy(file: File, options: Record<string, unknown> = {}) {
  try {
    return await parseEpubFile(file, options);
  } catch (err) {
    console.error(err);
    return null;
  }
}

// ---- PDF：每页按需渲染成位图，直接复用漫画渲染管道 ----

export async function parsePdfFileLazy(
  file: File,
  options?: AbortSignal | { signal?: AbortSignal; metadataOnly?: boolean }
) {
  const isSignal = !!options && ((typeof AbortSignal !== 'undefined' && options instanceof AbortSignal) || 'aborted' in options);
  const signal = isSignal ? (options as AbortSignal) : options?.signal;
  const metadataOnly = !isSignal && options?.metadataOnly === true;
  let pdfDoc: Awaited<ReturnType<typeof openPdfDocument>> | null = null;
  let coverUrl: string | null = null;
  try {
    pdfDoc = await openPdfDocument(file, signal);
    const pageCount = pdfDoc.numPages || 0;
    if (pageCount === 0) throw new Error('PDF 中没有可显示的页面');

    let coverBlob: Blob | null = null;
    if (!metadataOnly) {
      coverBlob = await renderPdfCoverBlob(pdfDoc);
      coverUrl = URL.createObjectURL(coverBlob);
    }

    return {
      id: 'pdf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      type: 'manga',
      format: 'pdf',
      title: file.name.replace(/\.pdf$/i, ''),
      cover: coverUrl,
      coverBlob: coverBlob,
      pdfDoc: pdfDoc,
      outline: null,
      pageItems: createPdfPageItems(pdfDoc, pageCount),
      pageCount: pageCount
    };
  } catch (err) {
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    if (pdfDoc) await destroyPdfDocument(pdfDoc).catch(() => {});
    if (!signal?.aborted) console.error(err);
    return null;
  }
}

const TXT_WORKER_SPLIT_MIN_CHARS = 128 * 1024;
const MD_WORKER_SPLIT_MIN_CHARS = 64 * 1024;

export async function parseTxtFile(txtFile: File) {
  try {
    const title = txtFile.name.replace(/\.[^.]+$/, '');
    let chapters: Array<{ title: string; htmlContent: string }>;

    if (canUseComputeWorker() && (!canUseNativeBridge() || txtFile.size > NATIVE_TEXT_MAX_BYTES)) {
      try {
        ({ chapters } = await runComputeTask('parseTxt', { blob: txtFile, title }));
      } catch (err) {
        if (!isWorkerInfraError(err)) throw err;
        const rawText = await decodeTxtBytesAsync(await txtFile.arrayBuffer());
        chapters = splitTxtChapters(rawText, title);
      }
    } else {
      const rawText = await decodeTxtBytesAsync(await txtFile.arrayBuffer());
      if (canUseComputeWorker() && rawText.length >= TXT_WORKER_SPLIT_MIN_CHARS) {
        try {
          ({ chapters } = await runComputeTask('splitTxt', { rawText, title }));
        } catch (err) {
          if (!isWorkerInfraError(err)) throw err;
          chapters = splitTxtChapters(rawText, title);
        }
      } else {
        chapters = splitTxtChapters(rawText, title);
      }
    }

    return {
      id: 'txt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      type: 'novel',
      format: 'txt',
      title,
      cover: null,
      coverBlob: null,
      chapters,
      pageCount: chapters.length
    };
  } catch (err) {
    console.warn('[HOMURA] TXT 文件读取失败', err);
    return null;
  }
}

// ---- Markdown：按一/二级标题切章，正文交给 marked 转 HTML ----

export async function parseMarkdownFile(mdFile: File) {
  try {
    const title = mdFile.name.replace(/\.[^.]+$/, '');
    let chapters: Array<{ title: string; htmlContent: string }>;

    if (canUseComputeWorker() && (!canUseNativeBridge() || mdFile.size > NATIVE_TEXT_MAX_BYTES)) {
      try {
        const draft = await runComputeTask('parseMarkdownBlob', { blob: mdFile });
        chapters = resolveMarkdownChapters(draft.chapters, title);
      } catch (err) {
        if (!isWorkerInfraError(err)) throw err;
        const rawText = (await decodeTxtBytesAsync(await mdFile.arrayBuffer())).replace(/\r\n?/g, '\n');
        chapters = splitMarkdownChapters(rawText, title);
      }
    } else {
      const rawText = (await decodeTxtBytesAsync(await mdFile.arrayBuffer())).replace(/\r\n?/g, '\n');
      if (canUseComputeWorker() && rawText.length >= MD_WORKER_SPLIT_MIN_CHARS) {
        try {
          const draft = await runComputeTask('parseMarkdown', { source: rawText });
          chapters = resolveMarkdownChapters(draft.chapters, title);
        } catch (err) {
          if (!isWorkerInfraError(err)) throw err;
          chapters = splitMarkdownChapters(rawText, title);
        }
      } else {
        chapters = splitMarkdownChapters(rawText, title);
      }
    }

    return {
      id: 'md_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      type: 'novel',
      format: 'markdown',
      title: title,
      cover: null,
      coverBlob: null,
      chapters: chapters,
      pageCount: chapters.length
    };
  } catch (err) {
    console.warn('[HOMURA] Markdown 文件读取失败', err);
    return null;
  }
}

// ---- MOBI / AZW3 (KF8)：PalmDOC 解压 + 正文净化，输出小说或漫画管道 ----

const MOBI_LIKE_EXT_RE = /\.(mobi|prc|azw|azw3|kf8)$/i;
const AZW3_EXT_RE = /\.(azw3|kf8)$/i;

function resolveMobiFormat(fileName: string): 'azw3' | 'mobi' {
  return AZW3_EXT_RE.test(fileName) ? 'azw3' : 'mobi';
}

export async function parseMobiRangeLazy(
  source: RangeSource,
  fileName: string,
  options?: { metadataOnly?: boolean }
) {
  try {
    const format = resolveMobiFormat(fileName);
    const fallbackTitle = fileName.replace(MOBI_LIKE_EXT_RE, '');
    if (options?.metadataOnly) {
      const meta = await parseMobiRangeMetadata(source, fallbackTitle);
      const coverUrl = meta.coverBlob ? URL.createObjectURL(meta.coverBlob) : null;
      return {
        id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: meta.type,
        format,
        title: meta.title,
        cover: coverUrl,
        coverBlob: meta.coverBlob,
        chapters: [],
        pageItems: [],
        pageCount: meta.pageCount,
        readingDirection: meta.readingDirection,
        resourceUrls: []
      };
    }
    const data = await parseMobiRangeSource(source, fallbackTitle);
    let coverBlob = data.coverBlob;
    if (!coverBlob && data.type === 'manga') {
      const first = data.pages.find(page => page.start != null && page.end != null);
      if (first && first.start != null && first.end != null) {
        coverBlob = new Blob([await source.read(first.start, first.end) as BlobPart], { type: first.mime || '' });
      }
    }
    const coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;

    if (data.type === 'manga' && data.pages.length > 0) {
      const pageItems = data.pages.map(page => ({
        zipEntry: page.start != null && page.end != null
          ? {
            async: async () => new Blob(
              [await source.read(page.start as number, page.end as number) as BlobPart],
              { type: page.mime || '' }
            )
          }
          : null,
        alt: page.alt || '',
        url: null
      }));
      return {
        id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'manga',
        format,
        title: data.title,
        cover: coverUrl,
        coverBlob,
        pageItems,
        pageCount: pageItems.length,
        readingDirection: data.readingDirection,
        resourceUrls: []
      };
    }

    return {
      id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'novel',
      format,
      title: data.title,
      cover: coverUrl,
      coverBlob,
      chapters: data.chapters,
      ...(data.epubStyleSheets && Object.keys(data.epubStyleSheets).length > 0 ? { epubStyleSheets: data.epubStyleSheets } : {}),
      resourceUrls: data.resourceUrls,
      pageCount: data.chapters.length
    };
  } catch (err) {
    console.error(err);
    return null;
  }
}

export async function parseMobiNativeMetadataLazy(
  nativePath: string,
  fileName: string,
  coverMaxEdge?: number
) {
  try {
    const format = resolveMobiFormat(fileName);
    const fallbackTitle = fileName.replace(MOBI_LIKE_EXT_RE, '');
    const meta = await parseMobiFileMetadata(nativePath, fallbackTitle, coverMaxEdge);
    if (!meta) return null;
    const coverUrl = meta.coverBlob ? URL.createObjectURL(meta.coverBlob) : null;
    return {
      id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: meta.type,
      format,
      title: meta.title,
      cover: coverUrl,
      coverBlob: meta.coverBlob,
      ...(meta.coverIsThumb ? { coverIsThumb: true } : {}),
      chapters: [],
      pageItems: [],
      pageCount: meta.pageCount,
      readingDirection: meta.readingDirection,
      resourceUrls: []
    };
  } catch (err: unknown) {
    const code = (err as { code?: unknown })?.code;
    if (
      err instanceof MobiError
      || code === NativeErrorCode.SECURITY_LIMIT
      || code === NativeErrorCode.LIMIT_EXCEEDED
    ) {
      throw err;
    }
    console.warn('[HOMURA] 原生 MOBI 轻量解析失败，尝试分块回退', err);
    return null;
  }
}

export async function parseMobiFileLazy(file: File, options?: { metadataOnly?: boolean }) {
  try {
    const format = resolveMobiFormat(file.name);
    const fallbackTitle = file.name.replace(MOBI_LIKE_EXT_RE, '');
    const data = await parseMobiFileData(file, fallbackTitle, options);
    if (options?.metadataOnly) {
      const coverUrl = data.coverBlob ? URL.createObjectURL(data.coverBlob) : null;
      return {
        id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: data.type,
        format,
        title: data.title,
        cover: coverUrl,
        coverBlob: data.coverBlob,
        chapters: [],
        pageItems: [],
        pageCount: 'pageCount' in data ? data.pageCount : 1,
        readingDirection: data.readingDirection,
        resourceUrls: []
      };
    }
    let coverBlob = data.coverBlob;
    if (!coverBlob && data.type === 'manga') {
      const first = data.pages.find(page => page.start != null);
      if (first && first.start != null && first.end != null) coverBlob = file.slice(first.start, first.end, first.mime || '');
    }
    const coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;

    if (data.type === 'manga' && data.pages.length > 0) {
      const pageItems = data.pages.map(page => ({
        mobiFile: file,
        mobiRange: page.start == null ? null : [page.start, page.end],
        mobiMime: page.mime || '',
        alt: page.alt || '',
        url: null
      }));
      return {
        id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type: 'manga',
        format,
        title: data.title,
        cover: coverUrl,
        coverBlob,
        pageItems,
        pageCount: pageItems.length,
        readingDirection: data.readingDirection,
        resourceUrls: []
      };
    }

    return {
      id: `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      type: 'novel',
      format,
      title: data.title,
      cover: coverUrl,
      coverBlob,
      chapters: data.chapters,
      ...(data.epubStyleSheets && Object.keys(data.epubStyleSheets).length > 0 ? { epubStyleSheets: data.epubStyleSheets } : {}),
      resourceUrls: data.resourceUrls,
      pageCount: data.chapters.length
    };
  } catch (err) {
    console.error(err);
    return null;
  }
}

// macOS 打包/压缩留下的元数据目录，里面的 “图片” 不是真正的页面。
// 拖拽目录、文件夹句柄和旧存档都从这里进，必须在分组前统一滤掉。
export function isJunkImagePath(path: unknown) {
  return String(path || '')
    .split(/[\\/]/)
    .some(segment => segment === '__MACOSX' || segment === '.DS_Store' || segment.startsWith('._'));
}

// 把散装图片按所在文件夹分组，每组生成一本书
/** 散装图片文件（File 及导入链路附加的相对路径字段） */
interface EpubImageFile extends Blob {
  name: string;
  webkitRelativePath?: string;
  customRelativePath?: string;
}

export function buildImageFolderBooks(imgFiles: EpubImageFile[]) {
  if (!imgFiles || imgFiles.length === 0) return [];
  const folderGroups = new Map<string, { folderName: string; files: EpubImageFile[] }>();
  imgFiles.forEach((f) => {
    const rel = f.customRelativePath || f.webkitRelativePath || '';
    if (isJunkImagePath(rel)) return;
    const parts = rel.split('/').filter(Boolean);
    let groupName = '本地漫画图集';
    if (parts.length >= 2) {
      groupName = parts[parts.length - 2];
    } else if (imgFiles.length === 1) {
      groupName = f.name.replace(/\.[^.]+$/, '');
    }
    const folderPath = parts.length >= 2 ? parts.slice(0, -1).join('/') : groupName;
    if (!folderGroups.has(folderPath)) folderGroups.set(folderPath, { folderName: groupName, files: [] });
    folderGroups.get(folderPath)!.files.push(f);
  });

  return [...folderGroups.values()].map(({ folderName, files: groupImgs }) => {
    groupImgs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const coverBlob = typeof Blob !== 'undefined' && groupImgs[0] instanceof Blob
      ? groupImgs[0]
      : null;
    const firstCoverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;
    const pageItems = groupImgs.map((fileObj, idx) => ({
      file: fileObj,
      url: idx === 0 ? firstCoverUrl : null
    }));
    return {
      folderName,
      files: groupImgs,
      book: {
        id: 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        type: 'manga',
        format: 'images',
        title: folderName,
        cover: firstCoverUrl,
        coverBlob,
        pageItems: pageItems,
        pageCount: pageItems.length
      }
    };
  });
}
