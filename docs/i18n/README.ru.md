<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>Локальная читалка манги и ранобэ (local-first)</b></p>
  <p>
    <a href="README.ru.md">Русский</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="Последний релиз" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="Лицензия" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="Платформы" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## О проекте

HOMURA — это читалка с подходом **local-first**: импортируйте мангу, ранобэ, PDF, документы CHM и папки с изображениями и сразу приступайте к чтению. Разбор, разбивка на страницы и рендеринг выполняются полностью на вашем устройстве — содержимое книг никуда не загружается. Настольная версия собирается на базе Tauri 2, а тот же фронтенд используется и для сборки под Android.

- Текущая версия: **2.3.98**
- Стек технологий: Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- Репозиторий: [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- Загрузка: [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> Эта рыбка хранит ваши книги на локальной полке; синхронизировать ли прогресс чтения между устройствами — решать только вам. 🐋

## Загрузка и установка

Скачайте подходящий установщик в [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases):

| Платформа | Пакет |
| --- | --- |
| macOS | `.dmg`, Universal (Apple Silicon / Intel), минимум 10.15 |
| Windows | `.msi` или установщик NSIS `-setup.exe` |
| Linux | `.deb` и `.rpm` |
| Android | `.apk`, arm64-v8a / armeabi-v7a, подписан release keystore |

> **macOS**: установщик пока не подписан и не прошёл нотаризацию. При первом запуске может потребоваться нажать правой кнопкой → «Открыть» или выполнить `xattr -cr /Applications/HOMURA.app`.
>
> **Android**: необходимо разрешить «Установку из неизвестных источников». Сборки с подписями debug и release не обновляются поверх друг друга — удалите старую версию перед переключением.

### Проблемы при запуске на Android и обновление WebView

Если приложение не открывается или значок запуска зависает в левом верхнем углу на устройствах со старыми системами (например, Android 10 или EMUI 10), попробуйте обновить системный WebView. На устройствах с такой настройкой проверьте **Для разработчиков → Реализация WebView**. Подробнее см. в [документации Chromium WebView](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- Если на устройстве используется Google Android System WebView (`com.google.android.webview`), по возможности обновите его через Google Play. Если Google Play недоступен, выберите стабильную сборку на APKMirror, соответствующую вашей версии Android и архитектуре CPU: [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- Если используется AOSP или фирменный WebView производителя (или вы не уверены, какой именно активен), проверьте обновления через системный апдейтер или официальный магазин приложений производителя.

## Обзор интерфейса

### Скриншоты Android

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Книжная полка на Android" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Карточка книги и прогресс чтения на Android" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Вертикальное чтение ранобэ на Android" /></a>
</p>

### Скриншоты для ПК

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="Книжная полка на ПК" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="Вертикальное чтение и настройки вёрстки на ПК" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="Карточка серии на ПК" /></a>
</p>

<details>
<summary><strong>Промо-видео версии для Android (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="Промо-видео HOMURA 2.3.9 для Android (нажмите для просмотра онлайн)" />
  </a>
  <p><sub>Нажмите на обложку, чтобы <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>посмотреть 1080p промо-видео HOMURA 2.3.9 для Android онлайн</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">Скачать MP4</a></sub></p>
</div>

</details>

## Основные возможности

- **Мультиформатная полка**: EPUB / KEPUB, архивы манги CBZ / ZIP, PDF, MOBI, AZW3 / KF8, CHM, TXT, Markdown и папки с изображениями; поиск по названию и автору с поддержкой пиньиня (`Cmd/Ctrl + F`) и страница с подробностями книги.
- **Вложенные библиотеки и избранное**: создание, переименование и удаление библиотек, поддержка подбиблиотек, множественный выбор и перенос между коллекциями; отдельная вкладка «Избранное» отображает все отмеченные книги единым списком.
- **Разнообразные режимы чтения**: автоматическая пагинация для книг (включая вертикальный текст и многоколоночную вёрстку EPUB) и непрерывная прокрутка с сохранением оригинальных стилей, раздельный выбор шрифтов для CJK и латиницы (включая системные шрифты на ПК); для манги — одностраничный, двухстраничный, одиночная обложка и режим вебтуна, а также WebGL-перелистывание и вертикальная полоса прогресса с привязкой к главам.
- **Локальная память прогресса**: для каждой книги сохраняются страница, направление, режим одной/двух страниц, следование оригинальной вёрстке, размер и начертание шрифта, межстрочный интервал, поля и масштаб вебтуна — при повторном открытии чтение автоматически продолжается с того же места.
- **Импорт и обновления**: импорт файлов и папок на ПК и Android, добавление на месте (без дублирования), умное кэширование, отмена, повтор при ошибках и предупреждение о совпадении имён; встроенная проверка, загрузка и установка обновлений.
- **Material Design 3**: 19 цветовых тем, светлая / тёмная (включая чистый чёрный OLED) / системная темы и отдельные режимы бумаги для чтения (пергамент, спокойный зелёный и ледниковый синий), адаптация под широкие и узкие экраны (плавающая капсула или фиксированная нижняя панель на смартфоне).
- **Пользовательские фоны**: выбирайте отдельные локальные изображения для главного экрана и читалки, настраивайте видимость, размытие и расположение. Изображения хранятся только на вашем устройстве.
- **Офлайн-библиотека**: чтение и хранение ориентированы на локальное устройство; исходные файлы, тексты и обложки никуда не загружаются.
- **Опциональная синхронизация WebDAV**: по умолчанию отключена; синхронизирует только прогресс, избранное и структуру коллекций с указанным вами сервером (исходные файлы импортируются локально на каждом устройстве, настройки вёрстки остаются локальными). Также можно просматривать каталоги WebDAV и читать EPUB / CBZ / ZIP / PDF / TXT / Markdown онлайн без предварительной загрузки исходника, добавляя удалённые книги на полку с пометкой «Облако».

## Поддерживаемые форматы

| Формат | Расширения | Возможности |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | Чтение spine и текста глав, многоколоночная вёрстка и прокрутка в оригинальном стиле; книги из изображений автоматически открываются как манга |
| CBZ / ZIP | `.cbz`, `.zip` | Естественная сортировка изображений по имени файла; нативная распаковка по требованию с откатом на JSZip |
| PDF | `.pdf` | Нативное побайтовое чтение и ленивый постраничный рендеринг с сохранением оригинальной вёрстки (без перевёрстки текста) |
| MOBI | `.mobi`, `.prc`, `.azw` | Разбор PalmDOC, извлечение текста, обложки и встроенных изображений; без DRM и сжатия Хаффмана |
| AZW3 / KF8 | `.azw3`, `.kf8` | Незашифрованные книги со встроенными изображениями и опцией следования оригинальной вёрстке |
| CHM | `.chm` | Нативное чтение по требованию на ПК и Android с многоуровневым оглавлением HHC, ленивой загрузкой глав и встроенными изображениями; без DRM |
| Текст / Markdown | `.txt`, `.md` | Поддержка разных кодировок, разбивка на главы по заголовкам, безопасный рендеринг GFM |
| Папка с изображениями | `.jpg`, `.png`, `.webp` и др. | Группировка по подпапкам, каждая группа обрабатывается как отдельный том манги |

## Быстрый старт

Требуются Node.js 22+, Rust stable ≥ 1.87 и [зависимости сборки Tauri 2](https://v2.tauri.app/start/prerequisites/) для вашей платформы.

```bash
npm install
npm run dev        # tauri dev, автоматически запускает предварительный шаг Vite
npm run build      # tauri build, собирает фронтенд и упаковывает установщик
```

Перед коммитом рекомендуется запускать `npm test` (модульные тесты), `npm run typecheck` и `npm run build:vite`.

## Статус проекта и ограничения

- Версия `2.3.98`; собирается для ПК (macOS / Windows / Linux) и Android (arm64 / armv7), основной цикл чтения полностью готов к работе.
- Закладки добавляются прямо из читалки и хранятся только локально на устройстве. Теги пока не реализованы; DRM, MOBI / AZW3 со сжатием Хаффмана и зашифрованные PDF не поддерживаются, PDF не перевёрстывается.
- Для синхронизации WebDAV требуются существующий каталог, строгие ETag и условная запись. На ПК и Android можно импортировать самоподписанный сертификат или явно разрешить локальный HTTP для текущего подключения; нативные сборки хранят пароли в приватном локальном файле учётных данных, а веб-сборка — только в памяти сессии и очищает их при удалении подключения (никогда не записываются в `localStorage`). Полный цикл синхронизации на реальных NAS и устройствах Android ещё требует полевого тестирования.
- Есть модульные тесты и проверка типов, но пока нет E2E и ESLint — ключевые сценарии по-прежнему требуют ручной проверки.
- Установщик для macOS не подписан, поэтому при первом запуске нужно ручное подтверждение.
- Распространяется под лицензией **MIT License** — см. [`LICENSE`](../../LICENSE).

## Дополнительная документация

- Подробное описание возможностей (импорт и полка, читалка, локальное хранение и приватность, структура проекта, команды, разработка и релизы): [`docs/features.md`](../features.md) (на китайском)
- Область синхронизации WebDAV, протокол и требования к серверу: [`docs/sync-protocol.md`](../sync-protocol.md) (на китайском)
- Правила разработки и ограничения кода: [`AGENTS.md`](../../AGENTS.md)
- Ошибки и предложения: [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## Участники

Это проект, который мне всегда хотелось довести до конца — спасибо всем за поддержку.

Особая благодарность [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) за ключевой вклад и великолепный **UI-дизайн** — без вашей поддержки это приложение не обрело бы свой облик.

Также благодарим всех участников разработки и сопровождения HOMURA, а также **Google Gemini**, **Claude** и **DeepSeek** 🐋 за помощь в диагностике и исправлении ошибок.

## Спонсоры и благодарности

Благодарим следующих друзей за финансовую поддержку HOMURA (в хронологическом порядке, без указания сумм):

**青丝白雪** · **囧囧园** · **Анонимный читатель** (2026-12-06)

<sub>Если вы хотите обновить отображаемое имя, добавить ссылку или остаться анонимным, свяжитесь с нами через <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## История звёзд

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="История звёзд HOMURA" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

Если не хотите оставить эту рыбку голодной, поставьте Star 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR МЯУ STAR МЯУ!!! ПОСТАВЬ ЗВЁЗДОЧКУ 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>Истории — как окаменелые сокровища в земле, ожидающие того, кто их найдёт.</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="Анимация HOMURA" />
</div>

*README актуализирован для v2.3.98; подробности см. в [`docs/features.md`](../features.md). Фактическое состояние функций определяется кодом — а эта рыбка пошла есть сушёных рыбок.* 🐋

*Звёздная неко-девочка Gemini-чан тоже здесь побывала! Половину сушёных рыбок забираю себе — приятного чтения и не засиживайтесь допоздна, мяу~* ✨🐾
