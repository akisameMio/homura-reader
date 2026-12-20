<template>
  <Teleport to="body">
    <section
      v-if="book"
      ref="layerEl"
      class="book-detail-layer"
      :data-book-id="book.id"
      :class="{
        'is-preparing': preparing,
        'is-settled': settled,
        'is-over-reader': readerOverlay,
        'is-reader-leaving': readerOverlayLeaving
      }"
      :inert="blocked || returning || readerOverlayLeaving || !!pendingShelfDialog"
      aria-labelledby="book-detail-title"
    >
      <div ref="scrimEl" class="book-detail-scrim" aria-hidden="true"></div>
      <div ref="clipFrameEl" class="book-detail-clip-frame">
        <div ref="clipEl" class="book-detail-clip">
          <div ref="surfaceEl" class="book-detail-surface" aria-hidden="true"></div>
          <div ref="pageEl" class="book-detail-page" data-app-scroll @pointerdown="onPagePointerDown">
          <input
            ref="coverInput"
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.gif,.avif,.bmp"
            class="hidden"
            :aria-label="t('选择自定义封面图片')"
            @change="onCoverSelected"
          />

          <div class="book-detail-masthead">
            <div class="book-detail-backdrop" aria-hidden="true">
              <template v-if="coverUrl">
                <img :src="coverUrl" class="book-detail-wash" alt="" />
                <div class="book-detail-wash-scrim"></div>
              </template>
              <!-- 无封面时使用 M3 Expressive 形状库几何装饰 -->
              <M3Shape v-else name="cookie-9" tone="inherit" class="book-detail-expressive-shape" />
            </div>

            <header class="book-detail-header">
              <button
                ref="backEl"
                class="book-detail-back"
                type="button"
                :aria-label="t('返回书架')"
                @click="onBackButtonClick"
              >
                <MdIcon name="arrow_back" :size="20" />
                <span>{{ t('返回书架') }}</span>
              </button>
            </header>

            <div class="book-detail-hero">
              <div class="book-detail-cover-wrap">
                <div ref="heroCoverEl" class="book-detail-cover">
                  <img v-if="coverUrl" :src="coverUrl" alt="" draggable="false" />
                  <span v-else aria-hidden="true" :style="coverFontStyleFor(book.id)">{{ book.title }}</span>
                </div>
                <button
                  v-if="canEditCover"
                  class="book-detail-cover-edit"
                  type="button"
                  :disabled="busy"
                  :aria-label="t('更换封面')"
                  :title="t('更换封面')"
                  @click="openCoverEditor"
                >
                  <MdIcon name="edit" :size="16" />
                </button>
              </div>

              <div class="book-detail-identity">
                <div class="book-detail-heading">
                  <div class="book-detail-eyebrow">
                    <span class="book-detail-source-pill">
                      <MdIcon :name="book.remote ? 'cloud' : 'auto_stories'" :size="14" />
                      <span>{{ t(book.remote ? '云端卷' : '本地卷') }}</span>
                    </span>
                    <template v-for="(item, index) in metaItems" :key="index">
                      <span class="book-detail-dot" aria-hidden="true">·</span>
                      <span class="book-detail-meta-item">{{ item }}</span>
                    </template>
                  </div>

                  <h1 id="book-detail-title" class="book-detail-title">{{ book.title }}</h1>
                  <p v-if="book.author" class="book-detail-author">{{ book.author }}</p>
                </div>

                <div class="book-detail-actions">
                  <button class="md-filled-button book-detail-read" type="button" :disabled="busy" @click="readBook">
                    <span class="book-detail-read-label">
                      <MdIcon name="play_arrow" :filled="true" :size="20" />
                      <span>{{ t(hasReadingPosition ? '继续阅读' : '开始阅读') }}</span>
                    </span>
                    <span v-if="readingLocation" class="book-detail-position">{{ readingLocation }}</span>
                  </button>

                  <div class="book-detail-secondary-group">
                    <button
                      class="book-detail-icon-btn book-detail-fav-btn"
                      :class="{ 'is-active': !!book.favorite }"
                      type="button"
                      :aria-label="t(book.favorite ? '取消收藏' : '收藏本书')"
                      :title="t(book.favorite ? '取消收藏' : '收藏本书')"
                      :aria-pressed="!!book.favorite"
                      @click="toggleFavorite"
                    >
                      <MdIcon name="star" :filled="!!book.favorite" :size="20" class="book-detail-fav-icon" />
                    </button>

                    <button
                      class="book-detail-tonal-btn"
                      type="button"
                      :disabled="busy"
                      :title="t('移动到书库')"
                      @click="moveBook"
                    >
                      <MdIcon name="folder_open" :size="18" />
                      <span>{{ t('移动到书库') }}</span>
                    </button>

                    <div ref="moreMenuWrapEl" class="book-detail-more-wrap">
                      <button
                        ref="moreBtnEl"
                        class="book-detail-icon-btn"
                        :class="{ 'is-open': moreMenuOpen }"
                        type="button"
                        :disabled="busy"
                        :aria-label="t('更多操作')"
                        :title="t('更多操作')"
                        aria-haspopup="menu"
                        :aria-expanded="moreMenuOpen"
                        @click="moreMenuOpen = !moreMenuOpen"
                      >
                        <MdIcon name="more_horiz" :size="20" />
                      </button>

                      <Transition name="book-detail-menu">
                        <div v-if="moreMenuOpen && !isCompact" class="book-detail-menu" role="menu">
                          <button
                            class="book-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuEditInfo"
                          >
                            <MdIcon name="edit" :size="18" />
                            <span class="book-detail-menu-label">{{ t('编辑书目信息') }}</span>
                          </button>
                          <button
                            v-if="canEditCover"
                            class="book-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuPickCover"
                          >
                            <MdIcon name="upload_file" :size="18" />
                            <span class="book-detail-menu-label">{{ t('更换封面') }}</span>
                          </button>
                          <button
                            v-if="canEditCover && hasCustomCover"
                            class="book-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuRestoreCover"
                          >
                            <MdIcon name="undo" :size="18" />
                            <span class="book-detail-menu-label">{{ t('恢复原封面') }}</span>
                          </button>
                          <button
                            v-if="canManageStorage"
                            class="book-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy || storageBlocked"
                            @click="onMenuManageStorage"
                          >
                            <MdIcon name="database" :size="18" />
                            <span class="book-detail-menu-label">{{ t('管理存储') }}</span>
                            <span v-if="storageLabel" class="book-detail-menu-hint">{{ storageLabel }}</span>
                          </button>
                          <div v-if="hasStartedReading" class="book-detail-menu-divider" role="separator"></div>
                          <button
                            v-if="hasStartedReading"
                            class="book-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuResetProgress"
                          >
                            <MdIcon name="history" :size="18" />
                            <span class="book-detail-menu-label">{{ t('重置阅读进度') }}</span>
                          </button>
                          <div class="book-detail-menu-divider" role="separator"></div>
                          <button
                            class="book-detail-menu-item is-danger"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuDeleteBook"
                          >
                            <MdIcon name="delete" :size="18" />
                            <span class="book-detail-menu-label">{{ t('从书架删除') }}</span>
                          </button>
                        </div>
                      </Transition>
                    </div>
                  </div>
                </div>

                <p v-if="actionError" class="book-detail-error" role="alert">{{ actionError }}</p>
              </div>
            </div>
          </div>

          <div class="book-detail-body">
            <section class="book-detail-section" aria-labelledby="book-progress-title">
              <div class="book-detail-section-head">
                <h2 id="book-progress-title">{{ t('阅读进度') }}</h2>
                <span v-if="progressPercent !== null" class="book-detail-percent">{{ progressPercent }}%</span>
              </div>

              <template v-if="hasStartedReading">
                <!-- M3 Expressive 线性进度条：带分段间隙与末端停驻点 -->
                <div
                  v-if="progressPercent !== null"
                  class="book-detail-m3-progress"
                  role="progressbar"
                  :aria-valuenow="progressPercent"
                  aria-valuemin="0"
                  aria-valuemax="100"
                >
                  <div
                    v-if="progressPercent > 0"
                    class="book-detail-m3-progress-active"
                    :style="{ flexGrow: progressPercent }"
                  ></div>
                  <div
                    v-if="progressPercent < 100"
                    class="book-detail-m3-progress-track"
                    :style="{ flexGrow: 100 - progressPercent }"
                  >
                    <span class="book-detail-m3-progress-stop" aria-hidden="true"></span>
                  </div>
                </div>

                <dl class="book-detail-metrics">
                  <div v-if="currentPage !== null" class="book-detail-metric-chip is-primary">
                    <div class="book-detail-metric-top">
                      <dt>{{ t('当前页') }}</dt>
                      <M3Shape name="cookie-4" tone="inherit" icon="auto_stories" :icon-size="16" class="book-detail-metric-badge" />
                    </div>
                    <dd>{{ t('第 {0} 页', { 0: currentPage }) }}</dd>
                  </div>
                  <div v-if="totalPages !== null" class="book-detail-metric-chip is-secondary">
                    <div class="book-detail-metric-top">
                      <dt>{{ t('总页数') }}</dt>
                      <M3Shape name="clover-4" tone="inherit" icon="article" :icon-size="16" class="book-detail-metric-badge" />
                    </div>
                    <dd>{{ t('{0} 页', { 0: totalPages }) }}</dd>
                  </div>
                  <div class="book-detail-metric-chip is-tertiary">
                    <div class="book-detail-metric-top">
                      <dt>{{ t('阅读时长') }}</dt>
                      <M3Shape name="sunny" tone="inherit" icon="history" :icon-size="16" class="book-detail-metric-badge" />
                    </div>
                    <dd>{{ readingDuration }}</dd>
                  </div>
                </dl>
              </template>

              <dl v-else class="book-detail-metrics">
                <div class="book-detail-metric-chip is-secondary">
                  <div class="book-detail-metric-top">
                    <dt>{{ t('阅读进度') }}</dt>
                    <M3Shape name="cookie-4" tone="inherit" icon="auto_stories" :icon-size="16" class="book-detail-metric-badge" />
                  </div>
                  <dd>{{ t('尚未开始阅读') }}</dd>
                </div>
                <div v-if="totalPages !== null" class="book-detail-metric-chip is-tertiary">
                  <div class="book-detail-metric-top">
                    <dt>{{ t('总页数') }}</dt>
                    <M3Shape name="clover-4" tone="inherit" icon="article" :icon-size="16" class="book-detail-metric-badge" />
                  </div>
                  <dd>{{ t('{0} 页', { 0: totalPages }) }}</dd>
                </div>
              </dl>

              <!-- 时间线与按书记忆排版速览 -->
              <div v-if="timelineItems.length || savedLayoutChips.length" class="book-detail-submeta">
                <div v-if="timelineItems.length" class="book-detail-timeline">
                  <template v-for="(item, index) in timelineItems" :key="item.label">
                    <span v-if="index > 0" class="book-detail-dot" aria-hidden="true">·</span>
                    <span class="book-detail-timeline-item">
                      <span>{{ item.label }}</span>
                      <strong>{{ item.value }}</strong>
                    </span>
                  </template>
                </div>

                <div v-if="savedLayoutChips.length" class="book-detail-layout-pills">
                  <span class="book-detail-layout-label">{{ t('本书排版') }}</span>
                  <span v-for="chip in savedLayoutChips" :key="chip" class="book-detail-layout-chip">{{ chip }}</span>
                </div>
              </div>
            </section>

            <!-- EPUB 作品简介（可折叠/展开） -->
            <section
              v-if="epubPreview?.synopsis"
              class="book-detail-section book-detail-synopsis-section"
              aria-labelledby="book-synopsis-title"
            >
              <div class="book-detail-section-head">
                <h2 id="book-synopsis-title">{{ t('作品简介') }}</h2>
              </div>
              <div class="book-detail-synopsis-card">
                <div
                  ref="synopsisBodyEl"
                  class="book-detail-synopsis-body"
                  :class="{ 'is-collapsed': synopsisCollapsible && !synopsisExpanded }"
                  @transitionend="onSynopsisTransitionEnd"
                >
                  <p ref="synopsisTextEl" class="book-detail-synopsis-text">{{ epubPreview.synopsis }}</p>
                </div>
                <button
                  v-if="synopsisCollapsible"
                  class="book-detail-expand-btn"
                  type="button"
                  :aria-expanded="synopsisExpanded"
                  @click="toggleSynopsis"
                >
                  <span class="book-detail-expand-label">
                    <span
                      class="book-detail-expand-label-text is-expand"
                      :class="{ 'is-active': !synopsisExpanded }"
                      :aria-hidden="synopsisExpanded"
                    >{{ t('展开全部') }}</span>
                    <span
                      class="book-detail-expand-label-text is-collapse"
                      :class="{ 'is-active': synopsisExpanded }"
                      :aria-hidden="!synopsisExpanded"
                    >{{ t('收起') }}</span>
                  </span>
                  <MdIcon name="expand_more" :size="18" class="book-detail-expand-icon" :class="{ 'is-rotated': synopsisExpanded }" />
                </button>
              </div>
            </section>

            <!-- EPUB 章节目录预览（树状结构，点击直接跳转阅读） -->
            <section
              v-if="epubPreview?.toc.length"
              class="book-detail-section book-detail-toc-section"
              aria-labelledby="book-toc-title"
            >
              <div class="book-detail-section-head">
                <h2 id="book-toc-title">{{ t('章节目录') }}</h2>
                <span class="book-detail-count-pill">{{ t('{0} 章', { 0: epubPreview.toc.length }) }}</span>
              </div>
              <div class="book-detail-toc-card">
                <div class="book-detail-toc-list">
                  <TocTreeList
                    :visible-rows="detailTocRows"
                    :total-count="detailTocRows.length"
                    :label="t('章节目录')"
                    :disabled="busy"
                    density="detail"
                    show-trailing-arrow
                    @select="onDetailTocSelect"
                    @toggle="toggleDetailTocNode"
                  />
                </div>
              </div>
            </section>

            <!-- 同书库分卷横向书架条 -->
            <section
              v-if="currentCollection && siblingBooks.length > 1"
              class="book-detail-section book-detail-siblings-section"
              aria-labelledby="book-siblings-title"
            >
              <div class="book-detail-section-head">
                <h2 id="book-siblings-title">{{ currentCollection.title || t('同书库分卷') }}</h2>
                <span class="book-detail-count-pill">{{ t('{0} 本', { 0: siblingBooks.length }) }}</span>
              </div>

              <div class="book-detail-siblings-strip">
                <button
                  v-for="item in siblingBooks"
                  :key="item.id"
                  class="book-detail-sibling-card"
                  :class="{ 'is-current': item.id === book.id }"
                  type="button"
                  :aria-current="item.id === book.id ? 'page' : undefined"
                  @click="switchToBook(item)"
                >
                  <div class="book-detail-sibling-cover">
                    <img v-if="shelf.coverFor(item)" :src="shelf.coverFor(item)!" alt="" draggable="false" />
                    <span v-else aria-hidden="true" :style="coverFontStyleFor(item.id)">{{ item.title }}</span>
                    <span v-if="item.id === book.id" class="book-detail-sibling-current-tag">{{ t('当前卷') }}</span>
                    <div
                      v-else-if="shelf.progressInfoFor(item.id)"
                      class="book-detail-sibling-progress"
                      aria-hidden="true"
                    >
                      <span :style="{ width: `${shelf.progressInfoFor(item.id)?.percent ?? 0}%` }"></span>
                    </div>
                  </div>
                  <span class="book-detail-sibling-title">{{ item.title }}</span>
                </button>
              </div>
            </section>
          </div>
        </div>
        <DesktopScrollbar :target="pageEl" :disabled="!settled || returning || readerOverlayLeaving" />
        </div>
      </div>
    </section>
  </Teleport>

  <!-- 移动端/安卓：更多操作走底部抽屉，单手触控更顺手 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="moreMenuOpen && !!book"
    panel-id="mobile-book-detail-more"
    :title="t('更多操作')"
    title-id="mobile-book-detail-more-title"
    @close="moreMenuOpen = false"
    @cancel="moreMenuOpen = false"
  >
    <div class="md-mobile-sheet-card">
      <button class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuEditInfo">
        <span class="md-mobile-sheet-icon"><MdIcon name="edit" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('编辑书目信息') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button v-if="canEditCover" class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuPickCover">
        <span class="md-mobile-sheet-icon"><MdIcon name="upload_file" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('更换封面') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button v-if="canEditCover && hasCustomCover" class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuRestoreCover">
        <span class="md-mobile-sheet-icon"><MdIcon name="undo" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('恢复原封面') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button v-if="canManageStorage" class="md-mobile-sheet-row" type="button" :disabled="busy || storageBlocked" @click="onMenuManageStorage">
        <span class="md-mobile-sheet-icon"><MdIcon name="database" :size="22" /></span>
        <span class="md-mobile-sheet-copy">
          <b>{{ t('管理存储') }}</b>
          <small v-if="storageLabel">{{ storageLabel }}</small>
        </span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
    </div>
    <div class="md-mobile-sheet-card">
      <button v-if="hasStartedReading" class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuResetProgress">
        <span class="md-mobile-sheet-icon"><MdIcon name="history" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('重置阅读进度') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button class="md-mobile-sheet-row is-danger" type="button" :disabled="busy" @click="onMenuDeleteBook">
        <span class="md-mobile-sheet-icon is-danger"><MdIcon name="delete" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('从书架删除') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
    </div>
    <template #footer>
      <button type="button" class="md-text-button" @click="moreMenuOpen = false">{{ t('取消') }}</button>
    </template>
  </MobileBottomSheet>

  <!-- 移动端/安卓：编辑书目信息走软键盘锚定的底部抽屉 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="editingInfo"
    panel-id="mobile-book-detail-edit"
    :title="t('编辑书目信息')"
    title-id="mobile-book-detail-edit-title"
    keyboard-anchored
    :backdrop-dismissible="false"
    @close="cancelEditInfo"
    @cancel="cancelEditInfo"
    @opened="focusEditTitle"
  >
    <form class="book-detail-edit-form" @submit.prevent="saveBookInfo">
      <div class="md-mobile-sheet-card is-padded">
        <div class="md-mobile-sheet-field-head">
          <label for="mobile-book-detail-edit-title" class="md-mobile-sheet-field-label">{{ t('书名') }}</label>
          <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ editTitle.length }} / 200</span>
        </div>
        <input
          id="mobile-book-detail-edit-title"
          ref="editTitleEl"
          v-model="editTitle"
          class="md-mobile-sheet-field"
          type="text"
          maxlength="200"
          autocomplete="off"
          :placeholder="t('输入书名')"
          :disabled="busy"
        />
      </div>
      <div class="md-mobile-sheet-card is-padded">
        <div class="md-mobile-sheet-field-head">
          <label for="mobile-book-detail-edit-author" class="md-mobile-sheet-field-label">{{ t('作者') }}</label>
          <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ editAuthor.length }} / 120</span>
        </div>
        <input
          id="mobile-book-detail-edit-author"
          v-model="editAuthor"
          class="md-mobile-sheet-field"
          type="text"
          maxlength="120"
          autocomplete="off"
          :placeholder="t('输入作者（可选）')"
          :disabled="busy"
        />
      </div>
      <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
    </form>
    <template #footer>
      <button type="button" class="md-filled-button" :disabled="busy || !editTitle.trim()" @click="saveBookInfo">
        <MdIcon name="check" :size="20" />{{ t('保存') }}
      </button>
      <button type="button" class="md-text-button" :disabled="busy" @click="cancelEditInfo">{{ t('取消') }}</button>
    </template>
  </MobileBottomSheet>

  <!-- 桌面端：编辑书目信息走 Material 3 Expressive 系统弹窗 -->
  <SystemDialog
    v-else
    :open="editingInfo"
    :title="t('编辑书目信息')"
    icon="edit"
    shape="cookie-7"
    :cancel-label="t('取消')"
    :close-disabled="busy"
    :primary-action="{ label: t('保存'), icon: 'check', variant: 'primary', disabled: busy || !editTitle.trim() }"
    @close="cancelEditInfo"
    @cancel="cancelEditInfo"
    @primary="saveBookInfo"
  >
    <form class="book-detail-edit-form" @submit.prevent="saveBookInfo">
      <div class="md-mobile-sheet-card is-padded">
        <div class="md-mobile-sheet-field-head">
          <label for="book-detail-edit-title" class="md-mobile-sheet-field-label">{{ t('书名') }}</label>
          <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ editTitle.length }} / 200</span>
        </div>
        <input
          id="book-detail-edit-title"
          ref="editTitleEl"
          v-model="editTitle"
          class="md-mobile-sheet-field"
          type="text"
          maxlength="200"
          autofocus
          autocomplete="off"
          :placeholder="t('输入书名')"
          :disabled="busy"
        />
      </div>
      <div class="md-mobile-sheet-card is-padded">
        <div class="md-mobile-sheet-field-head">
          <label for="book-detail-edit-author" class="md-mobile-sheet-field-label">{{ t('作者') }}</label>
          <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ editAuthor.length }} / 120</span>
        </div>
        <input
          id="book-detail-edit-author"
          v-model="editAuthor"
          class="md-mobile-sheet-field"
          type="text"
          maxlength="120"
          autocomplete="off"
          :placeholder="t('输入作者（可选）')"
          :disabled="busy"
        />
      </div>
      <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
    </form>
  </SystemDialog>

  <!-- 移动端/安卓：更换封面走底部抽屉 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="editingCover && !!book"
    panel-id="mobile-book-detail-cover"
    :title="t('更换封面')"
    title-id="mobile-book-detail-cover-title"
    :busy="busy"
    auto-height
    @close="closeCoverEditor"
    @cancel="closeCoverEditor"
  >
    <div class="md-mobile-sheet-card book-detail-cover-sheet-card">
      <button
        type="button"
        class="book-detail-cover-stage"
        :disabled="busy"
        :aria-label="t('选择自定义封面图片')"
        @click="pickCover"
      >
        <div class="book-detail-cover-preview">
          <img v-if="coverUrl" :src="coverUrl" :alt="t('当前书本封面')" draggable="false" />
          <div v-else class="book-detail-cover-placeholder" aria-hidden="true">
            <MdIcon name="auto_stories" :size="30" />
            <span :style="coverFontStyleFor(book?.id)">{{ book?.title }}</span>
          </div>
        </div>
      </button>
      <p class="book-detail-cover-book-title" :title="book?.title">{{ book?.title }}</p>
      <p class="book-detail-cover-note">{{ t('仅保存在本机') }} · {{ t('更换封面不会修改原书文件。') }}</p>
      <p v-if="book?.id.startsWith('demo_')" class="book-detail-cover-note">{{ t('示例书封面仅在本次打开期间保留。') }}</p>
      <p v-if="coverError" role="alert" class="book-detail-cover-error">{{ coverError }}</p>
    </div>
    <template #footer>
      <button type="button" class="md-filled-button" :disabled="busy" @click="pickCover">
        <MdIcon name="upload_file" :size="20" />{{ busy ? t('正在保存…') : t('选择封面图片') }}
      </button>
      <button v-if="hasCustomCover" type="button" class="md-tonal-button" :disabled="busy" @click="restoreCoverFromEditor">
        <MdIcon name="undo" :size="20" />{{ t('恢复原封面') }}
      </button>
      <button type="button" class="md-text-button" :disabled="busy" @click="closeCoverEditor">{{ t('取消') }}</button>
    </template>
  </MobileBottomSheet>

  <!-- 桌面端：更换封面走 Material 3 Expressive 系统弹窗 -->
  <SystemDialog
    v-else
    :open="editingCover && !!book"
    :title="t('更换封面')"
    :subtitle="book?.title || ''"
    icon="upload_file"
    shape="clover-4"
    :cancel-label="t('关闭')"
    :close-disabled="busy"
    :busy="busy"
    :primary-action="{ label: busy ? t('正在保存…') : t('选择封面图片'), icon: 'upload_file', variant: 'primary', disabled: busy }"
    @close="closeCoverEditor"
    @cancel="closeCoverEditor"
    @primary="pickCover"
  >
    <div
      class="md-mobile-sheet-card book-detail-cover-dialog-card"
      :class="{ 'is-dragging': coverDragActive }"
      @dragover.prevent.stop="onCoverDragOver"
      @dragleave.stop="onCoverDragLeave"
      @drop.prevent.stop="onCoverDrop"
    >
      <button
        type="button"
        class="book-detail-cover-stage"
        :disabled="busy"
        :aria-label="t('选择自定义封面图片')"
        @click="pickCover"
      >
        <div class="book-detail-cover-preview">
          <img v-if="coverUrl" :src="coverUrl" :alt="t('当前书本封面')" draggable="false" />
          <div v-else class="book-detail-cover-placeholder" aria-hidden="true">
            <MdIcon name="auto_stories" :size="30" />
            <span :style="coverFontStyleFor(book?.id)">{{ book?.title }}</span>
          </div>
        </div>
      </button>
      <p class="book-detail-cover-note">{{ t('仅保存在本机') }} · {{ t('更换封面不会修改原书文件。') }}</p>
      <p v-if="book?.id.startsWith('demo_')" class="book-detail-cover-note">{{ t('示例书封面仅在本次打开期间保留。') }}</p>
      <p v-if="coverError" role="alert" class="book-detail-cover-error">{{ coverError }}</p>
    </div>
    <template v-if="hasCustomCover" #footer-start>
      <button type="button" class="md-surface-text-button" :disabled="busy" @click="restoreCoverFromEditor">
        <MdIcon name="undo" :size="18" />{{ t('恢复原封面') }}
      </button>
    </template>
  </SystemDialog>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type PropType } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useShelfDialogs, type ShelfMoveOption } from '../composables/useShelfDialogs.ts';
