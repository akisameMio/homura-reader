/* ============================================================================
   HOMURA · TTS 合成块合并、角色识别与时间轴权重估算（纯函数模块）
   ----------------------------------------------------------------------------
   将细碎的单句 TtsSegment[] 在不破坏原句索引的前提下按均衡目标长度打包成更
   连贯的合成块 TtsPlaybackChunk：
   - 识别旁白（narration）、引号对话（dialogue）与破折号独白（monologue），
     同时保护夹杂在旁白句中的短引号强调词（如「然后，『她』发讯息说道」）；
   - 优先同自然段合并，未达软下限或引语紧接对话时允许跨短段用 '\n' 黏连；
   - 对 ElevenLabs 等需要按块切声学参数的引擎支持 splitOnRoleChange 拆块；
   - 按字数 + 标点/换段停顿权重为块内各句生成归一化时间轴，供逐句高亮推进与
     块内瞬时 seek 使用。
   严禁引入 vue / pinia。
   ========================================================================== */

import type {
  TtsChunkRoleSpan,
  TtsChunkSpeechMix,
  TtsProviderType,
  TtsSegment,
  TtsSpeechRole
} from './ttsTypes.ts';

export const TTS_CHUNK_SOFT_MIN = 90;
export const TTS_CHUNK_TARGET_LEN = 180;
export const TTS_CHUNK_MAX_LEN = 220;
export const TTS_INTER_PARAGRAPH_PAUSE_MS = 160;

export interface TtsChunkOptions {
  enabled?: boolean;
  softMin?: number;
  target?: number;
  max?: number;
  splitOnRoleChange?: boolean;
}

export interface TtsChunkLimits {
  softMin: number;
  target: number;
  max: number;
}

export interface TtsChunkSegmentSpan {
  segmentIndex: number;
  text: string;
  blockIndex: number;
  role: TtsSpeechRole;
  startRatio: number;
  endRatio: number;
}

export interface TtsPlaybackChunk {
  id: string;
  chapterIndex: number;
  startSegmentIndex: number;
  endSegmentIndex: number;
  text: string;
  firstBlockIndex: number;
  lastBlockIndex: number;
  speechMix: TtsChunkSpeechMix;
  roleSpans: TtsChunkRoleSpan[];
  spans: TtsChunkSegmentSpan[];
}

export interface TtsChunkContextWindow {
  previousText: string;
  nextText: string;
}

const HEADING_TAGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const STRONG_PAUSE_RE = /[。！？!?；;]/g;
const MEDIUM_PAUSE_RE = /[，,、：:—–]/g;
const ASCII_WORD_TAIL_RE = /[A-Za-z0-9,;:!?.'")]$/;
const ASCII_WORD_HEAD_RE = /^[A-Za-z0-9"'(]/;
const MONOLOGUE_LEAD_RE = /^(?:——|──|――|--)\s*\S/;
const TRAILING_PUNCT_RE = /[。！？!?；;，,、.\s]+$/;
const DIALOGUE_LEAD_VERB_RE = /(?:说道|问道|宣告道|喊道|笑道|答道|低声道|轻声道|呢喃道|怒道|叹道|叫道|吼道|冷冷道|补充道|继续道|接话道|开口道|回应道|提醒道|警告道|解释道|吐槽道|喃喃道|说|问)$/;
const TERMINAL_PUNCT_RE = /[。！？!?；;]$/;
const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['‘', '’'],
  ['"', '"']
];

function isHeadingSegment(segment: TtsSegment): boolean {
  const tag = String(segment.elementTag || '').toLowerCase();
  return HEADING_TAGS.has(tag);
}

function isFullyWrappedByQuotes(text: string): boolean {
  if (text.length < 2) return false;
  for (const [open, close] of QUOTE_PAIRS) {
    if (!text.startsWith(open) || !text.endsWith(close)) continue;
    if (open === close) {
      const firstClose = text.indexOf(close, 1);
      if (firstClose === text.length - 1) return true;
      continue;
    }
    let depth = 0;
    let closedEarly = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === open) depth++;
      else if (ch === close) {
        depth--;
        if (depth === 0 && i < text.length - 1) {
          closedEarly = true;
          break;
        }
      }
    }
    if (!closedEarly && depth === 0) return true;
  }
  return false;
}

