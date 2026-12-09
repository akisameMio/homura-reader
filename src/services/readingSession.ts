import type { Book } from '../types.ts';
import { hasArchiveSource } from './archiveAccess.ts';
import { retainBookCover } from './bookCover.ts';
import { ensureNativeArchiveSession, releaseNativeArchiveSession, type ArchiveSessionBook } from './nativeArchive.ts';
import { destroyPdfDocument } from './pdf.ts';
import { ensureBookImagesResolved, setPageItemUrl, type MangaPageItem } from './pagination.ts';

function closeRemoteTransport(book: Book) {
  const closeRemote = book.remoteDispose;
  book.remoteDispose = null;
  closeRemote?.();
}

export async function releaseReadingResources(book: Book, borrowedCover?: string | null) {
  const disposeSource = book.sourceDispose;
  book.sourceDispose = null;
  const urls = new Set([book.cover, ...((book.resourceUrls as string[] | undefined) ?? [])]);
  for (const item of book.pageItems ?? []) {
    urls.add(item.url);
    if (item.url !== borrowedCover) setPageItemUrl(item, undefined);
  }
  for (const url of urls) {
    if (url !== borrowedCover && typeof url === 'string' && url.startsWith('blob:')) URL.revokeObjectURL(url);
  }
  await Promise.allSettled([
    Promise.resolve().then(() => closeRemoteTransport(book)),
    Promise.resolve().then(disposeSource ?? undefined),
    releaseNativeArchiveSession(book as ArchiveSessionBook),
    destroyPdfDocument(book.pdfDoc)
  ]);
}

export function createReadingSession(
  id: string,
  load: Book | ((signal: AbortSignal) => Promise<Book | null>),
  options: { borrowedCover?: string | null; previousClose?: Promise<void> } = {}
) {
  const controller = new AbortController();
  const { signal } = controller;
  const releaseCover = retainBookCover(options.borrowedCover);
  const consumers = new Set<Promise<unknown>>();
  let book = typeof load === 'function' ? null : load;
  let closing: Promise<void> | undefined;
  const ready = Promise.resolve(options.previousClose).then(async () => {
    if (signal.aborted) return null;
    if (typeof load === 'function') book = await load(signal);
    if (!book || signal.aborted) return null;
    for (const item of (book.pageItems ?? []) as MangaPageItem[]) item.signal = signal;
    if (book.nativeArchiveId) await ensureNativeArchiveSession(book as ArchiveSessionBook);
    if (signal.aborted) return null;
    if (book.type !== 'manga' && hasArchiveSource(book)) await ensureBookImagesResolved(book, 8, signal);
    return signal.aborted ? null : book;
  });

  function retainUntil(task: Promise<unknown> | undefined) {
    if (!task) return;
    consumers.add(task);
    void task.then(() => consumers.delete(task), () => consumers.delete(task));
  }

  function close() {
    if (!closing) {
      controller.abort();
      const closeTransport = Promise.resolve().then(() => {
        if (book?.remoteDispose) closeRemoteTransport(book);
      });
      closing = Promise.allSettled([ready, closeTransport]).then(async () => {
        await Promise.allSettled(consumers);
        if (book) await releaseReadingResources(book, options.borrowedCover);
      }).finally(releaseCover);
    }
    return closing;
  }

  return { id, signal, ready, retainUntil, close };
}

export type ReadingSession = ReturnType<typeof createReadingSession>;
