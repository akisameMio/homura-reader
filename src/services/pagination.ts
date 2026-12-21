/* ============================================================================
   HOMURA · 页面资源与小说分页
   ----------------------------------------------------------------------------
   按需生成图片 URL、解码图片，并把长章节按当前窗口与字号切成整屏书页。
   智能分页的测量器 DOM 由调用方注入（App.vue 的 #novelPaginationMeasurer）。
   ========================================================================== */

import { escapeHtml } from './utils.ts';
import { clearOriginalImageSource, rememberOriginalImageSource } from './imageUpscaler.ts';
import { resolveProseStyle, resolveReaderMetrics } from './readerLayout.ts';
import { hasArchiveSource, readArchiveBlobByPath, readArchivePageBlob } from './archiveAccess.ts';
import { ensureNativePageAsset, shouldFallbackNativeArchive } from './nativeArchive.ts';
import { isAndroid } from './platform.ts';
import { createEpubColumnPaginator, shouldUseEpubColumns } from './epubColumns.ts';
import { protectInlineFootnoteMarkers, protectInlineFootnoteMarkersHtml } from './epubFootnotes.ts';
import { isIgnorableInlineAnchor, isTocLinkNode, normalizeInlineLinkLists } from './sanitize.ts';
import type { Book, ChapterItem, ReaderPage, ReaderLayoutConfig } from '../types.ts';

// asset 协议不可用（旧包 / 配置缺失）时整本书回退 Blob，避免每页都试一次
/** 漫画页对象（pageItems 元素）：自带原文件索引、URL 生命周期等运行时字段 */
export interface MangaPageItem {
  url?: string;
  file?: Blob;
  mobiFile?: Blob;
  mobiRange?: [number, number] | null;
  mobiMime?: string;
  nativeArchiveId?: string | null;
  nativeArchiveMode?: string;
  nativeIndex?: number;
  zipEntry?: unknown;
  render?: (options?: { priority?: 'high' | 'low' }) => Promise<unknown>;
  promoteRender?: () => void;
  imageWidth?: number;
  imageHeight?: number;
  urlIsAsset?: boolean;
  nativeAssetUnavailable?: boolean;
  assetTask?: Promise<{ url?: string } | null> | null;
  archiveTask?: Promise<string> | null;
  renderTask?: Promise<unknown> | null;
  signal?: AbortSignal;
  [key: string]: unknown;
}

/** 图片 URL 解码/并发缓存挂在书本对象上的运行时字段 */
interface BookImageCache {
  epubImageDecodes?: Map<string, Promise<{ width: number; height: number } | null>>;
  epubImageDecodeSlots?: { active: number; waiters: Array<() => void> };
  epubImageUrls?: Map<string, Promise<string | null>>;
  resourceUrls?: unknown[];
}

/** 分页器对外接口 */
export interface NovelPaginatorBase {
  complete: boolean;
  cacheKey: string;
  totalChapters: number;
  pages?: NovelPageEntry[];
  hasPaginatedChapter(chapterIndex: number): boolean;
  paginateChapter(chapterIndex: number): NovelChapterPage[] | void;
  paginateChapterSteps(chapterIndex: number): Generator<void, NovelChapterPage[] | void>;
  repaginateChapter?(chapterIndex: number): NovelChapterPage[] | void;
  buildPages(options?: { provisional?: boolean }): NovelPageEntry[];
  isComplete(): boolean;
  commitCache(): NovelPageEntry[];
}

/** 单章切出的一页（未编号） */
interface NovelChapterPage extends ReaderPage {
  title: string;
  html: string;
  chapterIndex: number;
}

/** 完整分页后的一页 */
interface NovelPageEntry extends NovelChapterPage {
  pageNumber: number;
  provisional?: boolean;
}

let nativeAssetUsable = true;
let nativeAssetFailureStreak = 0;
const NATIVE_ASSET_FAILURE_LIMIT = 2;

interface BookPageUrls {
  items: MangaPageItem[];
  loaded: Set<number>;
}

const bookPageUrls = new WeakMap<Book, BookPageUrls>();
const pageUrlOwners = new WeakMap<MangaPageItem, { pages: BookPageUrls; index: number }>();

function trackBookPageUrls(book: Book) {
  const items = (book.pageItems || []) as MangaPageItem[];
  const cached = bookPageUrls.get(book);
  if (cached?.items === items) return cached;
  const loaded = new Set<number>();
  const urls = { items, loaded };
  items.forEach((item, index) => {
    if (!canReloadPageUrl(item)) return;
    pageUrlOwners.set(item, { pages: urls, index });
    if (item.url) loaded.add(index);
  });
  bookPageUrls.set(book, urls);
  return urls;
}

export function setPageItemUrl(item: MangaPageItem, url: string | undefined) {
  item.url = url;
  const owner = pageUrlOwners.get(item);
  if (owner) {
    if (url) owner.pages.loaded.add(owner.index);
    else owner.pages.loaded.delete(owner.index);
  }
  return url;
}

function canUseNativeAsset() {
  return typeof window !== 'undefined'
    && typeof window.__TAURI__?.core?.convertFileSrc === 'function';
}

function upcomingNativePages(page: MangaPageItem) {
  if (!isAndroid || page.nativeArchiveMode === 'pages' || page.nativeArchiveMode === 'pdf') return undefined;
  const owner = pageUrlOwners.get(page);
  if (!owner) return undefined;
  const upcoming: number[] = [];
  for (const next of owner.pages.items.slice(owner.index + 1, owner.index + 3)) {
    if (next.nativeArchiveId === page.nativeArchiveId && typeof next.nativeIndex === 'number'
      && Number.isInteger(next.nativeIndex) && next.nativeIndex >= 0 && next.nativeIndex !== page.nativeIndex) {
      upcoming.push(next.nativeIndex);
    }
  }
  return upcoming;
}

// ---- 页面资源：漫画图 / EPUB 内嵌图按需生成 URL 并解码 ----

