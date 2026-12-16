import type { BookMetadata, BookSource } from '../types.ts';
import { verifyReplacementBookSource } from './bookSourceOpen.ts';
import { runShelfMutation } from './mutationQueue.ts';
import { fingerprintNativeReference, nativeReferencesOf, pickNativeReferenceFiles, releaseNativeReferences } from './nativeReference.ts';
import { removeNativeBookDir } from './nativeStorage.ts';
import { removeBookDir } from './opfs.ts';
import { loadSmartArchive, forgetSmartArchive } from './smartStorageRuntime.ts';
import { makeManagedNovelSource } from './managedBook.ts';
import { HomuraStore } from './storage.ts';
import { fingerprintSource } from './syncIdentity.ts';

export async function releaseUnusedReferences(tokens: Iterable<string>) {
  const requested = new Set(tokens);
  if (!requested.size) return;
  const remaining = await HomuraStore.listNativeReferences();
  await releaseNativeReferences([...requested].filter(token => !remaining.has(token)));
}

export async function relinkBookSource(book: BookMetadata) {
  const [file] = await pickNativeReferenceFiles(false);
  if (!file) return false;
  return runShelfMutation(async () => {
    let replaced = false;
    try {
      const previous = await HomuraStore.getSource(book.id) as BookSource | null;
      if (!previous || previous.kind === 'folder' || previous.kind === 'webdav') {
        throw new Error('此书不支持重新定位单个文件');
      }
      const expected = previous.contentFingerprint || await fingerprintSource(previous);
      const contentFingerprint = await fingerprintNativeReference(file.nativeReference);
      if (contentFingerprint !== expected) throw new Error('选中的文件与书架中的原书内容不同');
      const next = {
        kind: 'file',
        // 用已有名称保留格式判定，即使用户改了同一份文件的文件名。
        name: previous.name || file.name,
        size: file.size,
        lastModified: file.lastModified,
        nativePath: file.nativePath,
        nativeReference: file.nativeReference,
        contentFingerprint
      };
      await verifyReplacementBookSource(next);
      await HomuraStore.replaceBookSource(book.id, next);
      replaced = true;
      await Promise.allSettled([
        forgetSmartArchive(book.id),
        removeNativeBookDir(book.id),
        removeBookDir(book.id),
        releaseUnusedReferences(nativeReferencesOf(previous))
      ]);
      return true;
    } finally {
      if (!replaced) await releaseNativeReferences([file.nativeReference]).catch(error => {
        console.warn('[HOMURA] 释放未使用的重新定位授权失败', error);
      });
    }
  });
}

export async function keepSmartArchive(book: BookMetadata) {
  return runShelfMutation(async () => {
    const previous = await HomuraStore.getSource(book.id) as BookSource | null;
    if (!previous) return false;
    const archive = await loadSmartArchive(book.id, previous);
    if (!archive) return false;
    await HomuraStore.replaceBookSource(book.id, makeManagedNovelSource(previous, archive));
    await forgetSmartArchive(book.id).catch(error => console.warn('[HOMURA] 回收临时阅读存档失败', error));
    await releaseUnusedReferences(nativeReferencesOf(previous)).catch(error => console.warn('[HOMURA] 释放导入授权失败', error));
    return true;
  });
}
