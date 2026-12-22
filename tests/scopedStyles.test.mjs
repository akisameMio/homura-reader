import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { compileStyle, parse } from '@vue/compiler-sfc';
import postcss from 'postcss';

test('组件的主题和平台样式不会直接应用到祖先元素', () => {
  const componentsDir = new URL('../src/components/', import.meta.url);
  const components = readdirSync(componentsDir, { recursive: true }).filter(name => name.endsWith('.vue'));
  const ancestorSelectors = [
    'html[data-platform=android]',
    'html[data-macos-webkit]',
    'html:not([data-surface-material=frosted])',
    'html[data-mode=dark][data-black=pure]:not([data-surface-material=frosted])',
    '[data-mode=dark]',
    '.has-contained-settings-scroll'
  ];

  for (const component of components) {
    const filename = new URL(component, componentsDir);
    const { descriptor } = parse(readFileSync(filename, 'utf8'));

    for (const style of descriptor.styles.filter(style => style.scoped)) {
      const { code, errors } = compileStyle({
        filename: filename.pathname,
        id: 'data-v-test',
        source: style.content,
        scoped: true
      });
      assert.deepEqual(errors, []);
      postcss.parse(code).walkRules(rule => {
        for (const selector of rule.selectors) {
          assert.ok(!ancestorSelectors.includes(selector.replace(/['"]/g, '')), `${component} 的样式意外匹配 ${selector}`);
        }
      });
    }
  }
});
