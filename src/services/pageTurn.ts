/* ============================================================================
   HOMURA · 真实纸面的覆盖滑动与 WebGL 跟手卷页
   ----------------------------------------------------------------------------
   覆盖滑动直接移动双缓冲纸面；卷页由常驻单 Pass WebGL 渲染单帧纸面快照，
   动画与指针状态均由普通对象持有；取消时恢复两槽，调用方决定最终落页。
   ========================================================================== */

import { COVER_SLIDE, COVER_SLIDE_OVERSCAN, PUSH_SLIDE_GAP, clampTurnProgress, curlGeometry, pushGeometry, slideGeometry, turnPhase, type TurnSide } from './pageTurnGeometry.ts';
import type { PageSnapshotTexture } from './pageSnapshot.ts';
import { acquireWebGLCurlRenderer, type WebGLCurlRenderer } from './pageTurnWebGL.ts';
import { prefersReducedMotion } from './spring.ts';
import type { ReaderFolio } from './readerLayout.ts';

export type PaperTurnStyle = 'slide' | 'push' | 'curl';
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

interface LabelBaseline {
  opacity: string;
  transition: string;
  token: number;
  raf1: number;
  raf2: number;
}

const labelBaselines = new WeakMap<HTMLElement, LabelBaseline>();

function cancelBaselineRestore(baseline: LabelBaseline | undefined) {
  if (!baseline || typeof cancelAnimationFrame !== 'function') return;
  if (baseline.raf1) {
    cancelAnimationFrame(baseline.raf1);
    baseline.raf1 = 0;
  }
  if (baseline.raf2) {
    cancelAnimationFrame(baseline.raf2);
    baseline.raf2 = 0;
  }
}

