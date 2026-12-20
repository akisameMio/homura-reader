<template>
  <header class="library-header-bar md-topbar-fade z-20">
    <div
      ref="toolbarRef"
      class="library-toolbar"
      :class="{ 'is-pill-expanded': pillExpanded }"
      :style="{ '--library-pill-button-count': 2 + Number(showFullscreen) + Number(!!$slots.actions) + Number(selectionVisible) }"
    >
      <div class="library-toolbar-title" :inert="pillExpanded && isCompact">
        <Transition name="md-topbar-title" mode="out-in" appear>
          <button
            v-if="renamable"
            :key="title"
            type="button"
            class="md-topbar-title library-title-text group flex items-center gap-1.5 text-left"
            :title="t('重命名书库')"
            :aria-label="t('重命名书库：{0}', { 0: title })"
            @click="$emit('rename')"
          >
            <span class="min-w-0 truncate">{{ title }}</span>
            <MdIcon name="edit" :size="14" class="shrink-0 text-[var(--md-on-surface-variant)] opacity-50 group-hover:opacity-80 transition-opacity duration-200" />
          </button>
          <h1 v-else :key="title" class="md-topbar-title library-title-text truncate">{{ title }}</h1>
        </Transition>
      </div>

      <div
        ref="pillTrackRef"
        class="library-pill-track"
        :class="{ 'is-morphing': pillMorphing }"
        @pointermove="onToolPointerMove"
        @pointerleave="hideToolTooltip"
        @pointerdown="onToolPointerDown"
      >
        <div class="library-pill-surface"></div>
        <div class="library-pill-content">
          <div class="library-pill-buttons" :inert="pillExpanded">
            <ShelfToolTooltip v-if="showFullscreen" :label="fullscreenLabel">
              <MdIconButton
                preserve-user-activation
                hover-layer
                class="library-tool"
                :class="{ 'is-active': ui.fullscreen }"
                :aria-label="fullscreenLabel"
                :aria-pressed="ui.fullscreen"
                @click="ui.toggleFullscreen()"
              >
                <MdIcon :name="ui.fullscreen ? 'fullscreen_exit' : 'fullscreen'" :size="20" />
              </MdIconButton>
            </ShelfToolTooltip>
            <div v-if="$slots.actions">
              <slot name="actions" />
            </div>
            <ShelfToolTooltip :label="t('筛选与排序')">
              <MdIconButton
                hover-layer
                class="library-tool"
                :class="{ 'is-active': hasCustomFilterOrSort }"
                :aria-label="t('筛选与排序')"
                :aria-expanded="filterOpen"
                aria-haspopup="dialog"
                aria-controls="shelf-filter-sheet"
                @click="$emit('update:filterOpen', true)"
              >
                <MdIcon name="tune" :size="20" />
              </MdIconButton>
            </ShelfToolTooltip>
            <ShelfToolTooltip v-if="selectionVisible" :label="t('选择')">
              <MdIconButton
                ref="selectionButtonRef"
                hover-layer
                class="library-tool"
                :aria-label="t('选择')"
                aria-controls="library-toolbar-selection"
                :aria-expanded="selecting"
                :disabled="!selectable"
                @click="emit('start-selection')"
              >
                <MdIcon name="check_circle" :size="20" />
              </MdIconButton>
            </ShelfToolTooltip>
            <ShelfToolTooltip :label="t('搜索书名、作者')" align-end>
              <MdIconButton
                ref="searchButtonRef"
                preserve-user-activation
                hover-layer
                class="library-tool"
                :class="{ 'is-active': !!query }"
                :aria-label="t('搜索书名、作者')"
                aria-controls="library-toolbar-search"
                :aria-expanded="searchOpen"
                @click="openSearch"
              >
                <MdIcon name="search" :size="20" :class="{ 'is-search-morph-hidden': searchMorphActive }" />
              </MdIconButton>
            </ShelfToolTooltip>
          </div>
          <div
            ref="searchFieldRef"
            id="library-toolbar-search"
            class="library-search-field"
            role="search"
            :class="{ 'is-active-field': expandedField === 'search' }"
            :inert="pillMode !== 'search'"
            @focusout="onSearchFocusOut"
            @keydown="onSearchKeydown"
          >
            <MdIcon name="search" :size="20" class="library-search-icon" :class="{ 'is-search-morph-hidden': searchMorphActive }" />
            <input
              ref="searchInputRef"
              :value="draftQuery"
              @compositionstart="onSearchCompositionStart"
              @compositionend="onSearchCompositionEnd"
              @input="onSearchInput"
              type="search"
              inputmode="search"
              enterkeyhint="search"
              autocomplete="off"
              autocapitalize="off"
              spellcheck="false"
              :aria-label="t('搜索书名、作者')"
              :placeholder="t('搜索书名、作者')"
              class="library-search-input"
            />
            <ShelfToolTooltip v-if="draftQuery || query" :label="t('清空搜索')" align-end>
              <MdIconButton
                preserve-user-activation
                hover-layer
                class="library-tool library-search-end"
                :aria-label="t('清空搜索')"
                @pointerdown.prevent
                @click="clearSearch"
              >
                <MdIcon name="close" :size="18" />
              </MdIconButton>
            </ShelfToolTooltip>
          </div>
          <div
            id="library-toolbar-selection"
            ref="selectionFieldRef"
            class="library-selection-field"
            :class="{ 'is-active-field': expandedField === 'selection' }"
            :inert="!selecting"
          ></div>
          <span
            class="library-search-morph-icon"
            :class="{ 'is-active': searchMorphActive }"
            aria-hidden="true"
          >
            <MdIcon name="search" :size="20" />
          </span>
        </div>
      </div>
    </div>
  </header>

  <MobileBottomSheet
    :open="filterOpen"
    desktop-side
    auto-height
    panel-id="shelf-filter-sheet"
    :title="t('筛选与排序')"
    title-id="shelf-filter-title"
    footer-class="shelf-filter-footer"
    @close="$emit('update:filterOpen', false)"
    @cancel="$emit('update:filterOpen', false)"
  >

    <h3 id="shelf-category-label" class="md-mobile-sheet-label">{{ t('作品分类') }}</h3>
    <div class="md-mobile-sheet-card shelf-filter-card">
      <div class="shelf-filter-chips" role="group" aria-labelledby="shelf-category-label">
        <button
          v-for="option in categories"
          :key="option.value"
          type="button"
          class="md-filter-chip"
          :class="{ 'is-selected': type === option.value }"
          :aria-pressed="type === option.value"
          @click="$emit('update:type', option.value)"
        >
          <span class="md-filter-chip-check" aria-hidden="true">
            <MdIcon name="check" :size="18" />
          </span>
          <span>{{ t(option.label) }}</span>
        </button>
      </div>
    </div>

    <h3 id="shelf-format-label" class="md-mobile-sheet-label">{{ t('文件格式') }}</h3>
    <div class="md-mobile-sheet-card shelf-filter-card">
      <div class="shelf-filter-chips" role="group" aria-labelledby="shelf-format-label">
        <button
          v-for="option in formatOptions"
          :key="option.value"
          type="button"
          class="md-filter-chip"
          :class="{ 'is-selected': isFormatSelected(option.value) }"
          :aria-pressed="isFormatSelected(option.value)"
          @click="$emit('update:type', option.value)"
        >
          <span class="md-filter-chip-check" aria-hidden="true">
            <MdIcon name="check" :size="18" />
          </span>
          <span>{{ t(option.label) }}</span>
        </button>
      </div>
    </div>

    <h3 id="shelf-status-label" class="md-mobile-sheet-label">{{ t('阅读状态') }}</h3>
    <div class="md-mobile-sheet-card shelf-filter-card">
      <div class="shelf-filter-chips" role="group" aria-labelledby="shelf-status-label">
        <button
          v-for="option in statusOptions"
          :key="option.value"
          type="button"
          class="md-filter-chip"
          :class="{ 'is-selected': status === option.value }"
          :aria-pressed="status === option.value"
          @click="$emit('update:status', option.value)"
        >
          <span class="md-filter-chip-check" aria-hidden="true">
            <MdIcon name="check" :size="18" />
          </span>
          <span>{{ t(option.label) }}</span>
        </button>
      </div>
    </div>

    <h3 id="shelf-sort-label" class="md-mobile-sheet-label">{{ t('排序方式') }}</h3>
    <div class="md-mobile-sheet-card shelf-filter-card">
      <div class="shelf-filter-chips" role="group" aria-labelledby="shelf-sort-label">
        <button
          v-for="option in sortOptions"
          :key="option.value"
          type="button"
          class="md-filter-chip"
          :class="{ 'is-selected': sort === option.value }"
          :aria-pressed="sort === option.value"
          @click="$emit('update:sort', option.value)"
        >
          <span class="md-filter-chip-check" aria-hidden="true">
            <MdIcon name="check" :size="18" />
          </span>
          <span>{{ t(option.label) }}</span>
        </button>
      </div>
    </div>

    <template #footer>
      <button
        type="button"
        class="md-text-button shelf-filter-reset"
        :disabled="!hasCustomFilterOrSort"
        @click="resetFilterAndSort"
      >
        {{ t('恢复默认') }}
      </button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, shallowRef, onBeforeUnmount } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { shelfCategoryFilters as categories, shelfFormatFilters, shelfSortOptions as sortOptions, shelfStatusFilters as statusOptions } from '../services/shelfSections.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import ShelfToolTooltip from './ShelfToolTooltip.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  title: { type: String, default: '书架' },
  filterOpen: { type: Boolean, default: false },
  query: { type: String, default: '' },
  type: { type: String, default: 'all' },
  status: { type: String, default: 'all' },
  sort: { type: String, default: 'title' },
  renamable: { type: Boolean, default: false },
  selectionVisible: { type: Boolean, default: false },
  selectable: { type: Boolean, default: false },
  selecting: { type: Boolean, default: false }
});

