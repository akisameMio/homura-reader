<template>
  <span
    class="md3-icon"
    :style="iconStyle"
    aria-hidden="true"
  >{{ glyph }}</span>
</template>

<script setup lang="ts">
import { computed } from 'vue';

// 与本地 Rounded 字体子集同步。私用区码点避免字体加载时显示图标名。
const ICON_CODEPOINTS: Record<string, number> = {
  add: 0xe145,
  arrow_back: 0xe5c4,
  article: 0xef42,
  auto_stories: 0xe666,
  bar_chart: 0xe26b,
  blur_on: 0xe3a5,
  bookmark: 0xe8e7,
  bug_report: 0xe868,
  check: 0xe668,
  check_circle: 0xf0be,
  chevron_left: 0xe5cb,
  chevron_right: 0xe5cc,
  cleaning_services: 0xf0ff,
  close: 0xe5cd,
  cloud: 0xf15c,
  code: 0xe86f,
  collections_bookmark: 0xe431,
  content_copy: 0xe14d,
  contrast: 0xeb37,
  create_new_folder: 0xe2cc,
  dark_mode: 0xe51c,
  database: 0xf20e,
  delete: 0xe92e,
  desktop_windows: 0xe30c,
  dock_to_bottom: 0xf7e6,
  double_circle: 0xe39e,
  download: 0xf090,
  edit: 0xf097,
  error: 0xf8b6,
  expand_more: 0xe313,
  file_open: 0xeaf3,
  folder: 0xe2c7,
  folder_open: 0xe2c8,
  fullscreen: 0xe5d0,
  fullscreen_exit: 0xe5d1,
  grid_view: 0xe9b0,
  hard_drive: 0xf80e,
  history: 0xe8b3,
  info: 0xe88e,
  ios_share: 0xe6b8,
  keep: 0xf027,
  language: 0xea07,
  light_mode: 0xe518,
  local_fire_department: 0xef55,
  local_library: 0xe54b,
  menu: 0xe5d2,
  menu_open: 0xe9bd,
  more_horiz: 0xe5d3,
  open_in_new: 0xe89e,
  palette: 0xe40a,
  play_arrow: 0xe037,
  radio_button_unchecked: 0xe836,
  remove: 0xe15b,
  schedule: 0xe8b5,
  science: 0xea4b,
  search: 0xef7a,
  settings: 0xe8b8,
  star: 0xf09a,
  stop: 0xe047,
  swap_horiz: 0xe8d4,
  sync: 0xe627,
  text_fields: 0xe262,
  toc: 0xe8de,
  tune: 0xe429,
  undo: 0xe166,
  update: 0xe923,
  upload_file: 0xe9fc,
  view_list: 0xe8ef,
  visibility: 0xe8f4,
  visibility_off: 0xe8f5,
  wallpaper: 0xe1bc,
  warning: 0xf083
};

const props = defineProps({
  name: { type: String, required: true },
  filled: { type: Boolean, default: false },
  size: { type: [Number, String], default: 24 }
});

const glyph = computed(() => {
  const codepoint = ICON_CODEPOINTS[props.name];
  return typeof codepoint === 'number' ? String.fromCodePoint(codepoint) : '';
});

const resolvedSize = computed(() => {
  if (typeof props.size === 'number') return `${props.size}px`;
  const trimmed = props.size.trim();
  return /^\d+(\.\d+)?$/.test(trimmed) ? `${trimmed}px` : trimmed;
});

const resolvedOpsz = computed(() => {
  const numeric = Number.parseFloat(String(props.size));
  if (!Number.isFinite(numeric)) return 24;
  return Math.min(48, Math.max(20, Math.round(numeric)));
});

const iconStyle = computed(() => ({
  '--md3-icon-size': resolvedSize.value,
  '--md3-icon-fill': props.filled ? 1 : 0,
  '--md3-icon-opsz': resolvedOpsz.value
}));
</script>

<style>
@font-face {
  font-family: 'HOMURA Symbols Rounded';
  src: url('../assets/fonts/homura-symbols-rounded.woff2') format('woff2');
  font-style: normal;
  font-weight: 100 700;
  font-display: block;
}

/* 使用 :where 保持 0 优先级，让外部样式类与组件规则像覆盖 SVG 属性一样覆盖尺寸 */
:where(.md3-icon) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: var(--md3-icon-size, 24px);
  height: var(--md3-icon-size, 24px);
  overflow: hidden;
  font-family: 'HOMURA Symbols Rounded';
  font-style: normal;
  font-weight: 400;
  font-size: var(--md3-icon-size, 24px);
  line-height: 1;
  letter-spacing: normal;
  text-transform: none;
  white-space: nowrap;
  word-wrap: normal;
  direction: ltr;
  user-select: none;
  -webkit-user-select: none;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  font-optical-sizing: none;
  text-rendering: geometricPrecision;
  font-variation-settings:
    'FILL' var(--md3-icon-fill, 0),
    'wght' 400,
    'GRAD' 0,
    'opsz' var(--md3-icon-opsz, 24);
  backface-visibility: hidden;
}
</style>
