import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildChunkSequenceFrom,
  buildPlaybackChunkFrom,
  classifySpeechRole,
  estimateSegmentWeight,
  extractContextWindow,
  getProviderChunkLimits,
  getProviderChunkOptions,
  getSegmentStartRatio,
  isDialogueLeadIn,
  joinChunkSegments,
  resolveSegmentIndexAtRatio,
  resolveSegmentRoles,
  shouldPauseBetweenChunks
} from '../src/services/ttsChunking.ts';

function seg(index, text, blockIndex = 0, elementTag = 'p') {
  return {
    index,
    chapterIndex: 0,
    text,
    startOffset: index * 10,
    endOffset: index * 10 + text.length,
    blockIndex,
    elementTag
  };
}

test('同自然段短句合并为均衡合成块且跨短段使用换行拼入', () => {
  const segments = [
    seg(0, '天色渐渐暗了下来。', 0),
    seg(1, '风里带着淡淡的潮气。', 0),
    seg(2, '「神啊」', 1),
    seg(3, '他轻声呢喃了一句。', 2),
    seg(4, '「' + '这是一段比较长的内心独白'.repeat(18) + '」', 3)
  ];

  const chunk = buildPlaybackChunkFrom(segments, 0, 0);
  assert.ok(chunk);
  assert.equal(chunk.startSegmentIndex, 0);
  assert.equal(chunk.endSegmentIndex, 3);
  assert.equal(chunk.firstBlockIndex, 0);
  assert.equal(chunk.lastBlockIndex, 2);
  assert.equal(chunk.text, '天色渐渐暗了下来。风里带着淡淡的潮气。\n「神啊」\n他轻声呢喃了一句。');
  assert.equal(chunk.spans.length, 4);
  assert.equal(chunk.spans[0].startRatio, 0);
  assert.equal(chunk.spans[3].endRatio, 1);
});

test('标题标签独立成块且不被并入前后正文', () => {
  const segments = [
    seg(0, '第一章 夜雨', 0, 'h1'),
    seg(1, '雨声敲打着窗棂。', 1, 'p'),
    seg(2, '灯光微微晃动。', 1, 'p'),
    seg(3, '第二节 归途', 2, 'h2')
  ];

  const heading = buildPlaybackChunkFrom(segments, 0, 0);
  assert.equal(heading.startSegmentIndex, 0);
  assert.equal(heading.endSegmentIndex, 0);

  const body = buildPlaybackChunkFrom(segments, 1, 0);
  assert.equal(body.startSegmentIndex, 1);
  assert.equal(body.endSegmentIndex, 2);

  const secondHeading = buildPlaybackChunkFrom(segments, 3, 0);
  assert.equal(secondHeading.startSegmentIndex, 3);
  assert.equal(secondHeading.endSegmentIndex, 3);
});

test('google-translate 使用收紧的 190 字上限，local-qwen3 使用 35-65-95 均衡中短块，enabled=false 回退单句直出', () => {
  const gtLimits = getProviderChunkLimits('google-translate');
  assert.equal(gtLimits.max, 190);
  const qwenLimits = getProviderChunkLimits('local-qwen3');
  assert.deepEqual(qwenLimits, { softMin: 35, target: 65, max: 95 });
  const defaultLimits = getProviderChunkLimits('openai');
  assert.equal(defaultLimits.max, 220);

  const qwenSegs = [
    seg(0, '黑暗中，手机屏幕发着白光。'.repeat(3), 0),
    seg(1, '斗真毫不犹豫地把话讲完。'.repeat(3), 0),
    seg(2, '这听起来就像骑士宣誓。'.repeat(3), 0)
  ];
  const qwenChunk = buildPlaybackChunkFrom(qwenSegs, 0, 0, qwenLimits);
  assert.equal(qwenChunk.endSegmentIndex, 1);

  const longSegs = [
    seg(0, '甲'.repeat(100), 0),
    seg(1, '乙'.repeat(95), 0)
  ];
  const gtChunk = buildPlaybackChunkFrom(longSegs, 0, 0, gtLimits);
  assert.equal(gtChunk.endSegmentIndex, 0);

  const normalChunk = buildPlaybackChunkFrom(longSegs, 0, 0, defaultLimits);
  assert.equal(normalChunk.endSegmentIndex, 1);

  const disabled = buildPlaybackChunkFrom(longSegs, 0, 0, { enabled: false });
  assert.equal(disabled.startSegmentIndex, 0);
  assert.equal(disabled.endSegmentIndex, 0);
});

test('顺序生成不重叠块序列、英文同段补空格与时间轴权重映射', () => {
  const segments = [
    seg(0, 'Hello world.', 0),
    seg(1, 'How are you?', 0),
    seg(2, 'Fine, thank you!', 1)
  ];
  assert.equal(joinChunkSegments(segments.slice(0, 2)), 'Hello world. How are you?');
  assert.ok(estimateSegmentWeight('你好。', true) > estimateSegmentWeight('你好', false));

  const seq = buildChunkSequenceFrom(segments, 0, 0, 3, { softMin: 10, target: 20, max: 30 });
  assert.equal(seq.length, 2);
  assert.equal(seq[0].startSegmentIndex, 0);
  assert.equal(seq[1].startSegmentIndex, seq[0].endSegmentIndex + 1);

  const merged = buildPlaybackChunkFrom(segments, 0, 0);
  assert.equal(resolveSegmentIndexAtRatio(merged, 0), 0);
  assert.equal(resolveSegmentIndexAtRatio(merged, 0.99), 2);
  assert.equal(getSegmentStartRatio(merged, 0), 0);
  assert.ok(getSegmentStartRatio(merged, 1) > 0);
  assert.equal(getSegmentStartRatio(merged, 99), null);
});

