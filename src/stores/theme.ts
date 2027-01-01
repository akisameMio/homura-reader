/* ============================================================================
   HOMURA · 主题 Store
   ----------------------------------------------------------------------------
   主题色 / 阅读表面 / 翻页过渡效果。
   高亮态不再手动改 DOM，由组件根据 store 状态做 :class / :style 绑定。
   ========================================================================== */

import { defineStore } from 'pinia';
import { computed, nextTick, onScopeDispose, ref } from 'vue';
import { applyAndroidSystemBars } from '../services/androidSystemBars.ts';
import { isAndroidTauri } from '../services/platform.ts';
import {
  BACKGROUND_KEY, acquireBackground, compressBackground, deleteBackground, normalizeBackground, readBackgrounds, saveBackground,
  type BackgroundConfig, type BackgroundTarget
} from '../services/backgroundStorage.ts';
import { createMutationQueue } from '../services/mutationQueue.ts';

// 原生窗口 / 浏览器地址栏底色，与 tokens.css 的 19 套主题 --md-canvas-* 保持一致
const SURFACE_CANVAS = { light: '#F2F1F5', dark: '#111112', black: '#000000' };
export const THEME_SURFACE_CANVAS: Readonly<Record<string, Readonly<{ light: string; dark: string }>>> = Object.freeze({
  red: Object.freeze({ light: '#F6F1F0', dark: '#121010' }),
  pink: Object.freeze({ light: '#F6F0F1', dark: '#121011' }),
  purple: Object.freeze({ light: '#F4F0F4', dark: '#111012' }),
  'deep-purple': Object.freeze({ light: '#F2F1F5', dark: '#111112' }),
  indigo: Object.freeze({ light: '#F0F2F6', dark: '#101112' }),
  blue: Object.freeze({ light: '#EFF2F6', dark: '#101112' }),
  'light-blue': Object.freeze({ light: '#EFF2F5', dark: '#101112' }),
  cyan: Object.freeze({ light: '#EEF3F4', dark: '#0F1112' }),
  teal: Object.freeze({ light: '#EEF3F2', dark: '#0F1111' }),
  green: Object.freeze({ light: '#F0F3EF', dark: '#101110' }),
  'light-green': Object.freeze({ light: '#F0F3EF', dark: '#101110' }),
  lime: Object.freeze({ light: '#F2F2EE', dark: '#11110F' }),
  yellow: Object.freeze({ light: '#F2F2EE', dark: '#11110F' }),
  amber: Object.freeze({ light: '#F4F2EE', dark: '#11110F' }),
  orange: Object.freeze({ light: '#F5F1EE', dark: '#12110F' }),
  'deep-orange': Object.freeze({ light: '#F6F1EF', dark: '#121010' }),
  brown: Object.freeze({ light: '#F5F1F0', dark: '#121010' }),
  grey: Object.freeze({ light: '#F2F2F1', dark: '#111111' }),
  'blue-grey': Object.freeze({ light: '#F0F2F4', dark: '#101111' })
});
const PURE_BLACK_KEY = 'homura_pure_black';
const SURFACE_MATERIAL_KEY = 'homura_surface_material';
const GLASS_CONFIG_KEY = 'homura_glass_config';
const SURFACE_MATERIAL_ORDER = ['solid', 'frosted'] as const;
export type SurfaceMaterial = (typeof SURFACE_MATERIAL_ORDER)[number];
export const SURFACE_MATERIAL_OPTIONS = Object.freeze([
  { value: 'solid' as SurfaceMaterial, label: '经典实色', note: '纯粹纸面与层级' },
  { value: 'frosted' as SurfaceMaterial, label: '磨砂玻璃', note: '通透毛玻璃与莫奈流光底纹' }
]);
const GLASS_TINT_ORDER = ['neutral', 'monet'] as const;
export type GlassTint = (typeof GLASS_TINT_ORDER)[number];
export const GLASS_TINT_OPTIONS = Object.freeze([
  { value: 'neutral' as GlassTint, label: '中性原色' },
  { value: 'monet' as GlassTint, label: '莫奈润色' }
]);
export interface GlassConfig {
  translucency: number;
  blur: number;
  saturation: number;
  tint: GlassTint;
}
export const DEFAULT_GLASS_CONFIG: Readonly<GlassConfig> = Object.freeze({
  translucency: 50,
  blur: 20,
  saturation: 150,
  tint: 'neutral'
});
const MOBILE_NAV_STYLE_KEY = 'homura_mobile_nav_style';
const MOBILE_NAV_STYLE_ORDER = ['floating', 'docked'] as const;
export type MobileNavStyle = (typeof MOBILE_NAV_STYLE_ORDER)[number];
export const MOBILE_NAV_STYLE_OPTIONS = Object.freeze([
  { value: 'floating' as MobileNavStyle, label: '悬浮胶囊' },
  { value: 'docked' as MobileNavStyle, label: '标准底栏' }
]);
const SURFACE_MODE_ORDER = ['light', 'dark', 'auto'];
const READER_SURFACE_MODE_ORDER = ['parchment', 'green', 'blue', 'settings'];
const LEGACY_SURFACE_MODES: Record<string, string> = { warm: 'light' };
const DEFAULT_THEME_COLOR = 'deep-purple';
const LEGACY_THEME_COLORS: Record<string, string> = {
  orchid: 'deep-purple',
  violet: 'indigo',
  sakura: 'pink',
  mint: 'teal',
  olive: 'lime'
};
type SurfaceMode = 'light' | 'dark' | 'auto';
type EffectiveSurfaceMode = 'light' | 'dark';
type ReaderSurfaceMode = 'parchment' | 'green' | 'blue' | 'settings';
type SurfaceOrigin = { x: number; y: number; element?: HTMLElement } | null;

