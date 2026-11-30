/* ============================================================================
   HOMURA · 书架 Store
   ----------------------------------------------------------------------------
   library / progressMap，增删清空、进度查询、示例书与 IndexedDB 恢复。
   书籍对象内含 zipContent / File 等重对象，library 用 shallowRef 持有，
   书籍内部字段的变更通过替换数组或显式触发来驱动视图更新。
   ========================================================================== */

import { t } from '../composables/useI18n.ts';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowReactive, shallowRef, ref } from 'vue';
import { assignImportedFolders, collectionNameError, moveCollectionBooks, restoreCollections, type ImportFolder } from '../services/collections.ts';
import { sortShelfBooks } from '../services/bookTitles.ts';
import { HomuraStore, type BookCovers } from '../services/storage.ts';
import { restoreLibrary, persistBook, persistBooks } from '../services/restore.ts';
import { loadProgressMap } from '../services/progress.ts';
import { createDemoManga, createDemoNovel } from '../services/demo.ts';
import { forgetBookCover, forgetBookCovers, hasPendingBookCovers, hasStoredBookCover, prepareBookCover, replaceBookCover, retireBookCover, subscribeBookCovers } from '../services/bookCover.ts';
import { createCoverThumbnail } from '../services/coverThumb.ts';
import { normalizeRemoteBookSource, remoteBookId } from '../services/remoteBookSource.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import { releaseUnusedReferences } from '../services/bookStorage.ts';
import { nativeReferencesOf } from '../services/nativeReference.ts';
import { forgetSmartReading } from '../services/smartStorageRuntime.ts';
import type { Book, BookSource, Collection, ImportEntry, ReadingProgress } from '../types.ts';

