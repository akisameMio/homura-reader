import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { defineComponent } from 'vue';
import EmptyShelf from '../../src/components/EmptyShelf.vue';
import M3Shape from '../../src/components/M3Shape.vue';
import MdIcon from '../../src/components/MdIcon.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import { toast } from '../../src/services/toast.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';

const EmptyStatesGallery = defineComponent({
  name: 'EmptyStatesGallery',
  components: { EmptyShelf, M3Shape, MdIcon, StoryCard, StoryGrid },
  setup() {
    const { t } = useI18n();
    const notify = (msg: string) => toast.info(msg);
    return { t, notify };
  },
  template: `
    <div style="display:flex;flex-direction:column;gap:16px;">
      <StoryCard title="空书架引导" badge="EmptyShelf.vue" flush>
        <EmptyShelf
          @pick-files="notify('pick-files')"
          @pick-folder="notify('pick-folder')"
        />
      </StoryCard>
      <StoryGrid min-width="260px">
        <StoryCard title="空统计页" badge="stats">
          <div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:24px 12px;">
            <span style="position:relative;display:grid;place-items:center;width:72px;height:72px;">
              <M3Shape name="soft-burst" :size="72" tone="primary" />
              <MdIcon name="bar_chart" :size="28" style="position:relative;color:var(--md-on-primary-container);" />
            </span>
            <strong style="font-size:15px;color:var(--md-on-surface);">{{ t('还没有阅读数据') }}</strong>
            <p style="margin:0;font-size:12px;color:var(--md-on-surface-variant);">{{ t('导入漫画或轻小说后，这里会呈现你的阅读足迹。') }}</p>
            <button type="button" class="md-filled-button" @click="notify('go shelf')">{{ t('前往书架') }}</button>
          </div>
        </StoryCard>
        <StoryCard title="无书签空态" badge="bookmarks">
          <div style="display:flex;flex-direction:column;align-items:center;text-align:center;gap:10px;padding:24px 12px;">
            <span style="position:relative;display:grid;place-items:center;width:72px;height:72px;">
              <M3Shape name="clover-4" :size="72" tone="secondary" />
              <MdIcon name="bookmark" :size="26" style="position:relative;color:var(--md-on-secondary-container);" />
            </span>
            <strong style="font-size:15px;color:var(--md-on-surface);">{{ t('还没有书签') }}</strong>
            <p style="margin:0;font-size:12px;color:var(--md-on-surface-variant);">{{ t('点击阅读页右上角的书签图标即可添加') }}</p>
          </div>
        </StoryCard>
        <StoryCard title="搜索与筛选无结果" badge="search">
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:var(--md-surface-container);">
              <MdIcon name="search" :size="20" />
              <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('没有找到匹配的作品') }}</strong>
              <button type="button" class="md-text-button" style="margin-left:auto;" @click="notify('reset filter')">{{ t('重置筛选') }}</button>
            </div>
            <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:var(--md-surface-container);">
              <MdIcon name="bookmark" :size="20" />
              <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('没有找到匹配的书签') }}</strong>
            </div>
            <div style="display:flex;align-items:center;gap:10px;padding:12px 14px;border-radius:14px;background:var(--md-surface-container);">
              <MdIcon name="text_fields" :size="20" />
              <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('没有找到匹配的字体') }}</strong>
            </div>
          </div>
        </StoryCard>
      </StoryGrid>
    </div>
  `
});

const meta: Meta = {
  title: 'States/Empty States',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const AllEmptyStatesGrid: Story = {
  render: () => ({ components: { EmptyStatesGallery }, template: '<EmptyStatesGallery />' })
};
