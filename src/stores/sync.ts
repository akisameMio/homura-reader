/* ============================================================================
   HOMURA · 可选 WebDAV 元数据同步
   ----------------------------------------------------------------------------
   localStorage 仅保存地址、账号与开关；原生端密码存入私有凭据文件，纯 Web 端
   仅保留在当前会话内存中，移除连接时一并清除。同步失败不阻断本地操作；自动同步
   限流，重新联网、回到前台和退出阅读后再次尝试。
   ========================================================================== */

import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { createSyncEngine, type SyncPhase, type SyncStats } from '../services/syncEngine.ts';
import { loadSyncState, saveSyncState } from '../services/syncPersistence.ts';
import { fingerprintSource, prepareSourceIdentity } from '../services/syncIdentity.ts';
import { HomuraStore, subscribeMetadataChanges } from '../services/storage.ts';
import { remoteBookProviderFromId, setRemoteBookCredentialsProvider } from '../services/remoteBookSource.ts';
import { retryFailedRemoteCovers, setRemoteCoverLoader } from '../services/bookCover.ts';
import { WebDavBooksClient } from '../services/webdavBooks.ts';
import { WebDavClient, needsWebDavHttpApproval, normalizeWebDavUrl, webDavNativeMessage } from '../services/webdav.ts';
import { canUseNativeBridge, invokeNativeCommand } from '../services/nativeRuntime.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import { remoteRangeCache } from '../services/remoteRangeCache.ts';
import { toast } from '../services/toast.ts';
import { t } from '../composables/useI18n.ts';
import { useShelfStore } from './shelf.ts';
import { useReaderStore } from './reader.ts';

const CONFIG_KEY = 'homura_webdav_sync';
const AUTO_SYNC_DELAY = 15_000;
const REFRESH_INTERVAL = 60_000;

interface SavedConfig {
  url: string;
  username: string;
  enabled: boolean;
  autoSync: boolean;
  syncRemoteBooks?: boolean;
  organizeRemoteFolders?: boolean;
}

interface LegacySavedConfig extends Partial<SavedConfig> {
  password?: unknown;
}

interface WebDavTrust {
  allowHttp: boolean;
  hasCertificate: boolean;
}

interface WebDavTrustChanges {
  allowHttp?: boolean;
  certificate?: string | null;
}

const DEFAULT_TRUST: WebDavTrust = { allowHttp: false, hasCertificate: false };

