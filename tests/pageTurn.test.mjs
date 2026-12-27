import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { COVER_SLIDE, COVER_SLIDE_OVERSCAN, shouldCommitCoverSlide, shouldCommitCurlTurn, curlGeometry, curlInverseSample, curlLighting, curlPoint, pageTurnTarget, slideGeometry, turnPhase } from '../src/services/pageTurnGeometry.ts';
import { createPageTurn } from '../src/services/pageTurn.ts';
import { captureMangaSnapshot, captureNativeStageSnapshot, collectOverlayEraseRects, computeStageUvRect, createPageSnapshotCache, decodeRgbaSnapshotPacket } from '../src/services/pageSnapshot.ts';

const close = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('上一页逐帧还原同一张纸，LTR / RTL 与上中下起手共享逆向轨迹', () => {
  for (const width of [390, 1440]) for (const side of [1, -1]) for (const originY of [0, 400, 800]) {
    for (let frame = 0; frame <= 40; frame++) {
      const progress = frame / 40;
      const phase = turnPhase(progress, true);
      close(phase, turnPhase(1 - progress, false));
      const forward = slideGeometry(width, progress, true, side, COVER_SLIDE.desktop);
      const backward = slideGeometry(width, 1 - progress, false, side, COVER_SLIDE.desktop);
      for (const key of ['x', 'bottomX', 'bottomScale']) close(forward[key], backward[key]);
      const lift = Math.sin(Math.PI * phase) * 150;
      const a = curlGeometry(width, originY, phase, lift, side);
      const b = curlGeometry(width, originY, turnPhase(1 - progress, false), lift, side);
      assert.equal(!!a, !!b);
      if (a) {
        for (const point of [{ x: 0, y: 0 }, { x: width, y: 800 }, { x: width / 2, y: 400 }]) {
          const pa = curlPoint(point, a), pb = curlPoint(point, b);
          for (const key of ['x', 'y', 'z']) close(pa[key], pb[key]);
        }
      }
    }
  }
});

test('逆圆柱逐像素映射与正变换 curlPoint 精确互逆，拱顶与卷轴边界连续衔接', () => {
  for (const width of [390, 1440]) for (const side of [1, -1]) for (const originY of [0, 400, 800]) {
    for (const phase of [0.05, 0.35, 0.65, 0.9]) for (const lift of [-140, 0, 140]) {
      const geometry = curlGeometry(width, originY, phase, lift, side);
      assert.ok(geometry);
      for (const q of [{ x: 40, y: 120 }, { x: width / 2, y: 400 }, { x: width - 30, y: 680 }]) {
        const s = (q.x - geometry.axis.x) * geometry.normal.x + (q.y - geometry.axis.y) * geometry.normal.y;
        const projected = curlPoint(q, geometry);
        const sampled = curlInverseSample({ x: projected.x, y: projected.y }, geometry);
        if (s <= (Math.PI * geometry.radius) / 2) {
          assert.ok(sampled.front);
          close(sampled.front.x, q.x, 1e-5);
          close(sampled.front.y, q.y, 1e-5);
        } else {
          assert.ok(sampled.back);
          close(sampled.back.x, q.x, 1e-5);
          close(sampled.back.y, q.y, 1e-5);
        }
      }
      // d > radius 区域完全留白透出底页
      const beyond = {
        x: geometry.axis.x + geometry.normal.x * (geometry.radius + 5),
        y: geometry.axis.y + geometry.normal.y * (geometry.radius + 5)
      };
      const beyondSample = curlInverseSample(beyond, geometry);
      assert.equal(beyondSample.front, null);
      assert.equal(beyondSample.back, null);
    }
  }
});

test('跟手卷曲角度由二维拖点决定；锁死侧边翻页且整张纸翻出后不会残留在画布上', () => {
  const upper = curlGeometry(390, 0, 0.35, 140, 1);
  const lower = curlGeometry(390, 800, 0.35, -140, 1);
  assert.ok(upper.normal.y < 0 && lower.normal.y > 0);
  // 无横向拉出量时即使纵向拖动很大也必须保持平整，不能上下翻页
  assert.equal(curlGeometry(390, 400, 0, 400, 1), null);
  assert.equal(curlGeometry(390, 400, 0, -400, -1), null);
  // 纵向偏移极大时法线仍以侧边横向为主，不会翻成上下卷页
  const clamped = curlGeometry(390, 800, 0.1, -600, 1);
  assert.ok(clamped);
  assert.ok(Math.abs(clamped.normal.x) > Math.abs(clamped.normal.y));
  for (const side of [1, -1]) {
    const geometry = curlGeometry(390, 400, 1, 0, side);
    for (const x of [0, 195, 390]) {
      const point = curlPoint({ x, y: 400 }, geometry);
      assert.ok(side === 1 ? point.x < 0 : point.x > 390);
    }
  }
});

