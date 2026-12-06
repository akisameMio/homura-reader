/* ============================================================================
   HOMURA · 计算 Worker 入口
   ----------------------------------------------------------------------------
   不依赖 tsconfig 的 WebWorker lib，本地声明最小 WorkerScopeLike 接口；
   只使用静态导入以便 Vite 6 打包为兼容相对路径 base 的独立 Worker 产物。
   ========================================================================== */

import { handleComputeTask } from './computeWorkerCore.ts';
import {
  serializeWorkerError,
  type WorkerRequest,
  type WorkerResponse
} from './workerProtocol.ts';

interface WorkerScopeLike {
  addEventListener(type: 'message', listener: (event: { data?: unknown }) => void): void;
  postMessage(message: unknown): void;
}

const scope = globalThis as unknown as WorkerScopeLike;

if (typeof scope.addEventListener === 'function') {
  scope.addEventListener('message', async (event) => {
    const data = event?.data as WorkerRequest | undefined;
    if (!data || typeof data.id !== 'number') return;

    try {
      const { result } = await handleComputeTask(data.op, data.payload);
      const response: WorkerResponse = { id: data.id, ok: true, result };
      scope.postMessage(response);
    } catch (err) {
      const response: WorkerResponse = {
        id: data.id,
        ok: false,
        error: serializeWorkerError(err)
      };
      scope.postMessage(response);
    }
  });
}
