import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { computed } from 'vue';
import MdIcon from '../../src/components/MdIcon.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';

const RING_LEN = 2 * Math.PI * 18;

interface IslandArgs {
  percent: number;
  failedCount: number;
}

const meta: Meta<IslandArgs> = {
  title: 'Chrome/Desktop Island',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj<IslandArgs>;

export const MorphGallery: Story = {
  args: {
    percent: 58,
    failedCount: 2
  },
  argTypes: {
    percent: { control: { type: 'range', min: 0, max: 100, step: 1 } },
    failedCount: { control: { type: 'number', min: 1, max: 99 } }
  },
  render: args => ({
    components: { MdIcon, StoryCard, StoryGrid },
    setup() {
      const { t } = useI18n();
      const clamped = computed(() => Math.max(0, Math.min(100, args.percent)));
      const done = computed(() => Math.max(0, Math.round((clamped.value / 100) * 6)));
      const offset = computed(() => RING_LEN * (1 - clamped.value / 100));
      return { t, args, clamped, done, offset, RING_LEN };
    },
    template: `
      <StoryGrid min-width="200px">
        <StoryCard :title="t('默认导入胶囊')" badge="idle">
          <div style="display:grid;place-items:center;padding:18px 0;">
            <span style="display:inline-flex;align-items:center;gap:8px;height:48px;padding:0 20px;border-radius:999px;background:var(--md-primary);color:var(--md-on-primary);font-size:14px;font-weight:600;box-shadow:0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color) 42%, transparent);">
              <MdIcon name="upload_file" filled :size="18" />
              <span>{{ t('导入') }}</span>
            </span>
          </div>
        </StoryCard>
        <StoryCard :title="t('进度圆环')" :badge="clamped + '%'">
          <div style="display:grid;place-items:center;padding:18px 0;">
            <span style="position:relative;display:grid;place-items:center;width:48px;height:48px;border-radius:50%;background:var(--md-primary-container);color:var(--md-on-primary-container);font-weight:700;font-size:14px;">
              <svg viewBox="0 0 44 44" style="position:absolute;inset:0;width:100%;height:100%;transform:rotate(-90deg);" aria-hidden="true">
                <circle cx="22" cy="22" r="18" fill="none" stroke="color-mix(in oklab, var(--md-outline-variant) 55%, transparent)" stroke-width="3.5" />
                <circle cx="22" cy="22" r="18" fill="none" stroke="var(--md-primary)" stroke-width="3.5" stroke-linecap="round" :stroke-dasharray="RING_LEN" :stroke-dashoffset="offset" />
              </svg>
              <b>{{ done }}</b>
            </span>
          </div>
        </StoryCard>
        <StoryCard :title="t('导入完成')" badge="done">
          <div style="display:grid;place-items:center;padding:18px 0;">
            <span style="display:inline-flex;align-items:center;gap:8px;height:48px;padding:0 20px;border-radius:999px;background:var(--md-primary-container);color:var(--md-on-primary-container);font-size:14px;font-weight:600;">
              <MdIcon name="check" :size="18" />
              <span>{{ t('完成') }}</span>
            </span>
          </div>
        </StoryCard>
        <StoryCard :title="t('存在失败项')" badge="failed">
          <div style="display:grid;place-items:center;padding:18px 0;">
            <span style="display:inline-flex;align-items:center;gap:8px;height:48px;padding:0 20px;border-radius:999px;background:var(--md-error-container);color:var(--md-on-error-container);font-size:14px;font-weight:600;">
              <MdIcon name="warning" :size="18" />
              <span>{{ t('失败 {0}', { 0: args.failedCount }) }}</span>
            </span>
          </div>
        </StoryCard>
        <StoryCard :title="t('更新就绪 / 检查中')" badge="update">
          <div style="display:flex;justify-content:center;gap:14px;padding:18px 0;">
            <span style="display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--md-primary-container);color:var(--md-on-primary-container);">
              <MdIcon name="check" :size="18" />
            </span>
            <span style="position:relative;display:grid;place-items:center;width:44px;height:44px;border-radius:50%;background:var(--md-surface-container);color:var(--md-on-surface);border:1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);">
              <MdIcon name="update" :size="18" />
              <i style="position:absolute;top:7px;right:7px;width:8px;height:8px;border-radius:50%;background:var(--md-primary);"></i>
            </span>
          </div>
        </StoryCard>
      </StoryGrid>
    `
  })
};
