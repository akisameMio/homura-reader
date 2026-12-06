/* ============================================================================
   HOMURA · MOBI 二进制容器解析核心
   ----------------------------------------------------------------------------
   零 DOM、零原生桥接依赖，供计算 Worker 与主线程兜底共用：
     · PDB 记录表解析
     · MOBI 头 + EXTH 元数据解析
     · PalmDOC LZ77 解压与文本记录解码
     · 图片记录魔数识别与区间提取（不预分配图片 Blob）
   ========================================================================== */

import type { MobiWorkerContainer } from './workerProtocol.ts';

// 防止损坏的 MOBI 头声明超大 textLength 触发一次性分配数 GB 导致崩溃
export const MAX_MOBI_TEXT_BYTES = 128 * 1024 * 1024;
export const MAX_MOBI_IMAGE_SCAN_RECORDS = 20_000;

// 大文件继续走 JS 分块读取，避免 base64 与 IPC 先把内存吃掉；失败时始终有兜底。
export const NATIVE_MOBI_MAX_BYTES = 16 * 1024 * 1024;

export class MobiError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MobiError';
    this.code = code;
  }
}

/** 图片记录（PDB 记录区间 + 推算的 recindex） */
export interface MobiImageRecord {
  recindex: number;
  start: number;
  end: number;
  mime: string;
}

export interface ExthMeta {
  coverOffset?: number;
  cdeType?: string;
  writingMode?: string;
  pageProgression?: string;
  title?: string;
}

export interface ParsedMobiHeader {
  compression: number;
  textLength: number;
  textRecordCount: number;
  recordSize: number;
  encoding: string;
  firstImage: number;
  exth: ExthMeta;
  headerTitle: string;
}

export interface MobiBinaryRangeSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
}

export function readU16(buf: Uint8Array, offset: number): number {
  return buf[offset] * 256 + buf[offset + 1];
}

export function readU32(buf: Uint8Array, offset: number): number {
  return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

// ---- PalmDOC LZ77 解压：输出恰好 limit 字节，尾部记录附加数据直接忽略 ----

export function decompressPalmDoc(src: Uint8Array, limit: number): Uint8Array {
  const out = new Uint8Array(limit);
  let i = 0;
  let o = 0;
  const end = src.length;
  while (i < end && o < limit) {
    const c = src[i++];
    if (c >= 1 && c <= 8) {
      // 连续 c 个原文字节
      for (let k = 0; k < c && i < end && o < limit; k++) out[o++] = src[i++];
    } else if (c <= 0x7f) {
      // 单字节原文（含 0x00）
      out[o++] = c;
    } else if (c <= 0xbf) {
      // 两字节回溯：11 位距离 + 3 位长度
      if (i >= end) break;
      const c2 = src[i++];
      const packed = (c << 8) | c2;
      const distance = (packed >> 3) & 0x07ff;
      const length = (packed & 0x07) + 3;
      if (distance === 0 || distance > o) continue;
      for (let k = 0; k < length && o < limit; k++) {
        out[o] = out[o - distance];
        o++;
      }
    } else {
      // 0xC0-0xFF：空格 + 字符的快捷编码
      if (o < limit) out[o++] = 0x20;
      if (o < limit) out[o++] = c ^ 0x80;
    }
  }
  return out.subarray(0, o);
}

// ---- PDB 记录表 ----

export function readPdbRecords(buf: Uint8Array): number[] {
  if (buf.length < 78) throw new MobiError('BAD_FILE', 'MOBI 文件头不完整');
  const count = readU16(buf, 76);
  if (count <= 0) throw new MobiError('BAD_FILE', 'MOBI 文件记录表为空');
  if (78 + count * 8 > buf.length) throw new MobiError('BAD_FILE', 'MOBI 记录表超出文件范围');
  const starts = new Array<number>(count + 1);
  for (let i = 0; i < count; i++) starts[i] = readU32(buf, 78 + i * 8);
  starts[count] = buf.length;
  return starts;
}

// ---- 图片：按魔数判断 MIME，不信任扩展名 ----

export function imageMime(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return 'image/gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  return null;
}

export function imageRecordAt(
  buf: Uint8Array,
  starts: number[],
  recordIndex: number
): { start: number; end: number; mime: string } | null {
  if (recordIndex < 0 || recordIndex + 1 >= starts.length) return null;
  const start = starts[recordIndex];
  const end = starts[recordIndex + 1] ?? buf.length;
  if (start == null || start >= end) return null;
  const mime = imageMime(buf.subarray(start, end));
  return mime ? { start, end, mime } : null;
}

// ---- EXTH 元数据 ----

export function decodeText(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding).decode(bytes).replace(/\0+$/, '').trim();
  } catch {
    return '';
  }
}

