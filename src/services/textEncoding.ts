/* ============================================================================
   HOMURA · TXT 编码兼容
   ----------------------------------------------------------------------------
   先识别 BOM 与 UTF-16 零字节特征，再严格验证 UTF-8；旧中文 ANSI 文本
   使用 GB18030 解码，覆盖 GBK / GB2312，无需修改或转存原文件。
   ========================================================================== */

import {
  NativeErrorCode,
  bytesToBase64,
  canUseNativeBridge,
  runNativeWithFallback
} from './nativeRuntime.ts';
import {
  canUseComputeWorker,
  isWorkerInfraError,
  runComputeTask
} from './computeWorkerClient.ts';
import { decodeTxtBytes } from './textEncodingCore.ts';

export { decodeTxtBytes };

// TXT 通常远小于这个值；大文件继续交给 JS，避免 base64 和 IPC 先吃掉内存。
export const NATIVE_TEXT_MAX_BYTES = 8 * 1024 * 1024;
const WORKER_DECODE_MIN_BYTES = 128 * 1024;

const TEXT_FALLBACK_CODES = [
  NativeErrorCode.UNAVAILABLE,
  NativeErrorCode.UNSUPPORTED,
  NativeErrorCode.DISABLED,
  NativeErrorCode.COMMAND_FAILED,
  NativeErrorCode.INVALID_DATA
];

function textFromNativeResult(result: unknown) {
  if (result && typeof result === 'object' && typeof (result as { text?: unknown }).text === 'string') {
    return (result as { text: string }).text;
  }
  return null;
}

// Tauri 环境优先让 Rust 识别编码；没有桥接、文件过大或原生失败时继续使用
// 同步的浏览器解码路径。返回值始终是字符串，调用方不感知后端差异。
export async function decodeTxtBytesAsync(input: Uint8Array | ArrayBuffer) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length === 0) {
    return decodeTxtBytes(bytes);
  }
  if (bytes.length > NATIVE_TEXT_MAX_BYTES || !canUseNativeBridge()) {
    if (canUseComputeWorker() && bytes.length >= WORKER_DECODE_MIN_BYTES) {
      // 复制一份独立缓冲用于零拷贝移交，确保调用方传入的 bytes 不被 detach。
      const copy = bytes.slice();
      try {
        return await runComputeTask('decodeTxt', { bytes: copy }, { transfer: [copy.buffer] });
      } catch (err) {
        if (isWorkerInfraError(err)) {
          return decodeTxtBytes(bytes);
        }
        throw err;
      }
    }
    return decodeTxtBytes(bytes);
  }

  const payload = bytesToBase64(bytes);
  if (payload === null) return decodeTxtBytes(bytes);

  const result = await runNativeWithFallback({
    feature: 'text',
    command: 'decode_text_bytes',
    args: { bytesBase64: payload },
    fallback: () => decodeTxtBytes(bytes),
    fallbackOn: TEXT_FALLBACK_CODES
  });
  return textFromNativeResult(result) ?? decodeTxtBytes(bytes);
}
