<template>
  <section v-if="gdrive.supported" class="sync-group" aria-labelledby="gdrive-section-title">
    <h2 id="gdrive-section-title">
      <MdIcon name="cloud" :size="16" class="sync-group-icon" />
      {{ t('Google Drive') }}
      <MdInfoHint :label="t('Google Drive')">
        <p>{{ t('推荐导入服务账号 JSON（无需 OAuth 同意屏幕、永不过期），并在 Google Drive 中将书库文件夹共享（查看者）给服务账号邮箱。') }}</p>
        <p>{{ t('也兼容 Google Cloud「桌面应用」OAuth 凭据（drive.readonly 只读权限）。') }}</p>
      </MdInfoHint>
    </h2>

    <div class="sync-card gdrive-connection-card">
      <div class="connection-card">
        <MdIcon name="cloud" />
        <div class="connection-copy">
          <strong>{{ accountLabel }}</strong>
          <div v-if="gdrive.authorized">
            <button
              type="button"
              class="connection-status-btn"
              :disabled="gdrive.connectionState === 'checking' || busy"
              @click="recheckConnection"
            >
              {{ t('连通性') }}：<span
                class="connection-dot"
                :class="{
                  'is-connected': gdrive.connectionState === 'connected' && !gdrive.tokenInvalid,
                  'is-failed': gdrive.tokenInvalid || gdrive.connectionState === 'error'
                }"
              ></span>{{ statusText }}
            </button>
          </div>
          <span v-else-if="gdrive.hasBuiltin">{{ t('已内置凭据，点击即可连接') }}</span>
          <span v-else-if="gdrive.configured">{{ t('已配置客户端，待登录授权') }}</span>
          <span v-else>{{ t('请绑定 Google Drive') }}</span>
        </div>

        <div v-if="!gdrive.authorized && gdrive.hasBuiltin" class="gdrive-card-quick-actions">
          <MdIconButton
            type="button"
            class="gdrive-advanced-btn"
            :disabled="busy"
            :aria-label="t('高级设置')"
            @click="openEditor"
          >
            <MdIcon name="tune" :size="18" />
          </MdIconButton>
          <button
            type="button"
            class="md-filled-button gdrive-oneclick-btn"
            :class="{ 'is-loading-action': busy }"
            :disabled="busy"
            @click="connectBuiltin"
          >
            <MdStableLabel
              :label="oneClickLabel"
              :candidates="[t('一键连接'), t('正在连接…'), t('登录 Google'), t('等待授权…')]"
            />
          </button>
        </div>
        <button
          v-else
          type="button"
          class="md-tonal-button"
          aria-haspopup="dialog"
          aria-controls="gdrive-config-sheet"
          :aria-expanded="editorOpen"
          :disabled="busy"
          @click="openEditor"
        >
          <MdStableLabel
            :label="t(gdrive.configured || gdrive.authorized ? '编辑' : '绑定')"
            :candidates="[t('编辑'), t('绑定')]"
          />
        </button>
      </div>
    </div>

    <div v-if="gdrive.authorized" class="sync-card gdrive-options">
      <MdSwitch
        v-model="prefsSyncRemote"
        :disabled="busy || gdrive.tokenInvalid"
        @update:model-value="savePrefs"
      >
        <span class="sync-switch-copy">
          <b>{{ t('自动同步远程书籍到书架') }}</b>
        </span>
      </MdSwitch>
      <MdSwitch
        v-model="prefsOrganizeFolders"
        :disabled="busy || gdrive.tokenInvalid"
        @update:model-value="savePrefs"
      >
        <span class="sync-switch-copy">
          <b>{{ t('按远程目录创建合集') }}</b>
        </span>
      </MdSwitch>
    </div>

    <div v-if="gdrive.authorized" class="sync-card remote-library-card">
      <div class="connection-card gdrive-library-row">
        <div class="connection-copy">
          <strong>{{ t('书架已同步 {0} 本云端作品', { 0: gdriveShelfCount }) }}</strong>
          <span v-if="gdrive.remoteSyncStatus === 'syncing'">{{ t('正在扫描 Google Drive…') }}</span>
          <span v-else-if="gdrive.tokenInvalid">{{ t('授权已失效，请重新登录') }}</span>
          <span v-else>{{ t('书籍根目录：{0}', { 0: rootFolderDisplay }) }}</span>
        </div>
        <div class="remote-card-actions">
          <button
            v-if="isServiceAccount && gdriveShelfCount === 0 && gdrive.accountEmail"
            type="button"
            class="md-text-button gdrive-inline-copy-btn"
            :disabled="busy"
            @click="copyServiceAccountEmail"
          >
            <MdIcon name="content_copy" :size="15" />
            <span>{{ t('复制邮箱') }}</span>
          </button>
          <button
            v-if="shelf.hiddenGDriveCount > 0"
            type="button"
            class="md-text-button"
            :disabled="busy || remoteBusy || gdrive.tokenInvalid"
            @click="restoreHidden"
          >
            {{ t('恢复已隐藏 ({0})', { 0: shelf.hiddenGDriveCount }) }}
          </button>
          <button
            type="button"
            class="md-text-button"
            :disabled="busy || gdrive.tokenInvalid"
            @click="openBrowser"
          >
            {{ t('浏览目录') }}
          </button>
          <button
            type="button"
            class="md-tonal-button"
            :class="{ 'is-loading-action': remoteBusy }"
            :disabled="busy || remoteBusy || gdrive.tokenInvalid"
            @click="refreshLibrary"
          >
            <MdStableLabel
              :label="t(remoteBusy ? '正在刷新…' : '刷新远程书目')"
              :candidates="[t('正在刷新…'), t('刷新远程书目')]"
            />
          </button>
        </div>
      </div>
    </div>

    <MobileBottomSheet
      :open="editorOpen"
      desktop-side
      tall
      :title="t('Google Drive 配置')"
      title-id="gdrive-config-title"
      panel-id="gdrive-config-sheet"
      :busy="busy"
      @close="editorOpen = false"
      @cancel="editorOpen = false"
      @closed="finishEditor"
    >
      <div class="gdrive-form">
        <section class="sync-group">
          <div v-if="gdrive.hasBuiltin && !gdrive.authorized" class="sync-card gdrive-builtin-card">
            <div class="gdrive-auth-copy">
              <b>{{ t('使用内置凭据') }}</b>
              <span>{{ t('已内置凭据，点击即可连接') }}</span>
            </div>
            <button
              type="button"
              class="md-filled-button gdrive-oneclick-btn"
              :disabled="busy"
              @click="connectBuiltin"
            >
              <MdStableLabel
                :label="oneClickLabel"
                :candidates="[t('一键连接'), t('正在连接…'), t('登录 Google'), t('等待授权…')]"
              />
            </button>
          </div>

          <div v-if="isServiceAccount && gdrive.authorized" class="sync-card gdrive-sa-card">
            <div class="gdrive-auth-copy">
              <b>{{ t('服务账号') }}</b>
              <span class="gdrive-sa-email">{{ gdrive.accountEmail }}</span>
              <small>{{ t('在 Google Drive 中将书库文件夹共享（查看者）给此邮箱即可访问') }}</small>
            </div>
            <div class="gdrive-auth-actions">
              <button
                type="button"
                class="md-tonal-button gdrive-copy-btn"
                :disabled="!gdrive.accountEmail"
                @click="copyServiceAccountEmail"
              >
                <MdIcon name="content_copy" :size="15" />
                <span>{{ t('复制邮箱') }}</span>
              </button>
            </div>
          </div>

          <div v-if="gdrive.authorized && !gdrive.tokenInvalid" class="sync-card gdrive-root-card">
            <div class="gdrive-auth-copy">
              <b>{{ t('书籍根目录') }}</b>
              <span>{{ rootFolderDisplay }}</span>
            </div>
            <div class="gdrive-auth-actions">
              <button
                v-if="gdrive.rootFolderId"
                type="button"
                class="md-text-button"
                :disabled="busy"
                @click="resetRootFolder"
              >
                {{ t('恢复根目录') }}
              </button>
              <button type="button" class="md-tonal-button" :disabled="busy" @click="openFolderPicker">
                {{ t('选择目录') }}
              </button>
            </div>
          </div>

          <div v-if="!gdrive.authorized && !gdrive.hasBuiltin" class="sync-card gdrive-guide-card">
            <b class="gdrive-guide-title">{{ t('快速获取服务账号 JSON') }}</b>
            <div class="gdrive-guide-links">
              <button type="button" class="md-tonal-button gdrive-link-btn" @click="openGoogleConsole(DRIVE_API_URL)">
                <span>1. {{ t('开启 Drive API') }}</span>
                <MdIcon name="open_in_new" :size="14" />
              </button>
              <button type="button" class="md-tonal-button gdrive-link-btn" @click="openGoogleConsole(SERVICE_ACCOUNT_URL)">
                <span>2. {{ t('创建服务账号') }}</span>
                <MdIcon name="open_in_new" :size="14" />
              </button>
            </div>
          </div>

          <div class="gdrive-import-row">
            <input ref="jsonInputRef" type="file" accept=".json,application/json" hidden @change="onImportJson" />
            <button
              type="button"
              :class="!gdrive.authorized && !gdrive.hasBuiltin ? 'md-filled-button' : 'md-tonal-button'"
              class="gdrive-import-btn"
              :disabled="busy"
              @click="jsonInputRef?.click()"
            >
              <MdIcon name="upload_file" :size="16" />
              <span>{{ t('导入 JSON 文件') }}</span>
            </button>
            <button type="button" class="md-text-button" :disabled="busy" @click="pasteOpen = !pasteOpen">
              <MdStableLabel
                :label="t(pasteOpen ? '收起粘贴' : '粘贴 JSON')"
                :candidates="[t('收起粘贴'), t('粘贴 JSON')]"
              />
            </button>
            <span v-if="!isServiceAccount && gdrive.configured && gdrive.clientIdHint" class="gdrive-hint-text">{{ gdrive.clientIdHint }}</span>
          </div>

          <div v-if="pasteOpen" class="sync-card gdrive-paste-card">
            <textarea
              v-model="pastedJson"
              class="gdrive-paste-input"
              rows="5"
              :placeholder="t('粘贴服务账号 JSON 或 client_secret.json 内容…')"
              :aria-label="t('粘贴 JSON')"
              autocapitalize="off"
              autocomplete="off"
              :spellcheck="false"
              :disabled="busy"
            ></textarea>
            <div class="gdrive-paste-actions">
              <button
                type="button"
                class="md-tonal-button"
                :disabled="busy || !pastedJson.trim()"
                @click="onImportPastedJson"
              >
                {{ t('导入粘贴内容') }}
              </button>
            </div>
          </div>

          <div class="gdrive-oauth-toggle-row">
            <button type="button" class="md-text-button gdrive-oauth-toggle-btn" :disabled="busy" @click="showManualOAuth = !showManualOAuth">
              <MdStableLabel
                :label="t(showManualOAuth ? '收起手动填写' : '手动填写 OAuth 凭据')"
                :candidates="[t('收起手动填写'), t('手动填写 OAuth 凭据')]"
              />
            </button>
          </div>

          <template v-if="showManualOAuth">
            <div class="md-mobile-sheet-card md-sheet-card-stack gdrive-oauth-fields">
              <SheetFieldRow
                id="gdrive-client-id"
                v-model="draftClientId"
                :label="t('Client ID')"
                type="text"
                autocomplete="off"
                autocapitalize="off"
                :spellcheck="false"
                placeholder="xxx.apps.googleusercontent.com"
                maxlength="512"
                monospace
                :disabled="busy"
              />
              <SheetFieldRow
                id="gdrive-client-secret"
                v-model="draftClientSecret"
                :label="t('Client Secret')"
                :type="secretVisible ? 'text' : 'password'"
                autocomplete="off"
                :placeholder="gdrive.hasClientSecret ? t('已保存，留空保持不变') : t('可选')"
                maxlength="512"
                :disabled="busy"
              >
                <template #trailing>
                  <MdIconButton
                    type="button"
                    class="sync-password-toggle"
                    :aria-label="secretVisible ? t('隐藏密码') : t('显示密码')"
                    :aria-pressed="secretVisible"
                    :disabled="busy"
                    @click="secretVisible = !secretVisible"
                  >
                    <MdIcon :name="secretVisible ? 'visibility_off' : 'visibility'" />
                  </MdIconButton>
                </template>
              </SheetFieldRow>
            </div>

            <div class="sync-card gdrive-auth-card">
              <div class="gdrive-auth-copy">
                <b>{{ !isServiceAccount && gdrive.authorized ? (gdrive.tokenInvalid ? t('授权已失效') : t('已授权账号')) : t('Google 账号授权') }}</b>
                <span v-if="!isServiceAccount && (gdrive.accountEmail || gdrive.accountName)">{{ gdrive.accountName || gdrive.accountEmail }}</span>
              </div>
              <div class="gdrive-auth-actions">
                <button
                  v-if="gdrive.oauthPending"
                  type="button"
                  class="md-text-button"
                  @click="cancelLogin"
                >
                  {{ t('取消') }}
                </button>
                <button
                  type="button"
                  class="md-tonal-button"
                  :disabled="saving || ((!gdrive.configured || isServiceAccount) && !draftClientId.trim())"
                  @click="startLogin"
                >
                  <MdStableLabel
                    :label="t(gdrive.oauthPending ? '等待授权…' : !isServiceAccount && gdrive.tokenInvalid ? '重新授权' : !isServiceAccount && gdrive.authorized ? '更换账号' : '登录 Google 授权')"
                    :candidates="[t('等待授权…'), t('重新授权'), t('更换账号'), t('登录 Google 授权')]"
                  />
                </button>
              </div>
            </div>
          </template>
        </section>
      </div>

      <template v-if="gdrive.configured || gdrive.authorized || showManualOAuth" #footer>
        <div class="md-sheet-icon-actions">
          <MdTooltip v-if="gdrive.configured || gdrive.authorized" :label="t('删除连接')" placement="top">
            <MdIconButton
              type="button"
              class="md-sheet-icon-action is-danger"
              :disabled="busy"
              :aria-label="t('删除连接')"
              @click="disconnect"
            >
              <MdIcon name="delete" :size="19" />
            </MdIconButton>
          </MdTooltip>
          <MdTooltip v-if="showManualOAuth" :label="t('保存设置')" placement="top">
            <MdIconButton
              type="button"
              class="md-sheet-icon-action is-primary"
              :disabled="busy || !draftClientId.trim()"
              :aria-label="t('保存设置')"
              @click="saveClient"
            >
              <MdIcon name="check" :size="20" />
            </MdIconButton>
          </MdTooltip>
        </div>
      </template>
    </MobileBottomSheet>

    <RemoteBrowser
      v-if="gdrive.authorized && browseAdapter"
      :open="browserOpen"
      :adapter="browseAdapter"
      panel-id="gdrive-browser-sheet"
      :title="t('Google Drive')"
      :disabled="busy || gdrive.tokenInvalid"
      :organize-folders="gdrive.organizeRemoteFolders"
      @close="browserOpen = false"
      @opened-book="browserOpen = false"
    />

    <RemoteBrowser
      v-if="gdrive.authorized && pickerAdapter"
      :open="pickerOpen"
      :adapter="pickerAdapter"
      mode="pick-folder"
      panel-id="gdrive-folder-picker-sheet"
      :title="t('选择书籍根目录')"
      :disabled="busy || gdrive.tokenInvalid"
      @close="pickerOpen = false"
      @select-folder="onFolderPicked"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useGDriveStore } from '../stores/gdrive.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import { createGDriveBrowserAdapter } from '../services/remoteBrowserAdapter.ts';
