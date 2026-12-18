import test from 'node:test';
import assert from 'node:assert/strict';

const {
  ANDROID_COMMIT_BATCH_SIZE,
  ANDROID_COMMIT_MAX_BYTES,
  ANDROID_IMPORT_CONCURRENCY,
  DESKTOP_COMMIT_BATCH_SIZE,
  DESKTOP_COMMIT_MAX_BYTES,
  DESKTOP_IMPORT_CONCURRENCY,
  LARGE_COMMIT_BATCH_SIZE,
  LARGE_FILE_BYTES,
  VERY_LARGE_COMMIT_BATCH_SIZE,
  VERY_LARGE_FILE_BYTES,
  buildImportTasks,
  chooseCommitBatchSize,
  chooseImportConcurrency,
  releaseImportedBookRuntime,
  runImportPipeline,
  withStagedBookDir
} = await import('../src/services/importPipeline.ts');

function createPorts(overrides = {}) {
  const library = overrides.library ? [...overrides.library] : [];
  const collections = overrides.collections ? [...overrides.collections] : [];
  const events = [];
  const discarded = [];
  const released = [];
  const removedDirs = [];
  const progressState = {
    cancelRequested: false,
    begun: null,
    finished: false,
    dismissed: false,
    saved: 0,
    skipped: 0,
    failures: [],
    started: [],
    settled: [],
    phases: []
  };

  const shelf = overrides.shelf ?? {
    get library() { return library; },
    get collections() { return collections; },
    async addBooks(items, options = {}) {
      events.push({ type: 'addBooks', ids: items.map(item => item.book.id) });
      for (const item of items) {
        await options.onSaved?.(item.book);
        library.unshift({
          id: item.book.id,
          type: item.book.type,
          format: item.book.format || null,
          title: item.book.title,
          pageCount: item.book.pageCount,
          cover: null
        });
      }
      return { saved: items.map(item => item.book), failed: [] };
    },
    async addBook(book, _source, options = {}) {
      events.push({ type: 'addBook', id: book.id });
      await options.onSaved?.(book);
      library.unshift({
        id: book.id,
        type: book.type,
        format: book.format || null,
        title: book.title,
        pageCount: book.pageCount,
        cover: null
      });
      return { persistence: null };
    }
  };

  const importProgress = overrides.importProgress ?? {
    get cancelRequested() { return progressState.cancelRequested; },
    set cancelRequested(value) { progressState.cancelRequested = value; },
    begin(opts) {
      progressState.begun = opts;
      progressState.skipped = Number(opts?.skipped) || 0;
    },
    taskStarted(task, name) { progressState.started.push({ title: task?.title, name }); },
    taskSettled(task, bytes) { progressState.settled.push({ title: task?.title, bytes }); },
    setPhase(phase) { progressState.phases.push(phase); },
    setCurrentName() {},
    addSaved(count = 1) { progressState.saved += count; },
    addSkipped(count = 1) { progressState.skipped += count; },
    recordFailure(entry) { progressState.failures.push(entry); },
    finish() { progressState.finished = true; },
    dismiss() { progressState.dismissed = true; }
  };

  const duplicateSession = overrides.duplicateSession ?? {
    async confirmDuplicates() { return true; },
    async confirmDuplicate() { return true; },
    hide() {},
    close() {}
  };

  const ports = {
    shelf,
    importProgress,
    createDuplicateSession: () => duplicateSession,
    discardBook: async (book) => {
      discarded.push(book.id);
      if (book.nativeArchiveStaged) removedDirs.push(book.id);
    },
    releaseBookResources: async (book) => {
      released.push(book.id);
    },
    removeBookDir: async (bookId) => {
      removedDirs.push(bookId);
    },
    ...overrides
  };

  return { ports, library, events, discarded, released, removedDirs, progressState };
}