export async function ensurePageUrlLoaded(
  pageObj: MangaPageItem | null | undefined,
  options?: { priority?: 'high' | 'low' }
) {
  if (!pageObj || pageObj.signal?.aborted) return '';
  if (pageObj.url) return pageObj.url;
  if (pageObj.file) {
    return setPageItemUrl(pageObj, URL.createObjectURL(pageObj.file));
  }
  // MOBI 漫画页只记录原文件里的记录区间，翻到哪页才切哪页的 Blob，避免整本解压进内存。
  if (pageObj.mobiFile && pageObj.mobiRange) {
    const [start, end] = pageObj.mobiRange;
    return setPageItemUrl(pageObj, URL.createObjectURL(pageObj.mobiFile.slice(start, end, pageObj.mobiMime || '')));
  }
  // 原生页优先走 asset:// 直连：Android 按需降采样，桌面直接复用原图，
  // WebView 只读本地文件，不再把整页字节经 IPC 拷进 JS。
  if (pageObj.nativeArchiveId != null && nativeAssetUsable
    && !pageObj.nativeAssetUnavailable && canUseNativeAsset()) {
    if (!pageObj.assetTask) {
      const prefetchIndices = options?.priority === 'low' ? undefined : upcomingNativePages(pageObj);
      pageObj.assetTask = ensureNativePageAsset(pageObj.nativeArchiveId, pageObj.nativeIndex as number, prefetchIndices)
        .catch(err => {
          if (!shouldFallbackNativeArchive(err)) throw err;
          if (!pageObj.signal?.aborted) console.warn('[HOMURA] 原生页资源不可用，回退 Blob', err);
          return null;
        });
    }
    try {
      const asset = await pageObj.assetTask;
      if (pageObj.signal?.aborted) return '';
      if (asset?.url) {
        pageObj.urlIsAsset = true;
        return setPageItemUrl(pageObj, asset.url);
      }
    } catch (err) {
      if (!pageObj.signal?.aborted) console.warn('[HOMURA] 原生页读取终止', err);
      return '';
    } finally {
      pageObj.assetTask = null;
    }
    // 单次失败可能是刚关书导致会话已释放，不能据此永久禁用 asset
    pageObj.nativeAssetUnavailable = true;
  }
  if (pageObj.nativeArchiveId != null || pageObj.zipEntry) {
    // 预载与翻页可能同时命中同一页：archiveTask 共享了 Blob，URL 也必须在任务内部
    // 只建一次。若放到任务外创建，每个并发调用者都会 createObjectURL，
    // 后写入 pageObj.url 会覆盖前一个，先建的 URL 就再也 revoke 不到。
    if (!pageObj.archiveTask) {
      const task = readArchivePageBlob(pageObj as { nativeArchiveId?: string | null; nativeIndex?: number; zipEntry?: { async(type: 'blob'): Promise<Blob> } | null })
        .then(blob => {
          if (blob && !pageObj.url && !pageObj.signal?.aborted) setPageItemUrl(pageObj, URL.createObjectURL(blob));
          return pageObj.url || '';
        })
        .catch(err => {
          if (!pageObj.signal?.aborted) console.warn('[HOMURA] 页面读取失败，显示为空页', err);
          return '';
        })
        .finally(() => {
          if (pageObj.archiveTask === task) pageObj.archiveTask = null;
        });
      pageObj.archiveTask = task;
    }
    return await pageObj.archiveTask;
  }
  // PDF 等需要现场渲染的页面：同一页并发请求共用一次渲染任务；前台高优请求命中后台排队任务时即时提权
  if (pageObj.render) {
    const priority = options?.priority ?? 'high';
    if (!pageObj.renderTask) {
      pageObj.renderTask = pageObj.render({ priority });
    } else if (priority === 'high') {
      pageObj.promoteRender?.();
    }
    try {
      const url = (await pageObj.renderTask) as string | undefined;
      if (pageObj.signal?.aborted) {
        if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
        return '';
      }
      setPageItemUrl(pageObj, url);
    } finally {
      pageObj.renderTask = null;
    }
    return pageObj.url || '';
  }
  return '';
}

// ---- 页图 URL 生命周期：只保留当前阅读窗口，其余立即回收 ----
// 一张 4K 漫画页解码后是几十 MB；整本读过的页若一直挂在内存里，
// 安卓 WebView 会越读越卡。首页与书封共用同一个 URL，不能误回收。
function canReloadPageUrl(item: MangaPageItem) {
  // 只有能重新解出来的页才允许回收；示例书这类纯 URL 页没有后备来源，
  // 清掉就再也拿不回来了。
  return !!(
    item.file
    || (item.mobiFile && item.mobiRange)
    || item.zipEntry
    || item.nativeArchiveId != null
    || item.render
  );
}

function releasePageItemUrl(book: Book, urls: BookPageUrls, index: number) {
  const item = urls.items[index];
  if (!item?.url) {
    urls.loaded.delete(index);
    return;
  }
  const url = item.url;
  if (url === book.cover) return;
  if (url.startsWith('blob:')) URL.revokeObjectURL(url);
  setPageItemUrl(item, '');
  // 单页可能只是撞上原生缓存轮换；回收后允许下次重新走 asset，而不是永久降级 Blob
  if (item.nativeArchiveId != null) item.nativeAssetUnavailable = false;
}

export function releaseDistantPageUrls(book: Book, currentIndex: number, radius = 4) {
  if (!book || book.type !== 'manga') return;
  const urls = trackBookPageUrls(book);
  const keepFrom = currentIndex - radius;
  const keepTo = currentIndex + radius;
  for (const index of urls.loaded) {
    if (index < keepFrom || index > keepTo) releasePageItemUrl(book, urls, index);
  }
}

export function releaseBookPageUrls(book: Book) {
  if (!book || book.type !== 'manga') return;
  const urls = trackBookPageUrls(book);
  for (const index of urls.loaded) releasePageItemUrl(book, urls, index);
}

// WKWebView 的 decode() 偶尔不结算。先检查已加载的图，仍在加载时给浏览器留出时间。
const DECODE_PROBE_MS = 2000;
const IMAGE_LOAD_TIMEOUT_MS = 15000;

function rememberImageSize(pageObj: MangaPageItem | null | undefined, imgEl: HTMLImageElement) {
  if (pageObj && !pageObj.imageWidth && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    pageObj.imageWidth = imgEl.naturalWidth;
    pageObj.imageHeight = imgEl.naturalHeight;
  }
}

type DecodeOutcome = 'ok' | 'failed' | 'timeout' | 'aborted';

