<template>
  <div class="background-settings" :class="{ 'is-quick': quick, 'has-image': hasImage }" :aria-busy="theme.backgroundBusy">
    <input ref="picker" hidden type="file" accept="image/*" :aria-label="t('选择图片')" @change="chooseImage" />

    <template v-if="quick">
      <div class="bg-quick-card" :class="{ 'is-active': hasImage && prefs.enabled }" role="group" :aria-label="t('自定义背景')">
        <button
          v-if="!hasImage"
          type="button"
          class="bg-quick-row bg-quick-empty-trigger"
          :disabled="theme.backgroundBusy"
          @click="picker?.click()"
        >
          <span
            class="bg-quick-thumb is-empty reader-surface"
            :data-reader-mode="theme.readerSurfaceMode"
            aria-hidden="true"
          >
            <MdIcon name="file_open" :size="18" />
          </span>
          <span class="bg-quick-meta">
            <span class="bg-quick-title">{{ t('自定义背景') }}</span>
            <span class="bg-quick-desc">{{ t('选择背景图片') }}</span>
          </span>
          <MdIcon name="chevron_right" :size="18" class="bg-quick-chevron" />
        </button>

        <template v-else>
          <div class="bg-quick-row">
            <button
              type="button"
              class="bg-quick-trigger"
              :disabled="theme.backgroundBusy"
              :title="t('更换图片')"
              :aria-label="t('更换图片')"
              @click="picker?.click()"
            >
              <span
                class="bg-quick-thumb reader-surface"
                :data-reader-mode="theme.readerSurfaceMode"
                aria-hidden="true"
              >
                <Transition name="custom-background-fade">
                  <div v-if="background" :key="background.assetId" class="custom-background" :style="background.style"></div>
                </Transition>
                <span class="bg-quick-sample">
                  <b class="bg-quick-sample-glyph">Aa</b>
                  <span class="bg-quick-sample-lines">
                    <i class="is-indent"></i>
                    <i></i>
                    <i class="is-short"></i>
                  </span>
                </span>
              </span>
              <span class="bg-quick-meta">
                <span class="bg-quick-title">{{ t('自定义背景') }}</span>
                <Transition name="bg-desc" mode="out-in">
                  <span :key="prefs.enabled ? 'on' : 'off'" class="bg-quick-desc">
                    {{ prefs.enabled ? `${t('背景可见度')} · ${prefs.opacity}%` : t('已关闭') }}
                  </span>
                </Transition>
              </span>
            </button>

            <div class="bg-quick-controls">
              <button
                type="button"
                class="bg-quick-icon-btn md-hit-target"
                :disabled="theme.backgroundBusy"
                :title="t('更换图片')"
                :aria-label="t('更换图片')"
                @click="picker?.click()"
              >
                <MdIcon name="file_open" :size="17" />
              </button>
              <MdSwitch
                class="bg-quick-switch"
                :model-value="prefs.enabled"
                :disabled="theme.backgroundBusy"
                :title="t('自定义背景')"
                @update:model-value="update({ enabled: $event })"
              />
            </div>
          </div>

          <div class="bg-quick-slider-collapse" :class="{ 'is-open': prefs.enabled }" :aria-hidden="!prefs.enabled">
            <div class="bg-quick-slider-inner">
              <div class="bg-quick-slider">
                <div class="bg-slider-item">
                  <div class="bg-slider-head">
                    <span>{{ t('背景可见度') }}</span>
                    <b>{{ prefs.opacity }}%</b>
                  </div>
                  <MdRange
                    :model-value="prefs.opacity"
                    show-value-indicator
                    :value-label="prefs.opacity + '%'"
                    :disabled="!prefs.enabled"
                    :aria-label="t('背景可见度')"
                    :aria-value-text="prefs.opacity + '%'"
                    @update:model-value="update({ opacity: $event })"
                  />
                </div>
              </div>
            </div>
          </div>
        </template>
      </div>
    </template>

    <template v-else>
      <div v-if="!lockedTarget || hasImage" class="bg-header" :class="{ 'is-locked': !!lockedTarget }">
        <MdSegmentedControl
          v-if="!lockedTarget"
          v-model="target"
          class="bg-target-tabs"
          :options="targets"
          :aria-label="t('自定义背景')"
          :disabled="theme.backgroundBusy"
        />
        <MdSwitch
          v-if="hasImage"
          class="bg-enable-switch"
          :model-value="prefs.enabled"
          :disabled="theme.backgroundBusy"
          @update:model-value="update({ enabled: $event })"
        >{{ t('启用背景') }}</MdSwitch>
      </div>

      <div class="bg-stage">
        <button
          type="button"
          class="bg-preview"
          :class="{ 'reader-surface': target === 'reader', 'is-empty': !hasImage }"
          :data-reader-mode="target === 'reader' ? theme.readerSurfaceMode : undefined"
          :disabled="theme.backgroundBusy"
          :aria-label="hasImage ? t('更换图片') : t('选择图片')"
          @click="picker?.click()"
        >
          <Transition name="custom-background-fade">
            <div v-if="background" :key="background.assetId" class="custom-background" :style="background.style"></div>
          </Transition>

          <div v-if="target === 'reader'" class="bg-mock-reader" aria-hidden="true">
            <div class="bg-mock-reader-page">
              <b>{{ t('夏日的序章') }}</b>
              <p>{{ t('风穿过敞开的窗，') }}<br />{{ t('书页轻轻翻动。') }}</p>
              <span class="bg-mock-reader-lines">
                <i class="is-indent"></i>
                <i class="is-short"></i>
              </span>
            </div>
            <div class="bg-mock-reader-bar"><i></i></div>
          </div>

          <div v-else class="bg-mock-home" aria-hidden="true">
            <div class="bg-mock-rail">
              <span class="bg-mock-brand"></span>
              <span class="bg-mock-nav is-active"><i></i></span>
              <span class="bg-mock-nav"><i></i></span>
              <span class="bg-mock-nav"><i></i></span>
            </div>
            <div class="bg-mock-shelf">
              <div class="bg-mock-shelf-head">
                <i></i>
                <span></span>
              </div>
              <div class="bg-mock-books">
                <span class="is-a"></span>
                <span class="is-b"></span>
                <span class="is-c"></span>
              </div>
            </div>
          </div>
        </button>

        <div class="bg-panel">
          <div class="bg-actions">
            <button type="button" class="md-tonal-button bg-pick-btn" :disabled="theme.backgroundBusy" @click="picker?.click()">
              <MdIcon name="file_open" :size="18" />
              <span>{{ hasImage ? t('更换图片') : t('选择图片') }}</span>
            </button>
            <button
              v-if="hasImage"
              type="button"
              class="md-text-button bg-clear-btn"
              :disabled="theme.backgroundBusy"
              @click="replace(null)"
            >
              {{ t('清除背景') }}
            </button>
          </div>

          <div v-if="hasImage" class="bg-sliders" :class="{ 'is-dimmed': !prefs.enabled }">
            <div class="bg-slider-item">
              <div class="bg-slider-head">
                <span>{{ t('背景可见度') }}</span>
                <b>{{ prefs.opacity }}%</b>
              </div>
              <MdRange
                :model-value="prefs.opacity"
                show-value-indicator
                :value-label="prefs.opacity + '%'"
                :aria-label="t('背景可见度')"
                :aria-value-text="prefs.opacity + '%'"
                :disabled="!prefs.enabled"
                @update:model-value="update({ opacity: $event })"
              />
            </div>
            <div class="bg-slider-item">
              <div class="bg-slider-head">
                <span>{{ t('模糊度') }}</span>
                <b>{{ t('{0} px', { 0: prefs.blur }) }}</b>
              </div>
              <MdRange
                :model-value="prefs.blur"
                :max="20"
                show-value-indicator
                :value-label="t('{0} px', { 0: prefs.blur })"
                :aria-label="t('模糊度')"
                :aria-value-text="t('{0} px', { 0: prefs.blur })"
                :disabled="!prefs.enabled"
                @update:model-value="update({ blur: $event })"
              />
            </div>
          </div>
        </div>
      </div>

      <div v-if="hasImage" class="bg-options" :class="{ 'is-dimmed': !prefs.enabled }">
        <div class="bg-option-row bg-align-row">
          <MdSegmentedRow
            class="bg-align-control"
            label="图片布局"
            :model-value="prefs.fit === 'contain' ? 'contain' : prefs.position"
            :options="alignments"
            :disabled="!prefs.enabled"
            @update:model-value="align"
          />
        </div>
        <div class="bg-option-row">
          <MdSwitch
            :model-value="prefs.nightDim"
            :disabled="!prefs.enabled"
            @update:model-value="update({ nightDim: $event })"
          >{{ t('夜间自动压暗') }}</MdSwitch>
        </div>
        <div v-if="target === 'reader'" class="bg-option-row">
          <MdSwitch
            :model-value="prefs.novelOnly"
            :disabled="!prefs.enabled"
            @update:model-value="update({ novelOnly: $event })"
          >{{ t('仅小说生效') }}</MdSwitch>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { useBackground } from '../composables/useBackground.ts';
