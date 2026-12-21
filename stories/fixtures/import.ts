/* ============================================================================
   HOMURA · Storybook 导入与书架弹窗 Fixtures
   ========================================================================== */

import type { ImportProgressSource } from '../../src/components/ImportProgressPanel.vue';
import type { ImportStatusBarSource } from '../../src/components/ImportStatusBar.vue';
import type { DuplicatePending } from '../../src/composables/useDuplicateImport.ts';
import type { ShelfDialogOptions } from '../../src/composables/useShelfDialogs.ts';

export type ImportProgressPreset =
  | 'running'
  | 'retrying'
  | 'done-ok'
  | 'done-skipped'
  | 'done-partial'
  | 'done-failed'
  | 'cancelled'
  | 'extreme-long-names';

export type ImportStatusBarPreset = 'running' | 'retry' | 'cancelled' | 'long-name';
export type DuplicatePreset = 'single' | 'batch' | 'long-title';
export type ShelfDialogPreset =
  | 'folder'
  | 'collection'
  | 'copy'
  | 'danger-confirm'
  | 'name'
  | 'move'
  | 'storage';

type TranslateFn = (key: string, params?: Record<string, string | number>) => string;

const EXTREME_FILENAME = 'とても長いタイトルのライトノベル第001巻_Special_Collector_Edition_Without_Spaces_2026_Final_v2_REV3.epub';

export function createImportProgressFixture(
  preset: ImportProgressPreset,
  t: TranslateFn = key => key
): ImportProgressSource {
  const now = 1_766_240_000_000;
  const base: ImportProgressSource = {
    status: 'done',
    expanded: true,
    total: 6,
    done: 6,
    percent: 100,
    bytesTotal: 64 * 1024 * 1024,
    bytesDone: 64 * 1024 * 1024,
    currentName: '孤独摇滚！ 第06卷.pdf',
    phase: 'parse',
    saved: 6,
    skipped: 0,
    failed: 0,
    failures: [],
    retryItems: [],
    targetLabel: t('示例漫画书库'),
    startedAt: now - 3200,
    finishedAt: now,
    cancelRequested: false,
    isRunning: false,
    etaLabel: '',
    hasFailures: false,
    canRetry: false,
    retryCount: 0,
    requestCancel: () => {}
  };

  if (preset === 'running') {
    return {
      ...base,
      status: 'running',
      isRunning: true,
      done: 2,
      saved: 2,
      percent: 33,
      bytesDone: 21 * 1024 * 1024,
      finishedAt: 0,
      etaLabel: t('约 {0} 秒', { 0: 8 })
    };
  }

  if (preset === 'retrying') {
    return {
      ...base,
      status: 'running',
      isRunning: true,
      total: 3,
      done: 1,
      saved: 1,
      percent: 33,
      bytesDone: 22 * 1024 * 1024,
      finishedAt: 0,
      retryCount: 1,
      etaLabel: t('约 {0} 秒', { 0: 4 }),
      retryItems: [
        { order: 0, name: '孤独摇滚！ 第06卷.pdf', status: 'saved', reason: '' },
        { order: 1, name: '葬送的芙莉莲 第12卷.zip', status: 'running', reason: '' },
        { order: 2, name: '药屋少女的呢喃 第09卷.epub', status: 'queued', reason: '' }
      ]
    };
  }

  if (preset === 'done-skipped') {
    return { ...base, saved: 4, skipped: 2 };
  }

  if (preset === 'done-partial') {
    return {
      ...base,
      saved: 4,
      failed: 2,
      hasFailures: true,
      canRetry: true,
      bytesDone: 52 * 1024 * 1024,
      failures: [
        { name: '孤独摇滚！ 第06卷.pdf', reason: '无法读取这个文件', kind: 'read' },
        { name: '葬送的芙莉莲 第12卷.zip', reason: '无法读取这个文件', kind: 'parse' }
      ]
    };
  }

  if (preset === 'done-failed') {
    return {
      ...base,
      total: 3,
      done: 3,
      saved: 0,
      failed: 3,
      hasFailures: true,
      canRetry: true,
      bytesTotal: 18 * 1024 * 1024,
      bytesDone: 18 * 1024 * 1024,
      failures: [
        { name: '损坏样本_01.epub', reason: '文件不是有效的 EPUB 压缩包', kind: 'parse' },
        { name: '加密样本_02.pdf', reason: '文件受密码或 DRM 保护', kind: 'read' },
        { name: '异常目录_03.zip', reason: '无法读取这个文件', kind: 'read' }
      ]
    };
  }

  if (preset === 'cancelled') {
    return {
      ...base,
      status: 'cancelled',
      done: 2,
      saved: 2,
      percent: 33,
      bytesDone: 20 * 1024 * 1024
    };
  }

  if (preset === 'extreme-long-names') {
    return {
      ...base,
      status: 'done',
      total: 1248,
      done: 1248,
      saved: 1245,
      failed: 3,
      hasFailures: true,
      canRetry: true,
      bytesTotal: 18_400_000_000,
      bytesDone: 18_340_000_000,
      targetLabel: '超长书库名称_2026_Archive_Manga_And_Light_Novel_Collection_JP_EN_CN',
      currentName: EXTREME_FILENAME,
      failures: [
        { name: EXTREME_FILENAME, reason: '文件不是有效的 EPUB 压缩包', kind: 'parse' },
        { name: 'Another_Extraordinarily_Long_Comic_Archive_File_Without_Break_Vol_042.cbz', reason: '无法读取这个文件', kind: 'read' },
        { name: '密码保护的超高分辨率电子书合集_MasterEdition_Final_Protected.pdf', reason: '文件受密码或 DRM 保护', kind: 'read' }
      ]
    };
  }

  return base;
}

