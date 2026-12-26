import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyBookEntriesToAudiobookPlans,
  applyCachedKeysToAudiobookPlans,
  buildCanonicalChapterChunks,
  buildChapterAudiobookPlan,
  buildStableTtsChunkCacheKey,
  hashTextFingerprint,
  isClientPlaybackRateProvider,
  parseChunkIdRange,
  resolveChapterPlaybackPlanForSegment,
  stitchWavBytesJs,
  summarizeAudiobookSelection
} from '../src/services/ttsAudiobookMaker.ts';
import {
  buildPlaybackChunkForRange,
  getProviderChunkLimits,
  getSegmentStartRatio
} from '../src/services/ttsChunking.ts';

function createPcmWav(sampleRate, channels, bitsPerSample, samples) {
  const bytesPerSample = bitsPerSample / 8;
  const blockAlign = channels * bytesPerSample;
  const dataBytes = samples.length * blockAlign;
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  const writeAscii = (off, s) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < samples.length; i++) {
    for (let c = 0; c < channels; c++) {
      view.setInt16(44 + (i * channels + c) * 2, samples[i], true);
    }
  }
  return out;
}

test('hashTextFingerprint returns stable 16-char hex digest and reacts to edits', () => {
  const a = hashTextFingerprint('你好，世界。');
  const b = hashTextFingerprint('你好，世界。');
  const c = hashTextFingerprint('你好，世界！');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{16}$/);
  assert.notEqual(a, c);
});

test('isClientPlaybackRateProvider matches local-qwen3 and google-translate only', () => {
  assert.equal(isClientPlaybackRateProvider('local-qwen3'), true);
  assert.equal(isClientPlaybackRateProvider('google-translate'), true);
  assert.equal(isClientPlaybackRateProvider('openai'), false);
  assert.equal(isClientPlaybackRateProvider('local-kokoro'), false);
});

test('buildStableTtsChunkCacheKey omits rate for client-rate engines and includes it for cloud engines', () => {
  const chunk = { id: 'c0-0-0', text: '测试句子内容。' };
  const qwenProvider = {
    id: 'p-qwen',
    type: 'local-qwen3',
    voice: 'default',
    model: 'qwen3-tts-0.6b',
    refAudioPath: '/ref.wav',
    promptText: '参考原文',
    promptLang: 'zh',
    consistentProsody: true
  };
  const qwen1 = buildStableTtsChunkCacheKey({
    bookId: 'book-1',
    chunk,
    provider: qwenProvider,
    isHttpEngine: true,
    preferRubyText: false,
    rate: 1.0
  });
  const qwen2 = buildStableTtsChunkCacheKey({
    bookId: 'book-1',
    chunk,
    provider: qwenProvider,
    isHttpEngine: true,
    preferRubyText: false,
    rate: 1.5
  });
  assert.equal(qwen1, qwen2);
  assert.match(qwen1, /\|rate:client\|/);

  const qwenEdited = buildStableTtsChunkCacheKey({
    bookId: 'book-1',
    chunk: { ...chunk, text: '修改后的测试句子。' },
    provider: qwenProvider,
    isHttpEngine: true,
    preferRubyText: false,
    rate: 1.0
  });
  assert.notEqual(qwen1, qwenEdited);

  const openaiProvider = {
    id: 'p-oai',
    type: 'openai',
    voice: 'alloy',
    model: 'tts-1',
    consistentProsody: true
  };
  const oai1 = buildStableTtsChunkCacheKey({
    bookId: 'book-1',
    chunk,
    provider: openaiProvider,
    isHttpEngine: true,
    preferRubyText: false,
    rate: 1.0
  });
  const oai2 = buildStableTtsChunkCacheKey({
    bookId: 'book-1',
    chunk,
    provider: openaiProvider,
    isHttpEngine: true,
    preferRubyText: false,
    rate: 1.25
  });
  assert.notEqual(oai1, oai2);
});

