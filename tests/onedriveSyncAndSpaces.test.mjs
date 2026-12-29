import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { createPinia, setActivePinia } from 'pinia';

const workerHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});

const { validateSyncDocument } = await import('../src/services/syncModel.ts');
const { createSyncEngine } = await import('../src/services/syncEngine.ts');
const { createOneDriveSyncTransport } = await import('../src/services/onedriveSync.ts');
const { OneDriveBooksClient, onedriveErrorFromNative } = await import('../src/services/onedriveBooks.ts');
const {
  createOneDriveBrowserAdapter,
  encodeOneDriveBrowserKey,
  parseOneDriveBrowserKey
} = await import('../src/services/remoteBrowserAdapter.ts');
const { localSnapshotSignature } = await import('../src/services/syncSnapshot.ts');
const { useShelfStore } = await import('../src/stores/shelf.ts');
const { useOneDriveStore } = await import('../src/stores/onedrive.ts');
const { useGDriveStore } = await import('../src/stores/gdrive.ts');
const { useSyncStore } = await import('../src/stores/sync.ts');
const { resetNativeRuntimeState } = await import('../src/services/nativeRuntime.ts');
workerHook.deregister();

const SHA_HEX = 'a'.repeat(64);
const GDRIVE_HEX = 'b'.repeat(64);
const ONEDRIVE_HEX = 'c'.repeat(64);
const WEBDAV_HEX = 'd'.repeat(64);
const clone = value => structuredClone(value);

const origWindow = globalThis.window;
const origDocument = globalThis.document;
const origLocalStorage = globalThis.localStorage;
const origSetInterval = globalThis.setInterval;
const origSetTimeout = globalThis.setTimeout;
const testTimers = [];

afterEach(() => {
  for (const id of testTimers.splice(0)) {
    clearInterval(id);
    clearTimeout(id);
  }
  globalThis.setInterval = origSetInterval;
  globalThis.setTimeout = origSetTimeout;
  if (origWindow === undefined) delete globalThis.window;
  else globalThis.window = origWindow;
  if (origDocument === undefined) delete globalThis.document;
  else globalThis.document = origDocument;
  if (origLocalStorage === undefined) delete globalThis.localStorage;
  else globalThis.localStorage = origLocalStorage;
  resetNativeRuntimeState();
});

test('validateSyncDocument 接受合法 onedrive:<64hex> 键并拒绝非法格式', () => {
  const valid = validateSyncDocument({
    schemaVersion: 1,
    records: [
      { kind: 'favorite', key: `onedrive:${ONEDRIVE_HEX}`, version: { counter: 1, deviceId: 'dev-1' }, value: true },
      { kind: 'progress', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 2, deviceId: 'dev-1' }, value: { index: 1, total: 10, ratio: 0.1 } },
      { kind: 'favorite', key: `sha256:${SHA_HEX}`, version: { counter: 3, deviceId: 'dev-1' }, value: false }
    ]
  });
  assert.equal(valid.records.length, 3);

  for (const key of [
    `onedrive:${'C'.repeat(64)}`,
    `onedrive:${'c'.repeat(63)}`,
    `onedrive:${'c'.repeat(65)}`,
    'onedrive:not-hex',
    'onedrive:'
  ]) {
    assert.throws(() => validateSyncDocument({
      schemaVersion: 1,
      records: [{ kind: 'favorite', key, version: { counter: 1, deviceId: 'dev-1' }, value: true }]
    }), /同步数据格式无效/);
  }
});

function makeSyncFixture(initial, options = {}) {
  let local = clone(initial);
  let stored = null;
  const fingerprinted = [];
  const fetchedSources = [];
  const engine = createSyncEngine({
    profileId: options.profileId || 'profile',
    deviceId: options.deviceId || 'dev-a',
    syncCloudProvider: options.syncCloudProvider,
    loadState: async () => clone(stored),
    saveState: async (state, revision) => {
      assert.equal(stored?.revision || 0, revision);
      stored = clone(state);
    },
    readSnapshot: async () => clone(local),
    getSource: async id => {
      fetchedSources.push(id);
      return { blob: new Blob(['local']) };
    },
    fingerprint: async () => {
      fingerprinted.push('local');
      return `sha256:${SHA_HEX}`;
    },
    applySnapshot: async (expected, next) => {
      if (localSnapshotSignature(expected) !== localSnapshotSignature(local)) throw new Error('SYNC_LOCAL_CHANGED');
      local = clone(next);
    },
    now: () => 54321
  });
  return { engine, fingerprinted, fetchedSources, get local() { return local; } };
}

