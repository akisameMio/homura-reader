/* ============================================================================
   HOMURA · TTS 文本清洗与分句引擎
   ----------------------------------------------------------------------------
   将章节 HTML 清洗为按句切分的朗读队列 TtsSegment[]：
   - 浏览器环境走 DOMParser，Node 单测环境走线性 HTML 状态机回退；
   - 默认跳过 <rt>/<rp>，开启 preferRubyText 时以 <rt> 注音替换 <ruby> 主文字；
   - 跳过 style/script/svg/head/noscript/template/.reader-chapter/脚注角标；
   - 过滤纯装饰分割线与无可读文字行，按中/日/英句末标点与长度上限切句。
   ========================================================================== */

import type { TtsSegment } from './ttsTypes.ts';

export const DEFAULT_MAX_SEGMENT_LENGTH = 180;

const ZERO_WIDTH_RE = /[\u200b-\u200d\u2060\ufeff]/g;
const READABLE_CHAR_RE = /[\p{L}\p{N}]/u;
const FOOTNOTE_SUP_RE = /^[\s[\]()（）*†‡§¶\d]+$/;

const NAMED_HTML_ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'"
};

const RAW_SKIP_TAGS = new Set(['script', 'style']);
const SKIP_TAG_NAMES = new Set(['style', 'script', 'svg', 'head', 'noscript', 'template', 'rp']);
const BLOCK_TAG_NAMES = new Set([
  'p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'blockquote', 'section', 'article', 'tr', 'pre', 'dd', 'dt', 'figcaption', 'hr'
]);
const VOID_TAG_NAMES = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const SKIP_CLASS_RE = /\bclass\s*=\s*(?:"[^"]*\b(?:reader-chapter(?:-rule)?|epub-end-sentinel)\b[^"]*"|'[^']*\b(?:reader-chapter(?:-rule)?|epub-end-sentinel)\b[^']*'|(?:reader-chapter(?:-rule)?|epub-end-sentinel)\b)/i;
const NOTEREF_ATTR_RE = /\bdata-homura-noteref(?:\s|=|$)/i;
const CLOSING_PUNCT_SET = new Set(['」', '』', '”', '’', '"', "'", ')', '）', '】', '》', '〉', ']']);
const COMMON_ABBREVS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'no', 'fig', 'vol', 'ch']);

interface RawBlock {
  text: string;
  tag: string;
}

export interface ExtractChapterSegmentsOptions {
  preferRubyText?: boolean;
  maxSegmentLength?: number;
}

export function normalizeReadableText(text: string): string {
  return String(text ?? '')
    .replace(ZERO_WIDTH_RE, '')
    .replace(/[\s\u00a0\u3000]+/g, ' ')
    .trim();
}

export function isDecorativeOnlyText(text: string): boolean {
  const cleaned = normalizeReadableText(text);
  if (!cleaned) return true;
  return !READABLE_CHAR_RE.test(cleaned);
}

export function isFootnoteSupText(text: string): boolean {
  const cleaned = normalizeReadableText(text);
  return cleaned.length > 0 && FOOTNOTE_SUP_RE.test(cleaned);
}

function decodeBasicEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|quot|apos);/gi, (_match, token: string) => {
    const lower = token.toLowerCase();
    if (lower in NAMED_HTML_ENTITIES) return NAMED_HTML_ENTITIES[lower];
    const isHex = lower.startsWith('#x');
    const code = parseInt(isHex ? lower.slice(2) : lower.slice(1), isHex ? 16 : 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
      ? String.fromCodePoint(code)
      : '\uFFFD';
  });
}

function shouldSkipDomElement(el: Element): boolean {
  const tag = (el.localName || el.tagName || '').toLowerCase();
  if (SKIP_TAG_NAMES.has(tag)) return true;
  if (el.hasAttribute('data-homura-noteref')) return true;
  if (el.classList?.contains('reader-chapter') || el.classList?.contains('reader-chapter-rule') || el.classList?.contains('epub-end-sentinel')) {
    return true;
  }
  if (tag === 'sup' && isFootnoteSupText(el.textContent || '')) {
    return true;
  }
  return false;
}

