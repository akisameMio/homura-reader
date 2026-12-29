/* ============================================================================
   HOMURA · OneDrive 远程书籍客户端（只读）
   ----------------------------------------------------------------------------
   通过 Tauri 原生命令访问 Microsoft Graph API v1.0；目录支持自动翻页与跨盘共享，
   读取严格校验 HTTP 206 与 Content-Range，拒绝接收忽略 Range 的 200 整包，
   使用 hash（缺失回退 ctag/etag + size）复用共享分块缓存。
   ========================================================================== */

import type { RangeSource } from '../types.ts';
import { base64ToBytes, canUseNativeBridge, invokeNativeCommand, NativeBridgeError, NativeErrorCode } from './nativeRuntime.ts';
import { remoteRangeCache } from './remoteRangeCache.ts';

export type OneDriveErrorCode =
  | 'UNAVAILABLE'
  | 'AUTH'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN'
  | 'APPFOLDER_SCOPE_REQUIRED'
  | 'BUSINESS_APPDATA_UNSUPPORTED'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'INVALID_CLIENT'
  | 'INVALID_DATA'
  | 'UNSUPPORTED'
  | 'RATE_LIMITED'
  | 'LIMIT_EXCEEDED'
  | 'CANCELLED'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'HTTP';

export class OneDriveError extends Error {
  code: OneDriveErrorCode;
  status?: number;

  constructor(code: OneDriveErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'OneDriveError';
    this.code = code;
    this.status = status;
  }
}

export interface OneDriveAuthStatus {
  configured: boolean;
  authorized: boolean;
  clientIdHint: string;
  usingBuiltin: boolean;
  hasBuiltin: boolean;
  accountId: string | null;
  accountEmail: string | null;
  accountName: string | null;
  accountAvatar: string | null;
  driveId: string | null;
  driveType: string | null; // 'personal' | 'business' | etc.
  storageLimit: number | null;
  storageUsage: number | null;
  rootFolderId: string | null;
  rootFolderDriveId: string | null;
  rootFolderName: string | null;
  tokenInvalid: boolean;
  hasAppFolderScope: boolean;
}

export interface OneDriveEntry {
  id: string;
  driveId: string;
  name: string;
  directory: boolean;
  size: number | null;
  lastModified: string | null;
  etag: string | null;
  ctag: string | null;
  hash: string | null;
  isRemoteItem: boolean;
}

export interface OneDriveFileMeta {
  id: string;
  driveId: string;
  name: string;
  size: number;
  lastModified: string | null;
  etag: string | null;
  ctag: string | null;
  hash: string | null;
}

export interface OneDriveOAuthStart {
  sessionId: number;
  authUrl: string;
}

export interface OneDriveRangeResponse {
  bytesBase64: string;
  totalSize: number;
  contentRange: string;
  versionKey: string;
}

export interface OneDriveSyncReadResponse {
  exists: boolean;
  body: string | null;
  etag: string | null;
}

export interface OneDriveSyncWriteResponse {
  etag: string | null;
}

export interface OneDriveCallbackTheme {
  locale?: 'zh-CN' | 'en' | 'ja';
  mode?: 'light' | 'dark' | 'pure-black';
  primary?: string;
  onPrimary?: string;
  primaryContainer?: string;
  onPrimaryContainer?: string;
  secondaryContainer?: string;
  tertiaryContainer?: string;
  canvas?: string;
}

export const ONEDRIVE_STATUS_UPDATED_EVENT = 'onedrive-status-updated';

const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_LOGICAL_READ = 64 * 1024 * 1024;
const AUTO_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_LIST_ENTRIES = 20_000;
const MAX_CONCURRENT = 3;
const RETRY_DELAYS_MS = [1000, 2200, 4500];

function messageAfterPrefix(raw: string, prefix: string, fallback: string): string {
  const idx = raw.indexOf(prefix);
  if (idx < 0) return fallback;
  const tail = raw.slice(idx + prefix.length).trim();
  return tail || fallback;
}

