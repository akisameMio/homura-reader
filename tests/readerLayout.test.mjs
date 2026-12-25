import test from 'node:test';
import assert from 'node:assert/strict';
import {
  READER_FONT_OPTIONS,
  resolveFontValue,
  resolveFontStack,
  resolveReaderMetrics,
  resolveReaderFolios,
  resolveProseStyle
} from '../src/services/readerLayout.ts';

const values = READER_FONT_OPTIONS.map(option => option.value);

test('竖排只作用于分页正文，滚动阅读保留横排且字号、字体与行距不改变', () => {
  const layout = { fontSize: 26, fontFamily: 'song', lineHeight: 'normal' };
  const horizontal = resolveProseStyle(layout);
  const vertical = resolveProseStyle({ ...layout, verticalText: true });
  assert.equal(horizontal['--reader-writing-mode'], 'horizontal-tb');
  assert.equal(vertical['--reader-writing-mode'], 'vertical-rl');
  assert.equal(vertical['--reader-font-size'], '26px');
  assert.equal(vertical['--reader-font-family'], horizontal['--reader-font-family']);
  assert.equal(vertical['--reader-line-height'], horizontal['--reader-line-height']);
  assert.equal(resolveProseStyle({ ...layout, verticalText: true, direction: 'vertical' })['--reader-writing-mode'], 'horizontal-tb');
});

test('双页页码分别对应左右纸页，RTL 反排；首页单排和末页不补虚假页码', () => {
  const pair = [{ pageNumber: 5 }, { pageNumber: 6 }];
  const options = { rtl: false, singleOnRight: false, startIndex: 4 };
  assert.deepEqual(resolveReaderFolios(pair, options), [
    { pageNumber: 5, position: 'left' }, { pageNumber: 6, position: 'right' }
  ]);
  assert.deepEqual(resolveReaderFolios(pair, { ...options, rtl: true }), [
    { pageNumber: 6, position: 'left' }, { pageNumber: 5, position: 'right' }
  ]);
  assert.deepEqual(resolveReaderFolios([pair[0]], options), [{ pageNumber: 5, position: 'center' }]);
  assert.deepEqual(resolveReaderFolios([pair[0]], { ...options, singleOnRight: true }), [{ pageNumber: 5, position: 'right' }]);
  assert.deepEqual(resolveReaderFolios([pair[0]], { ...options, singleOnRight: true, rtl: true }), [{ pageNumber: 5, position: 'left' }]);
  assert.deepEqual(resolveReaderFolios([], options), []);
  assert.deepEqual(resolveReaderFolios([{}, { pageNumber: -1 }], options), [
    { pageNumber: 5, position: 'left' }, { pageNumber: 6, position: 'right' }
  ]);
  assert.deepEqual(pair, [{ pageNumber: 5 }, { pageNumber: 6 }]);
});

test('字体档位是 原始 / 方体 / 宋体 / 楷体 / 圆体', () => {
  assert.deepEqual(values, ['system', 'square', 'song', 'kai', 'round']);
  assert.deepEqual(
    READER_FONT_OPTIONS.map(option => option.label),
    ['原始', '方体', '宋体', '楷体', '圆体']
  );
  for (const option of READER_FONT_OPTIONS) {
    assert.ok(option.stack.includes('serif') || option.stack.includes('sans-serif'), option.value);
  }
});

test('旧的 hei 归一为方体，未知值回退原始', () => {
  assert.equal(resolveFontValue('hei'), 'square');
  assert.equal(resolveFontValue('default'), 'system');
  assert.equal(resolveFontValue('song'), 'song');
  assert.equal(resolveFontValue('nope'), 'system');
  assert.equal(resolveFontValue(undefined), 'system');
});

test('resolveFontStack 跟随归一后的档位，未知值用原始字体栈', () => {
  assert.equal(resolveFontStack('hei'), resolveFontStack('square'));
  assert.match(resolveFontStack('round'), /Yuanti SC/);
  assert.match(resolveFontStack('nope'), /Inter/);
});

test('窄屏按单页几何，不给双页预留中缝', () => {
  const compact = resolveReaderMetrics({
    width: 390,
    height: 844,
    layout: { spread: 2, fontSize: 18, pageMargin: 'normal', lineHeight: 'normal', fontFamily: 'song' },
    compact: true
  });
  assert.equal(compact.isDouble, false);
  assert.ok(compact.textWidth <= 640);
  assert.equal(compact.padX, 24);
  assert.equal(compact.padTop, 84);
  assert.equal(compact.padBottom, 60);
});

