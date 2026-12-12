<template>
  <!-- 信息与行动分区：整卡可点击，小封面保留书架到阅读器的共享元素锚点。 -->
  <button
    v-if="featured"
    ref="cardEl"
    type="button"
    class="md-card continue-card"
    :class="{ 'is-compact': isCompactLayout }"
    :data-book-id="featured.book.id"
    :title="started ? t('继续阅读：{0}', { 0: featured.book.title }) : t('开始阅读：{0}', { 0: featured.book.title })"
    :aria-label="started ? t('继续阅读：{0}', { 0: featured.book.title }) : t('开始阅读：{0}', { 0: featured.book.title })"
    aria-keyshortcuts="Shift+F10"
    @click="onOpen"
  >
    <span class="content">
      <span class="cover-shell" ref="coverEl" data-book-cover>
        <img v-if="coverUrl" :src="coverUrl" class="cover-image" alt="" loading="lazy" decoding="async" draggable="false" />
        <span v-else class="cover-fallback" aria-hidden="true"><MdIcon name="auto_stories" /></span>
      </span>

      <span ref="headingEl" class="book-heading">
        <span class="book-title">{{ featured.book.title }}</span>
        <span class="book-meta">
          <span>{{ typeLabel }}</span>
          <span v-if="featured.book.remote">{{ t('云端') }}</span>
          <span v-if="started">{{ lastReadLabel }}</span>
          <span v-else-if="totalPages">{{ totalPages }} {{ countUnit }}</span>
        </span>
      </span>

      <span ref="detailsEl" class="reading-details">
        <span class="detail-value">{{ progressPercent }}<small>%</small></span>
        <span class="detail-position">
          <template v-if="started">{{ t('第 {0} / {1} 页', { 0: (featured.progress?.index ?? 0) + 1, 1: totalPages }) }}</template>
          <template v-else>{{ t('尚未开始') }}</template>
        </span>
      </span>

      <span ref="progressTrackEl" class="progress-track" :class="{ 'is-complete': progressPercent === 100 }" :style="{ '--reading-progress': progressPercent + '%', '--reading-progress-gap': progressPercent > 0 ? '6px' : '0px' }" role="progressbar" :aria-label="t('阅读进度')" :aria-valuemin="0" :aria-valuemax="100" :aria-valuenow="progressPercent">
        <span ref="progressRail" class="progress-rail" aria-hidden="true">
          <span class="progress-rest"></span>
          <svg v-if="progressPercent > 0" class="progress-active" focusable="false">
            <path :d="progressWavePath" :stroke-width="progressStrokeWidth" />
          </svg>
        </span>
      </span>
    </span>

    <span class="action-panel" aria-hidden="true">
      <svg class="action-surface" viewBox="0 0 240 400" preserveAspectRatio="none" focusable="false">
        <path d="M43 0H240V400H99C65 386 85 360 53 344C12 324 52 292 26 264C-7 228 28 200 17 169C3 132 39 112 25 80C12 48 57 35 43 0Z" />
      </svg>
      <span class="action-content">
        <span class="play">
          <M3Shape name="sunny" tone="inherit" class="play-shape" />
          <MdIcon name="play_arrow" filled class="play-icon" />
        </span>
        <span class="action-label">{{ started ? t('继续阅读') : t('开始阅读') }}</span>
      </span>
    </span>
  </button>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, watch, type PropType } from 'vue';
import { useShelfStore } from '../stores/shelf.ts';
import { resolveBookFormat } from '../services/utils.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';

const emit = defineEmits(['open']);
import type { BookMetadata } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useVisibleBookCover } from '../composables/useVisibleBookCover.ts';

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

// 没有阅读记录时，用最近添加的一部作品作为「开始阅读」入口，保证特色卡始终在网格首位
const featured = computed(() => {
  if (items.value.length) return items.value[0];
  const book = (props.books || shelf.library)[0];
  if (!book) return null;
  const total = book.pageCount || 0;
  return { book, progress: { index: 0, total, percent: 0, updatedAt: 0 } };
});

const COMPACT_BREAKPOINT = 520;
const FLIP_DURATION_MS = 280;
const FLIP_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';

const cardEl = shallowRef<HTMLElement | null>(null);
const coverEl = shallowRef<HTMLElement | null>(null);
const headingEl = shallowRef<HTMLElement | null>(null);
const detailsEl = shallowRef<HTMLElement | null>(null);
const progressTrackEl = shallowRef<HTMLElement | null>(null);
const isCompactLayout = ref(false);
const flipAnimations = new Set<Animation>();
let flipToken = 0;

const coverUrl = useVisibleBookCover(coverEl, () => featured.value?.book);

function stopFlipAnimations() {
  for (const animation of flipAnimations) animation.cancel();
  flipAnimations.clear();
}

