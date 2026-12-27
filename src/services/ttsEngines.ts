/* ============================================================================
   HOMURA · TTS 引擎适配器集合
   ----------------------------------------------------------------------------
   统一封装四类朗读后端：
   1. AndroidTtsEngine：plugin:android-tts 原生 TextToSpeech + 前台服务保活；
   2. DesktopNativeTtsEngine：Rust tts_native_*（macOS/Windows/Linux），不支持时
      自动回退到 WebSpeechTtsEngine；
   3. WebSpeechTtsEngine：浏览器 speechSynthesis（带防丢 onend 看门狗与竞态保护）；
   4. HttpTtsEngine：兼容 OpenAI / 自定义模板，Tauri 下走 Rust tts_http_synthesize，
      Web 下走 fetch；仅在内存保留第 N+1 句预缓冲（上限 3 条 / 16 MiB），不落盘。
   本模块不依赖 Vue / Pinia，全部重对象保存在普通变量/私有字段中。
   ========================================================================== */

import { base64ToBytes, canUseNativeBridge } from './nativeRuntime.ts';
import { isAndroid } from './platform.ts';
import {
  getCachedTtsAudio,
  getCachedTtsAudioByEntry,
  putCachedTtsAudio,
  readTtsDiskCacheEnabled
} from './ttsAudioCache.ts';
import { hashTextFingerprint, isClientPlaybackRateProvider } from './ttsAudiobookMaker.ts';
import {
  QWEN3_TTS_LANG_OPTIONS,
  encodePcm16ChunksToWavBlob,
  getLocalKokoroVoices,
  resolveKokoroSpeakerId,
  resolveQwen3TtsLang,
  synthesizeLocalTts,
  synthesizeLocalTtsStream
} from './ttsLocalModels.ts';
import {
  decodeProviderAudioResponse,
  parseProviderVoiceListResponse,
  renderProviderHttpRequest,
  renderProviderVoiceListRequest,
  resolveQwen3SamplingParams
} from './ttsProviders.ts';
import { clampNumber, renderHttpTtsRequest, TTS_PITCH_MAX, TTS_PITCH_MIN, TTS_RATE_MAX, TTS_RATE_MIN, TTS_VOLUME_MAX, TTS_VOLUME_MIN } from './ttsSettings.ts';
import {
  parseServerVoicePacksResponse,
  resolveVoicePackDiscoveryUrl
} from './ttsVoicePacks.ts';
import type {
  TtsAndroidMediaBridge,
  TtsAudioFocus,
  TtsEngineAdapter,
  TtsEngineEvent,
  TtsEngineKind,
  TtsHttpPreset,
  TtsMediaAction,
  TtsMetadataPayload,
  TtsPlaybackStatePayload,
  TtsPrefetchItem,
  TtsProvider,
  TtsProviderRequestContext,
  TtsRenderedHttpRequest,
  TtsSettings,
  TtsSpeakOptions,
  TtsVoiceInfo,
  TtsVoicePack
} from './ttsTypes.ts';

export const TTS_AUDIO_CACHE_MAX_ENTRIES = 24;
export const TTS_AUDIO_CACHE_MAX_BYTES = 64 * 1024 * 1024;

const WEB_SPEECH_VOICES_TIMEOUT_MS = 1_500;
const DEFAULT_ANDROID_PLUGIN = 'android-tts';

interface TauriChannelLike {
  new (onmessage: (message: unknown) => void): unknown;
}

interface TauriCoreLike {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  Channel?: TauriChannelLike;
}

interface AudioCacheItem {
  url: string;
  size: number;
  contentType: string;
}

export interface AudioBlobCacheOptions<T extends { size: number; url: string }> {
  maxEntries?: number;
  maxBytes?: number;
  onEvict?: (entry: T, key: string) => void;
}

export interface AudioBlobCache<T extends { size: number; url: string }> {
  get(key: string): T | undefined;
  set(key: string, entry: T): void;
  delete(key: string): boolean;
  clear(): void;
  has(key: string): boolean;
  hasUrl(url: string): boolean;
  readonly size: number;
  readonly totalBytes: number;
}

/** 内存 LRU + 字节上限音频缓存（用于 HTTP TTS N+1 预缓冲，绝不落盘） */
export function createAudioBlobCache<T extends { size: number; url: string }>(
  options: AudioBlobCacheOptions<T> = {}
): AudioBlobCache<T> {
  const maxEntries = Math.max(0, Math.floor(options.maxEntries ?? TTS_AUDIO_CACHE_MAX_ENTRIES));
  const maxBytes = Math.max(0, Math.floor(options.maxBytes ?? TTS_AUDIO_CACHE_MAX_BYTES));
  const onEvict = options.onEvict;
  const map = new Map<string, T>();
  let bytes = 0;

  const evictKey = (key: string) => {
    const existing = map.get(key);
    if (!existing) return false;
    map.delete(key);
    bytes = Math.max(0, bytes - Math.max(0, existing.size || 0));
    onEvict?.(existing, key);
    return true;
  };

  return {
    get(key: string): T | undefined {
      const existing = map.get(key);
      if (!existing) return undefined;
      map.delete(key);
      map.set(key, existing);
      return existing;
    },
    set(key: string, entry: T): void {
      const entrySize = Math.max(0, Number(entry.size) || 0);
      if (maxEntries <= 0 || entrySize > maxBytes) {
        evictKey(key);
        onEvict?.(entry, key);
        return;
      }
      if (map.has(key)) evictKey(key);
      map.set(key, entry);
      bytes += entrySize;
      while (map.size > maxEntries || bytes > maxBytes) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        evictKey(oldestKey);
      }
    },
    delete: evictKey,
    clear(): void {
      const entries = Array.from(map.entries());
      map.clear();
      bytes = 0;
      for (const [key, entry] of entries) {
        onEvict?.(entry, key);
      }
    },
    has(key: string): boolean {
      return map.has(key);
    },
    hasUrl(url: string): boolean {
      if (!url) return false;
      for (const entry of map.values()) {
        if (entry.url === url) return true;
      }
      return false;
    },
    get size(): number {
      return map.size;
    },
    get totalBytes(): number {
      return bytes;
    }
  };
}

/** 计算 HTMLAudioElement 最终 playbackRate（请求中已传 speed 时默认不再二次变速）。 */
export function resolveAudioPlaybackRate(targetRate: number, speedAppliedInRequest: boolean): number {
  if (speedAppliedInRequest) return 1.0;
  return clampNumber(targetRate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0);
}

function extractRawTtsErrorText(error: unknown): string {
  if (typeof error === 'string' && error.trim()) return error.trim();
  if (error && typeof error === 'object') {
    const record = error as { message?: unknown; error?: unknown };
    if (typeof record.message === 'string' && record.message.trim()) return record.message.trim();
    if (typeof record.error === 'string' && record.error.trim()) return record.error.trim();
  }
  return '';
}

function truncateTtsError(text: string, maxLen = 84): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

function extractJsonErrorMessage(raw: string): string {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return '';
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
    const nested = parsed.error && typeof parsed.error === 'object'
      ? (parsed.error as Record<string, unknown>)
      : null;
    const candidate = nested?.message ?? parsed.message ?? parsed.detail ?? parsed.error;
    if (typeof candidate === 'string' && candidate.trim()) {
      return candidate.trim();
    }
  } catch {
    // 非标准 JSON 片段直接忽略，回退到截断后的原文本
  }
  return '';
}

/** 统一提取可读错误文本（将 HTTP 状态码与 JSON 报错简化为短文案） */
export function formatTtsError(error: unknown): string {
  const raw = extractRawTtsErrorText(error);
  if (!raw) return '朗读服务调用失败';

  const statusMatch = raw.match(/(?:HTTP\s*|status\s*[:=]?\s*)(\d{3})\b/i);
  if (statusMatch) {
    const code = Number(statusMatch[1]);
    if (code === 401) return 'API Key 缺失或无效（HTTP 401）';
    if (code === 403) return '接口无访问权限（HTTP 403）';
    if (code === 404) return '接口地址不存在（HTTP 404）';
    if (code === 408) return '请求超时（HTTP 408）';
    if (code === 429) return '请求过于频繁（HTTP 429）';
    if (code >= 500 && code <= 599) return `服务端异常（HTTP ${code}）`;
  }

  const jsonMessage = extractJsonErrorMessage(raw);
  if (jsonMessage) return truncateTtsError(jsonMessage);

  return truncateTtsError(raw);
}

function getTauriCore(): TauriCoreLike | null {
  if (typeof window === 'undefined') return null;
  const core = window.__TAURI__?.core as TauriCoreLike | undefined;
  return core && typeof core.invoke === 'function' ? core : null;
}

function normalizeVoiceList(raw: unknown): TtsVoiceInfo[] {
  if (!Array.isArray(raw)) return [];
  const result: TtsVoiceInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id : typeof rec.voiceURI === 'string' ? rec.voiceURI : '';
    const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : id;
    if (!id) continue;
    result.push({
      id,
      name,
      lang: typeof rec.lang === 'string' ? rec.lang : '',
      local: rec.local !== false
    });
  }
  return result;
}

