import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteRangeCache, remoteRangeCache } from '../src/services/remoteRangeCache.ts';
import { WebDavBooksClient, resetWebDavRateLimiter } from '../src/services/webdavBooks.ts';

const originalFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = originalFetch;
  resetWebDavRateLimiter();
  await remoteRangeCache.clear();
});

test('LRU 内存缓存按最近访问顺序淘汰，并支持按版本自动失效与按书清理', async () => {
  const cache = createRemoteRangeCache({ memoryBudget: 10, usePersistent: false });
  await cache.put('book-a', 'v1', 0, 4, new Uint8Array([1, 2, 3, 4]));
  await cache.put('book-a', 'v1', 4, 8, new Uint8Array([5, 6, 7, 8]));
  // 访问第一个分块使其成为最新
  assert.deepEqual([...await cache.get('book-a', 'v1', 0, 4)], [1, 2, 3, 4]);
  // 写入第三个分块（总计 12 > 10），应淘汰未再访问的 4-8，保留 0-4
  await cache.put('book-b', 'v1', 0, 4, new Uint8Array([9, 10, 11, 12]));
  assert.deepEqual([...await cache.get('book-a', 'v1', 0, 4)], [1, 2, 3, 4]);
  assert.equal(await cache.get('book-a', 'v1', 4, 8), null);
  assert.deepEqual([...await cache.get('book-b', 'v1', 0, 4)], [9, 10, 11, 12]);

  // 同一本书切换新版本时自动淘汰旧版本分块
  await cache.put('book-a', 'v2', 0, 4, new Uint8Array([21, 22, 23, 24]));
  assert.equal(await cache.get('book-a', 'v1', 0, 4), null);
  assert.deepEqual([...await cache.get('book-a', 'v2', 0, 4)], [21, 22, 23, 24]);

  // 按书清理不影响其他书
  await cache.evictBook('book-a');
  assert.equal(await cache.get('book-a', 'v2', 0, 4), null);
  assert.deepEqual([...await cache.get('book-b', 'v1', 0, 4)], [9, 10, 11, 12]);
});

test('WebDavBooksClient.open 启用 cacheBookId 后重复读取命中缓存，ETag 变化后重新拉取', async () => {
  const root = 'https://example.com/dav/';
  const config = { url: root, username: 'reader', password: 'secret' };
  const entry = { href: root + 'manga.epub', name: 'manga.epub', directory: false, size: 1000, etag: null };
  let etag = '"v1"';
  let fill = 42;
  let rangeCalls = 0;

  globalThis.fetch = async (_url, options) => {
    const match = options.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]);
    const end = Number(match[2]);
    if (!(start === 0 && end === 0)) rangeCalls++;
    return new Response(new Uint8Array(end - start + 1).fill(fill), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/1000`, ETag: etag }
    });
  };

  const first = await new WebDavBooksClient(config).open(entry, { cacheBookId: 'webdav_demo_1' });
  assert.deepEqual([...await first.read(10, 14)], [42, 42, 42, 42]);
  assert.equal(rangeCalls, 1);

  // 同会话再次读取同一区间：0 网络请求
  assert.deepEqual([...await first.read(10, 14)], [42, 42, 42, 42]);
  assert.equal(rangeCalls, 1);

  // 重新打开同一本书（模拟退出阅读器后重开）：仍命中缓存，0 额外分块请求
  const reopened = await new WebDavBooksClient(config).open(entry, { cacheBookId: 'webdav_demo_1' });
  assert.deepEqual([...await reopened.read(10, 14)], [42, 42, 42, 42]);
  assert.equal(rangeCalls, 1);

  // 远端文件 ETag 变化后，自动绕过旧缓存拉取新数据
  etag = '"v2"';
  fill = 99;
  const updated = await new WebDavBooksClient(config).open(entry, { cacheBookId: 'webdav_demo_1' });
  assert.deepEqual([...await updated.read(10, 14)], [99, 99, 99, 99]);
  assert.equal(rangeCalls, 2);
});

test('原生 Range 使用未加引号的版本标识复用缓存，拒绝无法核对的分块', async t => {
  const url = 'http://localhost/dav/';
  const config = { url, username: '', password: '' };
  const entry = { href: url + 'book.cbz', name: 'book.cbz', directory: false, size: 24, etag: null };
  let etag = '01BookVersion_A1';
  let chunkEtag = etag;
  let fill = 17;
  let rangeCalls = 0;
  t.mock.method(globalThis, 'fetch', () => { throw new Error('不允许回退浏览器请求'); });
  const invoke = async (command, args) => {
    assert.equal(command, 'webdav_read');
    assert.equal(args.validator, null);
    const [, first, last] = args.range.match(/bytes=(\d+)-(\d+)/);
    const probe = args.range === 'bytes=0-0';
    if (!probe) rangeCalls++;
    return {
      status: 206,
      contentRange: `bytes ${first}-${last}/24`,
      body: Buffer.alloc(Number(last) - Number(first) + 1, fill).toString('base64'),
      etag: probe ? etag : chunkEtag,
      lastModified: null
    };
  };
  globalThis.window = { __TAURI__: { core: { invoke } } };
  t.after(() => { delete globalThis.window; });
  const open = () => new WebDavBooksClient(config).open(entry, { cacheBookId: 'bare-etag' });

  assert.deepEqual(await (await open()).read(4, 6), new Uint8Array([17, 17]));
  const reopened = await open();
  assert.deepEqual(await reopened.read(4, 6), new Uint8Array([17, 17]));
  assert.equal(rangeCalls, 1);

  chunkEtag = null;
  await assert.rejects(reopened.read(6, 8), { code: 'CHANGED' });
  etag = chunkEtag = '01BookVersion_B2';
  fill = 35;
  await assert.rejects(reopened.read(6, 8), { code: 'CHANGED' });
  assert.deepEqual(await (await open()).read(4, 6), new Uint8Array([35, 35]));
  assert.equal(rangeCalls, 4);
});

test('云端缓存上限支持动态调节与边界钳制', async () => {
  const cache = createRemoteRangeCache({ usePersistent: false });
  assert.equal(cache.getBudgetMb(), 256);
  assert.equal(cache.setBudgetMb(512), 512);
  assert.equal(cache.getBudgetMb(), 512);
  assert.equal(cache.setBudgetMb(16), 64);
  assert.equal(cache.setBudgetMb(99999), 4096);
  assert.equal(await cache.estimatePersistentBytes(), 0);
});

test('没有强 ETag 的等长文件重新打开时读取当前版本', async () => {
  const url = 'http://localhost/dav/';
  const config = { url, username: '', password: '' };
  const entry = { href: url + 'book.cbz', name: 'book.cbz', directory: false, size: 24, etag: 'W/"v1"' };
  let fill = 17;
  globalThis.fetch = async (_url, { headers }) => {
    const [, first, last] = headers.Range.match(/bytes=(\d+)-(\d+)/);
    return new Response(new Uint8Array(Number(last) - Number(first) + 1).fill(fill), {
      status: 206,
      headers: {
        'Content-Range': `bytes ${first}-${last}/24`,
        'Last-Modified': 'Sat, 05 Dec 2026 06:00:05 GMT',
        ETag: 'W/"v1"'
      }
    });
  };
  const open = () => new WebDavBooksClient(config).open(entry, { cacheBookId: 'same-size' });
  assert.deepEqual(await (await open()).read(4, 6), new Uint8Array([17, 17]));
  fill = 35;
  assert.deepEqual(await (await open()).read(4, 6), new Uint8Array([35, 35]));
});