test('卷页松手提交需要足够横向位移或同向快甩，短拖与回拉甩手一律弹回', () => {
  assert.equal(shouldCommitCurlTurn(0, 0.8, 390), false);
  assert.equal(shouldCommitCurlTurn(60, 0, 390), false);
  assert.equal(shouldCommitCurlTurn(120, 0, 390), false);
  assert.equal(shouldCommitCurlTurn(126, 0, 390), true);
  assert.equal(shouldCommitCurlTurn(40, 0.5, 390), true);
  assert.equal(shouldCommitCurlTurn(30, 0.6, 390), false);
  // 拖过半屏但松手瞬间往回推取消，应弹回原页
  assert.equal(shouldCommitCurlTurn(200, -0.35, 390), false);
});

test('相邻页预览处理首页单排、末页不足一屏与书本边界', () => {
  assert.equal(pageTurnTarget(0, 6, 1, true), 1);
  assert.equal(pageTurnTarget(1, 6, 1, false), 0);
  assert.equal(pageTurnTarget(4, 6, 2, true), 5);
  assert.equal(pageTurnTarget(5, 6, 2, true), null);
  assert.equal(pageTurnTarget(0, 6, 2, false), null);
  assert.equal(pageTurnTarget(0, 0, 1, true), null);
});

test('卷页光照跟随斜折痕与左右方向，接触阴影、底页投影和曲面明暗连续衔接', () => {
  for (const width of [390, 899, 900, 1440]) for (const side of [1, -1]) for (const lift of [-300, 0, 300]) {
    const geometry = curlGeometry(width, 400, 0.35, lift, side);
    const extent = Math.ceil(Math.hypot(width, 800)) + 1;
    const lighting = curlLighting(geometry, extent);
    assert.ok(lighting.opacity > 0 && lighting.opacity <= 1);
    for (const [key, start, end] of [['contact', -2.4, 0], ['cast', 0, 4], ['surface', 0, Math.PI]]) {
      const [a, b, c, d, e, f] = lighting[key];
      assert.ok(lighting[key].every(Number.isFinite));
      for (const [x, expected] of [[0, start], [128, end]]) {
        const p = { x: a * x + c * 0.5 + e, y: b * x + d * 0.5 + f };
        close(p.x, geometry.axis.x + geometry.normal.x * expected * geometry.radius);
        close(p.y, geometry.axis.y + geometry.normal.y * expected * geometry.radius);
      }
    }
  }
});

function fixture(run, width = 390) {
  const dom = new JSDOM('<div id="stage"><div id="a" style="opacity:1"><p id="paragraph">甲页 <b>保留排版</b></p><img src="asset://localhost/page.webp"></div><div id="b" style="opacity:0"><p>乙页</p></div></div>', { pretendToBeVisual: true });
  const saved = Object.fromEntries(['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame'].map(key => [key, globalThis[key]]));
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  const frames = new Map();
  let id = 0;
  globalThis.requestAnimationFrame = fn => { frames.set(++id, fn); return id; };
  globalThis.cancelAnimationFrame = key => frames.delete(key);
  const stage = document.getElementById('stage');
  Object.defineProperties(stage, { clientWidth: { value: width }, clientHeight: { value: 800 } });
  const a = document.getElementById('a'), b = document.getElementById('b');
  const flush = (time = performance.now() + 2000) => {
    const pending = [...frames.values()]; frames.clear(); pending.forEach(fn => fn(time));
  };
  return Promise.resolve().then(() => run({ stage, a, b, flush, frames })).finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
    }
    dom.window.close();
  });
}

function createMockRenderer(accept = true) {
  const calls = { begin: 0, draw: [], end: 0 };
  const renderer = {
    begin() {
      calls.begin++;
      return accept;
    },
    draw(geometry, width, height) {
      calls.draw.push({ geometry, width, height });
    },
    end() {
      calls.end++;
    },
    dispose() {}
  };
  return { renderer, calls };
}

function createMockSnapshot(hasPageNumbers = true) {
  return {
    kind: 'rgba',
    data: new Uint8Array(16),
    width: 2,
    height: 2,
    uvRect: [0, 0, 1, 1],
    hasPageNumbers
  };
}

