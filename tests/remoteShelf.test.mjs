import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "fake-worker.mjs"', shortCircuit: true };
  return nextResolve(specifier, context);
} });
const { makeRemoteBookSource, normalizeRemoteBookSource, remoteBookId, setRemoteBookCredentialsProvider, resolveRemoteBookConfig } = await import('../src/services/remoteBookSource.ts');
const { persistBook, restoreLibrary } = await import('../src/services/bookRepository.ts');
const { readStoredBook } = await import('../src/services/bookSourceOpen.ts');
const { releaseReadingResources } = await import('../src/services/readingSession.ts');
const { HomuraStore } = await import('../src/services/storage.ts');
const { createPinia, setActivePinia } = await import('pinia');
const { useShelfStore } = await import('../src/stores/shelf.ts');
const {
  openRemoteBook,
  makeRemoteShelfPlaceholder,
  scanRemoteLibraryEntries,
  remoteFolderSourceKey,
  remoteFolderCollectionId,
  planRemoteFolderCollections,
  organizeRemoteBooksCollections,
  REMOTE_TEXT_CHUNK_BYTES,
  REMOTE_TEXT_MAX_BYTES_DESKTOP,
  REMOTE_TEXT_MAX_BYTES_ANDROID,
  remoteTextMaxBytes
} = await import('../src/services/remoteBooks.ts');
const { WebDavBooksClient } = await import('../src/services/webdavBooks.ts');
const { remoteRangeCache } = await import('../src/services/remoteRangeCache.ts');
const { validateSyncDocument } = await import('../src/services/syncModel.ts');
const originalFetch = globalThis.fetch;
afterEach(async () => {
  globalThis.fetch = originalFetch;
  delete globalThis.window;
  await remoteRangeCache.clear();
});
const config = { url: 'https://example.com/books/', username: 'reader', password: 'session-only' };
const entry = { href: config.url + 'book.txt', name: 'book.txt', size: 42, directory: false, etag: null };
function stub(t, values) {
  for (const [key, value] of Object.entries(values)) { const original = HomuraStore[key]; HomuraStore[key] = value; t.after(() => { HomuraStore[key] = original; }); }
}

test('云端来源只保存引用，过滤密码、原文件和本机路径；身份与临时在线阅读保持一致', async () => {
  const source = makeRemoteBookSource(config, entry);
  assert.equal(source.kind, 'webdav');
  assert.equal(JSON.stringify(source).includes(config.password), false);
  const clean = normalizeRemoteBookSource({ ...source, password: 'not-saved', blob: new Blob(['book']), nativePath: '/secret/local', opfsPath: 'local' });
  assert.deepEqual(clean, source);
  assert.equal(await remoteBookId(clean), await remoteBookId(source));
  assert.notEqual(await remoteBookId({ ...source, username: 'another' }), await remoteBookId(source));
  assert.throws(() => normalizeRemoteBookSource({ ...source, href: 'https://other.example/book.txt' }));
});

test('云端书入架只提交元数据与引用，不调用原生或 OPFS 原文件写入', async t => {
  globalThis.window = { __TAURI__: { core: { invoke() { throw new Error('不应写原文件'); } } } };
  const source = makeRemoteBookSource(config, entry);
  let written;
  stub(t, { requestPersistence: async () => null, saveBook: async (meta, reference) => { written = structuredClone({ meta, reference }); } });
  const book = { id: await remoteBookId(source), title: '云端小说', type: 'novel', format: 'txt', remote: true, coverBlob: null };
  await persistBook(book, { ...source, password: config.password, blob: new Blob(['must-not-save']) }, { coverThumb: null });
  assert.equal(written.meta.remote, true);
  assert.deepEqual(written.reference, { id: book.id, ...source });
  assert.equal(JSON.stringify(written).includes(config.password), false);
});

