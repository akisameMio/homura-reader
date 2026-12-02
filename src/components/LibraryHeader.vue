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
            <MdIcon name="edit" class="w-3.5 h-3.5 shrink-0 text-[var(--md-on-surface-variant)] opacity-50 group-hover:opacity-80 transition-opacity duration-200" />
          </button>
          <h1 v-else :key="title" class="md-topbar-title library-title-text truncate">{{ title }}</h1>
        </Transition>
      </div>

      <div
        ref="pillTrackRef"
        class="library-pill-track"
        :class="{ 'is-scroll-hidden': scrollHidden, 'is-morphing': pillMorphing }"
        :inert="scrollHidden"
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
                :aria-label="fullscreenLabel"
                :aria-pressed="ui.fullscreen"
                @click="ui.toggleFullscreen()"
              >
                <MdIcon :name="ui.fullscreen ? 'fullscreen_exit' : 'fullscreen'" class="w-5 h-5" />
              </MdIconButton>
            </ShelfToolTooltip>
            <div v-if="$slots.actions">
              <slot name="actions" />
            </div>
            <ShelfToolTooltip :label="t('筛选与排序')">
              <MdIconButton
                hover-layer
                class="library-tool"
                :class="{ 'is-tonal': filterOpen || type !== 'all' }"
                :aria-label="t('筛选与排序')"
                :aria-expanded="filterOpen"
                aria-haspopup="dialog"
                aria-controls="shelf-filter-sheet"
                @click="$emit('update:filterOpen', true)"
              >
                <MdIcon name="tune" class="w-5 h-5" />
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
                <MdIcon name="check_circle" class="w-5 h-5" />
              </MdIconButton>
            </ShelfToolTooltip>
            <ShelfToolTooltip :label="t('搜索书名、作者')" align-end>
              <MdIconButton
                ref="searchButtonRef"
                preserve-user-activation
                hover-layer
                class="library-tool"
                :class="{ 'is-tonal': !!query }"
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
    @close="$emit('update:filterOpen', false)"
    @cancel="$emit('update:filterOpen', false)"
  >
    <template #status>
      <MdIconButton
        v-if="hasCustomFilterOrSort"
        type="button"
        class="md-icon-button shelf-filter-reset"
        :title="t('重置')"
        :aria-label="t('重置')"
        @click="resetFilterAndSort"
      >
        <MdIcon name="undo" />
      </MdIconButton>
    </template>

    <h3 id="shelf-category-label" class="md-mobile-sheet-label">{{ t('作品分类') }}</h3>
    <div class="md-mobile-sheet-card shelf-category-card">
      <MdSegmentedControl
        class="shelf-category-control"
        :model-value="type"
        :options="categories"
        :aria-label="t('作品分类')"
        @update:model-value="$emit('update:type', $event)"
      />
    </div>

    <h3 id="shelf-format-label" class="md-mobile-sheet-label">{{ t('文件格式') }}</h3>
    <div class="md-mobile-sheet-card shelf-format-card">
      <div class="shelf-format-options" role="group" aria-labelledby="shelf-format-label">
        <button
          v-for="option in formatOptions"
          :key="option.value"
          type="button"
          class="md-filter-chip"
          :class="{ 'is-selected': isFormatSelected(option.value) }"
          :aria-pressed="isFormatSelected(option.value)"
          @click="$emit('update:type', option.value)"
        >
          <span>{{ t(option.label) }}</span>
        </button>
      </div>
    </div>

    <h3 id="shelf-sort-label" class="md-mobile-sheet-label">{{ t('排序方式') }}</h3>
    <div class="md-mobile-sheet-card shelf-sort-options" role="group" aria-labelledby="shelf-sort-label">
      <button
        v-for="option in sortOptions"
        :key="option.value"
        type="button"
        class="md-drawer-list-item shelf-sort-option"
        :class="{ 'is-active': sort === option.value }"
        :aria-pressed="sort === option.value"
        @click="$emit('update:sort', option.value)"
      >
        <span>{{ t(option.label) }}</span>
        <MdIcon v-if="sort === option.value" name="check" :size="17" />
      </button>
    </div>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch, shallowRef, onBeforeUnmount, type PropType } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { useUiStore } from '../stores/ui.ts';
