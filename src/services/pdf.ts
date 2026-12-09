/* ============================================================================
   HOMURA · PDF 渲染
   ----------------------------------------------------------------------------
   PDF 版式固定，不能像 EPUB 那样重排；这里把每一页按需渲染成位图，
   交给现有漫画管道（pageItems）显示，书架 / 翻页 / 条漫 / 进度全部复用。
   pdf.js 体积较大，首次导入或恢复 PDF 时才动态加载；渲染出的页面位图
   走 LRU 缓存，避免来回翻页把内存吃满。
   ========================================================================== */

import type { PdfPageItem } from '../types.ts';
import {
  canUseThumbWorker,
  isWorkerInfraError,
  runBitmapEncodeTask
} from './computeWorkerClient.ts';
import { isAndroid } from './platform.ts';
import { setPageItemUrl } from './pagination.ts';
import { createPriorityQueue, type PriorityQueue, type TaskPriority } from './priorityQueue.ts';
import PdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';

// 正文页桌面按 1600px 宽渲染；Android WebView 画布与显存更紧，收窄到 1120px 降低 OOM 风险
const RENDER_TARGET_WIDTH = isAndroid ? 1120 : 1600;
// 封面只用于书架卡片，小一点，避免存档里多塞一张大图
const COVER_TARGET_WIDTH = 900;
// 超小页面（如单格漫画）不无限放大，2.5 倍足够
const MAX_UPSCALE = 2.5;
// 超大/超长页面限制画布边长与总像素，避免触发浏览器 Canvas 上限导致 toBlob 返回 null
const MAX_CANVAS_EDGE = isAndroid ? 3072 : 4096;
const MAX_CANVAS_PIXELS = isAndroid ? 8 * 1024 * 1024 : 16 * 1024 * 1024;
// 超过该体积的本地 File / Blob 改用 Range 分块读取，避免整本读入 ArrayBuffer 触发 OOM
export const LOCAL_RANGE_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const LOCAL_RANGE_CHUNK_SIZE = 256 * 1024;
// 缓存上限按页数算：桌面 24 页，Android 端控制在 12 页避免 WebView 位图堆积
const MAX_CACHED_PAGES = isAndroid ? 12 : 24;

/** pdf.js 文档的最小结构 */
export interface PdfDocLike {
  numPages?: number;
  getPage(pageNumber: number): Promise<{
    getViewport(params: { scale: number }): { width: number; height: number };
    render(params: { canvasContext: CanvasRenderingContext2D; viewport: unknown }): { promise: Promise<void> };
    cleanup(): void;
  }>;
  getOutline?(): Promise<unknown[] | null>;
  getDestination?(id: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
  destroy?(): Promise<void>;
  loadingTask?: { destroy?(): Promise<void> };
}

/** 支持全量或切片读取的本地文件结构 */
interface PdfFileLike {
  size?: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  slice?(start?: number, end?: number): Blob;
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist/legacy/build/pdf.mjs')> | null = null;

function loadPdfjs() {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs').then(mod => {
      mod.GlobalWorkerOptions.workerSrc = PdfWorkerUrl;
      return mod;
    }).catch(err => {
      pdfjsPromise = null;
      throw err;
    });
  }
  return pdfjsPromise;
}

export function preloadPdfjs(): void {
  if (pdfjsPromise || typeof window === 'undefined') return;
  void loadPdfjs().catch(() => {});
}

// ---- 渲染位图缓存：超出上限时释放最久未用过的页 ----

const renderedUrls: { document: PdfDocLike; pageItem: PdfPageItem; url: string }[] = [];

function rememberRenderedUrl(document: PdfDocLike, pageItem: PdfPageItem, url: string) {
  // 先清理已被外部回收（releaseDistantPageUrls / releaseBookPageUrls）的陈旧记录，避免误淘汰仍在显示的页
  for (let i = renderedUrls.length - 1; i >= 0; i--) {
    const entry = renderedUrls[i];
    if (entry.pageItem.url !== entry.url || entry.url === url) {
      renderedUrls.splice(i, 1);
    }
  }
  renderedUrls.push({ document, pageItem, url });
  while (renderedUrls.length > MAX_CACHED_PAGES) {
    const evicted = renderedUrls.shift()!;
    if (evicted.pageItem.url === evicted.url) {
      URL.revokeObjectURL(evicted.url);
      setPageItemUrl(evicted.pageItem, '');
    }
  }
}

export function clampPdfRenderScale(baseWidth: number, baseHeight: number, targetWidth: number): number {
  const safeWidth = Number.isFinite(baseWidth) && baseWidth > 0 ? baseWidth : 1;
  const safeHeight = Number.isFinite(baseHeight) && baseHeight > 0 ? baseHeight : 1;
  let scale = Math.min(targetWidth / safeWidth, MAX_UPSCALE);
  if (!Number.isFinite(scale) || scale <= 0) scale = 1;
  const edgeLimit = Math.min(MAX_CANVAS_EDGE / safeWidth, MAX_CANVAS_EDGE / safeHeight);
  const pixelLimit = Math.sqrt(MAX_CANVAS_PIXELS / (safeWidth * safeHeight));
  return Math.max(0.05, Math.min(scale, edgeLimit, pixelLimit));
}