import { remoteBookProviderFromId } from '../services/remoteBookSource.ts';
import { openReadingUrl } from '../services/external.ts';
import { toast } from '../services/toast.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdStableLabel from './MdStableLabel.vue';
import MdSwitch from './MdSwitch.vue';
import MdTooltip from './MdTooltip.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import RemoteBrowser from './RemoteBrowser.vue';
import SheetFieldRow from './SheetFieldRow.vue';

const DRIVE_API_URL = 'https://console.cloud.google.com/apis/library/drive.googleapis.com';
const SERVICE_ACCOUNT_URL = 'https://console.cloud.google.com/iam-admin/serviceaccounts';

const emit = defineEmits<{
  (e: 'gdrive-active-change', active: boolean): void;
  (e: 'cache-changed'): void;
}>();

const { t } = useI18n();
const gdrive = useGDriveStore();
const shelf = useShelfStore();
const reader = useReaderStore();

const editorOpen = ref(false);
const browserOpen = ref(false);
const pickerOpen = ref(false);
const pasteOpen = ref(false);
const pastedJson = ref('');
const showManualOAuth = ref(false);
const saving = ref(false);
const secretVisible = ref(false);
const draftClientId = ref('');
const draftClientSecret = ref('');
const prefsSyncRemote = ref(false);
const prefsOrganizeFolders = ref(true);
const jsonInputRef = shallowRef<HTMLInputElement | null>(null);

