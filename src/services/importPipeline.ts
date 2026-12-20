/* ============================================================================
   HOMURA · 导入流水线（纯 TypeScript 服务层）
   ----------------------------------------------------------------------------
   负责导入任务拆解、并发/提交批次调优、原生暂存目录事务化清理、
   同名预检与入库确认、批量提交与单本降级重试，以及指纹后台补算。
   通过 ImportPipelinePorts 与 Pinia Store / Vue 交互解耦。
   ========================================================================== */

import type { Book, BookMetadata, BookSource, Collection, ImportEntry } from '../types.ts';
import { findSameTitleBook, normalizeBookTitle } from './bookTitles.ts';
import { makeChmId, parseChmNativeArchive } from './chmParser.ts';
import { createCoverThumbnail } from './coverThumb.ts';
import { createNativeMangaManifest, makeEpubId, parseEpubFile } from './epubParser.ts';
import { buildImageFolderBooks, isJunkImagePath } from './imageFolderBooks.ts';
import { buildManagedNovel, canStoreManagedNovel, makeManagedNovelSource } from './managedBook.ts';
import { NATIVE_MOBI_MAX_BYTES } from './mobi.ts';
import {
  archiveFallbackSizeError,
  canUseNativeArchive,
  canUseNativePdf,
  closeNativeArchive,
  openNativePdf,
  releaseNativeArchiveSession,
  shouldFallbackNativeArchive
} from './nativeArchive.ts';
import { canUseNativeChm } from './nativeChm.ts';
import {
  isAndroidContentUri,
  isNativeImportFile,
  materializeNativeImportFile,
  materializeStagedNativeImportFile,
  shouldFallbackNativeImport
} from './nativeImport.ts';
import {
  fingerprintNativeReference,
  openNativeReferenceSource,
  readNativeReferenceFile
} from './nativeReference.ts';
import {
  canUseNativeStorage,
  openNativeStorageRangeSource,
  removeNativeBookDir
} from './nativeStorage.ts';
import { isAndroid } from './platform.ts';
import { HomuraStore } from './storage.ts';
import { fingerprintSource } from './syncIdentity.ts';

export const IMPORT_TIMING_ENABLED = !!import.meta.env?.DEV;
export const LARGE_FILE_BYTES = 64 * 1024 * 1024;
export const VERY_LARGE_FILE_BYTES = 256 * 1024 * 1024;
export const DESKTOP_IMPORT_CONCURRENCY = 4;
export const ANDROID_IMPORT_CONCURRENCY = 2;
export const DESKTOP_COMMIT_BATCH_SIZE = 20;
export const ANDROID_COMMIT_BATCH_SIZE = 10;
export const LARGE_COMMIT_BATCH_SIZE = 8;
export const VERY_LARGE_COMMIT_BATCH_SIZE = 4;
export const DESKTOP_COMMIT_MAX_BYTES = 256 * 1024 * 1024;
export const ANDROID_COMMIT_MAX_BYTES = 96 * 1024 * 1024;

const MAX_FALLBACK_PDF_BYTES = 128 * 1024 * 1024;
const MAX_FALLBACK_MOBI_BYTES = 128 * 1024 * 1024;

const now = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? () => performance.now()
  : () => Date.now();

/** 带自定义附加字段的 File（拖拽 / 目录句柄 / 原生选择时挂上的路径与句柄） */
export type ImportFile = File & {
  customRelativePath?: string;
  webkitRelativePath?: string;
  customHandle?: FileSystemFileHandle | null;
  nativePath?: string;
  nativeReference?: string;
};