function normalizeAndroidEvent(raw: unknown): TtsEngineEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const type = String(rec.type || '');
  if (type === 'start' || type === 'done' || type === 'cancel') {
    const utteranceId = typeof rec.utteranceId === 'string' ? rec.utteranceId : '';
    if (!utteranceId) return null;
    return { type, utteranceId };
  }
  if (type === 'error') {
    const utteranceId = typeof rec.utteranceId === 'string' ? rec.utteranceId : '';
    return {
      type: 'error',
      utteranceId,
      message: typeof rec.message === 'string' && rec.message ? rec.message : '原生朗读出错'
    };
  }
  if (type === 'media-action') {
    const action = String(rec.action || '') as TtsMediaAction;
    if (['play', 'pause', 'toggle', 'next', 'prev', 'stop'].includes(action)) {
      return { type: 'media-action', action };
    }
    return null;
  }
  if (type === 'audio-noisy') {
    return { type: 'audio-noisy' };
  }
  if (type === 'audio-focus') {
    const focus = String(rec.focus || '') as TtsAudioFocus;
    if (['loss', 'loss-transient', 'loss-duck', 'gain'].includes(focus)) {
      return { type: 'audio-focus', focus };
    }
    return null;
  }
  return null;
}

/** 共享的 Android 媒体会话 / 前台保活桥接，供系统 TTS 与 HTTP TTS 共用。 */
export function createAndroidMediaBridge(): TtsAndroidMediaBridge {
  let channel: unknown = null;
  let listener: ((event: TtsEngineEvent) => void) | null = null;
  let registered = false;

  async function ensureChannel(onEvent: (event: TtsEngineEvent) => void): Promise<boolean> {
    listener = onEvent;
    if (!isAndroid || !canUseNativeBridge()) return false;
    if (registered && channel) return true;
    const core = getTauriCore();
    if (!core || typeof core.Channel !== 'function') return false;
    const nextChannel = new core.Channel(raw => {
      const event = normalizeAndroidEvent(raw);
      if (event) listener?.(event);
    });
    channel = nextChannel;
    try {
      await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|setEventChannel`, { handler: nextChannel });
      registered = channel === nextChannel;
      return registered;
    } catch {
      if (channel === nextChannel) {
        channel = null;
        registered = false;
      }
      return false;
    }
  }

  async function updateMetadata(payload: TtsMetadataPayload): Promise<void> {
    if (!isAndroid || !canUseNativeBridge()) return;
    const core = getTauriCore();
    if (!core) return;
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|updateMetadata`, {
      title: payload.title ?? '',
      subtitle: payload.subtitle ?? '',
      bookId: payload.bookId ?? ''
    }).catch(() => {});
  }

  async function setPlaybackState(payload: TtsPlaybackStatePayload): Promise<void> {
    if (!isAndroid || !canUseNativeBridge()) return;
    const core = getTauriCore();
    if (!core) return;
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|setPlaybackState`, {
      state: payload.state,
      canPrev: payload.canPrev,
      canNext: payload.canNext
    }).catch(() => {});
  }

  function clearChannel(): void {
    listener = null;
    channel = null;
    registered = false;
  }

  return { ensureChannel, updateMetadata, setPlaybackState, clearChannel };
}

export interface TtsEngineCreateOptions {
  onEvent: (event: TtsEngineEvent) => void;
  androidMediaBridge?: TtsAndroidMediaBridge;
}

class AndroidTtsEngine implements TtsEngineAdapter {
  readonly kind: TtsEngineKind = 'system';
  private onEvent: (event: TtsEngineEvent) => void;
  private bridge: TtsAndroidMediaBridge;
  private activeUtteranceId = '';
  private initialized = false;

  constructor(options: TtsEngineCreateOptions) {
    this.onEvent = options.onEvent;
    this.bridge = options.androidMediaBridge ?? createAndroidMediaBridge();
  }

  async init() {
    const core = getTauriCore();
    if (!core) return { ready: false, backend: 'android-tts' };
    await this.bridge.ensureChannel(event => {
      if (event.type === 'start' || event.type === 'done' || event.type === 'cancel') {
        if (!this.activeUtteranceId || event.utteranceId !== this.activeUtteranceId) return;
      }
      if (event.type === 'error' && event.utteranceId && this.activeUtteranceId && event.utteranceId !== this.activeUtteranceId) {
        return;
      }
      this.onEvent(event);
    });
    try {
      const res = await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|init`) as { ready?: boolean; engine?: string } | null;
      this.initialized = Boolean(res?.ready);
      return {
        ready: this.initialized,
        backend: res?.engine || 'android-tts',
        supportsPitch: true,
        supportsPause: false
      };
    } catch (err) {
      this.initialized = false;
      throw err;
    }
  }

  async listVoices(): Promise<TtsVoiceInfo[]> {
    const core = getTauriCore();
    if (!core) return [];
    if (!this.initialized) await this.init().catch(() => {});
    const res = await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|listVoices`) as { voices?: unknown } | null;
    return normalizeVoiceList(res?.voices);
  }

  async speak(options: TtsSpeakOptions): Promise<void> {
    const core = getTauriCore();
    if (!core) throw new Error('Android 原生 TTS 桥接不可用');
    if (!this.initialized) await this.init();
    this.activeUtteranceId = options.utteranceId;
    if (options.metadata) {
      void this.bridge.updateMetadata(options.metadata);
    }
    const rate = clampNumber(options.settings.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0);
    const pitch = clampNumber(options.settings.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0);
    const volume = clampNumber(options.effectiveVolume ?? options.settings.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|speak`, {
      utteranceId: options.utteranceId,
      text: options.text,
      ...(options.settings.voiceId ? { voiceId: options.settings.voiceId } : {}),
      rate,
      pitch,
      volume
    });
  }

  async pause(): Promise<void> {
    this.activeUtteranceId = '';
    const core = getTauriCore();
    if (!core) return;
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|pause`).catch(() => {});
  }

  async resume(): Promise<void> {
    const core = getTauriCore();
    if (!core) return;
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|resume`).catch(() => {});
  }

  async stop(): Promise<void> {
    this.activeUtteranceId = '';
    const core = getTauriCore();
    if (!core) return;
    await core.invoke(`plugin:${DEFAULT_ANDROID_PLUGIN}|stop`).catch(() => {});
  }

  async updateMetadata(payload: TtsMetadataPayload): Promise<void> {
    await this.bridge.updateMetadata(payload);
  }

  async setPlaybackState(payload: TtsPlaybackStatePayload): Promise<void> {
    await this.bridge.setPlaybackState(payload);
  }

  async dispose(): Promise<void> {
    await this.stop();
  }
}

class WebSpeechTtsEngine implements TtsEngineAdapter {
  readonly kind: TtsEngineKind = 'system';
  private onEvent: (event: TtsEngineEvent) => void;
  private activeUtteranceId = '';
  private watchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private currentUtterance: SpeechSynthesisUtterance | null = null;
  private paused = false;

  constructor(options: TtsEngineCreateOptions) {
    this.onEvent = options.onEvent;
  }

  private getSynth(): SpeechSynthesis | null {
    if (typeof window === 'undefined' || typeof window.speechSynthesis === 'undefined') return null;
    return window.speechSynthesis;
  }

  private clearWatchdog() {
    if (this.watchdogTimer !== null) {
      clearTimeout(this.watchdogTimer);
      this.watchdogTimer = null;
    }
  }

  async init() {
    const synth = this.getSynth();
    return {
      ready: Boolean(synth),
      backend: 'web-speech',
      supportsPitch: true,
      supportsPause: true
    };
  }

