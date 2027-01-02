<template>
  <div class="stats-page" :class="{ 'md-bottom-nav-space': isCompact }">
    <header
      class="stats-topbar md-topbar-fade"
      :style="isCompact ? { paddingTop: 'var(--homura-safe-top, env(safe-area-inset-top, 0px))' } : null"
    >
      <div class="stats-topbar-inner">
        <div class="stats-topbar-title">
          <Transition name="md-topbar-title" appear>
            <h1 class="md-topbar-title">{{ t('统计') }}</h1>
          </Transition>
        </div>
        <button
          v-if="hasDailyLogs"
          type="button"
          class="md-text-button stats-clear-btn"
          @click="openClearDialog($event)"
        >
          <MdIcon name="cleaning_services" :size="18" aria-hidden="true" />
          <span>{{ t('清空统计') }}</span>
        </button>
      </div>
    </header>

    <div v-if="isCompact && $slots.status" class="stats-import-status">
      <slot name="status"></slot>
    </div>

    <div v-if="!hasAnyData" class="stats-empty-wrap">
      <section class="stats-empty-card">
        <div class="stats-empty-badge" aria-hidden="true">
          <M3Shape name="soft-burst" tone="primary" class="stats-empty-shape" />
          <MdIcon name="bar_chart" :size="36" filled class="stats-empty-icon" />
        </div>
        <h2>{{ t('还没有阅读数据') }}</h2>
        <p>{{ t('导入漫画或轻小说后，这里会呈现你的阅读足迹。') }}</p>
        <button type="button" class="md-filled-button stats-empty-cta" @click="emit('go-shelf')">
          {{ t('前往书架') }}
        </button>
      </section>
    </div>

    <div v-else class="stats-bento">
      <!-- Row 1: ContinueReading + Total Duration Card -->
      <section class="stats-row-hero" :class="{ 'is-hero-only': !shelf.library.length }" :aria-label="t('继续阅读')">
        <div v-if="shelf.library.length" class="stats-continue-wrap">
          <ContinueReading :books="shelf.library" @open="onOpenBook" @detail="onOpenBookDetail" />
        </div>

        <button type="button" class="stats-kpi-bento is-primary" @click="focusSection('ranking')">
          <M3Shape name="soft-burst" tone="inherit" class="stats-hero-watermark" />
          <span class="stats-kpi-top">
            <span class="stats-kpi-eyebrow">{{ t('累计阅读时长') }}</span>
            <M3Shape name="cookie-7" tone="inherit" icon="schedule" :icon-size="17" class="stats-kpi-shape-badge" />
          </span>
          <span class="stats-headline-figure tabular-nums">
            <template v-for="(part, idx) in totalDurationParts" :key="idx">
              <strong class="stats-headline-num">{{ part.value }}</strong>
              <span class="stats-headline-unit">{{ part.unit }}</span>
            </template>
          </span>
          <MdFadeText class="stats-kpi-pill tabular-nums">{{ t('共 {0} 部作品', { 0: snapshot.totalBooks }) }}</MdFadeText>
        </button>
      </section>

      <!-- Row 2: 3 Expressive KPI Bento Cards -->
      <section class="stats-row-kpis" :aria-label="t('阅读概览')">
        <button type="button" class="stats-kpi-bento is-secondary" @click="focusSection('trend')">
          <span class="stats-kpi-top">
            <span class="stats-kpi-eyebrow">{{ t('本周时长') }}</span>
            <M3Shape name="cookie-4" tone="inherit" icon="bar_chart" :icon-size="17" class="stats-kpi-shape-badge" />
          </span>
          <span class="stats-headline-figure tabular-nums">
            <template v-for="(part, idx) in weekDurationParts" :key="idx">
              <strong class="stats-headline-num">{{ part.value }}</strong>
              <span class="stats-headline-unit">{{ part.unit }}</span>
            </template>
          </span>
          <MdFadeText class="stats-kpi-pill tabular-nums">{{ t('今日 {0}', { 0: formatDuration(snapshot.todayDurationMs) }) }}</MdFadeText>
        </button>

        <button type="button" class="stats-kpi-bento is-tertiary" @click="focusSection('composition')">
          <span class="stats-kpi-top">
            <span class="stats-kpi-eyebrow">{{ t('已读完') }}</span>
            <span class="stats-ring-wrap" aria-hidden="true">
              <svg class="stats-ring-svg" viewBox="0 0 56 56" focusable="false" aria-hidden="true">
                <circle class="stats-ring-track" cx="28" cy="28" r="23" />
                <circle
                  class="stats-ring-indicator"
                  cx="28"
                  cy="28"
                  r="23"
                  :stroke-dasharray="finishedRingCircumference"
                  :stroke-dashoffset="finishedRingDashoffset"
                />
              </svg>
              <span class="stats-ring-label tabular-nums">{{ finishedRate }}%</span>
            </span>
          </span>
          <span class="stats-headline-figure tabular-nums">
            <strong class="stats-headline-num">{{ snapshot.finishedBooks }}</strong>
            <span class="stats-headline-unit">/ {{ snapshot.totalBooks }} {{ t('册') }}</span>
          </span>
          <MdFadeText class="stats-kpi-pill tabular-nums">{{ t('完成率 {0}%', { 0: finishedRate }) }}</MdFadeText>
        </button>

        <button
          type="button"
          class="stats-kpi-bento is-warm"
          :class="{ 'is-checked-in': snapshot.todayCheckedIn }"
          @click="focusSection('heatmap')"
        >
          <span class="stats-kpi-top">
            <span class="stats-kpi-eyebrow">{{ t('连续打卡') }}</span>
            <span
              class="stats-ring-wrap is-checkin"
              :class="{ 'is-complete': snapshot.todayCheckedIn, 'is-celebrating': checkinCelebrating }"
              aria-hidden="true"
            >
              <svg class="stats-ring-svg" viewBox="0 0 56 56" focusable="false" aria-hidden="true">
                <circle class="stats-ring-track" cx="28" cy="28" r="23" />
                <circle
                  class="stats-ring-indicator"
                  cx="28"
                  cy="28"
                  r="23"
                  :stroke-dasharray="finishedRingCircumference"
                  :stroke-dashoffset="todayCheckinDashoffset"
                />
              </svg>
              <span class="stats-checkin-core">
                <MdIcon v-if="snapshot.todayCheckedIn" name="check" :size="17" filled />
                <MdIcon v-else name="local_fire_department" :size="16" :filled="snapshot.todayDurationMs > 0" />
              </span>
            </span>
          </span>
          <span class="stats-headline-figure tabular-nums">
            <strong class="stats-headline-num">{{ snapshot.currentStreakDays }}</strong>
            <span class="stats-headline-unit">{{ t('天') }}</span>
          </span>
          <span class="stats-kpi-pill tabular-nums" :class="{ 'is-achieved': snapshot.todayCheckedIn }">
            <MdIcon v-if="snapshot.todayCheckedIn" name="check" :size="13" class="stats-kpi-pill-icon" aria-hidden="true" />
            <MdFadeText>{{ snapshot.todayCheckedIn ? t('今日已打卡') : todayGoalProgressLabel }}</MdFadeText>
          </span>
        </button>
      </section>

      <!-- Lower 4 Bento Cards: Compact Unified Grid -->
      <section class="stats-lower-bento">
        <article
          ref="trendCardRef"
          class="stats-surface-card stats-trend-card"
          :class="{ 'is-highlighted': highlightedCard === 'trend' }"
          aria-labelledby="stats-trend-heading"
        >
          <div class="stats-card-head">
            <h2 id="stats-trend-heading">{{ t('阅读趋势') }}</h2>
            <div class="stats-chip-group" role="group" :aria-label="t('时间范围')">
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': trendRange === '7' }"
                :aria-pressed="trendRange === '7'"
                @click="onTrendRangeChange('7')"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('近 7 天') }}</span>
              </button>
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': trendRange === '30' }"
                :aria-pressed="trendRange === '30'"
                @click="onTrendRangeChange('30')"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('近 30 天') }}</span>
              </button>
            </div>
          </div>

          <div class="stats-readout-row" aria-live="polite" aria-atomic="true">
            <MdFadeText v-if="selectedTrendSummary" class="stats-readout-pill tabular-nums">
              {{ selectedTrendSummary }}
            </MdFadeText>
          </div>

          <p v-if="!snapshot.hasDailyLogs" class="stats-upgrade-hint">
            {{ t('开始阅读后将自动记录每日趋势与足迹，历史累计时长已纳入总览。') }}
          </p>

          <Transition name="stats-fade-soft" mode="out-in">
            <div :key="trendRange" class="stats-bars-frame">
              <div class="stats-bars-yaxis tabular-nums" aria-hidden="true">
                <span>{{ trendMaxLabel }}</span>
                <span>{{ trendMidLabel }}</span>
                <span>0</span>
              </div>
              <div class="stats-bars-plot">
                <div class="stats-bars-guides" aria-hidden="true">
                  <span></span>
                  <span></span>
                  <span class="is-baseline"></span>
                </div>
                <div
                  class="stats-bars-grid"
                  :class="{ 'is-thirty': trendRange === '30' }"
                  @mouseleave="onTrendGridLeave"
                  @focusout="onTrendGridFocusOut"
                >
                  <button
                    v-for="(point, idx) in trendPoints"
                    :key="point.dateKey"
                    type="button"
                    class="stats-bar-col"
                    :class="{
                      'is-active': activeTrendPoint?.dateKey === point.dateKey,
                      'is-empty': point.durationMs <= 0
                    }"
                    :aria-label="t('{0}，阅读 {1}', { 0: formatDateDisplay(point.dateKey), 1: formatDuration(point.durationMs) })"
                    @mouseenter="onTrendEnter(point.dateKey)"
                    @mouseleave="cancelTrendHoverTimer"
                    @focus="onTrendFocus(point.dateKey)"
                    @click="onTrendClick(point.dateKey)"
                  >
                    <span class="stats-bar-stage">
                      <span
                        class="stats-bar-fill"
                        :style="{ height: barHeightPercent(point.durationMs) }"
                      ></span>
                    </span>
                    <span class="stats-bar-label tabular-nums">
                      <template v-if="shouldShowTrendLabel(idx, trendPoints.length)">{{ point.label }}</template>
                    </span>
                  </button>
                </div>
              </div>
            </div>
          </Transition>
        </article>

        <article
          ref="heatmapCardRef"
          class="stats-surface-card stats-heatmap-card"
          :class="{ 'is-highlighted': highlightedCard === 'heatmap' }"
          aria-labelledby="stats-heatmap-heading"
        >
          <div class="stats-card-head">
            <h2 id="stats-heatmap-heading">{{ t('近 12 周足迹') }}</h2>
            <button
              type="button"
              class="stats-assist-chip"
              @click="openGoalDialog($event)"
            >
              <MdIcon name="tune" :size="18" class="stats-assist-chip-icon" aria-hidden="true" />
              <span class="tabular-nums">{{ t('每日 {0} 分钟', { 0: snapshot.dailyGoalMinutes }) }}</span>
            </button>
          </div>

          <div class="stats-readout-row" aria-live="polite" aria-atomic="true">
            <MdFadeText v-if="activeHeatmapCell" class="stats-readout-pill tabular-nums">
              {{ activeHeatmapCellSummary }}
            </MdFadeText>
          </div>

          <div class="stats-heatmap-body">
            <div class="stats-heatmap-weekdays" aria-hidden="true">
              <span v-for="(label, idx) in weekdayLabels" :key="idx">{{ label }}</span>
            </div>
            <div
              class="stats-heatmap-grid"
              @mouseleave="onHeatmapGridLeave"
              @focusout="onHeatmapGridFocusOut"
            >
              <button
                v-for="cell in heatmapCells"
                :key="cell.dateKey"
                type="button"
                class="stats-heatmap-cell"
                :class="[
                  `level-${cell.level}`,
                  {
                    'is-today': cell.isToday,
                    'is-future': cell.isFuture,
                    'is-checked-in': cell.checkedIn,
                    'is-selected': activeHeatmapCell?.dateKey === cell.dateKey
                  }
                ]"
                :disabled="cell.isFuture"
                :aria-label="cell.checkedIn
                  ? t('{0}，阅读 {1}，已打卡', { 0: formatDateDisplay(cell.dateKey), 1: formatDuration(cell.durationMs) })
                  : t('{0}，阅读 {1}', { 0: formatDateDisplay(cell.dateKey), 1: formatDuration(cell.durationMs) })"
                @mouseenter="onHeatmapEnter(cell.dateKey, cell.isFuture)"
                @mouseleave="cancelHeatmapHoverTimer"
                @focus="onHeatmapFocus(cell.dateKey, cell.isFuture)"
                @click="onHeatmapClick(cell.dateKey, cell.isFuture)"
              ></button>
            </div>
          </div>

          <div class="stats-heatmap-legend" aria-hidden="true">
            <span class="stats-heatmap-legend-checkin">
              <i class="heatmap-dot is-checked-in"></i>
              <span>{{ t('已打卡') }}</span>
            </span>
            <span class="stats-heatmap-legend-scale">
              <span>{{ t('少') }}</span>
              <i class="heatmap-dot level-0"></i>
              <i class="heatmap-dot level-1"></i>
              <i class="heatmap-dot level-2"></i>
              <i class="heatmap-dot level-3"></i>
              <i class="heatmap-dot level-4"></i>
              <span>{{ t('多') }}</span>
            </span>
          </div>
        </article>

        <article
          ref="compositionCardRef"
          class="stats-surface-card stats-composition-card"
          :class="{ 'is-highlighted': highlightedCard === 'composition' }"
          aria-labelledby="stats-composition-heading"
        >
          <div class="stats-card-head">
            <h2 id="stats-composition-heading">{{ t('阅读构成') }}</h2>
            <div class="stats-chip-group" role="group" :aria-label="t('构成口径')">
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': compositionMetric === 'duration' }"
                :aria-pressed="compositionMetric === 'duration'"
                @click="compositionMetric = 'duration'"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('按时长') }}</span>
              </button>
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': compositionMetric === 'count' }"
                :aria-pressed="compositionMetric === 'count'"
                @click="compositionMetric = 'count'"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('按册数') }}</span>
              </button>
            </div>
          </div>

          <div class="stats-comp-body">
            <!-- M3 Circular Donut for Type Breakdown -->
            <div class="stats-donut-row">
              <div class="stats-donut-visual">
                <svg class="stats-donut-svg" viewBox="0 0 128 128" focusable="false" aria-hidden="true">
                  <circle class="stats-donut-track" cx="64" cy="64" r="50" />
                  <circle
                    v-if="typeDonut.mangaDash > 0"
                    class="stats-donut-arc is-manga"
                    :class="{ 'is-hovered': activeCategory === 'manga', 'is-dimmed': activeCategory === 'novel' }"
                    cx="64"
                    cy="64"
                    r="50"
                    :stroke-dasharray="`${typeDonut.mangaDash} ${typeDonut.circumference}`"
                    stroke-dashoffset="0"
                    @mouseenter="hoveredCategory = 'manga'"
                    @mouseleave="hoveredCategory = null"
                    @click="togglePinnedCategory('manga')"
                  />
                  <circle
                    v-if="typeDonut.novelDash > 0"
                    class="stats-donut-arc is-novel"
                    :class="{ 'is-hovered': activeCategory === 'novel', 'is-dimmed': activeCategory === 'manga' }"
                    cx="64"
                    cy="64"
                    r="50"
                    :stroke-dasharray="`${typeDonut.novelDash} ${typeDonut.circumference}`"
                    :stroke-dashoffset="typeDonut.novelOffset"
                    @mouseenter="hoveredCategory = 'novel'"
                    @mouseleave="hoveredCategory = null"
                    @click="togglePinnedCategory('novel')"
                  />
                </svg>
                <div class="stats-donut-center">
                  <span>{{ t('总计') }}</span>
                  <Transition name="stats-fade-soft" mode="out-in">
                    <strong :key="compositionMetric" class="tabular-nums">{{ compositionCenterLabel }}</strong>
                  </Transition>
                </div>
              </div>

              <div class="stats-donut-legend">
                <button
                  type="button"
                  class="stats-donut-legend-item"
                  :class="{ 'is-hovered': activeCategory === 'manga', 'is-pinned': pinnedCategory === 'manga' }"
                  :aria-pressed="pinnedCategory === 'manga'"
                  @mouseenter="hoveredCategory = 'manga'"
                  @mouseleave="hoveredCategory = null"
                  @click="togglePinnedCategory('manga')"
                >
                  <i class="legend-dot is-manga" aria-hidden="true"></i>
                  <span class="stats-donut-legend-copy">
                    <span>{{ t('漫画') }}</span>
                    <Transition name="stats-fade-soft" mode="out-in">
                      <strong :key="compositionMetric" class="tabular-nums">{{ typeValues.manga }} · {{ Math.round(typeRatios.manga) }}%</strong>
                    </Transition>
                  </span>
                </button>
                <button
                  type="button"
                  class="stats-donut-legend-item"
                  :class="{ 'is-hovered': activeCategory === 'novel', 'is-pinned': pinnedCategory === 'novel' }"
                  :aria-pressed="pinnedCategory === 'novel'"
                  @mouseenter="hoveredCategory = 'novel'"
                  @mouseleave="hoveredCategory = null"
                  @click="togglePinnedCategory('novel')"
                >
                  <i class="legend-dot is-novel" aria-hidden="true"></i>
                  <span class="stats-donut-legend-copy">
                    <span>{{ t('轻小说') }}</span>
                    <Transition name="stats-fade-soft" mode="out-in">
                      <strong :key="compositionMetric" class="tabular-nums">{{ typeValues.novel }} · {{ Math.round(typeRatios.novel) }}%</strong>
                    </Transition>
                  </span>
                </button>
              </div>
            </div>

            <div class="stats-comp-details">
              <!-- M3 Expressive Segmented Linear Progress Bar for Reading Status -->
              <div class="stats-comp-block">
                <div class="stats-comp-head">
                  <span>{{ t('阅读状态') }}</span>
                  <span class="tabular-nums">{{ t('{0} 册', { 0: snapshot.totalBooks }) }}</span>
                </div>
                <div class="stats-m3-linear" role="img" :aria-label="t('阅读状态')">
                  <div v-if="snapshot.finishedBooks > 0" class="stats-m3-seg is-finished" :style="{ flexGrow: snapshot.finishedBooks }"></div>
                  <div v-if="snapshot.readingBooks > 0" class="stats-m3-seg is-reading" :style="{ flexGrow: snapshot.readingBooks }"></div>
                  <div v-if="snapshot.unreadBooks > 0 || !snapshot.totalBooks" class="stats-m3-seg is-unread" :style="{ flexGrow: snapshot.unreadBooks || 1 }"></div>
                </div>
                <div class="stats-legend-row">
                  <div class="stats-legend-item">
                    <i class="legend-dot is-finished"></i>
                    <span>{{ t('已读完') }}</span>
                    <b class="tabular-nums">{{ snapshot.finishedBooks }}</b>
                  </div>
                  <div class="stats-legend-item">
                    <i class="legend-dot is-reading"></i>
                    <span>{{ t('阅读中') }}</span>
                    <b class="tabular-nums">{{ snapshot.readingBooks }}</b>
                  </div>
                  <div class="stats-legend-item">
                    <i class="legend-dot is-unread"></i>
                    <span>{{ t('未开始') }}</span>
                    <b class="tabular-nums">{{ snapshot.unreadBooks }}</b>
                  </div>
                </div>
              </div>

              <!-- M3 Chip Flow for Formats -->
              <div v-if="snapshot.formatBreakdown.length" class="stats-comp-block">
                <div class="stats-comp-head">
                  <span>{{ t('文件格式') }}</span>
                </div>
                <div class="stats-format-chips">
                  <span v-for="item in snapshot.formatBreakdown" :key="item.key" class="stats-format-chip">
                    <span class="stats-format-chip-name">{{ item.translatable ? t(item.label) : item.label }}</span>
                    <span class="stats-format-chip-count tabular-nums">{{ item.count }}</span>
                  </span>
                </div>
              </div>
            </div>
          </div>
        </article>

        <article
          ref="rankingCardRef"
          class="stats-surface-card stats-ranking-card"
          :class="{ 'is-highlighted': highlightedCard === 'ranking' }"
          aria-labelledby="stats-ranking-heading"
        >
          <div class="stats-card-head">
            <h2 id="stats-ranking-heading">{{ t('阅读排行') }}</h2>
            <div class="stats-chip-group" role="group" :aria-label="t('排行维度')">
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': rankingMode === 'books' }"
                :aria-pressed="rankingMode === 'books'"
                @click="onRankingModeChange('books')"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('单书') }}</span>
              </button>
              <button
                type="button"
                class="md-filter-chip"
                :class="{ 'is-selected': rankingMode === 'collections' }"
                :aria-pressed="rankingMode === 'collections'"
                @click="onRankingModeChange('collections')"
              >
                <span class="md-filter-chip-check" aria-hidden="true">
                  <MdIcon name="check" :size="18" />
                </span>
                <span>{{ t('合集') }}</span>
              </button>
            </div>
          </div>

          <!-- Standard M3 List (clean inset dividers, no nested grey boxes) -->
          <div
            ref="rankingStageRef"
            class="stats-ranking-stage"
            :class="{ 'is-transitioning': rankingTransitioning }"
          >
            <Transition
              :name="rankingDirection === 'forward' ? 'stats-axis-forward' : 'stats-axis-backward'"
              mode="out-in"
              @before-leave="onRankingBeforeLeave"
              @enter="onRankingEnter"
              @after-enter="onRankingAfterEnter"
              @enter-cancelled="onRankingResetHeight"
            >
              <div :key="rankingMode" class="stats-ranking-pane">
                <template v-if="rankingMode === 'books'">
                  <div v-if="snapshot.topBooks.length" class="stats-m3-list">
                    <button
                      v-for="(item, index) in snapshot.topBooks"
                      :key="item.book.id"
                      type="button"
                      class="stats-m3-list-item"
                      :data-book-id="item.book.id"
                      @click="onRankBookClick(item.book.id, $event)"
                    >
                      <span class="stats-m3-rank tabular-nums" :class="{ 'is-top': index === 0 }">{{ index + 1 }}</span>
                      <span class="stats-m3-cover" data-book-cover>
                        <img v-if="shelf.coverFor(item.book)" :src="shelf.coverFor(item.book) || ''" alt="" loading="lazy" decoding="async" />
                        <MdIcon v-else name="auto_stories" :size="18" />
                      </span>
                      <span class="stats-m3-body">
                        <span class="stats-m3-title-row">
                          <MdFadeText tag="b" class="stats-m3-title">{{ item.book.title }}</MdFadeText>
                          <span class="stats-m3-trailing tabular-nums">{{ formatDuration(item.durationMs) }}</span>
                        </span>
                        <span class="stats-m3-sub">
                          <span>{{ item.finished ? t('已读完') : t('{0}%', { 0: item.percent }) }}</span>
                          <MdFadeText v-if="item.book.author">{{ item.book.author }}</MdFadeText>
                        </span>
                        <span class="stats-m3-item-progress" aria-hidden="true">
                          <span class="stats-m3-item-active" :style="{ flexGrow: topBookBarPercent(item.durationMs) }"></span>
                          <span v-if="topBookBarPercent(item.durationMs) < 100" class="stats-m3-item-track" :style="{ flexGrow: 100 - topBookBarPercent(item.durationMs) }">
                            <span class="stats-m3-item-stop"></span>
                          </span>
                        </span>
                      </span>
                    </button>
                  </div>
                  <p v-else class="stats-rank-empty">{{ t('开始阅读后将统计单书时长排行。') }}</p>
                </template>

                <template v-else>
                  <div v-if="snapshot.collectionRankings.length" class="stats-m3-list">
                    <button
                      v-for="(item, index) in snapshot.collectionRankings"
                      :key="item.collection.id"
                      type="button"
                      class="stats-m3-list-item"
                      @click="onRankCollectionClick(item.collection.id, $event)"
                    >
                      <span class="stats-m3-rank tabular-nums" :class="{ 'is-top': index === 0 }">{{ index + 1 }}</span>
                      <span class="stats-m3-cover is-collection" data-book-cover>
                        <img v-if="item.coverBook && shelf.coverFor(item.coverBook)" :src="shelf.coverFor(item.coverBook) || ''" alt="" loading="lazy" decoding="async" />
                        <MdIcon v-else name="folder" :size="18" />
                      </span>
                      <span class="stats-m3-body">
                        <span class="stats-m3-title-row">
                          <MdFadeText tag="b" class="stats-m3-title">{{ item.collection.title }}</MdFadeText>
                          <span class="stats-m3-trailing tabular-nums">{{ formatDuration(item.durationMs) }}</span>
                        </span>
                        <span class="stats-m3-sub tabular-nums">
                          <span>{{ t('已读完 {0} / {1} 册', { 0: item.finishedBooks, 1: item.totalBooks }) }}</span>
                          <span>{{ item.percent }}%</span>
                        </span>
                        <span class="stats-m3-item-progress" aria-hidden="true">
                          <span v-if="item.percent > 0" class="stats-m3-item-active" :style="{ flexGrow: item.percent }"></span>
                          <span v-if="item.percent < 100" class="stats-m3-item-track" :style="{ flexGrow: 100 - item.percent }">
                            <span class="stats-m3-item-stop"></span>
                          </span>
                        </span>
                      </span>
                    </button>
                  </div>
                  <p v-else class="stats-rank-empty">{{ t('创建合集后可查看各合集进度。') }}</p>
                </template>
              </div>
            </Transition>
          </div>
        </article>
      </section>
    </div>

    <MobileBottomSheet
      v-if="isCompact"
      :open="clearDialogOpen"
      :title="t('清空阅读统计日志？')"
      title-id="stats-clear-dialog-title"
      panel-id="stats-clear-dialog"
      description-id="stats-clear-dialog-copy"
      :busy="clearingLogs"
      @close="closeClearDialog"
      @cancel="closeClearDialog"
      @opened="focusClearCancel"
      @closed="finishClearDialog"
    >
      <div class="md-mobile-sheet-card md-mobile-sheet-notice is-danger">
        <MdIcon name="warning" />
        <div id="stats-clear-dialog-copy" class="md-mobile-sheet-copy">
          <b>{{ t('将清除所有按日记录的阅读趋势、热力图与打卡记录。书籍、当前阅读进度与每日目标设置不会被删除。') }}</b>
          <small>{{ t('此操作无法撤销') }}</small>
        </div>
      </div>
      <template #footer>
        <button
          type="button"
          class="md-filled-button md-mobile-sheet-danger"
          :disabled="clearingLogs"
          @click="confirmClearLogs"
        >
          {{ clearingLogs ? t('正在清空') : t('确认清空') }}
        </button>
        <button
          ref="clearCancelRef"
          type="button"
          class="md-tonal-button"
          :disabled="clearingLogs"
          @click="closeClearDialog"
        >
          {{ t('取消') }}
        </button>
      </template>
    </MobileBottomSheet>

    <SystemDialog
      v-else
      :open="clearDialogOpen"
      :title="t('清空阅读统计日志？')"
      :subtitle="t('此操作无法撤销')"
      icon="warning"
      tone="danger"
      role="alertdialog"
      :width="400"
      :busy="clearingLogs"
      :close-disabled="clearingLogs"
      :cancel-label="t('取消')"
      :primary-action="{
        label: clearingLogs ? t('正在清空') : t('确认清空'),
        variant: 'danger',
        disabled: clearingLogs
      }"
      @close="closeClearDialog"
      @cancel="closeClearDialog"
      @primary="confirmClearLogs"
      @closed="finishClearDialog"
    >
      <p class="stats-clear-dialog-copy">
        {{ t('将清除所有按日记录的阅读趋势、热力图与打卡记录。书籍、当前阅读进度与每日目标设置不会被删除。') }}
      </p>
    </SystemDialog>

    <MobileBottomSheet
      v-if="isCompact"
      :open="goalDialogOpen"
      :title="t('每日阅读目标')"
      title-id="stats-goal-dialog-title"
      panel-id="stats-goal-dialog"
      keyboard-anchored
      auto-height
      :busy="savingGoal"
      @close="closeGoalDialog"
      @cancel="closeGoalDialog"
      @closed="finishGoalDialog"
    >
      <form class="stats-goal-form" @submit.prevent="saveGoalDialog">
        <div class="stats-chip-group stats-goal-presets" role="group" :aria-label="t('快捷预设')">
          <button
            v-for="preset in DAILY_GOAL_PRESET_MINUTES"
            :key="preset"
            type="button"
            class="md-filter-chip"
            :class="{ 'is-selected': parsedGoalMinutes === preset }"
            :aria-pressed="parsedGoalMinutes === preset"
            :disabled="savingGoal"
            @click="selectGoalPreset(preset)"
          >
            <span class="md-filter-chip-check" aria-hidden="true">
              <MdIcon name="check" :size="18" />
            </span>
            <span class="tabular-nums">{{ t('{0} 分钟', { 0: preset }) }}</span>
          </button>
        </div>

        <MdTextField
          id="mobile-stats-goal-input"
          v-model="goalInputText"
          :label="t('自定义时长')"
          :supporting-text="`1–480 ${t('分钟')}`"
          :suffix="t('分钟')"
          type="number"
          min="1"
          max="480"
          step="1"
          inputmode="numeric"
          tabular-nums
          :disabled="savingGoal"
        />
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
      <template #footer>
        <button
          type="button"
          class="md-filled-button"
          :disabled="savingGoal || !goalValid"
          @click="saveGoalDialog"
        >
          <MdIcon name="check" :size="18" aria-hidden="true" />
          <span>{{ t('保存') }}</span>
        </button>
        <button
          type="button"
          class="md-text-button"
          :disabled="savingGoal"
          @click="closeGoalDialog"
        >
          {{ t('取消') }}
        </button>
      </template>
    </MobileBottomSheet>

    <SystemDialog
      v-else
      :open="goalDialogOpen"
      :title="t('每日阅读目标')"
      icon="local_fire_department"
      shape="sunny"
      :width="400"
      :busy="savingGoal"
      :close-disabled="savingGoal"
      :cancel-label="t('取消')"
      :primary-action="{
        label: t('保存'),
        icon: 'check',
        variant: 'primary',
        disabled: savingGoal || !goalValid
      }"
      @close="closeGoalDialog"
      @cancel="closeGoalDialog"
      @primary="saveGoalDialog"
      @closed="finishGoalDialog"
    >
      <form class="stats-goal-form" @submit.prevent="saveGoalDialog">
        <div class="stats-chip-group stats-goal-presets" role="group" :aria-label="t('快捷预设')">
          <button
            v-for="preset in DAILY_GOAL_PRESET_MINUTES"
            :key="preset"
            type="button"
            class="md-filter-chip"
            :class="{ 'is-selected': parsedGoalMinutes === preset }"
            :aria-pressed="parsedGoalMinutes === preset"
            :disabled="savingGoal"
            @click="selectGoalPreset(preset)"
          >
            <span class="md-filter-chip-check" aria-hidden="true">
              <MdIcon name="check" :size="18" />
            </span>
            <span class="tabular-nums">{{ t('{0} 分钟', { 0: preset }) }}</span>
          </button>
        </div>

        <MdTextField
          id="stats-goal-input"
          v-model="goalInputText"
          :label="t('自定义时长')"
          :supporting-text="`1–480 ${t('分钟')}`"
          :suffix="t('分钟')"
          type="number"
          min="1"
          max="480"
          step="1"
          inputmode="numeric"
          tabular-nums
          :disabled="savingGoal"
        />
        <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
      </form>
    </SystemDialog>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useShelfStore } from '../stores/shelf.ts';
