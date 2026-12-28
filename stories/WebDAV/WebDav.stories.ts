import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { defineComponent } from 'vue';
import MdIcon from '../../src/components/MdIcon.vue';
import RemoteBrowser from '../../src/components/RemoteBrowser.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import { createWebDavAdapterFixture, type WebDavPreset } from '../fixtures/webdav.ts';

const DAV_CARDS: Array<{ preset: WebDavPreset; title: string }> = [
  { preset: 'loading', title: '读取目录中' },
  { preset: 'list', title: '文件列表（12 项分页 + 超长名）' },
  { preset: 'empty', title: '空目录' },
  { preset: 'error', title: '目录读取失败' }
];

const BrowserStatesView = defineComponent({
  name: 'RemoteBrowserStates',
  components: { StoryCard, StoryGrid, RemoteBrowser },
  setup() {
    const items = DAV_CARDS.map(item => ({
      ...item,
      adapter: createWebDavAdapterFixture(item.preset)
    }));
    return { items };
  },
  template: `
    <StoryGrid min-width="380px">
      <StoryCard v-for="item in items" :key="item.preset" :title="item.title" :badge="item.preset">
        <RemoteBrowser :open="true" :adapter="item.adapter" :panel-id="'story-dav-' + item.preset" />
      </StoryCard>
    </StoryGrid>
  `
});

const ConnectionOverviewView = defineComponent({
  name: 'WebDavConnectionOverview',
  components: { MdIcon, StoryCard },
  setup() {
    const { t } = useI18n();
    return { t };
  },
  template: `
    <div style="max-width:540px;">
      <StoryCard :title="t('连接与同步状态总览')" badge="status">
        <div style="display:flex;flex-direction:column;gap:10px;">
          <div style="border-radius:16px;background:var(--md-surface-container);overflow:hidden;">
            <div style="display:flex;align-items:center;gap:12px;padding:12px 14px;">
              <span style="width:9px;height:9px;border-radius:50%;background:var(--md-primary);"></span>
              <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
                <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('已连接') }}</strong>
                <span style="font-size:12px;color:var(--md-on-surface-variant);">https://dav.example.com/homura/</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-top:1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);">
              <span style="width:9px;height:9px;border-radius:50%;background:var(--md-tertiary);"></span>
              <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
                <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('正在检测…') }}</strong>
                <span style="font-size:12px;color:var(--md-on-surface-variant);">{{ t('只读连通性检测中') }}</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-top:1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);">
              <span style="width:9px;height:9px;border-radius:50%;background:var(--md-error);"></span>
              <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
                <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('连接失败') }}</strong>
                <span style="font-size:12px;color:var(--md-error);">{{ t('账号或密码不正确（HTTP 401）') }}</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-top:1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);">
              <span style="width:9px;height:9px;border-radius:50%;background:var(--md-outline);"></span>
              <div style="display:flex;flex-direction:column;gap:2px;min-width:0;">
                <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('暂无信息') }}</strong>
                <span style="font-size:12px;color:var(--md-on-surface-variant);">{{ t('尚未绑定 WebDAV 服务器') }}</span>
              </div>
            </div>
          </div>
          <div role="alert" style="display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:14px;background:var(--md-error-container);color:var(--md-on-error-container);font-size:12px;line-height:1.5;">
            <MdIcon name="error" :size="18" />
            <span>{{ t('同步需要处理：远端文件版本冲突，请稍后重试。') }}</span>
          </div>
          <div style="display:flex;align-items:center;gap:8px;padding:10px 14px;border-radius:14px;background:var(--md-tertiary-container);color:var(--md-on-tertiary-container);font-size:12px;line-height:1.5;">
            <MdIcon name="warning" :size="18" />
            <span>{{ t('局域网 HTTP 风险：连接未加密，仅建议在可信家庭网络使用。') }}</span>
          </div>
          <div style="display:flex;align-items:center;gap:12px;padding:12px 14px;border-radius:16px;background:var(--md-surface-container);">
            <MdIcon name="sync" :size="18" />
            <div style="display:flex;flex-direction:column;gap:2px;">
              <strong style="font-size:13px;color:var(--md-on-surface);">{{ t('自定义证书') }}</strong>
              <span style="font-size:12px;color:var(--md-on-surface-variant);">homura-lan-ca.pem · 2.4 KiB</span>
            </div>
          </div>
        </div>
      </StoryCard>
    </div>
  `
});

const meta: Meta = {
  title: 'WebDAV/Browser & Sync Cards',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const BrowserStatesGrid: Story = {
  render: () => ({ components: { BrowserStatesView }, template: '<BrowserStatesView />' })
};

export const ConnectionAndSyncStatus: Story = {
  render: () => ({ components: { ConnectionOverviewView }, template: '<ConnectionOverviewView />' })
};
