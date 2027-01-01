# HOMURA 功能细则

本文是 [`README.md`](../README.md) 的详细补充，收纳从主 README 精简出来的功能、导入书架、阅读器、本地存储与隐私、项目结构、开发发布等逐条说明。功能状态以代码为准。

> 本鱼把书留在你的本地书架；阅读进度要不要跨设备，听你的。🐋

## 项目现状

| 项目 | 当前状态 |
| --- | --- |
| 发布版本 | `2.3.99`，`package.json`、`Cargo.toml`、`tauri.conf.json` 三处版本一致 |
| 桌面平台 | macOS / Windows / Linux |
| 移动平台 | Android arm64-v8a / armeabi-v7a APK |
| 核心链路 | 导入、原位置入库与智能存档、本地存档、恢复、书本详情、分页/滚动阅读、目录跳转、书签、进度记忆、多级书库、收藏、自定义封面、导入进度与失败重试、应用内更新、运行日志查看与导出均可用 |
| 尚未完成 | 标签功能尚未实现 |
| 质量保障 | 有 `node:test` + jsdom 单元测试（841 条）与 `vue-tsc` 类型检查；没有 ESLint 或 E2E，关键阅读流程仍需手动回归 |
| 许可 | MIT，完整条款见 [`LICENSE`](../LICENSE) |

## 功能概览

- **多格式书架**：EPUB / KEPUB、CBZ / ZIP 漫画压缩包、PDF、MOBI、AZW3 / KF8、CHM、TXT、Markdown 和图片文件夹；支持书名与作者拼音搜索及书本详情页。
- **多级书库与收藏**：可新建、改名、删除书库，书库内还能继续建子书库；书本可多选移入或跨库搬移，收藏页平铺展示全部收藏书。
- **多种阅读方式**：小说支持自动分页（含竖排与 EPUB 原书多栏精排）与长卷原书排版；漫画支持单页、双页、首页单排和上下条漫，提供 WebGL 卷页与长卷竖向进度条。
- **本地进度记忆**：按书保存页码、阅读比例、方向、单双页、跟随原书排版、字号、字体（含独立西文字体与桌面系统字体）、行距、页边距和条漫尺寸，重开自动续读。
- **导入进度与更新**：导入过程可取消、单本失败可重试，同名书会提示确认；支持原位置入库与智能阅读存档；应用内可检查、下载并安装新版本。
- **Material Design 3 界面**：19 套主题色、白昼 / 夜间（支持纯黑）/ 跟随系统设置，阅读器另提供独立的羊皮纸 / 护眼绿 / 冰川蓝纸面；桌面与窄屏分别适配，手机底栏支持悬浮胶囊与标准底栏切换。
- **多语言界面**：简体中文 / English / 日本語，阅读器、设置、书库与导入流程均已接入，切换即时生效并记忆选择。
- **离线书库**：阅读与存储以本机为主，原文件、正文与封面不会上传。
- **可选 WebDAV 同步**：默认关闭，仅向你指定的服务器同步进度、收藏与书库；各设备需自行导入相同原文件，排版设置保留在本机。

## 导入与书架