export function onedriveErrorFromNative(error: unknown): OneDriveError {
  if (error instanceof OneDriveError) return error;
  const raw = error instanceof NativeBridgeError
    ? error.message
    : error instanceof Error
      ? error.message
      : String(error ?? '');
  if (raw.includes('ONEDRIVE_TOKEN_INVALID:')) {
    return new OneDriveError('AUTH_EXPIRED', messageAfterPrefix(raw, 'ONEDRIVE_TOKEN_INVALID:', 'OneDrive 授权已失效，请重新登录'));
  }
  if (/ONEDRIVE_AUTH_EXPIRED/.test(raw)) {
    return new OneDriveError('AUTH_EXPIRED', 'OneDrive 授权已失效，请重新登录');
  }
  if (raw.includes('ONEDRIVE_SYNC_CONFLICT:')) {
    return new OneDriveError('CONFLICT', messageAfterPrefix(raw, 'ONEDRIVE_SYNC_CONFLICT:', '远端同步文档已变化，正在重新合并'));
  }
  if (raw.includes('ONEDRIVE_APPFOLDER_SCOPE_REQUIRED:')) {
    return new OneDriveError('APPFOLDER_SCOPE_REQUIRED', messageAfterPrefix(raw, 'ONEDRIVE_APPFOLDER_SCOPE_REQUIRED:', '开启同步需要补充 OneDrive 应用空间权限，请重新授权'));
  }
  if (raw.includes('ONEDRIVE_BUSINESS_APPDATA_UNSUPPORTED:')) {
    return new OneDriveError('BUSINESS_APPDATA_UNSUPPORTED', messageAfterPrefix(raw, 'ONEDRIVE_BUSINESS_APPDATA_UNSUPPORTED:', '工作/学校账号不支持独立应用空间同步'));
  }
  if (/ONEDRIVE_NOT_AUTHORIZED|ONEDRIVE_UNAUTHORIZED/.test(raw)) {
    return new OneDriveError('AUTH', '请先登录 Microsoft 账号');
  }
  if (/ONEDRIVE_FORBIDDEN/.test(raw)) {
    return new OneDriveError('FORBIDDEN', 'OneDrive 拒绝访问，请检查账号权限', 403);
  }
  if (/ONEDRIVE_NOT_FOUND/.test(raw)) {
    return new OneDriveError('NOT_FOUND', '文件或目录不存在，可能已被移动或删除', 404);
  }
  if (/ONEDRIVE_RATE_LIMIT/.test(raw)) {
    return new OneDriveError('RATE_LIMITED', 'OneDrive 请求过于频繁，请稍后重试', 429);
  }
  if (/ONEDRIVE_NO_BUILTIN/.test(raw)) {
    return new OneDriveError('INVALID_CLIENT', '当前安装包未内置 OneDrive 凭据');
  }
  if (/ONEDRIVE_INVALID_CLIENT/.test(raw)) {
    return new OneDriveError('INVALID_CLIENT', 'Client ID 无效，请填写 Microsoft Entra 应用的 UUID');
  }
  if (/ONEDRIVE_OAUTH_CANCELLED/.test(raw)) {
    return new OneDriveError('CANCELLED', '已取消 Microsoft 授权');
  }
  if (/ONEDRIVE_OAUTH_TIMEOUT/.test(raw)) {
    return new OneDriveError('TIMEOUT', '等待 Microsoft 授权超时，请重试');
  }
  if (/ONEDRIVE_TIMEOUT/.test(raw)) {
    return new OneDriveError('TIMEOUT', 'OneDrive 请求超时，请检查网络或代理');
  }
  if (/ONEDRIVE_NETWORK|ONEDRIVE_OAUTH_BIND_FAILED/.test(raw)) {
    return new OneDriveError('NETWORK', '无法连接 OneDrive，请检查网络或系统代理');
  }
  if (/NATIVE_LIMIT_EXCEEDED/.test(raw) || (error instanceof NativeBridgeError && error.code === NativeErrorCode.LIMIT_EXCEEDED)) {
    return new OneDriveError('LIMIT_EXCEEDED', '单次远程读取超过 8 MiB 上限');
  }
  if (/NATIVE_UNAVAILABLE/.test(raw) || (error instanceof NativeBridgeError && error.code === NativeErrorCode.UNAVAILABLE)) {
    return new OneDriveError('UNAVAILABLE', 'OneDrive 仅在桌面与 Android 应用中可用');
  }
  if (/ONEDRIVE_UNSUPPORTED|ONEDRIVE_RANGE_REJECTED/.test(raw)) {
    return new OneDriveError('UNSUPPORTED', '服务器不支持按需读取（HTTP Range）');
  }
  if (/ONEDRIVE_DOWNLOAD_EXPIRED|ONEDRIVE_DOWNLOAD_URL_MISSING/.test(raw)) {
    return new OneDriveError('NETWORK', '下载链接已失效，请重试');
  }
  if (/ONEDRIVE_INVALID_/.test(raw)) {
    return new OneDriveError('INVALID_DATA', 'OneDrive 响应或参数无效');
  }
  const statusMatch = raw.match(/ONEDRIVE_(?:HTTP|OAUTH_FAILED)_(\d{3})/);
  if (statusMatch) {
    return new OneDriveError('HTTP', 'OneDrive 请求失败，请稍后重试', Number(statusMatch[1]));
  }
  return new OneDriveError('NETWORK', raw || 'OneDrive 请求失败');
}

