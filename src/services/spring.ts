/* ============================================================================
   HOMURA · 轻量弹簧补间
   ----------------------------------------------------------------------------
   半隐式欧拉积分的物理弹簧：a = -k·x - c·v，阻尼 c = 2ζ√k。
   默认 ζ = 1（临界阻尼）：无过冲、最快回到目标值，适合「飞入 / 展开消散」这类
   需要干净收束且不带 Q 弹的转场。

   约定：
   - 纯数值补间，不依赖 Vue / Pinia；由调用方在 rAF 里改 DOM style；
   - 回调 getSettled() 判定是否停下，停下时把值钉到 target，避免浮点长尾；
   - 尊重 prefers-reduced-motion：调用方应自行判断并跳过（本模块只负责算数）。
   ========================================================================== */

export interface SpringAxis {
  pos: number;
  vel: number;
  target: number;
  stiffness: number;
  dampingRatio?: number;
}

export interface SpringOptions {
  /** 弹簧刚度 k，越大越快。默认 120。 */
  stiffness?: number;
  /** 阻尼比 ζ，1 = 临界阻尼（无过冲）。默认 1。 */
  damping?: number;
  /** 模拟时钟的播放倍率，取正数。默认 1。 */
  playbackRate?: number;
  /** 每次积分的最大时间步（秒），防止切后台回来后大步长炸开。默认 0.032。 */
  maxDt?: number;
  /** 半隐式欧拉子步的最大步长（秒）。 */
  maxStep?: number;
  /** 位置收敛阈值，默认 0.002。 */
  posEpsilon?: number;
  /** 速度收敛阈值，默认 0.02。 */
  velEpsilon?: number;
  /** 额外的提前停止条件：返回 true 时立即收尾（优先于收敛判定）。 */
  stopWhen?: () => boolean;
}

export function makeAxis(initial: number, stiffness: number, dampingRatio?: number): SpringAxis {
  return { pos: initial, vel: 0, target: initial, stiffness, dampingRatio };
}

/** 用至少两个半隐式欧拉子步推进各轴。 */
export function stepAxes(axes: SpringAxis[], dt: number, damping = 1, maxStep = Infinity): void {
  const steps = Math.max(2, Math.ceil(dt / maxStep));
  const h = dt / steps;
  for (const s of axes) {
    const k = s.stiffness;
    const c = 2 * (s.dampingRatio ?? damping) * Math.sqrt(k);
    for (let i = 0; i < steps; i++) {
      const disp = s.pos - s.target;
      const acc = -k * disp - c * s.vel;
      s.vel += acc * h;
      s.pos += s.vel * h;
    }
  }
}

/** 是否所有轴都已收敛。 */
export function axesSettled(axes: SpringAxis[], posEps = 0.002, velEps = 0.02): boolean {
  return axes.every(s => Math.abs(s.vel) < velEps && Math.abs(s.pos - s.target) < posEps);
}

/** 把所有轴钉到目标值并清零速度。 */
export function snapAxes(axes: SpringAxis[]): void {
  for (const s of axes) {
    s.pos = s.target;
    s.vel = 0;
  }
}

/**
 * 通用弹簧驱动：从各轴当前 pos 出发，跑到 converges 后回调 done。
 * 返回一个取消函数。调用方负责在每帧 onStep 里读取 axes[].pos 写 DOM。
 */
