<template>
  <section v-if="onedrive.supported" class="sync-group" aria-labelledby="onedrive-section-title">
    <h2 id="onedrive-section-title">
      <MdIcon name="cloud" :size="16" class="sync-group-icon" />
      {{ t('OneDrive') }}
      <MdInfoHint :label="t('OneDrive')">
        <p>{{ t('使用 Microsoft 账号登录即可只读浏览并在线阅读你的 OneDrive 书籍。') }}</p>
        <p>{{ t('个人版账号可额外授权应用空间以同步阅读进度、收藏与合集。') }}</p>
      </MdInfoHint>
    </h2>

    <div class="sync-card onedrive-connection-card">
      <div class="connection-card">
        <img
          v-if="showAccountAvatar"
          :src="onedrive.accountAvatar || undefined"
          class="onedrive-avatar onedrive-card-avatar"
          alt=""
          @error="avatarLoadFailed = true"
        />
        <MdIcon v-else name="cloud" />
        <div class="connection-copy">
          <strong>{{ accountLabel }}</strong>
          <div v-if="onedrive.authorized">
            <button
              type="button"
              class="connection-status-btn"
              :disabled="onedrive.connectionState === 'checking' || busy"
              @click="recheckConnection"
            >
              {{ t('连通性') }}：<span
                class="connection-dot"
                :class="{
                  'is-connected': onedrive.connectionState === 'connected' && !onedrive.tokenInvalid,
                  'is-failed': onedrive.tokenInvalid || onedrive.connectionState === 'error'
                }"
              ></span>{{ statusText }}
            </button>
          </div>
          <span v-else-if="onedrive.hasBuiltin">{{ t('已内置公共客户端，点击即可登录') }}</span>
          <span v-else-if="onedrive.configured">{{ t('已配置 Client ID，待登录授权') }}</span>
          <span v-else>{{ t('请绑定 OneDrive') }}</span>
        </div>

        <div v-if="!onedrive.authorized && onedrive.hasBuiltin" class="onedrive-card-quick-actions">
          <MdIconButton
            type="button"
            class="onedrive-advanced-btn"
            :disabled="busy"
            :aria-label="t('高级设置')"
            @click="openEditor"
          >
            <MdIcon name="tune" :size="18" />
          </MdIconButton>
          <button
            type="button"
            class="md-filled-button onedrive-oneclick-btn"
            :class="{ 'is-loading-action': busy }"
            :aria-busy="busy"
            :disabled="busy"
            @click="connectBuiltin"
          >
            <MdStableLabel
              :label="oneClickLabel"
              :candidates="[t('登录 Microsoft')]"
              :loading="busy"
              :loading-candidates="[t('授权中'), t('连接中')]"
            />
          </button>
        </div>
        <button
          v-else
          type="button"
          class="md-tonal-button"
          aria-haspopup="dialog"
          aria-controls="onedrive-config-sheet"
          :aria-expanded="editorOpen"
          :disabled="busy"
          @click="openEditor"
        >
          <MdStableLabel
            :label="t(onedrive.configured || onedrive.authorized ? '编辑' : '绑定')"
            :candidates="[t('编辑'), t('绑定')]"
          />
        </button>
      </div>
    </div>

    <div v-if="onedrive.authorized" class="sync-card onedrive-options">
      <MdSwitch
        v-model="prefsSyncRemote"
        :disabled="busy || onedrive.tokenInvalid"
        @update:model-value="savePrefs"
      >
        <span class="sync-switch-copy">
          <b>{{ t('自动同步远程书籍到书架') }}</b>
        </span>
      </MdSwitch>
      <MdSwitch
        v-model="prefsOrganizeFolders"
        :disabled="busy || onedrive.tokenInvalid"
        @update:model-value="savePrefs"
      >
        <span class="sync-switch-copy">
          <b>{{ t('按远程目录创建合集') }}</b>
        </span>
      </MdSwitch>
      <MdSegmentedRow
        class="sync-mode-row"
        label="进度与合集同步"
        :model-value="onedrive.isBusinessAccount ? 'off' : onedrive.metadataSyncMode"
        :options="METADATA_SYNC_MODE_OPTIONS"
        :disabled="busy || onedrive.tokenInvalid || onedrive.isBusinessAccount"
        @update:model-value="setMetadataSyncMode"
      />
      <div v-if="onedrive.isBusinessAccount" class="onedrive-scope-notice is-info">
        <span>{{ t('工作/学校账号不支持独立应用空间同步，请改用个人版 OneDrive、Google Drive 或 WebDAV') }}</span>
      </div>
      <div v-else-if="showAppFolderReauthNotice" class="onedrive-scope-notice">
        <span>{{ t('开启同步需要补充 OneDrive 应用空间权限，请重新授权') }}</span>
        <button
          type="button"
          class="md-tonal-button onedrive-reauth-btn"
          :disabled="saving || onedrive.oauthPending"
          @click="startAppFolderUpgrade"
        >
          <MdStableLabel
            :label="t(onedrive.oauthPending ? '授权中' : '补充应用空间权限')"
            :candidates="[t('授权中'), t('补充应用空间权限')]"
          />
        </button>
      </div>
    </div>

    <div
      v-if="onedrive.authorized && onedrive.syncEnabled && !onedrive.isBusinessAccount"
      class="sync-card sync-status"
      aria-live="polite"
    >
      <div class="sync-status-heading">
        <div>
          <strong>{{ syncStatusLabel }}</strong>
          <p class="sync-note">{{ syncLastLabel }}</p>
        </div>
        <span v-if="onedrive.pendingCount > 0" class="sync-pending">{{ t('待同步 {0} 项', { 0: onedrive.pendingCount }) }}</span>
      </div>
      <dl class="sync-stats">
        <div><dt>{{ t('已识别作品') }}</dt><dd>{{ onedrive.matchedCount }}</dd></div>
        <div><dt>{{ t('待识别作品') }}</dt><dd>{{ onedrive.unmatchedCount }}</dd></div>
        <div><dt>{{ t('仅远端有记录') }}</dt><dd>{{ onedrive.remoteOnlyCount }}</dd></div>
      </dl>
      <div class="sync-actions">
        <button
          type="button"
          class="md-filled-button"
          :class="{ 'is-loading-action': syncBusy }"
          :aria-busy="syncBusy"
          :disabled="busy || syncBusy || onedrive.tokenInvalid || onedrive.needsAppFolderReauth"
          @click="synchronizeMetadata"
        >
          <MdStableLabel
            :label="syncBusy ? t('同步中') : t('立即同步')"
            :candidates="[t('立即同步')]"
            :loading="syncBusy"
            :loading-candidates="[t('同步中')]"
          />
        </button>
      </div>
    </div>

    <div v-if="onedrive.authorized" class="sync-card remote-library-card">
      <div class="connection-card onedrive-library-row">
        <div class="connection-copy">
          <strong>{{ t('书架已同步 {0} 本云端作品', { 0: onedriveShelfCount }) }}</strong>
          <span v-if="onedrive.remoteSyncStatus === 'syncing'">{{ t('正在扫描 OneDrive') }}</span>
          <span v-else-if="onedrive.tokenInvalid">{{ t('授权已失效，请重新登录') }}</span>
          <span v-else>{{ t('书籍根目录：{0}', { 0: rootFolderDisplay }) }}</span>
        </div>
        <div class="remote-card-actions">
          <button
            v-if="shelf.hiddenOneDriveCount > 0"
            type="button"
            class="md-text-button"
            :disabled="busy || remoteBusy || onedrive.tokenInvalid"
            @click="restoreHidden"
          >
            {{ t('恢复已隐藏') }}
          </button>
          <button
            type="button"
            class="md-text-button"
            :disabled="busy || onedrive.tokenInvalid"
            @click="openBrowser"
          >
            {{ t('浏览目录') }}
          </button>
          <button
            type="button"
            class="md-tonal-button"
            :class="{ 'is-loading-action': remoteBusy }"
            :aria-busy="remoteBusy"
            :disabled="busy || remoteBusy || onedrive.tokenInvalid"
            @click="refreshLibrary"
          >
            <MdStableLabel
              :label="t(remoteBusy ? '刷新中' : '刷新远程书目')"
              :candidates="[t('刷新远程书目')]"
              :loading="remoteBusy"
              :loading-candidates="[t('刷新中')]"
            />
          </button>
        </div>
      </div>
    </div>

    <MobileBottomSheet
      :open="editorOpen"
      desktop-side
      tall
      :title="t('OneDrive 配置')"
      title-id="onedrive-config-title"
      panel-id="onedrive-config-sheet"
      :busy="busy"
      @close="editorOpen = false"
      @cancel="editorOpen = false"
      @closed="finishEditor"
    >
      <div class="onedrive-form">
        <section class="sync-group">
          <div v-if="onedrive.hasBuiltin && !onedrive.authorized" class="sync-card onedrive-builtin-card">
            <div class="onedrive-auth-copy">
              <b>{{ t('使用内置公共客户端') }}</b>
              <span>{{ t('已内置公共客户端，点击即可登录') }}</span>
            </div>
            <button
              type="button"
              class="md-filled-button onedrive-oneclick-btn"
              :disabled="busy"
              @click="connectBuiltin"
            >
              <MdStableLabel
                :label="oneClickLabel"
                :candidates="[t('登录 Microsoft'), t('授权中'), t('连接中')]"
              />
            </button>
          </div>

          <template v-if="onedrive.authorized">
            <div class="sync-card onedrive-account-card">
              <div class="onedrive-account-row">
                <div class="onedrive-account-identity">
                  <img
                    v-if="showAccountAvatar"
                    :src="onedrive.accountAvatar || undefined"
                    class="onedrive-avatar onedrive-drawer-avatar"
                    alt=""
                    @error="avatarLoadFailed = true"
                  />
                  <span v-else class="onedrive-avatar-fallback" aria-hidden="true">{{ accountInitial }}</span>
                  <div class="onedrive-auth-copy">
                    <div class="onedrive-account-heading">
                      <b>{{ onedrive.tokenInvalid ? t('授权已失效') : accountPrimaryName }}</b>
                      <span v-if="driveTypeBadgeLabel" class="onedrive-drive-badge">{{ driveTypeBadgeLabel }}</span>
                    </div>
                    <MdFadeText v-if="onedrive.tokenInvalid && (onedrive.accountName || onedrive.accountEmail)" class="onedrive-acct-email">{{ onedrive.accountName || onedrive.accountEmail }}</MdFadeText>
                    <MdFadeText v-else-if="accountSecondaryEmail" class="onedrive-acct-email">{{ accountSecondaryEmail }}</MdFadeText>
                  </div>
                </div>
                <div class="onedrive-auth-actions">
                  <button
                    v-if="onedrive.oauthPending"
                    type="button"
                    class="md-text-button"
                    @click="cancelLogin"
                  >
                    {{ t('取消') }}
                  </button>
                  <button
                    type="button"
                    class="md-tonal-button"
                    :disabled="saving"
                    @click="startLogin()"
                  >
                    <MdStableLabel
                      :label="t(onedrive.oauthPending ? '授权中' : '重新登录')"
                      :candidates="[t('授权中'), t('重新登录')]"
                    />
                  </button>
                </div>
              </div>
              <div v-if="onedrive.storageUsage !== null" class="onedrive-quota-section">
                <div class="onedrive-quota-meta">
                  <span>{{ t('云盘空间') }}</span>
                  <span>{{ storageQuotaText }}</span>
                </div>
                <div
                  v-if="onedrive.storageLimit && onedrive.storageLimit > 0"
                  class="onedrive-quota-track"
                  role="progressbar"
                  :aria-label="t('云盘空间')"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="Math.round(storageQuotaPercent)"
                >
                  <div
                    class="onedrive-quota-fill"
                    :class="{ 'is-high': storageQuotaPercent >= 90 }"
                    :style="{ width: `${storageQuotaPercent}%` }"
                  ></div>
                </div>
              </div>
            </div>

            <div v-if="!onedrive.tokenInvalid" class="sync-card onedrive-root-card">
              <div class="onedrive-auth-copy">
                <b>{{ t('书籍根目录') }}</b>
                <span>{{ rootFolderDisplay }}</span>
              </div>
              <div class="onedrive-auth-actions">
                <button
                  v-if="onedrive.rootFolderId"
                  type="button"
                  class="md-text-button"
                  :disabled="busy"
                  @click="resetRootFolder"
                >
                  {{ t('恢复我的文件') }}
                </button>
                <button type="button" class="md-tonal-button" :disabled="busy" @click="openFolderPicker">
                  {{ t('选择目录') }}
                </button>
              </div>
            </div>

            <div class="onedrive-toggle-row">
              <button
                type="button"
                class="md-text-button onedrive-toggle-btn"
                :disabled="busy"
                @click="showCustomClient = !showCustomClient"
              >
                <MdStableLabel
                  :label="t(showCustomClient ? '收起自定义 Client ID' : '高级：自定义 Client ID')"
                  :candidates="[t('收起自定义 Client ID'), t('高级：自定义 Client ID')]"
                />
              </button>
            </div>
          </template>

          <div v-else-if="onedrive.hasBuiltin" class="onedrive-toggle-row">
            <button
              type="button"
              class="md-text-button onedrive-toggle-btn"
              :disabled="busy"
              @click="showCustomClient = !showCustomClient"
            >
              <MdStableLabel
                :label="t(showCustomClient ? '收起自定义 Client ID' : '高级：自定义 Client ID')"
                :candidates="[t('收起自定义 Client ID'), t('高级：自定义 Client ID')]"
              />
            </button>
          </div>

          <template v-if="showClientForm">
            <div class="md-mobile-sheet-card md-sheet-card-stack onedrive-client-fields">
              <SheetFieldRow
                id="onedrive-client-id"
                v-model="draftClientId"
                :label="t('Client ID')"
                type="text"
                autocomplete="off"
                autocapitalize="off"
                :spellcheck="false"
                placeholder="00000000-0000-0000-0000-000000000000"
                maxlength="128"
                monospace
                :disabled="busy"
              />
            </div>
            <div class="sync-card onedrive-hint-card">
              <p>{{ t('在 Microsoft Entra ID 创建应用注册，重定向 URI 设为 http://127.0.0.1/callback') }}</p>
              <p>{{ t('开启「允许公共客户端流」并授予 Microsoft Graph 的 Files.Read 权限') }}</p>
              <p>{{ t('个人版如需同步进度与合集，会在开启时按需申请 Files.ReadWrite.AppFolder') }}</p>
              <div v-if="onedrive.configured && onedrive.clientIdHint && !onedrive.usingBuiltin" class="onedrive-hint-saved">
                <span>{{ t('当前已保存：{0}', { 0: onedrive.clientIdHint }) }}</span>
              </div>
            </div>
            <div class="sync-card onedrive-auth-card">
              <div class="onedrive-auth-copy">
                <b>{{ t('Microsoft 账号授权') }}</b>
                <span>{{ t('仅支持全球版 Microsoft 账号登录') }}</span>
              </div>
              <div class="onedrive-auth-actions">
                <button
                  v-if="onedrive.oauthPending"
                  type="button"
                  class="md-text-button"
                  @click="cancelLogin"
                >
                  {{ t('取消') }}
                </button>
                <button
                  type="button"
                  :class="!onedrive.authorized && !onedrive.hasBuiltin ? 'md-filled-button' : 'md-tonal-button'"
                  :disabled="saving || (!onedrive.configured && !draftClientId.trim())"
                  @click="startLogin()"
                >
                  <MdStableLabel
                    :label="t(onedrive.oauthPending ? '授权中' : '登录 Microsoft')"
                    :candidates="[t('授权中'), t('登录 Microsoft')]"
                  />
                </button>
              </div>
            </div>
          </template>
        </section>
      </div>

      <template v-if="onedrive.configured || onedrive.authorized || showClientForm" #footer>
        <div class="md-sheet-icon-actions">
          <MdTooltip v-if="onedrive.configured || onedrive.authorized" :label="t('退出登录 / 解除绑定')" placement="top">
            <MdIconButton
              type="button"
              class="md-sheet-icon-action is-danger"
              :disabled="busy"
              :aria-label="t('退出登录 / 解除绑定')"
              @click="disconnect"
            >
              <MdIcon name="delete" :size="19" />
            </MdIconButton>
          </MdTooltip>
          <MdTooltip v-if="showClientForm" :label="t('保存设置')" placement="top">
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
      v-if="onedrive.authorized && browseAdapter"
      :open="browserOpen"
      :adapter="browseAdapter"
      panel-id="onedrive-browser-sheet"
      :title="t('OneDrive')"
      :disabled="busy || onedrive.tokenInvalid"
      :organize-folders="onedrive.organizeRemoteFolders"
      @close="browserOpen = false"
      @opened-book="browserOpen = false"
    />

    <RemoteBrowser
      v-if="onedrive.authorized && pickerAdapter"
      :open="pickerOpen"
      :adapter="pickerAdapter"
      mode="pick-folder"
      panel-id="onedrive-folder-picker-sheet"
      :title="t('选择书籍根目录')"
      :disabled="busy || onedrive.tokenInvalid"
      @close="pickerOpen = false"
      @select-folder="onFolderPicked"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useOneDriveStore } from '../stores/onedrive.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import {
  createOneDriveBrowserAdapter,
  parseOneDriveBrowserKey
} from '../services/remoteBrowserAdapter.ts';
import { remoteBookProviderFromId } from '../services/remoteBookSource.ts';
import { toast } from '../services/toast.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSegmentedRow from './MdSegmentedRow.vue';
import MdStableLabel from './MdStableLabel.vue';
import MdSwitch from './MdSwitch.vue';
import MdTooltip from './MdTooltip.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import RemoteBrowser from './RemoteBrowser.vue';
import SheetFieldRow from './SheetFieldRow.vue';
import MdFadeText from './MdFadeText.vue';

