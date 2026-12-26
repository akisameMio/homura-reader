<template>
  <Teleport to="body" :disabled="reader">
    <component
      :is="reader ? 'div' : 'dialog'"
      ref="layerRef"
      :class="[reader ? 'md-reader-sheet-layer' : 'md-mobile-sheet-dialog', {
        'is-keyboard-anchored': keyboardAnchored && compact,
        'is-keyboard-open': keyboardOpen && compact,
        'is-desktop-side': desktopSide && !compact,
        'is-side-left': side === 'left' && !compact
      }]"
      :aria-labelledby="reader ? undefined : titleId"
      :aria-describedby="reader ? undefined : descriptionId || undefined"
      :aria-busy="busy || $attrs['aria-busy'] || undefined"
      @cancel.prevent="onCancel"
      @close="onNativeClose"
      @pointerdown.capture="onDialogPointerDown"
      @click="onBackdropClick"
      @keydown.stop="onKeydown"
    >
      <Transition
        v-if="reader"
        enter-active-class="md-fade-enter-active"
        enter-from-class="opacity-0"
        enter-to-class="opacity-100"
        leave-active-class="md-fade-leave-active"
        leave-from-class="opacity-100"
        leave-to-class="opacity-0"
        @before-enter="clearScrimMotion"
        @after-leave="clearScrimMotion"
        @leave-cancelled="clearScrimMotion"
      >
        <div v-if="visible" ref="scrimRef" class="absolute inset-0 z-40 md-scrim" @click.stop="dismissBackdrop"></div>
      </Transition>
      <Transition
        :css="false"
        @before-enter="onBeforeEnter"
        @enter="onEnter"
        @before-leave="spring.onBeforeLeave"
        @leave="spring.onLeave"
        @after-leave="onAfterLeave"
        @leave-cancelled="spring.onLeaveCancelled"
      >
        <section
          v-if="visible"
          :id="panelId || undefined"
          ref="sheetRef"
          :class="reader && !compact ? ['md-drawer', 'md-reader-sheet', 'is-side-sheet', { 'is-side-left': side === 'left' }] : ['md-mobile-sheet', { 'md-reader-sheet': reader, 'is-side-sheet': isSideSheet, 'is-auto-height': autoHeight, 'is-tall-detent': tall, 'is-resizing': isResizing }]"
          :role="reader ? 'dialog' : undefined"
          :aria-modal="reader ? 'true' : undefined"
          :aria-labelledby="reader ? titleId : undefined"
          :aria-describedby="reader && descriptionId ? descriptionId : undefined"
          :data-reader-sheet-open="reader && open ? '' : undefined"
          :inert="!open"
          :tabindex="-1"
        >
          <div ref="topbarRef" class="md-sheet-topbar">
            <ReaderDrawerHeader
              :is-compact="handleVisible"
              prominent
              :inline-tabs="inlineTabs"
              :title="title"
              :title-id="titleId"
              :close-label="t(closeLabel)"
              :back-label="backLabel"
              :close-disabled="busy"
              :animate-title="animateTitle"
              :title-direction="pageDirection"
              @close="requestClose"
              @back="emit('back')"
              @drag-start="onDragStart"
              @drag-move="onDragMove"
              @drag-end="onDragEnd"
              @drag-cancel="onDragCancel"
            >
              <template #status>
                <Transition v-if="hasPageTransition" name="md-sheet-status-fade" mode="out-in">
                  <div :key="resizePage" class="md-sheet-status-stage">
                    <slot name="status" />
                  </div>
                </Transition>
                <slot v-else name="status" />
              </template>
            </ReaderDrawerHeader>
          </div>
          <div class="md-mobile-sheet-body-shell">
            <DesktopScrollbar
              v-if="desktopSideMode"
              :target="scrollbarTarget"
              :inset-top="scrollbarInsetTop"
              :inset-bottom="scrollbarInsetBottom"
              :disabled="!open"
            />
            <div :key="preserveBodyOnResize || hasPageTransition ? undefined : resizePage" ref="bodyRef" class="md-mobile-sheet-body" :class="[bodyClass, { 'md-drawer-tab-panel': resizePage && !preserveBodyOnResize && !hasPageTransition }]">
              <Transition
                v-if="hasPageTransition"
                :name="pageTransitionName"
                mode="out-in"
                @before-leave="onPageBeforeLeave"
                @after-leave="onPageAfterLeave"
                @enter="onPageEnter"
                @after-enter="onPageAfterEnter"
              >
                <div :key="resizePage" class="md-sheet-page">
                  <slot />
                </div>
              </Transition>
              <slot v-else />
            </div>
          </div>
          <footer
            v-if="$slots.footer || isSideSheet"
            ref="footerRef"
            class="md-mobile-sheet-footer"
            :class="[footerClass, { 'is-fade-only': isSideSheet && !$slots.footer }]"
          >
            <Transition v-if="hasPageTransition" name="md-sheet-footer-fade" mode="out-in">
              <div :key="resizePage" class="md-sheet-footer-stage">
                <slot name="footer" />
              </div>
            </Transition>
            <slot v-else name="footer" />
          </footer>
        </section>
      </Transition>
    </component>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type PropType } from 'vue';
