<template>
  <section class="settings-detail-group" aria-labelledby="settings-storybook-heading">
    <h2 id="settings-storybook-heading">
      <MdIcon name="science" :size="16" class="settings-group-icon" />
      {{ t('组件工作台') }}
    </h2>
    <div class="settings-list">
      <div class="settings-list-row">
        <span class="settings-value-copy">
          <b>{{ t('Storybook 组件工作台') }}</b>
        </span>
        <button
          type="button"
          class="settings-text-button"
          :disabled="opening"
          @click="openStorybook"
        >
          {{ opening ? t('正在打开…') : t('打开') }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 原生 WebView Storybook 入口（仅开发环境加载）
   ----------------------------------------------------------------------------
   由 SettingsView.vue 在 import.meta.env.DEV 下通过 defineAsyncComponent
   按需挂载；生产构建会静态裁剪掉该组件，避免进入发布包。
   ========================================================================== */

import { ref } from 'vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';
import { canUseNativeBridge } from '../services/nativeRuntime.ts';
import { isAndroidTauri } from '../services/platform.ts';
import { toast } from '../services/toast.ts';

const STORYBOOK_PORT = 6006;
const TOAST_ID = 'dev-storybook-open';

const { t } = useI18n();
const opening = ref(false);

function buildStorybookUrl(): string {
  const host = window.location.hostname || 'localhost';
  const baseUrl = `http://${host}:${STORYBOOK_PORT}/`;
  if (!isAndroidTauri) return baseUrl;
  return `${baseUrl}?homuraReturn=${encodeURIComponent(window.location.href)}`;
}

async function openStorybook() {
  if (opening.value) return;
  const url = buildStorybookUrl();

  if (!canUseNativeBridge() || !window.__TAURI__?.core?.invoke) {
    window.open(url, '_blank', 'noopener');
    return;
  }

  opening.value = true;
  toast.loading(t('正在打开 Storybook 工作台…'), { id: TOAST_ID });
  try {
    const result = await window.__TAURI__.core.invoke('open_storybook_window', { url });
    if (result === 'navigated') {
      toast.dismiss(TOAST_ID);
    } else {
      toast.update(TOAST_ID, {
        tone: 'success',
        title: t('已打开 Storybook 窗口')
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error || t('无法打开 Storybook'));
    toast.update(TOAST_ID, {
      tone: 'error',
      title: message
    });
  } finally {
    opening.value = false;
  }
}
</script>
