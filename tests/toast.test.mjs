import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia, setActivePinia } from 'pinia';
import { TOAST_DEFAULT_DURATIONS, TOAST_MAX_VISIBLE, useToastStore } from '../src/stores/toast.ts';
import { toast } from '../src/services/toast.ts';

function setupPinia() {
  const pinia = createPinia();
  setActivePinia(pinia);
  return useToastStore();
}

test('无活跃 Pinia 时 toast 门面安全降级不抛错', async () => {
  setActivePinia(undefined);
  assert.equal(toast.info('静默提示', { id: 'noop-1' }), 'noop-1');
  assert.equal(toast.update('noop-1', { title: '更新' }), null);
  assert.doesNotThrow(() => toast.dismiss('noop-1'));
  assert.doesNotThrow(() => toast.dismissAll());
  const value = await toast.promise(Promise.resolve(42), {
    loading: '处理中',
    success: '完成',
    error: '失败'
  });
  assert.equal(value, 42);
});

test('默认时长、dismissible 与关闭按钮按类型正确解析', () => {
  const store = setupPinia();
  try {
    const infoId = toast.info('普通信息');
    const successId = toast.success('操作成功');
    const warningId = toast.warning('轻度警告');
    const errorId = toast.error('操作失败');
    const loadingId = toast.loading('同步中');

    // 因为上限为 3，分批验证
    store.dismissAll();
    toast.info('信息', { id: infoId });
    toast.success('成功', { id: successId });
    toast.warning('警告', { id: warningId });
    const byId = new Map(store.items.map(item => [item.id, item]));
    assert.equal(byId.get(infoId).duration, TOAST_DEFAULT_DURATIONS.info);
    assert.equal(byId.get(infoId).dismissible, true);
    assert.equal(byId.get(infoId).showClose, false);
    assert.equal(byId.get(successId).duration, TOAST_DEFAULT_DURATIONS.success);
    assert.equal(byId.get(successId).showClose, false);
    assert.equal(byId.get(warningId).duration, TOAST_DEFAULT_DURATIONS.warning);
    assert.equal(byId.get(warningId).showClose, false);

    store.dismissAll();
    toast.error('失败', { id: errorId });
    toast.loading('同步中', { id: loadingId });
    toast.info('带按钮', { id: 'with-action', action: { label: '重试', onClick: () => {} } });
    const nextById = new Map(store.items.map(item => [item.id, item]));
    assert.equal(nextById.get(errorId).duration, TOAST_DEFAULT_DURATIONS.error);
    assert.equal(nextById.get(errorId).showClose, true);
    assert.equal(nextById.get(loadingId).duration, 0);
    assert.equal(nextById.get(loadingId).dismissible, false);
    assert.equal(nextById.get(loadingId).showClose, false);
    assert.equal(nextById.get('with-action').showClose, true);
  } finally {
    store.dismissAll();
  }
});

test('最多展示 3 条且超出时优先淘汰最早的非持久 Toast', () => {
  const store = setupPinia();
  try {
    toast.loading('后台任务', { id: 'persistent-1' });
    toast.info('消息一', { id: 't1' });
    toast.info('消息二', { id: 't2' });
    toast.info('消息三', { id: 't3' });

    assert.equal(store.items.length, TOAST_MAX_VISIBLE);
    const ids = store.items.map(item => item.id);
    assert.ok(ids.includes('persistent-1'), '持久 loading 提示应被保留');
    assert.ok(!ids.includes('t1'), '最早的非持久提示应被淘汰');
    assert.deepEqual(ids, ['t3', 't2', 'persistent-1']);
  } finally {
    store.dismissAll();
  }
});

test('同 ID 原地更新与 loading -> success 流转自动恢复默认时长和关闭策略', () => {
  const store = setupPinia();
  try {
    const id = toast.loading('正在同步…', { id: 'sync-job' });
    assert.equal(store.items.length, 1);
    assert.equal(store.items[0].version, 1);
    assert.equal(store.items[0].duration, 0);
    assert.equal(store.items[0].dismissible, false);

    toast.update(id, { tone: 'success', title: '同步完成' });
    assert.equal(store.items.length, 1);
    assert.equal(store.items[0].version, 2);
    assert.equal(store.items[0].tone, 'success');
    assert.equal(store.items[0].title, '同步完成');
    assert.equal(store.items[0].duration, TOAST_DEFAULT_DURATIONS.success);
    assert.equal(store.items[0].dismissible, true);
    assert.equal(store.items[0].showClose, false);
  } finally {
    store.dismissAll();
  }
});

test('pause 与 resume 会暂停并在恢复后按剩余时间自动关闭', async () => {
  const store = setupPinia();
  try {
    const id = toast.info('可暂停提示', { duration: 350 });
    await new Promise(resolve => setTimeout(resolve, 120));
    store.pause(id);
    await new Promise(resolve => setTimeout(resolve, 320));
    assert.equal(store.items.length, 1, '暂停期间不应自动关闭');

    store.resume(id);
    await new Promise(resolve => setTimeout(resolve, 340));
    assert.equal(store.items.length, 0, '恢复后应按剩余时长自动关闭');
  } finally {
    store.dismissAll();
  }
});

test('toast.promise 覆盖 loading -> success / error 与返回 null 静默取消', async () => {
  const store = setupPinia();
  try {
    const ok = await toast.promise(Promise.resolve('done'), {
      id: 'p1',
      loading: '执行中…',
      success: val => `已完成：${val}`,
      error: '执行失败'
    });
    assert.equal(ok, 'done');
    assert.equal(store.items[0].id, 'p1');
    assert.equal(store.items[0].tone, 'success');
    assert.equal(store.items[0].title, '已完成：done');

    await assert.rejects(
      toast.promise(Promise.reject(new Error('boom')), {
        id: 'p2',
        loading: '上传中…',
        success: '上传成功',
        error: err => ({ title: '上传失败', description: err.message })
      }),
      /boom/
    );
    const errItem = store.items.find(item => item.id === 'p2');
    assert.equal(errItem.tone, 'error');
    assert.equal(errItem.title, '上传失败');
    assert.equal(errItem.description, 'boom');

    await assert.rejects(
      toast.promise(Promise.reject(new Error('cancelled')), {
        id: 'p3',
        loading: '选择文件中…',
        success: '已选择',
        error: () => null
      }),
      /cancelled/
    );
    assert.equal(store.items.some(item => item.id === 'p3'), false);
  } finally {
    store.dismissAll();
  }
});
