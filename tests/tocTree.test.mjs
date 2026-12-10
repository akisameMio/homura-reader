import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  buildTocTree,
  collectActiveAncestorIds,
  computeDefaultCollapsedIds,
  flattenVisibleTocRows
} from '../src/services/tocTree.ts';
import {
  mapEpubOutlineToChapters,
  parseEpubNavToc,
  parseEpubNcxToc
} from '../src/services/epubOutline.ts';

function withDomParser(run) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const prev = globalThis.DOMParser;
  globalThis.DOMParser = dom.window.DOMParser;
  try {
    return run();
  } finally {
    globalThis.DOMParser = prev;
  }
}

test('buildTocTree normalizes skipped depth levels and annotates counts & active descendants', () => {
  const roots = buildTocTree([
    { id: 'c1', title: '第一章', depth: 0, payload: 1 },
    { id: 's1', title: '第一节', depth: 2, payload: 2 },
    { id: 'ss1', title: '小节一', depth: 3, isActive: true, payload: 3 },
    { id: 'c2', title: '第二章', depth: 0, payload: 4 }
  ]);

  assert.equal(roots.length, 2);
  assert.equal(roots[0].depth, 0);
  assert.equal(roots[0].descendantCount, 2);
  assert.equal(roots[0].hasActiveDescendant, true);
  assert.equal(roots[0].children[0].depth, 1);
  assert.equal(roots[0].children[0].children[0].depth, 2);
  assert.equal(roots[0].children[0].children[0].isActive, true);
  assert.deepEqual([...collectActiveAncestorIds(roots)], ['s1', 'c1']);
});

test('flattenVisibleTocRows computes rails and YouTube-style expand-toggle rows', () => {
  const roots = buildTocTree([
    { id: 'c1', title: '第一章', depth: 0, payload: 1 },
    { id: 'c1-1', title: '1.1 节', depth: 1, isActive: true, payload: 2 },
    { id: 'c1-2', title: '1.2 节', depth: 1, payload: 3 },
    { id: 'c2', title: '第二章', depth: 0, payload: 4 },
    { id: 'c2-1', title: '2.1 节', depth: 1, payload: 5 },
    { id: 'c2-2', title: '2.2 节', depth: 1, payload: 6 }
  ]);

  const collapsed = computeDefaultCollapsedIds(roots, { expandActivePath: true });
  // 当前阅读路径 c1 默认展开，非当前分支 c2 默认折叠
  assert.equal(collapsed.has('c1'), false);
  assert.equal(collapsed.has('c2'), true);

  const rows = flattenVisibleTocRows(roots, collapsed);
  assert.deepEqual(
    rows.map(r => [r.kind, r.key, r.depth, r.rails, r.isLastChild, r.hasChildRail, r.expanded]),
    [
      ['node', 'c1', 0, [], false, true, true],
      ['expand-toggle', 'c1::expand', 1, [true], false, false, true],
      ['node', 'c1-1', 1, [true], false, false, false],
      ['node', 'c1-2', 1, [true], true, false, false],
      ['node', 'c2', 0, [], true, true, false],
      ['expand-toggle', 'c2::expand', 1, [false], true, false, false]
    ]
  );
  assert.equal(rows[1].descendantCount, 2);
  assert.equal(rows[5].descendantCount, 2);
});

test('parseEpubNavToc & mapEpubOutlineToChapters preserve hierarchy and group-only nodes', () => {
  withDomParser(() => {
    const files = new Set(['OEBPS/Text/ch1.xhtml', 'OEBPS/Text/ch2.xhtml']);
    const archive = {
      resolvePath(candidates) {
        return candidates.find(c => files.has(c)) ?? null;
      },
      async readTexts() {
        return [];
      }
    };
    const navHtml = `
      <html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
        <body>
          <nav epub:type="toc">
            <ol>
              <li>
                <span>第一编</span>
                <ol>
                  <li><a href="Text/ch1.xhtml#s1">第一章 绪论</a></li>
                  <li><a href="Text/ch2.xhtml">第二章 正文</a></li>
                </ol>
              </li>
            </ol>
          </nav>
        </body>
      </html>
    `;
    const raw = parseEpubNavToc(archive, 'OEBPS/nav.xhtml', navHtml);
    assert.deepEqual(raw, [
      { title: '第一编', depth: 0 },
      { title: '第一章 绪论', sourcePath: 'OEBPS/Text/ch1.xhtml', fragment: 's1', depth: 1 },
      { title: '第二章 正文', sourcePath: 'OEBPS/Text/ch2.xhtml', depth: 1 }
    ]);

    const mapped = mapEpubOutlineToChapters(raw, [
      { sourcePath: 'OEBPS/Text/ch1.xhtml' },
      { sourcePath: 'OEBPS/Text/ch2.xhtml' }
    ]);
    assert.deepEqual(mapped, [
      { title: '第一编', depth: 0, chapterIndex: null },
      { title: '第一章 绪论', depth: 1, chapterIndex: 0, sourcePath: 'OEBPS/Text/ch1.xhtml', fragment: 's1' },
      { title: '第二章 正文', depth: 1, chapterIndex: 1, sourcePath: 'OEBPS/Text/ch2.xhtml' }
    ]);
  });
});

test('parseEpubNcxToc preserves nested navPoint hierarchy', () => {
  withDomParser(() => {
    const files = new Set(['Text/p1.xhtml', 'Text/p2.xhtml']);
    const archive = {
      resolvePath(candidates) {
        return candidates.find(c => files.has(c)) ?? null;
      },
      async readTexts() {
        return [];
      }
    };
    const ncxXml = `<?xml version="1.0" encoding="UTF-8"?>
      <ncx xmlns="http://www.daisy.org/z3986/2005/ncx/">
        <navMap>
          <navPoint id="np1">
            <navLabel><text>卷一</text></navLabel>
            <content src="Text/p1.xhtml"/>
            <navPoint id="np2">
              <navLabel><text>第一节</text></navLabel>
              <content src="Text/p2.xhtml#sec1"/>
            </navPoint>
          </navPoint>
        </navMap>
      </ncx>
    `;
    const raw = parseEpubNcxToc(archive, 'toc.ncx', ncxXml);
    assert.deepEqual(raw, [
      { title: '卷一', sourcePath: 'Text/p1.xhtml', depth: 0 },
      { title: '第一节', sourcePath: 'Text/p2.xhtml', fragment: 'sec1', depth: 1 }
    ]);
    const nested = '<navPoint><navLabel><text>章节</text></navLabel><content src="Text/p1.xhtml"/>'.repeat(80)
      + '</navPoint>'.repeat(80);
    const bounded = parseEpubNcxToc(archive, 'toc.ncx', `<ncx><navMap>${nested}</navMap></ncx>`);
    assert.equal(bounded.length, 64);
    assert.equal(bounded.at(-1).depth, 6);
    const unlabelled = parseEpubNcxToc(archive, 'toc.ncx', '<ncx><navMap><navPoint><navPoint><navLabel><text>子节</text></navLabel><content src="Text/p1.xhtml"/></navPoint></navPoint></navMap></ncx>');
    assert.deepEqual(unlabelled.map(item => item.title), ['子节']);
  });
});