test('WebGL 卷页复用单 Pass 渲染器，合并高频 move 不饿死 rAF，取消和销毁恢复两槽', () => fixture(async ({ stage, a, b, flush, frames }) => {
  const original = [a.style.cssText, b.style.cssText];
  const { renderer, calls } = createMockRenderer(true);
  const controller = createPageTurn({
    stage,
    outgoing: a,
    incoming: b,
    style: 'curl',
    forward: true,
    side: 1,
    originY: 0,
    snapshot: createMockSnapshot(),
    renderer
  });
  assert.equal(calls.begin, 1);
  assert.equal(calls.draw.length, 1);
  assert.equal(calls.draw[0].geometry, null);
  assert.equal(a.style.opacity, '0');
  assert.equal(b.style.opacity, '1');

  // 同一帧内多次高频 move 只排队 1 个 rAF，不会反复取消导致掉帧
  controller.move(-60, 20);
  controller.move(-140, 50);
  controller.move(-220, 80);
  assert.equal(frames.size, 1);
  flush();
  assert.equal(calls.draw.length, 2);
  assert.ok(calls.draw[1].geometry);
  assert.ok(calls.draw[1].geometry.length > 0);

  // 拖到页面左边缘附近时，书页折痕应能翻到左边缘而不是卡在屏幕中间
  controller.move(-350, 0);
  flush();
  assert.ok(calls.draw.at(-1).geometry.axis.x <= 12);

  const cancelled = controller.finish(false);
  flush();
  assert.equal(await cancelled, true);
  assert.equal(calls.draw.at(-1).geometry, null);

  controller.destroy();
  assert.equal(calls.end, 1);
  assert.equal(frames.size, 0);
  assert.deepEqual([a.style.cssText, b.style.cssText], original);
}));

test('WebGL 卷页无可用快照或初始化失败时无缝回退到覆盖滑动', () => fixture(async ({ stage, a, b }) => {
  const c1 = createPageTurn({ stage, outgoing: a, incoming: b, style: 'curl', forward: true, side: 1, originY: 400, snapshot: null });
  assert.ok(stage.querySelector('.reader-cover-edge'));
  c1.destroy();

  const { renderer, calls } = createMockRenderer(false);
  const c2 = createPageTurn({ stage, outgoing: a, incoming: b, style: 'curl', forward: true, side: 1, originY: 400, snapshot: createMockSnapshot(), renderer });
  assert.equal(calls.begin, 1);
  assert.ok(stage.querySelector('.reader-cover-edge'));
  c2.destroy();
}));

