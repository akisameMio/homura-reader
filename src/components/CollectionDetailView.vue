<template>
  <Teleport to="body">
    <section
      v-if="collection"
      ref="layerEl"
      class="collection-detail-layer"
      :class="{
        'is-preparing': preparing,
        'is-settled': settled,
        'is-returning': returning
      }"
      :inert="blocked || returning || !!pendingShelfDialog"
      aria-labelledby="collection-detail-title"
    >
      <div ref="scrimEl" class="collection-detail-scrim" aria-hidden="true"></div>
      <div ref="clipFrameEl" class="collection-detail-clip-frame">
        <div ref="clipEl" class="collection-detail-clip">
          <div ref="surfaceEl" class="collection-detail-surface" aria-hidden="true"></div>
          <div ref="pageEl" class="collection-detail-page" data-app-scroll @pointerdown="onPagePointerDown" @scroll.passive="onPageScroll">
          <div
            ref="headerBarEl"
            class="collection-detail-header-bar"
            :class="{ 'is-scrolled': headerScrolled }"
          >
            <header class="collection-detail-header">
              <div class="collection-detail-nav">
                <button
                  ref="backEl"
                  class="collection-detail-back"
                  :class="{ 'is-drop-target': dragOverBack }"
                  type="button"
                  data-shelf-home
                  :aria-label="backLabel"
                  @click="dismissBack"
                  @dragover="onBackDragOver"
                  @dragleave="dragOverBack = false"
                  @drop="onBackDrop"
                >
                  <MdIcon name="arrow_back" :size="20" />
                  <span>{{ backLabel }}</span>
                </button>

                <nav v-if="breadcrumbs.length > 1" class="collection-detail-breadcrumbs" :aria-label="t('合集')">
                  <template v-for="(crumb, index) in breadcrumbs" :key="crumb.id">
                    <MdIcon name="chevron_right" :size="16" class="collection-detail-crumb-sep" />
                    <button
                      v-if="index < breadcrumbs.length - 1"
                      type="button"
                      class="collection-detail-crumb-link"
                      @click="navigateToCollection(crumb.id)"
                    >{{ crumb.title }}</button>
                    <span v-else class="collection-detail-crumb-current">{{ crumb.title }}</span>
                  </template>
                </nav>
                <span
                  v-else
                  class="collection-detail-compact-title"
                  :class="{ 'is-visible': showCompactTitle }"
                  aria-hidden="true"
                >{{ collection.title }}</span>
              </div>

            </header>
          </div>

          <div class="collection-detail-masthead">
            <div class="collection-detail-backdrop" aria-hidden="true">
              <template v-if="leadCoverUrl">
                <img :src="leadCoverUrl" class="collection-detail-wash" alt="" />
                <div class="collection-detail-wash-scrim"></div>
              </template>
              <M3Shape v-else name="cookie-9" tone="inherit" class="collection-detail-expressive-shape" />
            </div>

            <div class="collection-detail-hero">
              <div class="collection-detail-cover-stack">
                <div
                  v-for="(bgCover, idx) in stackBackCovers"
                  :key="bgCover.id"
                  class="collection-detail-cover-ghost"
                  :class="idx === 0 ? 'is-back-1' : 'is-back-2'"
                  aria-hidden="true"
                >
                  <img v-if="bgCover.url" :src="bgCover.url" alt="" draggable="false" />
                </div>

                <div ref="heroCoverEl" class="collection-detail-cover">
                  <img v-if="leadCoverUrl" :src="leadCoverUrl" alt="" draggable="false" />
                  <div v-else class="collection-detail-cover-fallback" aria-hidden="true">
                    <MdIcon name="collections_bookmark" :size="44" />
                    <span v-if="leadBook" :style="leadCoverFontStyle">{{ leadBook.title }}</span>
                  </div>
                </div>
              </div>

              <div class="collection-detail-identity">
                <div class="collection-detail-heading">
                  <div class="collection-detail-eyebrow">
                    <span class="collection-detail-source-pill">
                      <MdIcon name="collections_bookmark" :size="14" />
                      <span>{{ t('系列合集') }}</span>
                    </span>
                    <template v-for="(item, index) in metaItems" :key="index">
                      <span class="collection-detail-dot" aria-hidden="true">·</span>
                      <span class="collection-detail-meta-item">{{ item }}</span>
                    </template>
                  </div>

                  <h1 id="collection-detail-title" ref="heroTitleEl" class="collection-detail-title">{{ collection.title }}</h1>
                  <p v-if="heroSubtitle" class="collection-detail-subtitle">{{ heroSubtitle }}</p>
                </div>

                <div class="collection-detail-actions">
                  <button
                    class="md-filled-button collection-detail-read"
                    type="button"
                    :disabled="busy || !resumeTargetBook"
                    @click="readResumeBook"
                  >
                    <span class="collection-detail-read-label">
                      <MdIcon name="play_arrow" :filled="true" :size="20" />
                      <span>{{ t(hasAnyReadingProgress ? '继续阅读' : '从第一卷开始') }}</span>
                    </span>
                    <span v-if="resumeHint" class="collection-detail-position">{{ resumeHint }}</span>
                  </button>

                  <div class="collection-detail-secondary-group">
                    <button
                      class="collection-detail-tonal-btn"
                      type="button"
                      :disabled="busy || importing"
                      :title="t('导入到此合集')"
                      @click="importIntoCollection"
                    >
                      <MdIcon name="upload_file" :size="18" />
                      <span>{{ t('导入到此合集') }}</span>
                    </button>

                    <button
                      class="collection-detail-icon-btn"
                      type="button"
                      :disabled="busy"
                      :aria-label="t('新建子合集')"
                      :title="t('新建子合集')"
                      @click="createSubCollection"
                    >
                      <MdIcon name="create_new_folder" :size="20" />
                    </button>

                    <div ref="moreMenuWrapEl" class="collection-detail-more-wrap">
                      <button
                        ref="moreBtnEl"
                        class="collection-detail-icon-btn"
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

                      <Transition name="collection-detail-menu">
                        <div v-if="moreMenuOpen && !isCompact" class="collection-detail-menu" role="menu">
                          <button
                            class="collection-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy || importing"
                            @click="onMenuImport"
                          >
                            <MdIcon name="upload_file" :size="18" />
                            <span class="collection-detail-menu-label">{{ t('导入到此合集') }}</span>
                          </button>
                          <button
                            class="collection-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuRename"
                          >
                            <MdIcon name="edit" :size="18" />
                            <span class="collection-detail-menu-label">{{ t('重命名合集') }}</span>
                          </button>
                          <button
                            class="collection-detail-menu-item"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuCreateSub"
                          >
                            <MdIcon name="create_new_folder" :size="18" />
                            <span class="collection-detail-menu-label">{{ t('新建子合集') }}</span>
                          </button>
                          <div class="collection-detail-menu-divider" role="separator"></div>
                          <button
                            class="collection-detail-menu-item is-danger"
                            type="button"
                            role="menuitem"
                            :disabled="busy"
                            @click="onMenuDelete"
                          >
                            <MdIcon name="delete" :size="18" />
                            <span class="collection-detail-menu-label">{{ t('删除此合集') }}</span>
                          </button>
                        </div>
                      </Transition>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div class="collection-detail-body" :class="{ 'is-selecting': selecting }" @pointerdown="onSwipePointerDown">
            <!-- 书库整体阅读进度汇总 -->
            <section v-if="branchBooks.length" class="collection-detail-section" aria-labelledby="collection-progress-title">
              <div class="collection-detail-section-head">
                <h2 id="collection-progress-title">{{ t('阅读进度') }}</h2>
                <span class="collection-detail-percent">{{ aggregatePercent }}%</span>
              </div>

              <div
                class="collection-detail-m3-progress"
                role="progressbar"
                :aria-valuenow="aggregatePercent"
                aria-valuemin="0"
                aria-valuemax="100"
              >
                <div
                  v-if="aggregatePercent > 0"
                  class="collection-detail-m3-progress-active"
                  :style="{ flexGrow: aggregatePercent }"
                ></div>
                <div
                  v-if="aggregatePercent < 100"
                  class="collection-detail-m3-progress-track"
                  :style="{ flexGrow: 100 - aggregatePercent }"
                >
                  <span class="collection-detail-m3-progress-stop" aria-hidden="true"></span>
                </div>
              </div>

              <dl class="collection-detail-metrics">
                <div class="collection-detail-metric-chip is-secondary">
                  <div class="collection-detail-metric-top">
                    <dt>{{ t('已读完') }}</dt>
                    <M3Shape name="cookie-7" icon="check_circle" :icon-size="16" tone="inherit" class="collection-detail-metric-badge" />
                  </div>
                  <dd>{{ t('{0} / {1} 册', { 0: finishedBookCount, 1: branchBooks.length }) }}</dd>
                </div>
                <div class="collection-detail-metric-chip is-tertiary">
                  <div class="collection-detail-metric-top">
                    <dt>{{ t('累计时长') }}</dt>
                    <M3Shape name="sunny" icon="history" :icon-size="16" tone="inherit" class="collection-detail-metric-badge" />
                  </div>
                  <dd>{{ totalReadingDuration }}</dd>
                </div>
                <div class="collection-detail-metric-chip is-primary">
                  <div class="collection-detail-metric-top">
                    <dt>{{ t('上次阅读') }}</dt>
                    <M3Shape name="cookie-4" icon="auto_stories" :icon-size="16" tone="inherit" class="collection-detail-metric-badge" />
                  </div>
                  <dd>{{ lastReadLabel || t('尚未开始') }}</dd>
                </div>
              </dl>
            </section>

            <!-- 子书库区 -->
            <section v-if="childCollections.length" class="collection-detail-section" aria-labelledby="collection-sub-title">
              <div class="collection-detail-section-head">
                <h2 id="collection-sub-title">{{ t('子合集') }}</h2>
                <span class="collection-detail-count-pill">{{ t('{0} 个子合集', { 0: childCollections.length }) }}</span>
              </div>

              <div class="collection-detail-grid md-shelf-grid">
                <CollectionCard
                  v-for="child in childCollections"
                  :key="child.id"
                  :collection="child"
                  :books="shelf.branchBooks.get(child.id) ?? []"
                  :sort-key="sortKey"
                  :selecting="selecting"
                  :selected="selectedCollectionIds.includes(child.id)"
                  @open="openSubCollection"
                  @toggle="toggleCollectionSelection"
                  @move="moveDropped"
                />
              </div>
            </section>

            <!-- 分卷作品（网格 / 分卷清单双视图） -->
            <section
              class="collection-detail-section"
              aria-labelledby="collection-books-title"
              @contextmenu="onGridContextMenu"
              @keydown="onGridKeydown"
              @touchstart.passive="onBookTouchStart"
            >
              <div
                ref="headerToolbarEl"
                class="collection-detail-section-head collection-detail-books-head"
                :class="{ 'is-pill-expanded': pillExpanded }"
              >
                <div class="collection-detail-section-title-group" :inert="pillExpanded && isCompact">
                  <h2 id="collection-books-title">{{ t('分卷作品') }}</h2>
                  <span class="collection-detail-count-pill">{{ t('{0} 册', { 0: displayBooks.length }) }}</span>
                </div>

                <div class="collection-detail-books-controls">
                  <div class="collection-detail-pill-slot">
                  <div
                    ref="pillTrackEl"
                    class="collection-detail-pill-track"
                    :class="{ 'is-morphing': pillMorphing }"
                    @pointermove="onToolPointerMove"
                    @pointerleave="hideToolTooltip"
                    @pointerdown="onToolPointerDown"
                  >
                    <div class="collection-detail-pill-surface"></div>
                    <div class="collection-detail-pill-content">
                      <div class="collection-detail-pill-buttons" :inert="pillExpanded">
                        <ShelfToolTooltip :label="sortButtonTitle">
                          <MdIconButton
                            ref="sortButtonRef"
                            class="collection-detail-pill-tool"
                            :class="{ 'is-active': sortMenuOpen }"
                            :aria-label="sortButtonTitle"
                            aria-haspopup="menu"
                            aria-controls="collection-detail-sort-menu"
                            :aria-expanded="sortMenuOpen"
                            @click="toggleSortMenu"
                          >
                            <MdIcon name="tune" :size="18" />
                          </MdIconButton>
                        </ShelfToolTooltip>
                        <ShelfToolTooltip :label="t('选择')">
                          <MdIconButton
                            ref="selectionButtonRef"
                            class="collection-detail-pill-tool"
                            :class="{ 'is-active': selecting }"
                            :aria-label="t('选择')"
                            aria-controls="collection-detail-batch-dock"
                            :aria-expanded="selecting"
                            :disabled="busy || !canSelect"
                            @click="toggleSelection"
                          >
                            <MdIcon name="check_circle" :size="18" />
                          </MdIconButton>
                        </ShelfToolTooltip>
                        <ShelfToolTooltip :label="t('搜索')" align-end>
                          <MdIconButton
                            ref="searchButtonRef"
                            preserve-user-activation
                            class="collection-detail-pill-tool"
                            :class="{ 'is-active': !!query }"
                            :aria-label="t('搜索')"
                            aria-controls="collection-detail-toolbar-search"
                            :aria-expanded="searchOpen"
                            @click="openSearch"
                          >
                            <MdIcon name="search" :size="18" :class="{ 'is-search-morph-hidden': searchMorphActive }" />
                          </MdIconButton>
                        </ShelfToolTooltip>
                      </div>

                      <div
                        ref="searchFieldEl"
                        id="collection-detail-toolbar-search"
                        class="collection-detail-search-field"
                        role="search"
                        :class="{ 'is-active-field': expandedField === 'search' }"
                        :inert="pillMode !== 'search'"
                        @focusout="onSearchFocusOut"
                        @keydown="onSearchKeydown"
                      >
                        <MdIcon name="search" :size="18" class="collection-detail-search-icon" :class="{ 'is-search-morph-hidden': searchMorphActive }" />
                        <input
                          ref="searchInputEl"
                          :value="draftQuery"
                          @compositionstart="onSearchCompositionStart"
                          @compositionend="onSearchCompositionEnd"
                          @input="onSearchInput"
                          type="search"
                          inputmode="search"
                          enterkeyhint="search"
                          autocomplete="off"
                          autocapitalize="off"
                          spellcheck="false"
                          :aria-label="t('搜索本合集…')"
                          :placeholder="t('搜索本合集…')"
                          class="collection-detail-search-input"
                        />
                        <ShelfToolTooltip v-if="draftQuery || query" :label="t('清空搜索')" align-end>
                          <MdIconButton
                            preserve-user-activation
                            hover-layer
                            class="collection-detail-pill-tool collection-detail-search-end"
                            :aria-label="t('清空搜索')"
                            @pointerdown.prevent
                            @click="clearSearch"
                          >
                            <MdIcon name="close" :size="18" />
                          </MdIconButton>
                        </ShelfToolTooltip>
                      </div>

                      <span
                        class="collection-detail-search-morph-icon"
                        :class="{ 'is-active': searchMorphActive }"
                        aria-hidden="true"
                      >
                        <MdIcon name="search" :size="18" />
                      </span>
                    </div>

                    <Transition name="collection-detail-menu">
                      <div
                        v-if="sortMenuOpen && !isCompact"
                        ref="sortMenuEl"
                        id="collection-detail-sort-menu"
                        class="collection-detail-menu collection-detail-sort-menu"
                        role="menu"
                        :aria-label="t('排序方式')"
                        @pointerdown.stop
                      >
                        <button
                          v-for="option in sortOptions"
                          :key="option.value"
                          class="collection-detail-menu-item"
                          :class="{ 'is-selected': sortKey === option.value }"
                          type="button"
                          role="menuitemradio"
                          :aria-checked="sortKey === option.value"
                          @click.stop="selectSortKey(option.value)"
                        >
                          <MdIcon :name="option.icon" :size="18" />
                          <span class="collection-detail-menu-label">{{ option.label }}</span>
                          <MdIcon v-if="sortKey === option.value" name="check" :size="18" class="collection-detail-menu-check" />
                        </button>
                      </div>
                    </Transition>
                  </div>
                  </div>

                  <div
                    class="collection-detail-view-switch"
                    :inert="pillExpanded && isCompact"
                    role="group"
                    :aria-label="t('切换视图')"
                    @pointermove="onToolPointerMove"
                    @pointerleave="hideToolTooltip"
                    @pointerdown="onToolPointerDown"
                  >
                  <span
                    class="collection-detail-view-thumb"
                    :class="{ 'is-list': viewMode === 'list' }"
                    aria-hidden="true"
                  ></span>
                  <ShelfToolTooltip :label="t('网格视图')">
                    <button
                      type="button"
                      class="collection-detail-view-btn"
                      :class="{ 'is-active': viewMode === 'grid' }"
                      :aria-pressed="viewMode === 'grid'"
                      :aria-label="t('网格视图')"
                      @click="setViewMode('grid')"
                    >
                      <MdIcon name="grid_view" :size="18" />
                    </button>
                  </ShelfToolTooltip>
                  <ShelfToolTooltip :label="t('清单视图')" align-end>
                    <button
                      type="button"
                      class="collection-detail-view-btn"
                      :class="{ 'is-active': viewMode === 'list' }"
                      :aria-pressed="viewMode === 'list'"
                      :aria-label="t('清单视图')"
                      @click="setViewMode('list')"
                    >
                      <MdIcon name="view_list" :size="18" />
                    </button>
                  </ShelfToolTooltip>
                  </div>
                </div>
              </div>

              <template v-if="renderedBooks.length">
                <div
                  ref="booksStageEl"
                  class="collection-detail-books-stage"
                  :class="{ 'is-transitioning': booksTransitioning }"
                >
                  <Transition
                    :name="booksViewDirection === 'forward' ? 'collection-axis-forward' : 'collection-axis-backward'"
                    mode="out-in"
                    @before-leave="onBooksBeforeLeave"
                    @enter="onBooksEnter"
                    @after-enter="onBooksAfterEnter"
                    @enter-cancelled="onBooksResetHeight"
                  >
                  <div v-if="viewMode === 'grid'" key="grid" class="collection-detail-grid md-shelf-grid">
                    <BookCard
                      v-for="item in renderedBooks"
                      :key="item.id"
                      :book="item"
                      :progress="shelf.progressInfoFor(item.id) ?? undefined"
                      :selecting="selecting"
                      :selected="selectedIds.includes(item.id)"
                      @open="onBookCardOpen"
                      @drag="onBookDrag"
                    />
                  </div>

                  <div v-else key="list" class="collection-detail-list-card">
                  <ol class="collection-detail-list" :class="{ 'is-selecting': selecting }">
                    <li
                      v-for="(item, index) in renderedBooks"
                      :key="item.id"
                      class="collection-detail-list-item"
                      :class="{ 'is-selected': selecting && selectedIds.includes(item.id) }"
                      :data-book-id="item.id"
                      :draggable="!selecting"
                      @dragstart="onBookDrag($event, item.id)"
                    >
                      <button
                        type="button"
                        class="collection-detail-list-row"
                        @click="onListRowClick(item.id, $event)"
                      >
                        <span class="collection-detail-list-index" aria-hidden="true">
                          <MdIcon v-if="selecting" :name="selectedIds.includes(item.id) ? 'check_circle' : 'radio_button_unchecked'" :size="19" />
                          <template v-else>{{ String(index + 1).padStart(2, '0') }}</template>
                        </span>
                        <span class="collection-detail-list-cover" data-book-cover>
                          <img v-if="shelf.coverFor(item)" :src="shelf.coverFor(item)!" alt="" loading="lazy" decoding="async" draggable="false" />
                          <MdIcon v-else name="auto_stories" :size="18" />
                        </span>
                        <span class="collection-detail-list-main" :class="{ 'has-layouts': bookRowLayoutChips(item).length > 0 }">
                          <span class="collection-detail-list-copy">
                            <strong class="collection-detail-list-title">{{ item.title }}</strong>
                            <span class="collection-detail-list-meta">{{ bookRowMeta(item) }}</span>
                            <span v-if="bookRowPercent(item) !== null" class="collection-detail-list-progress" aria-hidden="true">
                              <span :style="{ width: `${bookRowPercent(item)}%` }"></span>
                            </span>
                          </span>
                          <span v-if="bookRowLayoutChips(item).length" class="collection-detail-list-layouts">
                            <span
                              v-for="chip in bookRowLayoutChips(item)"
                              :key="chip"
                              class="collection-detail-list-layout-chip"
                            >{{ chip }}</span>
                          </span>
                        </span>
                        <span v-if="bookRowPercent(item) !== null" class="collection-detail-list-pct">{{ bookRowPercent(item) }}%</span>
                      </button>
                      <button
                        v-if="!selecting"
                        type="button"
                        class="collection-detail-list-detail-btn"
                        :aria-label="t('书本详情')"
                        :title="t('书本详情')"
                        @click="onListDetailClick(item.id, $event)"
                      >
                        <MdIcon name="chevron_right" :size="20" class="collection-detail-list-detail-arrow" />
                      </button>
                    </li>
                  </ol>
                  </div>
                  </Transition>
                </div>
                <div v-if="renderedBooks.length < displayBooks.length" ref="loadMoreSentinel" class="h-8" aria-hidden="true"></div>
              </template>

              <p v-else class="collection-detail-empty">
                {{ query.trim() ? t('没有符合条件的作品，换个关键词或筛选试试') : t('合集还是空的，可从主页拖入书本，或多选后移入合集') }}
              </p>
            </section>
          </div>
        </div>
        <DesktopScrollbar :target="pageEl" :disabled="!settled || returning" />
        <Transition name="collection-batch-dock">
          <div
            v-if="selecting && !returning"
            ref="selectionDockEl"
            id="collection-detail-batch-dock"
            class="collection-detail-batch-dock"
            role="toolbar"
            :aria-label="t('书本批量操作')"
          >
            <button
              class="collection-detail-batch-status"
              type="button"
              :aria-label="t('取消多选')"
              @click="closeSelection"
            >
              <MdIcon name="close" :size="18" />
              <span class="sr-only" role="status">{{ t(selectionCountMessage, { 0: selectionCount }) }}</span>
              <span class="collection-detail-batch-count" aria-hidden="true">{{ t(selectionCountMessage, { 0: selectionCount }) }}</span>
            </button>

            <div
              class="collection-detail-batch-actions"
              role="group"
              :aria-label="t('书本批量操作')"
              @pointermove="onToolPointerMove"
              @pointerleave="hideToolTooltip"
              @pointerdown="onToolPointerDown"
            >
              <ShelfToolTooltip :label="t(allSelected ? '取消全选' : '全选')">
                <MdIconButton
                  hover-layer
                  class="collection-detail-batch-btn"
                  :class="{ 'is-active': allSelected }"
                  :aria-label="t(allSelected ? '取消全选' : '全选')"
                  :aria-pressed="allSelected"
                  :disabled="!canSelect || busy"
                  @click="selectAll"
                >
                  <MdIcon :name="allSelected ? 'check_circle' : 'radio_button_unchecked'" :filled="allSelected" :size="20" />
                </MdIconButton>
              </ShelfToolTooltip>

              <ShelfToolTooltip :label="t('移动到合集')">
                <MdIconButton
                  hover-layer
                  class="collection-detail-batch-btn"
                  :aria-label="t('移动到合集')"
                  :disabled="!selectedIds.length || !!selectedCollectionIds.length || busy"
                  @click="moveSelection"
                >
                  <MdIcon name="folder_open" :size="20" />
                </MdIconButton>
              </ShelfToolTooltip>

              <ShelfToolTooltip :label="t('移出合集')">
                <MdIconButton
                  hover-layer
                  class="collection-detail-batch-btn"
                  :aria-label="t('移出合集')"
                  :disabled="!selectedIds.length || !!selectedCollectionIds.length || busy"
                  @click="removeSelectionFromCollection"
                >
                  <MdIcon name="remove" :size="20" />
                </MdIconButton>
              </ShelfToolTooltip>

              <ShelfToolTooltip :label="t('删除')" align-end>
                <MdIconButton
                  hover-layer
                  class="collection-detail-batch-btn is-danger"
                  :aria-label="t('删除')"
                  :disabled="(!selectedIds.length && !selectedCollectionIds.length) || busy"
                  @click="deleteSelected"
                >
                  <MdIcon name="delete" :size="20" />
                </MdIconButton>
              </ShelfToolTooltip>
            </div>
          </div>
        </Transition>
        </div>
      </div>
    </section>
  </Teleport>

  <!-- 移动端/安卓：更多操作走底部抽屉 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="moreMenuOpen && !!collection"
    panel-id="mobile-collection-detail-more"
    :title="t('更多操作')"
    title-id="mobile-collection-detail-more-title"
    @close="moreMenuOpen = false"
    @cancel="moreMenuOpen = false"
  >
    <div class="md-mobile-sheet-card">
      <button class="md-mobile-sheet-row" type="button" :disabled="busy || importing" @click="onMenuImport">
        <span class="md-mobile-sheet-icon"><MdIcon name="upload_file" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('导入到此合集') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuRename">
        <span class="md-mobile-sheet-icon"><MdIcon name="edit" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('重命名合集') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
      <button class="md-mobile-sheet-row" type="button" :disabled="busy" @click="onMenuCreateSub">
        <span class="md-mobile-sheet-icon"><MdIcon name="create_new_folder" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('新建子合集') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
    </div>
    <div class="md-mobile-sheet-card">
      <button class="md-mobile-sheet-row is-danger" type="button" :disabled="busy" @click="onMenuDelete">
        <span class="md-mobile-sheet-icon is-danger"><MdIcon name="delete" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ t('删除此合集') }}</b></span>
        <MdIcon name="chevron_right" :size="20" />
      </button>
    </div>
    <template #footer>
      <button type="button" class="md-text-button" @click="moreMenuOpen = false">{{ t('取消') }}</button>
    </template>
  </MobileBottomSheet>

  <!-- 移动端/安卓：排序方式走底部抽屉 -->
  <MobileBottomSheet
    v-if="isCompact"
    :open="sortMenuOpen && !!collection"
    panel-id="mobile-collection-detail-sort"
    :title="t('排序方式')"
    title-id="mobile-collection-detail-sort-title"
    @close="sortMenuOpen = false"
    @cancel="sortMenuOpen = false"
  >
    <div class="md-mobile-sheet-card">
      <button
        v-for="option in sortOptions"
        :key="option.value"
        class="md-mobile-sheet-row"
        :class="{ 'is-active': sortKey === option.value }"
        type="button"
        @click="selectSortKey(option.value)"
      >
        <span class="md-mobile-sheet-icon"><MdIcon :name="option.icon" :size="22" /></span>
        <span class="md-mobile-sheet-copy"><b>{{ option.label }}</b></span>
        <MdIcon v-if="sortKey === option.value" name="check" :size="20" class="collection-detail-menu-check" />
      </button>
    </div>
    <template #footer>
      <button type="button" class="md-text-button" @click="sortMenuOpen = false">{{ t('取消') }}</button>
    </template>
  </MobileBottomSheet>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useSettingsStore } from '../stores/settings.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useI18n } from '../composables/useI18n.ts';