- 点击右下角「导入」选择文件或文件夹；桌面端还支持把文件、目录直接拖进窗口。
- 文件选择支持多选，一次可以连续导入多种格式。Android 版通过「导入文件夹」打开系统目录选择器，递归导入所选目录中的支持格式。iOS Safari 不支持目录选择。
- 图片文件夹会按子目录自动拆成多本书；空书架首次启动时会放入示例漫画与示例轻小说。
- 「新建」可建立自定义书库，在书库内新建会得到子书库；支持拖入书本、多选移入、跨库移动与回到上级。每本书只属于一个书库，删除书库会保留原文件和阅读进度：直接收录的作品回到书架首页，子书库提升到被删书库的父级。
- 书库始终排在单本前；书库卡沿用书本卡结构，显示库内排序的第一本封面，后面两层薄叠影表现堆叠，正上方标注册数与「系列」。
- 导入文件夹时先预览目录树：可以选择保留层级、把子目录建成嵌套书库，也可以直接导入到书架或当前书库。根目录直属的作品放在书架首页；再次导入同一来源的目录会复用已建书库并更新归属，不会叠出一套新的。在书库中导入单独文件会归入当前书库。
- 书架与收藏支持类型筛选（全部 / 漫画 / 轻小说 / 其他），PDF 及不属于漫画、小说的书归入「其他」；还支持格式筛选（EPUB / CBZ / PDF / MOBI / AZW3 / CHM / TXT / Markdown）和三种排序（书名 / 最近添加 / 阅读进度）。默认按书名排序：数字按自然顺序排列，中文按拼音与英文字母混排。
- 主页在同一个网格中紧接排列「继续阅读 → 书库 → 小说 → 漫画 → 其他」，不显示分类标题、不按类别强制换行；同类书本沿用所选排序，PDF 放在「其他」。继续阅读也可直接返回书库内上次阅读的作品。
- 阅读器顶栏的星星可收藏 / 取消收藏本书，独立书本也支持收藏。导航中的「收藏」平铺展示所有已收藏书本（包含库内书本），支持排序、搜索和格式筛选，不显示继续阅读卡或书库；导入书籍的收藏重启后保留，示例书收藏随本次示例保留。
- 打开书库可查看分卷、子书库与阅读进度，并在网格与清单之间切换。
- 书本详情支持编辑书名和作者、重置单本阅读记录。EPUB 详情会显示可读取的简介和可折叠多级目录，点击章节可直接跳转阅读。
- 卡片本身只负责打开与拖拽，也可从书本详情页（查看总页数、当前页、阅读时长）执行收藏、移库、管理存储与删除；批量删除 / 取消收藏走「选择」模式：收藏页的删除仅取消收藏，保留原书、书库归属和阅读进度；书架中的删除会移除书本。继续阅读卡片会在原有左侧窄栏中裁切展示封面，并向右渐变融入背景，不改变卡片尺寸；无封面时保留文字书脊。
- 在「设置 → 导入偏好」开启「原位置入库」后，原生导入仅保存原文件引用而不复制文件进应用目录；同时支持开启「智能存储」，按可配置容量预算（64–4096 MB）自动转存高频冷打开的小说正文以加速打开。
- 点击桌面左上角的 HOMURA 主图标可返回主页，同时退出当前书库、多选和筛选，恢复默认书名排序。
- 导入与书架中已有作品同名的书本时，会提示确认，默认跳过，也可选择「仍然导入」保留独立版本。同批次导入也会检查重名，识别时忽略英文大小写、首尾空白及全半角差异，以解析后的书名为准。
- 搜索支持书名、作者及拼音匹配，兼容输入法组词；书架页按 `Cmd / Ctrl + F` 可一键呼出搜索框。
- 可以单本移除或清空书架。清除应用数据会同时删除本地书架记录。
- 标签功能尚未实现（书架筛选里没有标签入口）。

## 阅读器

### 布局与操作

