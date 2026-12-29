/* ============================================================================
   HOMURA · 远程浏览器适配器
   ----------------------------------------------------------------------------
   将 WebDAV、Google Drive 与 OneDrive 的目录浏览、面包屑导航、书目入架与按需打开统一
   抽象给 RemoteBrowser.vue，避免 UI 组件耦合具体协议细节。
   ========================================================================== */

import type { Book, BookMetadata, BookSource } from '../types.ts';
import { decodeSafePathSegments, sameDavPath, WebDavBooksClient, type DavEntry } from './webdavBooks.ts';
import { normalizeWebDavUrl } from './webdav.ts';
import { GDriveBooksClient, gdriveEffectiveFileId, type GDriveAuthMode, type GDriveEntry } from './gdriveBooks.ts';
import { OneDriveBooksClient, type OneDriveEntry } from './onedriveBooks.ts';
import {
  gdriveBookId,
  makeRemoteBookSource,
  onedriveBookId,
  remoteBookId,
  type RemoteProviderKind
} from './remoteBookSource.ts';
import {
  makeGDriveShelfPlaceholder,
  makeOneDriveShelfPlaceholder,
  makeRemoteShelfPlaceholder,
  openGDriveBook,
  openOneDriveBook,
  openRemoteBook
} from './remoteBooks.ts';

export interface RemoteBrowserEntry {
  key: string;
  folderId?: string;
  name: string;
  directory: boolean;
  size: number | null;
  lastModified: number | null;
  shortcut?: boolean;
  raw: DavEntry | GDriveEntry | OneDriveEntry;
}

export interface RemoteBrowserBreadcrumb {
  key: string;
  label: string;
}

export interface RemoteBrowserClient {
  list(dirKey: string): Promise<RemoteBrowserEntry[]>;
  openBook(entry: RemoteBrowserEntry, onError: (message: string) => void, signal: AbortSignal): Promise<Book>;
  close(): void;
}

export const GDRIVE_SHARED_DRIVES_KEY = '__shared_drives__';

export interface RemoteBrowserSpace {
  id: string;
  label: string;
  rootKey: string;
}

export interface RemoteBrowserAdapter {
  provider: RemoteProviderKind;
  rootKey: string;
  rootLabel: string;
  defaultTitle: string;
  spaces?: RemoteBrowserSpace[];
  initialSpaceId?: string;
  isAtRoot(dirKey: string): boolean;
  isVirtualContainer?(dirKey: string): boolean;
  listSpaceRoot?(spaceId: string): Promise<RemoteBrowserEntry[]>;
  searchRemote?(query: string): Promise<RemoteBrowserEntry[]>;
  breadcrumbs(trail: RemoteBrowserBreadcrumb[]): RemoteBrowserBreadcrumb[];
  createClient(): RemoteBrowserClient;
  computeEntryId(entry: RemoteBrowserEntry): Promise<string>;
  createPlaceholder(
    entry: RemoteBrowserEntry,
    folderPath: string
  ): Promise<{ book: BookMetadata; source: BookSource }>;
  errorMessage(error: unknown): string;
}

function defaultErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export interface WebDavAdapterConfig {
  url: string;
  username: string;
  password: string;
  rootLabel?: string;
  defaultTitle?: string;
}