import { useShelfDialogs, type ShelfMoveOption } from '../composables/useShelfDialogs.ts';
import { useSwipeSelect } from '../composables/useSwipeSelect.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useDetailSurface } from '../composables/useDetailSurface.ts';
import { compareBookTitles, matchesBookQuery, normalizeBookTitle, sortShelfBooks } from '../services/bookTitles.ts';
import { hasStoredBookCover, requestBookCover } from '../services/bookCover.ts';
import { availableCollectionName, collectionNameError, collectionPath } from '../services/collections.ts';
import { canPickFolder, formatBytes } from '../services/platform.ts';
import { resolveBookCoverFontStack, resolveFontLabel } from '../services/readerLayout.ts';
import { makeAxis, prefersReducedMotion, runSpring, snapAxes } from '../services/spring.ts';
import { resolveBookFormat } from '../services/utils.ts';
import { toast } from '../services/toast.ts';
import type { Book, Collection } from '../types.ts';
import BookCard from './BookCard.vue';
import CollectionCard from './CollectionCard.vue';
import DesktopScrollbar from './DesktopScrollbar.vue';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';
import MdIconButton from './MdIconButton.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import ShelfToolTooltip from './ShelfToolTooltip.vue';

const props = defineProps({
  blocked: Boolean,
  importing: Boolean
});

const emit = defineEmits<{
  'detail-change': [open: boolean];
  read: [id: string, cover: HTMLElement | null];
  'book-detail': [id: string, cover: HTMLElement | null, trigger: HTMLElement | null];
  'import-files': [collectionId: string];
  'import-folder': [collectionId: string];
}>();

const { t, locale } = useI18n();
const shelf = useShelfStore();
const settings = useSettingsStore();
const { pendingShelfDialog, askShelfDialog } = useShelfDialogs();
const { isCompact } = useViewport();

const activeId = ref<string | null>(null);
const collection = computed(() => activeId.value ? shelf.collectionsById.get(activeId.value) ?? null : null);

