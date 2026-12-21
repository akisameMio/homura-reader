import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const { window } = new JSDOM('<!doctype html><html><body></body></html>');
Object.assign(globalThis, {
  window,
  document: window.document,
  DOMParser: window.DOMParser,
  Node: window.Node,
  Element: window.Element,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  Attr: window.Attr
});

const { sanitizeEpubHtml } = await import('../src/services/sanitize.ts');
const { buildEpubUserOverrideCss } = await import('../src/services/epubCss.ts');
const {
  computeFootnotePopoverPosition,
  extractFootnoteContent,
  formatFootnoteLabel,
  isLikelyFootnoteLink,
  protectInlineFootnoteMarkers,
  protectInlineFootnoteMarkersHtml
} = await import('../src/services/epubFootnotes.ts');

test('sanitizeEpubHtml 将 epub:type 安全保留为 data-epub-type 并剥离非法字符', () => {
  const html = sanitizeEpubHtml('<a href="#fn1" epub:type="noteref">1</a><aside id="fn1" epub:type="footnote"><p>释义</p></aside><a href="#x" data-epub-type="bad! value">2</a>');
  assert.match(html, /data-epub-type="noteref"/);
  assert.match(html, /data-epub-type="footnote"/);
  assert.doesNotMatch(html, /epub:type=/);
  assert.doesNotMatch(html, /bad!/);
});

test('isLikelyFootnoteLink 准确识别各类脚注引用并排除目录与回跳链接', () => {
  const doc = new DOMParser().parseFromString(`
    <div>
      <p>正文<sup><a id="a1" href="#fn1">[12]</a></sup></p>
      <p><a id="a2" href="#note-2" role="doc-noteref">注二</a></p>
      <p><a id="a3" href="#endnote3" data-epub-type="noteref">3</a></p>
      <p><a id="a4" href="#duokan" class="duokan-footnote">①</a></p>
      <p><a id="a5" href="#sec-2">参见第二章详细介绍</a></p>
      <nav><a id="a6" href="#ch1">[1]</a></nav>
      <aside data-epub-type="footnote"><a id="a7" href="#a1">[12]</a> 注释内容 <a id="a8" href="#a1">↩</a></aside>
    </div>
  `, 'text/html');

  const q = id => doc.getElementById(id);
  assert.equal(isLikelyFootnoteLink(q('a1'), { chapterIndex: 0, fragment: 'fn1' }), true);
  assert.equal(isLikelyFootnoteLink(q('a2'), { chapterIndex: 0, fragment: 'note-2' }), true);
  assert.equal(isLikelyFootnoteLink(q('a3'), { chapterIndex: 0, fragment: 'endnote3' }), true);
  assert.equal(isLikelyFootnoteLink(q('a4'), { chapterIndex: 0, fragment: 'duokan' }), true);
  assert.equal(isLikelyFootnoteLink(q('a5'), { chapterIndex: 0, fragment: 'sec-2' }), false);
  assert.equal(isLikelyFootnoteLink(q('a6'), { chapterIndex: 0, fragment: 'ch1' }), false);
  assert.equal(isLikelyFootnoteLink(q('a7'), { chapterIndex: 0, fragment: 'a1' }), false);
  assert.equal(isLikelyFootnoteLink(q('a8'), { chapterIndex: 0, fragment: 'a1' }), false);
});

test('extractFootnoteContent 支持 aside/li/内联锚点与兄弟段落并清理回跳与样式', () => {
  const chapters = [
    {
      title: '注释',
      htmlContent: `
        <aside id="fn1" data-epub-type="footnote" style="color:red">
          <p><a href="#ref1">[12]</a> 见《宋史》卷三百五十二。<a href="#ref1" data-epub-type="backlink">↩</a></p>
        </aside>
        <ol>
          <li id="fn2" class="note"><a href="#ref2">↩</a> 《初寮集》卷十，页四。</li>
        </ol>
        <p><a id="fn3"></a><strong>胡安国</strong>弹劾王安中事，见《续资治通鉴》。</p>
        <div><a id="fn4"></a></div>
        <p>紧邻兄弟段落注释正文。</p>
        <p id="fn103"><a href="#ref103">[103]</a>　《晦庵先生朱文公文集》卷七一。</p>
        <h2 id="heading1">第一章</h2>
        <div id="huge">${'长'.repeat(6100)}</div>
      `
    }
  ];

  const c1 = extractFootnoteContent({ chapterIndex: 0, fragment: 'fn1' }, chapters, { sourceLinkId: 'ref1', linkText: '[12]' });
  assert.ok(c1);
  assert.equal(c1.chapterTitle, '注释');
  assert.match(c1.html, /<p>见《宋史》卷三百五十二。/);
  assert.doesNotMatch(c1.html, /\[12\]|↩|style=|color:red/);

  const c2 = extractFootnoteContent({ chapterIndex: 0, fragment: 'fn2' }, chapters, { sourceLinkId: 'ref2', linkText: '2' });
  assert.ok(c2);
  assert.match(c2.html, /^《初寮集》卷十，页四。/);
  assert.doesNotMatch(c2.html, /↩|class=/);

  const c3 = extractFootnoteContent({ chapterIndex: 0, fragment: 'fn3' }, chapters);
  assert.ok(c3);
  assert.match(c3.html, /<strong>胡安国<\/strong>/);

  const c4 = extractFootnoteContent({ chapterIndex: 0, fragment: 'fn4' }, chapters);
  assert.ok(c4);
  assert.match(c4.html, /紧邻兄弟段落注释正文。/);

  const c103 = extractFootnoteContent({ chapterIndex: 0, fragment: 'fn103' }, chapters, { sourceLinkId: 'ref103', linkText: '[103]' });
  assert.ok(c103);
  assert.match(c103.html, /^<p>《晦庵先生朱文公文集》卷七一。<\/p>$/);

  assert.equal(extractFootnoteContent({ chapterIndex: 0, fragment: 'heading1' }, chapters), null);
  assert.equal(extractFootnoteContent({ chapterIndex: 0, fragment: 'huge' }, chapters), null);
  assert.equal(extractFootnoteContent({ chapterIndex: 0, fragment: 'missing' }, chapters), null);
});

