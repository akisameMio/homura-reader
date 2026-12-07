import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  loadNativeBookCovers,
  loadNativeMetadata,
  replaceNativeMetadata,
  upsertNativeBook,
  upsertNativeBooks
} from '../src/services/nativeMetadata.ts';
import {
  bytesToBase64,
  resetNativeRuntimeState
} from '../src/services/nativeRuntime.ts';

const originalWindow = globalThis.window;
const originalIndexedDB = globalThis.indexedDB;
const originalLocalStorage = globalThis.localStorage;

function installNative(invoke) {
  globalThis.window = {
    ...(globalThis.window || {}),
    __TAURI__: { core: { invoke } }
  };
}

function installIndexedDb(records, onTransactionComplete = () => {}, beforeTransaction = () => {}) {
  const data = {
    books: records.books || [],
    sources: records.sources || [],
    collections: records.collections || [],
    progress: records.progress || [],
    metadata: records.metadata || [{ id: 'mirrorRevision', value: 'initial' }]
  };
  const makeStore = (name, reads) => ({
    getAllKeys() {
      const request = { result: data[name].map(item => item.id) };
      reads.push(request);
      return request;
    },
    getAll() {
      const request = { result: data[name].slice() };
      reads.push(request);
      return request;
    },
    get(id) {
      const request = { result: data[name].find(item => item.id === id) };
      reads.push(request);
      return request;
    },
    delete(id) {
      data[name] = data[name].filter(item => item.id !== id);
    },
    clear() {
      data[name] = [];
    },
    put(record) {
      const existing = data[name].findIndex(item => item.id === record.id);
      if (existing < 0) data[name].push(record);
      else data[name][existing] = record;
    }
  });
  const database = {
    close() {},
    transaction(storeNames, mode) {
      beforeTransaction(storeNames, mode);
      const tx = {};
      const reads = [];
      tx.objectStore = name => makeStore(name, reads);
      queueMicrotask(() => {
        for (const request of reads) request.onsuccess?.();
        const delay = onTransactionComplete(storeNames, mode);
        if (delay) void delay.then(() => tx.oncomplete?.());
        else tx.oncomplete?.();
      });
      return tx;
    }
  };
  const indexedDB = {
    open() {
      const request = {};
      queueMicrotask(() => {
        request.result = database;
        request.onsuccess?.();
      });
      return request;
    }
  };
  globalThis.indexedDB = indexedDB;
  globalThis.window = {
    ...(globalThis.window || {}),
    indexedDB
  };
  return data;
}

