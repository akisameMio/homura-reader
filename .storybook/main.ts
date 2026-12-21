import type { StorybookConfig } from '@storybook/vue3-vite';
import type { PluginOption } from 'vite';

const EXCLUDED_VITE_PLUGINS = new Set(['homura-pdfjs-assets', 'homura-tailwind-static']);

function stripHostBuildPlugins(plugins: PluginOption[] | undefined): PluginOption[] {
  if (!Array.isArray(plugins)) return [];
  const next: PluginOption[] = [];
  for (const plugin of plugins) {
    if (Array.isArray(plugin)) {
      next.push(stripHostBuildPlugins(plugin));
      continue;
    }
    const name = plugin && typeof plugin === 'object' && 'name' in plugin
      ? String((plugin as { name?: unknown }).name ?? '')
      : '';
    if (EXCLUDED_VITE_PLUGINS.has(name)) continue;
    next.push(plugin);
  }
  return next;
}

const config: StorybookConfig = {
  stories: ['../stories/**/*.stories.ts'],
  addons: ['@storybook/addon-docs', '@storybook/addon-a11y'],
  staticDirs: ['../public'],
  framework: {
    name: '@storybook/vue3-vite',
    options: {}
  },
  async viteFinal(viteConfig) {
    return {
      ...viteConfig,
      define: {
        ...viteConfig.define,
        __HOMURA_IMAGE_ENHANCE__: JSON.stringify(true)
      },
      plugins: stripHostBuildPlugins(viteConfig.plugins)
    };
  }
};

export default config;