const VIEW_MODE_KEY = 'homura_collection_view_mode';
function readSavedViewMode(): 'grid' | 'list' {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
}
const viewMode = ref<'grid' | 'list'>(readSavedViewMode());
const booksViewDirection = ref<'forward' | 'backward'>('forward');
const booksTransitioning = ref(false);
let booksHeightAnim: Animation | null = null;
let booksStartHeight = 0;

function cancelBooksHeightAnim() {
  booksHeightAnim?.cancel();
  booksHeightAnim = null;
}

function onBooksResetHeight() {
  cancelBooksHeightAnim();
  if (booksStageEl.value) {
    booksStageEl.value.style.height = '';
  }
  booksTransitioning.value = false;
}

function setViewMode(mode: 'grid' | 'list') {
  if (viewMode.value === mode) return;
  booksViewDirection.value = mode === 'list' ? 'forward' : 'backward';
  viewMode.value = mode;
  try { localStorage.setItem(VIEW_MODE_KEY, mode); } catch {}
}

function onBooksBeforeLeave() {
  if (!booksStageEl.value || prefersReducedMotion()) return;
  booksStartHeight = booksStageEl.value.getBoundingClientRect().height;
  cancelBooksHeightAnim();
  booksStageEl.value.style.height = `${booksStartHeight}px`;
  booksTransitioning.value = true;
}

function onBooksEnter(el: Element) {
  if (!booksStageEl.value || prefersReducedMotion()) return;
  const targetHeight = (el as HTMLElement).offsetHeight;
  cancelBooksHeightAnim();
  booksStageEl.value.style.height = `${targetHeight}px`;
  if (Math.abs(targetHeight - booksStartHeight) <= 1) return;
  const anim = booksStageEl.value.animate(
    [
      { height: `${booksStartHeight}px` },
      { height: `${targetHeight}px` }
    ],
    {
      duration: 240,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
      fill: 'backwards'
    }
  );
  booksHeightAnim = anim;
  const clearAnim = () => {
    if (booksHeightAnim === anim) booksHeightAnim = null;
  };
  void anim.finished.then(clearAnim, clearAnim);
}

function onBooksAfterEnter() {
  onBooksResetHeight();
}

const query = ref('');
const draftQuery = ref('');
const isComposing = ref(false);
const searchOpen = ref(false);
const hasActiveQuery = computed(() => Boolean(draftQuery.value.trim() || query.value.trim()));
const sortKey = computed({
  get: () => shelf.sortKey,
  set: value => { shelf.sortKey = value; }
});
const selecting = ref(false);
const selectedIds = ref<string[]>([]);
const selectedCollectionIds = ref<string[]>([]);
const busy = ref(false);
const moreMenuOpen = ref(false);
const sortMenuOpen = ref(false);
const dragOverBack = ref(false);
const headerScrolled = ref(false);
const showCompactTitle = ref(false);

const pillMode = computed(() => searchOpen.value ? 'search' : 'tools');
const pillExpanded = computed(() => pillMode.value !== 'tools');
const expandedField = ref<'search'>('search');
const pillMorphing = ref(false);
const searchMorphActive = computed(() => expandedField.value === 'search' && pillMorphing.value);

const layerEl = shallowRef<HTMLElement | null>(null);
const scrimEl = shallowRef<HTMLElement | null>(null);
const clipFrameEl = shallowRef<HTMLElement | null>(null);
const clipEl = shallowRef<HTMLElement | null>(null);
const surfaceEl = shallowRef<HTMLElement | null>(null);
const pageEl = shallowRef<HTMLElement | null>(null);
const headerBarEl = shallowRef<HTMLElement | null>(null);
const headerToolbarEl = shallowRef<HTMLElement | null>(null);
const pillTrackEl = shallowRef<HTMLElement | null>(null);
const backEl = shallowRef<HTMLButtonElement | null>(null);
const heroCoverEl = shallowRef<HTMLElement | null>(null);
const heroTitleEl = shallowRef<HTMLElement | null>(null);
const moreMenuWrapEl = shallowRef<HTMLElement | null>(null);
const moreBtnEl = shallowRef<HTMLButtonElement | null>(null);
const sortButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const sortMenuEl = shallowRef<HTMLElement | null>(null);
const searchFieldEl = shallowRef<HTMLElement | null>(null);
const searchInputEl = shallowRef<HTMLInputElement | null>(null);
const searchButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const selectionDockEl = shallowRef<HTMLElement | null>(null);
const selectionButtonRef = shallowRef<InstanceType<typeof MdIconButton> | null>(null);
const booksStageEl = shallowRef<HTMLElement | null>(null);
const loadMoreSentinel = shallowRef<HTMLElement | null>(null);

const pillSpring = makeAxis(0, 740);
let cancelPillSpring: (() => void) | null = null;
let hoveredTooltip: HTMLElement | null = null;
let pointerX: number | undefined;
let pointerY: number | undefined;

const TOUCH_HOLD_DELAY = 420;
const TOUCH_HOLD_CANCEL_DISTANCE = 10;
type BookTrigger = { id: string; card: HTMLElement; cover: HTMLElement; button: HTMLElement | null };
let touchTimer: number | null = null;
let touchContext: {
  trigger: BookTrigger;
  identifier: number;
  startX: number;
  startY: number;
  held: boolean;
} | null = null;
let swallowClick = false;
let swallowClickTarget: HTMLElement | null = null;
let swallowClickTimer: number | null = null;

let hiddenStackEl: HTMLElement | null = null;

// 面包屑链路
const breadcrumbs = computed(() => {
  const list: Collection[] = [];
  for (let current = collection.value; current; current = shelf.collectionsById.get(current.parentId ?? '') ?? null) {
    list.push(current);
  }
  return list.reverse();
});

const backLabel = computed(() => collection.value?.parentId ? t('返回上一级') : t('返回书架'));

// 整个分支下的全部书籍（含子书库，用于汇总进度、封面堆叠、一键续读）
const branchBooks = computed(() => {
  if (!collection.value) return [];
  return sortShelfBooks(shelf.branchBooks.get(collection.value.id) ?? [], sortKey.value, shelf.progressMap);
});

const directBooks = computed(() => {
  if (!collection.value) return [];
  const ids = new Set(collection.value.bookIds);
  return sortShelfBooks(shelf.library.filter(item => ids.has(item.id)), sortKey.value, shelf.progressMap);
});

const displayBooks = computed(() => {
  const keyword = query.value.trim();
  if (!keyword) return directBooks.value;
  return directBooks.value.filter(book => matchesBookQuery(book, keyword));
});

const INITIAL_RENDER_LIMIT = 96;
const RENDER_STEP = 96;
const renderLimit = ref(INITIAL_RENDER_LIMIT);
const renderedBooks = computed(() => displayBooks.value.length > renderLimit.value
  ? displayBooks.value.slice(0, renderLimit.value)
  : displayBooks.value);
let loadMoreObserver: IntersectionObserver | null = null;

const childCollections = computed(() => {
  if (!collection.value) return [];
  const keyword = normalizeBookTitle(query.value);
  const children = shelf.collections.filter(item => item.parentId === collection.value?.id && (
    !keyword
    || normalizeBookTitle(item.title).includes(keyword)
    || (shelf.branchBooks.get(item.id) ?? []).some(book => matchesBookQuery(book, query.value.trim()))
  ));
  return children.sort((a, b) => compareBookTitles(a, b));
});

// 封面堆叠：主封面 + 最多 2 张后景封面
const leadBook = computed(() => (
  branchBooks.value.find(book => book.cover || hasStoredBookCover(book)) ?? branchBooks.value[0] ?? null
));
const leadCoverUrl = computed(() => heldCover.value || shelf.coverFor(leadBook.value));
const leadCoverFontStyle = computed(() => ({
  fontFamily: resolveBookCoverFontStack(leadBook.value ? shelf.progressMap[leadBook.value.id] : undefined, settings.readerDefaults)
}));

const stackBackCovers = computed(() => {
  const leadId = leadBook.value?.id;
  return branchBooks.value
    .filter(item => item.id !== leadId)
    .slice(0, 2)
    .map(item => ({ id: item.id, url: shelf.coverFor(item) }))
    .filter(item => !!item.url);
});

watch(branchBooks, list => {
  for (const item of list.slice(0, 4)) requestBookCover(item);
}, { immediate: true });

// Hero 元信息
const dominantFormat = computed(() => {
  const counts = new Map<string, number>();
  for (const item of branchBooks.value) {
    const fmt = resolveBookFormat(item);
    const label = fmt === 'markdown' ? 'MD' : fmt === 'images' ? t('图片文件夹') : fmt?.toUpperCase() || '';
    if (label) counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  let top = '';
  let max = 0;
  for (const [label, count] of counts) {
    if (count > max) {
      top = label;
      max = count;
    }
  }
  return top;
});

const totalSizeLabel = computed(() => {
  let bytes = 0;
  for (const item of branchBooks.value) {
    if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size > 0) bytes += item.size;
  }
  return bytes > 0 ? formatBytes(bytes) : '';
});

const metaItems = computed(() => {
  const items: string[] = [];
  items.push(t('{0} 册', { 0: branchBooks.value.length }));
  if (childCollections.value.length) items.push(t('{0} 个子合集', { 0: childCollections.value.length }));
  if (dominantFormat.value) items.push(dominantFormat.value);
  if (totalSizeLabel.value) items.push(totalSizeLabel.value);
  return items;
});

const heroSubtitle = computed(() => {
  const authors = new Set(branchBooks.value.map(item => item.author?.trim()).filter((v): v is string => !!v));
  if (authors.size === 1) return [...authors][0];
  if (collection.value?.createdAt) {
    const date = formatDateStamp(collection.value.createdAt);
    if (date) return `${t('加入书架')} ${date}`;
  }
  return '';
});

// 全库进度聚合
function bookProgressRatio(book: Book): number {
  const info = shelf.progressInfoFor(book.id);
  if (info && typeof info.percent === 'number') return Math.max(0, Math.min(1, info.percent / 100));
  const rec = shelf.progressMap[book.id];
  if (typeof rec?.ratio === 'number' && Number.isFinite(rec.ratio)) return Math.max(0, Math.min(1, rec.ratio));
  return 0;
}

const aggregatePercent = computed(() => {
  if (!branchBooks.value.length) return 0;
  let sum = 0;
  for (const item of branchBooks.value) sum += bookProgressRatio(item);
  return Math.max(0, Math.min(100, Math.round((sum / branchBooks.value.length) * 100)));
});

const finishedBookCount = computed(() => branchBooks.value.filter(item => bookProgressRatio(item) >= 0.98).length);

const totalReadingDurationSeconds = computed(() => {
  let totalMs = 0;
  for (const item of branchBooks.value) {
    totalMs += shelf.progressMap[item.id]?.readingDurationMs ?? 0;
  }
  return Math.max(0, Math.floor(totalMs / 1000));
});

const totalReadingDuration = computed(() => {
  const seconds = totalReadingDurationSeconds.value;
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) return t('{0} 小时 {1} 分', { 0: Math.floor(minutes / 60), 1: minutes % 60 });
  return minutes > 0 ? t('{0} 分钟', { 0: minutes }) : t('{0} 秒', { 0: seconds });
});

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

const latestReadBook = computed(() => {
  let latest: Book | null = null;
  let latestTime = 0;
  for (const item of branchBooks.value) {
    const updated = shelf.progressMap[item.id]?.updatedAt ?? item.lastReadAt ?? 0;
    if (updated > latestTime) {
      latestTime = updated;
      latest = item;
    }
  }
  return latest;
});

const lastReadLabel = computed(() => {
  const item = latestReadBook.value;
  if (!item) return '';
  return formatDateStamp(shelf.progressMap[item.id]?.updatedAt ?? item.lastReadAt);
});

const hasAnyReadingProgress = computed(() => !!latestReadBook.value);
const resumeTargetBook = computed(() => latestReadBook.value ?? branchBooks.value[0] ?? null);

const resumeHint = computed(() => {
  const target = resumeTargetBook.value;
  if (!target) return '';
  const info = shelf.progressInfoFor(target.id);
  const rawTitle = target.title ?? '';
  const title = rawTitle.length > 16 ? `${rawTitle.slice(0, 15)}…` : rawTitle;
  if (info && typeof info.percent === 'number' && info.percent > 0) return title ? `${title} · ${info.percent}%` : `${info.percent}%`;
  return branchBooks.value.length > 1 ? title : '';
});

// 排序下拉菜单
const sortOptions = computed(() => [
  { value: 'title' as const, label: t('书名'), icon: 'text_fields' },
  { value: 'recent' as const, label: t('最近添加'), icon: 'history' },
  { value: 'lastRead' as const, label: t('最近阅读'), icon: 'schedule' },
  { value: 'progress' as const, label: t('阅读进度'), icon: 'auto_stories' },
  { value: 'duration' as const, label: t('阅读时长'), icon: 'bar_chart' }
]);

const sortButtonTitle = computed(() => {
  const current = sortOptions.value.find(option => option.value === sortKey.value);
  return `${t('排序方式')}：${current?.label || sortKey.value}`;
});

function toggleSortMenu() {
  hideToolTooltip();
  moreMenuOpen.value = false;
  sortMenuOpen.value = !sortMenuOpen.value;
}

function selectSortKey(value: 'title' | 'recent' | 'lastRead' | 'progress' | 'duration') {
  sortKey.value = value;
  sortMenuOpen.value = false;
}

// 批量选择状态
const canSelect = computed(() => displayBooks.value.length > 0 || childCollections.value.length > 0);
const selectionCount = computed(() => selectedIds.value.length + selectedCollectionIds.value.length);
const selectionCountMessage = computed(() => selectedCollectionIds.value.length ? '已选 {0} 项' : '已选 {0} 本');
const allSelected = computed(() => {
  const total = displayBooks.value.length + childCollections.value.length;
  return total > 0
    && displayBooks.value.every(book => selectedIds.value.includes(book.id))
    && childCollections.value.every(child => selectedCollectionIds.value.includes(child.id));
});


const { onPointerDown: onSwipePointerDown, cancelSwipeSelect } = useSwipeSelect({
  enabled: () => selecting.value && !busy.value,
  getItems: () => [
    ...childCollections.value.map(child => ({ kind: 'collection' as const, id: child.id })),
    ...renderedBooks.value.map(book => ({ kind: 'book' as const, id: book.id }))
  ],
  getSelected: () => ({ bookIds: selectedIds.value, collectionIds: selectedCollectionIds.value }),
  applySelected: next => {
    selectedIds.value = next.bookIds;
    selectedCollectionIds.value = next.collectionIds;
  },
  getScrollContainer: () => pageEl.value
});