test('同步键域向后兼容：WebDAV 仅 sha256；GDrive 仅 sha256+gdrive；OneDrive 同步 sha256+onedrive+gdrive', async () => {
  const gdriveBookId = `gdrive_${GDRIVE_HEX}`;
  const onedriveBookId = `onedrive_${ONEDRIVE_HEX}`;
  const webdavBookId = `webdav_${WEBDAV_HEX}`;
  const baseSnapshot = {
    books: [
      { id: 'local-1', favorite: true },
      { id: gdriveBookId, remote: true, favorite: true },
      { id: onedriveBookId, remote: true, favorite: true },
      { id: webdavBookId, remote: true, favorite: true }
    ],
    progress: [
      { id: gdriveBookId, index: 2, total: 10, ratio: 0.2 },
      { id: onedriveBookId, index: 5, total: 20, ratio: 0.25 }
    ],
    collections: [
      { id: 'col-1', title: 'Mixed', createdAt: 1, bookIds: ['local-1', gdriveBookId, onedriveBookId, webdavBookId] }
    ]
  };

  // 1) OneDrive 同步 local + onedrive_ + gdrive_，排除 webdav_
  let odDoc = null;
  const od = makeSyncFixture(baseSnapshot, { syncCloudProvider: 'onedrive' });
  const odStats = await od.engine.sync({
    async read() { return { document: null, etag: null }; },
    async write(next) { odDoc = clone(next); }
  });
  assert.equal(odStats.matchedCount, 3);
  assert.deepEqual(od.fetchedSources, ['local-1']);
  assert.ok(odDoc.records.some(r => r.key === `sha256:${SHA_HEX}`));
  assert.ok(odDoc.records.some(r => r.key === `onedrive:${ONEDRIVE_HEX}`));
  assert.ok(odDoc.records.some(r => r.key === `gdrive:${GDRIVE_HEX}`));
  assert.ok(!odDoc.records.some(r => r.key.startsWith('webdav')));

  // 2) Google Drive 同步仅 local + gdrive_，绝不写入 onedrive_（向后兼容旧客户端）
  let gdDoc = null;
  const gd = makeSyncFixture(baseSnapshot, { syncCloudProvider: 'gdrive' });
  const gdStats = await gd.engine.sync({
    async read() { return { document: null, etag: null }; },
    async write(next) { gdDoc = clone(next); }
  });
  assert.equal(gdStats.matchedCount, 2);
  assert.ok(gdDoc.records.some(r => r.key === `sha256:${SHA_HEX}`));
  assert.ok(gdDoc.records.some(r => r.key === `gdrive:${GDRIVE_HEX}`));
  assert.ok(!gdDoc.records.some(r => r.key.startsWith('onedrive:')));

  // 3) WebDAV 默认模式仅 local
  let wdDoc = null;
  const wd = makeSyncFixture(baseSnapshot);
  const wdStats = await wd.engine.sync({
    async read() { return { document: null, etag: null }; },
    async write(next) { wdDoc = clone(next); }
  });
  assert.equal(wdStats.matchedCount, 1);
  assert.ok(wdDoc.records.some(r => r.key === `sha256:${SHA_HEX}`));
  assert.ok(!wdDoc.records.some(r => r.key.startsWith('gdrive:') || r.key.startsWith('onedrive:')));
});

test('createSyncEngine 在 onedrive 模式下遇持续冲突不回退引号 ETag', async () => {
  const device = makeSyncFixture({
    books: [{ id: `onedrive_${ONEDRIVE_HEX}`, remote: true, favorite: true }],
    progress: [],
    collections: []
  }, { syncCloudProvider: 'onedrive' });
  const etags = [];
  await assert.rejects(device.engine.sync({
    async read() { return { document: { schemaVersion: 1, records: [] }, etag: 'etag-1' }; },
    async write(_doc, etag) {
      etags.push(etag);
      throw onedriveErrorFromNative(new Error('ONEDRIVE_SYNC_CONFLICT: changed'));
    }
  }), /远端同步文档已变化，请稍后重试/);
  assert.deepEqual(etags, ['etag-1']);
});

