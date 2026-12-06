import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeScrollbarMetrics,
  DESKTOP_SCROLLBAR_MIN_THUMB,
  scrollTopForThumbOffset,
  scrollTopForTrackClick
} from '../src/services/desktopScrollbar.ts';

describe('desktopScrollbar 几何映射', () => {
  it('内容未溢出、接近 1px 阈值或轨道无效时返回不可滚动', () => {
    const cases = [
      { scrollHeight: 800, clientHeight: 800, scrollTop: 0, trackLength: 784 },
      { scrollHeight: 801, clientHeight: 800, scrollTop: 0, trackLength: 784 },
      { scrollHeight: 1600, clientHeight: 800, scrollTop: 0, trackLength: 0 },
      { scrollHeight: 0, clientHeight: 0, scrollTop: 0, trackLength: 400 }
    ];
    for (const input of cases) {
      assert.deepEqual(computeScrollbarMetrics(input), {
        scrollable: false,
        maxScroll: 0,
        thumbSize: 0,
        thumbOffset: 0,
        maxThumbOffset: 0
      });
    }
  });

  it('按可视区比例计算滑块尺寸与顶/中/底位置', () => {
    const top = computeScrollbarMetrics({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      trackLength: 400
    });
    assert.equal(top.scrollable, true);
    assert.equal(top.maxScroll, 1500);
    assert.equal(top.thumbSize, 100);
    assert.equal(top.maxThumbOffset, 300);
    assert.equal(top.thumbOffset, 0);

    const middle = computeScrollbarMetrics({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 750,
      trackLength: 400
    });
    assert.equal(middle.thumbOffset, 150);

    const bottom = computeScrollbarMetrics({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 1500,
      trackLength: 400
    });
    assert.equal(bottom.thumbOffset, 300);
  });

  it('超长内容下按最小滑块高度保底并覆盖完整滚动区间', () => {
    const metrics = computeScrollbarMetrics({
      scrollHeight: 50000,
      clientHeight: 500,
      scrollTop: 49500,
      trackLength: 400
    });
    assert.equal(metrics.thumbSize, DESKTOP_SCROLLBAR_MIN_THUMB);
    assert.equal(metrics.maxThumbOffset, 400 - DESKTOP_SCROLLBAR_MIN_THUMB);
    assert.equal(metrics.thumbOffset, metrics.maxThumbOffset);
  });

  it('将越界回弹 scrollTop 夹紧到轨道两端', () => {
    const under = computeScrollbarMetrics({
      scrollHeight: 1600,
      clientHeight: 800,
      scrollTop: -48,
      trackLength: 400
    });
    assert.equal(under.thumbOffset, 0);

    const over = computeScrollbarMetrics({
      scrollHeight: 1600,
      clientHeight: 800,
      scrollTop: 920,
      trackLength: 400
    });
    assert.equal(over.thumbOffset, over.maxThumbOffset);
  });

  it('滑块拖拽位移可准确反算回 scrollTop 并限制边界', () => {
    const metrics = computeScrollbarMetrics({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      trackLength: 400
    });
    assert.equal(scrollTopForThumbOffset(-20, metrics), 0);
    assert.equal(scrollTopForThumbOffset(150, metrics), 750);
    assert.equal(scrollTopForThumbOffset(999, metrics), 1500);
  });

  it('点击轨道以点击位置居中对齐滑块并正确夹紧两端', () => {
    const metrics = computeScrollbarMetrics({
      scrollHeight: 2000,
      clientHeight: 500,
      scrollTop: 0,
      trackLength: 400
    });
    assert.equal(scrollTopForTrackClick(20, metrics), 0);
    assert.equal(scrollTopForTrackClick(200, metrics), 750);
    assert.equal(scrollTopForTrackClick(390, metrics), 1500);
  });
});
