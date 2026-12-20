import test from 'node:test';
import assert from 'node:assert/strict';

const { createSmartStorageRuntime } = await import('../src/services/smartStorageRuntime.ts');

const DAY_MS = 24 * 60 * 60 * 1000;

function makeActivity(bookId, lastReadAt = Date.now()) {
  const day = offset => new Date(lastReadAt - offset * DAY_MS).toISOString().slice(0, 10);
  return {
    bookId,
    readingDates: [day(0), day(1), day(2)],
    coldOpenSamples: [
      { at: lastReadAt - DAY_MS, durationMs: 4000 },
      { at: lastReadAt, durationMs: 4200 }
    ],
    lastReadAt,
    updatedAt: lastReadAt
  };
}

function makeFakeSmartRepo(activities = [], archives = []) {
  const activityMap = new Map(activities.map(item => [item.bookId, item]));
  const archiveMap = new Map(archives.map(item => [item.bookId, item]));
  const deletedArchives = [];
  const savedArchives = [];
  const deletedLearning = [];
  let cleared = 0;
  return {
    deletedArchives,
    savedArchives,
    deletedLearning,
    get cleared() { return cleared; },
    async recordActivity(commit) {
      if (!activityMap.has(commit.bookId)) activityMap.set(commit.bookId, makeActivity(commit.bookId, commit.at));
    },
    async listActivities() { return [...activityMap.values()]; },
    async listAutoArchiveSummaries() {
      return [...archiveMap.values()].map(item => ({
        bookId: item.bookId,
        bytes: item.bytes,
        sourceFingerprint: item.archive.sourceFingerprint,
        createdAt: item.createdAt ?? Date.now(),
        updatedAt: item.updatedAt ?? Date.now()
      }));
    },
    async loadAutoArchive(bookId) {
      return archiveMap.get(bookId) ?? null;
    },
    async saveAutoArchive(bookId, archive) {
      savedArchives.push({ bookId, archive });
      archiveMap.set(bookId, { bookId, bytes: archive.bytes, archive, createdAt: Date.now(), updatedAt: Date.now() });
    },
    async deleteAutoArchive(bookId) {
      deletedArchives.push(bookId);
      archiveMap.delete(bookId);
    },
    async deleteBookLearning(bookId) {
      deletedLearning.push(bookId);
      activityMap.delete(bookId);
      archiveMap.delete(bookId);
    },
    async clear() {
      cleared++;
      activityMap.clear();
      archiveMap.clear();
    }
  };
}

test('smartStorageRuntime 在 disabled 时不访问存储', async () => {
  let touched = false;
  const runtime = createSmartStorageRuntime({
    readConfig: () => ({ enabled: false, budgetMb: 10 }),
    createRepository: () => {
      touched = true;
      return makeFakeSmartRepo();
    }
  });
  await runtime.maintainArchives({ id: 'b1' });
  assert.equal(runtime.scheduleSmartStorage({ id: 'b1' }), undefined);
  assert.equal(touched, false);
});

test('smartStorageRuntime 计算并回写指纹，在预算内保存智能存档', async () => {
  const fingerprintUpdates = [];
  const fakeRepo = makeFakeSmartRepo([makeActivity('b1')]);
  const runtime = createSmartStorageRuntime({
    readConfig: () => ({ enabled: true, budgetMb: 10 }),
    createRepository: () => fakeRepo,
    store: {
      getSource: async () => ({ kind: 'file', name: 'n.txt', nativeReference: 'ref-1' }),
      updateSourceContentFingerprint: async (id, ref, fp) => {
        fingerprintUpdates.push({ id, ref, fp });
      }
    },
    fingerprintSource: async () => 'fp-computed',
    canStoreManagedNovel: () => true,
    buildManagedNovel: async (book, fp) => ({ bytes: 1024, sourceFingerprint: fp, format: 'txt', chapters: [] })
  });

  await runtime.maintainArchives({ id: 'b1', type: 'novel', format: 'txt' });
  assert.deepEqual(fingerprintUpdates, [{ id: 'b1', ref: 'ref-1', fp: 'fp-computed' }]);
  assert.equal(fakeRepo.savedArchives.length, 1);
  assert.equal(fakeRepo.savedArchives[0].bookId, 'b1');
  assert.equal(fakeRepo.savedArchives[0].archive.sourceFingerprint, 'fp-computed');
});

