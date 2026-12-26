<template>
  <div v-if="hasOverlayTitlebar && !ui.fullscreen" class="window-titlebar-drag-region" data-tauri-drag-region aria-hidden="true"></div>
  <WindowsTitleBar v-if="hasWindowsTitlebar" />

  <!-- 手机底栏挂在阅读器预见式返回的 transform 容器外，避免长书架把 fixed 底栏带出视口 -->
  <div id="homura-mobile-nav-root"
    :inert="readerOpening || !!reader.currentBook || settingsDetailOpen || bookDetailOpen || collectionDetailOpen"></div>
  <TtsFloatingBar :visible="ttsFloatingBarVisible" :in-current-book="ttsFloatingBarInCurrentBook" />
  <TtsAudiobookSheet />

  <div
    class="library-back-layer flex min-h-0"
    :class="{
      'is-under-reader': readerBackLayerActive,
      'has-contained-shelf-scroll': containedShelfScroll,
      'has-contained-settings-scroll': containedSettingsScroll,
      'has-contained-stats-scroll': containedStatsScroll,
      'flex-1': !containedShelfScroll && !containedSettingsScroll && !containedStatsScroll
    }"
    :inert="readerOpening || !!reader.currentBook || bookDetailOpen || collectionDetailOpen"
    @wheel="onLibraryWheel"
  >
    <Transition name="custom-background-fade">
      <div v-if="homeBackground" :key="homeBackground.assetId" class="custom-background" :style="homeBackground.style" aria-hidden="true"></div>
    </Transition>
    <SideNav :active="activeNav" @nav="onRailNav" />

    <div
      class="library-main-column relative isolate flex-1 min-w-0 flex flex-col"
      :class="{ 'is-settings': activeNav === 'settings', 'is-stats': activeNav === 'stats' }"
      :inert="bookDetailOpen || collectionDetailOpen"
      data-app-scroll
      @keydown.esc="onShelfEscape"
    >
      <template v-if="activeNav === 'settings'">
        <div
          ref="settingsScrollRef"
          class="settings-scroll relative isolate flex-1 min-h-0 w-full flex flex-col"
          data-app-scroll
        >
          <SettingsView ref="settingsViewRef" @detail-change="settingsDetailOpen = $event">
            <template #status>
              <ImportStatusBar v-if="isCompact && !isAndroid" @retry="retryFailedImport" />
            </template>
          </SettingsView>
        </div>
        <DesktopScrollbar :target="settingsScrollRef" :disabled="settingsDetailOpen" />
      </template>
      <template v-else-if="activeNav === 'stats'">
        <div
          ref="statsScrollRef"
          class="stats-scroll relative isolate flex-1 min-h-0 w-full flex flex-col"
          data-app-scroll
        >
          <StatsView
            @open="openBookWithTransition"
            @detail="openBookDetail"
            @open-collection="openCollectionDetail"
            @go-shelf="onRailNav('shelf')"
          >
            <template #status>
              <ImportStatusBar v-if="isCompact && !isAndroid" @retry="retryFailedImport" />
            </template>
          </StatsView>
        </div>
        <DesktopScrollbar :target="statsScrollRef" :disabled="bookDetailOpen || collectionDetailOpen" />
      </template>
      <template v-else>
        <LibraryHeader
          ref="libraryHeaderRef"
          :title="headerTitle"
          :renamable="!!activeCollection"
          :selection-visible="!!bookShelfRef"
          :selectable="bookShelfRef?.canSelect"
          :selecting="bookShelfRef?.selecting"
          @rename="renameActiveCollection"
          @start-selection="bookShelfRef?.startSelection()"
          v-model:query="query"
          v-model:type="libraryPreferences.typeFilter"
          v-model:status="libraryPreferences.statusFilter"
          v-model:sort="libraryPreferences.sortKey"
          v-model:filter-open="shelfFilterOpen"
        >
          <template v-if="isCompact" #actions>
            <LibraryImportActions
              compact
              v-model:open="importMenuOpen"
            />
          </template>
        </LibraryHeader>

        <div v-if="isCompact && !isAndroid" class="library-import-status relative z-[19] flex-none">
          <ImportStatusBar @retry="retryFailedImport" />
        </div>

        <main
          ref="libraryScrollRef"
          class="library-scroll relative isolate flex-1 w-full flex flex-col min-[900px]:pb-40"
          :class="{ 'md-bottom-nav-space': isCompact }"
          :aria-busy="importProgress.isRunning"
          data-app-scroll
        >
          <BookShelf
            v-if="favoritesOnly || shelf.library.length || shelf.collections.length || shelfImportActive"
            ref="bookShelfRef"
            :books="visibleBooks"
            :favorites-only="favoritesOnly"
            :sort-key="libraryPreferences.sortKey"
            :query="query"
            :has-filter="!!query.trim() || libraryPreferences.typeFilter !== 'all' || libraryPreferences.statusFilter !== 'all'"
            :home-request="shelfHomeRequest"
            :importing="shelfImportActive"
            :pending-import-count="shelfImportActive ? importProgress.pending : 0"
            :selection-target="libraryHeaderRef?.selectionFieldRef"
            @open="openBookWithTransition"
            @detail="openBookDetail"
            @open-collection="openCollectionDetail"
            @browse="query = ''; libraryPreferences.typeFilter = 'all'; libraryPreferences.statusFilter = 'all'"
          />
          <EmptyShelf v-else @pick-files="pickFiles" @pick-folder="openFolderPicker" />
        </main>
        <DesktopScrollbar :target="libraryScrollRef" :disabled="bookDetailOpen || collectionDetailOpen" />
        <ShelfBackdrop v-if="activeNav === 'shelf' && !homeBackground" />
      </template>
    </div>
  </div>

  <CollectionDetailView
    ref="collectionDetailRef"
    :blocked="bookDetailBlocked || bookDetailOpen"
    :importing="importProgress.isRunning"
    @detail-change="onCollectionDetailChange"
    @read="openBookWithTransition"
    @book-detail="openBookDetail"
    @import-files="pickFiles"
    @import-folder="openFolderPicker"
  />
  <BookDetailView
    ref="bookDetailRef"
    :blocked="bookDetailLayerBlocked"
    :storage-blocked="importProgress.isRunning"
    :manage-storage-action="manageBookStorage"
    @detail-change="onBookDetailChange"
    @close-reader-detail="onReaderBookDetailClosed"
    @resume-reader="onReaderBookDetailResume"
    @back-to-shelf="onReaderBookDetailBackToShelf"
    @deleted-book="onBookDetailDeleted"
    @read="onBookDetailRead"
  />
  <DesktopIsland
    v-if="!isCompact"
    :visible="desktopIslandVisible"
    :detail-open="bookDetailOpen || collectionDetailOpen"
    :inert="readerOpening || !!reader.currentBook"
    :active-nav="activeNav"
    v-model:menu-open="importMenuOpen"
    @back-to-import-menu="backToImportMenu"
    @create-collection="createCollection"
    @pick-files="pickFiles"
    @pick-folder="openFolderPicker"
    @retry-failed="retryFailedImport"
  />
  <SystemDialog
    v-if="!isCompact && (bookDetailOpen || collectionDetailOpen || ui.readerBookDetailOpen)"
    :open="!!pendingShelfDialog"
    :title="pendingShelfDialog?.title || t('合集管理')"
    :icon="shelfSystemIcon"
    :shape="shelfSystemShape"
    :tone="pendingShelfDialog?.kind === 'confirm' && pendingShelfDialog?.intent === 'delete' ? 'danger' : 'default'"
    :role="pendingShelfDialog?.kind === 'confirm' ? 'alertdialog' : 'dialog'"
    :cancel-label="t('取消')"
    :primary-action="shelfSystemAction"
    @close="resolveShelfDialog()"
    @cancel="resolveShelfDialog()"
    @primary="shelfSystemContentRef?.runPrimaryAction?.()"
  >
    <ShelfDialogContent
      ref="shelfSystemContentRef"
      desktop
      :request="pendingShelfDialog"
      @resolve="resolveShelfDialog"
    />
  </SystemDialog>
  <SystemDialog
    v-if="!isCompact && activeNav === 'settings'"
    :open="updates.updateDialogOpen"
    :title="settingsUpdateTitle"
    :icon="settingsUpdateIcon"
    :shape="settingsUpdateShape"
    :tone="settingsUpdateStatus === 'error' || settingsUpdateStatus === 'download-error' ? 'danger' : 'default'"
    :busy="settingsUpdateStatus === 'loading' || settingsUpdateStatus === 'downloading'"
    :close-label="settingsUpdateStatus === 'downloading' ? t('取消下载') : t('关闭软件更新')"
    :close-disabled="closingSettingsUpdate"
    :dismiss-on-backdrop="settingsUpdateStatus !== 'downloading'"
    :cancel-label="settingsUpdateCancelLabel"
    :primary-action="settingsUpdateAction"
    @close="closeSettingsUpdate"
    @cancel="closeSettingsUpdate"
    @closed="clearSettingsUpdateDisplay"
    @primary="settingsUpdatePanelRef?.runPrimaryAction?.()"
  >
    <UpdateIslandPanel
      v-if="settingsUpdateDisplay"
      ref="settingsUpdatePanelRef"
      desktop
      v-bind="settingsUpdateDisplay"
      @close="closeSettingsUpdate"
      @retry="updates.checkForUpdates"
      @changelog="updates.openChangelog"
      @download="updates.startUpdateDownload"
      @cancel-download="updates.cancelCurrentDownload"
      @install="updates.installDownloadedUpdate"
    />
    <template v-if="settingsUpdateStatus === 'available'" #footer-start>
      <button
        type="button"
        class="md-surface-text-button"
        :disabled="closingSettingsUpdate"
        @click="settingsUpdatePanelRef?.openDetails()"
      >
        {{ t('查看详情') }}
      </button>
    </template>
  </SystemDialog>

  <input ref="fileInput" type="file" multiple :accept="fileAccept" class="hidden" @change="onFileChange" @cancel="clearFileInputTarget" />
  <input v-if="canPickFolder && !isAndroid" ref="folderInput" type="file" webkitdirectory directory multiple class="hidden" @change="onFileChange" @cancel="clearFolderInputTarget" />

  <ImportProgressSheet v-if="isCompact" @retry="retryFailedImport" />
  <DragOverlay :suppressed="readerOpening" />
  <Teleport to="body">
    <ReaderLoadingPage
      ref="readerLoadingRef"
      :visible="readerPhase === 'loading'"
      :reveal="readerPhase === 'reveal'"
      :rendering="readerPreparing"
      :frame="readerOpeningFrame"
      :phase="readerLoadingPhase"
      :dismissing="readerErrorDismissing"
      :title="readerLoadingBook?.title || ''"
      :cover="shelf.coverFor(readerLoadingBook) || ''"
      :message="relinkError || readerLoadingError || t('无法加载这本书，请重试。')"
      :can-relink="canUseNativeImport() && !readerLoadingBook?.remote && !relinking"
      @retry="retryReaderOpen"
      @relink="relinkReaderBook"
      @cancel="cancelReaderOpen"
      @expanding="onReaderRevealExpanding"
      @revealed="finishReaderReveal"
      @error-revealed="readerErrorRevealed = true"
    />
    <div v-if="readerBackLayerActive" class="reader-back-scrim md-scrim" aria-hidden="true"></div>
    <div ref="readerRevealMask" class="reader-reveal-mask" :class="{ 'is-opening': readerOpening }">
      <ReaderModal ref="readerModalRef" :opening="readerOpening" :hidden-under-detail="readerSuspended" :native-predictive-back-supported="nativePredictiveBackSupported" :resolve-exit-anchor="resolveReaderExitAnchor" :settle-opening="settleReaderReveal" @first-frame="onReaderFirstFrame" @cancel-opening="cancelReaderOpen" @open-detail="openReaderBookDetail" />
    </div>
  </Teleport>
  <UpdateDialog
    v-if="isCompact"
    :open="updates.updateDialogOpen"
    :status="updates.updateStatus"
    :release="updates.latestRelease"
    :current-version="updates.appVersion"
    :package-info="updates.updatePackage"
    :error="updates.updateError"
    :download="updates.downloadState"
    :download-error="updates.downloadError"
    @close="updates.closeUpdateDialog"
    @retry="updates.checkForUpdates"
    @changelog="updates.openChangelog"
    @download="updates.startUpdateDownload"
    @cancel-download="updates.cancelCurrentDownload"
    @install="updates.installDownloadedUpdate"
  />
  <ChangelogSheet
    :open="updates.changelogOpen"
    :status="updates.changelogStatus"
    :releases="updates.releases"
    :current-version="updates.appVersion"
    :error="updates.changelogError"
    @close="updates.closeChangelog"
    @retry="updates.loadChangelog(true)"
  />
  <DuplicateImportSheet v-if="isCompact" />
  <ShelfDialogSheet
    v-if="isCompact"
    v-model:menu-open="importMenuOpen"
    @back-to-import-menu="backToImportMenu"
    @create-collection="createCollection"
    @pick-files="pickFiles"
    @pick-folder="openFolderPicker"
  />
  <ToastViewport :below-reader-topbar="toastBelowReaderTopbar" />

  <!-- Offscreen Measurer for Smart Novel Screen-Fit Pagination -->
  <div ref="measurerRef" id="novelPaginationMeasurer" class="fixed -left-[9999px] top-0 pointer-events-none invisible z-[-1] epub-content md-reader-prose"></div>
