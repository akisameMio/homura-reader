/* ============================================================================
   HOMURA · 有声书制作规划与稳定缓存键（纯函数模块）
   ----------------------------------------------------------------------------
   负责：
   - 生成跨会话稳定的内容指纹缓存键（对客户端 playbackRate 变速的引擎剔除
     rate，使倍速切换与有声书导出始终命中同一份音频）；
   - 按章节生成待合成/待导出的 chunk 计划与完成度摘要；
   - 提供纯 JS WAV 拼接回退（供 Web 浏览器环境导出单章 WAV 与单测使用）。
   严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import {
  buildChunkSequenceFrom,
  buildPlaybackChunkForRange,
  extractContextWindow,
  getSegmentStartRatio,
  shouldPauseBetweenChunks,
  type TtsChunkOptions,
  type TtsPlaybackChunk
} from './ttsChunking.ts';
import type { TtsCacheBookEntryInfo } from './ttsAudioCache.ts';
import type { TtsProvider, TtsSegment } from './ttsTypes.ts';

const WAV_PARAGRAPH_PAUSE_MS = 160;

/** 双路 32-bit FNV-1a 内容指纹（同步、无依赖、低碰撞）。 */
export function hashTextFingerprint(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code ^ ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function isClientPlaybackRateProvider(providerType?: string | null): boolean {
  return providerType === 'local-qwen3' || providerType === 'google-translate';
}

export interface StableChunkKeyParams {
  bookId: string;
  chunk: Pick<TtsPlaybackChunk, 'id' | 'text'>;
  provider?: Pick<
    TtsProvider,
    'id' | 'type' | 'voice' | 'model' | 'refAudioPath' | 'promptText' | 'promptLang' | 'stylePrompt' | 'consistentProsody'
  > | null;
  fallbackPresetId?: string | null;
  voiceId?: string;
  isHttpEngine: boolean;
  preferRubyText: boolean;
  rate: number;
}

/** 生成内容寻址且跨重启稳定的块缓存键。 */
export function buildStableTtsChunkCacheKey(params: StableChunkKeyParams): string {
  const { bookId, chunk, provider, fallbackPresetId, voiceId, isHttpEngine, preferRubyText, rate } = params;
  const contentHash = hashTextFingerprint(chunk.text);
  const presetKey = isHttpEngine
    ? [
      provider?.id || fallbackPresetId || 'none',
      provider?.type || 'openai',
      provider?.voice || '',
      provider?.model || '',
      provider?.refAudioPath || '',
      provider?.promptText ? hashTextFingerprint(provider.promptText) : '',
      provider?.promptLang || '',
      provider?.stylePrompt ? hashTextFingerprint(provider.stylePrompt) : '',
      provider?.consistentProsody !== false ? 1 : 0
    ].join(':')
    : String(voiceId || '');
  const rateKey = isClientPlaybackRateProvider(provider?.type) ? 'rate:client' : String(rate);
  return `${bookId}|${chunk.id}|${contentHash}|${presetKey}|${rateKey}|${preferRubyText ? 1 : 0}`;
}

export interface AudiobookChunkPlanItem {
  chunk: TtsPlaybackChunk;
  cacheKey: string;
  pauseBefore: boolean;
  previousText?: string;
  nextText?: string;
}

export interface AudiobookChapterPlan {
  chapterIndex: number;
  title: string;
  totalChars: number;
  totalChunks: number;
  cachedChunks: number;
  completed: boolean;
  playableFromCache?: boolean;
  resolvedExportItems?: Array<{ cacheKey: string; keyHash?: string; pauseBefore: boolean }>;
  items: AudiobookChunkPlanItem[];
}

const CHUNK_ID_RE = /^c(\d+):(\d+)-(\d+)$/;

/** 解析 `c<chapter>:<start>-<end>` 块 ID。 */
export function parseChunkIdRange(
  chunkId: string
): { chapterIndex: number; startSegmentIndex: number; endSegmentIndex: number } | null {
  const m = CHUNK_ID_RE.exec(String(chunkId || '').trim());
  if (!m) return null;
  const chapterIndex = Number(m[1]);
  const startSegmentIndex = Number(m[2]);
  const endSegmentIndex = Number(m[3]);
  if (
    !Number.isInteger(chapterIndex)
    || !Number.isInteger(startSegmentIndex)
    || !Number.isInteger(endSegmentIndex)
    || startSegmentIndex < 0
    || endSegmentIndex < startSegmentIndex
  ) {
    return null;
  }
  return { chapterIndex, startSegmentIndex, endSegmentIndex };
}

/** 始终从章首第 0 句生成规范分块序列，保证有声书与实时听书边界一致。 */
export function buildCanonicalChapterChunks(
  segments: readonly TtsSegment[],
  chapterIndex: number,
  chunkOptions: TtsChunkOptions
): TtsPlaybackChunk[] {
  if (!segments.length) return [];
  return buildChunkSequenceFrom(segments, 0, chapterIndex, segments.length, chunkOptions);
}

export function findCanonicalChunkCoveringSegment(
  chunks: readonly TtsPlaybackChunk[],
  segmentIndex: number
): TtsPlaybackChunk | null {
  for (const chunk of chunks) {
    if (segmentIndex >= chunk.startSegmentIndex && segmentIndex <= chunk.endSegmentIndex) {
      return chunk;
    }
  }
  return null;
}

export interface ResolvedChapterPlaybackPlan {
  chunk: TtsPlaybackChunk;
  cacheKey: string;
  cacheKeyHash?: string;
  builtRate?: number;
  initialSeekRatio: number;
  hitAudiobook: boolean;
}

function isEntryTextCompatible(
  entry: TtsCacheBookEntryInfo,
  rebuiltChunk: TtsPlaybackChunk | null
): boolean {
  if (!rebuiltChunk) return false;
  if (!entry.textHash) return true;
  return entry.textHash === hashTextFingerprint(rebuiltChunk.text);
}

function resolveEntryBuiltRate(entry: TtsCacheBookEntryInfo): number {
  if (typeof entry.builtRate === 'number' && Number.isFinite(entry.builtRate) && entry.builtRate > 0) {
    return entry.builtRate;
  }
  if (isClientPlaybackRateProvider(entry.providerType)) {
    return 1.0;
  }
  // 历史条目未记录 builtRate 时按 1.0x 原速客户端变速回放
  return 1.0;
}

/**
 * 为指定章内句索引解析播放块与缓存命中：
 * - 优先精确匹配当前提供商与参数；
 * - 其次匹配同提供商/旧版已制作有声书块；
 * - 再其次匹配任意提供商的 pinned 有声书块（解耦倍速与提供商，Q1=A）；
 * - 若未命中且处于规范块中段，则首块截齐到规范块尾以便下一块立即重对齐（Q3=A）。
 */
export function resolveChapterPlaybackPlanForSegment(params: {
  bookId: string;
  chapterIndex: number;
  segmentIndex: number;
  segments: readonly TtsSegment[];
  currentChunkOptions: TtsChunkOptions;
  currentProvider?: Pick<
    TtsProvider,
    'id' | 'type' | 'voice' | 'model' | 'refAudioPath' | 'promptText' | 'promptLang' | 'stylePrompt' | 'consistentProsody'
  > | null;
  currentRate: number;
  fallbackPresetId?: string | null;
  voiceId?: string;
  preferRubyText: boolean;
  isHttpEngine: boolean;
  bookEntries: readonly TtsCacheBookEntryInfo[];
}): ResolvedChapterPlaybackPlan | null {
  const {
    bookId,
    chapterIndex,
    segmentIndex,
    segments,
    currentChunkOptions,
    currentProvider,
    currentRate,
    fallbackPresetId,
    voiceId,
    preferRubyText,
    isHttpEngine,
    bookEntries
  } = params;
  if (!segments.length || segmentIndex < 0 || segmentIndex >= segments.length) return null;

  const canonicalChunks = buildCanonicalChapterChunks(segments, chapterIndex, currentChunkOptions);
  const canonicalChunk = findCanonicalChunkCoveringSegment(canonicalChunks, segmentIndex);
  if (!canonicalChunk) return null;

  const exactKey = buildStableTtsChunkCacheKey({
    bookId,
    chunk: canonicalChunk,
    provider: currentProvider,
    fallbackPresetId,
    voiceId,
    isHttpEngine,
    preferRubyText,
    rate: currentRate
  });

  const chapterEntries = bookEntries.filter(e => e.chapterIndex === chapterIndex);
  if (chapterEntries.length > 0) {
    // (a) 精确匹配当前 cacheKey（仅 pinned 条目或 HTTP 引擎下才允许命中，避免 System TTS 被旧临时缓存劫持）
    const exactMatch = chapterEntries.find(e => e.cacheKey === exactKey && (e.pinned || isHttpEngine));
    if (exactMatch) {
      const initialSeekRatio = segmentIndex > canonicalChunk.startSegmentIndex
        ? (getSegmentStartRatio(canonicalChunk, segmentIndex) ?? 0)
        : 0;
      return {
        chunk: canonicalChunk,
        cacheKey: exactMatch.cacheKey || exactKey,
        cacheKeyHash: exactMatch.keyHash,
        builtRate: resolveEntryBuiltRate(exactMatch),
        initialSeekRatio,
        hitAudiobook: Boolean(exactMatch.pinned)
      };
    }

    // 预处理覆盖 segmentIndex 的 pinned 有声书条目（按 createdAt 降序）
    const currentProviderId = currentProvider?.id || '';
    const coveringPinned: Array<{ entry: TtsCacheBookEntryInfo; chunk: TtsPlaybackChunk }> = [];
    for (const entry of chapterEntries) {
      if (!entry.pinned) continue;
      const range = parseChunkIdRange(entry.chunkId);
      if (!range || range.chapterIndex !== chapterIndex) continue;
      if (segmentIndex < range.startSegmentIndex || segmentIndex > range.endSegmentIndex) continue;
      const rebuilt = buildPlaybackChunkForRange(segments, range.startSegmentIndex, range.endSegmentIndex, chapterIndex);
      if (!isEntryTextCompatible(entry, rebuilt)) continue;
      coveringPinned.push({ entry, chunk: rebuilt! });
    }
    coveringPinned.sort((a, b) => b.entry.createdAt - a.entry.createdAt);

    // (b) 同提供商或无 providerId 的旧版有声书条目
    const sameProviderHit = coveringPinned.find(
      item => !item.entry.providerId || (Boolean(currentProviderId) && item.entry.providerId === currentProviderId)
    );
    // (c) 任意提供商的 pinned 有声书条目
    const chosen = sameProviderHit ?? coveringPinned[0];
    if (chosen) {
      const initialSeekRatio = segmentIndex > chosen.chunk.startSegmentIndex
        ? (getSegmentStartRatio(chosen.chunk, segmentIndex) ?? 0)
        : 0;
      return {
        chunk: chosen.chunk,
        cacheKey: chosen.entry.cacheKey || exactKey,
        cacheKeyHash: chosen.entry.keyHash,
        builtRate: resolveEntryBuiltRate(chosen.entry),
        initialSeekRatio,
        hitAudiobook: true
      };
    }
  }

  // 未命中磁盘有声书：若点击落在规范块中段，首块截齐到规范块尾，确保下一块回归规范边界
  const liveChunk = segmentIndex > canonicalChunk.startSegmentIndex
    ? (buildPlaybackChunkForRange(segments, segmentIndex, canonicalChunk.endSegmentIndex, chapterIndex) ?? canonicalChunk)
    : canonicalChunk;
  const liveKey = buildStableTtsChunkCacheKey({
    bookId,
    chunk: liveChunk,
    provider: currentProvider,
    fallbackPresetId,
    voiceId,
    isHttpEngine,
    preferRubyText,
    rate: currentRate
  });
  return {
    chunk: liveChunk,
    cacheKey: liveKey,
    builtRate: isClientPlaybackRateProvider(currentProvider?.type) ? 1.0 : currentRate,
    initialSeekRatio: 0,
    hitAudiobook: false
  };
}

/** 试图用指定候选条目拼出覆盖整章 [0..lastSeg] 的有序块列表。 */
function findContiguousChapterCover(
  plan: AudiobookChapterPlan,
  entries: readonly TtsCacheBookEntryInfo[]
): Array<{ cacheKey: string; keyHash?: string; pauseBefore: boolean }> | null {
  if (!plan.items.length || !entries.length) return null;
  const lastSeg = plan.items[plan.items.length - 1].chunk.endSegmentIndex;
  const parsed = entries
    .map(entry => ({ entry, range: parseChunkIdRange(entry.chunkId) }))
    .filter((item): item is { entry: TtsCacheBookEntryInfo; range: NonNullable<ReturnType<typeof parseChunkIdRange>> } => (
      Boolean(item.range && item.range.chapterIndex === plan.chapterIndex && item.range.endSegmentIndex <= lastSeg)
    ))
    .sort((a, b) => (a.range.startSegmentIndex - b.range.startSegmentIndex) || (b.entry.createdAt - a.entry.createdAt));

  const cover: Array<{ cacheKey: string; keyHash?: string; pauseBefore: boolean }> = [];
  let cursor = 0;
  while (cursor <= lastSeg) {
    const candidate = parsed.find(
      item => item.range.startSegmentIndex === cursor && item.range.endSegmentIndex >= cursor
    );
    if (!candidate) return null;
    const prevPlanItem = plan.items.find(it => it.chunk.startSegmentIndex === cursor);
    cover.push({
      cacheKey: candidate.entry.cacheKey || '',
      keyHash: candidate.entry.keyHash,
      pauseBefore: cover.length === 0 ? false : Boolean(prevPlanItem?.pauseBefore)
    });
    cursor = candidate.range.endSegmentIndex + 1;
  }
  return cover.length > 0 ? cover : null;
}

/** 结合精确 cacheKey 与书籍磁盘条目清单更新各章完成度、可播放与导出清单。 */
export function applyBookEntriesToAudiobookPlans(
  plans: readonly AudiobookChapterPlan[],
  exactFoundKeys: ReadonlySet<string>,
  bookEntries: readonly TtsCacheBookEntryInfo[],
  currentProviderId?: string | null
): AudiobookChapterPlan[] {
  const byChapter = new Map<number, TtsCacheBookEntryInfo[]>();
  for (const entry of bookEntries) {
    let list = byChapter.get(entry.chapterIndex);
    if (!list) {
      list = [];
      byChapter.set(entry.chapterIndex, list);
    }
    list.push(entry);
  }

  return plans.map(plan => {
    let cached = 0;
    for (const item of plan.items) {
      if (exactFoundKeys.has(item.cacheKey)) cached++;
    }
    const exactCompleted = plan.totalChunks > 0 && cached >= plan.totalChunks;
    const chapterEntries = byChapter.get(plan.chapterIndex) || [];
    const pinnedEntries = chapterEntries.filter(e => e.pinned);
    const sameOrLegacyEntries = pinnedEntries.filter(
      e => !e.providerId || (Boolean(currentProviderId) && e.providerId === currentProviderId)
    );
    const sameOrLegacyCover = !exactCompleted ? findContiguousChapterCover(plan, sameOrLegacyEntries) : null;
    const anyPinnedCover = (!exactCompleted && !sameOrLegacyCover)
      ? findContiguousChapterCover(plan, pinnedEntries)
      : null;

    if (exactCompleted) {
      return {
        ...plan,
        cachedChunks: cached,
        completed: true,
        playableFromCache: true,
        resolvedExportItems: plan.items.map(it => ({ cacheKey: it.cacheKey, pauseBefore: it.pauseBefore }))
      };
    }

    if (sameOrLegacyCover) {
      return {
        ...plan,
        cachedChunks: plan.totalChunks,
        completed: true,
        playableFromCache: true,
        resolvedExportItems: sameOrLegacyCover
      };
    }

    if (anyPinnedCover) {
      return {
        ...plan,
        cachedChunks: cached,
        completed: false,
        playableFromCache: true,
        resolvedExportItems: anyPinnedCover
      };
    }

    return {
      ...plan,
      cachedChunks: cached,
      completed: false,
      playableFromCache: false,
      resolvedExportItems: undefined
    };
  });
}

export function buildChapterAudiobookPlan(params: {
  bookId: string;
  chapterIndex: number;
  chapterTitle: string;
  segments: readonly TtsSegment[];
  provider?: TtsProvider | null;
  fallbackPresetId?: string | null;
  preferRubyText: boolean;
  rate: number;
  chunkOptions: TtsChunkOptions;
  useContext: boolean;
}): AudiobookChapterPlan {
  const chunks = params.segments.length > 0
    ? buildChunkSequenceFrom(
      params.segments,
      0,
      params.chapterIndex,
      params.segments.length,
      params.chunkOptions
    )
    : [];

  let totalChars = 0;
  const items: AudiobookChunkPlanItem[] = chunks.map((chunk, idx) => {
    totalChars += chunk.text.length;
    const prevChunk = idx > 0 ? chunks[idx - 1] : null;
    const ctx = params.useContext
      ? extractContextWindow(params.segments, chunk.startSegmentIndex, chunk.endSegmentIndex)
      : undefined;
    const cacheKey = buildStableTtsChunkCacheKey({
      bookId: params.bookId,
      chunk,
      provider: params.provider,
      fallbackPresetId: params.fallbackPresetId,
      isHttpEngine: true,
      preferRubyText: params.preferRubyText,
      rate: params.rate
    });
    return {
      chunk,
      cacheKey,
      pauseBefore: shouldPauseBetweenChunks(prevChunk, chunk),
      ...(ctx?.previousText ? { previousText: ctx.previousText } : {}),
      ...(ctx?.nextText ? { nextText: ctx.nextText } : {})
    };
  });

  return {
    chapterIndex: params.chapterIndex,
    title: params.chapterTitle,
    totalChars,
    totalChunks: items.length,
    cachedChunks: 0,
    completed: false,
    items
  };
}

export function applyCachedKeysToAudiobookPlans(
  plans: readonly AudiobookChapterPlan[],
  cachedKeys: ReadonlySet<string>
): AudiobookChapterPlan[] {
  return plans.map(plan => {
    let cached = 0;
    for (const item of plan.items) {
      if (cachedKeys.has(item.cacheKey)) cached++;
    }
    return {
      ...plan,
      cachedChunks: cached,
      completed: plan.totalChunks > 0 && cached >= plan.totalChunks
    };
  });
}

export function summarizeAudiobookSelection(
  plans: readonly AudiobookChapterPlan[],
  selectedIndices: ReadonlySet<number>
): { pendingChunks: number; pendingChars: number; totalSelectedChunks: number } {
  let pendingChunks = 0;
  let pendingChars = 0;
  let totalSelectedChunks = 0;
  for (const plan of plans) {
    if (!selectedIndices.has(plan.chapterIndex)) continue;
    totalSelectedChunks += plan.totalChunks;
    if (plan.completed) continue;
    const remaining = Math.max(0, plan.totalChunks - plan.cachedChunks);
    pendingChunks += remaining;
    if (plan.totalChunks > 0) {
      pendingChars += Math.round((plan.totalChars * remaining) / plan.totalChunks);
    }
  }
  return { pendingChunks, pendingChars, totalSelectedChunks };
}

interface ParsedJsWav {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  pcm: Uint8Array;
}

function parseJsWav(bytes: Uint8Array): ParsedJsWav {
  if (bytes.byteLength < 44) throw new Error('WAV 音频块过短');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (off: number) => String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('音频块不是有效的 WAV 文件');
  let pos = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let pcm: Uint8Array | null = null;
  while (pos + 8 <= bytes.byteLength) {
    const id = tag(pos);
    const size = view.getUint32(pos + 4, true);
    pos += 8;
    const end = Math.min(bytes.byteLength, pos + size);
    if (id === 'fmt ' && end - pos >= 16) {
      fmt = {
        format: view.getUint16(pos, true),
        channels: view.getUint16(pos + 2, true),
        sampleRate: view.getUint32(pos + 4, true),
        bits: view.getUint16(pos + 14, true)
      };
    } else if (id === 'data') {
      pcm = bytes.subarray(pos, end);
      if (fmt) break;
    }
    pos = end + (size % 2);
  }
  if (!fmt || !pcm || fmt.format !== 1) throw new Error('仅支持无损 PCM WAV 拼接');
  return {
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bits,
    pcm
  };
}

/** 纯 JS 无损拼接 PCM WAV 音频块（供 Web 回退导出与单测使用）。 */
export function stitchWavBytesJs(
  chunks: readonly { bytes: Uint8Array; pauseBefore: boolean }[]
): Uint8Array {
  if (!chunks.length) throw new Error('没有可导出的音频块');
  const first = parseJsWav(chunks[0].bytes);
  const blockAlign = first.channels * (first.bitsPerSample / 8);
  const pauseBytes = Math.floor((first.sampleRate * WAV_PARAGRAPH_PAUSE_MS) / 1000) * blockAlign;
  const parts: Uint8Array[] = [first.pcm];
  let totalPcm = first.pcm.byteLength;

  for (let i = 1; i < chunks.length; i++) {
    const parsed = parseJsWav(chunks[i].bytes);
    if (
      parsed.channels !== first.channels
      || parsed.sampleRate !== first.sampleRate
      || parsed.bitsPerSample !== first.bitsPerSample
    ) {
      throw new Error('章节内包含不同采样率或声道的音频块，无法无损拼接');
    }
    if (chunks[i].pauseBefore && pauseBytes > 0) {
      parts.push(new Uint8Array(pauseBytes));
      totalPcm += pauseBytes;
    }
    parts.push(parsed.pcm);
    totalPcm += parsed.pcm.byteLength;
  }

  const out = new Uint8Array(44 + totalPcm);
  const view = new DataView(out.buffer);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + totalPcm, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, first.channels, true);
  view.setUint32(24, first.sampleRate, true);
  view.setUint32(28, first.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, first.bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, totalPcm, true);

  let cursor = 44;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}
