import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { computed, defineComponent } from 'vue';
import DragOverlay from '../../src/components/DragOverlay.vue';
import DuplicateImportContent from '../../src/components/DuplicateImportContent.vue';
import ImportMenuContent from '../../src/components/ImportMenuContent.vue';
import ShelfDialogContent from '../../src/components/ShelfDialogContent.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import { toast } from '../../src/services/toast.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import {
  createDuplicateFixture,
  createShelfDialogFixture,
  type DuplicatePreset
} from '../fixtures/import.ts';

const DUPLICATE_PRESETS: Array<{ preset: DuplicatePreset; title: string; badge: string }> = [
  { preset: 'single', title: '单本重名', badge: 'single' },
  { preset: 'batch', title: '批量重名', badge: 'batch' },
  { preset: 'long-title', title: '超长无空格书名', badge: 'stress' }
];

const DuplicateComparisonView = defineComponent({
  name: 'DuplicateComparisonView',
  components: { DuplicateImportContent, StoryCard, StoryGrid },
  setup() {
    const { t } = useI18n();
    const cards = computed(() => DUPLICATE_PRESETS.map(item => ({
      ...item,
      pending: createDuplicateFixture(item.preset)
    })));
    const onResolve = (val?: boolean | string) => {
      toast.info(`resolve: ${String(val ?? 'skip')}`);
    };
    return { cards, onResolve, t };
  },
  template: `
    <StoryGrid min-width="320px">
      <StoryCard v-for="card in cards" :key="card.preset" :title="t(card.title)" :badge="card.badge">
        <DuplicateImportContent :pending="card.pending" desktop @resolve="onResolve" />
      </StoryCard>
    </StoryGrid>
  `
});

const ImportGuidesGridView = defineComponent({
  name: 'ImportGuidesGridView',
  components: { ImportMenuContent, ShelfDialogContent, StoryCard, StoryGrid },
  setup() {
    const { t } = useI18n();
    const folderReq = computed(() => createShelfDialogFixture('folder', t));
    const collectionReq = computed(() => createShelfDialogFixture('collection', t));
    const copyReq = computed(() => createShelfDialogFixture('copy', t));
    const onAction = (msg: string) => toast.info(msg);
    return { folderReq, collectionReq, copyReq, onAction, t };
  },
  template: `
    <StoryGrid min-width="320px">
      <StoryCard title="目录树预览" badge="folder">
        <ShelfDialogContent :request="folderReq" desktop @resolve="v => onAction('folder: ' + v)" />
      </StoryCard>
      <StoryCard title="多本建书库" badge="collection">
        <ShelfDialogContent :request="collectionReq" desktop @resolve="v => onAction('collection: ' + v)" />
      </StoryCard>
      <StoryCard title="复制到本机确认" badge="copy">
        <ShelfDialogContent :request="copyReq" desktop @resolve="v => onAction('copy: ' + v)" />
      </StoryCard>
      <StoryCard title="添加内容菜单" badge="menu">
        <ImportMenuContent
          desktop
          @pick-files="onAction('pick-files')"
          @pick-folder="onAction('pick-folder')"
          @create-collection="onAction('create-collection')"
        />
      </StoryCard>
    </StoryGrid>
  `
});

const meta: Meta = {
  title: 'Import/Dialogs & Drag Overlay',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const DuplicateComparison: Story = {
  render: () => ({ components: { DuplicateComparisonView }, template: '<DuplicateComparisonView />' })
};

export const ImportGuidesGrid: Story = {
  render: () => ({ components: { ImportGuidesGridView }, template: '<ImportGuidesGridView />' })
};

export const DragOverlayStage: Story = {
  parameters: {
    layout: 'fullscreen',
    docs: {
      story: {
        inline: false,
        iframeHeight: 520
      }
    }
  },
  render: () => ({
    components: { DragOverlay },
    template: `
      <div style="position:relative;min-height:460px;background:var(--md-surface);">
        <DragOverlay preview />
      </div>
    `
  })
};
