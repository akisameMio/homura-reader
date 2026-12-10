<template>
  <div
    ref="rootEl"
    class="toc-tree"
    :class="{
      'is-virtualized': virtualized,
      'is-compact-density': density === 'detail',
      'has-connected-root': connectedRoot
    }"
    role="tree"
    :aria-label="label"
  >
    <div v-if="virtualized && topSpacer > 0" :style="{ height: `${topSpacer}px` }" aria-hidden="true"></div>

    <div class="toc-tree-rows">
      <div
        v-for="(row, localIdx) in visibleRows"
        :key="row.key"
        :data-row-key="row.key"
        class="toc-tree-row"
        :class="row.kind === 'expand-toggle'
          ? {
              'is-expand-row': true,
              'is-expanded': row.expanded,
              'is-virtual-item': virtualized,
              'has-active-child': row.hasActiveDescendant
            }
          : {
              'is-node-row': true,
              'is-active': row.isActive,
              'is-branch-node': row.hasChildren,
              'is-expanded': row.expanded,
              'is-virtual-item': virtualized,
              'is-first-root': !connectedRoot && startIndex + localIdx === 0 && row.depth === 0
            }"
        role="treeitem"
        :aria-level="row.depth + 1"
        :aria-expanded="row.kind === 'expand-toggle' ? row.expanded : (row.hasChildren ? row.expanded : undefined)"
        :aria-setsize="virtualized ? totalCount : undefined"
        :aria-posinset="virtualized ? startIndex + localIdx + 1 : undefined"
      >
        <!-- 展开 / 收起统一分支开关行（原地旋转切换，不跳动） -->
        <template v-if="row.kind === 'expand-toggle'">
          <span class="toc-tree-rails" aria-hidden="true">
            <span
              v-for="col in Math.min(row.depth, maxVisualDepth)"
              :key="col"
              class="toc-rail-slot"
              :class="{ 'has-line': row.rails[col - 1] }"
            ></span>
            <span class="toc-rail-slot is-branch" :class="{ 'is-last': row.isLastChild }">
              <span class="toc-expand-stub" aria-hidden="true"></span>
            </span>
          </span>
          <button
            type="button"
            class="toc-expand-btn"
            :class="{ 'is-expanded': row.expanded }"
            :disabled="disabled"
            @click="onToggle(row.nodeId)"
          >
            <span class="toc-expand-dot" aria-hidden="true"></span>
            <span class="toc-expand-label">{{ row.expanded ? t('收起 {0} 节', { 0: row.descendantCount }) : t('展开 {0} 节', { 0: row.descendantCount }) }}</span>
            <MdIcon name="expand_more" :size="16" class="toc-expand-chevron" :class="{ 'is-expanded': row.expanded }" />
          </button>
        </template>

        <!-- 普通章节 / 分组节点行 -->
        <template v-else>
          <span class="toc-tree-rails" aria-hidden="true">
            <span
              v-for="col in Math.min(row.depth, maxVisualDepth)"
              :key="col"
              class="toc-rail-slot"
              :class="{ 'has-line': row.rails[col - 1] }"
            ></span>
            <span
              class="toc-rail-slot is-branch"
              :class="{
                'is-last': row.isLastChild,
                'is-first-root': !connectedRoot && startIndex + localIdx === 0 && row.depth === 0
              }"
            ></span>
            <span
              class="toc-node-anchor"
              :class="{
                'has-child-rail': row.hasChildRail && row.depth < maxVisualDepth,
                'is-active': row.isActive,
                'is-parent': row.hasChildren
              }"
            >
              <span class="toc-node-dot"></span>
            </span>
          </span>

          <button
            type="button"
            class="toc-node-btn"
            :class="{
              'is-active': row.isActive,
              'is-group-only': row.disabled && row.hasChildren
            }"
            :aria-current="row.isActive ? currentMarker : undefined"
            :disabled="disabled || (row.disabled && !row.hasChildren)"
            :title="row.title"
            @click="onNodeClick(row)"
          >
            <span v-if="row.indexLabel" class="toc-node-index" aria-hidden="true">{{ row.indexLabel }}</span>
            <span class="toc-node-label">{{ row.title }}</span>
            <MdIcon v-if="showTrailingArrow && !row.hasChildren" class="toc-node-arrow" name="chevron_right" :size="18" />
          </button>


        </template>
      </div>
    </div>

    <div v-if="virtualized && bottomSpacer > 0" :style="{ height: `${bottomSpacer}px` }" aria-hidden="true"></div>
  </div>
