/* ============================================================================
   HOMURA · EPUB 样式清洗与三层样式表
   ----------------------------------------------------------------------------
   为 Shadow DOM + CSS Multi-column 阅读画布清洗 EPUB 原书 CSS 与内联 style：
   - 剔除外部资源请求（@import、远程 url()）、脱离文档流定位（position: fixed/sticky）、
     视口尺寸单位（vh/vw，会撑破多栏高度）及 !important；
   - 将 html / body / :root 选择器重映射到 Shadow DOM 内的 .epub-doc 容器；
   - 提供 Base Reset（Layer 1）与 User Override（Layer 3）构建器，与原书样式（Layer 2）
     分层组合，兼顾精排还原与用户主题/字号调节。
   ========================================================================== */

const ALLOWED_CSS_PROPERTIES = new Set([
  // 排版与文字
  'text-align', 'text-align-last', 'text-indent', 'text-decoration',
  'text-decoration-line', 'text-decoration-style', 'text-decoration-color',
  'text-decoration-thickness', 'text-underline-offset', 'text-transform',
  'font-size', 'font-weight', 'font-style', 'font-variant', 'font-family',
  'line-height', 'letter-spacing', 'word-spacing', 'white-space',
  'vertical-align', 'writing-mode', 'text-orientation', 'text-combine-upright',
  'ruby-position', 'ruby-align', 'direction', 'unicode-bidi',
  'hyphens', 'word-break', 'overflow-wrap', 'word-wrap', 'hanging-punctuation',
  // 盒模型与分栏
  'display', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'margin-block', 'margin-block-start', 'margin-block-end',
  'margin-inline', 'margin-inline-start', 'margin-inline-end',
  'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'padding-block', 'padding-block-start', 'padding-block-end',
  'padding-inline', 'padding-inline-start', 'padding-inline-end',
  'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height',
  'box-sizing', 'float', 'clear',
  'break-before', 'break-after', 'break-inside',
  'page-break-before', 'page-break-after', 'page-break-inside',
  'orphans', 'widows',
  // 边框与分隔线（版权页/目录页底线）
  'border', 'border-top', 'border-right', 'border-bottom', 'border-left',
  'border-width', 'border-style', 'border-color',
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
  'border-radius', 'border-collapse', 'border-spacing',
  // 列表与表格
  'list-style', 'list-style-type', 'list-style-position',
  'table-layout', 'caption-side', 'empty-cells',
  // 颜色与可见性
  'color', 'background-color', 'opacity', 'visibility'
]);

const DIMENSION_PROPERTIES = new Set([
  'width', 'max-width', 'min-width', 'height', 'max-height', 'min-height'
]);

