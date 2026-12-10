<template>
  <div
    class="transition-preview"
    :class="[`is-${mode}`, `is-fit-${scrollFit}`, { 'is-manga': manga }]"
    aria-hidden="true"
  >
    <div class="transition-viewport">
      <!-- 滑动：上页覆盖滑出，露出底下静止的下一页 -->
      <div v-if="mode === 'slide'" class="stage-slide">
        <div class="cover-stack">
          <div class="mini-page cover-under">
            <template v-if="manga">
              <div class="manga-grid is-alt">
                <span class="manga-panel is-accent"></span>
                <span class="manga-panel"></span>
                <span class="manga-panel is-wide"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker is-muted"></span>
              <span class="page-line"></span>
              <span class="page-line is-medium"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
            <span class="cover-dimmer"></span>
          </div>
          <div class="mini-page cover-top is-primary">
            <template v-if="manga">
              <div class="manga-grid">
                <span class="manga-panel is-wide"></span>
                <span class="manga-panel"></span>
                <span class="manga-panel is-accent"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker"></span>
              <span class="page-line is-indent"></span>
              <span class="page-line"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
          </div>
        </div>
        <div class="viewport-rail is-horizontal">
          <span class="rail-thumb"></span>
        </div>
      </div>

      <!-- 平移：双页并排同步横移推入 -->
      <div v-else-if="mode === 'push'" class="stage-push">
        <div class="slide-track">
          <div class="mini-page is-primary">
            <template v-if="manga">
              <div class="manga-grid">
                <span class="manga-panel is-wide"></span>
                <span class="manga-panel"></span>
                <span class="manga-panel is-accent"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker"></span>
              <span class="page-line is-indent"></span>
              <span class="page-line"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
          </div>
          <div class="mini-page">
            <template v-if="manga">
              <div class="manga-grid is-alt">
                <span class="manga-panel is-accent"></span>
                <span class="manga-panel"></span>
                <span class="manga-panel is-wide"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker is-muted"></span>
              <span class="page-line"></span>
              <span class="page-line is-medium"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
          </div>
        </div>
        <div class="viewport-rail is-horizontal">
          <span class="rail-thumb"></span>
        </div>
      </div>

      <!-- 卷页：立体仿真掀页 -->
      <div v-else-if="mode === 'curl'" class="stage-curl">
        <div class="curl-book">
          <div class="mini-page curl-under">
            <template v-if="manga">
              <div class="manga-grid is-alt">
                <span class="manga-panel"></span>
                <span class="manga-panel is-accent"></span>
                <span class="manga-panel is-wide"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker is-muted"></span>
              <span class="page-line"></span>
              <span class="page-line is-medium"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
          </div>
          <div class="curl-shadow"></div>
          <div class="mini-page curl-leaf is-primary">
            <template v-if="manga">
              <div class="manga-grid">
                <span class="manga-panel is-wide"></span>
                <span class="manga-panel is-accent"></span>
                <span class="manga-panel"></span>
              </div>
            </template>
            <template v-else>
              <span class="page-kicker"></span>
              <span class="page-line is-indent"></span>
              <span class="page-line"></span>
              <span class="page-line is-short"></span>
              <span class="page-folio"><i></i></span>
            </template>
            <span class="curl-sheen"></span>
          </div>
        </div>
      </div>

      <!-- 淡入：原地叠放交叉渐隐 -->
      <div v-else-if="mode === 'fade'" class="stage-fade">
        <div class="mini-page fade-layer is-a is-primary">
          <template v-if="manga">
            <div class="manga-grid">
              <span class="manga-panel is-wide"></span>
              <span class="manga-panel"></span>
              <span class="manga-panel is-accent"></span>
            </div>
          </template>
          <template v-else>
            <span class="page-kicker"></span>
            <span class="page-line is-indent"></span>
            <span class="page-line"></span>
            <span class="page-line is-short"></span>
            <span class="page-folio"><i></i></span>
          </template>
        </div>
        <div class="mini-page fade-layer is-b">
          <template v-if="manga">
            <div class="manga-grid is-alt">
              <span class="manga-panel is-accent"></span>
              <span class="manga-panel"></span>
              <span class="manga-panel is-wide"></span>
            </div>
          </template>
          <template v-else>
            <span class="page-kicker is-muted"></span>
            <span class="page-line"></span>
            <span class="page-line is-medium"></span>
            <span class="page-line is-short"></span>
            <span class="page-folio"><i></i></span>
          </template>
        </div>
      </div>

      <!-- 条漫 / 连续滚动：纵向无限流，宽度联动滚动宽度 -->
      <div v-else class="stage-scroll">
        <div class="scroll-column">
          <div class="scroll-strip">
            <div v-for="idx in 2" :key="idx" class="scroll-group">
              <template v-if="manga">
                <div class="scroll-card is-tall">
                  <span class="manga-panel is-accent"></span>
                </div>
                <div class="scroll-card is-split">
                  <span class="manga-panel"></span>
                  <span class="manga-panel"></span>
                </div>
              </template>
              <template v-else>
                <div class="scroll-card">
                  <span class="page-kicker"></span>
                  <span class="page-line is-indent"></span>
                  <span class="page-line"></span>
                  <span class="page-line is-short"></span>
                </div>
                <div class="scroll-card">
                  <span class="page-line"></span>
                  <span class="page-line is-medium"></span>
                  <span class="page-line is-short"></span>
                </div>
              </template>
            </div>
          </div>
        </div>
        <div class="viewport-rail is-vertical">
          <span class="rail-thumb"></span>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