function clearSelection() {
  selectedIds.value = [];
  selectedCollectionIds.value = [];
}

function toggleSelection() {
  if (selecting.value) {
    closeSelection();
    return;
  }
  startSelection();
}

function startSelection() {
  if (!canSelect.value || busy.value) return;
  cancelTouchCandidate();
  moreMenuOpen.value = false;
  sortMenuOpen.value = false;
  selecting.value = true;
}

function closeSelection() {
  cancelSwipeSelect();
  selecting.value = false;
  clearSelection();
}

function selectAll() {
  if (allSelected.value) {
    clearSelection();
    return;
  }
  selectedIds.value = displayBooks.value.map(book => book.id);
  selectedCollectionIds.value = childCollections.value.map(child => child.id);
}

function toggleCollectionSelection(id: string) {
  selectedCollectionIds.value = selectedCollectionIds.value.includes(id)
    ? selectedCollectionIds.value.filter(item => item !== id)
    : [...selectedCollectionIds.value, id];
}

// 封面与飞行动画
function restoreHiddenStack() {
  hiddenStackEl?.classList.remove('is-flight-hidden');
  hiddenStackEl = null;
}

function hideCardStack(cardCover: HTMLElement) {
  restoreHiddenStack();
  const stackEl = cardCover.closest<HTMLElement>('.md-collection-stack');
  if (!stackEl) return;
  stackEl.classList.add('is-flight-hidden');
  hiddenStackEl = stackEl;
}

function collectGhostCovers(): HTMLElement[] {
  return Array.from(layerEl.value?.querySelectorAll<HTMLElement>('.collection-detail-cover-ghost') ?? []);
}

const detailSurface = useDetailSurface({
  refs: {
    layerEl,
    scrimEl,
    clipFrameEl,
    clipEl,
    surfaceEl,
    pageEl,
    heroCoverEl,
    backEl
  },
  historyKey: 'homuraCollectionDetail',
  historyPushWarn: '[HOMURA] 写入书库详情历史失败',
  historyBackWarn: '[HOMURA] 返回书架历史失败',
  historyClearWarn: '[HOMURA] 清除书库详情历史失败',
  historyReplaceWarn: '[HOMURA] 更新书库详情历史失败',
  scrollLockClass: 'collection-detail-scroll-locked',
  isCompact,
  isBlocked: () => props.blocked,
  isBusy: () => busy.value,
  isActive: () => !!activeId.value,
  isScrollLocked: () => !!collection.value,
  getActiveId: () => activeId.value,
  getCoverUrl: () => leadCoverUrl.value,
  getGhosts: collectGhostCovers,
  hasParentNavigation: () => !!(collection.value?.parentId && shelf.collectionsById.has(collection.value.parentId)),
  canDismissWhenBackIdle: () => !pendingShelfDialog.value,
  canStartPredictiveBack: () => !collection.value?.parentId && !selecting.value && !moreMenuOpen.value && !sortMenuOpen.value,
  onDetailChange: open => emit('detail-change', open),
  onFlightStart: hideCardStack,
  onFlightEnd: restoreHiddenStack,
  onBeforeEnter: id => {
    moreMenuOpen.value = false;
    sortMenuOpen.value = false;
    cancelTouchCandidate();
    closeSelection();
    resetSearchState();
    resetScrollHeader();
    activeId.value = id;
  },
  onAfterEnterTick: () => observeLoadMore(),
  onBeforeDismissBack: () => {
    if (sortMenuOpen.value) {
      sortMenuOpen.value = false;
      return true;
    }
    if (moreMenuOpen.value) {
      moreMenuOpen.value = false;
      return true;
    }
    if (selecting.value) {
      closeSelection();
      return true;
    }
    return false;
  },
  onBeforeGestureStart: () => {
    moreMenuOpen.value = false;
    sortMenuOpen.value = false;
  },
  onBeforeClose: () => {
    moreMenuOpen.value = false;
    sortMenuOpen.value = false;
    cancelTouchCandidate();
    closeSelection();
  },
  onClosed: () => {
    cancelTouchCandidate();
    moreMenuOpen.value = false;
    sortMenuOpen.value = false;
    closeSelection();
    resetSearchState();
    resetScrollHeader();
    activeId.value = null;
  },
  onBackFallback: () => {
    const parentId = collection.value?.parentId;
    if (parentId && shelf.collectionsById.has(parentId)) {
      navigateToCollection(parentId, false);
      return true;
    }
    return false;
  },
  onHistoryRestore: id => {
    if (id && shelf.collectionsById.has(id)) {
      if (activeId.value) navigateToCollection(id, false);
      else detailSurface.enter(id, false);
    } else if (activeId.value) {
      detailSurface.closeToCover();
    }
  }
});

const {
  preparing,
  settled,
  returning,
  heldCover,
  dismissBack,
  leaveDetail,
  canUsePredictiveBack,
  onPredictiveBack
} = detailSurface;

function open(id: string, cover: HTMLElement | null = null, focusTarget: HTMLElement | null = null) {
  if (!shelf.collectionsById.has(id) || props.blocked) return;
  if (activeId.value) {
    navigateToCollection(id);
    return;
  }
  detailSurface.openWithHistory(id, cover, focusTarget);
}

function navigateToCollection(id: string, pushHistory = true) {
  if (!shelf.collectionsById.has(id) || id === activeId.value || returning.value) return;
  detailSurface.stopCoverFlight();
  cancelTouchCandidate();
  moreMenuOpen.value = false;
  sortMenuOpen.value = false;
  closeSelection();
  resetSearchState();
  resetScrollHeader();
  detailSurface.clearHeldCover();
  activeId.value = id;
  if (pushHistory) detailSurface.pushHistoryId(id);
  pageEl.value?.scrollTo({ top: 0, behavior: 'smooth' });
}

function openSubCollection(id: string) {
  navigateToCollection(id, true);
}

// 顶栏滚动、胶囊动效与交互操作
function resetScrollHeader() {
  headerScrolled.value = false;
  showCompactTitle.value = false;
}

function onPageScroll() {
  const page = pageEl.value;
  if (!page) {
    resetScrollHeader();
    return;
  }
  headerScrolled.value = page.scrollTop > 12;
  const titleRect = heroTitleEl.value?.getBoundingClientRect();
  const barRect = headerBarEl.value?.getBoundingClientRect();
  showCompactTitle.value = !!(titleRect && barRect && titleRect.bottom < barRect.bottom);
}

function resetSearchState() {
  isComposing.value = false;
  draftQuery.value = '';
  query.value = '';
  searchOpen.value = false;
}

function hideToolTooltip() {
  hoveredTooltip?.classList.remove('is-tooltip-hovered');
  hoveredTooltip = null;
}

function onToolPointerDown(event: PointerEvent) {
  if (event.pointerType !== 'mouse') return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  hideToolTooltip();
}

function onToolPointerMove(event: PointerEvent) {
  if (!event.isTrusted || event.pointerType !== 'mouse'
    || (event.clientX === pointerX && event.clientY === pointerY)) return;
  pointerX = event.clientX;
  pointerY = event.clientY;
  if (pillMorphing.value) return;
  const tooltip = (event.target as Element).closest<HTMLElement>('.shelf-tool-tooltip');
  if (tooltip === hoveredTooltip) return;
  hideToolTooltip();
  hoveredTooltip = tooltip;
  hoveredTooltip?.classList.add('is-tooltip-hovered');
}

function openSearch() {
  const field = searchFieldEl.value;
  if (!field) return;
  sortMenuOpen.value = false;
  moreMenuOpen.value = false;
  searchOpen.value = true;
  // 在点击回调内聚焦，保留 iOS 唤起软键盘所需的用户手势。
  field.inert = false;
  searchInputEl.value?.focus({ preventScroll: true });
}

async function closeSearch(restoreFocus = false) {
  searchOpen.value = false;
  if (restoreFocus) {
    await nextTick();
    if (!searchOpen.value) searchButtonRef.value?.button?.focus({ preventScroll: true });
  }
}

function clearSearch() {
  hideToolTooltip();
  isComposing.value = false;
  draftQuery.value = '';
  query.value = '';
  searchInputEl.value?.focus({ preventScroll: true });
}

function onSearchCompositionStart() {
  isComposing.value = true;
}

function onSearchCompositionEnd(event: CompositionEvent) {
  isComposing.value = false;
  const value = (event.target as HTMLInputElement).value;
  draftQuery.value = value;
  query.value = value;
}

function onSearchInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  draftQuery.value = value;
  // IME 组词未上屏期间暂缓触发过滤，避免输入拼音时列表闪空。
  if (isComposing.value || (event as InputEvent).isComposing) return;
  query.value = value;
}

function onSearchFocusOut(event: FocusEvent) {
  const field = event.currentTarget as HTMLElement;
  if (!(event.relatedTarget instanceof Node) || !field.contains(event.relatedTarget)) {
    if (!hasActiveQuery.value) void closeSearch();
  }
}

function onSearchKeydown(event: KeyboardEvent) {
  if (isComposing.value || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    // 两段式 Esc：有词先清空并保留焦点，空词再收起搜索框。
    if (draftQuery.value || query.value) {
      clearSearch();
    } else {
      void closeSearch(true);
    }
    return;
  }
  if (event.key === 'Enter' && event.target === searchInputEl.value) {
    event.preventDefault();
    event.stopPropagation();
    if (hasActiveQuery.value) searchInputEl.value?.blur();
    else void closeSearch(true);
  }
}

function onPagePointerDown(event: PointerEvent) {
  const target = event.target;
  if (moreMenuOpen.value && !(target instanceof Node && moreMenuWrapEl.value?.contains(target))) {
    moreMenuOpen.value = false;
  }
  if (sortMenuOpen.value && !(target instanceof Node && (sortMenuEl.value?.contains(target) || sortButtonRef.value?.button?.contains(target)))) {
    sortMenuOpen.value = false;
  }
}

function isEditableElement(target: EventTarget | null) {
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || (target instanceof HTMLElement && target.isContentEditable);
}

function onKeydown(event: KeyboardEvent) {
  if (!activeId.value || props.blocked || event.defaultPrevented || document.querySelector('dialog[open]')) return;
  if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'a') {
    if (selecting.value && !busy.value && !isEditableElement(event.target)) {
      event.preventDefault();
      selectAll();
    }
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'f') {
    if (!selecting.value) {
      event.preventDefault();
      openSearch();
    }
    return;
  }
  if (event.key !== 'Escape') return;
  if (sortMenuOpen.value) {
    sortMenuOpen.value = false;
    sortButtonRef.value?.button?.focus({ preventScroll: true });
    event.preventDefault();
    return;
  }
  if (moreMenuOpen.value) {
    moreMenuOpen.value = false;
    moreBtnEl.value?.focus({ preventScroll: true });
    event.preventDefault();
    return;
  }
  if (selecting.value) {
    closeSelection();
    event.preventDefault();
    return;
  }
  if (dismissBack()) event.preventDefault();
}

async function perform(action: () => Promise<unknown>) {
  if (busy.value || props.blocked || returning.value) return;
  busy.value = true;
  try {
    await action();
  } catch (error) {
    console.warn('[HOMURA] 书库操作失败', error);
    toast.error((error as Error)?.message || t('合集操作失败，请重试'), { id: 'collection-detail-error' });
  } finally {
    busy.value = false;
  }
}

function readResumeBook() {
  const target = resumeTargetBook.value;
  if (!target || busy.value) return;
  emit('read', target.id, heroCoverEl.value);
}

function onBookCardOpen(id: string, cover: HTMLElement | null) {
  if (selecting.value) {
    selectedIds.value = selectedIds.value.includes(id)
      ? selectedIds.value.filter(item => item !== id)
      : [...selectedIds.value, id];
    return;
  }
  emit('read', id, cover);
}

function onListRowClick(id: string, event: MouseEvent) {
  const row = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const cover = row?.querySelector<HTMLElement>('[data-book-cover]') ?? null;
  onBookCardOpen(id, cover);
}

function onListDetailClick(id: string, event: MouseEvent) {
  const triggerBtn = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  const itemEl = triggerBtn?.closest<HTMLElement>('[data-book-id]');
  const cover = itemEl?.querySelector<HTMLElement>('[data-book-cover]') ?? null;
  emit('book-detail', id, cover, triggerBtn);
}

function bookRowPercent(item: Book): number | null {
  const info = shelf.progressInfoFor(item.id);
  if (info && typeof info.percent === 'number') return info.percent;
  const rec = shelf.progressMap[item.id];
  if (typeof rec?.ratio === 'number' && Number.isFinite(rec.ratio)) return Math.max(0, Math.min(100, Math.round(rec.ratio * 100)));
  return null;
}

function bookRowMeta(item: Book): string {
  const parts: string[] = [];
  const fmt = resolveBookFormat(item);
  const fmtLabel = fmt === 'markdown' ? 'MD' : fmt === 'images' ? t('图片文件夹') : fmt?.toUpperCase() || '';
  if (fmtLabel) parts.push(fmtLabel);
  if (typeof item.size === 'number' && item.size > 0) parts.push(formatBytes(item.size));
  const last = formatDateStamp(shelf.progressMap[item.id]?.updatedAt ?? item.lastReadAt);
  if (last) parts.push(`${t('上次阅读')} ${last}`);
  return parts.join(' · ');
}

