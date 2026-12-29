import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// Node 不处理 Vite 的 worker 静态资源查询。
const workerHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});

const { validateSyncDocument, mergeSyncDocuments } = await import('../src/services/syncModel.ts');
const { createSyncEngine } = await import('../src/services/syncEngine.ts');
const { createGDriveSyncTransport } = await import('../src/services/gdriveSync.ts');
const { GDriveBooksClient, gdriveErrorFromNative } = await import('../src/services/gdriveBooks.ts');
const { createGDriveBrowserAdapter, GDRIVE_SHARED_DRIVES_KEY } = await import('../src/services/remoteBrowserAdapter.ts');
const { localSnapshotSignature } = await import('../src/services/syncSnapshot.ts');
workerHook.deregister();

const SHA_HEX = 'a'.repeat(64);
const GDRIVE_HEX = 'b'.repeat(64);
const GDRIVE_HEX_2 = 'c'.repeat(64);
const clone = value => structuredClone(value);

test('validateSyncDocument accepts valid gdrive:<64hex> keys and rejects malformed ones', () => {
  const valid = validateSyncDocument({
    schemaVersion: 1,
    records: [
      { kind: 'favorite', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 1, deviceId: 'dev-1' }, value: true },
      { kind: 'progress', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 2, deviceId: 'dev-1' }, value: { index: 3, total: 10, ratio: 0.3 } },
      { kind: 'membership', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 3, deviceId: 'dev-1' }, value: 'col_1' },
      { kind: 'favorite', key: `sha256:${SHA_HEX}`, version: { counter: 1, deviceId: 'dev-1' }, value: false }
    ]
  });
  assert.equal(valid.records.length, 4);

  const invalid = [
    `gdrive:${'B'.repeat(64)}`,
    `gdrive:${'b'.repeat(63)}`,
    `gdrive:${'b'.repeat(65)}`,
    'gdrive:not-hex',
    'gdrive:',
    'webdav:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  ];
  for (const key of invalid) {
    assert.throws(() => validateSyncDocument({
      schemaVersion: 1,
      records: [{ kind: 'favorite', key, version: { counter: 1, deviceId: 'dev-1' }, value: true }]
    }), /同步数据格式无效/);
  }

  // collection keys remain IDENTIFIER (colons rejected)
  assert.throws(() => validateSyncDocument({
    schemaVersion: 1,
    records: [{ kind: 'collection', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 1, deviceId: 'dev-1' }, value: { title: 'x', createdAt: 1 } }]
  }), /同步数据格式无效/);
});