  async listVoices(): Promise<TtsVoiceInfo[]> {
    const synth = this.getSynth();
    if (!synth) return [];
    let voices = synth.getVoices();
    if (!voices.length && typeof synth.addEventListener === 'function') {
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          synth.removeEventListener('voiceschanged', onChanged);
          resolve();
        }, WEB_SPEECH_VOICES_TIMEOUT_MS);
        const onChanged = () => {
          clearTimeout(timer);
          synth.removeEventListener('voiceschanged', onChanged);
          resolve();
        };
        synth.addEventListener('voiceschanged', onChanged);
      });
      voices = synth.getVoices();
    }
    return voices
      .filter(v => Boolean(v?.voiceURI || v?.name))
      .map(v => ({
        id: v.voiceURI || v.name,
        name: v.name || v.voiceURI,
        lang: v.lang || '',
        local: v.localService !== false
      }));
  }

  async speak(options: TtsSpeakOptions): Promise<void> {
    const synth = this.getSynth();
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') {
      throw new Error('当前环境不支持系统语音朗读');
    }
    this.clearWatchdog();
    this.paused = false;
    this.activeUtteranceId = options.utteranceId;

    // 取消前一句时先使 activeUtteranceId 更新到新句，避免迟到的 cancel/end 污染状态
    try {
      if (synth.speaking || synth.pending || synth.paused) {
        synth.cancel();
      }
    } catch {
      // 忽略旧句 cancel 异常
    }

    const utterance = new SpeechSynthesisUtterance(options.text);
    const rate = clampNumber(options.settings.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0);
    const pitch = clampNumber(options.settings.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0);
    const volume = clampNumber(options.effectiveVolume ?? options.settings.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    utterance.rate = rate;
    utterance.pitch = pitch;
    utterance.volume = volume;

    if (options.settings.voiceId) {
      const target = synth.getVoices().find(v => v.voiceURI === options.settings.voiceId || v.name === options.settings.voiceId);
      if (target) utterance.voice = target;
    }

    const uttId = options.utteranceId;
    let settled = false;
    const armWatchdog = () => {
      this.clearWatchdog();
      // 防丢 onend 保护：按文本长度与倍速估算宽松上限，避免 Chromium/WebKit 卡死
      const estimatedMs = Math.max(8_000, Math.ceil((options.text.length / Math.max(0.5, rate)) * 450) + 6_000);
      this.watchdogTimer = setTimeout(() => {
        if (settled || this.paused || this.activeUtteranceId !== uttId) return;
        settled = true;
        this.currentUtterance = null;
        this.onEvent({ type: 'done', utteranceId: uttId });
      }, estimatedMs);
    };

    utterance.onstart = () => {
      if (this.activeUtteranceId !== uttId || settled) return;
      armWatchdog();
      this.onEvent({ type: 'start', utteranceId: uttId });
    };
    utterance.onend = () => {
      if (this.activeUtteranceId !== uttId || settled) return;
      settled = true;
      this.clearWatchdog();
      this.currentUtterance = null;
      this.onEvent({ type: 'done', utteranceId: uttId });
    };
    utterance.onerror = event => {
      if (this.activeUtteranceId !== uttId || settled) return;
      settled = true;
      this.clearWatchdog();
      this.currentUtterance = null;
      const errName = (event as SpeechSynthesisErrorEvent | undefined)?.error;
      if (errName === 'canceled' || errName === 'interrupted') {
        this.onEvent({ type: 'cancel', utteranceId: uttId });
        return;
      }
      this.onEvent({ type: 'error', utteranceId: uttId, message: errName || '系统语音朗读失败' });
    };

    this.currentUtterance = utterance;
    armWatchdog();
    synth.speak(utterance);
  }

  async pause(): Promise<void> {
    this.paused = true;
    this.clearWatchdog();
    const synth = this.getSynth();
    if (synth?.speaking && !synth.paused) {
      try {
        synth.pause();
      } catch {
        // 忽略部分平台不支持 pause 的异常
      }
    }
  }

  async resume(): Promise<void> {
    this.paused = false;
    const synth = this.getSynth();
    if (synth?.paused) {
      try {
        synth.resume();
      } catch {
        // 忽略恢复异常
      }
    }
  }

  async stop(): Promise<void> {
    this.paused = false;
    this.activeUtteranceId = '';
    this.currentUtterance = null;
    this.clearWatchdog();
    const synth = this.getSynth();
    if (synth) {
      try {
        synth.cancel();
      } catch {
        // 忽略取消异常
      }
    }
  }

  setVolume(volume: number): void {
    if (this.currentUtterance) {
      this.currentUtterance.volume = clampNumber(volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    }
  }

  async dispose(): Promise<void> {
    await this.stop();
  }
}

class DesktopNativeTtsEngine implements TtsEngineAdapter {
  readonly kind: TtsEngineKind = 'system';
  private onEvent: (event: TtsEngineEvent) => void;
  private fallback: WebSpeechTtsEngine | null = null;
  private useFallback = false;
  private initialized = false;
  private activeUtteranceId = '';
  private supportsPause = true;

  constructor(options: TtsEngineCreateOptions) {
    this.onEvent = options.onEvent;
  }

  private ensureFallback(): WebSpeechTtsEngine {
    if (!this.fallback) {
      this.fallback = new WebSpeechTtsEngine({ onEvent: this.onEvent });
    }
    return this.fallback;
  }

  async init() {
    if (this.useFallback) return this.ensureFallback().init();
    const core = getTauriCore();
    if (!core || typeof core.Channel !== 'function') {
      this.useFallback = true;
      return this.ensureFallback().init();
    }
    try {
      const caps = await core.invoke('tts_native_capabilities') as {
        supported?: boolean;
        backend?: string;
        supportsPitch?: boolean;
        supportsPause?: boolean;
      } | null;
      if (!caps?.supported) {
        this.useFallback = true;
        return this.ensureFallback().init();
      }
      this.initialized = true;
      this.supportsPause = caps.supportsPause !== false;
      return {
        ready: true,
        backend: caps.backend || 'desktop-native',
        supportsPitch: caps.supportsPitch !== false,
        supportsPause: this.supportsPause
      };
    } catch {
      this.useFallback = true;
      return this.ensureFallback().init();
    }
  }

  async listVoices(): Promise<TtsVoiceInfo[]> {
    if (!this.initialized && !this.useFallback) {
      await this.init().catch(() => {});
    }
    if (this.useFallback) return this.ensureFallback().listVoices();
    const core = getTauriCore();
    if (!core) return [];
    try {
      const list = await core.invoke('tts_native_list_voices');
      return normalizeVoiceList(list);
    } catch {
      return [];
    }
  }

  async speak(options: TtsSpeakOptions): Promise<void> {
    if (!this.initialized && !this.useFallback) {
      await this.init();
    }
    if (this.useFallback) return this.ensureFallback().speak(options);
    const core = getTauriCore();
    if (!core || typeof core.Channel !== 'function') {
      this.useFallback = true;
      return this.ensureFallback().speak(options);
    }

    this.activeUtteranceId = options.utteranceId;
    const uttId = options.utteranceId;
    const channel = new core.Channel(raw => {
      if (!raw || typeof raw !== 'object') return;
      const rec = raw as { event?: string; utteranceId?: string; message?: string };
      if (rec.utteranceId && rec.utteranceId !== this.activeUtteranceId) return;
      if (rec.event === 'start') {
        this.onEvent({ type: 'start', utteranceId: uttId });
      } else if (rec.event === 'end') {
        this.onEvent({ type: 'done', utteranceId: uttId });
      } else if (rec.event === 'cancel') {
        this.onEvent({ type: 'cancel', utteranceId: uttId });
      } else if (rec.event === 'error') {
        this.onEvent({ type: 'error', utteranceId: uttId, message: rec.message || '桌面原生朗读失败' });
      }
    });

    await core.invoke('tts_native_speak', {
      args: {
        utteranceId: uttId,
        text: options.text,
        voiceId: options.settings.voiceId || null,
        rate: clampNumber(options.settings.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0),
        pitch: clampNumber(options.settings.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0),
        volume: clampNumber(options.effectiveVolume ?? options.settings.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0)
      },
      onEvent: channel
    });
  }

  async pause(): Promise<void> {
    if (this.useFallback) return this.ensureFallback().pause();
    const core = getTauriCore();
    if (!core) return;
    await core.invoke('tts_native_pause').catch(() => {});
  }

  async resume(): Promise<void> {
    if (this.useFallback) return this.ensureFallback().resume();
    const core = getTauriCore();
    if (!core) return;
    await core.invoke('tts_native_resume').catch(() => {});
  }

  async stop(): Promise<void> {
    this.activeUtteranceId = '';
    if (this.useFallback) return this.ensureFallback().stop();
    const core = getTauriCore();
    if (!core) return;
    await core.invoke('tts_native_stop').catch(() => {});
  }

  setVolume(volume: number): void {
    if (this.useFallback) this.fallback?.setVolume(volume);
  }

  async dispose(): Promise<void> {
    await this.stop();
    if (this.fallback) await this.fallback.dispose();
  }
}

function revokeBlobUrl(url: string) {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function' && url.startsWith('blob:')) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // 忽略无效 URL 回收异常
    }
  }
}

interface QueuedPrefetchTask {
  cacheKey: string;
  cacheKeyHash?: string;
  cacheOnly?: boolean;
  builtRate?: number;
  textHash?: string;
  providerType?: string;
  providerId?: string;
  text: string;
  bookId?: string;
  bookTitle?: string;
  chapterIndex?: number;
  chunkId?: string;
  settings: TtsSettings;
  preset?: TtsHttpPreset | null;
  provider?: TtsProvider | null;
  context?: TtsProviderRequestContext;
  onProgress?: () => void;
}

function isLocalTtsEndpoint(urlText: string): boolean {
  try {
    const host = new URL(urlText).hostname.toLowerCase();
    return host === 'localhost'
      || host === '127.0.0.1'
      || host === '::1'
      || host === '[::1]'
      || /^192\.168\./.test(host)
      || /^10\./.test(host);
  } catch {
    return false;
  }
}

