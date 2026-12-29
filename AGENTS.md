# AGENTS.md — HOMURA 协作指南

> 本文件仅保留静态检查与单测无法兜底的判断准则、平台隐坑与仓库策略；若与代码冲突，以当前代码为准。

## 1. 验证与开发命令边界

- 构建流水线（`.github/workflows/build.yml`）仅打安装包，PR / Push 门禁在 `.github/workflows/ci.yml`；交付前本机跑 `npm run typecheck`（含 `stories/`，删改组件须同步检查 `stories/`）、`npm test`（无 loopback 沙箱内可先跑 `npm run test:offline`）、`npm run test:rust`（无 loopback 沙箱内跑 `npm run test:rust:offline`）与 `npm run build:vite`（已串联 `check:dark-glow`、`check:auto-focus`、`check:native-title`、`check:arch`）。
- Review / 审校阶段的跨模块判断清单见 [CODING_STANDARDS.md](CODING_STANDARDS.md)。
- `npm run dev`（`tauri dev`）由 `beforeDevCommand` 自动拉起端口 5173 的 Vite，不要同时手起 `npm run dev:vite`。
- `dist/index.html` 不能直接以 `file://` 打开（相对路径与 IndexedDB 受限），必须走开发或静态服务器。

## 2. 架构与性能红线

- **重对象不进深度响应式**：`zipContent`、`File`、`Animation`、timer、DOM 引用必须用 `shallowRef` 或普通变量；`PaginatedView.vue` / `WebtoonView.vue` 直接操作 DOM ref + Web Animations API，不要改写为响应式 `v-for` 布局。
- **会话与元数据分离**：书架只持有 `BookMetadata`，章节、页图 URL、PDF worker、压缩包句柄与远程连接归 `readingSession.ts` 管理；同一本书重开前先释放旧会话。
- **写盘串行与删除顺序**：书库、收藏、进度统一走 `mutationQueue.ts` 串行队列；IndexedDB 是存在性与删除顺序的最终依据（删书在单个事务提交书目/来源/进度/归属后再回收原文件；写 SQLite 镜像前设 `homura-native-metadata-dirty`，批处理完再清除）。
- **原生压缩包与存储降级**：压缩包读取与错误回退统一走 `archiveAccess.ts`，不在业务组件手写 try/catch 降级；保留 AppData（`homura-native-sources`）→ 文件句柄 → OPFS（`homura-sources`）→ IDB Blob 的逐层读取回退，不能因前一层失效即判整本书丢失。
- **导入并发上限**：`useImporter` 与 `importProgress` 的并发/批量限制按桌面与 Android 内存实测调优，不要随手调高。

## 3. 平台与运行时隐坑

- **Android 预见式返回双通道**：`useReaderBackDismiss` 直接写 `--homura-back-*` CSS 变量驱动动画，不能改成响应式状态。API 34+ native 模式必须同时保留 `app.onBackButtonPress` 的 JS 兜底监听：框架在 `Checker` 校验不过时仅打日志并静默丢弃原生回调，但插件仍会 resolve，撤掉 JS 监听会导致返回直接退出应用。
- **模式切换动画**：WebKit 下 View Transitions API 不可靠，保留 `stores/theme.ts` 的 `.surface-reveal` 遮罩实现；切换期间 `html.surface-switching` 抑制过渡，组件勿加冲突全局 transition。
- **Windows 全屏**：Windows WebView2 不接管 `F11`，保持 `stores/ui.ts` 优先走 Tauri 原生窗口全屏 API。
- **Android 文件选择**：Android WebView 的 `showOpenFilePicker` 句柄跨重启失权，`platform.ts` 已强制关闭 FSA，目录导入走 `android-archive` 的 `pickImportFolder`。
- **安全与更新口径**：新增站外请求域名须同步加入 `src-tauri/tauri.conf.json` 的 `connect-src`；应用内更新仅校验下载字节数与 `expected_size`，无签名或哈希校验，不要对外宣称更强保证。

## 4. UI、文案与代码风格

- 2 空格缩进、单引号、分号；注释用中文且只写不直观处，保留复杂模块顶部 banner。
- 颜色只用 `--md-*` token 与 `color-mix(in oklab, ...)`（容器与 `on-*` 成对）；一屏仅一个 `primary` 实心主行动；布局主断点唯一为 `900px`（`isCompact` / `min-[900px]:`）；触屏不依赖 `:hover`。
- 图标统一使用 `MdIcon.vue` 本地子集，不引入第三方图标库或组件库；按内容撑宽的多状态胶囊按钮统一用 `MdStableLabel.vue` 锁宽（由 `check:arch` 兜底，不手写硬编码 `min-width`）。
- 界面文案走 `useI18n()` `t()`（中文原文作 key），不手拼语言分支。**不要在控件旁添加显而易见的冗余解释说明**（如"开启后将……"），仅对不可预期副作用或破坏性操作补充说明；不要在代码中用注释重复类型与命名。
- 新增或修改弹窗、抽屉、灵动胶囊与 MD3 组件前，按需阅读 [references/ui-guidelines.md](references/ui-guidelines.md)；修改 WebDAV 同步或远程阅读先看 [references/sync-protocol.md](references/sync-protocol.md)。

## 5. 仓库与发布政策

- 提交信息遵循 Conventional Commits（`feat` / `fix` / `perf` / `refactor` / `docs` / `build` / `ci` / `chore`），冒号后使用**中文**（`scripts/release-notes.mjs` 会原样复用为 Release 说明）。
- `design-preview/` 虽已 gitignore 但仍有历史跟踪文件，非生产代码，不要修改或往里新增文件；用户可见功能或快捷键变更需同步更新 `README.md` / `README.en.md` / `README.ja.md` / `README.es.md`。
- 本项目使用 MIT License（`Leo NING`、`AkisameRin`），引入第三方依赖或代码须确认许可兼容并保留必要声明。
