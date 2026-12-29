/* ============================================================================
   HOMURA · 架构与样式守卫
   ----------------------------------------------------------------------------
   将可机械校验的架构分层、导入规范、MD3 约束与安全护栏收敛为静态检查：
   1. src/services/ 不得依赖 vue / pinia。
   2. src/ 与 tests/ 指向同级 .ts 模块的相对导入必须写 .ts 后缀。
   3. package.json 与 src/ 不得引入 @tauri-apps/api。
   4. src/ 脚本不得调用浏览器 alert() / confirm()。
   5. src/ 不得对 --md-* CSS 变量使用 Tailwind /NN 透明度修饰符。
   6. 允许列表之外不得新增遗留 CSS 别名（--brand-* / --bg-* / --fg-* / --border-line）。
   7. src/components/ 不得使用 <MobileBottomSheet v-if="open"> 或历史 .md-bottom-sheet / .md-sheet-*-active。
   8. src/assets/styles/canvas.css 之外不得新增 > 65 的私有 z-index。
   9. src/stores/theme.ts 之外不得直接写根节点 data-theme / data-mode / data-black 属性。
   10. 允许列表之外不得新增自定义原生滚动条样式（scrollbar-width: thin|auto / ::-webkit-scrollbar-thumb）。
   11. 允许列表之外定义了 CSS transition / animation 的组件必须补充 prefers-reduced-motion 降级分支。
   12. 允许列表之外组件模板不得使用 <div @click> / <span @click> 冒充交互按钮。
   13. ChangelogSheet.vue 之外不得用 <component :is="...MobileBottomSheet...SystemDialog"> 跨断点卸载重挂外壳。
   14. 组件内 closeLabel / backLabel / cancelLabel 不得直接写死未经过 t(...) 的中文字符串字面量。
   15. 胶囊按钮（.md-filled-button / .md-tonal-button / .md-text-button）内不得直接写三元切换文案或相邻 v-if/v-else 切按钮，须改用 <MdStableLabel> 锁定宽度。
   16. src-tauri/src/ 中下载的 Hugging Face 资产 URL 不得指向可变分支 /resolve/main/，须钉死到不可变 commit SHA。
   由 npm run build:vite 自动执行，也可单独运行 npm run check:arch。
   ========================================================================== */

import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const SOURCE_DIR = path.join(ROOT, 'src');
const TESTS_DIR = path.join(ROOT, 'tests');

const SRC_EXTENSIONS = new Set(['.ts', '.js', '.mjs', '.vue', '.css']);
const TEST_EXTENSIONS = new Set(['.mjs', '.js', '.ts']);
const RUST_EXTENSIONS = new Set(['.rs']);

const LEGACY_ALIAS_ALLOWLIST = new Set([
  'src/assets/styles/tokens.css',
  'src/assets/styles/base.css',
  'src/assets/styles/legacy.css',
  'src/components/DragOverlay.vue',
  'src/components/WebtoonView.vue'
]);

const CUSTOM_SCROLLBAR_ALLOWLIST = new Set([
  'src/assets/styles/canvas.css',
  'src/assets/styles/mobile-sheets.css',
  'src/components/DesktopIsland.vue',
  'src/components/SettingsSelectRow.vue',
  'src/components/ShelfDialogContent.vue'
]);

const Z_INDEX_EXEMPT_FILES = new Set([
  'src/assets/styles/canvas.css'
]);

const REDUCED_MOTION_ALLOWLIST = new Set([]);

const PSEUDO_BUTTON_ALLOWLIST = new Set([
  'src/components/MobileBottomSheet.vue',
  'src/components/PaginatedView.vue',
  'src/components/WebtoonView.vue'
]);

const SHELL_SWAP_ALLOWLIST = new Set([
  'src/components/ChangelogSheet.vue'
]);

const THEME_OWNER_FILE = 'src/stores/theme.ts';

function normalizeRelPath(file) {
  return file.replace(/\\/g, '/').replace(/^\.\//, '');
}

function lineNumber(source, index) {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (source.charCodeAt(i) === 10) line++;
  }
  return line;
}

function snippet(value) {
  return value.replace(/\s+/g, ' ').trim().slice(0, 180);
}

