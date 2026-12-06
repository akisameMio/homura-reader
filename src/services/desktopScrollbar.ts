/* ============================================================================
   HOMURA · 桌面滚动条几何计算
   ----------------------------------------------------------------------------
   将容器高度、滚动位移与轨道长度映射为浮层滑块尺寸与位置，不依赖 Vue / DOM。
   ========================================================================== */

export const DESKTOP_SCROLLBAR_MIN_THUMB = 36;
export const DESKTOP_SCROLLBAR_HIDE_DELAY = 1000;

export interface ScrollbarMetrics {
  scrollable: boolean;
  maxScroll: number;
  thumbSize: number;
  thumbOffset: number;
  maxThumbOffset: number;
}

export interface ScrollbarInput {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  trackLength: number;
  minThumb?: number;
}

const EMPTY_METRICS: ScrollbarMetrics = {
  scrollable: false,
  maxScroll: 0,
  thumbSize: 0,
  thumbOffset: 0,
  maxThumbOffset: 0
};

function clampUnit(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

export function computeScrollbarMetrics(input: ScrollbarInput): ScrollbarMetrics {
  const { scrollHeight, clientHeight, scrollTop, trackLength } = input;
  const minThumb = input.minThumb ?? DESKTOP_SCROLLBAR_MIN_THUMB;
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  if (maxScroll <= 1 || trackLength <= 0 || scrollHeight <= 0 || clientHeight <= 0) {
    return { ...EMPTY_METRICS };
  }

  const rawThumb = (clientHeight / scrollHeight) * trackLength;
  const minSize = Math.min(Math.max(0, minThumb), trackLength);
  const thumbSize = Math.min(trackLength, Math.max(minSize, rawThumb));
  const maxThumbOffset = Math.max(0, trackLength - thumbSize);
  const ratio = clampUnit(scrollTop / maxScroll);

  return {
    scrollable: true,
    maxScroll,
    thumbSize,
    thumbOffset: ratio * maxThumbOffset,
    maxThumbOffset
  };
}

export function scrollTopForThumbOffset(thumbOffset: number, metrics: ScrollbarMetrics): number {
  if (!metrics.scrollable || metrics.maxThumbOffset <= 0 || metrics.maxScroll <= 0) return 0;
  return clampUnit(thumbOffset / metrics.maxThumbOffset) * metrics.maxScroll;
}

export function scrollTopForTrackClick(localY: number, metrics: ScrollbarMetrics): number {
  return scrollTopForThumbOffset(localY - metrics.thumbSize / 2, metrics);
}
