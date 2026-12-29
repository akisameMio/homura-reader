import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { JSDOM } from 'jsdom';

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('?url')) {
      return { url: 'data:text/javascript,export default "fake-worker.mjs"', shortCircuit: true };
    }
    return nextResolve(specifier, context);
  }
});

const dom = new JSDOM('<!doctype html><html><body></body></html>');
globalThis.DOMParser = dom.window.DOMParser;
globalThis.NodeFilter = dom.window.NodeFilter;
globalThis.document = dom.window.document;

const { sanitizeEpubHtml } = await import('../src/services/sanitize.ts');
const { applyManagedNovel } = await import('../src/services/managedBook.ts');
const { assertValidNativeSourcePath } = await import('../src/services/nativeStorage.ts');
const { openGitHubUrl, openReadingUrl } = await import('../src/services/external.ts');
const { redactSensitiveText } = await import('../src/services/runtimeLogs.ts');
const { parseReleaseNotes } = await import('../src/services/updates.ts');
const { cleanSynopsis } = await import('../src/services/epubDetailPreview.ts');
const { extractExcerptFromHtml } = await import('../src/services/bookmarks.ts');
const { stripHtmlTags } = await import('../src/services/utils.ts');

test('SVG url() 换行绕过与外部 marker 引用会被拦截，内部 #id 引用保留', () => {
  const bypassed = sanitizeEpubHtml('<svg><rect fill="url(\nhttps://evil.example/leak.svg#a)" marker-end="url(https://evil.example/m#b)"/></svg>');
  assert.ok(!/evil\.example/i.test(bypassed), `不应残留外部 SVG url：${bypassed}`);
  const safe = sanitizeEpubHtml('<svg><defs><linearGradient id="g1"></linearGradient></defs><rect fill="url(#g1)"/></svg>');
  assert.ok(safe.includes('fill="url(#g1)"'), `内部渐变引用应保留：${safe}`);
});

test('伪造的 data-zip-path 路径穿越与保留应用 DOM ID 会被清除', () => {
  const out = sanitizeEpubHtml('<div id="homura-splash"><span id="novelPaginationMeasurer">x</span></div><img data-zip-path="../../etc/passwd"><img data-zip-path="images/01.jpg">');
  assert.ok(!out.includes('homura-splash'));
  assert.ok(!out.includes('novelPaginationMeasurer'));
  assert.ok(!out.includes('../../etc/passwd'));
  assert.ok(out.includes('data-zip-path="images/01.jpg"'));
});

test('HTML 命名空间下的 <title> 与 <desc> 不会残留为 mXSS 载体，SVG 内保留', () => {
  const htmlTitle = sanitizeEpubHtml('<title><img src=x onerror=alert(1)></title><p>ok</p>');
  assert.ok(!/<title/i.test(htmlTitle));
  assert.ok(!/onerror/i.test(htmlTitle));
  assert.ok(htmlTitle.includes('<p>ok</p>'));
});

test('applyManagedNovel 对 text 章节进行转义并对 html 章节重新净化', () => {
  const book = { id: 'b1', title: 't', type: 'novel', format: 'txt', pageCount: 0 };
  applyManagedNovel(book, {
    kind: 'homura-managed-novel',
    schemaVersion: 1,
    serializerVersion: 1,
    format: 'txt',
    sourceFingerprint: 'sha256:' + 'a'.repeat(64),
    title: 't',
    chapters: [
      { title: 'c1', contentKind: 'text', content: '<script>alert(1)</script>纯文本' },
      { title: 'c2', contentKind: 'html', content: '<p onclick="alert(1)">正文</p><script>bad()</script>' }
    ],
    assets: [],
    bytes: 128,
    createdAt: Date.now()
  });
  assert.ok(book.chapters[0].htmlContent.includes('&lt;script&gt;'));
  assert.ok(!book.chapters[1].htmlContent.includes('onclick'));
  assert.ok(!book.chapters[1].htmlContent.includes('<script'));
});

test('assertValidNativeSourcePath 拒绝跳出 homura-native-sources 的路径穿越', () => {
  assert.equal(
    assertValidNativeSourcePath('homura-native-sources/book_1/source/a.pdf'),
    'homura-native-sources/book_1/source/a.pdf'
  );
  for (const bad of [
    'homura-metadata/homura.sqlite3',
    'homura-native-sources/../homura-metadata/homura.sqlite3',
    'homura-native-sources/book\\a.pdf',
    'homura-native-sources/./a.pdf',
    '/etc/passwd'
  ]) {
    assert.throws(() => assertValidNativeSourcePath(bad), /越界|非法/);
  }
});

test('Tauri fs:scope 明确拒绝前端直接读写 SQLite 元数据目录', () => {
  const cap = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const scopeDeny = cap.permissions.find(item => typeof item === 'object' && item?.identifier === 'fs:scope');
  assert.ok(scopeDeny?.deny?.includes('$APPDATA/homura-metadata'));
  assert.ok(scopeDeny?.deny?.includes('$APPDATA/homura-metadata/**'));
});

