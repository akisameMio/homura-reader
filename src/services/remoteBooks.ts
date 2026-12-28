/* ============================================================================
   HOMURA · 远程书籍会话
   ----------------------------------------------------------------------------
   在线阅读创建内存中的 Book；云端书架仅保存引用与封面，原文件不入本地存档。
   关闭阅读器后中止网络并释放远程会话与位图。
   ========================================================================== */
import type { Book, BookMetadata, BookSource, Collection, RangeSource } from '../types.ts';
import { parseRangeBook } from './bookSourceOpen.ts';
import { assignImportedFolders, type ImportFolder } from './collections.ts';
import { decodeSafePathSegments, scopedDavUrl, type DavEntry, WebDavBooksClient } from './webdavBooks.ts';
import { parseTxtFile, parseMarkdownFile } from './parsers.ts';
import { isAndroid } from './platform.ts';
import { makeRemoteBookSource, normalizeRemoteBookSource, remoteBookId, resolveRemoteBookConfig, type RemoteBookSource } from './remoteBookSource.ts';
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

export function canReadRemote(entry: DavEntry) {
  return !entry.directory && /\.(epub|cbz|zip|pdf|txt|md)$/i.test(entry.name);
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
  if (/\.md$/i.test(name)) return { type: 'novel', format: 'markdown' };
  if (/\.txt$/i.test(name)) return { type: 'novel', format: 'txt' };
  return { type: 'epub', format: 'epub' };
}

function titleFromRemoteName(name: string) {
  return name.replace(/(?:\.kepub\.epub|\.(?:epub|cbz|zip|pdf|txt|md))$/i, '') || name;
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
  folders: ImportFolder[];
  booksByPath: Map<string, string[]>;
  folderIds: Map<string, string>;
}

function sanitizeFolderTitle(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 70);
  return cleaned || fallback;
}

export function remoteRootCollectionTitle(root: string): string {
  const normalized = normalizeWebDavUrl(root, true);
  const segments = decodeSafePathSegments(new URL(normalized).pathname);
  const last = segments.length ? segments[segments.length - 1] : '';
  return sanitizeFolderTitle(last, 'WebDAV');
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

// 将 WebDAV 同步目标目录映射为顶级合集，其子目录映射为嵌套子合集；路径统一经安全解码段比对。
export async function planRemoteFolderCollections(
  root: string,
  username: string,
  entries: ReadonlyArray<{ id: string; href: string }>
): Promise<RemoteFolderPlan> {
  const normalizedRoot = normalizeWebDavUrl(root, true);
  const rootSegments = decodeSafePathSegments(new URL(normalizedRoot).pathname);
  const rootTitle = remoteRootCollectionTitle(normalizedRoot);
  const sourceKey = remoteFolderSourceKey(normalizedRoot, username);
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

    if (!foldersMap.has('/')) {
      foldersMap.set('/', { path: '/', parentPath: '', title: rootTitle, depth: 0, bookCount: 0 });
    }
    let currentPath = '/';
    for (let i = 0; i < relativeDirs.length; i++) {
      const segment = relativeDirs[i];
      const dirTitle = sanitizeFolderTitle(segment, '未命名目录');
      const nextPath = currentPath === '/' ? `/${segment}` : `${currentPath}/${segment}`;
      if (!foldersMap.has(nextPath)) {
        foldersMap.set(nextPath, {
          path: nextPath,
          parentPath: currentPath,
          title: dirTitle,
          depth: i + 1,
          bookCount: 0
        });
      }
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

  return { sourceKey, folders: ordered, booksByPath, folderIds };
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

// 将远程书籍按目录层级归入合集；尊重用户已手动移入其他自定义合集的归属，且无变化时不触发冗余写盘。
export function organizeRemoteBooksCollections(
  current: Collection[],
  plan: RemoteFolderPlan,
  createdAt = Date.now()
): { collections: Collection[]; changed: boolean } {
  if (!plan.folders.length || !plan.booksByPath.size) {
    return { collections: current, changed: false };
  }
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
      return managedIds.has(owner.id) || (!!owner.importFolderKey && managedKeys.has(owner.importFolderKey));
    });
    if (eligible.length) filteredBooksByPath.set(folderPath, eligible);
  }
  if (!filteredBooksByPath.size) {
    return { collections: current, changed: false };
  }

  const next = assignImportedFolders(
    current,
    plan.folders,
    filteredBooksByPath,
    plan.sourceKey,
    createdAt,
    folder => plan.folderIds.get(folder.path)!,
    { matchById: true }
  );
  return {
    collections: next,
    changed: !collectionsStructurallyEqual(current, next)
  };
}

export async function fetchRemoteBookCover(id: string): Promise<{ coverBlob: Blob | null; meta: Partial<BookMetadata> } | null> {
  const rawSource = await HomuraStore.getSource(id).catch(() => null) as BookSource | null;
  if (!rawSource || rawSource.kind !== 'webdav') return null;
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
