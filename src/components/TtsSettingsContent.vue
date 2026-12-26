<template>
  <div class="tts-content" :class="{ 'is-settings-only': settingsOnly }">
    <input
      ref="voicePackInputRef"
      type="file"
      accept=".hvpack,.zip,.json"
      class="tts-hidden-file-input"
      @change="onVoicePackFileChange"
    />

    <!-- 设置页：音频控制台布局（左高右叠主控台 + 语音提供商 + 本地离线模型 + 角色音色包） -->
    <template v-if="settingsOnly">
      <div class="tts-studio">
        <!-- 顶部主控台：左·当前语音声波舞台 · 右·双层调音与偏好卡 -->
        <section class="tts-studio-deck" aria-labelledby="tts-stage-title">
          <article v-if="activeProvider" class="tts-stage-card">
            <M3Shape
              name="clover-8"
              tone="inherit"
              class="tts-stage-watermark"
              :class="{ 'is-playing': isStageAudioPlaying }"
            />

            <div class="tts-stage-head">
              <TtsProviderBadge
                :type="activeProvider.type"
                class="tts-stage-badge"
              />
              <div class="tts-stage-copy">
                <h2 id="tts-stage-title" class="tts-stage-title">{{ activeProvider.name }}</h2>
                <p class="tts-stage-sub">{{ providerSummary(activeProvider) }}</p>
              </div>
              <span class="tts-stage-mode">{{ providerModeTag(activeProvider) }}</span>
            </div>

            <div class="tts-wave-stage">
              <div
                class="tts-waveform"
                :class="{ 'is-active': isStageAudioPlaying }"
                aria-hidden="true"
              >
                <i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i>
              </div>
              <p class="tts-stage-quote">{{ activePreviewText }}</p>
            </div>

            <div class="tts-stage-actions">
              <button
                type="button"
                class="md-filled-button tts-stage-test-btn"
                :aria-busy="isStagePreviewLoading"
                @click="runProviderTest(activeProvider)"
              >
                <svg
                  v-if="isStagePreviewLoading"
                  class="tts-synth-spinner"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <circle class="tts-synth-spinner-track" cx="12" cy="12" r="9" />
                  <circle class="tts-synth-spinner-arc" cx="12" cy="12" r="9" />
                </svg>
                <MdIcon v-else :name="isStagePreviewPlaying ? 'stop' : 'volume_up'" :size="18" />
                <span>{{ stagePreviewButtonLabel }}</span>
              </button>
              <button
                type="button"
                class="tts-stage-edit-btn"
                @click="openEditEditor(activeProvider)"
              >
                <MdIcon name="tune" :size="17" />
                <span>{{ t('配置') }}</span>
              </button>
            </div>

            <p
              v-if="previewErrorById[activeProvider.id]"
              class="tts-stage-error"
              role="alert"
            >
              {{ previewErrorById[activeProvider.id] }}
            </p>
          </article>

          <div class="tts-control-stack">
            <!-- 右上卡：副色柔和 Bento（语速快捷入口 + 朗读音量调节） -->
            <section class="tts-bento-card tts-tuner-card" :aria-label="t('声音与语速')">
              <button
                v-if="activeProvider"
                type="button"
                class="tts-tuner-speed-row"
                :aria-label="`${t('当前语速')} ${formatFactor(activeProvider.rate)}× · ${t('配置')}`"
                @click="openEditEditor(activeProvider)"
              >
                <span class="tts-control-label">
                  <M3Shape name="clover-4" tone="inherit" icon="speed" :icon-size="15" class="tts-shape-badge is-secondary" />
                  <span>{{ t('当前语速') }}</span>
                </span>
                <span class="tts-control-trailing">
                  <span class="tts-value-pill tts-tabular">{{ formatFactor(activeProvider.rate) }}×</span>
                  <MdIcon name="chevron_right" :size="18" class="tts-control-chevron" />
                </span>
              </button>

              <div class="tts-tuner-volume">
                <div class="tts-tuner-volume-head">
                  <span class="tts-control-label">
                    <M3Shape name="puffy-diamond" tone="inherit" icon="volume_up" :icon-size="15" class="tts-shape-badge is-secondary" />
                    <span>{{ t('朗读音量') }}</span>
                  </span>
                  <span class="tts-value-pill tts-tabular">{{ volumePercent }}%</span>
                </div>
                <div class="tts-tuner-volume-bar">
                  <button
                    type="button"
                    class="tts-vol-step"
                    :disabled="volumePercent <= 0"
                    :aria-label="t('降低音量')"
                    @click="setVolumePercent(volumePercent - 5)"
                  >−</button>
                  <MdRange
                    class="tts-vol-range"
                    :model-value="volumePercent"
                    :min="0"
                    :max="100"
                    :step="5"
                    show-value-indicator
                    :value-label="`${volumePercent}%`"
                    :aria-label="t('朗读音量')"
                    :aria-value-text="`${volumePercent}%`"
                    @update:model-value="val => setVolumePercent(Number(val))"
                  />
                  <button
                    type="button"
                    class="tts-vol-step"
                    :disabled="volumePercent >= 100"
                    :aria-label="t('提高音量')"
                    @click="setVolumePercent(volumePercent + 5)"
                  >+</button>
                </div>
              </div>
            </section>

            <!-- 右下卡：第三色柔和 Bento（注音偏好开关 + 音频缓存清理） -->
            <section class="tts-bento-card tts-utility-card" :aria-label="t('听书偏好')">
              <MdSwitch
                class="tts-utility-switch"
                :model-value="tts.settings.preferRubyText"
                @update:model-value="val => tts.updateSettings({ preferRubyText: Boolean(val) })"
              >
                <span class="tts-switch-copy">
                  <b>{{ t('优先朗读注音文本') }}</b>
                </span>
              </MdSwitch>

              <MdSwitch
                class="tts-utility-switch"
                :model-value="tts.diskCacheEnabled"
                @update:model-value="val => tts.setDiskCacheEnabled(Boolean(val))"
              >
                <span class="tts-switch-copy">
                  <b>{{ t('启用音频磁盘缓存') }}</b>
                </span>
              </MdSwitch>

              <div class="tts-utility-cache">
                <div class="tts-utility-cache-meta">
                  <span class="tts-control-label">
                    <M3Shape name="arch" tone="inherit" icon="graphic_eq" :icon-size="15" class="tts-shape-badge is-tertiary" />
                    <span>{{ t('临时缓存') }}</span>
                  </span>
                  <span class="tts-cache-size tts-tabular">{{ formattedTempCacheSize }}</span>
                </div>
                <button
                  type="button"
                  class="tts-cache-clear-btn"
                  :disabled="tts.diskCacheStats.tempBytes <= 0"
                  @click="tts.clearAudioCache('temp')"
                >
                  <MdIcon name="delete" :size="15" />
                  <span>{{ t('清临时') }}</span>
                </button>
              </div>

              <div class="tts-cache-limit-row" role="radiogroup" :aria-label="t('临时缓存上限')">
                <button
                  v-for="limitMb in TTS_TEMP_CACHE_LIMIT_OPTIONS"
                  :key="limitMb"
                  type="button"
                  class="tts-cache-limit-chip tts-tabular"
                  :class="{ 'is-active': tts.tempCacheLimitMb === limitMb }"
                  role="radio"
                  :aria-checked="tts.tempCacheLimitMb === limitMb"
                  @click="tts.setTempCacheLimitMb(limitMb)"
                >
                  {{ limitMb >= 1024 ? `${limitMb / 1024} GB` : `${limitMb} MB` }}
                </button>
              </div>

              <div v-if="tts.diskCacheStats.books.length > 0" class="tts-cache-books">
                <div class="tts-cache-books-head">
                  <span class="tts-cache-books-label">
                    {{ t('已合成音频') }} · {{ formattedTotalCacheSize }}
                  </span>
                  <button
                    type="button"
                    class="tts-cache-all-clear"
                    @click="tts.clearAudioCache('all')"
                  >
                    {{ t('全部清除') }}
                  </button>
                </div>
                <div
                  v-for="book in tts.diskCacheStats.books"
                  :key="book.bookId"
                  class="tts-cache-book-row"
                >
                  <span class="tts-cache-book-title">{{ book.bookTitle || book.bookId }}</span>
                  <span v-if="book.pinned" class="tts-cache-pinned-badge">{{ t('有声书') }}</span>
                  <span class="tts-cache-book-size tts-tabular">{{ formatCacheBytes(book.sizeBytes) }}</span>
                  <button
                    type="button"
                    class="tts-cache-book-del"
                    :aria-label="`${t('清除')} ${book.bookTitle || book.bookId}`"
                    @click="tts.clearAudioCache('book', book.bookId)"
                  >
                    <MdIcon name="delete" :size="15" />
                  </button>
                </div>
              </div>
            </section>
          </div>
        </section>

        <!-- 语音提供商表面大卡容器 + Tonal 选中态子卡 -->
        <section class="tts-surface-card tts-providers-card" :aria-label="t('语音提供商')">
          <div class="tts-surface-head">
            <h2 class="tts-surface-title">
              <M3Shape name="cookie-7" tone="primary" icon="headphones" :icon-size="16" class="tts-surface-badge" />
              <span>{{ t('语音提供商') }}</span>
              <span class="tts-group-count tts-tabular">{{ tts.providers.length }}</span>
            </h2>
            <button
              type="button"
              class="md-tonal-button tts-add-provider-btn"
              :aria-label="t('添加 TTS 提供商')"
              @click="openCreateEditor"
            >
              <MdIcon name="add" :size="18" />
              <span>{{ t('添加') }}</span>
            </button>
          </div>

          <div class="tts-provider-list" role="radiogroup" :aria-label="t('语音提供商')">
            <article
              v-for="item in tts.providers"
              :key="item.id"
              class="tts-provider-card"
              :class="{ 'is-selected': isProviderSelected(item.id), 'is-menu-open': openMenuId === item.id }"
            >
              <div class="tts-provider-main">
                <button
                  type="button"
                  class="tts-provider-select-hit"
                  role="radio"
                  :aria-checked="isProviderSelected(item.id)"
                  @click="onSelectProvider(item.id)"
                >
                  <TtsProviderBadge :type="item.type" class="tts-provider-avatar" />
                  <span class="tts-provider-copy">
                    <span class="tts-provider-title">{{ item.name }}</span>
                    <span class="tts-provider-sub">{{ providerSummary(item) }}</span>
                  </span>
                  <span
                    class="tts-selected-badge"
                    :class="{ 'is-checked': isProviderSelected(item.id) }"
                    aria-hidden="true"
                  >
                    <M3Shape name="sunny" tone="inherit" icon="check" :icon-size="14" class="tts-selected-shape" />
                  </span>
                </button>

                <div class="tts-provider-menu-anchor">
                  <MdIconButton
                    type="button"
                    class="tts-provider-more-btn"
                    :class="{ 'is-selected-tone': isProviderSelected(item.id) }"
                    :aria-label="t('提供商操作')"
                    aria-haspopup="menu"
                    :aria-expanded="openMenuId === item.id"
                    @click="toggleProviderMenu(item.id)"
                  >
                    <MdIcon name="more_vert" :size="20" />
                  </MdIconButton>

                  <div
                    v-if="openMenuId === item.id"
                    class="md-menu tts-provider-menu"
                    role="menu"
                    :aria-label="t('提供商操作')"
                  >
                    <button type="button" class="md-menu-item" role="menuitem" @click="openEditEditor(item)">
                      <MdIcon name="edit" :size="18" />
                      <span>{{ t('编辑') }}</span>
                    </button>
                    <button type="button" class="md-menu-item" role="menuitem" @click="onDuplicateProvider(item.id)">
                      <MdIcon name="content_copy" :size="18" />
                      <span>{{ t('复制') }}</span>
                    </button>
                    <button
                      type="button"
                      class="md-menu-item is-danger"
                      role="menuitem"
                      :disabled="tts.providers.length <= 1"
                      @click="requestDeleteProvider(item)"
                    >
                      <MdIcon name="delete" :size="18" />
                      <span>{{ t('删除') }}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div class="tts-provider-foot">
                <span class="tts-mode-chip">{{ providerModeTag(item) }}</span>
                <span class="tts-speed-chip tts-tabular">{{ formatFactor(item.rate) }}×</span>
              </div>
            </article>
          </div>
        </section>

        <!-- 本地离线模型：桌面端 Kokoro / Qwen3-TTS 按需下载与校验 -->
        <section
          v-if="tts.localTtsStatus?.supported"
          class="tts-surface-card tts-local-models-card"
          :aria-label="t('本地离线模型')"
        >
          <div class="tts-surface-head">
            <h2 class="tts-surface-title">
              <M3Shape name="puffy-diamond" tone="primary" icon="download" :icon-size="16" class="tts-surface-badge" />
              <span>{{ t('本地离线模型') }}</span>
              <span class="tts-group-count tts-tabular">{{ localInstalledCount }} / {{ localModelItems.length }}</span>
            </h2>
            <div class="tts-surface-actions">
              <button
                type="button"
                class="md-tonal-button tts-pack-action-btn"
                :aria-expanded="localMirrorOpen"
                @click="localMirrorOpen = !localMirrorOpen"
              >
                <MdIcon name="language" :size="16" />
                <span>{{ t('下载镜像') }}</span>
              </button>
              <button
                type="button"
                class="md-tonal-button tts-pack-action-btn"
                :disabled="Boolean(tts.localTtsInstallingId)"
                @click="onImportLocalRuntimeOrModel"
              >
                <MdIcon name="upload_file" :size="16" />
                <span>{{ t('导入离线包') }}</span>
              </button>
            </div>
          </div>

          <div v-if="localMirrorOpen" class="tts-local-mirror-panel">
            <div class="tts-local-mirror-row">
              <input
                v-model="localMirrorDraft"
                type="url"
                class="tts-local-mirror-input"
                :placeholder="t('GitHub 镜像前缀（可选 HTTPS，留空直连）')"
                :aria-label="t('GitHub 镜像')"
                autocomplete="off"
                @keydown.enter.prevent="onSaveLocalMirror"
              />
            </div>
            <div class="tts-local-mirror-row">
              <input
                v-model="localHfMirrorDraft"
                type="url"
                class="tts-local-mirror-input"
                :placeholder="t('HF 镜像前缀（如 https://hf-mirror.com，留空直连）')"
                :aria-label="t('Hugging Face 镜像')"
                autocomplete="off"
                @keydown.enter.prevent="onSaveLocalMirror"
              />
              <button
                type="button"
                class="md-tonal-button tts-local-action-btn"
                @click="onSaveLocalMirror"
              >
                <span>{{ t('保存') }}</span>
              </button>
              <button
                v-if="tts.localTtsMirrorUrl || tts.localTtsHfMirrorUrl"
                type="button"
                class="md-text-button tts-local-action-btn"
                @click="onClearLocalMirror"
              >
                <span>{{ t('恢复官方') }}</span>
              </button>
            </div>
          </div>

          <p v-if="localMirrorError || tts.localTtsError" class="tts-stage-error tts-pack-error" role="alert">
            {{ localMirrorError || tts.localTtsError }}
          </p>

          <div class="tts-local-model-list">
            <article
              v-for="item in localModelItems"
              :key="item.id"
              class="tts-local-model-card"
              :class="{ 'is-selected': isLocalModelActive(item.id) }"
            >
              <div class="tts-local-model-row">
                <div class="tts-local-model-main">
                  <TtsProviderBadge
                    :type="item.providerType"
                    size="sm"
                    class="tts-local-model-badge"
                    :selected="isLocalModelActive(item.id)"
                  />
                  <div class="tts-local-model-info">
                    <div class="tts-local-model-title-line">
                      <span class="tts-provider-title">{{ t(item.label) }}</span>
                      <span
                        class="tts-mode-chip tts-local-status-chip"
                        :class="{ 'is-installed': item.installed }"
                      >
                        {{ item.installed ? t('已安装') : t(item.tierLabel) }}
                      </span>
                    </div>
                    <p class="tts-local-model-sub">
                      <span>{{ t(item.sub) }}</span>
                      <span class="tts-local-model-dot" aria-hidden="true">·</span>
                      <span class="tts-tabular tts-local-model-size">{{ item.sizeLabel }}</span>
                    </p>
                    <div class="tts-local-model-tags">
                      <span v-for="tag in item.tags" :key="tag" class="tts-mode-chip">{{ t(tag) }}</span>
                      <span v-if="item.hardwareNote" class="tts-mode-chip">{{ t(item.hardwareNote) }}</span>
                    </div>
                  </div>
                </div>

                <div class="tts-local-model-actions">
                  <template v-if="!item.supported">
                    <span class="tts-mode-chip">{{ t('当前架构暂不支持') }}</span>
                  </template>
                  <template v-else-if="tts.localTtsInstallingId === item.id">
                    <button
                      type="button"
                      class="md-tonal-button tts-local-action-btn"
                      @click="tts.cancelLocalModelInstall(item.id)"
                    >
                      <span>{{ t('取消') }}</span>
                    </button>
                  </template>
                  <template v-else-if="item.installed">
                    <button
                      type="button"
                      class="md-tonal-button tts-local-action-btn"
                      :disabled="isLocalModelActive(item.id)"
                      @click="tts.activateLocalModel(item.id)"
                    >
                      <MdStableLabel
                        :label="isLocalModelActive(item.id) ? t('使用中') : t('设为当前')"
                        :candidates="[t('使用中'), t('设为当前')]"
                      />
                    </button>
                    <MdIconButton
                      type="button"
                      class="tts-pack-icon-btn"
                      :aria-label="t('卸载模型')"
                      @click="tts.uninstallLocalModel(item.id)"
                    >
                      <MdIcon name="delete" :size="17" />
                    </MdIconButton>
                  </template>
                  <template v-else>
                    <button
                      type="button"
                      class="md-tonal-button tts-local-action-btn"
                      :disabled="Boolean(tts.localTtsInstallingId)"
                      @click="tts.installLocalModel(item.id)"
                    >
                      <MdIcon name="download" :size="16" />
                      <span>{{ t('下载安装') }}</span>
                    </button>
                  </template>
                </div>
              </div>

              <div v-if="tts.localTtsInstallingId === item.id && tts.localTtsProgress" class="tts-local-progress">
                <div class="tts-local-progress-track">
                  <span
                    class="tts-local-progress-fill"
                    :style="{ width: `${localProgressPercent}%` }"
                  ></span>
                </div>
                <span class="tts-local-progress-text tts-tabular">{{ localProgressLabel }}</span>
              </div>
            </article>
          </div>
        </section>

        <!-- 角色音色包：支持本地服务动态发现与 .hvpack/.zip 导入 -->
        <section
          class="tts-surface-card tts-voice-packs-card"
          :class="{ 'is-empty': tts.voicePacks.length === 0 }"
          :aria-label="t('角色音色')"
        >
          <div class="tts-surface-head">
            <h2 class="tts-surface-title">
              <M3Shape name="clover-8" tone="primary" icon="record_voice_over" :icon-size="16" class="tts-surface-badge" />
              <span>{{ t('角色音色') }}</span>
              <span class="tts-group-count tts-tabular">{{ tts.voicePacks.length }}</span>
            </h2>
            <div class="tts-surface-actions">
              <button
                type="button"
                class="md-tonal-button tts-pack-action-btn"
                :disabled="tts.voicePacksLoading"
                @click="onScanLocalVoicePacks"
              >
                <MdIcon name="sync" :size="16" />
                <MdStableLabel
                  :label="tts.voicePacksLoading ? t('扫描中…') : t('扫描本地')"
                  :candidates="[t('扫描中…'), t('扫描本地')]"
                />
              </button>
              <button
                type="button"
                class="md-tonal-button tts-pack-action-btn"
                @click="triggerVoicePackImport"
              >
                <MdIcon name="upload_file" :size="16" />
                <span>{{ t('导入音色包') }}</span>
              </button>
            </div>
          </div>

          <p v-if="packActionError" class="tts-stage-error tts-pack-error" role="alert">
            {{ packActionError }}
          </p>

          <div v-if="tts.voicePacks.length > 0" class="tts-voice-pack-list" role="radiogroup" :aria-label="t('角色音色')">
            <article
              v-for="pack in tts.voicePacks"
              :key="pack.id"
              class="tts-voice-pack-card"
              :class="{ 'is-selected': isVoicePackSelected(pack.id) }"
            >
              <div class="tts-voice-pack-head">
                <button
                  type="button"
                  class="tts-voice-pack-select-hit"
                  role="radio"
                  :aria-checked="isVoicePackSelected(pack.id)"
                  @click="onSelectVoicePack(pack.id)"
                >
                  <span class="tts-pack-avatar" :class="{ 'has-img': Boolean(pack.avatarDataUrl) }">
                    <img v-if="pack.avatarDataUrl" :src="pack.avatarDataUrl" :alt="pack.character" draggable="false" />
                    <span v-else>{{ pack.avatarText }}</span>
                  </span>
                  <span class="tts-provider-copy">
                    <span class="tts-provider-title">{{ pack.character }}</span>
                    <span class="tts-provider-sub">{{ voicePackSubtitle(pack) }}</span>
                  </span>
                  <span
                    class="tts-selected-badge"
                    :class="{ 'is-checked': isVoicePackSelected(pack.id) }"
                    aria-hidden="true"
                  >
                    <M3Shape name="sunny" tone="inherit" icon="check" :icon-size="14" class="tts-selected-shape" />
                  </span>
                </button>

                <div class="tts-pack-quick-btns">
                  <MdIconButton
                    type="button"
                    class="tts-pack-icon-btn"
                    :aria-busy="isVoicePackPreviewLoading(pack.id)"
                    :aria-label="voicePackPreviewLabel(pack.id)"
                    @click="onPreviewVoicePack(pack)"
                  >
                    <svg
                      v-if="isVoicePackPreviewLoading(pack.id)"
                      class="tts-synth-spinner"
                      viewBox="0 0 24 24"
                      aria-hidden="true"
                    >
                      <circle class="tts-synth-spinner-track" cx="12" cy="12" r="9" />
                      <circle class="tts-synth-spinner-arc" cx="12" cy="12" r="9" />
                    </svg>
                    <MdIcon v-else :name="isVoicePackPreviewPlaying(pack.id) ? 'stop' : 'volume_up'" :size="18" />
                  </MdIconButton>
                  <MdIconButton
                    type="button"
                    class="tts-pack-icon-btn"
                    :aria-label="t('移除角色音色')"
                    @click="onDeleteVoicePack(pack.id)"
                  >
                    <MdIcon name="delete" :size="17" />
                  </MdIconButton>
                </div>
              </div>

              <div v-if="pack.styles.length > 0" class="tts-style-chips" role="group" :aria-label="t('情感风格')">
                <button
                  v-for="style in pack.styles"
                  :key="style.id"
                  type="button"
                  class="tts-style-chip"
                  :class="{ 'is-active': pack.activeStyleId === style.id && isVoicePackSelected(pack.id) }"
                  @click="onSelectVoicePack(pack.id, style.id)"
                >
                  {{ style.label }}
                </button>
              </div>

              <div class="tts-provider-foot">
                <span class="tts-mode-chip">{{ pack.source === 'local-server' ? t('本地服务') : t('已导入') }}</span>
                <span v-for="tag in pack.tags.slice(0, 2)" :key="tag" class="tts-mode-chip">{{ tag }}</span>
              </div>
            </article>
          </div>

          <div v-else class="tts-voice-pack-empty">
            <MdIcon name="record_voice_over" :size="17" />
            <span>{{ t('尚未发现角色音色，可扫描本地语音服务或导入 .hvpack 音色包。') }}</span>
          </div>
        </section>

      </div>

      <TtsProviderEditorSheet
        :open="editorOpen"
        :provider="editingProvider"
        @close="closeEditor"
      />

      <SystemDialog
        :open="Boolean(pendingDelete)"
        role="alertdialog"
        icon="delete"
        tone="danger"
        :title="t('删除 TTS 提供商')"
        :subtitle="pendingDelete ? t('将移除「{0}」及其本地配置。', { 0: pendingDelete.name }) : ''"
        :cancel-label="t('取消')"
        :confirm-label="t('删除')"
        @close="pendingDelete = null"
        @cancel="pendingDelete = null"
        @confirm="confirmDeleteProvider"
      />
    </template>

    <!-- 阅读器内抽屉：二级子页切换角色音色 -->
    <template v-else-if="drawerPage === 'voices'">
      <div class="md-mobile-sheet-card tts-drawer-pack-actions">
        <button
          type="button"
          class="md-tonal-button tts-drawer-pack-btn"
          :disabled="tts.voicePacksLoading"
          @click="onScanLocalVoicePacks"
        >
          <MdIcon name="sync" :size="16" />
          <MdStableLabel
            :label="tts.voicePacksLoading ? t('扫描中…') : t('扫描本地')"
            :candidates="[t('扫描中…'), t('扫描本地')]"
          />
        </button>
        <button
          type="button"
          class="md-tonal-button tts-drawer-pack-btn"
          @click="triggerVoicePackImport"
        >
          <MdIcon name="upload_file" :size="16" />
          <span>{{ t('导入音色包') }}</span>
        </button>
      </div>

      <p v-if="packActionError" class="tts-error-box tts-drawer-pack-error" role="alert">
        {{ packActionError }}
      </p>

      <div v-if="tts.voicePacks.length > 0" class="md-mobile-sheet-card" role="radiogroup" :aria-label="t('角色音色')">
        <div
          v-for="pack in tts.voicePacks"
          :key="pack.id"
          class="tts-drawer-voice-item"
          :class="{ 'is-selected': isVoicePackSelected(pack.id) }"
        >
          <button
            type="button"
            role="radio"
            class="md-mobile-sheet-row tts-drawer-provider-row"
            :class="{ 'is-selected': isVoicePackSelected(pack.id) }"
            :aria-checked="isVoicePackSelected(pack.id)"
            @click="onPickDrawerVoicePack(pack.id)"
          >
            <span class="tts-pack-avatar is-sm" :class="{ 'has-img': Boolean(pack.avatarDataUrl) }">
              <img v-if="pack.avatarDataUrl" :src="pack.avatarDataUrl" :alt="pack.character" draggable="false" />
              <span v-else>{{ pack.avatarText }}</span>
            </span>
            <span class="md-mobile-sheet-copy">
              <b>{{ pack.character }}</b>
              <small>{{ voicePackSubtitle(pack) }}</small>
            </span>
            <MdIcon
              v-if="isVoicePackSelected(pack.id)"
              name="check"
              :size="18"
              class="tts-drawer-check"
            />
          </button>

          <div v-if="pack.styles.length > 1" class="tts-drawer-style-row" role="group" :aria-label="t('情感风格')">
            <button
              v-for="style in pack.styles"
              :key="style.id"
              type="button"
              class="tts-style-chip"
              :class="{ 'is-active': pack.activeStyleId === style.id && isVoicePackSelected(pack.id) }"
              @click="onPickDrawerVoicePack(pack.id, style.id)"
            >
              {{ style.label }}
            </button>
          </div>
        </div>
      </div>

      <div v-else class="md-mobile-sheet-card tts-voice-pack-empty">
        <MdIcon name="record_voice_over" :size="20" />
        <span>{{ t('尚未发现角色音色，可扫描本地语音服务或导入 .hvpack 音色包。') }}</span>
      </div>
    </template>

    <!-- 阅读器内抽屉：二级子页切换提供商 -->
    <template v-else-if="drawerPage === 'providers'">
      <div class="md-mobile-sheet-card" role="radiogroup" :aria-label="t('语音提供商')">
        <button
          v-for="item in tts.providers"
          :key="item.id"
          type="button"
          role="radio"
          class="md-mobile-sheet-row tts-drawer-provider-row"
          :class="{ 'is-selected': isProviderSelected(item.id) }"
          :aria-checked="isProviderSelected(item.id)"
          @click="onPickDrawerProvider(item.id)"
        >
          <TtsProviderBadge
            :type="item.type"
            size="sm"
            class="tts-drawer-provider-badge"
            :selected="isProviderSelected(item.id)"
          />
          <span class="md-mobile-sheet-copy">
            <b>{{ item.name }}</b>
            <small class="tts-tabular">{{ providerSummary(item) }} · {{ formatFactor(item.rate) }}×</small>
          </span>
          <MdIcon
            v-if="isProviderSelected(item.id)"
            name="check"
            :size="18"
            class="tts-drawer-check"
          />
        </button>
      </div>
    </template>

    <!-- 阅读器内抽屉主页：播控 + 声音与语速 + 定时关闭 + 更多听书设置 -->
    <template v-else>
      <section class="md-mobile-sheet-card tts-status-card" :aria-label="t('当前朗读')">
        <div class="tts-status-head">
          <span class="tts-status-icon" :class="{ 'is-playing': tts.isPlaying }">
            <MdIcon :name="tts.isPlaying ? 'graphic_eq' : 'headphones'" :size="20" />
          </span>
          <div class="tts-status-meta">
            <p class="tts-status-title">{{ statusHeading }}</p>
            <p v-if="statusSubline" class="tts-status-sub">{{ statusSubline }}</p>
          </div>
          <div v-if="sleepCountdownText || tts.isActive" class="tts-status-trailing">
            <span v-if="sleepCountdownText" class="tts-status-badge">
              <MdIcon name="bedtime" :size="13" />
              <span class="tts-tabular">{{ sleepCountdownText }}</span>
            </span>
            <MdIconButton
              v-if="tts.isActive"
              class="tts-stop-btn"
              :aria-label="t('停止听书')"
              @click="tts.stop()"
            >
              <MdIcon name="stop" :size="18" />
            </MdIconButton>
          </div>
        </div>

        <p v-if="isCurrentBookActive && tts.currentText" class="tts-excerpt">{{ tts.currentText }}</p>
        <p v-if="tts.status === 'error' && tts.errorMessage" class="tts-error-box" role="alert">{{ tts.errorMessage }}</p>

        <!-- 可拖拽章节朗读进度条（含预缓冲指示与当前句时长） -->
        <div v-if="isCurrentBookActive && tts.segmentsCount > 0" class="tts-drawer-progress">
          <div class="tts-drawer-progress-meta">
            <span class="tts-tabular">
              {{ t('第 {0} / {1} 句', { 0: drawerDisplaySegmentIndex + 1, 1: tts.segmentsCount }) }}
              <template v-if="sentenceTimeLabel"> · {{ sentenceTimeLabel }}</template>
            </span>
            <span class="tts-drawer-progress-right tts-tabular">
              <span v-if="tts.bufferedAheadCount > 0" class="tts-buffer-badge">
                {{ t('已预载 {0} 句', { 0: tts.bufferedAheadCount }) }}
              </span>
              <span>{{ drawerProgressPercent }}%</span>
            </span>
          </div>
          <div
            class="tts-drawer-scrubber"
            :class="{ 'is-dragging': drawerScrubbing }"
            :style="{
              '--tts-progress': `${drawerProgressPercent}%`,
              '--tts-buffered': `${drawerBufferedPercent}%`
            }"
          >
            <div class="tts-drawer-track" aria-hidden="true">
              <span class="tts-drawer-track-buffered"></span>
              <span class="tts-drawer-track-fill"></span>
              <span class="tts-drawer-track-thumb"></span>
            </div>
            <input
              class="tts-drawer-range-input"
              type="range"
              :min="0"
              :max="Math.max(0, tts.segmentsCount - 1)"
              :step="1"
              :value="drawerDisplaySegmentIndex"
              :aria-label="t('朗读进度')"
              @pointerdown="onDrawerScrubStart"
              @input="onDrawerScrubInput"
              @change="onDrawerScrubCommit"
              @pointerup="onDrawerScrubEnd"
              @pointercancel="onDrawerScrubEnd"
              @blur="onDrawerScrubEnd"
            />
          </div>
        </div>

        <div class="tts-transport">
          <MdIconButton
            class="tts-transport-btn"
            :disabled="!isCurrentBookActive || !tts.hasPrevChapter"
            :aria-label="t('上一章')"
            @click="tts.prevChapter()"
          >
            <MdIcon name="chevron_left" :size="20" />
          </MdIconButton>
          <MdIconButton
            class="tts-transport-btn"
            :disabled="!isCurrentBookActive || !tts.hasPrevSentence"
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
            <TtsPlayPauseMorphIcon :playing="primaryAction.icon === 'pause'" :size="18" />
            <span>{{ primaryAction.label }}</span>
          </button>
          <MdIconButton
            class="tts-transport-btn"
            :disabled="!isCurrentBookActive || !tts.hasNextSentence"
            :aria-label="t('下一句')"
            @click="tts.nextSentence()"
          >
            <MdIcon name="skip_next" :size="20" />
          </MdIconButton>
          <MdIconButton
            class="tts-transport-btn"
            :disabled="!isCurrentBookActive || !tts.hasNextChapter"
            :aria-label="t('下一章')"
            @click="tts.nextChapter()"
          >
            <MdIcon name="chevron_right" :size="20" />
          </MdIconButton>
        </div>
      </section>

      <section class="md-mobile-sheet-card" :aria-label="t('声音与语速')">
        <button
          type="button"
          class="tts-drawer-entry-row"
          @click="emit('open-voices')"
        >
          <span class="tts-drawer-entry-label">{{ t('角色音色') }}</span>
          <span class="tts-drawer-entry-value">
            <MdIcon name="record_voice_over" :size="16" class="tts-voice-row-icon" />
            <span class="tts-drawer-entry-name">{{ activeVoicePackLabel }}</span>
            <MdIcon name="chevron_right" :size="18" />
          </span>
        </button>
        <div class="tts-drawer-divider"></div>
        <button
          type="button"
          class="tts-drawer-entry-row"
          @click="emit('open-providers')"
        >
          <span class="tts-drawer-entry-label">{{ t('语音提供商') }}</span>
          <span class="tts-drawer-entry-value">
            <TtsProviderBadge
              v-if="tts.activeProvider"
              :type="tts.activeProvider.type"
              size="sm"
              class="tts-entry-badge"
            />
            <span class="tts-drawer-entry-name">{{ tts.activeProvider?.name }}</span>
            <MdIcon name="chevron_right" :size="18" />
          </span>
        </button>
        <div class="tts-drawer-divider"></div>
        <div class="tts-rate-block">
          <MdSliderField
            :label="t('语速')"
            :value-text="`${formatFactor(tts.settings.rate)}×`"
            :model-value="tts.settings.rate"
            :min="TTS_RATE_MIN"
            :max="TTS_RATE_MAX"
            :step="0.05"
            :decrease-label="t('降低语速')"
            :increase-label="t('提高语速')"
            @update:model-value="val => tts.updateSettings({ rate: val })"
          />
        </div>
      </section>

      <h3 class="md-mobile-sheet-label">{{ t('定时关闭') }}</h3>
      <section class="md-mobile-sheet-card tts-sleep-card">
        <MdSegmentedControl
          class="tts-segment"
          :model-value="tts.sleepTimerMode"
          :options="sleepOptions"
          :aria-label="t('定时关闭')"
          @update:model-value="val => tts.setSleepTimer(val as TtsSleepTimerMode)"
        />
      </section>

      <section class="md-mobile-sheet-card tts-more-card">
        <button
          v-if="canStartCurrentBook"
          type="button"
          class="tts-drawer-entry-row"
          @click="openAudiobookFromDrawer"
        >
          <span class="tts-drawer-entry-label">{{ t('制作有声书') }}</span>
          <span class="tts-drawer-entry-value">
            <span v-if="drawerAudiobookBadge" class="tts-cache-pinned-badge tts-tabular">
              {{ drawerAudiobookBadge }}
            </span>
            <MdIcon name="chevron_right" :size="18" class="tts-entry-chevron" />
          </span>
        </button>
        <div v-if="canStartCurrentBook" class="tts-drawer-divider"></div>
        <button
          type="button"
          class="tts-drawer-entry-row"
          @click="openMoreSettings"
        >
          <span class="tts-drawer-entry-label">{{ t('更多听书设置') }}</span>
          <MdIcon name="chevron_right" :size="18" class="tts-entry-chevron" />
        </button>
      </section>
    </template>
  </div>