test('withStagedBookDir 在抛错、取消与返回空值时清理目录，成功提交不清理', async () => {
  const removed = [];
  const orphanNotified = [];
  const removeDir = async (id) => { removed.push(id); };
  const onOrphanCleanup = async (id) => { orphanNotified.push(id); };

  await assert.rejects(
    withStagedBookDir('epub_err', async () => {
      throw new Error('暂存异常');
    }, { removeDir, onOrphanCleanup }),
    /暂存异常/
  );
  assert.deepEqual(removed, ['epub_err']);
  assert.deepEqual(orphanNotified, ['epub_err']);

  const abortedResult = await withStagedBookDir('epub_abort', async () => ({ id: 'epub_abort' }), {
    removeDir,
    onOrphanCleanup,
    isAborted: () => true
  });
  assert.equal(abortedResult, null);
  assert.deepEqual(removed, ['epub_err', 'epub_abort']);

  const nullResult = await withStagedBookDir('epub_null', async () => null, {
    removeDir,
    onOrphanCleanup
  });
  assert.equal(nullResult, null);
  assert.deepEqual(removed, ['epub_err', 'epub_abort', 'epub_null']);

  const undefinedResult = await withStagedBookDir('epub_undef', async () => undefined, {
    removeDir
  });
  assert.equal(undefinedResult, null);
  assert.deepEqual(removed, ['epub_err', 'epub_abort', 'epub_null', 'epub_undef']);

  const committed = await withStagedBookDir('epub_ok', async (staged) => {
    staged.commit();
    return { id: 'epub_ok' };
  }, { removeDir, onOrphanCleanup });
  assert.deepEqual(committed, { id: 'epub_ok' });
  assert.deepEqual(removed, ['epub_err', 'epub_abort', 'epub_null', 'epub_undef']);
});

test('chooseImportConcurrency 与 chooseCommitBatchSize 严格保留桌面与 Android 内存阈值', () => {
  const makeTasks = (count, size) => Array.from({ length: count }, (_, i) => ({ kind: 'epub', size, title: `t-${i}` }));

  assert.equal(LARGE_FILE_BYTES, 64 * 1024 * 1024);
  assert.equal(VERY_LARGE_FILE_BYTES, 256 * 1024 * 1024);
  assert.equal(DESKTOP_IMPORT_CONCURRENCY, 4);
  assert.equal(ANDROID_IMPORT_CONCURRENCY, 2);
  assert.equal(DESKTOP_COMMIT_BATCH_SIZE, 20);
  assert.equal(ANDROID_COMMIT_BATCH_SIZE, 10);
  assert.equal(LARGE_COMMIT_BATCH_SIZE, 8);
  assert.equal(VERY_LARGE_COMMIT_BATCH_SIZE, 4);
  assert.equal(DESKTOP_COMMIT_MAX_BYTES, 256 * 1024 * 1024);
  assert.equal(ANDROID_COMMIT_MAX_BYTES, 96 * 1024 * 1024);

  // 桌面端并发与批上限
  assert.equal(chooseImportConcurrency(makeTasks(1, 1024), false), 1);
  assert.equal(chooseImportConcurrency(makeTasks(3, 1024), false), 3);
  assert.equal(chooseImportConcurrency(makeTasks(10, LARGE_FILE_BYTES), false), 4);
  assert.equal(chooseImportConcurrency(makeTasks(10, LARGE_FILE_BYTES + 1), false), 3);
  assert.equal(chooseImportConcurrency(makeTasks(10, VERY_LARGE_FILE_BYTES), false), 3);
  assert.equal(chooseImportConcurrency(makeTasks(10, VERY_LARGE_FILE_BYTES + 1), false), 2);

  assert.equal(chooseCommitBatchSize(makeTasks(25, 1024), false), DESKTOP_COMMIT_BATCH_SIZE);
  assert.equal(chooseCommitBatchSize(makeTasks(25, LARGE_FILE_BYTES + 1), false), 3); // 3 * 64MiB = 192MiB <= 256MiB, 4th exceeds 256MiB
  assert.equal(chooseCommitBatchSize(makeTasks(25, 16 * 1024 * 1024), false), 16); // 16 * 16MiB = 256MiB <= 256MiB
  assert.equal(chooseCommitBatchSize(makeTasks(25, LARGE_FILE_BYTES + 1).map((t, i) => i === 0 ? t : { ...t, size: 1024 }), false), LARGE_COMMIT_BATCH_SIZE);
  assert.equal(chooseCommitBatchSize(makeTasks(10, VERY_LARGE_FILE_BYTES + 1).map((t, i) => i === 0 ? t : { ...t, size: 1024 }), false), 1); // 首本超 256MiB 上限
  assert.equal(chooseCommitBatchSize(makeTasks(10, VERY_LARGE_FILE_BYTES + 1).map((t, i) => i === 9 ? t : { ...t, size: 1024 }), false), VERY_LARGE_COMMIT_BATCH_SIZE);

  // Android 端并发与批上限
  assert.equal(chooseImportConcurrency(makeTasks(5, 32 * 1024 * 1024), true), ANDROID_IMPORT_CONCURRENCY);
  assert.equal(chooseImportConcurrency(makeTasks(5, 32 * 1024 * 1024 + 1), true), 1);
  assert.equal(chooseCommitBatchSize(makeTasks(15, 1024), true), ANDROID_COMMIT_BATCH_SIZE);
  assert.equal(chooseCommitBatchSize(makeTasks(10, 32 * 1024 * 1024 + 1).map((t, i) => i === 0 ? t : { ...t, size: 1024 }), true), VERY_LARGE_COMMIT_BATCH_SIZE);
  assert.equal(chooseCommitBatchSize(makeTasks(10, 30 * 1024 * 1024), true), 3); // 3 * 30MiB = 90MiB <= 96MiB
});