interface DesktopWindowChrome {
  theme?: () => Promise<EffectiveSurfaceMode | null>;
  setTheme?: (theme: EffectiveSurfaceMode | null) => Promise<void>;
  setBackgroundColor?: (color: string) => Promise<void>;
  onThemeChanged?: (handler: (event: { payload: EffectiveSurfaceMode }) => void) => Promise<() => void>;
}
const READER_PAPER_TOKENS = {
  parchment: '--md-parchment-paper',
  green: '--md-reader-green-paper',
  blue: '--md-reader-blue-paper'
};
export const THEME_OPTIONS = Object.freeze([
  { name: 'red', title: '红色', tones: ['#FFD6D0', '#FFAB9F', '#F44336'] },
  { name: 'pink', title: '粉红', tones: ['#FFD5DA', '#FFA8B5', '#E91E63'] },
  { name: 'purple', title: '紫色', tones: ['#F8D2FF', '#E9A9F5', '#9C27B0'] },
  { name: 'deep-purple', title: '深紫 (默认)', tones: ['#E3DCFF', '#C8B7FF', '#673AB7'] },
  { name: 'indigo', title: '靛蓝', tones: ['#D7E0FF', '#AFC1FF', '#3F51B5'] },
  { name: 'blue', title: '蓝色', tones: ['#CBE5FF', '#94CAFF', '#2196F3'] },
  { name: 'light-blue', title: '浅蓝', tones: ['#C4E7FF', '#84CEFF', '#03A9F4'] },
  { name: 'cyan', title: '青色', tones: ['#AEEEFA', '#7ED4E4', '#00BCD4'] },
  { name: 'teal', title: '蓝绿', tones: ['#B0F0E6', '#81D7CA', '#009688'] },
  { name: 'green', title: '绿色', tones: ['#C4EFC2', '#99D798', '#4CAF50'] },
  { name: 'light-green', title: '浅绿', tones: ['#D0ECB8', '#ACD388', '#8BC34A'] },
  { name: 'lime', title: '青柠', tones: ['#DFE8AF', '#C2CD71', '#CDDC39'] },
  { name: 'yellow', title: '黄色', tones: ['#EAE4AA', '#D3C766', '#FFEB3B'] },
  { name: 'amber', title: '琥珀', tones: ['#F8DEA8', '#E6BE69', '#FFC107'] },
  { name: 'orange', title: '橙色', tones: ['#FFD9B8', '#F9B471', '#FF9800'] },
  { name: 'deep-orange', title: '深橙', tones: ['#FFD7CC', '#FFAC95', '#FF5722'] },
  { name: 'brown', title: '棕色', tones: ['#F5DBD2', '#DDBCB0', '#795548'] },
  { name: 'grey', title: '灰色', tones: ['#E2E1DF', '#C5C4C2', '#9E9E9E'] },
  { name: 'blue-grey', title: '蓝灰', tones: ['#D2E5EE', '#B0C8D4', '#607D8B'] }
]);
const THEME_COLOR_SET = new Set(THEME_OPTIONS.map(option => option.name));