</template>

<script setup lang="ts" generic="T">
import { nextTick, onBeforeUnmount, shallowRef } from 'vue';
import MdIcon from './MdIcon.vue';
import type { TocVisibleRow } from '../services/tocTree.ts';
import { prefersReducedMotion } from '../services/spring.ts';
import { useI18n } from '../composables/useI18n.ts';

const props = withDefaults(defineProps<{
  visibleRows: TocVisibleRow<T>[];
  totalCount: number;
  label: string;
  virtualized?: boolean;
  startIndex?: number;
  topSpacer?: number;
  bottomSpacer?: number;
  currentMarker?: 'page' | 'true';
  disabled?: boolean;
  showTrailingArrow?: boolean;
  density?: 'drawer' | 'detail';
  maxVisualDepth?: number;
  connectedRoot?: boolean;
}>(), {
  virtualized: false,
  startIndex: 0,
  topSpacer: 0,
  bottomSpacer: 0,
  currentMarker: 'true',
  disabled: false,
  showTrailingArrow: false,
  density: 'drawer',
  maxVisualDepth: 4,
  connectedRoot: false
});

const emit = defineEmits<{
  select: [row: TocVisibleRow<T>];
  toggle: [nodeId: string];
}>();

const { t } = useI18n();
const rootEl = shallowRef<HTMLElement | null>(null);

const EXPAND_MOVE_MS = 260;
const EXPAND_ENTER_MS = 200;
const COLLAPSE_MOVE_MS = 240;
const COLLAPSE_ROW_MS = 115;
const TREE_EASING = 'cubic-bezier(0.2, 0, 0, 1)';

let animToken = 0;
const activeAnimations = new Set<Animation>();
let activeGhost: HTMLElement | null = null;
let activeBridge: HTMLElement | null = null;
let bridgedSlots: HTMLElement[] = [];

function trackAnimation(anim: Animation) {
  activeAnimations.add(anim);
  anim.finished
    .catch(() => {})
    .finally(() => {
      activeAnimations.delete(anim);
    });
  return anim;
}

function releaseBridgedSlots() {
  for (const slot of bridgedSlots) {
    slot.classList.remove('is-rail-bridged');
  }
  bridgedSlots = [];
}

function clearRunningTransitions() {
  for (const anim of activeAnimations) anim.cancel();
  activeAnimations.clear();
  if (activeGhost) {
    activeGhost.remove();
    activeGhost = null;
  }
  if (activeBridge) {
    activeBridge.remove();
    activeBridge = null;
  }
  releaseBridgedSlots();
}

function queryRowElements(): HTMLElement[] {
  if (!rootEl.value) return [];
  return Array.from(rootEl.value.querySelectorAll<HTMLElement>('.toc-tree-rows > .toc-tree-row[data-row-key]'));
}

function getContinuousRailCols(rowEl: HTMLElement): number[] {
  const railsEl = rowEl.querySelector('.toc-tree-rails');
  if (!railsEl) return [];
  const slots = Array.from(railsEl.querySelectorAll<HTMLElement>('.toc-rail-slot:not(.is-branch)'));
  const cols: number[] = [];
  slots.forEach((slot, idx) => {
    if (slot.classList.contains('has-line')) cols.push(idx);
  });
  return cols;
}

