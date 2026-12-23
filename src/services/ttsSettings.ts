/* ============================================================================
   HOMURA · TTS 本地设置、预设与断点管理
   ----------------------------------------------------------------------------
   负责 homura_tts_settings / homura_tts_http_presets / homura_tts_breakpoints
   的严格归一化、本机 localStorage 持久化（不进入 WebDAV 同步模型）以及 HTTP
   TTS 请求模板的安全渲染。核心转换函数保持纯函数化以便 Node 单测。
   ========================================================================== */

import type {
  TtsBreakpoint,
  TtsHttpMethod,
  TtsHttpPreset,
  TtsHttpPresetMode,
  TtsProvider,
  TtsRenderedHttpRequest,
  TtsSettings
} from './ttsTypes.ts';

export const TTS_SETTINGS_STORAGE_KEY = 'homura_tts_settings';
export const TTS_PRESETS_STORAGE_KEY = 'homura_tts_http_presets';
export const TTS_PROVIDERS_STORAGE_KEY = 'homura_tts_providers';
export const TTS_BREAKPOINTS_STORAGE_KEY = 'homura_tts_breakpoints';

export const TTS_RATE_MIN = 0.5;
export const TTS_RATE_MAX = 3.0;
export const TTS_PITCH_MIN = 0.5;
export const TTS_PITCH_MAX = 2.0;
export const TTS_VOLUME_MIN = 0.0;
export const TTS_VOLUME_MAX = 1.0;
export const TTS_TIMEOUT_MIN_MS = 1_000;
export const TTS_TIMEOUT_MAX_MS = 120_000;
export const TTS_TIMEOUT_DEFAULT_MS = 30_000;
export const TTS_BREAKPOINT_LIMIT = 200;

export const DEFAULT_TTS_SETTINGS: Readonly<TtsSettings> = Object.freeze({
  engine: 'system',
  voiceId: '',
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  preferRubyText: false,
  activePresetId: null
});

const HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT']);
const PRESET_MODES: ReadonlySet<string> = new Set(['openai', 'custom']);

let settingsMemory: TtsSettings | null = null;
let presetsMemory: TtsHttpPreset[] | null = null;
let providersMemory: TtsProvider[] | null = null;
let breakpointsMemory: TtsBreakpoint[] | null = null;

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function normalizeTtsSettings(value: unknown): TtsSettings {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    engine: source.engine === 'http' ? 'http' : 'system',
    voiceId: typeof source.voiceId === 'string' ? source.voiceId.trim() : '',
    rate: roundTo(clampNumber(source.rate, TTS_RATE_MIN, TTS_RATE_MAX, DEFAULT_TTS_SETTINGS.rate)),
    pitch: roundTo(clampNumber(source.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, DEFAULT_TTS_SETTINGS.pitch)),
    volume: roundTo(clampNumber(source.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, DEFAULT_TTS_SETTINGS.volume)),
    preferRubyText: source.preferRubyText === true,
    activePresetId: typeof source.activePresetId === 'string' && source.activePresetId.trim()
      ? source.activePresetId.trim()
      : null,
    ...(typeof source.activeProviderId === 'string' && source.activeProviderId.trim()
      ? { activeProviderId: source.activeProviderId.trim() }
      : {})
  };
}