test('从不携带云端字段的 SQLite 镜像恢复书架，仍依据 IndexedDB 来源显示云端', async t => {
  const source = makeRemoteBookSource(config, entry);
  const id = await remoteBookId(source);
  stub(t, { listBooks: async () => [{ id, title: 'cloud', favorite: true }, { id: 'local', title: 'local' }], getSource: async key => key === id ? source : null });
  const shelf = await restoreLibrary();
  assert.equal(shelf.find(book => book.id === id).remote, true);
  assert.equal(shelf.find(book => book.id === id).remoteShelf, true);
  assert.equal(shelf.find(book => book.id === id).restored, true);
  assert.equal(shelf.find(book => book.id === 'local').remote, undefined);
});

test('重开云端书使用当前会话密码，并在关闭后恢复为可重新连接状态', async t => {
  const source = makeRemoteBookSource(config, entry);
  const id = await remoteBookId(source);
  const bytes = new TextEncoder().encode('第一章\n远端正文，不写入原文件。');
  setRemoteBookCredentialsProvider(() => config);
  stub(t, { getSource: async () => source });
  const calls = [];
  globalThis.fetch = async (_url, init) => {
    calls.push(init);
    const range = init.headers.Range.match(/bytes=(\d+)-(\d+)/);
    const start = Number(range[1]), end = Number(range[2]);
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: { 'Content-Range': `bytes ${start}-${end}/${bytes.length}`, ETag: '"v1"' } });
  };
  const book = { id, title: '云端书', remote: true, remoteShelf: true, restored: true, favorite: true };
  const first = await readStoredBook(book);
  assert.equal(first.favorite, true);
  assert.ok(first.chapters.length > 0);
  await releaseReadingResources(first);
  assert.equal(book.restored, true);
  assert.equal('chapters' in book, false);
  const second = await readStoredBook(book);
  assert.notEqual(first.chapters, second.chapters);
  // 首次打开：1 次 0-0 探针 + 1 次正文分块；重开命中同 ETag 分块缓存：仅 1 次 0-0 探针校验会话与版本
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.headers.Authorization === `Basic ${Buffer.from('reader:session-only').toString('base64')}`));
  await releaseReadingResources(second);
});

test('更换服务器后不会把旧书的凭据发给新连接；失效会话错误保留可操作提示', async () => {
  const source = makeRemoteBookSource(config, entry);
  setRemoteBookCredentialsProvider(() => ({ ...config, url: 'https://other.example/' }));
  await assert.rejects(resolveRemoteBookConfig(source), /连接此云端书籍的服务器/);
  setRemoteBookCredentialsProvider(() => { throw new Error('请在 WebDAV 设置中重新填写并保存本次会话密码'); });
  await assert.rejects(resolveRemoteBookConfig(source), /会话密码/);
});

test('并发重复添加云端书只写一次，取消排队的添加不写入', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  const source = makeRemoteBookSource(config, entry);
  const id = await remoteBookId(source);
  let writes = 0;
  stub(t, { requestPersistence: async () => null, saveBook: async () => { writes++; } });
  const book = { id, title: 'cloud', remote: true, remoteShelf: true, restored: true };
  await Promise.all([shelf.addRemoteBook({ ...book }, source), shelf.addRemoteBook({ ...book }, source)]);
  assert.equal(writes, 1);
  assert.equal(shelf.library.length, 1);
  const another = { ...source, href: source.root + 'other.txt' };
  await shelf.addRemoteBook({ ...book, id: await remoteBookId(another) }, another, () => false);
  assert.equal(writes, 1);
  assert.equal('pageItems' in shelf.library[0], false);
  assert.equal('remoteDispose' in shelf.library[0], false);
});

