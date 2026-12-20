import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

test('Android 返回监听在书架与阅读器之间保持注册', async () => {
  const { window } = new JSDOM('<div id="app"></div>');
  Object.defineProperty(window.navigator, 'userAgent', { value: 'Android', configurable: true });
  Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
  Object.assign(globalThis, {
    window,
    document: window.document,
    Element: window.Element,
    SVGElement: window.SVGElement,
    Node: window.Node,
    cancelAnimationFrame: () => {}
  });
  window.matchMedia = () => ({ matches: true });

  let backHandler;
  let registrations = 0;
  let removals = 0;
  let exits = 0;
  let toasts = 0;
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async handler => {
        registrations++;
        backHandler = handler;
        return { unregister: async () => { removals++; } };
      },
      exit: async () => { exits++; }
    },
    core: { invoke: async command => { if (command === 'plugin:android-toast|show') toasts++; } }
  };

  const { createApp, h, nextTick, reactive } = await import('vue');
  const { useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const { useReaderBackDismiss } = await import('../src/composables/useReaderBackDismiss.ts');
  const reader = reactive({
    currentBook: null,
    closeReader() { this.currentBook = null; }
  });
  const ui = reactive({
    readerDrawerOpen: false,
    settingsOpen: false,
    tocOpen: false,
    fontMenuOpen: false,
    closeSettings() { this.settingsOpen = false; this.readerDrawerOpen = false; },
    closeToc() { this.tocOpen = false; this.readerDrawerOpen = false; },
    closeFontMenu() { this.fontMenuOpen = false; this.readerDrawerOpen = false; }
  });
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => false);
      useReaderBackDismiss(reader, ui);
      return () => h('div');
    }
  });
  app.mount('#app');
  await nextTick();
  assert.equal(registrations, 1);

  backHandler();
  assert.equal(toasts, 1);
  reader.currentBook = { id: 'book' };
  await nextTick();
  ui.readerDrawerOpen = true;
  ui.settingsOpen = true;
  backHandler();
  assert.equal(ui.readerDrawerOpen, false);
  assert.ok(reader.currentBook);
  ui.readerDrawerOpen = true;
  ui.tocOpen = true;
  backHandler();
  assert.equal(ui.tocOpen, false);
  assert.equal(ui.readerDrawerOpen, false);
  assert.ok(reader.currentBook);
  ui.readerDrawerOpen = true;
  ui.fontMenuOpen = true;
  backHandler();
  assert.equal(ui.fontMenuOpen, false);
  assert.equal(ui.readerDrawerOpen, false);
  assert.ok(reader.currentBook);
  backHandler();
  await nextTick();
  assert.equal(reader.currentBook, null);
  assert.equal(exits, 0);
  assert.equal(registrations, 1);
  assert.equal(removals, 0);

  backHandler();
  assert.equal(toasts, 2);
  assert.equal(exits, 0);
  backHandler();
  await nextTick();
  assert.equal(exits, 1);
  app.unmount();
  await nextTick();
  assert.equal(removals, 1);
});

