<template>
  <div ref="pageRef" class="settings-page" :class="{ 'md-bottom-nav-space': isCompact }" :inert="!!activeSection">
    <header
      class="settings-topbar md-topbar-fade"
      :style="isCompact ? { paddingTop: 'env(safe-area-inset-top)' } : null"
    >
      <div class="settings-topbar-inner">
        <div class="settings-topbar-title">
          <Transition name="md-topbar-title" appear>
            <h1 class="md-topbar-title">{{ t('设置') }}</h1>
          </Transition>
        </div>
      </div>
    </header>
    <div v-if="isCompact && $slots.status" class="settings-import-status">
      <slot name="status"></slot>
    </div>
    <div class="settings-grid">
      <div class="settings-row-hero">
        <section class="settings-card settings-appearance" aria-labelledby="settings-appearance-title">
          <div class="settings-card-head">
            <h2 id="settings-appearance-title">
              <MdIcon name="palette" />
              {{ t('外观') }}
            </h2>
            <div class="settings-card-head-end">
              <i class="settings-theme-dot" aria-hidden="true"></i>
              <span>{{ t(themeLabel) }}</span>
              <button
                type="button"
                class="settings-card-open"
                :aria-label="t('更多外观设置')"
                @click="openSection('appearance')"
              >
                <MdIcon name="chevron_right" :size="18" />
              </button>
            </div>
          </div>
          <div class="settings-appearance-preview" aria-hidden="true">
            <div class="appearance-window">
              <div class="appearance-rail">
                <span class="appearance-rail-brand"></span>
                <span class="appearance-rail-item is-active"><i></i></span>
                <span class="appearance-rail-item"><i></i></span>
                <span class="appearance-rail-item"><i></i></span>
              </div>
              <div class="appearance-canvas">
                <div class="appearance-canvas-head">
                  <i></i>
                  <span class="appearance-canvas-pill"></span>
                </div>
                <div class="appearance-canvas-shelf">
                  <span class="appearance-book is-a"></span>
                  <span class="appearance-book is-b"></span>
                  <span class="appearance-book is-c"></span>
                </div>
              </div>
            </div>
          </div>
          <MdSegmentedControl
            :model-value="theme.surfaceMode"
            :options="surfaceOptions"
            :aria-label="t('表面模式')"
            @update:model-value="setSurfaceMode"
          />
        </section>
        <section class="settings-card settings-storage" aria-labelledby="settings-storage-title">
          <div class="settings-card-head">
            <h2 id="settings-storage-title">
              <MdIcon name="database" />
              {{ t('存储与数据') }}
            </h2>
            <div class="settings-card-head-end">
              <MdIconButton
                type="button"
                class="settings-icon-button"
                :title="t('刷新存储用量')"
                :aria-label="t('刷新存储用量')"
                :disabled="storageLoading"
                @click="refreshStorage"
              >
                <MdIcon name="update" />
              </MdIconButton>
              <button
                type="button"
                class="settings-card-open"
                :aria-label="t('管理本机数据')"
                @click="openSection('storage')"
              >
                <MdIcon name="chevron_right" :size="18" />
              </button>
            </div>
          </div>
          <template v-if="diskSegments">
            <div class="storage-summary">
              <div>
                <p class="settings-note">{{ t('HOMURA 占用') }}</p>
                <strong class="storage-number">{{ formatBytes(diskSegments.appBytes) }}</strong>
              </div>
              <p class="settings-note">{{ t('共 {0}', { 0: storageTotalText }) }}</p>
            </div>
            <div
              class="storage-stack"
              :class="{ 'is-revealing': storageRevealing }"
              role="img"
              :aria-label="storageAriaLabel"
            >
              <i class="storage-seg storage-seg-app" :style="{ width: segmentWidth(diskSegments.appRatio) }"></i>
              <i
                class="storage-seg storage-seg-other"
                :style="{ width: segmentWidth(diskSegments.otherRatio) }"
              ></i>
              <i class="storage-seg storage-seg-free" :style="{ width: segmentWidth(diskSegments.freeRatio) }"></i>
            </div>
            <div class="storage-legend">
              <div>
                <i class="storage-dot storage-seg-app"></i>
                <span>HOMURA</span>
                <b>{{ formatBytes(diskSegments.appBytes) }}</b>
              </div>
              <div>
                <i class="storage-dot storage-seg-other"></i>
                <span>{{ t('其他应用') }}</span>
                <b>{{ formatBytes(diskSegments.otherBytes) }}</b>
              </div>
              <div>
                <i class="storage-dot storage-seg-free"></i>
                <span>{{ t('可用空间') }}</span>
                <b>{{ formatBytes(diskSegments.freeBytes) }}</b>
              </div>
            </div>
          </template>
          <template v-else>
            <div class="storage-summary">
              <div>
                <p class="settings-note">{{ nativeStorageEnabled ? t('WebView 本地数据') : t('浏览器本地数据') }}</p>
                <strong class="storage-number">{{ storageUsageText }}</strong>
              </div>
              <p class="settings-note">{{ storageQuotaText }}</p>
            </div>
            <div
              class="storage-bar"
              :class="{ 'is-revealing': storageRevealing }"
              role="progressbar"
              :aria-label="t('本地存储用量')"
              aria-valuemin="0"
              aria-valuemax="100"
              :aria-valuenow="storagePercent"
            >
              <i :style="{ width: storageBarWidth }"></i>
            </div>
            <p v-if="nativeStorageEnabled" class="settings-note">{{ t('应用内存档保存在此设备，容量受可用空间限制。') }}</p>
          </template>
        </section>
      </div>
      <section ref="readingCardRef" class="settings-card settings-reading" aria-labelledby="settings-reading-title">
        <div class="settings-card-head">
          <h2 id="settings-reading-title">
            <MdIcon name="auto_stories" />
            {{ t('阅读默认值') }}
          </h2>
          <div class="settings-card-head-end">
            <span>{{ t('首次打开作品时采用') }}</span>
            <button
              type="button"
              class="settings-card-open"
              :aria-label="t('更多阅读设置')"
              @click="openSection('reading')"
            >
              <MdIcon name="chevron_right" :size="18" />
            </button>
          </div>
        </div>
        <div ref="readingBodyRef" class="settings-reading-body">
          <div
            ref="readingControlsRef"
            class="settings-reading-controls"
            :class="[`is-layout-${readingLayoutMode}`, { 'has-disabled-controls': isScrollDefault }]"
          >
            <div class="settings-block">
              <p class="settings-control-label">{{ t('翻页方式') }}</p>
              <MdSegmentedControl
                :model-value="settings.transitionStyle"
                :options="transitionOptions"
                :aria-label="t('翻页方式')"
                @update:model-value="settings.setTransitionStyle"
              />
            </div>
            <div class="settings-block settings-paged-block">
              <p class="settings-control-label">{{ t('阅读方向') }}</p>
              <MdSegmentedControl
                :model-value="defaultReadingDirection"
                :options="directionOptions"
                :disabled="isScrollDefault"
                :aria-label="t('阅读方向')"
                @update:model-value="settings.setDefaultReadingDirection"
              />
            </div>
            <div class="settings-block settings-paged-block">
              <p class="settings-control-label">{{ t('跨页布局') }}</p>
              <MdSegmentedControl
                :model-value="readerDefaults.spread"
                :options="spreadOptions"
                :disabled="isScrollDefault"
                :aria-label="t('跨页布局')"
                @update:model-value="setSpread"
              />
            </div>
          </div>
          <div class="settings-scroll-note" :class="{ 'is-expanded': isScrollDefault }" :aria-hidden="!isScrollDefault">
            <div class="settings-scroll-note-clip">
              <p>{{ t('条漫模式沿用上次的分页方向与跨页布局，切回分页后生效。') }}</p>
            </div>
          </div>
        </div>
      </section>
      <div class="settings-row-tiles">
        <section class="settings-card settings-tile settings-sync" aria-labelledby="settings-sync-title">
          <div class="settings-tile-top">
            <span class="settings-tile-icon" aria-hidden="true">
              <MdIcon name="cloud" :size="18" />
            </span>
            <div class="settings-card-head-end">
              <span class="settings-badge" :class="{ 'is-muted': !sync.config.url || !sync.enabled }">{{ syncStatusBadge }}</span>
              <button
                type="button"
                class="settings-card-open"
                :aria-label="t('配置同步连接')"
                @click="openSection('sync')"
              >
                <MdIcon name="chevron_right" :size="18" />
              </button>
            </div>
          </div>
          <h2 id="settings-sync-title" class="settings-tile-title">{{ t('WebDAV 同步') }}</h2>
          <div class="settings-tile-foot">
            <p v-if="hasSyncPending" class="settings-sync-pending">
              <i class="settings-sync-dot" aria-hidden="true"></i>
              <span>{{ syncCardNote }}</span>
            </p>
            <p v-else class="settings-note">{{ syncCardNote }}</p>
          </div>
        </section>
        <section class="settings-card settings-tile settings-import" aria-labelledby="settings-import-title">
          <div class="settings-tile-top">
            <span class="settings-tile-icon" aria-hidden="true">
              <MdIcon name="upload_file" :size="18" />
            </span>
            <button
              type="button"
              class="settings-card-open"
              :aria-label="t('打开导入偏好')"
              @click="openSection('import')"
            >
              <MdIcon name="chevron_right" :size="18" />
            </button>
          </div>
          <h2 id="settings-import-title" class="settings-tile-title">{{ t('导入偏好') }}</h2>
          <div class="settings-tile-foot">
            <MdSwitch
              :model-value="settings.importCollectionPrompt"
              :title="t('导入多本作品时询问是否创建书库')"
              @update:model-value="settings.setImportCollectionPrompt"
            >
              <span class="settings-value-copy">
                <b>{{ t('导入时询问创建书库') }}</b>
              </span>
            </MdSwitch>
          </div>
        </section>
        <section class="settings-card settings-tile settings-language" aria-labelledby="settings-language-title">
          <div class="settings-tile-top">
            <span class="settings-tile-icon" aria-hidden="true">
              <MdIcon name="language" :size="18" />
            </span>
          </div>
          <h2 id="settings-language-title" class="settings-tile-title">{{ t('语言') }}</h2>
          <div class="settings-tile-foot">
            <SettingsSelectRow
              :label="t('界面语言')"
              :model-value="locale"
              :options="localeOptions"
              @update:model-value="setLocale"
            />
          </div>
        </section>
      </div>
      <div class="settings-row-bottom">
        <section class="settings-card settings-tile settings-logs" aria-labelledby="settings-logs-title">
          <div class="settings-tile-top">
            <span class="settings-tile-icon" aria-hidden="true">
              <MdIcon name="history" :size="18" />
            </span>
            <div class="settings-card-head-end">
              <span class="settings-tile-meta">{{ logTotalText }}</span>
              <button
                type="button"
                class="settings-card-open"
                :aria-label="t('查看运行日志')"
                @click="openSection('logs')"
              >
                <MdIcon name="chevron_right" :size="18" />
              </button>
            </div>
          </div>
          <h2 id="settings-logs-title" class="settings-tile-title">{{ t('运行日志') }}</h2>
          <div class="settings-tile-foot">
            <MdSwitch
              :model-value="settings.runtimeLogCapture"
              :title="t('记录应用运行期间的日志')"
              @update:model-value="settings.setRuntimeLogCapture"
            >
              <span class="settings-value-copy">
                <b>{{ t('日志捕获') }}</b>
              </span>
            </MdSwitch>
          </div>
        </section>
        <section class="settings-card settings-tile settings-debug" aria-labelledby="settings-debug-title">
          <div class="settings-tile-top">
            <span class="settings-tile-icon" aria-hidden="true">
              <MdIcon name="science" :size="18" />
            </span>
            <button
              type="button"
              class="settings-card-open"
              :aria-label="t('打开调试设置')"
              @click="openSection('debug')"
            >
              <MdIcon name="chevron_right" :size="18" />
            </button>
          </div>
          <h2 id="settings-debug-title" class="settings-tile-title">{{ t('调试') }}</h2>
          <div class="settings-tile-foot">
            <p class="settings-note">{{ t('自动检查更新、全屏入口与示例内容。') }}</p>
          </div>
        </section>
        <section class="settings-card settings-about" aria-labelledby="settings-about-title">
          <div class="settings-about-top">
            <div class="about-version">
              <img :src="logoUrl" :alt="t('HOMURA 应用图标')" />
              <h2 id="settings-about-title">
                HOMURA
                <span class="about-version-num">{{ appVersion }}</span>
              </h2>
            </div>
            <div class="settings-card-head-end">
              <span class="settings-badge">{{ t('MIT 开源') }}</span>
              <button
                type="button"
                class="settings-card-open"
                :aria-label="t('打开关于 HOMURA')"
                @click="openSection('about')"
              >
                <MdIcon name="chevron_right" :size="18" />
              </button>
            </div>
          </div>
          <p class="settings-note settings-about-desc">{{ t('本地优先的 ACGN 阅读器') }}</p>
          <div class="settings-card-actions">
            <button type="button" class="settings-tonal-button" aria-haspopup="dialog"
              :aria-expanded="updates.updateDialogOpen" @click="openUpdatePanel($event, updates.handlePrimaryUpdateAction)">{{ hasPendingInstall ? t('继续安装') : t('检查更新') }}</button>
            <button
              type="button"
              class="settings-text-button"
              aria-haspopup="dialog"
              :aria-expanded="updates.changelogOpen"
              @click="openUpdatePanel($event, updates.openChangelog)"
            >
              {{ t('更新日志') }}
              <i v-if="hasNewRelease" class="about-log-new" :aria-label="t('有新版本')"></i>
            </button>
            <button type="button" class="settings-text-button" @click="openRepository">
              {{ t('开源仓库') }}
              <MdIcon name="open_in_new" />
            </button>
          </div>
        </section>
      </div>
    </div>
  </div>
  <Teleport to="body">
    <section
      v-if="activeSection"
      class="settings-transition-layer"
      :class="{ 'is-opening': openingAnchor, 'is-settled': detailSettled }"
      :aria-label="t(sectionTitles[activeSection])"
    >
      <div
        ref="clipRef"
        class="settings-transition-clip"
        :style="openingAnchor ? {
          '--settings-opening-clip': openingAnchor.clipPath,
          '--settings-opening-inset': openingAnchor.inset,
          '--settings-opening-radius': openingAnchor.radius,
          '--settings-opening-surround-clip': buildSettingsSurroundClip(openingAnchor.inset)
        } : undefined"
      >
        <div class="settings-transition-surround" aria-hidden="true"></div>
        <div ref="surfaceRef" class="settings-transition-surface" aria-hidden="true">
          <Transition name="custom-background-fade">
            <div v-if="homeBackground" :key="homeBackground.assetId" class="custom-background" :style="homeBackground.style"></div>
          </Transition>
        </div>
        <div ref="detailRef" class="settings-page has-detail" :inert="returningDetail">
          <header class="settings-topbar md-topbar-fade">
            <div class="settings-topbar-inner">
              <MdIconButton
                ref="backButtonRef"
                type="button"
                class="settings-back-button"
                :aria-label="t('返回设置')"
                @click="showPreviousSection"
              >
                <MdIcon name="chevron_left" />
              </MdIconButton>
              <div class="settings-topbar-title">
                <h1 class="md-topbar-title">{{ t(sectionTitles[activeSection]) }}</h1>
              </div>
            </div>
          </header>
          <div
            ref="detailScrollRef"
            class="settings-detail-scroll"
            :class="{ 'is-fixed-viewport': activeSection === 'logs' }"
          >
          <div class="settings-detail">
            <template v-if="activeSection === 'appearance'">
              <div class="settings-detail-hero settings-surface-hero">
                <div class="settings-surface-hero-preview">
                  <SettingsInterfacePreview :nav-style="isCompact ? theme.mobileNavStyle : 'floating'" />
                </div>
                <div class="settings-hero-copy">
                  <span class="settings-badge">{{ t('排版预览') }}</span>
                  <h2>{{ t('外观设置') }}</h2>
                  <p>{{ t('更改即时应用到整个应用，也会自动保存。') }}</p>
                </div>
              </div>
              <section class="settings-detail-group" aria-labelledby="settings-surface-heading">
                <h2 id="settings-surface-heading"><MdIcon name="light_mode" :size="16" class="settings-group-icon" />{{ t('表面模式') }}</h2>
                <div class="settings-list" role="group" :aria-label="t('表面模式')">
                  <button
                    v-for="option in detailSurfaceOptions"
                    :key="option.value"
                    type="button"
                    class="settings-list-row settings-surface-row"
                    :aria-pressed="theme.surfaceMode === option.value"
                    @click="selectSurfaceMode(option.value, $event)"
                  >
                    <SettingsInterfacePreview :mode="option.value" thumbnail />
                    <span class="settings-value-copy">
                      <b>{{ t(option.label) }}</b>
                    </span>
                    <MdIcon v-if="theme.surfaceMode === option.value" name="check" class="settings-row-check" />
                  </button>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-black-heading">
                <h2 id="settings-black-heading">
                  <MdIcon name="dark_mode" :size="16" class="settings-group-icon" />
                  {{ t('纯黑模式') }}
                  <MdInfoHint :label="t('纯黑模式')">{{ t('仅在夜间模式下生效，跟随系统时也会自动应用。') }}</MdInfoHint>
                </h2>
                <div class="settings-list" role="group" :aria-label="t('纯黑模式')">
                  <button
                    v-for="option in pureBlackOptions"
                    :key="option.black"
                    type="button"
                    class="settings-list-row settings-surface-row"
                    :aria-pressed="theme.pureBlackMode === option.value"
                    @click="selectPureBlackMode(option.value, $event)"
                  >
                    <SettingsInterfacePreview mode="dark" :black="option.black" thumbnail />
                    <span class="settings-value-copy">
                      <b>{{ t(option.label) }}</b>
                    </span>
                    <MdIcon v-if="theme.pureBlackMode === option.value" name="check" class="settings-row-check" />
                  </button>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-material-heading">
                <h2 id="settings-material-heading">
                  <MdIcon name="blur_on" :size="16" class="settings-group-icon" />
                  {{ t('界面材质') }}
                  <MdInfoHint :label="t('界面材质')">{{ t('界面材质独立于自定义背景生效；未设置背景图片时，磨砂玻璃会自动铺设柔和的莫奈流光底纹。') }}</MdInfoHint>
                </h2>
                <div class="settings-list" role="group" :aria-label="t('界面材质')">
                  <div
                    v-for="option in surfaceMaterialOptions"
                    :key="option.value"
                    class="settings-material-row"
                  >
                    <button
                      type="button"
                      class="settings-list-row settings-surface-row"
                      :class="{ 'has-trailing-action': option.value === 'frosted' && theme.surfaceMaterial === 'frosted' }"
                      :aria-pressed="theme.surfaceMaterial === option.value"
                      @click="selectSurfaceMaterial(option.value)"
                    >
                      <SettingsInterfacePreview :material="option.value" thumbnail />
                      <span class="settings-value-copy">
                        <b>{{ t(option.label) }}</b>
                        <span>{{ t(option.note) }}</span>
                      </span>
                      <MdIcon v-if="theme.surfaceMaterial === option.value" name="check" class="settings-row-check" />
                    </button>
                    <MdIconButton
                      v-if="option.value === 'frosted' && theme.surfaceMaterial === 'frosted'"
                      type="button"
                      class="settings-material-tune"
                      :title="t('调整磨砂玻璃参数')"
                      :aria-label="t('调整磨砂玻璃参数')"
                      aria-haspopup="dialog"
                      :aria-expanded="glassDialogOpen"
                      aria-controls="settings-glass-dialog"
                      @click="openGlassDialog"
                    >
                      <MdIcon name="tune" :size="18" />
                    </MdIconButton>
                  </div>
                </div>
              </section>
              <section v-if="isCompact" class="settings-detail-group" aria-labelledby="settings-mobile-nav-heading">
                <h2 id="settings-mobile-nav-heading"><MdIcon name="dock_to_bottom" :size="16" class="settings-group-icon" />{{ t('底部导航栏') }}</h2>
                <div class="settings-list" role="group" :aria-label="t('底部导航栏')">
                  <button
                    v-for="option in mobileNavStyleOptions"
                    :key="option.value"
                    type="button"
                    class="settings-list-row settings-surface-row"
                    :aria-pressed="theme.mobileNavStyle === option.value"
                    @click="theme.setMobileNavStyle(option.value)"
                  >
                    <SettingsInterfacePreview :nav-style="option.value" nav-thumbnail />
                    <span class="settings-value-copy">
                      <b>{{ t(option.label) }}</b>
                    </span>
                    <MdIcon v-if="theme.mobileNavStyle === option.value" name="check" class="settings-row-check" />
                  </button>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-colors-heading">
                <h2 id="settings-colors-heading">
                  <MdIcon name="palette" :size="16" class="settings-group-icon" />
                  {{ t('主题色彩') }}
                  <span class="settings-color-name">{{ t(themeLabel) }}</span>
                </h2>
                <div class="settings-list settings-color-strip">
                  <ThemeSwatchGrid strip />
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-background-heading">
                <h2 id="settings-background-heading"><MdIcon name="wallpaper" :size="16" class="settings-group-icon" />{{ t('自定义背景') }}</h2>
                <BackgroundSettings />
              </section>
            </template>
            <template v-else-if="activeSection === 'reading'">
              <div class="settings-detail-hero settings-reading-hero">
                <div
                  class="reading-preview-frame"
                  :class="[
                    isScrollDefault ? 'is-scroll' : (readerDefaults.spread === 2 ? 'is-spread' : 'is-single'),
                    { 'is-rtl': !isScrollDefault && readerDefaults.pagedDirection === 'rtl', 'is-vertical': !isScrollDefault && readerDefaults.verticalText }
                  ]"
                  :style="{ '--reading-preview-size': `${(7 + (readerDefaults.fontSize - 14) * 0.2).toFixed(1)}px` }"
                  aria-hidden="true"
                >
                  <div v-if="isScrollDefault" class="reading-preview-scroll">
                    <div class="reading-preview-block">
                      <b>{{ t('夏日的序章') }}</b>
                      <p>{{ t('风穿过敞开的窗，') }}{{ t('书页轻轻翻动。') }}</p>
                      <i class="is-short"></i>
                    </div>
                    <div class="reading-preview-block">
                      <i></i>
                      <i class="is-medium"></i>
                      <i class="is-short"></i>
                    </div>
                    <span class="reading-preview-vrail"><i></i></span>
                  </div>
                  <div v-else class="reading-preview-sheet">
                    <div class="reading-preview-page is-lead">
                      <b>{{ t('夏日的序章') }}</b>
                      <p>
                        {{ t('风穿过敞开的窗，') }}
                        <br />
                        {{ t('书页轻轻翻动。') }}
                      </p>
                      <span class="reading-preview-lines">
                        <i class="is-indent"></i>
                        <i></i>
                        <i class="is-short"></i>
                      </span>
                    </div>
                    <div v-if="readerDefaults.spread === 2" class="reading-preview-page">
                      <span class="reading-preview-lines">
                        <i class="is-indent"></i>
                        <i></i>
                        <i class="is-medium"></i>
                        <i></i>
                        <i class="is-short"></i>
                      </span>
                    </div>
                  </div>
                  <div class="reading-preview-bar"><i></i></div>
                </div>
                <div class="settings-hero-copy">
                  <span class="settings-badge">{{ t('阅读示意') }}</span>
                  <h2>{{ t('找到舒服的阅读节奏') }}</h2>
                  <p>{{ t('首次打开作品时，从这里开始。') }}</p>
                </div>
              </div>
              <section class="settings-detail-group" aria-labelledby="settings-layout-heading">
                <h2 id="settings-layout-heading">
                  <MdIcon name="auto_stories" :size="16" class="settings-group-icon" />
                  {{ t('翻页与布局') }}
                  <MdInfoHint v-if="isScrollDefault" :label="t('翻页与布局')">{{ t('条漫模式沿用上次的分页方向与跨页布局，切回分页后生效。') }}</MdInfoHint>
                </h2>
                <div class="settings-list">
                  <SettingsSelectRow
                    :label="t('翻页方式')"
                    :model-value="settings.transitionStyle"
                    :options="transitionOptions"
                    @update:model-value="settings.setTransitionStyle"
                  />
                  <SettingsSelectRow
                    :label="t('阅读方向')"
                    :model-value="defaultReadingDirection"
                    :options="directionOptions"
                    :disabled="isScrollDefault"
                    @update:model-value="settings.setDefaultReadingDirection"
                  />
                  <SettingsSelectRow
                    :label="t('跨页布局')"
                    :model-value="readerDefaults.spread"
                    :options="spreadOptions"
                    :disabled="isScrollDefault"
                    @update:model-value="setSpread"
                  />
                  <MdSwitch
                    v-if="readerDefaults.spread === 2 && !isScrollDefault"
                    class="settings-list-row"
                    :model-value="readerDefaults.coverOffset"
                    :title="t('让后续跨页大图保持对齐')"
                    @update:model-value="value => settings.setReaderDefault('coverOffset', value)"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('首页单排') }}</b>
                    </span>
                  </MdSwitch>
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="readerDefaults.verticalText"
                    :title="t('文字从上往下，各列从右往左排列，仅作用于小说分页阅读')"
                    @update:model-value="value => settings.setReaderDefault('verticalText', value)"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('竖排文字') }}</b>
                    </span>
                  </MdSwitch>
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="readerDefaults.verticalAutoRtl"
                    :title="t('切换为竖排时自动设为从右到左，切回横排时还原为从左到右')"
                    @update:model-value="value => settings.setReaderDefault('verticalAutoRtl', value)"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('竖排联动从右到左翻页') }}</b>
                    </span>
                  </MdSwitch>
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="readerDefaults.followBookLayout"
                    @update:model-value="value => settings.setReaderDefault('followBookLayout', value)"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('跟随原书排版') }}</b>
                    </span>
                  </MdSwitch>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-text-heading">
                <h2 id="settings-text-heading">
                  <MdIcon name="text_fields" :size="16" class="settings-group-icon" />
                  {{ t('文字与滚动') }}
                  <MdInfoHint :label="t('文字与滚动')">{{ t('每本书已有的阅读位置与排版记忆会继续保留。') }}</MdInfoHint>
                </h2>
                <SettingsSliderCard
                  glyph="Aa"
                  :title="t('默认字号')"
                  :value-text="`${readerDefaults.fontSize} px`"
                  :model-value="readerDefaults.fontSize"
                  :min="14"
                  :max="28"
                  :step="2"
                  :decrease-label="t('减小字号')"
                  :increase-label="t('增大字号')"
                  :decrease-disabled="readerDefaults.fontSize <= 14"
                  :increase-disabled="readerDefaults.fontSize >= 28"
                  @update:model-value="setFontSize"
                  @step="delta => changeDefaultFont(delta * 2)"
                />
                <div v-if="isAndroid" class="settings-list">
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="settings.volumeKeysTurnPage"
                    :title="t('音量加键上一页、音量减键下一页')"
                    @update:model-value="settings.setVolumeKeysTurnPage"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('用音量键翻页') }}</b>
                    </span>
                  </MdSwitch>
                </div>
              </section>
              <button type="button" class="settings-text-button" @click="settings.resetReaderDefaults">{{ t('恢复阅读默认值') }}</button>
            </template>
            <template v-else-if="activeSection === 'storage'">
              <div class="settings-detail-hero settings-storage-hero">
                <div class="settings-storage-hero-head">
                  <span>{{ t('本机存储用量') }}</span>
                  <MdIconButton
                    type="button"
                    class="settings-icon-button"
                    :title="t('刷新存储用量')"
                    :aria-label="t('刷新存储用量')"
                    :disabled="storageLoading"
                    @click="refreshStorage"
                  >
                    <MdIcon name="update" />
                  </MdIconButton>
                </div>
                <template v-if="diskSegments">
                  <strong class="storage-number">{{ formatBytes(diskSegments.appBytes) }}</strong>
                  <p class="settings-note">{{ t('HOMURA 占用 · 共 {0}', { 0: storageTotalText }) }}</p>
                  <div
                    class="storage-stack"
                    :class="{ 'is-revealing': storageRevealing }"
                    role="img"
                    :aria-label="storageAriaLabel"
                  >
                    <i class="storage-seg storage-seg-app" :style="{ width: segmentWidth(diskSegments.appRatio) }"></i>
                    <i
                      class="storage-seg storage-seg-other"
                      :style="{ width: segmentWidth(diskSegments.otherRatio) }"
                    ></i>
                    <i
                      class="storage-seg storage-seg-free"
                      :style="{ width: segmentWidth(diskSegments.freeRatio) }"
                    ></i>
                  </div>
                  <div class="storage-legend">
                    <div>
                      <i class="storage-dot storage-seg-app"></i>
                      <span>HOMURA</span>
                      <b>{{ formatBytes(diskSegments.appBytes) }}</b>
                    </div>
                    <div>
                      <i class="storage-dot storage-seg-other"></i>
                      <span>{{ t('其他应用') }}</span>
                      <b>{{ formatBytes(diskSegments.otherBytes) }}</b>
                    </div>
                    <div>
                      <i class="storage-dot storage-seg-free"></i>
                      <span>{{ t('可用空间') }}</span>
                      <b>{{ formatBytes(diskSegments.freeBytes) }}</b>
                    </div>
                  </div>
                </template>
                <template v-else>
                  <strong class="storage-number">{{ storageUsageText }}</strong>
                  <p class="settings-note">{{ nativeStorageEnabled ? t('WebView 本地数据') : t('浏览器本地数据') }}</p>
                  <div
                    class="storage-bar"
                    :class="{ 'is-revealing': storageRevealing }"
                    role="progressbar"
                    :aria-label="t('本地存储用量')"
                    aria-valuemin="0"
                    aria-valuemax="100"
                    :aria-valuenow="storagePercent"
                  >
                    <i :style="{ width: storageBarWidth }"></i>
                  </div>
                  <p class="settings-note">{{ storageQuotaText }}</p>
                  <p v-if="nativeStorageEnabled" class="settings-note">{{ t('应用内存档保存在此设备，容量受可用空间限制。') }}</p>
                </template>
              </div>
              <section class="settings-detail-group" aria-labelledby="settings-smart-storage-heading">
                <h2 id="settings-smart-storage-heading">
                  <MdIcon name="database" :size="16" class="settings-group-icon" />
                  {{ t('智能存储') }}
                  <MdInfoHint :label="t('智能存储')">{{ t('仅在开启后使用。达到预算时，优先回收收益较低的自动存档。') }}</MdInfoHint>
                </h2>
                <div class="settings-list">
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="settings.smartStorageEnabled"
                    :title="t('按阅读频率自动转存')"
                    @update:model-value="settings.setSmartStorageEnabled"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('自动转存常读作品') }}</b>
                    </span>
                  </MdSwitch>
                </div>
                <SettingsSliderCard
                  icon="database"
                  :title="t('自动转存预算')"
                  :value-text="smartStorageBudgetText"
                  :model-value="smartStorageBudgetIndex"
                  :min="0"
                  :max="SMART_STORAGE_BUDGET_STOPS.length - 1"
                  :step="1"
                  :decrease-label="t('减少转存预算')"
                  :increase-label="t('增加转存预算')"
                  :decrease-disabled="settings.smartStorageBudgetMb <= SMART_STORAGE_BUDGET_STOPS[0]"
                  :increase-disabled="settings.smartStorageBudgetMb >= SMART_STORAGE_BUDGET_STOPS[SMART_STORAGE_BUDGET_STOPS.length - 1]"
                  @update:model-value="setSmartStorageBudgetIndex"
                  @step="stepSmartStorageBudget"
                />
              </section>
              <section v-if="diskSegments" class="settings-detail-group" aria-labelledby="settings-usage-heading">
                <h2 id="settings-usage-heading"><MdIcon name="hard_drive" :size="16" class="settings-group-icon" />{{ t('本机用量') }}</h2>
                <div class="settings-list">
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('原始文件与缓存') }}</b>
                    </span>
                    <b class="settings-row-value">{{ storageNativeText }}</b>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('WebView 本地数据') }}</b>
                    </span>
                    <b class="settings-row-value">{{ storageWebviewText }}</b>
                  </div>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-data-heading">
                <h2 id="settings-data-heading" ref="dataHeadingRef" tabindex="-1">
                  <MdIcon name="cleaning_services" :size="16" class="settings-group-icon" />
                  {{ t('数据管理') }}
                  <MdInfoHint :label="t('数据管理')">{{ t('清空书架会删除应用内存档和阅读记录。外部原文件仍由你管理。') }}</MdInfoHint>
                </h2>
                <div class="settings-list">
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('阅读进度') }}</b>
                      <span>{{ t('{0} 本作品保留阅读位置与排版', { 0: progressCount }) }}</span>
                    </span>
                    <button
                      type="button"
                      class="settings-text-button"
                      aria-haspopup="dialog"
                      :aria-expanded="dataActionOpen && dataAction?.kind === 'progress'"
                      :aria-controls="isCompact && dataAction?.kind === 'progress' ? 'settings-data-action' : undefined"
                      :disabled="progressCount === 0 || actionBusy"
                      @click="requestDataAction('progress', $event)"
                    >
                      {{ t('清空进度') }}
                    </button>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('阅读统计日志') }}</b>
                      <span>{{ statsDaysCount > 0 ? t('{0} 天阅读足迹，不含单书当前进度', { 0: statsDaysCount }) : t('暂无每日阅读记录') }}</span>
                    </span>
                    <button
                      type="button"
                      class="settings-text-button"
                      aria-haspopup="dialog"
                      :aria-expanded="dataActionOpen && dataAction?.kind === 'stats'"
                      :aria-controls="isCompact && dataAction?.kind === 'stats' ? 'settings-data-action' : undefined"
                      :disabled="statsDaysCount === 0 || actionBusy"
                      @click="requestDataAction('stats', $event)"
                    >
                      {{ t('清空统计') }}
                    </button>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('书架与应用内存档') }}</b>
                      <span>{{ t('{0} 部作品，删除后无法恢复', { 0: shelf.library.length }) }}</span>
                    </span>
                    <button
                      type="button"
                      class="settings-text-button"
                      aria-haspopup="dialog"
                      :aria-expanded="dataActionOpen && dataAction?.kind === 'shelf'"
                      :aria-controls="isCompact && dataAction?.kind === 'shelf' ? 'settings-data-action' : undefined"
                      :disabled="shelf.library.length === 0 || actionBusy"
                      @click="requestDataAction('shelf', $event)"
                    >
                      {{ t('清空书架') }}
                    </button>
                  </div>
                </div>
                <div role="status">
                  <p v-if="actionNote" class="settings-detail-note">{{ actionNote }}</p>
                </div>
              </section>
            </template>
            <SyncSettings v-else-if="activeSection === 'sync'" />
            <RuntimeLogsSettings v-else-if="activeSection === 'logs'" />
            <template v-else-if="activeSection === 'about'">
              <div class="settings-detail-hero settings-about-hero">
                <img :src="logoUrl" :alt="t('HOMURA 应用图标')" />
                <h2>HOMURA</h2>
                <span class="settings-badge">{{ appVersion }}</span>
                <p>{{ t('把故事留在本机，把阅读留给自己。') }}</p>
                <p class="settings-note">
                  {{ t('漫画、轻小说与图集都在设备内解析。') }}
                  <br />
                  {{ t('原始文件不会上传，进度、收藏与书库可选同步。') }}
                </p>
              </div>
              <section class="settings-detail-group" aria-labelledby="settings-update-heading">
                <h2 id="settings-update-heading"><MdIcon name="update" :size="16" class="settings-group-icon" />{{ t('版本与更新') }}</h2>
                <div class="settings-list">
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('检查更新') }}</b>
                      <span>{{ hasPendingInstall ? t('安装包已就绪') : t('手动检查') }}</span>
                    </span>
                    <button
                      type="button"
                      class="settings-text-button"
                      aria-haspopup="dialog"
                      :aria-expanded="updates.updateDialogOpen"
                      @click="openUpdatePanel($event, updates.handlePrimaryUpdateAction)"
                    >
                      {{ hasPendingInstall ? t('继续安装') : t('立即检查') }}
                    </button>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('更新日志') }}</b>
                    </span>
                    <button
                      type="button"
                      class="settings-text-button"
                      aria-haspopup="dialog"
                      :aria-expanded="updates.changelogOpen"
                      @click="openUpdatePanel($event, updates.openChangelog)"
                    >
                      {{ t('查看') }}
                      <i v-if="hasNewRelease" class="about-log-new" :aria-label="t('有新版本')"></i>
                    </button>
                  </div>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-open-source-heading">
                <h2 id="settings-open-source-heading"><MdIcon name="code" :size="16" class="settings-group-icon" />{{ t('开源信息') }}</h2>
                <div class="settings-list">
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('开源仓库') }}</b>
                      <span>GitHub</span>
                    </span>
                    <button type="button" class="settings-text-button" @click="openRepository">
                      {{ t('打开') }}
                    </button>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('开源许可') }}</b>
                      <span>MIT License</span>
                    </span>
                    <button type="button" class="settings-text-button" @click="openLicense">
                      {{ t('查看') }}
                    </button>
                  </div>
                </div>
                <p class="settings-detail-note">© Leo NING · AkisameRin</p>
              </section>
            </template>
            <template v-else-if="activeSection === 'import'">
              <div class="settings-detail-hero settings-import-hero">
                <div
                  class="settings-import-diagram"
                  :class="{ 'is-grouped': settings.importCollectionPrompt }"
                  aria-hidden="true"
                >
                  <div class="import-pane import-pane-source">
                    <div class="import-pane-head">
                      <MdIcon name="folder_open" :size="14" />
                      <i></i>
                    </div>
                    <div class="import-file-list">
                      <span class="import-file-row"><i></i><b></b></span>
                      <span class="import-file-row is-mid"><i></i><b></b></span>
                      <span class="import-file-row is-short"><i></i><b></b></span>
                    </div>
                  </div>
                  <span class="import-connector">
                    <MdIcon name="chevron_right" :size="16" />
                  </span>
                  <div class="import-pane import-pane-shelf">
                    <div class="import-shelf-group">
                      <span v-if="settings.importCollectionPrompt" class="import-shelf-tag"><i></i></span>
                      <div class="import-shelf-books">
                        <span class="import-book is-a"></span>
                        <span class="import-book is-b"></span>
                        <span class="import-book is-c"></span>
                      </div>
                    </div>
                  </div>
                </div>
                <h2>{{ t('让作品，井井有条') }}</h2>
                <p>{{ t('从文件夹到书库，保留你熟悉的整理方式。') }}</p>
              </div>
              <section class="settings-detail-group" aria-labelledby="settings-import-behavior-heading">
                <h2 id="settings-import-behavior-heading">
                  <MdIcon name="upload_file" :size="16" class="settings-group-icon" />
                  {{ t('导入行为') }}
                  <MdInfoHint :label="t('导入行为')">
                    <p>{{ t('关闭后直接导入作品；开启后，目录导入会先询问是否按目录创建一级书库。') }}</p>
                    <p>{{ t('偏好会自动保存，仅影响之后的导入。') }}</p>
                  </MdInfoHint>
                </h2>
                <div class="settings-list">
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="settings.importCollectionPrompt"
                    :title="t('导入多本作品时询问是否创建书库')"
                    @update:model-value="settings.setImportCollectionPrompt"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('导入时询问创建书库') }}</b>
                    </span>
                  </MdSwitch>
                  <MdSwitch
                    v-if="nativeImportEnabled"
                    class="settings-list-row"
                    :model-value="settings.importInPlace"
                    @update:model-value="settings.setImportInPlace"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('原位置入库') }}</b>
                    </span>
                  </MdSwitch>
                </div>
              </section>
            </template>
            <template v-else-if="activeSection === 'debug'">
              <section class="settings-detail-group" aria-labelledby="settings-debug-general-heading">
                <h2 id="settings-debug-general-heading"><MdIcon name="bug_report" :size="16" class="settings-group-icon" />{{ t('更新与界面') }}</h2>
                <div class="settings-list">
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="settings.blockStartupUpdateCheck"
                    @update:model-value="settings.setBlockStartupUpdateCheck"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('启动时屏蔽自动检查更新') }}</b>
                    </span>
                  </MdSwitch>
                  <MdSwitch
                    class="settings-list-row"
                    :model-value="settings.showFullscreenButton"
                    @update:model-value="settings.setShowFullscreenButton"
                  >
                    <span class="settings-value-copy">
                      <b>{{ t('显示全屏按钮') }}</b>
                    </span>
                  </MdSwitch>
                </div>
              </section>
              <section class="settings-detail-group" aria-labelledby="settings-demo-heading">
                <h2 id="settings-demo-heading"><MdIcon name="collections_bookmark" :size="16" class="settings-group-icon" />{{ t('示例内容') }}</h2>
                <div class="settings-list">
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('示例漫画') }}</b>
                    </span>
                    <button type="button" class="settings-text-button" @click="addDemoManga">
                      {{ t('添加漫画') }}
                    </button>
                  </div>
                  <div class="settings-list-row">
                    <span class="settings-value-copy">
                      <b>{{ t('示例小说') }}</b>
                    </span>
                    <button type="button" class="settings-text-button" @click="addDemoNovel">
                      {{ t('添加小说') }}
                    </button>
                  </div>
                </div>
                <div role="status">
                  <p v-if="debugNote" class="settings-detail-note">{{ debugNote }}</p>
                </div>
              </section>
              <component :is="DevToastPreview" v-if="DevToastPreview" />
              <component :is="DevFlowPreviews" v-if="DevFlowPreviews" />
              <component :is="DevSecondaryPreviews" v-if="DevSecondaryPreviews" />
            </template>
          </div>
          </div>
          <DesktopScrollbar :target="detailScrollRef" :disabled="!detailSettled || returningDetail || activeSection === 'logs'" />
        </div>
      </div>
    </section>
  </Teleport>
  <MobileBottomSheet
    v-if="isCompact"
    :open="dataActionOpen"
    :title="dataAction?.title ?? ''"
    title-id="settings-data-action-title"
    panel-id="settings-data-action"
    description-id="settings-data-action-copy"
    :busy="actionBusy"
    :backdrop-dismissible="false"
    @close="closeDataAction"
    @cancel="closeDataAction"
    @opened="focusDataActionOnOpen"
    @closed="finishDataAction"
  >
    <div class="md-mobile-sheet-card md-mobile-sheet-notice is-danger">
      <MdIcon name="warning" />
      <div id="settings-data-action-copy" class="md-mobile-sheet-copy tabular-nums">
        <b>{{ dataAction?.description }}</b>
        <small v-if="dataAction?.irreversibleNote">{{ dataAction.irreversibleNote }}</small>
      </div>
    </div>
    <template #footer>
      <button
        type="button"
        class="md-filled-button md-mobile-sheet-danger"
        :disabled="actionBusy"
        @click="confirmDataAction"
      >
        {{ actionBusy ? t('正在清空') : t('确认清空') }}
      </button>
      <button
        ref="dataCancelRef"
        type="button"
        class="md-tonal-button"
        :disabled="actionBusy"
        @click="closeDataAction"
      >
        {{ t('取消') }}
      </button>
    </template>
  </MobileBottomSheet>
  <SystemDialog
    v-else
    ref="dataDialogRef"
    :open="dataActionOpen"
    :title="dataAction?.title ?? ''"
    :subtitle="dataAction?.irreversibleNote ?? ''"
    icon="warning"
    tone="danger"
    role="alertdialog"
    :width="400"
    :busy="actionBusy"
    :close-disabled="actionBusy"
    :dismiss-on-backdrop="false"
    :cancel-label="t('取消')"
    :primary-action="{ label: actionBusy ? t('正在清空') : t('确认清空'), variant: 'danger', disabled: actionBusy }"
    @close="closeDataAction"
    @cancel="closeDataAction"
    @back="closeDataAction"
    @primary="confirmDataAction"
    @closed="finishDataAction"
  >
    <p v-if="dataAction?.description" class="settings-data-action-copy tabular-nums">
      {{ dataAction.description }}
    </p>
  </SystemDialog>

  <MobileBottomSheet
    desktop-side
    :open="glassDialogOpen"
    :title="t('磨砂玻璃设置')"
    title-id="settings-glass-dialog-title"
    panel-id="settings-glass-dialog"
    @close="closeGlassDialog"
    @cancel="closeGlassDialog"
  >
    <div class="md-mobile-sheet-card settings-glass-dialog-card">
      <div class="settings-glass-sliders">
        <div class="settings-glass-slider-item">
          <div class="settings-glass-slider-head">
            <span>{{ t('磨砂通透度') }}</span>
            <b>{{ theme.glassConfig.translucency }}%</b>
          </div>
          <MdRange
            :model-value="theme.glassConfig.translucency"
            :min="0"
            :max="100"
            show-value-indicator
            :value-label="theme.glassConfig.translucency + '%'"
            :aria-label="t('磨砂通透度')"
            :aria-value-text="theme.glassConfig.translucency + '%'"
            @update:model-value="theme.updateGlassConfig({ translucency: $event })"
          />
        </div>
        <div class="settings-glass-slider-item">
          <div class="settings-glass-slider-head">
            <span>{{ t('磨砂模糊度') }}</span>
            <b>{{ t('{0} px', { 0: theme.glassConfig.blur }) }}</b>
          </div>
          <MdRange
            :model-value="theme.glassConfig.blur"
            :min="0"
            :max="36"
            show-value-indicator
            :value-label="t('{0} px', { 0: theme.glassConfig.blur })"
            :aria-label="t('磨砂模糊度')"
            :aria-value-text="t('{0} px', { 0: theme.glassConfig.blur })"
            @update:model-value="theme.updateGlassConfig({ blur: $event })"
          />
        </div>
        <div class="settings-glass-slider-item">
          <div class="settings-glass-slider-head">
            <span>{{ t('透色饱和度') }}</span>
            <b>{{ theme.glassConfig.saturation }}%</b>
          </div>
          <MdRange
            :model-value="theme.glassConfig.saturation"
            :min="100"
            :max="220"
            show-value-indicator
            :value-label="theme.glassConfig.saturation + '%'"
            :aria-label="t('透色饱和度')"
            :aria-value-text="theme.glassConfig.saturation + '%'"
            @update:model-value="theme.updateGlassConfig({ saturation: $event })"
          />
        </div>
      </div>
      <div class="settings-glass-tint-row">
        <MdSegmentedRow
          class="glass-tint-control"
          label="玻璃色调"
          :model-value="theme.glassConfig.tint"
          :options="glassTintOptions"
          @update:model-value="theme.updateGlassConfig({ tint: $event })"
        />
      </div>
    </div>
    <div class="md-mobile-sheet-card is-reset-card">
      <button
        type="button"
        class="md-text-button md-sheet-reset-btn"
        :disabled="isDefaultGlassConfig"
        @click="theme.resetGlassConfig()"
      >
        {{ t('恢复默认') }}
      </button>
    </div>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { storeToRefs } from 'pinia';