function parseContentRange(raw: string | null | undefined) {
  if (!raw) return null;
  const match = raw.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (total !== null && !Number.isSafeInteger(total)) return null;
  return { start, end, total };
}

function sleepAbortable(ms: number, signal: AbortSignal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new OneDriveError('CANCELLED', '远程读取已取消'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new OneDriveError('CANCELLED', '远程读取已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function onedriveCacheVersion(
  meta: Pick<OneDriveEntry, 'hash' | 'ctag' | 'etag' | 'size'>
): string | null {
  const hash = meta.hash?.trim();
  if (hash) {
    return `hash:${hash.toLowerCase()}`;
  }
  const size = typeof meta.size === 'number' && Number.isSafeInteger(meta.size) && meta.size > 0 ? meta.size : 0;
  const ctag = meta.ctag?.trim();
  if (ctag && size > 0) {
    return `ctag:${ctag}:${size}`;
  }
  const etag = meta.etag?.trim();
  if (etag && size > 0) {
    return `etag:${etag}:${size}`;
  }
  return null;
}

export async function invokeOneDrive<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!canUseNativeBridge()) {
    throw new OneDriveError('UNAVAILABLE', 'OneDrive 仅在桌面与 Android 应用中可用');
  }
  try {
    return await invokeNativeCommand(null, command, args) as T;
  } catch (error) {
    throw onedriveErrorFromNative(error);
  }
}

export const loadOneDriveStatus = () => invokeOneDrive<OneDriveAuthStatus>('onedrive_load_status');
export const saveOneDriveClientConfig = (clientId: string) =>
  invokeOneDrive<OneDriveAuthStatus>('onedrive_save_client_config', { clientId });
export const activateBuiltinOneDrive = () =>
  invokeOneDrive<OneDriveAuthStatus>('onedrive_activate_builtin');
export const startOneDriveOAuth = (args: {
  theme?: OneDriveCallbackTheme | null;
  locale?: string | null;
  requestAppFolder?: boolean;
} = {}) =>
  invokeOneDrive<OneDriveOAuthStart>('onedrive_start_oauth', {
    theme: args.theme ?? null,
    locale: args.locale ?? null,
    requestAppFolder: args.requestAppFolder === true
  });
export const waitOneDriveOAuth = (sessionId: number) =>
  invokeOneDrive<OneDriveAuthStatus>('onedrive_wait_oauth', { sessionId });
export const cancelOneDriveOAuth = (sessionId?: number | null) =>
  invokeOneDrive<void>('onedrive_cancel_oauth', { sessionId: sessionId ?? null });
export const setOneDriveRootFolder = (
  folderId: string | null,
  folderName: string | null,
  driveId: string | null = null
) =>
  invokeOneDrive<OneDriveAuthStatus>('onedrive_set_root_folder', {
    folderId,
    folderName,
    driveId: driveId ?? null
  });