const isServiceAccount = computed(() => gdrive.authMode === 'service_account');
const busy = computed(() => saving.value || gdrive.oauthPending);
const remoteBusy = computed(() => gdrive.remoteSyncStatus === 'syncing');
const gdriveShelfCount = computed(() => (
  shelf.library.filter(book => book.remote && book.remoteShelf && remoteBookProviderFromId(book.id) === 'gdrive').length
));
const accountLabel = computed(() => {
  if (!gdrive.authorized) return 'Google Drive';
  return gdrive.accountName || gdrive.accountEmail || 'Google Drive';
});
const oneClickLabel = computed(() => {
  if (gdrive.builtinMode === 'oauth') {
    return t(gdrive.oauthPending ? '等待授权…' : '登录 Google');
  }
  return t(saving.value ? '正在连接…' : '一键连接');
});
const defaultRootLabel = computed(() => (isServiceAccount.value ? '已共享目录' : '我的云端硬盘'));
const rootFolderDisplay = computed(() => (
  !gdrive.rootFolderId ? t(defaultRootLabel.value) : (gdrive.rootFolderName || gdrive.rootFolderId)
));
const statusText = computed(() => {
  if (gdrive.connectionState === 'checking') return t('正在检测…');
  if (gdrive.tokenInvalid) return t('授权已失效');
  if (gdrive.connectionState === 'connected') return t('已连接');
  if (gdrive.connectionState === 'error') return t('连接失败');
  return t('未检测');
});

