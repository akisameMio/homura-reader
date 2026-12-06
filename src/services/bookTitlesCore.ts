/* ============================================================================
   HOMURA · 书名/作者拼音索引纯函数核心
   ----------------------------------------------------------------------------
   供主线程 bookTitles 与 Compute Worker 共享的规范化、排序键及拼音检索键
   计算逻辑，仅依赖 pinyin-pro，无 DOM 或 Worker 运行时副作用。
   ========================================================================== */

import { pinyin } from 'pinyin-pro';

export interface SortKey {
  title: string;
  phonetic: string;
  group: number;
}

export interface SearchKey {
  title: string;
  author: string;
  pinyinFull: string;
  pinyinInitials: string;
}

export function normalizeBookTitle(title: unknown): string {
  return String(title || '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function computeTitleSortKey(normalizedTitle: string): SortKey {
  // 使用词组读音处理“重庆”等多音词；书名号等开头标点不参与排序。
  const text = normalizedTitle.replace(/^[\p{P}\p{Z}]+/u, '');
  const phonetic = pinyin(text, { toneType: 'none', type: 'array', nonZh: 'consecutive', v: true }).join('');
  const group = /^[0-9]/.test(phonetic) ? 0 : /^[a-z]/i.test(phonetic) ? 1 : 2;
  return { title: normalizedTitle, phonetic, group };
}

export function computeBookSearchKey(normalizedTitle: string, normalizedAuthor: string): SearchKey {
  const combined = normalizedAuthor ? `${normalizedTitle} ${normalizedAuthor}` : normalizedTitle;
  const pinyinFull = pinyin(combined, { toneType: 'none', type: 'array', nonZh: 'consecutive', v: true })
    .join('')
    .replace(/\s+/gu, '')
    .toLowerCase();
  const pinyinInitials = pinyin(combined, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive', v: true })
    .join('')
    .replace(/\s+/gu, '')
    .toLowerCase();
  return { title: normalizedTitle, author: normalizedAuthor, pinyinFull, pinyinInitials };
}

export function buildBookTitleIndexCore(
  entries: Array<{ title: string; author: string }>
): { sortKeys: SortKey[]; searchKeys: SearchKey[] } {
  const seenTitles = new Set<string>();
  const seenCombined = new Set<string>();
  const sortKeys: SortKey[] = [];
  const searchKeys: SearchKey[] = [];

  for (const entry of entries) {
    const normalizedTitle = normalizeBookTitle(entry.title);
    const normalizedAuthor = normalizeBookTitle(entry.author);

    if (!seenTitles.has(normalizedTitle)) {
      seenTitles.add(normalizedTitle);
      sortKeys.push(computeTitleSortKey(normalizedTitle));
    }

    const combined = `${normalizedTitle}\u0000${normalizedAuthor}`;
    if (!seenCombined.has(combined)) {
      seenCombined.add(combined);
      searchKeys.push(computeBookSearchKey(normalizedTitle, normalizedAuthor));
    }
  }

  return { sortKeys, searchKeys };
}