export const disconnectOneDrive = () => invokeOneDrive<OneDriveAuthStatus>('onedrive_disconnect');
export const checkOneDriveConnection = () => invokeOneDrive<OneDriveAuthStatus>('onedrive_check_connection');
export const searchOneDriveFiles = (query: string) =>
  invokeOneDrive<OneDriveEntry[]>('onedrive_search_files', { query });
export const syncReadOneDrive = () => invokeOneDrive<OneDriveSyncReadResponse>('onedrive_sync_read');
export const syncWriteOneDrive = (args: { body: string; expectedEtag: string | null }) =>
  invokeOneDrive<OneDriveSyncWriteResponse>('onedrive_sync_write', {
    body: args.body,
    expectedEtag: args.expectedEtag ?? null
  });

export interface OneDriveTransport {
  listFolder(folderId: string, driveId?: string | null): Promise<OneDriveEntry[]>;
  searchFiles?(query: string): Promise<OneDriveEntry[]>;
  getFileMeta(itemId: string, driveId?: string | null): Promise<OneDriveFileMeta>;
  /** start 与 end 均为闭区间字节偏移（HTTP Range: bytes=start-end）。 */
  readRange(itemId: string, driveId: string | null, start: number, end: number): Promise<OneDriveRangeResponse>;
}

const nativeTransport: OneDriveTransport = {
  listFolder: (folderId, driveId) =>
    invokeOneDrive<OneDriveEntry[]>('onedrive_list_folder', { folderId, driveId: driveId ?? null }),
  searchFiles: query => searchOneDriveFiles(query),
  getFileMeta: (itemId, driveId) =>
    invokeOneDrive<OneDriveFileMeta>('onedrive_get_file_meta', { itemId, driveId: driveId ?? null }),
  readRange: (itemId, driveId, start, end) =>
    invokeOneDrive<OneDriveRangeResponse>('onedrive_read_range', { itemId, driveId: driveId ?? null, start, end })
};

export class OneDriveBooksClient {
  private readonly controller = new AbortController();
  private readonly transport: OneDriveTransport;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(transport: OneDriveTransport = nativeTransport) {
    this.transport = transport;
  }

  close() {
    this.controller.abort();
    while (this.waiters.length) {
      this.waiters.shift()?.();
    }
  }

  private async acquireSlot(): Promise<() => void> {
    while (this.active >= MAX_CONCURRENT) {
      if (this.controller.signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          this.controller.signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.waiters.indexOf(wake);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new OneDriveError('CANCELLED', '远程读取已取消'));
        };
        this.waiters.push(wake);
        this.controller.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (this.controller.signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
    this.active++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active = Math.max(0, this.active - 1);
      this.waiters.shift()?.();
    };
  }

  private async withRetry<T>(fn: () => Promise<T>): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      if (this.controller.signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
      const release = await this.acquireSlot();
      try {
        return await fn();
      } catch (raw) {
        const err = onedriveErrorFromNative(raw);
        if (this.controller.signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
        if (err.code === 'RATE_LIMITED' && attempt < RETRY_DELAYS_MS.length) {
          release();
          const delay = RETRY_DELAYS_MS[attempt] + Math.floor(Math.random() * 220);
          await sleepAbortable(delay, this.controller.signal);
          continue;
        }
        throw err;
      } finally {
        release();
      }
    }
  }