type MetadataSyncMode = 'off' | 'manual' | 'auto';
const METADATA_SYNC_MODE_OPTIONS = [
  { value: 'off', label: '停用' },
  { value: 'manual', label: '手动' },
  { value: 'auto', label: '自动' }
] as const;

const emit = defineEmits<{
  (e: 'onedrive-active-change', active: boolean): void;
  (e: 'cache-changed'): void;
}>();

const { t, locale } = useI18n();
const onedrive = useOneDriveStore();
const shelf = useShelfStore();
const reader = useReaderStore();

const editorOpen = ref(false);
const browserOpen = ref(false);
const pickerOpen = ref(false);
const showCustomClient = ref(false);
const saving = ref(false);
const avatarLoadFailed = ref(false);
const draftClientId = ref('');
const prefsSyncRemote = ref(false);
const prefsOrganizeFolders = ref(true);
const wantsMetadataSync = ref(false);

const busy = computed(() => saving.value || onedrive.oauthPending);
const remoteBusy = computed(() => onedrive.remoteSyncStatus === 'syncing');
const syncBusy = computed(() => onedrive.syncStatus === 'syncing');
const showClientForm = computed(() => (!onedrive.authorized && !onedrive.hasBuiltin) || showCustomClient.value);
const showAppFolderReauthNotice = computed(() => (
  onedrive.authorized
  && !onedrive.isBusinessAccount
  && (onedrive.needsAppFolderReauth || onedrive.syncErrorCode === 'APPFOLDER_SCOPE_REQUIRED')
  && (onedrive.syncEnabled || wantsMetadataSync.value)
));
const syncStatusLabel = computed(() => {
  if (syncBusy.value) {
    const progress = onedrive.syncPhase;
    switch (progress?.phase) {
      case 'checking': return t('正在检查本机作品 {0}/{1}', { 0: progress.checked, 1: progress.total });
      case 'reading': return t('正在读取远端同步文档');
      case 'applying': return t('正在应用同步记录');
      case 'uploading': return t('正在上传同步文档');
      case 'refreshing': return t('正在刷新本机书架');
      default: return t('正在同步');
    }
  }
  if (onedrive.syncError) return t('同步需要处理');
  return onedrive.syncEnabled ? t('同步已启用') : t('同步已关闭');
});
const syncLastLabel = computed(() => (
  onedrive.lastSyncAt
    ? t('上次同步：{0}', { 0: new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(onedrive.lastSyncAt)) })
    : t('尚未同步')
));
const showAccountAvatar = computed(() => (
  onedrive.authorized && Boolean(onedrive.accountAvatar) && !avatarLoadFailed.value
));
const accountInitial = computed(() => (
  ((onedrive.accountName || onedrive.accountEmail || 'M').trim().charAt(0) || 'M').toUpperCase()
));
const accountPrimaryName = computed(() => onedrive.accountName || onedrive.accountEmail || t('已连接账号'));
const accountSecondaryEmail = computed(() => (
  onedrive.accountEmail && onedrive.accountEmail !== onedrive.accountName ? onedrive.accountEmail : ''
));
const driveTypeBadgeLabel = computed(() => {
  const kind = onedrive.driveType?.toLowerCase();
  if (!kind) return '';
  if (kind === 'business') return t('工作或学校');
  if (kind === 'personal') return t('个人版');
  return '';
});
const storageQuotaPercent = computed(() => {
  if (!onedrive.storageLimit || onedrive.storageLimit <= 0 || onedrive.storageUsage === null) return 0;
  return Math.min(100, Math.max(0, (onedrive.storageUsage / onedrive.storageLimit) * 100));
});
const storageQuotaText = computed(() => {
  if (onedrive.storageUsage === null) return '';
  const used = formatStorageBytes(onedrive.storageUsage);
  if (onedrive.storageLimit && onedrive.storageLimit > 0) {
    return `${used} / ${formatStorageBytes(onedrive.storageLimit)}`;
  }
  return t('已用 {0}', { 0: used });
});