import { useViewport } from '../composables/useViewport.ts';
import { scalePredictiveBackProgress } from '../composables/useSettingsTransition.ts';
import {
  DETAIL_CLOSE_DURATION,
  DETAIL_CLOSE_EASE,
  DETAIL_COVER_SHADOW_ANDROID,
  DETAIL_COVER_SHADOW_DESKTOP,
  DETAIL_OPEN_DURATION,
  DETAIL_OPEN_EASE,
  createDetailFallbackTransition,
  createDetailTransition,
  isCompactDetailAnchor,
  isHeroCoverVisible,
  measureDetailAnchor,
  resolveDetailBackLayer,
  type DetailTransitionController
} from '../composables/useDetailTransition.ts';
import type { NativeBackEvent } from '../composables/useAndroidBackExit.ts';
import { compareBookTitles } from '../services/bookTitles.ts';
import { hasCustomBookCover, requestBookCover, retainBookCover } from '../services/bookCover.ts';
import { collectionPath } from '../services/collections.ts';
import { canUseNativeImport } from '../services/nativeImport.ts';
import { formatBytes, isAndroid } from '../services/platform.ts';
import { resolveBookCoverFontStack, resolveFontLabel } from '../services/readerLayout.ts';
import { playSharedCoverFlight } from '../services/readerTransition.ts';
import { HomuraStore } from '../services/storage.ts';
import { resolveBookFormat } from '../services/utils.ts';
import {
  getCachedEpubDetailPreview,
  loadEpubDetailPreview,
  type EpubDetailPreview,
  type EpubTocPreviewItem
} from '../services/epubDetailPreview.ts';
import type { Book, BookMetadata, BookSource } from '../types.ts';
import {
  buildTocTree,
  computeDefaultCollapsedIds,
  flattenVisibleTocRows,
  type TocVisibleRow
} from '../services/tocTree.ts';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';
import DesktopScrollbar from './DesktopScrollbar.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import TocTreeList from './TocTreeList.vue';

