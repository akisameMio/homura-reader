/* ============================================================================
   HOMURA · WebGL2 单例离屏漫画画质增强器
   ----------------------------------------------------------------------------
   提供 AMD CAS 对比度自适应锐化与 Anime4K CNN_x2_S 2× 超分：
   - 全局复用单个离屏 WebGL2 <canvas> 与半精度浮点 ping-pong FBO；
   - 按图片像素与最大纹理尺寸切分重叠瓦片，逐片渲染后拼接编码为 Blob URL；
   - 仅在前端异步替换 <img>，不阻塞首帧解码与翻页动画。
   ========================================================================== */

import {
  ANIME4K_CONV_SHADERS,
  ANIME4K_DEPTH_TO_SPACE_SHADER,
  CAS_FRAGMENT_SHADER,
  IMAGE_ENHANCE_ENABLED,
  VERTEX_SHADER_FBO,
  VERTEX_SHADER_OUTPUT,
  type ImageEnhanceMode
} from './anime4kShaders.ts';

export { IMAGE_ENHANCE_ENABLED };
import { canUseThumbWorker, runBitmapEncodeTask } from './computeWorkerClient.ts';
import type { MangaPageItem } from './pagination.ts';
import { isAndroid } from './platform.ts';
import { createPriorityQueue, type TaskPriority } from './priorityQueue.ts';
import { isSafeImageUrl } from './utils.ts';

export interface ImageEnhanceSupport {
  webgl2: boolean;
  anime4k: boolean;
  maxTextureSize: number;
}

export interface TilePlan {
  srcX: number;
  srcY: number;
  srcW: number;
  srcH: number;
  innerX: number;
  innerY: number;
  innerW: number;
  innerH: number;
  dstX: number;
  dstY: number;
}

export type ImageEnhancePlan =
  | { action: 'skip'; reason: string }
  | {
    action: 'enhance';
    effectiveMode: 'cas' | 'anime4k';
    scale: 1 | 2;
    outWidth: number;
    outHeight: number;
    tileSize: number;
    overlap: number;
    downgraded: boolean;
  };

export interface ImageEnhanceStats {
  mode: 'cas' | 'anime4k';
  width: number;
  height: number;
  outWidth: number;
  outHeight: number;
  tiles: number;
  totalMs: number;
  renderMs: number;
  encodeMs: number;
  downgraded: boolean;
}

export interface EnhancedUrlCache {
  get(key: string): string | undefined;
  set(key: string, url: string): void;
  has(key: string): boolean;
  delete(key: string): boolean;
  clear(): void;
  readonly size: number;
}

const ANIME4K_OVERLAP = 8;
const CAS_OVERLAP = 2;
const CAS_SHARPNESS = 0.55;
const OUTPUT_WEBP_QUALITY = 0.94;
const IDLE_RELEASE_MS = 2000;
const PREDECODE_TIMEOUT_MS = 3000;
const SOURCE_LOAD_TIMEOUT_MS = 8000;

let cachedSupport: ImageEnhanceSupport | null = null;
let lastStats: ImageEnhanceStats | null = null;

function revokeBlobUrl(url: string) {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function' && url.startsWith('blob:')) {
    URL.revokeObjectURL(url);
  }
}

export function probeImageEnhanceSupport(): ImageEnhanceSupport {
  if (!IMAGE_ENHANCE_ENABLED) {
    return { webgl2: false, anime4k: false, maxTextureSize: 0 };
  }
  if (cachedSupport) return cachedSupport;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    cachedSupport = { webgl2: false, anime4k: false, maxTextureSize: 0 };
    return cachedSupport;
  }

  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  let gl: WebGL2RenderingContext | null = null;
  try {
    gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false
    });
  } catch {
    gl = null;
  }

  if (!gl) {
    canvas.width = 0;
    canvas.height = 0;
    cachedSupport = { webgl2: false, anime4k: false, maxTextureSize: 0 };
    return cachedSupport;
  }

  const maxTextureSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 0;
  let anime4k = false;
  const hasColorFloat = Boolean(
    gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
  );
  if (hasColorFloat && maxTextureSize >= 64) {
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (tex && fbo) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, 1, 1, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      anime4k = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    if (fbo) gl.deleteFramebuffer(fbo);
    if (tex) gl.deleteTexture(tex);
  }

  try {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // 忽略测试上下文释放异常
  }
  canvas.width = 0;
  canvas.height = 0;

  cachedSupport = {
    webgl2: maxTextureSize >= 64,
    anime4k,
    maxTextureSize
  };
  return cachedSupport;
}

