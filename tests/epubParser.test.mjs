import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import JSZip from 'jszip';
import {
  createNativeMangaManifest,
  createNativeEpubArchive,
  createJsZipEpubArchive,
  isNativeMangaManifestValid,
  parseEpubArchive,
  parseEpubFile,
  parseEpubNativeArchive
} from '../src/services/epubParser.ts';
import { closeNativeArchive, isNativeArchiveSessionOpen } from '../src/services/nativeArchive.ts';
import { buildEpubBaseCss, buildEpubUserOverrideCss, sanitizeEpubCss, sanitizeInlineStyle } from '../src/services/epubCss.ts';
import { sanitizeEpubHtml, sanitizeShadowEpubHtml } from '../src/services/sanitize.ts';
import {
  applyEpubScrollShadowStyles,
  createEpubColumnPaginator,
  epubColumnTransform,
  hasEpubShadowContent,
  mountEpubScrollChapterDom,
  resolveEpubColumnGeometry,
  shouldUseEpubColumns,
  shouldUseEpubShadow
} from '../src/services/epubColumns.ts';
import { createNovelPaginator, ensureChapterImagesResolved } from '../src/services/pagination.ts';
import { findEpubLinkPage } from '../src/services/epubLinks.ts';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

test('超过 4 GiB 的 EPUB 不回退到 JSZip 整包读取', async () => {
  let fallbackCalled = false;
  await assert.rejects(
    parseEpubFile({ name: '大画集.epub', size: 0 }, {
      archiveSize: 4 * 1024 ** 3 + 1,
      loadFallbackFile: () => {
        fallbackCalled = true;
        return null;
      }
    }),
    /需要原生读取/
  );
  assert.equal(fallbackCalled, false);
});

test('漫画 EPUB 页清单只保存原生条目索引与尺寸', () => {
  const manifest = createNativeMangaManifest({
    type: 'manga',
    format: 'epub',
    pageItems: [
      { nativeIndex: 12, imageWidth: 1200, imageHeight: 1800, url: 'blob:page' },
      { nativeIndex: 19, imageWidth: 960, imageHeight: 1280 }
    ]
  });

  assert.deepEqual(manifest, {
    version: 2,
    pageCount: 2,
    mode: 'native',
    items: [
      { index: 12, width: 1200, height: 1800 },
      { index: 19, width: 960, height: 1280 }
    ]
  });
  assert.equal(isNativeMangaManifestValid(manifest), true);
  assert.equal(isNativeMangaManifestValid({
    version: 2,
    pageCount: 1,
    mode: 'native',
    items: [{ index: -1, width: 1, height: 1 }]
  }), false);
  assert.equal(createNativeMangaManifest({
    type: 'manga',
    format: 'epub',
    pageItems: [{ zipEntry: {}, url: 'blob:page' }]
  }), null);
  assert.equal(createNativeMangaManifest({
    type: 'epub',
    format: 'epub',
    pageItems: [{ nativeIndex: 1 }]
  }), null);
});

test('CBZ 也生成原生页清单，JSZip 回退页没有索引时返回 null', () => {
  const manifest = createNativeMangaManifest({
    type: 'manga',
    format: 'cbz',
    pageItems: [
      { nativeIndex: 0, imageWidth: 1200, imageHeight: 1800, url: 'blob:page' },
      { nativeIndex: 1, imageWidth: 0, imageHeight: 0 }
    ]
  });

  assert.deepEqual(manifest, {
    version: 2,
    pageCount: 2,
    mode: 'native',
    items: [
      { index: 0, width: 1200, height: 1800 },
      { index: 1, width: 0, height: 0 }
    ]
  });
  assert.equal(createNativeMangaManifest({
    type: 'manga',
    format: 'cbz',
    pageItems: [{ zipEntry: {}, url: 'blob:page' }]
  }), null);
});

test('区间读取的漫画页清单需显式允许才保存条目名与自带目录，并严格校验模式与边界', () => {
  const book = {
    type: 'manga',
    format: 'epub',
    pageItems: [
      { zipEntry: { name: 'OEBPS/Images/001.jpg' }, url: null },
      { zipEntry: { name: 'OEBPS/Images/002.jpg' }, url: null }
    ],
    toc: [
      { title: '第一卷', pageIndex: null, depth: 0 },
      { title: '第一话', pageIndex: 0, depth: 1 },
      { title: '第二话', pageIndex: 1, depth: 1 }
    ]
  };
  assert.equal(createNativeMangaManifest(book), null);

  const manifest = createNativeMangaManifest(book, { allowZipEntries: true });

  assert.deepEqual(manifest, {
    version: 2,
    pageCount: 2,
    mode: 'zip',
    entries: ['OEBPS/Images/001.jpg', 'OEBPS/Images/002.jpg'],
    toc: [
      { title: '第一卷', pageIndex: null, depth: 0 },
      { title: '第一话', pageIndex: 0, depth: 1 },
      { title: '第二话', pageIndex: 1, depth: 1 }
    ]
  });
  assert.equal(isNativeMangaManifestValid(manifest), true);
  assert.equal(isNativeMangaManifestValid(manifest, 'zip'), true);
  assert.equal(isNativeMangaManifestValid(manifest, 'native'), false);
  assert.equal(isNativeMangaManifestValid({ ...manifest, mode: 'unknown' }), false);
  assert.equal(isNativeMangaManifestValid({ ...manifest, pageCount: 1 }), false);
  assert.equal(isNativeMangaManifestValid({ ...manifest, toc: [{ title: '缺页码' }] }), false);
  assert.equal(isNativeMangaManifestValid({ ...manifest, toc: [{ title: '越界页码', pageIndex: 2, depth: 0 }] }), false);
  assert.equal(isNativeMangaManifestValid({ ...manifest, toc: [{ title: '负深度', pageIndex: 0, depth: -1 }] }), false);
});