export const useSyncStore = defineStore('sync', () => {
  const shelf = useShelfStore();
  const reader = useReaderStore();
  const config = ref({ url: '', username: '' });
  const password = ref('');
  const trust = shallowRef(DEFAULT_TRUST);
  const enabled = ref(false);
  const autoSync = ref(true);
  const syncRemoteBooks = ref(false);
  const organizeRemoteFolders = ref(true);
  const remoteCacheBudgetMb = ref(remoteRangeCache.getBudgetMb());
  const status = ref<'idle' | 'testing' | 'syncing' | 'error'>('idle');
  const activePhase = shallowRef<SyncPhase | null>(null);
  const capturePhase = shallowRef<SyncPhase | null>(null);
  const syncPhase = computed(() => {
    const phase = activePhase.value;
    return !phase || phase.phase === 'preparing' ? capturePhase.value ?? phase : phase;
  });
  const error = ref('');
  const remoteSyncStatus = ref<'idle' | 'syncing' | 'error'>('idle');
  const remoteSyncError = ref('');
  const lastSyncAt = ref<number | null>(null);
  const pendingCount = ref(0);
  const matchedCount = ref(0);
  const unmatchedCount = ref(0);
  const remoteOnlyCount = ref(0);
  const engine = shallowRef<ReturnType<typeof createSyncEngine> | null>(null);
  let initialized: Promise<void> | null = null;
  let generation = 0;
  let remoteScan: WebDavBooksClient | null = null;
  let sessionReady = false;
  let captureTimer: ReturnType<typeof setTimeout> | null = null;
  let captureAfterSync = false;
  let networkTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAttempt = 0;

  setRemoteBookCredentialsProvider(async () => {
    await initialize();
    if (!config.value.url) throw new Error('请在 WebDAV 设置中连接此云端书籍的服务器');
    if (config.value.username && !sessionReady) throw new Error('请在 WebDAV 设置中重新填写并保存本次会话密码');
    return { ...config.value, password: password.value };
  });

  setRemoteCoverLoader(async book => {
    const provider = remoteBookProviderFromId(book.id);
    if (provider === 'gdrive') {
      const { useGDriveStore } = await import('./gdrive.ts');
      const gdrive = useGDriveStore();
      await gdrive.initialize();
      const { fetchRemoteBookCover } = await import('../services/remoteBooks.ts');
      const result = await fetchRemoteBookCover(book.id);
      if (!result) return null;
      await runShelfMutation(async () => {
        const current = shelf.library.find(item => item.id === book.id);
        if (!current) return;
        await HomuraStore.updateBookMeta(book.id, result.meta);
        const latest = shelf.library.find(item => item.id === book.id);
        if (latest) shelf.touchBook({ ...latest, ...result.meta, coverBlob: null });
      });
      return result.coverBlob;
    }
    if (provider === 'onedrive') {
      const { useOneDriveStore } = await import('./onedrive.ts');
      const onedrive = useOneDriveStore();
      await onedrive.initialize();
      const { fetchRemoteBookCover } = await import('../services/remoteBooks.ts');
      const result = await fetchRemoteBookCover(book.id);
      if (!result) return null;
      await runShelfMutation(async () => {
        const current = shelf.library.find(item => item.id === book.id);
        if (!current) return;
        await HomuraStore.updateBookMeta(book.id, result.meta);
        const latest = shelf.library.find(item => item.id === book.id);
        if (latest) shelf.touchBook({ ...latest, ...result.meta, coverBlob: null });
      });
      return result.coverBlob;
    }
    await initialize();
    const currentGeneration = generation;
    const { fetchRemoteBookCover } = await import('../services/remoteBooks.ts');
    const result = await fetchRemoteBookCover(book.id);
    if (!result || currentGeneration !== generation) return null;
    await runShelfMutation(async () => {
      const current = shelf.library.find(item => item.id === book.id);
      if (!current || currentGeneration !== generation) return;
      await HomuraStore.updateBookMeta(book.id, result.meta);
      if (currentGeneration !== generation) return;
      const latest = shelf.library.find(item => item.id === book.id);
      if (latest) shelf.touchBook({ ...latest, ...result.meta, coverBlob: null });
    });
    if (currentGeneration !== generation) return null;
    return result.coverBlob;
  });

  function applyStats(stats: SyncStats) {
    pendingCount.value = stats.pendingCount;
    matchedCount.value = stats.matchedCount;
    unmatchedCount.value = stats.unmatchedCount;
    remoteOnlyCount.value = stats.remoteOnlyCount;
    lastSyncAt.value = stats.lastSyncAt;
  }

  function message(error: unknown) {
    const text = webDavNativeMessage(error) ?? (error instanceof Error ? error.message : '');
    if (/^WebDAV 请求失败（HTTP \d+）$/.test(text)) return 'WebDAV 请求失败，请检查服务器状态与访问权限';
    return text && !text.startsWith('SYNC_') ? text : '同步失败，请稍后重试';
  }

  function resetTimers() {
    if (captureTimer) clearTimeout(captureTimer);
    if (networkTimer) clearTimeout(networkTimer);
    captureTimer = networkTimer = null;
    captureAfterSync = false;
    activePhase.value = capturePhase.value = null;
  }

  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (navigator.locks) return navigator.locks.request('homura-metadata-sync', action);
    return action();
  }

  function cancelRemoteScan() {
    remoteScan?.close();
    remoteScan = null;
    remoteSyncStatus.value = 'idle';
    remoteSyncError.value = '';
  }

  function buildEngine() {
    cancelRemoteScan();
    const current = ++generation;
    const profileId = JSON.stringify([config.value.url, config.value.username]);
    engine.value = config.value.url ? createSyncEngine({
      profileId,
      deviceId: crypto.randomUUID(),
      loadState: () => loadSyncState(profileId),
      saveState: saveSyncState,
      readSnapshot: () => HomuraStore.readSyncSnapshot(),
      getSource: async id => await HomuraStore.getSource(id) as import('../types.ts').BookSource | undefined,
      prepareIdentity: prepareSourceIdentity,
      fingerprint: fingerprintSource,
      applySnapshot: (expected, next) => runShelfMutation(() => HomuraStore.applySyncMetadata(expected, next)),
      activeBookId: () => reader.currentBook?.id || null,
      isCurrent: () => current === generation && enabled.value
    }) : null;
    pendingCount.value = matchedCount.value = unmatchedCount.value = remoteOnlyCount.value = 0;
    lastSyncAt.value = null;
  }

  async function captureChanges() {
    const target = engine.value;
    if (!enabled.value || !target) return;
    const current = generation;
    try {
      const stats = await exclusive(() => target.capture(phase => {
        if (generation === current) capturePhase.value = phase;
      }));
      if (generation === current) applyStats(stats);
    } catch (failure) {
      if (generation === current && status.value === 'idle') {
        error.value = message(failure);
        status.value = 'error';
      }
    } finally {
      if (generation === current) capturePhase.value = null;
    }
  }

  function canAutoSync() {
    return enabled.value && autoSync.value && sessionReady && !!engine.value
      && navigator.onLine !== false && !document.hidden;
  }

  function scheduleNetwork() {
    if (!canAutoSync() || networkTimer) return;
    const delay = Math.max(1500, AUTO_SYNC_DELAY - (Date.now() - lastAttempt));
    networkTimer = setTimeout(() => {
      networkTimer = null;
      if (canAutoSync()) void syncNow({ source: 'background' }).catch(() => {});
    }, delay);
  }

  function scheduleCapture(alsoSync: boolean) {
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      captureTimer = null;
      if (status.value === 'syncing') {
        captureAfterSync ||= alsoSync;
        return;
      }
      void captureChanges().then(() => { if (alsoSync) scheduleNetwork(); });
    }, 750);
  }

  function changed() {
    if (!enabled.value || !engine.value) return;
    if (status.value === 'syncing') captureAfterSync = true;
    else scheduleCapture(true);
  }

  async function hydrateNativePassword(savedLegacyPassword: string | null) {
    if (!canUseNativeBridge() || !config.value.url) return;
    const current = generation;
    try {
      if (savedLegacyPassword) {
        await invokeNativeCommand(null, 'sync_webdav_save_credentials', {
          url: config.value.url,
          username: config.value.username,
          password: savedLegacyPassword
        });
        if (generation !== current) return;
        const stripped = {
          url: config.value.url,
          username: config.value.username,
          enabled: enabled.value,
          autoSync: autoSync.value,
          syncRemoteBooks: syncRemoteBooks.value,
          organizeRemoteFolders: organizeRemoteFolders.value
        };
        localStorage.setItem(CONFIG_KEY, JSON.stringify(stripped));
        return;
      }
      const stored = await invokeNativeCommand(null, 'sync_webdav_load_credentials') as ({
        url: string;
        username: string;
        password: string;
      } & Partial<WebDavTrust>) | null;
      if (generation !== current || !stored) return;
      if (normalizeWebDavUrl(stored.url, true) === config.value.url && stored.username === config.value.username) {
        password.value = stored.password;
        trust.value = { allowHttp: stored.allowHttp === true, hasCertificate: stored.hasCertificate === true };
        sessionReady = true;
      }
    } catch {
      // 原生凭据不可用时保留当前内存状态，不阻塞离线使用
    }
  }

  function restoreSavedConfig(): string | null {
    resetTimers();
    config.value = { url: '', username: '' };
    password.value = '';
    trust.value = DEFAULT_TRUST;
    enabled.value = false;
    autoSync.value = true;
    syncRemoteBooks.value = false;
    organizeRemoteFolders.value = true;
    sessionReady = false;
    status.value = 'idle';
    error.value = '';
    remoteSyncStatus.value = 'idle';
    remoteSyncError.value = '';
    let legacyPassword: string | null = null;
    try {
      const raw = localStorage.getItem(CONFIG_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as LegacySavedConfig;
        if (typeof saved.url === 'string' && saved.url) {
          config.value = { url: normalizeWebDavUrl(saved.url, canUseNativeBridge()), username: typeof saved.username === 'string' ? saved.username : '' };
          enabled.value = saved.enabled === true;
          autoSync.value = saved.autoSync !== false;
          syncRemoteBooks.value = saved.syncRemoteBooks === true;
          organizeRemoteFolders.value = saved.organizeRemoteFolders !== false;
          const hasLegacyPassword = typeof saved.password === 'string';
          password.value = hasLegacyPassword ? saved.password as string : '';
          if (hasLegacyPassword && password.value) legacyPassword = password.value;
          sessionReady = hasLegacyPassword || !config.value.username;
          // 历史版本若在纯 Web 环境残留明文密码字段，读取入当前会话内存后立即从 localStorage 剥离
          if (hasLegacyPassword && !canUseNativeBridge()) {
            const stripped: SavedConfig = {
              url: config.value.url,
              username: config.value.username,
              enabled: enabled.value,
              autoSync: autoSync.value,
              syncRemoteBooks: syncRemoteBooks.value,
              organizeRemoteFolders: organizeRemoteFolders.value
            };
            localStorage.setItem(CONFIG_KEY, JSON.stringify(stripped));
          }
        }
      }
    } catch {
      error.value = '同步配置读取失败，请重新保存设置';
    }
    buildEngine();
    return legacyPassword;
  }

  function initialize() {
    if (initialized) return initialized;
    initialized = (async () => {
      const legacyPassword = restoreSavedConfig();
      await hydrateNativePassword(legacyPassword);
      subscribeMetadataChanges(changed);
      window.addEventListener('storage', event => {
        if (event.key !== null && event.key !== CONFIG_KEY) return;
        const migrated = restoreSavedConfig();
        void hydrateNativePassword(migrated).then(() => captureChanges()).then(scheduleNetwork);
      });
      window.addEventListener('online', scheduleNetwork);
      window.addEventListener('focus', scheduleNetwork);
      document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleNetwork(); });
      watch(() => reader.currentBook?.id, (id, previous) => { if (previous && id !== previous) changed(); });
      setInterval(scheduleNetwork, REFRESH_INTERVAL);
      await captureChanges();
      scheduleNetwork();
      if (config.value.url && organizeRemoteFolders.value) {
        const current = generation;
        void shelf.migrateLegacyRemoteRootCollection(config.value.url, config.value.username, () => generation === current).catch(() => {});
      }
      if (config.value.url && syncRemoteBooks.value && sessionReady && navigator.onLine !== false) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      }
    })();
    return initialized;
  }

  async function syncRemoteLibrary(options: { source?: 'manual' | 'background' } = {}) {
    await initialize();
    const isManual = (options.source ?? 'manual') === 'manual';
    if (!config.value.url || remoteSyncStatus.value === 'syncing') return null;
    if (config.value.username && !sessionReady) {
      remoteSyncError.value = '请在 WebDAV 设置中重新填写并保存本次会话密码';
      remoteSyncStatus.value = 'error';
      if (isManual) {
        toast.error(t('远程书目同步失败'), { id: 'webdav-remote-sync', description: t(remoteSyncError.value) });
      }
      return null;
    }
    const current = generation;
    const activeRoot = config.value.url;
    const activeUser = config.value.username;
    remoteSyncStatus.value = 'syncing';
    remoteSyncError.value = '';
    if (isManual) {
      toast.loading(t('正在刷新远程书目…'), { id: 'webdav-remote-sync' });
    }
    let client: WebDavBooksClient | null = null;
    try {
      client = new WebDavBooksClient({ url: activeRoot, username: activeUser, password: password.value });
      remoteScan = client;
      const { makeRemoteShelfPlaceholder, scanRemoteLibraryEntries } = await import('../services/remoteBooks.ts');
      if (generation !== current) {
        if (isManual) toast.dismiss('webdav-remote-sync');
        return null;
      }
      const { entries, limited } = await scanRemoteLibraryEntries(client);
      if (generation !== current) {
        if (isManual) toast.dismiss('webdav-remote-sync');
        return null;
      }
      const placeholders = await Promise.all(entries.map(entry => makeRemoteShelfPlaceholder({ url: activeRoot, username: activeUser }, entry)));
      const result = await shelf.syncRemoteBooks(
        placeholders,
        activeRoot,
        activeUser,
        () => generation === current,
        { organizeByFolder: organizeRemoteFolders.value }
      );
      if (generation !== current) {
        if (isManual) toast.dismiss('webdav-remote-sync');
        return null;
      }
      retryFailedRemoteCovers();
      remoteSyncStatus.value = 'idle';
      toast.dismiss('webdav-bg-remote');
      if (isManual) {
        const summary = limited
          ? t('已达到扫描上限，可手动浏览其他目录')
          : result.added > 0
            ? t('已新增 {0} 本云端作品到书架', { 0: result.added })
            : t('远程书目已是最新');
        toast.update('webdav-remote-sync', { tone: 'success', title: summary });
      }
      return { ...result, limited };
    } catch (failure) {
      if (generation !== current) {
        if (isManual) toast.dismiss('webdav-remote-sync');
        return null;
      }
      remoteSyncError.value = message(failure);
      remoteSyncStatus.value = 'error';
      if (isManual) {
        toast.update('webdav-remote-sync', {
          tone: 'error',
          title: t('远程书目同步失败'),
          description: t(remoteSyncError.value)
        });
      } else {
        toast.error(t('后台同步远程书目失败'), {
          id: 'webdav-bg-remote',
          description: t(remoteSyncError.value),
          action: {
            label: t('重试'),
            onClick: () => { void syncRemoteLibrary({ source: 'manual' }).catch(() => {}); }
          }
        });
      }
      throw failure;
    } finally {
      client?.close();
      if (remoteScan === client) remoteScan = null;
    }
  }

  async function saveConfig(next: SavedConfig & { password: string }, trustChanges: WebDavTrustChanges = {}) {
    await initialize();
    if (status.value === 'syncing' || status.value === 'testing') throw new Error('请等待当前同步完成');
    error.value = '';
    try {
      const native = canUseNativeBridge();
      const url = next.url.trim() ? normalizeWebDavUrl(next.url, native) : '';
      if (next.enabled && !url) throw new Error('请输入完整的 WebDAV 文件夹地址');
      if (url) new WebDavClient({ url, username: next.username, password: next.password });
      const nextSyncRemoteBooks = next.syncRemoteBooks !== undefined ? next.syncRemoteBooks : syncRemoteBooks.value;
      const wasOrganizeRemoteFolders = organizeRemoteFolders.value;
      const nextOrganizeRemoteFolders = next.organizeRemoteFolders !== undefined ? next.organizeRemoteFolders : organizeRemoteFolders.value;
      let nextTrust = DEFAULT_TRUST;
      if (native) {
        const sameConnection = url === config.value.url && next.username === config.value.username;
        const allowHttp = trustChanges.allowHttp ?? (sameConnection && trust.value.allowHttp);
        if (needsWebDavHttpApproval(url) && !allowHttp && !sameConnection) throw new Error('请先允许此连接使用局域网 HTTP');
        // 原生端不在 localStorage 明文持久化密码，改由 Rust 侧私有凭据文件保存
        const stored = await invokeNativeCommand(null, 'sync_webdav_save_credentials', {
          url,
          username: next.username,
          password: next.password,
          allowHttp,
          certificate: trustChanges.certificate ?? null,
          clearCertificate: trustChanges.certificate === null
        }) as WebDavTrust | undefined;
        nextTrust = stored ?? DEFAULT_TRUST;
      }
      // 无论原生还是纯 Web 环境，localStorage 仅保存非敏感连接元数据，绝不明文持久化密码；
      // 纯 Web 环境密码仅保留在当前会话内存中。
      if (next.enabled) {
        try {
          const { useGDriveStore } = await import('./gdrive.ts');
          const gdrive = useGDriveStore();
          await gdrive.initialize();
          if (gdrive.syncEnabled) {
            await gdrive.pauseMetadataSync();
            toast.info(t('已暂停 Google Drive 元数据同步，改用 WebDAV 同步'), { id: 'sync-backend-switch' });
          }
        } catch {
          // 忽略跨 Store 切换异常，继续保存 WebDAV 配置
        }
        try {
          const { useOneDriveStore } = await import('./onedrive.ts');
          const onedrive = useOneDriveStore();
          await onedrive.initialize();
          if (onedrive.syncEnabled) {
            await onedrive.pauseMetadataSync();
            toast.info(t('已暂停 OneDrive 元数据同步，改用 WebDAV 同步'), { id: 'sync-backend-switch' });
          }
        } catch {
          // 忽略跨 Store 切换异常，继续保存 WebDAV 配置
        }
      }
      const saved: SavedConfig = {
        url,
        username: next.username,
        enabled: next.enabled,
        autoSync: next.autoSync,
        syncRemoteBooks: nextSyncRemoteBooks,
        organizeRemoteFolders: nextOrganizeRemoteFolders
      };
      localStorage.setItem(CONFIG_KEY, JSON.stringify(saved));
      resetTimers();
      config.value = { url, username: next.username };
      password.value = next.password;
      trust.value = nextTrust;
      enabled.value = next.enabled;
      autoSync.value = next.autoSync;
      syncRemoteBooks.value = nextSyncRemoteBooks;
      organizeRemoteFolders.value = nextOrganizeRemoteFolders;
      sessionReady = true;
      buildEngine();
      retryFailedRemoteCovers();
      status.value = 'idle';
      await captureChanges();
      scheduleNetwork();
      if (url && nextSyncRemoteBooks) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      } else if (url && nextOrganizeRemoteFolders && !wasOrganizeRemoteFolders) {
        const current = generation;
        void shelf.organizeRemoteShelfBooks(url, next.username, () => generation === current).catch(() => {});
      } else if (url && nextOrganizeRemoteFolders) {
        const current = generation;
        void shelf.migrateLegacyRemoteRootCollection(url, next.username, () => generation === current).catch(() => {});
      }
    } catch (failure) {
      error.value = message(failure);
      status.value = 'error';
      throw failure;
    }
  }

  async function testConnection() {
    await initialize();
    if (status.value === 'syncing' || status.value === 'testing') return;
    status.value = 'testing';
    error.value = '';
    const current = generation;
    try {
      await new WebDavClient({ ...config.value, password: password.value }).testConnection();
      if (generation !== current) return;
      sessionReady = true;
      status.value = 'idle';
    } catch (failure) {
      if (generation === current) {
        error.value = message(failure);
        status.value = 'error';
      }
      throw failure;
    }
  }

  async function syncNow(options: { source?: 'manual' | 'background' } = {}) {
    await initialize();
    const isManual = (options.source ?? 'manual') === 'manual';
    if (status.value === 'syncing' || status.value === 'testing') return;
    if (!enabled.value || !engine.value) {
      error.value = '请先保存并启用 WebDAV 同步';
      if (isManual) toast.error(t('同步失败'), { id: 'webdav-sync', description: t(error.value) });
      throw new Error(error.value);
    }
    const current = generation;
    const target = engine.value;
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = null;
    status.value = 'syncing';
    activePhase.value = { phase: 'preparing' };
    error.value = '';
    lastAttempt = Date.now();
    if (isManual) {
      toast.loading(t('正在同步…'), { id: 'webdav-sync' });
    }
    try {
      const client = new WebDavClient({ ...config.value, password: password.value });
      const stats = await exclusive(() => target.sync(client, phase => {
        if (generation === current) activePhase.value = phase;
      }));
      if (current !== generation) {
        if (isManual) toast.dismiss('webdav-sync');
        return;
      }
      applyStats(stats);
      activePhase.value = { phase: 'refreshing' };
      await shelf.refreshSyncedMetadata();
      if (current !== generation) {
        if (isManual) toast.dismiss('webdav-sync');
        return;
      }
      sessionReady = true;
      status.value = 'idle';
      toast.dismiss('webdav-bg-sync');
      if (isManual) {
        toast.update('webdav-sync', { tone: 'success', title: t('同步完成') });
      }
    } catch (failure) {
      if (current === generation) {
        error.value = message(failure);
        status.value = 'error';
        if (isManual) {
          toast.update('webdav-sync', {
            tone: 'error',
            title: t('同步失败'),
            description: t(error.value)
          });
        } else {
          toast.error(t('后台同步失败'), {
            id: 'webdav-bg-sync',
            description: t(error.value),
            action: {
              label: t('重试'),
              onClick: () => { void syncNow({ source: 'manual' }).catch(() => {}); }
            }
          });
        }
      } else if (isManual) {
        toast.dismiss('webdav-sync');
      }
      throw failure;
    } finally {
      if (current === generation) {
        activePhase.value = null;
        if (captureAfterSync || status.value === 'error') scheduleCapture(captureAfterSync);
        captureAfterSync = false;
      }
    }
  }

  async function pauseMetadataSync() {
    await initialize();
    if (!enabled.value) return;
    const saved: SavedConfig = {
      url: config.value.url,
      username: config.value.username,
      enabled: false,
      autoSync: autoSync.value,
      syncRemoteBooks: syncRemoteBooks.value,
      organizeRemoteFolders: organizeRemoteFolders.value
    };
    try {
      localStorage.setItem(CONFIG_KEY, JSON.stringify(saved));
    } catch {
      // 忽略受限存储错误
    }
    resetTimers();
    enabled.value = false;
    generation++;
    buildEngine();
    if (status.value === 'syncing') status.value = 'idle';
  }

  async function clearConfig() {
    await initialize();
    if (status.value === 'syncing' || status.value === 'testing') throw new Error('请等待当前同步完成');
    try {
      if (canUseNativeBridge()) {
        await invokeNativeCommand(null, 'sync_webdav_clear_credentials');
      }
      localStorage.removeItem(CONFIG_KEY);
      resetTimers();
      generation++;
      cancelRemoteScan();
      engine.value = null;
      config.value = { url: '', username: '' };
      password.value = '';
      trust.value = DEFAULT_TRUST;
      enabled.value = false;
      syncRemoteBooks.value = false;
      organizeRemoteFolders.value = true;
      sessionReady = false;
      pendingCount.value = matchedCount.value = unmatchedCount.value = remoteOnlyCount.value = 0;
      lastSyncAt.value = null;
      error.value = '';
      status.value = 'idle';
      remoteSyncStatus.value = 'idle';
      remoteSyncError.value = '';
      await remoteRangeCache.evictPrefix('webdav_').catch(failure => console.warn('[HOMURA] 清空云端缓存失败', failure));
    } catch (failure) {
      error.value = message(failure);
      throw failure;
    }
  }

  function setRemoteCacheBudget(mb: number) {
    remoteCacheBudgetMb.value = remoteRangeCache.setBudgetMb(mb);
  }

  function estimateRemoteCacheBytes() {
    return remoteRangeCache.estimatePersistentBytes();
  }

  async function clearRemoteCache() {
    await remoteRangeCache.clear();
  }

  return {
    config, password, trust, enabled, autoSync, syncRemoteBooks, organizeRemoteFolders, remoteCacheBudgetMb, status, syncPhase, error,
    remoteSyncStatus, remoteSyncError, lastSyncAt,
    pendingCount, matchedCount, unmatchedCount, remoteOnlyCount,
    initialize, saveConfig, pauseMetadataSync, testConnection, syncNow, syncRemoteLibrary, clearConfig,
    setRemoteCacheBudget, estimateRemoteCacheBytes, clearRemoteCache
  };
});