export function resetImageEnhanceProbeForTest(): void {
  cachedSupport = null;
}

export function isAnimatedGifSource(url: string, mime?: string): boolean {
  if (mime && /^image\/gif\b/i.test(mime.trim())) return true;
  if (!url) return false;
  if (/^data:image\/gif\b/i.test(url)) return true;
  return /\.gif(?:$|[?#])/i.test(url);
}

export function computeTileGrid(
  width: number,
  height: number,
  tileSize: number,
  overlap: number
): TilePlan[] {
  const safeW = Math.max(1, Math.floor(width));
  const safeH = Math.max(1, Math.floor(height));
  const step = Math.max(1, Math.floor(tileSize));
  const pad = Math.max(0, Math.floor(overlap));
  const tiles: TilePlan[] = [];

  for (let dstY = 0; dstY < safeH; dstY += step) {
    const innerH = Math.min(step, safeH - dstY);
    const srcY = Math.max(0, dstY - pad);
    const srcEndY = Math.min(safeH, dstY + innerH + pad);
    const srcH = srcEndY - srcY;
    const innerY = dstY - srcY;

    for (let dstX = 0; dstX < safeW; dstX += step) {
      const innerW = Math.min(step, safeW - dstX);
      const srcX = Math.max(0, dstX - pad);
      const srcEndX = Math.min(safeW, dstX + innerW + pad);
      const srcW = srcEndX - srcX;
      const innerX = dstX - srcX;

      tiles.push({
        srcX,
        srcY,
        srcW,
        srcH,
        innerX,
        innerY,
        innerW,
        innerH,
        dstX,
        dstY
      });
    }
  }
  return tiles;
}

export function planImageEnhancement(input: {
  width: number;
  height: number;
  mode: ImageEnhanceMode;
  url?: string;
  mime?: string;
  support?: ImageEnhanceSupport;
  android?: boolean;
}): ImageEnhancePlan {
  const { width, height, mode } = input;
  if (mode === 'off') return { action: 'skip', reason: 'off' };
  if (isAnimatedGifSource(input.url || '', input.mime)) return { action: 'skip', reason: 'gif' };
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { action: 'skip', reason: 'invalid-size' };
  }

  const support = input.support ?? probeImageEnhanceSupport();
  if (!support.webgl2 || support.maxTextureSize < 64) {
    return { action: 'skip', reason: 'no-webgl2' };
  }

  const android = input.android ?? isAndroid;
  const outMaxEdge = android ? 3072 : 4096;
  const outMaxPixels = android ? 8 * 1024 * 1024 : 16 * 1024 * 1024;
  const fitsOutput = (w: number, h: number) =>
    w <= outMaxEdge && h <= outMaxEdge && w * h <= outMaxPixels;

  const casTileSize = Math.max(64, Math.min(android ? 1024 : 2048, support.maxTextureSize - 4));

  if (mode === 'anime4k') {
    const outW = width * 2;
    const outH = height * 2;
    if (support.anime4k && fitsOutput(outW, outH)) {
      const tileSize = Math.max(
        64,
        Math.min(android ? 512 : 1024, Math.floor(support.maxTextureSize / 2) - 16)
      );
      return {
        action: 'enhance',
        effectiveMode: 'anime4k',
        scale: 2,
        outWidth: outW,
        outHeight: outH,
        tileSize,
        overlap: ANIME4K_OVERLAP,
        downgraded: false
      };
    }
    if (fitsOutput(width, height)) {
      return {
        action: 'enhance',
        effectiveMode: 'cas',
        scale: 1,
        outWidth: width,
        outHeight: height,
        tileSize: casTileSize,
        overlap: CAS_OVERLAP,
        downgraded: true
      };
    }
    return { action: 'skip', reason: 'limit-exceeded' };
  }

  if (fitsOutput(width, height)) {
    return {
      action: 'enhance',
      effectiveMode: 'cas',
      scale: 1,
      outWidth: width,
      outHeight: height,
      tileSize: casTileSize,
      overlap: CAS_OVERLAP,
      downgraded: false
    };
  }
  return { action: 'skip', reason: 'limit-exceeded' };
}

export function createEnhancedUrlCache(
  maxEntries: number,
  revoke: (url: string) => void = revokeBlobUrl
): EnhancedUrlCache {
  const limit = Math.max(1, Math.floor(maxEntries));
  const map = new Map<string, string>();

  return {
    get(key: string) {
      const value = map.get(key);
      if (value === undefined) return undefined;
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key: string, url: string) {
      const existing = map.get(key);
      if (existing !== undefined) {
        map.delete(key);
        if (existing !== url) revoke(existing);
      }
      map.set(key, url);
      while (map.size > limit) {
        const oldestKey = map.keys().next().value;
        if (oldestKey === undefined) break;
        const evicted = map.get(oldestKey);
        map.delete(oldestKey);
        if (evicted !== undefined) revoke(evicted);
      }
    },
    has(key: string) {
      return map.has(key);
    },
    delete(key: string) {
      const existing = map.get(key);
      if (existing === undefined) return false;
      map.delete(key);
      revoke(existing);
      return true;
    },
    clear() {
      for (const url of map.values()) {
        revoke(url);
      }
      map.clear();
    },
    get size() {
      return map.size;
    }
  };
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    console.warn('[HOMURA] 着色器编译失败', gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vsSource: string, fsSource: string): WebGLProgram | null {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!vs || !fs) {
    if (vs) gl.deleteShader(vs);
    if (fs) gl.deleteShader(fs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'a_pos');
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    console.warn('[HOMURA] 着色器链接失败', gl.getProgramInfoLog(program));
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

interface CasProgram {
  program: WebGLProgram;
  uTex: WebGLUniformLocation | null;
  uPt: WebGLUniformLocation | null;
  uSharpness: WebGLUniformLocation | null;
}

interface ConvProgram {
  program: WebGLProgram;
  uTex: WebGLUniformLocation | null;
  uPt: WebGLUniformLocation | null;
}

interface DepthToSpaceProgram {
  program: WebGLProgram;
  uMain: WebGLUniformLocation | null;
  uConv: WebGLUniformLocation | null;
  uSize: WebGLUniformLocation | null;
  uPt: WebGLUniformLocation | null;
}

async function encodeCanvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  if (canUseThumbWorker() && typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(canvas);
      return await runBitmapEncodeTask(
        { bitmap, mimeType: 'image/webp', quality: OUTPUT_WEBP_QUALITY },
        { transfer: [bitmap] }
      );
    } catch {
      try {
        bitmap?.close?.();
      } catch {
        // 忽略已转移或已关闭位图的清理异常
      }
    }
  }
  const webp = await new Promise<Blob | null>(resolve => {
    try {
      canvas.toBlob(resolve, 'image/webp', OUTPUT_WEBP_QUALITY);
    } catch {
      resolve(null);
    }
  });
  if (webp) return webp;
  return await new Promise<Blob | null>(resolve => {
    try {
      canvas.toBlob(resolve, 'image/png');
    } catch {
      resolve(null);
    }
  });
}

class WebGL2ImageUpscaler {
  private readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext | null = null;
  private contextLost = false;
  private disposed = false;
  private quadVbo: WebGLBuffer | null = null;
  private quadVao: WebGLVertexArrayObject | null = null;
  private sourceTex: WebGLTexture | null = null;
  private fboA: WebGLFramebuffer | null = null;
  private fboB: WebGLFramebuffer | null = null;
  private fboTexA: WebGLTexture | null = null;
  private fboTexB: WebGLTexture | null = null;
  private fboWidth = 0;
  private fboHeight = 0;
  private casProg: CasProgram | null = null;
  private convProgs: (ConvProgram | null)[] = [];
  private d2sProg: DepthToSpaceProgram | null = null;
  private cropCanvas: HTMLCanvasElement | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private readonly onContextLost = (event: Event) => {
    event.preventDefault();
    this.contextLost = true;
    this.clearPipelineRefs();
  };

  private readonly onContextRestored = () => {
    this.contextLost = false;
  };

  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 1;
    this.canvas.height = 1;
    this.canvas.addEventListener('webglcontextlost', this.onContextLost);
    this.canvas.addEventListener('webglcontextrestored', this.onContextRestored);
  }

  private scheduleIdleRelease() {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      this.releaseScratchMemory();
    }, IDLE_RELEASE_MS);
  }

  private cancelIdleRelease() {
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private releaseScratchMemory() {
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      for (const tex of [this.fboTexA, this.fboTexB, this.sourceTex]) {
        if (!tex) continue;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      }
      gl.bindTexture(gl.TEXTURE_2D, null);
    }
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.canvas.width = 1;
    this.canvas.height = 1;
    if (this.cropCanvas) {
      this.cropCanvas.width = 0;
      this.cropCanvas.height = 0;
    }
  }

  private ensureContext(): WebGL2RenderingContext | null {
    if (this.disposed || this.contextLost) return null;
    if (!this.gl) {
      let gl: WebGL2RenderingContext | null = null;
      try {
        gl = this.canvas.getContext('webgl2', {
          alpha: true,
          antialias: false,
          depth: false,
          stencil: false,
          preserveDrawingBuffer: true
        });
      } catch {
        gl = null;
      }
      if (!gl) return null;
      this.gl = gl;
    }
    if (this.gl.isContextLost()) return null;

    const gl = this.gl;
    if (!this.quadVbo) {
      const vbo = gl.createBuffer();
      if (!vbo) return null;
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const vao = gl.createVertexArray();
      if (!vao) {
        gl.deleteBuffer(vbo);
        return null;
      }
      gl.bindVertexArray(vao);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);
      this.quadVbo = vbo;
      this.quadVao = vao;
    }
    if (!this.sourceTex) {
      const tex = gl.createTexture();
      if (!tex) return null;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.sourceTex = tex;
    }
    gl.disable(gl.BLEND);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);
    return gl;
  }

  private ensureCasProgram(gl: WebGL2RenderingContext): CasProgram | null {
    if (this.casProg) return this.casProg;
    const program = linkProgram(gl, VERTEX_SHADER_OUTPUT, CAS_FRAGMENT_SHADER);
    if (!program) return null;
    this.casProg = {
      program,
      uTex: gl.getUniformLocation(program, 'u_tex'),
      uPt: gl.getUniformLocation(program, 'u_pt'),
      uSharpness: gl.getUniformLocation(program, 'u_sharpness')
    };
    return this.casProg;
  }

  private ensureAnime4kPrograms(gl: WebGL2RenderingContext): boolean {
    if (this.convProgs.length !== ANIME4K_CONV_SHADERS.length) {
      this.convProgs = ANIME4K_CONV_SHADERS.map(fs => {
        const program = linkProgram(gl, VERTEX_SHADER_FBO, fs);
        if (!program) return null;
        return {
          program,
          uTex: gl.getUniformLocation(program, 'u_tex'),
          uPt: gl.getUniformLocation(program, 'u_pt')
        };
      });
    }
    if (!this.d2sProg) {
      const program = linkProgram(gl, VERTEX_SHADER_OUTPUT, ANIME4K_DEPTH_TO_SPACE_SHADER);
      if (!program) return false;
      this.d2sProg = {
        program,
        uMain: gl.getUniformLocation(program, 'u_main'),
        uConv: gl.getUniformLocation(program, 'u_conv'),
        uSize: gl.getUniformLocation(program, 'u_size'),
        uPt: gl.getUniformLocation(program, 'u_pt')
      };
    }
    return this.convProgs.every(Boolean) && Boolean(this.d2sProg);
  }

  private ensureFboPair(gl: WebGL2RenderingContext, width: number, height: number): boolean {
    if (!this.fboA) this.fboA = gl.createFramebuffer();
    if (!this.fboB) this.fboB = gl.createFramebuffer();
    if (!this.fboTexA) this.fboTexA = gl.createTexture();
    if (!this.fboTexB) this.fboTexB = gl.createTexture();
    if (!this.fboA || !this.fboB || !this.fboTexA || !this.fboTexB) return false;

    if (this.fboWidth === width && this.fboHeight === height) return true;

    gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('EXT_color_buffer_half_float');

    const pairs: Array<[WebGLFramebuffer, WebGLTexture]> = [
      [this.fboA, this.fboTexA],
      [this.fboB, this.fboTexB]
    ];
    for (const [fbo, tex] of pairs) {
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, width, height, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return false;
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, null);
    this.fboWidth = width;
    this.fboHeight = height;
    return true;
  }

  private uploadTileSource(gl: WebGL2RenderingContext, source: HTMLImageElement, tile: TilePlan): boolean {
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, 0);

    const fullImage = tile.srcX === 0
      && tile.srcY === 0
      && tile.srcW === source.naturalWidth
      && tile.srcH === source.naturalHeight;

    try {
      if (fullImage) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      } else {
        if (!this.cropCanvas) this.cropCanvas = document.createElement('canvas');
        if (this.cropCanvas.width !== tile.srcW) this.cropCanvas.width = tile.srcW;
        if (this.cropCanvas.height !== tile.srcH) this.cropCanvas.height = tile.srcH;
        const ctx = this.cropCanvas.getContext('2d');
        if (!ctx) return false;
        ctx.clearRect(0, 0, tile.srcW, tile.srcH);
        ctx.drawImage(
          source,
          tile.srcX,
          tile.srcY,
          tile.srcW,
          tile.srcH,
          0,
          0,
          tile.srcW,
          tile.srcH
        );
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.cropCanvas);
      }
      return gl.getError() === gl.NO_ERROR;
    } catch {
      return false;
    }
  }

  private renderCasTile(gl: WebGL2RenderingContext, srcW: number, srcH: number): boolean {
    const cas = this.ensureCasProgram(gl);
    if (!cas) return false;
    if (this.canvas.width !== srcW) this.canvas.width = srcW;
    if (this.canvas.height !== srcH) this.canvas.height = srcH;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, srcW, srcH);
    gl.useProgram(cas.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.uniform1i(cas.uTex, 0);
    gl.uniform2f(cas.uPt, 1 / srcW, 1 / srcH);
    gl.uniform1f(cas.uSharpness, CAS_SHARPNESS);
    gl.bindVertexArray(this.quadVao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    return gl.getError() === gl.NO_ERROR;
  }

  private renderAnime4kTile(gl: WebGL2RenderingContext, srcW: number, srcH: number): boolean {
    if (!this.ensureAnime4kPrograms(gl)) return false;
    if (!this.ensureFboPair(gl, srcW, srcH)) return false;

    const ptX = 1 / srcW;
    const ptY = 1 / srcH;
    gl.bindVertexArray(this.quadVao);

    let readTex = this.sourceTex!;
    for (let i = 0; i < this.convProgs.length; i++) {
      const prog = this.convProgs[i]!;
      const writeToA = i % 2 === 0;
      const targetFbo = writeToA ? this.fboA! : this.fboB!;
      const targetTex = writeToA ? this.fboTexA! : this.fboTexB!;

      gl.bindFramebuffer(gl.FRAMEBUFFER, targetFbo);
      gl.viewport(0, 0, srcW, srcH);
      gl.useProgram(prog.program);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, readTex);
      gl.uniform1i(prog.uTex, 0);
      gl.uniform2f(prog.uPt, ptX, ptY);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      readTex = targetTex;
    }

    const outW = srcW * 2;
    const outH = srcH * 2;
    if (this.canvas.width !== outW) this.canvas.width = outW;
    if (this.canvas.height !== outH) this.canvas.height = outH;

    const d2s = this.d2sProg!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(d2s.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sourceTex);
    gl.uniform1i(d2s.uMain, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, readTex);
    gl.uniform1i(d2s.uConv, 1);
    gl.uniform2f(d2s.uSize, srcW, srcH);
    gl.uniform2f(d2s.uPt, ptX, ptY);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
    gl.activeTexture(gl.TEXTURE0);
    return gl.getError() === gl.NO_ERROR;
  }

  async process(
    source: HTMLImageElement,
    plan: Extract<ImageEnhancePlan, { action: 'enhance' }>,
    isCurrent: () => boolean
  ): Promise<Blob | null> {
    this.cancelIdleRelease();
    const gl = this.ensureContext();
    if (!gl) return null;

    const width = source.naturalWidth;
    const height = source.naturalHeight;
    const tiles = computeTileGrid(width, height, plan.tileSize, plan.overlap);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = plan.outWidth;
    outCanvas.height = plan.outHeight;
    const outCtx = outCanvas.getContext('2d');
    if (!outCtx) {
      outCanvas.width = 0;
      outCanvas.height = 0;
      return null;
    }

    const startTime = performance.now();
    try {
      for (const [index, tile] of tiles.entries()) {
        if (index > 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        if (!isCurrent()) return null;
        if (!this.uploadTileSource(gl, source, tile)) return null;
        const ok = plan.effectiveMode === 'anime4k'
          ? this.renderAnime4kTile(gl, tile.srcW, tile.srcH)
          : this.renderCasTile(gl, tile.srcW, tile.srcH);
        if (!ok) return null;
        outCtx.drawImage(
          this.canvas,
          tile.innerX * plan.scale,
          tile.innerY * plan.scale,
          tile.innerW * plan.scale,
          tile.innerH * plan.scale,
          tile.dstX * plan.scale,
          tile.dstY * plan.scale,
          tile.innerW * plan.scale,
          tile.innerH * plan.scale
        );
      }

      const afterRender = performance.now();
      const blob = await encodeCanvasToBlob(outCanvas);
      const endTime = performance.now();
      if (!blob) return null;

      lastStats = {
        mode: plan.effectiveMode,
        width,
        height,
        outWidth: plan.outWidth,
        outHeight: plan.outHeight,
        tiles: tiles.length,
        totalMs: Math.round((endTime - startTime) * 10) / 10,
        renderMs: Math.round((afterRender - startTime) * 10) / 10,
        encodeMs: Math.round((endTime - afterRender) * 10) / 10,
        downgraded: plan.downgraded
      };
      return blob;
    } finally {
      outCanvas.width = 0;
      outCanvas.height = 0;
      this.scheduleIdleRelease();
    }
  }

  private clearPipelineRefs() {
    this.quadVbo = null;
    this.quadVao = null;
    this.sourceTex = null;
    this.fboA = null;
    this.fboB = null;
    this.fboTexA = null;
    this.fboTexB = null;
    this.fboWidth = 0;
    this.fboHeight = 0;
    this.casProg = null;
    this.convProgs = [];
    this.d2sProg = null;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelIdleRelease();
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (this.quadVbo) gl.deleteBuffer(this.quadVbo);
      if (this.quadVao) gl.deleteVertexArray(this.quadVao);
      if (this.sourceTex) gl.deleteTexture(this.sourceTex);
      if (this.fboTexA) gl.deleteTexture(this.fboTexA);
      if (this.fboTexB) gl.deleteTexture(this.fboTexB);
      if (this.fboA) gl.deleteFramebuffer(this.fboA);
      if (this.fboB) gl.deleteFramebuffer(this.fboB);
      if (this.casProg) gl.deleteProgram(this.casProg.program);
      for (const prog of this.convProgs) {
        if (prog) gl.deleteProgram(prog.program);
      }
      if (this.d2sProg) gl.deleteProgram(this.d2sProg.program);
    }
    this.clearPipelineRefs();
    this.gl = null;
    this.canvas.width = 0;
    this.canvas.height = 0;
    if (this.cropCanvas) {
      this.cropCanvas.width = 0;
      this.cropCanvas.height = 0;
      this.cropCanvas = null;
    }
  }
}

