/* ============================================================================
   HOMURA · 导入引擎（Composable）
   ----------------------------------------------------------------------------
   文件选择、文件夹选择、拖拽导入，以及 File System Access 句柄采集。
   ========================================================================== */

import { t } from './useI18n.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useImportProgressStore, importFailureReason, isImportFailureRetryable } from '../stores/importProgress.ts';
import { useDuplicateImport } from './useDuplicateImport.ts';
import { useShelfDialogs } from './useShelfDialogs.ts';
import { planFolderCollections, planImportFolders, importFolderPath, availableCollectionName, collectionNameError, type ImportFolder } from '../services/collections.ts';
import { findSameTitleBook, normalizeBookTitle } from '../services/bookTitles.ts';
import { HomuraStore } from '../services/storage.ts';
import { formatBytes, isAndroid } from '../services/platform.ts';
import { parseCbzFileLazy, parseTxtFile, parseMobiFileLazy, parseMobiNativeMetadataLazy, parseMobiRangeLazy, parseMarkdownFile, parsePdfFileLazy, buildImageFolderBooks, discardParsedBook, isJunkImagePath } from '../services/parsers.ts';
import { NATIVE_MOBI_MAX_BYTES } from '../services/mobi.ts';
import { createNativeMangaManifest, makeEpubId, parseEpubFile } from '../services/epubParser.ts';
import { makeChmId, parseChmNativeArchive } from '../services/chmParser.ts';
import { canUseNativeChm } from '../services/nativeChm.ts';
import {
  buildReferencedImageBook,
  makeFileSource,
  makeFolderSource,
  stageNativeFileSource,
  stageNativePathSource
} from '../services/restore.ts';
import {
  canUseNativeArchive,
  canUseNativePdf,
  closeNativeArchive,
  NATIVE_ONLY_ARCHIVE_BYTES,
  openNativePdf,
  releaseNativeArchiveSession,
  shouldFallbackNativeArchive
} from '../services/nativeArchive.ts';
import { canUseNativeStorage, openNativeStorageRangeSource, removeNativeBookDir } from '../services/nativeStorage.ts';
import {
  isAndroidContentUri,
  isNativeImportFile,
  makeNativeImportFile,
  materializeNativeImportFile,
  materializeStagedNativeImportFile,
  pickNativeImportPaths,
  pickNativeUriImportFolder,
  pickNativeUriImportFiles,
  scanNativeImportPaths,
  shouldFallbackNativeImport
} from '../services/nativeImport.ts';
import { createCoverThumbnail } from '../services/coverThumb.ts';
import { releaseReadingResources } from '../services/readingSession.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import { NativeErrorCode } from '../services/nativeRuntime.ts';
import { fingerprintNativeReference, openNativeReferenceSource, pickNativeReferenceFiles, pickNativeReferenceFolder, readNativeReferenceFile } from '../services/nativeReference.ts';
import { releaseUnusedReferences } from '../services/bookStorage.ts';
import { parseRangeBook } from '../services/rangeBook.ts';
import { buildManagedNovel, canStoreManagedNovel, makeManagedNovelSource } from '../services/managedBook.ts';
import { fingerprintSource } from '../services/syncIdentity.ts';
import type { Book, BookSource } from '../types.ts';


/** 导入任务：一个待解析的源（单文件 / 图片文件夹分组） */
interface ImportTask {
  kind: string;
  file?: ImportFile;
  group?: {
    book: Book;
    folderName: string;
    files: ImportFile[];
  };
  title?: string;
  titleIsReliable?: boolean;
  size?: number;
  failureReason?: string;
  failureRetryable?: boolean;
  order?: number;
  duplicateApprovedTitleKey?: string;
}

/** 带自定义附加字段的 File（拖拽 / 目录句柄采集时挂上的相对路径与句柄） */
type ImportFile = File & {
  customRelativePath?: string;
  webkitRelativePath?: string;
  customHandle?: FileSystemFileHandle | null;
  nativePath?: string;
  nativeReference?: string;
};

/** 批次耗时统计 */
interface ImportMetrics {
  files: number;
  tasks: number;
  importTasks: number;
  concurrency: number;
  commitBatchSize: number;
  commitBatches: number;
  saved: number;
  skipped: number;
  failed: number;
  parseFailed: number;
  nativeTasks: number;
  stageMs: number;
  nativeStageMs: number;
  readMs: number;
  parseMs: number;
  coverMs: number;
  idbMs: number;
  sqliteMs: number;
  commitMs: number;
  startedAt: number;
}

/** 已准备好的待入库条目 */
interface Prepared {
  book: Book;
  source: BookSource;
  coverThumb?: Blob | null;
  [key: string]: unknown;
}

/** 重复导入会话（来自 useDuplicateImport） */
interface DuplicateSession {
  confirmDuplicates: (items: { title?: string; existingTitle?: string; count: number }[]) => Promise<boolean>;
  confirmDuplicate: (book: Book, existingBook: Book) => Promise<boolean>;
  hide: () => void;
  close: () => void;
}

/** File System Access 目录/文件句柄（最小结构） */
interface FsDirectoryHandle {
  name: string;
  kind?: string;
  entries: () => AsyncIterableIterator<[string, FsFileHandle]>;
}
interface FsFileHandle {
  kind: string;
  name?: string;
  getFile: () => Promise<File>;
  entries?: () => AsyncIterableIterator<[string, FsFileHandle]>;
}

/** webkitGetAsEntry 返回的文件 / 目录条目（最小结构） */
interface FsEntry {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file: (onSuccess: (file: File) => void, onError?: () => void) => void;
  createReader: () => {
    readEntries: (onSuccess: (entries: FsEntry[]) => void, onError?: () => void) => void;
  };
}

let quotaWarned = false;
let activeImportBatch: Promise<unknown> | null = null;
const pendingFingerprintQueue: string[] = [];
const queuedFingerprintIds = new Set<string>();
let fingerprintBackfillTimer: ReturnType<typeof setTimeout> | null = null;
let fingerprintBackfillRunning = false;

function scheduleReferenceFingerprintBackfill(bookIds: string[]) {
  if (!bookIds.length) return;
  for (const id of bookIds) {
    if (!id || queuedFingerprintIds.has(id)) continue;
    queuedFingerprintIds.add(id);
    pendingFingerprintQueue.push(id);
  }
  if (fingerprintBackfillRunning || fingerprintBackfillTimer !== null) return;
  const scheduleNext = (delayMs: number) => {
    fingerprintBackfillTimer = setTimeout(() => {
      fingerprintBackfillTimer = null;
      void drainReferenceFingerprintBackfill(scheduleNext);
    }, delayMs);
  };
  scheduleNext(1500);
}

async function drainReferenceFingerprintBackfill(scheduleNext: (delayMs: number) => void) {
  if (fingerprintBackfillRunning) return;
  if (activeImportBatch) {
    if (pendingFingerprintQueue.length > 0) scheduleNext(1500);
    return;
  }
  fingerprintBackfillRunning = true;
  try {
    while (pendingFingerprintQueue.length > 0) {
      if (activeImportBatch) break;
      const id = pendingFingerprintQueue.shift()!;
      queuedFingerprintIds.delete(id);
      try {
        const source = await HomuraStore.getSource(id) as BookSource | null;
        if (source?.nativeReference && !source.contentFingerprint) {
          const fingerprint = await fingerprintNativeReference(source.nativeReference);
          await HomuraStore.updateSourceContentFingerprint(id, source.nativeReference, fingerprint);
        }
      } catch {
        // 后台指纹补算失败静默忽略，SmartStorage / WebDAV 会在需要时按需重算。
      }
      if (pendingFingerprintQueue.length > 0) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
    }
  } finally {
    fingerprintBackfillRunning = false;
    if (pendingFingerprintQueue.length > 0 && fingerprintBackfillTimer === null) {
      scheduleNext(1500);
    }
  }
}
interface FolderImport {
  folders: ImportFolder[];
  sourceKey: string;
}
const retryFolderImports = new WeakMap<ImportFile, FolderImport>();
const managedImportFiles = new WeakSet<ImportFile>();
const IMPORT_TIMING_ENABLED = !!import.meta.env?.DEV;
const LARGE_FILE_BYTES = 64 * 1024 * 1024;
const VERY_LARGE_FILE_BYTES = 256 * 1024 * 1024;
const DESKTOP_IMPORT_CONCURRENCY = 4;
const ANDROID_IMPORT_CONCURRENCY = 2;
const DESKTOP_COMMIT_BATCH_SIZE = 20;
const ANDROID_COMMIT_BATCH_SIZE = 10;
const LARGE_COMMIT_BATCH_SIZE = 8;
const VERY_LARGE_COMMIT_BATCH_SIZE = 4;
const DESKTOP_COMMIT_MAX_BYTES = 256 * 1024 * 1024;
const ANDROID_COMMIT_MAX_BYTES = 96 * 1024 * 1024;

const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? () => performance.now()
  : () => Date.now();

function importTitleFromFileName(name: string | null | undefined) {
  return String(name || '')
    .replace(/(\.kepub)?\.epub$/i, '')
    .replace(/\.[^.]+$/, '');
}

