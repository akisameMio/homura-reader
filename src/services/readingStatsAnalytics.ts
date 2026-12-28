/* ============================================================================
   HOMURA · 阅读统计纯领域计算（无 I/O 叶模块）
   ----------------------------------------------------------------------------
   集中承载日期键、空闲上限裁剪、跨午夜区间拆分、每日目标归一化、连续打卡
   与历史回填计算、7/30 日趋势、12 周热力图及书架统计快照聚合。
   零 I/O、零可变全局状态，严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { bookShelfCategory, hasStartedReading, isBookFinished } from './shelfSections.ts';
import { resolveBookFormat } from './utils.ts';
import type { BookMetadata, Collection, ReadingProgress } from '../types.ts';

export { isBookFinished };

export const READING_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const MAX_SINGLE_FLUSH_MS = 24 * 60 * 60 * 1000;

export const DAILY_GOAL_DEFAULT_MINUTES = 15;
export const DAILY_GOAL_MIN_MINUTES = 1;
export const DAILY_GOAL_MAX_MINUTES = 480;
export const DAILY_GOAL_PRESET_MINUTES = [5, 15, 30, 60] as const;

export type StatsBookType = 'manga' | 'novel';

export interface DailyReadingEntry {
  key: string;
  dateKey: string;
  bookId: string;
  bookType: StatsBookType;
  durationMs: number;
  pages: number;
  updatedAt: number;
}

export interface DailyCheckinRecord {
  dateKey: string;
  targetMs: number;
  achievedAt: number;
}

export interface DailyReadingDelta {
  bookId: string;
  bookType: StatsBookType;
  durationMs: number;
  pages?: number;
  timestampMs?: number;
}

export interface DailyTrendPoint {
  dateKey: string;
  label: string;
  durationMs: number;
  pages: number;
  booksCount: number;
}

export interface HeatmapCell {
  dateKey: string;
  durationMs: number;
  pages: number;
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  isFuture: boolean;
  checkedIn: boolean;
  weekIndex: number;
  dayOfWeek: number;
}

export interface FormatStatItem {
  key: string;
  label: string;
  translatable: boolean;
  count: number;
  durationMs: number;
}

export interface BookRankItem {
  book: BookMetadata;
  durationMs: number;
  percent: number;
  finished: boolean;
  updatedAt: number;
}

export interface CollectionRankItem {
  collection: Collection;
  totalBooks: number;
  finishedBooks: number;
  durationMs: number;
  percent: number;
  coverBook: BookMetadata | null;
}

export interface ReadingStatsSnapshot {
  totalDurationMs: number;
  todayDurationMs: number;
  weekDurationMs: number;
  totalBooks: number;
  finishedBooks: number;
  readingBooks: number;
  unreadBooks: number;
  currentStreakDays: number;
  activeDaysCount: number;
  dailyGoalMinutes: number;
  dailyGoalMs: number;
  todayCheckedIn: boolean;
  checkedInDaysCount: number;
  hasDailyLogs: boolean;
  typeBreakdown: {
    manga: { count: number; durationMs: number };
    novel: { count: number; durationMs: number };
  };
  formatBreakdown: FormatStatItem[];
  topBooks: BookRankItem[];
  collectionRankings: CollectionRankItem[];
}

export function formatLocalDateKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function shiftLocalDateKey(dateKey: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return formatLocalDateKey(Date.now());
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const shifted = new Date(year, month, day + deltaDays, 12, 0, 0, 0);
  return formatLocalDateKey(shifted.getTime());
}

export function splitReadingIntervalByLocalDay(
  endMs: number,
  durationMs: number
): Array<{ dateKey: string; durationMs: number }> {
  if (!Number.isFinite(endMs) || !Number.isFinite(durationMs) || durationMs <= 0) return [];
  const total = Math.min(MAX_SINGLE_FLUSH_MS, Math.round(durationMs));
  if (total <= 0) return [];
  const end = Math.round(endMs);
  let cursor = end - total;
  const segments: Array<{ dateKey: string; durationMs: number }> = [];

  while (cursor < end) {
    const current = new Date(cursor);
    const nextMidnight = new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + 1,
      0,
      0,
      0,
      0
    ).getTime();
    const segmentEnd = Math.min(end, nextMidnight);
    if (segmentEnd <= cursor) break;
    segments.push({
      dateKey: formatLocalDateKey(cursor),
      durationMs: segmentEnd - cursor
    });
    cursor = segmentEnd;
  }
  return segments;
}

export function computeIdleCappedElapsed(
  sinceMs: number,
  nowMs: number,
  lastActivityMs: number,
  idleTimeoutMs = READING_IDLE_TIMEOUT_MS
): number {
  if (!Number.isFinite(sinceMs) || !Number.isFinite(nowMs) || !Number.isFinite(lastActivityMs)) {
    return 0;
  }
  const timeout = Number.isFinite(idleTimeoutMs) && idleTimeoutMs >= 0 ? idleTimeoutMs : READING_IDLE_TIMEOUT_MS;
  const effectiveEnd = Math.min(nowMs, lastActivityMs + timeout);
  return Math.max(0, Math.floor(effectiveEnd - sinceMs));
}

function progressPercentOf(progress: ReadingProgress | undefined | null): number {
  if (!progress) return 0;
  if (typeof progress.ratio === 'number' && Number.isFinite(progress.ratio)) {
    return Math.max(0, Math.min(100, Math.round(progress.ratio * 100)));
  }
  const total = typeof progress.total === 'number' && Number.isFinite(progress.total) ? progress.total : 0;
  const index = typeof progress.index === 'number' && Number.isFinite(progress.index) ? progress.index : -1;
  if (total > 0 && index >= 0) {
    if (total === 1) return 100;
    return Math.max(0, Math.min(100, Math.round((index / (total - 1)) * 100)));
  }
  return 0;
}

export function resolveStatsBookType(book: BookMetadata): StatsBookType {
  if (book.type === 'manga' || bookShelfCategory(book) === 'manga') return 'manga';
  return 'novel';
}

const FORMAT_LABELS: Record<string, { label: string; translatable: boolean }> = {
  epub: { label: 'EPUB', translatable: false },
  cbz: { label: 'CBZ', translatable: false },
  pdf: { label: 'PDF', translatable: false },
  mobi: { label: 'MOBI', translatable: false },
  azw3: { label: 'AZW3', translatable: false },
  chm: { label: 'CHM', translatable: false },
  txt: { label: 'TXT', translatable: false },
  markdown: { label: 'Markdown', translatable: false },
  images: { label: '图片', translatable: true }
};

export function clampDailyGoalMinutes(value: unknown): number {
  const num = typeof value === 'string'
    ? (value.trim() ? Number(value.trim()) : Number.NaN)
    : Number(value);
  if (!Number.isFinite(num)) return DAILY_GOAL_DEFAULT_MINUTES;
  return Math.min(DAILY_GOAL_MAX_MINUTES, Math.max(DAILY_GOAL_MIN_MINUTES, Math.round(num)));
}

export function dailyGoalMsFromMinutes(minutes: number): number {
  return clampDailyGoalMinutes(minutes) * 60 * 1000;
}

export function computeCheckinStreak(checkedInDates: ReadonlySet<string>, nowMs = Date.now()): number {
  const todayKey = formatLocalDateKey(nowMs);
  const yesterdayKey = shiftLocalDateKey(todayKey, -1);
  let cursor = checkedInDates.has(todayKey)
    ? todayKey
    : checkedInDates.has(yesterdayKey)
      ? yesterdayKey
      : '';
  if (!cursor) return 0;

  let streak = 0;
  while (checkedInDates.has(cursor)) {
    streak += 1;
    cursor = shiftLocalDateKey(cursor, -1);
  }
  return streak;
}

export function computeBackfillCheckins(
  entries: readonly DailyReadingEntry[],
  existingCheckins: readonly DailyCheckinRecord[],
  goalMs: number,
  nowMs = Date.now()
): DailyCheckinRecord[] {
  const normalizedGoalMs = Math.max(
    1,
    Math.round(Number.isFinite(goalMs) ? goalMs : dailyGoalMsFromMinutes(DAILY_GOAL_DEFAULT_MINUTES))
  );
  const existingKeys = new Set(existingCheckins.map(item => item.dateKey));
  const byDate = new Map<string, { durationMs: number; updatedAt: number }>();

  for (const entry of entries) {
    if (!entry?.dateKey) continue;
    const prev = byDate.get(entry.dateKey) ?? { durationMs: 0, updatedAt: 0 };
    prev.durationMs += Math.max(0, entry.durationMs || 0);
    if (typeof entry.updatedAt === 'number' && entry.updatedAt > prev.updatedAt) {
      prev.updatedAt = entry.updatedAt;
    }
    byDate.set(entry.dateKey, prev);
  }

  const additions: DailyCheckinRecord[] = [];
  const sortedDates = Array.from(byDate.keys()).sort();
  for (const dateKey of sortedDates) {
    if (existingKeys.has(dateKey)) continue;
    const agg = byDate.get(dateKey);
    if (!agg || agg.durationMs < normalizedGoalMs) continue;
    additions.push({
      dateKey,
      targetMs: normalizedGoalMs,
      achievedAt: agg.updatedAt > 0 ? agg.updatedAt : nowMs
    });
  }
  return additions;
}

export function computeCurrentStreak(dailyTotals: Map<string, number>, nowMs = Date.now()): number {
  const todayKey = formatLocalDateKey(nowMs);
  const yesterdayKey = shiftLocalDateKey(todayKey, -1);
  let cursor = (dailyTotals.get(todayKey) ?? 0) > 0
    ? todayKey
    : (dailyTotals.get(yesterdayKey) ?? 0) > 0
      ? yesterdayKey
      : '';
  if (!cursor) return 0;

  let streak = 0;
  while ((dailyTotals.get(cursor) ?? 0) > 0) {
    streak += 1;
    cursor = shiftLocalDateKey(cursor, -1);
  }
  return streak;
}

function shortDateLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  return `${Number(match[2])}/${Number(match[3])}`;
}

export function buildDailyTrend(
  entries: readonly DailyReadingEntry[],
  days: 7 | 30,
  nowMs = Date.now()
): DailyTrendPoint[] {
  const todayKey = formatLocalDateKey(nowMs);
  const byDate = new Map<string, { durationMs: number; pages: number; books: Set<string> }>();
  for (const entry of entries) {
    if (!entry?.dateKey) continue;
    let bucket = byDate.get(entry.dateKey);
    if (!bucket) {
      bucket = { durationMs: 0, pages: 0, books: new Set() };
      byDate.set(entry.dateKey, bucket);
    }
    if (entry.durationMs > 0) {
      bucket.durationMs += entry.durationMs;
      bucket.books.add(entry.bookId);
    }
    if (entry.pages > 0) {
      bucket.pages += entry.pages;
      bucket.books.add(entry.bookId);
    }
  }

  const points: DailyTrendPoint[] = [];
  for (let offset = days - 1; offset >= 0; offset--) {
    const dateKey = shiftLocalDateKey(todayKey, -offset);
    const bucket = byDate.get(dateKey);
    points.push({
      dateKey,
      label: shortDateLabel(dateKey),
      durationMs: bucket?.durationMs ?? 0,
      pages: bucket?.pages ?? 0,
      booksCount: bucket?.books.size ?? 0
    });
  }
  return points;
}

export function buildReadingHeatmap(
  entries: readonly DailyReadingEntry[],
  weeks = 12,
  nowMs = Date.now(),
  checkedInDates?: ReadonlySet<string>
): HeatmapCell[] {
  const normalizedWeeks = Math.max(1, Math.floor(weeks));
  const todayKey = formatLocalDateKey(nowMs);
  const todayDate = new Date(nowMs);
  const currentDayOfWeek = (todayDate.getDay() + 6) % 7; // Mon=0 .. Sun=6
  const totalDays = normalizedWeeks * 7;
  const startOffset = -((normalizedWeeks - 1) * 7 + currentDayOfWeek);

  const byDate = new Map<string, { durationMs: number; pages: number }>();
  for (const entry of entries) {
    if (!entry?.dateKey) continue;
    const prev = byDate.get(entry.dateKey) ?? { durationMs: 0, pages: 0 };
    prev.durationMs += Math.max(0, entry.durationMs || 0);
    prev.pages += Math.max(0, entry.pages || 0);
    byDate.set(entry.dateKey, prev);
  }

  const cellsRaw: Array<{ dateKey: string; durationMs: number; pages: number; isToday: boolean; isFuture: boolean; weekIndex: number; dayOfWeek: number }> = [];
  const positiveDurations: number[] = [];

  for (let i = 0; i < totalDays; i++) {
    const offset = startOffset + i;
    const dateKey = shiftLocalDateKey(todayKey, offset);
    const isFuture = offset > 0;
    const stat = isFuture ? undefined : byDate.get(dateKey);
    const durationMs = stat?.durationMs ?? 0;
    const pages = stat?.pages ?? 0;
    if (!isFuture && durationMs > 0) positiveDurations.push(durationMs);
    cellsRaw.push({
      dateKey,
      durationMs,
      pages,
      isToday: offset === 0,
      isFuture,
      weekIndex: Math.floor(i / 7),
      dayOfWeek: i % 7
    });
  }

  positiveDurations.sort((a, b) => a - b);
  const maxDuration = positiveDurations[positiveDurations.length - 1] ?? 0;
  const q1 = positiveDurations[Math.floor((positiveDurations.length - 1) * 0.25)] ?? 0;
  const q2 = positiveDurations[Math.floor((positiveDurations.length - 1) * 0.5)] ?? 0;
  const q3 = positiveDurations[Math.floor((positiveDurations.length - 1) * 0.75)] ?? 0;

  return cellsRaw.map(cell => {
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (!cell.isFuture && cell.durationMs > 0 && maxDuration > 0) {
      if (q1 === maxDuration) {
        level = 3;
      } else if (cell.durationMs <= q1) {
        level = 1;
      } else if (cell.durationMs <= q2) {
        level = 2;
      } else if (cell.durationMs <= q3) {
        level = 3;
      } else {
        level = 4;
      }
    }
    return {
      ...cell,
      checkedIn: !cell.isFuture && Boolean(checkedInDates?.has(cell.dateKey)),
      level
    };
  });
}

export function computeReadingStatsSnapshot(
  books: readonly BookMetadata[],
  collections: readonly Collection[],
  progressMap: Record<string, ReadingProgress>,
  dailyEntries: readonly DailyReadingEntry[],
  nowMs = Date.now(),
  options?: { checkins?: readonly DailyCheckinRecord[]; dailyGoalMinutes?: number }
): ReadingStatsSnapshot {
  const todayKey = formatLocalDateKey(nowMs);
  const weekKeys = new Set<string>();
  for (let i = 0; i < 7; i++) weekKeys.add(shiftLocalDateKey(todayKey, -i));

  const dailyTotals = new Map<string, number>();
  const dailyDurationByBook = new Map<string, number>();
  const typeDuration = { manga: 0, novel: 0 };
  const typeCount = { manga: 0, novel: 0 };
  let todayDurationMs = 0;
  let weekDurationMs = 0;
  let hasDailyLogs = false;

  for (const entry of dailyEntries) {
    if (!entry) continue;
    const duration = Math.max(0, entry.durationMs || 0);
    const pages = Math.max(0, entry.pages || 0);
    if (duration > 0 || pages > 0) hasDailyLogs = true;
    if (duration <= 0) continue;

    dailyTotals.set(entry.dateKey, (dailyTotals.get(entry.dateKey) ?? 0) + duration);
    dailyDurationByBook.set(entry.bookId, (dailyDurationByBook.get(entry.bookId) ?? 0) + duration);
    if (entry.dateKey === todayKey) todayDurationMs += duration;
    if (weekKeys.has(entry.dateKey)) weekDurationMs += duration;
    if (entry.bookType === 'manga') typeDuration.manga += duration;
    else typeDuration.novel += duration;
  }

  let finishedBooks = 0;
  let readingBooks = 0;
  let unreadBooks = 0;
  const bookMap = new Map<string, BookMetadata>();
  const formatMap = new Map<string, FormatStatItem>();
  const rankedCandidates: BookRankItem[] = [];

  for (const book of books) {
    bookMap.set(book.id, book);
    const progress = progressMap[book.id];
    const bookDurationMs = Math.max(0, progress?.readingDurationMs ?? 0);
    const loggedMs = dailyDurationByBook.get(book.id) ?? 0;
    const preLogMs = Math.max(0, bookDurationMs - loggedMs);
    const statsType = resolveStatsBookType(book);

    typeCount[statsType] += 1;
    typeDuration[statsType] += preLogMs;

    if (isBookFinished(progress)) finishedBooks += 1;
    else if (hasStartedReading(progress)) readingBooks += 1;
    else unreadBooks += 1;

    const rawFormat = String(resolveBookFormat(book) || '').toLowerCase();
    const formatMeta = FORMAT_LABELS[rawFormat] ?? { label: '其他', translatable: true };
    const formatKey = rawFormat && FORMAT_LABELS[rawFormat] ? rawFormat : 'other';
    let formatItem = formatMap.get(formatKey);
    if (!formatItem) {
      formatItem = {
        key: formatKey,
        label: formatMeta.label,
        translatable: formatMeta.translatable,
        count: 0,
        durationMs: 0
      };
      formatMap.set(formatKey, formatItem);
    }
    formatItem.count += 1;
    formatItem.durationMs += bookDurationMs;

    if (bookDurationMs > 0) {
      rankedCandidates.push({
        book,
        durationMs: bookDurationMs,
        percent: progressPercentOf(progress),
        finished: isBookFinished(progress),
        updatedAt: typeof progress?.updatedAt === 'number' ? progress.updatedAt : 0
      });
    }
  }

  rankedCandidates.sort((a, b) => (b.durationMs - a.durationMs) || (b.updatedAt - a.updatedAt));

  const formatBreakdown = Array.from(formatMap.values()).sort(
    (a, b) => (b.count - a.count) || (b.durationMs - a.durationMs) || a.key.localeCompare(b.key)
  );

  const collectionRankings: CollectionRankItem[] = [];
  for (const collection of collections) {
    const validBooks = collection.bookIds
      .map(id => bookMap.get(id))
      .filter((item): item is BookMetadata => !!item);
    if (!validBooks.length) continue;
    let durationMs = 0;
    let finished = 0;
    let ratioSum = 0;
    for (const item of validBooks) {
      const progress = progressMap[item.id];
      durationMs += Math.max(0, progress?.readingDurationMs ?? 0);
      if (isBookFinished(progress)) finished += 1;
      ratioSum += progressPercentOf(progress) / 100;
    }
    const coverBook = validBooks.find(item => item.cover || item.hasCover || item.hasCustomCover) ?? validBooks[0] ?? null;
    collectionRankings.push({
      collection,
      totalBooks: validBooks.length,
      finishedBooks: finished,
      durationMs,
      percent: Math.max(0, Math.min(100, Math.round((ratioSum / validBooks.length) * 100))),
      coverBook
    });
  }
  collectionRankings.sort(
    (a, b) => (b.durationMs - a.durationMs) || (b.finishedBooks - a.finishedBooks) || (b.totalBooks - a.totalBooks)
  );

  let activeDaysCount = 0;
  for (const total of dailyTotals.values()) {
    if (total > 0) activeDaysCount += 1;
  }

  const dailyGoalMinutes = clampDailyGoalMinutes(options?.dailyGoalMinutes ?? DAILY_GOAL_DEFAULT_MINUTES);
  const dailyGoalMs = dailyGoalMsFromMinutes(dailyGoalMinutes);
  let currentStreakDays: number;
  let todayCheckedIn: boolean;
  let checkedInDaysCount: number;

  if (options?.checkins !== undefined) {
    const checkedInDates = new Set(options.checkins.map(item => item.dateKey));
    if (todayDurationMs >= dailyGoalMs) checkedInDates.add(todayKey);
    currentStreakDays = computeCheckinStreak(checkedInDates, nowMs);
    todayCheckedIn = checkedInDates.has(todayKey);
    checkedInDaysCount = checkedInDates.size;
  } else {
    currentStreakDays = computeCurrentStreak(dailyTotals, nowMs);
    todayCheckedIn = todayDurationMs >= dailyGoalMs;
    checkedInDaysCount = 0;
  }

  return {
    totalDurationMs: typeDuration.manga + typeDuration.novel,
    todayDurationMs,
    weekDurationMs,
    totalBooks: books.length,
    finishedBooks,
    readingBooks,
    unreadBooks,
    currentStreakDays,
    activeDaysCount,
    dailyGoalMinutes,
    dailyGoalMs,
    todayCheckedIn,
    checkedInDaysCount,
    hasDailyLogs,
    typeBreakdown: {
      manga: { count: typeCount.manga, durationMs: typeDuration.manga },
      novel: { count: typeCount.novel, durationMs: typeDuration.novel }
    },
    formatBreakdown,
    topBooks: rankedCandidates.slice(0, 5),
    collectionRankings
  };
}