function placePageNumbers(options: PageTurnOptions, onlyPaper?: HTMLElement) {
  // 页码属于各自纸面；预览和纸背都使用冻结的槽位页码，底栏继续负责交互。
  const { stage, outgoing, incoming, pageNumbers: folio } = options;
  const pageNumbers: HTMLElement[] = [];
  const bounds = folio?.label.getBoundingClientRect();
  let hideToken = 0;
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
    const prev = labelBaselines.get(folio.label);
    cancelBaselineRestore(prev);
    hideToken = (prev?.token ?? 0) + 1;
    labelBaselines.set(folio.label, {
      opacity: prev ? prev.opacity : (folio.label.style.opacity ?? ''),
      transition: prev ? prev.transition : (folio.label.style.transition ?? ''),
      token: hideToken,
      raf1: 0,
      raf2: 0
    });
    folio.label.style.transition = 'none';
    folio.label.style.opacity = '0';
  }

  return () => {
    pageNumbers.forEach(label => label.remove());
    if (folio && hideToken) {
      const baseline = labelBaselines.get(folio.label);
      if (!baseline || baseline.token !== hideToken) return;
      cancelBaselineRestore(baseline);
      folio.label.style.transition = 'none';
      folio.label.style.opacity = baseline.opacity;
      if (typeof requestAnimationFrame === 'function') {
        // WAAPI onfinish 早于同帧 rAF 与绘制，需跨过当前帧绘制后再恢复 transition，避免触发 opacity 0→1 淡入闪烁。
        baseline.raf1 = requestAnimationFrame(() => {
          const current = labelBaselines.get(folio.label);
          if (!current || current.token !== hideToken) return;
          current.raf1 = 0;
          current.raf2 = requestAnimationFrame(() => {
            const latest = labelBaselines.get(folio.label);
            if (latest?.token === hideToken) {
              latest.raf2 = 0;
              folio.label.style.transition = latest.transition;
              labelBaselines.delete(folio.label);
            }
          });
        });
      } else {
        folio.label.style.transition = baseline.transition;
        labelBaselines.delete(folio.label);
      }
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
  const dimmer = config.shade > 0 ? document.createElement('div') : null;
  if (dimmer) {
    dimmer.className = 'reader-cover-dimmer';
    bottom.appendChild(dimmer);
  }
  const edge = document.createElement('div');
  edge.className = 'reader-cover-edge';
  edge.dataset.side = side === 1 ? 'right' : 'left';
  edge.setAttribute('aria-hidden', 'true');
  stage.appendChild(edge);
  Object.assign(top.style, { opacity: '1', zIndex: '22', borderRadius: '0', willChange: 'transform' });
  Object.assign(bottom.style, { opacity: '1', zIndex: '20', willChange: 'transform' });

  let destroyed = false;
  let progress = 0;
  let raf = 0;
  let activeAnims: Animation[] = [];
  let resolveAnimation: ((completed: boolean) => void) | null = null;
  let lastEdgeOpacity = '';
  let lastDimmerOpacity = '';
  let lastBottomTransform = '';

  function formatBottomTransform(frame: ReturnType<typeof slideGeometry>) {
    return frame.bottomScale === 1
      ? `translate3d(${frame.bottomX}px,0,0)`
      : `translate3d(${frame.bottomX}px,0,0) scale(${frame.bottomScale})`;
  }

  function draw() {
    const frame = slideGeometry(width, progress, forward, side, config);
    const transform = `translate3d(${frame.x}px,0,0)`;
    top.style.transform = transform;
    edge.style.transform = transform;
    const nextEdge = String(frame.edge);
    if (nextEdge !== lastEdgeOpacity) {
      lastEdgeOpacity = nextEdge;
      edge.style.opacity = nextEdge;
    }
    if (dimmer) {
      const nextDimmer = String(frame.shade);
      if (nextDimmer !== lastDimmerOpacity) {
        lastDimmerOpacity = nextDimmer;
        dimmer.style.opacity = nextDimmer;
      }
    }
    const nextBottom = formatBottomTransform(frame);
    if (nextBottom !== lastBottomTransform) {
      lastBottomTransform = nextBottom;
      bottom.style.transform = nextBottom;
    }
  }

  function cancelAnimation() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (activeAnims.length) {
      const running = activeAnims;
      activeAnims = [];
      for (const anim of running) {
        anim.onfinish = null;
        anim.oncancel = null;
        try { anim.cancel(); } catch {}
      }
    }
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

      if (typeof top.animate === 'function') {
        const ease = (t: number) => t * (slope + t * (3 - 2 * slope + t * (slope - 2)));
        const easing = `cubic-bezier(0.3333, ${(slope / 3).toFixed(4)}, 0.6667, 1)`;
        const startFrame = slideGeometry(width, start, forward, side, config);
        const endFrame = slideGeometry(width, target, forward, side, config);
        const startTransform = `translate3d(${startFrame.x}px,0,0)`;
        const endTransform = `translate3d(${endFrame.x}px,0,0)`;

        const steps = 12;
        const edgeFrames: Keyframe[] = [];
        const dimmerFrames: Keyframe[] = [];
        const bottomFrames: Keyframe[] = [];
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const p = start + (target - start) * ease(t);
          const f = slideGeometry(width, p, forward, side, config);
          edgeFrames.push({ offset: t, opacity: f.edge });
          dimmerFrames.push({ offset: t, opacity: f.shade });
          bottomFrames.push({ offset: t, transform: formatBottomTransform(f) });
        }

        const primary = top.animate([{ transform: startTransform }, { transform: endTransform }], { duration, easing, fill: 'forwards' });
        const anims: Animation[] = [
          primary,
          edge.animate([{ transform: startTransform }, { transform: endTransform }], { duration, easing, fill: 'forwards' }),
          edge.animate(edgeFrames, { duration, easing: 'linear', fill: 'forwards' })
        ];
        if (dimmer) {
          anims.push(dimmer.animate(dimmerFrames, { duration, easing: 'linear', fill: 'forwards' }));
        }
        if (bottomFrames.some(frame => frame.transform !== bottomFrames[0]?.transform)) {
          anims.push(bottom.animate(bottomFrames, { duration, easing: 'linear', fill: 'forwards' }));
        }
        activeAnims = anims;

        return new Promise<boolean>(resolve => {
          resolveAnimation = resolve;
          const onFinish = () => {
            if (resolveAnimation !== resolve) return;
            const running = activeAnims;
            activeAnims = [];
            resolveAnimation = null;
            progress = target;
            draw();
            for (const anim of running) {
              anim.onfinish = null;
              anim.oncancel = null;
              try { anim.cancel(); } catch {}
            }
            resolve(true);
          };
          const onCancel = () => {
            if (resolveAnimation !== resolve) return;
            cancelAnimation();
          };
          primary.onfinish = onFinish;
          primary.oncancel = onCancel;
        });
      }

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
      dimmer?.remove();
      removePageNumbers();
      outgoing.style.cssText = originalStyles[0];
      incoming.style.cssText = originalStyles[1];
    }
  };
}

