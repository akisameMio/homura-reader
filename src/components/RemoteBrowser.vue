<template>
  <MobileBottomSheet
    :open="open"
    desktop-side
    tall
    animate-title
    :page-direction="navDirection"
    :title="sheetTitle"
    :back-label="sheetBackLabel"
    :footer-class="showFooterBar ? '' : 'is-fade-only'"
    :title-id="panelId + '-title'"
    :panel-id="panelId"
    :busy="saving"
    @close="emit('close')"
    @back="handleBack"
    @cancel="handleCancel"
  >
    <template #status>
      <MdIconButton
        type="button"
        class="dav-header-action"
        :class="{ 'is-spinning': loadingDir }"
        :disabled="disabled || busy || !adapter"
        :aria-label="t('刷新目录')"
        @click="browse(currentDirKey, '')"
      >
        <MdIcon name="sync" :size="18" />
      </MdIconButton>
    </template>

    <div class="dav-browser" :aria-busy="busy || searchingRemote">
      <div v-if="spaceOptions.length > 1" class="dav-space-switcher">
        <MdSegmentedControl
          :model-value="activeSpaceId"
          :options="spaceOptions"
          :aria-label="t('云端空间')"
          :disabled="busy || disabled"
          @update:model-value="switchSpace"
        />
      </div>

      <nav v-if="!atRoot" ref="breadcrumbNavRef" class="dav-breadcrumbs" :aria-label="t('远程目录')">
        <button
          v-for="(crumb, index) in breadcrumbs"
          :key="crumb.key"
          type="button"
          class="dav-crumb"
          :class="{ 'is-current': index === breadcrumbs.length - 1 }"
          :disabled="busy || disabled || index === breadcrumbs.length - 1"
          :aria-current="index === breadcrumbs.length - 1 ? 'location' : undefined"
          @click="navigateToBreadcrumb(index)"
        >
          <MdIcon v-if="index > 0" name="chevron_right" :size="13" class="dav-crumb-sep" />
          <span class="dav-crumb-text">{{ crumb.label }}</span>
        </button>
      </nav>

      <div v-if="loaded && (visibleEntries.length > 0 || hasRemoteSearch)" class="dav-toolbar">
        <label class="dav-search">
          <MdIcon name="search" :size="16" class="dav-search-icon" />
          <input
            v-model.trim="query"
            type="search"
            class="dav-search-input"
            :placeholder="t(hasRemoteSearch ? '搜索远端书籍…' : '搜索当前目录…')"
            :aria-label="t(hasRemoteSearch ? '搜索远端书籍…' : '搜索当前目录…')"
            :disabled="saving"
          />
          <button
            v-if="query"
            type="button"
            class="dav-search-clear"
            :aria-label="t('清除搜索')"
            @click="query = ''"
          >
            <MdIcon name="close" :size="15" />
          </button>
        </label>
        <div v-if="!isFolderPicker" class="dav-tools-row">
          <div class="dav-sort-group">
            <button
              type="button"
              class="md-text-button dav-tool-btn"
              :disabled="loadingDir"
              @click="cycleSort"
            >
              <MdStableLabel
                :label="t(sortLabelKey)"
                :candidates="[t('按名称'), t('按大小'), t('按时间')]"
              />
            </button>
            <MdIconButton
              class="dav-sort-dir"
              :class="{ 'is-asc': sortDir === 'asc' }"
              :disabled="loadingDir"
              :aria-label="t('切换排序方向')"
              @click="sortDir = sortDir === 'asc' ? 'desc' : 'asc'"
            >
              <MdIcon name="expand_more" :size="18" />
            </MdIconButton>
          </div>
          <button
            type="button"
            class="md-text-button dav-tool-btn dav-select-btn"
            :class="{ 'is-active': selectionMode }"
            :disabled="saving || (busy && !selectionMode) || (!selectionMode && !selectableEntries.length)"
            @click="toggleSelectionMode"
          >
            <MdStableLabel
              :label="t(selectionMode ? '完成' : '选择')"
              :candidates="[t('完成'), t('选择')]"
            />
          </button>
        </div>
      </div>

      <div v-if="loadingDir || searchingRemote" class="md-mobile-sheet-card dav-skeleton-card" aria-hidden="true">
        <div v-for="n in 6" :key="n" class="dav-skeleton-row">
          <div class="dav-skeleton-icon"></div>
          <div class="dav-skeleton-copy">
            <div class="dav-skeleton-line is-title"></div>
            <div class="dav-skeleton-line is-meta"></div>
          </div>
        </div>
      </div>

      <div v-else-if="loaded && !filteredEntries.length" class="dav-empty-state">
        <MdIcon :name="query ? 'search' : 'folder_open'" :size="36" class="dav-empty-icon" />
        <p>{{ query ? t('没有匹配的文件或文件夹。') : t(isVirtualContainer ? '没有可访问的共享云端硬盘。' : isFolderPicker ? '此目录下没有子文件夹。' : '此目录没有支持的书籍或子文件夹。') }}</p>
        <button v-if="query" type="button" class="md-tonal-button" @click="query = ''">{{ t('清除搜索') }}</button>
      </div>

      <template v-else-if="loaded">
        <template v-if="folderEntries.length">
          <h3 class="md-mobile-sheet-label">{{ t('文件夹 · {0}', { 0: folderEntries.length }) }}</h3>
          <div class="md-mobile-sheet-card md-sheet-card-stack">
            <button
              v-for="entry in folderEntries"
              :key="entry.key"
              type="button"
              class="md-mobile-sheet-row dav-folder-row"
              :disabled="busy || disabled"
              :aria-label="t('打开文件夹：{0}', { 0: entry.name })"
              @click="enterFolder(entry)"
            >
              <span class="dav-item-icon is-folder" aria-hidden="true">
                <MdIcon name="folder" filled :size="20" />
              </span>
              <span class="md-mobile-sheet-copy dav-folder-copy">
                <b>{{ entry.name }}</b>
                <small v-if="formatModified(entry.lastModified)" class="dav-tabular">{{ formatModified(entry.lastModified) }}</small>
              </span>
              <MdIcon name="chevron_right" :size="18" class="dav-row-chevron" />
            </button>
          </div>
        </template>

        <template v-if="!isFolderPicker && bookEntries.length">
          <h3 class="md-mobile-sheet-label">{{ remoteSearchActive ? t('远端搜索结果 · {0}', { 0: bookEntries.length }) : t('书籍 · {0}', { 0: bookEntries.length }) }}</h3>
          <div class="md-mobile-sheet-card md-sheet-card-stack">
            <div
              v-for="entry in bookEntries"
              :key="entry.key"
              class="dav-book-item"
              :class="{
                'is-selected': isSelected(entry),
                'is-unsupported': !canReadRemote(entry),
                'is-shelved': isShelved(entry)
              }"
            >
              <button
                type="button"
                class="dav-item-trigger"
                :disabled="itemDisabled(entry)"
                :aria-pressed="selectionMode && canReadRemote(entry) && !isShelved(entry) ? isSelected(entry) : undefined"
                :aria-label="itemAriaLabel(entry)"
                @click="onItemClick(entry)"
              >
                <MdIcon
                  v-if="selectionMode"
                  :name="isSelected(entry) || isShelved(entry) ? 'check_circle' : 'radio_button_unchecked'"
                  :filled="isSelected(entry) || isShelved(entry)"
                  :size="20"
                  class="dav-item-check"
                  :class="{
                    'is-checked': isSelected(entry),
                    'is-shelved': isShelved(entry),
                    'is-disabled': !canReadRemote(entry)
                  }"
                />
                <span class="dav-item-icon" :class="entryToneClass(entry)" aria-hidden="true">
                  <MdIcon :name="entryIconName(entry)" :size="20" />
                </span>
                <span class="dav-item-main">
                  <span class="dav-item-name">{{ entry.name }}</span>
                  <span class="dav-item-meta">
                    <span class="dav-item-badge" :class="entryToneClass(entry)">{{ entryFormatLabel(entry) }}</span>
                    <span v-if="entry.size !== null" class="dav-meta-sep">{{ formatBytes(entry.size) }}</span>
                    <span v-if="formatModified(entry.lastModified)" class="dav-meta-sep">{{ formatModified(entry.lastModified) }}</span>
                    <span v-if="!canReadRemote(entry)" class="dav-meta-unsupported">{{ t('暂不支持') }}</span>
                  </span>
                </span>
              </button>
              <div v-if="!selectionMode && canReadRemote(entry)" class="dav-item-trailing">
                <MdIconButton
                  class="dav-add-btn"
                  :class="{ 'is-shelved': isShelved(entry) }"
                  :disabled="busy || disabled || isShelved(entry)"
                  :aria-label="t(isShelved(entry) ? '已在书架：{0}' : '添加到书架：{0}', { 0: entry.name })"
                  @click="addEntries([entry])"
                >
                  <MdIcon :name="isShelved(entry) ? 'check_circle' : 'add'" :filled="isShelved(entry)" :size="20" />
                </MdIconButton>
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>

    <template v-if="showFooterBar" #footer>
      <div v-if="isFolderPicker" class="dav-footer-bar">
        <span class="dav-footer-status">{{ breadcrumbs[breadcrumbs.length - 1]?.label || t(adapter?.rootLabel || '根目录') }}</span>
        <button
          type="button"
          class="md-filled-button dav-batch-add-btn"
          :disabled="disabled || saving || !adapter || isVirtualContainer"
          @click="confirmFolderPick"
        >
          {{ t('选择此目录') }}
        </button>
      </div>
      <div v-else-if="openingName && !adding" class="dav-footer-bar">
        <span class="dav-footer-status">{{ t('正在打开：{0}', { 0: openingName }) }}</span>
        <button type="button" class="md-text-button" :disabled="saving" @click="cancel">{{ t('取消') }}</button>
      </div>
      <div v-else-if="selectionMode" class="dav-footer-bar is-selection">
        <div class="dav-footer-select-meta">
          <button
            type="button"
            class="md-text-button dav-select-all-btn"
            :disabled="!selectableEntries.length || busy || saving"
            @click="toggleSelectAll"
          >
            <MdStableLabel
              :label="allSelectableSelected ? t('取消全选') : t('全选')"
              :candidates="[t('取消全选'), t('全选')]"
            />
          </button>
          <span class="dav-footer-status">{{ t('已选 {0} 本', { 0: selectedEntries.length }) }}</span>
        </div>
        <button
          type="button"
          class="md-filled-button dav-batch-add-btn"
          :disabled="!selectedEntries.length || busy || saving || disabled"
          @click="addEntries(selectedEntries)"
        >
          <MdStableLabel
            :label="adding ? t('添加中…') : t('添加到书架 ({0})', { 0: selectedEntries.length })"
            :candidates="[t('添加中…'), t('添加到书架 ({0})', { 0: selectedEntries.length })]"
          />
        </button>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type PropType } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import type { RemoteBrowserAdapter, RemoteBrowserBreadcrumb, RemoteBrowserClient, RemoteBrowserEntry } from '../services/remoteBrowserAdapter.ts';
