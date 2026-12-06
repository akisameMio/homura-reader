import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import {
  resetWorkerPoolsForTest,
  setComputeWorkerFactoryForTest
} from '../src/services/computeWorkerClient.ts';
import { serializeWorkerError } from '../src/services/workerProtocol.ts';
import { ZIP_FAIL_MESSAGE, crcTable, unpackZipEntryBytes } from '../src/services/zipUnpackCore.ts';
import { openRemoteZip } from '../src/services/remoteZip.ts';
import { fingerprintSource } from '../src/services/syncIdentity.ts';
import { hashBlobCore } from '../src/services/sha256Core.ts';
import { sanitizeEpubCss } from '../src/services/epubCss.ts';
import { parseEpubFile } from '../src/services/epubParser.ts';
import { parseCbzFileLazy } from '../src/services/cbzParser.ts';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;

const encoder = new TextEncoder();

function crc32(bytes) {
  let checksum = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    checksum = crcTable[(checksum ^ bytes[i]) & 255] ^ (checksum >>> 8);
  }
  return (checksum ^ 0xffffffff) >>> 0;
}

function createMockWorker(handler) {
  const listeners = new Map([
    ['message', new Set()],
    ['error', new Set()],
    ['messageerror', new Set()]
  ]);
  let terminated = false;

  const emit = (type, event) => {
    for (const fn of [...(listeners.get(type) || [])]) {
      fn(event);
    }
  };

  return {
    addEventListener(type, fn) {
      listeners.get(type)?.add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    terminate() {
      terminated = true;
    },
    postMessage(message, transfer) {
      if (terminated) return;
      // 使用 structuredClone + transfer 真实模拟 ArrayBuffer 转移后的 detach 语义。
      const cloned = transfer && transfer.length > 0
        ? structuredClone(message, { transfer })
        : message;
      queueMicrotask(async () => {
        if (terminated) return;
        try {
          const outcome = await handler(cloned, { transfer });
          if (terminated) return;
          if (outcome && outcome.crash) {
            emit('error', { message: outcome.crash });
            return;
          }
          emit('message', { data: { id: cloned.id, ok: true, result: outcome } });
        } catch (err) {
          if (terminated) return;
          emit('message', { data: { id: cloned.id, ok: false, error: serializeWorkerError(err) } });
        }
      });
    }
  };
}

function makeRangeSource(bytes) {
  const calls = [];
  return {
    calls,
    size: bytes.length,
    async read(start, end) {
      calls.push([start, end]);
      return bytes.slice(start, end);
    }
  };
}

afterEach(() => {
  resetWorkerPoolsForTest();
});

test('unpackZipEntryBytes 支持 STORED/DEFLATE，拦截 CRC 失配、不支持算法与 ZIP 炸弹', async () => {
  const textPayload = '星河书页'.repeat(120);
  const raw = encoder.encode(textPayload);
  const rawCrc = crc32(raw);

  const storedText = await unpackZipEntryBytes({
    packed: raw,
    method: 0,
    crc: rawCrc,
    compressed: raw.length,
    uncompressed: raw.length,
    type: 'text'
  });
  assert.deepEqual(storedText, { kind: 'text', text: textPayload });

  const storedBlob = await unpackZipEntryBytes({
    packed: raw,
    method: 0,
    crc: rawCrc,
    compressed: raw.length,
    uncompressed: raw.length,
    type: 'blob'
  });
  assert.equal(storedBlob.kind, 'blob');
  assert.deepEqual(new Uint8Array(await storedBlob.blob.arrayBuffer()), raw);

  const deflated = new Uint8Array(deflateRawSync(raw));
  const deflatedResult = await unpackZipEntryBytes({
    packed: deflated,
    method: 8,
    crc: rawCrc,
    compressed: deflated.length,
    uncompressed: raw.length,
    type: 'text'
  });
  assert.deepEqual(deflatedResult, { kind: 'text', text: textPayload });

  // CRC 失配（STORED & DEFLATE）
  await assert.rejects(
    unpackZipEntryBytes({
      packed: raw,
      method: 0,
      crc: rawCrc ^ 1,
      compressed: raw.length,
      uncompressed: raw.length,
      type: 'blob'
    }),
    new RegExp(ZIP_FAIL_MESSAGE)
  );
  await assert.rejects(
    unpackZipEntryBytes({
      packed: deflated,
      method: 8,
      crc: rawCrc ^ 1,
      compressed: deflated.length,
      uncompressed: raw.length,
      type: 'text'
    }),
    new RegExp(ZIP_FAIL_MESSAGE)
  );

  // ZIP 炸弹：声明解压大小小于真实输出流
  await assert.rejects(
    unpackZipEntryBytes({
      packed: deflated,
      method: 8,
      crc: rawCrc,
      compressed: deflated.length,
      uncompressed: 16,
      type: 'text'
    }),
    new RegExp(ZIP_FAIL_MESSAGE)
  );

  // 不支持的压缩方式
  await assert.rejects(
    unpackZipEntryBytes({
      packed: raw,
      method: 99,
      crc: rawCrc,
      compressed: raw.length,
      uncompressed: raw.length,
      type: 'blob'
    }),
    new RegExp(ZIP_FAIL_MESSAGE)
  );
});

test('remoteZip.readTexts 合并同一窗口多个大条目并转移副本，不损坏同批后续条目', async () => {
  const zip = new JSZip();
  const bodyA = `<p>${'A'.repeat(24 * 1024)}</p>`;
  const bodyB = `<p>${'B'.repeat(24 * 1024)}</p>`;
  const small = '<p>small</p>';
  zip.file('OEBPS/a.xhtml', bodyA);
  zip.file('OEBPS/b.xhtml', bodyB);
  zip.file('OEBPS/small.xhtml', small);
  const archiveBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });

  const workerOps = [];
  let transferredCount = 0;
  setComputeWorkerFactoryForTest(() => createMockWorker(async (req, { transfer }) => {
    workerOps.push(req.op);
    assert.equal(req.op, 'zipUnpack');
    assert.ok(Array.isArray(transfer) && transfer.length === 1);
    assert.ok(transfer[0] instanceof ArrayBuffer);
    transferredCount++;
    return unpackZipEntryBytes(req.payload);
  }));

  const remote = makeRangeSource(archiveBytes);
  const opened = await openRemoteZip(remote);
  const beforeBatch = remote.calls.length;
  const texts = await opened.readTexts(['OEBPS/a.xhtml', 'OEBPS/b.xhtml', 'OEBPS/small.xhtml']);

  // 确认合并成单次 Range 请求，且仅 2 个 >= 16 KiB 条目卸载到 Worker
  assert.equal(remote.calls.length - beforeBatch, 1);
  assert.deepEqual(workerOps, ['zipUnpack', 'zipUnpack']);
  assert.equal(transferredCount, 2);
  assert.equal(texts[0], bodyA);
  assert.equal(texts[1], bodyB);
  assert.equal(texts[2], small);
});