defineProps({
  mode: { type: String, default: 'slide' },
  scrollFit: { type: String, default: 'screen' },
  manga: { type: Boolean, default: false }
});
</script>

<style scoped>
.transition-preview {
  --preview-cover-shift: -124px;
  --preview-push-shift: -128px;
  --preview-rail-y: 74px;
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 14px 16px 6px;
}

.transition-viewport {
  position: relative;
  width: 100%;
  height: 116px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 68%, transparent);
  border-radius: 14px;
  background: var(--md-surface-low);
}

/* 通用微缩书页与排版骨架 */
.mini-page {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding: 12px 12px 10px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 62%, transparent);
  border-radius: 9px;
  background: var(--md-surface);
  box-shadow: 0 4px 12px -6px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent);
}

.page-kicker {
  display: block;
  width: 38%;
  height: 3.5px;
  margin-bottom: 2px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary) 62%, var(--md-outline-variant));
}

.page-kicker.is-muted {
  background: color-mix(in oklab, var(--md-outline) 55%, var(--md-surface));
}

.page-line {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 92%, transparent);
}

.page-line.is-indent {
  width: 86%;
  margin-left: 14%;
}

.page-line.is-medium {
  width: 82%;
}

.page-line.is-short {
  width: 58%;
}

.page-folio {
  display: flex;
  justify-content: flex-end;
  margin-top: auto;
  padding-top: 2px;
}

.page-folio i {
  display: block;
  width: 14px;
  height: 2px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 75%, transparent);
}

/* 漫画分格骨架 */
.manga-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-template-rows: 1.1fr 1fr;
  gap: 4.5px;
  width: 100%;
  height: 100%;
}

.manga-grid.is-alt {
  grid-template-rows: 1fr 1.1fr;
}

.manga-panel {
  display: block;
  min-height: 0;
  border-radius: 3.5px;
  background: var(--md-surface-container);
}

.manga-panel.is-wide {
  grid-column: 1 / -1;
}

.manga-panel.is-accent {
  background: color-mix(in oklab, var(--md-primary-container) 78%, var(--md-surface-container));
}

