/* ============================================================================
   HOMURA · TTS 提供商目录、多协议请求构建与音频响应解码
   ----------------------------------------------------------------------------
   统一管理 14 种内置 TTS 提供商（System TTS + 免费在线/高额免费官方/本地自托管
   + 主流云端协议 + 自定义 HTTP）的元数据、归一化、旧配置无痛迁移、请求渲染、
   在线音色拉取与响应音频解码。严禁实现伪造浏览器身份或绕过服务端校验的接口。
   保持纯函数化以便 Node 单测，严禁引入 vue / pinia。
   ========================================================================== */

import {
  KOKORO_ZH_V1_1_VOICES,
  LOCAL_TTS_MODEL_CATALOG,
  QWEN3_TTS_LANG_OPTIONS,
  getLocalKokoroVoices,
  getLocalTtsModelMeta
} from './ttsLocalModels.ts';
import {
  TTS_PITCH_MAX,
  TTS_PITCH_MIN,
  TTS_RATE_MAX,
  TTS_RATE_MIN,
  TTS_TIMEOUT_DEFAULT_MS,
  TTS_TIMEOUT_MAX_MS,
  TTS_TIMEOUT_MIN_MS,
  clampNumber
} from './ttsConstraints.ts';
import { renderHttpTtsRequest } from './ttsHttpTemplate.ts';
import type {
  TtsChunkRoleSpan,
  TtsChunkSpeechMix,
  TtsHttpMethod,
  TtsHttpPreset,
  TtsHttpResponseMode,
  TtsProvider,
  TtsProviderRequestContext,
  TtsProviderType,
  TtsRenderedHttpRequest,
  TtsSettings,
  TtsVoiceInfo
} from './ttsTypes.ts';

export const DEFAULT_SYSTEM_PROVIDER_ID = 'provider_system_default';
export const DEFAULT_TTS_SEED = 42;
export const DEFAULT_AUDIOBOOK_STYLE_PROMPT_ZH = '你是专业有声书演播员。旁白叙述保持沉稳自然、前后声线与语速连贯一致；遇到引号「」『』“”内的角色对话时，结合上下文自然切入说话人的口吻、停顿与情绪张力，与旁白明显区分；以破折号开头的内心独白或讯息带轻柔内省感；对话结束后平滑回归旁白。';
export const DEFAULT_AUDIOBOOK_STYLE_PROMPT_EN = 'Perform as a skilled audiobook narrator: keep narration steady, natural, and consistent in voice and pace; shift naturally into expressive, conversational delivery for quoted dialogue based on context; read dashed inner monologues softly and reflectively; return smoothly to narration afterward.';

const AZURE_CHAT_STYLE_VOICE_SUFFIXES = [
  'XiaoxiaoNeural',
  'YunxiNeural',
  'XiaoyiNeural',
  'YunjianNeural',
  'JennyNeural',
  'AriaNeural'
];

function buildMimoUserPrompt(
  userStyle: string,
  consistentProsody: boolean,
  context?: TtsProviderRequestContext,
  options?: { isDesign?: boolean }
): string {
  const isDesign = options?.isDesign === true;
  const hasContext = Boolean(context?.speechMix || context?.previousText?.trim());
  if (userStyle && (!hasContext || !consistentProsody)) return userStyle;
  if (!userStyle && !consistentProsody) return '';

  const parts: string[] = [];
  parts.push(userStyle || DEFAULT_AUDIOBOOK_STYLE_PROMPT_ZH);

  if (isDesign && consistentProsody && hasContext) {
    parts.push('请在保持上述设定声线稳定的前提下演播：旁白沉稳连贯，引号内角色对话结合语境自然演绎说话语气，破折号独白轻柔内省。');
  }

  if (consistentProsody && context?.speechMix) {
    if (context.speechMix === 'dialogue') {
      parts.push('本段为角色对话，请用鲜活自然的说话口吻演绎，体现停顿与情绪张力。');
    } else if (context.speechMix === 'mixed') {
      parts.push('本段包含旁白与对话交替，请在旁白保持沉稳、在引号台词处明显切换为生动自然的说话口吻。');
    } else if (context.speechMix === 'monologue') {
      parts.push('本段为内心独白或讯息，请以贴近思绪的轻柔内省语气朗读。');
    }
  }

  if (consistentProsody && context?.previousText?.trim()) {
    const rawPrev = context.previousText.trim();
    const snippet = rawPrev.length > 120 ? rawPrev.slice(rawPrev.length - 120).trimStart() : rawPrev;
    parts.push(`上文语境（仅供衔接情绪与语气，切勿朗读）：${snippet}`);
  }

  return parts.join('\n');
}

function buildOpenAiInstructions(
  userStyle: string,
  consistentProsody: boolean,
  supportsInstructions: boolean,
  context?: TtsProviderRequestContext
): string {
  if (!userStyle && !(consistentProsody && supportsInstructions)) return '';
  const parts: string[] = [userStyle || DEFAULT_AUDIOBOOK_STYLE_PROMPT_EN];
  if (consistentProsody && context?.speechMix) {
    if (context.speechMix === 'dialogue') {
      parts.push('This passage is spoken dialogue; deliver it naturally and expressively.');
    } else if (context.speechMix === 'mixed') {
      parts.push('This passage alternates narration and dialogue; clearly distinguish steady narration from expressive quoted lines.');
    } else if (context.speechMix === 'monologue') {
      parts.push('This passage is inner monologue; read softly and reflectively.');
    }
  }
  return parts.join(' ');
}

function buildGeminiInlineStyle(
  userStyle: string,
  consistentProsody: boolean,
  context?: TtsProviderRequestContext
): string {
  if (userStyle) return userStyle;
  if (!consistentProsody) return '';
  if (context?.speechMix === 'dialogue') return '以鲜活自然的说话口吻演绎以下台词';
  if (context?.speechMix === 'mixed') return '以有声书方式朗读，旁白沉稳，引号对话自然入戏并拉开层次';
  if (context?.speechMix === 'monologue') return '以轻柔内省的语气朗读以下独白';
  return '以沉稳自然的有声书旁白语气朗读';
}

function resolveElevenLabsStability(speechMix?: TtsChunkSpeechMix): number {
  if (speechMix === 'dialogue') return 0.45;
  if (speechMix === 'monologue') return 0.58;
  if (speechMix === 'mixed') return 0.55;
  return 0.72;
}

/** 按跨段一致性与句段角色计算 Qwen3-TTS 本地采样参数。 */
export function resolveQwen3SamplingParams(
  consistentProsody: boolean,
  speechMix?: TtsChunkSpeechMix
): { seed: number; temperature: number } {
  if (!consistentProsody) {
    return { seed: -1, temperature: 0.8 };
  }
  if (speechMix === 'dialogue') return { seed: DEFAULT_TTS_SEED, temperature: 0.8 };
  if (speechMix === 'mixed') return { seed: DEFAULT_TTS_SEED, temperature: 0.74 };
  if (speechMix === 'monologue') return { seed: DEFAULT_TTS_SEED, temperature: 0.68 };
  return { seed: DEFAULT_TTS_SEED, temperature: 0.62 };
}

function formatSignedPercent(delta: number): string {
  const rounded = Math.round(delta);
  return `${rounded >= 0 ? '+' : ''}${rounded}%`;
}

function buildAzureRoleSsml(
  voiceName: string,
  lang: string,
  baseRate: number,
  basePitch: number,
  roleSpans: readonly TtsChunkRoleSpan[]
): string {
  const supportsChatStyle = AZURE_CHAT_STYLE_VOICE_SUFFIXES.some(suffix => voiceName.endsWith(suffix));
  const baseRatePct = Math.round((baseRate - 1) * 100);
  const basePitchPct = Math.round((basePitch - 1) * 100);
  const needsMsttsNs = supportsChatStyle && roleSpans.some(span => span.role === 'dialogue');

  const body = roleSpans.map((span, idx) => {
    const breakTag = idx > 0 && span.breakBefore ? '<break time="140ms"/>' : '';
    const escapedText = escapeXml(span.text);
    if (span.role === 'dialogue') {
      if (supportsChatStyle) {
        return `${breakTag}<mstts:express-as style="chat" styledegree="1.15"><prosody rate="${formatSignedPercent(baseRatePct)}" pitch="${formatSignedPercent(basePitchPct)}">${escapedText}</prosody></mstts:express-as>`;
      }
      return `${breakTag}<prosody rate="${formatSignedPercent(baseRatePct + 3)}" pitch="${formatSignedPercent(basePitchPct + 2)}">${escapedText}</prosody>`;
    }
    if (span.role === 'monologue') {
      return `${breakTag}<prosody rate="${formatSignedPercent(baseRatePct - 4)}" pitch="${formatSignedPercent(basePitchPct)}">${escapedText}</prosody>`;
    }
    return `${breakTag}<prosody rate="${formatSignedPercent(baseRatePct)}" pitch="${formatSignedPercent(basePitchPct)}">${escapedText}</prosody>`;
  }).join('');

  const nsAttr = needsMsttsNs ? ' xmlns:mstts="https://www.w3.org/2001/mstts"' : '';
  return `<speak version="1.0" xml:lang="${escapeXml(lang)}"${nsAttr}><voice name="${escapeXml(voiceName)}">${body}</voice></speak>`;
}