</template>

<script setup>
import { ref, shallowRef, reactive, computed, nextTick, onMounted, onBeforeUnmount, watch } from 'vue';
import { useThemeStore } from './stores/theme.ts';
import { useBackground } from './composables/useBackground.ts';
import { useShelfStore } from './stores/shelf.ts';
import { useReaderStore } from './stores/reader.ts';
import { useSettingsStore } from './stores/settings.ts';
import { useTtsStore } from './stores/tts.ts';
import { useUiStore } from './stores/ui.ts';
import { useUpdateStore } from './stores/updates.ts';
import { useStatsStore } from './stores/stats.ts';
import { useImportProgressStore } from './stores/importProgress.ts';
import { fileAccept, canPickFolder, hasFileSystemAccess, isAndroid, isMacOSTauri, isWindowsTauri } from './services/platform.ts';
import {
  canUseNativeImport,
  isNativeImportCancelled,
  shouldFallbackNativeImport
} from './services/nativeImport.ts';
import { resolveBookFormat, scrollAppToTop } from './services/utils.ts';
import { pageScrollMemory, resolveMainPageScrollKey, restoreElementScrollTop } from './services/pageScrollMemory.ts';
import { matchesBookQuery, sortShelfBooks } from './services/bookTitles.ts';
import { bookReadingStatus, bookShelfCategory, shelfFormatFilters } from './services/shelfSections.ts';
import { installProgressFlushHooks } from './services/progress.ts';
import { useSyncStore } from './stores/sync.ts';
import { useImporter } from './composables/useImporter.ts';
import { useDuplicateImport } from './composables/useDuplicateImport.ts';
import { useShelfDialogs } from './composables/useShelfDialogs.ts';
import { collectionNameError, availableCollectionName } from './services/collections.ts';
import { useViewport } from './composables/useViewport.ts';
import { useAndroidBackExit } from './composables/useAndroidBackExit.ts';
import { createReaderBackExit } from './composables/useReaderBackDismiss.ts';
import { readSettingsSection } from './services/settingsSectionHistory.ts';
import { useScrollBounce } from './composables/useScrollBounce.ts';
import SideNav from './components/SideNav.vue';
import LibraryHeader from './components/LibraryHeader.vue';
import LibraryImportActions from './components/LibraryImportActions.vue';
import ImportProgressSheet from './components/ImportProgressSheet.vue';
import DesktopIsland from './components/DesktopIsland.vue';
import DesktopScrollbar from './components/DesktopScrollbar.vue';
import WindowsTitleBar from './components/WindowsTitleBar.vue';
import ImportStatusBar from './components/ImportStatusBar.vue';
import BookShelf from './components/BookShelf.vue';
import BookDetailView from './components/BookDetailView.vue';
import CollectionDetailView from './components/CollectionDetailView.vue';
import ShelfBackdrop from './components/ShelfBackdrop.vue';
import EmptyShelf from './components/EmptyShelf.vue';
import SettingsView from './components/SettingsView.vue';
import StatsView from './components/StatsView.vue';
import DragOverlay from './components/DragOverlay.vue';
import ReaderModal from './components/ReaderModal.vue';
import ReaderLoadingPage from './components/ReaderLoadingPage.vue';
import UpdateDialog from './components/UpdateDialog.vue';
import UpdateIslandPanel from './components/UpdateIslandPanel.vue';
import ChangelogSheet from './components/ChangelogSheet.vue';
import DuplicateImportSheet from './components/DuplicateImportSheet.vue';
import ShelfDialogSheet from './components/ShelfDialogSheet.vue';
import ShelfDialogContent from './components/ShelfDialogContent.vue';
import SystemDialog from './components/SystemDialog.vue';
import ToastViewport from './components/ToastViewport.vue';
import TtsAudiobookSheet from './components/TtsAudiobookSheet.vue';
import TtsFloatingBar from './components/TtsFloatingBar.vue';
import { toast } from './services/toast.ts';
import { useI18n } from './composables/useI18n.ts';
import { keepSmartArchive, relinkBookSource } from './services/bookRepository.ts';
import { scheduleSmartStorage } from './services/smartStorageRuntime.ts';
import { waitForOpeningPaint } from './services/readerTransition.ts';
import { forgetBookCovers, hasCustomBookCover, requestBookCover } from './services/bookCover.ts';
import { preloadPdfjs } from './services/pdf.ts';
import { canUseNativePdf } from './services/nativeArchive.ts';