const browseAdapter = computed(() => {
  if (!gdrive.authorized || !gdrive.accountSub) return null;
  return createGDriveBrowserAdapter({
    accountSub: gdrive.accountSub,
    rootFolderId: gdrive.effectiveRootId,
    rootLabel: !gdrive.rootFolderId ? defaultRootLabel.value : (gdrive.rootFolderName || gdrive.effectiveRootId),
    defaultTitle: 'Google Drive'
  });
});

const pickerAdapter = computed(() => {
  if (!gdrive.authorized || !gdrive.accountSub) return null;
  return createGDriveBrowserAdapter({
    accountSub: gdrive.accountSub,
    rootFolderId: gdrive.defaultRootId,
    rootLabel: defaultRootLabel.value,
    defaultTitle: '选择书籍根目录'
  });
});

watch(() => gdrive.authorized, active => {
  emit('gdrive-active-change', active);
}, { immediate: true });

watch(() => [gdrive.syncRemoteBooks, gdrive.organizeRemoteFolders], () => {
  prefsSyncRemote.value = gdrive.syncRemoteBooks;
  prefsOrganizeFolders.value = gdrive.organizeRemoteFolders;
}, { immediate: true });

watch(() => reader.currentBook?.remote, (remote, wasRemote) => {
  if (wasRemote && !remote) emit('cache-changed');
});

