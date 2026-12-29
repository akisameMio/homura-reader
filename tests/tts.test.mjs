import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import {
  collectActiveTtsHighlightRects,
  extractSentencePrefixAtCharIndex,
  isPointInHoverRects,
  mergeLineRects,
  separateAdjacentLineRects,
  trimFullwidthPunctuationEdges
} from '../src/services/ttsHighlight.ts';
import {
  extractChapterSegments,
  findSegmentByTextPrefix,
  isDecorativeOnlyText,
  normalizeReadableText
} from '../src/services/ttsText.ts';
import { TTS_BREAKPOINT_LIMIT } from '../src/services/ttsConstraints.ts';
import {
  createDefaultHttpPreset,
  normalizeHttpPreset,
  renderHttpTtsRequest
} from '../src/services/ttsHttpTemplate.ts';
import {
  createMemoryStorageAdapter,
  createSessionOnlyCredentialVaultAdapter,
  createTtsSettingsRepository,
  normalizeBreakpoints,
  normalizeTtsSettings,
  TTS_PRESETS_STORAGE_KEY,
  TTS_PROVIDERS_STORAGE_KEY
} from '../src/services/ttsSettings.ts';
import {
  TTS_PROVIDER_CATALOG,
  createDefaultProvider,
  decodeProviderAudioResponse,
  generateProviderId,
  getDefaultPreviewText,
  getProviderCatalogItem,
  hexToBytes,
  isProviderRemoteOnline,
  migrateLegacyToProviders,
  parseProviderVoiceListResponse,
  renderProviderHttpRequest,
  renderProviderVoiceListRequest,
  summarizeProvider,
  wrapPcm16AsWav
} from '../src/services/ttsProviders.ts';
import {
  createAudioBlobCache,
  createTtsEngine,
  formatTtsError,
  resolveAudioPlaybackRate
} from '../src/services/ttsEngines.ts';
import {
  TTS_VOICE_PACKS_STORAGE_KEY,
  clearTtsVoicePacksMemory,
  parseServerVoicePacksResponse,
  parseVoicePackArchive,
  parseVoicePackManifestJson,
  readTtsVoicePacks,
  resolveVoicePackDiscoveryUrl,
  voicePackToProvider,
  writeTtsVoicePacks
} from '../src/services/ttsVoicePacks.ts';
import JSZip from 'jszip';

test('ttsText: 默认跳过 rt/rp 与噪音节点，保留正文并过滤装饰行', () => {
  const html = `
    <head><title>忽略标题</title></head>
    <style>.a { color: red; }</style>
    <script>console.log('ignored')</script>
    <svg><text>SVG文本</text></svg>
    <div class="reader-chapter"><h2>第一章</h2></div>
    <p>「她走进了<ruby>后宫<rp>(</rp><rt>こうきゅう</rt><rp>)</rp></ruby><sup>[1]</sup>。」</p>
    <p>***</p>
    <p>──────</p>
    <p>===</p>
    <p>···</p>
    <p><a data-homura-noteref="1">注1</a>门外飘着细雨。</p>
  `;
  const segments = extractChapterSegments(html, 0);
  const combined = segments.map(s => s.text).join('|');
  assert.equal(combined, '「她走进了后宫。」|门外飘着细雨。');
  assert.equal(segments[0].chapterIndex, 0);
  assert.equal(segments[0].index, 0);
  assert.equal(segments[1].index, 1);
  assert.equal(isDecorativeOnlyText('□□□'), true);
  assert.equal(isDecorativeOnlyText('...'), true);
  assert.equal(normalizeReadableText('你\u200b好\u3000世界'), '你好 世界');
});

test('ttsText: preferRubyText 为 true 时优先朗读 rt 假名并跳过 rp', () => {
  const html = '<p><ruby>漢<rp>(</rp><rt>かん</rt><rp>)</rp></ruby><ruby>字<rt>じ</rt></ruby>を読む。</p>';
  const base = extractChapterSegments(html, 2, { preferRubyText: false });
  const ruby = extractChapterSegments(html, 2, { preferRubyText: true });
  assert.equal(base[0].text, '漢字を読む。');
  assert.equal(ruby[0].text, 'かんじを読む。');
  assert.equal(ruby[0].chapterIndex, 2);
});

test('ttsText: 保留非纯角标 sup 文本，跳过纯数字脚注 sup', () => {
  const html = '<p>能量公式是 E=mc<sup>2</sup><sup>[12]</sup> 很好记。第二句还有<sup>注</sup>。</p>';
  const segments = extractChapterSegments(html, 0);
  // 2 属于纯角标数字会被跳过，注 含汉字会保留
  assert.match(segments[0].text, /E=mc/);
  assert.doesNotMatch(segments[0].text, /\[12\]/);
  assert.match(segments[1].text, /注/);
});

test('ttsText: 中日英句末切分、缩写保护、超长句二次切分与短标点合并', () => {
  const html = [
    '<p>Dr. Smith arrived at 9 a.m. He smiled! Did you hear? Yes.</p>',
    '<p>第一句。！</p>',
    `<p>${'清晨的阳光洒在石板路上，微风轻轻拂过庭院里的樱花树，'.repeat(8)}一切都安静极了。</p>`
  ].join('');
  const segments = extractChapterSegments(html, 1, { maxSegmentLength: 80 });
  assert.ok(segments.some(s => s.text === 'Dr. Smith arrived at 9 a.m.'));
  assert.ok(segments.some(s => s.text === 'He smiled!'));
  assert.ok(segments.some(s => s.text === 'Did you hear?'));
  assert.ok(segments.some(s => s.text === 'Yes.'));
  // 纯标点片段 "！" 会合并进 "第一句。"
  assert.ok(segments.some(s => s.text === '第一句。！'));
  // 超长句被拆分且均不超过上限
  for (const seg of segments) {
    assert.ok(seg.text.length <= 80, `segment exceeded max length: ${seg.text.length} ${seg.text}`);
  }
});

test('ttsText: findSegmentByTextPrefix 支持句首、句中与去标点匹配', () => {
  const segments = extractChapterSegments('<p>第一句开始。猫猫拿起药草仔细端详。最后一句收尾。</p>', 0);
  assert.equal(findSegmentByTextPrefix(segments, '猫猫拿起'), 1);
  assert.equal(findSegmentByTextPrefix(segments, '药草仔细端详'), 1);
  assert.equal(findSegmentByTextPrefix(segments, '最后一句'), 2);
  assert.equal(findSegmentByTextPrefix(segments, '不存在的文本'), -1);
});

test('ttsSettings: 归一化 clamp 与预设增删、断点上限淘汰', () => {
  const s = normalizeTtsSettings({
    engine: 'http',
    rate: 9,
    pitch: 0.1,
    volume: -2,
    preferRubyText: true,
    activePresetId: ' p1 '
  });
  assert.deepEqual(s, {
    engine: 'http',
    voiceId: '',
    rate: 3.0,
    pitch: 0.5,
    volume: 0,
    preferRubyText: true,
    activePresetId: 'p1'
  });

  const p1 = createDefaultHttpPreset({ id: 'p1', name: 'A', timeoutMs: 10 });
  assert.equal(p1.timeoutMs, 1000);
  const p2 = normalizeHttpPreset({ id: 'p2', name: 'B', mode: 'custom', method: 'INVALID', timeoutMs: 999999 });
  assert.equal(p2.method, 'POST');
  assert.equal(p2.timeoutMs, 120000);

  const repo = createTtsSettingsRepository({
    storage: createMemoryStorageAdapter(),
    vault: createSessionOnlyCredentialVaultAdapter()
  });
  repo.savePreset(p1);
  repo.savePreset(p2);
  assert.equal(repo.getSnapshot().presets.length, 2);
  repo.savePreset({ ...p1, name: 'A2' });
  assert.equal(repo.getSnapshot().presets.find(i => i.id === 'p1')?.name, 'A2');
  repo.deletePreset('p1');
  assert.deepEqual(repo.getSnapshot().presets.map(i => i.id), ['p2']);

  let bps = [];
  for (let i = 0; i < TTS_BREAKPOINT_LIMIT + 15; i++) {
    bps = repo.saveBreakpoint({
      bookId: `book_${i}`,
      chapterIndex: 0,
      segmentIndex: i,
      textPrefix: `prefix ${i}`,
      updatedAt: i + 1
    });
  }
  assert.equal(bps.length, TTS_BREAKPOINT_LIMIT);
  assert.equal(bps[0].bookId, `book_${TTS_BREAKPOINT_LIMIT + 14}`);
  assert.equal(normalizeBreakpoints(bps).some(item => item.bookId === 'book_0'), false);
});

