/* ============================================================================
   HOMURA · TTS 本地设置、预设与断点管理
   ----------------------------------------------------------------------------
   负责 homura_tts_settings / homura_tts_http_presets / homura_tts_breakpoints
   的严格归一化、本机 localStorage 持久化（不进入 WebDAV 同步模型）以及 HTTP
   TTS 请求模板的安全渲染。HTTP 预设中的 apiKey 绝不以明文落盘到 localStorage：
   原生端交由私密凭据文件保存，纯 Web 端仅保留在当前会话内存中。核心转换函数
   保持纯函数化以便 Node 单测。
   ========================================================================== */

import type {
  TtsBreakpoint,
  TtsHttpMethod,
  TtsHttpPreset,
  TtsHttpPresetMode,
  TtsProvider,
  TtsProviderType,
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

export interface StoredTtsHttpPreset {
  id: string;
  name: string;
  mode: TtsHttpPresetMode;
  baseUrl: string;
  model: string;
  voice: string;
  responseFormat: string;
  method: TtsHttpMethod;
  headersJson: string;
  bodyTemplate: string;
  timeoutMs: number;
}

export interface ReadStoredHttpPresetsResult {
  presets: TtsHttpPreset[];
  legacyApiKeys: Record<string, string>;
}

const HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT']);
const PRESET_MODES: ReadonlySet<string> = new Set(['openai', 'custom']);

let presetIdSeq = 0;
let settingsMemory: TtsSettings | null = null;
let presetsMemory: StoredTtsHttpPreset[] | null = null;
let providersMemory: StoredTtsProvider[] | null = null;
let breakpointsMemory: TtsBreakpoint[] | null = null;
const presetApiKeysMemory = new Map<string, string>();
const providerApiKeysMemory = new Map<string, string>();

function generatePresetId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return `preset_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      return `preset_${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  presetIdSeq += 1;
  return `preset_${Date.now().toString(36)}_${presetIdSeq.toString(36)}`;
}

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

function normalizeStoredHttpPreset(value: unknown): StoredTtsHttpPreset {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const mode: TtsHttpPresetMode = PRESET_MODES.has(String(source.mode))
    ? (source.mode as TtsHttpPresetMode)
    : 'openai';
  const rawMethod = String(source.method || 'POST').trim().toUpperCase();
  const method: TtsHttpMethod = HTTP_METHODS.has(rawMethod) ? (rawMethod as TtsHttpMethod) : 'POST';
  const id = typeof source.id === 'string' && source.id.trim()
    ? source.id.trim()
    : generatePresetId();

  return {
    id,
    name: typeof source.name === 'string' && source.name.trim() ? source.name.trim() : 'HTTP TTS',
    mode,
    baseUrl: typeof source.baseUrl === 'string' ? source.baseUrl.trim() : '',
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

function toStoredHttpPreset(preset: TtsHttpPreset): StoredTtsHttpPreset {
  return {
    id: preset.id,
    name: preset.name,
    mode: preset.mode,
    baseUrl: preset.baseUrl,
    model: preset.model,
    voice: preset.voice,
    responseFormat: preset.responseFormat,
    method: preset.method,
    headersJson: preset.headersJson,
    bodyTemplate: preset.bodyTemplate,
    timeoutMs: preset.timeoutMs
  };
}

export function createDefaultHttpPreset(overrides: Partial<TtsHttpPreset> = {}): TtsHttpPreset {
  const id = typeof overrides.id === 'string' && overrides.id.trim()
    ? overrides.id.trim()
    : generatePresetId();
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
  const stored = normalizeStoredHttpPreset(source);
  return {
    ...stored,
    apiKey: typeof source.apiKey === 'string' ? source.apiKey.trim() : ''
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

export function extractPresetApiKeys(list: TtsHttpPreset[]): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const item of list) {
    const id = item.id.trim();
    const key = item.apiKey.trim();
    if (id && key) keys[id] = key;
  }
  return keys;
}

export function syncPresetSessionApiKeys(
  list: TtsHttpPreset[],
  apiKeys: Record<string, string>
): void {
  const validIds = new Set(list.map(item => item.id));
  for (const id of Array.from(presetApiKeysMemory.keys())) {
    if (!validIds.has(id)) presetApiKeysMemory.delete(id);
  }
  for (const item of list) {
    const incoming = Object.prototype.hasOwnProperty.call(apiKeys, item.id)
      ? String(apiKeys[item.id] ?? '').trim()
      : item.apiKey.trim();
    if (incoming) presetApiKeysMemory.set(item.id, incoming);
    else presetApiKeysMemory.delete(item.id);
  }
}

export function hydrateTtsPresets(list: TtsHttpPreset[]): TtsHttpPreset[] {
  return list.map(item => ({
    ...toStoredHttpPreset(item),
    apiKey: presetApiKeysMemory.get(item.id) ?? ''
  }));
}

export function clearTtsHttpPresetApiKeysMemory(): void {
  presetApiKeysMemory.clear();
  presetsMemory = null;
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

export function renderHttpTtsRequest(
  preset: TtsHttpPreset,
  text: string,
  speed: number
): TtsRenderedHttpRequest {
  const normalized = normalizeHttpPreset(preset);
  const clampedSpeed = roundTo(clampNumber(speed, TTS_RATE_MIN, TTS_RATE_MAX, 1.0));
  const cleanText = String(text ?? '').trim();
  if (!cleanText) throw new Error('朗读文本为空');

  if (normalized.mode === 'openai') {
    const url = validateHttpUrl(resolveOpenAiSpeechUrl(normalized.baseUrl));
    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (normalized.apiKey) {
      headers.Authorization = `Bearer ${normalized.apiKey}`;
    }
    const payload = {
      model: normalized.model || 'gpt-4o-mini-tts',
      input: cleanText,
      voice: normalized.voice || 'alloy',
      response_format: normalized.responseFormat || 'mp3',
      speed: clampedSpeed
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

  // 自定义模板模式
  const tokens: Record<string, string> = {
    text: cleanText,
    text_urlencoded: encodeURIComponent(cleanText),
    voice: normalized.voice,
    speed: String(clampedSpeed),
    rate: String(clampedSpeed),
    model: normalized.model,
    format: normalized.responseFormat,
    apikey: normalized.apiKey
  };

  const rawUrlTemplate = normalized.baseUrl.trim();
  const speedInUrl = /\{\{\s*(?:speed|rate)\s*\}\}/i.test(rawUrlTemplate);
  const renderedUrl = validateHttpUrl(substituteTemplate(rawUrlTemplate, tokens, 'url'));

  const parsedHeaders = parseHeadersJson(normalized.headersJson);
  const headers: Record<string, string> = {};
  for (const [key, val] of Object.entries(parsedHeaders)) {
    headers[key] = substituteTemplate(val, tokens, 'raw');
  }
  if (normalized.apiKey && !hasHeaderCaseInsensitive(headers, 'authorization') && !/\{\{\s*apikey\s*\}\}/i.test(normalized.headersJson)) {
    headers.Authorization = `Bearer ${normalized.apiKey}`;
  }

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

function materializeHttpPresets(storedList: StoredTtsHttpPreset[]): TtsHttpPreset[] {
  return storedList.map(item => ({
    ...item,
    apiKey: presetApiKeysMemory.get(item.id) ?? ''
  }));
}

export function readStoredTtsHttpPresets(options: { stripLegacy?: boolean } = {}): ReadStoredHttpPresetsResult {
  if (presetsMemory) {
    return { presets: materializeHttpPresets(presetsMemory), legacyApiKeys: {} };
  }
  try {
    if (typeof localStorage === 'undefined') return { presets: [], legacyApiKeys: {} };
    const raw = localStorage.getItem(TTS_PRESETS_STORAGE_KEY);
    if (!raw) return { presets: [], legacyApiKeys: {} };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { presets: [], legacyApiKeys: {} };

    const seen = new Set<string>();
    const storedList: StoredTtsHttpPreset[] = [];
    const legacyApiKeys: Record<string, string> = {};
    let hasLegacyKeyField = false;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const stored = normalizeStoredHttpPreset(item);
      if (seen.has(stored.id)) continue;
      seen.add(stored.id);
      storedList.push(stored);

      const record = item as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, 'apiKey')) {
        hasLegacyKeyField = true;
        if (typeof record.apiKey === 'string') {
          const cleanKey = record.apiKey.trim();
          if (cleanKey) {
            legacyApiKeys[stored.id] = cleanKey;
            presetApiKeysMemory.set(stored.id, cleanKey);
          }
        }
      }
    }

    // 历史版本若在 localStorage 残留明文 apiKey 字段，读取入当前会话内存后立即剥离
    if (hasLegacyKeyField && options.stripLegacy !== false) {
      try {
        localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify(storedList));
      } catch {
        // 忽略配额或只读异常
      }
    }

    return {
      presets: materializeHttpPresets(storedList),
      legacyApiKeys
    };
  } catch {
    return { presets: [], legacyApiKeys: {} };
  }
}

export function stripStoredTtsHttpPresetSecrets(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(TTS_PRESETS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const seen = new Set<string>();
    const storedList: StoredTtsHttpPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const stored = normalizeStoredHttpPreset(item);
      if (seen.has(stored.id)) continue;
      seen.add(stored.id);
      storedList.push(stored);
    }
    localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify(storedList));
  } catch {
    // 忽略配额或格式异常
  }
}

export function readTtsHttpPresets(): TtsHttpPreset[] {
  return readStoredTtsHttpPresets({ stripLegacy: true }).presets;
}

export function writeTtsHttpPresets(list: TtsHttpPreset[]): TtsHttpPreset[] {
  const normalized = normalizeHttpPresets(list);
  const storedList: StoredTtsHttpPreset[] = [];
  const keepIds = new Set<string>();

  for (const item of normalized) {
    keepIds.add(item.id);
    if (item.apiKey) presetApiKeysMemory.set(item.id, item.apiKey);
    else presetApiKeysMemory.delete(item.id);
    storedList.push(toStoredHttpPreset(item));
  }
  for (const id of Array.from(presetApiKeysMemory.keys())) {
    if (!keepIds.has(id)) presetApiKeysMemory.delete(id);
  }

  presetsMemory = storedList;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify(storedList));
      presetsMemory = null;
    }
  } catch {
    // 忽略配额异常，保留当前会话内存态
  }
  return normalized.map(item => ({
    ...toStoredHttpPreset(item),
    apiKey: item.apiKey
  }));
}

