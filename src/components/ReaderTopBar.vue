<template>
  <!-- 阅读器顶栏：通栏书眉，左导航胶囊 / 中书眉与章节 / 右排版与收藏胶囊 -->
  <header class="md-reader-topbar" :aria-label="t('阅读器工具栏')">
    <div class="md-reader-topbar-side">
      <div class="md-reader-topbar-group">
        <MdIconButton
          type="button"
          @click="emit('back')"
          class="md-icon-button"
          :title="t('返回书架 (Esc)')"
          :aria-label="t('返回书架')"
        >
          <MdIcon name="arrow_back" />
        </MdIconButton>
        <MdIconButton
          type="button"
          @click="ui.openToc()"
          class="md-icon-button"
          :title="t('目录')"
          :aria-label="t('目录')"
          aria-haspopup="dialog"
          aria-controls="reader-toc-drawer"
          :aria-expanded="ui.tocOpen"
        >
          <MdIcon name="toc" />
        </MdIconButton>
      </div>
    </div>

    <div class="md-reader-topbar-heading">
      <p class="md-reader-topbar-title" :title="bookTitle">{{ bookTitle }}</p>
      <p v-if="currentChapterTitle" class="md-reader-topbar-chapter" :title="currentChapterTitle">{{ currentChapterTitle }}</p>
    </div>

    <div class="md-reader-topbar-side is-end">
      <div class="md-reader-topbar-group">
        <!-- 可重排的正文用 Aa 开字体浮层；漫画 / PDF 没有字体可换，用齿轮开显示设置 -->
        <MdIconButton
          v-if="isReflowable"
          type="button"
          class="md-reader-type-button md-icon-button"
          :class="{ 'is-active': ui.fontMenuOpen }"
          :title="t('字体')"
          :aria-label="t('字体')"
          aria-haspopup="dialog"
          aria-controls="reader-font-menu"
          :aria-expanded="ui.fontMenuOpen"
          @click="ui.toggleFontMenu()"
        >
          <svg
            class="md-reader-type-glyph"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="1.85"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
          >
            <path d="M2.7 18.2 7.35 5.8h.6l4.65 12.4" />
            <path d="M4.55 13.75h6.8" />
            <circle cx="17.15" cy="14.25" r="3.35" />
            <path d="M20.5 10.9v7.3" />
          </svg>
        </MdIconButton>
        <MdIconButton
          type="button"
          class="md-icon-button"
          :class="{ 'is-active': ui.settingsOpen }"
          :title="isReflowable ? t('排版与外观') : t('阅读设置')"
          :aria-label="isReflowable ? t('排版与外观') : t('阅读设置')"
          aria-haspopup="dialog"
          aria-controls="reader-settings-drawer"
          :aria-expanded="ui.settingsOpen"
          @click="ui.openSettings()"
        >
          <MdIcon name="settings" />
        </MdIconButton>
        <MdIconButton
          type="button"
          class="md-icon-button"
          :class="{ 'is-favorite': isFavorite }"
          :title="isFavorite ? t('取消收藏') : t('收藏本书')"
          :aria-label="isFavorite ? t('取消收藏') : t('收藏本书')"
          :aria-pressed="isFavorite"
          :disabled="favoriteBusy || (!!reader.currentBook?.remote && !reader.currentBook?.remoteShelf)"
          @click="toggleFavorite"
        >
          <MdIcon name="star" :filled="isFavorite" />
        </MdIconButton>
        <!-- 全屏切换：默认仅 Windows 桌面显示，移动端窗口本身即全屏，不占位 -->
        <MdIconButton
          v-if="settings.showFullscreenButton"
          type="button"
          preserve-user-activation
          @click="ui.toggleFullscreen()"
          class="md-icon-button is-desktop-only"
          :title="ui.fullscreen ? t('退出全屏 (F)') : t('全屏 (F)')"
          :aria-label="ui.fullscreen ? t('退出全屏 (F)') : t('全屏 (F)')"
          :aria-pressed="ui.fullscreen"
        >
          <MdIcon :name="ui.fullscreen ? 'fullscreen_exit' : 'fullscreen'" />
        </MdIconButton>
      </div>
    </div>

    <Transition
      enter-active-class="md-fade-enter-active"
      enter-from-class="opacity-0"
      enter-to-class="opacity-100"
      leave-active-class="md-fade-leave-active"
      leave-from-class="opacity-100"
      leave-to-class="opacity-0"
    >
      <p v-if="favoriteError" role="alert" class="md-reader-alert">{{ favoriteError }}</p>
    </Transition>
  </header>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useUiStore } from '../stores/ui.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();

const reader = useReaderStore();
const shelf = useShelfStore();
const settings = useSettingsStore();
const ui = useUiStore();
const emit = defineEmits(['back']);

const favoriteBusy = ref(false);
const favoriteError = ref('');
const isFavorite = computed(() => !!((shelf.library).find(book => book.id === reader.currentBook?.id))?.favorite);
// 漫画与 PDF 的页面是位图，没有字体 / 行距可调
const isReflowable = computed(() => reader.currentBook?.type !== 'manga');
const bookTitle = computed(() => reader.currentBook?.title || '');
const currentChapterTitle = computed(() => {
  if (reader.currentBook?.type === 'manga') return '';
  const page = reader.activePages[reader.currentIndex];
  const explicit = String(page?.chapterTitle || '').trim();
  if (explicit && explicit !== bookTitle.value) return explicit;
  const chapters = reader.currentBook?.chapters;
  const chapterIndex = page?.chapterIndex;
  if (chapters && Number.isInteger(chapterIndex)) {
    const title = String(chapters[chapterIndex as number]?.title || '').trim();
    if (title && title !== bookTitle.value) return title;
  }
  return '';
});
watch(() => reader.currentBook?.id, () => {
  favoriteError.value = '';
  ui.closeFontMenu();
});

async function toggleFavorite() {
  const id = reader.currentBook?.id;
  if (!id || favoriteBusy.value) return;
  favoriteBusy.value = true;
  favoriteError.value = '';
  try {
    await shelf.toggleFavorite(id);
  } catch (err) {
    if (reader.currentBook?.id === id) favoriteError.value = (err as Error).message || t('收藏保存失败，请重试');
    console.warn('[HOMURA] 收藏保存失败', err);
  } finally {
    favoriteBusy.value = false;
  }
}
</script>
