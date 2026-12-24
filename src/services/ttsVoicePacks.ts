/* ============================================================================
   HOMURA · 角色动态 TTS 音色包规范、解析与本地持久化
   ----------------------------------------------------------------------------
   管理标准角色音色包（.hvpack / .zip 内含 manifest.json 或本地推理服务
   /packs 动态发现）：
   - 仅保存音色包元数据与非敏感连接地址到 localStorage（显式白名单投影）；
   - 角色权重与参考音频均由用户自行导入或本地服务托管，绝不随阅读器源码分发；
   - 纯函数化实现，严禁引入 vue / pinia。
   ========================================================================== */

import JSZip from 'jszip';
import { createDefaultProvider } from './ttsProviders.ts';
import type {
  TtsProvider,
  TtsVoicePack,
  TtsVoicePackEngine,
  TtsVoicePackStyle
} from './ttsTypes.ts';

export const TTS_VOICE_PACKS_STORAGE_KEY = 'homura_tts_voice_packs';
export const TTS_ACTIVE_VOICE_PACK_STORAGE_KEY = 'homura_tts_active_voice_pack';

const VALID_ENGINES: ReadonlySet<string> = new Set([
  'gpt-sovits',
  'openai-compat',
  'custom-http',
  'onnx'
]);

const MAX_AVATAR_BYTES = 256 * 1024;
const MAX_STYLES_PER_PACK = 32;
const MAX_TAGS_PER_PACK = 12;

let packsMemory: TtsVoicePack[] | null = null;
let activePackIdMemory: string | null = null;

function generateVoicePackId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return `vpack_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      return `vpack_${Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return `vpack_${Date.now().toString(36)}`;
}

function cleanStr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback;
}

function normalizeStyle(raw: unknown, index: number): TtsVoicePackStyle | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = cleanStr(obj.id) || `style_${index + 1}`;
  const label = cleanStr(obj.label) || cleanStr(obj.name) || id;
  const refAudioPath = cleanStr(obj.refAudioPath ?? obj.ref_audio_path);
  const promptText = typeof (obj.promptText ?? obj.prompt_text) === 'string'
    ? String(obj.promptText ?? obj.prompt_text).trim()
    : '';
  const promptLang = cleanStr(obj.promptLang ?? obj.prompt_lang, 'zh') || 'zh';
  const rawSpeed = Number(obj.speedFactor ?? obj.speed_factor);
  const speedFactor = Number.isFinite(rawSpeed) && rawSpeed >= 0.5 && rawSpeed <= 3.0
    ? Math.round(rawSpeed * 100) / 100
    : undefined;

  return {
    id,
    label,
    refAudioPath,
    promptText,
    promptLang,
    ...(speedFactor !== undefined ? { speedFactor } : {})
  };
}