import { useStatsStore } from '../stores/stats.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import { requestBookCover } from '../services/bookCover.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import {
  buildDailyTrend,
  buildReadingHeatmap,
  computeReadingStatsSnapshot,
  DAILY_GOAL_DEFAULT_MINUTES,
  DAILY_GOAL_MAX_MINUTES,
  DAILY_GOAL_MIN_MINUTES,
  DAILY_GOAL_PRESET_MINUTES,
  formatLocalDateKey
} from '../services/readingStatsAnalytics.ts';
import ContinueReading from './ContinueReading.vue';
import M3Shape from './M3Shape.vue';
import MdIcon from './MdIcon.vue';
import MdTextField from './MdTextField.vue';
import MobileBottomSheet from './MobileBottomSheet.vue';
import SystemDialog from './SystemDialog.vue';
import MdFadeText from './MdFadeText.vue';

const emit = defineEmits<{
  open: [bookId: string, cover: HTMLElement | null];
  detail: [bookId: string, cover: HTMLElement | null, trigger: HTMLElement | null];
  'open-collection': [collectionId: string, cover: HTMLElement | null, trigger: HTMLElement | null];
  'go-shelf': [];
}>();

const shelf = useShelfStore();
const statsStore = useStatsStore();
const { isCompact } = useViewport();
const { t, locale } = useI18n();

