import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_TITLE_CACHE_ENTRIES,
  clearBookTitleCachesForTest,
  compareBookTitles,
  matchesBookQuery,
  normalizeBookTitle,
  prewarmBookTitleKeys
} from '../src/services/bookTitles.ts';
import {
  buildBookTitleIndexCore,
  computeBookSearchKey,
  computeTitleSortKey
} from '../src/services/bookTitlesCore.ts';
import {
  resetWorkerPoolsForTest,
  setComputeWorkerFactoryForTest
} from '../src/services/computeWorkerClient.ts';

function createMockComputeWorker(handler) {
  const listeners = {
    message: new Set(),
    error: new Set(),
    messageerror: new Set()
  };
  const posted = [];

  return {
    posted,
    postMessage(message, transfer) {
      posted.push({ message, transfer });
      if (handler) {
        queueMicrotask(() => handler(this, message));
      }
    },
    addEventListener(type, listener) {
      listeners[type]?.add(listener);
    },
    removeEventListener(type, listener) {
      listeners[type]?.delete(listener);
    },
    terminate() {},
    emitMessage(data) {
      for (const listener of [...listeners.message]) {
        listener({ data });
      }
    },
    emitError(event = { message: 'Worker crashed' }) {
      for (const listener of [...listeners.error]) {
        listener(event);
      }
    }
  };
}

afterEach(() => {
  clearBookTitleCachesForTest();
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(null);
});

test('buildBookTitleIndexCore 去重并生成与主线程完全一致的排序与检索键', () => {
  const rawBooks = [
    { title: '  《阿甘》 ', author: '作者甲' },
    { title: '《阿甘》', author: '作者甲' },
    { title: '《阿甘》', author: '作者乙' },
    { title: '重庆10', author: '' },
    { title: '重庆2', author: '' },
    { title: '10号', author: 'Author A' },
    { title: '2号', author: 'Author B' },
    { title: '药师少女的独语 第八卷', author: '日向夏' }
  ];

  const index = buildBookTitleIndexCore(rawBooks);

  // 《阿甘》出现 3 次但仅生成 1 个 sortKey；author 不同生成 2 个 searchKey
  assert.equal(index.sortKeys.length, 6);
  assert.equal(index.searchKeys.length, 7);

  for (const book of rawBooks) {
    const normTitle = normalizeBookTitle(book.title);
    const normAuthor = normalizeBookTitle(book.author);
    const expectedSort = computeTitleSortKey(normTitle);
    const expectedSearch = computeBookSearchKey(normTitle, normAuthor);

    assert.deepEqual(
      index.sortKeys.find((k) => k.title === normTitle),
      expectedSort
    );
    assert.deepEqual(
      index.searchKeys.find((k) => k.title === normTitle && k.author === normAuthor),
      expectedSearch
    );
  }

  // 验证排序和搜索行为与主线程一致
  const sortedByCore = [...rawBooks]
    .sort((a, b) => {
      const ka = index.sortKeys.find((k) => k.title === normalizeBookTitle(a.title));
      const kb = index.sortKeys.find((k) => k.title === normalizeBookTitle(b.title));
      return ka.group - kb.group || ka.phonetic.localeCompare(kb.phonetic, 'en', { numeric: true });
    })
    .map((b) => b.title);
  const sortedByMain = [...rawBooks].sort(compareBookTitles).map((b) => b.title);
  assert.deepEqual(sortedByCore, sortedByMain);

  const yaoshi = { title: '药师少女的独语 第八卷', author: '日向夏' };
  const yaoshiSearch = index.searchKeys.find((k) => k.title === normalizeBookTitle(yaoshi.title));
  assert.equal(matchesBookQuery(yaoshi, 'yssnddy'), yaoshiSearch.pinyinInitials.includes('yssnddy'));
  assert.equal(matchesBookQuery(yaoshi, 'rxx'), yaoshiSearch.pinyinInitials.includes('rxx'));
});