export function createDefaultHttpPreset(overrides: Partial<TtsHttpPreset> = {}): TtsHttpPreset {
  const id = typeof overrides.id === 'string' && overrides.id.trim()
    ? overrides.id.trim()
    : `preset_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return normalizeHttpPreset({
    id,
    name: 'OpenAI TTS',
    mode: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini-tts',
    voice: 'alloy',
    responseFormat: 'mp3',
    method: 'POST',
    headersJson: '',
    bodyTemplate: '',
    timeoutMs: TTS_TIMEOUT_DEFAULT_MS,
    ...overrides
  });
}

export function normalizeHttpPreset(value: unknown): TtsHttpPreset {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const mode: TtsHttpPresetMode = PRESET_MODES.has(String(source.mode))
    ? (source.mode as TtsHttpPresetMode)
    : 'openai';
  const rawMethod = String(source.method || 'POST').trim().toUpperCase();
  const method: TtsHttpMethod = HTTP_METHODS.has(rawMethod) ? (rawMethod as TtsHttpMethod) : 'POST';
  const id = typeof source.id === 'string' && source.id.trim()
    ? source.id.trim()
    : `preset_${Math.random().toString(36).slice(2, 9)}`;

  return {
    id,
    name: typeof source.name === 'string' && source.name.trim() ? source.name.trim() : 'HTTP TTS',
    mode,
    baseUrl: typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '',
    apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : '',
    model: typeof source.model === 'string' ? source.model.trim() : 'tts-1',
    voice: typeof source.voice === 'string' ? source.voice.trim() : 'alloy',
    responseFormat: typeof source.responseFormat === 'string' && source.responseFormat.trim()
      ? source.responseFormat.trim().toLowerCase()
      : 'mp3',
    method,
    headersJson: typeof source.headersJson === 'string' ? source.headersJson : '',
    bodyTemplate: typeof source.bodyTemplate === 'string' ? source.bodyTemplate : '',
    timeoutMs: Math.round(clampNumber(source.timeoutMs, TTS_TIMEOUT_MIN_MS, TTS_TIMEOUT_MAX_MS, TTS_TIMEOUT_DEFAULT_MS))
  };
}

export function normalizeHttpPresets(value: unknown): TtsHttpPreset[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: TtsHttpPreset[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const normalized = normalizeHttpPreset(item);
    if (seen.has(normalized.id)) continue;
    seen.add(normalized.id);
    result.push(normalized);
  }
  return result;
}

export function upsertPresetInList(list: TtsHttpPreset[], preset: TtsHttpPreset): TtsHttpPreset[] {
  const normalized = normalizeHttpPreset(preset);
  const idx = list.findIndex(item => item.id === normalized.id);
  if (idx < 0) return [...list, normalized];
  const next = list.slice();
  next[idx] = normalized;
  return next;
}

export function removePresetFromList(list: TtsHttpPreset[], id: string): TtsHttpPreset[] {
  return list.filter(item => item.id !== id);
}

export function normalizeTtsBreakpoint(value: unknown): TtsBreakpoint | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const bookId = typeof source.bookId === 'string' ? source.bookId.trim() : '';
  if (!bookId) return null;
  const chapterIndex = Number.isInteger(source.chapterIndex) ? Number(source.chapterIndex) : -1;
  const segmentIndex = Number.isInteger(source.segmentIndex) ? Number(source.segmentIndex) : -1;
  if (chapterIndex < 0 || segmentIndex < 0) return null;
  const updatedAt = Number(source.updatedAt);
  return {
    bookId,
    chapterIndex,
    segmentIndex,
    textPrefix: typeof source.textPrefix === 'string' ? source.textPrefix : '',
    updatedAt: Number.isFinite(updatedAt) && updatedAt >= 0 ? updatedAt : 0
  };
}

export function normalizeBreakpoints(value: unknown, limit = TTS_BREAKPOINT_LIMIT): TtsBreakpoint[] {
  if (!Array.isArray(value)) return [];
  const byBook = new Map<string, TtsBreakpoint>();
  for (const raw of value) {
    const item = normalizeTtsBreakpoint(raw);
    if (!item) continue;
    const prev = byBook.get(item.bookId);
    if (!prev || item.updatedAt >= prev.updatedAt) {
      byBook.set(item.bookId, item);
    }
  }
  return Array.from(byBook.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(0, limit));
}

export function upsertBreakpointInList(
  list: TtsBreakpoint[],
  entry: TtsBreakpoint,
  limit = TTS_BREAKPOINT_LIMIT
): TtsBreakpoint[] {
  const normalized = normalizeTtsBreakpoint(entry);
  if (!normalized) return list.slice();
  return normalizeBreakpoints([normalized, ...list.filter(item => item.bookId !== normalized.bookId)], limit);
}

export function removeBreakpointFromList(list: TtsBreakpoint[], bookId: string): TtsBreakpoint[] {
  return list.filter(item => item.bookId !== bookId);
}

function escapeJsonStringContent(value: string): string {
  // 去掉 JSON.stringify 的首尾双引号，确保写入 "{{text}}" 时不破坏引号、反斜杠与换行
  return JSON.stringify(value).slice(1, -1);
}

function parseHeadersJson(raw: string): Record<string, string> {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (err) {
    throw new Error(`请求头 JSON 格式无效：${err instanceof Error ? err.message : String(err)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求头 JSON 必须为键值对象');
  }
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    const cleanKey = key.trim();
    if (!cleanKey) continue;
    result[cleanKey] = value === null || value === undefined ? '' : String(value);
  }
  return result;
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers).some(key => key.toLowerCase() === target);
}

function resolveOpenAiSpeechUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('请填写 HTTP TTS 接口地址');
  if (/\/audio\/speech(?:\?.*)?$/i.test(trimmed)) return trimmed;
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/audio/speech`;
  return `${trimmed}/v1/audio/speech`;
}

function validateHttpUrl(rawUrl: string): string {
  const urlText = rawUrl.trim();
  if (!urlText) throw new Error('HTTP TTS 接口地址不能为空');
  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    throw new Error(`HTTP TTS 接口地址无效：${urlText}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http:// 或 https:// 协议，当前为 ${parsed.protocol}`);
  }
  return parsed.toString();
}

function substituteTemplate(
  template: string,
  tokens: Record<string, string>,
  mode: 'json' | 'url' | 'raw'
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    if (!(key in tokens)) return match;
    const value = tokens[key];
    if (key.endsWith('_urlencoded')) return value;
    if (mode === 'url') return encodeURIComponent(value);
    if (mode === 'json') return escapeJsonStringContent(value);
    return value;
  });
}

function isProbablyJsonBody(template: string, headers: Record<string, string>): boolean {
  const contentTypeEntry = Object.entries(headers).find(([k]) => k.toLowerCase() === 'content-type');
  if (contentTypeEntry && /json/i.test(contentTypeEntry[1])) return true;
  const trimmed = template.trim();
  return trimmed.startsWith('{') || trimmed.startsWith('[');
}

/** 渲染 HTTP TTS 请求：OpenAI 兼容或自定义模板，正确处理 URL 编码与 JSON 字符串转义。 */
export function renderHttpTtsRequest(
  preset: TtsHttpPreset,
  text: string,
  rate = 1.0
): TtsRenderedHttpRequest {
  const normalized = normalizeHttpPreset(preset);
  const clampedRate = roundTo(clampNumber(rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0));
  const tokens: Record<string, string> = {
    text,
    voice: normalized.voice,
    speed: String(clampedRate),
    rate: String(clampedRate),
    model: normalized.model,
    format: normalized.responseFormat,
    response_format: normalized.responseFormat,
    apikey: normalized.apiKey,
    api_key: normalized.apiKey,
    text_urlencoded: encodeURIComponent(text),
    voice_urlencoded: encodeURIComponent(normalized.voice)
  };

  const headers = parseHeadersJson(normalized.headersJson);
  for (const [key, value] of Object.entries(headers)) {
    headers[key] = substituteTemplate(value, tokens, 'raw');
  }
  if (normalized.apiKey && !hasHeaderCaseInsensitive(headers, 'authorization')) {
    headers.Authorization = `Bearer ${normalized.apiKey}`;
  }

  if (normalized.mode === 'openai') {
    const url = validateHttpUrl(resolveOpenAiSpeechUrl(normalized.baseUrl));
    if (!hasHeaderCaseInsensitive(headers, 'content-type')) {
      headers['Content-Type'] = 'application/json';
    }
    const payload: Record<string, unknown> = {
      model: normalized.model || 'tts-1',
      input: text,
      voice: normalized.voice || 'alloy',
      response_format: normalized.responseFormat || 'mp3',
      speed: clampedRate
    };
    return {
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true
    };
  }

  const rawUrl = normalized.baseUrl.trim();
  const speedInUrl = /\{\{\s*(?:speed|rate)\s*\}\}/i.test(rawUrl);
  const renderedUrl = validateHttpUrl(substituteTemplate(rawUrl, tokens, 'url'));

  if (normalized.method === 'GET') {
    return {
      url: renderedUrl,
      method: 'GET',
      headers,
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: speedInUrl
    };
  }

  const bodyTemplate = normalized.bodyTemplate.trim();
  const speedInBody = /\{\{\s*(?:speed|rate)\s*\}\}/i.test(bodyTemplate);
  if (!bodyTemplate) {
    return {
      url: renderedUrl,
      method: normalized.method,
      headers,
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: speedInUrl
    };
  }

  const treatAsJson = isProbablyJsonBody(bodyTemplate, headers);
  const body = substituteTemplate(bodyTemplate, tokens, treatAsJson ? 'json' : 'raw');
  if (treatAsJson && !hasHeaderCaseInsensitive(headers, 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  return {
    url: renderedUrl,
    method: normalized.method,
    headers,
    body,
    timeoutMs: normalized.timeoutMs,
    speedAppliedInRequest: speedInUrl || speedInBody
  };
}

export function readTtsSettings(): TtsSettings {
  if (settingsMemory) return { ...settingsMemory };
  try {
    if (typeof localStorage === 'undefined') return { ...DEFAULT_TTS_SETTINGS };
    const raw = localStorage.getItem(TTS_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TTS_SETTINGS };
    return normalizeTtsSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_TTS_SETTINGS };
  }
}

export function writeTtsSettings(value: TtsSettings): TtsSettings {
  const normalized = normalizeTtsSettings(value);
  settingsMemory = normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
      settingsMemory = null;
    }
  } catch {
    // 忽略配额或隐私模式异常，保留当前会话内存态
  }
  return { ...normalized };
}