import { toast } from '../services/toast.ts';
import type { BackgroundConfig, BackgroundTarget } from '../services/backgroundStorage.ts';
import { useThemeStore } from '../stores/theme.ts';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSegmentedRow from './MdSegmentedRow.vue';
import MdSwitch from './MdSwitch.vue';
import MdRange from './MdRange.vue';
import MdIcon from './MdIcon.vue';

const props = defineProps<{
  quick?: boolean;
  lockedTarget?: BackgroundTarget;
}>();
const { t } = useI18n();
const theme = useThemeStore();
const target = ref<BackgroundTarget>(props.lockedTarget ?? (props.quick ? 'reader' : 'home'));
watch(() => props.lockedTarget, next => {
  if (next) target.value = next;
});
const targets = [
  { value: 'home', label: '主页' },
  { value: 'reader', label: '阅读页' }
];
const alignments = [
  { value: 'center', label: '居中' },
  { value: 'top', label: '顶部' },
  { value: 'contain', label: '完整显示' }
];
const prefs = computed(() => target.value === 'home' ? theme.homeBackground : theme.readerBackground);
const hasImage = computed(() => Boolean(prefs.value.assetId));
const { background, failed } = useBackground(() => prefs.value, () => theme.effectiveSurfaceMode === 'dark');
const picker = shallowRef<HTMLInputElement>();
watch(failed, isFailed => {
  if (isFailed) toast.error(t('背景图片不可用，请重新选择。'), { id: 'background-error' });
});