function addIssue(issues, source, file, index, rule, value) {
  issues.push({
    file,
    line: lineNumber(source, index),
    rule,
    snippet: snippet(value)
  });
}

function blankRange(out, from, to) {
  for (let i = from; i < to; i++) {
    if (out[i] !== '\n') out[i] = ' ';
  }
}

function stripMarkupAndCssComments(source) {
  const blank = match => match.replace(/[^\n]/g, ' ');
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);
}

function stripScriptComments(code, { stripStrings = false } = {}) {
  const out = code.split('');
  let i = 0;
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < code.length && code[i] !== '\n') i++;
      blankRange(out, start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i = Math.min(code.length, i + 2);
      blankRange(out, start, i);
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (code[i] === quote) {
          i++;
          break;
        }
        i++;
      }
      if (stripStrings) {
        blankRange(out, start + 1, Math.max(start + 1, i - 1));
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

function isTagNameBoundary(ch) {
  return !ch || ch === '>' || ch === '/' || /\s/.test(ch);
}

function findTagOpenEnd(source, start) {
  let quote = '';
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function findMatchingCloseTag(source, lower, tagName, fromIndex) {
  const openToken = `<${tagName}`;
  const closeToken = `</${tagName}`;
  let depth = 1;
  let i = fromIndex;
  while (i < source.length) {
    const nextLt = lower.indexOf('<', i);
    if (nextLt < 0) return null;
    if (tagName === 'template' && lower.startsWith('<!--', nextLt)) {
      const commentEnd = lower.indexOf('-->', nextLt + 4);
      if (commentEnd < 0) return null;
      i = commentEnd + 3;
      continue;
    }
    if (lower.startsWith(closeToken, nextLt) && isTagNameBoundary(lower[nextLt + closeToken.length])) {
      const closeEnd = source.indexOf('>', nextLt + closeToken.length);
      if (closeEnd < 0) return null;
      depth--;
      if (depth === 0) {
        return { start: nextLt, end: closeEnd + 1 };
      }
      i = closeEnd + 1;
      continue;
    }
    if (tagName === 'template' && lower.startsWith(openToken, nextLt) && isTagNameBoundary(lower[nextLt + openToken.length])) {
      const openEnd = findTagOpenEnd(source, nextLt + openToken.length);
      if (openEnd < 0) return null;
      if (source[openEnd - 1] !== '/') depth++;
      i = openEnd + 1;
      continue;
    }
    i = nextLt + 1;
  }
  return null;
}

function extractVueSections(source) {
  const scripts = [];
  const styles = [];
  const templates = [];
  const lower = source.toLowerCase();
  const buckets = { script: scripts, style: styles, template: templates };
  let i = 0;

  while (i < source.length) {
    const nextLt = lower.indexOf('<', i);
    if (nextLt < 0) break;
    if (lower.startsWith('<!--', nextLt)) {
      const commentEnd = lower.indexOf('-->', nextLt + 4);
      if (commentEnd < 0) break;
      i = commentEnd + 3;
      continue;
    }

    let matchedTag = '';
    for (const tagName of ['script', 'style', 'template']) {
      if (lower.startsWith(`<${tagName}`, nextLt) && isTagNameBoundary(lower[nextLt + tagName.length + 1])) {
        matchedTag = tagName;
        break;
      }
    }
    if (!matchedTag) {
      i = nextLt + 1;
      continue;
    }

    const openEnd = findTagOpenEnd(source, nextLt + matchedTag.length + 1);
    if (openEnd < 0) break;
    if (source[openEnd - 1] === '/') {
      i = openEnd + 1;
      continue;
    }
    const contentStart = openEnd + 1;
    const close = findMatchingCloseTag(source, lower, matchedTag, contentStart);
    if (!close) break;
    buckets[matchedTag].push({
      content: source.slice(contentStart, close.start),
      offset: contentStart
    });
    i = close.end;
  }
  return { scripts, styles, templates };
}

function getScriptRegions(source, ext) {
  if (ext === '.vue') {
    return extractVueSections(source).scripts;
  }
  if (ext === '.ts' || ext === '.js' || ext === '.mjs') {
    return [{ content: source, offset: 0 }];
  }
  return [];
}

function defaultHasTsSibling(absFile, specifier) {
  const tsPath = path.resolve(path.dirname(absFile), specifier.replace(/\.js$/, '.ts'));
  return existsSync(tsPath);
}

function lintPackageJson(source, file, issues) {
  try {
    const pkg = JSON.parse(source);
    const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
    for (const section of sections) {
      const deps = pkg?.[section];
      if (!deps || typeof deps !== 'object') continue;
      for (const name of Object.keys(deps)) {
        if (name === '@tauri-apps/api' || name.startsWith('@tauri-apps/api/')) {
          const idx = source.indexOf(`"${name}"`);
          addIssue(
            issues,
            source,
            file,
            idx >= 0 ? idx : 0,
            '禁止依赖 @tauri-apps/api，请改用 window.__TAURI__ 或 @tauri-apps/plugin-*。',
            `${section}: ${name}`
          );
        }
      }
    }
  } catch {
    // 非法 JSON 交给构建或包工具报错
  }
}

function stripRustComments(source) {
  const out = source.split('');
  let i = 0;
  let blockDepth = 0;
  let inString = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (blockDepth > 0) {
      if (ch === '/' && next === '*') {
        blockDepth++;
        blankRange(out, i, i + 2);
        i += 2;
        continue;
      }
      if (ch === '*' && next === '/') {
        blockDepth--;
        blankRange(out, i, i + 2);
        i += 2;
        continue;
      }
      if (ch !== '\n') out[i] = ' ';
      i++;
      continue;
    }

    if (inString) {
      if (ch === '\\' && i + 1 < source.length) {
        i += 2;
        continue;
      }
      if (ch === '"') {
        inString = false;
      }
      i++;
      continue;
    }

    // 保留 Rust 生命周期（如 &'static str）里的单引号，只识别双引号字符串与注释
    if (ch === '"') {
      inString = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      blankRange(out, start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      blockDepth = 1;
      blankRange(out, i, i + 2);
      i += 2;
      continue;
    }
    i++;
  }

  return out.join('');
}

export function lintArchitectureSource(source, file = '<inline>', options = {}) {
  const normalized = normalizeRelPath(file);
  const ext = path.extname(normalized).toLowerCase();
  const baseName = path.basename(normalized);
  const issues = [];

  if (baseName === 'package.json') {
    lintPackageJson(source, file, issues);
    return issues;
  }

  // 16. src-tauri/src/ 中下载的 Hugging Face 资产 URL 不得指向可变分支 /resolve/main/
  if (normalized.startsWith('src-tauri/src/') && ext === '.rs') {
    const rustNoComments = stripRustComments(source);
    const mutableHfUrlRe = /https:\/\/huggingface\.co\/[^\s"'`]+\/resolve\/main\//g;
    for (const match of rustNoComments.matchAll(mutableHfUrlRe)) {
      addIssue(
        issues,
        source,
        file,
        match.index,
        'src-tauri/src/ 中的 Hugging Face 下载地址不得指向可变分支 /resolve/main/，请钉死到 40 位不可变 commit SHA。',
        match[0]
      );
    }
    return issues;
  }

  const isSrc = normalized.startsWith('src/');
  const isTests = normalized.startsWith('tests/');
  const isService = normalized.startsWith('src/services/');
  const isComponent = normalized.startsWith('src/components/') && ext === '.vue';
  const scriptRegions = getScriptRegions(source, ext);
  const hasTsSibling = options.hasTsSibling
    ?? (specifier => (options.absFile ? defaultHasTsSibling(options.absFile, specifier) : false));

  for (const region of scriptRegions) {
    const codeNoComments = stripScriptComments(region.content);
    const codeNoStrings = stripScriptComments(region.content, { stripStrings: true });

    // 1. src/services/ 不得依赖 vue / pinia
    if (isService) {
      const vuePiniaRe = /(?:^|[\n;])\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\bfrom\s*)?(['"])(vue|pinia)\1|(?:import|require)\s*\(\s*(['"])(vue|pinia)\3\s*\)/g;
      for (const match of codeNoComments.matchAll(vuePiniaRe)) {
        const pkgName = match[2] || match[4];
        addIssue(
          issues,
          source,
          file,
          region.offset + match.index,
          `src/services/ 不得依赖 ${pkgName}，请将响应式逻辑移至 src/stores/ 或 src/composables/。`,
          match[0]
        );
      }
    }

    // 2. 指向 .ts 模块的相对导入必须写 .ts 后缀
    if (isSrc || isTests) {
      const importJsRe = /\bfrom\s*(['"])(\.\.?\/[^'"]+?\.js)\1|\bimport\s*\(\s*(['"])(\.\.?\/[^'"]+?\.js)\3\s*\)|(?:^|\n)\s*import\s*(['"])(\.\.?\/[^'"]+?\.js)\5/g;
      for (const match of codeNoComments.matchAll(importJsRe)) {
        const specifier = match[2] || match[4] || match[6];
        if (specifier && hasTsSibling(specifier, normalized)) {
          const replacement = specifier.replace(/\.js$/, '.ts');
          addIssue(
            issues,
            source,
            file,
            region.offset + match.index,
            `指向 .ts 模块的相对导入必须写 .ts 后缀（兼容 Node --experimental-strip-types），请改为 ${replacement}。`,
            match[0]
          );
        }
      }
    }

    if (isSrc) {
      // 3. src/ 不得引入 @tauri-apps/api
      const tauriApiRe = /\b(?:from\s*|import\s*\(\s*|require\s*\(\s*|^\s*import\s*)(['"])(@tauri-apps\/api(?:\/[^'"]*)?)\1/gm;
      for (const match of codeNoComments.matchAll(tauriApiRe)) {
        addIssue(
          issues,
          source,
          file,
          region.offset + match.index,
          '禁止依赖 @tauri-apps/api，请改用 window.__TAURI__ 或 @tauri-apps/plugin-*。',
          match[0]
        );
      }

      // 4. 禁止调用浏览器 alert() / confirm()
      const alertConfirmRe = /(?<![.\w$])(?:window\.|globalThis\.)?(alert|confirm)\s*\(/g;
      for (const match of codeNoStrings.matchAll(alertConfirmRe)) {
        const before = codeNoStrings.slice(Math.max(0, match.index - 24), match.index);
        if (/\b(?:function|async)\s*$/.test(before)) continue;
        addIssue(
          issues,
          source,
          file,
          region.offset + match.index,
          '禁止使用 alert() / confirm()，破坏性确认请走 useShelfDialogs()（MobileBottomSheet / DesktopIsland），可恢复错误请记录到 console。',
          match[0]
        );
      }

      // 9. 禁止绕过 theme store 直接写根节点主题属性
      if (normalized !== THEME_OWNER_FILE) {
        const rootThemeRe = /documentElement\.dataset\.(?:theme|mode|black)\s*=|documentElement\.setAttribute\(\s*['"]data-(?:theme|mode|black)['"]/g;
        for (const match of codeNoComments.matchAll(rootThemeRe)) {
          addIssue(
            issues,
            source,
            file,
            region.offset + match.index,
            '禁止绕过 theme store 直接写根节点主题属性，请调用 useThemeStore() 的 setThemeColor / setSurfaceMode / setPureBlackMode。',
            match[0]
          );
        }
      }
    }
  }

  if (isSrc) {
    const markupClean = stripMarkupAndCssComments(source);
    const vueSections = ext === '.vue' ? extractVueSections(source) : null;

    // 5. 禁止对 --md-* CSS 变量使用 Tailwind /NN 透明度修饰符
    const twVarAlphaRe = /\b(?:bg|text|border|ring|fill|stroke|from|via|to|outline|decoration|divide|accent|caret|shadow)-\[var\(--md-[^\]]+\)\]\/\d+/g;
    for (const match of markupClean.matchAll(twVarAlphaRe)) {
      addIssue(
        issues,
        source,
        file,
        match.index,
        'Tailwind 对 CSS 变量加 /NN 透明度修饰会失效，请改用 color-mix(in oklab, var(--md-...) NN%, transparent)。',
        match[0]
      );
    }

    // 6. 允许列表之外不得新增遗留 CSS 别名
    if (!LEGACY_ALIAS_ALLOWLIST.has(normalized)) {
      const scanText = ext === '.vue' || ext === '.css'
        ? markupClean
        : stripScriptComments(source);
      for (const match of scanText.matchAll(/--(?:brand-|bg-|fg-|border-line)[\w-]*/g)) {
        addIssue(
          issues,
          source,
          file,
          match.index,
          '禁止在新文件中使用遗留别名（--brand-* / --bg-* / --fg-* / --border-line），请改用 --md-* token（见 src/assets/styles/tokens.css）。',
          match[0]
        );
      }
    }

    // 7. MobileBottomSheet 挂载与历史 sheet 类名守卫
    if (isComponent && vueSections) {
      for (const tpl of vueSections.templates) {
        const cleanTpl = stripMarkupAndCssComments(tpl.content);
        const vIfOpenRe = /<MobileBottomSheet\b[^>]*\bv-if\s*=\s*(['"])[^'"]*\bopen\b[^'"]*\1/g;
        for (const match of cleanTpl.matchAll(vIfOpenRe)) {
          addIssue(
            issues,
            source,
            file,
            tpl.offset + match.index,
            '禁止 <MobileBottomSheet v-if="open">，请保持挂载并通过 :open 控制进出场（允许 v-if="isCompact" 端分流）。',
            match[0]
          );
        }
      }
      for (const match of markupClean.matchAll(/\b(?:md-bottom-sheet|md-sheet-(?:enter|leave)-active)\b/g)) {
        addIssue(
          issues,
          source,
          file,
          match.index,
          '禁止使用历史类 .md-bottom-sheet 或 .md-sheet-enter/leave-active，请复用 MobileBottomSheet.vue 与 useSheetSpring()。',
          match[0]
        );
      }
    }

    // 8. z-index 阶梯守卫（仅允许 canvas.css 的 .surface-reveal 使用 9999）
    if ((ext === '.vue' || ext === '.css') && !Z_INDEX_EXEMPT_FILES.has(normalized)) {
      const scanRegions = vueSections
        ? [...vueSections.templates, ...vueSections.styles]
        : [{ content: source, offset: 0 }];
      for (const region of scanRegions) {
        const cleanRegion = stripMarkupAndCssComments(region.content);
        for (const match of cleanRegion.matchAll(/z-index\s*:\s*(\d+)|z-\[(\d+)\]/g)) {
          const value = Number(match[1] ?? match[2]);
          if (value > 65) {
            addIssue(
              issues,
              source,
              file,
              region.offset + match.index,
              '禁止新增超过 65 的私有 z-index，请沿用现有阶梯（20/25/30/31/35/40/44/45/50/60/65）或使用 MobileBottomSheet 原生 <dialog> top layer。',
              match[0]
            );
          }
        }
      }
    }

    // 10. 允许列表之外不得新增自定义原生滚动条样式
    if ((ext === '.vue' || ext === '.css') && !CUSTOM_SCROLLBAR_ALLOWLIST.has(normalized)) {
      const scanRegions = vueSections
        ? vueSections.styles
        : [{ content: source, offset: 0 }];
      for (const region of scanRegions) {
        const cleanRegion = stripMarkupAndCssComments(region.content);
        for (const match of cleanRegion.matchAll(/scrollbar-width\s*:\s*(?:thin|auto)\b|::-webkit-scrollbar-thumb\b/g)) {
          addIssue(
            issues,
            source,
            file,
            region.offset + match.index,
            '新增可滚动容器应隐藏原生滚动条（使用 .no-scrollbar 或 scrollbar-width: none），桌面端需滚动条时统一接入 DesktopScrollbar.vue。',
            match[0]
          );
        }
      }
    }

    if (isComponent && vueSections) {
      // 11. 定义 CSS transition / animation 的组件必须补充 prefers-reduced-motion 降级分支
      if (!REDUCED_MOTION_ALLOWLIST.has(normalized) && vueSections.styles.length) {
        const combinedStyles = vueSections.styles.map(s => stripMarkupAndCssComments(s.content)).join('\n');
        const motionMatch = combinedStyles.match(/\b(?:transition|animation)\s*:(?!\s*none\b)/);
        if (motionMatch && !/prefers-reduced-motion/.test(combinedStyles)) {
          const firstStyle = vueSections.styles[0];
          addIssue(
            issues,
            source,
            file,
            firstStyle.offset,
            '定义 CSS transition / animation 的组件必须补充 @media (prefers-reduced-motion: reduce) 降级分支。',
            motionMatch[0]
          );
        }
      }

      // 12. 禁止使用 <div @click> / <span @click> 冒充交互按钮
      if (!PSEUDO_BUTTON_ALLOWLIST.has(normalized)) {
        for (const tpl of vueSections.templates) {
          const cleanTpl = stripMarkupAndCssComments(tpl.content);
          for (const match of cleanTpl.matchAll(/<(?:div|span)\b[^>]*@click\b/g)) {
            addIssue(
              issues,
              source,
              file,
              tpl.offset + match.index,
              '禁止使用 <div @click> / <span @click> 冒充交互按钮，请改用原生 <button type="button">。',
              match[0]
            );
          }
        }
      }

      // 13. 禁止用 <component :is="...MobileBottomSheet...SystemDialog"> 跨断点卸载重挂外壳
      if (!SHELL_SWAP_ALLOWLIST.has(normalized)) {
        for (const tpl of vueSections.templates) {
          const cleanTpl = stripMarkupAndCssComments(tpl.content);
          const swapRe = /:is\s*=\s*(['"])[^'"]*\b(?:MobileBottomSheet[^'"]*SystemDialog|SystemDialog[^'"]*MobileBottomSheet)\b[^'"]*\1/g;
          for (const match of cleanTpl.matchAll(swapRe)) {
            addIssue(
              issues,
              source,
              file,
              tpl.offset + match.index,
              '自适应抽屉应保持单个 <MobileBottomSheet desktop-side> 挂载，不要用 <component :is="... ? MobileBottomSheet : SystemDialog"> 跨断点卸载重挂外壳。',
              match[0]
            );
          }
        }
      }

      // 14. 禁止 closeLabel / backLabel / cancelLabel 直接写死未经过 t(...) 的中文字符串字面量
      for (const tpl of vueSections.templates) {
        const cleanTpl = stripMarkupAndCssComments(tpl.content);
        const staticLabelRe = /(?<![:\w-])(?:close-label|back-label|cancel-label)\s*=\s*(['"])[^'"]*[\u4e00-\u9fff][^'"]*\1/g;
        for (const match of cleanTpl.matchAll(staticLabelRe)) {
          addIssue(
            issues,
            source,
            file,
            tpl.offset + match.index,
            '弹窗 / 抽屉的 closeLabel / backLabel / cancelLabel 必须经由 t(...) 翻译，不要直接写死中文字符串字面量。',
            match[0]
          );
        }

        // 15. 胶囊按钮内不得直接写三元切换文案或相邻 v-if/v-else 切按钮，须使用 <MdStableLabel> 锁宽
        // MobileBottomSheet 的 #footer 插槽按钮默认满宽堆叠或 flex: 1 等分，不会随文案变宽而抖动，予以豁免
        const footerRanges = [];
        const cleanTplLower = cleanTpl.toLowerCase();
        for (const tplMatch of cleanTpl.matchAll(/<template\b[^>]*#footer\b[^>]*>/g)) {
          const openEnd = findTagOpenEnd(cleanTpl, tplMatch.index);
          if (openEnd < 0 || cleanTpl[openEnd - 1] === '/') continue;
          const close = findMatchingCloseTag(cleanTpl, cleanTplLower, 'template', openEnd + 1);
          if (close) {
            footerRanges.push([tplMatch.index, close.end]);
          }
        }
        const isInsideFooter = pos => footerRanges.some(([from, to]) => pos >= from && pos < to);

        const equalActionRanges = [];
        for (const divMatch of cleanTpl.matchAll(/<div\b[^>]*\bmd-mobile-sheet-actions\b[^>]*>/g)) {
          const openEnd = findTagOpenEnd(cleanTpl, divMatch.index);
          if (openEnd < 0 || cleanTpl[openEnd - 1] === '/') continue;
          const close = findMatchingCloseTag(cleanTpl, cleanTplLower, 'div', openEnd + 1);
          if (close) {
            equalActionRanges.push([divMatch.index, close.end]);
          }
        }
        const isInsideEqualActions = pos => equalActionRanges.some(([from, to]) => pos >= from && pos < to);

        const pillBtnRe = /<button\b[^>]*\bmd-(?:filled|tonal|text)-button\b[^>]*>[\s\S]*?<\/button>/g;
        const pillButtons = [];
        for (const match of cleanTpl.matchAll(pillBtnRe)) {
          const start = match.index;
          if (isInsideFooter(start)) continue;
          const full = match[0];
          const openEnd = findTagOpenEnd(full, 0);
          const openTag = openEnd >= 0 ? full.slice(0, openEnd + 1) : full;
          const body = openEnd >= 0 ? full.slice(openEnd + 1, full.length - '</button>'.length) : '';
          const end = start + full.length;
          pillButtons.push({ full, openTag, body, start, end });

          const hasStableLabel = /<MdStableLabel\b/.test(body);
          const hasDynamicTernary = /\{\{[\s\S]*?\?[\s\S]*?:[\s\S]*?\}\}/.test(body);
          if (hasDynamicTernary && !hasStableLabel) {
            // 等宽布局容器（如 .md-mobile-sheet-actions）已由 flex: 1 锁定按钮宽度，不误报
            if (!isInsideEqualActions(start)) {
              addIssue(
                issues,
                source,
                file,
                tpl.offset + start,
                '胶囊按钮内不得直接用三元表达式切换文案（会导致宽度抖动），请改用 <MdStableLabel :label="..." :candidates="[...]" /> 锁定全状态最大宽度。',
                full
              );
            }
          }
        }

        for (let i = 1; i < pillButtons.length; i++) {
          const prev = pillButtons[i - 1];
          const curr = pillButtons[i];
          const between = cleanTpl.slice(prev.end, curr.start);
          if (/^\s*$/.test(between) && /\bv-if\s*=/.test(prev.openTag) && /\bv-else(?:-if)?\b/.test(curr.openTag)) {
            addIssue(
              issues,
              source,
              file,
              tpl.offset + prev.start,
              '禁止用相邻 v-if / v-else 切换同一位置的胶囊按钮（会导致宽度跳动与焦点丢失），请合并为单个按钮并用 <MdStableLabel> 锁定宽度。',
              `${prev.openTag} ... ${curr.openTag}`
            );
          }
        }
      }
      for (const region of vueSections.scripts) {
        const codeNoComments = stripScriptComments(region.content);
        const propLabelRe = /\b(?:closeLabel|backLabel|cancelLabel)\s*:\s*(['"])[^'"]*[\u4e00-\u9fff][^'"]*\1/g;
        for (const match of codeNoComments.matchAll(propLabelRe)) {
          addIssue(
            issues,
            source,
            file,
            region.offset + match.index,
            '弹窗 / 抽屉的 closeLabel / backLabel / cancelLabel 必须经由 t(...) 翻译，不要直接写死中文字符串字面量。',
            match[0]
          );
        }
      }
    }
  }

  return issues;
}

async function collectFiles(dir, extensions) {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectFiles(fullPath, extensions));
    } else if (extensions.has(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }
  return files;
}

export async function checkArchitecture(rootDir = ROOT) {
  const [srcFiles, testFiles, rustFiles] = await Promise.all([
    collectFiles(path.join(rootDir, 'src'), SRC_EXTENSIONS),
    collectFiles(path.join(rootDir, 'tests'), TEST_EXTENSIONS),
    collectFiles(path.join(rootDir, 'src-tauri', 'src'), RUST_EXTENSIONS)
  ]);
  const pkgPath = path.join(rootDir, 'package.json');
  const allFiles = existsSync(pkgPath)
    ? [pkgPath, ...srcFiles, ...testFiles, ...rustFiles]
    : [...srcFiles, ...testFiles, ...rustFiles];

  const issues = [];
  for (const absFile of allFiles) {
    const source = await readFile(absFile, 'utf8');
    const rel = normalizeRelPath(path.relative(rootDir, absFile));
    issues.push(...lintArchitectureSource(source, rel, { absFile }));
  }
  return issues;
}

async function main() {
  const issues = await checkArchitecture();
  if (!issues.length) {
    console.log('[HOMURA] 架构与样式守卫检查通过');
    return;
  }

  console.error('\n[HOMURA] 架构与样式守卫检查未通过：');
  for (const issue of issues) {
    console.error(`  ${issue.file}:${issue.line}  ${issue.rule}`);
    console.error(`    ${issue.snippet}`);
  }
  console.error('');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(err => {
    console.error('[HOMURA] 架构与样式守卫检查失败：', err);
    process.exitCode = 1;
  });
}
