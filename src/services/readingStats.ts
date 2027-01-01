/* ============================================================================
   HOMURA · 阅读统计有状态仓储（深模块 + Ports & Adapters）
   ----------------------------------------------------------------------------
   收口每日阅读日志落盘、一次性历史打卡回填、每日目标联动打卡、冷启动精确
   连签计算、串行写队列与订阅通知：
   - 两个真实接缝（Seam）：
     1. ReadingStatsBackend：IndexedDB（homura_reading_stats v3）| 内存单测，
        核心原语 applyAtomic(scope, reducer) 在单次事务内同步计算补丁，
        类型层禁止删除单条 checkin，且移除永久 disabled 死锁以支持瞬态自愈；
     2. ReadingStatsPreferences：localStorage | 内存单测。
   - 回填标记 homura-reading-checkins-backfilled-v1 仅在回填事务或 clear()
     真正提交成功后写入，绝不因吞掉存储异常而永久跳过回填。
   - 严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { createMutationQueue } from './mutationQueue.ts';
import {
  DAILY_GOAL_DEFAULT_MINUTES,
  clampDailyGoalMinutes,
  computeBackfillCheckins,
  computeCheckinStreak,
  dailyGoalMsFromMinutes,
  formatLocalDateKey,
  splitReadingIntervalByLocalDay,
  type DailyCheckinRecord,
  type DailyReadingDelta,
  type DailyReadingEntry
} from './readingStatsAnalytics.ts';

const DAILY_GOAL_STORAGE_KEY = 'homura-daily-reading-goal-minutes';
const CHECKIN_BACKFILL_FLAG_KEY = 'homura-reading-checkins-backfilled-v1';

const DB_NAME = 'homura_reading_stats';
const DB_VERSION = 3;
const STORE_DAILY = 'daily';
const STORE_CHECKINS = 'checkins';

export type ReadingStatsStorageErrorCode = 'unavailable' | 'io';

export class ReadingStatsStorageError extends Error {
  readonly code: ReadingStatsStorageErrorCode;
  readonly cause?: unknown;
  constructor(code: ReadingStatsStorageErrorCode, message: string, options?: { cause?: unknown }) {
    super(message);
    this.name = 'ReadingStatsStorageError';
    this.code = code;
    if (options && 'cause' in options) {
      this.cause = options.cause;
    }
  }
}

export interface ReadingStatsBackendState {
  entries: DailyReadingEntry[];
  checkins: DailyCheckinRecord[];
}

/** 补丁仅允许新增/更新，类型层封锁删除历史 checkin 的能力。 */
export interface ReadingStatsBackendPatch {
  putEntries?: readonly DailyReadingEntry[];
  putCheckins?: readonly DailyCheckinRecord[];
}

export type ReadingStatsAtomicScope = 'all' | { dateKeys: readonly string[] };

/** 后端在本次事务中可用的存储能力；checkins=false 时禁止生成/上报打卡记录。 */
export interface ReadingStatsBackendCapabilities {
  readonly checkins: boolean;
}

/** Seam 1：统计持久化后端（单事务原子 reducer，避免微任务导致 WebKit 事务失效）。 */
export interface ReadingStatsBackend {
  readAll(): Promise<ReadingStatsBackendState>;
  applyAtomic<T>(
    scope: ReadingStatsAtomicScope,
    reducer: (
      current: ReadingStatsBackendState,
      capabilities: ReadingStatsBackendCapabilities
    ) => { patch: ReadingStatsBackendPatch; result: T }
  ): Promise<T>;
  clear(): Promise<void>;
  /** 打开连接时补建了缺失的 checkins 存储区则返回 true（一次性消费），用于触发历史回填重算。 */
  consumeCheckinsStoreRepair?(): boolean;
}

/** Seam 2：偏好存储（每日目标分钟数 + 历史回填标记）。 */
export interface ReadingStatsPreferences {
  getDailyGoalMinutes(): number;
  setDailyGoalMinutes(minutes: number): number;
  isCheckinBackfilled(): boolean;
  markCheckinBackfilled(): void;
}

export interface ReadingStatsState {
  readonly entries: readonly DailyReadingEntry[];
  readonly checkins: readonly DailyCheckinRecord[];
  readonly dailyGoalMinutes: number;
  readonly dailyGoalMs: number;
  readonly loaded: boolean;
}

export interface TodayReadingProgress {
  readonly dateKey: string;
  readonly durationMs: number;
  readonly goalMs: number;
  readonly remainingMs: number;
  readonly checkedIn: boolean;
}

