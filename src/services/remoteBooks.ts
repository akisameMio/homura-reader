/* ============================================================================
   HOMURA · 远程书籍会话
   ----------------------------------------------------------------------------
   在线阅读创建内存中的 Book；云端书架仅保存引用与封面，原文件不入本地存档。
   关闭阅读器后中止网络并释放远程会话与位图。
   ========================================================================== */
import type { Book, BookMetadata, BookSource, Collection, RangeSource } from '../types.ts';
import { parseRangeBook } from './bookSourceOpen.ts';
import { assignImportedFolders, availableCollectionName, type ImportFolder } from './collections.ts';
import { NATIVE_MOBI_MAX_BYTES } from './mobi.ts';
import { decodeSafePathSegments, scopedDavUrl, type DavEntry, WebDavBooksClient } from './webdavBooks.ts';
import { GDriveBooksClient, gdriveEffectiveFileId, type GDriveEntry } from './gdriveBooks.ts';
import { OneDriveBooksClient, type OneDriveEntry } from './onedriveBooks.ts';
import { parseTxtFile, parseMarkdownFile } from './parsers.ts';
import { isAndroid } from './platform.ts';
import {
  gdriveBookId,
  makeGDriveBookSource,
  makeOneDriveBookSource,
  makeRemoteBookSource,
  normalizeGDriveBookSource,
  normalizeOneDriveBookSource,
  normalizeRemoteBookSource,
  onedriveBookId,
  remoteBookId,
  resolveGDriveAccount,
  resolveOneDriveAccount,
  resolveRemoteBookConfig,
  type GDriveBookSource,
  type OneDriveBookSource,
  type RemoteBookSource
} from './remoteBookSource.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import { renderPdfCoverBlob } from './pdf.ts';
import { releaseReadingResources } from './readingSession.ts';
import { HomuraStore } from './storage.ts';
import { normalizeWebDavUrl, type WebDavConfig } from './webdav.ts';

export const REMOTE_TEXT_CHUNK_BYTES = 2 * 1024 * 1024;
export const REMOTE_TEXT_MAX_BYTES_DESKTOP = 128 * 1024 * 1024;
export const REMOTE_TEXT_MAX_BYTES_ANDROID = 64 * 1024 * 1024;
const REMOTE_TEXT_CHUNK_CONCURRENCY = 2;

export function remoteTextMaxBytes(android = isAndroid): number {
  return android ? REMOTE_TEXT_MAX_BYTES_ANDROID : REMOTE_TEXT_MAX_BYTES_DESKTOP;
}