afterEach(() => {
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (originalIndexedDB === undefined) delete globalThis.indexedDB;
  else globalThis.indexedDB = originalIndexedDB;
  if (originalLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = originalLocalStorage;
  resetNativeRuntimeState();
});

test('SQLite 启动快照只返回封面存在标记', async () => {
  installNative(async command => {
    assert.equal(command, 'metadata_load');
    return {
      initialized: true,
      books: [{
        id: 'book-1',
        type: 'novel',
        format: 'txt',
        title: '测试书',
        author: '',
        favorite: true,
        pageCount: 3,
        addedAt: 10,
        hasCover: true,
        hasCustomCover: false
      }],
      collections: [{
        id: 'collection-1',
        title: '书库',
        createdAt: 20,
        bookIds: ['book-1']
      }],
      progress: [{ id: 'book-1', ratio: 0.5 }]
    };
  });

  const snapshot = await loadNativeMetadata();
  assert.equal(snapshot.initialized, true);
  assert.equal(snapshot.books[0].hasCover, true);
  assert.equal(snapshot.books[0].hasCustomCover, false);
  assert.equal(snapshot.books[0].author, '');
  assert.equal('coverBlob' in snapshot.books[0], false);
  assert.equal('customCoverBlob' in snapshot.books[0], false);
  assert.deepEqual(snapshot.collections[0].bookIds, ['book-1']);
  assert.equal(snapshot.progress[0].ratio, 0.5);
});

test('SQLite 单本封面命令解码两种封面并保留未找到状态', async () => {
  installNative(async (command, { bookId }) => {
    assert.equal(command, 'metadata_load_book_covers');
    if (bookId === 'missing') return null;
    assert.equal(bookId, 'book-1');
    return {
      coverBase64: 'AQID',
      coverMime: 'image/webp',
      customCoverBase64: 'BAU=',
      customCoverMime: 'image/png'
    };
  });

  const result = await loadNativeBookCovers('book-1');
  assert.equal(result.coverBlob.type, 'image/webp');
  assert.equal(result.customCoverBlob.type, 'image/png');
  assert.deepEqual([...new Uint8Array(await result.coverBlob.arrayBuffer())], [1, 2, 3]);
  assert.deepEqual([...new Uint8Array(await result.customCoverBlob.arrayBuffer())], [4, 5]);
  assert.equal(await loadNativeBookCovers('missing'), null);
});

test('完整迁移会把 Blob 封面序列化进 SQLite 快照', async () => {
  const calls = [];
  installNative(async (command, args) => {
    calls.push({ command, args });
    return null;
  });
  const cover = new Uint8Array([5, 6, 7]);

  await replaceNativeMetadata({
    books: [{
      id: 'book-1',
      type: 'manga',
      format: 'pdf',
      title: '漫画',
      favorite: false,
      pageCount: 10,
      addedAt: 30,
      coverBlob: new Blob([cover], { type: 'image/webp' }),
      customCoverBlob: null
    }],
    collections: [],
    progress: [{ id: 'book-1', index: 2, updatedAt: 40 }]
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'metadata_replace_all');
  assert.equal(calls[0].args.snapshot.books[0].coverBase64, bytesToBase64(cover));
  assert.equal(calls[0].args.snapshot.books[0].coverMime, 'image/webp');
  assert.equal(calls[0].args.snapshot.progress[0].index, 2);
});

test('重建 SQLite 镜像时限制并行读取封面，保留书目顺序', async () => {
  let reading = 0;
  let peak = 0;
  const books = Array.from({ length: 40 }, (_, index) => {
    const coverBlob = new Blob([String(index)], { type: 'image/webp' });
    const read = coverBlob.arrayBuffer.bind(coverBlob);
    coverBlob.arrayBuffer = async () => {
      peak = Math.max(peak, ++reading);
      try {
        await new Promise(setImmediate);
        return await read();
      } finally {
        reading--;
      }
    };
    return { id: String(index), coverBlob };
  });
  installNative(async (command, { snapshot }) => {
    assert.equal(command, 'metadata_replace_all');
    assert.deepEqual(snapshot.books.map(book => book.id), books.map(book => book.id));
    assert.ok(snapshot.books.every(book => book.coverBase64));
  });

  await replaceNativeMetadata({ books });
  assert.equal(peak, 16);
});

test('批量书目只调用一次原生命令并保留封面数据', async () => {
  const calls = [];
  installNative(async (command, args) => {
    calls.push({ command, args });
    return null;
  });
  const cover = new Uint8Array([9, 8, 7]);

  await upsertNativeBooks([
    {
      id: 'book-1',
      type: 'novel',
      format: 'epub',
      title: '第一本',
      favorite: false,
      pageCount: 12,
      addedAt: 10,
      coverBlob: new Blob([cover], { type: 'image/webp' })
    },
    {
      id: 'book-2',
      type: 'manga',
      format: 'pdf',
      title: '第二本',
      favorite: true,
      pageCount: 34,
      addedAt: 20,
      coverBlob: null
    }
  ]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'metadata_upsert_books');
  assert.deepEqual(calls[0].args.books.map(book => book.id), ['book-1', 'book-2']);
  assert.equal(calls[0].args.books[0].coverBase64, bytesToBase64(cover));
  assert.equal(calls[0].args.books[0].coverMime, 'image/webp');
  assert.equal(calls[0].args.books[1].coverBase64, null);
});

test('空书目不会触发原生命令', async () => {
  let calls = 0;
  installNative(async () => {
    calls++;
    return null;
  });

  await upsertNativeBooks([]);
  await upsertNativeBooks(null);
  assert.equal(calls, 0);
});

test('单本书目继续使用原有的单本命令', async () => {
  const calls = [];
  installNative(async (command, args) => {
    calls.push({ command, args });
    return null;
  });

  await upsertNativeBook({
    id: 'book-1',
    type: 'novel',
    format: 'txt',
    title: '单本',
    author: '',
    pageCount: 1,
    addedAt: 1
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'metadata_upsert_book');
  assert.equal(calls[0].args.book.id, 'book-1');
  assert.equal(calls[0].args.book.author, '');
});

test('原生初始化读取不会触发 IndexedDB 全量扫描', async () => {
  const transactions = [];
  installIndexedDb({
    books: [{ id: 'idb-book', title: '不该读取' }],
    collections: [],
    progress: []
  }, stores => { transactions.push(stores); });
  let calls = 0;
  installNative(async command => {
    calls++;
    assert.equal(command, 'metadata_load');
    return {
      initialized: true,
      revision: 'initial',
      books: [{
        id: 'native-book',
        type: 'novel',
        format: 'txt',
        title: '原生书',
        favorite: false,
        pageCount: 1,
        addedAt: 1,
        hasCover: true,
        hasCustomCover: true
      }],
      collections: [],
      progress: []
    };
  });

  const { HomuraStore } = await import('../src/services/storage.ts?native-first');
  assert.deepEqual((await HomuraStore.listBooks()).map(book => book.id), ['native-book']);
  assert.deepEqual(await HomuraStore.listCollections(), []);
  assert.deepEqual(await HomuraStore.listProgress(), []);
  assert.equal(calls, 1);
  assert.deepEqual(transactions, ['metadata', 'metadata', 'metadata']);
});

test('点查优先使用 IndexedDB，成功查空不会读 SQLite', async () => {
  const original = new Blob(['original'], { type: 'image/webp' });
  const custom = new Blob(['custom'], { type: 'image/png' });
  installIndexedDb({ books: [
    { id: 'covered', coverBlob: original, customCoverBlob: custom },
    { id: 'uncovered' }
  ] });
  let nativeCalls = 0;
  installNative(async () => { nativeCalls++; });
  const { HomuraStore } = await import('../src/services/storage.ts?cover-idb');

  assert.deepEqual(await HomuraStore.readBookCovers('covered'), { coverBlob: original, customCoverBlob: custom });
  assert.deepEqual(await HomuraStore.readBookCovers('uncovered'), { coverBlob: null, customCoverBlob: null });
  assert.equal(await HomuraStore.readBookCovers('missing'), null);
  assert.equal(nativeCalls, 0);
});

test('移除自定义封面前复制原封面，避免覆写后读取失效的 Blob', async () => {
  const original = new Blob(['original'], { type: 'image/webp' });
  const read = original.arrayBuffer.bind(original);
  let replaced = false;
  original.arrayBuffer = async () => {
    if (replaced) throw new Error('原封面的底层文件已释放');
    return read();
  };
  const books = [{ id: 'covered', coverBlob: original, customCoverBlob: new Blob(['custom']) }];
  installIndexedDb({ books }, (store, mode) => {
    if (store === 'books' && mode === 'readwrite') {
      replaced = true;
      assert.equal(books[0].customCoverBlob, null);
    }
  });
  const writes = [];
  installNative(async (command, { book }) => {
    assert.equal(command, 'metadata_upsert_book');
    writes.push(book);
  });

  const { HomuraStore } = await import('../src/services/storage.ts?cover-committed');
  const covers = await HomuraStore.updateBookCover('covered', null);
  assert.equal(covers.customCoverBlob, null);
  assert.notEqual(covers.coverBlob, original);
  assert.equal(covers.coverBlob, books[0].coverBlob);
  assert.equal(await covers.coverBlob.text(), 'original');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].coverBase64, 'b3JpZ2luYWw=');
  assert.equal(writes[0].customCoverBase64, null);
});

test('点查失败时只采用期间未发生写入的干净 SQLite 镜像', async () => {
  const marker = new Map();
  globalThis.localStorage = {
    getItem: key => marker.get(key) ?? null,
    setItem: (key, value) => marker.set(key, value),
    removeItem: key => marker.delete(key)
  };
  const failure = new Error('点查失败');
  installIndexedDb({}, undefined, (stores, mode) => {
    if (stores === 'books' && mode === 'readonly') throw failure;
  });
  const { promise: pending, resolve } = Promise.withResolvers();
  const commands = [];
  const nativeCover = { coverBase64: 'AQID', coverMime: 'image/webp' };
  installNative(async (command, { bookId, book }) => {
    commands.push(command);
    if (command === 'metadata_load_book_covers') {
      return bookId === 'stale' ? pending : nativeCover;
    }
    assert.equal(command, 'metadata_upsert_book');
    assert.equal(book.id, 'new-book');
    return null;
  });
  const { HomuraStore } = await import('../src/services/storage.ts?cover-fallback');
  assert.equal((await HomuraStore.readBookCovers('existing')).coverBlob.size, 3);

  marker.set('homura-native-metadata-dirty', '1');
  await assert.rejects(HomuraStore.readBookCovers('dirty'), failure);
  assert.deepEqual(commands, ['metadata_load_book_covers']);
  marker.clear();

  const stale = HomuraStore.readBookCovers('stale');
  await new Promise(setImmediate);
  await HomuraStore.saveBook({ id: 'new-book' }, { id: 'new-book', kind: 'file' });
  assert.equal(marker.size, 0);
  resolve(nativeCover);
  await assert.rejects(stale, failure);
  assert.deepEqual(commands, [
    'metadata_load_book_covers', 'metadata_load_book_covers', 'metadata_upsert_book'
  ]);
});

test('首次启用 SQLite 时从 IndexedDB 原子迁移书目与进度', async () => {
  installIndexedDb({
    books: [{
      id: 'book-1',
      type: 'novel',
      format: 'txt',
      title: '旧书',
      favorite: true,
      pageCount: 2,
      addedAt: 5
    }],
    collections: [{
      id: 'collection-1',
      title: '旧书库',
      createdAt: 6,
      bookIds: ['book-1']
    }],
    progress: [{ id: 'book-1', ratio: 0.4, updatedAt: 7 }]
  });
  let replacePayload = null;
  installNative(async (command, args) => {
    if (command === 'metadata_load') {
      return { initialized: false, books: [], collections: [], progress: [] };
    }
    if (command === 'metadata_replace_all') {
      replacePayload = args.snapshot;
      return null;
    }
    throw new Error(`未模拟命令：${command}`);
  });

  const { HomuraStore } = await import('../src/services/storage.ts?native-migration');
  const books = await HomuraStore.listBooks();
  assert.deepEqual(books.map(book => book.id), ['book-1']);
  assert.equal(replacePayload.books[0].title, '旧书');
  assert.equal(replacePayload.collections[0].bookIds[0], 'book-1');
  assert.equal(replacePayload.progress[0].ratio, 0.4);
  assert.deepEqual(await HomuraStore.listCollections(), [{
    id: 'collection-1',
    title: '旧书库',
    createdAt: 6,
    bookIds: ['book-1']
  }]);
});

test('dirty 标记会跳过原生读取并从 IndexedDB 重建镜像', async () => {
  installIndexedDb({
    books: [{
      id: 'recovered-book',
      type: 'novel',
      format: 'txt',
      title: '恢复书',
      favorite: false,
      pageCount: 1,
      addedAt: 1,
      coverBlob: new Blob(['a'], { type: 'image/webp' }),
      customCoverBlob: new Blob(['b'], { type: 'image/png' })
    }],
    collections: [],
    progress: [{ id: 'recovered-book', ratio: 0.1 }]
  });
  const markerValues = new Map([['homura-native-metadata-dirty', '1']]);
  globalThis.localStorage = {
    getItem(key) {
      return markerValues.get(key) ?? null;
    },
    setItem(key, value) {
      markerValues.set(key, String(value));
    },
    removeItem(key) {
      markerValues.delete(key);
    }
  };
  const commands = [];
  installNative(async (command, args) => {
    commands.push(command);
    if (command === 'metadata_replace_all') {
      assert.equal(args.snapshot.books[0].id, 'recovered-book');
      assert.equal(args.snapshot.books[0].coverBase64, 'YQ==');
      assert.equal(args.snapshot.books[0].customCoverBase64, 'Yg==');
      return null;
    }
    throw new Error(`dirty 恢复不应调用：${command}`);
  });

  const { HomuraStore } = await import('../src/services/storage.ts?native-dirty');
  const books = await HomuraStore.listBooks();
  assert.deepEqual(books.map(book => book.id), ['recovered-book']);
  assert.equal(books[0].hasCover, true);
  assert.equal(books[0].hasCustomCover, true);
  assert.equal('coverBlob' in books[0], false);
  assert.deepEqual(commands, ['metadata_replace_all']);
  assert.equal(globalThis.localStorage.getItem('homura-native-metadata-dirty'), null);
});

test('删除先提交 IndexedDB 事务，再删 SQLite 镜像', async () => {
  let metadataVersion = 0;
  let nativeDeleteVersion = -1;
  const collection = { id: 'series', title: '系列', bookIds: ['book-1', 'book-2'] };
  const data = installIndexedDb({
    books: [{ id: 'book-1', title: '书' }],
    sources: [{ id: 'book-1' }],
    collections: [collection],
    progress: [{ id: 'book-1', ratio: 0.2 }]
  }, (storeNames, mode) => {
    if (mode === 'readwrite') {
      assert.deepEqual(storeNames, ['books', 'sources', 'progress', 'collections', 'metadata']);
      metadataVersion++;
    }
  });
  installNative(async (command, args) => {
    if (command === 'metadata_delete_book') {
      nativeDeleteVersion = metadataVersion;
      assert.equal(args.bookId, 'book-1');
      assert.deepEqual(args.collections[0].bookIds, ['book-2']);
      assert.deepEqual(args.revision, { previous: 'initial', next: data.metadata[0].value });
      return null;
    }
    if (command === 'clearBook') return null;
    throw new Error(`未模拟命令：${command}`);
  });

  const { HomuraStore } = await import('../src/services/storage.ts?native-delete');
  await HomuraStore.deleteBook('book-1');
  assert.equal(metadataVersion, 1);
  assert.equal(nativeDeleteVersion, 1);
  assert.deepEqual(data.books, []);
  assert.deepEqual(data.sources, []);
  assert.deepEqual(data.progress, []);
  assert.deepEqual(data.collections[0].bookIds, ['book-2']);
});

test('并发写入完成顺序交错时保留 dirty，重启凭版本差异恢复已提交书目', { timeout: 5000 }, async () => {
  const markers = new Map();
  globalThis.localStorage = {
    getItem: key => markers.get(key) ?? null,
    setItem: (key, value) => markers.set(key, value),
    removeItem: key => markers.delete(key)
  };
  const firstMirrorStarted = Promise.withResolvers();
  const finishFirstMirror = Promise.withResolvers();
  const secondCommitted = Promise.withResolvers();
  const finishSecondCallback = Promise.withResolvers();
  let writes = 0;
  const data = installIndexedDb({}, (_stores, mode) => {
    if (mode === 'readwrite' && ++writes === 2) {
      secondCommitted.resolve();
      return finishSecondCallback.promise;
    }
  });
  let native = { initialized: true, revision: 'initial', books: [], collections: [], progress: [] };
  const changes = [];
  installNative(async (command, args) => {
    if (command === 'metadata_load') return native;
    if (command === 'metadata_replace_all') {
      native = { initialized: true, revision: args.revision, ...args.snapshot };
      return null;
    }
    assert.equal(command, 'metadata_upsert_book');
    changes.push(args.revision);
    if (args.book.id === 'first') {
      firstMirrorStarted.resolve();
      await finishFirstMirror.promise;
    }
    if (args.revision.previous !== native.revision) return false;
    native = { ...native, revision: args.revision.next, books: [...native.books, args.book] };
    return true;
  });
  const { HomuraStore } = await import('../src/services/storage.ts?concurrent-mirror');
  const first = HomuraStore.saveBook({ id: 'first' }, { id: 'first' });
  await firstMirrorStarted.promise;
  const second = HomuraStore.saveBook({ id: 'second' }, { id: 'second' });
  await secondCommitted.promise;
  try {
    finishFirstMirror.resolve();
    await first;
    assert.deepEqual(native.books.map(book => book.id), ['first']);
    assert.notEqual(native.revision, data.metadata[0].value);
    assert.equal(markers.get('homura-native-metadata-dirty'), '1');

    markers.clear();
    const { HomuraStore: restarted } = await import('../src/services/storage.ts?reopened-after-commit');
    assert.deepEqual((await restarted.listBooks()).map(book => book.id), ['first', 'second']);
    assert.equal(native.revision, data.metadata[0].value);
  } finally {
    finishSecondCallback.resolve();
    await second;
  }
  assert.equal(changes[1].previous, changes[0].next);
  assert.deepEqual(native.books.map(book => book.id), ['first', 'second']);
});
