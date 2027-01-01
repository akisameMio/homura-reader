import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createPinia, disposePinia } from 'pinia';
import { useUiStore } from '../src/stores/ui.ts';
import {
  clampPreviewPan,
  computeFittedRect,
  computeRenderedImageRect,
  computeSourceTransform,
  readerImageAtPoint,
  resolvePreviewGesture,
  rubberBandRange,
  shouldDismissImagePreview,
  shouldOpenPreviewOnTap
} from '../src/services/readerImagePreview.ts';

test('预览退场期间保持阅读手势锁定，退场结束后解锁', () => {
  const { window } = new JSDOM();
  const previousDocument = globalThis.document;
  globalThis.document = window.document;
  const pinia = createPinia();
  try {
    const ui = useUiStore(pinia);
    const target = { src: 'blob:page', sourceEl: null, naturalWidth: 800, naturalHeight: 1200 };
    ui.openImagePreview(target);
    ui.closeImagePreview();
    ui.closeImagePreview();
    assert.equal(ui.imagePreviewClosing, true);
    assert.equal(ui.imagePreview, target);
    assert.equal(ui.readerDrawerOpen, true);
    ui.clearImagePreview();
    assert.equal(ui.readerDrawerOpen, false);
    ui.openImagePreview(target);
    assert.equal(ui.imagePreviewClosing, false);
  } finally {
    disposePinia(pinia);
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    window.close();
  }
});

test('顶栏与图片预览进出场同步标记书签/关闭图标切换状态', () => {
  const { window } = new JSDOM();
  const previousDocument = globalThis.document;
  globalThis.document = window.document;
  const pinia = createPinia();
  try {
    const ui = useUiStore(pinia);
    const target = { src: 'blob:page', sourceEl: null, naturalWidth: 800, naturalHeight: 1200 };

    ui.showChrome();
    assert.equal(ui.readerChromeVisible, true);

    ui.openImagePreview(target);
    assert.equal(ui.imagePreviewChromeMorph, 'opening');
    assert.equal(ui.readerChromeVisible, false);

    ui.clearImagePreviewChromeMorph();
    assert.equal(ui.imagePreviewChromeMorph, 'idle');

    ui.revealChromeFromImagePreview();
    assert.equal(ui.imagePreviewChromeMorph, 'closing');
    assert.equal(ui.readerChromeVisible, true);

    ui.clearImagePreviewChromeMorph();
    assert.equal(ui.imagePreviewChromeMorph, 'idle');

    ui.clearImagePreview();
    ui.hideChrome();
    ui.openImagePreview(target);
    assert.equal(ui.imagePreviewChromeMorph, 'idle');
  } finally {
    disposePinia(pinia);
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
    window.close();
  }
});

test('computeFittedRect 与 computeSourceTransform 准确对齐原图飞入几何', () => {
  const fitted = computeFittedRect(400, 800, 1000, 500);
  assert.deepEqual(fitted, { left: 0, top: 300, width: 400, height: 200 });

  const from = computeSourceTransform({ left: 100, top: 150, width: 200, height: 100 }, fitted);
  assert.equal(from.tx, 0);
  assert.equal(from.ty, -200);
  assert.equal(from.scale, 0.5);
});

test('clampPreviewPan 与 rubberBandRange 在缩放状态下正确限制边界并施加阻尼', () => {
  const locked = clampPreviewPan(80, -60, 1, 300, 500, 400, 800);
  assert.equal(locked.tx, 0);
  assert.equal(locked.ty, 0);

  const zoomed = clampPreviewPan(500, -500, 2, 300, 500, 400, 800);
  assert.equal(zoomed.maxX, 100);
  assert.equal(zoomed.maxY, 100);
  assert.equal(zoomed.tx, 100);
  assert.equal(zoomed.ty, -100);

  assert.equal(rubberBandRange(50, -100, 100), 50);
  assert.ok(rubberBandRange(220, -100, 100, 120) > 100 && rubberBandRange(220, -100, 100, 120) < 220);
});