function mountRailBridge(
  treeEl: HTMLElement,
  anchorEl: HTMLElement,
  gapHeight: number,
  mode: 'expand' | 'collapse',
  durationMs: number
): number[] {
  if (gapHeight <= 0.5) return [];
  const cols = getContinuousRailCols(anchorEl);
  if (!cols.length) return [];

  const treeRect = treeEl.getBoundingClientRect();
  const anchorRect = anchorEl.getBoundingClientRect();

  const bridge = document.createElement('div');
  bridge.className = 'toc-rail-bridge';
  bridge.setAttribute('aria-hidden', 'true');
  bridge.style.top = `${anchorRect.bottom - treeRect.top - 0.5}px`;
  bridge.style.height = `${gapHeight + 1}px`;

  for (const col of cols) {
    const line = document.createElement('span');
    line.className = 'toc-rail-bridge-line';
    line.style.left = `calc(2px + ${col} * var(--toc-rail-step) + var(--toc-rail-step) / 2 - var(--toc-rail-width) / 2)`;
    bridge.appendChild(line);
  }

  activeBridge = bridge;
  treeEl.appendChild(bridge);

  const keyframes: Keyframe[] = mode === 'collapse'
    ? [{ transform: 'scaleY(1)' }, { transform: 'scaleY(0)' }]
    : [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }];

  const anim = trackAnimation(
    bridge.animate(keyframes, { duration: durationMs, easing: TREE_EASING })
  );
  anim.finished
    .catch(() => {})
    .finally(() => {
      if (activeBridge === bridge) {
        bridge.remove();
        activeBridge = null;
        releaseBridgedSlots();
      }
    });

  return cols;
}

function maskExpandedRailCols(rows: HTMLElement[], cols: number[]) {
  if (!cols.length) return;
  const colSet = new Set(cols);
  rows.forEach(row => {
    const slots = row.querySelectorAll<HTMLElement>('.toc-rail-slot:not(.is-branch)');
    slots.forEach((slot, idx) => {
      if (colSet.has(idx) && slot.classList.contains('has-line')) {
        slot.classList.add('is-rail-bridged');
        bridgedSlots.push(slot);
      }
    });
  });
}

function stripGhostRailCols(ghost: HTMLElement, cols: number[]) {
  if (!cols.length) return;
  const colSet = new Set(cols);
  const ghostRows = ghost.querySelectorAll<HTMLElement>('.toc-tree-row');
  ghostRows.forEach(row => {
    const slots = row.querySelectorAll<HTMLElement>('.toc-rail-slot:not(.is-branch)');
    slots.forEach((slot, idx) => {
      if (colSet.has(idx)) slot.classList.remove('has-line');
    });
  });
}

function createCollapseGhost(
  treeEl: HTMLElement,
  rows: HTMLElement[],
  parentId: string
): { ghost: HTMLElement } | null {
  const parentIdx = rows.findIndex(el => el.dataset.rowKey === parentId);
  if (parentIdx < 0) return null;
  const parentEl = rows[parentIdx];
  if (!parentEl.classList.contains('is-expanded')) return null;

  const parentLevel = Number(parentEl.getAttribute('aria-level') || '1');
  const ownToggleKey = `${parentId}::expand`;
  const descendants: HTMLElement[] = [];
  for (let i = parentIdx + 1; i < rows.length; i++) {
    const level = Number(rows[i].getAttribute('aria-level') || '1');
    if (level <= parentLevel) break;
    if (rows[i].dataset.rowKey === ownToggleKey) continue;
    descendants.push(rows[i]);
  }
  if (!descendants.length) return null;

  const treeRect = treeEl.getBoundingClientRect();
  const firstRect = descendants[0].getBoundingClientRect();
  const lastRect = descendants[descendants.length - 1].getBoundingClientRect();
  if (lastRect.bottom - firstRect.top <= 0) return null;

  const ghost = document.createElement('div');
  ghost.className = 'toc-collapse-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  ghost.style.top = `${firstRect.top - treeRect.top}px`;

  for (const el of descendants) {
    ghost.appendChild(el.cloneNode(true));
  }
  return { ghost };
}

