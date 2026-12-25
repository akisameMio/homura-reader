/* ============================================================================
   HOMURA · 本地离线 TTS 模型目录、镜像校验与原生 IPC 封装
   ----------------------------------------------------------------------------
   管理桌面端 Kokoro-82M INT8（sherpa-onnx v1.12.23）与 Qwen3-TTS 0.6B GGUF
   （llama.cpp b13710 Sidecar）可选模型的目录元数据、音色/语种映射、HTTPS
   下载镜像前缀校验，以及与 src-tauri/src/tts_local.rs 的安全 IPC 通讯。
   严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { canUseNativeBridge } from './nativeRuntime.ts';
import { isAndroid } from './platform.ts';

export type LocalTtsModelId =
  | 'kokoro-zh-v1_1'
  | 'kokoro-multi-v1_0'
  | 'qwen3-tts-0_6b-base';

export type LocalTtsEngineKind = 'kokoro' | 'qwen3';
export type LocalTtsProviderType = 'local-kokoro' | 'local-qwen3';
export type LocalTtsImportTargetId =
  | 'auto'
  | 'runtime'
  | 'llama-runtime'
  | LocalTtsModelId;

export const LOCAL_TTS_MIRROR_STORAGE_KEY = 'homura_tts_local_mirror';
export const LOCAL_TTS_HF_MIRROR_STORAGE_KEY = 'homura_tts_local_hf_mirror';
export const LOCAL_TTS_PROGRESS_EVENT = 'tts-local-download-progress';

export interface LocalTtsVoiceOption {
  value: string;
  label: string;
  sub: string;
  lang: string;
}

export interface LocalTtsModelMeta {
  id: LocalTtsModelId;
  engine: LocalTtsEngineKind;
  providerType: LocalTtsProviderType;
  tierLabel: string;
  label: string;
  shortLabel: string;
  sub: string;
  tags: readonly string[];
  approxBytes: number;
  defaultVoice: string;
  hardwareNote?: string;
  voices: readonly LocalTtsVoiceOption[];
}

export interface LocalTtsModelStatus {
  id: string;
  supported: boolean;
  runtimeInstalled: boolean;
  installed: boolean;
  sizeBytes: number;
  approxBytes: number;
  fileName: string;
}

export interface LocalTtsStatus {
  supported: boolean;
  runtimeInstalled: boolean;
  runtimeSizeBytes: number;
  runtimeApproxBytes: number;
  runtimeVersion: string;
  runtimeFileName: string;
  llamaSupported: boolean;
  llamaRuntimeInstalled: boolean;
  llamaRuntimeSizeBytes: number;
  llamaRuntimeApproxBytes: number;
  llamaRuntimeVersion: string;
  llamaRuntimeFileName: string;
  loadedModelId: string | null;
  models: LocalTtsModelStatus[];
}

export interface LocalTtsRefAudioInfo {
  refId: string;
  fileName: string;
  sizeBytes: number;
}

export interface LocalTtsDownloadProgress {
  modelId: string;
  stage: 'downloading' | 'verifying' | 'extracting-runtime' | 'extracting' | 'done';
  downloadedBytes: number;
  totalBytes: number | null;
  fraction: number | null;
}

export const KOKORO_ZH_V1_1_VOICES: readonly LocalTtsVoiceOption[] = Object.freeze([
  { value: '3', label: '中文女声 · zf_001', sub: '默认 · 清晰自然', lang: 'zh' },
  { value: '4', label: '中文女声 · zf_002', sub: '柔和温润', lang: 'zh' },
  { value: '5', label: '中文女声 · zf_003', sub: '明快朗读', lang: 'zh' },
  { value: '6', label: '中文女声 · zf_004', sub: '沉稳叙事', lang: 'zh' },
  { value: '59', label: '中文男声 · zm_010', sub: '自然男声旁白', lang: 'zh' },
  { value: '60', label: '中文男声 · zm_011', sub: '稳重低音', lang: 'zh' },
  { value: '0', label: 'English · af_maple', sub: '美式女声', lang: 'en' },
  { value: '1', label: 'English · af_sol', sub: '美式女声', lang: 'en' },
  { value: '2', label: 'English · bf_vale', sub: '英式女声', lang: 'en' }
]);

export const KOKORO_MULTI_V1_0_VOICES: readonly LocalTtsVoiceOption[] = Object.freeze([
  { value: '37', label: '日本語女性 · jf_alpha', sub: '默认 · 清晰日语女声', lang: 'ja' },
  { value: '38', label: '日本語女性 · jf_gongitsune', sub: '故事旁白', lang: 'ja' },
  { value: '39', label: '日本語女性 · jf_nezumi', sub: '轻柔声线', lang: 'ja' },
  { value: '40', label: '日本語女性 · jf_tebukuro', sub: '温暖叙述', lang: 'ja' },
  { value: '41', label: '日本語男性 · jm_kumo', sub: '沉稳日语男声', lang: 'ja' },
  { value: '45', label: '中文女声 · zf_xiaobei', sub: '晓北', lang: 'zh' },
  { value: '47', label: '中文女声 · zf_xiaoxiao', sub: '晓晓', lang: 'zh' },
  { value: '48', label: '中文女声 · zf_xiaoyi', sub: '晓伊', lang: 'zh' },
  { value: '49', label: '中文男声 · zm_yunjian', sub: '云健', lang: 'zh' },
  { value: '50', label: '中文男声 · zm_yunxi', sub: '云希', lang: 'zh' },
  { value: '3', label: 'English · af_heart', sub: '美式女声', lang: 'en' },
  { value: '11', label: 'English · am_adam', sub: '美式男声', lang: 'en' }
]);

export const QWEN3_TTS_LANG_OPTIONS: readonly LocalTtsVoiceOption[] = Object.freeze([
  { value: 'auto', label: '自动识别语种', sub: '按文本自动检测中 / 日 / 韩 / 英', lang: '' },
  { value: 'zh', label: '中文', sub: 'Chinese', lang: 'zh' },
  { value: 'ja', label: '日本語', sub: 'Japanese', lang: 'ja' },
  { value: 'en', label: 'English', sub: 'English', lang: 'en' },
  { value: 'ko', label: '한국어', sub: 'Korean', lang: 'ko' },
  { value: 'de', label: 'Deutsch', sub: 'German', lang: 'de' },
  { value: 'fr', label: 'Français', sub: 'French', lang: 'fr' },
  { value: 'es', label: 'Español', sub: 'Spanish', lang: 'es' },
  { value: 'it', label: 'Italiano', sub: 'Italian', lang: 'it' },
  { value: 'pt', label: 'Português', sub: 'Portuguese', lang: 'pt' },
  { value: 'ru', label: 'Русский', sub: 'Russian', lang: 'ru' }
]);

const QWEN3_VALID_LANG_SET = new Set(
  QWEN3_TTS_LANG_OPTIONS.filter(item => item.value !== 'auto').map(item => item.value)
);

export const LOCAL_TTS_MODEL_CATALOG: readonly LocalTtsModelMeta[] = Object.freeze([
  {
    id: 'kokoro-zh-v1_1',
    engine: 'kokoro',
    providerType: 'local-kokoro',
    tierLabel: '轻量',
    label: 'Kokoro v1.1 中英主力',
    shortLabel: 'v1.1 中英',
    sub: '103 音色 · 中英混读顺滑',
    tags: ['中文', 'English', 'INT8'],
    approxBytes: 132 * 1024 * 1024,
    defaultVoice: '3',
    voices: KOKORO_ZH_V1_1_VOICES
  },
  {
    id: 'kokoro-multi-v1_0',
    engine: 'kokoro',
    providerType: 'local-kokoro',
    tierLabel: '轻量',
    label: 'Kokoro v1.0 多语 / 日语',
    shortLabel: 'v1.0 多语',
    sub: '53 音色 · 日语 / 中文 / 英语',
    tags: ['日本語', '中文', 'INT8'],
    approxBytes: 128 * 1024 * 1024,
    defaultVoice: '37',
    voices: KOKORO_MULTI_V1_0_VOICES
  },
  {
    id: 'qwen3-tts-0_6b-base',
    engine: 'qwen3',
    providerType: 'local-qwen3',
    tierLabel: '旗舰',
    label: 'Qwen3-TTS 0.6B 旗舰',
    shortLabel: 'Qwen3 0.6B',
    sub: '10 语种 · 3 秒参考音克隆',
    tags: ['中文', '日本語', 'English', '克隆'],
    approxBytes: 1_121_616_864,
    defaultVoice: 'auto',
    hardwareNote: '8 GB+ 内存',
    voices: QWEN3_TTS_LANG_OPTIONS
  }
]);

export function getLocalTtsModelMeta(modelId?: string | null): LocalTtsModelMeta {
  return LOCAL_TTS_MODEL_CATALOG.find(item => item.id === modelId) ?? LOCAL_TTS_MODEL_CATALOG[0];
}

export function getLocalKokoroVoices(modelId?: string | null): readonly LocalTtsVoiceOption[] {
  const meta = getLocalTtsModelMeta(modelId);
  return meta.engine === 'kokoro' ? meta.voices : KOKORO_ZH_V1_1_VOICES;
}

/** 根据显式选择或文本字符集推断 llama-server Qwen3-TTS 支持的语种代码。 */
export function resolveQwen3TtsLang(voice: string | undefined, text: string): string {
  const raw = String(voice ?? '').trim().toLowerCase();
  if (raw && raw !== 'auto' && QWEN3_VALID_LANG_SET.has(raw)) {
    return raw;
  }
  const sample = String(text ?? '');
  if (/[\u3040-\u309f\u30a0-\u30ff]/.test(sample)) return 'ja';
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(sample)) return 'ko';
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh';
  return 'en';
}

