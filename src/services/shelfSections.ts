import { resolveBookFormat } from './utils.ts';
import type { Book, ReadingProgress } from '../types.ts';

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
  { value: 'markdown', label: 'Markdown' },
  { value: 'images', label: '图片' }
] as const;

export type BookReadingStatus = 'unread' | 'reading' | 'finished';

export const shelfStatusFilters = [
  { value: 'all', label: '不限' },
  { value: 'unread', label: '未开始' },
  { value: 'reading', label: '阅读中' },
  { value: 'finished', label: '已读完' }
] as const;

export const shelfSortOptions = [
  { value: 'title', label: '书名' },
  { value: 'recent', label: '最近添加' },
  { value: 'lastRead', label: '最近阅读' },
  { value: 'progress', label: '阅读进度' },
  { value: 'duration', label: '阅读时长' }
] as const;

export function isBookFinished(progress: ReadingProgress | undefined | null): boolean {
  if (!progress) return false;
  const ratio = typeof progress.ratio === 'number' && Number.isFinite(progress.ratio) ? progress.ratio : null;
  if (ratio !== null && ratio >= 0.98) return true;
  const total = typeof progress.total === 'number' && Number.isFinite(progress.total) ? progress.total : 0;
  const index = typeof progress.index === 'number' && Number.isFinite(progress.index) ? progress.index : -1;
  return total > 0 && index >= total - 1;
}

export function hasStartedReading(progress: ReadingProgress | undefined | null): boolean {
  if (!progress) return false;
  if ((progress.readingDurationMs ?? 0) > 0) return true;
  if (typeof progress.ratio === 'number' && progress.ratio > 0) return true;
  if (typeof progress.index === 'number' && progress.index > 0) return true;
  return typeof progress.chapterIndex === 'number';
}

export function bookReadingStatus(progress: ReadingProgress | undefined | null): BookReadingStatus {
  if (isBookFinished(progress)) return 'finished';
  if (hasStartedReading(progress)) return 'reading';
  return 'unread';
}

export function bookProgressRatio(progress: ReadingProgress | undefined | null): number {
  if (!progress) return 0;
  if (isBookFinished(progress)) return 1;
  if (typeof progress.ratio === 'number' && Number.isFinite(progress.ratio)) {
    return Math.max(0, Math.min(1, progress.ratio));
  }
  const total = typeof progress.total === 'number' && Number.isFinite(progress.total) ? progress.total : 0;
  const index = typeof progress.index === 'number' && Number.isFinite(progress.index) ? progress.index : -1;
  if (total > 0 && index >= 0) {
    if (total === 1) return 1;
    return Math.max(0, Math.min(1, index / (total - 1)));
  }
  return 0;
}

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
