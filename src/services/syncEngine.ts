/* ============================================================================
   HOMURA · 离线优先元数据同步引擎
   ----------------------------------------------------------------------------
   本地持久数据与比较基线的差异就是待发送变更，进程中断不会丢掉内存队列。
   按字段使用逻辑版本合并；网络写入使用 ETag，提交本地时再次核对并发编辑。
   ========================================================================== */

import { normalizeCollectionParents } from './collections.ts';
import type { BookSource, Collection, ReadingProgress } from '../types.ts';
import { nativeReferenceSourceKey } from './syncIdentity.ts';
import { mergeSyncDocuments, syncRecordKey, validateSyncDocument, type SyncDocument, type SyncKind, type SyncRecord } from './syncModel.ts';
import { localSnapshotSignature, portableProgress, replacePortableProgress, type SyncLocalSnapshot } from './syncSnapshot.ts';

interface Baseline {
  favorites: Record<string, boolean>;
  progress: Record<string, Record<string, number> | null>;
  memberships: Record<string, string | null>;
  collections: Record<string, { title: string; createdAt: number }>;
}

interface UnmatchedEdits {
  favorite?: boolean;
  progress?: Record<string, number> | null;
  membership?: string | null;
}

export interface SyncEngineState {
  id: string;
  revision: number;
  deviceId: string;
  document: SyncDocument;
  baseline: Baseline;
  identities: Record<string, string>;
  identitySignatures?: Record<string, string>;
  unmatchedEdits?: Record<string, UnmatchedEdits>;
  uploaded: string;
  lastSyncAt: number | null;
}

export interface SyncStats {
  pendingCount: number;
  matchedCount: number;
  unmatchedCount: number;
  remoteOnlyCount: number;
  lastSyncAt: number | null;
}

export type SyncPhase =
  | { phase: 'checking'; checked: number; total: number }
  | { phase: 'preparing' | 'reading' | 'applying' | 'uploading' | 'refreshing' };

interface SyncObservation {
  onPhase?: (phase: SyncPhase) => void;
  references?: Map<string, { sourceKey: string; identity?: string; signature?: string; unavailable: boolean }>;
}

export type SyncCloudProvider = 'gdrive' | 'onedrive';

export interface SyncEngineDependencies {
  profileId: string;
  deviceId: string;
  syncCloudProvider?: SyncCloudProvider;
  loadState(): Promise<SyncEngineState | null>;
  saveState(state: SyncEngineState, previousRevision: number): Promise<void>;
  readSnapshot(): Promise<SyncLocalSnapshot>;
  getSource(id: string): Promise<BookSource | undefined>;
  prepareIdentity?(source: BookSource): Promise<{ source: BookSource; signature: string | null }>;
  fingerprint(source: BookSource): Promise<string>;
  applySnapshot(expected: SyncLocalSnapshot, next: SyncLocalSnapshot): Promise<void>;
  activeBookId?(): string | null;
  isCurrent?(): boolean;
  now?(): number;
}

export interface SyncTransport {
  read(): Promise<{ document: unknown | null; etag: string | null }>;
  write(document: SyncDocument, etag: string | null): Promise<void>;
}

const emptyDocument = (): SyncDocument => ({ schemaVersion: 1, records: [] });
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const dictionary = <T>(): Record<string, T> => Object.create(null) as Record<string, T>;
const emptyBaseline = (): Baseline => ({
  favorites: dictionary(), progress: dictionary(), memberships: dictionary(), collections: dictionary()
});

const CLOUD_ID_SUFFIX = /^[a-f0-9]{64}$/;
const isCloudBook = (book: SyncLocalSnapshot['books'][number]) =>
  book.remote === true || book.id.startsWith('webdav_') || book.id.startsWith('gdrive_') || book.id.startsWith('onedrive_');
