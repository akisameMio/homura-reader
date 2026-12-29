/* ============================================================================
   HOMURA · OneDrive approot 元数据同步传输层
   ----------------------------------------------------------------------------
   将 approot:/homura-sync-v1.json 的单文件读取与 ETag 条件更新封装为 SyncTransport；
   仅在服务端返回存在且非空 body 时解析文档，写入透传 expectedEtag 以防静默覆盖。
   ========================================================================== */

import {
  syncReadOneDrive,
  syncWriteOneDrive,
  type OneDriveSyncReadResponse,
  type OneDriveSyncWriteResponse
} from './onedriveBooks.ts';
import type { SyncTransport } from './syncEngine.ts';
import { validateSyncDocument, type SyncDocument } from './syncModel.ts';

export interface OneDriveSyncTransportOps {
  read?: () => Promise<OneDriveSyncReadResponse>;
  write?: (args: {
    body: string;
    expectedEtag: string | null;
  }) => Promise<OneDriveSyncWriteResponse>;
}

function parseSyncDocumentBody(body: string): SyncDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('同步数据格式无效');
  }
  return validateSyncDocument(parsed);
}

export function createOneDriveSyncTransport(ops: OneDriveSyncTransportOps = {}): SyncTransport {
  const readRemote = ops.read ?? syncReadOneDrive;
  const writeRemote = ops.write ?? syncWriteOneDrive;

  return {
    async read() {
      const response = await readRemote();
      if (!response?.exists || !response.body) {
        return { document: null, etag: null };
      }
      return {
        document: parseSyncDocumentBody(response.body),
        etag: response.etag || null
      };
    },

    async write(document: SyncDocument, etag: string | null) {
      await writeRemote({
        body: JSON.stringify(document),
        expectedEtag: etag || null
      });
    }
  };
}