export type StoredTtsProvider = Omit<TtsProvider, 'apiKey'>;
type StoredTtsProviderRecord = Partial<StoredTtsProvider> & { id: string };

export interface ReadStoredTtsProvidersResult {
  providers: unknown[] | null;
  legacyApiKeys: Record<string, string>;
}

// 显式白名单投影：严禁通过 rest 展开落盘，确保 apiKey 等敏感字段绝不写入 localStorage
function toStoredTtsProvider(provider: TtsProvider): StoredTtsProvider {
  return {
    id: provider.id,
    type: provider.type,
    name: provider.name,
    rate: provider.rate,
    pitch: provider.pitch,
    voiceId: provider.voiceId,
    baseUrl: provider.baseUrl,
    model: provider.model,
    voice: provider.voice,
    responseFormat: provider.responseFormat,
    groupId: provider.groupId,
    appId: provider.appId,
    cluster: provider.cluster,
    region: provider.region,
    refAudioPath: provider.refAudioPath,
    promptText: provider.promptText,
    promptLang: provider.promptLang,
    stylePrompt: provider.stylePrompt,
    consistentProsody: provider.consistentProsody,
    method: provider.method,
    headersJson: provider.headersJson,
    bodyTemplate: provider.bodyTemplate,
    timeoutMs: provider.timeoutMs
  };
}

