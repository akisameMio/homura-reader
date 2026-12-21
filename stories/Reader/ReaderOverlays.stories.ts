import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { onBeforeUnmount, onMounted } from 'vue';
import ReaderImagePreview from '../../src/components/ReaderImagePreview.vue';
import ReaderLoadingPage from '../../src/components/ReaderLoadingPage.vue';
import { useUiStore } from '../../src/stores/ui.ts';
import { MOCK_COVER_DATA_URL, MOCK_ILLUSTRATION_DATA_URL } from '../fixtures/media.ts';

const meta: Meta = {
  title: 'Reader/Loading & Image Lightbox',
  tags: ['autodocs'],
  parameters: {
    layout: 'fullscreen',
    docs: {
      story: {
        inline: false,
        iframeHeight: 520
      }
    }
  }
};

export default meta;
type Story = StoryObj;

export const LoadingWithCover: Story = {
  render: () => ({
    components: { ReaderLoadingPage },
    setup() {
      return { cover: MOCK_COVER_DATA_URL };
    },
    template: `
      <div style="position:relative;min-height:520px;">
        <ReaderLoadingPage visible phase="loading" title="mono - 話066-070" :cover="cover" />
      </div>
    `
  })
};

export const LoadingPlain: Story = {
  render: () => ({
    components: { ReaderLoadingPage },
    template: `
      <div style="position:relative;min-height:520px;">
        <ReaderLoadingPage visible phase="loading" title="葬送的芙莉莲 第12卷" />
      </div>
    `
  })
};

export const ErrorWithRelink: Story = {
  render: () => ({
    components: { ReaderLoadingPage },
    template: `
      <div style="position:relative;min-height:520px;">
        <ReaderLoadingPage
          visible
          phase="error"
          title="摇曳露营 第14卷"
          can-relink
          message="原文件已移动或权限失效，可重新定位文件后继续阅读。"
        />
      </div>
    `
  })
};

export const ErrorPlain: Story = {
  render: () => ({
    components: { ReaderLoadingPage },
    template: `
      <div style="position:relative;min-height:520px;">
        <ReaderLoadingPage
          visible
          phase="error"
          title="损坏样本_01.epub"
          message="无法加载这本书，请重试。"
        />
      </div>
    `
  })
};

export const ImagePreviewLightbox: Story = {
  render: () => ({
    components: { ReaderImagePreview },
    setup() {
      const ui = useUiStore();
      const openLightbox = () => {
        ui.openImagePreview({
          src: MOCK_ILLUSTRATION_DATA_URL,
          alt: 'HOMURA Illustration Preview',
          sourceEl: null,
          naturalWidth: 1200,
          naturalHeight: 1680
        });
      };
      onMounted(openLightbox);
      onBeforeUnmount(() => ui.closeImagePreview());
      return { openLightbox };
    },
    template: `
      <div style="padding:24px;">
        <button type="button" class="md-filled-button" @click="openLightbox">重新打开插图灯箱</button>
        <ReaderImagePreview />
      </div>
    `
  })
};
