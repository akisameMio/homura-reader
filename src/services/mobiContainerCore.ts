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
const MAX_MOBI_INDEX_BYTES = 32 * 1024 * 1024;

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
  kf8Boundary?: number;
}

export interface ParsedMobiHeader {
  compression: number;
  textLength: number;
  textRecordCount: number;
  recordSize: number;
  encoding: string;
  firstImage: number;
  mobiVersion: number;
  extraDataFlags: number;
  fdstIndex: number;
  fdstCount: number;
  fragIndex: number;
  skelIndex: number;
  exth: ExthMeta;
  headerTitle: string;
}

export interface MobiBinaryRangeSource {
  size: number;
  read(start: number, end: number): Promise<Uint8Array>;
  readUncached?(start: number, end: number): Promise<Uint8Array>;
}

export interface MobiMetadataResult {
  title: string;
  isKf8: boolean;
  type: 'manga' | 'novel';
  pageCount: number;
  cdeType: string;
  writingMode: string;
  pageProgression: string;
  readingDirection: 'rtl' | 'ltr';
  compression: number;
  encoding: string;
  cover: { start: number; end: number; mime: string } | null;
}

export function inspectMobiHeaderNeedsJs(bytes: Uint8Array): boolean {
  if (bytes.length < 90) return false;
  const count = readU16(bytes, 76);
  const tableEnd = 78 + count * 8;
  if (count <= 0 || tableEnd > bytes.length) return false;
  const rec0 = readU32(bytes, 78);
  const rec1 = count > 1 ? readU32(bytes, 86) : bytes.length;
  if (rec0 < tableEnd || rec0 + 0x70 > bytes.length) return false;
  if (asciiAt(bytes, rec0 + 16, 4) !== 'MOBI') return false;
  const mobiLength = readU32(bytes, rec0 + 20);
  const mobiVersion = readU32(bytes, rec0 + 36);
  if (mobiVersion >= 8) return true;
  const rec0End = rec1 > rec0 && rec1 <= bytes.length ? rec1 : bytes.length;
  const exth = readExth(bytes.subarray(rec0, rec0End), 0, mobiLength);
  return exth.kf8Boundary != null;
}

const NO_RECORD_INDEX = 0xffffffff;

export function readU16(buf: Uint8Array, offset: number): number {
  return buf[offset] * 256 + buf[offset + 1];
}

export function readU32(buf: Uint8Array, offset: number): number {
  return ((buf[offset] << 24) | (buf[offset + 1] << 16) | (buf[offset + 2] << 8) | buf[offset + 3]) >>> 0;
}

function readForwardVarInt(buf: Uint8Array, offset: number, limit: number): { value: number; next: number } {
  let value = 0;
  let pos = offset;
  while (pos < limit) {
    const b = buf[pos++];
    value = (value << 7) | (b & 0x7f);
    if (b & 0x80) break;
  }
  return { value, next: pos };
}

function readBackwardVarInt(buf: Uint8Array, end: number): number {
  let value = 0;
  let shift = 0;
  let pos = end - 1;
  while (pos >= 0 && shift < 28) {
    const b = buf[pos--];
    value |= (b & 0x7f) << shift;
    shift += 7;
    if (b & 0x80) break;
  }
  return value;
}

/** 剥离 MOBI/KF8 正文记录尾部的附加字节（多字节重叠与索引尾数据）。 */
export function stripExtraRecordData(rec: Uint8Array, extraDataFlags: number): Uint8Array {
  if (!extraDataFlags || rec.length === 0) return rec;
  let end = rec.length;
  let flags = extraDataFlags >> 1;
  while (flags > 0 && end > 0) {
    if (flags & 1) {
      const size = readBackwardVarInt(rec, end);
      if (size <= 0 || size > end) break;
      end -= size;
    }
    flags >>= 1;
  }
  if ((extraDataFlags & 1) && end > 0) {
    const overlap = (rec[end - 1] & 0x03) + 1;
    if (overlap <= end) end -= overlap;
  }
  return rec.subarray(0, end);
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

function decodeRawText(bytes: Uint8Array, encoding: string): string {
  try {
    return new TextDecoder(encoding).decode(bytes).replace(/\0+$/, '');
  } catch {
    return '';
  }
}

function asciiAt(buf: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > buf.length) return '';
  let out = '';
  for (let i = 0; i < length; i++) out += String.fromCharCode(buf[offset + i]);
  return out;
}