- 分页阅读支持左到右、右到左（日漫）；选择「条漫」可切换为纵向长卷。
- 漫画支持单页 / 双页与「首页单排」；窗口宽度小于 `768px` 时强制按单页显示。
- 小说正文内置原始 / 方体 / 宋体 / 楷体 / 圆体，桌面端还支持枚举、分类、搜索与置顶系统已安装字体，并支持独立设置西文字体；行距与页边距各有三档；默认使用原始字体和 `22px` 字号。字号可在 `14–28px` 之间拖动滑块或逐级调整，只提供偶数档。每页行数随字体、字号、行距、页边距和窗口自动重新计算，长段落也会继续分页，按书保留排版与阅读进度。
- 流式 EPUB 支持基于 Shadow DOM + CSS Multi-column 的多栏精排，并在长卷模式下保留原书样式；通过阅读设置的「跟随原书排版」开关可切换原书精排与统一重排。
- 书本详情可选择本地图片作为自定义封面，桌面端的封面弹窗也支持拖放，支持恢复原封面；书架、继续阅读与书库封面同步更新，导入书籍的封面重启后保留，不修改原书文件。示例书封面仅在本次打开期间保留。
- 阅读设置分「外观 / 排版」两个页签，分类胶囊放在抽屉标题右侧；滚动区固定使用细滚动条。
- 漫画滚动阅读提供完整单张、适中宽幅、超宽满屏三档尺寸。小说滚动阅读的正文宽度随页边距调整。
- 阅读方向可按书籍类型自动选择。漫画默认从右到左，轻小说和其他格式默认从左到右。已有方向设置与按书保存的排版仍会生效。
- 小说分页阅读支持竖排文字：在「翻页布局」下开启后，文字从上往下、各列从右往左排列；单双页、字号和行距仍可调整，横竖排切换与重开按书恢复。
- 翻页方式可选圆角覆盖式滑动、WebGL 纸面快照卷页、淡入、平移和条漫；上一页沿同一纸面轨迹逆向还原。条漫与长卷阅读提供竖向进度条、章节刻度预览与触屏长按吸附（Android 附带振动反馈），切回分页时恢复之前的左右方向。
- 分页与条漫阅读中的插图及漫画页面支持图片预览与下滑关闭：小说插图轻点即开，漫画类型书籍在桌面端鼠标双击打开、安卓端长按打开，安卓端也可双指触控图片直接进入预览并缩放；漫画阅读器顶栏与分页箭头会根据画面亮度自动调整对比度。
- 全屏按钮默认只在 Windows 的阅读器与主页顶栏显示；其他系统可在「设置 → 调试」中开启「显示全屏按钮」。
- Windows 窗口可在顶部空白处拖动，右上角提供最小化、最大化和关闭按钮。全屏时收起窗口控制区。
- 阅读工具栏在无操作 2.2 秒后自动隐藏；设置抽屉或目录抽屉打开时不会自动隐藏。手机端抽屉可从顶部拖拽条或卡片留白处上拖到状态栏下方，下拉先回默认档、继续下拉才关闭；桌面侧栏抽屉支持向右拖动收回。
- 阅读书库内作品时，翻页和滚动到首尾会停留在当前书本。目录抽屉的「书库」页签按进入阅读器时的顺序列出书库内的作品，高亮当前书本，可在此手动切换。
- 鼠标和触屏均支持横向跟手翻页。短点在松手时生效，画布左右各 20%（每侧最多 180px）对应左右方向键，中间区域切换工具栏。长按达到 300ms 或移动达到 8px 后不再视为点击，滑动不足翻页距离会回弹。
- 目录支持可折叠的 PDF、CHM 和 EPUB 多级目录，以及漫画页码和普通小说章节跳转。大量漫画页码按窗口渲染，可输入页码直达；Android 本地 PDF 优先使用系统渲染器，其他场景由 pdf.js 按需渲染。PDF 首屏显示后再解析内置书签，本地书签目录会缓存；没有内置书签时显示页码网格。目录展开状态不会持久化。
- 阅读器顶栏可添加和移除当前页书签。在目录抽屉的「书签」页签可搜索、跳转和删除书签。书签保存在本机，不参与 WebDAV 同步。

### 主题与表面

19 套主题色：红色、粉红、紫色、深紫（默认）、靛蓝、蓝色、浅蓝、青色、蓝绿、绿色、浅绿、青柠、黄色、琥珀、橙色、深橙、棕色、灰色、蓝灰。

全局外观支持白昼、夜间（含纯黑偏好）与跟随系统设置；阅读器另提供独立的纸面模式：羊皮纸、护眼绿、冰川蓝或跟随设置外观。切换背景时会同步更新原生窗口标题栏和窗口底色。

在「设置 → 外观 → 自定义背景」中可以分别为主页和阅读页选择图片，预览并调整可见度、模糊度和构图。阅读背景默认仅用于小说，阅读时可在「外观」中关闭或调整可见度。图片和偏好仅保存在当前设备，不参与 WebDAV 同步。

设置首页按卡片展示偏好，独立滚动二级页提供外观、阅读、翻页与导入的实时预览及字号 / 转存预算快捷选项。外观页可独立开启纯黑偏好（仅在夜间生效）并切换手机底栏样式（悬浮胶囊 / 标准底栏）；跟随系统时自动应用，启动与原生窗口底色同步恢复。

### 快捷键

