/* ============================================================================
   HOMURA · 自动聚焦守卫
   ----------------------------------------------------------------------------
   防止弹窗 / 抽屉 / 按钮在非键盘触发下残留焦点框或自动聚焦关闭按钮：
   1. 禁止在非文本输入元素（如 button / checkbox / 非文本 input）上使用 autofocus。
   2. MouseEvent / PointerEvent 点击处理函数不得无条件聚焦触发按钮本身（需守卫 detail === 0）。
   3. 调用原生 dialog.showModal() 的组件必须提供 tabindex="-1" 焦点容器与重定向，
      且不得在打开瞬间直接聚焦关闭 / 取消 / 返回按钮。
   4. 守卫 SystemDialog.vue 与 sheetDialogs.ts 的核心焦点隔离与 opener 过滤逻辑。
   由 npm run build:vite 自动执行，也可单独运行 npm run check:auto-focus。
   ========================================================================== */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const SOURCE_DIR = path.join(ROOT, 'src');
const SOURCE_EXTENSIONS = new Set(['.vue', '.ts', '.js']);
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'email', 'password', 'number']);
const ALLOW_MARKER = 'homura-allow-focus';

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
  issues.push({
    file,
    line,
    rule,
    snippet: snippet(value)
  });
}

function stripScriptCommentsAndStrings(code) {
  const out = code.split('');
  let i = 0;
  const blank = (from, to) => {
    for (let k = from; k < to; k++) {
      if (out[k] !== '\n') out[k] = ' ';
    }
  };
  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < code.length && code[i] !== '\n') i++;
      blank(start, i);
      continue;
    }
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < code.length && !(code[i] === '*' && code[i + 1] === '/')) i++;
      i = Math.min(code.length, i + 2);
      blank(start, i);
      continue;
    }
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch;
      const start = i + 1;
      i++;
      while (i < code.length) {
        if (code[i] === '\\') {
          i += 2;
          continue;
        }
        if (quote === '`' && code[i] === '$' && code[i + 1] === '{') {
          blank(start, i + 2);
          i += 2;
          let depth = 1;
          while (i < code.length && depth > 0) {
            if (code[i] === '{') depth++;
            else if (code[i] === '}') depth--;
            i++;
          }
          continue;
        }
        if (code[i] === quote) {
          blank(start, i);
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return out.join('');
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/g, match => match.replace(/[^\n]/g, ' '));
}

function isTagNameBoundary(ch) {
  return !ch || ch === '>' || ch === '/' || /\s/.test(ch);
}

function findBlockOpenEnd(source, start) {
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

function extractSections(source, ext) {
  if (ext === '.ts' || ext === '.js') {
    return { templates: [], scripts: [{ content: source, offset: 0 }], styles: [] };
  }
  const templates = [];
  const scripts = [];
  const styles = [];
  const lower = source.toLowerCase();
  const masked = source.split('');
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

    let tag = '';
    if (lower.startsWith('<script', nextLt) && isTagNameBoundary(lower[nextLt + 7])) {
      tag = 'script';
    } else if (lower.startsWith('<style', nextLt) && isTagNameBoundary(lower[nextLt + 6])) {
      tag = 'style';
    }
    if (!tag) {
      i = nextLt + 1;
      continue;
    }

    const openEnd = findBlockOpenEnd(source, nextLt + tag.length + 1);
    if (openEnd < 0) break;
    if (source[openEnd - 1] === '/') {
      i = openEnd + 1;
      continue;
    }

    const contentStart = openEnd + 1;
    const closeToken = `</${tag}`;
    let searchAt = contentStart;
    let closeStart = -1;
    let closeEnd = -1;
    while (searchAt < source.length) {
      const pos = lower.indexOf(closeToken, searchAt);
      if (pos < 0) break;
      if (isTagNameBoundary(lower[pos + closeToken.length])) {
        const gt = source.indexOf('>', pos + closeToken.length);
        if (gt >= 0) {
          closeStart = pos;
          closeEnd = gt + 1;
        }
        break;
      }
      searchAt = pos + closeToken.length;
    }
    if (closeStart < 0) break;

    const content = source.slice(contentStart, closeStart);
    if (tag === 'script') scripts.push({ content, offset: contentStart });
    else styles.push({ content, offset: contentStart });
    for (let k = nextLt; k < closeEnd; k++) {
      if (masked[k] !== '\n') masked[k] = ' ';
    }
    i = closeEnd;
  }

  if (ext === '.vue' || ext === '.html') {
    templates.push({ content: masked.join(''), offset: 0 });
  }
  return { templates, scripts, styles };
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
    const tagName = clean.slice(i + 1, nameEnd).toLowerCase();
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

function lintTemplateAutofocus(tags, issues, allowLines, source, file) {
  for (const tag of tags) {
    if (!/(?:^|\s)(?::|v-bind:)?autofocus(?:\s*=|\s|>|\/)/i.test(tag.raw)) continue;
    if (tag.tagName === 'textarea') continue;
    if (tag.tagName === 'input') {
      const typeMatch = tag.raw.match(/\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s/>]+))/i);
      const inputType = (typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3] ?? '').toLowerCase();
      if (TEXT_INPUT_TYPES.has(inputType)) continue;
    }
    addIssue(
      issues,
      allowLines,
      source,
      file,
      tag.index,
      '禁止在非文本输入元素上使用 autofocus',
      tag.raw
    );
  }
}

