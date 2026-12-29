/* ============================================================================
   HOMURA · Google Drive 远程书籍 Store（只读）
   ----------------------------------------------------------------------------
   localStorage 仅保存非敏感偏好（自动扫描、按目录建合集）；OAuth 客户端配置与
   Refresh Token 全部由 Rust 原生层私有凭据文件托管，纯 Web 端不启用。
   ========================================================================== */

import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { canUseNativeBridge } from '../services/nativeRuntime.ts';
import { setGDriveAccountProvider } from '../services/remoteBookSource.ts';
import { retryFailedRemoteCovers } from '../services/bookCover.ts';
import { createSyncEngine, type SyncPhase, type SyncStats } from '../services/syncEngine.ts';
import { loadSyncState, saveSyncState } from '../services/syncPersistence.ts';
import { fingerprintSource, prepareSourceIdentity } from '../services/syncIdentity.ts';
import { createGDriveSyncTransport } from '../services/gdriveSync.ts';
import { HomuraStore, subscribeMetadataChanges } from '../services/storage.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import { openReadingUrl } from '../services/external.ts';
import {
  activateBuiltinGDrive,
  cancelGDriveOAuth,
  checkGDriveConnection,
  disconnectGDrive,
  GDRIVE_STATUS_UPDATED_EVENT,
  GDriveBooksClient,
  GDriveError,
  gdriveErrorFromNative,
  importGDriveClientJson,
  loadGDriveStatus,
  saveGDriveClientConfig,
  setGDriveRootFolder,
  startGDriveGuide,
  startGDriveOAuth,
  stopGDriveGuide,
  waitGDriveOAuth,
  type GDriveAuthMode,
  type GDriveAuthStatus,
  type GDriveCallbackTheme
} from '../services/gdriveBooks.ts';
import { readLocale } from '../services/i18n.ts';
import { makeGDriveShelfPlaceholder, scanGDriveLibraryEntries } from '../services/remoteBooks.ts';
import { remoteRangeCache } from '../services/remoteRangeCache.ts';
import { toast } from '../services/toast.ts';
import { t } from '../composables/useI18n.ts';
import { useShelfStore } from './shelf.ts';
import { useReaderStore } from './reader.ts';

const PREFS_KEY = 'homura_gdrive_remote';
const AUTO_SYNC_DELAY = 15_000;
const REFRESH_INTERVAL = 60_000;

export type MetadataSyncMode = 'off' | 'manual' | 'auto';

interface SavedGDrivePrefs {
  syncRemoteBooks: boolean;
  organizeRemoteFolders: boolean;
  syncEnabled: boolean;
  syncAutoSync: boolean;
}

function readPrefs(): SavedGDrivePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Partial<SavedGDrivePrefs>;
    return {
      syncRemoteBooks: raw.syncRemoteBooks === true,
      organizeRemoteFolders: raw.organizeRemoteFolders !== false,
      syncEnabled: raw.syncEnabled === true,
      syncAutoSync: raw.syncAutoSync !== false
    };
  } catch {
    return {
      syncRemoteBooks: false,
      organizeRemoteFolders: true,
      syncEnabled: false,
      syncAutoSync: true
    };
  }
}

function writePrefs(prefs: SavedGDrivePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略受限存储错误
  }
}