test('gdriveErrorFromNative maps SCOPE_MISSING and CONFLICT codes', () => {
  const scopeErr = gdriveErrorFromNative(new Error('GDRIVE_SCOPE_MISSING'));
  assert.equal(scopeErr.code, 'SCOPE_MISSING');
  const conflictErr = gdriveErrorFromNative(new Error('GDRIVE_SYNC_CONFLICT'));
  assert.equal(conflictErr.code, 'CONFLICT');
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
  return {
    engine,
    fingerprinted,
    fetchedSources,
    get local() { return local; },
    get state() { return stored; }
  };
}

test('createSyncEngine with syncCloudProvider=gdrive syncs local and gdrive_ books without fingerprinting cloud files', async () => {
  const gdriveBookId = `gdrive_${GDRIVE_HEX}`;
  const webdavBookId = `webdav_${'d'.repeat(64)}`;
  const a = makeSyncFixture({
    books: [
      { id: 'local-1', favorite: true },
      { id: gdriveBookId, remote: true, favorite: true },
      { id: webdavBookId, remote: true, favorite: true }
    ],
    progress: [
      { id: gdriveBookId, index: 5, total: 20, ratio: 0.25 }
    ],
    collections: [
      { id: 'col-1', title: '漫画', createdAt: 10, bookIds: ['local-1', gdriveBookId, webdavBookId] }
    ]
  }, { deviceId: 'dev-a', syncCloudProvider: 'gdrive' });

  const b = makeSyncFixture({
    books: [
      { id: 'local-2', favorite: false },
      { id: gdriveBookId, remote: true, favorite: false },
      { id: webdavBookId, remote: true, favorite: false }
    ],
    progress: [],
    collections: []
  }, { deviceId: 'dev-b', syncCloudProvider: 'gdrive' });

  let doc = null;
  let ver = 0;
  const transport = {
    async read() { return { document: clone(doc), etag: doc ? `rev-${ver}` : null }; },
    async write(next) { doc = clone(next); ver++; }
  };

  const statsA = await a.engine.sync(transport);
  assert.equal(statsA.matchedCount, 2);
  assert.equal(statsA.unmatchedCount, 0);
  assert.deepEqual(a.fetchedSources, ['local-1'], 'gdrive_ 与 webdav_ 均不应读取源文件');
  assert.equal(a.fingerprinted.length, 1, '只对本地书计算 SHA-256');
  assert.ok(doc.records.some(r => r.key === `gdrive:${GDRIVE_HEX}` && r.kind === 'progress'));
  assert.ok(!doc.records.some(r => r.key.startsWith('webdav_')), '绝不把 webdav_ 写入同步文档');

  await b.engine.sync(transport);
  assert.equal(b.local.books.find(x => x.id === 'local-2').favorite, true);
  assert.equal(b.local.books.find(x => x.id === gdriveBookId).favorite, true);
  assert.equal(b.local.books.find(x => x.id === webdavBookId).favorite, false);
  assert.equal(b.local.progress.find(x => x.id === gdriveBookId).index, 5);
  assert.deepEqual(b.local.collections[0].bookIds.sort(), [gdriveBookId, 'local-2'].sort());
});

test('createSyncEngine in default WebDAV mode excludes both webdav_ and gdrive_ cloud books', async () => {
  const gdriveBookId = `gdrive_${GDRIVE_HEX}`;
  const webdavBookId = `webdav_${'d'.repeat(64)}`;
  const device = makeSyncFixture({
    books: [
      { id: gdriveBookId, remote: true, favorite: true },
      { id: webdavBookId, remote: true, favorite: true }
    ],
    progress: [{ id: gdriveBookId, index: 4, total: 10, ratio: 0.4 }],
    collections: [{ id: 'col-1', title: 'Cloud', createdAt: 1, bookIds: [gdriveBookId, webdavBookId] }]
  }, { deviceId: 'dev-webdav' });

  let doc = null;
  const stats = await device.engine.sync({
    async read() { return { document: null, etag: null }; },
    async write(next) { doc = clone(next); }
  });
  assert.equal(stats.matchedCount, 0);
  assert.equal(stats.unmatchedCount, 0);
  assert.equal(device.fetchedSources.length, 0);
  assert.ok(!doc.records.some(r => r.kind !== 'collection'));
});

test('createSyncEngine in gdrive mode aborts without quoted-etag fallback on persistent same-revision conflict', async () => {
  const device = makeSyncFixture({
    books: [{ id: `gdrive_${GDRIVE_HEX}`, remote: true, favorite: true }],
    progress: [],
    collections: []
  }, { syncCloudProvider: 'gdrive' });

  const etags = [];
  await assert.rejects(device.engine.sync({
    async read() { return { document: { schemaVersion: 1, records: [] }, etag: 'rev-1' }; },
    async write(_doc, etag) {
      etags.push(etag);
      throw gdriveErrorFromNative(new Error('GDRIVE_SYNC_CONFLICT'));
    }
  }), /远端同步文档已变化，请稍后重试/);
  assert.deepEqual(etags, ['rev-1']);
});

test('createGDriveSyncTransport merges duplicate homura-sync-v1.json files on read and passes duplicate IDs on write', async () => {
  const docA = {
    schemaVersion: 1,
    records: [{ kind: 'favorite', key: `gdrive:${GDRIVE_HEX}`, version: { counter: 2, deviceId: 'a' }, value: true }]
  };
  const docB = {
    schemaVersion: 1,
    records: [{ kind: 'favorite', key: `gdrive:${GDRIVE_HEX_2}`, version: { counter: 1, deviceId: 'b' }, value: true }]
  };
  const writeCalls = [];
  const transport = createGDriveSyncTransport({
    read: async () => ({
      files: [
        { id: 'file-oldest', version: '10', headRevisionId: 'rev-10', body: JSON.stringify(docA) },
        { id: 'file-dup-1', version: '11', headRevisionId: 'rev-11', body: JSON.stringify(docB) },
        { id: 'file-dup-2', version: '12', body: JSON.stringify(mergeSyncDocuments(docA, docB)) }
      ]
    }),
    write: async args => {
      writeCalls.push(args);
      return { id: 'file-oldest', version: '13', headRevisionId: 'rev-13' };
    }
  });

  const readRes = await transport.read();
  assert.equal(readRes.etag, 'rev-10');
  assert.equal(readRes.document.records.length, 2);

  await transport.write(readRes.document, readRes.etag);
  assert.equal(writeCalls.length, 1);
  assert.equal(writeCalls[0].fileId, 'file-oldest');
  assert.equal(writeCalls[0].expectedRevision, 'rev-10');
  assert.deepEqual(writeCalls[0].deleteDuplicateIds, ['file-dup-1', 'file-dup-2']);

  // Second write should NOT re-send deleted duplicate IDs and should use updated revision
  await transport.write(readRes.document, 'rev-13');
  assert.equal(writeCalls[1].expectedRevision, 'rev-13');
  assert.equal(writeCalls[1].deleteDuplicateIds, undefined);
});

test('createGDriveSyncTransport handles empty folder and rejects corrupt JSON', async () => {
  let empty = true;
  const transport = createGDriveSyncTransport({
    read: async () => ({ files: empty ? [] : [{ id: 'bad', body: '{not-json' }] }),
    write: async () => ({ id: 'created-1', version: '1', headRevisionId: 'rev-1' })
  });
  assert.deepEqual(await transport.read(), { document: null, etag: null });

  empty = false;
  await assert.rejects(() => transport.read(), /同步数据格式无效/);
});

test('createGDriveBrowserAdapter exposes 3 spaces, Shared Drives listing, virtual guard, and remote search mapping', async () => {
  const searched = [];
  const fakeClient = () => new GDriveBooksClient({
    listFolder: async folderId => ({
      entries: [{ id: `child-${folderId}`, name: 'Book.epub', directory: false, size: 1024 }]
    }),
    getFileMeta: async id => ({ id, name: 'Book.epub', directory: false, size: 1024 }),
    readRange: async () => ({ status: 206, body: 'AA==', contentRange: 'bytes 0-0/1' }),
    listDrives: async () => [{ id: '0AB-drive-1', name: 'Team Library' }],
    searchFiles: async query => {
      searched.push(query);
      return [{ id: 'hit-1', name: 'Found Novel.epub', directory: false, size: 2048, lastModified: '2026-05-01T00:00:00Z' }];
    }
  });

  const oauthAdapter = createGDriveBrowserAdapter({
    accountSub: 'sub-1',
    rootFolderId: 'root',
    authMode: 'oauth',
    clientFactory: fakeClient
  });
  assert.deepEqual(oauthAdapter.spaces.map(s => s.id), ['my-drive', 'shared-drives', 'shared-with-me']);
  assert.equal(oauthAdapter.isVirtualContainer(GDRIVE_SHARED_DRIVES_KEY), true);
  assert.equal(oauthAdapter.isVirtualContainer('0AB-drive-1'), false);

  const client = oauthAdapter.createClient();
  const drives = await client.list(GDRIVE_SHARED_DRIVES_KEY);
  assert.equal(drives.length, 1);
  assert.equal(drives[0].directory, true);
  assert.equal(drives[0].folderId, '0AB-drive-1');
  assert.equal(drives[0].name, 'Team Library');

  const driveFiles = await client.list('0AB-drive-1');
  assert.equal(driveFiles[0].key, 'child-0AB-drive-1');

  assert.deepEqual(await oauthAdapter.searchRemote('   '), []);
  assert.deepEqual(searched, []);

  const results = await oauthAdapter.searchRemote('Found');
  assert.deepEqual(searched, ['Found']);
  assert.equal(results.length, 1);
  assert.equal(results[0].name, 'Found Novel.epub');
  assert.equal(results[0].size, 2048);
  assert.equal(results[0].directory, false);
  client.close();

  const saAdapter = createGDriveBrowserAdapter({
    accountSub: 'sub-sa',
    rootFolderId: 'shared',
    authMode: 'service_account',
    clientFactory: fakeClient
  });
  assert.deepEqual(saAdapter.spaces.map(s => s.id), ['shared-with-me', 'shared-drives']);
});