function update(patch: Partial<Omit<BackgroundConfig, 'assetId'>>) {
  theme.updateBackground(target.value, patch);
}

function align(value: string) {
  update({ fit: value === 'contain' ? 'contain' : 'cover', position: value === 'top' ? 'top' : 'center' });
}

function chooseImage() {
  const file = picker.value?.files?.[0];
  if (!file || !picker.value) return;
  picker.value.value = '';
  void replace(file);
}

async function replace(file: File | null) {
  try {
    await theme.replaceBackground(target.value, file);
  } catch (error) {
    toast.error(t('背景图片不可用，请重新选择。'), { id: 'background-error' });
    console.warn('[HOMURA] 背景保存失败', error);
  }
}
</script>

<style scoped>
.background-settings {
  display: flex;
  flex-direction: column;
  border-radius: var(--settings-detail-card-radius, 20px);
  overflow: hidden;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: var(--settings-detail-row-title-size, 14px);
  font-weight: 500;
  --md-range-halo: var(--md-surface);
}

.background-settings.is-quick {
  border-radius: 0;
  background: transparent;
}

.bg-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px) 0;
}

.bg-header.is-locked {
  justify-content: flex-end;
}

.bg-target-tabs.md-segmented {
  --md-segmented-bg: var(--md-surface-high);
  --md-segmented-selected-bg: var(--md-primary);
  --md-segmented-selected-color: var(--md-on-primary);
  inline-size: max-content;
  max-inline-size: 100%;
  border-radius: 999px;
}

.bg-target-tabs :deep(.md-segmented-options),
.bg-target-tabs :deep(.md-segmented-labels) {
  grid-template-columns: repeat(var(--md-segment-count), minmax(76px, 1fr));
}

