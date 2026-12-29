import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  LOCAL_TTS_MODEL_CATALOG,
  encodePcm16ChunksToWavBlob,
  getLocalKokoroVoices,
  getLocalTtsModelMeta,
  resolveKokoroSpeakerId,
  resolveQwen3TtsLang,
  validateLocalTtsMirrorUrl
} from '../src/services/ttsLocalModels.ts';
import {
  createDefaultProvider,
  isProviderRemoteOnline,
  renderProviderHttpRequest,
  resolveQwen3SamplingParams,
  summarizeProvider
} from '../src/services/ttsProviders.ts';

test('LOCAL_TTS_MODEL_CATALOG 与音色映射覆盖中英主力、日语多语与 Qwen3 旗舰模型', () => {
  assert.equal(LOCAL_TTS_MODEL_CATALOG.length, 3);
  assert.equal(getLocalTtsModelMeta('kokoro-zh-v1_1').defaultVoice, '3');
  assert.equal(getLocalTtsModelMeta('kokoro-multi-v1_0').defaultVoice, '37');
  assert.equal(getLocalTtsModelMeta('qwen3-tts-0_6b-base').providerType, 'local-qwen3');
  assert.equal(getLocalTtsModelMeta('qwen3-tts-0_6b-base').defaultVoice, 'auto');

  const zhVoices = getLocalKokoroVoices('kokoro-zh-v1_1');
  assert.ok(zhVoices.some(v => v.value === '3' && v.lang === 'zh'));
  assert.ok(zhVoices.some(v => v.value === '59' && v.lang === 'zh'));

  const jaVoices = getLocalKokoroVoices('kokoro-multi-v1_0');
  assert.ok(jaVoices.some(v => v.value === '37' && v.lang === 'ja'));
  assert.ok(jaVoices.some(v => v.value === '45' && v.lang === 'zh'));

  assert.equal(resolveKokoroSpeakerId('kokoro-zh-v1_1', '59'), 59);
  assert.equal(resolveKokoroSpeakerId('kokoro-multi-v1_0', 'jf_alpha'), 37);
  assert.equal(resolveKokoroSpeakerId('kokoro-zh-v1_1', 'invalid'), 3);
  assert.equal(resolveKokoroSpeakerId('kokoro-zh-v1_1', '999'), 3);
});

test('validateLocalTtsMirrorUrl 严格拦截非 HTTPS、凭据与路径穿越', () => {
  assert.deepEqual(validateLocalTtsMirrorUrl(''), { ok: true, value: '' });
  assert.deepEqual(
    validateLocalTtsMirrorUrl('https://gh-proxy.com/'),
    { ok: true, value: 'https://gh-proxy.com' }
  );
  assert.equal(validateLocalTtsMirrorUrl('http://insecure.example').ok, false);
  assert.equal(validateLocalTtsMirrorUrl('https://user:pass@proxy.example').ok, false);
  assert.equal(validateLocalTtsMirrorUrl('https://proxy.example/../bad').ok, false);
  assert.equal(validateLocalTtsMirrorUrl('https://proxy.example?a=1').ok, false);
});

test('local-kokoro 提供商归类为本地离线并正确生成摘要', () => {
  const prov = createDefaultProvider('local-kokoro');
  assert.equal(prov.type, 'local-kokoro');
  assert.equal(prov.model, 'kokoro-zh-v1_1');
  assert.equal(prov.voice, '3');
  assert.equal(isProviderRemoteOnline(prov), false);
  assert.match(summarizeProvider(prov), /v1\.1/);
  assert.match(summarizeProvider(prov), /zf_001/);
  assert.throws(() => renderProviderHttpRequest(prov, '测试'), /原生推理/);
});

test('local-qwen3 提供商、语种自动识别与采样参数分层正确', () => {
  const prov = createDefaultProvider('local-qwen3');
  assert.equal(prov.type, 'local-qwen3');
  assert.equal(prov.model, 'qwen3-tts-0_6b-base');
  assert.equal(prov.voice, 'auto');
  assert.equal(isProviderRemoteOnline(prov), false);
  assert.match(summarizeProvider(prov), /Qwen3 0\.6B/);
  assert.throws(() => renderProviderHttpRequest(prov, '测试'), /原生推理/);

  const withClone = { ...prov, refAudioPath: 'a1b2c3d4e5f60708.wav' };
  assert.match(summarizeProvider(withClone), /克隆/);

  assert.equal(resolveQwen3TtsLang('auto', '你好，欢迎来到夜之城'), 'zh');
  assert.equal(resolveQwen3TtsLang('auto', 'こんにちは、世界'), 'ja');
  assert.equal(resolveQwen3TtsLang('auto', '안녕하세요'), 'ko');
  assert.equal(resolveQwen3TtsLang('auto', 'Hello world'), 'en');
  assert.equal(resolveQwen3TtsLang('ja', 'Hello'), 'ja');
  assert.equal(resolveQwen3TtsLang('invalid', '你好'), 'zh');

  assert.deepEqual(resolveQwen3SamplingParams(true, 'narration'), { seed: 42, temperature: 0.62 });
  assert.deepEqual(resolveQwen3SamplingParams(true, 'monologue'), { seed: 42, temperature: 0.68 });
  assert.deepEqual(resolveQwen3SamplingParams(true, 'mixed'), { seed: 42, temperature: 0.74 });
  assert.deepEqual(resolveQwen3SamplingParams(true, 'dialogue'), { seed: 42, temperature: 0.8 });
  assert.deepEqual(resolveQwen3SamplingParams(false, 'narration'), { seed: -1, temperature: 0.8 });
});

test('encodePcm16ChunksToWavBlob 生成合法 44 字节 WAV 头并完整拼接 PCM 负载', () => {
  const c1 = new Uint8Array([0x00, 0x00, 0xff, 0x7f]);
  const c2 = new Uint8Array([0x00, 0x80]);
  const wav = encodePcm16ChunksToWavBlob([c1, c2], 24_000);
  assert.equal(wav.byteLength, 44 + 6);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  assert.equal(String.fromCharCode(...wav.slice(36, 40)), 'data');
  const view = new DataView(wav.buffer);
  assert.equal(view.getUint32(4, true), 36 + 6);
  assert.equal(view.getUint32(24, true), 24_000);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual(Array.from(wav.slice(44)), [0x00, 0x00, 0xff, 0x7f, 0x00, 0x80]);
});

test('Kokoro 模型预估体积与 2026-12-26 上游资产及 Rust 规格保持一致', () => {
  const zhBytes = getLocalTtsModelMeta('kokoro-zh-v1_1').approxBytes;
  const multiBytes = getLocalTtsModelMeta('kokoro-multi-v1_0').approxBytes;
  assert.equal(zhBytes, 147_082_503);
  assert.equal(multiBytes, 132_371_493);

  const rustSource = readFileSync(
    new URL('../src-tauri/src/tts_local.rs', import.meta.url),
    'utf8'
  );
  const parseApproxBytes = constName => {
    const match = rustSource.match(
      new RegExp(`const ${constName}: AssetSpec = AssetSpec \\{[\\s\\S]*?approx_bytes:\\s*([0-9_]+)\\s*,`)
    );
    assert.ok(match, `未在 tts_local.rs 中找到 ${constName}.approx_bytes`);
    return Number(match[1].replaceAll('_', ''));
  };

  assert.equal(zhBytes, parseApproxBytes('MODEL_KOKORO_ZH_SPEC'));
  assert.equal(multiBytes, parseApproxBytes('MODEL_KOKORO_MULTI_SPEC'));
});