export function readExth(buf: Uint8Array, rec0: number, mobiLength: number): ExthMeta {
  const base = rec0 + 16 + mobiLength;
  if (base + 12 > buf.length) return {};
  if (asciiAt(buf, base, 4) !== 'EXTH') {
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
    if (id === 121 && len >= 12) {
      const boundary = readU32(buf, p + 8);
      if (boundary > 0 && boundary !== NO_RECORD_INDEX) result.kf8Boundary = boundary;
    }
    if (id === 201 && len >= 12) result.coverOffset = readU32(buf, p + 8);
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

  if (asciiAt(rec0Bytes, 16, 4) !== 'MOBI') {
    throw new MobiError('BAD_FILE', '不是有效的 MOBI / AZW3 格式');
  }
  if (encryption !== 0) {
    throw new MobiError('DRM', '该电子书带有 DRM 加密，暂不支持打开');
  }
  if (compression !== 1 && compression !== 2) {
    throw new MobiError('COMPRESSION', '该文件使用 Huffman 压缩，暂不支持');
  }

  const mobiLength = readU32(rec0Bytes, 20);
  const textEncodingRaw = readU32(rec0Bytes, 28);
  const encoding = textEncodingRaw === 65001 ? 'utf-8' : 'windows-1252';
  const mobiVersion = readU32(rec0Bytes, 36);
  const firstImage = readU32(rec0Bytes, 0x6c);
  const fullNameOffset = readU32(rec0Bytes, 0x54);
  const fullNameLength = readU32(rec0Bytes, 0x58);
  const headerEnd = 16 + mobiLength;
  const extraDataFlags = headerEnd >= 0xf4 && rec0Bytes.length >= 0xf4 ? readU16(rec0Bytes, 0xf2) : 0;
  const fdstIndex = mobiVersion >= 8 && headerEnd >= 0xc4 && rec0Bytes.length >= 0xc4
    ? readU32(rec0Bytes, 0xc0)
    : NO_RECORD_INDEX;
  const fdstCount = mobiVersion >= 8 && headerEnd >= 0xc8 && rec0Bytes.length >= 0xc8
    ? readU32(rec0Bytes, 0xc4)
    : 0;
  const fragIndex = mobiVersion >= 8 && headerEnd >= 0xfc && rec0Bytes.length >= 0xfc
    ? readU32(rec0Bytes, 0xf8)
    : NO_RECORD_INDEX;
  const skelIndex = mobiVersion >= 8 && headerEnd >= 0x100 && rec0Bytes.length >= 0x100
    ? readU32(rec0Bytes, 0xfc)
    : NO_RECORD_INDEX;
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
    mobiVersion,
    extraDataFlags,
    fdstIndex,
    fdstCount,
    fragIndex,
    skelIndex,
    exth,
    headerTitle
  };
}

export function decompressMobiRecordsBytes({
  records,
  compression,
  recordSize,
  textLength,
  extraDataFlags = 0
}: {
  records: Uint8Array[];
  compression: number;
  recordSize: number;
  textLength: number;
  extraDataFlags?: number;
}): Uint8Array {
  if (compression !== 1 && compression !== 2) {
    throw new MobiError('COMPRESSION', '该文件使用 Huffman 压缩，暂不支持');
  }
  const chunks: Uint8Array[] = [];
  let produced = 0;
  for (const rawRec of records) {
    const want = Math.min(recordSize, textLength - produced);
    if (want <= 0) break;
    const recBytes = extraDataFlags ? stripExtraRecordData(rawRec, extraDataFlags) : rawRec;
    const out = compression === 1
      ? recBytes.subarray(0, Math.min(recBytes.length, want))
      : decompressPalmDoc(recBytes, want);
    chunks.push(out);
    produced += out.length;
  }
  if (produced === 0) throw new MobiError('BAD_FILE', 'MOBI 正文为空');
  return mergeChunks(chunks);
}

export function decompressMobiRecordsCore({
  records,
  compression,
  recordSize,
  textLength,
  encoding,
  extraDataFlags = 0
}: {
  records: Uint8Array[];
  compression: number;
  recordSize: number;
  textLength: number;
  encoding: string;
  extraDataFlags?: number;
}): string {
  const merged = decompressMobiRecordsBytes({
    records,
    compression,
    recordSize,
    textLength,
    extraDataFlags
  });
  const rawText = decodeText(merged, encoding);
  if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');
  return rawText;
}

// ---- KF8 FDST 流表与 SKEL/FRAG INDX 章节重组 ----

interface IndxEntry {
  label: string;
  tags: Map<number, number[]>;
}

interface TagxDef {
  tag: number;
  numValues: number;
  bitmask: number;
  eof: number;
}

