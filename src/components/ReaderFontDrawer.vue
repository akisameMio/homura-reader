<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    tall
    inline-tabs
    :open="fontMenuOpen"
    panel-id="reader-font-menu"
    title-id="reader-font-title"
    :title="t('字体')"
    :close-label="t('关闭字体卡片')"
    :back-label="ui.fontMenuFromSettings ? '返回设置' : ''"
    body-class="reader-font-body"
    footer-class="reader-font-search-wrap"
    @back="ui.returnToSettingsFromFontMenu()"
    @close="closeFontMenu"
    @cancel="closeFontMenu"
    @opened="focusSelectedFont"
    @panel-keydown="onFontMenuKeydown"
  >
    <template #status>
      <MdSegmentedControl
        class="reader-font-tabs"
        data-sheet-no-drag
        :model-value="activeTab"
        :options="fontTabs"
        tab-id-prefix="reader-font"
        :aria-label="t('字体分类')"
        @update:model-value="selectTab"
      />
    </template>

    <div id="reader-font-panel-cjk" role="tabpanel" aria-labelledby="reader-font-tab-cjk" :hidden="activeTab !== 'cjk'">
        <button
          v-if="showDefaultFont"
          type="button"
          :aria-pressed="reader.layoutConfig.fontFamily === 'system'"
          class="reader-font-default reader-font-option"
          @click="pickCjkFont('system')"
        >
          <span>{{ t('默认') }}</span>
          <MdIcon v-if="reader.layoutConfig.fontFamily === 'system'" name="check" />
        </button>

        <template v-if="filteredPresetFonts.length">
          <h3 class="reader-font-group-title">{{ t('预设字体') }}</h3>
          <div class="reader-font-list">
            <div
              v-for="option in filteredPresetFonts"
              :key="option.value"
              class="reader-font-item"
            >
              <button
                type="button"
                :aria-pressed="reader.layoutConfig.fontFamily === option.value"
                class="reader-font-option"
                @click="pickCjkFont(option.value)"
              >
                <span class="reader-font-name" :style="{ fontFamily: option.stack }">{{ option.displayName }}</span>
                <MdIcon v-if="reader.layoutConfig.fontFamily === option.value" name="check" />
              </button>
            </div>
          </div>
        </template>

        <template v-if="filteredCjkInstalledFonts.length">
          <h3 class="reader-font-group-title">{{ t('已安装字体') }}</h3>
          <div class="reader-font-list">
            <div
              v-for="option in filteredCjkInstalledFonts"
              :key="option.value"
              class="reader-font-item has-pin"
            >
              <button
                type="button"
                :aria-pressed="reader.layoutConfig.fontFamily === option.value"
                class="reader-font-option"
                @click="pickCjkFont(option.value)"
              >
                <span class="reader-font-name" :style="{ fontFamily: option.stack }">{{ option.displayName }}</span>
                <MdIcon v-if="reader.layoutConfig.fontFamily === option.value" name="check" />
              </button>
              <button
                type="button"
                class="reader-font-pin"
                :class="{ 'is-active': isPinned(option.value) }"
                :title="isPinned(option.value) ? t('取消置顶字体') : t('置顶字体')"
                :aria-label="isPinned(option.value) ? t('取消置顶字体：{0}', { 0: option.displayName }) : t('置顶字体：{0}', { 0: option.displayName })"
                :aria-pressed="isPinned(option.value)"
                @click.stop="togglePinned(option.value)"
              >
                <MdIcon name="keep" :filled="isPinned(option.value)" :size="18" />
              </button>
            </div>
          </div>
        </template>
    </div>
    <div id="reader-font-panel-latin" role="tabpanel" aria-labelledby="reader-font-tab-latin" :hidden="activeTab !== 'latin'">
        <MdSwitch
          class="reader-font-default reader-font-follow"
          :model-value="followsCjkFont"
          :disabled="followsCjkFont && !independentLatinFont"
          @update:model-value="setFollowCjkFont"
        >
          {{ t('跟随中文字体') }}
        </MdSwitch>

        <template v-if="filteredLatinInstalledFonts.length">
          <h3 class="reader-font-group-title">{{ t('已安装字体') }}</h3>
          <div class="reader-font-list">
            <div
              v-for="option in filteredLatinInstalledFonts"
              :key="option.value"
              class="reader-font-item has-pin"
            >
              <button
                type="button"
                :aria-pressed="reader.layoutConfig.latinFontFamily === option.value"
                class="reader-font-option"
                @click="pickLatinFont(option.value)"
              >
                <span class="reader-font-name" :style="{ fontFamily: option.stack }">{{ option.displayName }}</span>
                <MdIcon v-if="reader.layoutConfig.latinFontFamily === option.value" name="check" />
              </button>
              <button
                type="button"
                class="reader-font-pin"
                :class="{ 'is-active': isPinned(option.value) }"
                :title="isPinned(option.value) ? t('取消置顶字体') : t('置顶字体')"
                :aria-label="isPinned(option.value) ? t('取消置顶字体：{0}', { 0: option.displayName }) : t('置顶字体：{0}', { 0: option.displayName })"
                :aria-pressed="isPinned(option.value)"
                @click.stop="togglePinned(option.value)"
              >
                <MdIcon name="keep" :filled="isPinned(option.value)" :size="18" />
              </button>
            </div>
          </div>
        </template>
    </div>
    <p v-if="!hasAnyResult" class="reader-font-empty" role="status">{{ t('没有找到匹配的字体') }}</p>

    <template #footer>
      <div class="reader-font-search">
        <MdIcon name="search" :size="20" />
        <input ref="fontSearchInput" v-model="fontQuery" type="search" :placeholder="t('搜索字体')" :aria-label="t('搜索已安装字体')" autocomplete="off" />
        <MdIconButton v-if="fontQuery" type="button" preserve-user-activation class="reader-font-clear" :aria-label="t('清除字体搜索')" @click="clearFontSearch"><MdIcon name="close" :size="18" /></MdIconButton>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useUiStore } from '../stores/ui.ts';
