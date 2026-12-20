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

const { createBookRepository, toBookMetadata, bookRepository } = await import('../src/services/bookRepository.ts');
const { getCachedEpubDetailPreview, loadEpubDetailPreview, clearEpubDetailPreviewCache } = await import('../src/services/epubDetailPreview.ts');
const { serializeManagedNovelSource } = await import('../src/services/smartStorage.ts');
const { HomuraStore } = await import('../src/services/storage.ts');

function createFakeStore(overrides = {}) {
  const sources = new Map();
  let remainingRefs = new Set();
  return {
    sources,
    setRemainingRefs(refs) { remainingRefs = new Set(refs); },
    requestPersistence: async () => ({ supported: true, persisted: true }),
    saveBook: async () => {},
    saveBooks: async () => {},
    listBooks: async () => [],
    readBookCovers: async () => null,
    updateBookCover: async () => ({ coverBlob: null, customCoverBlob: null }),
    updateBookMeta: async () => {},
    updateBookFavorite: async () => {},
    getSource: async id => sources.get(id) ?? null,
    listNativeReferences: async () => new Set(remainingRefs),
    replaceBookSource: async (id, next) => { sources.set(id, next); },
    listCollections: async () => [],
    saveCollections: async items => items,
    clearProgress: async () => {},
    deleteProgress: async () => {},
    deleteBook: async id => { sources.delete(id); },
    clear: async () => { sources.clear(); remainingRefs = new Set(); },
    estimateStorage: async () => null,
    readSyncSnapshot: async () => ({ books: [], progress: [], collections: [] }),
    ...overrides
  };
}

function createFakePorts(storeOverrides = {}, portOverrides = {}) {
  const calls = [];
  const store = createFakeStore(storeOverrides);
  const ports = {
    store,
    runMutation: action => action(),
    ensureReadPermission: async () => true,
    verifyReplacementBookSource: async () => {},
    createCoverThumbnail: async () => null,
    canUseNativeStorage: () => false,
    nativeFilePath: (bookId, rel) => `books/${bookId}/${rel}`,
    putNativeFile: async path => path,
    removeNativeBookDir: async id => { calls.push(['removeNativeBookDir', id]); },
    removeNativeFile: async path => { calls.push(['removeNativeFile', path]); },
    getOpfsFile: async () => { throw new Error('not found'); },
    putOpfsFile: async path => path,
    removeBookDir: async id => { calls.push(['removeBookDir', id]); },
    removeOpfsFile: async path => { calls.push(['removeOpfsFile', path]); },
    isAndroid: false,
    canUseOPFS: false,
    loadSmartArchive: async () => null,
    forgetSmartArchive: async id => { calls.push(['forgetSmartArchive', id]); },
    forgetSmartReading: async id => { calls.push(['forgetSmartReading', id ?? 'ALL']); },
    fingerprintSource: async () => 'fp-expected',
    fingerprintNativeReference: async () => 'fp-expected',
    nativeReferencesOf: source => source?.nativeReference ? [source.nativeReference] : [],
    pickNativeReferenceFiles: async () => [],
    releaseNativeReferences: async tokens => { calls.push(['releaseNativeReferences', [...tokens]]); },
    makeManagedNovelSource: (previous, archive) => ({ kind: 'managed', name: previous.name, managedArchive: archive }),
    evictRemoteRange: async id => { calls.push(['evictRemoteRange', id]); },
    clearRemoteRange: async () => { calls.push(['clearRemoteRange']); },
    clearDailyReadingEntries: async () => { calls.push(['clearDailyReadingEntries']); },
    ...portOverrides
  };
  return { ports, store, calls };
}

test('toBookMetadata 仅保留白名单元数据字段并剥离重对象', () => {
  const result = toBookMetadata({
    id: 'b1',
    title: 'Sample',
    type: 'novel',
    format: 'txt',
    pageCount: 12,
    favorite: true,
    chapters: [{ title: 'c1', content: 'huge' }],
    zipContent: {}
  });
  assert.deepEqual(result, {
    id: 'b1',
    title: 'Sample',
    type: 'novel',
    format: 'txt',
    pageCount: 12,
    favorite: true
  });
  assert.equal('chapters' in result, false);
  assert.equal('zipContent' in result, false);
});

test('persistBook 失败时回收 OPFS 与 AppData 暂存目录', async () => {
  const { ports, calls } = createFakePorts({
    saveBook: async () => { throw new Error('disk full'); }
  });
  const repo = createBookRepository(ports);
  await assert.rejects(
    repo.persistBook(
      { id: 'b-fail', type: 'novel', format: 'txt', title: 'Fail', pageCount: 1 },
      { kind: 'file', name: 'fail.txt', size: 1, lastModified: 1, blob: new Blob(['x']) },
      { coverThumb: null }
    ),
    /disk full/
  );
  assert.deepEqual(calls, [
    ['removeBookDir', 'b-fail'],
    ['removeNativeBookDir', 'b-fail']
  ]);
});