/** 将音色数字字符串或名称安全映射为 sherpa-onnx speaker_id。 */
export function resolveKokoroSpeakerId(modelId: string | undefined, voice: string | undefined): number {
  const meta = getLocalTtsModelMeta(modelId);
  const raw = String(voice ?? '').trim();
  if (/^\d+$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 102) return parsed;
  }
  if (raw) {
    const matched = meta.voices.find(opt => opt.value === raw || opt.label.includes(raw));
    if (matched && /^\d+$/.test(matched.value)) return Number.parseInt(matched.value, 10);
  }
  return /^\d+$/.test(meta.defaultVoice) ? Number.parseInt(meta.defaultVoice, 10) : 0;
}

/** 校验可选 HTTPS 镜像前缀；空串代表直连官方源。 */
export function validateLocalTtsMirrorUrl(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return { ok: true, value: '' };
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed) || trimmed.includes('..')) {
    return { ok: false, error: '镜像地址包含非法字符' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: '请填写以 https:// 开头的完整镜像前缀' };
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, error: '仅支持无凭据的 https:// 协议前缀' };
  }
  return { ok: true, value: trimmed.replace(/\/+$/, '') };
}

function readMirrorFromStorage(key: string): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(key) || '';
    const checked = validateLocalTtsMirrorUrl(raw);
    return checked.ok ? checked.value : '';
  } catch {
    return '';
  }
}

