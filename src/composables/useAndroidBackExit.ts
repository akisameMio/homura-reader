/* ============================================================================
   HOMURA · Android 主页返回退出
   ----------------------------------------------------------------------------
   常驻监听系统返回，阅读器打开时交给阅读器处理；
   主页第一次按返回只提示，短时间内再按一次才退出。
   ========================================================================== */

import { onMounted, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { isAndroid } from '../services/platform.ts';
import { showAndroidToast } from '../services/androidToast.ts';
import { dismissActiveSheetDialog, hasActiveSheetDialog } from '../services/sheetDialogs.ts';
import { t } from './useI18n.ts';
import type { useReaderStore } from '../stores/reader.ts';

type ReaderStore = ReturnType<typeof useReaderStore>;
type BackListener = (() => void) | { unregister: () => void } | null;
export interface NativeBackEvent {
  phase: 'started' | 'progressed' | 'cancelled' | 'invoked';
  progress?: number;
  touchX?: number;
  frameTimeMillis?: number;
}
type PredictiveHandler = (event: NativeBackEvent) => void;
interface SettingsBack {
  enabled: () => boolean;
  handle: PredictiveHandler;
}
const readerBackHandler = shallowRef<(() => void) | null>(null);
const readerPredictiveHandler = shallowRef<PredictiveHandler | null>(null);

export function registerReaderBackHandler(handler: () => void, predictiveHandler: PredictiveHandler) {
  readerBackHandler.value = handler;
  readerPredictiveHandler.value = predictiveHandler;
  return () => {
    if (readerBackHandler.value !== handler) return;
    readerBackHandler.value = null;
    readerPredictiveHandler.value = null;
  };
}

const EXIT_CONFIRM_WINDOW = 2000;
const EXIT_TOAST_TEXT = '再按一次退出';
const BACK_LISTENER_RETRY_DELAY = 350;
const BACK_LISTENER_MAX_RETRIES = 6;

export function useAndroidBackExit(reader: ReaderStore, dismissOverlay: () => boolean, settingsBack?: SettingsBack) {
  const nativePredictiveBackSupported = ref(false);
  let nativeChannel: unknown;
  let nativeChannelConfigured = false;
  let nativeInitPending = false;
  let nativeEnabled = false;
  let disposed = false;
  let registration = Promise.resolve();
  let gestureHandler: PredictiveHandler | null = null;
  let gestureStarted = false;
  let gestureInterrupted = false;
  let gestureStale = false;
  let backListener: BackListener = null;
  let backListenerPending = false;
  let backListenerRetries = 0;
  let backListenerRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let backListenerToken = 0;
  let lastBackAt = 0;
  let exitRequested = false;

  function clearBackListenerRetry() {
    if (backListenerRetryTimer !== null) {
      clearTimeout(backListenerRetryTimer);
      backListenerRetryTimer = null;
    }
  }

  function scheduleBackListenerRetry() {
    if (disposed || backListener || backListenerRetryTimer !== null) return;
    if (backListenerRetries >= BACK_LISTENER_MAX_RETRIES) return;
    backListenerRetries++;
    backListenerRetryTimer = setTimeout(() => {
      backListenerRetryTimer = null;
      void enableBackListener();
    }, BACK_LISTENER_RETRY_DELAY * backListenerRetries);
  }

  function unregisterBackListener(listener: BackListener) {
    if (typeof listener === 'function') return listener();
    if (listener && typeof listener.unregister === 'function') return listener.unregister();
  }

  async function exitApp() {
    if (exitRequested) return;
    exitRequested = true;

    const core = window.__TAURI__?.core;
    const app = window.__TAURI__ && window.__TAURI__.app;
    try {
      // 优先将 Activity 移入后台而非杀进程：再次点桌面图标直接热恢复，不触发冷启动重启。
      if (core && typeof core.invoke === 'function') {
        try {
          const result = await core.invoke('plugin:android-predictive-back|moveToBackground') as { moved?: boolean } | undefined;
          if (result?.moved === true) return;
        } catch (err) {
          console.warn('[HOMURA] Android 退回后台失败，回退到退出进程', err);
        }
      }
      if (!app || typeof app.exit !== 'function') throw new Error('Tauri app.exit 不可用');
      await app.exit(0);
    } catch (err) {
      console.warn('[HOMURA] Android 退出失败', err);
    } finally {
      exitRequested = false;
    }
  }

  function onBackButtonPress() {
    if (dismissActiveSheetDialog()) {
      lastBackAt = 0;
      return;
    }
    if (reader.currentBook) {
      lastBackAt = 0;
      readerBackHandler.value?.();
      return;
    }
    if (dismissOverlay && dismissOverlay()) {
      lastBackAt = 0;
      return;
    }

    const now = Date.now();
    if (now - lastBackAt <= EXIT_CONFIRM_WINDOW) {
      lastBackAt = 0;
      exitApp();
      return;
    }

    lastBackAt = now;
    void showAndroidToast(t(EXIT_TOAST_TEXT));
  }

  async function enableBackListener() {
    if (!isAndroid || disposed || backListener || backListenerPending) return;

    const app = window.__TAURI__ && window.__TAURI__.app;
    if (!app || typeof app.onBackButtonPress !== 'function') {
      scheduleBackListenerRetry();
      return;
    }

    const token = ++backListenerToken;
    backListenerPending = true;
    try {
      const listener = await app.onBackButtonPress(onBackButtonPress);
      if (disposed || token !== backListenerToken) {
        await unregisterBackListener(listener);
        return;
      }
      backListener = listener;
      backListenerRetries = 0;
      clearBackListenerRetry();
    } catch (err) {
      console.warn('[HOMURA] 注册 Android 返回监听失败', err);
      scheduleBackListenerRetry();
    } finally {
      backListenerPending = false;
    }
  }

  function disableBackListener() {
    clearBackListenerRetry();
    backListenerToken++;
    backListenerPending = false;
    lastBackAt = 0;
    if (!backListener) return;

    const listener = backListener;
    backListener = null;
    Promise.resolve(unregisterBackListener(listener)).catch(err => {
      console.warn('[HOMURA] 注销 Android 返回监听失败', err);
    });
  }

  function currentPredictiveHandler() {
    if (reader.currentBook) return readerPredictiveHandler.value;
    return settingsBack?.enabled() ? settingsBack.handle : null;
  }

  function onNativeBack(event: NativeBackEvent) {
    if (disposed) return;
    if (event.phase === 'started') {
      gestureStarted = true;
      gestureInterrupted = hasActiveSheetDialog();
      gestureHandler = gestureInterrupted ? null : currentPredictiveHandler();
      gestureStale = !gestureInterrupted && !gestureHandler;
    }
    const handler = gestureStarted ? gestureHandler : currentPredictiveHandler();
    if (event.phase === 'invoked' && dismissActiveSheetDialog()) {
      lastBackAt = 0;
      if (gestureStarted && !gestureInterrupted) handler?.({ phase: 'cancelled' });
    } else if (handler && !gestureInterrupted && handler === currentPredictiveHandler()) {
      if (event.phase === 'invoked') lastBackAt = 0;
      handler(event);
    } else if (!gestureInterrupted && event.phase === 'invoked') {
      // 阅读器开启期间绝不允许未匹配的手势直接漏到主页退出逻辑
      if (reader.currentBook) {
        lastBackAt = 0;
        readerBackHandler.value?.();
      } else if (gestureStale) {
        // 异步注销窗口期内漏进来的旧预测手势，最多尝试关掉下层浮层，绝不误触发「再按一次退出」。
        if (dismissOverlay && dismissOverlay()) lastBackAt = 0;
      } else if (!handler) {
        onBackButtonPress();
      }
    }
    if (event.phase === 'invoked' || event.phase === 'cancelled') {
      gestureStarted = false;
      gestureInterrupted = false;
      gestureStale = false;
      gestureHandler = null;
      syncNativeRegistration();
    }
  }

  function syncNativeRegistration(force = false) {
    const core = window.__TAURI__?.core;
    if (!nativeChannel || !core) return;
    // 插件只有一个通道，串行注册与注销，阅读器和设置页切换时沿用同一注册。
    registration = registration.then(async () => {
      const enabled = !disposed && nativePredictiveBackSupported.value
        && (!!currentPredictiveHandler() || gestureStarted);
      if (!force && enabled === nativeEnabled && nativeChannelConfigured) return;
      try {
        if (disposed) {
          await core.invoke('plugin:android-predictive-back|disable', { releaseChannel: true });
          nativeEnabled = false;
          nativeChannelConfigured = false;
          return;
        }
        if (enabled) {
          // 同一个 JS Channel 重传会重建 Rust 消息序号，后续手势无法送达。
          await core.invoke('plugin:android-predictive-back|enable', nativeChannelConfigured ? {} : { handler: nativeChannel });
          nativeChannelConfigured = true;
        } else {
          await core.invoke(
            'plugin:android-predictive-back|disable',
            nativeChannelConfigured ? {} : { handler: nativeChannel }
          );
          nativeChannelConfigured = true;
        }
        nativeEnabled = enabled;
      } catch (err) {
        // Activity 切换/重建等瞬态失败不应永久关闭预见式返回，保留待重试状态，
        // 回到前台或下次页面状态变化时自动重新同步。
        console.warn('[HOMURA] 更新 Android 预见式返回注册失败', err);
      }
    });
  }

  async function initializeNativeBack() {
    const core = window.__TAURI__?.core as {
      invoke: (cmd: string) => Promise<{ supported?: boolean }>;
      Channel?: new (handle: PredictiveHandler) => unknown;
    } | undefined;
    if (!isAndroid || disposed || nativeChannel || nativeInitPending || !core?.Channel || !core.invoke) return;
    nativeInitPending = true;
    try {
      const result = await core.invoke('plugin:android-predictive-back|supported');
      if (disposed || !result?.supported) return;
      nativeChannel = new core.Channel(onNativeBack);
      nativePredictiveBackSupported.value = true;
      syncNativeRegistration();
    } catch (err) {
      console.warn('[HOMURA] 查询 Android 预见式返回能力失败，回退到常驻返回监听', err);
    } finally {
      nativeInitPending = false;
    }
  }

  function onVisibilityChange() {
    if (disposed || typeof document === 'undefined' || document.visibilityState !== 'visible') return;
    if (!backListener) {
      backListenerRetries = 0;
      void enableBackListener();
    }
    if (!nativeChannel) {
      void initializeNativeBack();
    } else {
      syncNativeRegistration(true);
    }
  }

  watch(
    () => reader.currentBook,
    book => {
      lastBackAt = 0;
      if (book && !backListener) {
        backListenerRetries = 0;
        void enableBackListener();
      }
      if (book && !nativeChannel) {
        void initializeNativeBack();
      }
    },
    { flush: 'sync' }
  );
  watch(currentPredictiveHandler, handler => {
    if (gestureHandler && gestureHandler !== handler && !gestureInterrupted) {
      gestureInterrupted = true;
      gestureHandler({ phase: 'cancelled' });
    }
    syncNativeRegistration();
  });

  onMounted(() => {
    enableBackListener();
    initializeNativeBack();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
  });

  onBeforeUnmount(() => {
    disposed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
    syncNativeRegistration(true);
    disableBackListener();
  });

  return nativePredictiveBackSupported;
}