function bookRowLayoutChips(item: Book): string[] {
  const rec = shelf.progressMap[item.id] as (Record<string, unknown> & { layout?: Record<string, unknown> }) | undefined;
  const layout = rec?.layout ?? rec;
  if (!layout) return [];
  const fmt = resolveBookFormat(item);
  const isManga = item.type === 'manga' || fmt === 'pdf';
  const chips: string[] = [];
  if (!isManga && typeof layout.verticalText === 'boolean') {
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
  if (!isManga && typeof layout.fontSize === 'number' && Number.isFinite(layout.fontSize)) {
    chips.push(`${Math.round(layout.fontSize)} px`);
  }
  if (!isManga && typeof layout.fontFamily === 'string' && layout.fontFamily) {
    const info = resolveFontLabel(layout.fontFamily);
    chips.push(info.translate ? t(info.text) : info.text);
  }
  return chips;
}

async function importIntoCollection() {
  const current = collection.value;
  if (busy.value || props.importing || !current) return;
  moreMenuOpen.value = false;
  const options: ShelfMoveOption[] = [
    {
      value: 'files',
      title: t('选择文件'),
      subtitle: t('EPUB、CBZ、PDF 等'),
      icon: 'upload_file',
      kind: 'action'
    }
  ];
  if (canPickFolder) {
    options.push({
      value: 'folder',
      title: t('导入文件夹'),
      subtitle: t('图片目录会合并为一本漫画'),
      icon: 'folder_open',
      kind: 'action'
    });
  }
  const choice = await askShelfDialog({
    kind: 'move',
    intent: 'import',
    title: t('导入到此合集'),
    message: current.title || t('未命名合集'),
    options
  });
  if (busy.value || props.importing || activeId.value !== current.id) return;
  if (choice === 'files') emit('import-files', current.id);
  else if (choice === 'folder') emit('import-folder', current.id);
}

function bookTriggerFromEvent(target: EventTarget | null): BookTrigger | null {
  const card = target instanceof Element ? target.closest<HTMLElement>('[data-book-id]') : null;
  const cover = card?.querySelector<HTMLElement>('[data-book-cover]');
  const id = card?.dataset.bookId;
  if (!card || !cover || !id) return null;
  return {
    id,
    card,
    cover,
    button: card instanceof HTMLButtonElement ? card : card.querySelector<HTMLElement>('.md-shelf-open, .collection-detail-list-row')
  };
}

function hitsCover(cover: HTMLElement, x: number, y: number) {
  const rect = cover.getBoundingClientRect();
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

function cancelTouchCandidate() {
  if (touchTimer !== null) {
    window.clearTimeout(touchTimer);
    touchTimer = null;
  }
  window.removeEventListener('touchmove', onBookTouchMove);
  window.removeEventListener('touchstart', onAdditionalTouch);
  window.removeEventListener('touchend', onBookTouchEnd);
  window.removeEventListener('touchcancel', onBookTouchCancel);
  touchContext = null;
}

function armClickGuard(target: HTMLElement | null = null) {
  swallowClick = true;
  swallowClickTarget = target;
  if (swallowClickTimer !== null) window.clearTimeout(swallowClickTimer);
  swallowClickTimer = window.setTimeout(() => {
    swallowClick = false;
    swallowClickTarget = null;
    swallowClickTimer = null;
  }, 500);
}

function onDocumentClick(event: MouseEvent) {
  if (!swallowClick) return;
  if (swallowClickTarget && (!(event.target instanceof Node) || !swallowClickTarget.contains(event.target))) return;
  swallowClick = false;
  swallowClickTarget = null;
  if (swallowClickTimer !== null) {
    window.clearTimeout(swallowClickTimer);
    swallowClickTimer = null;
  }
  event.preventDefault();
  event.stopPropagation();
}

function onBookTouchStart(event: TouchEvent) {
  if (selecting.value || busy.value || event.touches.length !== 1) return;
  const triggerItem = bookTriggerFromEvent(event.target);
  if (!triggerItem) return;

  const touch = event.touches[0];
  if (triggerItem.card.classList.contains('md-shelf-card') && !hitsCover(triggerItem.cover, touch.clientX, touch.clientY)) return;

  cancelTouchCandidate();
  touchContext = {
    trigger: triggerItem,
    identifier: touch.identifier,
    startX: touch.clientX,
    startY: touch.clientY,
    held: false
  };
  window.addEventListener('touchmove', onBookTouchMove, { passive: false });
  window.addEventListener('touchstart', onAdditionalTouch, { passive: true });
  window.addEventListener('touchend', onBookTouchEnd, { passive: false });
  window.addEventListener('touchcancel', onBookTouchCancel, { passive: false });
  touchTimer = window.setTimeout(() => {
    touchTimer = null;
    if (!touchContext) return;
    touchContext.held = true;
    try { navigator.vibrate?.(12); } catch {}
  }, TOUCH_HOLD_DELAY);
}

function onBookTouchMove(event: TouchEvent) {
  if (!touchContext) return;
  if (event.touches.length !== 1) {
    cancelTouchCandidate();
    return;
  }
  const touch = event.touches[0];
  if (!touch || touch.identifier !== touchContext.identifier) return;
  const distance = Math.hypot(touch.clientX - touchContext.startX, touch.clientY - touchContext.startY);
  if (distance > TOUCH_HOLD_CANCEL_DISTANCE) cancelTouchCandidate();
}

function onAdditionalTouch(event: TouchEvent) {
  if (event.touches.length > 1) cancelTouchCandidate();
}

function onBookTouchEnd(event: TouchEvent) {
  const context = touchContext;
  if (!context || !Array.from(event.changedTouches).some(touch => touch.identifier === context.identifier)) return;
  cancelTouchCandidate();
  if (context.held && !selecting.value && !busy.value && context.trigger.cover.isConnected) {
    event.preventDefault();
    armClickGuard(context.trigger.card);
    emit('book-detail', context.trigger.id, context.trigger.cover, context.trigger.button);
  }
}

function onBookTouchCancel() {
  cancelTouchCandidate();
}

function onGridContextMenu(event: MouseEvent) {
  if (selecting.value) return;
  const item = bookTriggerFromEvent(event.target);
  if (!item) return;
  event.preventDefault();
  // 触屏长按触发的系统 contextmenu 交给同一条长按手势处理，避免重复弹出。
  if (touchContext || swallowClick || (event as PointerEvent).pointerType === 'touch') return;
  emit('book-detail', item.id, item.cover, item.button);
}

function onGridKeydown(event: KeyboardEvent) {
  if (selecting.value || (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))) return;
  const item = bookTriggerFromEvent(event.target);
  if (!item) return;
  event.preventDefault();
  emit('book-detail', item.id, item.cover, item.button);
}

function onBookDrag(event: DragEvent, id: string) {
  const ids = selectedIds.value.includes(id) ? selectedIds.value : [id];
  event.dataTransfer?.setData('application/x-homura-books', JSON.stringify(ids));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}

function moveDropped(ids: string[], target: string | null) {
  return perform(async () => {
    await shelf.moveBooks(ids, target);
    const targetTitle = target ? (shelf.collectionsById.get(target)?.title || t('未命名合集')) : '';
    closeSelection();
    toast.success(target ? t('已移动到「{0}」', { 0: targetTitle }) : t('已移出合集'));
  });
}

function onBackDragOver(event: DragEvent) {
  if (Array.from(event.dataTransfer?.types || []).includes('application/x-homura-books')) {
    event.preventDefault();
    dragOverBack.value = true;
  }
}

function onBackDrop(event: DragEvent) {
  dragOverBack.value = false;
  if (!Array.from(event.dataTransfer?.types || []).includes('application/x-homura-books')) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    const ids = JSON.parse(event.dataTransfer!.getData('application/x-homura-books'));
    if (Array.isArray(ids)) void moveDropped(ids.filter((id): id is string => typeof id === 'string'), collection.value?.parentId ?? null);
  } catch (err) {
    console.warn('[HOMURA] 拖动书本失败', err);
  }
}

async function moveSelection() {
  const current = collection.value;
  if (!current || !selectedIds.value.length || selectedCollectionIds.value.length || busy.value) return;

  const parent = current.parentId ? shelf.collectionsById.get(current.parentId) ?? null : null;
  const options: ShelfMoveOption[] = [
    {
      value: '',
      title: t('书架首页'),
      subtitle: t('移出当前合集'),
      icon: 'local_library',
      kind: 'home'
    }
  ];

  if (parent) {
    const grandParent = parent.parentId ? shelf.collectionsById.get(parent.parentId) : null;
    const grandParentPath = grandParent ? collectionPath(grandParent, shelf.collectionsById) : '';
    options.push({
      value: parent.id,
      title: parent.title || t('未命名合集'),
      subtitle: grandParentPath ? `${t('上一级')} · ${grandParentPath}` : t('上一级'),
      collectionId: parent.id,
      bookCount: (shelf.branchBooks.get(parent.id) ?? []).length,
      kind: 'collection'
    });
  }

  for (const item of shelf.collections
    .filter(entry => entry.id !== current.id && entry.id !== parent?.id)
    .sort(compareBookTitles)) {
    const itemParent = item.parentId ? shelf.collectionsById.get(item.parentId) : null;
    const parentPath = itemParent ? collectionPath(itemParent, shelf.collectionsById) : '';
    options.push({
      value: item.id,
      title: item.title || t('未命名合集'),
      subtitle: parentPath || undefined,
      collectionId: item.id,
      bookCount: (shelf.branchBooks.get(item.id) ?? []).length,
      kind: 'collection'
    });
  }

  const target = await askShelfDialog({
    kind: 'move',
    title: t('移动到合集'),
    message: t('将选中的 {0} 本书移动到：', { 0: selectedIds.value.length }),
    moveBookIds: [...selectedIds.value],
    currentCollectionTitle: current.title || undefined,
    allowCreateCollection: true,
    createParentId: current.id,
    options
  });

  if (typeof target === 'string') {
    await perform(async () => {
      await shelf.moveBooks([...selectedIds.value], target || null);
      const targetTitle = target ? (shelf.collectionsById.get(target)?.title || t('未命名合集')) : '';
      closeSelection();
      toast.success(target ? t('已移动到「{0}」', { 0: targetTitle }) : t('已移出合集'));
    });
  } else if (target === true) {
    closeSelection();
  }
}

function removeSelectionFromCollection() {
  const current = collection.value;
  if (!current || !selectedIds.value.length || selectedCollectionIds.value.length || busy.value) return;
  const ids = [...selectedIds.value];
  const target = current.parentId ?? null;
  return perform(async () => {
    await shelf.moveBooks(ids, target);
    closeSelection();
    toast.success(t('已移出合集'));
  });
}


async function deleteSelected() {
  const bookCount = selectedIds.value.length;
  const collectionCount = selectedCollectionIds.value.length;
  if ((!bookCount && !collectionCount) || busy.value) return;
  const changes: string[] = [];
  if (bookCount) changes.push(t('删除选中的 {0} 本作品、应用内存档与阅读记录', { 0: bookCount }));
  if (collectionCount) {
    const hasChildren = shelf.collections.some(item => item.parentId && selectedCollectionIds.value.includes(item.parentId));
    changes.push(t(hasChildren ? '删除选中的 {0} 个合集（直接收录的作品移回主页，子合集提升一级）' : '删除选中的 {0} 个合集（合集内作品会移回主页）', { 0: collectionCount }));
  }
  const confirmed = await askShelfDialog({
    kind: 'confirm',
    intent: 'delete',
    removesFiles: bookCount > 0,
    title: collectionCount && !bookCount ? t('删除合集') : bookCount && !collectionCount ? t('删除书本') : t('删除所选内容'),
    message: t('将{0}。此操作无法撤销。', { 0: changes.join('；') }),
    confirmLabel: t('确认删除')
  });
  if (confirmed !== true) return;
  const bookIds = [...selectedIds.value];
  const collectionIds = [...selectedCollectionIds.value];
  await perform(async () => {
    for (const id of bookIds) await shelf.removeBook(id);
    for (const id of collectionIds) await shelf.deleteCollection(id);
    closeSelection();
    if (bookIds.length && collectionIds.length) {
      toast.success(t('已删除所选内容'));
    } else if (collectionIds.length) {
      toast.success(t('已删除 {0} 个合集', { 0: collectionIds.length }));
    } else if (bookIds.length) {
      toast.success(t('已删除 {0} 本作品', { 0: bookIds.length }));
    }
  });
}

function renameCurrentCollection() {
  const item = collection.value;
  if (!item) return;
  return perform(async () => {
    const title = await askShelfDialog({
      kind: 'name',
      intent: 'rename',
      title: t('重命名合集'),
      initialName: item.title,
      validate: name => collectionNameError(name, shelf.collections, item.id, item.parentId)
    });
    if (typeof title === 'string') {
      await shelf.renameCollection(item.id, title);
      toast.success(t('已重命名合集'));
    }
  });
}

function createSubCollection() {
  const parentId = collection.value?.id;
  if (!parentId) return;
  return perform(async () => {
    const title = await askShelfDialog({
      kind: 'name',
      title: t('新建子合集'),
      initialName: availableCollectionName(t('新建合集'), shelf.collections, parentId),
      validate: name => collectionNameError(name, shelf.collections, null, parentId)
    });
    if (typeof title === 'string') {
      await shelf.createCollection(title, parentId);
      toast.success(t('已创建子合集'));
    }
  });
}

async function deleteCurrentCollection() {
  const item = collection.value;
  if (!item) return;
  let deleted = false;
  const hasChildren = shelf.collections.some(child => child.parentId === item.id);
  await perform(async () => {
    const confirmed = await askShelfDialog({
      kind: 'confirm',
      intent: 'delete',
      title: t('删除合集'),
      message: t('将{0}。此操作无法撤销。', {
        0: t(hasChildren ? '删除选中的 {0} 个合集（直接收录的作品移回主页，子合集提升一级）' : '删除选中的 {0} 个合集（合集内作品会移回主页）', { 0: 1 })
      }),
      confirmLabel: t('确认删除')
    });
    if (confirmed !== true) return;
    await shelf.deleteCollection(item.id);
    deleted = true;
  });
  if (deleted) {
    toast.success(t('已删除合集'));
    const parentId = item.parentId;
    if (detailSurface.readHistoryId() === item.id) dismissBack();
    else if (parentId && shelf.collectionsById.has(parentId)) navigateToCollection(parentId, false);
    else detailSurface.closeToCover();
  }
}

function onMenuImport() {
  moreMenuOpen.value = false;
  importIntoCollection();
}

function onMenuRename() {
  moreMenuOpen.value = false;
  return renameCurrentCollection();
}

function onMenuCreateSub() {
  moreMenuOpen.value = false;
  return createSubCollection();
}

function onMenuDelete() {
  moreMenuOpen.value = false;
  return deleteCurrentCollection();
}

function observeLoadMore() {
  if (!loadMoreObserver) {
    loadMoreObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        if (renderLimit.value < displayBooks.value.length) {
          renderLimit.value += RENDER_STEP;
          void nextTick(observeLoadMore);
        }
      }
    }, { rootMargin: '900px 0px' });
  }
  loadMoreObserver.disconnect();
  if (loadMoreSentinel.value && renderedBooks.value.length < displayBooks.value.length) {
    loadMoreObserver.observe(loadMoreSentinel.value);
  }
}

