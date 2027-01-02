<template>
  <article class="md-shelf-card relative min-w-0 self-start" :class="{ 'is-touch-dragging': dragging, 'is-selecting': selecting }" :data-book-id="book.id" :draggable="!selecting" @dragstart="$emit('drag', $event, book.id)" @contextmenu.prevent>
    <button type="button" class="md-shelf-open absolute inset-0 z-10" :aria-label="selecting ? t('选择书本：{0}', { 0: book.title }) : t('阅读：{0}', { 0: book.title })" :aria-pressed="selecting ? selected : undefined" :aria-keyshortcuts="selecting ? undefined : 'Shift+F10'" @click="onOpen"></button>
    <div class="md-shelf-cover" :class="{ 'is-selected': selected }" ref="coverEl" data-book-cover>
      <img
        v-if="coverUrl"
        :src="coverUrl"
        class="md-shelf-cover-image"
        alt=""
        loading="lazy"
        decoding="async"
        fetchpriority="low"
        draggable="false"
      />
      <div v-else class="md-shelf-cover-fallback" aria-hidden="true">
        <MdFadeText :lines="3" class="md-shelf-cover-title" :style="coverFontStyle">{{ book.title }}</MdFadeText>
      </div>

      <Transition name="md-select-badge">
        <span v-if="selecting" class="md-select-badge" :class="{ 'is-selected': selected }" aria-hidden="true">
          <MdIcon v-if="selected" name="check" />
        </span>
      </Transition>
      <span v-if="!selecting" class="book-badges">
        <span v-if="book.remote" class="md-cover-icon-badge" role="img" :aria-label="t(book.offlineCached ? '已离线' : '云端')">
          <MdIcon name="cloud" :filled="!!book.offlineCached" />
        </span>
        <span class="md-cover-icon-badge" role="img" :aria-label="badgeText">
          <MdIcon name="auto_stories" />
        </span>
      </span>

      <div v-if="progress" class="book-progress-track" role="progressbar" :aria-label="t('阅读进度')" :aria-valuenow="progress.percent">
        <div class="book-progress-fill" :style="{ width: progress.percent + '%' }"></div>
      </div>
    </div>

    <MdFadeText tag="h4" :lines="2" class="md-shelf-caption">{{ book.title }}</MdFadeText>
  </article>
</template>

<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import type { PropType } from 'vue';
import type { Book } from '../types.ts';
import { resolveBookCoverFontStack } from '../services/readerLayout.ts';
import { resolveBookFormat } from '../services/utils.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useShelfStore } from '../stores/shelf.ts';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';
import { useVisibleBookCover } from '../composables/useVisibleBookCover.ts';
import MdFadeText from './MdFadeText.vue';

const { t } = useI18n();
const shelf = useShelfStore();
const settings = useSettingsStore();

const props = defineProps({
  book: { type: Object as PropType<Book>, required: true },
  selecting: { type: Boolean, default: false },
  selected: { type: Boolean, default: false },
  progress: { type: Object as PropType<{ percent: number } | null>, default: null },
  dragging: { type: Boolean, default: false }
});

const emit = defineEmits(['open', 'drag']);

const coverEl = shallowRef<HTMLElement | null>(null);
const coverUrl = useVisibleBookCover(coverEl, () => props.book);
const coverFontStyle = computed(() => ({
  fontFamily: resolveBookCoverFontStack(shelf.progressMap[props.book.id], settings.readerDefaults)
}));

function onOpen() {
  emit('open', props.book.id, coverEl.value);
}

const badgeText = computed(() => {
  const format = resolveBookFormat(props.book);
  if (format === 'pdf') return 'PDF';
  if (format === 'cbz') return 'CBZ';
  if (format === 'mobi') return 'MOBI';
  if (format === 'azw3') return 'AZW3';
  if (format === 'chm') return 'CHM';
  if (format === 'markdown') return 'MD';
  if (format === 'txt') return 'TXT';
  return props.book.type === 'manga' ? t('漫画') : (props.book.type === 'epub' ? 'EPUB' : t('小说'));
});
</script>

<style scoped>
.book-badges {
  position: absolute;
  inset: 2.2% 0 auto;
  display: flex;
  justify-content: flex-end;
  gap: 4px;
  pointer-events: none;
}

.book-badges > :last-child {
  margin-inline-end: 3.2%;
}

.book-progress-track {
  position: absolute;
  inset: auto 0 0;
  height: 4px;
  background: color-mix(in oklab, var(--md-on-surface) 18%, transparent);
}

.book-progress-fill {
  height: 100%;
  border-radius: 0 2px 2px 0;
  background: var(--md-primary);
}
</style>
