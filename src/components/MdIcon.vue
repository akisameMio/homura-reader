<template>
  <svg
    v-if="svgPaths"
    class="md3-icon md3-icon-svg"
    :style="iconStyle"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <path
      v-for="(d, idx) in svgPaths"
      :key="idx"
      :d="d"
    />
  </svg>
  <span
    v-else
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

// 新增听书/音频图标采用 Material Symbols Rounded 风格内联 SVG，避免重建 woff2 子集。
const SVG_ICONS: Readonly<Record<string, { outline: string[]; filled?: string[] }>> = {
  headphones: {
    outline: [
      'M12 3a9 9 0 0 0-9 9v7a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5v-1a7 7 0 0 1 14 0v1h-2a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-7a9 9 0 0 0-9-9zm-7 12h2v4H5v-4zm12 0h2v4h-2v-4z'
    ],
    filled: [
      'M12 3a9 9 0 0 0-9 9v6.5A2.5 2.5 0 0 0 5.5 21H7a2 2 0 0 0 2-2v-4a2 2 0 0 0-2-2H5v-1a7 7 0 0 1 14 0v1h-2a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1.5a2.5 2.5 0 0 0 2.5-2.5V12a9 9 0 0 0-9-9z'
    ]
  },
  pause: {
    outline: [
      'M8 5a2 2 0 0 1 2 2v10a2 2 0 1 1-4 0V7a2 2 0 0 1 2-2zm8 0a2 2 0 0 1 2 2v10a2 2 0 1 1-4 0V7a2 2 0 0 1 2-2z'
    ]
  },
  skip_previous: {
    outline: [
      'M7 6a1 1 0 0 1 1 1v10a1 1 0 1 1-2 0V7a1 1 0 0 1 1-1zm10.4.2-7.1 5.05a.92.92 0 0 0 0 1.5l7.1 5.05A1 1 0 0 0 19 17V7a1 1 0 0 0-1.6-.8z'
    ]
  },
  skip_next: {
    outline: [
      'M17 6a1 1 0 0 1 1 1v10a1 1 0 1 1-2 0V7a1 1 0 0 1 1-1zM6.6 6.2A1 1 0 0 0 5 7v10a1 1 0 0 0 1.6.8l7.1-5.05a.92.92 0 0 0 0-1.5L6.6 6.2z'
    ]
  },
  speed: {
    outline: [
      'M20.38 8.57l-1.23 1.85a8 8 0 0 1-.22 7.58H5.07A8 8 0 0 1 15.58 6.85l1.85-1.23A10 10 0 0 0 3.35 19a2 2 0 0 0 1.72 1h13.85a2 2 0 0 0 1.74-1 10 10 0 0 0-.27-10.44zm-9.79 6.84a2 2 0 0 0 2.83 0l5.66-8.49-8.49 5.66a2 2 0 0 0 0 2.83z'
    ]
  },
  bedtime: {
    outline: [
      'M11.65 3.1a1 1 0 0 1 .93 1.38 7 7 0 0 0 6.94 9.5 1 1 0 0 1 .97 1.43A9.5 9.5 0 1 1 11.65 3.1zm-.85 2.45a7.5 7.5 0 1 0 7.13 10.29A9 9 0 0 1 10.8 5.55z'
    ],
    filled: [
      'M12.1 2.5a1 1 0 0 1 .84 1.5A7.5 7.5 0 0 0 19.6 15a1 1 0 0 1 .86 1.48A9.5 9.5 0 1 1 12.1 2.5z'
    ]
  },
  my_location: {
    outline: [
      'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.94 3A8.994 8.994 0 0 0 13 3.06V2a1 1 0 1 0-2 0v1.06A8.994 8.994 0 0 0 3.06 11H2a1 1 0 1 0 0 2h1.06A8.994 8.994 0 0 0 11 20.94V22a1 1 0 1 0 2 0v-1.06A8.994 8.994 0 0 0 20.94 13H22a1 1 0 1 0 0-2h-1.06zM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14z'
    ],
    filled: [
      'M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zm8.94 2.5A8.994 8.994 0 0 0 13 3.06V2a1 1 0 1 0-2 0v1.06A8.994 8.994 0 0 0 3.06 11H2a1 1 0 1 0 0 2h1.06A8.994 8.994 0 0 0 11 20.94V22a1 1 0 1 0 2 0v-1.06A8.994 8.994 0 0 0 20.94 13H22a1 1 0 1 0 0-2h-1.06zM12 19a7 7 0 1 1 0-14 7 7 0 0 1 0 14z'
    ]
  },
  graphic_eq: {
    outline: [
      'M4 10a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1zm4-4a1 1 0 0 1 1 1v10a1 1 0 1 1-2 0V7a1 1 0 0 1 1-1zm4-4a1 1 0 0 1 1 1v18a1 1 0 1 1-2 0V3a1 1 0 0 1 1-1zm4 4a1 1 0 0 1 1 1v10a1 1 0 1 1-2 0V7a1 1 0 0 1 1-1zm4 4a1 1 0 0 1 1 1v2a1 1 0 1 1-2 0v-2a1 1 0 0 1 1-1z'
    ]
  },
  volume_up: {
    outline: [
      'M3 9.5A1.5 1.5 0 0 1 4.5 8H7l4.29-3.6A1 1 0 0 1 13 5.17v13.66a1 1 0 0 1-1.71.77L7 16H4.5A1.5 1.5 0 0 1 3 14.5v-5zm13.1-.7a1 1 0 0 1 1.4.2 5 5 0 0 1 0 6 1 1 0 1 1-1.6-1.2 3 3 0 0 0 0-3.6 1 1 0 0 1 .2-1.4zm2.6-2.9a1 1 0 0 1 1.41.15 9 9 0 0 1 0 11.9 1 1 0 1 1-1.56-1.25 7 7 0 0 0 0-9.4 1 1 0 0 1 .15-1.4z'
    ]
  },
  record_voice_over: {
    outline: [
      'M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 8c3.33 0 8 1.67 8 5v1a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-1c0-3.33 4.67-5 8-5zm0 2c-2.69 0-5.77 1.28-6 3h12c-.22-1.72-3.31-3-6-3zm6.76-10.76a1 1 0 0 1 1.41 0 5.5 5.5 0 0 1 0 7.78 1 1 0 1 1-1.41-1.41 3.5 3.5 0 0 0 0-4.95 1 1 0 0 1 0-1.42zm2.83-2.83a1 1 0 0 1 1.41 0 9.5 9.5 0 0 1 0 13.44 1 1 0 1 1-1.41-1.42 7.5 7.5 0 0 0 0-10.6 1 1 0 0 1 0-1.42z'
    ],
    filled: [
      'M9 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8zm0 10c3.33 0 8 1.67 8 5v1a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-1c0-3.33 4.67-5 8-5zm6.76-8.76a1 1 0 0 1 1.41 0 5.5 5.5 0 0 1 0 7.78 1 1 0 1 1-1.41-1.41 3.5 3.5 0 0 0 0-4.95 1 1 0 0 1 0-1.42zm2.83-2.83a1 1 0 0 1 1.41 0 9.5 9.5 0 0 1 0 13.44 1 1 0 1 1-1.41-1.42 7.5 7.5 0 0 0 0-10.6 1 1 0 0 1 0-1.42z'
    ]
  },
  more_vert: {
    outline: [
      'M12 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm0 2a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4z'
    ]
  }
};

const props = defineProps({
  name: { type: String, required: true },
  filled: { type: Boolean, default: false },
  size: { type: [Number, String], default: 24 }
});

const svgPaths = computed(() => {
  const entry = SVG_ICONS[props.name];
  if (!entry) return null;
  return props.filled && entry.filled ? entry.filled : entry.outline;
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

:where(.md3-icon-svg) {
  display: inline-block;
  font-family: inherit;
  overflow: visible;
}
</style>
