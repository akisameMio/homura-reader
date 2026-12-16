import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return {
        url: 'data:text/javascript,' + encodeURIComponent('export default "fake-worker.mjs";'),
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  }
});

const {
  resetWorkerPoolsForTest,
  setComputeWorkerFactoryForTest
} = await import('../src/services/computeWorkerClient.ts');
const { serializeWorkerError } = await import('../src/services/workerProtocol.ts');
const { resetNativeRuntimeState } = await import('../src/services/nativeRuntime.ts');
const { decodeTxtBytesAsync } = await import('../src/services/textEncoding.ts');
const { parseTxtBlobCore, splitTxtChapters } = await import('../src/services/txtParserCore.ts');
const { parseMarkdownBlobCore, resolveMarkdownChapters, splitMarkdownChaptersCore } = await import('../src/services/markdown.ts');
const { parseMarkdownFile, parseTxtFile } = await import('../src/services/parsers.ts');
const {
  MobiError,
  NATIVE_MOBI_MAX_BYTES,
  decompressMobiRecordsCore,
  parseMobiContainerFromBlob
} = await import('../src/services/mobiContainerCore.ts');
const { parseMobiFileData, parseMobiRangeSource } = await import('../src/services/mobi.ts');

const dom = new JSDOM('<!doctype html><html><body></body></html>');

function installDomGlobals() {
  globalThis.DOMParser = dom.window.DOMParser;
  globalThis.NodeFilter = dom.window.NodeFilter;
  globalThis.Node = dom.window.Node;
  globalThis.Element = dom.window.Element;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.document = dom.window.document;
}

function clearDomGlobals() {
  delete globalThis.DOMParser;
  delete globalThis.NodeFilter;
  delete globalThis.Node;
  delete globalThis.Element;
  delete globalThis.HTMLElement;
  delete globalThis.document;
}

function createComputeWorkerMock(handler) {
  const listeners = { message: new Set(), error: new Set(), messageerror: new Set() };
  const posted = [];
  let terminated = false;

  const worker = {
    posted,
    get terminated() {
      return terminated;
    },
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      queueMicrotask(async () => {
        if (terminated) return;
        try {
          const outcome = await handler(message, transfer, worker);
          if (outcome === 'emitError') {
            for (const listener of [...listeners.error]) {
              listener({ message: 'Mock worker crashed' });
            }
            return;
          }
          for (const listener of [...listeners.message]) {
            listener({ data: { id: message.id, ok: true, result: outcome } });
          }
        } catch (err) {
          for (const listener of [...listeners.message]) {
            listener({ data: { id: message.id, ok: false, error: serializeWorkerError(err) } });
          }
        }
      });
    },
    addEventListener(type, listener) {
      listeners[type]?.add(listener);
    },
    removeEventListener(type, listener) {
      listeners[type]?.delete(listener);
    },
    terminate() {
      terminated = true;
    }
  };
  return worker;
}

function writeU16(buf, offset, value) {
  buf[offset] = (value >>> 8) & 0xff;
  buf[offset + 1] = value & 0xff;
}

