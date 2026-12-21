import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  splitLongParagraph,
  collectNovelBlocks,
  buildActivePages,
  createNovelPaginator,
  getNovelPaginationKey,
  ensureBookImagesResolved,
  releaseDistantPageUrls,
  releaseBookPageUrls,
  ensurePageUrlLoaded,
  decodeImgIntoElement
} from '../src/services/pagination.ts';
import { sanitizeEpubHtml, sanitizeShadowEpubHtml } from '../src/services/sanitize.ts';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.DOMParser = dom.window.DOMParser;
globalThis.Node = dom.window.Node;
globalThis.NodeFilter = dom.window.NodeFilter;

test('长段落中的 br 与行内标记可安全跨页拆分', () => {
  const prefix = '甲乙丙。🙂'.repeat(24);
  const suffix = '丁戊己。🙂'.repeat(24);
  const html = `<p><strong>${prefix}</strong><br><em>${suffix}</em></p>`;
  const maxHeight = 320;
  const measurer = document.createElement('div');

  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      const breakHeight = this.querySelectorAll('br').length * 40;
      return (this.textContent.length + breakHeight) * 10;
    }
  });

  const parts = splitLongParagraph(html, measurer, maxHeight);
  assert.ok(parts.length > 1, '超长段落应拆成多页');

  const roundTrip = document.createElement('div');
  let text = '';
  let breaks = 0;
  for (const part of parts) {
    roundTrip.innerHTML = part;
    text += roundTrip.textContent;
    breaks += roundTrip.querySelectorAll('br').length;
    assert.equal(roundTrip.firstElementChild.tagName, 'P');
    assert.ok(measurer.scrollHeight <= maxHeight, '每个分页片段都不应超过可用高度');
  }

  assert.equal(text, prefix + suffix);
  assert.equal(breaks, 1);
  assert.ok(parts.some(part => part.includes('<strong>')));
  assert.ok(parts.some(part => part.includes('<em>')));
});

test('段落末尾的 margin 不计入分页高度', () => {
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      // 模拟真实布局：scrollHeight 把最后一段的 margin-bottom 一并算进去。
      return this.textContent.length * 10 + 25;
    }
  });

  const originalGetRect = dom.window.Element.prototype.getBoundingClientRect;
  const originalGetStyle = window.getComputedStyle;
  dom.window.Element.prototype.getBoundingClientRect = function() {
    if (this === measurer) return { top: 0, bottom: 0, height: 0 };
    if (this.tagName === 'P' && measurer.contains(this)) {
      const height = this.textContent.length * 10;
      return { top: 0, bottom: height, height };
    }
    return { top: 0, bottom: 0, height: 0 };
  };
  window.getComputedStyle = element => (
    element.tagName === 'P' ? { lineHeight: '10px' } : originalGetStyle(element)
  );

  const text = '字'.repeat(100);
  try {
    // scrollHeight 是 1025，但正文实际只有 1000，不应该被拆成两页。
    assert.deepEqual(splitLongParagraph(`<p>${text}</p>`, measurer, 1000), [`<p>${text}</p>`]);
  } finally {
    dom.window.Element.prototype.getBoundingClientRect = originalGetRect;
    window.getComputedStyle = originalGetStyle;
  }
});

test('含不可拆分媒体时保留原始段落', () => {
  const html = '<p>正文<img src="cover.jpg" alt=""></p>';
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', { value: 1000 });
  assert.deepEqual(splitLongParagraph(html, measurer, 100), [html]);
});

test('含插图的 EPUB 章节容器会拆成独立 blocks', () => {
  const html = `
    <section>
      <h1>插图</h1>
      <figure><svg><image href="one.jpg"></image></svg></figure>
      <figure><svg><image href="two.jpg"></image></svg></figure>
      <p>正文段落</p>
    </section>
  `;
  const blocks = collectNovelBlocks(html);

  assert.deepEqual(blocks.map(block => block.type), ['h1', 'figure', 'figure', 'p']);
  assert.match(blocks[1].html, /one\.jpg/);
  assert.match(blocks[2].html, /two\.jpg/);
});

test('容器内混有直接文本时保留原容器，避免丢字', () => {
  const html = '<div>前置文字<figure><img src="one.jpg" alt=""></figure>后置文字</div>';
  const blocks = collectNovelBlocks(html);

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, 'div');
  assert.match(blocks[0].html, /前置文字/);
  assert.match(blocks[0].html, /后置文字/);
});

