/* ============================================================================
   HOMURA · TTS 核心类型定义
   ----------------------------------------------------------------------------
   集中定义听书（TTS）引擎、设置、预设、句段、断点与事件契约，供 services、
   stores 与 UI 组件复用。本文件不包含任何运行时依赖。
   ========================================================================== */

export type TtsEngineKind = 'system' | 'http';

export type TtsStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type TtsPreviewStatus = 'idle' | 'loading' | 'playing';

export type TtsSleepTimerMode = 'off' | '15m' | '30m' | '60m' | 'chapter';

export type TtsHttpPresetMode = 'openai' | 'custom';

export type TtsProviderType =
  | 'system'
  | 'local-kokoro'
  | 'local-qwen3'
  | 'google-translate'
  | 'azure'
  | 'google-cloud'
  | 'gpt-sovits'
  | 'openai'
  | 'gemini'
  | 'minimax'
  | 'qwen'
  | 'elevenlabs'
  | 'fish-audio'
  | 'volcengine'
  | 'step'
  | 'mimo'
  | 'deepseek'
  | 'custom';

export type TtsHttpResponseMode =
  | 'binary'
  | 'gemini-json'
  | 'google-cloud-json'
  | 'chat-audio-json'
  | 'minimax-hex'
  | 'qwen-json'
  | 'volcengine-json'
  | 'auto';

export type TtsHttpMethod = 'GET' | 'POST' | 'PUT';

export type TtsMediaAction = 'play' | 'pause' | 'toggle' | 'next' | 'prev' | 'stop';

export type TtsAudioFocus = 'loss' | 'loss-transient' | 'loss-duck' | 'gain';

export type TtsPlaybackStateName = 'playing' | 'paused' | 'stopped';

export interface TtsVoiceInfo {
  id: string;
  name: string;
  lang: string;
  local: boolean;
}

export interface TtsHttpPreset {
  id: string;
  name: string;
  mode: TtsHttpPresetMode;
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  responseFormat: string;
  method: TtsHttpMethod;
  headersJson: string;
  bodyTemplate: string;
  timeoutMs: number;
}

export interface TtsProvider {
  id: string;
  type: TtsProviderType;
  name: string;
  rate: number;
  pitch: number;
  voiceId: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  voice: string;
  responseFormat: string;
  groupId: string;
  appId: string;
  cluster: string;
  region: string;
  refAudioPath: string;
  promptText: string;
  promptLang: string;
  stylePrompt: string;
  consistentProsody: boolean;
  method: TtsHttpMethod;
  headersJson: string;
  bodyTemplate: string;
  timeoutMs: number;
}

export interface TtsSettings {
  engine: TtsEngineKind;
  voiceId: string;
  rate: number;
  pitch: number;
  volume: number;
  preferRubyText: boolean;
  activePresetId: string | null;
  activeProviderId?: string | null;
}

export interface TtsSegment {
  index: number;
  chapterIndex: number;
  text: string;
  /** 按当前清洗策略提取出的章节纯文本内的起始字符偏移 */
  startOffset: number;
  /** 按当前清洗策略提取出的章节纯文本内的结束字符偏移（不包含） */
  endOffset: number;
  blockIndex: number;
  elementTag?: string;
}

export interface TtsBreakpoint {
  bookId: string;
  chapterIndex: number;
  segmentIndex: number;
  textPrefix: string;
  updatedAt: number;
}

export interface TtsMetadataPayload {
  title?: string;
  subtitle?: string;
  bookId?: string;
}

export interface TtsPlaybackStatePayload {
  state: TtsPlaybackStateName;
  canPrev: boolean;
  canNext: boolean;
}

export type TtsEngineEvent =
  | { type: 'start'; utteranceId: string }
  | { type: 'done'; utteranceId: string }
  | { type: 'cancel'; utteranceId: string }
  | { type: 'error'; utteranceId: string; message: string }
  | { type: 'progress'; utteranceId: string; currentTime: number; duration: number }
  | { type: 'media-action'; action: TtsMediaAction }
  | { type: 'audio-noisy' }
  | { type: 'audio-focus'; focus: TtsAudioFocus };

export type TtsVoicePackEngine = 'gpt-sovits' | 'openai-compat' | 'custom-http' | 'onnx';

export interface TtsVoicePackStyle {
  id: string;
  label: string;
  refAudioPath: string;
  promptText: string;
  promptLang: string;
  speedFactor?: number;
}

