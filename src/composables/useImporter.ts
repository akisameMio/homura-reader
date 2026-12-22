/* ============================================================================
   HOMURA · 导入引擎（Composable）
   ----------------------------------------------------------------------------
   文件选择、文件夹选择、拖拽导入、目录创建弹窗，以及 File System Access 句柄采集。
   纯导入任务编排与暂存事务已下沉至 services/importPipeline.ts。
   ========================================================================== */

import { t } from './useI18n.ts';
import { toast } from '../services/toast.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useImportProgressStore, importFailureReason, isImportFailureRetryable } from '../stores/importProgress.ts';
import { useDuplicateImport } from './useDuplicateImport.ts';
import { useShelfDialogs } from './useShelfDialogs.ts';
import { planFolderCollections, planImportFolders, importFolderPath, availableCollectionName, collectionNameError, type ImportFolder } from '../services/collections.ts';
import { HomuraStore } from '../services/storage.ts';
import { formatBytes, isAndroid } from '../services/platform.ts';
import { isJunkImagePath } from '../services/imageFolderBooks.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import {
  makeNativeImportFile,
  pickNativeImportPaths,
  pickNativeUriImportFolder,
  pickNativeUriImportFiles,
  scanNativeImportPaths
} from '../services/nativeImport.ts';
import { pickNativeReferenceFiles, pickNativeReferenceFolder } from '../services/nativeReference.ts';
import { releaseUnusedImportReferences, releaseUnusedReferences } from '../services/bookRepository.ts';
import {
  runImportPipeline,
  scheduleReferenceFingerprintBackfill,
  type ImportFile,
  type ImportPipelinePorts,
  type ImportTask
} from '../services/importPipeline.ts';
import type { Book } from '../types.ts';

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

interface FolderImport {
  folders: ImportFolder[];
  sourceKey: string;
}

