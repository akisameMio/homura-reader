import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createPinia, setActivePinia, disposePinia } from 'pinia';
import { registerHooks } from 'node:module';
import { useSettingsStore } from '../src/stores/settings.ts';
import { TRANSITION_OPTIONS, useThemeStore } from '../src/stores/theme.ts';
import { HomuraStore } from '../src/services/storage.ts';

// Node 不处理 Vite 的静态资源查询，沿用导入测试里的 worker 地址替身。
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});
const { useReaderStore } = await import('../src/stores/reader.ts');
const { useShelfStore } = await import('../src/stores/shelf.ts');
const { buildActivePages } = await import('../src/services/pagination.ts');

async function fixture(run, saved = {}) {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  const globals = ['window', 'document', 'localStorage', 'Node', 'NodeFilter', 'getComputedStyle', 'requestIdleCallback', 'cancelIdleCallback'];
  const original = new Map(globals.map(key => [key, globalThis[key]]));
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage,
    Node: dom.window.Node, NodeFilter: dom.window.NodeFilter, getComputedStyle: dom.window.getComputedStyle.bind(dom.window)
  });
  window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
  const pinia = createPinia();setActivePinia(pinia);
  const theme = useThemeStore(), settings = useSettingsStore(), reader = useReaderStore(), shelf = useShelfStore();
  const records = [];
  const saveProgress = HomuraStore.saveProgress;
  HomuraStore.saveProgress = async record => { records.push(structuredClone(record)); };
  const measurer = document.createElement('div');
  Object.defineProperties(measurer, {
    scrollHeight: { get() { return this.textContent.length * 3; } },
    scrollWidth: { get() { return this.textContent.length * 2; } }
  });
  document.body.appendChild(measurer);
  reader.measurerEl = measurer;
  try {
    await run({ reader, settings, theme, shelf, records });
  } finally {
    reader.closeReader();
    HomuraStore.saveProgress = saveProgress;
    disposePinia(pinia);
    dom.window.close();
    for (const [key, value] of original) {
      if (value === undefined) delete globalThis[key];else globalThis[key] = value;
    }
  }
}

function setSampleBooks(shelf, books) {
  shelf.library = [];
  for (const book of books.slice().reverse()) shelf.addSampleBook(() => structuredClone(book));
}

function manga(id = 'manga') {
  return { id, type: 'manga', format: 'images', pageItems: Array.from({ length: 6 }, (_, index) => ({ url: `page-${index}.webp` })) };
}

function setCollectionBooks(shelf) {
  const ids = ['a', 'b', 'c'];
  setSampleBooks(shelf, ids.map(id => ({ ...manga(id), title: id })));
  shelf.collections = [{ id: 'collection', title: '书库', bookIds: ids }];
}

test('书库内分页阅读在首尾跨页停留，仍可手动切书并恢复进度', () => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 1440;
  setCollectionBooks(shelf);
  assert.equal(await reader.openBook('b'), true);
  reader.setSpreadCount(2);
  reader.toggleCoverOffset();
  reader.setDirection('rtl');
  assert.equal(reader.effectiveDouble, true);
  assert.equal(reader.atFirstPage, true);
  await reader.goPrevPage();
  assert.equal(reader.currentBook.id, 'b');
  assert.equal(reader.currentIndex, 0);

  const lastSpread = reader.activePages.length - 2;
  reader.jumpToPage(lastSpread);
  assert.equal(reader.atLastPage, true);
  await reader.goNextPage();
  assert.equal(reader.currentBook.id, 'b');
  assert.equal(reader.currentIndex, lastSpread);

  shelf.setProgressRecord({ id: 'c', ratio: 0.6 });
  assert.equal(await reader.openCollectionBook('c'), true);
  assert.equal(reader.currentBook.id, 'c');
  assert.equal(reader.currentIndex, 3);
}));

test('书库内长卷阅读在顶部和底部继续滚动时仍留在当前书', () => fixture(async ({ reader, shelf }) => {
  setCollectionBooks(shelf);
  assert.equal(await reader.openBook('b'), true);
  reader.setDirection('vertical');
  reader.webtoonBounds = { atStart: true, atEnd: false };
  assert.equal(reader.atFirstPage, true);
  await reader.goPrevPage();
  assert.equal(reader.currentBook.id, 'b');
  assert.equal(reader.currentIndex, 0);

  const lastIndex = reader.activePages.length - 1;
  reader.onSliderInput(lastIndex);
  reader.webtoonBounds = { atStart: false, atEnd: true };
  assert.equal(reader.atLastPage, true);
  await reader.goNextPage();
  assert.equal(reader.currentBook.id, 'b');
  assert.equal(reader.currentIndex, lastIndex);
}));

test('翻页方式包含平移与条漫，旧无动画偏好回退分页滑动', () => fixture(({ theme }) => {
  assert.deepEqual(TRANSITION_OPTIONS.map(option => [option.value, option.label]), [
    ['slide', '滑动'], ['curl', '卷页'], ['fade', '淡入'], ['push', '平移'], ['scroll', '条漫']
  ]);
  assert.equal(theme.transitionStyle, 'slide');
}, { homura_transition_style: 'none' }));

test('旧版手动阅读方向保留，切回按类型后只影响没有排版记录的新书', () => fixture(async ({ settings, reader, shelf }) => {
  setSampleBooks(shelf, [manga('manual'), manga('automatic'), manga('scroll')]);
  assert.equal(settings.readerDefaults.directionByBook, false);
  assert.equal(await reader.openBook('manual'), true);
  assert.equal(reader.layoutConfig.direction, 'ltr');
  settings.setDefaultReadingDirection('auto');
  assert.equal(await reader.openBook('automatic'), true);
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(await reader.openBook('manual'), true);
  assert.equal(reader.layoutConfig.direction, 'ltr');
  settings.setDefaultReadingDirection('ltr');
  settings.setTransitionStyle('scroll');
  assert.equal(await reader.openBook('scroll'), true);
  assert.equal(reader.layoutConfig.direction, 'vertical');
  assert.equal(reader.layoutConfig.pagedDirection, 'ltr');
}, { homura_reader_defaults: JSON.stringify({ direction: 'ltr', pagedDirection: 'ltr' }) }));