import packageInfo from '../../package.json';
import { createDemoManga, createDemoNovel } from '../services/demo.ts';
import { HomuraStore } from '../services/storage.ts';
import { canUseNativeImport } from '../services/nativeImport.ts';
import { canUseNativeStorage } from '../services/nativeStorage.ts';
import { buildStorageSegments, readDiskStorageStats } from '../services/storageStats.ts';
import type { DiskStorageStats } from '../services/storageStats.ts';
import { formatBytes, isAndroid } from '../services/platform.ts';
import { openGitHubUrl } from '../services/external.ts';
import { toast } from '../services/toast.ts';
import { LICENSE_PAGE_URL, REPOSITORY_URL } from '../services/updates.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import { useSettingsStore } from '../stores/settings.ts';
import { useRuntimeLogStore } from '../stores/runtimeLogs.ts';
import {
  DEFAULT_GLASS_CONFIG,
  GLASS_TINT_OPTIONS,
  MOBILE_NAV_STYLE_OPTIONS,
  SURFACE_MATERIAL_OPTIONS,
  SURFACE_MODE_OPTIONS,
  THEME_OPTIONS,
  TRANSITION_OPTIONS,
  useThemeStore
} from '../stores/theme.ts';
import { useUpdateStore } from '../stores/updates.ts';
import { useSyncStore } from '../stores/sync.ts';
import { useStatsStore } from '../stores/stats.ts';
import { useViewport } from '../composables/useViewport.ts';
import { buildSettingsSurroundClip, createSettingsTransition, measureSettingsTransition, scalePredictiveBackProgress, settingsSelectBackKey } from '../composables/useSettingsTransition.ts';
import { readSettingsSection, sectionTitles, type SettingsSection } from '../services/settingsSectionHistory.ts';
import { pageScrollMemory, restoreElementScrollTop } from '../services/pageScrollMemory.ts';
import type { NativeBackEvent } from '../composables/useAndroidBackExit.ts';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MdInfoHint from './MdInfoHint.vue';
import MdRange from './MdRange.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import MdSegmentedControl from './MdSegmentedControl.vue';
import MdSegmentedRow from './MdSegmentedRow.vue';
import MdSwitch from './MdSwitch.vue';
import ThemeSwatchGrid from './ThemeSwatchGrid.vue';
import { useBackground } from '../composables/useBackground.ts';
import BackgroundSettings from './BackgroundSettings.vue';
import SettingsInterfacePreview from './SettingsInterfacePreview.vue';
import SettingsSelectRow from './SettingsSelectRow.vue';
import SettingsSliderCard from './SettingsSliderCard.vue';
import SyncSettings from './SyncSettings.vue';
import RuntimeLogsSettings from './RuntimeLogsSettings.vue';
import DesktopScrollbar from './DesktopScrollbar.vue';
import { useI18n } from '../composables/useI18n.ts';