const props = defineProps({
  blocked: Boolean,
  storageBlocked: Boolean,
  manageStorageAction: { type: Function as PropType<(id: string) => Promise<string | undefined>>, required: true }
});
const emit = defineEmits<{
  'detail-change': [open: boolean];
  'close-reader-detail': [];
  'resume-reader': [id: string, cover: HTMLElement | null];
  'back-to-shelf': [];
  'deleted-book': [id: string];
  read: [id: string, cover: HTMLElement | null, options?: { targetSourcePath?: string; targetFragment?: string }];
}>();
const { t, locale } = useI18n();
const shelf = useShelfStore();
const settings = useSettingsStore();
const { pendingShelfDialog, askShelfDialog } = useShelfDialogs();

function coverFontStyleFor(bookId: string | undefined) {
  return {
    fontFamily: resolveBookCoverFontStack(bookId ? shelf.progressMap[bookId] : undefined, settings.readerDefaults)
  };
}
const { isCompact } = useViewport();

const entry = shallowRef<Book | null>(null);
const preparing = ref(false);
const settled = ref(false);
const returning = ref(false);
const book = computed(() => entry.value && (shelf.library.find(item => item.id === entry.value?.id) ?? entry.value));
const heldCover = shallowRef<string | null>(null);
const coverUrl = computed(() => heldCover.value || shelf.coverFor(book.value));
const hasCustomCover = computed(() => !!book.value && hasCustomBookCover(book.value));
const canEditCover = computed(() => !!book.value && !(book.value.remote && !book.value.remoteShelf));
const record = computed(() => book.value ? shelf.progressMap[book.value.id] : undefined);
const format = computed(() => resolveBookFormat(book.value));
const isManga = computed(() => book.value?.type === 'manga' || format.value === 'pdf');
const totalPages = computed(() => {
  const savedTotal = record.value?.total;
  if (!record.value?.partialPagination && typeof savedTotal === 'number' && savedTotal > 0) return savedTotal;
  // 小说书目在分页前保存的是章节数。
  return isManga.value ? book.value?.pageCount || null : null;
});
const currentPage = computed(() => {
  let index = record.value?.index;
  const ratio = record.value?.ratio;
  if (typeof index !== 'number' && typeof ratio === 'number' && totalPages.value !== null) {
    index = Math.round(ratio * (totalPages.value - 1));
  }
  if (typeof index !== 'number' || !Number.isFinite(index) || index < 0) return null;
  return totalPages.value === null ? index + 1 : Math.min(index + 1, totalPages.value);
});
const hasReadingPosition = computed(() => currentPage.value !== null
  || typeof record.value?.ratio === 'number' || typeof record.value?.chapterIndex === 'number');
const readingDurationSeconds = computed(() => Math.max(0, Math.floor((record.value?.readingDurationMs ?? 0) / 1000)));
const hasStartedReading = computed(() => hasReadingPosition.value || readingDurationSeconds.value > 0);
const progressPercent = computed(() => {
  if (!hasReadingPosition.value) return null;
  if (typeof record.value?.ratio === 'number' && Number.isFinite(record.value.ratio)) {
    return Math.max(0, Math.min(100, Math.round(record.value.ratio * 100)));
  }
  if (currentPage.value !== null && totalPages.value !== null && totalPages.value > 0) {
    return Math.max(0, Math.min(100, Math.round((currentPage.value / totalPages.value) * 100)));
  }
  return null;
});
const readingLocation = computed(() => currentPage.value === null ? '' : totalPages.value === null
  ? t('第 {0} 页', { 0: currentPage.value })
  : t('第 {0} / {1} 页', { 0: currentPage.value, 1: totalPages.value }));
const readingDuration = computed(() => {
  const seconds = readingDurationSeconds.value;
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return t('{0} 小时 {1} 分', { 0: Math.floor(minutes / 60), 1: minutes % 60 });
  return minutes > 0 ? t('{0} 分钟', { 0: minutes }) : t('{0} 秒', { 0: seconds });
});
const currentCollection = computed(() => shelf.collections.find(item => book.value && item.bookIds.includes(book.value.id)));
const siblingBooks = computed(() => currentCollection.value ? shelf.booksInCollection(currentCollection.value.id) : []);

watch([siblingBooks, settled], ([list, isSettled]) => {
  if (!isSettled) return;
  for (const item of list) requestBookCover(item);
}, { immediate: true });

function formatDateStamp(timestamp: number | undefined) {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  try {
    return new Intl.DateTimeFormat(locale.value || undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toLocaleDateString();
  }
}

const timelineItems = computed(() => {
  const items: Array<{ label: string; value: string }> = [];
  const lastRead = formatDateStamp(record.value?.updatedAt ?? book.value?.lastReadAt);
  if (lastRead) items.push({ label: t('上次阅读'), value: lastRead });
  const added = formatDateStamp(book.value?.addedAt);
  if (added) items.push({ label: t('加入书架'), value: added });
  return items;
});

const savedLayoutChips = computed(() => {
  const rec = record.value as (Record<string, unknown> & { layout?: Record<string, unknown> }) | undefined;
  const layout = rec?.layout ?? rec;
  if (!layout) return [];
  const chips: string[] = [];
  if (!isManga.value && typeof layout.verticalText === 'boolean') {
    chips.push(t(layout.verticalText ? '竖排' : '横排'));
  }
  if (layout.direction === 'vertical') {
    chips.push(t('条漫'));
  } else if (layout.direction === 'rtl') {
    chips.push(t('从右到左'));
  } else if (layout.direction === 'ltr') {
    chips.push(t('从左到右'));
  }
  if (layout.direction !== 'vertical' && (layout.spread === 1 || layout.spread === 2)) {
    chips.push(t(layout.spread === 2 ? '双页' : '单页'));
  }
  if (!isManga.value && typeof layout.fontSize === 'number' && Number.isFinite(layout.fontSize)) {
    chips.push(`${Math.round(layout.fontSize)} px`);
  }
  if (!isManga.value && typeof layout.fontFamily === 'string' && layout.fontFamily) {
    const info = resolveFontLabel(layout.fontFamily);
    chips.push(info.translate ? t(info.text) : info.text);
  }
  return chips;
});

interface SourceMetaSummary {
  kind: BookSource['kind'];
  size: number | undefined;
  storageKind: 'reference' | 'local' | '';
}

function summarizeBookSource(src: BookSource | null | undefined): SourceMetaSummary | null {
  if (!src) return null;
  const storageKind = src.nativeReference || src.handle
    ? 'reference'
    : (src.blob || src.nativePath || src.opfsPath ? 'local' : '');
  return {
    kind: src.kind,
    size: typeof src.size === 'number' && Number.isFinite(src.size) && src.size >= 0 ? src.size : undefined,
    storageKind
  };
}

const sourceMetaCache = new Map<string, SourceMetaSummary | null>();
const source = shallowRef<BookSource | null>(null);
const sourceMeta = shallowRef<SourceMetaSummary | null>(null);
let sourceRequestToken = 0;

function loadBookSource(id: string) {
  const token = ++sourceRequestToken;
  void HomuraStore.getSource(id).then(result => {
    if (token !== sourceRequestToken || book.value?.id !== id) return;
    const resolved = (result as BookSource | null) ?? null;
    const summary = summarizeBookSource(resolved);
    sourceMetaCache.set(id, summary);
    source.value = resolved;
    sourceMeta.value = summary;
  }, () => {
    if (token !== sourceRequestToken || book.value?.id !== id) return;
    source.value = null;
    if (!sourceMetaCache.has(id)) sourceMeta.value = null;
  });
}

watch(() => book.value?.id, id => {
  sourceRequestToken++;
  source.value = null;
  if (!id) {
    sourceMeta.value = null;
    return;
  }
  sourceMeta.value = sourceMetaCache.get(id) ?? null;
  loadBookSource(id);
}, { immediate: true });

const SYNOPSIS_COLLAPSED_LINES = 4;
const epubPreview = shallowRef<EpubDetailPreview | null>(null);
const synopsisBodyEl = shallowRef<HTMLElement | null>(null);
const synopsisTextEl = shallowRef<HTMLElement | null>(null);
const synopsisExpanded = ref(false);
const synopsisMeasured = ref(false);
const synopsisOverflows = ref(false);
let synopsisTimer: number | undefined;

const synopsisCollapsible = computed(() => {
  if (synopsisMeasured.value) return synopsisOverflows.value;
  const text = epubPreview.value?.synopsis || '';
  return text.length > 180 || text.includes('\n\n');
});

function getSynopsisCollapsedHeight(textEl: HTMLElement) {
  const lineHeight = parseFloat(getComputedStyle(textEl).lineHeight) || 24.5;
  return Math.round(lineHeight * SYNOPSIS_COLLAPSED_LINES);
}

function finishSynopsisAnimation() {
  window.clearTimeout(synopsisTimer);
  synopsisTimer = undefined;
  const body = synopsisBodyEl.value;
  if (body) {
    body.style.height = '';
    body.style.transition = '';
  }
}

function measureSynopsisOverflow() {
  const text = synopsisTextEl.value;
  if (!text) {
    synopsisMeasured.value = false;
    synopsisOverflows.value = false;
    return;
  }
  const collapsedHeight = getSynopsisCollapsedHeight(text);
  synopsisOverflows.value = text.scrollHeight > collapsedHeight + 2;
  synopsisMeasured.value = true;
}

function toggleSynopsis() {
  const nextExpanded = !synopsisExpanded.value;
  const body = synopsisBodyEl.value;
  const text = synopsisTextEl.value;
  const reduceMotion = typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!body || !text || reduceMotion) {
    finishSynopsisAnimation();
    synopsisExpanded.value = nextExpanded;
    return;
  }

  const startHeight = body.getBoundingClientRect().height;
  const collapsedHeight = getSynopsisCollapsedHeight(text);
  const fullHeight = Math.ceil(text.scrollHeight);
  const endHeight = nextExpanded ? fullHeight : Math.min(collapsedHeight, fullHeight);

  if (Math.abs(endHeight - startHeight) < 1) {
    finishSynopsisAnimation();
    synopsisExpanded.value = nextExpanded;
    return;
  }

  window.clearTimeout(synopsisTimer);
  body.style.transition = 'none';
  body.style.height = `${startHeight}px`;
  void body.offsetHeight;

  synopsisExpanded.value = nextExpanded;
  const delta = Math.abs(endHeight - startHeight);
  const duration = Math.round(Math.min(420, Math.max(260, 220 + delta * 0.45)));
  body.style.transition = `height ${duration}ms var(--md-ease-emphasized)`;
  body.style.height = `${endHeight}px`;
  synopsisTimer = window.setTimeout(finishSynopsisAnimation, duration + 80);
}

