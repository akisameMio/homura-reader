/* ============================================================================
   HOMURA · Tauri Updater 清单生成与收集脚本
   ----------------------------------------------------------------------------
   用于在 CI 并发矩阵构建结束后合并 macOS Universal 与 Windows NSIS 的更新包
   签名元数据，产出符合 Tauri v2 规范的 latest.json。
   ========================================================================== */

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEFAULT_REPO = 'Leon-Ning-san/HomuraReader';
const REQUIRED_PLATFORMS = ['darwin-universal', 'windows-x86_64'];

function readPackageVersion(cwd = process.cwd()) {
  const pkgPath = path.join(cwd, 'package.json');
  return JSON.parse(readFileSync(pkgPath, 'utf8')).version;
}

function findMatchingFiles(rootDir, predicate, results = []) {
  if (!existsSync(rootDir)) return results;
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      findMatchingFiles(fullPath, predicate, results);
    } else if (entry.isFile() && predicate(fullPath, entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

export function collectPlatformUpdaterMeta({ platform, searchRoots, cwd = process.cwd() }) {
  if (!platform) throw new Error('Missing --platform');
  const roots = (searchRoots && searchRoots.length
    ? searchRoots
    : [
      path.join(cwd, 'src-tauri/target/universal-apple-darwin/release/bundle'),
      path.join(cwd, 'src-tauri/target/release/bundle')
    ]);

  let matcher;
  if (platform === 'darwin-universal') {
    matcher = (_full, name) => name.endsWith('.app.tar.gz');
  } else if (platform === 'windows-x86_64') {
    matcher = (_full, name) => /-setup\.exe$/i.test(name);
  } else {
    throw new Error(`Unsupported updater platform: ${platform}`);
  }

  const candidates = roots.flatMap(root => findMatchingFiles(root, matcher));
  const assetPath = candidates.find(file => existsSync(`${file}.sig`));
  if (!assetPath) {
    throw new Error(
      `No signed updater artifact found for ${platform} under: ${roots.join(', ')} (found ${candidates.length} unsigned candidates)`
    );
  }

  const signature = readFileSync(`${assetPath}.sig`, 'utf8').trim();
  if (!signature) {
    throw new Error(`Empty signature file: ${assetPath}.sig`);
  }

  return {
    platform,
    assetName: path.basename(assetPath),
    signature
  };
}

export function buildUpdaterManifest({
  version,
  tag = `v${String(version).replace(/^v/i, '')}`,
  notes = '',
  pubDate = new Date().toISOString(),
  repo = DEFAULT_REPO,
  entries,
  requiredPlatforms = REQUIRED_PLATFORMS
}) {
  const cleanVersion = String(version || '').replace(/^v/i, '').trim();
  if (!cleanVersion) throw new Error('Missing version for updater manifest');
  if (!Array.isArray(entries) || entries.length === 0) {
    throw new Error('No updater metadata entries found. Ensure TAURI_SIGNING_PRIVATE_KEY is configured in repository secrets.');
  }

  const byPlatform = new Map();
  for (const entry of entries) {
    const platform = String(entry?.platform || '').trim();
    const assetName = String(entry?.assetName || '').trim();
    const signature = String(entry?.signature || '').trim();
    if (!platform || !assetName || !signature) {
      throw new Error(`Invalid updater metadata entry: ${JSON.stringify(entry)}`);
    }
    byPlatform.set(platform, { assetName, signature });
  }

  for (const required of requiredPlatforms) {
    if (!byPlatform.has(required)) {
      throw new Error(`Missing updater metadata for required platform: ${required}`);
    }
  }

  const platforms = {};
  const toUrl = assetName => `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(assetName)}`;

  if (byPlatform.has('darwin-universal')) {
    const mac = byPlatform.get('darwin-universal');
    const macEntry = { url: toUrl(mac.assetName), signature: mac.signature };
    platforms['darwin-universal'] = macEntry;
    platforms['darwin-aarch64'] = macEntry;
    platforms['darwin-x86_64'] = macEntry;
  }

  if (byPlatform.has('windows-x86_64')) {
    const win = byPlatform.get('windows-x86_64');
    platforms['windows-x86_64'] = { url: toUrl(win.assetName), signature: win.signature };
  }

  return {
    version: cleanVersion,
    notes: String(notes || ''),
    pub_date: pubDate,
    platforms
  };
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) continue;
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      args[key] = next;
      i += 1;
    } else {
      args[key] = true;
    }
  }
  return args;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);

  if (command === 'collect') {
    const meta = collectPlatformUpdaterMeta({
      platform: args.platform,
      searchRoots: args['bundle-dir'] ? [path.resolve(args['bundle-dir'])] : undefined
    });
    const outPath = path.resolve(args.out || `updater-meta-${args.platform}.json`);
    writeFileSync(outPath, `${JSON.stringify(meta, null, 2)}\n`, 'utf8');
    console.log(`[updater-manifest] collected ${meta.platform}: ${meta.assetName} -> ${outPath}`);
    return;
  }

  if (command === 'merge') {
    const metaDir = path.resolve(args['meta-dir'] || 'updater-meta');
    const jsonFiles = findMatchingFiles(metaDir, (_full, name) => name.endsWith('.json'));
    const entries = jsonFiles.map(file => JSON.parse(readFileSync(file, 'utf8')));
    const version = args.version || readPackageVersion();
    const tag = args.tag || process.env.GITHUB_REF_NAME || `v${version}`;
    const repo = args.repo || process.env.GITHUB_REPOSITORY || DEFAULT_REPO;
    const notes = args['notes-file'] && existsSync(args['notes-file'])
      ? readFileSync(args['notes-file'], 'utf8')
      : (process.env.RELEASE_NOTES || '');
    const manifest = buildUpdaterManifest({ version, tag, notes, repo, entries });
    const outPath = path.resolve(args.out || 'latest.json');
    writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.log(`[updater-manifest] wrote ${outPath} with platforms: ${Object.keys(manifest.platforms).join(', ')}`);
    return;
  }

  throw new Error('Usage: node scripts/build-updater-manifest.mjs <collect|merge> [options]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
