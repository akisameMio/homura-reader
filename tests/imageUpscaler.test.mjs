import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import {
  ANIME4K_CONV_SHADERS,
  ANIME4K_DEPTH_TO_SPACE_SHADER,
  CAS_FRAGMENT_SHADER,
  IMAGE_ENHANCE_ENABLED,
  IMAGE_ENHANCE_MODES,
  VERTEX_SHADER_FBO,
  VERTEX_SHADER_OUTPUT,
  isValidImageEnhanceMode
} from '../src/services/anime4kShaders.ts';
import {
  clearOriginalImageSource,
  computeTileGrid,
  createEnhancedUrlCache,
  enhanceImageElement,
  isAnimatedGifSource,
  isSafeEnhanceImageUrl,
  planImageEnhancement,
  probeImageEnhanceSupport,
  rememberOriginalImageSource,
  resetImageEnhanceProbeForTest,
  restoreOriginalImageElement
} from '../src/services/imageUpscaler.ts';

test('压缩包的 GIF 即使用 Blob URL 显示，也保留原始动画', async () => {
  const { window } = new JSDOM('<img>');
  try {
    const image = window.document.querySelector('img');
    const original = 'blob:http://localhost/animated';
    image.setAttribute('data-current-src', original);
    image.setAttribute('data-enhanced-key', 'cas|' + original);
    image.src = 'blob:http://localhost/enhanced';
    assert.equal(await enhanceImageElement(image, original, 'anime4k', { page: { zipEntry: { name: '1.GIF' } } }), false);
    assert.equal(image.getAttribute('src'), original);
    assert.equal(image.hasAttribute('data-enhanced-key'), false);
  } finally {
    window.close();
  }
});

test('着色器常量包含完整 GLSL ES 3.00 管线与 MIT 许可声明', () => {
  const raw = fs.readFileSync(new URL('../src/services/anime4kShaders.ts', import.meta.url), 'utf8');
  assert.ok(raw.includes('MIT License'));
  assert.ok(raw.includes('Copyright (c) 2019-2021 bloc97'));

  assert.equal(IMAGE_ENHANCE_ENABLED, true);
  assert.deepEqual(IMAGE_ENHANCE_MODES, ['off', 'cas', 'anime4k']);
  assert.equal(isValidImageEnhanceMode('off'), true);
  assert.equal(isValidImageEnhanceMode('cas'), true);
  assert.equal(isValidImageEnhanceMode('anime4k'), true);
  assert.equal(isValidImageEnhanceMode('invalid'), false);
  assert.equal(isValidImageEnhanceMode(null), false);

  assert.ok(VERTEX_SHADER_FBO.startsWith('#version 300 es'));
  assert.ok(VERTEX_SHADER_OUTPUT.startsWith('#version 300 es'));
  assert.ok(VERTEX_SHADER_OUTPUT.includes('1.0 - (a_pos.y + 1.0) * 0.5'));
  assert.ok(CAS_FRAGMENT_SHADER.startsWith('#version 300 es'));
  assert.ok(CAS_FRAGMENT_SHADER.includes('uniform float u_sharpness;'));

  assert.equal(ANIME4K_CONV_SHADERS.length, 4);
  for (const [idx, shader] of ANIME4K_CONV_SHADERS.entries()) {
    assert.ok(shader.startsWith('#version 300 es'), `conv pass ${idx + 1} missing #version 300 es`);
    assert.ok(shader.includes('uniform sampler2D u_tex;'));
    assert.ok(shader.includes('void main()'));
    if (idx > 0) {
      assert.ok(shader.includes('#define go_1('), `conv pass ${idx + 1} missing go_1`);
    }
  }

  assert.ok(ANIME4K_DEPTH_TO_SPACE_SHADER.startsWith('#version 300 es'));
  assert.ok(ANIME4K_DEPTH_TO_SPACE_SHADER.includes('uniform sampler2D u_main;'));
  assert.ok(ANIME4K_DEPTH_TO_SPACE_SHADER.includes('uniform sampler2D u_conv;'));
});