import { useViewport } from '../composables/useViewport.ts';
import { useSheetDrag } from '../composables/useSheetDrag.ts';
import { useSheetSpring } from '../composables/useSheetSpring.ts';
import { usePanelResizeTransition } from '../composables/usePanelResizeTransition.ts';
import { lockSettingsSelectScroll as lockBackgroundScroll } from '../services/settingsSelectScrollLock.ts';
import { registerSheetDialog } from '../services/sheetDialogs.ts';
import DesktopScrollbar from './DesktopScrollbar.vue';
import ReaderDrawerHeader from './ReaderDrawerHeader.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();
defineOptions({ inheritAttrs: false });
const ANDROID_IME_VIEWPORT_EVENT = 'homura-android-ime-viewport';

const props = defineProps({
  open: { type: Boolean, default: false },
  title: { type: String, required: true },
  titleId: { type: String, required: true },
  panelId: { type: String, default: '' },
  descriptionId: { type: String, default: '' },
  bodyClass: { type: String, default: '' },
  footerClass: { type: String, default: '' },
  closeLabel: { type: String, default: '关闭面板' },
  backLabel: { type: String, default: '' },
  backdropDismissible: { type: Boolean, default: true },
  scrimCloseable: { type: Boolean, default: false },
  draggable: { type: Boolean, default: true },
  busy: { type: Boolean, default: false },
  desktopSide: { type: Boolean, default: false },
  side: { type: String as PropType<'left' | 'right'>, default: 'right' },
  reader: { type: Boolean, default: false },
  inlineTabs: { type: Boolean, default: false },
  keyboardAnchored: { type: Boolean, default: false },
  autoHeight: { type: Boolean, default: false },
  tall: { type: Boolean, default: false },
  resizePage: { type: String, default: undefined },
  preserveBodyOnResize: { type: Boolean, default: false },
  animateTitle: { type: Boolean, default: false },
  pageDirection: { type: String as PropType<'forward' | 'backward' | ''>, default: '' },
  scrollTarget: { type: Object as PropType<HTMLElement | null | undefined>, default: undefined }
});
const emit = defineEmits(['close', 'back', 'cancel', 'opened', 'closed', 'panel-keydown', 'page-enter', 'page-entered']);
const layerRef = shallowRef<HTMLElement | null>(null);
const dialogRef = computed(() => props.reader ? null : layerRef.value as HTMLDialogElement | null);
const scrimRef = shallowRef<HTMLElement | null>(null);
const topbarRef = shallowRef<HTMLElement | null>(null);
const footerRef = shallowRef<HTMLElement | null>(null);
const bodyRef = shallowRef<HTMLElement | null>(null);
const visible = ref(false);
const keyboardOpen = ref(false);
const topbarHeight = ref(0);
const footerHeight = ref(0);
const viewport = useViewport();
const isSideSheet = computed(() => props.desktopSide || props.reader);
const compact = computed(() => !isSideSheet.value || viewport.isCompact.value);
const desktopSideMode = computed(() => !compact.value && isSideSheet.value);
const hasPageTransition = computed(() => Boolean(props.resizePage && props.pageDirection));
const pageTransitionName = computed(() => (props.pageDirection === 'backward' ? 'md-sheet-page-backward' : 'md-sheet-page-forward'));
const scrollbarInsetTop = computed(() => (topbarHeight.value > 0 ? topbarHeight.value + 4 : 72));
const scrollbarInsetBottom = computed(() => (isSideSheet.value && footerHeight.value > 0 ? footerHeight.value + 4 : 10));
const scrollbarTarget = computed(() => props.scrollTarget === undefined ? bodyRef.value : props.scrollTarget);
const dragEnabled = computed(() => props.draggable && !props.busy);
const handleVisible = computed(() => compact.value && dragEnabled.value);
const isOpen = computed(() => props.open);
const sheetSide = computed(() => props.side);
const spring = useSheetSpring({ isCompact: compact, side: sheetSide });
function clearScrimMotion(element?: Element) {
  const scrim = element instanceof HTMLElement ? element : scrimRef.value;
  if (!scrim) return;
  scrim.style.transition = '';
  scrim.style.opacity = '';
}