// 按有界分片读取远端连续字节，兼容 8 MiB 单次 Range 限制并逐片写入持久化分块缓存。
export async function readRemoteBytesChunked(
  source: RangeSource,
  options: { chunkBytes?: number; concurrency?: number; signal?: AbortSignal } = {}
): Promise<Uint8Array[]> {
  const chunkBytes = Math.max(1, Math.min(options.chunkBytes ?? REMOTE_TEXT_CHUNK_BYTES, 8 * 1024 * 1024));
  const total = source.size;
  if (!Number.isSafeInteger(total) || total < 1) throw new Error('远程书籍大小无效');
  const count = Math.ceil(total / chunkBytes);
  const chunks = new Array<Uint8Array>(count);
  const workers = Math.min(Math.max(1, options.concurrency ?? REMOTE_TEXT_CHUNK_CONCURRENCY), count);
  let nextIndex = 0;
  let firstError: unknown = null;

  async function worker() {
    while (!firstError) {
      if (options.signal?.aborted || source.closed) {
        if (!firstError) firstError = new DOMException('阅读已取消', 'AbortError');
        return;
      }
      const index = nextIndex++;
      if (index >= count) return;
      const start = index * chunkBytes;
      const end = Math.min(total, start + chunkBytes);
      try {
        const part = await source.read(start, end);
        if (part.byteLength !== end - start) {
          throw new Error('远端分片读取不完整，请重试');
        }
        chunks[index] = part;
      } catch (err) {
        if (!firstError) firstError = err;
        return;
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  if (firstError) throw firstError;
  if (options.signal?.aborted || source.closed) throw new DOMException('阅读已取消', 'AbortError');
  return chunks;
}

export function canReadRemote(entry: { directory: boolean; name: string }) {
  return !entry.directory && /\.(epub|cbz|zip|pdf|txt|md|mobi|prc|azw|azw3|kf8)$/i.test(entry.name);
}

export async function openRemoteBook(client: WebDavBooksClient, entry: DavEntry, username: string, onError?: (message: string) => void, signal?: AbortSignal, metadataOnly = false): Promise<Book> {
  let book: Book | null = null;
  let closed = false;
  const closeClient = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', closeClient);
    client.close();
  };
  signal?.addEventListener('abort', closeClient, { once: true });
  try {
    if (signal?.aborted) throw new DOMException('阅读已取消', 'AbortError');
    const sourceRef = makeRemoteBookSource({ url: client.root, username, password: '' }, entry);
    const id = await remoteBookId(sourceRef);
    if (!canReadRemote(entry)) throw new Error('此格式暂不支持远程阅读');
    const isText = /\.(txt|md)$/i.test(entry.name);
    const isMobi = /\.(mobi|prc|azw|azw3|kf8)$/i.test(entry.name);
    if (isMobi && typeof entry.size === 'number' && entry.size > NATIVE_MOBI_MAX_BYTES) {
      throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
    }
    const original = await client.open(entry, { cacheBookId: id });
    const source: typeof original = {
      size: original.size,
      get closed() { return original.closed; },
      async read(start, end) {
        try { return await original.read(start, end); } catch (error) {
          if (!original.closed) onError?.(error instanceof Error ? error.message : '无法读取远程目录');
          throw error;
        }
      }
    };
    if (isText) {
      // 文本格式按 2 MiB 分片读取并复用持久化分块缓存，打破单次 8 MiB 限制且不落盘整本原文件。
      const maxBytes = remoteTextMaxBytes();
      if (source.size > maxBytes) {
        throw new Error(maxBytes === REMOTE_TEXT_MAX_BYTES_ANDROID ? '远程文本超过 64 MiB 上限' : '远程文本超过 128 MiB 上限');
      }
      if (metadataOnly) {
        // TXT / Markdown 无内嵌封面，元信息探测无需下载整本正文。
        return {
          id,
          type: 'novel',
          format: /\.md$/i.test(entry.name) ? 'markdown' : 'txt',
          title: titleFromRemoteName(entry.name),
          cover: null,
          coverBlob: null,
          remote: true,
          remoteDispose: closeClient
        };
      }
      const chunks = await readRemoteBytesChunked(source, { signal });
      const file = new File(chunks as BlobPart[], entry.name);
      book = await (/\.md$/i.test(entry.name) ? parseMarkdownFile(file) : parseTxtFile(file)) as Book | null;
    } else {
      if (isMobi && source.size > NATIVE_MOBI_MAX_BYTES) {
        throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
      }
      book = await parseRangeBook(source, entry.name, id, {
        metadataOnly,
        signal,
        skipCover: true,
        pdfChunkSize: 128 * 1024
      });
    }
    if (!book) throw new Error('无法解析远程书籍');
    book.id = id;
    book.remote = true;
    book.remoteDispose = closeClient;
    return book;
  } catch (error) {
    closeClient();
    throw error;
  }
}

// 入架时只保留轻量书目和封面缩略图，解析会话在返回前释放。
export async function prepareRemoteShelfBook(client: WebDavBooksClient, entry: DavEntry, username: string): Promise<{ book: BookMetadata; source: RemoteBookSource }> {
  let parsed: Book | null = null;
  try {
    const source = makeRemoteBookSource({ url: client.root, username, password: '' }, entry);
    parsed = await openRemoteBook(client, entry, username, undefined, undefined, true);
    let cover = parsed.coverBlob;
    if (!cover && parsed.format === 'pdf') cover = await renderPdfCoverBlob(parsed.pdfDoc as Parameters<typeof renderPdfCoverBlob>[0]);
    if (!cover && parsed.type === 'manga') {
      const first = parsed.pageItems?.[0] as { zipEntry?: { async(type: 'blob'): Promise<Blob> } } | undefined;
      cover = await first?.zipEntry?.async('blob');
    }
    const coverBlob = cover ? await createCoverThumbnail(cover) : null;
    return {
      source,
      book: {
        id: parsed.id, type: parsed.type, format: parsed.format, title: parsed.title,
        author: parsed.author,
        pageCount: parsed.pageCount, remote: true, remoteShelf: true, restored: true,
        coverBlob, cover: coverBlob ? URL.createObjectURL(coverBlob) : null
      }
    };
  } finally {
    if (parsed) await releaseReadingResources(parsed);
    else client.close();
  }
}

function inferRemoteFormat(name: string): { type: 'manga' | 'epub' | 'novel'; format: string } {
  if (/\.pdf$/i.test(name)) return { type: 'manga', format: 'pdf' };
  if (/\.(cbz|zip)$/i.test(name)) return { type: 'manga', format: 'cbz' };
  if (/\.(azw3|kf8)$/i.test(name)) return { type: 'novel', format: 'azw3' };
  if (/\.(mobi|prc|azw)$/i.test(name)) return { type: 'novel', format: 'mobi' };
  if (/\.md$/i.test(name)) return { type: 'novel', format: 'markdown' };
  if (/\.txt$/i.test(name)) return { type: 'novel', format: 'txt' };
  return { type: 'epub', format: 'epub' };
}

function titleFromRemoteName(name: string) {
  return name.replace(/(?:\.kepub\.epub|\.(?:epub|cbz|zip|pdf|txt|md|mobi|prc|azw|azw3|kf8))$/i, '') || name;
}

// 零额外网络请求：仅凭目录 PROPFIND 结果构造可立即入架的云端占位元数据，封面与完整信息在可视区或开书时按需补齐。
export async function makeRemoteShelfPlaceholder(
  config: Pick<WebDavConfig, 'url' | 'username'>,
  entry: DavEntry
): Promise<{ book: BookMetadata; source: RemoteBookSource }> {
  const source = makeRemoteBookSource({ url: config.url, username: config.username, password: '' }, entry);
  const id = await remoteBookId(source);
  const { type, format } = inferRemoteFormat(entry.name);
  return {
    source,
    book: {
      id,
      type,
      format,
      title: titleFromRemoteName(entry.name),
      remote: true,
      remoteShelf: true,
      restored: true,
      hasCover: false,
      cover: null,
      coverBlob: null
    }
  };
}

export async function scanRemoteLibraryEntries(
  client: WebDavBooksClient,
  { maxDepth = 4, maxEntries = 500, maxDirectories = 128 } = {}
) {
  const found: DavEntry[] = [];
  const seen = new Set([client.root]);
  const queue: Array<{ href: string; depth: number }> = [{ href: client.root, depth: 0 }];
  let limited = false;
  for (const current of queue) {
    const entries = await client.list(current.href);
    for (const entry of entries) {
      if (seen.has(entry.href)) continue;
      if (entry.directory) {
        if (current.depth >= maxDepth || queue.length >= maxDirectories) {
          limited = true;
          continue;
        }
        seen.add(entry.href);
        queue.push({ href: entry.href, depth: current.depth + 1 });
      } else if (canReadRemote(entry)) {
        if (found.length >= maxEntries) return { entries: found, limited: true };
        seen.add(entry.href);
        found.push(entry);
      }
    }
  }
  return { entries: found, limited };
}

export interface RemoteFolderPlan {
  sourceKey: string;
  legacyRootId: string;
  legacyRootKey: string;
  rootBookIds: string[];
  folders: ImportFolder[];
  booksByPath: Map<string, string[]>;
  folderIds: Map<string, string>;
}

function sanitizeFolderTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 70);
  return cleaned || fallback;
}