test('漫画 EPUB 的 NAV 目录换算成页序（含图片路径、复用图片与 spine 回退）', async () => {
  const navContent = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head><title>目录</title></head><body>
<nav epub:type="toc"><ol>
  <li>
    <span>第一卷</span>
    <ol>
      <li><a href="Text/001.xhtml">封面重复</a></li>
      <li><a href="Text/001b.xhtml">复用首图文档</a></li>
      <li><a href="Images/002.jpg">直指图片页</a></li>
      <li><a href="Text/blank.xhtml">无图过渡页沿 spine 向后</a></li>
    </ol>
  </li>
  <li><span>空分组</span><ol><li><a href="Text/missing.xhtml">不存在</a></li></ol></li>
  <li>
    <a href="Text/003.xhtml">第二卷</a>
    <ol>
      <li><a href="Text/003.xhtml">第 3 话</a></li>
    </ol>
  </li>
</ol></nav>
</body></html>`;
  const epub = await buildEpub({
    title: '目录漫画',
    items: [
      {
        id: 'nav',
        href: 'nav.xhtml',
        path: 'OEBPS/nav.xhtml',
        spine: false,
        mediaType: 'application/xhtml+xml',
        properties: 'nav',
        content: navContent
      },
      xhtmlItem('p1', 'Text/001.xhtml', 'OEBPS/Text/001.xhtml', '<img src="../Images/001.jpg" alt=""/>'),
      xhtmlItem('p1b', 'Text/001b.xhtml', 'OEBPS/Text/001b.xhtml', '<img src="../Images/001.jpg" alt=""/>'),
      xhtmlItem('blank', 'Text/blank.xhtml', 'OEBPS/Text/blank.xhtml', '<p>标题</p>'),
      xhtmlItem('p2', 'Text/002.xhtml', 'OEBPS/Text/002.xhtml', '<img src="../Images/002.jpg" alt=""/>'),
      xhtmlItem('p3', 'Text/003.xhtml', 'OEBPS/Text/003.xhtml', '<img src="../Images/003.jpg" alt=""/>'),
      imageItem('i1', 'Images/001.jpg', 'OEBPS/Images/001.jpg'),
      imageItem('i2', 'Images/002.jpg', 'OEBPS/Images/002.jpg'),
      imageItem('i3', 'Images/003.jpg', 'OEBPS/Images/003.jpg')
    ]
  });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-manga-toc', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(book.type, 'manga');
    assert.equal(book.pageCount, 3);
    assert.deepEqual(book.toc, [
      { title: '第一卷', pageIndex: null, depth: 0 },
      { title: '封面重复', pageIndex: 0, depth: 1 },
      { title: '复用首图文档', pageIndex: 0, depth: 1 },
      { title: '直指图片页', pageIndex: 1, depth: 1 },
      { title: '无图过渡页沿 spine 向后', pageIndex: 1, depth: 1 },
      { title: '第二卷', pageIndex: 2, depth: 0 },
      { title: '第 3 话', pageIndex: 2, depth: 1 }
    ]);
  } finally {
    releaseBookUrls(book);
  }
});

test('漫画 EPUB 回退解析 EPUB 2 NCX 目录并保留有效分组节点', async () => {
  const ncxContent = `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <navMap>
    <navPoint id="g1" playOrder="1">
      <navLabel><text>正文篇</text></navLabel>
      <navPoint id="c1" playOrder="2">
        <navLabel><text>第 1 话</text></navLabel>
        <content src="Text/001.xhtml"/>
      </navPoint>
      <navPoint id="c2" playOrder="3">
        <navLabel><text>后记空白页（沿 spine 向前）</text></navLabel>
        <content src="Text/tail.xhtml"/>
      </navPoint>
    </navPoint>
  </navMap>
</ncx>`;
  const epub = await buildEpub({
    title: 'NCX 漫画',
    items: [
      {
        id: 'ncx',
        href: 'toc.ncx',
        path: 'OEBPS/toc.ncx',
        spine: false,
        mediaType: 'application/x-dtbncx+xml',
        content: ncxContent
      },
      xhtmlItem('p1', 'Text/001.xhtml', 'OEBPS/Text/001.xhtml', '<img src="../Images/001.jpg" alt=""/>'),
      xhtmlItem('p2', 'Text/002.xhtml', 'OEBPS/Text/002.xhtml', '<img src="../Images/002.jpg" alt=""/>'),
      xhtmlItem('tail', 'Text/tail.xhtml', 'OEBPS/Text/tail.xhtml', '<p>完</p>'),
      imageItem('i1', 'Images/001.jpg', 'OEBPS/Images/001.jpg'),
      imageItem('i2', 'Images/002.jpg', 'OEBPS/Images/002.jpg')
    ]
  });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-manga-ncx-toc', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(book.type, 'manga');
    assert.deepEqual(book.toc, [
      { title: '正文篇', pageIndex: null, depth: 0 },
      { title: '第 1 话', pageIndex: 0, depth: 1 },
      { title: '后记空白页（沿 spine 向前）', pageIndex: 1, depth: 1 }
    ]);
  } finally {
    releaseBookUrls(book);
  }
});

function escapeXml(value) {
  return String(value || '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&apos;'
  }[char]));
}

function buildOpf({ title, items, metadata = '', guide = '' }) {
  const manifest = items.map(item => (
    `<item id="${escapeXml(item.id)}" href="${escapeXml(item.href)}" media-type="${escapeXml(item.mediaType)}"${item.properties ? ` properties="${escapeXml(item.properties)}"` : ''}/>`
  )).join('');
  const spine = items
    .filter(item => item.spine)
    .map(item => `<itemref idref="${escapeXml(item.id)}"/>`)
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">homura-test</dc:identifier>
    <dc:title>${escapeXml(title)}</dc:title>
    ${metadata}
  </metadata>
  <manifest>${manifest}</manifest>
  <spine>${spine}</spine>
  ${guide ? `<guide>${guide}</guide>` : ''}
</package>`;
}

async function buildEpub({
  title = '测试书',
  opfPath = 'OEBPS/content.opf',
  containerOpfPath = opfPath,
  items = [],
  metadata = '',
  guide = '',
  includeContainer = true
} = {}) {
  const zip = new JSZip();
  const entries = new Map();
  const addEntry = (path, content) => {
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    entries.set(path, bytes);
    zip.file(path, bytes);
  };

  addEntry('mimetype', 'application/epub+zip');
  if (includeContainer) {
    addEntry('META-INF/container.xml', `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${escapeXml(containerOpfPath)}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`);
  }
  addEntry(opfPath, buildOpf({ title, items, metadata, guide }));
  for (const item of items) {
    addEntry(item.path, item.content);
  }

  const bytes = await zip.generateAsync({ type: 'uint8array' });
  return { bytes, entries };
}

function imageItem(id, href, path, spine = false) {
  return {
    id,
    href,
    path,
    spine,
    mediaType: 'image/jpeg',
    content: new Uint8Array([0xff, 0xd8, 0xff, 0xd9])
  };
}

function xhtmlItem(id, href, path, body, spine = true) {
  return {
    id,
    href,
    path,
    spine,
    mediaType: 'application/xhtml+xml',
    content: `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${escapeXml(id)}</title></head><body>${body}</body></html>`
  };
}

function releaseBookUrls(book) {
  const urls = new Set([book?.cover, ...(book?.pageItems || []).map(item => item.url)]);
  for (const url of urls) {
    if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
  }
}

function epubFile(epub, name = 'fixture.epub') {
  return new File([epub.bytes], name, { type: 'application/epub+zip' });
}

test('图片型 EPUB 按 spine 顺序生成漫画页', async () => {
  const epub = await buildEpub({
    title: '漫画样本',
    items: [
      xhtmlItem('p1', 'Text/001.xhtml', 'OEBPS/Text/001.xhtml', '<img src="../Images/001.jpg" alt=""/>'),
      xhtmlItem('p2', 'Text/002.xhtml', 'OEBPS/Text/002.xhtml', '<img src="../Images/002.jpg" alt=""/>'),
      xhtmlItem('p3', 'Text/003.xhtml', 'OEBPS/Text/003.xhtml', '<img src="../Images/003.jpg" alt=""/>'),
      imageItem('i1', 'Images/001.jpg', 'OEBPS/Images/001.jpg'),
      imageItem('i2', 'Images/002.jpg', 'OEBPS/Images/002.jpg'),
      imageItem('i3', 'Images/003.jpg', 'OEBPS/Images/003.jpg')
    ]
  });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-manga', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(book.type, 'manga');
    assert.equal(book.format, 'epub');
    assert.equal(book.title, '漫画样本');
    assert.equal(book.pageCount, 3);
    assert.deepEqual(
      book.pageItems.map(item => item.zipEntry.name),
      [
        'OEBPS/Images/001.jpg',
        'OEBPS/Images/002.jpg',
        'OEBPS/Images/003.jpg'
      ]
    );
    assert.equal(book.pageItems[0].url, book.cover);
    assert.equal(book.pageItems[1].url, null);
    assert.equal(book.coverBlob.size, 4);
    assert.ok(book.zipContent);
  } finally {
    releaseBookUrls(book);
  }
});