interface Pcm16StreamCallbacks {
  onFirstStart: () => void;
  onProgress: (currentSec: number, durationSec: number) => void;
  onDone: () => void;
}

/** 轻量无响应式 Web Audio 流式 PCM16 播放器：边接收边排期无缝播放。 */
class Pcm16StreamPlayer {
  private ctx: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private activeSources = new Set<AudioBufferSourceNode>();
  private progressTimer: ReturnType<typeof setInterval> | null = null;
  private nextStartTime = 0;
  private startedAtCtxTime = 0;
  private totalScheduledSec = 0;
  private volume = 1;
  private hasStarted = false;
  private streamEnded = false;
  private stopped = true;
  private doneEmitted = false;
  private callbacks: Pcm16StreamCallbacks | null = null;

  private ensureContext(): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const Ctor = (typeof AudioContext !== 'undefined'
        ? AudioContext
        : (globalThis as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext);
      if (!Ctor) throw new Error('当前环境不支持 Web Audio 流式播放');
      this.ctx = new Ctor();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.volume;
      this.gainNode.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  prepare(volume: number, callbacks: Pcm16StreamCallbacks): void {
    this.stop();
    this.callbacks = callbacks;
    this.volume = clampNumber(volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    const ctx = this.ensureContext();
    if (this.gainNode) this.gainNode.gain.value = this.volume;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    this.nextStartTime = ctx.currentTime + 0.03;
    this.startedAtCtxTime = this.nextStartTime;
    this.totalScheduledSec = 0;
    this.hasStarted = false;
    this.streamEnded = false;
    this.stopped = false;
    this.doneEmitted = false;
  }

  isActive(): boolean {
    return !this.stopped;
  }

  hasStreamEnded(): boolean {
    return this.streamEnded;
  }

  pushPcm16(bytes: Uint8Array, sampleRate: number): void {
    if (this.stopped) return;
    const sampleCount = Math.floor(bytes.byteLength / 2);
    if (sampleCount <= 0) return;

    const ctx = this.ensureContext();
    const sr = Math.max(8_000, Math.min(96_000, Math.round(sampleRate || 24_000)));
    const buffer = ctx.createBuffer(1, sampleCount, sr);
    const channel = buffer.getChannelData(0);
    const view = new DataView(bytes.buffer, bytes.byteOffset, sampleCount * 2);
    for (let i = 0; i < sampleCount; i++) {
      channel[i] = view.getInt16(i * 2, true) / 32768;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    if (this.gainNode) source.connect(this.gainNode);
    else source.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, this.nextStartTime);
    this.nextStartTime = startAt + buffer.duration;
    this.totalScheduledSec += buffer.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      source.disconnect();
      if (this.streamEnded && this.activeSources.size === 0 && !this.stopped && !this.doneEmitted) {
        this.doneEmitted = true;
        this.clearProgressTimer();
        this.stopped = true;
        this.callbacks?.onDone();
      }
    };

    source.start(startAt);
    if (!this.hasStarted) {
      this.hasStarted = true;
      this.startedAtCtxTime = startAt;
      this.startProgressTimer();
      this.callbacks?.onFirstStart();
    }
  }

  markStreamEnded(): void {
    if (this.stopped) return;
    this.streamEnded = true;
    if (this.activeSources.size === 0 && !this.doneEmitted) {
      this.doneEmitted = true;
      this.clearProgressTimer();
      this.stopped = true;
      this.callbacks?.onDone();
    }
  }

  setVolume(volume: number): void {
    this.volume = clampNumber(volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    if (this.gainNode) this.gainNode.gain.value = this.volume;
  }

  async pause(): Promise<void> {
    this.clearProgressTimer();
    if (this.ctx && this.ctx.state === 'running') {
      await this.ctx.suspend().catch(() => {});
    }
  }

  async resume(): Promise<void> {
    if (this.stopped || !this.ctx) {
      throw new Error('NO_ACTIVE_STREAM');
    }
    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    if (this.hasStarted && !this.doneEmitted) {
      this.startProgressTimer();
    }
  }

  private startProgressTimer(): void {
    this.clearProgressTimer();
    this.progressTimer = setInterval(() => {
      if (this.stopped || !this.ctx || !this.hasStarted) return;
      const elapsed = Math.max(0, this.ctx.currentTime - this.startedAtCtxTime);
      const estDuration = this.streamEnded
        ? Math.max(this.totalScheduledSec, elapsed)
        : Math.max(this.totalScheduledSec, elapsed + 0.5);
      this.callbacks?.onProgress(Math.min(elapsed, estDuration), estDuration);
    }, 200);
  }

  private clearProgressTimer(): void {
    if (this.progressTimer) {
      clearInterval(this.progressTimer);
      this.progressTimer = null;
    }
  }

  stop(): void {
    this.stopped = true;
    this.streamEnded = false;
    this.hasStarted = false;
    this.doneEmitted = false;
    this.clearProgressTimer();
    for (const source of this.activeSources) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // 忽略已停止节点
      }
      try {
        source.disconnect();
      } catch {
        // 忽略断开异常
      }
    }
    this.activeSources.clear();
    this.callbacks = null;
  }

  async dispose(): Promise<void> {
    this.stop();
    const ctx = this.ctx;
    this.ctx = null;
    this.gainNode = null;
    if (ctx && ctx.state !== 'closed') {
      await ctx.close().catch(() => {});
    }
  }
}

class HttpTtsEngine implements TtsEngineAdapter {
  readonly kind: TtsEngineKind = 'http';
  private onEvent: (event: TtsEngineEvent) => void;
  private bridge: TtsAndroidMediaBridge;
  private audio: HTMLAudioElement | null = null;
  private streamPlayer = new Pcm16StreamPlayer();
  private cache: AudioBlobCache<AudioCacheItem>;
  private inflightPrefetch = new Map<string, Promise<AudioCacheItem | null>>();
  private prefetchQueue: QueuedPrefetchTask[] = [];
  private activePrefetchKey: string | null = null;
  private activePrefetchAbort: AbortController | null = null;
  private prefetchRunning = false;
  private speakingFetchCount = 0;
  private activeAbort: AbortController | null = null;
  private activeUtteranceId = '';
  private activeObjectUrl: string | null = null;
  private activeBuiltRate = 1.0;
  private activeTargetRate = 1.0;
  private mediaSessionBound = false;
  private lastProgressEmitAt = 0;

  constructor(options: TtsEngineCreateOptions) {
    this.onEvent = options.onEvent;
    this.bridge = options.androidMediaBridge ?? createAndroidMediaBridge();
    this.cache = createAudioBlobCache<AudioCacheItem>({
      maxEntries: TTS_AUDIO_CACHE_MAX_ENTRIES,
      maxBytes: TTS_AUDIO_CACHE_MAX_BYTES,
      onEvict: entry => {
        if (entry.url && entry.url !== this.activeObjectUrl) {
          revokeBlobUrl(entry.url);
        }
      }
    });
  }

  private emitAudioProgress(audio: HTMLAudioElement, force = false) {
    if (!this.activeUtteranceId) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    const currentTime = Number.isFinite(audio.currentTime) && audio.currentTime >= 0 ? audio.currentTime : 0;
    const now = Date.now();
    if (!force && now - this.lastProgressEmitAt < 120) return;
    this.lastProgressEmitAt = now;
    this.onEvent({
      type: 'progress',
      utteranceId: this.activeUtteranceId,
      currentTime,
      duration
    });
  }

  private ensureAudioElement(): HTMLAudioElement {
    if (this.audio) return this.audio;
    if (typeof Audio === 'undefined') {
      throw new Error('当前环境不支持音频播放');
    }
    const audio = new Audio();
    audio.preload = 'auto';
    audio.preservesPitch = true;
    (audio as HTMLAudioElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = true;
    audio.addEventListener('playing', () => {
      if (!this.activeUtteranceId) return;
      this.syncMediaSessionPlayback('playing');
      this.emitAudioProgress(audio, true);
      this.onEvent({ type: 'start', utteranceId: this.activeUtteranceId });
    });
    audio.addEventListener('loadedmetadata', () => {
      this.emitAudioProgress(audio, true);
    });
    audio.addEventListener('timeupdate', () => {
      this.emitAudioProgress(audio, false);
    });
    audio.addEventListener('ended', () => {
      const uttId = this.activeUtteranceId;
      if (!uttId) return;
      this.emitAudioProgress(audio, true);
      this.onEvent({ type: 'done', utteranceId: uttId });
    });
    audio.addEventListener('error', () => {
      const uttId = this.activeUtteranceId;
      if (!uttId) return;
      this.onEvent({ type: 'error', utteranceId: uttId, message: '音频解码或播放失败' });
    });
    this.audio = audio;
    return audio;
  }

  private bindMediaSession() {
    if (this.mediaSessionBound || typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const bind = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // 部分浏览器不支持特定 action
      }
    };
    bind('play', () => this.onEvent({ type: 'media-action', action: 'play' }));
    bind('pause', () => this.onEvent({ type: 'media-action', action: 'pause' }));
    bind('previoustrack', () => this.onEvent({ type: 'media-action', action: 'prev' }));
    bind('nexttrack', () => this.onEvent({ type: 'media-action', action: 'next' }));
    bind('stop', () => this.onEvent({ type: 'media-action', action: 'stop' }));
    this.mediaSessionBound = true;
  }