export const useShelfStore = defineStore('shelf', () => {
  const library = shallowRef<Book[]>([]);
  const progressMap = shallowRef<Record<string, ReadingProgress>>({});
  const collections = shallowRef<Collection[]>([]);
  const activeCollectionId = ref<string | null>(null);
  const sortKey = ref('title');
  const error = ref('');
  let collectionQueue: Promise<unknown> = Promise.resolve();
  let favoriteQueue: Promise<unknown> = Promise.resolve();
  let coverOptimizationQueued = false;
  const coverUrls = shallowReactive(new Map<string, string | null>());
  onScopeDispose(subscribeBookCovers((id, url) => {
    if (url === undefined) coverUrls.delete(id);
    else coverUrls.set(id, url);
  }));

  function coverFor(book: Book | null | undefined) {
    return book ? coverUrls.get(book.id) || book.cover || null : null;
  }

  function coverResolved(id: string) {
    return coverUrls.has(id);
  }

  const collectionsById = computed(() => new Map(collections.value.map(item => [item.id, item])));
  const branchBooks = computed(() => {
    const libraryById = new Map(library.value.map(book => [book.id, book]));
    const result = new Map<string, Book[]>();
    for (const item of collections.value) {
      const books = item.bookIds.map(id => libraryById.get(id)).filter((book): book is Book => !!book);
      if (!books.length) continue;
      for (let branch: Collection | undefined = item; branch; branch = collectionsById.value.get(branch.parentId ?? '')) {
        const contents = result.get(branch.id) ?? [];
        if (!result.has(branch.id)) result.set(branch.id, contents);
        for (const book of books) contents.push(book);
      }
    }
    return result;
  });

  function booksInCollection(id: string) {
    const collection = collections.value.find(item => item.id === id);
    if (!collection) return [];
    const ids = new Set(collection.bookIds);
    return sortShelfBooks(library.value.filter(book => ids.has(book.id)), sortKey.value, progressMap.value);
  }

  function updateCollections(change: (current: Collection[]) => Collection[]) {
    const task = collectionQueue.then(async () => {
      const next = change(collections.value);
      await HomuraStore.saveCollections(next);
      collections.value = next;
      error.value = '';
    });
    collectionQueue = task.catch(err => {
      error.value = err.message || t('书库保存失败，请重试');
      console.warn('[HOMURA] 书库保存失败', err);
    });
    return task;
  }

  async function createCollection(title: string, parentId?: string) {
    const item = { id: `collection_${crypto.randomUUID()}`, title: title.trim(), createdAt: Date.now(), bookIds: [], ...(parentId ? { parentId } : {}) };
    await updateCollections((current: Collection[]) => {
      const message = collectionNameError(title, current, null, parentId);
      if (message) throw new Error(message);
      if (parentId && !current.some(parent => parent.id === parentId)) throw new Error(t('目标书库不存在'));
      return [...current, item];
    });
    return item;
  }

  function renameCollection(id: string, title: string) {
    return updateCollections((current: Collection[]) => {
      const message = collectionNameError(title, current, id, current.find(item => item.id === id)?.parentId);
      if (message) throw new Error(message);
      return current.map((item: Collection) => item.id === id ? { ...item, title: title.trim() } : item);
    });
  }

  async function deleteCollection(id: string) {
    let parentId: string | undefined;
    await updateCollections(current => {
      parentId = current.find(item => item.id === id)?.parentId;
      return current.filter(item => item.id !== id).map(item => {
        if (item.parentId !== id) return item;
        const { parentId: _parentId, ...child } = item;
        return parentId ? { ...child, parentId } : child;
      });
    });
    if (activeCollectionId.value === id) activeCollectionId.value = parentId ?? null;
  }

  function organizeImportedFolders(folders: ImportFolder[], booksByPath: ReadonlyMap<string, string[]>, sourceKey: string) {
    return updateCollections(current => assignImportedFolders(
      current, folders, booksByPath, sourceKey, Date.now(), () => `collection_${crypto.randomUUID()}`
    ));
  }

  function moveBooks(ids: string[], targetId: string | null = null) {
    const existing = new Set(library.value.map(book => book.id));
    return updateCollections((current: Collection[]) => moveCollectionBooks(current, ids.filter((id: string) => existing.has(id)), targetId));
  }

  function unshiftBook(book: Book) {
    library.value = [book, ...library.value];
  }

  // 新增书籍并落盘；写入失败由导入层汇总记录
  async function addBook(book: Book, source: BookSource, options: { onSaved?: (book: Book) => unknown | Promise<unknown>; [key: string]: unknown } = {}) {
    if (!source) throw new Error(t('缺少原文件来源'));
    try {
      const result = await persistBook(book, source, options);
      if (options.onSaved) {
        try {
          await options.onSaved(book);
        } catch (err) {
          console.warn('[HOMURA] 书本入架前释放资源失败', err);
        }
      }
      // 只有元数据与原文件都提交成功后才公开这本书，避免失败导入留下无法恢复的幽灵书。
      unshiftBook(book);
      return result;
    } catch (err) {
      console.error('[HOMURA] 本地存档写入失败', err);
      throw err;
    }
  }

  function addRemoteBook(book: Book, source: BookSource, isCurrent = () => true) {
    return runShelfMutation(async () => {
      if (!isCurrent()) {
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        return null;
      }
      const reference = normalizeRemoteBookSource(source);
      if (!book.remote || book.id !== await remoteBookId(reference)) throw new Error('云端书籍引用无效');
      const existing = library.value.find(item => item.id === book.id);
      if (existing) {
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        return existing;
      }
      await addBook(book, reference, { coverThumb: book.coverBlob || null });
      return book;
    });
  }

  // 批量导入：整批落盘成功后只替换一次 library，避免每加一本就重排整架。
  async function addBooks(items: ImportEntry[], options: { onSaved?: (book: Book) => unknown | Promise<unknown>; [key: string]: unknown } = {}) {
    if (!items.length) return { saved: [], failed: [] };
    try {
      const result = await persistBooks(items, options);
      if (options.onSaved) {
        for (const book of result.saved) {
          try {
            await options.onSaved(book);
          } catch (err) {
            console.warn('[HOMURA] 书本入架前释放资源失败', err);
          }
        }
      }
      if (result.saved.length) {
        // 与逐本 unshift 的最终顺序保持一致：后导入的排在前面。
        library.value = [...result.saved.slice().reverse(), ...library.value];
      }
      return result;
    } catch (err) {
      console.error('[HOMURA] 本地存档批量写入失败', err);
      throw err;
    }
  }

  async function removeBook(id: string) {
    try {
      await runShelfMutation(async () => {
        const previous = await HomuraStore.getSource(id).catch(() => null) as BookSource | null;
        await HomuraStore.deleteBook(id);
        library.value = library.value.filter(b => b.id !== id);
        forgetBookCover(id);
        if (progressMap.value[id]) {
          const next = { ...progressMap.value };
          delete next[id];
          progressMap.value = next;
        }
        await Promise.allSettled([forgetSmartReading(id), releaseUnusedReferences(nativeReferencesOf(previous))]);
      });
    } catch (err) {
      error.value = (err as Error).message || t('移除书本失败，请重试');
      console.error('[HOMURA] 移除书本失败', err);
      throw err;
    }
    if (collections.value.some(item => item.bookIds.includes(id))) {
      try {
        await updateCollections((current: Collection[]) => moveCollectionBooks(current, [id], null));
      } catch (err) {
        console.warn('[HOMURA] 书本已移除，但书库归属清理失败', err);
      }
    }
  }

  async function clearShelf() {
    return runShelfMutation(async () => {
      // 清空与导入共用互斥队列；清空完成后才允许下一批文件写入存储。
      await collectionQueue.catch(() => {});
      const tokens = await HomuraStore.listNativeReferences().catch(() => new Set<string>());
      await HomuraStore.clear();
      library.value = [];
      forgetBookCovers();
      progressMap.value = {};
      collections.value = [];
      activeCollectionId.value = null;
      error.value = '';
      await Promise.allSettled([forgetSmartReading(), releaseUnusedReferences(tokens)]);
    }).catch(err => {
      error.value = err.message || t('清空书架失败，请重试');
      console.warn('[HOMURA] 清空书架失败', err);
      throw err;
    });
  }

  async function clearProgress() {
    try {
      await HomuraStore.clearProgress();
      progressMap.value = {};
    } catch (err) {
      console.error('[HOMURA] 清空阅读进度失败', err);
      throw err;
    }
  }

  // hydrateBook 会就地改写 book 字段，调用后触发一次浅刷新让卡片更新
  function touchBook(book: Book) {
    const idx = library.value.findIndex(b => b.id === book.id);
    if (idx === -1) return;
    const next = library.value.slice();
    next[idx] = Object.assign({}, book);
    library.value = next;
  }

  function setProgressRecord(record: ReadingProgress & { id: string }) {
    progressMap.value = Object.assign({}, progressMap.value, { [record.id]: record });
  }

  async function setBookCover(id: string, file: File | null) {
    return runShelfMutation(async () => {
      const book = library.value.find(item => item.id === id);
      if (!book) throw new Error(t('书本已从书架移除'));
      const blob = file ? await prepareBookCover(file) : null;
      // 示例的原封面仍在 book.cover，移除自定义封面时直接显示它。
      if (id.startsWith('demo_')) {
        book.hasCustomCover = !!blob;
        replaceBookCover(id, blob, true);
        touchBook(book);
        return { ...book, cover: coverFor(book), customCoverBlob: blob };
      }
      const covers = await HomuraStore.updateBookCover(id, blob);
      const updated = updateStoredCover(id, covers, true);
      return updated && { ...updated, cover: coverFor(updated), customCoverBlob: covers.customCoverBlob };
    }) as Promise<Book | undefined>;
  }

  function updateFavorite(id: string, change: (favorite: boolean) => boolean) {
    const task = favoriteQueue.then(async () => {
      const book = library.value.find(item => item.id === id);
      if (!book) throw new Error(t('书本已从书架移除'));
      const favorite = change(!!book.favorite);
      if (favorite === !!book.favorite) return favorite;
      if (!id.startsWith('demo_')) await HomuraStore.updateBookFavorite(id, favorite);
      library.value = library.value.map(item => item.id === id ? { ...item, favorite } : item);
      return favorite;
    });
    favoriteQueue = task.catch(() => {});
    return task;
  }

  function toggleFavorite(id: string) { return updateFavorite(id, (favorite: boolean) => !favorite); }
  function setFavorite(id: string, favorite: boolean) { return updateFavorite(id, () => !!favorite); }

  // 书架展示用：无记录或仍在第一页时不显示，避免满屏「读至 0%」
  function progressInfoFor(bookId: string): { percent: number; index: number; total: number; updatedAt: number } | null {
    const rec = progressMap.value[bookId];
    if (!rec) return null;
    const ratio = typeof rec.ratio === 'number' ? rec.ratio : 0;
    const percent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
    if (percent <= 0) return null;
    return {
      percent,
      index: typeof rec.index === 'number' ? rec.index : 0,
      total: typeof rec.total === 'number' ? rec.total : 0,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : 0
    };
  }

  function updateStoredCover(id: string, covers: BookCovers, visible: boolean) {
    const book = library.value.find(item => item.id === id);
    if (!book) return;
    const previous = book.cover;
    const previousWasCustom = !!book.customCoverBlob;
    const eagerRestored = !!book.restored && typeof book.hasCover !== 'boolean';
    if (previous && (previousWasCustom || (eagerRestored && !!covers.coverBlob))) {
      book.cover = null;
      retireBookCover(previous);
    }
    book.coverBlob = null;
    book.customCoverBlob = null;
    book.hasCover = !!covers.coverBlob;
    book.hasCustomCover = !!covers.customCoverBlob;
    replaceBookCover(id, covers.customCoverBlob || covers.coverBlob, visible || !!previous);
    if (visible || eagerRestored) touchBook(book);
    return book;
  }

  async function optimizeStoredCover(id: string) {
    const covers = await HomuraStore.readBookCovers(id);
    if (!covers) return true;
    const patch: Partial<BookCovers> = {};
    for (const key of ['coverBlob', 'customCoverBlob'] as const) {
      const original = covers[key];
      if (!original) continue;
      const thumbnail = await createCoverThumbnail(original);
      if (!thumbnail) return false;
      if (thumbnail !== original) patch[key] = thumbnail;
    }
    if (Object.keys(patch).length) {
      await HomuraStore.updateBookMeta(id, patch);
      updateStoredCover(id, { ...covers, ...patch }, false);
    }
    return true;
  }

  const COVER_THUMB_VERSION_KEY = 'homura-cover-thumb-version';
  const COVER_THUMB_VERSION = '2';

  // 旧版本把原图直接存进书架。启动后利用空闲时间逐本换成长边 480px 的封面，
  // 避免一次性解码整库封面把启动和滚动拖慢；迁移完成后记版本号，后续只处理大图。
  function scheduleCoverOptimization() {
    if (coverOptimizationQueued) return;
    let needsMigration = false;
    try {
      needsMigration = localStorage.getItem(COVER_THUMB_VERSION_KEY) !== COVER_THUMB_VERSION;
    } catch (err) {
      needsMigration = false;
    }
    if (!needsMigration) return;
    const candidates = library.value.filter(book => book.restored
      && !book.id.startsWith('demo_') && hasStoredBookCover(book)).map(book => book.id);
    if (!candidates.length) {
      if (needsMigration) {
        try { localStorage.setItem(COVER_THUMB_VERSION_KEY, COVER_THUMB_VERSION); } catch (err) {}
      }
      return;
    }
    coverOptimizationQueued = true;
    let index = 0;
    let failed = false;

    const shouldWait = () => hasPendingBookCovers() || document.visibilityState === 'hidden'
      || document.documentElement.classList.contains('reader-active');

    const run = async () => {
      if (index >= candidates.length) {
        if (!failed) {
          try { localStorage.setItem(COVER_THUMB_VERSION_KEY, COVER_THUMB_VERSION); } catch (err) {}
        }
        return;
      }
      if (shouldWait()) {
        setTimeout(scheduleNext, 1800);
        return;
      }
      try {
        await runShelfMutation(async () => {
          if (shouldWait()) return;
          const id = candidates[index++];
          if (!await optimizeStoredCover(id)) failed = true;
        });
      } catch (err) {
        failed = true;
        console.warn('[HOMURA] 封面缩略图生成失败', err);
      }
      scheduleNext();
    };

    const scheduleNext = () => {
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(run, { timeout: 4000 });
      } else {
        setTimeout(run, 900);
      }
    };
    setTimeout(scheduleNext, 2200);
  }

  async function loadLibrary() {
    const restored = await restoreLibrary();
    progressMap.value = await loadProgressMap();
    if (restored === null) return false;
    library.value = restored as Book[];
    collections.value = restoreCollections(await HomuraStore.listCollections(), restored as Book[]);
    if (restored.length === 0 && collections.value.length === 0) {
      unshiftBook(createDemoNovel() as Book);
      unshiftBook(createDemoManga() as Book);
    }
    return restored.length > 0;
  }

  async function refreshSyncedMetadata() {
    await Promise.all([collectionQueue, favoriteQueue]);
    const snapshot = await HomuraStore.readSyncSnapshot();
    const favorites = new Map(snapshot.books.map(book => [book.id, !!book.favorite]));
    library.value = library.value.map(book => favorites.has(book.id) ? { ...book, favorite: favorites.get(book.id) } : book);
    progressMap.value = Object.fromEntries(snapshot.progress.map(record => [String(record.id), record]));
    collections.value = restoreCollections(snapshot.collections, library.value);
    if (!collections.value.some(item => item.id === activeCollectionId.value)) activeCollectionId.value = null;
  }

  return {
    library,
    progressMap,
    collections,
    collectionsById,
    branchBooks,
    activeCollectionId,
    sortKey,
    booksInCollection,
    error,
    createCollection,
    organizeImportedFolders,
    renameCollection,
    deleteCollection,
    moveBooks,
    addBook,
    addRemoteBook,
    addBooks,
    unshiftBook,
    removeBook,
    clearShelf,
    clearProgress,
    touchBook,
    setBookCover,
    coverFor,
    coverResolved,
    toggleFavorite,
    setFavorite,
    setProgressRecord,
    progressInfoFor,
    loadLibrary,
    scheduleCoverOptimization,
    refreshSyncedMetadata
  };
});