.bg-target-tabs :deep(.md-segmented-option) {
  min-height: 36px;
  padding: 6px 16px;
  border-radius: 999px;
  font-size: 12.5px;
}

.bg-enable-switch.md-switch-row {
  flex: none;
  width: auto;
  min-height: 36px;
  gap: 10px;
  font-size: 13px;
}

.bg-stage {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px) 18px;
}

.bg-preview {
  position: relative;
  display: flex;
  align-items: stretch;
  justify-content: center;
  width: 100%;
  aspect-ratio: 16 / 10;
  max-height: 188px;
  padding: 12px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 62%, transparent);
  border-radius: 16px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  text-align: left;
  cursor: pointer;
  transition:
    border-color var(--md-duration-short) var(--md-ease-emphasized),
    background-color var(--md-duration-medium) var(--md-ease-emphasized),
    color var(--md-duration-medium) var(--md-ease-emphasized);
}

.bg-preview.reader-surface {
  color: var(--md-reader-ink);
  background: var(--md-reader-paper);
}

.bg-preview.is-empty {
  border-style: dashed;
}

.bg-preview:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.bg-mock-home {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
  border-radius: 10px;
  background: color-mix(in oklab, var(--md-surface-low) 42%, transparent);
}

.bg-mock-rail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 6px;
  border-right: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  background: color-mix(in oklab, var(--md-surface) 84%, transparent);
}

.bg-mock-brand {
  display: block;
  width: 13px;
  height: 13px;
  margin: 0 0 3px 2px;
  border-radius: 4px;
  background: var(--md-primary);
}

.bg-mock-nav {
  display: flex;
  align-items: center;
  height: 13px;
  padding-inline: 5px;
  border-radius: 999px;
}

.bg-mock-nav i {
  display: block;
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
}

.bg-mock-nav.is-active {
  background: var(--md-secondary-container);
}

.bg-mock-nav.is-active i {
  background: var(--md-primary);
}

.bg-mock-shelf {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 10px 10px 0;
}

.bg-mock-shelf-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.bg-mock-shelf-head i {
  display: block;
  width: 34px;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-surface) 68%, transparent);
}

.bg-mock-shelf-head span {
  display: block;
  width: 22px;
  height: 9px;
  border-radius: 999px;
  background: var(--md-primary);
}

.bg-mock-books {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
  flex: 1;
  min-height: 0;
}

.bg-mock-books span {
  display: block;
  height: 100%;
  border-radius: 5px 5px 0 0;
  border-bottom: 10px solid color-mix(in oklab, var(--md-surface) 88%, transparent);
}

.bg-mock-books .is-a { background: var(--md-primary-container); }
.bg-mock-books .is-b { background: var(--md-secondary-container); }
.bg-mock-books .is-c { background: var(--md-tertiary-container); }

.bg-mock-reader {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  width: 100%;
  height: 100%;
  padding: 6px 8px 4px;
}

.bg-mock-reader-page {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-family: 'Songti SC', 'STSong', Georgia, serif;
}

.bg-mock-reader-page b {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}

.bg-mock-reader-page p {
  margin: 0;
  font-size: 11px;
  line-height: 1.65;
  opacity: 0.88;
}

.bg-mock-reader-lines {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 4px;
}

.bg-mock-reader-lines i {
  display: block;
  height: 2px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.24;
}

.bg-mock-reader-lines i.is-indent {
  width: 82%;
  margin-inline-start: 18%;
}

.bg-mock-reader-lines i.is-short {
  width: 58%;
}

.bg-mock-reader-bar {
  height: 2.5px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklab, currentColor 16%, transparent);
}

.bg-mock-reader-bar i {
  display: block;
  width: 36%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
}

.bg-panel {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14px;
  min-width: 0;
}

.bg-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.bg-pick-btn {
  min-height: var(--settings-detail-action-height, 40px);
  padding-inline: 16px;
}

.bg-clear-btn {
  min-height: var(--settings-detail-action-height, 40px);
  color: var(--md-on-surface-variant);
}

.bg-sliders {
  display: flex;
  flex-direction: column;
  gap: 12px;
  transition: opacity 200ms ease;
}