test('小说保留章节、清洗危险 HTML，并解析 ../ 插图路径', async () => {
  const longText = '这是一段足够长的正文。'.repeat(12);
  const epub = await buildEpub({
    title: '测试小说',
    items: [
      xhtmlItem(
        'c1',
        'Text/chapter1.xhtml',
        'OEBPS/Text/chapter1.xhtml',
        `<h1>第一章</h1><p>${longText}</p>
<img src="../Images/illustration.jpg" onclick="alert(1)" alt="插图"/>
<script>alert('bad')</script><a href="javascript:alert(2)">危险链接</a>`
      ),
      xhtmlItem(
        'c2',
        'Text/chapter2.xhtml',
        'OEBPS/Text/chapter2.xhtml',
        `<h2>第二章</h2><p>${longText}</p>`
      ),
      imageItem('cover', 'Images/illustration.jpg', 'OEBPS/Images/illustration.jpg')
    ]
  });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-novel', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(book.type, 'epub');
    assert.equal(book.title, '测试小说');
    assert.equal(book.pageCount, 2);
    assert.deepEqual(book.chapters.map(chapter => chapter.title), ['第一章', '第二章']);
    assert.match(book.chapters[0].htmlContent, /data-zip-path="OEBPS\/Images\/illustration\.jpg"/);
    assert.doesNotMatch(book.chapters[0].htmlContent, /<script|onclick|javascript:/i);
    assert.ok(book.zipContent);
  } finally {
    releaseBookUrls(book);
  }
});

test('URL 编码的 OPF 与章节路径可正常解析', async () => {
  const epub = await buildEpub({
    title: '编码路径',
    opfPath: 'OEBPS/content book.opf',
    containerOpfPath: 'OEBPS/content%20book.opf',
    items: [
      xhtmlItem(
        'c1',
        'Text/ch%201.xhtml',
        'OEBPS/Text/ch 1.xhtml',
        '<h1>编码章节</h1><p>正文</p>'
      )
    ]
  });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-encoded', fallbackTitle: '文件名' }
  );

  assert.equal(book.title, '编码路径');
  assert.equal(book.pageCount, 1);
  assert.equal(book.chapters[0].title, '编码章节');
});

test('缺少 container.xml 或 OPF 时明确失败', async () => {
  const noContainer = await buildEpub({
    includeContainer: false,
    items: [xhtmlItem('c1', 'Text/chapter.xhtml', 'OEBPS/Text/chapter.xhtml', '<p>正文</p>')]
  });
  await assert.rejects(
    parseEpubArchive(
      await createJsZipEpubArchive(noContainer.bytes),
      { id: 'epub-no-container' }
    ),
    /缺少 META-INF\/container\.xml/
  );

  const noOpf = await buildEpub({
    containerOpfPath: 'OEBPS/missing.opf',
    items: [xhtmlItem('c1', 'Text/chapter.xhtml', 'OEBPS/Text/chapter.xhtml', '<p>正文</p>')]
  });
  await assert.rejects(
    parseEpubArchive(
      await createJsZipEpubArchive(noOpf.bytes),
      { id: 'epub-no-opf' }
    ),
    /未找到 OPF 配置文件/
  );
});

test('原生文档条目映射为可恢复的漫画页索引', async () => {
  const archiveId = 'epub-native-pages';
  dom.window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          return {
            archiveId: args.archiveId,
            entries: [
              { index: 0, path: 'OEBPS/Text/001.xhtml', name: 'OEBPS/Text/001.xhtml', size: 20 },
              { index: 1, path: 'OEBPS/Images/001.jpg', name: 'OEBPS/Images/001.jpg', size: 4 }
            ]
          };
        }
        if (name === 'close') return null;
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  const nativePath = 'homura-native-sources/epub-native-pages/source/book.epub';
  const archive = await createNativeEpubArchive(nativePath, { id: archiveId });
  try {
    assert.deepEqual(archive.makePageItem('OEBPS/Images/001.jpg', null), {
      nativeArchiveId: archiveId,
      nativeArchivePath: nativePath,
      nativeArchiveMode: 'document',
      nativeIndex: 1,
      url: null
    });
    assert.equal(archive.bookFields().nativeEntryIndexByPath.get('OEBPS/Images/001.jpg'), 1);
  } finally {
    await closeNativeArchive(archiveId);
  }
});

test('Android 原生 EPUB 可用时优先使用原生解析', async () => {
  const epub = await buildEpub({
    title: '原生优先',
    items: [
      xhtmlItem('c1', 'Text/chapter.xhtml', 'OEBPS/Text/chapter.xhtml', '<h1>原生章节</h1><p>正文</p>')
    ]
  });
  const entries = Array.from(epub.entries.entries());
  dom.window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          return {
            archiveId: args.archiveId,
            entries: entries.map(([path, bytes], index) => ({
              index,
              path,
              name: path,
              size: bytes.length
            }))
          };
        }
        if (name === 'readTextBatch') {
          const requested = JSON.parse(args.pathsJson);
          return {
            texts: requested.flatMap(path => {
              const bytes = epub.entries.get(path);
              return bytes ? [{ path, text: decoder.decode(bytes), size: bytes.length }] : [];
            })
          };
        }
        if (name === 'close') return null;
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  const id = 'epub-native-preferred';
  const book = await parseEpubFile(epubFile(epub), {
    id,
    name: '原生优先.epub',
    nativePath: 'homura-native-sources/epub-native-preferred/source/book.epub'
  });
  try {
    assert.equal(book.nativeArchiveId, id);
    assert.equal(book.nativeArchiveMode, 'document');
    assert.equal(book.chapters[0].title, '原生章节');
    assert.equal(book.zipContent, undefined);
  } finally {
    releaseBookUrls(book);
    await closeNativeArchive(id);
  }
});

test('原生 EPUB 打开失败时回退 JSZip 且不留下会话', async () => {
  const epub = await buildEpub({
    title: '回退小说',
    items: [
      xhtmlItem('c1', 'Text/chapter.xhtml', 'OEBPS/Text/chapter.xhtml', '<h1>回退章节</h1><p>正文</p>')
    ]
  });
  let openAttempts = 0;
  const lifecycleCalls = [];
  dom.window.__TAURI__ = {
    core: {
      invoke: async command => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          openAttempts++;
          throw new Error('ZipFile 打开失败');
        }
        if (name === 'close' || name === 'clearBook') {
          lifecycleCalls.push(name);
          return null;
        }
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  const book = await parseEpubFile(epubFile(epub), {
    id: 'epub-native-fallback',
    nativePath: 'homura-native-sources/epub-native-fallback/source/book.epub'
  });
  try {
    assert.equal(openAttempts, 1);
    assert.equal(book.title, '回退小说');
    assert.equal(book.chapters[0].title, '回退章节');
    assert.ok(book.zipContent);
    assert.equal(book.nativeArchiveId, undefined);
    assert.deepEqual(lifecycleCalls, ['close', 'clearBook']);
  } finally {
    releaseBookUrls(book);
  }
});

test('原生 EPUB 路径越界不会回退 JSZip', async () => {
  const epub = await buildEpub({
    items: [
      xhtmlItem('c1', 'Text/chapter.xhtml', 'OEBPS/Text/chapter.xhtml', '<h1>不应读取</h1>')
    ]
  });
  dom.window.__TAURI__ = {
    core: {
      invoke: async command => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          throw 'NATIVE_SECURITY_LIMIT: 压缩包路径不在 HOMURA 存档目录内';
        }
        if (name === 'close' || name === 'clearBook') return null;
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  try {
    await assert.rejects(
      parseEpubFile(epubFile(epub), {
        id: 'epub-native-security',
        nativePath: '../outside/book.epub'
      }),
      error => error.code === 'NATIVE_SECURITY_LIMIT'
    );
    await assert.rejects(
      parseEpubFile(epubFile(epub), {
        id: 'epub-native-security-metadata',
        nativePath: '../outside/book.epub',
        metadataOnly: true
      }),
      error => error.code === 'NATIVE_SECURITY_LIMIT'
    );
  } finally {
    delete dom.window.__TAURI__;
  }
});

test('原生文本被批次上限截断时递归补读剩余章节', async () => {
  const archiveId = 'epub-native-batched-text';
  const paths = Array.from({ length: 5 }, (_, index) => `OEBPS/Text/chapter-${index + 1}.xhtml`);
  let readCalls = 0;
  dom.window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          return {
            archiveId: args.archiveId,
            entries: paths.map((path, index) => ({
              index,
              path,
              name: path,
              size: 20
            }))
          };
        }
        if (name === 'readTextBatch') {
          readCalls++;
          const requested = JSON.parse(args.pathsJson);
          return {
            texts: requested.slice(0, 1).map(path => ({
              path,
              text: `正文 ${path}`,
              size: 20
            }))
          };
        }
        if (name === 'close') return null;
        throw new Error(`未模拟原命令：${name}`);
      }
    }
  };

  const archive = await createNativeEpubArchive('book.epub', { id: archiveId });
  try {
    const texts = await archive.readTexts(paths);
    assert.deepEqual(texts, paths.map(path => `正文 ${path}`));
    assert.ok(readCalls > 1);
  } finally {
    await closeNativeArchive(archiveId);
  }
});

