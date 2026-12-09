import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import {
  estimateImportEtaSeconds,
  formatEta,
  formatImportBytes,
  importFailureReason,
  importPercent,
  importPhaseLabel,
  importRunningTargetFill,
  importSprintDuration,
  IMPORT_SPRINT_FULL_MS,
  IMPORT_SPRINT_MIN_MS,
  isImportFailureRetryable,
  useImportProgressStore
} from '../src/stores/importProgress.ts';

function createStore() {
  setActivePinia(createPinia());
  return useImportProgressStore();
}

test('导入进度 begin / task / finish 维护任务数与字节数', () => {
  const store = createStore();
  const first = {};
  const second = {};

  store.begin({ total: 2, bytesTotal: 2048, targetLabel: '全部作品' });
  assert.equal(store.status, 'running');
  assert.equal(store.expanded, true);

  store.taskStarted(first, '第一卷.epub');
  store.taskSettled(first, 1024);
  assert.equal(store.done, 1);
  assert.equal(store.bytesDone, 1024);
  assert.equal(store.currentName, '第一卷.epub');

  store.taskStarted(second, '第二卷.epub');
  store.addSaved(1);
  store.taskSettled(second, 1024);
  store.addSaved(1);
  store.finish();

  assert.equal(store.done, 2);
  assert.equal(store.saved, 2);
  assert.equal(store.percent, 100);
  assert.equal(store.status, 'done');
  assert.ok(store.finishedAt > 0);
});

test('running 阶段百分比封顶 99，finish 后才到 100', () => {
  assert.equal(importPercent({ status: 'running', total: 40, done: 39 }), 97);
  assert.equal(importPercent({ status: 'running', total: 40, done: 40 }), 99);
  assert.equal(importPercent({ status: 'done', total: 40, done: 40 }), 100);
  assert.equal(importPercent({ status: 'cancelled', total: 40, done: 40 }), 100);
  assert.equal(importPercent({ status: 'cancelled', total: 40, done: 20 }), 50);
});

test('书架占位保留到保存、跳过或失败，结束时清空剩余占位', () => {
  const store = createStore();
  store.begin({ total: 5, skipped: 2 });
  assert.equal(store.pending, 5);

  store.taskSettled({}, 100);
  assert.equal(store.pending, 5);
  store.addSaved(2);
  store.addSkipped();
  store.recordFailure({ name: '损坏的作品' });
  assert.equal(store.pending, 1);

  store.requestCancel();
  store.finish();
  assert.equal(store.pending, 0);
  store.dismiss();
  store.begin({ total: 1 });
  assert.equal(store.pending, 1);
});

test('ETA 按整批吞吐估算，自动折算并发，done 小于 2 时不显示', () => {
  assert.equal(estimateImportEtaSeconds({ total: 20, done: 1, elapsedMs: 1000 }), null);
  assert.equal(estimateImportEtaSeconds({ total: 20, done: 5, elapsedMs: 5000 }), 15);
  assert.equal(estimateImportEtaSeconds({ total: 20, done: 5, elapsedMs: 0 }), null);
  assert.equal(formatEta(15), '约 15 秒');
  assert.equal(formatEta(125), '约 2 分 5 秒');
  assert.equal(formatImportBytes(90_596_966), '86.4 MB');
  assert.equal(formatImportBytes(1_138_166_333), '1.06 GB');
  assert.equal(formatImportBytes(1_181_116_006), '1.10 GB');
});

test('取消门闩只标记请求，finish 落为 cancelled', () => {
  const store = createStore();
  store.begin({ total: 4 });
  store.taskStarted({}, 'a.epub');
  store.taskSettled({}, 10);
  store.requestCancel();

  assert.equal(store.cancelRequested, true);
  assert.equal(store.status, 'running');
  assert.equal(store.percent, 25);

  store.finish();
  assert.equal(store.status, 'cancelled');
  assert.equal(store.saved, 0);
  assert.equal(store.done, 1);
});

test('失败记录汇总原因并收集整组重试文件', () => {
  const store = createStore();
  const pageOne = { name: '01.jpg' };
  const pageTwo = { name: '02.jpg' };
  store.begin({ total: 5 });
  store.recordFailure({
    name: '图片目录',
    reason: '目录内有损坏图片',
    kind: 'images',
    files: [pageOne, pageTwo]
  });

  assert.equal(store.failed, 1);
  assert.equal(store.failures[0].reason, '目录内有损坏图片');
  assert.deepEqual(store.retryFiles, [pageOne, pageTwo]);
  assert.equal(store.canRetry, true);
});

test('phase 文案覆盖读取、解析、封面、保存与确认', () => {
  assert.equal(importPhaseLabel('read'), '读取');
  assert.equal(importPhaseLabel('parse'), '解析');
  assert.equal(importPhaseLabel('cover'), '生成封面');
  assert.equal(importPhaseLabel('save'), '保存');
  assert.equal(importPhaseLabel('confirm'), '等待确认');
  assert.equal(importPhaseLabel('unknown'), '读取');
});