import {
  LATIN_FONT_FOLLOW,
  READER_FONT_OPTIONS,
  resolveFontStack,
  toInstalledFontValue
} from '../services/readerLayout.ts';
import {
  getCachedInstalledFontInfos,
  loadInstalledFontInfos,
  type SystemFontEntry
} from '../services/systemFonts.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSwitch from './MdSwitch.vue';
import { useI18n } from '../composables/useI18n.ts';

type FontTab = 'cjk' | 'latin';

interface FontEntry {
  value: string;
  displayName: string;
  stack: string;
  searchKey: string;
}

const { t } = useI18n();

const reader = useReaderStore();
const settings = useSettingsStore();
const ui = useUiStore();
const fontMenuOpen = computed(() => ui.fontMenuOpen);
const activeTab = computed<FontTab>(() => ui.fontMenuTab);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const fontQuery = ref('');
const fontSearchInput = shallowRef<HTMLInputElement | null>(null);
const installedInfos = shallowRef<SystemFontEntry[]>(getCachedInstalledFontInfos());
const normalizedFontQuery = computed(() => fontQuery.value.trim().toLocaleLowerCase());

const fontTabs: { value: FontTab; label: string }[] = [
  { value: 'cjk', label: '中文' },
  { value: 'latin', label: '英文' }
];

const presetFontEntries = computed<FontEntry[]>(() =>
  READER_FONT_OPTIONS
    .filter(option => option.value !== 'system')
    .map(option => {
      const displayName = t(option.label);
      return {
        value: option.value,
        displayName,
        stack: option.stack,
        searchKey: `${displayName} ${option.label} ${option.value} ${option.stack}`.toLocaleLowerCase()
      };
    })
);

const pinnedFontList = computed<readonly string[]>(() =>
  Array.isArray(settings.pinnedFonts) ? settings.pinnedFonts : []
);

function isPinned(value: string) {
  return typeof settings.isPinnedFont === 'function'
    ? settings.isPinnedFont(value)
    : pinnedFontList.value.includes(value);
}

function togglePinned(value: string) {
  settings.togglePinnedFont?.(value);
}