test('原生 EPUB 解析与 JSZip 保持相同的章节结果', async () => {
  const epub = await buildEpub({
    title: '双后端小说',
    items: [
      xhtmlItem(
        'c1',
        'Text/chapter1.xhtml',
        'OEBPS/Text/chapter1.xhtml',
        '<h1>原生第一章</h1><p>第一段正文。</p>'
      ),
      xhtmlItem(
        'c2',
        'Text/chapter2.xhtml',
        'OEBPS/Text/chapter2.xhtml',
        '<h2>原生第二章</h2><p>第二段正文。</p>'
      )
    ]
  });
  const jsZipBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-jszip-parity', fallbackTitle: '文件名' }
  );

  const entries = Array.from(epub.entries.entries());
  dom.window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          return {
            archiveId: args.archiveId,
            entries: entries.map(([path, bytes], index) => ({
              index,
              path,
              name: path,
              size: bytes.length
            }))
          };
        }
        if (name === 'readTextBatch') {
          const requested = JSON.parse(args.pathsJson);
          return {
            texts: requested.flatMap(path => {
              const bytes = epub.entries.get(path);
              return bytes ? [{ path, text: decoder.decode(bytes), size: bytes.length }] : [];
            })
          };
        }
        if (name === 'close' || name === 'clearBook') return null;
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  const nativeId = 'epub-native-parity';
  const nativeBook = await parseEpubNativeArchive(
    'homura-native-sources/epub-native-parity/source/book.epub',
    { id: nativeId, name: '原生文件名.epub' }
  );

  try {
    const shape = book => ({
      type: book.type,
      format: book.format,
      title: book.title,
      pageCount: book.pageCount,
      chapters: book.chapters.map(chapter => ({
        title: chapter.title,
        htmlContent: chapter.htmlContent
      }))
    });
    assert.deepEqual(shape(nativeBook), shape(jsZipBook));
    assert.equal(nativeBook.nativeArchiveId, nativeId);
    assert.equal(nativeBook.nativeArchiveMode, 'document');
    assert.equal(nativeBook.nativeArchivePath, 'homura-native-sources/epub-native-parity/source/book.epub');
    assert.equal(nativeBook.nativeEntryIndexByPath instanceof Map, true);
    assert.equal(nativeBook.nativeEntryIndexByPath.get('OEBPS/Text/chapter1.xhtml'), 3);
    assert.equal(nativeBook.nativeEntryIndexByPath.get('OEBPS/Text/chapter2.xhtml'), 4);
    assert.equal(nativeBook.zipContent, undefined);
  } finally {
    releaseBookUrls(jsZipBook);
    releaseBookUrls(nativeBook);
    await closeNativeArchive(nativeId);
  }
});

test('metadataOnly 对长篇漫画只稀疏读取 spine，并优先使用 OPF 封面', async () => {
  const items = [];
  for (let index = 0; index < 80; index++) {
    const page = String(index + 1).padStart(3, '0');
    items.push(
      xhtmlItem(
        `p${index}`,
        `Text/page-${page}.xhtml`,
        `OEBPS/Text/page-${page}.xhtml`,
        `<img src="../Images/page-${page}.jpg" alt=""/>`
      ),
      imageItem(`i${index}`, `Images/page-${page}.jpg`, `OEBPS/Images/page-${page}.jpg`)
    );
  }
  items.push({
    ...imageItem('cover-art', 'Images/opf-cover.jpg', 'OEBPS/Images/opf-cover.jpg'),
    properties: 'cover-image',
    content: new Uint8Array([9, 8, 7, 6, 5])
  });
  const epub = await buildEpub({ title: '长篇漫画', items });
  const archive = await createJsZipEpubArchive(epub.bytes);
  const originalReadTexts = archive.readTexts.bind(archive);
  let spineTextReads = 0;
  archive.readTexts = async paths => {
    spineTextReads += paths.filter(path => /\.xhtml$/i.test(path)).length;
    return originalReadTexts(paths);
  };

  const metadataBook = await parseEpubArchive(archive, {
    id: 'epub-metadata-manga',
    fallbackTitle: '文件名',
    metadataOnly: true
  });
  const fullBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-full-manga', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(metadataBook.metadataOnly, true);
    assert.equal(metadataBook.type, 'manga');
    assert.equal(metadataBook.chapters, null);
    assert.equal(metadataBook.pageItems, null);
    assert.ok(metadataBook.pageCount >= 80);
    assert.equal(metadataBook.coverBlob.size, 5);
    assert.ok(spineTextReads < 20, `spine 读取 ${spineTextReads} 页，没有保持稀疏采样`);
    assert.equal(fullBook.type, metadataBook.type);
    assert.equal(fullBook.pageCount, 80);
  } finally {
    releaseBookUrls(metadataBook);
    releaseBookUrls(fullBook);
  }
});

test('metadataOnly 不会把大量彩插的轻小说误判成漫画', async () => {
  const longText = '这是轻小说正文，虽然有很多整页彩插，但文字章节仍然占绝大多数。'.repeat(4);
  const items = [];
  for (let index = 0; index < 30; index++) {
    const page = String(index + 1).padStart(3, '0');
    if (index < 4) {
      items.push(
        xhtmlItem(
          `p${index}`,
          `Text/page-${page}.xhtml`,
          `OEBPS/Text/page-${page}.xhtml`,
          `<img src="../Images/color-${page}.jpg" alt="彩插"/>`
        ),
        imageItem(`i${index}`, `Images/color-${page}.jpg`, `OEBPS/Images/color-${page}.jpg`)
      );
      continue;
    }
    items.push(xhtmlItem(
      `p${index}`,
      `Text/page-${page}.xhtml`,
      `OEBPS/Text/page-${page}.xhtml`,
      `<h2>第 ${index + 1} 章</h2><p>${longText}</p>`
    ));
  }
  items.push({
    ...imageItem('cover', 'Images/cover.jpg', 'OEBPS/Images/cover.jpg'),
    content: new Uint8Array([4, 4, 4, 4, 4, 4])
  });
  const epub = await buildEpub({
    title: '彩插轻小说',
    items,
    metadata: '<meta name="cover" content="cover"/>'
  });
  const metadataBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-metadata-novel', fallbackTitle: '文件名', metadataOnly: true }
  );
  const fullBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-full-novel', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(metadataBook.type, 'epub');
    assert.equal(metadataBook.pageCount, 30);
    assert.equal(metadataBook.coverBlob.size, 6);
    assert.equal(fullBook.type, metadataBook.type);
    assert.equal(fullBook.chapters.length, 30);
  } finally {
    releaseBookUrls(metadataBook);
    releaseBookUrls(fullBook);
  }
});