</template>

<script setup lang="ts">
/* ============================================================================
   HOMURA · 听书设置与控制内容组件（单一源）
   ----------------------------------------------------------------------------
   - settingsOnly === true：设置 → 听书独立详情页（提供商卡片列表 +
     添加/编辑双端浮层 + 精简通用偏好）。
   - settingsOnly === false：阅读器内听书抽屉（紧凑播控 + 提供商快捷胶囊条 +
     语速 + 定时关闭 + 直达管理入口）。
   暴露 primaryAction / runPrimaryAction / focusInitial 以符合双端浮层约定。
   ========================================================================== */

import { computed, onBeforeUnmount, onMounted, reactive, ref, shallowRef } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { formatTtsError } from '../services/ttsEngines.ts';
import {
  getDefaultPreviewText,
  getProviderCatalogItem,
  isProviderRemoteOnline,
  summarizeProvider
} from '../services/ttsProviders.ts';
import {
  TTS_RATE_MAX,
  TTS_RATE_MIN
} from '../services/ttsSettings.ts';
import { TTS_TEMP_CACHE_LIMIT_OPTIONS } from '../services/ttsAudioCache.ts';
import {
  LOCAL_TTS_MODEL_CATALOG,
  type LocalTtsModelId
} from '../services/ttsLocalModels.ts';
import { resolveActiveVoicePackStyle } from '../services/ttsVoicePacks.ts';
import type { TtsProvider, TtsSleepTimerMode, TtsVoicePack } from '../services/ttsTypes.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useTtsStore } from '../stores/tts.ts';
import { useUiStore } from '../stores/ui.ts';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdRange from './MdRange.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSliderField from './MdSliderField.vue';
import MdStableLabel from './MdStableLabel.vue';
import MdSwitch from './MdSwitch.vue';
import SystemDialog from './SystemDialog.vue';
import TtsPlayPauseMorphIcon from './TtsPlayPauseMorphIcon.vue';
import TtsProviderBadge from './TtsProviderBadge.vue';
import TtsProviderEditorSheet from './TtsProviderEditorSheet.vue';

