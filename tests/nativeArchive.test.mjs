import test from 'node:test';
import assert from 'node:assert/strict';

const calls = [];
let sessionOpen = false;

Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'Mozilla/5.0 (Linux; Android 15; PJX110) AppleWebKit/537.36' },
  configurable: true
});

globalThis.window = {
  __TAURI__: {
    core: {
      convertFileSrc: path => `asset://localhost${path}`,
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        await new Promise(resolve => setTimeout(resolve, name === 'open' || name === 'openDocument' ? 20 : 5));
        calls.push({ name, args });
        if (name === 'open' || name === 'openDocument' || name === 'openPdf') sessionOpen = true;
        if (name === 'close') sessionOpen = false;
        if (name === 'open') return { entries: [] };
        if (name === 'openDocument') return { archiveId: args.archiveId, entries: [], images: [] };
        if (name === 'openPdf') return { archiveId: args.archiveId, pageCount: 12, initialPage: { index: args.initialPage ?? 0, path: '/cache/pdf-00000.jpg', width: 1080, height: 1520 } };
        if (name === 'readTextBatch') {
          const paths = JSON.parse(args.pathsJson);
          return {
            texts: paths
              .filter(path => path === 'OEBPS/chapter.xhtml')
              .map(path => ({ path, text: '<p>正文</p>', size: 12 }))
          };
        }
        if (name === 'extract') {
          return { path: '/cache/page.jpg', mime: 'image/jpeg', size: 123 };
        }
        return null;
      }
    }
  }
};

const {
  canUseNativePdf,
  ensureNativeArchiveSession,
  extractNativeEntry,
  isNativeArchiveSessionOpen,
  openNativeArchive,
  openNativeDocument,
  openNativePdf,
  readNativeTextBatch,
  releaseNativeArchiveSession
} = await import('../src/services/nativeArchive.ts');

const { buildActivePages, ensurePageUrlLoaded } = await import('../src/services/pagination.ts');

test('关闭阅读器后按保存的路径懒重开 ZipFile 会话', async () => {
  const book = {
    nativeArchiveId: 'book-reopen',
    nativeArchivePath: 'homura-native-sources/book-reopen/source/book.cbz',
    nativeArchiveMode: 'pages'
  };

  await openNativeArchive(book.nativeArchiveId, book.nativeArchivePath);
  assert.equal(isNativeArchiveSessionOpen(book.nativeArchiveId), true);

  await releaseNativeArchiveSession(book);
  assert.equal(isNativeArchiveSessionOpen(book.nativeArchiveId), false);

  assert.equal(await ensureNativeArchiveSession(book), true);
  assert.equal(isNativeArchiveSessionOpen(book.nativeArchiveId), true);
  assert.deepEqual(
    calls.filter(call => call.args.archiveId === book.nativeArchiveId).map(call => call.name),
    ['open', 'close', 'open']
  );
  const reopenCall = calls.filter(call => (
    call.name === 'open' && call.args.archiveId === book.nativeArchiveId
  )).at(-1);
  assert.equal(reopenCall.args.archiveId, book.nativeArchiveId);
});

test('快速切书时 close 与后续 open 按压缩包串行执行', async () => {
  const book = {
    nativeArchiveId: 'book-race',
    nativeArchivePath: 'homura-native-sources/book-race/source/book.cbz',
    nativeArchiveMode: 'pages'
  };

  const initialOpen = openNativeArchive(book.nativeArchiveId, book.nativeArchivePath);
  const close = releaseNativeArchiveSession(book);
  const reopen = ensureNativeArchiveSession(book);
  await Promise.all([initialOpen, close, reopen]);

  assert.equal(sessionOpen, true);
  assert.deepEqual(
    calls.filter(call => call.args.archiveId === book.nativeArchiveId).map(call => call.name),
    ['open', 'close', 'open']
  );
});