test('smartStorageRuntime 仅在指纹一致时安全淘汰空闲存档，原文件变化或报错时保留', async () => {
  const oldAt = Date.now() - 60 * DAY_MS;
  const fakeRepo = makeFakeSmartRepo(
    [makeActivity('idle-ok', oldAt), makeActivity('idle-changed', oldAt), makeActivity('idle-error', oldAt)],
    [
      { bookId: 'idle-ok', bytes: 100, archive: { sourceFingerprint: 'fp-ok' }, createdAt: oldAt, updatedAt: oldAt },
      { bookId: 'idle-changed', bytes: 100, archive: { sourceFingerprint: 'fp-old' }, createdAt: oldAt, updatedAt: oldAt },
      { bookId: 'idle-error', bytes: 100, archive: { sourceFingerprint: 'fp-err' }, createdAt: oldAt, updatedAt: oldAt }
    ]
  );
  const sources = {
    'idle-ok': { kind: 'file', nativeReference: 'ref-ok', contentFingerprint: 'fp-ok' },
    'idle-changed': { kind: 'file', nativeReference: 'ref-changed', contentFingerprint: 'fp-old' },
    'idle-error': { kind: 'file', nativeReference: 'ref-error', contentFingerprint: 'fp-err' }
  };
  const runtime = createSmartStorageRuntime({
    readConfig: () => ({ enabled: true, budgetMb: 1 }),
    createRepository: () => fakeRepo,
    store: {
      getSource: async id => sources[id] ?? null,
      updateSourceContentFingerprint: async () => {}
    },
    fingerprintSource: async source => {
      if (source.nativeReference === 'ref-ok') return 'fp-ok';
      if (source.nativeReference === 'ref-changed') return 'fp-DIFFERENT';
      throw new Error('permission lost');
    }
  });

  await runtime.maintainArchives();
  assert.deepEqual(fakeRepo.deletedArchives, ['idle-ok']);
});

test('loadSmartArchive 仅在 sourceFingerprint 匹配时返回存档', async () => {
  const fakeRepo = makeFakeSmartRepo([], [
    { bookId: 'b1', bytes: 50, archive: { sourceFingerprint: 'fp-match', format: 'txt', chapters: [] } }
  ]);
  const runtime = createSmartStorageRuntime({ createRepository: () => fakeRepo });
  assert.equal(await runtime.loadSmartArchive('b1', { kind: 'file', nativeReference: 'r', contentFingerprint: 'fp-other' }), null);
  assert.equal((await runtime.loadSmartArchive('b1', { kind: 'file', nativeReference: 'r', contentFingerprint: 'fp-match' }))?.sourceFingerprint, 'fp-match');
  assert.equal(await runtime.loadSmartArchive('b1', { kind: 'file', contentFingerprint: 'fp-match' }), null);
});

test('buildManagedNovel 抛错时降级不崩溃', async () => {
  const fakeRepo = makeFakeSmartRepo([makeActivity('b1')]);
  const originalWarn = console.warn;
  console.warn = () => {};
  try {
    const runtime = createSmartStorageRuntime({
      readConfig: () => ({ enabled: true, budgetMb: 10 }),
      createRepository: () => fakeRepo,
      store: {
        getSource: async () => ({ kind: 'file', name: 'n.txt', nativeReference: 'ref-1', contentFingerprint: 'fp-1' }),
        updateSourceContentFingerprint: async () => {}
      },
      canStoreManagedNovel: () => true,
      buildManagedNovel: async () => { throw new Error('serialize failed'); }
    });
    await runtime.maintainArchives({ id: 'b1', type: 'novel', format: 'txt' });
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(fakeRepo.savedArchives.length, 0);
});