const props = withDefaults(defineProps<{
  settingsOnly?: boolean;
  drawerPage?: 'main' | 'providers' | 'voices';
}>(), {
  settingsOnly: false,
  drawerPage: 'main'
});

const emit = defineEmits<{
  'open-providers': [];
  'open-voices': [];
  'open-audiobook': [];
  'provider-picked': [];
  'voice-picked': [];
}>();

const reader = useReaderStore();
const tts = useTtsStore();
const ui = useUiStore();
const { t } = useI18n();

const primaryBtnRef = shallowRef<HTMLButtonElement | null>(null);
const voicePackInputRef = shallowRef<HTMLInputElement | null>(null);
const openMenuId = ref<string | null>(null);
const editorOpen = ref(false);
const editingProvider = shallowRef<TtsProvider | null>(null);
const pendingDelete = shallowRef<TtsProvider | null>(null);
const previewErrorById = reactive<Record<string, string>>({});
const packImportError = ref('');
const drawerScrubbing = ref(false);
const drawerScrubIndex = ref(0);

const sleepOptions = [
  { value: 'off', label: '关闭' },
  { value: '15m', label: '15分' },
  { value: '30m', label: '30分' },
  { value: '60m', label: '60分' },
  { value: 'chapter', label: '本章' }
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

const primaryAction = computed(() => {
  if (isCurrentBookActive.value) {
    return tts.isPlaying
      ? { label: t('暂停'), icon: 'pause' }
      : { label: t('继续'), icon: 'play_arrow' };
  }
  return { label: t('开始听书'), icon: 'play_arrow' };
});

const activeProvider = computed<TtsProvider | null>(() => (
  tts.activeProvider || tts.providers[0] || null
));

const isStagePreviewTarget = computed(() => {
  if (!tts.previewTargetId) return false;
  if (activeProvider.value && tts.previewTargetId === activeProvider.value.id) return true;
  if (tts.activeVoicePackId && tts.previewTargetId === tts.activeVoicePackId) return true;
  return false;
});

const isStagePreviewLoading = computed(() => (
  tts.previewStatus === 'loading' && isStagePreviewTarget.value
));

const isStagePreviewPlaying = computed(() => (
  tts.previewStatus === 'playing' && isStagePreviewTarget.value
));

const isStageAudioPlaying = computed(() => (
  tts.status === 'playing' || isStagePreviewPlaying.value
));

const stagePreviewButtonLabel = computed(() => {
  if (isStagePreviewLoading.value) return t('合成中');
  if (isStagePreviewPlaying.value) return t('停止试听');
  return t('测试语音');
});

const activePreviewText = computed(() => {
  const provider = activeProvider.value;
  if (!provider) return '';
  return getDefaultPreviewText(provider);
});

const packActionError = computed(() => packImportError.value || tts.voicePacksError);

const activeVoicePackLabel = computed(() => {
  const pack = tts.activeVoicePack;
  if (!pack) return t('未选择');
  const style = resolveActiveVoicePackStyle(pack);
  return style.label && style.label !== '默认' ? `${pack.character} · ${style.label}` : pack.character;
});

const drawerDisplaySegmentIndex = computed(() => (
  drawerScrubbing.value ? drawerScrubIndex.value : tts.segmentIndex
));

const drawerProgressPercent = computed(() => {
  if (tts.segmentsCount <= 0) return 0;
  if (drawerScrubbing.value) {
    return Math.round((drawerScrubIndex.value / Math.max(1, tts.segmentsCount - 1)) * 100);
  }
  return Math.round(Math.min(1, Math.max(0, tts.chapterProgressRatio)) * 100);
});

const drawerBufferedPercent = computed(() => (
  Math.round(Math.min(1, Math.max(0, tts.chapterBufferedRatio)) * 100)
));

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

const sentenceTimeLabel = computed(() => {
  if (tts.sentenceDurationSec <= 0) return '';
  return `${formatClock(tts.sentenceCurrentSec)} / ${formatClock(tts.sentenceDurationSec)}`;
});

function onDrawerScrubStart() {
  drawerScrubIndex.value = tts.segmentIndex;
  drawerScrubbing.value = true;
}

function onDrawerScrubInput(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  if (!Number.isFinite(val)) return;
  drawerScrubbing.value = true;
  drawerScrubIndex.value = Math.max(0, Math.min(Math.max(0, tts.segmentsCount - 1), Math.round(val)));
}

function onDrawerScrubCommit(event: Event) {
  const val = Number((event.target as HTMLInputElement).value);
  drawerScrubbing.value = false;
  if (Number.isFinite(val) && Math.round(val) !== tts.segmentIndex) {
    void tts.seekToSegment(Math.round(val));
  }
}

function onDrawerScrubEnd() {
  drawerScrubbing.value = false;
}

function isVoicePackSelected(id: string): boolean {
  return tts.activeVoicePackId === id;
}

function voicePackSubtitle(pack: TtsVoicePack): string {
  const style = resolveActiveVoicePackStyle(pack);
  const parts: string[] = [];
  if (pack.series) parts.push(pack.series);
  if (style.label && style.label !== '默认') parts.push(style.label);
  if (!parts.length && pack.description) parts.push(pack.description);
  if (!parts.length) parts.push(pack.engine.toUpperCase());
  return parts.join(' · ');
}

function triggerVoicePackImport() {
  packImportError.value = '';
  voicePackInputRef.value?.click();
}

async function onVoicePackFileChange(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  packImportError.value = '';
  try {
    await tts.importVoicePackFile(file);
  } catch (err) {
    packImportError.value = formatTtsError(err);
  }
}

async function onScanLocalVoicePacks() {
  packImportError.value = '';
  await tts.discoverLocalVoicePacks();
}

async function onSelectVoicePack(packId: string, styleId?: string) {
  packImportError.value = '';
  await tts.selectVoicePack(packId, styleId);
}

async function onPickDrawerVoicePack(packId: string, styleId?: string) {
  await onSelectVoicePack(packId, styleId);
  emit('voice-picked');
}

function isVoicePackPreviewLoading(packId: string): boolean {
  return tts.previewStatus === 'loading' && tts.previewTargetId === packId;
}

function isVoicePackPreviewPlaying(packId: string): boolean {
  return tts.previewStatus === 'playing' && tts.previewTargetId === packId;
}

function voicePackPreviewLabel(packId: string): string {
  if (isVoicePackPreviewLoading(packId)) return t('合成中');
  if (isVoicePackPreviewPlaying(packId)) return t('停止试听');
  return t('试听角色音色');
}

async function onPreviewVoicePack(pack: TtsVoicePack) {
  if (isVoicePackPreviewLoading(pack.id)) return;
  if (isVoicePackPreviewPlaying(pack.id)) {
    await tts.stopPreview();
    return;
  }
  packImportError.value = '';
  try {
    await tts.previewVoicePack(pack.id, pack.activeStyleId);
  } catch (err) {
    packImportError.value = formatTtsError(err);
  }
}

async function onDeleteVoicePack(packId: string) {
  packImportError.value = '';
  await tts.deleteVoicePack(packId);
}

const volumePercent = computed(() => (
  Math.max(0, Math.min(100, Math.round(tts.settings.volume * 100)))
));

function setVolumePercent(value: number) {
  const clamped = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
  tts.updateSettings({ volume: Math.round(clamped) / 100 });
}

function providerModeTag(item: TtsProvider): string {
  return isProviderRemoteOnline(item) ? t('在线服务') : t('本地离线');
}

function formatCacheBytes(rawBytes: number): string {
  const bytes = Math.max(0, rawBytes || 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const formattedTempCacheSize = computed(() => formatCacheBytes(tts.diskCacheStats.tempBytes));
const formattedTotalCacheSize = computed(() => formatCacheBytes(tts.diskCacheStats.totalBytes || tts.audioCacheBytes));

const drawerAudiobookBadge = computed(() => {
  const job = tts.audiobookJob;
  if (!job || !reader.currentBook || job.bookId !== reader.currentBook.id) return '';
  if (job.status === 'running' || job.status === 'paused') {
    return `${job.completedChunks}/${job.totalChunks}`;
  }
  return '';
});

function openAudiobookFromDrawer() {
  openMenuId.value = null;
  emit('open-audiobook');
}

function formatFactor(value: number): string {
  return Number(value).toFixed(2).replace(/\.?0+$/, '');
}

function isProviderSelected(id: string): boolean {
  return tts.activeProviderId === id;
}

function providerSummary(item: TtsProvider): string {
  if (item.type === 'system') {
    const matched = item.voiceId ? tts.voices.find(v => v.id === item.voiceId) : null;
    if (matched) return matched.lang ? `${matched.name} (${matched.lang})` : matched.name;
    return t(getProviderCatalogItem('system').label);
  }
  return summarizeProvider(item);
}

async function onSelectProvider(id: string) {
  openMenuId.value = null;
  await tts.selectProvider(id);
}

async function onPickDrawerProvider(id: string) {
  await onSelectProvider(id);
  emit('provider-picked');
}

function toggleProviderMenu(id: string) {
  openMenuId.value = openMenuId.value === id ? null : id;
}

function openCreateEditor() {
  openMenuId.value = null;
  editingProvider.value = null;
  editorOpen.value = true;
}

function openEditEditor(item: TtsProvider) {
  openMenuId.value = null;
  editingProvider.value = item;
  editorOpen.value = true;
}

function closeEditor() {
  editorOpen.value = false;
  editingProvider.value = null;
}

async function onDuplicateProvider(id: string) {
  openMenuId.value = null;
  await tts.duplicateProvider(id);
}

function requestDeleteProvider(item: TtsProvider) {
  openMenuId.value = null;
  if (tts.providers.length <= 1) return;
  if (item.apiKey) {
    pendingDelete.value = item;
    return;
  }
  void tts.deleteProvider(item.id);
}

async function confirmDeleteProvider() {
  const target = pendingDelete.value;
  pendingDelete.value = null;
  if (target) await tts.deleteProvider(target.id);
}

async function runProviderTest(item: TtsProvider) {
  if (isStagePreviewLoading.value) return;
  if (isStagePreviewPlaying.value) {
    await tts.stopPreview();
    return;
  }
  delete previewErrorById[item.id];
  try {
    await tts.previewProvider(item);
  } catch (err) {
    previewErrorById[item.id] = formatTtsError(err);
  }
}

async function runPrimaryAction() {
  if (isCurrentBookActive.value) {
    await tts.togglePlayPause();
    return;
  }
  if (!canStartCurrentBook.value) return;
  await tts.startFromReader();
}

function openMoreSettings() {
  openMenuId.value = null;
  ui.requestSettingsSection('tts');
}

function focusInitial() {
  if (!props.settingsOnly && primaryBtnRef.value) {
    primaryBtnRef.value.focus({ preventScroll: true });
  }
}

function onDocumentPointerDown(event: PointerEvent) {
  if (!openMenuId.value) return;
  const target = event.target as HTMLElement | null;
  if (target?.closest('.tts-provider-menu-anchor')) return;
  openMenuId.value = null;
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && openMenuId.value) {
    event.stopPropagation();
    openMenuId.value = null;
  }
}

const localMirrorOpen = ref(false);
const localMirrorDraft = ref('');
const localHfMirrorDraft = ref('');
const localMirrorError = ref('');

function formatLocalModelSize(bytes: number): string {
  const mib = bytes / (1024 * 1024);
  if (mib >= 1024) {
    return `${(mib / 1024).toFixed(2)} GB`;
  }
  return `${Math.max(1, Math.round(mib))} MB`;
}

const localModelItems = computed(() => {
  const statusMap = new Map(
    (tts.localTtsStatus?.models ?? []).map(m => [m.id, m])
  );
  return LOCAL_TTS_MODEL_CATALOG.map(meta => {
    const st = statusMap.get(meta.id);
    const supported = st ? st.supported : (meta.engine === 'qwen3' ? Boolean(tts.localTtsStatus?.llamaSupported) : Boolean(tts.localTtsStatus?.supported));
    const runtimeOk = st ? st.runtimeInstalled : Boolean(tts.localTtsStatus?.runtimeInstalled);
    const installed = Boolean(st?.installed && runtimeOk);
    const bytes = installed ? (st?.sizeBytes || meta.approxBytes) : meta.approxBytes;
    return {
      ...meta,
      supported,
      installed,
      sizeLabel: formatLocalModelSize(bytes)
    };
  });
});

const localInstalledCount = computed(() => localModelItems.value.filter(item => item.installed).length);

const localProgressPercent = computed(() => {
  const frac = tts.localTtsProgress?.fraction;
  if (typeof frac === 'number' && Number.isFinite(frac)) {
    return Math.round(Math.min(1, Math.max(0, frac)) * 100);
  }
  return 0;
});

const localProgressLabel = computed(() => {
  const p = tts.localTtsProgress;
  if (!p) return '';
  if (p.stage === 'verifying') return t('校验中…');
  if (p.stage === 'extracting-runtime') return t('解压运行时…');
  if (p.stage === 'extracting') return t('解压模型…');
  if (p.stage === 'done') return t('已完成');
  return `${localProgressPercent.value}%`;
});

function isLocalModelActive(modelId: LocalTtsModelId): boolean {
  const meta = LOCAL_TTS_MODEL_CATALOG.find(item => item.id === modelId);
  if (!meta) return false;
  return tts.activeProvider?.type === meta.providerType && tts.activeProvider.model === modelId;
}

function onSaveLocalMirror() {
  localMirrorError.value = '';
  try {
    localMirrorDraft.value = tts.setLocalTtsMirrorUrl(localMirrorDraft.value);
    localHfMirrorDraft.value = tts.setLocalTtsHfMirrorUrl(localHfMirrorDraft.value);
    localMirrorOpen.value = false;
  } catch (err) {
    localMirrorError.value = formatTtsError(err);
  }
}

function onClearLocalMirror() {
  localMirrorError.value = '';
  localMirrorDraft.value = tts.setLocalTtsMirrorUrl('');
  localHfMirrorDraft.value = tts.setLocalTtsHfMirrorUrl('');
}

async function onImportLocalRuntimeOrModel() {
  await tts.importLocalArchive('auto');
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown);
  document.addEventListener('keydown', onDocumentKeydown);
  tts.refreshAudioCacheStats();
  if (tts.settings.engine === 'system' && tts.voices.length === 0) {
    void tts.refreshVoices();
  }
  localMirrorDraft.value = tts.localTtsMirrorUrl;
  localHfMirrorDraft.value = tts.localTtsHfMirrorUrl;
  void tts.refreshLocalTtsStatus();
  void tts.discoverLocalVoicePacks(undefined, { silent: true });
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown);
  document.removeEventListener('keydown', onDocumentKeydown);
});

