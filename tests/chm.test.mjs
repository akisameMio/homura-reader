import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { resolveEpubLink } from '../src/services/epubLinks.ts';
import { applyManagedNovel, buildManagedNovel } from '../src/services/managedBook.ts';
import { applyRestoredProgress } from '../src/services/progress.ts';

const { window: jsdomWindow } = new JSDOM('');
globalThis.DOMParser = jsdomWindow.DOMParser;
globalThis.NodeFilter = jsdomWindow.NodeFilter;

let mockInvoke = async () => null;

globalThis.window = {
  __TAURI__: {
    core: {
      invoke: (command, args) => mockInvoke(command, args)
    }
  }
};

const {
  decodeHtmlEntities,
  extractHomeHtmlLinks,
  normalizeChmPath,
  parseChmHhc,
  planChmChapters,
  stripHtmlTags
} = await import('../src/services/chmHhc.ts');

const {
  base64ToUint8Array,
  canUseNativeChm,
  clearAllNativeChm,
  clearNativeChmBook,
  closeNativeChm,
  openNativeChm,
  readNativeChmBinary,
  readNativeChmTextBatch
} = await import('../src/services/nativeChm.ts');

const {
  CHM_EAGER_MAX_CHAPTERS,
  CHM_EAGER_MAX_HTML_BYTES,
  CHM_TEXT_BATCH_SIZE,
  hydrateChmChapterWindow,
  makeChmId,
  parseChmFileLazy,
  parseChmNativeArchive,
  sanitizeChmHtml
} = await import('../src/services/chmParser.ts');

// ---- 1. 路径归一化测试 ----

test('normalizeChmPath 去除 ms-its/its/mk 前缀、反斜杠并做根目录 .. 钳位', () => {
  assert.deepEqual(
    normalizeChmPath('ms-its:book.chm::/htmlhelp/About_Doc.html#top?v=1'),
    { path: 'htmlhelp/About_Doc.html', fragment: 'top?v=1' }
  );
  assert.deepEqual(
    normalizeChmPath('ms-its:book.chm::/html/ch1.htm?foo=bar#sec2'),
    { path: 'html/ch1.htm', fragment: 'sec2' }
  );
  assert.deepEqual(
    normalizeChmPath('its:archive.chm::\\docs\\intro.htm'),
    { path: 'docs/intro.htm', fragment: '' }
  );
  assert.deepEqual(
    normalizeChmPath('mk:@MSITStore:C:\\books\\test.chm::/a/b/../c.htm#p1'),
    { path: 'a/c.htm', fragment: 'p1' }
  );
  // 真实样本 bibles_big5.chm：根目录下的 ../B01C001.htm 钳位为 B01C001.htm
  assert.deepEqual(
    normalizeChmPath('../B01C001.htm', 'index.hhc'),
    { path: 'B01C001.htm', fragment: '' }
  );
  assert.deepEqual(
    normalizeChmPath('..\\..\\sub\\page.htm', 'a/index.htm'),
    { path: 'sub/page.htm', fragment: '' }
  );
  assert.deepEqual(
    normalizeChmPath('./ch2.htm#s1', 'chapters/ch1.htm'),
    { path: 'chapters/ch2.htm', fragment: 's1' }
  );
  assert.deepEqual(
    normalizeChmPath('#local-sec', 'chapters/ch1.htm'),
    { path: 'chapters/ch1.htm', fragment: 'local-sec' }
  );
});

test('normalizeChmPath 拒绝外部协议与空路径', () => {
  for (const bad of [
    '',
    '   ',
    'http://example.com/a.htm',
    'https://example.com/a.htm',
    'javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'mailto:user@example.com',
    'tel:+1234567',
    '//evil.example/a.htm',
    '#only-anchor-no-base'
  ]) {
    assert.equal(normalizeChmPath(bad), null, `应拒绝路径: ${bad}`);
  }
});

// ---- 2. HHC 解析测试 ----

test('parseChmHhc 支持多层 ul 嵌套、数字/命名实体、无闭合 object 与大小写属性', () => {
  const htmlPathMap = new Map([
    ['dir/b01c001.htm', 'Dir/B01C001.htm'],
    ['dir/ch2.htm', 'Dir/Ch2.htm'],
    ['sub/leaf.htm', 'Sub/Leaf.htm']
  ]);

  const hhc = `
  <!DOCTYPE HTML PUBLIC "-//IETF//DTD HTML//EN">
  <HTML><BODY>
  <!-- <OBJECT type="text/sitemap"><param name="Name" value="Commented"></OBJECT> -->
  <OBJECT type="text/site properties">
    <param name="ImageType" value="Folder">
  </OBJECT>
  <UL>
    <LI><OBJECT type="text/sitemap">
      <PARAM NAME="Name" VALUE="第一部分 &amp; &lt;卷一&gt;">
    </OBJECT>
    <UL>
      <LI><OBJECT TYPE='TEXT/SITEMAP'>
        <param name='name' value='&#21644;&#x548c; &quot;创世记&quot;'>
        <param name='Local' value='../Dir\\B01C001.htm#v1'>
      <LI><OBJECT type="text/sitemap">
        <param name="Name" value="无闭合标签 -> 下章">
        <param name="Local" value="ms-its:book.chm::/dir/ch2.htm">
      <UL>
        <LI><OBJECT type="text/sitemap">
          <param name="Name" value="三级子节点">
          <param name="Local" value="Sub/Leaf.htm">
        </OBJECT>
      </UL>
    </UL>
    <LI><OBJECT type="text/sitemap">
      <param name="Name" value="空分组">
    </OBJECT>
  </UL>
  </BODY></HTML>`;

  const items = parseChmHhc(hhc, 'toc.hhc', htmlPathMap);
  assert.deepEqual(items, [
    { title: '第一部分 & <卷一>', depth: 0, path: null },
    { title: '和和 "创世记"', depth: 1, path: 'Dir/B01C001.htm', fragment: 'v1' },
    { title: '无闭合标签 -> 下章', depth: 1, path: 'Dir/Ch2.htm' },
    { title: '三级子节点', depth: 2, path: 'Sub/Leaf.htm' },
    { title: '空分组', depth: 0, path: null }
  ]);
  assert.equal(decodeHtmlEntities('A &amp; &#21644;&#x548c;'), 'A & 和和');
  assert.equal(decodeHtmlEntities('&#21644; &#x548c;'), '和 和');
});