export function readTtsHttpPresets(): TtsHttpPreset[] {
  if (presetsMemory) return presetsMemory.map(item => ({ ...item }));
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TTS_PRESETS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeHttpPresets(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeTtsHttpPresets(list: TtsHttpPreset[]): TtsHttpPreset[] {
  const normalized = normalizeHttpPresets(list);
  presetsMemory = normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify(normalized));
      presetsMemory = null;
    }
  } catch {
    // 忽略配额异常
  }
  return normalized.map(item => ({ ...item }));
}

export function readRawTtsProviders(): unknown[] | null {
  if (providersMemory) return providersMemory.map(item => ({ ...item }));
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function writeTtsProviders(list: TtsProvider[]): TtsProvider[] {
  providersMemory = list.map(item => ({ ...item }));
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(providersMemory));
      providersMemory = null;
    }
  } catch {
    // 忽略配额异常
  }
  return list.map(item => ({ ...item }));
}

export function upsertProviderInList(list: TtsProvider[], provider: TtsProvider): TtsProvider[] {
  const idx = list.findIndex(item => item.id === provider.id);
  if (idx < 0) return [...list, { ...provider }];
  const next = list.slice();
  next[idx] = { ...provider };
  return next;
}

export function removeProviderFromList(list: TtsProvider[], id: string): TtsProvider[] {
  // 禁止删空最后 1 张提供商卡片
  if (list.length <= 1) return list.slice();
  const next = list.filter(item => item.id !== id);
  return next.length > 0 ? next : list.slice();
}

export function readTtsBreakpoints(): TtsBreakpoint[] {
  if (breakpointsMemory) return breakpointsMemory.map(item => ({ ...item }));
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TTS_BREAKPOINTS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeBreakpoints(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeTtsBreakpoints(list: TtsBreakpoint[]): TtsBreakpoint[] {
  const normalized = normalizeBreakpoints(list);
  breakpointsMemory = normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_BREAKPOINTS_STORAGE_KEY, JSON.stringify(normalized));
      breakpointsMemory = null;
    }
  } catch {
    // 忽略配额异常
  }
  return normalized.map(item => ({ ...item }));
}

export function getTtsBreakpoint(bookId: string): TtsBreakpoint | null {
  if (!bookId) return null;
  return readTtsBreakpoints().find(item => item.bookId === bookId) ?? null;
}

export function saveTtsBreakpoint(breakpoint: TtsBreakpoint): TtsBreakpoint[] {
  const next = upsertBreakpointInList(readTtsBreakpoints(), breakpoint, TTS_BREAKPOINT_LIMIT);
  return writeTtsBreakpoints(next);
}

export function deleteTtsBreakpoint(bookId: string): TtsBreakpoint[] {
  if (!bookId) return readTtsBreakpoints();
  return writeTtsBreakpoints(removeBreakpointFromList(readTtsBreakpoints(), bookId));
}

export function clearTtsBreakpoints(): void {
  writeTtsBreakpoints([]);
}
