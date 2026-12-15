/* ============================================================================
   HOMURA · 阅读统计 Store
   ----------------------------------------------------------------------------
   管理每日阅读日志与打卡记录加载、目标偏好、增量合并订阅与手动清空。
   ========================================================================== */

import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import {
  clearDailyReadingEntries,
  computeCheckinStreak,
  dailyGoalMsFromMinutes,
  formatLocalDateKey,
  hasBackfilledDailyCheckins,
  listDailyCheckins,
  listDailyReadingEntries,
  markDailyCheckinsBackfilled,
  onReadingStatsChanged,
  readDailyGoalMinutes,
  syncCheckinsWithGoal,
  writeDailyGoalMinutes,
  type DailyCheckinRecord,
  type DailyReadingEntry
} from '../services/readingStats.ts';

export interface RecentGoalAchievement {
  dateKey: string;
  streakDays: number;
  achievedAt: number;
  seenInStats: boolean;
}

export const useStatsStore = defineStore('stats', () => {
  const dailyEntries = shallowRef<DailyReadingEntry[]>([]);
  const checkins = shallowRef<DailyCheckinRecord[]>([]);
  const dailyGoalMinutes = ref<number>(readDailyGoalMinutes());
  const dailyGoalMs = computed(() => dailyGoalMsFromMinutes(dailyGoalMinutes.value));
  const recentGoalAchievement = shallowRef<RecentGoalAchievement | null>(null);
  const loaded = ref(false);
  const loading = ref(false);
  let loadPromise: Promise<void> | null = null;

  function mergeCheckins(items: DailyCheckinRecord[]) {
    if (!items.length) return;
    const nextMap = new Map(checkins.value.map(item => [item.dateKey, item]));
    for (const item of items) {
      nextMap.set(item.dateKey, item);
    }
    checkins.value = Array.from(nextMap.values());
  }

  function todayLoggedDurationMs(nowMs = Date.now()): number {
    const todayKey = formatLocalDateKey(nowMs);
    let total = 0;
    for (const entry of dailyEntries.value) {
      if (entry.dateKey === todayKey && entry.durationMs > 0) {
        total += entry.durationMs;
      }
    }
    return total;
  }

  function isTodayCheckedIn(nowMs = Date.now()): boolean {
    const todayKey = formatLocalDateKey(nowMs);
    return checkins.value.some(item => item.dateKey === todayKey);
  }

  const unsubscribe = onReadingStatsChanged(event => {
    if (event.cleared) {
      dailyEntries.value = [];
      checkins.value = [];
      recentGoalAchievement.value = null;
      loaded.value = true;
      return;
    }
    if (event.entries?.length) {
      const nextMap = new Map(dailyEntries.value.map(item => [item.key, item]));
      for (const entry of event.entries) {
        nextMap.set(entry.key, entry);
      }
      dailyEntries.value = Array.from(nextMap.values());
    }
    if (event.checkins?.length) {
      mergeCheckins(event.checkins);
    }
    if (event.newlyAchievedCheckins?.length) {
      const todayKey = formatLocalDateKey(Date.now());
      if (event.newlyAchievedCheckins.some(item => item.dateKey === todayKey)) {
        const streakDays = computeCheckinStreak(new Set(checkins.value.map(item => item.dateKey)));
        recentGoalAchievement.value = {
          dateKey: todayKey,
          streakDays,
          achievedAt: Date.now(),
          seenInStats: false
        };
      }
    }
  });

  onScopeDispose(() => {
    unsubscribe();
  });

  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return;
    if (loadPromise) return loadPromise;
    loading.value = true;
    loadPromise = (async () => {
      const [entries, storedCheckins] = await Promise.all([
        listDailyReadingEntries(),
        listDailyCheckins()
      ]);
      dailyEntries.value = entries;
      checkins.value = storedCheckins;

      const needBackfill = !hasBackfilledDailyCheckins();
      const synced = await syncCheckinsWithGoal({
        goalMinutes: dailyGoalMinutes.value,
        backfillAll: needBackfill
      }).catch(() => []);
      if (synced.length) mergeCheckins(synced);
      if (needBackfill) markDailyCheckinsBackfilled();
      loaded.value = true;
    })().finally(() => {
      loading.value = false;
      loadPromise = null;
    });
    return loadPromise;
  }

  async function setDailyGoalMinutes(minutes: number): Promise<void> {
    const normalized = writeDailyGoalMinutes(minutes);
    dailyGoalMinutes.value = normalized;
    const synced = await syncCheckinsWithGoal({
      goalMinutes: normalized,
      backfillAll: false
    }).catch(() => []);
    if (synced.length) mergeCheckins(synced);
  }

  function markAchievementSeenInStats(): void {
    if (!recentGoalAchievement.value || recentGoalAchievement.value.seenInStats) return;
    recentGoalAchievement.value = {
      ...recentGoalAchievement.value,
      seenInStats: true
    };
  }

  async function clearLogs(): Promise<void> {
    await clearDailyReadingEntries();
    dailyEntries.value = [];
    checkins.value = [];
    recentGoalAchievement.value = null;
    loaded.value = true;
  }

  return {
    dailyEntries,
    checkins,
    dailyGoalMinutes,
    dailyGoalMs,
    recentGoalAchievement,
    loaded,
    loading,
    todayLoggedDurationMs,
    isTodayCheckedIn,
    load,
    setDailyGoalMinutes,
    markAchievementSeenInStats,
    clearLogs
  };
});