export function createImportStatusBarFixture(
  preset: ImportStatusBarPreset,
  t: TranslateFn = key => key
): ImportStatusBarSource {
  const base: ImportStatusBarSource = {
    status: 'running',
    expanded: false,
    total: 6,
    done: 2,
    percent: 33,
    bytesTotal: 64 * 1024 * 1024,
    bytesDone: 21 * 1024 * 1024,
    currentName: '孤独摇滚！ 第06卷.pdf',
    phase: 'parse',
    saved: 2,
    skipped: 0,
    failed: 0,
    targetLabel: t('示例漫画书库'),
    cancelRequested: false,
    canRetry: false,
    isAutoDismissable: false,
    requestCancel: () => {},
    toggleExpanded: () => {},
    dismiss: () => {}
  };

  if (preset === 'retry') {
    return {
      ...base,
      status: 'done',
      done: 6,
      percent: 100,
      bytesDone: 52 * 1024 * 1024,
      saved: 4,
      failed: 2,
      canRetry: true
    };
  }

  if (preset === 'cancelled') {
    return {
      ...base,
      status: 'cancelled',
      bytesDone: 20 * 1024 * 1024
    };
  }

  if (preset === 'long-name') {
    return {
      ...base,
      done: 128,
      total: 512,
      percent: 25,
      bytesTotal: 4_800_000_000,
      bytesDone: 1_200_000_000,
      currentName: EXTREME_FILENAME,
      targetLabel: '超长目标书库_Light_Novel_Archive_2026'
    };
  }

  return base;
}