const isGDriveBook = (book: SyncLocalSnapshot['books'][number]) => book.id.startsWith('gdrive_');
const isOneDriveBook = (book: SyncLocalSnapshot['books'][number]) => book.id.startsWith('onedrive_');
// 向后兼容键域：WebDAV 仅 sha256；Google Drive 仅 sha256+gdrive；OneDrive 同步 sha256+onedrive+gdrive。
const isSyncableCloudBook = (book: SyncLocalSnapshot['books'][number], provider?: SyncCloudProvider) => {
  if (provider === 'gdrive') return isGDriveBook(book);
  if (provider === 'onedrive') return isOneDriveBook(book) || isGDriveBook(book);
  return false;
};
const cloudIdentityForBook = (book: SyncLocalSnapshot['books'][number]): string | null => {
  if (isGDriveBook(book)) {
    const suffix = book.id.slice('gdrive_'.length);
    return CLOUD_ID_SUFFIX.test(suffix) ? `gdrive:${suffix}` : null;
  }
  if (isOneDriveBook(book)) {
    const suffix = book.id.slice('onedrive_'.length);
    return CLOUD_ID_SUFFIX.test(suffix) ? `onedrive:${suffix}` : null;
  }
  return null;
};
const syncableBooks = (snapshot: SyncLocalSnapshot, provider?: SyncCloudProvider) =>
  snapshot.books.filter(book => !isCloudBook(book) || isSyncableCloudBook(book, provider));

function project(snapshot: SyncLocalSnapshot, provider?: SyncCloudProvider): Baseline {
  const baseline = emptyBaseline();
  const memberships = new Map<string, string>();
  for (const item of snapshot.collections) {
    baseline.collections[item.id] = { title: item.title || item.name || '未命名合集', createdAt: item.createdAt || 0 };
    for (const id of item.bookIds) if (!memberships.has(id)) memberships.set(id, item.id);
  }
  const progress = new Map(snapshot.progress.map(item => [String(item.id), item]));
  for (const book of syncableBooks(snapshot, provider)) {
    baseline.favorites[book.id] = !!book.favorite;
    baseline.progress[book.id] = portableProgress(progress.get(book.id));
    baseline.memberships[book.id] = memberships.get(book.id) || null;
  }
  return baseline;
}

function stats(state: SyncEngineState, snapshot: SyncLocalSnapshot, unavailable: ReadonlySet<string>, provider?: SyncCloudProvider): SyncStats {
  const books = syncableBooks(snapshot, provider);
  const currentIds = new Set(books.map(book => book.id));
  const fingerprints = new Set(Object.entries(state.identities).filter(([id]) => currentIds.has(id) && !unavailable.has(id)).map(([, key]) => key));
  const remoteKeys = new Set(state.document.records.filter(record => record.kind !== 'collection' && !record.deleted).map(record => record.key));
  let uploaded: SyncDocument;
  try { uploaded = state.uploaded ? validateSyncDocument(JSON.parse(state.uploaded)) : emptyDocument(); } catch { uploaded = emptyDocument(); }
  const prior = new Map(uploaded.records.map(record => [syncRecordKey(record), record]));
  return {
    pendingCount: state.document.records.filter(record => !equal(prior.get(syncRecordKey(record)), record)).length
      + Object.values(state.unmatchedEdits || {}).reduce((sum, edits) => sum + Object.keys(edits).length, 0),
    matchedCount: books.filter(book => !!state.identities[book.id] && !unavailable.has(book.id)).length,
    unmatchedCount: books.filter(book => !state.identities[book.id] || unavailable.has(book.id)).length,
    remoteOnlyCount: [...remoteKeys].filter(key => !fingerprints.has(key)).length,
    lastSyncAt: state.lastSyncAt
  };
}