test('从书架移除云端书后会记录忽略列表，再次同步不会重新加入，恢复后可重新同步', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  shelf.restoreHiddenRemoteBooks();
  const source = makeRemoteBookSource(config, entry);
  const id = await remoteBookId(source);
  stub(t, {
    requestPersistence: async () => null,
    saveBooks: async () => {},
    getSource: async key => key === id ? source : null,
    deleteBook: async () => {}
  });
  const book = { id, title: 'cloud', type: 'novel', format: 'txt', remote: true, remoteShelf: true, restored: true };
  const first = await shelf.syncRemoteBooks([{ book, source }], source.root, source.username);
  assert.equal(first.added, 1);
  assert.equal(shelf.library.length, 1);

  await shelf.removeBook(id);
  assert.equal(shelf.library.length, 0);
  assert.equal(shelf.hiddenRemoteCount, 1);

  const second = await shelf.syncRemoteBooks([{ book, source }], source.root, source.username);
  assert.equal(second.added, 0);
  assert.equal(second.hidden, 1);
  assert.equal(shelf.library.length, 0);

  assert.equal(shelf.restoreHiddenRemoteBooks(), 1);
  assert.equal(shelf.hiddenRemoteCount, 0);
  const third = await shelf.syncRemoteBooks([{ book, source }], source.root, source.username);
  assert.equal(third.added, 1);
  assert.equal(shelf.library.length, 1);
});

test('远程目录刷新即使没有查到已入架的书，也保留本地记录', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  const item = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'Vol.1.epub', name: 'Vol.1.epub' });
  assert.equal(item.book.title, 'Vol.1');
  let deletions = 0;
  stub(t, {
    requestPersistence: async () => null,
    saveBooks: async () => {},
    getSource: async () => item.source,
    deleteBook: async () => { deletions++; }
  });
  await shelf.syncRemoteBooks([item], item.source.root, item.source.username);
  shelf.setProgressRecord({ id: item.book.id, index: 12 });
  await shelf.syncRemoteBooks([], item.source.root, item.source.username);
  assert.equal(shelf.library[0].id, item.book.id);
  assert.equal(shelf.progressMap[item.book.id].index, 12);
  assert.equal(deletions, 0);
});

test('远程扫描对目录数量和收录数量设限，并去重', async () => {
  const root = config.url;
  const calls = [];
  const subdir = href => ({ href: root + href + '/', directory: true });
  const client = {
    root,
    async list(href) {
      calls.push(href);
      if (href === root) return [subdir('a'), subdir('b'), entry, entry];
      return [{ ...entry, href: href + entry.name }];
    }
  };
  const result = await scanRemoteLibraryEntries(client, { maxEntries: 1, maxDirectories: 2 });
  assert.deepEqual(result, { entries: [entry], limited: true });
  assert.deepEqual(calls, [root, root + 'a/']);
});

