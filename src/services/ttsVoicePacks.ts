/* ============================================================================
   HOMURA · 角色动态 TTS 音色包规范、解析与本地持久化
   ----------------------------------------------------------------------------
   管理标准角色音色包（.hvpack / .zip 内含 manifest.json 或本地推理服务
   /packs 动态发现）：
   - 仅保存音色包元数据与经严格校验的非敏感连接地址到 localStorage；
   - 强制流式限额解压与路径穿越校验（防 Zip 炸弹与 OOM）、图片魔数校验；
   - 外部导入的 .hvpack 仅允许本机回环地址（防恶意音色包 SSRF 与正文外泄），
     本地服务发现的音色包强制锁定同源；
   - 角色权重与参考音频均由用户自行导入或本地服务托管，绝不随源码分发；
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

export const MAX_VOICE_PACK_ARCHIVE_BYTES = 10 * 1024 * 1024;
export const MAX_VOICE_PACK_MANIFEST_BYTES = 256 * 1024;
export const MAX_VOICE_PACK_AVATAR_BYTES = 256 * 1024;
export const MAX_VOICE_PACK_ZIP_ENTRIES = 256;
export const MAX_VOICE_PACKS_COUNT = 64;

const MAX_AVATAR_DATA_URL_LEN = Math.ceil(MAX_VOICE_PACK_AVATAR_BYTES * 4 / 3) + 64;
const MAX_URL_LEN = 2048;
const MAX_PATH_LEN = 1024;
const MAX_TEXT_LEN = 2000;
const MAX_STYLES_PER_PACK = 32;
const MAX_TAGS_PER_PACK = 12;

const VALID_ENGINES: ReadonlySet<string> = new Set([
  'gpt-sovits',
  'openai-compat',
  'custom-http',
  'onnx'
]);

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const DATA_IMAGE_PREFIX_RE = /^data:image\/(png|jpeg|jpg|webp);base64,/i;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+=*$/;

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

function cleanStr(value: unknown, fallback = '', maxLen = MAX_TEXT_LEN): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function cleanSingleLine(value: unknown, fallback = '', maxLen = MAX_PATH_LEN): string {
  const s = cleanStr(value, fallback, maxLen);
  if (CONTROL_CHAR_RE.test(s)) return fallback;
  return s;
}

export function isLoopbackHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

export function sanitizeHttpUrl(rawUrl: unknown, fallback = 'http://127.0.0.1:9880/tts'): string {
  const text = cleanSingleLine(rawUrl, '', MAX_URL_LEN);
  if (!text) return fallback;
  try {
    const parsed = new URL(text);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return fallback;
    // 禁止 URL 内嵌账号密码凭据，避免明文凭据持久化或跨站泄露
    if (parsed.username || parsed.password) return fallback;
    return parsed.toString();
  } catch {
    return fallback;
  }
}

function sanitizeAvatarDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_AVATAR_DATA_URL_LEN) return '';
  const match = DATA_IMAGE_PREFIX_RE.exec(trimmed);
  if (!match) return '';
  const b64 = trimmed.slice(match[0].length);
  if (!b64 || !STRICT_BASE64_RE.test(b64)) return '';
  return trimmed;
}

function detectAllowedImageMime(bytes: Uint8Array): string | null {
  if (bytes.byteLength < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

function isSafeArchiveEntryPath(entryPath: string): boolean {
  if (!entryPath || entryPath.length > 512) return false;
  if (CONTROL_CHAR_RE.test(entryPath)) return false;
  if (entryPath.startsWith('/') || entryPath.startsWith('\\') || entryPath.includes('\\')) return false;
  if (/^[a-zA-Z]:/.test(entryPath)) return false;
  const segments = entryPath.split('/');
  return !segments.some(seg => seg === '..' || seg === '.');
}

interface JsZipStreamHelper {
  on(event: 'data', cb: (chunk: Uint8Array) => void): this;
  on(event: 'error', cb: (err: unknown) => void): this;
  on(event: 'end', cb: () => void): this;
  pause(): this;
  resume(): this;
}

type JsZipObjectWithInternal = JSZip.JSZipObject & {
  internalStream?: (type: 'uint8array') => JsZipStreamHelper;
  unsafeOriginalName?: string;
};

/** 按字节上限流式读取 ZIP 条目，防止 Zip 炸弹在检查前耗尽内存。 */
async function readZipEntryBounded(entry: JSZip.JSZipObject, maxBytes: number): Promise<Uint8Array> {
  const internal = entry as JsZipObjectWithInternal;
  if (typeof internal.internalStream !== 'function') {
    const data = await entry.async('uint8array');
    if (data.byteLength > maxBytes) {
      throw new Error(`音色包条目解压后超出安全大小限制（${Math.round(maxBytes / 1024)} KB）`);
    }
    return data;
  }
  const stream = internal.internalStream('uint8array');
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        stream.pause();
      } catch {
        // 忽略暂停异常
      }
      reject(err);
    };

    stream
      .on('data', (chunk: Uint8Array) => {
        if (settled) return;
        total += chunk.byteLength;
        if (total > maxBytes) {
          fail(new Error(`音色包条目解压后超出安全大小限制（${Math.round(maxBytes / 1024)} KB）`));
          return;
        }
        chunks.push(chunk);
      })
      .on('error', (err: unknown) => {
        fail(err instanceof Error ? err : new Error('音色包解压失败'));
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) {
          out.set(c, offset);
          offset += c.byteLength;
        }
        resolve(out);
      })
      .resume();
  });
}

