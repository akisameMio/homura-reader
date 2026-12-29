/* ============================================================================
   HOMURA · 云端书籍引用
   ----------------------------------------------------------------------------
   统一描述 WebDAV、Google Drive 与 OneDrive 只读引用；仅持久化非敏感定位信息，
   密码与 OAuth Token 由当前原生/会话层提供，永不进入书籍来源。
   ========================================================================== */
import type { BookSource } from '../types.ts';
import { normalizeWebDavUrl, WebDavClient, type WebDavConfig } from './webdav.ts';
import { scopedDavUrl, type DavEntry } from './webdavBooks.ts';

export type RemoteProviderKind = 'webdav' | 'gdrive' | 'onedrive';

export interface RemoteBookSource extends BookSource {
  kind: 'webdav';
  name: string;
  root: string;
  username: string;
  href: string;
  size?: number;
  offlineNativePath?: string;
  offlineOpfsPath?: string;
  offlineSize?: number;
  offlineSavedAt?: number;
}

export interface GDriveBookSource extends BookSource {
  kind: 'gdrive';
  accountSub: string;
  fileId: string;
  name: string;
  size?: number;
  rootFolderId?: string;
  folderPath?: string;
  offlineNativePath?: string;
  offlineOpfsPath?: string;
  offlineSize?: number;
  offlineSavedAt?: number;
}

export interface OneDriveBookSource extends BookSource {
  kind: 'onedrive';
  accountId: string;
  driveId: string;
  itemId: string;
  name: string;
  size?: number;
  rootFolderId?: string;
  rootFolderDriveId?: string;
  folderPath?: string;
  offlineNativePath?: string;
  offlineOpfsPath?: string;
  offlineSize?: number;
  offlineSavedAt?: number;
}

export type AnyRemoteBookSource = RemoteBookSource | GDriveBookSource | OneDriveBookSource;

const READABLE_REMOTE_EXT = /\.(epub|cbz|zip|pdf|txt|md|mobi|prc|azw|azw3|kf8)$/i;
const VALID_DRIVE_ID = /^(?:root|shared|[A-Za-z0-9_-]{1,256})$/;
const VALID_ONEDRIVE_ID = /^[A-Za-z0-9!._~-]{1,256}$/;

function isValidOneDriveId(value: unknown, allowVirtual = false): value is string {
  if (typeof value !== 'string' || !value || !VALID_ONEDRIVE_ID.test(value)) return false;
  if (value === '.' || value === '..' || value.includes('..')) return false;
  if (!allowVirtual && (value === 'root' || value === 'shared')) return false;
  return true;
}

function sanitizeOfflinePath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.endsWith('/') || /[\u0000-\u001f\u007f\\]/.test(trimmed)) {
    return undefined;
  }
  const parts = trimmed.split('/');
  if (parts.length < 2 || parts.some(p => !p || p === '.' || p === '..')) return undefined;
  return trimmed;
}

function extractOfflineCopyFields(source: BookSource): {
  offlineNativePath?: string;
  offlineOpfsPath?: string;
  offlineSize?: number;
  offlineSavedAt?: number;
} {
  const offlineNativePath = sanitizeOfflinePath(source.offlineNativePath);
  const offlineOpfsPath = sanitizeOfflinePath(source.offlineOpfsPath);
  const offlineSize = typeof source.offlineSize === 'number' && Number.isSafeInteger(source.offlineSize) && source.offlineSize >= 0
    ? source.offlineSize
    : undefined;
  const offlineSavedAt = typeof source.offlineSavedAt === 'number' && Number.isSafeInteger(source.offlineSavedAt) && source.offlineSavedAt >= 0
    ? source.offlineSavedAt
    : undefined;
  return {
    ...(offlineNativePath ? { offlineNativePath } : {}),
    ...(offlineOpfsPath ? { offlineOpfsPath } : {}),
    ...(offlineSize !== undefined ? { offlineSize } : {}),
    ...(offlineSavedAt !== undefined ? { offlineSavedAt } : {})
  };
}

export function hasOfflineRemoteCopy(source: BookSource | null | undefined): boolean {
  if (!isRemoteBookSource(source)) return false;
  return !!(sanitizeOfflinePath(source.offlineNativePath) || sanitizeOfflinePath(source.offlineOpfsPath));
}

let credentialsProvider: (() => WebDavConfig | Promise<WebDavConfig>) | null = null;
let gdriveAccountProvider: (() => { accountSub: string; authorized: boolean; tokenInvalid: boolean } | Promise<{ accountSub: string; authorized: boolean; tokenInvalid: boolean }>) | null = null;
let onedriveAccountProvider: (() => { accountId: string; driveId: string; authorized: boolean; tokenInvalid: boolean } | Promise<{ accountId: string; driveId: string; authorized: boolean; tokenInvalid: boolean }>) | null = null;

export function setRemoteBookCredentialsProvider(provider: () => WebDavConfig | Promise<WebDavConfig>) {
  credentialsProvider = provider;
}

export function setGDriveAccountProvider(
  provider: () => { accountSub: string; authorized: boolean; tokenInvalid: boolean } | Promise<{ accountSub: string; authorized: boolean; tokenInvalid: boolean }>
) {
  gdriveAccountProvider = provider;
}