export const useGDriveStore = defineStore('gdrive', () => {
  const shelf = useShelfStore();
  const reader = useReaderStore();
  const supported = ref(canUseNativeBridge());
  const authMode = ref<GDriveAuthMode>('oauth');
  const hasBuiltin = ref(false);
  const builtinMode = ref<GDriveAuthMode | null>(null);
  const configured = ref(false);
  const authorized = ref(false);
  const tokenInvalid = ref(false);
  const hasAppdataScope = ref(false);
  const hasClientSecret = ref(false);
  const clientIdHint = ref('');
  const accountSub = ref('');
  const accountEmail = ref('');
  const accountName = ref('');
  const accountAvatar = ref('');
  const storageLimit = ref<number | null>(null);
  const storageUsage = ref<number | null>(null);
  const rootFolderId = ref('');
  const rootFolderName = ref('');
  const syncRemoteBooks = ref(false);
  const organizeRemoteFolders = ref(true);
  const syncEnabled = ref(false);
  const syncAutoSync = ref(true);
  const syncStatus = ref<'idle' | 'syncing' | 'error'>('idle');
  const activePhase = shallowRef<SyncPhase | null>(null);
  const capturePhase = shallowRef<SyncPhase | null>(null);
  const syncPhase = computed(() => {
    const phase = activePhase.value;
    return !phase || phase.phase === 'preparing' ? capturePhase.value ?? phase : phase;
  });
  const syncError = ref('');
  const syncErrorCode = ref('');
  const lastSyncAt = ref<number | null>(null);
  const pendingCount = ref(0);
  const matchedCount = ref(0);
  const unmatchedCount = ref(0);
  const remoteOnlyCount = ref(0);
  const oauthPending = ref(false);
  const remoteSyncStatus = ref<'idle' | 'syncing' | 'error'>('idle');
  const remoteSyncError = ref('');
  const connectionState = ref<'idle' | 'checking' | 'connected' | 'error'>('idle');
  const connectionError = ref('');

  const defaultRootId = computed(() => (authMode.value === 'service_account' ? 'shared' : 'root'));
  const effectiveRootId = computed(() => rootFolderId.value || defaultRootId.value);
  const needsAppdataReauth = computed(() => (
    authorized.value && authMode.value === 'oauth' && !hasAppdataScope.value
  ));
  const metadataSyncMode = computed<MetadataSyncMode>(() => (
    !syncEnabled.value ? 'off' : syncAutoSync.value ? 'auto' : 'manual'
  ));
  const syncEngine = shallowRef<ReturnType<typeof createSyncEngine> | null>(null);
  let initialized: Promise<void> | null = null;
  let generation = 0;
  let syncGeneration = 0;
  let activeScan: GDriveBooksClient | null = null;
  let statusEventBound = false;
  let syncHooksBound = false;
  let captureTimer: ReturnType<typeof setTimeout> | null = null;
  let captureAfterSync = false;
  let networkTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSyncAttempt = 0;

  setGDriveAccountProvider(async () => {
    await initialize();
    return {
      accountSub: accountSub.value,
      authorized: authorized.value,
      tokenInvalid: tokenInvalid.value
    };
  });

  function applyStats(stats: SyncStats) {
    pendingCount.value = stats.pendingCount;
    matchedCount.value = stats.matchedCount;
    unmatchedCount.value = stats.unmatchedCount;
    remoteOnlyCount.value = stats.remoteOnlyCount;
    lastSyncAt.value = stats.lastSyncAt;
  }

  function resetSyncTimers() {
    if (captureTimer) clearTimeout(captureTimer);
    if (networkTimer) clearTimeout(networkTimer);
    captureTimer = networkTimer = null;
    captureAfterSync = false;
    activePhase.value = capturePhase.value = null;
  }

  function persistPrefs() {
    writePrefs({
      syncRemoteBooks: syncRemoteBooks.value,
      organizeRemoteFolders: organizeRemoteFolders.value,
      syncEnabled: syncEnabled.value,
      syncAutoSync: syncAutoSync.value
    });
  }

  async function exclusive<T>(action: () => Promise<T>): Promise<T> {
    if (typeof navigator !== 'undefined' && navigator.locks) {
      return navigator.locks.request('homura-metadata-sync', action);
    }
    return action();
  }

  function buildSyncEngine() {
    resetSyncTimers();
    const current = ++syncGeneration;
    const sub = accountSub.value;
    const profileId = sub ? `gdrive:${sub}` : '';
    syncEngine.value = authorized.value && profileId ? createSyncEngine({
      profileId,
      deviceId: crypto.randomUUID(),
      syncCloudProvider: 'gdrive',
      loadState: () => loadSyncState(profileId),
      saveState: saveSyncState,
      readSnapshot: () => HomuraStore.readSyncSnapshot(),
      getSource: async id => await HomuraStore.getSource(id) as import('../types.ts').BookSource | undefined,
      prepareIdentity: prepareSourceIdentity,
      fingerprint: fingerprintSource,
      applySnapshot: (expected, next) => runShelfMutation(() => HomuraStore.applySyncMetadata(expected, next)),
      activeBookId: () => reader.currentBook?.id || null,
      isCurrent: () => current === syncGeneration && syncEnabled.value && authorized.value
    }) : null;
    pendingCount.value = matchedCount.value = unmatchedCount.value = remoteOnlyCount.value = 0;
    lastSyncAt.value = null;
  }

  function syncErrorMessage(error: unknown): string {
    const err = error instanceof GDriveError ? error : gdriveErrorFromNative(error);
    if (err.code === 'SCOPE_MISSING' || err.code === 'CONFLICT' || err.code === 'AUTH_EXPIRED') {
      return err.message;
    }
    if (error instanceof Error && error.message && !error.message.startsWith('SYNC_')) {
      return error.message;
    }
    return '同步失败，请稍后重试';
  }

  async function captureChanges() {
    const target = syncEngine.value;
    if (!syncEnabled.value || !authorized.value || !target) return;
    const current = syncGeneration;
    try {
      const stats = await exclusive(() => target.capture(phase => {
        if (syncGeneration === current) capturePhase.value = phase;
      }));
      if (syncGeneration === current) applyStats(stats);
    } catch (failure) {
      if (syncGeneration === current && syncStatus.value === 'idle') {
        syncError.value = syncErrorMessage(failure);
        syncStatus.value = 'error';
      }
    } finally {
      if (syncGeneration === current) capturePhase.value = null;
    }
  }

  function canAutoSync() {
    return authorized.value && syncEnabled.value && syncAutoSync.value
      && !tokenInvalid.value && !needsAppdataReauth.value && !!syncEngine.value
      && navigator.onLine !== false && !document.hidden;
  }

  function scheduleNetwork() {
    if (!canAutoSync() || networkTimer) return;
    const delay = Math.max(1500, AUTO_SYNC_DELAY - (Date.now() - lastSyncAttempt));
    networkTimer = setTimeout(() => {
      networkTimer = null;
      if (canAutoSync()) void syncNow({ source: 'background' }).catch(() => {});
    }, delay);
  }

  function scheduleCapture(alsoSync: boolean) {
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = setTimeout(() => {
      captureTimer = null;
      if (syncStatus.value === 'syncing') {
        captureAfterSync ||= alsoSync;
        return;
      }
      void captureChanges().then(() => { if (alsoSync) scheduleNetwork(); });
    }, 750);
  }

  function onMetadataChanged() {
    if (!syncEnabled.value || !syncEngine.value) return;
    if (syncStatus.value === 'syncing') captureAfterSync = true;
    else scheduleCapture(true);
  }

  function bindSyncHooks() {
    if (syncHooksBound || typeof window === 'undefined') return;
    syncHooksBound = true;
    subscribeMetadataChanges(onMetadataChanged);
    window.addEventListener('online', scheduleNetwork);
    window.addEventListener('focus', scheduleNetwork);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) scheduleNetwork(); });
    watch(() => reader.currentBook?.id, (id, previous) => { if (previous && id !== previous) onMetadataChanged(); });
    setInterval(scheduleNetwork, REFRESH_INTERVAL);
  }

  function sanitizeAvatarDataUrl(raw: unknown): string {
    if (typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed.startsWith('data:image/') || trimmed.startsWith('data:image/svg+xml')) return '';
    return trimmed;
  }

  function applyStatus(next: GDriveAuthStatus) {
    const prevAuthorized = authorized.value;
    const prevSub = accountSub.value;
    authMode.value = next.authMode === 'service_account' ? 'service_account' : 'oauth';
    hasBuiltin.value = next.hasBuiltin === true;
    builtinMode.value = next.builtinMode === 'service_account' || next.builtinMode === 'oauth'
      ? next.builtinMode
      : null;
    configured.value = next.configured;
    authorized.value = next.authorized;
    tokenInvalid.value = next.tokenInvalid;
    hasAppdataScope.value = next.hasAppdataScope === true;
    hasClientSecret.value = next.hasClientSecret;
    clientIdHint.value = next.clientIdHint || '';
    accountSub.value = next.accountSub || '';
    accountEmail.value = next.accountEmail || '';
    accountName.value = next.accountName || '';
    accountAvatar.value = authMode.value === 'oauth' && next.authorized
      ? sanitizeAvatarDataUrl(next.accountAvatar)
      : '';
    storageLimit.value = authMode.value === 'oauth' && next.authorized && typeof next.storageLimit === 'number' && Number.isFinite(next.storageLimit) && next.storageLimit >= 0
      ? next.storageLimit
      : null;
    storageUsage.value = authMode.value === 'oauth' && next.authorized && typeof next.storageUsage === 'number' && Number.isFinite(next.storageUsage) && next.storageUsage >= 0
      ? next.storageUsage
      : null;
    rootFolderId.value = next.rootFolderId || '';
    rootFolderName.value = next.rootFolderName || '';
    if (prevAuthorized !== authorized.value || prevSub !== accountSub.value) {
      buildSyncEngine();
    }
    if (hasAppdataScope.value && syncErrorCode.value === 'SCOPE_MISSING') {
      syncErrorCode.value = '';
      syncError.value = '';
      if (syncStatus.value === 'error') syncStatus.value = 'idle';
    }
  }

  function resetStatus() {
    authMode.value = 'oauth';
    configured.value = false;
    authorized.value = false;
    tokenInvalid.value = false;
    hasAppdataScope.value = false;
    hasClientSecret.value = false;
    clientIdHint.value = '';
    accountSub.value = '';
    accountEmail.value = '';
    accountName.value = '';
    accountAvatar.value = '';
    storageLimit.value = null;
    storageUsage.value = null;
    rootFolderId.value = '';
    rootFolderName.value = '';
    connectionState.value = 'idle';
    connectionError.value = '';
    remoteSyncStatus.value = 'idle';
    remoteSyncError.value = '';
    syncStatus.value = 'idle';
    syncError.value = '';
    syncErrorCode.value = '';
    buildSyncEngine();
  }

  function cancelRemoteScan() {
    activeScan?.close();
    activeScan = null;
  }

  function handleStatusUpdatedEvent(payload: GDriveAuthStatus | null | undefined) {
    if (!payload || typeof payload !== 'object') return;
    const wasAuthorized = authorized.value;
    const prevHint = clientIdHint.value;
    applyStatus(payload);
    if (payload.authorized && !payload.tokenInvalid) {
      connectionState.value = 'connected';
      connectionError.value = '';
      oauthPending.value = false;
      retryFailedRemoteCovers();
      if (syncRemoteBooks.value) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      }
      if (syncEnabled.value && hasAppdataScope.value) {
        void captureChanges().then(scheduleNetwork);
      }
      if (!wasAuthorized) {
        toast.success(t('Google Drive 已连接'), { id: 'gdrive-auth' });
      }
    } else if (payload.configured && !payload.authorized && payload.clientIdHint && payload.clientIdHint !== prevHint) {
      connectionState.value = 'idle';
      connectionError.value = '';
      toast.success(t('已通过浏览器向导导入凭据'), { id: 'gdrive-config-ok' });
    }
  }

  function bindStatusEventListener() {
    if (statusEventBound || typeof window === 'undefined') return;
    const listen = window.__TAURI__?.event?.listen;
    if (typeof listen !== 'function') return;
    statusEventBound = true;
    void Promise.resolve(
      listen(GDRIVE_STATUS_UPDATED_EVENT, (event: { payload?: GDriveAuthStatus }) => {
        handleStatusUpdatedEvent(event?.payload);
      })
    ).catch(err => {
      statusEventBound = false;
      console.warn('[HOMURA] 监听 Google Drive 状态事件失败', err);
    });
  }

  async function initialize() {
    if (initialized) return initialized;
    initialized = (async () => {
      const prefs = readPrefs();
      syncRemoteBooks.value = prefs.syncRemoteBooks;
      organizeRemoteFolders.value = prefs.organizeRemoteFolders;
      syncEnabled.value = prefs.syncEnabled;
      syncAutoSync.value = prefs.syncAutoSync;
      supported.value = canUseNativeBridge();
      if (!supported.value) return;
      bindStatusEventListener();
      bindSyncHooks();
      try {
        const status = await loadGDriveStatus();
        applyStatus(status);
        if (status.authorized && !status.tokenInvalid && syncRemoteBooks.value) {
          void syncRemoteLibrary({ source: 'background' }).catch(() => {});
        }
        if (status.authorized && syncEnabled.value) {
          void captureChanges().then(scheduleNetwork);
        }
      } catch (err) {
        console.warn('[HOMURA] 读取 Google Drive 状态失败', err);
      }
    })();
    return initialized;
  }

  async function saveClientConfig(clientId: string, clientSecret: string) {
    await initialize();
    const status = await saveGDriveClientConfig(clientId.trim(), clientSecret.trim());
    applyStatus(status);
    connectionState.value = 'idle';
    connectionError.value = '';
    return status;
  }

  async function importClientJson(rawJson: string) {
    await initialize();
    const status = await importGDriveClientJson(rawJson);
    applyStatus(status);
    connectionState.value = 'idle';
    connectionError.value = '';
    if (status.authMode === 'service_account' && status.authorized) {
      retryFailedRemoteCovers();
      void checkConnection().catch(() => {});
      if (syncRemoteBooks.value) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      }
    }
    return status;
  }

  async function connectWithBuiltin() {
    await initialize();
    const status = await activateBuiltinGDrive();
    applyStatus(status);
    connectionState.value = 'idle';
    connectionError.value = '';
    if (status.authMode === 'service_account' && status.authorized) {
      retryFailedRemoteCovers();
      try {
        await checkConnection();
      } catch {
        // 连接状态与错误已在 checkConnection 内写入
      }
      if (syncRemoteBooks.value) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      }
      if (syncEnabled.value && hasAppdataScope.value) {
        void captureChanges().then(scheduleNetwork);
      }
      return status;
    }
    if (status.authMode === 'oauth') {
      return await startOAuthLogin();
    }
    return status;
  }

  function readCallbackTheme(): GDriveCallbackTheme | undefined {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined;
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const hex = (name: string): string | undefined => {
      const value = style.getPropertyValue(name).trim();
      return /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined;
    };
    const isDark = root.getAttribute('data-mode') === 'dark';
    const isPureBlack = isDark && root.getAttribute('data-black') === 'pure';
    const mode: GDriveCallbackTheme['mode'] = isPureBlack ? 'pure-black' : isDark ? 'dark' : 'light';
    const locale = readLocale();
    return {
      locale,
      mode,
      primary: hex('--md-primary'),
      onPrimary: hex('--md-on-primary'),
      primaryContainer: hex('--md-primary-container'),
      onPrimaryContainer: hex('--md-on-primary-container'),
      secondaryContainer: hex('--md-secondary-container'),
      tertiaryContainer: hex('--md-tertiary-container'),
      canvas: isPureBlack ? '#000000' : hex(isDark ? '--md-canvas-dark' : '--md-canvas-light')
    };
  }

  async function startOAuthLogin() {
    await initialize();
    if (oauthPending.value) return null;
    oauthPending.value = true;
    const current = generation;
    try {
      const started = await startGDriveOAuth(readCallbackTheme());
      await openReadingUrl(started.authUrl);
      const status = await waitGDriveOAuth(started.sessionId);
      if (current !== generation) return null;
      applyStatus(status);
      connectionState.value = 'connected';
      connectionError.value = '';
      retryFailedRemoteCovers();
      if (syncRemoteBooks.value) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      }
      if (syncEnabled.value && hasAppdataScope.value) {
        void captureChanges().then(scheduleNetwork);
      }
      return status;
    } catch (raw) {
      const err = gdriveErrorFromNative(raw);
      if (err.code !== 'CANCELLED') {
        connectionError.value = err.message;
        connectionState.value = 'error';
      }
      throw err;
    } finally {
      oauthPending.value = false;
    }
  }

  async function cancelOAuthLogin() {
    try {
      await cancelGDriveOAuth();
    } finally {
      oauthPending.value = false;
    }
  }

  async function openBrowserGuide() {
    await initialize();
    const started = await startGDriveGuide(readCallbackTheme());
    await openReadingUrl(started.guideUrl);
    return started;
  }

  async function stopBrowserGuide() {
    if (!supported.value) return;
    await stopGDriveGuide().catch(() => {});
  }

  async function checkConnection() {
    await initialize();
    if (!authorized.value) return false;
    const current = generation;
    connectionState.value = 'checking';
    connectionError.value = '';
    try {
      const status = await checkGDriveConnection();
      if (current !== generation) return false;
      applyStatus(status);
      connectionState.value = 'connected';
      connectionError.value = '';
      retryFailedRemoteCovers();
      return true;
    } catch (raw) {
      if (current !== generation) return false;
      const err = gdriveErrorFromNative(raw);
      if (err.code === 'AUTH_EXPIRED') tokenInvalid.value = true;
      connectionError.value = err.message;
      connectionState.value = 'error';
      throw err;
    }
  }

  async function setRootFolder(folderId: string | null, folderName: string | null) {
    await initialize();
    const status = await setGDriveRootFolder(folderId, folderName);
    applyStatus(status);
    if (status.authorized && !status.tokenInvalid && syncRemoteBooks.value) {
      void syncRemoteLibrary({ source: 'background' }).catch(() => {});
    }
    return status;
  }

  function savePreferences(next: Partial<Pick<SavedGDrivePrefs, 'syncRemoteBooks' | 'organizeRemoteFolders'>>) {
    const prevOrganize = organizeRemoteFolders.value;
    syncRemoteBooks.value = next.syncRemoteBooks ?? syncRemoteBooks.value;
    organizeRemoteFolders.value = next.organizeRemoteFolders ?? organizeRemoteFolders.value;
    persistPrefs();
    if (authorized.value && !tokenInvalid.value) {
      if (syncRemoteBooks.value && next.syncRemoteBooks === true) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      } else if (organizeRemoteFolders.value && !prevOrganize && accountSub.value) {
        const current = generation;
        void shelf.organizeGDriveShelfBooks(accountSub.value, effectiveRootId.value, () => generation === current).catch(() => {});
      }
    }
  }

  async function pauseMetadataSync() {
    await initialize();
    if (!syncEnabled.value) return;
    syncEnabled.value = false;
    persistPrefs();
    resetSyncTimers();
    syncGeneration++;
    syncEngine.value = null;
    if (syncStatus.value === 'syncing') syncStatus.value = 'idle';
  }

  async function setMetadataSyncMode(mode: MetadataSyncMode) {
    await initialize();
    if (mode === 'off') {
      await pauseMetadataSync();
      return;
    }
    const nextAuto = mode === 'auto';
    if (syncEnabled.value && syncAutoSync.value === nextAuto) return;
    try {
      const { useSyncStore } = await import('./sync.ts');
      const webdavSync = useSyncStore();
      await webdavSync.initialize();
      if (webdavSync.enabled) {
        await webdavSync.pauseMetadataSync();
        toast.info(t('已暂停 WebDAV 元数据同步，改用 Google Drive 同步'), { id: 'sync-backend-switch' });
      }
    } catch {
      // 忽略跨 Store 切换异常，继续启用 Google Drive 同步
    }
    try {
      const { useOneDriveStore } = await import('./onedrive.ts');
      const onedrive = useOneDriveStore();
      await onedrive.initialize();
      if (onedrive.syncEnabled) {
        await onedrive.pauseMetadataSync();
        toast.info(t('已暂停 OneDrive 元数据同步，改用 Google Drive 同步'), { id: 'sync-backend-switch' });
      }
    } catch {
      // 忽略跨 Store 切换异常，继续启用 Google Drive 同步
    }
    syncEnabled.value = true;
    syncAutoSync.value = nextAuto;
    persistPrefs();
    syncError.value = '';
    syncErrorCode.value = '';
    syncStatus.value = 'idle';
    buildSyncEngine();
    await captureChanges();
    if (nextAuto) scheduleNetwork();
  }

  async function syncNow(options: { source?: 'manual' | 'background' } = {}) {
    await initialize();
    const isManual = (options.source ?? 'manual') === 'manual';
    if (syncStatus.value === 'syncing') return;
    if (!authorized.value || !syncEnabled.value || !syncEngine.value) {
      syncError.value = '请先开启 Google Drive 同步';
      syncStatus.value = 'error';
      if (isManual) toast.error(t('同步失败'), { id: 'gdrive-sync', description: t(syncError.value) });
      throw new Error(syncError.value);
    }
    if (needsAppdataReauth.value) {
      const err = new GDriveError('SCOPE_MISSING', '开启同步需要补充 Google 应用数据权限，请重新授权');
      syncError.value = err.message;
      syncErrorCode.value = err.code;
      syncStatus.value = 'error';
      if (isManual) toast.error(t('同步失败'), { id: 'gdrive-sync', description: t(err.message) });
      throw err;
    }
    const current = syncGeneration;
    const target = syncEngine.value;
    if (captureTimer) clearTimeout(captureTimer);
    captureTimer = null;
    syncStatus.value = 'syncing';
    activePhase.value = { phase: 'preparing' };
    syncError.value = '';
    syncErrorCode.value = '';
    lastSyncAttempt = Date.now();
    if (isManual) toast.loading(t('正在同步…'), { id: 'gdrive-sync' });
    try {
      const transport = createGDriveSyncTransport();
      const stats = await exclusive(() => target.sync(transport, phase => {
        if (syncGeneration === current) activePhase.value = phase;
      }));
      if (current !== syncGeneration) {
        if (isManual) toast.dismiss('gdrive-sync');
        return;
      }
      hasAppdataScope.value = true;
      applyStats(stats);
      activePhase.value = { phase: 'refreshing' };
      await shelf.refreshSyncedMetadata();
      if (current !== syncGeneration) {
        if (isManual) toast.dismiss('gdrive-sync');
        return;
      }
      syncStatus.value = 'idle';
      toast.dismiss('gdrive-bg-sync');
      if (isManual) toast.update('gdrive-sync', { tone: 'success', title: t('同步完成') });
    } catch (failure) {
      if (current === syncGeneration) {
        const err = failure instanceof GDriveError ? failure : gdriveErrorFromNative(failure);
        if (err.code === 'SCOPE_MISSING') {
          hasAppdataScope.value = false;
          syncErrorCode.value = 'SCOPE_MISSING';
        } else if (err.code === 'AUTH_EXPIRED') {
          tokenInvalid.value = true;
          syncErrorCode.value = 'AUTH_EXPIRED';
        }
        syncError.value = syncErrorMessage(failure);
        syncStatus.value = 'error';
        if (isManual) {
          toast.update('gdrive-sync', {
            tone: 'error',
            title: t('同步失败'),
            description: t(syncError.value)
          });
        } else {
          toast.error(t('后台同步失败'), {
            id: 'gdrive-bg-sync',
            description: t(syncError.value),
            action: {
              label: t('重试'),
              onClick: () => { void syncNow({ source: 'manual' }).catch(() => {}); }
            }
          });
        }
      } else if (isManual) {
        toast.dismiss('gdrive-sync');
      }
      throw failure;
    } finally {
      if (current === syncGeneration) {
        activePhase.value = null;
        if (captureAfterSync || syncStatus.value === 'error') scheduleCapture(captureAfterSync);
        captureAfterSync = false;
      }
    }
  }

  async function syncRemoteLibrary(options: { source?: 'manual' | 'background' } = {}) {
    await initialize();
    const isManual = (options.source ?? 'manual') === 'manual';
    if (!authorized.value || !accountSub.value) {
      if (isManual) toast.error(t('远程书目同步失败'), { id: 'gdrive-remote-sync', description: t('请先登录 Google Drive') });
      return null;
    }
    if (tokenInvalid.value) {
      if (isManual) toast.error(t('远程书目同步失败'), { id: 'gdrive-remote-sync', description: t('Google Drive 授权已失效，请重新登录') });
      return null;
    }
    if (remoteSyncStatus.value === 'syncing') return null;

    cancelRemoteScan();
    const current = generation;
    const sub = accountSub.value;
    const rootId = effectiveRootId.value;
    const client = new GDriveBooksClient();
    activeScan = client;
    remoteSyncStatus.value = 'syncing';
    remoteSyncError.value = '';
    if (isManual) toast.loading(t('正在扫描 Google Drive…'), { id: 'gdrive-remote-sync' });

    try {
      const scan = await scanGDriveLibraryEntries(client, rootId);
      if (current !== generation) {
        if (isManual) toast.dismiss('gdrive-remote-sync');
        return null;
      }
      const prepared = await Promise.all(scan.entries.map(item =>
        makeGDriveShelfPlaceholder(sub, item.entry, { rootFolderId: rootId, folderPath: item.folderPath })
      ));
      if (current !== generation) {
        if (isManual) toast.dismiss('gdrive-remote-sync');
        return null;
      }
      const result = await shelf.syncGDriveBooks(prepared, sub, rootId, () => current === generation, {
        organizeByFolder: organizeRemoteFolders.value
      });
      if (current !== generation) {
        if (isManual) toast.dismiss('gdrive-remote-sync');
        return null;
      }
      remoteSyncStatus.value = 'idle';
      retryFailedRemoteCovers();
      if (isManual) {
        toast.update('gdrive-remote-sync', {
          tone: 'success',
          title: t('Google Drive 书目已刷新'),
          description: scan.limited
            ? t('新增 {0} 本（已达单次扫描上限）', { 0: result.added })
            : t('新增 {0} 本，共发现 {1} 本', { 0: result.added, 1: scan.entries.length })
        });
      }
      return result;
    } catch (raw) {
      if (current !== generation) {
        if (isManual) toast.dismiss('gdrive-remote-sync');
        return null;
      }
      const err = gdriveErrorFromNative(raw);
      if (err.code === 'AUTH_EXPIRED') tokenInvalid.value = true;
      remoteSyncError.value = err.message;
      remoteSyncStatus.value = 'error';
      if (isManual) {
        toast.update('gdrive-remote-sync', {
          tone: 'error',
          title: t('远程书目同步失败'),
          description: t(err.message)
        });
      }
      throw err;
    } finally {
      client.close();
      if (activeScan === client) activeScan = null;
    }
  }

  async function disconnect() {
    await initialize();
    generation++;
    syncGeneration++;
    resetSyncTimers();
    cancelRemoteScan();
    oauthPending.value = false;
    await disconnectGDrive();
    syncEnabled.value = false;
    persistPrefs();
    resetStatus();
    await remoteRangeCache.evictPrefix('gdrive_').catch(err => console.warn('[HOMURA] 清理 Google Drive 缓存失败', err));
  }

  return {
    supported,
    authMode,
    hasBuiltin,
    builtinMode,
    configured,
    authorized,
    tokenInvalid,
    hasAppdataScope,
    needsAppdataReauth,
    hasClientSecret,
    clientIdHint,
    accountSub,
    accountEmail,
    accountName,
    accountAvatar,
    storageLimit,
    storageUsage,
    rootFolderId,
    rootFolderName,
    defaultRootId,
    effectiveRootId,
    syncRemoteBooks,
    organizeRemoteFolders,
    syncEnabled,
    syncAutoSync,
    metadataSyncMode,
    syncStatus,
    syncPhase,
    syncError,
    syncErrorCode,
    lastSyncAt,
    pendingCount,
    matchedCount,
    unmatchedCount,
    remoteOnlyCount,
    oauthPending,
    remoteSyncStatus,
    remoteSyncError,
    connectionState,
    connectionError,
    initialize,
    saveClientConfig,
    importClientJson,
    connectWithBuiltin,
    startOAuthLogin,
    cancelOAuthLogin,
    openBrowserGuide,
    stopBrowserGuide,
    checkConnection,
    setRootFolder,
    savePreferences,
    pauseMetadataSync,
    setMetadataSyncMode,
    syncNow,
    syncRemoteLibrary,
    disconnect
  };
});
