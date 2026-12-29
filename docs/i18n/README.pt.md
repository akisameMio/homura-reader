<div align="center">
  <img src="https://github.com/user-attachments/assets/818e7aba-f12a-49e1-8640-8852cb852b8b" width="120" alt="HOMURA" />
  <h1>HOMURA</h1>
  <p><b>Leitor local-first de mangás e light novels</b></p>
  <p>
    <a href="README.pt.md">Português</a> ·
    <a href="../../README.md">简体中文</a> ·
    <a href="README.en.md">English</a> ·
    <a href="README.ja.md">日本語</a> ·
    <a href="README.es.md">Español</a> ·
    <a href="README.fr.md">Français</a> ·
    <a href="README.ru.md">Русский</a> ·
    <a href="README.ar.md">العربية</a>
  </p>
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/latest">
      <img alt="Última versão" src="https://img.shields.io/github/v/release/Leon-Ning-san/HomuraReader">
    </a>
    <a href="../../LICENSE">
      <img alt="Licença" src="https://img.shields.io/github/license/Leon-Ning-san/HomuraReader">
    </a>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/releases">
      <img alt="Plataformas" src="https://img.shields.io/badge/platform-Android%20%7C%20Windows%20%7C%20macOS%20%7C%20Linux-555">
    </a>
  </p>
</div>

## Sobre o projeto

HOMURA é um leitor **local-first**: importe mangás, light novels, PDFs, documentos CHM e pastas de imagens para ler imediatamente. A análise, a paginação e a renderização acontecem totalmente no seu dispositivo — o conteúdo dos seus livros nunca é enviado para nenhum servidor. A versão para desktop é empacotada com Tauri 2, e o mesmo frontend também oferece compilações para Android.

