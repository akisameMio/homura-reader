/* ============================================================================
   HOMURA · 书名排序与同名识别
   ========================================================================== */

import {
  computeBookSearchKey,
  computeTitleSortKey,
  normalizeBookTitle,
  type SearchKey,
  type SortKey
} from './bookTitlesCore.ts';
import { canUseComputeWorker, runComputeTask } from './computeWorkerClient.ts';
import { bookProgressRatio } from './shelfSections.ts';
import type { ReadingProgress } from '../types.ts';

export {
  computeBookSearchKey,
  computeTitleSortKey,
  normalizeBookTitle,
  type SearchKey,
  type SortKey
};

export const MAX_TITLE_CACHE_ENTRIES = 5000;

const titleCollator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
  ignorePunctuation: true
});

const sortKeys = new WeakMap<object, SortKey>();
const searchKeys = new WeakMap<object, SearchKey>();
const sortKeyByTitle = new Map<string, SortKey>();
const searchKeyByCombined = new Map<string, SearchKey>();

function combinedKey(title: string, author: string): string {
  return JSON.stringify([title, author]);
}

function setBounded<V>(map: Map<string, V>, key: string, value: V): void {
  if (!map.has(key) && map.size >= MAX_TITLE_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function bookSearchKey(book: { title?: unknown; author?: unknown }): SearchKey {
  const title = normalizeBookTitle(book.title);
  const author = normalizeBookTitle(book.author);
  const cached = searchKeys.get(book);
  if (cached && cached.title === title && cached.author === author) return cached;

  const combined = combinedKey(title, author);
  const shared = searchKeyByCombined.get(combined);
  if (shared) {
    searchKeys.set(book, shared);
    return shared;
  }

  const key = computeBookSearchKey(title, author);
  setBounded(searchKeyByCombined, combined, key);
  searchKeys.set(book, key);
  return key;
}

/** 书架搜索匹配：支持书名、作者、全拼与拼音首字母（如 yao / yssn 命中《药师少女的独语》）。 */
export function matchesBookQuery(book: { title?: unknown; author?: unknown }, query: unknown): boolean {
  const keyword = normalizeBookTitle(query);
  if (!keyword) return true;
  const key = bookSearchKey(book);
  if (key.title.includes(keyword) || (key.author && key.author.includes(keyword))) return true;
  const compact = keyword.replace(/\s+/gu, '');
  if (!compact || !/^[a-z0-9]+$/i.test(compact)) return false;
  return key.pinyinFull.includes(compact) || key.pinyinInitials.includes(compact);
}

function titleSortKey(book: { title?: unknown }): SortKey {
  const title = normalizeBookTitle(book.title);
  const cached = sortKeys.get(book);
  if (cached && cached.title === title) return cached;

  const shared = sortKeyByTitle.get(title);
  if (shared) {
    sortKeys.set(book, shared);
    return shared;
  }

  const key = computeTitleSortKey(title);
  setBounded(sortKeyByTitle, title, key);
  sortKeys.set(book, key);
  return key;
}

export function compareBookTitles(a: { title?: unknown }, b: { title?: unknown }) {
  const keyA = titleSortKey(a);
  const keyB = titleSortKey(b);
  return keyA.group - keyB.group
    || titleCollator.compare(keyA.phonetic, keyB.phonetic)
    || titleCollator.compare(keyA.title, keyB.title);
}

export function findSameTitleBook(books: { title?: unknown }[], title: unknown) {
  const normalized = normalizeBookTitle(title);
  if (!normalized) return null;
  return books.find(book => normalizeBookTitle(book.title) === normalized) || null;
}

export function sortShelfBooks<T extends { id: string; title?: unknown }>(books: T[], key = 'title', progressMap: Record<string, ReadingProgress> = {}): T[] {
  const list = [...books];
  if (key === 'title') {
    list.sort(compareBookTitles);
  } else if (key === 'lastRead') {
    list.sort((a, b) => ((progressMap[b.id]?.updatedAt || 0) - (progressMap[a.id]?.updatedAt || 0)) || compareBookTitles(a, b));
  } else if (key === 'progress') {
    list.sort((a, b) => (bookProgressRatio(progressMap[b.id]) - bookProgressRatio(progressMap[a.id]))
      || ((progressMap[b.id]?.updatedAt || 0) - (progressMap[a.id]?.updatedAt || 0))
      || compareBookTitles(a, b));
  } else if (key === 'duration') {
    list.sort((a, b) => (Math.max(0, progressMap[b.id]?.readingDurationMs || 0) - Math.max(0, progressMap[a.id]?.readingDurationMs || 0))
      || ((progressMap[b.id]?.updatedAt || 0) - (progressMap[a.id]?.updatedAt || 0))
      || compareBookTitles(a, b));
  }
  return list;
}

export async function prewarmBookTitleKeys(
  items: Array<{ title?: unknown; author?: unknown }>,
  options?: { minCount?: number }
): Promise<number> {
  const minCount = options?.minCount ?? 24;
  if (!Array.isArray(items) || items.length === 0 || !canUseComputeWorker()) return 0;

  const entries: Array<{ title: string; author: string }> = [];
  const seenCombined = new Set<string>();

  for (const item of items) {
    if (!item) continue;
    const title = normalizeBookTitle(item.title);
    const author = normalizeBookTitle(item.author);
    const combined = combinedKey(title, author);
    if (seenCombined.has(combined)) continue;

    if (!sortKeyByTitle.has(title) || !searchKeyByCombined.has(combined)) {
      seenCombined.add(combined);
      entries.push({ title, author });
    }
  }

  if (entries.length === 0 || entries.length < minCount) return 0;

  try {
    const result = await runComputeTask('buildBookTitleIndex', { entries });
    let stored = 0;
    for (const sortKey of result.sortKeys) {
      if (!sortKeyByTitle.has(sortKey.title)) {
        setBounded(sortKeyByTitle, sortKey.title, sortKey);
        stored += 1;
      }
    }
    for (const searchKey of result.searchKeys) {
      const combined = combinedKey(searchKey.title, searchKey.author);
      if (!searchKeyByCombined.has(combined)) {
        setBounded(searchKeyByCombined, combined, searchKey);
        stored += 1;
      }
    }
    return stored;
  } catch {
    // 后台预热失败时静默回退到按需主线程计算，不打断书架加载或导入。
    return 0;
  }
}

export function clearBookTitleCachesForTest(): void {
  sortKeyByTitle.clear();
  searchKeyByCombined.clear();
}