test('大字号在较窄桌面窗口自动退回单栏，宽屏下保持双栏并留足中缝与外边距', () => {
  const tightLargeFont = resolveReaderMetrics({
    width: 900,
    height: 700,
    layout: { spread: 2, fontSize: 28, pageMargin: 'normal', lineHeight: 'normal', fontFamily: 'song' },
    compact: false
  });
  assert.equal(tightLargeFont.isDouble, false);
  assert.equal(tightLargeFont.gutter, 0);

  const wideLargeFont = resolveReaderMetrics({
    width: 1280,
    height: 800,
    layout: { spread: 2, fontSize: 28, pageMargin: 'normal', lineHeight: 'normal', fontFamily: 'song' },
    compact: false
  });
  assert.equal(wideLargeFont.isDouble, true);
  assert.ok(wideLargeFont.textWidth >= 364);
  assert.ok(wideLargeFont.gutter >= 40 && wideLargeFont.gutter <= 88);
});

test('已安装字体值支持安全校验、名称解析与带中文回退的 CSS 字体栈', async () => {
  const {
    toInstalledFontValue,
    extractInstalledFontName,
    isValidFontValue,
    resolveFontLabel
  } = await import('../src/services/readerLayout.ts');
  const value = toInstalledFontValue('Academy Engraved LET');
  assert.equal(value, 'installed:Academy Engraved LET');
  assert.equal(extractInstalledFontName(value), 'Academy Engraved LET');
  assert.equal(isValidFontValue(value), true);
  assert.equal(resolveFontValue(value), value);
  assert.deepEqual(resolveFontLabel(value), { text: 'Academy Engraved LET', translate: false });
  assert.deepEqual(resolveFontLabel('song'), { text: '宋体', translate: true });
  assert.match(resolveFontStack(value), /^"Academy Engraved LET", "PingFang SC"/);

  for (const bad of ['installed:.SF NS', 'installed:@SimSun', 'installed:url(https://x)', 'installed:Bad;Font', 'installed:']) {
    assert.equal(isValidFontValue(bad), false, bad);
    assert.equal(resolveFontValue(bad), 'system', bad);
  }
});

test('中英文字体分离：英文字体排在中文字体栈之前，follow 时沿用中文字体栈', async () => {
  const {
    LATIN_FONT_FOLLOW,
    isValidLatinFontValue,
    resolveLatinFontValue,
    resolveLatinFontLabel
  } = await import('../src/services/readerLayout.ts');
  assert.equal(isValidLatinFontValue(LATIN_FONT_FOLLOW), true);
  assert.equal(isValidLatinFontValue('installed:Georgia'), true);
  assert.equal(isValidLatinFontValue('song'), false);
  assert.equal(resolveLatinFontValue('nope'), LATIN_FONT_FOLLOW);
  assert.deepEqual(resolveLatinFontLabel(LATIN_FONT_FOLLOW), { text: '跟随中文字体', translate: true });
  assert.deepEqual(resolveLatinFontLabel('installed:Georgia'), { text: 'Georgia', translate: false });
  assert.equal(resolveFontStack('song', LATIN_FONT_FOLLOW), resolveFontStack('song'));
  assert.equal(resolveFontStack('song', 'installed:Georgia'), `"Georgia", ${resolveFontStack('song')}`);
  assert.equal(
    resolveProseStyle({ fontSize: 18, fontFamily: 'kai', latinFontFamily: 'installed:Baskerville' })['--reader-font-family'],
    `"Baskerville", ${resolveFontStack('kai')}`
  );
});

test('章节刻度命中检测在半径内吸附最近章节，超出半径或无效轨道返回 null', async () => {
  const {
    CHAPTER_TICK_SNAP_RADIUS_PX,
    findChapterTickAtX
  } = await import('../src/services/readerLayout.ts');
  const ticks = [
    { percent: 20, pageIndex: 20 },
    { percent: 25, pageIndex: 25 },
    { percent: 60, pageIndex: 60 },
    { percent: 61.5, pageIndex: 62 }
  ];
  // trackLeft=100, trackWidth=1000 => 20% at 300px, 25% at 350px, 60% at 700px, 61.5% at 715px
  assert.deepEqual(findChapterTickAtX(ticks, 300, 100, 1000), ticks[0]);
  assert.deepEqual(findChapterTickAtX(ticks, 300 + CHAPTER_TICK_SNAP_RADIUS_PX, 100, 1000), ticks[0]);
  assert.deepEqual(findChapterTickAtX(ticks, 300 - CHAPTER_TICK_SNAP_RADIUS_PX, 100, 1000), ticks[0]);
  assert.deepEqual(findChapterTickAtX(ticks, 708, 100, 1000), ticks[3]);
  assert.equal(findChapterTickAtX(ticks, 300 + CHAPTER_TICK_SNAP_RADIUS_PX + 1, 100, 1000), null);
  assert.equal(findChapterTickAtX(ticks, 500, 100, 1000), null);
  assert.equal(findChapterTickAtX(ticks, 300, 100, 0), null);
  assert.equal(findChapterTickAtX([], 300, 100, 1000), null);
});

