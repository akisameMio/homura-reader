import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquireBackground, backgroundSize, deleteBackground, normalizeBackground, saveBackground
} from '../src/services/backgroundStorage.ts';
import { cleanRgbaSnapshot, cleanBitmapSnapshot, captureMangaSnapshot } from '../src/services/pageSnapshot.ts';
import { portableProgress } from '../src/services/syncSnapshot.ts';

test('背景默认关闭，仅阅读页限制小说，配置保留合法字段并限制范围', () => {
  const home = normalizeBackground('home', null);
  const reader = normalizeBackground('reader', { enabled: true, assetId: '../secret', opacity: Infinity });
  assert.equal('novelOnly' in home, false);
  assert.equal(home.opacity, 20);
  assert.deepEqual(reader, {
    enabled: false, assetId: null, opacity: 12, blur: 0, fit: 'cover', position: 'center', nightDim: true, novelOnly: true
  });
  const assetId = 'web-' + '1'.repeat(32);
  const normalized = normalizeBackground('reader', {
    enabled: true, assetId, opacity: -1, blur: 25, fit: 'contain', position: 'top',
    nightDim: false, novelOnly: false, url: 'data:image/png;base64,xxx'
  });
  assert.deepEqual(normalized, {
    enabled: true, assetId, opacity: 0, blur: 20, fit: 'contain', position: 'top', nightDim: false, novelOnly: false
  });
  assert.deepEqual(portableProgress({ index: 2, ...normalized, readerBackground: normalized }), { index: 2 });
});

test('背景降采样按平台限制长边，保持比例且不放大小图', () => {
  assert.deepEqual(backgroundSize(4000, 3000, true), { width: 1920, height: 1440 });
  assert.deepEqual(backgroundSize(3000, 4000, false), { width: 1920, height: 2560 });
  assert.deepEqual(backgroundSize(360, 440, true), { width: 360, height: 440 });
});

function globals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name]);
  }
}

function fakeDatabase(records) {
  return {
    open(name) {
      assert.equal(name, 'homura_backgrounds');
      const open = {
        result: {
          close() {},
          transaction() {
            const tx = { objectStore: () => ({
              get(id) { return { result: records.get(id) }; },
              put(value, id) { records.set(id, value); return {}; },
              delete(id) { records.delete(id); return {}; }
            }) };
            queueMicrotask(() => tx.oncomplete());
            return tx;
          }
        }
      };
      queueMicrotask(() => open.onsuccess());
      return open;
    }
  };
}

test('Web 与原生命令不可用时持久化 Blob，按修订共享解码，最终释放 URL', async t => {
  const records = new Map();
  const revoked = [];
  let decodes = 0;
  globals(t, {
    window: {}, indexedDB: fakeDatabase(records),
    Image: class { async decode() { decodes++; } }
  });
  t.mock.method(URL, 'createObjectURL', () => 'blob:test');
  t.mock.method(URL, 'revokeObjectURL', value => revoked.push(value));
  const blob = new Blob(['file'], { type: 'image/webp' });
  const id = await saveBackground(blob);
  assert.match(id, /^web-/);
  assert.equal(records.get(id), blob);
  const a = acquireBackground(id);
  const b = acquireBackground(id);
  assert.equal(await a.ready, await b.ready);
  assert.equal(decodes, 1);
  a.release();
  assert.deepEqual(revoked, []);
  b.release();
  await Promise.resolve();
  assert.deepEqual(revoked, ['blob:test']);
  window.__TAURI__ = { core: { invoke: async () => { throw new Error('unknown command'); } } };
  t.mock.method(console, 'warn', () => {});
  const replacement = await saveBackground(blob);
  await deleteBackground(id);
  assert.notEqual(id, replacement);
  assert.deepEqual([...records.keys()], [replacement]);
  window.__TAURI__.core.invoke = async () => { throw new Error('NATIVE_SECURITY_LIMIT: 拒绝'); };
  await assert.rejects(saveBackground(blob), { code: 'NATIVE_SECURITY_LIMIT' });
  assert.equal(records.size, 1);
});