function parseIndxEntries(records: Uint8Array[]): IndxEntry[] {
  if (records.length === 0) return [];
  const header = records[0];
  if (header.length < 184 || asciiAt(header, 0, 4) !== 'INDX') return [];
  const leafCount = readU32(header, 24);
  const tagxOffset = readU32(header, 180);
  if (!leafCount || tagxOffset < 12 || tagxOffset + 12 > header.length || asciiAt(header, tagxOffset, 4) !== 'TAGX') {
    return [];
  }

  const tagxLen = readU32(header, tagxOffset + 4);
  const controlByteCount = readU32(header, tagxOffset + 8);
  const tagDefs: TagxDef[] = [];
  const tagxEnd = Math.min(header.length, tagxOffset + tagxLen);
  for (let p = tagxOffset + 12; p + 4 <= tagxEnd; p += 4) {
    tagDefs.push({
      tag: header[p],
      numValues: header[p + 1],
      bitmask: header[p + 2],
      eof: header[p + 3]
    });
  }

  const entries: IndxEntry[] = [];
  for (let r = 1; r <= leafCount && r < records.length; r++) {
    const rec = records[r];
    if (rec.length < 28 || asciiAt(rec, 0, 4) !== 'INDX') continue;
    const idxtStart = readU32(rec, 20);
    const entryCount = readU32(rec, 24);
    if (idxtStart + 4 + entryCount * 2 > rec.length || asciiAt(rec, idxtStart, 4) !== 'IDXT') continue;

    for (let e = 0; e < entryCount; e++) {
      const start = readU16(rec, idxtStart + 4 + e * 2);
      const end = e + 1 < entryCount
        ? readU16(rec, idxtStart + 4 + (e + 1) * 2)
        : idxtStart;
      if (start >= end || end > rec.length) continue;

      const labelLen = rec[start];
      const labelEnd = start + 1 + labelLen;
      if (labelEnd + controlByteCount > end) continue;
      const label = decodeRawText(rec.subarray(start + 1, labelEnd), 'utf-8');
      const controlBytes = rec.subarray(labelEnd, labelEnd + controlByteCount);

      let pos = labelEnd + controlByteCount;
      let ctrlIdx = 0;
      const pending: Array<{ tag: number; valueCount: number | null; valueBytes: number | null }> = [];
      for (const def of tagDefs) {
        if (def.eof === 1) {
          ctrlIdx++;
          continue;
        }
        if (ctrlIdx >= controlBytes.length) break;
        const masked = controlBytes[ctrlIdx] & def.bitmask;
        if (masked === 0) continue;

        let shift = 0;
        let m = def.bitmask;
        while (m > 0 && (m & 1) === 0) {
          shift++;
          m >>= 1;
        }
        const value = masked >> shift;
        if (masked === def.bitmask) {
          if (m > 1) {
            const vwi = readForwardVarInt(rec, pos, end);
            pos = vwi.next;
            pending.push({ tag: def.tag, valueCount: null, valueBytes: vwi.value });
          } else {
            pending.push({ tag: def.tag, valueCount: 1 * def.numValues, valueBytes: null });
          }
        } else {
          pending.push({ tag: def.tag, valueCount: value * def.numValues, valueBytes: null });
        }
      }

      const tags = new Map<number, number[]>();
      for (const item of pending) {
        const values: number[] = [];
        if (item.valueCount !== null) {
          for (let k = 0; k < item.valueCount && pos < end; k++) {
            const vwi = readForwardVarInt(rec, pos, end);
            pos = vwi.next;
            values.push(vwi.value);
          }
        } else if (item.valueBytes !== null) {
          const sliceEnd = Math.min(end, pos + item.valueBytes);
          while (pos < sliceEnd) {
            const vwi = readForwardVarInt(rec, pos, sliceEnd);
            pos = vwi.next;
            values.push(vwi.value);
          }
        }
        tags.set(item.tag, values);
      }

      entries.push({ label, tags });
    }
  }
  return entries;
}

function parseFdstFlows(fdstBytes: Uint8Array | null, rawBytes: Uint8Array): { flow0: Uint8Array; extraFlows: Uint8Array[] } {
  if (!fdstBytes || fdstBytes.length < 12 || asciiAt(fdstBytes, 0, 4) !== 'FDST') {
    return { flow0: rawBytes, extraFlows: [] };
  }
  const secStart = readU32(fdstBytes, 4);
  const numSections = readU32(fdstBytes, 8);
  if (numSections === 0 || secStart + numSections * 8 > fdstBytes.length) {
    return { flow0: rawBytes, extraFlows: [] };
  }
  const ranges: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < numSections; i++) {
    const start = Math.min(rawBytes.length, readU32(fdstBytes, secStart + i * 8));
    const end = Math.min(rawBytes.length, readU32(fdstBytes, secStart + i * 8 + 4));
    if (end < start || (i > 0 && start < ranges[i - 1].end)) {
      return { flow0: rawBytes, extraFlows: [] };
    }
    ranges.push({ start, end });
  }
  const flow0 = rawBytes.subarray(ranges[0].start, ranges[0].end);
  const extraFlows = ranges.slice(1).map((r) => rawBytes.subarray(r.start, r.end));
  return { flow0, extraFlows };
}