test('覆盖滑动直接移动双缓冲纸面，首帧跟手，打断时清理边缘层与 rAF', async () => {
  for (const side of [1, -1]) for (const forward of [true, false]) {
    await fixture(async ({ stage, a, b, flush, frames }) => {
      const original = [a.style.cssText, b.style.cssText];
      const controller = createPageTurn({ stage, outgoing: a, incoming: b, style: 'slide', forward, side, originY: 400, compact: true });
      const top = forward ? a : b;
      const bottom = forward ? b : a;
      const edge = stage.querySelector('.reader-cover-edge');
      assert.equal(bottom.querySelector('.reader-cover-dimmer'), null);
      const initialX = forward ? 0 : -side * 390;
      const dx = (forward ? -side : side) * 8;
      controller.move(dx, 150);
      close(Number(top.style.transform.match(/translate3d\(([^p]+)px/)[1]), initialX + dx);
      assert.equal(top.style.borderRadius, '0');
      assert.equal(frames.size, 0);

      controller.move((390 + COVER_SLIDE_OVERSCAN) * 0.74 * Math.sign(dx), 0);
      const finished = controller.finish(true);
      flush();
      assert.equal(await finished, true);
      assert.equal(edge.style.opacity, '0');
      assert.equal(top.style.transform, `translate3d(${forward ? -side * (390 + COVER_SLIDE_OVERSCAN) : 0}px,0,0)`);
      const interrupted = controller.finish(false);
      controller.destroy();
      assert.equal(await interrupted, false);
      assert.equal(frames.size, 0);
      assert.equal(stage.querySelector('.reader-cover-edge, .reader-cover-dimmer'), null);
      assert.deepEqual([a.style.cssText, b.style.cssText], original);
    });
  }
});

test('覆盖滑动不启用景深与暗角，移动端仅接受足够位移或同向甩手', () => {
  const desktop = slideGeometry(1440, 0, true, 1, COVER_SLIDE.desktop);
  const mobile = slideGeometry(390, 0, true, 1, COVER_SLIDE.mobile);
  assert.equal(desktop.bottomScale, 1);
  assert.equal(desktop.bottomX, 0);
  assert.equal(desktop.shade, 0);
  assert.equal(mobile.bottomScale, 1);
  assert.equal(mobile.bottomX, 0);
  assert.equal(mobile.shade, 0);
  assert.equal(shouldCommitCoverSlide(-117, 0, 390), false);
  assert.equal(shouldCommitCoverSlide(-118, 0, 390), true);
  assert.equal(shouldCommitCoverSlide(-25, -0.36, 390), true);
  assert.equal(shouldCommitCoverSlide(-25, 0.36, 390), false);
  assert.equal(shouldCommitCoverSlide(0, -1, 390), false);
});

test('滑动与卷页将各自页码带进纸面，反向和取消时恢复固定页码且不复制进度控件', async () => {
  for (const style of ['slide', 'curl']) for (const forward of [true, false]) for (const showTotal of [true, false]) {
    await fixture(async ({ stage, a, b, flush }) => {
      const footer = document.createElement('footer');
      footer.innerHTML = '<div class="md-reader-footer-pages" style="opacity:0.75"><span>旧页码</span></div><input type="range">';
      stage.appendChild(footer);
      const label = footer.firstElementChild;
      label.getBoundingClientRect = () => ({ left: 170, top: 745, width: 50, height: 14 });
      stage.getBoundingClientRect = () => ({ left: 10, top: 20 });
      const format = number => showTotal ? `${number} / 12` : String(number);
      const outgoing = 5, incoming = forward ? 7 : 3;
      const { renderer } = createMockRenderer(true);
      const controller = createPageTurn({
        stage,
        outgoing: a,
        incoming: b,
        style,
        forward,
        side: -1,
        originY: 800,
        lowPower: true,
        snapshot: style === 'curl' ? createMockSnapshot() : null,
        renderer: style === 'curl' ? renderer : null,
        pageNumbers: { label, outgoing: [{ pageNumber: outgoing, position: 'center' }], incoming: [{ pageNumber: incoming, position: 'center' }], total: 12, showTotal }
      });
      assert.equal(label.style.opacity, '0');
      if (style === 'slide') {
        assert.equal(a.querySelector('.reader-turn-page-number').textContent, format(outgoing));
        assert.equal(b.querySelector('.reader-turn-page-number').textContent, format(incoming));
      } else {
        const bottom = forward ? b : a;
        const top = forward ? a : b;
        assert.equal(bottom.querySelector('.reader-turn-page-number').textContent, format(forward ? incoming : outgoing));
        assert.equal(top.querySelector('.reader-turn-page-number'), null);
      }
      controller.move(forward ? 220 : -220, -80); flush();
      const cancelled = controller.finish(false); flush();
      assert.equal(await cancelled, true);
      controller.destroy();
      assert.equal(label.style.opacity, '0.75');
      assert.equal(stage.querySelectorAll('.reader-turn-page-number').length, 0);
      assert.equal(footer.querySelectorAll('input').length, 1);
    });
  }
});

test('双页的两枚页码均进入翻页副本，保留 RTL 左右顺序和底页各自页数', async () => {
  for (const style of ['slide', 'curl']) for (const forward of [true, false]) {
    await fixture(async ({ stage, a, b, flush }) => {
      const label = document.createElement('div');
      stage.appendChild(label);
      label.getBoundingClientRect = () => ({ left: 0, top: 745, width: 900, height: 30 });
      const outgoing = [{ pageNumber: 6, position: 'left' }, { pageNumber: 5, position: 'right' }];
      const incoming = forward
        ? [{ pageNumber: 8, position: 'left' }, { pageNumber: 7, position: 'right' }]
        : [{ pageNumber: 4, position: 'left' }, { pageNumber: 3, position: 'right' }];
      const { renderer } = createMockRenderer(true);
      const controller = createPageTurn({
        stage,
        outgoing: a,
        incoming: b,
        style,
        forward,
        side: -1,
        originY: 0,
        snapshot: style === 'curl' ? createMockSnapshot() : null,
        renderer: style === 'curl' ? renderer : null,
        pageNumbers: { label, outgoing, incoming, total: 12, showTotal: false }
      });
      const read = paper => [...paper.querySelectorAll('.reader-turn-page-number [data-reader-folio]')].map(node => ({ position: node.dataset.readerFolio, text: node.textContent }));
      const expected = numbers => numbers.map(number => ({ position: number.position, text: String(number.pageNumber) }));
      if (style === 'slide') {
        assert.deepEqual(read(a), expected(outgoing));
        assert.deepEqual(read(b), expected(incoming));
      } else {
        assert.deepEqual(read(forward ? b : a), expected(forward ? incoming : outgoing));
      }
      controller.move(forward ? 270 : -270, 90); flush();
      const finished = controller.finish(true); flush();
      assert.equal(await finished, true);
      controller.destroy();
      assert.equal(stage.querySelectorAll('.reader-turn-page-number').length, 0);
      assert.equal(label.style.opacity, '');
    }, 900);
  }
});

test('覆盖滑动反向小幅取消停在视口边缘，首帧时间戳早于起跑时刻也不停顿', () => fixture(async ({ stage, a, b, flush }) => {
  const controller = createPageTurn({ stage, outgoing: a, incoming: b, style: 'slide', forward: false, side: 1, originY: 400, lowPower: true });
  controller.move(24, 0);
  const startX = Number(b.style.transform.match(/translate3d\(([^p]+)px/)[1]);
  close(startX, -366);
  const before = performance.now() - 4;
  const cancelled = controller.finish(false);
  flush(before);
  const firstFrameX = Number(b.style.transform.match(/translate3d\(([^p]+)px/)[1]);
  assert.ok(firstFrameX < startX && firstFrameX > -390, `expected smooth first step between -390 and ${startX}, got ${firstFrameX}`);
  flush(before + 1000);
  assert.equal(await cancelled, true);
  close(Number(b.style.transform.match(/translate3d\(([^p]+)px/)[1]), -390);
  controller.destroy();
}));

test('快照服务解析 RGBA 数据包、视口子区 UV 并正确维护 LRU 释放', () => {
  const packet = new Uint8Array(12 + 2 * 3 * 4);
  packet.set([0x52, 0x47, 0x42, 0x41], 0);
  const view = new DataView(packet.buffer);
  view.setUint32(4, 2, true);
  view.setUint32(8, 3, true);
  packet[12] = 255;
  const parsed = decodeRgbaSnapshotPacket(packet);
  assert.ok(parsed);
  assert.equal(parsed.width, 2);
  assert.equal(parsed.height, 3);
  assert.equal(parsed.data.length, 24);
  assert.equal(parsed.data[0], 255);
  assert.equal(parsed.viewport, false);
  packet[3] = 0x56;
  assert.equal(decodeRgbaSnapshotPacket(packet)?.viewport, true);

  assert.equal(decodeRgbaSnapshotPacket(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), null);
  assert.equal(decodeRgbaSnapshotPacket(packet.subarray(0, 20)), null);

  assert.deepEqual(computeStageUvRect({ left: 100, top: 50, width: 800, height: 500 }, 1000, 1000), [0.1, 0.05, 0.9, 0.55]);

  const released = [];
  const makeEntry = id => ({
    kind: 'rgba',
    width: 1,
    height: 1,
    uvRect: [0, 0, 1, 1],
    hasPageNumbers: true,
    release: () => released.push(id)
  });
  const cache = createPageSnapshotCache(2);
  cache.set('a', makeEntry('a'));
  cache.set('b', makeEntry('b'));
  assert.ok(cache.get('a')); // a 刷新为最近使用，b 变为最老
  cache.set('c', makeEntry('c'));
  assert.deepEqual(released, ['b']);
  assert.equal(cache.has('b'), false);
  cache.set('a', makeEntry('a2'));
  assert.deepEqual(released, ['b', 'a']);
  cache.clear();
  assert.deepEqual(released, ['b', 'a', 'c', 'a2']);
});

test('原生截屏不隐藏屏幕 UI，离屏擦除浮动覆层像素并保留正文区域', () => fixture(async ({ stage, a }) => {
  a.className = 'stage-buffer-layer';
  const flow = document.createElement('div');
  flow.className = 'reader-page-flow';
  a.appendChild(flow);

  const topbar = document.createElement('div');
  topbar.className = 'md-reader-topbar';
  stage.appendChild(topbar);

  const arrow = document.createElement('button');
  arrow.className = 'reader-page-arrow';
  stage.appendChild(arrow);

  const label = document.createElement('div');
  label.className = 'md-reader-footer-pages';
  label.style.opacity = '0.75';
  label.textContent = '6 / 12';
  stage.appendChild(label);

  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100 });
  topbar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 16 });
  // 箭头与正文在 x=20..24 轻微重叠，验证正文保护区不被擦除
  arrow.getBoundingClientRect = () => ({ left: 4, top: 40, width: 20, height: 20 });
  flow.getBoundingClientRect = () => ({ left: 20, top: 25, width: 60, height: 50 });
  label.getBoundingClientRect = () => ({ left: 30, top: 86, width: 40, height: 10 });

  const w = 100, h = 100;
  const packet = new Uint8Array(12 + w * h * 4);
  packet.set([0x52, 0x47, 0x42, 0x41], 0);
  const view = new DataView(packet.buffer);
  view.setUint32(4, w, true);
  view.setUint32(8, h, true);
  const pixels = packet.subarray(12);
  // 全屏铺纸色 (248, 245, 240)
  for (let i = 0; i < w * h; i++) {
    pixels[i * 4] = 248;
    pixels[i * 4 + 1] = 245;
    pixels[i * 4 + 2] = 240;
    pixels[i * 4 + 3] = 255;
  }
  const setPixel = (x, y, r, g, b) => {
    const o = (y * w + x) * 4;
    pixels[o] = r; pixels[o + 1] = g; pixels[o + 2] = b; pixels[o + 3] = 255;
  };
  const getPixel = (data, x, y) => {
    const o = (y * w + x) * 4;
    return [data[o], data[o + 1], data[o + 2], data[o + 3]];
  };
  // 顶栏墨色像素、箭头留白侧像素、箭头与正文重叠侧像素、正文内部像素
  setPixel(50, 8, 20, 30, 40);
  setPixel(10, 50, 15, 25, 35);
  setPixel(22, 50, 11, 22, 33);
  setPixel(50, 50, 10, 10, 10);

  let duringCapture = null;
  window.__TAURI__ = {
    core: {
      invoke: async (cmd, payload) => {
        assert.equal(cmd, 'capture_page_snapshot');
        duringCapture = {
          capturingClass: document.documentElement.classList.contains('reader-curl-capturing'),
          labelOpacity: label.style.opacity,
          tempNodes: a.querySelectorAll('.reader-turn-page-number').length,
          afterScreenUpdates: payload?.args?.afterScreenUpdates
        };
        return packet.buffer;
      }
    }
  };

  const snap = await captureNativeStageSnapshot(stage, {
    overridePageNumbers: {
      paper: a,
      info: { label, folios: [{ pageNumber: 5, position: 'center' }], total: 12, showTotal: true }
    }
  });
  assert.ok(snap);
  assert.equal(snap.kind, 'rgba');
  assert.equal(snap.width, w);
  assert.equal(snap.height, h);
  assert.equal(snap.hasPageNumbers, true);
  assert.deepEqual(duringCapture, {
    capturingClass: false,
    labelOpacity: '0.75',
    tempNodes: 0,
    afterScreenUpdates: false
  });
  // 顶栏和箭头非正文区被擦成采样纸色
  assert.deepEqual(getPixel(snap.data, 50, 8), [248, 245, 240, 255]);
  assert.deepEqual(getPixel(snap.data, 10, 50), [248, 245, 240, 255]);
  // 正文保护区（含与箭头重叠边缘）像素保持不变
  assert.deepEqual(getPixel(snap.data, 22, 50), [11, 22, 33, 255]);
  assert.deepEqual(getPixel(snap.data, 50, 50), [10, 10, 10, 255]);
}));

