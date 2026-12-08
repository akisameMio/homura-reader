/* ============================================================================
   HOMURA · PDF 书签目录
   ----------------------------------------------------------------------------
   把 pdf.js 的 outline 树压平成可跳转条目。不 import pdfjs，便于单测；
   dest 解析顺序与 pdf.js 自己的 goToDestination 保持一致：
   字符串 → getDestination()；数组首项是 Ref → getPageIndex()；整数按 0-based 页索引。
   ========================================================================== */

import type { PdfOutlineEntry } from '../types.ts';

/** pdf.js outline 节点与文档方法的最小结构 */
interface PdfOutlineNode {
  title?: unknown;
  dest?: unknown;
  url?: unknown;
  items?: unknown;
}

interface PdfOutlineDoc {
  numPages?: number;
  getOutline?(): Promise<unknown[] | null>;
  getDestination?(id: string): Promise<unknown[] | null>;
  getPageIndex?(ref: unknown): Promise<number>;
}

const DEFAULT_MAX_ENTRIES = 2000;
const DEFAULT_MAX_DEPTH = 8;

function clampBound(value: unknown, fallback: number, min: number, max: number) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

export async function readPdfOutline(
  doc: PdfOutlineDoc | null | undefined,
  options: { maxEntries?: number; maxDepth?: number; signal?: AbortSignal } = {}
): Promise<PdfOutlineEntry[]> {
  const readOutline = doc?.getOutline;
  const signal = options.signal;
  if (!doc || typeof readOutline !== 'function' || signal?.aborted) return [];
  // 闭包里沿用窄化后的引用，避免 TS 在嵌套函数中重新放宽为可空
  const pdfDoc = doc;
  const maxEntries = clampBound(options.maxEntries, DEFAULT_MAX_ENTRIES, 1, DEFAULT_MAX_ENTRIES);
  const maxDepth = clampBound(options.maxDepth, DEFAULT_MAX_DEPTH, 0, DEFAULT_MAX_DEPTH);

  let nodes: unknown[] | null;
  try {
    nodes = await readOutline.call(pdfDoc);
  } catch {
    return [];
  }
  if (!Array.isArray(nodes) || signal?.aborted) return [];

  const destCache = new Map<string, Promise<unknown[] | null>>();
  const refKeyCache = new Map<string, Promise<number | null>>();
  const refObjectCache = new WeakMap<object, Promise<number | null>>();

  function resolveDestinationCached(id: string): Promise<unknown[] | null> {
    if (!pdfDoc.getDestination) return Promise.resolve(null);
    let pending = destCache.get(id);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => pdfDoc.getDestination!(id))
        .catch(() => null);
      destCache.set(id, pending);
    }
    return pending;
  }

  function resolvePageIndexCached(ref: object): Promise<number | null> {
    if (!pdfDoc.getPageIndex) return Promise.resolve(null);
    const candidate = ref as { num?: unknown; gen?: unknown };
    if (typeof candidate.num === 'number' && Number.isFinite(candidate.num)
      && typeof candidate.gen === 'number' && Number.isFinite(candidate.gen)) {
      const key = `${candidate.num}:${candidate.gen}`;
      let pending = refKeyCache.get(key);
      if (!pending) {
        pending = Promise.resolve()
          .then(() => pdfDoc.getPageIndex!(ref))
          .then(resolved => (Number.isSafeInteger(resolved) ? resolved : null))
          .catch(() => null);
        refKeyCache.set(key, pending);
      }
      return pending;
    }
    let pending = refObjectCache.get(ref);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => pdfDoc.getPageIndex!(ref))
        .then(resolved => (Number.isSafeInteger(resolved) ? resolved : null))
        .catch(() => null);
      refObjectCache.set(ref, pending);
    }
    return pending;
  }

  async function resolvePage(dest: unknown): Promise<number | null> {
    if (signal?.aborted) return null;
    let explicit = dest;
    if (typeof explicit === 'string') {
      explicit = await resolveDestinationCached(explicit);
      if (signal?.aborted) return null;
    }
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const ref = explicit[0];
    let index: number | null = null;
    if (typeof ref === 'number' && Number.isSafeInteger(ref)) {
      index = ref;
    } else if (ref && typeof ref === 'object' && pdfDoc.getPageIndex) {
      index = await resolvePageIndexCached(ref);
      if (signal?.aborted) return null;
    }
    if (index == null || index < 0) return null;
    const page = index + 1;
    const total = Number(pdfDoc.numPages) || 0;
    return total > 0 ? Math.min(page, total) : page;
  }

  async function walk(list: unknown, depth: number, limit: number): Promise<PdfOutlineEntry[]> {
    const result: PdfOutlineEntry[] = [];
    if (!Array.isArray(list) || depth > maxDepth || limit <= 0 || signal?.aborted) return result;
    const items = list as PdfOutlineNode[];
    for (let offset = 0; offset < items.length; ) {
      if (result.length >= limit || signal?.aborted) break;
      const batchSize = Math.min(8, limit - result.length);
      const batch = items.slice(offset, offset + batchSize);
      offset += batchSize;
      const ownPages = await Promise.all(
        batch.map(node => (node && typeof node === 'object' ? resolvePage(node.dest) : Promise.resolve(null)))
      );
      if (signal?.aborted) break;
      for (let i = 0; i < batch.length; i++) {
        if (result.length >= limit || signal?.aborted) break;
        const node = batch[i];
        if (!node || typeof node !== 'object') continue;
        const title = typeof node.title === 'string' ? node.title.trim() : '';
        const ownPage = ownPages[i];
        const remaining = limit - result.length;
        const hasOwnEntry = title && ownPage != null;
        const childEntries = depth < maxDepth
          ? await walk(node.items, depth + 1, remaining - (hasOwnEntry ? 1 : 0))
          : [];
        if (signal?.aborted) break;
        // 父节点没有自己的 dest 时，继承第一个可跳转子项的页码
        const page = ownPage ?? childEntries.find(entry => entry.page != null)?.page ?? null;
        if (title && page != null) result.push({ title, page, depth });
        result.push(...childEntries.slice(0, limit - result.length));
      }
    }
    return result;
  }

  const entries = await walk(nodes, 0, maxEntries);
  return signal?.aborted ? [] : entries;
}