const pdfRenderQueues = new WeakMap<PdfDocLike, PriorityQueue>();

function getPdfRenderQueue(pdfDoc: PdfDocLike): PriorityQueue {
  let queue = pdfRenderQueues.get(pdfDoc);
  if (!queue) {
    queue = createPriorityQueue();
    pdfRenderQueues.set(pdfDoc, queue);
  }
  return queue;
}

async function encodeRenderedCanvasToJpeg(canvas: HTMLCanvasElement): Promise<Blob> {
  if (canUseThumbWorker() && typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(canvas);
      return await runBitmapEncodeTask(
        { bitmap, mimeType: 'image/jpeg', quality: 0.92 },
        { transfer: [bitmap] }
      );
    } catch (err) {
      try {
        bitmap?.close?.();
      } catch {
        // 忽略已转移或已关闭位图的清理异常
      }
      const shouldFallback = bitmap === null
        || isWorkerInfraError(err)
        || (err instanceof Error && /unavailable/i.test(err.message));
      if (!shouldFallback) {
        throw err;
      }
    }
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
  if (!blob) throw new Error('页面位图生成失败');
  return blob;
}

async function renderPageBlob(
  pdfDoc: PdfDocLike,
  pageIndex: number,
  targetWidth: number,
  priority: TaskPriority = 'high'
): Promise<Blob> {
  const renderImpl = async () => {
    const page = await pdfDoc.getPage(pageIndex + 1);
    const canvas = document.createElement('canvas');
    try {
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = clampPdfRenderScale(baseViewport.width, baseViewport.height, targetWidth);
      const viewport = page.getViewport({ scale });

      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d', { alpha: false });
      if (!ctx) throw new Error('无法创建页面渲染上下文');
      // 深色主题下 PDF 也保持纸面白底，与真实版面一致
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({ canvasContext: ctx, viewport }).promise;
      return await encodeRenderedCanvasToJpeg(canvas);
    } finally {
      page.cleanup();
      canvas.width = 0;
      canvas.height = 0;
    }
  };
  return isAndroid
    ? getPdfRenderQueue(pdfDoc).enqueue(renderImpl, priority, pageIndex)
    : renderImpl();
}

// ---- 对外接口 ----

const pdfDisposers = new WeakMap<PdfDocLike, () => Promise<void>>();

export async function destroyPdfDocument(pdfDoc: unknown): Promise<void> {
  const doc = pdfDoc as PdfDocLike | null | undefined;
  if (!doc) return;
  for (let i = renderedUrls.length - 1; i >= 0; i--) {
    if (renderedUrls[i].document === doc) renderedUrls.splice(i, 1);
  }
  const dispose = pdfDisposers.get(doc);
  if (dispose) await dispose();
  else if (typeof doc.loadingTask?.destroy === 'function') await doc.loadingTask.destroy();
  else if (typeof doc.destroy === 'function') await doc.destroy();
}