test('纯插图章节不生成空白章首页，插图独占一页', () => {
  const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const originalHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 710 });

  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      let total = 0;
      for (const child of this.children) {
        total += child.querySelector('svg, img') ? 600 : 80;
      }
      return total;
    }
  });
  const book = {
    type: 'novel',
    chapters: [
      {
        title: '封面',
        htmlContent: '<figure><svg viewBox="0 0 705 1000"><image href="cover.jpg"></image></svg></figure>'
      },
      {
        title: '插圖',
        htmlContent: '<section><h1>插圖</h1>'
          + '<p><img src="one.jpg" width="1443" height="2048" alt=""></p>'
          + '<p><img src="two.jpg" width="4096" height="2200" alt=""></p>'
          + '</section>'
      },
      { title: '序章', htmlContent: '<h1>序章</h1><p>正文开始。</p>' }
    ]
  };

  try {
    const pages = buildActivePages(book, { direction: 'ltr', spread: 1, fontSize: 18 }, measurer);

    // 封面 1 页 + 两张插图各 1 页 + 序章 1 页，没有标题空页。
    assert.equal(pages.length, 4);
    assert.match(pages[0].html, /cover\.jpg/);
    assert.match(pages[1].html, /one\.jpg/);
    assert.match(pages[2].html, /two\.jpg/);
    for (const page of pages.slice(0, 3)) {
      assert.doesNotMatch(page.html, /reader-chapter/);
    }
    // 书内自带的「插圖」标题块也一并省略，不再单独占一页。
    assert.doesNotMatch(pages[1].html, /<h1>/);
    // 有正文的章节仍保留章首页。
    assert.match(pages[3].html, /reader-chapter/);
    assert.match(pages[3].html, /正文开始/);
  } finally {
    if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
    if (originalHeight) Object.defineProperty(document.documentElement, 'clientHeight', originalHeight);
  }
});

test('并发章节复用同一张 EPUB 插图，不重复解包', async () => {
  let blobRequests = 0;
  const entry = {
    async async() {
      blobRequests++;
      await new Promise(resolve => setTimeout(resolve, 10));
      return new Blob(['image'], { type: 'image/jpeg' });
    }
  };
  const book = {
    zipContent: { file: path => path === 'images/shared.jpg' ? entry : null },
    chapters: Array.from({ length: 6 }, () => ({
      htmlContent: '<figure><img data-zip-path="images/shared.jpg" alt=""></figure>'
    }))
  };
  const originalCreateObjectURL = URL.createObjectURL;
  URL.createObjectURL = () => 'blob:shared-image';

  try {
    await ensureBookImagesResolved(book, 6);
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
  }

  assert.equal(blobRequests, 1);
  assert.equal(book.epubImageUrls.size, 1);
  assert.deepEqual(book.resourceUrls, ['blob:shared-image']);
  assert.ok(book.chapters.every(chapter => chapter.imagesResolved));
  assert.ok(book.chapters.every(chapter => chapter.htmlContent.includes('src="blob:shared-image"')));
});

test('解码后的 EPUB 插图写入天然宽高，保证分页测量稳定', async () => {
  const book = {
    zipContent: {
      file: () => ({
        async async() {
          return new Blob(['image'], { type: 'image/jpeg' });
        }
      })
    },
    chapters: [{
      htmlContent: '<figure><img data-zip-path="images/illustration.jpg" alt=""></figure>'
    }]
  };
  const originalCreateObjectURL = URL.createObjectURL;
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, 'Image');
  URL.createObjectURL = () => 'blob:sized-image';
  globalThis.Image = class {
    constructor() {
      this.naturalWidth = 800;
      this.naturalHeight = 1200;
    }
    async decode() {}
  };

  try {
    await ensureBookImagesResolved(book);
  } finally {
    URL.createObjectURL = originalCreateObjectURL;
    if (originalImage) Object.defineProperty(globalThis, 'Image', originalImage);
    else delete globalThis.Image;
  }

  assert.match(book.chapters[0].htmlContent, /width="800"/);
  assert.match(book.chapters[0].htmlContent, /height="1200"/);
});

test('排版变更会改变分页缓存键', () => {
  const base = { direction: 'ltr', spread: 2, fontSize: 18, fontFamily: 'song', lineHeight: 'normal', pageMargin: 'normal' };
  const key = layout => getNovelPaginationKey(layout);

  assert.notEqual(key({ ...base, lineHeight: 'loose' }), key(base));
  assert.notEqual(key({ ...base, fontFamily: 'kai' }), key(base));
  assert.notEqual(key({ ...base, pageMargin: 'wide' }), key(base));
  assert.notEqual(key({ ...base, fontSize: 20 }), key(base));
  assert.notEqual(key({ ...base, verticalText: true }), key(base));
  assert.notEqual(key({ ...base, followBookLayout: false }), key(base));
  assert.equal(key({ ...base }), key({ ...base }));
});