// ---- 3. 首页链接提取与三层章节规划 ----

test('planChmChapters 完整 .hhc 型：保持层级与去重，纯分组节点继承首个有效子节点索引，剩余 HTML 自然序追加', () => {
  const htmlPathMap = new Map([
    ['ch1.htm', 'ch1.htm'],
    ['ch2.htm', 'ch2.htm'],
    ['ch10.htm', 'ch10.htm']
  ]);
  const hhcItems = parseChmHhc(`
    <UL>
      <LI><OBJECT type="text/sitemap"><param name="Name" value="卷一"></OBJECT>
      <UL>
        <LI><OBJECT type="text/sitemap"><param name="Name" value="子分组"></OBJECT>
        <UL>
          <LI><OBJECT type="text/sitemap"><param name="Name" value="第一章 第一节"><param name="Local" value="ch1.htm#s1"></OBJECT>
          <LI><OBJECT type="text/sitemap"><param name="Name" value="第一章 第二节"><param name="Local" value="ch1.htm#s2"></OBJECT>
        </UL>
      </UL>
      <LI><OBJECT type="text/sitemap"><param name="Name" value="空尾部"></OBJECT>
    </UL>
  `, '', htmlPathMap);

  const plan = planChmChapters({
    hhcItems,
    htmlEntries: [
      { path: 'ch10.htm', size: 100 },
      { path: 'ch2.htm', size: 100 },
      { path: 'ch1.htm', size: 100 }
    ]
  });

  // 1/3 = 33.3% >= 20%，不触发首页链接层；ch10 与 ch2 按自然序追加在 ch1 之后
  assert.deepEqual(
    plan.chapters.map((c) => c.path),
    ['ch1.htm', 'ch2.htm', 'ch10.htm']
  );
  assert.deepEqual(plan.outline, [
    { title: '卷一', depth: 0, chapterIndex: 0, fragment: 's1' },
    { title: '子分组', depth: 1, chapterIndex: 0, fragment: 's1' },
    { title: '第一章 第一节', depth: 2, chapterIndex: 0, fragment: 's1' },
    { title: '第一章 第二节', depth: 2, chapterIndex: 0, fragment: 's2' },
    { title: '空尾部', depth: 0, chapterIndex: null }
  ]);
});

test('planChmChapters yunhai 型：.hhc 覆盖不足 20% 时按首页链接补充，再追加未覆盖 HTML', () => {
  const htmlEntries = [
    'index.htm', 'c1.htm', 'c2.htm', 'c3.htm', 'c4.htm', 'c5.htm', 'c6.htm', 'extra10.htm', 'extra2.htm'
  ];
  const htmlPathMap = new Map(htmlEntries.map((p) => [p.toLowerCase(), p]));
  const hhcItems = [
    { title: '首页', depth: 0, path: 'index.htm' }
  ]; // 1/9 = 11.1% < 20%
  const homeHtml = `
    <html><body>
      <!-- <a href="c6.htm">隐藏</a> -->
      <a href="c3.htm"><span>第三回</span></a>
      <a href="c1.htm#start">第一回 &amp; 序</a>
      <a href="c2.htm">第二回</a>
      <a href="https://example.com">外链忽略</a>
    </body></html>
  `;
  const homeLinks = extractHomeHtmlLinks(homeHtml, 'index.htm', htmlPathMap);
  assert.deepEqual(homeLinks, [
    { title: '第三回', path: 'c3.htm' },
    { title: '第一回 & 序', path: 'c1.htm', fragment: 'start' },
    { title: '第二回', path: 'c2.htm' }
  ]);

  const plan = planChmChapters({
    hhcItems,
    homeLinks,
    homePath: 'index.htm',
    htmlEntries
  });

  assert.deepEqual(
    plan.chapters.map((c) => c.path),
    ['index.htm', 'c3.htm', 'c1.htm', 'c2.htm', 'c4.htm', 'c5.htm', 'c6.htm', 'extra2.htm', 'extra10.htm']
  );
  assert.equal(plan.stats.hhcCoveredCount, 1);
  assert.equal(plan.stats.homeCoveredCount, 3);
  assert.equal(plan.stats.fallbackAddedCount, 5);
  assert.equal(plan.outline.length, 9);
  assert.equal(plan.outline[1].title, '第三回');
  assert.equal(plan.outline[1].chapterIndex, 1);
});

test('planChmChapters gonglue 型：无 .hhc 与首页链接时全量按自然序建章', () => {
  const plan = planChmChapters({
    hhcItems: [],
    homeLinks: [],
    htmlEntries: ['page10.htm', 'page2.htm', 'page1.htm']
  });
  assert.deepEqual(
    plan.chapters.map((c) => c.path),
    ['page1.htm', 'page2.htm', 'page10.htm']
  );
});

// ---- 4. 正文净化 sanitizeChmHtml ----