function onDragProgress(progress: number | null) {
  const scrim = scrimRef.value;
  if (scrim) {
    if (progress === null) {
      clearScrimMotion(scrim);
    } else {
      scrim.style.transition = 'none';
      scrim.style.opacity = String(Math.max(0, Math.min(1, 1 - progress)));
    }
  }
  const dialog = dialogRef.value;
  if (dialog) {
    if (progress === null) dialog.style.removeProperty('--md-sheet-scrim-alpha');
    else dialog.style.setProperty('--md-sheet-scrim-alpha', String(Math.max(0, Math.min(1, 1 - progress))));
  }
}
const { sheetRef, onDragStart, onDragMove, onDragEnd, onDragCancel, resetMotion } = useSheetDrag({
  isCompact: compact,
  canDrag: dragEnabled,
  isOpen,
  side: sheetSide,
  onClose: requestClose,
  onDragBegin: () => {
    cancelResize();
    spring.cancel();
  },
  onDragProgress
});
function syncTopbarHeight() {
  const topbar = topbarRef.value;
  const sheet = sheetRef.value;
  if (!topbar || !sheet) return;
  const height = Math.round(topbar.getBoundingClientRect().height || topbar.offsetHeight);
  if (height <= 0) return;
  if (topbarHeight.value !== height) topbarHeight.value = height;
  sheet.style.setProperty('--md-sheet-topbar-height', `${height}px`);
}
watch([topbarRef, sheetRef, visible, compact, () => props.title, () => props.inlineTabs, () => props.backLabel], ([topbar], _prev, onCleanup) => {
  if (!topbar || !visible.value) return;
  syncTopbarHeight();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(syncTopbarHeight);
  observer.observe(topbar);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
function syncFooterHeight() {
  const footer = footerRef.value;
  const sheet = sheetRef.value;
  if (!sheet) return;
  if (!footer || !isSideSheet.value) {
    if (footerHeight.value !== 0) footerHeight.value = 0;
    sheet.style.removeProperty('--md-sheet-footer-height');
    return;
  }
  const height = Math.round(footer.getBoundingClientRect().height || footer.offsetHeight);
  if (height <= 0) {
    if (footerHeight.value !== 0) footerHeight.value = 0;
    sheet.style.removeProperty('--md-sheet-footer-height');
    return;
  }
  if (footerHeight.value !== height) footerHeight.value = height;
  sheet.style.setProperty('--md-sheet-footer-height', `${height}px`);
}
watch([footerRef, sheetRef, visible, compact, isSideSheet, () => props.footerClass, () => props.resizePage], (_val, _prev, onCleanup) => {
  if (!visible.value) return;
  syncFooterHeight();
  const footer = footerRef.value;
  if (!footer || !isSideSheet.value || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(syncFooterHeight);
  observer.observe(footer);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
watch([() => props.keyboardAnchored, () => props.resizePage, visible, compact], () => {
  if (!props.open || !visible.value) return;
  updateAnchoredHeight();
}, { flush: 'post' });
const { cancelResize, isResizing } = usePanelResizeTransition(sheetRef, () => props.open ? props.resizePage : undefined, () => {
  spring.cancel();
  resetMotion();
});
watch(() => props.resizePage, async (page, previous) => {
  if (!page || !previous) return;
  await nextTick();
  const sheet = sheetRef.value;
  if (sheet && props.open && !sheet.contains(document.activeElement)) {
    sheet.querySelector<HTMLButtonElement>('.md-drawer-header button')?.focus({ preventScroll: true });
  }
});
let revision = 0;
let disposed = false;
let unlockScroll: (() => void) | null = null;
let unregisterDialog: ReturnType<typeof registerSheetDialog> | null = null;
let trigger: HTMLElement | null = null;
let entered = false;
let anchoredViewportHeight = 0;
let anchoredViewportWidth = 0;
let anchoredViewportTop = 0;
let backdropPointerDown = false;
const pageScrollPositions = new Map<string, number>();
let activePageKey = '';

function onPageBeforeLeave() {
  if (!activePageKey) return;
  if (props.pageDirection === 'forward') {
    if (props.scrollTarget === undefined && bodyRef.value) {
      pageScrollPositions.set(activePageKey, bodyRef.value.scrollTop);
    }
  } else if (props.pageDirection === 'backward') {
    pageScrollPositions.delete(activePageKey);
  }
}

function onPageAfterLeave() {
  if (bodyRef.value) bodyRef.value.scrollTop = 0;
}

// 单参数签名保持纯 CSS transitionend 监听；新页已挂载且未绘制首帧，可同步恢复滚动位置避免回跳。
function onPageEnter(element: Element) {
  const nextPage = props.resizePage || '';
  activePageKey = nextPage;
  if (props.pageDirection === 'backward' && props.scrollTarget === undefined && nextPage && pageScrollPositions.has(nextPage)) {
    if (bodyRef.value) bodyRef.value.scrollTop = pageScrollPositions.get(nextPage) ?? 0;
    pageScrollPositions.delete(nextPage);
  }
  emit('page-enter', element);
}

function onPageAfterEnter() {
  if (props.open && visible.value) updateAnchoredHeight();
  emit('page-entered');
}

function onBeforeEnter(element: Element) {
  entered = true;
  dialogRef.value?.style.removeProperty('--md-sheet-scrim-alpha');
  spring.onBeforeEnter(element);
}

function onEnter(element: Element, done: () => void) {
  const current = revision;
  spring.onEnter(element, () => {
    done();
    if (disposed || current !== revision || !props.open) return;
    const sheet = sheetRef.value;
    if (!sheet || sheet.contains(document.activeElement)) return;
    // WebKit 会为屏外焦点滚动 dialog；等侧滑落位后再聚焦，避免先跳入再缩回。
    const closeButton = compact.value || props.reader ? sheet.querySelector<HTMLButtonElement>('.md-drawer-header button') : null;
    (closeButton || sheet).focus({ preventScroll: true });
  });
}

function onKeydown(event: KeyboardEvent) {
  emit('panel-keydown', event);
  if (!props.reader || !props.open || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    onCancel();
  } else if (event.key === 'Tab') {
    const controls = [...(sheetRef.value?.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]') || [])]
      .filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && !element.closest('[inert]') && element.getClientRects().length > 0);
    const first = controls[0];
    const last = controls[controls.length - 1];
    const active = document.activeElement;
    if (!controls.includes(active as HTMLElement) || active === (event.shiftKey ? first : last)) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }
}

function onCancel() {
  if (props.open && !props.busy) emit('cancel');
}

// 部分 Chromium 版本把 cancel 事件的 cancelable 置为 false，Esc 会先把原生模态层关掉；
// 这里在离场动画结束前把面板重新撑住，收起流程仍由 props.open 驱动。
function onNativeClose() {
  if (disposed || !unregisterDialog) return;
  const dialog = dialogRef.value;
  if (!dialog || dialog.open) return;
  dialog.showModal();
  syncViewport();
}

function requestClose() {
  if (props.open && !props.busy) emit('close');
}

function onDialogPointerDown(event: PointerEvent) {
  backdropPointerDown = event.target === dialogRef.value;
}

function onBackdropClick(event: MouseEvent) {
  // 拖拽从面板内开始，松手时落在遮罩上也可能派发 click。
  if (event.target !== dialogRef.value || (event.detail > 0 && !backdropPointerDown)) return;
  dismissBackdrop();
}

function dismissBackdrop() {
  if (!props.open) return;
  // 忙碌（如导入进行中）时点遮罩仍需能收起面板「继续在后台跑」，但拖拽 / Esc / 关闭按钮保持锁定。
  if (props.busy) {
    if (props.scrimCloseable) emit('close');
    return;
  }
  if (props.backdropDismissible) requestClose();
}

function releaseDialog() {
  const unregister = unregisterDialog;
  unregisterDialog = null;
  if (dialogRef.value?.open) dialogRef.value.close();
  unlockScroll?.();
  unlockScroll = null;
  unregister?.();
}

function stopViewportSync() {
  window.visualViewport?.removeEventListener('resize', syncViewport);
  window.visualViewport?.removeEventListener('scroll', syncViewport);
  window.removeEventListener(ANDROID_IME_VIEWPORT_EVENT, syncViewport);
}

function onAfterLeave() {
  spring.onAfterLeave();
  if (props.open) return;
  const restoreReaderFocus = props.reader && entered;
  entered = false;
  releaseDialog();
  dialogRef.value?.style.removeProperty('--md-sheet-scrim-alpha');
  if (restoreReaderFocus && !document.querySelector('dialog[open], [data-reader-sheet-open]')) {
    const target = trigger?.isConnected && trigger !== document.body && !trigger.closest('.md-reader-sheet') ? trigger
      : props.reader && props.panelId ? [...document.querySelectorAll<HTMLElement>('[aria-controls]')]
        .find(element => element.getAttribute('aria-controls') === props.panelId) : null;
    target?.focus({ preventScroll: true });
  }
  trigger = null;
  anchoredViewportHeight = 0;
  keyboardOpen.value = false;
  stopViewportSync();
  emit('closed');
}

function measureAnchoredNaturalHeight(sheet: HTMLElement | null) {
  if (!sheet) return 0;
  const topbar = topbarRef.value || sheet.querySelector<HTMLElement>('.md-drawer-header');
  const body = bodyRef.value;
  const footer = sheet.querySelector<HTMLElement>('.md-mobile-sheet-footer');
  if (!topbar || !body) return 0;
  // 测量内容本身，避免把键盘预留的弹性空间重复计入高度；body 顶内边距已包含浮动顶栏高度。
  const previousFlex = body.style.flex;
  body.style.flex = 'none';
  const bodyHeight = body.scrollHeight;
  body.style.flex = previousFlex;
  const footerHeight = footer?.offsetHeight || 0;
  return Math.max(topbar.offsetHeight, bodyHeight) + footerHeight;
}

function updateAnchoredHeight() {
  const dialog = layerRef.value;
  if (!dialog || !compact.value || !props.keyboardAnchored || !anchoredViewportHeight) return;
  const maxAnchored = Math.round(anchoredViewportHeight * 0.78);
  const naturalHeight = measureAnchoredNaturalHeight(sheetRef.value);
  if (naturalHeight <= 0) {
    dialog.style.setProperty('--md-sheet-anchored-height', `${maxAnchored}px`);
    return;
  }
  const reservedKeyboard = Math.round(anchoredViewportHeight * 0.36);
  const targetHeight = Math.min(maxAnchored, naturalHeight + reservedKeyboard);
  dialog.style.setProperty('--md-sheet-anchored-height', `${Math.round(targetHeight)}px`);
}

function syncViewport() {
  const dialog = layerRef.value;
  const viewport = window.visualViewport;
  if (!dialog) return;
  if (!compact.value) {
    keyboardOpen.value = false;
    dialog.style.removeProperty('height');
    dialog.style.removeProperty('top');
    dialog.style.removeProperty('--md-sheet-viewport-height');
    dialog.style.removeProperty('--md-sheet-keyboard-overlap');
    return;
  }
  const nativeHeight = parseFloat(document.documentElement.style.getPropertyValue('--homura-android-ime-viewport-height'));
  const top = viewport?.offsetTop || 0;
  const height = viewport?.height || window.innerHeight;
  const visibleHeight = nativeHeight > 0 ? Math.min(height, Math.max(0, nativeHeight - top)) : height;
  keyboardOpen.value = nativeHeight > 0 || (window.innerHeight > 0 && window.innerHeight - visibleHeight > 120);
  if (props.keyboardAnchored) {
    if (!anchoredViewportHeight || anchoredViewportWidth !== window.innerWidth) {
      anchoredViewportWidth = window.innerWidth;
      anchoredViewportHeight = Math.round(visibleHeight || height);
      anchoredViewportTop = Math.round(top);
      dialog.style.height = `${anchoredViewportHeight}px`;
      dialog.style.top = `${anchoredViewportTop}px`;
      dialog.style.setProperty('--md-sheet-anchored-layout-height', `${anchoredViewportHeight}px`);
      updateAnchoredHeight();
    }
    const overlap = Math.max(0, anchoredViewportTop + anchoredViewportHeight - top - visibleHeight);
    dialog.style.setProperty('--md-sheet-keyboard-overlap', `${Math.round(overlap)}px`);
    return;
  }
  dialog.style.removeProperty('--md-sheet-keyboard-overlap');
  dialog.style.height = `${visibleHeight}px`;
  dialog.style.top = `${top}px`;
  dialog.style.setProperty('--md-sheet-viewport-height', `${visibleHeight}px`);
  const body = bodyRef.value;
  const focused = document.activeElement;
  if (keyboardOpen.value && body && focused && body.contains(focused)
    && focused.matches('input, textarea, [contenteditable="true"]')) {
    const bodyRect = body.getBoundingClientRect();
    const fieldRect = focused.getBoundingClientRect();
    const topInset = parseFloat(getComputedStyle(body).paddingTop) || 0;
    if (fieldRect.bottom > bodyRect.bottom) body.scrollTop += fieldRect.bottom - bodyRect.bottom;
    else if (fieldRect.top < bodyRect.top + topInset) body.scrollTop -= bodyRect.top + topInset - fieldRect.top;
  }
}

watch([() => props.keyboardAnchored, compact], ([, isCompact], [, wasCompact]) => {
  if (!props.open || !visible.value) return;
  if (isCompact !== wasCompact) spring.cancel();
  anchoredViewportHeight = 0;
  syncViewport();
});

watch(isOpen, async open => {
  const current = ++revision;
  if (!open) {
    pageScrollPositions.clear();
    activePageKey = '';
    visible.value = false;
    // 打开后尚未插入面板就被下一项操作关闭时，没有 leave 钩子接管收尾。
    if (!entered) onAfterLeave();
    return;
  }
  pageScrollPositions.clear();
  activePageKey = props.resizePage || '';
  await nextTick();
  if (disposed || current !== revision || !props.open) return;
  const dialog = dialogRef.value;
  if (!layerRef.value) return;
  if (props.reader ? !entered : dialog && !dialog.open) {
    trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // 与设置选择菜单共用计数锁，连续打开下一张面板时不会提前恢复背景滚动。
    if (dialog) {
      unlockScroll = lockBackgroundScroll(trigger || document.body, () => sheetRef.value);
      dialog.showModal();
      unregisterDialog = registerSheetDialog(dialog, trigger);
    }
    anchoredViewportHeight = 0;
    syncViewport();
    window.visualViewport?.addEventListener('resize', syncViewport);
    window.visualViewport?.addEventListener('scroll', syncViewport);
    window.addEventListener(ANDROID_IME_VIEWPORT_EVENT, syncViewport);
  }
  visible.value = true;
  await nextTick();
  if (disposed || current !== revision || !props.open) return;
  emit('opened');
}, { immediate: true });

onBeforeUnmount(() => {
  disposed = true;
  revision += 1;
  releaseDialog();
  stopViewportSync();
});

defineExpose({ body: bodyRef });
</script>