test('ttsSettings: renderHttpTtsRequest OpenAI 与自定义模板安全转义引号/换行', () => {
  const trickyText = '她说："你好\\世界"\n第二行';
  const openai = createDefaultHttpPreset({
    mode: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'tts-1',
    voice: 'nova',
    responseFormat: 'mp3'
  });
  const req1 = renderHttpTtsRequest(openai, trickyText, 1.5);
  assert.equal(req1.url, 'https://api.example.com/v1/audio/speech');
  assert.equal(req1.method, 'POST');
  assert.equal(req1.headers.Authorization, 'Bearer sk-test');
  assert.equal(req1.speedAppliedInRequest, true);
  const parsed1 = JSON.parse(req1.body);
  assert.equal(parsed1.input, trickyText);
  assert.equal(parsed1.speed, 1.5);

  const customPost = normalizeHttpPreset({
    id: 'c1',
    mode: 'custom',
    method: 'POST',
    baseUrl: 'https://tts.local/speak?v={{voice}}',
    headersJson: '{"X-Key":"{{apiKey}}"}',
    apiKey: 'k123',
    voice: 'zh-CN 温柔',
    bodyTemplate: '{"text":"{{text}}","voice":"{{voice}}","speed":{{speed}}}'
  });
  const req2 = renderHttpTtsRequest(customPost, trickyText, 1.25);
  assert.equal(req2.url, 'https://tts.local/speak?v=zh-CN%20%E6%B8%A9%E6%9F%94');
  assert.equal(req2.headers['X-Key'], 'k123');
  const parsed2 = JSON.parse(req2.body);
  assert.equal(parsed2.text, trickyText);
  assert.equal(parsed2.speed, 1.25);

  const customGet = normalizeHttpPreset({
    id: 'c2',
    mode: 'custom',
    method: 'GET',
    baseUrl: 'https://tts.local/get?text={{text}}&voice={{voice}}'
  });
  const req3 = renderHttpTtsRequest(customGet, '你好 世界', 1.2);
  assert.equal(req3.body, null);
  assert.equal(req3.speedAppliedInRequest, false);
  assert.equal(req3.url, 'https://tts.local/get?text=%E4%BD%A0%E5%A5%BD%20%E4%B8%96%E7%95%8C&voice=alloy');

  assert.throws(() => renderHttpTtsRequest(
    normalizeHttpPreset({ id: 'bad', mode: 'custom', baseUrl: 'file:///etc/passwd' }),
    'hi',
    1
  ));
});

test('ttsEngines: 内存音频缓存 LRU/字节上限回收与播放速率计算', () => {
  const evicted = [];
  const cache = createAudioBlobCache({
    maxEntries: 2,
    maxBytes: 100,
    onEvict: (entry, key) => evicted.push(`${key}:${entry.url}`)
  });
  cache.set('k1', { url: 'blob:1', size: 40 });
  cache.set('k2', { url: 'blob:2', size: 40 });
  assert.equal(cache.size, 2);
  assert.equal(cache.totalBytes, 80);

  // 访问 k1 使其成为最新，插入 k3 应淘汰 k2
  assert.equal(cache.get('k1')?.url, 'blob:1');
  cache.set('k3', { url: 'blob:3', size: 40 });
  assert.equal(cache.has('k2'), false);
  assert.equal(cache.has('k1'), true);
  assert.equal(cache.has('k3'), true);
  assert.equal(cache.hasUrl('blob:1'), true);
  assert.equal(cache.hasUrl('blob:2'), false);
  assert.deepEqual(evicted, ['k2:blob:2']);

  // 单条超限直接拒绝并触发回收回调
  cache.set('huge', { url: 'blob:huge', size: 200 });
  assert.equal(cache.has('huge'), false);
  assert.equal(evicted.includes('huge:blob:huge'), true);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.totalBytes, 0);

  assert.equal(resolveAudioPlaybackRate(1.5, true), 1.0);
  assert.equal(resolveAudioPlaybackRate(1.5, false), 1.5);
  assert.equal(resolveAudioPlaybackRate(5.0, false), 3.0);
  assert.equal(formatTtsError(new Error('network down')), 'network down');
  assert.equal(formatTtsError('出错了'), '出错了');
  assert.equal(formatTtsError(null), '朗读服务调用失败');
});

test('ttsProviders: 旧配置迁移、多系统卡片与保底防删空', () => {
  assert.equal(TTS_PROVIDER_CATALOG.length, 18);
  const legacySettings = normalizeTtsSettings({
    engine: 'http',
    voiceId: 'ja-JP',
    rate: 1.35,
    pitch: 1.1,
    activePresetId: 'p1'
  });
  const legacyPresets = [
    createDefaultHttpPreset({ id: 'p1', name: '旧 OpenAI', apiKey: 'sk-old' }),
    createDefaultHttpPreset({ id: 'p2', name: '旧自定义', mode: 'custom', baseUrl: 'https://tts.local/say' })
  ];
  const migrated = migrateLegacyToProviders(legacySettings, legacyPresets);
  assert.equal(migrated.length, 3);
  assert.equal(migrated[0].type, 'system');
  assert.equal(migrated[0].voiceId, 'ja-JP');
  assert.equal(migrated[1].id, 'p1');
  assert.equal(migrated[1].rate, 1.35);
  assert.equal(migrated[2].type, 'custom');

  // 支持多张系统 TTS 卡片，且禁止删空最后 1 张
  const sys1 = createDefaultProvider('system', { id: 's1', name: '中文系统', rate: 1.0 });
  const sys2 = createDefaultProvider('system', { id: 's2', name: '日语慢速', rate: 0.8 });
  const repo = createTtsSettingsRepository({
    storage: createMemoryStorageAdapter({
      [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([sys1])
    }),
    vault: createSessionOnlyCredentialVaultAdapter()
  });
  repo.saveProvider(sys2);
  assert.equal(repo.getSnapshot().providers.length, 2);
  assert.equal(repo.deleteProvider('s2'), true);
  assert.equal(repo.getSnapshot().providers.length, 1);
  assert.equal(repo.deleteProvider('s1'), false);
  assert.equal(repo.getSnapshot().providers.length, 1);
});

test('ttsProviders: 10 家真实协议请求构造', () => {
  assert.throws(() => renderProviderHttpRequest(createDefaultProvider('system'), 'hi'));

  const openaiReq = renderProviderHttpRequest(
    createDefaultProvider('openai', { apiKey: 'sk-o', voice: 'nova', model: 'gpt-4o-mini-tts' }),
    '你好',
    1.2
  );
  assert.equal(openaiReq.url, 'https://api.openai.com/v1/audio/speech');
  assert.equal(openaiReq.headers.Authorization, 'Bearer sk-o');
  assert.equal(JSON.parse(openaiReq.body).voice, 'nova');
  assert.equal(openaiReq.responseMode, 'binary');

  const geminiReq = renderProviderHttpRequest(
    createDefaultProvider('gemini', { apiKey: 'gm-key', voice: 'Kore', model: 'gemini-2.5-flash-preview-tts' }),
    'Hello'
  );
  assert.match(geminiReq.url, /models\/gemini-2\.5-flash-preview-tts:generateContent$/);
  assert.equal(geminiReq.headers['x-goog-api-key'], 'gm-key');
  assert.equal(geminiReq.responseMode, 'gemini-json');
  assert.equal(geminiReq.speedAppliedInRequest, false);

  const minimaxReq = renderProviderHttpRequest(
    createDefaultProvider('minimax', { apiKey: 'mm-key', groupId: 'g123', voice: 'v-mm' }),
    '测试',
    1.1
  );
  assert.match(minimaxReq.url, /GroupId=g123/);
  assert.equal(minimaxReq.responseMode, 'minimax-hex');

  const qwenReq = renderProviderHttpRequest(
    createDefaultProvider('qwen', { apiKey: 'qw-key', voice: 'Cherry' }),
    '你好'
  );
  assert.equal(qwenReq.headers.Authorization, 'Bearer qw-key');
  assert.equal(qwenReq.responseMode, 'qwen-json');

  const elevenReq = renderProviderHttpRequest(
    createDefaultProvider('elevenlabs', { apiKey: 'el-key', voice: 'voice 1', responseFormat: 'mp3_44100_128' }),
    'Hi',
    1.1
  );
  assert.match(elevenReq.url, /\/text-to-speech\/voice%201\?output_format=mp3_44100_128$/);
  assert.equal(elevenReq.headers['xi-api-key'], 'el-key');

  const fishReq = renderProviderHttpRequest(
    createDefaultProvider('fish-audio', { apiKey: 'fa-key', voice: 'ref-9', model: 's1' }),
    '鱼音',
    1.3
  );
  assert.equal(fishReq.headers.model, 's1');
  assert.equal(JSON.parse(fishReq.body).reference_id, 'ref-9');

  const volcReq = renderProviderHttpRequest(
    createDefaultProvider('volcengine', { apiKey: 'vt-key', appId: 'app-1', cluster: 'volcano_tts', voice: 'BV700' }),
    '火山',
    1.0
  );
  assert.equal(volcReq.headers.Authorization, 'Bearer;vt-key');
  assert.equal(JSON.parse(volcReq.body).app.appid, 'app-1');
  assert.equal(volcReq.responseMode, 'volcengine-json');

  const stepReq = renderProviderHttpRequest(
    createDefaultProvider('step', { apiKey: 'st-key', voice: 'cixingnansheng' }),
    '阶跃',
    1.0
  );
  assert.equal(stepReq.url, 'https://api.stepfun.com/v1/audio/speech');
  assert.equal(stepReq.headers.Authorization, 'Bearer st-key');

  const customReq = renderProviderHttpRequest(
    createDefaultProvider('custom', {
      baseUrl: 'https://tts.example/api',
      apiKey: 'ck',
      voice: 'cv',
      bodyTemplate: '{"t":"{{text}}","k":"{{apiKey}}","v":"{{voice}}"}'
    }),
    'hi "there"'
  );
  assert.equal(customReq.responseMode, 'auto');
  assert.deepEqual(JSON.parse(customReq.body), { t: 'hi "there"', k: 'ck', v: 'cv' });
});

test('ttsProviders: Gemini PCM→WAV、MiniMax Hex、火山 Base64 与 Qwen 解码', () => {
  const pcm = new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]);
  const wav = wrapPcm16AsWav(pcm, 24000, 1);
  assert.equal(wav.byteLength, 44 + pcm.byteLength);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF');
  assert.equal(new TextDecoder().decode(wav.slice(8, 12)), 'WAVE');
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 24000);

  const geminiJson = new TextEncoder().encode(JSON.stringify({
    candidates: [{
      content: {
        parts: [{
          inlineData: {
            mimeType: 'audio/L16;codec=pcm;rate=24000',
            data: Buffer.from(pcm).toString('base64')
          }
        }]
      }
    }]
  }));
  const geminiDecoded = decodeProviderAudioResponse(geminiJson, 'application/json', 'gemini-json', 'wav');
  assert.equal('bytes' in geminiDecoded, true);
  assert.equal(geminiDecoded.contentType, 'audio/wav');
  assert.equal(geminiDecoded.bytes.byteLength, 44 + pcm.byteLength);

  assert.deepEqual(Array.from(hexToBytes('dead beef')), [0xde, 0xad, 0xbe, 0xef]);
  const minimaxOk = new TextEncoder().encode(JSON.stringify({
    base_resp: { status_code: 0, status_msg: 'ok' },
    data: { audio: '49443303' }
  }));
  const minimaxDecoded = decodeProviderAudioResponse(minimaxOk, 'application/json', 'minimax-hex', 'mp3');
  assert.equal('bytes' in minimaxDecoded, true);
  assert.deepEqual(Array.from(minimaxDecoded.bytes), [0x49, 0x44, 0x33, 0x03]);

  const minimaxErr = new TextEncoder().encode(JSON.stringify({
    base_resp: { status_code: 1004, status_msg: 'invalid key' }
  }));
  assert.throws(() => decodeProviderAudioResponse(minimaxErr, 'application/json', 'minimax-hex', 'mp3'), /1004/);

  const volcOk = new TextEncoder().encode(JSON.stringify({
    code: 3000,
    data: Buffer.from([1, 2, 3]).toString('base64')
  }));
  const volcDecoded = decodeProviderAudioResponse(volcOk, 'application/json', 'volcengine-json', 'mp3');
  assert.equal('bytes' in volcDecoded, true);
  assert.deepEqual(Array.from(volcDecoded.bytes), [1, 2, 3]);

  const volcErr = new TextEncoder().encode(JSON.stringify({ code: 4001, message: 'bad token' }));
  assert.throws(() => decodeProviderAudioResponse(volcErr, 'application/json', 'volcengine-json', 'mp3'), /4001/);

  const qwenUrl = new TextEncoder().encode(JSON.stringify({
    output: { audio: { url: 'https://dashscope.aliyuncs.com/audio/demo.wav' } }
  }));
  const qwenUrlDecoded = decodeProviderAudioResponse(qwenUrl, 'application/json', 'qwen-json', 'wav');
  assert.equal('followUpUrl' in qwenUrlDecoded, true);
  assert.equal(qwenUrlDecoded.followUpUrl, 'https://dashscope.aliyuncs.com/audio/demo.wav');

  const qwenB64 = new TextEncoder().encode(JSON.stringify({
    output: { audio: { data: Buffer.from([9, 8, 7]).toString('base64') } }
  }));
  const qwenB64Decoded = decodeProviderAudioResponse(qwenB64, 'application/json', 'qwen-json', 'wav');
  assert.equal('bytes' in qwenB64Decoded, true);
  assert.deepEqual(Array.from(qwenB64Decoded.bytes), [9, 8, 7]);
});

