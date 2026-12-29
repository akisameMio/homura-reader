import test, { afterEach } from 'node:test';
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

const {
  gdriveBookId,
  hasOfflineRemoteCopy,
  makeGDriveBookSource,
  makeOneDriveBookSource,
  makeRemoteBookSource,
  normalizeGDriveBookSource,
  normalizeOneDriveBookSource,
  normalizeRemoteBookSource,
  onedriveBookId,
  remoteBookId,
  setGDriveAccountProvider,
  setOneDriveAccountProvider,
  setRemoteBookCredentialsProvider
} = await import('../src/services/remoteBookSource.ts');
const {
  canReadRemote,
  makeGDriveShelfPlaceholder,
  makeOneDriveShelfPlaceholder,
  makeRemoteShelfPlaceholder,
  openGDriveBook,
  openOneDriveBook,
  openRemoteBook
} = await import('../src/services/remoteBooks.ts');
const { NATIVE_MOBI_MAX_BYTES } = await import('../src/services/mobi.ts');
const { createBookRepository, restoreLibrary } = await import('../src/services/bookRepository.ts');
const { readStoredBook } = await import('../src/services/bookSourceOpen.ts');
const { releaseReadingResources } = await import('../src/services/readingSession.ts');
const { HomuraStore } = await import('../src/services/storage.ts');
const { remoteRangeCache } = await import('../src/services/remoteRangeCache.ts');
const { WebDavBooksClient } = await import('../src/services/webdavBooks.ts');
const { GDriveBooksClient } = await import('../src/services/gdriveBooks.ts');
const { OneDriveBooksClient } = await import('../src/services/onedriveBooks.ts');
const { resetNativeRuntimeState } = await import('../src/services/nativeRuntime.ts');
const {
  REMOTE_OFFLINE_MAX_BYTES_DESKTOP,
  downloadRemoteBookOffline
} = await import('../src/services/remoteOffline.ts');
const { createPinia, setActivePinia } = await import('pinia');
const { useShelfStore } = await import('../src/stores/shelf.ts');

const originalFetch = globalThis.fetch;
const originalWindow = globalThis.window;
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

afterEach(async () => {
  globalThis.fetch = originalFetch;
  if (originalWindow === undefined) delete globalThis.window;
  else globalThis.window = originalWindow;
  if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  else delete globalThis.navigator;
  resetNativeRuntimeState();
  await remoteRangeCache.clear();
});

const davConfig = { url: 'https://example.com/books/', username: 'reader', password: 'secret' };

function stubStore(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const original = HomuraStore[key];
    HomuraStore[key] = value;
    t.after(() => { HomuraStore[key] = original; });
  }
}

function installOpfsMock(filesByPath) {
  const deleted = [];
  function ensurePrefix(prefix) {
    return prefix ? `${prefix}/` : '';
  }
  function makeDir(prefix = '') {
    return {
      async getDirectoryHandle(name, options) {
        const next = `${ensurePrefix(prefix)}${name}`;
        if (!options?.create) {
          const hasAny = Object.keys(filesByPath).some(key => key === next || key.startsWith(`${next}/`));
          if (!hasAny) throw new Error(`OPFS 目录不存在：${next}`);
        }
        return makeDir(next);
      },
      async getFileHandle(name, options) {
        const key = `${ensurePrefix(prefix)}${name}`;
        if (!(key in filesByPath)) {
          if (!options?.create) throw new Error(`OPFS 文件不存在：${key}`);
          filesByPath[key] = new File([], name);
        }
        return {
          async getFile() {
            return filesByPath[key];
          },
          async createWritable() {
            const parts = [];
            return {
              async write(chunk) {
                if (chunk instanceof Blob) parts.push(new Uint8Array(await chunk.arrayBuffer()));
                else if (chunk instanceof Uint8Array) parts.push(chunk.slice());
                else if (chunk instanceof ArrayBuffer) parts.push(new Uint8Array(chunk.slice(0)));
                else parts.push(new TextEncoder().encode(String(chunk)));
              },
              async close() {
                filesByPath[key] = new File(parts, name);
              },
              async abort() {}
            };
          }
        };
      },
      async removeEntry(name, options) {
        const target = `${ensurePrefix(prefix)}${name}`;
        deleted.push(target);
        if (options?.recursive) {
          for (const key of Object.keys(filesByPath)) {
            if (key === target || key.startsWith(`${target}/`)) delete filesByPath[key];
          }
        } else {
          delete filesByPath[target];
        }
      }
    };
  }
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      userAgent: 'Mozilla/5.0 (Macintosh)',
      storage: {
        async getDirectory() {
          return makeDir('');
        }
      }
    }
  });
  return { deleted };
}

