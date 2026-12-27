import assert from 'node:assert/strict';
import test from 'node:test';
import {
  TTS_DISK_CACHE_ENABLED_KEY,
  TTS_TEMP_CACHE_LIMIT_KEY,
  TTS_TEMP_CACHE_LIMIT_OPTIONS,
  createEmptyTtsCacheStats,
  createMemoryTtsCacheBackend,
  createMemoryTtsConfigStore,
  createNativeTtsCacheBackend,
  createTtsAudioCache
} from '../src/services/ttsAudioCache.ts';

function makeBlob(bytes, type = 'audio/mpeg') {
  return new Blob([bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)], { type });
}

function makeSizedBlob(sizeBytes, type = 'audio/mpeg') {
  const blob = new Blob([new Uint8Array([1])], { type });
  Object.defineProperty(blob, 'size', { value: sizeBytes, configurable: true });
  return blob;
}

function makePcmWav(sampleRate, channels, bitsPerSample, samples) {
  const bytesPerSample = bitsPerSample / 8;
  const dataLen = samples.length * bytesPerSample;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const writeAscii = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataLen, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * bytesPerSample, true);
  view.setUint16(32, channels * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataLen, true);
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(44 + i * 2, samples[i], true);
  }
  return new Uint8Array(buf);
}

function makeMp3WithTags(frameBytes) {
  const id3v2 = new Uint8Array(10 + 4);
  id3v2[0] = 0x49; id3v2[1] = 0x44; id3v2[2] = 0x33; // "ID3"
  id3v2[9] = 4; // syncsafe size = 4
  const id3v1 = new Uint8Array(128);
  id3v1[0] = 0x54; id3v1[1] = 0x41; id3v1[2] = 0x47; // "TAG"
  const out = new Uint8Array(id3v2.byteLength + frameBytes.byteLength + id3v1.byteLength);
  out.set(id3v2, 0);
  out.set(frameBytes, id3v2.byteLength);
  out.set(id3v1, id3v2.byteLength + frameBytes.byteLength);
  return out;
}

function createHarness(options = {}) {
  let nowMs = options.initialNow ?? 1_000_000;
  const deliveries = [];
  const configStore = options.configStore ?? createMemoryTtsConfigStore(options.initialConfig);
  const backend = options.backend ?? createMemoryTtsCacheBackend({
    now: () => nowMs,
    onWrite: options.onWrite,
    hashAliases: options.hashAliases
  });
  const cache = createTtsAudioCache({
    backend,
    configStore,
    fileDelivery: {
      deliver(fileName, bytes, mimeType) {
        deliveries.push({ fileName, bytes, mimeType });
      }
    }
  });
  return {
    cache,
    backend,
    configStore,
    deliveries,
    advance(ms) { nowMs += ms; },
    now() { return nowMs; }
  };
}

test('config read/write normalizes limit options and tolerates throwing configStore', async () => {
  const { cache, configStore } = createHarness();
  assert.deepEqual(cache.limitOptions, TTS_TEMP_CACHE_LIMIT_OPTIONS);
  assert.deepEqual(cache.getConfig(), { enabled: true, tempLimitMb: 500 });

  assert.deepEqual(cache.setEnabled(false), { enabled: false, tempLimitMb: 500 });
  assert.equal(configStore.getItem(TTS_DISK_CACHE_ENABLED_KEY), '0');

  const updated = await cache.setTempLimitMb(999);
  assert.equal(updated.tempLimitMb, 500);
  assert.equal(configStore.getItem(TTS_TEMP_CACHE_LIMIT_KEY), '500');

  const updated200 = await cache.setTempLimitMb(200);
  assert.equal(updated200.tempLimitMb, 200);
  assert.equal(configStore.getItem(TTS_TEMP_CACHE_LIMIT_KEY), '200');

  const brokenCache = createTtsAudioCache({
    backend: createMemoryTtsCacheBackend(),
    configStore: {
      getItem() { throw new Error('blocked'); },
      setItem() { throw new Error('quota'); }
    }
  });
  assert.deepEqual(brokenCache.getConfig(), { enabled: true, tempLimitMb: 500 });
  assert.deepEqual(brokenCache.setEnabled(false), { enabled: true, tempLimitMb: 500 });
});