  private syncMediaSessionMetadata(payload: TtsMetadataPayload) {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') {
      return;
    }
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: payload.title || 'HOMURA',
        artist: payload.subtitle || '',
        album: 'HOMURA'
      });
    } catch {
      // 忽略异常
    }
  }

  private syncMediaSessionPlayback(state: 'playing' | 'paused' | 'none') {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // 忽略异常
    }
  }

  async init() {
    this.bindMediaSession();
    if (isAndroid) {
      await this.bridge.ensureChannel(event => this.onEvent(event));
    }
    return {
      ready: typeof Audio !== 'undefined',
      backend: 'http',
      supportsPitch: false,
      supportsPause: true
    };
  }

  async listVoices(_settings?: TtsSettings, preset?: TtsHttpPreset | null, provider?: TtsProvider | null): Promise<TtsVoiceInfo[]> {
    if (provider?.type === 'local-kokoro') {
      return getLocalKokoroVoices(provider.model).map(v => ({
        id: v.value,
        name: v.label,
        lang: v.lang,
        local: true
      }));
    }
    if (provider?.type === 'local-qwen3') {
      return QWEN3_TTS_LANG_OPTIONS.map(v => ({
        id: v.value,
        name: v.label,
        lang: v.lang,
        local: true
      }));
    }
    const voice = provider?.voice || preset?.voice || '';
    if (!voice) return [];
    return [{
      id: voice,
      name: voice,
      lang: '',
      local: false
    }];
  }

  private async fetchRawBytes(
    req: { url: string; method: string; headers: Record<string, string>; body: string | null; timeoutMs: number },
    signal?: AbortSignal
  ): Promise<{ bytes: Uint8Array; contentType: string }> {
    const core = getTauriCore();
    if (core && canUseNativeBridge()) {
      const response = await core.invoke('tts_http_synthesize', {
        args: {
          url: req.url,
          method: req.method,
          headers: req.headers,
          body: req.body,
          timeoutMs: req.timeoutMs
        }
      }) as { audioBase64?: string; contentType?: string; status?: number } | null;

      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const b64 = response?.audioBase64 || '';
      if (!b64) throw new Error('HTTP TTS 未返回音频数据');
      return {
        bytes: base64ToBytes(b64),
        contentType: response?.contentType || 'audio/mpeg'
      };
    }

    const controller = new AbortController();
    const timeoutTimer = setTimeout(() => controller.abort(), req.timeoutMs);
    const onExternalAbort = () => controller.abort();
    signal?.addEventListener('abort', onExternalAbort, { once: true });
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal
      });
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 240);
        throw new Error(`HTTP TTS 请求失败（${res.status}）${errText ? `：${errText}` : ''}`);
      }
      const buffer = await res.arrayBuffer();
      if (buffer.byteLength <= 0) throw new Error('HTTP TTS 返回了空音频');
      if (buffer.byteLength > 20 * 1024 * 1024) throw new Error('HTTP TTS 音频超出 20 MiB 限制');
      return {
        bytes: new Uint8Array(buffer),
        contentType: res.headers.get('content-type') || 'audio/mpeg'
      };
    } finally {
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', onExternalAbort);
    }
  }

  private renderRequest(
    text: string,
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null,
    context?: TtsProviderRequestContext
  ): TtsRenderedHttpRequest {
    if (provider?.type === 'local-kokoro') {
      return {
        url: 'local://kokoro',
        method: 'POST',
        headers: {},
        body: null,
        timeoutMs: provider.timeoutMs || 60_000,
        speedAppliedInRequest: true,
        responseMode: 'binary',
        preferredFormat: 'wav'
      };
    }
    if (provider?.type === 'local-qwen3') {
      return {
        url: 'local://qwen3',
        method: 'POST',
        headers: {},
        body: null,
        timeoutMs: provider.timeoutMs || 180_000,
        speedAppliedInRequest: false,
        responseMode: 'binary',
        preferredFormat: 'wav'
      };
    }
    if (provider && provider.type !== 'system') {
      return renderProviderHttpRequest(provider, text, settings.rate, context);
    }
    if (!preset) {
      throw new Error('请先在听书设置中配置并选择一个语音提供商');
    }
    return renderHttpTtsRequest(preset, text, settings.rate);
  }

  private async synthesizeAudio(
    text: string,
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null,
    signal?: AbortSignal,
    priority: 'high' | 'prefetch' = 'high',
    context?: TtsProviderRequestContext
  ): Promise<{ item: AudioCacheItem; speedAppliedInRequest: boolean }> {
    if (provider?.type === 'local-kokoro') {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const speakerId = resolveKokoroSpeakerId(provider.model, provider.voice);
      const localRes = await synthesizeLocalTts({
        modelId: provider.model || 'kokoro-zh-v1_1',
        text,
        speakerId,
        speed: settings.rate
      });
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const finalBytes = base64ToBytes(localRes.audioBase64);
      if (finalBytes.byteLength <= 0) throw new Error('Kokoro 本地模型返回了空音频');
      const arrayBuffer = finalBytes.buffer.slice(finalBytes.byteOffset, finalBytes.byteOffset + finalBytes.byteLength) as ArrayBuffer;
      const blob = new Blob([arrayBuffer], { type: localRes.contentType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      return {
        item: { url, size: blob.size, contentType: localRes.contentType || 'audio/wav' },
        speedAppliedInRequest: true
      };
    }
    if (provider?.type === 'local-qwen3') {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { seed, temperature } = resolveQwen3SamplingParams(
        provider.consistentProsody !== false,
        context?.speechMix
      );
      const localRes = await synthesizeLocalTts({
        modelId: provider.model || 'qwen3-tts-0_6b-base',
        text,
        lang: resolveQwen3TtsLang(provider.voice, text),
        refAudioId: provider.refAudioPath || undefined,
        refAudioText: provider.promptText || undefined,
        seed,
        temperature,
        priority,
        signal
      });
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const finalBytes = base64ToBytes(localRes.audioBase64);
      if (finalBytes.byteLength <= 0) throw new Error('Qwen3-TTS 本地模型返回了空音频');
      const arrayBuffer = finalBytes.buffer.slice(finalBytes.byteOffset, finalBytes.byteOffset + finalBytes.byteLength) as ArrayBuffer;
      const blob = new Blob([arrayBuffer], { type: localRes.contentType || 'audio/wav' });
      const url = URL.createObjectURL(blob);
      // llama-server 对不支持原生变速的 Qwen3-TTS 会拒绝 speed != 1.0，统一由播放端 playbackRate 控制语速
      return {
        item: { url, size: blob.size, contentType: localRes.contentType || 'audio/wav' },
        speedAppliedInRequest: false
      };
    }
    const req = this.renderRequest(text, settings, preset, provider, context);
    const headers = (provider?.type === 'gpt-sovits' || isLocalTtsEndpoint(req.url))
      ? { ...req.headers, 'X-TTS-Priority': priority }
      : req.headers;
    const raw = await this.fetchRawBytes({ ...req, headers }, signal);
    const decoded = decodeProviderAudioResponse(
      raw.bytes,
      raw.contentType,
      req.responseMode ?? 'binary',
      req.preferredFormat ?? 'mp3'
    );

    let finalBytes: Uint8Array;
    let finalMime: string;
    if ('followUpUrl' in decoded) {
      const follow = await this.fetchRawBytes(
        { url: decoded.followUpUrl, method: 'GET', headers: {}, body: null, timeoutMs: req.timeoutMs },
        signal
      );
      finalBytes = follow.bytes;
      finalMime = follow.contentType || 'audio/wav';
    } else {
      finalBytes = decoded.bytes;
      finalMime = decoded.contentType;
    }

    if (finalBytes.byteLength <= 0) throw new Error('HTTP TTS 返回了空音频');
    if (finalBytes.byteLength > 20 * 1024 * 1024) throw new Error('HTTP TTS 音频超出 20 MiB 限制');
    const arrayBuffer = finalBytes.buffer.slice(finalBytes.byteOffset, finalBytes.byteOffset + finalBytes.byteLength) as ArrayBuffer;
    const blob = new Blob([arrayBuffer], { type: finalMime });
    const url = URL.createObjectURL(blob);
    return {
      item: { url, size: blob.size, contentType: finalMime },
      speedAppliedInRequest: req.speedAppliedInRequest
    };
  }

  hasCached(cacheKey: string): boolean {
    return Boolean(cacheKey) && this.cache.has(cacheKey);
  }

  cancelPrefetches(): void {
    this.prefetchQueue.length = 0;
    this.activePrefetchAbort?.abort();
    this.activePrefetchAbort = null;
    this.activePrefetchKey = null;
  }

  private pumpPrefetchQueue(): void {
    if (this.prefetchRunning || this.speakingFetchCount > 0 || this.prefetchQueue.length === 0) return;
    this.prefetchRunning = true;

    const step = async () => {
      try {
        while (this.prefetchQueue.length > 0 && this.speakingFetchCount === 0) {
          const nextTask = this.prefetchQueue.shift()!;
          if (!nextTask.cacheKey || !nextTask.text.trim()) continue;
          if (this.cache.has(nextTask.cacheKey) || this.inflightPrefetch.has(nextTask.cacheKey)) continue;

          const controller = new AbortController();
          this.activePrefetchKey = nextTask.cacheKey;
          this.activePrefetchAbort = controller;

          const promise = (async (): Promise<AudioCacheItem | null> => {
            const diskHit = await getCachedTtsAudioByEntry({
              cacheKey: nextTask.cacheKey,
              keyHash: nextTask.cacheKeyHash
            });
            if (diskHit && !controller.signal.aborted) {
              const url = URL.createObjectURL(diskHit.blob);
              const cachedItem: AudioCacheItem = { url, size: diskHit.sizeBytes, contentType: diskHit.contentType };
              this.cache.set(nextTask.cacheKey, cachedItem);
              nextTask.onProgress?.();
              return cachedItem;
            }
            if (nextTask.cacheOnly) {
              return null;
            }
            if (controller.signal.aborted) return null;
            const { item, blob, speedAppliedInRequest } = await this.synthesizeAudioWithBlob(
              nextTask.text,
              nextTask.settings,
              nextTask.preset,
              nextTask.provider,
              controller.signal,
              'prefetch',
              nextTask.context
            );
            this.cache.set(nextTask.cacheKey, item);
            if (nextTask.bookId && readTtsDiskCacheEnabled()) {
              const builtRate = isClientPlaybackRateProvider(nextTask.provider?.type) || !speedAppliedInRequest
                ? 1.0
                : nextTask.settings.rate;
              void putCachedTtsAudio({
                cacheKey: nextTask.cacheKey,
                bookId: nextTask.bookId,
                bookTitle: nextTask.bookTitle || '',
                chapterIndex: nextTask.chapterIndex ?? 0,
                chunkId: nextTask.chunkId || nextTask.cacheKey,
                blob,
                contentType: item.contentType,
                textHash: nextTask.textHash || hashTextFingerprint(nextTask.text),
                builtRate,
                providerType: nextTask.provider?.type,
                providerId: nextTask.provider?.id
              }).then(() => nextTask.onProgress?.()).catch(() => {});
            }
            nextTask.onProgress?.();
            return item;
          })()
            .catch(() => null)
            .finally(() => {
              this.inflightPrefetch.delete(nextTask.cacheKey);
              if (this.activePrefetchKey === nextTask.cacheKey) {
                this.activePrefetchKey = null;
                this.activePrefetchAbort = null;
              }
            });

          this.inflightPrefetch.set(nextTask.cacheKey, promise);
          await promise;
        }
      } finally {
        this.prefetchRunning = false;
        if (this.speakingFetchCount === 0 && this.prefetchQueue.length > 0) {
          this.pumpPrefetchQueue();
        }
      }
    };

    void step();
  }

  prefetchBatch(
    items: TtsPrefetchItem[],
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null,
    onProgress?: () => void
  ): void {
    if (!preset && !provider && !items.some(item => item.cacheOnly)) return;
    const desiredKeys = new Set(items.map(item => item.cacheKey).filter(Boolean));
    // 当前正在预拉的句段不在最新前瞻窗口内时立即中止，避免无用算力堵住本地队列
    if (this.activePrefetchKey && !desiredKeys.has(this.activePrefetchKey)) {
      this.activePrefetchAbort?.abort();
      this.activePrefetchAbort = null;
      this.activePrefetchKey = null;
    }
    this.prefetchQueue = items
      .filter(item => Boolean(item.cacheKey && (item.cacheOnly || item.text.trim())) && !this.cache.has(item.cacheKey) && item.cacheKey !== this.activePrefetchKey)
      .map(item => ({
        cacheKey: item.cacheKey,
        cacheKeyHash: item.cacheKeyHash,
        cacheOnly: item.cacheOnly,
        builtRate: item.builtRate,
        textHash: item.textHash,
        providerType: item.providerType,
        providerId: item.providerId,
        text: item.text,
        bookId: item.bookId,
        bookTitle: item.bookTitle,
        chapterIndex: item.chapterIndex,
        chunkId: item.chunkId,
        settings,
        preset,
        provider,
        context: (item.previousText || item.nextText || item.speechMix || item.roleSpans?.length)
          ? {
            previousText: item.previousText,
            nextText: item.nextText,
            speechMix: item.speechMix,
            roleSpans: item.roleSpans
          }
          : undefined,
        onProgress
      }));
    this.pumpPrefetchQueue();
  }

  async prefetch(
    cacheKey: string,
    text: string,
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null
  ): Promise<void> {
    if (!cacheKey || (!preset && !provider) || !text.trim()) return;
    if (this.cache.has(cacheKey) || this.inflightPrefetch.has(cacheKey)) return;
    const task = this.synthesizeAudio(text, settings, preset, provider, undefined, 'prefetch')
      .then(({ item }) => {
        this.cache.set(cacheKey, item);
        return item;
      })
      .catch(() => null)
      .finally(() => {
        this.inflightPrefetch.delete(cacheKey);
      });
    this.inflightPrefetch.set(cacheKey, task);
    await task;
  }

  private async synthesizeAudioWithBlob(
    text: string,
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null,
    signal?: AbortSignal,
    priority: 'high' | 'prefetch' = 'high',
    context?: TtsProviderRequestContext
  ): Promise<{ item: AudioCacheItem; blob: Blob; speedAppliedInRequest: boolean }> {
    const res = await this.synthesizeAudio(text, settings, preset, provider, signal, priority, context);
    try {
      const fetched = await fetch(res.item.url);
      const blob = await fetched.blob();
      return { item: res.item, blob, speedAppliedInRequest: res.speedAppliedInRequest };
    } catch (err) {
      revokeBlobUrl(res.item.url);
      throw err;
    }
  }

  async synthesizeChunkForCache(args: {
    cacheKey: string;
    text: string;
    bookId: string;
    bookTitle: string;
    chapterIndex: number;
    chunkId: string;
    settings: TtsSettings;
    preset?: TtsHttpPreset | null;
    provider?: TtsProvider | null;
    context?: TtsProviderRequestContext;
    pinned?: boolean;
    builtRate?: number;
    textHash?: string;
    signal?: AbortSignal;
  }): Promise<{ sizeBytes: number; fromCache: boolean }> {
    const hit = await getCachedTtsAudio(args.cacheKey);
    if (hit) {
      return { sizeBytes: hit.sizeBytes, fromCache: true };
    }
    if (args.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const { item, blob, speedAppliedInRequest } = await this.synthesizeAudioWithBlob(
      args.text,
      args.settings,
      args.preset,
      args.provider,
      args.signal,
      'prefetch',
      args.context
    );
    this.cache.set(args.cacheKey, item);
    const builtRate = typeof args.builtRate === 'number'
      ? args.builtRate
      : (isClientPlaybackRateProvider(args.provider?.type) || !speedAppliedInRequest ? 1.0 : args.settings.rate);
    await putCachedTtsAudio({
      cacheKey: args.cacheKey,
      bookId: args.bookId,
      bookTitle: args.bookTitle,
      chapterIndex: args.chapterIndex,
      chunkId: args.chunkId,
      blob,
      contentType: item.contentType,
      pinned: args.pinned ?? true,
      textHash: args.textHash || hashTextFingerprint(args.text),
      builtRate,
      providerType: args.provider?.type,
      providerId: args.provider?.id
    });
    return { sizeBytes: blob.size, fromCache: false };
  }

  async speak(options: TtsSpeakOptions): Promise<void> {
    const preset = options.preset;
    const provider = options.provider;
    this.bindMediaSession();
    if (isAndroid) {
      await this.bridge.ensureChannel(event => this.onEvent(event));
    }

    this.activeAbort?.abort();
    const controller = new AbortController();
    this.activeAbort = controller;
    const uttId = options.utteranceId;
    this.activeUtteranceId = uttId;

    if (options.metadata) {
      this.syncMediaSessionMetadata(options.metadata);
      if (isAndroid) void this.bridge.updateMetadata(options.metadata);
    }

    const cacheKey = options.cacheKey || '';
    const cacheKeyHash = options.cacheKeyHash || '';
    const context: TtsProviderRequestContext | undefined = (
      options.previousText || options.nextText || options.speechMix || options.roleSpans?.length
    )
      ? {
        previousText: options.previousText,
        nextText: options.nextText,
        speechMix: options.speechMix,
        roleSpans: options.roleSpans
      }
      : undefined;
    let entry: AudioCacheItem | undefined;
    let speedAppliedInRequest = true;
    let builtRate = typeof options.builtRate === 'number' && options.builtRate > 0 ? options.builtRate : 1.0;

    if (cacheKey || cacheKeyHash) {
      if (cacheKey) {
        entry = this.cache.get(cacheKey);
        if (!entry && this.inflightPrefetch.has(cacheKey)) {
          entry = (await this.inflightPrefetch.get(cacheKey)) ?? undefined;
        }
      }
      // 读取 L2 磁盘缓存不再受写入开关限制，确保已制作有声书始终可命中播放
      if (!entry) {
        const diskHit = await getCachedTtsAudioByEntry({ cacheKey, keyHash: cacheKeyHash });
        if (diskHit && !controller.signal.aborted && this.activeUtteranceId === uttId) {
          const url = URL.createObjectURL(diskHit.blob);
          entry = { url, size: diskHit.sizeBytes, contentType: diskHit.contentType };
          if (cacheKey) this.cache.set(cacheKey, entry);
        }
      }
      if (entry) {
        if (typeof options.builtRate === 'number' && options.builtRate > 0) {
          builtRate = options.builtRate;
          speedAppliedInRequest = Math.abs(builtRate - 1.0) > 0.01;
        } else if (preset || (provider && provider.type !== 'system')) {
          const rendered = this.renderRequest(options.text, options.settings, preset, provider, context);
          speedAppliedInRequest = rendered.speedAppliedInRequest;
          builtRate = isClientPlaybackRateProvider(provider?.type) || !speedAppliedInRequest
            ? 1.0
            : options.settings.rate;
        } else {
          builtRate = 1.0;
          speedAppliedInRequest = false;
        }
      }
    }

    if (!entry) {
      if (options.cacheOnly) {
        throw new Error('AUDIOBOOK_CACHE_MISS');
      }
      if (!preset && (!provider || provider.type === 'system')) {
        throw new Error('请先在听书设置中配置并选择一个语音提供商');
      }
      // 未命中预缓冲时取消陈旧预加载，确保当前播放句优先获得服务端推理资源
      if (this.activePrefetchKey !== cacheKey) {
        this.cancelPrefetches();
      }
      this.streamPlayer.stop();
      if (this.audio && !this.audio.paused) {
        this.audio.pause();
      }

      // 智能双轨：local-qwen3 未命中且为 1.0x 原速时走原生 PCM16 流式播放，边算边播降首音延迟
      const canStreamQwen3 = provider?.type === 'local-qwen3'
        && Math.abs(options.settings.rate - 1.0) < 0.01
        && canUseNativeBridge()
        && (typeof AudioContext !== 'undefined' || typeof (globalThis as { webkitAudioContext?: unknown }).webkitAudioContext !== 'undefined');

      if (canStreamQwen3) {
        this.speakingFetchCount++;
        let streamStarted = false;
        try {
          const { seed, temperature } = resolveQwen3SamplingParams(
            provider.consistentProsody !== false,
            context?.speechMix
          );
          const volume = clampNumber(options.effectiveVolume ?? options.settings.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
          let firstChunkResolved = false;
          let resolveFirstChunk!: () => void;
          let rejectFirstChunk!: (err: unknown) => void;
          const firstChunkReady = new Promise<void>((resolve, reject) => {
            resolveFirstChunk = resolve;
            rejectFirstChunk = reject;
          });

          this.streamPlayer.prepare(volume, {
            onFirstStart: () => {
              if (!firstChunkResolved) {
                firstChunkResolved = true;
                resolveFirstChunk();
              }
              if (!controller.signal.aborted && this.activeUtteranceId === uttId) {
                this.syncMediaSessionPlayback('playing');
                this.onEvent({ type: 'start', utteranceId: uttId });
              }
            },
            onProgress: (currentTime, duration) => {
              if (this.activeUtteranceId === uttId) {
                this.onEvent({ type: 'progress', utteranceId: uttId, currentTime, duration });
              }
            },
            onDone: () => {
              if (this.activeUtteranceId === uttId) {
                this.syncMediaSessionPlayback('none');
                this.onEvent({ type: 'done', utteranceId: uttId });
              }
            }
          });

          const streamTask = synthesizeLocalTtsStream(
            {
              modelId: provider.model || 'qwen3-tts-0_6b-base',
              text: options.text,
              lang: resolveQwen3TtsLang(provider.voice, options.text),
              refAudioId: provider.refAudioPath || undefined,
              refAudioText: provider.promptText || undefined,
              seed,
              temperature,
              priority: 'high'
            },
            (pcmBytes, sampleRate) => {
              if (controller.signal.aborted || this.activeUtteranceId !== uttId) return;
              this.streamPlayer.pushPcm16(pcmBytes, sampleRate);
            },
            controller.signal
          )
            .then(({ sampleRate, pcmChunks }) => {
              if (controller.signal.aborted || this.activeUtteranceId !== uttId) return;
              if (!firstChunkResolved) {
                firstChunkResolved = true;
                resolveFirstChunk();
              }
              if (cacheKey && pcmChunks.length > 0) {
                const wavBytes = encodePcm16ChunksToWavBlob(pcmChunks, sampleRate);
                const wavBuffer = wavBytes.buffer.slice(wavBytes.byteOffset, wavBytes.byteOffset + wavBytes.byteLength) as ArrayBuffer;
                const blob = new Blob([wavBuffer], { type: 'audio/wav' });
                const url = URL.createObjectURL(blob);
                this.cache.set(cacheKey, { url, size: blob.size, contentType: 'audio/wav' });
                if (options.bookId && options.persistCache !== false && readTtsDiskCacheEnabled()) {
                  void putCachedTtsAudio({
                    cacheKey,
                    bookId: options.bookId,
                    bookTitle: options.bookTitle || '',
                    chapterIndex: options.chapterIndex ?? 0,
                    chunkId: options.chunkId || cacheKey,
                    blob,
                    contentType: 'audio/wav',
                    textHash: options.textHash || hashTextFingerprint(options.text),
                    builtRate: 1.0,
                    providerType: provider.type,
                    providerId: provider.id
                  }).catch(() => {});
                }
              }
              this.streamPlayer.markStreamEnded();
            })
            .catch(err => {
              if (controller.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
                if (!firstChunkResolved) {
                  firstChunkResolved = true;
                  rejectFirstChunk(err);
                }
                return;
              }
              this.streamPlayer.stop();
              if (!firstChunkResolved) {
                firstChunkResolved = true;
                rejectFirstChunk(err);
              } else if (this.activeUtteranceId === uttId) {
                this.onEvent({
                  type: 'error',
                  utteranceId: uttId,
                  message: formatTtsError(err)
                });
              }
            })
            .finally(() => {
              this.speakingFetchCount = Math.max(0, this.speakingFetchCount - 1);
              this.pumpPrefetchQueue();
            });

          streamStarted = true;
          void streamTask;
          await firstChunkReady;
          return;
        } finally {
          if (!streamStarted) {
            this.speakingFetchCount = Math.max(0, this.speakingFetchCount - 1);
            this.pumpPrefetchQueue();
          }
        }
      }

      this.speakingFetchCount++;
      try {
        const synthesized = await this.synthesizeAudioWithBlob(
          options.text,
          options.settings,
          preset,
          provider,
          controller.signal,
          'high',
          context
        );
        entry = synthesized.item;
        speedAppliedInRequest = synthesized.speedAppliedInRequest;
        builtRate = isClientPlaybackRateProvider(provider?.type) || !speedAppliedInRequest
          ? 1.0
          : options.settings.rate;
        if (cacheKey) this.cache.set(cacheKey, entry);
        if (cacheKey && options.bookId && options.persistCache !== false && readTtsDiskCacheEnabled()) {
          void putCachedTtsAudio({
            cacheKey,
            bookId: options.bookId,
            bookTitle: options.bookTitle || '',
            chapterIndex: options.chapterIndex ?? 0,
            chunkId: options.chunkId || cacheKey,
            blob: synthesized.blob,
            contentType: entry.contentType,
            textHash: options.textHash || hashTextFingerprint(options.text),
            builtRate,
            providerType: provider?.type,
            providerId: provider?.id
          }).catch(() => {});
        }
      } finally {
        this.speakingFetchCount = Math.max(0, this.speakingFetchCount - 1);
        this.pumpPrefetchQueue();
      }
    }

    if (controller.signal.aborted || this.activeUtteranceId !== uttId) {
      if (!cacheKey || !this.cache.has(cacheKey)) revokeBlobUrl(entry.url);
      return;
    }

    this.streamPlayer.stop();

    const prevUrl = this.activeObjectUrl;
    this.activeObjectUrl = entry.url;
    if (prevUrl && prevUrl !== entry.url) {
      // 仅当旧 URL 不再被缓存中任何键引用时才回收，避免误伤上一句的预缓冲
      if (!this.cache.hasUrl(prevUrl)) revokeBlobUrl(prevUrl);
    }

    this.activeBuiltRate = builtRate > 0 ? builtRate : 1.0;
    this.activeTargetRate = options.settings.rate;
    const audio = this.ensureAudioElement();
    const sameSrc = audio.src === entry.url;
    audio.src = entry.url;
    audio.volume = clampNumber(options.effectiveVolume ?? options.settings.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    audio.playbackRate = clampNumber(this.activeTargetRate / this.activeBuiltRate, 0.5, 4.0, 1.0);
    const seekRatio = typeof options.initialSeekRatio === 'number' && Number.isFinite(options.initialSeekRatio)
      ? Math.min(0.99, Math.max(0, options.initialSeekRatio))
      : 0;
    if (seekRatio > 0.001) {
      if (!(sameSrc && audio.readyState >= 1 && Number.isFinite(audio.duration) && audio.duration > 0)) {
        await new Promise<void>(resolve => {
          const onReady = () => {
            cleanup();
            resolve();
          };
          const cleanup = () => {
            audio.removeEventListener('loadedmetadata', onReady);
            audio.removeEventListener('error', onReady);
            controller.signal.removeEventListener('abort', onReady);
          };
          audio.addEventListener('loadedmetadata', onReady, { once: true });
          audio.addEventListener('error', onReady, { once: true });
          controller.signal.addEventListener('abort', onReady, { once: true });
        });
      }
      if (controller.signal.aborted || this.activeUtteranceId !== uttId) return;
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        try {
          audio.currentTime = Math.min(Math.max(0, audio.duration - 0.05), audio.duration * seekRatio + 0.01);
        } catch {
          // 忽略浏览器瞬时不可 seek 的状态
        }
      }
    }
    if (isAndroid) {
      void this.bridge.setPlaybackState({
        state: 'playing',
        canPrev: options.canPrev ?? true,
        canNext: options.canNext ?? true
      });
    }
    await audio.play();
  }

  async pause(): Promise<void> {
    this.activeAbort?.abort();
    this.activeAbort = null;
    if (this.streamPlayer.isActive()) {
      if (!this.streamPlayer.hasStreamEnded()) {
        // 请求已中止但流尚未结束，停止播放器以免 resume 时永久卡在 waiting-for-end
        this.streamPlayer.stop();
      } else {
        await this.streamPlayer.pause();
      }
    }
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
    this.syncMediaSessionPlayback('paused');
  }

  async resume(): Promise<void> {
    if (this.streamPlayer.isActive()) {
      await this.streamPlayer.resume();
      this.syncMediaSessionPlayback('playing');
      return;
    }
    if (!this.audio || !this.audio.src) {
      throw new Error('NO_ACTIVE_AUDIO');
    }
    this.audio.playbackRate = clampNumber(this.activeTargetRate / this.activeBuiltRate, 0.5, 4.0, 1.0);
    await this.audio.play();
    this.syncMediaSessionPlayback('playing');
  }

  setPlaybackRate(rate: number): void {
    this.activeTargetRate = clampNumber(rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0);
    if (this.audio) {
      this.audio.playbackRate = clampNumber(this.activeTargetRate / this.activeBuiltRate, 0.5, 4.0, 1.0);
    }
  }

  async stop(): Promise<void> {
    this.activeUtteranceId = '';
    this.activeAbort?.abort();
    this.activeAbort = null;
    this.cancelPrefetches();
    this.streamPlayer.stop();
    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.removeAttribute('src');
        this.audio.load();
      } catch {
        // 忽略清理异常
      }
    }
    const currentUrl = this.activeObjectUrl;
    this.activeObjectUrl = null;
    this.cache.clear();
    if (currentUrl) revokeBlobUrl(currentUrl);
    this.syncMediaSessionPlayback('none');
  }

  seekTo(seconds: number): void {
    const audio = this.audio;
    if (!audio) return;
    const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
    if (duration <= 0) return;
    const clamped = Math.min(Math.max(0, duration - 0.05), Math.max(0, seconds));
    try {
      audio.currentTime = clamped;
      this.emitAudioProgress(audio, true);
    } catch {
      // 忽略尚未可 seek 的瞬时状态
    }
  }

  setVolume(volume: number): void {
    this.streamPlayer.setVolume(volume);
    if (this.audio) {
      this.audio.volume = clampNumber(volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, 1.0);
    }
  }

  async updateMetadata(payload: TtsMetadataPayload): Promise<void> {
    this.syncMediaSessionMetadata(payload);
    if (isAndroid) await this.bridge.updateMetadata(payload);
  }

  async setPlaybackState(payload: TtsPlaybackStatePayload): Promise<void> {
    this.syncMediaSessionPlayback(payload.state === 'stopped' ? 'none' : payload.state);
    if (isAndroid) await this.bridge.setPlaybackState(payload);
  }

  clearCache(): void {
    this.cache.clear();
  }

  getCacheStats(): { entries: number; bytes: number } {
    return {
      entries: this.cache.size,
      bytes: this.cache.totalBytes
    };
  }

  async dispose(): Promise<void> {
    await this.stop();
    await this.streamPlayer.dispose();
    this.audio = null;
  }
}

/** 在线拉取 Azure Speech / Google Cloud / ElevenLabs 官方音色列表（Tauri 走 Rust 代理，Web 走 fetch）。 */
export async function fetchProviderRemoteVoices(provider: TtsProvider): Promise<TtsVoiceInfo[]> {
  if (provider.type !== 'azure' && provider.type !== 'google-cloud' && provider.type !== 'elevenlabs') {
    throw new Error('当前提供商不支持在线拉取音色列表');
  }
  const req = renderProviderVoiceListRequest(provider);
  const core = getTauriCore();
  let jsonText = '';

  if (core && canUseNativeBridge()) {
    const response = await core.invoke('tts_http_synthesize', {
      args: {
        url: req.url,
        method: req.method,
        headers: req.headers,
        body: req.body,
        timeoutMs: req.timeoutMs
      }
    }) as { audioBase64?: string } | null;
    const b64 = response?.audioBase64 || '';
    if (!b64) throw new Error('音色列表返回为空');
    jsonText = new TextDecoder('utf-8').decode(base64ToBytes(b64));
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), req.timeoutMs);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        signal: controller.signal
      });
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 240);
        throw new Error(`拉取音色列表失败（${res.status}）${errText ? `：${errText}` : ''}`);
      }
      jsonText = await res.text();
    } finally {
      clearTimeout(timer);
    }
  }

  return parseProviderVoiceListResponse(provider.type, jsonText);
}