function buildInstalledList(items: SystemFontEntry[], stackFor: (value: string) => string): FontEntry[] {
  const pinnedRank = new Map(pinnedFontList.value.map((value, index) => [value, index]));
  const pinned: Array<{ rank: number; entry: FontEntry }> = [];
  const unpinned: FontEntry[] = [];
  for (const item of items) {
    const value = toInstalledFontValue(item.name);
    const entry: FontEntry = {
      value,
      displayName: item.name,
      stack: stackFor(value),
      searchKey: item.name.toLocaleLowerCase()
    };
    const rank = pinnedRank.get(value);
    if (rank !== undefined) pinned.push({ rank, entry });
    else unpinned.push(entry);
  }
  pinned.sort((a, b) => a.rank - b.rank);
  return [...pinned.map(item => item.entry), ...unpinned];
}

const cjkInstalledEntries = computed<FontEntry[]>(() =>
  buildInstalledList(
    installedInfos.value.filter(item => item.supportsCjk),
    value => resolveFontStack(value)
  )
);

const latinInstalledEntries = computed<FontEntry[]>(() =>
  buildInstalledList(
    installedInfos.value.filter(item => item.supportsLatin && !item.supportsCjk),
    value => `"${value.slice('installed:'.length)}", system-ui, sans-serif`
  )
);
const followsCjkFont = computed(() => reader.layoutConfig.latinFontFamily === LATIN_FONT_FOLLOW);
const previousLatinFont = ref<string | null>(null);
const independentLatinFont = computed(() => previousLatinFont.value ?? latinInstalledEntries.value[0]?.value);

watch(() => reader.currentBook?.id, () => { previousLatinFont.value = null; });

const filteredPresetFonts = computed(() =>
  presetFontEntries.value.filter(entry => !normalizedFontQuery.value || entry.searchKey.includes(normalizedFontQuery.value))
);

const filteredCjkInstalledFonts = computed(() =>
  cjkInstalledEntries.value.filter(entry => !normalizedFontQuery.value || entry.searchKey.includes(normalizedFontQuery.value))
);

const filteredLatinInstalledFonts = computed(() =>
  latinInstalledEntries.value.filter(entry => !normalizedFontQuery.value || entry.searchKey.includes(normalizedFontQuery.value))
);

const showDefaultFont = computed(() =>
  !normalizedFontQuery.value || `${t('默认')} ${t('原始')} 默认 原始 system default`.toLocaleLowerCase().includes(normalizedFontQuery.value)
);

const hasAnyResult = computed(() =>
  activeTab.value === 'cjk'
    ? showDefaultFont.value || filteredPresetFonts.value.length > 0 || filteredCjkInstalledFonts.value.length > 0
    : !normalizedFontQuery.value || filteredLatinInstalledFonts.value.length > 0
);

function refreshInstalledFonts() {
  void loadInstalledFontInfos().then(list => {
    if (list.length > 0 || installedInfos.value.length === 0) installedInfos.value = list;
  });
}

watch(fontMenuOpen, open => {
  if (!open) return;
  fontQuery.value = '';
  refreshInstalledFonts();
}, { immediate: true });

function selectTab(tab: FontTab) {
  if (tab === ui.fontMenuTab) return;
  ui.fontMenuTab = tab;
  fontQuery.value = '';
  void nextTick(() => {
    if (sheet.value?.body) sheet.value.body.scrollTop = 0;
  });
}

function activeFontPanel() {
  return sheet.value?.body?.querySelector(`#reader-font-panel-${activeTab.value}`);
}

function focusSelectedFont() {
  const body = sheet.value?.body;
  const panel = activeFontPanel();
  const selected = panel?.querySelector<HTMLElement>('.reader-font-option[aria-pressed="true"]')
    ?? panel?.querySelector<HTMLElement>('.reader-font-follow:not(:disabled)');
  if (!body || !selected) return;
  selected.focus({ preventScroll: true });
  const bodyRect = body.getBoundingClientRect();
  const selectedRect = selected.getBoundingClientRect();
  const topInset = parseFloat(getComputedStyle(body).paddingTop) || 0;
  const top = selectedRect.top - (bodyRect.top + topInset);
  const bottom = selectedRect.bottom - bodyRect.bottom;
  if (top < 0) body.scrollTop += top;
  else if (bottom > 0) body.scrollTop += bottom;
}

function closeFontMenu() {
  ui.closeFontMenu();
}

function pickCjkFont(value: string) {
  reader.setFontFamily(value);
}