test('预见式返回只注册一个原生通道，按手势归属转发并保留常驻回退', async () => {
  let nativeHandler;
  let fallbackHandler;
  let fallbackCalls = 0;
  const commands = [];
  const registeredChannels = [];
  window.__TAURI__ = {
    app: { onBackButtonPress: async handler => { fallbackHandler = handler; } },
    core: {
      Channel: class { constructor(handler) { this.handler = handler; } },
      async invoke(command, args) {
        commands.push(command.split('|')[1]);
        if (command.endsWith('|supported')) return { supported: true };
        if ((command.endsWith('|enable') || command.endsWith('|disable')) && args?.handler) {
          registeredChannels.push(args.handler);
          nativeHandler = args.handler.handler;
        }
      }
    }
  };
  const { createApp, h, reactive, ref } = await import('vue');
  const { registerReaderBackHandler, useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const { registerSheetDialog } = await import('../src/services/sheetDialogs.ts');
  const reader = reactive({ currentBook: null });
  const settings = ref(false);
  const detailPhases = [];
  const readerPhases = [];
  const unregister = registerReaderBackHandler(() => {}, event => readerPhases.push(event.phase));
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => { fallbackCalls++; return true; }, {
        enabled: () => settings.value,
        handle: event => detailPhases.push(event.phase)
      });
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await tick();
    assert.deepEqual(commands, ['supported', 'disable']);
    settings.value = true;
    await tick();
    assert.deepEqual(commands, ['supported', 'disable', 'enable']);
    fallbackHandler();
    assert.equal(fallbackCalls, 1);

    nativeHandler({ phase: 'started' });
    nativeHandler({ phase: 'progressed', progress: 0.2 });
    reader.currentBook = { id: 'book' };
    await tick();
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(detailPhases, ['started', 'progressed', 'cancelled']);
    assert.deepEqual(readerPhases, []);
    nativeHandler({ phase: 'started' });
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(readerPhases, ['started', 'invoked']);
    assert.deepEqual(commands, ['supported', 'disable', 'enable']);

    const lower = document.createElement('dialog');
    const upper = document.createElement('dialog');
    const cancellations = [];
    lower.addEventListener('cancel', () => cancellations.push('lower'));
    upper.addEventListener('cancel', () => cancellations.push('upper'));
    const releaseLower = registerSheetDialog(lower, null);
    const releaseUpper = registerSheetDialog(upper, null);
    try {
      fallbackHandler();
      nativeHandler({ phase: 'started' });
      nativeHandler({ phase: 'progressed', progress: 0.2 });
      nativeHandler({ phase: 'invoked' });
      assert.deepEqual(cancellations, ['upper', 'upper']);
      assert.deepEqual(readerPhases, ['started', 'invoked']);
    } finally {
      releaseUpper();
      releaseLower();
    }

    reader.currentBook = null;
    await tick();
    nativeHandler({ phase: 'started' });
    settings.value = false;
    await tick();
    assert.deepEqual(commands, ['supported', 'disable', 'enable'], '等待原手势结束再注销通道');
    nativeHandler({ phase: 'cancelled' });
    await tick();
    assert.deepEqual(commands, ['supported', 'disable', 'enable', 'disable']);

    settings.value = true;
    await tick();
    assert.deepEqual(commands, ['supported', 'disable', 'enable', 'disable', 'enable']);
    assert.equal(registeredChannels.length, 1, '重启系统回调时不重新序列化 JS 通道');
    nativeHandler({ phase: 'started' });
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(detailPhases.slice(-2), ['started', 'invoked']);
  } finally {
    app.unmount();
    unregister();
  }
});

test('阅读器后挂载注册返回处理器时也会触发原生预见式返回启用', async () => {
  const commands = [];
  let nativeHandler = null;
  let exits = 0;
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async () => ({ unregister: async () => {} }),
      exit: async () => { exits++; }
    },
    core: {
      Channel: class { constructor(handler) { this.handler = handler; } },
      async invoke(command, args) {
        commands.push(command.split('|')[1]);
        if (command.endsWith('|supported')) return { supported: true };
        if ((command.endsWith('|enable') || command.endsWith('|disable')) && args?.handler) nativeHandler = args.handler.handler;
      }
    }
  };
  const { createApp, h, reactive } = await import('vue');
  const { registerReaderBackHandler, useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const reader = reactive({ currentBook: { id: 'already-open' } });
  const readerPhases = [];
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => false);
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  let unregister = () => {};
  try {
    await tick();
    assert.deepEqual(commands, ['supported', 'disable']);
    unregister = registerReaderBackHandler(() => {}, event => readerPhases.push(event.phase));
    await tick();
    assert.deepEqual(commands, ['supported', 'disable', 'enable']);
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(readerPhases, ['invoked']);
    assert.equal(exits, 0);
  } finally {
    app.unmount();
    unregister();
  }
});

test('启动时 onBackButtonPress 注册失败会在开书时自动重试，阅读侧滑返回不直接退出', async () => {
  let attempts = 0;
  let backHandler = null;
  let exits = 0;
  let toasts = 0;
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async handler => {
        attempts++;
        if (attempts === 1) throw new Error('bridge not ready');
        backHandler = handler;
        return { unregister: async () => {} };
      },
      exit: async () => { exits++; }
    },
    core: { invoke: async command => { if (command === 'plugin:android-toast|show') toasts++; } }
  };
  const { createApp, h, nextTick, reactive } = await import('vue');
  const { useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const { useReaderBackDismiss } = await import('../src/composables/useReaderBackDismiss.ts');
  const reader = reactive({
    currentBook: null,
    closeReader() { this.currentBook = null; }
  });
  const ui = reactive({
    readerDrawerOpen: false,
    settingsOpen: false,
    tocOpen: false,
    fontMenuOpen: false,
    closeSettings() { this.settingsOpen = false; this.readerDrawerOpen = false; },
    closeToc() { this.tocOpen = false; this.readerDrawerOpen = false; },
    closeFontMenu() { this.fontMenuOpen = false; this.readerDrawerOpen = false; }
  });
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => false);
      useReaderBackDismiss(reader, ui);
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await tick();
    assert.equal(attempts, 1);
    assert.equal(backHandler, null);

    reader.currentBook = { id: 'book-retry' };
    await tick();
    assert.equal(attempts, 2);
    assert.equal(typeof backHandler, 'function');

    backHandler();
    await nextTick();
    assert.equal(reader.currentBook, null);
    assert.equal(exits, 0);
    assert.equal(toasts, 0);
  } finally {
    app.unmount();
  }
});