test('external.ts 拒绝带内嵌凭据、控制字符或非标准端口的外链', async () => {
  await assert.rejects(openGitHubUrl('https://evil:pass@github.com/Leon-Ning-san/HomuraReader'), /拒绝/);
  await assert.rejects(openGitHubUrl('https://github.com:8443/Leon-Ning-san/HomuraReader'), /拒绝/);
  await assert.rejects(openReadingUrl('https://user:secret@example.com/book'), /内嵌凭据/);
  await assert.rejects(openReadingUrl('https://example.com/\r\nSet-Cookie:a=1'), /控制字符/);
});

test('运行日志自动脱敏认证头、URL 凭据与密码字段', () => {
  const raw = 'GET https://alice:s3cr3t@dav.example.com/file failed Authorization: Basic QWxpY2U6c2VjcmV0 {"password":"mypwd","token":"tok123"}';
  const cleaned = redactSensitiveText(raw);
  assert.ok(!cleaned.includes('s3cr3t'));
  assert.ok(!cleaned.includes('QWxpY2U6c2VjcmV0'));
  assert.ok(!cleaned.includes('mypwd'));
  assert.ok(!cleaned.includes('tok123'));
  assert.ok(cleaned.includes('[REDACTED]'));
});

test('parseReleaseNotes 会彻底清除嵌套构造的 HTML 标签，不残留尖括号', () => {
  const notes = parseReleaseNotes('## 更新日志\n### 修复\n- 清除 <<script>script>alert(1)<</script>/script> 文本');
  const item = notes.groups[0]?.items[0] || '';
  assert.ok(!item.includes('<') && !item.includes('>'), `不应残留尖括号：${item}`);
  assert.ok(!/<script/i.test(item));
});

test('SVG 反斜杠 CSS 转义、HTML 集成点 <title>、高危标签、反斜杠链接与 homuraThemeColor 均被拦截', () => {
  const cssEscape = sanitizeEpubHtml('<svg><rect fill="\\75rl(https://evil.example/a.svg#x)"/></svg>');
  assert.ok(!/evil\.example/i.test(cssEscape), `CSS 转义不应绕过过滤：${cssEscape}`);

  const nestedTitle = sanitizeEpubHtml('<svg><desc><title><img src=x onerror=alert(1)></title></desc></svg>');
  assert.ok(!/<title/i.test(nestedTitle), `HTML 命名空间下的 title 不应保留：${nestedTitle}`);
  assert.ok(!/onerror/i.test(nestedTitle));

  const rawtext = sanitizeEpubHtml('<noembed><img src=x onerror=1></noembed><xmp>secret</xmp><p>ok</p>');
  assert.ok(!/onerror|secret/i.test(rawtext), `高危标签内容应整棵丢弃：${rawtext}`);
  assert.ok(rawtext.includes('<p>ok</p>'));

  const domClobber = sanitizeEpubHtml('<div id="homuraThemeColor">x</div><a href="\\\\evil.example/x">link</a>');
  assert.ok(!domClobber.includes('homuraThemeColor'), '保留的 homuraThemeColor ID 应被清除');
  assert.ok(!domClobber.includes('href='), '反斜杠伪协议相对链接应被移除');

  const selfUse = sanitizeEpubHtml('<svg><use id="loop" href="#loop"/></svg>');
  assert.ok(!selfUse.includes('href="#loop"'), '自引用 <use> 应被移除');
});

test('Tauri fs:scope 明确拒绝前端直接读写原生 WebDAV、Google Drive、TTS 凭据及本地可执行运行时目录', () => {
  const cap = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'));
  const scopeDeny = cap.permissions.find(item => typeof item === 'object' && item?.identifier === 'fs:scope');
  for (const required of [
    '$APPDATA/homura-webdav-credentials.json',
    '$APPDATA/.homura-webdav-credentials.json.tmp',
    '$APPDATA/homura-gdrive-credentials.json',
    '$APPDATA/.homura-gdrive-credentials.json.tmp',
    '$APPDATA/homura-gdrive-avatar.json',
    '$APPDATA/.homura-gdrive-avatar.json.tmp',
    '$APPDATA/homura-tts-credentials.json',
    '$APPDATA/.homura-tts-credentials.json.tmp',
    '$APPDATA/homura-local-tts',
    '$APPDATA/homura-local-tts/**',
    '$APPDATA/homura-tts-cache',
    '$APPDATA/homura-tts-cache/**',
    '$APPDATA/homura-window-state.json'
  ]) {
    assert.ok(scopeDeny?.deny?.includes(required), `fs:scope deny 缺少 ${required}`);
  }
});