export function readExth(buf: Uint8Array, rec0: number, mobiLength: number): ExthMeta {
  const base = rec0 + 16 + mobiLength;
  if (base + 12 > buf.length) return {};
  if (String.fromCharCode(buf[base], buf[base + 1], buf[base + 2], buf[base + 3]) !== 'EXTH') {
    return {};
  }
  const exthLength = readU32(buf, base + 4);
  const count = readU32(buf, base + 8);
  const result: ExthMeta = {};
  let p = base + 12;
  const limit = Math.min(base + exthLength, buf.length);
  for (let i = 0; i < count && p + 8 <= limit; i++) {
    const id = readU32(buf, p);
    const len = readU32(buf, p + 4);
    if (len < 8 || p + len > limit) break;
    if (id === 201) result.coverOffset = readU32(buf, p + 8);
    if (id === 123) result.cdeType = decodeText(buf.subarray(p + 8, p + len), 'utf-8').toLowerCase();
    if (id === 525) result.writingMode = decodeText(buf.subarray(p + 8, p + len), 'utf-8').toLowerCase();
    if (id === 527) result.pageProgression = decodeText(buf.subarray(p + 8, p + len), 'utf-8').toLowerCase();
    if (id === 503) result.title = decodeText(buf.subarray(p + 8, p + len), 'utf-8');
    p += len;
  }
  return result;
}

export function mergeChunks(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }
  return merged;
}

export function parseMobiHeaderFromRec0(rec0Bytes: Uint8Array): ParsedMobiHeader {
  if (rec0Bytes.length < 0x70) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }
  const compression = readU16(rec0Bytes, 0);
  const textLength = Math.min(readU32(rec0Bytes, 4), MAX_MOBI_TEXT_BYTES);
  const textRecordCount = readU16(rec0Bytes, 8);
  const recordSize = readU16(rec0Bytes, 10) || 4096;
  const encryption = readU16(rec0Bytes, 12);

  if (String.fromCharCode(rec0Bytes[16], rec0Bytes[17], rec0Bytes[18], rec0Bytes[19]) !== 'MOBI') {
    throw new MobiError('BAD_FILE', '不是 MOBI 格式（可能为 AZW3/KF8 或 EPUB）');
  }
  if (encryption !== 0) {
    throw new MobiError('DRM', '该 MOBI 带有 DRM 加密，暂不支持打开');
  }
  if (compression !== 1 && compression !== 2) {
    throw new MobiError('COMPRESSION', '该 MOBI 使用 Huffman 压缩，暂不支持');
  }

  const mobiLength = readU32(rec0Bytes, 20);
  const textEncodingRaw = readU32(rec0Bytes, 28);
  const encoding = textEncodingRaw === 65001 ? 'utf-8' : 'windows-1252';
  const firstImage = readU32(rec0Bytes, 0x6c);
  const fullNameOffset = readU32(rec0Bytes, 0x54);
  const fullNameLength = readU32(rec0Bytes, 0x58);
  const exth = readExth(rec0Bytes, 0, mobiLength);
  const headerTitle = fullNameLength > 0 && fullNameOffset > 0 && fullNameOffset + fullNameLength <= rec0Bytes.length
    ? decodeText(rec0Bytes.subarray(fullNameOffset, fullNameOffset + fullNameLength), encoding)
    : '';

  return {
    compression,
    textLength,
    textRecordCount,
    recordSize,
    encoding,
    firstImage,
    exth,
    headerTitle
  };
}

