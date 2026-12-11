/* ============================================================================
   HOMURA · 原文件内容指纹
   ----------------------------------------------------------------------------
   文件逐块计算 SHA-256，既不依赖导入时生成的本机 id，也不把大书整本读入内存。
   图片文件夹对相对路径与文件摘要排序后计算摘要；顶层文件夹改名不改变身份。
   ========================================================================== */

import { getFile } from './opfs.ts';
import { canUseNativeBridge, invokeNativeCommand, NativeErrorCode } from './nativeRuntime.ts';
import type { BookSource } from '../types.ts';
import { fingerprintNativeReference, inspectNativeReferenceMetadata } from './nativeReference.ts';
import { Sha256, hashBlobCore } from './sha256Core.ts';
import { canUseComputeWorker, isWorkerInfraError, runComputeTask } from './computeWorkerClient.ts';

const WORKER_SHA256_THRESHOLD_BYTES = 256 * 1024;

async function hashBlob(blob: Blob): Promise<string> {
  if (canUseComputeWorker() && blob.size >= WORKER_SHA256_THRESHOLD_BYTES) {
    try {
      return await runComputeTask('sha256Blob', { blob });
    } catch (err) {
      if (!isWorkerInfraError(err)) throw err;
    }
  }
  return hashBlobCore(blob);
}

function isSecurityError(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code === NativeErrorCode.SECURITY_LIMIT || code === NativeErrorCode.LIMIT_EXCEEDED;
}

async function nativeFingerprint(source: unknown) {
  const result = await invokeNativeCommand(null, 'sync_fingerprint_source', { source });
  if (typeof result !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(result)) throw new Error('原生内容指纹无效');
  return result;
}

async function fileFingerprint(source: BookSource): Promise<string> {
  if (source.nativeReference) {
    const fingerprint = await fingerprintNativeReference(source.nativeReference);
    if (source.contentFingerprint && fingerprint !== source.contentFingerprint) throw new Error('原文件内容已变更');
    return fingerprint;
  }
  if (source.kind === 'managed' && /^sha256:[a-f0-9]{64}$/.test(source.contentFingerprint || '')) {
    return source.contentFingerprint!;
  }
  let lastError: unknown;
  if (source.nativePath && canUseNativeBridge()) {
    try {
      return await nativeFingerprint({ kind: 'file', nativePath: source.nativePath });
    } catch (error) {
      if (isSecurityError(error)) throw error;
      lastError = error;
    }
  }
  if (source.handle) {
    try {
      if (source.handle.queryPermission && await source.handle.queryPermission({ mode: 'read' }) !== 'granted') throw new Error('原文件读取权限未授予');
      return `sha256:${await hashBlob(await source.handle.getFile())}`;
    } catch (error) { lastError = error; }
  }
  if (source.opfsPath) {
    try { return `sha256:${await hashBlob(await getFile(source.opfsPath))}`; }
    catch (error) { lastError = error; }
  }
  if (source.blob) return `sha256:${await hashBlob(source.blob)}`;
  throw lastError || new Error('找不到可读取的原文件，无法匹配同步书籍');
}

function relativePath(source: BookSource, entry: BookSource) {
  const name = String(source.name || '').replace(/\\/g, '/').replace(/\/$/, '');
  let path = String(entry.path || entry.name || '').replace(/\\/g, '/');
  if (name && path.startsWith(`${name}/`)) path = path.slice(name.length + 1);
  if (!path || path.startsWith('/') || path.split('/').some(segment => !segment || segment === '.' || segment === '..') || /[\u0000-\u001f]/.test(path)) throw new Error('图片文件夹的相对路径无效');
  return path;
}

export interface PreparedSyncIdentity {
  source: BookSource;
  signature: string | null;
}

function referenceRecord(source: BookSource) {
  return [source.nativeReference, source.contentFingerprint] as const;
}

