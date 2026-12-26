<template>
  <!-- 纯平 M3 媒体主卡：封面保留共享元素锚点，主按钮通过铺底伪元素覆盖整卡点击，详情按钮独立层级不嵌套。 -->
  <article
    v-if="featured"
    ref="cardEl"
    class="continue-card"
    :data-book-id="featured.book.id"
    aria-keyshortcuts="Shift+F10"
    @contextmenu.prevent="onDetail"
    @keydown="onKeydown"
  >
    <span class="cover-shell" ref="coverEl" data-book-cover>
      <img v-if="coverUrl" :src="coverUrl" class="cover-image" alt="" loading="lazy" decoding="async" draggable="false" />
      <span v-else class="cover-fallback" aria-hidden="true"><MdIcon name="auto_stories" /></span>
    </span>

    <div class="continue-body">
      <div class="continue-head">
        <div class="continue-heading">
          <span class="book-meta">
            <span>{{ typeLabel }}</span>
            <span v-if="featured.book.remote">{{ t('云端') }}</span>
            <span v-if="started">{{ lastReadLabel }}</span>
            <span v-else-if="totalPages">{{ totalPages }} {{ countUnit }}</span>
          </span>
          <span class="book-title">{{ featured.book.title }}</span>
        </div>

        <button
          type="button"
          class="continue-detail-btn"
          :aria-label="t('书籍详情')"
          @click.stop="onDetail"
        >
          <MdIcon name="info" :size="18" />
        </button>
      </div>

      <div class="continue-progress-group">
        <div class="reading-details">
          <span class="detail-value">{{ progressPercent }}<small>%</small></span>
          <span class="detail-position">
            <template v-if="started">{{ t('第 {0} / {1} 页', { 0: (featured.progress?.index ?? 0) + 1, 1: totalPages }) }}</template>
            <template v-else>{{ t('尚未开始') }}</template>
          </span>
        </div>

        <span
          class="progress-track"
          :class="{ 'is-complete': progressPercent === 100 }"
          :style="{ '--reading-progress': progressPercent + '%', '--reading-progress-gap': progressPercent > 0 ? '10px' : '0px' }"
          role="progressbar"
          :aria-label="t('阅读进度')"
          :aria-valuemin="0"
          :aria-valuemax="100"
          :aria-valuenow="progressPercent"
        >
          <span ref="progressRail" class="progress-rail" aria-hidden="true">
            <span class="progress-rest"></span>
            <svg v-if="progressPercent > 0" class="progress-active" focusable="false">
              <path :d="progressWavePath" :stroke-width="progressStrokeWidth" />
            </svg>
          </span>
        </span>
      </div>

      <div class="continue-actions">
        <button
          type="button"
          class="md-filled-button continue-cta"
          :aria-label="started ? t('继续阅读：{0}', { 0: featured.book.title }) : t('开始阅读：{0}', { 0: featured.book.title })"
          @click="onOpen"
        >
          <MdIcon name="play_arrow" filled :size="18" />
          <MdStableLabel :label="started ? t('继续阅读') : t('开始阅读')" :candidates="[t('继续阅读'), t('开始阅读')]" />
        </button>
      </div>
    </div>
  </article>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, type PropType } from 'vue';
import { useShelfStore } from '../stores/shelf.ts';
import { resolveBookFormat } from '../services/utils.ts';
import MdIcon from './MdIcon.vue';
import MdStableLabel from './MdStableLabel.vue';
import type { BookMetadata } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useVisibleBookCover } from '../composables/useVisibleBookCover.ts';

const emit = defineEmits(['open', 'detail']);
const { t, locale } = useI18n();
const props = defineProps({ books: { type: Array as PropType<BookMetadata[] | null>, default: null } });

const shelf = useShelfStore();

const items = computed(() =>
  (props.books || shelf.library)
    .map(book => {
      const record = shelf.progressMap[book.id];
      const progress = shelf.progressInfoFor(book.id) || (record ? { percent: 0, index: (record.index as number) || 0, total: (record.total as number) || 0, updatedAt: (record.updatedAt as number) || 0 } : null);
      return { book, progress };
    })
    .filter(item => item.progress)
    .sort((a, b) => ((b.progress?.updatedAt) || 0) - ((a.progress?.updatedAt) || 0))
);

