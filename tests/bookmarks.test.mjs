import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractBookmarkExcerpt,
  extractExcerptFromHtml,
  listBookBookmarks,
  saveBookBookmarks
} from '../src/services/bookmarks.ts';

test('普通分页小说会剥离章首页标题块和振假名，只保留正文摘录', () => {
  const html = `
    <div class="reader-chapter">
      <h2 class="reader-chapter-title">十六话 围棋赛 后篇</h2>
      <div class="reader-chapter-rule"></div>
      <span class="reader-chapter-num">16</span>
    </div>
    <p>「小女子还以为会回到<ruby>后宫<rt>こうきゅう</rt></ruby>呢。」</p>
    <p>猫猫此时穿的不是麻料，而是棉布。</p>
  `;
  const excerpt = extractBookmarkExcerpt(
    { type: 'novel', title: '十六话 围棋赛 后篇', html },
    { chapterTitle: '十六话 围棋赛 后篇' }
  );
  assert.equal(excerpt, '「小女子还以为会回到后宫呢。」 猫猫此时穿的不是麻料，而是棉布。');
});

test('EPUB 多栏页在无挂载 DOM 时从章节 shadowHtml 按阅读比例提取正文', () => {
  const chapter = {
    title: '十六话 围棋赛 后篇',
    shadowHtml: `
      <h2>十六话 围棋赛 后篇</h2>
      <p>第一段开场描写围棋赛前的气氛，众人都屏息等待着棋局揭幕。</p>
      <p>第二段开始落下第一手棋，黑白棋子在木盘上发出清脆的声响，引得满堂喝彩。</p>
      <p>第三段尾声时猫猫收好药包，转身沿着宫墙下的石阶缓步离去。</p>
    `
  };
  const pageStart = {
    type: 'epub-column',
    title: '十六话 围棋赛 后篇',
    chapterIndex: 15,
    columnIndex: 0
  };
  const startExcerpt = extractBookmarkExcerpt(pageStart, {
    chapter,
    chapterRatio: 0,
    chapterTitle: '十六话 围棋赛 后篇'
  });
  assert.match(startExcerpt, /^第一段开场描写围棋赛前的气氛/);
  assert.doesNotMatch(startExcerpt, /^十六话 围棋赛 后篇/);

  const laterExcerpt = extractBookmarkExcerpt(
    { ...pageStart, columnIndex: 4 },
    {
      chapter,
      chapterRatio: 0.55,
      chapterTitle: '十六话 围棋赛 后篇'
    }
  );
  assert.ok(laterExcerpt.length > 0);
  assert.notEqual(laterExcerpt, '十六话 围棋赛 后篇');
});

test('纯插图页或空正文页回退到 fallbackLabel，不会重复章节标题', () => {
  const excerpt = extractBookmarkExcerpt(
    { type: 'novel', title: '插图', html: '<p><img src="a.jpg" /></p>' },
    { chapterTitle: '插图', fallbackLabel: '' }
  );
  assert.equal(excerpt, '');

  const mangaExcerpt = extractBookmarkExcerpt(
    { pageNumber: 12 },
    { fallbackLabel: '第 12 页' }
  );
  assert.equal(mangaExcerpt, '第 12 页');
});

test('超长正文会被截断并附带省略号', () => {
  const longText = `<p>${'猫猫在后宫配药。'.repeat(20)}</p>`;
  const excerpt = extractExcerptFromHtml(longText);
  assert.equal(excerpt.endsWith('…'), true);
  assert.equal(excerpt.length, 87);
});

test('摘录以替代字符处理越界数字实体', () => {
  assert.equal(extractExcerptFromHtml('<p>前&#x110000;后&#1114112;文</p>'), '前�后�文');
});

test('存储写入失败时，当前会话仍能读到新增书签', () => {
  const storageKey = 'localStorage';
  const previous = Object.getOwnPropertyDescriptor(globalThis, storageKey);
  const item = {
    id: 'mark', bookId: 'book', chapterIndex: 0, chapterRatio: 0,
    pageIndex: 0, pageNumber: 1, chapterTitle: '第一章', excerpt: '正文', createdAt: 1
  };
  let contents = null;
  let quotaExceeded = true;
  Object.defineProperty(globalThis, storageKey, {
    configurable: true,
    value: {
      getItem: () => contents,
      setItem: (_key, value) => {
        if (quotaExceeded) throw new Error('QuotaExceededError');
        contents = value;
      }
    }
  });
  try {
    saveBookBookmarks(item.bookId, [item]);
    assert.deepEqual(listBookBookmarks(item.bookId), [item]);
    quotaExceeded = false;
    saveBookBookmarks(item.bookId, [item]);
    assert.deepEqual(listBookBookmarks(item.bookId), [item]);
    contents = JSON.stringify({ book: [{ ...item, excerpt: null }] });
    assert.deepEqual(listBookBookmarks(item.bookId), []);
  } finally {
    if (previous) Object.defineProperty(globalThis, storageKey, previous);
    else Reflect.deleteProperty(globalThis, storageKey);
  }
});
