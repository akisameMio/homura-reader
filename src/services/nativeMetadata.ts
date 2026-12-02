/* ============================================================================
   HOMURA · 原生元数据后端
   ----------------------------------------------------------------------------
   桌面与 Android 的 Tauri 包把书目、书库与阅读进度镜像到 SQLite；封面仍以
   Blob 形式随记录一起写入。IndexedDB 始终是完整兜底，这里只负责数据形状
   转换与原生命令调用，不决定何时回退。
   ========================================================================== */

import {
  NativeBridgeError,
  NativeErrorCode,
  bytesToBase64,
  canUseNativeBridge,
  invokeNativeCommand,
  isNativeFeatureAvailable
} from './nativeRuntime.ts';
import type { BookMetadata, Collection, ReadingProgress } from '../types.ts';

export interface MetadataRevision {
  previous: string | null;
  next: string;
}

const FEATURE = 'metadata';
const MAX_COVER_BYTES = 24 * 1024 * 1024;
const COVER_READ_BATCH_SIZE = 16;

function invalidResponse(message: string) {
  return new NativeBridgeError(NativeErrorCode.INVALID_DATA, message, { feature: FEATURE });
}

function requireArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw invalidResponse(`原生元数据缺少 ${label}`);
  return value;
}

export function canUseNativeMetadata() {
  return canUseNativeBridge() && isNativeFeatureAvailable(FEATURE);
}

async function blobToBase64(blob: Blob | null | undefined) {
  if (!blob || typeof blob.arrayBuffer !== 'function' || typeof blob.size !== 'number') return null;
  if (blob.size > MAX_COVER_BYTES) {
    throw new NativeBridgeError(
      NativeErrorCode.LIMIT_EXCEEDED,
      '封面数据过大，未写入 SQLite',
      { feature: FEATURE, command: 'metadata' }
    );
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const encoded = bytesToBase64(bytes);
  if (encoded === null) throw invalidResponse('当前环境无法编码封面数据');
  return encoded;
}

function base64ToBlob(value: unknown, mime: unknown) {
  if (typeof value !== 'string' || !value) return null;
  if (value.length > Math.ceil(MAX_COVER_BYTES / 3) * 4) throw invalidResponse('SQLite 中的封面数据过大');
  let binary;
  try {
    binary = atob(value);
  } catch (err) {
    throw invalidResponse('SQLite 中的封面数据不是有效 Base64');
  }
  if (binary.length > MAX_COVER_BYTES) throw invalidResponse('SQLite 中的封面数据过大');
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: typeof mime === 'string' ? mime : '' });
}

function normalizeBook(record: unknown): BookMetadata {
  const rec = record as Record<string, unknown> | null;
  if (typeof rec?.id !== 'string') throw invalidResponse('SQLite 中存在无效书目');
  return {
    id: rec.id,
    type: typeof rec.type === 'string' ? rec.type : 'novel',
    format: typeof rec.format === 'string' ? rec.format : undefined,
    title: typeof rec.title === 'string' ? rec.title : '',
    ...(typeof rec.author === 'string' && rec.author ? { author: rec.author } : {}),
    favorite: !!rec.favorite,
    pageCount: Number(rec.pageCount) || 0,
    addedAt: Number(rec.addedAt) || 0,
    hasCover: rec.hasCover === true,
    hasCustomCover: rec.hasCustomCover === true
  };
}

function normalizeCollection(record: unknown): Collection {
  const rec = record as Record<string, unknown> | null;
  if (typeof rec?.id !== 'string') throw invalidResponse('SQLite 中存在无效书库');
  return {
    id: rec.id,
    title: String(rec.title || ''),
    ...(typeof rec.parentId === 'string' && rec.parentId ? { parentId: rec.parentId } : {}),
    ...(typeof rec.importFolderKey === 'string' && rec.importFolderKey ? { importFolderKey: rec.importFolderKey } : {}),
    createdAt: Number(rec.createdAt) || 0,
    bookIds: Array.isArray(rec.bookIds) ? rec.bookIds.filter((id): id is string => typeof id === 'string') : []
  };
}

async function serializeBook(book: BookMetadata): Promise<Record<string, unknown>> {
  return {
    id: String(book.id || ''),
    type: String(book.type || 'novel'),
    format: book.format || null,
    title: String(book.title || ''),
    author: book.author || null,
    favorite: !!book.favorite,
    pageCount: Number(book.pageCount) || 0,
    addedAt: Number(book.addedAt) || 0,
    coverBase64: await blobToBase64(book.coverBlob instanceof Blob ? book.coverBlob : null),
    coverMime: book.coverBlob instanceof Blob ? book.coverBlob.type || null : null,
    customCoverBase64: await blobToBase64(book.customCoverBlob instanceof Blob ? book.customCoverBlob : null),
    customCoverMime: book.customCoverBlob instanceof Blob ? book.customCoverBlob.type || null : null
  };
}

