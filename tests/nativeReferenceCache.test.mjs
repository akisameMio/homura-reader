import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/plugin-fs') {
      return {
        url: 'homura-mock://tauri-fs-ref',
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'homura-mock://tauri-fs-ref') {
      return {
        format: 'module',
        shortCircuit: true,
        source: `
          export const BaseDirectory = { AppData: 1 };
          export const SeekMode = { Start: 0 };
          export async function mkdir() {}
          export async function open() { throw new Error('unused'); }
          export async function readFile() { return new Uint8Array(0); }
          export async function remove() {}
          export async function stat() { return { size: 0 }; }
          export async function writeFile() {}
        `
      };
    }
    return nextLoad(url, context);
  }
});

Object.defineProperty(globalThis, 'navigator', {
  configurable: true,
  value: { userAgent: 'Mozilla/5.0 (Linux; Android 14; PJX110)' }
});

const TOTAL_SIZE = 768 * 1024;
const backing = new Uint8Array(TOTAL_SIZE);
for (let i = 0; i < TOTAL_SIZE; i++) backing[i] = (i * 17 + 3) & 0xff;

const readCalls = [];
const resolveCalls = [];
const releaseCalls = [];
const mobiInspectCalls = [];
let pickResponse = { references: [] };
let mobiInspectHandler = null;
globalThis.window = {
  __TAURI__: {
    core: {
      invoke: async (command, args) => {
        if (command === 'plugin:android-archive|resolveReference') {
          resolveCalls.push(args.referenceToken);
          return {
            referenceToken: args.referenceToken,
            size: TOTAL_SIZE,
            modifiedMs: 12345,
            seekable: true,
            stale: false
          };
        }
        if (command === 'plugin:android-archive|readReference') {
          readCalls.push({ offset: args.offset, length: args.length });
          await new Promise(resolve => setTimeout(resolve, 2));
          const slice = backing.subarray(args.offset, args.offset + args.length);
          return {
            data: Buffer.from(slice).toString('base64')
          };
        }
        if (command === 'plugin:android-archive|pickImportUris') {
          return pickResponse;
        }
        if (command === 'plugin:android-archive|releaseReference') {
          releaseCalls.push(args.referenceTokens);
          return { released: args.referenceTokens.length };
        }
        if (command === 'plugin:android-archive|inspectReferenceMobi') {
          mobiInspectCalls.push(args);
          return await mobiInspectHandler(args);
        }
        throw new Error(`未模拟原生命令：${command}`);
      }
    }
  }
};

const { decodeBase64ToBytes, openNativeReferenceSource, pickNativeReferenceFiles } = await import('../src/services/nativeReference.ts');
const { MobiError, parseMobiFileMetadata } = await import('../src/services/mobi.ts');
const { NativeErrorCode, resetNativeRuntimeState } = await import('../src/services/nativeRuntime.ts');

test('decodeBase64ToBytes 正确解码包含 0x00 与 0xFF 的二进制数据', () => {
  const expected = new Uint8Array([0, 1, 2, 127, 128, 254, 255, 42, 0, 99]);
  const encoded = Buffer.from(expected).toString('base64');
  assert.deepEqual(decodeBase64ToBytes(encoded), expected);
});

test('Android openNativeReferenceSource 复用 256 KB 分块缓存与并发去重，并保留越界错误类型', async () => {
  readCalls.length = 0;
  const source = await openNativeReferenceSource('saf_test_1', {
    size: TOTAL_SIZE,
    lastModified: 12345
  });

  // 同一 256 KB 块内的并发与顺序读取只触发一次底层 readReference
  const [a, b, c] = await Promise.all([
    source.read(0, 1024),
    source.read(4096, 8192),
    source.read(102400, 106496)
  ]);

  assert.deepEqual(a, backing.subarray(0, 1024));
  assert.deepEqual(b, backing.subarray(4096, 8192));
  assert.deepEqual(c, backing.subarray(102400, 106496));
  assert.equal(readCalls.length, 1);
  assert.deepEqual(readCalls[0], { offset: 0, length: 256 * 1024 });

  // 跨第 0/1 块读取时应命中已缓存的第 0 块，仅拉取第 1 块
  const cross = await source.read(250 * 1024, 270 * 1024);
  assert.deepEqual(cross, backing.subarray(250 * 1024, 270 * 1024));
  assert.equal(readCalls.length, 2);
  assert.deepEqual(readCalls[1], { offset: 256 * 1024, length: 256 * 1024 });

  await assert.rejects(
    source.read(-1, 10),
    err => err?.code === NativeErrorCode.UNSUPPORTED
  );
  await source.close();
});

