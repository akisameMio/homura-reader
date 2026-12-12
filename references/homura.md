# HOMURA 双端浮层与弹窗开发规范（AI 强制遵循）

> **适用版本**：HOMURA `2.3.95`（Vue 3 + TypeScript + Pinia + Tauri 2，覆盖 Android 移动端与 macOS / Windows / Linux 桌面端）
> **文档定位**：本文是 HOMURA 双端弹窗 / 抽屉 / 灵动胶囊的**总览与硬性规范**。如与当前代码冲突，以 `src/` 实现及各专项规范为准：
> - 手机端 Bottom Sheet 与桌面 Side Sheet 细则：[bottom-sheet-spec.md](./bottom-sheet-spec.md)
> - 桌面端右下角灵动胶囊状态机与动效：[desktop-island.md](./desktop-island.md)
> - MD3 组件与系统布局基线：[md3-component-guide.md](./md3-component-guide.md)
> - 色彩与阴影 Token 字典：[tokens.md](./tokens.md)

---

## 1. 核心架构原则：内容同源 + 双端原生外壳分流

严禁在业务层为手机和桌面编写两套重复的业务表单/状态逻辑，也严禁私自手写一次性 `position: fixed` 居中大弹窗或私有遮罩。HOMURA 的浮层体系以 **900px**（`useViewport().isCompact`，`COMPACT_MAX = 899`）为唯一主断点，遵循「**共享业务内容层 + 双端独立外壳**」架构：

1. **业务内容层跨端共享（`*Content.vue` / `*Panel.vue`）**
   - 导入菜单（`ImportMenuContent.vue`）、导入进度（`ImportProgressPanel.vue`）、同名确认（`DuplicateImportContent.vue`）、书库确认/建库/命名/移动（`ShelfDialogContent.vue`）、软件更新（`UpdateIslandPanel.vue`）只维护一份业务实现，直接调用对应 Store / Composable（`useShelfDialogs`、`useDuplicateImport`、`importProgress`、`updates`）。
   - 内容组件通过 `defineExpose` 暴露 `primaryAction`、`runPrimaryAction()` 与 `focusInitial()`，由各自平台外壳承载主行动按钮与焦点管理，不在内容层重复渲染第二颗主按钮。
2. **手机端唯一物理母体：`MobileBottomSheet.vue`（`< 900px`）**
   - 页面级/全局流程使用独立薄外壳包裹共享内容：`ShelfDialogSheet.vue`、`ImportProgressSheet.vue`、`DuplicateImportSheet.vue`、`UpdateDialog.vue`。
   - 阅读器内部抽屉传 `reader` 模式：`ReaderSettingsDrawer.vue`、`ReaderFontDrawer.vue`、`ReaderTocDrawer.vue`。
   - 通用自适应信息面板（如 `ChangelogSheet.vue`）传 `desktop-side`，手机走底部抽屉、桌面走右侧栏。
3. **桌面端双形态保护红线（`>= 900px`，不造居中 Modal）**
   - **右下角桌面灵动胶囊（`DesktopIsland.vue`）**：承载导入菜单、导入进度/完成、同名确认、书库确认与软件更新，统一锚定在 `.md-fab-pos`（`right: 28px; bottom: 26px; z-index: 40`），同一时刻仅呈现一个主 surface，严禁拆回多个居中 Modal 或新增第二颗 FAB。
   - **右侧 Side Sheet（`MobileBottomSheet.vue` 的 `reader` / `desktop-side` 模式）**：承载阅读器抽屉与更新日志，宽 `372px`、高 `100%`、左侧 `28px` 圆角。
   - **轻量锚定菜单**：直接使用 `.md-menu`，不强行套用大抽屉或灵动胶囊。

---

## 2. 共享外壳与内容层接口契约

### 2.1 `MobileBottomSheet.vue` 真实契约

新增手机底部抽屉或双端侧栏必须复用 `src/components/MobileBottomSheet.vue`，不得复制其 `<dialog>`、弹簧或滚动锁逻辑：

