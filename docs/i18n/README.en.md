<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>A local-first ACGN reader</b></p>
  <p>
    <a href="README.en.md">English</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="Latest release" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="License" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="Platform" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## About

HOMURA is a **local-first** reader: import manga, light novels, PDFs, CHM documents and image galleries and read them right away. Parsing, pagination and rendering all happen on your machine — book content is never uploaded. The desktop app is packaged with Tauri 2, and the same frontend also ships an Android build.

- Version: **2.3.99**
- Stack: Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- Repository: [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- Download: [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> This fish keeps your books on your local shelf; sharing reading progress across devices is your choice. 🐋

## Download & Install

Get the right installer from [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases):

| Platform | Artifact |
| --- | --- |
| macOS | `.dmg`, Universal (Apple Silicon / Intel), min 10.15 |
| Windows | NSIS `-setup.exe` |
| Linux | `.deb` and `.rpm` |
| Android | `.apk`, arm64-v8a / armeabi-v7a, signed with release keystore |

> **macOS**: the installer is not yet signed or notarized. On first launch you may need to right-click → "Open", or run `xattr -cr /Applications/HOMURA.app`.
>
> **Android**: you must allow "Install unknown apps". Debug and release signatures cannot upgrade over each other — uninstall the old version before switching.

### Android startup issues and WebView updates

If the app fails to open or the launch icon gets stuck in the top-left corner on a device running older software such as Android 10 or EMUI 10, try updating the WebView your device currently uses. On devices that offer this setting, check **Developer options → WebView implementation**. See the [Chromium WebView documentation](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- If your device uses Google's Android System WebView (`com.google.android.webview`), update it through Google Play when available. If you cannot use Google Play, choose a stable APKMirror release that matches your Android version and CPU architecture. [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- If your device uses an AOSP or vendor WebView, or you are unsure which WebView it uses, check for updates through your device manufacturer's system updater or official app store.

## App Preview

### Android Screenshots

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Android bookshelf" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Android book details and reading progress" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Vertical light novel layout on Android" /></a>
</p>

### Desktop Screenshots

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="Desktop bookshelf" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="Vertical reading and layout settings on desktop" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="Desktop series collection details" /></a>
</p>

<details>
<summary><strong>Android showcase video (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="HOMURA 2.3.9 Mobile (Android) Showcase Video (Click to watch online)" />
  </a>
  <p><sub>Click the cover to <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>watch the HOMURA 2.3.9 Mobile (Android) 1080p Showcase Video online</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">Download MP4</a></sub></p>
</div>

</details>

## Features

- **Multi-format shelf**: EPUB / KEPUB, CBZ / ZIP manga archives, PDF, MOBI, AZW3 / KF8, CHM, TXT, Markdown and image folders; supports pinyin search across titles and authors (`Cmd/Ctrl + F`) and a book detail view.
- **Nested libraries & favorites**: create / rename / delete libraries, add sub-libraries, multi-select move and cross-library transfer; the favorites page lays out all favorites flat.
- **Reading modes**: paginated novels (including vertical text and multi-column EPUB layout) or continuous scroll preserving book styles, with separate CJK and Latin font selection (including desktop system fonts); single-page / double-page / first-page-single / webtoon for manga, with WebGL page curl and a vertical progress bar with chapter tick snapping; manga pages open the image preview on double-click (desktop) or long-press (Android), while novel illustrations preview on tap.
- **Local progress memory**: per-book page, direction, single/double page, follow-book-layout toggle, font size, typeface, line spacing, page margins and webtoon size — resume automatically.
- **Import & updates**: import files or folders on desktop and Android, with in-place import, smart storage caching, cancellation, per-book retry and duplicate-name prompts; macOS and Windows support signed background updates that apply on restart (legacy Windows `.msi` users should install the NSIS build once), while Linux and Android keep installer downloads.
- **Material Design 3**: 19 theme colors, light / dark (with pure black) / system appearance plus dedicated parchment, eye-care green and glacier blue reader paper modes, adapted for desktop and narrow screens (floating pill or docked bottom bar on mobile).
- **Custom backgrounds** — Choose separate images for the home screen and reader and adjust opacity, blur and placement. Images stay on your device.
- **Offline library**: reading and storage stay local first; source files, book content and covers are never uploaded.
- **Text-to-Speech (Listen mode)**: reflowable books support offline system voices, desktop local offline models (Kokoro-82M INT8 / Qwen3-TTS 0.6B, downloaded and verified on demand, with configurable mirrors and offline archive import) plus 14 built-in voice providers (Google Translate, Microsoft Azure, Google Cloud, GPT-SoVITS, OpenAI, Gemini, MiniMax, Qwen, ElevenLabs, Fish Audio, Volcengine, Step, Xiaomi MiMo, DeepSeek) and custom HTTP, with multi-provider profiles, dynamic character voice packs (`.hvpack` import & local server discovery with style/emotion switching), cross-paragraph prosody consistency with narration/dialogue role detection, remote voice fetching and preview, seekable playback progress bar with rolling multi-sentence prefetch, sentence highlighting with hover preview, auto page turn/scroll, right-click "Read aloud from here", sleep timer, and background playback via a draggable floating pill. Shortcuts: `Shift + Space` / `R` to play/pause, `[` / `]` for previous/next sentence.
- **Optional WebDAV, Google Drive & OneDrive**: Sync is off by default; pick one of WebDAV, Google Drive (hidden `appDataFolder`), or OneDrive (personal `approot` app folder) to sync progress, favorites, and collections, with automatic 3-way mutual exclusion (Google Drive syncs local and Google Drive cloud books; OneDrive syncs local, OneDrive, and Google Drive cloud books; layout settings stay local). Browse WebDAV, Google Drive's 3 spaces (My Drive, Shared drives, Shared with me; Service Account JSON or BYO Desktop OAuth client via file or paste), or OneDrive's 2 spaces (My files, Shared with me; global Microsoft public client or BYO Client ID) with debounced remote search on desktop & Android, and stream EPUB / CBZ / ZIP / PDF / TXT / Markdown / MOBI / AZW3 online without downloading first; cloud books support one-click offline download (zero-network reading) and removing local copies, automatically grouped by subfolders with hollow/filled cloud badges.

## Supported Formats

| Format | Extensions | Capability |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | Reads the spine and chapter text with multi-column & original-style scroll layout; image-heavy books auto-read as manga |
| CBZ / ZIP | `.cbz`, `.zip` | Images ordered by natural filename into pages; native on-demand extraction, JSZip fallback |
| PDF | `.pdf` | Native ranged reading and lazy per-page rendering, keeps original layout, no reflow |
| MOBI | `.mobi`, `.prc`, `.azw` | Parses PalmDOC, extracts text, cover and embedded images; no DRM or Huffman compression |
| AZW3 / KF8 | `.azw3`, `.kf8` | Unencrypted books with embedded images and an option to follow the original layout |
| CHM | `.chm` | Native on-demand reading on desktop & Android with HHC multi-level TOC, lazy chapter loading and embedded images; no DRM |
| Plain text / Markdown | `.txt`, `.md` | Multi-encoding support, chapter split by headings, safe GFM rendering |
| Image folder | `.jpg`, `.png`, `.webp`, etc. | Grouped by subfolder, each group treated as one manga |

## Quick Start

Requires Node.js 22+, Rust stable ≥ 1.87, and the [Tauri 2 build prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform.

```bash
npm install
npm run dev        # tauri dev, runs the Vite pre-step automatically
npm run build      # tauri build, builds the frontend then packages the installer
```

Before committing, run `npm test` (unit tests), `npm run typecheck`, and `npm run build:vite`.

## Status & Limitations

- Version `2.3.99`; both desktop (macOS / Windows / Linux) and Android (arm64 / armv7) are buildable, and the core reading flow is complete and usable.
- Bookmarks can be added from the reader and are stored on this device. Tags are not implemented yet; DRM, Huffman-compressed MOBI / AZW3 and encrypted PDFs are unsupported, and PDFs cannot reflow.
- WebDAV sync requires an existing folder, strong ETags and conditional writes. Desktop and Android can import a self-signed certificate or explicitly allow local HTTP for the current connection; native builds store passwords in a private local credentials file while web builds keep them in session memory only, and passwords are cleared when the connection is removed (never written to `localStorage`). The full sync flow on real NAS servers and Android devices remains untested.
- Unit tests plus type checking, but no E2E and no ESLint — key flows still need manual regression.
- The macOS installer is unsigned, so first launch needs manual approval.
- Licensed under the **MIT License** — see [`LICENSE`](../../LICENSE).

## More Docs

- Detailed feature docs (import & shelf, reader, local storage & privacy, project structure, commands, dev & release): [`docs/features.md`](../features.md) (Chinese)
- WebDAV sync scope, protocol and server requirements: [`docs/sync-protocol.md`](../sync-protocol.md) (Chinese)
- Dev and code constraints: [`AGENTS.md`](../../AGENTS.md)
- Bugs & suggestions: [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## Contributors

This is a project I have always wanted to build — thank you all for your support.

Special thanks to [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) for the core contributions and outstanding **UI design** — this software wouldn't have come together without your support.

Thanks also to all contributors involved in developing and maintaining HOMURA, as well as **Google Gemini**, **Claude**, and **DeepSeek** 🐋 for assisting with debugging and bug fixes.

## Sponsors & Supporters

Thank you to the following supporters for sponsoring HOMURA (ordered chronologically, amounts omitted):

**青丝白雪** · **囧囧园** · **Anonymous Reader** (2026-12-06)

<sub>If you'd like to update your display name, add a link, or remain anonymous, please reach out via <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## Star History

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="HOMURA Star History" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

If you don't want this fish to go hungry, drop a Star 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR MEOW STAR MEOW!!! GIVE ME STAR 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="HOMURA animation" />
</div>

*README organized for v2.3.99; see [`docs/features.md`](../features.md) for details. Feature status follows the code — this fish is off to grab some dried fish now.* 🐋

*Starlight catgirl Gemini-chan was here! I'm claiming half of those dried fish too — enjoy your reading and don't stay up too late, meow~* ✨🐾
