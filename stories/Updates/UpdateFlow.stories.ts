import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { computed, defineComponent, ref } from 'vue';
import ChangelogSheet from '../../src/components/ChangelogSheet.vue';
import UpdateDialog from '../../src/components/UpdateDialog.vue';
import UpdateIslandPanel from '../../src/components/UpdateIslandPanel.vue';
import { toast } from '../../src/services/toast.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import {
  createEmptyNotesRelease,
  createMockReleases,
  createUpdateDownloadState,
  MOCK_CHECK_ERROR,
  MOCK_CURRENT_VERSION,
  MOCK_DOWNLOAD_ERROR,
  MOCK_PACKAGE_INFO
} from '../fixtures/updates.ts';

type UpdateStatus = 'loading' | 'latest' | 'available' | 'downloading' | 'downloaded' | 'error' | 'download-error';

const UPDATE_CARDS: Array<{ status: UpdateStatus; title: string }> = [
  { status: 'loading', title: '检查中' },
  { status: 'latest', title: '已是最新' },
  { status: 'available', title: '发现新版本' },
  { status: 'downloading', title: '下载中 (58%)' },
  { status: 'downloaded', title: '下载完成' },
  { status: 'error', title: '检查失败' },
  { status: 'download-error', title: '下载失败' }
];

const AllUpdateStatesView = defineComponent({
  name: 'UpdateAllStatesView',
  components: { StoryCard, StoryGrid, UpdateIslandPanel },
  setup() {
    const release = createMockReleases()[0];
    const items = UPDATE_CARDS.map(card => ({
      ...card,
      props: {
        status: card.status,
        release: card.status === 'latest' || card.status === 'error' ? null : release,
        currentVersion: MOCK_CURRENT_VERSION,
        packageInfo: MOCK_PACKAGE_INFO,
        error: card.status === 'error' ? MOCK_CHECK_ERROR : undefined,
        download: createUpdateDownloadState(card.status === 'downloaded' ? 100 : card.status === 'downloading' ? 58 : 0),
        downloadError: card.status === 'download-error' ? MOCK_DOWNLOAD_ERROR : undefined
      }
    }));
    const notify = (msg: string) => toast.info(msg);
    return { items, notify };
  },
  template: `
    <StoryGrid min-width="340px">
      <StoryCard v-for="item in items" :key="item.status" :title="item.title" :badge="item.status">
        <UpdateIslandPanel
          desktop
          v-bind="item.props"
          @retry="notify('retry')"
          @changelog="notify('open changelog')"
          @download="notify('start download')"
          @cancel-download="notify('cancel download')"
          @install="notify('install update')"
        />
      </StoryCard>
    </StoryGrid>
  `
});

interface UpdatePlaygroundArgs {
  status: UpdateStatus;
  progress: number;
  desktop: boolean;
  seamless: boolean;
  installing: boolean;
}