export interface TtsVoicePack {
  id: string;
  name: string;
  character: string;
  series: string;
  description: string;
  engine: TtsVoicePackEngine;
  source: 'local-server' | 'imported';
  baseUrl: string;
  textLang: string;
  responseFormat: string;
  model: string;
  voice: string;
  avatarText: string;
  avatarDataUrl: string;
  tags: string[];
  styles: TtsVoicePackStyle[];
  activeStyleId: string;
  createdAt: number;
}

export type TtsSpeechRole = 'narration' | 'dialogue' | 'monologue';

export type TtsChunkSpeechMix = 'narration' | 'dialogue' | 'monologue' | 'mixed';

export interface TtsChunkRoleSpan {
  role: TtsSpeechRole;
  text: string;
  breakBefore?: boolean;
}

export interface TtsProviderRequestContext {
  previousText?: string;
  nextText?: string;
  speechMix?: TtsChunkSpeechMix;
  roleSpans?: TtsChunkRoleSpan[];
}

export interface TtsPrefetchItem {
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
  previousText?: string;
  nextText?: string;
  speechMix?: TtsChunkSpeechMix;
  roleSpans?: TtsChunkRoleSpan[];
}

export interface TtsSpeakOptions {
  utteranceId: string;
  text: string;
  settings: TtsSettings;
  preset?: TtsHttpPreset | null;
  provider?: TtsProvider | null;
  cacheKey?: string;
  cacheKeyHash?: string;
  cacheOnly?: boolean;
  initialSeekRatio?: number;
  builtRate?: number;
  textHash?: string;
  providerType?: string;
  providerId?: string;
  bookId?: string;
  bookTitle?: string;
  chapterIndex?: number;
  chunkId?: string;
  persistCache?: boolean;
  previousText?: string;
  nextText?: string;
  speechMix?: TtsChunkSpeechMix;
  roleSpans?: TtsChunkRoleSpan[];
  /** Android / 媒体会话同步的标题元信息（HTTP 引擎与系统引擎共用） */
  metadata?: TtsMetadataPayload;
  canPrev?: boolean;
  canNext?: boolean;
  /** 音频焦点 duck 等场景下的临时有效音量（覆盖 settings.volume） */
  effectiveVolume?: number;
}

export interface TtsRenderedHttpRequest {
  url: string;
  method: TtsHttpMethod;
  headers: Record<string, string>;
  body: string | null;
  timeoutMs: number;
  /** body 或 url 中是否已显式写入语速参数（决定 HTMLAudioElement 是否只需保留 1.0x） */
  speedAppliedInRequest: boolean;
  responseMode?: TtsHttpResponseMode;
  preferredFormat?: string;
}

export interface TtsEngineAdapter {
  readonly kind: TtsEngineKind;
  init(): Promise<{ ready: boolean; backend?: string; supportsPitch?: boolean; supportsPause?: boolean }>;
  listVoices(settings?: TtsSettings, preset?: TtsHttpPreset | null, provider?: TtsProvider | null): Promise<TtsVoiceInfo[]>;
  speak(options: TtsSpeakOptions): Promise<void>;
  pause(): Promise<void>;
  resume(): Promise<void>;
  stop(): Promise<void>;
  prefetch?(
    cacheKey: string,
    text: string,
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null
  ): Promise<void>;
  prefetchBatch?(
    items: TtsPrefetchItem[],
    settings: TtsSettings,
    preset?: TtsHttpPreset | null,
    provider?: TtsProvider | null,
    onProgress?: () => void
  ): void;
  hasCached?(cacheKey: string): boolean;
  cancelPrefetches?(): void;
  seekTo?(seconds: number): void;
  setPlaybackRate?(rate: number): void;
  setVolume?(volume: number): void;
  updateMetadata?(payload: TtsMetadataPayload): Promise<void>;
  setPlaybackState?(payload: TtsPlaybackStatePayload): Promise<void>;
  clearCache?(): void;
  getCacheStats?(): { entries: number; bytes: number };
  synthesizeChunkForCache?(args: {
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
  }): Promise<{ sizeBytes: number; fromCache: boolean }>;
  dispose(): Promise<void>;
}

export interface TtsAndroidMediaBridge {
  ensureChannel(onEvent: (event: TtsEngineEvent) => void): Promise<boolean>;
  updateMetadata(payload: TtsMetadataPayload): Promise<void>;
  setPlaybackState(payload: TtsPlaybackStatePayload): Promise<void>;
  clearChannel(): void;
}