export function remoteFolderSourceKey(root: string, username: string): string {
  return JSON.stringify(['webdav', normalizeWebDavUrl(root, true), username]);
}

export async function remoteFolderCollectionId(root: string, username: string, folderPath: string): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify([
    'webdav_collection',
    normalizeWebDavUrl(root, true),
    username,
    folderPath
  ]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return 'webdav_col_' + hex.slice(0, 32);
}

export function isLegacyRemoteRootCollection(item: Collection, legacyRootId: string, legacyRootKey: string): boolean {
  return item.id === legacyRootId || item.importFolderKey === legacyRootKey;
}

export function isManagedRemoteSubCollection(item: Collection, sourceKey: string): boolean {
  if (!item.importFolderKey) return false;
  try {
    const parsed = JSON.parse(item.importFolderKey);
    return Array.isArray(parsed)
      && parsed.length === 2
      && parsed[0] === sourceKey
      && typeof parsed[1] === 'string'
      && parsed[1].startsWith('/')
      && parsed[1] !== '/';
  } catch {
    return false;
  }
}

export async function hasLegacyRemoteRootCollection(collections: Collection[], root: string, username: string): Promise<boolean> {
  if (!root || !collections.length) return false;
  const normalizedRoot = normalizeWebDavUrl(root, true);
  const legacyRootKey = JSON.stringify([remoteFolderSourceKey(normalizedRoot, username), '/']);
  if (collections.some(item => item.importFolderKey === legacyRootKey)) return true;
  const legacyRootId = await remoteFolderCollectionId(normalizedRoot, username, '/');
  return collections.some(item => item.id === legacyRootId);
}

// 同步目标目录对应书架首页（直属书籍平铺）；仅将目标目录内的子目录映射为顶级与嵌套合集。
// 子目录路径保留 `/子目录` 前缀以无缝复用旧版确定性 ID 与跨设备同步记录。
export async function planRemoteFolderCollections(
  root: string,
  username: string,
  entries: ReadonlyArray<{ id: string; href: string }>
): Promise<RemoteFolderPlan> {
  const normalizedRoot = normalizeWebDavUrl(root, true);
  const rootSegments = decodeSafePathSegments(new URL(normalizedRoot).pathname);
  const sourceKey = remoteFolderSourceKey(normalizedRoot, username);
  const legacyRootId = await remoteFolderCollectionId(normalizedRoot, username, '/');
  const legacyRootKey = JSON.stringify([sourceKey, '/']);
  const rootBookIds: string[] = [];
  const rootBookSet = new Set<string>();
  const foldersMap = new Map<string, ImportFolder>();
  const booksByPath = new Map<string, string[]>();

  for (const entry of entries) {
    if (!entry.id) continue;
    let scopedHref: string;
    let hrefSegments: string[];
    try {
      scopedHref = scopedDavUrl(normalizedRoot, entry.href);
      hrefSegments = decodeSafePathSegments(new URL(scopedHref).pathname);
    } catch {
      continue;
    }
    if (hrefSegments.length <= rootSegments.length) continue;
    const relativeDirs = hrefSegments.slice(rootSegments.length, -1);

    if (relativeDirs.length === 0) {
      if (!rootBookSet.has(entry.id)) {
        rootBookSet.add(entry.id);
        rootBookIds.push(entry.id);
      }
      continue;
    }

    let parentPath = '';
    let currentPath = '';
    for (let i = 0; i < relativeDirs.length; i++) {
      const segment = relativeDirs[i];
      const dirTitle = sanitizeFolderTitle(segment, '未命名目录');
      const nextPath = currentPath ? `${currentPath}/${segment}` : `/${segment}`;
      if (!foldersMap.has(nextPath)) {
        foldersMap.set(nextPath, {
          path: nextPath,
          parentPath,
          title: dirTitle,
          depth: i,
          bookCount: 0
        });
      }
      parentPath = nextPath;
      currentPath = nextPath;
    }

    const folder = foldersMap.get(currentPath)!;
    folder.bookCount++;
    const ids = booksByPath.get(currentPath) ?? [];
    if (!booksByPath.has(currentPath)) booksByPath.set(currentPath, ids);
    if (!ids.includes(entry.id)) ids.push(entry.id);
  }

  // 按深度与父子顺序排列，确保父合集始终先于子合集创建。
  const children = new Map<string, ImportFolder[]>();
  for (const folder of foldersMap.values()) {
    const siblings = children.get(folder.parentPath) ?? [];
    siblings.push(folder);
    children.set(folder.parentPath, siblings);
  }
  const ordered: ImportFolder[] = [];
  const stack = [...(children.get('') ?? [])].reverse();
  while (stack.length) {
    const folder = stack.pop()!;
    ordered.push(folder);
    const sub = children.get(folder.path);
    if (sub) {
      for (let i = sub.length - 1; i >= 0; i--) stack.push(sub[i]);
    }
  }

  const folderIds = new Map<string, string>();
  for (const folder of ordered) {
    folderIds.set(folder.path, await remoteFolderCollectionId(normalizedRoot, username, folder.path));
  }

  return { sourceKey, legacyRootId, legacyRootKey, rootBookIds, folders: ordered, booksByPath, folderIds };
}