function reassembleKf8Parts(
  flow0: Uint8Array,
  skelEntries: IndxEntry[],
  fragEntries: IndxEntry[],
  encoding: string
): string[] {
  if (skelEntries.length === 0) return [];
  const parts: string[] = [];
  let fragCursor = 0;
  let htmlBytes = 0;
  const appendPart = (bytes: Uint8Array) => {
    htmlBytes += bytes.length;
    if (htmlBytes > MAX_MOBI_TEXT_BYTES) throw new MobiError('LIMIT', 'KF8 重组正文超过大小上限');
    const html = decodeRawText(bytes, encoding).trim();
    if (html) parts.push(html);
  };

  for (const skel of skelEntries) {
    const geom = skel.tags.get(6);
    if (!geom || geom.length < 2) continue;
    const skelStart = geom[0];
    const skelLen = geom[1];
    if (skelStart < 0 || skelStart + skelLen > flow0.length) continue;

    const chunkCount = skel.tags.get(1)?.[0] ?? 0;
    const skelBytes = flow0.subarray(skelStart, skelStart + skelLen);

    if (chunkCount <= 0 || fragCursor >= fragEntries.length) {
      appendPart(skelBytes);
      continue;
    }

    const insertions: Array<{ offset: number; bytes: Uint8Array }> = [];
    let fragPos = skelStart + skelLen;
    for (let i = 0; i < chunkCount && fragCursor < fragEntries.length; i++, fragCursor++) {
      const frag = fragEntries[fragCursor];
      const fragGeom = frag.tags.get(6);
      const fragLen = fragGeom && fragGeom.length >= 2 ? fragGeom[1] : 0;
      if (fragLen <= 0 || fragPos + fragLen > flow0.length) continue;
      const absInsert = parseInt(frag.label, 10);
      const relInsert = Number.isFinite(absInsert)
        ? Math.max(0, Math.min(skelLen, absInsert >= skelStart ? absInsert - skelStart : absInsert))
        : skelLen;
      insertions.push({
        offset: relInsert,
        bytes: flow0.subarray(fragPos, fragPos + fragLen)
      });
      fragPos += fragLen;
    }

    if (insertions.length === 0) {
      appendPart(skelBytes);
      continue;
    }

    insertions.sort((a, b) => a.offset - b.offset);
    const pieces: Uint8Array[] = [];
    let skelPos = 0;
    for (const ins of insertions) {
      if (ins.offset > skelPos) pieces.push(skelBytes.subarray(skelPos, ins.offset));
      pieces.push(ins.bytes);
      skelPos = ins.offset;
    }
    if (skelPos < skelLen) pieces.push(skelBytes.subarray(skelPos, skelLen));
    appendPart(mergeChunks(pieces));
  }

  return parts;
}

function readRecordSlice(buf: Uint8Array, starts: number[], index: number): Uint8Array | null {
  if (index < 0 || index + 1 >= starts.length) return null;
  const from = starts[index];
  const to = Math.min(starts[index + 1] ?? buf.length, buf.length);
  if (from == null || from >= to || from >= buf.length) return null;
  return buf.subarray(from, to);
}

function readIndxRecordsSync(buf: Uint8Array, starts: number[], baseIndex: number): Uint8Array[] {
  const header = readRecordSlice(buf, starts, baseIndex);
  if (!header || header.length < 28 || asciiAt(header, 0, 4) !== 'INDX') return [];
  const leafCount = Math.min(readU32(header, 24), 4096);
  const list: Uint8Array[] = [header];
  for (let i = 1; i <= leafCount; i++) {
    const rec = readRecordSlice(buf, starts, baseIndex + i);
    if (!rec) break;
    list.push(rec);
  }
  return list;
}

async function readRecordFromRange(
  source: MobiBinaryRangeSource,
  starts: number[],
  totalSize: number,
  index: number,
  maxBytes = MAX_MOBI_INDEX_BYTES
): Promise<Uint8Array | null> {
  if (index < 0 || index + 1 >= starts.length) return null;
  const from = starts[index];
  const to = Math.min(starts[index + 1] ?? totalSize, totalSize);
  if (from == null || from >= to || from >= totalSize) return null;
  if (to - from > maxBytes) throw new MobiError('LIMIT', 'MOBI 元数据和索引超过大小上限');
  return await source.read(from, to);
}

async function readIndxRecordsRange(
  source: MobiBinaryRangeSource,
  starts: number[],
  totalSize: number,
  baseIndex: number
): Promise<Uint8Array[]> {
  const header = await readRecordFromRange(source, starts, totalSize, baseIndex);
  if (!header || header.length < 28 || asciiAt(header, 0, 4) !== 'INDX') return [];
  const leafCount = Math.min(readU32(header, 24), 4096);
  const list: Uint8Array[] = [header];
  let remainingBytes = MAX_MOBI_INDEX_BYTES - header.length;
  for (let i = 1; i <= leafCount; i++) {
    const rec = await readRecordFromRange(source, starts, totalSize, baseIndex + i, remainingBytes);
    if (!rec) break;
    remainingBytes -= rec.length;
    list.push(rec);
  }
  return list;
}