function settleImageDecode(imgEl: HTMLImageElement, url: string, signal?: AbortSignal): Promise<DecodeOutcome> {
  return new Promise<DecodeOutcome>(resolve => {
    let settled = false;
    const finish = (outcome: DecodeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(probe);
      clearTimeout(deadline);
      imgEl.removeEventListener('load', onLoad);
      imgEl.removeEventListener('error', onError);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const onLoad = () => finish('ok');
    const onError = () => finish('failed');
    const onAbort = () => finish('aborted');
    const probe = setTimeout(() => {
      if (imgEl.complete || imgEl.getAttribute('data-current-src') !== url) {
        finish('timeout');
        return;
      }
      imgEl.addEventListener('load', onLoad);
    }, DECODE_PROBE_MS);
    const deadline = setTimeout(() => finish('timeout'), IMAGE_LOAD_TIMEOUT_MS);

    imgEl.addEventListener('error', onError);
    signal?.addEventListener('abort', onAbort);
    try {
      imgEl.decode().then(() => finish('ok'), onError);
    } catch {
      onError();
    }
  });
}

export async function decodeImgIntoElement(imgEl: HTMLImageElement, url: string, pageObj: MangaPageItem | null | undefined, options: { preserveSrcOnEmpty?: boolean; requireDecode?: boolean; [key: string]: unknown } = {}) {
  if (!imgEl || pageObj?.signal?.aborted) return false;
  if (!url) {
    // 复用的翻页槽位需要清掉旧页；条漫的 img 是每页独占的，
    // 临时读取失败时保留已解码的图，避免把页面高度一起清掉。
    if (!options.preserveSrcOnEmpty) {
      imgEl.removeAttribute('src');
      imgEl.setAttribute('data-current-src', '');
      imgEl.removeAttribute('data-enhanced-key');
      clearOriginalImageSource(imgEl);
    }
    return false;
  }
  const sameSource = imgEl.getAttribute('data-current-src') === url;
  if (sameSource && !options.requireDecode && imgEl.complete && imgEl.naturalWidth > 0) {
    rememberOriginalImageSource(imgEl, url);
    if (pageObj?.urlIsAsset) nativeAssetFailureStreak = 0;
    return true;
  }
  if (!sameSource) {
    imgEl.removeAttribute('data-enhanced-key');
    imgEl.src = url;
    imgEl.setAttribute('data-current-src', url);
    rememberOriginalImageSource(imgEl, url);
  }
  if (typeof imgEl.decode === 'function') {
    const outcome = await settleImageDecode(imgEl, url, pageObj?.signal);
    if (outcome === 'aborted') return false;
    // 翻页过快会替换槽位的图片，此时上一次的解码结果无需再写回。
    if (imgEl.getAttribute('data-current-src') !== url) return true;
    if (outcome !== 'ok' && !(imgEl.complete && imgEl.naturalWidth > 0)) {
      // 只有明确的加载或解码失败才计入 asset 降级。
      if (outcome === 'failed' && pageObj?.urlIsAsset) {
        nativeAssetFailureStreak += 1;
        // 连续两页都失败才认为 asset 通道整体不可用，避免一次缓存竞态整本书退回 Blob
        if (nativeAssetFailureStreak >= NATIVE_ASSET_FAILURE_LIMIT) nativeAssetUsable = false;
        pageObj.nativeAssetUnavailable = true;
        setPageItemUrl(pageObj, '');
        pageObj.urlIsAsset = false;
      }
      return false;
    }
  }
  rememberImageSize(pageObj, imgEl);
  if (pageObj?.urlIsAsset) nativeAssetFailureStreak = 0;
  return true;
}

// 统一入口：asset 失败时自动回退到 Blob 通道，调用方不用关心平台差异
export async function decodePageImage(
  imgEl: HTMLImageElement,
  pageObj: MangaPageItem,
  options: { preserveSrcOnEmpty?: boolean; requireDecode?: boolean; priority?: 'high' | 'low'; [key: string]: unknown } = {}
) {
  const loadOpts = options.priority ? { priority: options.priority } : undefined;
  const url = await ensurePageUrlLoaded(pageObj, loadOpts);
  if (!url) return false;
  if (await decodeImgIntoElement(imgEl, url, pageObj, options)) return true;
  const fallback = await ensurePageUrlLoaded(pageObj, loadOpts);
  if (!fallback || fallback === url) return false;
  return decodeImgIntoElement(imgEl, fallback, pageObj, options);
}

// 限制并发解码，避免一本书的插图同时展开占满低端机内存。
function scheduleEpubImageDecode(book: Book & BookImageCache, url: string) {
  if (typeof Image === 'undefined' || !url) return null;
  const decodeCache = book.epubImageDecodes instanceof Map
    ? book.epubImageDecodes
    : (book.epubImageDecodes = new Map());
  if (decodeCache.has(url)) return decodeCache.get(url);

  const slots = book.epubImageDecodeSlots || (book.epubImageDecodeSlots = { active: 0, waiters: [] });
  const task = (async () => {
    if (slots.active >= 4) await new Promise<void>((resolve) => slots.waiters.push(resolve));
    slots.active++;
    try {
      const imageEl = new Image();
      imageEl.decoding = 'async';
      imageEl.src = url;
      if (imageEl.decode) {
        try {
          await imageEl.decode();
        } catch (err) {
          // 解码失败也继续尝试读取已经拿到的天然尺寸。
        }
      } else if (!imageEl.complete) {
        await new Promise(resolve => {
          imageEl.addEventListener('load', resolve, { once: true });
          imageEl.addEventListener('error', resolve, { once: true });
        });
      }
      return imageEl.naturalWidth > 0 && imageEl.naturalHeight > 0
        ? { width: imageEl.naturalWidth, height: imageEl.naturalHeight }
        : null;
    } catch (err) {
      // 单张插图解码失败不应阻断整本书打开，显示时会再次尝试。
      return null;
    } finally {
      slots.active--;
      const next = slots.waiters.shift();
      if (next) next();
    }
  })();
  decodeCache.set(url, task);
  return task;
}

export async function ensureChapterImagesResolved(chap: ChapterItem | null | undefined, book: Book & BookImageCache, signal?: AbortSignal) {
  if (!chap || chap.chmLazy || chap.imagesResolved || signal?.aborted || !hasArchiveSource(book)) return;
  const urlCache = book.epubImageUrls instanceof Map ? book.epubImageUrls : (book.epubImageUrls = new Map());

  const resolveHtmlField = async (rawHtml: string) => {
    if (!rawHtml || !rawHtml.includes('data-zip-path')) return rawHtml;
    const wrapper = document.createElement('div');
    wrapper.innerHTML = rawHtml;
    const pendingImgs = wrapper.querySelectorAll('[data-zip-path]');
    if (pendingImgs.length === 0) return rawHtml;
    const decodedImages: Array<{ img: Element; decodeTask: Promise<{ width: number; height: number } | null> | null }> = [];
    for (const img of pendingImgs) {
      if (signal?.aborted) return null;
      const zipPath = img.getAttribute('data-zip-path');
      let cached = urlCache.get(zipPath);
      if (!cached) {
        // 并发章节可能引用同一张图，缓存 Promise 避免重复解包和生成 URL。
        cached = (async () => {
          const blob = await readArchiveBlobByPath(book, zipPath);
          if (!blob || signal?.aborted) return null;
          const url = URL.createObjectURL(blob);
          if (!Array.isArray(book.resourceUrls)) book.resourceUrls = [];
          book.resourceUrls.push(url);
          return url;
        })();
        urlCache.set(zipPath, cached);
      }
      let url;
      try {
        url = await cached;
      } catch (err) {
        urlCache.delete(zipPath);
        throw err;
      }
      if (url) {
        const decodeTask = scheduleEpubImageDecode(book, url);
        if (img.tagName.toLowerCase() === 'image') {
          img.setAttribute('href', url);
          img.setAttribute('xlink:href', url);
          if (decodeTask) decodedImages.push({ img, decodeTask });
        } else {
          img.setAttribute('src', url);
          if (decodeTask) decodedImages.push({ img, decodeTask });
        }
        img.removeAttribute('data-zip-path');
      }
    }
    // 把天然尺寸写回 HTML，分页测量不再依赖图片是否仍留在浏览器缓存。
    await Promise.all(decodedImages.map(async ({ img, decodeTask }) => {
      const size = await decodeTask;
      if (!size) return;
      if (!img.hasAttribute('width')) img.setAttribute('width', String(size.width));
      if (!img.hasAttribute('height')) img.setAttribute('height', String(size.height));
      if (img.tagName.toLowerCase() === 'image') {
        const svg = img.closest('svg');
        if (svg && !svg.hasAttribute('viewBox') && !svg.hasAttribute('viewbox')) {
          svg.setAttribute('viewBox', `0 0 ${size.width} ${size.height}`);
        }
      }
    }));
    return wrapper.innerHTML;
  };

  const rawContent = chap.htmlContent || '';
  const resolvedContent = rawContent.includes('data-zip-path') ? await resolveHtmlField(rawContent) : rawContent;
  if (resolvedContent === null || signal?.aborted) return;
  chap.htmlContent = resolvedContent;
  if (typeof chap.shadowHtml === 'string' && chap.shadowHtml.includes('data-zip-path')) {
    const resolvedShadow = await resolveHtmlField(chap.shadowHtml);
    if (resolvedShadow === null || signal?.aborted) return;
    chap.shadowHtml = resolvedShadow;
  }
  chap.imagesResolved = true;
}

// 分章节并发解包插图，避免整本 EPUB 的图片串行等待。
export async function ensureBookImagesResolved(book: Book & BookImageCache | null | undefined, concurrency = 8, signal?: AbortSignal) {
  if (!book) return;
  const chapters = book.chapters || [];
  if (!hasArchiveSource(book) || chapters.length === 0) return;
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(concurrency, chapters.length) }, async () => {
    while (!signal?.aborted && nextIndex < chapters.length) {
      const chapter = chapters[nextIndex++];
      if (chapter?.chmLazy) continue;
      await ensureChapterImagesResolved(chapter, book, signal);
    }
  });
  await Promise.all(workers);
  await Promise.all(book.epubImageDecodes instanceof Map ? book.epubImageDecodes.values() : []);
}