| 按键 | 作用 |
| --- | --- |
| `Cmd / Ctrl + F` | 在书架页一键呼出搜索框 |
| `←` / `→` | 上一页 / 下一页；右到左模式会反转翻页方向 |
| `Space` | 下一页 |
| `↑` / `↓` | 上一页 / 下一页 |
| `Esc` | 逐层退出：先关图片预览或设置/目录抽屉，再唤出工具栏，最后退出阅读器（在书架多选态下退出选择） |
| `F` | 进入 / 退出全屏；桌面端走 Tauri 原生窗口 API |

滚动模式保留原生纵向滚动，方向键和空格可按屏前后移动。输入框获得焦点时，键盘快捷键会自动让位。

Android 端可在「设置 → 阅读」里打开「用音量键翻页」：音量加键上一页、音量减键下一页，默认关闭。打开抽屉或设置面板时音量键会交还系统调节音量。

## 本地存储与隐私

- IndexedDB 数据库名为 `homura_shelf`，包含 `books`、`sources`、`progress`、`collections`、`metadata` 五个对象仓库，分别保存书籍元数据与封面、原始文件来源、阅读进度、书库归属与镜像提交版本。旧书架会自动升级。
- IndexedDB 除 `homura_shelf` 外，另设 `homura_sync` 保存 WebDAV 同步基线与工作状态，并设 `homura_smart_storage` 保存高频冷打开小说的智能转存存档与活动样本。
- Tauri 包会把书目、封面缩略图、书库归属与阅读进度镜像到 `$APPDATA/homura-metadata/homura.sqlite3`（WAL）。启动时核对 IndexedDB 和 SQLite 的提交版本。首次启用、版本不同或存在待恢复标记时，从 IndexedDB 重建镜像。
- 书架封面优先由 Rust `image` 解码并缩到最长边 480px；AVIF 等原生不支持的格式、旧安装缺少命令或非 Tauri 环境会回退 Canvas / OffscreenCanvas。原生安全上限与像素上限不会继续交给 JS 重试。
- Tauri 平台（含桌面）默认优先把原文件写入应用私有 AppData，容量只受磁盘剩余空间限制；若开启「原位置入库」，则仅保留原生文件引用而不再复制文件。桌面普通文件仍保留 `FileSystemFileHandle` 零拷贝引用，无句柄或原生写入失败才回退 OPFS 与 IndexedDB Blob。桌面 EPUB / CBZ 会在解析前 staging 到 AppData，让 Rust 直接随机读取 ZIP 条目；原生失败时仍按 AppData、OPFS、句柄、Blob 逐层恢复或回退 JSZip。
- 桌面原生 ZIP 通道只接受 `homura-native-sources` 下或已授权的原位置引用路径，EPUB / CBZ 条目按需解到 AppCache，并按最近访问时间保留 24 个文件 / 192MB；安全限制与资源超限错误不会回退到 JSZip。
- 设置页的「存储与数据」在原生环境显示磁盘总容量、HOMURA / 其他应用 / 剩余可用三段占用，并单独列出书库原始文件与缓存、智能存储占用及 WebView 本地数据；浏览器调试环境回退到 WebView 配额估算。
- 原生导入 EPUB / CBZ / ZIP 的单文件上限为 16 GiB，CHM 的解析上限为 512 MiB，其余格式的导入上限为 4 GiB。超过 4 GiB 的压缩包仅使用原生通道，失败后不会整包加载到 WebView；浏览器环境不支持这类大文件。
- 导入后会检查存储配额；已用空间达到 85% 或剩余不足 200 MB 时会提示。
- 阅读进度写入做了 350 ms 防抖，并在关闭阅读器、页面卸载或切到后台时补写。
- 应用内更新会从 GitHub Releases 读取最新版本，下载安装包后交给系统安装；下载只校验字节数是否完整，没有签名/哈希校验，请以官方仓库发布为准。
- `localStorage` 保存主题偏好、表面模式、阅读纸面模式、翻页过渡样式、手机底栏样式、阅读器默认排版、桌面侧栏折叠状态、智能存储偏好、封面缩略图迁移版本与 SQLite 镜像 dirty 标记等（绝不明文保存 WebDAV 密码）。
- 运行日志默认关闭。在设置中开启捕获后，最近 300 条记录保存在本机。日志页可搜索、筛选、折叠重复记录并复制诊断报告。
- 每本书会记住阅读方向、单双页、首页单排、跟随原书排版、字号、字体、西文字体、行距、页边距和条漫尺寸；目录状态不会持久化。
- 应用不上传原文件、书籍内容或封面。主动启用 WebDAV 后，进度、收藏、书库名称与归属及内容指纹会发送到你指定的服务器；各设备需自行导入相同原文件，排版设置仍保留在本机。
- WebDAV 同步需要已存在的目录、强 ETag 与条件写入支持。桌面与 Android 可为当前连接导入自签证书，或显式允许局域网 HTTP；原生端密码保存在应用私有凭据文件中，纯 Web 端密码仅存于当前会话内存，移除连接时一并清除。真实 NAS 与 Android 完整同步链路仍未实测，服务器要求与协议见 [`docs/sync-protocol.md`](sync-protocol.md)。
- 清除应用本地数据会一起清掉书架记录；元数据同步不备份原文件，重要文件请保留原始副本。
- Google Fonts 需要联网，完全断网时会回退到系统字体；Tailwind 运行时已随应用分发，PDF 资源也随包构建。