  async list(folderId = 'root', driveId?: string | null): Promise<OneDriveEntry[]> {
    const rawEntries = await this.withRetry(() => this.transport.listFolder(folderId, driveId ?? null));
    const entries: OneDriveEntry[] = [];
    const seen = new Set<string>();
    for (const item of rawEntries) {
      const key = `${item.driveId || ''}:${item.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(item);
      if (entries.length >= MAX_LIST_ENTRIES) {
        throw new OneDriveError('LIMIT_EXCEEDED', '远端目录条目过多');
      }
    }
    return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  getFileMeta(itemId: string, driveId?: string | null): Promise<OneDriveFileMeta> {
    return this.withRetry(() => this.transport.getFileMeta(itemId, driveId ?? null));
  }

  search(query: string): Promise<OneDriveEntry[]> {
    const trimmed = query.trim();
    if (!trimmed) return Promise.resolve([]);
    const runSearch = this.transport.searchFiles ?? searchOneDriveFiles;
    return this.withRetry(() => runSearch(trimmed));
  }

  private async requestRange(
    itemId: string,
    driveId: string | null,
    start: number,
    endExclusive: number
  ): Promise<{ body: Uint8Array; contentRange: string; totalSize: number; versionKey: string }> {
    // 原生命令 onedrive_read_range 的 end 为闭区间，需将 RangeSource 半开区间转换为 end - 1。
    const inclusiveEnd = endExclusive - 1;
    const resp = await this.withRetry(() => this.transport.readRange(itemId, driveId, start, inclusiveEnd));
    const body = base64ToBytes(resp.bytesBase64);
    return {
      body,
      contentRange: resp.contentRange,
      totalSize: resp.totalSize,
      versionKey: resp.versionKey
    };
  }

  async open(entry: OneDriveEntry, options: { cacheBookId?: string } = {}): Promise<RangeSource> {
    if (entry.directory) throw new OneDriveError('INVALID_DATA', '不能直接打开文件夹');
    const driveId = entry.driveId || null;
    const meta = await this.getFileMeta(entry.id, driveId);
    const effectiveDriveId = meta.driveId || driveId;
    const probe = await this.requestRange(meta.id, effectiveDriveId, 0, 1);
    const parsedRange = parseContentRange(probe.contentRange);
    const rangeValid = parsedRange?.start === 0 && parsedRange.end === 0;
    const fallbackSize = typeof meta.size === 'number' && Number.isSafeInteger(meta.size) ? meta.size : 0;
    const size = parsedRange?.total ?? (Number.isSafeInteger(probe.totalSize) && probe.totalSize > 0 ? probe.totalSize : fallbackSize);
    if (!rangeValid || !Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 ** 3 || probe.body.byteLength !== 1) {
      throw new OneDriveError('INVALID_DATA', '远端文件范围响应无效');
    }
    const cacheVersion = probe.versionKey?.trim() || onedriveCacheVersion({ ...meta, size });
    const cacheBookId = cacheVersion ? options.cacheBookId : undefined;
    const signal = this.controller.signal;

    const readSingle = async (start: number, end: number): Promise<Uint8Array> => {
      if (signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
      if (cacheBookId && cacheVersion) {
        const cached = await remoteRangeCache.get(cacheBookId, cacheVersion, start, end);
        if (signal.aborted) throw new OneDriveError('CANCELLED', '远程读取已取消');
        if (cached) return cached;
      }
      const response = await this.requestRange(meta.id, effectiveDriveId, start, end);
      const parsed = parseContentRange(response.contentRange);
      const rangeOk = parsed?.start === start && parsed.end === end - 1
        && (parsed.total === null || parsed.total === size);
      if (!rangeOk || response.body.byteLength !== end - start) {
        throw new OneDriveError('INVALID_DATA', '远端书籍分块响应异常，请重新打开');
      }
      const effectiveVersion = response.versionKey?.trim() || cacheVersion;
      if (cacheBookId && effectiveVersion) {
        void remoteRangeCache.put(cacheBookId, effectiveVersion, start, end, response.body);
      }
      return response.body;
    };

    return {
      size,
      get closed() { return signal.aborted; },
      read: async (start, end) => {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > size || end - start > MAX_LOGICAL_READ) {
          throw new OneDriveError('INVALID_DATA', '远端读取范围无效');
        }
        const length = end - start;
        if (length <= MAX_RESPONSE) {
          return readSingle(start, end);
        }
        const merged = new Uint8Array(length);
        for (let offset = 0; offset < length; offset += AUTO_CHUNK_BYTES) {
          const partLength = Math.min(AUTO_CHUNK_BYTES, length - offset);
          const part = await readSingle(start + offset, start + offset + partLength);
          merged.set(part, offset);
        }
        return merged;
      }
    };
  }
}
