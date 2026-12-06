import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampScrollTop,
  createPageScrollMemory,
  resolveMainPageScrollKey,
  restoreElementScrollTop
} from '../src/services/pageScrollMemory.ts';

describe('pageScrollMemory 会话滚动记忆', () => {
  it('按页面键保存、读取并规范化滚动位置与 renderLimit', () => {
    const memory = createPageScrollMemory();
    assert.equal(memory.get('shelf'), null);
    assert.equal(memory.getTop('shelf'), 0);

    memory.save('', 120);
    assert.equal(memory.get(''), null);

    memory.save('shelf', 318.6, 192.4);
    assert.deepEqual(memory.get('shelf'), { top: 319, renderLimit: 192 });
    assert.equal(memory.getTop('shelf'), 319);

    memory.save('settings', -45);
    assert.deepEqual(memory.get('settings'), { top: 0 });

    memory.save('recent', Number.NaN, -10);
    assert.deepEqual(memory.get('recent'), { top: 0 });

    memory.clear('shelf');
    assert.equal(memory.get('shelf'), null);

    memory.clearAll();
    assert.equal(memory.get('settings'), null);
    assert.equal(memory.get('recent'), null);
  });

  it('按导航页与当前书库生成独立的滚动记忆键', () => {
    assert.equal(resolveMainPageScrollKey('shelf'), 'shelf');
    assert.equal(resolveMainPageScrollKey('shelf', null), 'shelf');
    assert.equal(resolveMainPageScrollKey('shelf', 'col_123'), 'collection:col_123');
    assert.equal(resolveMainPageScrollKey('recent', 'col_123'), 'recent');
    assert.equal(resolveMainPageScrollKey('favorite', 'col_123'), 'favorite');
    assert.equal(resolveMainPageScrollKey('settings', 'col_123'), 'settings');
  });

  it('恢复滚动位置时按容器最大可滚范围夹紧', () => {
    assert.equal(clampScrollTop(-20, 1200, 600), 0);
    assert.equal(clampScrollTop(Number.NaN, 1200, 600), 0);
    assert.equal(clampScrollTop(320, 1200, 600), 320);
    assert.equal(clampScrollTop(900, 1200, 600), 600);
    assert.equal(clampScrollTop(100, 500, 600), 0);
  });

  it('静默恢复时标记 data-desktop-scrollbar-silent 并在下一帧移除', () => {
    const attrs = new Set();
    let frameCallback = null;
    const prevRaf = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = cb => {
      frameCallback = cb;
      return 1;
    };
    try {
      const scroller = {
        scrollHeight: 1500,
        clientHeight: 700,
        scrollTop: 0,
        setAttribute(name) { attrs.add(name); },
        removeAttribute(name) { attrs.delete(name); }
      };
      restoreElementScrollTop(scroller, 950);
      assert.equal(scroller.scrollTop, 800);
      assert.equal(attrs.has('data-desktop-scrollbar-silent'), true);
      assert.equal(typeof frameCallback, 'function');
      frameCallback();
      assert.equal(attrs.has('data-desktop-scrollbar-silent'), false);
    } finally {
      globalThis.requestAnimationFrame = prevRaf;
    }
  });
});