test('formatFootnoteLabel 与 computeFootnotePopoverPosition 正确处理边界与上下翻转', () => {
  assert.equal(formatFootnoteLabel(' [12] '), '12');
  assert.equal(formatFootnoteLabel('[103]'), '103');
  assert.equal(formatFootnoteLabel('【注 5】'), '5');
  assert.equal(formatFootnoteLabel('①'), '①');
  assert.equal(formatFootnoteLabel('注'), '');
  assert.equal(formatFootnoteLabel('这是一段过长的普通正文链接文字'), '');

  const below = computeFootnotePopoverPosition(
    { left: 400, top: 100, right: 424, bottom: 120, width: 24, height: 20 },
    { width: 320, height: 140 },
    { width: 1000, height: 700 }
  );
  assert.equal(below.placement, 'below');
  assert.equal(below.left, 252);
  assert.equal(below.top, 130);

  const above = computeFootnotePopoverPosition(
    { left: 10, top: 620, right: 34, bottom: 640, width: 24, height: 20 },
    { width: 320, height: 140 },
    { width: 1000, height: 700 }
  );
  assert.equal(above.placement, 'above');
  assert.equal(above.left, 16);
  assert.equal(above.top, 470);
});

test('protectInlineFootnoteMarkers 绑定前字、合并连续角标、处理代理对与超长边界并保持幂等', () => {
  const root = document.createElement('div');
  root.innerHTML = `
    <p id="p1">尊称张氏<sup><a href="#fn108">[108]</a></sup>，亦遭非议<a href="#fn109"><sup>[109]</sup></a>。</p>
    <p id="p2">无上标链接<a href="#fn1" data-epub-type="noteref">[1]</a>与普通标号<a href="#fn2">[2]</a></p>
    <p id="p3">连续角标<sup><a href="#a">[1]</a></sup><sup><a href="#b">[2]</a></sup></p>
    <p id="p4">short<sup><a href="#en1">[1]</a></sup> 与 supercalifragilistic<sup><a href="#en2">[2]</a></sup></p>
    <p id="p5">长上标<sup>这是一段超过十二个字符的长上标说明文字</sup></p>
    <p id="p6">生僻字𠀀<sup><a href="#ext">[3]</a></sup></p>
    <p id="p7"><sup><a href="#lead">[4]</a></sup>段首角标</p>
  `;

  protectInlineFootnoteMarkers(root);
  const firstSnapshot = root.innerHTML;
  protectInlineFootnoteMarkers(root);
  assert.equal(root.innerHTML, firstSnapshot, '重复调用应保持幂等');

  const p1Anchors = Array.from(root.querySelectorAll('#p1 [data-homura-note-anchor="true"]'));
  assert.deepEqual(p1Anchors.map(el => el.textContent), ['氏[108]', '议[109]']);
  assert.equal(root.querySelectorAll('#p1 [data-homura-noteref="true"]').length, 2);

  const p2Anchors = Array.from(root.querySelectorAll('#p2 [data-homura-note-anchor="true"]'));
  assert.deepEqual(p2Anchors.map(el => el.textContent), ['接[1]', '号[2]']);

  const p3Anchors = Array.from(root.querySelectorAll('#p3 [data-homura-note-anchor="true"]'));
  assert.equal(p3Anchors.length, 1);
  assert.equal(p3Anchors[0].textContent, '标[1][2]');

  const p4Anchors = Array.from(root.querySelectorAll('#p4 [data-homura-note-anchor="true"]'));
  assert.deepEqual(p4Anchors.map(el => el.textContent), ['short[1]']);
  const p4Refs = Array.from(root.querySelectorAll('#p4 [data-homura-noteref="true"]'));
  assert.equal(p4Refs.length, 2, '超长英文词旁的角标仍应自身防折断');

  assert.equal(root.querySelectorAll('#p5 [data-homura-noteref="true"]').length, 0, '超长上标不应强锁不换行');
  assert.equal(root.querySelectorAll('#p5 [data-homura-note-anchor="true"]').length, 0);

  const p6Anchor = root.querySelector('#p6 [data-homura-note-anchor="true"]');
  assert.ok(p6Anchor);
  assert.equal(p6Anchor.textContent, '𠀀[3]', '不应切碎 CJK 扩展区代理对');

  assert.equal(root.querySelectorAll('#p7 [data-homura-note-anchor="true"]').length, 0, '段首角标不强行前绑');
  assert.equal(root.querySelectorAll('#p7 [data-homura-noteref="true"]').length, 1);

  const htmlOut = protectInlineFootnoteMarkersHtml('<p>文本<span><sup><a href="#n1">[5]</a></sup></span></p>');
  assert.match(htmlOut, /data-homura-note-anchor="true"/);
  assert.match(htmlOut, /本<span[^>]*data-homura-noteref="true"/);

  const css = buildEpubUserOverrideCss();
  assert.match(css, /\[data-homura-note-anchor="true"\]/);
  assert.match(css, /white-space:\s*nowrap\s*!important/);
  assert.match(css, /word-break:\s*keep-all\s*!important/);
  assert.match(css, /overflow-wrap:\s*normal\s*!important/);
});
