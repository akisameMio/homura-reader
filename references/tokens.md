# HOMURA MD3 Token 速查

来源：`src/assets/styles/tokens.css`（由 `src/assets/homura.css` 导入，含 1. 主题色 / 2. 表面阶与阅读器纸面 / 3. 动效与阴影 / 4. 遗留别名 / 5. 组件类）。改 token 时先改 CSS，再回来同步本表。

## 1. 主题色 · 白昼（`html[data-theme="x"]`）

| seed | 名称 | primary | on-primary | primary-container | on-primary-container | secondary | secondary-container | on-secondary-container | tertiary | tertiary-container | on-tertiary-container |
|---|---|---|---|---|---|---|---|---|---|---|---|
| red | 红色 | #AE2F25 | #FFFFFF | #FFD6D0 | #430000 | #775853 | #F7DCD7 | #321612 | #735D31 | #F3DFB9 | #2A1D00 |
| pink | 粉红 | #AB2B4E | #FFFFFF | #FFD5DA | #410015 | #76575B | #F7DBDE | #32151A | #7B5835 | #FCDBBC | #311900 |
| purple | 紫色 | #8C3B9B | #FFFFFF | #F8D2FF | #33073B | #6C596F | #EDDCF0 | #29172C | #835053 | #FFD5D7 | #3B0B13 |
| deep-purple | 深紫 (默认) | #6C4AB2 | #FFFFFF | #E3DCFF | #240F48 | #625C76 | #E4DFF6 | #211A33 | #7E5066 | #FFD3E6 | #370C24 |
| indigo | 靛蓝 | #485BAF | #FFFFFF | #D7E0FF | #10174D | #585F79 | #DBE2F9 | #171E35 | #755375 | #F5D5F5 | #310F32 |
| blue | 蓝色 | #0066AD | #FFFFFF | #CBE5FF | #00203D | #4E6378 | #D3E5F8 | #0C2134 | #695780 | #E9D9FF | #27143B |
| light-blue | 浅蓝 | #006A9C | #FFFFFF | #C4E7FF | #002236 | #4A6476 | #D1E6F6 | #062233 | #625983 | #E2DCFF | #22163F |
| cyan | 青色 | #00707F | #FFFFFF | #AEEEFA | #00242A | #44676E | #CCE9EF | #00242A | #4E6087 | #D4E1FF | #0E1C42 |
| teal | 蓝绿 | #007368 | #FFFFFF | #B0F0E6 | #002621 | #456863 | #CDEAE5 | #002621 | #396683 | #C4E7FF | #002236 |
| green | 绿色 | #237629 | #FFFFFF | #C4EFC2 | #002803 | #526752 | #D7E9D6 | #102511 | #276C6F | #B8EDEF | #002527 |
| light-green | 浅绿 | #477200 | #FFFFFF | #D0ECB8 | #142500 | #58664C | #DCE8D2 | #18240B | #2A6D66 | #B9EEE6 | #002622 |
| lime | 青柠 | #626A00 | #FFFFFF | #DFE8AF | #1F2200 | #5F6348 | #E2E6CE | #1F2205 | #346D5A | #BEEEDC | #00261C |
| yellow | 黄色 | #6F6500 | #FFFFFF | #EAE4AA | #242000 | #656246 | #E6E4CD | #242003 | #3D6C51 | #C4EDD3 | #002714 |
| amber | 琥珀 | #7E5D00 | #FFFFFF | #F8DEA8 | #2A1D00 | #6B5F45 | #EDE2CC | #291D02 | #4C6A45 | #CFEBC9 | #072701 |
| orange | 橙色 | #8F5300 | #FFFFFF | #FFD9B8 | #311900 | #725C48 | #F2DFCE | #2E1A05 | #5C6638 | #DDE7BF | #1C2300 |
| deep-orange | 深橙 | #AD3207 | #FFFFFF | #FFD7CC | #3D0A00 | #765850 | #F7DCD5 | #32170F | #6F5F30 | #EEE1B9 | #281E00 |
| brown | 棕色 | #7E594C | #FFFFFF | #F5DBD2 | #32170D | #715B53 | #F2DED7 | #2D1912 | #69603E | #E9E2C3 | #261F00 |
| grey | 灰色 | #646361 | #FFFFFF | #E2E1DF | #201F1D | #61605E | #E4E3E1 | #201F1D | #5C6167 | #DDE2E8 | #1B2026 |
| blue-grey | 蓝灰 | #4C6875 | #FFFFFF | #D2E5EE | #0A222D | #52636C | #D7E6ED | #11222A | #5D5D7A | #DEDFF9 | #1D1B36 |