test('persistBooks 批事务失败时仅回收非 preStaged 条目', async () => {
  const { ports, calls } = createFakePorts({
    saveBooks: async () => { throw new Error('batch abort'); }
  });
  const repo = createBookRepository(ports);
  await assert.rejects(
    repo.persistBooks([
      {
        book: { id: 'b-normal', type: 'novel', format: 'txt', title: 'Normal', pageCount: 1 },
        source: { kind: 'file', name: 'n.txt', size: 1, lastModified: 1, blob: new Blob(['n']) },
        coverThumb: null
      },
      {
        book: { id: 'b-prestaged', type: 'novel', format: 'epub', title: 'Pre', pageCount: 1 },
        source: { kind: 'file', name: 'p.epub', size: 1, lastModified: 1, nativePath: 'books/b-prestaged/source/p.epub', preStaged: true },
        coverThumb: null
      }
    ]),
    /batch abort/
  );
  assert.deepEqual(calls, [
    ['removeBookDir', 'b-normal'],
    ['removeNativeBookDir', 'b-normal']
  ]);
});

test('deleteBook 按序执行提交→onCommitted→生命周期广播→回收，且仅释放未引用 token', async () => {
  const events = [];
  const order = [];
  const { ports, store, calls } = createFakePorts({
    deleteBook: async id => {
      order.push(['store.deleteBook', id]);
      store.sources.delete(id);
      store.setRemainingRefs(['shared-ref']);
    }
  });
  store.sources.set('b1', { kind: 'file', name: 'a.epub', nativeReference: 'only-b1' });
  store.setRemainingRefs(['only-b1', 'shared-ref']);
  const repo = createBookRepository({
    ...ports,
    nativeReferencesOf: () => ['only-b1', 'shared-ref']
  });
  repo.onBookLifecycle(event => {
    order.push(['event', event.type, event.bookId]);
    events.push(event);
  });
  repo.onBookLifecycle(() => { throw new Error('listener boom'); });

  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    await repo.deleteBook('b1', {
      onCommitted: ({ previous }) => {
        order.push(['onCommitted', previous?.nativeReference]);
      }
    });
  } finally {
    console.warn = originalWarn;
  }

  assert.deepEqual(order, [
    ['store.deleteBook', 'b1'],
    ['onCommitted', 'only-b1'],
    ['event', 'book-deleted', 'b1']
  ]);
  assert.deepEqual(events, [{ type: 'book-deleted', bookId: 'b1' }]);
  assert.deepEqual(calls, [
    ['forgetSmartReading', 'b1'],
    ['evictRemoteRange', 'b1'],
    ['releaseNativeReferences', ['only-b1']]
  ]);
});

test('deleteBook 提交失败时不触发 onCommitted、事件广播或资源回收', async () => {
  const events = [];
  let committed = false;
  const { ports, store, calls } = createFakePorts({
    deleteBook: async () => { throw new Error('tx failed'); }
  });
  store.sources.set('b1', { kind: 'file', name: 'a.epub', nativeReference: 'ref-1' });
  const repo = createBookRepository(ports);
  repo.onBookLifecycle(event => events.push(event));

  await assert.rejects(
    repo.deleteBook('b1', { onCommitted: () => { committed = true; } }),
    /tx failed/
  );
  assert.equal(committed, false);
  assert.deepEqual(events, []);
  assert.deepEqual(calls, []);
});

test('clearShelf 快照引用并在提交后广播 shelf-cleared 并回收全部资源', async () => {
  const order = [];
  const { ports, store, calls } = createFakePorts({
    clear: async () => {
      order.push('store.clear');
      store.sources.clear();
      store.setRemainingRefs([]);
    }
  });
  store.setRemainingRefs(['ref-a', 'ref-b']);
  const repo = createBookRepository(ports);
  repo.onBookLifecycle(event => order.push(`event:${event.type}`));

  await repo.clearShelf({ onCommitted: () => order.push('onCommitted') });

  assert.deepEqual(order, ['store.clear', 'onCommitted', 'event:shelf-cleared']);
  assert.deepEqual(calls, [
    ['forgetSmartReading', 'ALL'],
    ['clearRemoteRange'],
    ['clearDailyReadingEntries'],
    ['releaseNativeReferences', ['ref-a', 'ref-b']]
  ]);
});

test('clearShelf 提交失败时不广播且不回收', async () => {
  const events = [];
  const { ports, store, calls } = createFakePorts({
    clear: async () => { throw new Error('clear failed'); }
  });
  store.setRemainingRefs(['ref-a']);
  const repo = createBookRepository(ports);
  repo.onBookLifecycle(event => events.push(event));

  await assert.rejects(repo.clearShelf(), /clear failed/);
  assert.deepEqual(events, []);
  assert.deepEqual(calls, []);
});