function formatStorageBytes(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  const formatted = unit === 0 ? `${Math.round(value)}` : value.toFixed(1).replace(/\.0$/, '');
  return `${formatted} ${units[unit]}`;
}

const onedriveShelfCount = computed(() => (
  shelf.library.filter(book => book.remote && book.remoteShelf && remoteBookProviderFromId(book.id) === 'onedrive').length
));
const accountLabel = computed(() => {
  if (!onedrive.authorized) return 'OneDrive';
  return onedrive.accountName || onedrive.accountEmail || 'OneDrive';
});
const oneClickLabel = computed(() => {
  if (onedrive.oauthPending) return t('授权中');
  if (saving.value) return t('连接中');
  return t('登录 Microsoft');
});
const rootFolderDisplay = computed(() => {
  if (!onedrive.rootFolderId) return t('我的文件');
  if (onedrive.rootFolderId === 'shared') return t('与我共享');
  return onedrive.rootFolderName || onedrive.rootFolderId;
});
const statusText = computed(() => {
  if (onedrive.connectionState === 'checking') return t('正在检测');
  if (onedrive.tokenInvalid) return t('授权已失效');
  if (onedrive.connectionState === 'connected') return t('已连接');
  if (onedrive.connectionState === 'error') return t('连接失败');
  return t('未检测');
});