test('buildImportTasks 正确分类单文件格式与图片目录并剔除垃圾路径', () => {
  const mkFile = (name, relPath = '', type = '') => {
    const file = new File([new Uint8Array(12)], name, { type });
    if (relPath) Object.defineProperty(file, 'customRelativePath', { value: relPath, writable: false });
    return file;
  };

  const tasks = buildImportTasks([
    mkFile('story.kepub.epub'),
    mkFile('manual.pdf'),
    mkFile('comics.cbz'),
    mkFile('bundle.zip'),
    mkFile('novel.azw3'),
    mkFile('help.chm'),
    mkFile('notes.md'),
    mkFile('plain.txt'),
    mkFile('002.jpg', 'Manga/Vol1/002.jpg', 'image/jpeg'),
    mkFile('001.jpg', 'Manga/Vol1/001.jpg', 'image/jpeg'),
    mkFile('._001.jpg', 'Manga/Vol1/._001.jpg', 'image/jpeg'),
    mkFile('a.png', 'Manga/__MACOSX/Vol1/a.png', 'image/png'),
    mkFile('001.webp', 'Manga/Vol2/001.webp', 'image/webp')
  ]);

  try {
    assert.deepEqual(
      tasks.map(task => ({ kind: task.kind, title: task.title, reliable: task.titleIsReliable })),
      [
        { kind: 'epub', title: 'story', reliable: false },
        { kind: 'pdf', title: 'manual', reliable: true },
        { kind: 'archive', title: 'comics', reliable: true },
        { kind: 'archive', title: 'bundle', reliable: true },
        { kind: 'mobi', title: 'novel', reliable: false },
        { kind: 'chm', title: 'help', reliable: false },
        { kind: 'markdown', title: 'notes', reliable: true },
        { kind: 'txt', title: 'plain', reliable: true },
        { kind: 'images', title: 'Vol1', reliable: true },
        { kind: 'images', title: 'Vol2', reliable: true }
      ]
    );
    const vol1 = tasks.find(task => task.kind === 'images' && task.title === 'Vol1');
    assert.deepEqual(vol1.group.files.map(file => file.name), ['001.jpg', '002.jpg']);
    assert.equal(vol1.size, 24);
  } finally {
    for (const task of tasks) {
      if (task.group?.book?.cover?.startsWith('blob:')) URL.revokeObjectURL(task.group.book.cover);
    }
  }
});

