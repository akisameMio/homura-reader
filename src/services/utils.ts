/* ============================================================================
   HOMURA · 通用小工具
   ========================================================================== */

import type { Book, BookFormat } from '../types.ts';

export function escapeHtml(str: unknown) {
  return String(str || '').replace(/[&<>"']/g, (m: string) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  } as Record<string, string>)[m]);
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