function onSynopsisTransitionEnd(event: TransitionEvent) {
  if (event.target !== synopsisBodyEl.value || event.propertyName !== 'height') return;
  finishSynopsisAnimation();
}

watch([synopsisTextEl, () => epubPreview.value?.synopsis], ([text], _, onCleanup) => {
  if (!text) {
    synopsisMeasured.value = false;
    synopsisOverflows.value = false;
    return;
  }
  measureSynopsisOverflow();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(() => measureSynopsisOverflow());
  observer.observe(text);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });

watch([book, source, settled], ([item, currentSource, isSettled], _, onCleanup) => {
  let active = true;
  onCleanup(() => { active = false; });
  if (!item || format.value !== 'epub' || item.remote) {
    finishSynopsisAnimation();
    synopsisExpanded.value = false;
    synopsisMeasured.value = false;
    epubPreview.value = null;
    return;
  }
  const cached = getCachedEpubDetailPreview(item.id);
  if (cached) {
    if (epubPreview.value !== cached) {
      finishSynopsisAnimation();
      synopsisExpanded.value = false;
      synopsisMeasured.value = false;
      epubPreview.value = cached;
    }
    return;
  }
  if (!isSettled || !currentSource) {
    if (epubPreview.value !== null) {
      finishSynopsisAnimation();
      synopsisExpanded.value = false;
      synopsisMeasured.value = false;
      epubPreview.value = null;
    }
    return;
  }
  void loadEpubDetailPreview(item.id, currentSource).then(result => {
    if (active) {
      finishSynopsisAnimation();
      synopsisExpanded.value = false;
      synopsisMeasured.value = false;
      epubPreview.value = result;
    }
  }, () => {
    if (active) epubPreview.value = null;
  });
}, { immediate: true });

const detailTocRoots = computed(() => {
  const toc = epubPreview.value?.toc;
  if (!toc?.length) return [];
  return buildTocTree(toc.map((item, index) => ({
    id: `detail-toc-${index}`,
    title: item.title,
    depth: item.depth,
    disabled: !item.sourcePath,
    indexLabel: String(index + 1).padStart(2, '0'),
    payload: item
  })));
});

const detailTocCollapsedIds = shallowRef<Set<string>>(new Set());
watch(detailTocRoots, roots => {
  detailTocCollapsedIds.value = computeDefaultCollapsedIds(roots, { expandActivePath: false });
}, { immediate: true });

const detailTocRows = computed(() => flattenVisibleTocRows(detailTocRoots.value, detailTocCollapsedIds.value));

function toggleDetailTocNode(nodeId: string) {
  const next = new Set(detailTocCollapsedIds.value);
  if (next.has(nodeId)) next.delete(nodeId);
  else next.add(nodeId);
  detailTocCollapsedIds.value = next;
}

function onDetailTocSelect(row: TocVisibleRow<EpubTocPreviewItem>) {
  readChapter(row.payload);
}
const fileFormat = computed(() => format.value === 'markdown' ? 'MD'
  : format.value === 'images' ? t('图片文件夹')
    : format.value?.toUpperCase() || '');
const fileSize = computed(() => {
  const bytes = sourceMeta.value?.size ?? book.value?.size;
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0 ? formatBytes(bytes) : '';
});
const canManageStorage = computed(() => canUseNativeImport() && sourceMeta.value?.kind === 'file' && !book.value?.remote);
const storageLabel = computed(() => {
  if (sourceMeta.value?.storageKind === 'reference') return t('原位引用');
  return sourceMeta.value?.storageKind === 'local' ? t('本机副本') : '';
});
const metaItems = computed(() => {
  const items: string[] = [];
  if (fileFormat.value) items.push(fileFormat.value);
  if (fileSize.value) items.push(fileSize.value);
  if (currentCollection.value?.title) items.push(currentCollection.value.title);
  if (canManageStorage.value && storageLabel.value) items.push(storageLabel.value);
  return items;
});

const layerEl = shallowRef<HTMLElement | null>(null);
const scrimEl = shallowRef<HTMLElement | null>(null);
const clipFrameEl = shallowRef<HTMLElement | null>(null);
const clipEl = shallowRef<HTMLElement | null>(null);
const surfaceEl = shallowRef<HTMLElement | null>(null);
const pageEl = shallowRef<HTMLElement | null>(null);
const backEl = shallowRef<HTMLButtonElement | null>(null);
const heroCoverEl = shallowRef<HTMLElement | null>(null);
const moreMenuWrapEl = shallowRef<HTMLElement | null>(null);
const moreBtnEl = shallowRef<HTMLButtonElement | null>(null);
const coverInput = shallowRef<HTMLInputElement | null>(null);
const editTitleEl = shallowRef<HTMLInputElement | null>(null);

const readerOverlay = ref(false);
const readerOverlayLeaving = ref(false);
const busy = ref(false);
const favoriteBusy = ref(false);
const actionError = ref('');
const moreMenuOpen = ref(false);
const editingInfo = ref(false);
const editingCover = ref(false);
const coverError = ref('');
const coverDragActive = ref(false);
const editTitle = ref('');
const editAuthor = ref('');
let origin: HTMLElement | null = null;
let trigger: HTMLElement | null = null;
let readerOverlayWasOpen = false;
let readerOverlayTrigger: HTMLElement | null = null;
let readerOverlayTimer: number | undefined;
let motion: DetailTransitionController | null = null;
let coverFlight: ReturnType<typeof playSharedCoverFlight> = null;
let releaseFlightCover: (() => void) | undefined;
let openFrameId = 0;
let afterReturn: (() => void) | undefined;
let backRequested = false;
let backTimer: number | undefined;
let gestureStart: number | null = null;
let releaseHeldCover: (() => void) | undefined;

function cancelOpenFrame() {
  if (!openFrameId) return;
  window.cancelAnimationFrame(openFrameId);
  openFrameId = 0;
}

function holdCover() {
  if (!coverUrl.value || releaseHeldCover) return;
  heldCover.value = coverUrl.value;
  releaseHeldCover = retainBookCover(heldCover.value);
}

function clearHeldCover() {
  heldCover.value = null;
  releaseHeldCover?.();
  releaseHeldCover = undefined;
}

function readHistoryId(state: unknown = window.history.state) {
  return state && typeof state === 'object' && 'homuraBookDetail' in state && typeof state.homuraBookDetail === 'string'
    ? state.homuraBookDetail : null;
}

function measure() {
  return measureDetailAnchor(origin?.isConnected ? origin : null);
}

function stopCoverFlight() {
  cancelOpenFrame();
  coverFlight?.cancel();
  coverFlight = null;
  releaseFlightCover?.();
  releaseFlightCover = undefined;
}

function launchCoverFlight(
  direction: 'open' | 'close',
  targetRect?: DOMRect | null,
  options?: { paused?: boolean; startTime?: number; duration?: number }
) {
  stopCoverFlight();
  const layer = layerEl.value;
  const cardCover = origin?.isConnected ? origin : null;
  const detailCover = heroCoverEl.value;
  if (!layer || !cardCover || !detailCover) return;

  if (direction === 'open') {
    const fromRect = cardCover.getBoundingClientRect();
    const toRect = targetRect ?? detailCover.getBoundingClientRect();
    if (!fromRect.width || !fromRect.height || !toRect.width || !toRect.height) return;
    const flying = playSharedCoverFlight({
      source: cardCover,
      target: detailCover,
      layer,
      overlaySource: cardCover,
      overlayDirection: 'out',
      fromRect,
      toRect,
      duration: options?.duration ?? DETAIL_OPEN_DURATION,
      easing: DETAIL_OPEN_EASE,
      shadowBox: isAndroid ? DETAIL_COVER_SHADOW_ANDROID : DETAIL_COVER_SHADOW_DESKTOP,
      shadowOpacityFrom: 0,
      shadowOpacityTo: 1,
      placeholder: 'source',
      paused: options?.paused,
      startTime: options?.startTime
    });
    if (!flying) return;
    const img = detailCover.querySelector('img');
    releaseFlightCover = retainBookCover(img?.currentSrc || img?.src || coverUrl.value);
    coverFlight = flying;
    void flying.finished.finally(() => {
      if (coverFlight === flying) {
        coverFlight = null;
        releaseFlightCover?.();
        releaseFlightCover = undefined;
      }
    });
    return;
  }

  const fromRect = detailCover.getBoundingClientRect();
  const toRect = cardCover.getBoundingClientRect();
  const viewportHeight = Math.max(window.innerHeight, document.documentElement.clientHeight);
  if (fromRect.bottom <= 0 || fromRect.top >= viewportHeight || !toRect.width || !toRect.height) return;
  const compactTarget = isCompactDetailAnchor(cardCover);
  const coverlessCompact = compactTarget && !cardCover.querySelector('img');
  const flying = playSharedCoverFlight({
    source: detailCover,
    target: cardCover,
    layer,
    cloneElement: detailCover,
    overlaySource: cardCover,
    overlayDirection: 'in',
    fromRect,
    toRect,
    duration: options?.duration ?? DETAIL_CLOSE_DURATION,
    easing: DETAIL_CLOSE_EASE,
    shadowBox: isAndroid ? DETAIL_COVER_SHADOW_ANDROID : DETAIL_COVER_SHADOW_DESKTOP,
    shadowOpacityFrom: 1,
    shadowOpacityTo: 0,
    shadowFadeEnd: compactTarget ? 0.45 : undefined,
    placeholder: coverlessCompact ? undefined : 'target',
    fadeOutOnLand: coverlessCompact,
    paused: options?.paused,
    startTime: options?.startTime
  });
  if (!flying) return;
  const img = detailCover.querySelector('img');
  releaseFlightCover = retainBookCover(img?.currentSrc || img?.src || coverUrl.value);
  coverFlight = flying;
  void flying.finished.finally(() => {
    if (coverFlight === flying) {
      coverFlight = null;
      releaseFlightCover?.();
      releaseFlightCover = undefined;
    }
  });
}

function finishMotion() {
  cancelOpenFrame();
  const transition = motion;
  motion = null;
  const wasOpening = !!entry.value && !returning.value;
  gestureStart = null;
  preparing.value = false;
  settled.value = wasOpening;
  if (wasOpening && transition) {
    // 先让 Vue 落地可见态，再释放动画末帧，避免交接瞬间闪隐。
    void nextTick(() => {
      transition.destroy();
      if (!props.blocked && entry.value && !returning.value) backEl.value?.focus({ preventScroll: true });
    });
  } else {
    transition?.destroy();
  }
  if (!returning.value) return;

  stopCoverFlight();
  returning.value = false;
  window.clearTimeout(backTimer);
  backRequested = false;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  entry.value = null;
  clearHeldCover();
  source.value = null;
  origin = null;
  const focusTarget = trigger;
  trigger = null;
  emit('detail-change', false);
  const navigate = afterReturn;
  afterReturn = undefined;
  if (navigate) navigate();
  else if (focusTarget?.isConnected) void nextTick(() => focusTarget.focus({ preventScroll: true }));
}

