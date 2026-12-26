/* ============================================================================
   HOMURA · 全局听书（TTS）Store
   ----------------------------------------------------------------------------
   管理独立于阅读器 currentBook 的跨页/后台听书会话、章节纯文本缓存、预缓冲
   调度、本地句级断点、定时关闭、音频焦点/拔耳机保护，以及与阅读统计的
   防双倍计时联动。所有引擎实例、音频元素、章节 HTML 与定时器均保存为普通
   变量，绝不放入深度响应式状态。
   ========================================================================== */

import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowRef } from 'vue';
import { onBookLifecycle } from '../services/bookRepository.ts';
import { readStoredBook } from '../services/bookSourceOpen.ts';
import { hydrateChmChapterWindow } from '../services/chmParser.ts';
import { recordReadingDelta } from '../services/readingStats.ts';
import { releaseReadingResources } from '../services/readingSession.ts';
import { HomuraStore } from '../services/storage.ts';
import {
  createAndroidMediaBridge,
  createTtsEngine,
  fetchLocalVoicePacks,
  fetchProviderRemoteVoices,
  formatTtsError
} from '../services/ttsEngines.ts';
import {
  applyBookEntriesToAudiobookPlans,
  buildChapterAudiobookPlan,
  buildStableTtsChunkCacheKey,
  resolveChapterPlaybackPlanForSegment,
  type AudiobookChapterPlan
} from '../services/ttsAudiobookMaker.ts';
import {
  checkCachedTtsKeys,
  clearTtsDiskCache,
  exportTtsChapterAudio,
  exportTtsChaptersBatch,
  getTtsDiskCacheStats,
  listCachedBookAudioEntries,
  readTtsDiskCacheEnabled,
  readTtsTempCacheLimitMb,
  setTtsBookPinned,
  writeTtsDiskCacheEnabled,
  writeTtsTempCacheLimitMb,
  type TtsCacheBookEntryInfo,
  type TtsDiskCacheStats,
  type TtsTempCacheLimitMb
} from '../services/ttsAudioCache.ts';
import {
  TTS_INTER_PARAGRAPH_PAUSE_MS,
  buildChunkSequenceFrom,
  buildPlaybackChunkFrom,
  extractContextWindow,
  getProviderChunkOptions,
  getSegmentStartRatio,
  resolveSegmentIndexAtRatio,
  shouldPauseBetweenChunks,
  type TtsChunkOptions,
  type TtsPlaybackChunk
} from '../services/ttsChunking.ts';
import {
  cancelLocalTtsInstall,
  getLocalTtsModelMeta,
  getLocalTtsStatus,
  importLocalTtsArchive,
  installLocalTtsModel,
  readLocalTtsHfMirrorUrl,
  readLocalTtsMirrorUrl,
  uninstallLocalTtsModel,
  unloadLocalTts,
  writeLocalTtsHfMirrorUrl,
  writeLocalTtsMirrorUrl,
  type LocalTtsDownloadProgress,
  type LocalTtsImportTargetId,
  type LocalTtsModelId,
  type LocalTtsStatus
} from '../services/ttsLocalModels.ts';
import {
  MAX_VOICE_PACK_ARCHIVE_BYTES,
  TTS_VOICE_PACKS_STORAGE_KEY,
  clearTtsVoicePacksMemory,
  mergeDiscoveredVoicePacks,
  parseVoicePackArchive,
  readActiveVoicePackId,
  readTtsVoicePacks,
  removeVoicePackFromList,
  upsertVoicePackInList,
  voicePackToProvider,
  writeActiveVoicePackId,
  writeTtsVoicePacks
} from '../services/ttsVoicePacks.ts';
import { canUseNativeBridge, invokeNativeCommand } from '../services/nativeRuntime.ts';
import {
  DEFAULT_SYSTEM_PROVIDER_ID,
  createDefaultProvider,
  generateProviderId,
  getDefaultPreviewText,
  legacyPresetToProvider,
  migrateLegacyToProviders,
  normalizeProvider,
  normalizeProviders,
  providerToLegacyPreset
} from '../services/ttsProviders.ts';
import {
  DEFAULT_TTS_SETTINGS,
  TTS_PRESETS_STORAGE_KEY,
  TTS_PROVIDERS_STORAGE_KEY,
  clearTtsBreakpoints,
  clearTtsHttpPresetApiKeysMemory,
  clearTtsProviderApiKeysMemory,
  deleteTtsBreakpoint,
  extractPresetApiKeys,
  extractProviderApiKeys,
  getTtsBreakpoint,
  hydrateTtsPresets,
  hydrateTtsProviders,
  readStoredTtsHttpPresets,
  readStoredTtsProviders,
  readTtsSettings,
  removePresetFromList,
  removeProviderFromList,
  saveTtsBreakpoint,
  stripStoredTtsHttpPresetSecrets,
  stripStoredTtsProviderSecrets,
  syncPresetSessionApiKeys,
  syncProviderSessionApiKeys,
  upsertPresetInList,
  upsertProviderInList,
  writeTtsHttpPresets,
  writeTtsProviders,
  writeTtsSettings
} from '../services/ttsSettings.ts';
import {
  DEFAULT_MAX_SEGMENT_LENGTH,
  extractChapterSegments,
  findSegmentByTextPrefix
} from '../services/ttsText.ts';
import type {
  TtsBreakpoint,
  TtsEngineAdapter,
  TtsEngineEvent,
  TtsEngineKind,
  TtsHttpPreset,
  TtsPrefetchItem,
  TtsPreviewStatus,
  TtsProvider,
  TtsSegment,
  TtsSettings,
  TtsSleepTimerMode,
  TtsStatus,
  TtsVoiceInfo,
  TtsVoicePack
} from '../services/ttsTypes.ts';
import type { Book, BookMetadata, ChapterItem, ReadingProgress } from '../types.ts';
import { useReaderStore } from './reader.ts';
import { useShelfStore } from './shelf.ts';
import { useUiStore } from './ui.ts';

const BACKGROUND_FLUSH_INTERVAL_MS = 15_000;
const BREAKPOINT_SAVE_DEBOUNCE_MS = 800;
const HTTP_PREFETCH_LOOKAHEAD = 4;
const LOCAL_QWEN3_PREFETCH_LOOKAHEAD = 6;
const LOCAL_TTS_MAX_SEGMENT_LENGTH = 68;
const SLEEP_DURATIONS_MS: Readonly<Record<Exclude<TtsSleepTimerMode, 'off' | 'chapter'>, number>> = {
  '15m': 15 * 60 * 1000,
  '30m': 30 * 60 * 1000,
  '60m': 60 * 60 * 1000
};

interface CachedChapterEntry {
  title: string;
  html: string;
  chmLazy: boolean;
  sourceChapterIndex?: number;
}

export interface StartFromReaderOptions {
  textPrefix?: string;
  chapterIndex?: number;
  forceStartHere?: boolean;
}