test('原生截屏超时后不阻塞且未结束的请求不会并行叠加', () => fixture(async ({ stage }) => {
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 800 });
  const pendingNative = Promise.withResolvers();
  let calls = 0;
  window.__TAURI__ = { core: { invoke: () => {
    calls++;
    return pendingNative.promise;
  } } };
  try {
    const pending = captureNativeStageSnapshot(stage);
    assert.equal(document.documentElement.classList.contains('reader-curl-capturing'), false);
    assert.equal(await captureNativeStageSnapshot(stage), null);
    assert.equal(await pending, null);
    assert.equal(await captureNativeStageSnapshot(stage), null);
    assert.equal(calls, 1);
  } finally {
    pendingNative.resolve(null);
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}));

test('覆盖滑动收尾在支持 WAAPI 时走合成器线程，完成与打断均清理动画', () => fixture(async ({ stage, a, b }) => {
  const animations = [];
  window.Element.prototype.animate = function (keyframes, options) {
    const anim = {
      target: this,
      keyframes,
      options,
      cancelled: false,
      onfinish: null,
      oncancel: null,
      cancel() { this.cancelled = true; }
    };
    animations.push(anim);
    return anim;
  };

  const controller = createPageTurn({ stage, outgoing: a, incoming: b, style: 'slide', forward: true, side: 1, originY: 400, lowPower: true });
  controller.move(-80, 0);
  const finishing = controller.finish(true, -0.5);
  assert.equal(animations.length, 3);
  assert.match(animations[0].options.easing, /^cubic-bezier\(0\.3333, \d\.\d{4}, 0\.6667, 1\)$/);
  assert.equal(animations[0].options.fill, 'forwards');
  assert.equal(animations[2].options.easing, 'linear');
  assert.equal(animations[2].keyframes.length, 13);

  animations[0].onfinish();
  assert.equal(await finishing, true);
  assert.ok(animations.every(anim => anim.cancelled));
  assert.equal(a.style.transform, `translate3d(-${390 + COVER_SLIDE_OVERSCAN}px,0,0)`);
  controller.destroy();

  animations.length = 0;
  const controller2 = createPageTurn({ stage, outgoing: a, incoming: b, style: 'slide', forward: true, side: 1, originY: 400, lowPower: true });
  controller2.move(-100, 0);
  const interrupted = controller2.finish(true, 0);
  assert.equal(animations.length, 3);
  controller2.destroy();
  assert.equal(await interrupted, false);
  assert.ok(animations.every(anim => anim.cancelled));
}));