### 数据位置与故障排查（开发向）

- macOS 桌面端（WKWebView）的 IndexedDB 数据位于 `~/Library/WebKit/<bundle 名>/WebsiteData/Default/<hash>/<hash>/IndexedDB/<hash>/IndexedDB.sqlite3`，包含 `homura_shelf`、`homura_sync`、`homura_smart_storage`、`homura_reading_stats` 等数据库；`IDBDatabaseInfo.DatabaseVersion` 记录各库版本，新增对象仓库或版本升级后应核对目标库是否已包含预期仓库。
- 排查前先连同同目录的 `-wal`、`-shm` 文件一起复制到临时目录再查询（只读打开或 `immutable=1` 会忽略 WAL 中的最新记录）。`Records` 表使用自定义 `IDBKEY` 排序规则，直接 `select ... from Records` 会报 `no such collation sequence: IDBKEY`，改用 `select ... from Records not indexed` 或指定可读的 `IDBKEY` 编码即可查看记录。
- `homura_reading_stats` 中 `daily` 以 `key` 为主键保存每日阅读日志，`checkins` 以 `dateKey` 为主键保存每日达标打卡；v3 起的升级逻辑会为缺 `checkins` 仓库的旧库补建仓库并在启动时重跑历史回填。

## 项目结构