defineExpose({
  primaryAction,
  runPrimaryAction,
  focusInitial
});
</script>

<style scoped>
.tts-content {
  display: block;
}

.tts-studio {
  container-type: inline-size;
  container-name: tts-studio;
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.tts-surface-card {
  border-radius: 24px;
  background: var(--md-surface);
  color: var(--md-on-surface);
}

/* 顶部音频控制台：左高右叠 */
.tts-studio-deck {
  display: grid;
  grid-template-columns: minmax(0, 1.22fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.tts-stage-card {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: flex;
  min-width: 0;
  flex-direction: column;
  justify-content: space-between;
  gap: 16px;
  padding: 20px 22px;
  border-radius: 24px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 100%
  );
  color: var(--md-on-primary-container);
}

.tts-stage-watermark {
  position: absolute;
  right: -30px;
  bottom: -32px;
  z-index: -1;
  width: 158px;
  height: 158px;
  color: var(--md-on-primary-container);
  opacity: 0.11;
  pointer-events: none;
  transition: transform 420ms var(--md-ease-spring, ease), opacity 240ms ease;
}

.tts-stage-watermark.is-playing {
  opacity: 0.16;
  animation: tts-watermark-spin 18s linear infinite;
}

@keyframes tts-watermark-spin {
  from { transform: rotate(0deg); }
  to { transform: rotate(360deg); }
}

.tts-stage-head {
  display: flex;
  align-items: center;
  gap: 13px;
  min-width: 0;
}

.tts-stage-badge {
  width: 46px;
  height: 46px;
  flex: none;
}

.tts-stage-copy {
  min-width: 0;
  flex: 1;
}

.tts-stage-title {
  margin: 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.24;
  letter-spacing: -0.015em;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-stage-sub {
  margin: 3px 0 0;
  color: color-mix(in oklab, var(--md-on-primary-container) 74%, transparent);
  font-size: 12.5px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-stage-mode {
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-primary-container) 10%, transparent);
  color: var(--md-on-primary-container);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}

.tts-wave-stage {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 15px 16px 14px;
  border-radius: 16px;
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-primary) 12%, transparent);
}