test('运行日志自动脱敏 TTS API Key 请求头、火山分号 Bearer 与查询参数密钥', () => {
  const raw = 'POST https://generativelanguage.googleapis.com/v1/tts?key=AIzaSecret123 x-goog-api-key: AIzaHeader456 xi-api-key: el_secret789 Authorization: Bearer;volc_tok_999 {"apiKey":"sk-abc123","accessToken":"at-xyz"}';
  const cleaned = redactSensitiveText(raw);
  for (const secret of ['AIzaSecret123', 'AIzaHeader456', 'el_secret789', 'volc_tok_999', 'sk-abc123', 'at-xyz']) {
    assert.ok(!cleaned.includes(secret), `脱敏结果不应残留密钥 ${secret}: ${cleaned}`);
  }
  assert.ok(cleaned.includes('[REDACTED]'));
});

test('stripHtmlTags 彻底剥离嵌套与未闭合 HTML 标签且不残留尖括号', () => {
  const nested = stripHtmlTags('前<<script>script>alert(1)<</script>/script>后');
  assert.ok(!/<script|<|>/.test(nested), `嵌套标签不应残留：${nested}`);
  assert.equal(nested, '前alert(1)后');

  const unclosed = stripHtmlTags('正文<img src=x onerror=1');
  assert.ok(!/<|>/.test(unclosed), `未闭合标签不应残留尖括号：${unclosed}`);
});

test('cleanSynopsis 在 DOM 与回退路径均会剔除脚本并彻底清除嵌套 HTML 标签', () => {
  const domOut = cleanSynopsis('<p>第一段<br>第二行</p><script>alert(1)</script><style>body{}</style><p>第三段</p>');
  assert.ok(!domOut.includes('alert(1)'), `DOM 模式不应保留 script 内容：${domOut}`);
  assert.ok(!domOut.includes('body{}'), `DOM 模式不应保留 style 内容：${domOut}`);
  assert.equal(domOut, '第一段\n第二行\n第三段');

  const prevDomParser = globalThis.DOMParser;
  try {
    globalThis.DOMParser = class ThrowingDomParser {
      parseFromString() {
        throw new Error('DOMParser failed');
      }
    };
    const fallbackOut = cleanSynopsis('<div>简介</div><<script>script>alert(1)<</script>/script>');
    assert.ok(!/<script|<|>/.test(fallbackOut), `回退路径不应残留标签或尖括号：${fallbackOut}`);
    assert.equal(fallbackOut, '简介alert(1)');

    globalThis.DOMParser = undefined;
    const noDomOut = cleanSynopsis('<p>无DOM</p><<script>script>x<</script>/script>');
    assert.ok(!/<script|<|>/.test(noDomOut), `无 DOMParser 路径不应残留标签或尖括号：${noDomOut}`);
    assert.equal(noDomOut, '无DOMx');
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});

test('extractExcerptFromHtml 单趟解码实体不二次反转义，且彻底过滤嵌套与未闭合脚本标签', () => {
  // DOM 路径验证
  const domEntities = extractExcerptFromHtml('<p>&amp;lt;script&amp;gt; &amp;#60; &lt;b&gt; &nbsp; 正文</p>');
  assert.equal(domEntities, '&lt;script&gt; &#60; <b> 正文');

  const domNested = extractExcerptFromHtml('<p>开篇</p><script>alert(1)</script><style>body{}</style><svg><text>svgtxt</text></svg><p>收尾</p>');
  assert.equal(domNested, '开篇 收尾');
  assert.ok(!domNested.includes('alert(1)') && !domNested.includes('svgtxt'));

  // 无 DOMParser 回退路径验证
  const prevDomParser = globalThis.DOMParser;
  try {
    globalThis.DOMParser = undefined;

    const fbEntities = extractExcerptFromHtml('<p>&amp;lt;script&amp;gt; &amp;#x3c; &amp;amp; &lt;b&gt; &nbsp; 正文</p>');
    assert.equal(fbEntities, '&lt;script&gt; &#x3c; &amp; <b> 正文');

    const fbNestedScript = extractExcerptFromHtml('<p>第一句</p><<script>script>alert(1)<</script>/script><scr<script>ipt>evil()</script><p>第二句</p>');
    assert.ok(!/<script/i.test(fbNestedScript), `不应残留 <script：${fbNestedScript}`);
    assert.ok(!fbNestedScript.includes('alert(1)'), `不应残留嵌套脚本内容：${fbNestedScript}`);
    assert.ok(!fbNestedScript.includes('evil()'), `不应残留拆分嵌套脚本内容：${fbNestedScript}`);
    assert.ok(fbNestedScript.includes('第一句') && fbNestedScript.includes('第二句'));

    const fbUnclosed = extractExcerptFromHtml('<p>正常正文</p><script>alert(999)');
    assert.equal(fbUnclosed, '正常正文');

    const fbNestedChapterDiv = extractExcerptFromHtml(
      '<div class="reader-chapter"><div class="inner"><div>标题</div></div><div class="reader-chapter-rule"></div></div><p>章节首段</p>'
    );
    assert.equal(fbNestedChapterDiv, '章节首段');
  } finally {
    globalThis.DOMParser = prevDomParser;
  }
});
