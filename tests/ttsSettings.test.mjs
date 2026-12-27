import assert from 'node:assert/strict';
import test from 'node:test';
import { TTS_BREAKPOINT_LIMIT } from '../src/services/ttsConstraints.ts';
import { createDefaultProvider } from '../src/services/ttsProviders.ts';
import {
  TTS_BREAKPOINTS_STORAGE_KEY,
  TTS_PRESETS_STORAGE_KEY,
  TTS_PROVIDERS_STORAGE_KEY,
  TTS_SETTINGS_STORAGE_KEY,
  createMemoryCredentialVaultAdapter,
  createMemoryStorageAdapter,
  createSessionOnlyCredentialVaultAdapter,
  createTtsSettingsRepository
} from '../src/services/ttsSettings.ts';

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test('web mode never persists apiKey and immediately strips legacy plaintext and unknown fields', () => {
  const storage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      {
        id: 'prov_legacy',
        type: 'openai',
        name: 'Legacy',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-legacy',
        extraSecret: 'must-drop'
      }
    ]),
    [TTS_PRESETS_STORAGE_KEY]: JSON.stringify([
      {
        id: 'preset_legacy',
        name: 'Legacy Preset',
        mode: 'openai',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'sk-preset-legacy'
      }
    ])
  });

  const repo = createTtsSettingsRepository({
    storage,
    vault: createSessionOnlyCredentialVaultAdapter()
  });

  const snap = repo.getSnapshot();
  assert.equal(snap.providers[0].apiKey, 'sk-legacy');
  assert.equal(snap.presets[0].apiKey, 'sk-preset-legacy');

  const storedProviders = JSON.parse(storage.getItem(TTS_PROVIDERS_STORAGE_KEY));
  assert.equal(storedProviders[0].apiKey, undefined);
  assert.equal(storedProviders[0].extraSecret, undefined);
  const storedPresets = JSON.parse(storage.getItem(TTS_PRESETS_STORAGE_KEY));
  assert.equal(storedPresets[0].apiKey, undefined);

  repo.saveProvider(createDefaultProvider('openai', { id: 'prov_new', apiKey: 'sk-new-secret' }));
  const afterSave = JSON.parse(storage.getItem(TTS_PROVIDERS_STORAGE_KEY));
  assert.equal(afterSave.every(item => item.apiKey === undefined), true);
  assert.equal(repo.getSnapshot().providers.find(item => item.id === 'prov_new')?.apiKey, 'sk-new-secret');
});

test('native mode migrates legacy plaintext to vault, strips storage, and still strips when vault fails', async () => {
  const storage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'prov_native', type: 'openai', name: 'Native', baseUrl: 'https://api.example.com/v1' },
      { id: 'prov_old', type: 'openai', name: 'Old', baseUrl: 'https://old.example.com/v1', apiKey: 'sk-old' }
    ])
  });
  const savedSnapshots = [];
  const baseVault = createMemoryCredentialVaultAdapter({
    persistent: true,
    initial: { prov_native: 'sk-native' }
  });
  const vault = {
    ...baseVault,
    async save(apiKeys) {
      savedSnapshots.push({ ...apiKeys });
      return baseVault.save(apiKeys);
    }
  };

  const repo = createTtsSettingsRepository({ storage, vault });
  await repo.whenCredentialsReady();

  assert.deepEqual(savedSnapshots, [{ prov_native: 'sk-native', prov_old: 'sk-old' }]);
  const cleaned = JSON.parse(storage.getItem(TTS_PROVIDERS_STORAGE_KEY));
  assert.equal(cleaned.every(item => item.apiKey === undefined), true);
  assert.equal(repo.getSnapshot().providers.find(item => item.id === 'prov_native')?.apiKey, 'sk-native');
  assert.equal(repo.getSnapshot().providers.find(item => item.id === 'prov_old')?.apiKey, 'sk-old');

  // 原生加载失败时仍必须剥离明文且 whenCredentialsReady() 不 reject
  const failStorage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'prov_f', type: 'openai', name: 'Fail', apiKey: 'sk-must-strip' }
    ])
  });
  const failLoadRepo = createTtsSettingsRepository({
    storage: failStorage,
    vault: createMemoryCredentialVaultAdapter({ persistent: true, failLoad: true })
  });
  await failLoadRepo.whenCredentialsReady();
  assert.equal(JSON.parse(failStorage.getItem(TTS_PROVIDERS_STORAGE_KEY))[0].apiKey, undefined);

  // 原生保存失败时同样必须剥离明文
  const failSaveStorage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'prov_s', type: 'openai', name: 'FailSave', apiKey: 'sk-must-strip-2' }
    ])
  });
  const failSaveRepo = createTtsSettingsRepository({
    storage: failSaveStorage,
    vault: createMemoryCredentialVaultAdapter({ persistent: true, failSave: true })
  });
  await failSaveRepo.whenCredentialsReady();
  assert.equal(JSON.parse(failSaveStorage.getItem(TTS_PROVIDERS_STORAGE_KEY))[0].apiKey, undefined);
});