```ts
// 核心 Props（对应 MobileBottomSheet.vue 实际定义）
open: boolean                // 受控开关；必须保持组件挂载，严禁 <MobileBottomSheet v-if="open">
title: string                // 顶栏标题（由内置 ReaderDrawerHeader prominent 渲染）
titleId: string              // 唯一标题 ID，绑定 aria-labelledby
panelId?: string             // 面板容器 ID，供触发按钮 aria-controls 引用
descriptionId?: string       // 可选说明 ID，绑定 aria-describedby
closeLabel?: string          // 关闭按钮可访问名称（默认 '关闭面板'）
backLabel?: string           // 子视图返回按钮标签（有值时左侧切换为返回按钮）
backdropDismissible?: boolean // 是否允许点击遮罩关闭（默认 true）
scrimCloseable?: boolean     // busy 状态下是否仍允许点击遮罩收起到后台（默认 false，如导入进行中）
draggable?: boolean          // 是否启用拖拽条与下滑关闭（默认 true）
busy?: boolean               // 不可退出繁忙态：锁定关闭按钮、Esc、拖拽与遮罩，并设置 aria-busy
desktopSide?: boolean        // 非阅读器流程在桌面（>=900px）渲染为 372px 右侧栏
reader?: boolean             // 阅读器模式：不 Teleport 到 body，留在阅读器容器内并由共享组件圈定焦点
inlineTabs?: boolean         // 头部同行页签模式（标题 20px、关闭按钮 44px，页签放 #status）
keyboardAnchored?: boolean   // 表单/命名流程冻结打开时视口高度，IME 弹起时不顶动面板
autoHeight?: boolean         // 按内容自适应高度（不拉满固定高度）
tall?: boolean               // 阅读器目录、设置和字体面板使用固定的 78dvh 基础档
resizePage?: string          // 多级子视图切换键，配合 usePanelResizeTransition 平滑过渡高度
bodyClass?: string           // 内容区附加样式
footerClass?: string         // 固定底栏附加样式
```

- **Events**：`close`、`cancel`、`back`、`opened`（挂载插入后触发，用于聚焦输入框或定位列表）、`closed`（退场动画彻底结束、`<dialog>` 关闭且背景滚动锁释放后触发）、`panel-keydown`。
- **Slots**：`#default`（独立滚动正文区 `.md-mobile-sheet-body`）、`#status`（头部状态元信息或同行页签）、`#footer`（可选固定底栏 `.md-mobile-sheet-footer`）。
- **Expose**：`body`（内容区容器 ref，用于目录等场景滚动定位）。

### 2.2 跨端内容组件契约（供 `DesktopIsland` 与 `*Sheet.vue` 共用）

- 暴露 `primaryAction`（包含 `label`、`icon`、`variant`、`disabled`）与 `runPrimaryAction()`：桌面端由 `DesktopIsland` 的同一颗胶囊按钮移动到卡片右下角承担主行动；手机端由 `*Sheet.vue` 的 `#footer` 渲染主按钮。
- 暴露 `focusInitial()`：表单/确认类内容在 `@opened` 或 `DesktopIsland` 展开完成后由外壳统一调用，避免首帧抢焦点或后台更新抢占外部输入框焦点。

---

## 3. 双端外壳规范

### 3.1 手机端母体：`MobileBottomSheet.vue`（`< 900px`）

- **双档位物理抽屉**
  - 基础档按内容定高，上限 `78dvh`，阅读器目录、设置和字体面板使用 `tall` 保持固定基础档。顶部圆角为 `28px 28px 0 0`，展开档上限为 `calc(var(--md-sheet-viewport-height, 100dvh) - env(safe-area-inset-top, 0px) - 8px)`。
  - 内容溢出且允许拖动时，整卡可上拖展开至状态栏下方。向下拖动先回基础档，继续下拉才触发关闭。禁止拖动的流程通过 `draggable="false"` 显式关闭。
- **统一头部（`ReaderDrawerHeader.vue`）**
  - 仅 `< 900px` 渲染顶部 `32 × 4px` 拖拽条（颜色 `outline-variant`，挂 `data-sheet-drag-handle`）。
  - 统一使用 `prominent` 头部：左侧圆形关闭按钮（48px；`inline-tabs` 为 44px）或子视图返回按钮（`backLabel`），右侧紧跟 `22px / 600` 大标题（`inline-tabs` 为 `20px`）与可选 `#status`。
  - 头部固定不随内容滚动；阅读目录、字体选择、更新日志按项目约定保留当前视觉设计，不机械重构。
- **手势、键盘避让与系统返回**
  - 拖动逻辑统一走 `useSheetDrag.ts`（正文 `scrollTop === 0` 时接管下拉，交互控件与 `[data-sheet-no-drag]` 不接管），进出场统一走 `useSheetSpring.ts`（手机入场 `stiffness 380 / damping 0.86`，退场 `stiffness 760 / damping 1`）。
  - 软键盘避让同时监听 `window.visualViewport` 与 Android 系统栏插件（`AndroidSystemBarsPlugin.kt` 派发的 `homura-android-ime-viewport` 与 `--homura-android-ime-viewport-height`）；命名/建库等立即输入场景必须传 `keyboard-anchored`。
  - 多级子视图（如添加内容 → 新建书库）在同一个 Sheet 内通过 `resize-page` + `back-label` 平滑过渡高度与返回。
  - Android 阅读器内抽屉必须接入 `useReaderBackDismiss`，避免系统侧滑/返回键直接退出阅读器。