export interface GoalAchievement {
  readonly dateKey: string;
  readonly streakDays: number;
  readonly achievedAt: number;
}

export type ReadingStatsChangeReason = 'loaded' | 'recorded' | 'goal-changed' | 'cleared';

export interface ReadingStatsChange {
  readonly state: ReadingStatsState;
  readonly reason: ReadingStatsChangeReason;
  /** 仅在本次操作使「今日」首次达成打卡时非空；历史回填永不触发。 */
  readonly todayGoalAchieved: GoalAchievement | null;
}

export interface ReadingStatsLoadResult {
  readonly ok: boolean;
  readonly state: ReadingStatsState;
  readonly error?: unknown;
}

export interface RecordReadingResult {
  readonly ok: boolean;
  readonly written: readonly DailyReadingEntry[];
  readonly todayGoalAchieved: GoalAchievement | null;
  readonly error?: unknown;
}

export interface GoalUpdateResult {
  readonly ok: boolean;
  readonly dailyGoalMinutes: number;
  readonly todayGoalAchieved: GoalAchievement | null;
  readonly error?: unknown;
}

export interface ClearReadingStatsResult {
  readonly ok: boolean;
  readonly state: ReadingStatsState;
  readonly error?: unknown;
}

export interface ReadingStatsRepositoryOptions {
  backend?: ReadingStatsBackend;
  preferences?: ReadingStatsPreferences;
  now?: () => number;
}

export interface ReadingStatsRepository {
  getState(): ReadingStatsState;
  getTodayProgress(nowMs?: number): TodayReadingProgress;
  subscribe(listener: (change: ReadingStatsChange) => void): () => void;
  load(options?: { force?: boolean }): Promise<ReadingStatsLoadResult>;
  record(delta: DailyReadingDelta): Promise<RecordReadingResult>;
  setDailyGoalMinutes(minutes: number): Promise<GoalUpdateResult>;
  clear(): Promise<ClearReadingStatsResult>;
}

/* ----------------------------------------------------------------------------
   Adapter 1a：IndexedDB（homura_reading_stats v3，支持瞬态故障自愈）
   -------------------------------------------------------------------------- */

