/* ============================================================================
   HOMURA · 浏览器原生 title 守卫
   ----------------------------------------------------------------------------
   防止组件重新引入会触发浏览器原生气泡（native tooltip）的 title 属性：
   1. 禁止在 src/ 与 stories/ 模板中的原生 HTML/SVG 元素上使用 title / :title / v-bind:title。
   2. 禁止在透传属性至原生元素的组件（MdIconButton、MdSwitch）及动态原生 <component> 上使用 title。
   3. 自动放行声明了语义标题 prop 的组件（如 SystemDialog、MobileBottomSheet、StoryCard 等）。
   4. 如确需例外，可在目标行或前一行添加注释 homura-allow-native-title。
   由 npm run build:vite 自动执行，也可单独运行 npm run check:native-title。
   ========================================================================== */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const SCAN_DIRS = [path.join(ROOT, 'src'), path.join(ROOT, 'stories')];
const SOURCE_EXTENSIONS = new Set(['.vue', '.ts', '.js']);
const ALLOW_MARKER = 'homura-allow-native-title';
const PASSTHROUGH_COMPONENTS = new Set(['MdIconButton', 'MdSwitch']);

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

function collectAllowLines(source) {
  const allowed = new Set();
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].includes(ALLOW_MARKER)) {
      allowed.add(i + 1);
      allowed.add(i + 2);
    }
  }
  return allowed;
}

function addIssue(issues, allowLines, source, file, index, rule, value) {
  const line = lineNumber(source, index);
  if (allowLines.has(line)) return;
  issues.push({ file, line, rule, snippet: snippet(value) });
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ' '));
}

function extractVueTemplate(source) {
  const start = source.indexOf('<template');
  if (start < 0) return null;
  const openEnd = source.indexOf('>', start);
  if (openEnd < 0) return null;
  const closeStart = source.lastIndexOf('</template>');
  if (closeStart < 0 || closeStart <= openEnd) return null;
  return { content: source.slice(openEnd + 1, closeStart), offset: openEnd + 1 };
}

function extractStoryTemplates(source) {
  const blocks = [];
  const regex = /\btemplate\s*:\s*`([\s\S]*?)`/g;
  let match;
  while ((match = regex.exec(source)) !== null) {
    const bodyStart = match.index + match[0].indexOf('`') + 1;
    blocks.push({ content: match[1], offset: bodyStart });
  }
  return blocks;
}

function scanOpeningTags(html) {
  const clean = stripHtmlComments(html);
  const tags = [];
  let i = 0;
  while (i < clean.length) {
    if (clean[i] !== '<') {
      i++;
      continue;
    }
    const next = clean[i + 1];
    if (!next || !/[a-zA-Z]/.test(next)) {
      i++;
      continue;
    }
    const start = i;
    let nameEnd = i + 1;
    while (nameEnd < clean.length && /[a-zA-Z0-9_-]/.test(clean[nameEnd])) nameEnd++;
    const tagName = clean.slice(i + 1, nameEnd);
    let j = nameEnd;
    let quote = '';
    while (j < clean.length) {
      const ch = clean[j];
      if (quote) {
        if (ch === '\\') {
          j += 2;
          continue;
        }
        if (ch === quote) quote = '';
      } else {
        if (ch === '\'' || ch === '"') quote = ch;
        else if (ch === '>') {
          j++;
          break;
        }
      }
      j++;
    }
    tags.push({ tagName, raw: clean.slice(start, j), index: start });
    i = j;
  }
  return tags;
}

function isNativeTag(tagName) {
  if (!tagName) return false;
  if (tagName === 'component' || tagName === 'slot' || tagName === 'template') return false;
  return /^[a-z][a-z0-9]*$/.test(tagName);
}

function isNativeDynamicComponent(tag) {
  if (tag.tagName !== 'component') return false;
  return /(?:\s|^)(?::|v-bind:)?is\s*=\s*(?:"[^"]*(?:'(?:button|a|div|span|p|input)'|MdIconButton|MdSwitch)[^"]*"|'[^']*(?:"(?:button|a|div|span|p|input)"|MdIconButton|MdSwitch)[^']*')/.test(tag.raw);
}

export function lintNativeTitle(source, file = '<inline>') {
  const ext = path.extname(file).toLowerCase() || '.vue';
  const allowLines = collectAllowLines(source);
  const issues = [];
  const blocks = [];

  if (ext === '.vue') {
    const tpl = extractVueTemplate(source);
    if (tpl) blocks.push(tpl);
  } else if (ext === '.ts' || ext === '.js') {
    blocks.push(...extractStoryTemplates(source));
  }

  const titleAttrRegex = /(?:^|\s)((?::|v-bind:)?title)\s*=\s*(?:"[^"]*"|'[^']*')/s;

  for (const block of blocks) {
    const tags = scanOpeningTags(block.content);
    for (const tag of tags) {
      const match = tag.raw.match(titleAttrRegex);
      if (!match) continue;

      if (isNativeTag(tag.tagName)) {
        addIssue(
          issues,
          allowLines,
          source,
          file,
          block.offset + tag.index,
          `禁止在原生 <${tag.tagName}> 上使用浏览器原生 ${match[1]} 属性`,
          tag.raw
        );
      } else if (PASSTHROUGH_COMPONENTS.has(tag.tagName)) {
        addIssue(
          issues,
          allowLines,
          source,
          file,
          block.offset + tag.index,
          `禁止在透传组件 <${tag.tagName}> 上使用会渲染为原生气泡的 ${match[1]} 属性`,
          tag.raw
        );
      } else if (isNativeDynamicComponent(tag)) {
        addIssue(
          issues,
          allowLines,
          source,
          file,
          block.offset + tag.index,
          `禁止在渲染为原生元素的动态 <component> 上使用 ${match[1]} 属性`,
          tag.raw
        );
      }
    }
  }

  return issues;
}

async function collectSourceFiles(dir) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectSourceFiles(fullPath));
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name))) {
      files.push(fullPath);
    }
  }
  return files;
}

export async function checkNativeTitle() {
  const files = [];
  for (const dir of SCAN_DIRS) {
    files.push(...await collectSourceFiles(dir));
  }
  const issues = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    issues.push(...lintNativeTitle(source, path.relative(ROOT, file)));
  }
  return issues;
}

async function main() {
  const issues = await checkNativeTitle();
  if (!issues.length) {
    console.log('[HOMURA] 原生 title 守卫检查通过');
    return;
  }

  console.error('\n[HOMURA] 原生 title 守卫检查未通过：');
  for (const issue of issues) {
    console.error(`  ${issue.file}:${issue.line}  ${issue.rule}`);
    console.error(`    ${issue.snippet}`);
  }
  console.error('\n请勿在原生元素或透传组件上使用浏览器原生 title 属性；需要悬停提示请使用自定义 Tooltip，需要无障碍名称请使用 aria-label。\n');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(err => {
    console.error('[HOMURA] 原生 title 守卫检查失败：', err);
    process.exitCode = 1;
  });
}
