<template>
  <Transition name="island-dock">
    <div
      v-show="visible || !!surface || surfaceLeaving"
      ref="rootRef"
      class="desktop-island md-fab-pos"
    >
    <!-- 卡片切换复用外壳；胶囊展开和收起时才播放裁切动画。 -->
    <Transition
      name="island-surface"
      @before-leave="onSurfaceBeforeLeave"
      @after-leave="onSurfaceAfterLeave"
      @leave-cancelled="onSurfaceLeaveCancelled"
    >
      <div
        v-if="surface"
        ref="surfaceRef"
        class="desktop-island-surface"
        :class="{ 'is-update': surface === 'update', 'is-resizing': isResizing }"
        tabindex="-1"
        :style="{
          '--island-width': `${surfaceWidth}px`,
          '--trigger-width': `${triggerWidth}px`,
          '--island-action-width': `${buttonWidth}px`,
          '--enter-seed-width': `${enterSeedWidth}px`
        }"
        :role="surface === 'shelf' && shelfDialogDisplay?.kind === 'confirm' ? 'alertdialog' : 'dialog'"
        :aria-modal="surface === 'shelf' || surface === 'duplicate' ? 'true' : undefined"
        :aria-busy="surface === 'update' && (updateStatus === 'loading' || updateStatus === 'downloading') ? 'true' : undefined"
        aria-labelledby="desktop-island-title"
        aria-owns="homura-island-action"
      >
        <ReaderDrawerHeader
          prominent
          :title="surfaceTitle"
          title-id="desktop-island-title"
          :back-label="surface === 'shelf' && shelfDialogDisplay?.returnToImportMenu ? '返回添加内容' : ''"
          :close-label="surface === 'import' && importStatus === 'running' ? '收起，继续导入' : surface === 'update' && updates.isSeamlessDesktop && updateStatus === 'downloading' ? t('收起，后台继续下载') : '关闭'"
          :close-disabled="surface === 'duplicate' && !!duplicateDisplay?.busy || surface === 'update' && closingUpdate"
          :animate-title="surface === 'import'"
          @close="closeSurface"
          @back="emit('back-to-import-menu')"
        />

        <div :key="bodyKey" class="island-body" :class="{ 'md-drawer-tab-panel': contentTransition }">
          <ImportMenuContent
            v-if="surface === 'menu'"
            ref="menuContentRef"
            desktop
            @pick-files="emit('pick-files')"
            @pick-folder="emit('pick-folder')"
            @create-collection="emit('create-collection')"
          />

          <ImportProgressPanel
            v-else-if="surface === 'import'"
            ref="importPanelRef"
            desktop
            role="group"
            aria-labelledby="desktop-island-title"
            @retry="$emit('retry-failed')"
            @close="closeImport"
          />

          <DuplicateImportContent
            v-else-if="surface === 'duplicate'"
            ref="duplicateContentRef"
            desktop
            :pending="duplicateDisplay"
            @resolve="resolveImport"
          />

          <ShelfDialogContent
            v-else-if="surface === 'shelf'"
            ref="shelfContentRef"
            desktop
            :request="shelfDialogDisplay"
            @resolve="resolveShelfDialog"
          />

          <UpdateIslandPanel
            v-else-if="surface === 'update' && updateDisplay"
            ref="updatePanelRef"
            desktop
            :seamless="updates.isSeamlessDesktop"
            :installing="updates.isInstalling"
            v-bind="updateDisplay"
            @close="closeUpdate"
            @retry="updates.checkForUpdates"
            @changelog="updates.openChangelog"
            @download="updates.startUpdateDownload"
            @cancel-download="updates.cancelCurrentDownload"
            @install="updates.installDownloadedUpdate"
          />

          <TtsIslandPanel
            v-else-if="surface === 'tts'"
            ref="ttsPanelRef"
          />
        </div>

        <footer class="island-footer">
          <template v-if="surface === 'duplicate'">
            <button ref="skipButtonRef" type="button" class="md-surface-text-button" :disabled="duplicateDisplay?.busy" @click="resolveImport()">
              {{ duplicateDisplay?.batch ? t('跳过这批') : t('跳过此书') }}
            </button>
            <button type="button" class="md-surface-text-button" :disabled="duplicateDisplay?.busy" @click="resolveImport(DUPLICATE_SKIP_ALL)">
              {{ t('全部跳过') }}
            </button>
          </template>
          <template v-else-if="surface === 'shelf'">
            <button v-if="shelfDialogDisplay?.kind === 'confirm' || shelfDialogDisplay?.folders" ref="cancelButtonRef" type="button" class="md-surface-text-button" @click="resolveShelfDialog()">
              {{ t('取消') }}
            </button>
            <button v-if="shelfDialogDisplay?.kind === 'folder' && shelfDialogDisplay.folders?.length !== 0" type="button" class="md-surface-text-button" @click="resolveShelfDialog(false)">
              {{ t('直接导入') }}
            </button>
          </template>
          <template v-else-if="surface === 'import'">
            <button v-if="importStatus !== 'running' && importProgress.canRetry" type="button" class="md-surface-text-button" @click="closeImport">
              {{ t('清除结果') }}
            </button>
          </template>
          <template v-else-if="surface === 'update'">
            <button v-if="updateStatus === 'available'" type="button" class="md-surface-text-button" @click="closeUpdate">
              {{ t('稍后提醒') }}
            </button>
            <button v-if="updateStatus === 'available'" type="button" class="md-surface-text-button" @click="updatePanelRef?.openDetails()">
              {{ t('查看详情') }}
            </button>
            <button v-if="updateStatus === 'downloaded'" type="button" class="md-surface-text-button" @click="closeUpdate">
              {{ updates.isSeamlessDesktop ? t('稍后重启') : t('稍后安装') }}
            </button>
          </template>
          <template v-else-if="surface === 'tts'">
            <button type="button" class="md-surface-text-button" @click="stopTtsFromIsland">
              {{ t('停止') }}
            </button>
            <button type="button" class="md-surface-text-button" @click="openTtsBookFromIsland">
              {{ t('打开阅读') }}
            </button>
          </template>
        </footer>
      </div>
    </Transition>

    <div class="island-trigger-row">
      <Transition name="island-orb">
        <MdIconButton
          v-if="showTtsOrb"
          ref="ttsButtonRef"
          type="button"
          class="island-update-orb island-tts-orb"
          :class="{ 'is-playing': tts.isPlaying, 'is-error': tts.status === 'error' }"
          :aria-label="ttsOrbTitle"
          aria-haspopup="dialog"
          @click="openTtsSurface"
        >
          <MdIcon :name="tts.isPlaying ? 'graphic_eq' : 'headphones'" />
        </MdIconButton>
      </Transition>

      <Transition name="island-orb">
        <MdIconButton
          v-if="showUpdateOrb"
          ref="updateButtonRef"
          type="button"
          class="island-update-orb"
          :class="{
            'is-ready': updates.hasPendingInstall,
            'is-checking': updates.updateStatus === 'loading'
          }"
          :aria-label="updateOrbTitle"
          aria-haspopup="dialog"
          @click="openUpdate"
        >
          <MdIcon :name="updates.hasPendingInstall ? 'check' : 'update'" />
          <span v-if="!updates.hasPendingInstall" class="island-update-dot" aria-hidden="true"></span>
        </MdIconButton>
      </Transition>

      <span
        class="island-trigger-spacer"
        :class="{ 'is-collapsed': !!surface }"
        :style="{ '--trigger-slot-width': `${triggerWidth}px` }"
        aria-hidden="true"
      ></span>
    </div>

    <!-- 导入胶囊、进度圆环和卡片主行动共用这颗按钮，卡片只让出右下角操作位。 -->
    <button
      id="homura-island-action"
      ref="importButtonRef"
      type="button"
      class="island-import-trigger"
      :class="{
        'is-ring': showProgressRing && !actionFaceShown,
        'is-failed': importProgress.status !== 'idle' && importProgress.hasFailures && !actionFaceShown,
        'is-card-position': !!surface,
        'is-card-primary': actionFaceShown && heldAction?.variant === 'primary',
        'is-card-tonal': actionFaceShown && heldAction?.variant === 'tonal',
        'is-card-danger': actionFaceShown && heldAction?.variant === 'danger',
        'is-docking': surfaceLeaving
      }"
      :style="{ width: `${buttonWidth}px` }"
      :aria-label="buttonLabel"
      :aria-haspopup="buttonHasPopup"
      :aria-expanded="buttonExpanded"
      :disabled="buttonDisabled"
      @click="onImportClick"
    >
      <span
        class="island-action-face"
        :class="{ 'is-visible': actionFaceShown }"
        aria-hidden="true"
      >
        <MdIcon v-if="heldAction?.icon" :name="heldAction.icon" />
        <span>{{ heldAction?.label || '' }}</span>
      </span>

      <span
        class="island-import-layer"
        :class="{ 'is-hidden': importProgress.status !== 'idle' || actionFaceShown }"
        aria-hidden="true"
      >
        <MdIcon name="upload_file" filled />
        <span>{{ t('导入') }}</span>
      </span>
      <span
        class="island-import-layer"
        :class="{ 'is-hidden': !showProgressRing || actionFaceShown }"
        aria-hidden="true"
      >
        <svg class="island-ring" viewBox="0 0 44 44">
          <circle class="island-ring-track" cx="22" cy="22" r="18"></circle>
          <circle
            class="island-ring-value"
            cx="22"
            cy="22"
            r="18"
            :stroke-dasharray="ringLength"
            :stroke-dashoffset="ringOffset"
          ></circle>
        </svg>
        <MdIcon
          v-if="importProgress.status === 'cancelled'"
          name="close"
          class="island-ring-icon"
        />
        <span v-else class="island-ring-number">{{ importProgress.done }}</span>
      </span>
      <span
        class="island-import-layer"
        :class="{ 'is-hidden': importProgress.status !== 'done' || actionFaceShown }"
        aria-hidden="true"
      >
        <MdIcon :name="importProgress.hasFailures ? 'warning' : 'check'" />
        <span>{{ importProgress.hasFailures ? t('失败 {0}', { 0: importProgress.failed }) : t('完成') }}</span>
      </span>
    </button>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch
} from 'vue';
import { useImportProgressStore } from '../stores/importProgress.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUpdateStore } from '../stores/updates.ts';
import { releaseUnusedImportReferences } from '../services/bookRepository.ts';
import { useShelfDialogs } from '../composables/useShelfDialogs.ts';
import { usePanelResizeTransition } from '../composables/usePanelResizeTransition.ts';
import { DUPLICATE_SKIP_ALL, useDuplicateImport } from '../composables/useDuplicateImport.ts';
import DuplicateImportContent from './DuplicateImportContent.vue';
import ShelfDialogContent from './ShelfDialogContent.vue';
import ImportProgressPanel from './ImportProgressPanel.vue';
import ImportMenuContent from './ImportMenuContent.vue';
import TtsIslandPanel from './TtsIslandPanel.vue';
import UpdateIslandPanel from './UpdateIslandPanel.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import ReaderDrawerHeader from './ReaderDrawerHeader.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  activeNav: { type: String, default: 'shelf' },
  visible: { type: Boolean, default: true },
  detailOpen: { type: Boolean, default: false }
});
const emit = defineEmits(['create-collection', 'pick-files', 'pick-folder', 'retry-failed', 'back-to-import-menu']);