test('put enforces auto gating vs pinned bypass and distinct error semantics', async () => {
  const baseBackend = createMemoryTtsCacheBackend();
  let failWrite = false;
  const backend = {
    ...baseBackend,
    async put(params, maxTempBytes) {
      if (failWrite) throw new Error('disk full');
      return baseBackend.put(params, maxTempBytes);
    }
  };
  const { cache } = createHarness({ backend });

  // auto: 关闭开关后静默跳过
  cache.setEnabled(false);
  const skipped = await cache.put({
    cacheKey: 'k1',
    bookId: 'b1',
    blob: makeBlob([1, 2, 3])
  });
  assert.deepEqual(skipped, { persisted: false, stats: null });
  assert.equal(await cache.get('k1'), null);

  // pinned: 关闭开关仍强制写入并自动保护书籍
  const pinnedRes = await cache.put({
    cacheKey: 'k-pin',
    bookId: 'b-pin',
    bookTitle: '有声书',
    chapterIndex: 2,
    chunkId: 'c1',
    blob: makeBlob([4, 5, 6, 7]),
    persistence: 'pinned'
  });
  assert.equal(pinnedRes.persisted, true);
  assert.equal(pinnedRes.stats.pinnedBytes, 4);
  assert.equal(pinnedRes.stats.tempBytes, 0);

  // 读取穿透 enabled === false
  const hit = await cache.get('k-pin');
  assert.equal(hit?.sizeBytes, 4);

  // auto: 缺字段静默跳过
  cache.setEnabled(true);
  assert.deepEqual(await cache.put({ cacheKey: '', bookId: 'b1', blob: makeBlob([1]) }), { persisted: false, stats: null });
  assert.deepEqual(await cache.put({ cacheKey: 'k2', bookId: 'b1', blob: makeBlob([]) }), { persisted: false, stats: null });

  // pinned: 缺字段抛错
  await assert.rejects(
    () => cache.put({ cacheKey: '', bookId: 'b1', blob: makeBlob([1]), persistence: 'pinned' }),
    /参数不完整/
  );

  // 底层写失败：auto 静默返回 persisted: false，pinned 抛错
  failWrite = true;
  assert.deepEqual(
    await cache.put({ cacheKey: 'k-fail-auto', bookId: 'b1', blob: makeBlob([1, 2]) }),
    { persisted: false, stats: null }
  );
  await assert.rejects(
    () => cache.put({ cacheKey: 'k-fail-pin', bookId: 'b1', blob: makeBlob([1, 2]), persistence: 'pinned' }),
    /disk full/
  );
});

test('get supports cacheKey priority with keyHash fallback and throttles lastAccessAt touch at 60s', async () => {
  const { cache, backend, advance } = createHarness({
    initialNow: 100_000,
    hashAliases: { 'hash-a': 'k-a' }
  });
  const big = 110 * 1024 * 1024;
  await cache.setTempLimitMb(200);

  // k-a 先写（110MB），t = 100_000
  await cache.put({ cacheKey: 'k-a', bookId: 'b1', blob: makeSizedBlob(big) });
  advance(1_000); // t = 101_000
  // k-b 写入（80MB），总计 190MB <= 200MB
  await cache.put({ cacheKey: 'k-b', bookId: 'b2', blob: makeSizedBlob(80 * 1024 * 1024) });

  // 仅推进 30s（<= 60s 节流），读取 k-a 不应更新 lastAccessAt
  advance(30_000); // t = 131_000
  assert.ok(await cache.get({ cacheKey: 'missing', keyHash: 'hash-a' }));

  // 再写入 k-c（50MB），总计 240MB > 200MB，应先淘汰 lastAccessAt 更早的 k-a
  await cache.put({ cacheKey: 'k-c', bookId: 'b3', blob: makeSizedBlob(50 * 1024 * 1024) });
  assert.equal(await cache.get('k-a'), null);
  assert.ok(await cache.get('k-b'));
  assert.ok(await cache.get('k-c'));

  // 现在推进 > 60s，读取 k-b 应刷新其 lastAccessAt，使其比 k-c 更新
  advance(61_000); // t = 192_000
  assert.ok(await cache.get('k-b'));

  // 100 + 80 + 50 = 230 > 200；只需淘汰最旧的 k-c(50)，k-b(80) 保留！
  await cache.put({ cacheKey: 'k-d', bookId: 'b4', blob: makeSizedBlob(100 * 1024 * 1024) });
  assert.equal(await cache.get('k-c'), null);
  assert.ok(await cache.get('k-b'));
  assert.ok(await cache.get('k-d'));

  // 验证 keepKey 不会被自己挤掉（即使单块超过 200MB 上限）
  await backend.put({
    cacheKey: 'k-huge',
    bookId: 'b5',
    bookTitle: 'huge',
    chapterIndex: 0,
    chunkId: 'huge',
    blob: makeSizedBlob(210 * 1024 * 1024),
    contentType: 'audio/mpeg',
    pinned: false
  }, 200 * 1024 * 1024);
  assert.ok(await cache.get('k-huge'));
  assert.equal(await cache.get('k-b'), null);
  assert.equal(await cache.get('k-d'), null);
});