function collectionsStructurallyEqual(left: Collection[], right: Collection[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const a = left[i];
    const b = right[i];
    if (a.id !== b.id || a.title !== b.title || a.parentId !== b.parentId
      || a.importFolderKey !== b.importFolderKey || a.bookIds.length !== b.bookIds.length) {
      return false;
    }
    for (let j = 0; j < a.bookIds.length; j++) {
      if (a.bookIds[j] !== b.bookIds[j]) return false;
    }
  }
  return true;
}

// 将远程书籍按子目录层级归入合集，并无感解包旧版 WebDAV 根合集；
// 尊重用户已手动移入其他自定义合集的归属及旧根合集内手动保留的本地内容，无变化时不触发冗余写盘。
export function organizeRemoteBooksCollections(
  current: Collection[],
  plan: RemoteFolderPlan,
  createdAt = Date.now()
): { collections: Collection[]; changed: boolean } {
  const legacyRootIds = new Set(
    current
      .filter(item => isLegacyRemoteRootCollection(item, plan.legacyRootId, plan.legacyRootKey))
      .map(item => item.id)
  );
  const managedKeys = new Set(plan.folders.map(folder => JSON.stringify([plan.sourceKey, folder.path])));
  const managedIds = new Set(plan.folderIds.values());
  const currentOwner = new Map<string, Collection>();
  for (const item of current) {
    for (const bookId of item.bookIds) {
      if (!currentOwner.has(bookId)) currentOwner.set(bookId, item);
    }
  }

  const filteredBooksByPath = new Map<string, string[]>();
  for (const [folderPath, ids] of plan.booksByPath) {
    const eligible = ids.filter(id => {
      const owner = currentOwner.get(id);
      if (!owner) return true;
      return managedIds.has(owner.id)
        || legacyRootIds.has(owner.id)
        || (!!owner.importFolderKey && managedKeys.has(owner.importFolderKey));
    });
    if (eligible.length) filteredBooksByPath.set(folderPath, eligible);
  }
  if (!filteredBooksByPath.size && !legacyRootIds.size) {
    return { collections: current, changed: false };
  }

  let next = filteredBooksByPath.size
    ? assignImportedFolders(
      current,
      plan.folders,
      filteredBooksByPath,
      plan.sourceKey,
      createdAt,
      folder => plan.folderIds.get(folder.path)!,
      { matchById: true }
    )
    : current.map(item => ({ ...item, bookIds: [...item.bookIds] }));

  if (legacyRootIds.size) {
    const rootBookSet = new Set(plan.rootBookIds);
    // 先释放旧根合集中直属目标目录的远程书籍回书架首页，保留其他手动放入的本地书籍。
    if (rootBookSet.size) {
      next = next.map(item => legacyRootIds.has(item.id)
        ? { ...item, bookIds: item.bookIds.filter(id => !rootBookSet.has(id)) }
        : item);
    }

    // 提升仍挂在旧根合集下的同连接受管子合集至顶层，并在重名时自动避让；保留用户手动新建的普通子合集。
    const topLevelSiblings = next.filter(item => !item.parentId && !legacyRootIds.has(item.id));
    next = next.map(item => {
      if (!item.parentId || !legacyRootIds.has(item.parentId)) return item;
      if (!managedIds.has(item.id) && !isManagedRemoteSubCollection(item, plan.sourceKey)) return item;
      const { parentId: _parentId, ...rest } = item;
      const title = availableCollectionName(item.title, topLevelSiblings, undefined);
      const promoted: Collection = { ...rest, title };
      topLevelSiblings.push(promoted);
      return promoted;
    });

    // 仅当旧根合集彻底为空（无剩余书籍且无剩余子合集）时删除壳子。
    const parentIdsInUse = new Set<string>();
    for (const item of next) {
      if (item.parentId) parentIdsInUse.add(item.parentId);
    }
    next = next.filter(item => !(
      legacyRootIds.has(item.id)
      && item.bookIds.length === 0
      && !parentIdsInUse.has(item.id)
    ));
  }

  return {
    collections: next,
    changed: !collectionsStructurallyEqual(current, next)
  };
}

export async function fetchRemoteBookCover(id: string): Promise<{ coverBlob: Blob | null; meta: Partial<BookMetadata> } | null> {
  const rawSource = await HomuraStore.getSource(id).catch(() => null) as BookSource | null;
  if (!rawSource) return null;
  if (rawSource.kind === 'gdrive') {
    const source = normalizeGDriveBookSource(rawSource);
    const { accountSub } = await resolveGDriveAccount(source);
    const client = new GDriveBooksClient();
    try {
      const prepared = await prepareGDriveShelfBook(client, {
        id: source.fileId,
        name: source.name,
        directory: false,
        size: source.size ?? null
      }, accountSub, { rootFolderId: source.rootFolderId, folderPath: source.folderPath });
      if (prepared.book.cover?.startsWith('blob:')) URL.revokeObjectURL(prepared.book.cover);
      const coverBlob = prepared.book.coverBlob ?? null;
      const patch: Partial<BookMetadata> = {
        type: prepared.book.type,
        format: prepared.book.format,
        title: prepared.book.title,
        author: prepared.book.author,
        pageCount: prepared.book.pageCount,
        ...(coverBlob ? { coverBlob, hasCover: true } : { hasCover: false })
      };
      return { coverBlob, meta: patch };
    } finally {
      client.close();
    }
  }
  if (rawSource.kind === 'onedrive') {
    const source = normalizeOneDriveBookSource(rawSource);
    const { accountId } = await resolveOneDriveAccount(source);
    const client = new OneDriveBooksClient();
    try {
      const prepared = await prepareOneDriveShelfBook(client, {
        id: source.itemId,
        driveId: source.driveId,
        name: source.name,
        directory: false,
        size: source.size ?? null,
        lastModified: null,
        etag: null,
        ctag: null,
        hash: null,
        isRemoteItem: false
      }, accountId, {
        rootFolderId: source.rootFolderId,
        rootFolderDriveId: source.rootFolderDriveId,
        folderPath: source.folderPath
      });
      if (prepared.book.cover?.startsWith('blob:')) URL.revokeObjectURL(prepared.book.cover);
      const coverBlob = prepared.book.coverBlob ?? null;
      const patch: Partial<BookMetadata> = {
        type: prepared.book.type,
        format: prepared.book.format,
        title: prepared.book.title,
        author: prepared.book.author,
        pageCount: prepared.book.pageCount,
        ...(coverBlob ? { coverBlob, hasCover: true } : { hasCover: false })
      };
      return { coverBlob, meta: patch };
    } finally {
      client.close();
    }
  }
  if (rawSource.kind !== 'webdav') return null;
  const source = normalizeRemoteBookSource(rawSource);
  const config = await resolveRemoteBookConfig(source);
  const client = new WebDavBooksClient(config);
  try {
    const prepared = await prepareRemoteShelfBook(client, {
      href: source.href,
      name: source.name,
      directory: false,
      size: source.size ?? null,
      etag: null
    }, config.username);
    if (prepared.book.cover?.startsWith('blob:')) URL.revokeObjectURL(prepared.book.cover);
    const coverBlob = prepared.book.coverBlob ?? null;
    const patch: Partial<BookMetadata> = {
      type: prepared.book.type,
      format: prepared.book.format,
      title: prepared.book.title,
      author: prepared.book.author,
      pageCount: prepared.book.pageCount,
      ...(coverBlob ? { coverBlob, hasCover: true } : { hasCover: false })
    };
    return { coverBlob, meta: patch };
  } finally {
    client.close();
  }
}

