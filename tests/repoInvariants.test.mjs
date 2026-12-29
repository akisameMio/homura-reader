import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';

const ROOT = new URL('../', import.meta.url);
const readText = rel => readFileSync(new URL(rel, ROOT), 'utf8');

function extractCspDirective(csp, directive) {
  const part = csp.split(';').map(s => s.trim()).find(s => s.startsWith(`${directive} `));
  return part ?? '';
}

function extractCspSources(csp, directive) {
  const part = extractCspDirective(csp, directive);
  if (!part) return new Set();
  return new Set(part.split(/\s+/).slice(1));
}

export function validateThreeWayVersionSync(pkgJson, cargoToml, tauriConf) {
  const pkgVersion = JSON.parse(pkgJson).version;
  const cargoVersion = cargoToml.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  const tauriVersion = JSON.parse(tauriConf).version;
  assert.ok(pkgVersion && cargoVersion && tauriVersion, '三处清单均须声明 version');
  assert.equal(cargoVersion, pkgVersion, 'Cargo.toml 版本须与 package.json 一致');
  assert.equal(tauriVersion, pkgVersion, 'tauri.conf.json 版本须与 package.json 一致');
}

export function validateStartupWindow(tauriConf, libRs) {
  const conf = JSON.parse(tauriConf);
  assert.equal(conf.app?.withGlobalTauri, true, '必须启用 app.withGlobalTauri');
  const mainWin = conf.app?.windows?.find(w => w.label === 'main');
  assert.ok(mainWin, '必须存在 main 窗口配置');
  assert.equal(mainWin.visible, false, '主窗口启动必须保持 visible: false，防止黑屏');
  assert.equal(mainWin.minWidth, 900, '桌面主窗口 minWidth 必须锁在 900');
  assert.match(libRs, /PageLoadEvent::Finished[\s\S]{0,320}\.show\(\)/, 'lib.rs 必须在 PageLoadEvent::Finished 后调用 window.show()');
}

export function validateBootIndexHtml(indexHtml) {
  assert.match(indexHtml, /<head\b/i, 'index.html 必须包含 <head>');
  const dom = new JSDOM(indexHtml);
  const { document } = dom.window;
  const head = document.head;
  assert.ok(head, 'index.html 必须包含 <head>');

  const headScripts = Array.from(head.querySelectorAll('script'));
  const bootScript = headScripts.find(el => (
    el.getAttribute('src') === './homura-boot.js'
    && !el.hasAttribute('async')
    && !el.hasAttribute('defer')
    && !el.hasAttribute('type')
  ));
  assert.ok(
    bootScript,
    '<head> 必须同步加载 ./homura-boot.js（不可带 async/defer/type="module"）'
  );
  for (const script of headScripts) {
    const body = (script.textContent ?? '').trim();
    assert.equal(body, '', `CSP 禁止内联脚本，head 中不允许出现非空内联 <script>：${script.outerHTML}`);
  }
  assert.ok(document.getElementById('homura-splash'), 'index.html 必须保留 #homura-splash 启动层');
}

