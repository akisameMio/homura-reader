/* ============================================================================
   HOMURA · Storybook OneDrive Fixtures
   ========================================================================== */

import type {
  RemoteBrowserAdapter,
  RemoteBrowserEntry,
  RemoteBrowserSpace
} from '../../src/services/remoteBrowserAdapter.ts';

export type OneDrivePreset = 'my-files' | 'shared' | 'empty' | 'error';

const MY_FILES_ENTRIES: RemoteBrowserEntry[] = [
  {
    key: 'drive-personal:folder-comics',
    folderId: 'drive-personal:folder-comics',
    name: '漫画',
    directory: true,
    size: null,
    lastModified: Date.parse('2026-11-10T08:00:00Z'),
    raw: {
      id: 'folder-comics',
      driveId: 'drive-personal',
      name: '漫画',
      directory: true,
      size: null,
      lastModified: '2026-11-10T08:00:00Z',
      etag: null,
      ctag: null,
      hash: null,
      isRemoteItem: false
    } as unknown as RemoteBrowserEntry['raw']
  },
  {
    key: 'drive-personal:item-1',
    name: '葬送的芙莉莲 第13卷.cbz',
    directory: false,
    size: 74_200_000,
    lastModified: Date.parse('2026-12-01T10:30:00Z'),
    raw: {
      id: 'item-1',
      driveId: 'drive-personal',
      name: '葬送的芙莉莲 第13卷.cbz',
      directory: false,
      size: 74_200_000,
      lastModified: '2026-12-01T10:30:00Z',
      etag: '"od1"',
      ctag: '"c1"',
      hash: 'sha256:mock1',
      isRemoteItem: false
    } as unknown as RemoteBrowserEntry['raw']
  },
  {
    key: 'drive-personal:item-2',
    name: '药屋少女的呢喃 第10卷.epub',
    directory: false,
    size: 6_180_000,
    lastModified: Date.parse('2026-12-12T14:15:00Z'),
    raw: {
      id: 'item-2',
      driveId: 'drive-personal',
      name: '药屋少女的呢喃 第10卷.epub',
      directory: false,
      size: 6_180_000,
      lastModified: '2026-12-12T14:15:00Z',
      etag: '"od2"',
      ctag: '"c2"',
      hash: 'sha256:mock2',
      isRemoteItem: false
    } as unknown as RemoteBrowserEntry['raw']
  }
];

const SHARED_ENTRIES: RemoteBrowserEntry[] = [
  {
    key: 'drive-shared-9:shared-folder-1',
    folderId: 'drive-shared-9:shared-folder-1',
    name: '群组轻小说库',
    directory: true,
    size: null,
    lastModified: Date.parse('2026-10-20T04:00:00Z'),
    raw: {
      id: 'shared-folder-1',
      driveId: 'drive-shared-9',
      name: '群组轻小说库',
      directory: true,
      size: null,
      lastModified: '2026-10-20T04:00:00Z',
      etag: null,
      ctag: null,
      hash: null,
      isRemoteItem: true
    } as unknown as RemoteBrowserEntry['raw']
  },
  {
    key: 'drive-shared-9:shared-book-1',
    name: '迷宫饭 设定集.pdf',
    directory: false,
    size: 52_600_000,
    lastModified: Date.parse('2026-11-28T09:45:00Z'),
    raw: {
      id: 'shared-book-1',
      driveId: 'drive-shared-9',
      name: '迷宫饭 设定集.pdf',
      directory: false,
      size: 52_600_000,
      lastModified: '2026-11-28T09:45:00Z',
      etag: '"ods1"',
      ctag: '"cs1"',
      hash: 'sha256:mock3',
      isRemoteItem: true
    } as unknown as RemoteBrowserEntry['raw']
  }
];

export function createOneDriveAdapterFixture(preset: OneDrivePreset): RemoteBrowserAdapter {
  const spaces: RemoteBrowserSpace[] = [
    { id: 'my-files', label: '我的文件', rootKey: 'root' },
    { id: 'shared-with-me', label: '与我共享', rootKey: 'shared' }
  ];
  const rootKey = preset === 'shared' ? 'shared' : 'root';
  const rootLabel = preset === 'shared' ? '与我共享' : '我的文件';

  const listFor = async (dirKey: string): Promise<RemoteBrowserEntry[]> => {
    if (preset === 'empty') return [];
    if (preset === 'error') throw new Error('无法连接 OneDrive，请检查网络或系统代理');
    if (dirKey === 'shared') return SHARED_ENTRIES;
    return MY_FILES_ENTRIES;
  };

  return {
    provider: 'onedrive' as RemoteBrowserAdapter['provider'],
    rootKey,
    rootLabel,
    defaultTitle: 'OneDrive',
    spaces,
    initialSpaceId: preset === 'shared' ? 'shared-with-me' : 'my-files',
    isAtRoot: dirKey => !dirKey || dirKey === 'root' || dirKey === 'shared',
    listSpaceRoot: spaceId => listFor(spaceId === 'shared-with-me' ? 'shared' : 'root'),
    searchRemote: async query => {
      if (preset === 'error') throw new Error('无法连接 OneDrive，请检查网络或系统代理');
      const keyword = query.trim().toLowerCase();
      return [...MY_FILES_ENTRIES, ...SHARED_ENTRIES]
        .filter(item => !item.directory && item.name.toLowerCase().includes(keyword));
    },
    breadcrumbs: trail => (trail.length ? trail : [{ key: rootKey, label: rootLabel }]),
    createClient: () => ({
      list: listFor,
      openBook: async () => {
        throw new Error('预览模式不打开书籍');
      },
      close: () => {}
    }),
    computeEntryId: async entry => `preview_onedrive_${entry.name}`,
    createPlaceholder: async entry => ({
      book: { id: `preview_onedrive_${entry.name}`, title: entry.name, remote: true, remoteShelf: true },
      source: { kind: 'onedrive', name: entry.name } as unknown as { kind: 'webdav'; name: string; root: string; href: string; username: string }
    }),
    errorMessage: err => (err instanceof Error ? err.message : '无法读取 OneDrive 目录')
  };
}