test('MOBI / AZW3 / AZW / PRC / KF8 支持远程识别与占位元数据构造', async () => {
  const cases = [
    ['book.mobi', 'mobi'],
    ['book.prc', 'mobi'],
    ['book.azw', 'mobi'],
    ['book.azw3', 'azw3'],
    ['book.kf8', 'azw3']
  ];
  for (const [name, expectedFormat] of cases) {
    assert.equal(canReadRemote({ directory: false, name }), true, `${name} should be readable`);
    assert.equal(canReadRemote({ directory: true, name }), false);

    const davSource = makeRemoteBookSource(davConfig, { href: davConfig.url + name, name, directory: false, size: 1024, etag: null });
    assert.equal(davSource.name, name);
    const davPlaceholder = await makeRemoteShelfPlaceholder(davConfig, { href: davConfig.url + name, name, directory: false, size: 1024, etag: null });
    assert.equal(davPlaceholder.book.type, 'novel');
    assert.equal(davPlaceholder.book.format, expectedFormat);
    assert.equal(davPlaceholder.book.title, 'book');

    const gdSource = makeGDriveBookSource('sub-1', { id: 'file_12345', name, directory: false, size: 2048 });
    assert.equal(gdSource.name, name);
    const gdPlaceholder = await makeGDriveShelfPlaceholder('sub-1', { id: 'file_12345', name, directory: false, size: 2048 });
    assert.equal(gdPlaceholder.book.type, 'novel');
    assert.equal(gdPlaceholder.book.format, expectedFormat);
    assert.equal(gdPlaceholder.book.title, 'book');
  }
});

test('normalize 保留合法离线字段并拒绝路径穿越与控制字符', () => {
  const davBase = makeRemoteBookSource(davConfig, { href: davConfig.url + 'novel.epub', name: 'novel.epub', directory: false, size: 100, etag: null });
  const davValid = normalizeRemoteBookSource({
    ...davBase,
    password: 'strip-me',
    blob: new Blob(['strip']),
    offlineNativePath: 'homura-native-sources/webdav_1/offline/novel.epub',
    offlineOpfsPath: 'webdav_1/offline/novel.epub',
    offlineSize: 100,
    offlineSavedAt: 1700000000000
  });
  assert.equal(davValid.offlineNativePath, 'homura-native-sources/webdav_1/offline/novel.epub');
  assert.equal(davValid.offlineOpfsPath, 'webdav_1/offline/novel.epub');
  assert.equal(davValid.offlineSize, 100);
  assert.equal(davValid.offlineSavedAt, 1700000000000);
  assert.equal('password' in davValid, false);
  assert.equal('blob' in davValid, false);
  assert.equal(hasOfflineRemoteCopy(davValid), true);

  const davTraversal = normalizeRemoteBookSource({
    ...davBase,
    offlineNativePath: '../escape/evil.epub',
    offlineOpfsPath: 'book/\u0000evil.epub'
  });
  assert.equal(davTraversal.offlineNativePath, undefined);
  assert.equal(davTraversal.offlineOpfsPath, undefined);
  assert.equal(hasOfflineRemoteCopy(davTraversal), false);

  const gdBase = makeGDriveBookSource('sub-1', { id: 'drive_abc', name: 'book.azw3', directory: false, size: 256 });
  const gdValid = normalizeGDriveBookSource({
    ...gdBase,
    offlineOpfsPath: 'gdrive_1/offline/book.azw3',
    offlineSize: 256
  });
  assert.equal(gdValid.offlineOpfsPath, 'gdrive_1/offline/book.azw3');
  assert.equal(hasOfflineRemoteCopy(gdValid), true);
  assert.equal(hasOfflineRemoteCopy({ kind: 'file', nativePath: 'homura-native-sources/a/b' }), false);
});