test('prewarmBookTitleKeys 低于 minCount 时跳过派发，达到阈值后派发到 Worker 并命中克隆对象缓存', async () => {
  const dispatched = [];
  setComputeWorkerFactoryForTest(() =>
    createMockComputeWorker((worker, msg) => {
      dispatched.push(msg);
      // 注入可观察的索引键，确认新克隆对象确实命中了 Worker 预热的字符串缓存
      const result = buildBookTitleIndexCore(msg.payload.entries);
      for (const s of result.searchKeys) {
        if (s.title === '测试书名 0') {
          s.pinyinFull = 'mockworkerhit';
          s.pinyinInitials = 'mwh';
        }
      }
      worker.emitMessage({ id: msg.id, ok: true, result });
    })
  );

  // 低于默认 minCount (24) 时不派发
  const smallBatch = Array.from({ length: 23 }, (_, i) => ({
    title: `测试书名 ${i}`,
    author: `作者 ${i}`
  }));
  const skippedCount = await prewarmBookTitleKeys(smallBatch);
  assert.equal(skippedCount, 0);
  assert.equal(dispatched.length, 0);

  // 达到 24 条后派发给 Compute Worker
  const fullBatch = Array.from({ length: 24 }, (_, i) => ({
    title: `测试书名 ${i}`,
    author: `作者 ${i}`
  }));
  const storedCount = await prewarmBookTitleKeys(fullBatch);
  assert.equal(storedCount, 48);
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].op, 'buildBookTitleIndex');
  assert.equal(dispatched[0].payload.entries.length, 24);

  // 新的克隆对象（WeakMap 未命中）应直接命中字符串缓存
  const cloned = { ...fullBatch[0] };
  assert.equal(matchesBookQuery(cloned, 'mwh'), true);
  assert.equal(matchesBookQuery(cloned, 'mockworkerhit'), true);

  // 重复预热同一批数据时全部已缓存，不再派发
  const secondRun = await prewarmBookTitleKeys(fullBatch, { minCount: 1 });
  assert.equal(secondRun, 0);
  assert.equal(dispatched.length, 1);
});

test('修改 book.title 或 book.author 时 WeakMap 准确失效并重新解析', () => {
  const book = { title: 'Ｚｅｂｒａ', author: '旧作者' };
  assert.ok(compareBookTitles(book, { title: 'Apple' }) > 0);
  assert.equal(matchesBookQuery(book, 'jzz'), true);

  book.title = '《阿甘》';
  book.author = '日向夏';
  assert.ok(compareBookTitles(book, { title: 'Apple' }) < 0);
  assert.equal(matchesBookQuery(book, 'jzz'), false);
  assert.equal(matchesBookQuery(book, 'rxx'), true);
});

test('有界缓存达到上限后淘汰最早插入的键', async () => {
  const dispatched = [];
  setComputeWorkerFactoryForTest(() =>
    createMockComputeWorker((worker, msg) => {
      dispatched.push(msg.payload.entries.length);
      // 直接构造轻量结果避免 5000 次分词耗时
      const sortKeys = [];
      const searchKeys = [];
      const seenTitles = new Set();
      for (const entry of msg.payload.entries) {
        if (!seenTitles.has(entry.title)) {
          seenTitles.add(entry.title);
          sortKeys.push({ title: entry.title, phonetic: entry.title, group: 1 });
        }
        searchKeys.push({
          title: entry.title,
          author: entry.author,
          pinyinFull: entry.title,
          pinyinInitials: entry.title
        });
      }
      worker.emitMessage({ id: msg.id, ok: true, result: { sortKeys, searchKeys } });
    })
  );

  const initialBatch = Array.from({ length: MAX_TITLE_CACHE_ENTRIES }, (_, i) => ({
    title: `book-${i}`,
    author: `author-${i}`
  }));
  const firstStored = await prewarmBookTitleKeys(initialBatch);
  assert.equal(firstStored, MAX_TITLE_CACHE_ENTRIES * 2);

  // 再插入第 5001 个新条目，应触发淘汰最早的 book-0
  const overflowStored = await prewarmBookTitleKeys(
    [{ title: 'book-overflow', author: 'author-overflow' }],
    { minCount: 1 }
  );
  assert.equal(overflowStored, 2);

  // book-1 仍在缓存中，预热应直接返回 0 且不再派发
  const hitSecond = await prewarmBookTitleKeys(
    [{ title: 'book-1', author: 'author-1' }],
    { minCount: 1 }
  );
  assert.equal(hitSecond, 0);
  assert.equal(dispatched.length, 2);

  // book-0 已被淘汰，重新预热会再次派发并返回 2
  const evictedFirst = await prewarmBookTitleKeys(
    [{ title: 'book-0', author: 'author-0' }],
    { minCount: 1 }
  );
  assert.equal(evictedFirst, 2);
  assert.equal(dispatched.length, 3);
});

test('WorkerInfraError 或任务失败时静默返回 0 不抛出异常', async () => {
  setComputeWorkerFactoryForTest(() =>
    createMockComputeWorker((worker) => {
      worker.emitError({ message: 'Compute worker crashed' });
    })
  );

  const batch = Array.from({ length: 24 }, (_, i) => ({
    title: `故障测试 ${i}`,
    author: '作者'
  }));
  const crashedResult = await prewarmBookTitleKeys(batch);
  assert.equal(crashedResult, 0);

  // 构造函数同步失败触发永久禁用池时同样静默返回 0
  resetWorkerPoolsForTest();
  setComputeWorkerFactoryForTest(() => {
    throw new Error('Worker disabled by CSP');
  });
  const disabledResult = await prewarmBookTitleKeys(batch);
  assert.equal(disabledResult, 0);
});