const { t, locale, localeOptions, setLocale } = useI18n();

const logoUrl = import.meta.env.BASE_URL + 'favicon.png';
const shelf = useShelfStore();
const settings = useSettingsStore();
const theme = useThemeStore();
const { background: homeBackground } = useBackground(() => theme.homeBackground, () => theme.effectiveSurfaceMode === 'dark');
const updates = useUpdateStore();
const sync = useSyncStore();
const statsStore = useStatsStore();
const runtimeLogs = useRuntimeLogStore();
const statsDaysCount = computed(() => new Set([
  ...statsStore.dailyEntries.filter(entry => entry.durationMs > 0 || entry.pages > 0).map(entry => entry.dateKey),
  ...statsStore.checkins.map(item => item.dateKey)
]).size);
const { hasNewRelease, hasPendingInstall } = storeToRefs(updates);
const appVersion = packageInfo.version;
const { isCompact } = useViewport();
const reader = useReaderStore();
const readerDefaults = settings.readerDefaults;
const debugNote = ref('');
const DevToastPreview = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./DevToastPreview.vue'))
  : null;
const DevFlowPreviews = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./DevFlowPreviews.vue'))
  : null;
const DevSecondaryPreviews = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./DevSecondaryPreviews.vue'))
  : null;

const transitionOptions = TRANSITION_OPTIONS;
const directionOptions = [
  { value: 'auto', label: '按书籍类型', icon: 'auto_stories' },
  { value: 'ltr', label: '从左到右', title: '普通排版', icon: 'chevron_right' },
  { value: 'rtl', label: '从右到左', title: '日漫', icon: 'chevron_left' }
];
const spreadOptions = [
  { value: 1, label: '单页', icon: 'article' },
  { value: 2, label: '双页', icon: 'auto_stories' }
];
const emit = defineEmits(['detail-change']);
const activeSection = ref<SettingsSection | null>(null);
const openingAnchor = shallowRef<ReturnType<typeof measureSettingsTransition>['anchor']>(null);
const detailSettled = ref(false);
const returningDetail = ref(false);
const pageRef = shallowRef<HTMLElement | null>(null);
const readingCardRef = shallowRef<HTMLElement | null>(null);
const readingBodyRef = shallowRef<HTMLElement | null>(null);
const readingControlsRef = shallowRef<HTMLElement | null>(null);
const readingLayoutMode = ref<'wide' | 'stacked' | 'narrow'>('wide');
const backButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const clipRef = shallowRef<HTMLElement | null>(null);
const surfaceRef = shallowRef<HTMLElement | null>(null);
const detailRef = shallowRef<HTMLElement | null>(null);
const detailScrollRef = shallowRef<HTMLElement | null>(null);
const selectBack = shallowRef<(() => void) | null>(null);
provide(settingsSelectBackKey, selectBack);
let anchor: ReturnType<typeof measureSettingsTransition>['anchor'] = null;
let motion: ReturnType<typeof createSettingsTransition> = null;
let measureFrame = 0;
let backRequestTimer: number | undefined;
let afterReturn: (() => void) | undefined;
let motionPreference: MediaQueryList | undefined;
let resizeObserver: ResizeObserver | undefined;
let readingResizeObserver: ResizeObserver | undefined;
let readingAnimations: Animation[] = [];
let readingLayoutToken = 0;