function lintTemplateClickFocus(tags, issues, allowLines, source, file) {
  const clickAttr = /\s(?:@click|v-on:click)(?:\.[a-z]+)*\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (const tag of tags) {
    let match;
    while ((match = clickAttr.exec(tag.raw)) !== null) {
      const expr = match[1] ?? match[2] ?? '';
      if (!/currentTarget\??\.focus\s*\(/.test(expr)) continue;
      if (/\bdetail\s*===\s*0\b|\bdetail\s*==\s*0\b|!\s*\$?event\.detail\b/.test(expr)) continue;
      addIssue(
        issues,
        allowLines,
        source,
        file,
        tag.index + match.index,
        '模板点击事件未守卫触发元素 focus()，可能留下焦点框',
        match[0]
      );
    }
  }
}

function findMatchingBrace(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function findMatchingParen(text, openIndex) {
  let depth = 0;
  for (let i = openIndex; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function isKeyboardDetailCondition(cond, paramName) {
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const eqZero = new RegExp(`\\b${escaped}\\??\\.detail\\s*===?\\s*0\\b|\\b0\\s*===?\\s*${escaped}\\??\\.detail\\b`);
  const notDetail = new RegExp(`!\\s*${escaped}\\??\\.detail\\b`);
  return eqZero.test(cond) || notDetail.test(cond);
}

function computeKeyboardGuardRanges(body, paramName) {
  const ranges = [];
  const ifRegex = /\bif\s*\(/g;
  let match;
  while ((match = ifRegex.exec(body)) !== null) {
    const parenOpen = body.indexOf('(', match.index);
    const parenClose = findMatchingParen(body, parenOpen);
    if (parenClose === -1) continue;
    const cond = body.slice(parenOpen + 1, parenClose);
    if (!isKeyboardDetailCondition(cond, paramName)) continue;

    let pos = parenClose + 1;
    while (pos < body.length && /\s/.test(body[pos])) pos++;
    if (body[pos] === '{') {
      const braceClose = findMatchingBrace(body, pos);
      if (braceClose !== -1) {
        ranges.push([pos, braceClose + 1]);
      }
    } else {
      const semi = body.indexOf(';', pos);
      const newline = body.indexOf('\n', pos);
      const end = semi !== -1 ? semi + 1 : newline !== -1 ? newline : body.length;
      ranges.push([pos, end]);
    }
  }
  return ranges;
}

function extractFunctionBlocks(cleanScript) {
  const blocks = [];
  const seenOpen = new Set();

  const fnDecl = /\bfunction\s+[A-Za-z_$][\w$]*\s*\(([^)]*)\)(?:\s*:\s*[^={]+)?\s*\{/g;
  let match;
  while ((match = fnDecl.exec(cleanScript)) !== null) {
    const openBrace = cleanScript.indexOf('{', match.index + match[0].length - 1);
    const closeBrace = findMatchingBrace(cleanScript, openBrace);
    if (closeBrace !== -1 && !seenOpen.has(openBrace)) {
      seenOpen.add(openBrace);
      blocks.push({ params: match[1], bodyStart: openBrace + 1, bodyEnd: closeBrace });
    }
  }

  const arrowDecl = /(?:const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(?:async\s*)?\(([^)]*)\)(?:\s*:\s*[^=>{]+)?\s*=>\s*\{/g;
  while ((match = arrowDecl.exec(cleanScript)) !== null) {
    const openBrace = cleanScript.indexOf('{', match.index + match[0].length - 1);
    const closeBrace = findMatchingBrace(cleanScript, openBrace);
    if (closeBrace !== -1 && !seenOpen.has(openBrace)) {
      seenOpen.add(openBrace);
      blocks.push({ params: match[1], bodyStart: openBrace + 1, bodyEnd: closeBrace });
    }
  }

  return blocks;
}

function extractClickEventParam(params) {
  const parts = params.split(',');
  for (const part of parts) {
    const typed = part.trim().match(/^([A-Za-z_$][\w$]*)\s*:\s*(?:MouseEvent|PointerEvent)\b/);
    if (typed) return typed[1];
  }
  return null;
}

function collectTriggerAliases(body, paramName) {
  const aliases = new Set();
  const escaped = paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const aliasRegex = new RegExp(
    `(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*${escaped}\\??\\.(?:currentTarget|target)\\b`,
    'g'
  );
  let match;
  while ((match = aliasRegex.exec(body)) !== null) {
    aliases.add(match[1]);
  }
  return aliases;
}

function lintScriptClickFocus(scriptContent, offset, issues, allowLines, source, file) {
  const clean = stripScriptCommentsAndStrings(scriptContent);
  const blocks = extractFunctionBlocks(clean);

  for (const block of blocks) {
    const paramName = extractClickEventParam(block.params);
    if (!paramName) continue;
    const body = clean.slice(block.bodyStart, block.bodyEnd);
    const aliases = collectTriggerAliases(body, paramName);
    const guardRanges = computeKeyboardGuardRanges(body, paramName);
    const escapedParam = paramName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const targets = [
      `${escapedParam}\\??\\.(?:currentTarget|target)`,
      ...[...aliases].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    ];
    const focusRegex = new RegExp(`\\b(?:${targets.join('|')})(?:\\s+as\\s+[\\w<>\\[\\]|\\s]+)?\\??\\.focus\\s*\\(`, 'g');
    let match;
    while ((match = focusRegex.exec(body)) !== null) {
      const pos = match.index;
      if (guardRanges.some(([start, end]) => pos >= start && pos < end)) continue;
      const absIndex = offset + block.bodyStart + pos;
      const rawLine = source.slice(absIndex).split('\n')[0];
      addIssue(
        issues,
        allowLines,
        source,
        file,
        absIndex,
        '点击事件未判断 detail === 0 就直接聚焦触发按钮，关闭弹层后会残留焦点框',
        rawLine
      );
    }
  }
}

function lintShowModalFocusGuard(source, scripts, issues, allowLines, file) {
  const showModalLocations = [];
  for (const script of scripts) {
    const clean = stripScriptCommentsAndStrings(script.content);
    for (const match of clean.matchAll(/\.showModal\s*\(/g)) {
      showModalLocations.push({ script, clean, index: match.index, absIndex: script.offset + match.index });
    }
  }
  if (!showModalLocations.length) return;

  const hasTabIndexMinusOne = /(?:tabindex\s*=\s*["']-1["']|:tabindex\s*=\s*["']-1["']|\.tabIndex\s*=\s*-1\b)/i.test(source);
  const hasContainerFocus = /\b(?:surfaceRef|sheetRef|sheet|dialogRef|dialog|rootRef|panelRef)[^;\n]*\.focus\s*\(/.test(source);

  if (!hasTabIndexMinusOne || !hasContainerFocus) {
    const first = showModalLocations[0];
    addIssue(
      issues,
      allowLines,
      source,
      file,
      first.absIndex,
      '使用 dialog.showModal() 必须搭配 tabindex="-1" 容器并重定向初始焦点，防止浏览器自动聚焦关闭按钮',
      source.slice(first.absIndex).split('\n')[0]
    );
  }

  for (const { script, clean, index } of showModalLocations) {
    const blocks = extractFunctionBlocks(clean);
    for (const block of blocks) {
      if (index < block.bodyStart || index >= block.bodyEnd) continue;
      const body = clean.slice(block.bodyStart, block.bodyEnd);
      const badBtnFocus = body.match(/\b(?:[A-Za-z_$][\w$]*)?(?:close|cancel|back)(?:Btn|Button)(?:Ref)?(?:\.value)?\??\.focus\s*\(/i);
      if (badBtnFocus) {
        const absIndex = script.offset + block.bodyStart + (badBtnFocus.index ?? 0);
        addIssue(
          issues,
          allowLines,
          source,
          file,
          absIndex,
          '打开原生模态框的函数内不得直接聚焦关闭/取消/返回按钮',
          source.slice(absIndex).split('\n')[0]
        );
      }
    }
  }
}

function lintCoreDialogInvariants(source, scripts, issues, allowLines, file) {
  const normalized = file.replace(/\\/g, '/');

  if (normalized === 'src/components/SystemDialog.vue' || normalized.endsWith('/SystemDialog.vue')) {
    if (!/class="system-dialog-surface"[^>]*\btabindex="-1"/.test(source)
      && !/\btabindex="-1"[^>]*class="system-dialog-surface"/.test(source)) {
      addIssue(issues, allowLines, source, file, 0, 'SystemDialog 必须保持 .system-dialog-surface 的 tabindex="-1"', '<div class="system-dialog-surface">');
    }
    if (!/surfaceRef\.value\??\.focus\s*\(/.test(source)) {
      addIssue(issues, allowLines, source, file, 0, 'SystemDialog 打开时必须将默认焦点重定向到 surfaceRef', 'surfaceRef.value?.focus');
    }
    if (!/\.system-dialog-surface:focus-visible[\s\S]{0,120}outline\s*:\s*(?:none|0)\b/.test(source)) {
      addIssue(issues, allowLines, source, file, 0, 'SystemDialog 的 .system-dialog-surface:focus-visible 必须抑制轮廓线', '.system-dialog-surface:focus-visible');
    }
  }

  if (normalized === 'src/services/sheetDialogs.ts' || normalized.endsWith('/sheetDialogs.ts')) {
    const clean = scripts.map(s => stripScriptCommentsAndStrings(s.content)).join('\n');
    if (!/\bopener\s*!==\s*document\.body\b/.test(clean)) {
      addIssue(issues, allowLines, source, file, 0, 'registerSheetDialog 必须过滤 document.body 避免误恢复焦点', 'opener !== document.body');
    }
  }
}

export function lintAutoFocus(source, file = '<inline>') {
  const ext = path.extname(file).toLowerCase() || '.vue';
  const allowLines = collectAllowLines(source);
  const issues = [];
  const { templates, scripts } = extractSections(source, ext);

  for (const tpl of templates) {
    const tags = scanOpeningTags(tpl.content);
    lintTemplateAutofocus(tags, issues, allowLines, source, file);
    lintTemplateClickFocus(tags, issues, allowLines, source, file);
  }

  for (const script of scripts) {
    lintScriptClickFocus(script.content, script.offset, issues, allowLines, source, file);
  }

  lintShowModalFocusGuard(source, scripts, issues, allowLines, file);
  lintCoreDialogInvariants(source, scripts, issues, allowLines, file);

  return issues;
}

async function collectSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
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

export async function checkAutoFocus() {
  const files = [
    path.join(ROOT, 'index.html'),
    ...await collectSourceFiles(SOURCE_DIR)
  ];
  const issues = [];
  for (const file of files) {
    const source = await readFile(file, 'utf8');
    issues.push(...lintAutoFocus(source, path.relative(ROOT, file)));
  }
  return issues;
}

async function main() {
  const issues = await checkAutoFocus();
  if (!issues.length) {
    console.log('[HOMURA] 自动聚焦检查通过');
    return;
  }

  console.error('\n[HOMURA] 自动聚焦检查未通过：');
  for (const issue of issues) {
    console.error(`  ${issue.file}:${issue.line}  ${issue.rule}`);
    console.error(`    ${issue.snippet}`);
  }
  console.error('\n请勿在非文本控件使用 autofocus，点击触发弹层时仅在 event.detail === 0 键盘触发时聚焦触发器，原生 showModal() 须将初始焦点重定向到 tabindex="-1" 容器。\n');
  process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(err => {
    console.error('[HOMURA] 自动聚焦检查失败：', err);
    process.exitCode = 1;
  });
}