const emit = defineEmits(['update:query', 'update:type', 'update:status', 'update:sort', 'update:filterOpen', 'rename', 'start-selection']);

const settings = useSettingsStore();
const ui = useUiStore();
const { isCompact } = useViewport();
const showFullscreen = computed(() => !isCompact.value && settings.showFullscreenButton);
const fullscreenLabel = computed(() => ui.fullscreen ? t('退出全屏 (F)') : t('全屏 (F)'));

const searchOpen = ref(false);
const draftQuery = ref(props.query);
const isComposing = ref(false);
const hasActiveQuery = computed(() => Boolean(draftQuery.value.trim() || props.query.trim()));
const pillMode = computed(() => props.selecting ? 'selection' : searchOpen.value ? 'search' : 'tools');
const pillExpanded = computed(() => pillMode.value !== 'tools');
const expandedField = ref<'search' | 'selection'>('search');
const pillMorphing = ref(false);
const searchMorphActive = computed(() => expandedField.value === 'search' && pillMorphing.value);
const toolbarRef = shallowRef<HTMLElement | null>(null);
const pillTrackRef = shallowRef<HTMLElement | null>(null);
const searchFieldRef = shallowRef<HTMLElement | null>(null);
const searchInputRef = shallowRef<HTMLInputElement | null>(null);
const searchButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const selectionFieldRef = shallowRef<HTMLElement | null>(null);
const selectionButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const pillSpring = makeAxis(0, 740);
let cancelPillSpring: (() => void) | null = null;
let hoveredTooltip: HTMLElement | null = null;
let pointerX: number | undefined;
let pointerY: number | undefined;

