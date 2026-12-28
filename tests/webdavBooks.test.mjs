import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { WebDavBooksClient, parseDavDirectory, parseRetryAfterMs, resetWebDavRateLimiter, sameDavPath, scopedDavUrl } from '../src/services/webdavBooks.ts';

const originalFetch = globalThis.fetch;
const dom = new JSDOM();
globalThis.DOMParser = dom.window.DOMParser;
afterEach(() => { globalThis.fetch = originalFetch; delete globalThis.window; resetWebDavRateLimiter(); });
const root = 'https://example.com/dav/';
const config = { url: root, username: '鱼', password: 'secret' };
const listing = entries => `<multistatus xmlns="DAV:">${entries.map(([href, type = '', status = '200 OK']) => `<response><href>${href}</href><propstat><status>HTTP/1.1 ${status}</status><prop><resourcetype>${type}</resourcetype><getcontentlength>123</getcontentlength></prop></propstat></response>`).join('')}</multistatus>`;

test('远程目录只列出直属子目录和支持的书籍，兼容命名空间、中文、空格与无 ETag', () => {
  const xml = listing([
    ['/dav/', '<collection/>'], ['/dav/%E4%B9%A6%20A.epub'], ['/dav/folder', '<collection/>'], ['/dav/a.exe'],
    ['/dav/nested/book.pdf'], ['https://evil.example/dav/book.pdf'], ['/outside/book.pdf'], ['/dav/forbidden.pdf', '', '403 Forbidden'],
    ['/dav/%2fescape.cbz'], ['/dav/.hidden.txt'], ['/dav/书%23名.md']
  ]);
  const entries = parseDavDirectory(xml, root, root);
  assert.deepEqual(entries.map(entry => [entry.name, entry.directory]), [['folder', true], ['书 A.epub', false], ['书#名.md', false]]);
  assert.equal(entries[0].href, root + 'folder/');
  assert.equal(entries[1].size, 123);
  assert.equal(entries[1].etag, null);
  assert.equal(entries[1].lastModified, null);
  assert.equal(parseDavDirectory(xml.replaceAll('multistatus', 'd:multistatus').replace('xmlns="DAV:"', 'xmlns="DAV:" xmlns:d="DAV:"'), root, root).length, 3);
});

test('远程目录解析 getlastmodified 时间戳，非法值回退为 null 且 PROPFIND 请求包含该字段', async () => {
  const validDate = 'Mon, 28 Dec 2026 12:34:56 GMT';
  const xml = `<multistatus xmlns="DAV:">
    <response><href>/dav/a.epub</href><propstat><status>HTTP/1.1 200 OK</status><prop><resourcetype/><getcontentlength>10</getcontentlength><getlastmodified>${validDate}</getlastmodified></prop></propstat></response>
    <response><href>/dav/b.epub</href><propstat><status>HTTP/1.1 200 OK</status><prop><resourcetype/><getcontentlength>20</getcontentlength><getlastmodified>not-a-date</getlastmodified></prop></propstat></response>
  </multistatus>`;
  const entries = parseDavDirectory(xml, root, root);
  assert.equal(entries[0].lastModified, Date.parse(validDate));
  assert.equal(entries[1].lastModified, null);

  let sentBody = '';
  globalThis.fetch = async (_url, options) => {
    sentBody = String(options.body || '');
    return new Response(xml, { status: 207 });
  };
  await new WebDavBooksClient(config).list();
  assert.ok(sentBody.includes('getlastmodified'));
});

test('目录拒绝外部实体、HTML、损坏 XML；路径拒绝跨域、越界与编码分隔符', () => {
  for (const xml of ['<html/>', '<multistatus xmlns="DAV:">', '<!DOCTYPE a><multistatus xmlns="DAV:"/>']) assert.throws(() => parseDavDirectory(xml, root, root));
  for (const href of ['https://evil.example/dav/a', '/dav2/a', '/dav/%2fsecret', '/dav/%5csecret', '/dav/%252e%252e/a', '/dav/a?q=1', '/dav/a#x']) assert.throws(() => scopedDavUrl(root, href));
  assert.equal(scopedDavUrl(root, '子目录/a%20b.epub'), root + '%E5%AD%90%E7%9B%AE%E5%BD%95/a%20b.epub');
});

