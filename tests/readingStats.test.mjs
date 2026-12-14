import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDailyTrend,
  buildReadingHeatmap,
  computeCurrentStreak,
  computeIdleCappedElapsed,
  computeReadingStatsSnapshot,
  formatLocalDateKey,
  isBookFinished,
  READING_IDLE_TIMEOUT_MS,
  shiftLocalDateKey,
  splitReadingIntervalByLocalDay
} from '../src/services/readingStats.ts';

function localTs(year, month, day, hour = 12, minute = 0, second = 0) {
  return new Date(year, month - 1, day, hour, minute, second, 0).getTime();
}

function makeEntry(dateKey, bookId, durationMs, bookType = 'novel', pages = 0) {
  return {
    key: `${dateKey}:${bookId}`,
    dateKey,
    bookId,
    bookType,
    durationMs,
    pages,
    updatedAt: Date.now()
  };
}

describe('readingStats 日期与空闲上限工具', () => {
  it('正确格式化并按本地自然日平移日期键', () => {
    const ts = localTs(2026, 3, 1, 9, 30);
    const key = formatLocalDateKey(ts);
    assert.equal(key, '2026-03-01');
    assert.equal(shiftLocalDateKey(key, -1), '2026-02-28');
    assert.equal(shiftLocalDateKey(key, 1), '2026-03-02');
  });

  it('跨午夜阅读段按本地零点精准拆分为多日增量', () => {
    // 2026-12-14 00:10:00 结束，持续 25 分钟 → 15 分钟在 12-13，10 分钟在 12-14
    const endMs = localTs(2026, 12, 14, 0, 10, 0);
    const segments = splitReadingIntervalByLocalDay(endMs, 25 * 60 * 1000);
    assert.deepEqual(segments, [
      { dateKey: '2026-12-13', durationMs: 15 * 60 * 1000 },
      { dateKey: '2026-12-14', durationMs: 10 * 60 * 1000 }
    ]);

    assert.deepEqual(splitReadingIntervalByLocalDay(endMs, 0), []);
    assert.deepEqual(splitReadingIntervalByLocalDay(endMs, -500), []);
    assert.deepEqual(splitReadingIntervalByLocalDay(Number.NaN, 1000), []);
  });

  it('空闲超时裁剪在 5 分钟内完整计入，超过上限则截断', () => {
    const since = 1000;
    const lastActivity = 61_000;
    assert.equal(
      computeIdleCappedElapsed(since, 121_000, lastActivity, READING_IDLE_TIMEOUT_MS),
      120_000
    );
    assert.equal(
      computeIdleCappedElapsed(since, lastActivity + READING_IDLE_TIMEOUT_MS + 600_000, lastActivity, READING_IDLE_TIMEOUT_MS),
      lastActivity + READING_IDLE_TIMEOUT_MS - since
    );
    assert.equal(computeIdleCappedElapsed(10_000, 5_000, 5_000), 0);
  });

  it('统一已读完判定口径', () => {
    assert.equal(isBookFinished(undefined), false);
    assert.equal(isBookFinished({ ratio: 0.97, index: 97, total: 100 }), false);
    assert.equal(isBookFinished({ ratio: 0.98, index: 97, total: 100 }), true);
    assert.equal(isBookFinished({ ratio: 0.5, index: 9, total: 10 }), true);
    assert.equal(isBookFinished({ ratio: 0, index: 0, total: 1 }), true);
  });
});