```text
homura-reader/
├── index.html                  # Vite 入口，首帧前加载 homura-boot.js 恢复主题
├── vite.config.js              # Vue 插件、相对路径 base、PDF 资源同步、生产 Tailwind 预编译
├── tsconfig.json               # 类型检查配置（allowJs 渐进迁移，strict 已开）
├── AGENTS.md                   # 项目协作与实现约束（动代码前先读）
├── src/
│   ├── main.ts                 # createApp + Pinia + 平台标记与 Android 触控悬停脉冲
│   ├── App.vue                 # 总布局、侧栏/底栏骨架、书架筛选排序、FAB、离屏分页测量器
│   ├── types.ts                # Book / BookSource / ReaderPage / Collection / ReadingProgress 等核心领域类型
│   ├── assets/
│   │   ├── homura.css          # 样式入口，10 行 @import
│   │   └── styles/             # tokens / base / library / overlays / controls /
│   │                           # canvas / legacy / theme-picker / content / mobile-sheets
│   ├── stores/                 # 13 个 setup store：theme / shelf / reader / ui / settings / importProgress / updates / sync / runtimeLogs 等
│   ├── services/               # 130 个：解析、存储、平台适配、原生桥接、更新、i18n、WebDAV 同步（不依赖 Vue / Pinia）
│   │   ├── parsers.ts / epubParser.ts / epubType.ts / epubColumns.ts / epubCss.ts / epubLinks.ts
│   │   ├── pagination.ts / readerLayout.ts / systemFonts.ts / pageTurn.ts / pageTurnWebGL.ts / pageSnapshot.ts / readerImagePreview.ts
│   │   ├── pdf.ts / pdfOutline.ts / mobi.ts / markdown.ts / textEncoding.ts
│   │   ├── storage.ts / bookRepository.ts / bookSourceOpen.ts / importPipeline.ts / managedBook.ts / smartStorage.ts / smartStorageRuntime.ts / nativeMetadata.ts / nativeStorage.ts / nativeReference.ts / opfs.ts / progress.ts
│   │   ├── nativeRuntime.ts / nativeArchive.ts / nativeImport.ts / coverThumb.ts
│   │   ├── collections.ts / collectionReading.ts / bookTitles.ts / shelfSections.ts
│   │   ├── syncModel.ts / syncIdentity.ts / syncSnapshot.ts / syncEngine.ts / syncPersistence.ts / webdav.ts / webdavBooks.ts / remoteBooks.ts / remoteBookSource.ts / remoteZip.ts
│   │   ├── backgroundStorage.ts / backgroundEncoder.worker.ts
│   │   ├── runtimeLogs.ts / runtimeLogExport.ts
│   │   └── updates.ts / updateDownload.ts / external.ts / readerGestures.ts / archiveAccess.ts / sanitize.ts 等
│   ├── locales/                # 界面文案：中文原文作 key，en / ja 等覆盖
│   ├── composables/            # 22 个：useImporter / useViewport / useShortcuts / useSheetDrag / useSheetSpring / useI18n /
│   │                           # useShelfDialogs / useScrollBounce / useDuplicateImport /
│   │                           # useReaderBackDismiss / useAndroidBackExit / useSettingsTransition /
│   │                           # useDetailSurface / useVolumeKeys / usePanelResizeTransition / useSpringExpand /
│   │                           # useReaderChromeContrast / useVisibleBookCover / useBackground 等
│   └── components/             # 94 个 SFC：SideNav、LibraryHeader、BookShelf、BookCard、BookDetailView、MobileBottomSheet、SyncSettings、
│                               # ReaderModal、PaginatedView、WebtoonView、ReaderImagePreview、DesktopIsland、SettingsView、BackgroundSettings 等
├── tests/                      # 131 个 .test.mjs（node:test + jsdom）
├── scripts/                    # 11 个脚本：check-dark-glow / check-auto-focus / check-native-title / check-architecture /
│                               # check-tts-assets / free-dev-port / generate-icons / release-notes / sync-android-icons /
│                               # patch-android-manifest / setup-gdrive-service-account
├── docs/                       # 项目文档：features.md / coding-standards.md / glossary.md / sync-protocol.md /
│                               # ui-guidelines.md 及 i18n/（多语言 README）
├── src-tauri/                  # Tauri 2 壳、Rust 命令（含 sync_webdav、webdav_books、native_reference、page_snapshot、system_fonts、log_export）、7 个本地 Android 插件、权限与打包配置
├── public/homura-boot.js       # 首帧前的同步引导脚本（CSP 禁内联，不能挪回 index.html）
├── public/vendor/              # 开发环境运行时 Tailwind；生产构建转静态 CSS
└── .github/workflows/          # 三平台桌面与 Android 自动构建
```

services / stores / composables 三层已全部迁移为 TypeScript（`components/` 的 `<script setup>` 也已是 `lang="ts"`）。PDF、Markdown 安全渲染和分页测量需要 DOM / Canvas，因此 `services/` 并非全部是纯逻辑模块；`stores/` 负责状态与动作，`components/` 负责视图与交互。翻页引擎 `PaginatedView.vue` 与 `WebtoonView.vue` 直接操作 DOM 和 Web Animations API，不通过 `v-for` 重渲染翻页画面。

## 常用命令

```bash
npm install
npm run dev        # tauri dev，Tauri 会自动执行 Vite 开发前置命令
npm run build      # tauri build，Tauri 会先构建前端再打包安装包
```