const HOVER_PREVIEW_DELAY_MS = 140;

const trendRange = ref<'7' | '30'>('7');
const compositionMetric = ref<'duration' | 'count'>('duration');
const rankingMode = ref<'books' | 'collections'>('books');
const rankingDirection = ref<'forward' | 'backward'>('forward');
const rankingStageRef = shallowRef<HTMLElement | null>(null);
const rankingTransitioning = ref(false);
let rankingHeightAnim: Animation | null = null;
let rankingStartHeight = 0;
const selectedTrendDate = ref<string | null>(null);
const selectedHeatmapDate = ref<string | null>(null);
const hoveredTrendDate = ref<string | null>(null);
const hoveredHeatmapDate = ref<string | null>(null);
const hoveredCategory = ref<'manga' | 'novel' | null>(null);
const pinnedCategory = ref<'manga' | 'novel' | null>(null);
const activeCategory = computed(() => hoveredCategory.value ?? pinnedCategory.value);
const highlightedCard = ref<'trend' | 'heatmap' | 'composition' | 'ranking' | null>(null);
const trendCardRef = shallowRef<HTMLElement | null>(null);
const heatmapCardRef = shallowRef<HTMLElement | null>(null);
const compositionCardRef = shallowRef<HTMLElement | null>(null);
const rankingCardRef = shallowRef<HTMLElement | null>(null);
let highlightTimer: number | undefined;
let trendHoverTimer: number | undefined;
let heatmapHoverTimer: number | undefined;

