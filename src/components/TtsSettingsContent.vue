<template>
  <div class="tts-content" :class="{ 'is-settings-only': settingsOnly }">
    <section v-if="!settingsOnly" class="tts-card tts-status-card" :aria-label="t('当前朗读')">
      <div class="tts-status-head">
        <span class="tts-status-icon" :class="{ 'is-playing': tts.isPlaying }">
          <MdIcon :name="tts.isPlaying ? 'graphic_eq' : 'headphones'" :size="20" />
        </span>
        <div class="tts-status-meta">
          <p class="tts-status-title">{{ statusHeading }}</p>
          <p v-if="statusSubline" class="tts-status-sub">{{ statusSubline }}</p>
        </div>
        <span v-if="sleepCountdownText" class="tts-status-badge">
          <MdIcon name="bedtime" :size="13" />
          <span class="tts-tabular">{{ sleepCountdownText }}</span>
        </span>
      </div>

      <p v-if="isCurrentBookActive && tts.currentText" class="tts-excerpt">{{ tts.currentText }}</p>
      <p v-if="tts.status === 'error' && tts.errorMessage" class="tts-error-box" role="alert">{{ tts.errorMessage }}</p>

      <div class="tts-transport">
        <MdIconButton
          class="tts-transport-btn"
          :disabled="!isCurrentBookActive || !tts.hasPrevChapter"
          :title="t('上一章')"
          :aria-label="t('上一章')"
          @click="tts.prevChapter()"
        >
          <MdIcon name="chevron_left" :size="20" />
        </MdIconButton>
        <MdIconButton
          class="tts-transport-btn"
          :disabled="!isCurrentBookActive || !tts.hasPrevSentence"
          :title="t('上一句')"
          :aria-label="t('上一句')"
          @click="tts.prevSentence()"
        >
          <MdIcon name="skip_previous" :size="20" />
        </MdIconButton>
        <button
          ref="primaryBtnRef"
          type="button"
          class="md-filled-button tts-play-primary"
          :disabled="!canStartCurrentBook && !isCurrentBookActive"
          @click="runPrimaryAction()"
        >
          <MdIcon :name="primaryAction.icon" :size="18" filled />
          <span>{{ primaryAction.label }}</span>
        </button>
        <MdIconButton
          class="tts-transport-btn"
          :disabled="!isCurrentBookActive || !tts.hasNextSentence"
          :title="t('下一句')"
          :aria-label="t('下一句')"
          @click="tts.nextSentence()"
        >
          <MdIcon name="skip_next" :size="20" />
        </MdIconButton>
        <MdIconButton
          class="tts-transport-btn"
          :disabled="!isCurrentBookActive || !tts.hasNextChapter"
          :title="t('下一章')"
          :aria-label="t('下一章')"
          @click="tts.nextChapter()"
        >
          <MdIcon name="chevron_right" :size="20" />
        </MdIconButton>
        <MdIconButton
          v-if="tts.isActive"
          class="tts-transport-btn is-stop"
          :title="t('停止听书')"
          :aria-label="t('停止听书')"
          @click="tts.stop()"
        >
          <MdIcon name="stop" :size="19" />
        </MdIconButton>
      </div>
    </section>

    <template v-if="settingsOnly">
      <h3 class="tts-group-label">{{ t('朗读引擎') }}</h3>
      <section class="tts-card tts-card-pad">
        <MdSegmentedControl
          class="tts-segment"
          :model-value="tts.settings.engine"
          :options="engineOptions"
          :aria-label="t('朗读引擎')"
          @update:model-value="onEngineChange"
        />
      </section>

      <h3 class="tts-group-label">{{ t('音色与语音参数') }}</h3>
      <section class="tts-card">
        <div v-if="tts.settings.engine === 'system'" class="tts-row tts-voice-row">
          <SettingsSelectRow
            v-if="voiceOptions.length"
            :label="t('音色')"
            :model-value="selectedVoiceId"
            :options="voiceOptions"
            :disabled="tts.voicesLoading"
            @update:model-value="onVoiceChange"
          />
          <div v-else class="tts-voice-empty">
            <span>{{ tts.voicesLoading ? t('正在加载音色…') : (voiceError || t('未检测到可用音色')) }}</span>
          </div>
          <div class="tts-voice-actions">
            <MdIconButton
              class="tts-mini-icon-btn"
              :disabled="tts.voicesLoading"
              :title="t('刷新音色')"
              :aria-label="t('刷新音色')"
              @click="loadVoices"
            >
              <MdIcon name="sync" :size="18" />
            </MdIconButton>
            <button
              type="button"
              class="md-tonal-button tts-preview-btn"
              :disabled="previewBusy"
              @click="runPreview"
            >
              <MdIcon name="volume_up" :size="16" />
              <span>{{ t('试听') }}</span>
            </button>
          </div>
        </div>

        <div v-if="tts.settings.engine === 'system' && previewError" class="tts-row tts-inline-error" role="alert">{{ previewError }}</div>

        <div class="tts-row tts-slider-row">
          <div class="tts-slider-head">
            <span>{{ t('语速') }}</span>
            <span class="tts-tabular">{{ formatFactor(tts.settings.rate) }}×</span>
          </div>
          <MdRange
            class="tts-range"
            :model-value="tts.settings.rate"
            :min="TTS_RATE_MIN"
            :max="TTS_RATE_MAX"
            :step="0.1"
            :value-label="`${formatFactor(tts.settings.rate)}×`"
            :aria-label="t('语速')"
            @update:model-value="val => void tts.updateSettings({ rate: Number(val) })"
          />
        </div>

        <div class="tts-row tts-slider-row">
          <div class="tts-slider-head">
            <span>{{ t('音调') }}</span>
            <span class="tts-tabular">{{ formatFactor(tts.settings.pitch) }}×</span>
          </div>
          <MdRange
            class="tts-range"
            :model-value="tts.settings.pitch"
            :min="TTS_PITCH_MIN"
            :max="TTS_PITCH_MAX"
            :step="0.1"
            :value-label="`${formatFactor(tts.settings.pitch)}×`"
            :aria-label="t('音调')"
            @update:model-value="val => void tts.updateSettings({ pitch: Number(val) })"
          />
        </div>

        <div class="tts-row tts-slider-row">
          <div class="tts-slider-head">
            <span>{{ t('音量') }}</span>
            <span class="tts-tabular">{{ Math.round(tts.settings.volume * 100) }}%</span>
          </div>
          <MdRange
            class="tts-range"
            :model-value="tts.settings.volume"
            :min="TTS_VOLUME_MIN"
            :max="TTS_VOLUME_MAX"
            :step="0.05"
            :value-label="`${Math.round(tts.settings.volume * 100)}%`"
            :aria-label="t('音量')"
            @update:model-value="val => void tts.updateSettings({ volume: Number(val) })"
          />
        </div>

        <div class="tts-row tts-switch-row">
          <MdSwitch
            :model-value="tts.settings.preferRubyText"
            @update:model-value="val => void tts.updateSettings({ preferRubyText: Boolean(val) })"
          >{{ t('优先朗读注音文本') }}</MdSwitch>
        </div>
      </section>
    </template>

    <template v-else>
      <h3 class="tts-group-label">{{ t('语音') }}</h3>
      <section class="tts-card">
        <div class="tts-row tts-engine-row">
          <MdSegmentedControl
            class="tts-segment"
            :model-value="tts.settings.engine"
            :options="engineOptions"
            :aria-label="t('朗读引擎')"
            @update:model-value="onEngineChange"
          />
        </div>

        <div v-if="tts.settings.engine === 'system'" class="tts-row tts-drawer-select-row">
          <SettingsSelectRow
            v-if="voiceOptions.length"
            :label="t('音色')"
            :model-value="selectedVoiceId"
            :options="voiceOptions"
            :disabled="tts.voicesLoading"
            @update:model-value="onVoiceChange"
          />
          <div v-else class="tts-voice-empty">
            <span>{{ tts.voicesLoading ? t('正在加载音色…') : (voiceError || t('未检测到可用音色')) }}</span>
          </div>
        </div>

        <div v-else class="tts-row tts-drawer-select-row">
          <SettingsSelectRow
            v-if="presetSelectOptions.length"
            :label="t('HTTP 预设')"
            :model-value="selectedPresetId"
            :options="presetSelectOptions"
            @update:model-value="onSelectPreset"
          />
          <div v-else class="tts-http-empty">
            <span>{{ t('尚未配置 HTTP TTS 预设') }}</span>
            <button type="button" class="md-tonal-button tts-http-empty-btn" @click="openMoreSettings">
              {{ t('前往配置 HTTP 预设') }}
            </button>
          </div>
        </div>

        <div class="tts-row tts-slider-row">
          <div class="tts-slider-head">
            <span>{{ t('语速') }}</span>
            <span class="tts-tabular">{{ formatFactor(tts.settings.rate) }}×</span>
          </div>
          <MdRange
            class="tts-range"
            :model-value="tts.settings.rate"
            :min="TTS_RATE_MIN"
            :max="TTS_RATE_MAX"
            :step="0.1"
            :value-label="`${formatFactor(tts.settings.rate)}×`"
            :aria-label="t('语速')"
            @update:model-value="val => void tts.updateSettings({ rate: Number(val) })"
          />
        </div>

        <div class="tts-row tts-slider-row">
          <div class="tts-slider-head">
            <span>{{ t('音量') }}</span>
            <span class="tts-tabular">{{ Math.round(tts.settings.volume * 100) }}%</span>
          </div>
          <MdRange
            class="tts-range"
            :model-value="tts.settings.volume"
            :min="TTS_VOLUME_MIN"
            :max="TTS_VOLUME_MAX"
            :step="0.05"
            :value-label="`${Math.round(tts.settings.volume * 100)}%`"
            :aria-label="t('音量')"
            @update:model-value="val => void tts.updateSettings({ volume: Number(val) })"
          />
        </div>
      </section>
    </template>

    <template v-if="!settingsOnly">
      <h3 class="tts-group-label">
        <span>{{ t('定时关闭') }}</span>
        <span v-if="sleepCountdownText" class="tts-group-meta tts-tabular">{{ sleepCountdownText }}</span>
      </h3>
      <section class="tts-card tts-card-pad">
        <MdSegmentedControl
          class="tts-segment tts-sleep-segment"
          :model-value="tts.sleepTimerMode"
          :options="sleepOptions"
          :aria-label="t('定时关闭')"
          @update:model-value="val => tts.setSleepTimer(val as TtsSleepTimerMode)"
        />
      </section>
    </template>

    <template v-if="settingsOnly && tts.settings.engine === 'http'">
      <h3 class="tts-group-label">{{ t('HTTP TTS 预设') }}</h3>
      <section class="tts-card tts-http-card">
        <div class="tts-http-head">
          <SettingsSelectRow
            v-if="presetSelectOptions.length"
            :label="t('当前预设')"
            :model-value="draft.id"
            :options="presetSelectOptions"
            @update:model-value="onSelectPreset"
          />
          <div class="tts-http-preset-actions">
            <button type="button" class="md-text-button tts-action-link" @click="createNewPreset">
              <MdIcon name="add" :size="16" />
              <span>{{ t('新建预设') }}</span>
            </button>
            <button
              v-if="tts.presets.length > 0"
              type="button"
              class="md-text-button tts-action-link is-danger"
              @click="removeCurrentPreset"
            >
              <MdIcon name="delete" :size="16" />
              <span>{{ t('删除预设') }}</span>
            </button>
          </div>
        </div>

        <div class="tts-row tts-http-form">
          <MdSegmentedControl
            class="tts-segment"
            :model-value="draft.mode"
            :options="httpModeOptions"
            :aria-label="t('请求模式')"
            @update:model-value="val => { draft.mode = val as TtsHttpPresetMode; }"
          />

          <label class="tts-field">
            <span class="tts-field-label">{{ t('预设名称') }}</span>
            <input v-model="draft.name" type="text" class="tts-input" :placeholder="t('例如：OpenAI 语音')" />
          </label>

          <label class="tts-field">
            <span class="tts-field-label">{{ draft.mode === 'openai' ? 'Base URL' : 'URL' }}</span>
            <input
              v-model="draft.baseUrl"
              type="url"
              class="tts-input"
              :placeholder="draft.mode === 'openai' ? 'https://api.openai.com/v1' : 'https://example.com/tts?text={{text}}'"
            />
          </label>

          <template v-if="draft.mode === 'openai'">
            <label class="tts-field">
              <span class="tts-field-label">API Key</span>
              <div class="tts-input-with-action">
                <input
                  v-model="draft.apiKey"
                  :type="showApiKey ? 'text' : 'password'"
                  class="tts-input"
                  autocomplete="off"
                  placeholder="sk-..."
                />
                <MdIconButton
                  class="tts-key-toggle"
                  :aria-label="showApiKey ? t('隐藏密钥') : t('显示密钥')"
                  @click="showApiKey = !showApiKey"
                >
                  <MdIcon :name="showApiKey ? 'visibility_off' : 'visibility'" :size="18" />
                </MdIconButton>
              </div>
            </label>

            <div class="tts-field-grid">
              <label class="tts-field">
                <span class="tts-field-label">Model</span>
                <input v-model="draft.model" type="text" class="tts-input" placeholder="gpt-4o-mini-tts" />
              </label>
              <label class="tts-field">
                <span class="tts-field-label">Voice</span>
                <input v-model="draft.voice" type="text" class="tts-input" placeholder="alloy" />
              </label>
            </div>

            <label class="tts-field">
              <span class="tts-field-label">Format</span>
              <input v-model="draft.responseFormat" type="text" class="tts-input" placeholder="mp3" />
            </label>
          </template>

          <template v-else>
            <div class="tts-field-grid">
              <label class="tts-field">
                <span class="tts-field-label">{{ t('请求方法') }}</span>
                <select v-model="draft.method" class="tts-input">
                  <option value="POST">POST</option>
                  <option value="GET">GET</option>
                  <option value="PUT">PUT</option>
                </select>
              </label>
              <label class="tts-field">
                <span class="tts-field-label">{{ t('超时 (ms)') }}</span>
                <input v-model.number="draft.timeoutMs" type="number" min="1000" max="120000" step="1000" class="tts-input tts-tabular" />
              </label>
            </div>

            <label class="tts-field">
              <span class="tts-field-label">Headers JSON</span>
              <textarea
                v-model="draft.headersJson"
                rows="3"
                class="tts-input tts-textarea tts-mono"
                placeholder='{"Authorization": "Bearer {{apiKey}}"}'
              ></textarea>
            </label>

            <label class="tts-field">
              <span class="tts-field-label">Body JSON Template</span>
              <textarea
                v-model="draft.bodyTemplate"
                rows="4"
                class="tts-input tts-textarea tts-mono"
                placeholder='{"input": "{{text}}", "voice": "{{voice}}", "speed": {{speed}}, "model": "{{model}}", "format": "{{format}}"}'
              ></textarea>
              <span class="tts-field-hint">{{ t('支持变量：') }}<code>&#123;&#123;text&#125;&#125;</code> / <code>&#123;&#123;voice&#125;&#125;</code> / <code>&#123;&#123;speed&#125;&#125;</code> / <code>&#123;&#123;model&#125;&#125;</code> / <code>&#123;&#123;format&#125;&#125;</code></span>
            </label>
          </template>

          <div class="tts-http-footer">
            <button type="button" class="md-tonal-button tts-footer-btn" :disabled="previewBusy" @click="saveAndPreview">
              <MdIcon name="volume_up" :size="16" />
              <span>{{ t('试听') }}</span>
            </button>
            <button type="button" class="md-tonal-button tts-footer-btn" @click="saveCurrentPreset">
              <MdIcon name="check" :size="16" />
              <span>{{ t('保存预设') }}</span>
            </button>
          </div>
          <p v-if="presetSavedNotice" class="tts-saved-hint">{{ t('预设已保存') }}</p>
        </div>
      </section>
    </template>

    <button
      v-if="!settingsOnly"
      type="button"
      class="md-text-button tts-more-settings-btn"
      @click="openMoreSettings"
    >
      {{ t('更多听书设置') }}
    </button>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 听书设置与控制内容组件（单一源）
   ----------------------------------------------------------------------------
   供 ReaderTtsDrawer（桌面右侧浮层 / 手机底部抽屉）等容器复用；暴露
   primaryAction / runPrimaryAction / focusInitial 以符合双端浮层约定。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import { useI18n } from '../composables/useI18n.ts';
