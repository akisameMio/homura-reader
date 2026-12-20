<template>
  <div class="sync-settings" :aria-busy="editorBusy || remoteBusy">
    <section class="sync-group">
      <h2><MdIcon name="cloud" :size="16" class="sync-group-icon" />{{ t('远程') }}<MdInfoHint :label="t('远程')">{{ t('移除连接不会删除本机作品或服务器上的同步记录。') }}</MdInfoHint></h2>
      <div class="sync-card connection-card">
        <MdIcon name="local_library" />
        <div class="connection-copy">
          <strong>{{ sync.config.url ? (sync.config.username || 'WebDAV') : t('暂无信息') }}</strong>
          <div v-if="sync.config.url">
            <button type="button" class="connection-status-btn" :disabled="checkingConnection || editorBusy" :title="t('点击重新检测')"
              :aria-describedby="connectionErrorLabel ? 'webdav-connection-error' : undefined" @click="recheckConnection">
              {{ t('连通性') }}：<span class="connection-dot" :class="{ 'is-connected': connectionResult === true, 'is-failed': !!connectionErrorLabel }"></span>{{ t(checkingConnection ? '正在检测…' : connectionResult === true ? '已连接' : connectionErrorLabel ? '连接失败' : '未检测') }}
            </button>
            <div id="webdav-connection-error" class="connection-error" role="status">{{ connectionErrorLabel }}</div>
          </div>
          <span v-else>{{ t('请绑定 WebDAV') }}</span>
        </div>
        <button type="button" class="md-tonal-button" aria-haspopup="dialog" aria-controls="webdav-config-sheet"
          :aria-expanded="editorOpen" :disabled="editorBusy" @click="openEditor">{{ t(sync.config.url ? '编辑' : '绑定') }}</button>
      </div>
    </section>
    <MobileBottomSheet :open="editorOpen" desktop-side tall :title="t('WebDAV 配置')"
      title-id="webdav-config-title" panel-id="webdav-config-sheet" :busy="editorBusy"
      @close="editorOpen = false" @cancel="editorOpen = false" @closed="finishEditor">
      <form id="webdav-connection-form" class="sync-form" @submit.prevent="save">
        <section class="sync-group" aria-labelledby="sync-connection-title">
          <h2 id="sync-connection-title">{{ t('WebDAV 连接') }}</h2>
          <div class="sync-card sync-fields">
            <div class="sync-field">
              <label for="sync-url">{{ t('地址') }}</label>
              <div class="sync-input-wrap">
                <input
                  id="sync-url"
                  v-model="draft.url"
                  class="is-url"
                  type="url"
                  inputmode="url"
                  autocomplete="url"
                  autocapitalize="off"
                  spellcheck="false"
                  placeholder="https://example.com/dav/"
                  maxlength="2048"
                  required
                  :disabled="editorBusy"
                  @input="edit"
                  @focus="revealField"
                />
              </div>
            </div>
            <div class="sync-field">
              <label for="sync-username">{{ t('账号') }}</label>
              <div class="sync-input-wrap">
                <input
                  id="sync-username"
                  v-model="draft.username"
                  type="text"
                  autocomplete="username"
                  autocapitalize="off"
                  spellcheck="false"
                  :placeholder="t('可选')"
                  maxlength="512"
                  :disabled="editorBusy"
                  @input="edit"
                  @focus="revealField"
                />
              </div>
            </div>
            <div class="sync-field">
              <label for="sync-password">{{ t('密码') }}</label>
              <div class="sync-input-wrap has-trailing">
                <input
                  id="sync-password"
                  v-model="draft.password"
                  :type="passwordVisible ? 'text' : 'password'"
                  autocomplete="current-password"
                  :placeholder="t('可选')"
                  maxlength="4096"
                  :disabled="editorBusy"
                  @input="edit"
                  @focus="revealField"
                />
                <MdIconButton
                  type="button"
                  class="sync-password-toggle"
                  :aria-label="passwordVisible ? t('隐藏密码') : t('显示密码')"
                  :aria-pressed="passwordVisible"
                  :disabled="editorBusy"
                  @click="passwordVisible = !passwordVisible"
                ><MdIcon :name="passwordVisible ? 'visibility_off' : 'visibility'" /></MdIconButton>
              </div>
            </div>
          </div>
          <div v-if="showHttpApproval" class="sync-card sync-trust">
            <MdSwitch v-model="allowHttp" :disabled="editorBusy" aria-describedby="webdav-http-summary" @update:model-value="edit">
              {{ t('允许此连接使用局域网 HTTP') }}
            </MdSwitch>
            <p id="webdav-http-summary" class="sync-trust-warning">{{ t('账号、密码和内容将在局域网内明文传输。') }}</p>
          </div>
          <div v-else-if="showCertificate" class="sync-card sync-trust sync-certificate">
            <div class="sync-certificate-copy">
              <b>{{ t('自定义证书') }}</b>
              <span v-if="certificate || hasSavedCertificate">{{ certificate?.name || t('已导入') }}</span>
            </div>
            <input ref="certificateInput" type="file" hidden @change="selectCertificate" />
            <button type="button" class="md-tonal-button" :disabled="editorBusy" @click="certificateInput?.click()">
              {{ t(certificate || hasSavedCertificate ? '更换证书' : '导入证书') }}
            </button>
            <MdIconButton v-if="certificate || hasSavedCertificate" :disabled="editorBusy"
              :title="t('移除证书')" :aria-label="t('移除证书')" @click="removeCertificate">
              <MdIcon name="close" />
            </MdIconButton>
          </div>
        </section>
      </form>
      <div v-if="displayError" class="sync-feedback sync-sheet-feedback is-error" role="alert">
        <MdIcon name="warning" :size="18" />
        <span>{{ t(displayError) }}</span>
      </div>
      <template #footer>
        <button type="submit" form="webdav-connection-form" class="md-filled-button" :disabled="editorBusy || !draft.url.trim()">
          <MdIcon name="check" />{{ t('保存设置') }}
        </button>
        <button v-if="editingExistingConnection" type="button" class="connection-delete md-text-button" :disabled="editorBusy" @click="disconnect">
          {{ t('删除连接') }}
        </button>
      </template>
    </MobileBottomSheet>
    <section class="sync-group" aria-labelledby="sync-options-title">
      <h2 id="sync-options-title"><MdIcon name="tune" :size="16" class="sync-group-icon" />{{ t('同步偏好') }}<MdInfoHint :label="t('同步偏好')"><p>{{ t('开启后，允许向此服务器发送进度、收藏与书库信息。') }}</p><p>{{ t('应用运行且网络可用时，自动同步已保存的更改。') }}</p><p>{{ t('开启远程书籍同步后，WebDAV 目录中的书籍会自动显示在书架上，按需加载封面与正文。') }}</p></MdInfoHint></h2>
      <div class="sync-card sync-options">
        <MdSwitch v-model="draft.syncRemoteBooks" :disabled="preferencesBusy || !sync.config.url" @update:model-value="savePreferences">
          <span class="sync-switch-copy">
            <b>{{ t('自动同步远程书籍到书架') }}</b>
          </span>
        </MdSwitch>
        <MdSwitch v-model="draft.enabled" :disabled="preferencesBusy || !sync.config.url" @update:model-value="savePreferences">
          <span class="sync-switch-copy">
            <b>{{ t('同步阅读进度与书库') }}</b>
          </span>
        </MdSwitch>
        <MdSwitch v-if="draft.enabled" v-model="draft.autoSync" :disabled="preferencesBusy" @update:model-value="savePreferences">
          <span class="sync-switch-copy">
            <b>{{ t('自动同步') }}</b>
          </span>
        </MdSwitch>
      </div>
    </section>
    <section v-if="sync.config.url" class="sync-group" aria-labelledby="sync-remote-library-title">
      <h2 id="sync-remote-library-title"><MdIcon name="local_library" :size="16" class="sync-group-icon" />{{ t('远程书籍') }}<MdInfoHint :label="t('远程书籍')"><p>{{ t('直接将 WebDAV 目录中的 EPUB、CBZ、ZIP、PDF、TXT 与 Markdown 同步到书架，阅读时按需读取，不占用本地原文件空间。') }}</p></MdInfoHint></h2>
      <div class="sync-card remote-library-card">
        <div class="connection-card">
          <div class="connection-copy">
            <strong>{{ t('书架已同步 {0} 本云端作品', { 0: remoteShelfCount }) }}</strong>
            <span v-if="remoteBusy">{{ t('正在扫描远程书目…') }}</span>
            <span v-else-if="remoteNotice">{{ remoteNotice }}</span>
            <span v-else>{{ t('在书架直接点开即可按需阅读') }}</span>
          </div>
          <div class="remote-card-actions">
            <button v-if="shelf.hiddenRemoteCount > 0" type="button" class="md-text-button" :disabled="editorBusy || remoteBusy || dirty" @click="restoreHiddenRemote">
              {{ t('恢复已隐藏 ({0})', { 0: shelf.hiddenRemoteCount }) }}
            </button>
            <button type="button" class="md-tonal-button" :class="{ 'is-loading-action': remoteBusy }" :disabled="editorBusy || remoteBusy || dirty" @click="refreshRemoteLibrary">
              {{ t(remoteBusy ? '正在刷新…' : '刷新远程书目') }}
            </button>
          </div>
        </div>
      </div>
      <SettingsSliderCard
        icon="cloud"
        :title="t('云端缓存上限')"
        :value-text="remoteCacheBudgetText"
        :model-value="remoteCacheBudgetIndex"
        :min="0"
        :max="REMOTE_CACHE_STOPS.length - 1"
        :step="1"
        :decrease-label="t('减少云端缓存上限')"
        :increase-label="t('增加云端缓存上限')"
        :decrease-disabled="remoteCacheBudgetMb <= REMOTE_CACHE_STOPS[0]"
        :increase-disabled="remoteCacheBudgetMb >= REMOTE_CACHE_STOPS[REMOTE_CACHE_STOPS.length - 1]"
        @update:model-value="setRemoteCacheBudgetIndex"
        @step="stepRemoteCacheBudget"
      >
        <template #footer>
          <div class="remote-cache-usage">
            <span aria-live="polite">{{ t('已缓存 {0}', { 0: remoteCacheUsedText }) }}</span>
            <button v-if="remoteCacheUsedBytes > 0" type="button" class="md-text-button remote-cache-clear" :disabled="clearingRemoteCache" @click="clearRemoteCache">
              {{ t('清空缓存') }}
            </button>
          </div>
        </template>
      </SettingsSliderCard>
    </section>

    <WebDavBrowser v-if="sync.config.url" :trust="sync.trust" :url="sync.config.url" :username="sync.config.username"
      :password="sync.password" :disabled="dirty || editorBusy" />

    <section v-if="sync.config.url && sync.enabled" class="sync-group" aria-labelledby="sync-status-title">
      <h2 id="sync-status-title"><MdIcon name="sync" :size="16" class="sync-group-icon" />{{ t('同步状态') }}<MdInfoHint v-if="sync.remoteOnlyCount > 0" :label="t('同步状态')">{{ t('在本机导入对应作品后，才能应用远端记录。') }}</MdInfoHint></h2>
      <div class="sync-card sync-status" aria-live="polite">
        <div class="sync-status-heading">
          <div>
            <strong>{{ statusLabel }}</strong>
            <p class="sync-note">{{ lastSyncLabel }}</p>
          </div>
          <span v-if="sync.pendingCount > 0" class="sync-pending">{{ t('待同步 {0} 项', { 0: sync.pendingCount }) }}</span>
        </div>
        <dl class="sync-stats">
          <div><dt>{{ t('已识别作品') }}</dt><dd>{{ sync.matchedCount }}</dd></div>
          <div><dt>{{ t('待识别作品') }}</dt><dd>{{ sync.unmatchedCount }}</dd></div>
          <div><dt>{{ t('仅远端有记录') }}</dt><dd>{{ sync.remoteOnlyCount }}</dd></div>
        </dl>
        <p v-if="displayError && !editorOpen" class="sync-feedback is-error" role="alert">{{ t(displayError) }}</p>
        <div class="sync-actions">
          <button type="button" class="md-filled-button" :class="{ 'is-loading-action': syncBusy }" :disabled="editorBusy || syncBusy || dirty" @click="synchronize">
            {{ syncBusy ? t('正在同步…') : t('立即同步') }}
          </button>
        </div>
      </div>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, shallowRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useSyncStore } from '../stores/sync.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useI18n } from '../composables/useI18n.ts';