// ---- 小说智能分页：按窗口高度与字号切成一屏一页 ----
// 返回 activePages 数组，不写任何全局状态

// 长段落按实际高度二分切开，保留行内标记；不依赖句号，避免整段被裁掉。
// 纯文本段落走按行数估算的快路径，只做少量实测校正；带行内标记的段落
// 继续使用 Range 精确切分，避免为了性能丢掉 strong/em 等结构。
function* splitPlainTextParagraph(text: string, measurer: HTMLElement, maxHeight: number): Generator<void, string[] | null> {
  if (!text) return null;
  measurer.innerHTML = '<p></p>';
  const paragraph = measurer.firstElementChild;
  if (!paragraph) return null;

  paragraph.textContent = text;
  const fullHeight = measureBlockExtent(measurer);
  if (fullHeight <= maxHeight) return [`<p>${escapeHtml(text)}</p>`];

  const lineHeight = parseFloat(getComputedStyle(paragraph).lineHeight);
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) return null;

  const parts: string[] = [];
  let start = 0;
  while (start < text.length) {
    const remaining = text.length - start;
    let guess = Math.max(1, Math.min(remaining, Math.round(remaining * maxHeight / fullHeight)));
    let measured = 0;

    // 按行数做少量比例校正，通常 1-2 次即可贴满一页；每次都以真实布局为准。
    for (let round = 0; round < 4; round++) {
      paragraph.textContent = text.slice(start, start + guess);
      measured = measureBlockExtent(measurer);
      if (measured <= maxHeight) {
        const spareLines = Math.floor((maxHeight - measured) / lineHeight);
        if (spareLines < 1) break;
        const lines = Math.max(1, measured / lineHeight);
        const charsPerLine = Math.max(1, guess / lines);
        const next = Math.min(remaining, guess + Math.floor(spareLines * charsPerLine));
        if (next <= guess) break;
        guess = next;
      } else {
        const next = Math.max(1, Math.min(guess - 1, Math.floor(guess * maxHeight / measured)));
        if (next >= guess) break;
        guess = next;
      }
    }

    paragraph.textContent = text.slice(start, start + guess);
    measured = measureBlockExtent(measurer);
    if (measured > maxHeight) {
      let low = 1;
      let high = guess - 1;
      let fit = 1;
      while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        paragraph.textContent = text.slice(start, start + middle);
        if (measureBlockExtent(measurer) <= maxHeight) {
          fit = middle;
          low = middle + 1;
        } else {
          high = middle - 1;
        }
      }
      guess = fit;
    }

    // 比例估算按 UTF-16 下标取值，页边界不能落在 emoji 等字符的代理对中间。
    const end = start + guess;
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1]) && /[\uDC00-\uDFFF]/.test(text[end])) {
      guess += guess === 1 ? 1 : -1;
    }
    parts.push(`<p>${escapeHtml(text.slice(start, start + guess))}</p>`);
    start += guess;
    yield;
  }
  return parts;
}

export function finishPagination<T>(steps: Generator<void, T>): T {
  let result = steps.next();
  while (!result.done) result = steps.next();
  return result.value;
}

const SPLITTABLE_BLOCK_TAGS = new Set(['P', 'DIV', 'BLOCKQUOTE', 'LI', 'PRE']);

