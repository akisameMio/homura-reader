import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractRustTtsAssets,
  loadRepoTtsAssets,
  parseGitHubExpandedAssetsHtml,
  validateAssetSpecsOffline,
  verifyUpstreamAssets
} from '../scripts/check-tts-assets.mjs';

test('loadRepoTtsAssets 解析全部 13 项离线 TTS 资产并通过静态校验', () => {
  const specs = loadRepoTtsAssets();
  assert.equal(specs.length, 13);
  assert.deepEqual(validateAssetSpecsOffline(specs), []);
});

test('validateAssetSpecsOffline 拦截可变 HF URL 与非法 sha256', () => {
  const bad = extractRustTtsAssets(`
    pub const BAD: LlamaAssetSpec = LlamaAssetSpec {
      file_name: "demo.gguf",
      official_url: "https://huggingface.co/owner/repo/resolve/main/demo.gguf",
      sha256: "not-a-sha",
      approx_bytes: 0,
    };
  `, 'demo.rs');
  assert.equal(bad.length, 1);
  const errors = validateAssetSpecsOffline(bad);
  assert.ok(errors.some(e => e.includes('sha256')));
  assert.ok(errors.some(e => e.includes('/resolve/main/')));
  assert.ok(errors.some(e => e.includes('approx_bytes')));
});

test('parseGitHubExpandedAssetsHtml 提取 <li> 内 sha256 并处理缺失项', () => {
  const digest = '6ea79a9e7384721688b715d0fd4075a057559ca98e82b17760ead993918c777c';
  const html = `<ul><li><a href="x">kokoro-int8-multi-lang-v1_1.tar.bz2</a><span>sha256:${digest.toUpperCase()}</span></li></ul>`;
  assert.equal(parseGitHubExpandedAssetsHtml(html, 'kokoro-int8-multi-lang-v1_1.tar.bz2'), digest);
  assert.equal(parseGitHubExpandedAssetsHtml(html, 'missing.tar.bz2'), null);
});

test('verifyUpstreamAssets 合并 GitHub 发布页请求并校验 HF HEAD 头与漂移报错', async () => {
  const shaA = 'a'.repeat(64);
  const shaB = 'b'.repeat(64);
  const shaC = 'c'.repeat(64);
  const calls = [];
  const specs = [
    {
      fileName: 'a.tar.bz2',
      officialUrl: 'https://github.com/org/repo/releases/download/tag1/a.tar.bz2',
      sha256: shaA,
      legacySha256s: [],
      approxBytes: 100,
      sourceFile: 'tts_local.rs'
    },
    {
      fileName: 'b.tar.bz2',
      officialUrl: 'https://github.com/org/repo/releases/download/tag1/b.tar.bz2',
      sha256: shaB,
      legacySha256s: [],
      approxBytes: 200,
      sourceFile: 'tts_local.rs'
    },
    {
      fileName: 'c.gguf',
      officialUrl: `https://huggingface.co/org/repo/resolve/${'1'.repeat(40)}/c.gguf`,
      sha256: shaC,
      legacySha256s: [],
      approxBytes: 300,
      sourceFile: 'tts_local_llama.rs'
    }
  ];

  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? 'GET' });
    if (url === 'https://github.com/org/repo/releases/expanded_assets/tag1') {
      return {
        ok: true,
        status: 200,
        text: async () => `<ul><li>a.tar.bz2 sha256:${shaA}</li><li>b.tar.bz2 sha256:${'d'.repeat(64)}</li></ul>`
      };
    }
    return {
      ok: false,
      status: 302,
      headers: new Map([
        ['x-linked-etag', `"${shaC}"`],
        ['x-linked-size', '300']
      ])
    };
  };

  const result = await verifyUpstreamAssets(specs, fakeFetch);
  assert.equal(calls.filter(c => c.url.includes('expanded_assets')).length, 1);
  assert.equal(calls.some(c => c.url.includes('huggingface.co') && c.method === 'HEAD'), true);
  assert.equal(result.ok, false);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /b\.tar\.bz2 sha256 漂移/);
});
