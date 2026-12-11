/* ============================================================================
   HOMURA · 平台能力探测
   ----------------------------------------------------------------------------
   导入与本地存档依赖若干浏览器能力，桌面与移动端差异很大：
   - File System Access API：桌面 Chromium / Tauri(WebView2) 可用，iOS Safari、
     Android Chrome 均不可用。
   - 文件夹选择：桌面 Chromium 走 showDirectoryPicker 或目录输入框，
     Android Tauri 走系统目录选择器。
   - 拖拽导入：只有精确指针（鼠标/触控板）才有意义，触屏设备忽略。
   - OPFS：大文件原样落盘，避免 IndexedDB Blob 爆配额。
   ========================================================================== */

import { canUseNativeBridge } from './nativeRuntime.ts';

const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';

// iPadOS 13+ 默认伪装成 Macintosh 的桌面 UA，用触点数量补齐识别
export const isIOS = /iPad|iPhone|iPod/.test(ua)
  || (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);

// 部分 Android 平板与 HarmonyOS WebView 可能上报类桌面 Linux UA，
// 在 Tauri 容器内结合触控点数识别，避免整套 Android 返回拦截与原生存档桥失效。
export const isAndroid = /Android|HarmonyOS|OpenHarmony/i.test(ua)
  || (
    canUseNativeBridge()
    && !isIOS
    && !/Macintosh|Windows/i.test(ua)
    && /Linux/i.test(ua)
    && typeof navigator !== 'undefined'
    && (navigator.maxTouchPoints || 0) > 0
  );

export const isAndroidTauri = isAndroid && canUseNativeBridge();

export const isMacOSTauri = /Macintosh/i.test(ua) && !isIOS && canUseNativeBridge();

export const isMacWebKit = /Macintosh|Mac OS X/i.test(ua)
  && !isIOS
  && /AppleWebKit/i.test(ua)
  && !/Chrome|Chromium|Edg|OPR|Firefox/i.test(ua);

// Tauri 的 WebView2 与桌面浏览器都会把 Windows 写进平台信息，
// 浏览器调试环境（macOS / Linux）不会误判。
export const isWindows = typeof navigator !== 'undefined'
  && (/^Win/i.test(navigator.platform || '') || /Windows/i.test(ua));

export const isWindowsTauri = isWindows && canUseNativeBridge();

// Android WebView 会偷偷暴露 showOpenFilePicker，但存下来的 content:// 句柄
// 跨进程重启后没有持久读取权限，因此移动端强制走 Blob 文件输入。
export const hasFileSystemAccess = !isAndroid && typeof window !== 'undefined'
  && typeof window.showOpenFilePicker === 'function';

export const hasDirectoryPicker = typeof window !== 'undefined'
  && typeof window.showDirectoryPicker === 'function';

export const supportsDirectoryInput = typeof document !== 'undefined'
  && 'webkitdirectory' in document.createElement('input');

// Android WebView 的目录 input 无法选目录，由 Tauri 插件启动系统目录选择器。
export const canPickFolder = isAndroid
  ? canUseNativeBridge()
  : hasDirectoryPicker || supportsDirectoryInput;

// 拖拽只在精确指针设备上开启，触屏下拉文件没有实际入口
export const canDragImport = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(hover: hover) and (pointer: fine)').matches
  : true;

export const canUseOPFS = typeof navigator !== 'undefined'
  && !!navigator.storage
  && typeof navigator.storage.getDirectory === 'function';

// iOS 不接受未知扩展名的 accept 过滤，会直接置灰文件；这里干脆不做扩展名限制
export const fileAccept = isIOS ? '' : '.epub,.pdf,.mobi,.prc,.azw,.azw3,.kf8,.chm,.cbz,.zip,.txt,.md,image/*';

export function formatBytes(bytes: number) {
  if (!bytes || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx++;
  }
  const digits = value >= 100 || idx === 0 ? 0 : 1;
  return `${value.toFixed(digits)} ${units[idx]}`;
}