test('竖排按纸面宽度切列，增量与同步分页一致且正文顺序不变', () => {
  const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const originalHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 710 });
  const measurer = document.createElement('div');
  Object.defineProperties(measurer, {
    scrollWidth: { get() { return this.childNodes.length * 160; } },
    scrollHeight: { get() { return 1; } }
  });
  const book = { type: 'novel', chapters: [{ title: '第一章', htmlContent: '<p>甲</p><p>乙</p><p>丙</p><p>丁</p><p>戊</p>' }] };
  const layout = { direction: 'ltr', spread: 1, verticalText: true, fontSize: 18 };
  try {
    const paginator = createNovelPaginator(book, layout, measurer);
    assert.equal(measurer.style.writingMode, 'vertical-rl');
    assert.equal(measurer.style.height, '542px');
    assert.equal(measurer.style.width, '342px');
    paginator.paginateChapter(0);
    const pages = paginator.commitCache();
    const texts = pages.map(page => {
      const node = document.createElement('div');node.innerHTML = page.html;
      node.querySelector('.reader-chapter')?.remove();
      return node.textContent;
    });
    assert.deepEqual(texts, ['甲', '乙丙', '丁戊']);
    assert.deepEqual(buildActivePages(book, layout, measurer).map(page => page.html), pages.map(page => page.html));
    assert.deepEqual(pages.map(page => page.pageNumber), [1, 2, 3]);
  } finally {
    if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
    if (originalHeight) Object.defineProperty(document.documentElement, 'clientHeight', originalHeight);
  }
});

test('竖排长段落可跨页保留富文本和 emoji，纯文本快路径不切断代理对', () => {
  const originalGetStyle = globalThis.getComputedStyle;
  globalThis.getComputedStyle = () => ({ lineHeight: '18px' });
  const text = '甲🙂乙丙丁。'.repeat(30);
  try {
    for (const html of [`<p>${text}</p>`, `<p><strong>${text}</strong><br><em>结尾。</em></p>`]) {
      const measurer = document.createElement('div');
      measurer.style.writingMode = 'vertical-rl';
      Object.defineProperties(measurer, {
        scrollWidth: { get() { return this.textContent.length * 18 + this.querySelectorAll('br').length * 18; } },
        scrollHeight: { value: 99999 }
      });
      const parts = splitLongParagraph(html, measurer, 150);
      assert.ok(parts.length > 1);
      const content = parts.map(part => {
        const node = document.createElement('div');node.innerHTML = part;
        assert.equal(node.textContent.isWellFormed(), true);
        return node.textContent;
      }).join('');
      assert.equal(content, text + (html.includes('<em>') ? '结尾。' : ''));
      if (html.includes('<strong>')) assert.ok(parts.some(part => part.includes('<strong>')));
    }
  } finally {
    if (originalGetStyle === undefined) delete globalThis.getComputedStyle;
    else globalThis.getComputedStyle = originalGetStyle;
  }
});

test('增量测量分页保持段落顺序且不丢正文', () => {
  const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const originalHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 710 });

  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      return this.childNodes.length * 160;
    }
  });
  const book = {
    type: 'novel',
    chapters: [{
      title: '第一章',
      htmlContent: '<p>甲</p><p>乙</p><p>丙</p><p>丁</p><p>戊</p>'
    }]
  };

  try {
    const pages = buildActivePages(book, { direction: 'ltr', spread: 1, fontSize: 18 }, measurer);
    const texts = pages.map(page => {
      const node = document.createElement('div');
      node.innerHTML = page.html;
      // 章首页是分页时注入的独立块，这里只比较正文
      node.querySelector('.reader-chapter')?.remove();
      return node.textContent;
    });

    // 每屏 3 块（章首页 + 两个段落）：TOP_CHROME.compact = 84、BOTTOM_CHROME.compact = 60 时可用高度 542
    assert.deepEqual(texts, ['甲乙', '丙丁戊']);
    assert.deepEqual(pages.map(page => page.pageNumber), [1, 2]);
    // 章首页只注入到本章第一页，序号取标题里的「第一章」而不是书里的次序
    assert.match(pages[0].html, /reader-chapter/);
    assert.match(pages[0].html, /reader-chapter-num[^>]*>1</);
    assert.doesNotMatch(pages[1].html, /reader-chapter/);
  } finally {
    if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
    if (originalHeight) Object.defineProperty(document.documentElement, 'clientHeight', originalHeight);
  }
});

test('增量分页先测当前章，其余章用整章占位，补齐后与同步结果一致', () => {
  const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const originalHeight = Object.getOwnPropertyDescriptor(document.documentElement, 'clientHeight');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 710 });

  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      return this.childNodes.length * 160;
    }
  });
  const book = {
    type: 'novel',
    chapters: [
      { title: '第一章', htmlContent: '<p>甲</p><p>乙</p><p>丙</p>' },
      { title: '第二章', htmlContent: '<p>丁</p><p>戊</p>' },
      { title: '第三章', htmlContent: '<p>己</p><p>庚</p><p>辛</p>' }
    ]
  };

  try {
    const paginator = createNovelPaginator(book, { direction: 'ltr', spread: 1, fontSize: 18 }, measurer);
    paginator.paginateChapter(1);
    const partial = paginator.buildPages({ provisional: true });

    assert.deepEqual(partial.map(page => page.chapterIndex), [0, 1, 2]);
    assert.equal(partial[0].provisional, true);
    assert.equal(partial[1].provisional, undefined);
    assert.equal(partial[2].provisional, true);
    assert.deepEqual(partial.map(page => page.pageNumber), [1, 2, 3]);

    paginator.paginateChapter(0);
    paginator.paginateChapter(2);
    assert.equal(paginator.isComplete(), true);
    const complete = paginator.commitCache();
    const texts = complete.map(page => {
      const node = document.createElement('div');
      node.innerHTML = page.html;
      node.querySelector('.reader-chapter')?.remove();
      return node.textContent;
    });

    assert.deepEqual(texts, ['甲乙', '丙', '丁戊', '己庚', '辛']);
    assert.deepEqual(complete.map(page => page.pageNumber), [1, 2, 3, 4, 5]);
    assert.ok(complete.every(page => page.provisional === undefined));
    assert.equal(measurer.innerHTML, '');
  } finally {
    if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
    if (originalHeight) Object.defineProperty(document.documentElement, 'clientHeight', originalHeight);
  }
});