const browseAdapter = computed(() => {
  if (!onedrive.authorized || !onedrive.accountId) return null;
  const rootLabel = !onedrive.rootFolderId
    ? '我的文件'
    : onedrive.rootFolderId === 'shared'
      ? '与我共享'
      : (onedrive.rootFolderName || onedrive.rootFolderId);
  return createOneDriveBrowserAdapter({
    accountId: onedrive.accountId,
    driveId: onedrive.driveId || '',
    rootFolderId: onedrive.rootFolderId || 'root',
    rootFolderDriveId: onedrive.rootFolderDriveId,
    rootLabel,
    defaultTitle: 'OneDrive'
  });
});

const pickerAdapter = computed(() => {
  if (!onedrive.authorized || !onedrive.accountId) return null;
  return createOneDriveBrowserAdapter({
    accountId: onedrive.accountId,
    driveId: onedrive.driveId || '',
    rootFolderId: 'root',
    rootFolderDriveId: null,
    rootLabel: '我的文件',
    defaultTitle: '选择书籍根目录'
  });
});

watch(() => onedrive.accountAvatar, () => {
  avatarLoadFailed.value = false;
});

watch(() => onedrive.authorized, (active, wasActive) => {
  emit('onedrive-active-change', active);
  if (active && !wasActive) {
    if (editorOpen.value) editorOpen.value = false;
    emit('cache-changed');
  }
}, { immediate: true });

