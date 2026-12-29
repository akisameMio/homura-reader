/* ============================================================================
   HOMURA · Google Drive 远程书籍客户端（只读）
   ----------------------------------------------------------------------------
   通过 Tauri 原生命令访问 Google Drive API v3；目录支持自动翻页与快捷方式，
   读取严格校验 HTTP 206 与 Content-Range，拒绝接收忽略 Range 的 200 整包，
   使用 md5Checksum（缺失回退 version + size）复用共享分块缓存。
   ========================================================================== */

import type { RangeSource } from '../types.ts';
import { base64ToBytes, canUseNativeBridge, invokeNativeCommand, NativeBridgeError, NativeErrorCode } from './nativeRuntime.ts';
import { remoteRangeCache } from './remoteRangeCache.ts';
import { parseRetryAfterMs } from './webdavBooks.ts';

export type GDriveErrorCode =
  | 'UNAVAILABLE'
  | 'AUTH'
  | 'AUTH_EXPIRED'
  | 'FORBIDDEN'
  | 'SCOPE_MISSING'
  | 'CONFLICT'
  | 'NOT_FOUND'
  | 'INVALID_CLIENT'
  | 'WEB_CLIENT_UNSUPPORTED'
  | 'INVALID_DATA'
  | 'UNSUPPORTED'
  | 'RATE_LIMITED'
  | 'LIMIT_EXCEEDED'
  | 'CANCELLED'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'HTTP';

export class GDriveError extends Error {
  code: GDriveErrorCode;
  status?: number;

  constructor(code: GDriveErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'GDriveError';
    this.code = code;
    this.status = status;
  }
}

export type GDriveAuthMode = 'oauth' | 'service_account';

export interface GDriveAuthStatus {
  authMode: GDriveAuthMode;
  configured: boolean;
  authorized: boolean;
  hasClientSecret: boolean;
  clientIdHint: string;
  accountSub: string | null;
  accountEmail: string | null;
  accountName: string | null;
  accountAvatar?: string | null;
  storageLimit?: number | null;
  storageUsage?: number | null;
  rootFolderId: string | null;
  rootFolderName: string | null;
  tokenInvalid: boolean;
  hasAppdataScope?: boolean;
  hasBuiltin: boolean;
  builtinMode: GDriveAuthMode | null;
}

export interface GDriveDriveItem {
  id: string;
  name: string;
}

export interface GDriveSyncFile {
  id: string;
  version?: string | null;
  headRevisionId?: string | null;
  body: string;
}

export interface GDriveSyncReadResponse {
  files: GDriveSyncFile[];
}

export interface GDriveSyncWriteResponse {
  id: string;
  version?: string | null;
  headRevisionId?: string | null;
}

export const GDRIVE_STATUS_UPDATED_EVENT = 'gdrive-status-updated';

export interface GDriveGuideStart {
  guideUrl: string;
  sessionId: number;
}

export interface GDriveOAuthStart {
  authUrl: string;
  sessionId: number;
}