const MAX_CSS_RULE_DEPTH = 12;
const BOOK_SCOPE = ':where(.epub-doc)';
const VIEWPORT_UNIT_RE = /\b\d*\.?\d+(?:v[wh]|vmin|vmax|[dsl]v[whib])\b/i;
const FORBIDDEN_VALUE_RE = /url\s*\(|image-set\s*\(|expression\s*\(|javascript:|vbscript:|@import|behavior\s*:|-moz-binding|\\|var\(\s*--(?:md|homura)-/i;
const FORBIDDEN_SELECTOR_RE = /:(?:host|host-context)\b|::(?:slotted|part)\b/i;

function stripCssComments(css: string): string {
  return css
    .replace(/^\uFEFF/, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
}

/** 分割分号声明，忽略引号与括号内部的分号。 */
function splitDeclarations(block: string): string[] {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let parenDepth = 0;
  for (let i = 0; i < block.length; i++) {
    const ch = block[i];
    if (quote) {
      current += ch;
      if (ch === quote && block[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '(') {
      parenDepth++;
      current += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === ';' && parenDepth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/** 清洗声明列表（供内联 style 与规则块共用）。 */
export function sanitizeCssDeclarations(block: string): string {
  const cleaned = stripCssComments(String(block || ''));
  if (!cleaned.trim()) return '';

  const kept: string[] = [];
  for (const decl of splitDeclarations(cleaned)) {
    const colonIdx = decl.indexOf(':');
    if (colonIdx <= 0) continue;
    const prop = decl.slice(0, colonIdx).trim().toLowerCase();
    if (!ALLOWED_CSS_PROPERTIES.has(prop)) continue;

    // 剥离 !important，保证用户覆盖层可生效
    const rawValue = decl.slice(colonIdx + 1).replace(/\s*!\s*important\s*$/i, '').trim();
    if (!rawValue) continue;
    if (/[{}]/.test(rawValue) || FORBIDDEN_VALUE_RE.test(rawValue)) continue;
    if (DIMENSION_PROPERTIES.has(prop) && VIEWPORT_UNIT_RE.test(rawValue)) continue;
    if (prop === 'display' && /\b(?:fixed|sticky)\b/i.test(rawValue)) continue;

    kept.push(`${prop}: ${rawValue}`);
  }
  return kept.join('; ');
}

/** 清洗元素内联 style 属性。 */
export function sanitizeInlineStyle(styleText: string): string {
  return sanitizeCssDeclarations(styleText);
}

/** 清洗并重映射单个选择器列表：html / body / :root → .epub-doc。 */
function sanitizeSelectorList(selectorText: string): string {
  const parts: string[] = [];
  let current = '';
  let quote: string | null = null;
  let bracketDepth = 0;
  let parenDepth = 0;
  for (let i = 0; i < selectorText.length; i++) {
    const ch = selectorText[i];
    if (quote) {
      current += ch;
      if (ch === quote && selectorText[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === '[') {
      bracketDepth++;
      current += ch;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      current += ch;
    } else if (ch === '(') {
      parenDepth++;
      current += ch;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ch;
    } else if (ch === ',' && bracketDepth === 0 && parenDepth === 0) {
      parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());

  const safeSelectors: string[] = [];
  for (const sel of parts) {
    if (!sel || FORBIDDEN_SELECTOR_RE.test(sel) || sel.includes('\\')) continue;
    const remapped = sel
      .replace(/:root\b/gi, '.epub-doc')
      .replace(/(?<![.#\w-])(?:html|body)(?![\w-])/gi, '.epub-doc')
      // 合并类似 "html body" 重映射后出现的连续重复 ".epub-doc .epub-doc"
      .replace(/\.epub-doc\s+\.epub-doc\b/g, '.epub-doc');
    const targetsBook = /^\.epub-doc(?![\w-])/.test(remapped) || remapped.startsWith(`${BOOK_SCOPE} `);
    safeSelectors.push(targetsBook ? remapped : `${BOOK_SCOPE} ${remapped}`);
  }
  return safeSelectors.join(', ');
}

/** 查找与起始 `{` 匹配的 `}` 下标（忽略引号内部）。 */
function findMatchingBrace(css: string, openIndex: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = openIndex; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === quote && css[i - 1] !== '\\') quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** 清洗完整 EPUB 样式表，输出可安全注入 Shadow DOM 的 CSS。 */
export function sanitizeEpubCss(cssText: string, depth = 0): string {
  if (depth >= MAX_CSS_RULE_DEPTH) return '';
  const css = stripCssComments(String(cssText || ''));
  if (!css.trim()) return '';

  const output: string[] = [];
  let i = 0;
  const len = css.length;

  while (i < len) {
    while (i < len && /\s/.test(css[i])) i++;
    if (i >= len) break;

    // 处理 @ 规则
    if (css[i] === '@') {
      const start = i;
      let quote: string | null = null;
      while (i < len) {
        const ch = css[i];
        if (quote) {
          if (ch === quote && css[i - 1] !== '\\') quote = null;
          i++;
          continue;
        }
        if (ch === '"' || ch === "'") {
          quote = ch;
          i++;
        } else if (ch === ';' || ch === '{') {
          break;
        } else {
          i++;
        }
      }
      if (i >= len) break;

      const prelude = css.slice(start, i).trim();
      const atName = (prelude.match(/^@([a-z-]+)/i)?.[1] || '').toLowerCase();

      if (css[i] === ';') {
        // 无块 @ 规则（@import / @charset / @namespace）全部丢弃
        i++;
        continue;
      }

      const closeIdx = findMatchingBrace(css, i);
      if (closeIdx === -1) break;
      const innerCss = css.slice(i + 1, closeIdx);
      i = closeIdx + 1;

      if (atName === 'media' || atName === 'supports') {
        // 丢弃 print 媒体查询与含危险字符的前导
        if (atName === 'media' && /\bprint\b/i.test(prelude) && !/\b(?:screen|all)\b/i.test(prelude)) {
          continue;
        }
        if (FORBIDDEN_VALUE_RE.test(prelude)) continue;
        const sanitizedInner = sanitizeEpubCss(innerCss, depth + 1);
        if (sanitizedInner) {
          output.push(`${prelude} {\n${sanitizedInner}\n}`);
        }
      }
      // 其余块级 @ 规则（@font-face / @keyframes / @page / @property / @layer 等）直接丢弃
      continue;
    }

    // 普通选择器规则
    const selStart = i;
    let quote: string | null = null;
    while (i < len) {
      const ch = css[i];
      if (quote) {
        if (ch === quote && css[i - 1] !== '\\') quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        i++;
      } else if (ch === '{' || ch === '}') {
        break;
      } else {
        i++;
      }
    }
    if (i >= len) break;
    if (css[i] === '}') {
      i++;
      continue;
    }

    const rawSelector = css.slice(selStart, i).trim();
    const closeIdx = findMatchingBrace(css, i);
    if (closeIdx === -1) break;
    const rawDecls = css.slice(i + 1, closeIdx);
    i = closeIdx + 1;

    const selector = sanitizeSelectorList(rawSelector);
    if (!selector) continue;
    const decls = sanitizeCssDeclarations(rawDecls);
    if (!decls) continue;

    output.push(`${selector} { ${decls}; }`);
  }

  return output.join('\n');
}

/** Layer 1：Shadow DOM 基础排版兜底（低优先级，允许原书 CSS 自然覆盖）。 */
export function buildEpubBaseCss(): string {
  return [
    ':host { display: block; box-sizing: border-box; color: inherit; }',
    '*, *::before, *::after { box-sizing: border-box; }',
    '.epub-doc { margin: 0; padding: 0; overflow-wrap: anywhere; }',
    ':where(.epub-doc a, .epub-doc a:link, .epub-doc a:visited) { color: var(--reader-link-color, var(--md-primary, currentColor)); text-decoration: none; }',
    ':where(.epub-doc a:hover) { text-decoration: underline; text-underline-offset: 2px; }',
    '.epub-doc img, .epub-doc svg { display: block; max-width: 100%; max-height: var(--reader-flow-height, 100%); height: auto; object-fit: contain; margin-inline: auto; break-inside: avoid; }',
    '.epub-doc figure, .epub-doc table, .epub-doc pre, .epub-doc blockquote { break-inside: avoid; max-width: 100%; }',
    '.epub-doc table { border-collapse: collapse; }',
    '.epub-doc hr { border: 0; border-top: 1px solid currentColor; opacity: 0.25; }'
  ].join('\n');
}

export interface EpubUserOverrideOptions {
  fontSize?: number | string;
  fontFamily?: string;
  lineHeight?: number | string;
  inkColor?: string;
  linkColor?: string;
  darkSurface?: boolean;
  chmCompat?: boolean;
  writingMode?: 'horizontal-tb' | 'vertical-rl';
  forceFontFamily?: boolean;
  forceLineHeight?: boolean;
}

/** Layer 3：用户主题与排版覆盖层（放在原书 CSS 之后，仅覆盖必要视觉变量）。 */
export function buildEpubUserOverrideCss(options: EpubUserOverrideOptions = {}): string {
  const fontSize = Number(options.fontSize) || 16;
  const lineHeight = Number(options.lineHeight) || 1.68;
  const writingMode = options.writingMode === 'vertical-rl' ? 'vertical-rl' : 'horizontal-tb';
  const rules: string[] = [
    `:host { font-size: ${fontSize}px; line-height: ${lineHeight}; writing-mode: ${writingMode}; text-orientation: mixed;${options.fontFamily ? ` font-family: ${options.fontFamily};` : ''}${options.inkColor ? ` color: ${options.inkColor};` : ''}${options.linkColor ? ` --reader-link-color: ${options.linkColor};` : ''} }`,
    '.epub-doc { background-color: transparent !important; color: inherit; font-size: inherit !important; }',
    '.epub-doc > :first-child { break-before: auto !important; page-break-before: auto !important; }',
    '.epub-doc > :last-child { break-after: auto !important; page-break-after: auto !important; }',
    '.epub-doc :is(img, svg) { border-radius: 0 !important; }',
    '.epub-doc[data-epub-media-only="true"] { margin: 0 !important; padding: 0 !important; border-radius: 0 !important; }',
    '.epub-doc[data-epub-media-only="true"] :is(div, p, figure, section, main, article, center, a, span) { margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important; height: auto !important; min-height: 0 !important; max-height: var(--reader-flow-height, 100%) !important; break-before: auto !important; page-break-before: auto !important; break-after: auto !important; page-break-after: auto !important; }',
    '.epub-doc[data-epub-media-only="true"] :is(img, svg) { max-width: 100% !important; max-height: var(--reader-flow-height, 100%) !important; margin-block: 0 !important; margin-inline: auto !important; break-before: auto !important; page-break-before: auto !important; break-after: auto !important; page-break-after: auto !important; }',
    '.epub-doc [data-homura-note-anchor="true"] { display: inline !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; text-indent: 0 !important; }',
    '.epub-doc :is([data-homura-noteref="true"], [data-homura-note-anchor="true"]), .epub-doc :is([data-homura-noteref="true"], [data-homura-note-anchor="true"]) * { white-space: nowrap !important; word-break: keep-all !important; overflow-wrap: normal !important; }'
  ];
  if (options.chmCompat) {
    // CHM 原书 CSS 面向宽屏 IE 滚动窗口，兜底约束固定宽与长代码/长表分栏防裁切
    rules.push(
      '.epub-doc, .epub-doc * { max-width: 100% !important; min-width: 0 !important; }',
      '.epub-doc pre { white-space: pre-wrap !important; overflow-wrap: anywhere !important; word-break: break-word !important; overflow-x: hidden !important; break-inside: auto !important; }',
      '.epub-doc table { max-width: 100% !important; break-inside: auto !important; }',
      '.epub-doc tr { break-inside: avoid; }'
    );
  }
  if (options.darkSurface) {
    if (options.inkColor) {
      // 夜间模式下保证正文可读，避免原书硬编码黑字在暗底上消失
      rules.push(`.epub-doc, .epub-doc * { color: ${options.inkColor} !important; background-color: transparent !important; }`);
    }
    rules.push('.epub-doc a, .epub-doc a * { color: var(--reader-link-color, var(--md-primary, currentColor)) !important; }');
  }
  // 放在暗色透明覆盖之后，保证听书高亮在浅色/暗色/纯黑模式下均清晰可读且零重排
  rules.push(
    `.epub-doc [data-homura-tts-active] { background-color: color-mix(in oklab, var(--md-primary-container) ${options.darkSurface ? '78%' : '72%'}, transparent) !important; border-radius: 3px; }`
  );
  if (options.forceFontFamily && options.fontFamily) {
    rules.push(`.epub-doc, .epub-doc p, .epub-doc div, .epub-doc span, .epub-doc li { font-family: ${options.fontFamily} !important; }`);
  }
  if (options.forceLineHeight) {
    rules.push(`.epub-doc, .epub-doc p, .epub-doc li { line-height: ${lineHeight} !important; }`);
  }
  return rules.join('\n');
}
