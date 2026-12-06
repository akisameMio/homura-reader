/* ============================================================================
   HOMURA · Web Worker 池调度客户端
   ----------------------------------------------------------------------------
   管理计算池（compute.worker）与封面缩略图池（thumb.worker）：
   - 懒启动：首次派发任务时才创建 Worker；
   - 最小负载调度：所有活跃 Worker 均有在途任务且未达上限时再扩容；
   - 空闲自动回收：全部在途任务清空后按超时自动 terminate；
   - 故障隔离：运行时 error / messageerror 仅销毁坏掉的 Worker 并向当前任务
     抛 WorkerInfraError，构造函数同步失败才永久禁用该池。
   ========================================================================== */

import {
  WorkerInfraError,
  deserializeWorkerError,
  type ComputeTaskMap,
  type ImageEncodeInput,
  type ImageEncodeOutput,
  type ThumbTaskInput,
  type ThumbTaskOutput,
  type ThumbWorkerRequest,
  type WorkerRequest,
  type WorkerResponse
} from './workerProtocol.ts';

export type WorkerEventListener = (event: {
  data?: unknown;
  message?: unknown;
  error?: unknown;
}) => void;

export interface WorkerLike {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(
    type: 'message' | 'error' | 'messageerror',
    listener: WorkerEventListener
  ): void;
  removeEventListener(
    type: 'message' | 'error' | 'messageerror',
    listener: WorkerEventListener
  ): void;
  terminate(): void;
}

interface PendingTask {
  id: number;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  cleanupAbort: () => void;
}

interface WorkerEntry {
  worker: WorkerLike;
  pending: Map<number, PendingTask>;
  idleTimer: ReturnType<typeof setTimeout> | null;
  onMessage: WorkerEventListener;
  onError: WorkerEventListener;
  onMessageError: WorkerEventListener;
}

interface WorkerPoolConfig {
  getMaxWorkers: () => number;
  idleTimeoutMs: number;
  defaultFactory: () => WorkerLike;
}

function createAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') {
    return reason;
  }
  if (typeof DOMException === 'function') {
    return new DOMException('Aborted', 'AbortError');
  }
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

class WorkerPool {
  private readonly getMaxWorkers: () => number;
  private readonly idleTimeoutMs: number;
  private readonly defaultFactory: () => WorkerLike;
  private customFactory: (() => WorkerLike) | null = null;
  private readonly workers: WorkerEntry[] = [];
  private disabled = false;
  private nextTaskId = 0;

  constructor(config: WorkerPoolConfig) {
    this.getMaxWorkers = config.getMaxWorkers;
    this.idleTimeoutMs = config.idleTimeoutMs;
    this.defaultFactory = config.defaultFactory;
  }

  hasCustomFactory(): boolean {
    return this.customFactory !== null;
  }

  canUse(): boolean {
    if (this.disabled) return false;
    if (this.customFactory !== null) return true;
    return typeof Worker !== 'undefined';
  }

  setFactoryForTest(factory: (() => WorkerLike) | null): void {
    this.reset(false);
    this.customFactory = factory;
  }

  reset(clearFactory = true): void {
    const active = [...this.workers];
    for (const entry of active) {
      this.failWorker(entry, 'Worker pool reset');
    }
    this.workers.length = 0;
    this.disabled = false;
    this.nextTaskId = 0;
    if (clearFactory) {
      this.customFactory = null;
    }
  }

  execute<TResult>(
    buildMessage: (id: number) => unknown,
    options?: { transfer?: Transferable[]; signal?: AbortSignal }
  ): Promise<TResult> {
    if (options?.signal?.aborted) {
      return Promise.reject(createAbortError(options.signal.reason));
    }
    if (this.disabled) {
      return Promise.reject(new WorkerInfraError('Worker pool is disabled'));
    }

    let entry: WorkerEntry;
    try {
      entry = this.pickWorker();
    } catch (err) {
      return Promise.reject(
        err instanceof WorkerInfraError ? err : new WorkerInfraError(String(err))
      );
    }

    this.clearIdleTimer(entry);
    const id = ++this.nextTaskId;
    const message = buildMessage(id);

    return new Promise<TResult>((resolve, reject) => {
      const signal = options?.signal;
      let abortHandler: (() => void) | null = null;

      const cleanupAbort = () => {
        if (signal && abortHandler) {
          signal.removeEventListener('abort', abortHandler);
          abortHandler = null;
        }
      };

      const task: PendingTask = {
        id,
        resolve: resolve as (value: unknown) => void,
        reject,
        cleanupAbort
      };

      if (signal) {
        abortHandler = () => {
          if (!entry.pending.delete(id)) return;
          cleanupAbort();
          if (entry.pending.size === 0 && this.workers.includes(entry)) {
            this.scheduleIdleTimer(entry);
          }
          reject(createAbortError(signal.reason));
        };
        signal.addEventListener('abort', abortHandler, { once: true });
      }

      entry.pending.set(id, task);

      try {
        const transfer = options?.transfer;
        if (transfer && transfer.length > 0) {
          entry.worker.postMessage(message, transfer);
        } else {
          entry.worker.postMessage(message);
        }
      } catch (err) {
        if (entry.pending.delete(id)) {
          cleanupAbort();
          if (entry.pending.size === 0 && this.workers.includes(entry)) {
            this.scheduleIdleTimer(entry);
          }
          const detail = err instanceof Error ? err.message : String(err);
          reject(new WorkerInfraError(`Worker postMessage failed: ${detail}`));
        }
      }
    });
  }

