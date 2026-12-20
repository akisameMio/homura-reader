<template>
  <!-- 卡片一：WebDAV 样式测试 -->
  <section class="dev-sec-group" aria-labelledby="settings-webdav-preview-heading">
    <h2 id="settings-webdav-preview-heading" class="dev-sec-heading">
      <MdIcon name="cloud" :size="16" class="dev-sec-heading-icon" />
      <span>{{ t('WebDAV 样式测试') }}</span>
    </h2>
    <div class="dev-sec-card">
      <div class="dev-sec-row">
        <span class="dev-sec-label">{{ t('远程书架浏览') }}</span>
        <div class="dev-sec-actions">
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openDavPreview('loading')">{{ t('读取目录中') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openDavPreview('list')">{{ t('文件列表（分页）') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openDavPreview('empty')">{{ t('空目录') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openDavPreview('error')">{{ t('目录读取失败') }}</button>
        </div>
      </div>
      <div class="dev-sec-row">
        <span class="dev-sec-label">{{ t('连接与同步卡片') }}</span>
        <div class="dev-sec-actions">
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openSyncOverview">{{ t('连接与同步状态总览') }}</button>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片二：空状态页面测试 -->
  <section class="dev-sec-group" aria-labelledby="settings-empty-preview-heading">
    <h2 id="settings-empty-preview-heading" class="dev-sec-heading">
      <MdIcon name="local_library" :size="16" class="dev-sec-heading-icon" />
      <span>{{ t('空状态页面测试') }}</span>
    </h2>
    <div class="dev-sec-card">
      <div class="dev-sec-row">
        <span class="dev-sec-label">{{ t('页面与抽屉空态') }}</span>
        <div class="dev-sec-actions">
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openEmptyPreview('shelf')">{{ t('空书架引导') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openEmptyPreview('stats')">{{ t('空统计页') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openEmptyPreview('bookmarks')">{{ t('无书签空态') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openEmptyPreview('search')">{{ t('搜索与筛选无结果') }}</button>
        </div>
      </div>
    </div>
  </section>

  <!-- 卡片三：收起态进度壳测试 -->
  <section class="dev-sec-group" aria-labelledby="settings-compact-shell-preview-heading">
    <h2 id="settings-compact-shell-preview-heading" class="dev-sec-heading">
      <MdIcon name="dock_to_bottom" :size="16" class="dev-sec-heading-icon" />
      <span>{{ t('收起态进度壳测试') }}</span>
    </h2>
    <div class="dev-sec-card">
      <div class="dev-sec-row">
        <span class="dev-sec-label">{{ t('顶部细长状态条') }}</span>
        <div class="dev-sec-actions">
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openBarPreview('running')">{{ t('导入中') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openBarPreview('retry')">{{ t('有失败可重试') }}</button>
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openBarPreview('cancelled')">{{ t('已停止') }}</button>
        </div>
      </div>
      <div class="dev-sec-row">
        <span class="dev-sec-label">{{ t('右下角灵动胶囊') }}</span>
        <div class="dev-sec-actions">
          <button type="button" class="md-tonal-button dev-sec-btn" @click="openOrbPreview">{{ t('灵动胶囊形态总览') }}</button>
        </div>
      </div>
    </div>
  </section>

  <!-- 1. WebDAV 远程书架预览弹窗 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="davOpen"
    :title="davTitle"
    title-id="dev-dav-title"
    panel-id="dev-dav"
    :close-label="t('关闭')"
    @close="closeDavPreview"
    @cancel="closeDavPreview"
    @closed="clearDavSnapshot"
  >
    <WebDavBrowser
      v-if="davDisplay"
      url="https://dav.example.com/books/"
      :preview="davDisplay"
    />
    <template #footer>
      <button type="button" class="md-tonal-button" @click="closeDavPreview">{{ t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="davOpen"
    :title="davTitle"
    icon="cloud"
    shape="clover-4"
    :width="560"
    :cancel-label="t('关闭')"
    @close="closeDavPreview"
    @cancel="closeDavPreview"
    @closed="clearDavSnapshot"
  >
    <WebDavBrowser
      v-if="davDisplay"
      url="https://dav.example.com/books/"
      :preview="davDisplay"
    />
  </SystemDialog>

  <!-- 2. WebDAV 连接与同步状态总览 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="syncOverviewOpen"
    :title="t('连接与同步状态总览')"
    title-id="dev-sync-overview-title"
    panel-id="dev-sync-overview"
    :close-label="t('关闭')"
    @close="syncOverviewOpen = false"
    @cancel="syncOverviewOpen = false"
  >
    <div class="dev-sync-stack">
      <div class="dev-sync-card">
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-connected"></span>
          <div class="dev-sync-copy"><strong>{{ t('已连接') }}</strong><span>https://dav.example.com/homura/</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-checking"></span>
          <div class="dev-sync-copy"><strong>{{ t('正在检测…') }}</strong><span>{{ t('只读连通性检测中') }}</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-failed"></span>
          <div class="dev-sync-copy"><strong>{{ t('连接失败') }}</strong><span class="dev-sync-err">{{ t('账号或密码不正确（HTTP 401）') }}</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot"></span>
          <div class="dev-sync-copy"><strong>{{ t('暂无信息') }}</strong><span>{{ t('尚未绑定 WebDAV 服务器') }}</span></div>
        </div>
      </div>
      <div class="dev-sync-banner is-error" role="alert">
        <MdIcon name="error" :size="18" />
        <span>{{ t('同步需要处理：远端文件版本冲突，请稍后重试。') }}</span>
      </div>
      <div class="dev-sync-banner is-warning">
        <MdIcon name="warning" :size="18" />
        <span>{{ t('局域网 HTTP 风险：连接未加密，仅建议在可信家庭网络使用。') }}</span>
      </div>
      <div class="dev-sync-card">
        <div class="dev-sync-row">
          <MdIcon name="sync" :size="18" />
          <div class="dev-sync-copy"><strong>{{ t('自定义证书') }}</strong><span>homura-lan-ca.pem · 2.4 KiB</span></div>
        </div>
      </div>
    </div>
    <template #footer>
      <button type="button" class="md-tonal-button" @click="syncOverviewOpen = false">{{ t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="syncOverviewOpen"
    :title="t('连接与同步状态总览')"
    icon="sync"
    shape="clover-4"
    :width="520"
    :cancel-label="t('关闭')"
    @close="syncOverviewOpen = false"
    @cancel="syncOverviewOpen = false"
  >
    <div class="dev-sync-stack">
      <div class="dev-sync-card">
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-connected"></span>
          <div class="dev-sync-copy"><strong>{{ t('已连接') }}</strong><span>https://dav.example.com/homura/</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-checking"></span>
          <div class="dev-sync-copy"><strong>{{ t('正在检测…') }}</strong><span>{{ t('只读连通性检测中') }}</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot is-failed"></span>
          <div class="dev-sync-copy"><strong>{{ t('连接失败') }}</strong><span class="dev-sync-err">{{ t('账号或密码不正确（HTTP 401）') }}</span></div>
        </div>
        <div class="dev-sync-row">
          <span class="dev-sync-dot"></span>
          <div class="dev-sync-copy"><strong>{{ t('暂无信息') }}</strong><span>{{ t('尚未绑定 WebDAV 服务器') }}</span></div>
        </div>
      </div>
      <div class="dev-sync-banner is-error" role="alert">
        <MdIcon name="error" :size="18" />
        <span>{{ t('同步需要处理：远端文件版本冲突，请稍后重试。') }}</span>
      </div>
      <div class="dev-sync-banner is-warning">
        <MdIcon name="warning" :size="18" />
        <span>{{ t('局域网 HTTP 风险：连接未加密，仅建议在可信家庭网络使用。') }}</span>
      </div>
      <div class="dev-sync-card">
        <div class="dev-sync-row">
          <MdIcon name="sync" :size="18" />
          <div class="dev-sync-copy"><strong>{{ t('自定义证书') }}</strong><span>homura-lan-ca.pem · 2.4 KiB</span></div>
        </div>
      </div>
    </div>
  </SystemDialog>

  <!-- 3. 空状态页面预览弹窗 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="emptyOpen"
    :title="emptyTitle"
    title-id="dev-empty-title"
    panel-id="dev-empty"
    :close-label="t('关闭')"
    @close="emptyOpen = false"
    @cancel="emptyOpen = false"
    @closed="clearEmptySnapshot"
  >
    <div v-if="emptyDisplay === 'shelf'" class="dev-empty-shelf-wrap">
      <EmptyShelf
        @pick-files="toast.info(t('预览操作：选择文件（未打开选择器）'))"
        @pick-folder="toast.info(t('预览操作：选择文件夹（未打开选择器）'))"
      />
    </div>
    <div v-else-if="emptyDisplay === 'stats'" class="dev-empty-center">
      <div class="dev-empty-badge">
        <M3Shape name="soft-burst" class="dev-empty-shape" />
        <MdIcon name="bar_chart" :size="28" class="dev-empty-glyph" />
      </div>
      <h3>{{ t('还没有阅读数据') }}</h3>
      <p>{{ t('导入漫画或轻小说后，这里会呈现你的阅读足迹。') }}</p>
      <button type="button" class="md-filled-button" @click="emptyOpen = false">{{ t('前往书架') }}</button>
    </div>
    <div v-else-if="emptyDisplay === 'bookmarks'" class="dev-empty-center">
      <div class="dev-empty-badge">
        <M3Shape name="clover-4" class="dev-empty-shape" />
        <MdIcon name="bookmark" :size="26" class="dev-empty-glyph" />
      </div>
      <h3>{{ t('还没有书签') }}</h3>
      <p>{{ t('点击阅读页右上角的书签图标即可添加') }}</p>
    </div>
    <div v-else-if="emptyDisplay === 'search'" class="dev-empty-search-grid">
      <div class="dev-empty-mini">
        <MdIcon name="search" :size="22" />
        <strong>{{ t('没有找到匹配的作品') }}</strong>
        <button type="button" class="md-text-button" @click="toast.info(t('预览操作：重置筛选'))">{{ t('重置筛选') }}</button>
      </div>
      <div class="dev-empty-mini">
        <MdIcon name="bookmark" :size="22" />
        <strong>{{ t('没有找到匹配的书签') }}</strong>
      </div>
      <div class="dev-empty-mini">
        <MdIcon name="text_fields" :size="22" />
        <strong>{{ t('没有找到匹配的字体') }}</strong>
      </div>
    </div>
    <template #footer>
      <button type="button" class="md-tonal-button" @click="emptyOpen = false">{{ t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="emptyOpen"
    :title="emptyTitle"
    icon="local_library"
    shape="cookie-9"
    :width="emptyDisplay === 'shelf' ? 680 : 520"
    :cancel-label="t('关闭')"
    @close="emptyOpen = false"
    @cancel="emptyOpen = false"
    @closed="clearEmptySnapshot"
  >
    <div v-if="emptyDisplay === 'shelf'" class="dev-empty-shelf-wrap">
      <EmptyShelf
        @pick-files="toast.info(t('预览操作：选择文件（未打开选择器）'))"
        @pick-folder="toast.info(t('预览操作：选择文件夹（未打开选择器）'))"
      />
    </div>
    <div v-else-if="emptyDisplay === 'stats'" class="dev-empty-center">
      <div class="dev-empty-badge">
        <M3Shape name="soft-burst" class="dev-empty-shape" />
        <MdIcon name="bar_chart" :size="28" class="dev-empty-glyph" />
      </div>
      <h3>{{ t('还没有阅读数据') }}</h3>
      <p>{{ t('导入漫画或轻小说后，这里会呈现你的阅读足迹。') }}</p>
      <button type="button" class="md-filled-button" @click="emptyOpen = false">{{ t('前往书架') }}</button>
    </div>
    <div v-else-if="emptyDisplay === 'bookmarks'" class="dev-empty-center">
      <div class="dev-empty-badge">
        <M3Shape name="clover-4" class="dev-empty-shape" />
        <MdIcon name="bookmark" :size="26" class="dev-empty-glyph" />
      </div>
      <h3>{{ t('还没有书签') }}</h3>
      <p>{{ t('点击阅读页右上角的书签图标即可添加') }}</p>
    </div>
    <div v-else-if="emptyDisplay === 'search'" class="dev-empty-search-grid">
      <div class="dev-empty-mini">
        <MdIcon name="search" :size="22" />
        <strong>{{ t('没有找到匹配的作品') }}</strong>
        <button type="button" class="md-text-button" @click="toast.info(t('预览操作：重置筛选'))">{{ t('重置筛选') }}</button>
      </div>
      <div class="dev-empty-mini">
        <MdIcon name="bookmark" :size="22" />
        <strong>{{ t('没有找到匹配的书签') }}</strong>
      </div>
      <div class="dev-empty-mini">
        <MdIcon name="text_fields" :size="22" />
        <strong>{{ t('没有找到匹配的字体') }}</strong>
      </div>
    </div>
  </SystemDialog>

  <!-- 4. 顶部细长进度条预览 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="barOpen"
    :title="t('顶部细长状态条')"
    title-id="dev-bar-title"
    panel-id="dev-bar"
    :close-label="t('关闭')"
    @close="closeBarPreview"
    @cancel="closeBarPreview"
    @closed="clearBarPreview"
  >
    <div class="dev-bar-frame">
      <ImportStatusBar :source="mockBarSource" @retry="simulateBarRetry" />
    </div>
    <template #footer>
      <button type="button" class="md-tonal-button" @click="closeBarPreview">{{ t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="barOpen"
    :title="t('顶部细长状态条')"
    icon="dock_to_bottom"
    shape="clover-4"
    :width="520"
    :cancel-label="t('关闭')"
    @close="closeBarPreview"
    @cancel="closeBarPreview"
    @closed="clearBarPreview"
  >
    <div class="dev-bar-frame">
      <ImportStatusBar :source="mockBarSource" @retry="simulateBarRetry" />
    </div>
  </SystemDialog>

  <!-- 5. 桌面右下角灵动胶囊形态总览 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="orbOpen"
    :title="t('灵动胶囊形态总览')"
    title-id="dev-orb-title"
    panel-id="dev-orb"
    :close-label="t('关闭')"
    @close="closeOrbPreview"
    @cancel="closeOrbPreview"
  >
    <div class="dev-orb-grid">
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-primary"><MdIcon name="upload_file" filled :size="18" /><span>{{ t('导入') }}</span></span>
        <small>{{ t('默认导入胶囊') }}</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-ring">
          <svg viewBox="0 0 44 44" aria-hidden="true">
            <circle class="dev-orb-ring-track" cx="22" cy="22" r="18"></circle>
            <circle class="dev-orb-ring-val" cx="22" cy="22" r="18" :stroke-dasharray="RING_LEN" :stroke-dashoffset="orbRingOffset"></circle>
          </svg>
          <b>{{ orbDone }}</b>
        </span>
        <small>{{ t('进度圆环') }} ({{ orbPercent }}%)</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-done"><MdIcon name="check" :size="18" /><span>{{ t('完成') }}</span></span>
        <small>{{ t('导入完成') }}</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-failed"><MdIcon name="warning" :size="18" /><span>{{ t('失败 {0}', { 0: 2 }) }}</span></span>
        <small>{{ t('存在失败项') }}</small>
      </div>
      <div class="dev-orb-cell">
        <div class="dev-orb-pair">
          <span class="dev-orb-ball is-ready"><MdIcon name="check" :size="18" /></span>
          <span class="dev-orb-ball is-checking"><MdIcon name="update" :size="18" /><i class="dev-orb-dot"></i></span>
        </div>
        <small>{{ t('更新就绪 / 检查中') }}</small>
      </div>
    </div>
    <template #footer>
      <button type="button" class="md-filled-button" @click="playOrbAnimation">{{ t('演示进度环动画') }}</button>
      <button type="button" class="md-tonal-button" @click="closeOrbPreview">{{ t('关闭') }}</button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    :open="orbOpen"
    :title="t('灵动胶囊形态总览')"
    icon="dock_to_bottom"
    shape="cookie-9"
    :width="560"
    :cancel-label="t('关闭')"
    :primary-action="{ label: t('演示进度环动画'), icon: 'play_arrow', variant: 'primary', disabled: false }"
    @close="closeOrbPreview"
    @cancel="closeOrbPreview"
    @primary="playOrbAnimation"
  >
    <div class="dev-orb-grid">
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-primary"><MdIcon name="upload_file" filled :size="18" /><span>{{ t('导入') }}</span></span>
        <small>{{ t('默认导入胶囊') }}</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-ring">
          <svg viewBox="0 0 44 44" aria-hidden="true">
            <circle class="dev-orb-ring-track" cx="22" cy="22" r="18"></circle>
            <circle class="dev-orb-ring-val" cx="22" cy="22" r="18" :stroke-dasharray="RING_LEN" :stroke-dashoffset="orbRingOffset"></circle>
          </svg>
          <b>{{ orbDone }}</b>
        </span>
        <small>{{ t('进度圆环') }} ({{ orbPercent }}%)</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-done"><MdIcon name="check" :size="18" /><span>{{ t('完成') }}</span></span>
        <small>{{ t('导入完成') }}</small>
      </div>
      <div class="dev-orb-cell">
        <span class="dev-orb-pill is-failed"><MdIcon name="warning" :size="18" /><span>{{ t('失败 {0}', { 0: 2 }) }}</span></span>
        <small>{{ t('存在失败项') }}</small>
      </div>
      <div class="dev-orb-cell">
        <div class="dev-orb-pair">
          <span class="dev-orb-ball is-ready"><MdIcon name="check" :size="18" /></span>
          <span class="dev-orb-ball is-checking"><MdIcon name="update" :size="18" /><i class="dev-orb-dot"></i></span>
        </div>
        <small>{{ t('更新就绪 / 检查中') }}</small>
      </div>
    </div>
  </SystemDialog>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 第二梯队界面样式预览（仅开发环境加载）
   ----------------------------------------------------------------------------
   覆盖 WebDAV 远程浏览与状态卡片、各类空状态页、顶部细长导入条与右下角灵动胶囊形态。
   由 SettingsView.vue 在 import.meta.env.DEV 下通过 defineAsyncComponent 按需挂载。
   ========================================================================== */

import { computed, onBeforeUnmount, reactive, ref, shallowRef } from 'vue';
import MdIcon from './MdIcon.vue';
import M3Shape from './M3Shape.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import WebDavBrowser, { type WebDavBrowserPreview } from './WebDavBrowser.vue';
import EmptyShelf from './EmptyShelf.vue';
import ImportStatusBar, { type ImportStatusBarSource } from './ImportStatusBar.vue';
import type { DavEntry } from '../services/webdavBooks.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useViewport } from '../composables/useViewport.ts';
import { toast } from '../services/toast.ts';

type DavPreset = 'loading' | 'list' | 'empty' | 'error';
type EmptyPreset = 'shelf' | 'stats' | 'bookmarks' | 'search';
type BarPreset = 'running' | 'retry' | 'cancelled';

const { t } = useI18n();
const { isCompact } = useViewport();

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
// 1. WebDAV 预览
// ============================================================================
const MOCK_DAV_ENTRIES: DavEntry[] = [
  { name: '日常漫画', href: 'https://dav.example.com/books/slice/', directory: true, size: null, etag: null },
  { name: '轻小说', href: 'https://dav.example.com/books/novels/', directory: true, size: null, etag: null },
  { name: 'mono - 話066-070.epub', href: 'https://dav.example.com/books/mono.epub', directory: false, size: 12_980_000, etag: '"e1"' },
  { name: '摇曳露营 第14卷.cbz', href: 'https://dav.example.com/books/yuru14.cbz', directory: false, size: 68_400_000, etag: '"e2"' },
  { name: '孤独摇滚！ 第06卷.pdf', href: 'https://dav.example.com/books/bocchi6.pdf', directory: false, size: 42_100_000, etag: '"e3"' },
  { name: '葬送的芙莉莲 第12卷.zip', href: 'https://dav.example.com/books/frieren12.zip', directory: false, size: 54_200_000, etag: '"e4"' },
  { name: '药屋少女的呢喃 第09卷.epub', href: 'https://dav.example.com/books/apothecary9.epub', directory: false, size: 4_850_000, etag: '"e5"' },
  { name: '轻音少女 College.cbz', href: 'https://dav.example.com/books/kon.cbz', directory: false, size: 81_300_000, etag: '"e6"' },
  { name: '旧格式样例.mobi', href: 'https://dav.example.com/books/legacy.mobi', directory: false, size: 3_120_000, etag: '"e7"' },
  { name: '阅读笔记.md', href: 'https://dav.example.com/books/notes.md', directory: false, size: 18_400, etag: '"e8"' },
  { name: '随笔集.txt', href: 'https://dav.example.com/books/essays.txt', directory: false, size: 192_000, etag: '"e9"' },
  { name: '番外合集.epub', href: 'https://dav.example.com/books/extra.epub', directory: false, size: 9_640_000, etag: '"e10"' }
];

const davOpen = ref(false);
const davDisplay = shallowRef<WebDavBrowserPreview | null>(null);
const davTitle = ref(t('远程书籍'));
const syncOverviewOpen = ref(false);

function openDavPreview(preset: DavPreset) {
  if (preset === 'loading') {
    davTitle.value = t('读取目录中');
    davDisplay.value = { loaded: false, busy: true, directory: 'https://dav.example.com/books/' };
  } else if (preset === 'list') {
    davTitle.value = t('文件列表（分页）');
    davDisplay.value = {
      loaded: true,
      busy: false,
      directory: 'https://dav.example.com/books/collection/',
      entries: MOCK_DAV_ENTRIES,
      shelvedHrefs: ['https://dav.example.com/books/mono.epub'],
      addingHref: 'https://dav.example.com/books/yuru14.cbz'
    };
  } else if (preset === 'empty') {
    davTitle.value = t('空目录');
    davDisplay.value = {
      loaded: true,
      busy: false,
      directory: 'https://dav.example.com/books/empty/',
      entries: []
    };
  } else {
    davTitle.value = t('目录读取失败');
    davDisplay.value = {
      loaded: false,
      busy: false,
      error: '无法连接 WebDAV，请检查网络、地址和浏览器跨域配置'
    };
  }
  davOpen.value = true;
}

function closeDavPreview() {
  davOpen.value = false;
}

function clearDavSnapshot() {
  if (!davOpen.value) davDisplay.value = null;
}

function openSyncOverview() {
  syncOverviewOpen.value = true;
}

// ============================================================================
// 2. 空状态预览
// ============================================================================
const emptyOpen = ref(false);
const emptyDisplay = shallowRef<EmptyPreset | null>(null);
const emptyTitle = computed(() => {
  switch (emptyDisplay.value) {
    case 'shelf': return t('空书架引导');
    case 'stats': return t('空统计页');
    case 'bookmarks': return t('无书签空态');
    case 'search': return t('搜索与筛选无结果');
    default: return t('空状态页面测试');
  }
});

function openEmptyPreview(preset: EmptyPreset) {
  emptyDisplay.value = preset;
  emptyOpen.value = true;
}

function clearEmptySnapshot() {
  if (!emptyOpen.value) emptyDisplay.value = null;
}

// ============================================================================
// 3. 顶部细长状态条预览
// ============================================================================
const barOpen = ref(false);
const mockBarSource = reactive<ImportStatusBarSource>({
  status: 'idle',
  expanded: false,
  total: 6,
  done: 2,
  percent: 33,
  bytesTotal: 64 * 1024 * 1024,
  bytesDone: 21 * 1024 * 1024,
  currentName: '孤独摇滚！ 第06卷.pdf',
  phase: 'parse',
  saved: 2,
  skipped: 0,
  failed: 0,
  targetLabel: t('示例漫画书库'),
  cancelRequested: false,
  canRetry: false,
  isAutoDismissable: false,
  requestCancel() {
    if (mockBarSource.status !== 'running' || mockBarSource.cancelRequested) return;
    clearAllTimers();
    mockBarSource.cancelRequested = true;
    addTimeout(() => {
      mockBarSource.status = 'cancelled';
      mockBarSource.cancelRequested = false;
    }, 600);
  },
  toggleExpanded() {
    toast.info(t('预览操作：展开导入详情（模拟）'));
  },
  dismiss() {
    closeBarPreview();
  }
});

function startBarRun() {
  const phases = ['read', 'parse', 'cover', 'save'];
  addInterval(() => {
    if (!barOpen.value || mockBarSource.status !== 'running' || mockBarSource.cancelRequested) return;
    if (mockBarSource.done >= mockBarSource.total) {
      clearAllTimers();
      mockBarSource.status = 'done';
      mockBarSource.percent = 100;
      return;
    }
    mockBarSource.done++;
    mockBarSource.saved = mockBarSource.done;
    mockBarSource.percent = Math.min(99, Math.floor((mockBarSource.done / mockBarSource.total) * 100));
    mockBarSource.bytesDone = Math.round((mockBarSource.bytesTotal * mockBarSource.done) / mockBarSource.total);
    mockBarSource.phase = phases[mockBarSource.done % phases.length];
    if (mockBarSource.done >= mockBarSource.total) {
      clearAllTimers();
      mockBarSource.status = 'done';
      mockBarSource.percent = 100;
    }
  }, 850);
}

function openBarPreview(preset: BarPreset) {
  clearAllTimers();
  mockBarSource.expanded = false;
  mockBarSource.cancelRequested = false;
  mockBarSource.targetLabel = t('示例漫画书库');
  mockBarSource.bytesTotal = 64 * 1024 * 1024;
  if (preset === 'running') {
    Object.assign(mockBarSource, {
      status: 'running',
      total: 6,
      done: 2,
      percent: 33,
      bytesDone: 21 * 1024 * 1024,
      currentName: '孤独摇滚！ 第06卷.pdf',
      phase: 'parse',
      saved: 2,
      skipped: 0,
      failed: 0,
      canRetry: false
    });
    barOpen.value = true;
    startBarRun();
  } else if (preset === 'retry') {
    Object.assign(mockBarSource, {
      status: 'done',
      total: 6,
      done: 6,
      percent: 100,
      bytesDone: 52 * 1024 * 1024,
      saved: 4,
      skipped: 0,
      failed: 2,
      canRetry: true
    });
    barOpen.value = true;
  } else {
    Object.assign(mockBarSource, {
      status: 'cancelled',
      total: 6,
      done: 2,
      percent: 33,
      bytesDone: 20 * 1024 * 1024,
      saved: 2,
      skipped: 0,
      failed: 0,
      canRetry: false
    });
    barOpen.value = true;
  }
}

function simulateBarRetry() {
  clearAllTimers();
  Object.assign(mockBarSource, {
    status: 'running',
    total: 2,
    done: 0,
    percent: 15,
    saved: 0,
    failed: 0,
    canRetry: false,
    phase: 'read',
    currentName: '葬送的芙莉莲 第12卷.zip'
  });
  startBarRun();
}

function closeBarPreview() {
  clearAllTimers();
  barOpen.value = false;
}

function clearBarPreview() {
  if (!barOpen.value) mockBarSource.status = 'idle';
}

// ============================================================================
// 4. 灵动胶囊形态预览
// ============================================================================
const RING_LEN = 2 * Math.PI * 18;
const orbOpen = ref(false);
const orbPercent = ref(58);
const orbDone = computed(() => Math.max(0, Math.round((orbPercent.value / 100) * 6)));
const orbRingOffset = computed(() => RING_LEN * (1 - Math.max(0, Math.min(100, orbPercent.value)) / 100));

function openOrbPreview() {
  orbPercent.value = 58;
  orbOpen.value = true;
}

function closeOrbPreview() {
  clearAllTimers();
  orbOpen.value = false;
}

function playOrbAnimation() {
  clearAllTimers();
  orbPercent.value = 0;
  addInterval(() => {
    if (!orbOpen.value) {
      clearAllTimers();
      return;
    }
    orbPercent.value = Math.min(100, orbPercent.value + 8);
    if (orbPercent.value >= 100) clearAllTimers();
  }, 120);
}

onBeforeUnmount(() => {
  clearAllTimers();
});
</script>

<style scoped>
.dev-sec-group {
  min-width: 0;
  margin-top: var(--settings-detail-group-gap, 24px);
}

.dev-sec-heading {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0 16px 10px;
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-section-title-size, 12px);
  font-weight: 600;
}

.dev-sec-heading-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.dev-sec-card {
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  overflow: hidden;
}

.dev-sec-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.dev-sec-row + .dev-sec-row {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.dev-sec-label {
  color: var(--md-on-surface);
  font-size: var(--settings-detail-row-title-size, 13px);
  font-weight: 500;
}

.dev-sec-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dev-sec-btn {
  min-height: 34px;
  padding: 6px 12px;
  font-size: 12px;
}

/* WebDAV 状态总览 */
.dev-sync-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dev-sync-card {
  border-radius: 16px;
  background: var(--md-surface-low);
  overflow: hidden;
}

.dev-sync-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}

.dev-sync-row + .dev-sync-row {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.dev-sync-dot {
  width: 9px;
  height: 9px;
  flex: none;
  border-radius: 50%;
  background: var(--md-outline);
}

.dev-sync-dot.is-connected { background: var(--md-primary); }
.dev-sync-dot.is-failed { background: var(--md-error); }
.dev-sync-dot.is-checking {
  background: var(--md-tertiary);
  animation: dev-dot-pulse 900ms ease-in-out infinite alternate;
}

.dev-sync-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dev-sync-copy strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.dev-sync-copy span {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.dev-sync-copy .dev-sync-err {
  color: var(--md-error);
}

.dev-sync-banner {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 14px;
  font-size: 12px;
  line-height: 1.5;
}

.dev-sync-banner.is-error {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.dev-sync-banner.is-warning {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

/* 空状态预览 */
.dev-empty-shelf-wrap {
  min-height: 300px;
  display: flex;
}

.dev-empty-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 10px;
  padding: 20px 12px 12px;
}

.dev-empty-badge {
  position: relative;
  width: 68px;
  height: 68px;
  display: grid;
  place-items: center;
}

.dev-empty-shape {
  position: absolute;
  inset: 0;
  color: var(--md-primary-container);
}

.dev-empty-glyph {
  position: relative;
  color: var(--md-on-primary-container);
}

.dev-empty-center h3 {
  margin: 4px 0 0;
  font-size: 17px;
  font-weight: 650;
  color: var(--md-on-surface);
}

.dev-empty-center p {
  margin: 0 0 6px;
  font-size: 12.5px;
  color: var(--md-on-surface-variant);
  line-height: 1.6;
}

.dev-empty-search-grid {
  display: grid;
  gap: 10px;
}

.dev-empty-mini {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 16px 12px;
  border-radius: 16px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  text-align: center;
}

.dev-empty-mini strong {
  font-size: 13px;
  color: var(--md-on-surface);
}

/* 细长状态条预览容器 */
.dev-bar-frame {
  border-radius: 16px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

/* 灵动胶囊形态总览 */
.dev-orb-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 12px;
}

.dev-orb-cell {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 18px 10px;
  border-radius: 16px;
  background: var(--md-surface-low);
}

.dev-orb-cell small {
  font-size: 11px;
  color: var(--md-on-surface-variant);
  text-align: center;
}

.dev-orb-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  box-shadow: 0 6px 18px color-mix(in oklab, var(--md-shadow-color-soft) 32%, transparent);
}

.dev-orb-pill.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.dev-orb-pill.is-done {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.dev-orb-pill.is-failed {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.dev-orb-ring {
  position: relative;
  width: 48px;
  height: 48px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  background: var(--md-surface-highest);
  color: var(--md-primary);
  box-shadow: 0 6px 18px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent);
}

.dev-orb-ring svg {
  position: absolute;
  inset: 0;
  width: 48px;
  height: 48px;
  transform: rotate(-90deg);
}

.dev-orb-ring-track {
  fill: none;
  stroke: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  stroke-width: 3.5;
}

.dev-orb-ring-val {
  fill: none;
  stroke: var(--md-primary);
  stroke-width: 3.5;
  stroke-linecap: round;
  transition: stroke-dashoffset 140ms var(--md-ease-emphasized);
}

.dev-orb-ring b {
  position: relative;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.dev-orb-pair {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dev-orb-ball {
  position: relative;
  width: 42px;
  height: 42px;
  border-radius: 999px;
  display: grid;
  place-items: center;
  box-shadow: 0 6px 16px color-mix(in oklab, var(--md-shadow-color-soft) 26%, transparent);
}

.dev-orb-ball.is-ready {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.dev-orb-ball.is-checking {
  background: var(--md-surface-highest);
  color: var(--md-on-surface);
}

.dev-orb-dot {
  position: absolute;
  top: 8px;
  right: 8px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--md-primary);
}

@keyframes dev-dot-pulse {
  from { opacity: 0.45; }
  to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  .dev-sync-dot.is-checking {
    animation: none;
  }

  .dev-orb-ring-val {
    transition: none;
  }
}
</style>