defineExpose({ selectionFieldRef, openSearch });

watch(() => props.query, value => {
  if (!isComposing.value) draftQuery.value = value;
  if (!value.trim() && searchOpen.value && !searchFieldRef.value?.contains(document.activeElement)) {
    searchOpen.value = false;
  }
});

watch(pillMode, mode => {
  hideToolTooltip();
  if (mode !== 'tools') expandedField.value = mode;
  const toolbar = toolbarRef.value;
  if (!toolbar) return;
  cancelPillSpring?.();
  cancelPillSpring = null;
  pillSpring.target = mode === 'tools' ? 0 : 1;
  const property = '--library-pill-spring-progress';
  if (prefersReducedMotion() || (pillSpring.pos === pillSpring.target && !pillSpring.vel)) {
    snapAxes([pillSpring]);
    toolbar.style.removeProperty(property);
    pillMorphing.value = false;
    return;
  }

  pillMorphing.value = true;
  const paint = () => {
    const progress = Math.min(1, Math.max(0, pillSpring.pos));
    toolbar.style.setProperty(property, String(progress));
  };
  paint();
  cancelPillSpring = runSpring([pillSpring], paint, () => {
    cancelPillSpring = null;
    toolbar.style.removeProperty(property);
    pillMorphing.value = false;
  }, { damping: 0.94 });
});

