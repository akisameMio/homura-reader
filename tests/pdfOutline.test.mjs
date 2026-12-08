import test from 'node:test';
import assert from 'node:assert/strict';
import { readPdfOutline } from '../src/services/pdfOutline.ts';

test('嵌套目录压平，字符串 dest、Ref dest 与整数 dest 都解析成 1-based 页码', async () => {
  const doc = {
    numPages: 20,
    async getOutline() {
      return [
        {
          title: '第一章', dest: 'chap-1', items: [
            { title: '1.1 小节', dest: [1], items: [] }
          ]
        },
        { title: '第二章', dest: [{ num: 5, gen: 0 }], items: [] },
        { title: '附录', dest: [8], items: [] }
      ];
    },
    async getDestination(id) { return id === 'chap-1' ? [{ num: 0, gen: 0 }] : null; },
    async getPageIndex(ref) { return ref.num; }
  };
  assert.deepEqual(await readPdfOutline(doc), [
    { title: '第一章', page: 1, depth: 0 },
    { title: '1.1 小节', page: 2, depth: 1 },
    { title: '第二章', page: 6, depth: 0 },
    { title: '附录', page: 9, depth: 0 }
  ]);
});

test('父节点无 dest 时继承第一个可跳转子项，纯外链条目不展示', async () => {
  const doc = {
    numPages: 10,
    async getOutline() {
      return [
        {
          title: '卷首', dest: null, items: [
            { title: '序章', dest: [2], items: [] },
            { title: '外链', dest: null, url: 'https://example.com', items: [] }
          ]
        },
        { title: '外链', dest: null, url: 'https://example.com', items: [] },
        { title: '无子项父节点', dest: null, items: [] }
      ];
    }
  };
  assert.deepEqual(await readPdfOutline(doc), [
    { title: '卷首', page: 3, depth: 0 },
    { title: '序章', page: 3, depth: 1 }
  ]);
});

test('单条 dest 解析失败只丢弃该条，其余条目保留', async () => {
  const doc = {
    numPages: 8,
    async getOutline() {
      return [
        { title: '坏引用', dest: [{ num: 99, gen: 0 }], items: [] },
        { title: '好条目', dest: [3], items: [] },
        { title: '未知命名目标', dest: 'missing', items: [] }
      ];
    },
    async getDestination() { return null; },
    async getPageIndex() { throw new Error('bad ref'); }
  };
  assert.deepEqual(await readPdfOutline(doc), [{ title: '好条目', page: 4, depth: 0 }]);
});

test('空标题丢弃但保留子项，页码越界时 clamp 到最后一页', async () => {
  const doc = {
    numPages: 5,
    async getOutline() {
      return [
        { title: '   ', dest: [0], items: [{ title: '子项', dest: [99], items: [] }] }
      ];
    }
  };
  assert.deepEqual(await readPdfOutline(doc), [{ title: '子项', page: 5, depth: 1 }]);
});

test('无 outline、读取失败或结构异常时返回空数组', async () => {
  assert.deepEqual(await readPdfOutline(null), []);
  assert.deepEqual(await readPdfOutline({}), []);
  assert.deepEqual(await readPdfOutline({ numPages: 3, async getOutline() { throw new Error('损坏'); } }), []);
  assert.deepEqual(await readPdfOutline({ numPages: 3, async getOutline() { return null; } }), []);
  assert.deepEqual(await readPdfOutline({ numPages: 3, async getOutline() { return 'bad'; } }), []);
});

test('条目数与层级深度有上限', async () => {
  const deep = {
    title: 'L0', dest: [0], items: [
      { title: 'L1', dest: [1], items: [{ title: 'L2', dest: [2], items: [] }] }
    ]
  };
  assert.deepEqual((await readPdfOutline({ numPages: 10, getOutline: async () => [deep] }, { maxDepth: 1 })).map(entry => entry.title), ['L0', 'L1']);
  assert.deepEqual((await readPdfOutline({ numPages: 10, getOutline: async () => [deep] }, { maxEntries: 2 })).map(entry => entry.title), ['L0', 'L1']);
  assert.deepEqual(await readPdfOutline({
    numPages: 10,
    getOutline: async () => [{ title: '卷首', items: [{ title: '序章', dest: [2] }] }]
  }, { maxEntries: 1 }), [{ title: '卷首', page: 3, depth: 0 }]);

  const many = {
    numPages: 10,
    getOutline: async () => Array.from({ length: 5 }, (_, index) => ({ title: `T${index}`, dest: [index], items: [] }))
  };
  assert.equal((await readPdfOutline(many, { maxEntries: 2 })).length, 2);
});

test('重复的命名目标与 Ref 会去重解析，并发批量解析保持原有顺序', async () => {
  let destCalls = 0;
  let pageIndexCalls = 0;
  const doc = {
    numPages: 30,
    async getOutline() {
      return [
        { title: '一', dest: 'shared-dest', items: [] },
        { title: '二', dest: 'shared-dest', items: [] },
        { title: '三', dest: [{ num: 4, gen: 0 }], items: [] },
        { title: '四', dest: [{ num: 4, gen: 0 }], items: [] },
        ...Array.from({ length: 10 }, (_, idx) => ({ title: `章${idx}`, dest: [idx + 5], items: [] }))
      ];
    },
    async getDestination(id) {
      destCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 2));
      return id === 'shared-dest' ? [{ num: 1, gen: 0 }] : null;
    },
    async getPageIndex(ref) {
      pageIndexCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 2));
      return ref.num;
    }
  };

  const entries = await readPdfOutline(doc, { maxEntries: 6 });
  assert.equal(destCalls, 1, '相同命名目标应只查询一次');
  assert.equal(pageIndexCalls, 2, '相同 (num, gen) 的 Ref 应只解析一次');
  assert.deepEqual(entries, [
    { title: '一', page: 2, depth: 0 },
    { title: '二', page: 2, depth: 0 },
    { title: '三', page: 5, depth: 0 },
    { title: '四', page: 5, depth: 0 },
    { title: '章0', page: 6, depth: 0 },
    { title: '章1', page: 7, depth: 0 }
  ]);
});

test('AbortSignal 已中止或在解析途中中止时立即停止并返回空数组', async () => {
  const preAborted = new AbortController();
  preAborted.abort();
  let outlineFetched = 0;
  assert.deepEqual(await readPdfOutline({
    numPages: 5,
    async getOutline() {
      outlineFetched += 1;
      return [{ title: '第一章', dest: [0], items: [] }];
    }
  }, { signal: preAborted.signal }), []);
  assert.equal(outlineFetched, 0);

  const midAbort = new AbortController();
  let pageIndexCalls = 0;
  const doc = {
    numPages: 20,
    async getOutline() {
      return Array.from({ length: 12 }, (_, idx) => ({
        title: `T${idx}`,
        dest: [{ num: idx, gen: 0 }],
        items: []
      }));
    },
    async getPageIndex(ref) {
      pageIndexCalls += 1;
      midAbort.abort();
      await new Promise(resolve => setTimeout(resolve, 5));
      return ref.num;
    }
  };

  const result = await readPdfOutline(doc, { signal: midAbort.signal });
  assert.deepEqual(result, []);
  assert.ok(pageIndexCalls <= 8, '中止后不应继续触发后续批次解析');
});