export function createIndexedDbReadingStatsBackend(): ReadingStatsBackend {
  let dbPromise: Promise<IDBDatabase> | null = null;
  let currentDb: IDBDatabase | null = null;
  // v2 及更早的异常库可能只有 daily 而缺 checkins：v3 升级补建后置位，交由仓储重跑回填
  let repairedCheckinsStore = false;

  function isClosedDbError(err: unknown): boolean {
    const visited = new Set<unknown>();
    let cursor: unknown = err;
    while (cursor && !visited.has(cursor)) {
      visited.add(cursor);
      const name = typeof (cursor as { name?: unknown }).name === 'string'
        ? (cursor as { name: string }).name
        : '';
      const message = typeof (cursor as { message?: unknown }).message === 'string'
        ? (cursor as { message: string }).message
        : '';
      if (name === 'InvalidStateError') return true;
      if (/closing|closed|not open|connection.*closed/i.test(message)) return true;
      cursor = (cursor as { cause?: unknown }).cause;
    }
    return false;
  }

  function invalidateDb(db: IDBDatabase): void {
    if (currentDb === db) {
      currentDb = null;
      dbPromise = null;
    }
    try {
      db.close();
    } catch {
      // 已关闭的连接忽略重复关闭异常
    }
  }

  function safeAbort(tx: IDBTransaction): void {
    try {
      tx.abort();
    } catch {
      // 已完成或已中止的事务忽略重复 abort
    }
  }

  function openDb(): Promise<IDBDatabase> {
    if (typeof indexedDB === 'undefined') {
      return Promise.reject(new ReadingStatsStorageError('unavailable', 'IndexedDB 不可用'));
    }
    if (dbPromise) return dbPromise;
    dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = event => {
          const db = req.result;
          const oldVersion = (event as IDBVersionChangeEvent | undefined)?.oldVersion ?? 0;
          const missingCheckins = !db.objectStoreNames.contains(STORE_CHECKINS);
          if (oldVersion > 0 && missingCheckins) {
            repairedCheckinsStore = true;
          }
          let dailyStore: IDBObjectStore | null = null;
          if (!db.objectStoreNames.contains(STORE_DAILY)) {
            dailyStore = db.createObjectStore(STORE_DAILY, { keyPath: 'key' });
          } else if (req.transaction) {
            dailyStore = req.transaction.objectStore(STORE_DAILY);
          }
          if (dailyStore) {
            if (!dailyStore.indexNames.contains('byDateKey')) {
              dailyStore.createIndex('byDateKey', 'dateKey', { unique: false });
            }
            if (!dailyStore.indexNames.contains('byBookId')) {
              dailyStore.createIndex('byBookId', 'bookId', { unique: false });
            }
          }
          if (missingCheckins) {
            db.createObjectStore(STORE_CHECKINS, { keyPath: 'dateKey' });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          currentDb = db;
          db.onversionchange = () => {
            invalidateDb(db);
          };
          db.onclose = () => {
            invalidateDb(db);
          };
          resolve(db);
        };
        req.onerror = () => {
          reject(new ReadingStatsStorageError('io', '打开阅读统计库失败', { cause: req.error }));
        };
      } catch (err) {
        reject(new ReadingStatsStorageError('io', '打开阅读统计库失败', { cause: err }));
      }
    }).catch(err => {
      // 瞬态失败仅重置句柄，绝不永久禁用，允许后续操作自动重连
      currentDb = null;
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  }

  async function withDbRetry<T>(op: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const db = await openDb();
    try {
      return await op(db);
    } catch (err) {
      if (isClosedDbError(err)) {
        invalidateDb(db);
        const retryDb = await openDb();
        return op(retryDb);
      }
      throw err;
    }
  }

  return {
    readAll() {
      return withDbRetry(db => {
        const hasDaily = db.objectStoreNames.contains(STORE_DAILY);
        const hasCheckins = db.objectStoreNames.contains(STORE_CHECKINS);
        if (!hasDaily && !hasCheckins) {
          return Promise.resolve({ entries: [], checkins: [] });
        }
        const storeNames: string[] = [];
        if (hasDaily) storeNames.push(STORE_DAILY);
        if (hasCheckins) storeNames.push(STORE_CHECKINS);

        return new Promise<ReadingStatsBackendState>((resolve, reject) => {
          let settled = false;
          const fail = (message: string, cause: unknown) => {
            if (settled) return;
            settled = true;
            reject(new ReadingStatsStorageError('io', message, { cause }));
          };
          try {
            const tx = db.transaction(storeNames, 'readonly');
            let entries: DailyReadingEntry[] | null = hasDaily ? null : [];
            let checkins: DailyCheckinRecord[] | null = hasCheckins ? null : [];
            if (hasDaily) {
              const entriesReq = tx.objectStore(STORE_DAILY).getAll();
              entriesReq.onsuccess = () => {
                entries = Array.isArray(entriesReq.result) ? entriesReq.result as DailyReadingEntry[] : [];
              };
            }
            if (hasCheckins) {
              const checkinsReq = tx.objectStore(STORE_CHECKINS).getAll();
              checkinsReq.onsuccess = () => {
                checkins = Array.isArray(checkinsReq.result) ? checkinsReq.result as DailyCheckinRecord[] : [];
              };
            }
            tx.oncomplete = () => {
              if (settled) return;
              settled = true;
              resolve({ entries: entries ?? [], checkins: checkins ?? [] });
            };
            tx.onerror = () => fail('读取阅读统计失败', tx.error);
            tx.onabort = () => fail('读取阅读统计中止', tx.error);
          } catch (err) {
            fail('读取阅读统计失败', err);
          }
        });
      });
    },

    applyAtomic<T>(
      scope: ReadingStatsAtomicScope,
      reducer: (
        current: ReadingStatsBackendState,
        capabilities: ReadingStatsBackendCapabilities
      ) => { patch: ReadingStatsBackendPatch; result: T }
    ): Promise<T> {
      return withDbRetry(db => {
        const hasDaily = db.objectStoreNames.contains(STORE_DAILY);
        const hasCheckins = db.objectStoreNames.contains(STORE_CHECKINS);
        if (!hasDaily) {
          return Promise.reject(new ReadingStatsStorageError('io', '阅读统计库缺少 daily 存储区'));
        }
        const storeNames = hasCheckins ? [STORE_DAILY, STORE_CHECKINS] : [STORE_DAILY];
        const capabilities: ReadingStatsBackendCapabilities = { checkins: hasCheckins };

        return new Promise<T>((resolve, reject) => {
          let settled = false;
          let tx: IDBTransaction | null = null;
          const fail = (message: string, cause: unknown) => {
            if (settled) return;
            settled = true;
            if (tx) safeAbort(tx);
            reject(new ReadingStatsStorageError('io', message, { cause }));
          };
          try {
            tx = db.transaction(storeNames, 'readwrite');
            const dailyStore = tx.objectStore(STORE_DAILY);
            const checkinsStore = hasCheckins ? tx.objectStore(STORE_CHECKINS) : null;
            let outcome!: T;
            let applied = false;

            const commitPatch = (current: ReadingStatsBackendState) => {
              if (applied || settled) return;
              applied = true;
              try {
                const { patch, result } = reducer(current, capabilities);
                outcome = result;
                if (patch.putEntries) {
                  for (const entry of patch.putEntries) dailyStore.put(entry);
                }
                if (patch.putCheckins && patch.putCheckins.length) {
                  // 缺 checkins 存储区时绝不能静默丢弃打卡写入并回报成功
                  if (!checkinsStore) {
                    throw new Error('阅读统计库缺少 checkins 存储区');
                  }
                  for (const record of patch.putCheckins) checkinsStore.put(record);
                }
              } catch (err) {
                fail('写入阅读统计失败', err);
              }
            };

            if (scope === 'all') {
              let entries: DailyReadingEntry[] | null = null;
              let checkins: DailyCheckinRecord[] | null = checkinsStore ? null : [];
              const maybeApply = () => {
                if (entries !== null && checkins !== null) commitPatch({ entries, checkins });
              };
              const entriesReq = dailyStore.getAll();
              entriesReq.onsuccess = () => {
                entries = Array.isArray(entriesReq.result) ? entriesReq.result as DailyReadingEntry[] : [];
                maybeApply();
              };
              if (checkinsStore) {
                const checkinsReq = checkinsStore.getAll();
                checkinsReq.onsuccess = () => {
                  checkins = Array.isArray(checkinsReq.result) ? checkinsReq.result as DailyCheckinRecord[] : [];
                  maybeApply();
                };
              }
            } else {
              const uniqueKeys = Array.from(new Set(scope.dateKeys.filter(Boolean)));
              if (!uniqueKeys.length) {
                commitPatch({ entries: [], checkins: [] });
              } else {
                const dateSet = new Set(uniqueKeys);
                const hasDateIndex = dailyStore.indexNames.contains('byDateKey');
                const entries: DailyReadingEntry[] = [];
                const checkins: DailyCheckinRecord[] = [];
                let remaining = (hasDateIndex ? uniqueKeys.length : 1) + (checkinsStore ? uniqueKeys.length : 0);
                const onPart = () => {
                  remaining -= 1;
                  if (remaining === 0) commitPatch({ entries, checkins });
                };
                if (hasDateIndex) {
                  const byDateIndex = dailyStore.index('byDateKey');
                  for (const dateKey of uniqueKeys) {
                    const eReq = byDateIndex.getAll(dateKey);
                    eReq.onsuccess = () => {
                      if (Array.isArray(eReq.result)) entries.push(...(eReq.result as DailyReadingEntry[]));
                      onPart();
                    };
                  }
                } else {
                  const allReq = dailyStore.getAll();
                  allReq.onsuccess = () => {
                    if (Array.isArray(allReq.result)) {
                      for (const item of allReq.result as DailyReadingEntry[]) {
                        if (dateSet.has(item.dateKey)) entries.push(item);
                      }
                    }
                    onPart();
                  };
                }
                if (checkinsStore) {
                  for (const dateKey of uniqueKeys) {
                    const cReq = checkinsStore.get(dateKey);
                    cReq.onsuccess = () => {
                      if (cReq.result) checkins.push(cReq.result as DailyCheckinRecord);
                      onPart();
                    };
                  }
                }
              }
            }

            tx.oncomplete = () => {
              if (settled) return;
              settled = true;
              resolve(outcome);
            };
            tx.onerror = () => fail('写入阅读统计失败', tx?.error);
            tx.onabort = () => fail('写入阅读统计中止', tx?.error);
          } catch (err) {
            fail('写入阅读统计失败', err);
          }
        });
      });
    },

    clear() {
      return withDbRetry(db => {
        const storeNames: string[] = [];
        if (db.objectStoreNames.contains(STORE_DAILY)) storeNames.push(STORE_DAILY);
        if (db.objectStoreNames.contains(STORE_CHECKINS)) storeNames.push(STORE_CHECKINS);
        if (!storeNames.length) return Promise.resolve();

        return new Promise<void>((resolve, reject) => {
          let settled = false;
          const fail = (message: string, cause: unknown) => {
            if (settled) return;
            settled = true;
            reject(new ReadingStatsStorageError('io', message, { cause }));
          };
          try {
            const tx = db.transaction(storeNames, 'readwrite');
            for (const name of storeNames) tx.objectStore(name).clear();
            tx.oncomplete = () => {
              if (settled) return;
              settled = true;
              resolve();
            };
            tx.onerror = () => fail('清空阅读统计失败', tx.error);
            tx.onabort = () => fail('清空阅读统计中止', tx.error);
          } catch (err) {
            fail('清空阅读统计失败', err);
          }
        });
      });
    },

    consumeCheckinsStoreRepair() {
      const repaired = repairedCheckinsStore;
      repairedCheckinsStore = false;
      return repaired;
    }
  };
}

