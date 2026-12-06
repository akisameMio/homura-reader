/* ============================================================================
   HOMURA · ZIP 单条目解压与 CRC32 校验核心
   ----------------------------------------------------------------------------
   纯数据模块，无 DOM / 远程源 / Worker 客户端副作用，供主线程回退与 compute
   Worker 共同调用：按压缩方式处理 STORED / DEFLATE，实时拦截越界解压（ZIP
   炸弹）与 CRC32 失配。
   ========================================================================== */

import JSZip from 'jszip';

export const ZIP_FAIL_MESSAGE = '远端压缩包无效、已加密或超过安全限制';

const ENTRY_NAME_BYTES = new TextEncoder().encode('entry');

export const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

function updateCrc32(checksum: number, bytes: Uint8Array): number {
  let next = checksum;
  for (let i = 0; i < bytes.length; i++) {
    next = crcTable[(next ^ bytes[i]) & 255] ^ (next >>> 8);
  }
  return next;
}

export interface UnpackZipEntryInput {
  packed: Uint8Array;
  method: number;
  crc: number;
  compressed: number;
  uncompressed: number;
  type: 'blob' | 'text';
}

export type UnpackZipEntryResult =
  | { kind: 'text'; text: string }
  | { kind: 'blob'; blob: Blob };

async function finishBlob(blob: Blob, type: 'blob' | 'text'): Promise<UnpackZipEntryResult> {
  return type === 'text' ? { kind: 'text', text: await blob.text() } : { kind: 'blob', blob };
}

export async function unpackZipEntryBytes(input: UnpackZipEntryInput): Promise<UnpackZipEntryResult> {
  const { packed, method, crc, compressed, uncompressed, type } = input;
  if (
    !Number.isSafeInteger(compressed) ||
    !Number.isSafeInteger(uncompressed) ||
    compressed < 0 ||
    uncompressed < 0
  ) {
    throw new Error(ZIP_FAIL_MESSAGE);
  }

  const expectedCrc = crc >>> 0;

  if (method === 0) {
    if (packed.length !== uncompressed || compressed !== uncompressed) {
      throw new Error(ZIP_FAIL_MESSAGE);
    }
    const checksum = updateCrc32(0xffffffff, packed);
    if (((checksum ^ 0xffffffff) >>> 0) !== expectedCrc) {
      throw new Error(ZIP_FAIL_MESSAGE);
    }
    return finishBlob(new Blob([packed as BlobPart]), type);
  }

  if (method !== 8) {
    throw new Error(ZIP_FAIL_MESSAGE);
  }

  if (packed.length !== compressed) {
    throw new Error(ZIP_FAIL_MESSAGE);
  }

  // 将单个条目封装为最小 ZIP，让现有 JSZip 执行 Deflate 流式解压。
  const archive = new Uint8Array(30 + 5 + compressed + 46 + 5 + 22);
  const synthetic = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  synthetic.setUint32(0, 0x04034b50, true);
  synthetic.setUint16(4, 20, true);
  synthetic.setUint16(8, method, true);
  synthetic.setUint32(14, expectedCrc, true);
  synthetic.setUint32(18, compressed, true);
  synthetic.setUint32(22, uncompressed, true);
  synthetic.setUint16(26, 5, true);
  archive.set(ENTRY_NAME_BYTES, 30);
  archive.set(packed, 35);

  const c = 35 + compressed;
  synthetic.setUint32(c, 0x02014b50, true);
  synthetic.setUint16(c + 4, 20, true);
  synthetic.setUint16(c + 6, 20, true);
  synthetic.setUint16(c + 10, method, true);
  synthetic.setUint32(c + 16, expectedCrc, true);
  synthetic.setUint32(c + 20, compressed, true);
  synthetic.setUint32(c + 24, uncompressed, true);
  synthetic.setUint16(c + 28, 5, true);
  archive.set(ENTRY_NAME_BYTES, c + 46);

  const e = c + 51;
  synthetic.setUint32(e, 0x06054b50, true);
  synthetic.setUint16(e + 8, 1, true);
  synthetic.setUint16(e + 10, 1, true);
  synthetic.setUint32(e + 12, 51, true);
  synthetic.setUint32(e + 16, c, true);

  const zip = await JSZip.loadAsync(archive);
  const item = zip.file('entry');
  if (!item) throw new Error(ZIP_FAIL_MESSAGE);

  const blob = await new Promise<Blob>((resolve, reject) => {
    const stream = (
      item as JSZip.JSZipObject & {
        internalStream(streamType: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
      }
    ).internalStream('uint8array');
    const chunks: Uint8Array[] = [];
    let total = 0;
    let checksum = 0xffffffff;
    let settled = false;

    stream.on('data', (chunk: Uint8Array) => {
      if (settled) return;
      total += chunk.length;
      if (total > uncompressed) {
        settled = true;
        stream.pause();
        chunks.length = 0;
        reject(new Error(ZIP_FAIL_MESSAGE));
        return;
      }
      checksum = updateCrc32(checksum, chunk);
      chunks.push(chunk);
    });

    stream.on('error', (err: unknown) => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      reject(err);
    });

    stream.on('end', () => {
      if (settled) return;
      settled = true;
      if (total !== uncompressed || ((checksum ^ 0xffffffff) >>> 0) !== expectedCrc) {
        chunks.length = 0;
        reject(new Error(ZIP_FAIL_MESSAGE));
        return;
      }
      resolve(new Blob(chunks as BlobPart[]));
      chunks.length = 0;
    });

    stream.resume();
  });

  return finishBlob(blob, type);
}