const { t } = useI18n();

const theme = useThemeStore();
const { background: homeBackground } = useBackground(() => theme.homeBackground, () => theme.effectiveSurfaceMode === 'dark');
watch(() => Boolean(homeBackground.value), active => {
  document.documentElement.toggleAttribute('data-home-background', active);
}, { immediate: true, flush: 'sync' });
const shelf = useShelfStore();
const reader = useReaderStore();
const settings = useSettingsStore();
const tts = useTtsStore();
const ui = useUiStore();
const updates = useUpdateStore();
const statsStore = useStatsStore();
const importProgress = useImportProgressStore();
const importer = useImporter();
const { pendingDuplicate, resolveImport } = useDuplicateImport();
const { pendingShelfDialog, askShelfDialog, resolveShelfDialog } = useShelfDialogs();
const { isCompact } = useViewport();

const measurerRef = ref(null);
const libraryScrollRef = shallowRef(null);
const settingsScrollRef = shallowRef(null);
const statsScrollRef = shallowRef(null);
const libraryHeaderRef = shallowRef(null);
const bookShelfRef = shallowRef(null);
const fileInput = ref(null);
const folderInput = ref(null);
const importMenuOpen = ref(false);
const importMode = computed(() => settings.importInPlace ? 'reference' : 'copy');
const shelfFilterOpen = ref(false);
const activeNav = ref(readSettingsSection(window.history.state) ? 'settings' : 'shelf');
const isStandalonePage = computed(() => activeNav.value === 'settings' || activeNav.value === 'stats');
const containedShelfScroll = computed(() => !isCompact.value && !isStandalonePage.value);
const containedSettingsScroll = computed(() => !isCompact.value && activeNav.value === 'settings');
const containedStatsScroll = computed(() => !isCompact.value && activeNav.value === 'stats');
const settingsViewRef = shallowRef(null);

const hasWindowsTitlebar = isWindowsTauri && document.documentElement.dataset.windowControls === 'right';
const hasOverlayTitlebar = isMacOSTauri || hasWindowsTitlebar;

async function syncNativeFullscreen() {
  const nativeWindow = window.__TAURI__?.window?.getCurrentWindow?.();
  if (nativeWindow) ui.fullscreen = await nativeWindow.isFullscreen();
}

if (hasOverlayTitlebar) {
  const onResize = () => { void syncNativeFullscreen().catch(() => {}); };
  onMounted(() => {
    onResize();
    window.addEventListener('resize', onResize);
  });
  onBeforeUnmount(() => window.removeEventListener('resize', onResize));
  watch(() => ui.fullscreen, fullscreen => {
    document.documentElement.classList.toggle('native-fullscreen', fullscreen);
  }, { immediate: true, flush: 'sync' });
}

const currentScrollKey = computed(() =>
  resolveMainPageScrollKey(activeNav.value, activeNav.value === 'shelf' ? shelf.activeCollectionId : null)
);
let scrollRestoreToken = 0;

function scrollerForKey(key) {
  if (key === 'settings') return settingsScrollRef.value;
  if (key === 'stats') return statsScrollRef.value;
  return libraryScrollRef.value;
}

function savePageScroll(key) {
  const scroller = scrollerForKey(key);
  if (!scroller) return;
  const renderLimit = key === 'settings' || key === 'stats' ? undefined : bookShelfRef.value?.getRenderLimit?.();
  pageScrollMemory.save(key, scroller.scrollTop, renderLimit);
}

async function restorePageScroll(key) {
  const token = ++scrollRestoreToken;
  const saved = pageScrollMemory.get(key);
  await nextTick();
  if (token !== scrollRestoreToken) return;
  if (key !== 'settings' && key !== 'stats' && saved?.renderLimit) {
    const currentLimit = bookShelfRef.value?.getRenderLimit?.() ?? 0;
    if (saved.renderLimit > currentLimit) {
      bookShelfRef.value?.ensureRenderLimit?.(saved.renderLimit);
      await nextTick();
      if (token !== scrollRestoreToken) return;
    }
  }
  const scroller = scrollerForKey(key);
  if (!scroller) return;
  restoreElementScrollTop(scroller, saved?.top ?? 0);
}

watch(currentScrollKey, (nextKey, prevKey) => {
  savePageScroll(prevKey);
  void restorePageScroll(nextKey);
}, { flush: 'pre' });

