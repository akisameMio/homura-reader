import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM();
globalThis.window = window;
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36' },
  configurable: true
});
globalThis.DOMParser = window.DOMParser;
globalThis.Node = window.Node;
globalThis.NodeFilter = window.NodeFilter;

const { parseEpubFile, parseEpubNativeArchive } = await import('../src/services/epubParser.ts');
const { parseCbzFileLazy } = await import('../src/services/cbzParser.ts');
const { closeNativeArchive, isNativeArchiveSessionOpen } = await import('../src/services/nativeArchive.ts');
const nativePath = 'homura-native-sources/test/source/book.epub';
const largeSize = 1_560_000_000;

function mockNative(t, invoke) {
  window.__TAURI__ = { core: { invoke } };
  window.__TAURI_INTERNALS__ = { invoke };
  t.after(() => {
    delete window.__TAURI__;
    delete window.__TAURI_INTERNALS__;
  });
}

function epubEntries(pageCount, getBody) {
  const entries = new Map();
  const manifest = [];
  const spine = [];
  for (let index = 0; index < pageCount; index++) {
    entries.set(`page-${index}.xhtml`, `<html><body>${getBody(index)}</body></html>`);
    entries.set(`image-${index}.jpg`, '');
    manifest.push(
      `<item id="p${index}" href="page-${index}.xhtml" media-type="application/xhtml+xml"/>`,
      `<item id="i${index}" href="image-${index}.jpg" media-type="image/jpeg"/>`
    );
    spine.push(`<itemref idref="p${index}"/>`);
  }
  entries.set('META-INF/container.xml', '<container><rootfile full-path="content.opf"/></container>');
  entries.set('content.opf', `<package><manifest>${manifest.join('')}</manifest><spine>${spine.join('')}</spine></package>`);
  return entries;
}

function addNavToSpine(entries, chapterCount) {
  const links = Array.from({ length: chapterCount }, (_, index) => (
    `<li><a href="page-${index}.xhtml">第 ${index + 1} 话 初次踏上陌生的旅程</a></li>`
  ));
  entries.set('nav.xhtml', `<html><body><nav><ol>${links.join('')}</ol></nav></body></html>`);
  entries.set('content.opf', entries.get('content.opf')
    .replace('<manifest>', '<manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')
    .replace('<spine>', '<spine><itemref idref="nav"/>'));
}

function mockEpub(t, entries, onRead = () => {}) {
  const calls = [];
  mockNative(t, async (command, args) => {
    const name = command.split('|').pop();
    calls.push({ name, args });
    if (name === 'openDocument') {
      return { entries: [...entries.keys()].map((path, index) => ({ index, path })) };
    }
    if (name === 'readTextBatch') {
      const paths = JSON.parse(args.pathsJson);
      onRead(paths);
      return { texts: paths.map(path => ({ path, text: entries.get(path) })) };
    }
    if (name === 'extract') return { path: '/cache/cover.jpg', mime: 'image/jpeg' };
    if (name === 'read_file') {
      assert.equal(args.path, '/cache/cover.jpg');
      return [255, 216, 255, 217];
    }
    if (name === 'close' || name === 'clearBook') return null;
    assert.fail(`Unexpected native command ${command}`);
  });
  return calls;
}

test('Android 大型漫画 EPUB 跳过 spine 内的长目录并按批生成完整页清单', async (t) => {
  const pageCount = 1024;
  const entries = epubEntries(pageCount, index => index % 2
    ? `<svg><image href="image-${index}.jpg"/></svg>`
    : `<div><img src="image-${index}.jpg"></div>`);
  addNavToSpine(entries, 264);
  let htmlParses = 0;
  globalThis.DOMParser = class extends window.DOMParser {
    parseFromString(text, type) {
      if (type === 'text/html') htmlParses++;
      return super.parseFromString(text, type);
    }
  };
  t.after(() => { globalThis.DOMParser = window.DOMParser; });
  const reads = [];
  const calls = mockEpub(t, entries, paths => {
    if (paths[0]?.endsWith('.xhtml')) reads.push({ size: paths.length, htmlParses });
  });
  const id = 'large-manga-import';
  const book = await parseEpubFile({ name: 'large.epub', size: 0 }, {
    id,
    nativePath,
    archiveSize: largeSize,
    metadataOnly: true,
    forImport: true,
    loadFallbackFile: () => assert.fail('Unexpected whole-file read')
  });
  try {
    assert.equal(book.type, 'manga');
    assert.equal(book.pageCount, pageCount);
    assert.deepEqual(book.pageItems.map(item => item.nativeIndex), Array.from({ length: pageCount }, (_, index) => index * 2 + 1));
    assert.equal(book.pageItems[0].imageWidth, undefined);
    assert.deepEqual(calls.filter(call => call.name === 'openDocument').map(call => call.args), [
      { archiveId: id, path: nativePath, scanDimensions: false, includeEntries: true }
    ]);
    assert.equal(calls.filter(call => call.args.pathsJson === '["content.opf"]').length, 1);
    assert.equal(calls.filter(call => call.name === 'extract').length, 1);
    assert.ok(reads.every(read => read.size <= 128));
    assert.ok(reads.at(-1).htmlParses > pageCount / 2);
    assert.ok(htmlParses < pageCount + 30);
  } finally {
    URL.revokeObjectURL(book.cover);
    await closeNativeArchive(id);
  }
});