onMounted(async () => {
  await gdrive.initialize();
  if (gdrive.authorized && !gdrive.tokenInvalid && gdrive.connectionState === 'idle') {
    void gdrive.checkConnection().catch(() => {});
  }
});

function openEditor() {
  draftClientId.value = '';
  draftClientSecret.value = '';
  secretVisible.value = false;
  pasteOpen.value = false;
  pastedJson.value = '';
  showManualOAuth.value = gdrive.configured && !isServiceAccount.value;
  editorOpen.value = true;
}

function finishEditor() {
  draftClientId.value = '';
  draftClientSecret.value = '';
  secretVisible.value = false;
  pasteOpen.value = false;
  pastedJson.value = '';
  showManualOAuth.value = false;
}

async function openGoogleConsole(url: string) {
  try {
    await openReadingUrl(url);
  } catch {
    toast.error(t('无法打开浏览器，请手动访问 Google Cloud Console'), { id: 'gdrive-console-link' });
  }
}

async function connectBuiltin() {
  if (busy.value) return;
  saving.value = true;
  try {
    const status = await gdrive.connectWithBuiltin();
    if (status?.authorized) {
      editorOpen.value = false;
      toast.success(t('Google Drive 已连接'), { id: 'gdrive-auth' });
      emit('cache-changed');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Google 授权失败';
    if (!/取消/.test(message)) {
      toast.error(t(message), { id: 'gdrive-auth-error' });
    }
  } finally {
    saving.value = false;
  }
}

async function importRawJson(raw: string) {
  const status = await gdrive.importClientJson(raw);
  pasteOpen.value = false;
  pastedJson.value = '';
  if (status.authMode === 'service_account') {
    toast.success(t('已导入服务账号，免登录直连已就绪'), { id: 'gdrive-config-ok' });
    emit('cache-changed');
  } else {
    showManualOAuth.value = true;
    toast.success(t('已导入 Google OAuth 配置'), { id: 'gdrive-config-ok' });
  }
}

async function onImportJson(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (file.size > 32 * 1024) {
    toast.error(t('OAuth 客户端配置无效，请检查 Client ID / Secret 或 JSON 文件'), { id: 'gdrive-config-error' });
    return;
  }
  saving.value = true;
  try {
    const raw = await file.text();
    await importRawJson(raw);
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '导入失败，请检查 JSON 文件'), { id: 'gdrive-config-error' });
  } finally {
    saving.value = false;
  }
}

