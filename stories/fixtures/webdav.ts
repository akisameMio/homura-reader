/* ============================================================================
   HOMURA · Storybook WebDAV Fixtures
   ========================================================================== */

import type { RemoteBrowserAdapter, RemoteBrowserEntry } from '../../src/services/remoteBrowserAdapter.ts';
import type { DavEntry } from '../../src/services/webdavBooks.ts';

export type WebDavPreset = 'loading' | 'list' | 'empty' | 'error';

export const MOCK_DAV_ENTRIES: DavEntry[] = [
  { name: '日常漫画', href: 'https://dav.example.com/books/slice/', directory: true, size: null, etag: null },
  { name: '轻小说', href: 'https://dav.example.com/books/novels/', directory: true, size: null, etag: null },
  { name: 'mono - 話066-070.epub', href: 'https://dav.example.com/books/mono.epub', directory: false, size: 12_980_000, etag: '"e1"' },
  { name: '摇曳露营 第14卷.cbz', href: 'https://dav.example.com/books/yuru14.cbz', directory: false, size: 68_400_000, etag: '"e2"' },
  { name: '孤独摇滚！ 第06卷.pdf', href: 'https://dav.example.com/books/bocchi6.pdf', directory: false, size: 42_100_000, etag: '"e3"' },
  { name: '葬送的芙莉莲 第12卷.zip', href: 'https://dav.example.com/books/frieren12.zip', directory: false, size: 54_200_000, etag: '"e4"' },
  { name: '药屋少女的呢喃 第09卷.epub', href: 'https://dav.example.com/books/apothecary9.epub', directory: false, size: 4_850_000, etag: '"e5"' },
  { name: 'UltraLongFileNameWithoutSpacesForOverflowTesting_Volume_009_SpecialEdition.cbz', href: 'https://dav.example.com/books/long.cbz', directory: false, size: 81_300_000, etag: '"e6"' },
  { name: '旧格式样例.mobi', href: 'https://dav.example.com/books/legacy.mobi', directory: false, size: 3_120_000, etag: '"e7"' },
  { name: '阅读笔记.md', href: 'https://dav.example.com/books/notes.md', directory: false, size: 18_400, etag: '"e8"' },
  { name: '随笔集.txt', href: 'https://dav.example.com/books/essays.txt', directory: false, size: 192_000, etag: '"e9"' },
  { name: '番外合集.epub', href: 'https://dav.example.com/books/extra.epub', directory: false, size: 9_640_000, etag: '"e10"' }
];

function toBrowserEntries(entries: DavEntry[]): RemoteBrowserEntry[] {
  return entries.map(entry => ({
    key: entry.href,
    name: entry.name,
    directory: entry.directory,
    size: entry.size,
    lastModified: entry.lastModified ?? null,
    raw: entry
  }));
}

export function createWebDavAdapterFixture(preset: WebDavPreset): RemoteBrowserAdapter {
  const rootKey = 'https://dav.example.com/books/';
  return {
    provider: 'webdav',
    rootKey,
    rootLabel: '根目录',
    defaultTitle: '远程目录',
    isAtRoot: dirKey => !dirKey || dirKey === rootKey,
    breadcrumbs: trail => (trail.length ? trail : [{ key: rootKey, label: '根目录' }]),
    createClient: () => ({
      list: async () => {
        if (preset === 'loading') return new Promise(() => {});
        if (preset === 'empty') return [];
        if (preset === 'error') throw new Error('无法连接 WebDAV，请检查网络、地址和浏览器跨域配置');
        return toBrowserEntries(MOCK_DAV_ENTRIES);
      },
      openBook: async () => {
        throw new Error('预览模式不打开书籍');
      },
      close: () => {}
    }),
    computeEntryId: async entry => `preview_${entry.name}`,
    createPlaceholder: async entry => ({
      book: { id: `preview_${entry.name}`, title: entry.name, remote: true, remoteShelf: true },
      source: { kind: 'webdav', name: entry.name }
    }),
    errorMessage: err => (err instanceof Error ? err.message : '无法读取远程目录')
  };
}