export interface GDriveCallbackTheme {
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

export interface GDriveEntry {
  id: string;
  targetId?: string | null;
  name: string;
  directory: boolean;
  size: number | null;
  lastModified?: string | null;
  md5Checksum?: string | null;
  version?: string | null;
  shortcut?: boolean;
}

interface GDriveListResponse {
  entries: GDriveEntry[];
  nextPageToken?: string | null;
}

interface GDriveRangeResponse {
  status: number;
  body: string;
  contentRange?: string | null;
  retryAfter?: string | null;
}

const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_LOGICAL_READ = 64 * 1024 * 1024;
const AUTO_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_LIST_ENTRIES = 20_000;
const MAX_LIST_PAGES = 100;
const MAX_CONCURRENT = 3;
const RETRY_DELAYS_MS = [1000, 2200, 4500];

export function gdriveErrorFromNative(error: unknown): GDriveError {
  if (error instanceof GDriveError) return error;
  const raw = error instanceof NativeBridgeError
    ? error.message
    : error instanceof Error
      ? error.message
      : String(error ?? '');
  if (/GDRIVE_AUTH_EXPIRED/.test(raw)) return new GDriveError('AUTH_EXPIRED', 'Google Drive 授权已失效，请重新登录');
  if (/GDRIVE_NOT_AUTHORIZED|GDRIVE_UNAUTHORIZED/.test(raw)) return new GDriveError('AUTH', '请先登录 Google Drive');
  if (/GDRIVE_SCOPE_MISSING/.test(raw)) return new GDriveError('SCOPE_MISSING', '开启同步需要补充 Google 应用数据权限，请重新授权');
  if (/GDRIVE_SYNC_CONFLICT/.test(raw)) return new GDriveError('CONFLICT', '远端同步文档已变化，正在重新合并');
  if (/GDRIVE_FORBIDDEN/.test(raw)) return new GDriveError('FORBIDDEN', 'Google Drive 拒绝访问，请检查账号权限或 API 是否已启用', 403);
  if (/GDRIVE_NOT_FOUND/.test(raw)) return new GDriveError('NOT_FOUND', '文件或目录不存在，可能已被移动或删除', 404);
  if (/GDRIVE_RATE_LIMIT/.test(raw)) return new GDriveError('RATE_LIMITED', 'Google Drive 请求过于频繁，请稍后重试', 429);
  if (/GDRIVE_WEB_CLIENT_UNSUPPORTED/.test(raw)) return new GDriveError('WEB_CLIENT_UNSUPPORTED', '请在 Google Cloud 创建「桌面应用」类型的 OAuth 客户端');
  if (/GDRIVE_INVALID_SERVICE_ACCOUNT/.test(raw)) return new GDriveError('INVALID_CLIENT', '服务账号 JSON 无效，请确认包含有效的 client_email 与 private_key');
  if (/GDRIVE_NO_BUILTIN/.test(raw)) return new GDriveError('INVALID_CLIENT', '当前安装包未内置 Google Drive 凭据');
  if (/GDRIVE_INVALID_CLIENT/.test(raw)) return new GDriveError('INVALID_CLIENT', 'OAuth 客户端配置无效，请检查 Client ID / Secret 或 JSON 文件');
  if (/GDRIVE_OAUTH_CANCELLED/.test(raw)) return new GDriveError('CANCELLED', '已取消 Google 授权');
  if (/GDRIVE_OAUTH_TIMEOUT/.test(raw)) return new GDriveError('TIMEOUT', '等待 Google 授权超时，请重试');
  if (/GDRIVE_TIMEOUT/.test(raw)) return new GDriveError('TIMEOUT', 'Google Drive 请求超时，请检查网络或代理');
  if (/GDRIVE_NO_REFRESH_TOKEN/.test(raw)) return new GDriveError('AUTH', '未收到刷新令牌，请撤销应用授权后重试');
  if (/GDRIVE_NETWORK|GDRIVE_OAUTH_BIND_FAILED|GDRIVE_GUIDE_BIND_FAILED/.test(raw)) return new GDriveError('NETWORK', '无法连接 Google Drive，请检查网络或系统代理');
  if (/NATIVE_LIMIT_EXCEEDED/.test(raw) || (error instanceof NativeBridgeError && error.code === NativeErrorCode.LIMIT_EXCEEDED)) {
    return new GDriveError('LIMIT_EXCEEDED', '单次远程读取超过 8 MiB 上限');
  }
  if (/NATIVE_UNAVAILABLE/.test(raw) || (error instanceof NativeBridgeError && error.code === NativeErrorCode.UNAVAILABLE)) {
    return new GDriveError('UNAVAILABLE', 'Google Drive 仅在桌面与 Android 应用中可用');
  }
  if (/GDRIVE_UNSUPPORTED_FILE/.test(raw)) return new GDriveError('UNSUPPORTED', '此文件为 Google 在线文档，暂不支持直接阅读');
  if (/GDRIVE_INVALID_/.test(raw)) return new GDriveError('INVALID_DATA', 'Google Drive 响应或参数无效');
  const statusMatch = raw.match(/GDRIVE_(?:HTTP|OAUTH_FAILED)_(\d{3})/);
  if (statusMatch) return new GDriveError('HTTP', 'Google Drive 请求失败，请稍后重试', Number(statusMatch[1]));
  return new GDriveError('NETWORK', raw || 'Google Drive 请求失败');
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
      reject(new GDriveError('CANCELLED', '远程读取已取消'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new GDriveError('CANCELLED', '远程读取已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function gdriveCacheVersion(meta: Pick<GDriveEntry, 'md5Checksum' | 'version' | 'size'>): string | null {
  if (meta.md5Checksum && /^[a-fA-F0-9]{16,128}$/.test(meta.md5Checksum.trim())) {
    return `md5:${meta.md5Checksum.trim().toLowerCase()}`;
  }
  const size = typeof meta.size === 'number' && Number.isSafeInteger(meta.size) && meta.size > 0 ? meta.size : 0;
  if (meta.version && size > 0) {
    return `v:${meta.version.trim()}:${size}`;
  }
  return null;
}

export function gdriveEffectiveFileId(entry: Pick<GDriveEntry, 'id' | 'targetId'>): string {
  return entry.targetId || entry.id;
}

export async function invokeGDrive<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!canUseNativeBridge()) {
    throw new GDriveError('UNAVAILABLE', 'Google Drive 仅在桌面与 Android 应用中可用');
  }
  try {
    return await invokeNativeCommand(null, command, args) as T;
  } catch (error) {
    throw gdriveErrorFromNative(error);
  }
}

export const loadGDriveStatus = () => invokeGDrive<GDriveAuthStatus>('gdrive_load_status');
export const saveGDriveClientConfig = (clientId: string, clientSecret: string) =>
  invokeGDrive<GDriveAuthStatus>('gdrive_save_client_config', { clientId, clientSecret });
export const importGDriveClientJson = (rawJson: string) =>
  invokeGDrive<GDriveAuthStatus>('gdrive_import_client_json', { rawJson });
export const activateBuiltinGDrive = () =>
  invokeGDrive<GDriveAuthStatus>('gdrive_activate_builtin');
export const startGDriveOAuth = (theme?: GDriveCallbackTheme) =>
  invokeGDrive<GDriveOAuthStart>('gdrive_start_oauth', { theme: theme ?? null });
export const waitGDriveOAuth = (sessionId: number) =>
  invokeGDrive<GDriveAuthStatus>('gdrive_wait_oauth', { sessionId });
export const cancelGDriveOAuth = () => invokeGDrive<void>('gdrive_cancel_oauth');
export const startGDriveGuide = (theme?: GDriveCallbackTheme) =>
  invokeGDrive<GDriveGuideStart>('gdrive_start_guide', { theme: theme ?? null });
export const stopGDriveGuide = () => invokeGDrive<void>('gdrive_stop_guide');
export const setGDriveRootFolder = (folderId: string | null, folderName: string | null) =>
  invokeGDrive<GDriveAuthStatus>('gdrive_set_root_folder', { folderId, folderName });
export const disconnectGDrive = () => invokeGDrive<void>('gdrive_disconnect');
export const checkGDriveConnection = () => invokeGDrive<GDriveAuthStatus>('gdrive_check_connection');
export const listGDriveDrives = () => invokeGDrive<GDriveDriveItem[]>('gdrive_list_drives');
export const searchGDriveFiles = (query: string) => invokeGDrive<GDriveEntry[]>('gdrive_search_files', { query });
export const syncReadGDrive = () => invokeGDrive<GDriveSyncReadResponse>('gdrive_sync_read');
export const syncWriteGDrive = (args: {
  fileId: string | null;
  expectedRevision: string | null;
  body: string;
  deleteDuplicateIds?: string[];
}) => invokeGDrive<GDriveSyncWriteResponse>('gdrive_sync_write', args);

export interface GDriveTransport {
  listFolder(folderId: string, pageToken?: string | null): Promise<GDriveListResponse>;
  getFileMeta(fileId: string): Promise<GDriveEntry>;
  readRange(fileId: string, range: string): Promise<GDriveRangeResponse>;
  listDrives?(): Promise<GDriveDriveItem[]>;
  searchFiles?(query: string): Promise<GDriveEntry[]>;
}

const nativeTransport: GDriveTransport = {
  listFolder: (folderId, pageToken) =>
    invokeGDrive<GDriveListResponse>('gdrive_list_folder', { folderId, pageToken: pageToken ?? null }),
  getFileMeta: fileId =>
    invokeGDrive<GDriveEntry>('gdrive_get_file_meta', { fileId }),
  readRange: (fileId, range) =>
    invokeGDrive<GDriveRangeResponse>('gdrive_read_range', { fileId, range }),
  listDrives: () => listGDriveDrives(),
  searchFiles: query => searchGDriveFiles(query)
};

export class GDriveBooksClient {
  private readonly controller = new AbortController();
  private readonly transport: GDriveTransport;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(transport: GDriveTransport = nativeTransport) {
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
      if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          this.controller.signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const idx = this.waiters.indexOf(wake);
          if (idx >= 0) this.waiters.splice(idx, 1);
          reject(new GDriveError('CANCELLED', '远程读取已取消'));
        };
        this.waiters.push(wake);
        this.controller.signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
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
      if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
      const release = await this.acquireSlot();
      try {
        return await fn();
      } catch (raw) {
        const err = gdriveErrorFromNative(raw);
        if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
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

  async list(folderId = 'root'): Promise<GDriveEntry[]> {
    const entries: GDriveEntry[] = [];
    const seen = new Set<string>();
    let pageToken: string | null = null;
    for (let page = 0; page < MAX_LIST_PAGES; page++) {
      const resp = await this.withRetry(() => this.transport.listFolder(folderId, pageToken));
      for (const item of resp.entries) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        entries.push(item);
        if (entries.length >= MAX_LIST_ENTRIES) {
          throw new GDriveError('LIMIT_EXCEEDED', '远端目录条目过多');
        }
      }
      if (!resp.nextPageToken) break;
      pageToken = resp.nextPageToken;
    }
    return entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  getFileMeta(fileId: string): Promise<GDriveEntry> {
    return this.withRetry(() => this.transport.getFileMeta(fileId));
  }

  listDrives(): Promise<GDriveDriveItem[]> {
    const list = this.transport.listDrives ?? listGDriveDrives;
    return this.withRetry(() => list());
  }

  search(query: string): Promise<GDriveEntry[]> {
    const trimmed = query.trim();
    if (!trimmed) return Promise.resolve([]);
    const runSearch = this.transport.searchFiles ?? searchGDriveFiles;
    return this.withRetry(() => runSearch(trimmed));
  }

  private async requestRange(fileId: string, start: number, end: number): Promise<{ body: Uint8Array; contentRange: string | null }> {
    const range = `bytes=${start}-${end - 1}`;
    for (let attempt = 0; ; attempt++) {
      if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
      const release = await this.acquireSlot();
      let resp: GDriveRangeResponse;
      try {
        resp = await this.transport.readRange(fileId, range);
      } catch (raw) {
        release();
        const err = gdriveErrorFromNative(raw);
        if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
        if (err.code === 'RATE_LIMITED' && attempt < RETRY_DELAYS_MS.length) {
          await sleepAbortable(RETRY_DELAYS_MS[attempt] + Math.floor(Math.random() * 220), this.controller.signal);
          continue;
        }
        throw err;
      }
      release();
      if (this.controller.signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
      if (resp.status === 429 || resp.status === 503) {
        if (attempt < RETRY_DELAYS_MS.length) {
          const delay = parseRetryAfterMs(resp.retryAfter) ?? (RETRY_DELAYS_MS[attempt] + Math.floor(Math.random() * 220));
          await sleepAbortable(delay, this.controller.signal);
          continue;
        }
        throw new GDriveError('RATE_LIMITED', 'Google Drive 请求过于频繁，请稍后重试', resp.status);
      }
      if (resp.status === 401) throw new GDriveError('AUTH_EXPIRED', 'Google Drive 授权已失效，请重新登录', 401);
      if (resp.status === 403) throw new GDriveError('FORBIDDEN', 'Google Drive 拒绝访问此文件', 403);
      if (resp.status === 404) throw new GDriveError('NOT_FOUND', '文件不存在，可能已被移动或删除', 404);
      if (resp.status === 200) throw new GDriveError('UNSUPPORTED', '服务器不支持按需读取（HTTP Range）', 200);
      if (resp.status !== 206) throw new GDriveError('HTTP', '远端读取失败，请检查文件状态后重试', resp.status);
      const body = base64ToBytes(resp.body);
      return { body, contentRange: resp.contentRange ?? null };
    }
  }

  async open(entry: GDriveEntry, options: { cacheBookId?: string } = {}): Promise<RangeSource> {
    if (entry.directory) throw new GDriveError('INVALID_DATA', '不能直接打开文件夹');
    const targetId = gdriveEffectiveFileId(entry);
    const meta = await this.getFileMeta(targetId);
    if (meta.directory) throw new GDriveError('INVALID_DATA', '不能直接打开文件夹');
    const effectiveId = gdriveEffectiveFileId(meta);
    const probe = await this.requestRange(effectiveId, 0, 1);
    const parsedRange = parseContentRange(probe.contentRange);
    const rangeValid = parsedRange?.start === 0 && parsedRange.end === 0;
    const fallbackSize = typeof meta.size === 'number' && Number.isSafeInteger(meta.size) ? meta.size : 0;
    const size = parsedRange?.total ?? fallbackSize;
    if (!rangeValid || !Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 ** 3 || probe.body.byteLength !== 1) {
      throw new GDriveError('INVALID_DATA', '远端文件范围响应无效');
    }
    const cacheVersion = gdriveCacheVersion({ ...meta, size });
    const cacheBookId = cacheVersion ? options.cacheBookId : undefined;
    const signal = this.controller.signal;

    const readSingle = async (start: number, end: number): Promise<Uint8Array> => {
      if (signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
      if (cacheBookId && cacheVersion) {
        const cached = await remoteRangeCache.get(cacheBookId, cacheVersion, start, end);
        if (signal.aborted) throw new GDriveError('CANCELLED', '远程读取已取消');
        if (cached) return cached;
      }
      const response = await this.requestRange(effectiveId, start, end);
      const parsed = parseContentRange(response.contentRange);
      const rangeOk = parsed?.start === start && parsed.end === end - 1
        && (parsed.total === null || parsed.total === size);
      if (!rangeOk || response.body.byteLength !== end - start) {
        throw new GDriveError('INVALID_DATA', '远端书籍分块响应异常，请重新打开');
      }
      if (cacheBookId && cacheVersion) {
        void remoteRangeCache.put(cacheBookId, cacheVersion, start, end, response.body);
      }
      return response.body;
    };

    return {
      size,
      get closed() { return signal.aborted; },
      read: async (start, end) => {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > size || end - start > MAX_LOGICAL_READ) {
          throw new GDriveError('INVALID_DATA', '远端读取范围无效');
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