function hideToolTooltip() {
  hoveredTooltip?.classList.remove('is-tooltip-hovered');
  hoveredTooltip = null;
}

function onToolPointerDown(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  hideToolTooltip();
}

function onToolPointerMove(event: PointerEvent) {
  if (!event.isTrusted || event.pointerType !== 'mouse'
    || (event.clientX === pointerX && event.clientY === pointerY)) return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  if (pillMorphing.value) return;
  const tooltip = (event.target as Element).closest<HTMLElement>('.shelf-tool-tooltip');
  if (tooltip === hoveredTooltip) return;
  hideToolTooltip();
  hoveredTooltip = tooltip;
  hoveredTooltip?.classList.add('is-tooltip-hovered');
}

watch(searchOpen, (open, _, onCleanup) => {
  if (!open) return;
  function dismissOutside(event: PointerEvent) {
    if (event.target instanceof Node && !pillTrackRef.value?.contains(event.target)) {
      // 有搜索词时保持展开以便随时看到筛选条件与一键清空，仅失焦；空词时自动收回胶囊。
      if (hasActiveQuery.value) searchInputRef.value?.blur();
      else void closeSearch();
    }
  }
  document.addEventListener('pointerdown', dismissOutside, true);
  onCleanup(() => document.removeEventListener('pointerdown', dismissOutside, true));
});

watch(() => props.selecting, async selecting => {
  const restoreFocus = selectionFieldRef.value?.contains(document.activeElement);
  if (selecting) searchOpen.value = false;
  await nextTick();
  if (props.selecting !== selecting) return;
  if (selecting) {
    selectionFieldRef.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  } else if (restoreFocus) {
    selectionButtonRef.value?.button?.focus({ preventScroll: true });
  }
});

function openSearch() {
  const field = searchFieldRef.value;
  if (!field) return;
  searchOpen.value = true;
  // 在点击回调内聚焦，保留 iOS 唤起软键盘所需的用户手势。
  field.inert = false;
  searchInputRef.value?.focus({ preventScroll: true });
}

async function closeSearch(restoreFocus = false) {
  searchOpen.value = false;
  if (restoreFocus) {
    await nextTick();
    if (!searchOpen.value) searchButtonRef.value?.button?.focus({ preventScroll: true });
  }
}

function onSearchCompositionStart() {
  isComposing.value = true;
}

function onSearchCompositionEnd(event: CompositionEvent) {
  isComposing.value = false;
  const value = (event.target as HTMLInputElement).value;
  draftQuery.value = value;
  emit('update:query', value);
}

function onSearchInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  draftQuery.value = value;
  // IME 组词未上屏期间暂缓触发过滤，避免中文拼音输入时书架瞬间闪空。
  if (isComposing.value || (event as InputEvent).isComposing) return;
  emit('update:query', value);
}

function onSearchFocusOut(event: FocusEvent) {
  const field = event.currentTarget as HTMLElement;
  if (!(event.relatedTarget instanceof Node) || !field.contains(event.relatedTarget)) {
    if (!hasActiveQuery.value) void closeSearch();
  }
}

function onSearchKeydown(event: KeyboardEvent) {
  if (isComposing.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    // 两段式 Esc：有词先清空并保留焦点，空词再收起搜索框。
    if (draftQuery.value || props.query) {
      clearSearch();
    } else {
      void closeSearch(true);
    }
    return;
  }
  if (event.key === 'Enter' && event.target === searchInputRef.value) {
    event.preventDefault();
    event.stopPropagation();
    if (hasActiveQuery.value) searchInputRef.value?.blur();
    else void closeSearch(true);
  }
}

function clearSearch() {
  hideToolTooltip();
  isComposing.value = false;
  draftQuery.value = '';
  emit('update:query', '');
  searchInputRef.value?.focus({ preventScroll: true });
}

onBeforeUnmount(() => {
  cancelPillSpring?.();
});

const formatOptions = [{ value: 'all', label: '不限' }, ...shelfFormatFilters];
const formatValueSet = new Set<string>(shelfFormatFilters.map(option => option.value));
const hasCustomFilterOrSort = computed(() => props.type !== 'all' || props.status !== 'all' || props.sort !== 'title');