function createImportMetrics(files: File[], tasks: ImportTask[]) {
  return {
    files: files.length,
    tasks: tasks.length,
    importTasks: tasks.length,
    concurrency: 1,
    commitBatchSize: 1,
    commitBatches: 0,
    saved: 0,
    skipped: 0,
    failed: 0,
    parseFailed: 0,
    nativeTasks: tasks.filter((task: ImportTask) => (
      isNativeImportFile(task.file)
      || (task.group?.files || []).some((file: File) => isNativeImportFile(file))
    )).length,
    stageMs: 0,
    nativeStageMs: 0,
    readMs: 0,
    parseMs: 0,
    coverMs: 0,
    idbMs: 0,
    sqliteMs: 0,
    commitMs: 0,
    startedAt: now()
  };
}

function isImportTimingEnabled() {
  if (IMPORT_TIMING_ENABLED) return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem('homura_import_timing') === '1';
  } catch {
    return false;
  }
}

function logImportMetrics(metrics: ImportMetrics, savedCount: number) {
  if (!isImportTimingEnabled()) return;
  // 阶段耗时是各任务耗时之和，并发导入时会大于实际 wall time。
  const payload = {
    files: metrics.files,
    tasks: metrics.tasks,
    importTasks: metrics.importTasks,
    concurrency: metrics.concurrency,
    commitBatchSize: metrics.commitBatchSize,
    commitBatches: metrics.commitBatches,
    saved: savedCount,
    skipped: metrics.skipped,
    failed: metrics.failed,
    parseFailed: metrics.parseFailed,
    nativeTasks: metrics.nativeTasks,
    totalMs: Math.round(now() - metrics.startedAt),
    stageMs: Math.round(metrics.stageMs),
    nativeStageMs: Math.round(metrics.nativeStageMs),
    readMs: Math.round(metrics.readMs),
    parseMs: Math.round(metrics.parseMs),
    coverMs: Math.round(metrics.coverMs),
    idbMs: Math.round(metrics.idbMs),
    sqliteMs: Math.round(metrics.sqliteMs),
    commitMs: Math.round(metrics.commitMs)
  };
  console.info('[HOMURA][import] 批次耗时', payload);
}

function buildImportTasks(files: File[]) {
  const tasks: ImportTask[] = [];
  const addFileTasks = (list: File[], kind: string, titleIsReliable = true) => {
    for (const file of list) {
      tasks.push({
        kind,
        file,
        title: importTitleFromFileName(file.name),
        titleIsReliable,
        size: file.size || 0
      });
    }
  };

  // EPUB / MOBI 的书名来自容器元数据，不能拿文件名直接断定同名。
  addFileTasks(files.filter((f: File) => /\.epub$/i.test(f.name)), 'epub', false);
  addFileTasks(files.filter((f: File) => /\.pdf$/i.test(f.name)), 'pdf');
  addFileTasks(files.filter((f: File) => /\.(cbz|zip)$/i.test(f.name)), 'archive');
  addFileTasks(files.filter((f: File) => /\.(mobi|prc|azw|azw3|kf8)$/i.test(f.name)), 'mobi', false);
  addFileTasks(files.filter((f: File) => /\.chm$/i.test(f.name)), 'chm', false);
  addFileTasks(files.filter((f: File) => /\.md$/i.test(f.name)), 'markdown');
  addFileTasks(files.filter((f: File) => /\.txt$/i.test(f.name)), 'txt');

  // macOS 打包留下的 __MACOSX / ._* 不是真正的页面，提前剔掉免得白读内存。
  const imgFiles = files.filter((f: ImportFile) => f.type.startsWith('image/') || /\.(jpg|jpeg|jfif|png|webp|gif|avif|bmp)$/i.test(f.name))
    .filter((f: ImportFile) => !isJunkImagePath(f.customRelativePath || f.webkitRelativePath || f.name));
  for (const group of buildImageFolderBooks(imgFiles) as unknown as NonNullable<ImportTask['group']>[]) {
    tasks.push({
      kind: 'images',
      group,
      title: group.folderName,
      titleIsReliable: true,
      size: group.files.reduce((total: number, file: File) => total + (file.size || 0), 0)
    });
  }
  return tasks;
}

function chooseImportConcurrency(tasks: ImportTask[]) {
  if (tasks.length <= 1) return 1;
  const maxSize = tasks.reduce((max: number, task: ImportTask) => Math.max(max, task.size || 0), 0);
  if (isAndroid) return maxSize > 32 * 1024 * 1024 ? 1 : ANDROID_IMPORT_CONCURRENCY;
  if (maxSize > VERY_LARGE_FILE_BYTES) return 2;
  if (maxSize > LARGE_FILE_BYTES) return 3;
  return Math.min(DESKTOP_IMPORT_CONCURRENCY, tasks.length);
}

function chooseCommitBatchSize(tasks: ImportTask[]) {
  if (tasks.length <= 1) return 1;
  const maxSize = tasks.reduce((max: number, task: ImportTask) => Math.max(max, task.size || 0), 0);
  const countCap = isAndroid
    ? (maxSize > 32 * 1024 * 1024 ? VERY_LARGE_COMMIT_BATCH_SIZE : ANDROID_COMMIT_BATCH_SIZE)
    : maxSize > VERY_LARGE_FILE_BYTES
      ? VERY_LARGE_COMMIT_BATCH_SIZE
      : maxSize > LARGE_FILE_BYTES
        ? LARGE_COMMIT_BATCH_SIZE
        : Math.min(DESKTOP_COMMIT_BATCH_SIZE, tasks.length);
  const byteCap = isAndroid ? ANDROID_COMMIT_MAX_BYTES : DESKTOP_COMMIT_MAX_BYTES;
  let count = 0;
  let bytes = 0;
  for (const task of tasks) {
    if (count >= countCap) break;
    const size = task.size || 0;
    if (count > 0 && bytes + size > byteCap) break;
    bytes += size;
    count++;
  }
  return Math.max(1, count);
}