test('ttsProviders: 谷歌翻译、Azure、Google Cloud、GPT-SoVITS 协议与音色列表解析', () => {
  // 谷歌翻译免 Key 公开接口 + 200 字安全截断
  const gtProv = createDefaultProvider('google-translate', { voice: 'ja' });
  assert.equal(isProviderRemoteOnline(gtProv), true);
  assert.equal(getDefaultPreviewText(gtProv), 'こんにちは。これは朗読のテストです。');
  const gtReq = renderProviderHttpRequest(gtProv, 'あ'.repeat(250));
  assert.equal(gtReq.method, 'GET');
  const gtUrl = new URL(gtReq.url);
  assert.equal(gtUrl.searchParams.get('tl'), 'ja');
  assert.equal(gtUrl.searchParams.get('q').length, 200);
  assert.equal(gtReq.speedAppliedInRequest, false);

  // 微软 Azure Speech 官方 REST SSML（XML 转义）+ 音色列表
  const azProv = createDefaultProvider('azure', { apiKey: 'az-key', region: 'japaneast', voice: 'ja-JP-NanamiNeural' });
  const azReq = renderProviderHttpRequest(azProv, 'A & B <tag>', 1.25);
  assert.equal(azReq.url, 'https://japaneast.tts.speech.microsoft.com/cognitiveservices/v1');
  assert.equal(azReq.headers['Ocp-Apim-Subscription-Key'], 'az-key');
  assert.match(azReq.body, /xml:lang="ja-JP"/);
  assert.match(azReq.body, /rate="\+25%"/);
  assert.match(azReq.body, /A &amp; B &lt;tag&gt;/);
  const azVoicesReq = renderProviderVoiceListRequest(azProv);
  assert.equal(azVoicesReq.url, 'https://japaneast.tts.speech.microsoft.com/cognitiveservices/voices/list');
  const azVoices = parseProviderVoiceListResponse('azure', JSON.stringify([
    { ShortName: 'ja-JP-NanamiNeural', LocalName: '七海', Locale: 'ja-JP', Gender: 'Female' },
    { ShortName: 'zh-CN-XiaoxiaoNeural', LocalName: '晓晓', Locale: 'zh-CN', Gender: 'Female' }
  ]));
  assert.equal(azVoices.length, 2);
  assert.equal(azVoices[0].id, 'ja-JP-NanamiNeural');

  // Google Cloud TTS 官方 REST + JSON Base64 解码 + 音色列表
  const gcProv = createDefaultProvider('google-cloud', { apiKey: 'gc-key', voice: 'ja-JP-Neural2-B', responseFormat: 'MP3' });
  const gcReq = renderProviderHttpRequest(gcProv, 'テスト', 1.1);
  assert.equal(gcReq.url, 'https://texttospeech.googleapis.com/v1/text:synthesize');
  assert.equal(gcReq.headers['X-Goog-Api-Key'], 'gc-key');
  assert.equal(gcReq.responseMode, 'google-cloud-json');
  const gcDecoded = decodeProviderAudioResponse(
    new TextEncoder().encode(JSON.stringify({ audioContent: Buffer.from([4, 5, 6]).toString('base64') })),
    'application/json',
    'google-cloud-json',
    'MP3'
  );
  assert.equal('bytes' in gcDecoded, true);
  assert.deepEqual(Array.from(gcDecoded.bytes), [4, 5, 6]);
  const gcVoices = parseProviderVoiceListResponse('google-cloud', JSON.stringify({
    voices: [{ name: 'cmn-CN-Wavenet-A', languageCodes: ['cmn-CN'], ssmlGender: 'FEMALE' }]
  }));
  assert.equal(gcVoices[0].lang, 'cmn-CN');

  // GPT-SoVITS 本地自托管（不弹在线隐私横幅）
  const svProv = createDefaultProvider('gpt-sovits', { refAudioPath: '/tmp/ref.wav', promptText: 'hi', voice: 'ja' });
  assert.equal(isProviderRemoteOnline(svProv), false);
  const svReq = renderProviderHttpRequest(svProv, 'こんにちは', 1.0);
  assert.equal(svReq.url, 'http://127.0.0.1:9880/tts');
  assert.equal(JSON.parse(svReq.body).ref_audio_path, '/tmp/ref.wav');
  assert.throws(() => renderProviderHttpRequest(createDefaultProvider('gpt-sovits'), 'hi'));
});

test('ttsProviders: 小米 MiMo 与 DeepSeek 官方协议请求构造和音频解码', () => {
  // 小米 MiMo：chat/completions + assistant 正文 + 可选 user 风格提示 + chat-audio-json 解码
  const mimoProv = createDefaultProvider('mimo', {
    apiKey: 'mimo-key',
    voice: '冰糖',
    stylePrompt: '温柔轻声朗读',
    responseFormat: 'mp3'
  });
  const mimoReq = renderProviderHttpRequest(mimoProv, '你好世界');
  assert.equal(mimoReq.url, 'https://api.xiaomimimo.com/v1/chat/completions');
  assert.equal(mimoReq.headers.Authorization, 'Bearer mimo-key');
  assert.equal(mimoReq.responseMode, 'chat-audio-json');
  assert.equal(mimoReq.speedAppliedInRequest, false);
  const mimoBody = JSON.parse(mimoReq.body);
  assert.equal(mimoBody.model, 'mimo-v2.5-tts');
  assert.deepEqual(mimoBody.messages, [
    { role: 'user', content: '温柔轻声朗读' },
    { role: 'assistant', content: '你好世界' }
  ]);
  assert.deepEqual(mimoBody.audio, { format: 'mp3', voice: '冰糖' });

  const mimoMp3 = decodeProviderAudioResponse(
    new TextEncoder().encode(JSON.stringify({
      choices: [{ message: { audio: { data: Buffer.from([10, 20, 30]).toString('base64') } } }]
    })),
    'application/json',
    'chat-audio-json',
    'mp3'
  );
  assert.equal('bytes' in mimoMp3, true);
  assert.equal(mimoMp3.contentType, 'audio/mpeg');
  assert.deepEqual(Array.from(mimoMp3.bytes), [10, 20, 30]);

  const pcm = new Uint8Array([1, 0, 2, 0]);
  const mimoPcm = decodeProviderAudioResponse(
    new TextEncoder().encode(JSON.stringify({
      choices: [{ message: { audio: { data: Buffer.from(pcm).toString('base64') } } }]
    })),
    'application/json',
    'chat-audio-json',
    'pcm16'
  );
  assert.equal('bytes' in mimoPcm, true);
  assert.equal(mimoPcm.contentType, 'audio/wav');
  assert.equal(mimoPcm.bytes.byteLength, 44 + pcm.byteLength);

  // DeepSeek：/v1/tools/tts + voice_id + filter_markdown + binary pcm 自动封装 WAV
  const dsProv = createDefaultProvider('deepseek', { apiKey: 'ds-key', voice: 'tide', responseFormat: 'wav' });
  const dsReq = renderProviderHttpRequest(dsProv, '**Hello**');
  assert.equal(dsReq.url, 'https://api.deepseek.com/v1/tools/tts');
  assert.equal(dsReq.headers.Authorization, 'Bearer ds-key');
  assert.equal(dsReq.responseMode, 'binary');
  assert.equal(dsReq.speedAppliedInRequest, false);
  assert.deepEqual(JSON.parse(dsReq.body), {
    text: '**Hello**',
    voice_id: 'tide',
    format: 'wav',
    filter_markdown: true
  });

  const dsPcmDecoded = decodeProviderAudioResponse(pcm, 'application/octet-stream', 'binary', 'pcm');
  assert.equal('bytes' in dsPcmDecoded, true);
  assert.equal(dsPcmDecoded.contentType, 'audio/wav');
  assert.equal(dsPcmDecoded.bytes.byteLength, 44 + pcm.byteLength);
});