const clearDialogOpen = ref(false);
const clearingLogs = ref(false);
const clearCancelRef = shallowRef<HTMLButtonElement | null>(null);
const clearTriggerRef = shallowRef<HTMLButtonElement | null>(null);

const goalDialogOpen = ref(false);
const savingGoal = ref(false);
const goalInputText = ref(String(DAILY_GOAL_DEFAULT_MINUTES));
const goalTriggerRef = shallowRef<HTMLButtonElement | null>(null);
const checkinCelebrating = ref(false);
let celebrationTimer: number | undefined;

onMounted(() => {
  void statsStore.load();
});

onBeforeUnmount(() => {
  if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
  if (celebrationTimer !== undefined) window.clearTimeout(celebrationTimer);
  cancelTrendHoverTimer();
  cancelHeatmapHoverTimer();
  cancelRankingHeightAnim();
});

const snapshot = computed(() =>
  computeReadingStatsSnapshot(shelf.library, shelf.collections, shelf.progressMap, statsStore.dailyEntries, Date.now(), {
    checkins: statsStore.checkins,
    dailyGoalMinutes: statsStore.dailyGoalMinutes
  })
);
const hasDailyLogs = computed(() => snapshot.value.hasDailyLogs || statsStore.checkins.length > 0);
const hasAnyData = computed(() => shelf.library.length > 0 || statsStore.dailyEntries.length > 0 || statsStore.checkins.length > 0);
const trendPoints = computed(() =>
  buildDailyTrend(statsStore.dailyEntries, trendRange.value === '30' ? 30 : 7)
);
const checkedInDateSet = computed(() => {
  const set = new Set(statsStore.checkins.map(item => item.dateKey));
  if (snapshot.value.todayCheckedIn) set.add(formatLocalDateKey(Date.now()));
  return set;
});
const heatmapCells = computed(() =>
  buildReadingHeatmap(statsStore.dailyEntries, 12, Date.now(), checkedInDateSet.value)
);

watch(
  [() => statsStore.recentGoalAchievement?.achievedAt ?? null, () => statsStore.loaded],
  ([achievedAt, loaded]) => {
    if (!loaded || !achievedAt) return;
    const achievement = statsStore.recentGoalAchievement;
    if (!achievement || achievement.seenInStats) return;
    if (achievement.dateKey !== formatLocalDateKey(Date.now())) return;
    statsStore.markAchievementSeenInStats();
    if (prefersReducedMotion()) return;
    checkinCelebrating.value = true;
    if (celebrationTimer !== undefined) window.clearTimeout(celebrationTimer);
    celebrationTimer = window.setTimeout(() => {
      checkinCelebrating.value = false;
      celebrationTimer = undefined;
    }, 820);
  },
  { immediate: true }
);

watch(
  () => [snapshot.value.topBooks, snapshot.value.collectionRankings] as const,
  ([books, collections]) => {
    for (const item of books) requestBookCover(item.book);
    for (const item of collections) {
      if (item.coverBook) requestBookCover(item.coverBook);
    }
  },
  { immediate: true }
);

const totalDurationParts = computed(() => splitDurationParts(snapshot.value.totalDurationMs));
const weekDurationParts = computed(() => splitDurationParts(snapshot.value.weekDurationMs));

const finishedRate = computed(() => {
  if (!snapshot.value.totalBooks) return 0;
  return Math.round((snapshot.value.finishedBooks / snapshot.value.totalBooks) * 100);
});

const finishedRingCircumference = 2 * Math.PI * 23;
const finishedRingDashoffset = computed(() => {
  const ratio = Math.max(0, Math.min(1, finishedRate.value / 100));
  return finishedRingCircumference * (1 - ratio);
});

const todayCheckinDashoffset = computed(() => {
  if (snapshot.value.todayCheckedIn) return 0;
  const goalMs = snapshot.value.dailyGoalMs;
  const ratio = goalMs > 0 ? Math.max(0, Math.min(1, snapshot.value.todayDurationMs / goalMs)) : 0;
  return finishedRingCircumference * (1 - ratio);
});

const todayGoalProgressLabel = computed(() => {
  const todayMs = snapshot.value.todayDurationMs;
  const goalMinutes = snapshot.value.dailyGoalMinutes;
  if (todayMs > 0 && todayMs < 60_000) {
    return t('今日 <1 / {0} 分', { 0: goalMinutes });
  }
  return t('今日 {0} / {1} 分', { 0: Math.floor(todayMs / 60_000), 1: goalMinutes });
});

const trendMaxMs = computed(() => {
  let max = 0;
  for (const point of trendPoints.value) {
    if (point.durationMs > max) max = point.durationMs;
  }
  return max;
});

const trendMaxLabel = computed(() => {
  if (!trendMaxMs.value) return t('{0} 分钟', { 0: 0 });
  return formatDuration(trendMaxMs.value);
});

const trendMidLabel = computed(() => {
  if (!trendMaxMs.value) return '';
  return formatDuration(Math.round(trendMaxMs.value / 2));
});

const activeTrendPoint = computed(() => {
  const points = trendPoints.value;
  if (!points.length) return null;
  const targetDate = hoveredTrendDate.value ?? selectedTrendDate.value;
  if (targetDate) {
    const matched = points.find(point => point.dateKey === targetDate);
    if (matched) return matched;
  }
  for (let i = points.length - 1; i >= 0; i--) {
    if (points[i].durationMs > 0) return points[i];
  }
  return points[points.length - 1];
});

const selectedTrendSummary = computed(() => {
  const point = activeTrendPoint.value;
  if (!point) return '';
  if (point.pages > 0) {
    return t('{0} · {1} · {2} 页', {
      0: formatDateDisplay(point.dateKey),
      1: formatDuration(point.durationMs),
      2: point.pages
    });
  }
  return `${formatDateDisplay(point.dateKey)} · ${formatDuration(point.durationMs)}`;
});

const activeHeatmapCell = computed(() => {
  const cells = heatmapCells.value;
  if (!cells.length) return null;
  const targetDate = hoveredHeatmapDate.value ?? selectedHeatmapDate.value;
  if (targetDate) {
    const matched = cells.find(cell => cell.dateKey === targetDate && !cell.isFuture);
    if (matched) return matched;
  }
  const todayKey = formatLocalDateKey(Date.now());
  return cells.find(cell => cell.dateKey === todayKey) ?? cells[cells.length - 1];
});

const activeHeatmapCellSummary = computed(() => {
  const cell = activeHeatmapCell.value;
  if (!cell) return '';
  const base = `${formatDateDisplay(cell.dateKey)} · ${formatDuration(cell.durationMs)}`;
  return cell.checkedIn ? `${base} · ${t('已打卡')}` : base;
});

const weekdayLabels = computed(() => {
  return [0, 1, 2, 3, 4, 5, 6].map(offset => {
    if (offset !== 0 && offset !== 2 && offset !== 4) return '';
    try {
      return new Intl.DateTimeFormat(locale.value || undefined, { weekday: 'narrow' }).format(
        new Date(2026, 0, 5 + offset, 12)
      );
    } catch {
      return ['一', '', '三', '', '五', '', ''][offset] ?? '';
    }
  });
});

const typeValues = computed(() => {
  const { manga, novel } = snapshot.value.typeBreakdown;
  if (compositionMetric.value === 'duration') {
    return {
      manga: formatDuration(manga.durationMs),
      novel: formatDuration(novel.durationMs)
    };
  }
  return {
    manga: t('{0} 册', { 0: manga.count }),
    novel: t('{0} 册', { 0: novel.count })
  };
});

const typeRatios = computed(() => {
  const { manga, novel } = snapshot.value.typeBreakdown;
  const mVal = compositionMetric.value === 'duration' ? manga.durationMs : manga.count;
  const nVal = compositionMetric.value === 'duration' ? novel.durationMs : novel.count;
  const total = mVal + nVal;
  if (total <= 0) return { manga: 0, novel: 0 };
  return {
    manga: (mVal / total) * 100,
    novel: (nVal / total) * 100
  };
});

const compositionCenterLabel = computed(() => {
  if (compositionMetric.value === 'duration') {
    return formatDuration(snapshot.value.totalDurationMs);
  }
  return t('{0} 册', { 0: snapshot.value.totalBooks });
});

const typeDonut = computed(() => {
  const circumference = 2 * Math.PI * 50;
  const { manga, novel } = snapshot.value.typeBreakdown;
  const mVal = compositionMetric.value === 'duration' ? manga.durationMs : manga.count;
  const nVal = compositionMetric.value === 'duration' ? novel.durationMs : novel.count;
  const total = mVal + nVal;
  if (total <= 0) {
    return { circumference, mangaDash: 0, novelDash: 0, novelOffset: 0 };
  }
  if (mVal > 0 && nVal > 0) {
    const gap = 15;
    const usable = Math.max(0, circumference - gap * 2);
    const mangaDash = Math.max(4, (mVal / total) * usable);
    const novelDash = Math.max(4, (nVal / total) * usable);
    return {
      circumference,
      mangaDash,
      novelDash,
      novelOffset: -(mangaDash + gap)
    };
  }
  return {
    circumference,
    mangaDash: mVal > 0 ? circumference : 0,
    novelDash: nVal > 0 ? circumference : 0,
    novelOffset: 0
  };
});

function splitDurationParts(ms: number): Array<{ value: string; unit: string }> {
  const seconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) {
    const hours = Math.floor(minutes / 60);
    const remMin = minutes % 60;
    return remMin > 0
      ? [{ value: String(hours), unit: t('小时') }, { value: String(remMin), unit: t('分') }]
      : [{ value: String(hours), unit: t('小时') }];
  }
  if (minutes > 0) return [{ value: String(minutes), unit: t('分钟') }];
  return [{ value: String(seconds), unit: t('秒') }];
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor((ms || 0) / 1000));
  const minutes = Math.floor(seconds / 60);
  if (minutes >= 60) {
    return t('{0} 小时 {1} 分', { 0: Math.floor(minutes / 60), 1: minutes % 60 });
  }
  return minutes > 0 ? t('{0} 分钟', { 0: minutes }) : t('{0} 秒', { 0: seconds });
}

function formatDateDisplay(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  try {
    return new Intl.DateTimeFormat(locale.value || undefined, {
      month: 'short',
      day: 'numeric'
    }).format(date);
  } catch {
    return `${Number(match[2])}/${Number(match[3])}`;
  }
}

function barHeightPercent(durationMs: number): string {
  if (durationMs <= 0 || trendMaxMs.value <= 0) return '3px';
  const pct = Math.max(8, Math.round((durationMs / trendMaxMs.value) * 100));
  return `${Math.min(100, pct)}%`;
}