test('主页双击返回优先退回后台不杀进程，回到前台后可再次双击退回后台', async () => {
  let backHandler = null;
  let nativeHandler = null;
  let released = false;
  let exits = 0;
  let toasts = 0;
  let movedToBackground = 0;
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async handler => {
        backHandler = handler;
        return { unregister: async () => {} };
      },
      exit: async () => { exits++; }
    },
    core: {
      Channel: class { constructor(handler) { this.handler = handler; } },
      invoke: async (command, args) => {
        if (command.endsWith('|supported')) return { supported: true };
        if (command.endsWith('|disable')) {
          if (args?.handler) nativeHandler = args.handler.handler;
          if (args?.releaseChannel) released = true;
        }
        if (command === 'plugin:android-toast|show') toasts++;
        if (command === 'plugin:android-predictive-back|moveToBackground') {
          movedToBackground++;
          return { moved: true };
        }
      }
    }
  };
  const { createApp, h, reactive } = await import('vue');
  const { useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const reader = reactive({ currentBook: null });
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => false);
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await tick();
    backHandler();
    assert.equal(toasts, 1);
    assert.equal(movedToBackground, 0);
    backHandler();
    await tick();
    assert.equal(movedToBackground, 1);
    assert.equal(exits, 0);

    // 原生常驻兜底与 Tauri 返回事件采用相同的双击规则。
    assert.equal(typeof nativeHandler, 'function');
    nativeHandler({ phase: 'invoked' });
    assert.equal(movedToBackground, 1);
    nativeHandler({ phase: 'invoked' });
    await tick();
    assert.equal(movedToBackground, 2);
    assert.equal(exits, 0);
  } finally {
    app.unmount();
    await tick();
  }
  assert.equal(released, true);
});