function pickLatinFont(value: string) {
  reader.setLatinFontFamily(value);
}

function setFollowCjkFont(follow: boolean) {
  if (follow) {
    previousLatinFont.value = reader.layoutConfig.latinFontFamily;
    reader.setLatinFontFamily(LATIN_FONT_FOLLOW);
  } else if (independentLatinFont.value) {
    reader.setLatinFontFamily(independentLatinFont.value);
  }
}

function clearFontSearch() {
  fontQuery.value = '';
  fontSearchInput.value?.focus();
}

function onFontMenuKeydown(event: KeyboardEvent) {
  const options = [...(activeFontPanel()?.querySelectorAll<HTMLButtonElement>('.reader-font-option') || [])];
  const index = options.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0) return;
  let next = index;
  if (event.key === 'ArrowDown' || event.key === 'ArrowRight') next = (index + 1) % options.length;
  else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') next = (index + options.length - 1) % options.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = options.length - 1;
  else return;
  event.preventDefault();
  options[next]?.focus();
}
</script>

<style scoped>
:global(#reader-font-menu.md-mobile-sheet) {
  border-radius: 24px 24px 0 0;
}
:global(#reader-font-menu .mobile-sheet-drag-zone.is-prominent) {
  height: 18px;
}
:global(#reader-font-menu .has-inline-tabs) {
  flex-wrap: wrap;
  min-height: 68px;
  gap: 10px;
  padding: 14px 16px;
}
:global(#reader-font-menu .has-inline-tabs .md-drawer-title) { font-size: 17px; }
:global(#reader-font-menu .has-inline-tabs .md-icon-button) { position: relative; width: 36px; height: 36px; }
:global(#reader-font-menu .has-inline-tabs .md-icon-button::after) {
  position: absolute;
  inset: -4px;
  content: '';
}
:global(#reader-font-menu .has-inline-tabs .md-icon-button .md3-icon) { width: 18px; height: 18px; font-size: 18px; }
:global(#reader-font-menu .md-drawer-heading) { flex-basis: auto; }
.reader-font-tabs { max-width: 100%; margin-inline-start: auto; border-radius: 999px; }
.reader-font-tabs :deep(.md-segmented-options),
.reader-font-tabs :deep(.md-segmented-labels) {
  grid-template-columns: repeat(var(--md-segment-count), minmax(46px, 1fr));
}
.reader-font-tabs :deep(.md-segmented-option) {
  min-height: 32px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
}
:global(.md-mobile-sheet-body.reader-font-body) {
  padding-inline: 16px;
  padding-bottom: 4px;
}
.reader-font-default, .reader-font-list { overflow: hidden; border-radius: 20px; background: var(--md-surface); }
.reader-font-item {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 48px;
}
.reader-font-item + .reader-font-item::before {
  position: absolute;
  top: 0;
  right: 16px;
  left: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
  pointer-events: none;
}
.reader-font-option {
  position: relative;
  display: flex;
  min-width: 0;
  flex: 1;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  color: var(--md-on-surface);
  text-align: left;
}
.reader-font-item.has-pin .reader-font-option { padding-right: 6px; }
.reader-font-option > .md3-icon { width: 18px; height: 18px; font-size: 18px; flex: none; color: var(--md-primary); }
.reader-font-pin {
  position: relative;
  display: grid;
  width: 36px;
  height: 36px;
  flex: none;
  margin-right: 6px;
  place-items: center;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
  opacity: 0.52;
  transition: color var(--md-duration-short) var(--md-ease-emphasized), background-color var(--md-duration-short) var(--md-ease-emphasized), opacity var(--md-duration-short) var(--md-ease-emphasized);
}
.reader-font-pin::after {
  position: absolute;
  inset: -4px;
  content: '';
}
.reader-font-pin :deep(.md3-icon) { width: 16px; height: 16px; font-size: 16px; }
.reader-font-pin.is-active {
  color: var(--md-primary);
  opacity: 1;
}
.reader-font-default { width: 100%; font-size: 14px; font-weight: 500; }
.reader-font-follow { min-height: 48px; padding: 2px 16px; font-size: 13px; font-weight: 500; }
.reader-font-follow :deep(.md-switch-track) { width: 44px; height: 26px; }
.reader-font-follow :deep(.md-switch-thumb) {
  left: 3px;
  width: 20px;
  height: 20px;
  transform: translate3d(calc(18px * var(--switch-progress)), -50%, 0);
}
.reader-font-name { min-width: 0; font-size: 15px; line-height: 1.4; overflow-wrap: anywhere; }
.reader-font-group-title { margin: 16px 12px 8px; color: var(--md-on-surface-variant); font-size: 12px; font-weight: 600; text-align: left; }
:global(.md-mobile-sheet-footer.reader-font-search-wrap) {
  padding: 10px 16px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}
.reader-font-search { display: flex; min-height: 42px; align-items: center; gap: 8px; padding-left: 14px; overflow: hidden; border-radius: 999px; background: var(--md-surface); color: var(--md-on-surface-variant); }
.reader-font-search > .md3-icon { width: 18px; height: 18px; font-size: 18px; flex: none; }
.reader-font-search input { width: 0; min-width: 0; min-height: 42px; flex: 1; padding-right: 12px; border: 0; outline: none; background: transparent; color: var(--md-on-surface); font-size: 13px; }
.reader-font-search input::placeholder { color: var(--md-on-surface-variant); opacity: 1; }
.reader-font-search input::-webkit-search-cancel-button { appearance: none; }
.reader-font-clear { display: grid; width: 40px; height: 40px; flex: none; place-items: center; color: var(--md-on-surface-variant); }
.reader-font-search:focus-within { outline: 2px solid var(--md-primary); outline-offset: -2px; }
.reader-font-option:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -4px; border-radius: 12px; }
.reader-font-pin:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -3px; opacity: 1; }
.reader-font-clear:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -3px; }
.reader-font-empty { padding: 20px 16px; border-radius: 20px; background: var(--md-surface); color: var(--md-on-surface-variant); font-size: 13px; line-height: 1.65; text-align: center; }
@media (hover: hover) and (pointer: fine) {
  .reader-font-default:hover:not(:disabled),
  .reader-font-item:hover { background: color-mix(in oklab, var(--md-surface) 92%, var(--md-on-surface)); }
  .reader-font-item:hover .reader-font-pin { opacity: 0.9; }
  .reader-font-pin:hover { background: color-mix(in oklab, var(--md-on-surface) 8%, transparent); opacity: 1; }
}
@media (max-width: 899px) {
  :global(#reader-font-menu .has-inline-tabs) {
    min-height: 52px;
    gap: 8px;
    padding: 4px 14px 10px;
  }
  :global(#reader-font-menu .has-inline-tabs .md-drawer-title) { font-size: 16px; }
  :global(#reader-font-menu .has-inline-tabs .md-icon-button) { width: 34px; height: 34px; }
  :global(#reader-font-menu .has-inline-tabs .md-icon-button .md3-icon) { width: 17px; height: 17px; font-size: 17px; }
  .reader-font-tabs :deep(.md-segmented-options),
  .reader-font-tabs :deep(.md-segmented-labels) {
    grid-template-columns: repeat(var(--md-segment-count), minmax(42px, 1fr));
  }
  .reader-font-tabs :deep(.md-segmented-option) {
    min-height: 30px;
    padding: 4px 8px;
  }
  :global(.md-mobile-sheet-body.reader-font-body) {
    padding-inline: 14px;
    padding-bottom: 4px;
  }
  :global(.md-mobile-sheet-footer.reader-font-search-wrap) {
    padding: 10px 14px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
  .reader-font-default, .reader-font-list, .reader-font-empty { border-radius: 18px; }
  .reader-font-item,
  .reader-font-option { min-height: 44px; }
  .reader-font-option { padding: 8px 14px; }
  .reader-font-name { font-size: 14px; }
  .reader-font-follow { min-height: 44px; padding: 2px 14px; }
  .reader-font-group-title { margin: 14px 10px 6px; }
  .reader-font-search { min-height: 38px; padding-left: 12px; }
  .reader-font-search input { min-height: 38px; font-size: 12.5px; }
  .reader-font-clear { width: 36px; height: 36px; }
}
@media (prefers-reduced-motion: reduce) {
  .reader-font-pin { transition: none; }
}
</style>