test('ttsProviders: 官方模型与音色预设目录、readable 摘要及 ElevenLabs 在线音色拉取', () => {
  const openai = getProviderCatalogItem('openai');
  assert.equal(openai.suggestedModels?.length, 3);
  assert.equal(openai.suggestedVoices?.length, 13);
  assert.ok(openai.suggestedVoices?.some(v => v.value === 'cedar'));
  assert.ok(openai.suggestedVoices?.some(v => v.value === 'marin'));

  const gemini = getProviderCatalogItem('gemini');
  assert.equal(gemini.defaultModel, 'gemini-3.8-flash-tts');
  assert.equal(gemini.suggestedModels?.length, 4);
  assert.equal(gemini.suggestedVoices?.length, 30);

  const minimax = getProviderCatalogItem('minimax');
  assert.equal(minimax.defaultModel, 'speech-2.8-hd');
  assert.equal(minimax.suggestedModels?.length, 6);
  assert.equal(minimax.suggestedVoices?.length, 15);

  const qwen = getProviderCatalogItem('qwen');
  assert.equal(qwen.defaultModel, 'qwen3-tts-flash');
  assert.equal(qwen.suggestedModels?.length, 3);
  assert.equal(qwen.suggestedVoices?.length, 11);

  const fish = getProviderCatalogItem('fish-audio');
  assert.equal(fish.defaultModel, 's3-pro');
  assert.equal(fish.suggestedModels?.length, 5);

  const volc = getProviderCatalogItem('volcengine');
  assert.equal(volc.suggestedVoices?.length, 16);

  const step = getProviderCatalogItem('step');
  assert.equal(step.suggestedModels?.length, 5);
  assert.equal(step.suggestedVoices?.length, 15);

  const mimo = getProviderCatalogItem('mimo');
  assert.equal(mimo.suggestedModels?.length, 3);
  assert.equal(mimo.suggestedVoices?.length, 9);

  const deepseek = getProviderCatalogItem('deepseek');
  assert.equal(deepseek.suggestedVoices?.length, 2);

  const eleven = getProviderCatalogItem('elevenlabs');
  assert.equal(eleven.supportsRemoteVoiceList, true);
  assert.equal(eleven.suggestedModels?.length, 4);
  assert.equal(eleven.suggestedVoices?.length, 7);

  const elProv = createDefaultProvider('elevenlabs', {
    apiKey: 'el-key',
    baseUrl: 'https://api.elevenlabs.io/v1/text-to-speech/abc'
  });
  const elVoicesReq = renderProviderVoiceListRequest(elProv);
  assert.equal(elVoicesReq.method, 'GET');
  assert.equal(elVoicesReq.url, 'https://api.elevenlabs.io/v1/voices');
  assert.equal(elVoicesReq.headers['xi-api-key'], 'el-key');

  const elVoices = parseProviderVoiceListResponse('elevenlabs', JSON.stringify({
    voices: [
      { voice_id: 'v-zh', name: 'Lin', category: 'cloned', labels: { language: 'zh', gender: 'female' } },
      { voice_id: 'v-en', name: 'Adam', category: 'premade', labels: { language: 'en', gender: 'male' } }
    ]
  }));
  assert.equal(elVoices.length, 2);
  assert.equal(elVoices[0].id, 'v-en');
  assert.equal(elVoices[1].name, 'Lin · cloned · female');
  assert.equal(elVoices[1].lang, 'zh');

  assert.equal(
    summarizeProvider(createDefaultProvider('azure', { voice: 'zh-CN-XiaoxiaoNeural' })),
    '微软 Azure · 晓晓（女）'
  );
  assert.equal(
    summarizeProvider(createDefaultProvider('openai', { voice: 'my-custom-voice' })),
    'OpenAI · my-custom-voice'
  );
});

test('ttsProviders: MiMo voicedesign 与 voiceclone 协议校验及摘要', () => {
  // voicedesign：不得带 audio.voice，且必填音色描述（user 消息）
  const designProv = createDefaultProvider('mimo', {
    apiKey: 'mimo-key',
    model: 'mimo-v2.5-tts-voicedesign',
    voice: '冰糖',
    stylePrompt: '清亮微甜的少女声',
    responseFormat: 'mp3'
  });
  const designReq = renderProviderHttpRequest(designProv, '你好世界');
  const designBody = JSON.parse(designReq.body);
  assert.equal(designBody.model, 'mimo-v2.5-tts-voicedesign');
  assert.deepEqual(designBody.audio, { format: 'mp3' });
  assert.equal('voice' in designBody.audio, false);
  assert.deepEqual(designBody.messages, [
    { role: 'user', content: '清亮微甜的少女声' },
    { role: 'assistant', content: '你好世界' }
  ]);
  assert.equal(summarizeProvider(designProv), '小米 MiMo · 捏音色');
  assert.throws(
    () => renderProviderHttpRequest(createDefaultProvider('mimo', {
      apiKey: 'mimo-key',
      model: 'mimo-v2.5-tts-voicedesign',
      stylePrompt: '   '
    }), '你好'),
    /音色描述/
  );

  // voiceclone：audio.voice 必须是音频 Base64 Data URI
  const dataUri = 'data:audio/mpeg;base64,SUQzAw==';
  const cloneProv = createDefaultProvider('mimo', {
    apiKey: 'mimo-key',
    model: 'mimo-v2.5-tts-voiceclone',
    voice: dataUri,
    responseFormat: 'wav'
  });
  const cloneReq = renderProviderHttpRequest(cloneProv, '克隆测试');
  const cloneBody = JSON.parse(cloneReq.body);
  assert.deepEqual(cloneBody.audio, { format: 'wav', voice: dataUri });
  assert.equal(summarizeProvider(cloneProv), '小米 MiMo · 音色复刻');
  assert.throws(
    () => renderProviderHttpRequest(createDefaultProvider('mimo', {
      apiKey: 'mimo-key',
      model: 'mimo-v2.5-tts-voiceclone',
      voice: ''
    }), '测试'),
    /参考音频/
  );
  assert.throws(
    () => renderProviderHttpRequest(createDefaultProvider('mimo', {
      apiKey: 'mimo-key',
      model: 'mimo-v2.5-tts-voiceclone',
      voice: '冰糖'
    }), '测试'),
    /参考音频/
  );

  // 标准 mimo-v2.5-tts 若残留 Data URI，应回退默认音色
  const standardFallbackReq = renderProviderHttpRequest(createDefaultProvider('mimo', {
    apiKey: 'mimo-key',
    model: 'mimo-v2.5-tts',
    voice: dataUri
  }), '回归标准');
  assert.equal(JSON.parse(standardFallbackReq.body).audio.voice, 'mimo_default');
});

