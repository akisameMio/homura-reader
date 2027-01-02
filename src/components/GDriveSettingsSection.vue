<template>
  <section v-if="gdrive.supported" class="sync-group" aria-labelledby="gdrive-section-title">
    <h2 id="gdrive-section-title">
      <MdIcon name="cloud" :size="16" class="sync-group-icon" />
      {{ t('Google Drive') }}
      <MdInfoHint :label="t('Google Drive')">
        <p>{{ t('使用 Google 账号登录即可只读浏览并在线阅读你的云端书籍。') }}</p>
        <p>{{ t('每人仅能访问自己登录的账号，互不共享云盘内容。') }}</p>
      </MdInfoHint>
    </h2>

    <div class="sync-card gdrive-connection-card">
      <div class="connection-card">
        <img
          v-if="showAccountAvatar"
          :src="gdrive.accountAvatar"
          class="gdrive-avatar gdrive-card-avatar"
          alt=""
          @error="avatarLoadFailed = true"
        />
        <MdIcon v-else name="cloud" />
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
            :aria-busy="busy"
            :disabled="busy"
            @click="connectBuiltin"
          >
            <MdStableLabel
              :label="oneClickLabel"
              :candidates="[t('一键连接'), t('登录 Google')]"
              :loading="busy"
              :loading-candidates="[t('连接中'), t('登录 Google'), t('授权中')]"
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
      <MdSegmentedRow
        class="sync-mode-row"
        label="进度与合集同步"
        :model-value="gdrive.metadataSyncMode"
        :options="METADATA_SYNC_MODE_OPTIONS"
        :disabled="busy || gdrive.tokenInvalid"
        @update:model-value="setMetadataSyncMode"
      />
      <div v-if="showScopeReauthNotice" class="gdrive-scope-notice">
        <span>{{ t('开启同步需要补充 Google 应用数据权限，请重新授权') }}</span>
        <button
          type="button"
          class="md-tonal-button gdrive-reauth-btn"
          :disabled="saving || gdrive.oauthPending"
          @click="startLogin"
        >
          <MdStableLabel
            :label="t(gdrive.oauthPending ? '授权中' : '重新授权以启用同步')"
            :candidates="[t('授权中'), t('重新授权以启用同步')]"
          />
        </button>
      </div>
    </div>

    <div v-if="gdrive.authorized && gdrive.syncEnabled" class="sync-card sync-status" aria-live="polite">
      <div class="sync-status-heading">
        <div>
          <strong>{{ syncStatusLabel }}</strong>
          <p class="sync-note">{{ syncLastLabel }}</p>
        </div>
        <span v-if="gdrive.pendingCount > 0" class="sync-pending">{{ t('待同步 {0} 项', { 0: gdrive.pendingCount }) }}</span>
      </div>
      <dl class="sync-stats">
        <div><dt>{{ t('已识别作品') }}</dt><dd>{{ gdrive.matchedCount }}</dd></div>
        <div><dt>{{ t('待识别作品') }}</dt><dd>{{ gdrive.unmatchedCount }}</dd></div>
        <div><dt>{{ t('仅远端有记录') }}</dt><dd>{{ gdrive.remoteOnlyCount }}</dd></div>
      </dl>
      <div class="sync-actions">
        <button
          type="button"
          class="md-filled-button"
          :class="{ 'is-loading-action': syncBusy }"
          :aria-busy="syncBusy"
          :disabled="busy || syncBusy || gdrive.tokenInvalid || gdrive.needsAppdataReauth"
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

    <div v-if="gdrive.authorized" class="sync-card remote-library-card">
      <div class="connection-card gdrive-library-row">
        <div class="connection-copy">
          <strong>{{ t('书架已同步 {0} 本云端作品', { 0: gdriveShelfCount }) }}</strong>
          <span v-if="gdrive.remoteSyncStatus === 'syncing'">{{ t('正在扫描 Google Drive') }}</span>
          <span v-else-if="gdrive.tokenInvalid">{{ t('授权已失效，请重新登录') }}</span>
          <span v-else>{{ t('书籍根目录：{0}', { 0: rootFolderDisplay }) }}</span>
        </div>
        <div class="remote-card-actions">
          <button
            v-if="shelf.hiddenGDriveCount > 0"
            type="button"
            class="md-text-button"
            :disabled="busy || remoteBusy || gdrive.tokenInvalid"
            @click="restoreHidden"
          >
            {{ t('恢复已隐藏') }}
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
            :aria-busy="remoteBusy"
            :disabled="busy || remoteBusy || gdrive.tokenInvalid"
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
                :candidates="[t('一键连接'), t('连接中'), t('登录 Google'), t('授权中')]"
              />
            </button>
          </div>

          <template v-if="gdrive.authorized">
            <div v-if="isServiceAccount" class="sync-card gdrive-sa-card">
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

            <div v-else class="sync-card gdrive-account-card">
              <div class="gdrive-account-row">
                <div class="gdrive-account-identity">
                  <img
                    v-if="showAccountAvatar"
                    :src="gdrive.accountAvatar"
                    class="gdrive-avatar gdrive-drawer-avatar"
                    alt=""
                    @error="avatarLoadFailed = true"
                  />
                  <span v-else class="gdrive-avatar-fallback" aria-hidden="true">{{ accountInitial }}</span>
                  <div class="gdrive-auth-copy">
                    <b>{{ gdrive.tokenInvalid ? t('授权已失效') : accountPrimaryName }}</b>
                    <MdFadeText v-if="gdrive.tokenInvalid && (gdrive.accountName || gdrive.accountEmail)" class="gdrive-acct-email">{{ gdrive.accountName || gdrive.accountEmail }}</MdFadeText>
                    <MdFadeText v-else-if="accountSecondaryEmail" class="gdrive-acct-email">{{ accountSecondaryEmail }}</MdFadeText>
                  </div>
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
                    :disabled="saving"
                    @click="startLogin"
                  >
                    <MdStableLabel
                      :label="t(gdrive.oauthPending ? '授权中' : gdrive.tokenInvalid ? '重新授权' : '更换账号')"
                      :candidates="[t('授权中'), t('重新授权'), t('更换账号')]"
                    />
                  </button>
                </div>
              </div>
              <div v-if="gdrive.storageUsage !== null" class="gdrive-quota-section">
                <div class="gdrive-quota-meta">
                  <span>{{ t('云盘空间') }}</span>
                  <span>{{ storageQuotaText }}</span>
                </div>
                <div
                  v-if="gdrive.storageLimit && gdrive.storageLimit > 0"
                  class="gdrive-quota-track"
                  role="progressbar"
                  :aria-label="t('云盘空间')"
                  aria-valuemin="0"
                  aria-valuemax="100"
                  :aria-valuenow="Math.round(storageQuotaPercent)"
                >
                  <div
                    class="gdrive-quota-fill"
                    :class="{ 'is-high': storageQuotaPercent >= 90 }"
                    :style="{ width: `${storageQuotaPercent}%` }"
                  ></div>
                </div>
              </div>
            </div>

            <div v-if="!gdrive.tokenInvalid" class="sync-card gdrive-root-card">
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

            <div class="gdrive-oauth-toggle-row">
              <button type="button" class="md-text-button gdrive-oauth-toggle-btn" :disabled="busy" @click="showCustomCredentials = !showCustomCredentials">
                <MdStableLabel
                  :label="t(showCustomCredentials ? '收起自定义凭据' : '自定义凭据（高级）')"
                  :candidates="[t('收起自定义凭据'), t('自定义凭据（高级）')]"
                />
              </button>
            </div>
          </template>

          <template v-if="!gdrive.authorized || showCustomCredentials">
            <div class="sync-card gdrive-guide-card">
              <div class="gdrive-guide-head">
                <b class="gdrive-guide-title">{{ t('快速获取 OAuth 桌面客户端 JSON') }}</b>
                <p v-if="gdrive.hasBuiltin" class="gdrive-guide-note">
                  {{ t('内置凭据受 Google 限制累计支持 100 个账号；若提示达上限可按以下步骤导入自己的凭据。') }}
                </p>
                <div class="gdrive-guide-launch">
                  <button
                    type="button"
                    class="md-tonal-button gdrive-guide-launch-btn"
                    :disabled="busy || openingGuide"
                    @click="openBrowserGuide"
                  >
                    <MdIcon name="open_in_new" :size="15" />
                    <MdStableLabel
                      :label="t(openingGuide ? '打开向导中' : '在浏览器打开图文向导')"
                      :candidates="[t('打开向导中'), t('在浏览器打开图文向导')]"
                    />
                  </button>
                </div>
              </div>
              <ol class="gdrive-guide-steps">
                <li class="gdrive-guide-step">
                  <div class="gdrive-step-copy">
                    <strong>1. {{ t('开启 Google Drive API') }}</strong>
                    <span>{{ t('新建或选中项目后启用 Drive API') }}</span>
                  </div>
                  <button type="button" class="md-tonal-button gdrive-link-btn" @click="openGoogleConsole(DRIVE_API_URL)">
                    <span>{{ t('前往') }}</span>
                    <MdIcon name="open_in_new" :size="14" />
                  </button>
                </li>
                <li class="gdrive-guide-step">
                  <div class="gdrive-step-copy">
                    <strong>2. {{ t('配置 OAuth 同意屏幕') }}</strong>
                    <span>{{ t('个人账号选「外部」，添加自己为测试用户或直接发布') }}</span>
                  </div>
                  <button type="button" class="md-tonal-button gdrive-link-btn" @click="openGoogleConsole(OAUTH_AUDIENCE_URL)">
                    <span>{{ t('前往') }}</span>
                    <MdIcon name="open_in_new" :size="14" />
                  </button>
                </li>
                <li class="gdrive-guide-step">
                  <div class="gdrive-step-copy">
                    <strong>3. {{ t('创建桌面应用客户端') }}</strong>
                    <span>{{ t('类型须选「桌面应用」，下载 JSON 后在下方导入或粘贴') }}</span>
                  </div>
                  <button type="button" class="md-tonal-button gdrive-link-btn" @click="openGoogleConsole(OAUTH_CLIENT_URL)">
                    <span>{{ t('前往') }}</span>
                    <MdIcon name="open_in_new" :size="14" />
                  </button>
                </li>
              </ol>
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
                :placeholder="t('粘贴服务账号 JSON 或 client_secret.json 内容')"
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
                  <b>{{ t('Google 账号授权') }}</b>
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
                      :label="t(gdrive.oauthPending ? '授权中' : '登录 Google 授权')"
                      :candidates="[t('授权中'), t('登录 Google 授权')]"
                    />
                  </button>
                </div>
              </div>
            </template>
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
import { useGDriveStore, type MetadataSyncMode } from '../stores/gdrive.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import { createGDriveBrowserAdapter } from '../services/remoteBrowserAdapter.ts';
import { remoteBookProviderFromId } from '../services/remoteBookSource.ts';
import { openReadingUrl } from '../services/external.ts';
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