function pickStoredTtsProviderRecord(
  record: Record<string, unknown>,
  id: string
): StoredTtsProviderRecord {
  const stored: StoredTtsProviderRecord = { id };
  if (typeof record.type === 'string') stored.type = record.type as TtsProviderType;
  if (typeof record.name === 'string') stored.name = record.name;
  if (record.rate !== undefined) {
    stored.rate = roundTo(clampNumber(record.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0));
  }
  if (record.pitch !== undefined) {
    stored.pitch = roundTo(clampNumber(record.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0));
  }
  if (typeof record.voiceId === 'string') stored.voiceId = record.voiceId;
  if (typeof record.baseUrl === 'string') stored.baseUrl = record.baseUrl;
  if (typeof record.model === 'string') stored.model = record.model;
  if (typeof record.voice === 'string') stored.voice = record.voice;
  if (typeof record.responseFormat === 'string') stored.responseFormat = record.responseFormat;
  if (typeof record.groupId === 'string') stored.groupId = record.groupId;
  if (typeof record.appId === 'string') stored.appId = record.appId;
  if (typeof record.cluster === 'string') stored.cluster = record.cluster;
  if (typeof record.region === 'string') stored.region = record.region;
  if (typeof record.refAudioPath === 'string') stored.refAudioPath = record.refAudioPath;
  if (typeof record.promptText === 'string') stored.promptText = record.promptText;
  if (typeof record.promptLang === 'string') stored.promptLang = record.promptLang;
  if (typeof record.stylePrompt === 'string') stored.stylePrompt = record.stylePrompt;
  if (typeof record.consistentProsody === 'boolean') stored.consistentProsody = record.consistentProsody;
  if (typeof record.method === 'string') stored.method = record.method as TtsHttpMethod;
  if (typeof record.headersJson === 'string') stored.headersJson = record.headersJson;
  if (typeof record.bodyTemplate === 'string') stored.bodyTemplate = record.bodyTemplate;
  if (record.timeoutMs !== undefined) {
    stored.timeoutMs = Math.round(
      clampNumber(record.timeoutMs, TTS_TIMEOUT_MIN_MS, TTS_TIMEOUT_MAX_MS, TTS_TIMEOUT_DEFAULT_MS)
    );
  }
  return stored;
}