/** 提供商 ID 使用 Web Crypto 加密随机源，避免可预测的 Math.random()。 */
export function generateProviderId(type: TtsProviderType): string {
  const prefix = type === 'system' ? 'provider_system' : `provider_${type}`;
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(6);
      crypto.getRandomValues(bytes);
      return `${prefix}_${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  return `${prefix}_${Date.now().toString(36)}`;
}

export interface TtsVoiceOptionItem {
  value: string;
  label: string;
}

export interface TtsPresetOption {
  value: string;
  label: string;
  sub?: string;
  lang?: string;
}

export const GOOGLE_TRANSLATE_VOICES: readonly TtsVoiceOptionItem[] = Object.freeze([
  { value: 'zh-CN', label: '中文（普通话）' },
  { value: 'zh-TW', label: '中文（繁体）' },
  { value: 'ja', label: '日语' },
  { value: 'en', label: '英语' },
  { value: 'ko', label: '韩语' },
  { value: 'fr', label: '法语' },
  { value: 'de', label: '德语' },
  { value: 'es', label: '西班牙语' },
  { value: 'ru', label: '俄语' }
]);

export interface TtsProviderCatalogItem {
  type: TtsProviderType;
  label: string;
  shortLabel: string;
  monogram: string;
  tag: string;
  isOnline: boolean;
  isUnofficial?: boolean;
  supportsRemoteVoiceList?: boolean;
  defaultName: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultVoice: string;
  defaultFormat: string;
  defaultCluster: string;
  defaultRegion?: string;
  defaultPromptLang?: string;
  requiresApiKey: boolean;
  supportsPitch: boolean;
  suggestedModels?: readonly TtsPresetOption[];
  suggestedVoices?: readonly TtsPresetOption[];
}

export const TTS_PROVIDER_CATALOG: readonly TtsProviderCatalogItem[] = Object.freeze([
  {
    type: 'system',
    label: '系统 TTS',
    shortLabel: 'System TTS',
    monogram: '系',
    tag: '本地离线',
    isOnline: false,
    defaultName: '系统 TTS',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultVoice: '',
    defaultFormat: '',
    defaultCluster: '',
    requiresApiKey: false,
    supportsPitch: true
  },
  {
    type: 'local-kokoro',
    label: 'Kokoro 本地离线',
    shortLabel: 'Kokoro',
    monogram: '本',
    tag: '免费 · 本地离线 CPU',
    isOnline: false,
    defaultName: 'Kokoro 本地离线',
    defaultBaseUrl: '',
    defaultModel: LOCAL_TTS_MODEL_CATALOG[0].id,
    defaultVoice: LOCAL_TTS_MODEL_CATALOG[0].defaultVoice,
    defaultFormat: 'wav',
    defaultCluster: '',
    requiresApiKey: false,
    supportsPitch: false,
    suggestedModels: LOCAL_TTS_MODEL_CATALOG.filter(item => item.engine === 'kokoro').map(item => ({
      value: item.id,
      label: item.label,
      sub: item.sub
    })),
    suggestedVoices: KOKORO_ZH_V1_1_VOICES.map(v => ({
      value: v.value,
      label: v.label,
      sub: v.sub,
      lang: v.lang
    }))
  },
  {
    type: 'local-qwen3',
    label: 'Qwen3-TTS 本地旗舰',
    shortLabel: 'Qwen3 本地',
    monogram: '千',
    tag: '免费 · 本地离线旗舰',
    isOnline: false,
    defaultName: 'Qwen3-TTS 本地旗舰',
    defaultBaseUrl: '',
    defaultModel: 'qwen3-tts-0_6b-base',
    defaultVoice: 'auto',
    defaultFormat: 'wav',
    defaultCluster: '',
    requiresApiKey: false,
    supportsPitch: false,
    suggestedModels: LOCAL_TTS_MODEL_CATALOG.filter(item => item.engine === 'qwen3').map(item => ({
      value: item.id,
      label: item.label,
      sub: item.sub
    })),
    suggestedVoices: QWEN3_TTS_LANG_OPTIONS.map(v => ({
      value: v.value,
      label: v.label,
      sub: v.sub,
      lang: v.lang
    }))
  },
  {
    type: 'google-translate',
    label: '谷歌翻译',
    shortLabel: 'Google Translate',
    monogram: '译',
    tag: '免费 · 非官方接口',
    isOnline: true,
    isUnofficial: true,
    defaultName: '谷歌翻译 TTS',
    defaultBaseUrl: 'https://translate.googleapis.com/translate_tts',
    defaultModel: '',
    defaultVoice: 'zh-CN',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: false,
    supportsPitch: false
  },
  {
    type: 'azure',
    label: '微软 Azure',
    shortLabel: 'Azure Speech',
    monogram: 'Az',
    tag: '官方免费额度 · 需密钥',
    isOnline: true,
    supportsRemoteVoiceList: true,
    defaultName: 'Azure Speech',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultVoice: 'zh-CN-XiaoxiaoNeural',
    defaultFormat: 'audio-24khz-48kbitrate-mono-mp3',
    defaultCluster: '',
    defaultRegion: 'eastasia',
    requiresApiKey: true,
    supportsPitch: true,
    suggestedVoices: [
      { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓（女）', sub: '中文 · 温暖多风格', lang: 'zh-CN' },
      { value: 'zh-CN-YunxiNeural', label: '云希（男）', sub: '中文 · 阳光活泼', lang: 'zh-CN' },
      { value: 'zh-CN-XiaoyiNeural', label: '晓伊（女）', sub: '中文 · 活泼少女', lang: 'zh-CN' },
      { value: 'zh-CN-YunjianNeural', label: '云健（男）', sub: '中文 · 沉稳旁白', lang: 'zh-CN' },
      { value: 'ja-JP-NanamiNeural', label: '七海 Nanami（女）', sub: '日语 · 自然清晰', lang: 'ja-JP' },
      { value: 'ja-JP-KeitaNeural', label: '圭太 Keita（男）', sub: '日语 · 沉稳自然', lang: 'ja-JP' },
      { value: 'en-US-JennyNeural', label: 'Jenny（女）', sub: '英语 · 亲切自然', lang: 'en-US' },
      { value: 'en-US-AriaNeural', label: 'Aria（女）', sub: '英语 · 富有表现力', lang: 'en-US' }
    ]
  },
  {
    type: 'google-cloud',
    label: '谷歌 Cloud',
    shortLabel: 'Google Cloud TTS',
    monogram: 'GC',
    tag: '官方免费额度 · 需密钥',
    isOnline: true,
    supportsRemoteVoiceList: true,
    defaultName: 'Google Cloud TTS',
    defaultBaseUrl: 'https://texttospeech.googleapis.com/v1',
    defaultModel: '',
    defaultVoice: 'cmn-CN-Wavenet-A',
    defaultFormat: 'MP3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: true,
    suggestedVoices: [
      { value: 'cmn-CN-Wavenet-A', label: '普通话 Wavenet-A（女）', sub: '中文普通话', lang: 'cmn-CN' },
      { value: 'cmn-CN-Wavenet-B', label: '普通话 Wavenet-B（男）', sub: '中文普通话', lang: 'cmn-CN' },
      { value: 'ja-JP-Neural2-B', label: '日语 Neural2-B（女）', sub: '日语', lang: 'ja-JP' },
      { value: 'ja-JP-Neural2-C', label: '日语 Neural2-C（男）', sub: '日语', lang: 'ja-JP' },
      { value: 'en-US-Neural2-F', label: '英语 Neural2-F（女）', sub: '美式英语', lang: 'en-US' },
      { value: 'en-US-Neural2-D', label: '英语 Neural2-D（男）', sub: '美式英语', lang: 'en-US' }
    ]
  },
  {
    type: 'gpt-sovits',
    label: 'GPT-SoVITS',
    shortLabel: 'GPT-SoVITS',
    monogram: 'SV',
    tag: '免费 · 本地自托管',
    isOnline: false,
    defaultName: 'GPT-SoVITS',
    defaultBaseUrl: 'http://127.0.0.1:9880/tts',
    defaultModel: '',
    defaultVoice: 'zh',
    defaultFormat: 'wav',
    defaultCluster: '',
    defaultPromptLang: 'zh',
    requiresApiKey: false,
    supportsPitch: false,
    suggestedVoices: [
      { value: 'zh', label: '中文', lang: 'zh' },
      { value: 'ja', label: '日语', lang: 'ja' },
      { value: 'en', label: '英语', lang: 'en' },
      { value: 'ko', label: '韩语', lang: 'ko' },
      { value: 'yue', label: '粤语', lang: 'yue' }
    ]
  },
  {
    type: 'openai',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    monogram: 'OA',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'OpenAI TTS',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini-tts',
    defaultVoice: 'alloy',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'gpt-4o-mini-tts', label: 'gpt-4o-mini-tts', sub: '推荐 · 支持指令控制与最新音色' },
      { value: 'tts-1', label: 'tts-1', sub: '低延迟标准模型' },
      { value: 'tts-1-hd', label: 'tts-1-hd', sub: '高清音质模型' }
    ],
    suggestedVoices: [
      { value: 'alloy', label: 'Alloy', sub: '中性平衡' },
      { value: 'ash', label: 'Ash', sub: '清晰沉稳' },
      { value: 'ballad', label: 'Ballad', sub: '柔和抒情' },
      { value: 'cedar', label: 'Cedar', sub: '自然温润（仅 gpt-4o-mini-tts）' },
      { value: 'coral', label: 'Coral', sub: '温暖亲切' },
      { value: 'echo', label: 'Echo', sub: '平滑自然' },
      { value: 'fable', label: 'Fable', sub: '富有表现力' },
      { value: 'marin', label: 'Marin', sub: '清澈明亮（仅 gpt-4o-mini-tts）' },
      { value: 'nova', label: 'Nova', sub: '明快女声' },
      { value: 'onyx', label: 'Onyx', sub: '低沉男声' },
      { value: 'sage', label: 'Sage', sub: '冷静知性' },
      { value: 'shimmer', label: 'Shimmer', sub: '清亮柔和' },
      { value: 'verse', label: 'Verse', sub: '多变叙事' }
    ]
  },
  {
    type: 'gemini',
    label: 'Gemini',
    shortLabel: 'Gemini',
    monogram: 'G',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'Gemini TTS',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.8-flash-tts',
    defaultVoice: 'Kore',
    defaultFormat: 'wav',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'gemini-3.8-flash-tts', label: 'gemini-3.8-flash-tts', sub: '推荐 · 最新均衡主力' },
      { value: 'gemini-3.8-flash-lite-tts', label: 'gemini-3.8-flash-lite-tts', sub: '轻量极速 · 低延迟' },
      { value: 'gemini-2.5-flash-preview-tts', label: 'gemini-2.5-flash-preview-tts', sub: '兼容旧版 · 均衡预览' },
      { value: 'gemini-2.5-pro-preview-tts', label: 'gemini-2.5-pro-preview-tts', sub: '兼容旧版 · 高质量预览' }
    ],
    suggestedVoices: [
      { value: 'Zephyr', label: 'Zephyr', sub: '明亮' },
      { value: 'Puck', label: 'Puck', sub: '轻快活泼' },
      { value: 'Charon', label: 'Charon', sub: '清晰知性' },
      { value: 'Kore', label: 'Kore', sub: '坚定干练' },
      { value: 'Fenrir', label: 'Fenrir', sub: '热情饱满' },
      { value: 'Leda', label: 'Leda', sub: '年轻清新' },
      { value: 'Orus', label: 'Orus', sub: '沉稳坚定' },
      { value: 'Aoede', label: 'Aoede', sub: '轻盈舒缓' },
      { value: 'Callirrhoe', label: 'Callirrhoe', sub: '随和自然' },
      { value: 'Autonoe', label: 'Autonoe', sub: '明朗' },
      { value: 'Enceladus', label: 'Enceladus', sub: '轻柔气声' },
      { value: 'Iapetus', label: 'Iapetus', sub: '清澈' },
      { value: 'Umbriel', label: 'Umbriel', sub: '温和随性' },
      { value: 'Algieba', label: 'Algieba', sub: '顺滑柔和' },
      { value: 'Despina', label: 'Despina', sub: '流畅温润' },
      { value: 'Erinome', label: 'Erinome', sub: '清亮' },
      { value: 'Algenib', label: 'Algenib', sub: '沙哑质感' },
      { value: 'Rasalgethi', label: 'Rasalgethi', sub: '叙事知性' },
      { value: 'Laomedeia', label: 'Laomedeia', sub: '昂扬轻快' },
      { value: 'Achernar', label: 'Achernar', sub: '轻柔' },
      { value: 'Alnilam', label: 'Alnilam', sub: '浑厚坚定' },
      { value: 'Schedar', label: 'Schedar', sub: '平稳均衡' },
      { value: 'Gacrux', label: 'Gacrux', sub: '成熟' },
      { value: 'Pulcherrima', label: 'Pulcherrima', sub: '直接利落' },
      { value: 'Achird', label: 'Achird', sub: '友好亲切' },
      { value: 'Zubenelgenubi', label: 'Zubenelgenubi', sub: '自然日常' },
      { value: 'Vindemiatrix', label: 'Vindemiatrix', sub: '温柔' },
      { value: 'Sadachbia', label: 'Sadachbia', sub: '生动活泼' },
      { value: 'Sadaltager', label: 'Sadaltager', sub: '博学沉稳' },
      { value: 'Sulafat', label: 'Sulafat', sub: '温暖' }
    ]
  },
  {
    type: 'minimax',
    label: 'MiniMax',
    shortLabel: 'MiniMax',
    monogram: 'MM',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'MiniMax TTS',
    defaultBaseUrl: 'https://api.minimax.chat/v1/t2a_v2',
    defaultModel: 'speech-2.8-hd',
    defaultVoice: 'male-qn-qingse',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'speech-2.8-hd', label: 'speech-2.8-hd', sub: '推荐 · 最新高清音质' },
      { value: 'speech-2.8-turbo', label: 'speech-2.8-turbo', sub: '最新快速低延迟' },
      { value: 'speech-2.5-hd', label: 'speech-2.5-hd', sub: '2.5 高清音质' },
      { value: 'speech-2.5-turbo', label: 'speech-2.5-turbo', sub: '2.5 快速模型' },
      { value: 'speech-02-hd', label: 'speech-02-hd', sub: '兼容旧版高清' },
      { value: 'speech-02-turbo', label: 'speech-02-turbo', sub: '兼容旧版快速' }
    ],
    suggestedVoices: [
      { value: 'male-qn-qingse', label: '青涩青年（男）', sub: '中文 · 默认', lang: 'zh' },
      { value: 'male-qn-jingying', label: '精英青年（男）', sub: '中文', lang: 'zh' },
      { value: 'male-qn-badao', label: '霸道青年（男）', sub: '中文', lang: 'zh' },
      { value: 'male-qn-daxuesheng', label: '青年大学生（男）', sub: '中文', lang: 'zh' },
      { value: 'female-shaonv', label: '少女（女）', sub: '中文', lang: 'zh' },
      { value: 'female-yujie', label: '御姐（女）', sub: '中文', lang: 'zh' },
      { value: 'female-chengshu', label: '成熟女性（女）', sub: '中文', lang: 'zh' },
      { value: 'female-tianmei', label: '甜美女性（女）', sub: '中文', lang: 'zh' },
      { value: 'presenter_male', label: '男性主持人', sub: '中文', lang: 'zh' },
      { value: 'presenter_female', label: '女性主持人', sub: '中文', lang: 'zh' },
      { value: 'audiobook_male_1', label: '男性有声书 1', sub: '中文', lang: 'zh' },
      { value: 'audiobook_female_1', label: '女性有声书 1', sub: '中文', lang: 'zh' },
      { value: 'English_expressive_narrator', label: 'Expressive Narrator', sub: '英语旁白', lang: 'en' },
      { value: 'English_radiant_girl', label: 'Radiant Girl', sub: '英语女声', lang: 'en' },
      { value: 'English_magnetic_voiced_man', label: 'Magnetic Voiced Man', sub: '英语男声', lang: 'en' }
    ]
  },
  {
    type: 'qwen',
    label: 'Qwen',
    shortLabel: 'Qwen',
    monogram: 'Q',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'Qwen TTS',
    defaultBaseUrl: 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation',
    defaultModel: 'qwen3-tts-flash',
    defaultVoice: 'Cherry',
    defaultFormat: 'wav',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'qwen3-tts-flash', label: 'qwen3-tts-flash', sub: '推荐 · 新一代高速合成' },
      { value: 'qwen-tts', label: 'qwen-tts', sub: '稳定标准版' },
      { value: 'qwen-tts-latest', label: 'qwen-tts-latest', sub: '始终指向最新标准版' }
    ],
    suggestedVoices: [
      { value: 'Cherry', label: '芊悦 Cherry（女）', sub: '阳光积极 · 亲切自然' },
      { value: 'Serena', label: '苏瑶 Serena（女）', sub: '温柔小姐姐' },
      { value: 'Ethan', label: '晨煦 Ethan（男）', sub: '标准普通话 · 温暖阳光' },
      { value: 'Chelsie', label: '千雪 Chelsie（女）', sub: '二次元虚拟女友' },
      { value: 'Momo', label: '茉兔 Momo（女）', sub: '撒娇搞怪' },
      { value: 'Vivian', label: '十三 Vivian（女）', sub: '拽拽可爱' },
      { value: 'Moon', label: '月白 Moon（男）', sub: '率性帅气' },
      { value: 'Kai', label: '凯 Kai（男）', sub: '耳朵 SPA' },
      { value: 'Ryan', label: '甜茶 Ryan（男）', sub: '节奏拉满 · 戏感强' },
      { value: 'Dylan', label: '北京-晓东 Dylan（男）', sub: '北京话少年' },
      { value: 'Nofish', label: '不吃鱼 Nofish（男）', sub: '自然随性' }
    ]
  },
  {
    type: 'elevenlabs',
    label: 'ElevenLabs',
    shortLabel: 'ElevenLabs',
    monogram: '11',
    tag: '需 API 密钥',
    isOnline: true,
    supportsRemoteVoiceList: true,
    defaultName: 'ElevenLabs',
    defaultBaseUrl: 'https://api.elevenlabs.io/v1',
    defaultModel: 'eleven_multilingual_v2',
    defaultVoice: '21m00Tcm4TlvDq8ikWAM',
    defaultFormat: 'mp3_44100_128',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'eleven_v3', label: 'eleven_v3', sub: '最新一代 · 高表现力' },
      { value: 'eleven_multilingual_v2', label: 'eleven_multilingual_v2', sub: '推荐 · 多语言稳定主力' },
      { value: 'eleven_flash_v2_5', label: 'eleven_flash_v2_5', sub: '多语言超低延迟' },
      { value: 'eleven_turbo_v2_5', label: 'eleven_turbo_v2_5', sub: '多语言高速低价' }
    ],
    suggestedVoices: [
      { value: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel（女）', sub: '柔和舒缓 · 叙事' },
      { value: 'pNInz6obpgDQGcFmaJgB', label: 'Adam（男）', sub: '低沉有力 · 旁白' },
      { value: 'ErXwobaYiN019PkySvjV', label: 'Antoni（男）', sub: '温暖均衡' },
      { value: 'EXAVITQu4vr4xnSDxMaL', label: 'Bella（女）', sub: '专业清晰' },
      { value: 'TxGEqnHWrfWFTfGW9XjX', label: 'Josh（男）', sub: '深沉自然' },
      { value: 'gOupLcAkjEnguROwi4oS', label: 'Darian（男）', sub: '预置常用音色' },
      { value: '6WwXjDDEMyNmFG95zycZ', label: 'Eldrin（男）', sub: '预置常用音色' }
    ]
  },
  {
    type: 'fish-audio',
    label: 'Fish Audio',
    shortLabel: 'Fish Audio',
    monogram: 'FA',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'Fish Audio',
    defaultBaseUrl: 'https://api.fish.audio/v1/tts',
    defaultModel: 's3-pro',
    defaultVoice: '',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 's3-pro', label: 's3-pro', sub: '推荐 · 最新旗舰质量' },
      { value: 's3-pro-free', label: 's3-pro-free', sub: '免费体验通道' },
      { value: 'drama-3', label: 'drama-3', sub: '戏剧化强表现力' },
      { value: 's2.1-pro', label: 's2.1-pro', sub: '2.1 专业版' },
      { value: 's2-pro', label: 's2-pro', sub: '2.0 专业版' }
    ]
  },
  {
    type: 'volcengine',
    label: '火山引擎',
    shortLabel: 'Volcengine',
    monogram: '火',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: '火山引擎 TTS',
    defaultBaseUrl: 'https://openspeech.bytedance.com/api/v1/tts',
    defaultModel: '',
    defaultVoice: 'BV700_V2_streaming',
    defaultFormat: 'mp3',
    defaultCluster: 'volcano_tts',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedVoices: [
      { value: 'BV700_V2_streaming', label: '灿灿 2.0（女）', sub: '通用多情感 · 推荐', lang: 'zh' },
      { value: 'BV700_streaming', label: '灿灿（女）', sub: '通用标准', lang: 'zh' },
      { value: 'BV406_V2_streaming', label: '梓梓 2.0（女）', sub: '清新自然', lang: 'zh' },
      { value: 'BV407_V2_streaming', label: '燃燃 2.0（男）', sub: '阳光活力', lang: 'zh' },
      { value: 'BV701_V2_streaming', label: '擎苍 2.0（男）', sub: '沉稳磁性', lang: 'zh' },
      { value: 'BV001_V2_streaming', label: '通用女声 2.0', sub: '基础播音', lang: 'zh' },
      { value: 'BV002_streaming', label: '通用男声', sub: '基础播音', lang: 'zh' },
      { value: 'BV123_streaming', label: '阳光青年（男）', sub: '爽朗明快', lang: 'zh' },
      { value: 'BV120_streaming', label: '反卷青年（男）', sub: '轻松随性', lang: 'zh' },
      { value: 'BV115_streaming', label: '古风少御（女）', sub: '古风小说', lang: 'zh' },
      { value: 'BV104_streaming', label: '温柔淑女（女）', sub: '柔和舒缓', lang: 'zh' },
      { value: 'BV107_streaming', label: '霸气青叔（男）', sub: '小说旁白', lang: 'zh' },
      { value: 'BV113_streaming', label: '甜宠少御（女）', sub: '甜美叙事', lang: 'zh' },
      { value: 'BV405_streaming', label: '甜美小源（女）', sub: '清甜少女', lang: 'zh' },
      { value: 'BV009_streaming', label: '知性女声', sub: '新闻资讯', lang: 'zh' },
      { value: 'BV008_streaming', label: '亲切女声', sub: '自然对话', lang: 'zh' }
    ]
  },
  {
    type: 'step',
    label: 'Step',
    shortLabel: 'Step',
    monogram: 'S',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'Step TTS',
    defaultBaseUrl: 'https://api.stepfun.com/v1',
    defaultModel: 'step-tts-mini',
    defaultVoice: 'cixingnansheng',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'stepaudio-3-tts', label: 'stepaudio-3-tts', sub: '最新一代' },
      { value: 'stepaudio-2.5-tts', label: 'stepaudio-2.5-tts', sub: '2.5 代升级版' },
      { value: 'step-tts-2', label: 'step-tts-2', sub: '通用 2 代' },
      { value: 'step-tts-mini', label: 'step-tts-mini', sub: '推荐 · 轻量快速' },
      { value: 'step-tts-vivid', label: 'step-tts-vivid', sub: '生动表现版' }
    ],
    suggestedVoices: [
      { value: 'cixingnansheng', label: '磁性男声', sub: '低沉磁性' },
      { value: 'zhengpaiqingnian', label: '正派青年（男）', sub: '端正阳光' },
      { value: 'qingniandaxuesheng', label: '青年大学生（男）', sub: '清朗自然' },
      { value: 'boyinnansheng', label: '播音男声', sub: '标准播音' },
      { value: 'ruyananshi', label: '儒雅男士（男）', sub: '温润斯文' },
      { value: 'shenchennanyin', label: '深沉男音', sub: '厚重旁白' },
      { value: 'lively-girl', label: '活力女孩（女）', sub: '明快元气' },
      { value: 'elegantgentle-female', label: '优雅温柔（女）', sub: '知性柔和' },
      { value: 'yuanqishaonv', label: '元气少女（女）', sub: '青春活泼' },
      { value: 'linjiajiejie', label: '邻家姐姐（女）', sub: '亲切温暖' },
      { value: 'qinqienvsheng', label: '亲切女声', sub: '舒适自然' },
      { value: 'wenrounvsheng', label: '温柔女声', sub: '轻柔治愈' },
      { value: 'jilingshaonv', label: '机灵少女（女）', sub: '俏皮灵动' },
      { value: 'ruanmengnvsheng', label: '软萌女声', sub: '甜软可爱' },
      { value: 'livelybreezy-female', label: '轻快清爽（女）', sub: '自然流畅' }
    ]
  },
  {
    type: 'mimo',
    label: '小米 MiMo',
    shortLabel: 'MiMo',
    monogram: 'Mi',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'MiMo TTS',
    defaultBaseUrl: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.5-tts',
    defaultVoice: 'mimo_default',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedModels: [
      { value: 'mimo-v2.5-tts', label: 'mimo-v2.5-tts', sub: '推荐 · 通用语音合成' },
      { value: 'mimo-v2.5-tts-voicedesign', label: 'mimo-v2.5-tts-voicedesign', sub: '自然语言捏音色' },
      { value: 'mimo-v2.5-tts-voiceclone', label: 'mimo-v2.5-tts-voiceclone', sub: '音色复刻' }
    ],
    suggestedVoices: [
      { value: 'mimo_default', label: '默认音色', sub: 'mimo_default' },
      { value: '冰糖', label: '冰糖', sub: '中文女声' },
      { value: '茉莉', label: '茉莉', sub: '中文女声' },
      { value: '苏打', label: '苏打', sub: '中文男声' },
      { value: '白桦', label: '白桦', sub: '中文男声' },
      { value: 'Mia', label: 'Mia', sub: '英语女声' },
      { value: 'Chloe', label: 'Chloe', sub: '英语女声' },
      { value: 'Milo', label: 'Milo', sub: '英语男声' },
      { value: 'Dean', label: 'Dean', sub: '英语男声' }
    ]
  },
  {
    type: 'deepseek',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    monogram: 'DS',
    tag: '需 API 密钥',
    isOnline: true,
    defaultName: 'DeepSeek TTS',
    defaultBaseUrl: 'https://api.deepseek.com/v1/tools/tts',
    defaultModel: '',
    defaultVoice: 'stella',
    defaultFormat: 'wav',
    defaultCluster: '',
    requiresApiKey: true,
    supportsPitch: false,
    suggestedVoices: [
      { value: 'stella', label: 'Stella（女）', sub: '默认女声' },
      { value: 'tide', label: 'Tide（男）', sub: '沉稳男声' }
    ]
  },
  {
    type: 'custom',
    label: '自定义 HTTP',
    shortLabel: 'Custom HTTP',
    monogram: 'H',
    tag: '自定义模板',
    isOnline: true,
    defaultName: '自定义 HTTP',
    defaultBaseUrl: '',
    defaultModel: '',
    defaultVoice: '',
    defaultFormat: 'mp3',
    defaultCluster: '',
    requiresApiKey: false,
    supportsPitch: false
  }
]);

const CATALOG_MAP = new Map<TtsProviderType, TtsProviderCatalogItem>(
  TTS_PROVIDER_CATALOG.map(item => [item.type, item])
);
const HTTP_METHODS: ReadonlySet<string> = new Set(['GET', 'POST', 'PUT']);

function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function getProviderCatalogItem(type: TtsProviderType | string): TtsProviderCatalogItem {
  return CATALOG_MAP.get(type as TtsProviderType) ?? CATALOG_MAP.get('custom')!;
}

export function isValidProviderType(value: unknown): value is TtsProviderType {
  return typeof value === 'string' && CATALOG_MAP.has(value as TtsProviderType);
}

/** 判断是否为小米 MiMo 的自然语言捏音色模型。 */
export function isMimoVoiceDesignModel(model: string): boolean {
  return /voicedesign/i.test(String(model || '').trim());
}

/** 判断是否为小米 MiMo 的音色复刻模型。 */
export function isMimoVoiceCloneModel(model: string): boolean {
  return /voiceclone/i.test(String(model || '').trim());
}

/** 判断字符串是否为有效的 Base64 音频 Data URI。 */
export function isAudioDataUri(value: string): boolean {
  return /^data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/i.test(String(value || '').trim());
}

/** 判断该提供商是否会把朗读正文发送到远端在线服务器（系统 TTS 与本机回环地址返回 false）。 */
export function isProviderRemoteOnline(provider: Pick<TtsProvider, 'type' | 'baseUrl'>): boolean {
  if (provider.type === 'system' || provider.type === 'local-kokoro' || provider.type === 'local-qwen3') return false;
  const raw = String(provider.baseUrl || '').trim();
  if (raw) {
    try {
      const host = new URL(raw).hostname.toLowerCase();
      if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
        return false;
      }
    } catch {
      // 地址尚未填完时按目录默认属性提示
    }
  }
  return getProviderCatalogItem(provider.type).isOnline;
}

/** 根据音色 / 语种推断默认试听句子。 */
export function getDefaultPreviewText(provider: Pick<TtsProvider, 'type' | 'voice' | 'voiceId'>): string {
  const langTag = String(provider.type === 'system' ? provider.voiceId : provider.voice).toLowerCase();
  if (/^ja(?:-|_|$)|nanami|keita/.test(langTag)) {
    return 'こんにちは。これは朗読のテストです。';
  }
  if (/^en(?:-|_|$)/.test(langTag)) {
    return 'Hello, this is a voice reading test.';
  }
  if (/^ko(?:-|_|$)/.test(langTag)) {
    return '안녕하세요. 음성 낭독 테스트입니다.';
  }
  return '这是一段听书语音试听。';
}

export function createDefaultProvider(
  type: TtsProviderType,
  overrides: Partial<TtsProvider> = {}
): TtsProvider {
  const meta = getProviderCatalogItem(type);
  const id = typeof overrides.id === 'string' && overrides.id.trim()
    ? overrides.id.trim()
    : generateProviderId(type);

  return normalizeProvider({
    id,
    type,
    name: meta.defaultName,
    rate: 1.0,
    pitch: 1.0,
    voiceId: '',
    baseUrl: meta.defaultBaseUrl,
    apiKey: '',
    model: meta.defaultModel,
    voice: meta.defaultVoice,
    responseFormat: meta.defaultFormat,
    groupId: '',
    appId: '',
    cluster: meta.defaultCluster,
    region: meta.defaultRegion ?? '',
    refAudioPath: '',
    promptText: '',
    promptLang: meta.defaultPromptLang ?? 'zh',
    stylePrompt: '',
    consistentProsody: true,
    method: 'POST',
    headersJson: '',
    bodyTemplate: '',
    timeoutMs: TTS_TIMEOUT_DEFAULT_MS,
    ...overrides
  });
}

export function normalizeProvider(value: unknown): TtsProvider {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const type: TtsProviderType = isValidProviderType(source.type) ? source.type : 'openai';
  const meta = getProviderCatalogItem(type);
  const rawMethod = String(source.method || 'POST').trim().toUpperCase();
  const method: TtsHttpMethod = HTTP_METHODS.has(rawMethod) ? (rawMethod as TtsHttpMethod) : 'POST';
  const id = typeof source.id === 'string' && source.id.trim()
    ? source.id.trim()
    : generateProviderId(type);

  const str = (key: string, fallback = '') => (typeof source[key] === 'string' ? (source[key] as string).trim() : fallback);

  return {
    id,
    type,
    name: str('name', meta.defaultName) || meta.defaultName,
    rate: roundTo(clampNumber(source.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0)),
    pitch: roundTo(clampNumber(source.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0)),
    voiceId: str('voiceId'),
    baseUrl: str('baseUrl', meta.defaultBaseUrl),
    apiKey: str('apiKey'),
    model: str('model', meta.defaultModel),
    voice: str('voice', meta.defaultVoice),
    responseFormat: str('responseFormat', meta.defaultFormat) || meta.defaultFormat,
    groupId: str('groupId'),
    appId: str('appId'),
    cluster: str('cluster', meta.defaultCluster),
    region: str('region', meta.defaultRegion ?? ''),
    refAudioPath: typeof source.refAudioPath === 'string' ? source.refAudioPath.trim() : '',
    promptText: typeof source.promptText === 'string' ? source.promptText : '',
    promptLang: str('promptLang', meta.defaultPromptLang ?? 'zh') || 'zh',
    stylePrompt: typeof source.stylePrompt === 'string' ? source.stylePrompt : '',
    consistentProsody: source.consistentProsody !== false,
    method,
    headersJson: typeof source.headersJson === 'string' ? source.headersJson : '',
    bodyTemplate: typeof source.bodyTemplate === 'string' ? source.bodyTemplate : '',
    timeoutMs: Math.round(clampNumber(source.timeoutMs, TTS_TIMEOUT_MIN_MS, TTS_TIMEOUT_MAX_MS, TTS_TIMEOUT_DEFAULT_MS))
  };
}

export function normalizeProviders(value: unknown): TtsProvider[] {
  const result: TtsProvider[] = [];
  const seen = new Set<string>();
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const normalized = normalizeProvider(item);
      if (seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      result.push(normalized);
    }
  }
  if (result.length === 0) {
    result.push(createDefaultProvider('system', { id: DEFAULT_SYSTEM_PROVIDER_ID }));
  }
  return result;
}

export function providerToLegacyPreset(provider: TtsProvider): TtsHttpPreset {
  return {
    id: provider.id,
    name: provider.name,
    mode: provider.type === 'custom' ? 'custom' : 'openai',
    baseUrl: provider.baseUrl,
    apiKey: provider.apiKey,
    model: provider.model,
    voice: provider.voice,
    responseFormat: provider.responseFormat || 'mp3',
    method: provider.method,
    headersJson: provider.headersJson,
    bodyTemplate: provider.bodyTemplate,
    timeoutMs: provider.timeoutMs
  };
}

export function legacyPresetToProvider(preset: TtsHttpPreset, rate = 1.0): TtsProvider {
  const type: TtsProviderType = preset.mode === 'custom' ? 'custom' : 'openai';
  return normalizeProvider({
    id: preset.id,
    type,
    name: preset.name,
    rate,
    pitch: 1.0,
    voiceId: '',
    baseUrl: preset.baseUrl,
    apiKey: preset.apiKey,
    model: preset.model,
    voice: preset.voice,
    responseFormat: preset.responseFormat,
    method: preset.method,
    headersJson: preset.headersJson,
    bodyTemplate: preset.bodyTemplate,
    timeoutMs: preset.timeoutMs
  });
}

/** 将旧版 homura_tts_settings 与 homura_tts_http_presets 无痛迁移为统一提供商列表。 */
export function migrateLegacyToProviders(
  settings: TtsSettings,
  legacyPresets: TtsHttpPreset[]
): TtsProvider[] {
  const systemProvider = createDefaultProvider('system', {
    id: DEFAULT_SYSTEM_PROVIDER_ID,
    name: '系统 TTS',
    rate: settings.engine === 'system' ? settings.rate : 1.0,
    pitch: settings.engine === 'system' ? settings.pitch : 1.0,
    voiceId: settings.voiceId || ''
  });
  const list: TtsProvider[] = [systemProvider];
  const seen = new Set<string>([systemProvider.id]);
  for (const preset of legacyPresets) {
    if (!preset || typeof preset.id !== 'string' || seen.has(preset.id)) continue;
    seen.add(preset.id);
    const rate = settings.engine === 'http' && settings.activePresetId === preset.id
      ? settings.rate
      : 1.0;
    list.push(legacyPresetToProvider(preset, rate));
  }
  return list;
}

export function summarizeProvider(provider: TtsProvider): string {
  const meta = getProviderCatalogItem(provider.type);
  if (provider.type === 'system') {
    return provider.voiceId ? `${meta.shortLabel} · ${provider.voiceId}` : meta.shortLabel;
  }
  if (provider.type === 'local-kokoro') {
    const modelMeta = getLocalTtsModelMeta(provider.model);
    const voices = getLocalKokoroVoices(provider.model);
    const matched = voices.find(v => v.value === provider.voice);
    return `${modelMeta.shortLabel} · ${matched ? matched.label : (provider.voice || modelMeta.defaultVoice)}`;
  }
  if (provider.type === 'local-qwen3') {
    const modelMeta = getLocalTtsModelMeta(provider.model);
    const langOpt = QWEN3_TTS_LANG_OPTIONS.find(v => v.value === provider.voice);
    const langLabel = langOpt ? langOpt.label : (provider.voice || '自动识别');
    return provider.refAudioPath ? `${modelMeta.shortLabel} · ${langLabel} · 克隆` : `${modelMeta.shortLabel} · ${langLabel}`;
  }
  if (provider.type === 'google-translate') {
    const matched = GOOGLE_TRANSLATE_VOICES.find(opt => opt.value === provider.voice);
    return `${meta.label} · ${matched ? matched.label : (provider.voice || 'zh-CN')}`;
  }
  if (provider.type === 'mimo') {
    if (isMimoVoiceDesignModel(provider.model)) return `${meta.label} · 捏音色`;
    if (isMimoVoiceCloneModel(provider.model)) return `${meta.label} · 音色复刻`;
  }
  const matchedVoice = provider.voice
    ? meta.suggestedVoices?.find(opt => opt.value === provider.voice)
    : undefined;
  const detail = matchedVoice ? matchedVoice.label : (provider.voice || provider.model);
  return detail ? `${meta.label} · ${detail}` : meta.label;
}

function validateHttpUrl(rawUrl: string): string {
  const urlText = rawUrl.trim();
  if (!urlText) throw new Error('请填写 TTS 接口地址');
  let parsed: URL;
  try {
    parsed = new URL(urlText);
  } catch {
    throw new Error(`TTS 接口地址无效：${urlText}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`仅支持 http:// 或 https:// 协议，当前为 ${parsed.protocol}`);
  }
  return parsed.toString();
}

function resolveOpenAiSpeechUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (!trimmed) throw new Error('请填写接口地址');
  if (/\/audio\/speech(?:\?.*)?$/i.test(trimmed)) return trimmed;
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/audio/speech`;
  return `${trimmed}/v1/audio/speech`;
}

function formatToMime(format: string | undefined): string {
  const ext = String(format || '').toLowerCase();
  if (ext.includes('wav') || ext.includes('pcm') || ext.includes('linear16')) return 'audio/wav';
  if (ext.includes('ogg') || ext.includes('opus')) return 'audio/ogg';
  if (ext.includes('flac')) return 'audio/flac';
  if (ext.includes('aac')) return 'audio/aac';
  return 'audio/mpeg';
}

function requireApiKey(provider: TtsProvider): string {
  const key = provider.apiKey.trim();
  if (!key) throw new Error(`请先填写 ${getProviderCatalogItem(provider.type).label} 的 API Key`);
  return key;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractLocaleFromVoice(voice: string, fallback = 'zh-CN'): string {
  const match = voice.match(/^([a-z]{2,3}-[A-Z]{2})/);
  return match ? match[1] : fallback;
}

let reqIdSeq = 0;

function createReqId(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(8);
      crypto.getRandomValues(bytes);
      return `homura-${Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')}`;
    }
  }
  reqIdSeq += 1;
  return `homura-${Date.now().toString(36)}-${reqIdSeq.toString(36)}`;
}