test('computeTileGrid 单片与多片（含竖长条漫）拼接完全覆盖且重叠边正确', () => {
  const single = computeTileGrid(800, 1000, 1024, 8);
  assert.equal(single.length, 1);
  assert.deepEqual(single[0], {
    srcX: 0,
    srcY: 0,
    srcW: 800,
    srcH: 1000,
    innerX: 0,
    innerY: 0,
    innerW: 800,
    innerH: 1000,
    dstX: 0,
    dstY: 0
  });

  const width = 1200;
  const height = 5200;
  const tileSize = 1024;
  const overlap = 8;
  const tiles = computeTileGrid(width, height, tileSize, overlap);
  assert.equal(tiles.length, 2 * 6);

  const covered = Array.from({ length: height }, () => new Uint8Array(width));
  for (const tile of tiles) {
    assert.ok(tile.srcX >= 0 && tile.srcY >= 0);
    assert.ok(tile.srcX + tile.srcW <= width);
    assert.ok(tile.srcY + tile.srcH <= height);
    assert.ok(tile.innerX >= 0 && tile.innerY >= 0);
    assert.ok(tile.innerX + tile.innerW <= tile.srcW);
    assert.ok(tile.innerY + tile.innerH <= tile.srcH);
    assert.equal(tile.srcX + tile.innerX, tile.dstX);
    assert.equal(tile.srcY + tile.innerY, tile.dstY);
    if (tile.dstX > 0) assert.equal(tile.innerX, overlap);
    if (tile.dstY > 0) assert.equal(tile.innerY, overlap);
    if (tile.dstX + tile.innerW < width) {
      assert.equal(tile.srcX + tile.srcW, Math.min(width, tile.dstX + tile.innerW + overlap));
    }
    if (tile.dstY + tile.innerH < height) {
      assert.equal(tile.srcY + tile.srcH, Math.min(height, tile.dstY + tile.innerH + overlap));
    }
    for (let y = tile.dstY; y < tile.dstY + tile.innerH; y++) {
      for (let x = tile.dstX; x < tile.dstX + tile.innerW; x++) {
        covered[y][x] += 1;
      }
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      assert.equal(covered[y][x], 1, `pixel (${x}, ${y}) covered ${covered[y][x]} times`);
    }
  }
});

test('planImageEnhancement 正确处理关闭、GIF、能力缺失、2× 超分、自动降级与超限跳过', () => {
  const fullSupport = { webgl2: true, anime4k: true, maxTextureSize: 4096 };
  const casOnlySupport = { webgl2: true, anime4k: false, maxTextureSize: 4096 };
  const noWebgl2 = { webgl2: false, anime4k: false, maxTextureSize: 0 };

  assert.deepEqual(
    planImageEnhancement({ width: 1000, height: 1400, mode: 'off', support: fullSupport, android: false }),
    { action: 'skip', reason: 'off' }
  );

  assert.equal(isAnimatedGifSource('blob:http://localhost/abc', 'image/gif'), true);
  assert.equal(isAnimatedGifSource('asset://localhost/page_01.GIF?t=1'), true);
  assert.deepEqual(
    planImageEnhancement({
      width: 800,
      height: 1000,
      mode: 'anime4k',
      url: 'file:///comic/001.gif',
      support: fullSupport,
      android: false
    }),
    { action: 'skip', reason: 'gif' }
  );

  assert.deepEqual(
    planImageEnhancement({ width: 1000, height: 1400, mode: 'anime4k', support: noWebgl2, android: false }),
    { action: 'skip', reason: 'no-webgl2' }
  );

  assert.deepEqual(
    planImageEnhancement({ width: 1000, height: 1400, mode: 'anime4k', support: casOnlySupport, android: false }),
    {
      action: 'enhance',
      effectiveMode: 'cas',
      scale: 1,
      outWidth: 1000,
      outHeight: 1400,
      tileSize: 2048,
      overlap: 2,
      downgraded: true
    }
  );

  assert.deepEqual(
    planImageEnhancement({ width: 1000, height: 1500, mode: 'anime4k', support: fullSupport, android: false }),
    {
      action: 'enhance',
      effectiveMode: 'anime4k',
      scale: 2,
      outWidth: 2000,
      outHeight: 3000,
      tileSize: 1024,
      overlap: 8,
      downgraded: false
    }
  );

  // 桌面 2× 超出 4096 边长时自动降级为 1× CAS
  assert.deepEqual(
    planImageEnhancement({ width: 2200, height: 3000, mode: 'anime4k', support: fullSupport, android: false }),
    {
      action: 'enhance',
      effectiveMode: 'cas',
      scale: 1,
      outWidth: 2200,
      outHeight: 3000,
      tileSize: 2048,
      overlap: 2,
      downgraded: true
    }
  );

  // Android 端输出边长超 3072 或像素超 8MP 时跳过
  assert.deepEqual(
    planImageEnhancement({ width: 3200, height: 3200, mode: 'anime4k', support: fullSupport, android: true }),
    { action: 'skip', reason: 'limit-exceeded' }
  );
});