function isFormatSelected(value: string) {
  if (value === 'all') return !formatValueSet.has(props.type);
  return props.type === value;
}

function resetFilterAndSort() {
  emit('update:type', 'all');
  emit('update:status', 'all');
  emit('update:sort', 'title');
}
</script>

<style scoped>
.library-header-bar {
  container-type: inline-size;
  position: sticky;
  top: 0;
  flex: none;
  height: var(--library-topbar-height);
  padding-block-start: max(var(--homura-safe-top), var(--homura-win-header-offset, 0px));
  pointer-events: none;
}
.has-contained-shelf-scroll .library-header-bar {
  position: absolute;
  inset: 0 0 auto var(--homura-sidenav-space, 0px);
  transition: inset-inline-start 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
@media (prefers-reduced-motion: reduce) {
  .has-contained-shelf-scroll .library-header-bar {
    transition: none;
  }
}

.library-toolbar {
  --library-toolbar-inset: 28px;
  --library-action-size: 44px;
  --library-pill-rest: calc(var(--library-action-size) * var(--library-pill-button-count) + 8px);
  --library-pill-expanded-width: 340px;
  --library-pill-width: calc(var(--library-pill-rest) + (var(--library-pill-expanded-width) - var(--library-pill-rest)) * var(--library-pill-progress));
  --library-pill-target: 0;
  --library-pill-progress: var(--library-pill-target);
  --library-tools-opacity: clamp(0, (0.43 - var(--library-pill-progress)) / 0.43, 1);
  --library-field-opacity: clamp(0, (var(--library-pill-progress) - 0.57) / 0.43, 1);
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  height: 100%;
  padding-inline-start: var(--library-toolbar-inset);
  padding-inline-end: calc(var(--library-toolbar-inset) + var(--library-pill-width) + 8px);
}
.library-toolbar.is-pill-expanded {
  --library-pill-target: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .library-toolbar {
    --library-pill-progress: var(--library-pill-spring-progress, var(--library-pill-target));
  }
}
.library-toolbar-title {
  min-width: 0;
}
.library-title-text {
  max-width: 100%;
}
button.library-title-text {
  min-height: var(--library-action-size);
}
.library-pill-surface {
  border-radius: 9999px;
  background: var(--md-surface);
  transition: box-shadow var(--md-duration-short) var(--md-ease-emphasized);
}
:global(html[data-mode="dark"][data-black="pure"]:not([data-surface-material="frosted"])) .library-pill-surface {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}
:global(html:not([data-surface-material="frosted"])) .library-toolbar.is-pill-expanded .library-pill-surface {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-primary) 26%, var(--md-outline-variant));
}
.library-tool {
  display: grid;
  width: var(--library-action-size);
  height: var(--library-action-size);
  flex: none;
  place-items: center;
  box-sizing: border-box;
  padding: 4px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  transition: color var(--md-duration-short) var(--md-ease-emphasized);
}
.library-tool::before {
  border-radius: 999px;
}
@media (hover: hover) and (pointer: fine) {
  .library-tool:not(:disabled, .is-active):hover {
    color: var(--md-on-surface);
  }
}
.library-tool.is-active {
  color: var(--md-primary);
}
.library-tool:disabled {
  opacity: 0.45;
}
.library-pill-track {
  position: absolute;
  z-index: 1;
  inset-inline-end: var(--library-toolbar-inset);
  width: var(--library-pill-expanded-width);
  height: var(--library-action-size);
  pointer-events: none;
}
.library-pill-surface {
  position: absolute;
  inset-block: 0;
  right: 0;
  width: calc(var(--library-pill-rest) + (100% - var(--library-pill-rest)) * var(--library-pill-progress));
}
.library-pill-content {
  container-type: inline-size;
  --library-pill-clip-start: calc((100% - var(--library-pill-rest)) * (1 - var(--library-pill-progress)));
  position: absolute;
  inset: 0;
  clip-path: inset(0 0 -40px var(--library-pill-clip-start) round 22px 22px 0 0);
}
.library-pill-buttons,
.library-search-field,
.library-selection-field {
  position: absolute;
  inset-block: 0;
  display: flex;
  align-items: center;
}
.library-pill-buttons {
  right: 0;
  width: var(--library-pill-rest);
  padding-inline: 4px;
}
.library-pill-buttons > :first-child :deep(.shelf-tool-tooltip-label) {
  left: 0;
  --tooltip-x: 0;
}
.library-toolbar-title:not([inert]) > button,
.library-pill-buttons:not([inert]),
.library-search-field:not([inert]),
.library-selection-field:not([inert]) {
  pointer-events: auto;
}
.library-pill-buttons {
  opacity: var(--library-tools-opacity);
}
.library-pill-track.is-morphing .library-pill-buttons {
  filter: blur(calc((1 - var(--library-tools-opacity)) * 5px));
}
.library-pill-track.is-morphing :deep(.shelf-tool-tooltip-label) {
  visibility: hidden;
  transition: none;
}
.library-search-field,
.library-selection-field {
  inset-inline: var(--library-pill-clip-start) 0;
  opacity: 0;
}
/* 搜索框包含原生文本输入，WKWebView 对其动态施加 filter: blur 会在占位文字顶部绘出紫色伪影，仅做透明淡入 */
.library-pill-track.is-morphing .library-selection-field {
  filter: blur(calc((1 - var(--library-field-opacity)) * 5px));
}
html[data-macos-webkit] .library-pill-track.is-morphing .library-pill-buttons,
html[data-macos-webkit] .library-pill-track.is-morphing .library-selection-field {
  filter: none;
}
.is-active-field {
  opacity: var(--library-field-opacity);
}
.library-search-field {
  gap: 8px;
  padding-inline-start: 16px;
}
.is-search-morph-hidden {
  opacity: 0;
}
/* 共享搜索图标：跟随胶囊弹簧进度从最右按钮中心（right: 16px）滑行到搜索框左侧（left: 16px） */
.library-search-morph-icon {
  position: absolute;
  top: 50%;
  left: 16px;
  z-index: 2;
  display: grid;
  width: 20px;
  height: 20px;
  place-items: center;
  color: var(--md-on-surface-variant);
  opacity: 0;
  pointer-events: none;
}
.library-search-morph-icon.is-active {
  opacity: 1;
  transform: translate3d(calc((100cqi - 52px) * (1 - var(--library-pill-progress))), -50%, 0);
  will-change: transform;
}
.library-search-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}
.library-search-input {
  flex: 1;
  min-width: 0;
  -webkit-appearance: none;
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 500;
  caret-color: var(--md-primary);
}
/* 胶囊弹簧变形期间隐藏原生文本光标，避免位移过程中光标残影 */
.library-pill-track.is-morphing .library-search-input {
  caret-color: transparent;
}
.library-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}
.library-search-input::placeholder {
  color: var(--md-on-surface-variant);
}
.library-search-input:focus,
.library-search-input:focus-visible {
  outline: none;
}
.library-pill-buttons .library-tool:focus-visible,
.library-search-end:focus-visible {
  outline-offset: -4px;
}

