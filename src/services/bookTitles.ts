/* ============================================================================
   HOMURA · 书名排序与同名识别
   ========================================================================== */

import { pinyin } from 'pinyin-pro';
import type { ReadingProgress } from '../types.ts';

const titleCollator = new Intl.Collator('en', {
  numeric: true,
  sensitivity: 'base',
  ignorePunctuation: true
});
interface SortKey { title: string; phonetic: string; group: number }
interface SearchKey { title: string; author: string; pinyinFull: string; pinyinInitials: string }
const sortKeys = new WeakMap<object, SortKey>();
const searchKeys = new WeakMap<object, SearchKey>();

export function normalizeBookTitle(title: unknown) {
  return String(title || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function bookSearchKey(book: { title?: unknown; author?: unknown }) {
  const title = normalizeBookTitle(book.title);
  const author = normalizeBookTitle(book.author);
  const cached = searchKeys.get(book);
  if (cached && cached.title === title && cached.author === author) return cached;
  const combined = author ? `${title} ${author}` : title;
  const pinyinFull = pinyin(combined, { toneType: 'none', type: 'array', nonZh: 'consecutive', v: true })
    .join('')
    .replace(/\s+/gu, '')
    .toLowerCase();
  const pinyinInitials = pinyin(combined, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive', v: true })
    .join('')
    .replace(/\s+/gu, '')
    .toLowerCase();
  const key = { title, author, pinyinFull, pinyinInitials };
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

function titleSortKey(book: { title?: unknown }) {
  const title = normalizeBookTitle(book.title);
  const cached = sortKeys.get(book);
  if (cached && cached.title === title) return cached;
  // 使用词组读音处理“重庆”等多音词；书名号等开头标点不参与排序。
  const text = title.replace(/^[\p{P}\p{Z}]+/u, '');
  const phonetic = pinyin(text, { toneType: 'none', type: 'array', nonZh: 'consecutive', v: true }).join('');
  const group = /^[0-9]/.test(phonetic) ? 0 : /^[a-z]/i.test(phonetic) ? 1 : 2;
  const key = { title, phonetic, group };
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
  if (key === 'title') list.sort(compareBookTitles);
  if (key === 'progress') list.sort((a, b) => (progressMap[b.id]?.updatedAt || 0) - (progressMap[a.id]?.updatedAt || 0));
  return list;
}