export function createDuplicateFixture(preset: DuplicatePreset): DuplicatePending {
  if (preset === 'batch') {
    return {
      batch: true,
      count: 4,
      items: [
        { title: '摇曳露营 第14卷.cbz', existingTitle: '摇曳露营 第14卷', count: 2 },
        { title: '孤独摇滚！ 第06卷.pdf', existingTitle: '孤独摇滚！ 第06卷', count: 2 }
      ],
      title: '摇曳露营 第14卷.cbz',
      existingTitle: '摇曳露营 第14卷',
      busy: false,
      sessionId: 0
    };
  }

  if (preset === 'long-title') {
    return {
      batch: false,
      count: 1,
      items: [{ title: EXTREME_FILENAME, existingTitle: EXTREME_FILENAME, count: 1 }],
      title: EXTREME_FILENAME,
      existingTitle: EXTREME_FILENAME,
      busy: false,
      sessionId: 0
    };
  }

  return {
    batch: false,
    count: 1,
    items: [{ title: 'mono - 話066-070.epub', existingTitle: 'mono - 話066-070', count: 1 }],
    title: 'mono - 話066-070.epub',
    existingTitle: 'mono - 話066-070',
    busy: false,
    sessionId: 0
  };
}

export function createShelfDialogFixture(
  preset: ShelfDialogPreset,
  t: TranslateFn = key => key
): ShelfDialogOptions {
  switch (preset) {
    case 'folder':
      return {
        kind: 'folder',
        title: t('保留文件夹层级导入'),
        bookCount: 18,
        folders: [
          { path: 'manga', parentPath: '', title: '漫画合集', depth: 0, bookCount: 12 },
          { path: 'manga/yuru', parentPath: 'manga', title: '摇曳露营', depth: 1, bookCount: 8 },
          { path: 'manga/bocchi', parentPath: 'manga', title: '孤独摇滚！', depth: 1, bookCount: 4 },
          { path: 'novel', parentPath: '', title: '轻小说', depth: 0, bookCount: 6 }
        ]
      };
    case 'collection':
      return {
        kind: 'folder',
        title: t('为这批作品创建书库'),
        bookCount: 5
      };
    case 'danger-confirm':
      return {
        kind: 'confirm',
        intent: 'delete',
        removesFiles: true,
        title: t('删除书本'),
        message: t('将删除选中的 1 本作品、应用内存档与阅读记录。此操作无法撤销。'),
        confirmLabel: t('确认删除')
      };
    case 'name':
      return {
        kind: 'name',
        intent: 'rename',
        title: t('重命名书库'),
        initialName: t('示例漫画书库'),
        message: t('输入「已存在书库」可触发校验错误态。'),
        validate: (value: string) => value.trim() === t('已存在书库') ? t('已有同名书库，请换一个名称') : ''
      };
    case 'move':
      return {
        kind: 'move',
        title: t('移动到书库'),
        message: 'mono - 話066-070',
        currentCollectionTitle: t('示例漫画书库'),
        allowCreateCollection: false,
        options: [
          { value: '', title: t('书架首页'), subtitle: t('移出当前书库'), icon: 'local_library', kind: 'home' },
          { value: 'dev-col-1', title: t('连载漫画'), subtitle: t('日常'), collectionId: 'dev-col-1', bookCount: 12, kind: 'collection' },
          { value: 'dev-col-2', title: t('完结珍藏'), collectionId: 'dev-col-2', bookCount: 6, kind: 'collection' },
          { value: 'dev-col-empty', title: t('待整理'), collectionId: 'dev-col-empty', bookCount: 0, kind: 'collection' }
        ]
      };
    case 'storage':
      return {
        kind: 'move',
        title: t('书籍存储'),
        message: 'mono - 話066-070',
        options: [
          { value: 'relink', title: t('重新定位原文件'), icon: 'file_open', kind: 'action' },
          { value: 'keep', title: t('保留自动存档到 HOMURA'), icon: 'database', kind: 'action' }
        ]
      };
    case 'copy':
    default:
      return {
        kind: 'confirm',
        title: t('复制到 HOMURA'),
        message: t('预计占用 186 MB 本机空间，原文件不会被修改或删除。'),
        confirmLabel: t('复制到 HOMURA'),
        confirmIcon: 'content_copy',
        secondaryAction: {
          value: 'reference',
          label: t('改用原位置入库'),
          hint: t('仅保留路径引用，不额外复制原文件')
        }
      };
  }
}
