import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { JSDOM } from 'jsdom';
import { parse, compileScript } from '@vue/compiler-sfc';
import { transform } from 'esbuild';

const MD_FADE_TEXT_STUB = `const MdFadeText = { props: { tag: { default: 'span' }, lines: { default: 1 } }, template: '<component :is="tag" class="md-fade-text"><slot /></component>' };`;

const { window } = new JSDOM('<div id="app"></div>');
Object.assign(globalThis, {
  window, document: window.document, Element: window.Element,
  HTMLElement: window.HTMLElement, SVGElement: window.SVGElement, Node: window.Node
});
const { createApp, h, nextTick } = await import('vue');
const { useI18n } = await import('../src/composables/useI18n.ts');
const { setLocale } = useI18n();
const require = createRequire(import.meta.url);
const source = await readFile(new URL('../src/components/ShelfDialogContent.vue', import.meta.url), 'utf8');
const { descriptor } = parse(source);
let compiled = compileScript(descriptor, { id: 'shelf-dialog-i18n', inlineTemplate: true }).content;
compiled = compiled.replace(/from ["']vue["']/g, `from '${pathToFileURL(require.resolve('vue')).href}'`);
compiled = compiled.replace("import MdFadeText from './MdFadeText.vue';", MD_FADE_TEXT_STUB);
compiled = compiled.replace("import MdIcon from './MdIcon.vue';", 'const MdIcon = { render: () => null };');
compiled = compiled.replace("import MdStableLabel from './MdStableLabel.vue';", "const MdStableLabel = { props: ['label', 'candidates'], render() { return this.label; } };");
compiled = compiled.replace("import MdTextField from './MdTextField.vue';", `const MdTextField = { props: ['modelValue', 'id', 'label', 'placeholder', 'error', 'disabled', 'maxlength', 'showCount'], emits: ['update:modelValue', 'keydown'], methods: { focus() {}, select() {}, blur() {} }, render() { return null; } };`);
compiled = compiled.replace("import { useShelfStore } from '../stores/shelf.ts';", `
  export const testShelf = { library: [], collections: [], branchBooks: new Map() };
  const useShelfStore = () => testShelf;
`);
compiled = compiled.replace("import { hasStoredBookCover, requestBookCover } from '../services/bookCover.ts';",
  'const hasStoredBookCover = () => false; const requestBookCover = () => {};');
compiled = compiled.replace(/from '((?:\.\.\/)[^']+)'/g,
  (_, path) => `from '${new URL(path, new URL('../src/components/', import.meta.url)).href}'`);
const { code } = await transform(compiled, { loader: 'ts', format: 'esm', target: 'esnext' });
const { default: ShelfDialogContent, testShelf } = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
const { useShelfDialogs } = await import('../src/composables/useShelfDialogs.ts');

function mount(request, props = {}) {
  const app = createApp({ render: () => h(ShelfDialogContent, { request, ...props }) });
  app.mount('#app');
  return app;
}

test('不同语言下删除风险由操作意图决定，不依赖标题文案', async () => {
  for (const language of ['en', 'ja']) {
    setLocale(language);
    const app = mount({
      kind: 'confirm', intent: 'delete', removesFiles: true,
      title: 'Review selected items'
    });
    try {
      await nextTick();
      assert.equal(document.querySelectorAll('.md-mobile-sheet-card.is-danger').length, 1);
      const text = document.querySelector('.md-mobile-sheet-notice').textContent;
      assert.match(text, language === 'en' ? /Local content and reading history/ : /コンテンツと読書履歴/);
    } finally {
      app.unmount();
    }
  }
  setLocale('zh-CN');
});

test('书库删除只显示调用者提供的影响范围，默认聚焦取消', async () => {
  let content;
  const cancel = document.createElement('button');
  document.body.append(cancel);
  const app = mount({
    kind: 'confirm', intent: 'delete', title: '删除书库', message: '作品会移回主页。'
  }, { ref: instance => { content = instance; } });
  try {
    await content.focusInitial(cancel);
    assert.equal(document.activeElement, cancel);
    assert.equal(document.querySelector('.md-mobile-sheet-notice').textContent, '作品会移回主页。');
    assert.equal(document.querySelectorAll('.md-mobile-sheet-card').length, 1);
  } finally {
    app.unmount();
    cancel.remove();
  }
});

test('导入数量与按目录分组在切换语言后仍准确', async () => {
  setLocale('en');
  const app = mount({
    kind: 'folder', title: 'Import', message: 'Import these files?',
    bookCount: 12, shelfBookCount: 1,
    folders: [
      { path: '漫画/作者', parentPath: '', title: '作者', depth: 0, bookCount: 0 },
      { path: '漫画/作者/作品', parentPath: '漫画/作者', title: '作品', depth: 1, bookCount: 11 }
    ]
  });
  try {
    await nextTick();
    assert.match(document.body.textContent, /12 books waiting to import/);
    assert.match(document.body.textContent, /2 collections planned/);
    assert.deepEqual([...document.querySelectorAll('.folder-preview-name')].map(item => item.textContent), ['作者', '作品']);
    assert.match(document.body.textContent, /On the main shelf \(1\)/);
    setLocale('ja');
    await nextTick();
    assert.match(document.body.textContent, /12 冊がインポート待ち/);
    assert.match(document.body.textContent, /2 個のコレクションを作成予定/);
  } finally {
    app.unmount();
    setLocale('zh-CN');
  }
});

test('用户书库名即使与词典键相同也保持原文', async () => {
  setLocale('en');
  const app = mount({
    kind: 'move', title: 'Move', message: '',
    options: [{ value: 'custom', title: '设置' }]
  });
  try {
    await nextTick();
    assert.equal(document.querySelector('button').textContent.trim(), '设置');
  } finally {
    app.unmount();
    setLocale('zh-CN');
  }
});

test('取消后完成的新建只处理原选中的书，不会关闭后来打开的弹窗', async () => {
  const { askShelfDialog, pendingShelfDialog, resolveShelfDialog } = useShelfDialogs();
  const request = { kind: 'move', title: '移入书库', allowCreateCollection: true, moveBookIds: ['book-a'] };
  let finish;
  testShelf.createCollection = async (_name, parent, ids) => {
    assert.equal(parent, undefined);
    assert.deepEqual(ids, ['book-a']);
    await new Promise(resolve => { finish = resolve; });
  };
  const result = askShelfDialog(request);
  await Promise.resolve();
  const app = mount(request, { onResolve: resolveShelfDialog });
  try {
    document.querySelector('.move-create-trigger').click();
    await nextTick();
    document.querySelector('.move-create-submit').click();
    assert.equal(typeof finish, 'function');
    resolveShelfDialog();
    assert.equal(await result, null);
    const later = { kind: 'confirm', title: '另一个请求' };
    void askShelfDialog(later);
    await Promise.resolve();
    await Promise.resolve();
    finish();
    await nextTick();
    assert.equal(pendingShelfDialog.value, later);
  } finally {
    resolveShelfDialog();
    app.unmount();
    delete testShelf.createCollection;
  }
});
