import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { defineComponent, ref } from 'vue';
import MdIcon from '../../src/components/MdIcon.vue';
import MdSegmentedControl from '../../src/components/MdSegmentedControl.vue';
import RemoteBrowser from '../../src/components/RemoteBrowser.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import { createOneDriveAdapterFixture, type OneDrivePreset } from '../fixtures/onedrive.ts';

const ONEDRIVE_CARDS: Array<{ preset: OneDrivePreset; title: string }> = [
  { preset: 'my-files', title: '我的文件（双空间 + 远端搜索）' },
  { preset: 'shared', title: '与我共享（跨盘共享项）' },
  { preset: 'empty', title: '空目录' },
  { preset: 'error', title: '目录读取失败' }
];

const OneDriveBrowserStatesView = defineComponent({
  name: 'OneDriveBrowserStates',
  components: { StoryCard, StoryGrid, RemoteBrowser },
  setup() {
    const items = ONEDRIVE_CARDS.map(item => ({
      ...item,
      adapter: createOneDriveAdapterFixture(item.preset)
    }));
    return { items };
  },
  template: `
    <StoryGrid min-width="380px">
      <StoryCard v-for="item in items" :key="item.preset" :title="item.title" :badge="item.preset">
        <RemoteBrowser :open="true" :adapter="item.adapter" :panel-id="'story-od-' + item.preset" />
      </StoryCard>
    </StoryGrid>
  `
});

const TabbedProvidersOverview = defineComponent({
  name: 'CloudProvidersTabbedOverview',
  components: { MdIcon, MdSegmentedControl, StoryCard },
  setup() {
    const { t } = useI18n();
    const active = ref<'webdav' | 'gdrive' | 'onedrive'>('onedrive');
    const options = [
      { value: 'webdav', label: 'WebDAV' },
      { value: 'gdrive', label: 'Google Drive' },
      { value: 'onedrive', label: 'OneDrive' }
    ];
    return { t, active, options };
  },
  template: `
    <div style="max-width:560px;">
      <StoryCard :title="t('云端与同步 · 三服务切换')" badge="tabbed">
        <div style="display:flex;flex-direction:column;gap:14px;">
          <div style="position:relative;">
            <MdSegmentedControl
              :model-value="active"
              :options="options"
              tab-id-prefix="story-sync-provider"
              aria-label="云端服务"
              @update:model-value="active = $event"
            />
            <div style="position:absolute;inset:3px;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));pointer-events:none;z-index:3;" aria-hidden="true">
              <span style="position:relative;"><i style="position:absolute;top:7px;inset-inline-end:10px;width:6px;height:6px;border-radius:50%;background:var(--md-primary);"></i></span>
              <span style="position:relative;"></span>
              <span style="position:relative;"><i style="position:absolute;top:7px;inset-inline-end:10px;width:6px;height:6px;border-radius:50%;background:var(--md-primary);"></i></span>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:10px;padding:14px 16px;border-radius:18px;background:var(--md-surface-container);">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
              <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                <strong style="font-size:13px;color:var(--md-on-surface);">reader@outlook.com</strong>
                <span style="padding:2px 8px;border-radius:999px;background:var(--md-secondary-container);color:var(--md-on-secondary-container);font-size:10.5px;font-weight:600;">{{ t('个人版') }}</span>
              </div>
              <span style="font-size:11px;color:var(--md-on-surface-variant);">approot</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;border-radius:14px;background:color-mix(in oklab, var(--md-error-container) 35%, transparent);color:var(--md-on-surface);font-size:12px;">
              <span>{{ t('开启同步需要补充 OneDrive 应用空间权限，请重新授权') }}</span>
              <button type="button" class="md-tonal-button" style="min-height:32px;padding:0 12px;font-size:12px;">{{ t('补充应用空间权限') }}</button>
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:8px;padding:14px 16px;border-radius:18px;background:var(--md-surface-container);">
            <div style="display:flex;align-items:center;gap:8px;">
              <strong style="font-size:13px;color:var(--md-on-surface);">member@contoso.com</strong>
              <span style="padding:2px 8px;border-radius:999px;background:var(--md-secondary-container);color:var(--md-on-secondary-container);font-size:10.5px;font-weight:600;">{{ t('工作或学校') }}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:14px;background:color-mix(in oklab, var(--md-secondary-container) 55%, transparent);color:var(--md-on-secondary-container);font-size:12px;">
              <MdIcon name="info" :size="16" />
              <span>{{ t('工作/学校账号不支持独立应用空间同步，请改用个人版 OneDrive、Google Drive 或 WebDAV') }}</span>
            </div>
          </div>
        </div>
      </StoryCard>
    </div>
  `
});

const meta: Meta = {
  title: 'WebDAV/OneDrive & Tabbed Sync',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const BrowserStatesGrid: Story = {
  render: () => ({ components: { OneDriveBrowserStatesView }, template: '<OneDriveBrowserStatesView />' })
};

export const TabbedCloudProviders: Story = {
  render: () => ({ components: { TabbedProvidersOverview }, template: '<TabbedProvidersOverview />' })
};
