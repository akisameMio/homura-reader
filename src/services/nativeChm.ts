/* ============================================================================
   HOMURA · CHM 原生桥接
   ----------------------------------------------------------------------------
   封装桌面端与 Android 共用的 Rust CHM 命令：会话生命周期按 archiveId 串行化，
   避免快速切书时 close 晚于下一轮 open 执行；安全限制与资源超限错误原样透传。
   ========================================================================== */

import {
  canUseNativeBridge,
  invokeNativeCommand
} from './nativeRuntime.ts';

export interface NativeChmHtmlEntry {
  path: string;
  size: number;
}

export interface NativeChmImageEntry {
  path: string;
  size: number;
  mime: string;
}

export interface NativeChmOpenResult {
  archiveId: string;
  title?: string | null;
  lcid?: number | null;
  homePath?: string | null;
  hhcPath?: string | null;
  hhcText?: string | null;
  coverPath?: string | null;
  htmlEntries: NativeChmHtmlEntry[];
  imageEntries: NativeChmImageEntry[];
  cssEntries: string[];
}

export interface NativeChmTextItem {
  path: string;
  text: string;
  size: number;
}

export interface NativeChmTextBatchResult {
  texts: NativeChmTextItem[];
  totalBytes: number;
}

export interface NativeChmBinaryResult {
  path: string;
  mime: string;
  size: number;
  bytesBase64: string;
}

const openArchives = new Set<string>();
const lifecycleQueues = new Map<string, Promise<unknown>>();

export function canUseNativeChm(): boolean {
  return canUseNativeBridge();
}

async function invokeChmNative<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  return await invokeNativeCommand(null, command, args, { feature: 'chm' }) as T;
}

// open / close 必须按 archiveId 串行化，防止快速开关书导致会话状态错乱。
function enqueueLifecycle<T>(archiveId: string, operation: () => Promise<T>): Promise<T> {
  const previous = lifecycleQueues.get(archiveId) || Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  lifecycleQueues.set(archiveId, task);
  task.then(
    () => {
      if (lifecycleQueues.get(archiveId) === task) lifecycleQueues.delete(archiveId);
    },
    () => {
      if (lifecycleQueues.get(archiveId) === task) lifecycleQueues.delete(archiveId);
    }
  );
  return task;
}

export function openNativeChm(archiveId: string, path: string): Promise<NativeChmOpenResult> {
  return enqueueLifecycle(archiveId, async () => {
    const result = await invokeChmNative<NativeChmOpenResult>('chm_open', { archiveId, path });
    openArchives.add(archiveId);
    return result;
  });
}

export async function readNativeChmTextBatch(archiveId: string, paths: string[]): Promise<NativeChmTextBatchResult> {
  if (!Array.isArray(paths) || paths.length === 0) {
    return { texts: [], totalBytes: 0 };
  }
  const result = await invokeChmNative<Partial<NativeChmTextBatchResult> | null>('chm_read_text_batch', {
    archiveId,
    paths
  });
  return {
    texts: Array.isArray(result?.texts) ? result.texts : [],
    totalBytes: Number(result?.totalBytes) || 0
  };
}

export async function readNativeChmBinary(archiveId: string, path: string): Promise<NativeChmBinaryResult> {
  return await invokeChmNative<NativeChmBinaryResult>('chm_read_binary', { archiveId, path });
}

export function closeNativeChm(archiveId: string): Promise<void> {
  openArchives.delete(archiveId);
  return enqueueLifecycle(archiveId, async () => {
    try {
      await invokeChmNative<void>('chm_close', { archiveId });
    } finally {
      openArchives.delete(archiveId);
    }
  });
}

export function clearNativeChmBook(bookId: string): Promise<void> {
  openArchives.delete(bookId);
  return enqueueLifecycle(bookId, async () => {
    await invokeChmNative<void>('chm_clear_book', { bookId });
  });
}

export async function clearAllNativeChm(): Promise<void> {
  try {
    await invokeChmNative<void>('chm_clear_all', {});
  } finally {
    openArchives.clear();
  }
}

export function isNativeChmSessionOpen(archiveId: string | null | undefined): boolean {
  return !!archiveId && openArchives.has(archiveId);
}

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = String(base64 || '').replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  if (typeof atob === 'function') {
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  throw new Error('当前运行环境不支持 Base64 解码');
}
