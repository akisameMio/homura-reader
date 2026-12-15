import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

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

globalThis.window = { indexedDB: null };
const { createPinia, setActivePinia } = await import('pinia');
const { HomuraStore } = await import('../src/services/storage.ts');
const { useShelfStore } = await import('../src/stores/shelf.ts');
const { useImporter } = await import('../src/composables/useImporter.ts');
const { bookReadingStatus } = await import('../src/services/shelfSections.ts');
const { sortShelfBooks } = await import('../src/services/bookTitles.ts');

function makeStore() {
  setActivePinia(createPinia());
  return useShelfStore();
}

function stubLocalStorage(t, storage) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
}

test('重建书架时恢复分类、格式、排序和显式清除的筛选', t => {
  const saved = new Map();
  stubLocalStorage(t, {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value)
  });
  const shelf = makeStore();
  shelf.typeFilter = 'novel';
  shelf.statusFilter = 'reading';
  shelf.sortKey = 'recent';

  const restored = makeStore();
  assert.equal(restored.typeFilter, 'novel');
  assert.equal(restored.statusFilter, 'reading');
  assert.equal(restored.sortKey, 'recent');

  restored.typeFilter = 'images';
  restored.statusFilter = 'finished';
  restored.sortKey = 'lastRead';
  const formatFiltered = makeStore();
  assert.equal(formatFiltered.typeFilter, 'images');
  assert.equal(formatFiltered.statusFilter, 'finished');
  assert.equal(formatFiltered.sortKey, 'lastRead');

  formatFiltered.typeFilter = 'all';
  formatFiltered.statusFilter = 'all';
  formatFiltered.sortKey = 'duration';
  const cleared = makeStore();
  assert.equal(cleared.typeFilter, 'all');
  assert.equal(cleared.statusFilter, 'all');
  assert.equal(cleared.sortKey, 'duration');
});

test('书架忽略无效偏好，存储不可用时仍可切换筛选和排序', t => {
  const storage = {
    getItem: () => 'invalid',
    setItem: () => { throw new Error('Storage denied'); }
  };
  stubLocalStorage(t, storage);
  const shelf = makeStore();
  assert.equal(shelf.typeFilter, 'all');
  assert.equal(shelf.statusFilter, 'all');
  assert.equal(shelf.sortKey, 'title');

  storage.getItem = () => { throw new Error('Storage denied'); };
  const unavailable = makeStore();
  assert.equal(unavailable.typeFilter, 'all');
  assert.equal(unavailable.statusFilter, 'all');
  assert.equal(unavailable.sortKey, 'title');
  unavailable.typeFilter = 'manga';
  unavailable.statusFilter = 'unread';
  unavailable.sortKey = 'recent';
  assert.equal(unavailable.typeFilter, 'manga');
  assert.equal(unavailable.statusFilter, 'unread');
  assert.equal(unavailable.sortKey, 'recent');
});

test('bookReadingStatus 与 sortShelfBooks 按阅读状态、最近阅读、真实进度与阅读时长排序', () => {
  assert.equal(bookReadingStatus(undefined), 'unread');
  assert.equal(bookReadingStatus({ id: 'a', index: 0, total: 10, ratio: 0, updatedAt: 10 }), 'unread');
  assert.equal(bookReadingStatus({ id: 'b', index: 0, total: 10, ratio: 0, readingDurationMs: 500, updatedAt: 10 }), 'reading');
  assert.equal(bookReadingStatus({ id: 'c', index: 2, total: 10, ratio: 0.25, updatedAt: 10 }), 'reading');
  assert.equal(bookReadingStatus({ id: 'd', index: 97, total: 100, ratio: 0.98, updatedAt: 10 }), 'finished');
  assert.equal(bookReadingStatus({ id: 'e', index: 9, total: 10, ratio: 0.5, updatedAt: 10 }), 'finished');

  const books = [
    { id: 'book-a', title: 'Alpha' },
    { id: 'book-b', title: 'Beta' },
    { id: 'book-c', title: 'Gamma' }
  ];
  const progressMap = {
    'book-a': { id: 'book-a', index: 8, total: 10, ratio: 0.85, readingDurationMs: 1200, updatedAt: 100 },
    'book-b': { id: 'book-b', index: 2, total: 10, ratio: 0.2, readingDurationMs: 9000, updatedAt: 300 },
    'book-c': { id: 'book-c', index: 9, total: 10, ratio: 0.5, readingDurationMs: 3600, updatedAt: 200 }
  };

  assert.deepEqual(sortShelfBooks(books, 'lastRead', progressMap).map(item => item.id), ['book-b', 'book-c', 'book-a']);
  assert.deepEqual(sortShelfBooks(books, 'progress', progressMap).map(item => item.id), ['book-c', 'book-a', 'book-b']);
  assert.deepEqual(sortShelfBooks(books, 'duration', progressMap).map(item => item.id), ['book-b', 'book-c', 'book-a']);
});

function makeBook(id = 'book-1') {
  return { id, type: 'novel', format: 'txt', title: id, pageCount: 1 };
}

function makeSource() {
  return { kind: 'file', name: 'sample.txt', size: 1, lastModified: 1, handle: {} };
}

function stubStore(t, overrides) {
  const originals = {};
  for (const [key, value] of Object.entries(overrides)) {
    originals[key] = HomuraStore[key];
    HomuraStore[key] = value;
  }
  t.after(() => {
    Object.assign(HomuraStore, originals);
  });
}

function silenceExpectedLogs(t) {
  const originalError = console.error;
  const originalWarn = console.warn;
  console.error = () => {};
  console.warn = () => {};
  t.after(() => {
    console.error = originalError;
    console.warn = originalWarn;
  });
}

