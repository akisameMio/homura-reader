/* ============================================================================
   HOMURA · CHM 路径归一化、HHC 目录解析与三层章节规划
   ----------------------------------------------------------------------------
   纯 TypeScript 实现，不依赖 Tauri 与 DOM，方便服务端逻辑复用及 node:test 直测。
   ========================================================================== */

export interface NormalizedChmPath {
  path: string;
  fragment: string;
}

export interface ChmHhcItem {
  title: string;
  depth: number;
  path: string | null;
  fragment?: string;
}

export interface ChmHomeLink {
  title: string;
  path: string;
  fragment?: string;
}

export interface ChmHtmlEntryInput {
  path: string;
  size?: number;
}

export interface ChmOutlineEntry {
  title: string;
  depth: number;
  chapterIndex: number | null;
  fragment?: string;
}

export interface ChmPlannedChapter {
  path: string;
  title: string;
  size?: number;
}

export interface PlanChmChaptersOptions {
  hhcItems?: ChmHhcItem[];
  homeLinks?: ChmHomeLink[];
  homePath?: string | null;
  htmlEntries: Array<ChmHtmlEntryInput | string>;
}

export interface ChmChapterPlan {
  chapters: ChmPlannedChapter[];
  outline: ChmOutlineEntry[];
  pathToChapterIndex: Map<string, number>;
  stats: {
    totalHtmlCount: number;
    hhcCoveredCount: number;
    homeCoveredCount: number;
    fallbackAddedCount: number;
  };
}

const CHM_PROTOCOL_PREFIX_RE = /^(?:ms-its|its|mk:@msitstore):/i;
const EXTERNAL_PROTOCOL_RE = /^[a-z][a-z\d+.-]*:/i;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  hellip: '\u2026',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  bull: '\u2022',
  middot: '\u00b7',
  laquo: '\u00ab',
  raquo: '\u00bb',
  times: '\u00d7',
  divide: '\u00f7',
  plusmn: '\u00b1',
  deg: '\u00b0',
  sect: '\u00a7',
  para: '\u00b6',
  euro: '\u20ac',
  yen: '\u00a5',
  pound: '\u00a3',
  cent: '\u00a2'
};

// HTML5 Windows-1252 C1 控制区数字实体映射
const CP1252_ENTITIES: Record<number, number> = {
  128: 0x20ac, 130: 0x201a, 131: 0x0192, 132: 0x201e, 133: 0x2026,
  134: 0x2020, 135: 0x2021, 136: 0x02c6, 137: 0x2030, 138: 0x0160,
  139: 0x2039, 140: 0x0152, 142: 0x017d, 145: 0x2018, 146: 0x2019,
  147: 0x201c, 148: 0x201d, 149: 0x2022, 150: 0x2013, 151: 0x2014,
  152: 0x02dc, 153: 0x2122, 154: 0x0161, 155: 0x203a, 156: 0x0153,
  158: 0x017e, 159: 0x0178
};

function decodeNumericCodePoint(code: number): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return '\ufffd';
  if (code >= 0xd800 && code <= 0xdfff) return '\ufffd';
  const mapped = CP1252_ENTITIES[code];
  return String.fromCodePoint(mapped ?? code);
}

export function decodeHtmlEntities(input: string): string {
  if (!input || !input.includes('&')) return input || '';
  return input.replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|([a-zA-Z][a-zA-Z0-9]*));/g, (full, dec, hex, named) => {
    if (dec) return decodeNumericCodePoint(Number.parseInt(dec, 10));
    if (hex) return decodeNumericCodePoint(Number.parseInt(hex, 16));
    if (named) {
      const hit = NAMED_ENTITIES[named.toLowerCase()];
      if (hit !== undefined) return hit;
    }
    return full;
  });
}