test('relinkBookSource 指纹不匹配时拒绝且释放新授权、不广播事件', async () => {
  const events = [];
  const { ports, store, calls } = createFakePorts({}, {
    pickNativeReferenceFiles: async () => [{
      name: 'wrong.epub',
      size: 10,
      lastModified: 2,
      nativePath: '/tmp/wrong.epub',
      nativeReference: 'new-ref'
    }],
    fingerprintSource: async () => 'fp-old',
    fingerprintNativeReference: async () => 'fp-new'
  });
  store.sources.set('b1', { kind: 'file', name: 'orig.epub', nativeReference: 'old-ref' });
  const repo = createBookRepository(ports);
  repo.onBookLifecycle(event => events.push(event));

  await assert.rejects(repo.relinkBookSource({ id: 'b1' }), /内容不同/);
  assert.deepEqual(events, []);
  assert.deepEqual(calls, [['releaseNativeReferences', ['new-ref']]]);
  assert.equal(store.sources.get('b1').nativeReference, 'old-ref');
});

test('relinkBookSource 验证通过后替换来源、广播 source-changed 并回收旧资源', async () => {
  const events = [];
  const { ports, store, calls } = createFakePorts({}, {
    pickNativeReferenceFiles: async () => [{
      name: 'renamed.epub',
      size: 20,
      lastModified: 3,
      nativePath: '/tmp/renamed.epub',
      nativeReference: 'new-ref'
    }],
    fingerprintSource: async () => 'fp-same',
    fingerprintNativeReference: async () => 'fp-same'
  });
  store.sources.set('b1', { kind: 'file', name: 'orig.epub', nativeReference: 'old-ref' });
  store.setRemainingRefs(['old-ref']);
  const repo = createBookRepository({
    ...ports,
    store: {
      ...store,
      replaceBookSource: async (id, next) => {
        store.sources.set(id, next);
        store.setRemainingRefs(['new-ref']);
      }
    }
  });
  repo.onBookLifecycle(event => events.push(event));

  assert.equal(await repo.relinkBookSource({ id: 'b1' }), true);
  assert.equal(store.sources.get('b1').name, 'orig.epub');
  assert.equal(store.sources.get('b1').nativeReference, 'new-ref');
  assert.deepEqual(events, [{ type: 'source-changed', bookId: 'b1' }]);
  assert.deepEqual(calls, [
    ['forgetSmartArchive', 'b1'],
    ['removeNativeBookDir', 'b1'],
    ['removeBookDir', 'b1'],
    ['releaseNativeReferences', ['old-ref']]
  ]);
});

test('keepSmartArchive 无存档返回 false；有存档时替换来源并广播 source-changed', async () => {
  const events = [];
  const { ports, store, calls } = createFakePorts();
  store.sources.set('b1', { kind: 'file', name: 'novel.txt', nativeReference: 'old-ref' });
  const repoNone = createBookRepository(ports);
  assert.equal(await repoNone.keepSmartArchive({ id: 'b1' }), false);

  const archive = { format: 'txt', sourceFingerprint: 'fp', chapters: [] };
  const repo = createBookRepository({
    ...ports,
    loadSmartArchive: async () => archive,
    store: {
      ...store,
      replaceBookSource: async (id, next) => {
        store.sources.set(id, next);
        store.setRemainingRefs([]);
      }
    }
  });
  repo.onBookLifecycle(event => events.push(event));
  assert.equal(await repo.keepSmartArchive({ id: 'b1' }), true);
  assert.equal(store.sources.get('b1').kind, 'managed');
  assert.deepEqual(events, [{ type: 'source-changed', bookId: 'b1' }]);
  assert.deepEqual(calls, [
    ['forgetSmartArchive', 'b1'],
    ['releaseNativeReferences', ['old-ref']]
  ]);
});

test('epubDetailPreview 订阅 bookRepository 生命周期并清理对应缓存', async t => {
  clearEpubDetailPreviewCache();
  const originalDeleteBook = HomuraStore.deleteBook;
  const originalClear = HomuraStore.clear;
  const originalGetSource = HomuraStore.getSource;
  const originalListRefs = HomuraStore.listNativeReferences;
  HomuraStore.deleteBook = async () => {};
  HomuraStore.clear = async () => {};
  HomuraStore.getSource = async () => null;
  HomuraStore.listNativeReferences = async () => new Set();
  t.after(() => {
    clearEpubDetailPreviewCache();
    HomuraStore.deleteBook = originalDeleteBook;
    HomuraStore.clear = originalClear;
    HomuraStore.getSource = originalGetSource;
    HomuraStore.listNativeReferences = originalListRefs;
  });

  const payload = serializeManagedNovelSource({
    format: 'epub',
    sourceFingerprint: 'fp-epub',
    chapters: [{ title: '第一章', content: '<p>你好</p>', contentKind: 'html', sourcePath: 'c1.xhtml' }]
  });
  const managedSource = { kind: 'managed', managedArchive: payload };

  await loadEpubDetailPreview('epub-a', managedSource);
  await loadEpubDetailPreview('epub-b', managedSource);
  assert.ok(getCachedEpubDetailPreview('epub-a'));
  assert.ok(getCachedEpubDetailPreview('epub-b'));

  await bookRepository.deleteBook('epub-a');
  assert.equal(getCachedEpubDetailPreview('epub-a'), null);
  assert.ok(getCachedEpubDetailPreview('epub-b'));

  await bookRepository.clearShelf();
  assert.equal(getCachedEpubDetailPreview('epub-b'), null);
});
