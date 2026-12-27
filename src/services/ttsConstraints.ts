/* ============================================================================
   HOMURA · TTS 领域数值约束与默认设置（零运行时依赖叶模块）
   ----------------------------------------------------------------------------
   集中定义语速 / 音调 / 音量 / 超时 / 断点上限与默认设置，供提供商目录、
   HTTP 模板渲染、引擎适配器、仓储与设置界面共享，消除模块循环依赖。
   严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import type { TtsSettings } from './ttsTypes.ts';

export const TTS_RATE_MIN = 0.5;
export const TTS_RATE_MAX = 3.0;
export const TTS_PITCH_MIN = 0.5;
export const TTS_PITCH_MAX = 2.0;
export const TTS_VOLUME_MIN = 0.0;
export const TTS_VOLUME_MAX = 1.0;
export const TTS_TIMEOUT_MIN_MS = 1_000;
export const TTS_TIMEOUT_MAX_MS = 120_000;
export const TTS_TIMEOUT_DEFAULT_MS = 30_000;
export const TTS_BREAKPOINT_LIMIT = 200;

export const DEFAULT_TTS_SETTINGS: Readonly<TtsSettings> = Object.freeze({
  engine: 'system',
  voiceId: '',
  rate: 1.0,
  pitch: 1.0,
  volume: 1.0,
  preferRubyText: false,
  activePresetId: null
});

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function roundTo(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