test('sanitizeChmHtml 拦截脚本/框架/危险链接，并转换 a[name]、图片路径与内部链接', () => {
  const htmlPathMap = new Map([
    ['dir/ch2.htm', 'Dir/Ch2.htm'],
    ['root.htm', 'Root.htm']
  ]);
  const imagePathMap = new Map([
    ['images/pic.png', 'Images/Pic.png'],
    ['dir/inline.jpg', 'Dir/Inline.jpg']
  ]);

  const raw = `
    <script>alert(1)</script>
    <style>body { color: red; }</style>
    <p onclick="evil()">正文<a name="anchor1"></a></p>
    <img src="..\\Images\\Pic.png" alt="图1">
    <img src="missing.png" alt="丢失">
    <img src="data:image/png;base64,AAAA" alt="内联">
    <svg viewBox="0 0 10 10"><image xlink:href="Inline.jpg" /></svg>
    <a href="Ch2.htm#sec">下一章</a>
    <a href="../Root.htm">回首页</a>
    <a href="https://example.com/doc">安全外链</a>
    <a href="javascript:alert(2)">危险脚本链</a>
    <a href="mailto:test@example.com">邮件忽略</a>
  `;

  const out = sanitizeChmHtml(raw, 'Dir/Ch1.htm', { htmlPathMap, imagePathMap });
  assert.ok(!/<script/i.test(out));
  assert.ok(!/<style/i.test(out));
  assert.ok(!/onclick=/i.test(out));
  assert.ok(!/javascript:/i.test(out));
  assert.ok(!/mailto:/i.test(out));
  assert.ok(!/missing\.png/i.test(out));

  assert.ok(out.includes('id="anchor1"'), `应补全 id="anchor1": ${out}`);
  assert.ok(out.includes('data-zip-path="Images/Pic.png"'), `应转为 data-zip-path: ${out}`);
  assert.ok(!/src="[^"]*Pic\.png"/i.test(out), `命中图片应移除 src: ${out}`);
  assert.ok(out.includes('data:image/png;base64,AAAA'), `应保留 data:image/: ${out}`);
  assert.ok(out.includes('data-zip-path="Dir/Inline.jpg"'), `SVG image 应转为 data-zip-path: ${out}`);
  assert.ok(out.includes('href="/Dir/Ch2.htm#sec"'), `内部链接应归一化: ${out}`);
  assert.ok(out.includes('href="/Root.htm"'), `根目录钳位链接应归一化: ${out}`);
  const doc = new DOMParser().parseFromString(out, 'text/html');
  const href = doc.querySelector('a[href*="Ch2.htm"]').getAttribute('href');
  const chapters = [{ sourcePath: 'Dir/Ch1.htm' }, { sourcePath: 'Dir/Ch2.htm' }];
  assert.deepEqual(resolveEpubLink(href, chapters[0], chapters), { chapterIndex: 1, fragment: 'sec' });
  assert.ok(out.includes('href="https://example.com/doc"'), `应保留 https 外链: ${out}`);

  const framesetOut = sanitizeChmHtml(
    '<frameset cols="20%,80%"><frame src="nav.htm"><frame src="main.htm"></frameset>',
    'index.htm',
    { htmlPathMap, imagePathMap }
  );
  assert.ok(!/<frameset|<frame/i.test(framesetOut), `frameset 应被清除: ${framesetOut}`);
});

// ---- 5. 原生桥接、串行队列、快路径与懒加载窗口 ----