test('createOneDriveSyncTransport 支持空文档、ETag 透传与损坏 JSON 拒绝', async () => {
  let exists = false;
  let body = null;
  const writes = [];
  const transport = createOneDriveSyncTransport({
    read: async () => ({ exists, body, etag: exists ? 'etag-42' : null }),
    write: async args => {
      writes.push(args);
      return { etag: 'etag-43' };
    }
  });
  assert.deepEqual(await transport.read(), { document: null, etag: null });

  exists = true;
  body = JSON.stringify({ schemaVersion: 1, records: [] });
  const res = await transport.read();
  assert.equal(res.etag, 'etag-42');
  await transport.write(res.document, res.etag);
  assert.deepEqual(writes[0], { body, expectedEtag: 'etag-42' });

  body = '{corrupt';
  await assert.rejects(() => transport.read(), /同步数据格式无效/);
});

test('encodeOneDriveBrowserKey / parseOneDriveBrowserKey 与 createOneDriveBrowserAdapter 支持双空间与跨盘共享', async () => {
  assert.equal(encodeOneDriveBrowserKey('root', 'd1'), 'root');
  assert.equal(encodeOneDriveBrowserKey('shared', 'd1'), 'shared');
  const encoded = encodeOneDriveBrowserKey('ITEM!42:sub', 'b!drive:99');
  assert.deepEqual(parseOneDriveBrowserKey(encoded), { driveId: 'b!drive:99', itemId: 'ITEM!42:sub' });
  assert.deepEqual(parseOneDriveBrowserKey('root'), { driveId: null, itemId: 'root' });
  assert.deepEqual(parseOneDriveBrowserKey('shared'), { driveId: null, itemId: 'shared' });

  const listCalls = [];
  const searched = [];
  const adapter = createOneDriveBrowserAdapter({
    accountId: 'acc-1',
    driveId: 'd-home',
    rootFolderId: 'root',
    clientFactory: () => new OneDriveBooksClient({
      listFolder: async (folderId, driveId) => {
        listCalls.push({ folderId, driveId });
        if (folderId === 'shared') {
          return [{ id: 'sh-dir', driveId: 'd-friend', name: 'FriendBooks', directory: true, size: null, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: true }];
        }
        return [{ id: 'hit-1', driveId: driveId || 'd-home', name: 'Novel.epub', directory: false, size: 1024, lastModified: '2026-06-01T00:00:00Z', etag: null, ctag: null, hash: null, isRemoteItem: false }];
      },
      searchFiles: async query => {
        searched.push(query);
        return [{ id: 's1', driveId: 'd-home', name: 'Found.pdf', directory: false, size: 512, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false }];
      },
      getFileMeta: async (id, driveId) => ({ id, driveId: driveId || 'd-home', name: 'Novel.epub', size: 1024, lastModified: null, etag: null, ctag: null, hash: null }),
      readRange: async () => ({ bytesBase64: 'AA==', totalSize: 1, contentRange: 'bytes 0-0/1', versionKey: 'v1' })
    })
  });

  assert.deepEqual(adapter.spaces.map(s => ({ id: s.id, rootKey: s.rootKey })), [
    { id: 'my-files', rootKey: 'root' },
    { id: 'shared-with-me', rootKey: 'shared' }
  ]);

  const sharedEntries = await adapter.listSpaceRoot('shared-with-me');
  assert.equal(sharedEntries.length, 1);
  assert.equal(sharedEntries[0].shortcut, true);
  assert.deepEqual(parseOneDriveBrowserKey(sharedEntries[0].key), { driveId: 'd-friend', itemId: 'sh-dir' });

  const client = adapter.createClient();
  const inner = await client.list(sharedEntries[0].key);
  assert.deepEqual(listCalls.at(-1), { folderId: 'sh-dir', driveId: 'd-friend' });
  const id = await adapter.computeEntryId(inner[0]);
  assert.ok(id.startsWith('onedrive_'));
  const placeholder = await adapter.createPlaceholder(inner[0], '/FriendBooks');
  assert.equal(placeholder.book.id, id);
  assert.equal(placeholder.source.driveId, 'd-friend');
  client.close();

  assert.deepEqual(await adapter.searchRemote('   '), []);
  const results = await adapter.searchRemote('Found');
  assert.deepEqual(searched, ['Found']);
  assert.equal(results[0].name, 'Found.pdf');
});