export function createSyncEngine(deps: SyncEngineDependencies) {
  let tail = Promise.resolve<unknown>(undefined);
  const unavailable = new Set<string>();
  const identityFor = (state: SyncEngineState, id: string) => unavailable.has(id) ? undefined : state.identities[id];
  const run = <T>(task: () => Promise<T>): Promise<T> => {
    const result = tail.then(task);
    tail = result.catch(() => {});
    return result;
  };
  const checkCurrent = () => {
    if (deps.isCurrent && !deps.isCurrent()) throw new Error('同步配置已改变，请重试');
  };
  const load = async (): Promise<SyncEngineState> => (await deps.loadState()) || {
    id: deps.profileId, revision: 0, deviceId: deps.deviceId, document: emptyDocument(),
    baseline: emptyBaseline(), identities: {}, uploaded: '', lastSyncAt: null
  };
  async function save(state: SyncEngineState) {
    checkCurrent();
    const revision = state.revision;
    state.revision++;
    await deps.saveState(state, revision);
  }

  async function observe(state: SyncEngineState, snapshot: SyncLocalSnapshot, observation?: SyncObservation) {
    checkCurrent();
    const previous = state.baseline;
    const baseline = project(snapshot, deps.syncCloudProvider);
    const unmatchedEdits = state.unmatchedEdits ||= dictionary();
    const signatures = state.identitySignatures ||= dictionary();
    const books = syncableBooks(snapshot, deps.syncCloudProvider);
    const currentIds = new Set(books.map(book => book.id));
    for (const id of Object.keys(unmatchedEdits)) {
      if (!currentIds.has(id)) delete unmatchedEdits[id];
    }
    for (const id of Object.keys(state.identities)) {
      if (!currentIds.has(id)) delete state.identities[id];
    }
    for (const id of Object.keys(signatures)) {
      if (!currentIds.has(id)) delete signatures[id];
    }
    unavailable.clear();
    const changedIdentities = new Set<string>();
    const references = observation?.references;
    for (const [index, book] of books.entries()) {
      const { id } = book;
      if (isSyncableCloudBook(book, deps.syncCloudProvider)) {
        const cloudKey = cloudIdentityForBook(book);
        if (cloudKey) {
          const oldKey = state.identities[id];
          if (oldKey && oldKey !== cloudKey) changedIdentities.add(id);
          state.identities[id] = cloudKey;
          delete signatures[id];
        } else {
          unavailable.add(id);
        }
        continue;
      }
      const oldKey = state.identities[id];
      if (oldKey && !deps.prepareIdentity) continue;
      let sourceKey: string | null = null;
      let checking = false;
      try {
        const source = await deps.getSource(id);
        if (!source) throw new Error('原文件来源不存在');
        // IndexedDB 每次读取都会克隆来源；比较引用记录，避免对同一个文件重复发原生检查。
        sourceKey = references ? nativeReferenceSourceKey(source) : null;
        const cached = references?.get(id);
        if (cached && cached.sourceKey === sourceKey && cached.identity === oldKey && cached.signature === signatures[id]) {
          if (cached.unavailable) unavailable.add(id);
          continue;
        }
        checking = true;
        observation?.onPhase?.({ phase: 'checking', checked: index, total: books.length });
        const prepared = deps.prepareIdentity ? await deps.prepareIdentity(source) : { source, signature: null };
        if (oldKey && (prepared.signature ?? undefined) === signatures[id]) continue;
        const key = await deps.fingerprint(prepared.source);
        if (oldKey && oldKey !== key) changedIdentities.add(id);
        state.identities[id] = key;
        if (prepared.signature === null) delete signatures[id];
        else signatures[id] = prepared.signature;
      } catch {
        // 保留上次已知身份用于恢复比较，但本轮不拿它应用或发布书籍编辑。
        unavailable.add(id);
      } finally {
        if (sourceKey) references?.set(id, {
          sourceKey, identity: state.identities[id], signature: signatures[id], unavailable: unavailable.has(id)
        });
        else references?.delete(id);
        if (checking) observation?.onPhase?.({ phase: 'checking', checked: index + 1, total: books.length });
      }
    }
    checkCurrent();
    let counter = state.document.records.reduce((maximum, record) => Math.max(maximum, record.version.counter), 0);
    const records = new Map(state.document.records.map(record => [syncRecordKey(record), record]));
    const put = (kind: SyncKind, key: string, value: unknown, deleted = false) => {
      const old = records.get(`${kind}:${key}`);
      if (old && !!old.deleted === deleted && equal(old.value, value)) return;
      if (counter >= Number.MAX_SAFE_INTEGER - 2) throw new Error('同步版本计数已达上限');
      const record: SyncRecord = { kind, key, value, version: { counter: ++counter, deviceId: state.deviceId } };
      if (deleted) record.deleted = true;
      records.set(syncRecordKey(record), record);
    };
    for (const [id, value] of Object.entries(baseline.collections)) {
      if (!equal(previous.collections[id], value)) put('collection', id, value);
    }
    for (const id of Object.keys(previous.collections)) {
      if (!baseline.collections[id]) put('collection', id, null, true);
    }
    for (const book of books) {
      const key = identityFor(state, book.id);
      const firstSeen = !(book.id in previous.favorites);
      const initial = firstSeen || changedIdentities.has(book.id);
      const favorite = baseline.favorites[book.id];
      const progress = baseline.progress[book.id];
      const membership = baseline.memberships[book.id];
      if (!key) {
        const edits = unmatchedEdits[book.id] ||= {};
        if (firstSeen ? favorite : favorite !== previous.favorites[book.id]) edits.favorite = favorite;
        if (firstSeen ? progress !== null : !equal(progress, previous.progress[book.id])) edits.progress = progress;
        if (firstSeen ? membership !== null : membership !== previous.memberships[book.id]) edits.membership = membership;
        if (!Object.keys(edits).length) delete unmatchedEdits[book.id];
        continue;
      }
      // 尚未取得指纹时的取消/清空也是编辑意图，不能误当作首次导入的默认值。
      const edits = unmatchedEdits[book.id] || {};
      if ('favorite' in edits || (initial ? favorite : favorite !== previous.favorites[book.id])) put('favorite', key, favorite);
      if ('progress' in edits || (initial ? progress !== null : !equal(progress, previous.progress[book.id]))) put('progress', key, progress, progress === null);
      if ('membership' in edits || (initial ? membership !== null : membership !== previous.memberships[book.id])) put('membership', key, membership);
      delete unmatchedEdits[book.id];
    }
    state.document = validateSyncDocument({ schemaVersion: 1, records: [...records.values()] });
    state.baseline = baseline;
    return state;
  }

  function materialize(state: SyncEngineState, snapshot: SyncLocalSnapshot): SyncLocalSnapshot {
    const records = new Map(state.document.records.map(record => [syncRecordKey(record), record]));
    const books = snapshot.books.map(book => {
      const favorite = records.get(`favorite:${identityFor(state, book.id)}`);
      return favorite ? { ...book, favorite: !favorite.deleted && favorite.value === true } : book;
    });
    const progress = new Map(snapshot.progress.map(record => [String(record.id), record]));
    for (const book of books) {
      if (book.id === deps.activeBookId?.()) continue;
      const record = records.get(`progress:${identityFor(state, book.id)}`);
      if (!record) continue;
      const next = replacePortableProgress(progress.get(book.id), record.deleted ? null : record.value as ReadingProgress);
      if (next) progress.set(book.id, { ...next, id: book.id });
      else progress.delete(book.id);
    }
    const collections = new Map<string, Collection>();
    for (const item of snapshot.collections) collections.set(item.id, { ...item, bookIds: [] });
    for (const record of state.document.records.filter(item => item.kind === 'collection')) {
      if (record.deleted) collections.delete(record.key);
      else collections.set(record.key, { ...collections.get(record.key), id: record.key, ...(record.value as { title: string; createdAt: number }), bookIds: [] });
    }
    for (const book of books) {
      const record = records.get(`membership:${identityFor(state, book.id)}`);
      const keepLocalMembership = isCloudBook(book) && !isSyncableCloudBook(book, deps.syncCloudProvider);
      const target = keepLocalMembership
        ? snapshot.collections.find(item => item.bookIds.includes(book.id))?.id
        : record ? (!record.deleted ? record.value : null) : state.baseline.memberships[book.id];
      if (typeof target === 'string') collections.get(target)?.bookIds.push(book.id);
    }
    for (const item of collections.values()) {
      const members = new Set(item.bookIds);
      const previousOrder = snapshot.collections.find(previous => previous.id === item.id)?.bookIds || [];
      const retained = previousOrder.filter(id => members.delete(id));
      item.bookIds = retained.concat([...members]);
    }
    return { books, progress: [...progress.values()], collections: normalizeCollectionParents([...collections.values()]) };
  }

  async function capture(observation?: SyncObservation) {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const state = await load();
        const snapshot = await deps.readSnapshot();
        await observe(state, snapshot, observation);
        await save(state);
        return stats(state, snapshot, unavailable, deps.syncCloudProvider);
      } catch (error) {
        if ((error as Error).message !== 'SYNC_STATE_CHANGED' || attempt === 3) throw error;
      }
    }
    throw new Error('同步状态保存失败');
  }

  async function synchronize(transport: SyncTransport, onPhase?: SyncObservation['onPhase']) {
    const observation: SyncObservation = { onPhase, references: new Map() };
    await capture(observation);
    let rejectedEtag: string | null | undefined;
    let triedQuotedFallbackFor: string | null = null;
    for (let attempt = 0; attempt < 5; attempt++) {
      checkCurrent();
      onPhase?.({ phase: 'reading' });
      const remote = await transport.read();
      let writeEtag = remote.etag;
      if (rejectedEtag !== undefined && rejectedEtag === remote.etag) {
        if (deps.syncCloudProvider === 'gdrive' || deps.syncCloudProvider === 'onedrive') {
          throw new Error('远端同步文档已变化，请稍后重试');
        }
        // 部分服务端 GET 返回未加引号的 ETag，但 PUT 的 If-Match 要求按 RFC 9110 加双引号；
        // 仅在版本未变化时改用加引号格式做一次有条件的 If-Match 重试，绝不降级为无条件覆盖。
        const canRetryQuoted = remote.etag !== null
          && remote.etag.length <= 1022
          && !remote.etag.startsWith('"')
          && !remote.etag.includes('"')
          && triedQuotedFallbackFor !== remote.etag;
        if (!canRetryQuoted) {
          throw new Error('WebDAV 服务器拒绝条件写入，请检查目录与服务器兼容性');
        }
        triedQuotedFallbackFor = remote.etag;
        writeEtag = `"${remote.etag}"`;
      } else if (remote.etag !== triedQuotedFallbackFor) {
        triedQuotedFallbackFor = null;
      }
      rejectedEtag = undefined;
      const remoteDocument = remote.document === null ? emptyDocument() : validateSyncDocument(remote.document);
      try {
        const state = await load();
        // 先观察离线期间的本地差异，再合并远端；没有本地记录的作品不会覆盖远端默认值。
        let snapshot = await deps.readSnapshot();
        await observe(state, snapshot, observation);
        state.document = mergeSyncDocuments(state.document, remoteDocument);
        await save(state);
        for (let localAttempt = 0; localAttempt < 5; localAttempt++) {
          checkCurrent();
          if (localAttempt > 0) {
            snapshot = await deps.readSnapshot();
            await observe(state, snapshot, observation);
          }
          onPhase?.({ phase: 'applying' });
          const next = materialize(state, snapshot);
          try {
            if (localSnapshotSignature(next) !== localSnapshotSignature(snapshot)) await deps.applySnapshot(snapshot, next);
            state.baseline = project(next, deps.syncCloudProvider);
            await save(state);
            break;
          } catch (error) {
            if ((error as Error).message !== 'SYNC_LOCAL_CHANGED' || localAttempt === 4) throw error;
          }
        }
        checkCurrent();
        onPhase?.({ phase: 'uploading' });
        await transport.write(state.document, writeEtag);
        state.uploaded = JSON.stringify(state.document);
        state.lastSyncAt = (deps.now || Date.now)();
        await save(state);
        return stats(state, await deps.readSnapshot(), unavailable, deps.syncCloudProvider);
      } catch (error) {
        const detail = error as { message?: string; code?: string };
        if (detail.code === 'CONFLICT') rejectedEtag = remote.etag;
        else if (detail.message !== 'SYNC_STATE_CHANGED') throw error;
      }
    }
    throw new Error('同步冲突频繁，请稍后重试');
  }

  return {
    capture: (onPhase?: SyncObservation['onPhase']) => run(() => capture({ onPhase })),
    sync: (transport: SyncTransport, onPhase?: SyncObservation['onPhase']) => run(() => synchronize(transport, onPhase))
  };
}
