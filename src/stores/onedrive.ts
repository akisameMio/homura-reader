/* ============================================================================
   HOMURA · OneDrive 远程书籍 Store（只读）
   ----------------------------------------------------------------------------
   localStorage 仅保存非敏感偏好（自动扫描、按目录建合集、同步开关）；OAuth
   Client ID 与 Refresh Token 全部由 Rust 原生层私有凭据文件托管，纯 Web 端不启用。
   ========================================================================== */

import { computed, ref, shallowRef, watch } from 'vue';
import { defineStore } from 'pinia';
import { canUseNativeBridge } from '../services/nativeRuntime.ts';
import { setOneDriveAccountProvider } from '../services/remoteBookSource.ts';
import { retryFailedRemoteCovers } from '../services/bookCover.ts';
import { createSyncEngine, type SyncPhase, type SyncStats } from '../services/syncEngine.ts';
import { loadSyncState, saveSyncState } from '../services/syncPersistence.ts';
import { fingerprintSource, prepareSourceIdentity } from '../services/syncIdentity.ts';
import { createOneDriveSyncTransport } from '../services/onedriveSync.ts';
import { HomuraStore, subscribeMetadataChanges } from '../services/storage.ts';
import { runShelfMutation } from '../services/mutationQueue.ts';
import { openReadingUrl } from '../services/external.ts';
import {
  activateBuiltinOneDrive,
  cancelOneDriveOAuth,
  checkOneDriveConnection,
  disconnectOneDrive,
  loadOneDriveStatus,
  ONEDRIVE_STATUS_UPDATED_EVENT,
  OneDriveBooksClient,
  OneDriveError,
  onedriveErrorFromNative,
  saveOneDriveClientConfig,
  setOneDriveRootFolder,
  startOneDriveOAuth,
  waitOneDriveOAuth,
  type OneDriveAuthStatus,
  type OneDriveCallbackTheme
} from '../services/onedriveBooks.ts';
import { readLocale } from '../services/i18n.ts';
import { makeOneDriveShelfPlaceholder, scanOneDriveLibraryEntries } from '../services/remoteBooks.ts';
import { remoteRangeCache } from '../services/remoteRangeCache.ts';
import { toast } from '../services/toast.ts';
import { t } from '../composables/useI18n.ts';
import { useShelfStore } from './shelf.ts';
import { useReaderStore } from './reader.ts';

const PREFS_KEY = 'homura_onedrive_remote';
const AUTO_SYNC_DELAY = 15_000;
const REFRESH_INTERVAL = 60_000;

export type OneDriveMetadataSyncMode = 'off' | 'manual' | 'auto';

interface SavedOneDrivePrefs {
  syncRemoteBooks: boolean;
  organizeRemoteFolders: boolean;
  syncEnabled: boolean;
  autoSync: boolean;
}

function readPrefs(): SavedOneDrivePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Partial<SavedOneDrivePrefs>;
    return {
      syncRemoteBooks: raw.syncRemoteBooks === true,
      organizeRemoteFolders: raw.organizeRemoteFolders !== false,
      syncEnabled: raw.syncEnabled === true,
      autoSync: raw.autoSync !== false
    };
  } catch {
    return {
      syncRemoteBooks: false,
      organizeRemoteFolders: true,
      syncEnabled: false,
      autoSync: true
    };
  }
}

function writePrefs(prefs: SavedOneDrivePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略受限存储错误
  }
}

function sanitizeAvatarDataUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('data:image/') || trimmed.startsWith('data:image/svg+xml')) return '';
  return trimmed;
}