function extractRubyTextDom(rubyEl: Element, preferRubyText: boolean): string {
  if (!preferRubyText) {
    let base = '';
    for (const child of Array.from(rubyEl.childNodes)) {
      if (child.nodeType === 3) {
        base += child.textContent || '';
      } else if (child.nodeType === 1) {
        const el = child as Element;
        const tag = (el.localName || el.tagName || '').toLowerCase();
        if (tag === 'rt' || tag === 'rp' || shouldSkipDomElement(el)) continue;
        base += collectInlineDomText(el, false);
      }
    }
    return base;
  }

  let rtText = '';
  let baseText = '';
  for (const child of Array.from(rubyEl.childNodes)) {
    if (child.nodeType === 3) {
      baseText += child.textContent || '';
    } else if (child.nodeType === 1) {
      const el = child as Element;
      const tag = (el.localName || el.tagName || '').toLowerCase();
      if (tag === 'rp' || shouldSkipDomElement(el)) continue;
      if (tag === 'rt') {
        rtText += collectInlineDomText(el, true);
      } else {
        baseText += collectInlineDomText(el, true);
      }
    }
  }
  return normalizeReadableText(rtText) ? rtText : baseText;
}

function collectInlineDomText(node: Node, preferRubyText: boolean): string {
  if (node.nodeType === 3) return node.textContent || '';
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const tag = (el.localName || el.tagName || '').toLowerCase();
  if (tag === 'br') return '\n';
  if (tag === 'ruby') return extractRubyTextDom(el, preferRubyText);
  if (tag === 'rt') return preferRubyText ? (el.textContent || '') : '';
  if (shouldSkipDomElement(el)) return '';
  let out = '';
  for (const child of Array.from(el.childNodes)) {
    out += collectInlineDomText(child, preferRubyText);
  }
  return out;
}

function extractBlocksWithDom(html: string, preferRubyText: boolean): RawBlock[] | null {
  if (typeof DOMParser === 'undefined') return null;
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const body = doc.body;
    if (!body) return null;

    const blocks: RawBlock[] = [];
    let current = '';
    let currentTag = 'p';

    const flush = (nextTag?: string) => {
      if (current.length > 0) {
        for (const line of current.split('\n')) {
          const normalized = normalizeReadableText(line);
          if (normalized) blocks.push({ text: normalized, tag: currentTag });
        }
        current = '';
      }
      if (nextTag) currentTag = nextTag;
    };

    const walk = (node: Node) => {
      if (node.nodeType === 3) {
        current += node.textContent || '';
        return;
      }
      if (node.nodeType !== 1) return;
      const el = node as Element;
      const tag = (el.localName || el.tagName || '').toLowerCase();
      if (tag === 'br') {
        flush();
        return;
      }
      if (tag === 'hr') {
        flush();
        return;
      }
      if (tag === 'ruby') {
        current += extractRubyTextDom(el, preferRubyText);
        return;
      }
      if (tag === 'rt') {
        if (preferRubyText) current += el.textContent || '';
        return;
      }
      if (shouldSkipDomElement(el)) return;

      const isBlock = BLOCK_TAG_NAMES.has(tag);
      if (isBlock) flush(tag);
      for (const child of Array.from(el.childNodes)) {
        walk(child);
      }
      if (isBlock) flush('p');
    };

    walk(body);
    flush();
    return blocks;
  } catch {
    return null;
  }
}

interface RubyFrame {
  base: string;
  rt: string;
  inRt: boolean;
}