import { canReadRemote } from '../services/remoteBooks.ts';
import { releaseReadingResources } from '../services/readingSession.ts';
import { retryFailedRemoteCovers } from '../services/bookCover.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import { formatBytes } from '../services/platform.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdStableLabel from './MdStableLabel.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import { toast } from '../services/toast.ts';

type SortBy = 'name' | 'size' | 'modified';
type SortDir = 'asc' | 'desc';

const props = defineProps({
  open: { type: Boolean, default: false },
  adapter: { type: Object as PropType<RemoteBrowserAdapter | null>, default: null },
  mode: { type: String as PropType<'browse' | 'pick-folder'>, default: 'browse' },
  panelId: { type: String, default: 'remote-browser-sheet' },
  title: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
  organizeFolders: { type: Boolean, default: true }
});
const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'busy', value: boolean): void;
  (e: 'saving', value: boolean): void;
  (e: 'opened-book'): void;
  (e: 'select-folder', payload: { id: string; name: string }): void;
}>();

const { t, locale } = useI18n();
const reader = useReaderStore();
const shelf = useShelfStore();

const breadcrumbNavRef = shallowRef<HTMLElement | null>(null);
const entries = shallowRef<RemoteBrowserEntry[]>([]);
const remoteSearchResults = shallowRef<RemoteBrowserEntry[] | null>(null);
const remoteSearchActive = ref(false);
const searchingRemote = ref(false);
const activeSpaceId = ref('');
const trail = shallowRef<RemoteBrowserBreadcrumb[]>([]);
const loaded = ref(false);
const busy = ref(false);
const loadingDir = ref(false);
const openingName = ref('');
const adding = ref(false);
const saving = ref(false);
const query = ref('');
const sortBy = ref<SortBy>('name');
const sortDir = ref<SortDir>('asc');
const navDirection = ref<'forward' | 'backward' | ''>('');
const selectionMode = ref(false);
const selectedKeys = shallowRef(new Set<string>());
const entryIds = shallowRef(new Map<string, string>());
const shelfIds = computed(() => new Set(shelf.library.map(book => book.id)));