test('metadataOnly 对纯文本长篇估算页数并在无封面时留空', async () => {
  const longText = '这是一段足够长的正文，用来确认采样页会被识别为文字章节。'.repeat(4);
  const items = [];
  for (let index = 0; index < 120; index++) {
    items.push(xhtmlItem(
      `c${index}`,
      `Text/chapter-${index + 1}.xhtml`,
      `OEBPS/Text/chapter-${index + 1}.xhtml`,
      `<h2>第 ${index + 1} 章</h2><p>${longText}</p>`
    ));
  }
  const epub = await buildEpub({ title: '纯文本长篇', items });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-metadata-text', fallbackTitle: '文件名', metadataOnly: true }
  );

  try {
    assert.equal(book.type, 'epub');
    assert.equal(book.pageCount, 120);
    assert.equal(book.cover, null);
    assert.equal(book.coverBlob, null);
    assert.equal(book.chapters, null);
  } finally {
    releaseBookUrls(book);
  }
});

test('metadataOnly 不因空白 spine 页强制全量解析', async () => {
  const longText = '空白页也是合法 spine 条目，不应被当成采样缺失。'.repeat(4);
  const items = [];
  for (let index = 0; index < 120; index++) {
    items.push(xhtmlItem(
      `c${index}`,
      `Text/chapter-${index + 1}.xhtml`,
      `OEBPS/Text/chapter-${index + 1}.xhtml`,
      index === 13 ? '' : `<h2>第 ${index + 1} 章</h2><p>${longText}</p>`
    ));
  }
  const epub = await buildEpub({ title: '含空白页的长篇', items });
  const book = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-metadata-blank-page', fallbackTitle: '文件名', metadataOnly: true }
  );

  try {
    assert.equal(book.needsFullParse, undefined);
    assert.equal(book.type, 'epub');
    assert.equal(book.pageCount, 120);
  } finally {
    releaseBookUrls(book);
  }
});

test('metadataOnly 支持 guide 封面页', async () => {
  const items = [
    xhtmlItem(
      'cover-page',
      'Text/cover.xhtml',
      'OEBPS/Text/cover.xhtml',
      '<img src="../Images/guide-cover.jpg" alt="封面"/>'
    )
  ];
  items.push({
    ...imageItem('guide-cover', 'Images/guide-cover.jpg', 'OEBPS/Images/guide-cover.jpg'),
    content: new Uint8Array([6, 6, 6, 6, 6, 6, 6])
  });
  for (let index = 0; index < 99; index++) {
    items.push(xhtmlItem(
      `page-${index}`,
      `Text/page-${index + 1}.xhtml`,
      `OEBPS/Text/page-${index + 1}.xhtml`,
      `<img src="../Images/page-${index + 1}.jpg" alt=""/>`
    ));
    items.push(imageItem(
      `image-${index}`,
      `Images/page-${index + 1}.jpg`,
      `OEBPS/Images/page-${index + 1}.jpg`
    ));
  }
  const epub = await buildEpub({
    title: 'guide 封面与模糊采样',
    items,
    guide: '<reference type="cover" title="封面" href="Text/cover.xhtml"/>'
  });

  const metadataBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-metadata-guide', fallbackTitle: '文件名', metadataOnly: true }
  );
  try {
    assert.equal(metadataBook.needsFullParse, undefined);
    assert.equal(metadataBook.type, 'manga');
    assert.equal(metadataBook.coverBlob.size, 7);
  } finally {
    releaseBookUrls(metadataBook);
  }
});

test('原生 EPUB metadataOnly 只读取采样章节并保留书包会话', async () => {
  const longText = '原生稀疏读取正文，确保文字章节比例足以直接判为小说。'.repeat(4);
  const items = [];
  for (let index = 0; index < 120; index++) {
    items.push(xhtmlItem(
      `c${index}`,
      `Text/chapter-${index + 1}.xhtml`,
      `OEBPS/Text/chapter-${index + 1}.xhtml`,
      `<h2>第 ${index + 1} 章</h2><p>${longText}</p>`
    ));
  }
  const epub = await buildEpub({ title: '原生懒解析', items });
  const entries = Array.from(epub.entries.entries());
  const requestedTextPages = [];
  dom.window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        const name = command.split('|').pop();
        if (name === 'openDocument') {
          return {
            archiveId: args.archiveId,
            entries: entries.map(([path, bytes], index) => ({
              index,
              path,
              name: path,
              size: bytes.length
            }))
          };
        }
        if (name === 'readTextBatch') {
          const requested = JSON.parse(args.pathsJson);
          requestedTextPages.push(...requested.filter(path => /\.xhtml$/i.test(path)));
          return {
            texts: requested.flatMap(path => {
              const bytes = epub.entries.get(path);
              return bytes ? [{ path, text: decoder.decode(bytes), size: bytes.length }] : [];
            })
          };
        }
        if (name === 'close') return null;
        throw new Error(`未模拟原生命令：${name}`);
      }
    }
  };

  const id = 'epub-native-metadata-only';
  const book = await parseEpubNativeArchive(
    'homura-native-sources/epub-native-metadata-only/source/book.epub',
    { id, name: '原生懒解析.epub', metadataOnly: true }
  );
  try {
    assert.equal(book.metadataOnly, true);
    assert.equal(book.type, 'epub');
    assert.equal(book.pageCount, 120);
    assert.equal(book.chapters, null);
    assert.equal(book.nativeArchiveId, id);
    assert.equal(isNativeArchiveSessionOpen(id), true);
    assert.ok(requestedTextPages.length < 30, `原生读取 ${requestedTextPages.length} 页，没有保持稀疏采样`);
  } finally {
    releaseBookUrls(book);
    await closeNativeArchive(id);
  }
});

test('metadataOnly 在采样比例贴边时要求全量解析', async () => {
  const items = [];
  const textIndices = new Set([49, 55]);
  for (let index = 0; index < 100; index++) {
    const page = String(index + 1).padStart(3, '0');
    if (textIndices.has(index)) {
      items.push(xhtmlItem(
        `p${index}`,
        `Text/page-${page}.xhtml`,
        `OEBPS/Text/page-${page}.xhtml`,
        `<p>${'边界文字'.repeat(20)}</p>`
      ));
    } else {
      items.push(
        xhtmlItem(
          `p${index}`,
          `Text/page-${page}.xhtml`,
          `OEBPS/Text/page-${page}.xhtml`,
          `<img src="../Images/page-${page}.jpg" alt=""/>`
        ),
        imageItem(`i${index}`, `Images/page-${page}.jpg`, `OEBPS/Images/page-${page}.jpg`)
      );
    }
  }
  const epub = await buildEpub({ title: '模糊采样', items });
  const metadataBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-metadata-edge', fallbackTitle: '文件名', metadataOnly: true }
  );
  const fullBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-full-edge', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(metadataBook.needsFullParse, true);
    assert.equal(fullBook.type, 'manga');
  } finally {
    releaseBookUrls(fullBook);
  }
});

test('懒导入后的全量解析会补齐章节与页数', async () => {
  const longText = '这是一段足够长的正文，用于验证首次打开会恢复完整章节。'.repeat(4);
  const items = [];
  for (let index = 0; index < 40; index++) {
    items.push(xhtmlItem(
      `c${index}`,
      `Text/chapter-${index + 1}.xhtml`,
      `OEBPS/Text/chapter-${index + 1}.xhtml`,
      `<h2>第 ${index + 1} 章</h2><p>${longText}</p>`
    ));
  }
  const epub = await buildEpub({ title: '懒导入恢复', items });
  const metadataBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-hydrate', fallbackTitle: '文件名', metadataOnly: true }
  );
  const fullBook = await parseEpubArchive(
    await createJsZipEpubArchive(epub.bytes),
    { id: 'epub-hydrate-full', fallbackTitle: '文件名' }
  );

  try {
    assert.equal(metadataBook.chapters, null);
    assert.equal(fullBook.type, metadataBook.type);
    assert.equal(fullBook.chapters.length, 40);
    assert.equal(fullBook.pageCount, 40);
    assert.match(fullBook.chapters[0].htmlContent, /第 1 章/);
  } finally {
    releaseBookUrls(metadataBook);
    releaseBookUrls(fullBook);
  }
});

