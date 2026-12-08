import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@tauri-apps/plugin-fs') {
      return {
        url: 'homura-mock://tauri-fs',
        shortCircuit: true
      };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === 'homura-mock://tauri-fs') {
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

const { createPooledRangeSource } = await import('../src/services/nativeStorage.ts');

function createFakeBackingFile(size) {
  const data = new Uint8Array(size);
  for (let i = 0; i < size; i++) data[i] = (i * 31 + 7) & 0xff;
  return data;
}

function createMockHandleFactory(data, options = {}) {
  let openCount = 0;
  let closeCount = 0;
  let seekCount = 0;
  let readCount = 0;
  let failOnReadAttempt = options.failOnReadAttempt ?? 0;

  const openHandle = async () => {
    openCount += 1;
    let cursor = 0;
    let closed = false;
    return {
      async seek(offset) {
        if (closed) throw new Error('handle already closed');
        seekCount += 1;
        cursor = offset;
      },
      async read(buffer) {
        if (closed) throw new Error('handle already closed');
        readCount += 1;
        if (failOnReadAttempt > 0 && readCount === failOnReadAttempt) {
          throw new Error('stale fd');
        }
        await new Promise(resolve => setTimeout(resolve, 2));
        if (cursor >= data.length) return 0;
        const n = Math.min(buffer.length, data.length - cursor);
        buffer.set(data.subarray(cursor, cursor + n), 0);
        cursor += n;
        return n;
      },
      async close() {
        if (closed) return;
        closed = true;
        closeCount += 1;
      }
    };
  };

  return {
    openHandle,
    stats: () => ({ openCount, closeCount, seekCount, readCount })
  };
}

test('复用的文件句柄支持并发读取不串位，且命中对齐块 LRU 缓存不重复走 IO', async () => {
  const data = createFakeBackingFile(4096);
  const mock = createMockHandleFactory(data);
  const source = createPooledRangeSource({
    size: data.length,
    openHandle: mock.openHandle,
    blockSize: 1024,
    maxCachedBlocks: 2,
    idleCloseMs: 5000
  });

  // 并发读取同一块的不同区间 + 跨块区间
  const [a, b, c] = await Promise.all([
    source.read(10, 110),
    source.read(200, 300),
    source.read(900, 1200)
  ]);

  assert.deepEqual(a, data.subarray(10, 110));
  assert.deepEqual(b, data.subarray(200, 300));
  assert.deepEqual(c, data.subarray(900, 1200));
  assert.equal(mock.stats().openCount, 1, '多次并发读取只应打开一次文件句柄');
  assert.equal(mock.stats().readCount, 2, '只应读取 block 0 和 block 1 各一次');

  // 篡改返回的 Uint8Array 不应污染内部块缓存
  a.fill(0);
  const aAgain = await source.read(10, 110);
  assert.deepEqual(aAgain, data.subarray(10, 110));
  assert.equal(mock.stats().readCount, 2, '命中缓存不应增加底层 read 次数');

  // 触发 LRU 淘汰（容量为 2：当前缓存有 block 1, block 0；读 block 2 后应淘汰 block 1）
  const d = await source.read(2048, 2500);
  assert.deepEqual(d, data.subarray(2048, 2500));
  assert.equal(mock.stats().readCount, 3);

  // block 0 刚被访问过仍在缓存中，不应触发 IO
  await source.read(0, 64);
  assert.equal(mock.stats().readCount, 3);

  const closing = source.close();
  assert.equal(source.close(), closing, '并发关闭应等候同一次句柄释放');
  await closing;
  assert.equal(source.closed, true);
  assert.equal(mock.stats().closeCount, 1);
});

test('复用句柄遇到瞬态失效会自动关闭并重开重试一次', async () => {
  const data = createFakeBackingFile(2048);
  // 第 2 次底层 read（即复用的句柄读取 block 1 时）抛错
  const mock = createMockHandleFactory(data, { failOnReadAttempt: 2 });
  const source = createPooledRangeSource({
    size: data.length,
    openHandle: mock.openHandle,
    blockSize: 1024,
    maxCachedBlocks: 4,
    idleCloseMs: 5000
  });

  const first = await source.read(0, 512);
  assert.deepEqual(first, data.subarray(0, 512));

  const second = await source.read(1024, 1536);
  assert.deepEqual(second, data.subarray(1024, 1536));
  assert.equal(mock.stats().openCount, 2, '旧句柄失效后应自动重开一次');
  assert.equal(mock.stats().closeCount, 1, '失效旧句柄应被关闭');

  await source.close();
  assert.equal(mock.stats().closeCount, 2);
});

test('空闲超时后自动关闭句柄，下次读取无缝重开', async () => {
  const data = createFakeBackingFile(1024);
  const mock = createMockHandleFactory(data);
  const source = createPooledRangeSource({
    size: data.length,
    openHandle: mock.openHandle,
    blockSize: 512,
    maxCachedBlocks: 1,
    idleCloseMs: 30
  });

  await source.read(0, 100);
  assert.equal(mock.stats().openCount, 1);
  assert.equal(mock.stats().closeCount, 0);

  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(mock.stats().closeCount, 1, '空闲超时后应自动释放文件句柄');

  // 读另一个未缓存块应自动重新打开句柄
  const second = await source.read(512, 700);
  assert.deepEqual(second, data.subarray(512, 700));
  assert.equal(mock.stats().openCount, 2);

  await source.close();
});

test('readUncached 跳过未命中块缓存且直接读精确长度，命中已缓存块时零 IO 返回', async () => {
  const data = createFakeBackingFile(4096);
  const readSizes = [];
  const source = createPooledRangeSource({
    size: data.length,
    openHandle: async () => {
      let cursor = 0;
      return {
        async seek(offset) { cursor = offset; },
        async read(buffer) {
          readSizes.push(buffer.length);
          const n = Math.min(buffer.length, data.length - cursor);
          buffer.set(data.subarray(cursor, cursor + n), 0);
          cursor += n;
          return n;
        },
        async close() {}
      };
    },
    blockSize: 1024,
    maxCachedBlocks: 2,
    idleCloseMs: 5000
  });

  // 未命中缓存的 12 字节探测不应触发 1024 字节整块拉取
  const probe1 = await source.readUncached(1500, 1512);
  assert.deepEqual(probe1, data.subarray(1500, 1512));
  assert.deepEqual(readSizes, [12]);

  // 通过正常 .read 拉取并缓存 block 0 (0..1024)
  const blk0 = await source.read(0, 64);
  assert.deepEqual(blk0, data.subarray(0, 64));
  assert.deepEqual(readSizes, [12, 1024]);

  // 落入已缓存 block 0 内的 readUncached 应零 IO 直接命中
  const probe2 = await source.readUncached(200, 212);
  assert.deepEqual(probe2, data.subarray(200, 212));
  assert.deepEqual(readSizes, [12, 1024]);

  await source.close();
});