test('enable 瞬态失败不会永久关闭预见式返回，回到前台后自动重新同步', async () => {
  let enableAttempts = 0;
  let nativeHandler = null;
  let supportedRef = null;
  const readerPhases = [];
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async () => ({ unregister: async () => {} }),
      exit: async () => {}
    },
    core: {
      Channel: class { constructor(handler) { this.handler = handler; } },
      async invoke(command, args) {
        if (command.endsWith('|supported')) return { supported: true };
        if ((command.endsWith('|enable') || command.endsWith('|disable')) && args?.handler) {
          nativeHandler = args.handler.handler;
        }
        if (command.endsWith('|enable')) {
          enableAttempts++;
          if (enableAttempts === 1) throw new Error('Activity is finishing');
        }
      }
    }
  };
  const { createApp, h, reactive } = await import('vue');
  const { registerReaderBackHandler, useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const reader = reactive({ currentBook: null });
  const unregister = registerReaderBackHandler(() => {}, event => readerPhases.push(event.phase));
  const app = createApp({
    setup() {
      supportedRef = useAndroidBackExit(reader, () => false);
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await tick();
    reader.currentBook = { id: 'book-recover' };
    await tick();
    assert.equal(enableAttempts, 1);
    assert.equal(supportedRef.value, true, '瞬态失败后仍保持预见式返回能力开启');

    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    await tick();
    assert.equal(enableAttempts, 2, '回到前台时自动重试 enable');
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(readerPhases, ['invoked']);
  } finally {
    app.unmount();
    unregister();
  }
});

test('Android 原生插件守卫主线程调度、预见式返回优先级与压缩包编码回退', () => {
  const root = new URL('../src-tauri/plugins/', import.meta.url);
  const read = path => readFileSync(new URL(path, root), 'utf8');

  const predictivePlugin = read('android-predictive-back/android/src/main/java/com/homura/reader/predictiveback/PredictiveBackPlugin.kt');
  assert.match(predictivePlugin, /runOnUiThread/);
  assert.match(predictivePlugin, /OnBackPressedCallback/);
  assert.match(predictivePlugin, /PluginManager\.activity/);
  assert.match(predictivePlugin, /override fun onRestart/);
  assert.match(predictivePlugin, /override fun onDestroy/);
  assert.match(predictivePlugin, /currentActivity === activity/);
  assert.match(predictivePlugin, /moveTaskToBack\(true\)/);

  const predictiveReg = read('android-predictive-back/android/src/main/java/com/homura/reader/predictiveback/PredictiveBackRegistration.kt');
  assert.match(predictiveReg, /activity\.onBackInvokedDispatcher\.registerOnBackInvokedCallback/);
  assert.match(predictiveReg, /PRIORITY_OVERLAY/);

  const volumePlugin = read('android-volume-keys/android/src/main/java/com/homura/reader/volumekeys/VolumeKeysPlugin.kt');
  assert.match(volumePlugin, /activity\.runOnUiThread[\s\S]*webViewRef\?\.requestFocus\(\)/);

  const archivePlugin = read('android-archive/android/src/main/java/com/homura/reader/archive/AndroidArchivePlugin.kt');
  assert.match(archivePlugin, /Shift_JIS/);
  assert.match(archivePlugin, /GB18030/);
  assert.match(archivePlugin, /jfif/);
  assert.match(archivePlugin, /referenceSessions/);
  assert.match(archivePlugin, /closeAllReferenceSessions/);
  assert.match(archivePlugin, /invalidateReferenceSession/);
  assert.match(archivePlugin, /fun openPdf\(/);
  assert.match(archivePlugin, /PdfRenderer/);
  assert.match(archivePlugin, /ensurePdfPageFile/);
  assert.match(archivePlugin, /schedulePdfPrefetch/);
});

test('展开锁定或异步注销窗口期内漏进的陈旧预测手势绝不误触「再按一次退出」', async () => {
  let nativeHandler = null;
  let toasts = 0;
  let movedToBackground = 0;
  let dismissCalls = 0;
  let hasOverlay = false;
  window.__TAURI__ = {
    app: {
      onBackButtonPress: async () => ({ unregister: async () => {} }),
      exit: async () => {}
    },
    core: {
      Channel: class { constructor(handler) { this.handler = handler; } },
      async invoke(command, args) {
        if (command.endsWith('|supported')) return { supported: true };
        if ((command.endsWith('|enable') || command.endsWith('|disable')) && args?.handler) {
          nativeHandler = args.handler.handler;
        }
        if (command === 'plugin:android-toast|show') toasts++;
        if (command === 'plugin:android-predictive-back|moveToBackground') {
          movedToBackground++;
          return { moved: true };
        }
      }
    }
  };
  const { createApp, h, reactive, ref } = await import('vue');
  const { useAndroidBackExit } = await import('../src/composables/useAndroidBackExit.ts');
  const reader = reactive({ currentBook: null });
  const detailReady = ref(false);
  const detailPhases = [];
  const app = createApp({
    setup() {
      useAndroidBackExit(reader, () => {
        dismissCalls++;
        return hasOverlay;
      }, {
        enabled: () => detailReady.value,
        handle: event => detailPhases.push(event.phase)
      });
      return () => h('div');
    }
  });
  app.mount('#app');
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    await tick();
    // 1. 详情页展开未落定或退场异步注销窗口期内，陈旧的 started -> progressed -> invoked 不能触发退出提示
    nativeHandler({ phase: 'started' });
    nativeHandler({ phase: 'progressed', progress: 0.35 });
    nativeHandler({ phase: 'invoked' });
    assert.deepEqual(detailPhases, []);
    assert.equal(dismissCalls, 1);
    assert.equal(toasts, 0);
    assert.equal(movedToBackground, 0);

    // 2. 下层仍有浮层时，陈旧手势 invoked 仍可安全交给 dismissOverlay 消费
    hasOverlay = true;
    nativeHandler({ phase: 'started' });
    nativeHandler({ phase: 'invoked' });
    assert.equal(dismissCalls, 2);
    assert.equal(toasts, 0);

    // 3. 回到主页后真正的兜底返回（无 started 阶段）仍正常触发「再按一次退出」与退回后台
    hasOverlay = false;
    nativeHandler({ phase: 'invoked' });
    assert.equal(toasts, 1);
    assert.equal(movedToBackground, 0);
    nativeHandler({ phase: 'invoked' });
    await tick();
    assert.equal(movedToBackground, 1);
  } finally {
    app.unmount();
  }
});

test('书库详情、书本详情与设置二级页在展开落定前均锁定返回手势', () => {
  const srcRoot = new URL('../src/', import.meta.url);
  const surfaceSrc = readFileSync(new URL('composables/useDetailSurface.ts', srcRoot), 'utf8');
  const collectionSrc = readFileSync(new URL('components/CollectionDetailView.vue', srcRoot), 'utf8');
  const bookSrc = readFileSync(new URL('components/BookDetailView.vue', srcRoot), 'utf8');
  const settingsSrc = readFileSync(new URL('components/SettingsView.vue', srcRoot), 'utf8');

  assert.match(surfaceSrc, /function canUsePredictiveBack\(\)\s*\{\s*return options\.isActive\(\)\s*&& settled\.value\s*&& !preparing\.value/);
  assert.match(surfaceSrc, /preparing\.value\s*\|\|\s*!settled\.value\s*\|\|\s*returning\.value/);
  assert.match(collectionSrc, /useDetailSurface\(/);
  assert.match(bookSrc, /useDetailSurface\(/);
  assert.match(settingsSrc, /function canUsePredictiveBack\(\)\s*\{\s*return !!activeSection\.value && !openingAnchor\.value && !returningDetail\.value/);
  assert.match(settingsSrc, /if \(openingAnchor\.value \|\| returningDetail\.value\) return true;/);
});
