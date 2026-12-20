import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';
import { translate } from '../src/services/i18n.ts';
import { WebDavError } from '../src/services/webdav.ts';
const dom = new JSDOM('<div id="app"></div>');
Object.assign(globalThis, { window: dom.window, document: dom.window.document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, SVGElement: dom.window.SVGElement });
const { reactive, createApp, nextTick } = await import('vue');
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/SyncSettings.vue', import.meta.url), 'utf8');
let compiled = compileScript(parse(source).descriptor, { id: 'connection-check-test' }).content;
compiled = compiled.replaceAll("from 'vue'", `from '${pathToFileURL(require.resolve('vue')).href}'`);
compiled = compiled.replace(/import \{ useSyncStore \} from '[^']+';/, 'const useSyncStore = () => globalThis.connectionTestStore;');
compiled = compiled.replace(/import \{ useShelfStore \} from '[^']+';/, 'const useShelfStore = () => ({ library: [] });');
compiled = compiled.replace(/import \{ useReaderStore \} from '[^']+';/, 'const useReaderStore = () => globalThis.connectionTestReader;');
compiled = compiled.replace(/import \{ useI18n \} from '[^']+';/, "const useI18n = () => ({ t: globalThis.connectionTestTranslate, locale: { value: 'zh-CN' } });");
compiled = compiled.replace(/import \{ toast \} from '[^']+';/, 'const toast = { info() {}, success() {}, warning() {}, error() {}, loading() {}, update() {}, dismiss() {}, dismissAll() {} };');
compiled = compiled.replace("from '../services/webdav.ts'", `from '${new URL('../src/services/webdav.ts', import.meta.url).href}'`);
compiled = compiled.replace("from '../services/nativeRuntime.ts'", `from '${new URL('../src/services/nativeRuntime.ts', import.meta.url).href}'`);
compiled = compiled.replace(/import \{ WebDavBooksClient \} from '[^']+';/, 'const WebDavBooksClient = globalThis.connectionTestClient;');
compiled = compiled.replace(/import (\w+) from '[^']+\.vue';/g, 'const $1 = {};');
const { code } = await transform(compiled, { loader: 'ts', format: 'esm' });
const requests = [];
globalThis.connectionTestTranslate = (value, params) => translate(value, 'zh-CN', params);
globalThis.connectionTestClient = class {
  constructor(config) { this.config = config; this.closed = false; }
  list() { return new Promise((resolve, reject) => requests.push({ client: this, resolve, reject })); }
  close() { this.closed = true; }
};
const { default: Component } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
Component.render = () => null;
const flush = async () => { for (let i = 0; i < 4; i++) await nextTick(); };
function fixture(url = 'https://dav.example/books/') {
  requests.length = 0;
  const reader = globalThis.connectionTestReader = reactive({ currentBook: null });
  globalThis.connectionTestStore = reactive({ config: { url, username: 'reader' }, password: 'test-only', enabled: false, autoSync: false, status: 'idle', error: '', lastSyncAt: null });
  globalThis.connectionTestStore.trust = { allowHttp: false, hasCertificate: false };
  const app = createApp(Component);
  app.mount(document.querySelector('#app'));
  return { app, state: app._instance.setupState, store: globalThis.connectionTestStore, reader };
}

test('打开二级页立即发只读连通性检测，即使元数据同步关闭；重新进入会再检测', async () => {
  let { app } = fixture();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].client.config.password, 'test-only');
  requests[0].resolve([]); await flush();
  assert.equal(requests[0].client.closed, true);
  app.unmount();
  ({ app } = fixture());
  assert.equal(requests.length, 1);
  app.unmount();
});

test('未绑定不发请求；绑定、改密码后自动重测，卸载关闭未完成请求', async () => {
  const { app, store } = fixture('');
  assert.equal(requests.length, 0);
  store.config.url = 'https://dav.example/books/'; await flush();
  assert.equal(requests.length, 1);
  store.password = 'changed'; await flush();
  assert.equal(requests[0].client.closed, true);
  assert.equal(requests.length, 2);
  requests[0].reject(new Error('旧连接失败')); await flush();
  assert.equal(requests[1].client.closed, false);
  app.unmount();
  assert.equal(requests[1].client.closed, true);
  requests[1].resolve([]); await flush();
});


test('显示检测中、成功和失败原因，过期成功不能覆盖新检测，重试清除提示', async () => {
  const { app, state, store } = fixture();
  assert.equal(state.checkingConnection, true);
  requests[0].resolve([]); await flush();
  assert.equal(state.connectionResult, true);
  assert.equal(state.checkingConnection, false);
  store.password = 'second'; await flush();
  store.password = 'third'; await flush();
  requests[2].reject(new WebDavError('AUTH', 'WebDAV 认证失败，请检查账号和密码', 401)); await flush();
  assert.equal(state.connectionErrorLabel, 'WebDAV 认证失败，请检查账号和密码（HTTP 401）');
  requests[1].resolve([]); await flush();
  assert.equal(state.connectionErrorLabel, 'WebDAV 认证失败，请检查账号和密码（HTTP 401）');
  assert.equal(state.localError, '', '自动检测只更新连接状态，不覆盖其它操作反馈');
  state.recheckConnection();
  assert.equal(state.checkingConnection, true);
  assert.equal(state.connectionErrorLabel, '');
  requests[3].resolve([]); await flush();
  assert.equal(state.connectionResult, true);
  app.unmount();
});

test('退出在线阅读后，已打开的 WebDAV 设置页刷新缓存用量', async () => {
  const { app, state, store, reader } = fixture();
  try {
    await flush();
    assert.equal(state.remoteCacheUsedBytes, 0);
    let resolveOldEstimate;
    store.estimateRemoteCacheBytes = () => new Promise(resolve => { resolveOldEstimate = resolve; });
    reader.currentBook = { remote: true };
    await flush();
    reader.currentBook = null;
    await flush();
    reader.currentBook = { remote: true };
    await flush();
    store.estimateRemoteCacheBytes = async () => 1024 * 1024;
    reader.currentBook = null;
    await flush();
    assert.equal(state.remoteCacheUsedBytes, 1024 * 1024);
    resolveOldEstimate(512);
    await flush();
    assert.equal(state.remoteCacheUsedBytes, 1024 * 1024);
  } finally {
    app.unmount();
  }
});