/** 识别单句的朗读角色：旁白 / 引号对话 / 破折号独白。 */
export function classifySpeechRole(text: string): TtsSpeechRole {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return 'narration';
  if (MONOLOGUE_LEAD_RE.test(trimmed)) return 'monologue';
  if (isFullyWrappedByQuotes(trimmed)) return 'dialogue';
  return 'narration';
}

/**
 * 结合自然段整体包裹关系判定每个句段的角色：
 * 若同一 blockIndex 的合并文本整体被引号包裹（如跨多句的长台词），
 * 段内所有切分句均识别为 'dialogue'。
 */
export function resolveSegmentRoles(segments: readonly TtsSegment[]): TtsSpeechRole[] {
  const roles: TtsSpeechRole[] = new Array(segments.length).fill('narration');
  let i = 0;
  while (i < segments.length) {
    const blockIdx = segments[i].blockIndex;
    let j = i + 1;
    while (j < segments.length && segments[j].blockIndex === blockIdx) {
      j++;
    }
    const group = segments.slice(i, j);
    if (group.length > 1) {
      const combined = joinChunkSegments(group);
      if (isFullyWrappedByQuotes(combined)) {
        for (let k = i; k < j; k++) roles[k] = 'dialogue';
        i = j;
        continue;
      }
    }
    for (let k = i; k < j; k++) {
      roles[k] = classifySpeechRole(segments[k].text);
    }
    i = j;
  }
  return roles;
}

/** 判定旁白末尾是否明显引出紧随其后的对话行（如冒号、宣告道/说道或未完句）。 */
export function isDialogueLeadIn(text: string): boolean {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return false;
  if (trimmed.endsWith('：') || trimmed.endsWith(':')) return true;
  const stripped = trimmed.replace(TRAILING_PUNCT_RE, '');
  if (DIALOGUE_LEAD_VERB_RE.test(stripped)) return true;
  return !TERMINAL_PUNCT_RE.test(trimmed);
}

/** 按提供商单次请求限制返回分块长度预算。 */
export function getProviderChunkLimits(providerType?: TtsProviderType): TtsChunkLimits {
  if (providerType === 'local-qwen3') {
    return { softMin: 35, target: 65, max: 95 };
  }
  if (providerType === 'google-translate') {
    return { softMin: 70, target: 150, max: 190 };
  }
  return {
    softMin: TTS_CHUNK_SOFT_MIN,
    target: TTS_CHUNK_TARGET_LEN,
    max: TTS_CHUNK_MAX_LEN
  };
}

/** 返回含角色切分策略在内的提供商分块选项。 */
export function getProviderChunkOptions(
  providerType?: TtsProviderType,
  enabled = true
): TtsChunkOptions {
  return {
    enabled,
    ...getProviderChunkLimits(providerType),
    splitOnRoleChange: providerType === 'elevenlabs'
  };
}

/** 估算单句在合成音频中的相对时长权重（字数 + 标点与换段停顿）。 */
export function estimateSegmentWeight(text: string, followedByParagraphBreak: boolean): number {
  const normalized = String(text ?? '').trim();
  if (!normalized) return 1;
  const strongCount = (normalized.match(STRONG_PAUSE_RE) || []).length;
  const mediumCount = (normalized.match(MEDIUM_PAUSE_RE) || []).length;
  const breakBonus = followedByParagraphBreak ? 4.5 : 0;
  return Math.max(1, normalized.length + strongCount * 3.5 + mediumCount * 1.8 + breakBonus);
}

/**
 * 将连续句段拼接为合成文本：
 * - 同自然段内按中/英相邻规则决定是否补空格；
 * - 跨自然段使用换行符 '\n' 保留轻微语义停顿。
 */
export function joinChunkSegments(segments: readonly TtsSegment[]): string {
  if (!segments.length) return '';
  let out = segments[0].text.trim();
  let prevBlock = segments[0].blockIndex;
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i];
    const part = seg.text.trim();
    if (!part) continue;
    if (!out) {
      out = part;
      prevBlock = seg.blockIndex;
      continue;
    }
    if (seg.blockIndex !== prevBlock) {
      out += `\n${part}`;
    } else if (ASCII_WORD_TAIL_RE.test(out) && ASCII_WORD_HEAD_RE.test(part)) {
      out += ` ${part}`;
    } else {
      out += part;
    }
    prevBlock = seg.blockIndex;
  }
  return out;
}