export function decompressMobiRecordsCore({
  records,
  compression,
  recordSize,
  textLength,
  encoding
}: {
  records: Uint8Array[];
  compression: number;
  recordSize: number;
  textLength: number;
  encoding: string;
}): string {
  if (compression !== 1 && compression !== 2) {
    throw new MobiError('COMPRESSION', '该 MOBI 使用 Huffman 压缩，暂不支持');
  }
  const chunks: Uint8Array[] = [];
  let produced = 0;
  for (const recBytes of records) {
    const want = Math.min(recordSize, textLength - produced);
    if (want <= 0) break;
    const out = compression === 1
      ? recBytes.subarray(0, Math.min(recBytes.length, want))
      : decompressPalmDoc(recBytes, want);
    chunks.push(out);
    produced += out.length;
  }
  if (produced === 0) throw new MobiError('BAD_FILE', 'MOBI 正文为空');

  const rawText = decodeText(mergeChunks(chunks), encoding);
  if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');
  return rawText;
}

export function parseMobiContainerFromBytes(
  buf: Uint8Array,
  fallbackTitle = 'MOBI'
): MobiWorkerContainer {
  if (buf.length < 90) throw new MobiError('BAD_FILE', '文件过小，不是有效的 MOBI');

  const starts = readPdbRecords(buf);
  const rec0 = starts[0];
  if (rec0 == null || rec0 + 0x70 > buf.length) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }

  const header = parseMobiHeaderFromRec0(buf.subarray(rec0));
  const records: Uint8Array[] = [];
  for (let r = 0; r < header.textRecordCount; r++) {
    const from = starts[r + 1];
    const to = Math.min(starts[r + 2] ?? buf.length, buf.length);
    if (from == null || from >= to || from >= buf.length) break;
    records.push(buf.subarray(from, to));
  }

  const rawText = decompressMobiRecordsCore({
    records,
    compression: header.compression,
    recordSize: header.recordSize,
    textLength: header.textLength,
    encoding: header.encoding
  });

  const imageRecords: MobiImageRecord[] = [];
  for (let recordIndex = header.firstImage; recordIndex + 1 < starts.length; recordIndex++) {
    const record = imageRecordAt(buf, starts, recordIndex);
    if (!record) continue;
    imageRecords.push({
      recindex: recordIndex - header.firstImage + 1,
      ...record
    });
  }

  // 封面：优先 EXTH 201，失效时退回首张图片
  const coverIndex = Number.isInteger(header.exth.coverOffset)
    ? header.firstImage + (header.exth.coverOffset as number)
    : header.firstImage;
  const cover = imageRecordAt(buf, starts, coverIndex)
    || imageRecordAt(buf, starts, header.firstImage)
    || null;

  const title = (header.exth.title || '').trim() || header.headerTitle || fallbackTitle;
  return {
    title,
    rawText,
    compression: header.compression,
    encoding: header.encoding,
    cdeType: header.exth.cdeType || '',
    writingMode: header.exth.writingMode || '',
    pageProgression: header.exth.pageProgression || '',
    imageRecords,
    cover
  };
}

