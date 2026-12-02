/* ============================================================================
   HOMURA · 常驻单 Pass WebGL 圆柱卷页渲染器
   ----------------------------------------------------------------------------
   每个阅读舞台复用单个 WebGL1 <canvas> 与程序管线，通过片元着色器逐像素
   反算圆柱卷曲面、背面透字、接触阴影与透明底页柔投影，消除 DOM 克隆分片
   引起的重排、层爆炸与合成器裁剪异常。
   ========================================================================== */

import type { PageSnapshotTexture } from './pageSnapshot.ts';
import type { CurlGeometry } from './pageTurnGeometry.ts';

export interface WebGLCurlRenderer {
  begin(snapshot: PageSnapshotTexture, width: number, height: number, stage: HTMLElement): boolean;
  draw(geometry: CurlGeometry | null, width: number, height: number): void;
  end(): void;
  dispose(): void;
}

const VERTEX_SHADER = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D u_tex;
uniform vec2 u_size;
uniform vec2 u_scale;
uniform vec4 u_uvRect;
uniform vec2 u_axis;
uniform vec2 u_normal;
uniform float u_radius;
uniform float u_shadowOpacity;
uniform float u_flat;
uniform vec3 u_paperColor;
uniform vec3 u_shadowColor;
uniform vec3 u_shadowSoftColor;

const float PI = 3.14159265359;

float paperMask(vec2 q) {
  float edge = min(min(q.x, u_size.x - q.x), min(q.y, u_size.y - q.y));
  return smoothstep(-0.75, 0.0, edge);
}

vec3 samplePaper(vec2 q) {
  vec2 uv = clamp(q / u_size, 0.0, 1.0);
  vec2 texUv = mix(u_uvRect.xy, u_uvRect.zw, uv);
  return texture2D(u_tex, texUv).rgb;
}

float castShadowAlpha(float d, float r) {
  float t = d / max(0.001, 4.0 * r);
  if (t <= 0.0 || t >= 1.0) return 0.0;
  float a = 0.0;
  if (t < 0.23) a = t / 0.23;
  else if (t < 0.38) a = mix(1.0, 0.72, (t - 0.23) / 0.15);
  else if (t < 0.65) a = mix(0.72, 0.24, (t - 0.38) / 0.27);
  else a = mix(0.24, 0.0, (t - 0.65) / 0.35);
  return a * u_shadowOpacity * 0.48;
}

float contactShadowAlpha(float d, float r) {
  float span = max(0.001, 2.4 * r);
  float t = (d + span) / span;
  if (t <= 0.0 || t >= 1.0) return 0.0;
  float a = 0.0;
  if (t < 0.32) a = mix(0.0, 0.12, t / 0.32);
  else if (t < 0.68) a = mix(0.12, 0.48, (t - 0.32) / 0.36);
  else a = mix(0.48, 1.0, (t - 0.68) / 0.32);
  return a * u_shadowOpacity * 0.38;
}

float archShadeAlpha(float arcRatio) {
  float t = clamp(arcRatio, 0.0, 1.0);
  float a = 0.0;
  if (t < 0.18) a = mix(0.0, 0.08, t / 0.18);
  else if (t < 0.50) a = mix(0.08, 0.30, (t - 0.18) / 0.32);
  else if (t < 0.78) a = mix(0.30, 0.12, (t - 0.50) / 0.28);
  else a = mix(0.12, 0.0, (t - 0.78) / 0.22);
  return a * u_shadowOpacity;
}

vec4 blendOver(vec4 top, vec4 bottom) {
  return top + bottom * (1.0 - top.a);
}