async function switchCompactLayout(nextCompact: boolean) {
  if (nextCompact === isCompactLayout.value) return;
  const token = ++flipToken;
  if (prefersReducedMotion()) {
    stopFlipAnimations();
    isCompactLayout.value = nextCompact;
    return;
  }
  const targets = [
    { el: coverEl.value, scale: true },
    { el: headingEl.value, scale: false },
    { el: detailsEl.value, scale: false },
    { el: progressTrackEl.value, scale: false }
  ].filter((item): item is { el: HTMLElement; scale: boolean } => !!item.el);
  // 先采样当前视觉位置（含进行中的补间），再取消旧动画，保证连续切换不跳帧。
  const snapshots = targets.map(item => ({ ...item, before: item.el.getBoundingClientRect() }));
  stopFlipAnimations();
  isCompactLayout.value = nextCompact;
  await nextTick();
  if (token !== flipToken) return;
  for (const { el, scale, before } of snapshots) {
    if (!el.isConnected || typeof el.animate !== 'function' || !before.width || !before.height) continue;
    const after = el.getBoundingClientRect();
    if (!after.width || !after.height) continue;
    const dx = before.left - after.left;
    const dy = before.top - after.top;
    const sx = scale ? before.width / after.width : 1;
    const sy = scale ? before.height / after.height : 1;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(sx - 1) < 0.01 && Math.abs(sy - 1) < 0.01) continue;
    const from = scale
      ? `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0) scale(${sx.toFixed(4)}, ${sy.toFixed(4)})`
      : `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
    const animation = el.animate(
      [
        { transform: from, transformOrigin: 'top left' },
        { transform: 'translate3d(0, 0, 0) scale(1, 1)', transformOrigin: 'top left' }
      ],
      { duration: FLIP_DURATION_MS, easing: FLIP_EASING }
    );
    flipAnimations.add(animation);
    animation.onfinish = () => flipAnimations.delete(animation);
    animation.oncancel = () => flipAnimations.delete(animation);
  }
}

watch(cardEl, (card, _, onCleanup) => {
  if (!card) return;
  if (card.clientWidth > 0) isCompactLayout.value = card.clientWidth <= COMPACT_BREAKPOINT;
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(([entry]) => {
    const width = entry.contentRect.width;
    if (width > 0) void switchCompactLayout(width <= COMPACT_BREAKPOINT);
  });
  observer.observe(card);
  onCleanup(() => observer.disconnect());
});

onBeforeUnmount(() => {
  flipToken++;
  stopFlipAnimations();
});

function onOpen() {
  if (featured.value) emit('open', featured.value.book.id, coverEl.value);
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

// 未开始阅读的小说显示章节数，漫画 / PDF 才是页数；读起来之后一律用实际分页。
const countUnit = computed(() => (featured.value?.book?.type === 'manga' ? t('页') : t('章')));

// 上次阅读时间：当天只显示时刻，跨天显示日期
const clockText = computed(() => {
  const item = featured.value;
  if (!item || !item.progress?.updatedAt) return '';
  const date = new Date(item.progress.updatedAt);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) {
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

const progressLength = computed(() => progressRailWidth.value * progressPercent.value / 100);
const progressStrokeWidth = computed(() => Math.min(4, progressLength.value));
const progressWavePath = computed(() => {
  const radius = progressStrokeWidth.value / 2;
  const length = progressLength.value - 2 * radius;
  const start = `M ${radius} 10`;
  if (length <= 16) return `${start} h ${length}`;

  // 每段绘制完整波形，圆头与灰轨始终落在同一条中线上。
  const cycles = Math.max(1, Math.round(length / 32));
  const quarter = length / cycles / 4;
  const handle = quarter * 0.5;
  const amplitude = Math.min(2.5, (length - 16) / 6);
  const wave = ` c ${handle} 0 ${handle} ${-amplitude} ${quarter} ${-amplitude}`
    + ` s ${handle} ${amplitude} ${quarter} ${amplitude}`
    + ` s ${handle} ${amplitude} ${quarter} ${amplitude}`
    + ` s ${handle} ${-amplitude} ${quarter} ${-amplitude}`;
  return start + wave.repeat(cycles);
});
</script>

<style scoped>
.continue-card {
  position: relative;
  container: continue-reading / inline-size;
  display: flex;
  width: 100%;
  min-width: 0;
  min-height: 184px;
  padding: 0;
  border: 0;
  border-radius: 32px;
  overflow: hidden;
  text-align: left;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  box-shadow: var(--md-elevation-card-soft);
  transition: transform 280ms var(--md-ease-emphasized), box-shadow 280ms var(--md-ease-emphasized);
}
.content {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: clamp(64px, 17cqi, 96px) minmax(0, 1fr);
  grid-template-areas:
    "cover heading"
    "cover details"
    "cover progress";
  align-content: center;
  gap: 8px clamp(12px, 3cqi, 20px);
  width: 74%;
  min-width: 0;
  padding: 24px 16px 24px clamp(16px, 4cqi, 28px);
}
.cover-shell {
  grid-area: cover;
  align-self: center;
  display: grid;
  place-items: center;
  aspect-ratio: 3 / 4;
  overflow: hidden;
  border-radius: 12px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  transition: border-radius 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.cover-image { display: block; width: 100%; height: 100%; object-fit: cover; }
.cover-fallback { container-type: inline-size; display: grid; width: 100%; place-items: center; }
.cover-fallback :deep(.md3-icon) { width: clamp(28px, 42cqi, 44px); height: clamp(28px, 42cqi, 44px); font-size: clamp(28px, 42cqi, 44px); }
.book-heading { grid-area: heading; align-self: end; min-width: 0; }
.book-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  font-size: clamp(17px, 3.65cqi, 22px);
  font-weight: 700;
  letter-spacing: -.025em;
  line-height: 1.3;
  text-wrap: balance;
  overflow-wrap: anywhere;
}
.book-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  margin-top: 6px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}
.reading-details {
  grid-area: details;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 2px 8px;
  margin-top: 6px;
  font-variant-numeric: tabular-nums;
}
.detail-value { font-size: clamp(17px, 3.65cqi, 22px); font-weight: 700; line-height: 1; }
.detail-value small { margin-left: 2px; font-size: 12px; font-weight: 600; }
.detail-position { font-size: 12px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.progress-track { grid-area: progress; position: relative; display: block; height: 20px; color: var(--md-reading-progress); }
.progress-rail { position: absolute; inset: 0 12px 0 0; }
.progress-rest {
  position: absolute;
  top: 8px;
  left: min(100%, calc(var(--reading-progress) + var(--reading-progress-gap)));
  right: 0;
  height: 4px;
  border-radius: 999px;
  background: var(--md-outline-variant);
}
.progress-active {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: currentColor;
  stroke-linecap: round;
}
.progress-track::after { position: absolute; top: 7px; right: 0; width: 6px; height: 6px; border-radius: 50%; background: currentColor; content: ''; }
.action-panel { position: absolute; inset: 0 0 0 auto; width: 28%; }
.action-surface { position: absolute; inset: 0; width: 100%; height: 100%; fill: color-mix(in oklab, var(--md-primary-container) 54%, var(--md-surface-low)); }
:global(html[data-surface-material="frosted"]) .action-surface { fill: color-mix(in oklab, var(--md-primary-container) 56%, transparent); }
.action-content {
  position: absolute;
  inset: 0 8px 0 14px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 8px;
  transition: left 240ms cubic-bezier(0.22, 1, 0.36, 1);
}
.play { position: relative; display: grid; place-items: center; width: clamp(48px, 65%, 72px); aspect-ratio: 1; color: var(--md-on-primary); }
/* 避免 SVG filter: drop-shadow 在 Android WebView 长时间后台后离屏纹理被回收导致恢复首帧闪隐。 */
.play::before {
  position: absolute;
  inset: 6%;
  border-radius: 50%;
  box-shadow: 0 5px 10px color-mix(in oklab, var(--md-shadow-color-soft) 20%, transparent);
  pointer-events: none;
  content: '';
}
.play-shape { position: absolute; inset: 0; width: 100%; height: 100%; color: var(--md-primary); transition: transform 420ms var(--md-ease-spring); }
.play-icon {
  position: relative;
  width: 32px;
  height: 32px;
  font-size: 32px;
  transition:
    width 240ms cubic-bezier(0.22, 1, 0.36, 1),
    height 240ms cubic-bezier(0.22, 1, 0.36, 1),
    font-size 240ms cubic-bezier(0.22, 1, 0.36, 1),
    transform 420ms var(--md-ease-spring);
}
.action-label { color: var(--md-on-primary-container); font-size: 12px; font-weight: 650; text-align: center; }
@media (hover: hover) and (pointer: fine) {
  .continue-card:hover { box-shadow: var(--md-elevation-card-soft), var(--md-elevation-hover); }
  .continue-card:hover .play-shape { transform: rotate(12deg) scale(1.06); }
  .continue-card:hover .play-icon { transform: translateX(2px); }
}
.continue-card:active { transform: scale(.99); }
.continue-card:active .play-shape { transform: rotate(-8deg) scale(1.1, .92); }
@media (max-width: 599px) {
  .continue-card { border-radius: 28px; }
}
@media (min-width: 768px) {
  /* 同排书卡决定行高，特色卡随网格拉伸。 */
  .continue-card { min-height: 0; align-self: stretch; }
  .content { position: absolute; inset: 0 auto 0 0; }
}
.continue-card.is-compact .content {
  grid-template-columns: clamp(52px, 15cqi, 72px) minmax(0, 1fr);
  grid-template-areas:
    "cover heading"
    "details details"
    "progress progress";
  column-gap: 12px;
  row-gap: 8px;
  padding: 20px 16px;
}
.continue-card.is-compact .book-heading { align-self: center; }
.continue-card.is-compact .cover-shell { border-radius: 10px; }
.continue-card.is-compact .reading-details { margin-top: 4px; }
.continue-card.is-compact .action-content { left: 8px; }
.continue-card.is-compact .play-icon { width: 24px; height: 24px; font-size: 24px; }
@media (prefers-reduced-motion: reduce) {
  .continue-card, .cover-shell, .action-content, .play-shape, .play-icon { transition: none; }
  .continue-card:is(:hover, :active), .continue-card:is(:hover, :active) .play-shape, .continue-card:is(:hover, :active) .play-icon { transform: none; }
}
</style>