const enhanceQueue = createPriorityQueue();
const enhancedUrlCache = createEnhancedUrlCache(isAndroid ? 3 : 6);
const originalSourceByElement = new WeakMap<HTMLImageElement, string>();
let singletonUpscaler: WebGL2ImageUpscaler | null = null;
let cacheGeneration = 0;

/** 仅放行本地阅读器使用的安全图片来源（blob / Tauri asset / 安全相对路径与位图 data URI） */
export function isSafeEnhanceImageUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url) return false;
  if (/[\u0000-\u001f\u007f]/.test(url) || url !== url.trim()) return false;
  if (isSafeImageUrl(url)) return true;
  if (/^blob:[^\s]+$/i.test(url) && !/^blob:(?:javascript|vbscript|data):/i.test(url)) return true;
  if (/^(?:asset:\/\/|https?:\/\/asset\.)localhost\//i.test(url) && !/\s/.test(url)) return true;
  return false;
}

/** 在内存中登记 <img> 的受信任原图 URL，避免回退时从 DOM 属性回读 */
export function rememberOriginalImageSource(
  imgEl: HTMLImageElement | null | undefined,
  sourceUrl: string
): boolean {
  if (!imgEl) return false;
  if (!isSafeEnhanceImageUrl(sourceUrl)) {
    originalSourceByElement.delete(imgEl);
    return false;
  }
  originalSourceByElement.set(imgEl, sourceUrl);
  return true;
}