function resolveAzureEndpoint(provider: TtsProvider, path: 'tts' | 'voices'): string {
  const customBase = provider.baseUrl.trim().replace(/\/+$/, '');
  if (customBase) {
    if (path === 'tts') {
      return /\/cognitiveservices\/v1$/i.test(customBase) ? customBase : `${customBase}/cognitiveservices/v1`;
    }
    if (/\/cognitiveservices\/voices\/list$/i.test(customBase)) return customBase;
    const stripped = customBase.replace(/\/cognitiveservices\/v1$/i, '');
    return `${stripped}/cognitiveservices/voices/list`;
  }
  const region = (provider.region || 'eastasia').trim();
  if (!region) throw new Error('请填写 Azure Region（例如 eastasia）');
  return path === 'tts'
    ? `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`
    : `https://${region}.tts.speech.microsoft.com/cognitiveservices/voices/list`;
}

/** 为 Azure Speech、Google Cloud 与 ElevenLabs 构建在线音色列表拉取请求。 */
export function renderProviderVoiceListRequest(provider: TtsProvider): TtsRenderedHttpRequest {
  const normalized = normalizeProvider(provider);
  if (normalized.type === 'azure') {
    const apiKey = requireApiKey(normalized);
    return {
      url: validateHttpUrl(resolveAzureEndpoint(normalized, 'voices')),
      method: 'GET',
      headers: {
        'Ocp-Apim-Subscription-Key': apiKey,
        'User-Agent': 'homura-reader'
      },
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'auto'
    };
  }
  if (normalized.type === 'google-cloud') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('google-cloud');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    return {
      url: validateHttpUrl(`${base}/voices`),
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': apiKey
      },
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'auto'
    };
  }
  if (normalized.type === 'elevenlabs') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('elevenlabs');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const stripped = base.replace(/\/text-to-speech\/.*$/i, '').replace(/\/voices$/i, '');
    return {
      url: validateHttpUrl(`${stripped}/voices`),
      method: 'GET',
      headers: {
        'xi-api-key': apiKey
      },
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'auto'
    };
  }
  throw new Error('当前提供商不支持在线拉取音色列表');
}