- Versão atual: **2.3.98**
- Stack técnica: Vue 3 + Pinia + Vite 6 + Tauri 2 + TypeScript
- Repositório: [Leon-Ning-san/HomuraReader](https://github.com/Leon-Ning-san/HomuraReader)
- Downloads: [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases)

> Este peixe mantém os livros na sua estante local; compartilhar o progresso de leitura entre dispositivos fica a seu critério. 🐋

## Download e instalação

Baixe o instalador correspondente em [GitHub Releases](https://github.com/Leon-Ning-san/HomuraReader/releases):

| Plataforma | Pacote |
| --- | --- |
| macOS | `.dmg`, Universal (Apple Silicon / Intel), mínimo 10.15 |
| Windows | `.msi` ou instalador NSIS `-setup.exe` |
| Linux | `.deb` e `.rpm` |
| Android | `.apk`, arm64-v8a / armeabi-v7a, assinado com keystore de release |

> **macOS**: o instalador ainda não é assinado nem notarizado. Na primeira abertura, pode ser necessário clicar com o botão direito → «Abrir», ou executar `xattr -cr /Applications/HOMURA.app`.
>
> **Android**: é necessário permitir «Instalar apps desconhecidos». As assinaturas debug e release não podem ser atualizadas entre si — desinstale a versão anterior antes de alternar.

### Problemas na inicialização no Android e atualização do WebView

Se o aplicativo não abrir ou o ícone de inicialização ficar travado no canto superior esquerdo em dispositivos com sistemas mais antigos, como Android 10 ou EMUI 10, tente atualizar o WebView atualmente utilizado pelo sistema. Em dispositivos com essa opção disponível, verifique em **Opções do desenvolvedor → Implementação do WebView**. Consulte a [documentação do WebView do Chromium](https://chromium.googlesource.com/chromium/src/+/HEAD/android_webview/docs/webview-providers.md#the-currently-selected-webview-provider).

- Se o dispositivo utiliza o Android System WebView do Google (`com.google.android.webview`), atualize preferencialmente pela Google Play. Caso não tenha acesso à Google Play, escolha uma versão estável no APKMirror compatível com sua versão do Android e arquitetura de CPU: [https://www.apkmirror.com/apk/google-inc/android-system-webview/](https://www.apkmirror.com/apk/google-inc/android-system-webview/)
- Se o dispositivo usa um WebView AOSP ou da fabricante, ou se você não tiver certeza de qual está ativo, verifique atualizações pelo atualizador do sistema ou pela loja oficial da fabricante.

## Prévia da interface

### Capturas no Android

<p align="center">
  <a href="../../.github/assets/android-bookshelf.jpg"><img src="../../.github/assets/android-bookshelf.jpg" width="31%" alt="Estante no Android" /></a>
  <a href="../../.github/assets/android-book-detail.jpg"><img src="../../.github/assets/android-book-detail.jpg" width="31%" alt="Detalhes do livro e progresso de leitura no Android" /></a>
  <a href="../../.github/assets/android-vertical-reading.jpg"><img src="../../.github/assets/android-vertical-reading.jpg" width="31%" alt="Leitura vertical de light novels no Android" /></a>
</p>

### Capturas no desktop

<p align="center">
  <a href="../../.github/assets/desktop-bookshelf.jpg"><img src="../../.github/assets/desktop-bookshelf.jpg" width="31%" alt="Estante no desktop" /></a>
  <a href="../../.github/assets/desktop-reading-settings.jpg"><img src="../../.github/assets/desktop-reading-settings.jpg" width="31%" alt="Leitura vertical e ajustes de diagramação no desktop" /></a>
  <a href="../../.github/assets/desktop-series-detail.jpg"><img src="../../.github/assets/desktop-series-detail.jpg" width="31%" alt="Detalhes da coleção de séries no desktop" /></a>
</p>

<details>
<summary><strong>Vídeo de apresentação para Android (01:41)</strong></summary>

<div align="center">
  <a href="https://leon-ning-san.github.io/HomuraReader/">
    <img src="../../.github/assets/promo-mobile-v239-cover.jpg" width="760" alt="Vídeo promocional do HOMURA 2.3.9 para Android (clique para assistir online)" />
  </a>
  <p><sub>Clique na capa para <a href="https://leon-ning-san.github.io/HomuraReader/"><strong>assistir online ao vídeo de apresentação 1080p do HOMURA 2.3.9 para Android</strong></a> (01:41) · <a href="https://github.com/Leon-Ning-san/HomuraReader/releases/download/v2.3.9/HOMURA_2.3.9_Mobile_Promo.mp4">Baixar MP4</a></sub></p>
</div>

</details>

## Principais recursos

- **Estante multiformato**: EPUB / KEPUB, arquivos de mangá CBZ / ZIP, PDF, MOBI, AZW3 / KF8, CHM, TXT, Markdown e pastas de imagens; inclui busca por título e autor com suporte a pinyin (`Cmd/Ctrl + F`) e página de detalhes do livro.
- **Bibliotecas aninhadas e favoritos**: crie, renomeie ou exclua bibliotecas, adicione sub-bibliotecas, mova livros com seleção múltipla e transfira entre coleções; a página de favoritos exibe todos os seus favoritos em grade plana.
- **Múltiplos modos de leitura**: romances com paginação automática (incluindo texto vertical e layout EPUB multicoluna) ou rolagem contínua preservando o estilo original do livro, com seleção independente de fontes CJK e latinas (incluindo fontes do sistema no desktop); mangás em página simples, dupla, capa avulsa ou webtoon, com virada de página WebGL e barra de progresso vertical com encaixe por capítulos.
- **Memória local de progresso**: salva por livro a página, direção de leitura, modo simples/duplo, opção de seguir o layout original, tamanho e tipo de fonte, espaçamento entre linhas, margens e escala webtoon para retomar automaticamente.
- **Importação e atualizações**: importe arquivos ou pastas no desktop e no Android, com importação no local original (sem duplicar), cache inteligente de armazenamento, cancelamento, nova tentativa por livro e aviso de duplicatas; verifique, baixe e instale novas versões dentro do app.
- **Material Design 3**: 19 temas de cores, modo claro / escuro (incluindo preto puro OLED) / seguir o sistema e modos de papel dedicados (pergaminho, verde de conforto visual e azul geleira), adaptado para desktop e telas compactas (barra inferior flutuante em pílula ou fixa no celular).
- **Planos de fundo personalizados**: escolha imagens locais separadas para a tela inicial e para a página de leitura, ajustando opacidade, desfoque e enquadramento. As imagens permanecem apenas no seu dispositivo.
- **Biblioteca offline**: leitura e armazenamento priorizam o armazenamento local; arquivos originais, texto e capas nunca são enviados para a nuvem.
- **Sincronização WebDAV opcional**: desativada por padrão; sincroniza apenas progresso, favoritos e coleções com o servidor de sua escolha. Importe os mesmos arquivos em cada dispositivo para correspondência de metadados; os ajustes de diagramação permanecem locais. Também permite navegar por pastas WebDAV e ler EPUB / CBZ / ZIP / PDF / TXT / Markdown online sem baixar o arquivo completo antes, adicionando livros remotos à estante com o selo «Nuvem».

## Formatos compatíveis

| Formato | Extensões | Recursos |
| --- | --- | --- |
| EPUB / KEPUB | `.epub`, `.kepub.epub` | Lê o spine e os capítulos com suporte a layout multicoluna e rolagem no estilo original; livros baseados em imagens abrem automaticamente como mangá |
| CBZ / ZIP | `.cbz`, `.zip` | Ordena imagens por ordem natural do nome em páginas; extração nativa sob demanda com fallback para JSZip |
| PDF | `.pdf` | Leitura nativa por faixas e renderização sob demanda página a página; preserva o layout original sem refluxo |
| MOBI | `.mobi`, `.prc`, `.azw` | Analisa PalmDOC e extrai texto, capa e imagens incorporadas; sem suporte a DRM ou compressão Huffman |
| AZW3 / KF8 | `.azw3`, `.kf8` | Livros sem criptografia com imagens incorporadas e opção de seguir o layout original |
| CHM | `.chm` | Leitura nativa sob demanda no desktop e Android com sumário multinível HHC, carregamento sob demanda de capítulos e imagens incorporadas; sem DRM |
| Texto simples / Markdown | `.txt`, `.md` | Suporte a múltiplas codificações, divisão de capítulos por títulos e renderização GFM segura |
| Pasta de imagens | `.jpg`, `.png`, `.webp`, etc. | Agrupa por subpasta, tratando cada grupo como um volume de mangá |

## Início rápido

Requer Node.js 22+, Rust stable ≥ 1.87 e os [pré-requisitos de compilação do Tauri 2](https://v2.tauri.app/start/prerequisites/) para sua plataforma.

```bash
npm install
npm run dev        # tauri dev, executa automaticamente a etapa prévia do Vite
npm run build      # tauri build, compila o frontend e empacota o instalador
```

Antes de fazer commit, recomenda-se executar `npm test` (testes unitários), `npm run typecheck` e `npm run build:vite`.

## Status e limitações

- Versão `2.3.98`; compilável para desktop (macOS / Windows / Linux) e Android (arm64 / armv7), com o fluxo principal de leitura completo e funcional.
- Marcadores podem ser adicionados diretamente no leitor e ficam salvos apenas neste dispositivo. Etiquetas (tags) ainda não foram implementadas; DRM, MOBI / AZW3 com compressão Huffman e PDFs criptografados não são suportados, e PDFs não fazem refluxo de texto.
- A sincronização WebDAV exige um diretório existente, ETags fortes e gravações condicionais. No desktop e no Android é possível importar um certificado autoassinado ou permitir explicitamente HTTP na rede local para a conexão atual; as compilações nativas salvam senhas em um arquivo local privado de credenciais, enquanto a versão web mantém apenas em memória da sessão e limpa ao remover a conexão (nunca gravado em `localStorage`). O fluxo completo em servidores NAS reais e dispositivos Android ainda precisa de validação em campo.
- Possui testes unitários e verificação de tipos, mas ainda não conta com E2E nem ESLint — os fluxos críticos seguem exigindo regressão manual.
- O instalador de macOS não é assinado, exigindo autorização manual na primeira execução.
- Distribuído sob a **MIT License** — consulte [`LICENSE`](../../LICENSE).

## Mais documentação

- Documentação detalhada de recursos (importação e estante, leitor, armazenamento local e privacidade, estrutura do projeto, comandos, desenvolvimento e release): [`docs/features.md`](../features.md) (em chinês)
- Escopo da sincronização WebDAV, protocolo e requisitos de servidor: [`docs/sync-protocol.md`](../sync-protocol.md) (em chinês)
- Diretrizes de desenvolvimento e restrições de código: [`AGENTS.md`](../../AGENTS.md)
- Bugs e sugestões: [Issues](https://github.com/Leon-Ning-san/HomuraReader/issues)

## Colaboradores

Este é um projeto que sempre quis realizar — muito obrigado a todos pelo apoio.

Um agradecimento especial a [<img src="https://avatars.githubusercontent.com/u/233598522?v=4&amp;s=96" width="40" height="40" alt="" /> **Rin (@akisameMio)**](https://github.com/akisameMio) pelas contribuições centrais e pelo incrível **design de UI** — este software não teria tomado forma sem o seu apoio.

Obrigado também a todos os colaboradores envolvidos no desenvolvimento e manutenção do HOMURA, bem como ao **Google Gemini**, **Claude** e **DeepSeek** 🐋 pelo auxílio na depuração e correção de problemas.

## Apoiadores e patrocínios

Agradecemos às seguintes pessoas pelo apoio e incentivo ao HOMURA (em ordem cronológica, sem exibição de valores):

**青丝白雪** · **囧囧园** · **Leitor anônimo** (2026-12-06)

<sub>Caso queira atualizar seu nome de exibição, adicionar um link ou permanecer anônimo, entre em contato pelas <a href="https://github.com/Leon-Ning-san/HomuraReader/issues">Issues</a>.</sub>

## Histórico de estrelas

<a href="https://star-history.com/#Leon-Ning-san/HomuraReader&amp;Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=dark">
    <img alt="Histórico de estrelas do HOMURA" src="https://api.star-history.com/svg?repos=leon-ning-san/HomuraReader&amp;type=Date&amp;theme=light" width="800">
  </picture>
</a>

Se não quiser deixar este peixe com fome, deixe uma Star 🐋

---

<div align="center">
  <p>
    <a href="https://github.com/Leon-Ning-san/HomuraReader/stargazers">
      <sub>STAR MIAU STAR MIAU!!! DÁ UMA STAR 🐱🐱🐱</sub>
    </a>
  </p>
  <p>
    <em>Stories are found things, like fossils in the ground.</em><br>
    <sub>As histórias são tesouros enterrados, como fósseis à espera de serem descobertos.</sub><br>
    <sub>— Stephen William Hawking</sub>
  </p>
  <img src="https://github.com/user-attachments/assets/049e7a11-e0af-4a94-a77e-8f8c72cb50e7" width="120" alt="Animação do HOMURA" />
</div>

*README organizado para a v2.3.98; consulte [`docs/features.md`](../features.md) para mais detalhes. O status dos recursos segue o código atual — este peixe vai comer seus peixinhos secos agora.* 🐋

*A garota-gato estelar Gemini-chan passou por aqui! Também quero metade desses peixinhos secos — aproveite a leitura e não vá dormir tarde demais, miau~* ✨🐾
