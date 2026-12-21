/* ============================================================================
   HOMURA · 阅读内容净化
   ----------------------------------------------------------------------------
   EPUB 的 XHTML 与 MOBI 的正文都会通过 v-html 进入阅读器，必须在解析阶段
   移除脚本、事件属性与外部资源。这里使用标签/属性白名单，同时保留常见排版、
   表格、脚注与 SVG。两条路径共用同一份清单，避免各自演化出现防护漂移。
   ========================================================================== */

import { isSafeImageUrl, isSafeLinkUrl } from './utils.ts';
import { sanitizeInlineStyle } from './epubCss.ts';

export interface SanitizeOptions {
  /** Shadow DOM 模式下放行安全 class 与白名单清洗后的内联 style */
  preserveStyles?: boolean;
}

const ALLOWED_TAGS = new Set([
  'a', 'abbr', 'address', 'article', 'aside', 'b', 'big', 'blockquote', 'br',
  'caption', 'center', 'cite', 'code', 'col', 'colgroup', 'dd', 'del', 'details',
  'dfn', 'div', 'dl', 'dt', 'em', 'figcaption', 'figure', 'font', 'footer',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'i', 'img', 'ins', 'kbd',
  'li', 'main', 'mark', 'nav', 'ol', 'p', 'pre', 'q', 'rb', 'rp', 'rt', 'rtc',
  'ruby', 's', 'samp', 'section', 'small', 'span', 'strike', 'strong', 'sub',
  'summary', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'time',
  'tr', 'tt', 'u', 'ul', 'var', 'wbr',
  // 常见 EPUB 封面/插图会使用内联 SVG；脚本与事件属性仍会被统一剔除。
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon',
  'defs', 'use', 'image', 'title', 'desc', 'clippath', 'lineargradient',
  'radialgradient', 'stop', 'pattern',
  // MathML 基础标签
  'math', 'mrow', 'mi', 'mn', 'mo', 'msup', 'msub', 'msubsup', 'mfrac',
  'msqrt', 'mroot', 'mtext', 'mspace', 'mtable', 'mtr', 'mtd'
]);

const DROP_WITH_CONTENT = new Set([
  'script', 'style', 'iframe', 'object', 'embed', 'applet', 'frame', 'frameset',
  'form', 'input', 'button', 'select', 'option', 'optgroup', 'textarea', 'link',
  'meta', 'base', 'template', 'noscript', 'noembed', 'noframes', 'xmp', 'plaintext',
  'annotation-xml', 'video', 'audio', 'source', 'track',
  'canvas', 'map', 'area', 'portal', 'foreignobject', 'animate', 'animatemotion',
  'animatetransform', 'set', 'handler'
]);

// 默认不保留 class / style，避免书内 HTML 借应用自身的 Tailwind 类覆盖阅读器界面；
// 仅在 Shadow DOM 隔离渲染路径下通过 preserveStyles 放行安全样式。
const GLOBAL_ATTRS = new Set([
  'id', 'title', 'lang', 'dir', 'role', 'alt', 'width', 'height',
  'align', 'valign', 'colspan', 'rowspan', 'headers', 'scope', 'start',
  'reversed', 'value', 'type', 'datetime', 'abbr', 'axis', 'border',
  'cellpadding', 'cellspacing', 'color', 'size', 'face', 'open'
]);

const SVG_ATTRS = new Set([
  'viewbox', 'preserveaspectratio', 'd', 'x', 'y', 'x1', 'x2', 'y1', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'transform',
  'opacity', 'fill', 'fill-opacity', 'fill-rule', 'stroke', 'stroke-width',
  'stroke-opacity', 'stroke-linecap', 'stroke-linejoin', 'stroke-miterlimit',
  'stroke-dasharray', 'stroke-dashoffset', 'clip-path', 'clip-rule', 'offset',
  'stop-color', 'stop-opacity', 'gradientunits', 'gradienttransform', 'patternunits',
  'patterncontentunits', 'patterntransform'
]);

const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_SVG_USE_ELEMENTS = 64;
const RESERVED_APP_IDS = new Set(['app', 'novelpaginationmeasurer', 'homurathemecolor']);

function isReservedAppId(value: string) {
  const lower = value.trim().toLowerCase();
  return !lower || RESERVED_APP_IDS.has(lower) || lower.startsWith('homura-');
}