### 3.2 桌面端外壳（`>= 900px`）

- **灵动胶囊：`DesktopIsland.vue`**
  - 宽度按业务固定：导入菜单 / 导入进度 `384px`，同名确认 / 书库确认 / 更新 `416px`；圆角固定 `28px`，背景与 bottom sheet 共用混合表面。
  - 严格遵守五级优先级状态机：`同名确认 > 书库确认 > 导入菜单 > 导入进度 > 更新面板 > 空闲胶囊`。
  - 展开/收起由 `clip-path` + `--island-morph-ease`（`cubic-bezier(0.22, 1, 0.36, 1)`）驱动，**严禁把裁切或按钮几何改成带过冲的弹簧**；主行动按钮必须是同一颗真实 DOM 节点位移形变，禁止克隆节点。
  - 必须支持 `Tab` 焦点环（包含外置主行动按钮）、`Escape` 按优先级关闭、外部输入焦点守卫（用户在 `input/textarea/select/contenteditable` 输入时后台更新不得抢焦点），以及关闭后恢复触发源焦点。
- **右侧栏：`MobileBottomSheet.vue`（`desktop-side` / `reader`）**
  - 宽度 `372px`（最大 `92%`）、高度 `100%`、左侧 `28px` 圆角，**不渲染移动端顶部拖拽条**；支持从非输入/滑条区按住向右拖动收回（`useSheetDrag.ts`）。
  - 进出场使用 `useSheetSpring` 桌面参数（`stiffness 760 / damping 1` 单向收束，禁止横向越过静止位）。
  - 阅读器打开右侧栏时，抽屉与 `.md-scrim` 遮罩浮在阅读画布之上并将画布置为 `inert`，不压缩阅读画布宽度，避免触发小说重分页、双页降级或页码漂移。

---

## 4. 底栏与操作按钮规范

- **一屏单一主行动**：每个弹窗 / 抽屉仅保留一个实心主行动（`.md-filled-button`）；次要行动使用 `.md-tonal-button` 或 `.md-text-button`；高风险操作使用 `.md-mobile-sheet-danger`，禁止自写错误红。
- **按需渲染 `#footer`**：纯展示或无需底部操作的面板不渲染 `#footer`，由 `.md-mobile-sheet-body` 自行承担底部安全区留白；有 `#footer` 时由底栏承担 `env(safe-area-inset-bottom)`，按钮最小高度 `48px`、间距 `8px`。
- **桌面胶囊主行动不重复**：桌面端 `DesktopIsland` 卡片页脚只渲染次要操作并为右下角胶囊动作位留空，严禁在内容区再画第二颗主行动按钮。
- **忙碌态与破坏性操作防护**：
  - 删除确认的初始焦点必须落在安全按钮（`取消`），严禁默认聚焦确认删除。
  - 后台导入进行中通过 `busy` 锁定关闭入口并配合 `scrim-closeable` 允许点遮罩收起到后台，取消任务仅由明确按钮触发；可取消的更新下载则设 `backdrop-dismissible="false"` + `draggable="false"` + `busy="false"`，将关闭/取消统一接到 `cancel-download`。

---

## 5. 业务内容与文案「去噪铁律」

编写或修改任意弹窗/抽屉内容时，必须逐条检查（只去视觉与文案冗余，不删减真实业务能力）：

1. **严禁同义复读与双卡堆叠**：同一层确认、警示或状态信息合并为单一清晰区块（1 个线性图标 + 直给正文），禁止用两张白卡重复同一结论。
2. **严禁冗余解释性说明**：控件名称与上下文已自明时，禁止在按钮、开关、菜单条目旁附加“开启后将……”“查看每个版本带来的变化”等无信息量副标题；仅当存在不可预期副作用或破坏性后果（如删除含原始文件）时才补充说明。
3. **严禁重复功能入口**：底栏按钮与列表项功能完全重复时，只保留最自然的一处主入口（桌面端由胶囊统一承载主行动）。
4. **保持高频弹窗纯粹**：不把大段隐私免责说明或教程塞进高频弹窗；必要提示精简为单行，可恢复错误写在面板内 `role="alert"` 区域。**严禁重新引入全局 Toast 或 `alert()`**（全仓唯一例外是 Android 原生退出提示 `plugin:android-toast|show`）。
5. **统一视觉组件、i18n 与数字防抖**：
   - 图标统一使用 `MdIcon.vue`（Material Symbols 24dp 内联路径），不引入第三方图标库或组件库。
   - 所有界面文案走 `useI18n()` 的 `t()`，中文原文作 key，不手拼语言分支。
   - 所有动态数字（计数、字数、版本号、日期、进度百分比）必须使用 `font-variant-numeric: tabular-nums`（如 `.md-mobile-sheet-meta`）。