test('设置页滚动默认值持久化，切回分页恢复 RTL，旧纵向默认值仍识别为滚动', () => fixture(({ settings, theme }) => {
  assert.equal(settings.transitionStyle, 'scroll');
  settings.setTransitionStyle('curl');
  assert.equal(settings.readerDefaults.direction, 'rtl');
  settings.setTransitionStyle('scroll');
  assert.equal(theme.transitionStyle, 'curl');
  assert.equal(settings.readerDefaults.direction, 'vertical');
  const saved = JSON.parse(localStorage.getItem('homura_reader_defaults'));
  assert.equal(saved.direction, 'vertical');
  assert.equal(saved.pagedDirection, 'rtl');
  settings.setTransitionStyle('fade');
  assert.equal(settings.readerDefaults.direction, 'rtl');
  assert.equal(settings.transitionStyle, 'fade');
  settings.setTransitionStyle('scroll');
  settings.resetReaderDefaults();
  assert.equal(settings.readerDefaults.direction, 'ltr');
}, { homura_reader_defaults: JSON.stringify({ direction: 'vertical', pagedDirection: 'rtl' }) }));

test('漫画滚动复用按屏滚动与进度跳转，重开保存滚动模式及原来的左右方向', () => fixture(async ({ reader, settings, shelf, records }) => {
  setSampleBooks(shelf, [manga(), manga('other')]);
  assert.equal(await reader.openBook('manga'), true);
  reader.setDirection('rtl');
  reader.setTransitionStyle('scroll');
  assert.equal(reader.transitionStyle, 'scroll');
  assert.equal(reader.layoutConfig.direction, 'vertical');
  assert.equal(settings.readerDefaults.direction, 'ltr');
  const movements = [], targets = [];
  reader.webtoonScrollBy = direction => movements.push(direction);
  reader.webtoonScrollTo = index => targets.push(index);
  reader.goNextPage();reader.goPrevPage();reader.onSliderInput(3);
  assert.deepEqual(movements, [1, -1]);
  assert.deepEqual(targets, [3]);
  reader.setWebtoonFit('wide');
  reader.closeReader();
  assert.equal(records.at(-1).layout.direction, 'vertical');
  assert.equal(records.at(-1).layout.pagedDirection, 'rtl');
  assert.equal(await reader.openBook('manga'), true);
  assert.equal(reader.transitionStyle, 'scroll');
  assert.equal(reader.currentIndex, 3);
  assert.equal(reader.layoutConfig.webtoonFit, 'wide');
  reader.setTransitionStyle('curl');
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.transitionStyle, 'curl');
  assert.equal(await reader.openBook('other'), true);
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.transitionStyle, 'curl');
}));

test('旧条漫记录继续纵向阅读，默认滚动仅用于没有排版记忆的新书', () => fixture(async ({ reader, settings, shelf }) => {
  setSampleBooks(shelf, [manga('old-scroll'), manga('old-paged'), manga('new')]);
  shelf.progressMap = {
    'old-scroll': { id: 'old-scroll', type: 'manga', ratio: 0.4, layout: { direction: 'vertical' } },
    'old-paged': { id: 'old-paged', type: 'manga', ratio: 0, layout: { direction: 'rtl' } }
  };
  settings.setTransitionStyle('scroll');
  assert.equal(await reader.openBook('old-scroll'), true);
  assert.equal(reader.transitionStyle, 'scroll');
  assert.equal(reader.currentIndex, 2);
  reader.setTransitionStyle('slide');
  assert.equal(reader.layoutConfig.direction, 'ltr');
  assert.equal(await reader.openBook('old-paged'), true);
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.transitionStyle, 'slide');
  assert.equal(await reader.openBook('new'), true);
  assert.equal(reader.transitionStyle, 'scroll');
}));

test('小说切换滚动后按章节展开，切回分页和再次打开保留所在章节', () => fixture(async ({ reader, shelf }) => {
  setSampleBooks(shelf, [{
    id: 'novel', type: 'novel', format: 'txt',
    chapters: Array.from({ length: 3 }, (_, index) => ({ title: `章节 ${index}`, htmlContent: `<p>${`第${index}章的故事。`.repeat(180)}</p>` }))
  }]);
  assert.equal(await reader.openBook('novel'), true);
  assert.ok(reader.activePages.length > 3);
  reader.currentIndex = reader.activePages.findIndex(page => page.chapterIndex === 1);
  reader.setDirection('rtl');
  reader.setTransitionStyle('scroll');
  assert.equal(reader.activePages.length, 3);
  assert.equal(reader.currentIndex, 1);
  assert.match(reader.activePages[1].html, /第1章的故事/);
  reader.onSliderInput(2);
  reader.setTransitionStyle('fade');
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 2);
  reader.setTransitionStyle('scroll');
  reader.closeReader();
  assert.equal(await reader.openBook('novel'), true);
  assert.equal(reader.transitionStyle, 'scroll');
  assert.equal(reader.currentIndex, 2);
  reader.setTransitionStyle('invalid');
  assert.equal(reader.transitionStyle, 'scroll');
}));