watch(() => onedrive.hasAppFolderScope, hasScope => {
  if (hasScope) wantsMetadataSync.value = false;
});

watch(() => [onedrive.syncRemoteBooks, onedrive.organizeRemoteFolders], () => {
  prefsSyncRemote.value = onedrive.syncRemoteBooks;
  prefsOrganizeFolders.value = onedrive.organizeRemoteFolders;
}, { immediate: true });

watch(() => reader.currentBook?.remote, (remote, wasRemote) => {
  if (wasRemote && !remote) emit('cache-changed');
});

onMounted(async () => {
  await onedrive.initialize();
  if (onedrive.authorized && !onedrive.tokenInvalid && onedrive.connectionState === 'idle') {
    void onedrive.checkConnection().catch(() => {});
  }
});

function openEditor() {
  draftClientId.value = '';
  showCustomClient.value = onedrive.configured && !onedrive.usingBuiltin && !onedrive.authorized;
  editorOpen.value = true;
}

function finishEditor() {
  draftClientId.value = '';
  showCustomClient.value = false;
}

async function connectBuiltin() {
  if (busy.value) return;
  saving.value = true;
  try {
    await onedrive.connectBuiltin();
    if (onedrive.authorized) {
      editorOpen.value = false;
      toast.success(t('OneDrive 已连接'), { id: 'onedrive-auth' });
      emit('cache-changed');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Microsoft 授权失败';
    if (!/取消/.test(message)) {
      toast.error(t(message), { id: 'onedrive-auth-error' });
    }
  } finally {
    saving.value = false;
  }
}

async function saveClient() {
  const clientId = draftClientId.value.trim();
  if (!clientId || saving.value) return;
  saving.value = true;
  try {
    await onedrive.saveClientConfig(clientId);
    toast.success(t('已保存 Microsoft Client ID'), { id: 'onedrive-config-ok' });
    draftClientId.value = '';
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '保存配置失败'), { id: 'onedrive-config-error' });
  } finally {
    saving.value = false;
  }
}