/** 读取已登记的原图 URL（仅来自内存映射，不读取 DOM 属性） */
export function getOriginalImageSource(imgEl: HTMLImageElement | null | undefined): string {
  return imgEl ? (originalSourceByElement.get(imgEl) || '') : '';
}

/** 清理 <img> 登记的原图 URL 映射 */
export function clearOriginalImageSource(imgEl: HTMLImageElement | null | undefined): void {
  if (imgEl) originalSourceByElement.delete(imgEl);
}

function getUpscaler(): WebGL2ImageUpscaler {
  if (!singletonUpscaler) singletonUpscaler = new WebGL2ImageUpscaler();
  return singletonUpscaler;
}

function loadOffscreenImage(url: string): Promise<HTMLImageElement | null> {
  if (typeof Image === 'undefined' || !url || !isSafeEnhanceImageUrl(url)) return Promise.resolve(null);
  return new Promise(resolve => {
    const img = new Image();
    let settled = false;
    const finish = (result: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), SOURCE_LOAD_TIMEOUT_MS);
    img.crossOrigin = 'anonymous';
    img.onload = () => finish(img.naturalWidth > 0 && img.naturalHeight > 0 ? img : null);
    img.onerror = () => finish(null);
    img.src = url;
  });
}

async function predecodeUrl(url: string): Promise<boolean> {
  if (typeof Image === 'undefined' || !url || !isSafeEnhanceImageUrl(url)) return false;
  const probe = new Image();
  let settled = false;
  return await new Promise<boolean>(resolve => {
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      probe.onload = null;
      probe.onerror = null;
      resolve(ok);
    };
    const timer = setTimeout(() => finish(probe.complete && probe.naturalWidth > 0), PREDECODE_TIMEOUT_MS);
    probe.onload = () => finish(probe.naturalWidth > 0);
    probe.onerror = () => finish(false);
    probe.src = url;
    if (typeof probe.decode === 'function') {
      probe.decode().then(() => finish(true), () => {
        if (probe.complete && probe.naturalWidth > 0) finish(true);
        else finish(false);
      });
    }
  });
}