.bg-slider-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bg-slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 12.5px;
}

.bg-slider-head span {
  color: var(--md-on-surface-variant);
}

.bg-slider-head b {
  color: var(--md-primary);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.bg-options {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  transition: opacity 200ms ease;
}

.bg-option-row {
  position: relative;
  display: flex;
  align-items: center;
  min-height: var(--settings-detail-row-min-height, 52px);
  padding: var(--settings-detail-row-padding-y, 10px) var(--settings-detail-row-padding-x, 18px);
}

.bg-option-row + .bg-option-row::before {
  content: '';
  position: absolute;
  top: 0;
  right: var(--settings-detail-row-padding-x, 18px);
  left: var(--settings-detail-row-padding-x, 18px);
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.bg-option-row > .md-switch-row {
  width: 100%;
}

.bg-align-row {
  padding-block: var(--settings-detail-row-padding-y, 10px);
}

.bg-align-control {
  width: 100%;
  --md-segmented-bg: var(--md-surface-high);
  --md-segmented-selected-bg: var(--md-surface);
  --md-segmented-selected-color: var(--md-on-surface);
}

.bg-align-control :deep(.md-segmented-row-label) {
  font-size: var(--settings-detail-row-title-size, 14px);
  font-weight: 500;
}

.bg-align-control :deep(.md-segmented-row-control) {
  min-inline-size: min(216px, 100%);
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
}

.bg-align-control :deep(.md-segmented-option) {
  min-height: 34px;
  padding: 4px 12px;
  font-size: 12px;
}

.bg-align-control :deep(.md-segmented-thumb) {
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 38%, transparent);
}

.is-dimmed {
  opacity: 0.45;
  pointer-events: none;
}

/* 阅读器设置抽屉快捷模式：与 SurfaceModePreview 底部「跟随设置外观」同源的同心圆通栏卡 */
.bg-quick-card {
  display: flex;
  flex-direction: column;
  padding: 9px 10px 9px 9px;
  border: 1.5px solid color-mix(in oklab, var(--md-outline-variant) 34%, transparent);
  border-radius: 20px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  transition:
    border-color var(--md-duration-short) var(--md-ease-emphasized),
    background-color var(--md-duration-short) var(--md-ease-emphasized);
}

.bg-quick-card.is-active {
  border-color: color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
}

.bg-quick-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 50px;
}