/** 解析 Azure Speech / Google Cloud / ElevenLabs 官方音色列表 JSON。 */
export function parseProviderVoiceListResponse(
  type: 'azure' | 'google-cloud' | 'elevenlabs',
  jsonText: string
): TtsVoiceInfo[] {
  const parsed: unknown = JSON.parse(jsonText);
  const result: TtsVoiceInfo[] = [];

  if (type === 'azure' && Array.isArray(parsed)) {
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const shortName = typeof obj.ShortName === 'string' ? obj.ShortName : '';
      if (!shortName) continue;
      const localName = typeof obj.LocalName === 'string' && obj.LocalName ? obj.LocalName : shortName;
      const locale = typeof obj.Locale === 'string' ? obj.Locale : '';
      const gender = typeof obj.Gender === 'string' ? obj.Gender : '';
      result.push({
        id: shortName,
        name: gender ? `${localName} · ${gender}` : localName,
        lang: locale,
        local: false
      });
    }
  } else if (type === 'google-cloud' && parsed && typeof parsed === 'object') {
    const voices = (parsed as Record<string, unknown>).voices;
    if (Array.isArray(voices)) {
      for (const item of voices) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const name = typeof obj.name === 'string' ? obj.name : '';
        if (!name) continue;
        const langCodes = Array.isArray(obj.languageCodes) ? obj.languageCodes : [];
        const lang = typeof langCodes[0] === 'string' ? langCodes[0] : '';
        const gender = typeof obj.ssmlGender === 'string' ? obj.ssmlGender : '';
        result.push({
          id: name,
          name: gender ? `${name} · ${gender}` : name,
          lang,
          local: false
        });
      }
    }
  } else if (type === 'elevenlabs' && parsed && typeof parsed === 'object') {
    const voices = (parsed as Record<string, unknown>).voices;
    if (Array.isArray(voices)) {
      for (const item of voices) {
        if (!item || typeof item !== 'object') continue;
        const obj = item as Record<string, unknown>;
        const id = typeof obj.voice_id === 'string' ? obj.voice_id : '';
        if (!id) continue;
        const name = typeof obj.name === 'string' && obj.name ? obj.name : id;
        const category = typeof obj.category === 'string' ? obj.category : '';
        const labels = (obj.labels && typeof obj.labels === 'object' ? obj.labels : {}) as Record<string, unknown>;
        const lang = typeof labels.language === 'string' ? labels.language : '';
        const extra = [category, typeof labels.gender === 'string' ? labels.gender : ''].filter(Boolean).join(' · ');
        result.push({
          id,
          name: extra ? `${name} · ${extra}` : name,
          lang,
          local: false
        });
      }
    }
  }

  return result.sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name));
}