test('setTempLimitMb and unpin trigger immediate unpinned LRU eviction without touching pinned books', async () => {
  const { cache, advance } = createHarness({ initialNow: 1_000 });
  const size150 = 150 * 1024 * 1024;

  // pinned 书占 150MB
  await cache.put({
    cacheKey: 'pin-1',
    bookId: 'b-pin',
    bookTitle: 'Protected',
    blob: makeSizedBlob(size150),
    persistence: 'pinned'
  });
  advance(1_000);
  // 临时书 1 与 2 各 150MB，在 500MB 限额下均可保留（temp = 300MB）
  await cache.put({ cacheKey: 'tmp-1', bookId: 'b-t1', blob: makeSizedBlob(size150) });
  advance(1_000);
  await cache.put({ cacheKey: 'tmp-2', bookId: 'b-t2', blob: makeSizedBlob(size150) });

  // 降限到 200MB：立即淘汰最旧的 tmp-1，保留 tmp-2 和 pin-1
  const limited = await cache.setTempLimitMb(200);
  assert.equal(limited.tempLimitMb, 200);
  assert.equal(await cache.get('tmp-1'), null);
  assert.ok(await cache.get('tmp-2'));
  assert.ok(await cache.get('pin-1'));
  assert.equal(limited.stats.pinnedBytes, size150);
  assert.equal(limited.stats.tempBytes, size150);

  // 取消 b-pin 保护后总 temp = 300MB > 200MB，应立即淘汰最旧的 pin-1（t=1_000 < t=3_000）
  const unpinnedStats = await cache.pinBook('b-pin', 'Protected', false);
  assert.equal(unpinnedStats.pinnedBytes, 0);
  assert.equal(unpinnedStats.tempBytes, size150);
  assert.equal(await cache.get('pin-1'), null);
  assert.ok(await cache.get('tmp-2'));
});

test('clear modes, listBookEntries sorting, and stats.books ordering match invariants', async () => {
  const { cache, advance } = createHarness({ initialNow: 1_000 });
  await cache.put({ cacheKey: 'a-ch2', bookId: 'b-a', chapterIndex: 2, chunkId: 'c2', blob: makeBlob([1, 2]) });
  advance(10);
  await cache.put({ cacheKey: 'a-ch1-old', bookId: 'b-a', chapterIndex: 1, chunkId: 'c1-old', blob: makeBlob([1, 2]) });
  advance(10);
  await cache.put({ cacheKey: 'a-ch1-new', bookId: 'b-a', chapterIndex: 1, chunkId: 'c1-new', blob: makeBlob([1, 2, 3]) });
  await cache.put({ cacheKey: 'p-ch0', bookId: 'b-p', bookTitle: 'Pinned', chapterIndex: 0, chunkId: 'p0', blob: makeBlob([1]), persistence: 'pinned' });

  const entries = await cache.listBookEntries('b-a');
  assert.deepEqual(entries.map(e => e.chunkId), ['c1-new', 'c1-old', 'c2']);

  const stats = await cache.getStats();
  assert.deepEqual(stats.books.map(b => b.bookId), ['b-p', 'b-a']);

  // book 缺少 bookId 时为 no-op，不能误清空全库
  const noop = await cache.clear({ mode: 'book', bookId: '' });
  assert.equal(noop.totalEntries, 4);

  const afterTemp = await cache.clear({ mode: 'temp' });
  assert.equal(afterTemp.totalEntries, 1);
  assert.equal(afterTemp.pinnedEntries, 1);

  const afterBook = await cache.clear({ mode: 'book', bookId: 'b-p' });
  assert.equal(afterBook.totalEntries, 0);

  await cache.put({ cacheKey: 'x', bookId: 'bx', blob: makeBlob([1]), persistence: 'pinned' });
  const afterAll = await cache.clear({ mode: 'all' });
  assert.deepEqual(afterAll, createEmptyTtsCacheStats());
});