// 没有阅读记录时，用最近添加的一部作品作为「开始阅读」入口
const featured = computed(() => {
  if (items.value.length) return items.value[0];
  const book = (props.books || shelf.library)[0];
  if (!book) return null;
  const total = book.pageCount || 0;
  return { book, progress: { index: 0, total, percent: 0, updatedAt: 0 } };
});

const cardEl = shallowRef<HTMLElement | null>(null);
const coverEl = shallowRef<HTMLElement | null>(null);
const coverUrl = useVisibleBookCover(coverEl, () => featured.value?.book);

function onOpen() {
  if (featured.value) emit('open', featured.value.book.id, coverEl.value);
}

function onDetail() {
  if (featured.value) emit('detail', featured.value.book.id, coverEl.value, cardEl.value);
}

function onKeydown(event: KeyboardEvent) {
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    onDetail();
  }
}

const typeLabel = computed(() => {
  const book = featured.value && featured.value.book;
  if (!book) return '';
  const format = resolveBookFormat(book);
  if (format === 'pdf') return 'PDF';
  if (format === 'cbz') return 'CBZ';
  if (format === 'mobi') return 'MOBI';
  if (format === 'azw3') return 'AZW3';
  if (format === 'chm') return 'CHM';
  if (format === 'markdown') return 'MD';
  if (format === 'txt') return 'TXT';
  return book.type === 'manga' ? t('漫画') : (book.type === 'epub' ? 'EPUB' : t('轻小说'));
});

const totalPages = computed((): number => {
  const item = featured.value;
  if (!item) return 0;
  if (item.progress?.total) return item.progress.total;
  return item.book.pageCount || 0;
});

const started = computed(() => !!featured.value && (featured.value.progress?.updatedAt || 0) > 0);
const countUnit = computed(() => (featured.value?.book?.type === 'manga' ? t('页') : t('章')));

const clockText = computed(() => {
  const item = featured.value;
  if (!item || !item.progress?.updatedAt) return '';
  const date = new Date(item.progress.updatedAt);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  return `${date.getMonth() + 1}/${date.getDate()}`;
});

const lastReadLabel = computed(() => clockText.value ? t('上次 {0}', { 0: clockText.value }) : t('上次阅读'));

const progressPercent = computed(() => {
  const percent = featured.value ? Number(featured.value.progress?.percent) : 0;
  return Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
});