export const useTtsStore = defineStore('tts', () => {
  const bookId = ref('');
  const bookTitle = ref('');
  const bookCover = ref<string | null>(null);
  const chapterIndex = ref(0);
  const chapterTitle = ref('');
  const segmentIndex = ref(0);
  const segmentsCount = ref(0);
  const currentText = ref('');
  const status = ref<TtsStatus>('idle');
  const previewStatus = ref<TtsPreviewStatus>('idle');
  const previewTargetId = ref('');
  const errorMessage = ref('');
  const followPaused = ref(false);
  const sleepTimerMode = ref<TtsSleepTimerMode>('off');
  const sleepTimerRemainingMs = ref(0);

  const settings = ref<TtsSettings>(readTtsSettings());
  const initialStoredPresets = readStoredTtsHttpPresets({ stripLegacy: !canUseNativeBridge() });
  const initialStoredProviders = readStoredTtsProviders({ stripLegacy: !canUseNativeBridge() });
  const presets = shallowRef<TtsHttpPreset[]>(initialStoredPresets.presets);
  const initialProviders = initialStoredProviders.providers
    ? normalizeProviders(initialStoredProviders.providers)
    : writeTtsProviders(migrateLegacyToProviders(settings.value, initialStoredPresets.presets));

  function resolveInitialActiveProviderId(list: TtsProvider[], cur: TtsSettings): string {
    if (cur.activeProviderId && list.some(item => item.id === cur.activeProviderId)) {
      return cur.activeProviderId;
    }
    if (cur.engine === 'http' && cur.activePresetId && list.some(item => item.id === cur.activePresetId && item.type !== 'system')) {
      return cur.activePresetId;
    }
    const firstSystem = list.find(item => item.type === 'system');
    return firstSystem?.id ?? list[0].id;
  }

  const providers = shallowRef<TtsProvider[]>(initialProviders);
  const activeProviderId = ref<string>(resolveInitialActiveProviderId(initialProviders, settings.value));
  const voicePacks = shallowRef<TtsVoicePack[]>(readTtsVoicePacks());
  const activeVoicePackId = ref<string>(readActiveVoicePackId());
  const voicePacksLoading = ref(false);
  const voicePacksError = ref('');
  const localTtsStatus = shallowRef<LocalTtsStatus | null>(null);
  const localTtsLoading = ref(false);
  const localTtsInstallingId = ref('');
  const localTtsProgress = ref<LocalTtsDownloadProgress | null>(null);
  const localTtsError = ref('');
  const localTtsMirrorUrl = ref(readLocalTtsMirrorUrl());
  const localTtsHfMirrorUrl = ref(readLocalTtsHfMirrorUrl());
  const voices = shallowRef<TtsVoiceInfo[]>([]);
  const voicesLoading = ref(false);
  const audioCacheBytes = ref(0);
  const audioCacheEntries = ref(0);
  const diskCacheEnabled = ref(readTtsDiskCacheEnabled());
  const tempCacheLimitMb = ref<TtsTempCacheLimitMb>(readTtsTempCacheLimitMb());
  const diskCacheStats = shallowRef<TtsDiskCacheStats>({
    totalBytes: 0,
    tempBytes: 0,
    pinnedBytes: 0,
    totalEntries: 0,
    tempEntries: 0,
    pinnedEntries: 0,
    books: []
  });

  /* 有声书制作浮层与后台任务状态 */
  const audiobookSheetOpen = ref(false);
  const audiobookTargetBook = shallowRef<BookMetadata | null>(null);
  const audiobookInitialChapter = ref<number | null>(null);
  const audiobookChapters = shallowRef<AudiobookChapterPlan[]>([]);
  const audiobookLoading = ref(false);
  const audiobookError = ref('');
  const audiobookExportingChapter = ref<number | null>(null);
  const audiobookJob = ref<{
    bookId: string;
    bookTitle: string;
    status: 'running' | 'paused' | 'done' | 'error';
    selectedChapters: number[];
    currentChapterIndex: number;
    currentChapterTitle: string;
    totalChunks: number;
    completedChunks: number;
    errorMessage: string;
  } | null>(null);
  let audiobookAbort: AbortController | null = null;
  let audiobookPaused = false;
  let audiobookRunToken = 0;
  let audiobookLoadToken = 0;

  const bufferedAheadCount = ref(0);
  const sentenceCurrentSec = ref(0);
  const sentenceDurationSec = ref(0);
  const dirtyCredentialIds = new Set<string>();
  let credentialsGeneration = 0;

  async function hydrateNativeCredentials(legacyApiKeys: Record<string, string>) {
    if (!canUseNativeBridge()) return;
    const currentGen = ++credentialsGeneration;
    try {
      const storedRaw = await invokeNativeCommand(null, 'tts_http_load_credentials') as Record<string, unknown> | null;
      if (disposed || currentGen !== credentialsGeneration) return;
      const merged: Record<string, string> = {};
      if (storedRaw && typeof storedRaw === 'object' && !Array.isArray(storedRaw)) {
        for (const [id, val] of Object.entries(storedRaw)) {
          if (typeof val === 'string' && val.trim()) merged[id] = val.trim();
        }
      }
      const hasLegacy = Object.keys(legacyApiKeys).length > 0;
      for (const [id, val] of Object.entries(legacyApiKeys)) {
        if (val) merged[id] = val;
      }
      // 保留用户在异步恢复完成前于当前会话新修改或清空的凭据
      for (const item of [...providers.value, ...presets.value]) {
        if (!dirtyCredentialIds.has(item.id)) continue;
        if (item.apiKey) merged[item.id] = item.apiKey;
        else delete merged[item.id];
      }
      const validIds = new Set([...providers.value.map(item => item.id), ...presets.value.map(item => item.id)]);
      for (const id of Object.keys(merged)) {
        if (!validIds.has(id)) delete merged[id];
      }
      syncProviderSessionApiKeys(providers.value, merged);
      syncPresetSessionApiKeys(presets.value, merged);
      providers.value = hydrateTtsProviders(providers.value);
      presets.value = hydrateTtsPresets(presets.value);
      if (hasLegacy) {
        if (Object.keys(merged).length > 0) {
          await invokeNativeCommand(null, 'tts_http_save_credentials', { apiKeys: merged });
        } else {
          await invokeNativeCommand(null, 'tts_http_clear_credentials');
        }
        if (disposed || currentGen !== credentialsGeneration) return;
        stripStoredTtsHttpPresetSecrets();
        stripStoredTtsProviderSecrets();
      }
    } catch {
      // 原生凭据不可用时保留当前内存状态，并确保不残留明文密钥在本地存储
      if (Object.keys(legacyApiKeys).length > 0) {
        stripStoredTtsHttpPresetSecrets();
        stripStoredTtsProviderSecrets();
      }
    }
  }

  let credentialsReady: Promise<void> = hydrateNativeCredentials({
    ...initialStoredPresets.legacyApiKeys,
    ...initialStoredProviders.legacyApiKeys
  });

  function persistNativeCredentials() {
    if (!canUseNativeBridge()) return;
    const apiKeys = {
      ...extractPresetApiKeys(presets.value),
      ...extractProviderApiKeys(providers.value)
    };
    const task = Object.keys(apiKeys).length > 0
      ? invokeNativeCommand(null, 'tts_http_save_credentials', { apiKeys })
      : invokeNativeCommand(null, 'tts_http_clear_credentials');
    void task.catch(() => {
      // 原生写盘失败时保留会话内存态，不阻断阅读
    });
  }

  const handleStorageChange = (event: StorageEvent) => {
    if (
      event.key !== null
      && event.key !== TTS_PRESETS_STORAGE_KEY
      && event.key !== TTS_PROVIDERS_STORAGE_KEY
      && event.key !== TTS_VOICE_PACKS_STORAGE_KEY
    ) return;
    if (event.key === TTS_VOICE_PACKS_STORAGE_KEY || event.key === null) {
      clearTtsVoicePacksMemory();
      voicePacks.value = readTtsVoicePacks();
      activeVoicePackId.value = readActiveVoicePackId();
      if (event.key === TTS_VOICE_PACKS_STORAGE_KEY) return;
    }
    clearTtsHttpPresetApiKeysMemory();
    clearTtsProviderApiKeysMemory();
    dirtyCredentialIds.clear();
    const reloadedPresets = readStoredTtsHttpPresets({ stripLegacy: !canUseNativeBridge() });
    const reloadedProviders = readStoredTtsProviders({ stripLegacy: !canUseNativeBridge() });
    presets.value = reloadedPresets.presets;
    providers.value = reloadedProviders.providers
      ? normalizeProviders(reloadedProviders.providers)
      : writeTtsProviders(migrateLegacyToProviders(settings.value, reloadedPresets.presets));
    credentialsReady = hydrateNativeCredentials({
      ...reloadedPresets.legacyApiKeys,
      ...reloadedProviders.legacyApiKeys
    });
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', handleStorageChange);
  }

  const chaptersCount = ref(0);
  // 重对象与高频缓存：绝不放入深度响应式
  const androidMediaBridge = createAndroidMediaBridge();
  let engine: TtsEngineAdapter | null = null;
  let engineKind: TtsSettings['engine'] | null = null;
  let cachedBookMeta: BookMetadata | null = null;
  let cachedChapters: CachedChapterEntry[] = [];
  let cachedFormat = '';
  let currentSegments: TtsSegment[] = [];
  let chmLoadPromise: Promise<void> | null = null;
  let previewUtteranceId = '';

  function resetPreviewState() {
    previewUtteranceId = '';
    previewStatus.value = 'idle';
    previewTargetId.value = '';
  }

  let progressTicker: ReturnType<typeof setInterval> | null = null;
  let sleepTimerInterval: ReturnType<typeof setInterval> | null = null;
  let breakpointTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTickAt = 0;
  let backgroundDeltaMs = 0;
  let sleepDeadlineAt = 0;
  let playbackToken = 0;
  let utteranceSeq = 0;
  let activeUtteranceId = '';
  let activeChunk: TtsPlaybackChunk | null = null;
  let activeChunkFromAudiobook = false;
  let chunkPauseTimer: ReturnType<typeof setTimeout> | null = null;
  let pausedByTransientFocus = false;
  const bookCachedEntriesMap = new Map<string, TtsCacheBookEntryInfo[]>();

  async function ensureBookCachedEntries(targetBookId: string, forceRefresh = false): Promise<TtsCacheBookEntryInfo[]> {
    if (!targetBookId) return [];
    if (!forceRefresh && bookCachedEntriesMap.has(targetBookId)) {
      return bookCachedEntriesMap.get(targetBookId)!;
    }
    const list = await listCachedBookAudioEntries(targetBookId).catch(() => [] as TtsCacheBookEntryInfo[]);
    bookCachedEntriesMap.set(targetBookId, list);
    return list;
  }

  function clearChunkPauseTimer() {
    if (chunkPauseTimer !== null) {
      clearTimeout(chunkPauseTimer);
      chunkPauseTimer = null;
    }
  }
  let ducked = false;
  let disposed = false;

  const isActive = computed(() => Boolean(bookId.value) && status.value !== 'idle');
  const isPlaying = computed(() => status.value === 'playing' || status.value === 'loading');
  const activePreset = computed<TtsHttpPreset | null>(() => {
    const currentProv = providers.value.find(item => item.id === activeProviderId.value);
    if (currentProv && currentProv.type !== 'system') {
      return providerToLegacyPreset(currentProv);
    }
    const targetId = settings.value.activePresetId;
    if (!targetId) return presets.value[0] ?? null;
    return presets.value.find(item => item.id === targetId) ?? presets.value[0] ?? null;
  });
  const activeProvider = computed<TtsProvider>(() => {
    const hit = providers.value.find(item => item.id === activeProviderId.value);
    if (hit) return hit;
    return providers.value.find(item => item.type === 'system') ?? providers.value[0];
  });
  const activeVoicePack = computed<TtsVoicePack | null>(() => {
    if (!activeVoicePackId.value) return null;
    return voicePacks.value.find(item => item.id === activeVoicePackId.value) ?? null;
  });
  const hasPrevSentence = computed(() => segmentIndex.value > 0 || chapterIndex.value > 0);
  const hasNextSentence = computed(() => (
    segmentIndex.value + 1 < segmentsCount.value
    || chapterIndex.value + 1 < chaptersCount.value
  ));
  const hasPrevChapter = computed(() => chapterIndex.value > 0);
  const hasNextChapter = computed(() => chapterIndex.value + 1 < chaptersCount.value);
  const sentenceAudioProgress = computed(() => (
    sentenceDurationSec.value > 0
      ? Math.min(1, Math.max(0, sentenceCurrentSec.value / sentenceDurationSec.value))
      : 0
  ));
  const chapterProgressRatio = computed(() => {
    if (segmentsCount.value <= 0) return 0;
    if (segmentsCount.value === 1) return sentenceAudioProgress.value;
    const raw = (segmentIndex.value + sentenceAudioProgress.value) / segmentsCount.value;
    return Math.min(1, Math.max(0, raw));
  });
  const chapterBufferedRatio = computed(() => {
    if (segmentsCount.value <= 0) return 0;
    const reached = Math.min(segmentsCount.value, segmentIndex.value + 1 + bufferedAheadCount.value);
    return Math.min(1, Math.max(chapterProgressRatio.value, reached / segmentsCount.value));
  });

  function resolveMaxSegmentLength(provider?: TtsProvider | null): number {
    const target = provider ?? activeProvider.value;
    if (target && target.type === 'gpt-sovits') {
      return LOCAL_TTS_MAX_SEGMENT_LENGTH;
    }
    return DEFAULT_MAX_SEGMENT_LENGTH;
  }

  function currentEffectiveVolume(): number {
    const base = settings.value.volume;
    return ducked ? Math.max(0, base * 0.25) : base;
  }

  function snapshotChapterEntries(chapters: ChapterItem[] | null | undefined): CachedChapterEntry[] {
    if (!Array.isArray(chapters)) return [];
    return chapters.map((chap, idx) => ({
      title: String(chap?.title || `第 ${idx + 1} 章`),
      html: String(chap?.shadowHtml ?? chap?.htmlContent ?? chap?.html ?? ''),
      chmLazy: chap?.chmLazy === true,
      ...(typeof chap?.sourceChapterIndex === 'number' ? { sourceChapterIndex: chap.sourceChapterIndex } : {})
    }));
  }

  function extractSegmentsForChapter(idx: number): TtsSegment[] {
    const entry = cachedChapters[idx];
    if (!entry) return [];
    return extractChapterSegments(entry.html, idx, {
      preferRubyText: settings.value.preferRubyText,
      maxSegmentLength: resolveMaxSegmentLength()
    });
  }

  function clearBreakpointTimer() {
    if (breakpointTimer !== null) {
      clearTimeout(breakpointTimer);
      breakpointTimer = null;
    }
  }

  function persistBreakpointNow() {
    clearBreakpointTimer();
    const id = bookId.value;
    if (!id) return;
    const prefix = currentText.value.slice(0, 48);
    saveTtsBreakpoint({
      bookId: id,
      chapterIndex: chapterIndex.value,
      segmentIndex: segmentIndex.value,
      textPrefix: prefix,
      updatedAt: Date.now()
    });
  }

  function scheduleBreakpointSave() {
    clearBreakpointTimer();
    if (!bookId.value) return;
    breakpointTimer = setTimeout(() => {
      breakpointTimer = null;
      persistBreakpointNow();
    }, BREAKPOINT_SAVE_DEBOUNCE_MS);
  }

  function computeLogicalChapterPosition(idx: number, segIdx: number, segTotal: number) {
    const entry = cachedChapters[idx];
    const localRatio = segTotal > 1 ? Math.min(1, Math.max(0, segIdx / (segTotal - 1))) : 0;
    const sourceIndex = entry?.sourceChapterIndex;
    if (sourceIndex === undefined) {
      return { chapterIndex: idx, chapterRatio: localRatio };
    }
    let start = idx;
    let end = idx + 1;
    while (cachedChapters[start - 1]?.sourceChapterIndex === sourceIndex) start--;
    while (cachedChapters[end]?.sourceChapterIndex === sourceIndex) end++;
    return {
      chapterIndex: sourceIndex,
      chapterRatio: (idx - start + localRatio) / Math.max(1, end - start)
    };
  }

  function computeOverallBookRatio(idx: number, segIdx: number, segTotal: number): number {
    const totalChapters = cachedChapters.length;
    if (totalChapters <= 0) return 0;
    const localRatio = segTotal > 1 ? Math.min(1, Math.max(0, segIdx / (segTotal - 1))) : 0;
    return Math.min(1, Math.max(0, (idx + localRatio) / totalChapters));
  }

  function isReaderOnListeningBookForeground(): boolean {
    if (!bookId.value) return false;
    if (typeof document !== 'undefined' && document.hidden) return false;
    const reader = useReaderStore();
    return reader.currentBook?.id === bookId.value;
  }

  async function flushBackgroundProgress(options: { includePosition?: boolean } = {}) {
    const id = bookId.value;
    if (!id) {
      backgroundDeltaMs = 0;
      return;
    }
    const deltaMs = Math.max(0, Math.round(backgroundDeltaMs));
    backgroundDeltaMs = 0;
    const shouldWritePosition = options.includePosition !== false && !followPaused.value;
    if (deltaMs <= 0 && !shouldWritePosition) return;

    const shelf = useShelfStore();
    const existing = (shelf.progressMap[id] ?? await HomuraStore.getProgress(id).catch(() => null)) as
      (ReadingProgress & { id?: string; layout?: Record<string, unknown>; chapterIndex?: number; chapterRatio?: number; total?: number; ratio?: number; type?: string }) | null;
    const now = Date.now();
    const logical = computeLogicalChapterPosition(chapterIndex.value, segmentIndex.value, segmentsCount.value);
    const overallRatio = computeOverallBookRatio(chapterIndex.value, segmentIndex.value, segmentsCount.value);

    const nextRecord = {
      ...(existing ?? {}),
      id,
      type: existing?.type || 'novel',
      ...(shouldWritePosition
        ? {
            chapterIndex: logical.chapterIndex,
            chapterRatio: logical.chapterRatio,
            ratio: overallRatio
          }
        : {}),
      // 保留现有排版记录（direction/fontSize/fontFamily 等），绝不覆盖
      ...(existing?.layout ? { layout: { ...existing.layout } } : {}),
      readingDurationMs: Math.max(0, (existing?.readingDurationMs ?? 0) + deltaMs),
      updatedAt: now
    };

    shelf.setProgressRecord(nextRecord);
    if (deltaMs > 0) {
      void recordReadingDelta({
        bookId: id,
        bookType: 'novel',
        durationMs: deltaMs,
        pages: 0,
        timestampMs: now
      }).catch(() => {});
    }
    try {
      const saved = await HomuraStore.saveProgress(nextRecord, deltaMs);
      if (shelf.progressMap[id] === nextRecord && saved.readingDurationMs !== nextRecord.readingDurationMs) {
        shelf.setProgressRecord({ ...nextRecord, readingDurationMs: saved.readingDurationMs });
      }
    } catch {
      // 忽略单次写盘失败，下次 tick / 暂停会继续提交
    }
  }

  function stopProgressTicker(flush = true) {
    if (progressTicker !== null) {
      clearInterval(progressTicker);
      progressTicker = null;
    }
    if (lastTickAt > 0 && !isReaderOnListeningBookForeground()) {
      const elapsed = Math.max(0, Date.now() - lastTickAt);
      if (elapsed > 0 && elapsed < 10_000) backgroundDeltaMs += elapsed;
    }
    lastTickAt = 0;
    if (flush) {
      void flushBackgroundProgress({ includePosition: true });
    }
  }

  function startProgressTicker() {
    if (progressTicker !== null) return;
    lastTickAt = Date.now();
    progressTicker = setInterval(() => {
      const now = Date.now();
      const elapsed = Math.max(0, Math.min(10_000, now - lastTickAt));
      lastTickAt = now;
      if (status.value !== 'playing' || !bookId.value) return;

      if (isReaderOnListeningBookForeground()) {
        // 前台阅读页正在看同一本书时，只保活阅读器时钟，防止与 reader 双倍计时
        const reader = useReaderStore();
        reader.noteReadingActivity?.();
        return;
      }

      backgroundDeltaMs += elapsed;
      if (backgroundDeltaMs >= BACKGROUND_FLUSH_INTERVAL_MS) {
        void flushBackgroundProgress({ includePosition: true });
      }
    }, 1_000);
  }

  function clearSleepTimer() {
    if (sleepTimerInterval !== null) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
    sleepDeadlineAt = 0;
    sleepTimerRemainingMs.value = 0;
  }

  function setSleepTimer(mode: TtsSleepTimerMode) {
    clearSleepTimer();
    sleepTimerMode.value = mode;
    if (mode === 'off' || mode === 'chapter') return;
    const duration = SLEEP_DURATIONS_MS[mode];
    sleepDeadlineAt = Date.now() + duration;
    sleepTimerRemainingMs.value = duration;
    sleepTimerInterval = setInterval(() => {
      const remain = Math.max(0, sleepDeadlineAt - Date.now());
      sleepTimerRemainingMs.value = remain;
      if (remain <= 0) {
        clearSleepTimer();
        sleepTimerMode.value = 'off';
        void pause();
      }
    }, 1_000);
  }

  function syncAndroidPlaybackState(state: 'playing' | 'paused' | 'stopped') {
    const payload = {
      state,
      canPrev: hasPrevSentence.value,
      canNext: hasNextSentence.value
    };
    void (engine?.setPlaybackState?.(payload) ?? androidMediaBridge.setPlaybackState(payload));
  }

  function syncMetadata() {
    const payload = {
      title: bookTitle.value || 'HOMURA',
      subtitle: chapterTitle.value || '',
      bookId: bookId.value || ''
    };
    void (engine?.updateMetadata?.(payload) ?? androidMediaBridge.updateMetadata(payload));
  }

  function handleEngineEvent(event: TtsEngineEvent) {
    if (disposed) return;

    if (event.type === 'audio-noisy') {
      if (status.value === 'playing' || status.value === 'loading') {
        void pause();
      }
      return;
    }

    if (event.type === 'audio-focus') {
      if (event.focus === 'loss') {
        pausedByTransientFocus = false;
        ducked = false;
        engine?.setVolume?.(currentEffectiveVolume());
        if (status.value === 'playing' || status.value === 'loading') void pause();
      } else if (event.focus === 'loss-transient') {
        if (status.value === 'playing' || status.value === 'loading') {
          pausedByTransientFocus = true;
          void pause();
        }
      } else if (event.focus === 'loss-duck') {
        ducked = true;
        engine?.setVolume?.(currentEffectiveVolume());
      } else if (event.focus === 'gain') {
        ducked = false;
        engine?.setVolume?.(currentEffectiveVolume());
        if (pausedByTransientFocus && status.value === 'paused') {
          pausedByTransientFocus = false;
          void resume();
        }
      }
      return;
    }

    if (event.type === 'media-action') {
      switch (event.action) {
        case 'play':
          void resume();
          break;
        case 'pause':
          void pause();
          break;
        case 'toggle':
          void togglePlayPause();
          break;
        case 'next':
          void nextSentence();
          break;
        case 'prev':
          void prevSentence();
          break;
        case 'stop':
          void stop();
          break;
      }
      return;
    }

    // 试听事件复用主引擎与共享原生通道，避免覆盖 Android 全局 EventChannel
    if (event.utteranceId && previewUtteranceId && event.utteranceId === previewUtteranceId) {
      if (event.type === 'start') {
        previewStatus.value = 'playing';
      } else if (event.type === 'done' || event.type === 'error' || event.type === 'cancel') {
        resetPreviewState();
      }
      return;
    }

    // 过滤非当前 utterance 的迟到事件
    if (event.utteranceId && activeUtteranceId && event.utteranceId !== activeUtteranceId) {
      return;
    }

    if (event.type === 'progress') {
      sentenceCurrentSec.value = event.currentTime;
      sentenceDurationSec.value = event.duration;
      if (activeChunk && activeChunk.spans.length > 1 && event.duration > 0) {
        const nextSegIdx = resolveSegmentIndexAtRatio(activeChunk, event.currentTime / event.duration);
        if (nextSegIdx !== segmentIndex.value && nextSegIdx >= 0 && nextSegIdx < currentSegments.length) {
          segmentIndex.value = nextSegIdx;
          currentText.value = currentSegments[nextSegIdx].text;
          scheduleBreakpointSave();
        }
      }
      return;
    }

    if (event.type === 'start') {
      if (status.value === 'loading') {
        status.value = 'playing';
        startProgressTicker();
        syncAndroidPlaybackState('playing');
      }
      return;
    }

    if (event.type === 'cancel') {
      return;
    }

    if (event.type === 'error') {
      stopProgressTicker(true);
      status.value = 'error';
      errorMessage.value = event.message || '朗读出错';
      syncAndroidPlaybackState('paused');
      return;
    }

    if (event.type === 'done') {
      if (status.value !== 'playing' && status.value !== 'loading') return;
      void advanceAfterSentenceDone();
    }
  }

  async function ensureEngine(kindOverride?: TtsEngineKind): Promise<TtsEngineAdapter> {
    const desired = kindOverride ?? settings.value.engine;
    if (engine && engineKind === desired) return engine;
    if (engine) {
      const old = engine;
      engine = null;
      engineKind = null;
      await old.dispose().catch(() => {});
    }
    const created = createTtsEngine(desired, {
      onEvent: handleEngineEvent,
      androidMediaBridge
    });
    engine = created;
    engineKind = desired;
    await created.init();
    return created;
  }

  async function ensureChapterLoaded(idx: number): Promise<boolean> {
    const entry = cachedChapters[idx];
    if (!entry) return false;
    if (!entry.chmLazy && entry.html) return true;
    if (!entry.chmLazy) return true;

    const id = bookId.value;
    if (!id || cachedFormat !== 'chm') return false;

    if (chmLoadPromise) {
      await chmLoadPromise;
      if (!cachedChapters[idx]?.chmLazy) return true;
    }

    const loadTask = (async () => {
      const reader = useReaderStore();
      if (reader.currentBook?.id === id && typeof reader.ensureChmChapterReady === 'function') {
        await reader.ensureChmChapterReady(idx, { render: false });
        if (bookId.value !== id || disposed) return;
        const freshChapters = reader.currentBook?.chapters || [];
        freshChapters.forEach((chap, cIdx) => {
          if (cachedChapters[cIdx] && !chap?.chmLazy) {
            cachedChapters[cIdx] = {
              ...cachedChapters[cIdx],
              title: String(chap.title || cachedChapters[cIdx].title),
              html: String(chap.shadowHtml ?? chap.htmlContent ?? chap.html ?? ''),
              chmLazy: false
            };
          }
        });
        return;
      }

      if (!cachedBookMeta) return;
      let tempBook: Book | null = null;
      try {
        tempBook = await readStoredBook(cachedBookMeta);
        if (!tempBook) return;
        await hydrateChmChapterWindow(tempBook, idx, 0, 3);
        if (bookId.value !== id || disposed) return;
        const freshChapters = tempBook.chapters || [];
        freshChapters.forEach((chap, cIdx) => {
          if (cachedChapters[cIdx] && !chap?.chmLazy) {
            cachedChapters[cIdx] = {
              ...cachedChapters[cIdx],
              title: String(chap.title || cachedChapters[cIdx].title),
              html: String(chap.shadowHtml ?? chap.htmlContent ?? chap.html ?? ''),
              chmLazy: false
            };
          }
        });
      } finally {
        if (tempBook) {
          await releaseReadingResources(tempBook).catch(() => {});
        }
      }
    })();

    chmLoadPromise = loadTask.finally(() => {
      if (chmLoadPromise === loadTask) chmLoadPromise = null;
    });
    await chmLoadPromise;
    return !cachedChapters[idx]?.chmLazy;
  }

  function isChunkingEnabled(): boolean {
    return settings.value.engine === 'http'
      && activeProvider.value?.type !== 'system'
      && activeProvider.value?.consistentProsody !== false;
  }

  function getChunkOptions(): TtsChunkOptions {
    return getProviderChunkOptions(activeProvider.value?.type, isChunkingEnabled());
  }

  function resolvePrefetchLookahead(): number {
    return activeProvider.value?.type === 'local-qwen3'
      ? LOCAL_QWEN3_PREFETCH_LOOKAHEAD
      : HTTP_PREFETCH_LOOKAHEAD;
  }

  function makeChunkCacheKey(chunk: TtsPlaybackChunk, targetBookId?: string): string {
    return buildStableTtsChunkCacheKey({
      bookId: targetBookId ?? bookId.value,
      chunk,
      provider: activeProvider.value,
      fallbackPresetId: activePreset.value?.id,
      voiceId: settings.value.voiceId,
      isHttpEngine: settings.value.engine === 'http',
      preferRubyText: settings.value.preferRubyText,
      rate: settings.value.rate
    });
  }

  function refreshBufferedAheadCount() {
    if (settings.value.engine !== 'http' || !engine?.hasCached || !currentSegments.length) {
      bufferedAheadCount.value = 0;
      return;
    }
    const startIdx = activeChunk ? activeChunk.endSegmentIndex + 1 : segmentIndex.value + 1;
    const futureChunks = buildChunkSequenceFrom(currentSegments, startIdx, chapterIndex.value, resolvePrefetchLookahead(), getChunkOptions());
    let count = 0;
    for (const chunk of futureChunks) {
      const key = makeChunkCacheKey(chunk);
      if (!engine.hasCached(key)) break;
      count += chunk.endSegmentIndex - chunk.startSegmentIndex + 1;
    }
    bufferedAheadCount.value = count;
  }

  function refreshAudioCacheStats() {
    const stats = engine?.getCacheStats?.() ?? { entries: 0, bytes: 0 };
    audioCacheEntries.value = stats.entries;
    audioCacheBytes.value = diskCacheStats.value.totalBytes || stats.bytes;
    refreshBufferedAheadCount();
    void getTtsDiskCacheStats().then(next => {
      if (disposed) return;
      diskCacheStats.value = next;
      audioCacheBytes.value = next.totalBytes > 0 ? next.totalBytes : (engine?.getCacheStats?.().bytes ?? 0);
    }).catch(() => {});
  }

  function setDiskCacheEnabled(enabled: boolean) {
    diskCacheEnabled.value = writeTtsDiskCacheEnabled(enabled);
  }

  async function setTempCacheLimitMb(mb: TtsTempCacheLimitMb) {
    tempCacheLimitMb.value = writeTtsTempCacheLimitMb(mb);
    // 重新触发一次非 pinned 淘汰（用当前已有 pinned 书籍列表刷新状态）
    const current = await getTtsDiskCacheStats();
    diskCacheStats.value = current;
    const firstPinned = current.books.find(b => !b.pinned);
    if (firstPinned && current.tempBytes > tempCacheLimitMb.value * 1024 * 1024) {
      diskCacheStats.value = await setTtsBookPinned(firstPinned.bookId, firstPinned.bookTitle, false);
    }
    audioCacheBytes.value = diskCacheStats.value.totalBytes;
  }

  async function clearAudioCache(mode: 'temp' | 'book' | 'all' = 'all', targetBookId?: string) {
    if (mode === 'all' || (mode === 'book' && targetBookId && targetBookId === bookId.value)) {
      engine?.cancelPrefetches?.();
      engine?.clearCache?.();
    }
    if (mode === 'all' || (mode === 'book' && targetBookId && audiobookJob.value?.bookId === targetBookId)) {
      cancelAudiobookBuild();
    }
    if (mode === 'all') {
      bookCachedEntriesMap.clear();
    } else if (mode === 'book' && targetBookId) {
      bookCachedEntriesMap.delete(targetBookId);
    } else if (mode === 'temp') {
      bookCachedEntriesMap.clear();
    }
    const next = await clearTtsDiskCache(mode, targetBookId).catch(() => null);
    if (next) {
      diskCacheStats.value = next;
      audioCacheBytes.value = next.totalBytes;
    }
    refreshAudioCacheStats();
    if (audiobookTargetBook.value && audiobookChapters.value.length > 0) {
      await refreshAudiobookPlanCompletion();
    }
  }

  async function fetchRemoteVoices(target: TtsProvider): Promise<TtsVoiceInfo[]> {
    return fetchProviderRemoteVoices(target);
  }

  function buildLookaheadPrefetchItems(
    cIdx: number,
    afterSegmentIdx: number,
    options: { audiobookMode?: boolean } = {}
  ): TtsPrefetchItem[] {
    const items: TtsPrefetchItem[] = [];
    const chunkOptions = getChunkOptions();
    const useContext = isChunkingEnabled();
    const bookEntries = bookCachedEntriesMap.get(bookId.value) || [];
    const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
    const audiobookMode = options.audiobookMode === true;

    const toPrefetchItem = (
      segs: TtsSegment[],
      chunk: TtsPlaybackChunk,
      meta: { cacheKey: string; cacheKeyHash?: string; builtRate?: number; cacheOnly?: boolean }
    ): TtsPrefetchItem => {
      const ctx = useContext ? extractContextWindow(segs, chunk.startSegmentIndex, chunk.endSegmentIndex) : undefined;
      return {
        cacheKey: meta.cacheKey,
        ...(meta.cacheKeyHash ? { cacheKeyHash: meta.cacheKeyHash } : {}),
        ...(meta.builtRate ? { builtRate: meta.builtRate } : {}),
        ...(meta.cacheOnly ? { cacheOnly: true } : {}),
        text: chunk.text,
        bookId: bookId.value,
        bookTitle: bookTitle.value,
        chapterIndex: chunk.chapterIndex,
        chunkId: chunk.id,
        ...(ctx?.previousText ? { previousText: ctx.previousText } : {}),
        ...(ctx?.nextText ? { nextText: ctx.nextText } : {}),
        ...(useContext ? { speechMix: chunk.speechMix, roleSpans: chunk.roleSpans } : {})
      };
    };

    const lookahead = resolvePrefetchLookahead();
    const pushFromChapter = (segs: TtsSegment[], targetChapIdx: number, startSeg: number): boolean => {
      let cursor = startSeg;
      while (items.length < lookahead && cursor < segs.length) {
        const resolved = resolveChapterPlaybackPlanForSegment({
          bookId: bookId.value,
          chapterIndex: targetChapIdx,
          segmentIndex: cursor,
          segments: segs,
          currentChunkOptions: chunkOptions,
          currentProvider: prov,
          currentRate: settings.value.rate,
          fallbackPresetId: activePreset.value?.id,
          voiceId: settings.value.voiceId,
          preferRubyText: settings.value.preferRubyText,
          isHttpEngine: settings.value.engine === 'http',
          bookEntries
        });
        if (!resolved) break;
        // 播放已制作有声书期间禁止预缓冲触发未制作章节或块的实时合成（Q2=A）
        if (audiobookMode && !resolved.hitAudiobook) {
          return false;
        }
        items.push(toPrefetchItem(segs, resolved.chunk, {
          cacheKey: resolved.cacheKey,
          cacheKeyHash: resolved.cacheKeyHash,
          builtRate: resolved.builtRate,
          cacheOnly: resolved.hitAudiobook
        }));
        cursor = resolved.chunk.endSegmentIndex + 1;
      }
      return true;
    };

    const canContinue = pushFromChapter(currentSegments, cIdx, afterSegmentIdx + 1);
    if (canContinue && items.length < lookahead && sleepTimerMode.value !== 'chapter') {
      const nextChap = cIdx + 1;
      if (nextChap < cachedChapters.length && !cachedChapters[nextChap].chmLazy) {
        const nextSegs = extractSegmentsForChapter(nextChap);
        pushFromChapter(nextSegs, nextChap, 0);
      }
    }
    return items;
  }

  function schedulePrefetchWindow(cIdx: number, sIdx: number, options: { audiobookMode?: boolean } = {}) {
    if (!engine) return;
    const audiobookMode = options.audiobookMode === true;
    if (!audiobookMode && settings.value.engine !== 'http') return;
    const preset = activePreset.value;
    const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
    if (!audiobookMode && !preset && !prov) return;

    const items = buildLookaheadPrefetchItems(cIdx, sIdx, options);
    if (!items.length) return;

    if (engine.prefetchBatch) {
      engine.prefetchBatch(items, settings.value, preset, prov, () => {
        refreshAudioCacheStats();
      });
      return;
    }

    if (!audiobookMode && engine.prefetch) {
      void engine.prefetch(items[0].cacheKey, items[0].text, settings.value, preset, prov).finally(() => {
        refreshAudioCacheStats();
      });
    }
  }

  async function findPlayableChapter(startIdx: number, direction: 1 | -1 = 1): Promise<{ chapterIdx: number; segments: TtsSegment[] } | null> {
    let idx = startIdx;
    while (idx >= 0 && idx < cachedChapters.length) {
      await ensureChapterLoaded(idx);
      const segs = extractSegmentsForChapter(idx);
      if (segs.length > 0) return { chapterIdx: idx, segments: segs };
      idx += direction;
    }
    return null;
  }

  async function speakCurrentSegment(token: number) {
    clearChunkPauseTimer();
    const seg = currentSegments[segmentIndex.value];
    if (!seg || token !== playbackToken || disposed) return;

    currentText.value = seg.text;
    sentenceCurrentSec.value = 0;
    sentenceDurationSec.value = 0;
    errorMessage.value = '';
    status.value = 'loading';
    scheduleBreakpointSave();

    const uttId = `utt_${++utteranceSeq}`;
    activeUtteranceId = uttId;
    resetPreviewState();

    try {
      if (settings.value.engine === 'http') {
        await credentialsReady;
        if (token !== playbackToken || disposed) return;
      }
      const bookEntries = await ensureBookCachedEntries(bookId.value);
      if (token !== playbackToken || disposed) return;

      const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
      const resolved = resolveChapterPlaybackPlanForSegment({
        bookId: bookId.value,
        chapterIndex: chapterIndex.value,
        segmentIndex: segmentIndex.value,
        segments: currentSegments,
        currentChunkOptions: getChunkOptions(),
        currentProvider: prov,
        currentRate: settings.value.rate,
        fallbackPresetId: activePreset.value?.id,
        voiceId: settings.value.voiceId,
        preferRubyText: settings.value.preferRubyText,
        isHttpEngine: settings.value.engine === 'http',
        bookEntries
      });
      if (!resolved) return;

      const chunk = resolved.chunk;
      activeChunk = chunk;
      activeChunkFromAudiobook = resolved.hitAudiobook;

      const targetEngineKind: TtsEngineKind = resolved.hitAudiobook ? 'http' : settings.value.engine;
      const activeEngine = await ensureEngine(targetEngineKind);
      if (token !== playbackToken || disposed) return;
      syncMetadata();

      const cacheKey = resolved.hitAudiobook
        ? resolved.cacheKey
        : makeChunkCacheKey(chunk);
      const useContext = isChunkingEnabled();
      const context = useContext
        ? extractContextWindow(currentSegments, chunk.startSegmentIndex, chunk.endSegmentIndex)
        : undefined;
      const alreadyCached = Boolean(activeEngine.hasCached?.(cacheKey));
      if (alreadyCached || resolved.hitAudiobook) {
        schedulePrefetchWindow(chapterIndex.value, chunk.endSegmentIndex, { audiobookMode: resolved.hitAudiobook });
      }
      await activeEngine.speak({
        utteranceId: uttId,
        text: chunk.text,
        settings: settings.value,
        preset: activePreset.value,
        provider: prov,
        cacheKey,
        ...(resolved.cacheKeyHash ? { cacheKeyHash: resolved.cacheKeyHash } : {}),
        ...(resolved.hitAudiobook ? { cacheOnly: true, builtRate: resolved.builtRate } : {}),
        ...(resolved.initialSeekRatio > 0 ? { initialSeekRatio: resolved.initialSeekRatio } : {}),
        bookId: bookId.value,
        bookTitle: bookTitle.value,
        chapterIndex: chapterIndex.value,
        chunkId: chunk.id,
        persistCache: diskCacheEnabled.value,
        ...(context?.previousText ? { previousText: context.previousText } : {}),
        ...(context?.nextText ? { nextText: context.nextText } : {}),
        ...(useContext ? { speechMix: chunk.speechMix, roleSpans: chunk.roleSpans } : {}),
        metadata: {
          title: bookTitle.value || 'HOMURA',
          subtitle: chapterTitle.value || '',
          bookId: bookId.value
        },
        canPrev: hasPrevSentence.value,
        canNext: hasNextSentence.value,
        effectiveVolume: currentEffectiveVolume()
      });
      if (token !== playbackToken || disposed) return;
      if (!alreadyCached && !resolved.hitAudiobook) {
        schedulePrefetchWindow(chapterIndex.value, chunk.endSegmentIndex, { audiobookMode: false });
      }
      refreshAudioCacheStats();
      if (status.value === 'loading') {
        status.value = 'playing';
        startProgressTicker();
        syncAndroidPlaybackState('playing');
      }
    } catch (err) {
      if (token !== playbackToken || disposed) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      stopProgressTicker(true);
      status.value = 'error';
      errorMessage.value = formatTtsError(err);
      syncAndroidPlaybackState('paused');
    }
  }

  async function loadAndSpeak(targetChapter: number, targetSegment: number, direction: 1 | -1 = 1) {
    clearChunkPauseTimer();
    const token = ++playbackToken;
    const prevChapter = chapterIndex.value;
    const found = await findPlayableChapter(targetChapter, direction);
    if (token !== playbackToken || disposed) return;
    if (!found) {
      stopProgressTicker(true);
      status.value = 'paused';
      syncAndroidPlaybackState('paused');
      return;
    }

    if (found.chapterIdx !== prevChapter) {
      void flushBackgroundProgress({ includePosition: true });
    }
    currentSegments = found.segments;
    chapterIndex.value = found.chapterIdx;
    chapterTitle.value = cachedChapters[found.chapterIdx]?.title || '';
    segmentsCount.value = found.segments.length;
    const clampedSeg = found.chapterIdx === targetChapter
      ? Math.max(0, Math.min(found.segments.length - 1, targetSegment))
      : (direction === 1 ? 0 : found.segments.length - 1);
    segmentIndex.value = clampedSeg;
    await speakCurrentSegment(token);
  }

  async function advanceAfterSentenceDone() {
    clearChunkPauseTimer();
    const prevChunk = activeChunk;
    const nextIdx = (prevChunk ? prevChunk.endSegmentIndex : segmentIndex.value) + 1;
    if (nextIdx < currentSegments.length) {
      const nextChunk = buildPlaybackChunkFrom(currentSegments, nextIdx, chapterIndex.value, getChunkOptions());
      const pauseMs = settings.value.engine === 'http' && shouldPauseBetweenChunks(prevChunk, nextChunk)
        ? TTS_INTER_PARAGRAPH_PAUSE_MS
        : 0;
      const token = ++playbackToken;
      segmentIndex.value = nextIdx;
      if (pauseMs > 0) {
        currentText.value = currentSegments[nextIdx].text;
        await new Promise<void>(resolve => {
          chunkPauseTimer = setTimeout(() => {
            chunkPauseTimer = null;
            resolve();
          }, pauseMs);
        });
        if (token !== playbackToken || disposed) return;
      }
      await speakCurrentSegment(token);
      return;
    }

    if (sleepTimerMode.value === 'chapter') {
      sleepTimerMode.value = 'off';
      await pause();
      return;
    }

    if (chapterIndex.value + 1 < cachedChapters.length) {
      await loadAndSpeak(chapterIndex.value + 1, 0, 1);
      return;
    }

    // 整本书朗读完毕
    stopProgressTicker(true);
    persistBreakpointNow();
    status.value = 'paused';
    syncAndroidPlaybackState('paused');
  }

  function resolveReaderStartChapter(): number {
    const reader = useReaderStore();
    const pages = reader.activePages;
    const page = pages[reader.currentIndex];
    if (page && typeof page.chapterIndex === 'number' && page.chapterIndex >= 0) {
      return page.chapterIndex;
    }
    return 0;
  }

  async function startFromReader(opts: StartFromReaderOptions = {}) {
    const reader = useReaderStore();
    const book = reader.currentBook;
    if (!book || book.type === 'manga' || !Array.isArray(book.chapters) || book.chapters.length === 0) {
      errorMessage.value = '当前书籍不支持听书';
      return;
    }

    const switchingBook = book.id !== bookId.value;
    if (switchingBook && bookId.value) {
      playbackToken++;
      stopProgressTicker(true);
      persistBreakpointNow();
      await engine?.stop().catch(() => {});
    }

    const shelf = useShelfStore();
    const shelfBook = shelf.library.find(item => item.id === book.id);
    cachedBookMeta = shelfBook ?? {
      id: book.id,
      title: book.title,
      type: book.type,
      format: book.format,
      author: book.author
    };
    cachedFormat = String(book.format || '').toLowerCase();
    cachedChapters = snapshotChapterEntries(book.chapters);
    chaptersCount.value = cachedChapters.length;

    bookId.value = book.id;
    bookTitle.value = String(book.title || '');
    bookCover.value = shelf.coverFor(cachedBookMeta) || book.cover || null;
    followPaused.value = false;
    pausedByTransientFocus = false;
    errorMessage.value = '';

    const readerChapter = Number.isInteger(opts.chapterIndex) && Number(opts.chapterIndex) >= 0
      ? Math.min(cachedChapters.length - 1, Number(opts.chapterIndex))
      : resolveReaderStartChapter();

    let targetChapter = readerChapter;
    let targetSegment = 0;

    if (!opts.forceStartHere && !opts.textPrefix) {
      const bp = getTtsBreakpoint(book.id);
      // 仅当旧断点与当前阅读页属于同一章时才恢复句内断点，切章后优先从当前章开头播（Q3=A）
      if (bp && bp.chapterIndex === readerChapter && bp.chapterIndex < cachedChapters.length) {
        targetChapter = bp.chapterIndex;
        await ensureChapterLoaded(targetChapter);
        const segs = extractSegmentsForChapter(targetChapter);
        if (segs.length > 0) {
          const matched = bp.textPrefix ? findSegmentByTextPrefix(segs, bp.textPrefix) : -1;
          targetSegment = matched >= 0 ? matched : Math.min(segs.length - 1, bp.segmentIndex);
        }
      }
    } else if (opts.textPrefix) {
      await ensureChapterLoaded(targetChapter);
      const segs = extractSegmentsForChapter(targetChapter);
      const matched = findSegmentByTextPrefix(segs, opts.textPrefix);
      targetSegment = matched >= 0 ? matched : 0;
    }

    await loadAndSpeak(targetChapter, targetSegment, 1);
  }

  async function startFromSegment(targetChapter: number, targetSegment: number) {
    if (!cachedChapters.length || !bookId.value) return;
    followPaused.value = false;
    pausedByTransientFocus = false;
    const clampedChapter = Math.max(0, Math.min(cachedChapters.length - 1, targetChapter));
    await loadAndSpeak(clampedChapter, Math.max(0, targetSegment), 1);
  }

  async function startFromTextPrefix(targetChapter: number, textPrefix: string) {
    if (!cachedChapters.length || !bookId.value) {
      await startFromReader({ chapterIndex: targetChapter, textPrefix, forceStartHere: true });
      return;
    }
    const clampedChapter = Math.max(0, Math.min(cachedChapters.length - 1, targetChapter));
    await ensureChapterLoaded(clampedChapter);
    const segs = extractSegmentsForChapter(clampedChapter);
    const matched = findSegmentByTextPrefix(segs, textPrefix);
    await startFromSegment(clampedChapter, matched >= 0 ? matched : 0);
  }

  async function pause() {
    clearChunkPauseTimer();
    playbackToken++;
    stopProgressTicker(true);
    persistBreakpointNow();
    engine?.cancelPrefetches?.();
    if (status.value === 'idle') return;
    status.value = 'paused';
    await engine?.pause().catch(() => {});
    syncAndroidPlaybackState('paused');
  }

  async function resume() {
    if (!bookId.value || !cachedChapters.length) return;
    pausedByTransientFocus = false;
    errorMessage.value = '';
    if (engine && status.value === 'paused' && settings.value.engine === 'http') {
      try {
        status.value = 'playing';
        startProgressTicker();
        syncAndroidPlaybackState('playing');
        await engine.resume();
        schedulePrefetchWindow(chapterIndex.value, activeChunk ? activeChunk.endSegmentIndex : segmentIndex.value, {
          audiobookMode: activeChunkFromAudiobook
        });
        return;
      } catch {
        // 无缓存音频时重播当前句
      }
    }
    const token = ++playbackToken;
    if (!currentSegments.length) {
      await loadAndSpeak(chapterIndex.value, segmentIndex.value, 1);
      return;
    }
    await speakCurrentSegment(token);
  }

  async function togglePlayPause() {
    if (status.value === 'playing' || status.value === 'loading') {
      await pause();
    } else if (bookId.value) {
      await resume();
    } else {
      await startFromReader();
    }
  }

  async function stop(options: { saveBreakpoint?: boolean } = {}) {
    clearChunkPauseTimer();
    playbackToken++;
    activeUtteranceId = '';
    activeChunk = null;
    activeChunkFromAudiobook = false;
    resetPreviewState();
    pausedByTransientFocus = false;
    ducked = false;
    clearSleepTimer();
    sleepTimerMode.value = 'off';
    const shouldSaveBreakpoint = options.saveBreakpoint !== false;
    stopProgressTicker(shouldSaveBreakpoint);
    if (shouldSaveBreakpoint) {
      persistBreakpointNow();
    } else {
      clearBreakpointTimer();
    }
    if (engine) {
      await engine.stop().catch(() => {});
    }
    void unloadLocalTts();
    refreshAudioCacheStats();
    androidMediaBridge.setPlaybackState({ state: 'stopped', canPrev: false, canNext: false }).catch(() => {});
    bookId.value = '';
    bookTitle.value = '';
    bookCover.value = null;
    chapterIndex.value = 0;
    chapterTitle.value = '';
    segmentIndex.value = 0;
    segmentsCount.value = 0;
    bufferedAheadCount.value = 0;
    sentenceCurrentSec.value = 0;
    sentenceDurationSec.value = 0;
    currentText.value = '';
    errorMessage.value = '';
    followPaused.value = false;
    status.value = 'idle';
    cachedBookMeta = null;
    cachedChapters = [];
    chaptersCount.value = 0;
    cachedFormat = '';
    currentSegments = [];
  }

  function trySeekWithinActiveChunk(targetSegment: number): boolean {
    if (!activeChunk || activeChunk.chapterIndex !== chapterIndex.value) return false;
    if (status.value !== 'playing' || sentenceDurationSec.value <= 0 || !engine?.seekTo) return false;
    const startRatio = getSegmentStartRatio(activeChunk, targetSegment);
    if (startRatio === null) return false;
    segmentIndex.value = targetSegment;
    currentText.value = currentSegments[targetSegment]?.text || '';
    engine.seekTo(startRatio * sentenceDurationSec.value);
    scheduleBreakpointSave();
    return true;
  }

  async function seekToSegment(targetSegment: number) {
    if (!bookId.value || !currentSegments.length) return;
    clearChunkPauseTimer();
    const clamped = Math.max(0, Math.min(currentSegments.length - 1, Math.round(targetSegment)));
    followPaused.value = false;
    pausedByTransientFocus = false;
    if (trySeekWithinActiveChunk(clamped)) return;
    segmentIndex.value = clamped;
    sentenceCurrentSec.value = 0;
    sentenceDurationSec.value = 0;
    const token = ++playbackToken;
    await speakCurrentSegment(token);
  }

  async function nextSentence() {
    if (!bookId.value || !cachedChapters.length) return;
    clearChunkPauseTimer();
    if (segmentIndex.value + 1 < currentSegments.length) {
      const targetIdx = segmentIndex.value + 1;
      if (trySeekWithinActiveChunk(targetIdx)) return;
      segmentIndex.value = targetIdx;
      const token = ++playbackToken;
      await speakCurrentSegment(token);
    } else if (chapterIndex.value + 1 < cachedChapters.length) {
      await loadAndSpeak(chapterIndex.value + 1, 0, 1);
    }
  }

  async function prevSentence() {
    if (!bookId.value || !cachedChapters.length) return;
    clearChunkPauseTimer();
    if (segmentIndex.value > 0) {
      const targetIdx = segmentIndex.value - 1;
      if (trySeekWithinActiveChunk(targetIdx)) return;
      segmentIndex.value = targetIdx;
      const token = ++playbackToken;
      await speakCurrentSegment(token);
    } else if (chapterIndex.value > 0) {
      await loadAndSpeak(chapterIndex.value - 1, Number.MAX_SAFE_INTEGER, -1);
    }
  }

  async function nextChapter() {
    if (!bookId.value || chapterIndex.value + 1 >= cachedChapters.length) return;
    await loadAndSpeak(chapterIndex.value + 1, 0, 1);
  }

  async function prevChapter() {
    if (!bookId.value || chapterIndex.value <= 0) return;
    await loadAndSpeak(chapterIndex.value - 1, 0, 1);
  }

  function setFollowPaused(value: boolean) {
    followPaused.value = Boolean(value);
  }

  async function openListeningBookInReader() {
    if (!bookId.value) return;
    const reader = useReaderStore();
    if (reader.currentBook?.id !== bookId.value) {
      await reader.openBook(bookId.value);
    }
    if (reader.currentBook?.id === bookId.value) {
      followPaused.value = false;
      await reader.jumpToOutlineEntry(chapterIndex.value);
    }
  }

  async function returnToSpeakingPosition() {
    followPaused.value = false;
    await openListeningBookInReader();
  }

  async function refreshVoices() {
    voicesLoading.value = true;
    try {
      if (settings.value.engine === 'http') {
        await credentialsReady;
      }
      const targetEngine = await ensureEngine();
      const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
      voices.value = await targetEngine.listVoices(settings.value, activePreset.value, prov);
    } catch {
      voices.value = [];
    } finally {
      voicesLoading.value = false;
    }
  }

  function syncPresetsFromProviders(list: TtsProvider[]) {
    const nextPresets = list
      .filter(item => item.type !== 'system')
      .map(providerToLegacyPreset);
    presets.value = writeTtsHttpPresets(nextPresets);
  }

  async function selectProvider(id: string, options: { keepVoicePack?: boolean } = {}) {
    const target = providers.value.find(item => item.id === id);
    if (!target) return;
    const prevMaxLen = resolveMaxSegmentLength(activeProvider.value);
    activeProviderId.value = target.id;
    if (!options.keepVoicePack) {
      const matchedPack = voicePacks.value.find(p => `provider_vpack_${p.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36)}` === target.id);
      activeVoicePackId.value = writeActiveVoicePackId(matchedPack ? matchedPack.id : '');
    }
    const nextMaxLen = resolveMaxSegmentLength(target);
    if (prevMaxLen !== nextMaxLen && bookId.value && cachedChapters.length) {
      const prevText = currentText.value;
      currentSegments = extractSegmentsForChapter(chapterIndex.value);
      segmentsCount.value = currentSegments.length;
      const matched = prevText ? findSegmentByTextPrefix(currentSegments, prevText) : -1;
      segmentIndex.value = matched >= 0 ? matched : Math.min(segmentIndex.value, Math.max(0, currentSegments.length - 1));
      currentText.value = currentSegments[segmentIndex.value]?.text || '';
    }
    const isSystem = target.type === 'system';
    await updateSettings({
      engine: isSystem ? 'system' : 'http',
      rate: target.rate,
      pitch: target.pitch,
      voiceId: isSystem ? target.voiceId : settings.value.voiceId,
      activePresetId: isSystem ? settings.value.activePresetId : target.id,
      activeProviderId: target.id
    });
  }

  function resolveLocalDiscoveryBaseUrl(explicitBaseUrl?: string): string {
    if (explicitBaseUrl && explicitBaseUrl.trim()) return explicitBaseUrl.trim();
    if (activeProvider.value?.type === 'gpt-sovits' && activeProvider.value.baseUrl) {
      return activeProvider.value.baseUrl;
    }
    const gsv = providers.value.find(item => item.type === 'gpt-sovits' && item.baseUrl);
    if (gsv?.baseUrl) return gsv.baseUrl;
    const packWithUrl = voicePacks.value.find(item => item.baseUrl);
    if (packWithUrl?.baseUrl) return packWithUrl.baseUrl;
    return 'http://127.0.0.1:9880/tts';
  }

  async function discoverLocalVoicePacks(baseUrl?: string, options: { silent?: boolean } = {}): Promise<TtsVoicePack[]> {
    voicePacksLoading.value = true;
    if (!options.silent) voicePacksError.value = '';
    try {
      const targetUrl = resolveLocalDiscoveryBaseUrl(baseUrl);
      const discovered = await fetchLocalVoicePacks(targetUrl);
      if (discovered.length > 0) {
        const merged = writeTtsVoicePacks(mergeDiscoveredVoicePacks(voicePacks.value, discovered));
        voicePacks.value = merged;
        // 若当前已激活的 GPT-SoVITS 指向同一本地服务且尚未绑定音色包，自动关联以显示角色信息
        if (!activeVoicePackId.value && activeProvider.value?.type === 'gpt-sovits') {
          const curRef = activeProvider.value.refAudioPath.trim();
          const matched = merged.find(p => p.styles.some(s => s.refAudioPath && s.refAudioPath === curRef))
            ?? (merged.length === 1 ? merged[0] : null);
          if (matched) {
            activeVoicePackId.value = writeActiveVoicePackId(matched.id);
          }
        }
      }
      voicePacksError.value = '';
      return discovered;
    } catch (err) {
      if (!options.silent) {
        voicePacksError.value = formatTtsError(err);
      }
      return [];
    } finally {
      voicePacksLoading.value = false;
    }
  }

  async function selectVoicePack(packId: string, styleId?: string) {
    const target = voicePacks.value.find(item => item.id === packId);
    if (!target) return;
    const nextStyleId = styleId && target.styles.some(s => s.id === styleId)
      ? styleId
      : target.activeStyleId;
    const updatedPack: TtsVoicePack = nextStyleId === target.activeStyleId
      ? target
      : { ...target, activeStyleId: nextStyleId };
    if (updatedPack !== target) {
      voicePacks.value = writeTtsVoicePacks(upsertVoicePackInList(voicePacks.value, updatedPack));
    }
    activeVoicePackId.value = writeActiveVoicePackId(updatedPack.id);

    const linkedId = `provider_vpack_${updatedPack.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36)}`;
    const existing = providers.value.find(item => item.id === linkedId) ?? null;
    const nextProvider = voicePackToProvider(updatedPack, {
      existingProvider: existing,
      rate: existing?.rate ?? settings.value.rate
    });

    // 若音色或情感切换，清掉旧音色预缓冲，确保下一句立刻使用新声线
    engine?.cancelPrefetches?.();
    dirtyCredentialIds.add(nextProvider.id);
    const nextList = writeTtsProviders(upsertProviderInList(providers.value, nextProvider));
    providers.value = nextList;
    syncPresetsFromProviders(nextList);
    persistNativeCredentials();
    await selectProvider(nextProvider.id, { keepVoicePack: true });
  }

  async function importVoicePackFile(file: File): Promise<TtsVoicePack> {
    voicePacksError.value = '';
    if (file.size > MAX_VOICE_PACK_ARCHIVE_BYTES) {
      throw new Error('音色包文件超过 10 MB 上限');
    }
    const buf = await file.arrayBuffer();
    const pack = await parseVoicePackArchive(buf, file.name, resolveLocalDiscoveryBaseUrl());
    voicePacks.value = writeTtsVoicePacks(upsertVoicePackInList(voicePacks.value, pack));
    await selectVoicePack(pack.id);
    return pack;
  }

  async function deleteVoicePack(packId: string): Promise<boolean> {
    const next = writeTtsVoicePacks(removeVoicePackFromList(voicePacks.value, packId));
    if (next.length === voicePacks.value.length) return false;
    voicePacks.value = next;
    if (activeVoicePackId.value === packId) {
      activeVoicePackId.value = writeActiveVoicePackId('');
    }
    const linkedId = `provider_vpack_${packId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36)}`;
    if (providers.value.length > 1 && providers.value.some(item => item.id === linkedId)) {
      await deleteProvider(linkedId);
    }
    return true;
  }

  async function previewVoicePack(packId: string, styleId?: string, sampleText?: string) {
    const target = voicePacks.value.find(item => item.id === packId);
    if (!target) return;
    const effectivePack: TtsVoicePack = styleId && target.styles.some(s => s.id === styleId)
      ? { ...target, activeStyleId: styleId }
      : target;
    const tempProvider = voicePackToProvider(effectivePack, { rate: settings.value.rate });
    await previewProvider(tempProvider, sampleText, { targetId: packId });
  }

  async function saveProvider(provider: TtsProvider, options: { activate?: boolean } = {}) {
    const normalized = normalizeProvider(provider);
    const prev = providers.value.find(item => item.id === normalized.id);
    dirtyCredentialIds.add(normalized.id);
    const nextList = writeTtsProviders(upsertProviderInList(providers.value, normalized));
    providers.value = nextList;
    syncPresetsFromProviders(nextList);
    persistNativeCredentials();

    const shouldActivate = options.activate === true || normalized.id === activeProviderId.value;
    if (shouldActivate) {
      if (prev && (prev.stylePrompt !== normalized.stylePrompt || prev.consistentProsody !== normalized.consistentProsody)) {
        clearAudioCache('temp');
      }
      await selectProvider(normalized.id);
    }
  }

  async function duplicateProvider(id: string): Promise<TtsProvider | null> {
    const source = providers.value.find(item => item.id === id);
    if (!source) return null;
    const copy = createDefaultProvider(source.type, {
      ...source,
      id: generateProviderId(source.type),
      name: `${source.name} 副本`
    });
    dirtyCredentialIds.add(copy.id);
    const nextList = writeTtsProviders(upsertProviderInList(providers.value, copy));
    providers.value = nextList;
    syncPresetsFromProviders(nextList);
    persistNativeCredentials();
    return copy;
  }

  async function deleteProvider(id: string): Promise<boolean> {
    if (providers.value.length <= 1) return false;
    const target = providers.value.find(item => item.id === id);
    if (!target) return false;
    dirtyCredentialIds.add(id);
    const nextList = writeTtsProviders(removeProviderFromList(providers.value, id));
    if (nextList.length === providers.value.length) return false;
    providers.value = nextList;
    syncPresetsFromProviders(nextList);
    persistNativeCredentials();

    if (activeProviderId.value === id) {
      const fallback = nextList.find(item => item.type === 'system') ?? nextList[0];
      if (fallback) await selectProvider(fallback.id);
    } else if (settings.value.activePresetId === id) {
      const nextHttp = nextList.find(item => item.type !== 'system');
      settings.value = writeTtsSettings({ ...settings.value, activePresetId: nextHttp?.id ?? null });
    }
    return true;
  }

  async function updateSettings(patch: Partial<TtsSettings>) {
    const prevEngine = settings.value.engine;
    const prevRuby = settings.value.preferRubyText;
    const prevRate = settings.value.rate;
    const prevPitch = settings.value.pitch;
    const prevVoice = settings.value.voiceId;
    const prevPreset = settings.value.activePresetId;
    const prevVolume = settings.value.volume;
    const prevProviderId = activeProviderId.value;

    let nextProviderId = patch.activeProviderId ?? activeProviderId.value;
    if (!patch.activeProviderId) {
      if (patch.engine === 'system' && activeProvider.value?.type !== 'system') {
        const sys = providers.value.find(item => item.type === 'system');
        if (sys) nextProviderId = sys.id;
      } else if (patch.engine === 'http' && activeProvider.value?.type === 'system') {
        const targetHttpId = patch.activePresetId ?? settings.value.activePresetId;
        const httpProv = (targetHttpId ? providers.value.find(item => item.id === targetHttpId && item.type !== 'system') : null)
          ?? providers.value.find(item => item.type !== 'system');
        if (httpProv) nextProviderId = httpProv.id;
      }
    }
    activeProviderId.value = nextProviderId;

    settings.value = writeTtsSettings({
      ...settings.value,
      ...patch,
      activeProviderId: nextProviderId
    });

    // 把临时调整的语速 / 音调 / 系统音色同步写回当前激活的提供商卡片
    const curProv = providers.value.find(item => item.id === nextProviderId);
    if (curProv && (patch.rate !== undefined || patch.pitch !== undefined || (curProv.type === 'system' && patch.voiceId !== undefined))) {
      const updatedProv = normalizeProvider({
        ...curProv,
        ...(patch.rate !== undefined ? { rate: settings.value.rate } : {}),
        ...(patch.pitch !== undefined ? { pitch: settings.value.pitch } : {}),
        ...(curProv.type === 'system' && patch.voiceId !== undefined ? { voiceId: settings.value.voiceId } : {})
      });
      const nextList = writeTtsProviders(upsertProviderInList(providers.value, updatedProv));
      providers.value = nextList;
      persistNativeCredentials();
    }

    if (prevVolume !== settings.value.volume) {
      engine?.setVolume?.(currentEffectiveVolume());
    }

    if (prevEngine !== settings.value.engine) {
      await refreshVoices();
    }

    if (prevRuby !== settings.value.preferRubyText && bookId.value && cachedChapters.length) {
      const prevText = currentText.value;
      currentSegments = extractSegmentsForChapter(chapterIndex.value);
      segmentsCount.value = currentSegments.length;
      const matched = prevText ? findSegmentByTextPrefix(currentSegments, prevText) : -1;
      segmentIndex.value = matched >= 0 ? matched : Math.min(segmentIndex.value, Math.max(0, currentSegments.length - 1));
      currentText.value = currentSegments[segmentIndex.value]?.text || '';
    }

    const onlyRateChanged = prevRate !== settings.value.rate
      && prevEngine === settings.value.engine
      && prevRuby === settings.value.preferRubyText
      && prevPitch === settings.value.pitch
      && prevVoice === settings.value.voiceId
      && prevPreset === settings.value.activePresetId
      && prevProviderId === nextProviderId;
    if (onlyRateChanged && (status.value === 'playing' || status.value === 'loading') && engine?.setPlaybackRate && (activeChunkFromAudiobook || activeProvider.value?.type === 'local-qwen3' || activeProvider.value?.type === 'google-translate')) {
      engine.setPlaybackRate(settings.value.rate);
      return;
    }

    const needRespeak = (status.value === 'playing' || status.value === 'loading') && (
      prevEngine !== settings.value.engine
      || prevRuby !== settings.value.preferRubyText
      || prevRate !== settings.value.rate
      || prevPitch !== settings.value.pitch
      || prevVoice !== settings.value.voiceId
      || prevPreset !== settings.value.activePresetId
      || prevProviderId !== nextProviderId
    );
    if (needRespeak && bookId.value) {
      if (activeChunkFromAudiobook && !onlyRateChanged) {
        // 正在播已制作有声书时，仅切换提供商不打断且不触发重合成（Q1=A）
        return;
      }
      const token = ++playbackToken;
      await speakCurrentSegment(token);
    }
  }

  function resetSettings() {
    let sys = providers.value.find(item => item.type === 'system');
    if (!sys) {
      sys = createDefaultProvider('system', { id: DEFAULT_SYSTEM_PROVIDER_ID });
    }
    const resetSys = normalizeProvider({
      ...sys,
      rate: DEFAULT_TTS_SETTINGS.rate,
      pitch: DEFAULT_TTS_SETTINGS.pitch,
      voiceId: DEFAULT_TTS_SETTINGS.voiceId
    });
    const nextList = writeTtsProviders(upsertProviderInList(providers.value, resetSys));
    providers.value = nextList;
    persistNativeCredentials();
    activeProviderId.value = resetSys.id;

    return updateSettings({
      engine: DEFAULT_TTS_SETTINGS.engine,
      voiceId: DEFAULT_TTS_SETTINGS.voiceId,
      rate: DEFAULT_TTS_SETTINGS.rate,
      pitch: DEFAULT_TTS_SETTINGS.pitch,
      volume: DEFAULT_TTS_SETTINGS.volume,
      preferRubyText: DEFAULT_TTS_SETTINGS.preferRubyText,
      activePresetId: settings.value.activePresetId,
      activeProviderId: resetSys.id
    });
  }

  function savePreset(preset: TtsHttpPreset) {
    dirtyCredentialIds.add(preset.id);
    const nextPresets = writeTtsHttpPresets(upsertPresetInList(presets.value, preset));
    presets.value = nextPresets;
    const existing = providers.value.find(item => item.id === preset.id);
    const synced = legacyPresetToProvider(preset, existing?.rate ?? 1.0);
    providers.value = writeTtsProviders(upsertProviderInList(providers.value, existing ? { ...existing, ...synced, type: existing.type } : synced));
    persistNativeCredentials();
    if (!settings.value.activePresetId) {
      settings.value = writeTtsSettings({ ...settings.value, activePresetId: preset.id });
    }
  }

  function deletePreset(id: string) {
    dirtyCredentialIds.add(id);
    const next = writeTtsHttpPresets(removePresetFromList(presets.value, id));
    presets.value = next;
    if (providers.value.length > 1) {
      const nextProvs = writeTtsProviders(removeProviderFromList(providers.value, id));
      providers.value = nextProvs;
      if (activeProviderId.value === id) {
        const fallback = nextProvs.find(item => item.type === 'system') ?? nextProvs[0];
        if (fallback) activeProviderId.value = fallback.id;
      }
    }
    persistNativeCredentials();
    if (settings.value.activePresetId === id) {
      settings.value = writeTtsSettings({ ...settings.value, activePresetId: next[0]?.id ?? null });
    }
  }

  async function stopPreview() {
    const wasPreviewing = Boolean(previewUtteranceId) || previewStatus.value !== 'idle';
    resetPreviewState();
    if (!wasPreviewing) return;
    // 若正文听书当前并未运行，停止底层引擎以立即中断试听音频或合成请求；保留已暂停的正文断点
    if (status.value !== 'playing' && status.value !== 'loading') {
      await engine?.stop().catch(() => {});
      refreshAudioCacheStats();
    }
  }

  async function previewProvider(target: TtsProvider, sampleText?: string, options?: { targetId?: string }) {
    if (status.value === 'playing' || status.value === 'loading') {
      await pause();
    }
    if (previewUtteranceId || previewStatus.value !== 'idle') {
      await stopPreview();
    }
    const textToSpeak = (sampleText ?? '').trim() || getDefaultPreviewText(target);
    const desiredKind: TtsSettings['engine'] = target.type === 'system' ? 'system' : 'http';
    const uttId = `preview_${Date.now()}_${++utteranceSeq}`;
    previewUtteranceId = uttId;
    previewTargetId.value = options?.targetId ?? target.id;
    previewStatus.value = 'loading';
    try {
      if (desiredKind === 'http') {
        await credentialsReady;
        if (previewUtteranceId !== uttId || disposed) return;
      }
      const prevKind = engineKind;
      let targetEngine: TtsEngineAdapter;
      if (engine && prevKind === desiredKind) {
        targetEngine = engine;
      } else {
        // 复用主 store 回调与共享 androidMediaBridge，避免试听覆写全局 EventChannel
        targetEngine = createTtsEngine(desiredKind, {
          onEvent: handleEngineEvent,
          androidMediaBridge
        });
        await targetEngine.init();
        if (previewUtteranceId !== uttId || disposed) {
          await targetEngine.dispose().catch(() => {});
          return;
        }
        if (engine) {
          const old = engine;
          engine = targetEngine;
          engineKind = desiredKind;
          await old.dispose().catch(() => {});
        } else {
          engine = targetEngine;
          engineKind = desiredKind;
        }
      }
      if (previewUtteranceId !== uttId || disposed) return;
      const tempSettings: TtsSettings = {
        ...settings.value,
        engine: desiredKind,
        rate: target.rate,
        pitch: target.pitch,
        voiceId: target.type === 'system' ? target.voiceId : settings.value.voiceId
      };
      await targetEngine.speak({
        utteranceId: uttId,
        text: textToSpeak,
        settings: tempSettings,
        preset: target.type === 'system' ? null : providerToLegacyPreset(target),
        provider: target.type === 'system' ? null : target,
        effectiveVolume: settings.value.volume
      });
      refreshAudioCacheStats();
    } catch (err) {
      if (previewUtteranceId === uttId) resetPreviewState();
      if (err instanceof DOMException && err.name === 'AbortError') return;
      throw err;
    }
  }

  async function refreshLocalTtsStatus() {
    localTtsLoading.value = true;
    try {
      localTtsStatus.value = await getLocalTtsStatus();
    } catch (err) {
      localTtsError.value = formatTtsError(err);
    } finally {
      localTtsLoading.value = false;
    }
  }

  function setLocalTtsMirrorUrl(raw: string): string {
    const saved = writeLocalTtsMirrorUrl(raw);
    localTtsMirrorUrl.value = saved;
    localTtsError.value = '';
    return saved;
  }

  function setLocalTtsHfMirrorUrl(raw: string): string {
    const saved = writeLocalTtsHfMirrorUrl(raw);
    localTtsHfMirrorUrl.value = saved;
    localTtsError.value = '';
    return saved;
  }

  async function installLocalModel(modelId: LocalTtsModelId) {
    if (localTtsInstallingId.value) return;
    localTtsInstallingId.value = modelId;
    localTtsError.value = '';
    localTtsProgress.value = {
      modelId,
      stage: 'downloading',
      downloadedBytes: 0,
      totalBytes: null,
      fraction: null
    };
    try {
      localTtsStatus.value = await installLocalTtsModel(modelId, {
        mirrorUrl: localTtsMirrorUrl.value,
        hfMirrorUrl: localTtsHfMirrorUrl.value,
        onProgress: payload => {
          localTtsProgress.value = payload;
        }
      });
    } catch (err) {
      const msg = formatTtsError(err);
      if (msg !== 'CANCELLED') {
        localTtsError.value = msg;
      }
      await refreshLocalTtsStatus();
    } finally {
      localTtsInstallingId.value = '';
      localTtsProgress.value = null;
    }
  }

  async function cancelLocalModelInstall(modelId?: string) {
    await cancelLocalTtsInstall(modelId || localTtsInstallingId.value);
  }

  async function uninstallLocalModel(modelId: LocalTtsModelId) {
    localTtsError.value = '';
    try {
      const meta = getLocalTtsModelMeta(modelId);
      if (
        (activeProvider.value?.type === 'local-kokoro' || activeProvider.value?.type === 'local-qwen3')
        && activeProvider.value.type === meta.providerType
        && activeProvider.value.model === modelId
      ) {
        await stop();
      }
      localTtsStatus.value = await uninstallLocalTtsModel(modelId);
    } catch (err) {
      localTtsError.value = formatTtsError(err);
    }
  }

  async function importLocalArchive(targetId: LocalTtsImportTargetId = 'auto') {
    if (localTtsInstallingId.value) return;
    localTtsInstallingId.value = targetId;
    localTtsError.value = '';
    try {
      localTtsStatus.value = await importLocalTtsArchive(targetId, payload => {
        localTtsProgress.value = payload;
      });
    } catch (err) {
      localTtsError.value = formatTtsError(err);
    } finally {
      localTtsInstallingId.value = '';
      localTtsProgress.value = null;
    }
  }

  async function activateLocalModel(modelId: LocalTtsModelId) {
    const meta = getLocalTtsModelMeta(modelId);
    const existing = providers.value.find(
      item => item.type === meta.providerType && item.model === modelId
    );
    if (existing) {
      await selectProvider(existing.id);
      return;
    }
    const created = createDefaultProvider(meta.providerType, {
      name: meta.label,
      model: modelId,
      voice: meta.defaultVoice
    });
    await saveProvider(created, { activate: true });
  }

  const activateLocalKokoroModel = activateLocalModel;

  async function previewVoice(sampleText?: string) {
    return previewProvider(activeProvider.value, sampleText);
  }

  function getBookBreakpoint(targetBookId: string): TtsBreakpoint | null {
    return getTtsBreakpoint(targetBookId);
  }

  const stopLifecycleListener = onBookLifecycle(event => {
    if (event.type === 'shelf-cleared') {
      bookCachedEntriesMap.clear();
      clearTtsBreakpoints();
      cancelAudiobookBuild();
      void clearTtsDiskCache('all').then(next => {
        if (!disposed) {
          diskCacheStats.value = next;
          audioCacheBytes.value = next.totalBytes;
        }
      }).catch(() => {});
      void stop({ saveBreakpoint: false });
      return;
    }
    if ((event.type === 'book-deleted' || event.type === 'source-changed') && event.bookId) {
      bookCachedEntriesMap.delete(event.bookId);
      if (event.type === 'book-deleted') deleteTtsBreakpoint(event.bookId);
      if (audiobookJob.value?.bookId === event.bookId) cancelAudiobookBuild();
      void clearTtsDiskCache('book', event.bookId).then(next => {
        if (!disposed) {
          diskCacheStats.value = next;
          audioCacheBytes.value = next.totalBytes;
        }
      }).catch(() => {});
      if (event.bookId === bookId.value) {
        void stop({ saveBreakpoint: event.type !== 'book-deleted' });
      }
    }
  });

  /* --------------------------------------------------------------------------
     有声书制作（批量章节合成 · 断点续传 · 受保护落盘 · 章节导出）
     ------------------------------------------------------------------------ */

  async function refreshAudiobookPlanCompletion(expectedBookId?: string, loadToken?: number) {
    const plans = audiobookChapters.value;
    if (!plans.length) return;
    const targetId = audiobookTargetBook.value?.id || '';
    if (expectedBookId && targetId !== expectedBookId) return;
    const allKeys: string[] = [];
    for (const p of plans) {
      for (const item of p.items) allKeys.push(item.cacheKey);
    }
    const [found, entries] = await Promise.all([
      checkCachedTtsKeys(allKeys),
      targetId ? ensureBookCachedEntries(targetId, true) : Promise.resolve([] as TtsCacheBookEntryInfo[])
    ]);
    if (disposed) return;
    if (loadToken !== undefined && loadToken !== audiobookLoadToken) return;
    if (audiobookTargetBook.value?.id !== targetId) return;
    if (audiobookChapters.value !== plans) return;
    const currentProvId = activeProvider.value?.type !== 'system' ? activeProvider.value?.id : null;
    audiobookChapters.value = applyBookEntriesToAudiobookPlans(plans, found, entries, currentProvId);
  }

  async function loadAudiobookPlansForBook(meta: BookMetadata) {
    const loadToken = ++audiobookLoadToken;
    audiobookLoading.value = true;
    audiobookError.value = '';
    try {
      const reader = useReaderStore();
      let chapters: ChapterItem[] = [];
      let tempBook: Book | null = null;
      try {
        if (reader.currentBook?.id === meta.id && Array.isArray(reader.currentBook.chapters) && reader.currentBook.chapters.length > 0) {
          chapters = reader.currentBook.chapters;
        } else {
          tempBook = await readStoredBook(meta);
          if (tempBook?.chapters) {
            chapters = tempBook.chapters;
          }
        }
        if (loadToken !== audiobookLoadToken || audiobookTargetBook.value?.id !== meta.id || disposed) return;
        const chunkOptions = getChunkOptions();
        const useContext = isChunkingEnabled();
        const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
        const plans: AudiobookChapterPlan[] = [];
        for (let i = 0; i < chapters.length; i++) {
          const ch = chapters[i];
          const html = String(ch?.shadowHtml ?? ch?.htmlContent ?? ch?.html ?? '');
          const segs = html
            ? extractChapterSegments(html, i, {
              preferRubyText: settings.value.preferRubyText,
              maxSegmentLength: resolveMaxSegmentLength(prov)
            })
            : [];
          if (segs.length === 0) continue;
          plans.push(buildChapterAudiobookPlan({
            bookId: meta.id,
            chapterIndex: i,
            chapterTitle: String(ch?.title || `第 ${i + 1} 章`),
            segments: segs,
            provider: prov,
            fallbackPresetId: activePreset.value?.id,
            preferRubyText: settings.value.preferRubyText,
            rate: settings.value.rate,
            chunkOptions,
            useContext
          }));
        }
        audiobookChapters.value = plans;
        await refreshAudiobookPlanCompletion(meta.id, loadToken);
      } finally {
        if (tempBook) {
          await releaseReadingResources(tempBook).catch(() => {});
        }
      }
    } catch (err) {
      if (loadToken === audiobookLoadToken && audiobookTargetBook.value?.id === meta.id) {
        audiobookError.value = formatTtsError(err);
      }
    } finally {
      if (loadToken === audiobookLoadToken) {
        audiobookLoading.value = false;
      }
    }
  }

  async function openAudiobookMaker(
    meta?: BookMetadata | null,
    initialChapterIdx?: number | null,
    options: { openSheet?: boolean } = {}
  ) {
    const target = meta ?? cachedBookMeta ?? (() => {
      const reader = useReaderStore();
      if (!reader.currentBook) return null;
      return {
        id: reader.currentBook.id,
        title: reader.currentBook.title,
        type: reader.currentBook.type,
        format: reader.currentBook.format,
        author: reader.currentBook.author
      } as BookMetadata;
    })();
    if (!target || target.type === 'manga') return;
    audiobookTargetBook.value = target;
    audiobookInitialChapter.value = typeof initialChapterIdx === 'number' && initialChapterIdx >= 0
      ? initialChapterIdx
      : (bookId.value === target.id ? chapterIndex.value : resolveReaderStartChapter());
    audiobookSheetOpen.value = options.openSheet !== false;
    await loadAudiobookPlansForBook(target);
  }

  function closeAudiobookMaker() {
    audiobookSheetOpen.value = false;
  }

  function pauseAudiobookBuild() {
    if (!audiobookJob.value || audiobookJob.value.status !== 'running') return;
    audiobookPaused = true;
    audiobookAbort?.abort();
    audiobookAbort = null;
    audiobookJob.value = { ...audiobookJob.value, status: 'paused' };
  }

  function cancelAudiobookBuild() {
    audiobookRunToken++;
    audiobookPaused = false;
    audiobookAbort?.abort();
    audiobookAbort = null;
    audiobookJob.value = null;
  }

  async function runAudiobookLoop(
    runToken: number,
    targetBook: BookMetadata,
    chapterIndices: number[]
  ) {
    await credentialsReady;
    if (runToken !== audiobookRunToken || disposed) return;

    const buildSettings = { ...settings.value };
    const prov = activeProvider.value?.type !== 'system' ? activeProvider.value : null;
    const preset = activePreset.value;
    if (!prov && !preset) {
      if (audiobookTargetBook.value?.id === targetBook.id) {
        audiobookError.value = '请先选择本地离线或云端语音提供商';
      }
      return;
    }
    const activeEngine = await ensureEngine();
    if (runToken !== audiobookRunToken || disposed) return;
    if (!activeEngine.synthesizeChunkForCache) {
      if (audiobookTargetBook.value?.id === targetBook.id) {
        audiobookError.value = '当前语音引擎不支持离线有声书合成';
      }
      return;
    }

    const plansMap = new Map(audiobookChapters.value.map(p => [p.chapterIndex, p]));
    const selectedPlans = chapterIndices
      .map(idx => plansMap.get(idx))
      .filter((p): p is AudiobookChapterPlan => Boolean(p && p.totalChunks > 0));
    if (!selectedPlans.length) {
      if (audiobookTargetBook.value?.id === targetBook.id) {
        audiobookError.value = '请先勾选至少一个包含正文的章节';
      }
      return;
    }

    const targetBookTitle = targetBook.title || targetBook.id;
    await setTtsBookPinned(targetBook.id, targetBookTitle, true).catch(() => null);
    if (runToken !== audiobookRunToken || disposed) return;
    if (audiobookTargetBook.value?.id === targetBook.id) {
      await refreshAudiobookPlanCompletion(targetBook.id);
      if (runToken !== audiobookRunToken || disposed) return;
    }
    const totalChunks = selectedPlans.reduce((sum, p) => sum + p.totalChunks, 0);
    const allSelectedKeys = selectedPlans.flatMap(p => p.items.map(it => it.cacheKey));
    const initialExactFound = await checkCachedTtsKeys(allSelectedKeys);
    if (runToken !== audiobookRunToken || disposed) return;
    let completedChunks = allSelectedKeys.reduce((sum, k) => sum + (initialExactFound.has(k) ? 1 : 0), 0);

    audiobookPaused = false;
    if (audiobookTargetBook.value?.id === targetBook.id) {
      audiobookError.value = '';
    }
    audiobookJob.value = {
      bookId: targetBook.id,
      bookTitle: targetBookTitle,
      status: 'running',
      selectedChapters: selectedPlans.map(p => p.chapterIndex),
      currentChapterIndex: selectedPlans[0].chapterIndex,
      currentChapterTitle: selectedPlans[0].title,
      totalChunks,
      completedChunks,
      errorMessage: ''
    };

    try {
      for (const plan of selectedPlans) {
        if (runToken !== audiobookRunToken || audiobookPaused || disposed) return;
        const existing = await checkCachedTtsKeys(plan.items.map(it => it.cacheKey));
        audiobookJob.value = audiobookJob.value
          ? { ...audiobookJob.value, currentChapterIndex: plan.chapterIndex, currentChapterTitle: plan.title }
          : null;

        for (const item of plan.items) {
          if (runToken !== audiobookRunToken || audiobookPaused || disposed) return;
          if (existing.has(item.cacheKey)) continue;

          // 实时听书合成期间主动礼让，避免抢占本地 Qwen3-TTS 单槽位
          while (status.value === 'loading' && runToken === audiobookRunToken && !audiobookPaused && !disposed) {
            await new Promise(resolve => setTimeout(resolve, 400));
          }
          if (runToken !== audiobookRunToken || audiobookPaused || disposed) return;

          const controller = new AbortController();
          audiobookAbort = controller;
          try {
            await activeEngine.synthesizeChunkForCache({
              cacheKey: item.cacheKey,
              text: item.chunk.text,
              bookId: targetBook.id,
              bookTitle: targetBookTitle,
              chapterIndex: plan.chapterIndex,
              chunkId: item.chunk.id,
              settings: buildSettings,
              preset,
              provider: prov,
              context: (item.previousText || item.nextText || item.chunk.speechMix)
                ? {
                  previousText: item.previousText,
                  nextText: item.nextText,
                  speechMix: item.chunk.speechMix,
                  roleSpans: item.chunk.roleSpans
                }
                : undefined,
              pinned: true,
              signal: controller.signal
            });
          } catch (err) {
            if (audiobookPaused || runToken !== audiobookRunToken || (err instanceof DOMException && err.name === 'AbortError')) {
              return;
            }
            throw err;
          } finally {
            if (audiobookAbort === controller) audiobookAbort = null;
          }

          existing.add(item.cacheKey);
          completedChunks++;
          if (audiobookTargetBook.value?.id === targetBook.id) {
            audiobookChapters.value = audiobookChapters.value.map(p => (
              p.chapterIndex === plan.chapterIndex
                ? { ...p, cachedChunks: existing.size, completed: existing.size >= p.totalChunks }
                : p
            ));
          }
          if (audiobookJob.value) {
            audiobookJob.value = { ...audiobookJob.value, completedChunks };
          }
        }
        await ensureBookCachedEntries(targetBook.id, true);
      }

      if (runToken === audiobookRunToken && !audiobookPaused) {
        if (audiobookJob.value) {
          audiobookJob.value = { ...audiobookJob.value, status: 'done', completedChunks: totalChunks };
        }
        await ensureBookCachedEntries(targetBook.id, true);
        if (audiobookTargetBook.value?.id === targetBook.id) {
          await refreshAudiobookPlanCompletion(targetBook.id);
        }
        refreshAudioCacheStats();
      }
    } catch (err) {
      if (runToken !== audiobookRunToken || audiobookPaused || disposed) return;
      const msg = formatTtsError(err);
      if (audiobookTargetBook.value?.id === targetBook.id) {
        audiobookError.value = msg;
      }
      if (audiobookJob.value) {
        audiobookJob.value = { ...audiobookJob.value, status: 'error', errorMessage: msg };
      }
    }
  }

  async function startAudiobookBuild(chapterIndices: number[]) {
    const target = audiobookTargetBook.value;
    if (!target) return;
    if (audiobookJob.value?.status === 'running') {
      cancelAudiobookBuild();
    }
    const token = ++audiobookRunToken;
    await runAudiobookLoop(token, target, chapterIndices);
  }

  async function resumeAudiobookBuild() {
    const job = audiobookJob.value;
    const target = audiobookTargetBook.value;
    if (!job || !target || job.bookId !== target.id) return;
    const token = ++audiobookRunToken;
    await runAudiobookLoop(token, target, job.selectedChapters);
  }

  async function playAudiobookChapter(meta: BookMetadata, targetChapterIndex: number) {
    const reader = useReaderStore();
    const ui = useUiStore();
    audiobookSheetOpen.value = false;
    ui.closeTts();
    if (reader.currentBook?.id !== meta.id) {
      await reader.openBook(meta.id);
    }
    if (reader.currentBook?.id === meta.id) {
      await ensureBookCachedEntries(meta.id, true);
      await reader.jumpToOutlineEntry(targetChapterIndex);
      await startFromReader({ chapterIndex: targetChapterIndex, forceStartHere: true });
    }
  }

  async function exportAudiobookChapter(targetChapterIndex: number) {
    const target = audiobookTargetBook.value;
    const plan = audiobookChapters.value.find(p => p.chapterIndex === targetChapterIndex);
    if (!target || !plan || (!plan.completed && !plan.playableFromCache)) return null;
    audiobookExportingChapter.value = targetChapterIndex;
    audiobookError.value = '';
    try {
      const exportItems = plan.resolvedExportItems?.length
        ? plan.resolvedExportItems
        : plan.items.map(it => ({ cacheKey: it.cacheKey, pauseBefore: it.pauseBefore }));
      return await exportTtsChapterAudio({
        bookTitle: target.title || target.id,
        chapterTitle: plan.title,
        chapterIndex: plan.chapterIndex,
        items: exportItems
      });
    } catch (err) {
      audiobookError.value = formatTtsError(err);
      return null;
    } finally {
      audiobookExportingChapter.value = null;
    }
  }

  async function exportAudiobookChaptersBatch(chapterIndices: number[]) {
    const target = audiobookTargetBook.value;
    if (!target) return null;
    const ready = audiobookChapters.value.filter(
      p => chapterIndices.includes(p.chapterIndex) && (p.completed || p.playableFromCache)
    );
    if (!ready.length) return null;
    audiobookError.value = '';
    try {
      const targetTitle = target.title || target.id;
      return await exportTtsChaptersBatch({
        bookTitle: targetTitle,
        chapters: ready.map(plan => ({
          bookTitle: targetTitle,
          chapterTitle: plan.title,
          chapterIndex: plan.chapterIndex,
          items: plan.resolvedExportItems?.length
            ? plan.resolvedExportItems
            : plan.items.map(it => ({ cacheKey: it.cacheKey, pauseBefore: it.pauseBefore }))
        }))
      });
    } catch (err) {
      audiobookError.value = formatTtsError(err);
      return null;
    }
  }

  onScopeDispose(() => {
    disposed = true;
    cancelAudiobookBuild();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', handleStorageChange);
    }
    stopLifecycleListener();
    clearChunkPauseTimer();
    clearSleepTimer();
    clearBreakpointTimer();
    stopProgressTicker(false);
    if (engine) {
      const target = engine;
      engine = null;
      void target.dispose().catch(() => {});
    }
    resetPreviewState();
    androidMediaBridge.clearChannel();
  });

  return {
    bookId,
    bookTitle,
    bookCover,
    chapterIndex,
    chapterTitle,
    segmentIndex,
    segmentsCount,
    currentText,
    status,
    previewStatus,
    previewTargetId,
    errorMessage,
    followPaused,
    sleepTimerMode,
    sleepTimerRemainingMs,
    settings,
    presets,
    providers,
    activeProviderId,
    activeProvider,
    voicePacks,
    activeVoicePackId,
    activeVoicePack,
    voicePacksLoading,
    voicePacksError,
    localTtsStatus,
    localTtsLoading,
    localTtsInstallingId,
    localTtsProgress,
    localTtsError,
    localTtsMirrorUrl,
    localTtsHfMirrorUrl,
    refreshLocalTtsStatus,
    setLocalTtsMirrorUrl,
    setLocalTtsHfMirrorUrl,
    installLocalModel,
    cancelLocalModelInstall,
    uninstallLocalModel,
    importLocalArchive,
    activateLocalModel,
    activateLocalKokoroModel,
    voices,
    voicesLoading,
    audioCacheBytes,
    audioCacheEntries,
    diskCacheEnabled,
    tempCacheLimitMb,
    diskCacheStats,
    audiobookSheetOpen,
    audiobookTargetBook,
    audiobookInitialChapter,
    audiobookChapters,
    audiobookLoading,
    audiobookError,
    audiobookExportingChapter,
    audiobookJob,
    bufferedAheadCount,
    sentenceCurrentSec,
    sentenceDurationSec,
    sentenceAudioProgress,
    isActive,
    isPlaying,
    activePreset,
    hasPrevSentence,
    hasNextSentence,
    hasPrevChapter,
    hasNextChapter,
    chapterProgressRatio,
    chapterBufferedRatio,
    startFromReader,
    startFromSegment,
    startFromTextPrefix,
    seekToSegment,
    togglePlayPause,
    pause,
    resume,
    stop,
    nextSentence,
    prevSentence,
    nextChapter,
    prevChapter,
    setFollowPaused,
    returnToSpeakingPosition,
    setSleepTimer,
    updateSettings,
    resetSettings,
    selectProvider,
    saveProvider,
    duplicateProvider,
    deleteProvider,
    discoverLocalVoicePacks,
    selectVoicePack,
    importVoicePackFile,
    deleteVoicePack,
    previewVoicePack,
    savePreset,
    deletePreset,
    refreshVoices,
    fetchRemoteVoices,
    refreshAudioCacheStats,
    setDiskCacheEnabled,
    setTempCacheLimitMb,
    clearAudioCache,
    openAudiobookMaker,
    closeAudiobookMaker,
    refreshAudiobookPlanCompletion,
    startAudiobookBuild,
    pauseAudiobookBuild,
    resumeAudiobookBuild,
    cancelAudiobookBuild,
    playAudiobookChapter,
    exportAudiobookChapter,
    exportAudiobookChaptersBatch,
    previewProvider,
    previewVoice,
    stopPreview,
    openListeningBookInReader,
    getBookBreakpoint
  };
});