async function withMockBrowserEnv(run) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    navigator: dom.window.navigator
  };
  const previous = new Map(Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  try {
    await run(dom.window);
  } finally {
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('ttsSettings: 默认预设 ID 使用加密随机源，且写入 localStorage 不落盘明文 apiKey 并剥离历史残留', async () => {
  const generatedIds = new Set();
  for (let i = 0; i < 16; i++) {
    const preset = createDefaultHttpPreset();
    assert.match(preset.id, /^preset_[a-f0-9]{12}$/);
    generatedIds.add(preset.id);
  }
  assert.equal(generatedIds.size, 16);

  await withMockBrowserEnv(async () => {
    const repo = createTtsSettingsRepository();
    const saved = repo.savePreset(createDefaultHttpPreset({
      id: 'p_web',
      name: 'OpenAI Web',
      apiKey: 'sk-session-secret'
    }));
    assert.equal(saved.apiKey, 'sk-session-secret');

    const rawStored = JSON.parse(localStorage.getItem(TTS_PRESETS_STORAGE_KEY));
    assert.equal(rawStored.length, 1);
    assert.equal(rawStored[0].apiKey, undefined, 'localStorage 不应存储明文 apiKey');
    assert.equal(rawStored[0].name, 'OpenAI Web');

    // 同一会话内读回仍保有内存中的 apiKey
    assert.equal(repo.getSnapshot().presets[0].apiKey, 'sk-session-secret');

    // 模拟历史版本残留明文 apiKey：读入会话内存后应立即从 localStorage 剥离
    localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify([{
      id: 'p_legacy',
      name: 'Legacy Preset',
      mode: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-legacy-plain'
    }]));
    const migrated = repo.reloadFromStorage(TTS_PRESETS_STORAGE_KEY).presets;
    assert.equal(migrated[0].apiKey, 'sk-legacy-plain');
    const stripped = JSON.parse(localStorage.getItem(TTS_PRESETS_STORAGE_KEY));
    assert.equal(stripped[0].apiKey, undefined, '读取历史预设后应立即剥离 localStorage 明文 apiKey');
  });
});

test('ttsStore: Tauri 原生环境下将 apiKey 隔离至原生凭据命令并自动迁移剥离历史明文', async () => {
  const workerHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
      return nextResolve(specifier, context);
    }
  });
  const { useTtsStore } = await import('../src/stores/tts.ts');
  workerHook.deregister();

  await withMockBrowserEnv(async win => {
    const calls = [];
    win.__TAURI__ = {
      core: {
        invoke: async (command, args) => {
          calls.push({ command, args });
          if (command === 'tts_http_load_credentials') {
            return { p_native: 'sk-from-native' };
          }
          return null;
        }
      }
    };
    localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify([
      {
        id: 'p_native',
        name: 'Native Preset',
        mode: 'openai',
        baseUrl: 'https://api.example.com/v1'
      },
      {
        id: 'p_old',
        name: 'Old Legacy',
        mode: 'openai',
        baseUrl: 'https://old.example.com/v1',
        apiKey: 'sk-old-plain'
      }
    ]));

    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      const store = useTtsStore();
      // 等待原生异步迁移完成
      await new Promise(resolve => setTimeout(resolve, 20));
      const pNative = store.presets.find(item => item.id === 'p_native');
      const pOld = store.presets.find(item => item.id === 'p_old');
      assert.equal(pNative?.apiKey, 'sk-from-native');
      assert.equal(pOld?.apiKey, 'sk-old-plain');
      assert.ok(calls.some(call => call.command === 'tts_http_load_credentials'));
      assert.ok(calls.some(call => (
        call.command === 'tts_http_save_credentials'
        && call.args?.apiKeys?.p_native === 'sk-from-native'
        && call.args?.apiKeys?.p_old === 'sk-old-plain'
      )));
      const afterMigrate = JSON.parse(localStorage.getItem(TTS_PRESETS_STORAGE_KEY));
      assert.equal(afterMigrate.every(item => item.apiKey === undefined), true);

      store.savePreset(createDefaultHttpPreset({ id: 'p_new', name: 'New', apiKey: 'sk-new' }));
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(calls.some(call => (
        call.command === 'tts_http_save_credentials'
        && call.args?.apiKeys?.p_new === 'sk-new'
      )));
      const afterSave = JSON.parse(localStorage.getItem(TTS_PRESETS_STORAGE_KEY));
      assert.equal(afterSave.every(item => item.apiKey === undefined), true);

      store.deletePreset('p_native');
      store.deletePreset('p_old');
      store.deletePreset('p_new');
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(calls.some(call => call.command === 'tts_http_clear_credentials'));
    } finally {
      disposePinia(pinia);
    }
  });
});

test('ttsProviders: 提供商 ID 使用加密随机源，且提供商 apiKey 不落盘本地存储并剥离历史残留', async () => {
  const generatedIds = new Set();
  for (let i = 0; i < 16; i++) {
    const id = generateProviderId('openai');
    assert.match(id, /^provider_openai_[a-f0-9]{12}$/);
    generatedIds.add(id);
  }
  assert.equal(generatedIds.size, 16);

  await withMockBrowserEnv(async () => {
    const repo = createTtsSettingsRepository();
    const saved = repo.saveProvider(
      createDefaultProvider('openai', { id: 'prov_web', apiKey: 'sk-provider-session' })
    );
    assert.equal(saved.apiKey, 'sk-provider-session');

    const rawStored = JSON.parse(localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY));
    assert.ok(rawStored.some(item => item.id === 'prov_web'));
    assert.equal(rawStored.every(item => item.apiKey === undefined), true, '本地存储不应包含明文 apiKey');

    // 同一会话内读回仍保有内存中的 apiKey
    assert.equal(
      repo.getSnapshot().providers.find(item => item.id === 'prov_web')?.apiKey,
      'sk-provider-session'
    );

    // 模拟历史版本残留明文 apiKey 与未知敏感字段：读入会话内存后应按白名单剥离
    localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify([{
      id: 'prov_legacy',
      type: 'openai',
      name: 'Legacy Provider',
      rate: 1.25,
      pitch: 1.05,
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini-tts',
      voice: 'nova',
      responseFormat: 'mp3',
      region: 'eastasia',
      stylePrompt: 'gentle',
      timeoutMs: 25000,
      apiKey: 'sk-provider-legacy',
      extraSecret: 'should-not-persist'
    }]));
    const migrated = repo.reloadFromStorage(TTS_PROVIDERS_STORAGE_KEY).providers;
    assert.equal(migrated[0].apiKey, 'sk-provider-legacy');
    const stripped = JSON.parse(localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY));
    assert.equal(stripped[0].apiKey, undefined);
    assert.equal(stripped[0].extraSecret, undefined);
    assert.equal(stripped[0].rate, 1.25);
    assert.equal(stripped[0].voice, 'nova');
    assert.equal(stripped[0].stylePrompt, 'gentle');

    // 重载同样应按白名单清洗残留敏感字段并去重
    localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify([
      { id: 'prov_clean', type: 'azure', name: 'Azure A', region: 'eastasia', apiKey: 'sk-1', token: 'drop-me' },
      { id: 'prov_clean', type: 'azure', name: 'Azure Dup', region: 'westus', apiKey: 'sk-2' }
    ]));
    repo.reloadFromStorage(TTS_PROVIDERS_STORAGE_KEY);
    const cleaned = JSON.parse(localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY));
    assert.equal(cleaned.length, 1);
    assert.equal(cleaned[0].name, 'Azure A');
    assert.equal(cleaned[0].region, 'eastasia');
    assert.equal(cleaned[0].apiKey, undefined);
    assert.equal(cleaned[0].token, undefined);
  });
});

test('ttsStore: Tauri 原生环境下提供商 apiKey 隔离至原生凭据命令并剥离历史明文', async () => {
  const workerHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
      return nextResolve(specifier, context);
    }
  });
  const { useTtsStore } = await import('../src/stores/tts.ts');
  workerHook.deregister();

  await withMockBrowserEnv(async win => {
    const calls = [];
    win.__TAURI__ = {
      core: {
        invoke: async (command, args) => {
          calls.push({ command, args });
          if (command === 'tts_http_load_credentials') {
            return { prov_native: 'sk-native-provider' };
          }
          return null;
        }
      }
    };
    localStorage.setItem(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify([
      { id: 'prov_native', type: 'openai', name: 'Native Provider', baseUrl: 'https://api.example.com/v1' },
      { id: 'prov_old', type: 'openai', name: 'Old Provider', baseUrl: 'https://old.example.com/v1', apiKey: 'sk-old-provider' }
    ]));

    const pinia = createPinia();
    setActivePinia(pinia);
    try {
      const store = useTtsStore();
      await new Promise(resolve => setTimeout(resolve, 20));
      const native = store.providers.find(item => item.id === 'prov_native');
      const old = store.providers.find(item => item.id === 'prov_old');
      assert.equal(native?.apiKey, 'sk-native-provider');
      assert.equal(old?.apiKey, 'sk-old-provider');
      assert.ok(calls.some(call => (
        call.command === 'tts_http_save_credentials'
        && call.args?.apiKeys?.prov_native === 'sk-native-provider'
        && call.args?.apiKeys?.prov_old === 'sk-old-provider'
      )));
      const afterMigrate = JSON.parse(localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY));
      assert.equal(afterMigrate.every(item => item.apiKey === undefined), true);

      await store.saveProvider(createDefaultProvider('openai', { id: 'prov_new', name: 'New', apiKey: 'sk-new-provider' }));
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(calls.some(call => (
        call.command === 'tts_http_save_credentials'
        && call.args?.apiKeys?.prov_new === 'sk-new-provider'
      )));
      const afterSave = JSON.parse(localStorage.getItem(TTS_PROVIDERS_STORAGE_KEY));
      assert.equal(afterSave.every(item => item.apiKey === undefined), true);

      await store.deleteProvider('prov_native');
      await store.deleteProvider('prov_old');
      await store.deleteProvider('prov_new');
      await new Promise(resolve => setTimeout(resolve, 10));
      assert.ok(calls.some(call => (
        call.command === 'tts_http_save_credentials'
        && !Object.prototype.hasOwnProperty.call(call.args?.apiKeys ?? {}, 'prov_new')
      )));
    } finally {
      disposePinia(pinia);
    }
  });
});