test('runImportPipeline 预检跳过同名书且不解析被跳过的文件', async () => {
  const preflightCalls = [];
  const preparedNames = [];
  const { ports, library, progressState } = createPorts({
    library: [{ id: 'existing-alpha', title: 'Alpha', type: 'novel', format: 'txt', pageCount: 1 }],
    duplicateSession: {
      async confirmDuplicates(items) {
        preflightCalls.push(items);
        return false;
      },
      async confirmDuplicate() { return true; },
      hide() {},
      close() {}
    },
    prepareTask: async (task) => {
      preparedNames.push(task.file.name);
      return {
        book: { id: `book_${task.title}`, type: 'novel', format: 'txt', title: task.title, pageCount: 1 },
        source: { kind: 'file', name: task.file.name, size: task.file.size }
      };
    }
  });

  const savedIds = await runImportPipeline([
    new File(['alpha'], 'Alpha.txt'),
    new File(['beta'], 'Beta.txt')
  ], ports);

  assert.equal(preflightCalls.length, 1);
  assert.deepEqual(preflightCalls[0], [{ title: 'Alpha', existingTitle: 'Alpha', count: 1 }]);
  assert.deepEqual(preparedNames, ['Beta.txt']);
  assert.deepEqual(savedIds, ['book_Beta']);
  assert.equal(progressState.skipped, 1);
  assert.equal(progressState.saved, 1);
  assert.equal(library[0].id, 'book_Beta');

  // 全部在预检跳过时直接 dismiss，不触发 begin。
  const allSkipped = createPorts({
    library: [{ id: 'existing-alpha', title: 'Alpha', type: 'novel', format: 'txt', pageCount: 1 }],
    duplicateSession: {
      async confirmDuplicates() { return false; },
      async confirmDuplicate() { return true; },
      hide() {},
      close() {}
    }
  });
  const emptyIds = await runImportPipeline([new File(['alpha'], 'Alpha.txt')], allSkipped.ports);
  assert.deepEqual(emptyIds, []);
  assert.equal(allSkipped.progressState.dismissed, true);
  assert.equal(allSkipped.progressState.begun, null);
});

test('runImportPipeline 批内同名确认拒绝时清理已解析资源与原生暂存目录', async () => {
  const asked = [];
  const { ports, discarded, removedDirs, progressState } = createPorts({
    library: [{ id: 'shelf-1', title: '旧书', type: 'novel', format: 'epub', pageCount: 1 }],
    duplicateSession: {
      async confirmDuplicates() { return true; },
      async confirmDuplicate(book, existing) {
        asked.push({ book: book.title, existing: existing.title });
        return false;
      },
      hide() {},
      close() {}
    },
    prepareTask: async (task) => {
      const title = task.file.name.startsWith('dup') ? '旧书' : '新书';
      return {
        book: {
          id: `epub_${task.title}`,
          type: 'novel',
          format: 'epub',
          title,
          pageCount: 1,
          nativeArchiveStaged: true
        },
        source: { kind: 'file', name: task.file.name, size: task.file.size }
      };
    }
  });

  const savedIds = await runImportPipeline([
    new File(['dup'], 'dup.epub'),
    new File(['new'], 'fresh.epub')
  ], ports);

  assert.deepEqual(asked, [{ book: '旧书', existing: '旧书' }]);
  assert.deepEqual(discarded, ['epub_dup']);
  assert.deepEqual(removedDirs, ['epub_dup']);
  assert.deepEqual(savedIds, ['book_fresh'.replace('book_', 'epub_')]);
  assert.equal(progressState.skipped, 1);
  assert.equal(progressState.saved, 1);
});

test('runImportPipeline 批量写入部分失败与事务失败时降级逐本重试并清理最终失败项', async () => {
  let batchAttempt = 0;
  const { ports, library, discarded, progressState } = createPorts({
    shelf: {
      library: [],
      collections: [],
      async addBooks(items, options = {}) {
        batchAttempt++;
        if (batchAttempt === 1) {
          throw new Error('整批事务失败');
        }
        // 第二次场景：仅返回部分失败
        const ok = items[0];
        await options.onSaved?.(ok.book);
        return { saved: [ok.book], failed: [{ book: items[1].book, error: new Error('单本暂存失败') }] };
      },
      async addBook(book, _source, options = {}) {
        if (book.id === 'txt_fail') throw new Error('单本写盘失败');
        await options.onSaved?.(book);
        return { persistence: null };
      }
    },
    prepareTask: async (task) => ({
      book: { id: `txt_${task.title}`, type: 'novel', format: 'txt', title: task.title, pageCount: 1 },
      source: { kind: 'file', name: task.file.name, size: task.file.size }
    })
  });

  // 场景一：整批事务失败后逐本重试，ok 成功、fail 清理。
  const ids1 = await runImportPipeline([
    new File(['ok'], 'ok.txt'),
    new File(['fail'], 'fail.txt')
  ], ports);
  assert.deepEqual(ids1, ['txt_ok']);
  assert.deepEqual(discarded, ['txt_fail']);
  assert.equal(progressState.saved, 1);
  assert.equal(progressState.failures.length, 1);
  assert.equal(progressState.failures[0].name, 'fail');
  assert.equal(library.length, 0); // 使用自定义 stub shelf，未修改其 library 数组

  // 场景二：addBooks 返回 partial failed，只重试失败项且恢复成功。
  discarded.length = 0;
  progressState.saved = 0;
  progressState.failures.length = 0;
  const ids2 = await runImportPipeline([
    new File(['first'], 'first.txt'),
    new File(['second'], 'second.txt')
  ], ports);
  assert.deepEqual(ids2, ['txt_first', 'txt_second']);
  assert.deepEqual(discarded, []);
  assert.equal(progressState.saved, 2);
});

