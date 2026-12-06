/* ============================================================================
   HOMURA · TXT 纯逻辑切章核心
   ----------------------------------------------------------------------------
   不依赖 DOM 与原生桥接，供主线程回退与计算 Worker 共用：
   按行拆分超长段落、识别常见中英文章节标题并转义生成章节 HTML。
   ========================================================================== */

import { decodeTxtBytes } from './textEncodingCore.ts';
import { escapeHtml } from './utils.ts';

export const MAX_TXT_SINGLE_LINE_CHARS = 16_000;

const CHAPTER_REGEX = /^(第[0-9零一二三四五六七八九十百千万]+[章节卷回话]|Chapter\s*\d+|序[章言]?|楔子|终章|尾声)/i;

export interface ParsedTextChapter {
  title: string;
  htmlContent: string;
}

export function splitOversizedLine(line: string): string[] {
  if (line.length <= MAX_TXT_SINGLE_LINE_CHARS) return [line];
  const parts: string[] = [];
  let cursor = 0;
  while (cursor < line.length) {
    let end = Math.min(cursor + MAX_TXT_SINGLE_LINE_CHARS, line.length);
    if (end < line.length) {
      const slice = line.slice(cursor, end);
      const breakAt = Math.max(
        slice.lastIndexOf('。'),
        slice.lastIndexOf('！'),
        slice.lastIndexOf('？'),
        slice.lastIndexOf('. '),
        slice.lastIndexOf(' ')
      );
      if (breakAt > MAX_TXT_SINGLE_LINE_CHARS * 0.5) end = cursor + breakAt + 1;
    }
    const piece = line.slice(cursor, end).trim();
    if (piece) parts.push(piece);
    cursor = end;
  }
  return parts;
}

export function splitTxtChapters(rawText: string, title: string): ParsedTextChapter[] {
  const lines = rawText
    .split(/\r\n?|\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap(splitOversizedLine);
  const chapters: ParsedTextChapter[] = [];
  let currentChapTitle = '开始';
  let currentParagraphs: string[] = [];

  for (const line of lines) {
    if (line.length < 40 && CHAPTER_REGEX.test(line)) {
      if (currentParagraphs.length > 0) {
        chapters.push({
          title: currentChapTitle,
          htmlContent: currentParagraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
        });
        currentParagraphs = [];
      }
      currentChapTitle = line;
    } else {
      currentParagraphs.push(line);
      if (currentParagraphs.length >= 60) {
        chapters.push({
          title: currentChapTitle,
          htmlContent: currentParagraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
        });
        currentParagraphs = [];
      }
    }
  }
  if (currentParagraphs.length > 0) {
    chapters.push({
      title: currentChapTitle,
      htmlContent: currentParagraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('')
    });
  }
  if (chapters.length === 0) chapters.push({ title, htmlContent: '<p>（空文件）</p>' });
  return chapters;
}

export async function parseTxtBlobCore(
  blob: Blob,
  title: string
): Promise<{ chapters: ParsedTextChapter[] }> {
  const rawText = decodeTxtBytes(await blob.arrayBuffer());
  return { chapters: splitTxtChapters(rawText, title) };
}
