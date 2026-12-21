import type { Preview } from '@storybook/vue3-vite';
import { setup } from '@storybook/vue3-vite';
import { createPinia } from 'pinia';
import { defineComponent, h, onMounted, watch } from 'vue';
import '../src/assets/homura.css';
import ToastViewport from '../src/components/ToastViewport.vue';
import { useI18n } from '../src/composables/useI18n.ts';
import { isAndroid, isAndroidTauri, isMacWebKit } from '../src/services/platform.ts';
import { THEME_OPTIONS, useThemeStore } from '../src/stores/theme.ts';

// 与 src/main.ts 对齐平台标记，确保 WKWebView / Android WebView 专属样式与降级 rule 1:1 生效
document.documentElement.dataset.platform = isAndroid ? 'android' : 'desktop';
if (isAndroidTauri || (isAndroid && /; wv\)/i.test(navigator.userAgent))) {
  document.documentElement.setAttribute('data-android-webview', '');
}
if (isMacWebKit) {
  document.documentElement.setAttribute('data-macos-webkit', '');
}

export const storybookPinia = createPinia();

setup(app => {
  app.use(storybookPinia);
});

const HOMURA_VIEWPORTS = {
  homuraPhone: {
    name: 'Phone (<900px · 390×844)',
    styles: { width: '390px', height: '844px' },
    type: 'mobile'
  },
  homuraCompactEdge: {
    name: 'Compact Edge (899×760)',
    styles: { width: '899px', height: '760px' },
    type: 'tablet'
  },
  homuraDesktopEdge: {
    name: 'Desktop Edge (900×760)',
    styles: { width: '900px', height: '760px' },
    type: 'desktop'
  },
  homuraDesktop: {
    name: 'Desktop (1280×800)',
    styles: { width: '1280px', height: '800px' },
    type: 'desktop'
  }
} as const;

function applyHomuraGlobals(globals: Record<string, unknown>) {
  const theme = useThemeStore(storybookPinia);
  const { setLocale } = useI18n();

  const surfaceMode = String(globals.surfaceMode ?? 'light');
  const surfaceMaterial = globals.surfaceMaterial === 'frosted' ? 'frosted' : 'solid';
  const themeColor = String(globals.themeColor ?? 'deep-purple');
  const locale = String(globals.locale ?? 'zh-CN');
  const reducedMotion = globals.reducedMotion === 'reduce' ? 'reduce' : 'normal';

  theme.setThemeColor(themeColor);
  theme.setPureBlackMode(surfaceMode === 'pure-black');
  theme.setSurfaceMode(surfaceMode === 'light' ? 'light' : 'dark', true);
  theme.setSurfaceMaterial(surfaceMaterial);
  // setPureBlackMode 内部默认非 silent，切顶栏时清掉瞬时展开遮罩避免闪烁。
  document.querySelectorAll('.surface-reveal').forEach(node => node.remove());

  setLocale(locale);
  document.documentElement.lang = locale;
  document.documentElement.dataset.reducedMotion = reducedMotion;
}

const preview: Preview = {
  globalTypes: {
    surfaceMode: {
      description: '外观表面模式',
      toolbar: {
        title: 'Mode',
        icon: 'mirror',
        items: [
          { value: 'light', title: '白昼 (Light)' },
          { value: 'dark', title: '夜间 (Dark)' },
          { value: 'pure-black', title: '纯黑 (Pure Black)' }
        ],
        dynamicTitle: true
      }
    },
    surfaceMaterial: {
      description: '界面表面材质',
      toolbar: {
        title: 'Material',
        icon: 'contrast',
        items: [
          { value: 'solid', title: '经典实色 (Solid)' },
          { value: 'frosted', title: '磨砂玻璃 (Frosted)' }
        ],
        dynamicTitle: true
      }
    },
    themeColor: {
      description: '19 套 MD3 主题色',
      toolbar: {
        title: 'Theme',
        icon: 'paintbrush',
        items: THEME_OPTIONS.map(option => ({
          value: option.name,
          title: `${option.title} (${option.name})`
        })),
        dynamicTitle: true
      }
    },
    locale: {
      description: '界面语言',
      toolbar: {
        title: 'Locale',
        icon: 'globe',
        items: [
          { value: 'zh-CN', title: '简体中文' },
          { value: 'en', title: 'English' },
          { value: 'ja', title: '日本語' }
        ],
        dynamicTitle: true
      }
    },
    reducedMotion: {
      description: '减弱动态效果',
      toolbar: {
        title: 'Motion',
        icon: 'lightning',
        items: [
          { value: 'normal', title: '正常动效' },
          { value: 'reduce', title: '减弱动态' }
        ],
        dynamicTitle: true
      }
    }
  },
  initialGlobals: {
    surfaceMode: 'light',
    surfaceMaterial: 'solid',
    themeColor: 'deep-purple',
    locale: 'zh-CN',
    reducedMotion: 'normal'
  },
  parameters: {
    controls: {
      matchers: {
        color: /(background|color)$/i,
        date: /Date$/i
      }
    },
    viewport: {
      options: HOMURA_VIEWPORTS
    },
    backgrounds: {
      disable: true
    },
    a11y: {
      test: 'todo'
    }
  },
  decorators: [
    (story, context) => {
      const disableToast = Boolean(context.parameters?.disableGlobalToastViewport);
      const showGlobalToast = !disableToast && context.viewMode === 'story';
      return defineComponent({
        name: 'HomuraStoryDecorator',
        setup() {
          const sync = () => applyHomuraGlobals(context.globals);
          sync();
          onMounted(sync);
          watch(
            () => [
              context.globals.surfaceMode,
              context.globals.surfaceMaterial,
              context.globals.themeColor,
              context.globals.locale,
              context.globals.reducedMotion
            ],
            sync
          );
          return () => {
            const isFrosted = context.globals.surfaceMaterial === 'frosted';
            return h(
              'div',
              {
                class: ['sb-canvas-shell', { 'is-frosted': isFrosted }],
                'data-homura-story-root': ''
              },
              [
                h(story()),
                showGlobalToast ? h(ToastViewport) : null
              ]
            );
          };
        }
      });
    }
  ]
};

export default preview;
