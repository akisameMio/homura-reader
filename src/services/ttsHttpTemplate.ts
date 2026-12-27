/* ============================================================================
   HOMURA · HTTP TTS 预设归一化与请求模板安全渲染（纯函数叶模块）
   ----------------------------------------------------------------------------
   仅负责旧版 HTTP 预设结构校验、白名单投影与请求模板渲染（URL 编码、JSON
   安全转义、协议白名单）。不接触 localStorage 或原生凭据库。
   严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import {
  TTS_RATE_MAX,
  TTS_RATE_MIN,
  TTS_TIMEOUT_DEFAULT_MS,
  TTS_TIMEOUT_MAX_MS,
  TTS_TIMEOUT_MIN_MS,
  clampNumber,
  roundTo
} from './ttsConstraints.ts';
import type {
  TtsHttpMethod,
  TtsHttpPreset,
  TtsHttpPresetMode,
  TtsRenderedHttpRequest
} from './ttsTypes.ts';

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

const HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT']);
const PRESET_MODES: ReadonlySet<string> = new Set(['openai', 'custom']);

let presetIdSeq = 0;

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

export function normalizeStoredHttpPreset(value: unknown): StoredTtsHttpPreset {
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

export function toStoredHttpPreset(preset: TtsHttpPreset): StoredTtsHttpPreset {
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
