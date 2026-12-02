/* ============================================================================
   HOMURA · 真实纸面的覆盖滑动与 WebGL 跟手卷页
   ----------------------------------------------------------------------------
   覆盖滑动直接移动双缓冲纸面；卷页由常驻单 Pass WebGL 渲染单帧纸面快照，
   动画与指针状态均由普通对象持有；取消时恢复两槽，调用方决定最终落页。
   ========================================================================== */

import { COVER_SLIDE, COVER_SLIDE_OVERSCAN, clampTurnProgress, curlGeometry, slideGeometry, turnPhase, type TurnSide } from './pageTurnGeometry.ts';
import type { PageSnapshotTexture } from './pageSnapshot.ts';
import { acquireWebGLCurlRenderer, type WebGLCurlRenderer } from './pageTurnWebGL.ts';
import { prefersReducedMotion } from './spring.ts';
import type { ReaderFolio } from './readerLayout.ts';

export type PaperTurnStyle = 'slide' | 'curl';
export interface PageTurnController {
  move(dx: number, dy: number): void;
  finish(commit: boolean, velocity?: number): Promise<boolean>;
  destroy(): void;
}
export interface PageTurnOptions {
  stage: HTMLElement;
  outgoing: HTMLElement;
  incoming: HTMLElement;
  style: PaperTurnStyle;
  forward: boolean;
  side: TurnSide;
  originY: number;
  compact?: boolean;
  lowPower?: boolean;
  snapshot?: PageSnapshotTexture | null;
  renderer?: WebGLCurlRenderer | null;
  pageNumbers?: { label: HTMLElement; outgoing: ReaderFolio[]; incoming: ReaderFolio[]; total: number; showTotal: boolean; };
}