test('原生图片仅通过 asset URL 读取，拒绝任意路径', async t => {
  const commands = [];
  const core = {
    invoke: async (cmd, args) => {
      commands.push([cmd, args.assetId]);
      if (cmd === 'resolve_background') return args.assetId + '.webp';
    },
    convertFileSrc: path => 'asset://localhost/' + path
  };
  globals(t, { window: { __TAURI__: { core } }, Image: class { async decode() {} } });
  const id = await saveBackground(new Blob(['webp']));
  assert.match(id, /^native-/);
  const lease = acquireBackground(id);
  assert.equal((await lease.ready).src, 'asset://localhost/' + id + '.webp');
  lease.release();
  await deleteBackground(id);
  await assert.rejects(deleteBackground('../secret'));
  assert.deepEqual(commands, ['save_background', 'resolve_background', 'delete_background'].map(cmd => [cmd, id]));
});

function paperFixture(t) {
  const draws = [];
  const ctx = {
    filter: 'none', canvas: {}, save() {}, restore() {}, scale() {}, translate() {}, fillRect() {},
    beginPath() {}, rect(...args) { draws.push(['rect', ...args]); }, clip() {},
    drawImage(img, ...args) { draws.push([img.name, ...args, this.globalAlpha, this.filter]); },
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) data.set([x + i % w, y + Math.floor(i / w), 90, 255], i * 4);
      return { data };
    }
  };
  const stage = { clientWidth: 4, clientHeight: 4, getBoundingClientRect: () => ({ width: 4, height: 4, left: 0, top: 0 }) };
  const background = {
    image: { name: 'paper', naturalWidth: 8, naturalHeight: 4 }, fit: 'cover', position: 'center', visibility: 12, blur: 3
  };
  globals(t, {
    window: { devicePixelRatio: 1 },
    document: { createElement: () => ({ getContext: () => ctx }), defaultView: { getComputedStyle: () => ({ getPropertyValue: () => 'ivory' }) } }
  });
  return { draws, stage, background };
}

test('卷页 RGBA 在视口 UV 中逐行回填纹理，正文像素不变', t => {
  const { draws, stage, background } = paperFixture(t);
  const bytes = new Uint8Array(8 * 8 * 4).fill(7);
  cleanRgbaSnapshot(bytes, 8, 8, [0.25, 0.25, 0.75, 0.75], stage, { left: 2, top: 2 }, 4, 4,
    [{ left: 1, top: 0, right: 3, bottom: 2 }], [], undefined, background);
  assert.deepEqual(draws, [['paper', -2, 0, 8, 4, 0.12, 'blur(3px)']]);
  const pixel = (x, y) => [...bytes.slice((y * 8 + x) * 4, (y * 8 + x + 1) * 4)];
  assert.deepEqual(pixel(3, 2), [3, 2, 90, 255]);
  assert.deepEqual(pixel(4, 3), [4, 3, 90, 255]);
  assert.deepEqual(pixel(5, 3), [7, 7, 7, 7]);
});

test('位图快照按擦除框裁切整张背景，漫画先绘背景再绘制页图', t => {
  const { draws, stage, background } = paperFixture(t);
  background.fit = 'contain';
  background.position = 'top';
  assert.ok(cleanBitmapSnapshot({ name: 'screen' }, 8, 8, [0, 0, 1, 1], stage, 4, 4,
    [{ left: 0, top: 0, right: 4, bottom: 1 }], undefined, background));
  assert.deepEqual(draws.slice(1), [['rect', 0, 0, 4, 1], ['paper', 0, 0, 4, 2, 0.12, 'blur(6px)']]);
  draws.length = 0;
  const img = { ...background.image, name: 'page', getBoundingClientRect: stage.getBoundingClientRect,
    closest: () => null, classList: { contains: () => false } };
  assert.ok(captureMangaSnapshot(stage, { querySelectorAll: () => [img] }, undefined, background));
  assert.deepEqual(draws.map(draw => draw[0]), ['paper', 'page']);
});