test('openRemoteBook 与 openGDriveBook 拒绝超过 NATIVE_MOBI_MAX_BYTES 的远程 MOBI/AZW3', async () => {
  const tooLarge = NATIVE_MOBI_MAX_BYTES + 1;
  const davClient = new WebDavBooksClient(davConfig);
  let openedDav = false;
  davClient.open = async () => {
    openedDav = true;
    return { size: tooLarge, closed: false, read: async () => new Uint8Array(0) };
  };
  await assert.rejects(
    openRemoteBook(davClient, { href: davConfig.url + 'big.mobi', name: 'big.mobi', directory: false, size: tooLarge, etag: null }, davConfig.username),
    /远程 MOBI\/AZW3 文件过大，请先离线下载到本地后再阅读/
  );
  assert.equal(openedDav, false);

  const gdClient = new GDriveBooksClient();
  let openedGd = false;
  gdClient.open = async () => {
    openedGd = true;
    return { size: tooLarge, closed: false, read: async () => new Uint8Array(0) };
  };
  await assert.rejects(
    openGDriveBook(gdClient, { id: 'big_azw3_id', name: 'big.azw3', directory: false, size: tooLarge }, 'sub-1'),
    /远程 MOBI\/AZW3 文件过大，请先离线下载到本地后再阅读/
  );
  assert.equal(openedGd, false);
});