export async function openGDriveBook(
  client: GDriveBooksClient,
  entry: GDriveEntry,
  accountSub: string,
  onError?: (message: string) => void,
  signal?: AbortSignal,
  metadataOnly = false
): Promise<Book> {
  let book: Book | null = null;
  let closed = false;
  const closeClient = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', closeClient);
    client.close();
  };
  signal?.addEventListener('abort', closeClient, { once: true });
  try {
    if (signal?.aborted) throw new DOMException('阅读已取消', 'AbortError');
    const sourceRef = makeGDriveBookSource(accountSub, entry);
    const id = await gdriveBookId(sourceRef);
    if (!canReadRemote(entry)) throw new Error('此格式暂不支持远程阅读');
    const isText = /\.(txt|md)$/i.test(entry.name);
    const isMobi = /\.(mobi|prc|azw|azw3|kf8)$/i.test(entry.name);
    if (isMobi && typeof entry.size === 'number' && entry.size > NATIVE_MOBI_MAX_BYTES) {
      throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
    }
    const original = await client.open(entry, { cacheBookId: id });
    const source: typeof original = {
      size: original.size,
      get closed() { return original.closed; },
      async read(start, end) {
        try { return await original.read(start, end); } catch (error) {
          if (!original.closed) onError?.(error instanceof Error ? error.message : '无法读取 Google Drive');
          throw error;
        }
      }
    };
    if (isText) {
      const maxBytes = remoteTextMaxBytes();
      if (source.size > maxBytes) {
        throw new Error(maxBytes === REMOTE_TEXT_MAX_BYTES_ANDROID ? '远程文本超过 64 MiB 上限' : '远程文本超过 128 MiB 上限');
      }
      if (metadataOnly) {
        return {
          id,
          type: 'novel',
          format: /\.md$/i.test(entry.name) ? 'markdown' : 'txt',
          title: titleFromRemoteName(entry.name),
          cover: null,
          coverBlob: null,
          remote: true,
          remoteDispose: closeClient
        };
      }
      const chunks = await readRemoteBytesChunked(source, { signal });
      const file = new File(chunks as BlobPart[], entry.name);
      book = await (/\.md$/i.test(entry.name) ? parseMarkdownFile(file) : parseTxtFile(file)) as Book | null;
    } else {
      if (isMobi && source.size > NATIVE_MOBI_MAX_BYTES) {
        throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
      }
      book = await parseRangeBook(source, entry.name, id, {
        metadataOnly,
        signal,
        skipCover: true,
        pdfChunkSize: 128 * 1024
      });
    }
    if (!book) throw new Error('无法解析远程书籍');
    book.id = id;
    book.remote = true;
    book.remoteDispose = closeClient;
    return book;
  } catch (error) {
    closeClient();
    throw error;
  }
}

export async function prepareGDriveShelfBook(
  client: GDriveBooksClient,
  entry: GDriveEntry,
  accountSub: string,
  options: { rootFolderId?: string | null; folderPath?: string | null } = {}
): Promise<{ book: BookMetadata; source: GDriveBookSource }> {
  let parsed: Book | null = null;
  try {
    const source = makeGDriveBookSource(accountSub, entry, options);
    parsed = await openGDriveBook(client, entry, accountSub, undefined, undefined, true);
    let cover = parsed.coverBlob;
    if (!cover && parsed.format === 'pdf') cover = await renderPdfCoverBlob(parsed.pdfDoc as Parameters<typeof renderPdfCoverBlob>[0]);
    if (!cover && parsed.type === 'manga') {
      const first = parsed.pageItems?.[0] as { zipEntry?: { async(type: 'blob'): Promise<Blob> } } | undefined;
      cover = await first?.zipEntry?.async('blob');
    }
    const coverBlob = cover ? await createCoverThumbnail(cover) : null;
    return {
      source,
      book: {
        id: parsed.id,
        type: parsed.type,
        format: parsed.format,
        title: parsed.title,
        author: parsed.author,
        pageCount: parsed.pageCount,
        remote: true,
        remoteShelf: true,
        restored: true,
        coverBlob,
        cover: coverBlob ? URL.createObjectURL(coverBlob) : null
      }
    };
  } finally {
    if (parsed) await releaseReadingResources(parsed);
    else client.close();
  }
}

