import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compileStyle, parse } from '@vue/compiler-sfc';
import postcss from 'postcss';

test('组件的主题和平台样式不会直接应用到祖先元素', () => {
  const components = ['BookDetailView.vue', 'SystemDialog.vue', 'SideNav.vue'];
  const ancestorSelectors = ['html[data-platform="android"]', '[data-mode="dark"]', '.has-contained-settings-scroll'];

  for (const component of components) {
    const filename = new URL(`../src/components/${component}`, import.meta.url);
    const { descriptor } = parse(readFileSync(filename, 'utf8'));

    for (const style of descriptor.styles) {
      const { code, errors } = compileStyle({
        filename: filename.pathname,
        id: 'data-v-test',
        source: style.content,
        scoped: style.scoped
      });
      assert.deepEqual(errors, []);
      postcss.parse(code).walkRules(rule => {
        for (const selector of rule.selectors) {
          assert.ok(!ancestorSelectors.includes(selector), `${component} 的样式意外匹配 ${selector}`);
        }
      });
    }
  }
});