const progressRail = shallowRef<HTMLElement | null>(null);
const progressRailWidth = ref(0);
watch(progressRail, (rail, _, onCleanup) => {
  progressRailWidth.value = rail?.clientWidth ?? 0;
  if (!rail || typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(([entry]) => {
    progressRailWidth.value = entry.contentRect.width;
  });
  observer.observe(rail);
  onCleanup(() => observer.disconnect());
});

const WAVE_STROKE_WIDTH = 5;
const WAVE_AMPLITUDE = 4.2;
const WAVE_LENGTH = 21;

const progressLength = computed(() => progressRailWidth.value * progressPercent.value / 100);
const progressStrokeWidth = computed(() => Math.min(WAVE_STROKE_WIDTH, Math.max(0, progressLength.value)));
const progressWavePath = computed(() => {
  if (progressLength.value <= 0) return '';
  const radius = progressStrokeWidth.value / 2;
  const x0 = radius;
  const xEnd = progressLength.value - radius;
  if (xEnd - x0 <= 0.5) return `M ${x0.toFixed(2)} 10 h 0.01`;

  const span = xEnd - x0;
  const amp = WAVE_AMPLITUDE * Math.min(1, span / 18);
  const omega = (2 * Math.PI) / WAVE_LENGTH;
  const step = WAVE_LENGTH / 4;
  let path = `M ${x0.toFixed(2)} 10`;

  for (let t0 = 0; t0 < span; t0 += step) {
    const t1 = Math.min(span, t0 + step);
    const dt = t1 - t0;
    const y0 = 10 + amp * Math.sin(omega * t0);
    const y1 = 10 + amp * Math.sin(omega * t1);
    const dy0 = amp * omega * Math.cos(omega * t0);
    const dy1 = amp * omega * Math.cos(omega * t1);
    const cp1x = x0 + t0 + dt / 3;
    const cp1y = y0 + (dt / 3) * dy0;
    const cp2x = x0 + t1 - dt / 3;
    const cp2y = y1 - (dt / 3) * dy1;
    const x1 = x0 + t1;
    path += ` C ${cp1x.toFixed(2)} ${cp1y.toFixed(2)} ${cp2x.toFixed(2)} ${cp2y.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  }

  return path;
});
</script>

<style scoped>
.continue-card {
  position: relative;
  container: continue-reading / inline-size;
  display: grid;
  grid-template-columns: clamp(86px, 22cqi, 108px) minmax(0, 1fr);
  align-items: center;
  gap: 18px;
  width: 100%;
  min-width: 0;
  min-height: 184px;
  padding: 18px 20px;
  border: 0;
  border-radius: 24px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  box-shadow: none;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  transition: background-color 200ms var(--md-ease-emphasized), transform 180ms var(--md-ease-emphasized);
}

@media (hover: hover) and (pointer: fine) {
  .continue-card:has(.continue-cta:hover) {
    background: color-mix(in oklab, var(--md-surface) 95%, var(--md-on-surface));
  }
}

.continue-card:has(.continue-cta:active) {
  background: color-mix(in oklab, var(--md-surface) 91%, var(--md-on-surface));
  transform: scale(0.992);
}

.continue-card:has(.continue-cta:focus-visible) {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.cover-shell {
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border-radius: 16px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.cover-shell.is-flight-slot {
  background: color-mix(in oklab, var(--md-surface-high) 52%, transparent);
}

.cover-shell.is-flight-slot > * {
  opacity: 0;
}

.cover-image {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 280ms var(--md-ease-emphasized);
}

@media (hover: hover) and (pointer: fine) {
  .continue-card:has(.continue-cta:hover) .cover-image {
    transform: scale(1.03);
  }

  .continue-card:has(.continue-cta:hover) .continue-cta :deep(.md3-icon) {
    transform: translateX(2px);
  }
}

.cover-fallback {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
}

.cover-fallback :deep(.md3-icon) {
  width: 36px;
  height: 36px;
  font-size: 36px;
}

.continue-body {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
  align-self: stretch;
}

.continue-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.continue-heading {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.book-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
}

.book-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: clamp(17px, 3.8cqi, 21px);
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.3;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.continue-detail-btn {
  position: relative;
  z-index: 2;
  flex: none;
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin: -8px -8px -8px 0;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
  transition: background-color 160ms ease, color 160ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .continue-detail-btn:hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

.continue-detail-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.continue-progress-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.reading-details {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 2px 8px;
  font-variant-numeric: tabular-nums;
}

.detail-value {
  font-size: 16px;
  font-weight: 700;
  line-height: 1;
  color: var(--md-primary);
}

.detail-value small {
  margin-left: 1px;
  font-size: 12px;
  font-weight: 600;
}

.detail-position {
  font-size: 12px;
  font-weight: 550;
  color: var(--md-on-surface-variant);
  line-height: 1.4;
}

.progress-track {
  position: relative;
  display: block;
  height: 20px;
  color: var(--md-primary);
}

.progress-rail {
  position: absolute;
  inset: 0 13px 0 0;
}

.progress-track.is-complete .progress-rail {
  inset: 0;
}

.progress-rest {
  position: absolute;
  top: 7.5px;
  left: min(100%, calc(var(--reading-progress) + var(--reading-progress-gap)));
  right: 0;
  height: 5px;
  border-radius: 999px;
  background: var(--md-surface-highest);
}

.progress-track.is-complete .progress-rest,
.progress-track.is-complete::after {
  display: none;
}

.progress-active {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.progress-track::after {
  position: absolute;
  top: 7.5px;
  right: 0;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: currentColor;
  content: '';
}

.continue-actions {
  display: flex;
  align-items: center;
  padding-top: 2px;
}

.continue-cta {
  min-height: 40px;
  padding: 0 18px 0 14px;
  gap: 6px;
  font-size: 13px;
  cursor: pointer;
}

.continue-cta :deep(.md3-icon) {
  transition: transform 220ms var(--md-ease-emphasized);
}

.continue-cta::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
}

.continue-cta:focus-visible {
  outline: none;
}

@container continue-reading (max-width: 340px) {
  .continue-card {
    grid-template-columns: 78px minmax(0, 1fr);
    gap: 14px;
    padding: 18px;
    border-radius: 26px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .continue-card,
  .cover-image,
  .continue-cta :deep(.md3-icon) {
    transition: none;
  }
}
</style>