test('EPUB 章节保留书内地址、旧式 name 与 body 锚点，危险链接仍被移除', async () => {
  const epub = await buildEpub({ items: [
    xhtmlItem('c1', 'Text/one.xhtml', 'OEBPS/Text/one.xhtml', '<h1>正文</h1><p><a href="two.xhtml#note">注释</a><a name="back"></a><a href="javascript:alert(1)">危险</a></p>'),
    xhtmlItem('c2', 'Text/two.xhtml', 'OEBPS/Text/two.xhtml', '<h2>注释</h2><p id="note">脚注正文</p>')
  ] });
  const book = await parseEpubArchive(await createJsZipEpubArchive(epub.bytes), { id: 'links' });
  try {
    assert.equal(book.chapters[0].sourcePath, 'OEBPS/Text/one.xhtml');
    assert.match(book.chapters[0].htmlContent, /href="two.xhtml#note"/);
    assert.match(book.chapters[0].htmlContent, /id="back"/);
    assert.doesNotMatch(book.chapters[0].htmlContent, /javascript:/);
  } finally { releaseBookUrls(book); }
});

test('补读正文引用的非 spine 脚注文档，并避免循环链接重复读取', async () => {
  const epub = await buildEpub({ items: [
    xhtmlItem('c1', 'Text/one.xhtml', 'OEBPS/Text/one.xhtml', '<h1>正文</h1><p><a href="../Notes/note.xhtml#note">脚注</a></p>'),
    xhtmlItem('notes', 'Notes/note.xhtml', 'OEBPS/Notes/note.xhtml', '<h2>注释</h2><p id="note"><a href="../Text/one.xhtml">返回</a>注释正文</p>', false)
  ] });
  const archive = await createJsZipEpubArchive(epub.bytes);
  const book = await parseEpubArchive(archive, { id: 'non-spine-notes' });
  try {
    assert.equal(book.chapters.length, 2);
    assert.equal(book.chapters[1].sourcePath, 'OEBPS/Notes/note.xhtml');
  } finally { releaseBookUrls(book); }
});

// ---- Phase 1：EPUB 样式提取、清洗与 Shadow HTML 管道测试 ----

