<template>
  <section class="dev-toast-group" aria-labelledby="settings-toast-preview-heading">
    <h2 id="settings-toast-preview-heading" class="dev-toast-heading">
      <MdIcon name="science" :size="16" class="dev-toast-heading-icon" />
      <span>{{ t('Toast 样式测试') }}</span>
    </h2>
    <div class="dev-toast-card">
      <div class="dev-toast-row">
        <span class="dev-toast-label">{{ t('基础状态') }}</span>
        <div class="dev-toast-actions">
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastInfo">{{ t('信息') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastSuccess">{{ t('成功') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastPrimary">{{ t('主色高光') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastWarning">{{ t('警告') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastError">{{ t('错误') }}</button>
        </div>
      </div>
      <div class="dev-toast-row">
        <span class="dev-toast-label">{{ t('动态与堆叠') }}</span>
        <div class="dev-toast-actions">
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastLoading('success')">{{ t('加载 → 成功') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastLoading('error')">{{ t('加载 → 失败') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastCard">{{ t('卡片与按钮') }}</button>
          <button type="button" class="md-tonal-button dev-toast-btn" @click="previewToastStack">{{ t('连弹 3 条') }}</button>
        </div>
      </div>
      <div class="dev-toast-row is-inline">
        <span class="dev-toast-label">{{ t('当前提示') }}</span>
        <button type="button" class="md-text-button dev-toast-clear" @click="clearPreviewToasts">
          {{ t('清空全部') }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · Toast 样式预览（仅开发环境加载）
   ----------------------------------------------------------------------------
   由 SettingsView.vue 在 import.meta.env.DEV 下通过 defineAsyncComponent
   按需挂载；生产构建会静态裁剪掉该组件，避免进入发布包。
   ========================================================================== */

import { onBeforeUnmount } from 'vue';
import MdIcon from './MdIcon.vue';
import { useI18n } from '../composables/useI18n.ts';
import { toast } from '../services/toast.ts';

const { t } = useI18n();
const debugToastTimers = new Set<ReturnType<typeof setTimeout>>();

function scheduleDebugToast(fn: () => void, delay: number) {
  const timer = setTimeout(() => {
    debugToastTimers.delete(timer);
    fn();
  }, delay);
  debugToastTimers.add(timer);
}

function previewToastInfo() {
  toast.info(t('这是一条普通信息提示'));
}

function previewToastSuccess() {
  toast.success(t('操作已完成'));
}

function previewToastPrimary() {
  toast.success(t('今日阅读目标已达成 · 连续 {0} 天', { 0: 7 }), {
    id: 'debug-toast-primary',
    accent: 'primary'
  });
}

function previewToastWarning() {
  toast.warning(t('网络连接不稳定，请稍后重试'));
}

function previewToastError() {
  toast.error(t('本地元数据保存失败'));
}

function previewToastLoading(outcome: 'success' | 'error') {
  toast.loading(t('正在同步演示任务…'), { id: 'debug-toast-loading' });
  scheduleDebugToast(() => {
    if (outcome === 'success') {
      toast.update('debug-toast-loading', { tone: 'success', title: t('演示任务已完成') });
    } else {
      toast.update('debug-toast-loading', {
        tone: 'error',
        title: t('演示任务失败'),
        description: t('请检查网络连接后重试')
      });
    }
  }, 1400);
}

function previewToastCard() {
  toast.error(t('后台同步失败'), {
    id: 'debug-toast-card',
    description: t('连接超时，点击右侧按钮可重新尝试。'),
    action: {
      label: t('重试'),
      onClick: () => { previewToastLoading('success'); }
    }
  });
}

function previewToastStack() {
  toast.info(t('这是一条普通信息提示'));
  scheduleDebugToast(() => {
    toast.warning(t('网络连接不稳定，请稍后重试'));
  }, 140);
  scheduleDebugToast(() => {
    toast.success(t('操作已完成'));
  }, 280);
}

function clearPreviewToasts() {
  toast.dismissAll();
}

onBeforeUnmount(() => {
  for (const timer of debugToastTimers) clearTimeout(timer);
  debugToastTimers.clear();
});
</script>

<style scoped>
.dev-toast-group {
  min-width: 0;
  margin-top: var(--settings-detail-group-gap, 24px);
}

.dev-toast-heading {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0 16px 10px;
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-section-title-size, 12px);
  font-weight: 600;
}

.dev-toast-heading-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.dev-toast-card {
  border-radius: var(--settings-detail-card-radius, 20px);
  background: var(--md-surface);
  overflow: hidden;
}

.dev-toast-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
}

.dev-toast-row + .dev-toast-row {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.dev-toast-row.is-inline {
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  min-height: var(--settings-detail-row-min-height, 56px);
  padding-block: 8px;
}

.dev-toast-label {
  color: var(--md-on-surface);
  font-size: var(--settings-detail-row-title-size, 13px);
  font-weight: 500;
}

.dev-toast-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.dev-toast-btn {
  min-height: 34px;
  padding: 6px 12px;
  font-size: 12px;
}

.dev-toast-clear {
  flex: none;
  min-height: var(--settings-detail-action-height, 36px);
  font-size: 12px;
}
</style>