const importProgress = useImportProgressStore();
const tts = useTtsStore();
const updates = useUpdateStore();
const { pendingShelfDialog, resolveShelfDialog } = useShelfDialogs();
const { pendingDuplicate, resolveImport } = useDuplicateImport();

const rootRef = shallowRef<HTMLElement | null>(null);
const surfaceRef = shallowRef<HTMLElement | null>(null);
const menuContentRef = shallowRef<InstanceType<typeof ImportMenuContent> | null>(null);
const importPanelRef = shallowRef<InstanceType<typeof ImportProgressPanel> | null>(null);
const duplicateContentRef = shallowRef<InstanceType<typeof DuplicateImportContent> | null>(null);
const shelfContentRef = shallowRef<InstanceType<typeof ShelfDialogContent> | null>(null);
const ttsPanelRef = shallowRef<InstanceType<typeof TtsIslandPanel> | null>(null);
const updatePanelRef = shallowRef<InstanceType<typeof UpdateIslandPanel> | null>(null);
const importButtonRef = shallowRef<HTMLButtonElement | null>(null);
const ttsButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const updateButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const ttsOpen = ref(false);
const skipButtonRef = shallowRef<HTMLButtonElement | null>(null);
const cancelButtonRef = shallowRef<HTMLButtonElement | null>(null);