function togglePinnedCategory(category: 'manga' | 'novel') {
  pinnedCategory.value = pinnedCategory.value === category ? null : category;
}

function shouldShowTrendLabel(index: number, total: number): boolean {
  if (total <= 7) return true;
  if (index === 0 || index === total - 1) return true;
  return index % 6 === 0 && total - 1 - index >= 4;
}

function topBookBarPercent(durationMs: number): number {
  const maxDuration = snapshot.value.topBooks[0]?.durationMs ?? 0;
  if (!maxDuration || durationMs <= 0) return 0;
  return Math.max(6, Math.round((durationMs / maxDuration) * 100));
}

function cancelTrendHoverTimer() {
  if (trendHoverTimer !== undefined) {
    window.clearTimeout(trendHoverTimer);
    trendHoverTimer = undefined;
  }
}

function cancelHeatmapHoverTimer() {
  if (heatmapHoverTimer !== undefined) {
    window.clearTimeout(heatmapHoverTimer);
    heatmapHoverTimer = undefined;
  }
}

function onTrendEnter(dateKey: string) {
  cancelTrendHoverTimer();
  trendHoverTimer = window.setTimeout(() => {
    hoveredTrendDate.value = dateKey;
    trendHoverTimer = undefined;
  }, HOVER_PREVIEW_DELAY_MS);
}

function onTrendGridLeave() {
  cancelTrendHoverTimer();
  hoveredTrendDate.value = null;
}

function onTrendFocus(dateKey: string) {
  cancelTrendHoverTimer();
  hoveredTrendDate.value = dateKey;
}

function onTrendGridFocusOut(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
    onTrendGridLeave();
  }
}

function onTrendClick(dateKey: string) {
  cancelTrendHoverTimer();
  selectedTrendDate.value = selectedTrendDate.value === dateKey ? null : dateKey;
  hoveredTrendDate.value = null;
}

function onHeatmapEnter(dateKey: string, isFuture: boolean) {
  cancelHeatmapHoverTimer();
  if (isFuture) return;
  heatmapHoverTimer = window.setTimeout(() => {
    hoveredHeatmapDate.value = dateKey;
    heatmapHoverTimer = undefined;
  }, HOVER_PREVIEW_DELAY_MS);
}

function onHeatmapGridLeave() {
  cancelHeatmapHoverTimer();
  hoveredHeatmapDate.value = null;
}

function onHeatmapFocus(dateKey: string, isFuture: boolean) {
  if (isFuture) return;
  cancelHeatmapHoverTimer();
  hoveredHeatmapDate.value = dateKey;
}

function onHeatmapGridFocusOut(event: FocusEvent) {
  if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) {
    onHeatmapGridLeave();
  }
}

function onHeatmapClick(dateKey: string, isFuture: boolean) {
  if (isFuture) return;
  cancelHeatmapHoverTimer();
  selectedHeatmapDate.value = selectedHeatmapDate.value === dateKey ? null : dateKey;
  hoveredHeatmapDate.value = null;
}

function cancelRankingHeightAnim() {
  rankingHeightAnim?.cancel();
  rankingHeightAnim = null;
}

function onRankingResetHeight() {
  cancelRankingHeightAnim();
  if (rankingStageRef.value) {
    rankingStageRef.value.style.height = '';
  }
  rankingTransitioning.value = false;
}

function onRankingModeChange(mode: 'books' | 'collections') {
  if (mode === rankingMode.value) return;
  rankingDirection.value = mode === 'collections' ? 'forward' : 'backward';
  rankingMode.value = mode;
}

function onRankingBeforeLeave() {
  if (!rankingStageRef.value || prefersReducedMotion()) return;
  rankingStartHeight = rankingStageRef.value.getBoundingClientRect().height;
  cancelRankingHeightAnim();
  rankingStageRef.value.style.height = `${rankingStartHeight}px`;
  rankingTransitioning.value = true;
}

function onRankingEnter(el: Element) {
  if (!rankingStageRef.value || prefersReducedMotion()) return;
  const targetHeight = (el as HTMLElement).offsetHeight;
  cancelRankingHeightAnim();
  rankingStageRef.value.style.height = `${targetHeight}px`;
  if (Math.abs(targetHeight - rankingStartHeight) <= 1) return;
  const anim = rankingStageRef.value.animate(
    [
      { height: `${rankingStartHeight}px` },
      { height: `${targetHeight}px` }
    ],
    {
      duration: 240,
      easing: 'cubic-bezier(0.2, 0, 0, 1)',
      fill: 'backwards'
    }
  );
  rankingHeightAnim = anim;
  const clearAnim = () => {
    if (rankingHeightAnim === anim) rankingHeightAnim = null;
  };
  void anim.finished.then(clearAnim, clearAnim);
}

function onRankingAfterEnter() {
  onRankingResetHeight();
}

function onTrendRangeChange(value: '7' | '30') {
  trendRange.value = value;
  selectedTrendDate.value = null;
  onTrendGridLeave();
}

function focusSection(target: 'trend' | 'heatmap' | 'composition' | 'ranking') {
  if (target === 'trend') {
    trendRange.value = '7';
    selectedTrendDate.value = null;
    onTrendGridLeave();
  } else if (target === 'ranking') {
    onRankingModeChange('books');
  }
  const el = target === 'trend'
    ? trendCardRef.value
    : target === 'heatmap'
      ? heatmapCardRef.value
      : target === 'composition'
        ? compositionCardRef.value
        : rankingCardRef.value;
  el?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
  highlightedCard.value = target;
  if (highlightTimer !== undefined) window.clearTimeout(highlightTimer);
  highlightTimer = window.setTimeout(() => {
    highlightedCard.value = null;
  }, 760);
}

function onOpenBook(bookId: string, coverEl: HTMLElement | null) {
  emit('open', bookId, coverEl);
}

function onOpenBookDetail(bookId: string, coverEl: HTMLElement | null, triggerEl: HTMLElement | null) {
  emit('detail', bookId, coverEl, triggerEl);
}

function onRankBookClick(bookId: string, event: MouseEvent) {
  const row = event.currentTarget as HTMLElement;
  const cover = row.querySelector<HTMLElement>('[data-book-cover]');
  emit('detail', bookId, cover, row);
}

function onRankCollectionClick(collectionId: string, event: MouseEvent) {
  const row = event.currentTarget as HTMLElement;
  const cover = row.querySelector<HTMLElement>('[data-book-cover]');
  emit('open-collection', collectionId, cover, row);
}

function openClearDialog(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement;
  clearTriggerRef.value = event.detail === 0 ? trigger : null;
  clearDialogOpen.value = true;
}

function closeClearDialog() {
  if (!clearingLogs.value) clearDialogOpen.value = false;
}

function focusClearCancel() {
  clearCancelRef.value?.focus({ preventScroll: true });
}

function finishClearDialog() {
  const trigger = clearTriggerRef.value;
  clearTriggerRef.value = null;
  if (trigger?.isConnected) void nextTick(() => trigger.focus({ preventScroll: true }));
}

async function confirmClearLogs() {
  if (clearingLogs.value) return;
  clearingLogs.value = true;
  try {
    await statsStore.clearLogs();
    selectedTrendDate.value = null;
    selectedHeatmapDate.value = null;
    onTrendGridLeave();
    onHeatmapGridLeave();
    clearDialogOpen.value = false;
  } finally {
    clearingLogs.value = false;
  }
}

const parsedGoalMinutes = computed<number | null>(() => {
  const trimmed = goalInputText.value.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < DAILY_GOAL_MIN_MINUTES || num > DAILY_GOAL_MAX_MINUTES) {
    return null;
  }
  return num;
});

const goalValid = computed(() => parsedGoalMinutes.value !== null);

function openGoalDialog(event: MouseEvent) {
  const trigger = event.currentTarget as HTMLButtonElement;
  goalTriggerRef.value = event.detail === 0 ? trigger : null;
  goalInputText.value = String(statsStore.dailyGoalMinutes);
  goalDialogOpen.value = true;
}

function closeGoalDialog() {
  if (!savingGoal.value) goalDialogOpen.value = false;
}

function finishGoalDialog() {
  const trigger = goalTriggerRef.value;
  goalTriggerRef.value = null;
  if (trigger?.isConnected) void nextTick(() => trigger.focus({ preventScroll: true }));
}

function selectGoalPreset(minutes: number) {
  goalInputText.value = String(minutes);
}

async function saveGoalDialog() {
  const nextMinutes = parsedGoalMinutes.value;
  if (savingGoal.value || nextMinutes === null) return;
  savingGoal.value = true;
  try {
    await statsStore.setDailyGoalMinutes(nextMinutes);
    goalDialogOpen.value = false;
  } finally {
    savingGoal.value = false;
  }
}
</script>

<style scoped>
.stats-page {
  width: 100%;
  min-width: 0;
  flex: 1;
  color: var(--md-on-surface);
}

.stats-topbar {
  position: sticky;
  top: 0;
  z-index: 20;
  background: transparent;
}

.stats-topbar-inner {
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

.stats-topbar-title {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.stats-clear-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding-inline: 16px;
  border-radius: 999px;
  touch-action: manipulation;
  transition: background-color 180ms ease, color 180ms ease;
}

@media (hover: hover) and (pointer: fine) {
  .stats-clear-btn:hover {
    color: var(--md-error);
    background: color-mix(in oklab, var(--md-error) 10%, transparent);
  }
}

.stats-clear-btn:active {
  color: var(--md-error);
  background: color-mix(in oklab, var(--md-error) 16%, transparent);
}

.stats-clear-btn:focus-visible {
  outline: 2px solid var(--md-error);
  outline-offset: 2px;
}

.stats-import-status {
  position: sticky;
  top: calc(88px + var(--homura-safe-top, env(safe-area-inset-top, 0px)));
  z-index: 19;
}

.stats-empty-wrap {
  max-width: 1040px;
  margin: 0 auto;
  padding: 24px 28px 48px;
}

.stats-empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 12px;
  max-width: 460px;
  margin: 48px auto;
  padding: 40px 28px;
  border-radius: 32px;
  background: var(--md-surface);
}

.stats-empty-badge {
  position: relative;
  display: grid;
  place-items: center;
  width: 80px;
  height: 80px;
  margin-bottom: 4px;
  color: var(--md-on-primary);
}

.stats-empty-shape {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
}

.stats-empty-icon {
  position: relative;
  color: var(--md-on-primary);
}

.stats-empty-card h2 {
  margin: 0;
  font-size: 18px;
  font-weight: 650;
}

.stats-empty-card p {
  margin: 0;
  color: var(--md-on-surface-variant);
  font-size: 13px;
  line-height: 1.6;
}

.stats-empty-cta {
  margin-top: 8px;
  min-height: 44px;
  padding-inline: 24px;
  border-radius: 999px;
}

.stats-bento {
  container-type: inline-size;
  container-name: stats-bento;
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 1040px;
  margin: 0 auto;
  padding: 4px 28px 40px;
}

/* Row 1: ContinueReading + Total Duration Card */
.stats-row-hero {
  display: grid;
  grid-template-columns: minmax(0, 1.38fr) minmax(0, 1fr);
  gap: 14px;
  align-items: stretch;
}

.stats-row-hero.is-hero-only {
  grid-template-columns: minmax(0, 1fr);
}