export function getLastImageEnhanceStats(): ImageEnhanceStats | null {
  return lastStats;
}

export function restoreOriginalImageElement(
  imgEl: HTMLImageElement | null | undefined,
  fallbackSourceUrl?: string
): boolean {
  if (!imgEl) return false;
  const enhancedKey = imgEl.getAttribute('data-enhanced-key');
  if (!enhancedKey) return false;
  imgEl.removeAttribute('data-enhanced-key');
  const remembered = originalSourceByElement.get(imgEl);
  const sourceUrl = remembered || (isSafeEnhanceImageUrl(fallbackSourceUrl) ? fallbackSourceUrl : '');
  if (sourceUrl && imgEl.getAttribute('src') !== sourceUrl) {
    imgEl.src = sourceUrl;
  }
  return true;
}

export async function enhanceImageElement(
  imgEl: HTMLImageElement | null | undefined,
  sourceUrl: string,
  mode: ImageEnhanceMode,
  options: {
    priority?: TaskPriority;
    page?: MangaPageItem;
    isStale?: () => boolean;
    onApplied?: () => void;
  } = {}
): Promise<boolean> {
  if (!IMAGE_ENHANCE_ENABLED) return false;
  if (!imgEl || !sourceUrl) return false;
  if (!isSafeEnhanceImageUrl(sourceUrl)) return false;
  if (mode === 'off') {
    restoreOriginalImageElement(imgEl, sourceUrl);
    return true;
  }
  const generation = cacheGeneration;
  const isCurrent = () => {
    if (generation !== cacheGeneration || options.isStale?.() || !imgEl.isConnected) return false;
    const tracked = originalSourceByElement.get(imgEl);
    return tracked !== undefined ? tracked === sourceUrl : imgEl.getAttribute('data-current-src') === sourceUrl;
  };
  if (!isCurrent()) return false;
  const page = options.page;
  const entry = page?.zipEntry as { name?: string } | null | undefined;
  const fileName = (page?.file as File | undefined)?.name;
  if (isAnimatedGifSource(entry?.name || fileName || sourceUrl, page?.mobiMime || page?.file?.type)) {
    restoreOriginalImageElement(imgEl, sourceUrl);
    return false;
  }

  const cacheKey = `${mode}|${sourceUrl}`;
  if (imgEl.getAttribute('data-enhanced-key') === cacheKey) return true;

  const applyEnhancedUrl = async (enhancedUrl: string): Promise<boolean> => {
    const decoded = await predecodeUrl(enhancedUrl);
    if (!decoded || !isCurrent()) return false;
    originalSourceByElement.set(imgEl, sourceUrl);
    imgEl.src = enhancedUrl;
    imgEl.setAttribute('data-enhanced-key', cacheKey);
    options.onApplied?.();
    return true;
  };

  const applied = await enhanceQueue.enqueue(async () => {
    if (!isCurrent()) return false;
    if (imgEl.getAttribute('data-enhanced-key') === cacheKey) return true;

    const againCached = enhancedUrlCache.get(cacheKey);
    if (againCached) {
      if (await applyEnhancedUrl(againCached)) return true;
      if (!isCurrent()) return false;
      enhancedUrlCache.delete(cacheKey);
    }

    // 已有增强标记（如切换增强模式）时必须回读原图，避免在增强结果上二次推理。
    const canReuseElement = !imgEl.getAttribute('data-enhanced-key')
      && imgEl.complete
      && imgEl.naturalWidth > 0
      && imgEl.naturalHeight > 0;
    const cleanSource = canReuseElement ? imgEl : await loadOffscreenImage(sourceUrl);
    if (!cleanSource || !isCurrent()) return false;

    const plan = planImageEnhancement({
      width: cleanSource.naturalWidth,
      height: cleanSource.naturalHeight,
      mode,
      url: sourceUrl
    });
    if (plan.action !== 'enhance') return false;

    const blob = await getUpscaler().process(cleanSource, plan, isCurrent);
    if (!blob || !isCurrent() || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return false;
    const enhancedUrl = URL.createObjectURL(blob);
    enhancedUrlCache.set(cacheKey, enhancedUrl);

    return await applyEnhancedUrl(enhancedUrl);
  }, options.priority ?? 'high').catch(() => false);
  if (!applied && isCurrent()) restoreOriginalImageElement(imgEl, sourceUrl);
  return applied;
}

export function clearImageEnhanceCache(): void {
  cacheGeneration++;
  enhancedUrlCache.clear();
}

export function disposeImageUpscaler(): void {
  clearImageEnhanceCache();
  singletonUpscaler?.dispose();
  singletonUpscaler = null;
}
