import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { parseMobiBuffer, parseMobiFileData } from '../src/services/mobi.ts';
import { parseMobiMetadataFromRangeSource } from '../src/services/mobiContainerCore.ts';
import { ensurePageUrlLoaded, releaseBookPageUrls } from '../src/services/pagination.ts';

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.DOMParser = dom.window.DOMParser;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Node = dom.window.Node;

const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const broken = new Uint8Array(16);

function writeU16(buf, offset, value) {
  buf[offset] = value >>> 8;
  buf[offset + 1] = value & 0xff;
}

function writeU32(buf, offset, value) {
  buf[offset] = value >>> 24;
  buf[offset + 1] = (value >>> 16) & 0xff;
  buf[offset + 2] = (value >>> 8) & 0xff;
  buf[offset + 3] = value & 0xff;
}

function writeExth(buf, base, entries) {
  const encoded = entries.map(([id, value]) => {
    const data = new TextEncoder().encode(value);
    const record = new Uint8Array(8 + data.length);
    writeU32(record, 0, id);
    writeU32(record, 4, 8 + data.length);
    record.set(data, 8);
    return record;
  });
  const length = 12 + encoded.reduce((sum, record) => sum + record.length, 0);
  buf.set(new TextEncoder().encode('EXTH'), base);
  writeU32(buf, base + 4, length);
  writeU32(buf, base + 8, encoded.length);
  let offset = base + 12;
  encoded.forEach(record => {
    buf.set(record, offset);
    offset += record.length;
  });
}

// 构造最小 MOBI：1 个文本记录 + 若干图片记录
function buildMobi({ text, images = [jpeg, broken], exth = [] } = {}) {
  const textBytes = new TextEncoder().encode(text);
  const titleBytes = new TextEncoder().encode('测试 MOBI');
  const records = [new Uint8Array(1024), textBytes, ...images];
  const headerSize = 78 + records.length * 8 + 2;
  const total = headerSize + records.reduce((sum, record) => sum + record.length, 0);
  const buf = new Uint8Array(total);

  writeU16(buf, 76, records.length);
  let offset = headerSize;
  records.forEach((record, index) => {
    writeU32(buf, 78 + index * 8, offset);
    offset += record.length;
  });

  const rec0 = headerSize;
  writeU16(buf, rec0, 1); // 无压缩
  writeU32(buf, rec0 + 4, textBytes.length);
  writeU16(buf, rec0 + 8, 1);
  writeU16(buf, rec0 + 10, 4096);
  writeU16(buf, rec0 + 12, 0);
  buf.set(new TextEncoder().encode('MOBI'), rec0 + 16);
  writeU32(buf, rec0 + 20, 232);
  writeU32(buf, rec0 + 28, 65001);
  writeU32(buf, rec0 + 0x54, 700);
  writeU32(buf, rec0 + 0x58, titleBytes.length);
  writeU32(buf, rec0 + 0x6c, 2);
  buf.set(titleBytes, rec0 + 700);
  if (exth.length) writeExth(buf, rec0 + 248, exth);

  let cursor = headerSize;
  records.forEach((record, index) => {
    if (index > 0) buf.set(record, cursor);
    cursor += record.length;
  });
  return buf;
}

const novelText = [
  '<html><body>',
  '<p>第一章</p>',
  '<mbp:pagebreak/>',
  '<div><img recindex="1" alt="第 2 頁"></div>',
  '<mbp:pagebreak/>',
  '<div><img recindex="2" alt="第 3 頁"></div>',
  '</body></html>'
].join('');

const comicText = [
  '<html><body>',
  '<div><img recindex="1" alt="第 1 頁"></div>',
  '<mbp:pagebreak/>',
  '<div><img recindex="2" alt="第 2 頁"></div>',
  '<mbp:pagebreak/>',
  '<div><img recindex="3" alt="第 3 頁"></div>',
  '</body></html>'
].join('');