test('翻页结束后跨越首帧绘制再恢复底栏页码过渡，且连续翻页时旧 rAF 不会提前恢复', () => fixture(async ({ stage, a, b, flush, frames }) => {
  const label = document.createElement('div');
  label.className = 'md-reader-footer-pages';
  label.style.opacity = '0.9';
  label.style.transition = 'opacity 200ms ease';
  stage.appendChild(label);
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 800 });
  label.getBoundingClientRect = () => ({ left: 170, top: 745, width: 50, height: 14 });

  const pageNumbers = {
    label,
    outgoing: [{ pageNumber: 1, position: 'center' }],
    incoming: [{ pageNumber: 2, position: 'center' }],
    total: 10,
    showTotal: false
  };
  const c1 = createPageTurn({ stage, outgoing: a, incoming: b, style: 'slide', forward: true, side: 1, originY: 400, pageNumbers });
  assert.equal(label.style.transition, 'none');
  c1.destroy();
  assert.equal(label.style.opacity, '0.9');
  assert.equal(label.style.transition, 'none');

  // 第一次 rAF 仍在 WAAPI onfinish 同帧的绘制前，此时重新开始下一次翻页应取消待恢复回调
  flush();
  assert.equal(label.style.transition, 'none');
  const c2 = createPageTurn({ stage, outgoing: b, incoming: a, style: 'slide', forward: true, side: 1, originY: 400, pageNumbers });
  assert.equal(frames.size, 0);
  flush();
  assert.equal(label.style.transition, 'none');
  assert.equal(label.style.opacity, '0');

  c2.destroy();
  assert.equal(label.style.opacity, '0.9');
  assert.equal(label.style.transition, 'none');
  flush();
  assert.equal(label.style.transition, 'none');
  flush();
  assert.equal(label.style.opacity, '0.9');
  assert.equal(label.style.transition, 'opacity 200ms ease');
}));

