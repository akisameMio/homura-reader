/* ============================================================================
   HOMURA · 优先级串行任务队列
   ----------------------------------------------------------------------------
   用于将用户主动翻页（high）与后台空闲预加载（low）解耦：
   同一时刻仅执行一个任务，high 任务永远排在 low 任务之前，且支持把已在
   等待队列中的 low 任务按 key 即时提权为 high。
   ========================================================================== */

export type TaskPriority = 'high' | 'low';

interface QueueEntry<T = unknown> {
  key?: string | number;
  priority: TaskPriority;
  task: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

export interface PriorityQueue {
  enqueue<T>(task: () => Promise<T>, priority?: TaskPriority, key?: string | number): Promise<T>;
  promote(key: string | number): boolean;
  readonly pendingCount: number;
}

export function createPriorityQueue(): PriorityQueue {
  const highQueue: QueueEntry[] = [];
  const lowQueue: QueueEntry[] = [];
  let running = false;

  const drain = () => {
    if (running) return;
    const next = highQueue.shift() ?? lowQueue.shift();
    if (!next) return;
    running = true;
    Promise.resolve()
      .then(() => next.task())
      .then(
        value => {
          running = false;
          next.resolve(value);
          drain();
        },
        error => {
          running = false;
          next.reject(error);
          drain();
        }
      );
  };

  return {
    enqueue<T>(task: () => Promise<T>, priority: TaskPriority = 'high', key?: string | number): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const entry: QueueEntry<T> = { key, priority, task, resolve, reject };
        if (priority === 'high') highQueue.push(entry as QueueEntry);
        else lowQueue.push(entry as QueueEntry);
        drain();
      });
    },
    promote(key: string | number): boolean {
      const index = lowQueue.findIndex(entry => entry.key === key);
      if (index === -1) return false;
      const [entry] = lowQueue.splice(index, 1);
      entry.priority = 'high';
      highQueue.push(entry);
      return true;
    },
    get pendingCount() {
      return highQueue.length + lowQueue.length;
    }
  };
}