export function nativeReferenceSourceKey(source: BookSource): string | null {
  if (source.kind !== 'folder') return source.nativeReference ? JSON.stringify(referenceRecord(source)) : null;
  if (!source.entries?.length || source.entries.length > 20_000
    || !source.entries.every(entry => entry.nativeReference && entry.kind !== 'folder')) return null;
  return JSON.stringify([source.name, source.entries.map(entry => [entry.path, entry.name, ...referenceRecord(entry)])]);
}

// 句柄指向用户可修改的文件；签名与摘要必须来自同一个 File 快照。
// AppData、OPFS 和 Blob 是应用管理的副本，可以继续复用内容指纹。
export async function prepareSourceIdentity(source: BookSource): Promise<PreparedSyncIdentity> {
  if (source.kind === 'folder') {
    if (!source.entries?.some(entry => !!entry.handle || !!entry.nativeReference)) {
      return { source, signature: null };
    }
    if (source.entries.length > 20_000) throw new Error('图片文件夹条目无效或过多');
    const prepared: PreparedSyncIdentity[] = [];
    for (const entry of source.entries) prepared.push(await prepareSourceIdentity(entry));
    const manifest = prepared.map((entry, index) => [relativePath(source, source.entries![index]), entry.signature] as const);
    manifest.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    return {
      source: { ...source, entries: prepared.map(entry => entry.source) },
      signature: `folder:v1:${JSON.stringify(manifest)}`
    };
  }
  if (source.nativeReference) {
    const { size, lastModified } = await inspectNativeReferenceMetadata(source.nativeReference);
    if (!lastModified) {
      // 部分文件提供器不返回修改时间，大小相同仍可能有内容变更。
      const fingerprint = await fileFingerprint(source);
      return {
        source: { kind: 'managed', name: source.name, path: source.path, contentFingerprint: fingerprint },
        signature: fingerprint
      };
    }
    return {
      source,
      signature: `ref:v1:${size}:${lastModified}:${JSON.stringify(referenceRecord(source))}`
    };
  }
  if (!source.handle) return { source, signature: null };
  const nativePrimary = !!source.nativePath && canUseNativeBridge();
  let file: File;
  try {
    if (source.handle.queryPermission && await source.handle.queryPermission({ mode: 'read' }) !== 'granted') {
      throw new Error('原文件读取权限未授予');
    }
    file = await source.handle.getFile();
    if (!Number.isSafeInteger(file.size) || file.size < 0 || !Number.isFinite(file.lastModified) || file.lastModified < 0) {
      throw new Error('原文件属性无效，无法检查同步身份');
    }
  } catch (error) {
    if (!nativePrimary && !source.opfsPath && !source.blob) throw error;
    // 句柄失效不阻断私有副本；移除它，避免摘要回退时重新请求失效句柄。
    return { source: { ...source, handle: null }, signature: null };
  }
  return {
    source: { ...source, handle: null, nativePath: nativePrimary ? source.nativePath : undefined, opfsPath: undefined, blob: file },
    signature: `handle:v1:${file.size}:${file.lastModified}`
  };
}

export async function fingerprintSource(source: BookSource): Promise<string> {
  if (source.kind !== 'folder') return fileFingerprint(source);
  const entries = source.entries;
  if (!Array.isArray(entries) || !entries.length || entries.length > 20_000) throw new Error('图片文件夹条目无效或过多');
  const paths = entries.map(entry => relativePath(source, entry));
  if (new Set(paths).size !== paths.length) throw new Error('图片文件夹包含重复路径');
  if (entries.every(entry => !!entry.nativePath && !entry.nativeReference) && canUseNativeBridge()) {
    try {
      return await nativeFingerprint({ kind: 'folder', entries: entries.map((entry, index) => ({ relativePath: paths[index], nativePath: entry.nativePath })) });
    } catch (error) {
      if (isSecurityError(error)) throw error;
    }
  }
  const manifest: [string, string][] = [];
  for (let i = 0; i < entries.length; i++) manifest.push([paths[i], (await fileFingerprint(entries[i])).slice(7)]);
  manifest.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  const hash = new Sha256();
  hash.update(new TextEncoder().encode(JSON.stringify(manifest)));
  return `sha256:${hash.digest()}`;
}
