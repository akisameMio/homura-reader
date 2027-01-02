<template>
  <component
    :is="tag"
    class="md-fade-text"
    :class="{
      'is-clamped': lines > 1,
      'is-centered': centered,
      'is-fading': overflowing,
    }"
    :style="lines > 1 ? { '--md-fade-lines': String(lines) } : undefined"
  >
    <span ref="inner" class="md-fade-text-inner"><slot /></span>
  </component>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 磨砂渐隐文字容器
   ----------------------------------------------------------------------------
   取代 text-overflow: ellipsis / -webkit-line-clamp 的「…」截断：
   - lines=1 单行：文本层 mask 右端 24px 渐隐，叠层 backdrop-filter 4px 模糊；
     居中文本不溢出时保持居中，溢出时改为从容器左端起排，只在右端渐隐；
   - lines>1 多行：内层 max-height 按行数裁切（不显示「…」），底部约 1 行高
     垂直渐隐 + 模糊；
   - 仅在真实溢出时加 is-fading（ResizeObserver + MutationObserver 检测），
     不溢出时与普通文本完全一致；Android WebView 无 backdrop-filter 时退化为
     纯 mask 渐隐。
   ========================================================================== */

import { onBeforeUnmount, ref, watch } from 'vue';

const props = withDefaults(defineProps<{
  tag?: string;
  lines?: number;
}>(), {
  tag: 'span',
  lines: 1,
});

const inner = ref<HTMLElement | null>(null);
const overflowing = ref(false);
const centered = ref(false);

let resizeObserver: ResizeObserver | null = null;
let mutationObserver: MutationObserver | null = null;

function measure() {
  const el = inner.value;
  if (!el) return;
  if (props.lines > 1) {
    centered.value = false;
    overflowing.value = el.scrollHeight > el.clientHeight + 1;
    return;
  }
  const align = getComputedStyle(el).textAlign;
  centered.value = align === 'center' || align === '-webkit-center';
  overflowing.value = el.scrollWidth > el.clientWidth + 1;
}

function connect(el: HTMLElement | null) {
  resizeObserver?.disconnect();
  mutationObserver?.disconnect();
  resizeObserver = null;
  mutationObserver = null;
  if (!el) return;
  measure();
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => measure());
    resizeObserver.observe(el);
  }
  if (typeof MutationObserver !== 'undefined') {
    mutationObserver = new MutationObserver(() => measure());
    mutationObserver.observe(el, { childList: true, characterData: true, subtree: true });
  }
  document.fonts?.ready.then(() => measure()).catch(() => {});
}

watch(inner, el => connect(el), { flush: 'post' });

watch(() => props.lines, () => measure(), { flush: 'post' });

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  mutationObserver?.disconnect();
  resizeObserver = null;
  mutationObserver = null;
});
</script>

<style scoped>
.md-fade-text-inner {
  position: relative;
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: clip;
  white-space: nowrap;
}

.md-fade-text.is-clamped .md-fade-text-inner {
  white-space: normal;
  max-height: calc(var(--md-fade-lines, 1) * 1.4em);
  max-height: calc(var(--md-fade-lines, 1) * 1lh);
}

.md-fade-text.is-centered .md-fade-text-inner {
  display: flex;
  justify-content: center;
}

.md-fade-text.is-centered.is-fading .md-fade-text-inner {
  justify-content: flex-start;
}

/* 单行：右侧渐隐 */
.md-fade-text.is-fading:not(.is-clamped) .md-fade-text-inner {
  -webkit-mask-image: linear-gradient(to right, var(--md-surface) calc(100% - 24px), transparent);
  mask-image: linear-gradient(to right, var(--md-surface) calc(100% - 24px), transparent);
}

.md-fade-text.is-fading:not(.is-clamped) .md-fade-text-inner::after {
  content: '';
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 24px;
  pointer-events: none;
  -webkit-backdrop-filter: blur(4px);
  backdrop-filter: blur(4px);
  -webkit-mask-image: linear-gradient(to right, transparent, var(--md-surface));
  mask-image: linear-gradient(to right, transparent, var(--md-surface));
}

/* 多行：底部约 1 行高渐隐 */
.md-fade-text.is-clamped.is-fading .md-fade-text-inner {
  -webkit-mask-image: linear-gradient(to bottom, var(--md-surface) calc(100% - 1.4em), transparent);
  mask-image: linear-gradient(to bottom, var(--md-surface) calc(100% - 1.4em), transparent);
}

.md-fade-text.is-clamped.is-fading .md-fade-text-inner::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1.4em;
  pointer-events: none;
  -webkit-backdrop-filter: blur(4px);
  backdrop-filter: blur(4px);
  -webkit-mask-image: linear-gradient(to bottom, transparent, var(--md-surface));
  mask-image: linear-gradient(to bottom, transparent, var(--md-surface));
}

/* Android WebView 不支持/禁用 backdrop-filter 时退化为纯 mask 渐隐 */
html[data-android-webview] .md-fade-text.is-fading .md-fade-text-inner::before,
html[data-android-webview] .md-fade-text.is-fading .md-fade-text-inner::after {
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
}
</style>