export function createWebDavBrowserAdapter(config: WebDavAdapterConfig): RemoteBrowserAdapter {
  let root = '';
  try { root = normalizeWebDavUrl(config.url, true); } catch { root = ''; }
  const rootLabel = config.rootLabel || '根目录';
  return {
    provider: 'webdav',
    rootKey: root || config.url,
    rootLabel,
    defaultTitle: config.defaultTitle || '远程目录',
    isAtRoot(dirKey: string) {
      if (!dirKey || !root) return true;
      return sameDavPath(dirKey, root);
    },
    breadcrumbs(trail: RemoteBrowserBreadcrumb[]) {
      const currentKey = trail[trail.length - 1]?.key || root;
      if (!root) return [{ key: config.url, label: rootLabel }];
      const items: RemoteBrowserBreadcrumb[] = [{ key: root, label: rootLabel }];
      try {
        const rootSegs = decodeSafePathSegments(new URL(root).pathname);
        const currentSegs = decodeSafePathSegments(new URL(currentKey).pathname);
        let accum = root;
        for (const seg of currentSegs.slice(rootSegs.length)) {
          accum += `${encodeURIComponent(seg)}/`;
          items.push({ key: accum, label: seg });
        }
      } catch {
        // 保留根目录面包屑
      }
      return items;
    },
    createClient(): RemoteBrowserClient {
      const client = new WebDavBooksClient({
        url: config.url,
        username: config.username,
        password: config.password
      });
      return {
        async list(dirKey: string) {
          const list = await client.list(dirKey);
          return list.map(entry => ({
            key: entry.href,
            name: entry.name,
            directory: entry.directory,
            size: entry.size,
            lastModified: entry.lastModified ?? null,
            raw: entry
          }));
        },
        openBook(entry, onError, signal) {
          return openRemoteBook(client, entry.raw as DavEntry, config.username, onError, signal);
        },
        close() {
          client.close();
        }
      };
    },
    computeEntryId(entry: RemoteBrowserEntry) {
      const source = makeRemoteBookSource({ url: root, username: config.username, password: '' }, entry.raw as DavEntry);
      return remoteBookId(source);
    },
    createPlaceholder(entry: RemoteBrowserEntry) {
      return makeRemoteShelfPlaceholder({ url: root, username: config.username }, entry.raw as DavEntry);
    },
    errorMessage(error: unknown) {
      return defaultErrorMessage(error, '无法读取 WebDAV 目录');
    }
  };
}

export interface GDriveAdapterConfig {
  accountSub: string;
  rootFolderId: string;
  rootLabel?: string;
  defaultTitle?: string;
  authMode?: GDriveAuthMode;
  clientFactory?: () => GDriveBooksClient;
}

function mapGDriveEntry(entry: GDriveEntry): RemoteBrowserEntry {
  return {
    key: entry.directory ? gdriveEffectiveFileId(entry) : entry.id,
    folderId: entry.directory ? gdriveEffectiveFileId(entry) : undefined,
    name: entry.name,
    directory: entry.directory,
    size: entry.size,
    lastModified: entry.lastModified ? Date.parse(entry.lastModified) || null : null,
    shortcut: entry.shortcut,
    raw: entry
  };
}