export function parseMobiContainerFromBytes(
  buf: Uint8Array,
  fallbackTitle = 'MOBI'
): MobiWorkerContainer {
  if (buf.length < 90) throw new MobiError('BAD_FILE', '文件过小，不是有效的 MOBI / AZW3');

  const starts = readPdbRecords(buf);
  const recordCount = starts.length - 1;
  const rec0 = readRecordSlice(buf, starts, 0);
  if (!rec0 || rec0.length < 0x70) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }

  const baseHeader = parseMobiHeaderFromRec0(rec0);
  let headerRecordIndex = 0;
  let activeHeader = baseHeader;

  // 双头 MOBI（含 MOBI6 + KF8）：优先切到 BOUNDARY 之后的 KF8 段，获得完整 CSS 与结构
  const boundary = baseHeader.exth.kf8Boundary;
  if (baseHeader.mobiVersion < 8 && boundary != null && boundary + 1 < recordCount) {
    const boundaryRec = readRecordSlice(buf, starts, boundary);
    const kf8Rec = readRecordSlice(buf, starts, boundary + 1);
    if (boundaryRec && asciiAt(boundaryRec, 0, 8) === 'BOUNDARY' && kf8Rec && kf8Rec.length >= 0x70 && asciiAt(kf8Rec, 16, 4) === 'MOBI') {
      const parsedKf8 = parseMobiHeaderFromRec0(kf8Rec);
      if (parsedKf8.mobiVersion >= 8) {
        headerRecordIndex = boundary + 1;
        activeHeader = parsedKf8;
      }
    }
  }

  const isKf8 = activeHeader.mobiVersion >= 8;
  const records: Uint8Array[] = [];
  for (let r = 0; r < activeHeader.textRecordCount; r++) {
    const rec = readRecordSlice(buf, starts, headerRecordIndex + 1 + r);
    if (!rec) break;
    records.push(rec);
  }

  const rawBytes = decompressMobiRecordsBytes({
    records,
    compression: activeHeader.compression,
    recordSize: activeHeader.recordSize,
    textLength: activeHeader.textLength,
    extraDataFlags: activeHeader.extraDataFlags
  });

  let rawText: string;
  let kf8Flows: string[] | undefined;
  let kf8Parts: string[] | undefined;

  if (isKf8) {
    const fdstAbs = activeHeader.fdstIndex !== NO_RECORD_INDEX
      ? headerRecordIndex + activeHeader.fdstIndex
      : -1;
    const fdstRec = fdstAbs >= 0 ? readRecordSlice(buf, starts, fdstAbs) : null;
    const { flow0, extraFlows } = parseFdstFlows(fdstRec, rawBytes);
    rawText = decodeText(flow0, activeHeader.encoding);
    if (extraFlows.length > 0) {
      kf8Flows = ['', ...extraFlows.map((bytes) => decodeRawText(bytes, activeHeader.encoding))];
    }
    const skelAbs = activeHeader.skelIndex !== NO_RECORD_INDEX ? headerRecordIndex + activeHeader.skelIndex : -1;
    const fragAbs = activeHeader.fragIndex !== NO_RECORD_INDEX ? headerRecordIndex + activeHeader.fragIndex : -1;
    if (skelAbs >= 0 && fragAbs >= 0) {
      const skelEntries = parseIndxEntries(readIndxRecordsSync(buf, starts, skelAbs));
      const fragEntries = parseIndxEntries(readIndxRecordsSync(buf, starts, fragAbs));
      const parts = reassembleKf8Parts(flow0, skelEntries, fragEntries, activeHeader.encoding);
      if (parts.length > 0) kf8Parts = parts;
    }
  } else {
    rawText = decodeText(rawBytes, activeHeader.encoding);
  }

  if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');

  const firstImage = headerRecordIndex > 0
    ? baseHeader.firstImage
    : activeHeader.firstImage;
  const imageRecords: MobiImageRecord[] = [];
  if (firstImage < recordCount) {
    for (let recordIndex = firstImage; recordIndex < recordCount; recordIndex++) {
      const record = imageRecordAt(buf, starts, recordIndex);
      if (!record) continue;
      imageRecords.push({
        recindex: recordIndex - firstImage + 1,
        ...record
      });
    }
  }

  // 封面：优先 EXTH 201，失效时退回首张图片
  const coverOffset = activeHeader.exth.coverOffset ?? baseHeader.exth.coverOffset;
  const coverIndex = Number.isInteger(coverOffset)
    ? firstImage + (coverOffset as number)
    : firstImage;
  const cover = imageRecordAt(buf, starts, coverIndex)
    || imageRecordAt(buf, starts, firstImage)
    || null;

  const title = (activeHeader.exth.title || baseHeader.exth.title || '').trim()
    || activeHeader.headerTitle
    || baseHeader.headerTitle
    || fallbackTitle;
  return {
    title,
    rawText,
    compression: activeHeader.compression,
    encoding: activeHeader.encoding,
    cdeType: activeHeader.exth.cdeType || baseHeader.exth.cdeType || '',
    writingMode: activeHeader.exth.writingMode || baseHeader.exth.writingMode || '',
    pageProgression: activeHeader.exth.pageProgression || baseHeader.exth.pageProgression || '',
    imageRecords,
    cover,
    ...(isKf8 ? { isKf8: true } : {}),
    ...(kf8Flows?.length ? { kf8Flows } : {}),
    ...(kf8Parts?.length ? { kf8Parts } : {})
  };
}