function serializeCollection(item: Collection) {
  return {
    id: item.id,
    title: item.title,
    parentId: item.parentId,
    importFolderKey: item.importFolderKey,
    createdAt: Number(item.createdAt) || 0,
    bookIds: Array.isArray(item.bookIds) ? item.bookIds : []
  };
}

async function serializeBooks(books: BookMetadata[]) {
  const records: Record<string, unknown>[] = [];
  for (let start = 0; start < books.length; start += COVER_READ_BATCH_SIZE) {
    const batch = books.slice(start, start + COVER_READ_BATCH_SIZE);
    records.push(...await Promise.all(batch.map(serializeBook)));
  }
  return records;
}

async function serializeSnapshot(snapshot: { books?: BookMetadata[]; collections?: Collection[]; progress?: unknown[] }) {
  return {
    books: await serializeBooks(snapshot.books || []),
    collections: (snapshot.collections || []).map(serializeCollection),
    progress: snapshot.progress || []
  };
}

export async function loadNativeMetadata() {
  const result = await invokeNativeCommand(null, 'metadata_load', {}, { feature: FEATURE });
  if (!result || typeof result !== 'object') throw invalidResponse('原生元数据响应无效');
  return {
    revision: result.initialized && typeof result.revision === 'string' ? result.revision : null,
    initialized: !!result.initialized,
    books: requireArray(result.books, '书目').map(normalizeBook),
    collections: requireArray(result.collections, '书库').map(normalizeCollection),
    progress: requireArray(result.progress, '阅读进度').filter((record): record is ReadingProgress =>
      !!record && typeof record === 'object' && 'id' in record && typeof record.id === 'string'
    )
  };
}

export async function loadNativeBookCovers(bookId: string, revision?: string) {
  const result = await invokeNativeCommand(null, 'metadata_load_book_covers', revision ? { bookId, revision } : { bookId }, { feature: FEATURE });
  if (result === null) return null;
  if (!result || typeof result !== 'object') throw invalidResponse('原生书本封面响应无效');
  return {
    coverBlob: base64ToBlob(result.coverBase64, result.coverMime),
    customCoverBlob: base64ToBlob(result.customCoverBase64, result.customCoverMime)
  };
}

export async function replaceNativeMetadata(snapshot: { books?: BookMetadata[]; collections?: Collection[]; progress?: unknown[]; revision?: string | null }) {
  const payload = await serializeSnapshot(snapshot);
  await invokeNativeCommand(null, 'metadata_replace_all', { snapshot: payload, ...(snapshot.revision ? { revision: snapshot.revision } : {}) }, { feature: FEATURE });
}

async function applyDelta(command: string, args: Record<string, unknown>, revision?: MetadataRevision) {
  const applied = await invokeNativeCommand(null, command, revision ? { ...args, revision } : args, { feature: FEATURE });
  return applied !== false;
}

export async function upsertNativeBook(book: BookMetadata, revision?: MetadataRevision) {
  return applyDelta('metadata_upsert_book', { book: await serializeBook(book) }, revision);
}

export async function upsertNativeBooks(books: BookMetadata[] | null | undefined, revision?: MetadataRevision) {
  if (!Array.isArray(books) || books.length === 0) return true;
  return applyDelta('metadata_upsert_books', { books: await serializeBooks(books) }, revision);
}

export function saveNativeCollections(collections: Collection[], revision: MetadataRevision) {
  return applyDelta('metadata_save_collections', { collections: collections.map(serializeCollection) }, revision);
}

export function saveNativeProgress(record: unknown, revision: MetadataRevision) {
  return applyDelta('metadata_save_progress', { record }, revision);
}

export function deleteNativeBook(bookId: string, collections: Collection[], revision: MetadataRevision) {
  return applyDelta('metadata_delete_book', { bookId, collections: collections.map(serializeCollection) }, revision);
}

export function clearNativeProgress(revision: MetadataRevision) {
  return applyDelta('metadata_clear_progress', {}, revision);
}

export function clearNativeMetadata(revision: MetadataRevision) {
  return applyDelta('metadata_clear_all', {}, revision);
}