async function startLogin(options?: { requestAppFolder?: boolean }) {
  if (onedrive.oauthPending) return;
  try {
    if (draftClientId.value.trim()) {
      await onedrive.saveClientConfig(draftClientId.value.trim());
      draftClientId.value = '';
    }
    await onedrive.startOAuth(options);
    if (onedrive.authorized) {
      editorOpen.value = false;
      toast.success(t('OneDrive 已连接'), { id: 'onedrive-auth' });
      emit('cache-changed');
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Microsoft 授权失败';
    if (!/取消/.test(message)) {
      toast.error(t(message), { id: 'onedrive-auth-error' });
    }
  }
}

function startAppFolderUpgrade() {
  void startLogin({ requestAppFolder: true });
}

async function cancelLogin() {
  await onedrive.cancelOAuth();
}

async function recheckConnection() {
  if (onedrive.connectionState === 'checking' || busy.value) return;
  try {
    await onedrive.checkConnection();
    toast.dismiss('onedrive-connection-error');
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : 'OneDrive 连接检测失败'), { id: 'onedrive-connection-error' });
  }
}

function savePrefs() {
  onedrive.setPreferences({
    syncRemoteBooks: prefsSyncRemote.value,
    organizeRemoteFolders: prefsOrganizeFolders.value
  });
}

function setMetadataSyncMode(value: string | number) {
  if (busy.value || onedrive.tokenInvalid || onedrive.isBusinessAccount) return;
  const mode = String(value) as MetadataSyncMode;
  if (mode !== 'off' && mode !== 'manual' && mode !== 'auto') return;
  if (mode === 'off') {
    wantsMetadataSync.value = false;
  } else if (onedrive.needsAppFolderReauth) {
    wantsMetadataSync.value = true;
  }
  void onedrive.setMetadataSyncMode(mode);
}

async function synchronizeMetadata() {
  if (busy.value || syncBusy.value || onedrive.tokenInvalid || onedrive.needsAppFolderReauth) return;
  try {
    await onedrive.synchronizeMetadata({ interactive: true });
  } catch {
    // 错误已通过 Store 与 Toast 提示
  }
}

function openBrowser() {
  if (busy.value || onedrive.tokenInvalid) return;
  browserOpen.value = true;
}

function openFolderPicker() {
  if (busy.value || onedrive.tokenInvalid) return;
  pickerOpen.value = true;
}