test('nativeChm 按 archiveId 串行化 open/close，透传安全限制错误，支持 base64 解码', async () => {
  assert.equal(canUseNativeChm(), true);
  assert.deepEqual(Array.from(base64ToUint8Array('AQID')), [1, 2, 3]);

  const order = [];
  mockInvoke = async (command, args) => {
    order.push(`${command}:${args.archiveId}`);
    if (command === 'chm_open') {
      await new Promise((r) => setTimeout(r, 15));
      if (args.path === 'bad-security') {
        throw 'NATIVE_SECURITY_LIMIT: 路径越界';
      }
      if (args.path === 'bad-limit') {
        throw 'NATIVE_LIMIT_EXCEEDED: 文件过大';
      }
      return {
        archiveId: args.archiveId,
        title: 'Test',
        htmlEntries: [],
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_close') {
      await new Promise((r) => setTimeout(r, 5));
      return null;
    }
    if (command === 'chm_read_text_batch') {
      return { texts: [{ path: args.paths[0], text: '<p>ok</p>', size: 9 }], totalBytes: 9 };
    }
    if (command === 'chm_read_binary') {
      return { path: args.path, mime: 'image/png', size: 3, bytesBase64: 'AQID' };
    }
    return null;
  };

  await Promise.all([
    openNativeChm('chm-seq', '/safe/a.chm'),
    closeNativeChm('chm-seq'),
    openNativeChm('chm-seq', '/safe/a.chm')
  ]);
  assert.deepEqual(order, ['chm_open:chm-seq', 'chm_close:chm-seq', 'chm_open:chm-seq']);

  const texts = await readNativeChmTextBatch('chm-seq', ['a.htm']);
  assert.equal(texts.totalBytes, 9);
  assert.equal(texts.texts[0].text, '<p>ok</p>');

  const bin = await readNativeChmBinary('chm-seq', 'cover.png');
  assert.equal(bin.bytesBase64, 'AQID');

  await clearNativeChmBook('chm-seq');
  await clearAllNativeChm();

  await assert.rejects(
    () => openNativeChm('chm-sec', 'bad-security'),
    (err) => err.code === 'NATIVE_SECURITY_LIMIT'
  );
  await assert.rejects(
    () => openNativeChm('chm-lim', 'bad-limit'),
    (err) => err.code === 'NATIVE_LIMIT_EXCEEDED'
  );
});

test('parseChmFileLazy 缺少 nativePath 时抛出含 NATIVE_UNSUPPORTED 的错误', async () => {
  await assert.rejects(
    () => parseChmFileLazy({ name: 'book.chm' }),
    (err) => err.code === 'NATIVE_UNSUPPORTED' && /NATIVE_UNSUPPORTED/.test(err.message)
  );
});

test('CHM 自有存档恢复目录深度与章节锚点', async () => {
  const book = {
    id: 'chm',
    type: 'novel',
    format: 'chm',
    chapters: [{ sourcePath: 'Dir/Ch1.htm', htmlContent: '<p id="sec">正文</p>' }],
    chmOutline: [
      { title: '分组', depth: 0, chapterIndex: null },
      { title: '小节', depth: 1, chapterIndex: 0, fragment: 'sec' }
    ]
  };
  const archive = await buildManagedNovel(book, 'test-fingerprint');
  const reopened = { id: 'chm' };
  applyManagedNovel(reopened, structuredClone(archive));
  assert.deepEqual(reopened.chmOutline, book.chmOutline);
  assert.equal(reopened.chapters[0].sourcePath, 'Dir/Ch1.htm');
  assert.match(reopened.chapters[0].htmlContent, /id="sec"/);
});

test('parseChmNativeArchive metadataOnly 快路径提取首页 <title> 与封面后关闭会话', async () => {
  const calls = [];
  mockInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '',
        homePath: 'index.htm',
        coverPath: 'images/cover.png',
        htmlEntries: [{ path: 'index.htm', size: 100 }, { path: 'ch1.htm', size: 200 }],
        imageEntries: [{ path: 'images/cover.png', size: 3, mime: 'image/png' }],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      return {
        texts: [{ path: 'index.htm', text: '<html><head><title>元数据标题</title></head></html>', size: 50 }],
        totalBytes: 50
      };
    }
    if (command === 'chm_read_binary') {
      return { path: 'images/cover.png', mime: 'image/png', size: 3, bytesBase64: 'AQID' };
    }
    return null;
  };

  const meta = await parseChmNativeArchive('/safe/meta.chm', { id: makeChmId(), metadataOnly: true });
  assert.equal(meta.format, 'chm');
  assert.equal(meta.title, '元数据标题');
  assert.equal(meta.metadataOnly, true);
  assert.equal(meta.chapters, null);
  assert.equal(meta.pageCount, 2);
  assert.ok(meta.coverBlob instanceof Blob);
  assert.equal(calls.at(-1).command, 'chm_close');
  if (meta.cover?.startsWith('blob:')) URL.revokeObjectURL(meta.cover);
});

test('parseChmNativeArchive 小型 CHM 全量加载并支持 zipContent 图片读取与 sourceDispose', async () => {
  const calls = [];
  mockInvoke = async (command, args) => {
    calls.push({ command, args });
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '小书',
        homePath: 'ch1.htm',
        hhcPath: 'toc.hhc',
        hhcText: '<UL><LI><OBJECT type="text/sitemap"><param name="Name" value="第一章"><param name="Local" value="ch1.htm"></OBJECT></UL>',
        coverPath: null,
        htmlEntries: [{ path: 'ch1.htm', size: 40 }],
        imageEntries: [{ path: 'img/a.png', size: 3, mime: 'image/png' }],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      return {
        texts: [{ path: 'ch1.htm', text: '<p>内容</p><img src="img\\a.png">', size: 40 }],
        totalBytes: 40
      };
    }
    if (command === 'chm_read_binary') {
      return { path: args.path, mime: 'image/png', size: 3, bytesBase64: 'AQID' };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/small.chm', { id: 'chm_small' });
  assert.equal(book.chapters.length, 1);
  assert.equal(book.chapters[0].chmLazy, false);
  assert.ok(book.chapters[0].htmlContent.includes('data-zip-path="img/a.png"'));
  assert.equal(book.chmLoadChapters, null);

  const blob = await book.zipContent.file('img/a.png').async('blob');
  assert.equal(blob.size, 3);
  assert.equal(blob.type, 'image/png');

  await book.sourceDispose();
  assert.equal(calls.at(-1).command, 'chm_close');
});

test('parseChmNativeArchive 大型 CHM 走懒加载并通过 hydrateChmChapterWindow 按需加载窗口', async () => {
  assert.equal(CHM_EAGER_MAX_CHAPTERS, 200);
  assert.equal(CHM_EAGER_MAX_HTML_BYTES, 24 * 1024 * 1024);
  assert.equal(CHM_TEXT_BATCH_SIZE, 128);

  const totalChapters = 210;
  const htmlEntries = Array.from({ length: totalChapters }, (_, i) => ({
    path: `ch${i}.htm`,
    size: 50
  }));
  const batchCalls = [];

  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '超大 CHM',
        homePath: 'ch0.htm',
        hhcPath: '',
        hhcText: '',
        coverPath: null,
        htmlEntries,
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      batchCalls.push(args.paths);
      return {
        texts: args.paths.map((p) => ({
          path: p,
          text: `<p>章节 ${p}</p>`,
          size: 20
        })),
        totalBytes: args.paths.length * 20
      };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/large.chm', {
    id: 'chm_large',
    initialChapterIndex: 10
  });

  assert.equal(book.chapters.length, totalChapters);
  assert.equal(typeof book.chmLoadChapters, 'function');

  // 默认前 1 后 8 窗口：以 10 为中心，应预加载 9..18 共 10 章
  for (let i = 0; i < totalChapters; i++) {
    const inInitialWindow = i >= 9 && i <= 18;
    assert.equal(book.chapters[i].chmLazy, !inInitialWindow, `chapter ${i} lazy mismatch`);
    if (inInitialWindow) {
      assert.ok(book.chapters[i].htmlContent.includes(`章节 ch${i}.htm`));
    } else {
      assert.equal(book.chapters[i].htmlContent, '');
    }
  }
  // ch0.htm 曾为首页链接规划预读 1 次，初始窗口 [9..18] 预读 1 次
  assert.equal(batchCalls.length, 2);
  assert.deepEqual(batchCalls[0], ['ch0.htm']);
  assert.equal(batchCalls[1].length, 10);

  // 翻页到第 100 章时触发窗口加载（前 1 后 8 -> 99..108）
  const loaded = await hydrateChmChapterWindow(book, 100, 1, 8);
  assert.equal(loaded.length, 10);
  for (let i = 99; i <= 108; i++) {
    assert.equal(book.chapters[i].chmLazy, false);
    assert.ok(book.chapters[i].htmlContent.includes(`章节 ch${i}.htm`));
  }

  // 重复在同一窗口调用不应再次发 IPC
  const loadedAgain = await hydrateChmChapterWindow(book, 100, 1, 8);
  assert.deepEqual(loadedAgain, []);
  assert.equal(batchCalls.length, 3);
});

