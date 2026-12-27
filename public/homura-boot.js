// HOMURA · 启动引导（首帧前同步执行）
// 抽成外部文件而不是内联 <script>：CSP 的 script-src 不含 'unsafe-inline'，
// 内联脚本会被拦死，导致启动白闪与主题恢复失效。放在 head 里以普通脚本同步加载，
// 执行时机与原内联写法一致。

// Android 系统启动页退出后，用同尺寸静态图标无缝接棒到 WebView
if (/Android|HarmonyOS|OpenHarmony/i.test(navigator.userAgent)) {
  if (location.hostname === 'tauri.localhost' || window.__TAURI_INTERNALS__) {
    document.documentElement.setAttribute('data-android-webview', '');
  }
  if (location.hostname === 'tauri.localhost') {
    document.documentElement.classList.add('homura-native-splash');
  }
}
window.__HOMURA_SPLASH_STARTED_AT__ = performance.now();
document.documentElement.classList.add('homura-splashing');

// 在首帧渲染前同步恢复主题色与阅读模式，避免启动时从亮色闪到夜间模式
(function () {
  try {
    var canvases = {
      red: { light: '#FFF6F5', dark: '#121010' },
      pink: { light: '#FFF6F7', dark: '#121011' },
      purple: { light: '#FEF5FF', dark: '#111012' },
      'deep-purple': { light: '#F9F7FF', dark: '#111112' },
      indigo: { light: '#F6F8FF', dark: '#101112' },
      blue: { light: '#F4F9FF', dark: '#101112' },
      'light-blue': { light: '#F2FAFF', dark: '#101112' },
      cyan: { light: '#EEFBFE', dark: '#0F1112' },
      teal: { light: '#EEFCF9', dark: '#0F1111' },
      green: { light: '#F2FCF2', dark: '#101110' },
      'light-green': { light: '#F5FBF0', dark: '#101110' },
      lime: { light: '#F8FAEE', dark: '#11110F' },
      yellow: { light: '#FAF9ED', dark: '#11110F' },
      amber: { light: '#FEF8EC', dark: '#11110F' },
      orange: { light: '#FFF7EF', dark: '#12110F' },
      'deep-orange': { light: '#FFF6F4', dark: '#121010' },
      brown: { light: '#FDF7F5', dark: '#121010' },
      grey: { light: '#F9F8F8', dark: '#111111' },
      'blue-grey': { light: '#F5F9FB', dark: '#101111' }
    };
    var legacyThemes = { orchid: 'deep-purple', violet: 'indigo', sakura: 'pink', mint: 'teal', olive: 'lime' };
    var savedTheme = localStorage.getItem('homura_theme_color');
    var theme = (savedTheme && legacyThemes[savedTheme]) || savedTheme || 'deep-purple';
    if (!canvases[theme]) theme = 'deep-purple';
    document.documentElement.setAttribute('data-theme', theme);
    var savedMode = localStorage.getItem('homura_surface_mode');
    var mode = savedMode === 'dark' ? 'dark' : 'light';
    if (savedMode === 'auto') {
      mode = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
        ? 'dark'
        : 'light';
    }
    document.documentElement.setAttribute('data-mode', mode);
    var pureBlack = localStorage.getItem('homura_pure_black') === 'true';
    document.documentElement.setAttribute('data-black', pureBlack ? 'pure' : 'standard');
    document.documentElement.classList.toggle('dark', mode === 'dark');
    // 移动端浏览器地址栏与启动层跟随当前主题底色，避免冷启动接缝
    var canvas = mode === 'dark' && pureBlack ? '#000000' : canvases[theme][mode];
    var meta = document.getElementById('homuraThemeColor');
    if (meta) meta.setAttribute('content', canvas);
    document.documentElement.style.setProperty('--homura-splash-bg', canvas);
  } catch (e) {}
})();
