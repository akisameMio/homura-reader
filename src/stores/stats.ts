/* ============================================================================
   HOMURA · 阅读统计 Store
   ----------------------------------------------------------------------------
   readingStats 仓储的薄响应式投影：不编排历史回填、不重复合并增量或重置状态。
   ========================================================================== */

import { defineStore } from 'pinia';
import { onScopeDispose, ref, shallowRef } from 'vue';
import {
  readingStats,
  type GoalAchievement
} from '../services/readingStats.ts';
import type {
  DailyCheckinRecord,
  DailyReadingEntry
} from '../services/readingStatsAnalytics.ts';

export interface RecentGoalAchievement extends GoalAchievement {
  seenInStats: boolean;
}

export const useStatsStore = defineStore('stats', () => {
  const initial = readingStats.getState();
  const dailyEntries = shallowRef<readonly DailyReadingEntry[]>(initial.entries);
  const checkins = shallowRef<readonly DailyCheckinRecord[]>(initial.checkins);
  const dailyGoalMinutes = ref<number>(initial.dailyGoalMinutes);
  const dailyGoalMs = ref<number>(initial.dailyGoalMs);
  const recentGoalAchievement = shallowRef<RecentGoalAchievement | null>(null);
  const loaded = ref(initial.loaded);
  const loading = ref(false);

  const unsubscribe = readingStats.subscribe(({ state, reason, todayGoalAchieved }) => {
    dailyEntries.value = state.entries;
    checkins.value = state.checkins;
    dailyGoalMinutes.value = state.dailyGoalMinutes;
    dailyGoalMs.value = state.dailyGoalMs;
    loaded.value = state.loaded;
    if (reason === 'cleared') {
      recentGoalAchievement.value = null;
    } else if (todayGoalAchieved) {
      // 同一自然日只广播一次达成，防止仓储重复上报导致阅读页 toast 反复弹出；跨天照常触发
      if (recentGoalAchievement.value?.dateKey !== todayGoalAchieved.dateKey) {
        recentGoalAchievement.value = {
          ...todayGoalAchieved,
          seenInStats: false
        };
      }
    }
  });

  onScopeDispose(() => {
    unsubscribe();
  });

  function todayLoggedDurationMs(nowMs?: number): number {
    return readingStats.getTodayProgress(nowMs).durationMs;
  }

  function isTodayCheckedIn(nowMs?: number): boolean {
    return readingStats.getTodayProgress(nowMs).checkedIn;
  }

  async function load(force = false): Promise<void> {
    loading.value = true;
    try {
      const result = await readingStats.load({ force });
      loaded.value = result.state.loaded;
    } finally {
      loading.value = false;
    }
  }

  async function setDailyGoalMinutes(minutes: number): Promise<void> {
    await readingStats.setDailyGoalMinutes(minutes);
  }

  function markAchievementSeenInStats(): void {
    if (!recentGoalAchievement.value || recentGoalAchievement.value.seenInStats) return;
    recentGoalAchievement.value = {
      ...recentGoalAchievement.value,
      seenInStats: true
    };
  }

  async function clearLogs(): Promise<void> {
    await readingStats.clear();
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
