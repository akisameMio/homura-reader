/* ============================================================================
   HOMURA · 通用小工具
   ========================================================================== */

import type { Book, BookFormat } from '../types.ts';

export function escapeHtml(str: unknown) {
  return String(str || '').replace(/[&<>"']/g, (m: string) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  } as Record<string, string>)[m]);
}

/** 反复剥离可能嵌套构造的 HTML 标签，消除残留尖括号 */
export function stripHtmlTags(input: unknown): string {
  let result = String(input ?? '');
  if (!result) return '';
  let previous = '';
  while (result !== previous) {
    previous = result;
    result = result.replace(/<[^<>]*>/g, '');
  }
  return result.replace(/[<>]/g, '');
}

// 优先将应用内的滚动容器回到顶部，使用窗口滚动的布局走窗口。
export function scrollAppToTop(behavior: ScrollBehavior = 'auto') {
  const scrollers = document.querySelectorAll('[data-app-scroll]');
  let scrolled = false;
  scrollers.forEach(node => {
    if (node.scrollHeight <= node.clientHeight + 1) return;
    node.scrollTo({ top: 0, behavior });
    scrolled = true;
  });
  if (!scrolled) window.scrollTo({ top: 0, behavior });
}

function normalizedUrl(url: unknown) {
  return String(url || '')
    .replace(/[\u0000-\u0020\u007f-\u009f]/g, '')
    .trim();
}

function urlProtocol(url: unknown) {
  const probe = normalizedUrl(url);
  const match = probe.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
  return match ? match[1].toLowerCase() : '';
}

export function isSafeLinkUrl(url: unknown) {
  const normalized = normalizedUrl(url);
  if (!normalized || normalized.startsWith('//') || normalized.includes('\\')) return false;
  const protocol = urlProtocol(url);
  return !protocol || ['http', 'https', 'mailto', 'tel'].includes(protocol);
}

// 书内图片只允许嵌入位图或相对路径，避免 HTML 内容在阅读时偷偷发起外部请求。
export function isSafeImageUrl(url: unknown) {
  const raw = String(url || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!raw) return false;
  if (/^data:image\/(?:jpeg|png|gif|webp|avif|bmp);base64,[a-z0-9+/=\s]+$/i.test(raw)) return true;
  const protocol = urlProtocol(raw);
  if (protocol) return false;
  // 浏览器会把反斜杠规范化为斜杠，必须一并挡住伪协议相对地址。
  return !raw.startsWith('//') && !raw.includes('\\');
}

// 书籍格式：优先读 format 字段；旧存档没有该字段时按 id 前缀推断，避免老书筛选失效。
const FORMAT_BY_ID_PREFIX = [
  ['epub_', 'epub'],
  ['cbz_', 'cbz'],
  ['pdf_', 'pdf'],
  ['mobi_', 'mobi'],
  ['azw3_', 'azw3'],
  ['chm_', 'chm'],
  ['md_', 'markdown'],
  ['txt_', 'txt'],
  ['img_', 'images']
];

export function resolveBookFormat(book: Book | null | undefined): BookFormat | string | null {
  if (!book) return null;
  if (book.format) return book.format;
  const id = String(book.id || '');
  const hit = FORMAT_BY_ID_PREFIX.find(([prefix]) => id.startsWith(prefix));
  if (hit) return hit[1];
  // 早期 EPUB 直接以 type 标记，仍按 EPUB 归类
  return (book.type as string) === 'epub' ? 'epub' : null;
}

const UNSAFE_SEGMENT_RE = /[\u0000-\u001f\u007f\\/:*?"<>|]/g;
const utf8Encoder = new TextEncoder();

function fnv1a32(bytes: Uint8Array): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function splitFileExtension(name: string): [string, string] {
  if (name.length > 11 && name.slice(-11).toLowerCase() === '.kepub.epub') {
    return [name.slice(0, -11), name.slice(-11)];
  }
  const dot = name.lastIndexOf('.');
  if (dot > 0) {
    const after = name.slice(dot + 1);
    if (/^[0-9A-Za-z]{1,16}$/.test(after)) {
      return [name.slice(0, dot), name.slice(dot)];
    }
  }
  return [name, ''];
}

function utf8CodePointBytes(cp: number): number {
  if (cp <= 0x7f) return 1;
  if (cp <= 0x7ff) return 2;
  if (cp <= 0xffff) return 3;
  return 4;
}

/** 清理路径段中的非法字符并规避空名称或相对目录段 */
export function sanitizePathSegmentChars(name: unknown, fallback = 'source'): string {
  const segment = String(name || fallback).replace(UNSAFE_SEGMENT_RE, '_');
  return !segment || segment === '.' || segment === '..' ? fallback : segment;
}

/** 按字符与 UTF-8 字节上限安全截断文件名，保留扩展名并附加确定性哈希避免冲突 */
export function sanitizeFileSegment(
  name: unknown,
  options: { maxChars?: number; maxBytes?: number; fallback?: string } = {}
): string {
  const maxChars = options.maxChars ?? 160;
  const maxBytes = options.maxBytes ?? 200;
  const fallback = options.fallback ?? 'source';
  const sanitized = sanitizePathSegmentChars(name, fallback);
  const totalBytes = utf8Encoder.encode(sanitized);
  if (Array.from(sanitized).length <= maxChars && totalBytes.byteLength <= maxBytes) {
    return sanitized;
  }

  const [stem, ext] = splitFileExtension(sanitized);
  const suffix = `_${fnv1a32(totalBytes).toString(16).padStart(8, '0')}`;
  const extChars = Array.from(ext).length;
  const extBytes = utf8Encoder.encode(ext).byteLength;
  const stemMaxChars = Math.max(0, maxChars - extChars - suffix.length);
  const stemMaxBytes = Math.max(0, maxBytes - extBytes - suffix.length);

  let prefix = '';
  let prefixChars = 0;
  let prefixBytes = 0;
  for (const ch of stem) {
    const chBytes = utf8CodePointBytes(ch.codePointAt(0) ?? 0);
    if (prefixChars + 1 > stemMaxChars || prefixBytes + chBytes > stemMaxBytes) {
      break;
    }
    prefix += ch;
    prefixChars += 1;
    prefixBytes += chBytes;
  }
  if (!prefix || prefix === '.' || prefix === '..') {
    prefix = fallback;
  }
  return `${prefix}${suffix}${ext}`;
}