async function onImportPastedJson() {
  const raw = pastedJson.value.trim();
  if (!raw || saving.value) return;
  if (raw.length > 32 * 1024) {
    toast.error(t('OAuth 客户端配置无效，请检查 Client ID / Secret 或 JSON 文件'), { id: 'gdrive-config-error' });
    return;
  }
  saving.value = true;
  try {
    await importRawJson(raw);
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '导入失败，请检查 JSON 文件'), { id: 'gdrive-config-error' });
  } finally {
    saving.value = false;
  }
}

async function copyServiceAccountEmail() {
  const email = gdrive.accountEmail;
  if (!email) return;
  try {
    await navigator.clipboard.writeText(email);
    toast.success(t('已复制服务账号邮箱'), { id: 'gdrive-sa-copy' });
  } catch {
    toast.error(t('复制失败，请手动复制'), { id: 'gdrive-sa-copy' });
  }
}

async function saveClient() {
  if (!draftClientId.value.trim() || saving.value) return;
  saving.value = true;
  try {
    await gdrive.saveClientConfig(draftClientId.value, draftClientSecret.value);
    toast.success(t('已保存 Google OAuth 配置'), { id: 'gdrive-config-ok' });
    draftClientSecret.value = '';
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '保存配置失败'), { id: 'gdrive-config-error' });
  } finally {
    saving.value = false;
  }
}