test('页图 URL 只保留阅读窗口，书封共用的首页不回收', () => {
  const pages = Array.from({ length: 10 }, (_, index) => ({
    zipEntry: { name: `page-${index}.jpg` },
    url: index === 0 ? 'blob:cover' : `blob:page-${index}`
  }));
  const book = { type: 'manga', cover: 'blob:cover', pageItems: pages };

  releaseDistantPageUrls(book, 5, 2);

  assert.equal(pages[0].url, 'blob:cover');
  assert.equal(pages[1].url, '');
  assert.equal(pages[2].url, '');
  assert.equal(pages[3].url, 'blob:page-3');
  assert.equal(pages[7].url, 'blob:page-7');
  assert.equal(pages[8].url, '');
  assert.equal(pages[9].url, '');

  releaseBookPageUrls(book);
  assert.equal(pages[0].url, 'blob:cover');
  assert.equal(pages[3].url, '');
  assert.equal(pages[7].url, '');
});

test('没有后备来源的纯 URL 页不会被回收', () => {
  const pages = [
    { url: 'data:image/svg+xml;utf8,page-1' },
    { url: 'data:image/svg+xml;utf8,page-2' }
  ];
  const book = { type: 'manga', cover: null, pageItems: pages };

  releaseDistantPageUrls(book, 0, 0);
  releaseBookPageUrls(book);

  assert.equal(pages[0].url, 'data:image/svg+xml;utf8,page-1');
  assert.equal(pages[1].url, 'data:image/svg+xml;utf8,page-2');
});

test('大部漫画只检查已载入的页图 URL，回收后可再次加载', async () => {
  const file = new Blob(['page']);
  const items = Array.from({ length: 13000 }, () => ({ file, url: '' }));
  let reads = 0;
  const pageItems = new Proxy(items, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
      return Reflect.get(target, key, receiver);
    }
  });
  const book = { type: 'manga', pageItems };
  buildActivePages(book, {}, null);
  const old = await ensurePageUrlLoaded(items[2]);
  const current = await ensurePageUrlLoaded(items[9500]);
  reads = 0;
  releaseDistantPageUrls(book, 9500);
  assert.equal(reads, 1);
  assert.equal(items[2].url, '');
  assert.equal(items[9500].url, current);
  assert.notEqual(await ensurePageUrlLoaded(items[2]), old);
  releaseBookPageUrls(book);
  assert.equal(items[2].url, '');
  assert.equal(items[9500].url, '');
});

test('原生页优先返回 asset URL，不走字节拷贝', async () => {
  const calls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        calls.push([command, args]);
        return { path: '/data/cache/00001.webp', mime: 'image/webp', width: 1200, height: 1800 };
      },
      convertFileSrc: filePath => `http://asset.localhost/${encodeURIComponent(filePath)}`
    }
  };
  const page = { nativeArchiveId: 'book-1', nativeIndex: 1 };

  try {
    const url = await ensurePageUrlLoaded(page);
    assert.equal(url, 'http://asset.localhost/%2Fdata%2Fcache%2F00001.webp');
    assert.equal(page.urlIsAsset, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], 'extract');
  } finally {
    delete window.__TAURI__;
  }
});

test('原生页触发限额时停止读取，不再通过 Blob 通道重复提取', async t => {
  const original = window.__TAURI__;
  const calls = [];
  window.__TAURI__ = {
    core: {
      invoke: async command => {
        calls.push(command);
        throw 'NATIVE_LIMIT_EXCEEDED: 单页图片过大';
      },
      convertFileSrc: () => 'http://asset.localhost/page'
    }
  };
  t.after(() => { window.__TAURI__ = original; });
  const item = { nativeArchiveId: 'book-1', nativeIndex: 1 };
  assert.equal(await ensurePageUrlLoaded(item), '');
  assert.deepEqual(calls, ['extract']);
  assert.equal(item.nativeAssetUnavailable, undefined);
});

test('asset 图片解码失败时清掉 URL，交给 Blob 通道重试', async () => {
  const img = document.createElement('img');
  img.decode = () => Promise.reject(new Error('decode failed'));
  Object.defineProperty(img, 'naturalWidth', { value: 0 });
  const page = {
    nativeArchiveId: 'book-1',
    nativeIndex: 1,
    url: 'http://asset.localhost/page',
    urlIsAsset: true
  };

  const ok = await decodeImgIntoElement(img, page.url, page);

  assert.equal(ok, false);
  assert.equal(page.url, '');
  assert.equal(page.urlIsAsset, false);
});

