/// <reference types="vite/client" />
import createEncoder from '@jsquash/webp/codec/enc/webp_enc.js';
import wasmUrl from '@jsquash/webp/codec/enc/webp_enc.wasm?url';
import { defaultOptions } from '@jsquash/webp/meta.js';

self.onmessage = async ({ data }: MessageEvent<ImageData>) => {
  try {
    const encoder = await createEncoder({ locateFile: () => wasmUrl });
    const bytes = encoder.encode(data.data, data.width, data.height, { ...defaultOptions, quality: 85 });
    self.postMessage(bytes?.buffer, { transfer: bytes ? [bytes.buffer] : [] });
  } catch {
    self.postMessage(null);
  }
};