function resolveReadingLayoutMode(width: number): 'wide' | 'stacked' | 'narrow' {
  if (width <= 539) return 'narrow';
  if (width <= 899) return 'stacked';
  return 'wide';
}

function cancelReadingAnimations() {
  for (const anim of readingAnimations) anim.cancel();
  readingAnimations = [];
  readingBodyRef.value?.classList.remove('is-animating');
}

async function syncReadingLayout(width: number, animate: boolean) {
  if (!Number.isFinite(width) || width <= 0) return;
  const nextMode = resolveReadingLayoutMode(width);
  if (nextMode === readingLayoutMode.value) return;
  const token = ++readingLayoutToken;
  const body = readingBodyRef.value;
  const controls = readingControlsRef.value;
  if (!animate || motionPreference?.matches || !body || !controls || typeof body.animate !== 'function') {
    cancelReadingAnimations();
    readingLayoutMode.value = nextMode;
    return;
  }

  cancelReadingAnimations();
  const prevHeight = body.getBoundingClientRect().height;
  const blocks = Array.from(controls.querySelectorAll<HTMLElement>('.settings-block'));
  const prevRects = blocks.map(el => el.getBoundingClientRect());

  readingLayoutMode.value = nextMode;
  await nextTick();
  if (token !== readingLayoutToken || !readingBodyRef.value || !readingControlsRef.value) return;

  const nextHeight = body.getBoundingClientRect().height;
  const nextRects = blocks.map(el => el.getBoundingClientRect());
  const timing: KeyframeAnimationOptions = { duration: 280, easing: 'cubic-bezier(0.2, 0, 0, 1)' };
  const active: Animation[] = [];

  if (Math.abs(prevHeight - nextHeight) > 0.5) {
    body.classList.add('is-animating');
    const heightAnim = body.animate(
      [{ height: `${prevHeight}px` }, { height: `${nextHeight}px` }],
      timing
    );
    const clearAnimating = () => {
      if (token === readingLayoutToken) body.classList.remove('is-animating');
    };
    heightAnim.addEventListener('finish', clearAnimating, { once: true });
    heightAnim.addEventListener('cancel', clearAnimating, { once: true });
    active.push(heightAnim);
  }

  for (let i = 0; i < blocks.length; i++) {
    const dx = prevRects[i].left - nextRects[i].left;
    const dy = prevRects[i].top - nextRects[i].top;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      active.push(
        blocks[i].animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
          timing
        )
      );
    }
  }
  readingAnimations = active;
}
let previousScrollRestoration: ScrollRestoration;
const PREDICTIVE_SETTLE_MS = 250;
let backGestureActive = false;
let gestureStartProgress = 0;
const detailSurfaceOptions = ['auto', 'light', 'dark'].map(value => {
  const option = SURFACE_MODE_OPTIONS.find(item => item.value === value)!;
  return {
    ...option,
    label: value === 'auto' ? '跟随系统' : option.label
  };
});
const pureBlackOptions = [
  { value: false, label: '标准', black: 'standard' },
  { value: true, label: '纯黑', black: 'pure' }
];
const surfaceMaterialOptions = SURFACE_MATERIAL_OPTIONS;
const glassTintOptions = GLASS_TINT_OPTIONS;
const isDefaultGlassConfig = computed(() => (
  theme.glassConfig.translucency === DEFAULT_GLASS_CONFIG.translucency
  && theme.glassConfig.blur === DEFAULT_GLASS_CONFIG.blur
  && theme.glassConfig.saturation === DEFAULT_GLASS_CONFIG.saturation
  && theme.glassConfig.tint === DEFAULT_GLASS_CONFIG.tint
));
const glassDialogOpen = ref(false);
function openGlassDialog() {
  if (theme.surfaceMaterial !== 'frosted') return;
  glassDialogOpen.value = true;
}
function closeGlassDialog() {
  glassDialogOpen.value = false;
}
function selectSurfaceMaterial(value: (typeof surfaceMaterialOptions)[number]['value']) {
  if (value === 'frosted' && theme.surfaceMaterial === 'frosted') {
    openGlassDialog();
    return;
  }
  theme.setSurfaceMaterial(value);
}
watch(() => theme.surfaceMaterial, material => {
  if (material !== 'frosted') glassDialogOpen.value = false;
});
const mobileNavStyleOptions = MOBILE_NAV_STYLE_OPTIONS;
const surfaceOptions = SURFACE_MODE_OPTIONS.map(option => ({
  ...option,
  label: option.value === 'auto' ? '跟随系统' : option.label
}));

