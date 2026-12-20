<template>
  <section class="dev-flow-group" aria-labelledby="settings-import-preview-heading">
    <h2 id="settings-import-preview-heading" class="dev-flow-heading">
      <MdIcon name="upload_file" :size="16" class="dev-flow-heading-icon" />
      <span>{{ t('书架导入样式测试') }}</span>
    </h2>
    <div class="dev-flow-card">
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('导入进度') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('running')">{{ t('导入中') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('retrying')">{{ t('原地重试中') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('done-ok')">{{ t('全部成功') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('done-skipped')">{{ t('含跳过项') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('done-partial')">{{ t('部分失败') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('done-failed')">{{ t('全部失败') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImportPreview('cancelled')">{{ t('已停止') }}</button>
        </div>
      </div>
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('重复作品') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openDuplicatePreview('single')">{{ t('单本重名') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openDuplicatePreview('batch')">{{ t('批量重名') }}</button>
        </div>
      </div>
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('导入引导') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('folder')">{{ t('目录树预览') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('collection')">{{ t('多本建书库') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('copy')">{{ t('复制到本机') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('menu')">{{ t('添加内容菜单') }}</button>
        </div>
      </div>
    </div>
  </section>

  <section class="dev-flow-group" aria-labelledby="settings-update-preview-heading">
    <h2 id="settings-update-preview-heading" class="dev-flow-heading">
      <MdIcon name="update" :size="16" class="dev-flow-heading-icon" />
      <span>{{ t('软件更新样式测试') }}</span>
    </h2>
    <div class="dev-flow-card">
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('软件更新') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('loading')">{{ t('检查中') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('latest')">{{ t('已是最新') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('available')">{{ t('发现新版本') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('downloading')">{{ t('下载中') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('downloaded')">{{ t('下载完成') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('error')">{{ t('检查失败') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openUpdatePreview('download-error')">{{ t('下载失败') }}</button>
        </div>
      </div>
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('更新日志') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openChangelogPreview('loading')">{{ t('加载中') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openChangelogPreview('ready')">{{ t('正常版本列表') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openChangelogPreview('empty')">{{ t('无说明兜底') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openChangelogPreview('error')">{{ t('读取失败') }}</button>
        </div>
      </div>
    </div>
  </section>

  <section class="dev-flow-group" aria-labelledby="settings-reader-overlay-preview-heading">
    <h2 id="settings-reader-overlay-preview-heading" class="dev-flow-heading">
      <MdIcon name="auto_stories" :size="16" class="dev-flow-heading-icon" />
      <span>{{ t('阅读器与常用弹层样式测试') }}</span>
    </h2>
    <div class="dev-flow-card">
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('开书加载与失败') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openLoadingPreview('cover')">{{ t('有封面加载') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openLoadingPreview('plain')">{{ t('无封面加载') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openLoadingPreview('error-relink')">{{ t('加载失败（可重定位）') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openLoadingPreview('error')">{{ t('加载失败（普通）') }}</button>
        </div>
      </div>
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('常用书架弹窗') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('danger-confirm')">{{ t('红色危险确认') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('name')">{{ t('命名与校验') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('move')">{{ t('移动到书库') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openGuidePreview('storage')">{{ t('书籍存储操作') }}</button>
        </div>
      </div>
      <div class="dev-flow-row">
        <span class="dev-flow-label">{{ t('全屏遮罩与看图') }}</span>
        <div class="dev-flow-actions">
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openDragPreview">{{ t('拖拽入库遮罩') }}</button>
          <button type="button" class="md-tonal-button dev-flow-btn" @click="openImagePreviewDemo">{{ t('插图大图预览') }}</button>
        </div>
      </div>
    </div>
  </section>

  <!-- 1. 导入进度预览（完全隔离的 mockImportSource，不碰真实导入队列） -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="importOpen"
    :title="importSheetTitle"
    title-id="dev-import-progress-title"
    panel-id="dev-import-progress"
    :aria-busy="importEffectiveRunning || undefined"
    @close="closeImportPreview"
    @cancel="closeImportPreview"
    @closed="clearImportPreview"
  >
    <ImportProgressPanel
      ref="importPanelRef"
      :source="mockImportSource"
      @retry="startSimulatedImportRetry"
      @close="closeImportPreview"
    />
    <template #footer>
      <button
        v-if="importEffectiveRunning || importPanelAction"
        type="button"
        :class="importEffectiveRunning || importPanelAction?.variant === 'primary' ? 'md-filled-button' : 'md-tonal-button'"
        :disabled="!importEffectiveRunning && !!importPanelAction?.disabled"
        @click="importEffectiveRunning ? closeImportPreview() : importPanelRef?.runPrimaryAction?.()"
      >
        <template v-if="importEffectiveRunning">{{ t('收起，继续导入') }}</template>
        <template v-else-if="importPanelAction">
          <MdIcon :name="importPanelAction.icon" />{{ importPanelAction.label }}
        </template>
      </button>
      <button
        v-if="importEffectiveRunning && importPanelAction"
        type="button"
        class="md-text-button"
        :disabled="importPanelAction.disabled"
        @click="importPanelRef?.runPrimaryAction?.()"
      >
        <MdIcon :name="importPanelAction.icon" :size="18" />{{ importPanelAction.label }}
      </button>
      <button
        v-else-if="!importEffectiveRunning && mockImportSource.canRetry"
        type="button"
        class="md-text-button"
        @click="closeImportPreview"
      >
        {{ t('关闭') }}
      </button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="importOpen"
    :title="importSheetTitle"
    :icon="importDialogIcon"
    :shape="importDialogShape"
    :tone="importDialogTone"
    :busy="importEffectiveRunning"
    :cancel-label="importDialogCancelLabel"
    :primary-action="importPanelAction"
    @close="closeImportPreview"
    @cancel="closeImportPreview"
    @closed="clearImportPreview"
    @primary="importPanelRef?.runPrimaryAction?.()"
  >
    <ImportProgressPanel
      ref="importPanelRef"
      desktop
      :source="mockImportSource"
      @retry="startSimulatedImportRetry"
      @close="closeImportPreview"
    />
  </SystemDialog>

  <!-- 2. 重复作品确认预览 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="duplicateOpen"
    :title="t('发现同名书本')"
    title-id="dev-duplicate-import-title"
    panel-id="dev-duplicate-import"
    @close="onDuplicateResolve()"
    @cancel="onDuplicateResolve()"
    @closed="clearDuplicateDisplay"
  >
    <DuplicateImportContent
      ref="duplicateContentRef"
      :pending="duplicateDisplay"
      @resolve="onDuplicateResolve"
    />
    <template #footer>
      <button
        v-if="duplicatePrimaryAction"
        type="button"
        class="md-filled-button"
        :disabled="duplicatePrimaryAction.disabled"
        @click="duplicateContentRef?.runPrimaryAction?.()"
      >
        <MdIcon :name="duplicatePrimaryAction.icon" />{{ duplicatePrimaryAction.label }}
      </button>
      <div class="md-mobile-sheet-actions">
        <button type="button" class="md-tonal-button" @click="onDuplicateResolve()">
          {{ duplicateDisplay?.batch ? t('跳过这批') : t('跳过此书') }}
        </button>
        <button type="button" class="md-text-button" @click="onDuplicateResolve(DUPLICATE_SKIP_ALL)">
          {{ t('全部跳过') }}
        </button>
      </div>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="duplicateOpen"
    :title="t('发现同名书本')"
    icon="content_copy"
    shape="clover-4"
    :cancel-label="duplicateDisplay?.batch ? t('跳过这批') : t('跳过此书')"
    :primary-action="duplicatePrimaryAction"
    @close="onDuplicateResolve()"
    @cancel="onDuplicateResolve()"
    @closed="clearDuplicateDisplay"
    @primary="duplicateContentRef?.runPrimaryAction?.()"
  >
    <DuplicateImportContent
      ref="duplicateContentRef"
      desktop
      :pending="duplicateDisplay"
      @resolve="onDuplicateResolve"
    />
    <template #footer-start>
      <button type="button" class="md-surface-text-button" @click="onDuplicateResolve(DUPLICATE_SKIP_ALL)">
        {{ t('全部跳过') }}
      </button>
    </template>
  </SystemDialog>

  <!-- 3. 导入引导 & 常用书架弹窗 & 添加内容菜单预览 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="guideOpen"
    :title="guideTitle"
    title-id="dev-guide-title"
    panel-id="dev-guide"
    :keyboard-anchored="guideDisplayRequest?.kind === 'name'"
    :backdrop-dismissible="guideDisplayRequest?.kind !== 'name'"
    @close="closeGuidePreview"
    @cancel="closeGuidePreview"
    @closed="clearGuideDisplay"
  >
    <ShelfDialogContent
      v-if="guideDisplayRequest"
      ref="guideContentRef"
      :request="guideDisplayRequest"
      @resolve="onGuideResolve"
    />
    <ImportMenuContent
      v-else
      ref="guideMenuRef"
      @pick-files="onGuideMenuAction('pick-files')"
      @pick-folder="onGuideMenuAction('pick-folder')"
      @create-collection="onGuideMenuAction('create-collection')"
    />
    <template #footer>
      <template v-if="guideDisplayRequest">
        <button
          v-if="guideDisplayRequest.kind !== 'move' && guidePrimaryAction"
          type="button"
          :class="[
            guidePrimaryAction.variant === 'tonal' ? 'md-tonal-button' : 'md-filled-button',
            { 'md-mobile-sheet-danger': guidePrimaryAction.variant === 'danger' }
          ]"
          :disabled="guidePrimaryAction.disabled"
          @click="guideContentRef?.runPrimaryAction?.()"
        >
          <MdIcon :name="guidePrimaryAction.icon" />{{ guidePrimaryAction.label }}
        </button>
        <button
          v-if="guideDisplayRequest.kind === 'folder' && guideDisplayRequest.folders?.length !== 0"
          type="button"
          class="md-tonal-button"
          @click="onGuideResolve(false)"
        >
          {{ t('直接导入') }}
        </button>
        <button type="button" class="md-text-button" @click="closeGuidePreview">{{ t('取消') }}</button>
      </template>
      <button
        v-else-if="guideMenuAction"
        type="button"
        class="md-filled-button"
        @click="guideMenuRef?.runPrimaryAction?.()"
      >
        <MdIcon :name="guideMenuAction.icon" />{{ guideMenuAction.label }}
      </button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="guideOpen"
    :title="guideTitle"
    :icon="guideDialogIcon"
    :shape="guideIsDanger ? 'soft-burst' : 'clover-4'"
    :tone="guideIsDanger ? 'danger' : 'default'"
    :role="guideDisplayRequest?.kind === 'confirm' ? 'alertdialog' : 'dialog'"
    :cancel-label="t('取消')"
    :primary-action="guideDisplayRequest ? (guideDisplayRequest.kind === 'move' ? undefined : guidePrimaryAction) : guideMenuAction"
    @close="closeGuidePreview"
    @cancel="closeGuidePreview"
    @closed="clearGuideDisplay"
    @primary="guideDisplayRequest ? guideContentRef?.runPrimaryAction?.() : guideMenuRef?.runPrimaryAction?.()"
  >
    <ShelfDialogContent
      v-if="guideDisplayRequest"
      ref="guideContentRef"
      desktop
      :request="guideDisplayRequest"
      @resolve="onGuideResolve"
    />
    <ImportMenuContent
      v-else
      ref="guideMenuRef"
      desktop
      @pick-files="onGuideMenuAction('pick-files')"
      @pick-folder="onGuideMenuAction('pick-folder')"
      @create-collection="onGuideMenuAction('create-collection')"
    />
    <template v-if="guideDisplayRequest?.kind === 'folder' && guideDisplayRequest.folders?.length !== 0" #footer-start>
      <button type="button" class="md-surface-text-button" @click="onGuideResolve(false)">
        {{ t('直接导入') }}
      </button>
    </template>
  </SystemDialog>

  <!-- 4. 软件更新预览（所有动作走安全模拟，不发起真实网络/安装） -->
  <UpdateDialog
    v-if="isCompact"
    :open="updateOpen"
    :status="updateState.status"
    :release="updateState.release"
    :current-version="MOCK_CURRENT_VERSION"
    :package-info="MOCK_PACKAGE_INFO"
    :error="updateState.error ?? undefined"
    :download="updateState.download"
    :download-error="updateState.downloadError ?? undefined"
    @close="closeUpdatePreview"
    @retry="simulateUpdateRetry"
    @changelog="openChangelogFromUpdate"
    @download="startSimulatedDownload"
    @cancel-download="cancelSimulatedDownload"
    @install="simulateUpdateInstall"
  />
  <SystemDialog
    v-else
    :open="updateOpen"
    :title="t('软件更新')"
    :icon="updateDialogIcon"
    :shape="updateDialogShape"
    :tone="updateState.status === 'error' || updateState.status === 'download-error' ? 'danger' : 'default'"
    :busy="updateState.status === 'loading' || updateState.status === 'downloading'"
    :close-label="updateState.status === 'downloading' ? t('取消下载') : t('关闭软件更新')"
    :dismiss-on-backdrop="updateState.status !== 'downloading'"
    :cancel-label="updateDialogCancelLabel"
    :primary-action="updatePanelAction"
    @close="closeUpdatePreview"
    @cancel="closeUpdatePreview"
    @closed="clearUpdateDisplay"
    @primary="updatePanelRef?.runPrimaryAction?.()"
  >
    <UpdateIslandPanel
      v-if="updateDisplay"
      ref="updatePanelRef"
      desktop
      v-bind="updateDisplay"
      @close="closeUpdatePreview"
      @retry="simulateUpdateRetry"
      @changelog="openChangelogFromUpdate"
      @download="startSimulatedDownload"
      @cancel-download="cancelSimulatedDownload"
      @install="simulateUpdateInstall"
    />
    <template v-if="updateDisplay?.status === 'available'" #footer-start>
      <button type="button" class="md-surface-text-button" @click="simulateOpenReleaseDetails">
        {{ t('查看详情') }}
      </button>
    </template>
  </SystemDialog>

  <!-- 5. 更新日志预览 -->
  <ChangelogSheet
    :open="changelogOpen"
    :status="changelogDisplay.status"
    :releases="changelogDisplay.releases"
    :current-version="MOCK_CURRENT_VERSION"
    :error="changelogDisplay.error ?? undefined"
    @close="closeChangelogPreview"
    @retry="simulateChangelogRetry"
  />

  <!-- 6. 开书加载页 & 开书失败页预览 -->
  <Teleport to="body">
    <ReaderLoadingPage
      v-if="loadingPageState.visible"
      :key="loadingPageState.runKey"
      :visible="loadingPageState.visible"
      :phase="loadingPageState.phase"
      :rendering="loadingPageState.rendering"
      :title="loadingPageState.title"
      :cover="loadingPageState.cover"
      :can-relink="loadingPageState.canRelink"
      :message="loadingPageState.message"
      @retry="simulateLoadingRetry"
      @relink="simulateLoadingRelink"
      @cancel="closeLoadingPreview"
    />
    <button
      v-if="loadingPageState.visible && loadingPageState.phase === 'loading'"
      type="button"
      class="md-filled-button dev-float-exit"
      @click="closeLoadingPreview"
    >
      {{ t('退出加载预览 (Esc)') }}
    </button>
  </Teleport>

  <!-- 7. 全屏拖拽入库遮罩预览 -->
  <Teleport to="body">
    <DragOverlay v-if="dragPreviewOpen" preview />
    <button
      v-if="dragPreviewOpen"
      type="button"
      class="md-filled-button dev-float-exit"
      @click="closeDragPreview"
    >
      {{ t('退出拖拽预览 (Esc)') }}
    </button>
  </Teleport>

  <!-- 8. 阅读器插图大图预览灯箱（仅未打开真实阅读器时按需挂载） -->
  <Teleport to="body">
    <ReaderImagePreview v-if="!reader.currentBook && imagePreviewMounted" />
  </Teleport>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 书架导入 & 软件更新样式预览（仅开发环境加载）
   ----------------------------------------------------------------------------
   由 SettingsView.vue 在 import.meta.env.DEV 下通过 defineAsyncComponent
   按需挂载；全部状态与动作均为独立假数据模拟，绝不触碰真实书库、网络或安装器。
   ========================================================================== */

import { computed, nextTick, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import MdIcon from './MdIcon.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import ImportProgressPanel, { type ImportProgressSource } from './ImportProgressPanel.vue';
import DuplicateImportContent from './DuplicateImportContent.vue';
import ShelfDialogContent from './ShelfDialogContent.vue';
import ImportMenuContent from './ImportMenuContent.vue';
import UpdateIslandPanel from './UpdateIslandPanel.vue';
import UpdateDialog from './UpdateDialog.vue';
import ChangelogSheet from './ChangelogSheet.vue';
import ReaderLoadingPage from './ReaderLoadingPage.vue';
import DragOverlay from './DragOverlay.vue';
import ReaderImagePreview from './ReaderImagePreview.vue';
import { useI18n } from '../composables/useI18n.ts';
import { useViewport } from '../composables/useViewport.ts';
import { DUPLICATE_SKIP_ALL, type DuplicatePending } from '../composables/useDuplicateImport.ts';
import type { ShelfDialogOptions } from '../composables/useShelfDialogs.ts';
import type { NormalizedRelease } from '../services/updates.ts';
import { toast } from '../services/toast.ts';
import { useUiStore } from '../stores/ui.ts';
import { useReaderStore } from '../stores/reader.ts';

type ImportPreviewPreset =
  | 'running'
  | 'retrying'
  | 'done-ok'
  | 'done-skipped'
  | 'done-partial'
  | 'done-failed'
  | 'cancelled';

type GuidePreviewPreset =
  | 'folder'
  | 'collection'
  | 'copy'
  | 'menu'
  | 'danger-confirm'
  | 'name'
  | 'move'
  | 'storage';
type LoadingPreviewPreset = 'cover' | 'plain' | 'error-relink' | 'error';
type UpdatePreviewStatus =
  | 'loading'
  | 'latest'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'download-error';
type ChangelogPreviewPreset = 'loading' | 'ready' | 'empty' | 'error';

const MOCK_CURRENT_VERSION = '2.4.0';
const MOCK_NEXT_VERSION = '2.5.0';
const MOCK_TOTAL_BYTES = 48_600_000;

const MOCK_PACKAGE_INFO = {
  label: 'macOS (Universal)',
  note: 'dmg 安装包（演示数据）',
  asset: {
    name: 'HOMURA_2.5.0_universal.dmg',
    url: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    browser_download_url: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    size: MOCK_TOTAL_BYTES,
    downloadCount: 1280
  }
};

type MockRelease = NormalizedRelease & { id: string };

function makeMockReleases(): MockRelease[] {
  return [
    {
      id: 'dev-release-250',
      version: MOCK_NEXT_VERSION,
      tag: `v${MOCK_NEXT_VERSION}`,
      title: `HOMURA v${MOCK_NEXT_VERSION}`,
      publishedAt: '2026-12-20T10:00:00Z',
      dateLabel: '2026-12-20',
      htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
      notes: {
        intro: '新增应用内全局 Toast 提示系统，统一双端交互反馈与进度流转体验。',
        itemCount: 5,
        groups: [
          {
            title: '新增',
            items: [
              '新增全局 Toast 提示系统，支持 Top Layer 置顶与堆叠去重',
              '开发环境调试页新增 Toast、导入与更新样式预览'
            ]
          },
          {
            title: '改进',
            items: [
              '统一书架、详情页、设置页与阅读器的操作反馈样式',
              '优化 WebDAV 后台自动同步的静默提醒策略'
            ]
          },
          {
            title: '修复',
            items: ['修复编辑作品信息失败时错误提示被弹窗遮挡的问题']
          }
        ]
      },
      assets: [MOCK_PACKAGE_INFO.asset]
    },
    {
      id: 'dev-release-240',
      version: MOCK_CURRENT_VERSION,
      tag: `v${MOCK_CURRENT_VERSION}`,
      title: `HOMURA v${MOCK_CURRENT_VERSION}`,
      publishedAt: '2026-12-10T10:00:00Z',
      dateLabel: '2026-12-10',
      htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
      notes: {
        intro: '常规稳定性维护与阅读排版体验打磨。',
        itemCount: 2,
        groups: [
          {
            title: '改进',
            items: ['优化大型 EPUB 漫画的封面生成速度与内存占用']
          },
          {
            title: '修复',
            items: ['修复部分竖排轻小说章节跳转后的页码回显误差']
          }
        ]
      },
      assets: [MOCK_PACKAGE_INFO.asset]
    }
  ];
}

function makeEmptyNotesRelease(): MockRelease {
  return {
    id: 'dev-release-empty',
    version: MOCK_NEXT_VERSION,
    tag: `v${MOCK_NEXT_VERSION}`,
    title: `HOMURA v${MOCK_NEXT_VERSION}`,
    publishedAt: '2026-12-20T10:00:00Z',
    dateLabel: '2026-12-20',
    htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    notes: {
      intro: '',
      itemCount: 0,
      groups: []
    },
    assets: [MOCK_PACKAGE_INFO.asset]
  };
}

const { t } = useI18n();
const { isCompact } = useViewport();
const ui = useUiStore();
const reader = useReaderStore();

const MOCK_COVER_DATA_URL = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 840">' +
  '<defs>' +
  '<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0%" stop-color="#6750A4"/>' +
  '<stop offset="55%" stop-color="#8B6FCD"/>' +
  '<stop offset="100%" stop-color="#E8B4D8"/>' +
  '</linearGradient>' +
  '<linearGradient id="card" x1="0" y1="0" x2="0" y2="1">' +
  '<stop offset="0%" stop-color="rgba(255,255,255,0.28)"/>' +
  '<stop offset="100%" stop-color="rgba(255,255,255,0.08)"/>' +
  '</linearGradient>' +
  '</defs>' +
  '<rect width="600" height="840" fill="url(#bg)"/>' +
  '<circle cx="480" cy="140" r="170" fill="rgba(255,255,255,0.16)"/>' +
  '<circle cx="110" cy="700" r="210" fill="rgba(255,214,235,0.22)"/>' +
  '<rect x="52" y="56" width="496" height="728" rx="34" fill="url(#card)" stroke="rgba(255,255,255,0.35)" stroke-width="2"/>' +
  '<path d="M300 225 L322 288 L385 310 L322 332 L300 395 L278 332 L215 310 L278 288 Z" fill="#FFF8FF"/>' +
  '<text x="300" y="510" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="44" fill="#FFFFFF">HOMURA</text>' +
  '<text x="300" y="562" text-anchor="middle" font-family="sans-serif" font-size="22" fill="rgba(255,255,255,0.88)">DEMO COVER · VOL.01</text>' +
  '<rect x="210" y="618" width="180" height="6" rx="3" fill="rgba(255,255,255,0.65)"/>' +
  '</svg>'
);

const MOCK_ILLUSTRATION_DATA_URL = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1680">' +
  '<defs>' +
  '<linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">' +
  '<stop offset="0%" stop-color="#1E1B3A"/>' +
  '<stop offset="48%" stop-color="#4A3F8F"/>' +
  '<stop offset="82%" stop-color="#A67DB8"/>' +
  '<stop offset="100%" stop-color="#F2B8C6"/>' +
  '</linearGradient>' +
  '<radialGradient id="moon" cx="50%" cy="50%" r="50%">' +
  '<stop offset="0%" stop-color="#FFFCE8"/>' +
  '<stop offset="70%" stop-color="#FFE8B6"/>' +
  '<stop offset="100%" stop-color="rgba(255,232,182,0)"/>' +
  '</radialGradient>' +
  '</defs>' +
  '<rect width="1200" height="1680" fill="url(#sky)"/>' +
  '<circle cx="880" cy="360" r="240" fill="url(#moon)"/>' +
  '<circle cx="880" cy="360" r="108" fill="#FFF9E2"/>' +
  '<path d="M0 1120 Q300 960 620 1100 T1200 1030 V1680 H0 Z" fill="#2A2450"/>' +
  '<path d="M0 1270 Q340 1140 700 1260 T1200 1190 V1680 H0 Z" fill="#1C1838"/>' +
  '<path d="M230 270 L246 312 L288 328 L246 344 L230 386 L214 344 L172 328 L214 312 Z" fill="#FFF5FF"/>' +
  '<path d="M540 180 L552 210 L582 222 L552 234 L540 264 L528 234 L498 222 L528 210 Z" fill="#E3D7FF"/>' +
  '<path d="M360 540 L370 564 L394 574 L370 584 L360 608 L350 584 L326 574 L350 564 Z" fill="#FFD9F0"/>' +
  '<g fill="none" stroke="rgba(255,255,255,0.45)" stroke-width="2">' +
  '<rect x="64" y="64" width="1072" height="1552" rx="28"/>' +
  '<line x1="600" y1="64" x2="600" y2="120"/>' +
  '<line x1="600" y1="1560" x2="600" y2="1616"/>' +
  '</g>' +
  '<text x="600" y="1480" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="48" fill="rgba(255,255,255,0.92)">HOMURA ILLUSTRATION</text>' +
  '<text x="600" y="1536" text-anchor="middle" font-family="sans-serif" font-size="26" fill="rgba(255,255,255,0.72)">1200 × 1680 · 缩放 / 平移 / 旋转测试图</text>' +
  '</svg>'
);

const timeouts = new Set<ReturnType<typeof setTimeout>>();
const intervals = new Set<ReturnType<typeof setInterval>>();

function addTimeout(fn: () => void, ms: number) {
  const id = setTimeout(() => {
    timeouts.delete(id);
    fn();
  }, ms);
  timeouts.add(id);
  return id;
}

function addInterval(fn: () => void, ms: number) {
  const id = setInterval(fn, ms);
  intervals.add(id);
  return id;
}

function clearAllTimers() {
  for (const id of timeouts) clearTimeout(id);
  for (const id of intervals) clearInterval(id);
  timeouts.clear();
  intervals.clear();
}

// ============================================================================
// 1. 导入进度模拟
// ============================================================================
const importOpen = ref(false);
const importPanelRef = shallowRef<InstanceType<typeof ImportProgressPanel> | null>(null);
const importPanelAction = computed(() => importPanelRef.value?.primaryAction ?? undefined);

const mockImportSource = reactive<ImportProgressSource>({
  status: 'idle',
  expanded: false,
  total: 0,
  done: 0,
  percent: 0,
  bytesTotal: 0,
  bytesDone: 0,
  currentName: '',
  phase: 'read',
  saved: 0,
  skipped: 0,
  failed: 0,
  failures: [],
  retryItems: [],
  targetLabel: '',
  startedAt: 0,
  finishedAt: 0,
  cancelRequested: false,
  isRunning: false,
  etaLabel: '',
  hasFailures: false,
  canRetry: false,
  retryCount: 0,
  requestCancel() {
    if (mockImportSource.status !== 'running' || mockImportSource.cancelRequested) return;
    clearAllTimers();
    mockImportSource.cancelRequested = true;
    addTimeout(() => {
      mockImportSource.status = 'cancelled';
      mockImportSource.isRunning = false;
      mockImportSource.cancelRequested = false;
      mockImportSource.finishedAt = Date.now();
      mockImportSource.etaLabel = '';
    }, 650);
  }
});

function syncMockImportDerived() {
  mockImportSource.isRunning = mockImportSource.status === 'running';
  mockImportSource.hasFailures = mockImportSource.failures.length > 0;
  mockImportSource.canRetry = mockImportSource.failures.length > 0 && mockImportSource.status !== 'running';
  if (mockImportSource.total <= 0) {
    mockImportSource.percent = 0;
  } else if (mockImportSource.status === 'running') {
    mockImportSource.percent = Math.min(99, Math.floor((mockImportSource.done / mockImportSource.total) * 100));
  } else {
    mockImportSource.percent = mockImportSource.done >= mockImportSource.total
      ? 100
      : Math.min(99, Math.floor((mockImportSource.done / mockImportSource.total) * 100));
  }
}

const importEffectiveRunning = computed(() => (
  (importPanelRef.value?.displayStatus ?? mockImportSource.status) === 'running'
));
const importSheetTitle = computed(() => {
  if (importEffectiveRunning.value) return t('导入进度');
  if (mockImportSource.status === 'cancelled') return t('导入已停止');
  return t('导入结果');
});
const importDialogIcon = computed(() => {
  if (importEffectiveRunning.value) return 'upload_file';
  if (mockImportSource.status === 'cancelled') return 'close';
  if (mockImportSource.hasFailures) return 'warning';
  return 'check_circle';
});
const importDialogShape = computed(() => (
  mockImportSource.hasFailures && !importEffectiveRunning.value ? 'soft-burst' : 'cookie-9'
));
const importDialogTone = computed(() => (
  mockImportSource.hasFailures && !importEffectiveRunning.value ? 'danger' : 'default'
));
const importDialogCancelLabel = computed(() => (
  importEffectiveRunning.value ? t('收起') : t('关闭')
));

const SAMPLE_FILES = [
  'mono - 話066-070.epub',
  '摇曳露营 第14卷.cbz',
  '孤独摇滚！ 第06卷.pdf',
  '葬送的芙莉莲 第12卷.zip',
  '药屋少女的呢喃 第09卷.epub',
  '轻音少女 College.cbz'
];
const SAMPLE_PHASES = ['read', 'parse', 'cover', 'save'];

function startSimulatedImportRun() {
  addInterval(() => {
    if (mockImportSource.status !== 'running' || mockImportSource.cancelRequested) return;
    if (mockImportSource.done >= mockImportSource.total) {
      clearAllTimers();
      mockImportSource.status = 'done';
      mockImportSource.finishedAt = Date.now();
      mockImportSource.etaLabel = '';
      mockImportSource.bytesDone = mockImportSource.bytesTotal;
      syncMockImportDerived();
      return;
    }
    mockImportSource.done++;
    mockImportSource.saved = mockImportSource.done;
    mockImportSource.bytesDone = Math.round((mockImportSource.bytesTotal * mockImportSource.done) / mockImportSource.total);
    mockImportSource.currentName = SAMPLE_FILES[mockImportSource.done % SAMPLE_FILES.length] || SAMPLE_FILES[0];
    mockImportSource.phase = SAMPLE_PHASES[mockImportSource.done % SAMPLE_PHASES.length];
    mockImportSource.etaLabel = mockImportSource.done < mockImportSource.total
      ? t('约 {0} 秒', { 0: Math.max(1, (mockImportSource.total - mockImportSource.done) * 2) })
      : '';
    syncMockImportDerived();
    if (mockImportSource.done >= mockImportSource.total) {
      clearAllTimers();
      mockImportSource.status = 'done';
      mockImportSource.finishedAt = Date.now();
      mockImportSource.etaLabel = '';
      syncMockImportDerived();
    }
  }, 900);
}

function startSimulatedImportRetry() {
  clearAllTimers();
  const list = (mockImportSource.failures.length ? mockImportSource.failures : [
    { name: '孤独摇滚！ 第06卷.pdf', reason: '无法读取这个文件', kind: 'read' },
    { name: '葬送的芙莉莲 第12卷.zip', reason: '无法读取这个文件', kind: 'parse' }
  ]).map((item, idx) => ({
    order: idx,
    name: item.name,
    status: (idx === 0 ? 'running' : 'queued') as 'queued' | 'running' | 'saved' | 'skipped' | 'failed',
    reason: ''
  }));

  mockImportSource.status = 'running';
  mockImportSource.expanded = true;
  mockImportSource.retryCount++;
  mockImportSource.total = list.length;
  mockImportSource.done = 0;
  mockImportSource.bytesDone = 0;
  mockImportSource.phase = SAMPLE_PHASES[0];
  mockImportSource.failed = 0;
  mockImportSource.failures = [];
  mockImportSource.retryItems = list;
  mockImportSource.startedAt = Date.now();
  mockImportSource.finishedAt = 0;
  mockImportSource.cancelRequested = false;
  mockImportSource.etaLabel = t('约 {0} 秒', { 0: list.length * 2 });
  syncMockImportDerived();

  let cursor = 0;
  addInterval(() => {
    if (mockImportSource.status !== 'running' || mockImportSource.cancelRequested) return;
    const next = mockImportSource.retryItems.slice();
    if (cursor < next.length) {
      next[cursor] = { ...next[cursor], status: 'saved' };
      cursor++;
      mockImportSource.done = cursor;
      mockImportSource.saved++;
      mockImportSource.bytesDone = Math.round((mockImportSource.bytesTotal * cursor) / next.length);
      mockImportSource.phase = SAMPLE_PHASES[cursor % SAMPLE_PHASES.length];
      mockImportSource.etaLabel = cursor < next.length
        ? t('约 {0} 秒', { 0: Math.max(1, (next.length - cursor) * 2) })
        : '';
      if (cursor < next.length) {
        next[cursor] = { ...next[cursor], status: 'running' };
      }
      mockImportSource.retryItems = next;
      syncMockImportDerived();
    }
    if (cursor >= next.length) {
      clearAllTimers();
      mockImportSource.status = 'done';
      mockImportSource.bytesDone = mockImportSource.bytesTotal;
      mockImportSource.finishedAt = Date.now();
      mockImportSource.etaLabel = '';
      syncMockImportDerived();
    }
  }, 650);
}

function openImportPreview(preset: ImportPreviewPreset) {
  clearAllTimers();
  const now = Date.now();
  mockImportSource.expanded = true;
  mockImportSource.targetLabel = t('示例漫画书库');
  mockImportSource.cancelRequested = false;
  mockImportSource.retryCount = 0;
  mockImportSource.retryItems = [];
  mockImportSource.failures = [];
  mockImportSource.failed = 0;
  mockImportSource.skipped = 0;
  mockImportSource.saved = 0;
  mockImportSource.bytesTotal = 64 * 1024 * 1024;
  mockImportSource.startedAt = now - 3200;
  mockImportSource.finishedAt = 0;

  if (preset === 'running') {
    Object.assign(mockImportSource, {
      status: 'running',
      total: 6,
      done: 2,
      saved: 2,
      bytesDone: 21 * 1024 * 1024,
      currentName: SAMPLE_FILES[2],
      phase: 'parse',
      etaLabel: t('约 {0} 秒', { 0: 8 })
    });
    syncMockImportDerived();
    importOpen.value = true;
    startSimulatedImportRun();
    return;
  }

  if (preset === 'retrying') {
    mockImportSource.failures = [
      { name: '孤独摇滚！ 第06卷.pdf', reason: '无法读取这个文件', kind: 'read' },
      { name: '葬送的芙莉莲 第12卷.zip', reason: '无法读取这个文件', kind: 'parse' },
      { name: '药屋少女的呢喃 第09卷.epub', reason: '无法读取这个文件', kind: 'parse' }
    ];
    importOpen.value = true;
    startSimulatedImportRetry();
    return;
  }

  if (preset === 'done-ok') {
    Object.assign(mockImportSource, {
      status: 'done',
      total: 6,
      done: 6,
      saved: 6,
      bytesDone: mockImportSource.bytesTotal,
      finishedAt: now,
      etaLabel: ''
    });
  } else if (preset === 'done-skipped') {
    Object.assign(mockImportSource, {
      status: 'done',
      total: 6,
      done: 6,
      saved: 4,
      skipped: 2,
      bytesDone: mockImportSource.bytesTotal,
      finishedAt: now,
      etaLabel: ''
    });
  } else if (preset === 'done-partial') {
    Object.assign(mockImportSource, {
      status: 'done',
      total: 6,
      done: 6,
      saved: 4,
      failed: 2,
      failures: [
        { name: '孤独摇滚！ 第06卷.pdf', reason: '无法读取这个文件', kind: 'read' },
        { name: '葬送的芙莉莲 第12卷.zip', reason: '无法读取这个文件', kind: 'parse' }
      ],
      bytesDone: 52 * 1024 * 1024,
      finishedAt: now,
      etaLabel: ''
    });
  } else if (preset === 'done-failed') {
    Object.assign(mockImportSource, {
      status: 'done',
      total: 3,
      done: 3,
      saved: 0,
      failed: 3,
      failures: [
        { name: '损坏样本_01.epub', reason: '文件不是有效的 EPUB 压缩包', kind: 'parse' },
        { name: '加密样本_02.pdf', reason: '文件受密码或 DRM 保护', kind: 'read' },
        { name: '异常目录_03.zip', reason: '无法读取这个文件', kind: 'read' }
      ],
      bytesDone: 18 * 1024 * 1024,
      finishedAt: now,
      etaLabel: ''
    });
  } else {
    Object.assign(mockImportSource, {
      status: 'cancelled',
      total: 6,
      done: 2,
      saved: 2,
      bytesDone: 20 * 1024 * 1024,
      finishedAt: now,
      etaLabel: ''
    });
  }
  syncMockImportDerived();
  importOpen.value = true;
}

function closeImportPreview() {
  clearAllTimers();
  importOpen.value = false;
}

function clearImportPreview() {
  if (!importOpen.value) {
    mockImportSource.status = 'idle';
    mockImportSource.expanded = false;
    syncMockImportDerived();
  }
}

// ============================================================================
// 2. 重复作品确认预览
// ============================================================================
const duplicateOpen = ref(false);
const duplicateDisplay = shallowRef<DuplicatePending | null>(null);
const duplicateContentRef = shallowRef<InstanceType<typeof DuplicateImportContent> | null>(null);
const duplicatePrimaryAction = computed(() => duplicateContentRef.value?.primaryAction ?? undefined);

function openDuplicatePreview(preset: 'single' | 'batch') {
  duplicateDisplay.value = preset === 'single'
    ? {
        batch: false,
        count: 1,
        items: [{ title: 'mono - 話066-070.epub', existingTitle: 'mono - 話066-070', count: 1 }],
        title: 'mono - 話066-070.epub',
        existingTitle: 'mono - 話066-070',
        busy: false,
        sessionId: 0
      }
    : {
        batch: true,
        count: 4,
        items: [
          { title: '摇曳露营 第14卷.cbz', existingTitle: '摇曳露营 第14卷', count: 2 },
          { title: '孤独摇滚！ 第06卷.pdf', existingTitle: '孤独摇滚！ 第06卷', count: 2 }
        ],
        title: '摇曳露营 第14卷.cbz',
        existingTitle: '摇曳露营 第14卷',
        busy: false,
        sessionId: 0
      };
  duplicateOpen.value = true;
}

function onDuplicateResolve(result?: boolean | string) {
  duplicateOpen.value = false;
  if (result === true) toast.info(t('预览操作：仍然导入（未改动书架）'));
  else if (result === DUPLICATE_SKIP_ALL) toast.info(t('预览操作：全部跳过（未改动书架）'));
  else toast.info(t('预览操作：跳过当前重复项（未改动书架）'));
}

function clearDuplicateDisplay() {
  if (!duplicateOpen.value) duplicateDisplay.value = null;
}

// ============================================================================
// 3. 导入引导 & 添加内容菜单预览
// ============================================================================
const guideOpen = ref(false);
const guideDisplayRequest = shallowRef<ShelfDialogOptions | null>(null);
const guideContentRef = shallowRef<InstanceType<typeof ShelfDialogContent> | null>(null);
const guideMenuRef = shallowRef<InstanceType<typeof ImportMenuContent> | null>(null);
const guidePrimaryAction = computed(() => guideContentRef.value?.primaryAction ?? undefined);
const guideMenuAction = computed(() => guideMenuRef.value?.primaryAction ?? undefined);
const guideTitle = computed(() => guideDisplayRequest.value?.title || t('添加内容'));
const guideIsDanger = computed(() => (
  guideDisplayRequest.value?.kind === 'confirm' && guideDisplayRequest.value.intent === 'delete'
));
const guideDialogIcon = computed(() => {
  const kind = guideDisplayRequest.value?.kind;
  if (kind === 'folder') return 'folder_open';
  if (kind === 'confirm') return guideIsDanger.value ? 'warning' : 'content_copy';
  if (kind === 'name') return 'create_new_folder';
  if (kind === 'move') return guideDisplayRequest.value?.options?.some(o => o.kind === 'action') ? 'database' : 'folder_open';
  return 'upload_file';
});

function openGuidePreview(preset: GuidePreviewPreset) {
  if (preset === 'menu') {
    guideDisplayRequest.value = null;
  } else if (preset === 'folder') {
    guideDisplayRequest.value = {
      kind: 'folder',
      title: t('保留文件夹层级导入'),
      bookCount: 18,
      folders: [
        { path: 'manga', parentPath: '', title: '漫画合集', depth: 0, bookCount: 12 },
        { path: 'manga/yuru', parentPath: 'manga', title: '摇曳露营', depth: 1, bookCount: 8 },
        { path: 'manga/bocchi', parentPath: 'manga', title: '孤独摇滚！', depth: 1, bookCount: 4 },
        { path: 'novel', parentPath: '', title: '轻小说', depth: 0, bookCount: 6 }
      ]
    };
  } else if (preset === 'collection') {
    guideDisplayRequest.value = {
      kind: 'folder',
      title: t('为这批作品创建书库'),
      bookCount: 5
    };
  } else if (preset === 'danger-confirm') {
    guideDisplayRequest.value = {
      kind: 'confirm',
      intent: 'delete',
      removesFiles: true,
      title: t('删除书本'),
      message: t('将删除选中的 1 本作品、应用内存档与阅读记录。此操作无法撤销。'),
      confirmLabel: t('确认删除')
    };
  } else if (preset === 'name') {
    guideDisplayRequest.value = {
      kind: 'name',
      intent: 'rename',
      title: t('重命名书库'),
      initialName: t('示例漫画书库'),
      message: t('输入「已存在书库」可预览输入框红字校验状态。'),
      validate: (value: string) => value.trim() === t('已存在书库') ? t('已有同名书库，请换一个名称') : ''
    };
  } else if (preset === 'move') {
    guideDisplayRequest.value = {
      kind: 'move',
      title: t('移动到书库'),
      message: 'mono - 話066-070',
      currentCollectionTitle: t('示例漫画书库'),
      allowCreateCollection: false,
      options: [
        {
          value: '',
          title: t('书架首页'),
          subtitle: t('移出当前书库'),
          icon: 'local_library',
          kind: 'home'
        },
        {
          value: 'dev-col-1',
          title: t('连载漫画'),
          subtitle: t('日常'),
          collectionId: 'dev-col-1',
          bookCount: 12,
          kind: 'collection'
        },
        {
          value: 'dev-col-2',
          title: t('完结珍藏'),
          collectionId: 'dev-col-2',
          bookCount: 6,
          kind: 'collection'
        },
        {
          value: 'dev-col-empty',
          title: t('待整理'),
          collectionId: 'dev-col-empty',
          bookCount: 0,
          kind: 'collection'
        }
      ]
    };
  } else if (preset === 'storage') {
    guideDisplayRequest.value = {
      kind: 'move',
      title: t('书籍存储'),
      message: 'mono - 話066-070',
      options: [
        { value: 'relink', title: t('重新定位原文件'), icon: 'file_open', kind: 'action' },
        { value: 'keep', title: t('保留自动存档到 HOMURA'), icon: 'database', kind: 'action' }
      ]
    };
  } else {
    guideDisplayRequest.value = {
      kind: 'confirm',
      title: t('复制到 HOMURA'),
      message: t('预计占用 186 MB 本机空间，原文件不会被修改或删除。'),
      confirmLabel: t('复制到 HOMURA'),
      confirmIcon: 'content_copy',
      secondaryAction: {
        value: 'reference',
        label: t('改用原位置入库'),
        hint: t('仅保留路径引用，不额外复制原文件')
      }
    };
  }
  guideOpen.value = true;
}

function onGuideResolve(result?: string | boolean | null) {
  const kind = guideDisplayRequest.value?.kind;
  const isDanger = guideIsDanger.value;
  guideOpen.value = false;
  if (result === true) {
    toast.info(isDanger ? t('预览操作：确认删除（未改动书架）') : t('预览操作：确认主操作（未改动书架）'));
  } else if (result === 'reference') {
    toast.info(t('预览操作：改用原位置入库（未改动书架）'));
  } else if (result === 'relink') {
    toast.info(t('预览操作：重新定位原文件（未打开选择器）'));
  } else if (result === 'keep') {
    toast.info(t('预览操作：保留自动存档（未改动书架）'));
  } else if (result === false) {
    toast.info(t('预览操作：直接导入（未改动书架）'));
  } else if (typeof result === 'string') {
    if (kind === 'name') {
      toast.info(t('预览操作：已提交名称「{0}」（未改动书架）', { 0: result }));
    } else if (!result) {
      toast.info(t('预览操作：移回书架首页（未改动书架）'));
    } else {
      toast.info(t('预览操作：已选择目标书库（未改动书架）'));
    }
  }
}

function onGuideMenuAction(action: string) {
  guideOpen.value = false;
  if (action === 'pick-files') toast.info(t('预览操作：选择文件（未打开选择器）'));
  else if (action === 'pick-folder') toast.info(t('预览操作：导入文件夹（未打开选择器）'));
  else toast.info(t('预览操作：新建书库（未改动书架）'));
}

function closeGuidePreview() {
  guideOpen.value = false;
}

function clearGuideDisplay() {
  if (!guideOpen.value) guideDisplayRequest.value = null;
}

// ============================================================================
// 4. 软件更新预览
// ============================================================================
const updateOpen = ref(false);
const updatePanelRef = shallowRef<InstanceType<typeof UpdateIslandPanel> | null>(null);
const updatePanelAction = computed(() => updatePanelRef.value?.primaryAction ?? undefined);

const updateState = reactive<{
  status: UpdatePreviewStatus;
  release: NormalizedRelease | null;
  error: Record<string, unknown> | null;
  download: {
    progress: number;
    downloadedBytes: number;
    totalBytes: number;
    fileName: string;
    path: string;
    size: number;
    version: string;
    packageLabel: string;
    platform: string;
  };
  downloadError: Record<string, unknown> | null;
}>({
  status: 'available',
  release: makeMockReleases()[0],
  error: null,
  download: {
    progress: 0,
    downloadedBytes: 0,
    totalBytes: MOCK_TOTAL_BYTES,
    fileName: MOCK_PACKAGE_INFO.asset.name,
    path: '/Users/demo/Downloads/HOMURA_2.5.0_universal.dmg',
    size: MOCK_TOTAL_BYTES,
    version: MOCK_NEXT_VERSION,
    packageLabel: MOCK_PACKAGE_INFO.label,
    platform: 'macos'
  },
  downloadError: null
});

const updateSnapshot = shallowRef<{
  status: UpdatePreviewStatus;
  release: NormalizedRelease | null;
  currentVersion: string;
  packageInfo: typeof MOCK_PACKAGE_INFO;
  error: Record<string, unknown> | null;
  download: typeof updateState.download;
  downloadError: Record<string, unknown> | null;
} | null>(null);

const updateDisplay = computed(() => (
  updateOpen.value
    ? {
        status: updateState.status,
        release: updateState.release,
        currentVersion: MOCK_CURRENT_VERSION,
        packageInfo: MOCK_PACKAGE_INFO,
        error: updateState.error,
        download: { ...updateState.download },
        downloadError: updateState.downloadError
      }
    : updateSnapshot.value
));

const updateDialogIcon = computed(() => {
  const s = updateDisplay.value?.status;
  if (s === 'downloaded' || s === 'latest') return 'check_circle';
  if (s === 'error' || s === 'download-error') return 'error';
  if (s === 'available' || s === 'downloading') return 'download';
  return 'update';
});
const updateDialogShape = computed(() => {
  const s = updateDisplay.value?.status;
  if (s === 'downloaded' || s === 'latest') return 'cookie-9';
  if (s === 'error' || s === 'download-error') return 'soft-burst';
  return 'sunny';
});
const updateDialogCancelLabel = computed(() => {
  const s = updateDisplay.value?.status;
  if (s === 'available') return t('稍后提醒');
  if (s === 'downloaded') return t('稍后安装');
  if (s === 'downloading') return '';
  return t('关闭');
});

function startSimulatedDownload() {
  clearAllTimers();
  updateState.status = 'downloading';
  updateState.downloadError = null;
  updateState.download.progress = 12;
  updateState.download.downloadedBytes = Math.round(MOCK_TOTAL_BYTES * 0.12);
  addInterval(() => {
    if (!updateOpen.value || updateState.status !== 'downloading') {
      clearAllTimers();
      return;
    }
    const next = Math.min(100, updateState.download.progress + 11);
    updateState.download.progress = next;
    updateState.download.downloadedBytes = Math.round((MOCK_TOTAL_BYTES * next) / 100);
    if (next >= 100) {
      clearAllTimers();
      updateState.status = 'downloaded';
    }
  }, 180);
}

function cancelSimulatedDownload() {
  clearAllTimers();
  updateState.status = 'available';
  toast.info(t('已取消模拟下载'));
}

function simulateUpdateInstall() {
  closeUpdatePreview();
  toast.success(t('已触发模拟安装（未改动本机文件）'));
}

function simulateUpdateRetry() {
  clearAllTimers();
  updateState.status = 'loading';
  updateState.error = null;
  updateState.downloadError = null;
  addTimeout(() => {
    if (!updateOpen.value) return;
    updateState.status = 'available';
    updateState.release = makeMockReleases()[0];
  }, 900);
}

function simulateOpenReleaseDetails() {
  toast.info(t('已模拟打开 GitHub 发布页'));
}

function openUpdatePreview(status: UpdatePreviewStatus) {
  clearAllTimers();
  const mockLatest = makeMockReleases()[0];
  updateState.status = status;
  updateState.error = null;
  updateState.downloadError = null;
  updateState.release = status === 'latest' ? makeMockReleases()[1] : mockLatest;
  if (status === 'downloading') {
    updateState.download.progress = 42;
    updateState.download.downloadedBytes = Math.round(MOCK_TOTAL_BYTES * 0.42);
    updateOpen.value = true;
    addInterval(() => {
      if (!updateOpen.value || updateState.status !== 'downloading') {
        clearAllTimers();
        return;
      }
      const next = Math.min(100, updateState.download.progress + 10);
      updateState.download.progress = next;
      updateState.download.downloadedBytes = Math.round((MOCK_TOTAL_BYTES * next) / 100);
      if (next >= 100) {
        clearAllTimers();
        updateState.status = 'downloaded';
      }
    }, 200);
  } else if (status === 'downloaded') {
    updateState.download.progress = 100;
    updateState.download.downloadedBytes = MOCK_TOTAL_BYTES;
    updateOpen.value = true;
  } else if (status === 'error') {
    updateState.error = { code: 'RATE_LIMIT', message: 'GitHub API rate limit exceeded' };
    updateOpen.value = true;
  } else if (status === 'download-error') {
    updateState.downloadError = { code: 'NETWORK', message: 'Download interrupted' };
    updateOpen.value = true;
  } else {
    updateOpen.value = true;
  }
  updateSnapshot.value = {
    status: updateState.status,
    release: updateState.release,
    currentVersion: MOCK_CURRENT_VERSION,
    packageInfo: MOCK_PACKAGE_INFO,
    error: updateState.error,
    download: { ...updateState.download },
    downloadError: updateState.downloadError
  };
}

function closeUpdatePreview() {
  updateSnapshot.value = {
    status: updateState.status,
    release: updateState.release,
    currentVersion: MOCK_CURRENT_VERSION,
    packageInfo: MOCK_PACKAGE_INFO,
    error: updateState.error,
    download: { ...updateState.download },
    downloadError: updateState.downloadError
  };
  clearAllTimers();
  updateOpen.value = false;
}

function clearUpdateDisplay() {
  if (!updateOpen.value) updateSnapshot.value = null;
}

// ============================================================================
// 5. 更新日志预览
// ============================================================================
const changelogOpen = ref(false);
const changelogDisplay = reactive<{
  status: string;
  releases: MockRelease[];
  error: Record<string, unknown> | null;
}>({
  status: 'ready',
  releases: [],
  error: null
});

function openChangelogPreview(preset: ChangelogPreviewPreset) {
  clearAllTimers();
  changelogDisplay.error = null;
  if (preset === 'loading') {
    changelogDisplay.status = 'loading';
    changelogDisplay.releases = [];
  } else if (preset === 'ready') {
    changelogDisplay.status = 'ready';
    changelogDisplay.releases = makeMockReleases();
  } else if (preset === 'empty') {
    changelogDisplay.status = 'ready';
    changelogDisplay.releases = [makeEmptyNotesRelease()];
  } else {
    changelogDisplay.status = 'error';
    changelogDisplay.releases = [];
    changelogDisplay.error = { code: 'RATE_LIMIT', message: 'GitHub API rate limit exceeded' };
  }
  changelogOpen.value = true;
}

function openChangelogFromUpdate() {
  closeUpdatePreview();
  openChangelogPreview('ready');
}

function simulateChangelogRetry() {
  clearAllTimers();
  changelogDisplay.status = 'loading';
  changelogDisplay.error = null;
  addTimeout(() => {
    if (!changelogOpen.value) return;
    changelogDisplay.status = 'ready';
    changelogDisplay.releases = makeMockReleases();
  }, 900);
}

function closeChangelogPreview() {
  clearAllTimers();
  changelogOpen.value = false;
}

// ============================================================================
// 6. 开书加载页 & 开书失败页预览
// ============================================================================
const loadingPageState = reactive<{
  visible: boolean;
  runKey: number;
  phase: 'loading' | 'error';
  rendering: boolean;
  title: string;
  cover: string;
  canRelink: boolean;
  message: string;
}>({
  visible: false,
  runKey: 0,
  phase: 'loading',
  rendering: false,
  title: 'mono - 話066-070',
  cover: '',
  canRelink: false,
  message: ''
});

function openLoadingPreview(preset: LoadingPreviewPreset) {
  clearAllTimers();
  dragPreviewOpen.value = false;
  loadingPageState.runKey++;
  loadingPageState.title = 'mono - 話066-070';
  loadingPageState.rendering = false;
  if (preset === 'cover' || preset === 'plain') {
    loadingPageState.phase = 'loading';
    loadingPageState.cover = preset === 'cover' ? MOCK_COVER_DATA_URL : '';
    loadingPageState.canRelink = false;
    loadingPageState.message = '';
    loadingPageState.visible = true;
    addTimeout(() => {
      if (loadingPageState.visible && loadingPageState.phase === 'loading') {
        loadingPageState.rendering = true;
      }
    }, 1100);
    return;
  }
  loadingPageState.phase = 'error';
  loadingPageState.cover = MOCK_COVER_DATA_URL;
  loadingPageState.canRelink = preset === 'error-relink';
  loadingPageState.message = preset === 'error-relink'
    ? t('找不到原文件，可能已被移动或删除。')
    : t('无法加载这本书，请重试。');
  loadingPageState.visible = true;
}

function simulateLoadingRetry() {
  clearAllTimers();
  loadingPageState.runKey++;
  loadingPageState.phase = 'loading';
  loadingPageState.rendering = false;
  loadingPageState.canRelink = false;
  addTimeout(() => {
    if (!loadingPageState.visible) return;
    loadingPageState.visible = false;
    toast.success(t('预览操作：模拟重新加载完成'));
  }, 1100);
}

function simulateLoadingRelink() {
  toast.info(t('预览操作：重新定位原文件（未打开选择器）'));
}

function closeLoadingPreview() {
  clearAllTimers();
  loadingPageState.visible = false;
}

// ============================================================================
// 7. 全屏拖拽遮罩预览
// ============================================================================
const dragPreviewOpen = ref(false);

function openDragPreview() {
  clearAllTimers();
  loadingPageState.visible = false;
  dragPreviewOpen.value = true;
}

function closeDragPreview() {
  dragPreviewOpen.value = false;
}

// ============================================================================
// 8. 阅读器插图大图预览灯箱
// ============================================================================
const imagePreviewMounted = ref(false);

async function openImagePreviewDemo() {
  if (reader.currentBook) {
    toast.info(t('请先返回书架再预览插图灯箱'));
    return;
  }
  imagePreviewMounted.value = true;
  await nextTick();
  ui.openImagePreview({
    src: MOCK_ILLUSTRATION_DATA_URL,
    alt: t('示例插图'),
    sourceEl: null,
    naturalWidth: 1200,
    naturalHeight: 1680
  });
}

watch(
  () => ui.imagePreview,
  value => {
    if (!value && imagePreviewMounted.value) {
      imagePreviewMounted.value = false;
    }
  }
);

function onPreviewEsc(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  if (loadingPageState.visible) {
    event.preventDefault();
    event.stopPropagation();
    closeLoadingPreview();
  } else if (dragPreviewOpen.value) {
    event.preventDefault();
    event.stopPropagation();
    closeDragPreview();
  }
}

watch(
  () => loadingPageState.visible || dragPreviewOpen.value,
  active => {
    if (active) window.addEventListener('keydown', onPreviewEsc, true);
    else window.removeEventListener('keydown', onPreviewEsc, true);
  }
);

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onPreviewEsc, true);
  if (imagePreviewMounted.value) {
    ui.clearImagePreview();
    imagePreviewMounted.value = false;
  }
  clearAllTimers();
});
</script>

<style scoped>
.dev-flow-group {
  min-width: 0;
  margin-top: var(--settings-detail-group-gap, 24px);
}

.dev-flow-heading {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0 16px 10px;
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-section-title-size, 12px);
  font-weight: 600;
}

.dev-flow-heading-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.dev-flow-card {
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  overflow: hidden;
}

.dev-flow-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.dev-flow-row + .dev-flow-row {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.dev-flow-label {
  color: var(--md-on-surface);
  font-size: var(--settings-detail-row-title-size, 13px);
  font-weight: 500;
}

.dev-flow-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dev-flow-btn {
  min-height: 34px;
  padding: 6px 12px;
  font-size: 12px;
}

.dev-float-exit {
  position: fixed;
  left: 50%;
  bottom: calc(28px + var(--homura-safe-bottom, 0px));
  transform: translateX(-50%);
  z-index: 62;
  box-shadow: 0 10px 26px color-mix(in oklab, var(--md-shadow-color) 24%, transparent);
}
</style>
