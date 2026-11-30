import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import {
  forgetBookCover, forgetBookCovers, hasPendingBookCovers, replaceBookCover, requestBookCover,
  requestVisibleBookCover, retainBookCover, subscribeBookCovers
} from '../src/services/bookCover.ts';
import { HomuraStore } from '../src/services/storage.ts';

const turn = () => new Promise(setImmediate);
const afterRetire = () => new Promise(resolve => setTimeout(resolve, 0));
const book = id => ({ id, hasCover: true });

test('封面点查合并重复请求，限制并发，打开书时优先于书架队列', async t => {
  const requests = [];
  const all = [];
  const custom = new Blob(['custom']);
  const original = new Blob(['original']);
  const create = t.mock.method(URL, 'createObjectURL', blob => {
    all.push(blob);
    return `blob:cover-${all.length}`;
  });
  t.mock.method(URL, 'revokeObjectURL', () => {});
  t.mock.method(HomuraStore, 'readBookCovers', id => {
    const request = Promise.withResolvers();
    requests.push({ id, ...request });
    return request.promise;
  });
  t.after(async () => {
    forgetBookCovers();
    await afterRetire();
  });

  for (const id of ['1', '2', '3', '4', '5']) requestVisibleBookCover(book(id));
  requestVisibleBookCover(book('1'));
  const leave = requestVisibleBookCover(book('offscreen'));
  await turn();
  assert.deepEqual(requests.map(item => item.id), ['1', '2', '3', '4']);

  leave();
  requestBookCover(book('detail'));
  requests[0].resolve({ coverBlob: original, customCoverBlob: custom });
  await turn();
  assert.equal(requests[4].id, 'detail');
  assert.equal(create.mock.callCount(), 1);
  assert.equal(all[0], custom);
  requests[1].resolve(null);
  await turn();
  assert.equal(requests[5].id, '5');
  for (const request of requests.slice(2)) request.resolve(null);
  await turn();
  assert.equal(hasPendingBookCovers(), false);
  assert.deepEqual(requests.map(item => item.id), ['1', '2', '3', '4', 'detail', '5']);
});

test('更换、同 ID 重导和清库后，迟到封面不会创建 URL 或覆盖新结果', async t => {
  const old = new Blob(['old']);
  const custom = new Blob(['custom']);
  const original = new Blob(['original']);
  const labels = new Map([[old, 'old'], [custom, 'custom'], [original, 'original']]);
  const create = t.mock.method(URL, 'createObjectURL', blob => `blob:${labels.get(blob)}`);
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  const reads = [];
  t.mock.method(HomuraStore, 'readBookCovers', () => {
    const request = Promise.withResolvers();
    reads.push(request);
    return request.promise;
  });
  const latest = new Map();
  const unsubscribe = subscribeBookCovers((id, url) => {
    if (url === undefined) latest.delete(id);
    else latest.set(id, url);
  });
  t.after(async () => {
    unsubscribe();
    forgetBookCovers();
    await afterRetire();
  });

  requestBookCover(book('same'));
  requestBookCover(book('deleted'));
  requestBookCover(book('cleared'));
  await turn();

  replaceBookCover('same', custom, true);
  assert.equal(latest.get('same'), 'blob:custom');
  const release = retainBookCover(latest.get('same'));
  replaceBookCover('same', original, true);
  await afterRetire();
  assert.equal(revoke.mock.callCount(), 0);

  forgetBookCover('deleted');
  requestBookCover(book('deleted'));
  await turn();
  reads[3].resolve({ coverBlob: original, customCoverBlob: null });
  reads[0].resolve({ coverBlob: old, customCoverBlob: null });
  reads[1].resolve({ coverBlob: old, customCoverBlob: null });
  await turn();
  assert.equal(latest.get('same'), 'blob:original');
  assert.equal(latest.get('deleted'), 'blob:original');
  assert.equal(create.mock.callCount(), 3);

  forgetBookCovers();
  reads[2].resolve({ coverBlob: old, customCoverBlob: null });
  release();
  await afterRetire();
  assert.equal(latest.size, 0);
  assert.equal(create.mock.callCount(), 3);
  assert.deepEqual(revoke.mock.calls.map(call => call.arguments[0]).sort(), [
    'blob:custom', 'blob:original', 'blob:original'
  ]);
});

test('书卡模板 ref 挂载后才观察，封面就绪后取消观察', async t => {
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier.endsWith('pdf.worker.min.mjs?url')) {
        return { url: 'data:text/javascript,export default "fake-worker.mjs";', shortCircuit: true };
      }
      return nextResolve(specifier, context);
    }
  });
  t.after(() => hook.deregister());
  const dom = new JSDOM('<div id="app"></div>');
  const globals = ['window', 'document', 'Element', 'SVGElement', 'IntersectionObserver'];
  const original = Object.fromEntries(globals.map(key => [key, globalThis[key]]));
  const observed = new Set();
  let reportVisibility;
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.Element = dom.window.Element;
  globalThis.SVGElement = dom.window.SVGElement;
  globalThis.IntersectionObserver = class {
    constructor(report) { reportVisibility = report; }
    observe(element) { observed.add(element); }
    unobserve(element) { observed.delete(element); }
  };
  const { createApp, h, nextTick, shallowRef } = await import('vue');
  const { createPinia, disposePinia } = await import('pinia');
  const { useVisibleBookCover } = await import('../src/composables/useVisibleBookCover.ts');
  const pending = Promise.withResolvers();
  const read = t.mock.method(HomuraStore, 'readBookCovers', () => pending.promise);
  const pinia = createPinia();
  const card = {
    props: ['id'],
    setup(props) {
      const coverEl = shallowRef(null);
      const cover = useVisibleBookCover(coverEl, () => book(props.id));
      assert.equal(coverEl.value, null);
      return () => h('div', { id: props.id, ref: coverEl }, cover.value ?? '占位');
    }
  };
  const app = createApp({ render: () => [h(card, { id: 'visible' }), h(card, { id: 'offscreen' })] });
  app.use(pinia);
  t.after(async () => {
    app.unmount();
    disposePinia(pinia);
    forgetBookCovers();
    await afterRetire();
    dom.window.close();
    for (const key of globals) {
      if (original[key] === undefined) delete globalThis[key];
      else globalThis[key] = original[key];
    }
  });

  app.mount('#app');
  await nextTick();
  const visible = document.getElementById('visible');
  const offscreen = document.getElementById('offscreen');
  assert.deepEqual([...observed], [visible, offscreen]);
  assert.equal(read.mock.callCount(), 0);

  reportVisibility([
    { target: visible, isIntersecting: true, intersectionRatio: 0.8 },
    { target: offscreen, isIntersecting: false, intersectionRatio: 0 }
  ]);
  await turn();
  assert.deepEqual(read.mock.calls.map(call => call.arguments[0]), ['visible']);
  pending.resolve({ coverBlob: new Blob(['cover']), customCoverBlob: null });
  await turn();
  assert.match(visible.textContent, /^blob:/);
  assert.equal(offscreen.textContent, '占位');
  assert.deepEqual([...observed], [offscreen]);
});