const themeLabel = computed(() => {
  const option = THEME_OPTIONS.find(item => item.name === theme.themeColor);
  return option ? t(option.title.replace(' (默认)', '')) : theme.themeColor;
});
const isScrollDefault = computed(() => readerDefaults.direction === 'vertical');
const defaultReadingDirection = computed(() => readerDefaults.directionByBook ? 'auto' : readerDefaults.pagedDirection);
const storageInfo = ref<{ usage: number; quota: number; ratio: number } | null>(null);
const diskStats = ref<DiskStorageStats | null>(null);
const storageRevealing = ref(false);
const nativeImportEnabled = canUseNativeImport();
const nativeStorageEnabled = canUseNativeStorage();
const storageLoading = ref(true);
const actionNote = ref('');
const dataAction = shallowRef<{
  kind: 'progress' | 'stats' | 'shelf';
  title: string;
  description: string;
  irreversibleNote?: string;
} | null>(null);
const dataActionPhase = ref<'closed' | 'ready' | 'submitting' | 'closing' | 'completed'>('closed');
const dataActionOpen = computed(() => dataActionPhase.value === 'ready' || dataActionPhase.value === 'submitting');
const actionBusy = computed(() => dataActionPhase.value === 'submitting' || dataActionPhase.value === 'completed');
const dataHeadingRef = shallowRef<HTMLElement | null>(null);
const dataCancelRef = shallowRef<HTMLButtonElement | null>(null);
const dataDialogRef = shallowRef<InstanceType<typeof SystemDialog> | null>(null);
const dataTriggerRef = shallowRef<HTMLButtonElement | null>(null);
let dataCancelVisibility: IntersectionObserver | null = null;

const storageUsageText = computed(() => {
  if (storageLoading.value) return t('正在读取');
  if (!storageInfo.value) return t('无法估算');
  return formatBytes(storageInfo.value.usage || 0);
});
const storageQuotaText = computed(() => {
  if (storageLoading.value) return '';
  if (!storageInfo.value || !storageInfo.value.quota) return t('当前环境未提供容量信息');
  const free = Math.max(0, storageInfo.value.quota - storageInfo.value.usage);
  return t('可用 {0}', { 0: formatBytes(free) });
});
const storagePercent = computed(() => {
  const ratio = (storageInfo.value && storageInfo.value.ratio) || 0;
  return Number.isFinite(ratio) ? Math.min(100, Math.max(0, Math.round(ratio * 100))) : 0;
});
const storageBarWidth = computed(() => {
  const ratio = storageInfo.value?.ratio || 0;
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  return `max(8px, ${(Math.min(1, ratio) * 100).toFixed(3)}%)`;
});
// 应用总占用 = AppData / AppCache + WebView 本地数据，两者不在同一个目录。
const diskSegments = computed(() => {
  if (!diskStats.value) return null;
  return buildStorageSegments({
    ...diskStats.value,
    appBytes: diskStats.value.appBytes + (storageInfo.value?.usage || 0)
  });
});
const storageTotalText = computed(() =>
  diskSegments.value ? formatBytes(diskSegments.value.totalBytes) : ''
);
const logTotalText = computed(() => t('{0} 条记录', { 0: runtimeLogs.entries.length }));
const syncStatusBadge = computed(() => {
  if (!sync.config.url) return t('暂无信息');
  return sync.enabled ? t('同步已启用') : t('已暂停');
});
const hasSyncPending = computed(() => Boolean(sync.config.url && sync.pendingCount > 0));
const syncCardNote = computed(() => {
  if (hasSyncPending.value) return t('待同步 {0} 项', { 0: sync.pendingCount });
  return t('同步阅读进度、收藏与书库，原始文件不会上传。');
});
const storageNativeText = computed(() =>
  diskStats.value ? formatBytes(diskStats.value.appBytes) : '0 B'
);
const storageWebviewText = computed(() => formatBytes(storageInfo.value?.usage || 0));
const storageAriaLabel = computed(() => {
  const segments = diskSegments.value;
  if (!segments) return t('磁盘存储用量');
  return t('HOMURA 使用 {0}，其他应用使用 {1}，磁盘剩余 {2}', { 0: formatBytes(segments.appBytes), 1: formatBytes(segments.otherBytes), 2: formatBytes(segments.freeBytes) });
});
const progressCount = computed(() => Object.keys(shelf.progressMap || {}).length);

// 占比极小时保留 8px 胶囊宽度，避免在圆角轨道左端被裁成细缝。
function segmentWidth(ratio: number) {
  if (!Number.isFinite(ratio) || ratio <= 0) return '0%';
  return `max(8px, ${(Math.min(1, ratio) * 100).toFixed(3)}%)`;
}

function setSpread(value: number | string) {
  settings.setReaderDefault('spread', Number(value));
}

function setFontSize(value: number | string) {
  settings.setReaderDefault('fontSize', Number(value));
}


const SMART_STORAGE_BUDGET_STOPS = [64, 128, 256, 512, 1024, 1536, 2048, 3072, 4096] as const;