function stubOpfsBookCleanup(t) {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const removedDirs = [];
  const sourceRoot = {
    async removeEntry(name, options) {
      removedDirs.push({ name, recursive: !!options?.recursive });
    }
  };
  const storageRoot = {
    async getDirectoryHandle(name) {
      assert.equal(name, 'homura-sources');
      return sourceRoot;
    }
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'node',
      storage: {
        async getDirectory() {
          return storageRoot;
        }
      }
    }
  });
  t.after(() => {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else delete globalThis.navigator;
  });
  return removedDirs;
}

async function waitFor(predicate, message) {
  for (let i = 0; i < 50; i++) {
    if (predicate()) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail(message);
}

test('导入只有在存档提交成功后才公开书本', async t => {
  const store = makeStore();
  let releaseSave;
  stubStore(t, {
    requestPersistence: async () => ({ supported: true, persisted: true }),
    saveBook: () => new Promise(resolve => {
      releaseSave = resolve;
    })
  });

  const task = store.addBook(makeBook(), makeSource());
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(store.library.length, 0, '落盘未完成时不应先出现在书架');

  releaseSave();
  await task;
  assert.deepEqual(store.library.map(book => book.id), ['book-1']);
});

test('批量导入只刷新一次书架，并在入架前完成资源释放', async t => {
  const store = makeStore();
  const savedBatches = [];
  let libraryLengthDuringRelease = -1;
  stubStore(t, {
    requestPersistence: async () => ({ supported: true, persisted: true }),
    saveBooks: async entries => {
      savedBatches.push(entries.map(entry => entry.meta.id));
    }
  });

  const items = ['book-a', 'book-b', 'book-c'].map(id => ({
    book: makeBook(id),
    source: makeSource(),
    coverThumb: null
  }));
  const result = await store.addBooks(items, {
    onSaved: () => {
      libraryLengthDuringRelease = store.library.length;
    }
  });

  assert.deepEqual(savedBatches, [['book-a', 'book-b', 'book-c']]);
  assert.equal(libraryLengthDuringRelease, 0);
  assert.deepEqual(store.library.map(book => book.id), ['book-c', 'book-b', 'book-a']);
  assert.deepEqual(result.saved.map(book => book.id), ['book-a', 'book-b', 'book-c']);
});

test('存档写入失败不会留下幽灵书', async t => {
  const store = makeStore();
  silenceExpectedLogs(t);
  const removedDirs = stubOpfsBookCleanup(t);
  stubStore(t, {
    requestPersistence: async () => ({ supported: true, persisted: true }),
    saveBook: async () => {
      throw new Error('配额不足');
    }
  });

  await assert.rejects(store.addBook(makeBook(), makeSource()), /配额不足/);
  assert.equal(store.library.length, 0);
  assert.deepEqual(removedDirs, [{ name: 'book-1', recursive: true }]);
});

test('删除元数据失败时保留书本、进度与书库归属', async t => {
  const store = makeStore();
  silenceExpectedLogs(t);
  store.addSampleBook(makeBook);
  store.setProgressRecord({ id: 'book-1', ratio: 0.5, index: 1, total: 2, updatedAt: 1 });
  stubStore(t, {
    deleteBook: async () => {
      throw new Error('IndexedDB 故障');
    }
  });

  await assert.rejects(store.removeBook('book-1'), /IndexedDB 故障/);
  assert.deepEqual(store.library.map(book => book.id), ['book-1']);
  assert.ok(store.progressMap['book-1']);
  assert.match(store.error, /IndexedDB 故障/);
});

test('移除成功会同步清理内存进度，避免设置页计数残留', async t => {
  const store = makeStore();
  store.addSampleBook(makeBook);
  store.setProgressRecord({ id: 'book-1', ratio: 0.5, index: 1, total: 2, updatedAt: 1 });
  stubStore(t, {
    deleteBook: async () => {}
  });

  await store.removeBook('book-1');
  assert.equal(store.library.length, 0);
  assert.equal(store.progressMap['book-1'], undefined);
});

test('清空书架失败时不提前清掉界面状态', async t => {
  const store = makeStore();
  silenceExpectedLogs(t);
  store.addSampleBook(makeBook);
  store.setProgressRecord({ id: 'book-1', ratio: 0.5, index: 1, total: 2, updatedAt: 1 });
  stubStore(t, {
    clear: async () => {
      throw new Error('IndexedDB 故障');
    }
  });

  await assert.rejects(store.clearShelf(), /IndexedDB 故障/);
  assert.deepEqual(store.library.map(book => book.id), ['book-1']);
  assert.ok(store.progressMap['book-1']);
});

test('实际导入与清空共用互斥队列，清空会等待导入完成', async t => {
  const store = makeStore();
  silenceExpectedLogs(t);
  let releaseSave;
  let saveStarted = false;
  let clearCalled = false;
  stubStore(t, {
    requestPersistence: async () => ({ supported: true, persisted: true }),
    saveBook: () => new Promise(resolve => {
      saveStarted = true;
      releaseSave = resolve;
    }),
    clear: async () => {
      clearCalled = true;
    }
  });
  const importer = useImporter();
  const importTask = importer.handleFiles([new File(['hello'], 'sample.txt')]);
  await waitFor(() => saveStarted, '导入没有开始写入存档');

  const clearTask = store.clearShelf();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(clearCalled, false, '导入未结束时不能开始清空');

  releaseSave();
  await importTask;
  await clearTask;
  assert.equal(clearCalled, true);
  assert.equal(store.library.length, 0);
});