function writeU32(buf, offset, value) {
  buf[offset] = value >>> 24;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function buildMobiBytes({
  textRecords,
  textLength,
  compression = 1,
  encryption = 0,
  recordSize = 4096,
  images = [],
  title = '测试 MOBI'
}) {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const finalImages = images.length ? images : [jpeg];
  const titleBytes = new TextEncoder().encode(title);
  const rec0 = new Uint8Array(1024);
  const records = [rec0, ...textRecords, ...finalImages];
  const headerSize = 78 + records.length * 8 + 2;
  const total = headerSize + records.reduce((sum, r) => sum + r.length, 0);
  const buf = new Uint8Array(total);

  writeU16(buf, 76, records.length);
  let offset = headerSize;
  records.forEach((record, index) => {
    writeU32(buf, 78 + index * 8, offset);
    offset += record.length;
  });

  writeU16(rec0, 0, compression);
  writeU32(rec0, 4, textLength);
  writeU16(rec0, 8, textRecords.length);
  writeU16(rec0, 10, recordSize);
  writeU16(rec0, 12, encryption);
  rec0.set(new TextEncoder().encode('MOBI'), 16);
  writeU32(rec0, 20, 232);
  writeU32(rec0, 28, 65001);
  writeU32(rec0, 0x54, 700);
  writeU32(rec0, 0x58, titleBytes.length);
  writeU32(rec0, 0x6c, 1 + textRecords.length);
  rec0.set(titleBytes, 700);

  let cursor = headerSize;
  records.forEach((record) => {
    buf.set(record, cursor);
    cursor += record.length;
  });
  return buf;
}

afterEach(() => {
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(null);
  delete globalThis.window;
  resetNativeRuntimeState();
  clearDomGlobals();
});

test('Markdown 在无 DOM 的 Worker 切章，主线程保留完整实体解码和原始 HTML 转义', () => {
  clearDomGlobals();
  assert.equal(globalThis.DOMParser, undefined);

  const md = [
    '# **第一章** *斜体* `a < b` &amp; [链接](https://example.com)',
    '正文 1',
    '',
    '## &lt;安全&gt; &amp;lt;不二次解码&amp;lt; &#x3C;hex&#62; &quot;引号&quot; &#39;单&#39; &apos;撇&apos; &copy; &hellip;',
    '正文 2',
    '',
    '# <img src=x onerror=alert(1)> 标题内标签',
    '正文 3'
  ].join('\n');

  const draft = splitMarkdownChaptersCore(md);
  installDomGlobals();
  const chapters = resolveMarkdownChapters(draft, '兜底书名');
  assert.deepEqual(
    chapters.map((c) => c.title),
    [
      '第一章 斜体 a < b & 链接',
      '<安全> &lt;不二次解码&lt; <hex> "引号" \'单\' \'撇\' © …',
      '<img src=x onerror=alert(1)> 标题内标签'
    ]
  );
  assert.ok(!chapters[2].htmlContent.includes('<img'));
  assert.equal(chapters[0].htmlContent, '<p>正文 1</p>');
});

test('parseMarkdownBlobCore 无 DOM 环境下解码 GB18030 并统一换行符', async () => {
  clearDomGlobals();
  const gbkBytes = new Uint8Array([
    0x23, 0x20, 0xb5, 0xda, 0xd2, 0xbb, 0xd5, 0xc2, 0x0d, 0x0a, 0x0d, 0x0a,
    0xd5, 0xfd, 0xce, 0xc4
  ]);
  const res = await parseMarkdownBlobCore(new Blob([gbkBytes]));
  assert.equal(res.chapters.length, 1);
  assert.equal(res.chapters[0].headingHtml.trim(), '<h1>第一章</h1>');
  assert.equal(res.chapters[0].htmlContent, '<p>正文</p>');
});

test('decodeTxtBytesAsync 大文件通过独立副本移交 Compute Worker，崩溃时回退主线程且不损坏原缓冲', async () => {
  const bytes = new TextEncoder().encode('A'.repeat(130 * 1024));
  const snapshot = bytes.slice();
  const ops = [];

  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock((msg, transfer) => {
      ops.push({ op: msg.op, transferCount: transfer?.length ?? 0 });
      assert.notEqual(msg.payload.bytes.buffer, bytes.buffer);
      assert.equal(transfer[0], msg.payload.bytes.buffer);
      return 'emitError';
    })
  );

  const decoded = await decodeTxtBytesAsync(bytes);
  assert.equal(ops.length, 1);
  assert.equal(ops[0].op, 'decodeTxt');
  assert.equal(ops[0].transferCount, 1);
  assert.equal(decoded, new TextDecoder().decode(snapshot));
  assert.equal(bytes.byteLength, snapshot.byteLength);
  assert.deepEqual(bytes, snapshot);
});

test('parseTxtFile 与 parseMarkdownFile 走模拟 Compute Worker 并能在 WorkerInfraError 时回退', async () => {
  installDomGlobals();
  const calls = [];
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock(async (msg) => {
      calls.push(msg.op);
      if (msg.op === 'parseTxt') {
        return parseTxtBlobCore(msg.payload.blob, msg.payload.title);
      }
      if (msg.op === 'parseMarkdownBlob') {
        return parseMarkdownBlobCore(msg.payload.blob);
      }
      throw new Error('unexpected op: ' + msg.op);
    })
  );

  const txtFile = new File(['第一章 开端\n\n第一段正文。'], 'story.txt', { type: 'text/plain' });
  const mdFile = new File(['# 第一章\n\nMarkdown 正文。'], 'note.md', { type: 'text/markdown' });

  const parsedTxt = await parseTxtFile(txtFile);
  const parsedMd = await parseMarkdownFile(mdFile);
  assert.deepEqual(calls, ['parseTxt', 'parseMarkdownBlob']);
  assert.equal(parsedTxt.title, 'story');
  assert.equal(parsedTxt.chapters[0].title, '第一章 开端');
  assert.equal(parsedMd.title, 'note');
  assert.equal(parsedMd.chapters[0].title, '第一章');

  // Worker 基础设施故障时回退主线程解析
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock(() => 'emitError')
  );

  const fallbackTxt = await parseTxtFile(txtFile);
  const fallbackMd = await parseMarkdownFile(mdFile);
  assert.equal(fallbackTxt.chapters[0].title, '第一章 开端');
  assert.equal(fallbackMd.chapters[0].title, '第一章');
});

