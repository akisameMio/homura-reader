# HOMURA MD3 Token 速查

来源：`src/assets/styles/tokens.css`（由 `src/assets/homura.css` 导入，含 1. 主题色 / 2. 表面阶与阅读器纸面 / 3. 动效与阴影 / 4. 遗留别名 / 5. 组件类）。改 token 时先改 CSS，再回来同步本表。

## 1. 主题色 · 白昼（`html[data-theme="x"]`）

| seed | 名称 | primary | on-primary | primary-container | on-primary-container | secondary | secondary-container | on-secondary-container | tertiary | tertiary-container | on-tertiary-container |
|---|---|---|---|---|---|---|---|---|---|---|---|
| green | 森系绿 | #386A20 | #FFFFFF | #B8F397 | #042100 | #55624C | #D9E7CB | #131F0D | #386666 | #BBEBE8 | #002020 |
| mint | 薄荷青 | #006A60 | #FFFFFF | #74F8E5 | #00201C | #4A635F | #CCE8E2 | #06201C | #456179 | #D0E4FF | #001D33 |
| cyan | 海盐青 | #006874 | #FFFFFF | #9CEFF7 | #002023 | #486265 | #CBE7EA | #041F21 | #48627C | #D0E4FF | #001D34 |
| blue | 深海蓝 | #0061A4 | #FFFFFF | #D1E4FF | #001D36 | #535F70 | #D7E3F7 | #101C2B | #6B5778 | #F2DAFF | #251431 |
| violet | 鸢尾紫 | #4F5DA8 | #FFFFFF | #DFE0FF | #11184A | #5B5E72 | #E0E1F9 | #181A2C | #76546D | #FFD7F3 | #2D122A |
| orchid | 兰花紫 | #7B4E9E | #FFFFFF | #F3DAFF | #2F0E4A | #685A71 | #F0DDF5 | #23182C | #7D5260 | #FFD8E4 | #31111D |
| sakura | 樱雾粉 | #984061 | #FFFFFF | #FFD9E2 | #3E001D | #74565F | #FFD9E1 | #2B151C | #7C5635 | #FFDCC1 | #2E1500 |
| red | 落日赤陶 | #9C4233 | #FFFFFF | #FFDAD4 | #410002 | #775650 | #FFDAD6 | #2C1512 | #705C2E | #F7DFA5 | #251A00 |
| amber | 琥珀金 | #785900 | #FFFFFF | #FFDF9E | #261A00 | #6B5D3F | #F2E0BB | #231B04 | #4A6546 | #CCEBC3 | #05210A |
| olive | 橄榄青 | #5D6100 | #FFFFFF | #E5EE8A | #1B1D00 | #60614B | #E6E6CF | #1C1D0C | #4B6078 | #D3E3FF | #041D34 |

## 2. 主题色 · 夜间（`html[data-mode="dark"][data-theme="x"]`）

| seed | primary | on-primary | primary-container | on-primary-container | secondary | secondary-container | on-secondary-container | tertiary | tertiary-container | on-tertiary-container |
|---|---|---|---|---|---|---|---|---|---|---|
| green | #9CD67E | #0C3900 | #235100 | #B8F397 | #C0CCB4 | #3C4A33 | #D9E7CB | #A0CFCC | #1E4B49 | #BBEBE8 |
| mint | #55DBCB | #003731 | #005047 | #74F8E5 | #B1CCC6 | #334B47 | #CCE8E2 | #ADCAE5 | #2D4960 | #D0E4FF |
| cyan | #82D3DF | #00363D | #004F57 | #9CEFF7 | #B1CBCE | #314B4E | #CBE7EA | #B0C9E8 | #304964 | #D0E4FF |
| blue | #A6C8FF | #003258 | #00497D | #D1E4FF | #BEC8DC | #3E4759 | #DAE2F9 | #DDBCEE | #543F5E | #F9D8FF |
| violet | #BCC2FF | #1D2960 | #37458C | #DFE0FF | #C3C5DD | #434659 | #E0E1F9 | #E4BADB | #5D3B56 | #FFD7F3 |
| orchid | #E2B6FD | #45205F | #5D347A | #F3DAFF | #D4C2DB | #504258 | #F0DDF5 | #EFB8C8 | #633B48 | #FFD8E4 |
| sakura | #FFB1C8 | #5E1133 | #7B2949 | #FFD9E2 | #E3BDC6 | #5B3F47 | #FFD9E1 | #E7BE8C | #5E4218 | #FFDCC1 |
| red | #FFB4A8 | #561F16 | #7B2E22 | #FFDAD4 | #E7BDB6 | #5B413C | #FFDAD6 | #E0C38C | #574500 | #F7DFA5 |
| amber | #F5BE48 | #402D00 | #5B4300 | #FFDF9E | #D7C4A0 | #52452C | #F2E0BB | #B0CFA7 | #334D30 | #CCEBC3 |
| olive | #D5D86D | #303300 | #464A00 | #E5EE8A | #C9C9B4 | #484835 | #E6E6CF | #B7C8E2 | #34485F | #D3E3FF |