export function validateTauriSecurity(tauriConf, updatesTs = '') {
  const sec = JSON.parse(tauriConf).app?.security;
  assert.ok(sec?.csp && sec?.devCsp, 'tauri.conf.json 必须同时配置 csp 与 devCsp');
  const requiredConnectSources = ["'self'", 'blob:', 'ipc:', 'http://ipc.localhost', 'https://api.github.com'];
  const releasesApiMatch = updatesTs.match(/const\s+RELEASES_API_URL\s*=\s*'([^']+)'/);
  const releasesApiOrigin = releasesApiMatch ? new URL(releasesApiMatch[1]).origin : '';
  for (const [name, policy] of [['csp', sec.csp], ['devCsp', sec.devCsp]]) {
    const scriptSources = extractCspSources(policy, 'script-src');
    assert.ok(scriptSources.size > 0, `${name} 必须声明 script-src`);
    assert.ok(!scriptSources.has("'unsafe-inline'"), `${name} 的 script-src 禁止包含 'unsafe-inline'`);
    assert.ok(scriptSources.has("'unsafe-eval'"), `${name} 的 script-src 必须保留 'unsafe-eval'（pdf.js wasm 与 dev tailwind 需要）`);

    for (const dir of ['img-src', 'media-src']) {
      const sources = extractCspSources(policy, dir);
      assert.ok(sources.has('asset:') && sources.has('http://asset.localhost'), `${name} 的 ${dir} 必须保留 asset: 与 http://asset.localhost`);
    }
    const connectSources = extractCspSources(policy, 'connect-src');
    for (const required of requiredConnectSources) {
      assert.ok(connectSources.has(required), `${name} 的 connect-src 必须允许 ${required}`);
    }
    if (name === 'csp') {
      assert.ok(!connectSources.has('ws://localhost:5173'), '生产 csp 的 connect-src 禁止包含 dev 专属的 ws://localhost:5173');
    } else {
      assert.ok(connectSources.has('ws://localhost:5173'), 'devCsp 的 connect-src 必须允许 ws://localhost:5173');
    }
    if (releasesApiOrigin) {
      assert.ok(connectSources.has(releasesApiOrigin), `${name} 的 connect-src 必须允许更新源 ${releasesApiOrigin}`);
    }
    assert.equal(extractCspDirective(policy, 'object-src'), "object-src 'none'", `${name} 必须设置 object-src 'none'`);
    assert.equal(extractCspDirective(policy, 'frame-ancestors'), "frame-ancestors 'none'", `${name} 必须设置 frame-ancestors 'none'`);
  }
  assert.equal(sec.assetProtocol?.enable, true, '必须启用 app.security.assetProtocol');
  assert.ok(sec.assetProtocol?.scope?.includes('$APPCACHE/**'), 'assetProtocol.scope 必须包含 $APPCACHE/**');
}

export function validateCargoInvariants(cargoToml) {
  const rustVersion = cargoToml.match(/^rust-version\s*=\s*"(\d+)\.(\d+)"/m);
  assert.ok(rustVersion, 'Cargo.toml 必须声明 rust-version');
  const major = Number(rustVersion[1]);
  const minor = Number(rustVersion[2]);
  assert.ok(major > 1 || (major === 1 && minor >= 87), `rust-version 必须 >= 1.87，当前为 ${major}.${minor}`);
  assert.match(cargoToml, /^tauri\s*=\s*\{[^\n]*\bprotocol-asset\b/m, 'tauri 依赖必须开启 protocol-asset feature');
  assert.match(cargoToml, /^rusqlite\s*=\s*\{[^\n]*\bbundled\b/m, 'rusqlite 必须开启 bundled feature');
  assert.match(cargoToml, /^image\s*=\s*\{[^\n]*version\s*=\s*"=0\.25\.5"/m, 'image crate 必须固定 =0.25.5 以兼容 MSRV');
}

export function validatePdfjsAndGitignore(viteConfig, gitignore) {
  assert.match(viteConfig, /PDFJS_ASSET_DIRS\s*=\s*\[[^\]]*'cmaps'[^\]]*'standard_fonts'[^\]]*'wasm'[^\]]*'iccs'/, 'vite.config.js 必须同步 cmaps/standard_fonts/wasm/iccs');
  assert.match(viteConfig, /plugins\s*:\s*\[[^\]]*pdfjsAssets\(\)/, 'vite.config.js 必须注册 pdfjsAssets() 插件');
  for (const required of ['public/pdfjs/', 'dist/', 'node_modules/', 'src-tauri/target/', 'src-tauri/gen/', '.trae/']) {
    assert.ok(gitignore.split(/\r?\n/).includes(required), `.gitignore 必须忽略 ${required}`);
  }
}

export function validateThreeWayCanvasColors(indexHtml, bootJs, themeStore) {
  for (const color of ['#F2F1F5', '#111112', '#000000']) {
    assert.ok(indexHtml.includes(color), `index.html 缺少画布色 ${color}`);
    assert.ok(bootJs.includes(color), `public/homura-boot.js 缺少画布色 ${color}`);
    assert.ok(themeStore.includes(color), `src/stores/theme.ts 缺少画布色 ${color}`);
  }
}

export function validateOfficialRepoLock(updatesTs, externalTs) {
  assert.match(updatesTs, /export const REPOSITORY_URL = 'https:\/\/github\.com\/Leon-Ning-san\/HomuraReader'/, 'updates.ts 必须锁定官方仓库 URL');
  assert.match(externalTs, /const repositoryPath = '\/Leon-Ning-san\/HomuraReader'/, 'external.ts 必须锁定官方仓库白名单路径');
}