.tts-waveform {
  display: flex;
  align-items: center;
  gap: 5px;
  height: 32px;
}

.tts-waveform i {
  display: block;
  width: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary) 46%, transparent);
  transform-origin: center;
}

.tts-waveform i:nth-child(1) { height: 10px; }
.tts-waveform i:nth-child(2) { height: 18px; }
.tts-waveform i:nth-child(3) { height: 26px; }
.tts-waveform i:nth-child(4) { height: 15px; }
.tts-waveform i:nth-child(5) { height: 30px; }
.tts-waveform i:nth-child(6) { height: 22px; }
.tts-waveform i:nth-child(7) { height: 12px; }
.tts-waveform i:nth-child(8) { height: 28px; }
.tts-waveform i:nth-child(9) { height: 20px; }
.tts-waveform i:nth-child(10) { height: 14px; }
.tts-waveform i:nth-child(11) { height: 25px; }
.tts-waveform i:nth-child(12) { height: 17px; }
.tts-waveform i:nth-child(13) { height: 11px; }
.tts-waveform i:nth-child(14) { height: 16px; }

.tts-waveform.is-active i {
  background: var(--md-primary);
  animation: tts-wave-pulse 760ms ease-in-out infinite alternate;
}

.tts-waveform.is-active i:nth-child(2) { animation-delay: 80ms; }
.tts-waveform.is-active i:nth-child(3) { animation-delay: 160ms; }
.tts-waveform.is-active i:nth-child(4) { animation-delay: 240ms; }
.tts-waveform.is-active i:nth-child(5) { animation-delay: 110ms; }
.tts-waveform.is-active i:nth-child(6) { animation-delay: 290ms; }
.tts-waveform.is-active i:nth-child(7) { animation-delay: 190ms; }
.tts-waveform.is-active i:nth-child(8) { animation-delay: 60ms; }
.tts-waveform.is-active i:nth-child(9) { animation-delay: 220ms; }
.tts-waveform.is-active i:nth-child(10) { animation-delay: 310ms; }
.tts-waveform.is-active i:nth-child(11) { animation-delay: 140ms; }
.tts-waveform.is-active i:nth-child(12) { animation-delay: 260ms; }
.tts-waveform.is-active i:nth-child(13) { animation-delay: 95ms; }
.tts-waveform.is-active i:nth-child(14) { animation-delay: 185ms; }

