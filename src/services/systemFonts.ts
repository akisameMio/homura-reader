/* ============================================================================
   HOMURA · 系统已安装字体枚举与缓存
   ----------------------------------------------------------------------------
   桌面 Tauri 端优先调用 Rust 命令 list_system_fonts_info 获取字体族名与
   CJK / 拉丁字形支持度；旧二进制兼容回退到 list_system_fonts；
   纯浏览器端按需回退到 Local Font Access API；Android 等不支持平台返回空数组。
   ========================================================================== */

import { isValidInstalledFontName } from './readerLayout.ts';

export interface SystemFontEntry {
  name: string;
  supportsCjk: boolean;
  supportsLatin: boolean;
}

interface LocalFontDataLike {
  family?: string;
}

type LocalFontsWindow = Window & {
  queryLocalFonts?: () => Promise<LocalFontDataLike[]>;
};

let cachedFontInfos: SystemFontEntry[] | null = null;
let pendingRequest: Promise<SystemFontEntry[]> | null = null;

export function normalizeInstalledFontInfos(raw: Iterable<unknown>): SystemFontEntry[] {
  const map = new Map<string, SystemFontEntry>();
  for (const item of raw) {
    let rawName: unknown;
    let supportsCjk = true;
    let supportsLatin = true;
    if (typeof item === 'string') {
      rawName = item;
    } else if (item && typeof item === 'object') {
      const obj = item as Record<string, unknown>;
      rawName = obj.name;
      if (typeof obj.supportsCjk === 'boolean') supportsCjk = obj.supportsCjk;
      if (typeof obj.supportsLatin === 'boolean') supportsLatin = obj.supportsLatin;
    } else {
      continue;
    }
    if (typeof rawName !== 'string') continue;
    const trimmed = rawName.trim();
    if (!isValidInstalledFontName(trimmed)) continue;
    const key = trimmed.toLocaleLowerCase();
    const existing = map.get(key);
    if (existing) {
      existing.supportsCjk = existing.supportsCjk || supportsCjk;
      existing.supportsLatin = existing.supportsLatin || supportsLatin;
    } else {
      map.set(key, { name: trimmed, supportsCjk, supportsLatin });
    }
  }
  const result = [...map.values()];
  result.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return result;
}

export function normalizeInstalledFontNames(raw: Iterable<unknown>): string[] {
  return normalizeInstalledFontInfos(raw).map(item => item.name);
}

async function fetchInstalledFontInfos(): Promise<SystemFontEntry[]> {
  if (typeof window === 'undefined') return [];
  try {
    const invoke = window.__TAURI__?.core?.invoke;
    if (typeof invoke === 'function') {
      try {
        const infos = await invoke('list_system_fonts_info');
        if (Array.isArray(infos)) return normalizeInstalledFontInfos(infos);
      } catch {
        // 兼容尚未重编新命令的旧调试二进制
      }
      const list = await invoke('list_system_fonts');
      return Array.isArray(list) ? normalizeInstalledFontInfos(list) : [];
    }
    const localFontsFn = (window as LocalFontsWindow).queryLocalFonts;
    if (typeof localFontsFn === 'function') {
      const list = await localFontsFn.call(window);
      return Array.isArray(list)
        ? normalizeInstalledFontInfos(list.map(item => item?.family))
        : [];
    }
  } catch (err) {
    console.warn('[HOMURA] 读取已安装字体失败', err);
  }
  return [];
}

export function getCachedInstalledFontInfos(): SystemFontEntry[] {
  return cachedFontInfos ?? [];
}

export function getCachedInstalledFonts(): string[] {
  return getCachedInstalledFontInfos().map(item => item.name);
}

export function loadInstalledFontInfos(): Promise<SystemFontEntry[]> {
  if (cachedFontInfos !== null && cachedFontInfos.length > 0) {
    return Promise.resolve(cachedFontInfos);
  }
  if (!pendingRequest) {
    pendingRequest = fetchInstalledFontInfos()
      .then(list => {
        if (list.length > 0) cachedFontInfos = list;
        return list;
      })
      .finally(() => {
        pendingRequest = null;
      });
  }
  return pendingRequest;
}

export function loadInstalledFonts(): Promise<string[]> {
  return loadInstalledFontInfos().then(list => list.map(item => item.name));
}

export function resetInstalledFontsCache() {
  cachedFontInfos = null;
  pendingRequest = null;
}
