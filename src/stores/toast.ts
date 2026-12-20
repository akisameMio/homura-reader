/* ============================================================================
   HOMURA · 全局 Toast 状态管理
   ----------------------------------------------------------------------------
   管理应用内顶部提示队列：最多同时展示 3 条，支持同 ID 原地更新与
   loading -> success / error 流转；定时器保存在普通 Map 中避免进入深度响应式。
   ========================================================================== */

import { defineStore, getActivePinia } from 'pinia';
import { onScopeDispose, ref, shallowRef } from 'vue';

export type ToastTone = 'info' | 'success' | 'warning' | 'error' | 'loading';
export type ToastAccent = 'surface' | 'primary';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
  dismissOnClick?: boolean;
}

export interface ToastOptions {
  id?: string;
  tone?: ToastTone;
  accent?: ToastAccent;
  title: string;
  description?: string;
  duration?: number;
  dismissible?: boolean;
  showClose?: boolean;
  action?: ToastAction | null;
}

export interface ToastRecord {
  id: string;
  tone: ToastTone;
  accent: ToastAccent;
  title: string;
  description: string;
  duration: number;
  dismissible: boolean;
  showClose: boolean;
  action: ToastAction | null;
  createdAt: number;
  updatedAt: number;
  version: number;
}

interface TimerEntry {
  timer: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number;
  paused: boolean;
}

export const TOAST_MAX_VISIBLE = 3;

export const TOAST_DEFAULT_DURATIONS: Record<ToastTone, number> = {
  info: 2600,
  success: 2600,
  warning: 4200,
  error: 4200,
  loading: 0
};

function resolveDismissible(tone: ToastTone, explicit?: boolean): boolean {
  return explicit ?? (tone !== 'loading');
}

function resolveShowClose(
  tone: ToastTone,
  duration: number,
  dismissible: boolean,
  hasAction: boolean,
  explicit?: boolean
): boolean {
  if (explicit !== undefined) return explicit;
  return dismissible && (duration === 0 || tone === 'error' || hasAction);
}

export const useToastStore = defineStore('toast', () => {
  const items = shallowRef<ToastRecord[]>([]);
  // 每次新增或刷新 Toast 时递增，通知 ToastViewport 确保 Top Layer 置顶
  const topLayerSignal = ref(0);
  const timers = new Map<string, TimerEntry>();
  let nextSeq = 1;

  function clearTimer(id: string) {
    const entry = timers.get(id);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    timers.delete(id);
  }

  function scheduleTimer(id: string, duration: number) {
    clearTimer(id);
    if (!duration || duration <= 0) return;
    const entry: TimerEntry = {
      timer: null,
      remaining: duration,
      startedAt: Date.now(),
      paused: false
    };
    entry.timer = setTimeout(() => {
      dismiss(id);
    }, duration);
    timers.set(id, entry);
  }

  function show(options: ToastOptions): string {
    const id = options.id || `toast-${nextSeq++}`;
    const now = Date.now();
    const tone: ToastTone = options.tone ?? 'info';
    const accent: ToastAccent = options.accent ?? 'surface';
    const description = options.description ?? '';
    const action = options.action ?? null;
    const duration = options.duration ?? TOAST_DEFAULT_DURATIONS[tone];
    const dismissible = resolveDismissible(tone, options.dismissible);
    const showClose = resolveShowClose(tone, duration, dismissible, Boolean(action), options.showClose);

    const existingIndex = items.value.findIndex(item => item.id === id);
    if (existingIndex >= 0) {
      const prev = items.value[existingIndex];
      const updated: ToastRecord = {
        id,
        tone,
        accent,
        title: options.title,
        description,
        duration,
        dismissible,
        showClose,
        action,
        createdAt: prev.createdAt,
        updatedAt: now,
        version: prev.version + 1
      };
      const next = items.value.slice();
      next[existingIndex] = updated;
      items.value = next;
      scheduleTimer(id, duration);
      topLayerSignal.value++;
      return id;
    }

    const record: ToastRecord = {
      id,
      tone,
      accent,
      title: options.title,
      description,
      duration,
      dismissible,
      showClose,
      action,
      createdAt: now,
      updatedAt: now,
      version: 1
    };

    const next = [record, ...items.value];
    while (next.length > TOAST_MAX_VISIBLE) {
      // 优先淘汰最早的非持久 Toast，保护进行中的 loading 提示
      let evictIndex = -1;
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].duration > 0) {
          evictIndex = i;
          break;
        }
      }
      if (evictIndex < 0) evictIndex = next.length - 1;
      const [evicted] = next.splice(evictIndex, 1);
      if (evicted) clearTimer(evicted.id);
    }

    items.value = next;
    scheduleTimer(id, duration);
    topLayerSignal.value++;
    return id;
  }

  function update(id: string, patch: Partial<ToastOptions>): string | null {
    const existingIndex = items.value.findIndex(item => item.id === id);
    if (existingIndex < 0) {
      if (patch.title) return show({ ...patch, id, title: patch.title });
      return null;
    }

    const prev = items.value[existingIndex];
    const toneChanged = patch.tone !== undefined && patch.tone !== prev.tone;
    const tone: ToastTone = patch.tone ?? prev.tone;
    const accent: ToastAccent = patch.accent ?? prev.accent;
    const title = patch.title ?? prev.title;
    const description = patch.description ?? prev.description;
    const action = patch.action === undefined ? prev.action : patch.action;
    const duration = patch.duration !== undefined
      ? patch.duration
      : toneChanged
        ? TOAST_DEFAULT_DURATIONS[tone]
        : prev.duration;
    const dismissible = patch.dismissible !== undefined
      ? patch.dismissible
      : toneChanged
        ? resolveDismissible(tone)
        : prev.dismissible;
    const showClose = patch.showClose !== undefined
      ? patch.showClose
      : resolveShowClose(tone, duration, dismissible, Boolean(action));

    const updated: ToastRecord = {
      id,
      tone,
      accent,
      title,
      description,
      duration,
      dismissible,
      showClose,
      action,
      createdAt: prev.createdAt,
      updatedAt: Date.now(),
      version: prev.version + 1
    };

    const next = items.value.slice();
    next[existingIndex] = updated;
    items.value = next;
    scheduleTimer(id, duration);
    topLayerSignal.value++;
    return id;
  }

  function dismiss(id: string) {
    clearTimer(id);
    const index = items.value.findIndex(item => item.id === id);
    if (index < 0) return;
    const next = items.value.slice();
    next.splice(index, 1);
    items.value = next;
  }

  function dismissAll() {
    for (const id of Array.from(timers.keys())) clearTimer(id);
    if (items.value.length) items.value = [];
  }

  function pause(id: string) {
    const entry = timers.get(id);
    if (!entry || entry.paused) return;
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
    const elapsed = Date.now() - entry.startedAt;
    entry.remaining = Math.max(200, entry.remaining - elapsed);
    entry.paused = true;
  }

  function resume(id: string) {
    const entry = timers.get(id);
    if (!entry || !entry.paused) return;
    entry.paused = false;
    entry.startedAt = Date.now();
    entry.timer = setTimeout(() => {
      dismiss(id);
    }, entry.remaining);
  }

  onScopeDispose(() => dismissAll());

  return {
    items,
    topLayerSignal,
    show,
    update,
    dismiss,
    dismissAll,
    pause,
    resume
  };
});

// 供纯门面层按需获取 Store；无活跃 Pinia 时安全返回 null。
export function getActiveToastStore() {
  if (!getActivePinia()) return null;
  return useToastStore();
}