export async function parseMobiContainerFromRangeSource(
  source: MobiBinaryRangeSource,
  fallbackTitle = 'MOBI'
): Promise<MobiWorkerContainer> {
  const totalSize = source.size;
  if (!Number.isSafeInteger(totalSize) || totalSize < 90) {
    throw new MobiError('BAD_FILE', '文件过小，不是有效的 MOBI');
  }
  const pdbHeader = await source.read(0, 78);
  const count = readU16(pdbHeader, 76);
  if (count <= 0) throw new MobiError('BAD_FILE', 'MOBI 文件记录表为空');
  const tableEnd = 78 + count * 8;
  if (tableEnd > totalSize) throw new MobiError('BAD_FILE', 'MOBI 记录表超出文件范围');
  const tableBytes = await source.read(78, tableEnd);
  const starts = new Array<number>(count + 1);
  for (let i = 0; i < count; i++) starts[i] = readU32(tableBytes, i * 8);
  starts[count] = totalSize;

  const rec0Start = starts[0];
  const rec0End = Math.min(starts[1] ?? totalSize, totalSize);
  if (rec0Start == null || rec0End - rec0Start < 0x70) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }
  const rec0Bytes = await source.read(rec0Start, rec0End);
  const header = parseMobiHeaderFromRec0(rec0Bytes);

  const chunks: Uint8Array[] = [];
  let produced = 0;
  for (let r = 0; r < header.textRecordCount; r++) {
    const from = starts[r + 1];
    const to = Math.min(starts[r + 2] ?? totalSize, totalSize);
    if (from == null || from >= to || from >= totalSize) break;
    const want = Math.min(header.recordSize, header.textLength - produced);
    if (want <= 0) break;
    const sliceEnd = header.compression === 1 ? Math.min(to, from + want) : to;
    if (sliceEnd - from > MAX_MOBI_TEXT_BYTES) break;
    const recBytes = await source.read(from, sliceEnd);
    const out = header.compression === 1 ? recBytes : decompressPalmDoc(recBytes, want);
    chunks.push(out);
    produced += out.length;
  }
  if (produced === 0) throw new MobiError('BAD_FILE', 'MOBI 正文为空');

  const rawText = decodeText(mergeChunks(chunks), header.encoding);
  if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');

  const imageRecords: MobiImageRecord[] = [];
  const imageRecordsByRecordIndex = new Map<number, MobiImageRecord>();
  const lastImageRecord = Math.min(starts.length - 1, header.firstImage + MAX_MOBI_IMAGE_SCAN_RECORDS);
  for (let recordIndex = header.firstImage; recordIndex < lastImageRecord; recordIndex++) {
    const start = starts[recordIndex];
    const end = Math.min(starts[recordIndex + 1] ?? totalSize, totalSize);
    if (start == null || start >= end || end - start < 4) continue;
    const magic = await source.read(start, Math.min(start + 12, end));
    const mime = imageMime(magic);
    if (!mime) continue;
    const record: MobiImageRecord = {
      recindex: recordIndex - header.firstImage + 1,
      start,
      end,
      mime
    };
    imageRecords.push(record);
    imageRecordsByRecordIndex.set(recordIndex, record);
  }

  const coverIndex = Number.isInteger(header.exth.coverOffset)
    ? header.firstImage + (header.exth.coverOffset as number)
    : header.firstImage;
  const coverRecord = imageRecordsByRecordIndex.get(coverIndex)
    || imageRecordsByRecordIndex.get(header.firstImage)
    || null;
  const cover = coverRecord
    ? { start: coverRecord.start, end: coverRecord.end, mime: coverRecord.mime }
    : null;

  const title = (header.exth.title || '').trim() || header.headerTitle || fallbackTitle;
  return {
    title,
    rawText,
    compression: header.compression,
    encoding: header.encoding,
    cdeType: header.exth.cdeType || '',
    writingMode: header.exth.writingMode || '',
    pageProgression: header.exth.pageProgression || '',
    imageRecords,
    cover
  };
}

export async function parseMobiContainerFromBlob(
  blob: Blob,
  fallbackTitle = 'MOBI'
): Promise<MobiWorkerContainer> {
  if (typeof blob.size === 'number' && blob.size > NATIVE_MOBI_MAX_BYTES && typeof blob.slice === 'function') {
    const size = blob.size;
    return parseMobiContainerFromRangeSource({
      size,
      async read(start: number, end: number) {
        const safeStart = Math.max(0, start);
        const safeEnd = Math.min(size, end);
        if (safeStart >= safeEnd) return new Uint8Array(0);
        return new Uint8Array(await blob.slice(safeStart, safeEnd).arrayBuffer());
      }
    }, fallbackTitle);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return parseMobiContainerFromBytes(bytes, fallbackTitle);
}
