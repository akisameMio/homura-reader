/* ============================================================================
   HOMURA · 书架 Store
   ----------------------------------------------------------------------------
   library / progressMap，增删清空、进度查询、示例书与 IndexedDB 恢复。
   library 持有书目元数据，阅读内容在打开时加载。
   ========================================================================== */

import { t } from '../composables/useI18n.ts';
import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowReactive, shallowRef, ref, watch } from 'vue';
import { assignImportedFolders, collectionNameError, moveCollectionBooks, restoreCollections, type ImportFolder } from '../services/collections.ts';
import { prewarmBookTitleKeys, sortShelfBooks } from '../services/bookTitles.ts';
import { shelfCategoryFilters, shelfFormatFilters, shelfSortOptions, shelfStatusFilters } from '../services/shelfSections.ts';
import { bookRepository, toBookMetadata, type BookCovers } from '../services/bookRepository.ts';
import { loadProgressMap } from '../services/progress.ts';
import { createDemoManga, createDemoNovel } from '../services/demo.ts';
import { forgetBookCover, forgetBookCovers, hasPendingBookCovers, hasStoredBookCover, prepareBookCover, replaceBookCover, retireBookCover, subscribeBookCovers } from '../services/bookCover.ts';
import { createCoverThumbnail } from '../services/coverThumb.ts';
import { gdriveBookId, normalizeGDriveBookSource, normalizeOneDriveBookSource, normalizeRemoteBookSource, onedriveBookId, remoteBookId, remoteBookProviderFromId, type RemoteProviderKind } from '../services/remoteBookSource.ts';
import {
  hasLegacyRemoteRootCollection,
  isLegacyRemoteRootCollection,
  organizeRemoteBooksCollections,
  planGDriveFolderCollections,
  planOneDriveFolderCollections,
  planRemoteFolderCollections,
  remoteFolderCollectionId,
  remoteFolderSourceKey
} from '../services/remoteBooks.ts';
import { normalizeWebDavUrl } from '../services/webdav.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import {
  cleanupRemoteOfflineFiles,
  downloadRemoteBookOffline as fetchRemoteBookOffline,
  type RemoteOfflineProgress
} from '../services/remoteOffline.ts';
import { toast } from '../services/toast.ts';
import type { Book, BookMetadata, BookSource, Collection, ImportEntry, ReadingProgress } from '../types.ts';

const HIDDEN_REMOTE_KEY = 'homura_hidden_remote_books';

function storedShelfPreference<T extends string>(key: string, options: readonly { value: T }[], fallback: T) {
  let initial = fallback;
  try {
    const saved = localStorage.getItem(key);
    initial = options.find(option => option.value === saved)?.value ?? fallback;
  } catch {}

  const preference = ref(initial);
  watch(preference, value => {
    if (!options.some(option => option.value === value)) return;
    try { localStorage.setItem(key, value); } catch {}
  }, { flush: 'sync' });
  return preference;
}

function loadHiddenRemoteIds(): string[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(HIDDEN_REMOTE_KEY) : null;
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.length > 0) : [];
  } catch {
    return [];
  }
}

function saveHiddenRemoteIds(ids: string[]) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (ids.length) localStorage.setItem(HIDDEN_REMOTE_KEY, JSON.stringify(ids));
    else localStorage.removeItem(HIDDEN_REMOTE_KEY);
  } catch {
    // 忽略存储配额或隐私模式写入错误
  }
}

