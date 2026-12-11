import { watch, type ShallowRef } from 'vue';
import { computeFittedRect } from '../services/readerImagePreview.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useThemeStore } from '../stores/theme.ts';
import { useUiStore } from '../stores/ui.ts';

const CONTROLS = '.md-reader-topbar .md-icon-button, .md-reader-topbar-title, .md-reader-topbar-chapter, .reader-page-arrow';
const SAMPLE_SIZE = 96;
const SAMPLE_CACHE_LIMIT = 12;
// 黑白与同一底色对比度相等的亮度约为 0.179，保留一小段缓冲避免滚动时来回跳色。
const CONTRAST_THRESHOLD = 0.179;
const CONTRAST_HYSTERESIS = 0.008;

const linearChannels = Array.from({ length: 256 }, (_, byte) => {
  const channel = byte / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
});

const clampChannel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

function luminance(r: number, g: number, b: number) {
  return 0.2126 * linearChannels[clampChannel(r)]
    + 0.7152 * linearChannels[clampChannel(g)]
    + 0.0722 * linearChannels[clampChannel(b)];
}

export function parseOpaqueRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  if (!/^rgba?\(/i.test(trimmed)) return null;
  const parts = trimmed.match(/[\d.]+/g)?.map(Number);
  if (!parts || parts.length < 3 || parts.some(Number.isNaN)) return null;
  // 透明色（如 rgba(0, 0, 0, 0)）不能按纯黑处理
  if (parts.length >= 4 && parts[3] <= 0) return null;
  return [
    Math.max(0, Math.min(255, parts[0])),
    Math.max(0, Math.min(255, parts[1])),
    Math.max(0, Math.min(255, parts[2]))
  ];
}

export function resolvePaperSurface(viewport: HTMLElement, explicitSurface?: HTMLElement | null): HTMLElement | null {
  if (explicitSurface) return explicitSurface;
  const clip = viewport.closest('.reader-morph-clip');
  const morphSurface = clip?.querySelector<HTMLElement>(':scope > .reader-morph-surface');
  return morphSurface ?? viewport.closest<HTMLElement>('.reader-surface') ?? viewport.parentElement;
}

export function resolvePaperRgb(viewport: HTMLElement, explicitSurface?: HTMLElement | null): [number, number, number] {
  const surface = resolvePaperSurface(viewport, explicitSurface);
  const surfaceRgb = surface ? parseOpaqueRgb(getComputedStyle(surface).backgroundColor) : null;
  if (surfaceRgb) return surfaceRgb;
  for (let el = viewport.parentElement; el; el = el.parentElement) {
    const rgb = parseOpaqueRgb(getComputedStyle(el).backgroundColor);
    if (rgb) return rgb;
  }
  return [255, 255, 255];
}

function visibleImage(img: HTMLImageElement, viewport: DOMRect) {
  if (!img.complete || !img.naturalWidth || !img.naturalHeight || img.style.visibility === 'hidden') return [];
  const box = img.getBoundingClientRect();
  if (!box.width || !box.height || box.bottom <= viewport.top || box.top >= viewport.bottom) return [];
  const fit = computeFittedRect(box.width, box.height, img.naturalWidth, img.naturalHeight);
  const left = img.classList.contains('object-right') ? box.right - fit.width
    : img.classList.contains('object-left') ? box.left : box.left + fit.left;
  const top = box.top + fit.top;
  const filter = getComputedStyle(img).filter.match(/^brightness\(([\d.]+)\)$/);
  return [{ img, left, top, width: fit.width, height: fit.height, brightness: filter ? Number(filter[1]) : 1 }];
}