---

## 6. 渲染性能、色彩安全与零闪烁铁律

- **层级与原生 Top Layer**
  - 通用 `MobileBottomSheet` 使用 `<dialog>.showModal()` 走浏览器 top layer，**不要额外叠加高 `z-index`（如 `z-[999]`）**。
  - 阅读器 `reader` 模式严格遵守 `AGENTS.md` 层级阶梯：`.md-scrim` (`z-40`)、`.md-drawer` (`z-50`)、`DesktopIsland` (`z-40`)，严禁破坏层级导致底栏压顶或手势层失效。
- **杜绝首帧闪屏与退场空壳**
  - 保持 `<MobileBottomSheet>` 常驻挂载（可按 `v-if="isCompact"` 做端分流，但禁止 `v-if="open"`），由 `:open` 驱动进出场。
  - 依赖业务 payload 的标题、列表与结果必须缓存最后一份非空快照，在 `@closed`（退场彻底完成）后再执行 Store / 状态重置，杜绝退场中途闪回空壳或 `0%`。
  - 连续交替打开多个面板或设置选择菜单时，复用共享计数滚动锁（`lockSettingsSelectScroll`），防止提前释放背景滚动。
- **满帧手势与 Reduced Motion**
  - 拖拽、弹簧与形变仅操作 GPU 合成属性（`transform`、`opacity`、`clip-path`）并在 rAF 中直接更新 DOM style，严禁每帧写 Vue 响应式 `ref` 触发重渲染；重对象（`Animation`、timer、DOM ref）一律用 `shallowRef`，卸载时完整清理监听与动画。
  - 所有进出场、拖拽吸附、骨架屏与胶囊形变必须适配 `prefers-reduced-motion: reduce`，跳过过渡直接落位且不丢失焦点或滚动锁释放。
- **十九套主题与夜间零泛光**
  - 外壳、卡片、文字、遮罩全部使用 `--md-*` token 或 `color-mix(in oklab, ...)`，禁止新增硬编码 hex / `rgb()` / Tailwind 透明度修饰符（`bg-[var(--md-surface)]/92`）。
  - 投影统一使用 `var(--md-shadow-color-soft)`，遮罩统一使用 `var(--md-shadow-color)`，严禁把 `--md-on-surface` / `--md-on-surface-variant` 用作阴影或遮罩色，提交前必须通过 `npm run check:dark-glow`。

---

## 7. AI 提交前强制自检清单（DoD）

每次新建或修改弹窗 / 抽屉 / 灵动胶囊代码后，必须逐项核对：

- [ ] 手机端是否复用 `MobileBottomSheet.vue`（保持挂载、未用 `v-if="open"`），桌面端是否按场景复用 `DesktopIsland.vue` 或 `desktop-side` / `reader` 侧栏，未私造居中 Modal？
- [ ] 共享业务内容是否只写一份，桌面主行动是否由 `DesktopIsland` 胶囊承载且无重复按钮，手机端是否通过 `#footer` 合理布局并适配安全区？
- [ ] 手机端基础档高度、溢出时的双档位拖动、`useSheetSpring()` / `useSheetDrag()`、软键盘避让（及 `keyboard-anchored`）与 Android 返回行为是否正常？
- [ ] payload 清理与状态重置是否放在 `@closed` 之后，进出场无首帧爆闪、无空壳退场、无焦点丢失与滚动锁泄漏？
- [ ] 文案是否走 `t()`、无双卡复读与冗余解释说明、无新增全局 Toast / `alert`、动态数字均带 `tabular-nums`？
- [ ] 是否在 `390px / 899px / 900px / 1440px` 与白昼 / 夜间（含纯黑）及阅读器羊皮纸 / 护眼绿纸面下无溢出与夜间泛光，且通过 `npm run check:dark-glow`、`npm run typecheck`、`npm test` 与 `npm run build:vite`？