test('条漫临时读取失败时保留已解码的图片，不清掉页面高度', async () => {
  const img = document.createElement('img');
  img.setAttribute('src', 'blob:already-loaded');

  const ok = await decodeImgIntoElement(img, '', null, { preserveSrcOnEmpty: true });

  assert.equal(ok, false);
  assert.equal(img.getAttribute('src'), 'blob:already-loaded');
});

test('复用槽位遇到空 URL 时仍清掉上一页的图片', async () => {
  const img = document.createElement('img');
  img.setAttribute('src', 'blob:previous-page');

  const ok = await decodeImgIntoElement(img, '', null);

  assert.equal(ok, false);
  assert.equal(img.hasAttribute('src'), false);
});

test('单页 asset 解码失败不会让整本书立刻退回 Blob', async () => {
  window.__TAURI__ = {
    core: {
      invoke: async () => ({ path: '/data/cache/00002.webp', mime: 'image/webp' }),
      convertFileSrc: filePath => `http://asset.localhost/${encodeURIComponent(filePath)}`
    }
  };
  const page = { nativeArchiveId: 'book-1', nativeIndex: 2 };

  try {
    const url = await ensurePageUrlLoaded(page);
    assert.equal(url, 'http://asset.localhost/%2Fdata%2Fcache%2F00002.webp');
    assert.equal(page.urlIsAsset, true);
  } finally {
    delete window.__TAURI__;
  }
});

test('回收原生页 URL 后允许下次重新尝试 asset', () => {
  const pages = [{
    nativeArchiveId: 'book-1',
    nativeIndex: 3,
    url: 'blob:page-3',
    urlIsAsset: false,
    nativeAssetUnavailable: true
  }];
  const book = { type: 'manga', cover: null, pageItems: pages };

  releaseDistantPageUrls(book, 8, 1);

  assert.equal(pages[0].url, '');
  assert.equal(pages[0].nativeAssetUnavailable, false);
});

