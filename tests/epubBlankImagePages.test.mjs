import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import {
  buildEpubColumnLayoutCss,
  isMediaOnlyElement,
  measureEpubChapterColumns,
  mountEpubChapterDom,
  resolveEpubColumnGeometry,
  resolveNonEmptyColumns
} from '../src/services/epubColumns.ts';
import { buildEpubUserOverrideCss } from '../src/services/epubCss.ts';

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevNodeFilter = globalThis.NodeFilter;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.NodeFilter = dom.window.NodeFilter;
  return {
    dom,
    cleanup() {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.NodeFilter = prevNodeFilter;
    }
  };
}

function makeRect(left, top, width, height) {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() { return this; }
  };
}

test('epub-end-sentinel has zero line-height and font-size to avoid trailing blank column', () => {
  const geometry = resolveEpubColumnGeometry(540, 720, false, 40);
  const css = buildEpubColumnLayoutCss(geometry);
  assert.match(css, /\.epub-end-sentinel\s*\{[^}]*line-height:\s*0/);
  assert.match(css, /\.epub-end-sentinel\s*\{[^}]*font-size:\s*0/);
  assert.match(css, /\.epub-end-sentinel\s*\{[^}]*height:\s*0/);
});

test('user override CSS neutralizes leading/trailing page breaks, image border-radius, and pure-media wrappers', () => {
  const css = buildEpubUserOverrideCss({ fontSize: 18, lineHeight: 1.68 });
  assert.match(css, /\.epub-doc\s*>\s*:first-child\s*\{[^}]*break-before:\s*auto\s*!important/);
  assert.match(css, /\.epub-doc\s*>\s*:first-child\s*\{[^}]*page-break-before:\s*auto\s*!important/);
  assert.match(css, /\.epub-doc\s*>\s*:last-child\s*\{[^}]*break-after:\s*auto\s*!important/);
  assert.match(css, /\.epub-doc\s+:is\(img,\s*svg\)\s*\{[^}]*border-radius:\s*0\s*!important/);
  assert.match(css, /\.epub-doc\[data-epub-media-only="true"\][^{]*\{[^}]*border-radius:\s*0\s*!important/);
  assert.match(css, /max-height:\s*var\(--reader-flow-height,\s*100%\)\s*!important/);
});

test('isMediaOnlyElement and mountEpubChapterDom tag pure image/SVG chapters accurately', () => {
  const { dom, cleanup } = setupDom();
  try {
    const host = dom.window.document.createElement('div');
    const shadowRoot = host.attachShadow({ mode: 'open' });

    // Pure img wrapper
    let mounted = mountEpubChapterDom(shadowRoot, '<div class="cover"><img src="blob:1" alt="封面" /></div>', 0);
    assert.equal(isMediaOnlyElement(mounted.doc), true);
    assert.equal(mounted.doc.getAttribute('data-epub-media-only'), 'true');

    // Pure SVG with <title> metadata text
    mounted = mountEpubChapterDom(
      shadowRoot,
      '<svg viewBox="0 0 800 1200"><title>Cover</title><image href="blob:2" /></svg>',
      1
    );
    assert.equal(isMediaOnlyElement(mounted.doc), true);
    assert.equal(mounted.doc.getAttribute('data-epub-media-only'), 'true');

    // Mixed text + image chapter
    mounted = mountEpubChapterDom(shadowRoot, '<p>第一章 正文内容</p><img src="blob:3" />', 2);
    assert.equal(isMediaOnlyElement(mounted.doc), false);
    assert.equal(mounted.doc.getAttribute('data-epub-media-only'), null);
  } finally {
    cleanup();
  }
});

test('resolveNonEmptyColumns filters blank leading, middle, and trailing columns around images', () => {
  const { dom, cleanup } = setupDom();
  try {
    const geometry = resolveEpubColumnGeometry(500, 700, false, 40); // stride = 540
    const columns = dom.window.document.createElement('div');
    const doc = dom.window.document.createElement('div');
    doc.innerHTML = '<div class="cover"><img id="img1" src="blob:1" /></div><div class="spacer"></div><img id="img2" src="blob:2" />';
    columns.appendChild(doc);

    // Without real layout (all zero rects), preserve all columns
    assert.deepEqual(resolveNonEmptyColumns(doc, columns, 3, geometry), [0, 1, 2]);

    // Mock real layout: col 0 is blank, col 1 has img1, col 2 is blank, col 3 has img2, col 4 is trailing blank
    columns.getBoundingClientRect = () => makeRect(0, 0, 500, 700);
    const img1 = doc.querySelector('#img1');
    const img2 = doc.querySelector('#img2');
    img1.getBoundingClientRect = () => makeRect(540, 0, 500, 700); // col 1
    img2.getBoundingClientRect = () => makeRect(1620, 0, 500, 700); // col 3

    assert.deepEqual(resolveNonEmptyColumns(doc, columns, 5, geometry), [1, 3]);
  } finally {
    cleanup();
  }
});

test('resolveNonEmptyColumns keeps columns containing visible text via Range rects', () => {
  const { dom, cleanup } = setupDom();
  try {
    const geometry = resolveEpubColumnGeometry(500, 700, false, 40); // stride = 540
    const columns = dom.window.document.createElement('div');
    const doc = dom.window.document.createElement('div');
    doc.innerHTML = '<p>Hello world</p><img id="img1" src="blob:1" />';
    columns.appendChild(doc);

    columns.getBoundingClientRect = () => makeRect(0, 0, 500, 700);
    doc.querySelector('#img1').getBoundingClientRect = () => makeRect(1080, 0, 500, 700); // col 2

    const origCreateRange = dom.window.document.createRange;
    dom.window.document.createRange = () => ({
      selectNodeContents() {},
      getClientRects() {
        return [makeRect(0, 20, 120, 24)]; // col 0
      }
    });
    try {
      assert.deepEqual(resolveNonEmptyColumns(doc, columns, 3, geometry), [0, 2]);
    } finally {
      dom.window.document.createRange = origCreateRange;
    }
  } finally {
    cleanup();
  }
});

test('measureEpubChapterColumns returns filtered columnIndices when chapter produces empty leading column', () => {
  const { dom, cleanup } = setupDom();
  try {
    const measurer = dom.window.document.createElement('div');
    dom.window.document.body.appendChild(measurer);
    const geometry = resolveEpubColumnGeometry(500, 700, false, 40); // stride = 540
    const book = { id: 'b1', format: 'epub', chapters: [] };
    const chapter = {
      title: 'Cover',
      shadowHtml: '<div id="cover-wrap" style="page-break-before: always"><img id="cover-img" src="blob:cover" /></div>'
    };

    const origGetRect = dom.window.Element.prototype.getBoundingClientRect;
    const origScrollWidth = Object.getOwnPropertyDescriptor(dom.window.HTMLElement.prototype, 'scrollWidth');
    Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get() {
        return this.classList?.contains('epub-columns') ? 1040 : 0; // 2 columns (500 + 40 + 500)
      }
    });
    dom.window.Element.prototype.getBoundingClientRect = function patchedRect() {
      if (this.classList?.contains('epub-columns')) return makeRect(0, 0, 500, 700);
      if (this.id === 'cover-img') return makeRect(540, 0, 500, 700); // col 1 only
      if (this.id === 'cover-wrap') return makeRect(0, 0, 500, 700); // anchor on skipped col 0
      if (this.hasAttribute?.('data-epub-end')) return makeRect(1040, 700, 0, 0);
      return makeRect(0, 0, 0, 0);
    };

    try {
      const result = measureEpubChapterColumns(book, chapter, 0, measurer, geometry, { fontSize: 18, lineHeight: 1.68 });
      assert.equal(result.columnCount, 1);
      assert.deepEqual(result.columnIndices, [1]);
      // Anchor on empty col 0 maps forward to occupied col 1
      assert.deepEqual(result.anchorsByColumn.get(1), ['cover-wrap', 'cover-img']);
    } finally {
      dom.window.Element.prototype.getBoundingClientRect = origGetRect;
      if (origScrollWidth) Object.defineProperty(dom.window.HTMLElement.prototype, 'scrollWidth', origScrollWidth);
    }
  } finally {
    cleanup();
  }
});
