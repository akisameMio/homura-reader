import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "fake-worker.mjs"', shortCircuit: true };
  return nextResolve(specifier, context);
} });
const {
  gdriveBookId,
  makeGDriveBookSource,
  normalizeGDriveBookSource,
  remoteBookProviderFromId,
  isRemoteBookId
} = await import('../src/services/remoteBookSource.ts');
const {
  GDriveBooksClient,
  gdriveCacheVersion,
  gdriveErrorFromNative,
  startGDriveGuide,
  stopGDriveGuide
} = await import('../src/services/gdriveBooks.ts');
const { createRemoteRangeCache, remoteRangeCache } = await import('../src/services/remoteRangeCache.ts');
const {
  scanGDriveLibraryEntries,
  planGDriveFolderCollections,
  organizeRemoteBooksCollections
} = await import('../src/services/remoteBooks.ts');

test('gdriveBookId 仅依赖账号与文件 ID，重命名和移动目录保持身份稳定', async () => {
  const sourceA = makeGDriveBookSource('perm_user_1', {
    id: 'file_123',
    name: 'Vol1.epub',
    size: 2048
  }, { rootFolderId: 'root', folderPath: '/Manga/A' });
  const sourceB = makeGDriveBookSource('perm_user_1', {
    id: 'file_123',
    name: 'Volume 01 (Renamed).epub',
    size: 2048
  }, { rootFolderId: 'folder_root', folderPath: '/Library/B' });
  const sourceC = makeGDriveBookSource('perm_user_2', {
    id: 'file_123',
    name: 'Vol1.epub',
    size: 2048
  });

  const idA = await gdriveBookId(sourceA);
  const idB = await gdriveBookId(sourceB);
  const idC = await gdriveBookId(sourceC);

  assert.ok(idA.startsWith('gdrive_'));
  assert.equal(idA, idB);
  assert.notEqual(idA, idC);
  assert.equal(remoteBookProviderFromId(idA), 'gdrive');
  assert.equal(remoteBookProviderFromId('webdav_abc'), 'webdav');
  assert.equal(isRemoteBookId(idA), true);
  assert.equal(isRemoteBookId('local_1'), false);

  const normalized = normalizeGDriveBookSource({ ...sourceA, refreshToken: 'should-strip', extra: 123 });
  assert.equal('refreshToken' in normalized, false);
  assert.equal(normalized.fileId, 'file_123');
});

test('gdriveBookId 支持快捷方式并使用目标文件 ID', async () => {
  const direct = makeGDriveBookSource('acc_1', { id: 'real_file', name: 'A.cbz' });
  const viaShortcut = makeGDriveBookSource('acc_1', { id: 'shortcut_1', targetId: 'real_file', name: 'A.cbz' });
  assert.equal(await gdriveBookId(direct), await gdriveBookId(viaShortcut));
});

