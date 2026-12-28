/* ============================================================================
   HOMURA · 远程浏览器适配器
   ----------------------------------------------------------------------------
   将 WebDAV 与 Google Drive 的目录浏览、面包屑导航、书目入架与按需打开统一
   抽象给 RemoteBrowser.vue，避免 UI 组件耦合具体协议细节。
   ========================================================================== */

import type { Book, BookMetadata, BookSource } from '../types.ts';
import { decodeSafePathSegments, sameDavPath, WebDavBooksClient, type DavEntry } from './webdavBooks.ts';
import { normalizeWebDavUrl } from './webdav.ts';
import { GDriveBooksClient, gdriveEffectiveFileId, type GDriveEntry } from './gdriveBooks.ts';
import {
  gdriveBookId,
  makeRemoteBookSource,
  remoteBookId,
  type RemoteProviderKind
} from './remoteBookSource.ts';
import {
  makeGDriveShelfPlaceholder,
  makeRemoteShelfPlaceholder,
  openGDriveBook,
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
  raw: DavEntry | GDriveEntry;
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

export interface RemoteBrowserAdapter {
  provider: RemoteProviderKind;
  rootKey: string;
  rootLabel: string;
  defaultTitle: string;
  isAtRoot(dirKey: string): boolean;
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
}

export function createGDriveBrowserAdapter(config: GDriveAdapterConfig): RemoteBrowserAdapter {
  const rootKey = config.rootFolderId || 'root';
  const rootLabel = config.rootLabel || '我的云端硬盘';
  return {
    provider: 'gdrive',
    rootKey,
    rootLabel,
    defaultTitle: config.defaultTitle || 'Google Drive',
    isAtRoot(dirKey: string) {
      return !dirKey || dirKey === rootKey;
    },
    breadcrumbs(trail: RemoteBrowserBreadcrumb[]) {
      if (!trail.length) return [{ key: rootKey, label: rootLabel }];
      return trail;
    },
    createClient(): RemoteBrowserClient {
      const client = new GDriveBooksClient();
      return {
        async list(dirKey: string) {
          const list = await client.list(dirKey || rootKey);
          return list.map(entry => ({
            key: entry.directory ? gdriveEffectiveFileId(entry) : entry.id,
            folderId: entry.directory ? gdriveEffectiveFileId(entry) : undefined,
            name: entry.name,
            directory: entry.directory,
            size: entry.size,
            lastModified: entry.lastModified ? Date.parse(entry.lastModified) || null : null,
            shortcut: entry.shortcut,
            raw: entry
          }));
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
