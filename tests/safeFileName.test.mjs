import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeFileSegment, sanitizePathSegmentChars } from '../src/services/utils.ts';
import { nativeFilePath } from '../src/services/nativeStorage.ts';
import { putFile, getFile, removeFile } from '../src/services/opfs.ts';

const encoder = new TextEncoder();

function createMemoryOpfsRoot() {
  function makeDir() {
    const dirs = new Map();
    const files = new Map();
    return {
      dirs,
      files,
      async getDirectoryHandle(name, { create = false } = {}) {
        if (dirs.has(name)) return dirs.get(name);
        if (!create) throw new Error(`Directory not found: ${name}`);
        const child = makeDir();
        dirs.set(name, child);
        return child;
      },
      async getFileHandle(name, { create = false } = {}) {
        if (!files.has(name)) {
          if (!create) throw new Error(`File not found: ${name}`);
          files.set(name, new Blob([]));
        }
        return {
          async createWritable() {
            let written = new Blob([]);
            return {
              async write(blob) {
                written = blob instanceof Blob ? blob : new Blob([blob]);
              },
              async close() {
                files.set(name, written);
              }
            };
          },
          async getFile() {
            const blob = files.get(name);
            return new File([blob], name, { type: blob.type });
          }
        };
      },
      async removeEntry(name) {
        if (!files.delete(name) && !dirs.delete(name)) {
          throw new Error(`Entry not found: ${name}`);
        }
      }
    };
  }
  return makeDir();
}

test('短文件名与特殊字符按既有规则清理，且对 . / .. 安全回退', () => {
  assert.equal(sanitizeFileSegment('测试书名 (2024).pdf'), '测试书名 (2024).pdf');
  assert.equal(sanitizeFileSegment('a/b:c*d?e"f<g>h|i.epub'), 'a_b_c_d_e_f_g_h_i.epub');
  assert.equal(sanitizeFileSegment('.'), 'source');
  assert.equal(sanitizeFileSegment('..'), 'source');
  assert.equal(sanitizeFileSegment(''), 'source');
  assert.equal(sanitizePathSegmentChars('a:b.pdf'), 'a_b.pdf');
});

test('超长 ASCII / 中文 / 混合文件名截断后保留扩展名并满足字符与 UTF-8 字节上限', () => {
  const longAscii = `${'A'.repeat(220)}.pdf`;
  const safeAscii = sanitizeFileSegment(longAscii);
  assert.equal(safeAscii.endsWith('.pdf'), true);
  assert.ok(Array.from(safeAscii).length <= 160);
  assert.ok(encoder.encode(safeAscii).byteLength <= 200);

  const longCjk = `${'汉'.repeat(100)}.pdf`;
  const safeCjk = sanitizeFileSegment(longCjk);
  assert.equal(safeCjk.endsWith('.pdf'), true);
  assert.ok(Array.from(safeCjk).length <= 160);
  assert.ok(encoder.encode(safeCjk).byteLength <= 200);

  const mixed = `${'古文书学研究初编'.repeat(8)} -- ${'M'.repeat(120)}.pdf`;
  const safeMixed = sanitizeFileSegment(mixed);
  assert.equal(safeMixed.endsWith('.pdf'), true);
  assert.ok(Array.from(safeMixed).length <= 160);
  assert.ok(encoder.encode(safeMixed).byteLength <= 200);

  const nativePath = nativeFilePath('book-1', `source/${mixed}`);
  const lastSegment = nativePath.split('/').pop();
  assert.equal(lastSegment.endsWith('.pdf'), true);
  assert.ok(encoder.encode(lastSegment).byteLength <= 200);
});

test('保留 .kepub.epub 双扩展名、四字节码点边界、幂等性与防冲突哈希', () => {
  const kepub = sanitizeFileSegment(`${'k'.repeat(210)}.KEPUB.EPUB`);
  assert.equal(kepub.endsWith('.KEPUB.EPUB'), true);
  assert.ok(Array.from(kepub).length <= 160);
  assert.ok(encoder.encode(kepub).byteLength <= 200);

  // 含四字节增补字符/emoji，截断不能切出孤立 UTF-16 代理项
  const withEmoji = `${'📘'.repeat(70)}.pdf`;
  const safeEmoji = sanitizeFileSegment(withEmoji);
  assert.equal(safeEmoji.endsWith('.pdf'), true);
  assert.ok(encoder.encode(safeEmoji).byteLength <= 200);
  assert.equal(safeEmoji.isWellFormed(), true);

  // 幂等性
  assert.equal(sanitizeFileSegment(safeEmoji), safeEmoji);

  // 同前缀不同末尾不互相覆盖
  const a = sanitizeFileSegment(`${'p'.repeat(190)}1.jpg`);
  const b = sanitizeFileSegment(`${'p'.repeat(190)}2.jpg`);
  assert.notEqual(a, b);
  assert.equal(a.endsWith('.jpg'), true);
  assert.equal(b.endsWith('.jpg'), true);
});

test('OPFS 写入/读取/删除超长文件名可往返，且兼容读取旧版 201-255 字节文件名', async () => {
  const root = createMemoryOpfsRoot();
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => root
      }
    }
  });

  try {
    const longName = `${'古籍资料'.repeat(20)}_${'x'.repeat(30)}.pdf`;
    const storedPath = await putFile(`book-opfs/${longName}`, new Blob(['pdf-bytes'], { type: 'application/pdf' }));
    assert.equal(storedPath.endsWith('.pdf'), true);
    assert.ok(encoder.encode(storedPath.split('/').pop()).byteLength <= 200);

    const loaded = await getFile(storedPath);
    assert.equal(await loaded.text(), 'pdf-bytes');
    await removeFile(storedPath);
    await assert.rejects(getFile(storedPath));

    // 模拟旧版写入（按 120 字符直接存储但未按 200 字节哈希截断，约 219 字节）
    const legacyName = `${'汉'.repeat(70)}12345.pdf`;
    const sourcesRoot = await root.getDirectoryHandle('homura-sources', { create: true });
    const legacyBookDir = await sourcesRoot.getDirectoryHandle('legacy-book', { create: true });
    const legacyHandle = await legacyBookDir.getFileHandle(legacyName, { create: true });
    const writable = await legacyHandle.createWritable();
    await writable.write(new Blob(['legacy-pdf']));
    await writable.close();

    const newPath = await putFile(`legacy-book/${legacyName}`, new Blob(['new-pdf']));
    const legacyLoaded = await getFile(`legacy-book/${legacyName}`);
    assert.equal(await legacyLoaded.text(), 'legacy-pdf');
    await removeFile(`legacy-book/${legacyName}`);
    await assert.rejects(getFile(`legacy-book/${legacyName}`));
    assert.equal(await (await getFile(newPath)).text(), 'new-pdf');
  } finally {
    if (prevNavigator) {
      Object.defineProperty(globalThis, 'navigator', prevNavigator);
    } else {
      delete globalThis.navigator;
    }
  }
});