test('in-flight hydration edit/clear defers vault write and never clobbers unloaded provider secrets', async () => {
  const storage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'prov_a', type: 'openai', name: 'A', baseUrl: 'https://a.example.com/v1' },
      { id: 'prov_b', type: 'openai', name: 'B', baseUrl: 'https://b.example.com/v1' },
      { id: 'prov_c', type: 'openai', name: 'C', baseUrl: 'https://c.example.com/v1' }
    ])
  });
  const gate = createDeferred();
  const savedSnapshots = [];
  const vault = {
    persistent: true,
    async load() {
      await gate.promise;
      return { prov_a: 'old-a', prov_b: 'keep-b', prov_c: 'old-c' };
    },
    async save(apiKeys) {
      savedSnapshots.push({ ...apiKeys });
    },
    async clear() {
      savedSnapshots.push({});
    }
  };

  const repo = createTtsSettingsRepository({ storage, vault });

  // 水合尚在途：用户修改 prov_a 密钥，并显式清空 prov_c 密钥
  repo.saveProvider(createDefaultProvider('openai', { id: 'prov_a', apiKey: 'user-a' }));
  repo.saveProvider(createDefaultProvider('openai', { id: 'prov_c', apiKey: '' }));
  // 调语速（touchCredentials: false）不应标脏 prov_b，也不得抢先写 vault
  const provB = repo.getSnapshot().providers.find(item => item.id === 'prov_b');
  repo.saveProvider({ ...provB, rate: 1.5 }, { touchCredentials: false, syncPresets: false });

  assert.equal(savedSnapshots.length, 0, '水合完成前不得抢先写 vault 覆灭未加载的 prov_b');

  // 放行原生 load
  gate.resolve();
  await repo.whenCredentialsReady();

  const snap = repo.getSnapshot();
  assert.equal(snap.providers.find(item => item.id === 'prov_a')?.apiKey, 'user-a');
  assert.equal(snap.providers.find(item => item.id === 'prov_b')?.apiKey, 'keep-b');
  assert.equal(snap.providers.find(item => item.id === 'prov_c')?.apiKey, '');
  assert.equal(snap.providers.find(item => item.id === 'prov_b')?.rate, 1.5);
  assert.deepEqual(savedSnapshots, [{ prov_a: 'user-a', prov_b: 'keep-b' }]);
});

