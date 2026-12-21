import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { computed, defineComponent, ref } from 'vue';
import MobileBottomSheet from '../../src/components/MobileBottomSheet.vue';
import ShelfDialogContent from '../../src/components/ShelfDialogContent.vue';
import SystemDialog from '../../src/components/SystemDialog.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import { useViewport } from '../../src/composables/useViewport.ts';
import { toast } from '../../src/services/toast.ts';
import StoryCard from '../components/StoryCard.vue';
import StoryGrid from '../components/StoryGrid.vue';
import { createShelfDialogFixture, type ShelfDialogPreset } from '../fixtures/import.ts';

const AllContentsView = defineComponent({
  name: 'ShelfDialogAllContents',
  components: { ShelfDialogContent, StoryCard, StoryGrid },
  setup() {
    const { t } = useI18n();
    const cards = computed(() => ([
      { preset: 'danger-confirm' as const, title: '红色危险确认' },
      { preset: 'name' as const, title: '命名与校验' },
      { preset: 'move' as const, title: '移动到书库' },
      { preset: 'storage' as const, title: '书籍存储操作' }
    ]).map(item => ({ ...item, request: createShelfDialogFixture(item.preset, t) })));
    const onResolve = (val?: string | boolean | null) => toast.info(`resolve: ${String(val)}`);
    return { cards, onResolve };
  },
  template: `
    <StoryGrid min-width="330px">
      <StoryCard v-for="card in cards" :key="card.preset" :title="card.title" :badge="card.preset">
        <ShelfDialogContent :request="card.request" desktop @resolve="onResolve" />
      </StoryCard>
    </StoryGrid>
  `
});

const meta: Meta = {
  title: 'Dialogs/Shelf Dialogs',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const AllDialogContentsGrid: Story = {
  render: () => ({ components: { AllContentsView }, template: '<AllContentsView />' })
};

export const NameValidationInteraction: Story = {
  render: () => ({
    components: { ShelfDialogContent, StoryCard },
    setup() {
      const { t } = useI18n();
      const request = computed(() => createShelfDialogFixture('name', t));
      const contentRef = ref<InstanceType<typeof ShelfDialogContent> | null>(null);
      const submit = () => contentRef.value?.runPrimaryAction();
      return { request, contentRef, submit };
    },
    template: `
      <div style="max-width:420px;display:flex;flex-direction:column;gap:12px;">
        <StoryCard title="命名校验交互测试" badge="play">
          <ShelfDialogContent ref="contentRef" :request="request" desktop />
        </StoryCard>
        <div>
          <button type="button" class="md-filled-button" @click="submit">保存名称</button>
        </div>
      </div>
    `
  }),
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const input = canvas.getByLabelText('书库名称');
    await userEvent.clear(input);
    await userEvent.type(input, '已存在书库');
    await userEvent.click(canvas.getByRole('button', { name: '保存名称' }));
    await waitFor(() => {
      expect(canvas.getByRole('alert').textContent).toContain('已有同名书库，请换一个名称');
    });
  }
};

export const ResponsiveModalShell: Story = {
  render: () => ({
    components: { MobileBottomSheet, ShelfDialogContent, SystemDialog },
    setup() {
      const { t } = useI18n();
      const { isCompact } = useViewport();
      const open = ref(false);
      const preset = ref<ShelfDialogPreset>('danger-confirm');
      const request = computed(() => createShelfDialogFixture(preset.value, t));
      const contentRef = ref<InstanceType<typeof ShelfDialogContent> | null>(null);
      const primaryAction = computed(() => contentRef.value?.primaryAction ?? undefined);
      const show = (next: ShelfDialogPreset) => {
        preset.value = next;
        open.value = true;
      };
      return { t, isCompact, open, preset, request, contentRef, primaryAction, show };
    },
    template: `
      <div style="display:flex;flex-direction:column;gap:12px;">
        <p style="margin:0;font-size:12px;color:var(--md-on-surface-variant);">
          当前视口外壳：<strong>{{ isCompact ? 'MobileBottomSheet (<900px)' : 'SystemDialog (>=900px)' }}</strong>
        </p>
        <div style="display:flex;flex-wrap:wrap;gap:10px;">
          <button type="button" class="md-filled-button" @click="show('danger-confirm')">危险确认</button>
          <button type="button" class="md-tonal-button" @click="show('name')">命名弹窗</button>
          <button type="button" class="md-tonal-button" @click="show('move')">移动到书库</button>
          <button type="button" class="md-tonal-button" @click="show('storage')">书籍存储</button>
        </div>
        <MobileBottomSheet
          v-if="isCompact"
          :open="open"
          :title="request.title || ''"
          title-id="sb-shelf-title"
          panel-id="sb-shelf"
          :close-label="t('关闭')"
          @close="open = false"
          @cancel="open = false"
        >
          <ShelfDialogContent ref="contentRef" :request="request" @resolve="open = false" />
          <template #footer>
            <button
              v-if="primaryAction"
              type="button"
              :class="primaryAction.variant === 'danger' ? 'md-filled-button md-danger-button' : 'md-filled-button'"
              @click="contentRef?.runPrimaryAction()"
            >
              {{ primaryAction.label }}
            </button>
            <button type="button" class="md-tonal-button" @click="open = false">{{ t('关闭') }}</button>
          </template>
        </MobileBottomSheet>
        <SystemDialog
          v-else
          :open="open"
          :title="request.title || ''"
          :tone="preset === 'danger-confirm' ? 'danger' : 'default'"
          :icon="preset === 'danger-confirm' ? 'warning' : 'folder_open'"
          :primary-action="primaryAction"
          :cancel-label="t('取消')"
          @close="open = false"
          @cancel="open = false"
          @primary="contentRef?.runPrimaryAction()"
        >
          <ShelfDialogContent ref="contentRef" :request="request" desktop @resolve="open = false" />
        </SystemDialog>
      </div>
    `
  })
};