/* 导轨指示器 */
.viewport-rail {
  position: absolute;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

.viewport-rail.is-horizontal {
  bottom: 8px;
  left: 50%;
  width: 50px;
  height: 3px;
  transform: translateX(-50%);
}

.viewport-rail.is-horizontal .rail-thumb {
  display: block;
  width: 22px;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
  animation: preview-rail-x 2.8s var(--md-ease-emphasized);
}

.viewport-rail.is-vertical {
  top: 15px;
  right: 8px;
  bottom: 15px;
  width: 3px;
}

.viewport-rail.is-vertical .rail-thumb {
  display: block;
  width: 100%;
  height: 28px;
  border-radius: inherit;
  background: var(--md-primary);
  animation: preview-rail-y 3.8s linear;
}

/* 1. 滑动模式（覆盖滑出露出底页） */
.stage-slide {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  padding-bottom: 9px;
}

.cover-stack {
  position: relative;
  width: 112px;
  height: 80px;
}

.cover-under,
.cover-top {
  position: absolute;
  inset: 0;
}

.cover-under {
  overflow: hidden;
}

.cover-dimmer {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: color-mix(in oklab, var(--md-shadow-color-soft) 14%, transparent);
  opacity: 0;
  pointer-events: none;
  animation: preview-cover-dimmer 2.8s var(--md-ease-emphasized);
}

.cover-top {
  z-index: 1;
  animation: preview-cover-top 2.8s var(--md-ease-emphasized);
}

/* 1b. 平移模式（双页并排同步横移 + 留白间距） */
.stage-push {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 100%;
  padding-bottom: 9px;
}

.slide-track {
  position: relative;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 16px;
  margin-left: -56px;
  animation: preview-slide-track 2.8s var(--md-ease-emphasized);
}

.stage-push .mini-page {
  width: 112px;
  height: 80px;
  flex: none;
}

/* 2. 卷页模式 */
.stage-curl {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  perspective: 410px;
}

.curl-book {
  position: relative;
  width: 110px;
  height: 84px;
  transform-style: preserve-3d;
}

.curl-under,
.curl-leaf {
  position: absolute;
  inset: 0;
}

.curl-under {
  background: color-mix(in oklab, var(--md-surface) 88%, var(--md-surface-container));
}

.curl-shadow {
  position: absolute;
  inset: 1px;
  border-radius: 8px;
  background: linear-gradient(
    90deg,
    color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent) 0%,
    color-mix(in oklab, var(--md-shadow-color-soft) 6%, transparent) 46%,
    transparent 76%
  );
  opacity: 0;
  pointer-events: none;
  animation: preview-curl-shadow 2.8s var(--md-ease-emphasized);
}

.curl-leaf {
  transform-origin: left center;
  backface-visibility: hidden;
  animation: preview-curl-leaf 2.8s var(--md-ease-emphasized);
}

.curl-sheen {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(
    105deg,
    transparent 56%,
    color-mix(in oklab, var(--md-surface-highest) 72%, transparent) 84%,
    color-mix(in oklab, var(--md-outline-variant) 42%, transparent) 100%
  );
  opacity: 0;
  pointer-events: none;
  animation: preview-curl-shadow 2.8s var(--md-ease-emphasized);
}

/* 3. 淡入模式 */
.stage-fade {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
}

.fade-layer {
  position: absolute;
  width: 114px;
  height: 84px;
}

.fade-layer.is-a {
  animation: preview-fade-a 2.8s ease-in-out;
}

.fade-layer.is-b {
  animation: preview-fade-b 2.8s ease-in-out;
}

/* 4. 条漫 / 纵向连续滚动模式 */
.stage-scroll {
  position: relative;
  display: flex;
  justify-content: center;
  width: 100%;
  height: 100%;
  padding-right: 10px;
}

.scroll-column {
  width: 55%;
  height: 100%;
  overflow: hidden;
  transition: width var(--md-duration-medium) var(--md-ease-emphasized);
}

.is-fit-medium .scroll-column {
  width: 72%;
}

.is-fit-wide .scroll-column {
  width: 88%;
}

.scroll-strip {
  display: flex;
  flex-direction: column;
  animation: preview-scroll-y 3.9s linear;
}

.scroll-group {
  display: flex;
  flex-direction: column;
  gap: 7px;
  padding-bottom: 7px;
}

