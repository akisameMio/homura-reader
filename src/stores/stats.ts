/* ============================================================================
   HOMURA · 阅读统计 Store
   ----------------------------------------------------------------------------
   管理每日阅读日志加载、增量合并订阅与手动清空。
   ========================================================================== */

import { defineStore } from 'pinia';
import { onScopeDispose, ref, shallowRef } from 'vue';
import {
  clearDailyReadingEntries,
  listDailyReadingEntries,
  onReadingStatsChanged,
  type DailyReadingEntry
} from '../services/readingStats.ts';

export const useStatsStore = defineStore('stats', () => {
  const dailyEntries = shallowRef<DailyReadingEntry[]>([]);
  const loaded = ref(false);
  const loading = ref(false);
  let loadPromise: Promise<void> | null = null;

  const unsubscribe = onReadingStatsChanged(event => {
    if (event.cleared) {
      dailyEntries.value = [];
      loaded.value = true;
      return;
    }
    if (!event.entries?.length) return;
    const nextMap = new Map(dailyEntries.value.map(item => [item.key, item]));
    for (const entry of event.entries) {
      nextMap.set(entry.key, entry);
    }
    dailyEntries.value = Array.from(nextMap.values());
  });

  onScopeDispose(() => {
    unsubscribe();
  });

  async function load(force = false): Promise<void> {
    if (loaded.value && !force) return;
    if (loadPromise) return loadPromise;
    loading.value = true;
    loadPromise = listDailyReadingEntries()
      .then(entries => {
        dailyEntries.value = entries;
        loaded.value = true;
      })
      .finally(() => {
        loading.value = false;
        loadPromise = null;
      });
    return loadPromise;
  }

  async function clearLogs(): Promise<void> {
    await clearDailyReadingEntries();
    dailyEntries.value = [];
    loaded.value = true;
  }

  return {
    dailyEntries,
    loaded,
    loading,
    load,
    clearLogs
  };
});