export const useShelfStore = defineStore('shelf', () => {
  const library = shallowRef<BookMetadata[]>([]);
  const sampleSources = new Map<string, () => Book>();
  const progressMap = shallowRef<Record<string, ReadingProgress>>({});
  const collections = shallowRef<Collection[]>([]);
  const hiddenRemoteIds = ref<string[]>(loadHiddenRemoteIds());
  const hiddenRemoteCount = computed(() => hiddenRemoteIds.value.length);
  const hiddenWebDavCount = computed(() => hiddenRemoteIds.value.filter(id => remoteBookProviderFromId(id) === 'webdav').length);
  const hiddenGDriveCount = computed(() => hiddenRemoteIds.value.filter(id => remoteBookProviderFromId(id) === 'gdrive').length);
  const hiddenOneDriveCount = computed(() => hiddenRemoteIds.value.filter(id => remoteBookProviderFromId(id) === 'onedrive').length);
  const activeCollectionId = ref<string | null>(null);
  const typeFilter = storedShelfPreference('homura_shelf_type_filter', [...shelfCategoryFilters, ...shelfFormatFilters], 'all');
  const statusFilter = storedShelfPreference('homura_shelf_status_filter', shelfStatusFilters, 'all');
  const sortKey = storedShelfPreference('homura_shelf_sort_key', shelfSortOptions, 'title');
  const error = ref('');

  function hideRemoteBook(id: string) {
    if (hiddenRemoteIds.value.includes(id)) return;
    hiddenRemoteIds.value = [...hiddenRemoteIds.value, id];
    saveHiddenRemoteIds(hiddenRemoteIds.value);
  }

  function unhideRemoteBook(id: string) {
    if (!hiddenRemoteIds.value.includes(id)) return;
    hiddenRemoteIds.value = hiddenRemoteIds.value.filter(item => item !== id);
    saveHiddenRemoteIds(hiddenRemoteIds.value);
  }

  function restoreHiddenRemoteBooks(provider?: RemoteProviderKind) {
    if (!provider) {
      const count = hiddenRemoteIds.value.length;
      if (!count) return 0;
      hiddenRemoteIds.value = [];
      saveHiddenRemoteIds([]);
      return count;
    }
    const next = hiddenRemoteIds.value.filter(id => remoteBookProviderFromId(id) !== provider);
    const count = hiddenRemoteIds.value.length - next.length;
    if (!count) return 0;
    hiddenRemoteIds.value = next;
    saveHiddenRemoteIds(next);
    return count;
  }
  let collectionQueue: Promise<unknown> = Promise.resolve();
  let favoriteQueue: Promise<unknown> = Promise.resolve();
  let coverOptimizationQueued = false;
  // AbortController 不进深度响应式，仅暴露轻量进度快照给 UI。
  const offlineControllers = new Map<string, AbortController>();
  const offlineDownloadProgress = ref<Record<string, RemoteOfflineProgress>>({});

  function setOfflineProgress(bookId: string, progress: RemoteOfflineProgress | null) {
    if (!progress) {
      if (!(bookId in offlineDownloadProgress.value)) return;
      const next = { ...offlineDownloadProgress.value };
      delete next[bookId];
      offlineDownloadProgress.value = next;
      return;
    }
    offlineDownloadProgress.value = {
      ...offlineDownloadProgress.value,
      [bookId]: progress
    };
  }

  function cancelRemoteBookOfflineDownload(bookId: string) {
    const controller = offlineControllers.get(bookId);
    if (controller) controller.abort();
  }

  async function downloadRemoteBookOffline(bookId: string, options: { silent?: boolean } = {}) {
    if (offlineControllers.has(bookId)) return false;
    const book = library.value.find(item => item.id === bookId);
    if (!book || !book.remote) return false;
    const controller = new AbortController();
    offlineControllers.set(bookId, controller);
    setOfflineProgress(bookId, { loaded: 0, total: typeof book.size === 'number' ? book.size : 0 });
    try {
      const { source, size } = await fetchRemoteBookOffline(bookId, {
        signal: controller.signal,
        onProgress: progress => setOfflineProgress(bookId, progress)
      });
      let committed = false;
      await runShelfMutation(async () => {
        const current = library.value.find(item => item.id === bookId);
        if (!current) {
          await cleanupRemoteOfflineFiles(bookId, source);
          return;
        }
        await bookRepository.replaceBookSource(bookId, source);
        await bookRepository.updateBookMeta(bookId, { offlineCached: true, offlineSize: size });
        touchBook({ ...current, offlineCached: true, offlineSize: size });
        committed = true;
      });
      if (committed && !options.silent) {
        toast.success(t('已离线下载「{0}」', { 0: book.title || '' }), { id: `offline-dl-${bookId}` });
      }
      return committed;
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        if (!options.silent) toast.info(t('已取消离线下载'), { id: `offline-dl-${bookId}` });
        return false;
      }
      const message = t((err as Error)?.message || '离线下载失败，请重试');
      if (!options.silent) toast.error(message, { id: `offline-dl-${bookId}` });
      console.warn('[HOMURA] 离线下载失败', bookId, err);
      return false;
    } finally {
      offlineControllers.delete(bookId);
      setOfflineProgress(bookId, null);
    }
  }

  async function removeRemoteBookOffline(bookId: string, options: { silent?: boolean } = {}) {
    cancelRemoteBookOfflineDownload(bookId);
    let removed = false;
    try {
      await runShelfMutation(async () => {
        const current = (await bookRepository.getSource(bookId).catch(() => null)) as BookSource | null;
        if (!current || (current.kind !== 'webdav' && current.kind !== 'gdrive' && current.kind !== 'onedrive')) return;
        const { offlineNativePath: _n, offlineOpfsPath: _o, offlineSize: _s, offlineSavedAt: _t, ...rest } = current;
        const cleaned = current.kind === 'webdav'
          ? normalizeRemoteBookSource(rest)
          : current.kind === 'gdrive'
            ? normalizeGDriveBookSource(rest)
            : normalizeOneDriveBookSource(rest);
        await bookRepository.replaceBookSource(bookId, cleaned);
        await bookRepository.updateBookMeta(bookId, { offlineCached: false, offlineSize: undefined });
        const book = library.value.find(item => item.id === bookId);
        if (book) {
          const next = { ...book, offlineCached: false };
          delete next.offlineSize;
          touchBook(next);
        }
        await cleanupRemoteOfflineFiles(bookId, current);
        removed = true;
      });
      if (removed && !options.silent) {
        toast.success(t('已移除本地副本'));
      }
      return removed;
    } catch (err) {
      const message = t((err as Error)?.message || '移除本地副本失败，请重试');
      if (!options.silent) toast.error(message, { id: `offline-rm-${bookId}` });
      console.warn('[HOMURA] 移除本地副本失败', bookId, err);
      return false;
    }
  }

  async function downloadRemoteBooksOffline(bookIds: string[]) {
    const targets = [...new Set(bookIds)].filter(id => {
      const book = library.value.find(item => item.id === id);
      return !!book?.remote && !book.offlineCached && !offlineControllers.has(id);
    });
    if (!targets.length) return { succeeded: 0, failed: 0 };
    let succeeded = 0;
    let failed = 0;
    for (const id of targets) {
      const ok = await downloadRemoteBookOffline(id, { silent: targets.length > 1 });
      if (ok) succeeded++;
      else failed++;
    }
    if (targets.length > 1) {
      if (failed === 0) toast.success(t('已离线下载 {0} 本云端书籍', { 0: succeeded }));
      else toast.warning(t('已离线下载 {0} 本，{1} 本失败或已取消', { 0: succeeded, 1: failed }));
    }
    return { succeeded, failed };
  }

  async function removeRemoteBooksOffline(bookIds: string[]) {
    const targets = [...new Set(bookIds)].filter(id => {
      const book = library.value.find(item => item.id === id);
      return !!book?.remote && !!book.offlineCached;
    });
    if (!targets.length) return { removed: 0, failed: 0 };
    let removed = 0;
    let failed = 0;
    for (const id of targets) {
      const ok = await removeRemoteBookOffline(id, { silent: targets.length > 1 });
      if (ok) removed++;
      else failed++;
    }
    if (targets.length > 1) {
      if (failed === 0) toast.success(t('已移除 {0} 本本地副本', { 0: removed }));
      else toast.warning(t('已移除 {0} 本本地副本，{1} 本失败', { 0: removed, 1: failed }));
    }
    return { removed, failed };
  }
  const coverUrls = shallowReactive(new Map<string, string | null>());
  onScopeDispose(subscribeBookCovers((id, url) => {
    if (url === undefined) coverUrls.delete(id);
    else coverUrls.set(id, url);
  }));

  function coverFor(book: BookMetadata | null | undefined) {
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
      const books = item.bookIds.map(id => libraryById.get(id)).filter((book): book is BookMetadata => !!book);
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

  function runCollectionMutation<T>(action: () => Promise<T>) {
    const task = collectionQueue.then(action);
    collectionQueue = task.catch(() => {});
    return task;
  }

  function updateCollections(change: (current: Collection[]) => Collection[]) {
    return runCollectionMutation(async () => {
      const next = change(collections.value);
      collections.value = await bookRepository.saveCollections(next);
      error.value = '';
    }).catch(err => {
      error.value = err.message || t('合集保存失败，请重试');
      console.warn('[HOMURA] 书库保存失败', err);
      throw err;
    });
  }

  async function createCollection(title: string, parentId?: string, bookIds: string[] = []) {
    const item: Collection = { id: `collection_${crypto.randomUUID()}`, title: title.trim(), createdAt: Date.now(), bookIds: [], ...(parentId ? { parentId } : {}) };
    await updateCollections((current: Collection[]) => {
      const message = collectionNameError(title, current, null, parentId);
      if (message) throw new Error(message);
      if (parentId && !current.some(parent => parent.id === parentId)) throw new Error(t('目标合集不存在'));
      const next = [...current, item];
      if (!bookIds.length) return next;
      const existing = new Set(library.value.map(book => book.id));
      const moved = moveCollectionBooks(next, bookIds.filter(id => existing.has(id)), item.id);
      item.bookIds = moved[moved.length - 1].bookIds;
      return moved;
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
    return updateCollections(current => {
      const existing = new Set(library.value.map(book => book.id));
      return moveCollectionBooks(current, ids.filter(id => existing.has(id)), targetId);
    });
  }

  function addSampleBook(createBook: () => Book) {
    const book = toBookMetadata(createBook());
    sampleSources.set(book.id, createBook);
    library.value = [book, ...library.value];
    return book;
  }

  function sampleSourceFor(id: string) {
    return sampleSources.get(id);
  }

  // 新增书籍并落盘；写入失败由导入层汇总记录
  async function addBook(book: Book, source: BookSource, options: { onSaved?: (book: Book) => unknown | Promise<unknown>; [key: string]: unknown } = {}) {
    if (!source) throw new Error(t('缺少原文件来源'));
    try {
      const result = await bookRepository.persistBook(book, source, options);
      if (options.onSaved) {
        try {
          await options.onSaved(book);
        } catch (err) {
          console.warn('[HOMURA] 书本入架前释放资源失败', err);
        }
      }
      // 只有元数据与原文件都提交成功后才公开这本书，避免失败导入留下无法恢复的幽灵书。
      library.value = [toBookMetadata({ ...book, restored: true }), ...library.value];
      return result;
    } catch (err) {
      console.error('[HOMURA] 本地存档写入失败', err);
      throw err;
    }
  }

  async function organizeRemoteFolderEntries(
    entries: Array<{ id: string; href: string }>,
    root: string,
    username: string,
    isCurrent = () => true
  ) {
    if (!root || !isCurrent()) return false;
    const normalizedRoot = normalizeWebDavUrl(root, true);
    const legacyRootId = await remoteFolderCollectionId(normalizedRoot, username, '/');
    const legacyRootKey = JSON.stringify([remoteFolderSourceKey(normalizedRoot, username), '/']);
    const legacyRoots = collections.value.filter(item => isLegacyRemoteRootCollection(item, legacyRootId, legacyRootKey));
    const hasLegacyRoot = legacyRoots.length > 0;
    if (!entries.length && !hasLegacyRoot) return false;
    let effectiveEntries = entries;
    if (hasLegacyRoot) {
      const seenIds = new Set(entries.map(item => item.id));
      const extras: Array<{ id: string; href: string }> = [];
      for (const rootCol of legacyRoots) {
        for (const bookId of rootCol.bookIds) {
          if (seenIds.has(bookId)) continue;
          seenIds.add(bookId);
          const rawSource = await bookRepository.getSource(bookId).catch(() => null) as BookSource | null;
          if (!rawSource || rawSource.kind !== 'webdav') continue;
          try {
            const reference = normalizeRemoteBookSource(rawSource);
            if (normalizeWebDavUrl(reference.root, true) === normalizedRoot && reference.username === username) {
              extras.push({ id: bookId, href: reference.href });
            }
          } catch {
            // 跳过已失效或格式不合规的远端引用
          }
        }
      }
      if (extras.length) effectiveEntries = [...entries, ...extras];
    }
    if (!isCurrent()) return false;
    const plan = await planRemoteFolderCollections(normalizedRoot, username, effectiveEntries);
    if ((!plan.folders.length && !plan.rootBookIds.length && !hasLegacyRoot) || !isCurrent()) return false;
    let changed = false;
    await runCollectionMutation(async () => {
      if (!isCurrent()) return;
      const validIds = new Set(library.value.map(book => book.id));
      const filtered = new Map<string, string[]>();
      for (const [folderPath, ids] of plan.booksByPath) {
        const present = ids.filter(id => validIds.has(id));
        if (present.length) filtered.set(folderPath, present);
      }
      const filteredRootBookIds = plan.rootBookIds.filter(id => validIds.has(id));
      const stillHasLegacyRoot = collections.value.some(item => isLegacyRemoteRootCollection(item, plan.legacyRootId, plan.legacyRootKey));
      if (!filtered.size && !filteredRootBookIds.length && !stillHasLegacyRoot) return;
      const result = organizeRemoteBooksCollections(collections.value, {
        ...plan,
        booksByPath: filtered,
        rootBookIds: filteredRootBookIds
      });
      if (!result.changed) return;
      collections.value = await bookRepository.saveCollections(result.collections);
      if (activeCollectionId.value && !collections.value.some(item => item.id === activeCollectionId.value)) {
        activeCollectionId.value = null;
      }
      error.value = '';
      changed = true;
    }).catch(err => {
      error.value = err.message || t('合集保存失败，请重试');
      console.warn('[HOMURA] 远程目录合集保存失败', err);
      throw err;
    });
    return changed;
  }

  function organizeRemoteShelfBooks(root: string, username: string, isCurrent = () => true) {
    return runShelfMutation(async () => {
      if (!root || !isCurrent()) return false;
      const normalizedRoot = normalizeWebDavUrl(root, true);
      const entries: Array<{ id: string; href: string }> = [];
      for (const book of library.value) {
        if (!book.remote) continue;
        const rawSource = await bookRepository.getSource(book.id).catch(() => null) as BookSource | null;
        if (!rawSource || rawSource.kind !== 'webdav') continue;
        try {
          const reference = normalizeRemoteBookSource(rawSource);
          if (normalizeWebDavUrl(reference.root, true) === normalizedRoot && reference.username === username) {
            entries.push({ id: book.id, href: reference.href });
          }
        } catch {
          // 跳过已失效或格式不合规的远端引用
        }
      }
      if (!isCurrent()) return false;
      const hasLegacyRoot = await hasLegacyRemoteRootCollection(collections.value, normalizedRoot, username);
      if (!entries.length && !hasLegacyRoot) return false;
      return organizeRemoteFolderEntries(entries, normalizedRoot, username, isCurrent);
    });
  }

  async function migrateLegacyRemoteRootCollection(root: string, username: string, isCurrent = () => true) {
    if (!root || !isCurrent()) return false;
    let hasLegacyRoot = false;
    try {
      hasLegacyRoot = await hasLegacyRemoteRootCollection(collections.value, root, username);
    } catch {
      return false;
    }
    if (!hasLegacyRoot || !isCurrent()) return false;
    return organizeRemoteShelfBooks(root, username, isCurrent);
  }

  function addRemoteBook(
    book: BookMetadata,
    source: BookSource,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      if (!isCurrent()) {
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        return null;
      }
      const reference = normalizeRemoteBookSource(source);
      if (!book.remote || book.id !== await remoteBookId(reference)) throw new Error('云端书籍引用无效');
      const existing = library.value.find(item => item.id === book.id);
      if (existing) {
        unhideRemoteBook(book.id);
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        if (options.organizeByFolder) {
          await organizeRemoteFolderEntries([{ id: existing.id, href: reference.href }], reference.root, reference.username, isCurrent);
        }
        return existing;
      }
      await addBook(book, reference, { coverThumb: book.coverBlob || null });
      unhideRemoteBook(book.id);
      if (options.organizeByFolder) {
        await organizeRemoteFolderEntries([{ id: book.id, href: reference.href }], reference.root, reference.username, isCurrent);
      }
      return book;
    });
  }

  // 手动单本/批量秒入架：解除隐藏标记并批量落盘占位引用，不重复写入已在书架的条目。
  function addRemoteBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    root: string,
    username: string,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0 };
      if (!isCurrent()) return empty;
      const normalizedRoot = normalizeWebDavUrl(root, true);
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; href: string }> = [];
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      for (const item of items) {
        const reference = normalizeRemoteBookSource(item.source);
        if (normalizeWebDavUrl(reference.root, true) !== normalizedRoot || reference.username !== username) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await remoteBookId(reference)
          || activeIds.has(item.book.id)) continue;
        unhideRemoteBook(item.book.id);
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, href: reference.href });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeRemoteFolderEntries(activeEntries, normalizedRoot, username, isCurrent);
      }
      return { added, total: activeIds.size };
    });
  }

  // 目录刷新只添加新引用，保留未扫到的书及其本地阅读记录。
  function syncRemoteBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    root: string,
    username: string,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0, hidden: 0 };
      if (!isCurrent()) return empty;
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; href: string }> = [];
      const hiddenSet = new Set(hiddenRemoteIds.value);
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      let hidden = 0;
      for (const item of items) {
        const reference = normalizeRemoteBookSource(item.source);
        if (reference.root !== root || reference.username !== username) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await remoteBookId(reference)
          || activeIds.has(item.book.id)) continue;
        if (hiddenSet.has(item.book.id)) {
          hidden++;
          continue;
        }
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, href: reference.href });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeRemoteFolderEntries(activeEntries, root, username, isCurrent);
      }
      return { added, total: activeIds.size, hidden };
    });
  }

  async function organizeGDriveFolderEntries(
    entries: Array<{ id: string; folderPath?: string }>,
    accountSub: string,
    rootFolderId: string,
    isCurrent = () => true
  ) {
    if (!accountSub || !entries.length || !isCurrent()) return false;
    const plan = await planGDriveFolderCollections(accountSub, rootFolderId || 'root', entries);
    if (!plan.folders.length || !isCurrent()) return false;
    let changed = false;
    await runCollectionMutation(async () => {
      if (!isCurrent()) return;
      const validIds = new Set(library.value.map(book => book.id));
      const filtered = new Map<string, string[]>();
      for (const [folderPath, ids] of plan.booksByPath) {
        const present = ids.filter(id => validIds.has(id));
        if (present.length) filtered.set(folderPath, present);
      }
      if (!filtered.size) return;
      const result = organizeRemoteBooksCollections(collections.value, {
        ...plan,
        booksByPath: filtered,
        rootBookIds: plan.rootBookIds.filter(id => validIds.has(id))
      });
      if (!result.changed) return;
      collections.value = await bookRepository.saveCollections(result.collections);
      if (activeCollectionId.value && !collections.value.some(item => item.id === activeCollectionId.value)) {
        activeCollectionId.value = null;
      }
      error.value = '';
      changed = true;
    }).catch(err => {
      error.value = err.message || t('合集保存失败，请重试');
      console.warn('[HOMURA] Google Drive 目录合集保存失败', err);
      throw err;
    });
    return changed;
  }

  function organizeGDriveShelfBooks(accountSub: string, rootFolderId: string, isCurrent = () => true) {
    return runShelfMutation(async () => {
      if (!accountSub || !isCurrent()) return false;
      const normalizedRoot = rootFolderId || 'root';
      const entries: Array<{ id: string; folderPath?: string }> = [];
      for (const book of library.value) {
        if (!book.remote) continue;
        const rawSource = await bookRepository.getSource(book.id).catch(() => null) as BookSource | null;
        if (!rawSource || rawSource.kind !== 'gdrive') continue;
        try {
          const reference = normalizeGDriveBookSource(rawSource);
          if (reference.accountSub === accountSub && (reference.rootFolderId || 'root') === normalizedRoot) {
            entries.push({ id: book.id, folderPath: reference.folderPath });
          }
        } catch {
          // 跳过格式不合规的引用
        }
      }
      if (!entries.length || !isCurrent()) return false;
      return organizeGDriveFolderEntries(entries, accountSub, normalizedRoot, isCurrent);
    });
  }

  function addGDriveBook(
    book: BookMetadata,
    source: BookSource,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      if (!isCurrent()) {
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        return null;
      }
      const reference = normalizeGDriveBookSource(source);
      if (!book.remote || book.id !== await gdriveBookId(reference)) throw new Error('云端书籍引用无效');
      const existing = library.value.find(item => item.id === book.id);
      if (existing) {
        unhideRemoteBook(book.id);
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        if (options.organizeByFolder && reference.folderPath) {
          await organizeGDriveFolderEntries(
            [{ id: existing.id, folderPath: reference.folderPath }],
            reference.accountSub,
            reference.rootFolderId || 'root',
            isCurrent
          );
        }
        return existing;
      }
      await addBook(book, reference, { coverThumb: book.coverBlob || null });
      unhideRemoteBook(book.id);
      if (options.organizeByFolder && reference.folderPath) {
        await organizeGDriveFolderEntries(
          [{ id: book.id, folderPath: reference.folderPath }],
          reference.accountSub,
          reference.rootFolderId || 'root',
          isCurrent
        );
      }
      return book;
    });
  }

  function addGDriveBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    accountSub: string,
    rootFolderId: string,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0 };
      if (!isCurrent()) return empty;
      const normalizedRoot = rootFolderId || 'root';
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; folderPath?: string }> = [];
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      for (const item of items) {
        const reference = normalizeGDriveBookSource(item.source);
        if (reference.accountSub !== accountSub) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await gdriveBookId(reference)
          || activeIds.has(item.book.id)) continue;
        unhideRemoteBook(item.book.id);
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, folderPath: reference.folderPath });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeGDriveFolderEntries(activeEntries, accountSub, normalizedRoot, isCurrent);
      }
      return { added, total: activeIds.size };
    });
  }

  function syncGDriveBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    accountSub: string,
    rootFolderId: string,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0, hidden: 0 };
      if (!isCurrent()) return empty;
      const normalizedRoot = rootFolderId || 'root';
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; folderPath?: string }> = [];
      const hiddenSet = new Set(hiddenRemoteIds.value);
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      let hidden = 0;
      for (const item of items) {
        const reference = normalizeGDriveBookSource(item.source);
        if (reference.accountSub !== accountSub) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await gdriveBookId(reference)
          || activeIds.has(item.book.id)) continue;
        if (hiddenSet.has(item.book.id)) {
          hidden++;
          continue;
        }
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, folderPath: reference.folderPath });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeGDriveFolderEntries(activeEntries, accountSub, normalizedRoot, isCurrent);
      }
      return { added, total: activeIds.size, hidden };
    });
  }

  async function organizeOneDriveFolderEntries(
    entries: Array<{ id: string; folderPath?: string }>,
    accountId: string,
    rootFolderId: string,
    rootFolderDriveId?: string | null,
    isCurrent = () => true
  ) {
    if (!accountId || !entries.length || !isCurrent()) return false;
    const plan = await planOneDriveFolderCollections(accountId, rootFolderId || 'root', entries, rootFolderDriveId);
    if (!plan.folders.length || !isCurrent()) return false;
    let changed = false;
    await runCollectionMutation(async () => {
      if (!isCurrent()) return;
      const validIds = new Set(library.value.map(book => book.id));
      const filtered = new Map<string, string[]>();
      for (const [folderPath, ids] of plan.booksByPath) {
        const present = ids.filter(id => validIds.has(id));
        if (present.length) filtered.set(folderPath, present);
      }
      if (!filtered.size) return;
      const result = organizeRemoteBooksCollections(collections.value, {
        ...plan,
        booksByPath: filtered,
        rootBookIds: plan.rootBookIds.filter(id => validIds.has(id))
      });
      if (!result.changed) return;
      collections.value = await bookRepository.saveCollections(result.collections);
      if (activeCollectionId.value && !collections.value.some(item => item.id === activeCollectionId.value)) {
        activeCollectionId.value = null;
      }
      error.value = '';
      changed = true;
    }).catch(err => {
      error.value = err.message || t('合集保存失败，请重试');
      console.warn('[HOMURA] OneDrive 目录合集保存失败', err);
      throw err;
    });
    return changed;
  }

  function organizeOneDriveShelfBooks(
    accountId: string,
    rootFolderId: string,
    rootFolderDriveId: string | null = null,
    isCurrent = () => true
  ) {
    return runShelfMutation(async () => {
      if (!accountId || !isCurrent()) return false;
      const normalizedRoot = rootFolderId || 'root';
      const normalizedDrive = rootFolderDriveId || '';
      const entries: Array<{ id: string; folderPath?: string }> = [];
      for (const book of library.value) {
        if (!book.remote) continue;
        const rawSource = await bookRepository.getSource(book.id).catch(() => null) as BookSource | null;
        if (!rawSource || rawSource.kind !== 'onedrive') continue;
        try {
          const reference = normalizeOneDriveBookSource(rawSource);
          if (
            reference.accountId === accountId
            && (reference.rootFolderId || 'root') === normalizedRoot
            && (reference.rootFolderDriveId || '') === normalizedDrive
          ) {
            entries.push({ id: book.id, folderPath: reference.folderPath });
          }
        } catch {
          // 跳过格式不合规的引用
        }
      }
      if (!entries.length || !isCurrent()) return false;
      return organizeOneDriveFolderEntries(entries, accountId, normalizedRoot, rootFolderDriveId, isCurrent);
    });
  }

  function addOneDriveBook(
    book: BookMetadata,
    source: BookSource,
    isCurrent = () => true,
    options: { organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      if (!isCurrent()) {
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        return null;
      }
      const reference = normalizeOneDriveBookSource(source);
      if (!book.remote || book.id !== await onedriveBookId(reference)) throw new Error('云端书籍引用无效');
      const existing = library.value.find(item => item.id === book.id);
      if (existing) {
        unhideRemoteBook(book.id);
        if (book.cover?.startsWith('blob:')) URL.revokeObjectURL(book.cover);
        if (options.organizeByFolder && reference.folderPath) {
          await organizeOneDriveFolderEntries(
            [{ id: existing.id, folderPath: reference.folderPath }],
            reference.accountId,
            reference.rootFolderId || 'root',
            reference.rootFolderDriveId,
            isCurrent
          );
        }
        return existing;
      }
      await addBook(book, reference, { coverThumb: book.coverBlob || null });
      unhideRemoteBook(book.id);
      if (options.organizeByFolder && reference.folderPath) {
        await organizeOneDriveFolderEntries(
          [{ id: book.id, folderPath: reference.folderPath }],
          reference.accountId,
          reference.rootFolderId || 'root',
          reference.rootFolderDriveId,
          isCurrent
        );
      }
      return book;
    });
  }

  function addOneDriveBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    accountId: string,
    rootFolderId: string,
    isCurrent = () => true,
    options: { rootFolderDriveId?: string | null; organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0 };
      if (!isCurrent()) return empty;
      const normalizedRoot = rootFolderId || 'root';
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; folderPath?: string }> = [];
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      for (const item of items) {
        const reference = normalizeOneDriveBookSource(item.source);
        if (reference.accountId !== accountId) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await onedriveBookId(reference)
          || activeIds.has(item.book.id)) continue;
        unhideRemoteBook(item.book.id);
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, folderPath: reference.folderPath });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeOneDriveFolderEntries(activeEntries, accountId, normalizedRoot, options.rootFolderDriveId, isCurrent);
      }
      return { added, total: activeIds.size };
    });
  }

  function syncOneDriveBooks(
    items: Array<{ book: BookMetadata; source: BookSource }>,
    accountId: string,
    rootFolderId: string,
    isCurrent = () => true,
    options: { rootFolderDriveId?: string | null; organizeByFolder?: boolean } = {}
  ) {
    return runShelfMutation(async () => {
      const empty = { added: 0, total: 0, hidden: 0 };
      if (!isCurrent()) return empty;
      const normalizedRoot = rootFolderId || 'root';
      const activeIds = new Set<string>();
      const activeEntries: Array<{ id: string; folderPath?: string }> = [];
      const hiddenSet = new Set(hiddenRemoteIds.value);
      const toAdd: ImportEntry[] = [];
      const existingIds = new Set(library.value.map(book => book.id));
      let hidden = 0;
      for (const item of items) {
        const reference = normalizeOneDriveBookSource(item.source);
        if (reference.accountId !== accountId) continue;
        if (!item.book.remote || !item.book.remoteShelf || item.book.id !== await onedriveBookId(reference)
          || activeIds.has(item.book.id)) continue;
        if (hiddenSet.has(item.book.id)) {
          hidden++;
          continue;
        }
        activeIds.add(item.book.id);
        activeEntries.push({ id: item.book.id, folderPath: reference.folderPath });
        if (!existingIds.has(item.book.id)) {
          toAdd.push({ book: item.book, source: reference, coverThumb: item.book.coverBlob || null });
        }
      }
      if (!isCurrent()) return empty;
      let added = 0;
      if (toAdd.length) {
        const result = await bookRepository.persistBooks(toAdd);
        if (result.saved.length) {
          added = result.saved.length;
          library.value = [
            ...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })),
            ...library.value
          ];
        }
        if (result.failed.length) throw new Error(t('部分远程书籍未能加入书架，请重试'));
      }
      if (options.organizeByFolder && activeEntries.length && isCurrent()) {
        await organizeOneDriveFolderEntries(activeEntries, accountId, normalizedRoot, options.rootFolderDriveId, isCurrent);
      }
      return { added, total: activeIds.size, hidden };
    });
  }

  // 批量导入：整批落盘成功后只替换一次 library，避免每加一本就重排整架。
  async function addBooks(items: ImportEntry[], options: { onSaved?: (book: Book) => unknown | Promise<unknown>; [key: string]: unknown } = {}) {
    if (!items.length) return { saved: [], failed: [] };
    try {
      const result = await bookRepository.persistBooks(items, options);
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
        library.value = [...result.saved.slice().reverse().map(book => toBookMetadata({ ...book, restored: true })), ...library.value];
        void prewarmBookTitleKeys(result.saved);
      }
      return result;
    } catch (err) {
      console.error('[HOMURA] 本地存档批量写入失败', err);
      throw err;
    }
  }

  async function removeBook(id: string) {
    cancelRemoteBookOfflineDownload(id);
    try {
      await bookRepository.deleteBook(id, {
        runExclusive: action => runShelfMutation(() => runCollectionMutation(action)),
        onCommitted: ({ previous }) => {
          const existing = library.value.find(b => b.id === id);
          if (previous?.kind === 'webdav' || previous?.kind === 'gdrive' || previous?.kind === 'onedrive' || existing?.remote) {
            hideRemoteBook(id);
          }
          sampleSources.delete(id);
          library.value = library.value.filter(b => b.id !== id);
          collections.value = moveCollectionBooks(collections.value, [id], null);
          forgetBookCover(id);
          if (progressMap.value[id]) {
            const next = { ...progressMap.value };
            delete next[id];
            progressMap.value = next;
          }
        }
      });
    } catch (err) {
      error.value = (err as Error).message || t('移除书本失败，请重试');
      console.error('[HOMURA] 移除书本失败', err);
      throw err;
    }
  }

  async function clearShelf() {
    return bookRepository.clearShelf({
      runExclusive: action => runShelfMutation(() => runCollectionMutation(action)),
      onCommitted: () => {
        sampleSources.clear();
        library.value = [];
        forgetBookCovers();
        progressMap.value = {};
        collections.value = [];
        activeCollectionId.value = null;
        error.value = '';
      }
    }).catch(err => {
      error.value = err.message || t('清空书架失败，请重试');
      console.warn('[HOMURA] 清空书架失败', err);
      throw err;
    });
  }

  async function clearProgress() {
    try {
      await bookRepository.clearProgress();
      progressMap.value = {};
    } catch (err) {
      console.error('[HOMURA] 清空阅读进度失败', err);
      throw err;
    }
  }

  async function resetBookProgress(id: string) {
    return runShelfMutation(async () => {
      if (!id.startsWith('demo_')) await bookRepository.deleteProgress(id);
      if (progressMap.value[id]) {
        const next = { ...progressMap.value };
        delete next[id];
        progressMap.value = next;
      }
    });
  }

  async function updateBookInfo(id: string, info: { title: string; author?: string }) {
    const title = info.title.trim();
    if (!title) throw new Error(t('输入书名'));
    const author = info.author?.trim() ?? '';
    return runShelfMutation(async () => {
      const book = library.value.find(item => item.id === id);
      if (!book) throw new Error(t('书本已从书架移除'));
      const patch: Partial<BookMetadata> = { title, author };
      if (!id.startsWith('demo_')) await bookRepository.updateBookMeta(id, patch);
      const updated = { ...book, ...patch };
      touchBook(updated);
      void prewarmBookTitleKeys([updated]);
      return updated;
    });
  }

  function touchBook(book: BookMetadata) {
    const idx = library.value.findIndex(b => b.id === book.id);
    if (idx === -1) return;
    const next = library.value.slice();
    next[idx] = toBookMetadata(book);
    library.value = next;
  }

  function updateReadMetadata({ id, type, format, pageCount, coverBlob, author }: BookMetadata) {
    const book = library.value.find(item => item.id === id);
    if (!book) return;
    if (coverBlob && !coverFor(book) && !hasStoredBookCover(book)) replaceBookCover(id, coverBlob, true);
    if (type !== book.type || format !== book.format || pageCount !== book.pageCount || (author && author !== book.author)) {
      touchBook({ ...book, type, format, pageCount, author: author ?? book.author });
    }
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
      const covers = await bookRepository.updateBookCover(id, blob);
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
      if (!id.startsWith('demo_')) await bookRepository.updateBookFavorite(id, favorite);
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
    const covers = await bookRepository.readBookCovers(id);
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
      await bookRepository.updateBookMeta(id, patch);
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
    const restored = await bookRepository.restoreLibrary();
    progressMap.value = await loadProgressMap();
    if (restored === null) return false;
    sampleSources.clear();
    library.value = restored;
    collections.value = restoreCollections(await bookRepository.listCollections(), restored);
    if (restored.length === 0 && collections.value.length === 0) {
      addSampleBook(createDemoNovel);
      addSampleBook(createDemoManga);
    }
    void prewarmBookTitleKeys([...library.value, ...collections.value]);
    return restored.length > 0;
  }

  async function refreshSyncedMetadata() {
    await Promise.all([collectionQueue, favoriteQueue]);
    const snapshot = await bookRepository.readSyncSnapshot();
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
    typeFilter,
    statusFilter,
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
    addRemoteBooks,
    syncRemoteBooks,
    organizeRemoteShelfBooks,
    migrateLegacyRemoteRootCollection,
    addGDriveBook,
    addGDriveBooks,
    syncGDriveBooks,
    organizeGDriveShelfBooks,
    addOneDriveBook,
    addOneDriveBooks,
    syncOneDriveBooks,
    organizeOneDriveShelfBooks,
    hiddenRemoteIds,
    hiddenRemoteCount,
    hiddenWebDavCount,
    hiddenGDriveCount,
    hiddenOneDriveCount,
    restoreHiddenRemoteBooks,
    addBooks,
    addSampleBook,
    sampleSourceFor,
    updateReadMetadata,
    removeBook,
    clearShelf,
    clearProgress,
    resetBookProgress,
    updateBookInfo,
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
    refreshSyncedMetadata,
    offlineDownloadProgress,
    downloadRemoteBookOffline,
    cancelRemoteBookOfflineDownload,
    removeRemoteBookOffline,
    downloadRemoteBooksOffline,
    removeRemoteBooksOffline
  };
});
