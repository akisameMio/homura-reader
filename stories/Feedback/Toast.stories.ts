import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { defineComponent, onBeforeUnmount } from 'vue';
import ToastViewport from '../../src/components/ToastViewport.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import { toast } from '../../src/services/toast.ts';
import type { ToastAccent, ToastRecord, ToastTone } from '../../src/stores/toast.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';

const STATIC_SAMPLES: Array<{
  key: string;
  label: string;
  record: ToastRecord;
}> = [
  {
    key: 'info',
    label: 'Info / Surface',
    record: { id: 'sb-s-info', tone: 'info', accent: 'surface', title: '这是一条普通信息提示', description: '', duration: 0, dismissible: true, showClose: false, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'success',
    label: 'Success / Surface',
    record: { id: 'sb-s-success', tone: 'success', accent: 'surface', title: '操作已完成', description: '', duration: 0, dismissible: true, showClose: false, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'primary',
    label: 'Success / Primary Accent',
    record: { id: 'sb-s-primary', tone: 'success', accent: 'primary', title: '今日阅读目标已达成 · 连续 7 天', description: '', duration: 0, dismissible: true, showClose: false, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'warning',
    label: 'Warning',
    record: { id: 'sb-s-warning', tone: 'warning', accent: 'surface', title: '网络连接不稳定，请稍后重试', description: '', duration: 0, dismissible: true, showClose: false, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'error',
    label: 'Error',
    record: { id: 'sb-s-error', tone: 'error', accent: 'surface', title: '本地元数据保存失败', description: '', duration: 0, dismissible: true, showClose: true, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'loading',
    label: 'Loading',
    record: { id: 'sb-s-loading', tone: 'loading', accent: 'surface', title: '正在同步演示任务…', description: '', duration: 0, dismissible: false, showClose: false, action: null, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'action',
    label: 'Action + Close',
    record: { id: 'sb-s-action', tone: 'error', accent: 'surface', title: '后台同步失败', description: '', duration: 0, dismissible: true, showClose: true, action: { label: '重试', onClick: () => {} }, createdAt: 0, updatedAt: 0, version: 1 }
  },
  {
    key: 'overflow',
    label: 'Long Text Stress',
    record: {
      id: 'sb-s-overflow',
      tone: 'warning',
      accent: 'surface',
      title: '超长文件名同步失败：とても長いタイトルのライトノベル第001巻_Special_Collector_Edition_Without_Spaces.epub',
      description: '请检查远端 WebDAV 目录权限、HTTP Range 支持以及自定义 TLS 证书有效期后再试一次。',
      duration: 0,
      dismissible: true,
      showClose: true,
      action: { label: '重试', onClick: () => {} },
      createdAt: 0,
      updatedAt: 0,
      version: 1
    }
  }
];

const AllTonesView = defineComponent({
  name: 'ToastAllTonesContactSheet',
  components: { StoryCard, StoryGrid, ToastViewport },
  setup() {
    return { samples: STATIC_SAMPLES };
  },
  template: `
    <StoryGrid min-width="320px">
      <StoryCard v-for="sample in samples" :key="sample.key" :title="sample.label" :badge="sample.record.tone">
        <ToastViewport :preview-items="[sample.record]" inline />
      </StoryCard>
    </StoryGrid>
  `
});

interface ToastPlaygroundArgs {
  tone: ToastTone;
  accent: ToastAccent;
  title: string;
  description: string;
  showAction: boolean;
  actionLabel: string;
  duration: number;
}

const meta: Meta<ToastPlaygroundArgs> = {
  title: 'Feedback/Toast',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj<ToastPlaygroundArgs>;

export const AllTonesContactSheet: Story = {
  render: () => ({ components: { AllTonesView }, template: '<AllTonesView />' })
};

export const InteractivePlayground: Story = {
  args: {
    tone: 'info',
    accent: 'surface',
    title: '这是一条全局 Toast 提示',
    description: '',
    showAction: false,
    actionLabel: '重试',
    duration: 4000
  },
  argTypes: {
    tone: { control: 'select', options: ['info', 'success', 'warning', 'error', 'loading'] },
    accent: { control: 'select', options: ['surface', 'primary'] },
    duration: { control: { type: 'number', min: 0, max: 15000, step: 500 } },
    showAction: { control: 'boolean' }
  },
  render: args => ({
    setup() {
      const { t } = useI18n();
      const trigger = () => {
        toast.show({
          id: 'sb-toast-playground',
          tone: args.tone,
          accent: args.accent,
          title: args.title,
          description: args.description || undefined,
          duration: args.duration,
          action: args.showAction
            ? {
                label: args.actionLabel || t('重试'),
                onClick: () => { toast.success(t('操作已完成')); }
              }
            : null
        });
      };
      const clearAll = () => toast.dismissAll();
      onBeforeUnmount(() => toast.dismissAll());
      return { trigger, clearAll };
    },
    template: `
      <div style="display:flex;flex-wrap:wrap;gap:10px;padding:12px 0;">
        <button type="button" class="md-filled-button" @click="trigger">弹出 Toast</button>
        <button type="button" class="md-tonal-button" @click="clearAll">清空全部</button>
      </div>
    `
  })
};

export const LoadingToSuccessFlow: Story = {
  render: () => ({
    setup() {
      const start = () => {
        toast.loading('正在同步演示任务…', { id: 'sb-flow-ok' });
        window.setTimeout(() => {
          toast.update('sb-flow-ok', { tone: 'success', title: '演示任务已完成' });
        }, 700);
      };
      onBeforeUnmount(() => toast.dismissAll());
      return { start, clear: () => toast.dismissAll() };
    },
    template: `
      <div style="display:flex;gap:10px;">
        <button type="button" class="md-filled-button" @click="start">触发加载 → 成功</button>
        <button type="button" class="md-tonal-button" @click="clear">清空</button>
      </div>
    `
  }),
  play: async ({ canvasElement }) => {
    toast.dismissAll();
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '触发加载 → 成功' }));
    await waitFor(() => {
      expect(document.body.textContent).toContain('正在同步演示任务…');
    });
    await waitFor(() => {
      expect(document.body.textContent).toContain('演示任务已完成');
    }, { timeout: 2500 });
  }
};

export const LoadingToErrorFlow: Story = {
  render: () => ({
    setup() {
      const start = () => {
        toast.loading('正在同步演示任务…', { id: 'sb-flow-err' });
        window.setTimeout(() => {
          toast.update('sb-flow-err', { tone: 'error', title: '演示任务失败' });
        }, 700);
      };
      onBeforeUnmount(() => toast.dismissAll());
      return { start, clear: () => toast.dismissAll() };
    },
    template: `
      <div style="display:flex;gap:10px;">
        <button type="button" class="md-filled-button" @click="start">触发加载 → 失败</button>
        <button type="button" class="md-tonal-button" @click="clear">清空</button>
      </div>
    `
  }),
  play: async ({ canvasElement }) => {
    toast.dismissAll();
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '触发加载 → 失败' }));
    await waitFor(() => {
      expect(document.body.textContent).toContain('演示任务失败');
    }, { timeout: 2500 });
  }
};

export const StackOfThree: Story = {
  render: () => ({
    setup() {
      const pushFour = () => {
        toast.dismissAll();
        toast.info('第 1 条（会被第 4 条挤出）', { duration: 10000 });
        toast.warning('第 2 条：网络连接不稳定', { duration: 10000 });
        toast.success('第 3 条：操作已完成', { duration: 10000 });
        toast.error('第 4 条：保留最新 3 条', { duration: 10000 });
      };
      onBeforeUnmount(() => toast.dismissAll());
      return { pushFour, clear: () => toast.dismissAll() };
    },
    template: `
      <div style="display:flex;gap:10px;">
        <button type="button" class="md-filled-button" @click="pushFour">连弹 4 条验证上限</button>
        <button type="button" class="md-tonal-button" @click="clear">清空</button>
      </div>
    `
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '连弹 4 条验证上限' }));
    await waitFor(() => {
      const nodes = document.body.querySelectorAll('.md-toast-viewport .md-toast');
      expect(nodes.length).toBeLessThanOrEqual(3);
      expect(document.body.textContent).toContain('第 4 条：保留最新 3 条');
    });
  }
};
