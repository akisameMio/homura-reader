<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>Lecteur local-first de mangas et de light novels</b></p>
  <p>
    <a href="README.fr.md">Français</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="Dernière version" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="Licence" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="Plateformes" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## À propos

HOMURA est un lecteur **local-first** : importez vos mangas, light novels, PDF, documents CHM et dossiers d'images pour les lire immédiatement. L'analyse, la pagination et le rendu s'effectuent intégralement sur votre machine — le contenu de vos livres n'est jamais envoyé vers un serveur externe. La version bureau est empaquetée avec Tauri 2, et le même frontend fournit également la version Android.

- Version actuelle : **2.3.99**
- Stack technique : Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- Dépôt : [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- Téléchargement : [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> Ce poisson garde vos livres sur votre étagère locale ; synchroniser votre progression entre appareils reste entièrement votre choix. 🐋

## Téléchargement et installation

Téléchargez l'installateur correspondant sur [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases) :

| Plateforme | Paquet |
| --- | --- |
| macOS | `.dmg`, Universal (Apple Silicon / Intel), macOS 10.15 minimum |
| Windows | `.msi` ou installateur NSIS `-setup.exe` |
| Linux | `.deb` et `.rpm` |
| Android | `.apk`, arm64-v8a / armeabi-v7a, signé avec un keystore de release |

> **macOS** : l'installateur n'est pas encore signé ni notarisé. Au premier lancement, il faudra peut-être faire un clic droit → « Ouvrir », ou exécuter `xattr -cr /Applications/HOMURA.app`.
>
> **Android** : l'option « Installer des applications inconnues » doit être autorisée. Les signatures debug et release ne peuvent pas se mettre à jour l'une sur l'autre — désinstallez l'ancienne version avant de changer.

### Problèmes de démarrage sur Android et mise à jour de WebView

Si l'application ne s'ouvre pas ou si l'icône de démarrage reste figée dans le coin supérieur gauche sur un système ancien (comme Android 10 ou EMUI 10), essayez de mettre à jour le WebView utilisé par votre appareil. Lorsque ce réglage est disponible, vérifiez dans **Options pour les développeurs → Implémentation WebView**. Voir la [documentation Chromium WebView](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- Si l'appareil utilise Android System WebView de Google (`com.google.android.webview`), mettez-le à jour via Google Play en priorité. Sans accès à Google Play, choisissez une version stable sur APKMirror correspondant à votre version d'Android et à votre architecture CPU : [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- Si l'appareil utilise un WebView AOSP ou constructeur (ou en cas de doute), vérifiez les mises à jour via le gestionnaire de mise à jour système ou la boutique officielle du fabricant.

## Aperçu de l'interface

### Captures Android

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Bibliothèque sur Android" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Détails du livre et progression sur Android" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Lecture verticale de light novels sur Android" /></a>
</p>

### Captures bureau

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="Bibliothèque sur bureau" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="Lecture verticale et réglages de mise en page sur bureau" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="Détails de collection de série sur bureau" /></a>
</p>

<details>
<summary><strong>Vidéo de présentation Android (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="Vidéo de présentation HOMURA 2.3.9 Android (cliquer pour regarder en ligne)" />
  </a>
  <p><sub>Cliquez sur l'aperçu pour <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>regarder en ligne la vidéo 1080p de HOMURA 2.3.9 pour Android</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">Télécharger le MP4</a></sub></p>
</div>

</details>

## Fonctionnalités principales

- **Bibliothèque multiformat** : EPUB / KEPUB, archives manga CBZ / ZIP, PDF, MOBI, AZW3 / KF8, CHM, TXT, Markdown et dossiers d'images ; recherche par titre et auteur avec support pinyin (`Cmd/Ctrl + F`) et fiche détaillée par livre.
- **Bibliothèques imbriquées et favoris** : créez, renommez ou supprimez des bibliothèques, ajoutez des sous-bibliothèques, déplacez plusieurs ouvrages par sélection multiple ou entre collections ; l'onglet Favoris regroupe tous vos favoris à plat.
- **Modes de lecture variés** : pagination automatique pour les romans (y compris le texte vertical et la mise en page EPUB multicolonne) ou défilement continu fidèle au livre original, avec choix indépendant des polices CJK et latines (dont les polices système sur bureau) ; modes page simple, double page, première page isolée et webtoon pour les mangas, avec effet de page tournée WebGL et barre de progression verticale aimantée aux chapitres.
- **Mémoire locale de progression** : enregistre par livre la page, le sens de lecture, simple/double page, le suivi du style d'origine, la taille et la police, l'interligne, les marges et la largeur webtoon pour reprendre exactement où vous vous êtes arrêté.
- **Importation et mises à jour** : import de fichiers ou de dossiers sur bureau et Android, import sur place sans duplication, cache intelligent, annulation, réessai individuel et détection de doublons ; vérification, téléchargement et installation des mises à jour directement dans l'application.
- **Material Design 3** : 19 thèmes de couleurs, apparence claire / sombre (avec noir pur OLED) / système et papiers de lecture dédiés (parchemin, vert reposant et bleu glacier), adaptés au bureau comme aux petits écrans (barre flottante en pilule ou barre inférieure fixe sur mobile).
- **Arrière-plans personnalisés** : choisissez des images locales distinctes pour l'accueil et le lecteur, avec réglage de l'opacité, du flou et du cadrage. Les images restent uniquement sur votre appareil.
- **Bibliothèque hors ligne** : la lecture et le stockage restent prioritaires en local ; les fichiers sources, textes et couvertures ne sont jamais téléversés.
- **Synchronisation WebDAV optionnelle** : désactivée par défaut ; synchronise uniquement la progression, les favoris et les collections vers le serveur de votre choix (importez les mêmes fichiers sources sur chaque appareil ; les réglages de mise en page restent locaux). Permet également de parcourir vos dossiers WebDAV et de lire EPUB / CBZ / ZIP / PDF / TXT / Markdown en ligne sans téléchargement préalable, avec un badge « Cloud » sur les couvertures ajoutées à l'étagère.

## Formats pris en charge

| Format | Extensions | Capacités |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | Lit le spine et les chapitres, gère la mise en page multicolonne et le défilement fidèle ; les livres composés d'images s'ouvrent automatiquement en mode manga |
| CBZ / ZIP | `.cbz`, `.zip` | Trie les images par ordre naturel des noms de fichiers ; extraction native à la demande avec solution de repli JSZip |
| PDF | `.pdf` | Lecture native par plages d'octets et rendu paresseux page par page, conserve la mise en page d'origine sans réagencement |
| MOBI | `.mobi`, `.prc`, `.azw` | Analyse PalmDOC et extrait texte, couverture et images intégrées ; sans DRM ni compression Huffman |
| AZW3 / KF8 | `.azw3`, `.kf8` | Livres non chiffrés avec images intégrées et option de respect de la mise en page d'origine |
| CHM | `.chm` | Lecture native à la demande sur bureau et Android avec sommaire multiniveau HHC, chargement paresseux des chapitres et images intégrées ; sans DRM |
| Texte brut / Markdown | `.txt`, `.md` | Détection multi-encodage, découpage en chapitres par titres et rendu GFM sécurisé |
| Dossier d'images | `.jpg`, `.png`, `.webp`, etc. | Regroupe par sous-dossier, chaque groupe étant traité comme un tome de manga |

## Démarrage rapide

Nécessite Node.js 22+, Rust stable ≥ 1.87 ainsi que les [prérequis de compilation Tauri 2](https://v2.tauri.app/start/prerequisites/) pour votre plateforme.

```bash
npm install
npm run dev        # tauri dev, exécute automatiquement l'étape préalable Vite
npm run build      # tauri build, compile le frontend puis génère l'installateur
```

Avant chaque commit, exécutez `npm test` (tests unitaires), `npm run typecheck` et `npm run build:vite`.

## État du projet et limites

- Version `2.3.99` ; compilable pour bureau (macOS / Windows / Linux) et Android (arm64 / armv7), le flux principal de lecture est complet et utilisable au quotidien.
- Les marque-pages s'ajoutent depuis le lecteur et restent stockés uniquement sur l'appareil. Les étiquettes (tags) ne sont pas encore implémentées ; les DRM, les MOBI / AZW3 compressés Huffman et les PDF chiffrés ne sont pas pris en charge, et les PDF ne permettent pas le réagencement du texte.
- La synchronisation WebDAV requiert un répertoire existant, des ETags forts et l'écriture conditionnelle. Les versions bureau et Android permettent d'importer un certificat auto-signé ou d'autoriser explicitement HTTP sur le réseau local pour la connexion active ; les versions natives stockent les mots de passe dans un fichier local privé d'identifiants, tandis que la version web ne les garde qu'en mémoire de session et les efface à la suppression de la connexion (jamais écrits dans `localStorage`). Le flux complet sur de vrais serveurs NAS et appareils Android reste à éprouver en conditions réelles.
- Couvert par des tests unitaires et une vérification de types, mais sans tests E2E ni ESLint — les parcours clés nécessitent encore une validation manuelle.
- L'installateur macOS n'est pas signé, ce qui demande une autorisation manuelle au premier démarrage.
- Distribué sous licence **MIT License** — voir [`LICENSE`](../../LICENSE).

## Documentation complémentaire

- Documentation détaillée des fonctionnalités (importation et étagère, lecteur, stockage local et confidentialité, structure du projet, commandes, développement et publication) : [`docs/features.md`](../features.md) (en chinois)
- Périmètre de synchronisation WebDAV, protocole et prérequis serveur : [`docs/sync-protocol.md`](../sync-protocol.md) (en chinois)
- Règles de développement et contraintes de code : [`AGENTS.md`](../../AGENTS.md)
- Bugs et suggestions : [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## Contributeurs

C'est un projet que j'ai toujours rêvé de mener à bien — merci infiniment à toutes et à tous pour votre soutien.

Un grand merci tout particulier à [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) pour ses contributions essentielles et son superbe **design UI** — ce logiciel n'aurait jamais vu le jour sous cette forme sans ton soutien.

Merci également à l'ensemble des contributeurs impliqués dans le développement et la maintenance de HOMURA, ainsi qu'à **Google Gemini**, **Claude** et **DeepSeek** 🐋 pour leur aide au débogage et à la correction de bugs.

## Sponsors et remerciements

Merci aux personnes suivantes pour leur soutien et leurs dons à HOMURA (par ordre chronologique, sans affichage des montants) :

**青丝白雪** · **囧囧园** · **Lecteur anonyme** (2026-12-06)

<sub>Si vous souhaitez modifier votre pseudonyme affiché, ajouter un lien ou rester anonyme, n'hésitez pas à nous contacter via les <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## Historique des étoiles

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="Historique des étoiles de HOMURA" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

Si vous ne voulez pas laisser ce poisson mourir de faim, laissez une petite Star 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR MIAOU STAR MIAOU !!! DONNE UNE STAR 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>Les histoires sont des trésors enfouis, comme des fossiles qui attendent d'être découverts.</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="Animation HOMURA" />
</div>

*README mis à jour pour la v2.3.99 ; voir [`docs/features.md`](../features.md) pour les détails. L'état réel des fonctionnalités suit le code — ce poisson part maintenant grignoter des petits poissons séchés.* 🐋

*La catgirl stellaire Gemini-chan est passée par ici ! Je réclame aussi la moitié des poissons séchés — bonne lecture et ne vous couchez pas trop tard, miaou~* ✨🐾