function isSafeZipPath(value: unknown) {
  const raw = String(value || '');
  if (!raw || raw.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(raw)) return false;
  const parts = raw.split('/');
  return parts.every(part => !!part && part !== '.' && part !== '..');
}

function svgUrlIsSafe(value: unknown) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '');
  // 拒绝 CSS 反斜杠转义（如 \75rl(...)），避免绕过 url() 检测
  if (text.includes('\\')) return false;
  if (!/url\s*\(/i.test(text)) return true;
  // 含 url( 时只允许 #fragment 内部引用，使用 [\s\S] 防止换行绕过，且不允许未闭合的 url(
  const matches = text.match(/url\s*\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi);
  if (!matches) return false;
  const stripped = text.replace(/url\s*\(\s*(['"]?)([\s\S]*?)\1\s*\)/gi, '');
  if (/url\s*\(/i.test(stripped)) return false;
  return matches.every(item => /^url\s*\(\s*(['"]?)#[a-zA-Z0-9_.:-]+\1\s*\)$/i.test(item));
}

function cleanUrlValue(value: unknown) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function sanitizeClassList(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .split(/\s+/)
    .filter(token => /^[a-zA-Z0-9_-]+$/.test(token))
    .join(' ');
}

function sanitizeAttributes(el: Element, tagName: string, isSvg: boolean, options: SanitizeOptions = {}) {
  const elId = (el.getAttribute('id') || '').trim();
  const preserveStyles = options.preserveStyles === true;
  for (const attr of Array.from(el.attributes) as Attr[]) {
    const name = attr.name.toLowerCase();
    const value = attr.value;

    if (name.startsWith('on') || name === 'srcset' || name === 'srcdoc') {
      el.removeAttribute(attr.name);
      continue;
    }

    if (name === 'style') {
      if (!preserveStyles) {
        el.removeAttribute(attr.name);
        continue;
      }
      const safeStyle = sanitizeInlineStyle(value);
      if (safeStyle) attr.value = safeStyle;
      else el.removeAttribute(attr.name);
      continue;
    }

    if (name === 'class') {
      if (!preserveStyles) {
        el.removeAttribute(attr.name);
        continue;
      }
      const safeClass = sanitizeClassList(value);
      if (safeClass) attr.value = safeClass;
      else el.removeAttribute(attr.name);
      continue;
    }

    if (name === 'id') {
      if (isReservedAppId(value)) el.removeAttribute(attr.name);
      continue;
    }

    if (name === 'data-zip-path') {
      if ((tagName !== 'img' && tagName !== 'image') || !isSafeZipPath(value)) {
        el.removeAttribute(attr.name);
      }
      continue;
    }
    if (name === 'epub:type') {
      const safeType = sanitizeClassList(value);
      el.removeAttribute(attr.name);
      if (safeType) el.setAttribute('data-epub-type', safeType);
      continue;
    }
    if (name === 'data-epub-type') {
      const safeType = sanitizeClassList(value);
      if (safeType) attr.value = safeType;
      else el.removeAttribute(attr.name);
      continue;
    }
    if (name.startsWith('aria-')) continue;

    if (name === 'href' || name === 'xlink:href') {
      const cleaned = cleanUrlValue(value);
      const safe = tagName === 'a'
        ? isSafeLinkUrl(cleaned)
        : tagName === 'use'
          ? /^#[a-zA-Z0-9_.:-]+$/.test(cleaned) && (!elId || cleaned !== `#${elId}`)
          : (tagName === 'image' || tagName === 'img') && isSafeImageUrl(cleaned);
      if (!safe) el.removeAttribute(attr.name);
      else attr.value = cleaned;
      continue;
    }

    if (name === 'src') {
      const cleaned = cleanUrlValue(value);
      if (tagName !== 'img' || !isSafeImageUrl(cleaned)) el.removeAttribute(attr.name);
      else attr.value = cleaned;
      continue;
    }

    if ((name === 'fill' || name === 'stroke' || name === 'clip-path' || name === 'filter' || name === 'mask'
      || name === 'marker-start' || name === 'marker-mid' || name === 'marker-end')
      && !svgUrlIsSafe(value)) {
      el.removeAttribute(attr.name);
      continue;
    }

    if (!GLOBAL_ATTRS.has(name) && !(isSvg && SVG_ATTRS.has(name))) {
      el.removeAttribute(attr.name);
    }
  }
}

function isSvgNamespace(el: Element) {
  return el.namespaceURI === SVG_NS;
}

function isInsideSvg(el: Element) {
  if (!isSvgNamespace(el)) return false;
  let parent = el.parentElement;
  while (parent) {
    if (isSvgNamespace(parent) && (parent.localName || parent.tagName).toLowerCase() === 'svg') return true;
    parent = parent.parentElement;
  }
  return false;
}

function unwrap(el: Element) {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  el.remove();
}

const LINK_LIST_CONTAINER_TAGS = new Set([
  'body', 'div', 'nav', 'section', 'article', 'aside', 'main', 'header', 'footer', 'p'
]);
const LINK_LIST_BLOCK_TAGS = new Set([
  'body', 'main', 'section', 'article', 'div', 'nav', 'header', 'footer', 'aside',
  'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'pre',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'table', 'figure', 'hr'
]);
const LINK_LIST_DISALLOWED_DESCENDANTS = new Set([
  ...LINK_LIST_BLOCK_TAGS, 'br', 'img', 'svg', 'image', 'picture', 'math'
]);
const INLINE_LINK_WRAPPERS = new Set([
  'span', 'b', 'strong', 'em', 'i', 'u', 'small', 'font'
]);

function hasDisallowedLinkDescendant(el: Element): boolean {
  for (const child of Array.from(el.querySelectorAll('*'))) {
    const tag = (child.localName || child.tagName).toLowerCase();
    if (LINK_LIST_DISALLOWED_DESCENDANTS.has(tag)) return true;
  }
  return false;
}

export function isIgnorableInlineAnchor(node: Node): boolean {
  if (node.nodeType === 3) return !(node.textContent || '').trim();
  if (node.nodeType === 8) return true;
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  const tag = (el.localName || el.tagName).toLowerCase();
  if (LINK_LIST_DISALLOWED_DESCENDANTS.has(tag)) return false;
  return !(el.textContent || '').trim() && !hasDisallowedLinkDescendant(el);
}

/** 判断节点是否为目录项级行内链接（或其纯行内样式包装，显式排除 sup/sub 脚注上标）。 */
export function isTocLinkNode(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  const tag = (el.localName || el.tagName).toLowerCase();
  if (tag === 'a') {
    const href = (el.getAttribute('href') || '').trim();
    if (!href || !(el.textContent || '').trim()) return false;
    return !hasDisallowedLinkDescendant(el);
  }
  if (!INLINE_LINK_WRAPPERS.has(tag) || hasDisallowedLinkDescendant(el)) return false;
  let linkChild: Node | null = null;
  for (const child of Array.from(el.childNodes)) {
    if (isIgnorableInlineAnchor(child)) continue;
    if (linkChild || !isTocLinkNode(child)) return false;
    linkChild = child;
  }
  return linkChild !== null;
}

function isInsideSvgOrMath(el: Element): boolean {
  let curr: Element | null = el;
  while (curr) {
    const tag = (curr.localName || curr.tagName).toLowerCase();
    if (curr.namespaceURI === SVG_NS || tag === 'svg' || tag === 'math') return true;
    curr = curr.parentElement;
  }
  return false;
}

type LinkListSegment =
  | { kind: 'block'; node: Node }
  | { kind: 'br'; node: Node }
  | { kind: 'inline'; nodes: Node[]; isLinkList: boolean };

function wrapLinkListSegment(doc: Document, nodes: Node[]): HTMLElement[] {
  const wrapped: HTMLElement[] = [];
  let pendingAnchors: Element[] = [];
  for (const node of nodes) {
    if (isTocLinkNode(node)) {
      const div = doc.createElement('div');
      for (const anchor of pendingAnchors) div.appendChild(anchor);
      pendingAnchors = [];
      div.appendChild(node);
      wrapped.push(div);
    } else if (node.nodeType === 1) {
      pendingAnchors.push(node as Element);
    }
  }
  if (pendingAnchors.length > 0 && wrapped.length > 0) {
    const last = wrapped[wrapped.length - 1];
    for (const anchor of pendingAnchors) last.appendChild(anchor);
  }
  return wrapped;
}

function preserveElementId(target: Element, id: string) {
  if (!id) return;
  if (!target.getAttribute('id')) {
    target.setAttribute('id', id);
    return;
  }
  const marker = target.ownerDocument.createElement('span');
  marker.id = id;
  target.prepend(marker);
}

/** 将同一容器内剥离样式后粘成一行的纯目录链接列表拆分为独立块级 div。 */
export function normalizeInlineLinkLists(root: Element): void {
  if (!root || !root.ownerDocument) return;
  const doc = root.ownerDocument;
  const candidates: Element[] = [];
  const rootTag = (root.localName || root.tagName).toLowerCase();
  if (LINK_LIST_CONTAINER_TAGS.has(rootTag) && !isInsideSvgOrMath(root)) {
    candidates.push(root);
  }
  const showElement = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_ELEMENT : 1;
  const walker = doc.createTreeWalker(root, showElement);
  let current = walker.nextNode();
  while (current) {
    const el = current as Element;
    const tag = (el.localName || el.tagName).toLowerCase();
    if (LINK_LIST_CONTAINER_TAGS.has(tag) && !isInsideSvgOrMath(el)) {
      candidates.push(el);
    }
    current = walker.nextNode();
  }

  for (let idx = candidates.length - 1; idx >= 0; idx--) {
    const container = candidates[idx];
    if (container !== root && !root.contains(container)) continue;
    const containerTag = (container.localName || container.tagName).toLowerCase();
    const isParagraph = containerTag === 'p';
    if (isParagraph && !container.parentNode) continue;

    const segments: LinkListSegment[] = [];
    let inlineNodes: Node[] = [];
    const pushInlineSegment = () => {
      if (!inlineNodes.length) return;
      let linkCount = 0;
      let pureLinks = true;
      for (const child of inlineNodes) {
        if (isTocLinkNode(child)) linkCount++;
        else if (!isIgnorableInlineAnchor(child)) pureLinks = false;
      }
      segments.push({
        kind: 'inline',
        nodes: inlineNodes,
        isLinkList: pureLinks && linkCount >= 2
      });
      inlineNodes = [];
    };

    for (const child of Array.from(container.childNodes)) {
      if (child.nodeType === 1) {
        const childTag = ((child as Element).localName || (child as Element).tagName).toLowerCase();
        if (childTag === 'br') {
          pushInlineSegment();
          segments.push({ kind: 'br', node: child });
          continue;
        }
        if (LINK_LIST_BLOCK_TAGS.has(childTag)) {
          pushInlineSegment();
          segments.push({ kind: 'block', node: child });
          continue;
        }
      }
      inlineNodes.push(child);
    }
    pushInlineSegment();

    if (!segments.some(seg => seg.kind === 'inline' && seg.isLinkList)) continue;

    const isBlankInlineSeg = (seg: LinkListSegment | undefined) =>
      seg?.kind === 'inline' && !seg.isLinkList && seg.nodes.every(isIgnorableInlineAnchor);

    const hitsLinkList = (index: number, step: -1 | 1): boolean => {
      for (let j = index + step; j >= 0 && j < segments.length; j += step) {
        const seg = segments[j];
        if (seg.kind === 'inline' && seg.isLinkList) return true;
        if (seg.kind === 'br' || isBlankInlineSeg(seg)) continue;
        return false;
      }
      return false;
    };

    const output: Node[] = [];
    let pendingTextNodes: Node[] = [];
    let pendingInlineAnchors: Element[] = [];

    const flushPendingText = () => {
      if (!pendingTextNodes.length) return;
      while (pendingTextNodes.length > 0) {
        const first = pendingTextNodes[0];
        if (first.nodeType === 1 && ((first as Element).localName || (first as Element).tagName).toLowerCase() === 'br') {
          pendingTextNodes.shift();
          continue;
        }
        if (first.nodeType === 3 && !(first.textContent || '').trim()) {
          pendingTextNodes.shift();
          continue;
        }
        break;
      }
      while (pendingTextNodes.length > 0) {
        const last = pendingTextNodes[pendingTextNodes.length - 1];
        if (last.nodeType === 1 && ((last as Element).localName || (last as Element).tagName).toLowerCase() === 'br') {
          pendingTextNodes.pop();
          continue;
        }
        if (last.nodeType === 3 && !(last.textContent || '').trim()) {
          pendingTextNodes.pop();
          continue;
        }
        break;
      }
      const hasMeaningful = pendingTextNodes.some(node => !isIgnorableInlineAnchor(node));
      if (hasMeaningful) {
        const wrapper = doc.createElement(isParagraph ? 'p' : 'div');
        for (const anchor of pendingInlineAnchors) wrapper.appendChild(anchor);
        pendingInlineAnchors = [];
        for (const node of pendingTextNodes) wrapper.appendChild(node);
        output.push(wrapper);
      } else {
        for (const node of pendingTextNodes) {
          if (node.nodeType === 1) pendingInlineAnchors.push(node as Element);
        }
      }
      pendingTextNodes = [];
    };

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind === 'br') {
        if (hitsLinkList(i, -1) || hitsLinkList(i, 1)) continue;
        pendingTextNodes.push(seg.node);
        continue;
      }
      if (seg.kind === 'inline' && !seg.isLinkList) {
        pendingTextNodes.push(...seg.nodes);
        continue;
      }
      flushPendingText();
      if (seg.kind === 'block') {
        if (pendingInlineAnchors.length > 0) {
          if (seg.node.nodeType === 1) {
            for (let k = pendingInlineAnchors.length - 1; k >= 0; k--) {
              (seg.node as Element).prepend(pendingInlineAnchors[k]);
            }
          } else {
            output.push(...pendingInlineAnchors);
          }
          pendingInlineAnchors = [];
        }
        output.push(seg.node);
      } else {
        const wrapped = wrapLinkListSegment(doc, [...pendingInlineAnchors, ...seg.nodes]);
        pendingInlineAnchors = [];
        output.push(...wrapped);
      }
    }
    flushPendingText();
    if (pendingInlineAnchors.length > 0) {
      const lastElement = [...output].reverse().find((node): node is Element => node.nodeType === 1);
      if (lastElement) {
        for (const anchor of pendingInlineAnchors) lastElement.appendChild(anchor);
      } else {
        output.push(...pendingInlineAnchors);
      }
      pendingInlineAnchors = [];
    }

    if (isParagraph) {
      const containerId = (container.getAttribute('id') || '').trim();
      if (containerId) {
        const firstEl = output.find((node): node is Element => node.nodeType === 1);
        if (firstEl) preserveElementId(firstEl, containerId);
      }
      const parent = container.parentNode!;
      for (const node of output) parent.insertBefore(node, container);
      container.remove();
    } else {
      container.replaceChildren(...output);
    }
  }
}

// 就地净化任意元素子树。EPUB 与 MOBI 共用，避免两条路径的标签清单各自演化。
export function sanitizeElement(root: Element, options: SanitizeOptions = {}) {
  if (!root) return;

  const elements: Element[] = [];
  const showElement = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_ELEMENT : 1;
  const walker = root.ownerDocument.createTreeWalker(root, showElement);
  let node = walker.nextNode();
  while (node) {
    elements.push(node as Element);
    node = walker.nextNode();
  }

  let svgUseCount = 0;
  for (const el of elements) {
    if (!el.isConnected) continue;
    const tagName = (el.localName || el.tagName).toLowerCase();

    if (DROP_WITH_CONTENT.has(tagName)) {
      el.remove();
      continue;
    }
    // HTML 命名空间下的 <title> 属于 RCDATA，容易在二次序列化时产生 mXSS，只允许在 SVG 命名空间的 <svg> 内保留。
    if ((tagName === 'title' || tagName === 'desc') && !isInsideSvg(el)) {
      el.remove();
      continue;
    }
    if (tagName === 'use') {
      svgUseCount++;
      if (!isInsideSvg(el) || svgUseCount > MAX_SVG_USE_ELEMENTS) {
        el.remove();
        continue;
      }
    }
    if (!ALLOWED_TAGS.has(tagName)) {
      unwrap(el);
      continue;
    }

    sanitizeAttributes(el, tagName, isSvgNamespace(el), options);
  }

  if (options.preserveStyles !== true) {
    normalizeInlineLinkLists(root);
  }
}

export function sanitizeEpubHtml(html: string, options: SanitizeOptions = {}) {
  if (!html) return '';
  const doc = new DOMParser().parseFromString(String(html).replace(/^\uFEFF/, ''), 'text/html');
  if (!doc.body) return '';

  sanitizeElement(doc.body, options);
  return doc.body.innerHTML.trim();
}

/** 为 Shadow DOM 阅读画布净化 EPUB 正文：保留安全 class 与清洗后的内联 style。 */
export function sanitizeShadowEpubHtml(html: string) {
  return sanitizeEpubHtml(html, { preserveStyles: true });
}