test('createEnhancedUrlCache 按 LRU 刷新顺序并正确回收淘汰与清空的 URL', () => {
  const revoked = [];
  const cache = createEnhancedUrlCache(2, url => revoked.push(url));

  cache.set('k1', 'blob:1');
  cache.set('k2', 'blob:2');
  assert.equal(cache.get('k1'), 'blob:1');
  cache.set('k3', 'blob:3');

  assert.equal(cache.has('k1'), true);
  assert.equal(cache.has('k2'), false);
  assert.equal(cache.has('k3'), true);
  assert.deepEqual(revoked, ['blob:2']);

  cache.clear();
  assert.equal(cache.size, 0);
  assert.deepEqual(revoked, ['blob:2', 'blob:1', 'blob:3']);
});

test('restoreOriginalImageElement 恢复原图 URL 并清除增强标记', () => {
  const dom = new JSDOM('<!DOCTYPE html><body><img id="p" /></body>');
  const prevDocument = globalThis.document;
  globalThis.document = dom.window.document;
  try {
    resetImageEnhanceProbeForTest();
    const support = probeImageEnhanceSupport();
    assert.deepEqual(support, { webgl2: false, anime4k: false, maxTextureSize: 0 });

    const img = dom.window.document.getElementById('p');
    img.setAttribute('data-current-src', 'blob:orig');
    assert.equal(rememberOriginalImageSource(img, 'blob:orig'), true);
    img.src = 'blob:enhanced';
    img.setAttribute('data-enhanced-key', 'anime4k|blob:orig');

    assert.equal(restoreOriginalImageElement(img), true);
    assert.equal(img.getAttribute('src'), 'blob:orig');
    assert.equal(img.getAttribute('data-enhanced-key'), null);
    assert.equal(restoreOriginalImageElement(img), false);
    clearOriginalImageSource(img);
  } finally {
    resetImageEnhanceProbeForTest();
    globalThis.document = prevDocument;
  }
});

test('isSafeEnhanceImageUrl 仅允许本地安全图片来源并拒绝危险协议', () => {
  for (const ok of [
    'blob:http://localhost/page-1',
    'blob:orig',
    'asset://localhost/page_01.png',
    'http://asset.localhost/page_01.webp',
    'https://asset.localhost/page_01.jpg',
    'data:image/png;base64,AAAA',
    'images/01.jpg'
  ]) {
    assert.equal(isSafeEnhanceImageUrl(ok), true, `应放行 ${ok}`);
  }

  for (const bad of [
    '',
    '   ',
    'javascript:alert(1)',
    'vbscript:msgbox(1)',
    'data:text/html,<script>alert(1)</script>',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'http://evil.tld/x.png',
    'https://evil.tld/x.png',
    '//evil.tld/x.png',
    'file:///etc/passwd',
    'blob:javascript:alert(1)',
    'blob:http://localhost/page\n'
  ]) {
    assert.equal(isSafeEnhanceImageUrl(bad), false, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test('restoreOriginalImageElement 与 enhanceImageElement 忽略篡改的 DOM 属性及非法 URL', async () => {
  const { window } = new JSDOM('<!DOCTYPE html><body><img id="a" /><img id="b" /></body>');
  try {
    const imgRegistered = window.document.getElementById('a');
    rememberOriginalImageSource(imgRegistered, 'blob:http://localhost/safe-orig');
    imgRegistered.setAttribute('data-current-src', 'javascript:alert(1)');
    imgRegistered.setAttribute('data-enhanced-key', 'cas|blob:http://localhost/safe-orig');
    imgRegistered.src = 'blob:http://localhost/enhanced';

    assert.equal(restoreOriginalImageElement(imgRegistered), true);
    assert.equal(imgRegistered.getAttribute('src'), 'blob:http://localhost/safe-orig');

    const imgUntrusted = window.document.getElementById('b');
    imgUntrusted.setAttribute('data-current-src', 'data:image/svg+xml,<svg onload=alert(1)>');
    imgUntrusted.setAttribute('data-enhanced-key', 'cas|fake');
    imgUntrusted.src = 'blob:http://localhost/enhanced';

    assert.equal(restoreOriginalImageElement(imgUntrusted), true);
    assert.equal(imgUntrusted.getAttribute('src'), 'blob:http://localhost/enhanced');
    assert.equal(imgUntrusted.hasAttribute('data-enhanced-key'), false);

    assert.equal(await enhanceImageElement(imgUntrusted, 'javascript:alert(1)', 'cas'), false);
    assert.equal(await enhanceImageElement(imgUntrusted, 'http://evil.tld/a.png', 'anime4k'), false);
    assert.equal(imgUntrusted.getAttribute('src'), 'blob:http://localhost/enhanced');
  } finally {
    window.close();
  }
});