.stats-continue-wrap {
  display: grid;
  min-width: 0;
  min-height: 184px;
}

/* Row 2: 3 Expressive KPI Bento Cards */
.stats-row-kpis {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

.stats-kpi-bento {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  display: grid;
  grid-template-rows: 36px 1fr auto;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
  min-height: 128px;
  padding: 16px 18px;
  border: 0;
  border-radius: 22px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 200ms var(--md-ease-emphasized), transform 180ms var(--md-ease-emphasized);
}

.stats-kpi-bento.is-primary {
  grid-template-rows: 38px 1fr auto;
  min-height: 184px;
  padding: 18px 20px;
  border-radius: 24px;
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) 100%
  );
  color: var(--md-on-primary-container);
}

.stats-kpi-bento.is-primary .stats-headline-num {
  font-size: 32px;
  line-height: 1.06;
}

.stats-kpi-bento:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.stats-kpi-bento.is-primary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 86%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 100%, var(--md-surface)) 100%
  );
  transform: scale(0.985);
}

.stats-hero-watermark {
  position: absolute;
  right: -24px;
  bottom: -24px;
  z-index: -1;
  width: 138px;
  height: 138px;
  opacity: 0.16;
  pointer-events: none;
  transition: transform 360ms var(--md-ease-spring), opacity 220ms ease;
}

.stats-kpi-bento.is-primary .stats-kpi-shape-badge {
  color: color-mix(in oklab, var(--md-on-primary-container) 14%, transparent);
}

.stats-kpi-bento.is-primary .stats-kpi-shape-badge :deep(.md3-icon) {
  color: var(--md-on-primary-container);
}

.stats-kpi-bento.is-secondary {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-secondary-container) 72%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-secondary-container) 86%, var(--md-surface)) 100%
  );
  color: var(--md-on-secondary-container);
}

.stats-kpi-bento.is-secondary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-secondary-container) 84%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-secondary-container) 98%, var(--md-surface)) 100%
  );
  transform: scale(0.985);
}

.stats-kpi-bento.is-tertiary {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-tertiary-container) 46%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-tertiary-container) 60%, var(--md-surface)) 100%
  );
  color: var(--md-on-tertiary-container);
}

.stats-kpi-bento.is-tertiary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-tertiary-container) 58%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-tertiary-container) 72%, var(--md-surface)) 100%
  );
  transform: scale(0.985);
}

.stats-kpi-bento.is-warm {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 26%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 40%, var(--md-surface)) 100%
  );
  color: var(--md-on-surface);
}

.stats-kpi-bento.is-warm.is-checked-in {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 42%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 56%, var(--md-surface)) 100%
  );
}

.stats-kpi-bento.is-warm:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 38%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 52%, var(--md-surface)) 100%
  );
  transform: scale(0.985);
}

.stats-kpi-bento.is-warm.is-checked-in:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, var(--md-primary-container) 52%, var(--md-surface)) 0%,
    color-mix(in oklab, var(--md-primary-container) 66%, var(--md-surface)) 100%
  );
  transform: scale(0.985);
}

@media (hover: hover) and (pointer: fine) {
  .stats-kpi-bento.is-primary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-primary-container) 82%, var(--md-surface)) 0%,
      color-mix(in oklab, var(--md-primary-container) 96%, var(--md-surface)) 100%
    );
  }

  .stats-kpi-bento.is-primary:hover .stats-kpi-shape-badge {
    transform: rotate(-10deg) scale(1.08);
  }

  .stats-kpi-bento.is-primary:hover .stats-hero-watermark {
    transform: rotate(12deg) scale(1.06);
    opacity: 0.22;
  }

  .stats-kpi-bento.is-secondary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-secondary-container) 80%, var(--md-surface)) 0%,
      color-mix(in oklab, var(--md-secondary-container) 94%, var(--md-surface)) 100%
    );
  }

  .stats-kpi-bento.is-secondary:hover .stats-kpi-shape-badge {
    transform: rotate(14deg) scale(1.08);
  }

  .stats-kpi-bento.is-tertiary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-tertiary-container) 54%, var(--md-surface)) 0%,
      color-mix(in oklab, var(--md-tertiary-container) 68%, var(--md-surface)) 100%
    );
  }

  .stats-kpi-bento.is-tertiary:hover .stats-ring-wrap {
    transform: scale(1.06);
  }

  .stats-kpi-bento.is-warm:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-primary-container) 34%, var(--md-surface)) 0%,
      color-mix(in oklab, var(--md-primary-container) 48%, var(--md-surface)) 100%
    );
  }

  .stats-kpi-bento.is-warm.is-checked-in:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, var(--md-primary-container) 48%, var(--md-surface)) 0%,
      color-mix(in oklab, var(--md-primary-container) 62%, var(--md-surface)) 100%
    );
  }

  .stats-kpi-bento.is-warm:hover .stats-kpi-shape-badge {
    transform: rotate(-12deg) scale(1.08);
  }
}

.stats-kpi-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  height: 36px;
}

.stats-kpi-eyebrow {
  font-size: 13px;
  font-weight: 600;
  opacity: 0.88;
}

.stats-kpi-shape-badge {
  flex: none;
  width: 36px;
  height: 36px;
  transition: transform 320ms var(--md-ease-spring);
}

.stats-kpi-bento.is-secondary .stats-kpi-shape-badge {
  color: color-mix(in oklab, var(--md-on-secondary-container) 14%, transparent);
}

.stats-kpi-bento.is-secondary .stats-kpi-shape-badge :deep(.md3-icon) {
  color: var(--md-on-secondary-container);
}

.stats-headline-figure {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 3px 5px;
}

.stats-headline-num {
  font-size: 26px;
  font-weight: 700;
  line-height: 1.08;
  letter-spacing: -0.02em;
}

.stats-headline-unit {
  font-size: 12px;
  font-weight: 600;
  opacity: 0.84;
  margin-inline-end: 3px;
  white-space: nowrap;
}

.stats-kpi-pill {
  flex: none;
  justify-self: start;
  align-self: end;
  width: fit-content;
  max-width: 100%;
  padding: 3px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
}
.stats-kpi-pill > .md-fade-text { min-width: 0; }

.stats-kpi-bento.is-primary .stats-kpi-pill {
  background: color-mix(in oklab, var(--md-on-primary-container) 12%, transparent);
}

.stats-kpi-bento.is-secondary .stats-kpi-pill {
  background: color-mix(in oklab, var(--md-on-secondary-container) 11%, transparent);
}

.stats-kpi-bento.is-tertiary .stats-kpi-pill {
  background: color-mix(in oklab, var(--md-on-tertiary-container) 11%, transparent);
}

.stats-kpi-bento.is-warm .stats-kpi-pill {
  background: color-mix(in oklab, var(--md-primary) 12%, transparent);
  color: var(--md-on-surface-variant);
}

.stats-kpi-bento.is-warm .stats-kpi-pill.is-achieved {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: color-mix(in oklab, var(--md-primary) 18%, transparent);
  color: var(--md-primary);
}

.stats-kpi-pill-icon {
  flex: none;
}

.stats-ring-wrap {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 38px;
  height: 38px;
  transition: transform 320ms var(--md-ease-spring);
}

.stats-ring-svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.stats-ring-track {
  fill: none;
  stroke: color-mix(in oklab, var(--md-on-tertiary-container) 16%, transparent);
  stroke-width: 6;
}

.stats-ring-indicator {
  fill: none;
  stroke: var(--md-tertiary);
  stroke-width: 6;
  stroke-linecap: round;
  transition: stroke-dashoffset 360ms var(--md-ease-emphasized);
}

.stats-ring-wrap.is-checkin .stats-ring-track {
  stroke: color-mix(in oklab, var(--md-primary) 18%, transparent);
}

.stats-ring-wrap.is-checkin .stats-ring-indicator {
  stroke: var(--md-primary);
}

.stats-checkin-core {
  position: absolute;
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  border-radius: 50%;
  color: var(--md-primary);
  transition:
    background-color 220ms ease,
    color 220ms ease,
    transform 280ms var(--md-ease-spring);
}

.stats-ring-wrap.is-checkin.is-complete .stats-checkin-core {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.stats-ring-wrap.is-checkin.is-celebrating {
  animation: stats-checkin-pop 640ms var(--md-ease-spring);
}

@keyframes stats-checkin-pop {
  0% { transform: scale(0.84); }
  45% { transform: scale(1.18); }
  75% { transform: scale(0.96); }
  100% { transform: scale(1); }
}

.stats-ring-label {
  position: absolute;
  font-size: 10.5px;
  font-weight: 700;
  color: var(--md-on-tertiary-container);
}

/* Lower 4 Bento Cards: Compact Unified Grid */
.stats-lower-bento {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.08fr);
  grid-template-areas:
    "trend heatmap ranking"
    "composition composition ranking";
  gap: 14px;
  align-items: stretch;
}

.stats-trend-card { grid-area: trend; }
.stats-heatmap-card { grid-area: heatmap; justify-content: space-between; }
.stats-composition-card { grid-area: composition; }
.stats-ranking-card { grid-area: ranking; }

.stats-surface-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 20px;
  border-radius: 26px;
  background: var(--md-surface);
  scroll-margin-top: 112px;
  outline: 2px solid transparent;
  outline-offset: -2px;
  transition: outline-color 280ms var(--md-ease-emphasized);
}

.stats-surface-card.is-highlighted {
  outline-color: color-mix(in oklab, var(--md-primary) 55%, transparent);
}

.stats-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 10px;
  min-height: 30px;
  flex-wrap: wrap;
}

.stats-card-head h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.stats-readout-row {
  display: flex;
  align-items: center;
  min-height: 24px;
  margin-top: -4px;
  min-width: 0;
}

.stats-readout-pill {
  max-width: 100%;
  min-width: 0;
  padding: 3px 10px;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 550;
}

.stats-assist-chip {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 40px;
  min-height: 40px;
  padding: 0 16px 0 8px;
  margin-block: -4px;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--md-on-surface);
  font-size: 13px;
  font-weight: 550;
  letter-spacing: 0.01em;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  touch-action: manipulation;
  transition:
    color 200ms var(--md-ease-emphasized),
    transform 160ms var(--md-ease-spring);
}

.stats-assist-chip::before {
  content: '';
  position: absolute;
  inset: 4px 0;
  z-index: 0;
  border-radius: 999px;
  background: var(--md-surface-container);
  box-shadow: none;
  transition:
    background-color 200ms var(--md-ease-emphasized),
    box-shadow 160ms ease;
}

.stats-assist-chip > * {
  position: relative;
  z-index: 1;
}

.stats-assist-chip-icon {
  flex: none;
  width: 18px;
  height: 18px;
  font-size: 18px;
  color: var(--md-primary);
}

@media (hover: hover) and (pointer: fine) {
  .stats-assist-chip:hover::before {
    background: color-mix(in oklab, var(--md-primary) 8%, var(--md-surface-container));
  }
}

.stats-assist-chip:active {
  transform: scale(0.97);
}

.stats-assist-chip:active::before {
  background: color-mix(in oklab, var(--md-primary) 12%, var(--md-surface-container));
}

.stats-assist-chip:focus-visible {
  outline: none;
}

.stats-assist-chip:focus-visible::before {
  box-shadow: inset 0 0 0 2px var(--md-primary);
}

.stats-chip-group {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  margin-block: -4px;
}