async function startLogin() {
  if (gdrive.oauthPending) return;
  try {
    if (draftClientId.value.trim()) {
      await gdrive.saveClientConfig(draftClientId.value, draftClientSecret.value);
      draftClientSecret.value = '';
    }
    const status = await gdrive.startOAuthLogin();
    if (status?.authorized) {
      editorOpen.value = false;
      toast.success(t('Google Drive 已连接'), { id: 'gdrive-auth' });
      emit('cache-changed');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Google 授权失败';
    if (!/取消/.test(message)) {
      toast.error(t(message), { id: 'gdrive-auth-error' });
    }
  }
}

async function cancelLogin() {
  await gdrive.cancelOAuthLogin();
}

async function recheckConnection() {
  if (gdrive.connectionState === 'checking' || busy.value) return;
  try {
    await gdrive.checkConnection();
    toast.dismiss('gdrive-connection-error');
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : 'Google Drive 连接检测失败'), { id: 'gdrive-connection-error' });
  }
}

function savePrefs() {
  gdrive.savePreferences({
    syncRemoteBooks: prefsSyncRemote.value,
    organizeRemoteFolders: prefsOrganizeFolders.value
  });
}

function openBrowser() {
  if (busy.value || gdrive.tokenInvalid) return;
  browserOpen.value = true;
}

function openFolderPicker() {
  if (busy.value || gdrive.tokenInvalid) return;
  pickerOpen.value = true;
}

async function onFolderPicked(payload: { id: string; name: string }) {
  pickerOpen.value = false;
  saving.value = true;
  try {
    const isDefault = payload.id === 'root' || payload.id === 'shared';
    await gdrive.setRootFolder(isDefault ? null : payload.id, isDefault ? null : payload.name);
    toast.success(t('已更新书籍根目录'), { id: 'gdrive-root' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '更新根目录失败'), { id: 'gdrive-root-error' });
  } finally {
    saving.value = false;
  }
}

async function resetRootFolder() {
  saving.value = true;
  try {
    await gdrive.setRootFolder(null, null);
    toast.success(t(isServiceAccount.value ? '已恢复为默认根目录' : '已恢复为我的云端硬盘'), { id: 'gdrive-root' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '更新根目录失败'), { id: 'gdrive-root-error' });
  } finally {
    saving.value = false;
  }
}

async function refreshLibrary() {
  if (busy.value || remoteBusy.value || gdrive.tokenInvalid) return;
  try {
    await gdrive.syncRemoteLibrary({ source: 'manual' });
  } catch {
    // 错误已通过 Store 与 Toast 提示
  }
}

async function restoreHidden() {
  if (busy.value || remoteBusy.value || gdrive.tokenInvalid) return;
  shelf.restoreHiddenRemoteBooks('gdrive');
  await refreshLibrary();
}