function placePageNumbers(options: PageTurnOptions, onlyPaper?: HTMLElement) {
  // 页码属于各自纸面；预览和纸背都使用冻结的槽位页码，底栏继续负责交互。
  const { stage, outgoing, incoming, pageNumbers: folio } = options;
  const originalLabelOpacity = folio?.label.style.opacity ?? '';
  const originalLabelTransition = folio?.label.style.transition ?? '';
  const pageNumbers: HTMLElement[] = [];
  const bounds = folio?.label.getBoundingClientRect();
  if (folio && bounds?.width && bounds.height) {
    const stageBounds = stage.getBoundingClientRect();
    const fontFamily = document.defaultView?.getComputedStyle(folio.label).fontFamily ?? '';
    const targets: Array<readonly [HTMLElement, ReaderFolio[]]> = onlyPaper
      ? [[onlyPaper, onlyPaper === outgoing ? folio.outgoing : folio.incoming]]
      : [[outgoing, folio.outgoing], [incoming, folio.incoming]];
    for (const [paper, numbers] of targets) {
      const numberLayer = document.createElement('div');
      numberLayer.className = 'reader-turn-page-number';
      numberLayer.setAttribute('aria-hidden', 'true');
      Object.assign(numberLayer.style, { position: 'absolute', left: bounds.left - stageBounds.left + 'px', top: bounds.top - stageBounds.top + 'px', width: bounds.width + 'px', height: bounds.height + 'px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily, whiteSpace: 'nowrap', pointerEvents: 'none' });
      for (const number of numbers) {
        const holder = document.createElement('div');
        holder.className = `md-reader-footer-folio is-${number.position}`;
        holder.dataset.readerFolio = number.position;
        const label = document.createElement('span');
        label.className = 'md-reader-footer-page-label';
        label.textContent = folio.showTotal ? `${number.pageNumber} / ${folio.total}` : String(number.pageNumber);
        holder.appendChild(label);
        numberLayer.appendChild(holder);
      }
      paper.appendChild(numberLayer);
      pageNumbers.push(numberLayer);
    }
    // 禁用 opacity 过渡，确保纸面冻结页码与底栏真实页码在起止帧 0ms 无缝交接，不重影也不闪空。
    folio.label.style.transition = 'none';
    folio.label.style.opacity = '0';
  }

  return () => {
    pageNumbers.forEach(label => label.remove());
    if (folio) {
      folio.label.style.transition = 'none';
      folio.label.style.opacity = originalLabelOpacity;
      void folio.label.offsetWidth;
      folio.label.style.transition = originalLabelTransition;
    }
  };
}

function createCoverSlide(options: PageTurnOptions): PageTurnController {
  const { stage, outgoing, incoming, forward, side } = options;
  const config = options.compact || options.lowPower ? COVER_SLIDE.mobile : COVER_SLIDE.desktop;
  const width = Math.max(1, stage.clientWidth);
  const travel = width + COVER_SLIDE_OVERSCAN;
  const motion = forward ? -side : side;
  const top = forward ? outgoing : incoming;
  const bottom = forward ? incoming : outgoing;
  const originalStyles = [outgoing.style.cssText, incoming.style.cssText];
  const removePageNumbers = placePageNumbers(options);
  const dimmer = document.createElement('div');
  dimmer.className = 'reader-cover-dimmer';
  const edge = document.createElement('div');
  edge.className = 'reader-cover-edge';
  edge.dataset.side = side === 1 ? 'right' : 'left';
  edge.setAttribute('aria-hidden', 'true');
  bottom.appendChild(dimmer);
  stage.appendChild(edge);
  Object.assign(top.style, { opacity: '1', zIndex: '22', borderRadius: '0', willChange: 'transform' });
  Object.assign(bottom.style, { opacity: '1', zIndex: '20', willChange: 'transform' });

  let destroyed = false;
  let progress = 0;
  let raf = 0;
  let resolveAnimation: ((completed: boolean) => void) | null = null;

  function draw() {
    const frame = slideGeometry(width, progress, forward, side, config);
    const transform = `translate3d(${frame.x}px,0,0)`;
    top.style.transform = transform;
    edge.style.transform = transform;
    edge.style.opacity = String(frame.edge);
    dimmer.style.opacity = String(frame.shade);
    bottom.style.transform = `translate3d(${frame.bottomX}px,0,0) scale(${frame.bottomScale})`;
  }

  function cancelAnimation() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    resolveAnimation?.(false);
    resolveAnimation = null;
  }

  draw();
  return {
    move(dx) {
      if (destroyed) return;
      cancelAnimation();
      // 反向跟手从视口边缘起步，出屏缓冲只留给自动收尾。
      const offset = forward ? 0 : COVER_SLIDE_OVERSCAN;
      progress = clampTurnProgress((dx * motion + offset) / travel);
      draw();
    },
    finish(commit, velocity = 0) {
      if (destroyed) return Promise.resolve(false);
      cancelAnimation();
      const start = progress;
      // 反向跟手取消只需退回视口边缘，避免额外 40px 屏外缓冲吞掉小幅度滑动的可见回弹时间。
      const rest = forward ? 0 : Math.min(start, COVER_SLIDE_OVERSCAN / travel);
      const target = commit ? 1 : rest;
      const distance = Math.abs(target - start) * travel;
      if (!distance || prefersReducedMotion()) {
        progress = target;
        draw();
        return Promise.resolve(true);
      }

      const baseDuration = (commit ? config.duration : 260) * Math.sqrt(distance / travel);
      const speed = motion * velocity * (commit ? 1 : -1);
      const duration = Math.max(95, baseDuration / (1 + Math.max(0, speed) * 0.15));
      const slope = Math.max(1.8, Math.min(2.55, speed > 0 ? speed * duration / distance : 2.1));
      let startedAt = performance.now();
      let firstTick = true;
      return new Promise<boolean>(resolve => {
        resolveAnimation = resolve;
        const tick = (now: number) => {
          if (firstTick) {
            firstTick = false;
            if (now <= startedAt) startedAt = now - 8;
          }
          const t = clampTurnProgress((now - startedAt) / duration);
          const eased = t * (slope + t * (3 - 2 * slope + t * (slope - 2)));
          progress = start + (target - start) * eased;
          draw();
          if (t < 1) raf = requestAnimationFrame(tick);
          else {
            raf = 0;
            resolveAnimation = null;
            resolve(true);
          }
        };
        raf = requestAnimationFrame(tick);
      });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAnimation();
      edge.remove();
      dimmer.remove();
      removePageNumbers();
      outgoing.style.cssText = originalStyles[0];
      incoming.style.cssText = originalStyles[1];
    }
  };
}

export function createPageTurn(options: PageTurnOptions): PageTurnController {
  if (options.style === 'slide' || !options.snapshot) return createCoverSlide(options);

  const { stage, outgoing, incoming, forward, side, snapshot } = options;
  const renderer = options.renderer ?? acquireWebGLCurlRenderer(stage);
  const width = Math.max(1, stage.clientWidth);
  const height = Math.max(1, stage.clientHeight);
  if (!renderer || !renderer.begin(snapshot, width, height, stage)) {
    return createCoverSlide(options);
  }

  const originY = Math.max(0, Math.min(height, options.originY));
  const bottom = forward ? incoming : outgoing;
  const originalStyles = [outgoing.style.cssText, incoming.style.cssText];
  const removePageNumbers = placePageNumbers(options, bottom);

  let destroyed = false;
  let progress = 0;
  let lift = 0;
  let moveRaf = 0;
  let finishRaf = 0;
  let resolveAnimation: ((completed: boolean) => void) | null = null;

  outgoing.style.opacity = '0';
  incoming.style.opacity = '0';
  bottom.style.opacity = '1';
  bottom.style.transform = 'none';

  function draw() {
    if (destroyed) return;
    const phase = turnPhase(progress, forward);
    const geometry = curlGeometry(width, originY, phase, lift, side);
    renderer!.draw(geometry, width, height);
  }

  function cancelFinishAnimation() {
    if (finishRaf) cancelAnimationFrame(finishRaf);
    finishRaf = 0;
    resolveAnimation?.(false);
    resolveAnimation = null;
  }

  function cancelAllAnimations() {
    cancelFinishAnimation();
    if (moveRaf) cancelAnimationFrame(moveRaf);
    moveRaf = 0;
  }

  draw();

  return {
    move(dx, dy) {
      if (destroyed) return;
      cancelFinishAnimation();
      const motion = forward ? -side : side;
      progress = clampTurnProgress(dx * motion / (width * 2.25));
      lift = Math.max(-height * 0.6 - originY, Math.min(height * 1.6 - originY, dy));
      if (!moveRaf) {
        moveRaf = requestAnimationFrame(() => {
          moveRaf = 0;
          draw();
        });
      }
    },
    finish(commit) {
      if (destroyed) return Promise.resolve(false);
      cancelAllAnimations();
      const start = progress;
      const target = commit ? 1 : 0;
      const startLift = lift;
      const startPhase = turnPhase(start, forward);
      const amplitude = originY < height * 0.28 ? height * 0.34 : originY > height * 0.72 ? -height * 0.34 : height * 0.05;
      const duration = prefersReducedMotion() ? 0 : Math.max(100, (commit ? 600 : 220) * Math.sqrt(Math.abs(target - start)));
      const startedAt = performance.now();
      return new Promise<boolean>(resolve => {
        resolveAnimation = resolve;
        const tick = (now: number) => {
          if (destroyed) return;
          const t = duration ? clampTurnProgress((now - startedAt) / duration) : 1;
          const eased = t * t * (3 - 2 * t);
          progress = start + (target - start) * eased;
          const phase = turnPhase(progress, forward);
          lift = startLift * (1 - eased) + amplitude * (Math.sin(Math.PI * phase) - (1 - eased) * Math.sin(Math.PI * startPhase));
          draw();
          if (t < 1) finishRaf = requestAnimationFrame(tick);
          else {
            finishRaf = 0;
            resolveAnimation = null;
            resolve(true);
          }
        };
        finishRaf = requestAnimationFrame(tick);
      });
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      cancelAllAnimations();
      renderer!.end();
      removePageNumbers();
      outgoing.style.cssText = originalStyles[0];
      incoming.style.cssText = originalStyles[1];
    }
  };
}