const DRIVE_API_URL = 'https://console.cloud.google.com/apis/library/drive.googleapis.com';
const OAUTH_AUDIENCE_URL = 'https://console.cloud.google.com/auth/audience';
const OAUTH_CLIENT_URL = 'https://console.cloud.google.com/auth/clients/create';
const METADATA_SYNC_MODE_OPTIONS = [
  { value: 'off', label: '停用' },
  { value: 'manual', label: '手动' },
  { value: 'auto', label: '自动' }
] as const;

const emit = defineEmits<{
  (e: 'gdrive-active-change', active: boolean): void;
  (e: 'cache-changed'): void;
}>();

const { t, locale } = useI18n();
const gdrive = useGDriveStore();
const shelf = useShelfStore();
const reader = useReaderStore();

const editorOpen = ref(false);
const browserOpen = ref(false);
const pickerOpen = ref(false);
const pasteOpen = ref(false);
const pastedJson = ref('');
const showCustomCredentials = ref(false);
const showManualOAuth = ref(false);
const saving = ref(false);
const openingGuide = ref(false);
const avatarLoadFailed = ref(false);
const secretVisible = ref(false);
const draftClientId = ref('');
const draftClientSecret = ref('');
const prefsSyncRemote = ref(false);
const prefsOrganizeFolders = ref(true);
const jsonInputRef = shallowRef<HTMLInputElement | null>(null);