test('reloadFromStorage invalidates stale hydration, preserves secrets on settings-only reload, and dispose silences callbacks', async () => {
  const storage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'prov_1', type: 'openai', name: 'P1', baseUrl: 'https://p1.example.com/v1' }
    ])
  });
  const firstGate = createDeferred();
  const secondGate = createDeferred();
  let loadCount = 0;
  const vault = {
    persistent: true,
    async load() {
      loadCount += 1;
      if (loadCount === 1) {
        await firstGate.promise;
        return { prov_1: 'stale-key' };
      }
      await secondGate.promise;
      return { prov_1: 'fresh-key' };
    },
    async save() {},
    async clear() {}
  };

  const repo = createTtsSettingsRepository({ storage, vault });
  let notifications = 0;
  repo.subscribe(() => { notifications += 1; });

  // 触发跨标签重载，应使第一次在途水合失效
  repo.reloadFromStorage(TTS_PROVIDERS_STORAGE_KEY);
  firstGate.resolve();
  await Promise.resolve();
  assert.equal(repo.getSnapshot().providers[0].apiKey, '');

  secondGate.resolve();
  await repo.whenCredentialsReady();
  assert.equal(repo.getSnapshot().providers[0].apiKey, 'fresh-key');

  // 仅 settings 变化不应清空内存中的 apiKey
  storage.setItem(TTS_SETTINGS_STORAGE_KEY, JSON.stringify({ engine: 'http', rate: 1.75 }));
  assert.equal(repo.handlesStorageKey(TTS_SETTINGS_STORAGE_KEY), true);
  assert.equal(repo.handlesStorageKey('unrelated_key'), false);
  repo.reloadFromStorage(TTS_SETTINGS_STORAGE_KEY);
  assert.equal(repo.getSnapshot().settings.rate, 1.75);
  assert.equal(repo.getSnapshot().providers[0].apiKey, 'fresh-key');

  // dispose 后不再推送回调也不再触发新写入
  const beforeDispose = notifications;
  repo.dispose();
  repo.patchSettings({ rate: 2.0 });
  assert.equal(notifications, beforeDispose);
});

test('deleteProvider prevents removing last card and vault write chain clears when all secrets removed', async () => {
  const storage = createMemoryStorageAdapter({
    [TTS_PROVIDERS_STORAGE_KEY]: JSON.stringify([
      { id: 'sys_1', type: 'system', name: 'System' },
      { id: 'prov_x', type: 'openai', name: 'X', baseUrl: 'https://x.example.com/v1' }
    ])
  });
  const ops = [];
  const vault = {
    persistent: true,
    async load() { return { prov_x: 'sk-x' }; },
    async save(apiKeys) { ops.push({ op: 'save', apiKeys: { ...apiKeys } }); },
    async clear() { ops.push({ op: 'clear' }); }
  };

  const repo = createTtsSettingsRepository({ storage, vault });
  await repo.whenCredentialsReady();
  assert.equal(repo.deleteProvider('prov_x'), true);
  assert.equal(repo.deleteProvider('sys_1'), false, '禁止删空最后 1 张提供商卡片');
  assert.equal(repo.getSnapshot().providers.length, 1);

  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(ops, [{ op: 'clear' }]);
});

test('storage quota failures fall back to instance memory and breakpoints dedupe, sort, and cap at 200', () => {
  const throwingStorage = {
    getItem() { return null; },
    setItem() { throw new Error('QuotaExceededError'); }
  };
  const repo = createTtsSettingsRepository({
    storage: throwingStorage,
    vault: createSessionOnlyCredentialVaultAdapter()
  });

  repo.patchSettings({ rate: 1.8 });
  assert.equal(repo.getSnapshot().settings.rate, 1.8);

  repo.saveBreakpoint({ bookId: 'b1', chapterIndex: 1, segmentIndex: 2, textPrefix: 'old', updatedAt: 10 });
  repo.saveBreakpoint({ bookId: 'b1', chapterIndex: 2, segmentIndex: 5, textPrefix: 'new', updatedAt: 20 });
  assert.equal(repo.listBreakpoints().length, 1);
  assert.equal(repo.getBreakpoint('b1')?.textPrefix, 'new');

  for (let i = 0; i < TTS_BREAKPOINT_LIMIT + 10; i++) {
    repo.saveBreakpoint({
      bookId: `bk_${i}`,
      chapterIndex: 0,
      segmentIndex: i,
      textPrefix: `p_${i}`,
      updatedAt: 100 + i
    });
  }
  const list = repo.listBreakpoints();
  assert.equal(list.length, TTS_BREAKPOINT_LIMIT);
  assert.equal(list[0].bookId, `bk_${TTS_BREAKPOINT_LIMIT + 9}`);
  assert.equal(repo.getBreakpoint('b1'), null);

  repo.deleteBreakpoint(`bk_${TTS_BREAKPOINT_LIMIT + 9}`);
  assert.equal(repo.listBreakpoints().length, TTS_BREAKPOINT_LIMIT - 1);
  repo.clearBreakpoints();
  assert.equal(repo.listBreakpoints().length, 0);
  assert.equal(throwingStorage.getItem(TTS_BREAKPOINTS_STORAGE_KEY), null);
});