test('漫画快照页码按实测垂直中心绘制且不重复叠加 -4px 偏移', () => fixture(async ({ stage, a }) => {
  const img = a.querySelector('img');
  img.className = 'manga-page-img';
  Object.defineProperties(img, {
    naturalWidth: { value: 600 },
    naturalHeight: { value: 800 }
  });
  img.getBoundingClientRect = () => ({ left: 45, top: 0, width: 300, height: 800 });

  const label = document.createElement('div');
  label.className = 'md-reader-footer-pages';
  const span = document.createElement('span');
  span.className = 'md-reader-footer-page-label';
  span.style.letterSpacing = '0.02em';
  span.textContent = '127';
  label.appendChild(span);
  stage.appendChild(label);
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 800 });
  label.getBoundingClientRect = () => ({ left: 0, top: 750, width: 390, height: 30 });
  span.getBoundingClientRect = () => ({ left: 180, top: 756, width: 30, height: 14 });

  const calls = [];
  let metrics = null;
  const origGetContext = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function () {
    const state = {
      font: '',
      fillStyle: '',
      textAlign: '',
      textBaseline: '',
      letterSpacing: '',
      save() {},
      restore() {},
      scale() {},
      fillRect() {},
      drawImage() {},
      measureText() { return metrics; },
      fillText(text, x, y) {
        calls.push({ text, x, y, textBaseline: state.textBaseline, letterSpacing: state.letterSpacing });
      }
    };
    return state;
  };

  try {
    // 1. 无 fontBoundingBoxAscent 时回退 middle 基线，y 精确落在 span 的垂直中心 763（不额外减 4）
    const snap1 = captureMangaSnapshot(stage, a, {
      label,
      folios: [{ pageNumber: 127, position: 'center' }],
      total: 588,
      showTotal: false
    });
    assert.ok(snap1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].textBaseline, 'middle');
    assert.equal(calls[0].y, 763);
    assert.equal(calls[0].letterSpacing, '0.02em');

    // 2. 提供 fontBoundingBox 时走 alphabetic 基线并按 (ascent - descent) / 2 对齐行盒中心
    calls.length = 0;
    metrics = { fontBoundingBoxAscent: 10, fontBoundingBoxDescent: 3 };
    const snap2 = captureMangaSnapshot(stage, a, {
      label,
      folios: [{ pageNumber: 128, position: 'center' }],
      total: 588,
      showTotal: true
    });
    assert.ok(snap2);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].textBaseline, 'alphabetic');
    assert.equal(calls[0].y, 763 + (10 - 3) / 2);
  } finally {
    window.HTMLCanvasElement.prototype.getContext = origGetContext;
  }
}));