export interface MobiRangeParseOptions {
  decompressTextRecords?: (params: {
    records: Uint8Array[];
    compression: number;
    recordSize: number;
    textLength: number;
    encoding: string;
    extraDataFlags: number;
  }) => Promise<string | null>;
}

async function readMobiHeadersFromRange(
  source: MobiBinaryRangeSource,
  fallbackTitle: string
) {
  const totalSize = source.size;
  if (!Number.isSafeInteger(totalSize) || totalSize < 90) {
    throw new MobiError('BAD_FILE', '文件过小，不是有效的 MOBI / AZW3');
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

  const rec0Bytes = await readRecordFromRange(source, starts, totalSize, 0);
  if (!rec0Bytes || rec0Bytes.length < 0x70) {
    throw new MobiError('BAD_FILE', 'MOBI 文件头超出文件范围');
  }
  const baseHeader = parseMobiHeaderFromRec0(rec0Bytes);
  let headerRecordIndex = 0;
  let activeHeader = baseHeader;

  const boundary = baseHeader.exth.kf8Boundary;
  if (baseHeader.mobiVersion < 8 && boundary != null && boundary + 1 < count) {
    const boundaryRec = await readRecordFromRange(source, starts, totalSize, boundary);
    const kf8Rec = await readRecordFromRange(source, starts, totalSize, boundary + 1);
    if (boundaryRec && asciiAt(boundaryRec, 0, 8) === 'BOUNDARY' && kf8Rec && kf8Rec.length >= 0x70 && asciiAt(kf8Rec, 16, 4) === 'MOBI') {
      const parsedKf8 = parseMobiHeaderFromRec0(kf8Rec);
      if (parsedKf8.mobiVersion >= 8) {
        headerRecordIndex = boundary + 1;
        activeHeader = parsedKf8;
      }
    }
  }

  const title = (activeHeader.exth.title || baseHeader.exth.title || '').trim()
    || activeHeader.headerTitle
    || baseHeader.headerTitle
    || fallbackTitle;
  const cdeType = activeHeader.exth.cdeType || baseHeader.exth.cdeType || '';
  const writingMode = activeHeader.exth.writingMode || baseHeader.exth.writingMode || '';
  const pageProgression = activeHeader.exth.pageProgression || baseHeader.exth.pageProgression || '';
  const firstImage = headerRecordIndex > 0 ? baseHeader.firstImage : activeHeader.firstImage;

  return {
    totalSize,
    count,
    starts,
    baseHeader,
    activeHeader,
    headerRecordIndex,
    isKf8: activeHeader.mobiVersion >= 8,
    firstImage,
    title,
    cdeType,
    writingMode,
    pageProgression
  };
}

async function sniffRangeImageAt(
  source: MobiBinaryRangeSource,
  starts: number[],
  totalSize: number,
  recordIndex: number
): Promise<MobiImageRecord | null> {
  if (recordIndex < 0 || recordIndex + 1 >= starts.length) return null;
  const start = starts[recordIndex];
  const end = Math.min(starts[recordIndex + 1] ?? totalSize, totalSize);
  if (start == null || start >= end || end - start < 4) return null;
  const readProbe = source.readUncached ?? source.read;
  const magic = await readProbe.call(source, start, Math.min(start + 12, end));
  const mime = imageMime(magic);
  if (!mime) return null;
  return { recindex: recordIndex + 1, start, end, mime };
}

class MobiTextKindScanner {
  private inTag = false;
  private tagBuf = '';
  private skipUntil: string | null = null;
  visibleChars = 0;
  imgRefs = 0;

  feed(text: string) {
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (this.inTag) {
        if (ch === '>') {
          this.inTag = false;
          const tag = this.tagBuf.trim().toLowerCase();
          this.tagBuf = '';
          this.handleTag(tag);
          if (this.visibleChars >= 2000) return;
        } else if (this.tagBuf.length < 512) {
          this.tagBuf += ch;
        }
        continue;
      }
      if (ch === '<') {
        this.inTag = true;
        this.tagBuf = '';
        continue;
      }
      if (!this.skipUntil && !/\s/.test(ch)) {
        this.visibleChars += 1;
        if (this.visibleChars >= 2000) return;
      }
    }
  }

  private handleTag(tag: string) {
    if (this.skipUntil) {
      if (tag.startsWith('/')) {
        const closeName = tag.slice(1).split(/\s+/)[0] || '';
        if (closeName === this.skipUntil) this.skipUntil = null;
      }
      return;
    }
    const name = tag.replace(/\/$/, '').split(/\s+/)[0] || '';
    if (name === 'head' || name === 'style' || name === 'script' || name === 'guide') {
      this.skipUntil = name;
    } else if ((name === 'img' || name === 'image') && /(?:recindex|mediarecindex|kindle:embed:)/i.test(tag)) {
      this.imgRefs += 1;
    }
  }
}

