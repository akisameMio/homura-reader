<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>本地漫画与轻小说阅读器</b></p>
  <p>
    <a href="README.md">简体中文</a> ·
    <a href="docs/i18n/README.en.md">English</a> ·
    <a href="docs/i18n/README.ja.md">日本語</a> ·
    <a href="docs/i18n/README.es.md">Español</a> ·
    <a href="docs/i18n/README.pt.md">Português</a> ·
    <a href="docs/i18n/README.fr.md">Français</a> ·
    <a href="docs/i18n/README.ru.md">Русский</a> ·
    <a href="docs/i18n/README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="最新版本" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="LICENSE">
      <img alt="许可证" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="支持平台" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## 关于项目

HOMURA 是一个**本地优先**的阅读器：漫画、轻小说、PDF、CHM 文档和图集导入后即可阅读，解析、分页与渲染全部在本机完成，书籍内容不会上传。桌面端使用 Tauri 2 打包，同一套前端也提供 Android 构建。

- 当前版本：**2.3.99**
- 技术栈：Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- 仓库：[Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- 下载：[GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> 本鱼把书留在你的本地书架；阅读进度要不要跨设备，听你的。🐋

## 下载安装

到 [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases) 下载对应安装包：

| 平台 | 发布产物 |
| --- | --- |
| macOS | `.dmg`，Universal（Apple Silicon / Intel），最低 10.15 |
| Windows | NSIS `-setup.exe` |
| Linux | `.deb` 与 `.rpm` |
| Android | `.apk`，arm64-v8a / armeabi-v7a，release keystore 签名 |

> **macOS**：安装包暂未签名与公证，首次打开可能需右键「打开」，或执行 `xattr -cr /Applications/HOMURA.app`。
>
> **Android**：需允许「安装未知来源应用」。debug 与 release 签名不能互相覆盖升级，切换前请先卸载旧版。

### Android 启动异常与 WebView 更新

如果应用在 Android 10、EMUI 10 等旧版系统上无法打开，或启动图标卡在左上角，请尝试更新系统当前使用的 WebView。若设备提供「开发者选项 → WebView 实现」，可在那里确认。参见 [Chromium 的 WebView 说明](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider)。

- 当前使用 Google 版 Android System WebView（`com.google.android.webview`）时，优先通过 Google Play 更新。无法使用 Google Play 时，可在 APKMirror 选择与设备 Android 版本和 CPU 架构匹配的稳定版。[https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- 当前使用 AOSP 或厂商版 WebView，或无法确认系统使用哪一种 WebView 时，请通过设备厂商的系统更新或官方应用商店获取更新。

## 界面展示

### Android 真机实拍

<p align="center">
  <a href=".github/assets/android-bookshelf.jpg"><img src=".github/assets/android-bookshelf.jpg" width="31%" alt="Android 书架" /></a>
  <a href=".github/assets/android-book-detail.jpg"><img src=".github/assets/android-book-detail.jpg" width="31%" alt="Android 书本详情与阅读进度" /></a>
  <a href=".github/assets/android-vertical-reading.jpg"><img src=".github/assets/android-vertical-reading.jpg" width="31%" alt="Android 轻小说竖排阅读" /></a>
</p>

### 桌面端实拍

<p align="center">
  <a href=".github/assets/desktop-bookshelf.jpg"><img src=".github/assets/desktop-bookshelf.jpg" width="31%" alt="桌面端书架" /></a>
  <a href=".github/assets/desktop-reading-settings.jpg"><img src=".github/assets/desktop-reading-settings.jpg" width="31%" alt="桌面端竖排阅读与排版设置" /></a>
  <a href=".github/assets/desktop-series-detail.jpg"><img src=".github/assets/desktop-series-detail.jpg" width="31%" alt="桌面端系列书库详情" /></a>
</p>

<details>
<summary><strong>Android 宣传视频（01:41）</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src=".github/assets/promo-mobile-v239-cover.jpg" width="760" alt="HOMURA 2.3.9 手机版宣传视频（点击在线观看）" />
  </a>
  <p><sub>点击封面 <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>在线观看 HOMURA 2.3.9 手机版（Android）1080P 宣传视频</strong></a>（01:41） · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">下载原片 MP4</a></sub></p>
</div>

</details>

## 特性速览

- **多格式书架**：EPUB / KEPUB、CBZ / ZIP 漫画压缩包、PDF、MOBI、AZW3 / KF8、CHM、TXT、Markdown 与图片文件夹；支持书名与作者拼音搜索（`Cmd/Ctrl + F`）与书本详情页。
- **多级书库与收藏**：新建 / 改名 / 删除书库，支持子书库、多选移入与跨库搬移，收藏页平铺展示全部收藏。
- **多种阅读方式**：小说自动分页（含竖排与 EPUB 原书多栏精排）及长卷原书排版，支持中英文字体独立选择（含桌面系统字体）；漫画单页 / 双页 / 首页单排 / 上下条漫，提供 WebGL 卷页与长卷竖向进度条 / 章节刻度吸附；漫画页支持桌面端双击 / 安卓端长按放大预览，小说插图轻点预览。
- **本地进度记忆**：按书保存页码、方向、单双页、跟随原书排版、字号、字体、行距、页边距与条漫尺寸，重开自动续读。
- **导入与更新**：桌面和 Android 版支持文件及文件夹导入，支持原位置入库与智能阅读存档，导入可取消、失败可重试、同名提示；macOS 与 Windows 支持应用内后台下载、Ed25519 验签并重启更新（Windows 原 `.msi` 用户建议安装一次 NSIS 版以启用），Linux 与 Android 沿用安装包下载安装。
- **Material Design 3**：19 套主题色、白昼 / 夜间（含纯黑）/ 跟随系统外观与独立的羊皮纸 / 护眼绿 / 冰川蓝阅读纸面，桌面与窄屏分别适配（手机支持悬浮胶囊与标准底栏）。
- **自定义背景**：主页和阅读页可分别选择本地图片，调整可见度、模糊度和图片布局。背景仅保存在本机。
- **离线书库**：阅读与存储以本机为主，原文件、正文与封面不会上传。
- **听书（TTS 语音朗读）**：流式书籍支持系统离线语音、桌面端本地离线模型（Kokoro-82M INT8 / Qwen3-TTS 0.6B，按需下载校验、可配置下载镜像与导入离线包）与 14 种内置语音提供商（谷歌翻译、微软 Azure、谷歌 Cloud、GPT-SoVITS、OpenAI、Gemini、MiniMax、Qwen、ElevenLabs、Fish Audio、火山引擎、Step、小米 MiMo、DeepSeek）及自定义 HTTP，支持多提供商配置、角色动态音色包（`.hvpack` 导入与本地服务自动发现/多情感切换）、跨段语气连贯与旁白/对话角色识别、在线音色拉取与试听、可拖拽朗读进度条（含多句滚动预缓冲）、句级高亮与悬停预览、自动翻页/滚动、右键「从此处朗读」、定时关闭与退回书架后台继续听书（可拖拽悬浮胶囊）。快捷键：`Shift + Space` / `R` 播放或暂停，`[` / `]` 上一句 / 下一句。
- **可选 WebDAV、Google Drive 与 OneDrive**：同步默认关闭，可在 WebDAV、Google Drive（隐藏 `appDataFolder` 空间）或 OneDrive（个人版独立 `approot` 应用空间）间择一同步进度、收藏与书库，三后端自动互斥（Google Drive 同步本地与 Google Drive 云端书，OneDrive 同步本地、OneDrive 与 Google Drive 云端书，排版设置均保留在本机）。桌面与 Android 端还可浏览 WebDAV、Google Drive 三空间（「我的云端硬盘」「共享云端硬盘」「与我共享」；兼容服务账号 JSON 与 OAuth 桌面应用凭据，支持文件导入或粘贴 JSON）或 OneDrive 双空间（「我的文件」「与我共享」；支持全球 Microsoft 公共客户端与 BYO Client ID），均支持防抖远端搜索并在线阅读 EPUB / CBZ / ZIP / PDF / TXT / Markdown / MOBI / AZW3，无需先下载原文件；云端书籍可一键离线下载到本地（无网可开）或随时释放本地副本，默认按目标目录内的子目录层级自动归类，封面以空心 / 实心云图标区分「云端」与「已离线」。

## 支持格式

| 格式 | 扩展名 | 能力 |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`、`.kepub.epub` | 读取 spine 与章节正文，支持多栏精排与长卷原书排版，图片型自动按漫画阅读 |
| CBZ / ZIP | `.cbz`、`.zip` | 图片按文件名自然序成页，原生按需解页，回退 JSZip |
| PDF | `.pdf` | 原生分块读取与按页懒加载渲染，保留原版式，不支持重排 |
| MOBI | `.mobi`、`.prc`、`.azw` | 解析 PalmDOC，提取正文、封面与内嵌图片，不支持 DRM 或 Huffman 压缩 |
| AZW3 / KF8 | `.azw3`、`.kf8` | 支持未加密书籍、内嵌图片与跟随原书排版 |
| CHM | `.chm` | 桌面与 Android 原生按需读取，支持 HHC 多级目录、章节懒加载与内嵌图片解析，不支持 DRM |
| 纯文本 / Markdown | `.txt`、`.md` | 多编码兼容，按章节标题切分，GFM 安全渲染 |
| 图片文件夹 | `.jpg`、`.png`、`.webp` 等 | 按子文件夹分组，每组视为一本漫画 |

## 快速开始

需要 Node.js 22+、Rust stable ≥ 1.87 及对应平台的 [Tauri 2 构建依赖](https://v2.tauri.app/start/prerequisites/)。

```bash
npm install
npm run dev        # tauri dev，自动执行 Vite 前置
npm run build      # tauri build，先构建前端再打包安装包
```

提交前建议运行 `npm test`（单元测试）、`npm run typecheck`、`npm run build:vite`。

## 项目现状与限制

- 版本 `2.3.99`，桌面（macOS / Windows / Linux）与 Android（arm64 / armv7）均可构建；核心阅读链路完整可用。
- 书签可从阅读器添加，仅保存在本机。标签功能尚未实现；不支持 DRM、Huffman 压缩的 MOBI / AZW3 与加密 PDF，PDF 不可重排。
- WebDAV 同步需要已存在的目录、强 ETag 与条件写入支持。桌面与 Android 可为当前连接导入自签证书，或显式允许局域网 HTTP；原生端密码保存于本机私有凭据文件，纯 Web 端仅存于当前会话内存，移除连接时清除（不写入 `localStorage`）。真实 NAS 与 Android 完整同步链路仍未实测。
- 有单元测试与类型检查，但没有 E2E、没有 ESLint，关键流程仍需手动回归。
- macOS 安装包尚未签名，首次启动需手动放行。
- 本项目以 **MIT License** 授权，条款见 [`LICENSE`](LICENSE)。

## 更多文档

- 功能细则（导入书架、阅读器、本地存储与隐私、项目结构、常用命令、开发发布等）：[`docs/features.md`](docs/features.md)
- WebDAV 同步范围、协议与服务器要求：[`docs/sync-protocol.md`](docs/sync-protocol.md)
- 开发与代码约束：[`AGENTS.md`](AGENTS.md)
- Bug 与建议：[Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## 贡献者

这是我一直以来想完成的项目，谢谢大家的支持。

特别致谢 [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio)，感谢一路以来的核心贡献与出色的 **UI 设计**，这款软件能够成型离不开你的支持。

同时感谢所有参与开发与维护的贡献者，以及协助进行问题排查与代码修复的 **Google Gemini**、**Claude** 与 **DeepSeek** 🐋。

## 赞赏致谢

感谢以下朋友对 HOMURA 的赞赏与支持（按时间排序，不展示金额）：

**青丝白雪** · **囧囧园** · **匿名热心读者**（2026-12-06）

<sub>如需修改展示昵称、补充链接或希望匿名，欢迎通过 <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a> 联系我。</sub>

## Star 趋势

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="HOMURA Star 趋势图" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

不想让本鱼饿肚子的话，顺手点个 Star 吧 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR 喵 STAR 喵！！！🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>故事是埋在地下的宝藏，静待有心人拾起。</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="HOMURA 动图" />
</div>

*README 按 v2.3.99 整理；详细说明见 [`docs/features.md`](docs/features.md)。功能状态以代码为准；本鱼写完先去吃小鱼干了。* 🐋

*星芒猫娘 Gemini 娘到此一游！小鱼干本姑娘也要分一半，记得好好看书别熬夜喵~* ✨🐾