export function normalizeThemeColor(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_THEME_COLOR;
  const normalized = LEGACY_THEME_COLORS[value] || value;
  return THEME_COLOR_SET.has(normalized) ? normalized : DEFAULT_THEME_COLOR;
}
export const SURFACE_MODE_OPTIONS = Object.freeze([
  { value: 'light', label: '白昼', note: '清透纸白', title: '白昼清爽模式', icon: 'light_mode' },
  { value: 'dark', label: '夜间', note: '深褐低光', title: '夜间深邃模式', icon: 'dark_mode' },
  { value: 'auto', label: '跟随系统设置', note: '随系统切换', title: '跟随系统深浅色', icon: 'desktop_windows' }
]);
export const READER_SURFACE_MODE_OPTIONS = Object.freeze([
  { value: 'parchment', label: '羊皮纸', note: '暖调低蓝', title: '羊皮纸阅读模式', icon: 'auto_stories', theme: 'amber' },
  { value: 'green', label: '护眼绿', note: '柔绿降噪', title: '护眼绿阅读模式', icon: 'light_mode', theme: 'green' },
  { value: 'blue', label: '冰川蓝', note: '清透微凉', title: '冰川蓝阅读模式', icon: 'light_mode', theme: 'blue' },
  { value: 'settings', label: '跟随设置外观', note: '沿用全局表面', title: '跟随设置外观', icon: 'update' }
]);
const SURFACE_REVEAL_DURATION = 720;
// 滚动由每本书的排版方向持有；这里保留上一次分页效果，切回时继续使用。
const TRANSITION_ORDER = ['slide', 'curl', 'fade', 'push'];
export const TRANSITION_OPTIONS = Object.freeze([
  { value: 'slide', label: '滑动', icon: 'chevron_right' },
  { value: 'push', label: '平移', icon: 'swap_horiz' },
  { value: 'fade', label: '淡入', icon: 'radio_button_unchecked' },
  { value: 'curl', label: '卷页', icon: 'auto_stories' },
  { value: 'scroll', label: '条漫', icon: 'expand_more' }
]);
export const TRANSITION_LABELS = Object.fromEntries(
  TRANSITION_OPTIONS.map(option => [option.value, option.label])
);

function readTransitionStyle() {
  try {
    const saved = localStorage.getItem('homura_transition_style');
    return saved !== null && TRANSITION_ORDER.includes(saved) ? saved : 'slide';
  } catch (err) {
    return 'slide';
  }
}

function readReaderSurfaceMode(): ReaderSurfaceMode {
  try {
    const saved = localStorage.getItem('homura_reader_surface_mode');
    return saved !== null && READER_SURFACE_MODE_ORDER.includes(saved)
      ? saved as ReaderSurfaceMode
      : 'parchment';
  } catch (err) {
    return 'parchment';
  }
}

function readPureBlackMode() {
  try { return localStorage.getItem(PURE_BLACK_KEY) === 'true'; } catch (err) { return false; }
}

function readMobileNavStyle(): MobileNavStyle {
  try {
    const saved = localStorage.getItem(MOBILE_NAV_STYLE_KEY);
    return saved !== null && (MOBILE_NAV_STYLE_ORDER as readonly string[]).includes(saved)
      ? saved as MobileNavStyle
      : 'floating';
  } catch (err) {
    return 'floating';
  }
}

function clampGlassNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function normalizeGlassConfig(raw: unknown): GlassConfig {
  const obj = raw && typeof raw === 'object' ? raw as Partial<GlassConfig> : {};
  const tint = typeof obj.tint === 'string' && (GLASS_TINT_ORDER as readonly string[]).includes(obj.tint)
    ? obj.tint as GlassTint
    : DEFAULT_GLASS_CONFIG.tint;
  return {
    translucency: clampGlassNumber(obj.translucency, 0, 100, DEFAULT_GLASS_CONFIG.translucency),
    blur: clampGlassNumber(obj.blur, 0, 36, DEFAULT_GLASS_CONFIG.blur),
    saturation: clampGlassNumber(obj.saturation, 100, 220, DEFAULT_GLASS_CONFIG.saturation),
    tint
  };
}

function readSurfaceMaterial(hasActiveBackground: boolean): SurfaceMaterial {
  try {
    const saved = localStorage.getItem(SURFACE_MATERIAL_KEY);
    if (saved !== null && (SURFACE_MATERIAL_ORDER as readonly string[]).includes(saved)) {
      return saved as SurfaceMaterial;
    }
  } catch (err) {}
  return hasActiveBackground ? 'frosted' : 'solid';
}

function readGlassConfig(): GlassConfig {
  try {
    const saved = localStorage.getItem(GLASS_CONFIG_KEY);
    if (saved) return normalizeGlassConfig(JSON.parse(saved));
  } catch (err) {}
  return { ...DEFAULT_GLASS_CONFIG };
}

function readThemeColor(): string {
  try {
    return normalizeThemeColor(localStorage.getItem('homura_theme_color'));
  } catch (err) {
    return DEFAULT_THEME_COLOR;
  }
}