  private pickWorker(): WorkerEntry {
    const maxWorkers = Math.max(1, this.getMaxWorkers());
    let leastLoaded: WorkerEntry | null = null;

    for (const entry of this.workers) {
      if (!leastLoaded || entry.pending.size < leastLoaded.pending.size) {
        leastLoaded = entry;
      }
    }

    if (!leastLoaded || (leastLoaded.pending.size > 0 && this.workers.length < maxWorkers)) {
      return this.spawnWorker();
    }
    return leastLoaded;
  }

  private spawnWorker(): WorkerEntry {
    const factory = this.customFactory ?? this.defaultFactory;
    let worker: WorkerLike;
    try {
      worker = factory();
    } catch (err) {
      this.disabled = true;
      const message = err instanceof Error ? err.message : String(err);
      throw new WorkerInfraError(`Worker initialization failed: ${message}`);
    }

    const entry: WorkerEntry = {
      worker,
      pending: new Map(),
      idleTimer: null,
      onMessage: (event) => {
        const data = event?.data as WorkerResponse | undefined;
        if (!data || typeof data.id !== 'number') return;

        const task = entry.pending.get(data.id);
        if (!task) return;

        entry.pending.delete(data.id);
        task.cleanupAbort();
        if (entry.pending.size === 0 && this.workers.includes(entry)) {
          this.scheduleIdleTimer(entry);
        }

        if (data.ok) {
          task.resolve(data.result);
        } else {
          task.reject(deserializeWorkerError(data.error));
        }
      },
      onError: (event) => {
        const detail = typeof event?.message === 'string' && event.message
          ? event.message
          : event?.error instanceof Error && event.error.message
            ? event.error.message
            : 'Worker error event';
        this.failWorker(entry, detail);
      },
      onMessageError: () => {
        this.failWorker(entry, 'Worker messageerror event');
      }
    };

    worker.addEventListener('message', entry.onMessage);
    worker.addEventListener('error', entry.onError);
    worker.addEventListener('messageerror', entry.onMessageError);
    this.workers.push(entry);
    return entry;
  }

  private clearIdleTimer(entry: WorkerEntry): void {
    if (entry.idleTimer !== null) {
      clearTimeout(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  private scheduleIdleTimer(entry: WorkerEntry): void {
    this.clearIdleTimer(entry);
    if (entry.pending.size > 0) return;

    const timer = setTimeout(() => {
      entry.idleTimer = null;
      if (entry.pending.size === 0 && this.workers.includes(entry)) {
        this.disposeWorker(entry);
      }
    }, this.idleTimeoutMs);

    if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
      (timer as { unref?: () => void }).unref?.();
    }
    entry.idleTimer = timer;
  }

  private disposeWorker(entry: WorkerEntry): void {
    this.clearIdleTimer(entry);
    const index = this.workers.indexOf(entry);
    if (index !== -1) {
      this.workers.splice(index, 1);
    }
    try {
      entry.worker.removeEventListener('message', entry.onMessage);
      entry.worker.removeEventListener('error', entry.onError);
      entry.worker.removeEventListener('messageerror', entry.onMessageError);
    } catch {
      // 忽略清理事件监听时的异常
    }
    try {
      entry.worker.terminate();
    } catch {
      // 忽略终止 Worker 时的异常
    }
  }

  private failWorker(entry: WorkerEntry, reasonMessage: string): void {
    if (!this.workers.includes(entry) && entry.pending.size === 0) return;
    this.disposeWorker(entry);

    const tasks = [...entry.pending.values()];
    entry.pending.clear();
    for (const task of tasks) {
      task.cleanupAbort();
      task.reject(new WorkerInfraError(reasonMessage));
    }
  }
}

const computePool = new WorkerPool({
  getMaxWorkers: () => Math.min(2, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2),
  idleTimeoutMs: 60_000,
  defaultFactory: () => new Worker(new URL('./compute.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike
});

const thumbPool = new WorkerPool({
  getMaxWorkers: () => 2,
  idleTimeoutMs: 30_000,
  defaultFactory: () => new Worker(new URL('./thumb.worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike
});

export function canUseComputeWorker(): boolean {
  return computePool.canUse();
}

export function canUseThumbWorker(): boolean {
  if (!thumbPool.canUse()) return false;
  if (thumbPool.hasCustomFactory()) return true;
  return typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap === 'function';
}

export function runComputeTask<K extends keyof ComputeTaskMap>(
  op: K,
  payload: ComputeTaskMap[K]['input'],
  options?: { transfer?: Transferable[]; signal?: AbortSignal }
): Promise<ComputeTaskMap[K]['output']> {
  return computePool.execute<ComputeTaskMap[K]['output']>(
    (id): WorkerRequest<K> => ({ id, op, payload }),
    options
  );
}

export function runThumbTask(
  payload: ThumbTaskInput,
  options?: { signal?: AbortSignal }
): Promise<ThumbTaskOutput> {
  return thumbPool.execute<ThumbTaskOutput>(
    (id): ThumbWorkerRequest => ({ id, op: 'coverThumb', payload }),
    options
  );
}

export function runBitmapEncodeTask(
  payload: ImageEncodeInput,
  options?: { transfer?: Transferable[]; signal?: AbortSignal }
): Promise<ImageEncodeOutput> {
  return thumbPool.execute<ImageEncodeOutput>(
    (id): ThumbWorkerRequest => ({ id, op: 'encodeBitmap', payload }),
    options
  );
}

export function isWorkerInfraError(err: unknown): boolean {
  return err instanceof WorkerInfraError;
}

export function setComputeWorkerFactoryForTest(factory: (() => WorkerLike) | null): void {
  computePool.setFactoryForTest(factory);
}

export function setThumbWorkerFactoryForTest(factory: (() => WorkerLike) | null): void {
  thumbPool.setFactoryForTest(factory);
}

export function resetWorkerPoolsForTest(): void {
  computePool.reset(true);
  thumbPool.reset(true);
}