import { useViewport } from '../composables/useViewport.ts';
import { shelfFormatFilters } from '../services/shelfSections.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import ShelfToolTooltip from './ShelfToolTooltip.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const props = defineProps({
  title: { type: String, default: '书架' },
  scrollRoot: { type: Object as PropType<HTMLElement | null>, default: null },
  containedScroll: { type: Boolean, default: false },
  importOpen: { type: Boolean, default: false },
  filterOpen: { type: Boolean, default: false },
  query: { type: String, default: '' },
  type: { type: String, default: 'all' },
  sort: { type: String, default: 'title' },
  renamable: { type: Boolean, default: false },
  selectionVisible: { type: Boolean, default: false },
  selectable: { type: Boolean, default: false },
  selecting: { type: Boolean, default: false }
});

const emit = defineEmits(['update:query', 'update:type', 'update:sort', 'update:filterOpen', 'rename', 'start-selection']);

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
// 仅在 工具栏 ↔ 搜索框 过渡或搜索展开态启用共享放大镜滑行，批量选择态正常淡出。
const searchMorphActive = computed(() => expandedField.value === 'search' && (pillMode.value === 'search' || pillMorphing.value));
const scrollHidden = ref(false);
const toolbarRef = shallowRef<HTMLElement | null>(null);
const pillTrackRef = shallowRef<HTMLElement | null>(null);
const searchFieldRef = shallowRef<HTMLElement | null>(null);
const searchInputRef = shallowRef<HTMLInputElement | null>(null);
const searchButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const selectionFieldRef = shallowRef<HTMLElement | null>(null);
const selectionButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const scrollSpring = makeAxis(0, 620);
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

const keepToolsVisible = computed(() => pillExpanded.value || props.filterOpen || props.importOpen);
watch(keepToolsVisible, visible => {
  if (visible) scrollHidden.value = false;
});

const SCROLL_IDLE_DELAY = 160;