test('shouldDismissImagePreview 同时支持下滑位移与甩手速度判定', () => {
  assert.equal(shouldDismissImagePreview(-20, 1, 800), false);
  assert.equal(shouldDismissImagePreview(40, 0.1, 800), false);
  assert.equal(shouldDismissImagePreview(140, 0.1, 800), true);
  assert.equal(shouldDismissImagePreview(36, 0.7, 800), true);
});

test('readerImageAtPoint 命中有效插图并按宽度区分单击预览与边缘翻页', () => {
  const { window } = new JSDOM('<div id="stage"><img id="pic" src="blob:demo" /><img id="manga" class="manga-page-img object-contain" src="blob:page" /></div>');
  try {
    const stage = window.document.querySelector('#stage');
    const pic = window.document.querySelector('#pic');
    const manga = window.document.querySelector('#manga');
    const bounds = { left: 0, top: 0, width: 400, height: 800 };
    Object.defineProperty(pic, 'naturalWidth', { value: 600 });
    Object.defineProperty(pic, 'naturalHeight', { value: 400 });
    pic.getBoundingClientRect = () => ({ left: 50, top: 100, right: 350, bottom: 300, width: 300, height: 200 });
    Object.defineProperty(manga, 'naturalWidth', { value: 800 });
    Object.defineProperty(manga, 'naturalHeight', { value: 1200 });
    manga.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800 });

    // 竖屏 object-fit: contain 实际画面位于 y: [100, 700]，上下留白不命中
    assert.equal(readerImageAtPoint(stage, 200, 50), null);
    assert.equal(readerImageAtPoint(stage, 200, 750), null);

    const hitManga = readerImageAtPoint(stage, 200, 400);
    assert.equal(hitManga?.src, 'blob:page');
    assert.equal(hitManga?.isMangaImage, true);
    assert.equal(shouldOpenPreviewOnTap(hitManga, 200, 400, bounds), true);
    assert.equal(shouldOpenPreviewOnTap(hitManga, 40, 400, bounds), false);
    assert.equal(shouldOpenPreviewOnTap(hitManga, 200, 110, bounds), false);

    manga.getBoundingClientRect = () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 });
    const hitPic = readerImageAtPoint(stage, 200, 200);
    assert.equal(hitPic?.src, 'blob:demo');
    assert.equal(hitPic?.isMangaImage, false);
    assert.equal(shouldOpenPreviewOnTap(hitPic, 60, 200, bounds), true);

    pic.getBoundingClientRect = () => ({ left: 0, top: 100, right: 360, bottom: 300, width: 360, height: 200 });
    assert.equal(shouldOpenPreviewOnTap(hitPic, 30, 200, bounds), false);
    assert.equal(shouldOpenPreviewOnTap(hitPic, 200, 200, bounds), true);
  } finally {
    window.close();
  }
});

test('双页漫画按 object-position 贴合真实纸面热区，左右留白不误触发预览', () => {
  const { window } = new JSDOM('<div id="stage"><img id="left" class="manga-page-img object-contain object-right" src="blob:left" /><img id="right" class="manga-page-img object-contain object-left" src="blob:right" /></div>');
  try {
    const stage = window.document.querySelector('#stage');
    const left = window.document.querySelector('#left');
    const right = window.document.querySelector('#right');
    for (const img of [left, right]) {
      Object.defineProperty(img, 'naturalWidth', { value: 600 });
      Object.defineProperty(img, 'naturalHeight', { value: 1000 });
    }
    left.getBoundingClientRect = () => ({ left: 0, top: 0, right: 720, bottom: 900, width: 720, height: 900 });
    right.getBoundingClientRect = () => ({ left: 720, top: 0, right: 1440, bottom: 900, width: 720, height: 900 });

    assert.deepEqual(computeRenderedImageRect(left), { left: 180, top: 0, width: 540, height: 900 });
    assert.deepEqual(computeRenderedImageRect(right), { left: 720, top: 0, width: 540, height: 900 });
    assert.equal(readerImageAtPoint(stage, 100, 450), null);
    assert.equal(readerImageAtPoint(stage, 400, 450)?.src, 'blob:left');
    assert.equal(readerImageAtPoint(stage, 1000, 450)?.src, 'blob:right');
    assert.equal(readerImageAtPoint(stage, 1320, 450), null);
  } finally {
    window.close();
  }
});