## 2. 主题色 · 夜间（`html[data-mode="dark"][data-theme="x"]`）

| seed | primary | on-primary | primary-container | on-primary-container | secondary | secondary-container | on-secondary-container | tertiary | tertiary-container | on-tertiary-container |
|---|---|---|---|---|---|---|---|---|---|---|
| red | #FFAB9F | #480705 | #6E221B | #FFDBD5 | #D8B8B3 | #553B37 | #F8DEDA | #D6C29A | #523F18 | #F5E2BF |
| pink | #FFA8B5 | #47061A | #6D2033 | #FFDADE | #D8B7BB | #543A3E | #F7DDE0 | #DFBD9D | #593B1D | #FDDEC2 |
| purple | #E9A9F5 | #380F3F | #592862 | #F9D7FF | #CDB9D0 | #4C3C4F | #EEDFF1 | #E7B6B7 | #5F3437 | #FFDADB |
| deep-purple | #C8B7FF | #29164C | #453073 | #E6E0FF | #C2BDD7 | #433F55 | #E5E1F7 | #E2B5C9 | #5B3447 | #FFD8E9 |
| indigo | #AFC1FF | #151D51 | #2C3979 | #DBE4FF | #B8C0DA | #3B4157 | #DDE4F9 | #D9B8D8 | #533654 | #F7D9F7 |
| blue | #94CAFF | #002545 | #004272 | #D1E8FF | #AFC4D9 | #334456 | #D6E7F8 | #CCBBE3 | #493A5D | #EBDDFF |
| light-blue | #84CEFF | #00273D | #004567 | #CBE9FF | #ABC5D7 | #2F4554 | #D4E8F6 | #C6BEE7 | #443C60 | #E6E0FF |
| cyan | #7ED4E4 | #002A30 | #004953 | #B6F0FB | #A6C8CF | #29484E | #CFEAF0 | #B2C4EB | #334163 | #D9E5FF |
| teal | #81D7CA | #002B26 | #004B43 | #B8F2E9 | #A7C9C3 | #2A4944 | #D0EBE6 | #A2CAE6 | #1F475F | #CBEAFF |
| green | #99D798 | #002E04 | #0C4E13 | #CAF1C9 | #B3C8B2 | #364836 | #D9EAD9 | #98D0D2 | #094C4F | #BEF0F1 |
| light-green | #ACD388 | #182A00 | #2D4A00 | #D5EEBF | #B9C6AD | #3B4731 | #DEE9D5 | #9AD1C9 | #0E4D47 | #BFF0E9 |
| lime | #C2CD71 | #232700 | #3F4400 | #E3EBB7 | #C0C4A9 | #42452D | #E4E7D1 | #9FD1BE | #194D3D | #C4F0DF |
| yellow | #D3C766 | #292500 | #484100 | #EDE7B3 | #C5C2A7 | #46432C | #E8E6D0 | #A6D0B6 | #234C35 | #CAEFD8 |
| amber | #E6BE69 | #302100 | #523C00 | #FAE2B1 | #CCC0A6 | #4C412B | #EEE4CF | #B1CEAA | #304A2B | #D3EECD |
| orange | #F9B471 | #371D00 | #5E3400 | #FFDEC0 | #D3BCA8 | #513E2D | #F3E1D1 | #C0CAA0 | #3F471F | #E0EAC4 |
| deep-orange | #FFAC95 | #450D00 | #6E240E | #FFDCD1 | #D8B9B0 | #543B34 | #F7DED7 | #D2C49A | #4E4118 | #F1E4BF |
| brown | #DDBCB0 | #361C13 | #54382E | #F7DFD6 | #D2BBB3 | #503D37 | #F3E0D9 | #CCC5A4 | #4A4224 | #ECE5C8 |
| grey | #C5C4C2 | #252422 | #40403E | #E5E4E3 | #C2C1BE | #434240 | #E5E4E2 | #C0C5CB | #3F4348 | #E1E5EB |
| blue-grey | #B0C8D4 | #112731 | #2D434E | #D7E8F0 | #B3C4CD | #36454C | #D9E7EE | #C0C1DD | #3F4057 | #E1E2FB |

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