.bg-quick-empty-trigger {
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.bg-quick-empty-trigger:focus-visible,
.bg-quick-trigger:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.bg-quick-trigger {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.bg-quick-thumb {
  position: relative;
  display: flex;
  flex: none;
  flex-direction: column;
  justify-content: space-between;
  width: 68px;
  height: 52px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 62%, transparent);
  border-radius: 12px;
  background: var(--md-reader-paper, var(--md-surface));
  color: var(--md-reader-ink, var(--md-on-surface));
  transition:
    background-color var(--md-duration-medium) var(--md-ease-emphasized),
    color var(--md-duration-medium) var(--md-ease-emphasized);
}

.bg-quick-thumb.is-empty {
  align-items: center;
  justify-content: center;
  border-style: dashed;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
}

.bg-quick-sample {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 100%;
  padding: 9px 10px;
  gap: 6px;
}

.bg-quick-sample-glyph {
  font-family: 'Songti SC', Georgia, serif;
  font-size: 13px;
  font-weight: 600;
  line-height: 1;
  letter-spacing: -0.02em;
}

.bg-quick-sample-lines {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.bg-quick-sample-lines i {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: currentColor;
  opacity: 0.24;
}

.bg-quick-sample-lines i.is-indent {
  width: 86%;
  margin-left: 14%;
  opacity: 0.32;
}

.bg-quick-sample-lines i.is-short {
  width: 62%;
  opacity: 0.2;
}

.bg-quick-meta {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.bg-quick-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface);
  line-height: 1.3;
}

.bg-quick-desc {
  font-size: 11px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

.bg-quick-chevron {
  flex: none;
  margin-inline-end: 2px;
  color: var(--md-on-surface-variant);
}

.bg-quick-controls {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.bg-quick-switch.md-switch-row {
  width: auto;
  min-height: 36px;
  gap: 0;
}

.bg-quick-switch :deep(.md-switch-label) {
  display: none;
}

.bg-quick-switch :deep(.md-switch-track) {
  width: 44px;
  height: 26px;
}

.bg-quick-switch :deep(.md-switch-thumb) {
  left: 3px;
  width: 20px;
  height: 20px;
  transform: translate3d(calc(18px * var(--switch-progress)), -50%, 0);
}

.bg-quick-icon-btn {
  display: grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
  transition: background-color var(--md-duration-short) var(--md-ease-emphasized), color var(--md-duration-short) var(--md-ease-emphasized);
}

.bg-quick-icon-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.bg-quick-slider-collapse {
  display: grid;
  grid-template-rows: 0fr;
  visibility: hidden;
  transition:
    grid-template-rows var(--md-duration-medium) var(--md-ease-emphasized),
    visibility 0s linear var(--md-duration-medium);
}

.bg-quick-slider-collapse.is-open {
  grid-template-rows: 1fr;
  visibility: visible;
  transition:
    grid-template-rows var(--md-duration-medium) var(--md-ease-emphasized),
    visibility 0s linear 0s;
}

.bg-quick-slider-inner {
  overflow: hidden;
  min-height: 0;
}

.bg-quick-slider {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 9px;
  padding: 10px 6px 2px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  opacity: 0;
  transform: translate3d(0, -6px, 0);
  transition:
    opacity var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-medium) var(--md-ease-emphasized);
}

.bg-quick-slider-collapse.is-open .bg-quick-slider {
  opacity: 1;
  transform: translate3d(0, 0, 0);
  transition:
    opacity var(--md-duration-short) var(--md-ease-emphasized) 40ms,
    transform var(--md-duration-medium) var(--md-ease-emphasized);
}

@media (prefers-reduced-motion: no-preference) {
  .bg-desc-enter-active,
  .bg-desc-leave-active {
    transition:
      opacity 120ms var(--md-ease-emphasized),
      transform 120ms var(--md-ease-emphasized);
  }

  .bg-desc-enter-from {
    opacity: 0;
    transform: translate3d(0, 3px, 0);
  }

  .bg-desc-leave-to {
    opacity: 0;
    transform: translate3d(0, -3px, 0);
  }
}

@media (hover: hover) and (pointer: fine) {
  .bg-preview:hover:not(:disabled) {
    border-color: color-mix(in oklab, var(--md-primary) 55%, var(--md-outline-variant));
  }

  .bg-quick-card:has(.bg-quick-empty-trigger:hover:not(:disabled)) {
    border-color: color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
    background: color-mix(in oklab, var(--md-surface-low) 55%, var(--md-surface));
  }

  .bg-quick-icon-btn:hover:not(:disabled) {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
  }
}

@media (max-width: 899px) {
  .bg-quick-card {
    padding: 7px 8px 7px 7px;
    border-radius: 16px;
  }

  .bg-quick-row {
    gap: 8px;
    min-height: 42px;
  }

  .bg-quick-trigger {
    gap: 8px;
  }

  .bg-quick-thumb {
    width: 56px;
    height: 42px;
    border-radius: 10px;
  }

  .bg-quick-sample {
    padding: 7px 8px;
    gap: 4px;
  }

  .bg-quick-sample-glyph {
    font-size: 12px;
  }

  .bg-quick-title {
    font-size: 12px;
  }

  .bg-quick-desc {
    font-size: 10.5px;
    line-height: 1.35;
  }

  .bg-quick-slider {
    margin-top: 7px;
    padding: 8px 4px 2px;
  }
}

@container settings (min-width: 640px) {
  .bg-stage {
    grid-template-columns: minmax(220px, 276px) minmax(0, 1fr);
    gap: 22px;
    align-items: center;
  }

  .bg-preview {
    max-height: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .bg-preview,
  .bg-sliders,
  .bg-options,
  .bg-quick-card,
  .bg-quick-thumb,
  .bg-quick-icon-btn,
  .bg-quick-slider-collapse,
  .bg-quick-slider {
    transition: none;
  }
}
</style>