watch([() => props.scrollRoot, () => props.containedScroll, () => props.title], ([root, containedScroll], _, onCleanup) => {
  scrollHidden.value = false;
  const column = root?.parentElement;
  if (!root || !column) return;
  const scroller = containedScroll ? root : (document.scrollingElement ?? document.documentElement);
  const scrollEventTarget = containedScroll ? root : document;

  let wheelDistance = 0;
  let lastWheelTime = -Infinity;
  let previousScrollTop = readScrollTop();
  let scrollIdleTimer: number | undefined;
  let touch: { id: number; startX: number; startY: number; turningY: number; vertical: boolean } | null = null;

  function readScrollTop() {
    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    return Math.max(0, Math.min(maxScrollTop, scroller.scrollTop));
  }

  function onScroll() {
    const scrollTop = readScrollTop();
    if (scrollHidden.value && scrollTop < previousScrollTop) {
      wheelDistance = 0;
      scrollHidden.value = false;
    }
    previousScrollTop = scrollTop;
    scheduleToolsRestore();
  }

  function scheduleToolsRestore() {
    window.clearTimeout(scrollIdleTimer);
    if (!scrollHidden.value || touch?.vertical) return;
    scrollIdleTimer = window.setTimeout(() => {
      wheelDistance = 0;
      scrollHidden.value = false;
    }, SCROLL_IDLE_DELAY);
  }

  function resetIfNoScrollRange() {
    if (scroller.scrollHeight > scroller.clientHeight + 1) return false;
    window.clearTimeout(scrollIdleTimer);
    scrollHidden.value = false;
    wheelDistance = 0;
    touch = null;
    return true;
  }

  function updateTools(distance: number) {
    if (keepToolsVisible.value || pillTrackRef.value?.querySelector(':focus-visible')) {
      scrollHidden.value = false;
    } else if (distance >= 12) {
      scrollHidden.value = true;
    } else if (distance <= -8) {
      scrollHidden.value = false;
    }
    scheduleToolsRestore();
  }

  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (resetIfNoScrollRange()) return;
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? column.clientHeight : 1;
    const distance = event.deltaY * unit;
    if (event.timeStamp - lastWheelTime > 150 || wheelDistance * distance < 0) wheelDistance = 0;
    lastWheelTime = event.timeStamp;
    wheelDistance += distance;
    updateTools(wheelDistance);
    if (wheelDistance >= 12 || wheelDistance <= -8) wheelDistance = 0;
  };

  function onTouchStart(event: TouchEvent) {
    if (resetIfNoScrollRange()) return;
    const point = event.touches.length === 1 ? event.touches[0] : null;
    touch = point ? { id: point.identifier, startX: point.clientX, startY: point.clientY, turningY: point.clientY, vertical: false } : null;
  }

  function onTouchMove(event: TouchEvent) {
    if (!touch) return;
    const point = event.touches[0];
    if (event.touches.length !== 1 || point.identifier !== touch.id || document.body.classList.contains('md-touch-dragging')) {
      onTouchEnd();
      return;
    }
    if (!touch.vertical) {
      const horizontal = Math.abs(point.clientX - touch.startX);
      const vertical = Math.abs(point.clientY - touch.startY);
      if (horizontal >= 8 && horizontal >= vertical) touch = null;
      if (!touch || vertical < 8 || vertical <= horizontal * 1.15) return;
      touch.vertical = true;
    }
    if (resetIfNoScrollRange()) return;
    // 用手指最近的转向点判断反向，长滑时也能立即把胶囊带回来。
    const wasHidden = scrollHidden.value;
    touch.turningY = wasHidden ? Math.min(touch.turningY, point.clientY) : Math.max(touch.turningY, point.clientY);
    updateTools(touch.turningY - point.clientY);
    if (scrollHidden.value !== wasHidden || keepToolsVisible.value) touch.turningY = point.clientY;
  }

  function onTouchEnd() {
    touch = null;
    scheduleToolsRestore();
  }

  column.addEventListener('wheel', onWheel, { passive: true });
  scrollEventTarget.addEventListener('scroll', onScroll, { passive: true });
  root.addEventListener('touchstart', onTouchStart, { passive: true });
  root.addEventListener('touchmove', onTouchMove, { passive: true });
  root.addEventListener('touchend', onTouchEnd, { passive: true });
  root.addEventListener('touchcancel', onTouchEnd, { passive: true });
  window.addEventListener('resize', resetIfNoScrollRange);
  onCleanup(() => {
    window.clearTimeout(scrollIdleTimer);
    column.removeEventListener('wheel', onWheel);
    scrollEventTarget.removeEventListener('scroll', onScroll);
    root.removeEventListener('touchstart', onTouchStart);
    root.removeEventListener('touchmove', onTouchMove);
    root.removeEventListener('touchend', onTouchEnd);
    root.removeEventListener('touchcancel', onTouchEnd);
    window.removeEventListener('resize', resetIfNoScrollRange);
  });
}, { immediate: true, flush: 'post' });

