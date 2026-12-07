/* ============================================================================
   HOMURA · Web Worker RPC 协议与错误模型
   ----------------------------------------------------------------------------
   定义主线程与计算 / 缩略图 Worker 之间共享的任务入参、出参、消息信封及错误
   序列化工具。保持纯 TypeScript 类型与轻量工具函数，不引入 DOM 或 Worker
   运行时副作用。
   ========================================================================== */

import type { MarkdownChapterDraft } from './markdown.ts';
import type { UnpackZipEntryInput, UnpackZipEntryResult } from './zipUnpackCore.ts';

export interface MobiWorkerContainer {
  title: string;
  rawText: string;
  compression: number;
  encoding: string;
  cdeType: string;
  writingMode: string;
  pageProgression: string;
  imageRecords: Array<{ recindex: number; start: number; end: number; mime: string }>;
  cover: { start: number; end: number; mime: string } | null;
  isKf8?: boolean;
  kf8Flows?: string[];
  kf8Parts?: string[];
}

export interface ComputeTaskMap {
  zipUnpack: {
    input: UnpackZipEntryInput;
    output: UnpackZipEntryResult;
  };
  sha256Blob: {
    input: { blob: Blob };
    output: string;
  };
  decodeTxt: {
    input: { bytes: Uint8Array };
    output: string;
  };
  parseTxt: {
    input: { blob: Blob; title: string };
    output: { chapters: Array<{ title: string; htmlContent: string }> };
  };
  splitTxt: {
    input: { rawText: string; title: string };
    output: { chapters: Array<{ title: string; htmlContent: string }> };
  };
  parseMarkdown: {
    input: { source: string };
    output: { chapters: MarkdownChapterDraft[] };
  };
  parseMarkdownBlob: {
    input: { blob: Blob };
    output: { chapters: MarkdownChapterDraft[] };
  };
  parseMobiContainer: {
    input: { blob: Blob; fallbackTitle: string };
    output: MobiWorkerContainer;
  };
  decompressMobiRecords: {
    input: {
      records: Uint8Array[];
      compression: number;
      recordSize: number;
      textLength: number;
      encoding: string;
      extraDataFlags?: number;
    };
    output: string;
  };
  sanitizeEpubCssBatch: {
    input: { styles: string[] };
    output: string[];
  };
  buildBookTitleIndex: {
    input: { entries: Array<{ title: string; author: string }> };
    output: {
      sortKeys: Array<{ title: string; phonetic: string; group: number }>;
      searchKeys: Array<{ title: string; author: string; pinyinFull: string; pinyinInitials: string }>;
    };
  };
  opfsPutFile: {
    input: { path: string; blob: Blob };
    output: string;
  };
}

export interface ThumbTaskInput {
  blob: Blob;
  maxEdge: number;
}

export interface ThumbTaskOutput {
  changed: boolean;
  blob: Blob | null;
}

export interface ImageEncodeInput {
  bitmap: ImageBitmap;
  mimeType: string;
  quality: number;
}

export type ImageEncodeOutput = Blob;

export interface WorkerRequest<K extends keyof ComputeTaskMap = keyof ComputeTaskMap> {
  id: number;
  op: K;
  payload: ComputeTaskMap[K]['input'];
}

export type ThumbWorkerRequest =
  | { id: number; op?: 'coverThumb'; payload: ThumbTaskInput }
  | { id: number; op: 'encodeBitmap'; payload: ImageEncodeInput };

export interface WorkerSerializedError {
  name: string;
  message: string;
  code?: string;
}

export type WorkerResponse<T = unknown> =
  | { id: number; ok: true; result: T }
  | { id: number; ok: false; error: WorkerSerializedError };

// 任务执行本身抛出的业务/解析错误；保留原始 name 与 code，便于上层按安全限制或格式错误分流。
export class WorkerTaskError extends Error {
  code?: string;

  constructor(message: string, name = 'WorkerTaskError', code?: string) {
    super(message);
    this.name = name || 'Error';
    if (code !== undefined) this.code = code;
  }
}

// Worker 基础设施故障（构造失败、崩溃、消息反序列化损坏），允许上层安全回退主线程。
export class WorkerInfraError extends Error {
  constructor(message = 'Worker infrastructure error') {
    super(message);
    this.name = 'WorkerInfraError';
  }
}

export function serializeWorkerError(err: unknown): WorkerSerializedError {
  if (err instanceof Error) {
    const serialized: WorkerSerializedError = {
      name: err.name || 'Error',
      message: typeof err.message === 'string' ? err.message : ''
    };
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code) {
      serialized.code = code;
    }
    return serialized;
  }

  if (err && typeof err === 'object') {
    const record = err as { name?: unknown; message?: unknown; code?: unknown };
    const serialized: WorkerSerializedError = {
      name: typeof record.name === 'string' && record.name ? record.name : 'Error',
      message: typeof record.message === 'string' ? record.message : String(err)
    };
    if (typeof record.code === 'string' && record.code) {
      serialized.code = record.code;
    }
    return serialized;
  }

  return {
    name: 'Error',
    message: typeof err === 'string' ? err : String(err ?? 'Unknown worker error')
  };
}

export function deserializeWorkerError(err: WorkerSerializedError): WorkerTaskError {
  const name = typeof err?.name === 'string' && err.name ? err.name : 'Error';
  const message = typeof err?.message === 'string' ? err.message : String(err?.message ?? 'Worker task failed');
  const code = typeof err?.code === 'string' && err.code ? err.code : undefined;
  return new WorkerTaskError(message, name, code);
}