const menuOpen = defineModel('menuOpen', { type: Boolean, required: true });
const restoreFocusTarget = shallowRef<HTMLElement | null>(null);
type IslandAction = { label: string; icon: string; variant: string; disabled: boolean };
const heldAction = shallowRef<IslandAction | null>(null);
const actionFaceShown = ref(false);
const surfaceLeaving = ref(false);
const enterSeedWidth = ref(104);
const closingUpdate = ref(false);
let lastSurface: typeof activeSurface.value = null;
let importToDismiss: { startedAt: number; finishedAt: number } | null = null;
let actionFaceTimer = 0;
let focusFrame = 0;

const updatePending = computed(() => (
  !updates.backgroundDownloading
  && (
    updates.hasNewRelease
    || updates.hasPendingInstall
    || ['available', 'downloading', 'downloaded', 'download-error'].includes(updates.updateStatus)
  )
));
const importSurfaceOpen = computed(() => (
  importProgress.status !== 'idle' && importProgress.expanded
));
const updatePayload = computed(() => ({
  status: updates.updateStatus,
  release: updates.latestRelease,
  currentVersion: updates.appVersion,
  packageInfo: updates.updatePackage,
  error: (updates.updateError ?? null) as Record<string, unknown> | null,
  download: updates.downloadState,
  downloadError: (updates.downloadError ?? null) as Record<string, unknown> | null
}));
const updateDisplay = computed<typeof updatePayload.value | undefined>(previous => (
  updates.updateDialogOpen && !closingUpdate.value ? updatePayload.value : previous
));
const updateStatus = computed(() => updateDisplay.value?.status);
const importStatus = computed<string>(previous => (
  importSurfaceOpen.value
    ? (importPanelRef.value?.displayStatus ?? importProgress.status)
    : previous ?? importProgress.status
));
const activeSurface = computed(() => {
  if (pendingDuplicate.value) return 'duplicate';
  if (pendingShelfDialog.value && !props.detailOpen) return 'shelf';
  if (menuOpen.value && importProgress.status === 'idle') return 'menu';
  if (importSurfaceOpen.value) return 'import';
  if (updates.updateDialogOpen && props.activeNav !== 'settings' && props.activeNav !== 'stats') return 'update';
  if (ttsOpen.value && tts.isActive) return 'tts';
  return null;
});
const surface = shallowRef(activeSurface.value);
let closeFrame = 0;
const shelfDialogDisplay = computed<typeof pendingShelfDialog.value>(previous => (
  pendingShelfDialog.value ?? (surface.value === 'shelf' ? previous : null) ?? null
));
const duplicateDisplay = computed<typeof pendingDuplicate.value>(previous => (
  pendingDuplicate.value ?? (surface.value === 'duplicate' ? previous : null) ?? null
));
const cardPage = computed<string | undefined>(previous => {
  if (!activeSurface.value && surface.value) return previous;
  if (surface.value === 'duplicate') return duplicateDisplay.value?.batch ? 'duplicate-batch' : 'duplicate';
  if (surface.value === 'shelf') {
    const request = shelfDialogDisplay.value;
    return `shelf-${request?.kind}-${request?.title}`;
  }
  if (surface.value === 'import') return `import-${importStatus.value}`;
  if (surface.value === 'update') return `update-${updateStatus.value}`;
  return surface.value ?? undefined;
});
const bodyKey = computed(() => (surface.value === 'import' ? 'import' : cardPage.value));
const { isResizing } = usePanelResizeTransition(surfaceRef, () => cardPage.value);
const contentTransition = ref(false);
const surfaceWidth = computed(() => (
  surface.value === 'menu' || surface.value === 'import' ? 384 : 416
));
const surfaceTitle = computed(() => {
  if (surface.value === 'menu') return t('添加内容');
  if (surface.value === 'shelf') return shelfDialogDisplay.value?.title || t('合集管理');
  if (surface.value === 'duplicate') return t('发现同名书本');
  if (surface.value === 'tts') return t('正在听书');
  if (surface.value === 'import') {
    if (importStatus.value === 'running') return t('正在导入');
    if (importStatus.value === 'cancelled') return t('导入已停止');
    return t('导入结果');
  }
  return t('软件更新');
});
const showProgressRing = computed(() => (
  importProgress.status === 'running' || importProgress.status === 'cancelled'
));
const triggerWidth = computed(() => (showProgressRing.value ? 56 : 104));
const showTtsOrb = computed(() => (
  tts.isActive
  && !surface.value
  && !importSurfaceOpen.value
));
const ttsOrbTitle = computed(() => (
  tts.bookTitle
    ? (tts.isPlaying ? t('正在听书：{0}', { 0: tts.bookTitle }) : t('已暂停听书：{0}', { 0: tts.bookTitle }))
    : t('正在听书')
));
const showUpdateOrb = computed(() => (
  props.activeNav !== 'settings'
  && props.activeNav !== 'stats'
  && updatePending.value
  && !surface.value
  && !importSurfaceOpen.value
));
const ringLength = 2 * Math.PI * 18;
const ringOffset = computed(() => ringLength * (1 - importProgress.percent / 100));
const updateOrbTitle = computed(() => (
  updates.hasPendingInstall
    ? (updates.isSeamlessDesktop ? t('新版本已就绪，点击重启更新') : t('更新已下载，打开安装'))
    : updates.updateStatus === 'download-error'
      ? t('更新下载失败，打开重试')
      : updates.updateStatus === 'error'
        ? t('更新检查失败，打开重试')
        : t('有新版本可用')
));
const importButtonTitle = computed(() => {
  if (importProgress.status === 'idle') return t('导入作品');
  if (importProgress.status === 'running') return t('导入进度 {0} / {1}', { 0: importProgress.done, 1: importProgress.total });
  if (importProgress.status === 'cancelled') return t('导入已停止');
  return importProgress.hasFailures ? t('导入完成，有失败项') : t('导入完成');
});
const importButtonLabel = computed(() => {
  if (importProgress.status === 'idle') return t('导入作品');
  return `${importButtonTitle.value}，${importProgress.expanded ? t('收起进度详情') : t('展开进度详情')}`;
});
const activeContent = computed(() => {
  if (surface.value === 'menu') return menuContentRef.value;
  if (surface.value === 'import') return importPanelRef.value;
  if (surface.value === 'duplicate') return duplicateContentRef.value;
  if (surface.value === 'shelf') return shelfContentRef.value;
  if (surface.value === 'tts') return ttsPanelRef.value;
  if (surface.value === 'update') return updatePanelRef.value;
  return null;
});
const activeAction = computed(() => activeContent.value?.primaryAction ?? null);
const buttonWidth = computed(() => {
  if (!surface.value || !actionFaceShown.value || !heldAction.value) {
    return showProgressRing.value ? 56 : 104;
  }
  // 当前字号下中文字宽约 13.2px，用估算宽度让胶囊到卡片动作的尺寸过渡连续。
  const labelLength = [...String(heldAction.value.label || '')].length;
  const iconWidth = heldAction.value.icon ? 20 : 0;
  const iconGap = heldAction.value.icon ? 7 : 0;
  const minWidth = surface.value === 'import' ? 126 : 104;
  const actionWidth = Math.ceil(30 + iconWidth + iconGap + labelLength * 13.2);
  return Math.min(Math.floor(surfaceWidth.value * 0.58), Math.max(minWidth, actionWidth));
});
const buttonLabel = computed(() => (
  actionFaceShown.value ? heldAction.value?.label || t('处理中') : importButtonLabel.value
));
const buttonHasPopup = computed(() => {
  if (actionFaceShown.value) return undefined;
  return 'dialog';
});
const buttonExpanded = computed(() => {
  if (actionFaceShown.value) return undefined;
  if (surface.value === 'menu') return true;
  return importProgress.status !== 'idle' && importProgress.expanded;
});
const buttonDisabled = computed(() => (
  actionFaceShown.value
  && !surfaceLeaving.value
  && (!!activeAction.value?.disabled || (surface.value === 'update' && closingUpdate.value))
));