watch(scrollHidden, (hidden, _, onCleanup) => {
  hideToolTooltip();
  const track = pillTrackRef.value;
  if (!track) return;
  const property = '--library-tools-spring-progress';
  scrollSpring.target = hidden ? 1 : 0;
  if (prefersReducedMotion()) {
    snapAxes([scrollSpring]);
    track.style.removeProperty(property);
    return;
  }
  const paint = () => track.style.setProperty(property, String(Math.min(1, Math.max(0, scrollSpring.pos))));
  paint();
  onCleanup(runSpring([scrollSpring], paint, () => track.style.removeProperty(property), { damping: 0.9 }));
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
  if (pillMorphing.value || scrollHidden.value) return;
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

const categories = [
  { value: 'all', label: '全部' },
  { value: 'manga', label: '漫画' },
  { value: 'novel', label: '轻小说' },
  { value: 'other', label: '其他' }
];

const formatOptions = [{ value: 'all', label: '不限' }, ...shelfFormatFilters];
const formatValueSet = new Set<string>(shelfFormatFilters.map(option => option.value));
const hasCustomFilterOrSort = computed(() => props.type !== 'all' || props.sort !== 'title');

function isFormatSelected(value: string) {
  if (value === 'all') return !formatValueSet.has(props.type);
  return props.type === value;
}

function resetFilterAndSort() {
  emit('update:type', 'all');
  emit('update:sort', 'title');
}

const sortOptions = [
  { value: 'title', label: '书名 · 数字 / 字母 / 拼音' },
  { value: 'recent', label: '最近添加' },
  { value: 'progress', label: '阅读进度' }
];
</script>

<style scoped>
.library-header-bar {
  container-type: inline-size;
  position: sticky;
  top: 0;
  flex: none;
  height: var(--library-topbar-height);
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
.has-contained-shelf-scroll .library-header-bar::before {
  inset-inline-end: var(--md-scrollbar-size);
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
  background: var(--md-surface-low);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 38%, transparent),
    var(--md-elevation-level1);
}
.library-tool {
  display: grid;
  width: var(--library-action-size);
  height: var(--library-action-size);
  flex: none;
  place-items: center;
  box-sizing: border-box;
  padding: 4px;
  border-radius: 16px;
  color: var(--md-on-surface);
}
.library-tool.is-tonal {
  --icon-button-background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}
.library-tool:disabled {
  opacity: 0.45;
}
.library-pill-track {
  --library-tools-target: 0;
  --library-tools-progress: var(--library-tools-target);
  position: absolute;
  z-index: 1;
  inset-inline-end: var(--library-toolbar-inset);
  width: var(--library-pill-expanded-width);
  height: var(--library-action-size);
  pointer-events: none;
  transform: translateY(calc(-1 * var(--library-topbar-height) * var(--library-tools-progress)));
}
.library-pill-track.is-scroll-hidden {
  --library-tools-target: 1;
}
@media (prefers-reduced-motion: no-preference) {
  .library-pill-track {
    --library-tools-progress: var(--library-tools-spring-progress, var(--library-tools-target));
  }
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
  clip-path: inset(0 0 -32px var(--library-pill-clip-start) round 22px 22px 0 0);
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
  transform: none;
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
.library-pill-track:is(.is-morphing, .is-scroll-hidden) :deep(.shelf-tool-tooltip-label) {
  visibility: hidden;
  transition: none;
}
.library-search-field,
.library-selection-field {
  inset-inline: var(--library-pill-clip-start) 0;
  opacity: 0;
}
.library-pill-track.is-morphing :is(.library-search-field, .library-selection-field) {
  filter: blur(calc((1 - var(--library-field-opacity)) * 5px));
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
  color: color-mix(
    in oklab,
    var(--md-on-surface) calc((1 - var(--library-pill-progress)) * 100%),
    var(--md-on-surface-variant)
  );
  opacity: 0;
  pointer-events: none;
  transform: translate3d(calc((100cqi - 52px) * (1 - var(--library-pill-progress))), -50%, 0);
  will-change: transform;
}
.library-search-morph-icon.is-active {
  opacity: 1;
}
.library-search-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}
.library-search-input {
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 500;
  caret-color: var(--md-primary);
}
/* 胶囊弹簧变形期间隐藏原生文本光标，避免 WKWebView 在位移+模糊层里拖出紫色光标残影 */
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
    padding-block-start: env(safe-area-inset-top);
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

.shelf-filter-reset {
  --icon-button-background: var(--md-surface);
  width: 48px;
  height: 48px;
  flex: none;
}
.shelf-category-card {
  padding: 8px;
}
.shelf-format-card {
  padding: 8px 12px;
}
.shelf-category-control {
  --md-segmented-color: var(--md-on-surface);
  --md-segmented-selected-bg: var(--md-secondary-container);
  --md-segmented-selected-color: var(--md-on-secondary-container);
}
.shelf-category-control :deep(.md-segmented-option) {
  min-height: 38px;
  padding: 4px;
  white-space: normal;
}
@media (max-width: 899px) {
  .shelf-category-control :deep(.md-segmented-option) {
    min-height: 44px;
  }
}
.shelf-format-options {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
}
.shelf-format-options .md-filter-chip {
  height: 44px;
  min-height: 44px;
  padding-inline: 14px;
  border-radius: 9999px;
}
.shelf-format-options .md-filter-chip::before {
  inset-block: 4px;
  border-radius: 9999px;
}
.shelf-sort-options {
  padding: 4px 8px;
}
.shelf-sort-options .shelf-sort-option {
  justify-content: space-between;
  min-height: 44px;
  border-radius: 20px;
}
.shelf-sort-option:not(.is-active) {
  font-weight: 500;
}
.shelf-sort-option span {
  overflow-wrap: anywhere;
}
.shelf-sort-option svg {
  flex: none;
}
</style>
