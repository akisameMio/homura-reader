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
compiled = compiled.replace(/import \{ useGDriveStore \} from '[^']+';/, "const useGDriveStore = () => globalThis.connectionTestGDrive;");
compiled = compiled.replace(/import \{ useOneDriveStore \} from '[^']+';/, "const useOneDriveStore = () => globalThis.connectionTestOneDrive;");
compiled = compiled.replace(/import \{ useShelfStore \} from '[^']+';/, 'const useShelfStore = () => ({ library: [] });');
compiled = compiled.replace(/import \{ useReaderStore \} from '[^']+';/, 'const useReaderStore = () => globalThis.connectionTestReader;');
compiled = compiled.replace(/import \{ useI18n \} from '[^']+';/, "const useI18n = () => ({ t: globalThis.connectionTestTranslate, locale: { value: 'zh-CN' } });");
compiled = compiled.replace(/import \{ useViewport \} from '[^']+';/, 'const useViewport = () => ({ isCompact: ref(false) });');
compiled = compiled.replace(/import \{ toast \} from '[^']+';/, "const toast = globalThis.connectionTestToast;");
compiled = compiled.replace(/import \{ WebDavBooksClient \} from '[^']+';/, 'const WebDavBooksClient = globalThis.connectionTestClient;');
compiled = compiled.replace(/import \{ createWebDavBrowserAdapter \} from '[^']+';/, 'const createWebDavBrowserAdapter = () => null;');
compiled = compiled.replace(/from '\.\.\/services\/([^']+\.ts)'/g, (_, rel) => `from '${new URL(`../src/services/${rel}`, import.meta.url).href}'`);
compiled = compiled.replace(/import (\w+) from '[^']+\.vue';/g, 'const $1 = {};');
const { code } = await transform(compiled, { loader: 'ts', format: 'esm' });
const requests = [];
const toastCalls = [];
globalThis.connectionTestToast = {
  info(message, options) { toastCalls.push({ kind: 'info', message, options }); },
  success(message, options) { toastCalls.push({ kind: 'success', message, options }); },
  warning(message, options) { toastCalls.push({ kind: 'warning', message, options }); },
  error(message, options) { toastCalls.push({ kind: 'error', message, options }); },
  loading(message, options) { toastCalls.push({ kind: 'loading', message, options }); },
  update(id, patch) { toastCalls.push({ kind: 'update', id, patch }); },
  dismiss(id) { toastCalls.push({ kind: 'dismiss', id }); },
  dismissAll() { toastCalls.push({ kind: 'dismissAll' }); }
};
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
  toastCalls.length = 0;
  const reader = globalThis.connectionTestReader = reactive({ currentBook: null });
  globalThis.connectionTestGDrive = reactive({ supported: false, authorized: false, syncEnabled: false, tokenInvalid: false, connectionState: 'idle', initialize: async () => {} });
  globalThis.connectionTestOneDrive = reactive({ supported: false, authorized: false, syncEnabled: false, tokenInvalid: false, connectionState: 'idle', initialize: async () => {} });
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
  assert.equal(toastCalls.some(call => call.kind === 'error'), false, '自动检测失败不应弹 toast');
  requests[1].resolve([]); await flush();
  assert.equal(state.connectionErrorLabel, 'WebDAV 认证失败，请检查账号和密码（HTTP 401）');
  assert.equal(state.localError, '', '自动检测只更新连接状态，不覆盖其它操作反馈');
  state.recheckConnection();
  assert.equal(state.checkingConnection, true);
  assert.equal(state.connectionErrorLabel, '');
  requests[3].reject(new WebDavError('AUTH', 'WebDAV 认证失败，请检查账号和密码', 401)); await flush();
  assert.deepEqual(
    toastCalls.findLast(call => call.kind === 'error'),
    { kind: 'error', message: 'WebDAV 认证失败，请检查账号和密码（HTTP 401）', options: { id: 'webdav-connection-error' } }
  );
  state.recheckConnection();
  requests[4].resolve([]); await flush();
  assert.equal(state.connectionResult, true);
  assert.deepEqual(toastCalls.findLast(call => call.kind === 'dismiss'), { kind: 'dismiss', id: 'webdav-connection-error' });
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