test('竖排文字按书保存、重开恢复，切换横竖排保留所在章节且不改左右方向', () => fixture(async ({ reader, settings, shelf, records }) => {
  setSampleBooks(shelf, [{
    id: 'vertical-novel', type: 'novel', format: 'epub',
    chapters: Array.from({ length: 3 }, (_, index) => ({ title: `章节 ${index}`, htmlContent: `<p>${`第${index}章的故事。`.repeat(100)}</p>` }))
  }, manga('bitmap')]);
  assert.equal(await reader.openBook('vertical-novel'), true);
  assert.equal(reader.layoutConfig.verticalText, false);
  reader.currentIndex = reader.activePages.findIndex(page => page.chapterIndex === 1);
  reader.setDirection('rtl');
  reader.setVerticalText(true);
  assert.equal(reader.layoutConfig.verticalText, true);
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 1);
  assert.equal(reader.measurerEl.style.writingMode, 'vertical-rl');
  assert.equal(settings.readerDefaults.verticalText, false);
  reader.closeReader();
  assert.equal(records.at(-1).layout.verticalText, true);
  assert.equal(await reader.openBook('vertical-novel'), true);
  assert.equal(reader.layoutConfig.verticalText, true);
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 1);
  reader.setTransitionStyle('scroll');
  reader.setVerticalText(false);
  assert.equal(reader.layoutConfig.verticalText, true);
  reader.setTransitionStyle('curl');
  assert.equal(reader.measurerEl.style.writingMode, 'vertical-rl');
  reader.setVerticalText(false);
  assert.equal(reader.measurerEl.style.writingMode, 'horizontal-tb');
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 1);
  assert.equal(await reader.openBook('bitmap'), true);
  reader.setVerticalText(true);
  assert.equal(reader.layoutConfig.verticalText, false);
}));

test('竖排默认值只给未保存该选项的作品，已有横排记录不被覆盖', () => fixture(async ({ reader, settings, shelf }) => {
  assert.equal(settings.readerDefaults.verticalText, false);
  settings.setReaderDefault('verticalText', true);
  assert.equal(JSON.parse(localStorage.getItem('homura_reader_defaults')).verticalText, true);
  const novel = id => ({ id, type: 'novel', format: 'txt', chapters: [{ title: '第一章', htmlContent: '<p>正文。</p>' }] });
  setSampleBooks(shelf, [novel('new'), novel('horizontal')]);
  shelf.progressMap = { horizontal: { id: 'horizontal', ratio: 0, layout: { verticalText: false } } };
  assert.equal(await reader.openBook('new'), true);
  assert.equal(reader.layoutConfig.verticalText, true);
  assert.equal(await reader.openBook('horizontal'), true);
  assert.equal(reader.layoutConfig.verticalText, false);
}));

test('跟随原书排版默认开启、按书保存并可在精排与统一排版间切换，非流式 EPUB 忽略该开关', () => fixture(async ({ reader, settings, shelf, records }) => {
  setSampleBooks(shelf, [{
    id: 'shadow-epub', type: 'novel', format: 'epub',
    chapters: Array.from({ length: 3 }, (_, index) => ({
      title: `章节 ${index}`,
      htmlContent: `<p>${`第${index}章正文。`.repeat(80)}</p>`,
      shadowHtml: `<p class="book-p">${`第${index}章原书正文。`.repeat(80)}</p>`
    }))
  }, {
    id: 'plain-txt', type: 'novel', format: 'txt',
    chapters: [{ title: '第一章', htmlContent: '<p>纯文本正文。</p>' }]
  }]);

  assert.equal(settings.readerDefaults.followBookLayout, true);
  assert.equal(await reader.openBook('shadow-epub'), true);
  assert.equal(reader.layoutConfig.followBookLayout, true);
  assert.equal(reader.activePages[0].type, 'epub-column');

  reader.currentIndex = reader.activePages.findIndex(page => page.chapterIndex === 1);
  reader.setFollowBookLayout(false);
  assert.equal(reader.layoutConfig.followBookLayout, false);
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 1);
  assert.notEqual(reader.activePages[0].type, 'epub-column');

  reader.closeReader();
  assert.equal(records.at(-1).layout.followBookLayout, false);
  assert.equal(await reader.openBook('shadow-epub'), true);
  assert.equal(reader.layoutConfig.followBookLayout, false);
  assert.notEqual(reader.activePages[0].type, 'epub-column');

  reader.setFollowBookLayout(true);
  assert.equal(reader.layoutConfig.followBookLayout, true);
  assert.equal(reader.activePages[0].type, 'epub-column');

  assert.equal(await reader.openBook('plain-txt'), true);
  assert.equal(reader.layoutConfig.followBookLayout, true);
  reader.setFollowBookLayout(false);
  assert.equal(reader.layoutConfig.followBookLayout, true);
}));

test('跟随原书排版默认值只作用于无排版记录的新书，已有记录不被覆盖', () => fixture(async ({ reader, settings, shelf }) => {
  settings.setReaderDefault('followBookLayout', false);
  assert.equal(JSON.parse(localStorage.getItem('homura_reader_defaults')).followBookLayout, false);
  const epub = id => ({
    id, type: 'novel', format: 'epub',
    chapters: [{ title: '第一章', htmlContent: '<p>正文。</p>', shadowHtml: '<p>原书。</p>' }]
  });
  setSampleBooks(shelf, [epub('new-epub'), epub('saved-epub')]);
  shelf.progressMap = { 'saved-epub': { id: 'saved-epub', ratio: 0, layout: { followBookLayout: true } } };

  assert.equal(await reader.openBook('new-epub'), true);
  assert.equal(reader.layoutConfig.followBookLayout, false);
  assert.notEqual(reader.activePages[0].type, 'epub-column');

  assert.equal(await reader.openBook('saved-epub'), true);
  assert.equal(reader.layoutConfig.followBookLayout, true);
  assert.equal(reader.activePages[0].type, 'epub-column');
}));