// 桌面书架、统计及设置把滚动收进内容区后，侧栏不再有可滚动祖先；
// 指针停在侧栏或书架顶栏时把竖向滚轮转给对应内容区，避免出现滚不动的死区。
function onLibraryWheel(event) {
  if ((!containedShelfScroll.value && !containedSettingsScroll.value && !containedStatsScroll.value) || event.ctrlKey) return;
  if (!event.deltaY || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const scroller = containedSettingsScroll.value
    ? settingsScrollRef.value
    : containedStatsScroll.value
      ? statsScrollRef.value
      : libraryScrollRef.value;
  const target = event.target;
  if (!scroller || scroller.scrollHeight <= scroller.clientHeight + 1) return;
  if (!(target instanceof Element)) return;
  const ownSelector = containedSettingsScroll.value
    ? '.settings-scroll'
    : containedStatsScroll.value
      ? '.stats-scroll'
      : '.library-scroll';
  if (target.closest(ownSelector)) return;
  const sidebar = target.closest('.sidenav');
  if (sidebar && sidebar.scrollHeight > sidebar.clientHeight + 1) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? scroller.clientHeight : 1;
  scroller.scrollTop += event.deltaY * unit;
}
const settingsDetailOpen = ref(false);
const bookDetailRef = shallowRef(null);
const bookDetailOpen = ref(false);
const collectionDetailRef = shallowRef(null);
const collectionDetailOpen = ref(false);

useScrollBounce(libraryScrollRef);

const readerPhase = ref('shelf');
const readerRevealExpanding = ref(false);
const readerOpening = computed(() => readerPhase.value === 'loading' || readerPhase.value === 'reveal');
const readerLoadingRef = shallowRef(null);
const readerModalRef = shallowRef(null);
const readerRevealMask = shallowRef(null);
const readerSuspended = ref(false);
const readerDetailTransitioning = ref(false);
const readerLoadingBook = shallowRef(null);
const readerOpeningFrame = shallowRef(null);
const readerPreparing = ref(false);
const readerLoadingError = ref('');
const readerLoadingPhase = computed(() => readerLoadingError.value ? 'error' : 'loading');
const readerErrorVisible = computed(() => readerPhase.value === 'loading' && readerLoadingPhase.value === 'error');
const readerErrorRevealed = ref(false);
const readerBackLayerActive = computed(() => (!!reader.currentBook && !readerOpening.value) || (readerErrorVisible.value && readerErrorRevealed.value));
const toastBelowReaderTopbar = computed(() => Boolean(reader.currentBook) && !readerOpening.value && !readerSuspended.value && ui.readerChromeVisible);

let readerLoadingToastActive = false;
watch(
  [() => readerOpening.value, () => reader.openingBook, () => reader.openError],
  ([opening, openingBook, openError]) => {
    if (opening) {
      if (readerLoadingToastActive) {
        toast.dismiss('reader-status');
        readerLoadingToastActive = false;
      }
      return;
    }
    if (openError) {
      readerLoadingToastActive = false;
      toast.show({ id: 'reader-status', tone: 'error', title: t(openError) });
      reader.clearOpenError();
      return;
    }
    if (openingBook) {
      readerLoadingToastActive = true;
      toast.loading(t('正在打开书本…'), { id: 'reader-status' });
      return;
    }
    if (readerLoadingToastActive) {
      toast.dismiss('reader-status');
      readerLoadingToastActive = false;
    }
  },
  { immediate: true }
);
const readerErrorBack = createReaderBackExit();
const readerErrorDismissing = readerErrorBack.dismissing;
const READER_OPEN_TIMEOUT = 15000;
let loadingGuardTimer;
let readerOpenController;
let readerDataReady = false;

function bookById(id) { return shelf.library.find(item => item.id === id) || null; }

const relinkError = ref('');
const relinking = ref(false);

async function relinkReaderBook() {
  const book = readerLoadingBook.value;
  if (!book || readerErrorDismissing.value || relinking.value || importProgress.isRunning || nativeImportPending) return;
  relinkError.value = '';
  relinking.value = true;
  nativeImportPending = true;
  try {
    if (await relinkBookSource(book) && readerLoadingBook.value === book) await retryReaderOpen();
  } catch (err) {
    if (!isNativeImportCancelled(err)) relinkError.value = t('无法重新定位：{0}', { 0: err?.message || t('请检查本地存档') });
  } finally {
    relinking.value = false;
    nativeImportPending = false;
  }
}

async function manageBookStorage(id) {
  const book = bookById(id);
  if (!book || book.remote || importProgress.isRunning || nativeImportPending) return;
  const action = await askShelfDialog({
    kind: 'move',
    title: t('书籍存储'),
    message: book.title,
    options: [
      { value: 'relink', title: t('重新定位原文件'), icon: 'file_open', kind: 'action' },
      { value: 'keep', title: t('保留自动存档到 HOMURA'), icon: 'database', kind: 'action' }
    ]
  });
  if (!action || nativeImportPending) return;
  nativeImportPending = true;
  const toastId = 'book-storage-action';
  toast.loading(
    action === 'relink' ? t('正在重新定位原文件…') : t('正在保留自动存档…'),
    { id: toastId }
  );
  let error;
  try {
    if (action === 'relink') {
      const relinked = await relinkBookSource(book);
      if (relinked) {
        toast.update(toastId, { tone: 'success', title: t('已重新定位原文件') });
      } else {
        toast.dismiss(toastId);
      }
    } else if (!await keepSmartArchive(book)) {
      error = t('这本书还没有自动生成的阅读存档。');
      toast.update(toastId, { tone: 'warning', title: error });
    } else {
      toast.update(toastId, { tone: 'success', title: t('已保留自动存档') });
    }
    shelf.touchBook(book);
  } catch (err) {
    if (isNativeImportCancelled(err)) {
      toast.dismiss(toastId);
    } else {
      error = t('无法更新书籍存储：{0}', { 0: err?.message || t('请检查本地存档') });
      toast.update(toastId, { tone: 'error', title: error });
    }
  } finally {
    nativeImportPending = false;
  }
  return error;
}

function openBookDetail(id, cover, trigger) {
  if (bookDetailBlocked.value || bookDetailOpen.value || pendingShelfDialog.value) return;
  const book = bookById(id);
  if (book && resolveBookFormat(book) === 'pdf' && !canUseNativePdf()) preloadPdfjs();
  importMenuOpen.value = false;
  shelfFilterOpen.value = false;
  bookDetailRef.value?.open(id, cover, trigger);
}

async function openReaderBookDetail(trigger = null) {
  const current = reader.currentBook;
  if (!current || readerOpening.value || pendingShelfDialog.value || readerDetailTransitioning.value) return;
  if (ui.readerBookDetailOpen) {
    await onReaderBookDetailResume(bookDetailRef.value?.getCurrentBookId?.() ?? current.id, bookDetailRef.value?.getHeroCoverEl?.() ?? null);
    return;
  }
  void reader.flushCurrentProgress();
  ui.openReaderBookDetail();
  if (!bookDetailRef.value?.openFromReader(current.id, trigger)) {
    ui.markReaderBookDetailClosed();
    return;
  }
  readerDetailTransitioning.value = true;
  await nextTick();
  if (!ui.readerBookDetailOpen || reader.currentBook?.id !== current.id) {
    readerDetailTransitioning.value = false;
    return;
  }
  const coverAnchor = bookDetailRef.value?.getHeroCoverEl?.() ?? null;
  const started = readerModalRef.value?.dismissToAnchor?.(coverAnchor, () => {
    readerSuspended.value = true;
    readerDetailTransitioning.value = false;
  });
  if (!started) {
    readerSuspended.value = true;
    readerDetailTransitioning.value = false;
  }
}

let returningToShelfFromReaderDetail = false;

function onReaderBookDetailClosed() {
  returningToShelfFromReaderDetail = false;
  ui.markReaderBookDetailClosed();
}

async function onReaderBookDetailResume(id, coverSource = null) {
  if (!reader.currentBook || readerOpening.value || readerDetailTransitioning.value) return;
  const anchor = id === reader.currentBook.id ? coverSource : null;
  await resumeReaderWithTransition(reader.currentBook, anchor);
}

function resolveShelfCoverAnchor(bookId) {
  if (!bookId) return null;
  if (collectionDetailOpen.value) {
    const cover = findVisibleBookCover('.collection-detail-layer', bookId);
    if (cover) return cover;
  }
  return findVisibleBookCover('.library-back-layer', bookId);
}

async function onReaderBookDetailBackToShelf() {
  if (!ui.readerBookDetailOpen || readerDetailTransitioning.value) return;
  const detailBookId = bookDetailRef.value?.getCurrentBookId?.() ?? reader.currentBook?.id ?? null;
  returningToShelfFromReaderDetail = true;
  readerSuspended.value = false;
  if (reader.currentBook || reader.openingBook) {
    reader.closeReader();
    await nextTick();
  }
  const shelfAnchor = resolveShelfCoverAnchor(detailBookId);
  if (!bookDetailRef.value?.closeToShelfFromReader(shelfAnchor)) {
    returningToShelfFromReaderDetail = false;
  }
}

async function onBookDetailRead(id, coverSource, openOptions = null) {
  if (readerOpening.value) return;
  if (ui.readerBookDetailOpen && reader.currentBook) {
    if (id === reader.currentBook.id) {
      await resumeReaderWithTransition(reader.currentBook, coverSource, openOptions);
      return;
    }
    await openBookWithTransition(id, coverSource, openOptions, { replaceCurrent: true });
    return;
  }
  await openBookWithTransition(id, coverSource, openOptions);
}

function onBookDetailDeleted(id) {
  if (reader.currentBook?.id === id) {
    ui.markReaderBookDetailClosed();
    reader.closeReader();
  }
}

function onBookDetailChange(open) {
  bookDetailOpen.value = open;
  if (open && activeNav.value === 'settings') activeNav.value = libraryView.value;
}

function openCollectionDetail(id, cover, trigger) {
  if (bookDetailBlocked.value || bookDetailOpen.value || pendingShelfDialog.value) return;
  importMenuOpen.value = false;
  shelfFilterOpen.value = false;
  collectionDetailRef.value?.open(id, cover, trigger);
}

function onCollectionDetailChange(open) {
  collectionDetailOpen.value = open;
  if (open && activeNav.value === 'settings') activeNav.value = libraryView.value;
}

function clearLoadingGuard() {
  window.clearTimeout(loadingGuardTimer);
}

function failReaderOpen(message) {
  readerOpenController?.abort();
  clearLoadingGuard();
  readerRevealExpanding.value = false;
  readerOpeningFrame.value = null;
  readerErrorRevealed.value = false;
  readerLoadingError.value = message || t('无法加载这本书，请重试。');
  if (reader.currentBook || reader.openingBook) reader.closeReader();
}

function maybeRevealReader() {
  if (readerPhase.value !== 'loading' || readerLoadingError.value || !reader.currentBook) return;
  if (!readerOpeningFrame.value || !readerDataReady) return;
  clearLoadingGuard();
  readerPhase.value = 'reveal';
}

async function onReaderFirstFrame(book, ready, cover) {
  if (readerPhase.value !== 'loading' || readerLoadingError.value || book !== reader.currentBook) return;
  if (!ready || reader.openError) {
    failReaderOpen(reader.openError);
    return;
  }
  const signal = readerOpenController?.signal;
  if (!signal) return;
  await waitForOpeningPaint(signal);
  if (signal.aborted || readerPhase.value !== 'loading' || book !== reader.currentBook) return;
  const mask = readerRevealMask.value;
  if (!mask) return;
  const knownCover = book.type === 'manga' && !hasCustomBookCover(bookById(book.id) || book)
    && (!book.format || book.format === 'images' || book.format === 'cbz' || book.format === 'pdf');
  readerOpeningFrame.value = { mask, cover, knownCover };
  maybeRevealReader();
}

function onReaderRevealExpanding() {
  readerRevealExpanding.value = true;
  if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
}

function finishReaderReveal() {
  if (readerPhase.value !== 'reveal') return;
  if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
  readerPhase.value = 'reader';
  readerRevealExpanding.value = false;
  reader.resumeOpeningPagination();
  readerOpeningFrame.value = null;
  readerLoadingBook.value = null;
}

function settleReaderReveal() {
  if (readerPhase.value !== 'reveal' || !readerRevealExpanding.value) return false;
  readerLoadingRef.value?.finishRevealNow();
  if (readerPhase.value === 'reveal') finishReaderReveal();
  return true;
}

let pendingOpenOptions = null;

async function resumeReaderWithTransition(book, coverSource, openOptions = null) {
  if (readerOpening.value || !book) return;
  readerSuspended.value = false;
  readerDetailTransitioning.value = false;
  readerLoadingBook.value = book;
  readerErrorBack.cancel();
  readerOpenController?.abort();
  readerOpenController = new AbortController();
  const { signal } = readerOpenController;
  clearLoadingGuard();
  relinkError.value = '';
  readerLoadingError.value = '';
  readerErrorRevealed.value = false;
  readerRevealExpanding.value = false;
  readerOpeningFrame.value = null;
  readerPreparing.value = false;
  readerDataReady = false;
  readerPhase.value = 'loading';
  requestBookCover(book);
  try {
    await nextTick();
    if (signal.aborted) return;
    await readerLoadingRef.value?.flyCoverFrom(coverSource);
    if (signal.aborted) return;
    await waitForOpeningPaint(signal);
    if (signal.aborted) return;
    if (openOptions?.targetSourcePath) {
      readerPreparing.value = true;
      await reader.jumpToSourcePath(openOptions.targetSourcePath, openOptions.targetFragment);
      if (signal.aborted) return;
      await waitForOpeningPaint(signal);
      if (signal.aborted) return;
    }
    const mask = readerRevealMask.value;
    if (!mask) {
      if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
      readerPhase.value = 'reader';
      readerLoadingBook.value = null;
      return;
    }
    readerOpeningFrame.value = { mask, cover: null, knownCover: false };
    readerDataReady = true;
    maybeRevealReader();
  } catch (err) {
    if (signal.aborted) return;
    console.warn('[HOMURA] 返回阅读过渡失败', err);
    if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
    readerPhase.value = 'reader';
    readerOpeningFrame.value = null;
    readerLoadingBook.value = null;
  }
}

let readerExitOrigin = null;

function isVisibleAnchor(el) {
  if (!(el instanceof HTMLElement) || !el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const viewportWidth = document.documentElement.clientWidth;
  const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
  return Math.min(viewportWidth, rect.right) > Math.max(0, rect.left)
    && Math.min(viewportHeight, rect.bottom) > Math.max(0, rect.top);
}

function escapeAttrValue(value) {
  return typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
    ? CSS.escape(value)
    : value.replace(/["\\]/g, '\\$&');
}

function findVisibleBookCover(containerSelector, bookId) {
  if (!bookId || typeof document === 'undefined') return null;
  const container = document.querySelector(containerSelector);
  if (!container) return null;
  const escaped = escapeAttrValue(bookId);
  for (const el of container.querySelectorAll(`[data-book-id="${escaped}"] [data-book-cover]`)) {
    if (isVisibleAnchor(el)) return el;
  }
  return null;
}

function resolveReaderExitAnchor(bookId) {
  if (!bookId) return null;
  if (readerExitOrigin?.bookId === bookId && isVisibleAnchor(readerExitOrigin.el)) {
    return readerExitOrigin.el;
  }
  if (bookDetailOpen.value && !ui.readerBookDetailOpen) {
    const escaped = escapeAttrValue(bookId);
    const detailCover = document.querySelector(`.book-detail-layer:not(.is-over-reader)[data-book-id="${escaped}"] .book-detail-cover`);
    if (isVisibleAnchor(detailCover)) return detailCover;
  }
  if (collectionDetailOpen.value) {
    const cover = findVisibleBookCover('.collection-detail-layer', bookId);
    if (cover) return cover;
  }
  return findVisibleBookCover('.library-back-layer', bookId);
}

async function openBookWithTransition(id, coverSource, openOptions = null, { replaceCurrent = false } = {}) {
  if (readerOpening.value || (!replaceCurrent && reader.currentBook)) return;
  const book = bookById(id);
  if (!book) return;
  if (coverSource instanceof HTMLElement) {
    readerExitOrigin = { bookId: id, el: coverSource };
  } else if (!replaceCurrent || readerExitOrigin?.bookId !== id) {
    readerExitOrigin = null;
  }
  readerLoadingBook.value = book;
  pendingOpenOptions = openOptions;
  await loadReaderBook(coverSource, { replaceCurrent });
}

async function loadReaderBook(coverSource, { replaceCurrent = false } = {}) {
  const book = readerLoadingBook.value;
  if (!book) return;
  readerSuspended.value = false;
  readerDetailTransitioning.value = false;
  readerErrorBack.cancel();
  readerOpenController?.abort();
  readerOpenController = new AbortController();
  const { signal } = readerOpenController;
  clearLoadingGuard();
  relinkError.value = '';
  readerLoadingError.value = '';
  readerErrorRevealed.value = false;
  readerRevealExpanding.value = false;
  readerOpeningFrame.value = null;
  readerPreparing.value = false;
  readerDataReady = false;
  readerPhase.value = 'loading';
  if (resolveBookFormat(book) === 'pdf' && !canUseNativePdf()) preloadPdfjs();
  requestBookCover(book);
  loadingGuardTimer = window.setTimeout(() => failReaderOpen(), READER_OPEN_TIMEOUT);
  try {
    await nextTick();
    if (signal.aborted) return;
    await readerLoadingRef.value?.flyCoverFrom(coverSource);
    if (signal.aborted) return;
    await waitForOpeningPaint(signal);
    if (signal.aborted) return;
    if (replaceCurrent && reader.currentBook) {
      reader.closeReader();
      await nextTick();
      if (signal.aborted) return;
    }
    const opened = await reader.openBook(book.id, {
      ...(pendingOpenOptions || {}),
      onPreparing: () => { if (!signal.aborted) readerPreparing.value = true; },
      deferPagination: true
    });
    if (signal.aborted) return;
    if (!opened || reader.openError) {
      failReaderOpen(reader.openError);
      return;
    }
    readerDataReady = true;
    maybeRevealReader();
  } catch (err) {
    if (signal.aborted) return;
    console.warn('[HOMURA] 打开书籍失败', err);
    failReaderOpen(reader.openError);
  }
}

function resetReaderForSettingsJump() {
  readerOpenController?.abort();
  clearLoadingGuard();
  if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
  readerSuspended.value = false;
  readerPhase.value = 'shelf';
  readerRevealExpanding.value = false;
  readerOpeningFrame.value = null;
  readerLoadingBook.value = null;
  readerLoadingError.value = '';
  readerErrorRevealed.value = false;
  if (reader.currentBook || reader.openingBook) reader.closeReader();
  else reader.clearOpenError();
}

async function openReadingDefaultsFromReader(tab) {
  if (bookDetailRef.value?.leaveDetail(() => void openReadingDefaultsFromReader(tab))) return;
  if (collectionDetailRef.value?.leaveDetail(() => void openReadingDefaultsFromReader(tab))) return;
  activeNav.value = 'settings';
  await nextTick();
  settingsViewRef.value?.openReadingDefaults?.(tab);
}

async function openSettingsSectionFromReader(section) {
  if (bookDetailRef.value?.leaveDetail(() => void openSettingsSectionFromReader(section))) return;
  if (collectionDetailRef.value?.leaveDetail(() => void openSettingsSectionFromReader(section))) return;
  activeNav.value = 'settings';
  await nextTick();
  settingsViewRef.value?.openDirectSection?.(section);
}

watch(() => ui.pendingReadingDefaultsTab, async pending => {
  if (!pending) return;
  const tab = ui.consumeReadingDefaultsTab();
  if (!tab) return;
  resetReaderForSettingsJump();
  await nextTick();
  await openReadingDefaultsFromReader(tab);
});

watch(() => ui.pendingSettingsSection, async pending => {
  if (!pending) return;
  const section = ui.consumeSettingsSection();
  if (!section) return;
  resetReaderForSettingsJump();
  await nextTick();
  await openSettingsSectionFromReader(section);
});

function retryReaderOpen() {
  if (readerLoadingError.value && !readerErrorDismissing.value) return loadReaderBook();
}

function finishCancelReaderOpen() {
  readerOpenController?.abort();
  clearLoadingGuard();
  if (ui.readerBookDetailOpen) bookDetailRef.value?.closeFromReader(true);
  readerPhase.value = 'shelf';
  readerRevealExpanding.value = false;
  readerOpeningFrame.value = null;
  readerLoadingBook.value = null;
  readerLoadingError.value = '';
  readerErrorRevealed.value = false;
  if (reader.currentBook || reader.openingBook) reader.closeReader();
  else reader.clearOpenError();
}

function cancelReaderOpen() {
  if (readerErrorVisible.value && readerErrorRevealed.value) {
    readerErrorBack.start(
      () => {
        readerOpenController?.abort();
        clearLoadingGuard();
        if (!reader.currentBook && !reader.openingBook) reader.clearOpenError();
      },
      finishCancelReaderOpen
    );
    return;
  }
  readerErrorBack.cancel();
  finishCancelReaderOpen();
}

// 书架视图状态
const query = ref('');
const shelfHomeRequest = ref(0);
const libraryView = ref('shelf');
const otherLibraryPreferences = reactive({
  favorite: { typeFilter: 'all', statusFilter: 'all', sortKey: 'title' }
});
const libraryPreferences = computed(() => otherLibraryPreferences[activeNav.value] ?? shelf);
const favoritesOnly = computed(() => activeNav.value === 'favorite');
const favoriteBooks = computed(() => shelf.library.filter(book => book.favorite));
const activeCollection = computed(() => activeNav.value === 'shelf' ? shelf.collections.find(item => item.id === shelf.activeCollectionId) || null : null);
const headerTitle = computed(() => {
  if (activeNav.value === 'favorite') return t('收藏');
  return activeCollection.value?.title || t('书架');
});
const shelfSystemContentRef = shallowRef(null);
const shelfSystemAction = computed(() => (
  pendingShelfDialog.value?.kind === 'move' ? null : (shelfSystemContentRef.value?.primaryAction ?? null)
));
const shelfSystemIcon = computed(() => {
  const request = pendingShelfDialog.value;
  if (!request) return 'info';
  if (request.kind === 'confirm') {
    if (request.intent === 'delete') return 'delete';
    return request.confirmIcon || 'info';
  }
  if (request.kind === 'name') return request.intent === 'rename' ? 'edit' : 'create_new_folder';
  if (request.kind === 'move') return request.intent === 'import' ? 'upload_file' : 'folder_open';
  if (request.kind === 'folder') return 'folder_open';
  return 'info';
});
const shelfSystemShape = computed(() => {
  const request = pendingShelfDialog.value;
  if (!request) return 'sunny';
  if (request.kind === 'confirm' && request.intent === 'delete') return 'soft-burst';
  if (request.kind === 'name') return 'cookie-7';
  if (request.kind === 'move' || request.kind === 'folder') return 'clover-4';
  return 'sunny';
});
const settingsUpdatePanelRef = shallowRef(null);
const closingSettingsUpdate = ref(false);
const settingsUpdatePayload = computed(() => ({
  status: updates.updateStatus,
  release: updates.latestRelease,
  currentVersion: updates.appVersion,
  packageInfo: updates.updatePackage,
  error: updates.updateError ?? null,
  download: { ...updates.downloadState },
  downloadError: updates.downloadError ?? null
}));
const settingsUpdateSnapshot = shallowRef(null);
watch([() => updates.updateDialogOpen, settingsUpdatePayload], ([open, payload]) => {
  if (open && !closingSettingsUpdate.value) settingsUpdateSnapshot.value = payload;
}, { immediate: true });
const settingsUpdateDisplay = computed(() => (
  updates.updateDialogOpen && !closingSettingsUpdate.value
    ? settingsUpdatePayload.value
    : settingsUpdateSnapshot.value
));
function clearSettingsUpdateDisplay() {
  if (!updates.updateDialogOpen) settingsUpdateSnapshot.value = null;
}
const settingsUpdateStatus = computed(() => settingsUpdateDisplay.value?.status);
const settingsUpdateTitle = computed(() => t('软件更新'));
const settingsUpdateIcon = computed(() => {
  const status = settingsUpdateStatus.value;
  if (status === 'downloaded' || status === 'latest') return 'check_circle';
  if (status === 'error' || status === 'download-error') return 'error';
  if (status === 'available' || status === 'downloading') return 'download';
  return 'update';
});
const settingsUpdateShape = computed(() => {
  const status = settingsUpdateStatus.value;
  if (status === 'downloaded' || status === 'latest') return 'cookie-9';
  if (status === 'error' || status === 'download-error') return 'soft-burst';
  return 'sunny';
});
const settingsUpdateCancelLabel = computed(() => {
  const status = settingsUpdateStatus.value;
  if (status === 'available') return t('稍后提醒');
  if (status === 'downloaded') return t('稍后安装');
  if (status === 'loading' || status === 'latest' || status === 'error' || status === 'download-error') return t('关闭');
  return '';
});
const settingsUpdateAction = computed(() => {
  const action = settingsUpdatePanelRef.value?.primaryAction ?? null;
  if (!action) return null;
  return closingSettingsUpdate.value ? { ...action, disabled: true } : action;
});
async function closeSettingsUpdate() {
  if (!updates.updateDialogOpen || closingSettingsUpdate.value) return;
  closingSettingsUpdate.value = true;
  try {
    await updates.closeUpdateDialog();
  } finally {
    closingSettingsUpdate.value = false;
  }
}
const desktopIslandVisible = computed(() => (
  (!isStandalonePage.value && !bookDetailOpen.value && !collectionDetailOpen.value)
  || importProgress.status !== 'idle'
  || tts.isActive
  || (!isStandalonePage.value && (updates.updateDialogOpen || updates.hasNewRelease || updates.hasPendingInstall))
  || !!pendingDuplicate.value
  || (!bookDetailOpen.value && !collectionDetailOpen.value && !!pendingShelfDialog.value)
));
const ttsFloatingBarInCurrentBook = computed(() => (
  Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));
const ttsFloatingBarVisible = computed(() => {
  if (!tts.isActive || readerOpening.value) return false;
  if (isCompact.value) {
    return reader.currentBook
      ? !ui.readerDrawerOpen
      : !bookDetailOpen.value && !collectionDetailOpen.value;
  }
  return Boolean(reader.currentBook) && !readerSuspended.value && !ui.readerDrawerOpen;
});
const bookDetailBlocked = computed(() => readerOpening.value || !!reader.currentBook
  || !!pendingDuplicate.value || updates.changelogOpen || updates.updateDialogOpen);
const bookDetailLayerBlocked = computed(() => readerOpening.value
  || (!!reader.currentBook && !ui.readerBookDetailOpen)
  || !!pendingDuplicate.value || updates.changelogOpen || updates.updateDialogOpen);
const SPLASH_MIN_DURATION = 720;
const STARTUP_UPDATE_DELAY = 450;
let uninstallProgressFlushHooks;
let startupUpdateTimer;
let appUnmounted = false;

const nativePredictiveBackSupported = useAndroidBackExit(reader, () => {
  // 加载页期间按返回 → 取消加载、退回书架（此时阅读器还没接管返回）
  if (readerOpening.value && !reader.currentBook) {
    cancelReaderOpen();
    return true;
  }
  if (pendingShelfDialog.value) {
    if (pendingShelfDialog.value.returnToImportMenu) backToImportMenu();
    else resolveShelfDialog();
    return true;
  }
  if (pendingDuplicate.value) {
    resolveImport();
    return true;
  }
  if (updates.changelogOpen) { updates.closeChangelog(); return true; }
  if (isCompact.value && updates.updateDialogOpen) {
    updates.closeUpdateDialog();
    return true;
  }
  if (bookDetailRef.value?.dismissBack()) return true;
  if (collectionDetailRef.value?.dismissBack()) return true;
  if (activeNav.value === 'settings') {
    if (settingsViewRef.value?.dismissBack()) return true;
    activeNav.value = 'shelf';
    return true;
  }
  if (activeNav.value === 'stats') {
    activeNav.value = 'shelf';
    return true;
  }
  if (importMenuOpen.value) {
    importMenuOpen.value = false;
    return true;
  }
  if (shelfFilterOpen.value) {
    shelfFilterOpen.value = false;
    return true;
  }
  if (isCompact.value && importProgress.status !== 'idle' && importProgress.expanded) {
    importProgress.toggleExpanded(false);
    return true;
  }
  if (bookShelfRef.value?.selecting) {
    bookShelfRef.value.closeSelection();
    return true;
  }
  if (shelf.activeCollectionId) { shelf.activeCollectionId = activeCollection.value?.parentId ?? null; return true; }
  return false;
}, {
  enabled: () => !bookDetailBlocked.value && !pendingShelfDialog.value
    && !!predictiveDetail()?.canUsePredictiveBack(),
  handle: event => predictiveDetail()?.onPredictiveBack(event)
});

function predictiveDetail() {
  if (bookDetailOpen.value) return bookDetailRef.value;
  if (collectionDetailOpen.value) return collectionDetailRef.value;
  if (activeNav.value === 'settings') return settingsViewRef.value;
  return null;
}

watch(isCompact, () => { importMenuOpen.value = false; });
watch(pendingShelfDialog, request => {
  if (request?.returnToImportMenu) importMenuOpen.value = false;
});
watch(() => [settings.smartStorageEnabled, settings.smartStorageBudgetMb], () => scheduleSmartStorage(), { immediate: true });
watch(() => importProgress.status, status => {
  if (status !== 'idle') importMenuOpen.value = false;
});

watch(() => reader.currentBook, book => {
  if (book) {
    shelfFilterOpen.value = false;
    return;
  }
  readerSuspended.value = false;
  readerDetailTransitioning.value = false;
  if (ui.readerBookDetailOpen && !readerOpening.value && !returningToShelfFromReaderDetail) {
    bookDetailRef.value?.closeFromReader(true);
  }
  if (readerPhase.value === 'reader') readerPhase.value = 'shelf';
});

function backToImportMenu() {
  if (!pendingShelfDialog.value?.returnToImportMenu) return;
  importMenuOpen.value = true;
  resolveShelfDialog();
}

async function createCollection() {
  const parentId = activeCollection.value?.id;
  const title = await askShelfDialog({
    kind: 'name', title: t('新建合集'),
    returnToImportMenu: true,
    initialName: availableCollectionName(t('新建合集'), shelf.collections, parentId),
    validate: name => collectionNameError(name, shelf.collections, null, parentId)
  });
  if (title === null) return;
  try {
    await shelf.createCollection(title, parentId);
    toast.success(t('已创建合集'));
  } catch (err) {
    toast.error(err?.message || t('新建合集失败，请重试'));
    console.warn('[HOMURA] 新建书库失败', err);
  }
}

async function renameActiveCollection() {
  const item = activeCollection.value;
  if (!item) return;
  const title = await askShelfDialog({
    kind: 'name',
    intent: 'rename',
    title: t('重命名合集'),
    initialName: item.title,
    validate: name => collectionNameError(name, shelf.collections, item.id, item.parentId)
  });
  if (title === null) return;
  try {
    await shelf.renameCollection(item.id, title);
    toast.success(t('已重命名合集'));
  } catch (err) {
    toast.error(err?.message || t('重命名合集失败，请重试'), { id: 'collection-rename-error' });
    console.warn('[HOMURA] 重命名书库失败', err);
  }
}

const visibleBooks = computed(() => {
  const { typeFilter, statusFilter, sortKey } = libraryPreferences.value;
  let list = favoritesOnly.value ? favoriteBooks.value : shelf.library;
  if (shelfFormatFilters.some(option => option.value === typeFilter)) {
    list = list.filter(book => resolveBookFormat(book) === typeFilter);
  } else if (typeFilter !== 'all') {
    list = list.filter(book => bookShelfCategory(book) === typeFilter);
  }
  if (statusFilter !== 'all') {
    list = list.filter(book => bookReadingStatus(shelf.progressMap[book.id]) === statusFilter);
  }
  const keyword = query.value.trim();
  if (keyword) {
    list = list.filter(book => matchesBookQuery(book, keyword));
  }
  return sortShelfBooks(list, sortKey, shelf.progressMap);
});

const shelfImportActive = computed(() => (
  activeNav.value === 'shelf' && !activeCollection.value && !query.value.trim()
  && libraryPreferences.value.typeFilter === 'all'
  && libraryPreferences.value.statusFilter === 'all'
  && importProgress.isRunning && !importProgress.targetId
));

// Tauri 的 Activity 结果回调只有一个槽位，文件与文件夹选择不能同时启动。
let nativeImportPending = false;
let pendingFileInputTargetId = null;
let pendingFolderInputTargetId = null;

function clearFileInputTarget() {
  pendingFileInputTargetId = null;
}

function clearFolderInputTarget() {
  pendingFolderInputTargetId = null;
}

async function openFilePicker(targetId = null) {
  if (importProgress.isRunning || nativeImportPending) return;
  const resolvedTargetId = targetId ?? shelf.activeCollectionId;
  const mode = importMode.value;
  const nativeImport = canUseNativeImport();
  if (nativeImport) {
    nativeImportPending = true;
    try {
      await importer.pickNativeFiles({ offerCollection: isCompact.value, targetId: resolvedTargetId, mode });
      return;
    } catch (err) {
      if (isNativeImportCancelled(err)) return;
      if (mode === 'reference') {
        console.warn('[HOMURA] 原位置入库选择失败', err);
        toast.error(t('无法读取原位置。请重新选择，或在「导入偏好」中关闭「原位置入库」后重试。'), { id: 'import-picker-error' });
        return;
      }
      if (!shouldFallbackNativeImport(err) || err?.nativeSavedCount > 0) {
        console.warn('[HOMURA] 原生文件选择失败', err);
        toast.error(
          err?.nativeSavedCount > 0
            ? t('部分文件已导入，其余文件读取失败，请选择剩余文件')
            : t('读取所选文件失败，请重新选择'),
          { id: 'import-picker-error' }
        );
        return;
      }
      console.warn('[HOMURA] 原生文件选择不可用，回退浏览器选择器', err);
    } finally {
      nativeImportPending = false;
    }
  }
  if (hasFileSystemAccess) {
    importer.pickFilesViaFSA({ offerCollection: isCompact.value, targetId: resolvedTargetId, retainHandle: !nativeImport });
    return;
  }
  pendingFileInputTargetId = resolvedTargetId;
  fileInput.value && fileInput.value.click();
}

async function openFolderPicker(targetId = null) {
  if (importProgress.isRunning || nativeImportPending || !canPickFolder) return;
  if (isCompact.value) importMenuOpen.value = false;
  const resolvedTargetId = (typeof targetId === 'string' ? targetId : null) ?? shelf.activeCollectionId;
  if (canUseNativeImport()) {
    const mode = importMode.value;
    nativeImportPending = true;
    try {
      await importer.pickNativeFolder(mode, { targetId: resolvedTargetId });
      return;
    } catch (err) {
      if (isNativeImportCancelled(err)) return;
      if (mode === 'reference') {
        toast.error(t('无法读取原位置。请重新选择，或在「导入偏好」中关闭「原位置入库」后重试。'), { id: 'import-picker-error' });
        return;
      }
      if (isAndroid || !shouldFallbackNativeImport(err)) {
        console.warn('[HOMURA] 原生文件夹导入失败', err);
        toast.error(t('读取所选文件夹失败，请重新选择'), { id: 'import-picker-error' });
        return;
      }
      console.warn('[HOMURA] 桌面原生文件夹选择不可用，回退浏览器选择器', err);
    } finally {
      nativeImportPending = false;
    }
  }
  await openBrowserFolderPicker(resolvedTargetId);
}

async function openBrowserFolderPicker(targetId = null) {
  try {
    if (window.showDirectoryPicker) {
      await importer.pickFolderViaFSA({ targetId });
      return;
    }
    pendingFolderInputTargetId = targetId ?? shelf.activeCollectionId;
    folderInput.value?.click();
  } catch (err) {
    console.warn('[HOMURA] 浏览器文件夹导入失败', err);
    toast.error(t('读取所选文件夹失败，请重新选择'), { id: 'import-picker-error' });
  }
}

async function onFileChange(event) {
  const input = event.target;
  const targetId = input === fileInput.value
    ? pendingFileInputTargetId ?? shelf.activeCollectionId
    : input === folderInput.value
      ? pendingFolderInputTargetId ?? shelf.activeCollectionId
      : shelf.activeCollectionId;
  if (input === fileInput.value) clearFileInputTarget();
  if (input === folderInput.value) clearFolderInputTarget();
  try {
    await importer.handleFiles(input.files, { offerCollection: isCompact.value, targetId, folderSelection: input.hasAttribute('webkitdirectory') });
  } finally {
    input.value = '';
  }
}

function pickFiles(targetId = null) {
  if (isCompact.value) importMenuOpen.value = false;
  openFilePicker(typeof targetId === 'string' ? targetId : null);
}

function retryFailedImport() {
  return importer.retryFailed()?.catch(err => {
    console.warn('[HOMURA] 重试导入中断', err);
  });
}

function onRailNav(key) {
  if (!['shelf', 'stats', 'favorite', 'settings'].includes(key)) return;
  if (bookDetailRef.value?.leaveDetail(() => onRailNav(key))) return;
  if (collectionDetailRef.value?.leaveDetail(() => onRailNav(key))) return;
  if (activeNav.value === 'settings') {
    if (key === 'settings') {
      if (!settingsDetailOpen.value) {
        pageScrollMemory.save('settings', 0);
        scrollAppToTop('smooth');
      }
      return;
    }
    if (settingsViewRef.value?.leaveDetail(() => onRailNav(key))) return;
  }
  const isSameDestination = key === activeNav.value && (key !== 'shelf' || !shelf.activeCollectionId);
  importMenuOpen.value = false;
  shelfFilterOpen.value = false;
  activeNav.value = key;
  if (key === 'settings') return;
  if (key === 'stats') {
    if (isSameDestination) {
      pageScrollMemory.save('stats', 0);
      scrollAppToTop('smooth');
    }
    return;
  }
  libraryView.value = key;
  shelfHomeRequest.value++;
  shelf.activeCollectionId = null;
  query.value = '';
  if (isSameDestination) {
    pageScrollMemory.save(currentScrollKey.value, 0);
    scrollAppToTop('smooth');
  }
}

// 全屏：F 快捷键与阅读器顶栏按钮共用 ui.toggleFullscreen()
// 走 Tauri 原生窗口全屏（Windows 的 WebView2 不接管网页全屏）；浏览器调试环境回退标准 Fullscreen API
// 切换后的窗口焦点由 Rust 端监听窗口事件恢复，见 src-tauri/src/lib.rs
function onFullscreenKeydown(e) {
  if (document.querySelector('dialog[open]')) return;
  // 书架页支持 Cmd/Ctrl + F 一键呼出搜索框
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
    if (!reader.currentBook && !readerOpening.value && !bookDetailOpen.value && !collectionDetailOpen.value && !bookShelfRef.value?.selecting && !isStandalonePage.value) {
      e.preventDefault();
      libraryHeaderRef.value?.openSearch?.();
    }
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key.toLowerCase() !== 'f') return;
  if (e.target && ['INPUT', 'TEXTAREA'].includes(e.target.tagName)) return;
  e.preventDefault();
  ui.toggleFullscreen();
}

function onShelfEscape(event) {
  if (event.defaultPrevented || event.isComposing || !bookShelfRef.value?.selecting) return;
  event.preventDefault();
  bookShelfRef.value.closeSelection();
}

async function dismissStartupSplash(onRemoved) {
  const splash = document.getElementById('homura-splash');
  if (!splash) {
    onRemoved();
    return;
  }

  const startedAt = window.__HOMURA_SPLASH_STARTED_AT__ || performance.now();
  const remaining = Math.max(0, SPLASH_MIN_DURATION - (performance.now() - startedAt));
  if (remaining > 0) {
    await new Promise(resolve => window.setTimeout(resolve, remaining));
  }

  // 先在不透明的遮罩下恢复滚动条占位，避免书架在淡出结束时突然变窄。
  document.documentElement.classList.remove('homura-splashing');
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  splash.classList.add('is-leaving');
  splash.setAttribute('aria-hidden', 'true');

  await new Promise(resolve => {
    let removed = false;
    let timer;
    const removeSplash = () => {
      if (removed) return;
      removed = true;
      window.clearTimeout(timer);
      splash.remove();
      onRemoved();
      resolve();
    };
    splash.addEventListener('transitionend', event => {
      if (event.target === splash && event.propertyName === 'opacity') removeSplash();
    });
    // prefers-reduced-motion 下没有 transitionend，用定时器兜底
    timer = window.setTimeout(removeSplash, 240);
  });
}

function canPresentStartupUpdate() {
  return !readerOpening.value
    && !reader.currentBook
    && !isStandalonePage.value
    && !bookDetailOpen.value
    && !collectionDetailOpen.value
    && !shelfFilterOpen.value
    && !importMenuOpen.value
    && !pendingDuplicate.value
    && !pendingShelfDialog.value
    && !updates.changelogOpen
    && !importProgress.isRunning
    && !document.querySelector('dialog[open]');
}

let pdfPreloadIdle;
let pdfPreloadTimer;

function cancelPdfPreload() {
  if (pdfPreloadIdle != null && typeof cancelIdleCallback === 'function') {
    cancelIdleCallback(pdfPreloadIdle);
    pdfPreloadIdle = undefined;
  }
  if (pdfPreloadTimer != null) {
    window.clearTimeout(pdfPreloadTimer);
    pdfPreloadTimer = undefined;
  }
}

function schedulePdfPreload() {
  cancelPdfPreload();
  if (appUnmounted || canUseNativePdf() || !shelf.library.some(book => resolveBookFormat(book) === 'pdf')) return;
  if (typeof requestIdleCallback === 'function') {
    pdfPreloadIdle = requestIdleCallback(() => {
      pdfPreloadIdle = undefined;
      if (!appUnmounted) preloadPdfjs();
    }, { timeout: 3000 });
  } else {
    pdfPreloadTimer = window.setTimeout(() => {
      pdfPreloadTimer = undefined;
      if (!appUnmounted) preloadPdfjs();
    }, 1500);
  }
}

function scheduleStartupUpdateCheck() {
  if (appUnmounted || settings.blockStartupUpdateCheck) return;
  window.clearTimeout(startupUpdateTimer);
  startupUpdateTimer = window.setTimeout(() => {
    startupUpdateTimer = undefined;
    if (appUnmounted || settings.blockStartupUpdateCheck) return;
    void updates.checkForUpdates({ startup: true, canPresent: canPresentStartupUpdate });
  }, STARTUP_UPDATE_DELAY);
}

function restoreSettingsFromHistory(event) {
  if (activeNav.value !== 'settings' && readSettingsSection(event.state)) activeNav.value = 'settings';
}

onMounted(async () => {
  window.addEventListener('popstate', restoreSettingsFromHistory);
  let savedTheme = 'deep-purple';
  let savedMode = 'light';
  try {
    savedTheme = localStorage.getItem('homura_theme_color') || 'deep-purple';
    savedMode = localStorage.getItem('homura_surface_mode') || 'light';
  } catch (e) {}

  theme.setThemeColor(savedTheme);
  theme.setSurfaceMode(savedMode, true);

  reader.measurerEl = measurerRef.value;
  ui.setCloseReaderBookDetailHandler(() => { bookDetailRef.value?.closeFromReader(); });
  window.addEventListener('keydown', onFullscreenKeydown);
  // 关窗 / 切后台时兜底刷写进度，防止防抖窗口内的最后一次翻页丢失
  uninstallProgressFlushHooks = installProgressFlushHooks(reader, shelf);

  try {
    // 书架上一次导入的作品会从 IndexedDB 里恢复；第一次使用才放示例书
    await Promise.all([shelf.loadLibrary(), statsStore.load()]);
  } finally {
    await dismissStartupSplash(shelf.scheduleCoverOptimization);
  }
  // 等启动页彻底退场、书架首帧稳定呈现后再检查并弹出更新，避免压在启动页和空白书架上。
  schedulePdfPreload();
  scheduleStartupUpdateCheck();
  void useSyncStore().initialize().catch(() => {});
});

onBeforeUnmount(() => {
  appUnmounted = true;
  if (readerLoadingToastActive) {
    toast.dismiss('reader-status');
    readerLoadingToastActive = false;
  }
  cancelPdfPreload();
  window.clearTimeout(startupUpdateTimer);
  readerErrorBack.cancel();
  readerOpenController?.abort();
  forgetBookCovers();
  uninstallProgressFlushHooks?.();
  clearLoadingGuard();
  ui.setCloseReaderBookDetailHandler(null);
  document.documentElement.removeAttribute('data-home-background');
  window.removeEventListener('keydown', onFullscreenKeydown);
  window.removeEventListener('popstate', restoreSettingsFromHistory);
});
</script>