.scroll-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 11px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
  border-radius: 8px;
  background: var(--md-surface);
}

.scroll-card.is-tall {
  height: 56px;
  padding: 5.5px;
}

.scroll-card.is-tall .manga-panel {
  height: 100%;
}

.scroll-card.is-split {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4.5px;
  height: 42px;
  padding: 5.5px;
}

/* Keyframes */
@keyframes preview-cover-top {
  0%, 18% { transform: translateX(0); }
  45%, 68% { transform: translateX(var(--preview-cover-shift)); }
  92%, 100% { transform: translateX(0); }
}

@keyframes preview-cover-dimmer {
  0%, 18% { opacity: 1; }
  45%, 68% { opacity: 0; }
  92%, 100% { opacity: 1; }
}

@keyframes preview-slide-track {
  0%, 18% { transform: translateX(0); }
  45%, 68% { transform: translateX(var(--preview-push-shift)); }
  92%, 100% { transform: translateX(0); }
}

@keyframes preview-rail-x {
  0%, 18% { transform: translateX(0); }
  45%, 68% { transform: translateX(28px); }
  92%, 100% { transform: translateX(0); }
}

@keyframes preview-curl-leaf {
  0%, 16% { transform: rotateY(0deg); }
  46%, 64% { transform: rotateY(-54deg); }
  92%, 100% { transform: rotateY(0deg); }
}

@keyframes preview-curl-shadow {
  0%, 16% { opacity: 0; }
  46%, 64% { opacity: 1; }
  92%, 100% { opacity: 0; }
}

@keyframes preview-fade-a {
  0%, 22% { opacity: 1; transform: scale(1); }
  48%, 72% { opacity: 0; transform: scale(0.975); }
  94%, 100% { opacity: 1; transform: scale(1); }
}

@keyframes preview-fade-b {
  0%, 22% { opacity: 0; transform: scale(1.02); }
  48%, 72% { opacity: 1; transform: scale(1); }
  94%, 100% { opacity: 0; transform: scale(1.02); }
}

@keyframes preview-scroll-y {
  0% { transform: translateY(0); }
  100% { transform: translateY(-50%); }
}

@keyframes preview-rail-y {
  0% { transform: translateY(0); }
  100% { transform: translateY(var(--preview-rail-y)); }
}

@media (max-width: 899px) {
  .transition-preview {
    --preview-cover-shift: -108px;
    --preview-push-shift: -108px;
    --preview-rail-y: 88px;
    padding: 12px 14px 4px;
  }

  .transition-viewport {
    height: 148px;
    border-radius: 14px;
  }

  .mini-page {
    gap: 7.5px;
    padding: 12px 11px 10px;
    border-radius: 10px;
  }

  .stage-slide,
  .stage-push {
    padding-bottom: 16px;
  }

  .viewport-rail.is-horizontal {
    bottom: 10px;
  }

  .cover-stack,
  .stage-push .mini-page {
    width: 92px;
    height: 104px;
  }

  .slide-track {
    gap: 16px;
    margin-left: -46px;
  }

  .curl-book,
  .fade-layer {
    width: 94px;
    height: 108px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .cover-top,
  .cover-dimmer,
  .slide-track,
  .viewport-rail:is(.is-horizontal, .is-vertical) .rail-thumb,
  .curl-leaf,
  .curl-shadow,
  .curl-sheen,
  .fade-layer:is(.is-a, .is-b),
  .scroll-strip {
    animation: none;
  }

  .cover-top {
    transform: translateX(-34px);
  }

  .cover-dimmer {
    opacity: 0.45;
  }

  .slide-track {
    transform: translateX(-28px);
  }

  .curl-leaf {
    transform: rotateY(-36deg);
  }

  .curl-shadow,
  .curl-sheen {
    opacity: 0.75;
  }

  .fade-layer.is-a {
    opacity: 0.45;
    transform: translateX(-9px);
  }

  .fade-layer.is-b {
    opacity: 0.92;
    transform: translateX(9px);
  }

  .scroll-column {
    transition: none;
  }
}
</style>