test('WebDAV 同步目标目录对应书架首页，仅按子目录层级创建顶级与嵌套合集并兼容中文与方括号路径', async () => {
  const davRoot = 'https://dav.jianguoyun.com/dav/%E6%88%91%E7%9A%84%E4%B9%A6%E5%BA%93/';
  const plan = await planRemoteFolderCollections(davRoot, 'alice', [
    { id: 'b-root', href: davRoot + 'root.epub' },
    { id: 'b-ln', href: davRoot + '%e8%bd%bb%e5%b0%8f%e8%af%b4/%5BKmoe%5D%E5%8D%B701.epub' },
    { id: 'b-deep', href: davRoot + '%E8%BD%BB%E5%B0%8F%E8%AF%B4/%E8%B4%A5%E5%8C%97%E5%A5%B3%E8%A7%92/vol1.epub' },
    { id: 'b-manga', href: davRoot + '%E6%BC%AB%E7%94%BB/mono.cbz' },
    { id: 'b-evil', href: 'https://evil.example/dav/hack.epub' }
  ]);
  assert.equal(plan.sourceKey.includes('session-only'), false);
  assert.deepEqual(plan.rootBookIds, ['b-root']);

  const first = organizeRemoteBooksCollections([], plan, 1000);
  assert.equal(first.changed, true);
  assert.equal(first.collections.length, 3, '目标目录本身不应创建为合集');
  const byTitle = new Map(first.collections.map(item => [item.title, item]));
  const lnCol = byTitle.get('轻小说');
  const deepCol = byTitle.get('败北女角');
  const mangaCol = byTitle.get('漫画');
  assert.ok(lnCol && deepCol && mangaCol);
  assert.equal(lnCol.parentId, undefined);
  assert.deepEqual(lnCol.bookIds, ['b-ln']);
  assert.equal(deepCol.parentId, lnCol.id);
  assert.deepEqual(deepCol.bookIds, ['b-deep']);
  assert.equal(mangaCol.parentId, undefined);
  assert.deepEqual(mangaCol.bookIds, ['b-manga']);
  assert.equal(first.collections.some(item => item.bookIds.includes('b-root')), false, '目标目录直属书应保持在首页');
  assert.equal(first.collections.some(item => item.bookIds.includes('b-evil')), false);

  // 确定性合集 ID 必须通过元数据同步协议标识符校验
  validateSyncDocument({
    schemaVersion: 1,
    records: first.collections.map((item, i) => ({
      kind: 'collection',
      key: item.id,
      version: { counter: i + 1, deviceId: 'dev_1' },
      value: { title: item.title, createdAt: item.createdAt }
    }))
  });

  // 重复执行幂等且无冗余变更
  const second = organizeRemoteBooksCollections(first.collections, plan, 2000);
  assert.equal(second.changed, false);

  // 用户重命名顶级子合集、并把子目录书与根目录书手动移入自定义合集后，再次同步均保留用户整理
  const custom = { id: 'col_custom', title: '正在追更', createdAt: 1500, bookIds: ['b-ln', 'b-root'] };
  const userEdited = [
    ...first.collections.map(item => {
      if (item.id === lnCol.id) return { ...item, title: '轻小说精选', bookIds: [] };
      return item;
    }),
    custom
  ];
  const third = organizeRemoteBooksCollections(userEdited, plan, 3000);
  assert.equal(third.changed, false);
  assert.equal(third.collections.find(item => item.id === lnCol.id).title, '轻小说精选');
  assert.deepEqual(third.collections.find(item => item.id === 'col_custom').bookIds, ['b-ln', 'b-root']);
});

test('跨设备同步先落盘确定性 WebDAV 子合集后，再刷新远程目录会复用原 ID 与名称而不重复新建', async () => {
  const rootId = await remoteFolderCollectionId(config.url, config.username, '/');
  const subId = await remoteFolderCollectionId(config.url, config.username, '/轻小说');
  // 模拟从 homura-sync-v1.json 同步来的合集（不携带 parentId 与 importFolderKey）
  const syncedFromOtherDevice = [
    { id: rootId, title: '自定义云书库', createdAt: 500, bookIds: [] },
    { id: subId, title: '轻小说', createdAt: 501, bookIds: [] }
  ];
  const plan = await planRemoteFolderCollections(config.url, config.username, [
    { id: 'b-1', href: config.url + '%E8%BD%BB%E5%B0%8F%E8%AF%B4/vol1.epub' }
  ]);
  const merged = organizeRemoteBooksCollections(syncedFromOtherDevice, plan, 900);
  assert.equal(merged.changed, true);
  assert.equal(merged.collections.length, 1, '旧根合集为空后应移除，且子合集不应重复新建');
  const adoptedSub = merged.collections.find(item => item.id === subId);
  assert.ok(adoptedSub);
  assert.equal(adoptedSub.title, '轻小说');
  assert.equal(adoptedSub.parentId, undefined);
  assert.ok(adoptedSub.importFolderKey);
  assert.deepEqual(adoptedSub.bookIds, ['b-1']);
});

