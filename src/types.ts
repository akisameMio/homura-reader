// 全局领域类型定义：集中收纳 Book / Source / Page / ReaderConfig 等核心结构，
// 供 services、stores、composables、components 复用，避免散落各处的显式 any。

/** 书籍类型：漫画（图片流）或小说（文本流） */
export type BookType = 'manga' | 'novel';

/** 书籍来源格式 */
export type BookFormat = 'epub' | 'pdf' | 'mobi' | 'azw3' | 'chm' | 'txt' | 'markdown' | 'images' | 'cbz';

/** 阅读页：漫画为图片页，小说为分页后的文本片段，EPUB 为章节片段 */
export interface ReaderPage {
  type?: 'image' | 'text' | 'html' | string;
  title?: string;
  src?: string;
  url?: string;
  html?: string;
  htmlContent?: string;
  shadowHtml?: string;
  chapterIndex?: number;
  chapterTitle?: string;
  columnIndex?: number;
  anchorIds?: string[];
  index?: number;
  pageNumber?: number;
  itemRef?: unknown;
  imageWidth?: number;
  imageHeight?: number;
  [key: string]: unknown;
}

/** PDF 书签目录条目：page 为 1-based 页码，depth 从 0 开始 */
export interface PdfOutlineEntry {
  title: string;
  page: number | null;
  depth: number;
}

/** CHM 目录条目：chapterIndex 为 0-based 章节下标，depth 从 0 开始 */
export interface ChmOutlineEntry {
  title: string;
  depth: number;
  chapterIndex: number | null;
  fragment?: string;
}

/** EPUB 多级目录条目：chapterIndex 为 0-based 章节下标，depth 从 0 开始 */
export interface EpubOutlineEntry {
  title: string;
  depth: number;
  chapterIndex: number | null;
  sourcePath?: string;
  fragment?: string;
}

/** EPUB 漫画自带目录条目：pageIndex 为 0-based 页序（纯分组节点为 null），depth 从 0 开始 */
export interface BookTocEntry {
  title: string;
  pageIndex: number | null;
  depth: number;
}

/** PDF 页项：交给 PDF 渲染管道按页懒渲染 */
export interface PdfPageItem {
  render?: (options?: { priority?: 'high' | 'low' }) => Promise<unknown>;
  promoteRender?: () => void;
  signal?: AbortSignal;
  url?: string;
  imageWidth?: number;
  imageHeight?: number;
  [key: string]: unknown;
}

/** 一章（EPUB / 小说）或一个漫画页条目 */
export interface ChapterItem {
  sourcePath?: string;
  title?: string;
  html?: string;
  htmlContent?: string;
  shadowHtml?: string;
  stylePaths?: string[];
  inlineStyles?: string[];
  imagesResolved?: boolean;
  chmLazy?: boolean;
  sourceChapterIndex?: number;
  splitContinuation?: boolean;
  [key: string]: unknown;
}

export type BookMetadata = {
  id: string;
  title?: string;
  type?: BookType | string;
  format?: BookFormat | string | null;
  cover?: string | null;
  coverBlob?: Blob | null;
  customCoverBlob?: Blob | null;
  hasCover?: boolean;
  hasCustomCover?: boolean;
  author?: string;
  path?: string;
  name?: string;
  size?: number;
  pageCount?: number;
  remote?: boolean;
  remoteShelf?: boolean;
  offlineCached?: boolean;
  offlineSize?: number;
  restored?: boolean;
  collectionId?: string | null;
  favorite?: boolean;
  isFavorite?: boolean;
  addedAt?: number;
  updatedAt?: number;
  lastReadAt?: number;
};