/* ----------------------------------------------------------------------------
   Adapter 1b & 2：内存测试后端与偏好存储
   -------------------------------------------------------------------------- */

export function createMemoryReadingStatsBackend(
  initial: Partial<ReadingStatsBackendState> = {}
): ReadingStatsBackend {
  const entries = new Map<string, DailyReadingEntry>();
  const checkins = new Map<string, DailyCheckinRecord>();
  for (const e of initial.entries ?? []) entries.set(e.key, { ...e });
  for (const c of initial.checkins ?? []) checkins.set(c.dateKey, { ...c });

  return {
    async readAll() {
      return {
        entries: Array.from(entries.values(), e => ({ ...e })),
        checkins: Array.from(checkins.values(), c => ({ ...c }))
      };
    },

    async applyAtomic<T>(
      scope: ReadingStatsAtomicScope,
      reducer: (
        current: ReadingStatsBackendState,
        capabilities: ReadingStatsBackendCapabilities
      ) => { patch: ReadingStatsBackendPatch; result: T }
    ): Promise<T> {
      let currentEntries: DailyReadingEntry[];
      let currentCheckins: DailyCheckinRecord[];
      if (scope === 'all') {
        currentEntries = Array.from(entries.values(), e => ({ ...e }));
        currentCheckins = Array.from(checkins.values(), c => ({ ...c }));
      } else {
        const dateSet = new Set(scope.dateKeys);
        currentEntries = Array.from(entries.values())
          .filter(e => dateSet.has(e.dateKey))
          .map(e => ({ ...e }));
        currentCheckins = Array.from(checkins.values())
          .filter(c => dateSet.has(c.dateKey))
          .map(c => ({ ...c }));
      }
      const { patch, result } = reducer(
        { entries: currentEntries, checkins: currentCheckins },
        { checkins: true }
      );
      if (patch.putEntries) {
        for (const e of patch.putEntries) entries.set(e.key, { ...e });
      }
      if (patch.putCheckins) {
        for (const c of patch.putCheckins) checkins.set(c.dateKey, { ...c });
      }
      return result;
    },

    async clear() {
      entries.clear();
      checkins.clear();
    }
  };
}