function* splitLongTableSteps(table: HTMLTableElement, measurer: HTMLElement, maxHeight: number): Generator<void, string[]> {
  let caption: Element | null = null;
  let thead: Element | null = null;
  let tfoot: Element | null = null;
  const colgroups: Element[] = [];
  const bodyRows: HTMLTableRowElement[] = [];

  for (const child of Array.from(table.children)) {
    const tag = child.tagName.toUpperCase();
    if (tag === 'CAPTION' && !caption) {
      caption = child;
    } else if (tag === 'COLGROUP') {
      colgroups.push(child);
    } else if (tag === 'THEAD' && !thead) {
      thead = child;
    } else if (tag === 'TFOOT' && !tfoot) {
      tfoot = child;
    } else if (tag === 'TR') {
      bodyRows.push(child as HTMLTableRowElement);
    } else if (tag === 'TBODY') {
      for (const row of Array.from(child.children)) {
        if (row.tagName.toUpperCase() === 'TR') bodyRows.push(row as HTMLTableRowElement);
      }
    }
  }

  let headerSection: Element | null = thead;
  if (!headerSection && bodyRows.length > 1) {
    const firstCells = Array.from(bodyRows[0].children);
    if (firstCells.length > 0 && firstCells.every(cell => cell.tagName.toUpperCase() === 'TH')) {
      const synthThead = table.ownerDocument.createElement('thead');
      synthThead.appendChild(bodyRows.shift()!.cloneNode(true));
      headerSection = synthThead;
    }
  }

  if (bodyRows.length <= 1) return [table.outerHTML];

  // 按 rowspan 将跨行单元格绑定为原子行组，避免跨页切断表格网格。
  const rowGroups: HTMLTableRowElement[][] = [];
  let spanRemaining = 0;
  for (const row of bodyRows) {
    let maxRowSpan = 1;
    for (const cell of Array.from(row.children)) {
      const span = parseInt(cell.getAttribute('rowspan') || '1', 10);
      if (span === 0) return [table.outerHTML];
      if (Number.isFinite(span) && span > maxRowSpan) maxRowSpan = span;
    }
    if (spanRemaining > 0 && rowGroups.length > 0) {
      rowGroups[rowGroups.length - 1].push(row);
      spanRemaining = Math.max(spanRemaining - 1, maxRowSpan - 1);
    } else {
      rowGroups.push([row]);
      spanRemaining = maxRowSpan - 1;
    }
  }

  if (rowGroups.length <= 1) return [table.outerHTML];

  const buildTableHtml = (
    groups: HTMLTableRowElement[][],
    isFirst: boolean,
    includeHeader: boolean,
    isLast: boolean
  ) => {
    const clone = table.cloneNode(false) as HTMLTableElement;
    if (!isFirst) clone.removeAttribute('id');
    if (isFirst && caption) clone.appendChild(caption.cloneNode(true));
    for (const colgroup of colgroups) clone.appendChild(colgroup.cloneNode(true));
    if (includeHeader && headerSection) clone.appendChild(headerSection.cloneNode(true));
    const tbody = table.ownerDocument.createElement('tbody');
    for (const group of groups) {
      for (const row of group) tbody.appendChild(row.cloneNode(true));
    }
    clone.appendChild(tbody);
    if (isLast && tfoot) clone.appendChild(tfoot.cloneNode(true));
    return clone.outerHTML;
  };

  const parts: string[] = [];
  let index = 0;
  let isFirst = true;
  while (index < rowGroups.length) {
    let includeHeader = Boolean(headerSection);
    if (includeHeader && !isFirst) {
      measurer.innerHTML = buildTableHtml([rowGroups[index]], false, true, index + 1 === rowGroups.length);
      if (measureBlockExtent(measurer) > maxHeight) includeHeader = false;
    }

    let low = index + 1;
    let high = rowGroups.length;
    let fit = low;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      measurer.innerHTML = buildTableHtml(rowGroups.slice(index, mid), isFirst, includeHeader, mid === rowGroups.length);
      if (measureBlockExtent(measurer) <= maxHeight) {
        fit = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    parts.push(buildTableHtml(rowGroups.slice(index, fit), isFirst, includeHeader, fit === rowGroups.length));
    index = fit;
    isFirst = false;
    yield;
  }
  return parts;
}

export function splitLongParagraph(html: string, measurer: HTMLElement, maxHeight: number) {
  return finishPagination(splitLongParagraphSteps(html, measurer, maxHeight));
}

function* splitLongParagraphSteps(html: string, measurer: HTMLElement, maxHeight: number): Generator<void, string[]> {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  const source = wrapper.firstElementChild;
  if (!source) return [html];

  if (source.tagName === 'TABLE') {
    return yield* splitLongTableSteps(source as HTMLTableElement, measurer, maxHeight);
  }

  if (!SPLITTABLE_BLOCK_TAGS.has(source.tagName) || source.querySelector('img, svg, image')) return [html];

  if (source.tagName === 'P' && source.children.length === 0) {
    const plainParts = yield* splitPlainTextParagraph(source.textContent, measurer, maxHeight);
    if (plainParts) {
      if (source.id) {
        const first = document.createElement('div');
        first.innerHTML = plainParts[0];
        first.firstElementChild?.setAttribute('id', source.id);
        plainParts[0] = first.innerHTML;
      }
      return plainParts;
    }
  }

  // <br> 与日文注音 <ruby> 均按不可拆分的原子单元参与 Range 定位，避免振假名跨页断裂。
  const atoms: Array<{ type: string; node: Node; start: number; end: number }> = [];
  let length = 0;
  function collect(node: Node) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        const textNode = child as Text;
        if (!textNode.length) continue;
        atoms.push({ type: 'text', node: textNode, start: length, end: length + textNode.length });
        length += textNode.length;
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const element = child as Element;
        if (
          element.tagName === 'BR'
          || element.tagName === 'RUBY'
          || element.hasAttribute('data-homura-note-anchor')
          || element.hasAttribute('data-homura-noteref')
        ) {
          atoms.push({ type: 'break', node: element, start: length, end: length + 1 });
          length += 1;
        } else {
          collect(child);
        }
      }
    }
  }
  collect(source);
  if (!length) return [html];

  const offsets: number[] = [0];
  for (const atom of atoms) {
    if (atom.type === 'break') {
      offsets.push(atom.end);
      continue;
    }
    for (const character of ((atom.node as Text).data || '')) {
      offsets.push(offsets[offsets.length - 1] + character.length);
    }
  }

  function locate(offset: number) {
    for (const atom of atoms) {
      if (atom.type === 'text') {
        if (offset <= atom.end) {
          return { type: 'text', node: atom.node, offset: Math.max(0, offset - atom.start) };
        }
      } else if (offset <= atom.start) {
        return { type: 'before', node: atom.node };
      } else if (offset <= atom.end) {
        return { type: 'after', node: atom.node };
      }
    }
    const last = atoms[atoms.length - 1];
    return last.type === 'text'
      ? { type: 'text', node: last.node, offset: (last.node as Text).length }
      : { type: 'after', node: last.node };
  }

  function charAtOffset(offset: number) {
    for (const atom of atoms) {
      if (offset >= atom.start && offset < atom.end) {
        return atom.type === 'text' ? ((atom.node as Text).data[offset - atom.start] || '') : '';
      }
    }
    return '';
  }

  function fragment(start: number, end: number) {
    const range = document.createRange();
    const from = locate(start);
    const to = locate(end);
    if (start === 0) range.setStart(source!, 0);
    else if (from.type === 'text') range.setStart(from.node, from.offset as number);
    else if (from.type === 'before') range.setStartBefore(from.node);
    else range.setStartAfter(from.node);
    if (end === length) range.setEnd(source!, source!.childNodes.length);
    else if (to.type === 'text') range.setEnd(to.node, to.offset as number);
    else if (to.type === 'before') range.setEndBefore(to.node);
    else range.setEndAfter(to.node);
    const paragraph = source!.cloneNode(false) as Element;
    if (start > 0) paragraph.removeAttribute('id');
    paragraph.append(range.cloneContents());
    return paragraph.outerHTML;
  }
  const parts: string[] = [];
  let start = 0;
  while (start < offsets.length - 1) {
    let low = start + 1;
    let high = offsets.length - 1;
    let fit = low;
    while (low <= high) {
      const middle = Math.floor((low + high) / 2);
      measurer.innerHTML = fragment(offsets[start], offsets[middle]);
      if (measureBlockExtent(measurer) <= maxHeight) { fit = middle; low = middle + 1; }
      else high = middle - 1;
    }
    parts.push(fragment(offsets[start], offsets[fit]));
    start = source.tagName === 'PRE' && fit < offsets.length - 1 && charAtOffset(offsets[fit]) === '\n'
      ? fit + 1
      : fit;
    yield;
  }
  return parts;
}

const NOVEL_CONTAINER_TAGS = new Set(['body', 'main', 'section', 'article', 'div', 'center', 'nav', 'header', 'footer', 'aside']);
const LEGACY_INLINE_WRAPPER_TAGS = new Set(['font', 'span', 'b', 'strong', 'i', 'em', 'u', 'small', 'big']);
// 纯插图章节（封面 / 彩页 / 插圖）没有正文段落，章名多半来自 XHTML <title>，
// 再注入章首页只会把图片挤到下一页，留下只有标题的空白页。
const MEDIA_BLOCK_TAGS = new Set(['img', 'image', 'svg', 'figure', 'picture']);
const HEADING_BLOCK_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr']);
const PROSE_BLOCK_TAGS = new Set([
  'p', 'li', 'dd', 'dt', 'td', 'th', 'blockquote', 'pre', 'code',
  'div', 'section', 'article', 'nav', 'main', 'header', 'footer', 'aside',
  'span', 'a', 'em', 'strong', 'b', 'i', 'u', 'small', 'sub', 'sup'
]);
const NOVEL_PAGE_CACHE_LIMIT = 6;
const novelPageCache = new WeakMap<Book, { chapters: Book['chapters']; layouts: Map<string, NovelPageEntry[]> }>();