export function createGDriveBrowserAdapter(config: GDriveAdapterConfig): RemoteBrowserAdapter {
  const isServiceAccount = config.authMode === 'service_account';
  const rootKey = config.rootFolderId || (isServiceAccount ? 'shared' : 'root');
  const rootLabel = config.rootLabel || (isServiceAccount ? '已共享目录' : '我的云端硬盘');
  const spaces: RemoteBrowserSpace[] = isServiceAccount
    ? [
        { id: 'shared-with-me', label: '已共享目录', rootKey: 'shared' },
        { id: 'shared-drives', label: '共享云端硬盘', rootKey: GDRIVE_SHARED_DRIVES_KEY }
      ]
    : [
        { id: 'my-drive', label: '我的云端硬盘', rootKey: 'root' },
        { id: 'shared-drives', label: '共享云端硬盘', rootKey: GDRIVE_SHARED_DRIVES_KEY },
        { id: 'shared-with-me', label: '与我共享', rootKey: 'shared' }
      ];
  const initialSpaceId = spaces.find(space => space.rootKey === rootKey)?.id ?? spaces[0].id;
  const makeClient = config.clientFactory ?? (() => new GDriveBooksClient());

  async function listWithClient(client: GDriveBooksClient, dirKey: string): Promise<RemoteBrowserEntry[]> {
    const target = dirKey || rootKey;
    if (target === GDRIVE_SHARED_DRIVES_KEY) {
      const drives = await client.listDrives();
      return drives.map(drive => ({
        key: drive.id,
        folderId: drive.id,
        name: drive.name,
        directory: true,
        size: null,
        lastModified: null,
        raw: {
          id: drive.id,
          name: drive.name,
          directory: true,
          size: null
        }
      }));
    }
    const list = await client.list(target);
    return list.map(mapGDriveEntry);
  }

  return {
    provider: 'gdrive',
    rootKey,
    rootLabel,
    defaultTitle: config.defaultTitle || 'Google Drive',
    spaces,
    initialSpaceId,
    isAtRoot(dirKey: string) {
      return !dirKey || dirKey === rootKey || spaces.some(space => space.rootKey === dirKey);
    },
    isVirtualContainer(dirKey: string) {
      return dirKey === GDRIVE_SHARED_DRIVES_KEY;
    },
    async listSpaceRoot(spaceId: string) {
      const space = spaces.find(item => item.id === spaceId) ?? spaces[0];
      const client = makeClient();
      try {
        return await listWithClient(client, space.rootKey);
      } finally {
        client.close();
      }
    },
    async searchRemote(query: string) {
      const trimmed = query.trim();
      if (!trimmed) return [];
      const client = makeClient();
      try {
        const results = await client.search(trimmed);
        return results.map(mapGDriveEntry);
      } finally {
        client.close();
      }
    },
    breadcrumbs(trail: RemoteBrowserBreadcrumb[]) {
      if (!trail.length) return [{ key: rootKey, label: rootLabel }];
      return trail;
    },
    createClient(): RemoteBrowserClient {
      const client = makeClient();
      return {
        list(dirKey: string) {
          return listWithClient(client, dirKey);
        },
        openBook(entry, onError, signal) {
          return openGDriveBook(client, entry.raw as GDriveEntry, config.accountSub, onError, signal);
        },
        close() {
          client.close();
        }
      };
    },
    computeEntryId(entry: RemoteBrowserEntry) {
      const raw = entry.raw as GDriveEntry;
      return gdriveBookId({ accountSub: config.accountSub, fileId: gdriveEffectiveFileId(raw) });
    },
    createPlaceholder(entry: RemoteBrowserEntry, folderPath: string) {
      return makeGDriveShelfPlaceholder(config.accountSub, entry.raw as GDriveEntry, {
        rootFolderId: rootKey,
        folderPath
      });
    },
    errorMessage(error: unknown) {
      return defaultErrorMessage(error, '无法读取 Google Drive 目录');
    }
  };
}

// 使用 `::` 分隔编码后的 driveId 与 itemId；encodeURIComponent 会把 `:` 转义为 `%3A`，因此无歧义。
export function encodeOneDriveBrowserKey(itemId: string, driveId?: string | null): string {
  if (!itemId || itemId === 'root' || itemId === 'shared') return itemId || 'root';
  if (!driveId) return itemId;
  return `${encodeURIComponent(driveId)}::${encodeURIComponent(itemId)}`;
}

export function parseOneDriveBrowserKey(key: string): { driveId: string | null; itemId: string } {
  const raw = key || 'root';
  if (raw === 'root' || raw === 'shared') return { driveId: null, itemId: raw };
  const sep = raw.indexOf('::');
  if (sep < 0) return { driveId: null, itemId: raw };
  try {
    const driveId = decodeURIComponent(raw.slice(0, sep)) || null;
    const itemId = decodeURIComponent(raw.slice(sep + 2));
    return { driveId, itemId: itemId || 'root' };
  } catch {
    return { driveId: null, itemId: raw };
  }
}

export interface OneDriveAdapterConfig {
  accountId: string;
  driveId: string;
  rootFolderId: string;
  rootFolderDriveId?: string | null;
  rootLabel?: string;
  defaultTitle?: string;
  clientFactory?: () => OneDriveBooksClient;
}

