/* ============================================================================
   HOMURA · 本地离线 TTS 上游资产漂移检查
   ----------------------------------------------------------------------------
   从 src-tauri/src/tts_local.rs 与 tts_local_llama.rs 解析全部 AssetSpec /
   LlamaAssetSpec：
   - --offline：离线校验 SHA-256 格式、字节数合法性及 HF 不可变 commit 钉死；
   - 默认模式：额外请求 GitHub expanded_assets 与 Hugging Face HEAD 接口，
     核对上游当前发布的 SHA-256 与文件体积是否与仓库钉死值一致。
   ========================================================================== */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SCRIPT_PATH), '..');
const SHA256_RE = /^[0-9a-f]{64}$/i;
const GITHUB_RELEASE_RE = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/(.+)$/;
const MUTABLE_HF_URL_RE = /^https:\/\/huggingface\.co\/.+\/resolve\/main\//;

function parseApproxBytesExpr(expr) {
  const cleaned = expr.trim().replaceAll('_', '');
  if (/^\d+$/.test(cleaned)) {
    return Number(cleaned);
  }
  const mulParts = cleaned.split('*').map(part => part.trim());
  if (mulParts.length >= 2 && mulParts.every(part => /^\d+$/.test(part))) {
    return mulParts.reduce((acc, part) => acc * Number(part), 1);
  }
  return Number.NaN;
}

export function extractRustTtsAssets(source, fileLabel = '<inline>') {
  const specs = [];
  const blockRe = /\b(?:Llama)?AssetSpec\s*\{([\s\S]*?)\}/g;

  for (const match of source.matchAll(blockRe)) {
    const body = match[1];
    // 跳过结构体定义块（字段含类型注解）
    if (body.includes(': &\'static') || body.includes(': u64')) continue;

    const fileName = body.match(/file_name:\s*"([^"]+)"/)?.[1] ?? '';
    const officialUrl = body.match(/official_url:\s*"([^"]+)"/)?.[1] ?? '';
    const sha256 = body.match(/sha256:\s*"([^"]+)"/)?.[1] ?? '';
    const legacyBlock = body.match(/legacy_sha256s:\s*&\[([\s\S]*?)\]/)?.[1] ?? '';
    const legacySha256s = Array.from(legacyBlock.matchAll(/"([^"]+)"/g), item => item[1]);
    const approxExpr = body.match(/approx_bytes:\s*([^,\n]+)/)?.[1] ?? '';
    const approxBytes = parseApproxBytesExpr(approxExpr);
    const upstreamUpdatedAt = body.match(/upstream_updated_at:\s*"([^"]+)"/)?.[1] ?? null;

    if (!fileName && !officialUrl && !sha256) continue;

    specs.push({
      fileName,
      officialUrl,
      sha256,
      legacySha256s,
      approxBytes,
      upstreamUpdatedAt,
      sourceFile: fileLabel
    });
  }

  return specs;
}

export function validateAssetSpecsOffline(specs) {
  const errors = [];
  if (!Array.isArray(specs) || specs.length === 0) {
    return ['未解析到任何离线 TTS 资产定义'];
  }

  for (const spec of specs) {
    const label = `${spec.sourceFile}:${spec.fileName || '<unknown>'}`;
    if (!SHA256_RE.test(spec.sha256)) {
      errors.push(`${label} 的 sha256 格式无效：${spec.sha256}`);
    }
    for (const legacy of spec.legacySha256s ?? []) {
      if (!SHA256_RE.test(legacy)) {
        errors.push(`${label} 的 legacy_sha256s 格式无效：${legacy}`);
      }
    }
    if (!spec.officialUrl.startsWith('https://')) {
      errors.push(`${label} 的 official_url 必须使用 https://：${spec.officialUrl}`);
    }
    if (MUTABLE_HF_URL_RE.test(spec.officialUrl)) {
      errors.push(`${label} 的 Hugging Face URL 不得指向可变分支 /resolve/main/：${spec.officialUrl}`);
    }
    if (!Number.isSafeInteger(spec.approxBytes) || spec.approxBytes <= 0) {
      errors.push(`${label} 的 approx_bytes 无效：${spec.approxBytes}`);
    }
  }

  return errors;
}

export function parseGitHubExpandedAssetsHtml(html, fileName) {
  const idx = html.indexOf(fileName);
  if (idx === -1) return null;
  const start = html.lastIndexOf('<li', idx);
  const end = html.indexOf('</li>', idx);
  const snippet = start !== -1 && end !== -1
    ? html.slice(start, end + 5)
    : html.slice(Math.max(0, idx - 500), idx + 1500);
  const match = snippet.match(/sha256:([0-9a-fA-F]{64})/);
  return match ? match[1].toLowerCase() : null;
}

