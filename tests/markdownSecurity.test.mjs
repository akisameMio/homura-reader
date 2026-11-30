import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/services/markdown.ts';

// 回归测试：Markdown 链接文本曾是未转义拼进 <a> 的 HTML 注入点（存储型 XSS）
test('链接文本中的 img onerror 会被转义', () => {
  const html = renderMarkdown('[<img src=x onerror="window.__PWNED__=1">](https://example.com)');
  assert.ok(html.includes('&lt;img'), 'img 标签应被转义');
  assert.ok(!html.includes('<img'), '不允许出现活 img 标签');
  assert.ok(html.includes('href="https://example.com"'), '合法链接本身应保留');
});

test('不安全 href 降级分支同样转义链接文本', () => {
  const html = renderMarkdown('[<svg onload="window.__PWNED__=2">](javascript:void(0))');
  assert.ok(!html.includes('<svg'), '不允许出现活 svg 标签');
  assert.ok(html.includes('&lt;svg'), 'svg 应被转义显示');
});

test('正文原始 HTML 保持转义（原有行为）', () => {
  const html = renderMarkdown('<script>window.__PWNED__=3</script>');
  assert.ok(html.includes('&lt;script&gt;'));
});

test('javascript: 链接不生成可点击 href（原有行为）', () => {
  const html = renderMarkdown('[点我](javascript:alert(1))');
  assert.ok(!html.includes('javascript:'));
});

test('普通链接与内联格式不受影响', () => {
  const html = renderMarkdown('[a *b* c](https://example.com)');
  assert.ok(html.includes('<a href="https://example.com">'));
  assert.ok(html.includes('<em>b</em>'), '链接文本内的内联强调应保留');
});

test('标题中的链接与正文链接都安全', () => {
  const md = '# 标题\n\n[<img src=x onerror=alert(1)>](https://example.com)\n\n正文';
  const html = renderMarkdown(md);
  assert.ok(!html.includes('<img'), '整篇渲染后不允许出现活 img 标签');
});

test('Markdown 围栏代码块拒绝注入任意 Tailwind 类，仅保留安全语言类名', () => {
  const md = '```js fixed inset-0 z-50 bg-white\nconsole.log(1)\n```\n\n```bad!class\nhi\n```';
  const html = renderMarkdown(md);
  assert.ok(!html.includes('fixed'), '不应保留伪造的 Tailwind 定位类');
  assert.ok(!html.includes('inset-0'), '不应保留伪造的 Tailwind 遮罩类');
  assert.ok(html.includes('class="language-js"'), '安全语言标识应保留');
  assert.ok(!html.includes('bad!class'), '非法语言标识应被过滤');
});

test('Markdown 外链图片请求会被阻止，相对路径与内嵌位图保留', () => {
  const ext = renderMarkdown('![tracker](https://evil.example/pixel.png)');
  assert.ok(!ext.includes('<img'), '外部 HTTPS 图片不应渲染为 img');
  assert.ok(!ext.includes('evil.example'), '不应残留外链图片地址');
  const rel = renderMarkdown('![local](images/01.png)');
  assert.ok(rel.includes('<img src="images/01.png"'), '相对路径图片应保留');
});