test('Tauri 环境中 parseTxtFile 与 parseMarkdownFile 大文本先原生解码再分派 splitTxt / parseMarkdown', async () => {
  installDomGlobals();
  const bigTxt = '第一章 标题\n\n' + '甲'.repeat(130 * 1024);
  const bigMd = '# 标题\n\n' + '乙'.repeat(66 * 1024);
  const txtBytes = new TextEncoder().encode(bigTxt);
  const mdBytes = new TextEncoder().encode(bigMd);

  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (cmd, args) => {
          if (cmd !== 'decode_text_bytes') throw new Error('unexpected cmd');
          const raw = Buffer.from(args.bytesBase64, 'base64');
          return { text: new TextDecoder().decode(raw) };
        }
      }
    }
  };

  const workerOps = [];
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock((msg) => {
      workerOps.push(msg.op);
      if (msg.op === 'splitTxt') {
        return { chapters: splitTxtChapters(msg.payload.rawText, msg.payload.title) };
      }
      if (msg.op === 'parseMarkdown') {
        return { chapters: splitMarkdownChaptersCore(msg.payload.source) };
      }
      throw new Error('unexpected op');
    })
  );

  const txtRes = await parseTxtFile(new File([txtBytes], 'big.txt'));
  const mdRes = await parseMarkdownFile(new File([mdBytes], 'big.md'));

  assert.deepEqual(workerOps, ['splitTxt', 'parseMarkdown']);
  assert.equal(txtRes.chapters[0].title, '第一章 标题');
  assert.equal(mdRes.chapters[0].title, '标题');
});

test('parseMobiContainerFromBlob 无 DOM 解析容器且按文件大小选择直读或分块', async () => {
  clearDomGlobals();
  const textBytes = new TextEncoder().encode('<html><body><h1>序章</h1><p>正文</p></body></html>');
  const mobiBytes = buildMobiBytes({
    textRecords: [textBytes],
    textLength: textBytes.length,
    title: '纯容器测试'
  });

  const smallBlob = new Blob([mobiBytes]);
  const container = await parseMobiContainerFromBlob(smallBlob, 'fallback');
  assert.equal(container.title, '纯容器测试');
  assert.match(container.rawText, /<h1>序章<\/h1>/);
  assert.equal(container.imageRecords.length, 1);
  assert.ok(container.cover && container.cover.mime === 'image/jpeg');

  // 大于 NATIVE_MOBI_MAX_BYTES 时走 Blob.slice Range 读取，不整本读入
  let arrayBufferCalls = 0;
  let sliceCalls = 0;
  const fakeLargeBlob = {
    size: NATIVE_MOBI_MAX_BYTES + 1024,
    async arrayBuffer() {
      arrayBufferCalls++;
      return mobiBytes.buffer;
    },
    slice(start, end) {
      sliceCalls++;
      return smallBlob.slice(start, end);
    }
  };

  const largeContainer = await parseMobiContainerFromBlob(fakeLargeBlob, 'fallback');
  assert.equal(arrayBufferCalls, 0);
  assert.ok(sliceCalls >= 4);
  assert.equal(largeContainer.title, '纯容器测试');
});

