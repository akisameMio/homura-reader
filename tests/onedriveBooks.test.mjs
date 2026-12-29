import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return { url: 'data:text/javascript,export default "fake-worker.mjs"', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
});

const {
  onedriveBookId,
  makeOneDriveBookSource,
  normalizeOneDriveBookSource,
  remoteBookProviderFromId,
  isRemoteBookId
} = await import('../src/services/remoteBookSource.ts');
const {
  OneDriveBooksClient,
  onedriveCacheVersion,
  onedriveErrorFromNative
} = await import('../src/services/onedriveBooks.ts');
const { createRemoteRangeCache, remoteRangeCache } = await import('../src/services/remoteRangeCache.ts');
const {
  scanOneDriveLibraryEntries,
  planOneDriveFolderCollections,
  organizeRemoteBooksCollections
} = await import('../src/services/remoteBooks.ts');

test('onedriveBookId 依赖 accountId + driveId + itemId，支持感叹号 ID 并剥离敏感字段', async () => {
  const sourceA = makeOneDriveBookSource('msa_user_1', {
    id: 'ABC123!456',
    driveId: 'b!drive-one',
    name: 'Vol1.epub',
    size: 2048
  }, { rootFolderId: 'root', folderPath: '/Manga/A' });
  const sourceB = makeOneDriveBookSource('msa_user_1', {
    id: 'ABC123!456',
    driveId: 'b!drive-one',
    name: 'Volume 01 (Renamed).epub',
    size: 2048
  }, { rootFolderId: 'FOLDER!99', rootFolderDriveId: 'b!drive-shared', folderPath: '/Library/B' });
  const sourceOtherDrive = makeOneDriveBookSource('msa_user_1', {
    id: 'ABC123!456',
    driveId: 'b!drive-two',
    name: 'Vol1.epub',
    size: 2048
  });
  const sourceOtherAccount = makeOneDriveBookSource('msa_user_2', {
    id: 'ABC123!456',
    driveId: 'b!drive-one',
    name: 'Vol1.epub',
    size: 2048
  });

  const idA = await onedriveBookId(sourceA);
  const idB = await onedriveBookId(sourceB);
  const idOtherDrive = await onedriveBookId(sourceOtherDrive);
  const idOtherAccount = await onedriveBookId(sourceOtherAccount);

  assert.ok(idA.startsWith('onedrive_'));
  assert.equal(idA, idB);
  assert.notEqual(idA, idOtherDrive);
  assert.notEqual(idA, idOtherAccount);
  assert.equal(remoteBookProviderFromId(idA), 'onedrive');
  assert.equal(isRemoteBookId(idA), true);

  const normalized = normalizeOneDriveBookSource({ ...sourceA, accessToken: 'strip-me', refreshToken: 'strip-me' });
  assert.equal('accessToken' in normalized, false);
  assert.equal('refreshToken' in normalized, false);
  assert.equal(normalized.itemId, 'ABC123!456');
  assert.equal(normalized.driveId, 'b!drive-one');

  // 拒绝虚拟根、路径穿越与非法字符
  assert.throws(() => makeOneDriveBookSource('acc', { id: 'root', driveId: 'd1', name: 'a.epub' }));
  assert.throws(() => makeOneDriveBookSource('acc', { id: 'shared', driveId: 'd1', name: 'a.epub' }));
  assert.throws(() => makeOneDriveBookSource('acc', { id: '../secret', driveId: 'd1', name: 'a.epub' }));
  assert.throws(() => makeOneDriveBookSource('acc', { id: 'item/1', driveId: 'd1', name: 'a.epub' }));
  assert.throws(() => makeOneDriveBookSource('acc', { id: 'item1', driveId: '..', name: 'a.epub' }));
});