export async function parseMobiMetadataFromRangeSource(
  source: MobiBinaryRangeSource,
  fallbackTitle = 'MOBI'
): Promise<MobiMetadataResult> {
  const {
    totalSize,
    count,
    starts,
    baseHeader,
    activeHeader,
    headerRecordIndex,
    isKf8,
    firstImage,
    title,
    cdeType,
    writingMode,
    pageProgression
  } = await readMobiHeadersFromRange(source, fallbackTitle);

  const firstTextRec = headerRecordIndex + 1;
  const firstTextStart = starts[firstTextRec];
  const firstTextEnd = Math.min(starts[firstTextRec + 1] ?? totalSize, totalSize);
  if (firstTextRec >= count || firstTextStart == null || firstTextEnd <= firstTextStart) {
    throw new MobiError('BAD_FILE', 'MOBI 正文为空');
  }

  const coverOffset = activeHeader.exth.coverOffset ?? baseHeader.exth.coverOffset;
  const coverIndex = Number.isInteger(coverOffset) ? firstImage + (coverOffset as number) : firstImage;
  let coverRec = await sniffRangeImageAt(source, starts, totalSize, coverIndex);
  if (!coverRec && coverIndex !== firstImage) {
    coverRec = await sniffRangeImageAt(source, starts, totalSize, firstImage);
  }
  const cover = coverRec ? { start: coverRec.start, end: coverRec.end, mime: coverRec.mime } : null;

  let type: 'manga' | 'novel' = 'novel';
  let pageCount = 1;
  if (cdeType === 'comic') {
    type = 'manga';
    const lastImageRecord = Math.min(count, firstImage + MAX_MOBI_IMAGE_SCAN_RECORDS);
    let imageCount = 0;
    for (let recordIndex = firstImage; recordIndex < lastImageRecord; recordIndex++) {
      if (await sniffRangeImageAt(source, starts, totalSize, recordIndex)) imageCount++;
    }
    pageCount = Math.max(1, imageCount);
  } else if (count - firstImage >= 6) {
    let scanLimit = activeHeader.textLength;
    if (isKf8 && activeHeader.fdstIndex !== NO_RECORD_INDEX) {
      const fdstRec = await readRecordFromRange(source, starts, totalSize, headerRecordIndex + activeHeader.fdstIndex);
      if (fdstRec && fdstRec.length >= 20 && asciiAt(fdstRec, 0, 4) === 'FDST' && readU32(fdstRec, 8) >= 1) {
        const flow0End = readU32(fdstRec, 16);
        if (flow0End > 0) scanLimit = Math.min(scanLimit, flow0End);
      }
    }
    const scanner = new MobiTextKindScanner();
    const decoder = new TextDecoder(activeHeader.encoding);
    let produced = 0;
    const maxTextRec = Math.min(activeHeader.textRecordCount, count - firstTextRec);
    for (let r = 0; r < maxTextRec; r++) {
      if (produced >= scanLimit || scanner.visibleChars >= 2000) break;
      const recIdx = firstTextRec + r;
      const from = starts[recIdx];
      const to = Math.min(starts[recIdx + 1] ?? totalSize, totalSize);
      if (from == null || from >= to || from >= totalSize) break;
      const raw = await source.read(from, to);
      const stripped = activeHeader.extraDataFlags ? stripExtraRecordData(raw, activeHeader.extraDataFlags) : raw;
      const want = Math.min(activeHeader.recordSize, scanLimit - produced);
      if (want <= 0) break;
      const decompressed = activeHeader.compression === 1
        ? stripped.subarray(0, Math.min(stripped.length, want))
        : decompressPalmDoc(stripped, want);
      produced += decompressed.length;
      scanner.feed(decoder.decode(decompressed, { stream: true }));
    }
    scanner.feed(decoder.decode());
    if (scanner.visibleChars < 2000 && scanner.imgRefs >= 6) {
      type = 'manga';
      pageCount = Math.max(1, scanner.imgRefs);
    }
  }

  const isRtl = writingMode === 'rtl' || writingMode.endsWith('-rl')
    || pageProgression === 'rtl' || pageProgression.endsWith('-rl');

  return {
    title,
    isKf8,
    type,
    pageCount,
    cdeType,
    writingMode,
    pageProgression,
    readingDirection: isRtl ? 'rtl' : 'ltr',
    compression: activeHeader.compression,
    encoding: activeHeader.encoding,
    cover
  };
}