import {
  TTS_PITCH_MAX,
  TTS_PITCH_MIN,
  TTS_RATE_MAX,
  TTS_RATE_MIN,
  TTS_VOLUME_MAX,
  TTS_VOLUME_MIN,
  createDefaultHttpPreset
} from '../services/ttsSettings.ts';
import type {
  TtsEngineKind,
  TtsHttpPreset,
  TtsHttpPresetMode,
  TtsSleepTimerMode
} from '../services/ttsTypes.ts';
import { formatTtsError } from '../services/ttsEngines.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdRange from './MdRange.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSwitch from './MdSwitch.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';

const props = withDefaults(defineProps<{
  settingsOnly?: boolean;
}>(), {
  settingsOnly: false
});

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { t } = useI18n();

const primaryBtnRef = shallowRef<HTMLButtonElement | null>(null);
const showApiKey = ref(false);
const previewBusy = ref(false);
const previewError = ref('');
const voiceError = ref('');
const presetSavedNotice = ref(false);
let savedNoticeTimer: ReturnType<typeof setTimeout> | null = null;

const draft = reactive<TtsHttpPreset>(
  tts.activePreset ? { ...tts.activePreset } : createDefaultHttpPreset()
);

function syncDraftFromPreset(preset: TtsHttpPreset | null) {
  const src = preset ? { ...preset } : createDefaultHttpPreset();
  Object.assign(draft, src);
}

