/* ============================================================================
   HOMURA · 远程书籍会话
   ----------------------------------------------------------------------------
   在线阅读创建内存中的 Book；云端书架仅保存引用与封面，原文件不入本地存档。
   关闭阅读器后中止网络并释放远程会话与位图。
   ========================================================================== */
import type { Book, BookMetadata, BookSource } from '../types.ts';
import { parseRangeBook } from './bookSourceOpen.ts';
import { type DavEntry, WebDavBooksClient } from './webdavBooks.ts';
import { parseTxtFile, parseMarkdownFile } from './parsers.ts';
import { makeRemoteBookSource, normalizeRemoteBookSource, remoteBookId, resolveRemoteBookConfig, type RemoteBookSource } from './remoteBookSource.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import { renderPdfCoverBlob } from './pdf.ts';
import { releaseReadingResources } from './readingSession.ts';
import { HomuraStore } from './storage.ts';
import type { WebDavConfig } from './webdav.ts';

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
    const original = await client.open(entry, { cacheBookId: isText ? undefined : id });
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
      // 文本格式需完整正文才能分页，只进内存，不保存原文件；避免超大文本耗尽 WebView。
      if (source.size > 8 * 1024 * 1024) throw new Error('远程文本超过 8 MiB 上限');
      const bytes = await source.read(0, source.size);
      const file = new File([bytes as BlobPart], entry.name);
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