export async function makeGDriveShelfPlaceholder(
  accountSub: string,
  entry: GDriveEntry,
  options: { rootFolderId?: string | null; folderPath?: string | null } = {}
): Promise<{ book: BookMetadata; source: GDriveBookSource }> {
  const source = makeGDriveBookSource(accountSub, entry, options);
  const id = await gdriveBookId(source);
  const { type, format } = inferRemoteFormat(entry.name);
  return {
    source,
    book: {
      id,
      type,
      format,
      title: titleFromRemoteName(entry.name),
      remote: true,
      remoteShelf: true,
      restored: true,
      hasCover: false,
      cover: null,
      coverBlob: null
    }
  };
}

export interface ScannedGDriveEntry {
  entry: GDriveEntry;
  folderPath: string;
}

export async function scanGDriveLibraryEntries(
  client: GDriveBooksClient,
  rootFolderId = 'root',
  { maxDepth = 4, maxEntries = 500, maxDirectories = 128 } = {}
): Promise<{ entries: ScannedGDriveEntry[]; limited: boolean }> {
  const found: ScannedGDriveEntry[] = [];
  const seenFolders = new Set<string>([rootFolderId]);
  const seenFiles = new Set<string>();
  const queue: Array<{ folderId: string; depth: number; path: string }> = [
    { folderId: rootFolderId, depth: 0, path: '' }
  ];
  let limited = false;
  for (const current of queue) {
    const entries = await client.list(current.folderId);
    for (const entry of entries) {
      if (entry.directory) {
        const targetFolderId = gdriveEffectiveFileId(entry);
        // 用真实目录 ID 去重，防止快捷方式成环导致无限 BFS。
        if (seenFolders.has(targetFolderId)) continue;
        if (current.depth >= maxDepth || queue.length >= maxDirectories) {
          limited = true;
          continue;
        }
        seenFolders.add(targetFolderId);
        const dirName = sanitizeFolderTitle(entry.name, '未命名目录');
        const nextPath = current.path ? `${current.path}/${dirName}` : `/${dirName}`;
        queue.push({ folderId: targetFolderId, depth: current.depth + 1, path: nextPath });
      } else if (canReadRemote(entry)) {
        const fileId = gdriveEffectiveFileId(entry);
        if (seenFiles.has(fileId)) continue;
        if (found.length >= maxEntries) return { entries: found, limited: true };
        seenFiles.add(fileId);
        found.push({ entry, folderPath: current.path });
      }
    }
  }
  return { entries: found, limited };
}

export function gdriveFolderSourceKey(accountSub: string, rootFolderId = 'root'): string {
  return JSON.stringify(['gdrive', accountSub, rootFolderId || 'root']);
}

export async function gdriveFolderCollectionId(accountSub: string, rootFolderId: string, folderPath: string): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify([
    'gdrive_collection',
    accountSub,
    rootFolderId || 'root',
    folderPath
  ]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return 'gdrive_col_' + hex.slice(0, 32);
}

export async function planGDriveFolderCollections(
  accountSub: string,
  rootFolderId: string,
  entries: ReadonlyArray<{ id: string; folderPath?: string }>
): Promise<RemoteFolderPlan> {
  const normalizedRoot = rootFolderId || 'root';
  const sourceKey = gdriveFolderSourceKey(accountSub, normalizedRoot);
  const legacyRootId = await gdriveFolderCollectionId(accountSub, normalizedRoot, '/');
  const legacyRootKey = JSON.stringify([sourceKey, '/']);
  const rootBookIds: string[] = [];
  const rootBookSet = new Set<string>();
  const foldersMap = new Map<string, ImportFolder>();
  const booksByPath = new Map<string, string[]>();

  for (const entry of entries) {
    if (!entry.id) continue;
    const rawPath = (entry.folderPath || '').trim();
    const parts = rawPath.split('/').filter(Boolean);
    if (!parts.length) {
      if (!rootBookSet.has(entry.id)) {
        rootBookSet.add(entry.id);
        rootBookIds.push(entry.id);
      }
      continue;
    }

    let parentPath = '';
    let currentPath = '';
    for (let i = 0; i < parts.length; i++) {
      const segment = parts[i];
      const dirTitle = sanitizeFolderTitle(segment, '未命名目录');
      const nextPath = currentPath ? `${currentPath}/${segment}` : `/${segment}`;
      if (!foldersMap.has(nextPath)) {
        foldersMap.set(nextPath, {
          path: nextPath,
          parentPath,
          title: dirTitle,
          depth: i,
          bookCount: 0
        });
      }
      parentPath = nextPath;
      currentPath = nextPath;
    }

    const folder = foldersMap.get(currentPath)!;
    folder.bookCount++;
    const ids = booksByPath.get(currentPath) ?? [];
    if (!booksByPath.has(currentPath)) booksByPath.set(currentPath, ids);
    if (!ids.includes(entry.id)) ids.push(entry.id);
  }

  const children = new Map<string, ImportFolder[]>();
  for (const folder of foldersMap.values()) {
    const siblings = children.get(folder.parentPath) ?? [];
    siblings.push(folder);
    children.set(folder.parentPath, siblings);
  }
  const ordered: ImportFolder[] = [];
  const stack = [...(children.get('') ?? [])].reverse();
  while (stack.length) {
    const folder = stack.pop()!;
    ordered.push(folder);
    const sub = children.get(folder.path);
    if (sub) {
      for (let i = sub.length - 1; i >= 0; i--) stack.push(sub[i]);
    }
  }

  const folderIds = new Map<string, string>();
  for (const folder of ordered) {
    folderIds.set(folder.path, await gdriveFolderCollectionId(accountSub, normalizedRoot, folder.path));
  }

  return { sourceKey, legacyRootId, legacyRootKey, rootBookIds, folders: ordered, booksByPath, folderIds };
}

