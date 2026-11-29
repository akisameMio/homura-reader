<template>
  <MobileBottomSheet
    ref="sheet"
    reader
    :open="fontMenuOpen"
    panel-id="reader-font-menu"
    title-id="reader-font-title"
    :title="t('字体')"
    :close-label="t('关闭字体卡片')"
    body-class="reader-font-body"
    footer-class="reader-font-search-wrap"
    @close="closeFontMenu"
    @cancel="closeFontMenu"
    @opened="focusSelectedFont"
    @panel-keydown="onFontMenuKeydown"
  >
    <template #status>
      <MdIconButton type="button" preserve-user-activation class="reader-font-tool" :title="t('搜索字体')" :aria-label="t('搜索字体')" @click="fontSearchInput?.focus()"><MdIcon name="search" /></MdIconButton>
    </template>

    <div role="group" :aria-label="t('选择正文字体')">
      <button
        v-if="showDefaultFont"
        type="button"
        :aria-pressed="reader.layoutConfig.fontFamily === 'system'"
        class="reader-font-default reader-font-option"
        @click="pickFont('system')"
      >
        <span>{{ t('默认') }}</span>
        <MdIcon v-if="reader.layoutConfig.fontFamily === 'system'" name="check" />
      </button>
      <h3 class="reader-font-group-title">{{ t('可用字体') }}</h3>
      <div v-if="filteredFonts.length" class="reader-font-list">
        <button
          v-for="option in filteredFonts"
          :key="option.value"
          type="button"
          :aria-pressed="reader.layoutConfig.fontFamily === option.value"
          class="reader-font-option"
          @click="pickFont(option.value)"
        >
          <span class="reader-font-name" :style="{ fontFamily: option.stack }">{{ t(option.label) }}</span>
          <MdIcon v-if="reader.layoutConfig.fontFamily === option.value" name="check" />
        </button>
      </div>
      <p v-else class="reader-font-empty" role="status">{{ t('没有找到匹配的字体') }}</p>
    </div>

    <template #footer>
      <div class="reader-font-search">
        <MdIcon name="search" :size="20" />
        <input ref="fontSearchInput" v-model="fontQuery" type="search" :placeholder="t('搜索字体')" :aria-label="t('搜索可用字体')" autocomplete="off" />
        <MdIconButton v-if="fontQuery" type="button" preserve-user-activation class="reader-font-clear" :aria-label="t('清除字体搜索')" @click="clearFontSearch"><MdIcon name="close" :size="18" /></MdIconButton>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useUiStore } from '../stores/ui.ts';
import { READER_FONT_OPTIONS } from '../services/readerLayout.ts';
import MobileBottomSheet from './MobileBottomSheet.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const reader = useReaderStore();
const ui = useUiStore();
const fontMenuOpen = computed(() => ui.fontMenuOpen);
const sheet = useTemplateRef<InstanceType<typeof MobileBottomSheet>>('sheet');
const fontQuery = ref('');
const fontSearchInput = shallowRef<HTMLInputElement | null>(null);
const normalizedFontQuery = computed(() => fontQuery.value.trim().toLocaleLowerCase());
const filteredFonts = computed(() => READER_FONT_OPTIONS.filter(option => option.value !== 'system'
  && `${t(option.label)} ${option.label} ${option.value} ${option.stack}`.toLocaleLowerCase().includes(normalizedFontQuery.value)));
const showDefaultFont = computed(() => !normalizedFontQuery.value || `${t('默认')} ${t('原始')} 默认 原始 system default`.toLocaleLowerCase().includes(normalizedFontQuery.value));
watch(fontMenuOpen, open => {
  if (open) fontQuery.value = '';
});

function focusSelectedFont() {
  const body = sheet.value?.body;
  const selected = body?.querySelector<HTMLElement>('.reader-font-option[aria-pressed="true"]');
  if (!body || !selected) return;
  selected.focus({ preventScroll: true });
  const bodyRect = body.getBoundingClientRect();
  const selectedRect = selected.getBoundingClientRect();
  const top = selectedRect.top - bodyRect.top;
  const bottom = selectedRect.bottom - bodyRect.bottom;
  if (top < 0) body.scrollTop += top;
  else if (bottom > 0) body.scrollTop += bottom;
}

function closeFontMenu() {
  ui.closeFontMenu();
}

function pickFont(value: string) {
  reader.setFontFamily(value);
  closeFontMenu();
}

function clearFontSearch() {
  fontQuery.value = '';
  fontSearchInput.value?.focus();
}

function onFontMenuKeydown(event: KeyboardEvent) {
  const options = [...(sheet.value?.body?.querySelectorAll<HTMLButtonElement>('.reader-font-option') || [])];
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
.reader-font-tool { --icon-button-background: var(--md-surface); display: grid; width: 48px; height: 48px; flex: none; place-items: center; border-radius: 50%; color: var(--md-on-surface); }
:global(.md-mobile-sheet-body.reader-font-body) {
  padding: 0 14px 4px;
  scrollbar-color: var(--md-outline-variant) transparent;
}
.reader-font-default, .reader-font-list { overflow: hidden; border-radius: 24px; background: var(--md-surface); }
.reader-font-option { position: relative; display: flex; width: 100%; min-height: 60px; align-items: center; justify-content: space-between; gap: 12px; padding: 16px 18px; color: var(--md-on-surface); text-align: left; }
.reader-font-option > svg { width: 22px; height: 22px; flex: none; color: var(--md-primary); }
.reader-font-default { font-size: 17px; }
.reader-font-name { min-width: 0; font-size: 19px; line-height: 1.5; overflow-wrap: anywhere; }
.reader-font-group-title { margin: 24px 16px 12px; color: var(--md-on-surface-variant); font-size: 13px; font-weight: 600; text-align: left; }
.reader-font-option + .reader-font-option::before { position: absolute; top: 0; right: 18px; left: 18px; height: 1px; background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent); content: ''; }
:global(.md-mobile-sheet-footer.reader-font-search-wrap) { padding: 14px 14px max(16px, env(safe-area-inset-bottom)); }
.reader-font-search { display: flex; min-height: 48px; align-items: center; gap: 10px; padding-left: 16px; overflow: hidden; border-radius: 26px; background: var(--md-surface); color: var(--md-on-surface-variant); }
.reader-font-search input { width: 0; min-width: 0; min-height: 48px; flex: 1; padding-right: 14px; border: 0; outline: none; background: transparent; color: var(--md-on-surface); font-size: 13px; }
.reader-font-search input::placeholder { color: var(--md-on-surface-variant); opacity: 1; }
.reader-font-search input::-webkit-search-cancel-button { appearance: none; }
.reader-font-clear { display: grid; width: 48px; height: 48px; flex: none; place-items: center; color: var(--md-on-surface-variant); }
.reader-font-search:focus-within { outline: 2px solid var(--md-primary); outline-offset: -2px; }
.reader-font-option:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -4px; border-radius: 12px; }
.reader-font-tool:focus-visible, .reader-font-clear:focus-visible { outline: 2px solid var(--md-primary); outline-offset: -3px; }
.reader-font-empty { padding: 24px 16px; border-radius: 24px; background: var(--md-surface); color: var(--md-on-surface-variant); font-size: 13px; line-height: 1.7; text-align: center; }
@media (hover: hover) and (pointer: fine) {
  .reader-font-option:hover { background: color-mix(in oklab, var(--md-surface) 92%, var(--md-on-surface)); }
}
</style>