test('WebDAV 离线下载写入 OPFS 并上报进度，随后断网也能严格本地打开', async t => {
  const content = new TextEncoder().encode('第一章\n离线阅读正文内容，无需网络连接。');
  const source = makeRemoteBookSource(davConfig, {
    href: davConfig.url + 'offline.txt',
    name: 'offline.txt',
    directory: false,
    size: content.byteLength,
    etag: null
  });
  const id = await remoteBookId(source);
  const opfsFiles = {};
  installOpfsMock(opfsFiles);
  setRemoteBookCredentialsProvider(() => davConfig);

  let storedSource = source;
  stubStore(t, { getSource: async key => key === id ? storedSource : null });

  globalThis.fetch = async (_url, init) => {
    const match = init.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]);
    const end = Number(match[2]);
    return new Response(content.slice(start, end + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${content.byteLength}`, ETag: '"v1"' }
    });
  };

  const progressEvents = [];
  const result = await downloadRemoteBookOffline(id, {
    onProgress: p => progressEvents.push({ ...p })
  });
  assert.equal(result.size, content.byteLength);
  assert.equal(result.source.offlineSize, content.byteLength);
  assert.ok(result.source.offlineOpfsPath?.endsWith('/offline/offline.txt'));
  assert.equal(progressEvents.at(-1).loaded, content.byteLength);
  assert.equal(progressEvents.at(-1).total, content.byteLength);

  // 断网 + 凭据失效后仍能严格本地打开，零网络请求。
  storedSource = result.source;
  setRemoteBookCredentialsProvider(() => { throw new Error('不应请求 WebDAV 凭据'); });
  globalThis.fetch = async () => { throw new Error('不应发起网络请求'); };

  const book = await readStoredBook({ id, title: '离线书', remote: true, remoteShelf: true, restored: true });
  assert.equal(book.id, id);
  assert.equal(book.remote, true);
  assert.equal(book.remoteShelf, true);
  assert.equal(book.offlineCached, true);
  assert.equal(book.offlineSize, content.byteLength);
  assert.ok(book.chapters.length > 0);
  await releaseReadingResources(book);
});

test('Google Drive 离线副本断网/授权失效可本地打开，文件丢失时报错而不回退网络', async t => {
  const content = new TextEncoder().encode('第一章\nGoogle Drive 离线副本正文。');
  const source = makeGDriveBookSource('sub-gd', { id: 'gd_file_offline', name: 'gd.txt', directory: false, size: content.byteLength });
  const id = await gdriveBookId(source);
  const opfsPath = `${id}/offline/gd.txt`;
  const opfsFiles = {
    [`homura-sources/${opfsPath}`]: new File([content], 'gd.txt')
  };
  installOpfsMock(opfsFiles);

  const cachedSource = normalizeGDriveBookSource({
    ...source,
    offlineOpfsPath: opfsPath,
    offlineSize: content.byteLength,
    offlineSavedAt: Date.now()
  });
  stubStore(t, { getSource: async key => key === id ? cachedSource : null });
  setGDriveAccountProvider(() => ({ accountSub: 'sub-gd', authorized: false, tokenInvalid: true }));
  globalThis.fetch = async () => { throw new Error('不应发起网络请求'); };

  const opened = await readStoredBook({ id, title: 'GD 离线书', remote: true, remoteShelf: true, restored: true });
  assert.equal(opened.id, id);
  assert.equal(opened.offlineCached, true);
  assert.equal(opened.offlineSize, content.byteLength);
  assert.ok(opened.chapters.length > 0);
  await releaseReadingResources(opened);

  // 删除本地 OPFS 副本后应明确报错，不得静默请求网络。
  delete opfsFiles[`homura-sources/${opfsPath}`];
  await assert.rejects(
    readStoredBook({ id, title: 'GD 离线书', remote: true, remoteShelf: true, restored: true }),
    /离线副本文件已丢失或损坏，请移除本地副本后重新下载/
  );
});

test('离线下载取消或超出大小上限时不会残留半成品', async t => {
  const source = makeRemoteBookSource(davConfig, {
    href: davConfig.url + 'cancel.epub',
    name: 'cancel.epub',
    directory: false,
    size: 16,
    etag: null
  });
  const id = await remoteBookId(source);
  const opfsFiles = {};
  installOpfsMock(opfsFiles);
  setRemoteBookCredentialsProvider(() => davConfig);
  stubStore(t, { getSource: async () => source });

  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    downloadRemoteBookOffline(id, { signal: controller.signal }),
    err => err?.name === 'AbortError'
  );
  assert.equal(Object.keys(opfsFiles).length, 0);

  // 超出桌面端 2 GiB 上限直接拒绝。
  const hugeSource = makeRemoteBookSource(davConfig, {
    href: davConfig.url + 'huge.pdf',
    name: 'huge.pdf',
    directory: false,
    size: REMOTE_OFFLINE_MAX_BYTES_DESKTOP + 1,
    etag: null
  });
  stubStore(t, { getSource: async () => hugeSource });
  await assert.rejects(
    downloadRemoteBookOffline('webdav_huge'),
    /超过离线下载上限/
  );
});

test('restoreLibrary 恢复离线状态，deleteBook 回收离线本地目录且不碰远端', async t => {
  const source = makeRemoteBookSource(davConfig, {
    href: davConfig.url + 'book.epub',
    name: 'book.epub',
    directory: false,
    size: 512,
    etag: null
  });
  const id = await remoteBookId(source);
  const cachedSource = normalizeRemoteBookSource({
    ...source,
    offlineOpfsPath: `${id}/offline/book.epub`,
    offlineSize: 512,
    offlineSavedAt: 1700000000000
  });

  stubStore(t, {
    listBooks: async () => [{ id, title: '云端书' }],
    getSource: async key => key === id ? cachedSource : null
  });
  const restored = await restoreLibrary();
  assert.equal(restored[0].remote, true);
  assert.equal(restored[0].offlineCached, true);
  assert.equal(restored[0].offlineSize, 512);

  const removed = [];
  const repo = createBookRepository({
    store: {
      ...HomuraStore,
      getSource: async () => cachedSource,
      deleteBook: async () => {}
    },
    removeNativeBookDir: async bookId => { removed.push(['native', bookId]); },
    removeBookDir: async bookId => { removed.push(['opfs', bookId]); },
    forgetSmartReading: async () => {},
    releaseNativeReferences: async () => {},
    evictRemoteRange: async () => {}
  });
  await repo.deleteBook(id);
  assert.deepEqual(removed, [['native', id], ['opfs', id]]);
});

test('shelf store 支持离线下载与移除本地副本状态流转', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  const content = new TextEncoder().encode('第一章\nStore 离线流转测试。');
  const source = makeRemoteBookSource(davConfig, {
    href: davConfig.url + 'store.txt',
    name: 'store.txt',
    directory: false,
    size: content.byteLength,
    etag: null
  });
  const id = await remoteBookId(source);
  const opfsFiles = {};
  const { deleted } = installOpfsMock(opfsFiles);
  setRemoteBookCredentialsProvider(() => davConfig);

  let storedSource = source;
  let storedMeta = { id, title: 'Store 云端书', type: 'novel', format: 'txt', remote: true, remoteShelf: true, size: content.byteLength };
  stubStore(t, {
    getSource: async () => storedSource,
    replaceBookSource: async (_id, next) => { storedSource = next; },
    updateBookMeta: async (_id, patch) => { storedMeta = { ...storedMeta, ...patch }; }
  });
  globalThis.fetch = async (_url, init) => {
    const match = init.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(match[1]);
    const end = Number(match[2]);
    return new Response(content.slice(start, end + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${content.byteLength}`, ETag: '"v1"' }
    });
  };

  shelf.library = [{ ...storedMeta }];
  const ok = await shelf.downloadRemoteBookOffline(id);
  assert.equal(ok, true);
  assert.equal(shelf.library[0].offlineCached, true);
  assert.equal(shelf.library[0].offlineSize, content.byteLength);
  assert.equal(hasOfflineRemoteCopy(storedSource), true);
  assert.equal(id in shelf.offlineDownloadProgress, false);

  const removed = await shelf.removeRemoteBookOffline(id);
  assert.equal(removed, true);
  assert.equal(shelf.library[0].offlineCached, false);
  assert.equal(shelf.library[0].offlineSize, undefined);
  assert.equal(hasOfflineRemoteCopy(storedSource), false);
  assert.equal(storedMeta.offlineCached, false);
  assert.ok(deleted.length > 0);
});