test('旧版 WebDAV 根合集自动解包：纯根目录书释放并清空壳子、重置 activeCollectionId', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  shelf.restoreHiddenRemoteBooks();
  const rootItem = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'root.epub', name: 'root.epub' });
  const rootId = await remoteFolderCollectionId(config.url, config.username, '/');
  const sourceKey = remoteFolderSourceKey(config.url, config.username);

  let collectionWrites = 0;
  stub(t, {
    requestPersistence: async () => null,
    saveBooks: async () => {},
    getSource: async id => id === rootItem.book.id ? rootItem.source : null,
    saveCollections: async items => {
      collectionWrites++;
      return structuredClone(items);
    }
  });
  globalThis.fetch = () => { throw new Error('不应发起网络请求'); };

  await shelf.syncRemoteBooks([rootItem], config.url, config.username, () => true, { organizeByFolder: false });
  shelf.collections = [{
    id: rootId,
    title: 'dav',
    createdAt: 100,
    bookIds: [rootItem.book.id],
    importFolderKey: JSON.stringify([sourceKey, '/'])
  }];
  shelf.activeCollectionId = rootId;

  const changed = await shelf.migrateLegacyRemoteRootCollection(config.url, config.username);
  assert.equal(changed, true);
  assert.equal(collectionWrites, 1);
  assert.equal(shelf.collections.length, 0);
  assert.equal(shelf.activeCollectionId, null);
});

test('旧版 WebDAV 根合集混合受管子合集时提升至顶层并避让重名，保留手动放入的本地内容与普通子合集', async () => {
  const davRoot = 'https://dav.jianguoyun.com/dav/';
  const sourceKey = remoteFolderSourceKey(davRoot, 'alice');
  const rootId = await remoteFolderCollectionId(davRoot, 'alice', '/');
  const subId = await remoteFolderCollectionId(davRoot, 'alice', '/轻小说');
  const orphanSubId = await remoteFolderCollectionId(davRoot, 'alice', '/旧空目录');

  const plan = await planRemoteFolderCollections(davRoot, 'alice', [
    { id: 'b-root', href: davRoot + 'root.epub' },
    { id: 'b-ln', href: davRoot + '%E8%BD%BB%E5%B0%8F%E8%AF%B4/vol1.epub' }
  ]);

  // 场景一：仅含受管内容且顶层已有同名合集「旧空目录」
  const onlyManaged = [
    { id: rootId, title: 'dav', createdAt: 1, bookIds: ['b-root', 'b-ln'], importFolderKey: JSON.stringify([sourceKey, '/']) },
    { id: subId, title: '轻小说', createdAt: 2, parentId: rootId, bookIds: [], importFolderKey: JSON.stringify([sourceKey, '/轻小说']) },
    { id: orphanSubId, title: '旧空目录', createdAt: 3, parentId: rootId, bookIds: [], importFolderKey: JSON.stringify([sourceKey, '/旧空目录']) },
    { id: 'col_existing', title: '旧空目录', createdAt: 4, bookIds: ['local-x'] }
  ];
  const migrated = organizeRemoteBooksCollections(onlyManaged, plan, 500);
  assert.equal(migrated.changed, true);
  assert.equal(migrated.collections.some(item => item.id === rootId), false, '彻底空壳的旧根合集应被删除');
  const promotedLn = migrated.collections.find(item => item.id === subId);
  assert.equal(promotedLn.parentId, undefined);
  assert.deepEqual(promotedLn.bookIds, ['b-ln']);
  const promotedOrphan = migrated.collections.find(item => item.id === orphanSubId);
  assert.equal(promotedOrphan.parentId, undefined);
  assert.equal(promotedOrphan.title, '旧空目录 (2)', '顶层同名时应自动避让重名');

  // 场景二：旧根合集内混有用户手动放入的本地书与普通子合集
  const withUserItems = [
    { id: rootId, title: 'dav', createdAt: 1, bookIds: ['b-root', 'local-book'], importFolderKey: JSON.stringify([sourceKey, '/']) },
    { id: subId, title: '轻小说', createdAt: 2, parentId: rootId, bookIds: ['b-ln'], importFolderKey: JSON.stringify([sourceKey, '/轻小说']) },
    { id: 'col_manual_child', title: '我的备注合集', createdAt: 3, parentId: rootId, bookIds: ['local-2'] }
  ];
  const preserved = organizeRemoteBooksCollections(withUserItems, plan, 600);
  assert.equal(preserved.changed, true);
  const keptRoot = preserved.collections.find(item => item.id === rootId);
  assert.ok(keptRoot, '仍有本地书或自定义子合集时必须保留旧根壳子');
  assert.deepEqual(keptRoot.bookIds, ['local-book']);
  assert.equal(preserved.collections.find(item => item.id === 'col_manual_child').parentId, rootId);
  assert.equal(preserved.collections.find(item => item.id === subId).parentId, undefined);
  assert.deepEqual(preserved.collections.find(item => item.id === subId).bookIds, ['b-ln']);
});

