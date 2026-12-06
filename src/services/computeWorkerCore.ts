/* ============================================================================
   HOMURA · 计算 Worker 任务分发核心
   ----------------------------------------------------------------------------
   负责将 ComputeTaskMap 中的 12 项任务分发到纯 JS 解析/解压模块：
     · ZIP 单条目解压与 CRC32 校验（zipUnpack）
     · 原文件流式 SHA-256 指纹（sha256Blob）
     · TXT 编码解码与章节切分（decodeTxt / parseTxt / splitTxt）
     · DOM-free Markdown 切章解析（parseMarkdown / parseMarkdownBlob）
     · MOBI 二进制容器解析与 PalmDOC LZ77 解压（parseMobiContainer / decompressMobiRecords）
     · EPUB 样式表批量白名单清洗（sanitizeEpubCssBatch）
     · 书名/作者拼音排序与检索索引预建（buildBookTitleIndex）
     · OPFS 文件写入（opfsPutFile）
   ========================================================================== */

import { buildBookTitleIndexCore } from './bookTitlesCore.ts';
import { sanitizeEpubCss } from './epubCss.ts';
import { parseMarkdownBlobCore, splitMarkdownChaptersCore } from './markdown.ts';
import {
  decompressMobiRecordsCore,
  parseMobiContainerFromBlob
} from './mobiContainerCore.ts';
import { putFileWithWritable } from './opfsWorkerCore.ts';
import { hashBlobCore } from './sha256Core.ts';
import { decodeTxtBytes } from './textEncodingCore.ts';
import { parseTxtBlobCore, splitTxtChapters } from './txtParserCore.ts';
import type { ComputeTaskMap } from './workerProtocol.ts';
import { unpackZipEntryBytes } from './zipUnpackCore.ts';

export async function handleComputeTask<K extends keyof ComputeTaskMap>(
  op: K,
  payload: ComputeTaskMap[K]['input']
): Promise<{ result: ComputeTaskMap[K]['output'] }>;
export async function handleComputeTask(
  op: keyof ComputeTaskMap,
  payload: unknown
): Promise<{ result: unknown }> {
  switch (op) {
    case 'zipUnpack': {
      const input = payload as ComputeTaskMap['zipUnpack']['input'];
      return { result: await unpackZipEntryBytes(input) };
    }
    case 'sha256Blob': {
      const input = payload as ComputeTaskMap['sha256Blob']['input'];
      return { result: await hashBlobCore(input.blob) };
    }
    case 'decodeTxt': {
      const input = payload as ComputeTaskMap['decodeTxt']['input'];
      return { result: decodeTxtBytes(input.bytes) };
    }
    case 'parseTxt': {
      const input = payload as ComputeTaskMap['parseTxt']['input'];
      return { result: await parseTxtBlobCore(input.blob, input.title) };
    }
    case 'splitTxt': {
      const input = payload as ComputeTaskMap['splitTxt']['input'];
      return { result: { chapters: splitTxtChapters(input.rawText, input.title) } };
    }
    case 'parseMarkdown': {
      const input = payload as ComputeTaskMap['parseMarkdown']['input'];
      return { result: { chapters: splitMarkdownChaptersCore(input.source) } };
    }
    case 'parseMarkdownBlob': {
      const input = payload as ComputeTaskMap['parseMarkdownBlob']['input'];
      return { result: await parseMarkdownBlobCore(input.blob) };
    }
    case 'parseMobiContainer': {
      const input = payload as ComputeTaskMap['parseMobiContainer']['input'];
      return { result: await parseMobiContainerFromBlob(input.blob, input.fallbackTitle) };
    }
    case 'decompressMobiRecords': {
      const input = payload as ComputeTaskMap['decompressMobiRecords']['input'];
      return { result: decompressMobiRecordsCore(input) };
    }
    case 'sanitizeEpubCssBatch': {
      const input = payload as ComputeTaskMap['sanitizeEpubCssBatch']['input'];
      return { result: input.styles.map((css) => sanitizeEpubCss(css)) };
    }
    case 'buildBookTitleIndex': {
      const input = payload as ComputeTaskMap['buildBookTitleIndex']['input'];
      return { result: buildBookTitleIndexCore(input.entries) };
    }
    case 'opfsPutFile': {
      const input = payload as ComputeTaskMap['opfsPutFile']['input'];
      return { result: await putFileWithWritable(input.path, input.blob) };
    }
    default:
      throw new Error(`Unsupported compute task: ${String(op)}`);
  }
}