let client: RemoteBrowserClient | null = null;
let generation = 0;
let searchGeneration = 0;
let searchTimer: ReturnType<typeof setTimeout> | null = null;
let unmounted = false;

const isFolderPicker = computed(() => props.mode === 'pick-folder');
const spaceOptions = computed(() => (
  (props.adapter?.spaces ?? []).map(space => ({ value: space.id, label: space.label }))
));
const hasRemoteSearch = computed(() => Boolean(props.adapter?.searchRemote && !isFolderPicker.value));
const currentDirKey = computed(() => trail.value[trail.value.length - 1]?.key || props.adapter?.rootKey || '');
const atRoot = computed(() => !props.adapter || trail.value.length <= 1 || props.adapter.isAtRoot(currentDirKey.value));
const isVirtualContainer = computed(() => Boolean(props.adapter?.isVirtualContainer?.(currentDirKey.value)));
const errorToastId = computed(() => `${props.panelId}-error`);

const breadcrumbs = computed<RemoteBrowserBreadcrumb[]>(() => {
  if (!props.adapter) return [];
  const raw = props.adapter.breadcrumbs(trail.value);
  return raw.map((item, idx) => (idx === 0 ? { ...item, label: t(item.label) } : item));
});

const sheetTitle = computed(() => {
  if (props.title && atRoot.value) return props.title;
  if (atRoot.value) return t(props.adapter?.defaultTitle || '远程目录');
  return breadcrumbs.value[breadcrumbs.value.length - 1]?.label || t(props.adapter?.defaultTitle || '远程目录');
});
const sheetBackLabel = computed(() => (atRoot.value ? '' : t('上一级')));
const showFooterBar = computed(() => Boolean(isFolderPicker.value || (openingName.value && !adding.value) || selectionMode.value));