test('同一压缩包页并发取 URL 只创建一次 Blob URL', async () => {
  const created = [];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => {
    const url = `blob:race-${created.length + 1}`;
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = () => {};

  const blob = { size: 32, type: 'image/jpeg' };
  const page = { zipEntry: { async: () => Promise.resolve(blob) }, url: null };

  try {
    // 预载与翻页可能在同一个 tick 里同时命中同一页
    const [first, second] = await Promise.all([
      ensurePageUrlLoaded(page),
      ensurePageUrlLoaded(page)
    ]);

    assert.equal(created.length, 1, '并发取同一页只应创建一次 Blob URL');
    assert.equal(first, second);
    assert.equal(page.url, first);
  } finally {
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

test('章节容器锚点与长段落锚点跨页后仍能定位', () => {
  const blocks = collectNovelBlocks('<section id="chapter"><div id="part"><p id="para">' + '正文'.repeat(100) + '</p></div></section>');
  assert.equal(blocks.length, 1);
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', { get() { return this.textContent.length * 10; } });
  const parts = splitLongParagraph(blocks[0].html, measurer, 100);
  assert.ok(parts.length > 1);
  for (const id of ['chapter', 'part', 'para']) {
    assert.ok(parts[0].includes(`id="${id}"`));
    assert.equal(parts.slice(1).some(part => part.includes(`id="${id}"`)), false);
  }
});

test('同一本书切换字号或行距后切回，命中多套排版 LRU 缓存无需重新分页', () => {
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', { get() { return this.childNodes.length * 160; } });
  const book = {
    type: 'novel',
    chapters: [{ title: '第一章', htmlContent: '<p>甲</p><p>乙</p><p>丙</p><p>丁</p>' }]
  };
  const normal = { direction: 'ltr', spread: 1, fontSize: 18, lineHeight: 'normal', pageMargin: 'normal', fontFamily: 'song' };
  const loose = { ...normal, lineHeight: 'loose' };

  const first = createNovelPaginator(book, normal, measurer);
  assert.equal(first.complete, false);
  first.paginateChapter(0);
  const normalPages = first.commitCache();

  const second = createNovelPaginator(book, loose, measurer);
  assert.equal(second.complete, false);
  second.paginateChapter(0);
  second.commitCache();

  const backToNormal = createNovelPaginator(book, normal, measurer);
  assert.equal(backToNormal.complete, true);
  assert.equal(backToNormal.pages, normalPages);

  for (const fontSize of [14, 16, 20, 22, 24]) {
    const paginator = createNovelPaginator(book, { ...normal, fontSize }, measurer);
    paginator.paginateChapter(0);
    paginator.commitCache();
  }
  assert.equal(createNovelPaginator(book, loose, measurer).complete, false);
  assert.equal(createNovelPaginator(book, normal, measurer).complete, true);
});

test('旧章节的分页任务完成时不能覆盖替换后的缓存', () => {
  const measurer = document.createElement('div');
  const book = { type: 'novel', chapters: [{ title: '旧章节', htmlContent: '<p>甲</p>' }] };
  const layout = { direction: 'ltr', spread: 1, fontSize: 18 };
  const stale = createNovelPaginator(book, layout, measurer);
  book.chapters = [{ title: '新章节', htmlContent: '<p>乙</p>' }];
  const fresh = createNovelPaginator(book, layout, measurer);
  fresh.paginateChapter(0);
  const freshPages = fresh.commitCache();
  stale.paginateChapter(0);
  stale.commitCache();
  assert.equal(createNovelPaginator(book, layout, measurer).pages, freshPages);
});

test('sanitizeEpubHtml 与 collectNovelBlocks 会将并排目录链接拆为独立块级节点', () => {
  const cases = [
    {
      name: '纯 div 内并排链接',
      html: '<div>目录</div><div><a href="1">版权信息</a><a href="2">永远在上</a><a href="3">译后记</a></div>',
      expectedTypes: ['div', 'div', 'div', 'div'],
      expectedTexts: ['目录', '版权信息', '永远在上', '译后记']
    },
    {
      name: '标题块与裸链接兄弟',
      html: '<div><div>目录</div><a href="1">版权信息</a><a href="2">永远在上</a></div>',
      expectedTypes: ['div', 'div', 'div'],
      expectedTexts: ['目录', '版权信息', '永远在上']
    },
    {
      name: 'br 后并排链接',
      html: '<div>目录<br><a href="1">版权信息</a><a href="2">永远在上</a></div>',
      expectedTypes: ['div', 'div', 'div'],
      expectedTexts: ['目录', '版权信息', '永远在上']
    },
    {
      name: 'p 内并排链接且不产生 p>div 非法嵌套',
      html: '<p id="toc"><a href="1">版权信息</a><a href="2">永远在上</a></p>',
      expectedTypes: ['div', 'div'],
      expectedTexts: ['版权信息', '永远在上']
    },
    {
      name: 'span 包装并排链接、nav 目录与 Sigil 嵌套目录',
      html: '<nav><a href="1">版权信息</a><span><a href="2">永远在上</a></span></nav><div class="sgc-toc-level-1"><a href="3">哲学与自然之镜</a><div class="sgc-toc-level-2"><a href="4">子节</a></div></div>',
      expectedTypes: ['div', 'div', 'div', 'div'],
      expectedTexts: ['版权信息', '永远在上', '哲学与自然之镜', '子节']
    }
  ];

  for (const item of cases) {
    const sanitized = sanitizeEpubHtml(item.html);
    assert.equal(/<p\b[^>]*>[\s\S]*?<div\b/i.test(sanitized), false, `${item.name} 不应产生 p 内嵌套 div`);
    if (item.html.includes('id="toc"')) {
      assert.ok(sanitized.includes('id="toc"'), `${item.name} 应保留 id="toc"`);
    }
    for (const blocks of [collectNovelBlocks(sanitized), collectNovelBlocks(item.html)]) {
      assert.deepEqual(blocks.map(block => block.type), item.expectedTypes, item.name);
      assert.deepEqual(blocks.map(block => block.text), item.expectedTexts, item.name);
      assert.equal(blocks.some(block => block.type === 'a'), false, `${item.name} 不应输出裸行内 a 块`);
    }
  }
});

test('行内链接列表规范化不误伤正文行内链接、脚注上标、锚点与 Shadow DOM 原书结构', () => {
  const proseHtml = '<p>参见<a href="1">第一章</a>和<a href="2">第二章</a>。</p>';
  const proseSanitized = sanitizeEpubHtml(proseHtml);
  assert.equal(proseSanitized, proseHtml);
  const proseBlocks = collectNovelBlocks(proseSanitized);
  assert.equal(proseBlocks.length, 1);
  assert.equal(proseBlocks[0].type, 'p');

  const footnoteHtml = '<p>正文<sup><a href="#n1">1</a></sup><sup><a href="#n2">2</a></sup></p>';
  const footnoteSanitized = sanitizeEpubHtml(footnoteHtml);
  assert.equal(footnoteSanitized, footnoteHtml);
  const supOnlyHtml = '<p><sup><a href="#n1">1</a></sup><sup><a href="#n2">2</a></sup></p>';
  assert.equal(sanitizeEpubHtml(supOnlyHtml), supOnlyHtml);

  const anchorHtml = '<div><a id="anchor-top"></a><a href="1">第一章</a><a id="anchor-mid"></a><a href="2">第二章</a><a id="anchor-end"></a></div>';
  const anchorSanitized = sanitizeEpubHtml(anchorHtml);
  for (const id of ['anchor-top', 'anchor-mid', 'anchor-end']) {
    assert.ok(anchorSanitized.includes(`id="${id}"`), `应保留空锚点 ${id}`);
  }
  const anchorBlocks = collectNovelBlocks(anchorSanitized);
  assert.equal(anchorBlocks.length, 2);

  const rawToc = '<div class="toc"><a class="item" href="1" style="display:block">第一章</a><a class="item" href="2" style="display:block">第二章</a></div>';
  const shadowOut = sanitizeShadowEpubHtml(rawToc);
  assert.equal((shadowOut.match(/<div\b/gi) || []).length, 1, 'Shadow DOM 保留原书样式时不应重写目录结构');
});

test('img.decode() 悬挂但图已加载完成时可解码并回填宽高', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const img = document.createElement('img');
  img.decode = () => new Promise(() => {});
  Object.defineProperties(img, {
    complete: { value: true },
    naturalWidth: { value: 800 },
    naturalHeight: { value: 1200 }
  });
  const page = {};

  const result = decodeImgIntoElement(img, 'blob:already-decoded', page);
  t.mock.timers.tick(2000);

  assert.equal(await result, true);
  assert.equal(page.imageWidth, 800);
  assert.equal(page.imageHeight, 1200);
});

test('首张页图加载超过 2 秒时继续等待，也可通过迟到的 load 事件结束悬挂的解码', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const img = document.createElement('img');
  img.decode = () => new Promise(() => {});
  let loaded = false;
  Object.defineProperties(img, {
    complete: { get: () => loaded },
    naturalWidth: { get: () => loaded ? 800 : 0 },
    naturalHeight: { get: () => loaded ? 1200 : 0 }
  });
  let openingResult;
  let retryResult;
  const page = {};
  const url = 'blob:slow-page';
  const opening = decodeImgIntoElement(img, url, page, { requireDecode: true }).then(ok => { openingResult = ok; });
  const retry = decodeImgIntoElement(img, url, page).then(ok => { retryResult = ok; });

  t.mock.timers.tick(2600);
  await Promise.resolve();
  assert.equal(openingResult, undefined);
  assert.equal(retryResult, undefined, '仍在加载的同一张图也要等待');

  loaded = true;
  img.dispatchEvent(new window.Event('load'));
  await Promise.all([opening, retry]);
  assert.equal(openingResult, true);
  assert.equal(retryResult, true);
  assert.equal(page.imageWidth, 800);
  assert.equal(page.imageHeight, 1200);
});

test('页图一直未加载时有等待上限，单次超时不降级原生 asset', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const img = document.createElement('img');
  img.decode = () => new Promise(() => {});
  Object.defineProperty(img, 'complete', { value: false });
  const page = { url: 'asset://localhost/slow', urlIsAsset: true };

  const result = decodeImgIntoElement(img, page.url, page);
  t.mock.timers.tick(2000);
  t.mock.timers.tick(13000);

  assert.equal(await result, false);
  assert.equal(page.urlIsAsset, true);
  assert.equal(page.url, 'asset://localhost/slow');
});

test('关闭阅读会话时立即停止等待仍在加载的页图', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const img = document.createElement('img');
  img.decode = () => new Promise(() => {});
  Object.defineProperty(img, 'complete', { value: false });
  const controller = new AbortController();

  const result = decodeImgIntoElement(img, 'blob:slow', { signal: controller.signal });
  t.mock.timers.tick(2000);
  controller.abort();

  assert.equal(await result, false);
});