test('小说实际单双页与分页测量共用断点，899px 不会把两页挤入单页宽度', () => fixture(async ({ reader, shelf }) => {
  setSampleBooks(shelf, [{ id: 'geometry', type: 'novel', format: 'txt', chapters: [{ title: '第一章', htmlContent: '<p>正文。</p>' }] }]);
  assert.equal(await reader.openBook('geometry'), true);
  reader.layoutConfig.coverOffset = false;
  for (const [width, double] of [[390, false], [899, false], [900, true], [1440, true]]) {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
    reader.getSpreadPair(0);
    assert.equal(reader.effectiveDouble, double, `宽度 ${width}`);
  }
}));

test('EPUB 跨章脚注跳转可返回，滚动模式接收精确锚点，坏链接不改页码', () => fixture(async ({ reader, shelf }) => {
  setSampleBooks(shelf, [{ id: 'epub-links', type: 'epub', format: 'epub', chapters: [
    { sourcePath: 'OPS/Text/one.xhtml', title: '正文', htmlContent: '<p id="ref">正文与脚注引用。</p>' },
    { sourcePath: 'OPS/Notes/two.xhtml', title: '注释', htmlContent: '<p>开头</p><p id="note">脚注内容。</p>' }
  ] }]);
  assert.equal(await reader.openBook('epub-links'), true);
  reader.followEpubLink('../Notes/two.xhtml#note', 0);
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 1);
  assert.ok(reader.canReturnToPreviousLocation);
  reader.returnToPreviousLocation();
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 0);
  reader.followEpubLink('../Notes/two.xhtml#missing', 0);
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 0);
  reader.setTransitionStyle('scroll');
  const calls = [];
  reader.webtoonScrollTo = (...args) => calls.push(args);
  reader.followEpubLink('../Notes/two.xhtml#note', 0);
  assert.deepEqual(calls.at(-1), [1, 'note']);
}));

test('跳读五秒后不再执行返回原位置', t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  setSampleBooks(shelf, [manga('return-timeout')]);
  assert.equal(await reader.openBook('return-timeout'), true);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  reader.jumpToPage(3);
  assert.equal(reader.previousLocation.expiresAt, now + 5000);
  now += 5000;
  reader.returnToPreviousLocation();
  assert.equal(reader.currentIndex, 3);
  assert.equal(reader.previousLocation, null);
}));

function paginationClock(t, { timerFallback = false } = {}) {
  let time = 0;
  let cost = 0;
  let nextId = 0;
  const tasks = new Map();
  const enqueue = (callback, timer = false) => {
    const id = ++nextId * (timer ? -1 : 1);
    tasks.set(id, callback);
    return id;
  };
  t.mock.method(performance, 'now', () => (time += cost));
  const { setTimeout, clearTimeout } = window;
  t.mock.method(window, 'setTimeout', (callback, delay, ...args) => delay === 16
    ? enqueue(callback, true) : setTimeout.call(window, callback, delay, ...args));
  t.mock.method(window, 'clearTimeout', id => { if (!tasks.delete(id)) clearTimeout.call(window, id); });
  if (timerFallback) {
    delete globalThis.requestIdleCallback;
    delete globalThis.cancelIdleCallback;
  } else {
    globalThis.requestIdleCallback = (callback, options) => {
      assert.equal(options.timeout, 220);
      return enqueue(callback);
    };
    globalThis.cancelIdleCallback = id => tasks.delete(id);
  }
  function slice({ stepCost = 0, advance = 0, remaining = 0, didTimeout = false } = {}) {
    assert.equal(tasks.size, 1);
    const [id, callback] = tasks.entries().next().value;
    tasks.delete(id);
    time += advance;
    cost = stepCost;
    try { callback({ didTimeout, timeRemaining: () => remaining }); } finally { cost = 0; }
  }
  function until(condition) {
    for (let i = 0; i < 500 && !condition(); i++) slice({ stepCost: 2 });
    assert.ok(condition(), '分页应在有限切片内推进');
  }
  return { tasks, slice, until };
}

function paginationBook(id, html = {}) {
  return { id, type: 'novel', format: 'epub', chapters: Array.from({ length: 9 }, (_, index) => ({
    title: `第 ${index + 1} 章`,
    sourcePath: `chapter-${index}.xhtml`,
    htmlContent: `${html[index] ?? ''}<p id="note-${index}">章节 ${index} 内容。</p>`
  })) };
}

function assertFinalPagination(reader) {
  const pages = pageTable => pageTable.map(({ pageNumber, chapterIndex, html }) => ({ pageNumber, chapterIndex, html }));
  const { currentBook, layoutConfig, measurerEl } = reader;
  assert.equal(reader.activePages, buildActivePages(currentBook, layoutConfig, measurerEl));
  assert.deepEqual(pages(reader.activePages), pages(buildActivePages({ ...currentBook }, layoutConfig, measurerEl)));
  assert.equal(measurerEl.innerHTML, '');
}

