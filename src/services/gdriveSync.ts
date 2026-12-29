/* ============================================================================
   HOMURA · Google Drive appDataFolder 元数据同步传输层
   ----------------------------------------------------------------------------
   将 homura-sync-v1.json 的多副本读取与条件更新封装为 SyncTransport；
   首次并发创建若产生多份文档，读取时按 CRDT 确定性合并，写入成功后顺带清理重复 ID。
   ========================================================================== */

import {
  syncReadGDrive,
  syncWriteGDrive,
  type GDriveSyncReadResponse,
  type GDriveSyncWriteResponse
} from './gdriveBooks.ts';
import type { SyncTransport } from './syncEngine.ts';
import { mergeSyncDocuments, validateSyncDocument, type SyncDocument } from './syncModel.ts';

export interface GDriveSyncTransportOps {
  read?: () => Promise<GDriveSyncReadResponse>;
  write?: (args: {
    fileId: string | null;
    expectedRevision: string | null;
    body: string;
    deleteDuplicateIds?: string[];
  }) => Promise<GDriveSyncWriteResponse>;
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

export function createGDriveSyncTransport(ops: GDriveSyncTransportOps = {}): SyncTransport {
  const readRemote = ops.read ?? syncReadGDrive;
  const writeRemote = ops.write ?? syncWriteGDrive;
  let canonicalId: string | null = null;
  let expectedRevision: string | null = null;
  let duplicateIds: string[] = [];

  return {
    async read() {
      const response = await readRemote();
      const files = response?.files ?? [];
      if (!files.length) {
        canonicalId = null;
        expectedRevision = null;
        duplicateIds = [];
        return { document: null, etag: null };
      }
      let merged = parseSyncDocumentBody(files[0].body);
      for (let i = 1; i < files.length; i++) {
        merged = mergeSyncDocuments(merged, parseSyncDocumentBody(files[i].body));
      }
      canonicalId = files[0].id;
      expectedRevision = files[0].headRevisionId || files[0].version || null;
      duplicateIds = files
        .slice(1)
        .map(file => file.id)
        .filter(id => Boolean(id) && id !== canonicalId);
      return {
        document: merged,
        etag: expectedRevision || files[0].id
      };
    },

    async write(document: SyncDocument, _etag: string | null) {
      const result = await writeRemote({
        fileId: canonicalId,
        expectedRevision,
        body: JSON.stringify(document),
        ...(duplicateIds.length ? { deleteDuplicateIds: [...duplicateIds] } : {})
      });
      canonicalId = result.id;
      expectedRevision = result.headRevisionId || result.version || null;
      duplicateIds = [];
    }
  };
}
