<template>
  <article class="md-shelf-card md-collection-card relative min-w-0 self-start" :class="{ 'is-drop-target': highlighted, 'is-selecting': selecting }" :data-collection-id="collection.id" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <button ref="openBtnEl" type="button" class="md-shelf-open absolute inset-0 z-10" :aria-label="selecting ? t('选择合集：{0}', { 0: collection.title }) : t('打开合集：{0}，{1} 本', { 0: collection.title, 1: books.length })" :aria-pressed="selecting ? selected : undefined" @click="onCardClick"></button>
    <div class="md-collection-stack">
      <div ref="coverEl" class="md-shelf-cover" :class="{ 'is-selected': selected }">
        <img v-if="coverUrl" :src="coverUrl" class="md-shelf-cover-image" alt="" loading="lazy" decoding="async" draggable="false" />
        <div v-else class="md-shelf-cover-fallback" aria-hidden="true">
          <MdFadeText v-if="leadBook" :lines="3" class="md-shelf-cover-title" :style="leadCoverFontStyle">{{ leadBook.title }}</MdFadeText>
          <MdIcon v-else name="collections_bookmark" :size="36" />
        </div>
        <span v-if="!selecting" class="md-collection-badges" aria-hidden="true">
          <span class="md-collection-badge"><MdFadeText class="md-collection-badge-label">{{ t('{0} 册', { 0: books.length }) }}</MdFadeText></span>
          <span class="md-collection-badge">
            <MdIcon name="collections_bookmark" :size="14" />
            <MdFadeText class="md-collection-badge-label">{{ t('系列') }}</MdFadeText>
          </span>
        </span>
        <Transition name="md-select-badge">
          <span v-if="selecting" class="md-select-badge" :class="{ 'is-selected': selected }" aria-hidden="true">
            <MdIcon v-if="selected" name="check" />
          </span>
        </Transition>
        <span v-if="highlighted" class="md-collection-drop">{{ t('松开移入合集') }}</span>
      </div>
    </div>
    <MdFadeText tag="h4" :lines="2" class="md-shelf-caption">{{ collection.title }}</MdFadeText>
  </article>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue';
import type { PropType } from 'vue';
import { sortShelfBooks } from '../services/bookTitles.ts';
import { hasStoredBookCover } from '../services/bookCover.ts';
import { resolveBookCoverFontStack } from '../services/readerLayout.ts';
import { useVisibleBookCover } from '../composables/useVisibleBookCover.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useShelfStore } from '../stores/shelf.ts';
import MdIcon from './MdIcon.vue';
import type { Book, Collection } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdFadeText from './MdFadeText.vue';

const { t } = useI18n();

const props = defineProps({ collection: { type: Object as PropType<Collection>, required: true }, books: { type: Array as PropType<Book[]>, default: () => [] as Book[] }, sortKey: { type: String, default: 'title' }, touchOver: { type: Boolean, default: false }, selecting: { type: Boolean, default: false }, selected: { type: Boolean, default: false } });
const emit = defineEmits(['open', 'toggle', 'move']);
const hovering = ref(false);
const shelf = useShelfStore();
const settings = useSettingsStore();
const highlighted = computed(() => hovering.value || props.touchOver);
const leadBook = computed(() => {
  const orderedBooks = sortShelfBooks(props.books, props.sortKey, shelf.progressMap);
  return orderedBooks.find(book => book.cover || hasStoredBookCover(book)) ?? orderedBooks[0];
});
const openBtnEl = shallowRef<HTMLButtonElement | null>(null);
const coverEl = shallowRef<HTMLElement | null>(null);
const coverUrl = useVisibleBookCover(coverEl, () => leadBook.value);
const leadCoverFontStyle = computed(() => ({
  fontFamily: resolveBookCoverFontStack(leadBook.value ? shelf.progressMap[leadBook.value.id] : undefined, settings.readerDefaults)
}));

function onCardClick() {
  if (props.selecting) emit('toggle', props.collection.id);
  else emit('open', props.collection.id, coverEl.value, openBtnEl.value);
}

function onDragOver(event: DragEvent) {
  if (!Array.from(event.dataTransfer?.types || []).includes('application/x-homura-books')) return;
  event.preventDefault();
  event.dataTransfer!.dropEffect = 'move';
  hovering.value = true;
}

function onDragLeave(event: DragEvent) {
  if (!(event.currentTarget as Node).contains(event.relatedTarget as Node)) hovering.value = false;
}

function onDrop(event: DragEvent) {
  hovering.value = false;
  if (!Array.from(event.dataTransfer?.types || []).includes('application/x-homura-books')) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    const ids = JSON.parse(event.dataTransfer!.getData('application/x-homura-books'));
    if (Array.isArray(ids) && ids.every(id => typeof id === 'string')) emit('move', ids, props.collection.id);
  } catch (err) {
    console.warn('[HOMURA] 无法读取拖动的书本', err);
  }
}
</script>
