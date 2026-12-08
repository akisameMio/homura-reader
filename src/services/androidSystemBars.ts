/* ============================================================================
   HOMURA · Android 系统栏外观
   ----------------------------------------------------------------------------
   同步 Android 系统栏图标、原生画布底色与冷启动底色。
   ========================================================================== */

import { isAndroidTauri } from './platform.ts';

const SET_APPEARANCE_COMMAND = 'plugin:android-system-bars|setAppearance';
let lastAppearance: AndroidAppearance | null = null;

interface AndroidAppearance {
  dark: boolean;
  backgroundColor: string;
  startupBackgroundColor: string | null;
  startupPureBlack: boolean;
}

export function applyAndroidSystemBars(appearance: AndroidAppearance) {
  if (!isAndroidTauri) return;

  const core = window.__TAURI__?.core;
  if (!core || typeof core.invoke !== 'function') return;

  if (appearance.dark === lastAppearance?.dark
    && appearance.backgroundColor === lastAppearance.backgroundColor
    && appearance.startupBackgroundColor === lastAppearance.startupBackgroundColor
    && appearance.startupPureBlack === lastAppearance.startupPureBlack) return;
  lastAppearance = appearance;

  core.invoke(SET_APPEARANCE_COMMAND, { ...appearance }).catch(err => {
    if (lastAppearance === appearance) lastAppearance = null;
    console.warn('[HOMURA] 同步 Android 系统栏外观失败', err);
  });
}