test('sanitizeEpubCss 保留版权页、目录页、译注精排规则并重映射 html/body/:root', () => {
  const raw = `
    /* 版权页与目录样式 */
    :root { font-size: 16px; }
    html, body { margin: 0; padding: 0; }
    html body p { text-indent: 2em; }
    .body-text { text-indent: 0; }
    tbody tr { border-bottom: 1px solid #ccc; }
    .copyright-title { text-align: center; border-bottom: 1px solid #000; font-weight: bold; }
    .toc-title { text-align: center; border-bottom: 1px dotted #333; letter-spacing: 0.5em; }
    .toc-item a { display: block; text-indent: 0; margin: 0.3em 0; }
  `;
  const out = sanitizeEpubCss(raw);
  assert.match(out, /\.epub-doc\s*\{\s*font-size:\s*16px;\s*\}/);
  assert.match(out, /\.epub-doc p\s*\{\s*text-indent:\s*2em;\s*\}/);
  assert.match(out, /\.body-text\s*\{\s*text-indent:\s*0;\s*\}/);
  assert.match(out, /tbody tr\s*\{\s*border-bottom:\s*1px solid #ccc;\s*\}/);
  assert.match(out, /\.copyright-title\s*\{[^}]*border-bottom:\s*1px solid #000/);
  assert.match(out, /\.toc-title\s*\{[^}]*border-bottom:\s*1px dotted #333/);
  assert.match(out, /\.toc-item a\s*\{[^}]*display:\s*block/);
});

test('sanitizeEpubCss 剥离危险 @ 规则、外链 url()、固定定位、视口高度、!important 与 Shadow 逃逸选择器', () => {
  const raw = `
    @import url("https://example.invalid/track.css");
    @font-face { font-family: "Custom"; src: url("https://example.invalid/a.woff2"); }
    @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
    :host { background-color: red; }
    ::slotted(div) { color: red; }
    .overlay {
      position: fixed;
      z-index: 99999;
      background-image: url("https://example.invalid/bg.png");
      height: 100vh;
      width: 100vw;
      color: #111 !important;
      text-align: center !important;
    }
    @media print { .print-only { display: block; } }
    @media screen and (min-width: 400px) { .wide { margin-left: 1em; } }
  `;
  const out = sanitizeEpubCss(raw);
  assert.doesNotMatch(out, /@import|@font-face|@keyframes|example\.invalid/i);
  assert.doesNotMatch(out, /:host|::slotted/i);
  assert.doesNotMatch(out, /position\s*:|z-index\s*:|100vh|100vw|!important|print-only/i);
  assert.match(out, /\.overlay\s*\{\s*color:\s*#111;\s*text-align:\s*center;\s*\}/);
  assert.match(out, /@media screen and \(min-width: 400px\)\s*\{\s*:where\(\.epub-doc\) \.wide\s*\{\s*margin-left:\s*1em;\s*\}\s*\}/);
  assert.equal(sanitizeEpubCss(out), out);
  assert.match(sanitizeEpubCss('* { margin: 1em; }'), /^:where\(\.epub-doc\) \*/);
});

test('sanitizeInlineStyle 与 sanitizeShadowEpubHtml 保留安全样式且不影响默认轻 DOM 净化', () => {
  const cleanInline = sanitizeInlineStyle(
    'text-align: center !important; border-bottom: 1px solid #000; position: fixed; z-index: 99; height: 100vh;'
  );
  assert.equal(cleanInline, 'text-align: center; border-bottom: 1px solid #000');

  const html = '<div class="toc-list valid_1 bad!class" style="display: block; position: fixed; text-align: center;" onclick="noop()"><a class="toc-link" href="ch1.xhtml" style="color: #0066cc;">第一章</a></div>';
  const shadowOut = sanitizeShadowEpubHtml(html);
  assert.match(shadowOut, /class="toc-list valid_1"/);
  assert.doesNotMatch(shadowOut, /bad!class/);
  assert.match(shadowOut, /style="display: block; text-align: center"/);
  assert.match(shadowOut, /class="toc-link"/);
  assert.doesNotMatch(shadowOut, /position|onclick/i);

  const lightOut = sanitizeEpubHtml(html);
  assert.doesNotMatch(lightOut, /\bclass=|\bstyle=/i);
});

test('buildEpubBaseCss 与 buildEpubUserOverrideCss 生成有效基础与覆盖层样式', () => {
  const base = buildEpubBaseCss();
  assert.match(base, /:where\(\.epub-doc a,\s*\.epub-doc a:link,\s*\.epub-doc a:visited\)\s*\{[^}]*color:\s*var\(--reader-link-color,\s*var\(--md-primary,\s*currentColor\)\);[^}]*text-decoration:\s*none/);
  assert.doesNotMatch(base, /#0066cc/i);
  assert.match(base, /break-inside:\s*avoid/);

  const lightOverride = buildEpubUserOverrideCss({
    fontSize: 17,
    lineHeight: 1.65,
    fontFamily: '"PingFang SC", sans-serif',
    inkColor: '#2e2418',
    linkColor: '#7b4e9e',
    writingMode: 'vertical-rl',
    forceFontFamily: true
  });
  assert.match(lightOverride, /font-size:\s*17px/);
  assert.match(lightOverride, /writing-mode:\s*vertical-rl/);
  assert.match(lightOverride, /color:\s*#2e2418/);
  assert.match(lightOverride, /--reader-link-color:\s*#7b4e9e/);
  assert.match(lightOverride, /font-family:\s*"PingFang SC", sans-serif !important/);
  assert.doesNotMatch(lightOverride, /\.epub-doc p\b[^}]*color:/);
  assert.doesNotMatch(lightOverride, /\.epub-doc a\b/);

  const darkOverride = buildEpubUserOverrideCss({
    inkColor: '#e6e1e5',
    linkColor: '#d0bcff',
    darkSurface: true
  });
  assert.match(darkOverride, /\.epub-doc, \.epub-doc \*\s*\{[^}]*color:\s*#e6e1e5 !important/);
  assert.match(darkOverride, /\.epub-doc a, \.epub-doc a \*\s*\{[^}]*color:\s*var\(--reader-link-color,\s*var\(--md-primary,\s*currentColor\)\) !important/);
});

test('parseEpubArchive 提取去重外部 CSS、章内 <style> 与 shadowHtml，同时保持 htmlContent 兼容', async () => {
  const epub = await buildEpub({
    title: '永远在上',
    items: [
      {
        id: 'css',
        href: 'Styles/main.css',
        path: 'OEBPS/Styles/main.css',
        spine: false,
        mediaType: 'text/css',
        content: '@import url("https://example.invalid/x.css"); body { margin: 0; } .toc-title { text-align: center; border-bottom: 1px dotted #000; } .toc-item { display: block; text-indent: 0; position: fixed; }'
      },
      {
        id: 'toc',
        href: 'Text/toc.xhtml',
        path: 'OEBPS/Text/toc.xhtml',
        spine: true,
        mediaType: 'application/xhtml+xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Contents</title><link rel="stylesheet" type="text/css" href="../Styles/main.css"/><style>.local-only { letter-spacing: 0.4em; }</style></head><body><h1 class="toc-title local-only">目录</h1><div class="toc-list"><a class="toc-item" href="note.xhtml#n1" style="margin-bottom: 6px; position: fixed;">译注一</a></div></body></html>'
      },
      {
        id: 'note',
        href: 'Text/note.xhtml',
        path: 'OEBPS/Text/note.xhtml',
        spine: true,
        mediaType: 'application/xhtml+xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>未知</title><link rel="stylesheet" type="text/css" href="../Styles/main.css"/></head><body><p id="n1" class="footnote" style="text-indent: 0;">[1] 旋风栅栏。</p></body></html>'
      }
    ]
  });
  const book = await parseEpubArchive(await createJsZipEpubArchive(epub.bytes), { id: 'epub-css-e2e' });
  try {
    assert.equal(book.type, 'epub');
    assert.ok(book.epubStyleSheets && book.epubStyleSheets['OEBPS/Styles/main.css']);
    const mainCss = book.epubStyleSheets['OEBPS/Styles/main.css'];
    assert.match(mainCss, /\.epub-doc\s*\{\s*margin:\s*0;\s*\}/);
    assert.match(mainCss, /\.toc-title\s*\{\s*text-align:\s*center;\s*border-bottom:\s*1px dotted #000;\s*\}/);
    assert.match(mainCss, /\.toc-item\s*\{\s*display:\s*block;\s*text-indent:\s*0;\s*\}/);
    assert.doesNotMatch(mainCss, /@import|example\.invalid|position/i);

    assert.deepEqual(book.chapters[0].stylePaths, ['OEBPS/Styles/main.css']);
    assert.deepEqual(book.chapters[1].stylePaths, ['OEBPS/Styles/main.css']);
    assert.deepEqual(book.chapters[0].inlineStyles, [':where(.epub-doc) .local-only { letter-spacing: 0.4em; }']);
    assert.equal(book.chapters[1].inlineStyles, undefined);

    assert.match(book.chapters[0].shadowHtml, /class="toc-title local-only"/);
    assert.match(book.chapters[0].shadowHtml, /style="margin-bottom: 6px"/);
    assert.doesNotMatch(book.chapters[0].shadowHtml, /position:/);
    assert.match(book.chapters[1].shadowHtml, /class="footnote"/);
    assert.match(book.chapters[1].shadowHtml, /style="text-indent: 0"/);

    assert.doesNotMatch(book.chapters[0].htmlContent, /\bclass=|\bstyle=/i);
  } finally {
    releaseBookUrls(book);
  }
});

// ---- Phase 2：Shadow DOM + CSS Multi-column 分页与渲染引擎测试 ----

test('shouldUseEpubColumns 仅对具备 shadowHtml 的流式翻页 EPUB 生效', () => {
  const epubBook = { type: 'epub', format: 'epub', chapters: [{ shadowHtml: '<p>a</p>' }] };
  const legacyMock = { type: 'epub', format: 'epub', chapters: [{ htmlContent: '<p>a</p>' }] };
  const txtBook = { type: 'novel', format: 'txt', chapters: [{ htmlContent: '<p>a</p>' }] };
  const mangaBook = { type: 'manga', format: 'epub', chapters: [{ shadowHtml: '<img/>' }] };

  assert.equal(shouldUseEpubColumns(epubBook, { direction: 'ltr' }), true);
  assert.equal(shouldUseEpubColumns(epubBook, { direction: 'rtl' }), true);
  assert.equal(shouldUseEpubColumns(epubBook, { direction: 'ltr', followBookLayout: false }), false);
  assert.equal(shouldUseEpubShadow(epubBook, { direction: 'vertical', followBookLayout: true }), true);
  assert.equal(shouldUseEpubShadow(epubBook, { direction: 'vertical', followBookLayout: false }), false);
  assert.equal(shouldUseEpubColumns(epubBook, { direction: 'vertical' }), false);
  assert.equal(shouldUseEpubColumns({ ...epubBook, epubFixedLayout: true }, { direction: 'ltr' }), false);
  assert.equal(shouldUseEpubColumns(legacyMock, { direction: 'ltr' }), false);
  assert.equal(shouldUseEpubColumns(txtBook, { direction: 'ltr' }), false);
  assert.equal(shouldUseEpubColumns(mangaBook, { direction: 'ltr' }), false);
});

test('resolveEpubColumnGeometry 与 epubColumnTransform 正确计算横排与竖排跨栏位移', () => {
  const hGeo = resolveEpubColumnGeometry(500, 700, false, 40);
  assert.equal(hGeo.stride, 540);
  assert.equal(epubColumnTransform(0, hGeo), 'translate3d(0px, 0, 0)');
  assert.equal(epubColumnTransform(2, hGeo), 'translate3d(-1080px, 0, 0)');

  const vGeo = resolveEpubColumnGeometry(500, 700, true, 40);
  assert.equal(vGeo.stride, 740);
  assert.equal(epubColumnTransform(1, vGeo), 'translate3d(0, -740px, 0)');
});

test('createNovelPaginator 为流式 EPUB 自动分派多栏分页器，支持增量测页与 anchorIds 定位', async () => {
  const epub = await buildEpub({
    title: '多栏样本',
    items: [
      {
        id: 'css',
        href: 'Styles/main.css',
        path: 'OEBPS/Styles/main.css',
        spine: false,
        mediaType: 'text/css',
        content: '.toc-item { display: block; }'
      },
      {
        id: 'c1',
        href: 'Text/c1.xhtml',
        path: 'OEBPS/Text/c1.xhtml',
        spine: true,
        mediaType: 'application/xhtml+xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="../Styles/main.css"/></head><body><h1 id="top">目录</h1><a class="toc-item" href="c2.xhtml#note1">译注</a></body></html>'
      },
      {
        id: 'c2',
        href: 'Text/c2.xhtml',
        path: 'OEBPS/Text/c2.xhtml',
        spine: true,
        mediaType: 'application/xhtml+xml',
        content: '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" href="../Styles/main.css"/></head><body><p id="note1">[1] 旋风栅栏。</p></body></html>'
      }
    ]
  });
  const book = await parseEpubArchive(await createJsZipEpubArchive(epub.bytes), { id: 'epub-col-paginator' });
  const measurer = document.createElement('div');
  document.body.appendChild(measurer);
  try {
    const paginator = createNovelPaginator(book, { direction: 'ltr', spread: 2, fontSize: 16 }, measurer);
    assert.match(paginator.cacheKey, /^epub-col\|/);
    paginator.paginateChapter(0);
    const provisional = paginator.buildPages({ provisional: true });
    assert.equal(provisional.length, 2);
    assert.equal(provisional[0].type, 'epub-column');
    assert.equal(provisional[0].columnIndex, 0);
    assert.equal(provisional[1].provisional, true);

    paginator.paginateChapter(1);
    assert.equal(paginator.isComplete(), true);
    const finalPages = paginator.commitCache();
    assert.equal(finalPages.length, 2);
    assert.equal(findEpubLinkPage(finalPages, 1, 'note1'), 1);

    // 二次同配置创建直接命中缓存
    const cached = createEpubColumnPaginator(book, { direction: 'ltr', spread: 2, fontSize: 16 }, measurer);
    assert.equal(cached.complete, true);
    assert.equal(cached.pages.length, 2);
  } finally {
    measurer.remove();
    releaseBookUrls(book);
  }
});

test('ensureChapterImagesResolved 同步解析 htmlContent 与 shadowHtml 的插图路径', async () => {
  const longText = '这是一段足够长的正文，用于确保本书按小说 EPUB 解析而不是漫画。'.repeat(8);
  const epub = await buildEpub({
    title: '含图章节',
    items: [
      xhtmlItem('c1', 'Text/c1.xhtml', 'OEBPS/Text/c1.xhtml', `<p>${longText}</p><img class="hero" src="../Images/pic.jpg" alt="pic"/>`),
      imageItem('i1', 'Images/pic.jpg', 'OEBPS/Images/pic.jpg')
    ]
  });
  const book = await parseEpubArchive(await createJsZipEpubArchive(epub.bytes), { id: 'epub-shadow-img' });
  try {
    assert.match(book.chapters[0].shadowHtml, /data-zip-path="OEBPS\/Images\/pic\.jpg"/);
    await ensureChapterImagesResolved(book.chapters[0], book);
    assert.match(book.chapters[0].htmlContent, /src="blob:/);
    assert.match(book.chapters[0].shadowHtml, /src="blob:/);
    assert.match(book.chapters[0].shadowHtml, /class="hero"/);
    assert.doesNotMatch(book.chapters[0].shadowHtml, /data-zip-path/);
  } finally {
    for (const url of book.resourceUrls || []) URL.revokeObjectURL(url);
    releaseBookUrls(book);
  }
});

test('带有 UTF-8 BOM 与前导空白的 container / OPF / 章节 / CSS 在严格 XML 解析器下可正常导入', async () => {
  const withBom = (text) => new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode(text)]);
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip');
  zip.file('META-INF/container.xml', withBom(`<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`));
  zip.file('OEBPS/content.opf', withBom(`  \n<?xml version="1.0" encoding="utf-8"?>
<package version="2.0" unique-identifier="BookId" xmlns="http://www.idpf.org/2007/opf">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>BOM 测试书</dc:title>
    <dc:creator> 测试作者 </dc:creator>
  </metadata>
  <manifest>
    <item id="css" href="css/main.css" media-type="text/css"/>
    <item id="c1" href="Text/c1.xhtml" media-type="application/xhtml+xml"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
  </spine>
</package>`));
  const chapterBody = '这是带有 UTF-8 BOM 的正文段落，用来验证样式表和正文不会受前置字节影响。'.repeat(6);
  zip.file('OEBPS/css/main.css', withBom('p { text-indent: 2em; color: #333; }'));
  zip.file('OEBPS/Text/c1.xhtml', withBom(`<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><link rel="stylesheet" type="text/css" href="../css/main.css"/></head><body><h1>第一章</h1><p>${chapterBody}</p></body></html>`));

  const epubBytes = await zip.generateAsync({ type: 'uint8array' });
  const OriginalDOMParser = globalThis.DOMParser;
  class StrictXmlDOMParser extends OriginalDOMParser {
    parseFromString(str, type) {
      if (type === 'text/xml' && /^[\uFEFF\s]/.test(str)) {
        return super.parseFromString('<parsererror>XML declaration allowed only at the start of the document</parsererror>', 'text/xml');
      }
      return super.parseFromString(str, type);
    }
  }
  globalThis.DOMParser = StrictXmlDOMParser;

  let book = null;
  try {
    book = await parseEpubArchive(await createJsZipEpubArchive(epubBytes), { id: 'epub-bom-strict' });
    assert.equal(book.title, 'BOM 测试书');
    assert.equal(book.author, '测试作者');
    const metadata = await parseEpubArchive(await createJsZipEpubArchive(epubBytes), { id: 'epub-bom-meta', metadataOnly: true });
    assert.equal(metadata.author, '测试作者');
    releaseBookUrls(metadata);
    assert.equal(book.chapters.length, 1);
    assert.ok(book.epubStyleSheets['OEBPS/css/main.css']);
    assert.deepEqual(book.chapters[0].stylePaths, ['OEBPS/css/main.css']);
    assert.equal(book.chapters[0].htmlContent.includes('\uFEFF'), false);
    assert.equal(book.chapters[0].shadowHtml.includes('\uFEFF'), false);
  } finally {
    globalThis.DOMParser = OriginalDOMParser;
    if (book) releaseBookUrls(book);
  }
});

test('hasEpubShadowContent 与纵向滚动 Shadow DOM 样式挂载在无 viewport 下注入三层 CSS', () => {
  const epubBook = {
    type: 'novel',
    format: 'epub',
    epubStyleSheets: { 'Styles/main.css': '.epub-doc .poem { font-style: italic; }' },
    chapters: [{ title: '第一章', stylePaths: ['Styles/main.css'], shadowHtml: '<p class="poem">诗行</p>' }]
  };
  assert.equal(hasEpubShadowContent(epubBook), true);
  assert.equal(hasEpubShadowContent({ ...epubBook, epubFixedLayout: true }), false);
  assert.equal(hasEpubShadowContent({ type: 'manga', format: 'epub', chapters: [{ shadowHtml: '<img/>' }] }), false);
  assert.equal(hasEpubShadowContent({ type: 'novel', format: 'txt', chapters: [{ htmlContent: '<p>a</p>' }] }), false);

  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const docEl = mountEpubScrollChapterDom(shadow, epubBook.chapters[0].shadowHtml, 0);
  assert.equal(docEl.getAttribute('data-chapter-index'), '0');
  assert.equal(shadow.querySelector('.epub-viewport'), null);
  applyEpubScrollShadowStyles(shadow, epubBook, epubBook.chapters[0], {
    fontSize: 18,
    lineHeight: 1.7,
    writingMode: 'vertical-rl'
  });

  const layers = Array.from(shadow.querySelectorAll('style[data-epub-layer]'));
  assert.deepEqual(layers.map(node => node.getAttribute('data-epub-layer')), ['base', 'layout', 'book-0', 'user']);
  assert.match(layers[1].textContent, /max-height:\s*85dvh/);
  assert.match(layers[2].textContent, /\.poem/);
  assert.match(layers[3].textContent, /writing-mode:\s*horizontal-tb/);
});