export function setOneDriveAccountProvider(
  provider: () => { accountId: string; driveId: string; authorized: boolean; tokenInvalid: boolean } | Promise<{ accountId: string; driveId: string; authorized: boolean; tokenInvalid: boolean }>
) {
  onedriveAccountProvider = provider;
}

export function remoteBookProviderFromId(id: string | null | undefined): RemoteProviderKind | null {
  if (typeof id !== 'string') return null;
  if (id.startsWith('webdav_')) return 'webdav';
  if (id.startsWith('gdrive_')) return 'gdrive';
  if (id.startsWith('onedrive_')) return 'onedrive';
  return null;
}

export function isRemoteBookId(id: string | null | undefined): boolean {
  return remoteBookProviderFromId(id) !== null;
}

export function isRemoteBookSource(source: BookSource | null | undefined): source is AnyRemoteBookSource {
  return source?.kind === 'webdav' || source?.kind === 'gdrive' || source?.kind === 'onedrive';
}

export function makeRemoteBookSource(config: WebDavConfig, entry: DavEntry): RemoteBookSource {
  new WebDavClient(config);
  const root = normalizeWebDavUrl(config.url, true);
  const href = scopedDavUrl(root, entry.href);
  if (entry.directory || !READABLE_REMOTE_EXT.test(entry.name) || href.endsWith('/')
    || !entry.name || /[\\/\u0000-\u001f]/.test(entry.name)) throw new Error('云端书籍引用无效');
  return {
    kind: 'webdav', root, username: config.username, href, name: entry.name,
    ...(Number.isSafeInteger(entry.size) && (entry.size as number) >= 0 ? { size: entry.size as number } : {})
  };
}

// 按字段重建，调用方即使传入含密码、Blob 或本机路径的对象也不会写盘。
export function normalizeRemoteBookSource(source: BookSource): RemoteBookSource {
  if (source.kind !== 'webdav' || typeof source.root !== 'string' || typeof source.username !== 'string'
    || typeof source.href !== 'string' || typeof source.name !== 'string') throw new Error('云端书籍引用无效');
  const base = makeRemoteBookSource({ url: source.root, username: source.username, password: '' }, {
    href: source.href, name: source.name, directory: false, size: source.size ?? null, etag: null
  });
  return { ...base, ...extractOfflineCopyFields(source) };
}

export async function remoteBookId(source: Pick<RemoteBookSource, 'root' | 'username' | 'href'>): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify([source.root, source.username, source.href]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  return 'webdav_' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function resolveRemoteBookConfig(source: RemoteBookSource): Promise<WebDavConfig> {
  if (!credentialsProvider) throw new Error('请在 WebDAV 设置中连接此云端书籍的服务器');
  const config = await credentialsProvider();
  if (normalizeWebDavUrl(config.url, true) !== source.root || config.username !== source.username) {
    throw new Error('请在 WebDAV 设置中连接此云端书籍的服务器');
  }
  return { url: source.root, username: source.username, password: config.password };
}

function sanitizeFolderPath(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '/') return undefined;
  const parts = trimmed.split('/').filter(Boolean);
  if (!parts.length || parts.some(p => p === '.' || p === '..' || /[\u0000-\u001f\u007f\\]/.test(p))) return undefined;
  return '/' + parts.join('/');
}

export function makeGDriveBookSource(
  accountSub: string,
  entry: { id: string; targetId?: string | null; name: string; directory?: boolean; size?: number | null },
  options: { rootFolderId?: string | null; folderPath?: string | null } = {}
): GDriveBookSource {
  const sub = typeof accountSub === 'string' ? accountSub.trim() : '';
  const fileId = typeof entry.targetId === 'string' && entry.targetId ? entry.targetId : entry.id;
  if (!sub || sub.length > 512 || !VALID_DRIVE_ID.test(fileId) || fileId === 'root' || fileId === 'shared') {
    throw new Error('云端书籍引用无效');
  }
  if (entry.directory || !entry.name || !READABLE_REMOTE_EXT.test(entry.name)
    || /[\\/\u0000-\u001f]/.test(entry.name)) {
    throw new Error('云端书籍引用无效');
  }
  const rootFolderId = typeof options.rootFolderId === 'string' && VALID_DRIVE_ID.test(options.rootFolderId)
    ? options.rootFolderId
    : undefined;
  const folderPath = sanitizeFolderPath(options.folderPath);
  return {
    kind: 'gdrive',
    accountSub: sub,
    fileId,
    name: entry.name,
    ...(Number.isSafeInteger(entry.size) && (entry.size as number) >= 0 ? { size: entry.size as number } : {}),
    ...(rootFolderId ? { rootFolderId } : {}),
    ...(folderPath ? { folderPath } : {})
  };
}