test('buildChapterAudiobookPlan, applyCachedKeysToAudiobookPlans, and summarizeAudiobookSelection track resume accurately', () => {
  const segments = [
    { index: 0, text: '「我决定了。」', rawText: '「我决定了。」', paragraphIndex: 0, isParagraphEnd: true },
    { index: 1, text: '他轻轻推开了木门，晨光洒进寂静的房间。', rawText: '他轻轻推开了木门，晨光洒进寂静的房间。', paragraphIndex: 1, isParagraphEnd: true }
  ];
  const provider = {
    id: 'p-qwen',
    name: 'Qwen3-TTS',
    type: 'local-qwen3',
    enabled: true,
    endpoint: '',
    apiKey: '',
    model: 'qwen3-tts-0.6b',
    voice: 'default',
    rate: 1.0,
    consistentProsody: true
  };
  const plan = buildChapterAudiobookPlan({
    bookId: 'book-a',
    chapterIndex: 2,
    chapterTitle: '第二章',
    segments,
    provider,
    preferRubyText: false,
    rate: 1.0,
    chunkOptions: getProviderChunkLimits('local-qwen3'),
    useContext: true
  });
  assert.equal(plan.chapterIndex, 2);
  assert.ok(plan.totalChunks >= 1);
  assert.equal(plan.completed, false);

  const partialSet = new Set([plan.items[0].cacheKey]);
  const partialPlans = applyCachedKeysToAudiobookPlans([plan], partialSet);
  assert.equal(partialPlans[0].cachedChunks, 1);

  const fullSet = new Set(plan.items.map(item => item.cacheKey));
  const donePlans = applyCachedKeysToAudiobookPlans([plan], fullSet);
  assert.equal(donePlans[0].completed, true);

  const summaryPartial = summarizeAudiobookSelection(partialPlans, new Set([2]));
  assert.equal(summaryPartial.pendingChunks, plan.totalChunks - 1);
  assert.equal(summaryPartial.totalSelectedChunks, plan.totalChunks);

  const summaryDone = summarizeAudiobookSelection(donePlans, new Set([2]));
  assert.equal(summaryDone.pendingChunks, 0);
  assert.equal(summaryDone.pendingChars, 0);
});

test('stitchWavBytesJs inserts 160ms silence on paragraph boundary and emits valid RIFF/WAVE', () => {
  const sampleRate = 1000;
  const wav1 = createPcmWav(sampleRate, 1, 16, [100, 200, 300]);
  const wav2 = createPcmWav(sampleRate, 1, 16, [400, 500]);

  const stitchedWithPause = stitchWavBytesJs([
    { bytes: wav1, pauseBefore: false },
    { bytes: wav2, pauseBefore: true }
  ]);
  const view = new DataView(stitchedWithPause.buffer, stitchedWithPause.byteOffset, stitchedWithPause.byteLength);
  const riff = String.fromCharCode(...stitchedWithPause.subarray(0, 4));
  const wave = String.fromCharCode(...stitchedWithPause.subarray(8, 12));
  assert.equal(riff, 'RIFF');
  assert.equal(wave, 'WAVE');
  // 3 + 160 (pause at 1kHz = 160 samples) + 2 = 165 samples * 2 bytes = 330 bytes
  assert.equal(view.getUint32(40, true), 330);
  assert.equal(view.getUint32(4, true), 36 + 330);
  assert.equal(stitchedWithPause.byteLength, 44 + 330);
  assert.equal(view.getInt16(44 + 6, true), 0);
  assert.equal(view.getInt16(44 + 6 + 320, true), 400);

  const stitchedNoPause = stitchWavBytesJs([
    { bytes: wav1, pauseBefore: false },
    { bytes: wav2, pauseBefore: false }
  ]);
  const viewNoPause = new DataView(stitchedNoPause.buffer);
  assert.equal(viewNoPause.getUint32(40, true), 10);
});

test('parseChunkIdRange and buildPlaybackChunkForRange support seek ratios across multi-segment chunks', () => {
  assert.deepEqual(parseChunkIdRange('c3:4-7'), {
    chapterIndex: 3,
    startSegmentIndex: 4,
    endSegmentIndex: 7
  });
  assert.equal(parseChunkIdRange('invalid'), null);
  assert.equal(parseChunkIdRange('c1:5-2'), null);

  const segments = [
    { index: 0, blockIndex: 0, text: '第一句稍微短一点。' },
    { index: 1, blockIndex: 0, text: '第二句接着展开描写周围的夜色与风声。' },
    { index: 2, blockIndex: 1, text: '第三句换到下一个自然段。' }
  ];
  const chunk = buildPlaybackChunkForRange(segments, 0, 2, 1);
  assert.ok(chunk);
  assert.equal(chunk.id, 'c1:0-2');
  assert.equal(chunk.spans.length, 3);
  assert.equal(getSegmentStartRatio(chunk, 0), 0);
  const ratio1 = getSegmentStartRatio(chunk, 1);
  const ratio2 = getSegmentStartRatio(chunk, 2);
  assert.ok(ratio1 !== null && ratio1 > 0 && ratio1 < 1);
  assert.ok(ratio2 !== null && ratio2 > ratio1 && ratio2 < 1);
});