function safeDecodeUri(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function getDirStack(basePath?: string): string[] {
  if (!basePath) return [];
  const clean = String(basePath).replace(/\\/g, '/').replace(/^\/+/, '');
  const slashIdx = clean.lastIndexOf('/');
  if (slashIdx < 0) return [];
  const dir = clean.slice(0, slashIdx);
  const stack: string[] = [];
  for (const rawSeg of dir.split('/')) {
    const seg = safeDecodeUri(rawSeg);
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack;
}

function normalizeRootPath(rawPath: string): string {
  const clean = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const stack: string[] = [];
  for (const rawSeg of clean.split('/')) {
    const seg = safeDecodeUri(rawSeg);
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack.join('/');
}

export function normalizeChmPath(rawPath: string, basePath?: string): NormalizedChmPath | null {
  let raw = String(rawPath ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!raw) return null;

  let isRootRelative = false;
  if (CHM_PROTOCOL_PREFIX_RE.test(raw)) {
    const sepIdx = raw.indexOf('::');
    if (sepIdx >= 0) {
      raw = raw.slice(sepIdx + 2).trim();
      isRootRelative = true;
    } else {
      raw = raw.replace(CHM_PROTOCOL_PREFIX_RE, '').trim();
      if (raw.startsWith('/') || raw.startsWith('\\')) isRootRelative = true;
    }
    if (!raw) return null;
  }

  if (raw.startsWith('//') || raw.startsWith('\\\\')) return null;
  raw = raw.replace(/\\/g, '/');

  const hashIdx = raw.indexOf('#');
  let pathPart = hashIdx >= 0 ? raw.slice(0, hashIdx) : raw;
  const rawFragment = hashIdx >= 0 ? raw.slice(hashIdx + 1) : '';

  const queryIdx = pathPart.indexOf('?');
  if (queryIdx >= 0) pathPart = pathPart.slice(0, queryIdx);

  if (EXTERNAL_PROTOCOL_RE.test(pathPart.replace(/\s+/g, ''))) {
    return null;
  }

  if (!pathPart) {
    if (!basePath) return null;
    const baseNormalized = normalizeRootPath(basePath);
    if (!baseNormalized) return null;
    return {
      path: baseNormalized,
      fragment: safeDecodeUri(rawFragment)
    };
  }

  if (pathPart.startsWith('/')) isRootRelative = true;

  const stack = isRootRelative ? [] : getDirStack(basePath);
  for (const rawSeg of pathPart.split('/')) {
    const seg = safeDecodeUri(rawSeg);
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      // 根目录下的 .. 钳位在根，兼容部分老旧 CHM 中的越界相对链接。
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }

  const finalPath = stack.join('/');
  if (!finalPath) return null;

  return {
    path: finalPath,
    fragment: safeDecodeUri(rawFragment)
  };
}

export function compareNaturalPaths(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }) || a.localeCompare(b);
}

function titleFromPath(path: string): string {
  const fileName = path.split('/').pop() || path;
  const stem = fileName.replace(/\.[^.]+$/, '');
  return stem || fileName;
}

function resolveAgainstHtmlMap(
  rawLocal: string,
  basePath: string,
  htmlPathMap: Map<string, string>
): { path: string; fragment: string } | null {
  const norm = normalizeChmPath(rawLocal, basePath);
  if (norm) {
    const hit = htmlPathMap.get(norm.path.toLowerCase());
    if (hit) return { path: hit, fragment: norm.fragment };
  }
  if (basePath) {
    const rootNorm = normalizeChmPath(rawLocal, '');
    if (rootNorm) {
      const rootHit = htmlPathMap.get(rootNorm.path.toLowerCase());
      if (rootHit) return { path: rootHit, fragment: rootNorm.fragment };
    }
  }
  return null;
}

function isTagNameDelimiter(ch: string | undefined): boolean {
  return !ch || ch === '>' || ch === '/' || ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f';
}

function findTagEnd(input: string, start: number): number {
  let quote: '' | '"' | "'" = '';
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function findRawTextCloseTagEnd(lower: string, tagName: string, from: number): number {
  const needle = `</${tagName}`;
  let idx = from;
  while (true) {
    const found = lower.indexOf(needle, idx);
    if (found < 0) return -1;
    const afterName = found + needle.length;
    if (isTagNameDelimiter(lower[afterName])) {
      const gt = lower.indexOf('>', afterName);
      return gt >= 0 ? gt + 1 : lower.length;
    }
    idx = afterName;
  }
}

function stripHtmlCommentsOnce(input: string): string {
  let out = '';
  let pos = 0;
  while (pos < input.length) {
    const start = input.indexOf('<!--', pos);
    if (start < 0) {
      out += input.slice(pos);
      break;
    }
    out += input.slice(pos, start);
    const end = input.indexOf('-->', start + 4);
    if (end < 0) break;
    pos = end + 3;
  }
  return out;
}

function stripHtmlComments(input: string): string {
  let current = input;
  let previous = '';
  while (current !== previous) {
    previous = current;
    current = stripHtmlCommentsOnce(current);
  }
  return current;
}

function stripCommentsAndIgnoredElementsOnce(input: string): string {
  const lower = input.replace(/[A-Z]/g, ch => ch.toLowerCase());
  let out = '';
  let pos = 0;
  while (pos < input.length) {
    const lt = input.indexOf('<', pos);
    if (lt < 0) {
      out += input.slice(pos);
      break;
    }
    if (input.startsWith('<!--', lt)) {
      out += input.slice(pos, lt);
      const end = input.indexOf('-->', lt + 4);
      if (end < 0) break;
      pos = end + 3;
      continue;
    }
    const matchedTag = (lower.startsWith('<script', lt) && isTagNameDelimiter(lower[lt + 7]))
      ? 'script'
      : (lower.startsWith('<style', lt) && isTagNameDelimiter(lower[lt + 6]))
        ? 'style'
        : '';
    if (!matchedTag) {
      out += input.slice(pos, lt + 1);
      pos = lt + 1;
      continue;
    }
    out += input.slice(pos, lt);
    const openEnd = findTagEnd(input, lt + 1 + matchedTag.length);
    if (openEnd < 0) break;
    const closeEnd = findRawTextCloseTagEnd(lower, matchedTag, openEnd + 1);
    if (closeEnd < 0) break;
    pos = closeEnd;
  }
  return out;
}

function stripCommentsAndIgnoredElements(input: string): string {
  let current = input;
  let previous = '';
  while (current !== previous) {
    previous = current;
    current = stripCommentsAndIgnoredElementsOnce(current);
  }
  return current;
}

export function stripHtmlTags(input: string): string {
  if (!input) return '';
  let result = input;
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = result.replace(/<[^<>]*>/g, '');
  }
  return result.replace(/[<>]/g, '');
}

function parseTagAttributes(attrText: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null);
  const attrRe = /([a-zA-Z_:@-][a-zA-Z0-9_.:@-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrText)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? '';
    attrs[key] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

export function parseChmHhc(
  hhcText: string,
  hhcPath: string,
  htmlPathMap: Map<string, string>
): ChmHhcItem[] {
  if (!hhcText || typeof hhcText !== 'string') return [];

  const cleaned = stripHtmlComments(hhcText);
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)(?=\s|>|\/)((?:[^>"']|"[^"]*"|'[^']*')*?)>/g;

  const items: ChmHhcItem[] = [];
  let ulDepth = 0;
  let currentObj: { depth: number; name: string; local: string } | null = null;

  const flushObject = () => {
    if (!currentObj) return;
    const obj = currentObj;
    currentObj = null;

    const cleanName = obj.name.replace(/\s+/g, ' ').trim();
    const cleanLocal = obj.local.trim();
    const resolved = cleanLocal ? resolveAgainstHtmlMap(cleanLocal, hhcPath || '', htmlPathMap) : null;

    if (!cleanName && !resolved) return;

    const entry: ChmHhcItem = {
      title: cleanName || titleFromPath(resolved!.path),
      depth: obj.depth,
      path: resolved ? resolved.path : null
    };
    if (resolved?.fragment) entry.fragment = resolved.fragment;
    items.push(entry);
  };

  let match: RegExpExecArray | null;
  while ((match = tagRe.exec(cleaned)) !== null) {
    const isClosing = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrText = (match[3] || '').replace(/\/\s*$/, '');

    if (tag === 'ul') {
      flushObject();
      if (isClosing) {
        ulDepth = Math.max(0, ulDepth - 1);
      } else {
        ulDepth++;
      }
      continue;
    }

    if (tag === 'li') {
      flushObject();
      continue;
    }

    if (tag === 'object') {
      flushObject();
      if (!isClosing) {
        const attrs = parseTagAttributes(attrText);
        if ((attrs.type || '').trim().toLowerCase() === 'text/sitemap') {
          currentObj = {
            depth: Math.max(0, ulDepth - 1),
            name: '',
            local: ''
          };
        }
      }
      continue;
    }

    if (tag === 'param' && !isClosing && currentObj) {
      const attrs = parseTagAttributes(attrText);
      const paramName = (attrs.name || '').trim().toLowerCase();
      const paramValue = attrs.value ?? '';
      if (paramName === 'name') {
        if (!currentObj.name && paramValue) currentObj.name = paramValue;
      } else if (paramName === 'local') {
        if (!currentObj.local && paramValue) currentObj.local = paramValue;
      }
      continue;
    }

    if (tag === 'body' && isClosing) {
      flushObject();
    }
  }

  flushObject();
  return items;
}

export function extractHomeHtmlLinks(
  homeHtml: string,
  homePath: string,
  htmlPathMap: Map<string, string>
): ChmHomeLink[] {
  if (!homeHtml || typeof homeHtml !== 'string') return [];

  const stripped = stripCommentsAndIgnoredElements(homeHtml);

  const anchorRe = /<a(?:\s+((?:[^>"']|"[^"]*"|'[^']*')*))?>([\s\S]*?)<\/a\s*>/gi;
  const links: ChmHomeLink[] = [];
  let match: RegExpExecArray | null;

  while ((match = anchorRe.exec(stripped)) !== null) {
    const attrs = parseTagAttributes(match[1] || '');
    const href = (attrs.href || '').trim();
    if (!href) continue;

    const resolved = resolveAgainstHtmlMap(href, homePath || '', htmlPathMap);
    if (!resolved) continue;

    const innerText = decodeHtmlEntities(stripHtmlTags(match[2]))
      .replace(/\s+/g, ' ')
      .trim();

    const item: ChmHomeLink = {
      title: innerText || titleFromPath(resolved.path),
      path: resolved.path
    };
    if (resolved.fragment) item.fragment = resolved.fragment;
    links.push(item);
  }

  return links;
}

function inheritOutlineGroupIndices(outline: ChmOutlineEntry[]): void {
  // 从右向左用深度栈在 O(N) 内把首个有效子节点的 chapterIndex 回填给纯分组父节点。
  const stack: Array<{ depth: number; chapterIndex: number | null; fragment?: string }> = [];
  for (let i = outline.length - 1; i >= 0; i--) {
    const entry = outline[i];
    let firstValidChild: { chapterIndex: number; fragment?: string } | null = null;
    while (stack.length > 0 && stack[stack.length - 1].depth > entry.depth) {
      const child = stack.pop()!;
      if (firstValidChild === null && child.chapterIndex !== null) {
        firstValidChild = { chapterIndex: child.chapterIndex, fragment: child.fragment };
      }
    }
    if (entry.chapterIndex === null && firstValidChild !== null) {
      entry.chapterIndex = firstValidChild.chapterIndex;
      if (!entry.fragment && firstValidChild.fragment) {
        entry.fragment = firstValidChild.fragment;
      }
    }
    stack.push({
      depth: entry.depth,
      chapterIndex: entry.chapterIndex,
      fragment: entry.fragment
    });
  }
}

export function planChmChapters(options: PlanChmChaptersOptions): ChmChapterPlan {
  const htmlPathMap = new Map<string, string>();
  const sizeByPath = new Map<string, number>();

  for (const rawEntry of options.htmlEntries || []) {
    const rawPath = typeof rawEntry === 'string' ? rawEntry : rawEntry?.path;
    if (!rawPath) continue;
    const cleanPath = normalizeRootPath(rawPath);
    if (!cleanPath) continue;
    const lower = cleanPath.toLowerCase();
    if (!htmlPathMap.has(lower)) {
      htmlPathMap.set(lower, cleanPath);
      if (typeof rawEntry !== 'string' && typeof rawEntry.size === 'number') {
        sizeByPath.set(cleanPath, rawEntry.size);
      }
    }
  }

  const allHtmlPaths = Array.from(htmlPathMap.values());
  const chapters: ChmPlannedChapter[] = [];
  const outline: ChmOutlineEntry[] = [];
  const pathToChapterIndex = new Map<string, number>();
  const seenLower = new Set<string>();

  const addChapter = (canonicalPath: string, title: string): number => {
    const lower = canonicalPath.toLowerCase();
    const existing = pathToChapterIndex.get(lower);
    if (existing !== undefined) return existing;

    const index = chapters.length;
    seenLower.add(lower);
    pathToChapterIndex.set(lower, index);
    const chapter: ChmPlannedChapter = {
      path: canonicalPath,
      title: title || titleFromPath(canonicalPath)
    };
    const size = sizeByPath.get(canonicalPath);
    if (size !== undefined) chapter.size = size;
    chapters.push(chapter);
    return index;
  };

  // 第一层：按 .hhc 顺序收集去重后的有效 HTML 并构建层级目录
  for (const item of options.hhcItems || []) {
    const resolved = item.path
      ? (htmlPathMap.get(normalizeRootPath(item.path).toLowerCase()) ?? null)
      : null;

    let chapterIndex: number | null = null;
    if (resolved) {
      chapterIndex = addChapter(resolved, item.title);
    }

    const outlineItem: ChmOutlineEntry = {
      title: item.title || (resolved ? titleFromPath(resolved) : ''),
      depth: Math.max(0, Number(item.depth) || 0),
      chapterIndex
    };
    if (item.fragment) outlineItem.fragment = item.fragment;
    outline.push(outlineItem);
  }

  const hhcCoveredCount = seenLower.size;
  const totalHtmlCount = allHtmlPaths.length;
  const lowHhcCoverage = totalHtmlCount > 0 && hhcCoveredCount / totalHtmlCount < 0.2;

  // 第二层：.hhc 覆盖率不足 20% 且首页链接提取到有效 HTML 时，按首页顺序补充
  let homeCoveredCount = 0;
  if (lowHhcCoverage && Array.isArray(options.homeLinks) && options.homeLinks.length > 0) {
    for (const link of options.homeLinks) {
      const resolved = link.path
        ? (htmlPathMap.get(normalizeRootPath(link.path).toLowerCase()) ?? null)
        : null;
      if (!resolved) continue;
      const lower = resolved.toLowerCase();
      if (seenLower.has(lower)) continue;

      const idx = addChapter(resolved, link.title);
      homeCoveredCount++;
      const outlineItem: ChmOutlineEntry = {
        title: link.title || titleFromPath(resolved),
        depth: 0,
        chapterIndex: idx
      };
      if (link.fragment) outlineItem.fragment = link.fragment;
      outline.push(outlineItem);
    }
  }

  // 第三层：剩余未覆盖 HTML 按自然序追加
  const remainingPaths = allHtmlPaths
    .filter((path) => !seenLower.has(path.toLowerCase()))
    .sort(compareNaturalPaths);

  let fallbackAddedCount = 0;
  for (const path of remainingPaths) {
    const idx = addChapter(path, titleFromPath(path));
    fallbackAddedCount++;
    if (lowHhcCoverage) {
      outline.push({
        title: titleFromPath(path),
        depth: 0,
        chapterIndex: idx
      });
    }
  }

  inheritOutlineGroupIndices(outline);

  return {
    chapters,
    outline,
    pathToChapterIndex,
    stats: {
      totalHtmlCount,
      hhcCoveredCount,
      homeCoveredCount,
      fallbackAddedCount
    }
  };
}