test('后台分页跨切片推进长段落，每四章发布，翻页队列和滑条可延后最终发布', t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t);
  setSampleBooks(shelf, [paginationBook('sliced', { 1: `<p>${'长段落'.repeat(600)}</p>` })]);
  assert.equal(await reader.openBook('sliced', { deferPagination: true }), true);
  const initial = reader.activePages;
  assert.equal(clock.tasks.size, 0);
  reader.resumeOpeningPagination();
  reader.resumeOpeningPagination();
  clock.slice({ stepCost: 2, remaining: 50 });
  assert.equal(reader.activePages, initial);
  assert.ok(reader.measurerEl.hasChildNodes());
  clock.slice({ stepCost: 2, remaining: 50 });
  assert.equal(reader.activePages, initial);
  const renders = [];
  const remaps = [];
  reader.renderFn = direction => renders.push(direction);
  reader.remapRenderedSpread = (...args) => remaps.push(args);
  clock.until(() => reader.activePages !== initial);
  assert.deepEqual(reader.activePages.filter(page => page.provisional).map(page => page.chapterIndex), [5, 6, 7, 8]);
  assert.deepEqual(renders, []);
  assert.equal(remaps.length, 1);
  assert.equal(remaps[0][2], reader.activePages.length);

  reader.jumpToPage(reader.activePages.length - 1);
  const partial = reader.activePages;
  let turning = true;
  reader.isPageTurnBusy = () => turning;
  reader.progressPointerActive = true;
  for (let i = 0; i < 20; i++) clock.slice();
  assert.equal(reader.activePages, partial);
  assert.equal(reader.atLastPage, false);
  reader.progressPointerActive = false;
  clock.slice();
  assert.equal(reader.activePages, partial);
  turning = false;
  clock.slice();
  assert.equal(reader.paginationPending, false);
  assert.equal(reader.atLastPage, true);
  assert.equal(clock.tasks.size, 0);
  assert.deepEqual(renders, ['fade', 'none']);
  assertFinalPagination(reader);
}));

test('后台分页的定时器回退支持等待上限和可见占位章优先发布', t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t, { timerFallback: true });
  setSampleBooks(shelf, [paginationBook('timed')]);
  assert.equal(await reader.openBook('timed'), true);
  const initial = reader.activePages;
  for (let i = 0; i < 3; i++) clock.slice({ stepCost: 6 });
  assert.equal(reader.activePages, initial);
  clock.slice({ stepCost: 6, advance: 80 });
  assert.equal(reader.activePages, initial);
  clock.slice({ stepCost: 6, advance: 40 });
  assert.notEqual(reader.activePages, initial);
  const placeholder = reader.activePages.findIndex(page => page.chapterIndex === 2);
  assert.equal(reader.activePages[placeholder].provisional, true);
  reader.jumpToPage(placeholder);
  clock.slice({ stepCost: 6 });
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 2);
  assert.equal(reader.activePages[reader.currentIndex].provisional, undefined);
  clock.until(() => !reader.paginationPending);
  assertFinalPagination(reader);
}));

test('空闲分页超时后继续按切片预算运行，后续回调切到定时器', t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t);
  setSampleBooks(shelf, [paginationBook('idle-timeout')]);
  assert.equal(await reader.openBook('idle-timeout'), true);
  const initial = reader.activePages;
  assert.ok(clock.tasks.keys().next().value > 0);

  clock.slice({ didTimeout: true, stepCost: 2 });
  assert.ok(clock.tasks.keys().next().value < 0);
  assert.equal(reader.activePages, initial);
  clock.slice({ advance: 120, stepCost: 6 });
  assert.equal(reader.activePages.find(page => page.chapterIndex === 1)?.provisional, undefined);

  clock.until(() => !reader.paginationPending);
  assertFinalPagination(reader);
}));

for (const spread of [1, 2]) {
  test(`前序章节扩页后按章内锚点恢复，${spread === 2 ? '双页保持当前画面只静默更新页码' : '单页只同步槽位页码'}`, t => fixture(async ({ reader, shelf }) => {
    window.innerWidth = 1440;
    const clock = paginationClock(t);
    const twoPages = `<p>${'甲'.repeat(130)}</p><p>${'乙'.repeat(130)}</p>`;
    setSampleBooks(shelf, [paginationBook('renumbered', { 1: twoPages, 2: twoPages })]);
    shelf.progressMap = { renumbered: { chapterIndex: 2, chapterRatio: 0, layout: { spread, coverOffset: false } } };
    assert.equal(await reader.openBook('renumbered'), true);
    const initial = reader.activePages;
    const originalIndex = reader.currentIndex;
    const renders = [];
    const remaps = [];
    reader.renderFn = direction => renders.push(direction);
    reader.remapRenderedSpread = (...args) => remaps.push(args);
    for (let i = 0; i < 8; i++) clock.slice();
    assert.equal(reader.activePages, initial);
    clock.slice({ advance: 120 });
    assert.equal(reader.currentIndex, originalIndex + 1);
    assert.equal(reader.activePages[reader.currentIndex].html, initial[originalIndex].html);
    assert.equal(reader.sliderValue, reader.currentIndex);
    assert.deepEqual(renders, []);
    if (spread === 2) {
      assert.equal(remaps.length, 1);
      assert.deepEqual(remaps[0][1].map(page => page.chapterIndex), [2, 2]);
      assert.equal(remaps[0][2], reader.activePages.length);
      const preserved = remaps[0][1].map(page => page.html);
      assert.deepEqual(reader.getSpreadPair(reader.currentIndex).map(page => page.html), preserved);
      clock.until(() => !reader.paginationPending);
      const visiblePair = reader.getSpreadPair(reader.currentIndex);
      assert.deepEqual(visiblePair.map(page => page.html), preserved);
      const followingPage = visiblePair.at(-1).pageNumber;
      reader.goNextPage();
      assert.equal(reader.currentIndex, followingPage);
      assert.ok(reader.getSpreadPair(reader.currentIndex).includes(reader.activePages[followingPage]));
    } else {
      assert.deepEqual(remaps, [[reader.currentIndex, [reader.activePages[reader.currentIndex]], reader.activePages.length]]);
    }
  }));
}

