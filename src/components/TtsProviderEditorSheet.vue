<template>
  <MobileBottomSheet
    ref="sheetRef"
    desktop-side
    tall
    preserve-body-on-resize
    animate-title
    :open="open"
    :resize-page="page"
    :page-direction="pageDirection"
    panel-id="tts-provider-editor"
    title-id="tts-provider-editor-title"
    :title="sheetTitle"
    :close-label="t('关闭提供商编辑面板')"
    :back-label="sheetBackLabel"
    :body-class="sheetBodyClass"
    :footer-class="sheetFooterClass"
    @close="emit('close')"
    @back="handleBack"
    @cancel="handleCancel"
  >
    <template #status>
      <MdIconButton
        v-if="page === 'voices' && canRefreshVoiceList"
        type="button"
        class="tts-header-action"
        :disabled="voiceRefreshBusy"
        :aria-label="t('刷新音色')"
        @click="refreshActiveVoices"
      >
        <MdIcon name="sync" :size="18" />
      </MdIconButton>
    </template>

    <!-- 子页一：选择提供商类型（按本地与免费 / 在线云服务 / 自定义接口分组） -->
    <template v-if="page === 'providers'">
      <template v-for="group in providerGroups" :key="group.id">
        <h3 class="md-mobile-sheet-label">{{ t(group.label) }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack" role="listbox" :aria-label="t(group.label)">
          <button
            v-for="item in group.items"
            :key="item.type"
            type="button"
            role="option"
            class="md-mobile-sheet-row tts-picker-row"
            :class="{ 'is-selected': showProviderCheck && item.type === draft.type }"
            :aria-selected="showProviderCheck && item.type === draft.type"
            @click="selectProviderType(item.type)"
          >
            <TtsProviderBadge
              :type="item.type"
              size="sm"
              class="tts-picker-badge"
              :selected="showProviderCheck && item.type === draft.type"
            />
            <span class="md-mobile-sheet-copy">
              <b>{{ t(item.label) }}</b>
              <small>{{ t(item.tag) }}</small>
            </span>
            <MdIcon
              v-if="showProviderCheck && item.type === draft.type"
              name="check"
              :size="18"
              class="tts-row-check"
            />
            <MdIcon
              v-else
              name="chevron_right"
              :size="18"
              class="tts-row-chevron"
            />
          </button>
        </div>
      </template>
    </template>

    <!-- 子页二：模型选择（在线厂商支持底部直接填写自定义模型 ID） -->
    <template v-else-if="page === 'models'">
      <div v-if="modelOptions.length > 0" class="md-mobile-sheet-card" role="listbox" :aria-label="sheetTitle">
        <button
          v-for="opt in modelOptions"
          :key="opt.value"
          type="button"
          role="option"
          class="tts-voice-option"
          :aria-selected="draft.model === opt.value"
          @click="pickModelOption(opt.value)"
        >
          <span class="tts-voice-option-copy">
            <span class="tts-voice-option-name">{{ opt.label }}</span>
            <small v-if="opt.sub" class="tts-voice-option-sub">{{ opt.sub }}</small>
          </span>
          <MdIcon v-if="draft.model === opt.value" name="check" :size="18" class="tts-row-check" />
        </button>
      </div>
      <div v-else class="md-mobile-sheet-card tts-voice-empty" role="status">
        {{ t('暂无预设模型') }}
      </div>

      <template v-if="canUseCustomModelId">
        <h3 class="md-mobile-sheet-label">{{ t('自定义模型') }}</h3>
        <div class="md-mobile-sheet-card">
          <SheetFieldRow
            id="tts-custom-model-input"
            v-model="customModelInput"
            label="Model ID"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="currentMeta.defaultModel || 'tts-1'"
            @keydown.enter.prevent="applyCustomModelId"
          >
            <template #trailing>
              <button
                type="button"
                class="md-tonal-button tts-custom-apply-btn"
                :disabled="!customModelInput.trim()"
                @click="applyCustomModelId"
              >
                {{ t('使用') }}
              </button>
            </template>
          </SheetFieldRow>
        </div>
      </template>
    </template>

    <!-- 子页三：音色 / 语种选择（在线厂商支持搜索框直接应用自定义 ID） -->
    <template v-else-if="page === 'voices'">
      <div
        v-if="showVoiceLangFilter"
        class="md-mobile-sheet-card tts-voice-filter-card"
      >
        <div class="tts-voice-filter-chips" role="group" :aria-label="t('语种筛选')">
          <button
            v-for="opt in voiceLangFilters"
            :key="opt.value"
            type="button"
            class="md-filter-chip"
            :class="{ 'is-selected': remoteVoiceLang === opt.value }"
            :aria-pressed="remoteVoiceLang === opt.value"
            @click="remoteVoiceLang = opt.value"
          >
            <span class="md-filter-chip-check" aria-hidden="true">
              <MdIcon name="check" :size="18" />
            </span>
            <span>{{ t(opt.label) }}</span>
          </button>
        </div>
      </div>

      <div v-if="remoteVoicesError && isRemoteVoiceMode" class="tts-editor-error" role="alert">
        <MdIcon name="warning" :size="18" />
        <span>{{ remoteVoicesError }}</span>
      </div>

      <div v-if="canApplyVoiceQueryAsCustom" class="md-mobile-sheet-card">
        <button
          type="button"
          class="tts-voice-option"
          @click="pickVoiceOption(voiceQuery.trim())"
        >
          <span class="tts-voice-option-copy">
            <span class="tts-voice-option-name">{{ t('使用自定义音色 ID') }}</span>
            <small class="tts-voice-option-sub tts-mono">{{ voiceQuery.trim() }}</small>
          </span>
          <MdIcon
            :name="draft.voice === voiceQuery.trim() ? 'check' : 'chevron_right'"
            :size="18"
            :class="draft.voice === voiceQuery.trim() ? 'tts-row-check' : 'tts-row-chevron'"
          />
        </button>
      </div>

      <div v-if="voiceRefreshBusy && activeVoiceOptions.length === 0 && !canApplyVoiceQueryAsCustom" class="md-mobile-sheet-card tts-voice-empty" role="status">
        {{ t('正在加载音色…') }}
      </div>
      <div v-else-if="displayedVoiceOptions.length > 0" class="md-mobile-sheet-card" role="listbox" :aria-label="sheetTitle">
        <button
          v-for="opt in displayedVoiceOptions"
          :key="opt.value || '__default__'"
          type="button"
          role="option"
          class="tts-voice-option"
          :aria-selected="isVoiceSelected(opt.value)"
          @click="pickVoiceOption(opt.value)"
        >
          <span class="tts-voice-option-copy">
            <span class="tts-voice-option-name">{{ opt.label }}</span>
            <small v-if="opt.sub" class="tts-voice-option-sub">{{ opt.sub }}</small>
          </span>
          <MdIcon v-if="isVoiceSelected(opt.value)" name="check" :size="18" class="tts-row-check" />
        </button>
      </div>
      <div v-else-if="!canApplyVoiceQueryAsCustom" class="md-mobile-sheet-card tts-voice-empty" role="status">
        {{ voiceEmptyText }}
      </div>
    </template>

    <!-- 主表单页：提供商配置 -->
    <form v-else id="tts-provider-editor-form" class="tts-editor-form" @submit.prevent="onSubmit">
      <!-- 隐藏的文件选择框放在卡片外，避免干扰自动分割线 -->
      <input
        v-if="isMimoVoiceClone"
        ref="mimoAudioInput"
        type="file"
        accept="audio/mpeg,audio/wav,.mp3,.wav"
        class="tts-hidden-file-input"
        @change="onMimoCloneFileChange"
      />

      <!-- 顶部身份卡：提供商类型 + 名称合入同一张白卡 -->
      <div class="md-mobile-sheet-card md-sheet-card-stack">
        <button
          type="button"
          class="md-mobile-sheet-row tts-picker-row"
          @click="openProviderPicker"
        >
          <TtsProviderBadge :type="draft.type" size="sm" class="tts-picker-badge" />
          <span class="md-mobile-sheet-copy">
            <b>{{ t(currentMeta.label) }}</b>
            <small>{{ t(currentMeta.tag) }}</small>
          </span>
          <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
        </button>
        <SheetFieldRow
          id="tts-provider-name"
          v-model="draft.name"
          :label="t('名称')"
          :placeholder="t(currentMeta.defaultName)"
          autocomplete="off"
        />
      </div>

      <!-- 仅非官方接口保留轻提示卡片 -->
      <div v-if="currentMeta.isUnofficial" class="md-mobile-sheet-card md-mobile-sheet-notice" role="note">
        <MdIcon name="info" :size="18" />
        <div class="md-mobile-sheet-copy">
          <b>{{ t('非官方公开接口') }}</b>
          <small>{{ t('朗读正文会发送给服务提供方，接口可能随时变更或限制。') }}</small>
        </div>
      </div>

      <!-- 系统 TTS -->
      <template v-if="draft.type === 'system'">
        <h3 class="md-mobile-sheet-label">{{ t('音色与语调') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('系统音色') }}</b>
              <small>{{ selectedSystemVoiceLabel }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
            <MdSliderField
              :label="t('音调')"
              :value-text="`${formatFactor(draft.pitch)}×`"
              :model-value="draft.pitch"
              :min="TTS_PITCH_MIN"
              :max="TTS_PITCH_MAX"
              :step="0.05"
              :decrease-label="t('降低音调')"
              :increase-label="t('提高音调')"
              @update:model-value="v => draft.pitch = v"
            />
          </div>
        </div>
      </template>

      <!-- 谷歌翻译免 Key 公开接口 -->
      <template v-else-if="draft.type === 'google-translate'">
        <h3 class="md-mobile-sheet-label">{{ t('语种与语速') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('朗读语种') }}</b>
              <small>{{ selectedGoogleTranslateLabel }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
          </div>
        </div>
      </template>

      <!-- Kokoro 本地离线模型（桌面端 sherpa-onnx） -->
      <template v-else-if="draft.type === 'local-kokoro'">
        <h3 class="md-mobile-sheet-label">{{ t('模型与音色') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openModelPicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('选择模型') }}</b>
              <small>{{ selectedModelSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('选择音色') }}</b>
              <small>{{ selectedLocalKokoroVoiceSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
        </div>

        <div
          v-if="localKokoroNotInstalled"
          class="md-mobile-sheet-card md-mobile-sheet-notice tts-local-install-notice"
          role="note"
        >
          <MdIcon name="download" :size="18" />
          <div class="md-mobile-sheet-copy">
            <b>{{ t('当前模型尚未安装') }}</b>
          </div>
          <button
            type="button"
            class="md-tonal-button tts-local-inline-btn"
            :disabled="Boolean(tts.localTtsInstallingId)"
            @click="installSelectedLocalModel"
          >
            <MdStableLabel
              :label="tts.localTtsInstallingId === draft.model ? t('下载中…') : t('下载安装')"
              :candidates="[t('下载中…'), t('下载安装')]"
            />
          </button>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('语音参数') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
          </div>
          <div class="tts-switch-row">
            <MdSwitch
              class="tts-prosody-switch"
              :model-value="draft.consistentProsody"
              @update:model-value="v => draft.consistentProsody = Boolean(v)"
            >
              <span class="tts-prosody-switch-label">{{ t('保持跨段语气连贯') }}</span>
            </MdSwitch>
          </div>
        </div>
      </template>

      <!-- Qwen3-TTS 本地旗舰模型（桌面端 llama.cpp Sidecar） -->
      <template v-else-if="draft.type === 'local-qwen3'">
        <h3 class="md-mobile-sheet-label">{{ t('模型与音色') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openModelPicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('选择模型') }}</b>
              <small>{{ selectedModelSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('朗读语种') }}</b>
              <small>{{ selectedLocalQwenLangSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
        </div>

        <div
          v-if="localQwenUnsupported"
          class="md-mobile-sheet-card md-mobile-sheet-notice tts-local-install-notice"
          role="note"
        >
          <MdIcon name="info" :size="18" />
          <div class="md-mobile-sheet-copy">
            <b>{{ t('当前系统架构暂无预编译运行时') }}</b>
          </div>
        </div>
        <div
          v-else-if="localQwenNotInstalled"
          class="md-mobile-sheet-card md-mobile-sheet-notice tts-local-install-notice"
          role="note"
        >
          <MdIcon name="download" :size="18" />
          <div class="md-mobile-sheet-copy">
            <b>{{ t('当前模型尚未安装') }}</b>
          </div>
          <button
            type="button"
            class="md-tonal-button tts-local-inline-btn"
            :disabled="Boolean(tts.localTtsInstallingId)"
            @click="installSelectedLocalModel"
          >
            <MdStableLabel
              :label="tts.localTtsInstallingId === draft.model ? t('下载中…') : t('下载安装')"
              :candidates="[t('下载中…'), t('下载安装')]"
            />
          </button>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('参考音克隆') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-local-ref-row">
            <button
              type="button"
              class="md-mobile-sheet-row tts-select-row tts-local-ref-pick"
              @click="onPickLocalQwenRefAudio"
            >
              <span class="md-mobile-sheet-copy">
                <b>{{ t('参考音频（WAV / MP3）') }}</b>
                <small>{{ draft.refAudioPath || t('点击选择 3–15 秒清晰人声') }}</small>
              </span>
              <MdIcon name="upload_file" :size="18" class="tts-row-chevron" />
            </button>
            <MdIconButton
              v-if="draft.refAudioPath"
              type="button"
              class="tts-local-ref-clear"
              :aria-label="t('清除参考音频')"
              @click="clearLocalQwenRefAudio"
            >
              <MdIcon name="close" :size="17" />
            </MdIconButton>
          </div>
          <SheetFieldRow
            id="tts-qwen3-ref-text"
            v-model="draft.promptText"
            :label="t('参考音频原文')"
            :placeholder="t('可选 · 填写后启用 ICL 高保真克隆')"
            autocomplete="off"
          />
          <p v-if="!draft.refAudioPath" class="tts-card-footnote">
            {{ t('未提供参考音频时音色可能随段落波动，建议选取 3–15 秒清晰人声。') }}
          </p>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('语音参数') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
          </div>
          <div class="tts-switch-row">
            <MdSwitch
              class="tts-prosody-switch"
              :model-value="draft.consistentProsody"
              @update:model-value="v => draft.consistentProsody = Boolean(v)"
            >
              <span class="tts-prosody-switch-label">{{ t('保持跨段语气连贯') }}</span>
            </MdSwitch>
          </div>
        </div>
      </template>

      <!-- GPT-SoVITS 本地自托管 -->
      <template v-else-if="draft.type === 'gpt-sovits'">
        <h3 class="md-mobile-sheet-label">{{ t('本地服务配置') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <SheetFieldRow
            id="tts-sovits-url"
            v-model="draft.baseUrl"
            label="URL"
            type="url"
            inputmode="url"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            placeholder="http://127.0.0.1:9880/tts"
          />
          <SheetFieldRow
            id="tts-sovits-ref-audio"
            v-model="draft.refAudioPath"
            :label="t('参考音频路径')"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            placeholder="/path/to/reference.wav"
          />
          <SheetFieldRow
            id="tts-sovits-prompt-text"
            v-model="draft.promptText"
            :label="t('参考提示文本')"
            :placeholder="t('可选')"
            autocomplete="off"
          />
          <button
            v-if="hasSuggestedVoices"
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('常用语种') }}</b>
              <small>{{ selectedVoiceSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <div class="tts-split-row">
            <SheetFieldRow
              id="tts-sovits-voice"
              v-model="draft.voice"
              :label="t('正文语种')"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              placeholder="zh"
            />
            <SheetFieldRow
              id="tts-sovits-prompt-lang"
              v-model="draft.promptLang"
              :label="t('提示语种')"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              placeholder="zh"
            />
          </div>
          <SheetFieldRow
            id="tts-sovits-format"
            v-model="draft.responseFormat"
            :label="t('输出格式')"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            placeholder="wav"
          />
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('语音参数') }}</h3>
        <div class="md-mobile-sheet-card">
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
          </div>
        </div>
      </template>

      <!-- 自定义 HTTP -->
      <template v-else-if="draft.type === 'custom'">
        <h3 class="md-mobile-sheet-label">{{ t('连接与鉴权') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <SheetFieldRow
            id="tts-provider-url"
            v-model="draft.baseUrl"
            label="URL"
            type="url"
            inputmode="url"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="urlPlaceholder"
          />
          <SheetFieldRow
            id="tts-provider-apikey"
            v-model="draft.apiKey"
            :label="apiKeyLabel"
            :type="showApiKey ? 'text' : 'password'"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="apiKeyPlaceholder"
          >
            <template #trailing>
              <MdIconButton
                type="button"
                class="tts-secret-toggle"
                :aria-label="showApiKey ? t('隐藏密钥') : t('显示密钥')"
                :aria-pressed="showApiKey"
                @click="showApiKey = !showApiKey"
              >
                <MdIcon :name="showApiKey ? 'visibility_off' : 'visibility'" :size="19" />
              </MdIconButton>
            </template>
          </SheetFieldRow>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('请求参数') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-method-row">
            <span class="tts-method-label">{{ t('请求方法') }}</span>
            <MdSegmentedControl
              class="tts-method-segmented"
              :model-value="draft.method"
              :options="httpMethodOptions"
              :aria-label="t('请求方法')"
              @update:model-value="v => draft.method = v as TtsHttpMethod"
            />
          </div>
          <div class="tts-split-row">
            <SheetFieldRow
              id="tts-custom-timeout"
              :model-value="draft.timeoutMs"
              :label="t('超时')"
              type="number"
              inputmode="numeric"
              suffix="ms"
              tabular-nums
              :min="1000"
              :max="120000"
              :step="1000"
              @update:model-value="onTimeoutInput"
            />
            <SheetFieldRow
              id="tts-provider-format"
              v-model="draft.responseFormat"
              :label="t('输出格式')"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              :placeholder="currentMeta.defaultFormat || 'mp3'"
            />
          </div>
          <div class="tts-split-row">
            <SheetFieldRow
              id="tts-provider-model"
              v-model="draft.model"
              label="Model"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              :placeholder="currentMeta.defaultModel"
            />
            <SheetFieldRow
              id="tts-provider-voice"
              v-model="draft.voice"
              label="Voice"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              :placeholder="voicePlaceholder"
            />
          </div>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('请求模板') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <SheetFieldRow
            id="tts-custom-headers"
            v-model="draft.headersJson"
            label="Headers JSON"
            multiline
            :rows="3"
            monospace
            :spellcheck="false"
            placeholder='{"Authorization": "Bearer {{apiKey}}"}'
          />
          <SheetFieldRow
            id="tts-custom-body"
            v-model="draft.bodyTemplate"
            label="Body JSON Template"
            multiline
            :rows="4"
            monospace
            :spellcheck="false"
            placeholder='{"input": "{{text}}", "voice": "{{voice}}", "speed": {{speed}}, "model": "{{model}}", "format": "{{format}}"}'
            :hint="customTemplateHint"
          />
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('语音参数') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />
          </div>
          <div class="tts-switch-row">
            <MdSwitch
              class="tts-prosody-switch"
              :model-value="draft.consistentProsody"
              @update:model-value="v => draft.consistentProsody = Boolean(v)"
            >
              <span class="tts-prosody-switch-label">{{ t('保持跨段语气连贯') }}</span>
            </MdSwitch>
          </div>
        </div>
      </template>

      <!-- 在线云服务 -->
      <template v-else>
        <h3 class="md-mobile-sheet-label">
          {{ t('连接与鉴权') }}
          <MdInfoHint v-if="showOnlineNotice" :label="t('连接与鉴权')">
            {{ t('在线服务：朗读的正文会发送给服务提供方。') }}
          </MdInfoHint>
        </h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <SheetFieldRow
            v-if="draft.type === 'azure'"
            id="tts-azure-region"
            v-model="draft.region"
            label="Region"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            placeholder="eastasia"
          />

          <SheetFieldRow
            id="tts-provider-apikey"
            v-model="draft.apiKey"
            :label="apiKeyLabel"
            :type="showApiKey ? 'text' : 'password'"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="apiKeyPlaceholder"
          >
            <template #trailing>
              <MdIconButton
                type="button"
                class="tts-secret-toggle"
                :aria-label="showApiKey ? t('隐藏密钥') : t('显示密钥')"
                :aria-pressed="showApiKey"
                @click="showApiKey = !showApiKey"
              >
                <MdIcon :name="showApiKey ? 'visibility_off' : 'visibility'" :size="19" />
              </MdIconButton>
            </template>
          </SheetFieldRow>

          <div v-if="draft.type === 'volcengine'" class="tts-split-row">
            <SheetFieldRow
              id="tts-volc-appid"
              v-model="draft.appId"
              label="App ID"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              monospace
              placeholder="1234567890"
            />
            <SheetFieldRow
              id="tts-volc-cluster"
              v-model="draft.cluster"
              label="Cluster"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              monospace
              placeholder="volcano_tts"
            />
          </div>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('模型与音色') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            v-if="showModelField && hasSuggestedModels"
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openModelPicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('模型') }}</b>
              <small>{{ selectedModelSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <SheetFieldRow
            v-else-if="showModelField"
            id="tts-provider-model"
            v-model="draft.model"
            :label="modelFieldLabel"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="currentMeta.defaultModel"
          />

          <button
            v-if="canPickVoice"
            type="button"
            class="md-mobile-sheet-row tts-select-row"
            @click="openVoicePicker"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('音色') }}</b>
              <small>{{ selectedVoiceSummary }}</small>
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-row-chevron" />
          </button>
          <SheetFieldRow
            v-else-if="showVoiceField"
            id="tts-provider-voice"
            v-model="draft.voice"
            :label="voiceFieldLabel"
            autocomplete="off"
            autocapitalize="off"
            :spellcheck="false"
            monospace
            :placeholder="voicePlaceholder"
          />

          <div v-if="isMimoVoiceClone" class="tts-local-ref-row">
            <button
              type="button"
              class="md-mobile-sheet-row tts-select-row tts-local-ref-pick"
              @click="mimoAudioInput?.click()"
            >
              <span class="md-mobile-sheet-copy">
                <b>{{ t('参考音频') }}</b>
                <small>
                  {{ hasMimoCloneAudio
                    ? t('已加载参考音频（约 {0} KB）· 点击更换', { 0: mimoCloneAudioSizeKb })
                    : t('点击选择 5–15 秒 MP3 / WAV 片段（≤ 1.2 MB）') }}
                </small>
              </span>
              <MdIcon name="upload_file" :size="18" class="tts-row-chevron" />
            </button>
            <MdIconButton
              v-if="hasMimoCloneAudio"
              type="button"
              class="tts-local-ref-clear"
              :aria-label="t('移除参考音频')"
              @click="clearMimoCloneAudio"
            >
              <MdIcon name="close" :size="17" />
            </MdIconButton>
          </div>

          <SheetFieldRow
            v-if="draft.type === 'mimo' || draft.type === 'gemini' || draft.type === 'openai'"
            id="tts-style-prompt"
            v-model="draft.stylePrompt"
            :multiline="isMimoVoiceDesign"
            :rows="isMimoVoiceDesign ? 3 : undefined"
            :label="isMimoVoiceDesign ? t('音色描述（必填）') : t('语气 / 风格提示')"
            autocomplete="off"
            :placeholder="isMimoVoiceDesign
              ? t('例如：清亮微甜的中高音少女声，语速轻快自然')
              : t('留空默认平稳连贯旁白（可选）')"
          />
        </div>

        <div v-if="hasAdvancedOnlineFields" class="md-mobile-sheet-card md-sheet-card-stack">
          <button
            type="button"
            class="md-mobile-sheet-row tts-select-row tts-advanced-toggle"
            :aria-expanded="advancedOpen"
            @click="advancedOpen = !advancedOpen"
          >
            <span class="md-mobile-sheet-copy">
              <b>{{ t('高级选项') }}</b>
              <small v-if="advancedOnlineSummary">{{ advancedOnlineSummary }}</small>
            </span>
            <MdIcon
              name="expand_more"
              :size="20"
              class="tts-row-chevron tts-advanced-chevron"
              :class="{ 'is-open': advancedOpen }"
            />
          </button>

          <template v-if="advancedOpen">
            <SheetFieldRow
              v-if="draft.type === 'azure'"
              id="tts-azure-url"
              v-model="draft.baseUrl"
              :label="t('自定义地址')"
              type="url"
              inputmode="url"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              monospace
              :placeholder="t('可选')"
            />
            <SheetFieldRow
              v-else
              id="tts-provider-url"
              v-model="draft.baseUrl"
              label="Base URL"
              type="url"
              inputmode="url"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              monospace
              :placeholder="urlPlaceholder"
            />

            <SheetFieldRow
              v-if="draft.type === 'minimax'"
              id="tts-minimax-groupid"
              v-model="draft.groupId"
              label="Group ID"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              monospace
              :placeholder="t('可选')"
            />

            <SheetFieldRow
              v-if="showFormatField"
              id="tts-provider-format"
              v-model="draft.responseFormat"
              :label="formatFieldLabel"
              autocomplete="off"
              autocapitalize="off"
              :spellcheck="false"
              :placeholder="currentMeta.defaultFormat || 'mp3'"
            />
          </template>
        </div>

        <h3 class="md-mobile-sheet-label">{{ t('语音参数') }}</h3>
        <div class="md-mobile-sheet-card md-sheet-card-stack">
          <div class="tts-sliders-block">
            <MdSliderField
              :label="t('语音速度')"
              :value-text="`${formatFactor(draft.rate)}×`"
              :model-value="draft.rate"
              :min="TTS_RATE_MIN"
              :max="TTS_RATE_MAX"
              :step="0.05"
              :decrease-label="t('降低语速')"
              :increase-label="t('提高语速')"
              @update:model-value="v => draft.rate = v"
            />

            <MdSliderField
              v-if="currentMeta.supportsPitch"
              :label="t('音调')"
              :value-text="`${formatFactor(draft.pitch)}×`"
              :model-value="draft.pitch"
              :min="TTS_PITCH_MIN"
              :max="TTS_PITCH_MAX"
              :step="0.05"
              :decrease-label="t('降低音调')"
              :increase-label="t('提高音调')"
              @update:model-value="v => draft.pitch = v"
            />
          </div>

          <div class="tts-switch-row">
            <MdSwitch
              class="tts-prosody-switch"
              :model-value="draft.consistentProsody"
              @update:model-value="v => draft.consistentProsody = Boolean(v)"
            >
              <span class="tts-prosody-switch-label">{{ t('保持跨段语气连贯') }}</span>
            </MdSwitch>
          </div>
        </div>
      </template>

    </form>

    <template #footer>
      <div v-if="page === 'form'" class="md-sheet-icon-actions">
        <MdTooltip :label="previewBusy ? t('试听中…') : t('测试语音')" placement="top">
          <MdIconButton
            type="button"
            class="md-sheet-icon-action is-surface"
            :disabled="previewBusy"
            :aria-label="previewBusy ? t('试听中…') : t('测试语音')"
            @click="runTest"
          >
            <MdIcon name="volume_up" :size="19" />
          </MdIconButton>
        </MdTooltip>
        <MdTooltip :label="isEditing ? t('保存') : t('添加')" placement="top">
          <MdIconButton
            type="submit"
            form="tts-provider-editor-form"
            class="md-sheet-icon-action is-primary"
            :aria-label="isEditing ? t('保存') : t('添加')"
          >
            <MdIcon name="check" :size="20" />
          </MdIconButton>
        </MdTooltip>
      </div>

      <div v-else-if="page === 'voices'" class="tts-voice-search">
        <MdIcon name="search" :size="20" />
        <input
          ref="voiceSearchInput"
          v-model="voiceQuery"
          type="search"
          :placeholder="draft.type === 'google-translate' ? t('搜索语种') : t('搜索音色')"
          :aria-label="draft.type === 'google-translate' ? t('搜索朗读语种') : t('搜索可用音色')"
          autocomplete="off"
          @keydown.enter.prevent="onVoiceSearchEnter"
        />
        <MdIconButton
          v-if="voiceQuery"
          type="button"
          preserve-user-activation
          class="tts-voice-search-clear"
          :aria-label="t('清除搜索')"
          @click="clearVoiceSearch"
        >
          <MdIcon name="close" :size="18" />
        </MdIconButton>
      </div>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 添加 / 编辑 TTS 提供商双端浮层
   ----------------------------------------------------------------------------
   路线 A「分组白卡内嵌一体行」规范：
   - 统一采用外置 .md-mobile-sheet-label + .md-mobile-sheet-card + SheetFieldRow，
     卡片内以 CSS 自动内缩分割线衔接输入行、选择行与开关，消除盒中盒嵌套。
   - 复用 MobileBottomSheet 二级子页导航实现提供商、模型与音色/语种选择，
     在线厂商可在二级页直接输入自定义 Model ID / Voice ID。
   ========================================================================== */

import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { toast } from '../services/toast.ts';
import { formatTtsError } from '../services/ttsEngines.ts';
import {
  GOOGLE_TRANSLATE_VOICES,
  TTS_PROVIDER_CATALOG,
  createDefaultProvider,
  getProviderCatalogItem,
  isAudioDataUri,
  isMimoVoiceCloneModel,
  isMimoVoiceDesignModel,
  isProviderRemoteOnline,
  normalizeProvider,
  type TtsProviderCatalogItem
} from '../services/ttsProviders.ts';
import {
  TTS_PITCH_MAX,
  TTS_PITCH_MIN,
  TTS_RATE_MAX,
  TTS_RATE_MIN
} from '../services/ttsConstraints.ts';
import {
  QWEN3_TTS_LANG_OPTIONS,
  getLocalKokoroVoices,
  getLocalTtsModelMeta,
  pickLocalTtsRefAudio,
  type LocalTtsModelId
} from '../services/ttsLocalModels.ts';
import type { TtsHttpMethod, TtsProvider, TtsProviderType, TtsVoiceInfo } from '../services/ttsTypes.ts';
import { useTtsStore } from '../stores/tts.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSliderField from './MdSliderField.vue';
import MdStableLabel from './MdStableLabel.vue';
import MdSwitch from './MdSwitch.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SheetFieldRow from './SheetFieldRow.vue';
import MdTooltip from './MdTooltip.vue';
import TtsProviderBadge from './TtsProviderBadge.vue';

type EditorPage = 'providers' | 'form' | 'models' | 'voices';

interface VoiceListItem {
  value: string;
  label: string;
  sub?: string;
  searchKey: string;
}

const LOCAL_AND_FREE_TYPES: readonly TtsProviderType[] = ['system', 'local-kokoro', 'local-qwen3', 'gpt-sovits', 'google-translate'];
const CUSTOM_TYPES: readonly TtsProviderType[] = ['custom'];

const props = defineProps<{
  open: boolean;
  provider: TtsProvider | null;
}>();

const emit = defineEmits<{
  close: [];
  saved: [provider: TtsProvider];
}>();

const tts = useTtsStore();
const { t } = useI18n();

const sheetRef = shallowRef<InstanceType<typeof MobileBottomSheet> | null>(null);
const voiceSearchInput = shallowRef<HTMLInputElement | null>(null);
const mimoAudioInput = shallowRef<HTMLInputElement | null>(null);

const page = ref<EditorPage>('form');
const pageDirection = ref<'forward' | 'backward'>('forward');
const providerPickerReturnToForm = ref(false);
const showApiKey = ref(false);
const advancedOpen = ref(false);
const customModelInput = ref('');
const previewBusy = ref(false);
const editorError = ref('');

watch(editorError, (msg) => {
  if (msg) toast.error(msg, { id: 'tts-editor-error' });
  else toast.dismiss('tts-editor-error');
});
const remoteVoices = shallowRef<TtsVoiceInfo[]>([]);
const remoteVoicesLoading = ref(false);
const remoteVoicesError = ref('');
const remoteVoiceLang = ref('all');
const voiceQuery = ref('');

const httpMethodOptions: { value: TtsHttpMethod; label: string }[] = [
  { value: 'POST', label: 'POST' },
  { value: 'GET', label: 'GET' },
  { value: 'PUT', label: 'PUT' }
];

const voiceLangFilters = [
  { value: 'all', label: '全部' },
  { value: 'zh', label: '中文' },
  { value: 'ja', label: '日语' },
  { value: 'en', label: '英语' }
];

const draft = ref<TtsProvider>(createDefaultProvider('system'));
const isEditing = computed(() => Boolean(props.provider?.id));
const currentMeta = computed(() => getProviderCatalogItem(draft.value.type));
const showOnlineNotice = computed(() => isProviderRemoteOnline(draft.value) && !currentMeta.value.isUnofficial);
const MIMO_CLONE_MAX_BYTES = 1_200_000;
const isMimoVoiceDesign = computed(() => draft.value.type === 'mimo' && isMimoVoiceDesignModel(draft.value.model));
const isMimoVoiceClone = computed(() => draft.value.type === 'mimo' && isMimoVoiceCloneModel(draft.value.model));
const hasMimoCloneAudio = computed(() => isMimoVoiceClone.value && isAudioDataUri(draft.value.voice));
const mimoCloneAudioSizeKb = computed(() => {
  if (!hasMimoCloneAudio.value) return 0;
  const commaIdx = draft.value.voice.indexOf(',');
  const b64Len = commaIdx >= 0 ? draft.value.voice.slice(commaIdx + 1).replace(/\s+/g, '').length : 0;
  return Math.max(1, Math.round((b64Len * 3) / 4 / 1024));
});

const hasSuggestedModels = computed(() => Boolean(currentMeta.value.suggestedModels?.length));
const hasSuggestedVoices = computed(() => Boolean(currentMeta.value.suggestedVoices?.length));
const showModelField = computed(() => (
  draft.value.type !== 'volcengine' && draft.value.type !== 'azure' && draft.value.type !== 'google-cloud' && draft.value.type !== 'deepseek'
));
const showVoiceField = computed(() => !isMimoVoiceDesign.value && !isMimoVoiceClone.value);
const showFormatField = computed(() => draft.value.type !== 'gemini' && draft.value.type !== 'qwen');
const canPickVoice = computed(() => (
  !isMimoVoiceDesign.value
  && !isMimoVoiceClone.value
  && (hasSuggestedVoices.value || Boolean(currentMeta.value.supportsRemoteVoiceList))
));
const canUseCustomModelId = computed(() => (
  showModelField.value && draft.value.type !== 'local-kokoro' && draft.value.type !== 'local-qwen3'
));
const canUseCustomVoiceId = computed(() => (
  showVoiceField.value
  && draft.value.type !== 'system'
  && draft.value.type !== 'google-translate'
  && draft.value.type !== 'local-kokoro'
  && draft.value.type !== 'local-qwen3'
));
const modelOptions = computed(() => currentMeta.value.suggestedModels ?? []);

const hasAdvancedOnlineFields = computed(() => (
  draft.value.type !== 'system'
  && draft.value.type !== 'google-translate'
  && draft.value.type !== 'local-kokoro'
  && draft.value.type !== 'local-qwen3'
  && draft.value.type !== 'gpt-sovits'
  && draft.value.type !== 'custom'
));

const advancedOnlineSummary = computed(() => {
  if (!hasAdvancedOnlineFields.value) return '';
  const parts: string[] = [];
  const trimmedUrl = draft.value.baseUrl.trim();
  if (draft.value.type === 'azure') {
    if (trimmedUrl) parts.push(t('自定义地址'));
  } else {
    const isCustomUrl = Boolean(trimmedUrl) && trimmedUrl !== currentMeta.value.defaultBaseUrl;
    parts.push(isCustomUrl ? t('自定义地址') : t('默认地址'));
  }
  if (showFormatField.value) {
    parts.push((draft.value.responseFormat || currentMeta.value.defaultFormat || 'mp3').trim());
  }
  if (draft.value.type === 'minimax' && draft.value.groupId.trim()) {
    parts.push('Group ID');
  }
  return parts.join(' · ');
});

const providerGroups = computed(() => {
  const byType = new Map<TtsProviderType, TtsProviderCatalogItem>(
    TTS_PROVIDER_CATALOG.map(item => [item.type, item])
  );
  const pick = (types: readonly TtsProviderType[]) =>
    types.map(type => byType.get(type)).filter((item): item is TtsProviderCatalogItem => Boolean(item));
  const localFree = pick(LOCAL_AND_FREE_TYPES);
  const custom = pick(CUSTOM_TYPES);
  const excluded = new Set<TtsProviderType>([...LOCAL_AND_FREE_TYPES, ...CUSTOM_TYPES]);
  const cloud = TTS_PROVIDER_CATALOG.filter(item => !excluded.has(item.type));
  return [
    { id: 'local', label: '本地与免费', items: localFree },
    { id: 'cloud', label: '在线云服务', items: cloud },
    { id: 'custom', label: '自定义接口', items: custom }
  ];
});

const showProviderCheck = computed(() => isEditing.value || providerPickerReturnToForm.value);

const sheetTitle = computed(() => {
  if (page.value === 'providers') return t('选择提供商');
  if (page.value === 'models') return t('选择模型');
  if (page.value === 'voices') {
    return draft.value.type === 'google-translate' ? t('选择朗读语种') : t('选择音色');
  }
  return isEditing.value ? t('编辑 TTS 提供商') : t('添加 TTS 提供商');
});

const sheetBackLabel = computed(() => {
  if (page.value === 'models' || page.value === 'voices') return t('返回配置');
  if (page.value === 'providers' && providerPickerReturnToForm.value) return t('返回配置');
  return '';
});

const sheetBodyClass = computed(() => (
  page.value === 'voices' ? 'tts-editor-voices-body' : ''
));

const sheetFooterClass = computed(() => {
  if (page.value === 'form') return 'tts-editor-actions-footer';
  if (page.value === 'voices') return 'tts-editor-search-footer';
  return 'is-fade-only';
});

const isRemoteVoiceMode = computed(() => (
  draft.value.type !== 'system' && draft.value.type !== 'google-translate' && Boolean(currentMeta.value.supportsRemoteVoiceList)
));

const canRefreshVoiceList = computed(() => (
  draft.value.type === 'system' || isRemoteVoiceMode.value
));

const voiceRefreshBusy = computed(() => (
  draft.value.type === 'system' ? tts.voicesLoading : remoteVoicesLoading.value
));

function scrollSheetTop() {
  void nextTick(() => {
    if (sheetRef.value?.body) sheetRef.value.body.scrollTop = 0;
  });
}

function loadDraft(source: TtsProvider | null) {
  showApiKey.value = false;
  advancedOpen.value = false;
  customModelInput.value = '';
  editorError.value = '';
  remoteVoices.value = [];
  remoteVoicesError.value = '';
  remoteVoiceLang.value = 'all';
  voiceQuery.value = '';
  pageDirection.value = 'forward';
  const next = source
    ? normalizeProvider(source)
    : createDefaultProvider('system', { name: t('系统 TTS') });
  draft.value = next;
  if (source?.id) {
    page.value = 'form';
    providerPickerReturnToForm.value = false;
  } else {
    page.value = 'providers';
    providerPickerReturnToForm.value = false;
  }
}

watch(
  () => [props.open, props.provider?.id] as const,
  ([isOpen]) => {
    if (!isOpen) return;
    loadDraft(props.provider);
    if (draft.value.type === 'system' && tts.voices.length === 0) {
      void refreshSystemVoices();
    } else if ((draft.value.type === 'local-kokoro' || draft.value.type === 'local-qwen3') && !tts.localTtsStatus) {
      void tts.refreshLocalTtsStatus();
    }
    scrollSheetTop();
  },
  { immediate: true }
);

function openProviderPicker() {
  providerPickerReturnToForm.value = true;
  pageDirection.value = 'forward';
  page.value = 'providers';
}

function openModelPicker() {
  const isCustom = draft.value.model && !modelOptions.value.some(opt => opt.value === draft.value.model);
  customModelInput.value = isCustom ? draft.value.model : '';
  pageDirection.value = 'forward';
  page.value = 'models';
}

function applyCustomModelId() {
  const value = customModelInput.value.trim();
  if (!value) return;
  pickModelOption(value);
}

function pickModelOption(value: string) {
  draft.value.model = value;
  if (draft.value.type === 'local-kokoro') {
    const voices = getLocalKokoroVoices(value);
    if (!voices.some(v => v.value === draft.value.voice)) {
      draft.value.voice = getLocalTtsModelMeta(value).defaultVoice;
    }
  } else if (draft.value.type === 'mimo') {
    if (isMimoVoiceCloneModel(value) && !isAudioDataUri(draft.value.voice)) {
      draft.value.voice = '';
    } else if (
      !isMimoVoiceDesignModel(value)
      && !isMimoVoiceCloneModel(value)
      && (!draft.value.voice || isAudioDataUri(draft.value.voice))
    ) {
      draft.value.voice = currentMeta.value.defaultVoice;
    }
  }
  pageDirection.value = 'backward';
  page.value = 'form';
}

function bytesToBase64Chunked(bytes: Uint8Array): string {
  const chunkSize = 0x4000;
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

async function onMimoCloneFileChange(event: Event) {
  const input = event.target as HTMLInputElement | null;
  const file = input?.files?.[0];
  if (!file) return;
  try {
    const name = file.name.toLowerCase();
    const rawType = file.type.toLowerCase();
    let mime = '';
    if (name.endsWith('.wav') || rawType === 'audio/wav' || rawType === 'audio/x-wav') {
      mime = 'audio/wav';
    } else if (name.endsWith('.mp3') || rawType === 'audio/mpeg' || rawType === 'audio/mp3') {
      mime = 'audio/mpeg';
    } else {
      editorError.value = t('仅支持 MP3 或 WAV 格式的参考音频');
      return;
    }
    if (file.size > MIMO_CLONE_MAX_BYTES) {
      editorError.value = t('参考音频不能超过 1.2 MB，建议使用 5–15 秒 MP3 或 WAV 片段');
      return;
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    draft.value.voice = `data:${mime};base64,${bytesToBase64Chunked(bytes)}`;
    editorError.value = '';
  } catch {
    editorError.value = t('读取参考音频失败');
  } finally {
    if (input) input.value = '';
  }
}

function clearMimoCloneAudio() {
  draft.value.voice = '';
  editorError.value = '';
}

function openVoicePicker() {
  voiceQuery.value = '';
  remoteVoiceLang.value = 'all';
  pageDirection.value = 'forward';
  page.value = 'voices';
  if (draft.value.type === 'system' && tts.voices.length === 0) {
    void refreshSystemVoices();
  } else if (
    isRemoteVoiceMode.value
    && remoteVoices.value.length === 0
    && !remoteVoicesLoading.value
    && draft.value.apiKey.trim()
  ) {
    void loadRemoteVoices();
  }
}

function handleBack() {
  if (page.value === 'models' || page.value === 'voices') {
    pageDirection.value = 'backward';
    page.value = 'form';
    return;
  }
  if (page.value === 'providers' && providerPickerReturnToForm.value) {
    pageDirection.value = 'backward';
    page.value = 'form';
    return;
  }
  emit('close');
}

function handleCancel() {
  if (
    page.value === 'models'
    || page.value === 'voices'
    || (page.value === 'providers' && providerPickerReturnToForm.value)
  ) {
    handleBack();
    return;
  }
  emit('close');
}

function selectProviderType(nextType: TtsProviderType) {
  editorError.value = '';
  advancedOpen.value = false;
  customModelInput.value = '';
  remoteVoices.value = [];
  remoteVoicesError.value = '';
  remoteVoiceLang.value = 'all';
  voiceQuery.value = '';
  const alreadySame = showProviderCheck.value && draft.value.type === nextType;
  if (!alreadySame) {
    const meta = getProviderCatalogItem(nextType);
    const keepId = draft.value.id;
    const keepApiKey = nextType === 'system' || nextType === 'local-kokoro' || nextType === 'local-qwen3' || nextType === 'google-translate' || nextType === 'gpt-sovits' ? '' : draft.value.apiKey;
    const keepRate = draft.value.rate;
    draft.value = createDefaultProvider(nextType, {
      id: keepId,
      name: t(meta.defaultName),
      apiKey: keepApiKey,
      rate: keepRate
    });
  }
  if (nextType === 'system' && tts.voices.length === 0) {
    void refreshSystemVoices();
  } else if ((nextType === 'local-kokoro' || nextType === 'local-qwen3') && !tts.localTtsStatus) {
    void tts.refreshLocalTtsStatus();
  }
  pageDirection.value = providerPickerReturnToForm.value ? 'backward' : 'forward';
  providerPickerReturnToForm.value = true;
  page.value = 'form';
}

const systemVoiceOptions = computed<VoiceListItem[]>(() => {
  if (!tts.voices.length) return [];
  const list: VoiceListItem[] = tts.voices.map(voice => ({
    value: voice.id,
    label: voice.name,
    sub: voice.lang || undefined,
    searchKey: `${voice.name} ${voice.lang} ${voice.id}`.toLocaleLowerCase()
  }));
  const defaultLabel = t('系统默认');
  return [
    { value: '', label: defaultLabel, searchKey: `${defaultLabel} default system`.toLocaleLowerCase() },
    ...list
  ];
});

const googleTranslateOptions = computed<VoiceListItem[]>(() =>
  GOOGLE_TRANSLATE_VOICES.map(opt => {
    const label = t(opt.label);
    return {
      value: opt.value,
      label,
      sub: opt.value,
      searchKey: `${label} ${opt.label} ${opt.value}`.toLocaleLowerCase()
    };
  })
);

function voiceMatchesLang(lang: string | undefined, filter: string): boolean {
  if (filter === 'all') return true;
  const lower = (lang || '').toLowerCase();
  if (!lower) return false;
  if (filter === 'zh') return lower.startsWith('zh') || lower.startsWith('cmn') || lower.startsWith('yue');
  return lower.startsWith(filter);
}

const showVoiceLangFilter = computed(() => {
  if (draft.value.type === 'system' || draft.value.type === 'google-translate' || draft.value.type === 'gpt-sovits' || draft.value.type === 'local-qwen3') {
    return false;
  }
  if (draft.value.type === 'local-kokoro') return true;
  if (isRemoteVoiceMode.value && remoteVoices.value.length > 0) return true;
  return Boolean(currentMeta.value.suggestedVoices?.some(opt => Boolean(opt.lang)));
});

const presetVoiceOptions = computed<VoiceListItem[]>(() => {
  const presets = draft.value.type === 'local-kokoro'
    ? getLocalKokoroVoices(draft.value.model)
    : draft.value.type === 'local-qwen3'
      ? QWEN3_TTS_LANG_OPTIONS
      : (currentMeta.value.suggestedVoices ?? []);
  const filter = showVoiceLangFilter.value ? remoteVoiceLang.value : 'all';
  return presets
    .filter(opt => voiceMatchesLang(opt.lang, filter))
    .map(opt => {
      const subParts = [opt.value !== opt.label ? opt.value : '', opt.sub || ''].filter(Boolean);
      return {
        value: opt.value,
        label: opt.label,
        sub: subParts.length ? subParts.join(' · ') : undefined,
        searchKey: `${opt.label} ${opt.value} ${opt.sub || ''} ${opt.lang || ''}`.toLocaleLowerCase()
      };
    });
});

const remoteVoiceOptions = computed<VoiceListItem[]>(() => {
  const filter = remoteVoiceLang.value;
  const presetMap = new Map(
    (currentMeta.value.suggestedVoices ?? []).map(opt => [opt.value, opt])
  );
  const list = filter === 'all'
    ? remoteVoices.value
    : remoteVoices.value.filter(voice => voiceMatchesLang(voice.lang, filter));
  return list.map(voice => {
    const preset = presetMap.get(voice.id);
    const label = preset ? preset.label : voice.name;
    const subParts = [voice.id, voice.lang || preset?.lang || ''].filter(Boolean);
    return {
      value: voice.id,
      label,
      sub: subParts.join(' · '),
      searchKey: `${label} ${voice.name} ${voice.id} ${voice.lang} ${preset?.sub || ''}`.toLocaleLowerCase()
    };
  });
});

const activeVoiceOptions = computed<VoiceListItem[]>(() => {
  if (draft.value.type === 'system') return systemVoiceOptions.value;
  if (draft.value.type === 'google-translate') return googleTranslateOptions.value;
  if (remoteVoices.value.length > 0) {
    const remoteList = remoteVoiceOptions.value;
    const seen = new Set(remoteList.map(item => item.value));
    const extras = presetVoiceOptions.value.filter(item => !seen.has(item.value));
    return [...remoteList, ...extras];
  }
  return presetVoiceOptions.value;
});

const isCurrentVoiceCustom = computed(() => (
  canUseCustomVoiceId.value
  && Boolean(draft.value.voice.trim())
  && !activeVoiceOptions.value.some(opt => opt.value === draft.value.voice)
));

const normalizedVoiceQuery = computed(() => voiceQuery.value.trim().toLocaleLowerCase());

const canApplyVoiceQueryAsCustom = computed(() => {
  const q = voiceQuery.value.trim();
  return canUseCustomVoiceId.value
    && Boolean(q)
    && !activeVoiceOptions.value.some(opt => opt.value === q);
});

const filteredVoiceOptions = computed<VoiceListItem[]>(() => {
  const q = normalizedVoiceQuery.value;
  if (!q) return activeVoiceOptions.value;
  return activeVoiceOptions.value.filter(item => item.searchKey.includes(q));
});

const displayedVoiceOptions = computed<VoiceListItem[]>(() => {
  if (isCurrentVoiceCustom.value && !normalizedVoiceQuery.value) {
    return [
      {
        value: draft.value.voice,
        label: draft.value.voice,
        sub: t('自定义音色 ID'),
        searchKey: draft.value.voice.toLocaleLowerCase()
      },
      ...filteredVoiceOptions.value
    ];
  }
  return filteredVoiceOptions.value;
});

const voiceEmptyText = computed(() => {
  if (normalizedVoiceQuery.value) {
    return draft.value.type === 'google-translate' ? t('没有找到匹配的语种') : t('没有找到匹配的音色');
  }
  if (draft.value.type === 'system') return t('未检测到可用音色');
  if (showVoiceLangFilter.value && remoteVoiceLang.value !== 'all') {
    return t('当前语种筛选下暂无音色');
  }
  if (isRemoteVoiceMode.value) {
    return remoteVoices.value.length > 0
      ? t('当前语种筛选下暂无音色')
      : t('填写鉴权信息后点击右上角按钮拉取音色');
  }
  return t('暂无可选项');
});

const selectedSystemVoiceLabel = computed(() => {
  if (!draft.value.voiceId) return t('系统默认');
  const matched = tts.voices.find(v => v.id === draft.value.voiceId);
  if (matched) return matched.lang ? `${matched.name} (${matched.lang})` : matched.name;
  return draft.value.voiceId;
});

const selectedGoogleTranslateLabel = computed(() => {
  const matched = GOOGLE_TRANSLATE_VOICES.find(opt => opt.value === draft.value.voice);
  return matched ? `${t(matched.label)} (${matched.value})` : (draft.value.voice || 'zh-CN');
});

const selectedModelSummary = computed(() => {
  const matched = currentMeta.value.suggestedModels?.find(opt => opt.value === draft.value.model);
  if (matched) return matched.sub ? `${matched.label} · ${matched.sub}` : matched.label;
  if (draft.value.model) return draft.value.model;
  return t('共 {0} 个预设模型 · 点击选择', { 0: currentMeta.value.suggestedModels?.length ?? 0 });
});

const selectedLocalKokoroVoiceSummary = computed(() => {
  const voices = getLocalKokoroVoices(draft.value.model);
  const matched = voices.find(v => v.value === draft.value.voice);
  if (matched) return `${matched.label} · ${matched.sub}`;
  return draft.value.voice || getLocalTtsModelMeta(draft.value.model).defaultVoice;
});

const localKokoroNotInstalled = computed(() => {
  if (draft.value.type !== 'local-kokoro') return false;
  if (!tts.localTtsStatus?.supported) return false;
  const entry = tts.localTtsStatus.models.find(m => m.id === draft.value.model);
  return !entry?.installed || !(entry.runtimeInstalled ?? tts.localTtsStatus.runtimeInstalled);
});

const selectedLocalQwenLangSummary = computed(() => {
  const matched = QWEN3_TTS_LANG_OPTIONS.find(v => v.value === draft.value.voice);
  if (matched) return `${t(matched.label)} · ${matched.sub}`;
  return draft.value.voice || t('自动识别语种');
});

const localQwenUnsupported = computed(() => {
  if (draft.value.type !== 'local-qwen3') return false;
  if (!tts.localTtsStatus) return false;
  return !tts.localTtsStatus.llamaSupported;
});

const localQwenNotInstalled = computed(() => {
  if (draft.value.type !== 'local-qwen3') return false;
  if (!tts.localTtsStatus?.llamaSupported) return false;
  const entry = tts.localTtsStatus.models.find(m => m.id === draft.value.model);
  return !entry?.installed || !tts.localTtsStatus.llamaRuntimeInstalled;
});

async function onPickLocalQwenRefAudio() {
  try {
    const info = await pickLocalTtsRefAudio();
    if (info) {
      draft.value.refAudioPath = info.refId;
      editorError.value = '';
    }
  } catch (err) {
    editorError.value = formatTtsError(err);
  }
}

function clearLocalQwenRefAudio() {
  draft.value.refAudioPath = '';
  draft.value.promptText = '';
}

async function installSelectedLocalModel() {
  if (draft.value.type === 'local-qwen3') {
    await tts.installLocalModel((draft.value.model || 'qwen3-tts-0_6b-base') as LocalTtsModelId);
    return;
  }
  if (draft.value.type !== 'local-kokoro') return;
  await tts.installLocalModel((draft.value.model || 'kokoro-zh-v1_1') as LocalTtsModelId);
}

const selectedVoiceSummary = computed(() => {
  if (remoteVoicesLoading.value) return t('正在拉取音色…');
  const currentVoice = draft.value.voice;
  if (currentVoice) {
    const matchedPreset = currentMeta.value.suggestedVoices?.find(opt => opt.value === currentVoice);
    if (matchedPreset) {
      return matchedPreset.label === matchedPreset.value
        ? matchedPreset.value
        : `${matchedPreset.label} (${matchedPreset.value})`;
    }
    const matchedRemote = remoteVoices.value.find(voice => voice.id === currentVoice);
    if (matchedRemote) return `${matchedRemote.name} (${matchedRemote.id})`;
    return currentVoice;
  }
  if (remoteVoices.value.length > 0) {
    return t('已拉取 {0} 个音色 · 点击选择', { 0: remoteVoices.value.length });
  }
  if (hasSuggestedVoices.value) {
    return t('共 {0} 个预设音色 · 点击选择', { 0: currentMeta.value.suggestedVoices?.length ?? 0 });
  }
  return t('点击在线拉取并浏览音色');
});

function isVoiceSelected(value: string): boolean {
  if (draft.value.type === 'system') return draft.value.voiceId === value;
  return draft.value.voice === value;
}

function pickVoiceOption(value: string) {
  if (draft.value.type === 'system') draft.value.voiceId = value;
  else draft.value.voice = value;
  pageDirection.value = 'backward';
  page.value = 'form';
}

function onVoiceSearchEnter() {
  if (canApplyVoiceQueryAsCustom.value) {
    pickVoiceOption(voiceQuery.value.trim());
  }
}

function clearVoiceSearch() {
  voiceQuery.value = '';
  voiceSearchInput.value?.focus();
}

const urlPlaceholder = computed(() => (
  draft.value.type === 'custom'
    ? 'https://example.com/tts?text={{text}}'
    : currentMeta.value.defaultBaseUrl
));
const apiKeyLabel = computed(() => (draft.value.type === 'volcengine' ? 'Access Token' : 'API Key'));
const apiKeyPlaceholder = computed(() => (draft.value.type === 'volcengine' ? t('输入 Access Token') : 'sk-...'));
const modelFieldLabel = computed(() => (draft.value.type === 'elevenlabs' ? 'Model ID' : 'Model'));
const voiceFieldLabel = computed(() => {
  if (draft.value.type === 'fish-audio') return 'Reference ID';
  if (draft.value.type === 'elevenlabs' || draft.value.type === 'minimax' || draft.value.type === 'deepseek') return 'Voice ID';
  if (draft.value.type === 'volcengine') return 'Voice Type';
  return 'Voice';
});
const voicePlaceholder = computed(() => {
  if (draft.value.type === 'fish-audio') return t('音色 ID（可选）');
  return currentMeta.value.defaultVoice || t('默认音色');
});
const formatFieldLabel = computed(() => (
  draft.value.type === 'volcengine' ? t('编码格式') : t('输出格式')
));

const customTemplateHint = computed(() =>
  `${t('支持变量：')}{{text}} / {{voice}} / {{speed}} / {{model}} / {{format}} / {{apiKey}}`
);

function formatFactor(value: number): string {
  return Number(value).toFixed(2).replace(/\.?0+$/, '');
}

function onTimeoutInput(value: string) {
  const parsed = Number(value);
  if (Number.isFinite(parsed)) draft.value.timeoutMs = parsed;
}

async function refreshSystemVoices() {
  try {
    await tts.refreshVoices();
  } catch {
    // 音色刷新失败时保持空状态文案
  }
}

async function loadRemoteVoices() {
  if (remoteVoicesLoading.value) return;
  remoteVoicesLoading.value = true;
  remoteVoicesError.value = '';
  try {
    const list = await tts.fetchRemoteVoices(normalizeProvider({ ...draft.value }));
    remoteVoices.value = list;
  } catch (err) {
    remoteVoicesError.value = formatTtsError(err);
  } finally {
    remoteVoicesLoading.value = false;
  }
}

function refreshActiveVoices() {
  if (draft.value.type === 'system') void refreshSystemVoices();
  else if (isRemoteVoiceMode.value) void loadRemoteVoices();
}

async function runTest() {
  if (previewBusy.value) return;
  previewBusy.value = true;
  editorError.value = '';
  try {
    await tts.previewProvider(normalizeProvider({ ...draft.value }));
  } catch (err) {
    editorError.value = formatTtsError(err);
  } finally {
    previewBusy.value = false;
  }
}

async function onSubmit() {
  editorError.value = '';
  const trimmedName = draft.value.name.trim();
  const normalized = normalizeProvider({
    ...draft.value,
    name: trimmedName || t(currentMeta.value.defaultName)
  });
  const activate = !isEditing.value;
  await tts.saveProvider(normalized, { activate });
  toast.success(
    activate
      ? t('已添加「{0}」并设为当前', { 0: normalized.name })
      : t('已保存「{0}」', { 0: normalized.name }),
    { id: 'tts-provider-saved' }
  );
  emit('saved', normalized);
  emit('close');
}
</script>

<style scoped>
.tts-editor-form {
  display: block;
}

.tts-hidden-file-input {
  display: none;
}

.tts-mono {
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
}

.tts-header-action {
  --icon-button-background: var(--md-surface);
  width: 36px;
  height: 36px;
  flex: none;
  margin-inline-start: auto;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
}

.tts-header-action:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

html[data-surface-material="frosted"] .tts-header-action {
  --icon-button-background: var(--md-glass-sheet-card);
}

.tts-picker-row,
.tts-select-row {
  min-height: 54px;
  padding: 11px 16px;
  cursor: pointer;
}

.tts-picker-row.is-selected {
  background: color-mix(in oklab, var(--md-primary-container) 36%, transparent);
}

.tts-picker-badge {
  width: 36px;
  height: 36px;
}

.tts-picker-badge :deep(.tts-badge-glyph) {
  font-size: 15px;
}

.tts-row-chevron {
  flex: none;
  color: var(--md-on-surface-variant);
  opacity: 0.72;
}

.tts-row-check {
  flex: none;
  color: var(--md-primary);
}

.tts-advanced-chevron {
  transition: transform 200ms var(--md-ease-emphasized, cubic-bezier(0.2, 0, 0, 1));
}

.tts-advanced-chevron.is-open {
  transform: rotate(180deg);
}

/* 双列竖向分隔行（桌面并排、窄屏自动改为上下堆叠并切回水平分割线） */
.tts-split-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
}

.tts-split-row > :not(:first-child) {
  position: relative;
}

.tts-split-row > :not(:first-child)::before {
  position: absolute;
  inset: 0 auto 0 0;
  z-index: 1;
  width: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  content: '';
  pointer-events: none;
}

.tts-method-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 54px;
  padding: 9px 16px;
}

.tts-method-label {
  flex: none;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
}

.tts-method-segmented {
  --md-segmented-bg: var(--md-surface-low);
  flex: 1;
  max-width: 224px;
}

.tts-method-segmented :deep(.md-segmented-option) {
  min-height: 34px;
  padding: 4px 6px;
  font-size: 11px;
}

.tts-secret-toggle {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.tts-secret-toggle:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.tts-custom-apply-btn {
  flex: none;
  min-height: 32px;
  padding: 0 12px;
  font-size: 12px;
}

.tts-sliders-block {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px;
}

.tts-switch-row {
  padding: 12px 16px;
}

.tts-prosody-switch {
  display: flex;
  width: 100%;
  justify-content: space-between;
}

.tts-prosody-switch-label {
  font-size: 13px;
  font-weight: 500;
  color: var(--md-on-surface);
}

.tts-local-install-notice {
  margin-top: 10px;
  align-items: center;
  gap: 10px;
}

.tts-local-inline-btn {
  flex: none;
  min-height: 32px;
  padding: 0 12px;
  font-size: 12px;
}

.tts-local-ref-row {
  display: flex;
  align-items: center;
  gap: 4px;
}

.tts-local-ref-pick {
  flex: 1;
  min-width: 0;
}

.tts-local-ref-clear {
  display: grid;
  width: 36px;
  height: 36px;
  flex: none;
  margin-inline-end: 8px;
  place-items: center;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
}

.tts-local-ref-clear:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (hover: hover) and (pointer: fine) {
  .tts-local-ref-clear:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-on-surface) 8%, transparent);
    color: var(--md-on-surface);
  }
}

.tts-card-footnote {
  margin: 0;
  padding: 10px 16px 12px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--md-on-surface-variant);
}

.tts-editor-error {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  margin-top: 14px;
  padding: 14px 16px;
  border-radius: 20px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 13px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.tts-editor-error > .md3-icon {
  flex: none;
  margin-top: 1px;
}

html[data-surface-material="frosted"] .tts-editor-error {
  background: color-mix(in oklab, var(--md-error-container) 78%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-error) 22%, transparent);
}

/* 音色 / 语种二级子页样式 */
.tts-voice-filter-card {
  padding: 10px 14px;
}

.tts-voice-filter-chips {
  display: flex;
  flex-wrap: wrap;
  column-gap: 8px;
}

.tts-voice-option {
  position: relative;
  display: flex;
  width: 100%;
  min-height: 48px;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 16px;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
  cursor: pointer;
}

.tts-voice-option + .tts-voice-option::before {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  content: '';
  pointer-events: none;
}

.tts-voice-option-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.tts-voice-option-name {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.tts-voice-option-sub {
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.4;
  overflow-wrap: anywhere;
}

.tts-voice-empty {
  padding: 20px 16px;
  color: var(--md-on-surface-variant);
  font-size: 13px;
  line-height: 1.65;
  text-align: center;
}

.tts-voice-search {
  display: flex;
  min-height: 42px;
  align-items: center;
  gap: 8px;
  padding-left: 14px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
}

html[data-surface-material="frosted"] .tts-voice-search {
  background: var(--md-glass-sheet-card);
  box-shadow: inset 0 0 0 1px var(--md-glass-outline);
}

.tts-voice-search > .md3-icon {
  width: 18px;
  height: 18px;
  font-size: 18px;
  flex: none;
}

.tts-voice-search input {
  width: 0;
  min-width: 0;
  min-height: 42px;
  flex: 1;
  padding-right: 12px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
}

.tts-voice-search input::placeholder {
  color: var(--md-on-surface-variant);
  opacity: 1;
}

.tts-voice-search input::-webkit-search-cancel-button {
  appearance: none;
}

.tts-voice-search-clear {
  display: grid;
  width: 40px;
  height: 40px;
  flex: none;
  place-items: center;
  color: var(--md-on-surface-variant);
}

.tts-voice-search:focus-within {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.tts-voice-option:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -4px;
  border-radius: 12px;
}

:global(#tts-provider-editor .md-mobile-sheet-footer.tts-editor-actions-footer) {
  padding: 12px 16px max(16px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

:global(#tts-provider-editor .md-mobile-sheet-footer.tts-editor-search-footer) {
  padding: 10px 16px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

@media (hover: hover) and (pointer: fine) {
  .tts-voice-option:hover {
    background: color-mix(in oklab, var(--md-surface) 92%, var(--md-on-surface));
  }
}

@media (max-width: 899px) {
  .tts-picker-row,
  .tts-select-row {
    padding: 10px 14px;
  }

  .tts-method-row {
    padding: 9px 14px;
  }

  .tts-sliders-block {
    padding: 12px 14px;
  }

  .tts-switch-row {
    padding: 11px 14px;
  }

  .tts-card-footnote {
    padding: 10px 14px 12px;
  }

  .tts-editor-error {
    border-radius: 18px;
  }

  .tts-voice-option {
    min-height: 44px;
    padding: 8px 14px;
  }

  .tts-voice-search {
    min-height: 38px;
    padding-left: 12px;
  }

  .tts-voice-search input {
    min-height: 38px;
    font-size: 16px;
  }

  .tts-voice-search-clear {
    width: 36px;
    height: 36px;
  }

  :global(#tts-provider-editor .md-mobile-sheet-footer.tts-editor-actions-footer) {
    padding: 10px 14px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }

  :global(#tts-provider-editor .md-mobile-sheet-footer.tts-editor-search-footer) {
    padding: 10px 14px max(14px, var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}

@media (max-width: 480px) {
  .tts-split-row {
    grid-template-columns: 1fr;
  }

  .tts-split-row > :not(:first-child)::before {
    inset: 0 0 auto;
    width: auto;
    height: 1px;
  }

  .tts-method-row {
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
  }

  .tts-method-segmented {
    max-width: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-advanced-chevron {
    transition: none;
  }
}
</style>
