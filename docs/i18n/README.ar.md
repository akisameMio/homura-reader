<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>قارئ محلي أولاً للمانجا والروايات الخفيفة</b></p>
  <p>
    <a href="README.ar.md">العربية</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ru.md">Русский</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="أحدث إصدار" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="الترخيص" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="المنصات المدعومة" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## حول المشروع

HOMURA هو قارئ يعمل بمبدأ **المحلي أولاً (Local-first)**: استورد المانجا والروايات الخفيفة وملفات PDF ومستندات CHM ومجلدات الصور وابدأ القراءة فوراً. تتم عمليات التحليل وتقسيم الصفحات والعرض بالكامل على جهازك، ولا يتم رفع محتوى كتبك أبداً إلى أي خادم. تُبنى نسخة سطح المكتب باستخدام Tauri 2، وتوفر الواجهة نفسها أيضاً إصداراً لنظام Android.

- الإصدار الحالي: **2.3.99**
- البنية التقنية: Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- المستودع: [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- التحميل: [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> هذه السمكة تحفظ كتبك على رفك المحلي؛ ومشاركة تقدّم القراءة بين أجهزتك تبقى خيارك وحدك. 🐋

## التحميل والتثبيت

حمّل حزمة التثبيت المناسبة لجهازك من [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases):

| المنصة | حزمة الإصدار |
| --- | --- |
| macOS | `.dmg`، نسخة Universal (Apple Silicon / Intel)، الحد الأدنى macOS 10.15 |
| Windows | `.msi` أو مثبّت NSIS `-setup.exe` |
| Linux | `.deb` و `.rpm` |
| Android | `.apk` لمعماريات arm64-v8a / armeabi-v7a، موقّعة بمفتاح إصدار release keystore |

> **macOS**: المثبّت غير موقّع ولا موثّق (notarized) بعد. عند التشغيل الأول قد تحتاج إلى النقر بزر الفأرة الأيمن ← «فتح»، أو تنفيذ الأمر `xattr -cr /Applications/HOMURA.app`.
>
> **Android**: يجب السماح بخيار «تثبيت التطبيقات غير المعروفة». لا يمكن الترقية المتبادلة بين توقيع debug وتوقيع release — أزل النسخة القديمة أولاً قبل التبديل.

### مشاكل التشغيل على Android وتحديث WebView

إذا تعذّر فتح التطبيق أو بقيت أيقونة التشغيل عالقة في الزاوية العلوية على الأجهزة التي تعمل بأنظمة قديمة مثل Android 10 أو EMUI 10، جرّب تحديث مكوّن WebView المستخدم حالياً في النظام. على الأجهزة التي توفر هذا الإعداد، راجع **خيارات المطوّر ← تنفيذ WebView**. طالع [وثائق Chromium WebView](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- إذا كان جهازك يستخدم Android System WebView من Google (`com.google.android.webview`)، فحدّثه عبر Google Play كخيار أول. وإذا تعذّر استخدام Google Play، اختر إصداراً مستقراً من APKMirror يطابق إصدار Android ومعمارية المعالج لديك: [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- إذا كان جهازك يستخدم WebView من AOSP أو من الشركة المصنّعة، أو لم تكن متأكداً من النوع المستخدم، فتحقق من التحديثات عبر محدّث النظام أو المتجر الرسمي للشركة المصنّعة.

## معاينة الواجهة

### لقطات Android

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="رف الكتب على Android" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="تفاصيل الكتاب وتقدّم القراءة على Android" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="القراءة العمودية للروايات الخفيفة على Android" /></a>
</p>

### لقطات سطح المكتب

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="رف الكتب على سطح المكتب" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="القراءة العمودية وإعدادات التنسيق على سطح المكتب" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="تفاصيل سلسلة الكتب على سطح المكتب" /></a>
</p>

<details>
<summary><strong>فيديو استعراض نسخة Android (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="فيديو استعراض HOMURA 2.3.9 لنظام Android (اضغط للمشاهدة عبر الإنترنت)" />
  </a>
  <p><sub>اضغط على الغلاف <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>لمشاهدة فيديو استعراض HOMURA 2.3.9 لنظام Android بدقة 1080p عبر الإنترنت</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">تحميل ملف MP4</a></sub></p>
</div>

</details>

## أبرز المزايا

- **رف كتب متعدد الصيغ**: يدعم EPUB / KEPUB، أرشيفات المانجا CBZ / ZIP، PDF، MOBI، AZW3 / KF8، CHM، TXT، Markdown ومجلدات الصور؛ مع البحث بالعنوان والمؤلف ودعم البينيين (`Cmd/Ctrl + F`) وصفحة تفاصيل لكل كتاب.
- **مكتبات متداخلة ومفضّلة**: أنشئ المكتبات وأعد تسميتها أو احذفها، وأضف مكتبات فرعية مع التحديد المتعدد والنقل بين المكتبات؛ بينما تعرض صفحة المفضّلة جميع كتبك المفضّلة في عرض مسطّح موحّد.
- **أوضاع قراءة متعددة**: تقسيم صفحات تلقائي للروايات (بما يشمل النص العمودي وتخطيط EPUB متعدد الأعمدة) أو تمرير مستمر يحافظ على تنسيق الكتاب الأصلي، مع اختيار مستقل لخطوط CJK والخطوط اللاتينية (بما في ذلك خطوط النظام على سطح المكتب)؛ وأوضاع صفحة مفردة ومزدوجة وغلاف منفرد وويبتون للمانجا، مع تقليب صفحات WebGL وشريط تقدّم عمودي يلتقط حدود الفصول.
- **ذاكرة محلية للتقدّم**: يحفظ لكل كتاب رقم الصفحة واتجاه القراءة والوضع المفرد/المزدوج وخيار اتباع تخطيط الكتاب وحجم الخط ونوعه وتباعد الأسطر والهوامش وحجم الويبتون للاستئناف التلقائي.
- **الاستيراد والتحديثات**: استيراد الملفات أو المجلدات على سطح المكتب وAndroid، مع الاستيراد في الموضع الأصلي دون نسخ مكرر، والتخزين المؤقت الذكي، وإمكانية الإلغاء وإعادة المحاولة لكل كتاب وتنبيهات الأسماء المكررة؛ بالإضافة إلى فحص التحديثات وتنزيلها وتثبيتها داخل التطبيق.
- **Material Design 3**: 19 سمة لونية، ومظهر نهاري / ليلي (مع أسود OLED نقي) / يتبع النظام، وأوضاع ورق مستقلة للقراءة (الرقّ والأخضر المريح للعين والأزرق الجليدي)، متكيّفة لسطح المكتب والشاشات الضيقة (شريط سفلي عائم على شكل كبسولة أو ثابت على الهاتف).
- **خلفيات مخصّصة**: اختر صوراً محلية منفصلة للصفحة الرئيسية وصفحة القراءة مع ضبط الشفافية والتمويه وتخطيط الصورة. تبقى الخلفيات محفوظة على جهازك فقط.
- **مكتبة دون إنترنت**: القراءة والتخزين محليان أولاً؛ لا يتم أبداً رفع الملفات الأصلية أو النصوص أو الأغلفة.
- **مزامنة WebDAV اختيارية**: معطّلة افتراضياً؛ تزامن فقط تقدّم القراءة والمفضّلة والمكتبات مع الخادم الذي تحدّده (تُستورد الملفات الأصلية محلياً على كل جهاز وتبقى إعدادات التنسيق محلية). كما تتيح تصفح مجلدات WebDAV وقراءة EPUB / CBZ / ZIP / PDF / TXT / Markdown مباشرة عبر الإنترنت دون تنزيل الملف كاملاً مسبقاً، مع إمكانية إضافتها إلى الرف بعلامة «سحابي».

## الصيغ المدعومة

| الصيغة | الامتدادات | القدرات |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | قراءة الـ spine ونصوص الفصول مع دعم التخطيط متعدد الأعمدة والتمرير بالنمط الأصلي؛ الكتب المصوّرة تُفتح تلقائياً كـ مانجا |
| CBZ / ZIP | `.cbz`, `.zip` | ترتيب الصور حسب الترتيب الطبيعي لأسماء الملفات؛ فك ضغط أصلي عند الطلب مع بديل JSZip |
| PDF | `.pdf` | قراءة أصلية مجزّأة وعرض كسول لكل صفحة مع الحفاظ على التخطيط الأصلي دون إعادة تدفق للنص |
| MOBI | `.mobi`, `.prc`, `.azw` | تحليل PalmDOC واستخراج النص والغلاف والصور المضمّنة؛ لا يدعم DRM أو ضغط Huffman |
| AZW3 / KF8 | `.azw3`, `.kf8` | الكتب غير المشفّرة مع الصور المضمّنة وخيار اتباع التنسيق الأصلي |
| CHM | `.chm` | قراءة أصلية عند الطلب على سطح المكتب وAndroid مع فهرس HHC متعدد المستويات وتحميل كسول للفصول والصور المضمّنة؛ لا يدعم DRM |
| نص عادي / Markdown | `.txt`, `.md` | دعم ترميزات متعددة وتقسيم الفصول حسب العناوين وعرض GFM آمن |
| مجلد صور | `.jpg`, `.png`, `.webp` وغيرها | التجميع حسب المجلدات الفرعية، حيث يُعامل كل مجلد كمجلد مانجا واحد |

## البدء السريع

يتطلب Node.js 22+ وRust stable ≥ 1.87 و[متطلبات بناء Tauri 2](https://v2.tauri.app/start/prerequisites/) لمنصتك.

```bash
npm install
npm run dev        # tauri dev، يشغّل خطوة Vite المسبقة تلقائياً
npm run build      # tauri build، يبني الواجهة الأمامية ثم يحزم المثبّت
```

قبل تنفيذ أي commit، يُنصح بتشغيل `npm test` (اختبارات الوحدة)، و`npm run typecheck`، و`npm run build:vite`.

## حالة المشروع والقيود

- الإصدار `2.3.99`؛ قابل للبناء على سطح المكتب (macOS / Windows / Linux) وAndroid (arm64 / armv7)، ومسار القراءة الأساسي مكتمل وجاهز للاستخدام.
- يمكن إضافة الإشارات المرجعية من داخل القارئ وتُحفظ محلياً فقط على هذا الجهاز. لم تُنفّذ الوسوم (Tags) بعد؛ ولا يدعم التطبيق ملفات DRM أو MOBI / AZW3 المضغوطة بـ Huffman أو ملفات PDF المشفّرة، كما لا يدعم PDF إعادة تدفق النص.
- تتطلب مزامنة WebDAV مجلداً موجوداً مسبقاً وETags قوية والكتابة الشرطية. يتيح إصدارا سطح المكتب وAndroid استيراد شهادة موقّعة ذاتياً أو السماح صراحةً بـ HTTP على الشبكة المحلية للاتصال الحالي؛ وتحفظ الإصدارات الأصلية كلمات المرور في ملف بيانات اعتماد محلي خاص، بينما تحتفظ بها نسخة الويب في ذاكرة الجلسة فقط وتمسحها عند إزالة الاتصال (ولا تُكتب أبداً في `localStorage`). لا يزال مسار المزامنة الكامل على خوادم NAS فعلية وأجهزة Android بحاجة إلى اختبار ميداني شامل.
- يحتوي المشروع على اختبارات وحدة وفحص أنواع، لكنه لا يضم بعد اختبارات E2E أو ESLint — لذا ما تزال التدفقات الأساسية تتطلب تحققاً يدوياً.
- مثبّت macOS غير موقّع، لذا يتطلب السماح اليدوي عند التشغيل الأول.
- مرخّص بموجب **MIT License** — راجع [`LICENSE`](../../LICENSE).

## مزيد من التوثيق

- تفاصيل المزايا (الاستيراد والرف، القارئ، التخزين المحلي والخصوصية، بنية المشروع، الأوامر، التطوير والإصدار): [`docs/features.md`](../features.md) (بالصينية)
- نطاق مزامنة WebDAV والبروتوكول ومتطلبات الخادم: [`docs/sync-protocol.md`](../sync-protocol.md) (بالصينية)
- إرشادات التطوير وقيود الشيفرة: [`AGENTS.md`](../../AGENTS.md)
- البلاغات والاقتراحات: [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## المساهمون

هذا مشروع طالما تمنيت إنجازه — شكراً جزيلاً لكم جميعاً على دعمكم.

شكر خاص إلى [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) على المساهمات الجوهرية و**تصميم واجهة المستخدم (UI)** الرائع — لم يكن لهذا البرنامج أن يرى النور بهذا الشكل لولا دعمك.

وشكراً أيضاً لجميع المساهمين في تطوير وصيانة HOMURA، وكذلك لكل من **Google Gemini** و**Claude** و**DeepSeek** 🐋 لمساعدتهم في تتبع المشكلات وإصلاح الأخطاء البرمجية.

## الرعاة والداعمون

نشكر الأصدقاء التاليين على دعمهم الكريم لـ HOMURA (مرتّبين زمنياً، دون عرض المبالغ):

**青丝白雪** · **囧囧园** · **قارئ مجهول** (2026-12-06)

<sub>إذا كنت ترغب في تحديث الاسم المعروض، أو إضافة رابط، أو البقاء مجهولاً، يرجى التواصل معنا عبر <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## تاريخ النجوم (Star History)

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="تاريخ نجوم HOMURA" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

إذا كنت لا تريد أن تبقى هذه السمكة جائعة، امنحنا نجمة (Star) 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>نجمة مياو نجمة مياو!!! أعطنا نجمة 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>القصص كنوز مدفونة في الأرض كالأحافير، تنتظر من يعثر عليها.</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="رسوم HOMURA المتحركة" />
</div>

*تم إعداد ملف README للإصدار v2.3.99؛ راجع [`docs/features.md`](../features.md) لمزيد من التفاصيل. حالة المزايا تتبع الشيفرة الفعلية — أما هذه السمكة فستذهب الآن لتناول السمك المجفف.* 🐋

*القطة النجمية Gemini-chan مرت من هنا أيضاً! سآخذ نصف السمك المجفف أنا الأخرى — قراءة ممتعة ولا تسهروا كثيراً، مياو~* ✨🐾