watch(breadcrumbs, () => {
  void nextTick(() => {
    const nav = breadcrumbNavRef.value;
    if (nav) nav.scrollLeft = nav.scrollWidth;
  });
});

const sortLabelKey = computed(() => {
  if (sortBy.value === 'size') return '按大小';
  if (sortBy.value === 'modified') return '按时间';
  return '按名称';
});

function cycleSort() {
  if (sortBy.value === 'name') {
    sortBy.value = 'size';
    sortDir.value = 'desc';
  } else if (sortBy.value === 'size') {
    sortBy.value = 'modified';
    sortDir.value = 'desc';
  } else {
    sortBy.value = 'name';
    sortDir.value = 'asc';
  }
}

const isShelved = (entry: RemoteBrowserEntry) => shelfIds.value.has(entryIds.value.get(entry.key) || '');
const isSelected = (entry: RemoteBrowserEntry) => selectedKeys.value.has(entry.key);

const visibleEntries = computed(() => (
  isFolderPicker.value ? entries.value.filter(entry => entry.directory) : entries.value
));

const filteredEntries = computed(() => {
  if (remoteSearchActive.value && remoteSearchResults.value !== null) {
    const dir = sortDir.value === 'asc' ? 1 : -1;
    return [...remoteSearchResults.value].sort((a, b) => {
      if (a.directory !== b.directory) return Number(b.directory) - Number(a.directory);
      let diff = 0;
      if (sortBy.value === 'size') diff = (a.size ?? -1) - (b.size ?? -1);
      else if (sortBy.value === 'modified') diff = (a.lastModified ?? 0) - (b.lastModified ?? 0);
      else diff = a.name.localeCompare(b.name, undefined, { numeric: true });
      if (diff !== 0) return diff * dir;
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }
  const keyword = query.value.toLowerCase();
  const base = keyword && !hasRemoteSearch.value
    ? visibleEntries.value.filter(entry => entry.name.toLowerCase().includes(keyword))
    : visibleEntries.value;
  const dir = sortDir.value === 'asc' ? 1 : -1;
  return [...base].sort((a, b) => {
    if (a.directory !== b.directory) return Number(b.directory) - Number(a.directory);
    let diff = 0;
    if (sortBy.value === 'size') {
      diff = (a.size ?? -1) - (b.size ?? -1);
    } else if (sortBy.value === 'modified') {
      diff = (a.lastModified ?? 0) - (b.lastModified ?? 0);
    } else {
      diff = a.name.localeCompare(b.name, undefined, { numeric: true });
    }
    if (diff !== 0) return diff * dir;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
});

const folderEntries = computed(() => filteredEntries.value.filter(entry => entry.directory));
const bookEntries = computed(() => filteredEntries.value.filter(entry => !entry.directory));
const selectableEntries = computed(() => bookEntries.value.filter(entry => canReadRemote(entry) && !isShelved(entry)));
const selectedEntries = computed(() => selectableEntries.value.filter(entry => selectedKeys.value.has(entry.key)));
const allSelectableSelected = computed(() => (
  selectableEntries.value.length > 0
  && selectableEntries.value.every(entry => selectedKeys.value.has(entry.key))
));

function entryExtension(name: string): string {
  if (/\.kepub\.epub$/i.test(name)) return 'EPUB';
  const match = /\.([^.]+)$/.exec(name);
  return match ? match[1].toUpperCase() : '';
}

function entryFormatLabel(entry: RemoteBrowserEntry): string {
  if (entry.directory) return t('文件夹');
  return entryExtension(entry.name) || t('未知');
}

function entryToneClass(entry: RemoteBrowserEntry): string {
  if (entry.directory) return 'is-folder';
  if (!canReadRemote(entry)) return 'is-unsupported';
  if (/\.epub$/i.test(entry.name)) return 'is-epub';
  if (/\.pdf$/i.test(entry.name)) return 'is-pdf';
  if (/\.(cbz|zip)$/i.test(entry.name)) return 'is-comic';
  return 'is-text';
}

function entryIconName(entry: RemoteBrowserEntry): string {
  if (entry.directory) return 'folder';
  if (!canReadRemote(entry)) return 'file_open';
  if (/\.epub$/i.test(entry.name)) return 'auto_stories';
  if (/\.pdf$/i.test(entry.name)) return 'article';
  if (/\.(cbz|zip)$/i.test(entry.name)) return 'collections_bookmark';
  return 'text_fields';
}

function formatModified(timestamp: number | null | undefined): string {
  if (!timestamp || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  try {
    return new Intl.DateTimeFormat(locale.value, sameYear
      ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
      : { year: 'numeric', month: 'numeric', day: 'numeric' }
    ).format(date);
  } catch {
    return '';
  }
}

function itemDisabled(entry: RemoteBrowserEntry): boolean {
  if (props.disabled || !canReadRemote(entry)) return true;
  if (selectionMode.value) return saving.value || adding.value || isShelved(entry);
  return busy.value;
}

function itemAriaLabel(entry: RemoteBrowserEntry): string {
  if (selectionMode.value) {
    return isShelved(entry)
      ? t('已在书架：{0}', { 0: entry.name })
      : `${t('选择')}: ${entry.name}`;
  }
  return t('在线阅读：{0}', { 0: entry.name });
}

function clearSelection() {
  selectionMode.value = false;
  if (selectedKeys.value.size) selectedKeys.value = new Set();
}

function toggleSelectionMode() {
  if (selectionMode.value) clearSelection();
  else if (selectableEntries.value.length) selectionMode.value = true;
}

function toggleSelectEntry(entry: RemoteBrowserEntry) {
  if (entry.directory || !canReadRemote(entry) || isShelved(entry)) return;
  const next = new Set(selectedKeys.value);
  if (next.has(entry.key)) next.delete(entry.key);
  else next.add(entry.key);
  selectedKeys.value = next;
}

function toggleSelectAll() {
  selectedKeys.value = allSelectableSelected.value
    ? new Set()
    : new Set(selectableEntries.value.map(entry => entry.key));
}

function onItemClick(entry: RemoteBrowserEntry) {
  if (!canReadRemote(entry)) return;
  if (selectionMode.value) {
    toggleSelectEntry(entry);
    return;
  }
  void read(entry);
}

function setBusy(value: boolean) { busy.value = value; if (!unmounted) emit('busy', value); }
function setSaving(value: boolean) { saving.value = value; if (!unmounted) emit('saving', value); }

function clearRemoteSearch() {
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  searchGeneration++;
  searchingRemote.value = false;
  remoteSearchActive.value = false;
  remoteSearchResults.value = null;
}

function cancel() {
  generation++;
  clearRemoteSearch();
  client?.close();
  client = null;
  loadingDir.value = false;
  setSaving(false);
  setBusy(false);
  openingName.value = '';
  adding.value = false;
}

function initActiveSpace() {
  const adapter = props.adapter;
  activeSpaceId.value = adapter?.initialSpaceId || adapter?.spaces?.[0]?.id || '';
}

function reset() {
  cancel();
  query.value = '';
  navDirection.value = '';
  clearSelection();
  entries.value = [];
  initActiveSpace();
  trail.value = props.adapter ? [{ key: props.adapter.rootKey, label: props.adapter.rootLabel }] : [];
  loaded.value = false;
  entryIds.value = new Map();
  toast.dismiss(errorToastId.value);
}

function relativeFolderPath(): string {
  if (remoteSearchActive.value) return '';
  const segs = trail.value.slice(1).map(item => item.label.trim()).filter(Boolean);
  return segs.length ? '/' + segs.join('/') : '';
}

function switchSpace(value: string | number) {
  const activeAdapter = props.adapter;
  if (!activeAdapter || busy.value || props.disabled) return;
  const targetId = String(value);
  const space = activeAdapter.spaces?.find(item => item.id === targetId);
  if (!space || targetId === activeSpaceId.value) return;
  activeSpaceId.value = space.id;
  void browse(space.rootKey, '', [{ key: space.rootKey, label: space.label }]);
}

watch(() => props.adapter?.rootKey, () => {
  reset();
  if (props.open && props.adapter && !props.disabled) {
    void browse(props.adapter.rootKey, '', [{ key: props.adapter.rootKey, label: props.adapter.rootLabel }]);
  }
}, { immediate: true });

watch(query, raw => {
  if (!hasRemoteSearch.value) return;
  if (searchTimer) {
    clearTimeout(searchTimer);
    searchTimer = null;
  }
  const keyword = raw.trim();
  if (!keyword) {
    clearRemoteSearch();
    return;
  }
  const activeAdapter = props.adapter;
  if (!activeAdapter?.searchRemote) return;
  const token = ++searchGeneration;
  searchingRemote.value = true;
  clearSelection();
  searchTimer = setTimeout(async () => {
    searchTimer = null;
    try {
      const results = await activeAdapter.searchRemote!(keyword);
      if (searchGeneration !== token || unmounted) return;
      remoteSearchResults.value = results;
      remoteSearchActive.value = true;
      toast.dismiss(errorToastId.value);
    } catch (failure) {
      if (searchGeneration !== token || unmounted) return;
      toast.error(t(activeAdapter.errorMessage(failure)), { id: errorToastId.value });
    } finally {
      if (searchGeneration === token) searchingRemote.value = false;
    }
  }, 400);
});

watch(filteredEntries, async currentEntries => {
  const activeAdapter = props.adapter;
  if (!activeAdapter || isFolderPicker.value) return;
  const pairs = await Promise.all(
    currentEntries
      .filter(entry => !entry.directory && canReadRemote(entry))
      .map(async entry => [entry.key, await activeAdapter.computeEntryId(entry)] as const)
  );
  if (filteredEntries.value === currentEntries && props.adapter === activeAdapter) {
    const next = new Map(entryIds.value);
    for (const [k, v] of pairs) next.set(k, v);
    entryIds.value = next;
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  if (!adding.value) cancel();
});

async function browse(key: string, direction: 'forward' | 'backward' | '' = '', nextTrail?: RemoteBrowserBreadcrumb[]) {
  const activeAdapter = props.adapter;
  if (!activeAdapter || busy.value || props.disabled || !key) return;
  const token = ++generation;
  clearRemoteSearch();
  query.value = '';
  clearSelection();
  setBusy(true);
  loadingDir.value = true;
  try {
    const active = activeAdapter.createClient();
    client = active;
    const next = await active.list(key);
    if (generation !== token) return;
    navDirection.value = direction;
    entries.value = next;
    trail.value = nextTrail ?? (trail.value.length ? trail.value : [{ key: activeAdapter.rootKey, label: activeAdapter.rootLabel }]);
    loaded.value = true;
    toast.dismiss(errorToastId.value);
  } catch (failure) {
    if (generation === token) {
      toast.error(t(activeAdapter.errorMessage(failure)), { id: errorToastId.value });
    }
  } finally {
    if (generation === token) {
      client?.close();
      client = null;
      loadingDir.value = false;
      setBusy(false);
    }
  }
}

function enterFolder(entry: RemoteBrowserEntry) {
  const baseTrail = trail.value.length || !props.adapter
    ? trail.value
    : [{ key: props.adapter.rootKey, label: props.adapter.rootLabel }];
  const nextTrail = [...baseTrail, { key: entry.folderId || entry.key, label: entry.name }];
  void browse(entry.folderId || entry.key, 'forward', nextTrail);
}

function navigateToBreadcrumb(index: number) {
  const activeAdapter = props.adapter;
  if (!activeAdapter) return;
  const current = breadcrumbs.value;
  if (index < 0 || index >= current.length) return;
  const target = current[index];
  const rootItem = trail.value[0] || { key: activeAdapter.rootKey, label: activeAdapter.rootLabel };
  const nextTrail = index === 0
    ? [rootItem]
    : [rootItem, ...current.slice(1, index + 1)];
  void browse(target.key, 'backward', nextTrail);
}

watch(() => props.open, isOpen => {
  if (isOpen) {
    if (props.adapter && !loaded.value && !busy.value && !props.disabled) {
      const initialTrail = [{ key: props.adapter.rootKey, label: props.adapter.rootLabel }];
      void browse(currentDirKey.value || props.adapter.rootKey, '', trail.value.length ? trail.value : initialTrail);
    }
  } else if (!adding.value) {
    cancel();
  }
}, { immediate: true });

function up() {
  if (atRoot.value || !props.adapter) return;
  const nextTrail = trail.value.slice(0, -1);
  const parent = nextTrail[nextTrail.length - 1] || { key: props.adapter.rootKey, label: props.adapter.rootLabel };
  void browse(parent.key, 'backward', nextTrail.length ? nextTrail : [parent]);
}

function handleBack() {
  if (!atRoot.value && !busy.value) up();
}

function handleCancel() {
  if (selectionMode.value && !saving.value) {
    clearSelection();
    return;
  }
  if (!atRoot.value && !busy.value) {
    up();
    return;
  }
  emit('close');
}

function confirmFolderPick() {
  if (!props.adapter) return;
  const current = trail.value[trail.value.length - 1];
  emit('select-folder', {
    id: current?.key || props.adapter.rootKey,
    name: current?.label || props.adapter.rootLabel
  });
}

async function addEntries(targets: RemoteBrowserEntry[]) {
  const activeAdapter = props.adapter;
  const eligible = targets.filter(entry => !entry.directory && canReadRemote(entry) && !isShelved(entry));
  if (!activeAdapter || !eligible.length || busy.value || props.disabled) return;
  const token = ++generation;
  setBusy(true);
  setSaving(true);
  adding.value = true;
  const folderPath = relativeFolderPath();
  try {
    const placeholders = await Promise.all(
      eligible.map(entry => activeAdapter.createPlaceholder(entry, folderPath))
    );
    if (generation !== token) return;
    let added = 0;
    if (activeAdapter.provider === 'gdrive') {
      const sample = placeholders[0]?.source as { accountSub?: string; rootFolderId?: string } | undefined;
      const result = await shelf.addGDriveBooks(
        placeholders,
        sample?.accountSub || '',
        sample?.rootFolderId || activeAdapter.rootKey,
        () => generation === token,
        { organizeByFolder: props.organizeFolders }
      );
      added = result.added;
    } else if (activeAdapter.provider === 'onedrive') {
      const sample = placeholders[0]?.source as {
        accountId?: string;
        rootFolderId?: string;
        rootFolderDriveId?: string | null;
      } | undefined;
      const result = await shelf.addOneDriveBooks(
        placeholders,
        sample?.accountId || '',
        sample?.rootFolderId || 'root',
        () => generation === token,
        {
          rootFolderDriveId: sample?.rootFolderDriveId ?? null,
          organizeByFolder: props.organizeFolders
        }
      );
      added = result.added;
    } else {
      const sample = placeholders[0]?.source as { root?: string; username?: string } | undefined;
      const result = await shelf.addRemoteBooks(
        placeholders,
        sample?.root || activeAdapter.rootKey,
        sample?.username || '',
        () => generation === token,
        { organizeByFolder: props.organizeFolders }
      );
      added = result.added;
    }
    if (generation !== token) return;
    retryFailedRemoteCovers();
    if (!unmounted) {
      const nextMap = new Map(entryIds.value);
      placeholders.forEach((item, index) => {
        nextMap.set(eligible[index].key, item.book.id);
      });
      entryIds.value = nextMap;
      if (selectionMode.value) clearSelection();
      if (added > 0) {
        toast.success(t('已新增 {0} 本云端作品到书架', { 0: added }), { id: `${props.panelId}-add` });
      }
    }
  } catch (failure) {
    if (generation === token && !unmounted) {
      toast.error(t(activeAdapter.errorMessage(failure)), { id: `${props.panelId}-error` });
    }
  } finally {
    if (generation === token) {
      setSaving(false);
      setBusy(false);
      adding.value = false;
    }
  }
}

async function read(entry: RemoteBrowserEntry) {
  const activeAdapter = props.adapter;
  if (!activeAdapter || busy.value || props.disabled || reader.openingBook) return;
  const token = ++generation;
  setBusy(true);
  openingName.value = entry.name;
  let book: Awaited<ReturnType<RemoteBrowserClient['openBook']>> | null = null;
  try {
    const active = activeAdapter.createClient();
    client = active;
    book = await active.openBook(entry, message => {
      if (book && reader.currentBook === book) reader.openError = t(message);
    }, new AbortController().signal);
    if (generation !== token) {
      await releaseReadingResources(book);
      return;
    }
    client = null;
    const opened = await reader.openRemoteBook(book);
    if (!opened) {
      throw new Error('无法打开远程书籍，请检查网络或文件格式');
    }
    if (!unmounted) emit('opened-book');
  } catch (failure) {
    if (generation === token) {
      toast.error(t(activeAdapter.errorMessage(failure)), { id: errorToastId.value });
    }
  } finally {
    if (generation === token) {
      client?.close();
      client = null;
      setBusy(false);
      openingName.value = '';
    }
  }
}
</script>

<style scoped>
.dav-header-action {
  --icon-button-background: var(--md-surface);
  width: 36px;
  height: 36px;
  flex: none;
  margin-inline-start: auto;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
}

.dav-header-action:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.dav-header-action.is-spinning :deep(.md3-icon) {
  animation: dav-spin 0.9s linear infinite;
}

html[data-surface-material="frosted"] .dav-header-action {
  --icon-button-background: var(--md-glass-sheet-card);
}

@keyframes dav-spin {
  to { transform: rotate(360deg); }
}

.dav-browser {
  min-width: 0;
  color: var(--md-on-surface);
}

.dav-space-switcher {
  margin-bottom: 12px;
}

.dav-space-switcher :deep(.md-segmented) {
  --md-segmented-bg: var(--md-surface);
  border-radius: 999px;
}

html[data-surface-material="frosted"] .dav-space-switcher :deep(.md-segmented) {
  --md-segmented-bg: var(--md-glass-sheet-card);
}

.dav-space-switcher :deep(.md-segmented-option) {
  min-height: 36px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
}

.dav-breadcrumbs {
  display: flex;
  align-items: center;
  min-width: 0;
  margin: 0 2px 10px;
  overflow-x: auto;
  scrollbar-width: none;
  -webkit-overflow-scrolling: touch;
}

.dav-breadcrumbs::-webkit-scrollbar {
  display: none;
}

.dav-crumb {
  display: inline-flex;
  align-items: center;
  flex: none;
  gap: 2px;
  min-height: 28px;
  padding: 0 6px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}

.dav-crumb:hover:not(:disabled) {
  background: color-mix(in oklab, var(--md-on-surface) 6%, transparent);
  color: var(--md-on-surface);
}

.dav-crumb.is-current {
  color: var(--md-on-surface);
  font-weight: 600;
  cursor: default;
}

.dav-crumb:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.dav-crumb-sep {
  color: var(--md-outline);
  margin-right: 1px;
}

.dav-toolbar {
  display: grid;
  gap: 8px;
  margin-bottom: 14px;
}

.dav-search {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 40px;
  padding: 0 8px 0 12px;
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--md-on-surface);
}

html[data-surface-material="frosted"] .dav-search {
  background: var(--md-glass-sheet-card);
}

.dav-search-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.dav-search-input {
  flex: 1;
  min-width: 0;
  width: 100%;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 13px;
  outline: none;
}

.dav-search-input::-webkit-search-cancel-button {
  display: none;
}

.dav-search-input::placeholder {
  color: var(--md-on-surface-variant);
}

.dav-search-clear {
  display: grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.dav-tools-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 2px;
}

.dav-sort-group {
  display: inline-flex;
  align-items: center;
}

.dav-tool-btn {
  min-height: 32px;
  padding: 0 10px;
  font-size: 12px;
  white-space: nowrap;
}

.dav-sort-dir {
  width: 28px;
  height: 28px;
  color: var(--md-on-surface-variant);
}

.dav-sort-dir :deep(.md3-icon) {
  transition: transform 180ms cubic-bezier(0.2, 0, 0, 1);
}

.dav-sort-dir.is-asc :deep(.md3-icon) {
  transform: rotate(180deg);
}

.dav-select-btn.is-active {
  color: var(--md-primary);
  font-weight: 600;
}

.dav-folder-row {
  gap: 12px;
  min-height: 56px;
  padding: 10px 14px;
  cursor: pointer;
}

.dav-folder-row:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.dav-folder-copy {
  display: grid;
  gap: 2px;
}

.dav-tabular {
  font-variant-numeric: tabular-nums;
}

.dav-row-chevron {
  flex: none;
  color: var(--md-outline);
}

.dav-book-item {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
  min-height: 58px;
  transition: background-color 140ms ease;
}

.dav-book-item.is-selected {
  background: color-mix(in oklab, var(--md-primary-container) 45%, transparent);
}

.dav-book-item.is-unsupported {
  opacity: 0.62;
}

.dav-item-trigger {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 10px 8px 10px 14px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.dav-item-trigger:hover:not(:disabled) {
  background: color-mix(in oklab, var(--md-on-surface) 4%, transparent);
}

.dav-item-trigger:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
  border-radius: 10px;
}

.dav-item-trigger:disabled {
  cursor: default;
}

.dav-item-check {
  flex: none;
  color: var(--md-outline);
}

.dav-item-check.is-checked {
  color: var(--md-primary);
}

.dav-item-check.is-shelved {
  color: var(--md-primary);
  opacity: 0.55;
}

.dav-item-check.is-disabled {
  opacity: 0.35;
}

.dav-item-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.dav-item-icon.is-folder {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.dav-item-icon.is-epub {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.dav-item-icon.is-pdf {
  background: var(--md-error-container);
  color: var(--md-on-error-container);
}

.dav-item-icon.is-comic {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.dav-item-icon.is-text {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.dav-item-main {
  display: grid;
  gap: 3px;
  flex: 1;
  min-width: 0;
}

.dav-item-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.38;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}

.dav-item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px 5px;
  font-size: 11px;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

.dav-item-badge {
  display: inline-flex;
  align-items: center;
  height: 16px;
  padding: 0 5px;
  border-radius: 5px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 10px;
  font-weight: 600;
  letter-spacing: 0.02em;
}

.dav-item-badge.is-epub {
  background: color-mix(in oklab, var(--md-primary-container) 70%, transparent);
  color: var(--md-on-primary-container);
}

.dav-item-badge.is-pdf {
  background: color-mix(in oklab, var(--md-error-container) 70%, transparent);
  color: var(--md-on-error-container);
}

.dav-item-badge.is-comic {
  background: color-mix(in oklab, var(--md-tertiary-container) 70%, transparent);
  color: var(--md-on-tertiary-container);
}

.dav-meta-sep::before {
  content: '·';
  margin-right: 5px;
  color: var(--md-outline);
}

.dav-meta-unsupported {
  color: var(--md-on-surface-variant);
}

.dav-item-trailing {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
  padding-right: 8px;
}

.dav-add-btn {
  width: 34px;
  height: 34px;
  color: var(--md-on-surface-variant);
}

.dav-add-btn.is-shelved {
  color: var(--md-primary);
  opacity: 0.85;
}

.dav-skeleton-card {
  padding: 4px 0;
}

.dav-skeleton-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 11px 14px;
}

.dav-skeleton-icon {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  background: var(--md-surface-high);
  animation: dav-pulse 1.2s ease-in-out infinite;
}

.dav-skeleton-copy {
  display: grid;
  gap: 7px;
  flex: 1;
}

.dav-skeleton-line {
  height: 11px;
  border-radius: 6px;
  background: var(--md-surface-high);
  animation: dav-pulse 1.2s ease-in-out infinite;
}

.dav-skeleton-line.is-title {
  width: 68%;
  height: 13px;
}

.dav-skeleton-line.is-meta {
  width: 38%;
}

@keyframes dav-pulse {
  50% { opacity: 0.55; }
}

.dav-empty-state {
  display: grid;
  justify-items: center;
  gap: 10px;
  padding: 48px 16px;
  text-align: center;
  color: var(--md-on-surface-variant);
}

.dav-empty-icon {
  color: var(--md-outline);
}

.dav-empty-state p {
  margin: 0;
  font-size: 13px;
}

.dav-footer-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 40px;
}

.dav-footer-select-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.dav-select-all-btn {
  min-height: 36px;
  padding: 0 8px;
  font-size: 12px;
  white-space: nowrap;
}

.dav-footer-status {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dav-batch-add-btn {
  flex: none;
  min-height: 38px;
  padding: 0 14px;
  font-size: 13px;
  white-space: nowrap;
}

@media (max-width: 899px) {
  .dav-search-input {
    font-size: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .dav-header-action.is-spinning :deep(.md3-icon),
  .dav-skeleton-icon,
  .dav-skeleton-line {
    animation: none;
  }
  .dav-sort-dir :deep(.md3-icon),
  .dav-crumb,
  .dav-book-item {
    transition: none;
  }
}
</style>