test('目录仅发只读 PROPFIND，带 Depth 1；Range 读取锁定版本且不需要同步开关或强 ETag', async () => {
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, ...options });
    if (options.method === 'PROPFIND') return new Response(listing([['/dav/book.cbz']]), { status: 207 });
    const match = options.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]), end = Number(match[2]);
    return new Response(new Uint8Array(end - start + 1).fill(42), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/1000`, ETag: '"v1"' } });
  };
  const client = new WebDavBooksClient(config);
  const [entry] = await client.list();
  const file = await client.open(entry);
  assert.equal(file.size, 1000);
  assert.deepEqual([...await file.read(20, 23)], [42, 42, 42]);
  assert.equal(calls[0].headers.Depth, '1');
  assert.equal(calls[0].headers.Authorization, `Basic ${Buffer.from('鱼:secret').toString('base64')}`);
  assert.equal(calls[2].headers['If-Match'], '"v1"');
  assert.ok(calls.every(call => call.redirect === 'error' && call.credentials === 'omit'));
  assert.ok(calls.every(call => ['PROPFIND', 'GET'].includes(call.method)));
  client.close();
  await assert.rejects(file.read(30, 40), error => error.code === 'CANCELLED');
  assert.equal(calls.length, 3);
});

test('连通性探测保留目录 HTTP 状态与响应错误，不透传服务端内容', async () => {
  for (const [status, code, message] of [
    [301, 'REDIRECT', /重定向/],
    [401, 'AUTH', /认证失败/],
    [403, 'AUTH', /拒绝访问/],
    [404, 'HTTP', /目录不存在/],
    [405, 'UNSUPPORTED', /PROPFIND/],
    [200, 'INVALID_DATA', /未返回 WebDAV 目录/]
  ]) {
    globalThis.fetch = async () => new Response('upstream private detail', { status });
    await assert.rejects(new WebDavBooksClient(config).list(), error =>
      error.status === status && error.code === code && message.test(error.message) && !error.message.includes('private'));
  }

  globalThis.fetch = async () => new Response('<html/>', { status: 207 });
  await assert.rejects(new WebDavBooksClient(config).list(), { code: 'INVALID_DATA' });

  const denied = '<multistatus xmlns="DAV:"><response><href>/dav/</href><status>HTTP/1.1 403 Forbidden</status></response></multistatus>';
  globalThis.fetch = async () => new Response(denied, { status: 207 });
  await assert.rejects(new WebDavBooksClient(config).list(), { code: 'AUTH', status: 403 });
});

test('连通性探测仅展示已知原生错误，未知错误不透传', async () => {
  for (const [nativeError, message] of [
    ['WEBDAV_TIMEOUT', /超时/],
    ['WEBDAV_DNS', /解析.*主机名/],
    ['WEBDAV_CONNECTION_REFUSED', /拒绝连接/],
    ['WEBDAV_CERTIFICATE', /证书校验失败/],
    ['WEBDAV_RESPONSE_READ', /响应读取中断/],
    ['upstream private detail', /检查网络和服务地址/]
  ]) {
    globalThis.window = { __TAURI__: { core: { invoke: async () => { throw nativeError; } } } };
    await assert.rejects(new WebDavBooksClient(config).list(), error =>
      message.test(error.message) && !error.message.includes('private'));
  }
});

test('Range 探针兼容大小写 Content-Range 与未知总长回退目录大小', async () => {
  globalThis.fetch = async (_url, options) => {
    const match = options.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]), end = Number(match[2]);
    return new Response(new Uint8Array(end - start + 1).fill(7), {
      status: 206,
      headers: { 'Content-Range': `Bytes ${start}-${end}/*` }
    });
  };
  const source = await new WebDavBooksClient(config).open({ href: root + 'book.epub', name: 'book.epub', directory: false, size: 512, etag: null });
  assert.equal(source.size, 512);
  assert.deepEqual([...await source.read(10, 12)], [7, 7]);
});

test('远端返回 206 但缺少 Content-Range 时拒绝探针和后续分块', async () => {
  const entry = { href: root + 'book.epub', name: 'book.epub', directory: false, size: 512 };
  globalThis.fetch = async () => new Response(new Uint8Array(1), { status: 206 });
  await assert.rejects(new WebDavBooksClient(config).open(entry), { code: 'INVALID_DATA' });

  globalThis.fetch = async (_url, options) => options.headers.Range === 'bytes=0-0'
    ? new Response(new Uint8Array(1), { status: 206, headers: { 'Content-Range': 'bytes 0-0/512' } })
    : new Response(new Uint8Array(1), { status: 206 });
  const source = await new WebDavBooksClient(config).open(entry);
  await assert.rejects(source.read(10, 11), { code: 'CHANGED' });
});

test('服务器忽略 Range 时立即取消响应，不接收整本；坏范围、版本变化与流式超限停止读取', async () => {
  const entry = { href: root + 'book.cbz', name: 'book.cbz', directory: false };
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }));
  await assert.rejects(new WebDavBooksClient(config).open(entry), error => error.code === 'UNSUPPORTED');
  assert.equal(cancelled, true);
  for (const [status, range, bytes] of [[206, 'bytes 1-1/100', 1], [206, 'bytes 0-0/100', 2], [412, null, 0], [401, null, 0]]) {
    globalThis.fetch = async () => new Response(new Uint8Array(bytes), { status, headers: range ? { 'Content-Range': range } : {} });
    await assert.rejects(new WebDavBooksClient(config).open(entry));
  }
  globalThis.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(8 * 1024 * 1024 + 1)); } }), { status: 207 });
  await assert.rejects(new WebDavBooksClient(config).list(), error => error.code === 'LIMIT_EXCEEDED');
});

test('原生 Range 通过有界命令读取，失败不回退浏览器；不向请求发送磁盘路径', async () => {
  const calls = [];
  globalThis.window = { __TAURI__: { core: { invoke: async (command, args) => {
    calls.push({ command, args });
    return { status: 206, body: Buffer.from([1]).toString('base64'), contentRange: 'bytes 0-0/100', etag: null, lastModified: null };
  } } } };
  globalThis.fetch = async () => { throw new Error('不允许回退'); };
  const source = await new WebDavBooksClient(config).open({ href: root + 'book.pdf', directory: false });
  assert.equal(source.size, 100);
  assert.equal(calls[0].command, 'webdav_read');
  assert.equal(calls[0].args.range, 'bytes=0-0');
  assert.equal(calls[0].args.root, root);
  globalThis.window.__TAURI__.core.invoke = async () => { throw new Error('NATIVE_SECURITY_LIMIT: forbidden'); };
  await assert.rejects(source.read(1, 2), error => error.code === 'NETWORK');
});

test('Retry-After 解析、429/503 退避重试以及同源并发限制生效', async () => {
  assert.equal(parseRetryAfterMs('3'), 3000);
  assert.equal(parseRetryAfterMs('0'), 250);
  assert.equal(parseRetryAfterMs('999'), 15_000);
  assert.equal(parseRetryAfterMs('invalid'), null);
  const baseNow = Date.UTC(2026, 11, 5, 6, 0, 0);
  assert.equal(parseRetryAfterMs('Sat, 05 Dec 2026 06:00:05 GMT', baseNow), 5000);

  let attempts = 0;
  globalThis.fetch = async () => {
    attempts++;
    if (attempts === 1) return new Response('', { status: 503, headers: { 'Retry-After': '0' } });
    return new Response(listing([['/dav/ok.epub']]), { status: 207 });
  };
  const entries = await new WebDavBooksClient(config).list();
  assert.equal(attempts, 2);
  assert.equal(entries[0].name, 'ok.epub');

  let inFlight = 0;
  let maxInFlight = 0;
  const dispatches = [];
  globalThis.fetch = async () => {
    dispatches.push(Date.now());
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setTimeout(resolve, 40));
    inFlight--;
    return new Response(listing([['/dav/a.epub']]), { status: 207 });
  };
  await Promise.all(Array.from({ length: 5 }, () => new WebDavBooksClient(config).list()));
  assert.ok(maxInFlight <= 3, `并发峰值应不超过 3，实际为 ${maxInFlight}`);
  assert.ok(dispatches.slice(1).every((time, index) => time - dispatches[index] >= 70));
});

test('兼容坚果云中文与方括号目录在 PROPFIND 中返回小写百分号及无尾斜杠自条目', () => {
  const cnRoot = 'https://dav.jianguoyun.com/dav/我的坚果云/';
  const bracketRoot = 'https://dav.jianguoyun.com/dav/我的坚果云/[漫画]/';
  const xml = listing([
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91', '<collection/>'],
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5bKmoe%5d%5bmono%5d%e5%8d%b701.epub'],
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%e6%b5%8b%e8%af%95%e7%9b%ae%e5%bd%95', '<collection/>'],
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%912/escape.epub']
  ]);
  const entries = parseDavDirectory(xml, cnRoot, cnRoot);
  assert.deepEqual(entries.map(e => [e.name, e.directory]), [
    ['测试目录', true],
    ['[Kmoe][mono]卷01.epub', false]
  ]);
  assert.equal(entries[0].href, 'https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E5%9D%9A%E6%9E%9C%E4%BA%91/%E6%B5%8B%E8%AF%95%E7%9B%AE%E5%BD%95/');
  assert.equal(entries[1].href, 'https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E5%9D%9A%E6%9E%9C%E4%BA%91/%5BKmoe%5D%5Bmono%5D%E5%8D%B701.epub');

  const bracketXml = listing([
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5b%e6%bc%ab%e7%94%bb%5d', '<collection/>'],
    ['/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5b%e6%bc%ab%e7%94%bb%5d/01.epub']
  ]);
  const bracketEntries = parseDavDirectory(bracketXml, bracketRoot, bracketRoot);
  assert.deepEqual(bracketEntries.map(e => e.name), ['01.epub']);
  assert.equal(sameDavPath(
    'https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E5%9D%9A%E6%9E%9C%E4%BA%91/[%E6%BC%AB%E7%94%BB]/',
    'https://dav.jianguoyun.com/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91/%5b%e6%bc%ab%e7%94%bb%5d/'
  ), true);
  assert.throws(() => scopedDavUrl(cnRoot, '/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%912/a.epub'));
  assert.throws(() => scopedDavUrl(cnRoot, '/dav/%e6%88%91%e7%9a%84%e5%9d%9a%e6%9e%9c%e4%ba%91//a.epub'));
});

test('未加引号 ETag 在远程分块读取期间发生变化时能被检测并中止', async () => {
  let currentEtag = '75iwpZc4vlE99aDunXxBsQ';
  globalThis.fetch = async (_url, options) => {
    const match = options.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]), end = Number(match[2]);
    return new Response(new Uint8Array(end - start + 1).fill(9), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/100`, ETag: currentEtag }
    });
  };
  const source = await new WebDavBooksClient(config).open({ href: root + 'book.epub', name: 'book.epub', directory: false, size: 100, etag: null });
  assert.deepEqual([...await source.read(0, 4)], [9, 9, 9, 9]);
  currentEtag = 'changed_etag_rev2';
  await assert.rejects(source.read(4, 8), error => error.code === 'CHANGED');
});

test('RangeSource.read 超出 8 MiB 时自动拆分为有界 2 MiB 分片读取，并限制单次逻辑上限为 64 MiB', async () => {
  const totalSize = 10 * 1024 * 1024;
  const requests = [];
  globalThis.fetch = async (_url, options) => {
    const match = options.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(match[1]);
    const end = Number(match[2]);
    requests.push(end - start + 1);
    assert.ok(end - start + 1 <= 8 * 1024 * 1024, '单次 HTTP Range 不应超过 8 MiB');
    const out = new Uint8Array(end - start + 1);
    out[0] = (start / (1024 * 1024)) & 0xff;
    out[out.length - 1] = 0x5a;
    return new Response(out, {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${totalSize}`, ETag: '"big-bin-v1"' }
    });
  };
  const source = await new WebDavBooksClient(config).open({
    href: root + 'large.epub', name: 'large.epub', directory: false, size: totalSize, etag: null
  });
  const data = await source.read(0, totalSize);
  assert.equal(data.byteLength, totalSize);
  assert.equal(data[0], 0);
  assert.equal(data[2 * 1024 * 1024], 2);
  assert.equal(data[totalSize - 1], 0x5a);
  // 1 次 1B 探针 + 5 次 2 MiB 分片
  assert.deepEqual(requests, [1, 2 * 1024 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024, 2 * 1024 * 1024]);

  const huge = await new WebDavBooksClient(config).open({
    href: root + 'huge.epub', name: 'huge.epub', directory: false, size: 80 * 1024 * 1024, etag: null
  });
  await assert.rejects(huge.read(0, 64 * 1024 * 1024 + 1), { code: 'INVALID_DATA' });
});