export function runSpring(
  axes: SpringAxis[],
  onStep: () => void,
  done: () => void,
  opts: SpringOptions = {}
): () => void {
  const damping = opts.damping ?? 1;
  const playbackRate = opts.playbackRate ?? 1;
  const maxDt = opts.maxDt ?? 0.032;
  const posEps = opts.posEpsilon ?? 0.002;
  const velEps = opts.velEpsilon ?? 0.02;
  let raf = 0;
  let lastT = performance.now();
  let cancelled = false;

  const tick = (now: number) => {
    if (cancelled) return;
    const dt = Math.max(0, Math.min((now - lastT) * playbackRate / 1000, maxDt));
    lastT = now;
    stepAxes(axes, dt, damping, opts.maxStep);
    onStep();
    if ((opts.stopWhen && opts.stopWhen()) || axesSettled(axes, posEps, velEps)) {
      snapAxes(axes);
      onStep();
      raf = 0;
      done();
    } else {
      raf = requestAnimationFrame(tick);
    }
  };
  raf = requestAnimationFrame(tick);

  return () => {
    if (cancelled) return;
    cancelled = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface SpringCurveSpec {
  /** 弹簧刚度 k，越大越快。 */
  stiffness: number;
  /** 阻尼比 ζ，1 = 临界阻尼（无过冲）。默认 1。 */
  damping?: number;
  /** 收敛残差阈值，用于推导物理自然时长。默认 0.004。 */
  epsilon?: number;
  /** 预采样分段数（生成 samples + 1 个 stops）。默认 32。 */
  samples?: number;
}

export interface SampledSpringCurve {
  /** 物理自然收敛时长（毫秒）。 */
  duration: number;
  /** CSS / WAAPI `linear(...)` 缓动字符串。 */
  easing: string;
  /** 归一化进度 [0, 1] 上的采样值数组。 */
  values: number[];
  /** 在归一化进度 progress ∈ [0, 1] 处求值。 */
  evaluate: (progress: number) => number;
}

export interface LinearStop {
  output: number;
  input: number;
}

/**
 * 单位质量阻尼谐振子阶跃响应解析解（从 pos = 0, vel = 0 奔向 target = 1）。
 * 覆盖临界阻尼（ζ = 1）、欠阻尼（0 < ζ < 1）与过阻尼（ζ > 1）。
 */
export function evalSpringUnit(tSeconds: number, stiffness: number, damping = 1): number {
  if (tSeconds <= 0) return 0;
  const omega0 = Math.sqrt(Math.max(1e-6, stiffness));
  const zeta = Math.max(1e-4, damping);

  if (Math.abs(zeta - 1) < 1e-4) {
    const u = omega0 * tSeconds;
    return 1 - (1 + u) * Math.exp(-u);
  }

  if (zeta < 1) {
    const sqrtTerm = Math.sqrt(1 - zeta * zeta);
    const omegaD = omega0 * sqrtTerm;
    const decay = Math.exp(-zeta * omega0 * tSeconds);
    return 1 - decay * (Math.cos(omegaD * tSeconds) + (zeta / sqrtTerm) * Math.sin(omegaD * tSeconds));
  }

  const root = Math.sqrt(zeta * zeta - 1);
  const r1 = -omega0 * (zeta - root);
  const r2 = -omega0 * (zeta + root);
  return 1 - (r2 * Math.exp(r1 * tSeconds) - r1 * Math.exp(r2 * tSeconds)) / (r2 - r1);
}

/** 推导物理弹簧自然收敛时长（秒）。 */
function computeSpringSettlingSeconds(stiffness: number, damping: number, epsilon: number): number {
  const step = 0.002;
  const maxSeconds = 4;
  let lastUnsettled = step;
  for (let t = step; t <= maxSeconds; t += step) {
    const y = evalSpringUnit(t, stiffness, damping);
    if (Math.abs(1 - y) > epsilon) {
      lastUnsettled = t;
    } else if (damping >= 1) {
      // 临界 / 过阻尼单调收敛，首次进入阈值即可结束扫描
      return t;
    }
  }
  return Math.min(maxSeconds, lastUnsettled + step);
}

/**
 * 将解析式物理弹簧预采样为 CSS / WAAPI `linear(...)` 缓动曲线，
 * 让容器形变与封面飞行在合成器线程上跑出物理弹簧运动学。
 */
export function createSpringLinearEasing({
  stiffness,
  damping = 1,
  epsilon = 0.004,
  samples = 32
}: SpringCurveSpec): SampledSpringCurve {
  const count = Math.max(8, Math.round(samples));
  const settlingSeconds = computeSpringSettlingSeconds(stiffness, damping, epsilon);
  const duration = Math.max(16, Math.round(settlingSeconds * 1000));
  const rawEnd = evalSpringUnit(settlingSeconds, stiffness, damping);
  const norm = Math.abs(rawEnd) > 1e-6 ? 1 / rawEnd : 1;

  const values: number[] = new Array(count + 1);
  for (let i = 0; i <= count; i++) {
    if (i === 0) {
      values[i] = 0;
    } else if (i === count) {
      values[i] = 1;
    } else {
      const t = (i / count) * settlingSeconds;
      const v = evalSpringUnit(t, stiffness, damping) * norm;
      values[i] = Number(v.toFixed(4));
    }
  }

  const easing = `linear(${values.map(v => String(v)).join(', ')})`;
  const evaluate = (progress: number) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    const scaled = progress * count;
    const idx = Math.floor(scaled);
    const frac = scaled - idx;
    const a = values[idx] ?? 0;
    const b = values[Math.min(count, idx + 1)] ?? 1;
    return a + (b - a) * frac;
  };

  return { duration, easing, values, evaluate };
}

/** 解析 CSS `linear(...)` 缓动字符串为分段线性采样点。 */
export function parseLinearEasing(easing: string): LinearStop[] | null {
  const match = /^linear\(\s*([^)]+)\s*\)$/i.exec(easing.trim());
  if (!match) return null;
  const rawParts = match[1].split(',').map(part => part.trim()).filter(Boolean);
  if (rawParts.length < 2) return null;

  const stops: Array<{ output: number; input: number | null }> = [];
  for (const part of rawParts) {
    const tokens = part.split(/\s+/);
    const output = Number(tokens[0]);
    if (!Number.isFinite(output)) return null;
    if (tokens.length === 1) {
      stops.push({ output, input: null });
    } else {
      for (let i = 1; i < tokens.length; i++) {
        if (!tokens[i].endsWith('%')) return null;
        const pct = Number(tokens[i].slice(0, -1));
        if (!Number.isFinite(pct)) return null;
        stops.push({ output, input: pct / 100 });
      }
    }
  }

  if (stops[0].input === null) stops[0].input = 0;
  if (stops[stops.length - 1].input === null) stops[stops.length - 1].input = 1;

  // 保证单调不减并为缺省位置做线性插值（遵循 CSS Easing Level 2 规范）
  let maxSoFar = stops[0].input;
  for (let i = 1; i < stops.length; i++) {
    if (stops[i].input !== null) {
      if (stops[i].input! < maxSoFar) stops[i].input = maxSoFar;
      else maxSoFar = stops[i].input!;
    }
  }

  let runStart = -1;
  for (let i = 0; i < stops.length; i++) {
    if (stops[i].input === null) {
      if (runStart === -1) runStart = i;
    } else if (runStart !== -1) {
      const prevInput = stops[runStart - 1].input!;
      const nextInput = stops[i].input!;
      const span = i - runStart + 1;
      for (let j = runStart; j < i; j++) {
        stops[j].input = prevInput + ((nextInput - prevInput) * (j - runStart + 1)) / span;
      }
      runStart = -1;
    }
  }

  return stops as LinearStop[];
}

export function evalLinearStops(stops: LinearStop[], progress: number): number {
  if (progress <= stops[0].input) return stops[0].output;
  const last = stops[stops.length - 1];
  if (progress >= last.input) return last.output;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (progress <= b.input) {
      const span = b.input - a.input;
      if (span <= 1e-9) return b.output;
      return a.output + (b.output - a.output) * ((progress - a.input) / span);
    }
  }
  return last.output;
}

/** 在给定进度 progress ∈ [0, 1] 处求值 CSS `linear(...)` 缓动。 */
export function evalLinearEasing(easing: string, progress: number): number | null {
  const stops = parseLinearEasing(easing);
  if (!stops) return null;
  return evalLinearStops(stops, progress);
}

/** 检测当前 WebView / 浏览器是否支持 CSS `linear()` 缓动函数。 */
export function supportsLinearEasing(): boolean {
  return typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('animation-timing-function', 'linear(0, 1)');
}