## 3. 表面阶（`html[data-mode="x"]`）

| token | light（白昼） | dark（夜间） |
|---|---|---|
| surface | #F8FAFC | #0F1115 |
| surface-low | #F1F4F8 | #14171C |
| surface-container | #EBEFF4 | #1A1E24 |
| surface-high | #E4E9EF | #20252C |
| surface-highest | #DDE3EA | #272C34 |
| on-surface | #111827 | #E2E6EC |
| on-surface-variant | #475569 | #B9C2CE |
| error | #B3261E | #F2B8B5 |
| on-error | #FFFFFF | #601410 |
| error-container | #F9DEDC | #8C1D18 |
| on-error-container | #410E0B | #F9DEDC |
| outline | #6B7280 | #8B95A3 |
| outline-variant | #CBD5E1 | #3A424C |
| shadow-color | `on-surface` | `surface` |
| shadow-color-soft | shadow-color 52% + surface | 同 shadow-color（夜间不再变亮） |
| manga-filter | none | brightness(0.92) |

### 阅读器独立纸面 token（`.reader-surface[data-reader-mode="parchment|green"]`）

全局 `warm` 表面已取消（历史 `warm` 偏好自动回落为 `light`），暖调与护眼纸面独立归属阅读器纸面模式（`homura_reader_surface_mode`：`parchment` / `green` / `settings`）：

| token | parchment（羊皮纸） | green（护眼绿） |
|---|---|---|
| `--md-reader-paper` | `#F4E8D3`（`--md-parchment-paper`） | `#E8F0E1`（`--md-reader-green-paper`） |
| `--md-reader-ink` | `#2E2418`（`--md-parchment-ink`） | `#1E2A18`（`--md-reader-green-ink`） |
| `--md-reader-ink-soft` | `#695946`（`--md-parchment-ink-soft`） | `#56664B`（`--md-reader-green-ink-soft`） |
| `--md-reader-ink-faint` | ink 42% + paper | ink 42% + paper |
| `--md-reader-rule` | `#D3C09E`（`--md-parchment-rule`） | `#C4D4B7`（`--md-reader-green-rule`） |
| `--manga-filter` | none | none |

### 书架装饰

`--md-shelf-flower` / `--md-shelf-cloud` / `--md-shelf-pebble` 分别以莫奈粉 `#D9A4B5`、雾紫 `#B9B5E1`、鼠尾草绿 `#B5C5A9` 为 80% 基色，混入 20% 当前主题的 `tertiary-container` / `primary-container` / `secondary-container`。装饰色只用于少量形状填充，不承载文字或主行动。

`--md-shelf-decoration-opacity` 在白昼为 `.2`，夜间（含纯黑）为 `.1`，用于页面背景装饰。桌面页面底缘只露出一块淡色形状，手机不加页面背景装饰。继续阅读特色卡采用左侧信息、右侧波浪色面布局，小封面保留共享元素转场锚点；色面使用 `primary-container` 与 `surface-low` 混色，花形入口使用 `primary` / `on-primary`。花形只在特色卡悬停或按压时响应，减少动态效果时无位移。

继续阅读卡的波浪进度线使用 `--md-reading-progress`，以蓝色为主并少量混合当前主题主色；夜间会随主色自动调整。波浪长度、百分比和无障碍 `progressbar` 共用书架的真实阅读进度，灰轨从已读段末端留出 6px 间隙。已读段按约 32px 的波长绘制完整波形，圆头落在轨道中线上，进度很短时用直线，0% 不显示已读段。末端圆点表示轨道终点，不参与有效进度长度计算。

### 选择菜单

设置选择菜单使用 `--md-surface`。选中项搭配 `--md-secondary-container`、`--md-on-secondary-container` 和勾选图标，悬浮与按下状态沿用当前选项的文字色混色。

### 夜间纯黑覆盖