test('internal mutation queue serializes operations and recovers after rejected pinned write', async () => {
  const order = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  const baseBackend = createMemoryTtsCacheBackend();
  const backend = {
    ...baseBackend,
    async put(params, maxTempBytes) {
      order.push(`start:${params.cacheKey}`);
      if (params.cacheKey === 'fail-first') {
        await firstGate;
        order.push('fail:fail-first');
        throw new Error('boom');
      }
      const res = await baseBackend.put(params, maxTempBytes);
      order.push(`end:${params.cacheKey}`);
      return res;
    }
  };
  const { cache } = createHarness({ backend });

  const p1 = cache.put({ cacheKey: 'fail-first', bookId: 'b1', blob: makeBlob([1]), persistence: 'pinned' });
  const p2 = cache.put({ cacheKey: 'ok-second', bookId: 'b1', blob: makeBlob([2, 3]), persistence: 'pinned' });

  await Promise.resolve();
  assert.deepEqual(order, ['start:fail-first']);

  releaseFirst();
  await assert.rejects(() => p1, /boom/);
  const res2 = await p2;
  assert.equal(res2.persisted, true);
  assert.deepEqual(order, ['start:fail-first', 'fail:fail-first', 'start:ok-second', 'end:ok-second']);
  assert.equal((await cache.get('ok-second'))?.sizeBytes, 2);
});

test('native backend preserves wire protocol and uses sentinel probe for evictUnpinned', async () => {
  const calls = [];
  let currentTempBytes = 100;
  const invoke = async (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === 'tts_cache_stats') {
      return {
        ...createEmptyTtsCacheStats(),
        totalBytes: currentTempBytes,
        tempBytes: currentTempBytes
      };
    }
    if (cmd === 'tts_cache_get') {
      return {
        audioBase64: btoa(String.fromCharCode(10, 20, 30)),
        contentType: 'audio/wav',
        sizeBytes: 3
      };
    }
    if (cmd === 'tts_cache_put') {
      return { ...createEmptyTtsCacheStats(), totalBytes: 3, tempBytes: 3 };
    }
    if (cmd === 'tts_cache_set_book_pinned') {
      return { ...createEmptyTtsCacheStats(), totalBytes: 50, tempBytes: 50 };
    }
    if (cmd === 'tts_cache_export_chapter') {
      return { fileName: '001-Test.wav', sizeBytes: 123, ext: 'wav' };
    }
    if (cmd === 'tts_cache_export_chapters_dir') {
      return { exportedCount: 2, totalBytes: 456 };
    }
    return createEmptyTtsCacheStats();
  };

  const nativeBackend = createNativeTtsCacheBackend(invoke);
  const { cache } = createHarness({ backend: nativeBackend });

  // Base64 往返解码
  const got = await cache.get('k1');
  assert.equal(got?.contentType, 'audio/wav');
  assert.deepEqual(Array.from(new Uint8Array(await got.blob.arrayBuffer())), [10, 20, 30]);

  // put 载荷壳与 Base64 编码
  await cache.put({
    cacheKey: 'k-put',
    bookId: 'b1',
    bookTitle: 'Book',
    chapterIndex: 3,
    chunkId: 'c3',
    blob: makeBlob([1, 2, 3], 'audio/mpeg'),
    textHash: 'th',
    builtRate: 1.25,
    providerType: 'openai',
    providerId: 'p1'
  });
  const putCall = calls.find(c => c.cmd === 'tts_cache_put');
  assert.equal(putCall.args.args.audioBase64, btoa(String.fromCharCode(1, 2, 3)));
  assert.equal(putCall.args.args.pinned, null);
  assert.equal(putCall.args.args.maxTempBytes, 500 * 1024 * 1024);

  // 未超限时 evictUnpinned 只查 stats，不触发 unpin
  calls.length = 0;
  currentTempBytes = 100;
  await nativeBackend.evictUnpinned(500);
  assert.deepEqual(calls.map(c => c.cmd), ['tts_cache_stats']);

  // 超限时使用哨兵标识调用 tts_cache_set_book_pinned
  calls.length = 0;
  currentTempBytes = 800;
  await nativeBackend.evictUnpinned(500);
  assert.deepEqual(calls.map(c => c.cmd), ['tts_cache_stats', 'tts_cache_set_book_pinned']);
  assert.equal(calls[1].args.bookId, '__homura_evict_probe__');
  assert.equal(calls[1].args.pinned, false);
  assert.equal(calls[1].args.maxTempBytes, 500);

  // 原生导出透传
  const exported = await cache.exportChapter({
    bookTitle: 'Book',
    chapterTitle: 'Ch',
    chapterIndex: 0,
    items: []
  });
  assert.deepEqual(exported, { fileName: '001-Test.wav', sizeBytes: 123, ext: 'wav' });
  const batch = await cache.exportChapters({ bookTitle: 'Book', chapters: [] });
  assert.deepEqual(batch, { exportedCount: 2, totalBytes: 456 });
});