@keyframes tts-wave-pulse {
  from { transform: scaleY(0.36); }
  to { transform: scaleY(1); }
}

.tts-stage-quote {
  margin: 0;
  color: color-mix(in oklab, var(--md-on-surface) 84%, transparent);
  font-size: 12.5px;
  line-height: 1.5;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tts-stage-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

.tts-stage-test-btn,
.tts-stage-edit-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 38px;
  padding: 0 16px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.tts-stage-test-btn {
  min-width: 112px;
  justify-content: center;
}

.tts-stage-test-btn[aria-busy="true"],
.tts-pack-icon-btn[aria-busy="true"] {
  cursor: default;
}

.tts-synth-spinner {
  width: 18px;
  height: 18px;
  flex: none;
  animation: tts-synth-rotate 1.4s linear infinite;
}

.tts-synth-spinner-track {
  fill: none;
  stroke: color-mix(in oklab, currentColor 24%, transparent);
  stroke-width: 2.6;
}

.tts-synth-spinner-arc {
  fill: none;
  stroke: currentColor;
  stroke-width: 2.6;
  stroke-linecap: round;
  stroke-dasharray: 4 56;
  stroke-dashoffset: 0;
  animation: tts-synth-dash 1.4s ease-in-out infinite;
}

@keyframes tts-synth-rotate {
  to {
    transform: rotate(360deg);
  }
}

@keyframes tts-synth-dash {
  0% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: 0;
  }
  50% {
    stroke-dasharray: 38 56;
    stroke-dashoffset: -14;
  }
  100% {
    stroke-dasharray: 4 56;
    stroke-dashoffset: -56.5;
  }
}

.tts-stage-edit-btn {
  border: 0;
  background: color-mix(in oklab, var(--md-surface) 78%, transparent);
  color: var(--md-on-primary-container);
  cursor: pointer;
  transition: background-color 160ms ease;
}

.tts-stage-edit-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.tts-stage-error {
  margin: 0;
  padding: 9px 12px;
  border-radius: 12px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

/* 右侧叠放多色阶 Expressive Bento 控制卡 */
.tts-control-stack {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
}

.tts-bento-card {
  border-radius: 22px;
  overflow: hidden;
}

.tts-tuner-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-secondary-container) 72%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-secondary-container) 86%, var(--md-surface)) 100%
  );
  color: var(--md-on-secondary-container);
}

.tts-utility-card {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  padding: 10px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-tertiary-container) 46%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-tertiary-container) 60%, var(--md-surface)) 100%
  );
  color: var(--md-on-tertiary-container);
}

.tts-control-label {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: inherit;
}

.tts-shape-badge {
  flex: none;
  width: 30px;
  height: 30px;
  transition: transform 280ms var(--md-ease-spring, ease);
}

.tts-shape-badge.is-secondary {
  color: color-mix(in oklab, var(--md-on-secondary-container) 13%, transparent);
}

.tts-shape-badge.is-secondary :deep(.md3-icon) {
  color: var(--md-on-secondary-container);
}

.tts-shape-badge.is-tertiary {
  color: color-mix(in oklab, var(--md-on-tertiary-container) 13%, transparent);
}

.tts-shape-badge.is-tertiary :deep(.md3-icon) {
  color: var(--md-on-tertiary-container);
}

.tts-control-trailing {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.tts-control-chevron {
  flex: none;
  color: inherit;
  opacity: 0.72;
}

.tts-value-pill {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 24px;
  padding: 0 10px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 66%, transparent);
  color: var(--md-on-secondary-container);
  font-size: 12px;
  font-weight: 700;
}

.tts-tuner-speed-row {
  display: flex;
  width: 100%;
  min-height: 46px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color 150ms ease;
}

.tts-tuner-speed-row:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
  border-radius: 14px;
}

.tts-tuner-volume {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 14px 13px;
  border-radius: 16px;
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-secondary) 12%, transparent);
}

.tts-tuner-volume-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.tts-tuner-volume-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.tts-vol-step {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-secondary-container) 11%, transparent);
  color: var(--md-on-secondary-container);
  font-size: 15px;
  font-weight: 600;
  line-height: 1;
  cursor: pointer;
  transition: background-color 150ms ease;
}

.tts-vol-step:disabled {
  opacity: 0.35;
  cursor: default;
}

.tts-vol-step:focus-visible {
  outline: 2px solid var(--md-on-secondary-container);
  outline-offset: 2px;
}

.tts-vol-range {
  min-width: 0;
  flex: 1;
}

.tts-utility-switch {
  padding: 10px 10px;
  color: var(--md-on-tertiary-container);
}

.tts-utility-cache {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 11px 14px;
  border-radius: 16px;
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-tertiary) 12%, transparent);
}

.tts-utility-cache-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex-wrap: wrap;
}

.tts-cache-size {
  color: color-mix(in oklab, var(--md-on-tertiary-container) 74%, transparent);
  font-size: 12.5px;
  font-weight: 600;
}

.tts-cache-clear-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 30px;
  padding: 0 12px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-tertiary-container) 12%, transparent);
  color: var(--md-on-tertiary-container);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, opacity 150ms ease;
}

.tts-cache-clear-btn:disabled {
  opacity: 0.42;
  cursor: default;
}

.tts-cache-clear-btn:focus-visible {
  outline: 2px solid var(--md-on-tertiary-container);
  outline-offset: 2px;
}

.tts-cache-limit-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tts-cache-limit-chip {
  height: 28px;
  padding: 0 11px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 56%, transparent);
  color: color-mix(in oklab, var(--md-on-tertiary-container) 82%, transparent);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.tts-cache-limit-chip.is-active {
  background: var(--md-tertiary);
  color: var(--md-on-tertiary);
}

.tts-cache-limit-chip:focus-visible {
  outline: 2px solid var(--md-on-tertiary-container);
  outline-offset: 2px;
}

.tts-cache-books {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 4px;
  border-top: 1px solid color-mix(in oklab, var(--md-on-tertiary-container) 12%, transparent);
}

.tts-cache-books-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.tts-cache-books-label {
  font-size: 11.5px;
  font-weight: 600;
  color: color-mix(in oklab, var(--md-on-tertiary-container) 78%, transparent);
}

.tts-cache-all-clear {
  border: 0;
  padding: 2px 8px;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-tertiary-container);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}

.tts-cache-all-clear:focus-visible {
  outline: 2px solid var(--md-on-tertiary-container);
  outline-offset: 2px;
}

.tts-cache-book-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 6px 8px;
  border-radius: 12px;
  background: color-mix(in oklab, var(--md-surface) 48%, transparent);
}

.tts-cache-book-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  font-weight: 500;
  color: var(--md-on-tertiary-container);
}

.tts-cache-pinned-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-tertiary) 20%, transparent);
  color: var(--md-on-tertiary-container);
  font-size: 10.5px;
  font-weight: 700;
  line-height: 1.4;
}

.tts-cache-book-size {
  flex: none;
  font-size: 11.5px;
  font-weight: 600;
  color: color-mix(in oklab, var(--md-on-tertiary-container) 74%, transparent);
}

.tts-cache-book-del {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-tertiary-container);
  cursor: pointer;
}

.tts-cache-book-del:focus-visible {
  outline: 2px solid var(--md-on-tertiary-container);
  outline-offset: 2px;
}

/* 下方: 语音提供商表面大卡 */
.tts-providers-card {
  padding: 18px 20px 20px;
}

.tts-surface-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 14px;
}

.tts-surface-title {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  color: var(--md-on-surface);
}

.tts-surface-badge {
  flex: none;
  width: 30px;
  height: 30px;
}

.tts-group-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 22px;
  height: 20px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