/* Soft fade for Trend range switch & Composition metric readout */
.stats-fade-soft-enter-active {
  transition:
    opacity 180ms var(--md-ease-emphasized),
    transform 180ms var(--md-ease-emphasized);
}

.stats-fade-soft-leave-active {
  transition: opacity 90ms ease-in;
}

.stats-fade-soft-enter-from {
  opacity: 0;
  transform: translateY(3px);
}

.stats-fade-soft-leave-to {
  opacity: 0;
}

.stats-upgrade-hint {
  margin: 0;
  padding: 9px 12px;
  border-radius: 12px;
  background: var(--md-surface-container);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.5;
}

/* Clean Bar Chart with pixel-aligned Y-axis */
.stats-bars-frame {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  margin-block: auto;
}

.stats-bars-yaxis {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  height: 120px;
  margin-top: 4px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 1;
  text-align: right;
  user-select: none;
}

.stats-bars-plot {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.stats-bars-guides {
  position: absolute;
  inset: 4px 0 22px 0;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  pointer-events: none;
}

.stats-bars-guides span {
  display: block;
  width: 100%;
  border-top: 1px dashed color-mix(in oklab, var(--md-outline-variant) 50%, transparent);
}

.stats-bars-guides span.is-baseline {
  border-top-style: solid;
  border-top-color: color-mix(in oklab, var(--md-outline-variant) 80%, transparent);
}

.stats-bars-grid {
  position: relative;
  z-index: 1;
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  align-items: end;
}

.stats-bars-grid.is-thirty {
  grid-template-columns: repeat(30, minmax(0, 1fr));
  gap: 3px;
}

.stats-bar-col {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 4px 2px 0;
  border: 0;
  border-radius: 10px;
  background: transparent;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 160ms ease;
}

.stats-bar-col.is-active {
  background: color-mix(in oklab, var(--md-primary) 9%, transparent);
}

.stats-bar-col:active {
  background: color-mix(in oklab, var(--md-primary) 14%, transparent);
}

.stats-bar-col:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.stats-bar-stage {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 100%;
  height: 120px;
}

.stats-bar-fill {
  width: 100%;
  max-width: 30px;
  min-height: 3px;
  border-radius: 999px 999px 4px 4px;
  transform-origin: bottom center;
  background: color-mix(in oklab, var(--md-primary) 42%, var(--md-surface-highest));
  transition: height 280ms var(--md-ease-emphasized), background-color 160ms ease, transform 180ms var(--md-ease-emphasized);
}

.stats-bars-grid.is-thirty .stats-bar-fill {
  max-width: 12px;
  border-radius: 999px 999px 2px 2px;
}

.stats-bar-col.is-empty .stats-bar-fill {
  background: color-mix(in oklab, var(--md-outline-variant) 65%, transparent);
}

.stats-bar-col.is-active:not(.is-empty) .stats-bar-fill {
  background: var(--md-primary);
}

@media (hover: hover) and (pointer: fine) {
  .stats-bar-col:hover {
    background: var(--md-surface-low);
  }

  .stats-bar-col:not(.is-empty):hover .stats-bar-fill {
    background: var(--md-primary);
    transform: scaleY(1.03);
  }
}

.stats-bar-label {
  min-height: 16px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}

.stats-bar-col.is-active .stats-bar-label {
  color: var(--md-primary);
  font-weight: 650;
}

/* Heatmap Card */
.stats-heatmap-body {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 8px;
  align-items: stretch;
  margin-block: auto;
}

.stats-heatmap-weekdays {
  display: grid;
  grid-template-rows: repeat(7, 1fr);
  gap: 4px;
  align-items: center;
  color: var(--md-on-surface-variant);
  font-size: 10px;
  line-height: 1;
}

.stats-heatmap-grid {
  display: grid;
  grid-template-columns: repeat(12, minmax(0, 1fr));
  grid-template-rows: repeat(7, 1fr);
  grid-auto-flow: column;
  gap: 4px;
}

.stats-heatmap-cell {
  position: relative;
  aspect-ratio: 1;
  width: 100%;
  padding: 0;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
  touch-action: manipulation;
  transition: transform 140ms var(--md-ease-emphasized), outline-color 120ms ease;
}

.stats-heatmap-cell:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
  z-index: 2;
}

@media (hover: hover) and (pointer: fine) {
  .stats-heatmap-cell:not(.is-future):hover {
    transform: scale(1.18);
    z-index: 1;
  }
}

.stats-heatmap-cell:not(.is-future):active {
  transform: scale(0.95);
}

.stats-heatmap-cell.is-future {
  opacity: 0.35;
  cursor: default;
}

.stats-heatmap-cell.is-selected:not(.is-future) {
  outline: 2px solid var(--md-primary);
  outline-offset: 1px;
}

.stats-heatmap-cell.is-today:not(.is-selected) {
  outline: 1.5px solid color-mix(in oklab, var(--md-primary) 55%, transparent);
  outline-offset: 1px;
}

.level-0 {
  background: var(--md-surface-highest);
}

.level-1 {
  background: color-mix(in oklab, var(--md-primary) 20%, var(--md-surface-container));
}

.level-2 {
  background: color-mix(in oklab, var(--md-primary) 34%, var(--md-surface-container));
}

.level-3 {
  background: color-mix(in oklab, var(--md-primary) 48%, var(--md-surface-container));
}

.level-4 {
  background: color-mix(in oklab, var(--md-primary) 60%, var(--md-surface-container));
}

.stats-heatmap-cell.is-checked-in:not(.is-future) {
  background: var(--md-primary);
}

.stats-heatmap-cell.is-checked-in:not(.is-future)::after {
  content: '';
  position: absolute;
  inset: 0;
  width: 3.5px;
  height: 3.5px;
  margin: auto;
  border-radius: 50%;
  background: color-mix(in oklab, var(--md-on-primary) 92%, transparent);
  pointer-events: none;
}

.stats-heatmap-legend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  color: var(--md-on-surface-variant);
  font-size: 11px;
}

.stats-heatmap-legend-checkin,
.stats-heatmap-legend-scale {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.stats-heatmap-legend-checkin {
  gap: 6px;
}

.heatmap-dot {
  position: relative;
  display: inline-block;
  width: 10px;
  height: 10px;
  border-radius: 3px;
}

.heatmap-dot.is-checked-in {
  background: var(--md-primary);
}

.heatmap-dot.is-checked-in::after {
  content: '';
  position: absolute;
  inset: 0;
  width: 3px;
  height: 3px;
  margin: auto;
  border-radius: 50%;
  background: color-mix(in oklab, var(--md-on-primary) 92%, transparent);
}

/* Composition Card: Donut + Expressive Linear + Format Chips */
.stats-comp-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.stats-comp-details {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.stats-donut-row {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  padding-block: 2px;
}

.stats-donut-visual {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: 132px;
  height: 132px;
}

.stats-donut-svg {
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
}

.stats-donut-track {
  fill: none;
  stroke: var(--md-surface-highest);
  stroke-width: 11;
}

.stats-donut-arc {
  fill: none;
  stroke-width: 11;
  stroke-linecap: round;
  pointer-events: stroke;
  cursor: pointer;
  transition:
    stroke-dasharray 320ms var(--md-ease-emphasized),
    stroke-dashoffset 320ms var(--md-ease-emphasized),
    stroke-width 180ms ease,
    opacity 180ms ease;
}

.stats-donut-arc.is-hovered {
  stroke-width: 13.5;
}

.stats-donut-arc.is-dimmed {
  opacity: 0.36;
}

.stats-donut-arc.is-manga {
  stroke: var(--md-primary);
}

.stats-donut-arc.is-novel {
  stroke: var(--md-tertiary);
}

.stats-donut-center {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 2px;
  max-width: 84px;
}

.stats-donut-center span {
  font-size: 11px;
  color: var(--md-on-surface-variant);
}

.stats-donut-center strong {
  font-size: 14px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--md-on-surface);
}

.stats-donut-legend {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-width: 136px;
}

.stats-donut-legend-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 44px;
  padding: 6px 10px;
  margin: -4px -10px;
  border: 0;
  border-radius: 12px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 160ms ease;
}

.stats-donut-legend-item.is-hovered {
  background: color-mix(in oklab, var(--md-on-surface) 5%, transparent);
}

.stats-donut-legend-item.is-pinned {
  background: color-mix(in oklab, var(--md-primary) 9%, transparent);
}

.stats-donut-legend-item:active {
  background: color-mix(in oklab, var(--md-on-surface) 9%, transparent);
}

.stats-donut-legend-item:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

@media (hover: hover) and (pointer: fine) {
  .stats-donut-legend-item:hover {
    background: color-mix(in oklab, var(--md-on-surface) 5%, transparent);
  }
}

.stats-donut-legend-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.stats-donut-legend-copy span {
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.stats-donut-legend-copy strong {
  font-size: 14px;
  font-weight: 600;
  color: var(--md-on-surface);
}

.stats-comp-block {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

.stats-comp-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  font-size: 13px;
  font-weight: 600;
}

.stats-comp-head > span:last-child {
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 500;
}

.stats-m3-linear {
  display: flex;
  gap: 4px;
  height: 10px;
}

.stats-m3-seg {
  height: 100%;
  border-radius: 999px;
  min-width: 8px;
  transition: flex-grow 320ms var(--md-ease-emphasized);
}

.stats-m3-seg.is-finished,
.legend-dot.is-finished,
.legend-dot.is-manga {
  background: var(--md-primary);
}

.legend-dot.is-novel {
  background: var(--md-tertiary);
}

.stats-m3-seg.is-reading,
.legend-dot.is-reading {
  background: var(--md-secondary);
}

.stats-m3-seg.is-unread,
.legend-dot.is-unread {
  background: var(--md-surface-highest);
}

.stats-legend-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
}

.stats-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--md-on-surface-variant);
}

.stats-legend-item b {
  color: var(--md-on-surface);
  font-weight: 600;
}

.legend-dot {
  flex: none;
  width: 9px;
  height: 9px;
  border-radius: 50%;
}

.stats-format-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.stats-format-chip {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 30px;
  padding: 0 5px 0 12px;
  border: 0;
  border-radius: 999px;
  background: var(--md-surface-container);
  font-size: 12px;
}

.stats-format-chip-name {
  font-weight: 600;
  color: var(--md-on-surface);
}

.stats-format-chip-count {
  display: grid;
  place-items: center;
  min-width: 22px;
  height: 20px;
  padding-inline: 7px;
  border-radius: 999px;
  background: var(--md-surface);
  color: var(--md-on-surface-variant);
  font-size: 11px;
  font-weight: 600;
}

/* Standard M3 List for Rankings */
.stats-ranking-stage {
  position: relative;
  min-width: 0;
}

.stats-ranking-stage.is-transitioning {
  overflow: hidden;
}

.stats-ranking-pane {
  min-width: 0;
}

.stats-axis-forward-enter-active,
.stats-axis-backward-enter-active {
  transition:
    opacity 220ms var(--md-ease-emphasized),
    transform 240ms var(--md-ease-emphasized);
}

.stats-axis-forward-leave-active,
.stats-axis-backward-leave-active {
  transition:
    opacity 110ms ease-in,
    transform 120ms ease-in;
}

.stats-axis-forward-enter-from {
  opacity: 0;
  transform: translateX(14px);
}

.stats-axis-forward-leave-to {
  opacity: 0;
  transform: translateX(-14px);
}