// 有界滚动并发池：同一批任务按原始 index 回填结果，提交顺序不随完成先后变化。
// 原生导入失败需要整批交给用户重选，必须等已在跑的任务收尾，避免后台继续写盘。
async function runPool<T, R>(items: T[], concurrency: number, worker: (item: T, index: number) => Promise<R>, onError: ((err: unknown, item: T, index: number) => void) | null, shouldStop = () => false) {
  const results: (R | null)[] = new Array(items.length);
  let next = 0;
  let fatalError: (Error & { partialResults?: (R | null)[] }) | null = null;
  async function lane() {
    while (!fatalError && !shouldStop() && next < items.length) {
      const index = next++;
      try {
        results[index] = await worker(items[index], index);
      } catch (err: unknown) {
        if ((err as { nativeImportFallback?: boolean })?.nativeImportFallback) {
          fatalError = fatalError || (err as Error & { partialResults?: (R | null)[] });
          return;
        }
        console.warn('[HOMURA] 导入预处理任务失败', err);
        results[index] = null;
        onError?.(err, items[index], index);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, lane));
  if (fatalError) {
    (fatalError as Error & { partialResults?: (unknown | null)[] }).partialResults = results.filter(Boolean);
    throw fatalError;
  }
  return results;
}

async function discardPreparedResults(preparedList: (Prepared | null)[] | null | undefined) {
  for (const prepared of preparedList || []) {
    if (prepared?.book) await discardParsedBook(prepared.book).catch(() => {});
  }
}

// 移动端原文件会整份落盘，配额比桌面更容易吃满，导入后检查一次
async function warnIfStorageTight() {
  if (quotaWarned) return;
  const info = await HomuraStore.estimateStorage();
  if (!info || !info.quota) return;
  const free = info.quota - info.usage;
  if (info.ratio >= 0.85 || free < 200 * 1024 * 1024) {
    quotaWarned = true;
    console.warn(`[HOMURA] 存储空间紧张：已用 ${formatBytes(info.usage)} / ${formatBytes(info.quota)}`);
  }
}

export function useImporter() {
  const shelf = useShelfStore();
  const settings = useSettingsStore();
  const importProgress = useImportProgressStore();
  const { createDuplicateSession } = useDuplicateImport();
  const { askShelfDialog } = useShelfDialogs();

  function taskFiles(task: ImportTask | null | undefined): ImportFile[] {
    if (!task) return [];
    if (task.group?.files?.length) return task.group.files.slice();
    return task.file ? [task.file] : [];
  }

  function markTaskFailure(task: ImportTask | null | undefined, error: unknown) {
    if (!task || task.failureReason) return;
    task.failureReason = importFailureReason(error);
    task.failureRetryable = isImportFailureRetryable(error);
  }

  function recordTaskFailure(task: ImportTask | null | undefined, error: unknown, fallbackName = '') {
    const reason = task?.failureReason || importFailureReason(error);
    importProgress.recordFailure({
      name: task?.title || fallbackName || t('未命名文件'),
      reason,
      kind: task?.kind || '',
      files: taskFiles(task),
      order: task?.order,
      retryable: task?.failureRetryable ?? isImportFailureRetryable(error)
    });
  }

  function handleFiles(fileList: FileList | ImportFile[] | Array<ReturnType<typeof makeNativeImportFile>> | null, { offerCollection = false, targetId = shelf.activeCollectionId, sourceKey = '', folderSelection = false, retry = false }: { offerCollection?: boolean; targetId?: string | null; sourceKey?: string; folderSelection?: boolean; retry?: boolean } = {}) {
    if (!fileList || fileList.length === 0) return;
    const selected = Array.from(fileList as ArrayLike<ImportFile>);
    const references = selected.flatMap(file => file.nativeReference ? [file.nativeReference] : []);
    const files = selected.filter(file => !file.name.startsWith('.'));
    const releaseUnkept = async (tokens: string[]) => {
      const retryTokens = new Set((importProgress.retryFiles as ImportFile[]).map(file => file.nativeReference));
      await releaseUnusedReferences(tokens.filter(token => !retryTokens.has(token))).catch(error => {
        console.warn('[HOMURA] 释放未使用的导入授权失败', error);
      });
    };
    // useImporter 会被 App 与 DragOverlay 分别实例化，锁必须放在模块级；
    // 否则拖拽入口能绕过锁，第二批会覆盖当前进度。
    if (activeImportBatch || importProgress.isRunning || !files.length) {
      if (!retry && references.length) return runShelfMutation(() => releaseUnkept(references));
      return;
    }

    // 所有导入入口与清空书架共用互斥队列，防止同名漏判和源文件删除竞态。
    activeImportBatch = runShelfMutation(async () => {
      const previousRetries = (importProgress.retryFiles as ImportFile[]).flatMap(file => file.nativeReference ? [file.nativeReference] : []);
      try {
        return await importBatch(files, targetId, { offerCollection, sourceKey, folderSelection, retry });
      } finally {
        if (references.length || previousRetries.length) await releaseUnkept([...references, ...previousRetries]);
      }
    }).catch(err => {
      console.error('[HOMURA] 导入失败', err);
      throw err;
    }).finally(() => {
      activeImportBatch = null;
    });
    return activeImportBatch;
  }

  function retryFailed() {
    const files = importProgress.retryFiles.slice();
    if (!files.length) return;
    return handleFiles(files, { targetId: importProgress.targetId, retry: true });
  }

  async function importFolderBooks(files: ImportFile[], folderImport: FolderImport, { retry = false } = {}) {
    const booksByPath = new Map<string, string[]>();
    const collectionPaths = new Set(folderImport.folders.map(folder => folder.path));
    for (const file of files) {
      // 同一 File 对象也会交给失败重试，保留原批次的目录映射。
      retryFolderImports.set(file, folderImport);
    }
    try {
      return await importFiles(files, {
        targetId: null,
        targetLabel: t('按目录导入'),
        retry,
        onSaved: (book, task) => {
          const file = task.file ?? task.group?.files[0];
          if (!file) return;
          const path = importFolderPath(file);
          if (!collectionPaths.has(path)) return;
          const ids = booksByPath.get(path) ?? [];
          if (!booksByPath.has(path)) booksByPath.set(path, ids);
          ids.push(book.id);
        }
      });
    } finally {
      if (booksByPath.size) {
        await shelf.organizeImportedFolders(folderImport.folders, booksByPath, folderImport.sourceKey);
      }
    }
  }

  async function importBatch(files: ImportFile[], targetId: string | null, { offerCollection, sourceKey, folderSelection, retry }: { offerCollection: boolean; sourceKey: string; folderSelection: boolean; retry: boolean }) {
    const targetLabel = targetId
      ? (shelf.collections.find(item => item.id === targetId)?.title || t('全部作品'))
      : t('全部作品');
    // 返回本批实际入架的书籍 id，调用方靠它判断导入结果；别把返回值吞在这里。
    const importIntoCurrent = async () => {
      const ids = await importFiles(files, { targetId, targetLabel, retry });
      if (ids.length && targetId && shelf.collections.some(item => item.id === targetId)) await shelf.moveBooks(ids, targetId);
      return ids;
    };
    if (retry) {
      const folderImport = retryFolderImports.get(files[0]);
      return folderImport ? importFolderBooks(files, folderImport, { retry: true }) : importIntoCurrent();
    }
    if (!folderSelection && !settings.importCollectionPrompt) return importIntoCurrent();
    const plan = planFolderCollections(files);
    if (plan.hasDirectories) {
      const folders = planImportFolders(plan.groups);
      if (folders.length === 0) return importIntoCurrent();
      const shelfBookCount = plan.bookCount - folders.reduce((total, folder) => total + folder.bookCount, 0);
      const create = await askShelfDialog({
        kind: 'folder', title: t('预览导入目录'), bookCount: plan.bookCount,
        shelfBookCount, folders
      });
      if (create === null) return [];
      if (!create) return importIntoCurrent();
      return importFolderBooks(plan.groups.flatMap(group => group.files), {
        folders, sourceKey: sourceKey || crypto.randomUUID()
      });
    }
    if (plan.bookCount < 2 || !offerCollection || targetId) return importIntoCurrent();
    const create = await askShelfDialog({
      kind: 'folder', title: t('为导入内容创建书库？'),
      bookCount: plan.bookCount,
      message: t('检测到 {0} 本作品。可以{1}，也可以直接导入。', { 0: plan.bookCount, 1: t('将这批作品放进一个新书库') })
    });
    if (create === null) return [];
    if (!create) return importIntoCurrent();
    const reserved = [...shelf.collections];
    const groups: { path?: string; bookCount: number; title?: string; files: ImportFile[] }[] = [];
    // 所有名称确认后才导入；中途取消不会留下半批书库。
    for (const group of plan.groups) {
      const message = group.path ? t('目录：{0} · {1} 本作品', { 0: group.path, 1: group.bookCount }) : t('{0} 本作品', { 0: group.bookCount });
      const title = await askShelfDialog({ kind: 'name', title: t('创建导入书库'), message, initialName: availableCollectionName(group.title, reserved), validate: (name: string) => collectionNameError(name, reserved) }) as string | null;
      if (title === null) return [];
      reserved.push({ title } as unknown as (typeof reserved)[number]);
      groups.push({ ...group, title } as unknown as (typeof groups)[number]);
    }
    const savedIds: string[] = [];
    for (const group of groups) {
      const ids = await importFiles(group.files, {
        targetId: '',
        targetLabel: t('新建书库「{0}」', { 0: group.title })
      });
      if (!ids.length) continue;
      savedIds.push(...ids);
      const collection = await shelf.createCollection(group.title ?? '');
      await shelf.moveBooks(ids, collection.id);
    }
    shelf.activeCollectionId = null;
    return savedIds;
  }

  // 导入前只按文件名快速识别可能的同名书，避免重复文件也走完整解析。
  async function preflightDuplicateTasks(tasks: ImportTask[], duplicateSession: DuplicateSession) {
    if (!tasks.length || !shelf.library.length) {
      return { tasks, skipped: 0 };
    }
    const knownByTitle = new Map<string, Book>();
    for (const book of shelf.library) {
      const key = normalizeBookTitle(book.title);
      if (key && !knownByTitle.has(key)) knownByTitle.set(key, book);
    }

    const groups = new Map<string, { key: string; title?: string; existingTitle?: string; tasks: ImportTask[] }>();
    for (const task of tasks) {
      if (!task.titleIsReliable) continue;
      const key = normalizeBookTitle(task.title);
      const existing = key ? knownByTitle.get(key) : null;
      if (!existing) continue;
      let group = groups.get(key);
      if (!group) {
        group = { key, title: task.title, existingTitle: existing.title, tasks: [] };
        groups.set(key, group);
      }
      group.tasks.push(task);
    }
    if (!groups.size) return { tasks, skipped: 0 };

    const list = [...groups.values()];
    const keep = await duplicateSession.confirmDuplicates(list.map(group => ({
      title: group.title,
      existingTitle: group.existingTitle,
      count: group.tasks.length
    })));
    duplicateSession.hide();
    if (keep) {
      // 只对参与预检的任务免掉后续同名弹窗；其它格式的真实书名仍要单独判断。
      for (const group of list) {
        for (const task of group.tasks) task.duplicateApprovedTitleKey = group.key;
      }
      return { tasks, skipped: 0 };
    }

    const skippedTasks = new Set(list.flatMap(group => group.tasks));
    for (const task of skippedTasks) {
      if (task.kind === 'images' && task.group?.book) await discardParsedBook(task.group.book);
    }
    return {
      tasks: tasks.filter((task: ImportTask) => !skippedTasks.has(task)),
      skipped: skippedTasks.size
    };
  }

  async function prepareEpubTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    let file = task.file!;
    const bookId = makeEpubId();
    let source = makeFileSource(file);
    let nativePath = '';
    importProgress.setPhase('read');

    // 原生 EPUB 先流式落到 AppData。解析只读 spine 文本和封面，
    // 大画集不再把整个压缩包搬进 WebView 内存。
    if (canUseNativeArchive()) {
      const started = now();
      const viaNativePath = isNativeImportFile(file);
      try {
        const staged = viaNativePath
          ? await stageNativePathSource(bookId, file)
          : await stageNativeFileSource(bookId, file);
        source = staged as BookSource;
        nativePath = staged.nativePath;
        if (viaNativePath) metrics.nativeStageMs += now() - started;
      } catch (err) {
        if (file.size > NATIVE_ONLY_ARCHIVE_BYTES || !shouldFallbackNativeImport(err)) {
          console.warn('[HOMURA] 原生 EPUB 预存被拒绝', err);
          // 安全、超限或大型压缩包的原生失败都不会回退；已写一半的 AppData 也要回收，
          // 否则会留下没有书目指向的孤儿文件。
          await removeNativeBookDir(bookId).catch(() => {});
          markTaskFailure(task, err);
          return null;
        }
        // Android 的 content:// 授权只存在于当前选择会话。普通复制失败时
        // 交给系统文件输入重选；安全与超限错误仍由上面的分支终止。
        if (isAndroidContentUri(file.nativePath)) {
          await removeNativeBookDir(bookId).catch(() => {});
          (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
          throw err;
        }
        console.warn('[HOMURA] 原生 EPUB 预存失败，沿用 JSZip', err);
        await removeNativeBookDir(bookId).catch(() => {});
        if (isNativeImportFile(file)) {
          const readStarted = now();
          try {
            file = await materializeNativeImportFile(file);
          } catch (readError) {
            console.warn('[HOMURA] 读取原生 EPUB 失败', readError);
            markTaskFailure(task, readError);
            return null;
          } finally {
            metrics.readMs += now() - readStarted;
          }
          source = makeFileSource(file);
        }
      } finally {
        metrics.stageMs += now() - started;
      }
    }

    const parseStarted = now();
    let book: Book | null = null;
    const parseOptions = {
      id: bookId,
      name: file.name,
      nativePath,
      archiveSize: source.size,
      loadFallbackFile: nativePath
        ? () => file.nativeReference
          ? readNativeReferenceFile(file.nativeReference, source)
          : materializeStagedNativeImportFile(file, nativePath)
        : undefined
    };
    const parseFullEpub = () => parseEpubFile(file, parseOptions);
    importProgress.setPhase('parse');
    let parseFailure: unknown = null;
    try {
      let metadataError: unknown = null;
      try {
        book = await parseEpubFile(file, { ...parseOptions, metadataOnly: true });
      } catch (err) {
        metadataError = err;
        parseFailure = err;
      }

      if (metadataError) {
        const metadataCode = (metadataError as { code?: string }).code;
        const canRetryFull = metadataCode !== NativeErrorCode.SECURITY_LIMIT
          && metadataCode !== NativeErrorCode.LIMIT_EXCEEDED
          && metadataCode !== NativeErrorCode.CANCELLED
          && (source.size || file.size) <= NATIVE_ONLY_ARCHIVE_BYTES;
        if (!canRetryFull) {
          console.warn('[HOMURA] EPUB 被安全或限额规则拒绝，不再回退', metadataError);
        } else {
          try {
            book = await parseFullEpub();
          } catch (fullError) {
            console.warn('[HOMURA] EPUB 解析失败', fullError);
            parseFailure = fullError;
          }
        }
      } else if (book?.needsFullParse || (book?.type === 'manga' && !book.pageItems?.length)
        || (book?.type === 'epub' && managedImportFiles.has(task.file!))) {
        if (IMPORT_TIMING_ENABLED) console.info('[HOMURA] EPUB 元数据采样不足，回退全量解析');
        try {
          book = await parseFullEpub();
        } catch (fullError) {
          if (book?.needsFullParse) {
            console.warn('[HOMURA] EPUB 解析失败', fullError);
            parseFailure = fullError;
            book = null;
          } else {
            // 漫画索引失败时仍允许入架，首次打开会回退到完整解析。
            console.warn('[HOMURA] EPUB 漫画页清单生成失败，保留元数据', fullError);
          }
        }
      }
    } finally {
      metrics.parseMs += now() - parseStarted;
    }
    if (!book) {
      markTaskFailure(task, parseFailure || new Error(t('无法解析 EPUB')));
      if (nativePath) await removeNativeBookDir(bookId).catch(() => {});
      return null;
    }
    book.nativeArchiveStaged = !!nativePath && !file.nativeReference;
    const pageManifest = createNativeMangaManifest(book);
    if (pageManifest) source = { ...source, nativePageManifest: pageManifest } as BookSource;
    return { book, source };
  }

  async function prepareArchiveTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    let file = task.file!;
    const bookId = `cbz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    let source: BookSource = makeFileSource(file);
    let nativePath = '';
    importProgress.setPhase('read');

    // 先把原文件流式落到 AppData，再让原生后端从路径随机读取；
    // 这样不会先用 JSZip 把整本压缩包读进 WebView。
    if (canUseNativeArchive()) {
      const started = now();
      const viaNativePath = isNativeImportFile(file);
      try {
        const staged = viaNativePath
          ? await stageNativePathSource(bookId, file)
          : await stageNativeFileSource(bookId, file);
        source = staged as BookSource;
        nativePath = staged.nativePath as string;
        if (viaNativePath) metrics.nativeStageMs += now() - started;
      } catch (err) {
        if (file.size > NATIVE_ONLY_ARCHIVE_BYTES || !shouldFallbackNativeImport(err)) {
          console.warn('[HOMURA] 原生压缩包预存被拒绝', err);
          await removeNativeBookDir(bookId).catch(() => {});
          markTaskFailure(task, err);
          return null;
        }
        if (isAndroidContentUri(file.nativePath)) {
          await removeNativeBookDir(bookId).catch(() => {});
          (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
          throw err;
        }
        console.warn('[HOMURA] 原生压缩包预存失败，沿用 JSZip', err);
        await removeNativeBookDir(bookId).catch(() => {});
        if (isNativeImportFile(file)) {
          const readStarted = now();
          try {
            file = await materializeNativeImportFile(file);
          } catch (readError) {
            console.warn('[HOMURA] 读取原生压缩包失败', readError);
            markTaskFailure(task, readError);
            return null;
          } finally {
            metrics.readMs += now() - readStarted;
          }
          source = makeFileSource(file);
        }
      } finally {
        metrics.stageMs += now() - started;
      }
    }

    const parseStarted = now();
    let book: Book | null = null;
    importProgress.setPhase('parse');
    try {
      book = await parseCbzFileLazy(file, {
        id: bookId,
        name: file.name,
        nativePath,
        archiveSize: source.size,
        staged: !!nativePath && !file.nativeReference,
        loadFallbackFile: nativePath
          ? () => file.nativeReference
            ? readNativeReferenceFile(file.nativeReference, source)
            : materializeStagedNativeImportFile(file, nativePath)
          : undefined
      });
    } catch (err) {
      console.warn('[HOMURA] 压缩包解析失败', err);
      markTaskFailure(task, err);
    } finally {
      metrics.parseMs += now() - parseStarted;
    }
    if (!book) {
      if (nativePath) await removeNativeBookDir(bookId).catch(() => {});
      return null;
    }
    book.nativeArchiveStaged = !!nativePath && !file.nativeReference;
    const pageManifest = createNativeMangaManifest(book);
    if (pageManifest) source = { ...source, nativePageManifest: pageManifest } as BookSource;
    return { book, source };
  }

  async function prepareParsedTask(task: ImportTask, parser: (file: File) => Promise<unknown>, metrics: ImportMetrics, label: string): Promise<Prepared | null> {
    const started = now();
    let file = task.file!;
    let book: Book | null = null;
    let stagedBookId = '';
    let stagedSource: BookSource | null = null;
    importProgress.setPhase('read');
    try {
      if (isNativeImportFile(file)) {
        const viaAndroidUri = isAndroidContentUri(file.nativePath);
        stagedBookId = viaAndroidUri ? makeEpubId() : `${task.kind}_${crypto.randomUUID()}`;
        const stageStarted = now();
        let readStarted = stageStarted;
        try {
          // 解析和入库复用同一份快照，避免保存时从 WebView 经 IPC 写回整本书。
          try {
            stagedSource = await stageNativePathSource(stagedBookId, file);
          } finally {
            readStarted = now();
            metrics.nativeStageMs += readStarted - stageStarted;
            metrics.stageMs += readStarted - stageStarted;
          }
          file = file.nativeReference
            ? await readNativeReferenceFile(file.nativeReference, stagedSource)
            : await materializeStagedNativeImportFile(file, stagedSource.nativePath as string);
        } catch (err: unknown) {
          if (file.nativeReference) throw err;
          if (!shouldFallbackNativeImport(err)) throw err;
          if (viaAndroidUri) {
            if (!stagedSource) (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
            throw err;
          }
          console.warn('[HOMURA] 原生暂存不可用，尝试读取所选文件', err);
          await removeNativeBookDir(stagedBookId).catch(() => {});
          stagedBookId = '';
          stagedSource = null;
          file = await materializeNativeImportFile(file);
        } finally {
          metrics.readMs += now() - readStarted;
        }
      }
      importProgress.setPhase('parse');
      book = (await parser(file)) as Book | null;
    } catch (err: unknown) {
      if ((err as { nativeImportFallback?: boolean })?.nativeImportFallback) {
        if (stagedBookId) await removeNativeBookDir(stagedBookId).catch(() => {});
        throw err;
      }
      console.warn(`[HOMURA] ${label} 解析失败`, err);
      markTaskFailure(task, err);
    } finally {
      metrics.parseMs += now() - started;
    }
    if (!book) {
      if (stagedBookId) await removeNativeBookDir(stagedBookId).catch(() => {});
      return null;
    }
    if (stagedSource) {
      book.id = stagedBookId;
      book.nativeArchiveStaged = !!stagedSource.preStaged;
      return { book, source: stagedSource };
    }
    return { book, source: makeFileSource(file) };
  }

  // 原生导入的 PDF 先由原生侧流式落到 AppData，再通过有界 Range 分块解析；
  // 避免大 PDF 在导入时经 readFile 整本拷进 WebView 内存导致失败或闪退。
  async function preparePdfTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    const file = task.file!;
    if (!isNativeImportFile(file) || !canUseNativeStorage()) {
      return prepareParsedTask(task, parsePdfFileLazy, metrics, 'PDF');
    }
    const MAX_FALLBACK_PDF_BYTES = 128 * 1024 * 1024;
    const started = now();
    const viaAndroidUri = isAndroidContentUri(file.nativePath);
    const stagedBookId = viaAndroidUri ? makeEpubId() : `pdf_${crypto.randomUUID()}`;
    let stagedSource: BookSource | null = null;
    let book: Book | null = null;
    importProgress.setPhase('read');
    try {
      const stageStarted = now();
      try {
        try {
          stagedSource = await stageNativePathSource(stagedBookId, file);
        } finally {
          const elapsed = now() - stageStarted;
          metrics.nativeStageMs += elapsed;
          metrics.stageMs += elapsed;
        }
      } catch (stageErr) {
        if (viaAndroidUri || (file.size || 0) > MAX_FALLBACK_PDF_BYTES || !shouldFallbackNativeImport(stageErr)) {
          throw stageErr;
        }
        console.warn('[HOMURA] 原生 PDF 暂存失败，回退读取所选文件', stageErr);
        await removeNativeBookDir(stagedBookId).catch(() => {});
        const readStarted = now();
        let materialized: ImportFile;
        try {
          materialized = await materializeNativeImportFile(file, MAX_FALLBACK_PDF_BYTES);
        } finally {
          metrics.readMs += now() - readStarted;
        }
        importProgress.setPhase('parse');
        book = (await parsePdfFileLazy(materialized)) as Book | null;
        if (!book) return null;
        return { book, source: makeFileSource(materialized) };
      }

      importProgress.setPhase('parse');
      const nativePath = stagedSource.nativePath as string;
      try {
        const range = await openNativeStorageRangeSource(nativePath, stagedSource.size);
        book = await parseRangeBook(range, file.name, stagedBookId, { metadataOnly: false });
      } catch (rangeErr) {
        if ((stagedSource.size || 0) > MAX_FALLBACK_PDF_BYTES || !shouldFallbackNativeImport(rangeErr)) {
          throw rangeErr;
        }
        console.warn('[HOMURA] 原生 PDF 分块读取不可用，回退完整文件解析', rangeErr);
        const readStarted = now();
        let materialized: ImportFile;
        try {
          materialized = await materializeStagedNativeImportFile(file, nativePath);
        } finally {
          metrics.readMs += now() - readStarted;
        }
        book = (await parsePdfFileLazy(materialized)) as Book | null;
      }
    } catch (err: unknown) {
      if (viaAndroidUri && !stagedSource && shouldFallbackNativeImport(err)) {
        await removeNativeBookDir(stagedBookId).catch(() => {});
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] PDF 解析失败', err);
      markTaskFailure(task, err);
    } finally {
      metrics.parseMs += now() - started;
    }

    if (!book || !stagedSource) {
      await removeNativeBookDir(stagedBookId).catch(() => {});
      return null;
    }
    book.id = stagedBookId;
    book.nativeArchiveStaged = !!stagedSource.preStaged;
    return { book, source: stagedSource };
  }

  async function prepareChmTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    const file = task.file!;
    if (!canUseNativeChm()) {
      markTaskFailure(task, new Error(t('当前环境不支持导入 CHM 文件')));
      return null;
    }
    if (isAndroid && file.nativeReference) {
      markTaskFailure(task, new Error(t('原位置入库暂不支持在当前平台打开 CHM 文件')));
      return null;
    }
    const bookId = makeChmId();
    let source: BookSource;
    let nativePath = '';
    importProgress.setPhase('read');
    const started = now();
    const viaNativePath = isNativeImportFile(file);
    try {
      const staged = viaNativePath
        ? await stageNativePathSource(bookId, file)
        : await stageNativeFileSource(bookId, file);
      source = staged as BookSource;
      nativePath = staged.nativePath || '';
      if (viaNativePath) metrics.nativeStageMs += now() - started;
    } catch (err) {
      if (isAndroidContentUri(file.nativePath) && shouldFallbackNativeImport(err)) {
        await removeNativeBookDir(bookId).catch(() => {});
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] 原生 CHM 暂存失败', err);
      await removeNativeBookDir(bookId).catch(() => {});
      markTaskFailure(task, err);
      return null;
    } finally {
      metrics.stageMs += now() - started;
    }

    const parseStarted = now();
    let book: Book | null = null;
    importProgress.setPhase('parse');
    let parseFailure: unknown = null;
    try {
      book = await parseChmNativeArchive(nativePath, {
        id: bookId,
        name: file.name,
        metadataOnly: true
      });
    } catch (err) {
      console.warn('[HOMURA] CHM 解析失败', err);
      parseFailure = err;
    } finally {
      metrics.parseMs += now() - parseStarted;
    }
    if (!book) {
      markTaskFailure(task, parseFailure || new Error(t('无法解析 CHM')));
      if (nativePath && !file.nativeReference) await removeNativeBookDir(bookId).catch(() => {});
      return null;
    }
    book.nativeArchiveStaged = !!nativePath && !file.nativeReference;
    return { book, source };
  }

  // MOBI / AZW3：默认导入走 Rust 原生按路径轻量解析 + 封面缩略图直出，
  // 跳过整本读回、Base64 与全书 DOM 清洗；智能存档或极少数回退场景再分块或完整解析。
  async function prepareMobiTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    const file = task.file!;
    const managed = managedImportFiles.has(file);
    if (!isNativeImportFile(file) || !canUseNativeStorage() || (managed && (file.size || 0) <= NATIVE_MOBI_MAX_BYTES)) {
      return prepareParsedTask(
        task,
        (target) => parseMobiFileLazy(target, { metadataOnly: !managed }),
        metrics,
        'MOBI'
      );
    }
    const started = now();
    const viaAndroidUri = isAndroidContentUri(file.nativePath);
    const stagedBookId = viaAndroidUri ? makeEpubId() : `mobi_${crypto.randomUUID()}`;
    let stagedSource: BookSource | null = null;
    let book: Book | null = null;
    importProgress.setPhase('read');
    try {
      const stageStarted = now();
      try {
        stagedSource = await stageNativePathSource(stagedBookId, file);
      } finally {
        const elapsed = now() - stageStarted;
        metrics.nativeStageMs += elapsed;
        metrics.stageMs += elapsed;
      }
      importProgress.setPhase('parse');
      const nativePath = stagedSource.nativePath as string;
      if (!managed) {
        book = (await parseMobiNativeMetadataLazy(nativePath, file.name)) as Book | null;
      }
      if (!book) {
        try {
          const range = await openNativeStorageRangeSource(nativePath, stagedSource.size);
          try {
            book = (await parseMobiRangeLazy(range, file.name, { metadataOnly: !managed })) as Book | null;
            if (managed && book?.type === 'manga') book.sourceDispose = () => range.close?.();
          } finally {
            if (!book?.sourceDispose) await Promise.resolve(range.close?.()).catch(() => {});
          }
        } catch (rangeErr) {
          if ((stagedSource.size || 0) > 128 * 1024 * 1024 || !shouldFallbackNativeImport(rangeErr)) {
            throw rangeErr;
          }
          console.warn('[HOMURA] 原生 MOBI 分块读取不可用，回退完整文件解析', rangeErr);
          const readStarted = now();
          let materialized: ImportFile;
          try {
            materialized = await materializeStagedNativeImportFile(file, nativePath);
          } finally {
            metrics.readMs += now() - readStarted;
          }
          book = (await parseMobiFileLazy(materialized, { metadataOnly: !managed })) as Book | null;
        }
      }
    } catch (err: unknown) {
      if (viaAndroidUri && !stagedSource && shouldFallbackNativeImport(err)) {
        await removeNativeBookDir(stagedBookId).catch(() => {});
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] MOBI 解析失败', err);
      markTaskFailure(task, err);
    } finally {
      metrics.parseMs += now() - started;
    }
    if (!book || !stagedSource) {
      await removeNativeBookDir(stagedBookId).catch(() => {});
      return null;
    }
    book.id = stagedBookId;
    book.nativeArchiveStaged = !!stagedSource.preStaged;
    return { book, source: stagedSource };
  }

  async function prepareImportTask(task: ImportTask, metrics: ImportMetrics): Promise<Prepared | null> {
    let prepared: Prepared | null = null;
    const file = task.file;
    if (file?.nativeReference && (task.kind === 'pdf' || task.kind === 'mobi' || ((isAndroid || !canUseNativeArchive()) && (task.kind === 'epub' || task.kind === 'archive')))) {
      let range: Awaited<ReturnType<typeof openNativeReferenceSource>> | null = null;
      try {
        const id = `${task.kind}_${crypto.randomUUID()}`;
        const source = await stageNativePathSource(id, file);
        if (task.kind === 'pdf' && canUseNativePdf()) {
          importProgress.setPhase('parse');
          const parseStarted = now();
          try {
            const opened = await openNativePdf(id, { referenceToken: file.nativeReference });
            await closeNativeArchive(id).catch(() => {});
            const book: Book = {
              id,
              type: 'manga',
              format: 'pdf',
              title: file.name.replace(/\.pdf$/i, ''),
              cover: null,
              coverBlob: null,
              outline: null,
              pageItems: [],
              pageCount: opened.pageCount,
              nativeReference: file.nativeReference
            };
            prepared = { book, source };
          } catch (pdfErr) {
            await closeNativeArchive(id).catch(() => {});
            if (!shouldFallbackNativeArchive(pdfErr)) throw pdfErr;
          } finally {
            metrics.parseMs += now() - parseStarted;
          }
        } else if (task.kind === 'mobi') {
          importProgress.setPhase('parse');
          const parseStarted = now();
          try {
            const book = (await parseMobiNativeMetadataLazy(source.nativePath as string, file.name)) as Book | null;
            if (book) {
              book.id = id;
              prepared = { book, source };
            }
          } finally {
            metrics.parseMs += now() - parseStarted;
          }
        }
        if (!prepared) {
          range = await openNativeReferenceSource(file.nativeReference, source);
          const book = await parseRangeBook(range, file.name, id, { metadataOnly: true });
          if (book) prepared = { book, source };
        }
      } catch (err) {
        markTaskFailure(task, err);
        return null;
      } finally {
        if (!prepared && range) {
          await Promise.resolve(range.close?.()).catch(() => {});
        }
      }
    } else if (task.kind === 'epub') prepared = await prepareEpubTask(task, metrics);
    else if (task.kind === 'archive') prepared = await prepareArchiveTask(task, metrics);
    else if (task.kind === 'pdf') prepared = await preparePdfTask(task, metrics);
    else if (task.kind === 'mobi') prepared = await prepareMobiTask(task, metrics);
    else if (task.kind === 'chm') prepared = await prepareChmTask(task, metrics);
    else if (task.kind === 'markdown') prepared = await prepareParsedTask(task, parseMarkdownFile, metrics, 'Markdown');
    else if (task.kind === 'txt') prepared = await prepareParsedTask(task, parseTxtFile, metrics, 'TXT');
    else if (task.kind === 'images') {
      importProgress.setPhase('read');
      let group = task.group;
      if (!group) {
        metrics.parseFailed++;
        markTaskFailure(task, new Error('图片分组缺失'));
        return null;
      }
      if (group.files.every(file => !!file.nativeReference)) {
        try {
          const source: BookSource = {
            kind: 'folder',
            name: group.folderName,
            entries: group.files.map(file => ({
              kind: 'file',
              name: file.name,
              path: file.customRelativePath || file.name,
              size: file.size,
              lastModified: file.lastModified,
              nativePath: file.nativePath,
              nativeReference: file.nativeReference
            }))
          };
          prepared = { source, book: await buildReferencedImageBook(group.book.id, source, true) };
        } catch (err) {
          markTaskFailure(task, err);
          return null;
        }
      } else if (group.files.some((file: ImportFile) => isNativeImportFile(file))) {
        const readStarted = now();
        let stagedAny = false;
        try {
          const entries = new Array<BookSource>(group.files.length);
          const usedStageNames = new Set<string>();
          let coverBlob: Blob | null = null;
          for (let index = 0; index < group.files.length; index++) {
            const file = group.files[index];
            const safeBase = file.name.toLowerCase();
            if (isNativeImportFile(file) && canUseNativeStorage() && !usedStageNames.has(safeBase)) {
              let staged;
              try {
                staged = await stageNativePathSource(group.book.id, file);
              } catch (err: unknown) {
                if (isAndroidContentUri(file.nativePath) && shouldFallbackNativeImport(err)) {
                  (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
                }
                throw err;
              }
              stagedAny = true;
              usedStageNames.add(safeBase);
              entries[index] = {
                path: file.customRelativePath || file.name,
                size: staged.size,
                lastModified: staged.lastModified,
                nativePath: staged.nativePath
              };
              // 仅首张图按需读入内存用于生成封面缩略图，避免整本数百张原图同时吃满 WebView 内存。
              if (!coverBlob) {
                coverBlob = await materializeStagedNativeImportFile(file, staged.nativePath).catch(() => null);
              }
            } else {
              const materialized = isNativeImportFile(file) ? await materializeNativeImportFile(file) : file;
              entries[index] = {
                path: materialized.customRelativePath || materialized.name,
                size: materialized.size,
                lastModified: materialized.lastModified,
                blob: materialized
              };
              if (!coverBlob) coverBlob = materialized;
            }
          }
          if (!entries.length) throw new Error(t('图片目录为空'));
          const coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;
          const book: Book = {
            id: group.book.id,
            type: 'manga',
            format: 'images',
            title: group.folderName,
            cover: coverUrl,
            coverBlob,
            pageItems: entries.map((entry, idx) => ({
              file: entry.blob as Blob | undefined,
              url: idx === 0 ? coverUrl : null
            })) as unknown as Book['pageItems'],
            pageCount: entries.length,
            nativeArchiveStaged: stagedAny
          };
          prepared = {
            book,
            source: {
              kind: 'folder',
              name: group.folderName,
              entries
            }
          };
        } catch (err: unknown) {
          console.warn('[HOMURA] 读取原生图片目录失败', err);
          if (stagedAny || group?.files?.some((file: ImportFile) => isAndroidContentUri(file.nativePath))) {
            await removeNativeBookDir(group.book.id).catch(() => {});
          }
          if ((err as { nativeImportFallback?: boolean })?.nativeImportFallback) throw err;
          markTaskFailure(task, err);
          return null;
        } finally {
          metrics.readMs += now() - readStarted;
        }
      }
      importProgress.setPhase('parse');
      if (!prepared) {
        prepared = {
          book: group.book,
          source: makeFolderSource(group.folderName, group.files)
        };
      }
    }
    if (!prepared) {
      metrics.parseFailed++;
      markTaskFailure(task, new Error(t('无法解析这个文件')));
      return null;
    }

    const managed = (file && managedImportFiles.has(file)) || task.group?.files.some(entry => managedImportFiles.has(entry));
    try {
      if (managed && !prepared.source.nativeReference) {
        prepared.source.managedStorageVersion = 1;
        const archive = canStoreManagedNovel(prepared.book)
          ? await buildManagedNovel(prepared.book, await fingerprintSource(prepared.source)).catch(err => {
            console.warn('[HOMURA] 正文转存不可用，保留已复制的原格式', err);
            return null;
          })
          : null;
        if (archive) {
          if (prepared.source.preStaged) {
            const { nativeArchiveId, nativeArchivePath } = prepared.book;
            await releaseNativeArchiveSession({ nativeArchiveId, nativeArchivePath });
            await removeNativeBookDir(prepared.book.id);
            prepared.book.coverNative = null;
          }
          prepared.book.nativeArchiveStaged = false;
          prepared.source = makeManagedNovelSource(prepared.source, archive);
        }
      }
    } catch (err) {
      console.warn('[HOMURA] 生成阅读存档或校验原文件失败', err);
      await discardParsedBook(prepared.book);
      markTaskFailure(task, err);
      return null;
    }

    importProgress.setPhase('cover');
    const coverStarted = now();
    if (prepared.book.coverIsThumb === true) {
      prepared.coverThumb = prepared.book.coverBlob ?? null;
    } else {
      prepared.coverThumb = await createCoverThumbnail(
        prepared.book.coverBlob ?? null,
        undefined,
        (isAndroid && prepared.source.nativeReference) ? null : prepared.book.coverNative as { archivePath?: string; entryPath?: string } | null | undefined
      ).catch(() => null);
    }
    metrics.coverMs += now() - coverStarted;
    return prepared;
  }

  async function releaseImportedBookRuntime(book: Book, coverThumb: Blob | null | undefined) {
    let cover = book.cover;
    if (coverThumb && coverThumb !== book.coverBlob) {
      try {
        cover = URL.createObjectURL(coverThumb);
        book.coverBlob = coverThumb;
      } catch (err) {
        console.warn('[HOMURA] 替换导入后的封面缩略图失败', book.title, err);
      }
    }
    await releaseReadingResources(book, cover);
    book.cover = cover;
    (book as { coverIsThumb?: unknown }).coverIsThumb = false;
    (book as { chapters?: unknown }).chapters = null;
    (book as { pageItems?: unknown }).pageItems = null;
    (book as { chmOutline?: unknown }).chmOutline = null;
    (book as { chmLoadChapters?: unknown }).chmLoadChapters = null;
    (book as { resourceUrls?: unknown }).resourceUrls = null;
    book.zipContent = null;
    book.pdfDoc = null;
    (book as { nativeArchiveId?: unknown }).nativeArchiveId = null;
    (book as { nativeArchivePath?: unknown }).nativeArchivePath = null;
    (book as { nativeArchiveMode?: unknown }).nativeArchiveMode = null;
    book.nativeEntryIndexByPath = null;
    book.nativeArchiveStaged = false;
    book.coverNative = null;
    book.restored = true;
  }

  // 同一批内也要按顺序判重，前一本确认保留后，后一本必须继续询问。
  async function confirmPreparedDuplicates(preparedList: (Prepared | null)[], taskList: ImportTask[], metrics: ImportMetrics, duplicateSession: DuplicateSession) {
    const accepted: Prepared[] = [];
    const knownInBatch = new Map<string, Book>();
    try {
      for (let index = 0; index < preparedList.length; index++) {
        const prepared = preparedList[index];
        if (!prepared) continue;
        const task = taskList[index];
        const { book } = prepared;
        const titleKey = normalizeBookTitle(book.title);
        const existingBook = (titleKey && knownInBatch.get(titleKey)) || findSameTitleBook(shelf.library, book.title);
        if (existingBook && task?.duplicateApprovedTitleKey !== titleKey) {
          importProgress.setPhase('confirm');
          importProgress.setCurrentName(book.title ?? '');
          const keep = await duplicateSession.confirmDuplicate(book, existingBook as unknown as Book);
          importProgress.setPhase('save');
          if (!keep) {
            metrics.skipped++;
            importProgress.addSkipped(1);
            await discardParsedBook(book);
            continue;
          }
        }
        if (titleKey && !knownInBatch.has(titleKey)) knownInBatch.set(titleKey, book);
        accepted.push(prepared);
      }
    } finally {
      duplicateSession.hide();
    }
    return accepted;
  }

  async function commitPreparedBatch(preparedList: (Prepared | null)[], taskList: ImportTask[], onSaved: (book: Book, task: ImportTask) => void, metrics: ImportMetrics, duplicateSession: DuplicateSession) {
    importProgress.setPhase('save');
    const accepted = await confirmPreparedDuplicates(preparedList, taskList, metrics, duplicateSession);
    if (!accepted.length) return;

    metrics.commitBatches++;
    const coverThumbs = new Map(accepted.map(prepared => [prepared.book.id, prepared.coverThumb]));
    const preparedById = new Map(accepted.map(prepared => [prepared.book.id, prepared]));
    const acceptedIds = new Set(accepted.map(prepared => prepared.book.id));
    const taskByBookId = new Map<string, ImportTask>();
    for (let index = 0; index < preparedList.length; index++) {
      const prepared = preparedList[index];
      if (prepared && acceptedIds.has(prepared.book.id)) {
        taskByBookId.set(prepared.book.id, taskList[index]);
      }
    }
    const recordSaved = (book: Book) => {
      const task = taskByBookId.get(book.id);
      if (task) onSaved(book, task);
      metrics.saved++;
      importProgress.addSaved(1);
    };
    importProgress.setPhase('save');
    importProgress.setCurrentName(
      accepted.length === 1 ? (accepted[0].book.title ?? '') : t('本批 {0} 本作品', { 0: accepted.length })
    );
    const started = now();
    try {
      const result = await shelf.addBooks(
        accepted.map(prepared => ({
          book: prepared.book,
          source: prepared.source,
          coverThumb: prepared.coverThumb
        })),
        {
          timing: metrics,
          onSaved: book => releaseImportedBookRuntime(book, coverThumbs.get(book.id))
        }
      );
      for (const book of result.saved) recordSaved(book);
      for (const failure of result.failed) {
        const prepared = preparedById.get(failure.book.id);
        if (!prepared) {
          metrics.failed++;
          recordTaskFailure(taskByBookId.get(failure.book.id), failure.error, failure.book.title);
          await discardParsedBook(failure.book);
          continue;
        }
        // 暂存阶段的单本失败只重试这一本，不让整批回退。
        try {
          await shelf.addBook(prepared.book, prepared.source, {
            coverThumb: prepared.coverThumb,
            timing: metrics,
            onSaved: book => releaseImportedBookRuntime(book, prepared.coverThumb)
          });
          recordSaved(prepared.book);
        } catch (singleErr) {
          metrics.failed++;
          console.warn('[HOMURA] 本地存档单本重试失败，已跳过', prepared.book.title, singleErr);
          recordTaskFailure(taskByBookId.get(prepared.book.id), singleErr, prepared.book.title);
          await discardParsedBook(prepared.book);
        }
      }
    } catch (err) {
      // 整批事务失败时逐本重试，避免一本坏数据拖垮整批。
      console.warn('[HOMURA] 批量存档失败，改为逐本提交', err);
      for (const prepared of accepted) {
        try {
          await shelf.addBook(prepared.book, prepared.source, {
            coverThumb: prepared.coverThumb,
            timing: metrics,
            onSaved: book => releaseImportedBookRuntime(book, prepared.coverThumb)
          });
          recordSaved(prepared.book);
        } catch (singleErr) {
          metrics.failed++;
          console.warn('[HOMURA] 本地存档写入失败，已跳过', prepared.book.title, singleErr);
          recordTaskFailure(taskByBookId.get(prepared.book.id), singleErr, prepared.book.title);
          await discardParsedBook(prepared.book);
        }
      }
    } finally {
      metrics.commitMs += now() - started;
    }
  }

  async function importFiles(files: ImportFile[], { targetId = shelf.activeCollectionId, targetLabel = '', onSaved, retry = false }: { targetId?: string | null; targetLabel?: string; onSaved?: (book: Book, task: ImportTask) => void; retry?: boolean } = {}) {
    const tasks = buildImportTasks(files);
    const metrics = createImportMetrics(files, tasks);
    if (!tasks.length) {
      importProgress.dismiss();
      console.warn('[HOMURA] 未找到支持的漫画或小说格式');
      logImportMetrics(metrics, 0);
      return [];
    }

    const duplicateSession = createDuplicateSession();
    try {
      const preflight = await preflightDuplicateTasks(tasks, duplicateSession);
      const importTasks = preflight.tasks;
      metrics.skipped += preflight.skipped;
      metrics.importTasks = importTasks.length;
      if (!importTasks.length) {
        importProgress.dismiss();
        logImportMetrics(metrics, 0);
        return [];
      }
      importTasks.forEach((task, order) => { task.order = order; });
      const targetCollection = shelf.collections.find(item => item.id === targetId);
      importProgress.begin({
        total: importTasks.length,
        bytesTotal: importTasks.reduce((sum: number, task: ImportTask) => sum + (task.size || 0), 0),
        skipped: preflight.skipped,
        targetId,
        targetLabel: targetLabel || targetCollection?.title || t('全部作品'),
        retry
      });

      const savedBooks: Book[] = [];
      const referenceBookIds: string[] = [];
      const recordSaved = (book: Book, task: ImportTask) => {
        savedBooks.push(book);
        if (task.file?.nativeReference) referenceBookIds.push(book.id);
        onSaved?.(book, task);
      };
      metrics.concurrency = chooseImportConcurrency(importTasks);
      const commitBatchSize = chooseCommitBatchSize(importTasks);
      metrics.commitBatchSize = commitBatchSize;
      try {
        for (let start = 0; start < importTasks.length; start += commitBatchSize) {
          const batchTasks = importTasks.slice(start, start + commitBatchSize);
          const prepared = await runPool(
            batchTasks,
            metrics.concurrency,
            async (task: ImportTask) => {
              importProgress.taskStarted(task, task.title);
              try {
                const result = await prepareImportTask(task, metrics);
                if (!result) {
                  markTaskFailure(task, new Error(t('无法解析或读取这个文件')));
                  recordTaskFailure(task, new Error(task.failureReason));
                }
                return result;
              } finally {
                importProgress.taskSettled(task, task.size);
              }
            },
            (err: unknown, task: ImportTask) => {
              metrics.parseFailed++;
              markTaskFailure(task, err);
              recordTaskFailure(task, err);
            },
            () => importProgress.cancelRequested
          );
          await commitPreparedBatch(prepared, batchTasks, recordSaved, metrics, duplicateSession);
          if (importProgress.cancelRequested) break;
        }
      } catch (err: unknown) {
        const importErr = err as { nativeImportFallback?: boolean; partialResults?: (Prepared | null)[]; nativeSavedCount?: number };
        if (importErr?.nativeImportFallback) {
          await discardPreparedResults(importErr.partialResults ?? null);
          delete importErr.partialResults;
          // 已提交的书不能因为剩余文件失败而让用户重选整批，否则会重复询问同名书。
          importErr.nativeSavedCount = savedBooks.length;
          logImportMetrics(metrics, savedBooks.length);
        }
        importProgress.recordFailure({
          name: t('导入批次'),
          reason: importFailureReason(err),
          kind: 'batch'
        });
        throw err;
      } finally {
        importProgress.finish();
      }

      if (metrics.failed > 0) {
        console.warn(`[HOMURA] ${metrics.failed} 部作品未能保存到本地存档`);
      } else if (savedBooks.length === 0 && metrics.skipped === 0) {
        console.warn('[HOMURA] 未找到支持的漫画或小说格式');
      }
      if (savedBooks.length > 0) await warnIfStorageTight();
      if (referenceBookIds.length > 0) scheduleReferenceFingerprintBackfill(referenceBookIds);
      logImportMetrics(metrics, savedBooks.length);
      return savedBooks.map(book => book.id);
    } finally {
      duplicateSession.close();
    }
  }

  // ---- 拖拽：递归遍历 webkitGetAsEntry 目录树 ----

  function traverseFileTree(item: FsEntry, path: string, outList: ImportFile[]): Promise<void> {
    return new Promise<void>(resolve => {
      // __MACOSX 整个目录跳过，里面的 ._* 只是资源分叉，读进来也叫不醒。
      if (item.name === '__MACOSX') {
        resolve();
        return;
      }
      if (item.isFile) {
        item.file((file: ImportFile) => {
          // 隐藏文件和 macOS 资源分叉文件不参与导入。
          if (file.name.startsWith('.') || isJunkImagePath(path + file.name)) {
            resolve();
            return;
          }
          try {
            Object.defineProperty(file, 'customRelativePath', {
              value: path + file.name,
              writable: false
            });
          } catch (err) {}
          outList.push(file);
          resolve();
        }, () => resolve());
      } else if (item.isDirectory) {
        const dirReader = item.createReader();
        const readEntriesBatch = () => {
          dirReader.readEntries(async (entries: FsEntry[]) => {
            if (!entries || entries.length === 0) {
              resolve();
            } else {
              for (const entry of entries) {
                await traverseFileTree(entry, path + item.name + '/', outList);
              }
              readEntriesBatch();
            }
          }, () => resolve());
        };
        readEntriesBatch();
      } else {
        resolve();
      }
    });
  }

  async function handleDrop(e: DragEvent) {
    const dataTransfer = e.dataTransfer;
    if (!dataTransfer) return;
    if (dataTransfer.items && dataTransfer.items.length > 0) {
      const collectedFiles: ImportFile[] = [];
      const entries: FsEntry[] = [];
      for (let i = 0; i < dataTransfer.items.length; i++) {
        const item = dataTransfer.items[i];
        if (item.kind === 'file') {
          const entry = item.webkitGetAsEntry ? item.webkitGetAsEntry() : null;
          if (entry) entries.push(entry as unknown as FsEntry);
          else {
            const f = item.getAsFile();
            if (f) collectedFiles.push(f);
          }
        }
      }
      if (entries.length > 0) {
        for (const entry of entries) {
          await traverseFileTree(entry, '', collectedFiles);
        }
        if (collectedFiles.length > 0) {
          await handleFiles(collectedFiles, { folderSelection: entries.some(entry => entry.isDirectory) });
          return;
        }
      }
    }

    if (dataTransfer.files && dataTransfer.files.length > 0) {
      await handleFiles(dataTransfer.files);
    }
  }

  // ---- File System Access：优先引用原文件句柄 ----

  async function pickFilesViaFSA({ retainHandle = true, ...options }: { offerCollection?: boolean; targetId?: string | null; retainHandle?: boolean }) {
    let handles: FileSystemFileHandle[] = [];
    try {
      handles = await window.showOpenFilePicker({ multiple: true });
    } catch (err) {
      return;
    }
    const files: ImportFile[] = [];
    for (const handle of handles) {
      try {
        const file = await handle.getFile();
        if (retainHandle) Object.defineProperty(file, 'customHandle', { value: handle, writable: false });
        files.push(file);
      } catch (err) {}
    }
    if (files.length > 0) await handleFiles(files, options);
  }

  // Tauri 优先用系统选择器：桌面拿真实路径，Android 拿 content:// URI，
  // 大文件都由原生侧直接复制，WebView 只接收轻量元数据。
  async function importPickedCopies(files: Array<ReturnType<typeof makeNativeImportFile>>, options: {
    offerCollection?: boolean;
    targetId?: string | null;
    mode?: string;
    sourceKey?: string;
    folderSelection?: boolean;
  }): Promise<boolean> {
    if (options.mode === 'copy') {
      const bytes = files.reduce((sum, file) => sum + file.size, 0);
      const canSuggestInPlace = !(isAndroid && files.every(file => /\.chm$/i.test(file.name)));
      const result = await askShelfDialog({
        kind: 'confirm',
        title: t('复制到 HOMURA'),
        message: t('按所选原文件估算，新增占用约 {0}。最终以存档大小为准，原文件留在原位置。', { 0: formatBytes(bytes) }),
        confirmLabel: t('复制到 HOMURA'),
        confirmIcon: 'content_copy',
        ...(canSuggestInPlace ? {
          secondaryAction: {
            label: t('改用原位置入库'),
            hint: t('不复制文件，不额外占用空间；开启后需重新选择'),
            icon: 'folder_open',
            value: 'switch-in-place'
          }
        } : {})
      });
      if (result === 'switch-in-place') {
        settings.setImportInPlace(true);
        return options.folderSelection
          ? pickNativeFolder('reference')
          : pickNativeFiles({ ...options, mode: 'reference' });
      }
      if (result !== true) return false;
      files.forEach(file => managedImportFiles.add(file as unknown as ImportFile));
    }
    await handleFiles(files, options);
    return true;
  }

  async function pickNativeFiles(options: { offerCollection?: boolean; targetId?: string | null; mode?: string }): Promise<boolean> {
    if (options.mode === 'reference') {
      const files = await pickNativeReferenceFiles();
      if (!files.length) return false;
      await handleFiles(files, options);
      return true;
    }
    if (isAndroid) {
      const files = await pickNativeUriImportFiles({ multiple: true });
      if (!files || files.length === 0) return false;
      return importPickedCopies(files, options);
    }
    const paths = await pickNativeImportPaths({ directory: false, multiple: true });
    if (!paths || paths.length === 0) return false;
    const entries = await scanNativeImportPaths(paths);
    const files: Array<ReturnType<typeof makeNativeImportFile>> = entries.map(makeNativeImportFile);
    if (files.length === 0) {
      console.warn('[HOMURA] 所选路径里没有可导入的支持格式');
      return true;
    }
    return importPickedCopies(files, options);
  }

  async function pickNativeFolder(mode = 'copy'): Promise<boolean> {
    if (mode === 'reference') {
      const selection = await pickNativeReferenceFolder();
      if (!selection) return false;
      if (!selection.files.length) {
        shelf.error = t('该文件夹内没有可导入的文件');
        return true;
      }
      await handleFiles(selection.files, { sourceKey: selection.key, folderSelection: true });
      return true;
    }
    if (isAndroid) {
      const files = await pickNativeUriImportFolder();
      if (!files) return false;
      if (files.length === 0) {
        shelf.error = t('该文件夹内没有可导入的文件');
        return true;
      }
      shelf.error = '';
      const sourceKey = files[0].nativePath?.split('/document/', 1)[0];
      return importPickedCopies(files, { mode, sourceKey, folderSelection: true });
    }
    const paths = await pickNativeImportPaths({ directory: true, multiple: false, title: t('导入文件夹') });
    if (!paths || paths.length === 0) return false;
    const entries = await scanNativeImportPaths(paths);
    const files = entries.map(makeNativeImportFile);
    if (files.length === 0) {
      console.warn('[HOMURA] 该文件夹内没有可导入的文件');
      return true;
    }
    return importPickedCopies(files, { mode, sourceKey: paths[0], folderSelection: true });
  }

  async function pickFolderViaFSA() {
    let dirHandle: FsDirectoryHandle | null = null;
    try {
      dirHandle = (await window.showDirectoryPicker({ mode: 'read' })) as unknown as FsDirectoryHandle;
    } catch (err) {
      return;
    }
    if (!dirHandle) return;
    const files: ImportFile[] = [];
    await collectFilesFromDirHandle(dirHandle, dirHandle.name + '/', files);
    if (files.length > 0) await handleFiles(files, { folderSelection: true });
    else console.warn('[HOMURA] 该文件夹内没有可导入的文件');
  }

  // ---- 递归遍历目录句柄，收集文件 ----

  async function collectFilesFromDirHandle(dirHandle: FsDirectoryHandle, path: string, out: ImportFile[]) {
    for await (const [name, entry] of dirHandle.entries()) {
      if (name.startsWith('.') || name === '__MACOSX') continue;
      if (entry.kind === 'file') {
        try {
          const file = await entry.getFile();
          Object.defineProperty(file, 'customRelativePath', { value: path + name, writable: false });
          out.push(file);
        } catch (err) {}
      } else if (entry.kind === 'directory') {
        await collectFilesFromDirHandle(entry as unknown as FsDirectoryHandle, path + name + '/', out);
      }
    }
  }

  return {
    handleFiles,
    retryFailed,
    handleDrop,
    pickFilesViaFSA,
    pickFolderViaFSA,
    pickNativeFiles,
    pickNativeFolder
  };
}