test('Android 元数据和受管导入跳过尺寸扫描，小说中的插图仍按正文清洗', async (t) => {
  const entries = epubEntries(10, index => index === 0
    ? '<div><img src="image-0.jpg" onerror="alert(1)"></div>'
    : `<p>${'这里是小说正文。'.repeat(100)}</p>`);
  addNavToSpine(entries, 10);
  const calls = mockEpub(t, entries);
  for (const [id, options] of [
    ['metadata', { metadataOnly: true, scanDimensions: true }],
    ['managed-import', { forImport: true }],
    ['reader', {}],
    ['reader-no-dimensions', { scanDimensions: false }]
  ]) {
    const book = await parseEpubNativeArchive(nativePath, { id, ...options });
    try {
      assert.equal(book.type, 'epub');
      if (options.metadataOnly) {
        assert.equal(book.chapters, null);
      } else {
        assert.equal(book.chapters[0].sourcePath, 'nav.xhtml');
        assert.match(book.chapters[0].shadowHtml, /href="page-0.xhtml"/);
        const { htmlContent, shadowHtml } = book.chapters[1];
        assert.match(htmlContent, /data-zip-path="image-0.jpg"/);
        assert.match(shadowHtml, /data-zip-path="image-0.jpg"/);
        assert.doesNotMatch(htmlContent + shadowHtml, /onerror/);
      }
    } finally {
      if (book.cover) URL.revokeObjectURL(book.cover);
      await closeNativeArchive(id);
    }
  }
  assert.deepEqual(calls.filter(call => call.name === 'openDocument').map(call => call.args.scanDimensions), [
    false, false, true, false
  ]);
});

test('Android 原生 ZIP 失败时阻止大文件整体回读，小文件仍可回退', async (t) => {
  const invocations = [];
  mockNative(t, async (command) => {
    const name = command.split('|').pop();
    invocations.push(name);
    if (name === 'openDocument' || name === 'open') throw 'NATIVE_COMMAND_FAILED: input unavailable';
    if (name === 'close' || name === 'clearBook') return null;
    assert.fail(`Unexpected native command ${command}`);
  });
  let fallbackReads = 0;
  const id = 'large-archive-fallback';
  const loadFallbackFile = () => {
    fallbackReads++;
    throw new Error('fallback file requested');
  };
  await assert.rejects(parseEpubFile({ name: 'large.epub', size: 0 }, {
    id, nativePath, archiveSize: largeSize, forImport: true, loadFallbackFile
  }), /64 MiB/);
  await assert.rejects(parseCbzFileLazy({ name: 'large.cbz', size: largeSize }, {
    id, nativePath: nativePath.replace('.epub', '.cbz'), loadFallbackFile
  }), /64 MiB/);
  assert.equal(fallbackReads, 0);
  assert.equal(isNativeArchiveSessionOpen(id), false);
  assert.deepEqual(invocations, ['openDocument', 'close', 'clearBook', 'open', 'close', 'clearBook']);

  await assert.rejects(parseEpubFile({ name: 'small.epub', size: 1024 }, {
    id, nativePath, forImport: true, loadFallbackFile
  }), /fallback file requested/);
  assert.equal(fallbackReads, 1);
});

test('Android 读取 EPUB 文本时触发原生限额会立即失败并释放会话', async (t) => {
  const id = 'text-limit-import';
  const calls = mockEpub(t, epubEntries(5, () => '<p>正文</p>'), () => {
    throw 'NATIVE_LIMIT_EXCEEDED: 批量读取文本条目过多';
  });
  await assert.rejects(parseEpubFile({ name: 'limited.epub', size: 1024 }, {
    id,
    nativePath,
    forImport: true,
    metadataOnly: true,
    loadFallbackFile: () => assert.fail('Unexpected whole-file read')
  }), error => error.code === 'NATIVE_LIMIT_EXCEEDED');
  assert.equal(isNativeArchiveSessionOpen(id), false);
  assert.deepEqual(calls.map(call => call.name), ['openDocument', 'readTextBatch', 'close', 'clearBook']);
});