.tts-add-provider-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 34px;
  padding: 0 14px 0 10px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.tts-provider-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.tts-provider-card {
  position: relative;
  display: flex;
  min-width: 0;
  min-height: 104px;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  border-radius: 18px;
  padding: 14px 12px 13px 15px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  transition:
    background-color 220ms var(--md-ease-emphasized, ease),
    border-radius 280ms var(--md-ease-spring, ease),
    color 200ms var(--md-ease-emphasized, ease),
    transform 180ms var(--md-ease-spring, ease),
    box-shadow 200ms ease;
}

.tts-provider-card:not(.is-menu-open):has(.tts-provider-select-hit:active) {
  transform: translateY(0) scale(0.985);
}

.tts-provider-card.is-menu-open {
  z-index: 40;
}

.tts-provider-card.is-selected {
  border-radius: 22px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 100%
  );
  color: var(--md-on-primary-container);
}

.tts-provider-main {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.tts-provider-select-hit {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 12px;
  padding: 2px 0;
  border: none;
  background: transparent;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.tts-provider-select-hit::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 1;
  border-radius: inherit;
}

.tts-provider-select-hit:focus-visible {
  outline: none;
}

.tts-provider-select-hit:focus-visible::after {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.tts-provider-avatar {
  transition: transform 220ms var(--md-ease-spring, ease);
}

.tts-provider-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.tts-provider-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13.5px;
  font-weight: 700;
  line-height: 1.3;
}

.tts-provider-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.35;
  color: var(--md-on-surface-variant);
}

.tts-provider-card.is-selected .tts-provider-sub {
  color: color-mix(in oklab, var(--md-on-primary-container) 78%, transparent);
}

.tts-provider-foot {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 4px 0 2px;
  pointer-events: none;
}

.tts-mode-chip,
.tts-speed-chip {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 9px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 76%, transparent);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
  transition: background-color 180ms ease, color 180ms ease;
}

.tts-provider-card.is-selected .tts-mode-chip,
.tts-provider-card.is-selected .tts-speed-chip {
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  color: var(--md-on-primary-container);
}

.tts-selected-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  color: var(--md-primary);
  opacity: 0;
  transform: scale(0.45) rotate(-24deg);
  pointer-events: none;
  transition:
    opacity 180ms ease,
    transform 320ms var(--md-ease-spring, ease);
}

.tts-selected-badge.is-checked {
  opacity: 1;
  transform: scale(1) rotate(0deg);
}

.tts-selected-shape {
  width: 26px;
  height: 26px;
}

.tts-selected-shape :deep(.md3-icon) {
  color: var(--md-on-primary);
}

.tts-provider-menu-anchor {
  position: relative;
  z-index: 2;
  flex: none;
}

.tts-provider-more-btn {
  width: 36px;
  height: 36px;
  color: var(--md-on-surface-variant);
}

.tts-provider-more-btn.is-selected-tone {
  color: var(--md-on-primary-container);
}

.tts-provider-menu {
  position: absolute;
  top: calc(100% + 4px);
  right: 0;
  z-index: 35;
  min-width: 144px;
  padding: 6px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  border-radius: 16px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  box-shadow: 0 8px 24px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent);
}

.tts-provider-menu .md-menu-item {
  display: flex;
  width: 100%;
  min-height: 38px;
  padding: 0 12px;
  align-items: center;
  gap: 10px;
  border: none;
  border-radius: 10px;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  cursor: pointer;
}

.tts-provider-menu .md-menu-item:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.tts-provider-menu .md-menu-item.is-danger {
  color: var(--md-error);
}

.tts-switch-copy b {
  font-size: var(--settings-detail-row-title-size, 14px);
  font-weight: 500;
}

.tts-tabular {
  font-variant-numeric: tabular-nums;
}

.tts-status-card {
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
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
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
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
  line-height: 1.35;
}