test('截屏遮罩擦除跳过整格 footer-side，只擦除历史按钮和剩余页数文本', () => fixture(async ({ stage }) => {
  const row = document.createElement('div');
  row.className = 'md-reader-footer-row';
  const startSide = document.createElement('div');
  startSide.className = 'md-reader-footer-side is-start';
  const historyBtn = document.createElement('button');
  historyBtn.className = 'md-reader-footer-history';
  startSide.appendChild(historyBtn);

  const endSide = document.createElement('div');
  endSide.className = 'md-reader-footer-side is-end';
  const remaining = document.createElement('span');
  remaining.className = 'md-reader-footer-remaining';
  remaining.textContent = '本章还剩 2 页';
  endSide.appendChild(remaining);

  row.append(startSide, endSide);
  stage.appendChild(row);

  // 整格 is-end 覆盖右半栏 (450..880)，而双页右页页码位于 x=665；
  // 只有 remaining (790..870) 和 history (24..72) 应被擦除，is-end 本身不应在擦除矩形中。
  startSide.getBoundingClientRect = () => ({ left: 24, top: 750, width: 410, height: 30 });
  historyBtn.getBoundingClientRect = () => ({ left: 24, top: 752, width: 48, height: 22 });
  endSide.getBoundingClientRect = () => ({ left: 466, top: 750, width: 410, height: 30 });
  remaining.getBoundingClientRect = () => ({ left: 790, top: 756, width: 80, height: 14 });

  const { eraseRects } = collectOverlayEraseRects(stage, { left: 0, top: 0 }, 900, 800, false);
  const containsPoint = (x, y) => eraseRects.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
  assert.equal(containsPoint(665, 763), false);
  assert.equal(containsPoint(48, 763), true);
  assert.equal(containsPoint(830, 763), true);
}));

test('关闭自定义背景时等待淡出结束，避免把残影缓存为无背景纸面', () => fixture(async ({ stage }) => {
  stage.getBoundingClientRect = () => ({ left: 0, top: 0, width: 390, height: 800 });
  let calls = 0;
  window.__TAURI__ = { core: { invoke: async () => { calls++; return null; } } };
  const layer = document.createElement('div');
  layer.className = 'custom-background custom-background-fade-leave-active';
  stage.append(layer);
  assert.equal(await captureNativeStageSnapshot(stage), null);
  assert.equal(calls, 0);
  layer.remove();
  await captureNativeStageSnapshot(stage);
  assert.equal(calls, 1);
}));

test('截屏遮罩擦除包含 Teleport 到 body 的 .md-toast 节点', () => fixture(async ({ stage }) => {
  const layer = document.createElement('div');
  layer.className = 'reader-dismiss-layer';
  stage.parentNode.insertBefore(layer, stage);
  layer.appendChild(stage);

  const toastEl = document.createElement('div');
  toastEl.className = 'md-toast';
  toastEl.getBoundingClientRect = () => ({ left: 100, top: 40, width: 200, height: 48 });
  document.body.appendChild(toastEl);

  try {
    const { eraseRects } = collectOverlayEraseRects(stage, { left: 0, top: 0 }, 900, 800, false);
    const containsPoint = (x, y) => eraseRects.some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    assert.equal(containsPoint(200, 64), true);
    assert.equal(containsPoint(92, 64), true);
    assert.equal(containsPoint(200, 200), false);
  } finally {
    toastEl.remove();
    layer.parentNode?.insertBefore(stage, layer);
    layer.remove();
  }
}));