export function normalizeVoicePack(
  raw: unknown,
  overrides: Partial<TtsVoicePack> = {}
): TtsVoicePack {
  const source = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const merged = { ...source, ...overrides } as Record<string, unknown>;

  const rawEngine = cleanStr(merged.engine, 'gpt-sovits').toLowerCase();
  const engine: TtsVoicePackEngine = VALID_ENGINES.has(rawEngine)
    ? (rawEngine as TtsVoicePackEngine)
    : 'gpt-sovits';

  const id = cleanStr(merged.id) || generateVoicePackId();
  const character = cleanStr(merged.character) || cleanStr(merged.name) || '未命名角色';
  const name = cleanStr(merged.name) || character;
  const avatarText = (cleanStr(merged.avatarText ?? merged.avatar_text) || character.slice(0, 1) || '音').slice(0, 2);

  const rawAvatarUrl = cleanStr(merged.avatarDataUrl ?? merged.avatar_data_url);
  const avatarDataUrl = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(rawAvatarUrl)
    ? rawAvatarUrl
    : '';

  const styles: TtsVoicePackStyle[] = [];
  const seenStyleIds = new Set<string>();
  const rawStyles = Array.isArray(merged.styles) ? merged.styles : [];
  for (let i = 0; i < rawStyles.length && styles.length < MAX_STYLES_PER_PACK; i++) {
    const style = normalizeStyle(rawStyles[i], i);
    if (!style || seenStyleIds.has(style.id)) continue;
    seenStyleIds.add(style.id);
    styles.push(style);
  }

  // 兼容仅填写顶层 refAudioPath 的精简 manifest
  if (styles.length === 0) {
    const topRef = cleanStr(merged.refAudioPath ?? merged.ref_audio_path);
    const topPrompt = cleanStr(merged.promptText ?? merged.prompt_text);
    const topPromptLang = cleanStr(merged.promptLang ?? merged.prompt_lang, 'zh');
    styles.push({
      id: 'default',
      label: '默认',
      refAudioPath: topRef,
      promptText: topPrompt,
      promptLang: topPromptLang
    });
  }

  const rawActiveStyle = cleanStr(merged.activeStyleId ?? merged.active_style_id);
  const activeStyleId = styles.some(s => s.id === rawActiveStyle) ? rawActiveStyle : styles[0].id;

  const rawTags = Array.isArray(merged.tags) ? merged.tags : [];
  const tags: string[] = [];
  for (const tag of rawTags) {
    const cleaned = cleanStr(tag);
    if (cleaned && !tags.includes(cleaned)) tags.push(cleaned);
    if (tags.length >= MAX_TAGS_PER_PACK) break;
  }

  const createdAt = Number(merged.createdAt);

  return {
    id,
    name,
    character,
    series: cleanStr(merged.series),
    description: cleanStr(merged.description),
    engine,
    source: merged.source === 'local-server' ? 'local-server' : 'imported',
    baseUrl: cleanStr(merged.baseUrl ?? merged.base_url, 'http://127.0.0.1:9880/tts'),
    textLang: cleanStr(merged.textLang ?? merged.text_lang, 'zh') || 'zh',
    responseFormat: cleanStr(merged.responseFormat ?? merged.response_format, 'wav') || 'wav',
    model: cleanStr(merged.model),
    voice: cleanStr(merged.voice),
    avatarText,
    avatarDataUrl,
    tags,
    styles,
    activeStyleId,
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? Math.floor(createdAt) : Date.now()
  };
}

export function normalizeVoicePacks(value: unknown): TtsVoicePack[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: TtsVoicePack[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const pack = normalizeVoicePack(item);
    if (seen.has(pack.id)) continue;
    seen.add(pack.id);
    result.push(pack);
  }
  return result;
}

export function resolveActiveVoicePackStyle(pack: TtsVoicePack): TtsVoicePackStyle {
  return pack.styles.find(s => s.id === pack.activeStyleId) ?? pack.styles[0] ?? {
    id: 'default',
    label: '默认',
    refAudioPath: '',
    promptText: '',
    promptLang: 'zh'
  };
}