function materializeStoredProviders(storedList: StoredTtsProviderRecord[]): unknown[] {
  return storedList.map(item => ({
    ...item,
    apiKey: providerApiKeysMemory.get(item.id) ?? ''
  }));
}

export function extractProviderApiKeys(list: TtsProvider[]): Record<string, string> {
  const keys: Record<string, string> = {};
  for (const item of list) {
    const id = item.id.trim();
    const key = item.apiKey.trim();
    if (id && key) keys[id] = key;
  }
  return keys;
}

export function syncProviderSessionApiKeys(
  list: TtsProvider[],
  apiKeys: Record<string, string>
): void {
  const validIds = new Set(list.map(item => item.id));
  for (const id of Array.from(providerApiKeysMemory.keys())) {
    if (!validIds.has(id)) providerApiKeysMemory.delete(id);
  }
  for (const item of list) {
    const incoming = Object.prototype.hasOwnProperty.call(apiKeys, item.id)
      ? String(apiKeys[item.id] ?? '').trim()
      : item.apiKey.trim();
    if (incoming) providerApiKeysMemory.set(item.id, incoming);
    else providerApiKeysMemory.delete(item.id);
  }
}

export function hydrateTtsProviders(list: TtsProvider[]): TtsProvider[] {
  return list.map(item => ({
    ...toStoredTtsProvider(item),
    apiKey: providerApiKeysMemory.get(item.id) ?? ''
  }));
}

export function clearTtsProviderApiKeysMemory(): void {
  providerApiKeysMemory.clear();
  providersMemory = null;
}

export function readStoredTtsProviders(options: { stripLegacy?: boolean } = {}): ReadStoredTtsProvidersResult {
  if (providersMemory) {
    return { providers: materializeStoredProviders(providersMemory), legacyApiKeys: {} };
  }
  try {
    if (typeof localStorage === 'undefined') return { providers: null, legacyApiKeys: {} };
    const raw = localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY);
    if (!raw) return { providers: null, legacyApiKeys: {} };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return { providers: null, legacyApiKeys: {} };

    const seen = new Set<string>();
    const storedList: StoredTtsProviderRecord[] = [];
    const legacyApiKeys: Record<string, string> = {};
    let hasLegacyKeyField = false;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      storedList.push(pickStoredTtsProviderRecord(record, id));

      if (Object.prototype.hasOwnProperty.call(record, 'apiKey')) {
        hasLegacyKeyField = true;
        if (typeof record.apiKey === 'string') {
          const cleanKey = record.apiKey.trim();
          if (cleanKey) {
            legacyApiKeys[id] = cleanKey;
            providerApiKeysMemory.set(id, cleanKey);
          }
        }
      }
    }

    // 历史版本若在 localStorage 残留明文 apiKey 字段，读入当前会话内存后立即剥离
    if (hasLegacyKeyField && options.stripLegacy !== false) {
      try {
        localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(storedList));
      } catch {
        // 忽略配额或只读异常
      }
    }

    return { providers: materializeStoredProviders(storedList), legacyApiKeys };
  } catch {
    return { providers: null, legacyApiKeys: {} };
  }
}

export function stripStoredTtsProviderSecrets(): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const seen = new Set<string>();
    const storedList: StoredTtsProviderRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      storedList.push(pickStoredTtsProviderRecord(record, id));
    }
    localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(storedList));
  } catch {
    // 忽略配额或格式异常
  }
}

export function writeTtsProviders(list: TtsProvider[]): TtsProvider[] {
  const storedList: StoredTtsProvider[] = [];
  const keepIds = new Set<string>();

  for (const item of list) {
    keepIds.add(item.id);
    const cleanKey = typeof item.apiKey === 'string' ? item.apiKey.trim() : '';
    if (cleanKey) providerApiKeysMemory.set(item.id, cleanKey);
    else providerApiKeysMemory.delete(item.id);
    storedList.push(toStoredTtsProvider(item));
  }
  for (const id of Array.from(providerApiKeysMemory.keys())) {
    if (!keepIds.has(id)) providerApiKeysMemory.delete(id);
  }

  providersMemory = storedList;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(storedList));
      providersMemory = null;
    }
  } catch {
    // 忽略配额异常，保留当前会话内存态
  }
  return list.map(item => ({
    ...toStoredTtsProvider(item),
    apiKey: typeof item.apiKey === 'string' ? item.apiKey.trim() : ''
  }));
}

export function upsertProviderInList(list: TtsProvider[], provider: TtsProvider): TtsProvider[] {
  const copy: TtsProvider = {
    ...toStoredTtsProvider(provider),
    apiKey: typeof provider.apiKey === 'string' ? provider.apiKey.trim() : ''
  };
  const idx = list.findIndex(item => item.id === copy.id);
  if (idx < 0) return [...list, copy];
  const next = list.slice();
  next[idx] = copy;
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