test('web export stitches WAV with 160ms silence, strips MP3 ID3 tags, and validates errors', async () => {
  const { cache, deliveries } = createHarness();
  const wav1 = makePcmWav(1000, 1, 16, [100, 200]);
  const wav2 = makePcmWav(1000, 1, 16, [300]);
  const mp3A = makeMp3WithTags(new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x01]));
  const mp3B = makeMp3WithTags(new Uint8Array([0xff, 0xfb, 0x90, 0x00, 0x02]));

  await cache.put({ cacheKey: 'w1', bookId: 'b1', blob: makeBlob(wav1, 'audio/wav'), persistence: 'pinned' });
  await cache.put({ cacheKey: 'w2', bookId: 'b1', blob: makeBlob(wav2, 'audio/wav'), persistence: 'pinned' });
  await cache.put({ cacheKey: 'm1', bookId: 'b1', blob: makeBlob(mp3A, 'audio/mpeg'), persistence: 'pinned' });
  await cache.put({ cacheKey: 'm2', bookId: 'b1', blob: makeBlob(mp3B, 'audio/mpeg'), persistence: 'pinned' });
  await cache.put({ cacheKey: 'o1', bookId: 'b1', blob: makeBlob([0x4f, 0x67, 0x67, 0x53], 'audio/ogg'), persistence: 'pinned' });

  const wavRes = await cache.exportChapter({
    bookTitle: 'Book',
    chapterTitle: '第1章:测试?',
    chapterIndex: 0,
    items: [
      { cacheKey: 'w1', pauseBefore: false },
      { cacheKey: 'w2', pauseBefore: true }
    ]
  });
  assert.equal(wavRes.fileName, '001-第1章_测试_.wav');
  assert.equal(wavRes.ext, 'wav');
  // 44 header + (2 + 160 + 1) * 2 bytes PCM = 370
  assert.equal(wavRes.sizeBytes, 44 + 326);
  assert.equal(deliveries[0].mimeType, 'audio/wav');

  const mp3Res = await cache.exportChapter({
    bookTitle: 'Book',
    chapterTitle: 'Ch2',
    chapterIndex: 1,
    items: [
      { cacheKey: 'm1', pauseBefore: false },
      { cacheKey: 'm2', pauseBefore: true }
    ]
  });
  assert.equal(mp3Res.ext, 'mp3');
  assert.deepEqual(
    Array.from(deliveries[1].bytes),
    [0xff, 0xfb, 0x90, 0x00, 0x01, 0xff, 0xfb, 0x90, 0x00, 0x02]
  );

  // 批量导出汇总
  const batchRes = await cache.exportChapters({
    bookTitle: 'Book',
    chapters: [
      {
        bookTitle: 'Book',
        chapterTitle: 'Ch1',
        chapterIndex: 0,
        items: [{ cacheKey: 'w1', pauseBefore: false }]
      },
      {
        bookTitle: 'Book',
        chapterTitle: 'Ch2',
        chapterIndex: 1,
        items: [{ cacheKey: 'm1', pauseBefore: false }]
      }
    ]
  });
  assert.deepEqual(batchRes, {
    exportedCount: 2,
    totalBytes: wav1.byteLength + 5
  });

  // 缺块、空章、混排、未知格式均抛出对应中文错误
  await assert.rejects(
    () => cache.exportChapter({
      bookTitle: 'Book',
      chapterTitle: 'Missing',
      chapterIndex: 0,
      items: [{ cacheKey: 'non-existent', pauseBefore: false }]
    }),
    /章节尚未完全缓存/
  );
  await assert.rejects(
    () => cache.exportChapter({
      bookTitle: 'Book',
      chapterTitle: 'Empty',
      chapterIndex: 0,
      items: []
    }),
    /章节不包含可导出的音频块/
  );
  await assert.rejects(
    () => cache.exportChapter({
      bookTitle: 'Book',
      chapterTitle: 'Mixed',
      chapterIndex: 0,
      items: [
        { cacheKey: 'w1', pauseBefore: false },
        { cacheKey: 'm1', pauseBefore: false }
      ]
    }),
    /不同格式的音频块/
  );
  await assert.rejects(
    () => cache.exportChapter({
      bookTitle: 'Book',
      chapterTitle: 'Ogg',
      chapterIndex: 0,
      items: [{ cacheKey: 'o1', pauseBefore: false }]
    }),
    /暂不支持无损章节拼接导出/
  );
});