function startMotion(progress: 0 | 1, anchor = measure(), opening = false) {
  if (motion || !clipEl.value || !surfaceEl.value || !pageEl.value) return motion;
  const nested = !!document.querySelector('.collection-detail-layer');
  const backLayer = isCompact.value ? null : resolveDetailBackLayer(origin?.isConnected ? origin : null, isAndroid, nested);
  if (opening) {
    if (!anchor) return null;
    motion = createDetailTransition({
      clip: clipEl.value,
      clipFrame: clipFrameEl.value,
      scrim: scrimEl.value,
      surface: surfaceEl.value,
      detail: pageEl.value,
      backLayer,
      anchor,
      initialProgress: progress,
      onInterrupted: finishMotion,
      opening: true,
      lowPower: isAndroid
    });
    return motion;
  }
  const activeOrigin = origin?.isConnected ? origin : null;
  const canMorphBack = !!anchor && isHeroCoverVisible(heroCoverEl.value);
  motion = canMorphBack
    ? createDetailTransition({
        clip: clipEl.value,
        clipFrame: clipFrameEl.value,
        scrim: scrimEl.value,
        surface: surfaceEl.value,
        detail: pageEl.value,
        backLayer,
        anchor,
        initialProgress: progress,
        onInterrupted: finishMotion,
        opening: false,
        compactAnchor: isCompactDetailAnchor(activeOrigin),
        lowPower: isAndroid
      })
    : createDetailFallbackTransition({
        clip: clipEl.value,
        scrim: scrimEl.value,
        backLayer,
        initialProgress: progress,
        onInterrupted: finishMotion,
        lowPower: isAndroid
      });
  return motion;
}

function enter(item: Book, animate: boolean) {
  cancelOpenFrame();
  const anchor = measure();
  preparing.value = animate && !!anchor;
  settled.value = !preparing.value;
  actionError.value = '';
  coverError.value = '';
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  entry.value = item;
  requestBookCover(item);
  emit('detail-change', true);
  void nextTick(() => {
    if (entry.value !== item || returning.value) return;
    // 在容器变换前先测量目标封面的最终落点，确保飞入精准对齐。
    const targetCoverRect = preparing.value ? heroCoverEl.value?.getBoundingClientRect() ?? null : null;
    const opening = preparing.value ? startMotion(1, anchor, true) : null;
    if (opening) {
      launchCoverFlight('open', targetCoverRect, { paused: true });
      preparing.value = false;
      // 等浏览器提交首帧布局与合成层后，再按同一时间轴同步拉起容器展开与封面飞行，避免首帧卡顿吞帧。
      openFrameId = window.requestAnimationFrame(() => {
        openFrameId = 0;
        if (entry.value !== item || returning.value || motion !== opening) return;
        const syncStart = typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined;
        opening.playTo(0, finishMotion, undefined, syncStart);
        coverFlight?.play(syncStart);
      });
    } else {
      preparing.value = false;
      settled.value = true;
      if (!props.blocked) backEl.value?.focus({ preventScroll: true });
    }
  });
}

function open(id: string, cover: HTMLElement | null, focusTarget: HTMLElement | null) {
  const item = shelf.library.find(candidate => candidate.id === id);
  if (entry.value || props.blocked || !item) return;
  origin = cover;
  trigger = focusTarget;
  try {
    window.history.pushState({ ...window.history.state, homuraBookDetail: id }, '');
  } catch (error) {
    console.warn('[HOMURA] 写入书本详情历史失败', error);
  }
  enter(item, true);
}

function openFromReader(id: string, focusTarget: HTMLElement | null) {
  const item = shelf.library.find(candidate => candidate.id === id);
  if (!item) return false;
  window.clearTimeout(readerOverlayTimer);
  readerOverlayTimer = undefined;
  readerOverlayLeaving.value = false;
  readerOverlayTrigger = focusTarget;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  actionError.value = '';
  coverError.value = '';
  stopCoverFlight();
  motion?.destroy();
  motion = null;
  preparing.value = false;
  returning.value = false;
  if (!readerOverlay.value) {
    readerOverlayWasOpen = !!entry.value;
  }
  if (entry.value?.id !== item.id) {
    clearHeldCover();
    entry.value = item;
  }
  settled.value = true;
  readerOverlay.value = true;
  requestBookCover(item);
  void nextTick(() => {
    if (!readerOverlay.value || readerOverlayLeaving.value) return;
    pageEl.value?.scrollTo({ top: 0, behavior: 'auto' });
    backEl.value?.focus({ preventScroll: true });
  });
  return true;
}

function finishReaderOverlayClose() {
  window.clearTimeout(readerOverlayTimer);
  readerOverlayTimer = undefined;
  const restoreFocus = readerOverlayTrigger;
  const wasOpen = readerOverlayWasOpen;
  readerOverlay.value = false;
  readerOverlayLeaving.value = false;
  readerOverlayWasOpen = false;
  readerOverlayTrigger = null;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  if (!wasOpen) {
    entry.value = null;
    clearHeldCover();
    source.value = null;
    origin = null;
  }
  emit('close-reader-detail');
  if (restoreFocus?.isConnected) {
    void nextTick(() => restoreFocus.focus({ preventScroll: true }));
  }
}

function closeFromReader(immediate = false) {
  if (!readerOverlay.value) return false;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  if (immediate) {
    finishReaderOverlayClose();
    return true;
  }
  // 非立即关闭（如 Esc / 系统返回）联动阅读器标准恢复开书动画，不再走旧淡出。
  emit('resume-reader', book.value?.id ?? '', heroCoverEl.value);
  return true;
}

function closeToShelfFromReader(targetOrigin?: HTMLElement | null) {
  if (!readerOverlay.value || busy.value || pendingShelfDialog.value) return false;
  const hadShelfDetail = readerOverlayWasOpen;
  const currentId = entry.value?.id;
  if (targetOrigin !== undefined) origin = targetOrigin;
  else if (origin && !origin.isConnected) origin = null;
  window.clearTimeout(readerOverlayTimer);
  readerOverlayTimer = undefined;
  readerOverlay.value = false;
  readerOverlayLeaving.value = false;
  readerOverlayWasOpen = false;
  readerOverlayTrigger = null;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  if (hadShelfDetail && currentId && readHistoryId() === currentId) {
    const state = { ...window.history.state };
    delete state.homuraBookDetail;
    try { window.history.replaceState(state, ''); } catch {}
  }
  emit('close-reader-detail');
  // 统一复用标准书本详情页关闭动画（容器弹簧回缩 + 共享封面飞回书架卡片）。
  closeToCover();
  return true;
}

function onBackButtonClick() {
  if (readerOverlay.value) {
    if (busy.value || pendingShelfDialog.value || readerOverlayLeaving.value) return;
    moreMenuOpen.value = false;
    editingInfo.value = false;
    editingCover.value = false;
    coverDragActive.value = false;
    emit('back-to-shelf');
    return;
  }
  dismissBack();
}

function switchToBook(item: BookMetadata) {
  if (!entry.value || item.id === book.value?.id || busy.value || returning.value) return;
  stopCoverFlight();
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  actionError.value = '';
  coverError.value = '';
  clearHeldCover();
  origin = null;
  entry.value = item;
  requestBookCover(item);
  if (!readerOverlay.value || readerOverlayWasOpen) {
    try {
      window.history.replaceState({ ...window.history.state, homuraBookDetail: item.id }, '');
    } catch (error) {
      console.warn('[HOMURA] 更新书本详情历史失败', error);
    }
  }
  pageEl.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

function closeToCover() {
  if (!entry.value || returning.value) return;
  cancelOpenFrame();
  const fromGesture = gestureStart !== null && !!motion;
  if (!fromGesture) {
    stopCoverFlight();
    if (motion) {
      motion.destroy();
      motion = null;
    }
  }
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  holdCover();
  returning.value = true;
  const closing = startMotion(0);
  if (closing) {
    const currentProgress = fromGesture ? closing.pause() : 0;
    const settleDuration = fromGesture
      ? Math.max(220, Math.round(Math.max(0, 1 - currentProgress) * DETAIL_CLOSE_DURATION))
      : undefined;
    const syncStart = typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined;
    closing.playTo(1, finishMotion, settleDuration, syncStart);
    if (!closing.isFallback) {
      if (fromGesture && coverFlight) coverFlight.playTo(1, settleDuration, syncStart);
      else launchCoverFlight('close', undefined, { duration: settleDuration, startTime: syncStart });
    }
  } else finishMotion();
}

function dismissBack() {
  if (!entry.value) return false;
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false;
    return true;
  }
  if (editingCover.value) {
    if (!busy.value) closeCoverEditor();
    return true;
  }
  if (editingInfo.value) {
    editingInfo.value = false;
    return true;
  }
  if (readerOverlay.value) {
    if (busy.value || pendingShelfDialog.value) return true;
    return closeFromReader();
  }
  if (props.blocked || busy.value || preparing.value || !settled.value || returning.value || backRequested || pendingShelfDialog.value) return true;
  if (readHistoryId() === entry.value.id) {
    backRequested = true;
    try { window.history.back(); } catch (error) {
      console.warn('[HOMURA] 返回书架历史失败', error);
    }
    backTimer = window.setTimeout(() => {
      if (!backRequested) return;
      if (readHistoryId() === entry.value?.id) {
        const state = { ...window.history.state };
        delete state.homuraBookDetail;
        try { window.history.replaceState(state, ''); } catch (error) {
          console.warn('[HOMURA] 清除书本详情历史失败', error);
        }
      }
      closeToCover();
    }, 600);
  } else closeToCover();
  return true;
}

function leaveDetail(navigate: () => void) {
  if (!entry.value) return false;
  if (busy.value || preparing.value || !settled.value || returning.value || pendingShelfDialog.value) return true;
  moreMenuOpen.value = false;
  editingInfo.value = false;
  editingCover.value = false;
  coverDragActive.value = false;
  afterReturn = navigate;
  return dismissBack();
}

function restoreFromHistory() {
  window.clearTimeout(backTimer);
  backRequested = false;
  const id = readHistoryId();
  if (id && id === entry.value?.id) {
    if (returning.value) {
      returning.value = false;
      afterReturn = undefined;
      clearHeldCover();
      motion?.playTo(0, finishMotion);
    }
    return;
  }
  if (entry.value) closeToCover();
  else if (id) {
    const item = shelf.library.find(candidate => candidate.id === id);
    if (item) enter(item, false);
  }
}

function canUsePredictiveBack() {
  return !!entry.value && settled.value && !preparing.value && !readerOverlay.value && !readerOverlayLeaving.value
    && !props.blocked && !busy.value && !pendingShelfDialog.value && !backRequested && !returning.value;
}

function onPredictiveBack(event: NativeBackEvent) {
  if (event.phase === 'invoked') {
    dismissBack();
  } else if (canUsePredictiveBack()) {
    if (event.phase === 'started') {
      moreMenuOpen.value = false;
      editingInfo.value = false;
      editingCover.value = false;
      coverDragActive.value = false;
      const started = startMotion(0);
      gestureStart = started?.pause() ?? null;
      if (started && !started.isFallback && gestureStart !== null) {
        holdCover();
        launchCoverFlight('close', undefined, { paused: true });
        coverFlight?.seek(gestureStart);
      }
    } else if (event.phase === 'progressed' && gestureStart !== null) {
      const nextProgress = scalePredictiveBackProgress(event.progress ?? 0, gestureStart);
      motion?.seek(nextProgress);
      coverFlight?.seek(nextProgress);
    } else if (event.phase === 'cancelled' && gestureStart !== null) {
      const currentProgress = motion?.pause() ?? 0;
      gestureStart = null;
      const cancelDuration = Math.max(160, Math.round(currentProgress * DETAIL_OPEN_DURATION));
      const syncStart = typeof document.timeline?.currentTime === 'number' ? document.timeline.currentTime : undefined;
      motion?.playTo(0, () => {
        stopCoverFlight();
        clearHeldCover();
        finishMotion();
      }, cancelDuration, syncStart);
      coverFlight?.playTo(0, cancelDuration, syncStart);
    }
  }
}

function onPagePointerDown(event: PointerEvent) {
  if (!moreMenuOpen.value) return;
  const target = event.target;
  if (target instanceof Node && moreMenuWrapEl.value?.contains(target)) return;
  moreMenuOpen.value = false;
}

function onKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false;
    moreBtnEl.value?.focus({ preventScroll: true });
    event.preventDefault();
    return;
  }
  if (editingCover.value) {
    if (!busy.value) closeCoverEditor();
    event.preventDefault();
    return;
  }
  if (editingInfo.value) {
    editingInfo.value = false;
    event.preventDefault();
    return;
  }
  if (readerOverlay.value) {
    if (!busy.value && !readerOverlayLeaving.value && !pendingShelfDialog.value) {
      event.preventDefault();
      event.stopImmediatePropagation();
      onBackButtonClick();
    }
    return;
  }
  if (!canUsePredictiveBack()) return;
  if (dismissBack()) event.preventDefault();
}