test('parseChmNativeArchive 总 HTML 超过 24 MiB 时即使章节数 <= 200 也启用懒加载', async () => {
  const htmlEntries = Array.from({ length: 5 }, (_, i) => ({
    path: `big${i}.htm`,
    size: 6 * 1024 * 1024
  }));
  const batchCalls = [];

  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '大字节 CHM',
        homePath: null,
        hhcPath: '',
        hhcText: '',
        coverPath: null,
        htmlEntries,
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      batchCalls.push(args.paths);
      return {
        texts: args.paths.map((p) => ({ path: p, text: `<p>${p}</p>`, size: 12 })),
        totalBytes: args.paths.length * 12
      };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/huge-bytes.chm', { id: 'chm_bytes' });
  assert.equal(typeof book.chmLoadChapters, 'function');
  assert.equal(batchCalls.length, 1);
  // 5 章全在前 1 后 8 范围内，初始窗口全部预加载完成
  assert.ok(book.chapters.every((c) => c.chmLazy === false));
});

test('chm_read_text_batch 被总量截断时自动二分拆批补读且并发窗口去重', async () => {
  const htmlEntries = Array.from({ length: 205 }, (_, i) => ({
    path: `p${i}.htm`,
    size: 100
  }));
  const requestedPaths = [];

  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '分批测试',
        homePath: null,
        hhcPath: '',
        hhcText: '',
        coverPath: null,
        htmlEntries,
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      requestedPaths.push(args.paths);
      // 模拟单次最多只返回前 2 条，触发递归二分补读
      const slice = args.paths.slice(0, 2);
      return {
        texts: slice.map((p) => ({ path: p, text: `<p>正文:${p}</p>`, size: 20 })),
        totalBytes: slice.length * 20
      };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/split.chm', { id: 'chm_split' });
  // 初始窗口 0..8 共 9 章应全部加载成功
  for (let i = 0; i <= 8; i++) {
    assert.equal(book.chapters[i].chmLazy, false);
    assert.ok(book.chapters[i].htmlContent.includes(`正文:p${i}.htm`));
  }

  requestedPaths.length = 0;
  // 并发调用重叠窗口 [20..25] 与 [22..28]，每章只应被读一次
  const [r1, r2] = await Promise.all([
    hydrateChmChapterWindow(book, 20, 0, 5),
    hydrateChmChapterWindow(book, 22, 0, 6)
  ]);
  assert.equal(r1.length, 6);
  assert.equal(r2.length, 7);
  for (let i = 20; i <= 28; i++) {
    assert.equal(book.chapters[i].chmLazy, false);
    assert.ok(book.chapters[i].htmlContent.includes(`正文:p${i}.htm`));
  }
});

// ---- 6. 安全加固：嵌套注释、宽松脚本闭合标签、多字符标签清洗与 SVG data URI ----

test('parseChmHhc 彻底清除嵌套与未闭合 HTML 注释，不泄露被注释条目', () => {
  const htmlPathMap = new Map([
    ['real.htm', 'real.htm'],
    ['ghost.htm', 'ghost.htm'],
    ['tail.htm', 'tail.htm']
  ]);

  const hhc = `
    <UL>
      <!<!-- -->-- <LI><OBJECT type="text/sitemap"><param name="Name" value="嵌套注释陷阱"><param name="Local" value="ghost.htm"></OBJECT> -->
      <LI><OBJECT type="text/sitemap"><param name="Name" value="真实章节"><param name="Local" value="real.htm"></OBJECT>
      <!-- 未闭合注释 <LI><OBJECT type="text/sitemap"><param name="Name" value="尾部泄漏"><param name="Local" value="tail.htm"></OBJECT>
    </UL>
  `;

  const items = parseChmHhc(hhc, 'toc.hhc', htmlPathMap);
  assert.deepEqual(items, [
    { title: '真实章节', depth: 0, path: 'real.htm' }
  ]);
});