export function validateComponentScriptLangTs(source, file) {
  const match = source.match(/<script\b([^>]*)>/i);
  assert.ok(match, `${file} 缺少 <script>`);
  assert.match(match[1], /\blang\s*=\s*["']ts["']/i, `${file} 的 <script setup> 必须声明 lang="ts"`);
}

export function validateMarkdownRelativeLinks(
  markdown,
  relFile,
  fileExists = targetRel => existsSync(new URL(targetRel, ROOT))
) {
  const stripped = markdown.replace(/```[\s\S]*?```/g, '');
  const dir = path.posix.dirname(relFile);
  for (const match of stripped.matchAll(/(?:href|src)="([^"]+)"|\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const raw = match[1] ?? match[2];
    if (!raw || /^(https?:|mailto:|data:|#)/i.test(raw)) continue;
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;
    const resolved = path.posix.normalize(dir === '.' ? clean : path.posix.join(dir, clean));
    assert.ok(!resolved.startsWith('../') && resolved !== '..', `${relFile} 的相对链接越出仓库根目录：${raw}`);
    assert.ok(fileExists(resolved), `${relFile} 存在失效的相对链接：${raw}（解析为 ${resolved}）`);
  }
}

test('破坏性夹具测试：每项仓库不变量在真实违规时都会失败', () => {
  assert.throws(() => validateThreeWayVersionSync('{"version":"2.3.96"}', 'version = "2.3.95"', '{"version":"2.3.96"}'));
  assert.throws(() => validateStartupWindow('{"app":{"withGlobalTauri":true,"windows":[{"label":"main","visible":true,"minWidth":900}]}}', 'PageLoadEvent::Finished window.show()'));
  assert.throws(() => validateBootIndexHtml('<html><head><script defer src="./homura-boot.js"></script></head><body><div id="homura-splash"></div></body></html>'));
  assert.throws(() => validateBootIndexHtml('<html><head><script src="./homura-boot.js"></script><script>window.x=1</script></head><body><div id="homura-splash"></div></body></html>'));
  assert.throws(() => validateBootIndexHtml('<html><head><script src="./homura-boot.js"></script><script>window.x=1</script ></head><body><div id="homura-splash"></div></body></html>'));
  assert.throws(() => validateTauriSecurity(JSON.stringify({
    app: { security: { csp: "script-src 'self' 'unsafe-inline'; img-src 'self'; media-src 'self'; object-src 'none'; frame-ancestors 'none'", devCsp: "script-src 'self' 'unsafe-eval'; img-src asset: http://asset.localhost; media-src asset: http://asset.localhost; object-src 'none'; frame-ancestors 'none'", assetProtocol: { enable: true, scope: ['$APPCACHE/**'] } } }
  })));
  assert.throws(() => validateTauriSecurity(JSON.stringify({
    app: { security: { csp: "script-src 'self' 'unsafe-eval'; img-src asset: http://asset.localhost.evil.com; media-src asset: http://asset.localhost; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'", devCsp: "script-src 'self' 'unsafe-eval'; img-src asset: http://asset.localhost; media-src asset: http://asset.localhost; connect-src 'self' blob:; object-src 'none'; frame-ancestors 'none'", assetProtocol: { enable: true, scope: ['$APPCACHE/**'] } } }
  })));
  const validCspConnect = "connect-src 'self' blob: ipc: http://ipc.localhost https://api.github.com";
  const validDevConnect = "connect-src 'self' blob: ipc: http://ipc.localhost ws://localhost:5173 https://api.github.com";
  const makeSecurityConf = (cspConnect, devConnect) => JSON.stringify({
    app: {
      security: {
        csp: `script-src 'self' 'unsafe-eval'; img-src asset: http://asset.localhost; media-src asset: http://asset.localhost; ${cspConnect}; object-src 'none'; frame-ancestors 'none'`,
        devCsp: `script-src 'self' 'unsafe-eval'; img-src asset: http://asset.localhost; media-src asset: http://asset.localhost; ${devConnect}; object-src 'none'; frame-ancestors 'none'`,
        assetProtocol: { enable: true, scope: ['$APPCACHE/**'] }
      }
    }
  });
  assert.throws(() => validateTauriSecurity(makeSecurityConf(
    "connect-src 'self' ipc: http://ipc.localhost https://api.github.com",
    validDevConnect
  )), /blob:/);
  assert.throws(() => validateTauriSecurity(makeSecurityConf(
    validCspConnect,
    "connect-src 'self' ipc: http://ipc.localhost ws://localhost:5173 https://api.github.com"
  )), /blob:/);
  assert.throws(() => validateTauriSecurity(makeSecurityConf(
    `${validCspConnect} ws://localhost:5173`,
    validDevConnect
  )), /ws:\/\/localhost:5173/);
  assert.throws(() => validateTauriSecurity(makeSecurityConf(
    "connect-src 'self' blob: ipc: https://api.github.com",
    validDevConnect
  )), /http:\/\/ipc\.localhost/);
  assert.throws(() => validateTauriSecurity(
    makeSecurityConf(validCspConnect, validDevConnect),
    "const RELEASES_API_URL = 'https://evil.example.com/releases';"
  ), /https:\/\/evil\.example\.com/);
  assert.throws(() => validateCargoInvariants('rust-version = "1.86"\ntauri = { version = "2", features = [] }\nrusqlite = { features = ["bundled"] }\nimage = { version = "=0.25.5" }'));
  assert.throws(() => validatePdfjsAndGitignore("const PDFJS_ASSET_DIRS = ['cmaps'];", 'dist/\n'));
  assert.throws(() => validateThreeWayCanvasColors('#F2F1F5 #111112', '#F2F1F5 #111112 #000000', '#F2F1F5 #111112 #000000'));
  assert.throws(() => validateOfficialRepoLock("export const REPOSITORY_URL = 'https://github.com/evil/fork'", "const repositoryPath = '/Leon-Ning-san/HomuraReader'"));
  assert.throws(() => validateComponentScriptLangTs('<template><div/></template><script setup></script>', 'Broken.vue'));
  assert.throws(() => validateMarkdownRelativeLinks('见 [指南](missing.md)', 'docs/features.md', () => false), /missing\.md/);
  assert.throws(() => validateMarkdownRelativeLinks('<img src="../../.github/assets/nope.jpg" />', 'docs/i18n/README.en.md', () => false), /nope\.jpg/);
  assert.throws(() => validateMarkdownRelativeLinks('见 [外逃](../../../etc/passwd)', 'docs/a.md', () => true), /越出仓库根目录/);
  validateMarkdownRelativeLinks('```md\n[示例](not-exist.md)\n```\n[OK](../README.md#top)', 'docs/features.md', p => p === 'README.md');
});

test('仓库当前版本、启动、CSP、Cargo、PDF.js、画布底色、更新仓库、组件 TS 与文档相对链接均满足不变量', () => {
  const pkgJson = readText('package.json');
  const cargoToml = readText('src-tauri/Cargo.toml');
  const tauriConf = readText('src-tauri/tauri.conf.json');
  const libRs = readText('src-tauri/src/lib.rs');
  const indexHtml = readText('index.html');
  const bootJs = readText('public/homura-boot.js');
  const themeStore = readText('src/stores/theme.ts');
  const viteConfig = readText('vite.config.js');
  const gitignore = readText('.gitignore');
  const updatesTs = readText('src/services/updates.ts');
  const externalTs = readText('src/services/external.ts');

  validateThreeWayVersionSync(pkgJson, cargoToml, tauriConf);
  validateStartupWindow(tauriConf, libRs);
  validateBootIndexHtml(indexHtml);
  validateTauriSecurity(tauriConf, updatesTs);
  validateCargoInvariants(cargoToml);
  validatePdfjsAndGitignore(viteConfig, gitignore);
  assert.ok(gitignore.split(/\r?\n/).includes('.homura-gdrive.json'), '.gitignore 必须忽略 .homura-gdrive.json 以防个人凭据误提交');
  validateThreeWayCanvasColors(indexHtml, bootJs, themeStore);
  validateOfficialRepoLock(updatesTs, externalTs);

  const componentsRoot = new URL('src/components/', ROOT);
  for (const name of readdirSync(componentsRoot, { recursive: true })) {
    if (!String(name).endsWith('.vue')) continue;
    const rel = path.posix.join('src/components', String(name).replace(/\\/g, '/'));
    validateComponentScriptLangTs(readText(rel), rel);
  }

  const docFiles = ['README.md', 'AGENTS.md'];
  const docsRoot = new URL('docs/', ROOT);
  for (const name of readdirSync(docsRoot, { recursive: true })) {
    if (!String(name).endsWith('.md')) continue;
    docFiles.push(path.posix.join('docs', String(name).replace(/\\/g, '/')));
  }
  for (const rel of docFiles) {
    validateMarkdownRelativeLinks(readText(rel), rel);
  }
});