`--md-canvas-black: #000000` 是纯黑模式专用画布 token。`data-mode="dark"` 与 `data-black="pure"` 同时存在时，`surface` / `surface-low` 使用该 token，较高表面阶由它与 `on-surface` 混色。主题强调色和白昼表面不变；组件仍不得自行硬编码黑色。

偏好保存在 `homura_pure_black`。`public/homura-boot.js` 首帧恢复该属性与 theme-color；`theme.ts` 同步原生窗口底色与后续模式切换。

## 3.1 Elevation（`:root`）

| token | 值 | 用途 |
|---|---|---|
| `--md-shadow-color-soft` | `color-mix(in oklab, var(--md-shadow-color) 52%, var(--md-surface))` | 所有投影的取色；把黑色阴影降为中性灰 |
| `--md-elevation-hover` | `0 6px 16px -10px color-mix(in oklab, var(--md-shadow-color-soft) 52%, transparent)` | 筛选胶囊与侧栏导航项的鼠标悬浮投影 |
| `--md-elevation-level1` | 双层 `--md-shadow-color-soft` 低透明度投影 | 仅 elevated 卡型与需要 level 1 的容器 |
| `--md-elevation-card-soft` | 三层负 spread 低透明度 `--md-shadow-color-soft` 投影 | 书架与书库卡片柔和悬浮投影 |

> 遮罩（scrim）继续用 `--md-shadow-color`，不受 `shadow-color-soft` 影响，保持原有压暗强度。

## 3.2 Spacing（`:root`）

刻度沿用 Material spacing 命名，`space100 = 8px`。组件以 8px 为主节奏，4px 用于紧凑排布，
2px / 6px 只用于描边、焦点环与光学校正。

| token 组 | 值 |
| --- | --- |
| `--md-space-25` / `50` / `75` | 2px / 4px / 6px |
| `--md-space-100` / `125` / `150` / `175` / `200` | 8px / 10px / 12px / 14px / 16px |
| `--md-space-250` / `300` / `400` / `450` / `500` | 20px / 24px / 32px / 36px / 40px |
| `--md-space-600` / `700` / `800` / `900` | 48px / 56px / 64px / 72px |

## 4. 遗留别名（`:root`，只做映射，新代码别用）