function summarizeSpeechMix(roles: readonly TtsSpeechRole[]): TtsChunkSpeechMix {
  if (!roles.length) return 'narration';
  const first = roles[0];
  return roles.every(role => role === first) ? first : 'mixed';
}

function buildRoleSpans(
  grouped: readonly TtsSegment[],
  groupedRoles: readonly TtsSpeechRole[]
): TtsChunkRoleSpan[] {
  const spans: TtsChunkRoleSpan[] = [];
  for (let i = 0; i < grouped.length; i++) {
    const seg = grouped[i];
    const text = seg.text.trim();
    if (!text) continue;
    const role = groupedRoles[i];
    const prevSeg = i > 0 ? grouped[i - 1] : null;
    const crossesParagraph = Boolean(prevSeg && prevSeg.blockIndex !== seg.blockIndex);
    const lastSpan = spans[spans.length - 1];
    if (lastSpan && lastSpan.role === role) {
      if (crossesParagraph) {
        lastSpan.text += `\n${text}`;
      } else if (ASCII_WORD_TAIL_RE.test(lastSpan.text) && ASCII_WORD_HEAD_RE.test(text)) {
        lastSpan.text += ` ${text}`;
      } else {
        lastSpan.text += text;
      }
    } else {
      spans.push({
        role,
        text,
        ...(crossesParagraph ? { breakBefore: true } : {})
      });
    }
  }
  return spans;
}