/** 按具体厂商真实协议构建 HTTP TTS 请求。 */
export function renderProviderHttpRequest(
  provider: TtsProvider,
  text: string,
  rateOverride?: number,
  context?: TtsProviderRequestContext
): TtsRenderedHttpRequest {
  const normalized = normalizeProvider(provider);
  const clampedRate = roundTo(clampNumber(rateOverride ?? normalized.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0));
  const preferredFormat = normalized.responseFormat || getProviderCatalogItem(normalized.type).defaultFormat || 'mp3';
  const consistentProsody = normalized.consistentProsody !== false;
  const userStyle = normalized.stylePrompt.trim();

  if (normalized.type === 'system') {
    throw new Error('系统 TTS 无需发送 HTTP 请求');
  }

  if (normalized.type === 'local-kokoro') {
    throw new Error('Kokoro 本地离线模型直接走原生推理，无需发送 HTTP 请求');
  }

  if (normalized.type === 'local-qwen3') {
    throw new Error('Qwen3-TTS 本地旗舰模型直接走原生推理，无需发送 HTTP 请求');
  }

  if (normalized.type === 'google-translate') {
    const meta = getProviderCatalogItem('google-translate');
    const url = new URL(validateHttpUrl(normalized.baseUrl || meta.defaultBaseUrl));
    const lang = normalized.voice || meta.defaultVoice || 'zh-CN';
    // 谷歌翻译公开接口单次 q 参数过长会返回 400，这里做安全截断
    const safeText = text.length > 200 ? text.slice(0, 200) : text;
    url.searchParams.set('ie', 'UTF-8');
    url.searchParams.set('client', 'tw-ob');
    url.searchParams.set('tl', lang);
    url.searchParams.set('q', safeText);
    return {
      url: url.toString(),
      method: 'GET',
      headers: {},
      body: null,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'binary',
      preferredFormat: 'mp3'
    };
  }

  if (normalized.type === 'azure') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('azure');
    const voiceName = normalized.voice || meta.defaultVoice;
    const lang = extractLocaleFromVoice(voiceName, 'zh-CN');
    const ratePct = Math.round((clampedRate - 1) * 100);
    const pitchPct = Math.round((normalized.pitch - 1) * 100);
    const useRoleSsml = consistentProsody
      && Boolean(context?.roleSpans?.length)
      && context!.roleSpans!.some(span => span.role !== 'narration');
    const ssml = useRoleSsml
      ? buildAzureRoleSsml(voiceName, lang, clampedRate, normalized.pitch, context!.roleSpans!)
      : `<speak version="1.0" xml:lang="${escapeXml(lang)}"><voice name="${escapeXml(voiceName)}"><prosody rate="${formatSignedPercent(ratePct)}" pitch="${formatSignedPercent(pitchPct)}">${escapeXml(text)}</prosody></voice></speak>`;
    return {
      url: validateHttpUrl(resolveAzureEndpoint(normalized, 'tts')),
      method: 'POST',
      headers: {
        'Ocp-Apim-Subscription-Key': apiKey,
        'Content-Type': 'application/ssml+xml',
        'X-Microsoft-OutputFormat': preferredFormat || meta.defaultFormat,
        'User-Agent': 'homura-reader'
      },
      body: ssml,
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'binary',
      preferredFormat
    };
  }

  if (normalized.type === 'google-cloud') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('google-cloud');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const voiceName = normalized.voice || meta.defaultVoice;
    const languageCode = extractLocaleFromVoice(voiceName, 'cmn-CN');
    const encoding = (preferredFormat || 'MP3').toUpperCase();
    const semitones = roundTo((normalized.pitch - 1) * 10, 1);
    return {
      url: validateHttpUrl(/\/text:synthesize$/i.test(base) ? base : `${base}/text:synthesize`),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey
      },
      body: JSON.stringify({
        input: { text },
        voice: { languageCode, name: voiceName },
        audioConfig: {
          audioEncoding: encoding,
          speakingRate: clampNumber(clampedRate, 0.25, 4.0, 1.0),
          pitch: clampNumber(semitones, -20, 20, 0)
        }
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'google-cloud-json',
      preferredFormat: encoding
    };
  }

  if (normalized.type === 'gpt-sovits') {
    const meta = getProviderCatalogItem('gpt-sovits');
    if (!normalized.refAudioPath.trim()) {
      throw new Error('请先填写 GPT-SoVITS 的参考音频路径（ref_audio_path）');
    }
    const url = validateHttpUrl(normalized.baseUrl || meta.defaultBaseUrl);
    const bodyPayload: Record<string, unknown> = {
      text,
      text_lang: normalized.voice || meta.defaultVoice || 'zh',
      ref_audio_path: normalized.refAudioPath.trim(),
      prompt_text: normalized.promptText,
      prompt_lang: normalized.promptLang || meta.defaultPromptLang || 'zh',
      media_type: (preferredFormat || 'wav').toLowerCase(),
      speed_factor: clampedRate
    };
    if (consistentProsody) {
      bodyPayload.seed = DEFAULT_TTS_SEED;
    }
    return {
      url,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'binary',
      preferredFormat: (preferredFormat || 'wav').toLowerCase()
    };
  }

  if (normalized.type === 'mimo') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('mimo');
    const model = normalized.model || meta.defaultModel;
    const isDesign = isMimoVoiceDesignModel(model);
    const isClone = isMimoVoiceCloneModel(model);
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const urlText = /\/chat\/completions(?:\?.*)?$/i.test(base)
      ? base
      : (/\/v\d+$/i.test(base) ? `${base}/chat/completions` : `${base}/v1/chat/completions`);
    const messages: Array<{ role: 'user' | 'assistant'; content: string }> = [];
    if (isDesign && !userStyle) {
      throw new Error('mimo-v2.5-tts-voicedesign 需先填写音色描述');
    }
    const effectiveStyle = buildMimoUserPrompt(userStyle, consistentProsody, context, { isDesign });
    if (effectiveStyle) {
      messages.push({ role: 'user', content: effectiveStyle });
    }
    messages.push({ role: 'assistant', content: text });
    const fmt = (preferredFormat || meta.defaultFormat || 'mp3').toLowerCase();
    let audioPayload: { format: string; voice?: string };
    if (isDesign) {
      audioPayload = { format: fmt };
    } else if (isClone) {
      if (!isAudioDataUri(normalized.voice)) {
        throw new Error('mimo-v2.5-tts-voiceclone 需先选择参考音频（MP3 / WAV）');
      }
      audioPayload = {
        format: fmt,
        voice: normalized.voice.trim()
      };
    } else {
      const voice = isAudioDataUri(normalized.voice)
        ? meta.defaultVoice
        : (normalized.voice || meta.defaultVoice);
      audioPayload = {
        format: fmt,
        voice
      };
    }
    return {
      url: validateHttpUrl(urlText),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages,
        audio: audioPayload
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'chat-audio-json',
      preferredFormat: fmt
    };
  }

  if (normalized.type === 'deepseek') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('deepseek');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const urlText = /\/tools\/tts(?:\?.*)?$/i.test(base)
      ? base
      : (/\/v\d+$/i.test(base) ? `${base}/tools/tts` : `${base}/v1/tools/tts`);
    const fmt = preferredFormat.toLowerCase() === 'pcm' ? 'pcm' : 'wav';
    return {
      url: validateHttpUrl(urlText),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        text,
        voice_id: normalized.voice || meta.defaultVoice || 'stella',
        format: fmt,
        filter_markdown: true
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'binary',
      preferredFormat: fmt
    };
  }

  if (normalized.type === 'custom') {
    const rendered = renderHttpTtsRequest(providerToLegacyPreset(normalized), text, clampedRate);
    return { ...rendered, responseMode: 'auto', preferredFormat };
  }

  if (normalized.type === 'openai' || normalized.type === 'step') {
    const base = normalized.baseUrl || getProviderCatalogItem(normalized.type).defaultBaseUrl;
    const url = validateHttpUrl(resolveOpenAiSpeechUrl(base));
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (normalized.apiKey) headers.Authorization = `Bearer ${normalized.apiKey}`;
    const model = normalized.model || getProviderCatalogItem(normalized.type).defaultModel || 'tts-1';
    const payload: Record<string, unknown> = {
      model,
      input: text,
      voice: normalized.voice || getProviderCatalogItem(normalized.type).defaultVoice || 'alloy',
      response_format: preferredFormat.toLowerCase(),
      speed: clampedRate
    };
    if (normalized.type === 'openai') {
      const supportsInstructions = /^gpt-4o/i.test(model);
      const effectiveInstructions = buildOpenAiInstructions(userStyle, consistentProsody, supportsInstructions, context);
      if (effectiveInstructions) {
        payload.instructions = effectiveInstructions;
      }
    }
    return {
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'binary',
      preferredFormat
    };
  }

  if (normalized.type === 'gemini') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('gemini');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const model = normalized.model || meta.defaultModel;
    const voice = normalized.voice || meta.defaultVoice;
    const url = validateHttpUrl(
      /:generateContent(?:\?.*)?$/i.test(base)
        ? base
        : `${base}/models/${encodeURIComponent(model)}:generateContent`
    );
    // Gemini TTS 端点不支持 temperature / systemInstruction（会报 400 INVALID_ARGUMENT），
    // 通过官方内联自然语言风格前缀锚定演播语气。
    const effectiveGeminiStyle = buildGeminiInlineStyle(userStyle, consistentProsody, context);
    const geminiText = effectiveGeminiStyle
      ? `${effectiveGeminiStyle.replace(/[:：\s]+$/, '')}:\n${text}`
      : text;
    return {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify({
        contents: [{ parts: [{ text: geminiText }] }],
        generationConfig: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: voice }
            }
          }
        }
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'gemini-json',
      preferredFormat: 'wav'
    };
  }

  if (normalized.type === 'minimax') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('minimax');
    const rawBase = normalized.baseUrl || meta.defaultBaseUrl;
    const parsed = new URL(validateHttpUrl(rawBase));
    if (normalized.groupId && !parsed.searchParams.has('GroupId')) {
      parsed.searchParams.set('GroupId', normalized.groupId);
    }
    return {
      url: parsed.toString(),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: normalized.model || meta.defaultModel,
        text,
        stream: false,
        voice_setting: {
          voice_id: normalized.voice || meta.defaultVoice,
          speed: clampedRate,
          vol: 1,
          pitch: 0
        },
        audio_setting: {
          format: preferredFormat.toLowerCase(),
          sample_rate: 32000,
          bitrate: 128000,
          channel: 1
        }
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'minimax-hex',
      preferredFormat
    };
  }

  if (normalized.type === 'qwen') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('qwen');
    const url = validateHttpUrl(normalized.baseUrl || meta.defaultBaseUrl);
    return {
      url,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: normalized.model || meta.defaultModel,
        input: {
          text,
          voice: normalized.voice || meta.defaultVoice
        }
      }),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: false,
      responseMode: 'qwen-json',
      preferredFormat: 'wav'
    };
  }

  if (normalized.type === 'elevenlabs') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('elevenlabs');
    const base = (normalized.baseUrl || meta.defaultBaseUrl).replace(/\/+$/, '');
    const voiceId = normalized.voice || meta.defaultVoice;
    const rawUrl = /\/text-to-speech\//i.test(base)
      ? base
      : `${base}/text-to-speech/${encodeURIComponent(voiceId)}`;
    const parsed = new URL(validateHttpUrl(rawUrl));
    if (preferredFormat && !parsed.searchParams.has('output_format')) {
      parsed.searchParams.set('output_format', preferredFormat);
    }
    const clampedElevenSpeed = roundTo(clampNumber(clampedRate, 0.7, 1.2, 1.0));
    const voiceSettings: Record<string, unknown> = {
      speed: clampedElevenSpeed
    };
    const bodyPayload: Record<string, unknown> = {
      text,
      model_id: normalized.model || meta.defaultModel,
      voice_settings: voiceSettings
    };
    if (consistentProsody) {
      voiceSettings.stability = resolveElevenLabsStability(context?.speechMix);
      bodyPayload.seed = DEFAULT_TTS_SEED;
      if (context?.previousText?.trim()) {
        bodyPayload.previous_text = context.previousText.trim();
      }
      if (context?.nextText?.trim()) {
        bodyPayload.next_text = context.nextText.trim();
      }
    }
    return {
      url: parsed.toString(),
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'xi-api-key': apiKey
      },
      body: JSON.stringify(bodyPayload),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: clampedElevenSpeed === clampedRate,
      responseMode: 'binary',
      preferredFormat
    };
  }

  if (normalized.type === 'fish-audio') {
    const apiKey = requireApiKey(normalized);
    const meta = getProviderCatalogItem('fish-audio');
    const url = validateHttpUrl(normalized.baseUrl || meta.defaultBaseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    if (normalized.model) headers.model = normalized.model;
    const body: Record<string, unknown> = {
      text,
      format: preferredFormat.toLowerCase(),
      prosody: { speed: clampedRate }
    };
    if (normalized.voice) body.reference_id = normalized.voice;
    return {
      url,
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      timeoutMs: normalized.timeoutMs,
      speedAppliedInRequest: true,
      responseMode: 'binary',
      preferredFormat
    };
  }

  // volcengine
  const apiKey = requireApiKey(normalized);
  const appId = normalized.appId.trim();
  if (!appId) throw new Error('请先填写火山引擎的 App ID');
  const meta = getProviderCatalogItem('volcengine');
  const url = validateHttpUrl(normalized.baseUrl || meta.defaultBaseUrl);
  return {
    url,
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      // 火山引擎 HTTP TTS 鉴权要求 Bearer;TOKEN（分号分隔）
      Authorization: `Bearer;${apiKey}`
    },
    body: JSON.stringify({
      app: {
        appid: appId,
        token: apiKey,
        cluster: normalized.cluster || meta.defaultCluster
      },
      user: { uid: 'homura-reader' },
      audio: {
        voice_type: normalized.voice || meta.defaultVoice,
        encoding: preferredFormat.toLowerCase(),
        speed_ratio: clampedRate
      },
      request: {
        reqid: createReqId(),
        text,
        text_type: 'plain',
        operation: 'query'
      }
    }),
    timeoutMs: normalized.timeoutMs,
    speedAppliedInRequest: true,
    responseMode: 'volcengine-json',
    preferredFormat
  };
}