function openTtsSurface() {
  if (activeSurface.value || surfaceLeaving.value || !tts.isActive) return;
  ttsOpen.value = true;
}

function stopTtsFromIsland() {
  ttsOpen.value = false;
  void tts.stop();
}

function openTtsBookFromIsland() {
  ttsOpen.value = false;
  void tts.openListeningBookInReader();
}

function openUpdate() {
  if (activeSurface.value || surfaceLeaving.value) return;
  updates.openUpdateDialog();
}

function onImportClick() {
  if (surface.value) {
    if (activeSurface.value === surface.value && !surfaceLeaving.value) runActiveAction();
    return;
  }
  if (surfaceLeaving.value) return;
  if (importProgress.status === 'idle') {
    menuOpen.value = !menuOpen.value;
    return;
  }
  importProgress.toggleExpanded(!importProgress.expanded);
}

function runActiveAction() {
  if (!activeAction.value || buttonDisabled.value) return;
  activeContent.value?.runPrimaryAction?.();
}

function closeSurface() {
  if (activeSurface.value === 'menu') menuOpen.value = false;
  else if (activeSurface.value === 'duplicate' && !pendingDuplicate.value?.busy) resolveImport();
  else if (activeSurface.value === 'shelf') {
    if (pendingShelfDialog.value?.returnToImportMenu) emit('back-to-import-menu');
    else resolveShelfDialog();
  } else if (activeSurface.value === 'import') importProgress.toggleExpanded(false);
  else if (activeSurface.value === 'tts') ttsOpen.value = false;
  else if (activeSurface.value === 'update') void closeUpdate();
}

function closeImport() {
  if (activeSurface.value !== 'import' || importProgress.isRunning) return;
  importToDismiss = { startedAt: importProgress.startedAt, finishedAt: importProgress.finishedAt };
  importProgress.toggleExpanded(false);
}

function finishImportDismissal() {
  const result = importToDismiss;
  importToDismiss = null;
  if (result && !importProgress.expanded && !importProgress.isRunning
    && importProgress.startedAt === result.startedAt && importProgress.finishedAt === result.finishedAt) {
    const files = importProgress.retryFiles as Array<File & { nativeReference?: string }>;
    const references = files.flatMap(file => file.nativeReference ? [file.nativeReference] : []);
    importProgress.dismiss();
    if (references.length) {
      void releaseUnusedImportReferences(references).catch(error => {
        console.warn('[HOMURA] 释放未使用的导入授权失败', error);
      });
    }
  }
}