for (const targetChapter of [1, 3]) {
  test(`EPUB 脚注可跳入${targetChapter === 1 ? '当前待测章' : '另一未测章'}并返回，后台最终页表一致`, t => fixture(async ({ reader, shelf }) => {
    window.innerWidth = 390;
    const clock = paginationClock(t);
    setSampleBooks(shelf, [paginationBook('footnotes', { 1: `<p>${'先测正文。'.repeat(360)}</p>` })]);
    assert.equal(await reader.openBook('footnotes'), true);
    clock.slice();
    clock.slice();
    assert.ok(reader.measurerEl.hasChildNodes());
    reader.followEpubLink(`chapter-${targetChapter}.xhtml#note-${targetChapter}`, 0);
    const page = reader.activePages[reader.currentIndex];
    assert.match(page.html, new RegExp(`id="note-${targetChapter}"`));
    assert.equal(page.provisional, undefined);
    assert.equal(reader.measurerEl.innerHTML, '');
    assert.ok(reader.canReturnToPreviousLocation);
    reader.returnToPreviousLocation();
    assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 0);
    clock.until(() => !reader.paginationPending);
    assertFinalPagination(reader);
  }));
}

test('关闭重开或字号重排时清理暂停的测量，并忽略旧切片回调', t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t);
  setSampleBooks(shelf, [paginationBook('cancelled', { 1: `<p>${'待测文字'.repeat(300)}</p>` })]);
  assert.equal(await reader.openBook('cancelled'), true);
  clock.slice();
  clock.slice();
  const [beforeClose] = clock.tasks.values();
  assert.ok(reader.measurerEl.hasChildNodes());
  reader.closeReader();
  assert.equal(reader.measurerEl.innerHTML, '');
  assert.equal(clock.tasks.size, 0);
  assert.equal(await reader.openBook('cancelled'), true);
  const reopened = reader.activePages;
  beforeClose({ timeRemaining: () => 50 });
  assert.equal(reader.activePages, reopened);
  clock.slice();
  clock.slice();
  const [beforeReflow] = clock.tasks.values();
  reader.setFontSize(20);
  reader.setFontSize(20);
  for (let i = 0; i < 100; i++) clock.slice();
  assert.equal(reader.activePages, reopened);
  await new Promise(resolve => setTimeout(resolve, 160));
  assert.notEqual(reader.activePages, reopened);
  assert.equal(reader.measurerEl.innerHTML, '');
  const repaginated = reader.activePages;
  beforeReflow({ timeRemaining: () => 50 });
  assert.equal(reader.activePages, repaginated);
  clock.until(() => !reader.paginationPending);
  assertFinalPagination(reader);
}));

test('切书时首屏分页不覆盖当前书的测量节点，取消后释放临时节点', { timeout: 5000 }, t => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t);
  setSampleBooks(shelf, [
    paginationBook('current', { 1: `<p>${'旧书文字'.repeat(360)}</p>` }),
    paginationBook('incoming', { 0: `<p>${'新书文字'.repeat(360)}</p>` })
  ]);
  assert.equal(await reader.openBook('current'), true);
  clock.slice();
  clock.slice();
  const measurer = reader.measurerEl;
  const previousHtml = measurer.innerHTML;
  assert.ok(previousHtml);
  const yielded = Promise.withResolvers();
  const { setTimeout } = window;
  t.mock.method(window, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 0) yielded.resolve();
    return setTimeout.call(window, callback, delay === 0 ? 3000 : delay, ...args);
  });
  let now = performance.now();
  t.mock.method(performance, 'now', () => (now += 10));
  const opening = reader.openBook('incoming', { deferPagination: true });
  await yielded.promise;
  const temporary = measurer.nextElementSibling;
  assert.ok(temporary);
  assert.equal(measurer.innerHTML, previousHtml);
  assert.equal(await reader.openBook('current'), true);
  assert.equal(await opening, false);
  assert.equal(temporary.isConnected, false);
  assert.equal(measurer.innerHTML, previousHtml);
  assert.equal(reader.currentBook.id, 'current');
}));

test('切书时晚到的旧来源不能替换当前会话或向书架写入正文', () => fixture(async ({ reader, shelf }) => {
  const sourceRequested = Promise.withResolvers();
  const source = Promise.withResolvers();
  const originalGetSource = HomuraStore.getSource;
  HomuraStore.getSource = id => {
    assert.equal(id, 'slow');
    sourceRequested.resolve();
    return source.promise;
  };
  try {
    const metadata = Object.freeze({ id: 'slow', type: 'novel', format: 'txt', restored: true });
    setSampleBooks(shelf, [manga('next')]);
    shelf.library = [metadata, ...shelf.library];
    const opening = reader.openBook('slow');
    await sourceRequested.promise;
    assert.equal(await reader.openBook('next'), true);
    source.resolve({ kind: 'file', name: 'slow.txt', blob: new Blob(['晚到正文']) });
    assert.equal(await opening, false);
    assert.equal(reader.currentBook.id, 'next');
    assert.notEqual(reader.currentBook, shelf.library[1]);
    assert.equal('pageItems' in shelf.library[1], false);
    assert.equal('chapters' in metadata, false);
  } finally {
    source.resolve(null);
    HomuraStore.getSource = originalGetSource;
  }
}));