test('OneDriveBooksClient 使用闭区间 end 调原生命令、去重排序、缓存并在版本变化后失效', async () => {
  await remoteRangeCache.clear();
  const payloadV1 = new TextEncoder().encode('0123456789abcdef');
  const payloadV2 = new TextEncoder().encode('FEDCBA9876543210');
  let activePayload = payloadV1;
  let activeVersion = 'hash:00112233';
  const rangeCalls = [];

  const client = new OneDriveBooksClient({
    async listFolder() {
      return [
        { id: 'f1', driveId: 'd1', name: 'Book1.epub', directory: false, size: 16, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false },
        { id: 'f1', driveId: 'd1', name: 'Book1.epub', directory: false, size: 16, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false },
        { id: 'f1', driveId: 'd2', name: 'SharedCopy.epub', directory: false, size: 16, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: true },
        { id: 'dir1', driveId: 'd1', name: 'Series', directory: true, size: null, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false }
      ];
    },
    async getFileMeta(itemId, driveId) {
      return {
        id: itemId,
        driveId: driveId || 'd1',
        name: 'Book1.epub',
        size: activePayload.byteLength,
        lastModified: null,
        etag: 'e1',
        ctag: 'c1',
        hash: activeVersion.replace('hash:', '')
      };
    },
    async readRange(_itemId, _driveId, start, end) {
      rangeCalls.push({ start, end });
      const slice = activePayload.subarray(start, end + 1);
      return {
        bytesBase64: Buffer.from(slice).toString('base64'),
        totalSize: activePayload.byteLength,
        contentRange: `bytes ${start}-${end}/${activePayload.byteLength}`,
        versionKey: activeVersion
      };
    }
  });

  const listed = await client.list('root');
  assert.equal(listed.length, 3, '应按 (driveId, id) 去重，保留不同 drive 的同 ID 文件');
  assert.equal(listed[0].directory, true);

  const entry = { id: 'f1', driveId: 'd1', name: 'Book1.epub', directory: false, size: 16, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false };
  const source = await client.open(entry, { cacheBookId: 'onedrive_test_1' });
  assert.deepEqual(rangeCalls[0], { start: 0, end: 0 }, '探测首字节时闭区间 end 应为 0');

  const firstRead = await source.read(0, 8);
  assert.equal(new TextDecoder().decode(firstRead), '01234567');
  assert.deepEqual(rangeCalls[1], { start: 0, end: 7 }, '半开区间 [0, 8) 必须转换为闭区间 [0, 7]');

  const callsBeforeCacheHit = rangeCalls.length;
  const secondRead = await source.read(0, 8);
  assert.equal(new TextDecoder().decode(secondRead), '01234567');
  assert.equal(rangeCalls.length, callsBeforeCacheHit, '命中缓存后不应重复调用原生 readRange');

  activePayload = payloadV2;
  activeVersion = 'hash:ffeeddcc';
  const sourceV2 = await client.open(entry, { cacheBookId: 'onedrive_test_1' });
  const updatedRead = await sourceV2.read(0, 8);
  assert.equal(new TextDecoder().decode(updatedRead), 'FEDCBA98');

  // 校验无效 Content-Range 被拒绝
  const badClient = new OneDriveBooksClient({
    listFolder: async () => [],
    getFileMeta: async (id, driveId) => ({ id, driveId: driveId || 'd1', name: 'x.pdf', size: 100, lastModified: null, etag: null, ctag: null, hash: null }),
    readRange: async () => ({ bytesBase64: 'AA==', totalSize: 100, contentRange: 'bytes 1-1/100', versionKey: 'v1' })
  });
  await assert.rejects(() => badClient.open({ ...entry, id: 'bad' }), /范围响应无效/);

  assert.equal(onedriveCacheVersion({ hash: 'AABBCC', ctag: 'c1', etag: 'e1', size: 10 }), 'hash:aabbcc');
  assert.equal(onedriveCacheVersion({ hash: null, ctag: 'c1', etag: 'e1', size: 10 }), 'ctag:c1:10');
  assert.equal(onedriveCacheVersion({ hash: null, ctag: null, etag: 'e1', size: 10 }), 'etag:e1:10');
  assert.equal(onedriveCacheVersion({ hash: null, ctag: null, etag: null, size: 10 }), null);
  await remoteRangeCache.clear();
});

