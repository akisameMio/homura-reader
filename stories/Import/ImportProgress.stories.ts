import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { computed, defineComponent, reactive } from 'vue';
import ImportProgressPanel from '../../src/components/ImportProgressPanel.vue';
import ImportStatusBar from '../../src/components/ImportStatusBar.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import {
  createImportProgressFixture,
  createImportStatusBarFixture,
  type ImportProgressPreset,
  type ImportStatusBarPreset
} from '../fixtures/import.ts';

const PROGRESS_PRESETS: Array<{ preset: ImportProgressPreset; title: string; badge: string }> = [
  { preset: 'running', title: '导入中', badge: 'running' },
  { preset: 'retrying', title: '原地重试中', badge: 'retrying' },
  { preset: 'done-ok', title: '全部成功', badge: 'done' },
  { preset: 'done-skipped', title: '含跳过项', badge: 'skipped' },
  { preset: 'done-partial', title: '部分失败', badge: 'partial' },
  { preset: 'done-failed', title: '全部失败', badge: 'failed' },
  { preset: 'cancelled', title: '已停止', badge: 'cancelled' },
  { preset: 'extreme-long-names', title: '极长文件名与千本计数', badge: 'stress' }
];

const BAR_PRESETS: Array<{ preset: ImportStatusBarPreset; title: string; badge: string }> = [
  { preset: 'running', title: '导入中', badge: 'running' },
  { preset: 'retry', title: '有失败可重试', badge: 'retry' },
  { preset: 'cancelled', title: '已停止', badge: 'cancelled' },
  { preset: 'long-name', title: '超长文件名溢出压测', badge: 'stress' }
];

interface PlaygroundArgs {
  status: 'running' | 'done' | 'cancelled';
  total: number;
  done: number;
  saved: number;
  skipped: number;
  failed: number;
  currentName: string;
  phase: 'read' | 'parse' | 'cover' | 'save';
  etaLabel: string;
  cancelRequested: boolean;
  desktop: boolean;
}

const AllStatesGridView = defineComponent({
  name: 'ImportProgressAllStates',
  components: { ImportProgressPanel, StoryCard, StoryGrid },
  setup() {
    const { t } = useI18n();
    const cards = computed(() => PROGRESS_PRESETS.map(item => ({
      ...item,
      source: reactive(createImportProgressFixture(item.preset, t))
    })));
    return { cards, t };
  },
  template: `
    <StoryGrid min-width="340px">
      <StoryCard v-for="card in cards" :key="card.preset" :title="t(card.title)" :badge="card.badge">
        <ImportProgressPanel :source="card.source" desktop />
      </StoryCard>
    </StoryGrid>
  `
});

const StatusBarGalleryView = defineComponent({
  name: 'ImportStatusBarGallery',
  components: { ImportStatusBar, StoryCard },
  setup() {
    const { t } = useI18n();
    const bars = computed(() => BAR_PRESETS.map(item => ({
      ...item,
      source: reactive(createImportStatusBarFixture(item.preset, t))
    })));
    return { bars, t };
  },
  template: `
    <div style="display:flex;flex-direction:column;gap:14px;max-width:760px;">
      <StoryCard v-for="bar in bars" :key="bar.preset" :title="t(bar.title)" :badge="bar.badge" flush>
        <ImportStatusBar :source="bar.source" />
      </StoryCard>
    </div>
  `
});

const meta: Meta<PlaygroundArgs> = {
  title: 'Import/Progress & Status Bar',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj<PlaygroundArgs>;

export const AllStatesGrid: Story = {
  render: () => ({ components: { AllStatesGridView }, template: '<AllStatesGridView />' })
};

export const StatusBarGallery: Story = {
  render: () => ({ components: { StatusBarGalleryView }, template: '<StatusBarGalleryView />' })
};

export const Playground: Story = {
  args: {
    status: 'running',
    total: 12,
    done: 5,
    saved: 4,
    skipped: 1,
    failed: 0,
    currentName: '孤独摇滚！ 第06卷.pdf',
    phase: 'parse',
    etaLabel: '约 6 秒',
    cancelRequested: false,
    desktop: true
  },
  argTypes: {
    status: { control: 'select', options: ['running', 'done', 'cancelled'] },
    phase: { control: 'select', options: ['read', 'parse', 'cover', 'save'] },
    total: { control: { type: 'number', min: 1, max: 2000 } },
    done: { control: { type: 'number', min: 0, max: 2000 } },
    saved: { control: { type: 'number', min: 0, max: 2000 } },
    skipped: { control: { type: 'number', min: 0, max: 2000 } },
    failed: { control: { type: 'number', min: 0, max: 50 } },
    cancelRequested: { control: 'boolean' },
    desktop: { control: 'boolean' }
  },
  render: args => ({
    components: { ImportProgressPanel, StoryCard },
    setup() {
      const { t } = useI18n();
      const source = computed(() => {
        const base = createImportProgressFixture(args.status === 'done' ? 'done-ok' : args.status, t);
        const safeTotal = Math.max(1, args.total);
        const safeDone = Math.max(0, Math.min(safeTotal, args.done));
        const failures = Array.from({ length: Math.max(0, Math.min(10, args.failed)) }, (_, idx) => ({
          name: `失败样本_${idx + 1}.epub`,
          reason: '无法读取这个文件',
          kind: 'read'
        }));
        return {
          ...base,
          status: args.status,
          isRunning: args.status === 'running',
          total: safeTotal,
          done: safeDone,
          saved: args.saved,
          skipped: args.skipped,
          failed: failures.length,
          failures,
          hasFailures: failures.length > 0,
          canRetry: failures.length > 0 && args.status !== 'running',
          percent: Math.round((safeDone / safeTotal) * 100),
          bytesDone: Math.round((base.bytesTotal * safeDone) / safeTotal),
          currentName: args.currentName,
          phase: args.phase,
          etaLabel: args.status === 'running' ? args.etaLabel : '',
          cancelRequested: args.cancelRequested
        };
      });
      return { args, source };
    },
    template: `
      <div style="max-width:440px;">
        <StoryCard title="ImportProgressPanel" :badge="args.status">
          <ImportProgressPanel :source="source" :desktop="args.desktop" />
        </StoryCard>
      </div>
    `
  })
};