const isServiceAccount = computed(() => gdrive.authMode === 'service_account');
const busy = computed(() => saving.value || gdrive.oauthPending);
const remoteBusy = computed(() => gdrive.remoteSyncStatus === 'syncing');
const syncBusy = computed(() => gdrive.syncStatus === 'syncing');
const showScopeReauthNotice = computed(() => (
  gdrive.syncEnabled && (gdrive.needsAppdataReauth || gdrive.syncErrorCode === 'SCOPE_MISSING')
));
const syncStatusLabel = computed(() => {
  if (syncBusy.value) {
    const progress = gdrive.syncPhase;
    switch (progress?.phase) {
      case 'checking': return t('正在检查本机作品 {0}/{1}', { 0: progress.checked, 1: progress.total });
      case 'reading': return t('正在读取远端同步文档');
      case 'applying': return t('正在应用同步记录');
      case 'uploading': return t('正在上传同步文档');
      case 'refreshing': return t('正在刷新本机书架');
      default: return t('正在同步');
    }
  }
  if (gdrive.syncError) return t('同步需要处理');
  return gdrive.syncEnabled ? t('同步已启用') : t('同步已关闭');
});
const syncLastLabel = computed(() => (
  gdrive.lastSyncAt
    ? t('上次同步：{0}', { 0: new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(gdrive.lastSyncAt)) })
    : t('尚未同步')
));
const showAccountAvatar = computed(() => (
  gdrive.authorized && !isServiceAccount.value && Boolean(gdrive.accountAvatar) && !avatarLoadFailed.value
));
const accountInitial = computed(() => (
  ((gdrive.accountName || gdrive.accountEmail || 'G').trim().charAt(0) || 'G').toUpperCase()
));
const accountPrimaryName = computed(() => gdrive.accountName || gdrive.accountEmail || t('已连接账号'));
const accountSecondaryEmail = computed(() => (
  gdrive.accountEmail && gdrive.accountEmail !== gdrive.accountName ? gdrive.accountEmail : ''
));
const storageQuotaPercent = computed(() => {
  if (!gdrive.storageLimit || gdrive.storageLimit <= 0 || gdrive.storageUsage === null) return 0;
  return Math.min(100, Math.max(0, (gdrive.storageUsage / gdrive.storageLimit) * 100));
});
const storageQuotaText = computed(() => {
  if (gdrive.storageUsage === null) return '';
  const used = formatStorageBytes(gdrive.storageUsage);
  if (gdrive.storageLimit && gdrive.storageLimit > 0) {
    return `${used} / ${formatStorageBytes(gdrive.storageLimit)}`;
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
const gdriveShelfCount = computed(() => (
  shelf.library.filter(book => book.remote && book.remoteShelf && remoteBookProviderFromId(book.id) === 'gdrive').length
));
const accountLabel = computed(() => {
  if (!gdrive.authorized) return 'Google Drive';
  return gdrive.accountName || gdrive.accountEmail || 'Google Drive';
});
const oneClickLabel = computed(() => {
  if (gdrive.builtinMode === 'oauth') {
    return t(gdrive.oauthPending ? '授权中' : '登录 Google');
  }
  return t(saving.value ? '连接中' : '一键连接');
});
const defaultRootLabel = computed(() => (isServiceAccount.value ? '已共享目录' : '我的云端硬盘'));
const rootFolderDisplay = computed(() => (
  !gdrive.rootFolderId ? t(defaultRootLabel.value) : (gdrive.rootFolderName || gdrive.rootFolderId)
));
const statusText = computed(() => {
  if (gdrive.connectionState === 'checking') return t('正在检测');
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
    defaultTitle: 'Google Drive',
    authMode: gdrive.authMode
  });
});

const pickerAdapter = computed(() => {
  if (!gdrive.authorized || !gdrive.accountSub) return null;
  return createGDriveBrowserAdapter({
    accountSub: gdrive.accountSub,
    rootFolderId: gdrive.defaultRootId,
    rootLabel: defaultRootLabel.value,
    defaultTitle: '选择书籍根目录',
    authMode: gdrive.authMode
  });
});

watch(() => gdrive.accountAvatar, () => {
  avatarLoadFailed.value = false;
});

watch(() => gdrive.authorized, (active, wasActive) => {
  emit('gdrive-active-change', active);
  if (active && !wasActive) {
    if (editorOpen.value) {
      if (isServiceAccount.value) {
        showCustomCredentials.value = false;
      } else {
        editorOpen.value = false;
      }
    }
    emit('cache-changed');
  }
}, { immediate: true });

watch(() => [gdrive.configured, gdrive.clientIdHint], ([configured, hint], [prevConfigured, prevHint]) => {
  if (configured && !gdrive.authorized && !isServiceAccount.value && editorOpen.value && (!prevConfigured || hint !== prevHint)) {
    showManualOAuth.value = true;
  }
});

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
  showCustomCredentials.value = false;
  showManualOAuth.value = gdrive.configured && !gdrive.authorized && !isServiceAccount.value;
  editorOpen.value = true;
}