// 有的 EPUB 把插图包在 <p><img></p> 里，块类型不是 img，需要看内容。
function blockContainsMedia(block: { type: string; html: string }) {
  return MEDIA_BLOCK_TAGS.has(block.type) || /<(?:img|svg|image|figure|picture)\b/i.test(block.html);
}

function isIllustrationChapter(blocks: Array<{ type: string; html: string; text?: string }>) {
  if (!blocks.some(blockContainsMedia)) return false;
  return !blocks.some(block => PROSE_BLOCK_TAGS.has(block.type) && (block.text || '').trim());
}

// 横排量末行底部，竖排量最左列边界；两者都排除最后一段的块末间距。
function measureBlockExtent(measurer: HTMLElement) {
  const vertical = measurer.style.writingMode === 'vertical-rl';
  const last = measurer.lastElementChild;
  if (last && typeof last.getBoundingClientRect === 'function') {
    const rect = last.getBoundingClientRect();
    if (vertical && rect.width > 0) {
      return measurer.getBoundingClientRect().right - rect.left;
    }
    if (!vertical && rect.height > 0) {
      return rect.bottom - measurer.getBoundingClientRect().top;
    }
  }
  return vertical ? measurer.scrollWidth : measurer.scrollHeight;
}

const BLOCK_CHILD_TAGS = new Set([
  'body', 'main', 'section', 'article', 'div', 'center', 'nav', 'header', 'footer', 'aside',
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre', 'ul', 'ol',
  'dl', 'table', 'hr'
]);

// EPUB 常把整章包在 section/div 里；结构容器必须拆开分页，否则含图或混排的整章会被裁成一页。
export function collectNovelBlocks(html: string) {
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html || '';
  normalizeInlineLinkLists(wrapper);
  protectInlineFootnoteMarkers(wrapper);
  const blocks: Array<{ type: string; text?: string; html: string }> = [];

  function hasDirectText(node: Node) {
    return Array.from(node.childNodes).some(child => (
      child.nodeType === Node.TEXT_NODE && child.textContent!.trim()
    ));
  }

  function pushChildrenWithInlineGrouping(parent: Node, treatMediaAsBlock = false, centerInline = false) {
    let inlineNodes: Node[] = [];
    const flushInline = () => {
      if (!inlineNodes.length) return;
      let linkCount = 0;
      let pureLinks = true;
      for (const item of inlineNodes) {
        if (isTocLinkNode(item)) linkCount++;
        else if (!isIgnorableInlineAnchor(item)) pureLinks = false;
      }
      if (pureLinks && linkCount >= 1) {
        let pendingAnchors: Node[] = [];
        let lastDiv: HTMLDivElement | null = null;
        for (const item of inlineNodes) {
          if (isTocLinkNode(item)) {
            const div = document.createElement('div');
            for (const anchor of pendingAnchors) div.appendChild(anchor.cloneNode(true));
            pendingAnchors = [];
            div.appendChild(item.cloneNode(true));
            lastDiv = div;
            blocks.push({ type: 'div', text: (div.textContent || '').trim(), html: div.outerHTML });
          } else if (item.nodeType === Node.ELEMENT_NODE) {
            if (lastDiv && pendingAnchors.length === 0) {
              lastDiv.appendChild(item.cloneNode(true));
              blocks[blocks.length - 1].html = lastDiv.outerHTML;
            } else {
              pendingAnchors.push(item);
            }
          }
        }
        inlineNodes = [];
        return;
      }

      const p = document.createElement('p');
      if (centerInline) p.setAttribute('align', 'center');
      for (const item of inlineNodes) p.appendChild(item.cloneNode(true));
      inlineNodes = [];
      const text = (p.textContent || '').trim();
      const hasMedia = !!p.querySelector('img, svg, image');
      if (text || hasMedia) {
        blocks.push({ type: 'p', text, html: p.outerHTML });
      }
    };
    for (const child of Array.from(parent.childNodes)) {
      const childEl = child.nodeType === Node.ELEMENT_NODE ? (child as Element) : null;
      const childTag = childEl ? childEl.tagName.toLowerCase() : '';
      const isBlockBoundary = !!childEl && (
        BLOCK_CHILD_TAGS.has(childTag)
        || (LEGACY_INLINE_WRAPPER_TAGS.has(childTag) && hasBlockChild(childEl))
        || (treatMediaAsBlock && MEDIA_BLOCK_TAGS.has(childTag))
      );
      if (isBlockBoundary) {
        flushInline();
        pushNode(child);
      } else {
        inlineNodes.push(child);
      }
    }
    flushInline();
  }

  function hasBlockChild(element: Element): boolean {
    return Array.from(element.children).some(child => {
      const childTag = child.tagName.toLowerCase();
      return BLOCK_CHILD_TAGS.has(childTag) || (LEGACY_INLINE_WRAPPER_TAGS.has(childTag) && hasBlockChild(child));
    });
  }

  function hasMediaChild(element: Element) {
    return Array.from(element.children).some(child => MEDIA_BLOCK_TAGS.has(child.tagName.toLowerCase()));
  }

  function pushNode(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent || '').trim();
      if (text) blocks.push({ type: 'p', text, html: `<p>${escapeHtml(text)}</p>` });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const element = node as Element;
    const tag = element.tagName.toLowerCase();
    // 只有包含块级子元素，或无直属文本但包含媒体子元素时才拆开；
    // 像 <div><a>目录项</a></div> 这类纯行内叶容器必须保留块级语义，避免目录链接粘成一行。
    // 同时拆解旧式 CHM/HTML 中用 <center>/<font> 包裹整章块级段落的外层容器。
    const shouldUnwrap = (
      NOVEL_CONTAINER_TAGS.has(tag)
      && element.children.length > 0
      && (hasBlockChild(element) || (!hasDirectText(node) && hasMediaChild(element)))
    ) || (LEGACY_INLINE_WRAPPER_TAGS.has(tag) && hasBlockChild(element));
    if (shouldUnwrap) {
      const start = blocks.length;
      pushChildrenWithInlineGrouping(node, !hasDirectText(node), tag === 'center');
      if (element.id && blocks[start]) {
        const first = document.createElement('div');
        first.innerHTML = blocks[start].html;
        const marker = document.createElement('span');
        marker.id = element.id;
        first.firstElementChild?.prepend(marker);
        blocks[start].html = first.innerHTML;
      }
      return;
    }

    blocks.push({ type: tag, text: (node.textContent || '').trim(), html: element.outerHTML });
  }

  pushChildrenWithInlineGrouping(wrapper, true);
  return blocks;
}