test('remoteZip 在 Worker 基础设施故障时回退主线程解压，遇到校验错误直接拒绝', async () => {
  const zip = new JSZip();
  const largeBytes = Uint8Array.from({ length: 20 * 1024 }, (_, idx) => (idx * 31) & 255);
  zip.file('pages/001.bin', largeBytes, { compression: 'STORE' });
  const archiveBytes = await zip.generateAsync({ type: 'uint8array', compression: 'STORE' });

  // 基础设施崩溃：回退到主线程 unpackZipEntryBytes，原数据不因 copy transfer 被 detach
  setComputeWorkerFactoryForTest(() => createMockWorker(async () => ({ crash: 'boom' })));
  const openedFallback = await openRemoteZip(makeRangeSource(archiveBytes));
  const blob = await openedFallback.file('pages/001.bin').async('blob');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()), largeBytes);

  // Worker 返回业务/CRC 校验错误：直接拒绝，不回退掩盖
  let workerCalls = 0;
  setComputeWorkerFactoryForTest(() => createMockWorker(async () => {
    workerCalls++;
    throw new Error(ZIP_FAIL_MESSAGE);
  }));
  const openedReject = await openRemoteZip(makeRangeSource(archiveBytes));
  await assert.rejects(
    openedReject.file('pages/001.bin').async('blob'),
    new RegExp(ZIP_FAIL_MESSAGE)
  );
  assert.equal(workerCalls, 1);
});

