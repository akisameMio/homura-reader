import test from 'node:test';
import assert from 'node:assert/strict';
import { checkArchitecture, lintArchitectureSource } from '../scripts/check-architecture.mjs';

test('规则 1：src/services/ 导入 vue 或 pinia 会被拦截，并提示替代位置', () => {
  const badVue = "import { ref } from 'vue';\nexport const x = ref(1);";
  const vueIssues = lintArchitectureSource(badVue, 'src/services/demo.ts');
  assert.equal(vueIssues.length, 1);
  assert.match(vueIssues[0].rule, /src\/stores\/ 或 src\/composables\//);

  const badPinia = "import { defineStore } from 'pinia';";
  const piniaIssues = lintArchitectureSource(badPinia, 'src/services/demo.ts');
  assert.equal(piniaIssues.length, 1);
  assert.match(piniaIssues[0].rule, /src\/stores\/ 或 src\/composables\//);

  const cleanService = "// import { ref } from 'vue';\nexport function pureHelper() { return 1; }";
  assert.equal(lintArchitectureSource(cleanService, 'src/services/demo.ts').length, 0);
});

test('规则 2：指向同级 .ts 文件的相对 .js 导入会被拦截并提示 .ts 替换路径', () => {
  const badStatic = "import { foo } from './bar.js';\nimport { baz } from './keepJs.js';";
  const issues = lintArchitectureSource(badStatic, 'src/stores/sample.ts', {
    hasTsSibling: spec => spec === './bar.js'
  });
  assert.equal(issues.length, 1);
  assert.match(issues[0].rule, /\.\/bar\.ts/);

  const badDynamic = "const mod = await import('../services/helper.js');";
  const dynIssues = lintArchitectureSource(badDynamic, 'tests/sample.test.mjs', {
    hasTsSibling: spec => spec === '../services/helper.js'
  });
  assert.equal(dynIssues.length, 1);
  assert.match(dynIssues[0].rule, /\.\.\/services\/helper\.ts/);

  const goodImport = "import { foo } from './bar.ts';";
  assert.equal(lintArchitectureSource(goodImport, 'src/stores/sample.ts', { hasTsSibling: () => true }).length, 0);
});

test('规则 3：package.json 与 src/ 引入 @tauri-apps/api 会被拦截', () => {
  const badPkg = JSON.stringify({
    dependencies: { '@tauri-apps/api': '^2.0.0', '@tauri-apps/plugin-fs': '^2.7.1' }
  });
  const pkgIssues = lintArchitectureSource(badPkg, 'package.json');
  assert.equal(pkgIssues.length, 1);
  assert.match(pkgIssues[0].rule, /window\.__TAURI__/);

  const badSrc = "import { invoke } from '@tauri-apps/api/core';";
  const srcIssues = lintArchitectureSource(badSrc, 'src/services/nativeRuntime.ts');
  assert.equal(srcIssues.length, 1);
  assert.match(srcIssues[0].rule, /window\.__TAURI__/);

  const cleanSrc = "import { openUrl } from '@tauri-apps/plugin-opener';";
  assert.equal(lintArchitectureSource(cleanSrc, 'src/services/external.ts').length, 0);
});

test('规则 4：src/ 调用 alert() / confirm() 会被拦截，role="alert" 与业务方法不误报', () => {
  const badAlert = "export function notify() { alert('oops'); }";
  const alertIssues = lintArchitectureSource(badAlert, 'src/stores/ui.ts');
  assert.equal(alertIssues.length, 1);
  assert.match(alertIssues[0].rule, /useShelfDialogs\(\)/);

  const badConfirm = '<script setup lang="ts">\nfunction del() { return window.confirm("sure?"); }\n</script>';
  assert.equal(lintArchitectureSource(badConfirm, 'src/components/Demo.vue').length, 1);

  const badConfirmSpacedEnd = '<script setup lang="ts">\nfunction del() { return window.confirm("sure?"); }\n</script >';
  assert.equal(lintArchitectureSource(badConfirmSpacedEnd, 'src/components/Demo.vue').length, 1);

  const clean = '<template><p role="alert">alert("x")</p></template><script setup lang="ts">\nconst ok = session.confirmDuplicates([]);\n</script>';
  assert.equal(lintArchitectureSource(clean, 'src/components/Demo.vue').length, 0);
});

test('规则 5：Tailwind 对 CSS 变量使用 /NN 透明度修饰会被拦截并提示 color-mix', () => {
  const bad = '<template><div class="bg-[var(--md-surface)]/92 text-[var(--md-on-surface)]"></div></template>';
  const issues = lintArchitectureSource(bad, 'src/components/Demo.vue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].rule, /color-mix/);

  const good = '<template><div class="bg-[color-mix(in_oklab,var(--md-surface)_92%,transparent)]"></div></template>';
  assert.equal(lintArchitectureSource(good, 'src/components/Demo.vue').length, 0);
});

test('规则 6：允许列表外新增遗留 CSS 别名会被拦截并提示 --md-* token', () => {
  const bad = '<style scoped>.card { color: var(--fg-main); border-color: var(--border-line); }</style>';
  const issues = lintArchitectureSource(bad, 'src/components/NewCard.vue');
  assert.equal(issues.length, 2);
  assert.match(issues[0].rule, /--md-\*/);

  assert.equal(lintArchitectureSource(bad, 'src/components/WebtoonView.vue').length, 0);
});

test('规则 7：MobileBottomSheet v-if="open" 与历史 sheet 类名会被拦截', () => {
  const badMount = '<template><MobileBottomSheet v-if="open" :open="open" title="x" title-id="t" /></template>';
  const mountIssues = lintArchitectureSource(badMount, 'src/components/DemoSheet.vue');
  assert.equal(mountIssues.length, 1);
  assert.match(mountIssues[0].rule, /:open/);

  const badLegacyClass = '<template><Transition enter-active-class="md-sheet-enter-active"><div class="md-bottom-sheet"></div></Transition></template>';
  const classIssues = lintArchitectureSource(badLegacyClass, 'src/components/DemoSheet.vue');
  assert.equal(classIssues.length, 2);
  assert.match(classIssues[0].rule, /useSheetSpring/);

  const goodCompact = '<template><MobileBottomSheet v-if="isCompact" :open="open" title="x" title-id="t" /></template>';
  assert.equal(lintArchitectureSource(goodCompact, 'src/components/DemoSheet.vue').length, 0);
});

test('规则 8：超过 65 的私有 z-index 会被拦截，现有阶梯与 canvas.css 不误报', () => {
  const badTpl = '<template><div class="z-[999]"></div></template>';
  const tplIssues = lintArchitectureSource(badTpl, 'src/components/Demo.vue');
  assert.equal(tplIssues.length, 1);
  assert.match(tplIssues[0].rule, /20\/25\/30/);

  const badCss = '.overlay { z-index: 100; }';
  assert.equal(lintArchitectureSource(badCss, 'src/assets/styles/overlays.css').length, 1);

  const okLadder = '<template><div class="z-[50]"><span style="z-index: 65"></span></div></template>';
  assert.equal(lintArchitectureSource(okLadder, 'src/components/Demo.vue').length, 0);
  assert.equal(lintArchitectureSource('.surface-reveal { z-index: 9999; }', 'src/assets/styles/canvas.css').length, 0);
});

test('规则 9：theme store 之外直接写根节点主题属性会被拦截', () => {
  const badDataset = "document.documentElement.dataset.theme = 'red';";
  const issues1 = lintArchitectureSource(`<script setup lang="ts">\n${badDataset}\n</script>`, 'src/components/ThemePicker.vue');
  assert.equal(issues1.length, 1);
  assert.match(issues1[0].rule, /useThemeStore\(\)/);

  const badAttr = "document.documentElement.setAttribute('data-mode', 'dark');";
  assert.equal(lintArchitectureSource(badAttr, 'src/services/demo.ts').length, 1);

  assert.equal(lintArchitectureSource(badDataset, 'src/stores/theme.ts').length, 0);
});

test('规则 10：允许列表外新增自定义原生滚动条样式会被拦截，隐藏滚动条不误报', () => {
  const bad = '<style scoped>.list { scrollbar-width: thin; } .list::-webkit-scrollbar-thumb { background: red; }</style>';
  const issues = lintArchitectureSource(bad, 'src/components/NewList.vue');
  assert.equal(issues.length, 2);
  assert.match(issues[0].rule, /DesktopScrollbar\.vue/);

  const goodHide = '<style scoped>.list { scrollbar-width: none; } .list::-webkit-scrollbar { display: none; }</style>';
  assert.equal(lintArchitectureSource(goodHide, 'src/components/NewList.vue').length, 0);
  assert.equal(lintArchitectureSource(bad, 'src/components/DesktopIsland.vue').length, 0);
});

test('规则 11：组件 CSS transition / animation 缺少 prefers-reduced-motion 会被拦截', () => {
  const bad = '<style scoped>.bar { transition: transform 200ms ease; }</style>';
  const issues = lintArchitectureSource(bad, 'src/components/DemoBar.vue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].rule, /prefers-reduced-motion/);

  const good = '<style scoped>.bar { transition: transform 200ms ease; } @media (prefers-reduced-motion: reduce) { .bar { transition: none; } }</style>';
  assert.equal(lintArchitectureSource(good, 'src/components/DemoBar.vue').length, 0);
  assert.equal(lintArchitectureSource('<style scoped>.bar { transition: none; }</style>', 'src/components/DemoBar.vue').length, 0);
});

test('规则 12：组件模板使用 <div @click> / <span @click> 会被拦截，原生 button 不误报', () => {
  const bad = '<template><div @click="open">点我</div><span @click="close">关闭</span></template>';
  const issues = lintArchitectureSource(bad, 'src/components/DemoCard.vue');
  assert.equal(issues.length, 2);
  assert.match(issues[0].rule, /<button type="button">/);

  const good = '<template><button type="button" @click="open">点我</button></template>';
  assert.equal(lintArchitectureSource(good, 'src/components/DemoCard.vue').length, 0);
});

test('规则 13：禁止跨断点动态切换 MobileBottomSheet 与 SystemDialog 外壳', () => {
  const bad = '<template><component :is="isCompact ? MobileBottomSheet : SystemDialog" :open="open" /></template>';
  const issues = lintArchitectureSource(bad, 'src/components/DemoSheet.vue');
  assert.equal(issues.length, 1);
  assert.match(issues[0].rule, /desktop-side/);

  const good = '<template><MobileBottomSheet desktop-side :open="open" title="x" title-id="t" /></template>';
  assert.equal(lintArchitectureSource(good, 'src/components/DemoSheet.vue').length, 0);
});

test('规则 14：closeLabel / backLabel / cancelLabel 写死未翻译中文会被拦截，t(...) 绑定不误报', () => {
  const badTpl = '<template><MobileBottomSheet close-label="关闭面板" :open="open" title="x" title-id="t" /></template>';
  const tplIssues = lintArchitectureSource(badTpl, 'src/components/DemoSheet.vue');
  assert.equal(tplIssues.length, 1);
  assert.match(tplIssues[0].rule, /t\(\.\.\.\)/);

  const badObj = "<script setup lang=\"ts\">\nconst shellProps = { closeLabel: '关闭面板' };\n</script>";
  const objIssues = lintArchitectureSource(badObj, 'src/components/DemoSheet.vue');
  assert.equal(objIssues.length, 1);

  const good = '<template><MobileBottomSheet :close-label="t(\'关闭面板\')" :open="open" title="x" title-id="t" /></template>';
  assert.equal(lintArchitectureSource(good, 'src/components/DemoSheet.vue').length, 0);
});

test('规则 15：胶囊按钮动态文案须使用 MdStableLabel，满宽 #footer 与等宽按钮栏不误报', () => {
  const badTernary = '<template><button type="button" class="md-tonal-button"><span>{{ running ? t(\'暂停\') : t(\'继续\') }}</span></button></template>';
  const ternaryIssues = lintArchitectureSource(badTernary, 'src/components/DemoBar.vue');
  assert.equal(ternaryIssues.length, 1);
  assert.match(ternaryIssues[0].rule, /MdStableLabel/);

  const badSwap = '<template><button v-if="running" type="button" class="md-tonal-button">暂停</button><button v-else type="button" class="md-tonal-button">继续</button></template>';
  const swapIssues = lintArchitectureSource(badSwap, 'src/components/DemoBar.vue');
  assert.equal(swapIssues.length, 1);
  assert.match(swapIssues[0].rule, /v-if \/ v-else/);

  const goodStable = '<template><button type="button" class="md-tonal-button"><MdStableLabel :label="running ? t(\'暂停\') : t(\'继续\')" :candidates="[t(\'暂停\'), t(\'继续\')]" /></button></template>';
  assert.equal(lintArchitectureSource(goodStable, 'src/components/DemoBar.vue').length, 0);

  const goodFooter = '<template><MobileBottomSheet :open="open" title="x" title-id="t"><template #footer><button type="button" class="md-filled-button">{{ busy ? t(\'保存中…\') : t(\'保存\') }}</button></template></MobileBottomSheet></template>';
  assert.equal(lintArchitectureSource(goodFooter, 'src/components/DemoSheet.vue').length, 0);

  const goodEqualActions = '<template><div class="md-mobile-sheet-actions"><button type="button" class="md-tonal-button">{{ busy ? t(\'试听中…\') : t(\'测试语音\') }}</button></div></template>';
  assert.equal(lintArchitectureSource(goodEqualActions, 'src/components/DemoSheet.vue').length, 0);
});

test('规则 16：src-tauri/src/ 中 Hugging Face /resolve/main/ 可变地址会被拦截，commit SHA 与注释不误报', () => {
  const bad = [
    'pub struct Spec { pub official_url: &\'static str }',
    'pub const DEMO: Spec = Spec {',
    '  official_url: "https://huggingface.co/super-libre/repo/resolve/main/model.gguf",',
    '};'
  ].join('\n');
  const issues = lintArchitectureSource(bad, 'src-tauri/src/tts_local_llama.rs');
  assert.equal(issues.length, 1);
  assert.match(issues[0].rule, /commit SHA/);

  const commented = '// https://huggingface.co/super-libre/repo/resolve/main/model.gguf\n';
  assert.equal(lintArchitectureSource(commented, 'src-tauri/src/tts_local_llama.rs').length, 0);

  const pinned = 'pub const DEMO: &\'static str = "https://huggingface.co/super-libre/repo/resolve/efeebc21542e1248b991b9716b91a5be228301df/model.gguf";';
  assert.equal(lintArchitectureSource(pinned, 'src-tauri/src/tts_local_llama.rs').length, 0);
});

test('仓库现有源码与测试通过全部架构与样式守卫检查', async () => {
  assert.deepEqual(await checkArchitecture(), []);
});