test('runImportPipeline 在取消与原生回退异常时中止后续调度并回滚未提交暂存资源', async () => {
  // 1) 取消门闩：第一本完成后置 cancelRequested，第二本及后续批次不再调度。
  const startedNames = [];
  const cancelHarness = createPorts({
    prepareTask: async (task) => {
      startedNames.push(task.file.name);
      if (task.file.name === '1.txt') {
        cancelHarness.progressState.cancelRequested = true;
      }
      return {
        book: { id: `txt_${task.title}`, type: 'novel', format: 'txt', title: task.title, pageCount: 1 },
        source: { kind: 'file', name: task.file.name, size: task.file.size }
      };
    }
  });
  // 让前两本处于小体积高并发也不至于同时抢跑：在 size 设 > 32MiB 或通过 Android/大文件门控？
  // 改用 25 本或直接验证第一批完成后第二批不会开始：这里 25 个任务会分成两批（20 + 5）。
  const manyFiles = Array.from({ length: 22 }, (_, i) => new File(['x'], `${i + 1}.txt`));
  const cancelledIds = await runImportPipeline(manyFiles, cancelHarness.ports);
  assert.equal(cancelHarness.progressState.finished, true);
  assert.ok(startedNames.length <= 20, '取消后第二批任务不得再调度');
  assert.ok(cancelledIds.length <= 20);

  // 2) nativeImportFallback 致命错误：已有 partialResults 必须通过 discardBook + removeBookDir 回滚。
  const fallbackHarness = createPorts({
    prepareTask: async (task) => {
      if (task.file.name === '1.txt') {
        return {
          book: {
            id: 'epub_partial',
            type: 'manga',
            format: 'epub',
            title: 'partial',
            pageCount: 1,
            nativeArchiveStaged: true
          },
          source: { kind: 'file', name: '1.txt', size: 1 }
        };
      }
      const err = new Error('需要重新选择');
      err.nativeImportFallback = true;
      throw err;
    }
  });

  await assert.rejects(
    runImportPipeline([
      new File(['a'], '1.txt'),
      new File(['b'], '2.txt')
    ], fallbackHarness.ports),
    err => err.nativeImportFallback === true && err.nativeSavedCount === 0
  );
  assert.deepEqual(fallbackHarness.discarded, ['epub_partial']);
  assert.deepEqual(fallbackHarness.removedDirs, ['epub_partial']);
  assert.equal(fallbackHarness.progressState.finished, true);
});

test('releaseImportedBookRuntime 清理漫画自带 toc 等运行时字段', async () => {
  const book = {
    id: 'epub_manga_runtime',
    type: 'manga',
    format: 'epub',
    title: '测试漫画',
    cover: null,
    coverBlob: null,
    toc: [{ title: '第一话', pageIndex: 0, depth: 0 }],
    epubOutline: [{ title: 'x', depth: 0, chapterIndex: 0 }],
    pageItems: [{ url: null }],
    chapters: [{ title: 'c' }]
  };
  await releaseImportedBookRuntime(book, null, async () => {});
  assert.equal(book.toc, null);
  assert.equal(book.epubOutline, null);
  assert.equal(book.pageItems, null);
  assert.equal(book.chapters, null);
  assert.equal(book.restored, true);
});