async function waitForPdfDocument<T>(task: { promise: Promise<T> }, signal?: AbortSignal) {
  if (!signal) return await task.promise;
  let cancel: () => void = () => {};
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(new DOMException('阅读已取消', 'AbortError'));
  });
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) cancel();
  try {
    return await Promise.race([task.promise, cancelled]);
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

async function openPdfTask(
  task: { promise: Promise<unknown>; destroy(): Promise<void> },
  signal?: AbortSignal
) {
  let destruction: Promise<void> | undefined;
  const abort = () => { void destroy().catch(() => {}); };
  const destroy = () => {
    signal?.removeEventListener('abort', abort);
    return destruction ??= task.destroy();
  };
  try {
    const document = await waitForPdfDocument(task, signal) as PdfDocLike & { numPages: number };
    if (signal?.aborted) throw new DOMException('阅读已取消', 'AbortError');
    pdfDisposers.set(document, destroy);
    signal?.addEventListener('abort', abort, { once: true });
    return { document, destroy };
  } catch (error) {
    await destroy().catch(() => {});
    throw error;
  }
}

// 大文件用 File.slice 按区间读取，避免整本读入 ArrayBuffer。
export async function openPdfDocument(file: PdfFileLike, signal?: AbortSignal): Promise<PdfDocLike> {
  const pdfjs = (await loadPdfjs())!;
  const size = Number(file.size);
  if (Number.isSafeInteger(size) && size > LOCAL_RANGE_THRESHOLD_BYTES && typeof file.slice === 'function') {
    const sliceFn = file.slice.bind(file);
    const opened = await openRemotePdfDocument({
      size,
      async read(start: number, end: number) {
        const safeStart = Math.max(0, start);
        const safeEnd = Math.min(size, end);
        if (safeStart >= safeEnd) return new Uint8Array(0);
        return new Uint8Array(await sliceFn(safeStart, safeEnd).arrayBuffer());
      }
    }, LOCAL_RANGE_CHUNK_SIZE, signal);
    return opened.document;
  }

  const data = await file.arrayBuffer();
  if (signal?.aborted) throw new DOMException('阅读已取消', 'AbortError');
  // CMap / 标准字体 / wasm 解码器由 vite-static-copy 放在 dist/pdfjs 下：
  // 缺了它们，CJK 非嵌入字体和 JPX/JBIG2 扫描页都会渲染成空白
  const assetBase = new URL('pdfjs/', document.baseURI).href;
  const task = pdfjs.getDocument({
    data,
    // 关掉 eval 渲染路径，降低恶意 PDF 注入脚本的风险
    isEvalSupported: false,
    cMapUrl: assetBase + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: assetBase + 'standard_fonts/',
    wasmUrl: assetBase + 'wasm/',
    iccUrl: assetBase + 'iccs/'
  } as Parameters<typeof pdfjs.getDocument>[0]);
  return (await openPdfTask(task, signal)).document;
}

// Range 传输由 WebDAV 客户端或本地分块读取器提供；禁用自动取全书和后台连续下载。
export async function openRemotePdfDocument(source: import('./webdavBooks.ts').RangeSource, chunkSize = 128 * 1024, signal?: AbortSignal) {
  let task: ReturnType<typeof import('pdfjs-dist/legacy/build/pdf.mjs')['getDocument']> | undefined;
  let destruction: Promise<void> | undefined;
  const destroy = () => destruction ??= Promise.resolve().then(async () => {
    try {
      await task?.destroy();
    } finally {
      await source.close?.();
    }
  });
  let rejectRangeFailure!: (reason: unknown) => void;
  const rangeFailure = new Promise<never>((_, reject) => { rejectRangeFailure = reject; });
  const stopped = () => signal?.aborted || source.closed || Boolean(destruction);
  const readRangeWithRetry = async (start: number, end: number): Promise<Uint8Array> => {
    const read = async () => {
      const bytes = await source.read(start, end);
      if (bytes.byteLength !== end - start) throw new Error('PDF 分块读取不完整');
      return bytes;
    };
    try {
      return await read();
    } catch (err) {
      if (stopped()) throw err;
      await new Promise(resolve => setTimeout(resolve, 60));
      if (stopped()) throw err;
      return await read();
    }
  };
  try {
    const pdfjs = await loadPdfjs();
    const assetBase = new URL('pdfjs/', document.baseURI).href;
    class RemoteTransport extends pdfjs.PDFDataRangeTransport {
      requestDataRange(begin: number, end: number) {
        if (signal?.aborted || destruction) return;
        const safeEnd = Math.min(source.size, end);
        void readRangeWithRetry(begin, safeEnd).then(bytes => {
          if (!signal?.aborted && !destruction) this.onDataRange(begin, bytes);
        }).catch(err => {
          if (signal?.aborted || destruction) return;
          rejectRangeFailure(err);
          void destroy().catch(() => {});
        });
      }
    }
    const transport = new RemoteTransport(source.size, new Uint8Array(), false);
    task = pdfjs.getDocument({
      range: transport, rangeChunkSize: chunkSize,
      disableAutoFetch: true, disableStream: true, isEvalSupported: false,
      cMapUrl: assetBase + 'cmaps/', cMapPacked: true,
      standardFontDataUrl: assetBase + 'standard_fonts/', wasmUrl: assetBase + 'wasm/', iccUrl: assetBase + 'iccs/'
    } as Parameters<typeof pdfjs.getDocument>[0]);
    return await openPdfTask({ promise: Promise.race([task.promise, rangeFailure]), destroy }, signal);
  } catch (err) {
    await destroy().catch(() => {});
    throw err;
  }
}

// 生成漫画管道可用的 pageItems：每项自带 render()，首次显示时才真正渲染
export function createPdfPageItems(pdfDoc: PdfDocLike, pageCount: number): PdfPageItem[] {
  const items: PdfPageItem[] = [];
  for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
    const item: PdfPageItem = { render: async () => '', pdfPageIndex: pageIndex };
    item.promoteRender = () => {
      if (isAndroid) pdfRenderQueues.get(pdfDoc)?.promote(pageIndex);
    };
    item.render = async (options?: { priority?: TaskPriority }) => {
      if (item.signal?.aborted) return '';
      try {
        const blob = await renderPageBlob(pdfDoc, pageIndex, RENDER_TARGET_WIDTH, options?.priority ?? 'high');
        if (item.signal?.aborted) return '';
        const url = URL.createObjectURL(blob as Blob);
        rememberRenderedUrl(pdfDoc, item, url);
        return url;
      } catch (err) {
        if (!item.signal?.aborted) console.error('[HOMURA] PDF 页面渲染失败', pageIndex, err);
        return '';
      }
    };
    items.push(item);
  }
  return items;
}

// 封面取第一页的缩略渲染，返回值由调用方转成 Blob URL
export function renderPdfCoverBlob(pdfDoc: PdfDocLike): Promise<Blob> {
  return renderPageBlob(pdfDoc, 0, COVER_TARGET_WIDTH);
}