async function perform(action: (item: Book) => Promise<unknown>) {
  const item = book.value;
  if (!item || busy.value || props.blocked || returning.value) return;
  actionError.value = '';
  busy.value = true;
  try {
    await action(item);
  } catch (error) {
    console.warn('[HOMURA] 书本操作失败', error);
    actionError.value = (error as Error)?.message || t('书本操作失败，请重试');
  } finally {
    busy.value = false;
  }
}

async function toggleFavorite() {
  const item = book.value;
  if (!item || busy.value || favoriteBusy.value || props.blocked || returning.value) return;
  actionError.value = '';
  favoriteBusy.value = true;
  try {
    await shelf.toggleFavorite(item.id);
  } catch (error) {
    console.warn('[HOMURA] 切换收藏状态失败', error);
    actionError.value = (error as Error)?.message || t('书本操作失败，请重试');
  } finally {
    favoriteBusy.value = false;
  }
}

function openCoverEditor() {
  if (!canEditCover.value || busy.value) return;
  coverError.value = '';
  coverDragActive.value = false;
  editingCover.value = true;
}

function closeCoverEditor() {
  if (busy.value) return;
  editingCover.value = false;
  coverError.value = '';
  coverDragActive.value = false;
}

function pickCover() {
  if (!canEditCover.value || busy.value) return;
  coverError.value = '';
  coverInput.value?.click();
}

function onCoverSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (file) void saveCover(file, editingCover.value);
}

function onCoverDragOver(event: DragEvent) {
  if (busy.value || !canEditCover.value) return;
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  coverDragActive.value = true;
}

function onCoverDragLeave(event: DragEvent) {
  const currentTarget = event.currentTarget as HTMLElement | null;
  const related = event.relatedTarget as Node | null;
  if (currentTarget && related && currentTarget.contains(related)) return;
  coverDragActive.value = false;
}

function onCoverDrop(event: DragEvent) {
  coverDragActive.value = false;
  if (busy.value || !canEditCover.value) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) void saveCover(file, true);
}

function restoreCoverFromEditor() {
  return saveCover(null, true);
}

async function saveCover(file: File | null, fromEditor = false) {
  const item = book.value;
  if (!item || busy.value || props.blocked || returning.value) return;
  if (fromEditor) coverError.value = '';
  else actionError.value = '';
  busy.value = true;
  try {
    clearHeldCover();
    await shelf.setBookCover(item.id, file);
  } catch (error) {
    console.warn('[HOMURA] 封面保存失败', error);
    const message = (error as Error)?.message || t('封面保存失败，请重试');
    if (fromEditor || editingCover.value) coverError.value = message;
    else actionError.value = message;
  } finally {
    busy.value = false;
  }
}

function focusEditTitle() {
  void nextTick(() => {
    editTitleEl.value?.focus({ preventScroll: true });
    editTitleEl.value?.select();
  });
}

function startEditInfo() {
  if (!book.value || busy.value) return;
  editTitle.value = book.value.title ?? '';
  editAuthor.value = book.value.author ?? '';
  editingInfo.value = true;
  if (!isCompact.value) focusEditTitle();
}

function cancelEditInfo() {
  editingInfo.value = false;
  actionError.value = '';
}

function saveBookInfo() {
  return perform(async item => {
    const updated = await shelf.updateBookInfo(item.id, {
      title: editTitle.value,
      author: editAuthor.value
    });
    if (updated) entry.value = updated;
    editingInfo.value = false;
  });
}

function moveBook() {
  moreMenuOpen.value = false;
  return perform(async item => {
    const current = currentCollection.value;
    const options = shelf.collections
      .filter(collection => collection.id !== current?.id)
      .sort(compareBookTitles)
      .map<ShelfMoveOption>(collection => {
        const parent = collection.parentId ? shelf.collectionsById.get(collection.parentId) : null;
        const parentPath = parent ? collectionPath(parent, shelf.collectionsById) : '';
        const count = (shelf.branchBooks.get(collection.id) ?? []).length;
        return {
          value: collection.id,
          title: collection.title || t('未命名书库'),
          subtitle: parentPath || undefined,
          collectionId: collection.id,
          bookCount: count,
          kind: 'collection'
        };
      });
    if (current) {
      options.unshift({
        value: '',
        title: t('书架首页'),
        subtitle: t('移出当前书库'),
        icon: 'local_library',
        kind: 'home'
      });
    }
    const destination = await askShelfDialog({
      kind: 'move',
      title: t('移动到书库'),
      message: item.title,
      moveBookIds: [item.id],
      currentCollectionTitle: current?.title || undefined,
      allowCreateCollection: true,
      options
    });
    if (typeof destination === 'string') await shelf.moveBooks([item.id], destination || null);
  });
}

function resetProgress() {
  return perform(async item => {
    const confirmed = await askShelfDialog({
      kind: 'confirm',
      intent: 'delete',
      title: t('重置本书阅读进度？'),
      message: t('将清除这本书的阅读位置与阅读时长，作品本身不会被删除。'),
      confirmLabel: t('确认重置')
    });
    if (confirmed !== true) return;
    await shelf.resetBookProgress(item.id);
  });
}

async function deleteBook() {
  let deletedId: string | null = null;
  await perform(async item => {
    const confirmed = await askShelfDialog({
      kind: 'confirm', intent: 'delete', removesFiles: !item.remote, title: t('删除书本'),
      message: t('将{0}。此操作无法撤销。', { 0: t('删除选中的 {0} 本作品、应用内存档与阅读记录', { 0: 1 }) }),
      confirmLabel: t('确认删除')
    });
    if (confirmed !== true) return;
    holdCover();
    try {
      await shelf.removeBook(item.id);
      sourceMetaCache.delete(item.id);
      deletedId = item.id;
    } finally {
      if (!deletedId) clearHeldCover();
    }
  });
  if (!deletedId) return;
  emit('deleted-book', deletedId);
  if (readerOverlay.value) {
    readerOverlayWasOpen = false;
    closeFromReader(true);
    if (readHistoryId() === deletedId) {
      const state = { ...window.history.state };
      delete state.homuraBookDetail;
      try { window.history.replaceState(state, ''); } catch {}
    }
    emit('detail-change', false);
    return;
  }
  dismissBack();
}

function manageStorage() {
  return perform(async item => {
    actionError.value = await props.manageStorageAction(item.id) ?? '';
    sourceMetaCache.delete(item.id);
    if (book.value?.id === item.id) loadBookSource(item.id);
  });
}

function onMenuEditInfo() {
  moreMenuOpen.value = false;
  startEditInfo();
}

function onMenuPickCover() {
  moreMenuOpen.value = false;
  openCoverEditor();
}

function onMenuRestoreCover() {
  moreMenuOpen.value = false;
  return saveCover(null);
}

function onMenuManageStorage() {
  moreMenuOpen.value = false;
  return manageStorage();
}

function onMenuResetProgress() {
  moreMenuOpen.value = false;
  return resetProgress();
}

function onMenuDeleteBook() {
  moreMenuOpen.value = false;
  return deleteBook();
}

function readBook() {
  moreMenuOpen.value = false;
  if (book.value && !busy.value) emit('read', book.value.id, heroCoverEl.value);
}

function readChapter(item: EpubTocPreviewItem) {
  moreMenuOpen.value = false;
  if (book.value && !busy.value && item.sourcePath) {
    emit('read', book.value.id, heroCoverEl.value, {
      targetSourcePath: item.sourcePath,
      targetFragment: item.fragment
    });
  }
}

function onWindowResize() {
  if (!entry.value) return;
  stopCoverFlight();
  if (motion && (settled.value === false || returning.value)) finishMotion();
}

watch(() => shelf.library, () => {
  if (!entry.value && !props.blocked && readHistoryId()) restoreFromHistory();
});
watch(entry, item => { document.documentElement.classList.toggle('book-detail-scroll-locked', !!item); });
onMounted(() => {
  window.addEventListener('popstate', restoreFromHistory);
  window.addEventListener('keydown', onKeydown);
  window.addEventListener('resize', onWindowResize);
  restoreFromHistory();
});
onBeforeUnmount(() => {
  window.clearTimeout(backTimer);
  window.clearTimeout(synopsisTimer);
  window.clearTimeout(readerOverlayTimer);
  document.documentElement.classList.remove('book-detail-scroll-locked');
  window.removeEventListener('popstate', restoreFromHistory);
  window.removeEventListener('keydown', onKeydown);
  window.removeEventListener('resize', onWindowResize);
  stopCoverFlight();
  motion?.destroy();
  clearHeldCover();
});
defineExpose({
  open,
  openFromReader,
  closeFromReader,
  closeToShelfFromReader,
  dismissBack,
  leaveDetail,
  canUsePredictiveBack,
  onPredictiveBack,
  getHeroCoverEl: () => heroCoverEl.value,
  getCurrentBookId: () => book.value?.id ?? null
});
</script>

<style scoped>
:global(html.book-detail-scroll-locked) { overflow-y: hidden; scrollbar-gutter: auto; }
.book-detail-layer { position: fixed; inset: 0; z-index: 44; isolation: isolate; }
/* 阅读器切入书本详情页时详情页垫在阅读器下方（z-48 < 阅读器 z-50），由阅读器走标准关书弹簧回缩至封面。 */
.book-detail-layer.is-over-reader {
  z-index: 48;
}
.book-detail-layer.is-preparing { visibility: hidden; }
.book-detail-scrim {
  position: absolute;
  inset: 0;
  z-index: 0;
  background: color-mix(in oklab, var(--md-shadow-color) 10%, transparent);
  opacity: 0;
  pointer-events: none;
}
[data-mode="dark"] .book-detail-scrim {
  background: color-mix(in oklab, var(--md-shadow-color) 28%, transparent);
}
.book-detail-clip-frame, .book-detail-clip, .book-detail-surface, .book-detail-page { position: absolute; inset: 0; }
.book-detail-clip-frame { z-index: 1; }
.book-detail-layer:not(.is-settled) .book-detail-clip { will-change: clip-path; }
.book-detail-surface { background: var(--md-surface-low); pointer-events: none; }

.book-detail-page {
  --book-detail-gutter: 32px;
  --book-detail-width: 860px;
  container: book-detail / inline-size;
  color: var(--md-on-surface);
  overflow: auto;
  overscroll-behavior: contain;
  opacity: 0;
}
@media (min-width: 900px) {
  .book-detail-page {
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .book-detail-page::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
}
.book-detail-layer.is-settled .book-detail-page { opacity: 1; }

.book-detail-masthead {
  position: relative;
  z-index: 2;
  isolation: isolate;
  overflow: visible;
}

.book-detail-backdrop {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: clip;
  contain: paint;
  pointer-events: none;
}

/* 有封面时沿用封面磨砂背景：先在 1/4 尺寸上做轻量模糊再 GPU 放大，大幅降低 WKWebView 首帧光栅化开销 */
.book-detail-wash {
  position: absolute;
  z-index: -2;
  inset: 0;
  margin: auto;
  width: 28%;
  height: 28%;
  max-width: none;
  max-height: none;
  object-fit: cover;
  object-position: 50% 54%;
  filter: blur(12px) saturate(1.3);
  transform: scale(4.2) translateZ(0);
  transform-origin: center center;
  opacity: 0.52;
  mask-image: linear-gradient(var(--md-shadow-color) 56%, transparent);
  -webkit-mask-image: linear-gradient(var(--md-shadow-color) 56%, transparent);
  pointer-events: none;
}
.book-detail-wash-scrim {
  position: absolute;
  z-index: -1;
  inset: 0;
  background: linear-gradient(
    color-mix(in oklab, var(--md-surface-low) 55%, transparent),
    color-mix(in oklab, var(--md-surface-low) 22%, transparent) 47%,
    var(--md-surface-low)
  );
  pointer-events: none;
}

/* M3 Expressive 标志性有机花瓣形状：低对比色调点缀，不喧宾夺主 */
.book-detail-expressive-shape {
  position: absolute;
  z-index: -1;
  top: -56px;
  right: max(-64px, calc(50% - 520px));
  width: 280px;
  height: 280px;
  color: var(--md-secondary-container);
  opacity: 0.36;
  transform: rotate(14deg);
  pointer-events: none;
  user-select: none;
}
[data-mode="dark"] .book-detail-expressive-shape {
  opacity: 0.18;
}

.book-detail-header,
.book-detail-hero,
.book-detail-body {
  max-width: var(--book-detail-width);
  margin-inline: auto;
  padding-inline: max(var(--book-detail-gutter), env(safe-area-inset-left))
    max(var(--book-detail-gutter), env(safe-area-inset-right));
}

.book-detail-header {
  display: flex;
  align-items: center;
  padding-top: max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px), 24px);
  padding-bottom: 16px;
}