test('resolveChapterPlaybackPlanForSegment hits canonical audiobook chunk mid-sentence across provider and rate changes', () => {
  const segments = [
    { index: 0, blockIndex: 0, text: '晨光微弱地照进木屋。' },
    { index: 1, blockIndex: 0, text: '他坐起身看着窗外。' },
    { index: 2, blockIndex: 1, text: '桌上放着一封未拆开的信。' },
    { index: 3, blockIndex: 2, text: '远处传来钟声，提醒着新一天的开始，他轻轻叹了口气并决定出发。' },
    { index: 4, blockIndex: 2, text: '这是很长的一段结尾描写，用于确保它落入第二个规范分块中。' }
  ];
  const qwenOpts = { ...getProviderChunkLimits('local-qwen3'), enabled: true };
  const canonical = buildCanonicalChapterChunks(segments, 0, qwenOpts);
  assert.ok(canonical.length >= 1);
  const firstChunk = canonical[0];
  assert.ok(firstChunk.endSegmentIndex >= 1, '首块应包含多句以便验证块内 Seek');

  const bookEntries = [{
    keyHash: 'a'.repeat(64),
    cacheKey: 'old-mimo-key',
    chapterIndex: 0,
    chunkId: firstChunk.id,
    textHash: hashTextFingerprint(firstChunk.text),
    builtRate: 1.25,
    providerType: 'mimo',
    providerId: 'prov-mimo',
    contentType: 'audio/mpeg',
    sizeBytes: 12345,
    createdAt: 1000,
    pinned: true
  }];

  const resolvedHit = resolveChapterPlaybackPlanForSegment({
    bookId: 'book-x',
    chapterIndex: 0,
    segmentIndex: 1,
    segments,
    currentChunkOptions: getProviderChunkLimits('openai'),
    currentProvider: { id: 'prov-openai', type: 'openai', voice: 'alloy', model: 'tts-1', consistentProsody: true },
    currentRate: 1.5,
    preferRubyText: false,
    isHttpEngine: true,
    bookEntries
  });
  assert.ok(resolvedHit);
  assert.equal(resolvedHit.hitAudiobook, true);
  assert.equal(resolvedHit.cacheKey, 'old-mimo-key');
  assert.equal(resolvedHit.cacheKeyHash, 'a'.repeat(64));
  assert.equal(resolvedHit.builtRate, 1.25);
  assert.equal(resolvedHit.chunk.id, firstChunk.id);
  assert.ok(resolvedHit.initialSeekRatio > 0 && resolvedHit.initialSeekRatio < 1);

  // 未制作章节从块中段起播时，首块截齐到规范块尾，下一块自动重对齐
  const resolvedMiss = resolveChapterPlaybackPlanForSegment({
    bookId: 'book-x',
    chapterIndex: 0,
    segmentIndex: 1,
    segments,
    currentChunkOptions: qwenOpts,
    currentProvider: { id: 'prov-qwen', type: 'local-qwen3', voice: 'zh', model: 'qwen3', consistentProsody: true },
    currentRate: 1.0,
    preferRubyText: false,
    isHttpEngine: true,
    bookEntries: []
  });
  assert.ok(resolvedMiss);
  assert.equal(resolvedMiss.hitAudiobook, false);
  assert.equal(resolvedMiss.chunk.startSegmentIndex, 1);
  assert.equal(resolvedMiss.chunk.endSegmentIndex, firstChunk.endSegmentIndex);
  assert.equal(resolvedMiss.initialSeekRatio, 0);
});

test('applyBookEntriesToAudiobookPlans marks cross-provider pinned chapters as playable and exportable', () => {
  const segments = [
    { index: 0, blockIndex: 0, text: '「我决定了。」' },
    { index: 1, blockIndex: 1, text: '他轻轻推开了木门，晨光洒进寂静的房间。' }
  ];
  const currentProv = {
    id: 'prov-openai',
    name: 'OpenAI',
    type: 'openai',
    enabled: true,
    endpoint: '',
    apiKey: '',
    model: 'tts-1',
    voice: 'alloy',
    rate: 1.0,
    consistentProsody: true
  };
  const plan = buildChapterAudiobookPlan({
    bookId: 'book-a',
    chapterIndex: 0,
    chapterTitle: '第一章',
    segments,
    provider: currentProv,
    preferRubyText: false,
    rate: 1.0,
    chunkOptions: { ...getProviderChunkLimits('openai'), enabled: true },
    useContext: true
  });
  const entries = plan.items.map((it, idx) => ({
    keyHash: String(idx).repeat(64),
    cacheKey: `other-prov-${idx}`,
    chapterIndex: 0,
    chunkId: it.chunk.id,
    textHash: hashTextFingerprint(it.chunk.text),
    builtRate: 1.0,
    providerType: 'local-qwen3',
    providerId: 'prov-qwen',
    contentType: 'audio/wav',
    sizeBytes: 2048,
    createdAt: 500 + idx,
    pinned: true
  }));

  const updated = applyBookEntriesToAudiobookPlans([plan], new Set(), entries, 'prov-openai');
  assert.equal(updated[0].completed, false);
  assert.equal(updated[0].playableFromCache, true);
  assert.equal(updated[0].resolvedExportItems?.length, plan.items.length);
  assert.equal(updated[0].resolvedExportItems?.[0].keyHash, '0'.repeat(64));
});