watch(() => tts.activePreset, preset => {
  if (!preset) return;
  if (preset.id !== draft.id) {
    syncDraftFromPreset(preset);
  } else if (!draft.apiKey && preset.apiKey) {
    draft.apiKey = preset.apiKey;
  }
});

const engineOptions = [
  { value: 'system', label: '系统离线' },
  { value: 'http', label: '自定义 HTTP' }
];

const sleepOptions = [
  { value: 'off', label: '关闭' },
  { value: '15m', label: '15 分钟' },
  { value: '30m', label: '30 分钟' },
  { value: '60m', label: '60 分钟' },
  { value: 'chapter', label: '本章' }
];

const httpModeOptions = [
  { value: 'openai', label: 'OpenAI 兼容' },
  { value: 'custom', label: '自定义模板' }
];

const canStartCurrentBook = computed(() => (
  Boolean(reader.currentBook)
  && reader.currentBook?.type !== 'manga'
  && Array.isArray(reader.currentBook?.chapters)
  && reader.currentBook.chapters.length > 0
));

const isCurrentBookActive = computed(() => (
  tts.isActive && Boolean(reader.currentBook?.id) && tts.bookId === reader.currentBook?.id
));

const statusHeading = computed(() => {
  if (tts.status === 'loading') return t('正在准备朗读…');
  if (tts.status === 'playing') return t('正在朗读');
  if (tts.status === 'paused' && tts.isActive) return t('已暂停');
  if (tts.status === 'error') return t('朗读出错');
  return t('准备就绪');
});

