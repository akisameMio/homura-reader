/* ============================================================================
   HOMURA · Google Drive 远程书籍 Store（只读）
   ----------------------------------------------------------------------------
   localStorage 仅保存非敏感偏好（自动扫描、按目录建合集）；OAuth 客户端配置与
   Refresh Token 全部由 Rust 原生层私有凭据文件托管，纯 Web 端不启用。
   ========================================================================== */

import { computed, ref } from 'vue';
import { defineStore } from 'pinia';
import { canUseNativeBridge } from '../services/nativeRuntime.ts';
import { setGDriveAccountProvider } from '../services/remoteBookSource.ts';
import { retryFailedRemoteCovers } from '../services/bookCover.ts';
import { openReadingUrl } from '../services/external.ts';
import {
  activateBuiltinGDrive,
  cancelGDriveOAuth,
  checkGDriveConnection,
  disconnectGDrive,
  GDriveBooksClient,
  gdriveErrorFromNative,
  importGDriveClientJson,
  loadGDriveStatus,
  saveGDriveClientConfig,
  setGDriveRootFolder,
  startGDriveOAuth,
  waitGDriveOAuth,
  type GDriveAuthMode,
  type GDriveAuthStatus
} from '../services/gdriveBooks.ts';
import { makeGDriveShelfPlaceholder, scanGDriveLibraryEntries } from '../services/remoteBooks.ts';
import { remoteRangeCache } from '../services/remoteRangeCache.ts';
import { toast } from '../services/toast.ts';
import { t } from '../composables/useI18n.ts';
import { useShelfStore } from './shelf.ts';

const PREFS_KEY = 'homura_gdrive_remote';

interface SavedGDrivePrefs {
  syncRemoteBooks: boolean;
  organizeRemoteFolders: boolean;
}

function readPrefs(): SavedGDrivePrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') as Partial<SavedGDrivePrefs>;
    return {
      syncRemoteBooks: raw.syncRemoteBooks === true,
      organizeRemoteFolders: raw.organizeRemoteFolders !== false
    };
  } catch {
    return { syncRemoteBooks: false, organizeRemoteFolders: true };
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
  const supported = ref(canUseNativeBridge());
  const authMode = ref<GDriveAuthMode>('oauth');
  const hasBuiltin = ref(false);
  const builtinMode = ref<GDriveAuthMode | null>(null);
  const configured = ref(false);
  const authorized = ref(false);
  const tokenInvalid = ref(false);
  const hasClientSecret = ref(false);
  const clientIdHint = ref('');
  const accountSub = ref('');
  const accountEmail = ref('');
  const accountName = ref('');
  const rootFolderId = ref('');
  const rootFolderName = ref('');
  const syncRemoteBooks = ref(false);
  const organizeRemoteFolders = ref(true);
  const oauthPending = ref(false);
  const remoteSyncStatus = ref<'idle' | 'syncing' | 'error'>('idle');
  const remoteSyncError = ref('');
  const connectionState = ref<'idle' | 'checking' | 'connected' | 'error'>('idle');
  const connectionError = ref('');

  const defaultRootId = computed(() => (authMode.value === 'service_account' ? 'shared' : 'root'));
  const effectiveRootId = computed(() => rootFolderId.value || defaultRootId.value);
  let initialized: Promise<void> | null = null;
  let generation = 0;
  let activeScan: GDriveBooksClient | null = null;

  setGDriveAccountProvider(async () => {
    await initialize();
    return {
      accountSub: accountSub.value,
      authorized: authorized.value,
      tokenInvalid: tokenInvalid.value
    };
  });

  function applyStatus(next: GDriveAuthStatus) {
    authMode.value = next.authMode === 'service_account' ? 'service_account' : 'oauth';
    hasBuiltin.value = next.hasBuiltin === true;
    builtinMode.value = next.builtinMode === 'service_account' || next.builtinMode === 'oauth'
      ? next.builtinMode
      : null;
    configured.value = next.configured;
    authorized.value = next.authorized;
    tokenInvalid.value = next.tokenInvalid;
    hasClientSecret.value = next.hasClientSecret;
    clientIdHint.value = next.clientIdHint || '';
    accountSub.value = next.accountSub || '';
    accountEmail.value = next.accountEmail || '';
    accountName.value = next.accountName || '';
    rootFolderId.value = next.rootFolderId || '';
    rootFolderName.value = next.rootFolderName || '';
  }

  function resetStatus() {
    authMode.value = 'oauth';
    configured.value = false;
    authorized.value = false;
    tokenInvalid.value = false;
    hasClientSecret.value = false;
    clientIdHint.value = '';
    accountSub.value = '';
    accountEmail.value = '';
    accountName.value = '';
    rootFolderId.value = '';
    rootFolderName.value = '';
    connectionState.value = 'idle';
    connectionError.value = '';
    remoteSyncStatus.value = 'idle';
    remoteSyncError.value = '';
  }

  function cancelRemoteScan() {
    activeScan?.close();
    activeScan = null;
  }

  async function initialize() {
    if (initialized) return initialized;
    initialized = (async () => {
      const prefs = readPrefs();
      syncRemoteBooks.value = prefs.syncRemoteBooks;
      organizeRemoteFolders.value = prefs.organizeRemoteFolders;
      supported.value = canUseNativeBridge();
      if (!supported.value) return;
      try {
        const status = await loadGDriveStatus();
        applyStatus(status);
        if (status.authorized && !status.tokenInvalid && syncRemoteBooks.value) {
          void syncRemoteLibrary({ source: 'background' }).catch(() => {});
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
      return status;
    }
    if (status.authMode === 'oauth') {
      return await startOAuthLogin();
    }
    return status;
  }

  async function startOAuthLogin() {
    await initialize();
    if (oauthPending.value) return null;
    oauthPending.value = true;
    const current = generation;
    try {
      const started = await startGDriveOAuth();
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

  function savePreferences(next: Partial<SavedGDrivePrefs>) {
    const prevOrganize = organizeRemoteFolders.value;
    const updated: SavedGDrivePrefs = {
      syncRemoteBooks: next.syncRemoteBooks ?? syncRemoteBooks.value,
      organizeRemoteFolders: next.organizeRemoteFolders ?? organizeRemoteFolders.value
    };
    syncRemoteBooks.value = updated.syncRemoteBooks;
    organizeRemoteFolders.value = updated.organizeRemoteFolders;
    writePrefs(updated);
    if (authorized.value && !tokenInvalid.value) {
      if (updated.syncRemoteBooks && next.syncRemoteBooks === true) {
        void syncRemoteLibrary({ source: 'background' }).catch(() => {});
      } else if (updated.organizeRemoteFolders && !prevOrganize && accountSub.value) {
        const current = generation;
        void shelf.organizeGDriveShelfBooks(accountSub.value, effectiveRootId.value, () => generation === current).catch(() => {});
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
    cancelRemoteScan();
    oauthPending.value = false;
    await disconnectGDrive();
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
    hasClientSecret,
    clientIdHint,
    accountSub,
    accountEmail,
    accountName,
    rootFolderId,
    rootFolderName,
    defaultRootId,
    effectiveRootId,
    syncRemoteBooks,
    organizeRemoteFolders,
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
    checkConnection,
    setRootFolder,
    savePreferences,
    syncRemoteLibrary,
    disconnect
  };
});