function animateGpuToggle(nodeId: string) {
  const treeEl = rootEl.value;
  if (
    !treeEl ||
    props.virtualized ||
    prefersReducedMotion() ||
    typeof treeEl.animate !== 'function'
  ) {
    emit('toggle', nodeId);
    return;
  }

  // 先打断上一次未完成的过渡，保证快速连点绝不残留或错位
  clearRunningTransitions();
  const token = ++animToken;

  const beforeRows = queryRowElements();
  const beforeRects = new Map<string, DOMRect>();
  for (const el of beforeRows) {
    const key = el.dataset.rowKey;
    if (key) beforeRects.set(key, el.getBoundingClientRect());
  }

  const collapseGhostInfo = createCollapseGhost(treeEl, beforeRows, nodeId);

  emit('toggle', nodeId);

  void nextTick().then(() => {
    if (token !== animToken || !rootEl.value) return;
    const afterRows = queryRowElements();
    if (!afterRows.length) return;

    const afterEntries = afterRows.map(el => ({
      el,
      key: el.dataset.rowKey || '',
      rect: el.getBoundingClientRect()
    }));

    const anchorEntry =
      afterEntries.find(entry => entry.key === `${nodeId}::expand`) ||
      afterEntries.find(entry => entry.key === nodeId);

    const newEntries = afterEntries.filter(entry => entry.key && !beforeRects.has(entry.key));
    const movedEntries = afterEntries
      .map(entry => {
        const before = beforeRects.get(entry.key);
        if (!before) return null;
        const dy = before.top - entry.rect.top;
        return Math.abs(dy) > 0.5 ? { ...entry, dy } : null;
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    // 情况 1：收起分支（外层主干桥接与兄弟行像素锁死收缩，旧子行自底向上错峰无畸变淡出）
    if (collapseGhostInfo) {
      const { ghost } = collapseGhostInfo;
      const firstMovedBelow = anchorEntry
        ? movedEntries.find(entry => entry.rect.top >= anchorEntry.rect.bottom - 1 && entry.dy > 0)
        : movedEntries[0];

      const bridgedCols = anchorEntry && firstMovedBelow
        ? mountRailBridge(rootEl.value, anchorEntry.el, firstMovedBelow.dy, 'collapse', COLLAPSE_MOVE_MS)
        : [];
      stripGhostRailCols(ghost, bridgedCols);

      for (const entry of movedEntries) {
        trackAnimation(
          entry.el.animate(
            [{ transform: `translateY(${entry.dy}px)` }, { transform: 'translateY(0)' }],
            { duration: COLLAPSE_MOVE_MS, easing: TREE_EASING }
          )
        );
      }

      activeGhost = ghost;
      rootEl.value.appendChild(ghost);

      const ghostRows = Array.from(ghost.querySelectorAll<HTMLElement>('.toc-tree-row'));
      const rowCount = ghostRows.length;
      const stagger = rowCount > 1 ? Math.min(16, 45 / (rowCount - 1)) : 0;
      const topRowDelay = rowCount > 1 ? (rowCount - 1) * stagger : 0;
      let topRowAnim: Animation | null = null;

      const stubEl = anchorEntry?.el.querySelector<HTMLElement>('.toc-expand-stub');
      if (stubEl) {
        trackAnimation(
          stubEl.animate(
            [
              { transform: 'scaleY(1)', opacity: 1 },
              { transform: 'scaleY(0)', opacity: 0 }
            ],
            {
              duration: COLLAPSE_ROW_MS,
              delay: topRowDelay,
              easing: TREE_EASING,
              fill: 'backwards'
            }
          )
        );
      }

      ghostRows.forEach((row, idx) => {
        const reverseIdx = rowCount - 1 - idx;
        const anim = trackAnimation(
          row.animate(
            [
              { opacity: 1, transform: 'translateY(0)' },
              { opacity: 0, transform: 'translateY(-10px)' }
            ],
            {
              duration: COLLAPSE_ROW_MS,
              delay: reverseIdx * stagger,
              easing: TREE_EASING,
              fill: 'forwards'
            }
          )
        );
        if (idx === 0) topRowAnim = anim;
      });

      if (topRowAnim) {
        (topRowAnim as Animation).finished
          .catch(() => {})
          .finally(() => {
            if (activeGhost === ghost) {
              ghost.remove();
              activeGhost = null;
            }
          });
      } else if (activeGhost === ghost) {
        ghost.remove();
        activeGhost = null;
      }
      return;
    }

    // 情况 2：展开分支（外层主干桥接与兄弟行像素锁死伸长，新子行自顶向下整体错峰无畸变落位）
    if (newEntries.length) {
      const firstMovedBelow = anchorEntry
        ? movedEntries.find(entry => entry.rect.top >= anchorEntry.rect.bottom - 1 && entry.dy < 0)
        : movedEntries[0];

      const bridgedCols = anchorEntry && firstMovedBelow
        ? mountRailBridge(rootEl.value, anchorEntry.el, Math.abs(firstMovedBelow.dy), 'expand', EXPAND_MOVE_MS)
        : [];
      maskExpandedRailCols(newEntries.map(entry => entry.el), bridgedCols);

      const stubEl = anchorEntry?.el.querySelector<HTMLElement>('.toc-expand-stub');
      if (stubEl) {
        trackAnimation(
          stubEl.animate(
            [
              { transform: 'scaleY(0)', opacity: 0 },
              { transform: 'scaleY(1)', opacity: 1 }
            ],
            { duration: 160, easing: TREE_EASING }
          )
        );
      }

      for (const entry of movedEntries) {
        trackAnimation(
          entry.el.animate(
            [{ transform: `translateY(${entry.dy}px)` }, { transform: 'translateY(0)' }],
            { duration: EXPAND_MOVE_MS, easing: TREE_EASING }
          )
        );
      }

      const stagger = newEntries.length > 1 ? Math.min(18, 90 / (newEntries.length - 1)) : 0;
      newEntries.forEach((entry, index) => {
        trackAnimation(
          entry.el.animate(
            [
              { opacity: 0, transform: 'translateY(-10px)' },
              { opacity: 1, transform: 'translateY(0)' }
            ],
            {
              duration: EXPAND_ENTER_MS,
              delay: 18 + index * stagger,
              easing: TREE_EASING,
              fill: 'backwards'
            }
          )
        );
      });
    }
  });
}

function onToggle(nodeId: string) {
  animateGpuToggle(nodeId);
}

function onNodeClick(row: TocVisibleRow<T>) {
  if (row.disabled) {
    if (row.hasChildren) onToggle(row.nodeId);
    return;
  }
  emit('select', row);
}

onBeforeUnmount(() => {
  animToken++;
  clearRunningTransitions();
});

defineExpose({ el: rootEl });
</script>

<style scoped>
.toc-tree,
.toc-tree-rows {
  display: flex;
  flex-direction: column;
}

.toc-tree {
  position: relative;
  --toc-rail-step: 20px;
  --toc-rail-width: 1.5px;
  --toc-rail-radius: 10px;
  --toc-rail-color: color-mix(in oklab, var(--md-outline-variant) 78%, transparent);
  --toc-dot-color: color-mix(in oklab, var(--md-outline) 64%, transparent);
}

.toc-tree :deep(.toc-collapse-ghost) {
  position: absolute;
  left: 0;
  right: 0;
  display: flex;
  flex-direction: column;
  pointer-events: none;
  z-index: 0;
}

.toc-tree :deep(.toc-rail-bridge) {
  position: absolute;
  left: 0;
  right: 0;
  pointer-events: none;
  transform-origin: top center;
  z-index: 0;
}

.toc-tree :deep(.toc-rail-bridge-line) {
  position: absolute;
  top: 0;
  bottom: 0;
  width: var(--toc-rail-width);
  background: var(--toc-rail-color);
}

.toc-tree-row {
  position: relative;
  display: flex;
  align-items: stretch;
  min-width: 0;
  min-height: 44px;
}

.toc-tree-row.is-expand-row {
  min-height: 36px;
}

.toc-tree-row.is-virtual-item {
  height: 44px;
  min-height: 44px;
  box-sizing: border-box;
}

/* 左侧树状轨道槽：所有书统一挂在左侧第 0 列总主干线上 */
.toc-tree-rails {
  display: flex;
  align-items: stretch;
  flex: none;
  padding-inline-start: 2px;
  transform-origin: top center;
  user-select: none;
  pointer-events: none;
}

.toc-rail-slot {
  position: relative;
  flex: none;
  width: var(--toc-rail-step);
}

/* 祖先贯穿竖线 */
.toc-rail-slot.has-line::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(50% - var(--toc-rail-width) / 2);
  width: var(--toc-rail-width);
  background: var(--toc-rail-color);
}

.toc-rail-slot.is-rail-bridged::before {
  opacity: 0;
}

/* 当前层级分支连接线：非末项向下贯穿 */
.toc-rail-slot.is-branch:not(.is-last)::before {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: calc(50% - var(--toc-rail-width) / 2);
  width: var(--toc-rail-width);
  background: var(--toc-rail-color);
}

/* 展开 / 收起胶囊行的向下延续线改由 .toc-expand-stub 精确与子行动画同频驱动 */
.toc-tree-row.is-expand-row .toc-rail-slot.is-branch::before {
  content: none;
}

.toc-expand-stub {
  position: absolute;
  top: calc(50% - var(--toc-rail-radius));
  bottom: 0;
  left: calc(50% - var(--toc-rail-width) / 2);
  width: var(--toc-rail-width);
  background: var(--toc-rail-color);
  transform-origin: top center;
  transform: scaleY(1);
  opacity: 1;
  pointer-events: none;
}

.toc-rail-slot.is-branch.is-last .toc-expand-stub {
  transform: scaleY(0);
  opacity: 0;
}

/* 顶层首行的总主干线从柔和起点开始，避免突兀戳出卡片顶边 */
.toc-rail-slot.is-branch.is-first-root::before {
  top: 6px;
  border-top-left-radius: 999px;
  border-top-right-radius: 999px;
}

/* 圆弧 L 型弯折连接线（YouTube 评论树核心几何） */
.toc-rail-slot.is-branch::after {
  content: '';
  position: absolute;
  top: 0;
  left: calc(50% - var(--toc-rail-width) / 2);
  right: 0;
  height: calc(50% + var(--toc-rail-width) / 2);
  border-left: var(--toc-rail-width) solid var(--toc-rail-color);
  border-bottom: var(--toc-rail-width) solid var(--toc-rail-color);
  border-bottom-left-radius: var(--toc-rail-radius);
  box-sizing: border-box;
}

.toc-rail-slot.is-branch.is-first-root::after {
  top: 6px;
  height: calc(50% - 6px + var(--toc-rail-width) / 2);
}

/* 当上方存在书名根节点卡时，首行主干线从 0px 无缝衔接根节点延伸线 */
.toc-tree.has-connected-root .toc-rail-slot.is-branch.is-first-root::before {
  top: 0;
  border-top-left-radius: 0;
  border-top-right-radius: 0;
}

.toc-tree.has-connected-root .toc-rail-slot.is-branch.is-first-root::after {
  top: 0;
  height: calc(50% + var(--toc-rail-width) / 2);
}

/* 节点锚点槽：宽度等于轨道步长，保证其圆点中心与下一级轨道中心 100% 垂直对齐 */
.toc-node-anchor {
  position: relative;
  display: grid;
  place-items: center;
  flex: none;
  width: var(--toc-rail-step);
}

/* 水平短接：将上一列圆弧末端平滑接到节点圆点 */
.toc-node-anchor::before {
  content: '';
  position: absolute;
  left: 0;
  top: calc(50% - var(--toc-rail-width) / 2);
  width: calc(50% - 3px);
  height: var(--toc-rail-width);
  background: var(--toc-rail-color);
}

/* 有子节点（展开或折叠）时，从圆点正下方伸出子主干线衔接下一行 */
.toc-node-anchor.has-child-rail::after {
  content: '';
  position: absolute;
  top: calc(50% + 3px);
  bottom: 0;
  left: calc(50% - var(--toc-rail-width) / 2);
  width: var(--toc-rail-width);
  background: var(--toc-rail-color);
}

.toc-node-dot {
  position: relative;
  z-index: 1;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--toc-dot-color);
  transition: background-color 160ms var(--md-ease-decelerate), transform 180ms var(--md-ease-expressive);
}