/** 无 DOMParser 环境（如 Node 单测）的线性 HTML 状态机提取 */
function extractBlocksFallback(html: string, preferRubyText: boolean): RawBlock[] {
  const len = html.length;
  const blocks: RawBlock[] = [];
  const skipStack: string[] = [];
  const rubyStack: RubyFrame[] = [];
  let supBuffer: string | null = null;
  let supDepth = 0;
  let rawSkipTag: string | null = null;
  let current = '';
  let currentTag = 'p';
  let i = 0;

  const appendText = (text: string) => {
    if (!text) return;
    if (supBuffer !== null) {
      supBuffer += text;
      return;
    }
    if (rubyStack.length > 0) {
      const top = rubyStack[rubyStack.length - 1];
      if (top.inRt) top.rt += text;
      else top.base += text;
      return;
    }
    current += text;
  };

  const flush = (nextTag?: string) => {
    if (current.length > 0) {
      for (const line of current.split('\n')) {
        const normalized = normalizeReadableText(line);
        if (normalized) blocks.push({ text: normalized, tag: currentTag });
      }
      current = '';
    }
    if (nextTag) currentTag = nextTag;
  };

  while (i < len) {
    if (rawSkipTag) {
      const closeNeedle = `</${rawSkipTag}`;
      const lowerRest = html.slice(i).toLowerCase();
      const hit = lowerRest.indexOf(closeNeedle);
      if (hit < 0) break;
      const afterName = i + hit + closeNeedle.length;
      const boundaryChar = html[afterName] ?? '';
      if (boundaryChar === '>' || boundaryChar === '/' || /\s/.test(boundaryChar)) {
        const closeEnd = html.indexOf('>', afterName);
        if (closeEnd < 0) break;
        i = closeEnd + 1;
        rawSkipTag = null;
      } else {
        i = afterName;
      }
      continue;
    }

    if (html.startsWith('<!--', i)) {
      const endComment = html.indexOf('-->', i + 4);
      if (endComment < 0) break;
      i = endComment + 3;
      continue;
    }

    if (html[i] === '<') {
      let j = i + 1;
      let quote: string | null = null;
      let interruptedByLt = false;
      while (j < len) {
        const ch = html[j];
        if (quote) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === '>') {
          break;
        } else if (ch === '<') {
          interruptedByLt = true;
          break;
        }
        j++;
      }
      if (interruptedByLt) {
        i = j;
        continue;
      }
      if (j >= len) break;

      const rawTag = html.slice(i + 1, j).trim();
      i = j + 1;
      if (!rawTag || rawTag.startsWith('!') || rawTag.startsWith('?')) continue;

      const isClosing = rawTag.startsWith('/');
      const body = isClosing ? rawTag.slice(1).trim() : rawTag;
      const nameMatch = body.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
      if (!nameMatch) continue;

      const tag = nameMatch[1].toLowerCase();
      const attrs = body.slice(nameMatch[0].length);
      const isSelfClosing = !isClosing && (attrs.trimEnd().endsWith('/') || VOID_TAG_NAMES.has(tag));

      if (isClosing) {
        if (skipStack.length > 0) {
          const idx = skipStack.lastIndexOf(tag);
          if (idx >= 0) skipStack.length = idx;
          continue;
        }
        if (tag === 'sup' && supBuffer !== null) {
          supDepth--;
          if (supDepth <= 0) {
            const text = supBuffer;
            supBuffer = null;
            supDepth = 0;
            if (!isFootnoteSupText(text)) appendText(text);
          }
          continue;
        }
        if (tag === 'rt' && rubyStack.length > 0) {
          rubyStack[rubyStack.length - 1].inRt = false;
          continue;
        }
        if (tag === 'ruby' && rubyStack.length > 0) {
          const frame = rubyStack.pop()!;
          const chosen = preferRubyText && normalizeReadableText(frame.rt) ? frame.rt : frame.base;
          appendText(chosen);
          continue;
        }
        if (BLOCK_TAG_NAMES.has(tag)) {
          flush('p');
        }
        continue;
      }

      if (skipStack.length === 0 && !isSelfClosing && RAW_SKIP_TAGS.has(tag)) {
        rawSkipTag = tag;
        continue;
      }
      if (skipStack.length > 0) {
        if (!isSelfClosing && tag === skipStack[skipStack.length - 1]) {
          skipStack.push(tag);
        }
        continue;
      }

      const shouldSkip = SKIP_TAG_NAMES.has(tag)
        || (tag === 'rt' && !preferRubyText)
        || SKIP_CLASS_RE.test(attrs)
        || NOTEREF_ATTR_RE.test(attrs);
      if (shouldSkip) {
        if (!isSelfClosing) skipStack.push(tag);
        continue;
      }

      if (tag === 'br' || tag === 'hr') {
        flush();
        continue;
      }
      if (tag === 'sup' && !isSelfClosing) {
        if (supBuffer === null) {
          supBuffer = '';
          supDepth = 1;
        } else {
          supDepth++;
        }
        continue;
      }
      if (tag === 'ruby' && !isSelfClosing) {
        rubyStack.push({ base: '', rt: '', inRt: false });
        continue;
      }
      if (tag === 'rt' && rubyStack.length > 0 && preferRubyText) {
        rubyStack[rubyStack.length - 1].inRt = true;
        continue;
      }
      if (BLOCK_TAG_NAMES.has(tag)) {
        flush(tag);
      }
      continue;
    }

    const nextLt = html.indexOf('<', i);
    const chunk = nextLt < 0 ? html.slice(i) : html.slice(i, nextLt);
    i = nextLt < 0 ? len : nextLt;
    if (skipStack.length === 0) {
      appendText(decodeBasicEntities(chunk.replace(/>/g, '')));
    }
  }

  // 收尾未闭合的 ruby/sup，防止残缺 HTML 丢字
  if (supBuffer !== null && !isFootnoteSupText(supBuffer)) {
    appendText(supBuffer);
  }
  while (rubyStack.length > 0) {
    const frame = rubyStack.pop()!;
    const chosen = preferRubyText && normalizeReadableText(frame.rt) ? frame.rt : frame.base;
    appendText(chosen);
  }
  flush();
  return blocks;
}