test('remoteRangeCache.evictPrefix 仅清除 onedrive_ 前缀，不影响 webdav_ 与 gdrive_', async () => {
  const cache = createRemoteRangeCache({ usePersistent: false });
  const bytes = new Uint8Array([9, 8, 7, 6]);
  await cache.put('webdav_1', 'v1', 0, 4, bytes);
  await cache.put('gdrive_1', 'v1', 0, 4, bytes);
  await cache.put('onedrive_1', 'v1', 0, 4, bytes);

  await cache.evictPrefix('onedrive_');
  assert.equal(await cache.get('onedrive_1', 'v1', 0, 4), null);
  assert.deepEqual(await cache.get('gdrive_1', 'v1', 0, 4), bytes);
  assert.deepEqual(await cache.get('webdav_1', 'v1', 0, 4), bytes);
});

test('scanOneDriveLibraryEntries 防止跨盘共享目录成环并生成稳定合集计划', async () => {
  const tree = {
    'root': [
      { id: 'b0', driveId: 'd1', name: 'RootBook.epub', directory: false, size: 10, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: false },
      { id: 'sub', driveId: 'd2', name: 'SharedManga', directory: true, size: null, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: true }
    ],
    'd2:sub': [
      { id: 'b1', driveId: 'd2', name: 'Vol1.cbz', directory: false, size: 20, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: true },
      { id: 'sub', driveId: 'd2', name: 'LoopSelf', directory: true, size: null, lastModified: null, etag: null, ctag: null, hash: null, isRemoteItem: true }
    ]
  };
  const client = new OneDriveBooksClient({
    async listFolder(folderId, driveId) {
      return tree[driveId ? `${driveId}:${folderId}` : folderId] || [];
    },
    getFileMeta: async (id, driveId) => ({ id, driveId: driveId || 'd1', name: 'x', size: 1, lastModified: null, etag: null, ctag: null, hash: null }),
    readRange: async () => ({ bytesBase64: 'AA==', totalSize: 1, contentRange: 'bytes 0-0/1', versionKey: 'v1' })
  });

  const scan = await scanOneDriveLibraryEntries(client, 'root');
  assert.equal(scan.limited, false);
  assert.equal(scan.entries.length, 2);
  assert.equal(scan.entries[0].folderPath, '');
  assert.equal(scan.entries[1].folderPath, '/SharedManga');

  const plan = await planOneDriveFolderCollections('acc_1', 'root', [
    { id: 'onedrive_root', folderPath: '' },
    { id: 'onedrive_sub', folderPath: '/SharedManga' }
  ]);
  const organized = organizeRemoteBooksCollections([], plan, 2000);
  assert.equal(organized.changed, true);
  assert.equal(organized.collections.length, 1);
  assert.equal(organized.collections[0].title, 'SharedManga');
  assert.deepEqual(organized.collections[0].bookIds, ['onedrive_sub']);
});

test('onedriveErrorFromNative 映射全部合同错误前缀', () => {
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_TOKEN_INVALID: expired')).code, 'AUTH_EXPIRED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_SYNC_CONFLICT: etag mismatch')).code, 'CONFLICT');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_APPFOLDER_SCOPE_REQUIRED: need scope')).code, 'APPFOLDER_SCOPE_REQUIRED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_BUSINESS_APPDATA_UNSUPPORTED: business')).code, 'BUSINESS_APPDATA_UNSUPPORTED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_RATE_LIMIT')).code, 'RATE_LIMITED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_OAUTH_CANCELLED')).code, 'CANCELLED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_INVALID_CLIENT')).code, 'INVALID_CLIENT');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_RANGE_REJECTED: got 200')).code, 'UNSUPPORTED');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_RANGE_REJECTED: got 200')).message, '服务器不支持按需读取（HTTP Range）');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_DOWNLOAD_EXPIRED: 410')).code, 'NETWORK');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_DOWNLOAD_EXPIRED: 410')).message, '下载链接已失效，请重试');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_DOWNLOAD_URL_MISSING: empty')).code, 'NETWORK');
  assert.equal(onedriveErrorFromNative(new Error('ONEDRIVE_DOWNLOAD_URL_MISSING: empty')).message, '下载链接已失效，请重试');
  assert.equal(onedriveErrorFromNative(new Error('NATIVE_UNAVAILABLE')).code, 'UNAVAILABLE');
});