function normalizeStyle(raw: unknown, index: number): TtsVoicePackStyle | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = cleanSingleLine(obj.id, '', 64) || `style_${index + 1}`;
  const label = cleanSingleLine(obj.label, '', 48) || cleanSingleLine(obj.name, '', 48) || id;
  const refAudioPath = cleanSingleLine(obj.refAudioPath ?? obj.ref_audio_path, '', MAX_PATH_LEN);
  const promptText = cleanStr(obj.promptText ?? obj.prompt_text, '', 500);
  const promptLang = cleanSingleLine(obj.promptLang ?? obj.prompt_lang, 'zh', 32) || 'zh';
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

  const rawEngine = cleanSingleLine(merged.engine, 'gpt-sovits', 32).toLowerCase();
  const engine: TtsVoicePackEngine = VALID_ENGINES.has(rawEngine)
    ? (rawEngine as TtsVoicePackEngine)
    : 'gpt-sovits';

  const id = cleanSingleLine(merged.id, '', 96) || generateVoicePackId();
  const character = cleanSingleLine(merged.character, '', 80) || cleanSingleLine(merged.name, '', 80) || '未命名角色';
  const name = cleanSingleLine(merged.name, '', 80) || character;
  const avatarText = (cleanSingleLine(merged.avatarText ?? merged.avatar_text, '', 8) || character.slice(0, 1) || '音').slice(0, 2);
  const avatarDataUrl = sanitizeAvatarDataUrl(merged.avatarDataUrl ?? merged.avatar_data_url);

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
    const topRef = cleanSingleLine(merged.refAudioPath ?? merged.ref_audio_path, '', MAX_PATH_LEN);
    const topPrompt = cleanStr(merged.promptText ?? merged.prompt_text, '', 500);
    const topPromptLang = cleanSingleLine(merged.promptLang ?? merged.prompt_lang, 'zh', 32);
    styles.push({
      id: 'default',
      label: '默认',
      refAudioPath: topRef,
      promptText: topPrompt,
      promptLang: topPromptLang
    });
  }

  const rawActiveStyle = cleanSingleLine(merged.activeStyleId ?? merged.active_style_id, '', 64);
  const activeStyleId = styles.some(s => s.id === rawActiveStyle) ? rawActiveStyle : styles[0].id;

  const rawTags = Array.isArray(merged.tags) ? merged.tags : [];
  const tags: string[] = [];
  for (const tag of rawTags) {
    const cleaned = cleanSingleLine(tag, '', 32);
    if (cleaned && !tags.includes(cleaned)) tags.push(cleaned);
    if (tags.length >= MAX_TAGS_PER_PACK) break;
  }

  const createdAt = Number(merged.createdAt);

  return {
    id,
    name,
    character,
    series: cleanSingleLine(merged.series, '', 120),
    description: cleanStr(merged.description, '', 400),
    engine,
    source: merged.source === 'local-server' ? 'local-server' : 'imported',
    baseUrl: sanitizeHttpUrl(merged.baseUrl ?? merged.base_url, 'http://127.0.0.1:9880/tts'),
    textLang: cleanSingleLine(merged.textLang ?? merged.text_lang, 'zh', 32) || 'zh',
    responseFormat: cleanSingleLine(merged.responseFormat ?? merged.response_format, 'wav', 24).toLowerCase() || 'wav',
    model: cleanSingleLine(merged.model, '', 120),
    voice: cleanSingleLine(merged.voice, '', 120),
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
    if (result.length >= MAX_VOICE_PACKS_COUNT) break;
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
  const raw = cleanSingleLine(baseUrl, 'http://127.0.0.1:9880/tts', MAX_URL_LEN);
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`本地语音服务地址无效：${raw}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('本地语音服务地址仅支持 http:// 或 https://');
  }
  if (parsed.username || parsed.password) {
    throw new Error('本地语音服务地址不支持内嵌凭据');
  }
  parsed.pathname = '/packs';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
}

export function resolveTtsEndpointFromServerUrl(baseUrl: string): string {
  const raw = cleanSingleLine(baseUrl, 'http://127.0.0.1:9880/tts', MAX_URL_LEN);
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
      return 'http://127.0.0.1:9880/tts';
    }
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

/** 仅保留与 discovered server 同源的 URL，防止受感染节点诱导跨源发包。 */
function enforceSameOriginOrFallback(candidate: unknown, serverTtsUrl: string): string {
  const clean = sanitizeHttpUrl(candidate, '');
  if (!clean) return serverTtsUrl;
  try {
    const candUrl = new URL(clean);
    const serverUrl = new URL(serverTtsUrl);
    if (candUrl.origin === serverUrl.origin) {
      return candUrl.toString();
    }
  } catch {
    // 非法 URL 一律回落同源默认地址
  }
  return serverTtsUrl;
}

export function parseServerVoicePacksResponse(
  jsonText: string,
  serverBaseUrl: string
): TtsVoicePack[] {
  if (jsonText.length > MAX_VOICE_PACK_MANIFEST_BYTES * 2) {
    throw new Error('本地音色列表响应超过大小上限');
  }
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
        baseUrl: enforceSameOriginOrFallback(obj.baseUrl ?? obj.base_url, ttsUrl)
      };
    })
  );
}

export function parseVoicePackManifestJson(
  jsonText: string,
  fallbackBaseUrl = 'http://127.0.0.1:9880/tts'
): TtsVoicePack {
  if (jsonText.length > MAX_VOICE_PACK_MANIFEST_BYTES) {
    throw new Error('音色包 manifest.json 超过 256 KB 上限');
  }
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
  const name = cleanSingleLine(obj.name, '', 80) || cleanSingleLine(obj.character, '', 80);
  if (!name) {
    throw new Error('音色包缺少角色名称（name / character）');
  }

  // 外部导入的音色包仅信任本机回环地址，禁止将朗读正文静默发往未知远端主机（防 SSRF / 数据外泄）
  const safeFallback = resolveTtsEndpointFromServerUrl(
    isLoopbackHttpUrl(fallbackBaseUrl) ? fallbackBaseUrl : 'http://127.0.0.1:9880/tts'
  );
  const declaredUrl = sanitizeHttpUrl(obj.baseUrl ?? obj.base_url, '');
  const resolvedBaseUrl = declaredUrl && isLoopbackHttpUrl(declaredUrl)
    ? declaredUrl
    : safeFallback;

  return normalizeVoicePack(obj, {
    source: 'imported',
    baseUrl: resolvedBaseUrl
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

/** 解析 .hvpack / .zip 角色音色包（或独立 manifest.json），带流式限额与路径安全校验。 */
export async function parseVoicePackArchive(
  bytes: ArrayBuffer | Uint8Array,
  fileName = '',
  fallbackBaseUrl = 'http://127.0.0.1:9880/tts'
): Promise<TtsVoicePack> {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (view.byteLength === 0) {
    throw new Error('音色包文件为空');
  }
  if (view.byteLength > MAX_VOICE_PACK_ARCHIVE_BYTES) {
    throw new Error('音色包文件超过 10 MB 上限');
  }

  // 直接导入 JSON 清单
  if (fileName.toLowerCase().endsWith('.json') || view[0] === 0x7b) {
    if (view.byteLength > MAX_VOICE_PACK_MANIFEST_BYTES) {
      throw new Error('音色包清单超过 256 KB 上限');
    }
    const text = new TextDecoder('utf-8').decode(view);
    return parseVoicePackManifestJson(text, fallbackBaseUrl);
  }

  const zip = await JSZip.loadAsync(view);
  const entryNames = Object.keys(zip.files);
  if (entryNames.length > MAX_VOICE_PACK_ZIP_ENTRIES) {
    throw new Error('音色包内文件数量超过安全上限');
  }

  let manifestEntry: JSZip.JSZipObject | null = null;
  for (const key of entryNames) {
    const entry = zip.files[key] as JsZipObjectWithInternal;
    if (entry.dir) continue;
    const rawName = entry.unsafeOriginalName ?? key;
    if (!isSafeArchiveEntryPath(key) || !isSafeArchiveEntryPath(rawName)) continue;
    if (key === 'manifest.json' || /(?:^|\/)manifest\.json$/i.test(key)) {
      manifestEntry = entry;
      if (key === 'manifest.json') break;
    }
  }
  if (!manifestEntry) {
    throw new Error('音色包中未找到合法的 manifest.json');
  }

  const manifestBytes = await readZipEntryBounded(manifestEntry, MAX_VOICE_PACK_MANIFEST_BYTES);
  const manifestText = new TextDecoder('utf-8').decode(manifestBytes);
  const pack = parseVoicePackManifestJson(manifestText, fallbackBaseUrl);

  // 若包内附带头像图片（<= 256 KB 且通过图片魔数校验）则提取为内联 Data URL
  if (!pack.avatarDataUrl) {
    const avatarEntryName = entryNames.find(key => {
      const entry = zip.files[key] as JsZipObjectWithInternal;
      const rawName = entry.unsafeOriginalName ?? key;
      return !entry.dir
        && isSafeArchiveEntryPath(key)
        && isSafeArchiveEntryPath(rawName)
        && /(?:^|\/)avatar\.(?:png|jpe?g|webp)$/i.test(key);
    });
    if (avatarEntryName) {
      try {
        const imgBytes = await readZipEntryBounded(zip.files[avatarEntryName], MAX_VOICE_PACK_AVATAR_BYTES);
        const verifiedMime = detectAllowedImageMime(imgBytes);
        if (verifiedMime) {
          return normalizeVoicePack(pack, {
            avatarDataUrl: `data:${verifiedMime};base64,${bytesToBase64(imgBytes)}`
          });
        }
      } catch {
        // 头像超限或损坏不影响音色包本体导入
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
      baseUrl: sanitizeHttpUrl(pack.baseUrl),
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
      baseUrl: sanitizeHttpUrl(pack.baseUrl),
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
  if (idx < 0) return [...list, normalized].slice(-MAX_VOICE_PACKS_COUNT);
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
    return cleanSingleLine(localStorage.getItem(TTS_ACTIVE_VOICE_PACK_STORAGE_KEY), '', 96);
  } catch {
    return '';
  }
}

export function writeActiveVoicePackId(id: string): string {
  const cleaned = cleanSingleLine(id, '', 96);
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