const statusSubline = computed(() => {
  if (!tts.isActive) return reader.currentBook?.title || '';
  const parts: string[] = [];
  if (tts.chapterTitle) parts.push(tts.chapterTitle);
  if (tts.segmentsCount > 0) parts.push(`${tts.segmentIndex + 1} / ${tts.segmentsCount}`);
  return parts.join(' · ');
});

const sleepCountdownText = computed(() => {
  if (tts.sleepTimerMode === 'off') return '';
  if (tts.sleepTimerMode === 'chapter') return t('本章结束');
  const totalSec = Math.max(0, Math.ceil(tts.sleepTimerRemainingMs / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
});

const voiceOptions = computed(() => (
  tts.voices.map(v => ({
    value: v.id,
    label: v.lang ? `${v.name} (${v.lang})` : v.name
  }))
));

const selectedVoiceId = computed(() => {
  if (tts.voices.some(v => v.id === tts.settings.voiceId)) return tts.settings.voiceId;
  return tts.voices[0]?.id || '';
});

const presetSelectOptions = computed(() => (
  tts.presets.map(p => ({ value: p.id, label: p.name || 'HTTP TTS' }))
));

const selectedPresetId = computed(() => (
  tts.activePreset?.id || tts.presets[0]?.id || ''
));

const primaryAction = computed(() => {
  if (isCurrentBookActive.value) {
    return tts.isPlaying
      ? { label: t('暂停'), icon: 'pause', variant: 'primary', disabled: false }
      : { label: t('继续朗读'), icon: 'play_arrow', variant: 'primary', disabled: false };
  }
  return { label: t('开始朗读'), icon: 'play_arrow', variant: 'primary', disabled: !canStartCurrentBook.value };
});

function formatFactor(val: number): string {
  return Number(val || 1).toFixed(1);
}

function runPrimaryAction() {
  if (!isCurrentBookActive.value) {
    if (canStartCurrentBook.value) void tts.startFromReader();
    return;
  }
  void tts.togglePlayPause();
}

function focusInitial() {
  primaryBtnRef.value?.focus({ preventScroll: true });
}

async function loadVoices() {
  voiceError.value = '';
  try {
    await tts.refreshVoices();
  } catch (err) {
    voiceError.value = formatTtsError(err);
  }
}

async function onEngineChange(val: string | number) {
  previewError.value = '';
  await tts.updateSettings({ engine: (val === 'http' ? 'http' : 'system') as TtsEngineKind });
  if (props.settingsOnly && val === 'http' && tts.presets.length === 0) {
    const preset = createDefaultHttpPreset();
    syncDraftFromPreset(preset);
  }
}

function openMoreSettings() {
  ui.requestReadingDefaults('tts');
}

function onVoiceChange(val: string | number) {
  void tts.updateSettings({ voiceId: String(val) });
}

async function runPreview() {
  if (previewBusy.value) return;
  previewBusy.value = true;
  previewError.value = '';
  try {
    await tts.previewVoice();
  } catch (err) {
    previewError.value = formatTtsError(err);
  } finally {
    previewBusy.value = false;
  }
}

function onSelectPreset(id: string | number) {
  const target = tts.presets.find(item => item.id === String(id));
  if (!target) return;
  syncDraftFromPreset(target);
  void tts.updateSettings({ activePresetId: target.id });
}

function createNewPreset() {
  const next = createDefaultHttpPreset({
    name: `${t('预设')} ${tts.presets.length + 1}`
  });
  syncDraftFromPreset(next);
  tts.savePreset({ ...next });
  void tts.updateSettings({ activePresetId: next.id });
}

function removeCurrentPreset() {
  if (!draft.id) return;
  tts.deletePreset(draft.id);
  syncDraftFromPreset(tts.activePreset);
}

function saveCurrentPreset() {
  const saved: TtsHttpPreset = { ...draft };
  tts.savePreset(saved);
  void tts.updateSettings({ activePresetId: saved.id });
  presetSavedNotice.value = true;
  if (savedNoticeTimer) clearTimeout(savedNoticeTimer);
  savedNoticeTimer = setTimeout(() => { presetSavedNotice.value = false; }, 1800);
}

async function saveAndPreview() {
  saveCurrentPreset();
  await runPreview();
}

onMounted(() => {
  if (tts.settings.engine === 'system' && !tts.voices.length) {
    void loadVoices();
  }
});

watch(() => tts.settings.engine, engine => {
  if (engine === 'system' && !tts.voices.length) {
    void loadVoices();
  }
});

onBeforeUnmount(() => {
  if (savedNoticeTimer) {
    clearTimeout(savedNoticeTimer);
    savedNoticeTimer = null;
  }
});

defineExpose({
  primaryAction,
  runPrimaryAction,
  focusInitial
});
</script>

<style scoped>
.tts-content {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tts-content.is-settings-only {
  gap: 0;
}

.tts-content.is-settings-only .tts-group-label {
  margin: 0 16px 10px;
  font-size: var(--settings-detail-section-title-size, 12px);
}

.tts-content.is-settings-only .tts-card {
  margin-bottom: var(--settings-detail-group-gap, 22px);
  border-radius: var(--settings-detail-card-radius, 20px);
}

.tts-content.is-settings-only .tts-card:last-child {
  margin-bottom: 0;
}

.tts-card {
  overflow: hidden;
  border-radius: 20px;
  background: var(--md-surface);
  color: var(--md-on-surface);
}

.tts-card-pad {
  padding: 12px 14px;
}

.tts-status-card {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tts-status-head {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tts-status-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.tts-status-icon.is-playing {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.tts-status-meta {
  flex: 1;
  min-width: 0;
}

.tts-status-title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}

.tts-status-sub {
  margin: 2px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-status-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 11px;
  font-weight: 600;
}

.tts-excerpt {
  margin: 0;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tts-error-box {
  margin: 0;
  padding: 8px 10px;
  border-radius: 12px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tts-transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  flex-wrap: wrap;
}

.tts-transport-btn {
  width: 34px;
  height: 34px;
  color: var(--md-on-surface);
}

.tts-transport-btn.is-stop {
  color: var(--md-error);
}

.tts-transport-btn:disabled {
  opacity: 0.32;
}

.tts-play-primary {
  min-height: 38px;
  padding: 0 16px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.tts-group-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 8px 10px 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 600;
}

.tts-group-meta {
  font-size: 11px;
  color: var(--md-primary);
}

.tts-segment {
  --md-segmented-bg: var(--md-surface-low);
}

.tts-segment :deep(.md-segmented-option) {
  min-height: 34px;
  font-size: 12px;
}

.tts-sleep-segment :deep(.md-segmented-option) {
  padding-inline: 4px;
  font-size: 11.5px;
}

.tts-row {
  position: relative;
  padding: 10px 14px;
}

.tts-row + .tts-row::before {
  position: absolute;
  top: 0;
  right: 14px;
  left: 14px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
}

.tts-voice-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 14px 10px;
}

.tts-voice-row :deep(.settings-select-row) {
  min-height: 40px;
  padding: 4px 0;
}

.tts-voice-row :deep(.settings-select-label) {
  font-size: 13px;
}

.tts-voice-empty {
  color: var(--md-on-surface-variant);
  font-size: 12px;
  padding: 4px 0;
}

.tts-voice-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

.tts-mini-icon-btn {
  width: 34px;
  height: 34px;
  color: var(--md-on-surface-variant);
}

.tts-preview-btn {
  min-height: 32px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.tts-inline-error {
  color: var(--md-error);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.tts-slider-row {
  padding: 10px 14px 4px;
}

.tts-slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 13px;
  font-weight: 500;
}

.tts-slider-head > span:last-child {
  color: var(--md-on-surface-variant);
  font-size: 12px;
}

.tts-range {
  --md-range-halo: var(--md-surface);
}

.tts-switch-row {
  padding-block: 4px;
  font-size: 13px;
  font-weight: 500;
}

.tts-switch-row :deep(.md-switch-row) {
  min-height: 44px;
}

.tts-http-head {
  padding: 8px 14px 4px;
}

.tts-http-head :deep(.settings-select-row) {
  min-height: 40px;
  padding: 4px 0;
}

.tts-http-preset-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.tts-action-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 32px;
  padding: 0 8px;
  font-size: 12px;
}

.tts-action-link.is-danger {
  color: var(--md-error);
}

.tts-http-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px 14px;
}

.tts-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.tts-field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}

.tts-field-label {
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

.tts-field-hint {
  color: var(--md-on-surface-variant);
  font-size: 10.5px;
  line-height: 1.4;
}

.tts-field-hint code {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 10px;
}

.tts-input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 70%, transparent);
  border-radius: 10px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  font: inherit;
  font-size: 12px;
}

.tts-input:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -1px;
}

.tts-textarea {
  resize: vertical;
  line-height: 1.45;
}

.tts-mono {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 11px;
}

.tts-input-with-action {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tts-key-toggle {
  width: 34px;
  height: 34px;
  flex: none;
  color: var(--md-on-surface-variant);
}

.tts-http-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 4px;
}

.tts-footer-btn {
  min-height: 34px;
  padding: 0 14px;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.tts-saved-hint {
  margin: 0;
  text-align: right;
  color: var(--md-primary);
  font-size: 11px;
}

.tts-tabular {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-variant-numeric: tabular-nums;
}

.tts-engine-row {
  padding: 12px 14px;
}

.tts-drawer-select-row {
  padding: 6px 14px;
}

.tts-drawer-select-row :deep(.settings-select-row) {
  min-height: 40px;
  padding: 4px 0;
}

.tts-drawer-select-row :deep(.settings-select-label) {
  font-size: 13px;
}

.tts-http-empty {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 4px 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}

.tts-http-empty-btn {
  min-height: 32px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.tts-more-settings-btn {
  width: 100%;
  min-height: 40px;
  border-radius: 16px;
  color: var(--md-on-surface-variant);
  font-size: 13px;
}

@media (max-width: 899px) {
  .tts-input {
    font-size: 16px;
  }
  .tts-mono {
    font-size: 12px;
  }
}
</style>