async function closeUpdate() {
  if (!updates.updateDialogOpen || closingUpdate.value) return;
  closingUpdate.value = true;
  try {
    await updates.closeUpdateDialog();
  } finally {
    closingUpdate.value = false;
  }
}

function clearActionFaceTimer() {
  window.clearTimeout(actionFaceTimer);
  actionFaceTimer = 0;
}

function releaseActionFace() {
  clearActionFaceTimer();
  if (surface.value) return;
  actionFaceShown.value = false;
  heldAction.value = null;
}

function syncActiveAction() {
  const action = activeAction.value;
  if (!action || !surface.value) return;
  clearActionFaceTimer();
  heldAction.value = action;
  actionFaceShown.value = true;
}

function scheduleActionFaceRelease() {
  clearActionFaceTimer();
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    releaseActionFace();
    return;
  }
  actionFaceTimer = window.setTimeout(releaseActionFace, 140);
}

function onSurfaceLeaveCancelled(element: Element) {
  (element as HTMLElement).inert = false;
  clearActionFaceTimer();
  surfaceLeaving.value = false;
  syncActiveAction();
}

function onSurfaceBeforeLeave(element: Element) {
  (element as HTMLElement).inert = true;
}

function captureEnterSeed() {
  const button = importButtonRef.value;
  const width = button?.isConnected ? Math.round(button.offsetWidth) : triggerWidth.value;
  enterSeedWidth.value = width || triggerWidth.value;
}

function onSurfaceAfterLeave() {
  if (surface.value) return;
  clearActionFaceTimer();
  surfaceLeaving.value = false;
  releaseActionFace();
  finishImportDismissal();
  void restoreSurfaceFocus();
}

function focusImportWhenReady(remaining = 5) {
  const trigger = importButtonRef.value;
  if (!trigger?.isConnected || surface.value) return;
  if (!trigger.closest('[inert]') && !trigger.disabled) {
    trigger.focus({ preventScroll: true });
    return;
  }
  if (remaining > 0) focusFrame = requestAnimationFrame(() => focusImportWhenReady(remaining - 1));
}

function externalFocus() {
  const active = document.activeElement;
  return active instanceof HTMLElement && active.isConnected && active !== document.body
    && !rootRef.value?.contains(active) ? active : null;
}

async function restoreSurfaceFocus() {
  await nextTick();
  if (activeSurface.value || surface.value || !rootRef.value?.isConnected) return;
  const opener = restoreFocusTarget.value;
  restoreFocusTarget.value = null;
  if (externalFocus() || updates.changelogOpen) return;
  const updateButton = updateButtonRef.value?.button;
  const ttsButton = ttsButtonRef.value?.button;
  const target = opener?.isConnected && !opener.closest(':disabled, [inert]')
    ? opener
    : lastSurface === 'update'
      ? updateButton
      : lastSurface === 'tts'
        ? ttsButton
        : null;
  if (target?.isConnected) target.focus({ preventScroll: true });
  else focusImportWhenReady();
}

async function focusSurface(key: string) {
  await nextTick();
  if (cardPage.value !== key || activeSurface.value !== surface.value || rootRef.value?.closest('[inert]')) return;
  if (surface.value === 'duplicate') {
    duplicateContentRef.value?.focusInitial(skipButtonRef.value);
    return;
  }
  if (surface.value === 'shelf') {
    if (!await shelfContentRef.value?.focusInitial(cancelButtonRef.value)) {
      if (cardPage.value === key) {
        surfaceRef.value?.querySelector<HTMLElement>('.md-drawer-header button')?.focus({ preventScroll: true });
      }
    }
    return;
  }
  if (surface.value === 'update') {
    const active = externalFocus();
    if (active?.matches('input, textarea, select') || active?.isContentEditable) return;
    updatePanelRef.value?.focusInitial(importButtonRef.value);
    return;
  }
  if (surface.value === 'import') {
    importPanelRef.value?.focusInitial(importButtonRef.value);
  } else if (surface.value === 'tts') {
    ttsPanelRef.value?.focusInitial(importButtonRef.value);
  } else if (surface.value === 'menu') {
    menuContentRef.value?.focusInitial();
  }
}

function focusableElements(): HTMLElement[] {
  if (!surfaceRef.value) return [];
  const elements = [...surfaceRef.value.querySelectorAll<HTMLElement>(
    'button, input, select, textarea, a[href], [tabindex]'
  )].filter(element => element.tabIndex >= 0 && !element.closest(':disabled, [hidden], [inert]'));
  if (
    surface.value
    && importButtonRef.value
    && !importButtonRef.value.disabled
  ) {
    elements.push(importButtonRef.value);
  }
  return elements;
}

function onKeydown(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || (!activeSurface.value && !surface.value && !surfaceLeaving.value)
    || rootRef.value?.closest('[inert]') || document.querySelector('dialog[open]')) return;
  if (props.detailOpen && !rootRef.value?.contains(event.target as Node)) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat && activeSurface.value === surface.value) closeSurface();
    return;
  }

  if (event.key !== 'Tab' || !activeSurface.value || activeSurface.value !== surface.value) return;
  const active = document.activeElement;
  if (!rootRef.value?.contains(active) && surface.value === 'update') return;
  const elements = focusableElements();
  if (!elements.length) return;
  const first = elements[0];
  const last = elements[elements.length - 1];
  if (event.shiftKey && (active === first || !elements.includes(active as HTMLElement))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !elements.includes(active as HTMLElement))) {
    event.preventDefault();
    first.focus();
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (rootRef.value?.contains(event.target as Node) || rootRef.value?.closest('[inert]')
    || document.querySelector('dialog[open]')) return;
  if (activeSurface.value === 'shelf' || (activeSurface.value === 'update' && updateStatus.value === 'downloading')) return;
  closeSurface();
}