.toc-node-anchor.is-parent .toc-node-dot {
  width: 7px;
  height: 7px;
  background: var(--md-on-surface-variant);
}

.toc-node-anchor.is-active .toc-node-dot {
  width: 8px;
  height: 8px;
  background: var(--md-primary);
}

/* 节点主体按钮 */
.toc-node-btn {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  margin: 2px 0;
  padding: 8px 10px;
  border-radius: 13px;
  color: var(--md-on-surface);
  font-size: 13px;
  text-align: start;
  transition:
    background-color 140ms var(--md-ease-decelerate),
    color 140ms var(--md-ease-decelerate),
    transform 180ms var(--md-ease-expressive);
}

.toc-tree.is-compact-density .toc-node-btn {
  font-size: 14px;
  padding: 8px 12px;
}

.toc-tree-row.is-virtual-item .toc-node-btn {
  height: 40px;
  padding: 0 10px;
}

@media (hover: hover) and (pointer: fine) {
  .toc-node-btn:not(:disabled):hover {
    background: var(--md-surface-container);
  }
  .toc-node-btn:not(:disabled):hover .toc-node-arrow {
    opacity: 1;
    transform: translateX(2px);
  }
}

.toc-node-btn:not(:disabled):active {
  background: var(--md-surface-high);
  transform: scale(0.99);
}