.tts-status-sub {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--md-on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-status-trailing {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.tts-status-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 9px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 11px;
  font-weight: 600;
}

.tts-stop-btn {
  width: 32px;
  height: 32px;
  color: var(--md-error);
  background: color-mix(in oklab, var(--md-error-container) 65%, transparent);
}

.tts-excerpt {
  margin: 0;
  padding: 10px 12px;
  border-radius: 14px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.55;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.tts-error-box {
  margin: 0;
  padding: 9px 12px;
  border-radius: 14px;
  background: var(--md-error-container);
  color: var(--md-on-error-container);
  font-size: 12px;
  line-height: 1.45;
}

.tts-transport {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
}

.tts-transport-btn {
  width: 36px;
  height: 36px;
  color: var(--md-on-surface-variant);
}

.tts-play-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 104px;
  min-height: 40px;
  padding: 0 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.tts-drawer-entry-row {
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
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.tts-drawer-entry-row:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -4px;
  border-radius: 14px;
}

.tts-drawer-entry-label {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  font-weight: 500;
}

.tts-drawer-entry-value {
  display: inline-flex;
  min-width: 0;
  max-width: 64%;
  align-items: center;
  gap: 6px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}

.tts-entry-badge {
  width: 22px;
  height: 22px;
  border-radius: 7px;
}

.tts-entry-badge :deep(.tts-badge-glyph) {
  font-size: 11px;
}

.tts-drawer-entry-name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tts-entry-chevron {
  flex: none;
  color: var(--md-on-surface-variant);
  opacity: 0.72;
}

.tts-drawer-divider {
  height: 1px;
  margin: 0;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.tts-rate-block {
  padding: 12px 16px 10px;
}

.tts-sleep-card {
  padding: 10px 14px;
}

.tts-segment {
  width: 100%;
  --md-segmented-bg: var(--md-surface-low);
}

.tts-segment :deep(.md-segmented-option) {
  min-height: 34px;
  padding-inline: 4px;
  font-size: 12px;
}

.tts-more-card {
  margin-top: 14px;
}

.tts-drawer-provider-row {
  min-height: 58px;
  padding: 12px 16px;
  cursor: pointer;
}

.tts-drawer-provider-row + .tts-drawer-provider-row::before {
  right: 0;
  left: 0;
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.tts-drawer-provider-row.is-selected {
  background: color-mix(in oklab, var(--md-primary-container) 36%, transparent);
}

.tts-drawer-provider-badge {
  width: 36px;
  height: 36px;
}

.tts-drawer-provider-badge :deep(.tts-badge-glyph) {
  font-size: 15px;
}

.tts-drawer-check {
  flex: none;
  color: var(--md-primary);
}

html[data-surface-material="frosted"] .tts-surface-card {
  background: var(--md-glass-surface);
  -webkit-backdrop-filter: var(--md-glass-blur);
  backdrop-filter: var(--md-glass-blur);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-surface-material="frosted"] .tts-stage-card,
html[data-surface-material="frosted"] .tts-bento-card {
  --tts-bento-glass-alpha: calc(74% + (50 - var(--md-glass-level, 50)) * 0.4%);
  -webkit-backdrop-filter: var(--md-glass-blur);
  backdrop-filter: var(--md-glass-blur);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-mode="dark"][data-surface-material="frosted"] .tts-stage-card,
html[data-mode="dark"][data-surface-material="frosted"] .tts-bento-card {
  --tts-bento-glass-alpha: calc(78% + (50 - var(--md-glass-level, 50)) * 0.36%);
}

html[data-surface-material="frosted"] .tts-stage-card {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .tts-tuner-card {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 72%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 86%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .tts-utility-card {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 46%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 60%, var(--md-surface)) var(--tts-bento-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .tts-wave-stage,
html[data-surface-material="frosted"] .tts-tuner-volume,
html[data-surface-material="frosted"] .tts-utility-cache,
html[data-surface-material="frosted"] .tts-stage-edit-btn,
html[data-surface-material="frosted"] .tts-value-pill,
html[data-surface-material="frosted"] .tts-vol-step,
html[data-surface-material="frosted"] .tts-provider-card:not(.is-selected),
html[data-surface-material="frosted"] .tts-local-model-card:not(.is-selected),
html[data-surface-material="frosted"] .tts-voice-pack-card:not(.is-selected),
html[data-surface-material="frosted"] .tts-voice-pack-empty,
html[data-surface-material="frosted"] .tts-mode-chip,
html[data-surface-material="frosted"] .tts-speed-chip,
html[data-surface-material="frosted"] .tts-status-icon:not(.is-playing),
html[data-surface-material="frosted"] .tts-excerpt {
  background: var(--md-glass-control);
}

html[data-surface-material="frosted"] .tts-provider-card:not(.is-selected),
html[data-surface-material="frosted"] .tts-local-model-card:not(.is-selected),
html[data-surface-material="frosted"] .tts-voice-pack-card:not(.is-selected) {
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-surface-material="frosted"] .tts-provider-card.is-selected,
html[data-surface-material="frosted"] .tts-local-model-card.is-selected,
html[data-surface-material="frosted"] .tts-voice-pack-card.is-selected {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 78%, transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 84%, transparent) 100%
  );
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-surface-material="frosted"] .tts-provider-menu {
  background: var(--md-glass-surface-strong);
  border-color: var(--md-glass-border);
  backdrop-filter: var(--md-glass-blur);
  -webkit-backdrop-filter: var(--md-glass-blur);
}

html[data-surface-material="frosted"] .tts-stage-error,
html[data-surface-material="frosted"] .tts-error-box {
  background: color-mix(in oklab, var(--md-error-container) 78%, transparent);
}

html[data-mode="dark"][data-black="pure"] .tts-stage-card,
html[data-mode="dark"][data-black="pure"] .tts-tuner-card,
html[data-mode="dark"][data-black="pure"] .tts-utility-card,
html[data-mode="dark"][data-black="pure"] .tts-wave-stage,
html[data-mode="dark"][data-black="pure"] .tts-tuner-volume,
html[data-mode="dark"][data-black="pure"] .tts-utility-cache,
html[data-mode="dark"][data-black="pure"] .tts-local-model-card,
html[data-mode="dark"][data-black="pure"] .tts-voice-pack-card,
html[data-mode="dark"][data-black="pure"] .tts-provider-card {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.tts-hidden-file-input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.tts-voice-packs-card {
  padding: 18px 20px 20px;
}

.tts-surface-actions {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.tts-pack-action-btn,
.tts-drawer-pack-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 34px;
  padding: 0 12px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
}

.tts-pack-error,
.tts-drawer-pack-error {
  margin-bottom: 12px;
}

.tts-voice-pack-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.tts-voice-pack-card {
  display: flex;
  min-width: 0;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 12px 13px 15px;
  border-radius: 18px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  transition:
    background-color 220ms var(--md-ease-emphasized, ease),
    border-radius 260ms var(--md-ease-spring, ease),
    color 200ms var(--md-ease-emphasized, ease);
}

.tts-voice-pack-card.is-selected {
  border-radius: 22px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 100%
  );
  color: var(--md-on-primary-container);
}

.tts-voice-pack-head {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.tts-voice-pack-select-hit {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 11px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.tts-voice-pack-select-hit:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
  border-radius: 12px;
}

.tts-pack-avatar {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  overflow: hidden;
  border-radius: 14px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 15px;
  font-weight: 700;
}

.tts-pack-avatar.is-sm {
  width: 34px;
  height: 34px;
  border-radius: 11px;
  font-size: 13px;
}

.tts-pack-avatar.has-img {
  background: var(--md-surface);
}

.tts-pack-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tts-pack-quick-btns {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.tts-pack-icon-btn {
  width: 32px;
  height: 32px;
  color: inherit;
}

.tts-style-chips,
.tts-drawer-style-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.tts-drawer-style-row {
  padding: 0 14px 12px 58px;
}

.tts-style-chip {
  display: inline-flex;
  align-items: center;
  min-height: 26px;
  padding: 0 10px;
  border: 0;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 72%, transparent);
  color: var(--md-on-surface-variant);
  font: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  transition: background-color 150ms ease, color 150ms ease;
}

.tts-style-chip.is-active {
  background: var(--md-primary);
  color: var(--md-on-primary);
}

.tts-style-chip:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.tts-local-models-card {
  padding: 18px 20px 20px;
}

.tts-local-model-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tts-local-model-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 18px;
  background: var(--md-surface-low);
  color: var(--md-on-surface);
  transition:
    background-color 220ms var(--md-ease-emphasized, ease),
    border-radius 260ms var(--md-ease-spring, ease),
    color 200ms var(--md-ease-emphasized, ease);
}

.tts-local-model-card.is-selected {
  border-radius: 22px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 100%
  );
  color: var(--md-on-primary-container);
}

.tts-local-model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
}

.tts-local-model-main {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: flex-start;
  gap: 12px;
}

.tts-local-model-badge {
  flex: none;
  margin-top: 1px;
}

.tts-local-model-info {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 5px;
}

.tts-local-model-title-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.tts-local-model-sub {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.4;
}

.tts-local-model-dot {
  margin: 0 5px;
  opacity: 0.65;
}

.tts-local-model-size {
  font-weight: 600;
}

.tts-local-model-card.is-selected .tts-local-model-sub {
  color: color-mix(in oklab, var(--md-on-primary-container) 78%, transparent);
}

.tts-local-status-chip.is-installed {
  background: color-mix(in oklab, var(--md-primary-container) 56%, var(--md-surface));
  color: var(--md-on-primary-container);
}

.tts-local-model-card.is-selected .tts-mode-chip {
  background: color-mix(in oklab, var(--md-surface) 64%, transparent);
  color: var(--md-on-primary-container);
}

.tts-local-model-tags {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.tts-local-model-actions {
  display: inline-flex;
  flex: none;
  align-items: center;
  flex-wrap: nowrap;
  gap: 6px;
}

.tts-local-action-btn {
  min-height: 34px;
  padding: 0 13px;
  font-size: 12px;
  white-space: nowrap;
}

.tts-local-mirror-panel {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.tts-local-mirror-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tts-local-mirror-input {
  flex: 1;
  min-width: 0;
  height: 36px;
  padding: 0 12px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
  border-radius: 12px;
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 12px;
}

.tts-local-mirror-input:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.tts-local-progress {
  display: flex;
  align-items: center;
  gap: 8px;
}

.tts-local-progress-track {
  flex: 1;
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 48%, transparent);
}

.tts-local-progress-fill {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 160ms var(--md-ease-emphasized);
}

.tts-local-progress-text {
  flex: none;
  font-size: 11px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
}

@media (prefers-reduced-motion: reduce) {
  .tts-local-model-card,
  .tts-local-progress-fill {
    transition: none;
  }
}

.tts-voice-packs-card.is-empty {
  padding: 14px 20px 16px;
}

.tts-voice-packs-card.is-empty .tts-surface-head {
  margin-bottom: 10px;
}

.tts-voice-pack-empty {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-radius: 14px;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.4;
}

.tts-drawer-pack-actions {
  display: flex;
  gap: 8px;
  padding: 10px 12px;
  margin-bottom: 10px;
}

.tts-drawer-pack-btn {
  flex: 1;
  justify-content: center;
}

.tts-drawer-voice-item + .tts-drawer-voice-item {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.tts-voice-row-icon {
  color: var(--md-primary);
}

.tts-drawer-progress {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
  padding: 8px 10px;
  border-radius: 14px;
  background: var(--md-surface-low);
}

.tts-drawer-progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

.tts-drawer-progress-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.tts-buffer-badge {
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 10.5px;
  font-weight: 600;
}

.tts-drawer-scrubber {
  position: relative;
  display: flex;
  align-items: center;
  height: 22px;
}

.tts-drawer-track {
  position: relative;
  width: 100%;
  height: 5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
  pointer-events: none;
}

.tts-drawer-track-buffered {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--tts-buffered, 0%);
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-primary) 26%, transparent);
  transition: width 220ms var(--md-ease-emphasized, ease);
}

.tts-drawer-track-fill {
  position: absolute;
  inset: 0 auto 0 0;
  width: var(--tts-progress, 0%);
  border-radius: 999px;
  background: var(--md-primary);
  transition: width 160ms linear;
}

.tts-drawer-scrubber.is-dragging .tts-drawer-track-fill {
  transition: none;
}

.tts-drawer-track-thumb {
  position: absolute;
  top: 50%;
  left: var(--tts-progress, 0%);
  width: 13px;
  height: 13px;
  border-radius: 50%;
  background: var(--md-primary);
  transform: translate(-50%, -50%);
  box-shadow: 0 1px 4px color-mix(in oklab, var(--md-shadow-color-soft) 35%, transparent);
}

.tts-drawer-range-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

@media (hover: hover) and (pointer: fine) {
  .tts-stage-card:hover .tts-stage-watermark:not(.is-playing) {
    transform: rotate(10deg) scale(1.05);
    opacity: 0.16;
  }

  .tts-stage-edit-btn:hover {
    background: color-mix(in oklab, var(--md-surface) 92%, transparent);
  }

  .tts-tuner-speed-row:hover {
    background: color-mix(in oklab, var(--md-on-secondary-container) 6%, transparent);
  }

  .tts-tuner-speed-row:hover .tts-shape-badge {
    transform: rotate(-10deg) scale(1.08);
  }

  .tts-vol-step:hover:not(:disabled) {
    background: color-mix(in oklab, var(--md-on-secondary-container) 19%, transparent);
  }

  .tts-cache-clear-btn:hover:not(:disabled) {
    background: color-mix(in oklab, var(--md-on-tertiary-container) 20%, transparent);
  }

  .tts-provider-card:not(.is-menu-open):hover {
    transform: translateY(-2px);
    box-shadow: 0 8px 20px color-mix(in oklab, var(--md-shadow-color-soft) 14%, transparent);
  }

  .tts-provider-card.is-selected:not(.is-menu-open):hover {
    transform: translateY(-1.5px);
  }

  .tts-provider-card:not(.is-menu-open):hover .tts-provider-avatar {
    transform: scale(1.06);
  }

  html:not([data-surface-material="frosted"]) .tts-provider-card:not(.is-selected):hover {
    background: color-mix(in oklab, var(--md-primary-container) 42%, var(--md-surface-high));
  }

  html:not([data-surface-material="frosted"]) .tts-local-model-card:not(.is-selected):hover {
    background: color-mix(in oklab, var(--md-primary-container) 30%, var(--md-surface-high));
  }

  html[data-surface-material="frosted"] .tts-provider-card:not(.is-selected):hover {
    background: color-mix(in oklab, var(--md-primary-container) 34%, var(--md-glass-surface-strong));
    box-shadow:
      inset 0 0 0 1px var(--md-glass-border),
      0 8px 20px color-mix(in oklab, var(--md-shadow-color-soft) 14%, transparent);
  }

  html[data-surface-material="frosted"] .tts-local-model-card:not(.is-selected):hover {
    background: color-mix(in oklab, var(--md-primary-container) 26%, var(--md-glass-surface-strong));
  }

  html[data-surface-material="frosted"] .tts-provider-card.is-selected:not(.is-menu-open):hover {
    box-shadow:
      inset 0 0 0 1px var(--md-glass-border),
      0 8px 20px color-mix(in oklab, var(--md-shadow-color-soft) 14%, transparent);
  }

  html[data-mode="dark"][data-black="pure"] .tts-provider-card:not(.is-menu-open):hover {
    box-shadow:
      inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 58%, transparent),
      0 8px 20px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent);
  }

  .tts-provider-menu .md-menu-item:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-on-surface) 6%, transparent);
  }

  .tts-drawer-entry-row:hover {
    background: var(--md-surface-low);
  }
}

@container tts-studio (max-width: 719px) {
  .tts-studio-deck {
    grid-template-columns: 1fr;
  }
}

@container tts-studio (max-width: 639px) {
  .tts-provider-list,
  .tts-voice-pack-list {
    grid-template-columns: 1fr;
  }

  .tts-providers-card,
  .tts-local-models-card,
  .tts-voice-packs-card {
    padding: 16px;
  }

  .tts-voice-packs-card.is-empty {
    padding: 14px 16px;
  }

  .tts-local-model-row {
    flex-direction: column;
    align-items: stretch;
    gap: 12px;
  }

  .tts-local-model-actions {
    justify-content: flex-end;
  }
}

@media (max-width: 899px) {
  .tts-status-card {
    padding: 12px 14px;
  }

  .tts-drawer-entry-row {
    min-height: 46px;
    padding: 9px 14px;
  }

  .tts-rate-block {
    padding: 10px 14px 12px;
  }

  .tts-sleep-card {
    padding: 10px 12px;
  }

  .tts-segment :deep(.md-segmented-option) {
    padding-inline: 2px;
    font-size: 11.5px;
  }

  .tts-drawer-provider-row {
    padding: 10px 14px;
  }

  .tts-more-card {
    margin-top: 12px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tts-stage-watermark,
  .tts-shape-badge,
  .tts-stage-edit-btn,
  .tts-tuner-speed-row,
  .tts-vol-step,
  .tts-cache-clear-btn,
  .tts-voice-pack-card,
  .tts-style-chip,
  .tts-drawer-track-buffered,
  .tts-drawer-track-fill,
  .tts-provider-card,
  .tts-provider-avatar,
  .tts-mode-chip,
  .tts-speed-chip,
  .tts-selected-badge {
    transition: none;
  }

  .tts-provider-card:not(.is-menu-open):hover,
  .tts-provider-card.is-selected:not(.is-menu-open):hover,
  .tts-provider-card:not(.is-menu-open):hover .tts-provider-avatar,
  .tts-provider-card:not(.is-menu-open):has(.tts-provider-select-hit:active) {
    transform: none;
  }

  .tts-stage-watermark.is-playing,
  .tts-waveform.is-active i {
    animation: none;
  }

  .tts-synth-spinner {
    animation-duration: 2.4s;
  }

  .tts-synth-spinner-arc {
    animation: none;
    stroke-dasharray: 18 56;
    stroke-dashoffset: 0;
  }
}
</style>