describe('readingStats 趋势、热力图与看板快照聚合', () => {
  it('正确计算当前连续阅读天数（含今日未读但昨日已读的宽容）', () => {
    const now = localTs(2026, 12, 14, 20, 0);
    const activeToday = new Map([
      ['2026-12-14', 60_000],
      ['2026-12-13', 120_000],
      ['2026-12-12', 30_000],
      ['2026-12-10', 90_000]
    ]);
    assert.equal(computeCurrentStreak(activeToday, now), 3);

    const activeYesterday = new Map([
      ['2026-12-13', 120_000],
      ['2026-12-12', 30_000]
    ]);
    assert.equal(computeCurrentStreak(activeYesterday, now), 2);

    const broken = new Map([['2026-12-11', 120_000]]);
    assert.equal(computeCurrentStreak(broken, now), 0);
  });

  it('构建连续补零的 7 日趋势与 12 周热力图矩阵', () => {
    const now = localTs(2026, 12, 14, 20, 0);
    const entries = [
      makeEntry('2026-12-14', 'b1', 100_000, 'manga', 12),
      makeEntry('2026-12-14', 'b2', 200_000, 'novel', 5),
      makeEntry('2026-12-10', 'b1', 50_000, 'manga', 4),
      makeEntry('2026-12-01', 'b2', 400_000, 'novel', 18)
    ];

    const trend7 = buildDailyTrend(entries, 7, now);
    assert.equal(trend7.length, 7);
    assert.equal(trend7[0].dateKey, '2026-12-08');
    assert.equal(trend7[6].dateKey, '2026-12-14');
    assert.equal(trend7[6].durationMs, 300_000);
    assert.equal(trend7[6].pages, 17);
    assert.equal(trend7[6].booksCount, 2);
    assert.equal(trend7[2].dateKey, '2026-12-10');
    assert.equal(trend7[2].durationMs, 50_000);

    const heatmap = buildReadingHeatmap(entries, 12, now);
    assert.equal(heatmap.length, 84);
    const todayCell = heatmap.find(c => c.dateKey === '2026-12-14');
    assert.ok(todayCell);
    assert.equal(todayCell.isToday, true);
    assert.equal(todayCell.isFuture, false);
    assert.ok(todayCell.level >= 1 && todayCell.level <= 4);
    // 2026-12-14 是周一（dayOfWeek = 0），同周二至周日应标为 isFuture
    assert.equal(heatmap[83].isFuture, true);
    assert.equal(heatmap[83].level, 0);
  });

  it('历史累计时长与新增每日日志去重合并，并保留已删书日志', () => {
    const now = localTs(2026, 12, 14, 20, 0);
    const books = [
      { id: 'm1', title: '漫画一', type: 'manga', format: 'cbz' },
      { id: 'n1', title: '小说一', type: 'novel', format: 'epub' },
      { id: 'n2', title: '小说二', type: 'novel', format: 'txt' }
    ];
    const collections = [
      { id: 'c1', title: '周末连载', bookIds: ['m1', 'n1', 'missing_book'] }
    ];
    const progressMap = {
      // m1：总时长 500s，其中 200s 有每日日志，说明升级前已有 300s 历史累计
      m1: { index: 99, total: 100, ratio: 0.99, readingDurationMs: 500_000, updatedAt: now },
      // n1：全在本次升级前累计，每日日志为空
      n1: { index: 5, total: 20, ratio: 0.25, readingDurationMs: 120_000, updatedAt: now - 86_400_000 }
    };
    const dailyEntries = [
      makeEntry('2026-12-14', 'm1', 200_000, 'manga', 10),
      // 已从书架删除的一本漫画，日志应保留在总时长、今日/本周与类型时长中，但不进入单书排行
      makeEntry('2026-12-13', 'deleted_m', 180_000, 'manga', 8)
    ];

    const snapshot = computeReadingStatsSnapshot(books, collections, progressMap, dailyEntries, now);

    // 500s (m1 含300s历史+200s日志) + 120s (n1 历史) + 180s (已删书日志) = 800s
    assert.equal(snapshot.totalDurationMs, 800_000);
    assert.equal(snapshot.todayDurationMs, 200_000);
    assert.equal(snapshot.weekDurationMs, 380_000);
    assert.equal(snapshot.totalBooks, 3);
    assert.equal(snapshot.finishedBooks, 1);
    assert.equal(snapshot.readingBooks, 1);
    assert.equal(snapshot.unreadBooks, 1);
    assert.equal(snapshot.currentStreakDays, 2);
    assert.equal(snapshot.activeDaysCount, 2);
    assert.equal(snapshot.hasDailyLogs, true);

    assert.deepEqual(snapshot.typeBreakdown, {
      manga: { count: 1, durationMs: 680_000 },
      novel: { count: 2, durationMs: 120_000 }
    });

    assert.deepEqual(snapshot.topBooks.map(item => item.book.id), ['m1', 'n1']);
    assert.equal(snapshot.collectionRankings.length, 1);
    assert.equal(snapshot.collectionRankings[0].totalBooks, 2);
    assert.equal(snapshot.collectionRankings[0].finishedBooks, 1);
    assert.equal(snapshot.collectionRankings[0].durationMs, 620_000);
  });
});