`--brand-primary` → md-primary；`--brand-primary-hover` → color-mix(primary 84%, #000)；
`--brand-shadow` → color-mix(primary 62%, #000)；`--brand-soft` → primary-container；
`--brand-border` → outline-variant；`--brand-on-primary` → on-primary；
`--bg-page` / `--bg-canvas` → surface；`--bg-subtle` → surface-container；`--bg-card` / `--bg-reader` → surface-low；
`--fg-main` → on-surface；`--fg-muted` → on-surface-variant；`--border-line` → outline-variant。

## 5. 组件类清单

Bottom sheet 的选型和完整契约见 [bottom-sheet-spec.md](./bottom-sheet-spec.md)。
通用手机面板类统一维护于 `src/assets/styles/mobile-sheets.css`，不在业务组件复制尺寸或动画参数。

| 类名 | 作用 / 关键值 |
|---|---|
| `.md-shelf-grid` | 书架网格：手机 3 列 gap12 pad16/16；768–899 5 列 gap16；≥900 4 列 gap16 pad16/28；≥1080 5 列；≥1280 6 列；≥1600 8 列 gap24 pad36 |
| `.md-featured-cell` | 继续阅读特色卡跨列：手机 span3；768–899 span2；≥900 span3 |
| `.md-card` / `.md-card--filled` | 12px 圆角 + surface-highest；默认无边框无阴影；hover 8% / focus-pressed 10% 状态层，不抬升 |
| `.md-card--outlined` / `.md-card--elevated` | outlined = surface + 1px outline-variant；elevated = surface-low + level 1 投影 |
| `.md-shelf-card` / `.md-collection-card` | 书架与书库内容卡，继承 `.md-card--filled` 的几何与状态层 |
| `.md-fab-pos` | FAB 定位：桌面 right28/bottom26；手机 right18/bottom `calc(5rem + env(safe-area-inset-bottom))` |
| `.md-bottom-nav-space` | 手机底部导航留白 `calc(5.5rem + env(safe-area-inset-bottom))` |
| `.md-scrim` / `.md-scrim-soft` | 遮罩：shadow-color 32% / 30% |
| `.md-sheet-enter-active` 等 | 历史浮层动效：0.2s cubic-bezier(.2,0,0,1)，含 fade 版 `.md-fade-*`；新 sheet 一律用 `useSheetSpring()` |
| `.md-range` | 滑条：16px 点阵胶囊轨道、4×36px 竖条手柄、4px 表面色光环，48px 触控高度 |
| `.md-icon-button` | 48px 圆形图标按钮；支持 `is-outlined` / `is-filled` / `is-desktop-only` / `is-favorite` |
| `.md-text-button` / `.md-filled-button` / `.md-tonal-button` | 48px 胶囊按钮三档：低强调 / 主行动 / 次要行动 |
| `.md-filter-chip` | 筛选 chip：32px 视觉高度、48px 命中区，选中态 secondary-container |
| `.md-menu` / `.md-menu-item` | 菜单容器与 48px 条目，surface-container + shadow-color |
| `.md-drawer` | 统一抽屉外壳：桌面右侧 372px / 手机底部默认 78dvh、可上拖展开、28px 圆角 |
| `.md-mobile-sheet-dialog` / `.md-mobile-sheet` | 原生模态 top layer / 手机面板。基础档高度随内容变化，上限 78dvh，顶部 28px 圆角，外壳由 `MobileBottomSheet.vue` 管理 |
| `.md-mobile-sheet-body` / `.md-mobile-sheet-footer` | 独立滚动内容 / 固定操作区；水平留白 18px，安全区由外壳处理 |
| `.md-mobile-sheet-card` / `.is-padded` | surface 分组卡片，26px 圆角、间距 18px；`is-padded` 是该卡片的内边距修饰类 |
| `.md-mobile-sheet-label` / `.md-mobile-sheet-row` | 12px / 600 分组标签；最小 64px 列表行 |
| `.md-mobile-sheet-icon` / `.md-mobile-sheet-copy` / `.md-mobile-sheet-meta` | 40px 图标容器 / 13px 主文和 11px 辅文 / 等宽数字元信息 |
| `.md-mobile-sheet-field` / `.md-mobile-sheet-field-error` | 52px 高、16px 圆角、16px 输入字；语义错误色提示 |
| `.md-mobile-sheet-notice` / `.md-mobile-sheet-danger` | 行内提示容器 / error 与 on-error 危险操作按钮配色 |
| `.md-drawer-section` / `.md-drawer-group-head` | 抽屉分组与 label/value 行 |
| `.md-drawer-list-item` / `.md-toc-page` | 目录列表与页码格；当前项使用 secondary-container 对 |
| `.md-hit-target` | 把视觉更小的控件命中区补到至少 44px |
| `.theme-swatch-grid` / `.theme-swatch-tile` | 10 套主题色板：可用宽度 `>=530px` 排成一行 10 列，不足时 5 列 × 2 行；约 44px 触控块，三阶切面圆点，选中态使用 primary 环与勾选 |
| `.app-dvh` / `.safe-top` / `.safe-bottom` / `.mobile-tabbar` | 视口与安全区 |
| `.card-remove-btn` | 卡片移除按钮：hover 显形，触屏常显 |
| `.manga-page-img` | 漫画页滤镜 `var(--manga-filter)` + GPU 提升 |
| `.book-spine-shadow` | 双页中缝阴影（夜间单独加深） |
| `.reader-gesture-layer` | 阅读手势层 `touch-action: none; overscroll-behavior: contain` |
| `.surface-wipe` | 切换阅读模式时的整屏擦除层（z 9999） |
| `.stage-buffer-layer` | 漫画双缓冲层，`will-change: transform, opacity` |
| `.no-scrollbar` | 隐藏滚动条但可滚动 |

## 6. 主题接入点

| 文件 | 需要改的常量 |
|---|---|
| `src/assets/styles/tokens.css` | 10 套 `html[data-theme]` + 10 套 `html[data-mode="dark"][data-theme]` |
| `src/stores/theme.ts` | `THEME_OPTIONS`（name / title / 三阶预览色）、`SURFACE_CANVAS`（`light` / `dark` / `black` 原生窗口画布色）、`SURFACE_MODE_OPTIONS` / `READER_SURFACE_MODE_OPTIONS` |
| `src/components/ThemeSwatchGrid.vue` | 外观设置页的主题色板 |
| `public/homura-boot.js` | 首帧恢复脚本里的 `canvases`（`{ light: '#F8FAFC', dark: '#0F1115' }` 与纯黑 `#000000`）与 `theme-color` meta |