function writeMirrorToStorage(key: string, raw: string): string {
  const checked = validateLocalTtsMirrorUrl(raw);
  if (!checked.ok) throw new Error(checked.error);
  try {
    if (typeof localStorage !== 'undefined') {
      if (checked.value) localStorage.setItem(key, checked.value);
      else localStorage.removeItem(key);
    }
  } catch {
    // 忽略存储受限异常
  }
  return checked.value;
}

export function readLocalTtsMirrorUrl(): string {
  return readMirrorFromStorage(LOCAL_TTS_MIRROR_STORAGE_KEY);
}

export function writeLocalTtsMirrorUrl(raw: string): string {
  return writeMirrorToStorage(LOCAL_TTS_MIRROR_STORAGE_KEY, raw);
}

export function readLocalTtsHfMirrorUrl(): string {
  return readMirrorFromStorage(LOCAL_TTS_HF_MIRROR_STORAGE_KEY);
}

export function writeLocalTtsHfMirrorUrl(raw: string): string {
  return writeMirrorToStorage(LOCAL_TTS_HF_MIRROR_STORAGE_KEY, raw);
}

function getTauriBridge() {
  if (typeof window === 'undefined' || isAndroid || !canUseNativeBridge()) return null;
  const core = window.__TAURI__?.core;
  if (!core || typeof core.invoke !== 'function') return null;
  return {
    core,
    event: window.__TAURI__?.event
  };
}

export async function getLocalTtsStatus(): Promise<LocalTtsStatus> {
  const bridge = getTauriBridge();
  if (!bridge) {
    return {
      supported: false,
      runtimeInstalled: false,
      runtimeSizeBytes: 0,
      runtimeApproxBytes: 0,
      runtimeVersion: '',
      runtimeFileName: '',
      llamaSupported: false,
      llamaRuntimeInstalled: false,
      llamaRuntimeSizeBytes: 0,
      llamaRuntimeApproxBytes: 0,
      llamaRuntimeVersion: '',
      llamaRuntimeFileName: '',
      loadedModelId: null,
      models: []
    };
  }
  return bridge.core.invoke('tts_local_status') as Promise<LocalTtsStatus>;
}