function isEnglishSentencePeriod(text: string, index: number): boolean {
  if (text[index] !== '.') return false;
  // 连续省略号 ... 不当作单句结束点
  if (text[index - 1] === '.' || text[index + 1] === '.') return false;
  const next = text[index + 1];
  if (next && !/\s/.test(next) && !CLOSING_PUNCT_SET.has(next)) return false;

  // 向前提取紧邻单词，过滤小数与常见英文缩写
  let start = index - 1;
  while (start >= 0 && /[A-Za-z0-9]/.test(text[start])) start--;
  const word = text.slice(start + 1, index);
  if (!word) return false;
  if (/^\d+$/.test(word) && next && /\d/.test(next)) return false;
  if (word.length === 1 && /[A-Z]/.test(word)) return false;
  if (COMMON_ABBREVS.has(word.toLowerCase())) return false;
  return true;
}

function splitLongSentence(sentence: string, maxLength: number): string[] {
  const cleaned = normalizeReadableText(sentence);
  if (!cleaned) return [];
  if (cleaned.length <= maxLength) return [cleaned];

  // 先按次级标点切分，尽量保持语义完整
  const chunks: string[] = [];
  let buf = '';
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    buf += ch;
    const isSecondary = ch === '，' || ch === ',' || ch === '、' || ch === '：' || ch === ':' || ch === '—' || ch === '–';
    if (isSecondary && buf.length >= Math.floor(maxLength * 0.4)) {
      while (i + 1 < cleaned.length && CLOSING_PUNCT_SET.has(cleaned[i + 1])) {
        buf += cleaned[++i];
      }
      chunks.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) chunks.push(buf.trim());

  // 合并较短片段；若仍超长则按空格再切，最后硬切
  const out: string[] = [];
  let pending = '';
  const pushHard = (part: string) => {
    let rest = part.trim();
    while (rest.length > maxLength) {
      let cut = rest.lastIndexOf(' ', maxLength);
      if (cut < Math.floor(maxLength * 0.4)) cut = maxLength;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  };

  for (const piece of chunks) {
    if (!pending) {
      if (piece.length > maxLength) pushHard(piece);
      else pending = piece;
      continue;
    }
    if (pending.length + 1 + piece.length <= maxLength) {
      pending = `${pending}${/^[A-Za-z0-9]/.test(piece) && /[A-Za-z0-9,;:]$/.test(pending) ? ' ' : ''}${piece}`;
    } else {
      out.push(pending);
      if (piece.length > maxLength) {
        pushHard(piece);
        pending = '';
      } else {
        pending = piece;
      }
    }
  }
  if (pending) out.push(pending);
  return out.filter(Boolean);
}

function splitBlockIntoSentences(blockText: string, maxLength: number): string[] {
  const cleaned = normalizeReadableText(blockText);
  if (!cleaned) return [];

  const rawParts: string[] = [];
  let buf = '';
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    buf += ch;
    const isPrimary = ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '；' || ch === ';' || ch === '\n';
    const isEnPeriod = ch === '.' && isEnglishSentencePeriod(cleaned, i);
    if (isPrimary || isEnPeriod) {
      while (i + 1 < cleaned.length && CLOSING_PUNCT_SET.has(cleaned[i + 1])) {
        buf += cleaned[++i];
      }
      const trimmed = buf.trim();
      if (trimmed) rawParts.push(trimmed);
      buf = '';
    }
  }
  if (buf.trim()) rawParts.push(buf.trim());

  const merged: string[] = [];
  for (const part of rawParts) {
    if (!READABLE_CHAR_RE.test(part)) {
      // 纯标点短片段合并进前一句，避免孤立发出无意义停顿
      if (merged.length > 0) {
        merged[merged.length - 1] += part;
      }
      continue;
    }
    for (const piece of splitLongSentence(part, maxLength)) {
      if (piece && READABLE_CHAR_RE.test(piece)) {
        merged.push(piece);
      } else if (piece && merged.length > 0) {
        merged[merged.length - 1] += piece;
      }
    }
  }
  return merged;
}