const meta: Meta<UpdatePlaygroundArgs> = {
  title: 'Updates/Update & Changelog',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj<UpdatePlaygroundArgs>;

export const AllUpdateStatesGrid: Story = {
  render: () => ({ components: { AllUpdateStatesView }, template: '<AllUpdateStatesView />' })
};

export const Playground: Story = {
  args: {
    status: 'downloading',
    progress: 64,
    desktop: true,
    seamless: true,
    installing: false
  },
  argTypes: {
    status: {
      control: 'select',
      options: ['loading', 'latest', 'available', 'downloading', 'downloaded', 'error', 'download-error']
    },
    progress: { control: { type: 'range', min: 0, max: 100, step: 1 } },
    desktop: { control: 'boolean' },
    seamless: { control: 'boolean' },
    installing: { control: 'boolean' }
  },
  render: args => ({
    components: { StoryCard, UpdateIslandPanel },
    setup() {
      const release = createMockReleases()[0];
      const download = computed(() => createUpdateDownloadState(args.status === 'downloaded' ? 100 : args.progress));
      const error = computed(() => (args.status === 'error' ? MOCK_CHECK_ERROR : undefined));
      const downloadError = computed(() => (args.status === 'download-error' ? MOCK_DOWNLOAD_ERROR : undefined));
      return {
        args,
        release,
        download,
        error,
        downloadError,
        currentVersion: MOCK_CURRENT_VERSION,
        packageInfo: MOCK_PACKAGE_INFO
      };
    },
    template: `
      <div style="max-width:440px;">
        <StoryCard title="UpdateIslandPanel" :badge="args.status">
          <UpdateIslandPanel
            :desktop="args.desktop"
            :seamless="args.seamless"
            :installing="args.installing"
            :status="args.status"
            :release="args.status === 'latest' || args.status === 'error' ? null : release"
            :current-version="currentVersion"
            :package-info="packageInfo"
            :error="error"
            :download="download"
            :download-error="downloadError"
          />
        </StoryCard>
      </div>
    `
  })
};

export const UpdateDialogModal: Story = {
  render: () => ({
    components: { UpdateDialog },
    setup() {
      const open = ref(false);
      const status = ref<UpdateStatus>('available');
      const release = createMockReleases()[0];
      const download = computed(() => createUpdateDownloadState(status.value === 'downloaded' ? 100 : 42));
      return {
        open,
        status,
        release,
        download,
        currentVersion: MOCK_CURRENT_VERSION,
        packageInfo: MOCK_PACKAGE_INFO,
        openWith(next: UpdateStatus) {
          status.value = next;
          open.value = true;
        }
      };
    },
    template: `
      <div style="display:flex;flex-wrap:wrap;gap:10px;">
        <button type="button" class="md-filled-button" @click="openWith('available')">打开更新弹窗（有新版本）</button>
        <button type="button" class="md-tonal-button" @click="openWith('downloading')">打开更新弹窗（下载中）</button>
        <button type="button" class="md-tonal-button" @click="openWith('downloaded')">打开更新弹窗（待安装）</button>
        <UpdateDialog
          :open="open"
          :status="status"
          :release="release"
          :current-version="currentVersion"
          :package-info="packageInfo"
          :download="download"
          @close="open = false"
          @download="status = 'downloaded'"
          @cancel-download="status = 'available'"
          @install="open = false"
        />
      </div>
    `
  })
};

export const ChangelogStates: Story = {
  render: () => ({
    components: { ChangelogSheet },
    setup() {
      const open = ref(false);
      const mode = ref<'loading' | 'ready' | 'empty' | 'error'>('ready');
      const releases = computed(() => {
        if (mode.value === 'empty') return [createEmptyNotesRelease()];
        if (mode.value === 'ready') return createMockReleases();
        return [];
      });
      const status = computed(() => {
        if (mode.value === 'loading') return 'loading';
        if (mode.value === 'error') return 'error';
        return 'ready';
      });
      const error = computed(() => (mode.value === 'error' ? MOCK_CHECK_ERROR : undefined));
      return {
        open,
        mode,
        releases,
        status,
        error,
        currentVersion: MOCK_CURRENT_VERSION,
        show(next: 'loading' | 'ready' | 'empty' | 'error') {
          mode.value = next;
          open.value = true;
        }
      };
    },
    template: `
      <div style="display:flex;flex-wrap:wrap;gap:10px;">
        <button type="button" class="md-filled-button" @click="show('ready')">正常版本列表</button>
        <button type="button" class="md-tonal-button" @click="show('loading')">骨架加载中</button>
        <button type="button" class="md-tonal-button" @click="show('empty')">无说明兜底</button>
        <button type="button" class="md-tonal-button" @click="show('error')">读取失败</button>
        <ChangelogSheet
          :open="open"
          :status="status"
          :releases="releases"
          :current-version="currentVersion"
          :error="error"
          @close="open = false"
          @retry="mode = 'ready'"
        />
      </div>
    `
  })
};