| 命令 | 作用 |
| --- | --- |
| `npm test` | `node --experimental-strip-types --test tests/*.test.mjs`，841 条用例，覆盖解析、书名/作者排序与拼音搜索、同名识别、书库归属、目录分组、阅读手势、翻页几何、抽屉拖动、多语言、WebDAV 同步与阅读模式恢复 |
| `npm run typecheck` | `vue-tsc --noEmit`，类型检查（当前 0 报错） |
| `npm run dev:vite` | 只启动 Vite 开发服务器，端口固定为 `5173`，支持 HMR |
| `npm run build:vite` | `check:dark-glow` + 构建前端到 `dist/`，是最快的构建验证 |
| `npm run dev` | 启动 Tauri 开发窗口；`beforeDevCommand` 自动运行 Vite |
| `npm run build` | 构建桌面安装包；`beforeBuildCommand` 自动构建前端 |
| `npm run icons:generate` | 从 `src-tauri/app-icon.png` 母版生成各平台图标，并同步网页、启动页和已初始化的 Android 工程 |
| `npm run android:init` | 初始化 Android 工程 |
| `npm run android:dev` | 运行 Android 开发版 |
| `npm run android:build` | 同时构建 Android arm64 / arm32 release APK，需要本地 release keystore |
| `npm run android:build:arm64` | 只构建 Android arm64 release APK |
| `npm run android:build:arm32` | 只构建 Android arm32（armeabi-v7a）release APK |
| `npm run android:build:debug` | 同时构建 Android arm64 / arm32 debug APK |
| `npm run check:dark-glow` | 扫描夜间白色泛光（`build:vite` 会自动执行） |
| `npm run tauri` | 直通 Tauri CLI |

桌面构建产物位于 `src-tauri/target/release/bundle/`。Vite 资源通过相对路径加载，不能直接双击 `dist/index.html` 以 `file://` 打开；请使用开发服务器或本地静态服务器。

`vite.config.js` 中的 PDF 资源同步插件会把 cmaps、标准字体、wasm 和 ICC 资源复制到 `public/pdfjs/`。该目录是构建产物并已加入 `.gitignore`，不要提交。

## 构建环境依赖

- Node.js 22+
- Rust stable ≥ 1.87
- 对应平台的 Tauri 2 构建依赖

macOS 需要 Xcode Command Line Tools；Windows 需要 WebView2 与 MSVC 构建工具；Linux 需要 WebKitGTK 4.1、AppIndicator、librsvg 和 patchelf。以 Ubuntu 为例：

```bash
sudo apt-get install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

## 开发与发布

开发和代码约束以仓库根目录的 [`AGENTS.md`](../AGENTS.md) 为准。提交前至少运行：

```bash
npm test          # 单元测试（841 条）
npm run typecheck # vue-tsc 类型检查
npm run build:vite
```

提交信息使用 Conventional Commits：`feat:`、`fix:`、`perf:`、`refactor:`、`docs:`、`build:`、`ci:`、`chore:`。发版时需同步修改以下三处版本号：

- `package.json`
- `src-tauri/Cargo.toml`
- `src-tauri/tauri.conf.json`

CI 只在推送 `v*` 标签或手动触发 `workflow_dispatch` 时运行，不响应普通 `main` 分支推送：

- **macOS**：Universal `.dmg`
- **Windows**：`.msi` / NSIS
- **Linux**：仅 `.deb` 和 `.rpm`
- **Android**：arm64-v8a 与 armeabi-v7a release APK，使用 GitHub Secrets 中的 keystore 签名

推送版本标签会创建草稿 Release，并把桌面安装包与 APK 一并上传；手动触发只保留构建产物 14 天。Release 说明由 `scripts/release-notes.mjs` 按提交类别自动生成。

## 已知限制

- 不支持 DRM 加密书籍、Huffman 压缩的 MOBI / AZW3 和加密 PDF；CHM 仅支持原生桌面与 Android 环境。Android 导入 CHM 时需关闭「原位置入库」，CHM 暂不支持远程 WebDAV 阅读。
- PDF 按固定版式渲染，不能改字号或重排；流式 EPUB 已支持多栏精排与原书样式保留，但固定版式 EPUB 与部分复杂 CSS / 嵌入式脚本特性仍受限。
- 自定义书签仅保存在添加它的设备上。
- 书架搜索支持书名、作者与拼音匹配，但标签筛选尚未实现。
- macOS 安装包尚未签名/公证，首次启动需要手动放行。
- 项目提供书名与作者检索、同名识别、书库归属、目录分组、手势判定、翻页几何、抽屉双档拖动、多语言词典、WebDAV 同步和阅读模式恢复等单元测试（`npm test`，841 条），配合 `npm run typecheck` 做类型检查；但没有 E2E、覆盖不到完整阅读流程，也没有 ESLint，改动后仍需执行构建并手动回归关键阅读流程。