export async function installLocalTtsModel(
  modelId: LocalTtsModelId,
  options: {
    mirrorUrl?: string;
    hfMirrorUrl?: string;
    onProgress?: (payload: LocalTtsDownloadProgress) => void;
  } = {}
): Promise<LocalTtsStatus> {
  const bridge = getTauriBridge();
  if (!bridge) throw new Error('当前环境不支持桌面端本地离线模型安装');

  let unlisten: (() => void) | null = null;
  try {
    if (options.onProgress && typeof bridge.event?.listen === 'function') {
      unlisten = await bridge.event.listen(
        LOCAL_TTS_PROGRESS_EVENT,
        (event: { payload?: LocalTtsDownloadProgress }) => {
          if (event?.payload) options.onProgress?.(event.payload);
        }
      );
    }
    return await bridge.core.invoke('tts_local_install', {
      modelId,
      mirrorUrl: options.mirrorUrl?.trim() || null,
      hfMirrorUrl: options.hfMirrorUrl?.trim() || null
    }) as LocalTtsStatus;
  } finally {
    if (typeof unlisten === 'function') unlisten();
  }
}

export async function cancelLocalTtsInstall(modelId?: string): Promise<void> {
  const bridge = getTauriBridge();
  if (!bridge) return;
  await bridge.core.invoke('tts_local_cancel', { modelId: modelId || null }).catch(() => {});
}

export async function uninstallLocalTtsModel(modelId: LocalTtsModelId): Promise<LocalTtsStatus> {
  const bridge = getTauriBridge();
  if (!bridge) throw new Error('当前环境不支持本地模型卸载');
  return bridge.core.invoke('tts_local_uninstall', { modelId }) as Promise<LocalTtsStatus>;
}

export async function importLocalTtsArchive(
  targetId: LocalTtsImportTargetId = 'auto',
  onProgress?: (payload: LocalTtsDownloadProgress) => void
): Promise<LocalTtsStatus> {
  const bridge = getTauriBridge();
  if (!bridge) throw new Error('当前环境不支持导入桌面离线包');

  let unlisten: (() => void) | null = null;
  try {
    if (onProgress && typeof bridge.event?.listen === 'function') {
      unlisten = await bridge.event.listen(
        LOCAL_TTS_PROGRESS_EVENT,
        (event: { payload?: LocalTtsDownloadProgress }) => {
          if (event?.payload) onProgress(event.payload);
        }
      );
    }
    return await bridge.core.invoke('tts_local_import_archive', { targetId }) as LocalTtsStatus;
  } finally {
    if (typeof unlisten === 'function') unlisten();
  }
}

export async function pickLocalTtsRefAudio(): Promise<LocalTtsRefAudioInfo | null> {
  const bridge = getTauriBridge();
  if (!bridge) throw new Error('当前环境不支持选择本地参考音频');
  return bridge.core.invoke('tts_local_pick_ref_audio') as Promise<LocalTtsRefAudioInfo | null>;
}

export async function synthesizeLocalTts(args: {
  modelId: string;
  text: string;
  speakerId?: number;
  speed?: number;
  lang?: string;
  refAudioId?: string;
  refAudioText?: string;
  seed?: number;
  temperature?: number;
}): Promise<{ audioBase64: string; contentType: string; sampleRate: number }> {
  const bridge = getTauriBridge();
  if (!bridge) {
    throw new Error('本地离线语音模型仅支持在桌面端 HOMURA 中运行');
  }
  return bridge.core.invoke('tts_local_synthesize', {
    args: {
      modelId: args.modelId,
      text: args.text,
      speakerId: args.speakerId,
      speed: args.speed,
      lang: args.lang,
      refAudioId: args.refAudioId,
      refAudioText: args.refAudioText,
      seed: args.seed,
      temperature: args.temperature
    }
  }) as Promise<{ audioBase64: string; contentType: string; sampleRate: number }>;
}

export async function unloadLocalTts(): Promise<void> {
  const bridge = getTauriBridge();
  if (!bridge) return;
  await bridge.core.invoke('tts_local_unload').catch(() => {});
}