function createPushSlide(options: PageTurnOptions): PageTurnController {
  const { stage, outgoing, incoming, forward, side } = options;
  const config = options.compact || options.lowPower ? COVER_SLIDE.mobile : COVER_SLIDE.desktop;
  const width = Math.max(1, stage.clientWidth);
  const travel = width + PUSH_SLIDE_GAP;
  const motion = forward ? -side : side;
  const originalStyles = [outgoing.style.cssText, incoming.style.cssText];
  const removePageNumbers = placePageNumbers(options);
  Object.assign(outgoing.style, { opacity: '1', zIndex: '20', borderRadius: '0', willChange: 'transform' });
  Object.assign(incoming.style, { opacity: '1', zIndex: '21', borderRadius: '0', willChange: 'transform' });

  let destroyed = false;
  let progress = 0;
  let raf = 0;
  let activeAnims: Animation[] = [];
  let resolveAnimation: ((completed: boolean) => void) | null = null;

  function draw() {
    const frame = pushGeometry(width, progress, forward, side);
    outgoing.style.transform = `translate3d(${frame.outgoingX}px,0,0)`;
    incoming.style.transform = `translate3d(${frame.incomingX}px,0,0)`;
  }

  function cancelAnimation() {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (activeAnims.length) {
      const running = activeAnims;
      activeAnims = [];
      for (const anim of running) {
        anim.onfinish = null;
        anim.oncancel = null;
        try { anim.cancel(); } catch {}
      }
    }
    resolveAnimation?.(false);
    resolveAnimation = null;
  }

  draw();
  return {
    move(dx) {
      if (destroyed) return;
      cancelAnimation();
      progress = clampTurnProgress((dx * motion) / travel);
      draw();
    },
    finish(commit, velocity = 0) {
      if (destroyed) return Promise.resolve(false);
      cancelAnimation();
      const start = progress;
      const target = commit ? 1 : 0;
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

      if (typeof outgoing.animate === 'function' && typeof incoming.animate === 'function') {
        const easing = `cubic-bezier(0.3333, ${(slope / 3).toFixed(4)}, 0.6667, 1)`;
        const startFrame = pushGeometry(width, start, forward, side);
        const endFrame = pushGeometry(width, target, forward, side);
        const primary = outgoing.animate(
          [
            { transform: `translate3d(${startFrame.outgoingX}px,0,0)` },
            { transform: `translate3d(${endFrame.outgoingX}px,0,0)` }
          ],
          { duration, easing, fill: 'forwards' }
        );
        const secondary = incoming.animate(
          [
            { transform: `translate3d(${startFrame.incomingX}px,0,0)` },
            { transform: `translate3d(${endFrame.incomingX}px,0,0)` }
          ],
          { duration, easing, fill: 'forwards' }
        );
        activeAnims = [primary, secondary];

        return new Promise<boolean>(resolve => {
          resolveAnimation = resolve;
          const onFinish = () => {
            if (resolveAnimation !== resolve) return;
            const running = activeAnims;
            activeAnims = [];
            resolveAnimation = null;
            progress = target;
            draw();
            for (const anim of running) {
              anim.onfinish = null;
              anim.oncancel = null;
              try { anim.cancel(); } catch {}
            }
            resolve(true);
          };
          const onCancel = () => {
            if (resolveAnimation !== resolve) return;
            cancelAnimation();
          };
          primary.onfinish = onFinish;
          primary.oncancel = onCancel;
        });
      }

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
      removePageNumbers();
      outgoing.style.cssText = originalStyles[0];
      incoming.style.cssText = originalStyles[1];
    }
  };
}

export function createPageTurn(options: PageTurnOptions): PageTurnController {
  if (options.style === 'push') return createPushSlide(options);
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
      progress = clampTurnProgress(dx * motion / (width * 1.1));
      const phase = turnPhase(progress, forward);
      const pullX = width * 2.25 * phase;
      const maxCornerLift = Math.min(height * 0.55, pullX * 0.9);
      if (originY <= height * 0.28) {
        lift = Math.max(0, Math.min(maxCornerLift, dy));
      } else if (originY >= height * 0.72) {
        lift = Math.max(-maxCornerLift, Math.min(0, dy));
      } else {
        const maxMiddleLift = Math.min(height * 0.32, pullX * 0.5);
        lift = Math.max(-maxMiddleLift, Math.min(maxMiddleLift, dy * 0.45));
      }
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