test('extractHomeHtmlLinks 拦截 </script >、嵌套脚本/样式/注释绕过，并彻底清除嵌套标签文本', () => {
  const htmlPathMap = new Map([
    ['ok.htm', 'ok.htm'],
    ['ok2.htm', 'ok2.htm'],
    ['trap1.htm', 'trap1.htm'],
    ['trap2.htm', 'trap2.htm'],
    ['trap3.htm', 'trap3.htm'],
    ['trap4.htm', 'trap4.htm'],
    ['trap5.htm', 'trap5.htm']
  ]);

  const homeHtml = `
    <!<!-- -->-- <a href="trap1.htm">嵌套注释</a> -->
    <script>const s = '<a href="trap2.htm">带空格闭合脚本</a>';</script >
    <scr<script></script>ipt><a href="trap3.htm">嵌套脚本</a></script\t\n>
    <sty<style></style>le><a href="trap4.htm">嵌套样式</a></style >
    <a href="ok.htm">章节 <<span >span>标题<</span >/span></a>
    <a href="ok2.htm">安全 <<script>script>hidden<</script>/script>链接</a>
    <script>const unclosed = '<a href="trap5.htm">未闭合脚本</a>';
  `;

  const links = extractHomeHtmlLinks(homeHtml, 'index.htm', htmlPathMap);
  assert.equal(links.length, 2);
  assert.equal(links[0].path, 'ok.htm');
  assert.ok(!/<|>/.test(links[0].title), `链接标题不应残留尖括号: ${links[0].title}`);
  assert.equal(links[0].title, '章节 标题');
  assert.equal(links[1].path, 'ok2.htm');
  assert.ok(!/<script|<|>/.test(links[1].title), `嵌套 script 链接标题不应残留标签或尖括号: ${links[1].title}`);
  assert.deepEqual(extractHomeHtmlLinks(
    '<style>p::before { content: "İ"; }</style><a href="ok.htm">Giriş</a>',
    'index.htm',
    htmlPathMap
  ), [{ title: 'Giriş', path: 'ok.htm' }]);
});

test('stripHtmlTags 与 extractHtmlTitle 正则回退路径清除嵌套 HTML 标签并支持 </title >', async () => {
  const cleaned = stripHtmlTags('前缀<<script>script>alert(1)<</script>/script>后缀');
  assert.ok(!/<script|<|>/.test(cleaned), `stripHtmlTags 不应残留标签或尖括号: ${cleaned}`);
  assert.equal(cleaned, '前缀alert(1)后缀');

  const prevDomParser = globalThis.DOMParser;
  globalThis.DOMParser = undefined;
  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '',
        homePath: 'index.htm',
        coverPath: null,
        htmlEntries: [{ path: 'index.htm', size: 120 }],
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      return {
        texts: [{
          path: 'index.htm',
          text: '<html><head><title>书名 <<script>script>x<</script>/script></title ></head></html>',
          size: 80
        }],
        totalBytes: 80
      };
    }
    return null;
  };

  try {
    const meta = await parseChmNativeArchive('/safe/fallback-title.chm', { id: 'chm_title_sec', metadataOnly: true });
    assert.ok(!/<script|<|>/.test(meta.title), `标题不应残留标签或尖括号: ${meta.title}`);
    assert.equal(meta.title, '书名 x');
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});

test('sanitizeChmHtml 移除 data:image/svg+xml 矢量图载体', () => {
  const out = sanitizeChmHtml(
    '<p>正文</p><img src="data:image/svg+xml,%3Csvg%20onload%3Dalert(1)%3E"><img src="data:image/png;base64,AAAA">',
    'ch1.htm',
    { htmlPathMap: new Map(), imagePathMap: new Map() }
  );
  assert.ok(!/svg\+xml|onload/i.test(out), `不应保留 SVG data URI: ${out}`);
  assert.ok(out.includes('data:image/png;base64,AAAA'), `位图 data URI 应保留: ${out}`);
});

// ---- 7. CHM 排版规整（空表/嵌套布局表/固定宽高/小说 pre） ----

test('sanitizeChmHtml 清理空占位表格、拆解嵌套布局表格并移除固定宽高属性，同时保留真实数据表格', () => {
  const raw = `
    <table width="760" height="24" border="0"><tr><td>&nbsp;</td></tr></table>
    <table id="outer-layout" width="760" cellpadding="8" cellspacing="0" border="0">
      <colgroup><col width="180"><col width="580"></colgroup>
      <tr>
        <td width="180"><a href="update.htm">更新信息</a><a href="down.htm">软件下载</a></td>
        <td width="580">
          <h3>电子文档处理器：</h3>
          <table id="info-table" width="520" border="1">
            <thead><tr><th width="120">项目</th><th width="400">说明</th></tr></thead>
            <tbody>
              <tr><td width="120">中文名称：</td><td width="400">电子文档处理器</td></tr>
              <tr><td>最新版本：</td><td>1.0.50</td></tr>
            </tbody>
          </table>
        </td>
      </tr>
    </table>
    <hr width="600">
  `;
  const htmlPathMap = new Map([
    ['update.htm', 'update.htm'],
    ['down.htm', 'down.htm']
  ]);

  const out = sanitizeChmHtml(raw, 'about.htm', { htmlPathMap });
  const doc = new DOMParser().parseFromString(out, 'text/html');

  // 空占位表和外层布局表均已清理/拆解，仅保留内层数据表
  const tables = doc.querySelectorAll('table');
  assert.equal(tables.length, 1, `应只保留内层数据表: ${out}`);
  assert.equal(tables[0].id, 'info-table');
  assert.equal(tables[0].hasAttribute('width'), false);
  assert.equal(tables[0].hasAttribute('border'), false);
  assert.equal(doc.querySelectorAll('col, colgroup').length, 0);
  assert.equal(doc.querySelector('hr')?.hasAttribute('width'), false);
  assert.equal(doc.querySelector('td')?.hasAttribute('width'), false);
  assert.ok(doc.getElementById('outer-layout'), '拆解外层布局表后仍应保留锚点 id');
  assert.ok(out.includes('更新信息') && out.includes('电子文档处理器') && out.includes('1.0.50'));
});