test('GDriveBooksClient 自动翻页、拒绝 200 整包、按 md5Checksum 缓存并在版本变化后失效', async () => {
  await remoteRangeCache.clear();
  const payloadV1 = new TextEncoder().encode('0123456789abcdef');
  const payloadV2 = new TextEncoder().encode('FEDCBA9876543210');
  let activePayload = payloadV1;
  let activeMd5 = '0123456789abcdef0123456789abcdef';
  let readCalls = 0;

  const client = new GDriveBooksClient({
    async listFolder(_folderId, pageToken) {
      if (!pageToken) {
        return {
          entries: [{ id: 'f1', name: 'Book1.epub', directory: false, size: 16 }],
          nextPageToken: 'p2'
        };
      }
      return {
        entries: [
          { id: 'f1', name: 'Book1.epub', directory: false, size: 16 },
          { id: 'd1', name: 'Series', directory: true, size: null }
        ],
        nextPageToken: null
      };
    },
    async getFileMeta(fileId) {
      return {
        id: fileId,
        name: 'Book1.epub',
        directory: false,
        size: activePayload.byteLength,
        md5Checksum: activeMd5,
        version: '1'
      };
    },
    async readRange(_fileId, range) {
      readCalls++;
      const match = /^bytes=(\d+)-(\d+)$/.exec(range);
      assert.ok(match);
      const start = Number(match[1]);
      const end = Number(match[2]);
      const slice = activePayload.subarray(start, end + 1);
      return {
        status: 206,
        body: Buffer.from(slice).toString('base64'),
        contentRange: `bytes ${start}-${end}/${activePayload.byteLength}`
      };
    }
  });

  const listed = await client.list('root');
  assert.equal(listed.length, 2);
  assert.equal(listed[0].directory, true);
  assert.equal(listed[1].name, 'Book1.epub');

  const source = await client.open({ id: 'f1', name: 'Book1.epub', directory: false, size: 16 }, { cacheBookId: 'gdrive_test_1' });
  const firstRead = await source.read(0, 8);
  assert.equal(new TextDecoder().decode(firstRead), '01234567');
  const afterFirst = readCalls;

  const secondRead = await source.read(0, 8);
  assert.equal(new TextDecoder().decode(secondRead), '01234567');
  assert.equal(readCalls, afterFirst, '命中 md5 缓存后不应重复发起网络请求');

  // 版本变化后应失效重新读取
  activePayload = payloadV2;
  activeMd5 = 'fedcba9876543210fedcba9876543210';
  const sourceV2 = await client.open({ id: 'f1', name: 'Book1.epub', directory: false, size: 16 }, { cacheBookId: 'gdrive_test_1' });
  const updatedRead = await sourceV2.read(0, 8);
  assert.equal(new TextDecoder().decode(updatedRead), 'FEDCBA98');

  // 拒绝服务器忽略 Range 返回 200
  const badClient = new GDriveBooksClient({
    listFolder: async () => ({ entries: [] }),
    getFileMeta: async id => ({ id, name: 'x.pdf', directory: false, size: 100 }),
    readRange: async () => ({ status: 200, body: '', contentRange: null })
  });
  await assert.rejects(
    () => badClient.open({ id: 'x', name: 'x.pdf', directory: false, size: 100 }),
    /Range/
  );

  assert.equal(gdriveCacheVersion({ md5Checksum: 'AABBCCDD00112233', version: '2', size: 10 }), 'md5:aabbccdd00112233');
  assert.equal(gdriveCacheVersion({ md5Checksum: null, version: '42', size: 1024 }), 'v:42:1024');
  assert.equal(gdriveCacheVersion({ md5Checksum: null, version: null, size: 1024 }), null);
  await remoteRangeCache.clear();
});

test('remoteRangeCache.evictPrefix 按来源前缀精准清理，双源缓存互不误删', async () => {
  const cache = createRemoteRangeCache({ usePersistent: false });
  const bytes = new Uint8Array([1, 2, 3, 4]);
  await cache.put('webdav_1', 'v1', 0, 4, bytes);
  await cache.put('gdrive_1', 'v1', 0, 4, bytes);
  assert.deepEqual(await cache.get('webdav_1', 'v1', 0, 4), bytes);
  assert.deepEqual(await cache.get('gdrive_1', 'v1', 0, 4), bytes);

  await cache.evictPrefix('gdrive_');
  assert.equal(await cache.get('gdrive_1', 'v1', 0, 4), null);
  assert.deepEqual(await cache.get('webdav_1', 'v1', 0, 4), bytes);
});