export function normalizeGDriveBookSource(source: BookSource): GDriveBookSource {
  if (source.kind !== 'gdrive' || typeof source.accountSub !== 'string'
    || typeof source.fileId !== 'string' || typeof source.name !== 'string') {
    throw new Error('云端书籍引用无效');
  }
  const base = makeGDriveBookSource(
    source.accountSub,
    { id: source.fileId, name: source.name, directory: false, size: typeof source.size === 'number' ? source.size : null },
    {
      rootFolderId: typeof source.rootFolderId === 'string' ? source.rootFolderId : undefined,
      folderPath: typeof source.folderPath === 'string' ? source.folderPath : undefined
    }
  );
  return { ...base, ...extractOfflineCopyFields(source) };
}

// 身份仅依赖账号唯一 ID 与文件 ID，网盘内重命名或移动目录不会丢失本机阅读进度与收藏。
export async function gdriveBookId(source: Pick<GDriveBookSource, 'accountSub' | 'fileId'>): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify(['gdrive', source.accountSub, source.fileId]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  return 'gdrive_' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function resolveGDriveAccount(source: GDriveBookSource): Promise<{ accountSub: string }> {
  if (!gdriveAccountProvider) throw new Error('请在云端与同步设置中登录此书籍对应的 Google 账号');
  const current = await gdriveAccountProvider();
  if (!current.authorized) throw new Error('请在云端与同步设置中登录此书籍对应的 Google 账号');
  if (current.tokenInvalid) throw new Error('Google Drive 授权已失效，请重新登录');
  if (!current.accountSub || current.accountSub !== source.accountSub) {
    throw new Error('当前登录的 Google 账号与此云端书籍不匹配');
  }
  return { accountSub: current.accountSub };
}

export function makeOneDriveBookSource(
  accountId: string,
  entry: { id: string; driveId: string; name: string; directory?: boolean; size?: number | null },
  options: { rootFolderId?: string | null; rootFolderDriveId?: string | null; folderPath?: string | null } = {}
): OneDriveBookSource {
  const account = typeof accountId === 'string' ? accountId.trim() : '';
  const itemId = typeof entry.id === 'string' ? entry.id.trim() : '';
  const driveId = typeof entry.driveId === 'string' ? entry.driveId.trim() : '';
  if (!account || account.length > 512 || !isValidOneDriveId(itemId, false) || !isValidOneDriveId(driveId, false)) {
    throw new Error('云端书籍引用无效');
  }
  if (entry.directory || !entry.name || !READABLE_REMOTE_EXT.test(entry.name)
    || /[\\/\u0000-\u001f]/.test(entry.name)) {
    throw new Error('云端书籍引用无效');
  }
  const rootFolderId = isValidOneDriveId(options.rootFolderId, true) ? options.rootFolderId : undefined;
  const rootFolderDriveId = isValidOneDriveId(options.rootFolderDriveId, false) ? options.rootFolderDriveId : undefined;
  const folderPath = sanitizeFolderPath(options.folderPath);
  return {
    kind: 'onedrive',
    accountId: account,
    driveId,
    itemId,
    name: entry.name,
    ...(Number.isSafeInteger(entry.size) && (entry.size as number) >= 0 ? { size: entry.size as number } : {}),
    ...(rootFolderId ? { rootFolderId } : {}),
    ...(rootFolderDriveId ? { rootFolderDriveId } : {}),
    ...(folderPath ? { folderPath } : {})
  };
}

export function normalizeOneDriveBookSource(source: BookSource): OneDriveBookSource {
  if (source.kind !== 'onedrive' || typeof source.accountId !== 'string'
    || typeof source.driveId !== 'string' || typeof source.itemId !== 'string'
    || typeof source.name !== 'string') {
    throw new Error('云端书籍引用无效');
  }
  const base = makeOneDriveBookSource(
    source.accountId,
    { id: source.itemId, driveId: source.driveId, name: source.name, directory: false, size: typeof source.size === 'number' ? source.size : null },
    {
      rootFolderId: typeof source.rootFolderId === 'string' ? source.rootFolderId : undefined,
      rootFolderDriveId: typeof source.rootFolderDriveId === 'string' ? source.rootFolderDriveId : undefined,
      folderPath: typeof source.folderPath === 'string' ? source.folderPath : undefined
    }
  );
  return { ...base, ...extractOfflineCopyFields(source) };
}

// 身份依赖账号 ID、driveId 与 itemId，跨盘共享文件与目录移动均能保持阅读进度与收藏稳定。
export async function onedriveBookId(source: Pick<OneDriveBookSource, 'accountId' | 'driveId' | 'itemId'>): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify(['onedrive', source.accountId, source.driveId, source.itemId]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  return 'onedrive_' + Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function resolveOneDriveAccount(source: OneDriveBookSource): Promise<{ accountId: string; driveId: string }> {
  if (!onedriveAccountProvider) throw new Error('请在云端与同步设置中登录此书籍对应的 Microsoft 账号');
  const current = await onedriveAccountProvider();
  if (!current.authorized) throw new Error('请在云端与同步设置中登录此书籍对应的 Microsoft 账号');
  if (current.tokenInvalid) throw new Error('OneDrive 授权已失效，请重新登录');
  if (!current.accountId || current.accountId !== source.accountId) {
    throw new Error('当前登录的 Microsoft 账号与此云端书籍不匹配');
  }
  return { accountId: current.accountId, driveId: current.driveId };
}