test('立即重开同一本原生漫画时先关闭旧句柄，再打开新会话', () => fixture(async ({ reader, shelf }) => {
  const bookId = 'session-native';
  const closed = Promise.withResolvers();
  const finishClose = Promise.withResolvers();
  const commands = [];
  const originalGetSource = HomuraStore.getSource;
  HomuraStore.getSource = async () => ({
    kind: 'file', name: 'book.cbz', nativePath: 'homura-native-sources/session-native/source/book.cbz',
    nativePageManifest: { version: 2, mode: 'native', pageCount: 1, items: [{ index: 0, width: 650, height: 900 }] }
  });
  window.__TAURI__ = { core: { async invoke(command, { archiveId }) {
    assert.equal(archiveId, bookId);
    commands.push(command);
    if (commands.length === 2) {
      closed.resolve();
      await finishClose.promise;
    }
    return {};
  } } };
  try {
    shelf.library = [{ id: bookId, type: 'manga', format: 'cbz', pageCount: 1, restored: true }];
    assert.equal(await reader.openBook(bookId), true);
    const first = reader.currentBook;
    reader.closeReader();
    const reopening = reader.openBook(bookId);
    await closed.promise;
    assert.deepEqual(commands, ['open', 'close']);
    finishClose.resolve();
    assert.equal(await reopening, true);
    assert.deepEqual(commands, ['open', 'close', 'open']);
    assert.equal(first.pageItems[0].signal.aborted, true);
    assert.notEqual(first.pageItems, reader.currentBook.pageItems);
    assert.equal('nativeArchiveId' in shelf.library[0], false);
    reader.closeReader();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(commands, ['open', 'close', 'open', 'close']);
  } finally {
    finishClose.resolve();
    HomuraStore.getSource = originalGetSource;
  }
}));

test('切换到本地书会取消正在打开的 WebDAV 会话', { timeout: 5000 }, () => fixture(async ({ reader, shelf }) => {
  const { makeRemoteBookSource, remoteBookId, setRemoteBookCredentialsProvider } = await import('../src/services/remoteBookSource.ts');
  const config = { url: 'https://example.com/books/', username: 'reader', password: '' };
  const source = makeRemoteBookSource(config, {
    href: config.url + 'pending.txt', name: 'pending.txt', directory: false, size: 42, etag: null
  });
  const id = await remoteBookId(source);
  const originalFetch = globalThis.fetch;
  const originalGetSource = HomuraStore.getSource;
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  setRemoteBookCredentialsProvider(() => config);
  HomuraStore.getSource = async () => source;
  globalThis.fetch = async (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => {
      stopped.resolve();
      reject(new DOMException('已关闭', 'AbortError'));
    }, { once: true });
    started.resolve();
  });
  try {
    setSampleBooks(shelf, [manga('local')]);
    shelf.library = [{ id, title: '云端书', format: 'txt', remote: true, remoteShelf: true }, ...shelf.library];
    const opening = reader.openBook(id);
    await started.promise;
    assert.equal(await reader.openBook('local'), true);
    await stopped.promise;
    assert.equal(await opening, false);
    assert.equal(reader.currentBook.id, 'local');
    assert.equal(reader.openError, '');
  } finally {
    reader.closeReader();
    HomuraStore.getSource = originalGetSource;
    globalThis.fetch = originalFetch;
    setRemoteBookCredentialsProvider(() => { throw new Error('无 WebDAV 配置'); });
  }
}));

test('长篇小说以条漫首次打开后切回滑动分页，立即按当前章重排并后台补齐页数', t => fixture(async ({ reader, settings, shelf }) => {
  window.innerWidth = 390;
  const clock = paginationClock(t);
  const longText = `<p>${'药师少女的独语正文内容。'.repeat(160)}</p>`;
  setSampleBooks(shelf, [paginationBook('scroll-first-novel', { 0: longText, 2: longText, 5: longText })]);
  settings.setTransitionStyle('scroll');

  assert.equal(await reader.openBook('scroll-first-novel', { deferPagination: true }), true);
  assert.equal(reader.layoutConfig.direction, 'vertical');
  assert.equal(reader.activePages.length, 9);

  reader.onSliderInput(2);
  assert.equal(reader.currentIndex, 2);

  reader.setTransitionStyle('slide');
  assert.equal(reader.layoutConfig.direction, 'ltr');
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 2);
  assert.ok(reader.activePages.length > 9, '切回滑动后当前章应立即真实分页而不是停留在章节数');
  assert.equal(reader.paginationPending, true);

  clock.until(() => !reader.paginationPending);
  assertFinalPagination(reader);
  assert.equal(reader.activePages[reader.currentIndex].chapterIndex, 2);
}));

test('合集内切书在同大类间继承上一本完整排版，跨漫画与小说大类保持隔离', () => fixture(async ({ reader, shelf }) => {
  window.innerWidth = 1440;
  const novelA = {
    id: 'novel-a', title: '小说 A', type: 'novel', format: 'epub',
    chapters: [{ title: '第一章', htmlContent: '<p>正文 A。</p>', shadowHtml: '<p>原书 A。</p>' }]
  };
  const novelB = {
    id: 'novel-b', title: '小说 B', type: 'novel', format: 'epub',
    chapters: [{ title: '第一章', htmlContent: '<p>正文 B。</p>', shadowHtml: '<p>原书 B。</p>' }]
  };
  const mangaC = { ...manga('manga-c'), title: '漫画 C' };
  setSampleBooks(shelf, [novelA, novelB, mangaC]);
  shelf.collections = [{ id: 'mixed-collection', title: '混合合集', bookIds: ['novel-a', 'novel-b', 'manga-c'] }];
  shelf.progressMap = {
    'novel-b': {
      id: 'novel-b',
      ratio: 0,
      layout: { direction: 'ltr', spread: 1, coverOffset: true, fontSize: 16, fontFamily: 'system', lineHeight: 'tight', pageMargin: 'narrow', verticalText: false, followBookLayout: true }
    },
    'manga-c': {
      id: 'manga-c',
      type: 'manga',
      ratio: 0,
      layout: { direction: 'ltr', spread: 1, coverOffset: true, webtoonFit: 'screen' }
    }
  };

  assert.equal(await reader.openBook('novel-a'), true);
  reader.setDirection('rtl');
  reader.setSpreadCount(2);
  reader.toggleCoverOffset();
  reader.setFontSize(22);
  reader.setFontFamily('song');
  reader.setLineHeight('loose');
  reader.setPageMargin('wide');
  reader.setVerticalText(true);
  reader.setFollowBookLayout(false);

  assert.equal(await reader.openCollectionBook('novel-b'), true);
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.layoutConfig.pagedDirection, 'rtl');
  assert.equal(reader.layoutConfig.spread, 2);
  assert.equal(reader.layoutConfig.coverOffset, false);
  assert.equal(reader.layoutConfig.fontSize, 22);
  assert.equal(reader.layoutConfig.fontFamily, 'song');
  assert.equal(reader.layoutConfig.lineHeight, 'loose');
  assert.equal(reader.layoutConfig.pageMargin, 'wide');
  assert.equal(reader.layoutConfig.verticalText, true);
  assert.equal(reader.layoutConfig.followBookLayout, false);

  assert.equal(await reader.openCollectionBook('manga-c'), true);
  assert.equal(reader.layoutConfig.direction, 'ltr');
  assert.equal(reader.layoutConfig.spread, 1);
  assert.equal(reader.layoutConfig.coverOffset, true);
}));