test('触屏长按拖动章节刻度磁吸带滞回，继续拖动超出释放半径后取消吸附', async () => {
  const {
    TOUCH_CHAPTER_SNAP_CAPTURE_PX,
    TOUCH_CHAPTER_SNAP_RELEASE_PX,
    resolveTouchChapterSnap
  } = await import('../src/services/readerLayout.ts');
  const ticks = [
    { percent: 25, pageIndex: 25 },
    { percent: 26.8, pageIndex: 27 },
    { percent: 60, pageIndex: 60 }
  ];
  // trackLeft=100, trackWidth=1000 => 25% at 350px, 26.8% at 368px, 60% at 700px
  assert.deepEqual(
    resolveTouchChapterSnap(ticks, 350 + TOUCH_CHAPTER_SNAP_CAPTURE_PX, 100, 1000, null),
    { snappedTick: ticks[0], newlySnapped: true }
  );
  // 滞回区间内（8px < 12px <= 14px）保持吸附且不再重复触发 newlySnapped
  assert.deepEqual(
    resolveTouchChapterSnap(ticks, 350 - (TOUCH_CHAPTER_SNAP_RELEASE_PX - 2), 100, 1000, 25),
    { snappedTick: ticks[0], newlySnapped: false }
  );
  // 离开释放半径后脱离吸附
  assert.deepEqual(
    resolveTouchChapterSnap(ticks, 350 - (TOUCH_CHAPTER_SNAP_RELEASE_PX + 1), 100, 1000, 25),
    { snappedTick: null, newlySnapped: false }
  );
  // 从 350px 直接滑向更近的相邻刻度 368px（距 368px 为 7px < 距 350px 的 11px）时切换到相邻刻度
  assert.deepEqual(
    resolveTouchChapterSnap(ticks, 361, 100, 1000, 25),
    { snappedTick: ticks[1], newlySnapped: true }
  );
  assert.equal(resolveTouchChapterSnap([], 350, 100, 1000, null).snappedTick, null);
  assert.deepEqual(resolveTouchChapterSnap([], 350, 100, 1000, null), { snappedTick: null, newlySnapped: false });
  assert.deepEqual(resolveTouchChapterSnap(ticks, 350, 100, 0, null), { snappedTick: null, newlySnapped: false });
});

test('多级目录刻度自动挑不拥挤且尽量细的层级，窄屏或超密时回退上层甚至隐藏', async () => {
  const { resolveChapterTicks } = await import('../src/services/readerLayout.ts');

  // 2 卷（旧约/新约，其中纯分组父节点无页码）下挂 20 章：宽屏下可画 20 章，窄屏（300px 容量约 16）自动退回 2 卷
  const outline = [
    { title: '第一卷', depth: 0, pageIndex: null, percent: null },
    ...Array.from({ length: 10 }, (_, i) => ({
      title: `第 ${i + 1} 章`,
      depth: 1,
      pageIndex: i * 50,
      percent: (i / 20) * 100
    })),
    { title: '第二卷', depth: 0, pageIndex: null, percent: null },
    ...Array.from({ length: 10 }, (_, i) => ({
      title: `第 ${i + 11} 章`,
      depth: 1,
      pageIndex: (i + 10) * 50,
      percent: ((i + 10) / 20) * 100
    }))
  ];

  const desktopTicks = resolveChapterTicks(outline, [], { trackSizePx: 800 });
  assert.equal(desktopTicks.length, 19);
  assert.equal(desktopTicks[0].label, '第 2 章');
  assert.equal(desktopTicks[0].parentLabel, '第一卷');

  const mobileTicks = resolveChapterTicks(outline, [], { trackSizePx: 300 });
  assert.equal(mobileTicks.length, 1);
  assert.equal(mobileTicks[0].label, '第二卷');
  assert.equal(mobileTicks[0].parentLabel, null);
  assert.equal(mobileTicks[0].percent, 50);

  // 圣经场景：depth 0 为 2 项（旧约/新约），depth 1 为 66 卷（超过 25 上限）=> 停在 depth 0
  const bibleTwoParts = [
    { title: '旧约', depth: 0, pageIndex: 0, percent: 0 },
    ...Array.from({ length: 39 }, (_, i) => ({
      title: `旧约书卷 ${i + 1}`,
      depth: 1,
      pageIndex: i * 200,
      percent: (i / 66) * 100
    })),
    { title: '新约', depth: 0, pageIndex: 7800, percent: 75 },
    ...Array.from({ length: 27 }, (_, i) => ({
      title: `新约书卷 ${i + 1}`,
      depth: 1,
      pageIndex: 7800 + i * 100,
      percent: 75 + (i / 27) * 24
    }))
  ];
  const bibleTicks = resolveChapterTicks(bibleTwoParts, [], { trackSizePx: 900 });
  assert.deepEqual(bibleTicks, [{ percent: 75, pageIndex: 7800, label: '新约', parentLabel: null }]);

  // 最外层就有 66 卷 => 超标直接隐藏全部刻度
  const bibleFlatVolumes = Array.from({ length: 66 }, (_, i) => ({
    title: `书卷 ${i + 1}`,
    depth: 0,
    pageIndex: i * 100,
    percent: (i / 66) * 100
  }));
  assert.deepEqual(resolveChapterTicks(bibleFlatVolumes, [], { trackSizePx: 900 }), []);
});