test('parseMobiFileData 路由到 Compute Worker：MobiError 不回退，WorkerInfraError 正常回退', async () => {
  installDomGlobals();
  const padText = '<p>' + '正文'.repeat(140 * 1024) + '</p>';
  const textBytes = new TextEncoder().encode(`<html><body><h1>第一章</h1>${padText}</body></html>`);
  const mobiBytes = buildMobiBytes({
    textRecords: [textBytes],
    textLength: textBytes.length,
    title: 'Worker MOBI'
  });
  const file = new File([mobiBytes], 'big.mobi');
  assert.ok(file.size >= 256 * 1024);

  // 1) Worker 成功返回容器
  const seenOps = [];
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock(async (msg) => {
      seenOps.push(msg.op);
      return parseMobiContainerFromBlob(msg.payload.blob, msg.payload.fallbackTitle);
    })
  );

  const okData = await parseMobiFileData(file, '兜底');
  assert.deepEqual(seenOps, ['parseMobiContainer']);
  assert.equal(okData.title, 'Worker MOBI');
  assert.equal(okData.chapters[0].title, '第一章');

  // 2) Worker 抛出 MobiError (DRM / COMPRESSION / BAD_FILE) 时不得回退
  for (const [code, msgText] of [
    ['DRM', 'DRM 加密'],
    ['COMPRESSION', 'Huffman 压缩'],
    ['BAD_FILE', '文件损坏']
  ]) {
    resetWorkerPoolsForTest();
    setComputeWorkerFactoryForTest(() =>
      createComputeWorkerMock(() => {
        throw new MobiError(code, msgText);
      })
    );
    await assert.rejects(
      parseMobiFileData(file, '兜底'),
      (err) => err instanceof MobiError && err.code === code && err.message === msgText
    );
  }

  // 3) Worker 发生基础设施故障时安全回退主线程解析
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock(() => 'emitError')
  );
  const fallbackData = await parseMobiFileData(file, '兜底');
  assert.equal(fallbackData.title, 'Worker MOBI');
  assert.equal(fallbackData.chapters[0].title, '第一章');
});

test('parseMobiRangeSource 将超过 64KB 的 PalmDOC 压缩记录移交 decompressMobiRecords Worker', async () => {
  installDomGlobals();
  // 构造 PalmDOC 合法字节流（ASCII 0x20..0x7e 在 PalmDOC 中即单字节原文；附带一条 0xC0 空格快捷编码）
  const chunkCount = 17;
  const recordPlain = new Uint8Array(4096);
  recordPlain.fill(0x41); // 'A'
  const h1Open = new TextEncoder().encode('<html><body><h1>');
  const titleUtf8 = new TextEncoder().encode('压缩章');
  const h1Close = new TextEncoder().encode('</h1><p>');
  // PalmDOC 中 >= 0x80 的 UTF-8 字节需用 1..8 原文长度前缀包裹
  const firstHead = new Uint8Array([
    ...h1Open,
    8, ...titleUtf8.subarray(0, 8),
    titleUtf8.length - 8, ...titleUtf8.subarray(8),
    ...h1Close
  ]);
  const lastTail = new TextEncoder().encode('</p></body></html>');

  const records = [];
  let totalPlain = 0;
  for (let i = 0; i < chunkCount; i++) {
    const buf = new Uint8Array(4096);
    buf.set(recordPlain);
    if (i === 0) buf.set(firstHead, 0);
    if (i === chunkCount - 1) buf.set(lastTail, 4096 - lastTail.length);
    records.push(buf);
    totalPlain += buf.length;
  }

  const mobiBytes = buildMobiBytes({
    textRecords: records,
    textLength: totalPlain,
    compression: 2,
    recordSize: 4096,
    title: '压缩 MOBI'
  });

  const source = {
    size: mobiBytes.length,
    async read(start, end) {
      return mobiBytes.slice(start, end);
    }
  };

  const workerCalls = [];
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock((msg, transfer) => {
      workerCalls.push({
        op: msg.op,
        recordCount: msg.payload.records.length,
        transferCount: transfer?.length ?? 0
      });
      return decompressMobiRecordsCore(msg.payload);
    })
  );

  const parsed = await parseMobiRangeSource(source, '兜底');
  assert.equal(workerCalls.length, 1);
  assert.equal(workerCalls[0].op, 'decompressMobiRecords');
  assert.equal(workerCalls[0].recordCount, chunkCount);
  assert.equal(workerCalls[0].transferCount, chunkCount);
  assert.equal(parsed.title, '压缩 MOBI');
  assert.equal(parsed.chapters[0].title, '压缩章');

  // Worker 崩溃时仍可回退 decompressMobiRecordsCore 正常完成解析
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(() =>
    createComputeWorkerMock(() => 'emitError')
  );
  const recovered = await parseMobiRangeSource(source, '兜底');
  assert.equal(recovered.title, '压缩 MOBI');
  assert.equal(recovered.chapters[0].title, '压缩章');
});