watch(pillMode, mode => {
  hideToolTooltip();
  if (mode !== 'tools') expandedField.value = mode;
  const toolbar = headerToolbarEl.value;
  if (!toolbar) return;
  cancelPillSpring?.();
  cancelPillSpring = null;
  pillSpring.target = mode === 'tools' ? 0 : 1;
  const property = '--collection-pill-spring-progress';
  if (prefersReducedMotion() || (pillSpring.pos === pillSpring.target && !pillSpring.vel)) {
    snapAxes([pillSpring]);
    toolbar.style.removeProperty(property);
    pillMorphing.value = false;
    return;
  }

  pillMorphing.value = true;
  const paint = () => {
    const progress = Math.min(1, Math.max(0, pillSpring.pos));
    toolbar.style.setProperty(property, String(progress));
  };
  paint();
  cancelPillSpring = runSpring([pillSpring], paint, () => {
    cancelPillSpring = null;
    toolbar.style.removeProperty(property);
    pillMorphing.value = false;
  }, { damping: 0.94 });
});

watch(searchOpen, (open, _, onCleanup) => {
  if (!open) return;
  function dismissOutside(event: PointerEvent) {
    if (event.target instanceof Node && !pillTrackEl.value?.contains(event.target)) {
      if (hasActiveQuery.value) searchInputEl.value?.blur();
      else void closeSearch();
    }
  }
  document.addEventListener('pointerdown', dismissOutside, true);
  onCleanup(() => document.removeEventListener('pointerdown', dismissOutside, true));
});

watch(selecting, async nextSelecting => {
  const restoreFocus = selectionDockEl.value?.contains(document.activeElement);
  if (nextSelecting) {
    searchOpen.value = false;
    sortMenuOpen.value = false;
  }
  await nextTick();
  if (selecting.value !== nextSelecting) return;
  if (nextSelecting) {
    selectionDockEl.value?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
  } else if (restoreFocus) {
    selectionButtonRef.value?.button?.focus({ preventScroll: true });
  }
});

watch(displayBooks, list => {
  const ids = new Set(list.map(book => book.id));
  selectedIds.value = selectedIds.value.filter(id => ids.has(id));
});

watch(childCollections, list => {
  const ids = new Set(list.map(child => child.id));
  selectedCollectionIds.value = selectedCollectionIds.value.filter(id => ids.has(id));
});

watch([activeId, query, sortKey], () => {
  renderLimit.value = INITIAL_RENDER_LIMIT;
  void nextTick(observeLoadMore);
});
watch([renderedBooks, viewMode, settled], ([list, mode, isSettled]) => {
  if (mode !== 'list' || !isSettled) return;
  for (const item of list.slice(0, 32)) requestBookCover(item);
}, { immediate: true });
watch(loadMoreSentinel, observeLoadMore, { flush: 'post' });
watch(collection, value => {
  if (activeId.value && !value && !returning.value && !busy.value) detailSurface.closeToCover();
});
watch(() => shelf.collections, () => {
  if (!activeId.value && !props.blocked && detailSurface.readHistoryId()) detailSurface.restoreFromHistory();
});

onMounted(() => {
  document.addEventListener('click', onDocumentClick, true);
  window.addEventListener('keydown', onKeydown);
});

onBeforeUnmount(() => {
  if (swallowClickTimer !== null) window.clearTimeout(swallowClickTimer);
  cancelTouchCandidate();
  cancelPillSpring?.();
  cancelBooksHeightAnim();
  document.removeEventListener('click', onDocumentClick, true);
  window.removeEventListener('keydown', onKeydown);
  loadMoreObserver?.disconnect();
  loadMoreObserver = null;
});

defineExpose({ open, dismissBack, leaveDetail, canUsePredictiveBack, onPredictiveBack });
</script>

<style scoped>
:global(html.collection-detail-scroll-locked) { overflow-y: hidden; scrollbar-gutter: auto; }
.collection-detail-layer { position: fixed; inset: 0; z-index: 42; isolation: isolate; }
.collection-detail-layer.is-preparing { visibility: hidden; }
.collection-detail-scrim {
  position: absolute;
  inset: 0;
  z-index: 0;
  background: color-mix(in oklab, var(--md-shadow-color) 10%, transparent);
  opacity: 0;
  pointer-events: none;
}
[data-mode="dark"] .collection-detail-scrim {
  background: color-mix(in oklab, var(--md-shadow-color) 28%, transparent);
}
.collection-detail-clip-frame, .collection-detail-clip, .collection-detail-surface, .collection-detail-page { position: absolute; inset: 0; }
.collection-detail-clip-frame { z-index: 1; }
.collection-detail-layer:not(.is-settled) .collection-detail-clip { will-change: clip-path; }
.collection-detail-surface { background: var(--md-surface-low); pointer-events: none; }

.collection-detail-page {
  --collection-detail-gutter: 32px;
  --collection-detail-width: 960px;
  --collection-header-top: max(var(--homura-safe-top, 0px), var(--homura-window-titlebar-inset, 0px), 24px);
  --collection-header-bottom: 16px;
  --collection-header-row: 44px;
  --collection-header-height: calc(var(--collection-header-top) + var(--collection-header-row) + var(--collection-header-bottom));
  --collection-inset-start: max(var(--collection-detail-gutter), env(safe-area-inset-left));
  --collection-inset-end: max(var(--collection-detail-gutter), env(safe-area-inset-right));
  container: collection-detail / inline-size;
  color: var(--md-on-surface);
  overflow: auto;
  overscroll-behavior: contain;
  overflow-anchor: none;
  opacity: 0;
}
@media (min-width: 900px) {
  .collection-detail-page {
    scrollbar-width: none;
    -ms-overflow-style: none;
  }
  .collection-detail-page::-webkit-scrollbar {
    display: none;
    width: 0;
    height: 0;
  }
}
.collection-detail-layer.is-settled .collection-detail-page { opacity: 1; }

.collection-detail-masthead {
  position: relative;
  z-index: 2;
  isolation: isolate;
  overflow: visible;
  margin-top: calc(var(--collection-header-height) * -1);
  padding-top: var(--collection-header-height);
}

.collection-detail-backdrop {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: clip;
  contain: paint;
  pointer-events: none;
}

.collection-detail-wash {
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
.collection-detail-wash-scrim {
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
html[data-platform="android"] .collection-detail-wash {
  filter: blur(8px) saturate(1.2);
}

.collection-detail-expressive-shape {
  position: absolute;
  z-index: -1;
  top: -56px;
  right: max(-64px, calc(50% - 560px));
  width: 280px;
  height: 280px;
  color: var(--md-secondary-container);
  opacity: 0.36;
  transform: rotate(14deg);
  pointer-events: none;
  user-select: none;
}
[data-mode="dark"] .collection-detail-expressive-shape {
  opacity: 0.18;
}

.collection-detail-header-bar {
  position: sticky;
  top: 0;
  z-index: 12;
  pointer-events: none;
}

.collection-detail-header-bar::before {
  content: '';
  position: absolute;
  inset: 0 0 -12px;
  z-index: -1;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(
    to bottom,
    color-mix(in oklab, var(--md-surface-low) 78%, transparent),
    color-mix(in oklab, var(--md-surface-low) 36%, transparent) 65%,
    transparent
  );
  -webkit-backdrop-filter: blur(16px);
  backdrop-filter: blur(16px);
  -webkit-mask-image: linear-gradient(to bottom, var(--md-surface) 45%, transparent 100%);
  mask-image: linear-gradient(to bottom, var(--md-surface) 45%, transparent 100%);
  transition: opacity 200ms var(--md-ease-decelerate);
}

.collection-detail-header-bar.is-scrolled::before {
  opacity: 1;
}

html[data-android-webview] .collection-detail-header-bar::before {
  background: linear-gradient(var(--md-surface-low), transparent);
  -webkit-backdrop-filter: none;
  backdrop-filter: none;
  -webkit-mask-image: none;
  mask-image: none;
}

.collection-detail-header,
.collection-detail-hero,
.collection-detail-body {
  max-width: var(--collection-detail-width);
  margin-inline: auto;
  padding-inline: var(--collection-inset-start) var(--collection-inset-end);
}

.collection-detail-header {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: var(--collection-header-height);
  padding-top: var(--collection-header-top);
  padding-bottom: var(--collection-header-bottom);
  box-sizing: border-box;
}

.collection-detail-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
}

.collection-detail-nav:not([inert]) .collection-detail-back,
.collection-detail-nav:not([inert]) .collection-detail-crumb-link {
  pointer-events: auto;
}

.collection-detail-back {
  display: inline-flex;
  align-items: center;
  flex: none;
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
.collection-detail-back.is-drop-target {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-back:hover {
    background: var(--md-surface-container);
    color: var(--md-on-surface);
  }
}
.collection-detail-back:active {
  background: var(--md-surface-high);
  color: var(--md-on-surface);
  border-radius: 12px;
  transform: scale(0.97);
}

.collection-detail-compact-title {
  min-width: 0;
  margin-inline-start: 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
  color: var(--md-on-surface);
  opacity: 0;
  transform: translateY(4px);
  transition:
    opacity 180ms var(--md-ease-decelerate),
    transform 220ms var(--md-ease-expressive);
}

.collection-detail-compact-title.is-visible {
  opacity: 1;
  transform: translateY(0);
}

.collection-detail-breadcrumbs {
  display: flex;
  align-items: center;
  gap: 2px;
  min-width: 0;
  overflow: hidden;
  font-size: 13px;
  color: var(--md-on-surface-variant);
}

.collection-detail-crumb-sep {
  flex: none;
  opacity: 0.48;
}

.collection-detail-crumb-link,
.collection-detail-crumb-current {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.collection-detail-crumb-link {
  padding: 4px 8px;
  border-radius: 999px;
  transition: background-color 150ms var(--md-ease-decelerate), color 150ms var(--md-ease-decelerate);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-crumb-link:hover {
    background: var(--md-surface-container);
    color: var(--md-on-surface);
  }
}

.collection-detail-crumb-current {
  padding-inline: 6px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.collection-detail-books-head {
  --collection-pill-height: 36px;
  --collection-pill-pad: 3px;
  --collection-pill-btn-w: 34px;
  --collection-pill-btn-h: 30px;
  --collection-tool-size: 36px;
  --collection-tool-gap: 2px;
  --collection-pill-rest: calc(var(--collection-tool-size) * 3 + var(--collection-tool-gap) * 2);
  --collection-pill-expanded-width: 300px;
  --collection-pill-width: calc(var(--collection-pill-rest) + (var(--collection-pill-expanded-width) - var(--collection-pill-rest)) * var(--collection-pill-progress));
  --collection-pill-target: 0;
  --collection-pill-progress: var(--collection-pill-target);
  --collection-tools-opacity: clamp(0, (0.43 - var(--collection-pill-progress)) / 0.43, 1);
  --collection-field-opacity: clamp(0, (var(--collection-pill-progress) - 0.57) / 0.43, 1);
  position: relative;
  z-index: 11;
}

.collection-detail-books-head.is-pill-expanded {
  --collection-pill-target: 1;
}

@media (prefers-reduced-motion: no-preference) {
  .collection-detail-books-head {
    --collection-pill-progress: var(--collection-pill-spring-progress, var(--collection-pill-target));
  }
}

.collection-detail-books-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  margin-inline-start: auto;
}

.collection-detail-pill-slot {
  position: relative;
  width: var(--collection-pill-rest);
  height: var(--collection-pill-height);
  flex: none;
}

.collection-detail-pill-track {
  position: absolute;
  z-index: 2;
  top: 0;
  right: 0;
  width: var(--collection-pill-expanded-width);
  height: var(--collection-pill-height);
  pointer-events: none;
}

.collection-detail-pill-surface {
  position: absolute;
  inset-block: 0;
  right: 0;
  width: calc(var(--collection-pill-rest) + (100% - var(--collection-pill-rest)) * var(--collection-pill-progress));
  border-radius: 9999px;
  background: var(--md-surface-container);
  opacity: var(--collection-pill-progress);
  transition: box-shadow var(--md-duration-short) var(--md-ease-emphasized), background-color var(--md-duration-short) var(--md-ease-emphasized);
}

html[data-mode="dark"][data-black="pure"]:not([data-surface-material="frosted"]) .collection-detail-books-head.is-pill-expanded .collection-detail-pill-surface {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
}

html:not([data-surface-material="frosted"]) .collection-detail-books-head.is-pill-expanded .collection-detail-pill-surface {
  box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--md-primary) 26%, var(--md-outline-variant));
}

.collection-detail-pill-content {
  container-type: inline-size;
  --collection-pill-clip-start: calc((100% - var(--collection-pill-rest)) * (1 - var(--collection-pill-progress)));
  position: absolute;
  inset: 0;
  clip-path: none;
}

.collection-detail-books-head.is-pill-expanded .collection-detail-pill-content,
.collection-detail-pill-track.is-morphing .collection-detail-pill-content {
  clip-path: inset(0 0 -40px var(--collection-pill-clip-start) round 18px 18px 0 0);
}

.collection-detail-pill-buttons,
.collection-detail-search-field,
.collection-detail-selection-field {
  position: absolute;
  inset-block: 0;
  display: flex;
  align-items: center;
}

.collection-detail-pill-buttons {
  right: 0;
  width: var(--collection-pill-rest);
  gap: var(--collection-tool-gap);
  padding: 0;
  box-sizing: border-box;
  opacity: var(--collection-tools-opacity);
}

.collection-detail-pill-buttons > :first-child :deep(.shelf-tool-tooltip-label) {
  left: 0;
  --tooltip-x: 0;
}

.collection-detail-pill-buttons:not([inert]),
.collection-detail-search-field:not([inert]),
.collection-detail-selection-field:not([inert]) {
  pointer-events: auto;
}

.collection-detail-pill-track.is-morphing .collection-detail-pill-buttons {
  filter: blur(calc((1 - var(--collection-tools-opacity)) * 5px));
}

.collection-detail-pill-track.is-morphing :deep(.shelf-tool-tooltip-label) {
  visibility: hidden;
  transition: none;
}

.collection-detail-search-field,
.collection-detail-selection-field {
  inset-inline: var(--collection-pill-clip-start) 0;
  opacity: 0;
}

.collection-detail-pill-track.is-morphing .collection-detail-selection-field {
  filter: blur(calc((1 - var(--collection-field-opacity)) * 5px));
}

html[data-macos-webkit] .collection-detail-pill-track.is-morphing .collection-detail-pill-buttons,
html[data-macos-webkit] .collection-detail-pill-track.is-morphing .collection-detail-selection-field {
  filter: none;
}

.collection-detail-pill-track .is-active-field {
  opacity: var(--collection-field-opacity);
}

.collection-detail-pill-tool {
  display: grid;
  width: var(--collection-tool-size);
  height: var(--collection-tool-size);
  flex: none;
  place-items: center;
  box-sizing: border-box;
  padding: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface-variant);
  transition:
    transform 200ms var(--md-ease-expressive),
    background-color 180ms var(--md-ease-decelerate),
    color 180ms var(--md-ease-decelerate);
}