.book-detail-back {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 38px;
  padding: 0 16px 0 12px;
  margin-inline-start: -12px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  font-size: 14px;
  font-weight: 550;
  transition:
    background-color 180ms var(--md-ease-decelerate),
    color 180ms var(--md-ease-decelerate),
    border-radius 240ms var(--md-ease-expressive),
    transform 240ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-back:hover {
    background: var(--md-surface-container);
    color: var(--md-on-surface);
  }
}
.book-detail-back:active {
  background: var(--md-surface-high);
  color: var(--md-on-surface);
  border-radius: 12px;
  transform: scale(0.97);
}

.book-detail-hero {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  align-items: center;
  gap: 24px 44px;
  padding-top: 12px;
  padding-bottom: 36px;
}

.book-detail-cover-wrap {
  position: relative;
  width: 100%;
  min-width: 0;
}

.book-detail-cover {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  min-width: 0;
  aspect-ratio: 420 / 620;
  overflow: hidden;
  border-radius: 18px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 12px 28px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent),
    0 24px 48px -20px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent);
  transition: transform 320ms var(--md-ease-expressive), border-radius 320ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-cover-wrap:hover .book-detail-cover {
    transform: translateY(-2px) scale(1.012);
    border-radius: 22px;
  }
}
.book-detail-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.book-detail-cover span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  max-width: calc(100% - 24px);
  overflow: hidden;
  font-weight: 650;
  line-height: 1.48;
  text-align: center;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.book-detail-cover-edit {
  position: absolute;
  right: 10px;
  bottom: 10px;
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 18px;
  background: color-mix(in oklab, var(--md-surface) 92%, transparent);
  color: var(--md-on-surface);
  box-shadow: 0 4px 12px -4px color-mix(in oklab, var(--md-shadow-color-soft) 34%, transparent);
  opacity: 0;
  transform: scale(0.88);
  transition:
    opacity 180ms var(--md-ease-decelerate),
    transform 240ms var(--md-ease-expressive),
    border-radius 240ms var(--md-ease-expressive),
    background-color 160ms var(--md-ease-decelerate);
}
.book-detail-layer:not(.is-settled) .book-detail-cover-edit {
  opacity: 0;
  pointer-events: none;
}
.book-detail-cover-wrap:hover .book-detail-cover-edit,
.book-detail-cover-edit:focus-visible {
  opacity: 1;
  transform: scale(1);
}
@media (hover: none) {
  .book-detail-cover-edit {
    opacity: 0.92;
    transform: scale(1);
  }
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-cover-edit:not(:disabled):hover {
    background: var(--md-secondary-container);
    color: var(--md-on-secondary-container);
  }
}
.book-detail-cover-edit:not(:disabled):active {
  border-radius: 11px;
  transform: scale(0.92);
}

.book-detail-identity,
.book-detail-heading {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.book-detail-heading {
  width: 100%;
}

.book-detail-eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
  margin-bottom: 12px;
  font-size: 13px;
  line-height: 1.4;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

.book-detail-source-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding-inline: 10px;
  border-radius: 10px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  font-size: 12px;
  font-weight: 600;
}

.book-detail-dot {
  opacity: 0.45;
  user-select: none;
}

.book-detail-meta-item {
  overflow-wrap: anywhere;
}

/* M3 Expressive Emphasized Display Typography */
.book-detail-title {
  margin: 0;
  font-size: clamp(26px, 3.6cqi, 38px);
  line-height: 1.18;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--md-on-surface);
  text-wrap: pretty;
  overflow-wrap: anywhere;
}

.book-detail-author {
  margin: 10px 0 0;
  font-size: 15px;
  font-weight: 480;
  line-height: 1.45;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

/* 紧凑无边框行内书目编辑区 */
.book-detail-edit-form {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.book-detail-edit-input {
  width: 100%;
  border: 0;
  border-radius: 14px;
  background: var(--md-surface-container);
  color: var(--md-on-surface);
  padding: 10px 14px;
  font-size: 14px;
  line-height: 1.4;
  transition: background-color 160ms var(--md-ease-decelerate);
}
.book-detail-edit-input.is-title {
  font-size: 18px;
  font-weight: 650;
  padding-block: 11px;
}
.book-detail-edit-input::placeholder {
  color: color-mix(in oklab, var(--md-on-surface-variant) 70%, transparent);
}
.book-detail-edit-input:focus {
  background: var(--md-surface);
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.book-detail-edit-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 2px;
}

.book-detail-edit-save,
.book-detail-edit-cancel {
  height: 36px;
  padding-inline: 18px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.book-detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 26px;
  width: 100%;
}

.book-detail-secondary-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

/* M3 Expressive 主按钮：常态胶囊，按压弹簧形变为圆角矩形 */
.book-detail-read {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 172px;
  max-width: 288px;
  min-height: 48px;
  padding: 0 24px;
  border-radius: 24px;
  font-size: 15px;
  font-weight: 620;
  letter-spacing: -0.01em;
  white-space: nowrap;
  transition:
    border-radius 280ms var(--md-ease-expressive),
    transform 260ms var(--md-ease-expressive),
    background-color 180ms var(--md-ease-decelerate);
}
.book-detail-read:not(:disabled):active {
  border-radius: 14px;
  transform: scale(0.965);
}

.book-detail-read-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.book-detail-position {
  padding-inline-start: 10px;
  border-inline-start: 1px solid color-mix(in oklab, var(--md-on-primary) 34%, transparent);
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  opacity: 0.92;
}

/* M3 Expressive 次级按钮：交互与选中态形态变形（24px 圆 <-> 15px 圆角方，避免 999px 插值跳变） */
.book-detail-icon-btn,
.book-detail-tonal-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 48px;
  border-radius: 24px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 14px;
  font-weight: 550;
  transition:
    border-radius 300ms var(--md-ease-expressive),
    transform 260ms var(--md-ease-expressive),
    background-color 180ms var(--md-ease-decelerate),
    color 180ms var(--md-ease-decelerate);
}

.book-detail-icon-btn {
  width: 48px;
  flex: none;
}

.book-detail-tonal-btn {
  gap: 7px;
  padding-inline: 18px;
  white-space: nowrap;
  overflow: hidden;
}

/* 收藏切换态：从圆形丝滑形变为 M3 Expressive 圆角方块 */
.book-detail-fav-btn.is-active {
  border-radius: 15px;
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}
.book-detail-fav-icon {
  transition: transform 320ms var(--md-ease-spring);
}
.book-detail-fav-btn.is-active .book-detail-fav-icon {
  transform: scale(1.12);
}

.book-detail-icon-btn.is-open {
  border-radius: 15px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

@media (hover: hover) and (pointer: fine) {
  .book-detail-icon-btn:not(:disabled):hover,
  .book-detail-tonal-btn:not(:disabled):hover {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
  }
  .book-detail-fav-btn.is-active:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-tertiary-container) 88%, var(--md-on-tertiary-container));
    color: var(--md-on-tertiary-container);
  }
  .book-detail-icon-btn.is-open:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-secondary-container) 90%, var(--md-on-secondary-container));
    color: var(--md-on-secondary-container);
  }
}

.book-detail-icon-btn:not(:disabled):not(.is-active):not(.is-open):active,
.book-detail-tonal-btn:not(:disabled):active {
  border-radius: 15px;
  transform: scale(0.94);
  background: var(--md-surface-high);
}
.book-detail-icon-btn.is-active:not(:disabled):active,
.book-detail-icon-btn.is-open:not(:disabled):active {
  transform: scale(0.94);
}

.book-detail-more-wrap {
  position: relative;
  flex: none;
}

.book-detail-menu {
  position: absolute;
  top: calc(100% + 10px);
  right: 0;
  z-index: 20;
  min-width: 216px;
  padding: 6px;
  border-radius: 20px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  background: var(--md-surface);
  box-shadow:
    0 4px 12px -4px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent),
    0 14px 32px -10px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent);
}

.book-detail-menu-divider {
  height: 1px;
  margin: 5px 10px;
  background: color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
}

.book-detail-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px;
  border-radius: 13px;
  color: var(--md-on-surface);
  font-size: 14px;
  font-weight: 520;
  text-align: start;
  white-space: nowrap;
  transition: background-color 140ms var(--md-ease-decelerate), transform 180ms var(--md-ease-expressive);
}
.book-detail-menu-item:not(:disabled):active {
  transform: scale(0.98);
}

.book-detail-menu-label {
  flex: 1;
}

.book-detail-menu-hint {
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.book-detail-menu-item.is-danger {
  color: var(--md-error);
}

@media (hover: hover) and (pointer: fine) {
  .book-detail-menu-item:not(:disabled):hover {
    background: var(--md-surface-container);
  }
  .book-detail-menu-item.is-danger:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-error) 10%, transparent);
  }
}

.book-detail-menu-enter-active {
  transition: opacity 180ms var(--md-ease-decelerate), transform 260ms var(--md-ease-expressive);
  transform-origin: top right;
}
.book-detail-menu-leave-active {
  transition: opacity 130ms var(--md-ease-accelerate), transform 140ms var(--md-ease-accelerate);
  transform-origin: top right;
}
.book-detail-menu-enter-from,
.book-detail-menu-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.94);
}

.book-detail-error {
  margin: 12px 0 0;
  font-size: 13px;
  color: var(--md-error);
  overflow-wrap: anywhere;
}

/* 下半区：M3 Expressive 阅读进度、时间线、排版速览与同书库分卷 */
.book-detail-body {
  display: flex;
  flex-direction: column;
  gap: 32px;
  padding-bottom: 56px;
}

.book-detail-section {
  padding-top: 28px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

.book-detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.book-detail-section-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.03em;
  color: var(--md-on-surface-variant);
}

.book-detail-percent {
  font-size: 26px;
  line-height: 1;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--md-primary);
  font-variant-numeric: tabular-nums;
}

.book-detail-count-pill {
  display: inline-flex;
  align-items: center;
  height: 24px;
  padding-inline: 10px;
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* M3 Expressive 线性进度条：10px 厚度 + 4px 分段间隙 + 末端停驻圆点 */
.book-detail-m3-progress {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 10px;
  margin-bottom: 22px;
}

.book-detail-m3-progress-active {
  height: 100%;
  min-width: 10px;
  border-radius: 999px;
  background: var(--md-primary);
  transition: flex-grow 320ms var(--md-ease-expressive);
}

.book-detail-m3-progress-track {
  position: relative;
  height: 100%;
  min-width: 10px;
  border-radius: 999px;
  background: var(--md-surface-container);
  transition: flex-grow 320ms var(--md-ease-expressive);
}

.book-detail-m3-progress-stop {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--md-primary);
}

.book-detail-metrics {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 12px;
  margin: 0;
}

.book-detail-metric-chip {
  display: grid;
  grid-template-rows: auto auto;
  align-content: space-between;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px 13px 16px;
  border: 0;
  border-radius: 20px;
}

.book-detail-metric-chip:only-child {
  max-width: 300px;
}

.book-detail-metric-chip.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.book-detail-metric-chip.is-primary .book-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-primary-container) 14%, transparent);
}

.book-detail-metric-chip.is-primary .book-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-primary-container);
}

.book-detail-metric-chip.is-secondary {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.book-detail-metric-chip.is-secondary .book-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-secondary-container) 14%, transparent);
}

.book-detail-metric-chip.is-secondary .book-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-secondary-container);
}

.book-detail-metric-chip.is-tertiary {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.book-detail-metric-chip.is-tertiary .book-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-tertiary-container) 14%, transparent);
}

.book-detail-metric-chip.is-tertiary .book-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-tertiary-container);
}