export function useReaderChromeContrast(
  viewportRef: ShallowRef<HTMLElement | null>,
  isOpening: () => boolean,
  surfaceRef?: ShallowRef<HTMLElement | null>
) {
  const reader = useReaderStore();
  const theme = useThemeStore();
  const ui = useUiStore();
  const enabled = () => reader.currentBook?.type === 'manga' && !isOpening();
  const cache = new Map<HTMLImageElement, { src: string; pixels: Uint8ClampedArray | null }>();
  let canvas: HTMLCanvasElement | undefined;
  let page: HTMLElement | null = null;
  let frame = 0;

  function pixelsFor(img: HTMLImageElement) {
    const src = img.currentSrc || img.src;
    const cached = cache.get(img);
    if (cached?.src === src) return cached.pixels;
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.width = canvas.height = SAMPLE_SIZE;
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    let pixels: Uint8ClampedArray | null = null;
    try {
      ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      ctx.drawImage(img, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
      pixels = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
    } catch {
      // 跨源图片仍可阅读。重置画布，让后续图片可以正常取样。
      canvas.width = SAMPLE_SIZE;
    }
    cache.set(img, { src, pixels });
    if (cache.size > SAMPLE_CACHE_LIMIT) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
    return pixels;
  }

  function sampleChrome(viewport: HTMLElement) {
    const controls = Array.from(viewport.querySelectorAll<HTMLElement>(CONTROLS)).flatMap(element => {
      const bounds = element.getBoundingClientRect();
      return bounds.width && bounds.height ? [{ element, bounds }] : [];
    });
    if (!controls.length) return;

    const viewportBounds = viewport.getBoundingClientRect();
    const source = reader.layoutConfig.direction === 'vertical' ? viewport.querySelector('[data-reader-scroll]') : page;
    const images = source && viewport.contains(source)
      ? Array.from(source.querySelectorAll<HTMLImageElement>('img.manga-page-img[src]')).flatMap(img => visibleImage(img, viewportBounds))
      : [];
    const paper = resolvePaperRgb(viewport, surfaceRef?.value);
    const paperLuminance = luminance(paper[0], paper[1], paper[2]);

    function sampleAt(x: number, y: number) {
      const image = images.find(({ left, top, width, height }) => x >= left && x < left + width && y >= top && y < top + height);
      const pixels = image && pixelsFor(image.img);
      if (!image || !pixels) return paperLuminance;
      const col = Math.floor((x - image.left) / image.width * SAMPLE_SIZE);
      const row = Math.floor((y - image.top) / image.height * SAMPLE_SIZE);
      const i = (row * SAMPLE_SIZE + col) * 4;
      const alpha = pixels[i + 3] / 255;
      return luminance(
        pixels[i] * image.brightness * alpha + paper[0] * (1 - alpha),
        pixels[i + 1] * image.brightness * alpha + paper[1] * (1 - alpha),
        pixels[i + 2] * image.brightness * alpha + paper[2] * (1 - alpha)
      );
    }

    for (const { element, bounds } of controls) {
      const area = element.querySelector('svg')?.getBoundingClientRect() ?? bounds;
      let total = 0;
      for (const y of [0.2, 0.5, 0.8]) {
        for (const x of [0.1, 0.3, 0.5, 0.7, 0.9]) {
          total += sampleAt(area.left + x * area.width, area.top + y * area.height);
        }
      }
      const previous = element.dataset.readerContrast;
      const threshold = CONTRAST_THRESHOLD + (previous === 'white' ? CONTRAST_HYSTERESIS : previous === 'black' ? -CONTRAST_HYSTERESIS : 0);
      const ink = total / 15 >= threshold ? 'black' : 'white';
      if (ink !== previous) element.dataset.readerContrast = ink;
    }
  }

  function updateChromeContrast() {
    const viewport = viewportRef.value;
    if (!viewport || !enabled() || !ui.readerChromeVisible || frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (ui.readerChromeVisible && enabled() && viewportRef.value === viewport) sampleChrome(viewport);
    });
  }

  function setContrastPage(slot: HTMLElement | null) {
    page = slot;
    updateChromeContrast();
  }

  watch([viewportRef, () => surfaceRef?.value ?? null, enabled], ([viewport, explicitSurface, active], _, onCleanup) => {
    if (!viewport || !active) return;
    const surface = resolvePaperSurface(viewport, explicitSurface);
    const onPaperTransitionEnd = (event: TransitionEvent) => {
      if (event.target === surface && event.propertyName === 'background-color') updateChromeContrast();
    };
    const observer = new ResizeObserver(updateChromeContrast);
    observer.observe(viewport);
    surface?.addEventListener('transitionend', onPaperTransitionEnd);
    for (const event of ['load', 'error', 'scroll']) {
      viewport.addEventListener(event, updateChromeContrast, { capture: true, passive: true });
    }
    updateChromeContrast();
    onCleanup(() => {
      observer.disconnect();
      surface?.removeEventListener('transitionend', onPaperTransitionEnd);
      for (const event of ['load', 'error', 'scroll']) viewport.removeEventListener(event, updateChromeContrast, true);
      cancelAnimationFrame(frame);
      frame = 0;
      viewport.querySelectorAll<HTMLElement>('[data-reader-contrast]').forEach(element => delete element.dataset.readerContrast);
      cache.clear();
      canvas = undefined;
    });
  }, { flush: 'post' });

  watch(() => [ui.readerChromeVisible, theme.effectiveSurfaceMode, theme.readerSurfaceMode, theme.pureBlackMode,
    reader.layoutConfig.direction, reader.layoutConfig.webtoonFit], updateChromeContrast, { flush: 'post' });
  watch([() => reader.currentBook?.id, () => reader.layoutConfig.direction === 'vertical'], () => { page = null; }, { flush: 'sync' });

  return { setContrastPage, updateChromeContrast };
}