export async function verifyUpstreamAssets(specs, fetchFn = fetch) {
  const errors = validateAssetSpecsOffline(specs);
  const githubGroups = new Map();
  const hfSpecs = [];

  for (const spec of specs) {
    const ghMatch = spec.officialUrl.match(GITHUB_RELEASE_RE);
    if (ghMatch) {
      const [, owner, repo, tag] = ghMatch;
      const pageUrl = `https://github.com/${owner}/${repo}/releases/expanded_assets/${tag}`;
      if (!githubGroups.has(pageUrl)) githubGroups.set(pageUrl, []);
      githubGroups.get(pageUrl).push(spec);
      continue;
    }
    if (spec.officialUrl.startsWith('https://huggingface.co/')) {
      hfSpecs.push(spec);
    }
  }

  for (const [pageUrl, groupSpecs] of githubGroups.entries()) {
    let html = '';
    try {
      const res = await fetchFn(pageUrl);
      if (!res.ok) {
        errors.push(`请求 GitHub 发布资产页失败（HTTP ${res.status}）：${pageUrl}`);
        continue;
      }
      html = await res.text();
    } catch (err) {
      errors.push(`请求 GitHub 发布资产页异常：${pageUrl}（${err instanceof Error ? err.message : String(err)}）`);
      continue;
    }

    for (const spec of groupSpecs) {
      const actual = parseGitHubExpandedAssetsHtml(html, spec.fileName);
      if (!actual) {
        errors.push(`${spec.fileName} 未在 ${pageUrl} 中找到 sha256 摘要`);
        continue;
      }
      if (actual !== spec.sha256.toLowerCase()) {
        errors.push(`${spec.fileName} sha256 漂移：本地钉死 ${spec.sha256}，上游当前 ${actual}`);
      }
    }
  }

  for (const spec of hfSpecs) {
    try {
      const res = await fetchFn(spec.officialUrl, { method: 'HEAD', redirect: 'manual' });
      if (![200, 301, 302, 307, 308].includes(res.status)) {
        errors.push(`${spec.fileName} Hugging Face HEAD 请求失败（HTTP ${res.status}）：${spec.officialUrl}`);
        continue;
      }
      const rawEtag = res.headers.get('x-linked-etag') ?? '';
      const actualEtag = rawEtag.replace(/^W\//i, '').replace(/^"|"$/g, '').trim().toLowerCase();
      if (!actualEtag) {
        errors.push(`${spec.fileName} 响应缺少 x-linked-etag 头：${spec.officialUrl}`);
      } else if (actualEtag !== spec.sha256.toLowerCase()) {
        errors.push(`${spec.fileName} sha256 漂移：本地钉死 ${spec.sha256}，上游当前 ${actualEtag}`);
      }
      const rawSize = res.headers.get('x-linked-size');
      if (rawSize !== null && rawSize.trim() !== '') {
        const actualSize = Number(rawSize);
        if (!Number.isSafeInteger(actualSize) || actualSize !== spec.approxBytes) {
          errors.push(`${spec.fileName} 体积漂移：本地钉死 ${spec.approxBytes}，上游当前 ${rawSize}`);
        }
      }
    } catch (err) {
      errors.push(`${spec.fileName} Hugging Face HEAD 异常：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  return {
    ok: errors.length === 0,
    checked: specs.length,
    errors
  };
}

export function loadRepoTtsAssets(rootDir = ROOT) {
  const files = [
    'src-tauri/src/tts_local.rs',
    'src-tauri/src/tts_local_llama.rs'
  ];
  const all = [];
  for (const rel of files) {
    const abs = path.join(rootDir, rel);
    const source = readFileSync(abs, 'utf8');
    all.push(...extractRustTtsAssets(source, rel));
  }
  return all;
}

async function main() {
  const offline = process.argv.includes('--offline');
  const specs = loadRepoTtsAssets();

  if (offline) {
    const errors = validateAssetSpecsOffline(specs);
    if (errors.length) {
      console.error('\n[HOMURA] TTS 离线资产静态校验未通过：');
      for (const err of errors) console.error(`  - ${err}`);
      process.exitCode = 1;
      return;
    }
    console.log(`[HOMURA] TTS 离线资产静态校验通过（共 ${specs.length} 项）`);
    return;
  }

  const result = await verifyUpstreamAssets(specs);
  if (!result.ok) {
    console.error('\n[HOMURA] TTS 上游资产漂移检查未通过：');
    for (const err of result.errors) console.error(`  - ${err}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[HOMURA] TTS 上游资产漂移检查通过（共 ${result.checked} 项）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  main().catch(err => {
    console.error('[HOMURA] TTS 资产检查异常：', err);
    process.exitCode = 1;
  });
}