let quotaWarned = false;
let activeImportBatch: Promise<unknown> | null = null;
const retryFolderImports = new WeakMap<ImportFile, FolderImport>();
const managedImportFiles = new WeakSet<ImportFile>();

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

  function createPipelinePorts(): ImportPipelinePorts {
    return {
      shelf,
      importProgress,
      createDuplicateSession,
      translate: t,
      failureReason: importFailureReason,
      isFailureRetryable: isImportFailureRetryable,
      isManagedFile: file => managedImportFiles.has(file),
      isImportActive: () => !!activeImportBatch,
      onQuotaCheck: warnIfStorageTight,
      onBackfillReferences: bookIds => scheduleReferenceFingerprintBackfill(bookIds, () => !!activeImportBatch)
    };
  }

  function importFiles(
    files: ImportFile[],
    options: { targetId?: string | null; targetLabel?: string; onSaved?: (book: Book, task: ImportTask) => void; retry?: boolean } = {}
  ) {
    return runImportPipeline(files, createPipelinePorts(), {
      targetId: options.targetId !== undefined ? options.targetId : shelf.activeCollectionId,
      targetLabel: options.targetLabel,
      onSaved: options.onSaved,
      retry: options.retry
    });
  }

  function handleFiles(
    fileList: FileList | ImportFile[] | Array<ReturnType<typeof makeNativeImportFile>> | null,
    { offerCollection = false, targetId = shelf.activeCollectionId, sourceKey = '', folderSelection = false, retry = false }: { offerCollection?: boolean; targetId?: string | null; sourceKey?: string; folderSelection?: boolean; retry?: boolean } = {}
  ) {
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
      if (!retry && references.length) {
        const retryTokens = new Set((importProgress.retryFiles as ImportFile[]).map(file => file.nativeReference));
        return releaseUnusedImportReferences(references.filter(token => !retryTokens.has(token))).catch(error => {
          console.warn('[HOMURA] 释放未使用的导入授权失败', error);
        });
      }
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

  async function importBatch(
    files: ImportFile[],
    targetId: string | null,
    { offerCollection, sourceKey, folderSelection, retry }: { offerCollection: boolean; sourceKey: string; folderSelection: boolean; retry: boolean }
  ) {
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
    // 指定目标书库（例如「导入到此书库」）时跳过多层目录拆分，直接平铺归入当前书库。
    if (targetId) return importIntoCurrent();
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
      kind: 'folder', title: t('为导入内容创建合集？'),
      bookCount: plan.bookCount,
      message: t('检测到 {0} 本作品。可以{1}，也可以直接导入。', { 0: plan.bookCount, 1: t('将这批作品放进一个新合集') })
    });
    if (create === null) return [];
    if (!create) return importIntoCurrent();
    const reserved = [...shelf.collections];
    const groups: { path?: string; bookCount: number; title?: string; files: ImportFile[] }[] = [];
    // 所有名称确认后才导入；中途取消不会留下半批书库。
    for (const group of plan.groups) {
      const message = group.path ? t('目录：{0} · {1} 本作品', { 0: group.path, 1: group.bookCount }) : t('{0} 本作品', { 0: group.bookCount });
      const title = await askShelfDialog({
        kind: 'name',
        title: t('创建导入合集'),
        message,
        initialName: availableCollectionName(group.title, reserved),
        validate: (name: string) => collectionNameError(name, reserved)
      }) as string | null;
      if (title === null) return [];
      reserved.push({ title } as unknown as (typeof reserved)[number]);
      groups.push({ ...group, title } as unknown as (typeof groups)[number]);
    }
    const savedIds: string[] = [];
    for (const group of groups) {
      const ids = await importFiles(group.files, {
        targetId: '',
        targetLabel: t('新建合集「{0}」', { 0: group.title })
      });
      if (!ids.length) continue;
      savedIds.push(...ids);
      const collection = await shelf.createCollection(group.title ?? '');
      await shelf.moveBooks(ids, collection.id);
    }
    shelf.activeCollectionId = null;
    return savedIds;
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
          } catch {}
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

  async function collectEntries(entries: FsEntry[]) {
    const collectedFiles: ImportFile[] = [];
    for (const entry of entries) {
      await traverseFileTree(entry, '', collectedFiles);
    }
    return collectedFiles;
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
        const traversed = await collectEntries(entries);
        collectedFiles.push(...traversed);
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
    } catch {
      return;
    }
    const files: ImportFile[] = [];
    for (const handle of handles) {
      try {
        const file = await handle.getFile();
        if (retainHandle) Object.defineProperty(file, 'customHandle', { value: handle, writable: false });
        files.push(file);
      } catch {}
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
          ? pickNativeFolder('reference', { targetId: options.targetId })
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

  async function pickNativeFolder(mode = 'copy', options: { targetId?: string | null } = {}): Promise<boolean> {
    if (mode === 'reference') {
      const selection = await pickNativeReferenceFolder();
      if (!selection) return false;
      if (!selection.files.length) {
        toast.error(t('该文件夹内没有可导入的文件'), { id: 'import-empty-folder' });
        return true;
      }
      await handleFiles(selection.files, { sourceKey: selection.key, folderSelection: true, targetId: options.targetId });
      return true;
    }
    if (isAndroid) {
      const files = await pickNativeUriImportFolder();
      if (!files) return false;
      if (files.length === 0) {
        toast.error(t('该文件夹内没有可导入的文件'), { id: 'import-empty-folder' });
        return true;
      }
      shelf.error = '';
      const sourceKey = files[0].nativePath?.split('/document/', 1)[0];
      return importPickedCopies(files, { mode, sourceKey, folderSelection: true, targetId: options.targetId });
    }
    const paths = await pickNativeImportPaths({ directory: true, multiple: false, title: t('导入文件夹') });
    if (!paths || paths.length === 0) return false;
    const entries = await scanNativeImportPaths(paths);
    const files = entries.map(makeNativeImportFile);
    if (files.length === 0) {
      console.warn('[HOMURA] 该文件夹内没有可导入的文件');
      return true;
    }
    return importPickedCopies(files, { mode, sourceKey: paths[0], folderSelection: true, targetId: options.targetId });
  }

  async function pickFolderViaFSA(options: { targetId?: string | null } = {}) {
    let dirHandle: FsDirectoryHandle | null = null;
    try {
      dirHandle = (await window.showDirectoryPicker({ mode: 'read' })) as unknown as FsDirectoryHandle;
    } catch {
      return;
    }
    if (!dirHandle) return;
    const files: ImportFile[] = [];
    await collectFilesFromDirHandle(dirHandle, dirHandle.name + '/', files);
    if (files.length > 0) await handleFiles(files, { folderSelection: true, targetId: options.targetId });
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
        } catch {}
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