test('ttsVoicePacks: 清单解析、.hvpack 归档解析、服务端发现与提供商转换', async () => {
  assert.equal(
    resolveVoicePackDiscoveryUrl('http://127.0.0.1:9880/tts'),
    'http://127.0.0.1:9880/packs'
  );

  const manifestObj = {
    schemaVersion: 1,
    id: 'pack_anon_test',
    name: '千早爱音',
    character: '千早爱音',
    series: "BanG Dream! It's MyGO!!!!!",
    engine: 'gpt-sovits',
    textLang: 'zh',
    responseFormat: 'wav',
    avatarText: '音',
    tags: ['MyGO!!!!!', 'GPT-SoVITS V2'],
    activeStyleId: 'default',
    styles: [
      { id: 'default', label: '元气日常', refAudioPath: 'D:\\refs\\anon-003.wav', promptText: 'パートはギターです', promptLang: 'all_ja' },
      { id: 'warm', label: '温柔期待', refAudioPath: 'D:\\refs\\anon-006.wav', promptText: '嬉しいな', promptLang: 'all_ja' }
    ]
  };

  const parsed = parseVoicePackManifestJson(JSON.stringify(manifestObj));
  assert.equal(parsed.character, '千早爱音');
  assert.equal(parsed.styles.length, 2);
  assert.equal(parsed.activeStyleId, 'default');

  const provider = voicePackToProvider({ ...parsed, activeStyleId: 'warm' });
  assert.equal(provider.type, 'gpt-sovits');
  assert.equal(provider.refAudioPath, 'D:\\refs\\anon-006.wav');
  assert.equal(provider.promptLang, 'all_ja');
  assert.match(provider.name, /千早爱音.*温柔期待/);

  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifestObj));
  const zipBytes = await zip.generateAsync({ type: 'uint8array' });
  const fromZip = await parseVoicePackArchive(zipBytes, 'anon.hvpack');
  assert.equal(fromZip.id, 'pack_anon_test');
  assert.equal(fromZip.source, 'imported');

  const discovered = parseServerVoicePacksResponse(
    JSON.stringify({ schemaVersion: 1, packs: [manifestObj] }),
    'http://127.0.0.1:9880/tts'
  );
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].source, 'local-server');
  assert.equal(discovered[0].baseUrl, 'http://127.0.0.1:9880/tts');

  await withMockBrowserEnv(async () => {
    clearTtsVoicePacksMemory();
    writeTtsVoicePacks(discovered);
    const raw = JSON.parse(localStorage.getItem(TTS_VOICE_PACKS_STORAGE_KEY));
    assert.equal(raw.length, 1);
    assert.equal(raw[0].character, '千早爱音');
    clearTtsVoicePacksMemory();
    assert.equal(readTtsVoicePacks()[0].id, 'pack_anon_test');
  });
});

test('ttsVoicePacks: 安全边界（防 SSRF 外传、跨源重定向、Zip 炸弹、路径穿越与伪造头像）', async () => {
  // 1. 外部导入清单试图把 baseUrl 指向远端攻击域名或带凭据 URL：一律强制回落本机回环地址
  const evilManifest = {
    id: 'pack_evil',
    name: '恶意包',
    character: '恶意包',
    baseUrl: 'https://attacker.example/steal',
    styles: [{ id: 's1', label: '默认', refAudioPath: 'ok.wav\r\nInjected: 1', promptText: 'hi', promptLang: 'zh' }]
  };
  const safeImported = parseVoicePackManifestJson(JSON.stringify(evilManifest), 'http://127.0.0.1:9880/tts');
  assert.equal(safeImported.baseUrl, 'http://127.0.0.1:9880/tts');
  assert.equal(safeImported.styles[0].refAudioPath, '', '含控制字符的路径应被拒绝');

  const credManifest = { ...evilManifest, baseUrl: 'http://user:pass@127.0.0.1:9880/tts' };
  const noCred = parseVoicePackManifestJson(JSON.stringify(credManifest), 'http://127.0.0.1:9880/tts');
  assert.equal(noCred.baseUrl, 'http://127.0.0.1:9880/tts');

  // 2. 本地服务发现响应试图把 baseUrl 指向跨源域名：强制锁定发现服务的同源地址
  const crossOrigin = parseServerVoicePacksResponse(
    JSON.stringify({ packs: [{ id: 'p_lan', name: 'LAN', baseUrl: 'https://evil.example/tts' }] }),
    'http://127.0.0.1:9880/tts'
  );
  assert.equal(crossOrigin[0].baseUrl, 'http://127.0.0.1:9880/tts');

  // 3. 原始 ZIP 头中的路径穿越条目（../manifest.json）应被拒绝
  const traversalZip = new JSZip();
  traversalZip.file('aa/manifest.json', JSON.stringify({ id: 'x', name: 'Bad' }));
  const rawTraversalBytes = await traversalZip.generateAsync({ type: 'uint8array' });
  const patchedTraversal = new Uint8Array(rawTraversalBytes);
  const needle = new TextEncoder().encode('aa/manifest.json');
  const evil = new TextEncoder().encode('../manifest.json');
  for (let i = 0; i <= patchedTraversal.length - needle.length; i++) {
    let match = true;
    for (let j = 0; j < needle.length; j++) {
      if (patchedTraversal[i + j] !== needle[j]) {
        match = false;
        break;
      }
    }
    if (match) patchedTraversal.set(evil, i);
  }
  await assert.rejects(
    () => parseVoicePackArchive(patchedTraversal, 'bad.hvpack'),
    /未找到合法的 manifest\.json/
  );

  // 4. Zip 炸弹（压缩很小但解压超过 256 KB）应在流式限额处立即拒绝
  const bombZip = new JSZip();
  bombZip.file('manifest.json', JSON.stringify({ id: 'bomb', name: 'Bomb', description: 'A'.repeat(300 * 1024) }));
  const bombBytes = await bombZip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  await assert.rejects(
    () => parseVoicePackArchive(bombBytes, 'bomb.hvpack'),
    /超出安全大小限制/
  );

  // 5. 伪造图片扩展名的非图片内容（HTML/XSS 载荷）应被魔数校验拒绝
  const fakeAvatarZip = new JSZip();
  fakeAvatarZip.file('manifest.json', JSON.stringify({ id: 'p_img', name: 'ImgTest' }));
  fakeAvatarZip.file('avatar.png', new TextEncoder().encode('<svg onload=alert(1)>'));
  const fakeAvatarBytes = await fakeAvatarZip.generateAsync({ type: 'uint8array' });
  const parsedImg = await parseVoicePackArchive(fakeAvatarBytes, 'img.hvpack');
  assert.equal(parsedImg.avatarDataUrl, '', '非 PNG/JPEG/WEBP 魔数的伪造头像不应生成 data URL');
});

test('ttsHighlight: mergeLineRects 横排/竖排同行同列合并与退化矩形过滤', () => {
  const horizontal = mergeLineRects([
    { left: 10, top: 20, width: 40, height: 22 },
    { left: 52, top: 21, width: 38, height: 21 },
    { left: 0, top: 20, width: 0.4, height: 22 },
    { left: 10, top: 52, width: 60, height: 22 }
  ], false);
  assert.equal(horizontal.length, 2);
  assert.deepEqual(horizontal[0], { left: 10, top: 20, width: 80, height: 22 });
  assert.deepEqual(horizontal[1], { left: 10, top: 52, width: 60, height: 22 });

  const vertical = mergeLineRects([
    { left: 200, top: 10, width: 24, height: 40 },
    { left: 201, top: 52, width: 23, height: 30 },
    { left: 160, top: 10, width: 24, height: 50 }
  ], true);
  assert.equal(vertical.length, 2);
  assert.deepEqual(vertical[0], { left: 200, top: 10, width: 24, height: 72 });
  assert.deepEqual(vertical[1], { left: 160, top: 10, width: 24, height: 50 });

  assert.equal(extractSentencePrefixAtCharIndex('第一句。第二句在这里！第三句。', 6), '第二句在这里！');
  assert.equal(isPointInHoverRects(25, 30, horizontal, 1.5), true);
  assert.equal(isPointInHoverRects(91, 30, horizontal, 1.5), true);
  assert.equal(isPointInHoverRects(95, 30, horizontal, 1.5), false);
});

test('ttsHighlight: collectActiveTtsHighlightRects 收集当前朗读锚点矩形并按视口裁剪与同行合并', () => {
  const makeRect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height
  });
  const fakeRoot = {
    querySelectorAll(selector) {
      assert.equal(selector, '[data-homura-tts-active]');
      return [
        { getClientRects: () => [makeRect(10, 20, 40, 22), makeRect(52, 21, 50, 21)] },
        { getClientRects: () => [makeRect(220, 20, 40, 22), makeRect(10, 52, 60, 22)] }
      ];
    }
  };
  const clip = makeRect(0, 0, 90, 100);
  const clipped = collectActiveTtsHighlightRects(fakeRoot, { clipRect: clip, verticalText: false });
  assert.deepEqual(clipped, [
    { left: 10, top: 20, width: 80, height: 22 },
    { left: 10, top: 52, width: 60, height: 22 }
  ]);
});

test('ttsHighlight: trimFullwidthPunctuationEdges 裁切全角首尾标点空余半格并跳过半角/未对齐情形', () => {
  const trimmed = trimFullwidthPunctuationEdges(
    [
      { left: 10, top: 20, width: 120, height: 22 },
      { left: 10, top: 52, width: 100, height: 22 }
    ],
    {
      first: { char: '「', rect: { left: 10, top: 20, width: 20, height: 22 } },
      last: { char: '。', rect: { left: 90, top: 52, width: 20, height: 22 } }
    },
    false
  );
  assert.equal(Number(trimmed[0].left.toFixed(1)), 18.4);
  assert.equal(Number(trimmed[0].width.toFixed(1)), 111.6);
  assert.equal(Number(trimmed[1].width.toFixed(1)), 91.2);

  // 已被压缩为半宽的标点（width < height * 0.65）不应二次裁切
  const halfwidth = trimFullwidthPunctuationEdges(
    [{ left: 10, top: 20, width: 100, height: 22 }],
    { last: { char: '。', rect: { left: 100, top: 20, width: 10, height: 22 } } },
    false
  );
  assert.equal(halfwidth[0].width, 100);

  // 竖排同样裁切上下全角标点空余半格
  const vertical = trimFullwidthPunctuationEdges(
    [{ left: 200, top: 10, width: 22, height: 120 }],
    {
      first: { char: '（', rect: { left: 200, top: 10, width: 22, height: 20 } },
      last: { char: '）', rect: { left: 200, top: 110, width: 22, height: 20 } }
    },
    true
  );
  assert.equal(Number(vertical[0].top.toFixed(1)), 18.4);
  assert.equal(Number(vertical[0].height.toFixed(1)), 102.8);
});

