#!/usr/bin/env node
// Tauri 生成的 AndroidManifest.xml 只声明了 INTERNET。WebView 里的
// navigator.vibrate 没有 VIBRATE 权限时不会报错，而是被静默丢弃——
// 底栏槽位震动、书架长按震动在实机上就完全没反应。
//
// gen/android 是 gitignore 的构建产物，每次 `tauri android init` 都会被
// 模板重新生成，所以权限和启动底色要在这里补。脚本幂等，找不到工程时直接跳过。
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const MANIFEST = resolve('src-tauri/gen/android/app/src/main/AndroidManifest.xml');
const PERMISSION = '<uses-permission android:name="android.permission.VIBRATE" />';
// 补齐导航栏模式、字号、DPI、布局方向变更，避免切换全面屏手势/三大金刚等配置变更时
// 同进程重建 MainActivity，进而引发 Tauri 插件旧 Activity 引用问题。
const REQUIRED_CONFIG_CHANGES = ['density', 'fontScale', 'layoutDirection', 'navigation'];

if (!existsSync(MANIFEST)) {
  console.log('[android-manifest] 未检测到 Android 工程，跳过 Manifest 补写');
  process.exit(0);
}

const source = readFileSync(MANIFEST, 'utf8');
let patched = source;
let changed = false;

if (!patched.includes('android.permission.VIBRATE')) {
  const next = patched.replace(
    /(<manifest\b[^>]*>\s*\n)/,
    `$1    ${PERMISSION}\n`
  );
  if (next === patched) {
    // 工程存在却补写失败必须让构建失败：否则会静默产出没有震动权限的 APK
    console.error('[android-manifest] 未匹配到 <manifest> 开头，VIBRATE 权限补写失败');
    process.exit(1);
  }
  patched = next;
  changed = true;
  console.log('[android-manifest] 已补写 VIBRATE 权限');
} else {
  console.log('[android-manifest] VIBRATE 权限已存在');
}

const mainActivity = /<activity\b(?=[^>]*\bandroid:name\s*=\s*(['"])(?:[\w.]*\.)?MainActivity\1)[^>]*>/;
const activityTag = patched.match(mainActivity)?.[0];
if (!activityTag) {
  console.error('[android-manifest] 找不到 MainActivity，configChanges 补写失败');
  process.exit(1);
}
const configChangesPattern = /android:configChanges\s*=\s*(['"])(.*?)\1/;
const configMatch = activityTag.match(configChangesPattern);
const existing = (configMatch?.[2] || '').split('|').map(item => item.trim()).filter(Boolean);
const missing = REQUIRED_CONFIG_CHANGES.filter(item => !existing.includes(item));
if (missing.length > 0) {
  const attribute = `android:configChanges="${[...existing, ...missing].join('|')}"`;
  const nextTag = configMatch
    ? activityTag.replace(configChangesPattern, attribute)
    : activityTag.replace(/^<activity\b/, `<activity ${attribute}`);
  patched = patched.replace(activityTag, nextTag);
  changed = true;
  console.log(`[android-manifest] 已补写 configChanges: ${missing.join('|')}`);
} else {
  console.log('[android-manifest] configChanges 已完整');
}

if (changed) {
  writeFileSync(MANIFEST, patched, 'utf8');
}

// 补齐 Google Drive OAuth 完成后的轻量回跳 Scheme，仅用于将 HOMURA 拉回前台。
const OAUTH_RETURN_FILTER = `            <intent-filter>
                <action android:name="android.intent.action.VIEW" />
                <category android:name="android.intent.category.DEFAULT" />
                <category android:name="android.intent.category.BROWSABLE" />
                <data android:scheme="com.homura.reader" android:host="oauth-done" />
            </intent-filter>`;
if (!patched.includes('android:host="oauth-done"')) {
  const withOAuth = patched.replace(
    /(\s*<\/activity>)/,
    `\n${OAUTH_RETURN_FILTER}$1`
  );
  if (withOAuth === patched) {
    console.error('[android-manifest] 未匹配到 </activity>，OAuth 回跳 Scheme 补写失败');
    process.exit(1);
  }
  patched = withOAuth;
  changed = true;
  writeFileSync(MANIFEST, patched, 'utf8');
  console.log('[android-manifest] 已补写 OAuth 回跳 Scheme');
} else {
  console.log('[android-manifest] OAuth 回跳 Scheme 已存在');
}

for (const folder of ['values', 'values-night']) {
  const path = resolve('src-tauri/gen/android/app/src/main/res', folder, 'themes.xml');
  const source = readFileSync(path, 'utf8');
  const theme = /(<style\b[^>]*\bname="Theme\.homura_reader"[^>]*>)([\s\S]*?)(<\/style>)/;
  if (!theme.test(source)) throw new Error(`[android-theme] 找不到 ${folder} 的应用主题`);
  const background = '<item name="android:windowBackground">@color/homura_window_canvas</item>';
  const currentBackground = /<item\b[^>]*\bname="android:windowBackground"[^>]*>[\s\S]*?<\/item>/;
  const patched = source.replace(theme, (_match, start, body, end) => (
    start + (currentBackground.test(body) ? body.replace(currentBackground, background) : `\n        ${background}${body}`) + end
  ));
  if (patched !== source) writeFileSync(path, patched, 'utf8');
}