test('syncIdentity.fingerprintSource 对 >=256 KiB Blob 卸载 sha256Blob，并在 WorkerInfraError 时回退', async () => {
  const largeData = Uint8Array.from({ length: 300 * 1024 }, (_, idx) => (idx * 17) & 255);
  const expected = `sha256:${createHash('sha256').update(largeData).digest('hex')}`;
  const smallData = encoder.encode('small-file');
  const smallExpected = `sha256:${createHash('sha256').update(smallData).digest('hex')}`;

  const ops = [];
  setComputeWorkerFactoryForTest(() => createMockWorker(async (req) => {
    ops.push(req.op);
    assert.equal(req.op, 'sha256Blob');
    return hashBlobCore(req.payload.blob);
  }));

  assert.equal(await fingerprintSource({ kind: 'file', blob: new Blob([smallData]) }), smallExpected);
  assert.deepEqual(ops, []);

  assert.equal(await fingerprintSource({ kind: 'file', blob: new Blob([largeData]) }), expected);
  assert.deepEqual(ops, ['sha256Blob']);

  // Worker 基础设施错误时回退到 hashBlobCore
  setComputeWorkerFactoryForTest(() => createMockWorker(async () => ({ crash: 'worker died' })));
  assert.equal(await fingerprintSource({ kind: 'file', blob: new Blob([largeData]) }), expected);
});

test('epubParser 对 >=16 KiB 外部 CSS 卸载 sanitizeEpubCssBatch，并在 WorkerInfraError 时回退', async () => {
  const bigCss = `.chapter { color: #333; margin-top: 1em; }\n`.repeat(600);
  assert.ok(bigCss.length >= 16_384);

  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', `<?xml version="1.0"?>
    <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
      <rootfiles>
        <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
      </rootfiles>
    </container>`);
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="utf-8"?>
    <package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
      <metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>样式卸载测试</dc:title></metadata>
      <manifest>
        <item id="css1" href="styles/main.css" media-type="text/css"/>
        <item id="ch1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
      </manifest>
      <spine><itemref idref="ch1"/></spine>
    </package>`);
  zip.file('OEBPS/styles/main.css', bigCss);
  zip.file('OEBPS/text/ch1.xhtml', `<?xml version="1.0" encoding="utf-8"?>
    <html xmlns="http://www.w3.org/1999/xhtml">
      <head><link rel="stylesheet" type="text/css" href="../styles/main.css"/></head>
      <body><p class="chapter">第一段正文内容足够长以保证章节有效。</p></body>
    </html>`);
  const epubBlob = await zip.generateAsync({ type: 'blob' });

  const workerCalls = [];
  setComputeWorkerFactoryForTest(() => createMockWorker(async (req) => {
    workerCalls.push({ op: req.op, count: req.payload.styles.length });
    assert.equal(req.op, 'sanitizeEpubCssBatch');
    return req.payload.styles.map(css => sanitizeEpubCss(css));
  }));

  const bookFromWorker = await parseEpubFile(epubBlob, { id: 'epub-worker-css' });
  assert.deepEqual(workerCalls, [{ op: 'sanitizeEpubCssBatch', count: 1 }]);
  assert.equal(bookFromWorker.epubStyleSheets['OEBPS/styles/main.css'], sanitizeEpubCss(bigCss));
  assert.deepEqual(bookFromWorker.chapters[0].stylePaths, ['OEBPS/styles/main.css']);

  // Worker 基础设施故障时回退主线程 sanitizeEpubCss
  setComputeWorkerFactoryForTest(() => createMockWorker(async () => ({ crash: 'css worker crash' })));
  const bookFallback = await parseEpubFile(epubBlob, { id: 'epub-fallback-css' });
  assert.equal(bookFallback.epubStyleSheets['OEBPS/styles/main.css'], sanitizeEpubCss(bigCss));
});

test('cbzParser 在 Compute Worker 可用且体积 >2 MiB 时优先分块读取并卸载解压', async () => {
  const zip = new JSZip();
  // 构造 > 2 MiB 的 STORED 图片包，验证走 openRemoteZip + zipUnpack 路径而不调用整包 arrayBuffer
  const imgBytes = Uint8Array.from({ length: 2 * 1024 * 1024 + 64 * 1024 }, (_, i) => i & 255);
  zip.file('001.png', imgBytes, { compression: 'STORE' });
  const rawBlob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });

  let wholeArrayBufferCalled = false;
  const fileLike = {
    name: '大图漫画.cbz',
    size: rawBlob.size,
    arrayBuffer() {
      wholeArrayBufferCalled = true;
      return rawBlob.arrayBuffer();
    },
    slice(start, end) {
      return rawBlob.slice(start, end);
    }
  };

  const workerOps = [];
  setComputeWorkerFactoryForTest(() => createMockWorker(async (req) => {
    workerOps.push(req.op);
    return unpackZipEntryBytes(req.payload);
  }));

  const book = await parseCbzFileLazy(fileLike);
  assert.equal(wholeArrayBufferCalled, false);
  assert.deepEqual(workerOps, ['zipUnpack']);
  assert.equal(book.pageCount, 1);
  assert.equal(book.coverBlob.size, imgBytes.length);
});