watch(activeSurface, nextSurface => {
  cancelAnimationFrame(closeFrame);
  cancelAnimationFrame(focusFrame);
  if (nextSurface) {
    lastSurface = nextSurface;
    const opener = externalFocus();
    if (opener) restoreFocusTarget.value = opener;
    surface.value = nextSurface;
    if (nextSurface === 'import') importToDismiss = null;
    else if (importToDismiss) void nextTick(finishImportDismissal);
  } else if (surface.value) {
    // 同名确认队列可能在同一帧内交出下一张卡片。
    closeFrame = requestAnimationFrame(() => { surface.value = null; });
  }
}, { immediate: true });

watch(
  () => importProgress.isAutoDismissable && !importProgress.expanded && !surfaceLeaving.value,
  (autoDismiss, _, onCleanup) => {
    if (!autoDismiss) return;
    const timer = window.setTimeout(() => {
      if (!rootRef.value?.contains(document.activeElement)) importProgress.dismiss();
    }, 8000);
    onCleanup(() => window.clearTimeout(timer));
  },
  { immediate: true }
);

const confirmation = computed(() => {
  if (surface.value === 'duplicate') return pendingDuplicate.value;
  if (surface.value === 'shelf') return pendingShelfDialog.value;
  return null;
});
watch([cardPage, confirmation], ([page], [previous]) => {
  const sameImportSurface = !!page && !!previous && page.startsWith('import-') && previous.startsWith('import-');
  if (page !== previous) contentTransition.value = !!page && !!previous && !sameImportSurface;
  if (page) void focusSurface(page);
}, { immediate: true });

watch(
  () => importProgress.status,
  () => {
    if (importProgress.status !== 'idle') ttsOpen.value = false;
  }
);
watch(
  () => tts.isActive,
  active => {
    if (!active) ttsOpen.value = false;
  }
);
watch(
  () => props.activeNav,
  () => {
    menuOpen.value = false;
  }
);

watch(activeAction, value => {
  if (!value) return;
  syncActiveAction();
}, { immediate: true });

watch(() => !!surface.value, open => {
  if (open) {
    clearActionFaceTimer();
    surfaceLeaving.value = false;
    captureEnterSeed();
    return;
  }
  surfaceRef.value?.style.setProperty('--trigger-width', `${triggerWidth.value}px`);
  surfaceLeaving.value = true;
  scheduleActionFaceRelease();
}, { flush: 'sync' });

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown);
  window.addEventListener('keydown', onKeydown, true);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(closeFrame);
  cancelAnimationFrame(focusFrame);
  finishImportDismissal();
  clearActionFaceTimer();
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  window.removeEventListener('keydown', onKeydown, true);
  const opener = restoreFocusTarget.value;
  if (opener?.isConnected && !externalFocus()) {
    void nextTick(() => {
      if (document.activeElement === document.body && !opener.closest(':disabled, [inert]')) {
        opener.focus({ preventScroll: true });
      }
    });
  }
});
</script>

<style scoped>
.desktop-island {
  font-variant-numeric: tabular-nums;
  --island-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
  --island-morph-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --island-morph-duration: 480ms;
  display: flex;
  align-items: flex-end;
  min-height: 56px;
  transform-origin: 100% 100%;
}

.island-trigger-row {
  position: relative;
  z-index: 0;
  display: flex;
  flex: none;
  align-items: center;
  gap: 14px;
}

.island-trigger-spacer {
  display: block;
  width: var(--trigger-slot-width, 104px);
  height: 56px;
  flex: none;
  transition: width var(--md-duration-medium) var(--md-ease-emphasized);
}

.island-trigger-spacer.is-collapsed {
  width: 0;
}

.island-update-orb,
.island-import-trigger {
  --island-trigger-shadow:
    0 2px 4px -2px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent),
    0 6px 16px -8px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent);
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  height: 56px;
  padding: 0;
  border: 0;
  transition:
    width 420ms var(--island-morph-ease),
    right 420ms var(--island-morph-ease) 50ms,
    bottom 420ms var(--island-morph-ease) 50ms,
    border-radius 380ms var(--island-morph-ease),
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    color var(--md-duration-short) var(--md-ease-emphasized),
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized),
    box-shadow 220ms var(--md-ease-emphasized);
}

.island-update-orb {
  --icon-button-background: var(--md-secondary-container);
  --icon-button-shadow: var(--island-trigger-shadow);
  position: relative;
  width: 56px;
  border-radius: 50%;
  color: var(--md-on-secondary-container);
}

