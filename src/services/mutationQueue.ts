/* ============================================================================
   HOMURA · 书架写操作互斥队列
   ----------------------------------------------------------------------------
   导入、清空书架等会同时操作 IndexedDB 与原始文件的任务必须串行执行，
   避免清空根目录时误删刚写入的新书，或两批导入互相覆盖落盘状态。
   ========================================================================== */

export function createMutationQueue() {
  let tail = Promise.resolve();

  function runMutation(task: () => any) {
    const current = tail.then(task);
    tail = current.catch(() => {});
    return current;
  }

  runMutation.waitForIdle = function waitForIdle(): Promise<void> {
    return tail.then(() => undefined);
  };

  return runMutation;
}

export const runShelfMutation = createMutationQueue();

export function waitForShelfMutations(): Promise<void> {
  return runShelfMutation.waitForIdle();
}