test('进度与合集同步三态切换（停用 / 手动 / 自动）映射 enabled/autoSync 并在保存失败时回滚', async () => {
  const { app, state, store } = fixture();
  const saved = [];
  store.saveConfig = async next => {
    saved.push({ enabled: next.enabled, autoSync: next.autoSync });
    store.enabled = next.enabled;
    store.autoSync = next.autoSync;
  };
  try {
    await flush();
    assert.equal(state.metadataSyncMode, 'off');

    state.setMetadataSyncMode('manual');
    await flush();
    assert.equal(state.metadataSyncMode, 'manual');
    assert.deepEqual(saved[saved.length - 1], { enabled: true, autoSync: false });

    state.setMetadataSyncMode('auto');
    await flush();
    assert.equal(state.metadataSyncMode, 'auto');
    assert.deepEqual(saved[saved.length - 1], { enabled: true, autoSync: true });

    state.setMetadataSyncMode('off');
    await flush();
    assert.equal(state.metadataSyncMode, 'off');
    assert.equal(saved[saved.length - 1].enabled, false);

    // 切回自动后模拟保存失败，应自动回滚到 off
    store.saveConfig = async () => { throw new Error('保存失败'); };
    state.setMetadataSyncMode('auto');
    await flush();
    assert.equal(state.metadataSyncMode, 'off');
    assert.equal(state.localError, '保存失败');
  } finally {
    app.unmount();
  }
});

test('配置保存、断开连接、无效证书与清空缓存均通过 toast 反馈', async () => {
  const { app, state, store } = fixture();
  try {
    await flush();
    state.openEditor();
    state.draft.url = 'https://dav.example/books/';

    // 无效证书（0 字节）
    state.selectCertificate({ target: { files: [{ name: 'bad.pem', size: 0 }], value: 'bad.pem' } });
    assert.deepEqual(toastCalls.findLast(call => call.kind === 'error'), {
      kind: 'error',
      message: '证书无效，请选择 PEM 或 DER 格式的证书文件（最大 16 KiB）',
      options: { id: 'webdav-config-error' }
    });

    // 保存失败
    store.saveConfig = async () => { throw new Error('保存连接失败'); };
    await state.save();
    assert.deepEqual(toastCalls.findLast(call => call.kind === 'error'), {
      kind: 'error',
      message: '保存连接失败',
      options: { id: 'webdav-config-error' }
    });

    // 断开连接失败
    store.clearConfig = async () => { throw new Error('删除连接失败'); };
    await state.disconnect();
    assert.deepEqual(toastCalls.findLast(call => call.kind === 'error'), {
      kind: 'error',
      message: '删除连接失败',
      options: { id: 'webdav-config-error' }
    });

    // 清空缓存成功与失败
    store.clearRemoteCache = async () => {};
    await state.clearRemoteCache();
    assert.deepEqual(toastCalls.findLast(call => call.kind === 'success'), {
      kind: 'success',
      message: '云端缓存已清空',
      options: { id: 'webdav-remote-cache' }
    });

    store.clearRemoteCache = async () => { throw new Error('清空异常'); };
    await state.clearRemoteCache();
    assert.deepEqual(toastCalls.findLast(call => call.kind === 'error'), {
      kind: 'error',
      message: '清空失败，请重试',
      options: { id: 'webdav-remote-cache' }
    });
  } finally {
    app.unmount();
  }
});

test('远程目录浏览抽屉受连接状态与编辑态保护，清空连接时自动收起', async () => {
  const { app, state, store } = fixture('');
  try {
    await flush();
    state.openBrowser();
    assert.equal(state.browserOpen, false, '未绑定连接时不应打开浏览抽屉');

    store.config.url = 'https://dav.example/books/';
    await flush();
    state.openBrowser();
    assert.equal(state.browserOpen, true);

    state.openEditor();
    assert.equal(state.browserOpen, false, '打开配置编辑抽屉时应关闭浏览抽屉');

    state.openBrowser();
    assert.equal(state.browserOpen, true);
    state.browserSaving = true;
    store.config.url = '';
    await flush();
    assert.equal(state.browserOpen, false, '断开连接后应自动收起浏览抽屉');
    assert.equal(state.browserSaving, false);
  } finally {
    app.unmount();
  }
});