test('syncRemoteBooks 与 addRemoteBook 开启按目录归入后仅对子目录创建合集，根目录书籍保持平铺首页', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  shelf.restoreHiddenRemoteBooks();

  const rootItem = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'root.epub', name: 'root.epub' });
  const subItem = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'series/vol1.epub', name: 'vol1.epub' });
  const manualItem = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'series/vol2.epub', name: 'vol2.epub' });

  let savedCollectionWrites = 0;
  const sources = new Map([
    [rootItem.book.id, rootItem.source],
    [subItem.book.id, subItem.source],
    [manualItem.book.id, manualItem.source]
  ]);
  stub(t, {
    requestPersistence: async () => null,
    saveBook: async () => {},
    saveBooks: async () => {},
    getSource: async id => sources.get(id) ?? null,
    saveCollections: async items => {
      savedCollectionWrites++;
      return structuredClone(items);
    }
  });

  // 先以关闭目录整理的方式入架（模拟旧版平铺书架）
  await shelf.syncRemoteBooks([rootItem, subItem], config.url, config.username, () => true, { organizeByFolder: false });
  assert.equal(savedCollectionWrites, 0);
  assert.equal(shelf.collections.length, 0);

  // 开启目录整理后刷新：仅创建子目录 series 顶级合集，root.epub 留在书架首页
  await shelf.syncRemoteBooks([rootItem, subItem], config.url, config.username, () => true, { organizeByFolder: true });
  assert.equal(savedCollectionWrites, 1);
  assert.equal(shelf.collections.length, 1);
  const subCol = shelf.collections[0];
  assert.equal(subCol.parentId, undefined);
  assert.equal(subCol.title, 'series');
  assert.deepEqual(subCol.bookIds, [subItem.book.id]);

  // 再次刷新无变化时不重复写盘
  await shelf.syncRemoteBooks([rootItem, subItem], config.url, config.username, () => true, { organizeByFolder: true });
  assert.equal(savedCollectionWrites, 1);

  // 手动从 WebDavBrowser 添加单本子目录书籍时自动归入已有的 series 顶级合集
  await shelf.addRemoteBook(manualItem.book, manualItem.source, () => true, { organizeByFolder: true });
  assert.equal(savedCollectionWrites, 2);
  const updatedSub = shelf.collections.find(item => item.id === subCol.id);
  assert.deepEqual(updatedSub.bookIds, [subItem.book.id, manualItem.book.id]);
});

test('organizeRemoteShelfBooks 可离线整理书架上已有平铺云端书，migrateLegacyRemoteRootCollection 无旧根时零开销', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  shelf.restoreHiddenRemoteBooks();
  const item = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'novels/ch1.epub', name: 'ch1.epub' });
  let collectionWrites = 0;
  let sourceReads = 0;
  stub(t, {
    requestPersistence: async () => null,
    saveBooks: async () => {},
    getSource: async id => {
      sourceReads++;
      return id === item.book.id ? item.source : null;
    },
    saveCollections: async items => {
      collectionWrites++;
      return structuredClone(items);
    }
  });
  globalThis.fetch = () => { throw new Error('不应发起网络请求'); };
  await shelf.syncRemoteBooks([item], config.url, config.username, () => true, { organizeByFolder: false });
  assert.equal(shelf.collections.length, 0);

  const migrated = await shelf.migrateLegacyRemoteRootCollection(config.url, config.username);
  assert.equal(migrated, false);
  assert.equal(sourceReads, 0, '无旧根合集时不应读取 source');
  assert.equal(collectionWrites, 0);

  const changed = await shelf.organizeRemoteShelfBooks(config.url, config.username);
  assert.equal(changed, true);
  assert.equal(collectionWrites, 1);
  assert.deepEqual(shelf.collections.map(col => col.title), ['novels']);
  assert.equal(shelf.collections[0].parentId, undefined);
});