/** 解析结果与阅读会话中的书籍内容。 */
export interface Book extends BookMetadata {
  pageItems?: PdfPageItem[] | null;
  outline?: PdfOutlineEntry[] | null;
  loadOutline?: ((signal?: AbortSignal) => Promise<PdfOutlineEntry[]>) | null;
  chmOutline?: ChmOutlineEntry[] | null;
  chmLoadChapters?: ((indices: number[]) => Promise<number[]>) | null;
  epubOutline?: EpubOutlineEntry[] | null;
  toc?: BookTocEntry[] | null;
  chapters?: ChapterItem[] | null;
  epubStyleSheets?: Record<string, string>;
  pdfDoc?: unknown;
  pdfRange?: unknown;
  remoteDispose?: (() => void) | null;
  sourceDispose?: (() => Promise<void> | void) | null;
  nativePath?: string;
  nativeReference?: string | null;
  nativeArchiveId?: string;
  nativeArchivePath?: string | null;
  nativeArchiveMode?: string | null;
  nativeArchive?: unknown;
  nativeArchiveStaged?: boolean;
  [key: string]: unknown;
}

/** 文件系统句柄（Structrual：浏览器 FileSystemFileHandle 的子集） */
export interface SourceFileHandle {
  getFile(): Promise<File>;
  queryPermission?(descriptor: { mode: string }): Promise<string>;
  requestPermission?(descriptor: { mode: string }): Promise<string>;
}

/** 有界随机读取源：WebDAV / 原生 AppData / 原位置引用 / 分块文件读取的统一抽象 */
export interface RangeSource {
  size: number;
  readonly closed?: boolean;
  read(start: number, end: number): Promise<Uint8Array>;
  readUncached?(start: number, end: number): Promise<Uint8Array>;
  close?(): Promise<void> | void;
}

/** 原文件来源：File / FileSystemFileHandle / OPFS / Blob / 原生路径 / 文件夹 / 云端引用 */
export interface BookSource {
  kind?: 'file' | 'folder' | 'webdav' | 'gdrive' | 'onedrive' | string;
  name?: string;
  size?: number;
  lastModified?: number;
  blob?: Blob;
  handle?: SourceFileHandle | null;
  entries?: BookSource[];
  nativePath?: string;
  nativeReference?: string;
  nativePageManifest?: unknown;
  pdfOutline?: PdfOutlineEntry[] | null;
  contentFingerprint?: string;
  managedStorageVersion?: 1;
  managedArchive?: unknown;
  opfsPath?: string;
  offlineNativePath?: string;
  offlineOpfsPath?: string;
  offlineSize?: number;
  offlineSavedAt?: number;
  preStaged?: boolean;
  [key: string]: unknown;
}

/** 已导入的书（book + 来源组合的持久化入参） */
export interface ImportEntry {
  book: Book;
  source: BookSource;
  [key: string]: unknown;
}

/** 书库（收藏夹） */
export interface Collection {
  id: string;
  name?: string;
  title?: string;
  bookIds: string[];
  parentId?: string;
  importFolderKey?: string;
  createdAt?: number;
  [key: string]: unknown;
}

/** 阅读排版配置 */
export interface ReaderLayoutConfig {
  direction?: 'horizontal' | 'vertical' | string;
  pagedDirection?: string;
  verticalText?: boolean;
  followBookLayout?: boolean;
  spread?: number | string;
  fontSize?: number | string;
  fontFamily?: string;
  latinFontFamily?: string;
  lineHeight?: number | string;
  pageMargin?: number | string;
  coverOffset?: boolean;
  imageEnhance?: string;
  [key: string]: unknown;
}

/** 阅读进度 */
export interface ReadingProgress {
  page?: number;
  index?: number;
  direction?: string;
  spread?: number;
  fontSize?: number;
  fontFamily?: string;
  latinFontFamily?: string;
  lineHeight?: number;
  pageMargin?: number;
  updatedAt?: number;
  readingDurationMs?: number;
  partialPagination?: boolean;
  [key: string]: unknown;
}

/** 应用更新：一条 Release */
export interface Release {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  assets?: Array<{ name: string; browser_download_url: string; size: number; [key: string]: unknown }>;
  [key: string]: unknown;
}