/** 导入任务：一个待解析的源（单文件 / 图片文件夹分组） */
export interface ImportTask {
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

/** 批次耗时统计 */
export interface ImportMetrics {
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
export interface Prepared {
  book: Book;
  source: BookSource;
  coverThumb?: Blob | null;
  [key: string]: unknown;
}

/** 重复导入会话（由调用方注入，避免服务层依赖响应式状态） */
export interface DuplicateSession {
  confirmDuplicates: (items: { title?: string; existingTitle?: string; count: number }[]) => Promise<boolean>;
  confirmDuplicate: (book: Book, existingBook: Book) => Promise<boolean>;
  hide: () => void;
  close: () => void;
}

/** 书架持久层端口 */
export interface ImportPipelineShelfPort {
  readonly library: BookMetadata[];
  readonly collections: Pick<Collection, 'id' | 'title'>[];
  addBooks: (
    items: ImportEntry[],
    options?: { timing?: ImportMetrics; onSaved?: (book: Book) => unknown | Promise<unknown> }
  ) => Promise<{ saved: Book[]; failed: Array<{ book: Book; error: unknown }> }>;
  addBook: (
    book: Book,
    source: BookSource,
    options?: { coverThumb?: Blob | null; timing?: ImportMetrics; onSaved?: (book: Book) => unknown | Promise<unknown> }
  ) => Promise<unknown>;
}

/** 导入进度反馈端口 */
export interface ImportPipelineProgressPort {
  readonly cancelRequested: boolean;
  begin: (options: Record<string, unknown>) => void;
  taskStarted: (task: unknown, name?: string) => void;
  taskSettled: (task: unknown, bytes?: number) => void;
  setPhase: (phase: string) => void;
  setCurrentName: (name: string) => void;
  addSaved: (count?: number, order?: number) => void;
  addSkipped: (count?: number, order?: number) => void;
  recordFailure: (entry: {
    name?: string;
    reason?: string;
    kind?: string;
    files?: FileList | File[] | null;
    order?: number;
    retryable?: boolean;
  }) => void;
  finish: (nextStatus?: string) => void;
  dismiss: () => void;
}

/** 导入流水线外部端口（Store / UI 适配器 / 测试桩） */
export interface ImportPipelinePorts {
  shelf: ImportPipelineShelfPort;
  importProgress: ImportPipelineProgressPort;
  createDuplicateSession: () => DuplicateSession;
  translate?: (key: string, params?: Record<string, string | number>) => string;
  failureReason?: (error: unknown) => string;
  isFailureRetryable?: (error: unknown, reason?: string) => boolean;
  isManagedFile?: (file: ImportFile) => boolean;
  isImportActive?: () => boolean;
  isAborted?: () => boolean;
  onQuotaCheck?: () => Promise<void> | void;
  onBackfillReferences?: (bookIds: string[]) => void;
  prepareTask?: (task: ImportTask, metrics: ImportMetrics) => Promise<Prepared | null>;
  discardBook?: (book: Book) => Promise<void>;
  releaseBookResources?: (book: Book, borrowedCover?: string | null) => Promise<void>;
  removeBookDir?: (bookId: string) => Promise<void>;
}

export interface RunImportPipelineOptions {
  targetId?: string | null;
  targetLabel?: string;
  onSaved?: (book: Book, task: ImportTask) => void;
  retry?: boolean;
}

export interface StagedBookDirHandle {
  readonly bookId: string;
  /** 标记目录已由调用方接管或未在 AppData 落盘，退出作用域时不再回收 */
  commit: () => void;
  /** 立即回收暂存目录（如回退到内存读取或转存为托管正文后） */
  cleanup: () => Promise<void>;
}

export interface WithStagedBookDirOptions {
  isAborted?: () => boolean;
  onOrphanCleanup?: (bookId: string) => Promise<void> | void;
  removeDir?: (bookId: string) => Promise<void>;
}

const pendingFingerprintQueue: string[] = [];
const queuedFingerprintIds = new Set<string>();
let fingerprintBackfillTimer: ReturnType<typeof setTimeout> | null = null;
let fingerprintBackfillRunning = false;
let backfillImportActiveCheck: () => boolean = () => false;

function defaultTranslate(key: string, params?: Record<string, string | number>) {
  if (!params) return key;
  return key.replace(/\{(\w+)\}/g, (_, token: string) => (
    Object.prototype.hasOwnProperty.call(params, token) ? String(params[token]) : `{${token}}`
  ));
}

function defaultFailureReason(error: unknown) {
  if (!error) return '无法读取这个文件';
  if (typeof error === 'string') return error;
  const err = error as { message?: string; name?: string };
  return err.message || err.name || '无法读取这个文件';
}

function defaultIsFailureRetryable(_error: unknown, _reason = '') {
  return true;
}

function getTranslate(ports: ImportPipelinePorts) {
  return ports.translate ?? defaultTranslate;
}

function getFailureReason(ports: ImportPipelinePorts) {
  return ports.failureReason ?? defaultFailureReason;
}

function getIsFailureRetryable(ports: ImportPipelinePorts) {
  return ports.isFailureRetryable ?? defaultIsFailureRetryable;
}

async function resolveDiscardBook(ports: ImportPipelinePorts) {
  if (ports.discardBook) return ports.discardBook;
  const { discardParsedBook } = await import('./parsers.ts');
  return discardParsedBook;
}

async function resolveReleaseResources(ports: ImportPipelinePorts) {
  if (ports.releaseBookResources) return ports.releaseBookResources;
  const { releaseReadingResources } = await import('./readingSession.ts');
  return releaseReadingResources;
}

/**
 * 事务化管理单个书籍的 AppData 暂存目录：
 * 只要 fn 抛错、被中止或返回 null/undefined（且未显式 commit），即确保回收半成品目录。
 */
export async function withStagedBookDir<T>(
  bookId: string,
  fn: (staged: StagedBookDirHandle) => Promise<T>,
  onOrphanCleanup?: ((bookId: string) => Promise<void> | void) | WithStagedBookDirOptions
): Promise<T | null> {
  const options: WithStagedBookDirOptions = typeof onOrphanCleanup === 'function'
    ? { onOrphanCleanup }
    : (onOrphanCleanup ?? {});
  const removeDir = options.removeDir ?? ((id: string) => removeNativeBookDir(id));
  let committed = false;
  let cleaned = false;

  const cleanup = async () => {
    if (cleaned || !bookId) return;
    cleaned = true;
    await Promise.resolve(removeDir(bookId)).catch(() => {});
    if (options.onOrphanCleanup) {
      await Promise.resolve(options.onOrphanCleanup(bookId)).catch(() => {});
    }
  };

  const staged: StagedBookDirHandle = {
    bookId,
    commit: () => {
      committed = true;
    },
    cleanup
  };

  try {
    const result = await fn(staged);
    if (options.isAborted?.()) {
      if (!committed) await cleanup();
      return null;
    }
    if (result === null || result === undefined) {
      if (!committed) await cleanup();
      return null;
    }
    committed = true;
    return result;
  } catch (err) {
    if (!committed) await cleanup();
    throw err;
  }
}

export function scheduleReferenceFingerprintBackfill(
  bookIds: string[],
  isImportActive?: () => boolean
) {
  if (isImportActive) backfillImportActiveCheck = isImportActive;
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
      void drainReferenceFingerprintBackfill(scheduleNext, () => backfillImportActiveCheck());
    }, delayMs);
  };
  scheduleNext(1500);
}