test('远程超过 8 MiB 的 TXT 按 2 MiB 分片读取并复用云端缓存，重开仅探针校验不重复下载正文', async () => {
  assert.equal(REMOTE_TEXT_CHUNK_BYTES, 2 * 1024 * 1024);
  assert.equal(remoteTextMaxBytes(false), REMOTE_TEXT_MAX_BYTES_DESKTOP);
  assert.equal(remoteTextMaxBytes(true), REMOTE_TEXT_MAX_BYTES_ANDROID);

  const head = new TextEncoder().encode('第一章 序幕\n开头第一段正文。\n');
  const tail = new TextEncoder().encode('\n第二章 终局\n超过 8 MiB 的远程小说正文。\n');
  const totalSize = 9 * 1024 * 1024 + 1234; // ~9 MiB (> 8 MiB)
  const payload = new Uint8Array(totalSize).fill(0x61); // 'a'
  // 每隔 256 字节放入换行，避免整本单行触发超长行拆分耗时
  for (let i = 255; i < totalSize - tail.length; i += 256) payload[i] = 0x0a;
  payload.set(head, 0);
  payload.set(tail, totalSize - tail.length);

  const ranges = [];
  globalThis.fetch = async (_url, init) => {
    const m = init.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(m[1]);
    const end = Number(m[2]);
    ranges.push([start, end]);
    assert.ok(end - start + 1 <= REMOTE_TEXT_CHUNK_BYTES, '单次分片不应超过 2 MiB');
    return new Response(payload.subarray(start, end + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${totalSize}`, ETag: '"txt-9m-v1"' }
    });
  };

  const bigEntry = { href: config.url + 'long-novel.txt', name: 'long-novel.txt', size: totalSize, directory: false, etag: null };
  // metadataOnly 探测只发 1 次 bytes=0-0，不下载整本 9 MiB 正文
  const metaBook = await openRemoteBook(new WebDavBooksClient(config), bigEntry, config.username, undefined, undefined, true);
  assert.equal(metaBook.title, 'long-novel');
  assert.equal(ranges.length, 1);
  assert.deepEqual(ranges[0], [0, 0]);
  await releaseReadingResources(metaBook);

  // 正式打开：1 次探针 + 5 次 <= 2 MiB 分片读取
  ranges.length = 0;
  const opened = await openRemoteBook(new WebDavBooksClient(config), bigEntry, config.username);
  assert.equal(opened.format, 'txt');
  assert.ok(opened.chapters.length >= 2);
  assert.ok(opened.chapters[opened.chapters.length - 1].htmlContent.includes('超过 8 MiB 的远程小说正文'));
  assert.equal(ranges.length, 6);
  await releaseReadingResources(opened);

  // 再次打开同 ETag 版本：全部 5 个分片命中 remoteRangeCache，仅发 1 次探针校验
  ranges.length = 0;
  const reopened = await openRemoteBook(new WebDavBooksClient(config), bigEntry, config.username);
  assert.equal(ranges.length, 1);
  assert.deepEqual(ranges[0], [0, 0]);
  assert.ok(reopened.chapters[reopened.chapters.length - 1].htmlContent.includes('超过 8 MiB 的远程小说正文'));
  await releaseReadingResources(reopened);
});

test('超过平台安全上限的超大远程文本直接拒绝且不发分片请求，读取中途取消立即中止', async () => {
  const hugeSize = REMOTE_TEXT_MAX_BYTES_DESKTOP + 1;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(new Uint8Array([0x41]), {
      status: 206,
      headers: { 'Content-Range': `bytes 0-0/${hugeSize}`, ETag: '"huge"' }
    });
  };
  const hugeEntry = { href: config.url + 'huge.txt', name: 'huge.txt', size: hugeSize, directory: false, etag: null };
  await assert.rejects(
    openRemoteBook(new WebDavBooksClient(config), hugeEntry, config.username),
    /远程文本超过 (64|128) MiB 上限/
  );
  assert.equal(calls, 1);

  // 中途 Abort 立即中止后续分片
  const abortController = new AbortController();
  const mediumSize = 6 * 1024 * 1024;
  let chunkCalls = 0;
  globalThis.fetch = async (_url, init) => {
    const m = init.headers.Range.match(/^bytes=(\d+)-(\d+)$/);
    const start = Number(m[1]);
    const end = Number(m[2]);
    if (end > 0) {
      chunkCalls++;
      abortController.abort();
    }
    return new Response(new Uint8Array(end - start + 1).fill(0x61), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${mediumSize}`, ETag: '"abort-v1"' }
    });
  };
  const mediumEntry = { href: config.url + 'cancel.txt', name: 'cancel.txt', size: mediumSize, directory: false, etag: null };
  await assert.rejects(
    openRemoteBook(new WebDavBooksClient(config), mediumEntry, config.username, undefined, abortController.signal)
  );
  assert.ok(chunkCalls <= 2);
});