export function createLocalStorageReadingStatsPreferences(): ReadingStatsPreferences {
  const safeGet = (key: string): string | null => {
    if (typeof localStorage === 'undefined') return null;
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const safeSet = (key: string, value: string): void => {
    if (typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(key, value);
    } catch {
      // 忽略无痕模式或配额异常
    }
  };

  return {
    getDailyGoalMinutes() {
      const raw = safeGet(DAILY_GOAL_STORAGE_KEY);
      return raw === null ? DAILY_GOAL_DEFAULT_MINUTES : clampDailyGoalMinutes(raw);
    },
    setDailyGoalMinutes(minutes) {
      const normalized = clampDailyGoalMinutes(minutes);
      safeSet(DAILY_GOAL_STORAGE_KEY, String(normalized));
      return normalized;
    },
    isCheckinBackfilled() {
      return safeGet(CHECKIN_BACKFILL_FLAG_KEY) === '1';
    },
    markCheckinBackfilled() {
      safeSet(CHECKIN_BACKFILL_FLAG_KEY, '1');
    }
  };
}

export function createMemoryReadingStatsPreferences(
  initial: { dailyGoalMinutes?: number; backfilled?: boolean } = {}
): ReadingStatsPreferences {
  let goalMinutes = clampDailyGoalMinutes(initial.dailyGoalMinutes ?? DAILY_GOAL_DEFAULT_MINUTES);
  let backfilled = Boolean(initial.backfilled);
  return {
    getDailyGoalMinutes: () => goalMinutes,
    setDailyGoalMinutes: minutes => {
      goalMinutes = clampDailyGoalMinutes(minutes);
      return goalMinutes;
    },
    isCheckinBackfilled: () => backfilled,
    markCheckinBackfilled: () => { backfilled = true; }
  };
}

/* ----------------------------------------------------------------------------
   核心深模块仓储工厂与默认单例
   -------------------------------------------------------------------------- */

function isUnavailableError(err: unknown): boolean {
  return err instanceof ReadingStatsStorageError && err.code === 'unavailable';
}

export function createReadingStatsRepository(
  options: ReadingStatsRepositoryOptions = {}
): ReadingStatsRepository {
  const backend = options.backend ?? createIndexedDbReadingStatsBackend();
  const preferences = options.preferences ?? createLocalStorageReadingStatsPreferences();
  const now = options.now ?? Date.now;
  const runMutation = createMutationQueue();

  const entriesByKey = new Map<string, DailyReadingEntry>();
  const checkinsByDate = new Map<string, DailyCheckinRecord>();
  const listeners = new Set<(change: ReadingStatsChange) => void>();

  let dailyGoalMinutes = clampDailyGoalMinutes(preferences.getDailyGoalMinutes());
  let loaded = false;
  let inflightLoad: Promise<ReadingStatsLoadResult> | null = null;

  function buildState(): ReadingStatsState {
    return {
      entries: Array.from(entriesByKey.values()),
      checkins: Array.from(checkinsByDate.values()),
      dailyGoalMinutes,
      dailyGoalMs: dailyGoalMsFromMinutes(dailyGoalMinutes),
      loaded
    };
  }

  function emit(reason: ReadingStatsChangeReason, todayGoalAchieved: GoalAchievement | null = null): ReadingStatsState {
    const state = buildState();
    const change: ReadingStatsChange = { state, reason, todayGoalAchieved };
    for (const listener of listeners) {
      try {
        listener(change);
      } catch {
        // 单订阅者异常不影响落盘与其他订阅者
      }
    }
    return state;
  }

  function replaceAllState(entries: readonly DailyReadingEntry[], checkins: readonly DailyCheckinRecord[]): void {
    entriesByKey.clear();
    checkinsByDate.clear();
    for (const e of entries) entriesByKey.set(e.key, e);
    for (const c of checkins) checkinsByDate.set(c.dateKey, c);
  }

  async function resolveAchievementForToday(todayKey: string, achievedAt: number): Promise<GoalAchievement> {
    let dateSet: Set<string>;
    if (!loaded) {
      // 未 load() 前后台首次达标：补查完整历史打卡以算准 streakDays（不改变 loaded 状态）
      try {
        const all = await backend.readAll();
        dateSet = new Set(all.checkins.map(c => c.dateKey));
      } catch {
        dateSet = new Set(checkinsByDate.keys());
      }
    } else {
      dateSet = new Set(checkinsByDate.keys());
    }
    dateSet.add(todayKey);
    const streakDays = computeCheckinStreak(dateSet, achievedAt);
    return { dateKey: todayKey, streakDays, achievedAt };
  }

  function getTodayProgress(nowMs = now()): TodayReadingProgress {
    const dateKey = formatLocalDateKey(nowMs);
    const goalMs = dailyGoalMsFromMinutes(dailyGoalMinutes);
    let durationMs = 0;
    for (const entry of entriesByKey.values()) {
      if (entry.dateKey === dateKey && entry.durationMs > 0) durationMs += entry.durationMs;
    }
    const checkedIn = checkinsByDate.has(dateKey) || durationMs >= goalMs;
    return {
      dateKey,
      durationMs,
      goalMs,
      remainingMs: Math.max(0, goalMs - durationMs),
      checkedIn
    };
  }

  function runLoad(force: boolean): Promise<ReadingStatsLoadResult> {
    if (loaded && !force) return Promise.resolve({ ok: true, state: buildState() });
    if (!force && inflightLoad) return inflightLoad;

    const promise = runMutation(async (): Promise<ReadingStatsLoadResult> => {
      if (loaded && !force) return { ok: true, state: buildState() };
      const nowMs = now();
      const todayKey = formatLocalDateKey(nowMs);
      const goalMs = dailyGoalMsFromMinutes(dailyGoalMinutes);

      try {
        const snapshot = await backend.readAll();
        // 缺失 checkins 存储区的库已在建连升级时补建，必须重跑回填补回历史打卡
        const repairedCheckinsStore = backend.consumeCheckinsStoreRepair?.() ?? false;
        const needBackfill = !preferences.isCheckinBackfilled() || repairedCheckinsStore;

        if (needBackfill) {
          const outcome = await backend.applyAtomic('all', (current, capabilities) => {
            const added = capabilities.checkins
              ? computeBackfillCheckins(current.entries, current.checkins, goalMs, nowMs)
              : [];
            return {
              patch: added.length ? { putCheckins: added } : {},
              result: {
                entries: current.entries,
                checkins: added.length ? [...current.checkins, ...added] : current.checkins,
                persistedCheckins: capabilities.checkins
              }
            };
          });
          // 仅在回填事务提交成功且 checkins 真实可写后才标记已回填
          if (outcome.persistedCheckins) preferences.markCheckinBackfilled();
          replaceAllState(outcome.entries, outcome.checkins);
          loaded = true;
          const state = emit('loaded', null);
          return { ok: true, state };
        }

        let finalCheckins = snapshot.checkins;
        let todayGoalAchieved: GoalAchievement | null = null;

        const todayTotalMs = snapshot.entries
          .filter(e => e.dateKey === todayKey)
          .reduce((sum, e) => sum + Math.max(0, e.durationMs || 0), 0);
        const alreadyCheckedIn = snapshot.checkins.some(c => c.dateKey === todayKey);

        if (!alreadyCheckedIn && todayTotalMs >= goalMs) {
          const created = await backend.applyAtomic({ dateKeys: [todayKey] }, (current, capabilities) => {
            if (!capabilities.checkins) {
              return { patch: {}, result: null as DailyCheckinRecord | null };
            }
            const dayTotal = current.entries.reduce((sum, e) => sum + Math.max(0, e.durationMs || 0), 0);
            if (dayTotal < goalMs || current.checkins.some(c => c.dateKey === todayKey)) {
              return { patch: {}, result: null as DailyCheckinRecord | null };
            }
            const record: DailyCheckinRecord = { dateKey: todayKey, targetMs: goalMs, achievedAt: nowMs };
            return { patch: { putCheckins: [record] }, result: record };
          });
          if (created) {
            finalCheckins = [...finalCheckins, created];
            replaceAllState(snapshot.entries, finalCheckins);
            loaded = true;
            todayGoalAchieved = await resolveAchievementForToday(todayKey, nowMs);
            const state = emit('loaded', todayGoalAchieved);
            return { ok: true, state };
          }
        }

        replaceAllState(snapshot.entries, finalCheckins);
        loaded = true;
        const state = emit('loaded', null);
        return { ok: true, state };
      } catch (err) {
        if (isUnavailableError(err)) {
          loaded = true;
          const state = emit('loaded', null);
          return { ok: true, state };
        }
        return { ok: false, state: buildState(), error: err };
      }
    }).finally(() => {
      if (inflightLoad === promise) inflightLoad = null;
    });

    if (!force) inflightLoad = promise;
    return promise;
  }

  return {
    getState: buildState,
    getTodayProgress,

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    load(opts = {}) {
      return runLoad(Boolean(opts.force));
    },

    record(delta) {
      if (!delta.bookId) {
        return Promise.resolve({ ok: true, written: [], todayGoalAchieved: null });
      }
      const endMs = typeof delta.timestampMs === 'number' && Number.isFinite(delta.timestampMs)
        ? delta.timestampMs
        : now();
      const pages = Math.max(0, Math.round(delta.pages ?? 0));
      const segments = splitReadingIntervalByLocalDay(endMs, delta.durationMs);
      if (!segments.length && pages <= 0) {
        return Promise.resolve({ ok: true, written: [], todayGoalAchieved: null });
      }
      if (!segments.length && pages > 0) {
        segments.push({ dateKey: formatLocalDateKey(endMs), durationMs: 0 });
      }

      const uniqueDateKeys = Array.from(new Set(segments.map(s => s.dateKey)));
      const todayKey = formatLocalDateKey(now());

      return runMutation(async (): Promise<RecordReadingResult> => {
        const goalMs = dailyGoalMsFromMinutes(dailyGoalMinutes);
        try {
          const outcome = await backend.applyAtomic({ dateKeys: uniqueDateKeys }, (current, capabilities) => {
            const entryMap = new Map(current.entries.map(e => [e.key, e]));
            const checkinSet = new Set(current.checkins.map(c => c.dateKey));
            const written: DailyReadingEntry[] = [];

            segments.forEach((seg, index) => {
              const key = `${seg.dateKey}:${delta.bookId}`;
              const existing = entryMap.get(key);
              const pagesForSeg = index === segments.length - 1 ? pages : 0;
              const next: DailyReadingEntry = {
                key,
                dateKey: seg.dateKey,
                bookId: delta.bookId,
                bookType: delta.bookType,
                durationMs: Math.max(0, (existing?.durationMs ?? 0) + seg.durationMs),
                pages: Math.max(0, (existing?.pages ?? 0) + pagesForSeg),
                updatedAt: endMs
              };
              entryMap.set(key, next);
              written.push(next);
            });

            const achieved: DailyCheckinRecord[] = [];
            // 打卡存储不可写时不生成打卡，避免每次冲刷都误判为“今日首次达成”并重复弹 toast
            if (capabilities.checkins) {
              for (const dateKey of uniqueDateKeys) {
                if (checkinSet.has(dateKey)) continue;
                let dayTotal = 0;
                for (const entry of entryMap.values()) {
                  if (entry.dateKey === dateKey) dayTotal += Math.max(0, entry.durationMs || 0);
                }
                if (dayTotal >= goalMs) {
                  const record: DailyCheckinRecord = { dateKey, targetMs: goalMs, achievedAt: endMs };
                  checkinSet.add(dateKey);
                  achieved.push(record);
                }
              }
            }

            return {
              patch: {
                putEntries: written,
                ...(achieved.length ? { putCheckins: achieved } : {})
              },
              result: { written, achieved }
            };
          });

          for (const e of outcome.written) entriesByKey.set(e.key, e);
          for (const c of outcome.achieved) checkinsByDate.set(c.dateKey, c);

          const todayHit = outcome.achieved.find(c => c.dateKey === todayKey);
          const todayGoalAchieved = todayHit
            ? await resolveAchievementForToday(todayKey, todayHit.achievedAt)
            : null;
          emit('recorded', todayGoalAchieved);
          return { ok: true, written: outcome.written, todayGoalAchieved };
        } catch (err) {
          return { ok: false, written: [], todayGoalAchieved: null, error: err };
        }
      });
    },

    setDailyGoalMinutes(minutes) {
      const normalized = preferences.setDailyGoalMinutes(minutes);
      dailyGoalMinutes = normalized;
      emit('goal-changed', null);

      return runMutation(async (): Promise<GoalUpdateResult> => {
        const nowMs = now();
        const todayKey = formatLocalDateKey(nowMs);
        const goalMs = dailyGoalMsFromMinutes(normalized);
        try {
          const created = await backend.applyAtomic({ dateKeys: [todayKey] }, (current, capabilities) => {
            if (!capabilities.checkins) {
              return { patch: {}, result: null as DailyCheckinRecord | null };
            }
            const dayTotal = current.entries.reduce((sum, e) => sum + Math.max(0, e.durationMs || 0), 0);
            if (dayTotal < goalMs || current.checkins.some(c => c.dateKey === todayKey)) {
              return { patch: {}, result: null as DailyCheckinRecord | null };
            }
            const record: DailyCheckinRecord = { dateKey: todayKey, targetMs: goalMs, achievedAt: nowMs };
            return { patch: { putCheckins: [record] }, result: record };
          });

          if (created) {
            checkinsByDate.set(created.dateKey, created);
            const todayGoalAchieved = await resolveAchievementForToday(todayKey, nowMs);
            emit('goal-changed', todayGoalAchieved);
            return { ok: true, dailyGoalMinutes: normalized, todayGoalAchieved };
          }
          return { ok: true, dailyGoalMinutes: normalized, todayGoalAchieved: null };
        } catch (err) {
          if (isUnavailableError(err)) {
            return { ok: true, dailyGoalMinutes: normalized, todayGoalAchieved: null };
          }
          return { ok: false, dailyGoalMinutes: normalized, todayGoalAchieved: null, error: err };
        }
      });
    },

    clear() {
      return runMutation(async (): Promise<ClearReadingStatsResult> => {
        try {
          await backend.clear();
        } catch (err) {
          if (!isUnavailableError(err)) {
            return { ok: false, state: buildState(), error: err };
          }
        }
        preferences.markCheckinBackfilled();
        entriesByKey.clear();
        checkinsByDate.clear();
        loaded = true;
        const state = emit('cleared', null);
        return { ok: true, state };
      });
    }
  };
}

/** 生产默认单例：构造时零 IDB I/O 副作用，首次调用时惰性打开数据库。 */
export const readingStats: ReadingStatsRepository = createReadingStatsRepository();