export async function parseMobiContainerFromRangeSource(
  source: MobiBinaryRangeSource,
  fallbackTitle = 'MOBI',
  options?: MobiRangeParseOptions
): Promise<MobiWorkerContainer> {
  const {
    totalSize,
    count,
    starts,
    baseHeader,
    activeHeader,
    headerRecordIndex,
    isKf8,
    firstImage,
    title,
    cdeType,
    writingMode,
    pageProgression
  } = await readMobiHeadersFromRange(source, fallbackTitle);
  const rawRecords: Uint8Array[] = [];
  let inputBytes = 0;
  for (let r = 0; r < activeHeader.textRecordCount; r++) {
    const recIdx = headerRecordIndex + 1 + r;
    const from = starts[recIdx];
    const to = Math.min(starts[recIdx + 1] ?? totalSize, totalSize);
    if (from == null || from >= to || from >= totalSize) break;
    inputBytes += to - from;
    if (inputBytes > MAX_MOBI_TEXT_BYTES) throw new MobiError('LIMIT', 'MOBI 正文记录超过大小上限');
    rawRecords.push(await source.read(from, to));
  }
  if (rawRecords.length === 0) throw new MobiError('BAD_FILE', 'MOBI 正文为空');

  let rawText = '';
  let kf8Flows: string[] | undefined;
  let kf8Parts: string[] | undefined;

  if (!isKf8 && options?.decompressTextRecords) {
    const offloaded = await options.decompressTextRecords({
      records: rawRecords,
      compression: activeHeader.compression,
      recordSize: activeHeader.recordSize,
      textLength: activeHeader.textLength,
      encoding: activeHeader.encoding,
      extraDataFlags: activeHeader.extraDataFlags
    });
    if (offloaded !== null) rawText = offloaded;
  }

  if (!rawText) {
    const rawBytes = decompressMobiRecordsBytes({
      records: rawRecords,
      compression: activeHeader.compression,
      recordSize: activeHeader.recordSize,
      textLength: activeHeader.textLength,
      extraDataFlags: activeHeader.extraDataFlags
    });

    if (isKf8) {
      const fdstAbs = activeHeader.fdstIndex !== NO_RECORD_INDEX
        ? headerRecordIndex + activeHeader.fdstIndex
        : -1;
      const fdstRec = fdstAbs >= 0 ? await readRecordFromRange(source, starts, totalSize, fdstAbs) : null;
      const { flow0, extraFlows } = parseFdstFlows(fdstRec, rawBytes);
      rawText = decodeText(flow0, activeHeader.encoding);
      if (extraFlows.length > 0) {
        kf8Flows = ['', ...extraFlows.map((bytes) => decodeRawText(bytes, activeHeader.encoding))];
      }
      const skelAbs = activeHeader.skelIndex !== NO_RECORD_INDEX ? headerRecordIndex + activeHeader.skelIndex : -1;
      const fragAbs = activeHeader.fragIndex !== NO_RECORD_INDEX ? headerRecordIndex + activeHeader.fragIndex : -1;
      if (skelAbs >= 0 && fragAbs >= 0) {
        const skelEntries = parseIndxEntries(await readIndxRecordsRange(source, starts, totalSize, skelAbs));
        const fragEntries = parseIndxEntries(await readIndxRecordsRange(source, starts, totalSize, fragAbs));
        const parts = reassembleKf8Parts(flow0, skelEntries, fragEntries, activeHeader.encoding);
        if (parts.length > 0) kf8Parts = parts;
      }
    } else {
      rawText = decodeText(rawBytes, activeHeader.encoding);
    }
  }

  if (!rawText) throw new MobiError('BAD_FILE', 'MOBI 正文解码失败');

  const imageRecords: MobiImageRecord[] = [];
  const imageRecordsByRecordIndex = new Map<number, MobiImageRecord>();
  const lastImageRecord = Math.min(count, firstImage + MAX_MOBI_IMAGE_SCAN_RECORDS);
  for (let recordIndex = firstImage; recordIndex < lastImageRecord; recordIndex++) {
    const probed = await sniffRangeImageAt(source, starts, totalSize, recordIndex);
    if (!probed) continue;
    const record: MobiImageRecord = {
      recindex: recordIndex - firstImage + 1,
      start: probed.start,
      end: probed.end,
      mime: probed.mime
    };
    imageRecords.push(record);
    imageRecordsByRecordIndex.set(recordIndex, record);
  }

  const coverOffset = activeHeader.exth.coverOffset ?? baseHeader.exth.coverOffset;
  const coverIndex = Number.isInteger(coverOffset)
    ? firstImage + (coverOffset as number)
    : firstImage;
  const coverRecord = imageRecordsByRecordIndex.get(coverIndex)
    || imageRecordsByRecordIndex.get(firstImage)
    || null;
  const cover = coverRecord
    ? { start: coverRecord.start, end: coverRecord.end, mime: coverRecord.mime }
    : null;

  return {
    title,
    rawText,
    compression: activeHeader.compression,
    encoding: activeHeader.encoding,
    cdeType,
    writingMode,
    pageProgression,
    imageRecords,
    cover,
    ...(isKf8 ? { isKf8: true } : {}),
    ...(kf8Flows?.length ? { kf8Flows } : {}),
    ...(kf8Parts?.length ? { kf8Parts } : {})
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
