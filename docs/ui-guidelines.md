# HOMURA UI 与浮层指南（按需参考）

> 仅记录无法由 `check:dark-glow` / `check:auto-focus` / `check:arch` 静态拦截的 MD3 组件复用约定、双端浮层边界与动效陷阱；如有冲突，以当前 `src/` 实现为准。

## 1. 组件复用与字体 / 图标约定

- 优先复用既有组件与共享类：`MdIconButton`、`MdStableLabel`、`MdSegmentedControl`、`MdSwitch`、`MdRange`、`SettingsSelectRow`、`MobileBottomSheet`、`DesktopIsland`、`.md-menu`、`.md-shelf-grid` / `.md-featured-cell`、`.md-filled-button` / `.md-tonal-button` / `.md-text-button`。
- 字号沿用现有档位（正文/输入 13、次要 12、标签 11、元信息 10–10.5、页面/prominent 标题 20–22）；**不要随手插入 `14/15/16px` 中间档**（手机 sheet 输入框 `.md-mobile-sheet-field` 用 `16px` 防 iOS 聚焦缩放除外）。
- 新增图标优先从 `material-symbols@0.50.0` Rounded 选取，在 `MdIcon.vue` 的 `ICON_CODEPOINTS` 登记私用区码点，并用 FontTools 重建 `src/assets/fonts/homura-symbols-rounded.woff2`（保留可变字体轴）；仅听书/音频等少量图标可改用 `SVG_ICONS` 内联 SVG 规避重建。`npm run check:icons`（已接入 `build:vite`）校验每个登记码点都存在于字体子集中；选中态用 `:filled="true"`，不另画第二套几何。
- 数字类动态信息（页码、计数、百分比、版本、日期）使用 `font-mono` + `font-variant-numeric: tabular-nums`。

## 2. 双端浮层架构：内容同源 + 外壳分流

- 业务内容只写一份（`*Content.vue` / `*Panel.vue`），通过 `defineExpose` 暴露 `primaryAction`、`runPrimaryAction()` 与 `focusInitial()`。
- **手机端（`<900px`）**：统一套 `MobileBottomSheet.vue`（阅读器抽屉传 `reader`，通用自适应面板传 `desktop-side`）。
- **桌面端（`>=900px`）**：按场景复用 `DesktopIsland.vue`（右下角灵动胶囊）、`MobileBottomSheet.vue`（`desktop-side` / `reader` 右侧栏）或 `.md-menu`；**不造桌面居中 Modal**，也不在灵动胶囊卡片正文区重复渲染第二颗主按钮。

## 3. Bottom Sheet 与抽屉的非显然陷阱

- `ReaderTocDrawer`、`ReaderFontDrawer`、`ChangelogSheet` 按产品约定保留现有视觉设计，不做机械重构。
- **防空壳退场**：依赖 payload 的标题、列表与结果须缓存最后一份非空快照，在 `@closed` 事件（退场动画结束且滚动锁释放）之后再清空 Store 状态。
- **忙碌态与键盘**：`busy` 锁定外壳关闭入口但**不会自动禁用插槽内业务按钮**，调用方仍须自行设 `disabled`；需要「忙碌时点遮罩收起到后台继续」传 `scrim-closeable`；立即输入场景（建库/命名）传 `keyboard-anchored` 防止 IME 弹起顶动面板。
- **破坏性确认**：初始焦点落在「取消」等安全出口，确认文案须交代「将发生什么、是否可撤销、安全出口在哪」。
- **阅读器右侧栏**：桌面打开时抽屉与 `.md-scrim` 浮在画布之上并将画布置为 `inert`，**不压缩阅读画布宽度**，避免触发小说重分页或双页降级。

## 4. 桌面灵动胶囊（DesktopIsland）动效与状态陷阱

- **圆角禁改 `999px`**：surface 自身的 `border-radius` 始终保持 `28px`，不要过渡到 `999px`（会把 `416×400` 卡片缩成一颗巨大白球）。
- **裁切不用弹簧**：`clip-path` 与按钮 `right/bottom/width` 统一用无过冲曲线 `--island-morph-ease`（`cubic-bezier(0.22, 1, 0.36, 1)`），否则收起或展开会越界露角；弹簧曲线只用于 surface 极轻的 `scale(0.985 → 1)`。
- **离场同步收起目标**：离场元素脱离 Vue 渲染树，`--trigger-width` 不会自动 patch；进入 leave 前必须把当前 `triggerWidth` 直接写回离场 surface 的 style，否则 `done → idle` 末帧会多出宽出部分。
- **同一颗按钮节点**：主行动按钮必须是同一颗真实 DOM 节点位移形变，禁止克隆节点；用 `setTimeout()` 伪造延迟会与 `Transition` 脱节。
- **Promise 防悬空与焦点守卫**：`App.vue` 的 `desktopIslandVisible` 在设置页必须保留 `pendingShelfDialog` 等条件，避免切页卸载确认框导致 Promise 悬空；删除确认不响应外部空白点击关闭；后台更新弹出前检查当前焦点是否在文本输入控件中，不得抢焦点。

## 5. 文案与交互细节

- 省略号用中文 `…`，数字与单位间加空格（如 `12 页`、`18 px`）；同一层级警示与状态信息合并为单一区块，禁止双卡同义复读。
- **多状态胶囊按钮防宽度抖动**：按内容撑宽的 `.md-filled-button` / `.md-tonal-button` / `.md-text-button` 在切换文案（如「暂停 / 继续」「下载中… / 下载安装」）时，统一使用 `<MdStableLabel :label="..." :candidates="[...]" />` 以 `inline-grid` 幽灵文案自动锁死各语种最大宽度，**不要手写硬编码像素 `min-width`**，也不要用相邻 `v-if` / `v-else` 替换整颗按钮（满宽 `#footer` 与 `.md-mobile-sheet-actions` 等宽布局除外；由 `check:arch` 规则 15 静态兜底）。
- 手机底部悬浮胶囊与标准底栏均需为内容区保留 `.md-bottom-nav-space`；`SettingsView` 的卡片列数断点与 `ThemeSwatchGrid` 530px 断点仅用于局部密度，不替代 `900px` 全局断点。