export const useOneDriveStore = defineStore('onedrive', () => {
  const shelf = useShelfStore();
  const reader = useReaderStore();
  const supported = ref(canUseNativeBridge());
  const configured = ref(false);
  const authorized = ref(false);
  const clientIdHint = ref('');
  const usingBuiltin = ref(false);
  const hasBuiltin = ref(false);
  const accountId = ref('');
  const accountEmail = ref('');
  const accountName = ref('');
  const accountAvatar = ref('');
  const driveId = ref('');
  const driveType = ref('');
  const storageLimit = ref<number | null>(null);
  const storageUsage = ref<number | null>(null);
  const rootFolderId = ref('');
  const rootFolderDriveId = ref('');
  const rootFolderName = ref('');
  const tokenInvalid = ref(false);
  const hasAppFolderScope = ref(false);
  const connectionState = ref<'idle' | 'checking' | 'connected' | 'error'>('idle');
  const connectionError = ref('');
  const oauthPending = ref(false);
  const syncRemoteBooks = ref(false);
  const organizeRemoteFolders = ref(true);
  const syncEnabled = ref(false);
  const autoSync = ref(true);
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
  const remoteSyncStatus = ref<'idle' | 'syncing' | 'error'>('idle');
  const remoteSyncError = ref('');

  const isBusinessAccount = computed(() => driveType.value?.toLowerCase() === 'business');
  const needsAppFolderReauth = computed(() => (
    authorized.value && !isBusinessAccount.value && !hasAppFolderScope.value
  ));
  const canSyncMetadata = computed(() => (
    authorized.value && !isBusinessAccount.value && !tokenInvalid.value
  ));
  const metadataSyncMode = computed<OneDriveMetadataSyncMode>(() => (
    !syncEnabled.value ? 'off' : autoSync.value ? 'auto' : 'manual'
  ));

  const syncEngine = shallowRef<ReturnType<typeof createSyncEngine> | null>(null);
  let initialized: Promise<void> | null = null;
  let generation = 0;
  let syncGeneration = 0;
  let activeScan: OneDriveBooksClient | null = null;
  let activeOAuthSessionId: number | null = null;
  let statusEventBound = false;
  let syncHooksBound = false;
  let captureTimer: ReturnType<typeof setTimeout> | null = null;
  let captureAfterSync = false;
  let networkTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSyncAttempt = 0;

  setOneDriveAccountProvider(async () => {
    await initialize();
    return {
      accountId: accountId.value,
      driveId: driveId.value,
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
      autoSync: autoSync.value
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
    const id = accountId.value;
    const profileId = id ? `onedrive:${id}` : '';
    syncEngine.value = authorized.value && !isBusinessAccount.value && profileId ? createSyncEngine({
      profileId,
      deviceId: crypto.randomUUID(),
      syncCloudProvider: 'onedrive',
      loadState: () => loadSyncState(profileId),
      saveState: saveSyncState,
      readSnapshot: () => HomuraStore.readSyncSnapshot(),
      getSource: async bookId => await HomuraStore.getSource(bookId) as import('../types.ts').BookSource | undefined,
      prepareIdentity: prepareSourceIdentity,
      fingerprint: fingerprintSource,
      applySnapshot: (expected, next) => runShelfMutation(() => HomuraStore.applySyncMetadata(expected, next)),
      activeBookId: () => reader.currentBook?.id || null,
      isCurrent: () => current === syncGeneration && syncEnabled.value && authorized.value && !isBusinessAccount.value
    }) : null;
    pendingCount.value = matchedCount.value = unmatchedCount.value = remoteOnlyCount.value = 0;
    lastSyncAt.value = null;
  }

  function syncErrorMessage(error: unknown): string {
    const err = error instanceof OneDriveError ? error : onedriveErrorFromNative(error);
    if (
      err.code === 'APPFOLDER_SCOPE_REQUIRED'
      || err.code === 'BUSINESS_APPDATA_UNSUPPORTED'
      || err.code === 'CONFLICT'
      || err.code === 'AUTH_EXPIRED'
    ) {
      return err.message;
    }
    if (error instanceof Error && error.message && !error.message.startsWith('SYNC_')) {
      return error.message;
    }
    return '同步失败，请稍后重试';
  }

  async function captureChanges() {
    const target = syncEngine.value;
    if (!syncEnabled.value || !authorized.value || isBusinessAccount.value || !target) return;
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
    return canSyncMetadata.value && syncEnabled.value && autoSync.value
      && hasAppFolderScope.value && !!syncEngine.value
      && navigator.onLine !== false && !document.hidden;
  }

  function scheduleNetwork() {
    if (!canAutoSync() || networkTimer) return;
    const delay = Math.max(1500, AUTO_SYNC_DELAY - (Date.now() - lastSyncAttempt));
    networkTimer = setTimeout(() => {
      networkTimer = null;
      if (canAutoSync()) void synchronizeMetadata({ interactive: false }).catch(() => {});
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

  function applyStatus(next: OneDriveAuthStatus) {
    const prevAuthorized = authorized.value;
    const prevAccountId = accountId.value;
    const prevDriveType = driveType.value;
    configured.value = next.configured === true;
    authorized.value = next.authorized === true;
    clientIdHint.value = next.clientIdHint || '';
    usingBuiltin.value = next.usingBuiltin === true;
    hasBuiltin.value = next.hasBuiltin === true;
    accountId.value = next.accountId || '';
    accountEmail.value = next.accountEmail || '';
    accountName.value = next.accountName || '';
    accountAvatar.value = next.authorized ? sanitizeAvatarDataUrl(next.accountAvatar) : '';
    driveId.value = next.driveId || '';
    driveType.value = next.driveType || '';
    storageLimit.value = next.authorized && typeof next.storageLimit === 'number' && Number.isFinite(next.storageLimit) && next.storageLimit >= 0
      ? next.storageLimit
      : null;
    storageUsage.value = next.authorized && typeof next.storageUsage === 'number' && Number.isFinite(next.storageUsage) && next.storageUsage >= 0
      ? next.storageUsage
      : null;
    rootFolderId.value = next.rootFolderId || '';
    rootFolderDriveId.value = next.rootFolderDriveId || '';
    rootFolderName.value = next.rootFolderName || '';
    tokenInvalid.value = next.tokenInvalid === true;
    hasAppFolderScope.value = next.hasAppFolderScope === true;

    if (isBusinessAccount.value && syncEnabled.value) {
      syncEnabled.value = false;
      persistPrefs();
    }

    if (prevAuthorized !== authorized.value || prevAccountId !== accountId.value || prevDriveType !== driveType.value) {
      buildSyncEngine();
    }
    if (hasAppFolderScope.value && syncErrorCode.value === 'APPFOLDER_SCOPE_REQUIRED') {
      syncErrorCode.value = '';
      syncError.value = '';
      if (syncStatus.value === 'error') syncStatus.value = 'idle';
    }
    if (!tokenInvalid.value && syncErrorCode.value === 'AUTH_EXPIRED') {
      syncErrorCode.value = '';
      syncError.value = '';
      if (syncStatus.value === 'error') syncStatus.value = 'idle';
    }
  }

  function resetStatus() {
    configured.value = false;
    authorized.value = false;
    clientIdHint.value = '';
    usingBuiltin.value = false;
    accountId.value = '';
    accountEmail.value = '';
    accountName.value = '';
    accountAvatar.value = '';
    driveId.value = '';
    driveType.value = '';
    storageLimit.value = null;
    storageUsage.value = null;
    rootFolderId.value = '';
    rootFolderDriveId.value = '';
    rootFolderName.value = '';
    tokenInvalid.value = false;
    hasAppFolderScope.value = false;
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

  function handleStatusUpdatedEvent(payload: OneDriveAuthStatus | null | undefined) {
    if (!payload || typeof payload !== 'object') return;
    const wasAuthorized = authorized.value;
    applyStatus(payload);
    if (payload.authorized && !payload.tokenInvalid) {
      connectionState.value = 'connected';
      connectionError.value = '';
      oauthPending.value = false;
      activeOAuthSessionId = null;
      retryFailedRemoteCovers();
      if (syncRemoteBooks.value) {
        void refreshRemoteLibrary({ source: 'background' }).catch(() => {});
      }
      if (syncEnabled.value && hasAppFolderScope.value && !isBusinessAccount.value) {
        void captureChanges().then(scheduleNetwork);
      }
      if (!wasAuthorized) {
        toast.success(t('OneDrive 已连接'), { id: 'onedrive-auth' });
      }
    }
  }

  function bindStatusEventListener() {
    if (statusEventBound || typeof window === 'undefined') return;
    const listen = window.__TAURI__?.event?.listen;
    if (typeof listen !== 'function') return;
    statusEventBound = true;
    void Promise.resolve(
      listen(ONEDRIVE_STATUS_UPDATED_EVENT, (event: { payload?: OneDriveAuthStatus }) => {
        handleStatusUpdatedEvent(event?.payload);
      })
    ).catch(err => {
      statusEventBound = false;
      console.warn('[HOMURA] 监听 OneDrive 状态事件失败', err);
    });
  }

  async function refreshStatus() {
    supported.value = canUseNativeBridge();
    if (!supported.value) return null;
    const status = await loadOneDriveStatus();
    applyStatus(status);
    return status;
  }

  async function initialize() {
    if (initialized) return initialized;
    initialized = (async () => {
      const prefs = readPrefs();
      syncRemoteBooks.value = prefs.syncRemoteBooks;
      organizeRemoteFolders.value = prefs.organizeRemoteFolders;
      syncEnabled.value = prefs.syncEnabled;
      autoSync.value = prefs.autoSync;
      supported.value = canUseNativeBridge();
      if (!supported.value) return;
      bindStatusEventListener();
      bindSyncHooks();
      try {
        const status = await loadOneDriveStatus();
        applyStatus(status);
        if (status.authorized && !status.tokenInvalid && syncRemoteBooks.value) {
          void refreshRemoteLibrary({ source: 'background' }).catch(() => {});
        }
        if (status.authorized && syncEnabled.value && !isBusinessAccount.value) {
          void captureChanges().then(scheduleNetwork);
        }
      } catch (err) {
        console.warn('[HOMURA] 读取 OneDrive 状态失败', err);
      }
    })();
    return initialized;
  }

  async function saveClientConfig(clientId: string) {
    await initialize();
    const status = await saveOneDriveClientConfig(clientId.trim());
    applyStatus(status);
    connectionState.value = 'idle';
    connectionError.value = '';
    return status;
  }

  function readCallbackTheme(): OneDriveCallbackTheme | undefined {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return undefined;
    const root = document.documentElement;
    const style = getComputedStyle(root);
    const hex = (name: string): string | undefined => {
      const value = style.getPropertyValue(name).trim();
      return /^#[0-9a-fA-F]{6}$/.test(value) ? value : undefined;
    };
    const isDark = root.getAttribute('data-mode') === 'dark';
    const isPureBlack = isDark && root.getAttribute('data-black') === 'pure';
    const mode: OneDriveCallbackTheme['mode'] = isPureBlack ? 'pure-black' : isDark ? 'dark' : 'light';
    const rawLocale = readLocale();
    const locale: OneDriveCallbackTheme['locale'] = rawLocale === 'en' || rawLocale === 'ja' ? rawLocale : 'zh-CN';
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

  async function startOAuth(options: { requestAppFolder?: boolean } = {}) {
    await initialize();
    if (oauthPending.value) return null;
    oauthPending.value = true;
    const current = generation;
    try {
      const theme = readCallbackTheme();
      const started = await startOneDriveOAuth({
        theme: theme ?? null,
        locale: theme?.locale ?? readLocale(),
        requestAppFolder: options.requestAppFolder === true
      });
      activeOAuthSessionId = started.sessionId;
      await openReadingUrl(started.authUrl);
      const status = await waitOneDriveOAuth(started.sessionId);
      if (current !== generation) return null;
      applyStatus(status);
      connectionState.value = 'connected';
      connectionError.value = '';
      retryFailedRemoteCovers();
      if (syncRemoteBooks.value) {
        void refreshRemoteLibrary({ source: 'background' }).catch(() => {});
      }
      if (syncEnabled.value && hasAppFolderScope.value && !isBusinessAccount.value) {
        void captureChanges().then(scheduleNetwork);
      }
      return status;
    } catch (raw) {
      const err = onedriveErrorFromNative(raw);
      if (err.code !== 'CANCELLED') {
        connectionError.value = err.message;
        connectionState.value = 'error';
      }
      throw err;
    } finally {
      oauthPending.value = false;
      activeOAuthSessionId = null;
    }
  }

  async function connectBuiltin() {
    await initialize();
    const status = await activateBuiltinOneDrive();
    applyStatus(status);
    connectionState.value = 'idle';
    connectionError.value = '';
    return await startOAuth({ requestAppFolder: false });
  }

  async function cancelOAuth() {
    const sessionId = activeOAuthSessionId;
    try {
      await cancelOneDriveOAuth(sessionId);
    } finally {
      oauthPending.value = false;
      activeOAuthSessionId = null;
    }
  }

  async function checkConnection() {
    await initialize();
    if (!authorized.value) return false;
    const current = generation;
    connectionState.value = 'checking';
    connectionError.value = '';
    try {
      const status = await checkOneDriveConnection();
      if (current !== generation) return false;
      applyStatus(status);
      connectionState.value = 'connected';
      connectionError.value = '';
      retryFailedRemoteCovers();
      return true;
    } catch (raw) {
      if (current !== generation) return false;
      const err = onedriveErrorFromNative(raw);
      if (err.code === 'AUTH_EXPIRED') tokenInvalid.value = true;
      connectionError.value = err.message;
      connectionState.value = 'error';
      throw err;
    }
  }

  async function setRootFolder(
    folderId: string | null,
    folderName: string | null,
    targetDriveId: string | null = null
  ) {
    await initialize();
    const status = await setOneDriveRootFolder(folderId, folderName, targetDriveId);
    applyStatus(status);
    if (status.authorized && !status.tokenInvalid && syncRemoteBooks.value) {
      void refreshRemoteLibrary({ source: 'background' }).catch(() => {});
    }
    return status;
  }

  function setPreferences(prefs: { syncRemoteBooks?: boolean; organizeRemoteFolders?: boolean }) {
    const prevOrganize = organizeRemoteFolders.value;
    syncRemoteBooks.value = prefs.syncRemoteBooks ?? syncRemoteBooks.value;
    organizeRemoteFolders.value = prefs.organizeRemoteFolders ?? organizeRemoteFolders.value;
    persistPrefs();
    if (authorized.value && !tokenInvalid.value) {
      if (syncRemoteBooks.value && prefs.syncRemoteBooks === true) {
        void refreshRemoteLibrary({ source: 'background' }).catch(() => {});
      } else if (organizeRemoteFolders.value && !prevOrganize && accountId.value) {
        const current = generation;
        void shelf.organizeOneDriveShelfBooks(
          accountId.value,
          rootFolderId.value || 'root',
          rootFolderDriveId.value || null,
          () => generation === current
        ).catch(() => {});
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

  async function setMetadataSyncMode(mode: OneDriveMetadataSyncMode) {
    await initialize();
    if (mode === 'off') {
      await pauseMetadataSync();
      return;
    }
    if (isBusinessAccount.value) {
      const err = new OneDriveError('BUSINESS_APPDATA_UNSUPPORTED', '工作/学校账号不支持独立应用空间同步');
      syncError.value = err.message;
      syncErrorCode.value = err.code;
      syncStatus.value = 'error';
      throw err;
    }
    const nextAuto = mode === 'auto';
    if (syncEnabled.value && autoSync.value === nextAuto) return;
    try {
      const { useSyncStore } = await import('./sync.ts');
      const webdavSync = useSyncStore();
      await webdavSync.initialize();
      if (webdavSync.enabled) {
        await webdavSync.pauseMetadataSync();
        toast.info(t('已暂停 WebDAV 元数据同步，改用 OneDrive 同步'), { id: 'sync-backend-switch' });
      }
    } catch {
      // 忽略跨 Store 切换异常，继续启用 OneDrive 同步
    }
    try {
      const { useGDriveStore } = await import('./gdrive.ts');
      const gdrive = useGDriveStore();
      await gdrive.initialize();
      if (gdrive.syncEnabled) {
        await gdrive.pauseMetadataSync();
        toast.info(t('已暂停 Google Drive 元数据同步，改用 OneDrive 同步'), { id: 'sync-backend-switch' });
      }
    } catch {
      // 忽略跨 Store 切换异常，继续启用 OneDrive 同步
    }
    syncEnabled.value = true;
    autoSync.value = nextAuto;
    persistPrefs();
    syncError.value = '';
    syncErrorCode.value = '';
    syncStatus.value = 'idle';
    buildSyncEngine();
    await captureChanges();
    if (nextAuto) scheduleNetwork();
  }

  async function synchronizeMetadata(options: { interactive?: boolean } = {}) {
    await initialize();
    const isInteractive = options.interactive ?? true;
    if (syncStatus.value === 'syncing') return;
    if (isBusinessAccount.value) {
      const err = new OneDriveError('BUSINESS_APPDATA_UNSUPPORTED', '工作/学校账号不支持独立应用空间同步');
      syncError.value = err.message;
      syncErrorCode.value = err.code;
      syncStatus.value = 'error';
      if (isInteractive) toast.error(t('同步失败'), { id: 'onedrive-sync', description: t(err.message) });
      throw err;
    }
    if (!authorized.value || !syncEnabled.value || !syncEngine.value) {
      syncError.value = '请先开启 OneDrive 同步';
      syncStatus.value = 'error';
      if (isInteractive) toast.error(t('同步失败'), { id: 'onedrive-sync', description: t(syncError.value) });
      throw new Error(syncError.value);
    }
    if (needsAppFolderReauth.value) {
      const err = new OneDriveError('APPFOLDER_SCOPE_REQUIRED', '开启同步需要补充 OneDrive 应用空间权限，请重新授权');
      syncError.value = err.message;
      syncErrorCode.value = err.code;
      syncStatus.value = 'error';
      if (isInteractive) toast.error(t('同步失败'), { id: 'onedrive-sync', description: t(err.message) });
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
    if (isInteractive) toast.loading(t('正在同步…'), { id: 'onedrive-sync' });
    try {
      const transport = createOneDriveSyncTransport();
      const stats = await exclusive(() => target.sync(transport, phase => {
        if (syncGeneration === current) activePhase.value = phase;
      }));
      if (current !== syncGeneration) {
        if (isInteractive) toast.dismiss('onedrive-sync');
        return;
      }
      hasAppFolderScope.value = true;
      applyStats(stats);
      activePhase.value = { phase: 'refreshing' };
      await shelf.refreshSyncedMetadata();
      if (current !== syncGeneration) {
        if (isInteractive) toast.dismiss('onedrive-sync');
        return;
      }
      syncStatus.value = 'idle';
      toast.dismiss('onedrive-bg-sync');
      if (isInteractive) toast.update('onedrive-sync', { tone: 'success', title: t('同步完成') });
    } catch (failure) {
      if (current === syncGeneration) {
        const err = failure instanceof OneDriveError ? failure : onedriveErrorFromNative(failure);
        if (err.code === 'APPFOLDER_SCOPE_REQUIRED') {
          hasAppFolderScope.value = false;
          syncErrorCode.value = 'APPFOLDER_SCOPE_REQUIRED';
        } else if (err.code === 'BUSINESS_APPDATA_UNSUPPORTED') {
          syncErrorCode.value = 'BUSINESS_APPDATA_UNSUPPORTED';
        } else if (err.code === 'AUTH_EXPIRED') {
          tokenInvalid.value = true;
          syncErrorCode.value = 'AUTH_EXPIRED';
        }
        syncError.value = syncErrorMessage(failure);
        syncStatus.value = 'error';
        if (isInteractive) {
          toast.update('onedrive-sync', {
            tone: 'error',
            title: t('同步失败'),
            description: t(syncError.value)
          });
        } else {
          toast.error(t('后台同步失败'), {
            id: 'onedrive-bg-sync',
            description: t(syncError.value),
            action: {
              label: t('重试'),
              onClick: () => { void synchronizeMetadata({ interactive: true }).catch(() => {}); }
            }
          });
        }
      } else if (isInteractive) {
        toast.dismiss('onedrive-sync');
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

  async function refreshRemoteLibrary(options: { source?: 'manual' | 'background' } = {}) {
    await initialize();
    const isManual = (options.source ?? 'manual') === 'manual';
    if (!authorized.value || !accountId.value) {
      if (isManual) toast.error(t('远程书目同步失败'), { id: 'onedrive-remote-sync', description: t('请先登录 Microsoft 账号') });
      return null;
    }
    if (tokenInvalid.value) {
      if (isManual) toast.error(t('远程书目同步失败'), { id: 'onedrive-remote-sync', description: t('OneDrive 授权已失效，请重新登录') });
      return null;
    }
    if (remoteSyncStatus.value === 'syncing') return null;

    cancelRemoteScan();
    const current = generation;
    const accId = accountId.value;
    const rootId = rootFolderId.value || 'root';
    const rootDriveId = rootId === 'root' || rootId === 'shared' ? null : (rootFolderDriveId.value || driveId.value || null);
    const client = new OneDriveBooksClient();
    activeScan = client;
    remoteSyncStatus.value = 'syncing';
    remoteSyncError.value = '';
    if (isManual) toast.loading(t('正在扫描 OneDrive…'), { id: 'onedrive-remote-sync' });

    try {
      const scan = await scanOneDriveLibraryEntries(client, rootId, rootDriveId);
      if (current !== generation) {
        if (isManual) toast.dismiss('onedrive-remote-sync');
        return null;
      }
      const prepared = await Promise.all(scan.entries.map(item =>
        makeOneDriveShelfPlaceholder(accId, item.entry, {
          rootFolderId: rootId,
          rootFolderDriveId: rootDriveId,
          folderPath: item.folderPath
        })
      ));
      if (current !== generation) {
        if (isManual) toast.dismiss('onedrive-remote-sync');
        return null;
      }
      const result = await shelf.syncOneDriveBooks(prepared, accId, rootId, () => current === generation, {
        rootFolderDriveId: rootDriveId,
        organizeByFolder: organizeRemoteFolders.value
      });
      if (current !== generation) {
        if (isManual) toast.dismiss('onedrive-remote-sync');
        return null;
      }
      remoteSyncStatus.value = 'idle';
      retryFailedRemoteCovers();
      if (isManual) {
        toast.update('onedrive-remote-sync', {
          tone: 'success',
          title: t('OneDrive 书目已刷新'),
          description: scan.limited
            ? t('新增 {0} 本（已达单次扫描上限）', { 0: result.added })
            : t('新增 {0} 本，共发现 {1} 本', { 0: result.added, 1: scan.entries.length })
        });
      }
      return result;
    } catch (raw) {
      if (current !== generation) {
        if (isManual) toast.dismiss('onedrive-remote-sync');
        return null;
      }
      const err = onedriveErrorFromNative(raw);
      if (err.code === 'AUTH_EXPIRED') tokenInvalid.value = true;
      remoteSyncError.value = err.message;
      remoteSyncStatus.value = 'error';
      if (isManual) {
        toast.update('onedrive-remote-sync', {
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

  function restoreHiddenRemoteBooks() {
    return shelf.restoreHiddenRemoteBooks('onedrive');
  }

  async function disconnect() {
    await initialize();
    generation++;
    syncGeneration++;
    resetSyncTimers();
    cancelRemoteScan();
    oauthPending.value = false;
    activeOAuthSessionId = null;
    const status = await disconnectOneDrive();
    syncEnabled.value = false;
    persistPrefs();
    resetStatus();
    if (status && typeof status === 'object') {
      applyStatus(status);
    }
    await remoteRangeCache.evictPrefix('onedrive_').catch(err => console.warn('[HOMURA] 清理 OneDrive 缓存失败', err));
    return status;
  }

  return {
    supported,
    configured,
    authorized,
    clientIdHint,
    usingBuiltin,
    hasBuiltin,
    accountId,
    accountEmail,
    accountName,
    accountAvatar,
    driveId,
    driveType,
    isBusinessAccount,
    storageLimit,
    storageUsage,
    rootFolderId,
    rootFolderDriveId,
    rootFolderName,
    tokenInvalid,
    hasAppFolderScope,
    needsAppFolderReauth,
    canSyncMetadata,
    connectionState,
    connectionError,
    oauthPending,
    syncRemoteBooks,
    organizeRemoteFolders,
    metadataSyncMode,
    syncEnabled,
    autoSync,
    syncStatus,
    syncPhase,
    syncError,
    syncErrorCode,
    lastSyncAt,
    pendingCount,
    matchedCount,
    unmatchedCount,
    remoteOnlyCount,
    remoteSyncStatus,
    remoteSyncError,
    initialize,
    refreshStatus,
    saveClientConfig,
    connectBuiltin,
    startOAuth,
    cancelOAuth,
    checkConnection,
    setRootFolder,
    disconnect,
    setPreferences,
    setMetadataSyncMode,
    synchronizeMetadata,
    pauseMetadataSync,
    refreshRemoteLibrary,
    restoreHiddenRemoteBooks
  };
});
