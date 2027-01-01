import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import {
  buildDailyTrend,
  buildReadingHeatmap,
  clampDailyGoalMinutes,
  computeBackfillCheckins,
  computeCheckinStreak,
  computeCurrentStreak,
  computeIdleCappedElapsed,
  computeReadingStatsSnapshot,
  DAILY_GOAL_DEFAULT_MINUTES,
  DAILY_GOAL_MAX_MINUTES,
  DAILY_GOAL_MIN_MINUTES,
  dailyGoalMsFromMinutes,
  formatLocalDateKey,
  isBookFinished,
  READING_IDLE_TIMEOUT_MS,
  shiftLocalDateKey,
  splitReadingIntervalByLocalDay
} from '../src/services/readingStatsAnalytics.ts';
import {
  ReadingStatsStorageError,
  createIndexedDbReadingStatsBackend,
  createMemoryReadingStatsBackend,
  createMemoryReadingStatsPreferences,
  createReadingStatsRepository
} from '../src/services/readingStats.ts';
import { createFakeIndexedDB } from './helpers/fakeIndexedDb.mjs';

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

describe('readingStats 每日目标打卡', () => {
  it('正确裁剪每日目标分钟数并换算毫秒', () => {
    assert.equal(clampDailyGoalMinutes(undefined), DAILY_GOAL_DEFAULT_MINUTES);
    assert.equal(clampDailyGoalMinutes(''), DAILY_GOAL_DEFAULT_MINUTES);
    assert.equal(clampDailyGoalMinutes('abc'), DAILY_GOAL_DEFAULT_MINUTES);
    assert.equal(clampDailyGoalMinutes(0), DAILY_GOAL_MIN_MINUTES);
    assert.equal(clampDailyGoalMinutes(-10), DAILY_GOAL_MIN_MINUTES);
    assert.equal(clampDailyGoalMinutes(999), DAILY_GOAL_MAX_MINUTES);
    assert.equal(clampDailyGoalMinutes(' 30.4 '), 30);
    assert.equal(dailyGoalMsFromMinutes(15), 15 * 60 * 1000);
  });

  it('按打卡日期计算连续天数（含昨日宽容与断签归零）', () => {
    const now = localTs(2026, 12, 15, 21, 0);
    const activeToday = new Set(['2026-12-15', '2026-12-14', '2026-12-13', '2026-12-11']);
    assert.equal(computeCheckinStreak(activeToday, now), 3);

    const activeYesterday = new Set(['2026-12-14', '2026-12-13']);
    assert.equal(computeCheckinStreak(activeYesterday, now), 2);

    const broken = new Set(['2026-12-12', '2026-12-11']);
    assert.equal(computeCheckinStreak(broken, now), 0);
  });

  it('历史打卡认领聚合多书时长并保留已有高目标/低目标快照锁', () => {
    const now = localTs(2026, 12, 15, 21, 0);
    const entries = [
      // 12-13：两本书合计 20 分钟 -> 达到 15 分钟目标
      makeEntry('2026-12-13', 'b1', 8 * 60_000, 'manga'),
      makeEntry('2026-12-13', 'b2', 12 * 60_000, 'novel'),
      // 12-14：只有 10 分钟，但过去按 10 分钟目标已锁定打卡；提高到 30 分钟也不得抹除
      makeEntry('2026-12-14', 'b1', 10 * 60_000, 'manga'),
      // 12-15：目前只有 20 分钟，未达 30 分钟
      makeEntry('2026-12-15', 'b1', 20 * 60_000, 'manga')
    ];
    const existing = [
      { dateKey: '2026-12-14', targetMs: 10 * 60_000, achievedAt: now - 86_400_000 }
    ];

    const backfilled15 = computeBackfillCheckins(entries, existing, 15 * 60_000, now);
    assert.deepEqual(
      backfilled15.map(item => item.dateKey),
      ['2026-12-13', '2026-12-15']
    );

    const backfilled30 = computeBackfillCheckins(entries, existing, 30 * 60_000, now);
    assert.deepEqual(backfilled30, []);
  });

  it('统一快照打卡口径与热力图已打卡标记（未来格不标已打卡）', () => {
    const now = localTs(2026, 12, 15, 21, 0); // 周二
    const entries = [
      makeEntry('2026-12-15', 'b1', 16 * 60_000, 'manga'),
      makeEntry('2026-12-14', 'b1', 5 * 60_000, 'manga')
    ];
    const checkins = [
      { dateKey: '2026-12-14', targetMs: 5 * 60_000, achievedAt: now - 86_400_000 }
    ];

    const snapshot = computeReadingStatsSnapshot(
      [{ id: 'b1', title: '漫画一', type: 'manga', format: 'cbz' }],
      [],
      { b1: { index: 5, total: 20, ratio: 0.25, readingDurationMs: 21 * 60_000, updatedAt: now } },
      entries,
      now,
      { checkins, dailyGoalMinutes: 15 }
    );

    assert.equal(snapshot.dailyGoalMinutes, 15);
    assert.equal(snapshot.dailyGoalMs, 15 * 60_000);
    assert.equal(snapshot.todayCheckedIn, true);
    assert.equal(snapshot.currentStreakDays, 2);
    assert.equal(snapshot.checkedInDaysCount, 2);

    const checkedInDates = new Set(['2026-12-14', '2026-12-15', '2026-12-20']);
    const heatmap = buildReadingHeatmap(entries, 12, now, checkedInDates);
    const todayCell = heatmap.find(c => c.dateKey === '2026-12-15');
    const futureCell = heatmap.find(c => c.dateKey === '2026-12-20');
    const uncheckedPastCell = heatmap.find(c => c.dateKey === '2026-12-10');

    assert.ok(todayCell);
    assert.equal(todayCell.checkedIn, true);
    assert.ok(futureCell);
    assert.equal(futureCell.isFuture, true);
    assert.equal(futureCell.checkedIn, false);
    assert.ok(uncheckedPastCell);
    assert.equal(uncheckedPastCell.checkedIn, false);
  });
});