test('超长表格可按行安全跨页拆分，续页复现表头且不切断 rowspan 行组', () => {
  const html = `
    <table id="regex-table">
      <colgroup><col span="3"></colgroup>
      <thead><tr><th>字符类转义</th><th>类名表达式</th><th>含义</th></tr></thead>
      <tbody>
        <tr><td>d</td><td>[[:digit:]]</td><td>数字</td></tr>
        <tr><td>D</td><td>[^[:digit:]]</td><td>非数字</td></tr>
        <tr><td rowspan="2">s/S</td><td>[[:space:]]</td><td>空白字符</td></tr>
        <tr><td>[^[:space:]]</td><td>非空白字符</td></tr>
        <tr><td>w</td><td>[_[:alnum:]]</td><td>字母数字</td></tr>
        <tr><td>W</td><td>[^_[:alnum:]]</td><td>非字母数字</td></tr>
      </tbody>
    </table>
  `;
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      // 表头 40px，每个数据行 60px
      const thRows = this.querySelectorAll('thead tr').length;
      const tbRows = this.querySelectorAll('tbody tr').length;
      return thRows * 40 + tbRows * 60;
    }
  });

  // maxHeight = 200：表头(40) + 2行(120) = 160 <= 200，3行(220)超限
  const parts = splitLongParagraph(html, measurer, 200);
  assert.equal(parts.length, 3, '6 行表格应拆成 3 页（每页表头 + 2 行，且不切断 rowspan=2）');

  const parsed = parts.map(part => {
    const box = document.createElement('div');
    box.innerHTML = part;
    return box.firstElementChild;
  });

  assert.equal(parsed[0].id, 'regex-table');
  assert.equal(parsed[1].hasAttribute('id'), false);
  assert.equal(parsed[2].hasAttribute('id'), false);

  for (const table of parsed) {
    assert.equal(table.tagName, 'TABLE');
    assert.ok(table.querySelector('colgroup col[span="3"]'));
    assert.equal(table.querySelectorAll('thead tr').length, 1, '续页应保留表头');
  }
  assert.equal(parsed[0].querySelectorAll('tbody tr').length, 2);
  assert.equal(parsed[1].querySelectorAll('tbody tr').length, 2);
  assert.ok(parsed[1].innerHTML.includes('rowspan="2"'), 'rowspan 行组应完整留在同一页');
  assert.equal(parsed[2].querySelectorAll('tbody tr').length, 2);
  assert.ok(parsed[2].textContent.includes('非字母数字'));
});