export function resolveVoicePackDiscoveryUrl(baseUrl: string): string {
  const raw = cleanStr(baseUrl, 'http://127.0.0.1:9880/tts');
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`本地语音服务地址无效：${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('本地语音服务地址仅支持 http:// 或 https://');
  }
  parsed.pathname = '/packs';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function resolveTtsEndpointFromServerUrl(baseUrl: string): string {
  const raw = cleanStr(baseUrl, 'http://127.0.0.1:9880/tts');
  try {
    const parsed = new URL(raw);
    if (!parsed.pathname || parsed.pathname === '/' || /\/(?:packs|voices|health)$/i.test(parsed.pathname)) {
      parsed.pathname = '/tts';
    }
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return 'http://127.0.0.1:9880/tts';
  }
}

export function parseServerVoicePacksResponse(
  jsonText: string,
  serverBaseUrl: string
): TtsVoicePack[] {
  const parsed: unknown = JSON.parse(jsonText);
  const ttsUrl = resolveTtsEndpointFromServerUrl(serverBaseUrl);
  const rawList = Array.isArray(parsed)
    ? parsed
    : (parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).packs))
      ? (parsed as Record<string, unknown>).packs as unknown[]
      : [];

  return normalizeVoicePacks(
    rawList.map(item => {
      if (!item || typeof item !== 'object') return item;
      const obj = item as Record<string, unknown>;
      return {
        ...obj,
        source: 'local-server',
        baseUrl: cleanStr(obj.baseUrl ?? obj.base_url) || ttsUrl
      };
    })
  );
}

export function parseVoicePackManifestJson(
  jsonText: string,
  fallbackBaseUrl = 'http://127.0.0.1:9880/tts'
): TtsVoicePack {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('音色包 manifest.json 格式无效');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('音色包清单必须为 JSON 对象');
  }
  const obj = parsed as Record<string, unknown>;
  const name = cleanStr(obj.name) || cleanStr(obj.character);
  if (!name) {
    throw new Error('音色包缺少角色名称（name / character）');
  }
  return normalizeVoicePack(obj, {
    source: 'imported',
    baseUrl: cleanStr(obj.baseUrl ?? obj.base_url) || resolveTtsEndpointFromServerUrl(fallbackBaseUrl)
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function extToImageMime(fileName: string): string {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/jpeg';
}

/** 解析 .hvpack / .zip 角色音色包（或独立 manifest.json）。 */
export async function parseVoicePackArchive(
  bytes: ArrayBuffer | Uint8Array,
  fileName = '',
  fallbackBaseUrl = 'http://127.0.0.1:9880/tts'
): Promise<TtsVoicePack> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength === 0) {
    throw new Error('音色包文件为空');
  }

  // 直接导入 JSON 清单
  if (fileName.toLowerCase().endsWith('.json') || view[0] === 0x7b) {
    const text = new TextDecoder('utf-8').decode(view);
    return parseVoicePackManifestJson(text, fallbackBaseUrl);
  }

  const zip = await JSZip.loadAsync(view);
  let manifestEntry: JSZip.JSZipObject | null = zip.file('manifest.json');
  if (!manifestEntry) {
    for (const key of Object.keys(zip.files)) {
      if (/(?:^|\/)manifest\.json$/i.test(key) && !zip.files[key].dir) {
        manifestEntry = zip.files[key];
        break;
      }
    }
  }
  if (!manifestEntry) {
    throw new Error('音色包中未找到 manifest.json');
  }

  const manifestText = await manifestEntry.async('string');
  const pack = parseVoicePackManifestJson(manifestText, fallbackBaseUrl);

  // 若包内附带头像图片（<= 256 KB）则提取为内联 Data URL
  if (!pack.avatarDataUrl) {
    const avatarEntry = Object.keys(zip.files).find(key => (
      !zip.files[key].dir && /(?:^|\/)avatar\.(?:png|jpe?g|webp)$/i.test(key)
    ));
    if (avatarEntry) {
      const imgBytes = await zip.files[avatarEntry].async('uint8array');
      if (imgBytes.byteLength > 0 && imgBytes.byteLength <= MAX_AVATAR_BYTES) {
        const mime = extToImageMime(avatarEntry);
        return normalizeVoicePack(pack, {
          avatarDataUrl: `data:${mime};base64,${bytesToBase64(imgBytes)}`
        });
      }
    }
  }

  return pack;
}

/** 将角色音色包及其当前情感风格转换为可直接播放的 TtsProvider 配置。 */
export function voicePackToProvider(
  pack: TtsVoicePack,
  options: { existingProvider?: TtsProvider | null; rate?: number } = {}
): TtsProvider {
  const style = resolveActiveVoicePackStyle(pack);
  const existing = options.existingProvider;
  const providerId = existing?.id || `provider_vpack_${pack.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 36)}`;
  const rate = options.rate ?? style.speedFactor ?? existing?.rate ?? 1.0;
  const displayName = style.label && style.label !== '默认'
    ? `${pack.character} · ${style.label}`
    : pack.name;

  if (pack.engine === 'openai-compat') {
    return createDefaultProvider('openai', {
      id: providerId,
      name: displayName,
      baseUrl: pack.baseUrl,
      apiKey: existing?.apiKey ?? '',
      model: pack.model || 'tts-1',
      voice: pack.voice || pack.character,
      responseFormat: pack.responseFormat || 'wav',
      rate
    });
  }

  if (pack.engine === 'custom-http') {
    return createDefaultProvider('custom', {
      id: providerId,
      name: displayName,
      baseUrl: pack.baseUrl,
      apiKey: existing?.apiKey ?? '',
      voice: pack.voice || pack.character,
      responseFormat: pack.responseFormat || 'wav',
      rate
    });
  }

  // gpt-sovits（以及未来桌面 ONNX 本地桥接均走同一标准化本地参数）
  return createDefaultProvider('gpt-sovits', {
    id: providerId,
    name: displayName,
    baseUrl: resolveTtsEndpointFromServerUrl(pack.baseUrl),
    voice: pack.textLang || 'zh',
    refAudioPath: style.refAudioPath,
    promptText: style.promptText,
    promptLang: style.promptLang || 'zh',
    responseFormat: pack.responseFormat || 'wav',
    rate
  });
}

export function upsertVoicePackInList(list: TtsVoicePack[], pack: TtsVoicePack): TtsVoicePack[] {
  const normalized = normalizeVoicePack(pack);
  const idx = list.findIndex(item => item.id === normalized.id);
  if (idx < 0) return [...list, normalized];
  const next = list.slice();
  // 保留用户此前在同 ID 包上选中的风格
  const prevStyle = next[idx].activeStyleId;
  const keepStyle = normalized.styles.some(s => s.id === prevStyle) ? prevStyle : normalized.activeStyleId;
  next[idx] = { ...normalized, activeStyleId: keepStyle };
  return next;
}

export function mergeDiscoveredVoicePacks(
  existing: TtsVoicePack[],
  discovered: TtsVoicePack[]
): TtsVoicePack[] {
  let result = existing.slice();
  for (const pack of discovered) {
    result = upsertVoicePackInList(result, pack);
  }
  return result;
}

export function removeVoicePackFromList(list: TtsVoicePack[], id: string): TtsVoicePack[] {
  return list.filter(item => item.id !== id);
}

export function readTtsVoicePacks(): TtsVoicePack[] {
  if (packsMemory) return packsMemory.slice();
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(TTS_VOICE_PACKS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeVoicePacks(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function writeTtsVoicePacks(list: TtsVoicePack[]): TtsVoicePack[] {
  const normalized = normalizeVoicePacks(list);
  packsMemory = normalized;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TTS_VOICE_PACKS_STORAGE_KEY, JSON.stringify(normalized));
      packsMemory = null;
    }
  } catch {
    // 忽略配额或隐私模式异常
  }
  return normalized.slice();
}

export function readActiveVoicePackId(): string {
  if (activePackIdMemory !== null) return activePackIdMemory;
  try {
    if (typeof localStorage === 'undefined') return '';
    return cleanStr(localStorage.getItem(TTS_ACTIVE_VOICE_PACK_STORAGE_KEY));
  } catch {
    return '';
  }
}

export function writeActiveVoicePackId(id: string): string {
  const cleaned = cleanStr(id);
  activePackIdMemory = cleaned;
  try {
    if (typeof localStorage !== 'undefined') {
      if (cleaned) localStorage.setItem(TTS_ACTIVE_VOICE_PACK_STORAGE_KEY, cleaned);
      else localStorage.removeItem(TTS_ACTIVE_VOICE_PACK_STORAGE_KEY);
      activePackIdMemory = null;
    }
  } catch {
    // 忽略配额异常
  }
  return cleaned;
}

export function clearTtsVoicePacksMemory(): void {
  packsMemory = null;
  activePackIdMemory = null;
}