@media (hover: hover) and (pointer: fine) {
  .collection-detail-pill-tool:not(:disabled, .is-active):hover {
    background: var(--md-surface-container);
    color: var(--md-on-surface);
  }
  .collection-detail-pill-tool.is-active:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-primary-container) 92%, transparent);
  }
}

.collection-detail-pill-tool:not(:disabled):active {
  transform: scale(0.94);
}

.collection-detail-pill-tool.is-active {
  background: color-mix(in oklab, var(--md-primary-container) 78%, transparent);
  color: var(--md-primary);
}

.collection-detail-pill-tool:disabled {
  opacity: 0.45;
}

.collection-detail-search-field {
  gap: 6px;
  padding-inline: 12px 3px;
}

.is-search-morph-hidden {
  opacity: 0;
}

.collection-detail-search-morph-icon {
  position: absolute;
  top: 50%;
  left: 12px;
  z-index: 2;
  display: grid;
  width: 18px;
  height: 18px;
  place-items: center;
  color: var(--md-on-surface-variant);
  opacity: 0;
  pointer-events: none;
}

.collection-detail-search-morph-icon.is-active {
  opacity: 1;
  transform: translate3d(calc((100cqi - 39px) * (1 - var(--collection-pill-progress))), -50%, 0);
  will-change: transform;
}

.collection-detail-search-icon {
  flex: none;
  color: var(--md-on-surface-variant);
}

.collection-detail-search-input {
  flex: 1;
  min-width: 0;
  -webkit-appearance: none;
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 500;
  caret-color: var(--md-primary);
}

.collection-detail-pill-track.is-morphing .collection-detail-search-input {
  caret-color: transparent;
}

.collection-detail-search-input::-webkit-search-cancel-button {
  -webkit-appearance: none;
  appearance: none;
}

.collection-detail-search-input::placeholder {
  color: var(--md-on-surface-variant);
}

.collection-detail-search-input:focus,
.collection-detail-search-input:focus-visible {
  outline: none;
}

.collection-detail-search-end {
  width: var(--collection-pill-btn-h);
  height: var(--collection-pill-btn-h);
}

.collection-detail-pill-buttons .collection-detail-pill-tool:focus-visible,
.collection-detail-search-end:focus-visible {
  outline-offset: -4px;
}

.collection-detail-hero {
  display: grid;
  grid-template-columns: 208px minmax(0, 1fr);
  align-items: center;
  gap: 24px 44px;
  padding-top: 12px;
  padding-bottom: 36px;
}

/* 叠层系列封面 */
.collection-detail-cover-stack {
  position: relative;
  width: 100%;
  min-width: 0;
  isolation: isolate;
}

.collection-detail-cover-ghost {
  position: absolute;
  inset: 0;
  z-index: -1;
  overflow: hidden;
  border-radius: 16px;
  background: var(--md-surface-high);
  opacity: 0;
  transform: translate(0, 0) rotate(0deg) scale(0.94);
  will-change: transform, opacity;
  pointer-events: none;
  transition:
    opacity 160ms var(--md-ease-accelerate),
    transform 180ms var(--md-ease-accelerate);
}
.collection-detail-cover-ghost img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  filter: saturate(0.88);
}
.collection-detail-cover-ghost.is-back-2 {
  z-index: -2;
}
.collection-detail-layer.is-settled:not(.is-returning) .collection-detail-cover-ghost.is-back-1 {
  opacity: 0.72;
  transform: translate(8px, 4px) rotate(3.2deg) scale(0.95);
  transition:
    opacity 260ms var(--md-ease-decelerate),
    transform 420ms var(--md-ease-expressive);
}
.collection-detail-layer.is-settled:not(.is-returning) .collection-detail-cover-ghost.is-back-2 {
  opacity: 0.42;
  transform: translate(16px, 8px) rotate(6.4deg) scale(0.9);
  transition:
    opacity 280ms var(--md-ease-decelerate) 55ms,
    transform 460ms var(--md-ease-expressive) 55ms;
}

.collection-detail-cover {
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
}
html[data-platform="android"] .collection-detail-cover {
  box-shadow: 0 8px 22px -10px color-mix(in oklab, var(--md-shadow-color-soft) 38%, transparent);
}
.collection-detail-cover img {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.collection-detail-cover-fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 16px;
  text-align: center;
}
.collection-detail-cover-fallback span {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  font-size: 13px;
  font-weight: 650;
  line-height: 1.48;
  text-wrap: balance;
  overflow-wrap: anywhere;
}

.collection-detail-identity,
.collection-detail-heading {
  min-width: 0;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}

.collection-detail-heading {
  width: 100%;
}

.collection-detail-eyebrow {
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

.collection-detail-source-pill {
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

.collection-detail-dot {
  opacity: 0.45;
  user-select: none;
}

.collection-detail-meta-item {
  overflow-wrap: anywhere;
}

.collection-detail-title {
  margin: 0;
  font-size: clamp(26px, 3.6cqi, 38px);
  line-height: 1.18;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--md-on-surface);
  text-wrap: pretty;
  overflow-wrap: anywhere;
}

.collection-detail-subtitle {
  margin: 10px 0 0;
  font-size: 15px;
  font-weight: 480;
  line-height: 1.45;
  color: var(--md-on-surface-variant);
  overflow-wrap: anywhere;
}

.collection-detail-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-top: 26px;
  width: 100%;
}

.collection-detail-secondary-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.collection-detail-read {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-width: 172px;
  max-width: 340px;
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
.collection-detail-read:not(:disabled):active {
  border-radius: 14px;
  transform: scale(0.965);
}

.collection-detail-read-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.collection-detail-position {
  padding-inline-start: 10px;
  border-inline-start: 1px solid color-mix(in oklab, var(--md-on-primary) 34%, transparent);
  font-size: 12.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  opacity: 0.92;
  overflow: hidden;
  text-overflow: ellipsis;
}

.collection-detail-icon-btn,
.collection-detail-tonal-btn {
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

.collection-detail-icon-btn {
  width: 48px;
  flex: none;
}

.collection-detail-tonal-btn {
  gap: 7px;
  padding-inline: 18px;
  white-space: nowrap;
  overflow: hidden;
}

.collection-detail-tonal-btn span {
  overflow: hidden;
  text-overflow: ellipsis;
}

.collection-detail-tonal-btn.is-active,
.collection-detail-icon-btn.is-active,
.collection-detail-icon-btn.is-open {
  border-radius: 15px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

@media (hover: hover) and (pointer: fine) {
  .collection-detail-icon-btn:not(:disabled):hover,
  .collection-detail-tonal-btn:not(:disabled):hover {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
  }
}

.collection-detail-icon-btn:not(:disabled):not(.is-active):not(.is-open):active,
.collection-detail-tonal-btn:not(:disabled):active {
  border-radius: 15px;
  transform: scale(0.94);
  background: var(--md-surface-high);
}
.collection-detail-icon-btn.is-active:not(:disabled):active,
.collection-detail-icon-btn.is-open:not(:disabled):active {
  transform: scale(0.94);
}

.collection-detail-more-wrap {
  position: relative;
  flex: none;
}

.collection-detail-menu {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 156px;
  padding: 5px;
  border-radius: 16px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  background: var(--md-surface);
  box-shadow: 0 4px 16px -4px color-mix(in oklab, var(--md-shadow-color-soft) 12%, transparent);
}

.collection-detail-menu-divider {
  height: 1px;
  margin: 2px 8px;
  background: color-mix(in oklab, var(--md-outline-variant) 45%, transparent);
}

.collection-detail-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  border-radius: 12px;
  color: var(--md-on-surface);
  font-size: 13.5px;
  font-weight: 520;
  text-align: start;
  white-space: nowrap;
  transition: background-color 140ms var(--md-ease-decelerate), transform 180ms var(--md-ease-expressive);
}
.collection-detail-menu-item:not(:disabled):active {
  transform: scale(0.98);
}
.collection-detail-menu-label {
  flex: 1;
}
.collection-detail-sort-menu {
  pointer-events: auto;
  left: calc(100% - var(--collection-pill-rest));
  right: auto;
  transform-origin: top left;
}
.collection-detail-sort-menu.collection-detail-menu-enter-active,
.collection-detail-sort-menu.collection-detail-menu-leave-active {
  transform-origin: top left;
}
.collection-detail-menu-item.is-selected {
  background: color-mix(in oklab, var(--md-primary-container) 78%, transparent);
  color: var(--md-on-primary-container);
}
.collection-detail-menu-check {
  flex: none;
  color: var(--md-primary);
}
.md-mobile-sheet-row.is-active {
  background: color-mix(in oklab, var(--md-primary-container) 56%, transparent);
  color: var(--md-on-primary-container);
}
.collection-detail-menu-item.is-danger {
  color: var(--md-error);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-menu-item:not(:disabled, .is-selected):hover {
    background: var(--md-surface-container);
  }
  .collection-detail-menu-item.is-danger:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-error) 10%, transparent);
  }
}

.collection-detail-menu-enter-active {
  transition: opacity 180ms var(--md-ease-decelerate), transform 260ms var(--md-ease-expressive);
  transform-origin: top right;
}
.collection-detail-menu-leave-active {
  pointer-events: none;
  transition: opacity 130ms var(--md-ease-accelerate), transform 140ms var(--md-ease-accelerate);
  transform-origin: top right;
}
.collection-detail-menu-enter-from,
.collection-detail-menu-leave-to {
  opacity: 0;
  transform: translateY(-6px) scale(0.94);
}

.collection-detail-body {
  display: flex;
  flex-direction: column;
  gap: 32px;
  padding-bottom: 56px;
}

.collection-detail-body.is-selecting {
  padding-bottom: calc(116px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
}

/* 底部悬浮双胶囊批量操作栏 */
.collection-detail-batch-dock {
  position: absolute;
  left: 50%;
  bottom: calc(20px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  z-index: 24;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 28px);
  transform: translateX(-50%);
  pointer-events: auto;
}

.collection-detail-batch-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 44px;
  padding: 0 14px 0 12px;
  border-radius: 999px;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  background: var(--md-surface);
  color: var(--md-on-surface);
  font-size: 13.5px;
  font-weight: 560;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 2px 10px -2px color-mix(in oklab, var(--md-shadow-color-soft) 10%, transparent);
  transition:
    background-color 160ms var(--md-ease-decelerate),
    transform 200ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-batch-status:hover {
    background: var(--md-surface-container);
  }
}
.collection-detail-batch-status:active {
  transform: scale(0.96);
}
.collection-detail-batch-status:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.collection-detail-batch-count {
  display: inline-block;
  min-width: 5em;
  text-align: start;
  font-variant-numeric: tabular-nums;
  overflow: hidden;
  text-overflow: ellipsis;
}

.collection-detail-batch-actions {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 44px;
  padding-inline: 4px;
  border-radius: 999px;
  border: 1px solid color-mix(in oklab, var(--md-primary) 14%, transparent);
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
  box-shadow: 0 2px 10px -2px color-mix(in oklab, var(--md-shadow-color-soft) 10%, transparent);
}

.collection-detail-batch-actions :deep(.shelf-tool-tooltip-label) {
  top: auto;
  bottom: calc(100% + 10px);
}

.collection-detail-batch-btn {
  display: grid;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 999px;
  color: var(--md-on-primary-container);
  transition: color 160ms var(--md-ease-decelerate), transform 180ms var(--md-ease-expressive);
}
.collection-detail-batch-btn::before {
  border-radius: 999px;
}
.collection-detail-batch-btn.is-active {
  color: var(--md-primary);
}
.collection-detail-batch-btn.is-danger {
  color: var(--md-error);
}
.collection-detail-batch-btn:disabled {
  opacity: 0.38;
}
.collection-detail-batch-btn:not(:disabled):active {
  transform: scale(0.92);
}

.collection-batch-dock-enter-active {
  transition:
    opacity 200ms var(--md-ease-decelerate),
    transform 300ms var(--md-ease-expressive);
}
.collection-batch-dock-leave-active {
  transition:
    opacity 150ms var(--md-ease-accelerate),
    transform 170ms var(--md-ease-accelerate);
}
.collection-batch-dock-enter-from,
.collection-batch-dock-leave-to {
  opacity: 0;
  transform: translate(-50%, 18px) scale(0.96);
}

.collection-detail-section {
  padding-top: 28px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

.collection-detail-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.collection-detail-section-head h2 {
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.03em;
  color: var(--md-on-surface-variant);
}

.collection-detail-percent {
  font-size: 26px;
  line-height: 1;
  font-weight: 720;
  letter-spacing: -0.03em;
  color: var(--md-primary);
  font-variant-numeric: tabular-nums;
}

.collection-detail-count-pill {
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

.collection-detail-m3-progress {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  height: 10px;
  margin-bottom: 22px;
}

.collection-detail-m3-progress-active {
  height: 100%;
  min-width: 10px;
  border-radius: 999px;
  background: var(--md-primary);
  transition: flex-grow 320ms var(--md-ease-expressive);
}

.collection-detail-m3-progress-track {
  position: relative;
  height: 100%;
  min-width: 10px;
  border-radius: 999px;
  background: var(--md-surface-container);
  transition: flex-grow 320ms var(--md-ease-expressive);
}

.collection-detail-m3-progress-stop {
  position: absolute;
  right: 3px;
  top: 50%;
  transform: translateY(-50%);
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--md-primary);
}

.collection-detail-metrics {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 12px;
  margin: 0;
}

.collection-detail-metric-chip {
  display: grid;
  grid-template-rows: auto auto;
  align-content: space-between;
  gap: 6px;
  min-width: 0;
  padding: 12px 14px 13px 16px;
  border: 0;
  border-radius: 20px;
}

.collection-detail-metric-chip.is-primary {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.collection-detail-metric-chip.is-primary .collection-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-primary-container) 14%, transparent);
}

.collection-detail-metric-chip.is-primary .collection-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-primary-container);
}

.collection-detail-metric-chip.is-secondary {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

.collection-detail-metric-chip.is-secondary .collection-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-secondary-container) 14%, transparent);
}

.collection-detail-metric-chip.is-secondary .collection-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-secondary-container);
}

.collection-detail-metric-chip.is-tertiary {
  background: var(--md-tertiary-container);
  color: var(--md-on-tertiary-container);
}

.collection-detail-metric-chip.is-tertiary .collection-detail-metric-badge {
  color: color-mix(in oklab, var(--md-on-tertiary-container) 14%, transparent);
}