test('超长 pre 代码块可跨页拆分且续页开头不产生多余空行', () => {
  const lines = Array.from({ length: 12 }, (_, i) => `int line_${i + 1} = ${i + 1};`);
  const html = `<pre id="code-block"><code>${lines.join('\n')}</code></pre>`;
  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      const text = this.textContent || '';
      const lineCount = text ? text.split('\n').length : 0;
      return lineCount * 30;
    }
  });

  const parts = splitLongParagraph(html, measurer, 120);
  assert.ok(parts.length >= 3, '12 行代码块按每页 4 行应拆成至少 3 页');

  const extractedLines = [];
  parts.forEach((part, idx) => {
    const box = document.createElement('div');
    box.innerHTML = part;
    const pre = box.firstElementChild;
    assert.equal(pre.tagName, 'PRE');
    if (idx === 0) assert.equal(pre.id, 'code-block');
    else assert.equal(pre.hasAttribute('id'), false);
    const text = pre.textContent || '';
    if (idx > 0) {
      assert.equal(text.startsWith('\n'), false, `第 ${idx + 1} 页代码块开头不应出现多余换行`);
    }
    extractedLines.push(...text.split('\n').filter(Boolean));
  });

  assert.deepEqual(extractedLines, lines);
});

test('旧式 CHM 用 center 或 font 包裹整章块级段落时可正确拆分为独立分页块', () => {
  const html = `
    <center id="ch7">
      <font color="red" size="5">第七回 各施手段相争斗</font>
      <hr>
      <font size="3">
        <p>第一段正文。</p>
        <p>第二段正文。</p>
      </font>
    </center>
  `;
  const blocks = collectNovelBlocks(html);
  assert.deepEqual(blocks.map(b => b.type), ['p', 'hr', 'p', 'p']);
  assert.ok(blocks[0].html.includes('align="center"'), 'center 内直属行内标题应保持居中');
  assert.ok(blocks[0].html.includes('id="ch7"'), '拆解 center 后应保留原锚点 id');
  assert.equal(blocks[2].text, '第一段正文。');
  assert.equal(blocks[3].text, '第二段正文。');

  // 验证 measurer 同步下发 --reader-font-size 等全部正文 CSS 变量，避免大字号章首页高度测偏
  const measurer = document.createElement('div');
  const book = { type: 'novel', chapters: [{ title: '第七回', htmlContent: html }] };
  createNovelPaginator(book, { direction: 'ltr', spread: 2, fontSize: 24, lineHeight: 'loose' }, measurer);
  assert.equal(measurer.style.getPropertyValue('--reader-font-size'), '24px');
  assert.equal(measurer.style.getPropertyValue('--reader-line-height'), '1.95');
});

test('collectNovelBlocks 与 splitLongParagraph 将短脚注角标作为不可跨页拆分原子', () => {
  const html = '<p>前文内容甲乙丙丁戊己，尊称张氏<sup><a href="#fn108">[108]</a></sup>，后续正文继续。</p>';
  const blocks = collectNovelBlocks(html);
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].html, /data-homura-note-anchor="true"/);

  const measurer = document.createElement('div');
  Object.defineProperty(measurer, 'scrollHeight', {
    get() {
      return this.textContent.length * 10;
    }
  });
  Object.defineProperty(measurer, 'lastElementChild', {
    get() {
      return null;
    }
  });

  // 设 maxHeight=150（15 字符）：前文 14 字为 “前文内容甲乙丙丁戊己，尊称张”，第 15-20 字为 “氏[108]”
  const parts = splitLongParagraph(blocks[0].html, measurer, 150);
  assert.ok(parts.length >= 2);
  const holder = document.createElement('div');
  holder.innerHTML = parts.join('');
  assert.equal(holder.textContent, '前文内容甲乙丙丁戊己，尊称张氏[108]，后续正文继续。');
  for (const part of parts) {
    const box = document.createElement('div');
    box.innerHTML = part;
    const text = box.textContent || '';
    if (text.includes('氏') || text.includes('[108]')) {
      assert.ok(text.includes('氏[108]'), `分片不应拆开“氏”与“[108]”：${text}`);
      assert.ok(box.querySelector('[data-homura-note-anchor="true"]'), '完整角标包裹应保留在同一分片内');
    }
  }
});