.stats-axis-backward-enter-from {
  opacity: 0;
  transform: translateX(-14px);
}

.stats-axis-backward-leave-to {
  opacity: 0;
  transform: translateX(14px);
}

.stats-m3-list {
  display: flex;
  flex-direction: column;
}

.stats-m3-list-item {
  display: grid;
  grid-template-columns: 26px 36px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 8px;
  border: 0;
  border-radius: 14px;
  background: transparent;
  color: var(--md-on-surface);
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: background-color 160ms ease;
}

.stats-m3-list-item:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

.stats-m3-list-item + .stats-m3-list-item {
  position: relative;
}

.stats-m3-list-item + .stats-m3-list-item::before {
  content: '';
  position: absolute;
  top: 0;
  left: 42px;
  right: 8px;
  height: 1px;
  background: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
  pointer-events: none;
}

@media (hover: hover) and (pointer: fine) {
  .stats-m3-list-item:hover {
    background: color-mix(in oklab, var(--md-on-surface) 5%, transparent);
  }

  .stats-m3-list-item:hover .stats-m3-cover img {
    transform: scale(1.04);
  }
}

.stats-m3-list-item:active {
  background: color-mix(in oklab, var(--md-on-surface) 9%, transparent);
}

.stats-m3-rank {
  display: grid;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 50%;
  background: var(--md-surface-high);
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 700;
}

.stats-m3-rank.is-top {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}

.stats-m3-cover {
  display: grid;
  place-items: center;
  width: 36px;
  height: 48px;
  border-radius: 7px;
  background: var(--md-surface-highest);
  color: var(--md-on-surface-variant);
  overflow: hidden;
}

.stats-m3-cover.is-flight-slot {
  background: color-mix(in oklab, var(--md-surface-high) 52%, transparent);
}

.stats-m3-cover.is-flight-slot > * {
  opacity: 0;
}

.stats-m3-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  transition: transform 240ms var(--md-ease-emphasized);
}

.stats-m3-body {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.stats-m3-title-row {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 10px;
  min-width: 0;
}

.stats-m3-title {
  min-width: 0;
  font-size: 14px;
  font-weight: 600;
}

.stats-m3-trailing {
  flex: none;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-primary);
}

.stats-m3-sub {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
}

.stats-m3-sub > span:last-child {
  min-width: 0;
  white-space: nowrap;
}

.stats-m3-item-progress {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 6px;
  margin-top: 2px;
}

.stats-m3-item-active {
  height: 4px;
  border-radius: 999px;
  background: var(--md-primary);
  min-width: 4px;
}

.stats-m3-item-track {
  position: relative;
  display: flex;
  align-items: center;
  height: 4px;
  border-radius: 999px;
  background: var(--md-surface-highest);
}

.stats-m3-item-stop {
  position: absolute;
  right: 0;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--md-primary);
}

.stats-rank-empty {
  margin: 24px 0;
  text-align: center;
  color: var(--md-on-surface-variant);
  font-size: 13px;
}

.stats-clear-dialog-copy {
  margin: 0;
  text-align: center;
  font-size: 13.5px;
  line-height: 1.65;
  color: var(--md-on-surface-variant);
}

.stats-goal-form {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.stats-goal-presets {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-block: 0;
}

.stats-goal-input-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stats-goal-input {
  flex: 1;
  min-width: 0;
}

.stats-goal-unit {
  flex: none;
  font-size: 13px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
}

@container stats-bento (min-width: 900px) {
  .stats-comp-body {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 24px;
    align-items: center;
  }

  .stats-comp-details .stats-comp-block:first-child {
    padding-top: 0;
    border-top: 0;
  }
}

@container stats-bento (max-width: 899px) {
  .stats-lower-bento {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    grid-template-areas:
      "trend heatmap"
      "composition ranking";
  }
}

@container stats-bento (max-width: 720px) {
  .stats-row-kpis {
    gap: 12px;
  }

  .stats-kpi-bento {
    padding: 14px 16px;
  }

  .stats-headline-num {
    font-size: 24px;
  }
}

@media (max-width: 899px) {
  .stats-topbar-inner {
    min-height: 80px;
    padding: 16px 16px 12px;
  }

  .stats-bento {
    gap: 14px;
    padding: 8px 16px 24px;
  }

  .stats-surface-card {
    scroll-margin-top: calc(88px + var(--homura-safe-top, env(safe-area-inset-top, 0px)));
    padding: 18px;
    border-radius: 24px;
  }

  .stats-kpi-bento {
    padding: 14px 16px;
    border-radius: 20px;
  }

  .stats-kpi-bento.is-primary {
    padding: 18px;
    border-radius: 22px;
  }

  .stats-kpi-bento.is-primary .stats-headline-num {
    font-size: 28px;
  }

  .stats-headline-num {
    font-size: 24px;
  }

  .stats-bars-grid.is-thirty {
    gap: 2px;
  }

  .stats-heatmap-weekdays,
  .stats-heatmap-grid {
    gap: 3px;
  }
}

@container stats-bento (max-width: 679px) {
  .stats-row-hero,
  .stats-lower-bento {
    grid-template-columns: minmax(0, 1fr);
  }

  .stats-lower-bento {
    grid-template-areas:
      "trend"
      "heatmap"
      "composition"
      "ranking";
  }

  .stats-kpi-bento,
  .stats-kpi-bento.is-primary {
    grid-template-rows: 36px 1fr auto;
    min-height: 128px;
    padding: 14px 16px;
    border-radius: 20px;
  }

  .stats-kpi-bento.is-primary .stats-headline-num {
    font-size: 24px;
    line-height: 1.08;
  }

  .stats-hero-watermark {
    right: -20px;
    bottom: -26px;
    width: 104px;
    height: 104px;
  }
}

@container stats-bento (max-width: 559px) {
  .stats-row-kpis {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (prefers-reduced-motion: reduce) {
  .stats-clear-btn,
  .stats-hero-watermark,
  .stats-kpi-bento,
  .stats-kpi-shape-badge,
  .stats-ring-wrap,
  .stats-checkin-core,
  .stats-assist-chip,
  .stats-assist-chip::before,
  .stats-surface-card,
  .stats-axis-forward-enter-active,
  .stats-axis-forward-leave-active,
  .stats-axis-backward-enter-active,
  .stats-axis-backward-leave-active,
  .stats-fade-soft-enter-active,
  .stats-fade-soft-leave-active,
  .stats-bar-col,
  .stats-bar-fill,
  .stats-ring-indicator,
  .stats-donut-arc,
  .stats-donut-legend-item,
  .stats-m3-list-item,
  .stats-m3-cover img,
  .stats-m3-seg,
  .stats-heatmap-cell {
    transition: none;
  }

  .stats-kpi-bento:active,
  .stats-assist-chip:active,
  .stats-axis-forward-enter-from,
  .stats-axis-forward-leave-to,
  .stats-axis-backward-enter-from,
  .stats-axis-backward-leave-to,
  .stats-fade-soft-enter-from,
  .stats-kpi-bento.is-primary:hover .stats-hero-watermark,
  .stats-kpi-bento:hover .stats-kpi-shape-badge,
  .stats-kpi-bento:hover .stats-ring-wrap,
  .stats-bar-col:hover .stats-bar-fill,
  .stats-heatmap-cell:hover,
  .stats-heatmap-cell:active,
  .stats-m3-list-item:hover .stats-m3-cover img {
    transform: none;
  }

  .stats-ring-wrap.is-checkin.is-celebrating {
    animation: none;
  }
}

html[data-surface-material="frosted"] .stats-surface-card,
html[data-surface-material="frosted"] .stats-empty-card {
  background: var(--md-glass-surface);
  -webkit-backdrop-filter: var(--md-glass-blur);
  backdrop-filter: var(--md-glass-blur);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-surface-material="frosted"] .stats-kpi-bento {
  --stats-kpi-glass-alpha: calc(74% + (50 - var(--md-glass-level, 50)) * 0.4%);
  -webkit-backdrop-filter: var(--md-glass-blur);
  backdrop-filter: var(--md-glass-blur);
  box-shadow: inset 0 0 0 1px var(--md-glass-border);
}

html[data-mode="dark"][data-surface-material="frosted"] .stats-kpi-bento {
  --stats-kpi-glass-alpha: calc(78% + (50 - var(--md-glass-level, 50)) * 0.36%);
}

@media (prefers-reduced-transparency: reduce) {
  html[data-surface-material="frosted"] .stats-kpi-bento {
    --stats-kpi-glass-alpha: calc(88% + (50 - var(--md-glass-level, 50)) * 0.2%);
  }
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-primary {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 74%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 88%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-primary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 86%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 100%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-secondary {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 72%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 86%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-secondary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 84%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 98%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-tertiary {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 46%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 60%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-tertiary:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 58%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 72%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-warm {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 26%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 40%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-warm.is-checked-in {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 42%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 56%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-warm:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 38%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 52%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

html[data-surface-material="frosted"] .stats-kpi-bento.is-warm.is-checked-in:active {
  background: linear-gradient(
    180deg,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 52%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
    color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 66%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
  );
}

@media (hover: hover) and (pointer: fine) {
  html[data-surface-material="frosted"] .stats-kpi-bento.is-primary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 82%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 96%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
    );
  }

  html[data-surface-material="frosted"] .stats-kpi-bento.is-secondary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 80%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
      color-mix(in oklab, color-mix(in oklab, var(--md-secondary-container) 94%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
    );
  }

  html[data-surface-material="frosted"] .stats-kpi-bento.is-tertiary:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 54%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
      color-mix(in oklab, color-mix(in oklab, var(--md-tertiary-container) 68%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
    );
  }

  html[data-surface-material="frosted"] .stats-kpi-bento.is-warm:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 34%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 48%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
    );
  }

  html[data-surface-material="frosted"] .stats-kpi-bento.is-warm.is-checked-in:hover {
    background: linear-gradient(
      180deg,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 48%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 0%,
      color-mix(in oklab, color-mix(in oklab, var(--md-primary-container) 62%, var(--md-surface)) var(--stats-kpi-glass-alpha), transparent) 100%
    );
  }

  html[data-surface-material="frosted"] .stats-surface-card .stats-assist-chip:hover::before {
    background: color-mix(in oklab, var(--md-primary) 8%, var(--md-glass-control));
  }
}

html[data-surface-material="frosted"] .stats-surface-card .md-filter-chip {
  --md-filter-chip-bg: var(--md-glass-control);
}

html[data-surface-material="frosted"] .stats-surface-card .stats-readout-pill,
html[data-surface-material="frosted"] .stats-surface-card .stats-upgrade-hint,
html[data-surface-material="frosted"] .stats-surface-card .stats-format-chip {
  background: var(--md-glass-control);
}

html[data-surface-material="frosted"] .stats-surface-card .stats-format-chip-count {
  background: var(--md-glass-sheet-card);
}

html[data-surface-material="frosted"] .stats-surface-card .stats-assist-chip::before {
  background: var(--md-glass-control);
}

html[data-surface-material="frosted"] .stats-surface-card .stats-assist-chip:active::before {
  background: color-mix(in oklab, var(--md-primary) 12%, var(--md-glass-control));
}

html[data-surface-material="frosted"] .stats-surface-card .level-0 {
  background: color-mix(in oklab, var(--md-surface-highest) 62%, transparent);
}
</style>