async function disconnect() {
  if (busy.value) return;
  saving.value = true;
  try {
    await gdrive.disconnect();
    browserOpen.value = false;
    pickerOpen.value = false;
    editorOpen.value = false;
    emit('cache-changed');
    toast.success(t('已解绑 Google Drive'), { id: 'gdrive-auth' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '解绑失败，请重试'), { id: 'gdrive-config-error' });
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
.connection-status-btn { display: inline-flex; align-items: center; justify-self: start; min-height: 44px; padding: 0; border: 0; background: transparent; color: var(--md-on-surface-variant); font: inherit; font-size: 13px; cursor: pointer; }
.connection-status-btn:hover:not(:disabled) { color: var(--md-on-surface); }
.connection-status-btn:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 2px; }
.connection-status-btn:disabled { cursor: default; opacity: 0.72; }
.connection-dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: var(--md-outline); margin-right: 6px; }
.connection-dot.is-connected { background: var(--md-primary); }
.connection-dot.is-failed { background: var(--md-error); }
.gdrive-card-quick-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.gdrive-advanced-btn { width: 36px; height: 36px; color: var(--md-on-surface-variant); }
.gdrive-oneclick-btn { flex-shrink: 0; }
.sync-group { min-width: 0; margin-bottom: var(--settings-detail-group-gap, 24px); }
.sync-group > h2 { display: flex; align-items: center; gap: 3px; margin: 0 16px 10px; color: var(--md-on-surface-variant); font-size: var(--settings-detail-section-title-size, 13.5px); font-weight: 600; }
.sync-group-icon { margin-inline-end: 3px; color: var(--md-on-surface-variant); }
.sync-card { min-width: 0; border-radius: var(--settings-detail-card-radius, 20px); background: var(--md-surface); color: var(--md-on-surface); }
.sync-group > .sync-card + .sync-card { margin-top: var(--settings-detail-stack-gap, 12px); }
.gdrive-options > :deep(.md-switch-row) {
  min-height: var(--settings-detail-row-min-height, 52px);
  padding: var(--settings-detail-row-padding-y, 10px) var(--settings-detail-row-padding-x, 18px);
}
.gdrive-options > :deep(.md-switch-row + .md-switch-row) {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}
.sync-switch-copy { display: grid; gap: 4px; }
.sync-switch-copy b { font-size: var(--settings-detail-row-title-size, 14px); font-weight: 500; }
.remote-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; flex-shrink: 0; }
.gdrive-inline-copy-btn { display: inline-flex; align-items: center; gap: 5px; }
.remote-library-card { overflow: hidden; }
.gdrive-form .sync-group { margin-bottom: 0; }
.gdrive-guide-card {
  display: grid;
  gap: 10px;
  margin-bottom: 14px;
  padding: 14px 16px;
}
.gdrive-guide-title {
  font-size: 13px;
  font-weight: 600;
}
.gdrive-guide-links {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.gdrive-link-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 12px;
  font-size: 12px;
}
.gdrive-import-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
  margin-bottom: 12px;
}
.gdrive-import-btn,
.gdrive-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 14px;
  font-size: 13px;
}
.gdrive-paste-card {
  display: grid;
  gap: 10px;
  margin-bottom: 14px;
  padding: 12px;
}
.gdrive-paste-input {
  width: 100%;
  min-height: 112px;
  padding: 10px 12px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 80%, transparent);
  border-radius: 12px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  font-family: var(--font-mono, monospace);
  font-size: 13px;
  line-height: 1.5;
  resize: vertical;
  outline: none;
}
.gdrive-paste-input:focus-visible {
  border-color: var(--md-primary);
}
.gdrive-paste-actions {
  display: flex;
  justify-content: flex-end;
}
.gdrive-hint-text {
  font-size: 11px;
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, monospace);
}
.gdrive-builtin-card,
.gdrive-sa-card,
.gdrive-auth-card,
.gdrive-root-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  padding: 14px 16px;
}
.gdrive-oauth-toggle-row {
  display: flex;
  justify-content: flex-start;
  margin-top: 4px;
}
.gdrive-oauth-toggle-btn {
  padding-inline: 8px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}
.gdrive-oauth-fields {
  margin-top: 10px;
  margin-bottom: 12px;
}
.gdrive-auth-copy {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.gdrive-auth-copy b {
  font-size: 13px;
  font-weight: 600;
}
.gdrive-auth-copy span,
.gdrive-auth-copy small {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}
.gdrive-sa-email {
  font-family: var(--font-mono, monospace);
  color: var(--md-on-surface) !important;
  user-select: all;
}
.gdrive-auth-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.sync-password-toggle {
  display: grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}
.sync-password-toggle:focus-visible { outline: 2px solid var(--md-primary); outline-offset: 1px; }
.sync-password-toggle:disabled { opacity: 0.38; cursor: default; }
button.is-loading-action,
button.is-loading-action:disabled {
  opacity: 0.78;
  cursor: progress;
  transition: opacity 160ms ease;
}
@media (max-width: 899px) {
  .gdrive-paste-input {
    font-size: 16px;
  }
}
@media (prefers-reduced-motion: reduce) {
  button.is-loading-action { transition: none; }
}
</style>