test('无多级目录时：千章扁平长篇直接隐藏刻度；章节数合适时仅跳过局部挨太近的极短章节', async () => {
  const { resolveChapterTicks } = await import('../src/services/readerLayout.ts');

  const thousandChapters = Array.from({ length: 1000 }, (_, i) => ({
    percent: ((i + 1) / 1001) * 100,
    pageIndex: (i + 1) * 10
  }));
  assert.deepEqual(resolveChapterTicks([], thousandChapters, { trackSizePx: 900 }), []);

  // 10 章里第 2 章与第 3 章仅差 0.5%（约 4px < 18px），只跳过第 3 章，其余保留
  const normalWithTinyPreface = [
    { percent: 10, pageIndex: 10 },
    { percent: 10.5, pageIndex: 11 },
    { percent: 25, pageIndex: 25 },
    { percent: 50, pageIndex: 50 },
    { percent: 75, pageIndex: 75 }
  ];
  const ticks = resolveChapterTicks([], normalWithTinyPreface, { trackSizePx: 800 });
  assert.deepEqual(ticks, [
    { percent: 10, pageIndex: 10 },
    { percent: 25, pageIndex: 25 },
    { percent: 50, pageIndex: 50 },
    { percent: 75, pageIndex: 75 }
  ]);
});

test('预览气泡父级卷名补全：多级目录补全父级，章节名已包含卷名时不重复拼接', async () => {
  const { resolveOutlineBubbleContext } = await import('../src/services/readerLayout.ts');
  const entries = [
    { title: '第一卷 黎明', depth: 0, chapterIndex: 0 },
    { title: 'Chapter 1', depth: 1, chapterIndex: 0 },
    { title: 'Chapter 2', depth: 1, chapterIndex: 1 },
    { title: '出埃及记', depth: 0, chapterIndex: 2 },
    { title: '出埃及记 Chapter 27', depth: 1, chapterIndex: 2 }
  ];

  assert.deepEqual(
    resolveOutlineBubbleContext(entries, {
      pageIndex: 15,
      chapterIndex: 1,
      fallbackTitle: 'Chapter 2',
      bookTitle: '测试书'
    }),
    { parentTitle: '第一卷 黎明', chapterTitle: 'Chapter 2' }
  );

  // 章节名已包含父级“出埃及记”，不重复展示父级卷名
  assert.deepEqual(
    resolveOutlineBubbleContext(entries, {
      pageIndex: 100,
      chapterIndex: 2,
      fallbackTitle: '出埃及记 Chapter 27',
      bookTitle: '圣经'
    }),
    { parentTitle: null, chapterTitle: '出埃及记 Chapter 27' }
  );

  // 页面自身缺少章节名时，优先用目录条目标题而不是直接回落书名
  assert.deepEqual(
    resolveOutlineBubbleContext(entries, {
      pageIndex: 15,
      chapterIndex: 1,
      fallbackTitle: '',
      bookTitle: '测试书'
    }),
    { parentTitle: '第一卷 黎明', chapterTitle: 'Chapter 2' }
  );
});
