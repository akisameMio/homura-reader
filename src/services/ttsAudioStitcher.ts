/* ============================================================================
   HOMURA · TTS 无损音频拼接与导出文件名（纯字节叶模块）
   ----------------------------------------------------------------------------
   负责：
   - PCM WAV 无损拼接（段落边界补 160ms 静音）；
   - MP3 无损拼接（剥离 ID3v2 / ID3v1 标签）；
   - 章节导出格式嗅探、一致性校验与安全文件名生成。
   零外部依赖；严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

const WAV_PARAGRAPH_PAUSE_MS = 160;

export interface AudioStitchChunkInput {
  bytes: Uint8Array;
  pauseBefore: boolean;
  contentType: string;
}

export interface StitchedChapterAudio {
  bytes: Uint8Array;
  ext: 'wav' | 'mp3';
  mimeType: 'audio/wav' | 'audio/mpeg';
}

interface ParsedJsWav {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  pcm: Uint8Array;
}

function parseJsWav(bytes: Uint8Array): ParsedJsWav {
  if (bytes.byteLength < 44) throw new Error('WAV 音频块过短');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (off: number) => String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('音频块不是有效的 WAV 文件');
  let pos = 12;
  let fmt: { format: number; channels: number; sampleRate: number; bits: number } | null = null;
  let pcm: Uint8Array | null = null;
  while (pos + 8 <= bytes.byteLength) {
    const id = tag(pos);
    const size = view.getUint32(pos + 4, true);
    pos += 8;
    const end = Math.min(bytes.byteLength, pos + size);
    if (id === 'fmt ' && end - pos >= 16) {
      fmt = {
        format: view.getUint16(pos, true),
        channels: view.getUint16(pos + 2, true),
        sampleRate: view.getUint32(pos + 4, true),
        bits: view.getUint16(pos + 14, true)
      };
    } else if (id === 'data') {
      pcm = bytes.subarray(pos, end);
      if (fmt) break;
    }
    pos = end + (size % 2);
  }
  if (!fmt || !pcm || fmt.format !== 1) throw new Error('仅支持无损 PCM WAV 拼接');
  return {
    channels: fmt.channels,
    sampleRate: fmt.sampleRate,
    bitsPerSample: fmt.bits,
    pcm
  };
}

/** 纯 JS 无损拼接 PCM WAV 音频块（供 Web 回退导出与单测使用）。 */
export function stitchWavBytesJs(
  chunks: readonly { bytes: Uint8Array; pauseBefore: boolean }[]
): Uint8Array {
  if (!chunks.length) throw new Error('没有可导出的音频块');
  const first = parseJsWav(chunks[0].bytes);
  const blockAlign = first.channels * (first.bitsPerSample / 8);
  const pauseBytes = Math.floor((first.sampleRate * WAV_PARAGRAPH_PAUSE_MS) / 1000) * blockAlign;
  const parts: Uint8Array[] = [first.pcm];
  let totalPcm = first.pcm.byteLength;

  for (let i = 1; i < chunks.length; i++) {
    const parsed = parseJsWav(chunks[i].bytes);
    if (
      parsed.channels !== first.channels
      || parsed.sampleRate !== first.sampleRate
      || parsed.bitsPerSample !== first.bitsPerSample
    ) {
      throw new Error('章节内包含不同采样率或声道的音频块，无法无损拼接');
    }
    if (chunks[i].pauseBefore && pauseBytes > 0) {
      parts.push(new Uint8Array(pauseBytes));
      totalPcm += pauseBytes;
    }
    parts.push(parsed.pcm);
    totalPcm += parsed.pcm.byteLength;
  }

  const out = new Uint8Array(44 + totalPcm);
  const view = new DataView(out.buffer);
  const writeAscii = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + totalPcm, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, first.channels, true);
  view.setUint32(24, first.sampleRate, true);
  view.setUint32(28, first.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, first.bitsPerSample, true);
  writeAscii(36, 'data');
  view.setUint32(40, totalPcm, true);

  let cursor = 44;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

/** 剥离 MP3 头部的 ID3v2 与尾部的 ID3v1 标签，便于直接拼接音频帧。 */
export function stripMp3TagsJs(bytes: Uint8Array): Uint8Array {
  let start = 0;
  if (bytes.byteLength >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    const size = ((bytes[6] & 0x7f) << 21)
      | ((bytes[7] & 0x7f) << 14)
      | ((bytes[8] & 0x7f) << 7)
      | (bytes[9] & 0x7f);
    const footer = (bytes[5] & 0x10) !== 0 ? 10 : 0;
    const skip = 10 + size + footer;
    if (skip < bytes.byteLength) start = skip;
  }
  let end = bytes.byteLength;
  if (end >= start + 128 && bytes[end - 128] === 0x54 && bytes[end - 127] === 0x41 && bytes[end - 126] === 0x47) {
    end -= 128;
  }
  return bytes.subarray(start, end);
}

/** 顺序连接多段 Uint8Array。 */
export function concatUint8Arrays(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function isWavChunk(item: { bytes: Uint8Array; contentType: string }): boolean {
  const ct = item.contentType.toLowerCase();
  return ct.includes('wav')
    || (item.bytes.byteLength >= 12
      && item.bytes[0] === 0x52 && item.bytes[1] === 0x49 && item.bytes[2] === 0x46 && item.bytes[3] === 0x46
      && item.bytes[8] === 0x57 && item.bytes[9] === 0x41 && item.bytes[10] === 0x56 && item.bytes[11] === 0x45);
}

function isMp3Chunk(item: { bytes: Uint8Array; contentType: string }): boolean {
  const ct = item.contentType.toLowerCase();
  return ct.includes('mpeg') || ct.includes('mp3')
    || (item.bytes.byteLength >= 3 && item.bytes[0] === 0x49 && item.bytes[1] === 0x44 && item.bytes[2] === 0x33)
    || (item.bytes.byteLength >= 2 && item.bytes[0] === 0xff && (item.bytes[1] & 0xe0) === 0xe0);
}

/** 无损拼接单章音频块；支持全 WAV 或全 MP3，混排或未知格式抛错。 */
export function stitchChapterAudioBytes(chunks: readonly AudioStitchChunkInput[]): StitchedChapterAudio {
  if (!chunks.length) throw new Error('章节不包含可导出的音频块');
  const isWav = isWavChunk(chunks[0]);
  if (isWav) {
    if (!chunks.every(isWavChunk)) {
      throw new Error('章节内包含不同格式的音频块，无法无损拼接');
    }
    return {
      bytes: stitchWavBytesJs(chunks.map(c => ({ bytes: c.bytes, pauseBefore: c.pauseBefore }))),
      ext: 'wav',
      mimeType: 'audio/wav'
    };
  }
  if (isMp3Chunk(chunks[0])) {
    if (!chunks.every(c => !isWavChunk(c) && isMp3Chunk(c))) {
      throw new Error('章节内包含不同格式的音频块，无法无损拼接');
    }
    return {
      bytes: concatUint8Arrays(chunks.map(c => stripMp3TagsJs(c.bytes))),
      ext: 'mp3',
      mimeType: 'audio/mpeg'
    };
  }
  throw new Error('当前音频格式暂不支持无损章节拼接导出');
}

/** 生成跨平台安全的导出章节文件名。 */
export function buildExportChapterFileName(chapterIndex: number, chapterTitle: string, ext: string): string {
  return `${String(chapterIndex + 1).padStart(3, '0')}-${chapterTitle.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`;
}