export async function drainReferenceFingerprintBackfill(
  scheduleNext: (delayMs: number) => void,
  isImportActive: () => boolean = backfillImportActiveCheck
) {
  if (fingerprintBackfillRunning) return;
  if (isImportActive()) {
    if (pendingFingerprintQueue.length > 0) scheduleNext(1500);
    return;
  }
  fingerprintBackfillRunning = true;
  try {
    while (pendingFingerprintQueue.length > 0) {
      if (isImportActive()) break;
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

export function importTitleFromFileName(name: string | null | undefined) {
  return String(name || '')
    .replace(/(\.kepub)?\.epub$/i, '')
    .replace(/\.[^.]+$/, '');
}

export function createImportMetrics(files: File[], tasks: ImportTask[]): ImportMetrics {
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

export function logImportMetrics(metrics: ImportMetrics, savedCount: number) {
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

export function buildImportTasks(files: File[]): ImportTask[] {
  const tasks: ImportTask[] = [];
  const addFileTasks = (list: File[], kind: string, titleIsReliable = true) => {
    for (const file of list) {
      tasks.push({
        kind,
        file: file as ImportFile,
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
  const imgFiles = files.filter((f: ImportFile) => (f.type || '').startsWith('image/') || /\.(jpg|jpeg|jfif|png|webp|gif|avif|bmp)$/i.test(f.name))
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

export function chooseImportConcurrency(tasks: ImportTask[], android = isAndroid) {
  if (tasks.length <= 1) return 1;
  const maxSize = tasks.reduce((max: number, task: ImportTask) => Math.max(max, task.size || 0), 0);
  if (android) return maxSize > 32 * 1024 * 1024 ? 1 : ANDROID_IMPORT_CONCURRENCY;
  if (maxSize > VERY_LARGE_FILE_BYTES) return 2;
  if (maxSize > LARGE_FILE_BYTES) return 3;
  return Math.min(DESKTOP_IMPORT_CONCURRENCY, tasks.length);
}

export function chooseCommitBatchSize(tasks: ImportTask[], android = isAndroid) {
  if (tasks.length <= 1) return 1;
  const maxSize = tasks.reduce((max: number, task: ImportTask) => Math.max(max, task.size || 0), 0);
  const countCap = android
    ? (maxSize > 32 * 1024 * 1024 ? VERY_LARGE_COMMIT_BATCH_SIZE : ANDROID_COMMIT_BATCH_SIZE)
    : maxSize > VERY_LARGE_FILE_BYTES
      ? VERY_LARGE_COMMIT_BATCH_SIZE
      : maxSize > LARGE_FILE_BYTES
        ? LARGE_COMMIT_BATCH_SIZE
        : Math.min(DESKTOP_COMMIT_BATCH_SIZE, tasks.length);
  const byteCap = android ? ANDROID_COMMIT_MAX_BYTES : DESKTOP_COMMIT_MAX_BYTES;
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
export async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  onError: ((err: unknown, item: T, index: number) => void) | null,
  shouldStop = () => false
) {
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

function taskFiles(task: ImportTask | null | undefined): ImportFile[] {
  if (!task) return [];
  if (task.group?.files?.length) return task.group.files.slice();
  return task.file ? [task.file] : [];
}

function markTaskFailure(task: ImportTask | null | undefined, error: unknown, ports: ImportPipelinePorts) {
  if (!task || task.failureReason) return;
  const reason = getFailureReason(ports)(error);
  task.failureReason = reason;
  task.failureRetryable = getIsFailureRetryable(ports)(error, reason);
}

function recordTaskFailure(task: ImportTask | null | undefined, error: unknown, ports: ImportPipelinePorts, fallbackName = '') {
  const t = getTranslate(ports);
  const reason = task?.failureReason || getFailureReason(ports)(error);
  ports.importProgress.recordFailure({
    name: task?.title || fallbackName || t('未命名文件'),
    reason,
    kind: task?.kind || '',
    files: taskFiles(task),
    order: task?.order,
    retryable: task?.failureRetryable ?? getIsFailureRetryable(ports)(error, reason)
  });
}

async function discardPreparedResults(preparedList: (Prepared | null)[] | null | undefined, ports: ImportPipelinePorts) {
  const list = (preparedList || []).filter((item): item is Prepared => !!item?.book);
  if (!list.length) return;
  const discardBook = await resolveDiscardBook(ports);
  for (const prepared of list) {
    await discardBook(prepared.book).catch(() => {});
  }
}

// 导入前只按文件名快速识别可能的同名书，避免重复文件也走完整解析。
export async function preflightDuplicateTasks(
  tasks: ImportTask[],
  duplicateSession: DuplicateSession,
  ports: ImportPipelinePorts
) {
  if (!tasks.length || !ports.shelf.library.length) {
    return { tasks, skipped: 0 };
  }
  const knownByTitle = new Map<string, BookMetadata>();
  for (const book of ports.shelf.library) {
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
  const booksToDiscard = [...skippedTasks]
    .filter(task => task.kind === 'images' && task.group?.book)
    .map(task => task.group!.book);
  if (booksToDiscard.length) {
    const discardBook = await resolveDiscardBook(ports);
    for (const book of booksToDiscard) await discardBook(book).catch(() => {});
  }
  return {
    tasks: tasks.filter((task: ImportTask) => !skippedTasks.has(task)),
    skipped: skippedTasks.size
  };
}

function stagedDirOptions(ports: ImportPipelinePorts): WithStagedBookDirOptions {
  return {
    isAborted: ports.isAborted,
    removeDir: ports.removeBookDir
  };
}

// EPUB 与 CBZ/ZIP 共用同一套「原生先流式预存再按路径随机读取，安全/超限不回退」的事务逻辑。
async function prepareArchiveBackedTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts,
  config: {
    bookId: string;
    stageRejectLabel: string;
    stageFallbackLabel: string;
    readFailLabel: string;
    parseFailLabel: string;
    parseBook: (
      file: ImportFile,
      ctx: {
        bookId: string;
        nativePath: string;
        source: BookSource;
        loadFallbackFile?: () => Promise<File>;
      }
    ) => Promise<Book | null>;
  }
): Promise<Prepared | null> {
  const { makeFileSource, stageNativeFileSource, stageNativePathSource } = await import('./bookRepository.ts');
  let file = task.file!;
  const { bookId } = config;
  let source: BookSource = makeFileSource(file);
  let nativePath = '';
  ports.importProgress.setPhase('read');

  return await withStagedBookDir(bookId, async (staged) => {
    if (!canUseNativeArchive()) {
      staged.commit();
    } else {
      const started = now();
      const viaNativePath = isNativeImportFile(file);
      try {
        const stagedResult = viaNativePath
          ? await stageNativePathSource(bookId, file)
          : await stageNativeFileSource(bookId, file);
        source = stagedResult as BookSource;
        nativePath = stagedResult.nativePath as string;
        if (file.nativeReference) staged.commit();
        if (viaNativePath) metrics.nativeStageMs += now() - started;
      } catch (err) {
        const fallbackError = shouldFallbackNativeImport(err) ? archiveFallbackSizeError(file.size, true, err) : err;
        if (fallbackError) {
          console.warn(config.stageRejectLabel, err);
          // 安全、超限或大型压缩包的原生失败都不会回退；退出 withStagedBookDir 自动回收半成品目录。
          markTaskFailure(task, fallbackError, ports);
          return null;
        }
        // Android 的 content:// 授权只存在于当前选择会话。普通复制失败时
        // 交给系统文件输入重选；安全与超限错误仍由上面的分支终止。
        if (isAndroidContentUri(file.nativePath)) {
          (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
          throw err;
        }
        console.warn(config.stageFallbackLabel, err);
        await staged.cleanup();
        staged.commit();
        if (isNativeImportFile(file)) {
          const readStarted = now();
          try {
            file = await materializeNativeImportFile(file);
          } catch (readError) {
            console.warn(config.readFailLabel, readError);
            markTaskFailure(task, readError, ports);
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
    ports.importProgress.setPhase('parse');
    try {
      const loadFallbackFile = nativePath
        ? () => (file.nativeReference
          ? readNativeReferenceFile(file.nativeReference, source)
          : materializeStagedNativeImportFile(file, nativePath))
        : undefined;
      book = await config.parseBook(file, { bookId, nativePath, source, loadFallbackFile });
    } catch (err) {
      console.warn(config.parseFailLabel, err);
      markTaskFailure(task, err, ports);
    } finally {
      metrics.parseMs += now() - parseStarted;
    }
    if (!book) return null;
    book.nativeArchiveStaged = !!nativePath && !file.nativeReference;
    const pageManifest = createNativeMangaManifest(book, {
      allowZipEntries: !!file.nativeReference && !book.nativeArchiveId
    });
    if (pageManifest) source = { ...source, nativePageManifest: pageManifest } as BookSource;
    return { book, source };
  }, stagedDirOptions(ports));
}

export async function prepareEpubTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  return await prepareArchiveBackedTask(task, metrics, ports, {
    bookId: makeEpubId(),
    stageRejectLabel: '[HOMURA] 原生 EPUB 预存被拒绝',
    stageFallbackLabel: '[HOMURA] 原生 EPUB 预存失败，沿用 JSZip',
    readFailLabel: '[HOMURA] 读取原生 EPUB 失败',
    parseFailLabel: '[HOMURA] EPUB 解析失败',
    parseBook: (file, { bookId, nativePath, source, loadFallbackFile }) => parseEpubFile(file, {
      id: bookId,
      name: file.name,
      nativePath,
      archiveSize: source.size,
      forImport: true,
      metadataOnly: !(ports.isManagedFile?.(task.file!) ?? false),
      loadFallbackFile
    })
  });
}

export async function prepareArchiveTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const { parseCbzFileLazy } = await import('./parsers.ts');
  return await prepareArchiveBackedTask(task, metrics, ports, {
    bookId: `cbz_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    stageRejectLabel: '[HOMURA] 原生压缩包预存被拒绝',
    stageFallbackLabel: '[HOMURA] 原生压缩包预存失败，沿用 JSZip',
    readFailLabel: '[HOMURA] 读取原生压缩包失败',
    parseFailLabel: '[HOMURA] 压缩包解析失败',
    parseBook: (file, { bookId, nativePath, source, loadFallbackFile }) => parseCbzFileLazy(file, {
      id: bookId,
      name: file.name,
      nativePath,
      archiveSize: source.size,
      staged: !!nativePath && !file.nativeReference,
      loadFallbackFile
    }) as Promise<Book | null>
  });
}

export async function prepareParsedTask(
  task: ImportTask,
  parser: (file: File) => Promise<unknown>,
  metrics: ImportMetrics,
  label: string,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const { makeFileSource, stageNativePathSource } = await import('./bookRepository.ts');
  const started = now();
  let file = task.file!;
  const isNative = isNativeImportFile(file);
  const viaAndroidUri = isNative && isAndroidContentUri(file.nativePath);
  const initialStagedId = isNative ? (viaAndroidUri ? makeEpubId() : `${task.kind}_${crypto.randomUUID()}`) : '';

  return await withStagedBookDir(initialStagedId, async (staged) => {
    let book: Book | null = null;
    let stagedBookId = initialStagedId;
    let stagedSource: BookSource | null = null;
    if (!stagedBookId || file.nativeReference) staged.commit();
    ports.importProgress.setPhase('read');
    try {
      if (isNative) {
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
          await staged.cleanup();
          staged.commit();
          stagedBookId = '';
          stagedSource = null;
          file = await materializeNativeImportFile(file);
        } finally {
          metrics.readMs += now() - readStarted;
        }
      }
      ports.importProgress.setPhase('parse');
      book = (await parser(file)) as Book | null;
    } catch (err: unknown) {
      if ((err as { nativeImportFallback?: boolean })?.nativeImportFallback) {
        throw err;
      }
      console.warn(`[HOMURA] ${label} 解析失败`, err);
      markTaskFailure(task, err, ports);
    } finally {
      metrics.parseMs += now() - started;
    }
    if (!book) return null;
    if (stagedSource) {
      book.id = stagedBookId;
      book.nativeArchiveStaged = !!stagedSource.preStaged;
      return { book, source: stagedSource };
    }
    return { book, source: makeFileSource(file) };
  }, stagedDirOptions(ports));
}

// 原生导入的 PDF 先由原生侧流式落到 AppData，再通过有界 Range 分块解析；
// 避免大 PDF 在导入时经 readFile 整本拷进 WebView 内存导致失败或闪退。
export async function preparePdfTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const { parsePdfFileLazy } = await import('./parsers.ts');
  const file = task.file!;
  if (!isNativeImportFile(file) || !canUseNativeStorage()) {
    return await prepareParsedTask(task, parsePdfFileLazy, metrics, 'PDF', ports);
  }
  const { makeFileSource, stageNativePathSource } = await import('./bookRepository.ts');
  const { parseRangeBook } = await import('./bookSourceOpen.ts');
  const started = now();
  const viaAndroidUri = isAndroidContentUri(file.nativePath);
  const stagedBookId = viaAndroidUri ? makeEpubId() : `pdf_${crypto.randomUUID()}`;

  return await withStagedBookDir(stagedBookId, async (staged) => {
    let stagedSource: BookSource | null = null;
    let book: Book | null = null;
    if (file.nativeReference) staged.commit();
    ports.importProgress.setPhase('read');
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
        await staged.cleanup();
        staged.commit();
        const readStarted = now();
        let materialized: ImportFile;
        try {
          materialized = await materializeNativeImportFile(file, MAX_FALLBACK_PDF_BYTES);
        } finally {
          metrics.readMs += now() - readStarted;
        }
        ports.importProgress.setPhase('parse');
        book = (await parsePdfFileLazy(materialized)) as Book | null;
        if (!book) return null;
        return { book, source: makeFileSource(materialized) };
      }

      ports.importProgress.setPhase('parse');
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
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] PDF 解析失败', err);
      markTaskFailure(task, err, ports);
    } finally {
      metrics.parseMs += now() - started;
    }

    if (!book || !stagedSource) return null;
    book.id = stagedBookId;
    book.nativeArchiveStaged = !!stagedSource.preStaged;
    return { book, source: stagedSource };
  }, stagedDirOptions(ports));
}

export async function prepareChmTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const t = getTranslate(ports);
  const file = task.file!;
  if (!canUseNativeChm()) {
    markTaskFailure(task, new Error(t('当前环境不支持导入 CHM 文件')), ports);
    return null;
  }
  if (isAndroid && file.nativeReference) {
    markTaskFailure(task, new Error(t('原位置入库暂不支持在当前平台打开 CHM 文件')), ports);
    return null;
  }
  const { stageNativeFileSource, stageNativePathSource } = await import('./bookRepository.ts');
  const bookId = makeChmId();

  return await withStagedBookDir(bookId, async (staged) => {
    let source: BookSource;
    let nativePath = '';
    if (file.nativeReference) staged.commit();
    ports.importProgress.setPhase('read');
    const started = now();
    const viaNativePath = isNativeImportFile(file);
    try {
      const stagedResult = viaNativePath
        ? await stageNativePathSource(bookId, file)
        : await stageNativeFileSource(bookId, file);
      source = stagedResult as BookSource;
      nativePath = stagedResult.nativePath || '';
      if (viaNativePath) metrics.nativeStageMs += now() - started;
    } catch (err) {
      if (isAndroidContentUri(file.nativePath) && shouldFallbackNativeImport(err)) {
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] 原生 CHM 暂存失败', err);
      markTaskFailure(task, err, ports);
      return null;
    } finally {
      metrics.stageMs += now() - started;
    }

    const parseStarted = now();
    let book: Book | null = null;
    ports.importProgress.setPhase('parse');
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
      markTaskFailure(task, parseFailure || new Error(t('无法解析 CHM')), ports);
      return null;
    }
    book.nativeArchiveStaged = !!nativePath && !file.nativeReference;
    return { book, source };
  }, stagedDirOptions(ports));
}

// MOBI / AZW3：默认导入走 Rust 原生按路径轻量解析 + 封面缩略图直出，
// 跳过整本读回、Base64 与全书 DOM 清洗；智能存档或极少数回退场景再分块或完整解析。
export async function prepareMobiTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const { parseMobiFileLazy, parseMobiNativeMetadataLazy } = await import('./parsers.ts');
  const file = task.file!;
  const managed = ports.isManagedFile?.(file) ?? false;
  if (!isNativeImportFile(file) || !canUseNativeStorage() || (managed && (file.size || 0) <= NATIVE_MOBI_MAX_BYTES)) {
    return await prepareParsedTask(
      task,
      (target) => parseMobiFileLazy(target, { metadataOnly: !managed }),
      metrics,
      'MOBI',
      ports
    );
  }
  const { stageNativePathSource } = await import('./bookRepository.ts');
  const { parseRangeBook } = await import('./bookSourceOpen.ts');
  const started = now();
  const viaAndroidUri = isAndroidContentUri(file.nativePath);
  const stagedBookId = viaAndroidUri ? makeEpubId() : `mobi_${crypto.randomUUID()}`;

  return await withStagedBookDir(stagedBookId, async (staged) => {
    let stagedSource: BookSource | null = null;
    let book: Book | null = null;
    if (file.nativeReference) staged.commit();
    ports.importProgress.setPhase('read');
    try {
      const stageStarted = now();
      try {
        stagedSource = await stageNativePathSource(stagedBookId, file);
      } finally {
        const elapsed = now() - stageStarted;
        metrics.nativeStageMs += elapsed;
        metrics.stageMs += elapsed;
      }
      ports.importProgress.setPhase('parse');
      const nativePath = stagedSource.nativePath as string;
      if (!managed) {
        book = (await parseMobiNativeMetadataLazy(nativePath, file.name)) as Book | null;
      }
      if (!book) {
        try {
          const range = await openNativeStorageRangeSource(nativePath, stagedSource.size);
          book = await parseRangeBook(range, file.name, stagedBookId, { metadataOnly: !managed });
        } catch (rangeErr) {
          if ((stagedSource.size || 0) > MAX_FALLBACK_MOBI_BYTES || !shouldFallbackNativeImport(rangeErr)) {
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
        (err as { nativeImportFallback?: boolean }).nativeImportFallback = true;
        throw err;
      }
      console.warn('[HOMURA] MOBI 解析失败', err);
      markTaskFailure(task, err, ports);
    } finally {
      metrics.parseMs += now() - started;
    }
    if (!book || !stagedSource) return null;
    book.id = stagedBookId;
    book.nativeArchiveStaged = !!stagedSource.preStaged;
    return { book, source: stagedSource };
  }, stagedDirOptions(ports));
}

async function prepareImageFolderTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const t = getTranslate(ports);
  ports.importProgress.setPhase('read');
  const group = task.group;
  if (!group) {
    metrics.parseFailed++;
    markTaskFailure(task, new Error('图片分组缺失'), ports);
    return null;
  }

  let prepared: Prepared | null = null;
  if (group.files.every(file => !!file.nativeReference)) {
    try {
      const { buildReferencedImageBook } = await import('./bookSourceOpen.ts');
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
      markTaskFailure(task, err, ports);
      return null;
    }
  } else if (group.files.some((file: ImportFile) => isNativeImportFile(file))) {
    const { stageNativePathSource } = await import('./bookRepository.ts');
    const readStarted = now();
    prepared = await withStagedBookDir(group.book.id, async (staged) => {
      let stagedAny = false;
      try {
        const entries = new Array<BookSource>(group.files.length);
        const usedStageNames = new Set<string>();
        let coverBlob: Blob | null = null;
        for (let index = 0; index < group.files.length; index++) {
          const file = group.files[index];
          const safeBase = file.name.toLowerCase();
          if (isNativeImportFile(file) && canUseNativeStorage() && !usedStageNames.has(safeBase)) {
            let stagedResult;
            try {
              stagedResult = await stageNativePathSource(group.book.id, file);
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
              size: stagedResult.size,
              lastModified: stagedResult.lastModified,
              nativePath: stagedResult.nativePath
            };
            // 仅首张图按需读入内存用于生成封面缩略图，避免整本数百张原图同时吃满 WebView 内存。
            if (!coverBlob) {
              coverBlob = await materializeStagedNativeImportFile(file, stagedResult.nativePath).catch(() => null);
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
        return {
          book,
          source: {
            kind: 'folder',
            name: group.folderName,
            entries
          }
        };
      } catch (err: unknown) {
        console.warn('[HOMURA] 读取原生图片目录失败', err);
        if (!(stagedAny || group.files.some((file: ImportFile) => isAndroidContentUri(file.nativePath)))) {
          staged.commit();
        }
        if ((err as { nativeImportFallback?: boolean })?.nativeImportFallback) throw err;
        markTaskFailure(task, err, ports);
        return null;
      } finally {
        metrics.readMs += now() - readStarted;
      }
    }, stagedDirOptions(ports));
    if (!prepared) return null;
  }

  ports.importProgress.setPhase('parse');
  if (!prepared) {
    const { makeFolderSource } = await import('./bookRepository.ts');
    prepared = {
      book: group.book,
      source: makeFolderSource(group.folderName, group.files)
    };
  }
  return prepared;
}

export async function convertManagedIfEnabled(
  prepared: Prepared,
  managed: boolean,
  task: ImportTask,
  ports: ImportPipelinePorts
): Promise<boolean> {
  if (!managed || prepared.source.nativeReference) return true;
  try {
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
        await withStagedBookDir(prepared.book.id, async () => null, stagedDirOptions(ports));
        prepared.book.coverNative = null;
      }
      prepared.book.nativeArchiveStaged = false;
      prepared.source = makeManagedNovelSource(prepared.source, archive);
    }
    return true;
  } catch (err) {
    console.warn('[HOMURA] 生成阅读存档或校验原文件失败', err);
    const discardBook = await resolveDiscardBook(ports);
    await discardBook(prepared.book).catch(() => {});
    markTaskFailure(task, err, ports);
    return false;
  }
}

export async function applyPreparedCoverThumb(
  prepared: Prepared,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
) {
  ports.importProgress.setPhase('cover');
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
}

export async function prepareImportTask(
  task: ImportTask,
  metrics: ImportMetrics,
  ports: ImportPipelinePorts
): Promise<Prepared | null> {
  const t = getTranslate(ports);
  let prepared: Prepared | null = null;
  const file = task.file;

  if (file?.nativeReference && (task.kind === 'pdf' || task.kind === 'mobi' || ((isAndroid || !canUseNativeArchive()) && (task.kind === 'epub' || task.kind === 'archive')))) {
    let range: Awaited<ReturnType<typeof openNativeReferenceSource>> | null = null;
    try {
      const { stageNativePathSource } = await import('./bookRepository.ts');
      const { parseRangeBook } = await import('./bookSourceOpen.ts');
      const id = `${task.kind}_${crypto.randomUUID()}`;
      const source = await stageNativePathSource(id, file);
      if (task.kind === 'pdf' && canUseNativePdf()) {
        ports.importProgress.setPhase('parse');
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
        const { parseMobiNativeMetadataLazy } = await import('./parsers.ts');
        ports.importProgress.setPhase('parse');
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
      markTaskFailure(task, err, ports);
      return null;
    } finally {
      if (!prepared && range) {
        await Promise.resolve(range.close?.()).catch(() => {});
      }
    }
  } else if (task.kind === 'epub') prepared = await prepareEpubTask(task, metrics, ports);
  else if (task.kind === 'archive') prepared = await prepareArchiveTask(task, metrics, ports);
  else if (task.kind === 'pdf') prepared = await preparePdfTask(task, metrics, ports);
  else if (task.kind === 'mobi') prepared = await prepareMobiTask(task, metrics, ports);
  else if (task.kind === 'chm') prepared = await prepareChmTask(task, metrics, ports);
  else if (task.kind === 'markdown') {
    const { parseMarkdownFile } = await import('./parsers.ts');
    prepared = await prepareParsedTask(task, parseMarkdownFile, metrics, 'Markdown', ports);
  } else if (task.kind === 'txt') {
    const { parseTxtFile } = await import('./parsers.ts');
    prepared = await prepareParsedTask(task, parseTxtFile, metrics, 'TXT', ports);
  } else if (task.kind === 'images') {
    prepared = await prepareImageFolderTask(task, metrics, ports);
  }

  if (!prepared) {
    metrics.parseFailed++;
    markTaskFailure(task, new Error(t('无法解析这个文件')), ports);
    return null;
  }

  const isManaged = ports.isManagedFile ?? (() => false);
  const managed = !!((file && isManaged(file)) || task.group?.files.some(entry => isManaged(entry)));
  if (!(await convertManagedIfEnabled(prepared, managed, task, ports))) {
    return null;
  }

  await applyPreparedCoverThumb(prepared, metrics, ports);
  return prepared;
}

export async function releaseImportedBookRuntime(
  book: Book,
  coverThumb: Blob | null | undefined,
  releaseResources?: (book: Book, borrowedCover?: string | null) => Promise<void>
) {
  let cover = book.cover;
  if (coverThumb && coverThumb !== book.coverBlob) {
    try {
      cover = URL.createObjectURL(coverThumb);
      book.coverBlob = coverThumb;
    } catch (err) {
      console.warn('[HOMURA] 替换导入后的封面缩略图失败', book.title, err);
    }
  }
  const release = releaseResources ?? (await import('./readingSession.ts')).releaseReadingResources;
  await release(book, cover);
  book.cover = cover;
  (book as { coverIsThumb?: unknown }).coverIsThumb = false;
  (book as { chapters?: unknown }).chapters = null;
  (book as { pageItems?: unknown }).pageItems = null;
  (book as { chmOutline?: unknown }).chmOutline = null;
  (book as { chmLoadChapters?: unknown }).chmLoadChapters = null;
  (book as { epubOutline?: unknown }).epubOutline = null;
  (book as { toc?: unknown }).toc = null;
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
export async function confirmPreparedDuplicates(
  preparedList: (Prepared | null)[],
  taskList: ImportTask[],
  metrics: ImportMetrics,
  duplicateSession: DuplicateSession,
  ports: ImportPipelinePorts
) {
  const accepted: Prepared[] = [];
  const knownInBatch = new Map<string, Book>();
  let discardBook: ((book: Book) => Promise<void>) | null = null;
  try {
    for (let index = 0; index < preparedList.length; index++) {
      const prepared = preparedList[index];
      if (!prepared) continue;
      const task = taskList[index];
      const { book } = prepared;
      const titleKey = normalizeBookTitle(book.title);
      const existingBook = (titleKey && knownInBatch.get(titleKey)) || findSameTitleBook(ports.shelf.library, book.title);
      if (existingBook && task?.duplicateApprovedTitleKey !== titleKey) {
        ports.importProgress.setPhase('confirm');
        ports.importProgress.setCurrentName(book.title ?? '');
        const keep = await duplicateSession.confirmDuplicate(book, existingBook as unknown as Book);
        ports.importProgress.setPhase('save');
        if (!keep) {
          metrics.skipped++;
          ports.importProgress.addSkipped(1, task?.order);
          discardBook ??= await resolveDiscardBook(ports);
          await discardBook(book).catch(() => {});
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

export async function commitPreparedBatch(
  preparedList: (Prepared | null)[],
  taskList: ImportTask[],
  onSaved: (book: Book, task: ImportTask) => void,
  metrics: ImportMetrics,
  duplicateSession: DuplicateSession,
  ports: ImportPipelinePorts
) {
  const t = getTranslate(ports);
  ports.importProgress.setPhase('save');
  const accepted = await confirmPreparedDuplicates(preparedList, taskList, metrics, duplicateSession, ports);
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
    ports.importProgress.addSaved(1, task?.order);
  };
  ports.importProgress.setPhase('save');
  ports.importProgress.setCurrentName(
    accepted.length === 1 ? (accepted[0].book.title ?? '') : t('本批 {0} 本作品', { 0: accepted.length })
  );
  const started = now();
  let releaseResources: ((book: Book, borrowedCover?: string | null) => Promise<void>) | undefined;
  let discardBook: ((book: Book) => Promise<void>) | undefined;
  const saveSingleFallback = async (prepared: Prepared) => {
    try {
      releaseResources ??= await resolveReleaseResources(ports);
      await ports.shelf.addBook(prepared.book, prepared.source, {
        coverThumb: prepared.coverThumb,
        timing: metrics,
        onSaved: book => releaseImportedBookRuntime(book, prepared.coverThumb, releaseResources)
      });
      recordSaved(prepared.book);
    } catch (singleErr) {
      metrics.failed++;
      console.warn('[HOMURA] 本地存档写入失败，已跳过', prepared.book.title, singleErr);
      recordTaskFailure(taskByBookId.get(prepared.book.id), singleErr, ports, prepared.book.title);
      discardBook ??= await resolveDiscardBook(ports);
      await discardBook(prepared.book).catch(() => {});
    }
  };

  try {
    releaseResources ??= await resolveReleaseResources(ports);
    const result = await ports.shelf.addBooks(
      accepted.map(prepared => ({
        book: prepared.book,
        source: prepared.source,
        coverThumb: prepared.coverThumb
      })),
      {
        timing: metrics,
        onSaved: book => releaseImportedBookRuntime(book, coverThumbs.get(book.id), releaseResources)
      }
    );
    for (const book of result.saved) recordSaved(book);
    for (const failure of result.failed) {
      const prepared = preparedById.get(failure.book.id);
      if (!prepared) {
        metrics.failed++;
        recordTaskFailure(taskByBookId.get(failure.book.id), failure.error, ports, failure.book.title);
        discardBook ??= await resolveDiscardBook(ports);
        await discardBook(failure.book).catch(() => {});
        continue;
      }
      // 暂存阶段的单本失败只重试这一本，不让整批回退。
      await saveSingleFallback(prepared);
    }
  } catch (err) {
    // 整批事务失败时逐本重试，避免一本坏数据拖垮整批。
    console.warn('[HOMURA] 批量存档失败，改为逐本提交', err);
    for (const prepared of accepted) {
      await saveSingleFallback(prepared);
    }
  } finally {
    metrics.commitMs += now() - started;
  }
}

export async function runImportPipeline(
  files: ImportFile[],
  ports: ImportPipelinePorts,
  options: RunImportPipelineOptions = {}
): Promise<string[]> {
  const t = getTranslate(ports);
  const failureReason = getFailureReason(ports);
  const targetId = options.targetId ?? null;
  const targetLabel = options.targetLabel ?? '';
  const retry = options.retry ?? false;

  const tasks = buildImportTasks(files);
  const metrics = createImportMetrics(files, tasks);
  if (!tasks.length) {
    ports.importProgress.dismiss();
    console.warn('[HOMURA] 未找到支持的漫画或小说格式');
    logImportMetrics(metrics, 0);
    return [];
  }

  const duplicateSession = ports.createDuplicateSession();
  try {
    const preflight = await preflightDuplicateTasks(tasks, duplicateSession, ports);
    const importTasks = preflight.tasks;
    metrics.skipped += preflight.skipped;
    metrics.importTasks = importTasks.length;
    if (!importTasks.length) {
      ports.importProgress.dismiss();
      logImportMetrics(metrics, 0);
      return [];
    }
    importTasks.forEach((task, order) => { task.order = order; });
    const targetCollection = ports.shelf.collections.find(item => item.id === targetId);
    ports.importProgress.begin({
      total: importTasks.length,
      bytesTotal: importTasks.reduce((sum: number, task: ImportTask) => sum + (task.size || 0), 0),
      skipped: preflight.skipped,
      targetId,
      targetLabel: targetLabel || targetCollection?.title || t('全部作品'),
      retry,
      retryItems: retry ? importTasks.map((task, order) => ({ order, name: task.title || t('未命名文件') })) : undefined
    });

    const savedBooks: Book[] = [];
    const referenceBookIds: string[] = [];
    const recordSaved = (book: Book, task: ImportTask) => {
      savedBooks.push(book);
      if (task.file?.nativeReference) referenceBookIds.push(book.id);
      options.onSaved?.(book, task);
    };
    const prepareTask = ports.prepareTask ?? ((task: ImportTask, currentMetrics: ImportMetrics) => prepareImportTask(task, currentMetrics, ports));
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
            ports.importProgress.taskStarted(task, task.title);
            try {
              const result = await prepareTask(task, metrics);
              if (!result) {
                markTaskFailure(task, new Error(t('无法解析或读取这个文件')), ports);
                recordTaskFailure(task, new Error(task.failureReason), ports);
              }
              return result;
            } finally {
              ports.importProgress.taskSettled(task, task.size);
            }
          },
          (err: unknown, task: ImportTask) => {
            metrics.parseFailed++;
            markTaskFailure(task, err, ports);
            recordTaskFailure(task, err, ports);
          },
          () => ports.importProgress.cancelRequested
        );
        await commitPreparedBatch(prepared, batchTasks, recordSaved, metrics, duplicateSession, ports);
        if (ports.importProgress.cancelRequested) break;
      }
    } catch (err: unknown) {
      const importErr = err as { nativeImportFallback?: boolean; partialResults?: (Prepared | null)[]; nativeSavedCount?: number };
      if (importErr?.nativeImportFallback) {
        await discardPreparedResults(importErr.partialResults ?? null, ports);
        delete importErr.partialResults;
        // 已提交的书不能因为剩余文件失败而让用户重选整批，否则会重复询问同名书。
        importErr.nativeSavedCount = savedBooks.length;
        logImportMetrics(metrics, savedBooks.length);
      }
      ports.importProgress.recordFailure({
        name: t('导入批次'),
        reason: failureReason(err),
        kind: 'batch'
      });
      throw err;
    } finally {
      ports.importProgress.finish();
    }

    if (metrics.failed > 0) {
      console.warn(`[HOMURA] ${metrics.failed} 部作品未能保存到本地存档`);
    } else if (savedBooks.length === 0 && metrics.skipped === 0) {
      console.warn('[HOMURA] 未找到支持的漫画或小说格式');
    }
    if (savedBooks.length > 0) await ports.onQuotaCheck?.();
    if (referenceBookIds.length > 0) {
      (ports.onBackfillReferences ?? ((ids: string[]) => scheduleReferenceFingerprintBackfill(ids, ports.isImportActive)))(referenceBookIds);
    }
    logImportMetrics(metrics, savedBooks.length);
    return savedBooks.map(book => book.id);
  } finally {
    duplicateSession.close();
  }
}
