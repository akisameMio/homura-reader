import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';
import { createPinia, setActivePinia, disposePinia } from 'pinia';

// Node 不处理 Vite 的 worker 静态资源查询。
const workerHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) return { url: 'data:text/javascript,export default "worker.js"', shortCircuit: true };
    return nextResolve(specifier, context);
  }
});
const { useSyncStore } = await import('../src/stores/sync.ts');
const { useShelfStore } = await import('../src/stores/shelf.ts');
const { HomuraStore } = await import('../src/services/storage.ts');
const { makeRemoteBookSource, remoteBookId } = await import('../src/services/remoteBookSource.ts');
const { remoteFolderCollectionId, remoteFolderSourceKey } = await import('../src/services/remoteBooks.ts');
workerHook.deregister();

const CONFIG_KEY = 'homura_webdav_sync';
const config = (url = 'https://dav.example/reader/', username = 'reader') => ({
  url, username, enabled: false, autoSync: false
});

async function fixture(run) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    navigator: dom.window.navigator,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window)
  };
  let timerId = 0;
  const timers = new Map();
  const requests = [];
  let waitingRequest = null;
  const schedule = (callback, delay, interval) => {
    const id = ++timerId;
    timers.set(id, { callback, delay, interval });
    return id;
  };
  Object.assign(replacements, {
    setTimeout: (callback, delay) => schedule(callback, delay, false),
    clearTimeout: id => timers.delete(id),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearInterval: id => timers.delete(id),
    fetch: (url, options) => new Promise((resolve, reject) => {
      const request = { url, options, resolve, reject };
      if (waitingRequest) {
        const deliver = waitingRequest;
        waitingRequest = null;
        deliver(request);
      } else requests.push(request);
    })
  });
  const previous = new Map(Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const [name, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    const store = useSyncStore();
    await store.saveConfig({ ...config(), password: 'session-secret' });
    await run({
      store,
      timers,
      nextRequest: () => requests.length ? Promise.resolve(requests.shift()) : new Promise(resolve => { waitingRequest = resolve; }),
      externalConfig(next, key = CONFIG_KEY) {
        const oldValue = localStorage.getItem(CONFIG_KEY);
        if (key === null) localStorage.clear();
        else if (next === null) localStorage.removeItem(CONFIG_KEY);
        else localStorage.setItem(CONFIG_KEY, JSON.stringify(next));
        window.dispatchEvent(new window.StorageEvent('storage', {
          key, oldValue, newValue: next === null ? null : JSON.stringify(next), storageArea: localStorage
        }));
      }
    });
  } finally {
    disposePinia(pinia);
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
}

test('跨标签修改、删除配置或清空存储都会清除会话密码和旧状态', async () => {
  for (const operation of ['replace', 'remove', 'clear']) {
    await fixture(async ({ store, externalConfig, timers }) => {
      const scheduledWork = () => [...timers].filter(([, timer]) => timer.delay > 0);
      const initialTimers = scheduledWork();
      window.dispatchEvent(new window.StorageEvent('storage', { key: 'unrelated_setting' }));
      assert.equal(store.password, 'session-secret', '其它设置变化不应使同步会话失效');
      store.error = '旧错误';
      store.lastSyncAt = 1234;
      store.pendingCount = 8;
      const next = operation === 'replace' ? config('https://other.example/new', 'other') : null;
      externalConfig(next, operation === 'clear' ? null : CONFIG_KEY);
      assert.equal(store.password, '');
      assert.equal(store.enabled, false);
      assert.equal(store.error, '');
      assert.equal(store.lastSyncAt, null);
      assert.equal(store.pendingCount, 0);
      assert.equal(store.status, 'idle');
      assert.deepEqual(store.config, next
        ? { url: 'https://other.example/new/', username: 'other' }
        : { url: '', username: '' });
      assert.deepEqual(scheduledWork(), initialTimers, '停用配置后不启动额外同步定时器');
    });
  }
});

test('旧连接请求成功返回时不结束另一配置的新连接检查，且新请求不沿用旧密码', () => fixture(async ({ store, externalConfig, nextRequest }) => {
  const oldCheck = store.testConnection();
  const oldRequest = await nextRequest();
  assert.equal(store.status, 'testing');
  assert.equal(oldRequest.options.headers.Authorization, `Basic ${btoa('reader:session-secret')}`);

  externalConfig(config('https://other.example/new/', 'other'));
  const newCheck = store.testConnection();
  const newRequest = await nextRequest();
  assert.equal(newRequest.url, 'https://other.example/new/homura-sync-v1.json');
  assert.equal(newRequest.options.headers.Authorization, `Basic ${btoa('other:')}`);
  oldRequest.resolve(new Response(null, { status: 404 }));
  await oldCheck;
  assert.equal(store.status, 'testing', '过期请求不能恢复新配置的空闲状态');
  assert.equal(store.password, '');
  assert.equal(store.error, '');
  newRequest.resolve(new Response(null, { status: 404 }));
  await newCheck;
  assert.equal(store.status, 'idle');
}));

test('旧连接请求失败时不把错误写入另一标签已更新的配置', () => fixture(async ({ store, externalConfig, nextRequest }) => {
  const oldCheck = store.testConnection();
  const oldRequest = await nextRequest();
  externalConfig(config('https://other.example/new/', 'other'));
  const newCheck = store.testConnection();
  const newRequest = await nextRequest();
  const rejected = assert.rejects(oldCheck, /无法连接 WebDAV/);
  oldRequest.reject(new Error('旧服务器断开'));
  await rejected;
  assert.equal(store.status, 'testing');
  assert.equal(store.error, '');
  assert.equal(store.password, '');
  newRequest.resolve(new Response(null, { status: 404 }));
  await newCheck;
  assert.equal(store.status, 'idle');
}));


test('纯 Web 模式下保存配置不向 localStorage 明文写入密码，历史残留密码会自动剥离', () => fixture(async ({ store, externalConfig }) => {
  const savedAfterInit = JSON.parse(localStorage.getItem(CONFIG_KEY));
  assert.equal(savedAfterInit.password, undefined, '纯 Web 模式不应将密码明文写入 localStorage');
  assert.equal(store.password, 'session-secret', '当前会话内存中应保留密码');

  externalConfig({ ...config('https://saved.example/dav/', 'reader'), password: 'saved-test-password' });
  assert.equal(store.password, 'saved-test-password');
  const stripped = JSON.parse(localStorage.getItem(CONFIG_KEY));
  assert.equal(stripped.password, undefined, '恢复历史配置后应立即从 localStorage 剥离明文密码');
  assert.equal(stripped.url, 'https://saved.example/dav/');

  await store.clearConfig();
  assert.equal(store.password, '');
  assert.equal(localStorage.getItem(CONFIG_KEY), null);
}));

test('Tauri 原生环境下密码仅写入原生凭据接口，不落盘到 localStorage', () => fixture(async ({ store }) => {
  const nativeCalls = [];
  window.__TAURI__ = {
    core: {
      invoke: async (command, args) => {
        nativeCalls.push({ command, args });
        if (command === 'sync_webdav_load_credentials') {
          return { url: 'https://native.example/dav/', username: 'alice', password: 'native-secret' };
        }
        return null;
      }
    }
  };
  await store.saveConfig({ ...config('https://native.example/dav/', 'alice'), password: 'native-secret' });
  const raw = JSON.parse(localStorage.getItem(CONFIG_KEY));
  assert.equal(raw.password, undefined, '原生模式下 localStorage 不应包含密码字段');
  assert.equal(raw.url, 'https://native.example/dav/');
  assert.ok(nativeCalls.some(call => call.command === 'sync_webdav_save_credentials' && call.args?.password === 'native-secret'));
  await store.clearConfig();
  assert.ok(nativeCalls.some(call => call.command === 'sync_webdav_clear_credentials'));
}));

test('局域网 HTTP 必须明确授权，切换地址后重新确认，偏好更新保留授权', () => fixture(async ({ store }) => {
  const writes = [];
  window.__TAURI__ = { core: { invoke: async (command, args) => {
    assert.equal(command, 'sync_webdav_save_credentials');
    writes.push(args);
    return { allowHttp: args.allowHttp, hasCertificate: false };
  } } };
  const local = { ...config('http://nas.local:5000/dav/', 'alice'), password: 'test-only' };
  await assert.rejects(store.saveConfig(local), /允许此连接使用局域网 HTTP/);
  assert.equal(writes.length, 0);

  await store.saveConfig(local, { allowHttp: true });
  await store.saveConfig(local);
  assert.deepEqual(writes.map(args => args.allowHttp), [true, true]);
  assert.equal(store.trust.allowHttp, true);
  assert.equal(JSON.parse(localStorage.getItem(CONFIG_KEY)).allowHttp, undefined);

  await assert.rejects(store.saveConfig({ ...local, url: 'http://nas.local:5000/other/' }), /允许此连接使用局域网 HTTP/);
  await store.saveConfig(local, { allowHttp: false });
  assert.equal(store.trust.allowHttp, false);
}));

test('organizeRemoteFolders 默认开启并持久化至配置，清空连接后重置为默认开启', () => fixture(async ({ store, externalConfig }) => {
  assert.equal(store.organizeRemoteFolders, true);
  assert.equal(JSON.parse(localStorage.getItem(CONFIG_KEY)).organizeRemoteFolders, true);

  await store.saveConfig({ ...config(), password: 'session-secret', organizeRemoteFolders: false });
  assert.equal(store.organizeRemoteFolders, false);
  assert.equal(JSON.parse(localStorage.getItem(CONFIG_KEY)).organizeRemoteFolders, false);

  // 旧配置缺少 organizeRemoteFolders 字段时自动默认为 true
  externalConfig({ ...config('https://legacy.example/dav/', 'reader') });
  assert.equal(store.organizeRemoteFolders, true);

  await store.clearConfig();
  assert.equal(store.organizeRemoteFolders, true);
}));

test('启动初始化在 syncRemoteBooks 关闭时仍会离线解包旧版 WebDAV 根合集且不发起网络请求', async () => {
  const realSetTimeout = globalThis.setTimeout;
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://localhost/' });
  let fetchCalls = 0;
  const replacements = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    navigator: dom.window.navigator,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    setTimeout: () => 1,
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    fetch: () => {
      fetchCalls++;
      throw new Error('离线解包不应发起网络请求');
    }
  };
  const previous = new Map(Object.keys(replacements).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const originalGetSource = HomuraStore.getSource;
  const originalSaveCollections = HomuraStore.saveCollections;
  for (const [name, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  }
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });

  const pinia = createPinia();
  setActivePinia(pinia);
  try {
    const davUrl = 'https://dav.example/dav/';
    const username = 'alice';
    const source = makeRemoteBookSource(
      { url: davUrl, username, password: '' },
      { href: davUrl + 'novel.epub', name: 'novel.epub', directory: false, size: 123, etag: null }
    );
    const id = await remoteBookId(source);
    const rootId = await remoteFolderCollectionId(davUrl, username, '/');
    const sourceKey = remoteFolderSourceKey(davUrl, username);
    let saved = null;
    let resolveSaved;
    const savedPromise = new Promise(resolve => { resolveSaved = resolve; });
    HomuraStore.getSource = async bookId => bookId === id ? source : null;
    HomuraStore.saveCollections = async items => {
      saved = structuredClone(items);
      resolveSaved(saved);
      return structuredClone(items);
    };

    localStorage.setItem(CONFIG_KEY, JSON.stringify({
      url: davUrl,
      username,
      enabled: false,
      autoSync: false,
      syncRemoteBooks: false,
      organizeRemoteFolders: true
    }));

    const shelf = useShelfStore();
    shelf.library = [{ id, title: 'novel', type: 'epub', format: 'epub', remote: true, remoteShelf: true, restored: true }];
    shelf.collections = [{
      id: rootId,
      title: 'dav',
      createdAt: 100,
      bookIds: [id],
      importFolderKey: JSON.stringify([sourceKey, '/'])
    }];

    const store = useSyncStore();
    await store.initialize();
    await Promise.race([
      savedPromise,
      new Promise((_, reject) => realSetTimeout(() => reject(new Error('等待离线解包超时')), 2000))
    ]);
    assert.equal(fetchCalls, 0);
    assert.deepEqual(saved, []);
    assert.deepEqual(shelf.collections, []);
  } finally {
    HomuraStore.getSource = originalGetSource;
    HomuraStore.saveCollections = originalSaveCollections;
    disposePinia(pinia);
    dom.window.close();
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  }
});