/** 从章节 HTML 提取供朗读与三视图高亮定位的 TtsSegment 列表。 */
export function extractChapterSegments(
  html: string,
  chapterIndex: number,
  options: ExtractChapterSegmentsOptions = {}
): TtsSegment[] {
  const source = String(html ?? '');
  if (!source.trim()) return [];
  const preferRubyText = options.preferRubyText === true;
  const maxSegmentLength = Number.isFinite(options.maxSegmentLength) && Number(options.maxSegmentLength) >= 20
    ? Math.floor(Number(options.maxSegmentLength))
    : DEFAULT_MAX_SEGMENT_LENGTH;

  const blocks = extractBlocksWithDom(source, preferRubyText)
    ?? extractBlocksFallback(source, preferRubyText);

  const segments: TtsSegment[] = [];
  let cursor = 0;
  let blockIdx = 0;

  for (const block of blocks) {
    if (isDecorativeOnlyText(block.text)) continue;
    const sentences = splitBlockIntoSentences(block.text, maxSegmentLength);
    if (!sentences.length) continue;

    for (const sentence of sentences) {
      if (isDecorativeOnlyText(sentence)) continue;
      const startOffset = cursor;
      const endOffset = startOffset + sentence.length;
      segments.push({
        index: segments.length,
        chapterIndex,
        text: sentence,
        startOffset,
        endOffset,
        blockIndex: blockIdx,
        elementTag: block.tag
      });
      cursor = endOffset + 1;
    }
    blockIdx++;
  }

  return segments;
}

/** 根据文本前缀在章节句段中定位最匹配的句索引，未命中返回 -1。 */
export function findSegmentByTextPrefix(segments: TtsSegment[], prefix: string): number {
  if (!segments.length) return -1;
  const target = normalizeReadableText(prefix);
  if (!target) return -1;

  // 1. 精确句首匹配
  for (let i = 0; i < segments.length; i++) {
    const text = normalizeReadableText(segments[i].text);
    if (text === target || text.startsWith(target)) return i;
  }

  // 2. 包含匹配（适合选区/屏幕可见文本从句中截断）
  const probe = target.slice(0, Math.min(24, target.length));
  for (let i = 0; i < segments.length; i++) {
    const text = normalizeReadableText(segments[i].text);
    if (text.includes(probe)) return i;
  }

  // 3. 较短前缀兜底（处理标点差异或句末跨行）
  const compactTarget = target.replace(/[\s\p{P}\p{S}]+/gu, '');
  if (compactTarget.length >= 4) {
    const compactProbe = compactTarget.slice(0, Math.min(16, compactTarget.length));
    for (let i = 0; i < segments.length; i++) {
      const compactSeg = normalizeReadableText(segments[i].text).replace(/[\s\p{P}\p{S}]+/gu, '');
      if (compactSeg.includes(compactProbe) || (compactSeg.length >= 6 && compactTarget.includes(compactSeg))) {
        return i;
      }
    }
  }

  return -1;
}