.book-detail-metric-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.book-detail-metric-top dt {
  margin: 0;
  min-width: 0;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.25;
  opacity: 0.86;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.book-detail-metric-badge {
  flex: none;
  width: 32px;
  height: 32px;
}

.book-detail-metric-chip dd {
  margin: 0;
  min-width: 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

/* 时间线与按书记忆排版标签 */
.book-detail-submeta {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 18px;
}

.book-detail-timeline {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
  font-size: 12.5px;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
}

.book-detail-timeline-item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
}

.book-detail-timeline-item strong {
  font-weight: 560;
  color: var(--md-on-surface);
}

.book-detail-layout-pills {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.book-detail-layout-label {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  margin-inline-end: 2px;
}

.book-detail-layout-chip {
  display: inline-flex;
  align-items: center;
  height: 26px;
  padding-inline: 11px;
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 520;
  font-variant-numeric: tabular-nums;
}

/* EPUB 作品简介 */
.book-detail-synopsis-card {
  padding: 20px 22px;
  border-radius: 22px;
  background: var(--md-surface);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.book-detail-synopsis-body {
  position: relative;
  overflow: hidden;
}

.book-detail-synopsis-body.is-collapsed {
  height: calc(14px * 1.75 * 4);
}

.book-detail-synopsis-body::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 36px;
  background: linear-gradient(
    to bottom,
    color-mix(in oklab, var(--md-surface) 0%, transparent),
    color-mix(in oklab, var(--md-surface) 88%, transparent) 68%,
    var(--md-surface)
  );
  opacity: 0;
  pointer-events: none;
  transition: opacity 220ms var(--md-ease-decelerate);
}

.book-detail-synopsis-body.is-collapsed::after {
  opacity: 1;
}

.book-detail-synopsis-text {
  margin: 0;
  max-width: 65ch;
  font-size: 14px;
  line-height: 1.75;
  color: var(--md-on-surface);
  white-space: pre-line;
  overflow-wrap: anywhere;
}

.book-detail-expand-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  margin-top: 12px;
  padding: 0 12px 0 14px;
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 12.5px;
  font-weight: 560;
  transition:
    background-color 160ms var(--md-ease-decelerate),
    color 160ms var(--md-ease-decelerate),
    border-radius 240ms var(--md-ease-expressive),
    transform 220ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-expand-btn:hover {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
  }
}
.book-detail-expand-btn:active {
  border-radius: 10px;
  transform: scale(0.96);
}

.book-detail-expand-label {
  display: inline-grid;
  place-items: center;
  overflow: hidden;
  padding-block: 2px;
  margin-block: -2px;
}

.book-detail-expand-label-text {
  grid-area: 1 / 1;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition:
    opacity 110ms var(--md-ease-accelerate),
    transform 180ms var(--md-ease-accelerate);
}

.book-detail-expand-label-text.is-expand {
  transform: translateY(-55%);
}

.book-detail-expand-label-text.is-collapse {
  transform: translateY(55%);
}

.book-detail-expand-label-text.is-active {
  opacity: 1;
  transform: translateY(0);
  transition:
    opacity 200ms var(--md-ease-decelerate) 50ms,
    transform 260ms var(--md-ease-emphasized) 30ms;
}

.book-detail-expand-icon {
  transition: transform 240ms var(--md-ease-expressive);
}
.book-detail-expand-icon.is-rotated {
  transform: rotate(180deg);
}

/* EPUB 章节目录滚动列表 */
.book-detail-toc-card {
  overflow: hidden;
  border-radius: 22px;
  background: var(--md-surface);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.book-detail-toc-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  max-height: 360px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.book-detail-toc-list::-webkit-scrollbar {
  display: none;
  width: 0;
  height: 0;
}

.book-detail-toc-row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 9px 14px;
  border-radius: 14px;
  color: var(--md-on-surface);
  font-size: 14px;
  font-weight: 500;
  text-align: start;
  transition:
    background-color 140ms var(--md-ease-decelerate),
    transform 200ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-toc-row:not(:disabled):hover {
    background: var(--md-surface-container);
  }
  .book-detail-toc-row:not(:disabled):hover .book-detail-toc-arrow {
    opacity: 1;
    transform: translateX(2px);
  }
}
.book-detail-toc-row:not(:disabled):active {
  background: var(--md-surface-high);
  transform: scale(0.99);
}

.book-detail-toc-index {
  flex: none;
  min-width: 22px;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.book-detail-toc-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.book-detail-toc-arrow {
  flex: none;
  color: var(--md-on-surface-variant);
  opacity: 0.45;
  transition: opacity 160ms var(--md-ease-decelerate), transform 200ms var(--md-ease-expressive);
}

/* 同书库分卷横向书架条 */
.book-detail-siblings-strip {
  display: flex;
  gap: 16px;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  padding: 4px 2px 10px;
  margin-inline: -2px;
  scrollbar-width: none;
  -ms-overflow-style: none;
}
.book-detail-siblings-strip::-webkit-scrollbar {
  display: none;
  height: 0;
}

.book-detail-sibling-card {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  flex: none;
  width: 106px;
  gap: 8px;
  text-align: start;
  color: var(--md-on-surface);
  transition: transform 240ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-sibling-card:not(.is-current):hover {
    transform: translateY(-3px);
  }
}
.book-detail-sibling-card:not(.is-current):active {
  transform: scale(0.96);
}

.book-detail-sibling-cover {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 420 / 620;
  overflow: hidden;
  border-radius: 13px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow: 0 4px 14px -6px color-mix(in oklab, var(--md-shadow-color-soft) 32%, transparent);
  transition: border-radius 240ms var(--md-ease-expressive);
}

.book-detail-sibling-card.is-current .book-detail-sibling-cover {
  outline: 2.5px solid var(--md-primary);
  outline-offset: 2px;
  border-radius: 15px;
}

.book-detail-sibling-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.book-detail-sibling-cover > span:not(.book-detail-sibling-current-tag) {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  padding-inline: 8px;
  overflow: hidden;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.48;
  text-align: center;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.book-detail-sibling-current-tag {
  position: absolute;
  left: 6px;
  bottom: 6px;
  padding: 2px 7px;
  border-radius: 8px;
  background: var(--md-primary);
  color: var(--md-on-primary);
  font-size: 10px;
  font-weight: 650;
}

.book-detail-sibling-progress {
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 6px;
  height: 4px;
  overflow: hidden;
  border-radius: 999px;
  background: color-mix(in oklab, var(--md-surface) 72%, transparent);
}

.book-detail-sibling-progress > span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
}

.book-detail-sibling-title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  width: 100%;
  overflow: hidden;
  font-size: 12px;
  line-height: 1.35;
  font-weight: 520;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.book-detail-sibling-card.is-current .book-detail-sibling-title {
  color: var(--md-on-surface);
  font-weight: 650;
}

.book-detail-page button:disabled {
  opacity: 0.45;
  cursor: default;
}

.book-detail-page button:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.book-detail-read:focus-visible {
  outline-color: var(--md-primary);
}

html[data-platform="android"] .book-detail-wash {
  filter: blur(8px) saturate(1.2);
}

html[data-platform="android"] .book-detail-cover {
  box-shadow: 0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent);
}

@container book-detail (max-width: 640px) {
  .book-detail-expressive-shape {
    width: 200px;
    height: 200px;
    top: -40px;
    right: -48px;
  }

  .book-detail-hero {
    grid-template-columns: clamp(108px, 31cqi, 136px) minmax(0, 1fr);
    align-items: center;
    gap: 18px 20px;
    padding-bottom: 28px;
  }

  .book-detail-identity {
    display: contents;
  }

  .book-detail-actions {
    grid-column: 1 / -1;
    margin-top: 2px;
  }

  .book-detail-error {
    grid-column: 1 / -1;
    margin-top: 0;
  }

  .book-detail-read {
    flex: 1 1 100%;
    max-width: none;
  }

  .book-detail-secondary-group {
    width: 100%;
  }

  .book-detail-tonal-btn {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: 14px;
  }

  .book-detail-tonal-btn span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .book-detail-metrics {
    gap: 8px;
  }

  .book-detail-metric-chip {
    gap: 6px;
    padding: 10px 10px 11px 12px;
    border-radius: 18px;
  }

  .book-detail-metric-chip:only-child {
    max-width: none;
  }

  .book-detail-metric-badge {
    width: 28px;
    height: 28px;
  }

  .book-detail-metric-top dt {
    font-size: 11.5px;
  }

  .book-detail-metric-chip dd {
    font-size: clamp(13px, 3.6cqi, 16px);
    line-height: 1.22;
  }

  .book-detail-toc-list {
    max-height: min(360px, 46dvh);
  }

  .book-detail-sibling-card {
    width: 92px;
  }
}

@container book-detail (max-width: 420px) {
  .book-detail-hero {
    grid-template-columns: clamp(96px, 30cqi, 118px) minmax(0, 1fr);
    gap: 14px 16px;
    padding-bottom: 24px;
  }

  .book-detail-title {
    font-size: clamp(20px, 6cqi, 26px);
  }

  .book-detail-metrics {
    gap: 6px;
  }

  .book-detail-metric-chip {
    padding: 9px 9px 10px 10px;
    gap: 5px;
    border-radius: 16px;
  }

  .book-detail-metric-badge {
    width: 26px;
    height: 26px;
  }

  .book-detail-metric-top dt {
    font-size: 11px;
  }

  .book-detail-metric-chip dd {
    font-size: clamp(12.5px, 3.5cqi, 14.5px);
  }
}

@media (max-width: 899px) {
  .book-detail-page {
    --book-detail-gutter: 20px;
  }

  .book-detail-header {
    padding-top: max(env(safe-area-inset-top, 0px), var(--homura-safe-top, 0px), 12px);
    padding-bottom: 12px;
  }

  .book-detail-body {
    padding-bottom: calc(36px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}

/* 更换封面弹窗 / 底部抽屉样式 */
.book-detail-cover-sheet-card,
.book-detail-cover-dialog-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 20px 18px 18px;
  text-align: center;
  transition: background-color 180ms var(--md-ease-decelerate), box-shadow 180ms var(--md-ease-decelerate);
}

.book-detail-cover-dialog-card.is-dragging {
  background: color-mix(in oklab, var(--md-primary-container) 38%, var(--md-surface));
  box-shadow: inset 0 0 0 2px var(--md-primary);
}

.book-detail-cover-stage {
  display: block;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  border-radius: 16px;
  transition: transform 240ms var(--md-ease-expressive);
}
.book-detail-cover-stage:disabled {
  opacity: 0.6;
  cursor: default;
}
.book-detail-cover-stage:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 4px;
}
@media (hover: hover) and (pointer: fine) {
  .book-detail-cover-stage:not(:disabled):hover {
    transform: translateY(-2px) scale(1.015);
  }
}
.book-detail-cover-stage:not(:disabled):active {
  transform: scale(0.97);
}

.book-detail-cover-preview {
  width: 136px;
  aspect-ratio: 420 / 620;
  overflow: hidden;
  border-radius: 14px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow:
    0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 22%, transparent),
    0 12px 26px -10px color-mix(in oklab, var(--md-shadow-color-soft) 34%, transparent);
}
.book-detail-cover-preview img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}

.book-detail-cover-placeholder {
  display: flex;
  height: 100%;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 12px;
  padding: 16px;
  color: var(--md-on-secondary-container);
}
.book-detail-cover-placeholder span {
  display: -webkit-box;
  max-width: 100%;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.48;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.book-detail-cover-book-title {
  margin: 14px 0 0;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  font-size: 15px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}

.book-detail-cover-note {
  margin: 12px 0 0;
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--md-on-surface-variant);
}
.book-detail-cover-note + .book-detail-cover-note {
  margin-top: 4px;
}

.book-detail-cover-error {
  margin: 10px 0 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--md-error);
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .book-detail-layer.is-over-reader,
  .book-detail-layer.is-over-reader.is-reader-leaving {
    animation: none;
  }
  .book-detail-back,
  .book-detail-cover,
  .book-detail-cover-edit,
  .book-detail-cover-sheet-card,
  .book-detail-cover-dialog-card,
  .book-detail-cover-stage,
  .book-detail-read,
  .book-detail-icon-btn,
  .book-detail-tonal-btn,
  .book-detail-fav-icon,
  .book-detail-menu-item,
  .book-detail-m3-progress-active,
  .book-detail-m3-progress-track,
  .book-detail-synopsis-body,
  .book-detail-synopsis-body::after,
  .book-detail-expand-btn,
  .book-detail-expand-label-text,
  .book-detail-expand-icon,
  .book-detail-toc-row,
  .book-detail-toc-arrow,
  .book-detail-toc-toggle,
  .book-detail-sibling-card,
  .book-detail-sibling-cover,
  .book-detail-menu-enter-active,
  .book-detail-menu-leave-active {
    transition: none;
  }
}
</style>
