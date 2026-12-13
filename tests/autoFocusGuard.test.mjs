import test from 'node:test';
import assert from 'node:assert/strict';
import { checkAutoFocus, lintAutoFocus } from '../scripts/check-auto-focus.mjs';

test('非文本元素使用 autofocus 会被拦截，文本输入框不误报', () => {
  assert.equal(lintAutoFocus('<template><button autofocus>关闭</button></template>', 'fixture.vue').length, 1);
  assert.equal(lintAutoFocus('<template><input type="checkbox" autofocus /></template>', 'fixture.vue').length, 1);
  assert.equal(lintAutoFocus('<template><input type="text" autofocus /></template>', 'fixture.vue').length, 0);
  assert.equal(lintAutoFocus('<template><textarea autofocus></textarea></template>', 'fixture.vue').length, 0);
  assert.equal(lintAutoFocus('<template><button v-if="count > 0" :autofocus="true">确认</button></template>', 'fixture.vue').length, 1);
});

test('点击事件无条件聚焦触发按钮会被拦截，键盘 detail === 0 守卫与搜索聚焦不误报', () => {
  const unguarded = `
    <script setup lang="ts">
    function onOpen(event: MouseEvent) {
      const trigger = event.currentTarget as HTMLButtonElement;
      trigger.focus({ preventScroll: true });
    }
    </script>
  `;
  assert.equal(lintAutoFocus(unguarded, 'fixture.vue').length, 1);

  const elseBranchFocus = `
    <script setup lang="ts">
    function onOpen(event: MouseEvent) {
      const trigger = event.currentTarget as HTMLButtonElement;
      if (event.detail === 0) {
        trigger.focus({ preventScroll: true });
      } else {
        trigger.focus();
      }
    }
    </script>
  `;
  assert.equal(lintAutoFocus(elseBranchFocus, 'fixture.vue').length, 1);

  const guarded = `
    <script setup lang="ts">
    function onOpen(event: MouseEvent) {
      const trigger = event.currentTarget as HTMLButtonElement;
      if (event.detail === 0) {
        trigger.focus({ preventScroll: true });
      } else if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    }
    </script>
  `;
  assert.equal(lintAutoFocus(guarded, 'fixture.vue').length, 0);

  const searchInputFocus = `
    <script setup lang="ts">
    function onSearchClick(_event: MouseEvent) {
      searchInputRef.value?.focus({ preventScroll: true });
    }
    </script>
  `;
  assert.equal(lintAutoFocus(searchInputFocus, 'fixture.vue').length, 0);

  const inlineClick = '<template><button @click="$event.currentTarget.focus()">打开</button></template>';
  assert.equal(lintAutoFocus(inlineClick, 'fixture.vue').length, 1);
});

test('原生 showModal() 缺少焦点容器或直接聚焦关闭按钮会被拦截', () => {
  const missingContainer = `
    <template><dialog ref="dialogRef"><button ref="closeBtn">关闭</button></dialog></template>
    <script setup lang="ts">
    function openDialog() {
      dialogRef.value?.showModal();
    }
    </script>
  `;
  assert.equal(lintAutoFocus(missingContainer, 'fixture.vue').length, 1);

  const focusCloseBtn = `
    <template><dialog ref="dialogRef"><div ref="surfaceRef" tabindex="-1"><button ref="closeButton">关闭</button></div></dialog></template>
    <script setup lang="ts">
    function openDialog() {
      dialogRef.value?.showModal();
      surfaceRef.value?.focus({ preventScroll: true });
      closeButton.value?.focus();
    }
    </script>
  `;
  assert.equal(lintAutoFocus(focusCloseBtn, 'fixture.vue').length, 1);

  const validModal = `
    <template><dialog ref="dialogRef"><div ref="surfaceRef" tabindex="-1"><button>关闭</button></div></dialog></template>
    <script setup lang="ts">
    function openDialog() {
      dialogRef.value?.showModal();
      surfaceRef.value?.focus({ preventScroll: true });
    }
    </script>
  `;
  assert.equal(lintAutoFocus(validModal, 'fixture.vue').length, 0);
});

test('核心弹窗壳体与注册表不变量检查生效', () => {
  const brokenSystemDialog = `
    <template><dialog><div ref="surfaceRef" class="system-dialog-surface"></div></dialog></template>
    <script setup lang="ts"></script>
    <style scoped>.system-dialog-surface:focus-visible { outline: 2px solid red; }</style>
  `;
  assert.equal(lintAutoFocus(brokenSystemDialog, 'src/components/SystemDialog.vue').length, 3);

  const brokenSheetDialogs = `
    export function registerSheetDialog(element: HTMLDialogElement, opener: HTMLElement | null) {
      const openers = opener ? [opener] : [];
      return () => openers[0]?.focus();
    }
  `;
  assert.equal(lintAutoFocus(brokenSheetDialogs, 'src/services/sheetDialogs.ts').length, 1);
});

test('支持 homura-allow-focus 行内豁免注释', () => {
  const optedOut = `
    <script setup lang="ts">
    function onOpen(event: MouseEvent) {
      // homura-allow-focus
      (event.currentTarget as HTMLElement).focus();
    }
    </script>
  `;
  assert.equal(lintAutoFocus(optedOut, 'fixture.vue').length, 0);
});

test('仓库现有源码通过自动聚焦检查', async () => {
  assert.deepEqual(await checkAutoFocus(), []);
});