export async function openOneDriveBook(
  client: OneDriveBooksClient,
  entry: OneDriveEntry,
  accountId: string,
  onError?: (message: string) => void,
  signal?: AbortSignal,
  metadataOnly = false
): Promise<Book> {
  let book: Book | null = null;
  let closed = false;
  const closeClient = () => {
    if (closed) return;
    closed = true;
    signal?.removeEventListener('abort', closeClient);
    client.close();
  };
  signal?.addEventListener('abort', closeClient, { once: true });
  try {
    if (signal?.aborted) throw new DOMException('阅读已取消', 'AbortError');
    const sourceRef = makeOneDriveBookSource(accountId, entry);
    const id = await onedriveBookId(sourceRef);
    if (!canReadRemote(entry)) throw new Error('此格式暂不支持远程阅读');
    const isText = /\.(txt|md)$/i.test(entry.name);
    const isMobi = /\.(mobi|prc|azw|azw3|kf8)$/i.test(entry.name);
    if (isMobi && typeof entry.size === 'number' && entry.size > NATIVE_MOBI_MAX_BYTES) {
      throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
    }
    const original = await client.open(entry, { cacheBookId: id });
    const source: typeof original = {
      size: original.size,
      get closed() { return original.closed; },
      async read(start, end) {
        try { return await original.read(start, end); } catch (error) {
          if (!original.closed) onError?.(error instanceof Error ? error.message : '无法读取 OneDrive');
          throw error;
        }
      }
    };
    if (isText) {
      const maxBytes = remoteTextMaxBytes();
      if (source.size > maxBytes) {
        throw new Error(maxBytes === REMOTE_TEXT_MAX_BYTES_ANDROID ? '远程文本超过 64 MiB 上限' : '远程文本超过 128 MiB 上限');
      }
      if (metadataOnly) {
        return {
          id,
          type: 'novel',
          format: /\.md$/i.test(entry.name) ? 'markdown' : 'txt',
          title: titleFromRemoteName(entry.name),
          cover: null,
          coverBlob: null,
          remote: true,
          remoteDispose: closeClient
        };
      }
      const chunks = await readRemoteBytesChunked(source, { signal });
      const file = new File(chunks as BlobPart[], entry.name);
      book = await (/\.md$/i.test(entry.name) ? parseMarkdownFile(file) : parseTxtFile(file)) as Book | null;
    } else {
      if (isMobi && source.size > NATIVE_MOBI_MAX_BYTES) {
        throw new Error('远程 MOBI/AZW3 文件过大，请先离线下载到本地后再阅读');
      }
      book = await parseRangeBook(source, entry.name, id, {
        metadataOnly,
        signal,
        skipCover: true,
        pdfChunkSize: 128 * 1024
      });
    }
    if (!book) throw new Error('无法解析远程书籍');
    book.id = id;
    book.remote = true;
    book.remoteDispose = closeClient;
    return book;
  } catch (error) {
    closeClient();
    throw error;
  }
}

export async function prepareOneDriveShelfBook(
  client: OneDriveBooksClient,
  entry: OneDriveEntry,
  accountId: string,
  options: { rootFolderId?: string | null; rootFolderDriveId?: string | null; folderPath?: string | null } = {}
): Promise<{ book: BookMetadata; source: OneDriveBookSource }> {
  let parsed: Book | null = null;
  try {
    const source = makeOneDriveBookSource(accountId, entry, options);
    parsed = await openOneDriveBook(client, entry, accountId, undefined, undefined, true);
    let cover = parsed.coverBlob;
    if (!cover && parsed.format === 'pdf') cover = await renderPdfCoverBlob(parsed.pdfDoc as Parameters<typeof renderPdfCoverBlob>[0]);
    if (!cover && parsed.type === 'manga') {
      const first = parsed.pageItems?.[0] as { zipEntry?: { async(type: 'blob'): Promise<Blob> } } | undefined;
      cover = await first?.zipEntry?.async('blob');
    }
    const coverBlob = cover ? await createCoverThumbnail(cover) : null;
    return {
      source,
      book: {
        id: parsed.id,
        type: parsed.type,
        format: parsed.format,
        title: parsed.title,
        author: parsed.author,
        pageCount: parsed.pageCount,
        remote: true,
        remoteShelf: true,
        restored: true,
        coverBlob,
        cover: coverBlob ? URL.createObjectURL(coverBlob) : null
      }
    };
  } finally {
    if (parsed) await releaseReadingResources(parsed);
    else client.close();
  }
}

export async function makeOneDriveShelfPlaceholder(
  accountId: string,
  entry: OneDriveEntry,
  options: { rootFolderId?: string | null; rootFolderDriveId?: string | null; folderPath?: string | null } = {}
): Promise<{ book: BookMetadata; source: OneDriveBookSource }> {
  const source = makeOneDriveBookSource(accountId, entry, options);
  const id = await onedriveBookId(source);
  const { type, format } = inferRemoteFormat(entry.name);
  return {
    source,
    book: {
      id,
      type,
      format,
      title: titleFromRemoteName(entry.name),
      remote: true,
      remoteShelf: true,
      restored: true,
      hasCover: false,
      cover: null,
      coverBlob: null
    }
  };
}

export interface ScannedOneDriveEntry {
  entry: OneDriveEntry;
  folderPath: string;
}

