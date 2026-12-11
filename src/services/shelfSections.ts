import { resolveBookFormat } from './utils.ts';
import type { Book } from '../types.ts';

export const shelfCategoryFilters = [
  { value: 'all', label: '全部' },
  { value: 'manga', label: '漫画' },
  { value: 'novel', label: '轻小说' },
  { value: 'other', label: '其他' }
] as const;

export const shelfFormatFilters = [
  { value: 'epub', label: 'EPUB' },
  { value: 'cbz', label: 'CBZ' },
  { value: 'pdf', label: 'PDF' },
  { value: 'mobi', label: 'MOBI' },
  { value: 'azw3', label: 'AZW3' },
  { value: 'chm', label: 'CHM' },
  { value: 'txt', label: 'TXT' },
  { value: 'markdown', label: 'Markdown' }
] as const;

export const shelfSortOptions = [
  { value: 'title', label: '书名 · 数字 / 字母 / 拼音' },
  { value: 'recent', label: '最近添加' },
  { value: 'progress', label: '阅读进度' }
] as const;

export function bookShelfCategory(book: Book) {
  const format = resolveBookFormat(book);
  if (format === 'pdf') return 'other';
  if (book.type === 'manga') return 'manga';
  if (['epub', 'txt', 'markdown', 'mobi', 'azw3', 'chm'].includes(format as string) || ['novel', 'epub'].includes(book.type as string)) return 'novel';
  return 'other';
}

export function defaultReadingDirectionForBook(book: Book | null | undefined): 'ltr' | 'rtl' {
  if (!book) return 'ltr';
  return bookShelfCategory(book) === 'manga' ? 'rtl' : 'ltr';
}

export function groupShelfBooks(books: Book[]) {
  return [{ key: 'novel', title: '小说' }, { key: 'manga', title: '漫画' }, { key: 'other', title: '其他' }]
    .map(section => ({ ...section, books: books.filter(book => bookShelfCategory(book) === section.key) }))
    .filter(section => section.books.length);
}