.toc-node-btn.is-active {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}

@media (hover: hover) and (pointer: fine) {
  .toc-node-btn.is-active:not(:disabled):hover {
    background: color-mix(in oklab, var(--md-secondary-container) 92%, var(--md-on-secondary-container));
  }
}

.toc-node-btn.is-group-only {
  color: var(--md-on-surface-variant);
}

.toc-node-btn:disabled {
  opacity: 0.48;
  cursor: default;
}

.toc-node-index {
  flex: none;
  min-width: 20px;
  font-size: 12px;
  font-weight: 600;
  color: var(--md-on-surface-variant);
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.toc-node-label {
  flex: 1;
  min-width: 0;
  font-weight: 500;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.toc-node-btn.is-active .toc-node-label {
  font-weight: 600;
}

.toc-tree-row.is-virtual-item .toc-node-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.toc-node-arrow {
  flex: none;
  color: var(--md-on-surface-variant);
  opacity: 0.45;
  transition: opacity 160ms var(--md-ease-decelerate), transform 200ms var(--md-ease-expressive);
}

/* 展开 / 收起统一分支操作行 */
.toc-expand-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: center;
  min-height: 30px;
  margin: 2px 0;
  padding: 4px 10px 4px 8px;
  border-radius: 999px;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  transition:
    background-color 140ms var(--md-ease-decelerate),
    color 140ms var(--md-ease-decelerate),
    transform 180ms var(--md-ease-expressive);
}

.toc-tree-row.has-active-child .toc-expand-btn {
  color: var(--md-primary);
}

@media (hover: hover) and (pointer: fine) {
  .toc-expand-btn:not(:disabled):hover {
    background: var(--md-surface-container);
    color: var(--md-on-surface);
  }
  .toc-tree-row.has-active-child .toc-expand-btn:not(:disabled):hover {
    color: var(--md-primary);
  }
}

.toc-expand-btn:not(:disabled):active {
  background: var(--md-surface-high);
  transform: scale(0.97);
}

.toc-expand-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--toc-dot-color);
  flex: none;
  transition: background-color 160ms var(--md-ease-decelerate);
}

.toc-tree-row.has-active-child .toc-expand-dot {
  background: var(--md-primary);
}

.toc-expand-chevron {
  flex: none;
  opacity: 0.85;
  transition: transform 200ms cubic-bezier(0.2, 0, 0, 1);
}

.toc-expand-chevron.is-expanded {
  transform: rotate(180deg);
}

.toc-node-btn:focus-visible,
.toc-expand-btn:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: -2px;
}

@media (max-width: 899px) {
  .toc-tree {
    --toc-rail-step: 18px;
    --toc-rail-radius: 9px;
  }
  .toc-tree-row:not(.is-virtual-item) {
    min-height: 40px;
  }
  .toc-node-btn {
    margin: 1.5px 0;
    padding: 6px 9px;
    border-radius: 11px;
    font-size: 12.5px;
  }
  .toc-node-label {
    line-height: 1.4;
  }
}

@media (prefers-reduced-motion: reduce) {
  .toc-node-dot,
  .toc-node-btn,
  .toc-node-arrow,
  .toc-expand-btn,
  .toc-expand-chevron {
    transition: none;
  }
}
</style>