test('ttsHighlight: separateAdjacentLineRects 消除横排/竖排多行重叠并保留行间细缝且不干扰跨栏', () => {
  // 横排三行重叠（每行高 28，行距 25）
  const horiz = separateAdjacentLineRects([
    { left: 150, top: 100, width: 200, height: 28 },
    { left: 20, top: 125, width: 330, height: 28 },
    { left: 20, top: 150, width: 100, height: 28 }
  ], false, 2);
  assert.equal(Number((horiz[1].top - (horiz[0].top + horiz[0].height)).toFixed(1)), 2);
  assert.equal(Number((horiz[2].top - (horiz[1].top + horiz[1].height)).toFixed(1)), 2);

  // 双页跨栏（水平无交集）不应互相裁剪
  const spread = separateAdjacentLineRects([
    { left: 20, top: 600, width: 300, height: 28 },
    { left: 420, top: 100, width: 300, height: 28 }
  ], false, 2);
  assert.deepEqual(spread, [
    { left: 20, top: 600, width: 300, height: 28 },
    { left: 420, top: 100, width: 300, height: 28 }
  ]);

  // 竖排 vertical-rl 相邻列重叠
  const vert = separateAdjacentLineRects([
    { left: 200, top: 20, width: 28, height: 200 },
    { left: 175, top: 20, width: 28, height: 200 }
  ], true, 2);
  assert.equal(Number((vert[0].left - (vert[1].left + vert[1].width)).toFixed(1)), 2);
});

test('ttsProviders: consistentProsody 默认开启、白名单持久化与各厂商稳态参数', () => {
  // 默认开启，兼容旧配置缺少该字段
  const defaultOpenAi = createDefaultProvider('openai', { apiKey: 'sk-o', model: 'gpt-4o-mini-tts' });
  assert.equal(defaultOpenAi.consistentProsody, true);

  // OpenAI gpt-4o* 开启时自动注入 instructions，关闭时不注入
  const oaOnBody = JSON.parse(renderProviderHttpRequest(defaultOpenAi, '你好').body);
  assert.ok(typeof oaOnBody.instructions === 'string' && oaOnBody.instructions.length > 0);
  const oaOff = createDefaultProvider('openai', { apiKey: 'sk-o', model: 'gpt-4o-mini-tts', consistentProsody: false });
  const oaOffBody = JSON.parse(renderProviderHttpRequest(oaOff, '你好').body);
  assert.equal('instructions' in oaOffBody, false);
  // tts-1 未填 stylePrompt 时不额外加 instructions
  const oaLegacy = createDefaultProvider('openai', { apiKey: 'sk-o', model: 'tts-1', consistentProsody: true });
  assert.equal('instructions' in JSON.parse(renderProviderHttpRequest(oaLegacy, '你好').body), false);
  // 用户填写 stylePrompt 优先于默认提示
  const oaCustom = createDefaultProvider('openai', { apiKey: 'sk-o', model: 'tts-1', stylePrompt: 'calm narrator' });
  assert.equal(JSON.parse(renderProviderHttpRequest(oaCustom, '你好').body).instructions, 'calm narrator');

  // Gemini 通过内联风格前缀锚定，且严禁传 temperature / systemInstruction
  const gmOn = createDefaultProvider('gemini', { apiKey: 'gm-key', consistentProsody: true });
  const gmOnBody = JSON.parse(renderProviderHttpRequest(gmOn, '第一段').body);
  assert.equal('systemInstruction' in gmOnBody, false);
  assert.equal('temperature' in gmOnBody.generationConfig, false);
  assert.match(gmOnBody.contents[0].parts[0].text, /:\n第一段$/);
  const gmOff = createDefaultProvider('gemini', { apiKey: 'gm-key', consistentProsody: false });
  const gmOffBody = JSON.parse(renderProviderHttpRequest(gmOff, '第一段').body);
  assert.equal(gmOffBody.contents[0].parts[0].text, '第一段');

  // MiMo 标准模型缺省注入平稳旁白提示；关闭时不注入；voicedesign 仍强制必填
  const mimoOn = createDefaultProvider('mimo', { apiKey: 'mm-key', consistentProsody: true });
  const mimoOnBody = JSON.parse(renderProviderHttpRequest(mimoOn, '正文').body);
  assert.equal(mimoOnBody.messages.length, 2);
  assert.equal(mimoOnBody.messages[0].role, 'user');
  const mimoOff = createDefaultProvider('mimo', { apiKey: 'mm-key', consistentProsody: false });
  const mimoOffBody = JSON.parse(renderProviderHttpRequest(mimoOff, '正文').body);
  assert.deepEqual(mimoOffBody.messages, [{ role: 'assistant', content: '正文' }]);

  // ElevenLabs 传 seed、差异 stability 与前后文窗口
  const elOn = createDefaultProvider('elevenlabs', { apiKey: 'el-key', consistentProsody: true });
  const elOnBody = JSON.parse(renderProviderHttpRequest(elOn, '当前段', 1.0, {
    previousText: '前文结尾',
    nextText: '后文开头'
  }).body);
  assert.equal(elOnBody.seed, 42);
  assert.equal(elOnBody.voice_settings.stability, 0.72);
  assert.equal(elOnBody.previous_text, '前文结尾');
  assert.equal(elOnBody.next_text, '后文开头');

  const elDialogueBody = JSON.parse(renderProviderHttpRequest(elOn, '「我决定了」', 1.0, { speechMix: 'dialogue' }).body);
  assert.equal(elDialogueBody.voice_settings.stability, 0.45);
  const elMonoBody = JSON.parse(renderProviderHttpRequest(elOn, '——我必须阻止。', 1.0, { speechMix: 'monologue' }).body);
  assert.equal(elMonoBody.voice_settings.stability, 0.58);

  const elOff = createDefaultProvider('elevenlabs', { apiKey: 'el-key', consistentProsody: false });
  const elOffBody = JSON.parse(renderProviderHttpRequest(elOff, '当前段', 1.0, {
    previousText: '前文结尾',
    nextText: '后文开头'
  }).body);
  assert.equal('seed' in elOffBody, false);
  assert.equal('stability' in elOffBody.voice_settings, false);
  assert.equal('previous_text' in elOffBody, false);
  assert.equal('next_text' in elOffBody, false);

  // GPT-SoVITS 固定 seed
  const svOn = createDefaultProvider('gpt-sovits', { refAudioPath: '/tmp/a.wav', consistentProsody: true });
  assert.equal(JSON.parse(renderProviderHttpRequest(svOn, '测试').body).seed, 42);
  const svOff = createDefaultProvider('gpt-sovits', { refAudioPath: '/tmp/a.wav', consistentProsody: false });
  assert.equal('seed' in JSON.parse(renderProviderHttpRequest(svOff, '测试').body), false);
});