### 阅读器独立纸面 token（`.reader-surface[data-reader-mode="parchment|green|blue"]`）

全局 `warm` 表面已取消（历史 `warm` 偏好自动回落为 `light`），暖调与护眼纸面独立归属阅读器纸面模式（`homura_reader_surface_mode`：`parchment` / `green` / `blue` / `settings`）：

| token | parchment（羊皮纸） | green（护眼绿） |
|---|---|---|
| `--md-reader-paper` | `#F4E8D3`（`--md-parchment-paper`） | `#E8F0E1`（`--md-reader-green-paper`） |
| `--md-reader-ink` | `#2E2418`（`--md-parchment-ink`） | `#1E2A18`（`--md-reader-green-ink`） |
| `--md-reader-ink-soft` | `#695946`（`--md-parchment-ink-soft`） | `#56664B`（`--md-reader-green-ink-soft`） |
| `--md-reader-ink-faint` | ink 42% + paper | ink 42% + paper |
| `--md-reader-rule` | `#D3C09E`（`--md-parchment-rule`） | `#C4D4B7`（`--md-reader-green-rule`） |
| `--manga-filter` | none | none |

冰川蓝沿用同一组纸面与墨色变量，取值来自 `--md-reader-blue-*`。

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
| `.theme-swatch-grid` / `.theme-swatch-tile` | 19 套主题色板：可用宽度 `>=530px` 时自动换行，不足时按 5 列排列；约 44px 触控块，三阶切面圆点，选中态使用 primary 环与勾选 |
| `.app-dvh` / `.safe-top` / `.safe-bottom` / `.mobile-tabbar` | 视口与安全区 |
| `.card-remove-btn` | 卡片移除按钮：hover 显形，触屏常显 |
| `.manga-page-img` | 漫画页滤镜 `var(--manga-filter)` + GPU 提升 |
| `.book-spine-shadow` | 双页中缝阴影（夜间单独加深） |
| `.reader-gesture-layer` | 阅读手势层 `touch-action: none; overscroll-behavior: contain` |
| `.surface-wipe` | 切换阅读模式时的整屏擦除层（z 9999） |
| `.custom-background` | 主页和预览使用 `--md-surface-low`，阅读纸面使用 `--md-reader-paper`。底图与遮罩不接收手势，解码后淡入 220ms、淡出 180ms |
| `.stage-buffer-layer` | 漫画双缓冲层，`will-change: transform, opacity` |
| `.no-scrollbar` | 隐藏滚动条但可滚动 |

## 6. 主题接入点

| 文件 | 需要改的常量 |
|---|---|
| `src/assets/styles/tokens.css` | 19 套 `html[data-theme]` + 19 套 `html[data-mode="dark"][data-theme]` |
| `src/stores/theme.ts` | `THEME_OPTIONS`（name / title / 三阶预览色）、`SURFACE_CANVAS`（`light` / `dark` / `black` 原生窗口画布色）、`SURFACE_MODE_OPTIONS` / `READER_SURFACE_MODE_OPTIONS` |
| `src/components/ThemeSwatchGrid.vue` | 外观设置页的主题色板 |
| `public/homura-boot.js` | 首帧恢复脚本里的 `canvases`（`{ light: '#F8FAFC', dark: '#0F1115' }` 与纯黑 `#000000`）与 `theme-color` meta |