test('MOBI 图片页不会因为没有文字被丢弃', () => {
  const data = parseMobiBuffer(buildMobi({ text: novelText }), 'fallback');

  assert.equal(data.type, 'novel');
  assert.equal(data.title, '测试 MOBI');
  assert.equal(data.chapters.length, 3);
  assert.equal(data.chapters[0].title, '第一章');
  assert.equal(data.chapters[1].title, '第 2 頁');
  assert.match(data.chapters[1].htmlContent, /<img[^>]+src="blob:/);
});

test('MOBI 损坏图片保留占位页，页码不被吞掉', () => {
  const data = parseMobiBuffer(buildMobi({ text: novelText }), 'fallback');
  const last = data.chapters[2];

  assert.equal(last.title, '第 3 頁');
  assert.match(last.htmlContent, /mobi-missing-page/);
  assert.match(last.htmlContent, /第 3 頁 · 图片数据缺失/);
});

test('comic MOBI 走漫画管道并按记录区间生成页面', () => {
  const data = parseMobiBuffer(buildMobi({
    text: comicText,
    images: [jpeg, jpeg, broken],
    exth: [[123, 'comic'], [527, 'rtl']]
  }), 'fallback');

  assert.equal(data.type, 'manga');
  assert.equal(data.chapters.length, 0);
  assert.equal(data.pages.length, 3);
  assert.equal(data.readingDirection, 'rtl');
  assert.ok(data.pages[0].start < data.pages[0].end);
  assert.equal(data.pages[2].start, null);
});

test('无 comic 标记但纯图片且页数足够时也走漫画管道', () => {
  const images = Array.from({ length: 6 }, () => jpeg);
  const text = images.map((_, index) => (
    `<div><img recindex="${index + 1}" alt="第 ${index + 1} 頁"></div>${index < 5 ? '<mbp:pagebreak/>' : ''}`
  )).join('');
  const data = parseMobiBuffer(buildMobi({ text, images }), 'fallback');

  assert.equal(data.type, 'manga');
  assert.equal(data.pages.length, 6);
});

test('MOBI 漫画页按记录区间懒加载，回收后能重新切出', async () => {
  const bytes = buildMobi({
    text: comicText,
    images: [jpeg, jpeg, broken],
    exth: [[123, 'comic']]
  });
  const file = new File([bytes], 'comic.mobi');
  const data = parseMobiBuffer(bytes, 'fallback');
  const page = data.pages[0];
  const item = {
    mobiFile: file,
    mobiRange: [page.start, page.end],
    mobiMime: page.mime,
    url: null
  };
  const book = { type: 'manga', cover: null, pageItems: [item] };

  assert.match(await ensurePageUrlLoaded(item), /^blob:/);
  releaseBookPageUrls(book);
  assert.equal(item.url, '');
  assert.match(await ensurePageUrlLoaded(item), /^blob:/);
});

// ---- AZW3 / KF8 与双头 MOBI 测试 ----

function buildFdstRecord(flowLengths) {
  const rec = new Uint8Array(12 + flowLengths.length * 8);
  rec.set(new TextEncoder().encode('FDST'), 0);
  writeU32(rec, 4, 12);
  writeU32(rec, 8, flowLengths.length);
  let cursor = 0;
  flowLengths.forEach((len, idx) => {
    writeU32(rec, 12 + idx * 8, cursor);
    writeU32(rec, 12 + idx * 8 + 4, cursor + len);
    cursor += len;
  });
  return rec;
}

function buildKf8({ html, css = '', images = [jpeg], encryption = 0, extraDataFlags = 0, trailingBytes = [] } = {}) {
  const htmlBytes = new TextEncoder().encode(html);
  const cssBytes = new TextEncoder().encode(css);
  const combinedLen = htmlBytes.length + cssBytes.length;
  const textPayload = new Uint8Array(combinedLen + trailingBytes.length);
  textPayload.set(htmlBytes, 0);
  textPayload.set(cssBytes, htmlBytes.length);
  if (trailingBytes.length) textPayload.set(trailingBytes, combinedLen);

  const fdstRec = cssBytes.length > 0 ? buildFdstRecord([htmlBytes.length, cssBytes.length]) : null;
  const titleBytes = new TextEncoder().encode('测试 AZW3');
  const rec0Buf = new Uint8Array(1024);

  const textChunks = [];
  const chunkSize = 4096;
  for (let pos = 0; pos < combinedLen; pos += chunkSize) {
    const slice = textPayload.subarray(pos, Math.min(combinedLen, pos + chunkSize));
    if (trailingBytes.length) {
      const withTrail = new Uint8Array(slice.length + trailingBytes.length);
      withTrail.set(slice, 0);
      withTrail.set(trailingBytes, slice.length);
      textChunks.push(withTrail);
    } else {
      textChunks.push(slice);
    }
  }

  const records = [rec0Buf, ...textChunks];
  const fdstIndex = fdstRec ? records.length : 0xffffffff;
  if (fdstRec) records.push(fdstRec);
  const firstImage = records.length;
  for (const img of images) records.push(img);

  const headerSize = 78 + records.length * 8 + 2;
  const total = headerSize + records.reduce((sum, r) => sum + r.length, 0);
  const buf = new Uint8Array(total);
  writeU16(buf, 76, records.length);

  let offset = headerSize;
  records.forEach((rec, idx) => {
    writeU32(buf, 78 + idx * 8, offset);
    offset += rec.length;
  });

  const rec0 = headerSize;
  writeU16(buf, rec0, 1); // 无压缩
  writeU32(buf, rec0 + 4, combinedLen);
  writeU16(buf, rec0 + 8, textChunks.length);
  writeU16(buf, rec0 + 10, 4096);
  writeU16(buf, rec0 + 12, encryption);
  buf.set(new TextEncoder().encode('MOBI'), rec0 + 16);
  writeU32(buf, rec0 + 20, 260); // KF8 MOBI 头长度
  writeU32(buf, rec0 + 28, 65001); // UTF-8
  writeU32(buf, rec0 + 36, 8); // mobiVersion = 8 (KF8)
  writeU32(buf, rec0 + 0x54, 700);
  writeU32(buf, rec0 + 0x58, titleBytes.length);
  writeU32(buf, rec0 + 0x6c, firstImage);
  writeU32(buf, rec0 + 0xc0, fdstIndex);
  writeU32(buf, rec0 + 0xc4, fdstRec ? 2 : 0);
  writeU16(buf, rec0 + 0xf2, extraDataFlags);
  writeU32(buf, rec0 + 0xf8, 0xffffffff);
  writeU32(buf, rec0 + 0xfc, 0xffffffff);
  buf.set(titleBytes, rec0 + 700);

  let cursor = headerSize;
  records.forEach((rec, idx) => {
    if (idx > 0) buf.set(rec, cursor);
    cursor += rec.length;
  });
  return buf;
}

test('AZW3 / KF8 解析 FDST 样式流、kindle:embed 图片、尾字节剥离并接入 Shadow DOM 原书排版', async () => {
  const { hasEpubShadowContent, shouldUseEpubColumns } = await import('../src/services/epubColumns.ts');
  const { parseMobiFileData } = await import('../src/services/mobi.ts');
  const { applyManagedNovel, buildManagedNovel } = await import('../src/services/managedBook.ts');

  const html = [
    '<html><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/><style>.note { font-style: italic; }</style></head>',
    '<body><h1 class="title">第一章 序幕</h1><p class="note">正文内容</p><img src="kindle:embed:0001?mime=image/jpeg" alt="插图"></body></html>',
    '<html><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head>',
    '<body><h1 class="title">第二章 延续</h1><p>第二章正文</p></body></html>'
  ].join('');
  const css = '.title { color: #335577; text-align: center; } @import "bad.css";';
  // extraDataFlags = 1 (bit0 overlap): 末尾 2 字节（0x00, 0x01 => overlap = (1 & 3) + 1 = 2）应被剥离
  const bytes = buildKf8({ html, css, extraDataFlags: 1, trailingBytes: [0x00, 0x01] });

  const data = parseMobiBuffer(bytes, 'fallback');
  assert.equal(data.isKf8, true);
  assert.equal(data.type, 'novel');
  assert.equal(data.chapters.length, 2);
  assert.equal(data.chapters[0].title, '第一章 序幕');
  assert.equal(data.chapters[1].title, '第二章 延续');
  assert.ok(data.epubStyleSheets?.['flow:1']?.includes('color: #335577'));
  assert.ok(!/@import/i.test(data.epubStyleSheets?.['flow:1'] || ''));
  assert.deepEqual(data.chapters[0].stylePaths, ['flow:1']);
  assert.ok(data.chapters[0].inlineStyles?.[0]?.includes('font-style: italic'));
  assert.ok(data.chapters[0].shadowHtml?.includes('class="title"'));
  assert.match(data.chapters[0].shadowHtml || '', /<img[^>]+src="blob:/);
  assert.ok(!/class="title"/i.test(data.chapters[0].htmlContent));

  const fileData = await parseMobiFileData(new File([bytes], 'sample.azw3'), 'sample');
  const book = {
    id: 'azw3_test_1',
    type: fileData.type,
    format: 'azw3',
    title: fileData.title,
    chapters: fileData.chapters,
    epubStyleSheets: fileData.epubStyleSheets
  };
  assert.equal(hasEpubShadowContent(book), true);
  assert.equal(shouldUseEpubColumns(book, { direction: 'ltr', followBookLayout: true }), true);
  assert.equal(shouldUseEpubColumns(book, { direction: 'ltr', followBookLayout: false }), false);

  // 自有存档往返保留 azw3 格式、CSS 与 shadowHtml（测试纯文本章节避免无网络 fetch）
  const textOnlyBytes = buildKf8({
    html: '<html><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head><body><h1 class="title">第一章</h1><p>纯文字</p></body></html>',
    css
  });
  const textData = parseMobiBuffer(textOnlyBytes, 'pure');
  const textBook = {
    id: 'azw3_pure',
    type: 'novel',
    format: 'azw3',
    title: textData.title,
    chapters: textData.chapters,
    epubStyleSheets: textData.epubStyleSheets
  };
  const archive = await buildManagedNovel(textBook, 'fp-azw3');
  const reopened = { id: textBook.id };
  applyManagedNovel(reopened, structuredClone(archive));
  assert.equal(reopened.format, 'azw3');
  assert.equal(hasEpubShadowContent(reopened), true);
  assert.ok(reopened.epubStyleSheets?.['flow:1']?.includes('color: #335577'));
});

test('DRM 加密的 AZW3 / KF8 会被明确拒绝并抛出 DRM 错误', () => {
  const drmBytes = buildKf8({
    html: '<html><body><p>加密内容</p></body></html>',
    encryption: 2
  });
  assert.throws(
    () => parseMobiBuffer(drmBytes, 'drm'),
    (err) => err?.name === 'MobiError' && err?.code === 'DRM'
  );
});

test('双头 MOBI 自动切换至 BOUNDARY 后的 KF8 段并提取原书样式', () => {
  const mobi6Text = new TextEncoder().encode('<html><body><p>旧版 MOBI6 正文</p></body></html>');
  const kf8Html = new TextEncoder().encode('<html><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head><body><h1 class="kf8-h">KF8 精排标题</h1><p>KF8 正文</p></body></html>');
  const kf8Css = new TextEncoder().encode('.kf8-h { letter-spacing: 0.1em; }');
  const kf8Combined = new Uint8Array(kf8Html.length + kf8Css.length);
  kf8Combined.set(kf8Html, 0);
  kf8Combined.set(kf8Css, kf8Html.length);
  const fdstRec = buildFdstRecord([kf8Html.length, kf8Css.length]);
  const boundaryRec = new TextEncoder().encode('BOUNDARY');

  // 记录布局：0=MOBI6 rec0, 1=MOBI6 text, 2=jpeg, 3=BOUNDARY, 4=KF8 rec0, 5=KF8 text, 6=KF8 FDST
  const rec0Mobi6 = new Uint8Array(1024);
  const rec0Kf8 = new Uint8Array(1024);
  const records = [rec0Mobi6, mobi6Text, jpeg, boundaryRec, rec0Kf8, kf8Combined, fdstRec];
  const headerSize = 78 + records.length * 8 + 2;
  const total = headerSize + records.reduce((s, r) => s + r.length, 0);
  const buf = new Uint8Array(total);
  writeU16(buf, 76, records.length);

  let offset = headerSize;
  const offsets = [];
  records.forEach((r, idx) => {
    offsets.push(offset);
    writeU32(buf, 78 + idx * 8, offset);
    offset += r.length;
  });

  // 写入 MOBI6 rec0（EXTH 121 指向 record 3 BOUNDARY）
  const r0 = offsets[0];
  writeU16(buf, r0, 1);
  writeU32(buf, r0 + 4, mobi6Text.length);
  writeU16(buf, r0 + 8, 1);
  writeU16(buf, r0 + 10, 4096);
  buf.set(new TextEncoder().encode('MOBI'), r0 + 16);
  writeU32(buf, r0 + 20, 232);
  writeU32(buf, r0 + 28, 65001);
  writeU32(buf, r0 + 36, 6);
  writeU32(buf, r0 + 0x6c, 2);
  const exth121 = new Uint8Array(4);
  writeU32(exth121, 0, 3);
  const exthBase = r0 + 16 + 232;
  buf.set(new TextEncoder().encode('EXTH'), exthBase);
  writeU32(buf, exthBase + 4, 24);
  writeU32(buf, exthBase + 8, 1);
  writeU32(buf, exthBase + 12, 121);
  writeU32(buf, exthBase + 16, 12);
  buf.set(exth121, exthBase + 20);

  // 写入 KF8 rec0（位于 record 4，FDST 相对索引为 6 - 4 = 2）
  const rk = offsets[4];
  writeU16(buf, rk, 1);
  writeU32(buf, rk + 4, kf8Combined.length);
  writeU16(buf, rk + 8, 1);
  writeU16(buf, rk + 10, 4096);
  buf.set(new TextEncoder().encode('MOBI'), rk + 16);
  writeU32(buf, rk + 20, 260);
  writeU32(buf, rk + 28, 65001);
  writeU32(buf, rk + 36, 8);
  writeU32(buf, rk + 0x6c, 0xffffffff);
  writeU32(buf, rk + 0xc0, 2); // 相对 record 4 => record 6 (FDST)
  writeU32(buf, rk + 0xc4, 2);
  writeU32(buf, rk + 0xf8, 0xffffffff);
  writeU32(buf, rk + 0xfc, 0xffffffff);

  records.forEach((r, idx) => {
    if (idx !== 0 && idx !== 4) buf.set(r, offsets[idx]);
  });

  const data = parseMobiBuffer(buf, '双头书');
  assert.equal(data.isKf8, true);
  assert.equal(data.chapters[0].title, 'KF8 精排标题');
  assert.ok(data.epubStyleSheets?.['flow:1']?.includes('letter-spacing: 0.1em'));
  assert.ok(data.chapters[0].shadowHtml?.includes('class="kf8-h"'));
});

test('标准 KF8 头长度 248 (0xF8) 可正确读取 FDST / FRAG / SKEL 索引', async () => {
  const { parseMobiHeaderFromRec0 } = await import('../src/services/mobiContainerCore.ts');
  const rec0 = new Uint8Array(512);
  writeU16(rec0, 0, 1);
  writeU32(rec0, 4, 1024);
  writeU16(rec0, 8, 1);
  writeU16(rec0, 10, 4096);
  rec0.set(new TextEncoder().encode('MOBI'), 16);
  writeU32(rec0, 20, 248); // 标准 KF8 头长度 0xF8（自偏移 16 起算，结束于 0x108）
  writeU32(rec0, 28, 65001);
  writeU32(rec0, 36, 8);
  writeU32(rec0, 0x6c, 10);
  writeU32(rec0, 0xc0, 5);
  writeU32(rec0, 0xc4, 2);
  writeU16(rec0, 0xf2, 1);
  writeU32(rec0, 0xf8, 7);
  writeU32(rec0, 0xfc, 8);

  const header = parseMobiHeaderFromRec0(rec0);
  assert.equal(header.fdstIndex, 5);
  assert.equal(header.fdstCount, 2);
  assert.equal(header.extraDataFlags, 1);
  assert.equal(header.fragIndex, 7);
  assert.equal(header.skelIndex, 8);
});

test('超长单章 AZW3 自动分段保留外层样式并在自有存档恢复时同步拆分', async () => {
  const { applyManagedNovel } = await import('../src/services/managedBook.ts');
  const { serializeManagedNovelSource } = await import('../src/services/smartStorage.ts');

  const paragraph = '<p>' + '吾輩は猫である。名前はまだ無い。'.repeat(25) + '</p>'; // ~400 字/段
  const bodyInner = `<h1>吾輩は猫である</h1><div class="main_text">${paragraph.repeat(90)}</div>`; // ~36,000 字单章
  const css = '.main_text p { text-indent: 1em; }';
  const bytes = buildKf8({
    html: `<html><head><link rel="stylesheet" href="kindle:flow:0001?mime=text/css"/></head><body>${bodyInner}</body></html>`,
    css
  });

  const data = parseMobiBuffer(bytes, '吾輩は猫である');
  assert.ok(data.chapters.length >= 3, `应拆为多段，实际 ${data.chapters.length}`);
  assert.equal(data.chapters[0].title, '吾輩は猫である');
  assert.ok(data.chapters.every(ch => ch.stylePaths?.includes('flow:1')));
  assert.ok(data.chapters.every(ch => ch.title === data.chapters[0].title && ch.sourceChapterIndex === undefined));
  assert.equal(data.chapters[0].splitContinuation, undefined);
  assert.ok(data.chapters.slice(1).every(ch => ch.splitContinuation));
  assert.ok(data.chapters.slice(1).every(ch => ch.shadowHtml?.includes('class="main_text"')));

  // 模拟旧版已入库的单章超长 AZW3 自有存档：恢复时也自动分段
  const legacyArchive = serializeManagedNovelSource({
    format: 'azw3',
    sourceFingerprint: 'fp-long-azw3',
    title: '吾輩は猫である',
    chapters: [{
      title: '吾輩は猫である',
      content: bodyInner,
      contentKind: 'html',
      shadowHtml: bodyInner,
      stylePaths: ['flow:1']
    }],
    epubStyleSheets: { 'flow:1': css },
    assets: []
  });
  const reopened = { id: 'azw3_legacy_long' };
  applyManagedNovel(reopened, structuredClone(legacyArchive));
  assert.ok(reopened.chapters.length >= 3, `存档恢复应拆分超长单章，实际 ${reopened.chapters.length}`);
  assert.ok(reopened.chapters.every(ch => ch.stylePaths?.includes('flow:1')));
  assert.ok(reopened.chapters.slice(1).every(ch => ch.splitContinuation));
  assert.ok(reopened.chapters.slice(1).every(ch => ch.shadowHtml?.includes('class="main_text"')));
});

test('parseMobiMetadataFromRangeSource 与 metadataOnly 支持 MOBI6/AZW3/漫画且不产出 chapters/pages', async () => {
  const novelBytes = buildMobi({
    text: `<html><body><p>${'轻量小说正文'.repeat(500)}</p></body></html>`,
    images: [jpeg]
  });
  const novelMeta = await parseMobiMetadataFromRangeSource({
    size: novelBytes.length,
    async read(start, end) { return novelBytes.subarray(start, end); }
  }, 'fallback');
  assert.equal(novelMeta.type, 'novel');
  assert.equal(novelMeta.title, '测试 MOBI');
  assert.equal(novelMeta.isKf8, false);
  assert.ok(novelMeta.cover && novelMeta.cover.mime === 'image/jpeg');

  const kf8ComicBytes = buildKf8({
    html: '<html><body><div><img src="kindle:embed:0001"></div></body></html>',
    images: [jpeg, jpeg, jpeg]
  });
  // 给测试 AZW3 文件写入纯图正文（>=6 图且无文字）验证纯图 KF8 漫画识别
  const pureImgKf8 = buildKf8({
    html: '<html><body>' + Array.from({ length: 6 }, (_, i) => `<img recindex="${i + 1}">`).join('') + '</body></html>',
    images: Array.from({ length: 6 }, () => jpeg)
  });
  assert.ok(kf8ComicBytes.length > 0);

  const mangaMeta = await parseMobiFileData(new File([pureImgKf8], 'pure-manga.azw3'), '兜底', { metadataOnly: true });
  assert.equal(mangaMeta.type, 'manga');
  assert.equal(mangaMeta.isKf8, true);
  assert.equal(mangaMeta.pageCount, 6);
  assert.deepEqual(mangaMeta.chapters, []);
  assert.deepEqual(mangaMeta.pages, []);
  assert.equal(mangaMeta.coverBlob.size, jpeg.length);
});