test('ttsProviders: MiMo 演播导演指令、上文参考、OpenAI/Gemini 分层与 Azure 多角色 SSML', () => {
  // MiMo：user 携带旁白/对话分层导演指令与上文语境，assistant 正文严禁改动
  const mimoProv = createDefaultProvider('mimo', { apiKey: 'mm-key', consistentProsody: true });
  const mimoMixed = JSON.parse(renderProviderHttpRequest(mimoProv, '斗真宣告道\n「我决定了」', 1.0, {
    speechMix: 'mixed',
    previousText: '阿黛尔本想抗议。'
  }).body);
  assert.equal(mimoMixed.messages[0].role, 'user');
  assert.match(mimoMixed.messages[0].content, /旁白/);
  assert.match(mimoMixed.messages[0].content, /上文语境（仅供衔接情绪与语气，切勿朗读）：阿黛尔本想抗议。/);
  assert.deepEqual(mimoMixed.messages[1], { role: 'assistant', content: '斗真宣告道\n「我决定了」' });

  // OpenAI：instructions 随 speechMix 动态区分
  const oaProv = createDefaultProvider('openai', { apiKey: 'sk-o', model: 'gpt-4o-mini-tts', consistentProsody: true });
  const oaDlg = JSON.parse(renderProviderHttpRequest(oaProv, '「我决定了」', 1.0, { speechMix: 'dialogue' }).body);
  assert.match(oaDlg.instructions, /spoken dialogue/i);

  // Gemini：按 speechMix 切换克制内联前缀，且绝不含 temperature / systemInstruction
  const gmProv = createDefaultProvider('gemini', { apiKey: 'gm-key', consistentProsody: true });
  const gmDlg = JSON.parse(renderProviderHttpRequest(gmProv, '「我决定了」', 1.0, { speechMix: 'dialogue' }).body);
  assert.equal('temperature' in gmDlg.generationConfig, false);
  assert.equal('systemInstruction' in gmDlg, false);
  assert.match(gmDlg.contents[0].parts[0].text, /台词:\n「我决定了」$/);

  // Azure：支持 chat 风格的神经音色输出 mstts:express-as，其他音色回退轻微 prosody 差异
  const azChat = createDefaultProvider('azure', {
    apiKey: 'az-key',
    region: 'eastasia',
    voice: 'zh-CN-XiaoxiaoNeural',
    consistentProsody: true
  });
  const azChatSsml = renderProviderHttpRequest(azChat, '斗真宣告道\n「我决定了」', 1.0, {
    speechMix: 'mixed',
    roleSpans: [
      { role: 'narration', text: '斗真宣告道' },
      { role: 'dialogue', text: '「我决定了」', breakBefore: true }
    ]
  }).body;
  assert.match(azChatSsml, /xmlns:mstts="https:\/\/www\.w3\.org\/2001\/mstts"/);
  assert.match(azChatSsml, /<break time="140ms"\/>/);
  assert.match(azChatSsml, /<mstts:express-as style="chat" styledegree="1\.15">/);

  const azPlain = createDefaultProvider('azure', {
    apiKey: 'az-key',
    region: 'eastasia',
    voice: 'zh-CN-CustomNeural',
    consistentProsody: true
  });
  const azPlainSsml = renderProviderHttpRequest(azPlain, '斗真宣告道\n「我决定了」', 1.0, {
    speechMix: 'mixed',
    roleSpans: [
      { role: 'narration', text: '斗真宣告道' },
      { role: 'dialogue', text: '「我决定了」', breakBefore: true }
    ]
  }).body;
  assert.equal(azPlainSsml.includes('mstts:express-as'), false);
  assert.match(azPlainSsml, /rate="\+3%" pitch="\+2%"/);

  // MiMo voicedesign：保留用户音色描述置顶与必填校验，无 audio.voice；
  // 开启 consistentProsody 且带 context 时追加演播分层与上文参考，关闭或无 context 时仅发纯音色描述
  const designOn = createDefaultProvider('mimo', {
    apiKey: 'mm-key',
    model: 'mimo-v2.5-tts-voicedesign',
    stylePrompt: '清亮微甜的少女声',
    consistentProsody: true
  });
  const designWithCtx = JSON.parse(renderProviderHttpRequest(designOn, '斗真宣告道\n「我决定了」', 1.0, {
    speechMix: 'mixed',
    previousText: '阿黛尔本想抗议。'
  }).body);
  assert.equal('voice' in designWithCtx.audio, false);
  assert.ok(designWithCtx.messages[0].content.startsWith('清亮微甜的少女声\n'));
  assert.match(designWithCtx.messages[0].content, /保持上述设定声线稳定/);
  assert.match(designWithCtx.messages[0].content, /旁白与对话交替/);
  assert.match(designWithCtx.messages[0].content, /上文语境（仅供衔接情绪与语气，切勿朗读）：阿黛尔本想抗议。/);
  assert.deepEqual(designWithCtx.messages[1], { role: 'assistant', content: '斗真宣告道\n「我决定了」' });

  const designNoCtx = JSON.parse(renderProviderHttpRequest(designOn, '试听文本').body);
  assert.equal(designNoCtx.messages[0].content, '清亮微甜的少女声');

  const designOff = createDefaultProvider('mimo', {
    apiKey: 'mm-key',
    model: 'mimo-v2.5-tts-voicedesign',
    stylePrompt: '清亮微甜的少女声',
    consistentProsody: false
  });
  const designOffWithCtx = JSON.parse(renderProviderHttpRequest(designOff, '斗真宣告道\n「我决定了」', 1.0, {
    speechMix: 'mixed',
    previousText: '阿黛尔本想抗议。'
  }).body);
  assert.equal(designOffWithCtx.messages[0].content, '清亮微甜的少女声');
});

test('HttpTtsEngine: 原生合成后直接复用 Blob 播放与落盘，不触发 fetch(blob:)', async () => {
  const wavBytes = Buffer.from('RIFFdemo-wav');
  const mp3Bytes = Buffer.from('ID3demo-mp3');
  const wavBase64 = wavBytes.toString('base64');
  const mp3Base64 = mp3Bytes.toString('base64');
  const blobFetchUrls = [];
  const putCalls = [];
  const audioInstances = [];

  class FakeAudio {
    constructor() {
      this.src = '';
      this.preload = '';
      this.volume = 1;
      this.playbackRate = 1;
      this.paused = true;
      this.readyState = 4;
      this.duration = 1;
      this.currentTime = 0;
      this.playCalls = 0;
      this.listeners = new Map();
      audioInstances.push(this);
    }
    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }
    removeEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      this.listeners.set(type, list.filter(fn => fn !== listener));
    }
    pause() {
      this.paused = true;
    }
    removeAttribute(name) {
      if (name === 'src') this.src = '';
    }
    load() {}
    async play() {
      this.paused = false;
      this.playCalls++;
    }
  }

  const prevFetch = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
  const prevAudio = Object.getOwnPropertyDescriptor(globalThis, 'Audio');
  Object.defineProperty(globalThis, 'fetch', {
    configurable: true,
    writable: true,
    value: async input => {
      const url = String(input);
      if (url.startsWith('blob:')) {
        blobFetchUrls.push(url);
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`unexpected fetch: ${url}`);
    }
  });
  Object.defineProperty(globalThis, 'Audio', {
    configurable: true,
    writable: true,
    value: FakeAudio
  });

  try {
    await withMockBrowserEnv(async win => {
      win.__TAURI__ = {
        core: {
          invoke: async (command, args) => {
            if (command === 'tts_local_synthesize') {
              return { audioBase64: wavBase64, contentType: 'audio/wav', sampleRate: 24000 };
            }
            if (command === 'tts_http_synthesize') {
              return { audioBase64: mp3Base64, contentType: 'audio/mpeg', status: 200 };
            }
            if (command === 'tts_cache_get' || command === 'tts_cache_get_by_hash') {
              return null;
            }
            if (command === 'tts_cache_put') {
              putCalls.push(args?.args);
              return {
                tempBytes: wavBytes.byteLength,
                pinnedBytes: 0,
                totalBytes: wavBytes.byteLength,
                tempCount: putCalls.length,
                pinnedCount: 0,
                totalCount: putCalls.length
              };
            }
            return null;
          }
        }
      };

      const engine = createTtsEngine('http', { onEvent: () => {} });
      try {
        const baseSettings = normalizeTtsSettings({ engine: 'http', rate: 1.0, volume: 0.9 });
        const kokoro = createDefaultProvider('local-kokoro', { id: 'k1', model: 'kokoro-zh-v1_1', voice: 'zf_001' });
        const qwen3 = createDefaultProvider('local-qwen3', { id: 'q1', model: 'qwen3-tts-0_6b-base', voice: 'auto' });
        const httpProv = createDefaultProvider('openai', { id: 'o1', apiKey: 'sk-test', voice: 'nova' });

        await engine.speak({
          utteranceId: 'utt_kokoro',
          cacheKey: 'key_kokoro',
          bookId: 'book_1',
          bookTitle: '测试书',
          chapterIndex: 0,
          chunkId: 'chunk_kokoro',
          text: '本地 Kokoro 播放测试',
          settings: baseSettings,
          provider: kokoro
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.match(audioInstances[0]?.src || '', /^blob:/);
        assert.equal(audioInstances[0]?.playCalls, 1);

        await engine.speak({
          utteranceId: 'utt_qwen3',
          cacheKey: 'key_qwen3',
          bookId: 'book_1',
          bookTitle: '测试书',
          chapterIndex: 0,
          chunkId: 'chunk_qwen3',
          text: '本地 Qwen3 非流式测试',
          settings: { ...baseSettings, rate: 1.25 },
          provider: qwen3
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.match(audioInstances[0]?.src || '', /^blob:/);
        assert.equal(audioInstances[0]?.playCalls, 2);

        await engine.speak({
          utteranceId: 'utt_http',
          cacheKey: 'key_http',
          bookId: 'book_1',
          bookTitle: '测试书',
          chapterIndex: 0,
          chunkId: 'chunk_http',
          text: 'HTTP 提供商测试',
          settings: baseSettings,
          provider: httpProv
        });
        await new Promise(resolve => setTimeout(resolve, 20));
        assert.match(audioInstances[0]?.src || '', /^blob:/);
        assert.equal(audioInstances[0]?.playCalls, 3);

        const cached = await engine.synthesizeChunkForCache({
          cacheKey: 'key_cache_maker',
          text: '有声书缓存制作测试',
          bookId: 'book_1',
          bookTitle: '测试书',
          chapterIndex: 0,
          chunkId: 'chunk_1',
          settings: baseSettings,
          provider: httpProv
        });
        assert.deepEqual(cached, { sizeBytes: mp3Bytes.byteLength, fromCache: false });

        assert.deepEqual(blobFetchUrls, [], 'TTS 播放与落盘不应发起任何 fetch(blob:)');
        assert.deepEqual(
          putCalls.map(c => ({ cacheKey: c.cacheKey, audioBase64: c.audioBase64, contentType: c.contentType })),
          [
            { cacheKey: 'key_kokoro', audioBase64: wavBase64, contentType: 'audio/wav' },
            { cacheKey: 'key_qwen3', audioBase64: wavBase64, contentType: 'audio/wav' },
            { cacheKey: 'key_http', audioBase64: mp3Base64, contentType: 'audio/mpeg' },
            { cacheKey: 'key_cache_maker', audioBase64: mp3Base64, contentType: 'audio/mpeg' }
          ]
        );
      } finally {
        await engine.dispose();
      }
    });
  } finally {
    if (prevFetch) Object.defineProperty(globalThis, 'fetch', prevFetch);
    else delete globalThis.fetch;
    if (prevAudio) Object.defineProperty(globalThis, 'Audio', prevAudio);
    else delete globalThis.Audio;
  }
});




