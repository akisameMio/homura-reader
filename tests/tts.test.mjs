import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { createPinia, disposePinia, setActivePinia } from 'pinia';
import {
  extractChapterSegments,
  findSegmentByTextPrefix,
  isDecorativeOnlyText,
  normalizeReadableText
} from '../src/services/ttsText.ts';
import {
  clearTtsHttpPresetApiKeysMemory,
  createDefaultHttpPreset,
  normalizeBreakpoints,
  normalizeHttpPreset,
  normalizeTtsSettings,
  readTtsHttpPresets,
  removePresetFromList,
  renderHttpTtsRequest,
  TTS_BREAKPOINT_LIMIT,
  TTS_PRESETS_STORAGE_KEY,
  upsertBreakpointInList,
  upsertPresetInList,
  writeTtsHttpPresets
} from '../src/services/ttsSettings.ts';
import {
  createAudioBlobCache,
  formatTtsError,
  resolveAudioPlaybackRate
} from '../src/services/ttsEngines.ts';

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

  let list = upsertPresetInList([], p1);
  list = upsertPresetInList(list, p2);
  assert.equal(list.length, 2);
  list = upsertPresetInList(list, { ...p1, name: 'A2' });
  assert.equal(list[0].name, 'A2');
  list = removePresetFromList(list, 'p1');
  assert.deepEqual(list.map(i => i.id), ['p2']);

  let bps = [];
  for (let i = 0; i < TTS_BREAKPOINT_LIMIT + 15; i++) {
    bps = upsertBreakpointInList(bps, {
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
  clearTtsHttpPresetApiKeysMemory();
  try {
    await run(dom.window);
  } finally {
    clearTtsHttpPresetApiKeysMemory();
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
    const saved = writeTtsHttpPresets([
      createDefaultHttpPreset({
        id: 'p_web',
        name: 'OpenAI Web',
        apiKey: 'sk-session-secret'
      })
    ]);
    assert.equal(saved[0].apiKey, 'sk-session-secret');

    const rawStored = JSON.parse(localStorage.getItem(TTS_PRESETS_STORAGE_KEY));
    assert.equal(rawStored.length, 1);
    assert.equal(rawStored[0].apiKey, undefined, 'localStorage 不应存储明文 apiKey');
    assert.equal(rawStored[0].name, 'OpenAI Web');

    // 同一会话内读回仍保有内存中的 apiKey
    assert.equal(readTtsHttpPresets()[0].apiKey, 'sk-session-secret');

    // 模拟历史版本残留明文 apiKey：读入会话内存后应立即从 localStorage 剥离
    clearTtsHttpPresetApiKeysMemory();
    localStorage.setItem(TTS_PRESETS_STORAGE_KEY, JSON.stringify([{
      id: 'p_legacy',
      name: 'Legacy Preset',
      mode: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'sk-legacy-plain'
    }]));
    const migrated = readTtsHttpPresets();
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