test('sanitizeChmHtml 将 eTextWizard 风格中文小说 <pre> 还原为 <p> 段落，同时保留代码 <pre>', () => {
  const novelRaw = `
    <h3>第一回 抱恨冰弹御强敌</h3>
    <pre id="ch1-body">
  “三月阳天，莺声呖溜圆。问赏心乐事谁家院？
茫茫大草原，羡五陵公子自翩翩，可记得那佯狂疯丐尚在天边？
且听那吴市箫声再唱玉弓缘。”

  曲谱“滴滴金”暮春三月，江南草长，杂花生树，群莺乱飞。
这一位从未到过江南的人，是个二十岁左右的少年，此时正在山坡上游目四顾。
    </pre>
  `;
  const novelOut = sanitizeChmHtml(novelRaw, 'ch1.htm');
  const novelDoc = new DOMParser().parseFromString(novelOut, 'text/html');
  assert.equal(novelDoc.querySelectorAll('pre').length, 0, `中文小说 pre 应转为普通段落: ${novelOut}`);
  const paras = Array.from(novelDoc.querySelectorAll('p')).map((p) => p.textContent);
  assert.equal(paras.length, 2);
  assert.equal(novelDoc.querySelector('p')?.id, 'ch1-body');
  assert.ok(paras[0].startsWith('“三月阳天') && paras[0].endsWith('再唱玉弓缘。”'));
  assert.ok(paras[1].includes('江南草长') && paras[1].includes('游目四顾'));

  const codeRaw = `
    <pre>#include &lt;iostream&gt;
#include &lt;regex&gt;
void show_matches(const std::string&amp; in, const std::regex&amp; re) {
    std::smatch m;
    if (std::regex_search(in, m, re)) {
        std::cout &lt;&lt; "matched" &lt;&lt; std::endl;
    }
}</pre>
  `;
  const codeOut = sanitizeChmHtml(codeRaw, 'regex.htm');
  const codeDoc = new DOMParser().parseFromString(codeOut, 'text/html');
  assert.equal(codeDoc.querySelectorAll('pre').length, 1, `C++ 代码块应保留 pre 标签: ${codeOut}`);
  assert.ok(codeOut.includes('show_matches'));
});

test('已入库的 CHM 自有存档在 applyManagedNovel 恢复时也会同步规整旧式布局表格与小说 pre', async () => {
  const book = {
    id: 'chm_legacy',
    type: 'novel',
    format: 'chm',
    chapters: [{
      sourcePath: 'ch1.htm',
      htmlContent: '<table width="760"><tr><td>&nbsp;</td></tr></table><pre>  暮春三月，江南草长，杂花生树，群莺乱飞，不知曾迷倒了多少骚人墨客与公子王孙。\n\n  这一位从未到过江南的少年，此时正在山坡上游目四顾，手舞足蹈。</pre>'
    }]
  };
  const archive = await buildManagedNovel(book, 'fp-chm-legacy');
  const reopened = { id: 'chm_legacy' };
  applyManagedNovel(reopened, structuredClone(archive));
  assert.ok(!/<table/i.test(reopened.chapters[0].htmlContent));
  assert.ok(!/<pre/i.test(reopened.chapters[0].htmlContent));
  assert.match(reopened.chapters[0].htmlContent, /<p>暮春三月/);
});

// ---- 8. CHM 原书排版（CSS 提取 / Shadow DOM / 懒加载多栏重分页） ----