.island-update-orb.is-ready {
  --icon-button-background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.island-tts-orb.is-playing {
  --icon-button-background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.island-tts-orb.is-error {
  --icon-button-background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.island-tts-orb.is-playing :deep(.md3-icon) {
  animation: island-tts-pulse 1.6s ease-in-out infinite;
}

.island-update-orb.is-checking :deep(.md3-icon) {
  animation: island-update-turn 1.2s linear infinite;
}

.island-update-orb :deep(.md3-icon) {
  width: 21px;
  height: 21px;
  font-size: 21px;
}

.island-update-dot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 7px;
  height: 7px;
  border: 1.5px solid var(--md-secondary-container);
  border-radius: 50%;
  background: var(--md-primary);
}

.island-import-trigger {
  position: absolute;
  right: 0;
  bottom: 0;
  z-index: 3;
  width: 104px;
  overflow: hidden;
  border-radius: 28px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  box-shadow: var(--island-trigger-shadow);
  transform-origin: center;
}

.island-import-trigger.is-card-position {
  right: 20px;
  bottom: 20px;
}

/* 真正关闭卡片时先快速归位到锚点，再让卡片裁切收进这颗按钮；
   卡片之间切换不套用这段更快的位移，避免按钮在切换首帧抖一下。 */
.island-import-trigger.is-docking {
  pointer-events: none;
  transition:
    right 180ms var(--island-morph-ease),
    bottom 180ms var(--island-morph-ease),
    width 180ms var(--island-morph-ease),
    border-radius 180ms var(--island-morph-ease),
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    color var(--md-duration-short) var(--md-ease-emphasized),
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized),
    box-shadow 180ms var(--md-ease-emphasized);
}

.island-import-trigger.is-ring {
  width: 56px;
  border-radius: 50%;
}

.island-import-trigger.is-failed {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.island-import-trigger.is-card-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  box-shadow: none;
}

.island-import-trigger.is-card-tonal {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow: none;
}

.island-import-trigger.is-card-danger {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  box-shadow: none;
}

.island-import-trigger:disabled {
  opacity: 0.38;
  cursor: default;
}

.island-import-trigger:not(:disabled):active {
  transform: scale(0.96);
}

.island-action-face {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  padding: 0 13px;
  opacity: 0;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.25;
  pointer-events: none;
  transform: scale(0.9);
  transition:
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-medium) var(--md-ease-emphasized);
}

.island-action-face.is-visible {
  opacity: 1;
  transform: none;
}

.island-action-face > span {
  min-width: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.island-action-face :deep(.md3-icon) {
  width: 20px;
  height: 20px;
  font-size: 20px;
  flex: none;
}

.island-import-layer {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 9px;
  font-size: 13px;
  font-weight: 650;
  transition:
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-short) var(--md-ease-emphasized);
}

.island-import-layer > span {
  white-space: nowrap;
}

.island-import-layer :deep(.md3-icon) {
  width: 20px;
  height: 20px;
  font-size: 20px;
}

.island-import-layer.is-hidden {
  opacity: 0;
  transform: scale(0.76);
  transition-duration: 120ms;
  pointer-events: none;
}

.island-import-layer:not(.is-hidden) {
  transition-delay: 70ms;
}

.island-ring {
  position: absolute;
  inset: 6px;
  width: 44px;
  height: 44px;
  transform: rotate(-90deg);
}

.island-ring-track,
.island-ring-value {
  fill: none;
  stroke-width: 3;
}

.island-ring-track {
  stroke: color-mix(in oklab, var(--md-on-primary-container) 16%, transparent);
}

.island-ring-value {
  stroke: var(--md-primary);
  stroke-linecap: round;
  transition: stroke-dashoffset var(--md-duration-short) var(--md-ease-emphasized);
}

.island-import-trigger.is-failed .island-ring-track {
  stroke: color-mix(in oklab, var(--md-on-error-container) 18%, transparent);
}

.island-import-trigger.is-failed .island-ring-value {
  stroke: var(--md-error);
}

.island-ring-number,
.island-ring-icon {
  position: relative;
  z-index: 1;
}

.island-ring-number {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  font-weight: 700;
}

.island-ring-icon {
  width: 18px;
  height: 18px;
  font-size: 18px;
}

.desktop-island-surface {
  position: absolute;
  right: 0;
  bottom: 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  width: var(--island-width);
  max-width: calc(100vw - 56px);
  max-height: calc(100dvh - 52px);
  overflow: hidden;
  outline: none;
  clip-path: inset(-80px -80px -80px -80px round 28px);
  border-radius: 28px;
  background: color-mix(in oklab, var(--md-surface-container) 65%, var(--md-surface-low));
  color: var(--md-on-surface);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent),
    0 16px 42px -16px color-mix(in oklab, var(--md-shadow-color-soft) 45%, transparent);
  transform-origin: 100% 100%;
}

.desktop-island-surface.is-update {
  max-height: min(680px, calc(100dvh - 52px));
}

/* 切到较矮的卡片时，由动画控制高度，避免新卡片的上限提前截断首帧。 */
.desktop-island-surface.is-resizing {
  max-height: none;
}

:global([data-mode="dark"] .desktop-island-surface) {
  box-shadow:
    0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 60%, transparent),
    0 14px 38px -12px var(--md-shadow-color-soft);
}

.desktop-island-surface :deep(.md-drawer-header.is-prominent) {
  min-height: 76px;
  padding: 16px 20px 12px;
}

.desktop-island-surface :deep(.md-drawer-title) { overflow-wrap: anywhere; }
.island-body {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0 20px 4px;
  scrollbar-width: thin;
}

.is-resizing > .island-body { scrollbar-width: none; }
.is-resizing > .island-body::-webkit-scrollbar { display: none; }

.island-body :deep(.md-mobile-sheet-card) {
  margin-bottom: 10px;
  border-radius: 22px;
}

.island-body :deep(.md-mobile-sheet-card:last-child) { margin-bottom: 0; }
.island-body :deep(.md-mobile-sheet-label) { margin: 14px 14px 7px; }
.island-body :deep(.md-mobile-sheet-label:first-child) { margin-top: 3px; }
.island-body :deep(.md-mobile-sheet-row) {
  min-height: 62px;
  gap: 12px;
  padding: 10px 16px;
}
.island-body :deep(.md-mobile-sheet-row + .md-mobile-sheet-row::before) { inset-inline: 52px 16px; }
.island-body :deep(.md-mobile-sheet-icon) {
  width: 24px;
  height: 24px;
  flex-basis: 24px;
  border-radius: 0;
  background: transparent;
}
.island-body :deep(.md-mobile-sheet-icon.is-accent) {
  background: transparent;
  color: var(--md-primary);
}
.island-body :deep(.md-mobile-sheet-icon.is-danger) {
  background: transparent;
  color: var(--md-error);
}
.island-body :deep(.md-mobile-sheet-field) {
  height: 46px;
  border-radius: 13px;
  font-size: 14px;
}
.island-body :deep(button.md-mobile-sheet-row:focus-visible) {
  outline: 2px solid var(--md-primary);
  outline-offset: -3px;
}

