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
globalThis.window = {
  __TAURI__: {
    core: {
      invoke: async (command, args) => {
        if (command === 'plugin:android-archive|resolveReference') {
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
        throw new Error(`未模拟原生命令：${command}`);
      }
    }
  }
};

const { decodeBase64ToBytes, openNativeReferenceSource } = await import('../src/services/nativeReference.ts');
const { NativeErrorCode } = await import('../src/services/nativeRuntime.ts');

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
