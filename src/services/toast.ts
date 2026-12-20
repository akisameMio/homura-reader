/* ============================================================================
   HOMURA · 全局 Toast 调用门面
   ----------------------------------------------------------------------------
   供组件、Store 与 composable 统一触发提示；在无活跃 Pinia 的单测环境下
   安全降级为空操作，避免非 UI 逻辑测试报错。
   ========================================================================== */

import {
  getActiveToastStore,
  type ToastOptions,
  type ToastTone
} from '../stores/toast.ts';

export type { ToastAccent, ToastAction, ToastOptions, ToastRecord, ToastTone } from '../stores/toast.ts';

type ToastShortcutOptions = Omit<ToastOptions, 'title' | 'tone'>;
type ToastMessageSpec = string | Omit<ToastOptions, 'tone'>;

export interface ToastPromiseMessages<T> {
  id?: string;
  loading: ToastMessageSpec;
  success: ToastMessageSpec | ((value: T) => ToastMessageSpec | null);
  error: ToastMessageSpec | ((err: unknown) => ToastMessageSpec | null);
}

function getStore() {
  return getActiveToastStore();
}

function normalizeSpec(spec: ToastMessageSpec): Omit<ToastOptions, 'tone'> {
  return typeof spec === 'string' ? { title: spec } : spec;
}

function push(tone: ToastTone, title: string, options?: ToastShortcutOptions): string {
  const store = getStore();
  if (!store) return options?.id ?? '';
  return store.show({ ...options, tone, title });
}

export const toast = {
  show(options: ToastOptions): string {
    const store = getStore();
    if (!store) return options.id ?? '';
    return store.show(options);
  },
  info(title: string, options?: ToastShortcutOptions): string {
    return push('info', title, options);
  },
  success(title: string, options?: ToastShortcutOptions): string {
    return push('success', title, options);
  },
  warning(title: string, options?: ToastShortcutOptions): string {
    return push('warning', title, options);
  },
  error(title: string, options?: ToastShortcutOptions): string {
    return push('error', title, options);
  },
  loading(title: string, options?: ToastShortcutOptions): string {
    return push('loading', title, options);
  },
  update(id: string, patch: Partial<ToastOptions>): string | null {
    const store = getStore();
    if (!store) return null;
    return store.update(id, patch);
  },
  dismiss(id: string): void {
    getStore()?.dismiss(id);
  },
  dismissAll(): void {
    getStore()?.dismissAll();
  },
  async promise<T>(
    task: Promise<T> | (() => Promise<T>),
    messages: ToastPromiseMessages<T>
  ): Promise<T> {
    const loadingSpec = normalizeSpec(messages.loading);
    const id = toast.loading(loadingSpec.title, {
      ...loadingSpec,
      id: messages.id ?? loadingSpec.id
    });
    try {
      const value = typeof task === 'function' ? await task() : await task;
      const resolved = typeof messages.success === 'function'
        ? messages.success(value)
        : messages.success;
      if (resolved === null) {
        if (id) toast.dismiss(id);
      } else if (id) {
        toast.update(id, { tone: 'success', ...normalizeSpec(resolved) });
      }
      return value;
    } catch (err) {
      const resolved = typeof messages.error === 'function'
        ? messages.error(err)
        : messages.error;
      if (resolved === null) {
        if (id) toast.dismiss(id);
      } else if (id) {
        toast.update(id, { tone: 'error', ...normalizeSpec(resolved) });
      }
      throw err;
    }
  }
};