import { toast } from '../services/toast.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSwitch from './MdSwitch.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SettingsSliderCard from './SettingsSliderCard.vue';
import WebDavBrowser from './WebDavBrowser.vue';
import { needsWebDavHttpApproval, normalizeWebDavUrl, WebDavError } from '../services/webdav.ts';
import { WebDavBooksClient } from '../services/webdavBooks.ts';
import { bytesToBase64, canUseNativeBridge } from '../services/nativeRuntime.ts';

const REMOTE_CACHE_STOPS = [64, 128, 256, 512, 1024, 2048, 4096] as const;

const sync = useSyncStore();
const shelf = useShelfStore();
const reader = useReaderStore();
const editorOpen = ref(false);
const editingExistingConnection = ref(false);
const connectionResult = shallowRef<true | WebDavError | null>(null);
const checkingConnection = ref(false);
let connectionCheckId = 0;
let connectionClient: WebDavBooksClient | null = null;
const { t, locale } = useI18n();
const connectionErrorLabel = computed(() => {
  const error = connectionResult.value;
  if (!error || error === true) return '';
  const message = t(error.message);
  return error.status === undefined ? message : t('{0}（HTTP {1}）', { 0: message, 1: error.status });
});
const draft = reactive({ url: '', username: '', password: '', enabled: false, autoSync: false, syncRemoteBooks: false });
const nativeConnection = canUseNativeBridge();
const allowHttp = ref(false);
const certificate = shallowRef<File | null>();
const certificateInput = shallowRef<HTMLInputElement | null>(null);
const draftUrl = computed(() => {
  try { return normalizeWebDavUrl(draft.url, true); } catch { return ''; }
});
const showHttpApproval = computed(() => nativeConnection && needsWebDavHttpApproval(draftUrl.value));
const showCertificate = computed(() => nativeConnection && draftUrl.value.startsWith('https:'));
const hasSavedCertificate = computed(() => certificate.value === undefined && sync.trust.hasCertificate
  && draftUrl.value === sync.config.url && draft.username === sync.config.username);
