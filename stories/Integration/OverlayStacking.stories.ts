import type { Meta, StoryObj } from '@storybook/vue3-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { onBeforeUnmount, ref } from 'vue';
import MobileBottomSheet from '../../src/components/MobileBottomSheet.vue';
import SystemDialog from '../../src/components/SystemDialog.vue';
import { useI18n } from '../../src/composables/useI18n.ts';
import { useViewport } from '../../src/composables/useViewport.ts';
import { toast } from '../../src/services/toast.ts';

const meta: Meta = {
  title: 'Integration/Overlay Stacking',
  tags: ['autodocs']
};

export default meta;
type Story = StoryObj;

export const ToastAboveModalDialog: Story = {
  render: () => ({
    components: { MobileBottomSheet, SystemDialog },
    setup() {
      const { t } = useI18n();
      const { isCompact } = useViewport();
      const open = ref(false);
      const fireToasts = () => {
        toast.info('Top Layer 检查：普通提示', { duration: 10000 });
        toast.error('Top Layer 检查：应压在弹窗之上', {
          duration: 10000,
          action: { label: '知道了', onClick: () => toast.dismissAll() }
        });
      };
      onBeforeUnmount(() => {
        open.value = false;
        toast.dismissAll();
      });
      return { t, isCompact, open, fireToasts, clearToasts: () => toast.dismissAll() };
    },
    template: `
      <div style="display:flex;flex-wrap:wrap;gap:10px;">
        <button type="button" class="md-filled-button" @click="open = true; fireToasts()">打开模态框并弹 Toast</button>
        <button type="button" class="md-tonal-button" @click="clearToasts">清空 Toast</button>
        <MobileBottomSheet
          v-if="isCompact"
          :open="open"
          title="Top Layer 叠层验证"
          title-id="sb-stack-title"
          panel-id="sb-stack"
          :close-label="t('关闭')"
          @close="open = false"
          @cancel="open = false"
        >
          <p style="margin:0;font-size:13px;color:var(--md-on-surface-variant);">
            Toast 使用 manual popover 进入 Top Layer，打开原生模态框后仍应显示在最顶层且可点击。
          </p>
          <template #footer>
            <button type="button" class="md-filled-button" @click="fireToasts">再弹 2 条 Toast</button>
            <button type="button" class="md-tonal-button" @click="open = false">{{ t('关闭') }}</button>
          </template>
        </MobileBottomSheet>
        <SystemDialog
          v-else
          :open="open"
          title="Top Layer 叠层验证"
          icon="layers"
          :cancel-label="t('关闭')"
          :primary-action="{ label: '再弹 2 条 Toast', icon: 'notifications', variant: 'primary', disabled: false }"
          @close="open = false"
          @cancel="open = false"
          @primary="fireToasts"
        >
          <p style="margin:0;font-size:13px;color:var(--md-on-surface-variant);">
            Toast 使用 manual popover 进入 Top Layer，打开原生模态框后仍应显示在最顶层且可点击。
          </p>
        </SystemDialog>
      </div>
    `
  }),
  play: async ({ canvasElement }) => {
    toast.dismissAll();
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole('button', { name: '打开模态框并弹 Toast' }));
    await waitFor(() => {
      const dialog = document.body.querySelector('dialog[open]');
      expect(dialog).toBeTruthy();
      expect(document.body.textContent).toContain('Top Layer 检查：应压在弹窗之上');
    });
  }
};