test('上下文窗口截取与跨自然段呼吸停顿判定', () => {
  const segments = [
    seg(0, '前一句甲。', 0),
    seg(1, '前一句乙。', 1),
    seg(2, '当前句。', 2),
    seg(3, '后一句甲。', 3),
    seg(4, '后一句乙。', 3)
  ];
  const ctx = extractContextWindow(segments, 2, 2, 200, 120);
  assert.equal(ctx.previousText, '前一句甲。\n前一句乙。');
  assert.equal(ctx.nextText, '后一句甲。后一句乙。');

  const c1 = buildPlaybackChunkFrom(segments, 0, 0, { enabled: false });
  const c2 = buildPlaybackChunkFrom(segments, 1, 0, { enabled: false });
  const c3 = buildPlaybackChunkFrom(segments, 3, 0, { enabled: false });
  const c4 = buildPlaybackChunkFrom(segments, 4, 0, { enabled: false });
  assert.equal(shouldPauseBetweenChunks(c1, c2), true);
  assert.equal(shouldPauseBetweenChunks(c3, c4), false);
  assert.equal(shouldPauseBetweenChunks(null, c1), false);
});

test('角色识别精准区分旁白、引号对话与破折号独白，不误判旁白内短引号词', () => {
  assert.equal(classifySpeechRole('然后，『她』单方面发讯息说道'), 'narration');
  assert.equal(classifySpeechRole('「我决定了」'), 'dialogue');
  assert.equal(classifySpeechRole('「什么」'), 'dialogue');
  assert.equal(classifySpeechRole('——我必须阻止。'), 'monologue');
  assert.equal(classifySpeechRole('——斗真君，我一定会也救你。'), 'monologue');
  assert.equal(classifySpeechRole('斗真毫不犹豫地把话讲完。'), 'narration');
  assert.equal(classifySpeechRole('「你好」他说着转身走了。'), 'narration');

  // 同自然段被拆成两句的长引号对话，整体仍识别为 dialogue
  const multi = [
    seg(0, '「接下来不论发生任何事情，我一定保护你，追随你。', 0),
    seg(1, '我会像奴隶一样为你竭尽全力，直到身体化为灰烬」', 0),
    seg(2, '斗真毫不犹豫地把话讲完。', 1)
  ];
  assert.deepEqual(resolveSegmentRoles(multi), ['dialogue', 'dialogue', 'narration']);
});

test('引语黏连保留旁白与紧邻对话同块；ElevenLabs 按角色边界拆块', () => {
  assert.equal(isDialogueLeadIn('阿黛尔本想抗议，但斗真就像不让他说话一般宣告道'), true);
  assert.equal(isDialogueLeadIn('然后，他补充道：'), true);
  assert.equal(isDialogueLeadIn('窗外下起了大雨。'), false);

  const scene = [
    seg(0, '甲'.repeat(75) + '。', 0),
    seg(1, '斗真就像不让他说话一般宣告道', 1),
    seg(2, '「我决定了」', 2),
    seg(3, '「什么」', 3),
    seg(4, '斗真毫不犹豫地把话讲完。', 4)
  ];

  // 大模型分块在未达 softMin 时会连同引语、台词与收尾旁白一起打包
  const mimoOpts = getProviderChunkOptions('mimo', true);
  const leadInChunk = buildPlaybackChunkFrom(scene, 1, 0, mimoOpts);
  assert.equal(leadInChunk.endSegmentIndex, 4);
  assert.equal(leadInChunk.speechMix, 'mixed');
  assert.equal(leadInChunk.roleSpans.length, 3);
  assert.equal(leadInChunk.roleSpans[0].role, 'narration');
  assert.equal(leadInChunk.roleSpans[1].role, 'dialogue');
  assert.equal(leadInChunk.roleSpans[1].breakBefore, true);
  assert.equal(leadInChunk.roleSpans[2].role, 'narration');
  assert.equal(leadInChunk.roleSpans[2].breakBefore, true);

  // 已达 softMin 后遇到引语「宣告道」仍能黏连紧邻台词，并在台词后自然段断开
  const fullSceneChunk = buildPlaybackChunkFrom(scene, 0, 0, { softMin: 80, target: 160, max: 220 });
  assert.equal(fullSceneChunk.startSegmentIndex, 0);
  assert.equal(fullSceneChunk.endSegmentIndex, 2);

  // ElevenLabs 在角色切换边界主动拆块
  const elOpts = getProviderChunkOptions('elevenlabs', true);
  assert.equal(elOpts.splitOnRoleChange, true);
  const elSeq = buildChunkSequenceFrom(scene, 1, 0, 5, elOpts);
  assert.equal(elSeq[0].speechMix, 'narration');
  assert.equal(elSeq[0].endSegmentIndex, 1);
  assert.equal(elSeq[1].speechMix, 'dialogue');
  assert.equal(elSeq[1].startSegmentIndex, 2);
  assert.equal(elSeq[1].endSegmentIndex, 3);
  assert.equal(elSeq[2].speechMix, 'narration');
  assert.equal(elSeq[2].startSegmentIndex, 4);
});