const INVALID_CERTIFICATE = '证书无效，请选择 PEM 或 DER 格式的证书文件（最大 16 KiB）';
const passwordVisible = ref(false);
const edited = ref(false);
const saving = ref(false);
const performingSync = ref(false);
const clearingRemoteCache = ref(false);
const remoteCacheUsedBytes = ref(0);
const remoteNotice = ref('');
const localError = ref('');
const remoteShelfCount = computed(() => shelf.library.filter(book => book.remote && book.remoteShelf).length);
const remoteCacheBudgetMb = computed(() => sync.remoteCacheBudgetMb ?? 256);

function formatCacheBudget(mb: number) {
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${mb} MB`;
}

function formatCacheBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 10) return `${mb.toFixed(0)} MB`;
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const remoteCacheBudgetText = computed(() => formatCacheBudget(remoteCacheBudgetMb.value));
const remoteCacheUsedText = computed(() => formatCacheBytes(remoteCacheUsedBytes.value));
const remoteCacheBudgetIndex = computed(() => {
  const current = remoteCacheBudgetMb.value;
  let bestIndex = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < REMOTE_CACHE_STOPS.length; i++) {
    const distance = Math.abs(REMOTE_CACHE_STOPS[i] - current);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
});

let remoteCacheUsageRequest = 0;
async function refreshRemoteCacheUsage() {
  if (!sync.estimateRemoteCacheBytes) return;
  const request = ++remoteCacheUsageRequest;
  let bytes: number;
  try {
    bytes = await sync.estimateRemoteCacheBytes();
  } catch {
    bytes = 0;
  }
  if (request === remoteCacheUsageRequest) remoteCacheUsedBytes.value = bytes;
}

function setRemoteCacheBudget(mb: number) {
  sync.setRemoteCacheBudget?.(mb);
  void refreshRemoteCacheUsage();
}

function setRemoteCacheBudgetIndex(value: number | string) {
  const next = Number(value);
  if (!Number.isFinite(next)) return;
  const index = Math.min(REMOTE_CACHE_STOPS.length - 1, Math.max(0, Math.round(next)));
  setRemoteCacheBudget(REMOTE_CACHE_STOPS[index]);
}

function stepRemoteCacheBudget(delta: number) {
  const current = remoteCacheBudgetMb.value;
  const higher = REMOTE_CACHE_STOPS.findIndex(stop => stop > current);
  if (delta > 0) {
    if (higher >= 0) setRemoteCacheBudgetIndex(higher);
    return;
  }
  const lower = REMOTE_CACHE_STOPS.findIndex(stop => stop >= current) - 1;
  if (lower >= 0) setRemoteCacheBudgetIndex(lower);
}

async function clearRemoteCache() {
  if (clearingRemoteCache.value || !sync.clearRemoteCache) return;
  clearingRemoteCache.value = true;
  try {
    await sync.clearRemoteCache();
    remoteCacheUsageRequest++;
    remoteCacheUsedBytes.value = 0;
    remoteNotice.value = t('云端缓存已清空');
  } catch {
    remoteNotice.value = t('清空失败，请重试');
  } finally {
    clearingRemoteCache.value = false;
  }
}
const editorBusy = computed(() => saving.value);
const remoteBusy = computed(() => sync.remoteSyncStatus === 'syncing');
const syncBusy = computed(() => performingSync.value || sync.status === 'syncing');
const preferencesBusy = computed(() => editorBusy.value || syncBusy.value || editorOpen.value);
const displayError = computed(() => localError.value || sync.error);
const dirty = computed(() => draft.url !== sync.config.url || draft.username !== sync.config.username
  || draft.password !== sync.password || draft.enabled !== sync.enabled || draft.autoSync !== sync.autoSync
  || draft.syncRemoteBooks !== sync.syncRemoteBooks || allowHttp.value !== sync.trust.allowHttp || certificate.value !== undefined);
const statusLabel = computed(() => {
  if (syncBusy.value) {
    const progress = sync.syncPhase;
    switch (progress?.phase) {
      case 'checking': return t('正在检查本机作品 {0}/{1}…', { 0: progress.checked, 1: progress.total });
      case 'reading': return t('正在读取远端同步文档…');
      case 'applying': return t('正在应用同步记录…');
      case 'uploading': return t('正在上传同步文档…');
      case 'refreshing': return t('正在刷新本机书架…');
      default: return t('正在同步…');
    }
  }
  if (displayError.value) return t('同步需要处理');
  return sync.enabled ? t('同步已启用') : t('同步已关闭');
});
const lastSyncLabel = computed(() => sync.lastSyncAt
  ? t('上次同步：{0}', { 0: new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(sync.lastSyncAt)) })
  : t('尚未同步'));

function hydrate() {
  Object.assign(draft, sync.config, { password: sync.password, enabled: sync.enabled, autoSync: sync.autoSync, syncRemoteBooks: sync.syncRemoteBooks });
  allowHttp.value = sync.trust.allowHttp;
  certificate.value = undefined;
}

watch(() => [draftUrl.value, draft.username], () => {
  const sameConnection = draftUrl.value === sync.config.url && draft.username === sync.config.username;
  allowHttp.value = sameConnection && sync.trust.allowHttp;
  certificate.value = undefined;
}, { flush: 'sync' });

watch(() => [sync.config.url, sync.config.username, sync.password, sync.enabled, sync.autoSync, sync.syncRemoteBooks, sync.trust], () => {
  if (!edited.value && !editorOpen.value) hydrate();
}, { immediate: true });

function openEditor() {
  hydrate();
  edited.value = false;
  localError.value = '';
  passwordVisible.value = false;
  editingExistingConnection.value = !!sync.config.url;
  editorOpen.value = true;
}
function finishEditor() {
  hydrate();
  edited.value = false;
  passwordVisible.value = false;
  editingExistingConnection.value = false;
}
async function savePreferences() {
  if (preferencesBusy.value) { hydrate(); return; }
  saving.value = true;
  try {
    await sync.saveConfig({ ...sync.config, password: sync.password, enabled: draft.enabled, autoSync: draft.autoSync, syncRemoteBooks: draft.syncRemoteBooks });
    if (!sync.error) localError.value = '';
  } catch (error) {
    hydrate();
    const message = sync.error || (error instanceof Error ? error.message : '同步操作失败，请重试。');
    localError.value = sync.error ? '' : message;
    toast.error(t(message), { id: 'webdav-prefs-error' });
  } finally {
    saving.value = false;
  }
}
async function refreshRemoteLibrary() {
  if (editorBusy.value || remoteBusy.value || dirty.value) return;
  remoteNotice.value = '';
  try {
    await sync.syncRemoteLibrary({ source: 'manual' });
  } catch {
    // 错误已写入 sync.remoteSyncError 并通过全局 Toast 提示
  }
}
async function restoreHiddenRemote() {
  if (editorBusy.value || remoteBusy.value || dirty.value) return;
  shelf.restoreHiddenRemoteBooks();
  await refreshRemoteLibrary();
}
function cancelConnectionCheck() {
  connectionCheckId++;
  connectionClient?.close();
  connectionClient = null;
  checkingConnection.value = false;
  connectionResult.value = null;
}
watch(() => [sync.config.url, sync.config.username, sync.password, sync.trust], (_config, _previous, onCleanup) => {
  remoteNotice.value = '';
  cancelConnectionCheck();
  onCleanup(cancelConnectionCheck);
  if (sync.config.url) {
    void checkConnection();
    void refreshRemoteCacheUsage();
  }
}, { immediate: true });
watch(() => reader.currentBook?.remote, (remote, wasRemote) => {
  if (wasRemote && !remote) void refreshRemoteCacheUsage();
});
function edit() {
  edited.value = true;
  localError.value = '';
}

function selectCertificate(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  edit();
  if (!file.size || file.size > 16 * 1024) {
    localError.value = INVALID_CERTIFICATE;
    return;
  }
  certificate.value = file;
}

function removeCertificate() {
  certificate.value = sync.trust.hasCertificate && draftUrl.value === sync.config.url && draft.username === sync.config.username
    ? null : undefined;
  edit();
}

function revealField(event: FocusEvent) {
  const input = event.target as HTMLInputElement | null;
  if (!input || !window.matchMedia('(max-width: 899px)').matches) return;
  const body = input.closest<HTMLElement>('.md-mobile-sheet-body');
  if (!body || body.scrollHeight <= body.clientHeight) return;
  const field = input.closest<HTMLElement>('.sync-field') || input;
  const bodyRect = body.getBoundingClientRect();
  const fieldRect = field.getBoundingClientRect();
  const topInset = parseFloat(getComputedStyle(body).paddingTop) || 0;
  const pad = 12;
  if (fieldRect.top < bodyRect.top + topInset + pad) {
    body.scrollTop -= bodyRect.top + topInset + pad - fieldRect.top;
  } else if (fieldRect.bottom > bodyRect.bottom - pad) {
    body.scrollTop += fieldRect.bottom - (bodyRect.bottom - pad);
  }
}

async function save() {
  if (editorBusy.value || !draft.url.trim()) return;
  saving.value = true;
  edited.value = true;
  localError.value = '';
  try {
    const certificateData = certificate.value ? bytesToBase64(await certificate.value.arrayBuffer()) : certificate.value;
    if (certificate.value && !certificateData) throw new Error(INVALID_CERTIFICATE);
    await sync.saveConfig({ ...draft }, { allowHttp: allowHttp.value, certificate: certificateData });
    if (!sync.error) editorOpen.value = false;
  } catch (error) {
    localError.value = sync.error ? '' : error instanceof Error ? error.message : '同步操作失败，请重试。';
  } finally {
    saving.value = false;
  }
}

async function checkConnection() {
  cancelConnectionCheck();
  const id = connectionCheckId;
  checkingConnection.value = true;
  let client: WebDavBooksClient | null = null;
  try {
    client = new WebDavBooksClient({ ...sync.config, password: sync.password });
    connectionClient = client;
    await client.list();
    if (id !== connectionCheckId) return;
    connectionResult.value = true;
  } catch (error) {
    if (id !== connectionCheckId) return;
    connectionResult.value = error instanceof WebDavError ? error : new WebDavError('NETWORK', 'WebDAV 连接检测失败，请重试');
  } finally {
    client?.close();
    if (id === connectionCheckId) {
      checkingConnection.value = false;
      connectionClient = null;
    }
  }
}
function recheckConnection() {
  if (checkingConnection.value || editorBusy.value || !sync.config.url) return;
  void checkConnection();
}

async function synchronize() {
  if (editorBusy.value || syncBusy.value || dirty.value || !sync.enabled || !sync.config.url) return;
  performingSync.value = true;
  localError.value = '';
  try {
    await sync.syncNow({ source: 'manual' });
  } catch (error) {
    localError.value = sync.error ? '' : error instanceof Error ? error.message : '同步操作失败，请重试。';
  } finally {
    performingSync.value = false;
  }
}

async function disconnect() {
  if (editorBusy.value) return;
  saving.value = true;
  edited.value = true;
  localError.value = '';
  try {
    await sync.clearConfig();
    if (!sync.error) {
      editorOpen.value = false;
    }
  } catch (error) {
    localError.value = sync.error ? '' : error instanceof Error ? error.message : '同步操作失败，请重试。';
  } finally {
    saving.value = false;
  }
}
</script>

<style scoped>
.connection-card { display: flex; align-items: center; gap: 16px; padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px); }
.connection-card > .md3-icon { width: 24px; height: 24px; font-size: 24px; color: var(--md-on-surface-variant); }
.connection-copy { display: grid; gap: 4px; flex: 1; min-width: 0; }
.connection-copy strong { font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.connection-copy > span { font-size: var(--settings-detail-row-desc-size, 12px); color: var(--md-on-surface-variant); }
.connection-error { color: var(--md-error); font-size: 13px; overflow-wrap: anywhere; }
.connection-status-btn { display: inline-flex; align-items: center; justify-self: start; min-height: 44px; padding: 0; border: 0; background: transparent; color: var(--md-on-surface-variant); font: inherit; font-size: 13px; cursor: pointer; }
.connection-status-btn:hover:not(:disabled) { color: var(--md-on-surface); }
.connection-status-btn:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 2px; }
.connection-status-btn:disabled { cursor: default; opacity: 0.72; }
.connection-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--md-outline); margin-right: 6px; }
.connection-dot.is-connected { background: var(--md-primary); }
.connection-dot.is-failed { background: var(--md-error); }
.connection-delete { color: var(--md-error); }
.connection-delete.md-text-button { min-height: 40px; }
.remote-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; flex-shrink: 0; }
.remote-library-card { overflow: hidden; }
.remote-cache-usage {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.remote-cache-clear { min-height: 32px; padding: 0 10px; font-size: 12px; }
.sync-form .sync-group { margin-bottom: 0; }
.sync-form .sync-group > h2 { display: none; }

.sync-settings { min-width: 0; }
.sync-group { min-width: 0; margin-bottom: var(--settings-detail-group-gap, 24px); }
.sync-group > :is(.sync-card, .settings-slider-card) + :is(.sync-card, .settings-slider-card) { margin-top: var(--settings-detail-stack-gap, 12px); }
.sync-group > h2 { display: flex; align-items: center; gap: 3px; margin: 0 16px 10px; color: var(--md-on-surface-variant); font-size: var(--settings-detail-section-title-size, 13.5px); font-weight: 600; }
.sync-group-icon { margin-inline-end: 3px; color: var(--md-on-surface-variant); }
.sync-card { min-width: 0; border-radius: var(--settings-detail-card-radius, 20px); background: var(--md-surface); color: var(--md-on-surface); }
.sync-fields { overflow: hidden; padding: 0; border-radius: 20px; }
.sync-trust { margin-top: 14px; border-radius: 20px; }
.sync-trust-warning { margin: 0; padding: 0 16px 12px; color: var(--md-on-surface-variant); font-size: 12px; }
.sync-trust > :deep(.md-switch-row) { min-height: 48px; padding: 4px 16px; font-size: 13px; font-weight: 500; }
.sync-trust > :deep(.md-switch-row .md-switch-track) { width: 44px; height: 26px; }
.sync-trust > :deep(.md-switch-row .md-switch-thumb) {
  left: 3px;
  width: 20px;
  height: 20px;
  transform: translate3d(calc(18px * var(--switch-progress)), -50%, 0);
}
.sync-certificate { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 52px; padding: 8px 12px 8px 16px; }
.sync-certificate-copy { display: grid; flex: 1; min-width: 0; font-size: 13px; }
.sync-certificate-copy b { font-weight: 500; }
.sync-certificate-copy span { overflow-wrap: anywhere; color: var(--md-on-surface-variant); font-size: 12px; }
.sync-certificate .md-tonal-button { min-height: 36px; padding: 0 14px; font-size: 12px; }
.sync-field {
  position: relative;
  display: grid;
  grid-template-columns: minmax(48px, 21%) minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  min-width: 0;
  min-height: 48px;
  padding: 2px 16px;
  transition: background-color var(--md-duration-short) var(--md-ease-emphasized);
}
.sync-field + .sync-field::before {
  content: '';
  position: absolute;
  top: 0;
  right: 16px;
  left: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}
.sync-field:focus-within {
  background: color-mix(in oklab, var(--md-primary) 7%, var(--md-surface));
}
html[data-surface-material="frosted"] .sync-field:focus-within {
  background: color-mix(in oklab, var(--md-primary) 9%, transparent);
}
.sync-field > label {
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
  transition: color var(--md-duration-short) var(--md-ease-emphasized);
}
.sync-field:focus-within > label { color: var(--md-primary); }
.sync-input-wrap {
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
}
.sync-input-wrap.has-trailing { gap: 4px; }
.sync-input-wrap input {
  box-sizing: border-box;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 44px;
  padding: 8px 0;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font: inherit;
  font-size: 13px;
  font-weight: 450;
  text-align: left;
  caret-color: var(--md-primary);
}
.sync-input-wrap input.is-url {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 13px;
}
.sync-input-wrap input:focus,
.sync-input-wrap input:focus-visible {
  outline: none;
}
.sync-input-wrap input::placeholder { color: color-mix(in oklab, var(--md-on-surface-variant) 55%, transparent); opacity: 1; }
.sync-input-wrap input:disabled { opacity: 0.38; }
.sync-password-toggle { display: grid; place-items: center; flex: none; width: 38px; height: 38px; margin-right: -8px; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--md-on-surface-variant); cursor: pointer; }
.sync-password-toggle:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 1px; }
.sync-password-toggle:disabled { opacity: .38; cursor: default; }
.sync-password-toggle :deep(.md3-icon) { width: 19px; height: 19px; font-size: 19px; }
.sync-note { margin: 0; color: var(--md-on-surface-variant); font-size: 12px; font-weight: 400; line-height: 1.7; overflow-wrap: anywhere; }
.sync-note, .sync-pending { font-variant-numeric: tabular-nums; }
.sync-options > :deep(.md-switch-row) { min-height: var(--settings-detail-row-min-height, 52px); padding: var(--settings-detail-row-padding-y, 10px) var(--settings-detail-row-padding-x, 18px); }
.sync-options > :deep(.md-switch-row + .md-switch-row) { border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent); }
.sync-switch-copy { display: grid; gap: 4px; }
.sync-switch-copy b { font-size: var(--settings-detail-row-title-size, 14px); font-weight: 500; }
.sync-status { padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px); }
.sync-status-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px 16px; }
.sync-status-heading strong { display: block; margin-bottom: 4px; font-size: var(--settings-detail-row-title-size, 14px); font-weight: 600; }
.sync-pending { padding: 6px 12px; border-radius: 999px; color: var(--md-on-secondary-container); background: var(--md-secondary-container); font-size: 11px; }
.sync-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin: 20px 0; }
.sync-stats div { min-width: 0; }
.sync-stats dt { color: var(--md-on-surface-variant); font-size: 11px; line-height: 1.7; }
.sync-stats dd { margin: 6px 0 0; font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.sync-feedback { display: flex; align-items: flex-start; gap: 10px; margin: 14px 0 0; padding: 12px 14px; border-radius: 14px; background: var(--md-surface-high); color: var(--md-on-surface); font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.sync-feedback > .md3-icon { flex: none; margin-top: 1px; }
.sync-feedback.is-error { color: var(--md-on-error-container); background: var(--md-error-container); }
.sync-sheet-feedback { padding: 14px 16px; border-radius: 20px; }
html[data-surface-material="frosted"] .sync-sheet-feedback.is-error {
  background: color-mix(in oklab, var(--md-error-container) 78%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-error) 22%, transparent);
}
.sync-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
.sync-actions > button { min-height: var(--settings-detail-action-height, 40px); }
.sync-settings button.is-loading-action,
.sync-settings button.is-loading-action:disabled {
  opacity: 0.78;
  cursor: progress;
  transition: opacity 160ms ease;
}
@media (max-width: 899px) {
  .sync-fields,
  .sync-trust,
  .sync-sheet-feedback { border-radius: 18px; }
  .sync-trust { margin-top: 12px; }
  .sync-field { grid-template-columns: minmax(48px, 18%) minmax(0, 1fr); gap: 8px; min-height: 48px; padding: 2px 14px; }
  .sync-field + .sync-field::before { right: 14px; left: 14px; }
  .sync-input-wrap,
  .sync-input-wrap input { min-height: 44px; }
  .sync-input-wrap input { font-size: 16px; scroll-margin-block: 16px; }
  .sync-input-wrap input.is-url { font-size: 16px; }
}
@container settings (max-width: 599px) {
  .sync-stats { gap: 12px; }
  .sync-actions > button { flex: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .sync-field, .sync-field > label, .sync-settings button.is-loading-action { transition: none; }
}
</style>