test('scanGDriveLibraryEntries 防快捷方式成环，并按子目录生成稳定合集计划', async () => {
  const tree = {
    root: [
      { id: 'b0', name: 'RootBook.epub', directory: false, size: 10 },
      { id: 'sub', name: 'LightNovel', directory: true, size: null }
    ],
    sub: [
      { id: 'b1', name: 'Vol1.epub', directory: false, size: 10 },
      { id: 'loop', targetId: 'root', name: 'LoopShortcut', directory: true, size: null, shortcut: true }
    ]
  };
  const client = new GDriveBooksClient({
    async listFolder(folderId) {
      return { entries: tree[folderId] || [] };
    },
    getFileMeta: async id => ({ id, name: 'x', directory: false, size: 1 }),
    readRange: async () => ({ status: 206, body: 'AA==', contentRange: 'bytes 0-0/1' })
  });

  const scan = await scanGDriveLibraryEntries(client, 'root');
  assert.equal(scan.limited, false);
  assert.equal(scan.entries.length, 2);
  assert.equal(scan.entries[0].folderPath, '');
  assert.equal(scan.entries[1].folderPath, '/LightNovel');

  const plan = await planGDriveFolderCollections('acc_1', 'root', [
    { id: 'gdrive_root', folderPath: '' },
    { id: 'gdrive_sub', folderPath: '/LightNovel' }
  ]);
  const organized = organizeRemoteBooksCollections([], plan, 1000);
  assert.equal(organized.changed, true);
  assert.equal(organized.collections.length, 1);
  assert.equal(organized.collections[0].title, 'LightNovel');
  assert.deepEqual(organized.collections[0].bookIds, ['gdrive_sub']);
});

test('服务账号模式支持 shared 默认根目录、以 client_email 生成稳定身份并拒绝 fileId=shared', async () => {
  const email = 'homura-reader@demo.iam.gserviceaccount.com';
  const source = makeGDriveBookSource(email, { id: 'shared_book_1', name: 'Vol1.pdf', size: 100 }, {
    rootFolderId: 'shared',
    folderPath: '/SharedBooks'
  });
  assert.equal(source.rootFolderId, 'shared');
  const id = await gdriveBookId(source);
  assert.ok(id.startsWith('gdrive_'));
  assert.throws(() => makeGDriveBookSource(email, { id: 'shared', name: 'Vol1.pdf' }));

  const client = new GDriveBooksClient({
    async listFolder(folderId) {
      if (folderId === 'shared') {
        return { entries: [{ id: 'dir_shared', name: 'Books', directory: true, size: null }] };
      }
      if (folderId === 'dir_shared') {
        return { entries: [{ id: 'shared_book_1', name: 'Vol1.pdf', directory: false, size: 100 }] };
      }
      return { entries: [] };
    },
    getFileMeta: async id => ({ id, name: 'Vol1.pdf', directory: false, size: 100 }),
    readRange: async () => ({ status: 206, body: 'AA==', contentRange: 'bytes 0-0/1' })
  });

  const scan = await scanGDriveLibraryEntries(client, 'shared');
  assert.equal(scan.entries.length, 1);
  assert.equal(scan.entries[0].folderPath, '/Books');
});

test('startGDriveGuide / stopGDriveGuide 正确派发命令并映射绑定失败错误码', async () => {
  const prevTauri = globalThis.window?.__TAURI__;
  const calls = [];
  globalThis.window = {
    ...(globalThis.window || {}),
    __TAURI__: {
      core: {
        async invoke(cmd, args) {
          calls.push({ cmd, args });
          if (cmd === 'gdrive_start_guide') {
            return { guideUrl: 'http://127.0.0.1:43210/guide', sessionId: 7 };
          }
          return undefined;
        },
        convertFileSrc: p => p
      }
    }
  };
  try {
    const theme = { locale: 'zh-CN', mode: 'dark', primary: '#6C4AB2' };
    const started = await startGDriveGuide(theme);
    assert.deepEqual(started, { guideUrl: 'http://127.0.0.1:43210/guide', sessionId: 7 });
    await stopGDriveGuide();
    assert.deepEqual(calls, [
      { cmd: 'gdrive_start_guide', args: { theme } },
      { cmd: 'gdrive_stop_guide', args: {} }
    ]);
    const err = gdriveErrorFromNative(new Error('GDRIVE_GUIDE_BIND_FAILED: 无法启动本地向导服务'));
    assert.equal(err.code, 'NETWORK');
  } finally {
    if (globalThis.window) {
      if (prevTauri === undefined) delete globalThis.window.__TAURI__;
      else globalThis.window.__TAURI__ = prevTauri;
    }
  }
});