export async function scanOneDriveLibraryEntries(
  client: OneDriveBooksClient,
  rootFolderId = 'root',
  rootFolderDriveId?: string | null,
  { maxDepth = 4, maxEntries = 500, maxDirectories = 128 } = {}
): Promise<{ entries: ScannedOneDriveEntry[]; limited: boolean }> {
  const normalizedRoot = rootFolderId || 'root';
  const normalizedRootDrive = normalizedRoot === 'root' || normalizedRoot === 'shared'
    ? null
    : (rootFolderDriveId || null);
  const found: ScannedOneDriveEntry[] = [];
  const seenFolders = new Set<string>([`${normalizedRootDrive || ''}:${normalizedRoot}`]);
  const seenFiles = new Set<string>();
  const queue: Array<{ folderId: string; driveId: string | null; depth: number; path: string }> = [
    { folderId: normalizedRoot, driveId: normalizedRootDrive, depth: 0, path: '' }
  ];
  let limited = false;
  for (const current of queue) {
    const entries = await client.list(current.folderId, current.driveId);
    for (const entry of entries) {
      if (entry.directory) {
        const folderKey = `${entry.driveId || ''}:${entry.id}`;
        // 用真实 (driveId, id) 去重，防止跨盘共享目录成环导致无限 BFS。
        if (seenFolders.has(folderKey)) continue;
        if (current.depth >= maxDepth || queue.length >= maxDirectories) {
          limited = true;
          continue;
        }
        seenFolders.add(folderKey);
        const dirName = sanitizeFolderTitle(entry.name, '未命名目录');
        const nextPath = current.path ? `${current.path}/${dirName}` : `/${dirName}`;
        queue.push({ folderId: entry.id, driveId: entry.driveId || null, depth: current.depth + 1, path: nextPath });
      } else if (canReadRemote(entry)) {
        const fileKey = `${entry.driveId || ''}:${entry.id}`;
        if (seenFiles.has(fileKey)) continue;
        if (found.length >= maxEntries) return { entries: found, limited: true };
        seenFiles.add(fileKey);
        found.push({ entry, folderPath: current.path });
      }
    }
  }
  return { entries: found, limited };
}

export function onedriveFolderSourceKey(
  accountId: string,
  rootFolderId = 'root',
  rootFolderDriveId?: string | null
): string {
  return JSON.stringify(['onedrive', accountId, rootFolderDriveId || '', rootFolderId || 'root']);
}

export async function onedriveFolderCollectionId(
  accountId: string,
  rootFolderId: string,
  folderPath: string,
  rootFolderDriveId?: string | null
): Promise<string> {
  const identity = new TextEncoder().encode(JSON.stringify([
    'onedrive_collection',
    accountId,
    rootFolderDriveId || '',
    rootFolderId || 'root',
    folderPath
  ]));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', identity));
  const hex = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return 'onedrive_col_' + hex.slice(0, 32);
}

export async function planOneDriveFolderCollections(
  accountId: string,
  rootFolderId: string,
  entries: ReadonlyArray<{ id: string; folderPath?: string }>,
  rootFolderDriveId?: string | null
): Promise<RemoteFolderPlan> {
  const normalizedRoot = rootFolderId || 'root';
  const normalizedDrive = rootFolderDriveId || '';
  const sourceKey = onedriveFolderSourceKey(accountId, normalizedRoot, normalizedDrive);
  const legacyRootId = await onedriveFolderCollectionId(accountId, normalizedRoot, '/', normalizedDrive);
  const legacyRootKey = JSON.stringify([sourceKey, '/']);
  const rootBookIds: string[] = [];
  const rootBookSet = new Set<string>();
  const foldersMap = new Map<string, ImportFolder>();
  const booksByPath = new Map<string, string[]>();

  for (const entry of entries) {
    if (!entry.id) continue;
    const rawPath = (entry.folderPath || '').trim();
    const parts = rawPath.split('/').filter(Boolean);
    if (!parts.length) {
      if (!rootBookSet.has(entry.id)) {
        rootBookSet.add(entry.id);
        rootBookIds.push(entry.id);
      }
      continue;
    }

    let parentPath = '';
    let currentPath = '';
    for (let i = 0; i < parts.length; i++) {
      const segment = parts[i];
      const dirTitle = sanitizeFolderTitle(segment, '未命名目录');
      const nextPath = currentPath ? `${currentPath}/${segment}` : `/${segment}`;
      if (!foldersMap.has(nextPath)) {
        foldersMap.set(nextPath, {
          path: nextPath,
          parentPath,
          title: dirTitle,
          depth: i,
          bookCount: 0
        });
      }
      parentPath = nextPath;
      currentPath = nextPath;
    }

    const folder = foldersMap.get(currentPath)!;
    folder.bookCount++;
    const ids = booksByPath.get(currentPath) ?? [];
    if (!booksByPath.has(currentPath)) booksByPath.set(currentPath, ids);
    if (!ids.includes(entry.id)) ids.push(entry.id);
  }

  const children = new Map<string, ImportFolder[]>();
  for (const folder of foldersMap.values()) {
    const siblings = children.get(folder.parentPath) ?? [];
    siblings.push(folder);
    children.set(folder.parentPath, siblings);
  }
  const ordered: ImportFolder[] = [];
  const stack = [...(children.get('') ?? [])].reverse();
  while (stack.length) {
    const folder = stack.pop()!;
    ordered.push(folder);
    const sub = children.get(folder.path);
    if (sub) {
      for (let i = sub.length - 1; i >= 0; i--) stack.push(sub[i]);
    }
  }

  const folderIds = new Map<string, string>();
  for (const folder of ordered) {
    folderIds.set(folder.path, await onedriveFolderCollectionId(accountId, normalizedRoot, folder.path, normalizedDrive));
  }

  return { sourceKey, legacyRootId, legacyRootKey, rootBookIds, folders: ordered, booksByPath, folderIds };
}