// 分页尺寸只依赖窗口、字号、字体、行距与单双页；抽出来给同步分页和增量分页共用。
function computeNovelMetrics(layoutConfig: ReaderLayoutConfig) {
  const vw = window.innerWidth || 1024;
  // 用布局视口高度：移动端 window.innerHeight 含地址栏，滚动时会抖动导致重复分页
  const vh = document.documentElement.clientHeight || window.innerHeight || 768;
  const stage = document.querySelector('[data-reader-stage]');
  const metrics = resolveReaderMetrics({
    width: stage?.clientWidth || vw,
    height: stage?.clientHeight || vh,
    layout: layoutConfig as unknown as Parameters<typeof resolveReaderMetrics>[0]['layout'],
    compact: vw < 900
  });
  const contentWidth = metrics.textWidth;
  const availableTextHeight = metrics.textHeight;
  const verticalText = layoutConfig.verticalText === true && layoutConfig.direction !== 'vertical';
  const cacheKey = [
    contentWidth,
    availableTextHeight,
    layoutConfig.fontSize,
    layoutConfig.spread,
    layoutConfig.fontFamily || 'system',
    layoutConfig.latinFontFamily || 'follow',
    layoutConfig.lineHeight || 'normal',
    layoutConfig.pageMargin || 'normal',
    verticalText ? 'vertical-rl' : 'horizontal-tb',
    layoutConfig.followBookLayout === false ? 'uniform' : 'book'
  ].join('|');
  return { contentWidth, availableTextHeight, availableBlockExtent: verticalText ? contentWidth : availableTextHeight, verticalText, cacheKey, metrics };
}

// 章首页：一块整体参与测量，保证标题不会单独溢出到上一页。
const CHINESE_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

// 章序号优先取标题里的「第 X 章」，标题没有编号时才退回章节在书里的次序，
// 避免「序章 + 第一章」这类结构里书眉写着第一章、下面却标 2。
function parseChineseNumber(text: string) {
  if (/^[0-9]+$/.test(text)) return Number(text);
  let total = 0;
  let current = 0;
  let seen = false;
  for (const char of text) {
    if (char === '百') {
      total += (current || 1) * 100;
      current = 0;
      seen = true;
    } else if (char === '十') {
      total += (current || 1) * 10;
      current = 0;
      seen = true;
    } else if (char in CHINESE_DIGITS) {
      current = (CHINESE_DIGITS as Record<string, number>)[char];
      seen = true;
    }
  }
  return seen ? total + current : null;
}

function chapterNumberFromTitle(title: string | null | undefined, chapterIndex: number) {
  const match = String(title || '').match(/第\s*([0-9零〇一二两三四五六七八九十百]+)\s*[章回节篇]/);
  const parsed = match ? parseChineseNumber(match[1]) : null;
  return parsed && parsed > 0 ? parsed : chapterIndex + 1;
}

function buildChapterOpener(title: string | null | undefined, chapterIndex: number) {
  const number = String(chapterNumberFromTitle(title, chapterIndex));
  return `<div class="reader-chapter">`
    + `<h2 class="reader-chapter-title">${escapeHtml(title)}</h2>`
    + `<div class="reader-chapter-rule" aria-hidden="true"></div>`
    + `<span class="reader-chapter-num" aria-hidden="true">${number}</span>`
    + `</div>`;
}

export function getNovelPaginationKey(layoutConfig: ReaderLayoutConfig) {
  return computeNovelMetrics(layoutConfig).cacheKey;
}

// 单章分页：返回这一章切出来的所有页，不写页面序号（由 paginator 统一编号）。
function* paginateNovelChapter(chap: ChapterItem, chapterIndex: number, measurer: HTMLElement, availableTextHeight: number): Generator<void, NovelChapterPage[]> {
  const title = chap.title || `第 ${chapterIndex + 1} 章`;
  const blocks = collectNovelBlocks(chap.htmlContent || '');
  const chapterPages: NovelChapterPage[] = [];
  yield;

  if (blocks.length === 0) {
    chapterPages.push({
      title,
      html: '<p>（本章无正文内容）</p>',
      chapterIndex
    });
    return chapterPages;
  }

  // 插图章节直接展示图片：不注入章首页，也丢掉书内自带的纯文字「插圖」标题块（若标题内嵌图片则保留）。
  const illustration = isIllustrationChapter(blocks);
  const contentBlocks = illustration
    ? blocks.filter(block => !HEADING_BLOCK_TAGS.has(block.type) || blockContainsMedia(block))
    : blocks;

  // 章首页作为整章第一块参与测量：标题、分隔线、章序号都被算进页高。
  const openerHtml = buildChapterOpener(title, chapterIndex);
  let currentPageParts = illustration ? [] : [openerHtml];
  measurer.innerHTML = illustration ? '' : openerHtml;

  const flushCurrentPage = () => {
    const currentPageHtml = currentPageParts.join('');
    if (currentPageHtml.trim()) {
      chapterPages.push({
        title,
        html: currentPageHtml,
        chapterIndex
      });
    }
    currentPageParts = [];
    measurer.innerHTML = '';
  };

  for (let bIdx = 0; bIdx < contentBlocks.length; bIdx++) {
    const blk = contentBlocks[bIdx];
    const previousChildCount = measurer.childNodes.length;
    measurer.insertAdjacentHTML('beforeend', blk.html);

    if (measureBlockExtent(measurer) <= availableTextHeight) {
      currentPageParts.push(blk.html);
    } else {
      // 只移除刚测高的块，避免每加一段都重新解析整页 HTML。
      while (measurer.childNodes.length > previousChildCount && measurer.lastChild) {
        measurer.lastChild.remove();
      }
      if (currentPageParts.length) flushCurrentPage();
      measurer.innerHTML = blk.html;
      const parts = measureBlockExtent(measurer) > availableTextHeight ? yield* splitLongParagraphSteps(blk.html, measurer, availableTextHeight) : [blk.html];
      for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        if (index < parts.length - 1) {
          chapterPages.push({
            title,
            html: part,
            chapterIndex
          });
        } else {
          measurer.innerHTML = part;
          currentPageParts = [part];
          if (measureBlockExtent(measurer) > availableTextHeight) flushCurrentPage();
        }
      }
    }
    yield;
  }
  flushCurrentPage();
  return chapterPages;
}