test('Android pickNativeReferenceFiles 复用内联元数据免重复 resolveReference，并在引用不可用时释放其余授权', async () => {
  resolveCalls.length = 0;
  releaseCalls.length = 0;
  pickResponse = {
    references: [
      { referenceToken: 'saf_a', name: 'a.pdf', size: 1024, modifiedMs: 100, referenceAvailable: true },
      { referenceToken: 'saf_b', name: 'b.mobi', size: 2048, modifiedMs: 200, referenceAvailable: true }
    ]
  };
  const files = await pickNativeReferenceFiles(true);
  assert.equal(resolveCalls.length, 0, '已有内联 size 时不应逐个重发 resolveReference');
  assert.equal(files.length, 2);
  assert.equal(files[0].nativeReference, 'saf_a');
  assert.equal(files[1].size, 2048);

  pickResponse = {
    references: [
      { referenceToken: 'saf_ok', name: 'ok.epub', size: 512, modifiedMs: 10, referenceAvailable: true },
      { name: 'bad.epub', referenceAvailable: false, referenceError: '文件提供方未授予可持久化的读取权限' }
    ]
  };
  await assert.rejects(
    pickNativeReferenceFiles(true),
    err => err?.code === NativeErrorCode.UNSUPPORTED && /持久化的读取权限/.test(err.message)
  );
  assert.deepEqual(releaseCalls, [['saf_ok']]);
});

test('Android parseMobiFileMetadata 对 homura-reference 路由到 inspectReferenceMobi 且不吞掉 DRM/Huffman/安全限制', async () => {
  resetNativeRuntimeState();
  mobiInspectCalls.length = 0;
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  mobiInspectHandler = async () => ({
    title: 'SAF 原生 MOBI',
    isKf8: true,
    bookType: 'manga',
    pageCount: 99,
    cdeType: 'comic',
    writingMode: 'vertical-rl',
    pageProgression: 'rtl',
    readingDirection: 'rtl',
    compression: 2,
    encoding: 'utf-8',
    imageCount: 99,
    coverBase64: Buffer.from(jpeg).toString('base64'),
    coverMime: 'image/jpeg',
    coverIsThumb: true
  });

  const meta = await parseMobiFileMetadata('homura-reference:saf_mobi_1', '兜底', 480);
  assert.equal(mobiInspectCalls.length, 1);
  assert.equal(mobiInspectCalls[0].referenceToken, 'saf_mobi_1');
  assert.equal(meta.title, 'SAF 原生 MOBI');
  assert.equal(meta.type, 'manga');
  assert.equal(meta.pageCount, 99);
  assert.equal(meta.coverIsThumb, true);

  mobiInspectHandler = async () => { throw new Error('MOBI_DRM: 该电子书带有 DRM 加密，暂不支持打开'); };
  await assert.rejects(
    parseMobiFileMetadata('homura-reference:saf_drm', '兜底'),
    err => err instanceof MobiError && err.code === 'DRM'
  );

  mobiInspectHandler = async () => { throw new Error('NATIVE_LIMIT_EXCEEDED: 封面解码像素过多'); };
  await assert.rejects(
    parseMobiFileMetadata('homura-reference:saf_big', '兜底'),
    err => err?.code === NativeErrorCode.LIMIT_EXCEEDED
  );
});

test('HomuraStore.updateSourceContentFingerprint 按需补写来源指纹且保留既有字段', async t => {
  const originalIndexedDB = globalThis.indexedDB;
  const originalWindowIndexedDB = globalThis.window.indexedDB;
  const sources = new Map([
    ['ref-1', { id: 'ref-1', kind: 'file', name: 'a.pdf', nativeReference: 'saf_1', size: 123 }]
  ]);
  const fakeDb = {
    close() {},
    transaction() {
      const tx = {
        objectStore() {
          return {
            get(id) {
              const req = { result: undefined };
              queueMicrotask(() => {
                req.result = structuredClone(sources.get(id));
                req.onsuccess?.();
              });
              return req;
            },
            put(value) {
              sources.set(value.id, structuredClone(value));
            }
          };
        }
      };
      queueMicrotask(() => {
        queueMicrotask(() => tx.oncomplete?.());
      });
      return tx;
    }
  };
  const fakeIndexedDB = {
    open() {
      const req = {};
      queueMicrotask(() => {
        req.result = fakeDb;
        req.onsuccess?.();
      });
      return req;
    }
  };
  globalThis.window.indexedDB = fakeIndexedDB;
  globalThis.indexedDB = fakeIndexedDB;
  t.after(() => {
    globalThis.window.indexedDB = originalWindowIndexedDB;
    globalThis.indexedDB = originalIndexedDB;
  });

  const { HomuraStore } = await import('../src/services/storage.ts');
  const fingerprint = 'sha256:' + 'a'.repeat(64);
  await HomuraStore.updateSourceContentFingerprint('ref-1', 'saf_1', fingerprint);
  const updated = sources.get('ref-1');
  assert.equal(updated.nativeReference, 'saf_1');
  assert.equal(updated.size, 123);
  assert.equal(updated.contentFingerprint, fingerprint);

  const replacement = { ...updated, nativeReference: 'saf_2', contentFingerprint: 'sha256:' + 'b'.repeat(64) };
  sources.set('ref-1', replacement);
  await assert.rejects(HomuraStore.updateSourceContentFingerprint('ref-1', 'saf_1', fingerprint), /来源已移除或替换/);
  assert.deepEqual(sources.get('ref-1'), replacement);
  sources.delete('ref-1');
  await assert.rejects(HomuraStore.updateSourceContentFingerprint('ref-1', 'saf_1', fingerprint), /来源已移除或替换/);
  assert.equal(sources.has('ref-1'), false);
});