@media (max-width: 899px) {
  .library-header-bar {
    position: relative;
  }
  .library-toolbar {
    --library-toolbar-inset: 16px;
    --library-pill-expanded-width: calc(100% - var(--library-toolbar-inset) * 2);
    gap: 6px;
    padding-inline-end: calc(var(--library-toolbar-inset) + var(--library-pill-rest) + 4px);
  }
  .library-toolbar-title {
    opacity: calc(1 - var(--library-pill-progress));
  }
  .library-search-input {
    font-size: 16px;
  }
}
@media (max-width: 399px) {
  .library-toolbar {
    --library-toolbar-inset: 12px;
    padding-inline-start: 16px;
  }
}

:global(.md-mobile-sheet-footer.shelf-filter-footer) {
  flex-direction: row;
  justify-content: flex-end;
  padding: 8px 16px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
@media (max-width: 899px) {
  :global(.md-mobile-sheet-footer.shelf-filter-footer) {
    padding-inline: 14px;
  }
}
.md-mobile-sheet-footer.shelf-filter-footer .shelf-filter-reset {
  width: auto;
  min-height: 44px;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
}
.md-mobile-sheet-footer.shelf-filter-footer .shelf-filter-reset:disabled {
  cursor: default;
}
.shelf-filter-card {
  padding: 8px 12px;
}
.shelf-filter-chips {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
}
</style>