export function hexToBytes(hex: string): Uint8Array {
  const cleaned = hex.replace(/\s+/g, '');
  if (!cleaned || cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(cleaned)) {
    throw new Error('Hex 音频数据格式无效');
  }
  const bytes = new Uint8Array(cleaned.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(cleaned.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

export function base64ToAudioBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!cleaned) throw new Error('Base64 音频数据为空');
  if (typeof atob === 'function') {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(cleaned, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  throw new Error('当前环境不支持 Base64 解码');
}

/** 为裸 16-bit signed LE PCM 音频补写标准 44 字节 RIFF/WAVE 头。 */
export function wrapPcm16AsWav(pcmBytes: Uint8Array, sampleRate = 24000, channels = 1): Uint8Array {
  const bitsPerSample = 16;
  const safeRate = Math.max(8000, Math.round(sampleRate || 24000));
  const safeChannels = Math.max(1, Math.round(channels || 1));
  const blockAlign = (safeChannels * bitsPerSample) / 8;
  const byteRate = safeRate * blockAlign;
  const headerSize = 44;
  const wav = new Uint8Array(headerSize + pcmBytes.byteLength);
  const view = new DataView(wav.buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) wav[offset + i] = str.charCodeAt(i);
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, safeChannels, true);
  view.setUint32(24, safeRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, pcmBytes.byteLength, true);
  wav.set(pcmBytes, headerSize);
  return wav;
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

function parseSampleRate(mimeType: string, fallback = 24000): number {
  const match = mimeType.match(/rate=(\d+)/i);
  if (!match) return fallback;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export type DecodedProviderAudio =
  | { bytes: Uint8Array; contentType: string }
  | { followUpUrl: string };

/** 按厂商响应协议将原始字节解码为可直接播放的音频字节或后续拉取 URL。 */
export function decodeProviderAudioResponse(
  bytes: Uint8Array,
  contentType: string,
  responseMode: TtsHttpResponseMode = 'binary',
  preferredFormat = 'mp3'
): DecodedProviderAudio {
  const lowerMime = String(contentType || '').toLowerCase();
  const isJson = lowerMime.includes('json');

  if (responseMode === 'binary') {
    const fmt = String(preferredFormat || '').toLowerCase();
    const isRiffWav = bytes.byteLength >= 4
      && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
    if ((fmt === 'pcm' || fmt === 'pcm16') && !isRiffWav) {
      return { bytes: wrapPcm16AsWav(bytes, 24000, 1), contentType: 'audio/wav' };
    }
    return { bytes, contentType: lowerMime.includes('audio/') ? contentType : formatToMime(preferredFormat) };
  }

  if (responseMode === 'auto' && !isJson) {
    return { bytes, contentType: lowerMime.includes('audio/') ? contentType : formatToMime(preferredFormat) };
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(decodeUtf8(bytes)) as Record<string, unknown>;
  } catch {
    if (responseMode === 'auto') {
      return { bytes, contentType: formatToMime(preferredFormat) };
    }
    throw new Error('TTS 服务返回了无法解析的 JSON 响应');
  }

  if (responseMode === 'chat-audio-json') {
    const errObj = parsed.error as Record<string, unknown> | undefined;
    if (errObj?.message) {
      throw new Error(`TTS 合成失败：${String(errObj.message)}`);
    }
    const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
    const firstChoice = choices[0] as Record<string, unknown> | undefined;
    const message = firstChoice?.message as Record<string, unknown> | undefined;
    const audio = message?.audio as Record<string, unknown> | undefined;
    const b64 = typeof audio?.data === 'string' ? audio.data : '';
    if (!b64) throw new Error('未在响应中检测到音频数据');
    const rawAudio = base64ToAudioBytes(b64);
    const fmt = String(preferredFormat || 'mp3').toLowerCase();
    const isRiffWav = rawAudio.byteLength >= 4
      && rawAudio[0] === 0x52 && rawAudio[1] === 0x49 && rawAudio[2] === 0x46 && rawAudio[3] === 0x46;
    if ((fmt === 'pcm' || fmt === 'pcm16') && !isRiffWav) {
      return { bytes: wrapPcm16AsWav(rawAudio, 24000, 1), contentType: 'audio/wav' };
    }
    return { bytes: rawAudio, contentType: formatToMime(fmt) };
  }

  if (responseMode === 'google-cloud-json') {
    const errObj = parsed.error as Record<string, unknown> | undefined;
    if (errObj?.message) {
      throw new Error(`Google Cloud 合成失败：${String(errObj.message)}`);
    }
    const b64 = typeof parsed.audioContent === 'string' ? parsed.audioContent : '';
    if (!b64) throw new Error('Google Cloud 未返回音频数据');
    return { bytes: base64ToAudioBytes(b64), contentType: formatToMime(preferredFormat) };
  }

  if (responseMode === 'gemini-json') {
    const candidates = Array.isArray(parsed.candidates) ? parsed.candidates : [];
    const firstCandidate = candidates[0] as Record<string, unknown> | undefined;
    const content = firstCandidate?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    for (const part of parts) {
      const inline = (part as Record<string, unknown>)?.inlineData as Record<string, unknown> | undefined;
      const b64 = typeof inline?.data === 'string' ? inline.data : '';
      if (!b64) continue;
      const inlineMime = String(inline?.mimeType || 'audio/L16;rate=24000');
      const rawAudio = base64ToAudioBytes(b64);
      if (/audio\/(?:l16|pcm)/i.test(inlineMime)) {
        const wav = wrapPcm16AsWav(rawAudio, parseSampleRate(inlineMime, 24000), 1);
        return { bytes: wav, contentType: 'audio/wav' };
      }
      return { bytes: rawAudio, contentType: inlineMime };
    }
    throw new Error('Gemini 未返回音频数据');
  }

  if (responseMode === 'minimax-hex') {
    const baseResp = parsed.base_resp as Record<string, unknown> | undefined;
    const statusCode = typeof baseResp?.status_code === 'number' ? baseResp.status_code : 0;
    if (statusCode !== 0) {
      const msg = String(baseResp?.status_msg || '未知错误');
      throw new Error(`MiniMax 合成失败（${statusCode}）：${msg}`);
    }
    const data = parsed.data as Record<string, unknown> | undefined;
    const hex = typeof data?.audio === 'string' ? data.audio : '';
    if (!hex) throw new Error('MiniMax 未返回音频数据');
    return { bytes: hexToBytes(hex), contentType: formatToMime(preferredFormat) };
  }

  if (responseMode === 'volcengine-json') {
    const code = typeof parsed.code === 'number' ? parsed.code : -1;
    if (code !== 3000) {
      const msg = String(parsed.message || '未知错误');
      throw new Error(`火山引擎合成失败（${code}）：${msg}`);
    }
    const b64 = typeof parsed.data === 'string' ? parsed.data : '';
    if (!b64) throw new Error('火山引擎未返回音频数据');
    return { bytes: base64ToAudioBytes(b64), contentType: formatToMime(preferredFormat) };
  }

  if (responseMode === 'qwen-json') {
    const output = parsed.output as Record<string, unknown> | undefined;
    const audioObj = output?.audio as Record<string, unknown> | undefined;
    if (typeof audioObj?.data === 'string' && audioObj.data.trim()) {
      return { bytes: base64ToAudioBytes(audioObj.data), contentType: formatToMime(preferredFormat || 'wav') };
    }
    if (typeof audioObj?.url === 'string' && audioObj.url.trim()) {
      return { followUpUrl: validateHttpUrl(audioObj.url) };
    }
    const errMsg = typeof parsed.message === 'string' ? parsed.message : '';
    throw new Error(errMsg ? `Qwen 合成失败：${errMsg}` : 'Qwen 未返回音频数据');
  }

  // auto JSON 提取兜底
  const output = parsed.output as Record<string, unknown> | undefined;
  const outputAudio = output?.audio as Record<string, unknown> | undefined;
  if (typeof outputAudio?.data === 'string' && outputAudio.data.trim()) {
    return { bytes: base64ToAudioBytes(outputAudio.data), contentType: formatToMime(preferredFormat) };
  }
  if (typeof outputAudio?.url === 'string' && outputAudio.url.trim()) {
    return { followUpUrl: validateHttpUrl(outputAudio.url) };
  }
  const nestedData = parsed.data as Record<string, unknown> | undefined;
  if (typeof nestedData?.audio === 'string' && nestedData.audio.trim()) {
    const str = nestedData.audio.trim();
    return /^[0-9a-fA-F]+$/.test(str) && str.length % 2 === 0
      ? { bytes: hexToBytes(str), contentType: formatToMime(preferredFormat) }
      : { bytes: base64ToAudioBytes(str), contentType: formatToMime(preferredFormat) };
  }
  if (typeof parsed.audio === 'string' && parsed.audio.trim()) {
    return { bytes: base64ToAudioBytes(parsed.audio), contentType: formatToMime(preferredFormat) };
  }
  if (typeof parsed.data === 'string' && parsed.data.trim()) {
    return { bytes: base64ToAudioBytes(parsed.data), contentType: formatToMime(preferredFormat) };
  }
  throw new Error('自定义 HTTP 响应 JSON 中未找到可识别的音频字段');
}