test('useOneDriveStore 业务账号保护、needsAppFolderReauth、三方互斥与 hiddenOneDriveCount', async () => {
  globalThis.setInterval = (...args) => {
    const id = origSetInterval(...args);
    id?.unref?.();
    testTimers.push(id);
    return id;
  };
  globalThis.setTimeout = (...args) => {
    const id = origSetTimeout(...args);
    id?.unref?.();
    testTimers.push(id);
    return id;
  };
  const storage = new Map();
  globalThis.localStorage = {
    getItem: key => storage.has(key) ? storage.get(key) : null,
    setItem: (key, val) => storage.set(key, String(val)),
    removeItem: key => storage.delete(key)
  };
  let mockStatus = {
    configured: true,
    authorized: true,
    clientIdHint: '1234…abcd',
    usingBuiltin: true,
    hasBuiltin: true,
    accountId: 'od-acc-1',
    accountEmail: 'user@outlook.com',
    accountName: 'Reader',
    accountAvatar: 'data:image/png;base64,AAAA',
    driveId: 'd-personal',
    driveType: 'personal',
    storageLimit: 5000,
    storageUsage: 1000,
    rootFolderId: 'root',
    rootFolderDriveId: null,
    rootFolderName: null,
    tokenInvalid: false,
    hasAppFolderScope: false
  };
  globalThis.window = {
    __TAURI__: {
      core: {
        async invoke(cmd) {
          if (cmd === 'onedrive_load_status') return { ...mockStatus };
          if (cmd === 'onedrive_disconnect') {
            mockStatus = { ...mockStatus, authorized: false, accountId: null, driveId: null, driveType: null, accountAvatar: null, hasAppFolderScope: false };
            return { ...mockStatus };
          }
          if (cmd === 'gdrive_load_status') {
            return {
              authMode: 'oauth', configured: false, authorized: false, hasClientSecret: false,
              clientIdHint: '', accountSub: null, accountEmail: null, accountName: null,
              rootFolderId: null, rootFolderName: null, tokenInvalid: false, hasBuiltin: false, builtinMode: null
            };
          }
          return null;
        },
        convertFileSrc: p => p
      }
    },
    addEventListener() {},
    removeEventListener() {}
  };
  globalThis.document = {
    hidden: false,
    fullscreenElement: null,
    documentElement: {
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      setAttribute() {},
      getAttribute: () => null,
      style: { setProperty() {}, removeProperty() {} }
    },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null
  };

  setActivePinia(createPinia());
  const shelf = useShelfStore();
  const od = useOneDriveStore();
  const gd = useGDriveStore();
  const wd = useSyncStore();

  await od.initialize();
  assert.equal(od.isBusinessAccount, false);
  assert.equal(od.needsAppFolderReauth, true);
  assert.equal(od.canSyncMetadata, true);

  // 预设 WebDAV 与 GDrive 已开启同步，验证开启 OneDrive 同步会暂停另外两个
  wd.enabled = true;
  gd.syncEnabled = true;
  await od.setMetadataSyncMode('manual');
  assert.equal(od.syncEnabled, true);
  assert.equal(od.metadataSyncMode, 'manual');
  assert.equal(wd.enabled, false);
  assert.equal(gd.syncEnabled, false);

  // hiddenOneDriveCount 与恢复
  shelf.hiddenRemoteIds = [`onedrive_${ONEDRIVE_HEX}`, `gdrive_${GDRIVE_HEX}`, `webdav_${WEBDAV_HEX}`];
  assert.equal(shelf.hiddenOneDriveCount, 1);
  assert.equal(od.restoreHiddenRemoteBooks(), 1);
  assert.equal(shelf.hiddenOneDriveCount, 0);
  assert.equal(shelf.hiddenGDriveCount, 1);
  assert.equal(shelf.hiddenWebDavCount, 1);

  // 业务账号禁止开启元数据同步
  mockStatus = { ...mockStatus, driveType: 'business' };
  await od.refreshStatus();
  assert.equal(od.isBusinessAccount, true);
  assert.equal(od.canSyncMetadata, false);
  assert.equal(od.needsAppFolderReauth, false);
  assert.equal(od.syncEnabled, false, '切换到工作/学校账号后应自动关闭元数据同步');
  await assert.rejects(() => od.setMetadataSyncMode('auto'), /工作\/学校账号不支持/);

  await od.disconnect();
  assert.equal(od.authorized, false);
  assert.equal(od.accountId, '');
});