test('失败原因把常见压缩包错误转成中文短句并清理原生错误码前缀', () => {
  assert.equal(
    importFailureReason(new Error("Can't find end of central directory : is this a zip file ?")),
    '文件不是有效的 EPUB 压缩包'
  );
  assert.equal(importFailureReason({ code: 'NATIVE_SECURITY_LIMIT' }), '文件触发原生安全限制');
  assert.equal(importFailureReason({
    code: 'NATIVE_LIMIT_EXCEEDED',
    message: 'NATIVE_LIMIT_EXCEEDED: 单个压缩包超过 16 GiB'
  }), '单个压缩包超过 16 GiB');
  assert.equal(importFailureReason({
    code: 'NATIVE_INVALID_DATA',
    message: 'NATIVE_INVALID_DATA: 无法读取导入的文件内容'
  }), '无法读取导入的文件内容');
  assert.equal(
    importFailureReason('NATIVE_INVALID_DATA: 无法读取导入的文件内容'),
    '无法读取导入的文件内容'
  );
});

test('并发记录失败项按原始任务顺序稳定排列', () => {
  const store = createStore();
  const firstFile = { name: 'first.epub' };
  const secondFile = { name: 'second.epub' };
  store.begin({ total: 2 });
  store.recordFailure({ name: '第二本', reason: '失败', files: [secondFile], order: 1 });
  store.recordFailure({ name: '第一本', reason: '失败', files: [firstFile], order: 0 });

  assert.deepEqual(store.failures.map(item => item.name), ['第一本', '第二本']);
  assert.deepEqual(store.retryFiles, [firstFile, secondFile]);
});

test('确定性不可恢复错误不进入重试列表，retryCount 随重试递增', () => {
  const store = createStore();
  const badPdf = { name: 'bad.pdf' };
  const transient = { name: 'flaky.epub' };
  assert.equal(isImportFailureRetryable({ code: 'NATIVE_SECURITY_LIMIT', message: 'Security limit reached' }), false);
  assert.equal(isImportFailureRetryable('NATIVE_LIMIT_EXCEEDED: 上限に達しました'), false);

  store.begin({ total: 1 });
  store.recordFailure({ name: '损坏格式', reason: '不支持的导入文件格式', files: [badPdf] });
  store.finish();
  assert.equal(store.hasFailures, true);
  assert.equal(store.canRetry, false);
  assert.equal(store.retryFiles.length, 0);

  store.begin({ total: 1, retry: true });
  store.recordFailure({ name: '临时失败', reason: '无法读取这个文件', files: [transient] });
  store.finish();
  assert.equal(store.retryCount, 1);
  assert.equal(store.canRetry, true);
  assert.deepEqual(store.retryFiles, [transient]);
});

test('dismiss 只能在完成或取消后清空状态', () => {
  const store = createStore();
  store.begin({ total: 3 });
  store.dismiss();
  assert.equal(store.status, 'running');

  store.finish();
  store.dismiss();
  assert.equal(store.status, 'idle');
  assert.equal(store.total, 0);
  assert.equal(store.expanded, false);
  assert.equal(store.failures.length, 0);
});

test('运行目标进度随阶段单调递增，完成冲刺时长保证从 0 到 100 完整播放', () => {
  const read = importRunningTargetFill({ total: 1, done: 0, phase: 'read', elapsedMs: 0 });
  const parse = importRunningTargetFill({ total: 1, done: 0, phase: 'parse', elapsedMs: 200 });
  const save = importRunningTargetFill({ total: 1, done: 0, phase: 'save', elapsedMs: 400 });
  assert.ok(read > 0 && read < parse && parse < save && save <= 0.98);
  assert.equal(importSprintDuration(0), IMPORT_SPRINT_FULL_MS);
  assert.equal(importSprintDuration(0.95), IMPORT_SPRINT_MIN_MS);
});

test('原位重试队列逐项同步 queued / running / saved / skipped / failed 状态并在新导入或关闭后清空', () => {
  const store = createStore();
  const task0 = { order: 0 };
  const task1 = { order: 1 };
  const task2 = { order: 2 };

  store.begin({
    total: 3,
    retry: true,
    retryItems: [
      { order: 0, name: '第一卷.epub' },
      { order: 1, name: '第二卷.epub' },
      { order: 2, name: '第三卷.epub' }
    ]
  });

  assert.deepEqual(
    store.retryItems.map(item => [item.order, item.name, item.status]),
    [
      [0, '第一卷.epub', 'queued'],
      [1, '第二卷.epub', 'queued'],
      [2, '第三卷.epub', 'queued']
    ]
  );

  store.taskStarted(task0, '第一卷.epub');
  assert.equal(store.retryItems[0].status, 'running');
  store.addSaved(1, 0);
  assert.equal(store.retryItems[0].status, 'saved');

  store.taskStarted(task1, '第二卷.epub');
  store.addSkipped(1, 1);
  assert.equal(store.retryItems[1].status, 'skipped');

  store.taskStarted(task2, '第三卷.epub');
  store.recordFailure({ name: '第三卷.epub', reason: '无法读取这个文件', order: 2 });
  assert.equal(store.retryItems[2].status, 'failed');
  assert.equal(store.retryItems[2].reason, '无法读取这个文件');

  store.finish();
  store.dismiss();
  assert.equal(store.retryItems.length, 0);

  store.begin({ total: 1 });
  assert.equal(store.retryItems.length, 0);
});