test('parseRangeBook 支持 .mobi/.azw3 的 metadataOnly 与完整解析并正确释放 source', async () => {
  installDomGlobals();
  const { parseRangeBook } = await import('../src/services/bookSourceOpen.ts');

  const novelBytes = buildMobiBytes({
    textRecords: [new TextEncoder().encode(`<html><body><h1>序章</h1><p>${'小说内容'.repeat(600)}</p></body></html>`)],
    textLength: 0
  });
  // 修正 textLength 为真实文本记录字节数
  const rec1Start = new DataView(novelBytes.buffer).getUint32(86, false);
  const rec2Start = new DataView(novelBytes.buffer).getUint32(94, false);
  const rec0 = new DataView(novelBytes.buffer).getUint32(78, false);
  new DataView(novelBytes.buffer).setUint32(rec0 + 4, rec2Start - rec1Start, false);

  let closedMeta = 0;
  const metaBook = await parseRangeBook({
    size: novelBytes.length,
    async read(start, end) { return novelBytes.slice(start, end); },
    close() { closedMeta++; }
  }, 'sample.azw3', 'azw3_meta_1', { metadataOnly: true });

  assert.equal(closedMeta, 1);
  assert.equal(metaBook.id, 'azw3_meta_1');
  assert.equal(metaBook.format, 'azw3');
  assert.equal(metaBook.type, 'novel');
  assert.deepEqual(metaBook.chapters, []);

  // 完整漫画模式保留 sourceDispose 由读者/会话关闭时释放
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const imgs = Array.from({ length: 6 }, () => jpeg);
  const comicHtml = new TextEncoder().encode(
    '<html><body>' + imgs.map((_, i) => `<img recindex="${i + 1}">`).join('') + '</body></html>'
  );
  const comicBytes = buildMobiBytes({
    textRecords: [comicHtml],
    textLength: comicHtml.length,
    images: imgs,
    title: 'Range 漫画'
  });
  let closedManga = 0;
  const mangaBook = await parseRangeBook({
    size: comicBytes.length,
    async read(start, end) { return comicBytes.slice(start, end); },
    close() { closedManga++; }
  }, 'comic.mobi', 'mobi_manga_1', { metadataOnly: false });

  assert.equal(mangaBook.type, 'manga');
  assert.equal(mangaBook.pageCount, 6);
  assert.equal(closedManga, 0);
  await mangaBook.sourceDispose?.();
  assert.equal(closedManga, 1);
});

test('parseRangeBook 解析 CBZ 生成封面缩略图后标记 coverIsThumb 避免导入重复缩略', async () => {
  const { crc32 } = await import('node:zlib');
  const { parseRangeBook } = await import('../src/services/bookSourceOpen.ts');

  // 构造最小 STORED ZIP（含 1 个 jpg 条目，补齐合法 CRC-32）
  const name = Buffer.from('001.jpg');
  const payload = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const crc = crc32(payload) >>> 0;
  const lfh = Buffer.alloc(30 + name.length + payload.length);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(payload.length, 18);
  lfh.writeUInt32LE(payload.length, 22);
  lfh.writeUInt16LE(name.length, 26);
  name.copy(lfh, 30);
  payload.copy(lfh, 30 + name.length);

  const cdh = Buffer.alloc(46 + name.length);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);
  cdh.writeUInt16LE(20, 6);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(payload.length, 20);
  cdh.writeUInt32LE(payload.length, 24);
  cdh.writeUInt16LE(name.length, 28);
  cdh.writeUInt32LE(0, 42);
  name.copy(cdh, 46);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdh.length, 12);
  eocd.writeUInt32LE(lfh.length, 16);

  const zipBytes = Buffer.concat([lfh, cdh, eocd]);
  const originalWindow = globalThis.window;
  globalThis.window = {
    __TAURI__: {
      core: {
        invoke: async (cmd) => {
          if (cmd === 'create_cover_thumbnail') {
            return { changed: false, mime: 'image/jpeg', width: 100, height: 100 };
          }
          throw new Error(`unexpected cmd: ${cmd}`);
        }
      }
    }
  };
  try {
    const book = await parseRangeBook({
      size: zipBytes.length,
      async read(start, end) { return zipBytes.subarray(start, end); }
    }, 'ref.cbz', 'cbz_ref_1');
    assert.equal(book.format, 'cbz');
    assert.equal(book.coverIsThumb, true);
    assert.equal(book.pageCount, 1);
  } finally {
    globalThis.window = originalWindow;
    resetNativeRuntimeState();
  }
});