function mapOneDriveEntry(entry: OneDriveEntry): RemoteBrowserEntry {
  const key = encodeOneDriveBrowserKey(entry.id, entry.driveId || null);
  return {
    key,
    folderId: entry.directory ? key : undefined,
    name: entry.name,
    directory: entry.directory,
    size: entry.size,
    lastModified: entry.lastModified ? Date.parse(entry.lastModified) || null : null,
    shortcut: entry.isRemoteItem,
    raw: entry
  };
}

export function createOneDriveBrowserAdapter(config: OneDriveAdapterConfig): RemoteBrowserAdapter {
  const rawRootId = config.rootFolderId || 'root';
  const isVirtualRoot = rawRootId === 'root' || rawRootId === 'shared';
  const rootKey = isVirtualRoot
    ? rawRootId
    : encodeOneDriveBrowserKey(rawRootId, config.rootFolderDriveId ?? config.driveId);
  const rootLabel = config.rootLabel || (rawRootId === 'shared' ? '与我共享' : '我的文件');
  const spaces: RemoteBrowserSpace[] = [
    { id: 'my-files', label: '我的文件', rootKey: 'root' },
    { id: 'shared-with-me', label: '与我共享', rootKey: 'shared' }
  ];
  const initialSpaceId = rawRootId === 'shared' ? 'shared-with-me' : 'my-files';
  const makeClient = config.clientFactory ?? (() => new OneDriveBooksClient());

  async function listWithClient(client: OneDriveBooksClient, dirKey: string): Promise<RemoteBrowserEntry[]> {
    const parsed = parseOneDriveBrowserKey(dirKey || rootKey);
    const list = parsed.itemId === 'root' || parsed.itemId === 'shared'
      ? await client.list(parsed.itemId, null)
      : await client.list(parsed.itemId, parsed.driveId ?? config.driveId ?? null);
    return list.map(mapOneDriveEntry);
  }

  return {
    provider: 'onedrive',
    rootKey,
    rootLabel,
    defaultTitle: config.defaultTitle || 'OneDrive',
    spaces,
    initialSpaceId,
    isAtRoot(dirKey: string) {
      return !dirKey || dirKey === rootKey || spaces.some(space => space.rootKey === dirKey);
    },
    async listSpaceRoot(spaceId: string) {
      const space = spaces.find(item => item.id === spaceId) ?? spaces[0];
      const client = makeClient();
      try {
        return await listWithClient(client, space.rootKey);
      } finally {
        client.close();
      }
    },
    async searchRemote(query: string) {
      const trimmed = query.trim();
      if (!trimmed) return [];
      const client = makeClient();
      try {
        const results = await client.search(trimmed);
        return results.map(mapOneDriveEntry);
      } finally {
        client.close();
      }
    },
    breadcrumbs(trail: RemoteBrowserBreadcrumb[]) {
      if (!trail.length) return [{ key: rootKey, label: rootLabel }];
      return trail;
    },
    createClient(): RemoteBrowserClient {
      const client = makeClient();
      return {
        list(dirKey: string) {
          return listWithClient(client, dirKey);
        },
        openBook(entry, onError, signal) {
          return openOneDriveBook(client, entry.raw as OneDriveEntry, config.accountId, onError, signal);
        },
        close() {
          client.close();
        }
      };
    },
    computeEntryId(entry: RemoteBrowserEntry) {
      const raw = entry.raw as OneDriveEntry;
      return onedriveBookId({
        accountId: config.accountId,
        driveId: raw.driveId || config.driveId,
        itemId: raw.id
      });
    },
    createPlaceholder(entry: RemoteBrowserEntry, folderPath: string) {
      return makeOneDriveShelfPlaceholder(config.accountId, entry.raw as OneDriveEntry, {
        rootFolderId: rawRootId,
        rootFolderDriveId: config.rootFolderDriveId ?? (isVirtualRoot ? null : config.driveId),
        folderPath
      });
    },
    errorMessage(error: unknown) {
      return defaultErrorMessage(error, '无法读取 OneDrive 目录');
    }
  };
}