async function onFolderPicked(payload: { id: string; name: string }) {
  pickerOpen.value = false;
  saving.value = true;
  try {
    const parsed = parseOneDriveBrowserKey(payload.id);
    const isDefault = !parsed.itemId || parsed.itemId === 'root';
    const isSharedRoot = parsed.itemId === 'shared';
    await onedrive.setRootFolder(
      isDefault ? null : parsed.itemId,
      isDefault ? null : (isSharedRoot ? '与我共享' : payload.name),
      isDefault || isSharedRoot ? null : parsed.driveId
    );
    toast.success(t('已更新书籍根目录'), { id: 'onedrive-root' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '更新根目录失败'), { id: 'onedrive-root-error' });
  } finally {
    saving.value = false;
  }
}

async function resetRootFolder() {
  saving.value = true;
  try {
    await onedrive.setRootFolder(null, null, null);
    toast.success(t('已恢复为我的文件'), { id: 'onedrive-root' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '更新根目录失败'), { id: 'onedrive-root-error' });
  } finally {
    saving.value = false;
  }
}

async function refreshLibrary() {
  if (busy.value || remoteBusy.value || onedrive.tokenInvalid) return;
  try {
    await onedrive.refreshRemoteLibrary();
  } catch {
    // 错误已通过 Store 与 Toast 提示
  }
}

async function restoreHidden() {
  if (busy.value || remoteBusy.value || onedrive.tokenInvalid) return;
  shelf.restoreHiddenRemoteBooks('onedrive');
  await refreshLibrary();
}

async function disconnect() {
  if (busy.value) return;
  saving.value = true;
  try {
    await onedrive.disconnect();
    wantsMetadataSync.value = false;
    browserOpen.value = false;
    pickerOpen.value = false;
    editorOpen.value = false;
    emit('cache-changed');
    toast.success(t('已解绑 OneDrive'), { id: 'onedrive-auth' });
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '解绑失败，请重试'), { id: 'onedrive-config-error' });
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
.onedrive-card-quick-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }
.onedrive-advanced-btn { width: 36px; height: 36px; color: var(--md-on-surface-variant); }
.onedrive-oneclick-btn { flex-shrink: 0; }
.sync-group { min-width: 0; margin-bottom: var(--settings-detail-group-gap, 24px); }
.sync-group > h2 { display: flex; align-items: center; gap: 3px; margin: 0 16px 10px; color: var(--md-on-surface-variant); font-size: var(--settings-detail-section-title-size, 13.5px); font-weight: 600; }
.sync-group-icon { margin-inline-end: 3px; color: var(--md-on-surface-variant); }
.sync-card { min-width: 0; border-radius: var(--settings-detail-card-radius, 20px); background: var(--md-surface); color: var(--md-on-surface); }
.sync-group > .sync-card + .sync-card { margin-top: var(--settings-detail-stack-gap, 12px); }
.onedrive-options > :deep(.md-switch-row),
.onedrive-options > :deep(.sync-mode-row) {
  min-height: var(--settings-detail-row-min-height, 52px);
  padding: var(--settings-detail-row-padding-y, 10px) var(--settings-detail-row-padding-x, 18px);
}
.onedrive-options > :deep(.md-switch-row + .md-switch-row),
.onedrive-options > :deep(.md-switch-row + .sync-mode-row) {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}
.sync-mode-row {
  --md-segmented-bg: var(--md-surface-low);
}
.sync-mode-row :deep(.md-segmented-row-label) {
  font-size: var(--settings-detail-row-title-size, 14px);
  font-weight: 500;
}
.sync-mode-row :deep(.md-segmented-row-control) {
  min-inline-size: min(192px, 100%);
}
.sync-mode-row :deep(.md-segmented-option) {
  min-height: 34px;
  padding: 4px 12px;
  font-size: 13px;
}
.sync-mode-row :deep(button.md-segmented-option::after) {
  inset: -5px 0;
}

/* 窄屏下保持「标签 + 胶囊控件」同一行：控件按内容自适应并收紧内边距，
   空间不足时仅让左侧标签自身换行，控件不再被整行折到下一行 */