function finishEditor() {
  draftClientId.value = '';
  draftClientSecret.value = '';
  secretVisible.value = false;
  pasteOpen.value = false;
  pastedJson.value = '';
  showCustomCredentials.value = false;
  showManualOAuth.value = false;
}

async function openGoogleConsole(url: string) {
  try {
    await openReadingUrl(url);
  } catch {
    toast.error(t('无法打开浏览器，请手动访问 Google Cloud Console'), { id: 'gdrive-console-link' });
  }
}

async function openBrowserGuide() {
  if (busy.value || openingGuide.value) return;
  openingGuide.value = true;
  try {
    await gdrive.openBrowserGuide();
  } catch (err) {
    toast.error(t(err instanceof Error ? err.message : '无法打开向导页，请稍后重试'), { id: 'gdrive-guide-error' });
  } finally {
    openingGuide.value = false;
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
    showCustomCredentials.value = false;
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

function setMetadataSyncMode(value: string | number) {
  if (busy.value || gdrive.tokenInvalid) return;
  const mode = String(value) as MetadataSyncMode;
  if (mode !== 'off' && mode !== 'manual' && mode !== 'auto') return;
  void gdrive.setMetadataSyncMode(mode);
}

async function synchronizeMetadata() {
  if (busy.value || syncBusy.value || gdrive.tokenInvalid || gdrive.needsAppdataReauth) return;
  try {
    await gdrive.syncNow({ source: 'manual' });
  } catch {
    // 错误已通过 Store 与 Toast 提示
  }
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
.gdrive-options > :deep(.md-switch-row),
.gdrive-options > :deep(.sync-mode-row) {
  min-height: var(--settings-detail-row-min-height, 52px);
  padding: var(--settings-detail-row-padding-y, 10px) var(--settings-detail-row-padding-x, 18px);
}
.gdrive-options > :deep(.md-switch-row + .md-switch-row),
.gdrive-options > :deep(.md-switch-row + .sync-mode-row) {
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
.gdrive-scope-notice {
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
}
.gdrive-reauth-btn {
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
.gdrive-form .sync-group { margin-bottom: 0; }
.gdrive-guide-card {
  display: grid;
  gap: 12px;
  margin-bottom: 14px;
  padding: 14px 16px;
}
.gdrive-guide-head {
  display: grid;
  gap: 4px;
}
.gdrive-guide-title {
  font-size: 13px;
  font-weight: 600;
}
.gdrive-guide-note {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--md-on-surface-variant);
}
.gdrive-guide-launch {
  display: flex;
  margin-top: 6px;
}
.gdrive-guide-launch-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 36px;
  padding: 0 14px;
  font-size: 12.5px;
}
.gdrive-guide-steps {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.gdrive-guide-step {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
}
.gdrive-guide-step:first-child {
  padding-top: 0;
  border-top: 0;
}
.gdrive-step-copy {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.gdrive-step-copy strong {
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface);
}
.gdrive-step-copy span {
  font-size: 12px;
  line-height: 1.45;
  color: var(--md-on-surface-variant);
}
.gdrive-link-btn {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  gap: 5px;
  min-height: 34px;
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
.gdrive-account-card {
  display: grid;
  gap: 12px;
  margin-bottom: 12px;
  padding: 14px 16px;
}
.gdrive-account-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.gdrive-account-identity {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}
.gdrive-avatar {
  flex: none;
  border-radius: 50%;
  object-fit: cover;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  background: var(--md-secondary-container);
}
.gdrive-card-avatar {
  width: 36px;
  height: 36px;
}
.gdrive-drawer-avatar {
  width: 40px;
  height: 40px;
}
.gdrive-avatar-fallback {
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 15px;
  font-weight: 700;
}
.gdrive-acct-email {
  min-width: 0;
}
.gdrive-quota-section {
  display: grid;
  gap: 6px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 60%, transparent);
}
.gdrive-quota-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}
.gdrive-quota-track {
  height: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  overflow: hidden;
}
.gdrive-quota-fill {
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 240ms ease;
}
.gdrive-quota-fill.is-high {
  background: var(--md-error);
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
  button.is-loading-action,
  .gdrive-quota-fill { transition: none; }
}
</style>