describe('readingStats 持久化仓储、回填与打卡状态机', () => {
  it('跨午夜 record 拆段、末段挂 pages、24h 截断与零增量 no-op', async () => {
    const endMs = localTs(2026, 12, 14, 0, 10, 0);
    const repo = createReadingStatsRepository({
      backend: createMemoryReadingStatsBackend(),
      preferences: createMemoryReadingStatsPreferences({ dailyGoalMinutes: 60, backfilled: true }),
      now: () => endMs
    });

    const noop = await repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 0, pages: 0, timestampMs: endMs });
    assert.equal(noop.ok, true);
    assert.equal(noop.written.length, 0);

    const res = await repo.record({
      bookId: 'b1',
      bookType: 'novel',
      durationMs: 25 * 60 * 1000,
      pages: 7,
      timestampMs: endMs
    });
    assert.equal(res.ok, true);
    assert.equal(res.written.length, 2);
    assert.equal(res.written[0].dateKey, '2026-12-13');
    assert.equal(res.written[0].durationMs, 15 * 60 * 1000);
    assert.equal(res.written[0].pages, 0);
    assert.equal(res.written[1].dateKey, '2026-12-14');
    assert.equal(res.written[1].durationMs, 10 * 60 * 1000);
    assert.equal(res.written[1].pages, 7);

    // 超过 24h 的单次 flush 应被封顶
    const capped = await repo.record({
      bookId: 'b2',
      bookType: 'manga',
      durationMs: 30 * 60 * 60 * 1000,
      timestampMs: localTs(2026, 12, 14, 12, 0, 0)
    });
    const totalMs = capped.written.reduce((s, item) => s + item.durationMs, 0);
    assert.equal(totalMs, 24 * 60 * 60 * 1000);
  });

  it('Bug 1 & Bug 2 回归：回填瞬态失败绝不标完成且不永久锁死，恢复后可成功补录且不弹庆祝', async () => {
    const nowMs = localTs(2026, 12, 14, 20, 0);
    const baseBackend = createMemoryReadingStatsBackend({
      entries: [
        makeEntry('2026-12-12', 'b1', 20 * 60 * 1000),
        makeEntry('2026-12-13', 'b1', 15 * 60 * 1000),
        makeEntry('2026-12-14', 'b1', 15 * 60 * 1000)
      ]
    });
    let failOnce = true;
    const flakyBackend = {
      ...baseBackend,
      async applyAtomic(scope, reducer) {
        if (failOnce) {
          failOnce = false;
          throw new ReadingStatsStorageError('io', 'transient failure');
        }
        return baseBackend.applyAtomic(scope, reducer);
      }
    };
    const prefs = createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: false });
    const repo = createReadingStatsRepository({
      backend: flakyBackend,
      preferences: prefs,
      now: () => nowMs
    });

    const events = [];
    repo.subscribe(evt => events.push(evt));

    // 第 1 次 load 瞬态失败：不置 loaded、不标 backfilled
    const failed = await repo.load();
    assert.equal(failed.ok, false);
    assert.equal(repo.getState().loaded, false);
    assert.equal(prefs.isCheckinBackfilled(), false);
    assert.equal(events.length, 0);

    // 第 2 次 load 自动恢复：补录 3 天打卡并置 backfilled，但不触发 todayGoalAchieved 庆祝
    const recovered = await repo.load();
    assert.equal(recovered.ok, true);
    assert.equal(recovered.state.loaded, true);
    assert.equal(prefs.isCheckinBackfilled(), true);
    assert.equal(recovered.state.checkins.length, 3);
    assert.equal(events.length, 1);
    assert.equal(events[0].reason, 'loaded');
    assert.equal(events[0].todayGoalAchieved, null);
  });

  it('Bug 3 回归：未 load 前后台 record 首次达标仍读取历史打卡计算精确 streakDays，且不改 loaded', async () => {
    const nowMs = localTs(2026, 12, 14, 21, 0);
    const backend = createMemoryReadingStatsBackend({
      checkins: [
        { dateKey: '2026-12-12', targetMs: 15 * 60 * 1000, achievedAt: nowMs - 2 * 86_400_000 },
        { dateKey: '2026-12-13', targetMs: 15 * 60 * 1000, achievedAt: nowMs - 86_400_000 }
      ]
    });
    const repo = createReadingStatsRepository({
      backend,
      preferences: createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: true }),
      now: () => nowMs
    });

    const events = [];
    repo.subscribe(evt => events.push(evt));

    const res = await repo.record({
      bookId: 'b-tts',
      bookType: 'novel',
      durationMs: 15 * 60 * 1000,
      timestampMs: nowMs
    });
    assert.equal(res.ok, true);
    assert.equal(repo.getState().loaded, false);
    assert.equal(res.todayGoalAchieved?.dateKey, '2026-12-14');
    assert.equal(res.todayGoalAchieved?.streakDays, 3);
    assert.equal(events[0].todayGoalAchieved?.streakDays, 3);
  });

  it('setDailyGoalMinutes 调高不删历史打卡，调低触发今日达标；存储失败时目标偏好仍生效', async () => {
    const nowMs = localTs(2026, 12, 14, 18, 0);
    const baseBackend = createMemoryReadingStatsBackend({
      entries: [makeEntry('2026-12-14', 'b1', 10 * 60 * 1000)],
      checkins: [{ dateKey: '2026-12-13', targetMs: 15 * 60 * 1000, achievedAt: nowMs - 86_400_000 }]
    });
    let failSync = false;
    const backend = {
      ...baseBackend,
      async applyAtomic(scope, reducer) {
        if (failSync) throw new ReadingStatsStorageError('io', 'sync failed');
        return baseBackend.applyAtomic(scope, reducer);
      }
    };
    const prefs = createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: true });
    const repo = createReadingStatsRepository({ backend, preferences: prefs, now: () => nowMs });
    await repo.load();

    // 调高目标不删已有打卡
    const raised = await repo.setDailyGoalMinutes(30);
    assert.equal(raised.ok, true);
    assert.equal(raised.dailyGoalMinutes, 30);
    assert.equal(repo.getState().checkins.length, 1);
    assert.equal(raised.todayGoalAchieved, null);

    // 调低至 10 分钟，今日累计 10 分钟应立刻达标并发射 todayGoalAchieved（连签 2 天）
    const lowered = await repo.setDailyGoalMinutes(10);
    assert.equal(lowered.ok, true);
    assert.equal(lowered.todayGoalAchieved?.dateKey, '2026-12-14');
    assert.equal(lowered.todayGoalAchieved?.streakDays, 2);

    // 同步失败时，偏好更新仍立即生效
    failSync = true;
    const failedGoal = await repo.setDailyGoalMinutes(5);
    assert.equal(failedGoal.ok, false);
    assert.equal(prefs.getDailyGoalMinutes(), 5);
    assert.equal(repo.getState().dailyGoalMinutes, 5);
  });

  it('clear 失败时不假清也不标回填；成功时清空并置位；单订阅者抛错不影响其余订阅者', async () => {
    const nowMs = localTs(2026, 12, 14, 15, 0);
    const baseBackend = createMemoryReadingStatsBackend({
      entries: [makeEntry('2026-12-14', 'b1', 20 * 60 * 1000)],
      checkins: [{ dateKey: '2026-12-14', targetMs: 15 * 60 * 1000, achievedAt: nowMs }]
    });
    let failClear = true;
    const backend = {
      ...baseBackend,
      async clear() {
        if (failClear) throw new ReadingStatsStorageError('io', 'clear failed');
        return baseBackend.clear();
      }
    };
    const prefs = createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: false });
    const repo = createReadingStatsRepository({ backend, preferences: prefs, now: () => nowMs });
    await repo.load();

    // 先把 backfilled 重置为未标记场景以验证 clear 失败不误标
    const prefs2 = createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: false });
    const repo2 = createReadingStatsRepository({ backend, preferences: prefs2, now: () => nowMs });
    const received = [];
    repo2.subscribe(() => { throw new Error('boom'); });
    repo2.subscribe(evt => received.push(evt.reason));

    const badClear = await repo2.clear();
    assert.equal(badClear.ok, false);
    assert.equal(prefs2.isCheckinBackfilled(), false);
    assert.equal(received.length, 0);

    failClear = false;
    const goodClear = await repo2.clear();
    assert.equal(goodClear.ok, true);
    assert.equal(prefs2.isCheckinBackfilled(), true);
    assert.equal(goodClear.state.entries.length, 0);
    assert.equal(goodClear.state.checkins.length, 0);
    assert.deepEqual(received, ['cleared']);
    assert.equal((await baseBackend.readAll()).entries.length, 0);
  });

  it('并发 record 与 clear 严格串行，不会出现清空后幽灵回写', async () => {
    const nowMs = localTs(2026, 12, 14, 16, 0);
    const repo = createReadingStatsRepository({
      backend: createMemoryReadingStatsBackend(),
      preferences: createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: true }),
      now: () => nowMs
    });

    const p1 = repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 60_000, timestampMs: nowMs });
    const p2 = repo.clear();
    const p3 = repo.record({ bookId: 'b2', bookType: 'manga', durationMs: 120_000, timestampMs: nowMs });
    await Promise.all([p1, p2, p3]);

    const finalState = repo.getState();
    assert.equal(finalState.entries.length, 1);
    assert.equal(finalState.entries[0].bookId, 'b2');
    assert.equal(finalState.entries[0].durationMs, 120_000);
  });

  it('IndexedDB 连接失效时自动重置重连，且缺失 checkins store / byDateKey 索引时优雅降级', async () => {
    const prevIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    let openCount = 0;
    const sampleEntries = [
      makeEntry('2026-12-14', 'b1', 60_000),
      makeEntry('2026-12-13', 'b2', 120_000)
    ];
    const healthyDb = createFakeIndexedDB({
      version: 3,
      stores: {
        daily: {
          keyPath: 'key',
          indexes: { byDateKey: 'dateKey', byBookId: 'bookId' },
          records: sampleEntries
        },
        checkins: { keyPath: 'dateKey', records: [] }
      },
      failFirstTransaction: 'InvalidStateError'
    });
    const degradedDb = createFakeIndexedDB({
      version: 3,
      stores: {
        daily: {
          keyPath: 'key',
          indexes: { byBookId: 'bookId' },
          records: sampleEntries
        }
      }
    });
    const dbSequence = [healthyDb, degradedDb];

    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: {
        open(...args) {
          const db = dbSequence[Math.min(openCount, dbSequence.length - 1)];
          openCount += 1;
          return db.open(...args);
        }
      }
    });

    try {
      const backend = createIndexedDbReadingStatsBackend();
      const first = await backend.readAll();
      assert.equal(openCount, 2, '首次 InvalidStateError 后必须重开连接');
      assert.equal(healthyDb.closeCount, 1, '失效连接应被安全关闭');
      assert.equal(first.entries.length, 2);
      assert.deepEqual(first.checkins, []);

      // 缺少 checkins store 且缺少 byDateKey 索引时：纯 daily 写入可降级成功，且 reducer 拿到 checkins 能力为 false
      const updated = await backend.applyAtomic({ dateKeys: ['2026-12-14'] }, (current, capabilities) => {
        assert.equal(capabilities.checkins, false);
        assert.equal(current.entries.length, 1);
        assert.equal(current.entries[0].dateKey, '2026-12-14');
        assert.deepEqual(current.checkins, []);
        const next = { ...current.entries[0], durationMs: current.entries[0].durationMs + 1000 };
        return {
          patch: { putEntries: [next] },
          result: next
        };
      });
      assert.equal(updated.durationMs, 61_000);

      // 缺 checkins store 时写入打卡绝不能静默丢弃并回报成功
      await assert.rejects(
        () => backend.applyAtomic({ dateKeys: ['2026-12-14'] }, (current, capabilities) => {
          assert.equal(capabilities.checkins, false);
          return {
            patch: {
              putCheckins: [{ dateKey: '2026-12-14', targetMs: 60_000, achievedAt: 123 }]
            },
            result: null
          };
        }),
        err => err instanceof ReadingStatsStorageError && err.code === 'io'
      );
    } finally {
      if (prevIndexedDb) Object.defineProperty(globalThis, 'indexedDB', prevIndexedDb);
      else delete globalThis.indexedDB;
    }
  });

  it('armDailyGoalTimer 在 statsStore.load 失败且 loaded 保持 false 时不会陷入死循环', async () => {
    const dom = new JSDOM('<!doctype html><html data-mode="light"><body></body></html>', {
      url: 'http://localhost/'
    });
    const names = ['window', 'document', 'localStorage', 'indexedDB', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'];
    const previous = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
    let openCalls = 0;

    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    Object.defineProperty(dom.window.document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: dom.window });
    Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: dom.window.document });
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: dom.window.localStorage });
    Object.defineProperty(globalThis, 'getComputedStyle', { configurable: true, writable: true, value: dom.window.getComputedStyle.bind(dom.window) });
    Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, writable: true, value: () => 1 });
    Object.defineProperty(globalThis, 'cancelAnimationFrame', { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: {
        open() {
          openCalls += 1;
          const req = { error: new Error('idb failed'), onupgradeneeded: null, onsuccess: null, onerror: null };
          queueMicrotask(() => req.onerror?.());
          return req;
        }
      }
    });

    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
        return nextResolve(specifier, context);
      }
    });
    const pinia = createPinia();
    setActivePinia(pinia);
    let reader;
    try {
      const { useReaderStore } = await import('../src/stores/reader.ts');
      const { useStatsStore } = await import('../src/stores/stats.ts');
      reader = useReaderStore();
      const statsStore = useStatsStore();
      let loadCalls = 0;
      const origLoad = statsStore.load.bind(statsStore);
      statsStore.load = async (force = false) => {
        loadCalls += 1;
        return origLoad(force);
      };

      const book = { id: 'loop-test', title: '测试书', type: 'novel', chapters: [] };
      reader.currentBook = book;
      reader.startReadingTime(book);

      // 连续冲刷多轮微任务，确认不会因 loaded === false 无限重试
      for (let i = 0; i < 20; i += 1) {
        await Promise.resolve();
      }
      assert.equal(statsStore.loaded, false);
      assert.equal(loadCalls, 1, 'statsStore.load 失败后不应无限递归重试');
      assert.equal(openCalls, 1, 'IDB open 失败后不应被 armDailyGoalTimer 循环重试');
    } finally {
      reader?.closeReader?.();
      hook.deregister();
      disposePinia(pinia);
      dom.window.close();
      for (const [name, desc] of previous) {
        if (desc) Object.defineProperty(globalThis, name, desc);
        else delete globalThis[name];
      }
    }
  });

  it('缺少 checkins 写能力的后端：record 仍落盘时长但绝不虚报达成，也不 emit todayGoalAchieved', async () => {
    const nowMs = localTs(2026, 12, 14, 20, 0);
    const base = createMemoryReadingStatsBackend();
    const degradedBackend = {
      ...base,
      applyAtomic(scope, reducer) {
        return base.applyAtomic(scope, current => reducer(current, { checkins: false }));
      }
    };
    const repo = createReadingStatsRepository({
      backend: degradedBackend,
      preferences: createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: true }),
      now: () => nowMs
    });
    const events = [];
    repo.subscribe(evt => events.push(evt));

    const loaded = await repo.load();
    assert.equal(loaded.ok, true);

    const first = await repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 10 * 60 * 1000, timestampMs: nowMs });
    const second = await repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 10 * 60 * 1000, timestampMs: nowMs });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(first.written[0].durationMs, 10 * 60 * 1000);
    assert.equal(second.written[0].durationMs, 20 * 60 * 1000);
    assert.equal(first.todayGoalAchieved, null);
    assert.equal(second.todayGoalAchieved, null);
    assert.equal(repo.getState().checkins.length, 0);

    const lowered = await repo.setDailyGoalMinutes(15);
    assert.equal(lowered.todayGoalAchieved, null);
    const reloaded = await repo.load({ force: true });
    assert.equal(reloaded.ok, true);
    assert.equal(reloaded.state.entries.length, 1);
    assert.equal(reloaded.state.checkins.length, 0);

    assert.equal(events.filter(evt => evt.todayGoalAchieved).length, 0, '打卡无法落盘时不应上报 todayGoalAchieved');
    assert.equal(events.some(evt => evt.reason === 'recorded'), true);
  });

  it('仅缺 checkins 存储区的 v2 旧库升级到 v3：补建存储区并在已回填标记下重跑历史回填', async () => {
    const prevIndexedDb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    const nowMs = localTs(2026, 12, 14, 20, 0);
    const indexedDB = createFakeIndexedDB({
      version: 2,
      stores: {
        daily: {
          keyPath: 'key',
          indexes: { byDateKey: 'dateKey', byBookId: 'bookId' },
          records: [
            makeEntry('2026-12-13', 'b1', 20 * 60 * 1000),
            makeEntry('2026-12-14', 'b1', 10 * 60 * 1000)
          ]
        }
      }
    });
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      writable: true,
      value: indexedDB
    });

    try {
      const backend = createIndexedDbReadingStatsBackend();
      const prefs = createMemoryReadingStatsPreferences({ dailyGoalMinutes: 15, backfilled: true });
      const repo = createReadingStatsRepository({ backend, preferences: prefs, now: () => nowMs });
      const events = [];
      repo.subscribe(evt => events.push(evt));

      const loaded = await repo.load();
      assert.equal(indexedDB.lastRequestedVersion, 3, '应以 v3 打开阅读统计库');
      assert.equal(indexedDB.upgradeEvents, 1);
      assert.equal(indexedDB.stores.has('checkins'), true, '升级回调必须补建 checkins 存储区');
      assert.equal(loaded.ok, true);
      assert.equal(loaded.state.loaded, true);
      assert.deepEqual(loaded.state.checkins.map(c => c.dateKey), ['2026-12-13']);
      assert.equal(prefs.isCheckinBackfilled(), true);
      assert.equal(events.length, 1);
      assert.equal(events[0].todayGoalAchieved, null, '修复回填不应触发庆祝提示');
      assert.equal(backend.consumeCheckinsStoreRepair(), false, '修复信号只能消费一次');

      // 修复后新的记录可正常落盘打卡，不再反复上报达成
      const recorded = await repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 5 * 60 * 1000, timestampMs: nowMs });
      assert.equal(recorded.todayGoalAchieved?.dateKey, '2026-12-14');
      const again = await repo.record({ bookId: 'b1', bookType: 'novel', durationMs: 60 * 1000, timestampMs: nowMs + 1000 });
      assert.equal(again.todayGoalAchieved, null, '已落盘打卡后不应重复上报达成');
      assert.deepEqual(
        [...indexedDB.stores.get('checkins').values()].map(c => c.dateKey).sort(),
        ['2026-12-13', '2026-12-14']
      );
    } finally {
      if (prevIndexedDb) Object.defineProperty(globalThis, 'indexedDB', prevIndexedDb);
      else delete globalThis.indexedDB;
    }
  });

  it('statsStore 对同一 dateKey 的重复达成上报保持首次 achievedAt，新的一天照常更新', async () => {
    const { readingStats } = await import('../src/services/readingStats.ts');
    const prevSubscribe = readingStats.subscribe;
    let emitChange = null;
    readingStats.subscribe = listener => {
      emitChange = listener;
      return () => {};
    };
    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      const { useStatsStore } = await import('../src/stores/stats.ts');
      const statsStore = useStatsStore();
      const state = {
        entries: [],
        checkins: [],
        dailyGoalMinutes: 15,
        dailyGoalMs: 15 * 60 * 1000,
        loaded: true
      };

      emitChange({
        state,
        reason: 'recorded',
        todayGoalAchieved: { dateKey: '2026-12-14', streakDays: 1, achievedAt: 1000 }
      });
      assert.equal(statsStore.recentGoalAchievement?.achievedAt, 1000);
      statsStore.markAchievementSeenInStats();
      assert.equal(statsStore.recentGoalAchievement?.seenInStats, true);

      // 同一天重复上报（例如旧库缺 checkins 存储区时每次冲刷都报“今日首次达成”）不应改写达成状态
      emitChange({
        state,
        reason: 'recorded',
        todayGoalAchieved: { dateKey: '2026-12-14', streakDays: 1, achievedAt: 2000 }
      });
      assert.equal(statsStore.recentGoalAchievement?.achievedAt, 1000);
      assert.equal(statsStore.recentGoalAchievement?.seenInStats, true);

      // 新的一天照常重置并触发
      emitChange({
        state,
        reason: 'recorded',
        todayGoalAchieved: { dateKey: '2026-12-15', streakDays: 2, achievedAt: 3000 }
      });
      assert.equal(statsStore.recentGoalAchievement?.dateKey, '2026-12-15');
      assert.equal(statsStore.recentGoalAchievement?.achievedAt, 3000);
      assert.equal(statsStore.recentGoalAchievement?.seenInStats, false);
    } finally {
      readingStats.subscribe = prevSubscribe;
      disposePinia(pinia);
    }
  });
});