@media (max-width: 899px) {
  .sync-mode-row {
    flex-wrap: nowrap;
  }
  .sync-mode-row :deep(.md-segmented-row-label) {
    flex: 1 1 auto;
  }
  .sync-mode-row :deep(.md-segmented-row-control) {
    flex: none;
    min-inline-size: 0;
  }
  .sync-mode-row :deep(.md-segmented-option) {
    padding: 4px 10px;
  }
}
.onedrive-scope-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px var(--settings-detail-row-padding-x, 18px);
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  background: color-mix(in oklab, var(--md-error-container) 35%, transparent);
  color: var(--md-on-surface);
  font-size: 12px;
  line-height: 1.5;
}
.onedrive-scope-notice.is-info {
  background: color-mix(in oklab, var(--md-secondary-container) 55%, transparent);
  color: var(--md-on-secondary-container);
}
.onedrive-reauth-btn {
  flex: none;
  min-height: 36px;
  padding: 0 14px;
  font-size: 12px;
}
.sync-status { padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px); }
.sync-status-heading { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: flex-start; gap: 12px 16px; }
.sync-status-heading strong { display: block; margin-bottom: 4px; font-size: var(--settings-detail-row-title-size, 14px); font-weight: 600; }
.sync-note { margin: 0; color: var(--md-on-surface-variant); font-size: 12px; font-weight: 400; line-height: 1.7; overflow-wrap: anywhere; }
.sync-note, .sync-pending { font-variant-numeric: tabular-nums; }
.sync-pending { padding: 6px 12px; border-radius: 999px; color: var(--md-on-secondary-container); background: var(--md-secondary-container); font-size: 11px; }
.sync-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; margin: 20px 0; }
.sync-stats div { min-width: 0; }
.sync-stats dt { color: var(--md-on-surface-variant); font-size: 11px; line-height: 1.7; }
.sync-stats dd { margin: 6px 0 0; font-size: 22px; font-weight: 600; font-variant-numeric: tabular-nums; }
.sync-actions { display: flex; flex-wrap: wrap; gap: 12px; margin-top: 20px; }
.sync-actions > button { min-height: var(--settings-detail-action-height, 40px); }
@container settings (max-width: 599px) {
  .sync-stats { gap: 12px; }
  .sync-actions > button { flex: 1; }
}
.sync-switch-copy { display: grid; gap: 4px; }
.sync-switch-copy b { font-size: var(--settings-detail-row-title-size, 14px); font-weight: 500; }
.remote-card-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; flex-shrink: 0; }
.remote-library-card { overflow: hidden; }
/* 窄屏下「远程书籍」卡片改为上下结构：文案占满整行，按钮区落到下方避免挤压标题；
   按钮收紧横向内边距与列间距，让「恢复已隐藏」「浏览目录」「刷新远程书目」尽量同排放下；
   文字按钮用负外边距抵消自身内边距使文字对齐文案左边缘（胶囊底色仍留在卡片内边距内），
   主按钮「刷新远程书目」靠右，确实放不下时才自然换行 */
@media (max-width: 899px) {
  .remote-library-card .connection-card {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }
  .remote-library-card .remote-card-actions {
    width: 100%;
    flex-shrink: 1;
    justify-content: flex-start;
    column-gap: 12px;
    row-gap: 8px;
  }
  .remote-library-card .remote-card-actions > .md-text-button {
    padding-inline: 8px;
    margin-inline-start: -8px;
  }
  .remote-library-card .remote-card-actions .md-tonal-button {
    margin-inline-start: auto;
    padding-inline: 8px;
  }
}
.onedrive-form .sync-group { margin-bottom: 0; }
.onedrive-builtin-card,
.onedrive-auth-card,
.onedrive-root-card {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  padding: 14px 16px;
}
.onedrive-account-card {
  display: grid;
  gap: 12px;
  margin-bottom: 12px;
  padding: 14px 16px;
}
.onedrive-account-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.onedrive-account-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.onedrive-account-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.onedrive-drive-badge {
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.4;
}
.onedrive-avatar {
  flex: none;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  background: var(--md-secondary-container);
}
.onedrive-card-avatar {
  width: 36px;
  height: 36px;
}
.onedrive-drawer-avatar {
  width: 40px;
  height: 40px;
}
.onedrive-avatar-fallback {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 13px;
  font-weight: 700;
}
.onedrive-acct-email {
  min-width: 0;
}
.onedrive-quota-section {
  display: grid;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
}
.onedrive-quota-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}
.onedrive-quota-track {
  height: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  overflow: hidden;
}
.onedrive-quota-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 240ms ease;
}
.onedrive-quota-fill.is-high {
  background: var(--md-error);
}
.onedrive-toggle-row {
  display: flex;
  justify-content: flex-start;
  margin-top: 4px;
}
.onedrive-toggle-btn {
  padding-inline: 8px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}
.onedrive-client-fields {
  margin-top: 10px;
  margin-bottom: 12px;
}
.onedrive-hint-card {
  display: grid;
  gap: 6px;
  margin-bottom: 12px;
  padding: 12px 16px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.5;
}
.onedrive-hint-card p {
  margin: 0;
}
.onedrive-hint-saved {
  padding-top: 4px;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--md-on-surface-variant);
}
.onedrive-auth-copy {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}
.onedrive-auth-copy b {
  font-size: 13px;
  font-weight: 600;
}
.onedrive-auth-copy span {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}
.onedrive-auth-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
button.is-loading-action,
button.is-loading-action:disabled {
  opacity: 0.78;
  cursor: progress;
  transition: opacity 160ms ease;
}
@media (prefers-reduced-motion: reduce) {
  button.is-loading-action,
  .onedrive-quota-fill { transition: none; }
}
</style>