function surfaceCanvas(modeName: EffectiveSurfaceMode, pureBlack: boolean, themeName: string) {
  if (modeName === 'dark' && pureBlack) return SURFACE_CANVAS.black;
  const entry = THEME_SURFACE_CANVAS[normalizeThemeColor(themeName)];
  return entry ? entry[modeName] : SURFACE_CANVAS[modeName];
}

function normalizeSurfaceMode(value: unknown): SurfaceMode {
  if (typeof value !== 'string') return 'light';
  const normalized = LEGACY_SURFACE_MODES[value] || value;
  return SURFACE_MODE_ORDER.includes(normalized) ? normalized as SurfaceMode : 'light';
}

function normalizeReaderSurfaceMode(value: unknown): ReaderSurfaceMode {
  return typeof value === 'string' && READER_SURFACE_MODE_ORDER.includes(value)
    ? value as ReaderSurfaceMode
    : 'parchment';
}

function systemPrefersDark() {
  return typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

function getDesktopWindow(): DesktopWindowChrome | null {
  if (isAndroidTauri) return null;
  const tauriWindow = window.__TAURI__ && window.__TAURI__.window;
  if (!tauriWindow || typeof tauriWindow.getCurrentWindow !== 'function') return null;
  return tauriWindow.getCurrentWindow() as DesktopWindowChrome;
}

export const useThemeStore = defineStore('theme', () => {
  const saved = readBackgrounds();
  const homeBackground = ref(saved.home);
  const readerBackground = ref(saved.reader);
  const backgroundQueue = createMutationQueue();
  const backgroundBusy = ref(false);

  function applyBackgrounds(config: ReturnType<typeof readBackgrounds>) {
    homeBackground.value = config.home;
    readerBackground.value = config.reader;
  }

  function onBackgroundStorage(event: StorageEvent) {
    if (event.key === BACKGROUND_KEY || event.key === null) applyBackgrounds(readBackgrounds());
    if (event.key === SURFACE_MATERIAL_KEY || event.key === GLASS_CONFIG_KEY || event.key === null) {
      const hasBg = Boolean((homeBackground.value.assetId && homeBackground.value.enabled) || (readerBackground.value.assetId && readerBackground.value.enabled));
      surfaceMaterial.value = readSurfaceMaterial(hasBg);
      glassConfig.value = readGlassConfig();
      syncSurfaceMaterialDom();
    }
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onBackgroundStorage);
    onScopeDispose(() => window.removeEventListener('storage', onBackgroundStorage));
  }

  function commitBackground(target: BackgroundTarget, patch: Partial<BackgroundConfig>) {
    // 编码期间其他标签页可能已换图或清空。只合并当前操作，回收本次实际替换的修订。
    const latest = readBackgrounds();
    const oldId = latest[target].assetId;
    latest[target] = normalizeBackground(target, { ...latest[target], ...patch });
    localStorage.setItem(BACKGROUND_KEY, JSON.stringify(latest));
    applyBackgrounds(latest);
    return oldId;
  }

  function updateBackground(target: BackgroundTarget, patch: Partial<Omit<BackgroundConfig, 'assetId'>>) {
    try {
      commitBackground(target, patch);
    } catch (error) {
      console.warn('[HOMURA] 背景设置保存失败', error);
    }
  }

  function replaceBackground(target: BackgroundTarget, file: File | null) {
    return backgroundQueue(async () => {
      backgroundBusy.value = true;
      try {
        let oldId: string | null;
        const assetId = file ? await saveBackground(await compressBackground(file)) : null;
        const pending = assetId ? acquireBackground(assetId) : null;
        try {
          // 确认实际读取通道可以解码后再切换修订，避免写入成功却丢失旧背景。
          if (pending) await pending.ready;
          oldId = commitBackground(target, { assetId, enabled: !!assetId });
        } catch (error) {
          if (assetId) await deleteBackground(assetId);
          throw error;
        } finally {
          if (pending) void nextTick(pending.release);
        }
        if (oldId && oldId !== homeBackground.value.assetId && oldId !== readerBackground.value.assetId) {
          await deleteBackground(oldId).catch(error => console.warn('[HOMURA] 旧背景清理失败', error));
        }
      } finally {
        backgroundBusy.value = false;
      }
    });
  }

  const themeColor = ref(readThemeColor());
  const surfaceMode = ref<SurfaceMode>('light');
  const readerSurfaceMode = ref<ReaderSurfaceMode>(readReaderSurfaceMode());
  const pureBlackMode = ref(readPureBlackMode());
  const hasInitialActiveBackground = Boolean(
    (saved.home.assetId && saved.home.enabled) || (saved.reader.assetId && saved.reader.enabled)
  );
  const surfaceMaterial = ref<SurfaceMaterial>(readSurfaceMaterial(hasInitialActiveBackground));
  const glassConfig = ref<GlassConfig>(readGlassConfig());
  const mobileNavStyle = ref<MobileNavStyle>(readMobileNavStyle());

  function syncSurfaceMaterialDom() {
    if (typeof document === 'undefined') return;
    const html = document.documentElement;
    html.setAttribute('data-surface-material', surfaceMaterial.value);
    html.setAttribute('data-glass-tint', glassConfig.value.tint);
    html.style.setProperty('--md-glass-level', String(glassConfig.value.translucency));
    html.style.setProperty('--md-glass-blur-px', `${glassConfig.value.blur}px`);
    html.style.setProperty('--md-glass-sheet-blur-px', `${Math.min(40, glassConfig.value.blur + 4)}px`);
    html.style.setProperty('--md-glass-saturate', `${glassConfig.value.saturation}%`);
  }
  syncSurfaceMaterialDom();
  const systemDark = ref(systemPrefersDark());
  const transitionStyle = ref(readTransitionStyle());
  const effectiveSurfaceMode = computed<EffectiveSurfaceMode>(() => (
    surfaceMode.value === 'auto' ? (systemDark.value ? 'dark' : 'light') : surfaceMode.value
  ));
  let surfaceModeToken = 0;
  let surfaceRevealFrame = 0;
  let surfaceRevealEl: HTMLDivElement | null = null;
  let scopeDisposed = false;
  // 桌面端通过 win.setTheme('light' | 'dark') 锁定外观时，WebView 的 prefers-color-scheme
  // 会被该值覆盖；解除锁定（传 null）后需向原生窗口回查当前系统主题，避免切回跟随系统后不生效。
  let pinnedWindowTheme: EffectiveSurfaceMode | null = null;
  let chromeSyncSeq = 0;
  let pendingAutoTransition: { token: number; silent: boolean; origin: SurfaceOrigin } | null = null;
  // 加载页与阅读器会短暂重叠，分别登记可见性，避免其中一层退场时提前恢复书架配色。
  let readerActive = false;
  let readerLoadingActive = false;
  let readerImagePreviewActive = false;

  onScopeDispose(() => {
    scopeDisposed = true;
    if (surfaceRevealFrame) cancelAnimationFrame(surfaceRevealFrame);
    surfaceRevealFrame = 0;
    surfaceRevealEl?.remove();
    surfaceRevealEl = null;
  });

  function consumePendingAutoTransition() {
    if (!pendingAutoTransition || pendingAutoTransition.token !== surfaceModeToken) {
      pendingAutoTransition = null;
      return null;
    }
    const pending = pendingAutoTransition;
    pendingAutoTransition = null;
    return pending;
  }

  async function resolveNativeSystemDark(win: DesktopWindowChrome): Promise<boolean> {
    if (typeof win.theme === 'function') {
      try {
        const resolved = await win.theme();
        if (resolved === 'dark') return true;
        if (resolved === 'light') return false;
      } catch {}
    }
    return systemPrefersDark();
  }

  function applySystemDark(nextDark: boolean, silent = true, origin: SurfaceOrigin = null) {
    const effectiveTarget: EffectiveSurfaceMode = nextDark ? 'dark' : 'light';
    const currentDomMode = typeof document !== 'undefined'
      ? document.documentElement.getAttribute('data-mode')
      : null;
    if (systemDark.value === nextDark && (surfaceMode.value !== 'auto' || currentDomMode === effectiveTarget)) {
      return;
    }
    systemDark.value = nextDark;
    if (surfaceMode.value === 'auto') {
      applySurfaceMode('auto', silent, origin);
    }
  }

  function syncSurfaceChrome() {
    const paper = (readerActive || readerLoadingActive) && readerSurfaceMode.value !== 'settings' ? readerSurfaceMode.value : null;
    const mode = readerImagePreviewActive ? 'dark' : paper ? 'light' : effectiveSurfaceMode.value;
    const globalCanvas = surfaceCanvas(effectiveSurfaceMode.value, pureBlackMode.value, themeColor.value);
    const followsSystem = surfaceMode.value === 'auto';
    // 跟随系统且未被独立阅读纸面或看图遮罩临时覆写时，传 null 解除桌面窗口主题锁定，
    // 否则系统深浅色切换及切回「跟随系统」均会被之前的显式主题锁死。
    const desktopTheme: EffectiveSurfaceMode | null = (followsSystem && !paper && !readerImagePreviewActive)
      ? null
      : mode;
    // 直接读取纸面 token，标题栏与画布共用颜色；浅色纸面始终使用深色标题和系统图标。
    let canvas = globalCanvas;
    if (readerImagePreviewActive) {
      canvas = getComputedStyle(document.documentElement).getPropertyValue('--md-shadow-color').trim() || SURFACE_CANVAS.black;
    } else if (paper) {
      canvas = getComputedStyle(document.documentElement).getPropertyValue(READER_PAPER_TOKENS[paper]).trim() || SURFACE_CANVAS.light;
    }
    document.getElementById('homuraThemeColor')?.setAttribute('content', canvas);
    if (isAndroidTauri) {
      applyAndroidSystemBars({
        dark: mode === 'dark',
        backgroundColor: canvas,
        startupBackgroundColor: followsSystem ? null : globalCanvas,
        startupPureBlack: followsSystem && pureBlackMode.value
      });
      return;
    }

    const win = getDesktopWindow();
    if (!win) return;
    pinnedWindowTheme = desktopTheme;
    const seq = ++chromeSyncSeq;
    if (win.setTheme) {
      Promise.resolve(win.setTheme(desktopTheme))
        .then(async () => {
          if (desktopTheme !== null || seq !== chromeSyncSeq || scopeDisposed) return;
          if (surfaceMode.value !== 'auto' || pinnedWindowTheme !== null) return;
          const nextDark = await resolveNativeSystemDark(win);
          if (seq !== chromeSyncSeq || scopeDisposed) return;
          if (surfaceMode.value !== 'auto' || pinnedWindowTheme !== null) return;
          const pending = consumePendingAutoTransition();
          applySystemDark(nextDark, pending ? pending.silent : true, pending ? pending.origin : null);
        })
        .catch(() => {});
    }
    if (win.setBackgroundColor) {
      Promise.resolve(win.setBackgroundColor(canvas)).catch(() => {});
    }
  }

  function setReaderActive(active: boolean) {
    if (readerActive === active) return;
    readerActive = active;
    syncSurfaceChrome();
  }

  function setReaderLoadingActive(active: boolean) {
    if (readerLoadingActive === active) return;
    readerLoadingActive = active;
    syncSurfaceChrome();
  }

  function setReaderImagePreviewActive(active: boolean) {
    if (readerImagePreviewActive === active) return;
    readerImagePreviewActive = active;
    syncSurfaceChrome();
  }

  function setThemeColor(colorName: string) {
    const nextTheme = normalizeThemeColor(colorName);
    themeColor.value = nextTheme;
    document.documentElement.setAttribute('data-theme', nextTheme);
    try { localStorage.setItem('homura_theme_color', nextTheme); } catch (e) {}
    syncSurfaceChrome();
  }

  function applySurfaceMode(nextMode: SurfaceMode, silent = false, origin: SurfaceOrigin = null) {
    const effectiveMode: EffectiveSurfaceMode = nextMode === 'auto'
      ? (systemDark.value ? 'dark' : 'light')
      : nextMode;
    surfaceMode.value = nextMode;
    const html = document.documentElement;
    const token = ++surfaceModeToken;
    const currentMode = html.getAttribute('data-mode');
    const nextBlack = pureBlackMode.value ? 'pure' : 'standard';
    const currentBlack = html.getAttribute('data-black') || 'standard';

    const applyMode = () => {
      // 关闭过渡并强制回流，避免页面颜色渐变而标题栏瞬间换色造成的不同步
      html.classList.add('surface-switching');
      void html.offsetWidth;
      html.setAttribute('data-mode', effectiveMode);
      html.setAttribute('data-black', nextBlack);
      if (effectiveMode === 'dark') {
        html.classList.add('dark');
      } else {
        html.classList.remove('dark');
      }
      // 系统标题栏、状态栏和地址栏在动画开始时同步到当前实际显示的表面。
      syncSurfaceChrome();
      try { localStorage.setItem('homura_surface_mode', nextMode); } catch (e) {}
    };

    const finish = () => {
      if (token !== surfaceModeToken) return;
      if (surfaceRevealFrame) cancelAnimationFrame(surfaceRevealFrame);
      surfaceRevealFrame = 0;
      if (surfaceRevealEl) surfaceRevealEl.remove();
      surfaceRevealEl = null;
      html.classList.remove('surface-switching');
    };

    const finishNextFrame = () => {
      requestAnimationFrame(() => requestAnimationFrame(finish));
    };

    // 启动恢复、自动模式跟随系统或目标颜色没变时，直接落色不做展开动画
    if (silent || (currentMode === effectiveMode && (effectiveMode !== 'dark' || currentBlack === nextBlack))) {
      applyMode();
      finishNextFrame();
      return;
    }

    const reducedMotion = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      applyMode();
      finishNextFrame();
      return;
    }

    // 旧表面色盖住新配色，再从点击位置打开圆形透明孔，形成新配色展开效果
    const oldCanvas = getComputedStyle(document.body).backgroundColor;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const centerX = origin && Number.isFinite(origin.x) ? origin.x : viewportWidth / 2;
    const centerY = origin && Number.isFinite(origin.y) ? origin.y : viewportHeight / 2;
    const maxRadius = Math.hypot(
      Math.max(centerX, viewportWidth - centerX),
      Math.max(centerY, viewportHeight - centerY)
    ) + 2;

    if (surfaceRevealFrame) cancelAnimationFrame(surfaceRevealFrame);
    if (surfaceRevealEl) surfaceRevealEl.remove();

    const reveal = document.createElement('div');
    reveal.className = 'surface-reveal';
    reveal.style.backgroundColor = oldCanvas;
    surfaceRevealEl = reveal;

    const renderCircle = (radius: number) => {
      const mask = `radial-gradient(circle at ${centerX}px ${centerY}px, transparent ${radius}px, var(--md-on-surface) ${radius + 1}px)`;
      reveal.style.webkitMaskImage = mask;
      reveal.style.maskImage = mask;
    };

    renderCircle(0);
    // 原生模态面板位于顶层，遮罩要进入同一层才能覆盖面板和书架。
    const dialog = origin?.element?.closest<HTMLDialogElement>('dialog.md-mobile-sheet-dialog[open]');
    (dialog ?? document.body).appendChild(reveal);
    applyMode();

    const startedAt = performance.now();
    const animate = (now: number) => {
      if (token !== surfaceModeToken) return;
      if (dialog && (!dialog.open || !dialog.isConnected) && reveal.parentNode === dialog) {
        document.body.appendChild(reveal);
      }
      const progress = Math.min(1, (now - startedAt) / SURFACE_REVEAL_DURATION);
      const eased = 1 - Math.pow(1 - progress, 4);
      renderCircle(maxRadius * eased);
      if (progress < 1) {
        surfaceRevealFrame = requestAnimationFrame(animate);
      } else {
        finish();
      }
    };
    surfaceRevealFrame = requestAnimationFrame(animate);
  }

  function setSurfaceMode(modeName: string, silent = false, origin: SurfaceOrigin = null) {
    const nextMode = normalizeSurfaceMode(modeName);
    if (nextMode === 'auto') {
      const mediaDark = systemPrefersDark();
      // 若此前桌面端通过 win.setTheme 锁定了外观，且媒体查询仍停留在锁定值，
      // 保留该值待 win.setTheme(null) 解除后按真实系统外观过渡，避免中途错闪。
      if (pinnedWindowTheme === null || mediaDark !== (pinnedWindowTheme === 'dark')) {
        systemDark.value = mediaDark;
      }
      pendingAutoTransition = pinnedWindowTheme !== null
        ? { token: surfaceModeToken + 1, silent, origin }
        : null;
    } else {
      pendingAutoTransition = null;
    }
    applySurfaceMode(nextMode, silent, origin);
  }

  function setReaderSurfaceMode(modeName: string) {
    const nextMode = normalizeReaderSurfaceMode(modeName);
    readerSurfaceMode.value = nextMode;
    try { localStorage.setItem('homura_reader_surface_mode', nextMode); } catch (e) {}
    if (readerActive || readerLoadingActive) syncSurfaceChrome();
  }

  function setPureBlackMode(enabled: boolean, origin: { x: number; y: number } | null = null) {
    if (pureBlackMode.value === enabled) return;
    pureBlackMode.value = enabled;
    try { localStorage.setItem(PURE_BLACK_KEY, String(enabled)); } catch (err) {}
    setSurfaceMode(surfaceMode.value, false, origin);
  }

  function setSurfaceMaterial(material: unknown) {
    if (typeof material !== 'string' || !(SURFACE_MATERIAL_ORDER as readonly string[]).includes(material)) return;
    surfaceMaterial.value = material as SurfaceMaterial;
    syncSurfaceMaterialDom();
    try { localStorage.setItem(SURFACE_MATERIAL_KEY, material); } catch (err) {}
  }

  function updateGlassConfig(patch: Partial<GlassConfig>) {
    glassConfig.value = normalizeGlassConfig({ ...glassConfig.value, ...patch });
    syncSurfaceMaterialDom();
    try { localStorage.setItem(GLASS_CONFIG_KEY, JSON.stringify(glassConfig.value)); } catch (err) {}
  }

  function resetGlassConfig() {
    glassConfig.value = { ...DEFAULT_GLASS_CONFIG };
    syncSurfaceMaterialDom();
    try { localStorage.setItem(GLASS_CONFIG_KEY, JSON.stringify(glassConfig.value)); } catch (err) {}
  }

  function setMobileNavStyle(style: unknown) {
    if (typeof style !== 'string' || !(MOBILE_NAV_STYLE_ORDER as readonly string[]).includes(style)) return;
    mobileNavStyle.value = style as MobileNavStyle;
    try { localStorage.setItem(MOBILE_NAV_STYLE_KEY, style); } catch (err) {}
  }

  function setTransitionStyle(style: string | null) {
    if (style === null || !TRANSITION_ORDER.includes(style)) return;
    transitionStyle.value = style;
    try { localStorage.setItem('homura_transition_style', style); } catch (e) {}
  }

  function toggleTransitionStyle() {
    const nextIdx = (TRANSITION_ORDER.indexOf(transitionStyle.value) + 1) % TRANSITION_ORDER.length;
    setTransitionStyle(TRANSITION_ORDER[nextIdx]);
  }

  const onSystemModeChange = () => {
    if (scopeDisposed) return;
    const nextDark = systemPrefersDark();
    // 桌面端处于显式主题锁定时，WebView 会先触发锁定值对应的媒体查询变更，不能覆盖系统偏好。
    if (pinnedWindowTheme !== null && nextDark === (pinnedWindowTheme === 'dark')) return;
    if (surfaceMode.value !== 'auto' && pinnedWindowTheme !== null) return;
    const pending = consumePendingAutoTransition();
    applySystemDark(nextDark, pending ? pending.silent : true, pending ? pending.origin : null);
  };

  if (typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', onSystemModeChange);
      onScopeDispose(() => media.removeEventListener('change', onSystemModeChange));
    } else if (typeof media.addListener === 'function') {
      media.addListener(onSystemModeChange);
      onScopeDispose(() => media.removeListener(onSystemModeChange));
    }
  }

  function syncSystemThemeIfAuto() {
    if (scopeDisposed || surfaceMode.value !== 'auto' || pinnedWindowTheme !== null) return;
    const win = getDesktopWindow();
    if (win && typeof win.theme === 'function') {
      void resolveNativeSystemDark(win).then(nextDark => {
        if (scopeDisposed || surfaceMode.value !== 'auto' || pinnedWindowTheme !== null) return;
        applySystemDark(nextDark, true, null);
      });
      return;
    }
    applySystemDark(systemPrefersDark(), true, null);
  }

  const desktopWin = getDesktopWindow();
  if (desktopWin && typeof desktopWin.onThemeChanged === 'function') {
    let unlisten: (() => void) | null = null;
    void Promise.resolve(desktopWin.onThemeChanged(({ payload }) => {
      if (scopeDisposed || surfaceMode.value !== 'auto' || pinnedWindowTheme !== null) return;
      if (payload !== 'dark' && payload !== 'light') return;
      const pending = consumePendingAutoTransition();
      applySystemDark(payload === 'dark', pending ? pending.silent : true, pending ? pending.origin : null);
    })).then(fn => {
      if (scopeDisposed) {
        if (typeof fn === 'function') fn();
      } else {
        unlisten = fn;
      }
    }).catch(() => {});
    onScopeDispose(() => {
      if (typeof unlisten === 'function') unlisten();
    });
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') syncSystemThemeIfAuto();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    onScopeDispose(() => document.removeEventListener('visibilitychange', onVisibilityChange));
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('focus', syncSystemThemeIfAuto);
    onScopeDispose(() => window.removeEventListener('focus', syncSystemThemeIfAuto));
  }

  return {
    homeBackground,
    readerBackground,
    backgroundBusy,
    updateBackground,
    replaceBackground,
    themeColor,
    surfaceMode,
    readerSurfaceMode,
    pureBlackMode,
    surfaceMaterial,
    glassConfig,
    mobileNavStyle,
    effectiveSurfaceMode,
    transitionStyle,
    setThemeColor,
    setSurfaceMode,
    setReaderSurfaceMode,
    setReaderActive,
    setReaderLoadingActive,
    setReaderImagePreviewActive,
    setPureBlackMode,
    setSurfaceMaterial,
    updateGlassConfig,
    resetGlassConfig,
    setMobileNavStyle,
    setTransitionStyle,
    toggleTransitionStyle
  };
});
