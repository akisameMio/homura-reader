<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>Lector local-first de manga y novelas ligeras</b></p>
  <p>
    <a href="README.es.md">Español</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.pt.md">Português</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="Última versión" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="Licencia" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="Plataformas" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## Acerca del proyecto

HOMURA es un lector **local-first**: importa manga, novelas ligeras, archivos PDF, documentos CHM y carpetas de imágenes para leer al instante. El análisis, la paginación y el renderizado se realizan completamente en tu dispositivo — el contenido de tus libros nunca se sube a ningún servidor. La versión de escritorio está empaquetada con Tauri 2, y el mismo frontend también ofrece compilaciones para Android.

- Versión actual: **2.3.99**
- Stack técnico: Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- Repositorio: [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- Descargas: [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> Este pez deja tus libros en tu estantería local; compartir tu progreso de lectura entre dispositivos es decisión tuya. 🐋

## Descarga e instalación

Descarga el instalador correspondiente desde [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases):

| Plataforma | Paquete |
| --- | --- |
| macOS | `.dmg`, Universal (Apple Silicon / Intel), mínimo 10.15 |
| Windows | instalador NSIS `-setup.exe` |
| Linux | `.deb` y `.rpm` |
| Android | `.apk`, arm64-v8a / armeabi-v7a, firmado con keystore de release |

> **macOS**: el instalador aún no está firmado ni notarizado. Al abrirlo por primera vez puede que necesites hacer clic derecho → «Abrir», o ejecutar `xattr -cr /Applications/HOMURA.app`.
>
> **Android**: debes permitir «Instalar aplicaciones de orígenes desconocidos». Las firmas debug y release no pueden actualizarse entre sí; desinstala la versión anterior antes de cambiar.

### Problemas al iniciar en Android y actualización de WebView

Si la aplicación no abre o el icono de inicio se queda atascado en la esquina superior izquierda en dispositivos con sistemas antiguos como Android 10 o EMUI 10, intenta actualizar el WebView que utiliza tu dispositivo. En los dispositivos que incluyen esta opción, puedes comprobarlo en **Opciones para desarrolladores → Implementación de WebView**. Consulta la [documentación de WebView de Chromium](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- Si tu dispositivo utiliza Android System WebView de Google (`com.google.android.webview`), actualízalo preferiblemente desde Google Play. Si no puedes usar Google Play, elige una versión estable en APKMirror compatible con tu versión de Android y arquitectura de CPU: [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- Si tu dispositivo usa un WebView de AOSP o del fabricante, o no sabes cuál utiliza, busca actualizaciones mediante el actualizador del sistema o la tienda oficial de tu fabricante.

## Vista previa

### Capturas en Android

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Estantería en Android" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Detalles del libro y progreso de lectura en Android" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Lectura vertical de novelas ligeras en Android" /></a>
</p>

### Capturas en escritorio

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="Estantería en escritorio" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="Lectura vertical y ajustes de maquetación en escritorio" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="Detalle de colección en escritorio" /></a>
</p>

<details>
<summary><strong>Video de presentación para Android (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="Video promocional de HOMURA 2.3.9 para Android (haz clic para ver en línea)" />
  </a>
  <p><sub>Haz clic en la portada para <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>ver en línea el video de presentación 1080p de HOMURA 2.3.9 para Android</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">Descargar MP4</a></sub></p>
</div>

</details>

## Características principales

- **Estantería multiformato**: EPUB / KEPUB, archivos de manga CBZ / ZIP, PDF, MOBI, AZW3 / KF8, CHM, TXT, Markdown y carpetas de imágenes; incluye búsqueda por título y autor con soporte pinyin (`Cmd/Ctrl + F`) y página de detalles del libro.
- **Bibliotecas anidadas y favoritos**: crea, renombra o elimina bibliotecas, añade subbibliotecas, mueve libros por selección múltiple o entre colecciones; la vista de favoritos muestra todos tus favoritos en cuadrícula plana.
- **Múltiples modos de lectura**: novelas con paginación automática (incluyendo texto vertical y diseño EPUB multicolumna) o desplazamiento continuo respetando el estilo original del libro, con selección independiente de fuentes CJK y latinas (incluyendo fuentes del sistema en escritorio); manga en página simple, doble página, portada simple o webtoon, con efecto de paso de página WebGL y barra de progreso vertical con ajuste por capítulos; las páginas de manga abren la vista previa de imagen con doble clic en escritorio o pulsación larga en Android, mientras que las ilustraciones de novelas se previsualizan con un toque.
- **Memoria local de progreso**: guarda por libro la página, dirección de lectura, vista simple/doble, seguimiento del diseño original, tamaño y tipo de fuente, interlineado, márgenes y escala webtoon para retomar automáticamente donde lo dejaste.
- **Importación y actualizaciones**: importa archivos o carpetas en escritorio y Android, con importación en ubicación original (sin copiar), caché inteligente de almacenamiento, cancelación, reintento individual y aviso de duplicados; macOS y Windows admiten actualizaciones firmadas en segundo plano que se aplican al reiniciar (los usuarios antiguos de `.msi` en Windows deben instalar la versión NSIS una vez), mientras Linux y Android mantienen la descarga de instaladores.
- **Material Design 3**: 19 temas de color, modo claro / oscuro (con negro puro OLED) / según sistema y modos de papel dedicados (pergamino, verde para el descanso visual y azul glaciar), adaptado para escritorio y pantallas móviles (barra inferior flotante tipo píldora o acoplada).
- **Fondos personalizados** — Elige imágenes distintas para la pantalla de inicio y el lector. Puedes ajustar la opacidad, el desenfoque y la posición. Las imágenes solo se guardan en tu dispositivo.
- **Biblioteca sin conexión**: la lectura y el almacenamiento son locales; los archivos originales, el texto y las portadas nunca se suben.
- **Escucha (TTS / lectura en voz alta)**: los libros reajustables admiten voces sin conexión del sistema, modelos locales sin conexión en escritorio (Kokoro-82M INT8 / Qwen3-TTS 0.6B, con descarga y verificación bajo demanda, espejos configurables e importación de paquetes sin conexión), 14 proveedores de voz integrados (Google Translate, Microsoft Azure, Google Cloud, GPT-SoVITS, OpenAI, Gemini, MiniMax, Qwen, ElevenLabs, Fish Audio, Volcengine, Step, Xiaomi MiMo, DeepSeek) y HTTP personalizado, con perfiles de varios proveedores, paquetes dinámicos de voces de personajes (importación `.hvpack` y detección local con cambio de estilo/emoción), coherencia de entonación entre párrafos con detección de narración/diálogo, descarga y prueba de voces en línea, barra de progreso desplazable con precarga continua de varias oraciones, resaltado por oración con vista previa al pasar el cursor, paso de página/desplazamiento automático, menú contextual «Leer desde aquí», temporizador de apagado y reproducción en segundo plano (cápsula flotante arrastrable). Atajos: `Shift + Space` / `R` para reproducir o pausar, `[` / `]` para oración anterior o siguiente.
- **WebDAV, Google Drive y OneDrive opcionales**: la sincronización está desactivada por defecto; elige WebDAV, Google Drive (`appDataFolder` oculto) o OneDrive (carpeta de aplicación `approot` en cuentas personales) para sincronizar progreso, favoritos y colecciones, con exclusión mutua automática entre los tres proveedores (Google Drive sincroniza libros locales y de Google Drive; OneDrive sincroniza libros locales, de OneDrive y de Google Drive; los ajustes de diseño siguen siendo locales). En escritorio y Android también puedes explorar WebDAV, los 3 espacios de Google Drive (Mi unidad, Unidades compartidas, Compartidos conmigo) o los 2 espacios de OneDrive (Mis archivos, Compartidos conmigo; compatible con Client ID propio) con búsqueda remota y leer EPUB / CBZ / ZIP / PDF / TXT / Markdown / MOBI / AZW3 en línea sin descargar primero; los libros en la nube admiten descarga sin conexión con un clic y eliminación de copia local, agrupados automáticamente por subcarpetas.

## Formatos compatibles

| Formato | Extensiones | Capacidades |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | Lee el spine y los capítulos con maquetación multicolumna y desplazamiento con estilo original; los libros basados en imágenes se abren automáticamente como manga |
| CBZ / ZIP | `.cbz`, `.zip` | Ordena imágenes por nombre natural en páginas; extracción nativa bajo demanda con respaldo en JSZip |
| PDF | `.pdf` | Lectura nativa por rangos y renderizado diferido página a página; conserva el diseño original sin reflujo |
| MOBI | `.mobi`, `.prc`, `.azw` | Analiza PalmDOC y extrae texto, portada e imágenes incrustadas; sin soporte para DRM ni compresión Huffman |
| AZW3 / KF8 | `.azw3`, `.kf8` | Libros sin cifrar con imágenes incrustadas y opción para seguir la maquetación original |
| CHM | `.chm` | Lectura nativa bajo demanda en escritorio y Android con índice multinivel HHC, carga diferida de capítulos e imágenes incrustadas; sin DRM |
| Texto plano / Markdown | `.txt`, `.md` | Compatibilidad multicodificación, división de capítulos por encabezados y renderizado GFM seguro |
| Carpeta de imágenes | `.jpg`, `.png`, `.webp`, etc. | Agrupa por subcarpeta y trata cada grupo como un tomo de manga |

## Inicio rápido

Requiere Node.js 22+, Rust stable ≥ 1.87 y los [prerrequisitos de compilación de Tauri 2](https://v2.tauri.app/start/prerequisites/) para tu plataforma.

```bash
npm install
npm run dev        # tauri dev, ejecuta automáticamente el paso previo de Vite
npm run build      # tauri build, compila el frontend y genera el instalador
```

Antes de hacer commit, se recomienda ejecutar `npm test` (pruebas unitarias), `npm run typecheck` y `npm run build:vite`.

## Estado y limitaciones

- Versión `2.3.99`; compilable en escritorio (macOS / Windows / Linux) y Android (arm64 / armv7), con el flujo principal de lectura completo y funcional.
- Los marcadores se pueden añadir desde el lector y se guardan localmente en este dispositivo. Las etiquetas aún no están implementadas; no se admiten DRM, MOBI / AZW3 con compresión Huffman ni PDF cifrados, y los PDF no permiten reflujo de texto.
- La sincronización WebDAV requiere un directorio existente, ETags fuertes y escrituras condicionales. En escritorio y Android se puede importar un certificado autofirmado o permitir explícitamente HTTP local para la conexión actual; las compilaciones nativas guardan las contraseñas en un archivo privado de credenciales local, mientras que la versión web solo las conserva en la memoria de sesión y las borra al quitar la conexión (nunca se escriben en `localStorage`). El flujo completo de sincronización en servidores NAS reales y dispositivos Android aún no se ha verificado en entorno real.
- Cuenta con pruebas unitarias y comprobación de tipos, pero sin pruebas E2E ni ESLint — los flujos clave siguen requiriendo verificación manual.
- El instalador de macOS no está firmado, por lo que el primer inicio requiere aprobación manual.
- Publicado bajo **MIT License** — consulta [`LICENSE`](../../LICENSE).

## Más documentación

- Documentación detallada de funciones (importación y estantería, lector, almacenamiento local y privacidad, estructura del proyecto, comandos, desarrollo y publicación): [`docs/features.md`](../features.md) (en chino)
- Alcance de sincronización WebDAV, protocolo y requisitos del servidor: [`docs/sync-protocol.md`](../sync-protocol.md) (en chino)
- Guías de desarrollo y restricciones de código: [`AGENTS.md`](../../AGENTS.md)
- Errores y sugerencias: [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## Colaboradores

Este es un proyecto que siempre había querido hacer realidad — muchas gracias a todos por vuestro apoyo.

Agradecimiento especial a [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) por sus contribuciones fundamentales y su extraordinario **diseño de UI** — este software no habría podido tomar forma sin tu apoyo.

Gracias también a todos los colaboradores que han participado en el desarrollo y mantenimiento de HOMURA, así como a **Google Gemini**, **Claude** y **DeepSeek** 🐋 por su ayuda en la depuración y corrección de errores.

## Patrocinadores y apoyos

Gracias a las siguientes personas por apoyar y patrocinar HOMURA (ordenado cronológicamente, sin mostrar importes):

**青丝白雪** · **囧囧园** · **Lector anónimo** (2026-12-06)

<sub>Si deseas cambiar tu nombre, añadir un enlace o permanecer en el anonimato, contáctame a través de <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## Historial de estrellas

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="Historial de estrellas de HOMURA" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

Si no quieres que este pez pase hambre, deja una Star 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>¡STAR MIAU STAR MIAU! ¡DAME UNA STAR! 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>Las historias son tesoros enterrados, como fósiles esperando a ser descubiertos.</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="Animación de HOMURA" />
</div>

*README actualizado para v2.3.99; consulta [`docs/features.md`](../features.md) para más detalles. El estado de cada función sigue al código actual — este pez se va a comer pescadito seco.* 🐋

*¡La chica gato estelar Gemini-chan estuvo aquí! Me quedo con la mitad de ese pescadito seco — disfruta de tus lecturas y no te trasnoches, miau~* ✨🐾