test('readerImageAtPoint 穿透 Shadow DOM 命中可见栏插图并忽略屏外栏插图', () => {
  const { window } = new JSDOM('<div id="stage"></div>');
  try {
    const stage = window.document.querySelector('#stage');
    const host = window.document.createElement('div');
    host.className = 'epub-column-host';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div class="epub-viewport"><div class="epub-columns"><div class="epub-doc"><img id="vis" src="blob:vis" /><img id="off" src="blob:off" /></div></div></div>';
    stage.appendChild(host);

    const viewport = shadow.querySelector('.epub-viewport');
    viewport.getBoundingClientRect = () => ({ left: 0, right: 300, top: 0, bottom: 500, width: 300, height: 500 });

    const vis = shadow.querySelector('#vis');
    Object.defineProperty(vis, 'naturalWidth', { value: 400 });
    Object.defineProperty(vis, 'naturalHeight', { value: 300 });
    vis.getBoundingClientRect = () => ({ left: 20, top: 80, right: 220, bottom: 230, width: 200, height: 150 });

    const off = shadow.querySelector('#off');
    Object.defineProperty(off, 'naturalWidth', { value: 400 });
    Object.defineProperty(off, 'naturalHeight', { value: 300 });
    off.getBoundingClientRect = () => ({ left: 360, top: 80, right: 560, bottom: 230, width: 200, height: 150 });

    assert.equal(readerImageAtPoint(stage, 100, 150)?.src, 'blob:vis');
    assert.equal(readerImageAtPoint(stage, 420, 150), null);
  } finally {
    window.close();
  }
});

test('readerImageAtPoint 穿透纵向滚动 .epub-shadow-host（无 .epub-viewport）命中插图', () => {
  const { window } = new JSDOM('<div id="scroll-stage"></div>');
  try {
    const stage = window.document.querySelector('#scroll-stage');
    const host = window.document.createElement('div');
    host.className = 'epub-shadow-host epub-scroll-host';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<div class="epub-doc"><img id="illus" src="blob:scroll-illus" /></div>';
    stage.appendChild(host);

    host.getBoundingClientRect = () => ({ left: 0, right: 360, top: 0, bottom: 800, width: 360, height: 800 });
    const illus = shadow.querySelector('#illus');
    Object.defineProperty(illus, 'naturalWidth', { value: 600 });
    Object.defineProperty(illus, 'naturalHeight', { value: 400 });
    illus.getBoundingClientRect = () => ({ left: 30, top: 120, right: 330, bottom: 320, width: 300, height: 200 });

    assert.equal(readerImageAtPoint(stage, 150, 200)?.src, 'blob:scroll-illus');
    assert.equal(readerImageAtPoint(stage, 150, 500), null);
  } finally {
    window.close();
  }
});


test('漫画类书籍预览手势按平台区分：桌面鼠标双击，安卓触屏长按，其余维持轻点', () => {
  assert.equal(resolvePreviewGesture({ mangaBook: true, pointerType: 'mouse', isAndroid: false }), 'double-click');
  assert.equal(resolvePreviewGesture({ mangaBook: true, pointerType: 'mouse', isAndroid: true }), 'double-click');
  assert.equal(resolvePreviewGesture({ mangaBook: true, pointerType: 'touch', isAndroid: true }), 'long-press');
  assert.equal(resolvePreviewGesture({ mangaBook: true, pointerType: 'pen', isAndroid: true }), 'tap');
  assert.equal(resolvePreviewGesture({ mangaBook: true, pointerType: 'touch', isAndroid: false }), 'tap');
  assert.equal(resolvePreviewGesture({ mangaBook: false, pointerType: 'mouse', isAndroid: false }), 'tap');
  assert.equal(resolvePreviewGesture({ mangaBook: false, pointerType: 'touch', isAndroid: true }), 'tap');
});