.island-footer {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-content: center;
  align-items: center;
  min-height: 88px;
  padding: 12px calc(28px + var(--island-action-width)) 20px 20px;
}

.island-footer .md-surface-text-button {
  min-height: 44px;
  padding-inline: 9px;
  font-size: 12px;
  overflow-wrap: anywhere;
}

.island-surface-enter-active {
  z-index: 2;
  transition:
    clip-path var(--island-morph-duration) var(--island-morph-ease),
    transform var(--island-morph-duration) var(--island-spring),
    filter 220ms ease;
  will-change: clip-path, transform, filter;
}

.island-surface-enter-active > :not(.md-drawer-tab-panel) {
  animation: island-content-in 420ms var(--island-spring) 50ms both;
}

.island-surface-leave-active {
  transition:
    /* 先让按钮归位到右下角锚点，卡片再收进同一个矩形，避免错开 20px 露出角。 */
    clip-path 360ms var(--island-morph-ease) 180ms,
    box-shadow 220ms var(--md-ease-emphasized) 180ms,
    transform 240ms var(--md-ease-emphasized),
    filter 200ms ease 180ms;
  pointer-events: none;
  will-change: clip-path, filter;
}

.island-surface-leave-active > * {
  opacity: 0;
  transform: scale(0.97);
  filter: blur(3px);
  transition:
    opacity 150ms linear 140ms,
    transform 220ms var(--md-ease-emphasized),
    filter 180ms ease;
}

.island-surface-enter-from {
  /* 56 × 56 种子在 28px 圆角下已经是圆，不要过渡到 999px 把整张卡变成白球。 */
  border-radius: 28px;
  clip-path: inset(
    calc(100% - 56px) 0 0
    calc(100% - var(--enter-seed-width, var(--trigger-width, 104px)))
    round 28px
  );
  filter: blur(0.6px);
  transform: scale(0.985);
}

.island-surface-leave-to {
  border-radius: 28px;
  box-shadow: none;
  clip-path: inset(
    calc(100% - 56px)
    0
    0
    calc(100% - var(--trigger-width, 104px))
    round 28px
  );
  filter: blur(0.35px);
}

.island-orb-enter-active,
.island-orb-leave-active {
  transition:
    width var(--md-duration-medium) var(--md-ease-emphasized),
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-medium) var(--md-ease-emphasized),
    border-radius var(--md-duration-medium) var(--md-ease-emphasized);
}

.island-orb-enter-from,
.island-orb-leave-to {
  width: 0;
  border-radius: 0;
  opacity: 0;
  transform: translateX(24px) scale(0.6);
}

.island-orb-enter-active {
  transition-delay: 60ms;
}

.island-dock-enter-active {
  transition:
    opacity 200ms var(--md-ease-decelerate),
    transform 300ms var(--md-ease-expressive);
  will-change: opacity, transform;
}

.island-dock-leave-active {
  pointer-events: none;
  transition:
    opacity 160ms var(--md-ease-accelerate),
    transform 180ms var(--md-ease-accelerate);
  will-change: opacity, transform;
}

.island-dock-enter-from {
  opacity: 0;
  transform: translateY(12px) scale(0.84);
}

.island-dock-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.86);
}

@media (hover: hover) and (pointer: fine) {
  .island-import-trigger:not(.is-card-primary):not(.is-card-tonal):not(.is-card-danger):hover {
    box-shadow:
      0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 30%, transparent),
      0 10px 24px -10px color-mix(in oklab, var(--md-shadow-color-soft) 42%, transparent);
  }

  .island-import-trigger:not(.is-failed):not(.is-card-primary):not(.is-card-tonal):not(.is-card-danger):hover {
    background: color-mix(in oklab, var(--md-primary-container) 92%, var(--md-on-primary-container));
  }

  .island-body :deep(.island-menu-item:not([role="switch"]):hover) {
    background: color-mix(in oklab, var(--md-primary-container) 46%, transparent);
  }
}

@keyframes island-update-turn {
  to { transform: rotate(360deg); }
}

@keyframes island-tts-pulse {
  0%, 100% { transform: scale(1); opacity: 1; }
  50% { transform: scale(1.08); opacity: 0.78; }
}

@keyframes island-content-in {
  from {
    opacity: 0;
    filter: blur(5px);
    transform: translateY(6px) scale(0.93);
  }
  to {
    opacity: 1;
    filter: blur(0);
    transform: translateY(0) scale(1);
  }
}

@keyframes island-content-in-flat {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.93);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

html[data-macos-webkit] .island-surface-enter-from,
html[data-macos-webkit] .island-surface-leave-to,
html[data-macos-webkit] .island-surface-leave-active > * {
  filter: none;
}

html[data-macos-webkit] .island-surface-enter-active > :not(.md-drawer-tab-panel) {
  animation: island-content-in-flat 420ms var(--island-spring) 50ms both;
}

@media (prefers-reduced-motion: reduce) {
  .desktop-island,
  .island-update-orb,
  .island-import-trigger,
  .island-trigger-spacer,
  .island-action-face,
  .island-import-layer,
  .island-ring-value,
  .island-surface-enter-active,
  .island-surface-leave-active,
  .island-surface-enter-active > *,
  .island-surface-leave-active > *,
  .island-orb-enter-active,
  .island-orb-leave-active,
  .island-dock-enter-active,
  .island-dock-leave-active {
    transition: none;
    animation: none;
  }

  .island-update-orb.is-checking :deep(.md3-icon),
  .island-tts-orb.is-playing :deep(.md3-icon) {
    animation: none;
  }
}
</style>