function formatSmartStorageBudget(mb: number) {
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${mb} MB`;
}

const smartStorageBudgetText = computed(() => formatSmartStorageBudget(settings.smartStorageBudgetMb));

const smartStorageBudgetIndex = computed(() => {
  const current = settings.smartStorageBudgetMb;
  let bestIndex = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < SMART_STORAGE_BUDGET_STOPS.length; i++) {
    const distance = Math.abs(SMART_STORAGE_BUDGET_STOPS[i] - current);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = i;
    }
  }
  return bestIndex;
});

function setSmartStorageBudgetIndex(value: number | string) {
  const next = Number(value);
  if (!Number.isFinite(next)) return;
  const index = Math.min(SMART_STORAGE_BUDGET_STOPS.length - 1, Math.max(0, Math.round(next)));
  settings.setSmartStorageBudget(SMART_STORAGE_BUDGET_STOPS[index]);
}

function stepSmartStorageBudget(delta: number) {
  const current = settings.smartStorageBudgetMb;
  const higher = SMART_STORAGE_BUDGET_STOPS.findIndex(stop => stop > current);
  if (delta > 0) {
    if (higher >= 0) setSmartStorageBudgetIndex(higher);
    return;
  }
  const lower = SMART_STORAGE_BUDGET_STOPS.findIndex(stop => stop >= current) - 1;
  if (lower >= 0) setSmartStorageBudgetIndex(lower);
}

function changeDefaultFont(delta: number) {
  settings.setReaderDefault('fontSize', readerDefaults.fontSize + delta);
}

async function refreshStorage() {
  storageRevealing.value = false;
  storageLoading.value = true;
  const [info, disk] = await Promise.all([
    HomuraStore.estimateStorage(),
    readDiskStorageStats(),
    statsStore.load()
  ]);
  storageInfo.value = info;
  diskStats.value = disk;
  storageLoading.value = false;
  await nextTick();
  storageRevealing.value = true;
}

async function openAboutGitHubLink(url: string, logLabel: string) {
  try {
    await openGitHubUrl(url);
  } catch (error) {
    toast.error(t('无法打开系统浏览器，请稍后再试。'), { id: 'external-link-error' });
    console.warn(logLabel, error);
  }
}

function openRepository() {
  return openAboutGitHubLink(REPOSITORY_URL, '打开开源仓库失败');
}

function openLicense() {
  return openAboutGitHubLink(LICENSE_PAGE_URL, '打开开源许可失败');
}


function sectionTrigger(section: SettingsSection) {
  return pageRef.value?.querySelector<HTMLButtonElement>(`.settings-${section} .settings-card-open`);
}

function measureSection(section: SettingsSection) {
  if (!pageRef.value) return;
  const card = sectionTrigger(section)?.closest<HTMLElement>('.settings-card') ?? null;
  anchor = measureSettingsTransition(pageRef.value, card).anchor;
}

function finishSectionMotion() {
  cancelAnimationFrame(measureFrame);
  measureFrame = 0;
  const transition = motion;
  motion = null;
  const wasOpening = !!openingAnchor.value;
  openingAnchor.value = null;
  returningDetail.value = false;
  backGestureActive = false;
  const previous = activeSection.value;
  const section = readSettingsSection(window.history.state);
  detailSettled.value = !!section;
  if (wasOpening && section === previous && section) {
    // 先让 Vue 落地可见状态，再释放仍覆盖全屏的动画末帧。
    void nextTick(() => {
      transition?.destroy();
      if (!detailRef.value?.contains(document.activeElement)) {
        backButtonRef.value?.button?.focus({ preventScroll: true });
      }
    });
  } else transition?.destroy();
  if (section) {
    if (previous !== section) enterSection(section, false);
    return;
  }
  if (!previous) return;
  activeSection.value = null;
  emit('detail-change', false);
  const navigate = afterReturn;
  afterReturn = undefined;
  if (navigate) navigate();
  else void nextTick(() => sectionTrigger(previous)?.focus({ preventScroll: true }));
}

function startMotion(progress: number) {
  const origin = openingAnchor.value ?? anchor;
  if (motion || !clipRef.value || !surfaceRef.value || !detailRef.value || !origin) return motion;
  motion = createSettingsTransition(clipRef.value, surfaceRef.value, detailRef.value, origin, progress, finishSectionMotion, !!openingAnchor.value);
  return motion;
}

function saveDetailScroll(section: SettingsSection | null) {
  if (!section || !detailScrollRef.value) return;
  pageScrollMemory.save(`settings:${section}`, detailScrollRef.value.scrollTop);
}

watch(activeSection, (_next, prev) => {
  if (prev) saveDetailScroll(prev);
}, { flush: 'pre' });

function enterSection(section: SettingsSection, animate: boolean) {
  if (!animate) measureSection(section);
  openingAnchor.value = animate ? anchor : null;
  detailSettled.value = !openingAnchor.value;
  activeSection.value = section;
  emit('detail-change', true);
  void nextTick(() => {
    if (activeSection.value !== section || readSettingsSection(window.history.state) !== section) return;
    restoreElementScrollTop(detailScrollRef.value, pageScrollMemory.getTop(`settings:${section}`));
    if (openingAnchor.value) {
      const transition = startMotion(1);
      if (transition) transition.playTo(0, finishSectionMotion);
      else finishSectionMotion();
    } else backButtonRef.value?.button?.focus({ preventScroll: true });
  });
  if (section === 'storage' && !storageLoading.value) refreshStorage();
}

function openSection(section: SettingsSection) {
  if (activeSection.value) return;
  // 先读取入口位置，随后的 History 和 Vue 更新都不会重置概览滚动。
  measureSection(section);
  try {
    window.history.pushState({ ...window.history.state, homuraSettings: true, subPage: section }, '');
  } catch (error) {
    console.warn('[HOMURA] 写入设置详情历史失败', error);
    return;
  }
  selectBack.value?.();
  enterSection(section, true);
}

function clearBackRequest() {
  window.clearTimeout(backRequestTimer);
  backRequestTimer = undefined;
}

function showPreviousSection() {
  if (dataAction.value || glassDialogOpen.value || openingAnchor.value || returningDetail.value || !readSettingsSection(window.history.state) || backRequestTimer !== undefined) return;
  selectBack.value?.();
  try {
    window.history.back();
    backRequestTimer = window.setTimeout(() => {
      clearBackRequest();
      afterReturn = undefined;
      backGestureActive = false;
      if (readSettingsSection(window.history.state)) motion?.playTo(0, finishSectionMotion);
    }, 600);
  } catch (error) {
    afterReturn = undefined;
    backGestureActive = false;
    motion?.playTo(0, finishSectionMotion);
    console.warn('[HOMURA] 返回设置概览失败', error);
  }
}

function onSectionPopState(event: PopStateEvent) {
  clearBackRequest();
  const settleDuration = backGestureActive ? PREDICTIVE_SETTLE_MS : undefined;
  backGestureActive = false;
  const section = readSettingsSection(event.state);
  if (section) {
    afterReturn = undefined;
    if (section === activeSection.value) {
      if (motion) motion.playTo(0, finishSectionMotion);
      else detailSettled.value = true;
    } else {
      motion?.destroy();
      motion = null;
      returningDetail.value = false;
      enterSection(section, false);
    }
    return;
  }

  const previous = activeSection.value;
  if (!previous) return;
  selectBack.value?.();
  closeGlassDialog();
  closeDataAction();
  if (motion) {
    detailSettled.value = false;
    returningDetail.value = true;
    motion.playTo(1, finishSectionMotion, settleDuration);
    return;
  }
  // 等到独立的读帧再确认落点。详情与底层布局在这之前都留在原位。
  cancelAnimationFrame(measureFrame);
  measureFrame = requestAnimationFrame(() => {
    measureFrame = 0;
    if (readSettingsSection(window.history.state)) return;
    measureSection(previous);
    const transition = startMotion(0);
    if (!transition) finishSectionMotion();
    else {
      detailSettled.value = false;
      returningDetail.value = true;
      transition.playTo(1, finishSectionMotion, settleDuration);
    }
  });
}

function leaveDetail(navigate: () => void) {
  if (!activeSection.value) return false;
  if (dataAction.value || glassDialogOpen.value || openingAnchor.value || returningDetail.value) return true;
  afterReturn = navigate;
  showPreviousSection();
  return true;
}

function dismissBack() {
  if (dataAction.value) {
    closeDataAction();
    return true;
  }
  if (glassDialogOpen.value) {
    closeGlassDialog();
    return true;
  }
  if (selectBack.value) {
    selectBack.value();
    return true;
  }
  if (!activeSection.value) return false;
  if (openingAnchor.value || returningDetail.value) return true;
  showPreviousSection();
  return true;
}

function canUsePredictiveBack() {
  return !!activeSection.value && !openingAnchor.value && !returningDetail.value && !dataAction.value && !glassDialogOpen.value && !selectBack.value;
}

function onPredictiveBack(event: NativeBackEvent) {
  if (event.phase === 'invoked') {
    dismissBack();
    return;
  }
  if (!canUsePredictiveBack() || !readSettingsSection(window.history.state) || backRequestTimer !== undefined) return;
  if (event.phase === 'started') {
    backGestureActive = true;
    const transition = startMotion(0);
    if (transition) {
      detailSettled.value = false;
      gestureStartProgress = transition.pause();
    } else {
      gestureStartProgress = 0;
    }
  } else if (event.phase === 'progressed' && backGestureActive) {
    motion?.seek(scalePredictiveBackProgress(event.progress ?? 0, gestureStartProgress));
  } else if (event.phase === 'cancelled' && backGestureActive) {
    backGestureActive = false;
    if (motion) motion.playTo(0, finishSectionMotion);
    else detailSettled.value = !!readSettingsSection(window.history.state);
  }
}

function onSettingsResize() {
  if (motion || measureFrame) finishSectionMotion();
  if (activeSection.value) measureSection(activeSection.value);
}

defineExpose({ dismissBack, canUsePredictiveBack, onPredictiveBack, leaveDetail });

function selectSurfaceMode(value: string, event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  setSurfaceMode(value, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
}

function selectPureBlackMode(value: boolean, event: MouseEvent) {
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect();
  theme.setPureBlackMode(value, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
}

function setSurfaceMode(value: string, origin: { x: number; y: number } | null) {
  theme.setSurfaceMode(value, false, origin);
}

function addDemoManga() {
  const book = shelf.addSampleBook(createDemoManga);
  debugNote.value = t('已添加「{0}」', { 0: book.title });
}

function addDemoNovel() {
  const book = shelf.addSampleBook(createDemoNovel);
  debugNote.value = t('已添加「{0}」', { 0: book.title });
}

function openUpdatePanel(event: MouseEvent, action: () => void) {
  const trigger = event.currentTarget as HTMLButtonElement;
  if (event.detail === 0) {
    trigger.focus({ preventScroll: true });
  } else if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
    document.activeElement.blur();
  }
  action();
}

function requestDataAction(kind: 'progress' | 'stats' | 'shelf', event: MouseEvent) {
  if (dataAction.value) return;
  const trigger = event.currentTarget as HTMLButtonElement;
  if (event.detail === 0) {
    dataTriggerRef.value = trigger;
    trigger.focus({ preventScroll: true });
  } else {
    dataTriggerRef.value = null;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) {
      document.activeElement.blur();
    }
  }
  actionNote.value = '';
  dataAction.value = kind === 'shelf' ? {
    kind,
    title: t('清空书架与应用内存档？'),
    description: t('将删除 {0} 部作品、应用内存档与阅读记录。', { 0: shelf.library.length }),
    irreversibleNote: t('此操作无法撤销')
  } : kind === 'stats' ? {
    kind,
    title: t('清空阅读统计日志？'),
    description: t('将清除所有按日记录的阅读趋势、热力图与打卡记录。书籍、当前阅读进度与每日目标设置不会被删除。'),
    irreversibleNote: t('此操作无法撤销')
  } : {
    kind,
    title: t('清空阅读进度？'),
    description: t('将删除 {0} 本作品的阅读位置与排版记忆。作品本身不会被删除。', { 0: progressCount.value }),
    irreversibleNote: t('此操作无法撤销')
  };
  dataActionPhase.value = 'ready';
}

function closeDataAction() {
  if (dataActionPhase.value === 'ready') dataActionPhase.value = 'closing';
}

function focusDataActionCancel() {
  if (dataActionPhase.value !== 'ready') return;
  if (!isCompact.value) {
    dataDialogRef.value?.surfaceRef?.focus({ preventScroll: true });
    return;
  }
  if (dataTriggerRef.value) dataCancelRef.value?.focus({ preventScroll: true });
}

function focusDataActionOnOpen() {
  if (!dataTriggerRef.value) return;
  const cancel = dataCancelRef.value;
  if (!cancel) return;
  if (typeof IntersectionObserver === 'undefined') {
    focusDataActionCancel();
    return;
  }
  // WebKit 会滚向侧滑入场时仍在视口外的按钮。
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry || entry.intersectionRatio < 0.99) return;
    observer.disconnect();
    if (dataCancelVisibility !== observer) return;
    dataCancelVisibility = null;
    if (!cancel.parentElement?.contains(document.activeElement)) focusDataActionCancel();
  }, { threshold: 0.99 });
  dataCancelVisibility?.disconnect();
  dataCancelVisibility = observer;
  observer.observe(cancel);
}

async function finishDataAction() {
  const action = dataAction.value;
  if (!action) return;
  dataCancelVisibility?.disconnect();
  dataCancelVisibility = null;
  if (dataActionPhase.value === 'completed') {
    actionNote.value = action.kind === 'shelf'
      ? t('书架与应用内存档已清空')
      : action.kind === 'stats'
        ? t('阅读统计日志已清空')
        : t('阅读进度已清空');
  }
  const trigger = dataTriggerRef.value;
  dataAction.value = null;
  dataActionPhase.value = 'closed';
  dataTriggerRef.value = null;
  await nextTick();
  if (!trigger || activeSection.value !== 'storage' || returningDetail.value || dataAction.value
    || document.querySelector('dialog[open], [data-reader-sheet-open]')) return;
  const target = trigger.isConnected && !trigger.disabled ? trigger : dataHeadingRef.value;
  target?.focus({ preventScroll: true });
}

async function confirmDataAction() {
  const action = dataAction.value;
  if (!action || dataActionPhase.value !== 'ready') return;
  dataActionPhase.value = 'submitting';
  let failure = '';
  try {
    if (action.kind === 'shelf') await shelf.clearShelf();
    else if (action.kind === 'stats') await statsStore.clearLogs();
    else await shelf.clearProgress();
  } catch (error) {
    failure = error instanceof Error && error.message ? t(error.message) : t('清空失败，请重试');
    console.warn('[HOMURA] 清空数据失败', error);
  }
  await refreshStorage().catch(error => {
    storageLoading.value = false;
    console.warn('[HOMURA] 刷新存储用量失败', error);
  });
  if (failure) {
    toast.error(failure, { id: 'settings-data-action-error' });
    dataActionPhase.value = 'ready';
    await nextTick();
    focusDataActionCancel();
  } else {
    dataActionPhase.value = 'completed';
  }
}

function onSettingsKeydown(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.defaultPrevented && activeSection.value && !reader.currentBook
    && !dataAction.value && !glassDialogOpen.value && !updates.changelogOpen && !updates.updateDialogOpen) {
    event.preventDefault();
    showPreviousSection();
  }
}

onMounted(() => {
  refreshStorage();
  window.addEventListener('keydown', onSettingsKeydown);
  window.addEventListener('popstate', onSectionPopState);
  window.addEventListener('resize', onSettingsResize);
  window.addEventListener('pagehide', finishSectionMotion);
  motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
  motionPreference.addEventListener('change', finishSectionMotion);
  previousScrollRestoration = window.history.scrollRestoration;
  window.history.scrollRestoration = 'manual';
  if (pageRef.value && typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      if (!motion && activeSection.value) measureSection(activeSection.value);
    });
    resizeObserver.observe(pageRef.value);
  }
  if (readingCardRef.value) {
    void syncReadingLayout(readingBodyRef.value?.clientWidth ?? 0, false);
    if (typeof ResizeObserver !== 'undefined') {
      readingResizeObserver = new ResizeObserver(([entry]) => {
        if (entry) void syncReadingLayout(entry.contentRect.width, true);
      });
      readingResizeObserver.observe(readingCardRef.value);
    }
  }
  const section = readSettingsSection(window.history.state);
  if (section) enterSection(section, false);
});

onBeforeUnmount(() => {
  saveDetailScroll(activeSection.value);
  emit('detail-change', false);
  dataCancelVisibility?.disconnect();
  dataCancelVisibility = null;
  window.removeEventListener('keydown', onSettingsKeydown);
  window.removeEventListener('popstate', onSectionPopState);
  window.removeEventListener('resize', onSettingsResize);
  window.removeEventListener('pagehide', finishSectionMotion);
  motionPreference?.removeEventListener('change', finishSectionMotion);
  resizeObserver?.disconnect();
  readingResizeObserver?.disconnect();
  cancelReadingAnimations();
  clearBackRequest();
  cancelAnimationFrame(measureFrame);
  motion?.destroy();
  window.history.scrollRestoration = previousScrollRestoration;
});
</script>

<style scoped>
.settings-page {
  container: settings / inline-size;
  width: 100%;
  min-width: 0;
  flex: 1;
  color: var(--md-on-surface);
}

.settings-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  padding-top: var(--homura-win-header-offset, 0px);
  pointer-events: none;
}

.settings-transition-layer {
  position: fixed;
  inset: 0;
  z-index: var(--homura-z-settings-detail);
  isolation: isolate;
}

.settings-transition-clip,
.settings-transition-surface,
.settings-transition-clip > .settings-page {
  position: absolute;
  inset: 0;
}

.settings-transition-surface {
  background: var(--md-surface-low);
  pointer-events: none;
}

.settings-transition-layer.is-opening .settings-transition-clip {
  clip-path: var(--settings-opening-clip);
}

.settings-transition-layer.is-opening .settings-transition-surface {
  opacity: 0;
}

.settings-transition-clip.is-morphing > .settings-transition-surface {
  clip-path: var(--settings-anchor-clip);
}

.settings-transition-surround {
  display: none;
}

.settings-transition-clip.is-morphing > .settings-transition-surround,
.settings-transition-layer.is-opening .settings-transition-surround {
  display: block;
  position: absolute;
  inset: var(--settings-opening-inset, var(--settings-anchor-inset));
  border-radius: var(--settings-opening-radius, var(--settings-anchor-radius));
  outline: 150vmax solid var(--md-surface-low);
  pointer-events: none;
}

html[data-surface-material="frosted"]:not([data-home-background]) .settings-transition-clip.is-morphing > .settings-transition-surround,
html[data-surface-material="frosted"]:not([data-home-background]) .settings-transition-layer.is-opening .settings-transition-surround {
  inset: 0;
  border-radius: 0;
  outline: none;
  clip-path: var(--settings-opening-surround-clip, var(--settings-anchor-surround-clip));
}

html[data-surface-material="frosted"]:not([data-home-background]) .settings-transition-clip.is-morphing > .settings-transition-surface {
  clip-path: none;
}

html[data-android-webview] .settings-transition-clip {
  transform: translate3d(0px, 0px, 0px);
  backface-visibility: hidden;
  contain: layout paint;
}

html[data-android-webview] .settings-transition-layer:not(.is-opening) > .settings-transition-clip {
  clip-path: inset(0px 0px 0px 0px round 0px);
}

html[data-android-webview] .settings-transition-surface {
  transform: translate3d(0px, 0px, 0px);
  backface-visibility: hidden;
  contain: layout paint;
}

.settings-transition-clip > .settings-page {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: transparent;
}

.settings-transition-layer.is-opening .settings-transition-clip > .settings-page {
  opacity: 0;
  visibility: hidden;
}

html[data-android-webview] .settings-transition-clip > .settings-page {
  transform: translate3d(0px, 0px, 0px);
  backface-visibility: hidden;
  contain: paint;
}

.has-detail {
  --settings-detail-top-inset: max(
    var(--homura-safe-top, 0px),
    var(--homura-window-titlebar-inset, 0px),
    var(--homura-win-header-offset, 0px)
  );
}

.has-detail > .settings-topbar {
  position: absolute;
  inset: 0 0 auto;
  padding-top: var(--settings-detail-top-inset);
}

.settings-detail-scroll {
  --settings-detail-topbar-height: calc(104px + var(--settings-detail-top-inset, 0px));
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  -webkit-overflow-scrolling: touch;
  padding-top: var(--settings-detail-topbar-height);
  scroll-padding-top: var(--settings-detail-topbar-height);
}

.settings-detail-scroll.is-fixed-viewport {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.settings-detail-scroll.is-fixed-viewport > .settings-detail {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  width: 100%;
  margin: 0 auto;
  padding-bottom: 24px;
}

@media (min-width: 900px) {
  .settings-detail-scroll {
    scrollbar-width: none;
    -ms-overflow-style: none;
  }

  .settings-detail-scroll::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
}

.settings-topbar-inner {
  width: 100%;
  max-width: 1040px;
  min-height: 96px;
  margin: auto;
  padding: 20px 28px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 16px;
}

.settings-import-status {
  position: sticky;
  top: calc(88px + env(safe-area-inset-top));
  z-index: 19;
}

.settings-grid {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 1040px;
  margin: auto;
  padding: 4px 28px 36px;
}

.settings-row-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.settings-row-hero > .settings-card {
  min-height: 204px;
}

.settings-row-tiles {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  align-items: stretch;
}

.settings-row-bottom {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.55fr);
  gap: 14px;
  align-items: stretch;
}

.settings-card {
  --settings-card-padding-y: 18px;
  --settings-card-padding-x: 20px;
  --settings-card-radius: 24px;
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: var(--settings-card-padding-y) var(--settings-card-padding-x);
  border-radius: var(--settings-card-radius);
  background: var(--md-surface);
}

:global(html[data-mode="dark"][data-black="pure"]:not([data-surface-material="frosted"])) .settings-card {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.settings-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 28px;
  flex-wrap: nowrap;
}

.settings-card-head h2 {
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.settings-card-head h2 .md3-icon {
  flex: none;
  width: 18px;
  height: 18px;
  font-size: 18px;
  color: var(--md-on-surface-variant);
}

.settings-card-head-end {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}

.settings-card-head > span,
.settings-card-head-end > span:not(.settings-badge),
.settings-grid .settings-note,
.settings-grid .settings-value-copy span,
.settings-control-label {
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.5;
}

.settings-note {
  margin: 8px 0 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--md-on-surface-variant);
}

.settings-appearance-preview {
  display: flex;
  align-items: flex-end;
  flex: 1;
  width: 100%;
  min-width: 0;
  min-height: 92px;
  padding: 12px 14px 0;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 16px;
  background: var(--md-surface-container);
}

.appearance-window {
  display: grid;
  grid-template-columns: 44px minmax(0, 1fr);
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
  border-bottom: 0;
  border-radius: 10px 10px 0 0;
  background: var(--md-surface-low);
}

.appearance-rail {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 6px;
  border-right: 1px solid color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
  background: var(--md-surface);
}

.appearance-rail-brand {
  display: block;
  width: 14px;
  height: 14px;
  margin: 0 0 4px 2px;
  border-radius: 4px;
  background: var(--md-primary);
}

.appearance-rail-item {
  display: flex;
  align-items: center;
  height: 14px;
  padding-inline: 5px;
  border-radius: 999px;
}

.appearance-rail-item i {
  display: block;
  width: 100%;
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
}

.appearance-rail-item.is-active {
  background: var(--md-secondary-container);
}

.appearance-rail-item.is-active i {
  background: var(--md-primary);
}

.appearance-canvas {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 11px 0;
  min-width: 0;
}

.appearance-canvas-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.appearance-canvas-head i {
  display: block;
  width: 34px;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-surface) 70%, transparent);
}

.appearance-canvas-pill {
  display: block;
  width: 24px;
  height: 10px;
  border-radius: 999px;
  background: var(--md-primary);
}

.appearance-canvas-shelf {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 7px;
  flex: 1;
  min-height: 0;
}

.appearance-book {
  display: block;
  height: 100%;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 40%, transparent);
  border-bottom: 0;
  border-radius: 5px 5px 0 0;
  background: var(--md-surface);
}

.appearance-book.is-a {
  background: var(--md-primary-container);
  border-color: transparent;
}

.appearance-book.is-b {
  background: var(--md-secondary-container);
  border-color: transparent;
}

.appearance-book.is-c {
  background: var(--md-tertiary-container);
  border-color: transparent;
}

.settings-tile {
  min-height: 144px;
  gap: 10px;
}

.settings-tile-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.settings-tile-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: color-mix(in oklab, var(--md-primary-container) 72%, var(--md-surface-container));
  color: var(--md-on-primary-container);
}

.settings-import .settings-tile-icon {
  background: color-mix(in oklab, var(--md-secondary-container) 78%, var(--md-surface-container));
  color: var(--md-on-secondary-container);
}

.settings-language .settings-tile-icon,
.settings-logs .settings-tile-icon {
  background: color-mix(in oklab, var(--md-tertiary-container) 72%, var(--md-surface-container));
  color: var(--md-on-tertiary-container);
}

.settings-tile-title {
  margin: 2px 0 0;
  font-size: 15.5px;
  font-weight: 650;
  line-height: 1.3;
}

.settings-tile-meta {
  color: var(--md-on-surface-variant);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.settings-tile-foot {
  margin-top: auto;
}

.settings-tile :deep(.md-switch-row) {
  gap: 10px;
}

.settings-tile .settings-value-copy b {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
}

.settings-tile .settings-note {
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.settings-sync-pending {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin: 0;
  min-height: 24px;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 550;
  line-height: 1.4;
  font-variant-numeric: tabular-nums;
}

.settings-sync-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex: none;
  background: var(--md-primary);
}

.settings-theme-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  background: var(--md-primary);
}

.settings-language .settings-select-row {
  min-height: 44px;
  padding: 4px 0;
}

.settings-language :deep(.settings-select-label) {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
}

.settings-language :deep(.settings-select-control) {
  margin-inline-end: 0;
}

.settings-grid .settings-note {
  margin: 0;
}

.settings-appearance :deep(.md-segmented) {
  width: 100%;
  max-width: none;
}

.settings-reading {
  container: reading / inline-size;
}

.settings-reading-body.is-animating {
  overflow: hidden;
}

.settings-reading-controls {
  display: grid;
  grid-template-columns: minmax(0, 4.5fr) minmax(0, 3.5fr) minmax(0, 2fr);
  gap: 16px 12px;
}

.settings-reading-controls.is-layout-stacked {
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
}

.settings-reading-controls.is-layout-stacked > .settings-block:first-child {
  grid-column: 1 / -1;
}

.settings-reading-controls.is-layout-narrow {
  grid-template-columns: minmax(0, 1fr);
}

.settings-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  min-height: 20px;
  margin-bottom: 12px;
  font-size: 12px;
  font-weight: 500;
}

.settings-head b {
  color: var(--md-on-surface-variant);
  font-size: 10.5px;
  font-weight: 500;
}

.settings-block {
  min-width: 0;
}

.settings-control-label {
  margin: 0 0 6px;
  font-weight: 550;
}

.settings-reading :deep(.md-segmented-option),
.settings-appearance :deep(.md-segmented-option) {
  min-height: 44px;
  gap: 4px;
  padding-inline: 6px;
  white-space: nowrap;
  text-align: center;
}

.settings-grid :deep(.md-segmented-option .md3-icon) {
  flex: none;
  width: 14px;
  height: 14px;
  font-size: 14px;
}

.settings-paged-block {
  --md-segmented-disabled-opacity: 1;
  transition: opacity 200ms ease;
}

.settings-reading-controls.has-disabled-controls {
  position: relative;
  z-index: 1;
}

.has-disabled-controls .settings-paged-block {
  opacity: 0.55;
  pointer-events: none;
}

.settings-scroll-note {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 220ms ease;
}

.settings-scroll-note.is-expanded {
  grid-template-rows: 1fr;
}

.settings-scroll-note-clip {
  min-height: 0;
  overflow: hidden;
}

.settings-scroll-note p {
  margin: 0;
  padding-top: 12px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.7;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity 220ms ease, transform 220ms ease;
}

.settings-scroll-note.is-expanded p {
  opacity: 1;
  transform: translateY(0);
}

@media (prefers-reduced-motion: reduce) {
  .settings-paged-block,
  .settings-scroll-note,
  .settings-scroll-note p {
    transition: none;
  }
}

.settings-icon-button {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
  background: transparent;
  cursor: pointer;
}

.settings-icon-button .md3-icon {
  width: 20px;
  height: 20px;
  font-size: 20px;
}

.settings-value-copy {
  display: block;
  min-width: 0;
}

.settings-value-copy b {
  display: block;
  font-size: 13px;
  font-weight: 550;
}

.settings-value-copy span {
  display: block;
  margin-top: 6px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1.6;
}

.settings-text-button, .settings-tonal-button {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 8px 12px;
  border: 0;
  border-radius: 22px;
  background: transparent;
  color: var(--md-primary);
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
}

.settings-text-button .md3-icon {
  width: 17px;
  height: 17px;
  font-size: 17px;
}

.settings-tonal-button {
  padding-inline: 18px;
  color: var(--md-on-secondary-container);
  background: var(--md-secondary-container);
}

.settings-card-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.storage-summary {
  display: flex;
  flex-wrap: wrap;
  align-items: end;
  justify-content: space-between;
  gap: 4px 12px;
}

.settings-storage .storage-number {
  font-size: 24px;
  line-height: 1.2;
}

.settings-storage :is(.storage-stack, .storage-bar) {
  margin-block: auto;
}

.settings-storage .storage-legend {
  gap: 6px;
}

.settings-storage .storage-legend > div {
  font-size: 12px;
}

.settings-log-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.storage-number {
  display: block;
  font-size: 34px;
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.3;
  font-variant-numeric: tabular-nums;
}

.storage-stack, .storage-bar {
  display: flex;
  gap: 3px;
  height: 11px;
  margin: 22px 0 18px;
  overflow: hidden;
  border-radius: 12px;
  background: var(--md-surface-high);
}

.storage-seg {
  height: 100%;
  flex-shrink: 1;
  border-radius: 999px;
}

.storage-seg-app, .storage-bar i {
  background: var(--md-primary);
}

.storage-seg-other {
  background: color-mix(in oklab, var(--md-primary) 35%, var(--md-surface));
}

.storage-seg-free {
  background: var(--md-surface-high);
}

.storage-bar i {
  display: block;
  height: 100%;
  border-radius: inherit;
}

.storage-legend {
  display: grid;
  gap: 12px;
}

.storage-legend > div {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 11px;
  color: var(--md-on-surface-variant);
}

.storage-legend b {
  margin-left: auto;
  color: var(--md-on-surface);
  font-weight: 550;
  font-variant-numeric: tabular-nums;
}

.storage-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
}

.settings-card-head > .settings-badge,
.settings-card-head-end > .settings-badge {
  flex: none;
  border-radius: 999px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 550;
  line-height: 1.2;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.settings-card-head > .settings-badge.is-muted,
.settings-card-head-end > .settings-badge.is-muted {
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
}

.settings-about {
  min-height: 144px;
  gap: 12px;
}

.settings-about-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.settings-about .settings-card-actions {
  margin-top: auto;
  gap: 6px;
}

.settings-about .settings-tonal-button {
  padding-inline: 15px;
}

.settings-about .settings-text-button {
  padding-inline: 9px;
}

.about-version {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.about-version > img {
  width: 34px;
  height: 34px;
  flex: none;
  border-radius: 10px;
}

.about-version h2 {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin: 0;
  font-size: 16px;
  letter-spacing: -0.02em;
  font-weight: 650;
}

.about-version-num {
  font-size: 12px;
  font-weight: 500;
  color: var(--md-on-surface-variant);
  white-space: nowrap;
}

.settings-about-desc {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.about-log-new {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--md-primary);
}

.settings-page button:disabled {
  opacity: 0.42;
  cursor: default;
}

.settings-page button:focus-visible, .settings-page summary:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 3px;
}

.storage-stack.is-revealing .storage-seg {
  transform-origin: left;
  animation: settings-storage-grow 280ms var(--md-ease-emphasized) both;
}

.storage-stack.is-revealing .storage-seg-other {
  animation-delay: 90ms;
}

.storage-stack.is-revealing .storage-seg-free {
  animation-delay: 180ms;
}

.storage-bar.is-revealing i {
  transform-origin: left;
  animation: settings-storage-grow 280ms var(--md-ease-emphasized) both;
}

@keyframes settings-storage-grow {
  from {
    transform: scaleX(0);
  }

  to {
    transform: scaleX(1);
  }
}



@container settings (max-width: 719px) {
  .settings-row-hero {
    grid-template-columns: minmax(0, 1fr);
  }

  .settings-row-hero > .settings-card {
    min-height: 0;
  }

  .settings-row-tiles,
  .settings-row-bottom {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .settings-language,
  .settings-about {
    grid-column: 1 / -1;
    min-height: 0;
  }
}

@container settings (max-width: 519px) {
  .settings-grid {
    gap: 12px;
    padding: 6px 16px 24px;
  }

  .settings-row-hero,
  .settings-row-tiles,
  .settings-row-bottom {
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
  }

  .settings-card {
    --settings-card-padding-y: 16px;
    --settings-card-padding-x: 16px;
    --settings-card-radius: 20px;
  }

  .settings-tile,
  .settings-about {
    min-height: 0;
  }

  .settings-topbar-inner {
    min-height: 80px;
    padding: 14px 16px;
  }

  .settings-appearance-preview {
    display: none;
  }

  .settings-about-desc {
    white-space: normal;
  }
}



@container settings (max-width: 399px) {
  .settings-grid :deep(.md-segmented.has-many-options .md-segmented-icon) {
    display: none;
  }
}

@media (hover: hover) and (pointer: fine) {
  .settings-text-button:not(:disabled):hover {
    background: var(--md-surface-container);
  }

  .settings-tonal-button:hover {
    background: color-mix(in oklab, var(--md-secondary-container) 85%, var(--md-primary));
  }
}

.settings-data-action-copy {
  margin: 0;
  text-align: center;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--md-on-surface-variant);
}

@media (prefers-reduced-motion: reduce) {
  .storage-stack.is-revealing .storage-seg, .storage-bar.is-revealing i {
    animation: none;
  }
}

/* 二级设置使用整页分组列表，首页卡片保留快捷控件与右上角进入箭头。 */

.settings-card-open {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  margin-inline-end: -4px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: var(--md-on-surface-variant);
  cursor: pointer;
}

.settings-card-open .md3-icon {
  flex: none;
  width: 18px;
  height: 18px;
  font-size: 18px;
  color: inherit;
}

@media (prefers-reduced-motion: no-preference) {
  .settings-card:has(.settings-card-open) {
    transition:
      background-color var(--md-duration-short) var(--md-ease-emphasized),
      box-shadow var(--md-duration-short) var(--md-ease-emphasized),
      scale 100ms var(--md-ease-emphasized);
  }

  .settings-card:has(.settings-card-open:active) {
    scale: 0.985;
    transition: none;
  }
}

/* 保留整卡入口，独立控件置于点击层上方。注意外层头部分组不能建定位上下文。 */
.settings-card-open::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: var(--settings-card-radius);
}

.settings-card :is(button:not(.settings-card-open), .md-segmented) {
  position: relative;
  z-index: 1;
}

@media (hover: hover) and (pointer: fine) {
  .settings-storage .settings-icon-button {
    width: 32px;
    height: 32px;
  }

  .settings-reading :deep(.md-segmented-option),
  .settings-appearance :deep(.md-segmented-option) {
    min-height: 40px;
  }

  .settings-grid :deep(.md-switch-row) {
    min-height: 38px;
  }

  .settings-language .settings-select-row {
    min-height: 38px;
    padding: 2px 0;
  }

  .settings-about :is(.settings-tonal-button, .settings-text-button) {
    min-height: 36px;
    padding-block: 6px;
  }

  :global(html:not([data-surface-material="frosted"])) .settings-card:has(.settings-card-open):hover {
    background: color-mix(in oklab, var(--md-surface) 96%, var(--md-primary));
    box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-primary) 20%, var(--md-outline-variant));
  }

  .settings-card:has(.settings-card-open):hover .settings-card-open .md3-icon {
    color: var(--md-primary);
  }
}

@media (hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference) {
  .settings-card-open .md3-icon {
    transition:
      color var(--md-duration-short) var(--md-ease-emphasized),
      transform var(--md-duration-short) var(--md-ease-emphasized);
  }

  .settings-card:has(.settings-card-open):hover .settings-card-open .md3-icon {
    transform: translateX(3px);
  }
}

.settings-back-button {
  --icon-button-background: var(--md-surface);
  display: grid;
  place-items: center;
  flex: none;
  width: 56px;
  height: 56px;
  border-radius: 50%;
  color: var(--md-on-surface);
  cursor: pointer;
  pointer-events: auto;
}

.settings-back-button .md3-icon {
  width: 29px;
  height: 29px;
  font-size: 29px;
}

.settings-topbar-title {
  min-width: 0;
}


.has-detail .settings-topbar-inner {
  justify-content: flex-start;
  max-width: 1036px;
  gap: 20px;
}

.settings-detail {
  max-width: 1036px;
  margin: auto;
  padding: 8px 28px 36px;
}

.settings-detail-hero {
  min-width: 0;
  padding: var(--settings-detail-hero-padding);
  margin-bottom: var(--settings-detail-group-gap);
  overflow: hidden;
  border-radius: var(--settings-detail-hero-radius);
  background: var(--md-surface);
}

.settings-surface-hero {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 52px;
  min-height: 300px;
}

.settings-surface-hero-preview {
  display: flex;
  justify-content: center;
  flex: none;
}

.settings-detail-group {
  margin-bottom: var(--settings-detail-group-gap);
}

.settings-detail-group > :is(.settings-list, .settings-slider-card) + :is(.settings-list, .settings-slider-card) {
  margin-top: var(--settings-detail-stack-gap);
}

.settings-detail-group > h2 {
  display: flex;
  align-items: center;
  gap: 3px;
  margin: 0 16px 10px;
  color: var(--md-on-surface-variant);
  font-size: var(--settings-detail-section-title-size);
  font-weight: 600;
}

.settings-group-icon {
  margin-inline-end: 3px;
  color: var(--md-on-surface-variant);
}

.settings-list {
  min-width: 0;
  border-radius: var(--settings-detail-card-radius);
  overflow: hidden;
  background: var(--md-surface);
}

.settings-list > :not(:first-child) {
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.settings-list-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: var(--settings-detail-row-min-height);
  padding: var(--settings-detail-row-padding-y) var(--settings-detail-row-padding-x);
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
}

button.settings-list-row {
  cursor: pointer;
}

.settings-list-row .settings-value-copy {
  flex: 1;
}

.settings-list-row .settings-value-copy b {
  font-size: var(--settings-detail-row-title-size);
  font-weight: 500;
}

.settings-list-row .settings-value-copy span {
  font-size: var(--settings-detail-row-desc-size);
}

.settings-list-row > .md3-icon {
  flex: none;
  width: 22px;
  height: 22px;
  font-size: 22px;
  color: var(--md-on-surface-variant);
}

.settings-list-row > .settings-row-check {
  width: var(--settings-detail-row-check-size);
  height: var(--settings-detail-row-check-size);
  font-size: var(--settings-detail-row-check-size);
  color: var(--md-primary);
}

.settings-row-value {
  flex: none;
  margin-left: auto;
  font-size: var(--settings-detail-row-value-size);
  font-weight: 500;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

.settings-detail-note {
  margin: 10px 16px 0;
  font-size: var(--settings-detail-row-desc-size);
  line-height: 1.7;
  color: var(--md-on-surface-variant);
}

.settings-detail :is(.settings-text-button, .settings-tonal-button) {
  min-height: var(--settings-detail-action-height);
}

.settings-surface-row {
  min-height: 58px;
  gap: 14px;
}

.settings-material-row {
  position: relative;
}

.settings-surface-row.has-trailing-action .settings-value-copy {
  padding-inline-end: 44px;
}

.settings-material-tune {
  position: absolute;
  inset-inline-end: calc(var(--settings-detail-row-padding-x) + var(--settings-detail-row-check-size) + 8px);
  top: 50%;
  transform: translateY(-50%);
  z-index: 1;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 50%;
  color: var(--md-on-surface-variant);
}

.settings-glass-dialog-card {
  padding: 0;
  overflow: hidden;
}

.settings-glass-sliders {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px;
}

.settings-glass-slider-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.settings-glass-slider-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
  font-weight: 500;
}

.settings-glass-slider-head span {
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 500;
}

.settings-glass-slider-head b {
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.settings-glass-tint-row {
  position: relative;
  display: flex;
  align-items: center;
  min-height: 48px;
  padding: 7px 16px;
}

.settings-glass-tint-row::before {
  position: absolute;
  top: 0;
  right: 16px;
  left: 16px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  content: '';
}

.glass-tint-control {
  width: 100%;
}

.glass-tint-control :deep(.md-segmented-row-label) {
  font-size: 13px;
  font-weight: 500;
}

.glass-tint-control :deep(.md-segmented-row-control) {
  min-inline-size: min(164px, 100%);
}

.glass-tint-control :deep(.md-segmented-option) {
  min-height: 32px;
  padding: 4px 10px;
  font-size: 12px;
}

.glass-tint-control :deep(button.md-segmented-option::after) {
  inset: -6px 0;
}

@media (max-width: 899px) {
  .settings-glass-sliders {
    padding: 12px 14px;
  }

  .settings-glass-tint-row {
    padding: 7px 14px;
  }

  .settings-glass-tint-row::before {
    right: 14px;
    left: 14px;
  }

  .glass-tint-control :deep(.md-segmented-row-control) {
    min-inline-size: min(152px, 100%);
  }

  .glass-tint-control :deep(.md-segmented-option) {
    padding: 4px 8px;
  }
}

.settings-hero-copy {
  min-width: 0;
  max-width: 350px;
}

.settings-hero-copy h2 {
  margin: 21px 0 10px;
  font-size: 25px;
  font-weight: 650;
  letter-spacing: -0.025em;
}

.settings-hero-copy p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.7;
}

.settings-badge {
  display: inline-block;
  padding: 7px 12px;
  border-radius: 15px;
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  font-size: 11px;
}

.settings-reading-hero {
  display: flex;
  justify-content: center;
  align-items: center;
  gap: 44px;
  min-height: 216px;
}

.reading-preview-frame {
  position: relative;
  display: flex;
  justify-content: center;
  align-items: stretch;
  flex: none;
  width: 216px;
  height: 152px;
  padding: 12px 12px 18px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  border-radius: 16px;
  background: var(--md-surface-low);
}

.reading-preview-sheet {
  display: flex;
  width: 100%;
  height: 100%;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 58%, transparent);
  border-radius: 9px;
  background: var(--md-surface);
  transition: width var(--md-duration-medium) var(--md-ease-emphasized);
}

.reading-preview-frame.is-single .reading-preview-sheet {
  width: 64%;
}

.reading-preview-frame.is-rtl .reading-preview-sheet {
  flex-direction: row-reverse;
}

.reading-preview-page {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 6px;
  padding: 11px 10px;
  font-family: 'Songti SC', 'STSong', serif;
  overflow: hidden;
}

.reading-preview-page + .reading-preview-page {
  border-inline-start: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.reading-preview-frame.is-rtl .reading-preview-page + .reading-preview-page {
  border-inline-start: 0;
  border-inline-end: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

.reading-preview-page b,
.reading-preview-block b {
  display: block;
  color: var(--md-on-surface);
  font-size: calc(var(--reading-preview-size, 7.6px) + 1.4px);
  font-weight: 600;
  line-height: 1.3;
}

.reading-preview-page p,
.reading-preview-block p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: var(--reading-preview-size, 7.6px);
  line-height: 1.55;
}

.reading-preview-lines {
  display: flex;
  flex-direction: column;
  gap: 5px;
  margin-top: 2px;
}

.reading-preview-lines i,
.reading-preview-block i {
  display: block;
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 88%, transparent);
}

.reading-preview-lines i.is-indent {
  width: 84%;
  margin-inline-start: 16%;
}

.reading-preview-lines i.is-medium,
.reading-preview-block i.is-medium {
  width: 78%;
}

.reading-preview-lines i.is-short,
.reading-preview-block i.is-short {
  width: 56%;
}

/* 竖排文字模式 */
.reading-preview-frame.is-vertical .reading-preview-page {
  writing-mode: vertical-rl;
  text-orientation: upright;
}

.reading-preview-frame.is-vertical .reading-preview-lines {
  flex-direction: row;
  align-items: stretch;
  gap: 5px;
  height: 100%;
  margin-top: 0;
}

.reading-preview-frame.is-vertical .reading-preview-lines i {
  width: 2px;
  height: 100%;
  margin-inline-start: 0;
}

.reading-preview-frame.is-vertical .reading-preview-lines i.is-indent {
  height: 84%;
  margin-top: 16%;
}

.reading-preview-frame.is-vertical .reading-preview-lines i.is-medium {
  height: 78%;
}

.reading-preview-frame.is-vertical .reading-preview-lines i.is-short {
  height: 56%;
}

/* 条漫 / 纵向连续滚动模式 */
.reading-preview-scroll {
  display: flex;
  flex-direction: column;
  gap: 7px;
  width: 74%;
  height: 100%;
}

.reading-preview-block {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 10px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 8px;
  background: var(--md-surface);
  font-family: 'Songti SC', 'STSong', serif;
}

.reading-preview-vrail {
  position: absolute;
  top: 14px;
  right: 7px;
  bottom: 20px;
  width: 2.5px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

.reading-preview-vrail i {
  display: block;
  width: 100%;
  height: 30%;
  border-radius: inherit;
  background: var(--md-primary);
}

.reading-preview-bar {
  position: absolute;
  right: 16px;
  bottom: 8px;
  left: 16px;
  height: 2.5px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 52%, transparent);
}

.reading-preview-bar i {
  display: block;
  width: 38%;
  height: 100%;
  border-radius: inherit;
  background: var(--md-primary);
}

.reading-preview-frame.is-rtl .reading-preview-bar i {
  margin-left: auto;
}

.settings-reading-hero .settings-hero-copy h2 {
  font-size: 22px;
}



.settings-detail .settings-list-row > .settings-text-button {
  flex: none;
}

.settings-storage-hero {
  padding: var(--settings-detail-hero-padding);
}

.settings-storage-hero-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  color: var(--md-on-surface-variant);
  font-size: 13px;
}

.settings-storage-hero .storage-number {
  font-size: 40px;
}

.settings-storage-hero .storage-legend {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 24px;
}

.settings-about-hero {
  padding: var(--settings-detail-hero-padding);
  text-align: center;
}

.settings-about-hero > img {
  display: block;
  width: 70px;
  height: 70px;
  margin: auto;
  border-radius: 21px;
}

.settings-about-hero > h2 {
  margin: 16px 0 10px;
  font-size: 28px;
  letter-spacing: 0.025em;
}

.settings-about-hero > p:not(.settings-note) {
  margin: 22px 0 10px;
  font-size: 17px;
}

.settings-about-hero .settings-note {
  font-size: 12px;
  line-height: 1.8;
}

.settings-import-hero {
  text-align: center;
}

.settings-import-diagram {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 14px;
  margin-top: 4px;
}

.import-pane {
  width: 132px;
  height: 92px;
  padding: 10px;
  overflow: hidden;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 62%, transparent);
  border-radius: 14px;
  background: var(--md-surface-low);
}

.import-pane-source {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.import-pane-head {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--md-primary);
}

.import-pane-head .md3-icon {
  flex: none;
}

.import-pane-head i {
  display: block;
  width: 52%;
  height: 4px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-on-surface) 65%, transparent);
}

.import-file-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-left: 8px;
  border-left: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
  margin-left: 6px;
}

.import-file-row {
  display: flex;
  align-items: center;
  gap: 5px;
}

.import-file-row i {
  display: block;
  width: 5px;
  height: 5px;
  flex: none;
  border-radius: 2px;
  background: color-mix(in oklab, var(--md-primary) 55%, var(--md-outline-variant));
}

.import-file-row b {
  display: block;
  width: 82%;
  height: 3px;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-outline-variant) 90%, transparent);
}

.import-file-row.is-mid b {
  width: 68%;
}

.import-file-row.is-short b {
  width: 54%;
}

.import-connector {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  border-radius: 50%;
  background: var(--md-surface-low);
  color: var(--md-on-surface-variant);
}

.import-pane-shelf {
  display: flex;
  align-items: stretch;
  padding: 8px;
}

.import-shelf-group {
  display: flex;
  flex-direction: column;
  justify-content: flex-end;
  gap: 7px;
  width: 100%;
  height: 100%;
  padding: 7px;
  border: 1px solid transparent;
  border-radius: 9px;
  transition:
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    border-color var(--md-duration-short) var(--md-ease-emphasized);
}

.settings-import-diagram.is-grouped .import-shelf-group {
  border-color: color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  background: var(--md-surface);
}

.import-shelf-tag {
  display: inline-flex;
  align-items: center;
  width: 44px;
  height: 11px;
  padding-inline: 5px;
  border-radius: 999px;
  background: var(--md-secondary-container);
}

.import-shelf-tag i {
  display: block;
  width: 100%;
  height: 2.5px;
  border-radius: 999px;
  background: var(--md-primary);
}

.import-shelf-books {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 6px;
  flex: 1;
  min-height: 0;
  align-items: end;
}

.import-book {
  display: block;
  width: 100%;
  aspect-ratio: 3 / 4;
  max-height: 100%;
  border-radius: 4px 5px 5px 4px;
  border-left: 2px solid color-mix(in oklab, var(--md-outline) 28%, transparent);
}

.import-book.is-a {
  background: var(--md-primary-container);
  border-left-color: color-mix(in oklab, var(--md-primary) 52%, transparent);
}

.import-book.is-b {
  background: var(--md-secondary-container);
  border-left-color: color-mix(in oklab, var(--md-secondary) 44%, transparent);
}

.import-book.is-c {
  background: var(--md-tertiary-container);
  border-left-color: color-mix(in oklab, var(--md-tertiary) 44%, transparent);
}

.settings-import-hero > h2 {
  margin: 22px 0 8px;
  font-size: 22px;
  font-weight: 650;
}

.settings-import-hero > p {
  margin: 0;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

@media (hover: hover) and (pointer: fine) {
  button.settings-list-row:not([role="switch"]):hover {
    background: color-mix(in oklab, var(--md-primary) 4%, transparent);
  }
}

@container settings (max-width: 699px) {
  .settings-detail-scroll {
    --settings-detail-topbar-height: calc(92px + var(--settings-detail-top-inset, 0px));
  }

  .has-detail .settings-topbar-inner {
    min-height: 92px;
    padding: 18px 16px;
    gap: 15px;
  }

  .settings-back-button {
    width: 46px;
    height: 46px;
  }

  .settings-back-button .md3-icon {
    width: 25px;
    height: 25px;
    font-size: 25px;
  }


  .settings-detail {
    --settings-detail-group-gap: 20px;
    --settings-detail-hero-radius: 20px;
    --settings-detail-card-radius: 18px;
    --settings-detail-hero-padding: 20px 18px;
    --settings-detail-card-padding-x: 16px;
    --settings-detail-row-padding-x: 16px;
    padding: 8px 16px calc(24px + env(safe-area-inset-bottom));
  }

  .settings-hero-copy h2 {
    font-size: 20px;
  }

  .settings-surface-hero {
    gap: 28px;
    min-height: 268px;
  }

  .settings-reading-hero {
    gap: 22px;
  }

  .reading-preview-frame {
    width: 168px;
    height: 128px;
    padding: 10px 10px 16px;
  }

  .settings-reading-hero .settings-hero-copy {
    max-width: 170px;
  }

  .settings-reading-hero .settings-hero-copy h2 {
    font-size: 19px;
  }

  .settings-row-value {
    font-size: 12px;
  }

  .settings-storage-hero .storage-legend {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .settings-import-diagram {
    gap: 10px;
  }

  .import-pane {
    width: 112px;
    height: 82px;
    padding: 8px;
  }

  .import-connector {
    width: 24px;
    height: 24px;
  }

  .settings-import-hero > h2 {
    font-size: 20px;
  }
}

.settings-color-name {
  margin-left: auto;
  font-size: 12px;
  font-weight: 500;
}

.settings-color-strip {
  container: theme-palette / inline-size;
  padding: 9px 16px;
  border-radius: var(--settings-detail-card-radius);
}

@container settings (max-width: 599px) {
  .settings-color-strip {
    padding: 10px 12px;
  }

  .settings-surface-hero {
    flex-direction: column;
    gap: 18px;
    min-height: 0;
    text-align: center;
  }

  .settings-surface-hero .settings-hero-copy {
    max-width: none;
  }

  .settings-surface-hero .settings-hero-copy h2 {
    margin-top: 14px;
  }
}
</style>