void main() {
  vec2 p = vec2(gl_FragCoord.x / u_scale.x, u_size.y - gl_FragCoord.y / u_scale.y);

  if (u_flat > 0.5) {
    float a = paperMask(p);
    vec3 rgb = samplePaper(p);
    gl_FragColor = vec4(rgb * a, a);
    return;
  }

  float r = max(0.04, u_radius);
  float d = dot(p - u_axis, u_normal);
  float castA = castShadowAlpha(d, r);
  vec4 result = vec4(u_shadowSoftColor * castA, castA);

  if (d > r) {
    gl_FragColor = result;
    return;
  }

  if (d >= 0.0) {
    float alpha = asin(clamp(d / r, 0.0, 1.0));
    vec2 qFront = p + (alpha * r - d) * u_normal;
    float aFront = paperMask(qFront);
    if (aFront > 0.0) {
      vec3 rgbFront = mix(samplePaper(qFront), u_shadowColor, archShadeAlpha(alpha / PI));
      result = blendOver(vec4(rgbFront * aFront, aFront), result);
    }

    vec2 qBack = p + ((PI - alpha) * r - d) * u_normal;
    float aBack = paperMask(qBack);
    if (aBack > 0.0) {
      vec3 rgbBack = mix(samplePaper(qBack), u_paperColor, 0.81);
      rgbBack = mix(rgbBack, u_shadowColor, archShadeAlpha(1.0 - alpha / PI));
      result = blendOver(vec4(rgbBack * aBack, aBack), result);
    }

    gl_FragColor = result;
    return;
  }

  float aFront = paperMask(p);
  vec2 qBack = p + (PI * r - 2.0 * d) * u_normal;
  if (aFront > 0.0) {
    vec3 rgbFront = mix(samplePaper(p), u_shadowSoftColor, contactShadowAlpha(d, r));
    float edgeBack = min(min(qBack.x, u_size.x - qBack.x), min(qBack.y, u_size.y - qBack.y));
    if (edgeBack < 0.0) {
      float flapDrop = smoothstep(-10.0, 0.0, edgeBack) * 0.14 * u_shadowOpacity;
      rgbFront = mix(rgbFront, u_shadowSoftColor, flapDrop);
    }
    result = vec4(rgbFront * aFront, aFront);
  }

  float aBack = paperMask(qBack);
  if (aBack > 0.0) {
    vec3 rgbBack = mix(samplePaper(qBack), u_paperColor, 0.81);
    float crease = exp(d / max(6.0, r * 0.6)) * 0.06 * u_shadowOpacity;
    rgbBack = mix(rgbBack, u_shadowColor, crease);
    result = blendOver(vec4(rgbBack * aBack, aBack), result);
  }

  gl_FragColor = result;
}
`;

const ZERO_PIXEL = new Uint8Array([0, 0, 0, 0]);
const rendererPool = new WeakMap<HTMLElement, WebGLCurlRendererImpl>();
let colorCtx: CanvasRenderingContext2D | null | undefined;

function parseSimpleCssColor(value: string): [number, number, number] | null {
  const trimmed = value.trim();
  const hex = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return [
        parseInt(raw[0]! + raw[0]!, 16) / 255,
        parseInt(raw[1]! + raw[1]!, 16) / 255,
        parseInt(raw[2]! + raw[2]!, 16) / 255
      ];
    }
    return [
      parseInt(raw.slice(0, 2), 16) / 255,
      parseInt(raw.slice(2, 4), 16) / 255,
      parseInt(raw.slice(4, 6), 16) / 255
    ];
  }
  const rgb = trimmed.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) {
    return [
      Math.max(0, Math.min(1, Number(rgb[1]) / 255)),
      Math.max(0, Math.min(1, Number(rgb[2]) / 255)),
      Math.max(0, Math.min(1, Number(rgb[3]) / 255))
    ];
  }
  return null;
}

function getColorContext(): CanvasRenderingContext2D | null {
  if (colorCtx !== undefined) return colorCtx;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    colorCtx = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    colorCtx = null;
  }
  return colorCtx ?? null;
}

export function resolveCssColorRgb(
  stage: HTMLElement,
  cssExpr: string,
  fallback: [number, number, number]
): [number, number, number] {
  const view = document.defaultView;
  if (!view || typeof document.createElement !== 'function') return fallback;

  let resolved = '';
  const probe = document.createElement('span');
  probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;pointer-events:none;';
  probe.style.color = cssExpr;
  stage.appendChild(probe);
  try {
    resolved = view.getComputedStyle(probe).color || '';
  } finally {
    probe.remove();
  }

  if (!resolved) return fallback;
  const ctx = getColorContext();
  if (ctx) {
    try {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = '#000000';
      ctx.fillStyle = resolved;
      ctx.fillRect(0, 0, 1, 1);
      const pixel = ctx.getImageData(0, 0, 1, 1).data;
      return [pixel[0]! / 255, pixel[1]! / 255, pixel[2]! / 255];
    } catch {}
  }
  return parseSimpleCssColor(resolved) ?? fallback;
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

interface UniformLocations {
  u_tex: WebGLUniformLocation | null;
  u_size: WebGLUniformLocation | null;
  u_scale: WebGLUniformLocation | null;
  u_uvRect: WebGLUniformLocation | null;
  u_axis: WebGLUniformLocation | null;
  u_normal: WebGLUniformLocation | null;
  u_radius: WebGLUniformLocation | null;
  u_shadowOpacity: WebGLUniformLocation | null;
  u_flat: WebGLUniformLocation | null;
  u_paperColor: WebGLUniformLocation | null;
  u_shadowColor: WebGLUniformLocation | null;
  u_shadowSoftColor: WebGLUniformLocation | null;
}

class WebGLCurlRendererImpl implements WebGLCurlRenderer {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private buffer: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private uniforms: UniformLocations | null = null;
  private contextLost = false;
  private disposed = false;
  private uvRect: [number, number, number, number] = [0, 0, 1, 1];
  private scale: [number, number] = [1, 1];
  private paperColor: [number, number, number] = [0.97, 0.98, 0.99];
  private shadowColor: [number, number, number] = [0.06, 0.09, 0.16];
  private shadowSoftColor: [number, number, number] = [0.49, 0.51, 0.56];

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
  };

  private readonly onContextRestored = () => {
    this.contextLost = false;
    this.initPipeline();
  };

  constructor(stage: HTMLElement) {
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'reader-paper-turn-canvas';
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.display = 'none';
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
    stage.appendChild(this.canvas);
    this.initContext();
  }

  get available(): boolean {
    return !this.disposed && !this.contextLost && Boolean(this.gl && this.program && this.texture && this.uniforms);
  }

  private initContext() {
    if (this.disposed) return;
    const attrs: WebGLContextAttributes = {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false
    };
    const gl = (this.canvas.getContext('webgl', attrs)
      || this.canvas.getContext('experimental-webgl', attrs)) as WebGLRenderingContext | null;
    if (!gl) return;
    this.gl = gl;
    this.initPipeline();
  }

  private initPipeline() {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return;
    }
    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return;
    }
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return;
    }

    const buffer = gl.createBuffer();
    const texture = gl.createTexture();
    if (!buffer || !texture) {
      if (buffer) gl.deleteBuffer(buffer);
      if (texture) gl.deleteTexture(texture);
      gl.deleteProgram(program);
      return;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const posLoc = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    this.program = program;
    this.buffer = buffer;
    this.texture = texture;
    this.uniforms = {
      u_tex: gl.getUniformLocation(program, 'u_tex'),
      u_size: gl.getUniformLocation(program, 'u_size'),
      u_scale: gl.getUniformLocation(program, 'u_scale'),
      u_uvRect: gl.getUniformLocation(program, 'u_uvRect'),
      u_axis: gl.getUniformLocation(program, 'u_axis'),
      u_normal: gl.getUniformLocation(program, 'u_normal'),
      u_radius: gl.getUniformLocation(program, 'u_radius'),
      u_shadowOpacity: gl.getUniformLocation(program, 'u_shadowOpacity'),
      u_flat: gl.getUniformLocation(program, 'u_flat'),
      u_paperColor: gl.getUniformLocation(program, 'u_paperColor'),
      u_shadowColor: gl.getUniformLocation(program, 'u_shadowColor'),
      u_shadowSoftColor: gl.getUniformLocation(program, 'u_shadowSoftColor')
    };
  }

  begin(snapshot: PageSnapshotTexture, width: number, height: number, stage: HTMLElement): boolean {
    if (this.disposed || this.contextLost) return false;
    if (!this.gl || !this.program || !this.texture || !this.uniforms) {
      this.initPipeline();
    }
    const gl = this.gl;
    if (!gl || gl.isContextLost() || !this.program || !this.texture || !this.uniforms) return false;

    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const maxBackingSize = Math.min(Math.max(snapshot.width, snapshot.height), gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
    const backingScale = Math.min(dpr, maxBackingSize / Math.max(safeW, safeH));
    const backingW = Math.max(1, Math.round(safeW * backingScale));
    const backingH = Math.max(1, Math.round(safeH * backingScale));
    if (this.canvas.width !== backingW) this.canvas.width = backingW;
    if (this.canvas.height !== backingH) this.canvas.height = backingH;
    this.scale = [backingW / safeW, backingH / safeH];
    this.uvRect = snapshot.uvRect;

    this.paperColor = resolveCssColorRgb(stage, 'var(--md-reader-paper, var(--md-surface))', [0.97, 0.98, 0.99]);
    this.shadowColor = resolveCssColorRgb(stage, 'var(--md-shadow-color)', [0.06, 0.09, 0.16]);
    this.shadowSoftColor = resolveCssColorRgb(stage, 'var(--md-shadow-color-soft, var(--md-shadow-color))', [0.49, 0.51, 0.56]);

    gl.viewport(0, 0, backingW, backingH);
    gl.useProgram(this.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);

    try {
      if (snapshot.kind === 'rgba' && snapshot.data) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, snapshot.width, snapshot.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, snapshot.data);
      } else if (snapshot.kind === 'bitmap' && snapshot.image) {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 1);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, snapshot.image);
      } else {
        return false;
      }
    } catch {
      return false;
    }
    if (gl.getError() !== gl.NO_ERROR) return false;

    if (this.canvas.parentElement !== stage) {
      stage.appendChild(this.canvas);
    }
    this.canvas.style.display = 'block';
    return true;
  }

  draw(geometry: CurlGeometry | null, width: number, height: number) {
    const gl = this.gl;
    const u = this.uniforms;
    if (!gl || !u || !this.program || this.disposed || this.contextLost || gl.isContextLost()) return;

    gl.useProgram(this.program);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);

    gl.uniform1i(u.u_tex, 0);
    gl.uniform2f(u.u_size, Math.max(1, width), Math.max(1, height));
    gl.uniform2f(u.u_scale, this.scale[0], this.scale[1]);
    gl.uniform4f(u.u_uvRect, this.uvRect[0], this.uvRect[1], this.uvRect[2], this.uvRect[3]);
    gl.uniform3f(u.u_paperColor, this.paperColor[0], this.paperColor[1], this.paperColor[2]);
    gl.uniform3f(u.u_shadowColor, this.shadowColor[0], this.shadowColor[1], this.shadowColor[2]);
    gl.uniform3f(u.u_shadowSoftColor, this.shadowSoftColor[0], this.shadowSoftColor[1], this.shadowSoftColor[2]);

    if (!geometry) {
      gl.uniform1f(u.u_flat, 1);
      gl.uniform2f(u.u_axis, 0, 0);
      gl.uniform2f(u.u_normal, 1, 0);
      gl.uniform1f(u.u_radius, 1);
      gl.uniform1f(u.u_shadowOpacity, 0);
    } else {
      const shadowOpacity = Math.min(1, geometry.length / (geometry.radius * 6));
      gl.uniform1f(u.u_flat, 0);
      gl.uniform2f(u.u_axis, geometry.axis.x, geometry.axis.y);
      gl.uniform2f(u.u_normal, geometry.normal.x, geometry.normal.y);
      gl.uniform1f(u.u_radius, geometry.radius);
      gl.uniform1f(u.u_shadowOpacity, shadowOpacity);
    }

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  end() {
    if (this.disposed) return;
    this.canvas.style.display = 'none';
    const gl = this.gl;
    if (gl && !gl.isContextLost() && this.texture) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, ZERO_PIXEL);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.canvas.remove();
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.buffer) gl.deleteBuffer(this.buffer);
      if (this.program) gl.deleteProgram(this.program);
    }
    this.texture = null;
    this.buffer = null;
    this.program = null;
    this.uniforms = null;
    this.gl = null;
  }
}

export function acquireWebGLCurlRenderer(stage: HTMLElement): WebGLCurlRenderer | null {
  let renderer = rendererPool.get(stage);
  if (!renderer) {
    renderer = new WebGLCurlRendererImpl(stage);
    if (!renderer.available) {
      renderer.dispose();
      return null;
    }
    rendererPool.set(stage, renderer);
  }
  return renderer.available ? renderer : null;
}

export function disposeWebGLCurlRenderer(stage: HTMLElement | null | undefined) {
  if (!stage) return;
  const renderer = rendererPool.get(stage);
  if (!renderer) return;
  rendererPool.delete(stage);
  renderer.dispose();
}