.collection-detail-metric-chip.is-tertiary .collection-detail-metric-badge :deep(.md3-icon) {
  color: var(--md-on-tertiary-container);
}

.collection-detail-metric-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.collection-detail-metric-top dt {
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

.collection-detail-metric-badge {
  flex: none;
  width: 32px;
  height: 32px;
}

.collection-detail-metric-chip dd {
  margin: 0;
  min-width: 0;
  font-size: 19px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.collection-detail-section-title-group {
  display: flex;
  align-items: center;
  gap: 10px;
}

.collection-detail-view-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  height: var(--collection-pill-height, 36px);
  padding: var(--collection-pill-pad, 3px);
  box-sizing: border-box;
  border-radius: 999px;
  background: var(--md-surface-container);
}

.collection-detail-view-switch :deep(.shelf-tool-tooltip) {
  z-index: 1;
}

.collection-detail-view-thumb {
  position: absolute;
  top: var(--collection-pill-pad, 3px);
  left: var(--collection-pill-pad, 3px);
  width: var(--collection-pill-btn-w, 34px);
  height: var(--collection-pill-btn-h, 30px);
  border-radius: 999px;
  background: var(--md-surface);
  box-shadow: 0 1px 4px -1px color-mix(in oklab, var(--md-shadow-color-soft) 24%, transparent);
  pointer-events: none;
  transition: transform 280ms var(--md-ease-expressive);
}
.collection-detail-view-thumb.is-list {
  transform: translateX(var(--collection-pill-btn-w, 34px));
}

.collection-detail-view-btn {
  position: relative;
  z-index: 1;
  display: grid;
  place-items: center;
  width: var(--collection-pill-btn-w, 34px);
  height: var(--collection-pill-btn-h, 30px);
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  transition:
    color 180ms var(--md-ease-decelerate),
    transform 200ms var(--md-ease-expressive);
}
.collection-detail-view-btn.is-active {
  color: var(--md-primary);
}
.collection-detail-view-btn:active {
  transform: scale(0.94);
}

.collection-detail-books-stage {
  position: relative;
  z-index: 0;
  isolation: isolate;
  min-width: 0;
}

.collection-detail-books-stage.is-transitioning {
  overflow: hidden;
}

.collection-axis-forward-enter-active,
.collection-axis-backward-enter-active {
  transition:
    opacity 220ms var(--md-ease-emphasized),
    transform 240ms var(--md-ease-emphasized);
}

.collection-axis-forward-leave-active,
.collection-axis-backward-leave-active {
  transition:
    opacity 110ms ease-in,
    transform 120ms ease-in;
}

.collection-axis-forward-enter-from {
  opacity: 0;
  transform: translateX(14px);
}

.collection-axis-forward-leave-to {
  opacity: 0;
  transform: translateX(-14px);
}

.collection-axis-backward-enter-from {
  opacity: 0;
  transform: translateX(-14px);
}

.collection-axis-backward-leave-to {
  opacity: 0;
  transform: translateX(14px);
}

/* 覆盖 md-shelf-grid 在书库详情页的内边距，与上文内容左对齐 */
.collection-detail-grid.md-shelf-grid {
  padding: 4px 0 0;
}

/* 分卷清单视图 */
.collection-detail-list-card {
  overflow: hidden;
  border-radius: 22px;
  background: var(--md-surface);
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.collection-detail-list {
  list-style: none;
  margin: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.collection-detail-list-item {
  display: flex;
  align-items: center;
  gap: 4px;
  border-radius: 16px;
  transition: background-color 140ms var(--md-ease-decelerate);
}
.collection-detail-list-item.is-selected {
  background: color-mix(in oklab, var(--md-secondary-container) 56%, transparent);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-list-item:hover {
    background: var(--md-surface-container);
  }
}

.collection-detail-list-row {
  display: flex;
  align-items: center;
  gap: 14px;
  flex: 1;
  min-width: 0;
  padding: 9px 10px 9px 12px;
  border-radius: 16px;
  text-align: start;
  color: var(--md-on-surface);
}

.collection-detail-list-index {
  display: grid;
  place-items: center;
  flex: none;
  width: 24px;
  font-size: 12px;
  font-weight: 620;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
}
.collection-detail-list-item.is-selected .collection-detail-list-index {
  color: var(--md-primary);
  opacity: 1;
}

.collection-detail-list-cover {
  display: grid;
  place-items: center;
  flex: none;
  width: 44px;
  height: 64px;
  overflow: hidden;
  border-radius: 9px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow: 0 2px 8px -3px color-mix(in oklab, var(--md-shadow-color-soft) 26%, transparent);
}
.collection-detail-list-cover.is-flight-slot {
  background: color-mix(in oklab, var(--md-surface-high) 52%, transparent);
  box-shadow: none;
}
.collection-detail-list-cover.is-flight-slot > * {
  opacity: 0;
}
.collection-detail-list-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.collection-detail-list-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 20px;
  flex: 1;
  min-width: 0;
}

.collection-detail-list-copy {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 200px;
  min-width: 0;
}
.collection-detail-list-main.has-layouts > .collection-detail-list-copy {
  flex: 0 1 auto;
  max-width: min(320px, 100%);
}

.collection-detail-list-title {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--md-on-surface);
  overflow-wrap: anywhere;
}

.collection-detail-list-meta {
  font-size: 12px;
  color: var(--md-on-surface-variant);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.collection-detail-list-progress {
  display: block;
  width: min(180px, 100%);
  height: 4px;
  margin-top: 2px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--md-surface-container);
}
.collection-detail-list-progress > span {
  display: block;
  height: 100%;
  border-radius: 999px;
  background: var(--md-primary);
}

.collection-detail-list-pct {
  flex: none;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--md-primary);
  font-variant-numeric: tabular-nums;
}

.collection-detail-list-layouts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.collection-detail-list-layout-chip {
  display: inline-flex;
  align-items: center;
  height: 21px;
  padding-inline: 8px;
  border-radius: 999px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 520;
  font-variant-numeric: tabular-nums;
  transition: background-color 140ms var(--md-ease-decelerate);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-list-item:hover .collection-detail-list-layout-chip {
    background: var(--md-surface);
  }
}
.collection-detail-list-item.is-selected .collection-detail-list-layout-chip {
  background: color-mix(in oklab, var(--md-surface) 82%, transparent);
}

.collection-detail-list-detail-btn {
  display: grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  margin-inline-end: 6px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  opacity: 0.72;
  transition:
    background-color 150ms var(--md-ease-decelerate),
    color 150ms var(--md-ease-decelerate),
    opacity 150ms var(--md-ease-decelerate);
}
.collection-detail-list-detail-arrow {
  transition: transform 180ms var(--md-ease-expressive);
}
@media (hover: hover) and (pointer: fine) {
  .collection-detail-list-detail-btn:hover {
    background: var(--md-surface-high);
    color: var(--md-on-surface);
    opacity: 1;
  }
  .collection-detail-list-detail-btn:hover .collection-detail-list-detail-arrow {
    transform: translateX(1.5px);
  }
}

.collection-detail-empty {
  margin: 0;
  padding: 44px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--md-on-surface-variant);
}

.collection-detail-page button:disabled {
  opacity: 0.45;
  cursor: default;
}

.collection-detail-page button:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@container collection-detail (max-width: 640px) {
  .collection-detail-expressive-shape {
    width: 200px;
    height: 200px;
    top: -40px;
    right: -48px;
  }

  .collection-detail-breadcrumbs {
    display: none;
  }

  .collection-detail-books-head .collection-detail-section-title-group,
  .collection-detail-books-head .collection-detail-view-switch {
    transition: opacity 160ms var(--md-ease-decelerate);
  }

  .collection-detail-books-head.is-pill-expanded .collection-detail-section-title-group,
  .collection-detail-books-head.is-pill-expanded .collection-detail-view-switch {
    opacity: 0;
    pointer-events: none;
  }

  .collection-detail-books-head .collection-detail-books-controls {
    position: static;
  }

  .collection-detail-books-head .collection-detail-pill-slot {
    position: static;
  }

  .collection-detail-books-head .collection-detail-pill-track {
    right: calc(var(--collection-pill-progress) * 0px + (1 - var(--collection-pill-progress)) * 82px);
    width: calc(var(--collection-pill-rest) + (100% - var(--collection-pill-rest)) * var(--collection-pill-progress));
  }

  .collection-detail-hero {
    grid-template-columns: clamp(108px, 31cqi, 136px) minmax(0, 1fr);
    align-items: center;
    gap: 18px 20px;
    padding-bottom: 28px;
  }

  .collection-detail-identity {
    display: contents;
  }

  .collection-detail-actions {
    grid-column: 1 / -1;
    margin-top: 2px;
  }

  .collection-detail-read {
    flex: 1 1 100%;
    max-width: none;
  }

  .collection-detail-secondary-group {
    width: 100%;
  }

  .collection-detail-tonal-btn {
    flex: 1 1 0;
    min-width: 0;
    padding-inline: 14px;
  }

  .collection-detail-metrics {
    gap: 8px;
  }

  .collection-detail-metric-chip {
    gap: 6px;
    padding: 10px 10px 11px 12px;
    border-radius: 18px;
  }

  .collection-detail-metric-badge {
    width: 28px;
    height: 28px;
  }

  .collection-detail-metric-top dt {
    font-size: 11.5px;
  }

  .collection-detail-metric-chip dd {
    font-size: clamp(13px, 3.6cqi, 16px);
    line-height: 1.22;
  }

  .collection-detail-list {
    padding: 6px;
    gap: 4px;
  }

  .collection-detail-list-item {
    position: relative;
    gap: 2px;
    border-radius: 14px;
  }

  .collection-detail-list-item + .collection-detail-list-item::before {
    content: '';
    position: absolute;
    top: -2px;
    left: 10px;
    right: 10px;
    height: 1px;
    background: color-mix(in oklab, var(--md-outline-variant) 34%, transparent);
    pointer-events: none;
  }

  .collection-detail-list-row {
    display: grid;
    grid-template-columns: 48px minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px 12px;
    padding: 10px 6px 10px 10px;
    border-radius: 14px;
  }

  .collection-detail-list.is-selecting .collection-detail-list-row {
    grid-template-columns: 22px 48px minmax(0, 1fr) auto;
  }

  .collection-detail-list:not(.is-selecting) .collection-detail-list-index {
    display: none;
  }

  .collection-detail-list.is-selecting .collection-detail-list-index {
    grid-column: 1;
    grid-row: 1;
    width: 22px;
  }

  .collection-detail-list-cover {
    grid-column: 1;
    grid-row: 1;
    width: 48px;
    height: 70px;
  }

  .collection-detail-list.is-selecting .collection-detail-list-cover {
    grid-column: 2;
  }

  .collection-detail-list-main {
    display: contents;
  }

  .collection-detail-list-copy,
  .collection-detail-list-main.has-layouts > .collection-detail-list-copy {
    grid-column: 2;
    grid-row: 1;
    flex: none;
    max-width: none;
    gap: 3px;
  }

  .collection-detail-list.is-selecting .collection-detail-list-copy {
    grid-column: 3;
  }

  .collection-detail-list-title {
    font-size: 14px;
    line-height: 1.32;
  }

  .collection-detail-list-meta {
    font-size: 11.5px;
  }

  .collection-detail-list-progress {
    width: 100%;
    margin-top: 3px;
  }

  .collection-detail-list-pct {
    grid-column: 3;
    grid-row: 1;
    font-size: 12px;
  }

  .collection-detail-list.is-selecting .collection-detail-list-pct {
    grid-column: 4;
  }

  .collection-detail-list-layouts {
    grid-column: 1 / -1;
    grid-row: 2;
    gap: 5px;
  }

  .collection-detail-list.is-selecting .collection-detail-list-layouts {
    grid-column: 2 / -1;
  }

  .collection-detail-list-layout-chip {
    height: 22px;
    padding-inline: 8px;
    font-size: 11px;
  }

  .collection-detail-list-detail-btn {
    width: 32px;
    height: 32px;
    margin-inline-end: 4px;
  }
}

@container collection-detail (max-width: 420px) {
  .collection-detail-hero {
    grid-template-columns: clamp(96px, 30cqi, 118px) minmax(0, 1fr);
    gap: 14px 16px;
    padding-bottom: 24px;
  }

  .collection-detail-title {
    font-size: clamp(20px, 6cqi, 26px);
  }

  .collection-detail-metrics {
    gap: 6px;
  }

  .collection-detail-metric-chip {
    padding: 9px 9px 10px 10px;
    gap: 5px;
    border-radius: 16px;
  }

  .collection-detail-metric-badge {
    width: 26px;
    height: 26px;
  }

  .collection-detail-metric-top dt {
    font-size: 11px;
  }

  .collection-detail-metric-chip dd {
    font-size: clamp(12.5px, 3.5cqi, 14.5px);
  }
}

@media (max-width: 899px) {
  .collection-detail-page {
    --collection-detail-gutter: 20px;
    --collection-header-top: max(env(safe-area-inset-top, 0px), var(--homura-safe-top, 0px), 12px);
    --collection-header-bottom: 12px;
  }

  .collection-detail-books-head {
    --collection-pill-height: 36px;
  }

  .collection-detail-search-input {
    font-size: 16px;
  }

  .collection-detail-body {
    padding-bottom: calc(36px + var(--homura-safe-bottom, env(safe-area-inset-bottom, 0px)));
  }
}

@media (prefers-reduced-motion: reduce) {
  .collection-detail-header-bar::before,
  .collection-detail-back,
  .collection-detail-compact-title,
  .collection-detail-crumb-link,
  .collection-detail-cover-ghost,
  .collection-detail-read,
  .collection-detail-icon-btn,
  .collection-detail-tonal-btn,
  .collection-detail-menu-item,
  .collection-detail-m3-progress-active,
  .collection-detail-m3-progress-track,
  .collection-detail-view-thumb,
  .collection-detail-view-btn,
  .collection-axis-forward-enter-active,
  .collection-axis-forward-leave-active,
  .collection-axis-backward-enter-active,
  .collection-axis-backward-leave-active,
  .collection-detail-menu-enter-active,
  .collection-detail-menu-leave-active,
  .collection-batch-dock-enter-active,
  .collection-batch-dock-leave-active,
  .collection-detail-batch-status,
  .collection-detail-batch-btn,
  .collection-detail-pill-tool {
    transition: none;
  }

  .collection-axis-forward-enter-from,
  .collection-axis-forward-leave-to,
  .collection-axis-backward-enter-from,
  .collection-axis-backward-leave-to {
    transform: none;
  }
}
</style>