// 增量分页器：先测当前章节，其余章节在后台按片补齐。
// 未测章节用「整章一页」占位，保证补页期间目录、页码和阅读位置仍然有效。
export function createNovelPaginator(book: Book, layoutConfig: ReaderLayoutConfig, measurer: HTMLElement): NovelPaginatorBase {
  if (shouldUseEpubColumns(book, layoutConfig)) {
    return createEpubColumnPaginator(book, layoutConfig, measurer) as unknown as NovelPaginatorBase;
  }
  const sourceChapters = book.chapters;
  const chapters = sourceChapters || [];
  const metrics = computeNovelMetrics(layoutConfig);
  const entry = novelPageCache.get(book);
  const layouts = entry?.chapters === sourceChapters ? entry?.layouts : undefined;
  const cachedPages = layouts?.get(metrics.cacheKey);
  if (layouts && cachedPages) {
    layouts.delete(metrics.cacheKey);
    layouts.set(metrics.cacheKey, cachedPages);
    return {
      complete: true,
      cacheKey: metrics.cacheKey,
      pages: cachedPages,
      totalChapters: chapters.length,
      hasPaginatedChapter: chapterIndex => chapterIndex >= 0 && chapterIndex < chapters.length,
      paginateChapter() {},
      *paginateChapterSteps() {},
      repaginateChapter(chapterIndex) {
        return cachedPages.filter(page => page.chapterIndex === chapterIndex);
      },
      buildPages() { return cachedPages; },
      isComplete() { return true; },
      commitCache() { return cachedPages; }
    };
  }

  measurer.style.width = metrics.contentWidth + 'px';
  const proseStyle = resolveProseStyle(layoutConfig as unknown as Parameters<typeof resolveProseStyle>[0], metrics.metrics);
  for (const [name, value] of Object.entries(proseStyle)) {
    measurer.style.setProperty(name, value);
  }
  measurer.style.fontSize = proseStyle['--reader-font-size'];
  measurer.style.fontFamily = proseStyle['--reader-font-family'];
  measurer.style.lineHeight = proseStyle['--reader-line-height'];
  measurer.style.writingMode = proseStyle['--reader-writing-mode'];
  measurer.style.textOrientation = 'mixed';
  measurer.style.letterSpacing = '0.01em';
  // 与纸页正文流同高，保证插图、百分比高度在测量与渲染两侧解析到同一尺寸。
  measurer.style.height = metrics.availableTextHeight + 'px';
  measurer.style.setProperty('--reader-flow-height', metrics.availableTextHeight + 'px');
  measurer.innerHTML = '';

  const chapterPages = new Array(chapters.length);
  let completedChapters = 0;

  function* paginateChapterSteps(chapterIndex: number) {
    const chap = chapters[chapterIndex];
    if (!chap || chap.chmLazy) return;
    if (chapterPages[chapterIndex]) return chapterPages[chapterIndex];
    try {
      const pages = yield* paginateNovelChapter(chap, chapterIndex, measurer, metrics.availableBlockExtent);
      chapterPages[chapterIndex] = pages;
      completedChapters++;
      return pages;
    } finally {
      measurer.innerHTML = '';
    }
  }

  function repaginateChapter(chapterIndex: number) {
    if (chapterIndex < 0 || chapterIndex >= chapters.length) return;
    if (chapterPages[chapterIndex]) {
      chapterPages[chapterIndex] = undefined;
      completedChapters = Math.max(0, completedChapters - 1);
    }
    const cachedEntry = novelPageCache.get(book);
    if (cachedEntry && cachedEntry.chapters === sourceChapters) {
      cachedEntry.layouts.delete(metrics.cacheKey);
    }
    const chap = chapters[chapterIndex];
    if (!chap || chap.chmLazy) return;
    return finishPagination(paginateChapterSteps(chapterIndex));
  }

  function buildPages({ provisional = false }: { provisional?: boolean } = {}) {
    const list: NovelPageEntry[] = [];
    for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
      const chapterPageList = chapterPages[cIdx];
      if (chapterPageList) {
        for (const page of chapterPageList) {
          list.push({
            pageNumber: list.length + 1,
            title: page.title,
            html: page.html,
            chapterIndex: page.chapterIndex
          });
        }
      } else if (provisional) {
        const chap = chapters[cIdx] || {};
        const chapterTitle = chap.title || `第 ${cIdx + 1} 章`;
        list.push({
          pageNumber: list.length + 1,
          title: chapterTitle,
          html: chap.chmLazy ? '' : buildChapterOpener(chapterTitle, cIdx) + (chap.htmlContent || '<p>（本章无正文内容）</p>'),
          chapterIndex: cIdx,
          provisional: true
        });
      }
    }
    return list;
  }

  function isComplete() {
    return completedChapters === chapters.length;
  }

  function commitCache() {
    const pages = buildPages();
    measurer.innerHTML = '';
    if (sourceChapters !== book.chapters || !isComplete()) return pages;
    let entry = novelPageCache.get(book);
    if (!entry || entry.chapters !== sourceChapters) {
      entry = { chapters: sourceChapters, layouts: new Map() };
      novelPageCache.set(book, entry);
    }
    entry.layouts.delete(metrics.cacheKey);
    entry.layouts.set(metrics.cacheKey, pages);
    while (entry.layouts.size > NOVEL_PAGE_CACHE_LIMIT) {
      const oldest = entry.layouts.keys().next().value;
      if (oldest !== undefined) entry.layouts.delete(oldest);
    }
    return pages;
  }

  return {
    complete: false,
    cacheKey: metrics.cacheKey,
    totalChapters: chapters.length,
    hasPaginatedChapter: chapterIndex => Boolean(chapterPages[chapterIndex]),
    paginateChapter: chapterIndex => finishPagination(paginateChapterSteps(chapterIndex)),
    paginateChapterSteps,
    repaginateChapter,
    buildPages,
    isComplete,
    commitCache
  };
}

export function buildActivePages(book: Book, layoutConfig: ReaderLayoutConfig, measurer: HTMLElement): ReaderPage[] {
  return finishPagination(buildActivePageSteps(book, layoutConfig, measurer));
}

export function* buildActivePageSteps(book: Book, layoutConfig: ReaderLayoutConfig, measurer: HTMLElement): Generator<void, ReaderPage[]> {
  if (book.type === 'manga') {
    return trackBookPageUrls(book).items.map((item, idx) => ({
      pageNumber: idx + 1,
      itemRef: item,
      imageWidth: item.imageWidth || 0,
      imageHeight: item.imageHeight || 0
    }));
  }

  if (layoutConfig.direction === 'vertical') {
    return (book.chapters || []).map((chap: ChapterItem, idx) => ({
      pageNumber: idx + 1,
      title: chap.title || `第 ${idx + 1} 节`,
      html: chap.chmLazy ? '' : protectInlineFootnoteMarkersHtml(chap.htmlContent || ''),
      ...(typeof chap.shadowHtml === 'string' ? { shadowHtml: chap.shadowHtml } : {}),
      chapterIndex: idx,
      ...(chap.chmLazy ? { provisional: true } : {})
    }));
  }

  const paginator = createNovelPaginator(book, layoutConfig, measurer);
  if (paginator.complete) return (paginator.pages || []) as ReaderPage[];
  for (let cIdx = 0; cIdx < paginator.totalChapters; cIdx++) {
    yield* paginator.paginateChapterSteps(cIdx);
  }
  const pages = paginator.commitCache();
  measurer.innerHTML = '';
  return pages.map((page) => {
    if (page.type === 'epub-column') {
      return {
        ...page,
        index: page.pageNumber - 1
      };
    }
    return {
      pageNumber: page.pageNumber,
      type: 'novel',
      title: page.title,
      html: page.html,
      htmlContent: page.html,
      chapterIndex: page.chapterIndex,
      index: page.pageNumber - 1
    };
  }) as ReaderPage[];
}