test('OneDrive 离线副本支持占位构造、MOBI 上限拦截与断网严格本地打开', async t => {
  const placeholder = await makeOneDriveShelfPlaceholder('od-sub', {
    id: 'FILE!1',
    driveId: 'b!drive',
    name: 'novel.azw3',
    directory: false,
    size: 2048,
    lastModified: null,
    etag: null,
    ctag: null,
    hash: null,
    isRemoteItem: false
  });
  assert.equal(placeholder.book.format, 'azw3');
  assert.ok(placeholder.book.id.startsWith('onedrive_'));

  const tooLarge = NATIVE_MOBI_MAX_BYTES + 1;
  const odClient = new OneDriveBooksClient();
  let openedOd = false;
  odClient.open = async () => {
    openedOd = true;
    return { size: tooLarge, closed: false, read: async () => new Uint8Array(0) };
  };
  await assert.rejects(
    openOneDriveBook(odClient, {
      id: 'BIG!1', driveId: 'b!drive', name: 'big.mobi', directory: false, size: tooLarge,
      lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false
    }, 'od-sub'),
    /远程 MOBI\/AZW3 文件过大，请先离线下载到本地后再阅读/
  );
  assert.equal(openedOd, false);

  const content = new TextEncoder().encode('第一章\nOneDrive 离线副本正文。');
  const source = makeOneDriveBookSource('od-sub', { id: 'OD!OFFLINE', driveId: 'b!drive', name: 'od.txt', directory: false, size: content.byteLength });
  const id = await onedriveBookId(source);
  const opfsPath = `${id}/offline/od.txt`;
  const opfsFiles = {
    [`homura-sources/${opfsPath}`]: new File([content], 'od.txt')
  };
  installOpfsMock(opfsFiles);

  const cachedSource = normalizeOneDriveBookSource({
    ...source,
    offlineOpfsPath: opfsPath,
    offlineSize: content.byteLength,
    offlineSavedAt: Date.now()
  });
  stubStore(t, { getSource: async key => key === id ? cachedSource : null });
  setOneDriveAccountProvider(() => ({ accountId: 'od-sub', driveId: 'b!drive', authorized: false, tokenInvalid: true }));
  globalThis.fetch = async () => { throw new Error('不应发起网络请求'); };

  const opened = await readStoredBook({ id, title: 'OD 离线书', remote: true, remoteShelf: true, restored: true });
  assert.equal(opened.id, id);
  assert.equal(opened.offlineCached, true);
  assert.equal(opened.offlineSize, content.byteLength);
  assert.ok(opened.chapters.length > 0);
  await releaseReadingResources(opened);

  delete opfsFiles[`homura-sources/${opfsPath}`];
  await assert.rejects(
    readStoredBook({ id, title: 'OD 离线书', remote: true, remoteShelf: true, restored: true }),
    /离线副本文件已丢失或损坏，请移除本地副本后重新下载/
  );
});