test('addRemoteBooks 批量秒入架会解除隐藏标记、去重并按子目录归类合集，根目录书保持平铺首页', async t => {
  setActivePinia(createPinia());
  const shelf = useShelfStore();
  shelf.restoreHiddenRemoteBooks();

  const rootItem = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'root-pick.epub', name: 'root-pick.epub' });
  const subItem1 = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'manga/vol1.cbz', name: 'vol1.cbz' });
  const subItem2 = await makeRemoteShelfPlaceholder(config, { ...entry, href: config.url + 'manga/vol2.cbz', name: 'vol2.cbz' });
  const sources = new Map([
    [rootItem.book.id, rootItem.source],
    [subItem1.book.id, subItem1.source],
    [subItem2.book.id, subItem2.source]
  ]);
  let persistCalls = 0;
  let savedCount = 0;
  stub(t, {
    requestPersistence: async () => null,
    saveBooks: async items => {
      persistCalls++;
      savedCount += items.length;
    },
    getSource: async id => sources.get(id) ?? null,
    saveCollections: async items => structuredClone(items),
    deleteBook: async () => {}
  });

  // 先把 subItem1 移出书架以模拟曾手动隐藏，手动批量添加应自动解除隐藏并重新加入
  await shelf.syncRemoteBooks([subItem1], config.url, config.username);
  await shelf.removeBook(subItem1.book.id);
  assert.equal(shelf.hiddenRemoteCount, 1);
  assert.equal(shelf.library.length, 0);
  persistCalls = 0;
  savedCount = 0;

  const result = await shelf.addRemoteBooks(
    [rootItem, subItem1, subItem1, subItem2],
    config.url,
    config.username,
    () => true,
    { organizeByFolder: true }
  );
  assert.deepEqual(result, { added: 3, total: 3 });
  assert.equal(persistCalls, 1);
  assert.equal(savedCount, 3);
  assert.equal(shelf.hiddenRemoteCount, 0);
  assert.equal(shelf.collections.length, 1);
  assert.equal(shelf.collections[0].title, 'manga');
  assert.equal(shelf.collections[0].parentId, undefined);
  assert.deepEqual(shelf.collections[0].bookIds, [subItem1.book.id, subItem2.book.id]);

  // 重复批量添加已存在的书不应重复写盘
  const again = await shelf.addRemoteBooks([rootItem, subItem2], config.url, config.username);
  assert.deepEqual(again, { added: 0, total: 2 });
  assert.equal(persistCalls, 1);
});