function buildSpans(
  grouped: readonly TtsSegment[],
  groupedRoles: readonly TtsSpeechRole[]
): TtsChunkSegmentSpan[] {
  if (!grouped.length) return [];
  if (grouped.length === 1) {
    return [{
      segmentIndex: grouped[0].index,
      text: grouped[0].text,
      blockIndex: grouped[0].blockIndex,
      role: groupedRoles[0],
      startRatio: 0,
      endRatio: 1
    }];
  }

  const weights = grouped.map((seg, idx) => {
    const next = grouped[idx + 1];
    const followedByBreak = Boolean(next && next.blockIndex !== seg.blockIndex);
    return estimateSegmentWeight(seg.text, followedByBreak);
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0) || grouped.length;

  const spans: TtsChunkSegmentSpan[] = [];
  let acc = 0;
  for (let i = 0; i < grouped.length; i++) {
    const seg = grouped[i];
    const startRatio = i === 0 ? 0 : acc / totalWeight;
    acc += weights[i];
    const endRatio = i === grouped.length - 1 ? 1 : acc / totalWeight;
    spans.push({
      segmentIndex: seg.index,
      text: seg.text,
      blockIndex: seg.blockIndex,
      role: groupedRoles[i],
      startRatio,
      endRatio
    });
  }
  return spans;
}

function makeChunkId(chapterIndex: number, startSeg: number, endSeg: number): string {
  return `c${chapterIndex}:${startSeg}-${endSeg}`;
}

/** 从指定句索引开始打包一个连续的合成播放块。 */
export function buildPlaybackChunkFrom(
  segments: readonly TtsSegment[],
  startIdx: number,
  chapterIndex: number,
  options: TtsChunkOptions = {}
): TtsPlaybackChunk | null {
  if (!segments.length || startIdx < 0 || startIdx >= segments.length) return null;

  const allRoles = resolveSegmentRoles(segments);
  const first = segments[startIdx];
  const firstRole = allRoles[startIdx];
  const enabled = options.enabled !== false;
  if (!enabled || isHeadingSegment(first)) {
    return {
      id: makeChunkId(chapterIndex, startIdx, startIdx),
      chapterIndex,
      startSegmentIndex: startIdx,
      endSegmentIndex: startIdx,
      text: first.text.trim(),
      firstBlockIndex: first.blockIndex,
      lastBlockIndex: first.blockIndex,
      speechMix: firstRole,
      roleSpans: buildRoleSpans([first], [firstRole]),
      spans: buildSpans([first], [firstRole])
    };
  }

  const maxLen = Math.max(20, Math.floor(options.max ?? TTS_CHUNK_MAX_LEN));
  const targetLen = Math.max(10, Math.min(maxLen, Math.floor(options.target ?? TTS_CHUNK_TARGET_LEN)));
  const softMin = Math.max(10, Math.min(targetLen, Math.floor(options.softMin ?? TTS_CHUNK_SOFT_MIN)));
  const splitOnRoleChange = options.splitOnRoleChange === true;

  const grouped: TtsSegment[] = [first];
  const groupedRoles: TtsSpeechRole[] = [firstRole];
  let currentText = first.text.trim();
  let lastBlock = first.blockIndex;
  let lastRole = firstRole;
  let lastSegText = first.text.trim();
  let endIdx = startIdx;

  for (let i = startIdx + 1; i < segments.length; i++) {
    const candidate = segments[i];
    if (isHeadingSegment(candidate)) break;

    const candidateText = candidate.text.trim();
    if (!candidateText) continue;

    const candidateRole = allRoles[i];
    if (splitOnRoleChange && candidateRole !== lastRole) break;

    const crossesParagraph = candidate.blockIndex !== lastBlock;
    const separator = crossesParagraph
      ? '\n'
      : (ASCII_WORD_TAIL_RE.test(currentText) && ASCII_WORD_HEAD_RE.test(candidateText) ? ' ' : '');
    const nextLength = currentText.length + separator.length + candidateText.length;

    if (nextLength > maxLen) break;

    const keepLeadInDialogue = !splitOnRoleChange
      && lastRole === 'narration'
      && candidateRole === 'dialogue'
      && isDialogueLeadIn(lastSegText);

    if (crossesParagraph) {
      // 已达软下限时优先保持自然段边界；但若为引语紧接对话，则保留同块上下文演播
      if (currentText.length >= softMin && !keepLeadInDialogue) break;
    } else if (currentText.length >= targetLen) {
      break;
    }

    grouped.push(candidate);
    groupedRoles.push(candidateRole);
    currentText += separator + candidateText;
    lastBlock = candidate.blockIndex;
    lastRole = candidateRole;
    lastSegText = candidateText;
    endIdx = i;
  }

  return {
    id: makeChunkId(chapterIndex, startIdx, endIdx),
    chapterIndex,
    startSegmentIndex: startIdx,
    endSegmentIndex: endIdx,
    text: currentText,
    firstBlockIndex: first.blockIndex,
    lastBlockIndex: lastBlock,
    speechMix: summarizeSpeechMix(groupedRoles),
    roleSpans: buildRoleSpans(grouped, groupedRoles),
    spans: buildSpans(grouped, groupedRoles)
  };
}

/** 顺序生成最多 count 个不重叠的后续合成块（供 HTTP 预缓冲队列使用）。 */
export function buildChunkSequenceFrom(
  segments: readonly TtsSegment[],
  startIdx: number,
  chapterIndex: number,
  count: number,
  options: TtsChunkOptions = {}
): TtsPlaybackChunk[] {
  const chunks: TtsPlaybackChunk[] = [];
  let cursor = startIdx;
  const limit = Math.max(0, Math.floor(count));
  while (chunks.length < limit && cursor < segments.length) {
    const chunk = buildPlaybackChunkFrom(segments, cursor, chapterIndex, options);
    if (!chunk) break;
    chunks.push(chunk);
    cursor = chunk.endSegmentIndex + 1;
  }
  return chunks;
}

/** 截取同章前后文窗口，供 ElevenLabs / MiMo 等上下文接口使用。 */
export function extractContextWindow(
  segments: readonly TtsSegment[],
  startSegmentIndex: number,
  endSegmentIndex: number,
  prevMaxChars = 200,
  nextMaxChars = 120
): TtsChunkContextWindow {
  let previousText = '';
  if (prevMaxChars > 0 && startSegmentIndex > 0) {
    const prevSlice = segments.slice(Math.max(0, startSegmentIndex - 8), startSegmentIndex);
    const joinedPrev = joinChunkSegments(prevSlice);
    previousText = joinedPrev.length > prevMaxChars
      ? joinedPrev.slice(joinedPrev.length - prevMaxChars).trimStart()
      : joinedPrev;
  }

  let nextText = '';
  if (nextMaxChars > 0 && endSegmentIndex + 1 < segments.length) {
    const nextSlice = segments.slice(endSegmentIndex + 1, Math.min(segments.length, endSegmentIndex + 9));
    const joinedNext = joinChunkSegments(nextSlice);
    nextText = joinedNext.length > nextMaxChars
      ? joinedNext.slice(0, nextMaxChars).trimEnd()
      : joinedNext;
  }

  return { previousText, nextText };
}

/** 根据归一化播放进度 [0, 1] 映射块内当前朗读句索引。 */
export function resolveSegmentIndexAtRatio(chunk: TtsPlaybackChunk, progressRatio: number): number {
  if (!chunk.spans.length) return chunk.startSegmentIndex;
  const ratio = Number.isFinite(progressRatio) ? Math.min(1, Math.max(0, progressRatio)) : 0;
  for (let i = 0; i < chunk.spans.length; i++) {
    const span = chunk.spans[i];
    if (ratio < span.endRatio || i === chunk.spans.length - 1) {
      return span.segmentIndex;
    }
  }
  return chunk.spans[chunk.spans.length - 1].segmentIndex;
}

/** 获取指定句索引在当前块内的归一化起始位置（不在块内返回 null）。 */
export function getSegmentStartRatio(chunk: TtsPlaybackChunk, segmentIndex: number): number | null {
  const span = chunk.spans.find(item => item.segmentIndex === segmentIndex);
  return span ? span.startRatio : null;
}

/** 按指定句索引闭区间 [startIdx, endIdx] 重建完整播放块（用于对齐已落盘有声书块与句内 Seek）。 */
export function buildPlaybackChunkForRange(
  segments: readonly TtsSegment[],
  startIdx: number,
  endIdx: number,
  chapterIndex: number
): TtsPlaybackChunk | null {
  if (!segments.length) return null;
  const clampedStart = Math.max(0, Math.floor(startIdx));
  const clampedEnd = Math.min(segments.length - 1, Math.floor(endIdx));
  if (clampedStart > clampedEnd) return null;

  const allRoles = resolveSegmentRoles(segments);
  const grouped: TtsSegment[] = [];
  const groupedRoles: TtsSpeechRole[] = [];
  let currentText = '';
  let lastBlock = segments[clampedStart].blockIndex;

  for (let i = clampedStart; i <= clampedEnd; i++) {
    const candidate = segments[i];
    const candidateText = candidate.text.trim();
    if (!candidateText) continue;
    if (!grouped.length) {
      currentText = candidateText;
      lastBlock = candidate.blockIndex;
    } else {
      const crossesParagraph = candidate.blockIndex !== lastBlock;
      const separator = crossesParagraph
        ? '\n'
        : (ASCII_WORD_TAIL_RE.test(currentText) && ASCII_WORD_HEAD_RE.test(candidateText) ? ' ' : '');
      currentText += separator + candidateText;
      lastBlock = candidate.blockIndex;
    }
    grouped.push(candidate);
    groupedRoles.push(allRoles[i]);
  }

  if (!grouped.length) return null;
  return {
    id: makeChunkId(chapterIndex, clampedStart, clampedEnd),
    chapterIndex,
    startSegmentIndex: clampedStart,
    endSegmentIndex: clampedEnd,
    text: currentText,
    firstBlockIndex: grouped[0].blockIndex,
    lastBlockIndex: grouped[grouped.length - 1].blockIndex,
    speechMix: summarizeSpeechMix(groupedRoles),
    roleSpans: buildRoleSpans(grouped, groupedRoles),
    spans: buildSpans(grouped, groupedRoles)
  };
}

/** 判定两块衔接处是否属于同章跨自然段（需要插入轻柔呼吸停顿）。 */
export function shouldPauseBetweenChunks(
  prevChunk: TtsPlaybackChunk | null,
  nextChunk: TtsPlaybackChunk | null
): boolean {
  if (!prevChunk || !nextChunk) return false;
  if (prevChunk.chapterIndex !== nextChunk.chapterIndex) return false;
  return prevChunk.lastBlockIndex !== nextChunk.firstBlockIndex;
}
