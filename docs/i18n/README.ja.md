<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>ローカルファーストの漫画・ライトノベルリーダー</b></p>
  <p>
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="最新リリース" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="ライセンス" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="対応プラットフォーム" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## プロジェクトについて

HOMURA は**ローカルファースト**のリーダーです。漫画、ライトノベル、PDF、CHM ドキュメント、画像ギャラリーをインポートすればすぐに読めます。解析・ページ分割・描画はすべて端末上で完結し、書籍の内容がアップロードされることはありません。デスクトップ版は Tauri 2 でパッケージされ、同じフロントエンドが Android ビルドも提供します。

- 現在のバージョン：**2.3.99**
- 技術スタック：Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- リポジトリ：[Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- ダウンロード：[GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> この魚は本をローカル本棚に残します。読書の進捗を端末間で共有するかは、あなた次第。🐋

## ダウンロードとインストール

[GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases) から対応するインストーラーをダウンロードしてください：

| プラットフォーム | 配布物 |
| --- | --- |
| macOS | `.dmg`、Universal（Apple Silicon / Intel）、最低 10.15 |
| Windows | NSIS `-setup.exe` |
| Linux | `.deb` と `.rpm` |
| Android | `.apk`、arm64-v8a / armeabi-v7a、release keystore 署名 |

> **macOS**：インストーラーはまだ署名・公証されていません。初回起動時に右クリック →「開く」が必要な場合があります。または `xattr -cr /Applications/HOMURA.app` を実行してください。
>
> **Android**：「提供元不明のアプリをインストール」を許可する必要があります。debug と release の署名は相互に上書きアップデートできないため、切り替える前に旧バージョンをアンインストールしてください。

### Android の起動トラブルと WebView の更新

Android 10 や EMUI 10 などを搭載した端末でアプリアイコンが左上に表示されたままになる、またはアプリが起動しない場合は、端末で現在使われている WebView の更新をお試しください。「開発者向けオプション → WebView の実装」がある端末では、そこで確認できます。詳しくは [Chromium の WebView ドキュメント](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider)を参照してください。

- Google 版の Android System WebView（`com.google.android.webview`）を使用している場合は、Google Play で更新してください。Google Play を利用できない場合は、APKMirror で端末の Android バージョンと CPU アーキテクチャに合う安定版を選んでください。[https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- AOSP 版や端末メーカー独自の WebView を使用している場合や、使用中の WebView を確認できない場合は、端末メーカーのシステムアップデートか公式アプリストアで更新を確認してください。

## 画面プレビュー

### Android 実機スクリーンショット

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Android 版の本棚" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Android 版の書籍詳細と読書の進捗" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Android 版でのライトノベルの縦書き表示" /></a>
</p>

### デスクトップ版のスクリーンショット

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="デスクトップ版の本棚" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="デスクトップ版の縦書き表示とレイアウト設定" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="デスクトップ版のシリーズ書庫の詳細" /></a>
</p>

<details>
<summary><strong>Android 版の紹介動画（01:41）</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="HOMURA 2.3.9 モバイル版（Android）紹介動画（クリックしてオンライン視聴）" />
  </a>
  <p><sub>カバーをクリックして <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>HOMURA 2.3.9 モバイル版（Android）1080P 紹介動画をオンライン視聴</strong></a>（01:41） · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">MP4 をダウンロード</a></sub></p>
</div>

</details>

## 機能概要

- **マルチフォーマット本棚**：EPUB / KEPUB、CBZ / ZIP 漫画アーカイブ、PDF、MOBI、AZW3 / KF8、CHM、TXT、Markdown、画像フォルダ。書名・著者のピンイン検索（`Cmd/Ctrl + F`）と書籍詳細画面に対応。
- **階層コレクションとお気に入り**：コレクションの作成 / 名前変更 / 削除、サブコレクション、複数選択での移動、コレクション間の移動。お気に入りページでは全お気に入りを並べて表示。
- **多彩な読み方**：小説は自動ページ分割（縦書き・EPUB 多段組みレイアウトを含む）と原本レイアウト対応の縦スクロール、日英フォントの個別選択（デスクトップシステムフォント対応）。漫画は単ページ / 見開き / 表紙を単独表示 / ウェブトゥーン、WebGL ページめくりと縦型進捗バー・章目盛りスナップに対応。漫画ページはデスクトップでダブルクリック、Android で長押しすると拡大プレビューを開き、小説の挿絵はタップでプレビューします。
- **ローカル進捗記憶**：書籍ごとにページ、方向、単ページ / 見開き、原本レイアウト追従、文字サイズ、フォント、行間、余白、ウェブトゥーンサイズを保存し、開き直すと自動で続きから再開。
- **インポートと更新**：デスクトップ版と Android 版でファイルやフォルダーをインポートでき、元位置参照インポートやスマートストレージ自動アーカイブ、キャンセル、書籍ごとの再試行、同名ファイルの確認に対応。macOS と Windows は署名付きバックグラウンド更新と再起動適用に対応（旧 `.msi` 版の Windows ユーザーは NSIS 版を一度インストールしてください）、Linux と Android は従来のインストーラーダウンロードを使用。
- **Material Design 3**：19 種類のテーマカラー、ライト / ダーク（純黒対応）/ システム連動の外観と独立した羊皮紙 / アイケアグリーン / アイスブルーの紙面モード。モバイルではフローティングピルと標準ボトムバーを選択可能。
- **カスタム背景**：ホームと読書画面にそれぞれ好きな画像を設定し、不透明度・ぼかし・配置を調整できます。画像は端末内にのみ保存されます。
- **オフライン本棚**：読書と保存は端末中心。元ファイル、書籍の内容、表紙はアップロードしません。
- **読み上げ（TTS）**：リフロー書籍でシステム音声、デスクトップ向けローカルオフラインモデル（Kokoro-82M INT8／Qwen3-TTS 0.6B、必要時にダウンロード・検証、ミラー設定とオフラインパック導入に対応）、14 種の組み込み音声プロバイダー（Google 翻訳、Microsoft Azure、Google Cloud、GPT-SoVITS、OpenAI、Gemini、MiniMax、Qwen、ElevenLabs、Fish Audio、Volcengine、Step、Xiaomi MiMo、DeepSeek）およびカスタム HTTP に対応。複数プロバイダーのプロファイル管理、キャラクターボイスパック（`.hvpack` 導入・ローカル自動検出・感情スタイル切替）、段落をまたぐトーンの一貫性とナレーション／会話の役割認識、音声リストのオンライン取得と試聴、シーク可能な進捗バーと先読みバッファ、文単位のハイライトとホバープレビュー、自動ページ送り／スクロール、右クリック「ここから読み上げる」、スリープタイマー、本棚に戻ってからのバックグラウンド再生（ドラッグ可能なフローティングピル）を備えます。ショートカット：`Shift + Space` / `R` で再生・一時停止、`[` / `]` で前の文・次の文。
- **任意の WebDAV・Google Drive・OneDrive**：同期は既定で無効です。WebDAV、Google Drive（非表示の `appDataFolder`）、または OneDrive（個人アカウント専用の `approot` アプリフォルダー）のいずれか一方で進捗・お気に入り・コレクションを同期でき、3 バックエンドは自動排他されます（Google Drive はローカル本と Google Drive クラウド本、OneDrive はローカル本・OneDrive・Google Drive クラウド本を同期し、組版設定は端末に保持）。デスクトップ版と Android 版では WebDAV、Google Drive の 3 空間（マイドライブ・共有ドライブ・共有アイテム）、または OneDrive の 2 空間（マイファイル・共有アイテム、BYO Client ID 対応）とデバウンス付きリモート検索に対応し、EPUB / CBZ / ZIP / PDF / TXT / Markdown / MOBI / AZW3 を事前保存せずにオンラインで読めます。クラウド書籍はワンタップのオフライン保存（オフライン閲覧可）とローカルコピー削除に対応し、サブフォルダー階層ごとに自動分類されます。

## 対応フォーマット

| フォーマット | 拡張子 | 機能 |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`、`.kepub.epub` | spine と章の本文を読み込み、多段組み・縦スクロールの原本スタイルに対応。画像中心の書籍は自動で漫画として表示 |
| CBZ / ZIP | `.cbz`、`.zip` | 画像をファイル名の自然順でページ化。ネイティブで必要時に展開し、JSZip にフォールバック |
| PDF | `.pdf` | ネイティブ分割読み込みとページ単位の遅延レンダリング、元のレイアウトを維持、リフロー非対応 |
| MOBI | `.mobi`、`.prc`、`.azw` | PalmDOC を解析し、本文・表紙・埋め込み画像を抽出。DRM と Huffman 圧縮は非対応 |
| AZW3 / KF8 | `.azw3`、`.kf8` | 暗号化されていない書籍の埋め込み画像と原本レイアウトに対応 |
| CHM | `.chm` | デスクトップ・Android ネイティブでのオンデマンド読み込み、HHC 多階層目次、章の遅延読み込み、埋め込み画像に対応（DRM 非対応） |
| プレーンテキスト / Markdown | `.txt`、`.md` | 複数エンコーディング対応、見出しで章分割、安全な GFM レンダリング |
| 画像フォルダ | `.jpg`、`.png`、`.webp` など | サブフォルダごとにグループ化し、各グループを 1 冊の漫画として扱う |

## クイックスタート

Node.js 22+、Rust stable ≥ 1.87、および各プラットフォームの [Tauri 2 ビルド依存関係](https://v2.tauri.app/start/prerequisites/) が必要です。

```bash
npm install
npm run dev        # tauri dev、Vite の前処理を自動実行
npm run build      # tauri build、フロントエンドをビルドしてからインストーラーをパッケージ
```

コミット前に `npm test`（ユニットテスト）、`npm run typecheck`、`npm run build:vite` の実行を推奨します。

## 現状と制限

- バージョン `2.3.99`。デスクトップ（macOS / Windows / Linux）と Android（arm64 / armv7）の両方をビルド可能で、主要な読書フローは完成しています。
- リーダーで追加したしおりは端末に保存されます。タグは未実装です。DRM、Huffman 圧縮の MOBI / AZW3、暗号化 PDF は非対応で、PDF はリフローできません。
- WebDAV 同期には作成済みのフォルダー、強い ETag、条件付き書き込みが必要です。デスクトップ版と Android 版では、接続ごとに自己署名証明書を取り込むか、ローカル HTTP を明示的に許可できます。ネイティブ版はパスワードを端末のプライベート資格情報ファイルに保存し、Web 版はセッションメモリ内のみに保持して接続削除時に消去します（`localStorage` には保存しません）。実際の NAS と Android 端末での同期全体は未検証です。
- ユニットテストと型チェックがありますが、E2E と ESLint はなく、主要なフローは手動で確認する必要があります。
- macOS インストーラーは未署名のため、初回起動時に手動で許可する必要があります。
- **MIT License** で公開されています。条項は [`LICENSE`](../../LICENSE) を参照してください。

## その他のドキュメント

- 機能詳細（インポートと本棚、リーダー、ローカルストレージとプライバシー、プロジェクト構成、コマンド、開発とリリース）：[`docs/features.md`](../features.md)（中国語）
- WebDAV 同期の範囲、プロトコル、サーバー要件：[`docs/sync-protocol.md`](../sync-protocol.md)（中国語）
- 開発とコード規約：[`AGENTS.md`](../../AGENTS.md)
- バグ報告・提案：[Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## コントリビューター

これはずっと形にしたいと思っていたプロジェクトです。皆さまの応援に心から感謝します。

[<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) に心より感謝します。これまでの中心的な貢献と素晴らしい **UI デザイン** なくして、このソフトは形になりませんでした。

あわせて、HOMURA の開発・保守に参加いただいたすべてのコントリビューター、およびデバッグや不具合修正に協力した **Google Gemini**、**Claude**、**DeepSeek** 🐋 に感謝します。

## ご支援・スポンサー

HOMURA をご支援いただいた皆さまに心より感謝します（時系列順・金額非公開）：

**青丝白雪** · **囧囧园** · **匿名の読者様**（2026-12-06）

<sub>表示名の変更、リンクの追加、または匿名をご希望の場合は <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a> よりご連絡ください。</sub>

## Star 推移

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="HOMURA Star 推移" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

この魚を飢えさせたくなければ、Star をぽちっと 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR にゃ STAR にゃ！！！🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>物語は地面に埋もれた化石のようなもの。</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="HOMURA アニメーション" />
</div>

*README は v2.3.99 に合わせて整理しています。詳細は [`docs/features.md`](../features.md) を参照してください。機能の状態はコードに準拠します。この魚は小魚のおやつを食べに行きます。* 🐋

*星芒猫娘 Gemini ちゃんも参上！小魚のおやつは半分もらうからね、夜ふかししすぎず楽しく読書してにゃ〜* ✨🐾