test('parseChmNativeArchive 提取清洗外部 CSS、内联 <style> 与 shadowHtml，并支持原书排版开关与存档恢复', async () => {
  const {
    hasEpubShadowContent,
    shouldUseEpubColumns,
    shouldUseEpubShadow
  } = await import('../src/services/epubColumns.ts');
  const { buildEpubUserOverrideCss } = await import('../src/services/epubCss.ts');

  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: 'C++ 参考文档',
        homePath: 'docs/regex.htm',
        hhcPath: '',
        hhcText: '',
        coverPath: null,
        htmlEntries: [{ path: 'docs/regex.htm', size: 220 }],
        imageEntries: [],
        cssEntries: ['styles/cpp.css']
      };
    }
    if (command === 'chm_read_text_batch') {
      return {
        texts: args.paths.map((p) => {
          if (p === 'styles/cpp.css') {
            return {
              path: p,
              text: '@import "evil.css"; .t-dsc { color: #224488; background-image: url(http://evil.example/x.png); }',
              size: 96
            };
          }
          return {
            path: p,
            text: `
              <html>
                <head>
                  <link rel="stylesheet" href="../styles/cpp.css">
                  <style>.kw { font-weight: bold; position: fixed; }</style>
                </head>
                <body>
                  <table width="760"><tr><td>&nbsp;</td></tr></table>
                  <div class="t-dsc" style="padding: 8px; width: 900px"><span class="kw">std::regex</span></div>
                </body>
              </html>
            `,
            size: 220
          };
        }),
        totalBytes: 316
      };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/cppref.chm', { id: 'chm_cppref' });
  assert.ok(book.epubStyleSheets?.['styles/cpp.css'], '应读取并清洗外部 CSS');
  assert.ok(book.epubStyleSheets['styles/cpp.css'].includes('color: #224488'));
  assert.ok(!/@import|evil\.example/i.test(book.epubStyleSheets['styles/cpp.css']));

  const chap = book.chapters[0];
  assert.deepEqual(chap.stylePaths, ['styles/cpp.css']);
  assert.equal(chap.inlineStyles?.length, 1);
  assert.ok(chap.inlineStyles[0].includes('font-weight: bold'));
  assert.ok(!/position:\s*fixed/i.test(chap.inlineStyles[0]));
  assert.ok(chap.shadowHtml?.includes('class="t-dsc"'), 'shadowHtml 应保留安全 class');
  assert.ok(chap.shadowHtml?.includes('padding: 8px'), 'shadowHtml 应保留清洗后的内联 style');
  assert.ok(!/<table/i.test(chap.shadowHtml || ''), 'shadowHtml 也应清理无内容占位空表');
  assert.ok(!/class="t-dsc"/i.test(chap.htmlContent), '统一重排 htmlContent 不应保留原书 class');

  assert.equal(hasEpubShadowContent(book), true);
  assert.equal(shouldUseEpubShadow(book, { followBookLayout: true }), true);
  assert.equal(shouldUseEpubColumns(book, { direction: 'ltr', followBookLayout: true }), true);
  assert.equal(shouldUseEpubColumns(book, { direction: 'ltr', followBookLayout: false }), false);

  const compatCss = buildEpubUserOverrideCss({ chmCompat: true, fontSize: 18 });
  assert.ok(compatCss.includes('max-width: 100% !important'));
  assert.ok(compatCss.includes('white-space: pre-wrap !important'));
  assert.ok(compatCss.includes('tr { break-inside: avoid; }'));

  // 自有存档往返保留 CHM 原书 CSS 与 shadowHtml
  const archive = await buildManagedNovel(book, 'fp-cppref');
  const reopened = { id: 'chm_cppref' };
  applyManagedNovel(reopened, structuredClone(archive));
  assert.equal(hasEpubShadowContent(reopened), true);
  assert.ok(reopened.epubStyleSheets?.['styles/cpp.css']?.includes('color: #224488'));
  assert.deepEqual(reopened.chapters[0].stylePaths, ['styles/cpp.css']);
  assert.ok(reopened.chapters[0].shadowHtml?.includes('class="t-dsc"'));
});

test('超长单章 CHM 自动分段并重映射 chmOutline 索引与 #fragment 锚点', async () => {
  const para = '<p>' + '这是一段超长的技术参考文档正文内容。'.repeat(22) + '</p>';
  const longHtml = `
    <html><body>
      <h1>长篇手册</h1>
      <div class="doc-body">
        ${para.repeat(40)}
        <h2 id="sec-mid" class="page-break">中段锚点</h2>
        ${para.repeat(45)}
        <p id="sec-end">尾部锚点</p>
      </div>
    </body></html>
  `;
  mockInvoke = async (command, args) => {
    if (command === 'chm_open') {
      return {
        archiveId: args.archiveId,
        title: '长篇手册',
        homePath: 'manual.htm',
        hhcPath: 'toc.hhc',
        hhcText: `
          <UL>
            <LI><OBJECT type="text/sitemap"><param name="Name" value="开头"><param name="Local" value="manual.htm"></OBJECT>
            <LI><OBJECT type="text/sitemap"><param name="Name" value="中段"><param name="Local" value="manual.htm#sec-mid"></OBJECT>
            <LI><OBJECT type="text/sitemap"><param name="Name" value="尾部"><param name="Local" value="manual.htm#sec-end"></OBJECT>
            <LI><OBJECT type="text/sitemap"><param name="Name" value="附录"><param name="Local" value="appendix.htm"></OBJECT>
          </UL>
        `,
        coverPath: null,
        htmlEntries: [
          { path: 'manual.htm', size: longHtml.length },
          { path: 'appendix.htm', size: 64 }
        ],
        imageEntries: [],
        cssEntries: []
      };
    }
    if (command === 'chm_read_text_batch') {
      return {
        texts: args.paths.map((p) => ({
          path: p,
          text: p === 'manual.htm' ? longHtml : '<p>附录内容</p>',
          size: p === 'manual.htm' ? longHtml.length : 16
        })),
        totalBytes: longHtml.length + 16
      };
    }
    return null;
  };

  const book = await parseChmNativeArchive('/safe/long-manual.chm', { id: 'chm_long_manual' });
  assert.ok(book.chapters.length >= 4, `超长单章 CHM 应拆分为多段 + 附录，实际 ${book.chapters.length}`);
  assert.equal(book.chmOutline?.[0].chapterIndex, 0);
  const midIdx = book.chmOutline?.[1].chapterIndex;
  const endIdx = book.chmOutline?.[2].chapterIndex;
  const appIdx = book.chmOutline?.[3].chapterIndex;
  assert.ok(midIdx > 0 && book.chapters[midIdx].shadowHtml?.includes('id="sec-mid"'));
  assert.ok(endIdx >= midIdx && book.chapters[endIdx].shadowHtml?.includes('id="sec-end"'));
  assert.equal(appIdx, book.chapters.length - 1);
  assert.equal(book.chapters[appIdx].sourcePath, 'appendix.htm');
  const archive = await buildManagedNovel(book, 'fp-long-manual');
  const reopened = { id: book.id };
  applyManagedNovel(reopened, structuredClone(archive));
  const pages = reopened.chapters.map((ch, chapterIndex) => ({ chapterIndex, html: ch.htmlContent }));
  const progress = { [book.id]: { chapterIndex: 1, chapterRatio: 0, ratio: 0.5 } };
  assert.equal(applyRestoredProgress(reopened, pages, progress), appIdx, '原始附录进度仍指向附录');
});