test('原生文档会话支持批量取文本和按索引取图', async () => {
  const archiveId = 'document-1';
  const path = 'homura-native-sources/document-1/source/book.epub';

  const archive = await openNativeDocument(archiveId, path);
  assert.equal(archive.archiveId, archiveId);
  assert.equal(isNativeArchiveSessionOpen(archiveId), true);

  const texts = await readNativeTextBatch(archiveId, [
    'OEBPS/chapter.xhtml',
    'OEBPS/missing.xhtml'
  ]);
  assert.deepEqual(texts, [{
    path: 'OEBPS/chapter.xhtml',
    text: '<p>正文</p>',
    size: 12
  }]);

  const extracted = await extractNativeEntry(archiveId, 3);
  assert.deepEqual(extracted, { path: '/cache/page.jpg', mime: 'image/jpeg', size: 123 });
  await releaseNativeArchiveSession({ nativeArchiveId: archiveId, nativeArchivePath: path });
});

test('Android EPUB 漫画预取按阅读页序传入原生条目索引', async () => {
  const archiveId = 'epub-manga-prefetch';
  const pageItems = [37, 9, 112, 70].map(nativeIndex => ({
    nativeArchiveId: archiveId, nativeArchiveMode: 'document', nativeIndex
  }));
  buildActivePages({ type: 'manga', pageItems }, {}, null);
  await ensurePageUrlLoaded(pageItems[0]);
  await ensurePageUrlLoaded(pageItems[1], { priority: 'low' });
  await ensurePageUrlLoaded(pageItems[3]);
  assert.deepEqual(calls.filter(call => call.args.archiveId === archiveId).map(call => call.args), [
    { archiveId, index: 37, prefetchIndices: [9, 112] },
    { archiveId, index: 9 },
    { archiveId, index: 70, prefetchIndices: [] }
  ]);
});

test('文档会话关闭后使用 openDocument 恢复，而不是页模式 open', async () => {
  const book = {
    nativeArchiveId: 'document-reopen',
    nativeArchivePath: 'homura-native-sources/document-reopen/source/book.epub',
    nativeArchiveMode: 'document'
  };

  await openNativeDocument(book.nativeArchiveId, book.nativeArchivePath);
  await releaseNativeArchiveSession(book);
  assert.equal(await ensureNativeArchiveSession(book), true);
  assert.deepEqual(
    calls.filter(call => call.args.archiveId === book.nativeArchiveId).map(call => call.name),
    ['openDocument', 'close', 'openDocument']
  );
});

test('缺少模式字段的旧存档仍按文档会话恢复', async () => {
  const book = {
    nativeArchiveId: 'legacy-document',
    nativeArchivePath: 'homura-native-sources/legacy-document/source/book.epub'
  };

  await openNativeDocument(book.nativeArchiveId, book.nativeArchivePath);
  await releaseNativeArchiveSession(book);
  assert.equal(await ensureNativeArchiveSession(book), true);
  assert.deepEqual(
    calls.filter(call => call.args.archiveId === book.nativeArchiveId).map(call => call.name),
    ['openDocument', 'close', 'openDocument']
  );
});

test('Android 原生 PDF 会话支持 openPdf（含 initialPage 与 referenceToken）并可按 pdf 模式恢复', async () => {
  assert.equal(canUseNativePdf(), true);
  const appDataBook = {
    nativeArchiveId: 'pdf-appdata',
    nativeArchivePath: 'homura-native-sources/pdf-appdata/source/book.pdf',
    nativeArchiveMode: 'pdf'
  };
  const opened = await openNativePdf(appDataBook.nativeArchiveId, {
    path: appDataBook.nativeArchivePath,
    initialPage: 4
  });
  assert.equal(opened.pageCount, 12);
  assert.equal(opened.initialPage?.index, 4);
  assert.equal(isNativeArchiveSessionOpen(appDataBook.nativeArchiveId), true);

  await releaseNativeArchiveSession(appDataBook);
  assert.equal(isNativeArchiveSessionOpen(appDataBook.nativeArchiveId), false);
  assert.equal(await ensureNativeArchiveSession(appDataBook), true);

  const safBook = {
    nativeArchiveId: 'pdf-saf',
    nativeReference: 'saf_token_1',
    nativeArchiveMode: 'pdf'
  };
  await openNativePdf(safBook.nativeArchiveId, {
    referenceToken: safBook.nativeReference,
    initialPage: 0
  });
  await releaseNativeArchiveSession(safBook);
  assert.equal(await ensureNativeArchiveSession(safBook), true);
  const safReopen = calls.filter(call => call.name === 'openPdf' && call.args.archiveId === safBook.nativeArchiveId).at(-1);
  assert.equal(safReopen.args.referenceToken, 'saf_token_1');
});