test('阅读设置「恢复默认」原子对齐「阅读默认值」，不改动全局纸面与音量键且尊重漫画/PDF边界', () => fixture(async ({ reader, settings, shelf }) => {
  const theme = useThemeStore();
  theme.setReaderSurfaceMode('green');
  settings.setVolumeKeysTurnPage(true);
  settings.setReaderDefault('fontSize', 26);
  settings.setReaderDefault('fontFamily', 'kai');
  settings.setReaderDefault('lineHeight', 'loose');
  settings.setReaderDefault('pageMargin', 'wide');
  settings.setReaderDefault('spread', 1);
  settings.setReaderDefault('verticalText', true);
  settings.setReaderDefault('followBookLayout', false);

  const novelBook = {
    id: 'reset-novel',
    type: 'novel',
    format: 'epub',
    chapters: [{ title: '第一章', htmlContent: '<p>正文内容。</p>' }]
  };
  const rtlManga = {
    id: 'reset-manga',
    type: 'manga',
    format: 'images',
    readingDirection: 'rtl',
    pageItems: Array.from({ length: 4 }, (_, index) => ({ url: `m-${index}.webp` }))
  };
  const pdfBook = {
    id: 'reset-pdf',
    type: 'manga',
    format: 'pdf',
    pageItems: Array.from({ length: 4 }, (_, index) => ({ url: `p-${index}.webp` }))
  };
  setSampleBooks(shelf, [novelBook, rtlManga, pdfBook]);

  // 小说：修改多项后切到条漫，恢复默认精确回到阅读默认值
  assert.equal(await reader.openBook('reset-novel'), true);
  assert.equal(reader.isAtDefaultLayout, true);
  reader.setFontSize(16);
  reader.setFontFamily('song');
  reader.setLineHeight('tight');
  reader.setPageMargin('narrow');
  reader.setSpreadCount(2);
  reader.toggleCoverOffset();
  reader.setWebtoonFit('wide');
  reader.setDirection('vertical');
  assert.equal(reader.isAtDefaultLayout, false);

  reader.resetLayoutToDefaults();
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.layoutConfig.pagedDirection, 'rtl');
  assert.equal(reader.layoutConfig.verticalText, true);
  assert.equal(reader.layoutConfig.fontSize, 26);
  assert.equal(reader.layoutConfig.fontFamily, 'kai');
  assert.equal(reader.layoutConfig.lineHeight, 'loose');
  assert.equal(reader.layoutConfig.pageMargin, 'wide');
  assert.equal(reader.layoutConfig.spread, 1);
  assert.equal(reader.layoutConfig.coverOffset, true);
  assert.equal(reader.layoutConfig.webtoonFit, 'screen');
  assert.equal(reader.isAtDefaultLayout, true);
  assert.equal(theme.readerSurfaceMode, 'green');
  assert.equal(settings.volumeKeysTurnPage, true);

  // 漫画：强制 verticalText 为 false，并尊重单书默认重置项
  settings.setReaderDefault('verticalText', false);
  settings.setDefaultReadingDirection('auto');
  settings.setReaderDefault('spread', 2);
  assert.equal(await reader.openBook('reset-manga'), true);
  reader.setDirection('ltr');
  reader.toggleCoverOffset();
  reader.setWebtoonFit('medium');
  assert.equal(reader.isAtDefaultLayout, false);

  reader.resetLayoutToDefaults();
  assert.equal(reader.layoutConfig.direction, 'rtl');
  assert.equal(reader.layoutConfig.verticalText, false);
  assert.equal(reader.layoutConfig.spread, 2);
  assert.equal(reader.layoutConfig.coverOffset, true);
  assert.equal(reader.layoutConfig.webtoonFit, 'screen');
  assert.equal(reader.layoutConfig.imageEnhance, 'off');
  assert.equal(reader.isAtDefaultLayout, true);

  // PDF：即使阅读默认值是双页，恢复默认仍保持单页保护
  assert.equal(await reader.openBook('reset-pdf'), true);
  reader.setSpreadCount(2);
  assert.equal(reader.isAtDefaultLayout, false);
  reader.resetLayoutToDefaults();
  assert.equal(reader.layoutConfig.spread, 1);
  assert.equal(reader.isAtDefaultLayout, true);

  // 默认条漫：当前书手动切成分页后，恢复默认会切回条漫模式
  settings.setTransitionStyle('scroll');
  assert.equal(await reader.openBook('reset-novel'), true);
  reader.setDirection('ltr');
  assert.equal(reader.isAtDefaultLayout, false);
  reader.resetLayoutToDefaults();
  assert.equal(reader.layoutConfig.direction, 'vertical');
  assert.equal(reader.isAtDefaultLayout, true);
}));