const MAX_LOCAL_PACKS_RESPONSE_BYTES = 512 * 1024;

/** 从本地推理服务的 /packs 端点发现可用角色音色包（Tauri 走 Rust 代理，Web 走 fetch）。 */
export async function fetchLocalVoicePacks(baseUrl: string, timeoutMs = 8_000): Promise<TtsVoicePack[]> {
  const url = resolveVoicePackDiscoveryUrl(baseUrl);
  const core = getTauriCore();
  let jsonText = '';

  if (core && canUseNativeBridge()) {
    const response = await core.invoke('tts_http_synthesize', {
      args: {
        url,
        method: 'GET',
        headers: {},
        body: null,
        timeoutMs
      }
    }) as { audioBase64?: string } | null;
    const b64 = response?.audioBase64 || '';
    if (!b64) throw new Error('本地音色服务未返回数据');
    const rawBytes = base64ToBytes(b64);
    if (rawBytes.byteLength > MAX_LOCAL_PACKS_RESPONSE_BYTES) {
      throw new Error('本地音色列表响应超过 512 KB 安全上限');
    }
    jsonText = new TextDecoder('utf-8').decode(rawBytes);
  } else {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { method: 'GET', redirect: 'error', signal: controller.signal });
      if (!res.ok) {
        const errText = (await res.text().catch(() => '')).slice(0, 200);
        throw new Error(`发现本地角色音色失败（${res.status}）${errText ? `：${errText}` : ''}`);
      }
      const contentLen = Number(res.headers.get('content-length') || '0');
      if (Number.isFinite(contentLen) && contentLen > MAX_LOCAL_PACKS_RESPONSE_BYTES) {
        throw new Error('本地音色列表响应超过 512 KB 安全上限');
      }
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_LOCAL_PACKS_RESPONSE_BYTES) {
        throw new Error('本地音色列表响应超过 512 KB 安全上限');
      }
      jsonText = new TextDecoder('utf-8').decode(new Uint8Array(buf));
    } finally {
      clearTimeout(timer);
    }
  }

  return parseServerVoicePacksResponse(jsonText, baseUrl);
}

export function createTtsEngine(kind: TtsEngineKind, options: TtsEngineCreateOptions): TtsEngineAdapter {
  if (kind === 'http') return new HttpTtsEngine(options);
  if (isAndroid && canUseNativeBridge()) return new AndroidTtsEngine(options);
  if (canUseNativeBridge()) return new DesktopNativeTtsEngine(options);
  return new WebSpeechTtsEngine(options);
}
